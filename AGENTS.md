# AGENTS.md: use CodeArts lanes from any agent

If CA_IN_LANE is set, implement only the assigned brief and do not delegate.

This file is for coding agents (Claude Code, Codex, Cursor, Kiro, opencode, VS Code, Gemini CLI,
Aider, or any other harness). You are the lead: hand a numbered brief to the CodeArts coding
agent, wait, read the summary and verify. Canonical docs:

- [README.md](README.md): install, setup per harness, dashboard and human usage.
- [docs/workflow.md](docs/workflow.md): the lead workflow (also the MCP prompt and generated rules).
- [docs/reference.md](docs/reference.md): commands, MCP tools, exit codes, health, models, env vars.

Quick start:

1. `ca doctor` (`ca_doctor`): fix every `fail` row. Credentials come from the user environment
   (`CODEARTS_CLI_AK`, `CODEARTS_CLI_SK`; optional `MAAS_API_KEY`); never invent, print or commit them.
2. `ca setup <harness> [--user]` (what `ca onboard --yes --harness <h>` runs) writes the MCP
   server and workflow rules; see README.md for harness names and paths. Restart the harness.
3. Run a lane with MCP tools (`ca_plan`, `ca_init`, `ca_brief_check`, `ca_lane_start`,
   `ca_wait`, `ca_summary`, `ca_steer`, `ca_stop`, `ca_plan_close`) or the CLI fallback
   (`ca init`, `ca lane <repo> <task> --detach`, `ca wait`, `ca summary`).
4. Use `ca_workspace` clones for parallel lanes. Land with `ca_workspace {repo, task, land: true}`. Follow
   [docs/workflow.md](docs/workflow.md) for the full contract, approval boundaries, retries,
   one-lane example and exit codes.

Rules: no recursive delegation (workers never start lanes); never print, log or commit
credentials, CLI configs or lane logs (`tasks/*.lane/`, `tasks/*.lane.log`, `tasks/*.out`);
briefs say "numbers only, never print private text" for private data. Judge reviewer findings
against the brief and steering; overrule contradicting ones and say so. On Windows, a hanging
first lane bash call is diagnosed by `ca doctor`.

Working on this repo: see [CONTRIBUTING.md](CONTRIBUTING.md).
