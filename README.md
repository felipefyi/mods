# Mods

Mods for Claude Code: small plugins that change Claude's own interface or behaviour, such as a pane beside the chat, a slash command or a hook on tool calls. Each mod lives in its own folder, and this folder is also a plugin marketplace, so every mod listed in it installs with one command.

| Mod | What it does |
| --- | --- |
| [read-with-progress](read-with-progress/README.md) | Read Markdown files in a side pane, with a reading progress bar pinned at the top, section marks, a contents list and time left. |

## Layout

```
mods/
├── .claude-plugin/marketplace.json   the list of mods this folder offers
├── scripts/check.sh                  validates and tests every mod
├── read-with-progress/               one folder per mod
│   ├── .claude-plugin/plugin.json    name, version, description
│   ├── hooks/hooks.json              names the hooks module
│   ├── hooks/register.tsx            the hooks module
│   ├── hooks/*.test.tsx              tests
│   ├── types/index.d.ts              the mod's state contract
│   ├── vendor/                       libraries copied in (a mod imports only its own files)
│   └── README.md
└── README.md
```

Claude Code writes each mod's `.claude-plugin/types/` folder (the API types the editor and `tsc` read) every time it loads the mod. It is git-ignored and never edited by hand.

## Installing

From a folder on this machine:

```bash
claude plugin marketplace add ~/workspace/mods
```

```bash
claude plugin install read-with-progress@mods
```

A mod installed this way is read from this folder, so after editing it, run `/reload-plugins` in a session to pick up the change.

From GitHub, anyone can install a mod with one line at a Claude Code prompt, answering `y` to add the marketplace and then choosing a scope:

```
/plugin install read-with-progress --marketplace felipefyi/mods
```

## Developing

Run a session with a mod loaded straight from its folder. The folder is watched, and saving a file reloads the mod:

```bash
claude --plugin-dir ~/workspace/mods/read-with-progress
```

Where no flag can be given, such as a session the desktop app starts, name the folders in `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json` (absolute paths, separated by `:`). Run with `claude --debug` to see why a hook failed.

Check every mod before committing:

```bash
./scripts/check.sh
```

## Adding a mod

1. Make a folder named after the mod, in lowercase with dashes, next to `read-with-progress/`.
2. Add `.claude-plugin/plugin.json` with `name` (the same as the folder), `version` and a one-line `description`. Add `"types": "./types/index.d.ts"` if the mod keeps values in `$.state`.
3. Add `hooks/hooks.json` holding `{ "modules": ["./register.tsx"] }`, and write the module in `hooks/register.tsx`, exporting `register`.
4. Add tests as `hooks/*.test.tsx`, a `README.md`, and a `tsconfig.json` holding `{ "extends": "./.claude-plugin/types/tsconfig.json" }`.
5. List the mod in `.claude-plugin/marketplace.json` with `"source": "./<folder>"`, and add a row to the table above.
6. Run `./scripts/check.sh`.

`read-with-progress/` is a complete example to copy from.
