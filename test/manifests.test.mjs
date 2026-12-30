// Model-free cross-harness parity and drift guards across every plugin manifest, marketplace,
// Agent Skill, package.json and CLI citation in docs/skills. Run: node --test test/manifests.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

const root = join(import.meta.dirname, '..');
const bin = join(root, 'packages/humans-md/bin/humans-md.mjs');
const fixtureProfile = readFileSync(join(root, 'test/fixtures/home/.humans/HUMANS.md'), 'utf8');
const read = rel => readFileSync(join(root, rel), 'utf8');
const json = rel => JSON.parse(read(rel));

const pkg = json('packages/humans-md/package.json');
const rootPkg = json('package.json');
const contract = json('spec/CONTRACT.json').contract;
const version = pkg.version;

// Complete catalog of shipped plugins. Adding a directory under plugins/ requires updating this
// table so no new harness manifest can skip version, name, license, or boundary checks.
const PLUGIN_CATALOG = [
  { dir: 'antigravity', manifest: 'plugins/antigravity/plugin.json', name: 'humans-md', versioned: true, hasLicenseField: false, hasHomepageField: false, hasRepositoryField: false },
  { dir: 'codex', manifest: 'plugins/codex/.codex-plugin/plugin.json', name: 'humans-md', versioned: true, hasLicenseField: true, hasHomepageField: true, hasRepositoryField: true },
  { dir: 'copilot', manifest: 'plugins/copilot/plugin.json', name: 'humans-md', versioned: true, hasLicenseField: true, hasHomepageField: true, hasRepositoryField: true },
  { dir: 'cursor', manifest: 'plugins/cursor/.cursor-plugin/plugin.json', name: 'humans-md', versioned: true, hasLicenseField: true, hasHomepageField: true, hasRepositoryField: true },
  { dir: 'devin', manifest: 'plugins/devin/.devin-plugin/plugin.json', name: 'humans-md', versioned: true, hasLicenseField: true, hasHomepageField: true, hasRepositoryField: true },
  { dir: 'humans-md', manifest: 'plugins/humans-md/.claude-plugin/plugin.json', name: 'humans-md', versioned: true, hasLicenseField: true, hasHomepageField: true, hasRepositoryField: true },
  // Junie's extension.json only defines `name` and `description` (test/junie.test.mjs).
  { dir: 'junie', manifest: 'plugins/junie/extension.json', name: 'humans-md', versioned: false, hasLicenseField: false, hasHomepageField: false, hasRepositoryField: false },
  // OpenCode installs an npm-style package (`opencode-humans-md`) whose default export has id `humans-md`.
  { dir: 'opencode', manifest: 'plugins/opencode/package.json', name: 'opencode-humans-md', versioned: true, hasLicenseField: true, hasHomepageField: true, hasRepositoryField: true },
];

const MARKETPLACE_CATALOG = [
  { file: '.agents/plugins/marketplace.json', pluginDir: 'plugins/codex', manifest: 'plugins/codex/.codex-plugin/plugin.json', entryKey: 'plugins', sourceOf: e => e.source.path },
  { file: '.claude-plugin/marketplace.json', pluginDir: 'plugins/humans-md', manifest: 'plugins/humans-md/.claude-plugin/plugin.json', entryKey: 'plugins', sourceOf: e => e.source },
  { file: '.cursor-plugin/marketplace.json', pluginDir: 'plugins/cursor', manifest: 'plugins/cursor/.cursor-plugin/plugin.json', entryKey: 'plugins', sourceOf: e => e.source },
  { file: '.github/plugin/marketplace.json', pluginDir: 'plugins/copilot', manifest: 'plugins/copilot/plugin.json', entryKey: 'plugins', sourceOf: e => e.source },
  { file: '.junie-extension/marketplace.json', pluginDir: 'plugins/junie', manifest: 'plugins/junie/extension.json', entryKey: 'extensions', sourceOf: e => e.source.path },
];

