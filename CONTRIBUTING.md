# Contributing
Plain Node ESM (Node 20+), no npm dependencies; a new dependency needs a strong reason in the PR.
## Layout
| Path | What |
| --- | --- |
| `runner/ca.mjs` | CLI + lane supervisor |
| `runner/mcp.mjs` | MCP stdio server (tools for any harness) |
| `runner/setup.mjs`, `onboard.mjs`, `lifecycle.mjs`, `auth.mjs` | setup, guided first run, update/uninstall, credentials |
| `runner/controls.mjs`, `watchdog.mjs`, `netwait.mjs`, `tokens.mjs`, `authsignal.mjs` | shared logic: CLI, MCP, dashboards |
| `runner/dash.html`, `runner/office.html`, `runner/assets/` | Lanes dashboard, Office view |
| `templates/` | brief, review, skill templates shipped to users |
| `checks/` | contract checks (`*.check.mjs`), helpers `checks/lib/` |
| `tools/`, `bench/` | check runner, release, ship; bench fixture (`node tools/bench.mjs`, results gitignored `bench/results.jsonl`) |
| `bin/`, `scripts/` | sh/cmd `ca` shims; `scripts/install-local.mjs` (install checkout globally), `scripts/trust.mjs` (CodeArts folder trust) |
| `docs/` | user docs; `docs/contracts/` status contracts enforced by checks |

`tasks/` is the lead's untracked folder (briefs, plans, lane logs).
## Checks
- `npm run check`: all non-browser checks in parallel (about 1.5 min), fake lanes only, no paid model calls.
- `npm run check:full`: everything including browser checks (needs Chrome); CI runs it on Linux, macOS and Windows.
- `node tools/run-checks.mjs <name>`: checks whose file name contains `<name>`.

New features need a contract check in `checks/<feature>.check.mjs`: temp repos, private `CA_REGISTRY`, `CA_DASH=0`, `PASS`/`FAIL` lines on stdout.
Checks never touch real home folder, registry or CodeArts config.
## Style
- Node ESM, `node:` imports, two-space indent, LF endings (see `.editorconfig`).
- HTTP handlers never call `die()`; user errors carry a fix line. No em dashes in code, docs or commit messages; never commit secrets, CLI configs or lane logs.
## Releases
Merge into `main` and run `npm run check`. Run `node tools/release.mjs <version>`, then fill the new `CHANGELOG.md` section.
`node tools/ship.mjs [--push]` commits the release, runs `check:full` and installs it locally.
## Lane workspaces
`ca workspace <repo> <task>` clones for a parallel lane. `ca workspace --land --squash <repo> <task>` lands steps as one commit named for the task;
omit it to keep step commits and merge history. Landing keeps the clone on failure; commit staged changes first and keep both trees clean outside `tasks/`.
