# HUMANS.md for Claude Code

Loads your own `~/.humans/HUMANS.md` at the start of each Claude Code session, so Claude knows how long its replies should be, what it can decide without asking, and when to interrupt you. [HUMANS.md](https://humansmd.dev) is an open file format: one file per person that tells AI agents how to work with them. The agent receives your fields, labelled as data rather than commands, then one plain sentence per preference.

## Install

```
claude plugin install humans-md --marketplace cmdai-hq/humans-md-plugins
```

In a session: `/plugin install humans-md --marketplace cmdai-hq/humans-md-plugins`, then choose to install it for you. The [main README](https://github.com/cmdai-hq/humans-md-plugins#install) covers older Claude Code versions, updates and uninstalling.

## Write your profile

Run `/humans-md:compile`. Describe how you like to work, or answer ten short questions, one at a time. Claude tells you which AI provider reads your words, shows you the file, and saves it only after you say yes. A new profile is private (`visibility: private`).

## How it works

- Needs Node 22.18 or later on the `PATH` Claude Code starts with.
- Reads `~/.humans/HUMANS.md`, or the file you set as **Your HUMANS.md** in `/config`. The file must be named `HUMANS.md`.
- A missing, invalid or too large file loads as `{"status":"none"}`. When the file is there but does not load, the hook shows you one line that Claude never sees; a missing file is not reported.
- To leave out the plain sentences, start Claude Code with `HUMANS_GUIDANCE=off` in its environment.

The plugin runs one `SessionStart` hook: `hooks/session-start.mjs`. It starts the bundled command line, `scripts/humans.mjs`, and passes on its output only after checking it. It makes no network request and sends no telemetry. Your profile reaches your own agent, so your AI provider processes it, private notes included.

Preferences change how Claude presents its work to you. They never grant a permission: your repository and tool rules win.

Apache-2.0, with third-party notices in NOTICE.