const SKILL_CATALOG = [
  'plugins/humans-md/skills/compile',
  'skills/humans-md-compile',
  'plugins/antigravity/skills/humans-md-compile',
];

/** Recursively find files matching `predicate` under `dir`, skipping node_modules, .git and spec. */
function findFiles(dir, predicate, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'spec') continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) findFiles(abs, predicate, out);
    else if (predicate(abs)) out.push(relative(root, abs).replaceAll('\\', '/'));
  }
  return out.sort();
}

/**
 * Decode a single YAML scalar value without external dependencies (smoke runs without `npm ci`).
 * Supports double-quoted strings, single-quoted strings, booleans, null, numbers, and plain strings.
 */
function decodeYamlScalar(raw, label) {
  const trimmed = raw.trim();
  assert.ok(trimmed.length > 0, `${label}: empty scalar value`);
  assert.doesNotMatch(trimmed, /^[&*!\[{]/, `${label}: unsupported YAML syntax ${JSON.stringify(trimmed)}`);
  if (trimmed.startsWith('"')) {
    assert.ok(trimmed.length >= 2 && trimmed.endsWith('"'), `${label}: unterminated double-quoted string ${JSON.stringify(trimmed)}`);
    try {
      const parsed = JSON.parse(trimmed);
      assert.equal(typeof parsed, 'string');
      return parsed;
    } catch (err) {
      assert.fail(`${label}: invalid double-quoted YAML scalar ${JSON.stringify(trimmed)}: ${err.message}`);
    }
  }
  if (trimmed.startsWith("'")) {
    assert.ok(trimmed.length >= 2 && trimmed.endsWith("'"), `${label}: unterminated single-quoted string ${JSON.stringify(trimmed)}`);
    const inner = trimmed.slice(1, -1);
    assert.doesNotMatch(inner.replaceAll("''", ''), /'/, `${label}: unescaped single quote in ${JSON.stringify(trimmed)}`);
    return inner.replaceAll("''", "'");
  }
  if (/^(?:true|false|null|~|-?(?:0|[1-9]\d*)(?:\.\d+)?)$/.test(trimmed)) {
    return JSON.parse(trimmed === '~' ? 'null' : trimmed);
  }
  return trimmed;
}

/** Parse Agent Skills YAML frontmatter (`key: value`, folded/literal blocks, one-level `metadata:`). */
function parseFrontmatter(text, label) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, `${label}: missing YAML frontmatter`);
  const data = {};
  const lines = match[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const top = /^([a-z-]+):(?: (.*))?$/.exec(line);
    assert.ok(top, `${label}: unexpected frontmatter line ${JSON.stringify(line)}`);
    const [, key, value] = top;
    assert.ok(!(key in data), `${label}: duplicate key ${key}`);
    if (value === '>-' || value === '>' || value === '|-' || value === '|') {
      const block = [];
      while (lines[i + 1]?.startsWith('  ')) block.push(lines[++i].trim());
      data[key] = block.join(value.startsWith('>') ? ' ' : '\n');
    } else if (value === undefined) {
      data[key] = {};
      while (lines[i + 1]?.startsWith('  ')) {
        const nested = /^ {2}([a-z_-]+): (.+)$/.exec(lines[++i]);
        assert.ok(nested, `${label}: unexpected nested line ${JSON.stringify(lines[i])}`);
        const [, k, v] = nested;
        assert.ok(!(k in data[key]), `${label}: duplicate nested key ${key}.${k}`);
        data[key][k] = decodeYamlScalar(v, `${label} (${key}.${k})`);
      }
    } else {
      data[key] = decodeYamlScalar(value, `${label} (${key})`);
    }
  }
  return { data, body: text.slice(match[0].length) };
}

/** Compute GitHub-style heading anchors for a Markdown document (ignoring headings inside code fences). */
function markdownAnchors(text) {
  const anchors = new Set();
  const counts = new Map();
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const match = /^#{1,6}\s+(.+)$/.exec(line);
    if (!match) continue;
    const base = match[1]
      .replace(/\s+#*$/, '')
      .toLowerCase()
      .replace(/[`*_~]/g, '')
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/ /g, '-');
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    anchors.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return anchors;
}

/**
 * Extract `[label](target)` links outside fenced code blocks and standalone inline code spans,
 * preserving code-formatted link labels such as ``[`vocabulary.md`](vocabulary.md)``.
 */
function markdownLinks(text) {
  const links = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    for (let i = 0; i < line.length; i++) {
      // Skip standalone inline code spans so examples like `` `[x](y)` `` are not treated as links.
      if (line[i] === '`') {
        const close = line.indexOf('`', i + 1);
        if (close === -1) break;
        i = close;
        continue;
      }
      if (line[i] !== '[') continue;
      let j = i + 1;
      let labelLen = 0;
      while (j < line.length && line[j] !== ']') {
        if (line[j] === '`') {
          const close = line.indexOf('`', j + 1);
          if (close === -1) { j = line.length; break; }
          labelLen += close - j + 1;
          j = close + 1;
        } else {
          labelLen++;
          j++;
        }
      }
      if (labelLen > 0 && j < line.length && line[j] === ']' && line[j + 1] === '(') {
        const endParen = line.indexOf(')', j + 2);
        if (endParen !== -1) {
          const target = line.slice(j + 2, endParen).trim().split(/\s+/)[0];
          if (target) links.push(target);
          i = endParen;
        }
      }
    }
  }
  return links;
}

/** Split a shell-like invocation on whitespace outside single or double quotes. */
function shellFields(command) {
  const fields = [];
  let cur = '';
  let quote = '';
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
    } else if (ch === '\'' || ch === '"') {
      quote = ch;
    } else if (ch === ' ' || ch === '\t') {
      if (cur) { fields.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) fields.push(cur);
  return fields;
}

/** Extract CLI invocations (argument lists after the executable) from Markdown docs and skills. */
function extractCliInvocations(text) {
  const found = [];
  const collectFromSegment = segment => {
    const trimmed = segment.replace(/\s+#.*$/, '').trim();
    if (!trimmed) return;
    // 1. npx ... @humans-md/cli[@ver] <args>
    const npxMatch = /^npx\s+(?:--prefix\s+\S+\s+)?-y\s+@humans-md\/cli(?:@[^\s]+)?\s+(.+)$/.exec(trimmed);
    if (npxMatch) { found.push({ raw: trimmed, args: shellFields(npxMatch[1]) }); return; }
    // 2. <humans-md> <args>
    const placeholderMatch = /^<humans-md>\s+(.+)$/.exec(trimmed);
    if (placeholderMatch) { found.push({ raw: trimmed, args: shellFields(placeholderMatch[1]) }); return; }
    // 3. node ".../scripts/humans.mjs" <args>  or  scripts/humans.mjs <args>
    const scriptMatch = /^(?:node\s+"?[^"`]*scripts\/humans\.mjs"?|scripts\/humans\.mjs)\s+(.+)$/.exec(trimmed);
    if (scriptMatch) { found.push({ raw: trimmed, args: shellFields(scriptMatch[1]) }); return; }
    // 4. humans-md <subcommand-or-flag> ... (exclude output messages like `humans-md sync: created ...`)
    const cliMatch = /^humans-md\s+(.+)$/.exec(trimmed);
    if (cliMatch && !/^[a-z]+:/.test(cliMatch[1])) {
      found.push({ raw: trimmed, args: shellFields(cliMatch[1]) });
      return;
    }
    // 5. Shorthand subcommand invocation in skills, e.g. `check <draft> --draft`
    const shortMatch = /^(check|show|hook|sync)\s+(.+)$/.exec(trimmed);
    if (shortMatch && (shortMatch[2].includes('--') || shortMatch[2].includes('<'))) {
      found.push({ raw: trimmed, args: shellFields(trimmed) });
    }
  };

  let inFence = false;
  let fenceLang = '';
  for (const line of text.split('\n')) {
    const fence = /^\s*```(\S*)/.exec(line);
    if (fence) {
      inFence = !inFence;
      fenceLang = inFence ? fence[1] : '';
      continue;
    }
    if (inFence) {
      if (fenceLang === 'json') {
        const cmdProp = /"command"\s*:\s*"([^"]+)"/.exec(line);
        if (cmdProp) collectFromSegment(cmdProp[1]);
      } else if (fenceLang === 'sh' || fenceLang === 'bash' || fenceLang === 'shell' || fenceLang === '') {
        collectFromSegment(line);
      } else {
        // Inside ```text blocks, only extract backtick-quoted commands or explicit `run: <cmd>` lines.
        for (const match of line.matchAll(/`([^`\n]+)`/g)) collectFromSegment(match[1]);
        const runHint = /\brun:\s+((?:npx\s+-y\s+@humans-md\/cli|humans-md)\s+[^\n`]+)$/.exec(line);
        if (runHint) collectFromSegment(runHint[1]);
      }
      continue;
    }
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      collectFromSegment(match[1]);
    }
  }
  return found;
}

