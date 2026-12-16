# Manual setup
The [one-prompt setup](../README.md#quick-install) lets your agent do all of this; use these steps to run it yourself, for CI, or with no shell tool.
## Requirements
- Node.js 20+, git; Huawei Cloud account with CodeArts access (AK/SK).
- Optional: Huawei Cloud ModelArts MaaS API key for faster builder models; without it lanes use CodeArts quota models.
## 1. Install `ca`
```sh
npm install -g github:Kahar90/codeartsclimcp
```
No global installs? Clone and use `node ~/.codearts-lanes/runner/ca.mjs` wherever these docs say `ca`:
```sh
git clone --depth 1 https://github.com/Kahar90/codeartsclimcp ~/.codearts-lanes
```
## 2. Onboard this machine
```sh
ca onboard --yes --harness claude    # or kiro, cursor, codex, opencode, vscode
```
`ca onboard` checks and fixes what it safely can: installs the CodeArts Agent CLI via the official Huawei Cloud installer if missing; writes harness
user-level MCP config and rules (table below), so every repo works; inside a repo, initializes git with a first commit if needed and adds it to CodeArts
trusted folders (`ca lane` also trusts a repo the first time).
Flags: `--harness <name>` (or detected from `.claude/`, `.kiro/`, `.cursor/`, `.codex/`, `AGENTS.md`, `opencode.json`, `.vscode/`), `--repo-only` (repo config,
not user-level), `--dry-run` (show plan), `--smoke` (short test lane in `~/.codeartsdoer/ca-smoke`, not your repo); without `--yes` it asks before each fix.
Install the CodeArts CLI yourself instead:
```powershell
# Windows (PowerShell)
irm https://apsoutheast1-cloudide-marketplace.obs.ap-southeast-1.myhuaweicloud.com/codearts/cli_tui/install_script/install.ps1 | iex
```
```sh
# macOS / Linux
curl -fsSL https://apsoutheast1-cloudide-marketplace.obs.ap-southeast-1.myhuaweicloud.com/codearts/cli_tui/install_script/install.sh | bash
```
## 3. Add your keys
```sh
ca auth
```
Opens a local browser form. Paste the AK/SK from [CodeArts CLI auth settings](https://codearts.ap-southeast-1.huaweicloud.com/portal/settings/cli-auth)
(and optionally your MaaS API key), click Save. Keys live in user-only `~/.config/codearts-lanes/credentials.json`, never in the repo.
Other ways: `ca auth --stdin` reads `CODEARTS_CLI_AK=...` / `CODEARTS_CLI_SK=...` lines; or env `CODEARTS_CLI_AK`, `CODEARTS_CLI_SK`,
`MAAS_API_KEY`. `ca auth --status` shows which keys are set (never values).
## 4. Check it works
```sh
ca onboard --yes --smoke
```
`onboard: ready` and a passing smoke test mean done. If it says `keys rejected`, run `ca auth --force` and re-enter the named key.
## Connect a harness by hand
`ca onboard` runs `ca setup <harness> --user` for you; run a line yourself to redo or change it. Commands merge into existing config (other
servers and settings kept), are safe to rerun and accept `--dry-run`.
Machine-wide (`ca setup <harness> --user`, `ca onboard` default):
| Harness | What it writes | Then, in any repo |
|---|---|---|
| Claude Code | `claude mcp add -s user` or `~/.claude.json`; `~/.claude/skills/codearts-build/SKILL.md` | restart, `/codearts-build <goal>` |
| Kiro | `~/.kiro/settings/mcp.json`, `~/.kiro/steering/codearts-lanes.md` | `#codearts-lanes <goal>` |
| Cursor | `~/.cursor/mcp.json` (server carries workflow instructions) | "use CodeArts lanes to ..." |
| Codex | `[mcp_servers.codearts]` in `~/.codex/config.toml`, section in `~/.codex/AGENTS.md` | "use CodeArts lanes to ..." |
| opencode | `~/.config/opencode/opencode.json`, section in `~/.config/opencode/AGENTS.md` | "use CodeArts lanes to ..." |
| VS Code | user-profile `mcp.json` (`%APPDATA%\Code\User` on Windows) | agent mode, "use CodeArts lanes to ..." |
| Other MCP clients | stdio server: command `ca`, args `["mcp"]` | |
Read-only tools (`ca_doctor`, `ca_status`, `ca_summary`, `ca_tail`, `ca_wait`) are pre-approved where supported: `~/.claude/settings.json`,
Kiro `mcp.json`, Codex `config.toml` entries. Starting, steering, stopping lanes always ask.
One repo only (`ca setup <harness>` inside repo, or `ca onboard --repo-only`): Claude Code `.mcp.json`, `.claude/skills/codearts-build/SKILL.md`,
`.claude/settings.local.json`; Kiro `.kiro/settings/mcp.json`, `.kiro/steering/codearts-lanes.md`; Cursor `.cursor/mcp.json`,
`.cursor/rules/codearts-lanes.mdc` (`@codearts-lanes`); Codex AGENTS.md section (MCP server always `~/.codex/config.toml`); opencode `opencode.json` +
AGENTS.md section; VS Code `.vscode/mcp.json`.
## Your first lane from the shell
```sh
ca init . add-health-endpoint --goal "Add GET /health returning {ok:true} with a test"
# edit tasks/add-health-endpoint.md: at most 8 numbered steps, and your check commands:
#   CHECK: npm test
ca lane . add-health-endpoint --detach     # returns at once
ca wait add-health-endpoint                 # progress lines; exit code = result
ca summary add-health-endpoint              # commits, checks, review, VERDICT
```
Watch at http://127.0.0.1:4777, steer with `ca steer <lane> "also handle HEAD"`, stop with `ca stop <lane>`. Every command: [reference](reference.md).
