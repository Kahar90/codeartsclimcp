# Real-client checklist (Kiro, Cursor, VS Code)
Claude Code, Codex and opencode are tested automatically against the generated config. Kiro, Cursor and VS Code need a signed-in person:
run this once per release (about 10 minutes per client). Note the client version, tick each box, paste any failure's exact message into an issue.
## Before you start
```sh
ca update                      # latest version, refreshes every harness config
ca doctor                      # every row ok (warn rows are fine)
```
Make a throwaway repo: `mkdir ca-client-test && cd ca-client-test && git init && git commit --allow-empty -m init`.
Run `ca onboard --yes --harness <kiro|cursor|vscode>`, restart the client, open the throwaway repo.
| # | Step | Kiro | Cursor | VS Code |
|---|---|---|---|---|
| 1 | `codearts` MCP server connected (Kiro: MCP panel; Cursor: Settings, MCP; VS Code: `MCP: List Servers`) | [ ] | [ ] | [ ] |
| 2 | Tools listed (ca_doctor, ca_status, ca_lane_start, ca_wait, ...) | [ ] | [ ] | [ ] |
| 3 | Ask "run ca_doctor": runs without approval (read-only tools pre-approved; VS Code may ask once), shows rows | [ ] | [ ] | [ ] |
| 4 | Ask "Use CodeArts lanes to add hello.txt with hi and a check" (Kiro: `#codearts-lanes` first); agent briefs and asks, you approve | [ ] | [ ] | [ ] |
| 5 | http://127.0.0.1:4777 shows lane running; Office view shows a worker at a desk | [ ] | [ ] | [ ] |
| 6 | Agent waits with ca_wait (no polling loop), reports summary: commits, gates, verdict | [ ] | [ ] | [ ] |
| 7 | `git log` shows lane's `step N:` commits | [ ] | [ ] | [ ] |
| 8 | Second repo: step 3 works without setup (machine-wide config) | [ ] | [ ] | [ ] |
## Where the config lives (if step 1 fails)
- Kiro: `~/.kiro/settings/mcp.json` and `~/.kiro/steering/codearts-lanes.md`. Cursor: `~/.cursor/mcp.json`.
- VS Code: user-profile `mcp.json` (`MCP: Open User Configuration`).
`ca setup <harness> --user --dry-run` shows what it writes; `ca uninstall --harness <h>` removes it. Delete throwaway repos.