/** Expand doc placeholders (`<client>`, `[file]`, `<temp-dir>/HUMANS.md`, `PATH`, `N`) into concrete test args. */
function expandInvocationArgs(args, tempDir, profilePath) {
  const mapped = args.map(token => {
    if (token === '[file]' || token === '<temp-dir>/HUMANS.md') return profilePath;
    if (token === '<draft>') return join(tempDir, 'draft.md');
    if (token === 'PATH' || token === 'F') return join(tempDir, 'target.md');
    if (token === 'N') return '2000';
    return token;
  });
  const clientIdx = mapped.indexOf('<client>');
  if (clientIdx !== -1) {
    return ['claude', 'codex', 'cursor', 'copilot'].map(c => mapped.with(clientIdx, c));
  }
  return [mapped];
}

test('every plugin folder, marketplace file and SKILL.md is accounted for in the parity catalog', () => {
  const actualPlugins = readdirSync(join(root, 'plugins'), { withFileTypes: true })
    .filter(e => e.isDirectory()).map(e => e.name).sort();
  assert.deepEqual(actualPlugins, PLUGIN_CATALOG.map(p => p.dir).sort());

  const actualMarketplaces = findFiles(root, abs => basename(abs) === 'marketplace.json');
  assert.deepEqual(actualMarketplaces, MARKETPLACE_CATALOG.map(m => m.file).sort());

  const actualSkills = findFiles(root, abs => basename(abs) === 'SKILL.md').map(p => dirname(p)).sort();
  assert.deepEqual(actualSkills, [...SKILL_CATALOG].sort());

  // Multi-plugin repository layout: no single-plugin manifest at the repository root.
  for (const forbidden of ['plugin.json', 'hooks.json', 'gemini-extension.json', 'kimi.plugin.json', '.antigravity-plugin', '.gemini-plugin']) {
    assert.equal(existsSync(join(root, forbidden)), false, `unexpected root manifest: ${forbidden}`);
  }
});

test('all plugin manifests, marketplaces, packages and skills agree on name, version, metadata and license', () => {
  // CLI binary version equals packages/humans-md/package.json.
  const cliVersion = spawnSync(process.execPath, [bin, '--version'], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(cliVersion.error, undefined, cliVersion.error?.message);
  assert.equal(cliVersion.signal, null);
  assert.equal(cliVersion.status, 0);
  assert.equal(cliVersion.stdout.trim(), version);
  assert.equal(pkg.license, rootPkg.license);
  assert.equal(pkg.engines.node, rootPkg.engines.node);

  const rootLicense = read('LICENSE');
  const rootNotice = read('NOTICE');
  const expectedBundle = read('plugins/humans-md/scripts/humans.mjs');

  for (const entry of PLUGIN_CATALOG) {
    const manifest = json(entry.manifest);
    assert.equal(manifest.name, entry.name, `${entry.manifest}: name`);
    if (entry.versioned) assert.equal(manifest.version, version, `${entry.manifest}: version`);
    else assert.equal(manifest.version, undefined, `${entry.manifest}: unexpected version`);
    if (entry.hasLicenseField) assert.equal(manifest.license, pkg.license, `${entry.manifest}: license`);
    if (entry.hasHomepageField) assert.equal(manifest.homepage, pkg.homepage, `${entry.manifest}: homepage`);
    if (entry.hasRepositoryField) {
      const repoUrl = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
      assert.match(repoUrl ?? '', /github\.com\/cmdai-hq\/humans-md-plugins/, `${entry.manifest}: repository`);
    }
    // Every plugin ships LICENSE, NOTICE, and the exact same CLI bundle.
    assert.equal(read(`plugins/${entry.dir}/LICENSE`), rootLicense, `plugins/${entry.dir}/LICENSE`);
    assert.equal(read(`plugins/${entry.dir}/NOTICE`), rootNotice, `plugins/${entry.dir}/NOTICE`);
    assert.equal(read(`plugins/${entry.dir}/scripts/humans.mjs`), expectedBundle, `plugins/${entry.dir}/scripts/humans.mjs`);
    // Boundary rule (personal HUMANS.md only): no MCP configs or private Humanload endpoints in plugins.
    for (const mcpFile of ['.mcp.json', 'mcp.json']) {
      assert.equal(existsSync(join(root, 'plugins', entry.dir, mcpFile)), false, `plugins/${entry.dir}/${mcpFile}`);
    }
    assert.doesNotMatch(read(entry.manifest), /humanload\.eu|mcpServers/i, `${entry.manifest}: private boundary`);
  }

  for (const market of MARKETPLACE_CATALOG) {
    const data = json(market.file);
    assert.equal(data.name, 'humans-md', `${market.file}: marketplace name`);
    const entries = data[market.entryKey];
    assert.ok(Array.isArray(entries) && entries.length === 1, `${market.file}: expected one ${market.entryKey} entry`);
    const [item] = entries;
    const targetManifest = json(market.manifest);
    assert.equal(item.name, targetManifest.name, `${market.file}: entry name matches ${market.manifest}`);
    if ('version' in item) assert.equal(item.version, version, `${market.file}: entry version`);
    const resolvedDir = relative(root, resolve(root, market.sourceOf(item))).replaceAll('\\', '/');
    assert.equal(resolvedDir, market.pluginDir, `${market.file}: source resolves to ${market.pluginDir}`);
    assert.ok(existsSync(join(root, market.manifest)), `${market.file}: manifest ${market.manifest} exists`);
    if (item.source?.source === 'github') {
      assert.equal(item.source.repo, 'cmdai-hq/humans-md-plugins', `${market.file}: github repo`);
    }
    assert.doesNotMatch(read(market.file), /humanload\.eu|app\.humanload|mcpServers/i, `${market.file}: private boundary`);
  }

  // Extended ADR 0043 boundary check across all shipped plugins, skills, packages, hooks, bundles,
  // marketplaces and docs: no private Humanload endpoints (`humanload.eu`, `app.humanload`) or MCP configs.
  const shippedFiles = [
    'README.md',
    'docs/RELEASING.md',
    ...MARKETPLACE_CATALOG.map(m => m.file),
    ...findFiles(join(root, 'plugins'), () => true),
    ...findFiles(join(root, 'skills'), () => true),
    ...findFiles(join(root, 'packages/humans-md'), () => true),
  ];
  for (const rel of shippedFiles) {
    assert.notEqual(basename(rel), '.mcp.json', `${rel}: unexpected MCP config`);
    assert.notEqual(basename(rel), 'mcp.json', `${rel}: unexpected MCP config`);
    if (rel.endsWith('.png')) continue;
    assert.doesNotMatch(read(rel), /humanload\.eu|app\.humanload|mcpServers/i, `${rel}: private Humanload/MCP boundary violation`);
  }
});

test('all SKILL.md files follow the Agent Skills spec and agree with spec/CONTRACT.json and CLI version', () => {
  const ALLOWED_FIELDS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);
  const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

  for (const skillDir of SKILL_CATALOG) {
    const skillPath = `${skillDir}/SKILL.md`;
    const text = read(skillPath);
    const { data } = parseFrontmatter(text, skillPath);
    for (const key of Object.keys(data)) {
      assert.ok(ALLOWED_FIELDS.has(key), `${skillPath}: unknown frontmatter key ${key}`);
    }
    assert.equal(typeof data.name, 'string', `${skillPath}: name must be a string`);
    assert.equal(data.name, basename(skillDir), `${skillPath}: name matches directory`);
    assert.match(data.name, NAME_PATTERN, `${skillPath}: name pattern`);
    assert.ok(data.name.length <= 64, `${skillPath}: name length`);
    assert.equal(typeof data.description, 'string', `${skillPath}: description must be a string`);
    assert.ok(data.description.length >= 1 && data.description.length <= 1024, `${skillPath}: description length`);
    if ('compatibility' in data) {
      assert.equal(typeof data.compatibility, 'string', `${skillPath}: compatibility must be a string`);
      assert.ok(data.compatibility.length >= 1 && data.compatibility.length <= 500, `${skillPath}: compatibility length`);
    }
    assert.equal(data.license, pkg.license, `${skillPath}: license`);
    assert.ok(data.metadata && typeof data.metadata === 'object', `${skillPath}: metadata mapping required`);
    for (const [key, value] of Object.entries(data.metadata)) {
      // `plugins/humans-md/skills/compile` intentionally sets boolean `metadata.internal: true` so
      // `npx skills add` hides the Claude-plugin-only copy (see test/skill.test.mjs). Every other
      // metadata value across every skill must be a non-empty string per the Agent Skills spec.
      if (skillDir === 'plugins/humans-md/skills/compile' && key === 'internal') {
        assert.equal(value, true, `${skillPath}: metadata.internal must be boolean true`);
      } else {
        assert.equal(typeof value, 'string', `${skillPath}: metadata.${key} must be a string`);
        assert.ok(value.length > 0, `${skillPath}: metadata.${key} must be non-empty`);
      }
    }
    assert.equal(data.metadata.spec, `humans-md ${contract}`, `${skillPath}: metadata.spec matches spec/CONTRACT.json`);
    assert.ok(text.split('\n').length < 500, `${skillPath}: keep under 500 lines`);
    assert.ok(Buffer.byteLength(text) / 3 <= 5000, `${skillPath}: keep under ~5000 tokens`);
    for (const [, pinned] of text.matchAll(/@humans-md\/cli@([^ `\n]+)/g)) {
      assert.equal(pinned, version, `${skillPath}: pinned @humans-md/cli version`);
    }
  }
  // Root README also names the pinned spec contract.
  assert.ok(read('README.md').includes(`(\`${contract}\`)`), `README.md: cites spec contract ${contract}`);
});

test('frontmatter decoder and markdown link extractor handle quoted scalars and code-formatted labels', () => {
  const { data } = parseFrontmatter('---\nname: "humans-md-compile"\ndescription: ""\ncompatibility: \'Node 22+\'\n---\n', 'synthetic');
  assert.equal(data.name, 'humans-md-compile');
  assert.equal(data.description, '');
  assert.equal(data.compatibility, 'Node 22+');
  assert.throws(() => parseFrontmatter('---\nname: "unterminated\n---\n', 'bad-quote'));
  assert.deepEqual(
    markdownLinks('See [`fields`](references/missing.md), `[ignored](references/nope.md)`, and [vocab](references/vocabulary.md).'),
    ['references/missing.md', 'references/vocabulary.md'],
  );
});

test('all relative links and self-repo anchors in skills, references and READMEs resolve', () => {
  const rootReadmeAnchors = markdownAnchors(read('README.md'));
  const anchorCache = new Map();
  const anchorsOf = absPath => {
    if (!anchorCache.has(absPath)) anchorCache.set(absPath, markdownAnchors(readFileSync(absPath, 'utf8')));
    return anchorCache.get(absPath);
  };

  const skillDocs = SKILL_CATALOG.flatMap(dir => [
    `${dir}/SKILL.md`,
    ...readdirSync(join(root, dir, 'references')).sort().map(f => `${dir}/references/${f}`),
  ]);
  const repoDocs = [
    'README.md',
    'packages/humans-md/README.md',
    'docs/RELEASING.md',
    ...findFiles(join(root, 'plugins'), abs => basename(abs) === 'README.md'),
  ];

  let checkedLinks = 0;
  const broken = [];
  for (const docRel of [...skillDocs, ...repoDocs]) {
    const docAbs = join(root, docRel);
    const isSkillDoc = skillDocs.includes(docRel);
    for (const target of markdownLinks(read(docRel))) {
      // Check self-repo README anchor links: https://github.com/cmdai-hq/humans-md-plugins#<anchor>
      const selfAnchor = /^https:\/\/github\.com\/cmdai-hq\/humans-md-plugins#([^)\s]+)$/.exec(target);
      if (selfAnchor) {
        checkedLinks++;
        if (!rootReadmeAnchors.has(selfAnchor[1])) broken.push(`${docRel}: broken README anchor ${target}`);
        continue;
      }
      if (/^(?:https?:|mailto:)/.test(target)) continue;
      checkedLinks++;
      const [filePart, anchor] = target.split('#');
      let targetAbs = filePart ? resolve(dirname(docAbs), filePart) : docAbs;
      if (existsSync(targetAbs) && existsSync(join(targetAbs, 'README.md'))) {
        targetAbs = join(targetAbs, 'README.md');
      }
      if (!existsSync(targetAbs)) { broken.push(`${docRel}: broken link ${target}`); continue; }
      if (isSkillDoc) {
        // Skill links must stay inside their own skill directory.
        const skillRoot = resolve(root, SKILL_CATALOG.find(s => docRel.startsWith(s + '/')));
        const relToSkill = relative(skillRoot, targetAbs);
        if (relToSkill.startsWith('..') || resolve(skillRoot, relToSkill) !== targetAbs) {
          broken.push(`${docRel}: link escapes skill dir: ${target}`);
          continue;
        }
      }
      if (anchor && !anchorsOf(targetAbs).has(anchor)) {
        broken.push(`${docRel}: broken anchor #${anchor} in ${relative(root, targetAbs)}`);
      }
    }
  }
  assert.deepEqual(broken, [], `broken links:\n  ${broken.join('\n  ')}`);
  assert.ok(checkedLinks >= 20, `only ${checkedLinks} links checked; link extractor may be broken`);
});

test('every CLI command and flag cited in SKILL.md, references and READMEs is accepted by @humans-md/cli', () => {
  const docs = [
    'README.md',
    'packages/humans-md/README.md',
    'docs/RELEASING.md',
    ...findFiles(join(root, 'plugins'), abs => basename(abs) === 'README.md'),
    ...SKILL_CATALOG.flatMap(dir => [
      `${dir}/SKILL.md`,
      ...readdirSync(join(root, dir, 'references')).sort().map(f => `${dir}/references/${f}`),
    ]),
  ];

  const tempHome = realpathSync.native(mkdtempSync(join(tmpdir(), 'humans-md-cli-parity-')));
  try {
    mkdirSync(join(tempHome, '.humans'), { recursive: true });
    const profilePath = join(tempHome, '.humans/HUMANS.md');
    writeFileSync(profilePath, fixtureProfile);
    writeFileSync(join(tempHome, 'draft.md'), fixtureProfile);

    let totalChecked = 0;
    let skillChecked = 0;
    for (const docRel of docs) {
      const invocations = extractCliInvocations(read(docRel));
      const isSkill = SKILL_CATALOG.some(s => docRel.startsWith(s + '/'));
      for (const inv of invocations) {
        for (const args of expandInvocationArgs(inv.args, tempHome, profilePath)) {
          // Run CLI probes with cwd and HOME isolated inside tempHome so nothing can ever touch the repo or real HOME.
          const out = spawnSync(process.execPath, [bin, ...args], {
            cwd: tempHome,
            encoding: 'utf8',
            timeout: 10_000,
            env: { PATH: process.env.PATH, HOME: tempHome },
          });
          assert.equal(out.error, undefined, `${docRel}: CLI failed to spawn/timed out for ${JSON.stringify(inv.raw)}: ${out.error?.message}`);
          assert.equal(out.signal, null, `${docRel}: CLI terminated by signal ${out.signal} for ${JSON.stringify(inv.raw)}`);
          assert.ok(out.status === 0 || out.status === 1, `${docRel}: CLI exited ${out.status} for ${JSON.stringify(inv.raw)} (args=${JSON.stringify(args)}): ${out.stderr.trim()}`);
          assert.doesNotMatch(out.stderr, /^UNSUPPORTED_ARGUMENT\b/, `${docRel}: CLI rejected ${JSON.stringify(inv.raw)}`);
          totalChecked++;
          if (isSkill) skillChecked++;
        }
      }
    }
    assert.ok(skillChecked >= 10, `only ${skillChecked} skill CLI invocations checked; extractor may be broken`);
    assert.ok(totalChecked >= 30, `only ${totalChecked} total CLI invocations checked; extractor may be broken`);

    // Verify bidirectional flag parity between `humans-md --help` and packages/humans-md/README.md,
    // and ensure no public doc or skill cites non-public/removed CLI subcommands or flags.
    const help = spawnSync(process.execPath, [bin, '--help'], { cwd: tempHome, encoding: 'utf8', timeout: 10_000 });
    assert.equal(help.error, undefined, help.error?.message);
    assert.equal(help.signal, null);
    assert.equal(help.status, 0);
    const cliReadme = read('packages/humans-md/README.md');
    const helpFlags = new Set([...help.stdout.matchAll(/--[a-z-]+/g)].map(m => m[0]));
    assert.ok(helpFlags.size >= 8, `unexpectedly few flags in --help: ${[...helpFlags].join(', ')}`);
    for (const flag of helpFlags) {
      assert.ok(cliReadme.includes(`\`${flag}`), `packages/humans-md/README.md missing documented flag ${flag} from --help`);
    }
    const allowedCliFlags = new Set([...helpFlags, '--version', '--help']);
    for (const [, span] of cliReadme.matchAll(/`([^`\n]+)`/g)) {
      for (const [flag] of span.matchAll(/(?:^|\s)(--[a-z][a-z0-9-]*)/g)) {
        assert.ok(allowedCliFlags.has(flag.trim()), `packages/humans-md/README.md cites unknown CLI flag ${flag.trim()} in \`${span}\``);
      }
    }
    const forbiddenInvocation = /\b(?:humans-md|@humans-md\/cli(?:@[^\s`]+)?|<humans-md>|humans\.mjs"?)\s+(?:validate|render-agent|merge|serve|hook\s+claude-recipient)\b|\b(?:humans-md|@humans-md\/cli(?:@[^\s`]+)?|<humans-md>|humans\.mjs"?)\b[^`\n]*\s--group\b/;
    for (const docRel of docs) {
      assert.doesNotMatch(read(docRel), forbiddenInvocation, `${docRel}: cites non-public CLI command or flag`);
    }
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
  }
});
