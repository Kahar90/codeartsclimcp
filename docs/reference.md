# Reference
## Commands
| Command | What it does |
|---|---|
| `ca onboard [--harness h] [--repo d] [--repo-only] [--yes] [--smoke] [--dry-run] [--json]` | guided setup once per machine (`--repo-only`: repo only) |
| `ca auth [--wait [--timeout S]] [--status] [--stdin] [--force] [--no-open] [--json]` | keys via local browser form (never chat), stored user-only |
| `ca doctor [--json] [repo]` | preflight: node, codearts, credentials, MaaS key, git, trust, shell, dashboard |
| `ca setup <harness> [repo] [--dry-run] [--user]` | MCP + rules: claude, kiro, cursor, codex, opencode, vscode (`--user`: machine-wide) |
| `ca init <repo> <task> [--goal ..] [--force]` | scaffold `tasks/<task>.md` from brief template |
| `ca brief-check <repo> <task> [--json]` | lint brief: `brief warning:` lines (or `brief: no warnings`); always exit 0 |
| `ca lane <repo> <task> [--detach] [--resume]` | run a lane (foreground, or detached with log file) |
| `ca wait <lane...> [--timeout S] [--json] [--quiet]` | block until lanes finish; exit code = worst result |
| `ca status [--json] [--all]`, `ca summary <lane> [--json]` | lane row (health, phase, step, idle, verdict, now); summary (commits, gates, review, VERDICT) |
| `ca tail <lane> [-f] [-n N]`, `ca steer <lane> <msg>`, `ca attach <lane>` | readable transcript; queue message; CodeArts TUI on live session (typing steers) |
| `ca stop <lane>`, `ca dash [port]`, `ca gc` | abort session, end lane; dashboard (on demand); forget lanes finished over 3 days ago |
| `ca plan [plan.json]`, `ca note [--now] <text>` | show lead plan and decisions on dashboard |
| `ca plan list`, `ca plan close [id] [--reason t]`, `ca plan rm <id>` | plan state from real lanes; close marks never-started Dropped; rm unregisters |
| `ca workflow`, `ca mcp` | print lead workflow (`docs/workflow.md`); MCP stdio server |
| `ca kick <lane> [--fresh|--server|--now] [msg]` | unstick turn: retry, fresh session, restart CodeArts server, or skip backoff wait |
| `ca resume <lane> [--note t]` | continue paused, failed, stopped or DEAD lane in place (detached) |
| `ca ack <lane> [--note t] [--undo]` | mark finished lane seen; a failed/paused one you dealt with becomes "handled" |
| `ca ack --stale [--older-than 48h] [--dry-run] [--note t]` | mark finished Needs-you lanes older than that handled; running untouched |
| `ca lead-tokens [--session f | --set m ...]` | record lead's own token use on plan |
| `ca update [--dry-run]`, `ca uninstall [--harness h] [--keys] [--dry-run]` | reinstall latest, refresh harness config; undo setup (`--keys`: keys too) |
MCP tools: `ca_doctor`, `ca_init`, `ca_brief_check`, `ca_lane_start`, `ca_status`, `ca_wait`, `ca_summary`, `ca_tail`, `ca_steer`, `ca_stop`, `ca_kick`,
`ca_resume`, `ca_ack`, `ca_plan`, `ca_plan_list`, `ca_plan_close`, `ca_note`, `ca_lead_tokens`, `ca_gc`, prompt `codearts_build` (lead workflow in
[workflow.md](workflow.md)). Read-only tools carry `readOnlyHint` (auto-approved); `ca_wait` returns every result (including 3 keys and 5 paused) with a
`next` hint. The helper guard restores `tasks/<task>.lane/check.mjs` each tick if overwritten; the orphan guard stops lane and server when `.git` is deleted.
## Exit codes
`0` done (review ready or skipped), `1` failed / stopped / killed, `2` usage or unknown lane, `3` keys missing or rejected (summary names which:
run `ca auth --force`), `4` needs review, `5` paused at LANE_TIMEOUT (`ca lane <repo> <task> --resume`), `11` blocked: worker question or no new
commit for `NO_COMMIT_S`; `ca wait` prints `CA_BLOCKED {"lane":..,"kind":..,"text":..,"at":..}` per blocked lane, answer with `ca steer` (clears it)
or dismiss with `ca ack`, `124` wait timeout. Lanes and `ca wait` also print `CA_RESULT {"lane":..,"result":..,"verdict":..,"exit":..,"summaryPath":..}`.
## Lane health
| Health | Meaning | What to do |
|---|---|---|
| running / running tool | working, events in the last minute | nothing |
| quiet | no events for 60 s (normal model gaps are 5 to 15 s) | wait |
| STALLED | silent past STALL_S (240 s) or one tool over 900 s | nothing: the watchdog aborts and resumes |
| rate limited / offline / queued | waiting out RATE_WAIT_S (30 min budget), NET_WAIT_S or CA_MAX_LANES_PER_MODEL | nothing: continues by itself |
| DEAD | supervisor process gone | `ca resume <lane>` continues it, or `ca stop <lane>` cleans up |
| done / needs review / failed / stopped | finished | `ca summary <lane>` |
## Models
- MaaS key: builder `maas/deepseek-v4.1-flash` (default all lanes, UI, 8-step), reviewer `maas/glm-5.3`; GLM 5.3 only for complex lanes (many files,
  modules, long context, hard design). 2 thinking stalls switch it to flash (brief `FALLBACK_MODEL:`, env `THINK_FALLBACK_MODEL`, `none` disables).
- No key: `huaweicloud-maas/GLM-5.2` (builder), `huaweicloud-maas/GLM-5.1` (reviewer) on CodeArts quota.
- Per lane: brief line `MODEL: maas/glm-5.3` (complex only) and/or `REVIEW_MODEL: ...`; env `BUILD_MODEL`, `REVIEW_MODEL`; `NO_REVIEW=1` skips review.
- Direct OpenAI-compatible endpoint: env `CA_CUSTOM_BASE_URL`, `CA_CUSTOM_API_KEY`, then `custom/<id>` for build or review. Custom keys are env-only
  (never persisted), separate from `MAAS_API_KEY`. Split a DeepSeek build from a MaaS GLM review:
  ```sh
  export CA_CUSTOM_BASE_URL="<your-openai-compatible-base-url>"
  export CA_CUSTOM_API_KEY="<your-custom-api-key>"
  export MAAS_API_KEY="<your-maas-api-key>"
  BUILD_MODEL="custom/deepseek-chat" REVIEW_MODEL="maas/glm-5.3" ca lane myrepo mytask
  ```
  MCP servers inherit their launch environment; restart the MCP server or harness after changing these variables.
## Troubleshooting
- `ca doctor` names a fix line for every failure. Keys missing/rejected (exit 3): `ca auth` (`--force` replaces rejected); summary names it (AK/SK/MaaS/custom).
   Rejected custom: set `CA_CUSTOM_API_KEY`, restart lane; `ca auth` never stores it. CodeArts CLI missing/untrusted: `ca onboard --yes` installs/trusts.
- Harness lacks tools: restart/reload after setup (Claude Code: `/mcp`). Model timeouts: back off 2, 4, 6 min and resume; see `interruptions` in summary.
- First bash call hangs (Windows): SHELL points to Git MSYS `usr/bin/bash.exe`; runner forces `Git/bin/bash.exe`; `ca doctor` shows which.
Env knobs: `BUILD_MODEL`, `REVIEW_MODEL`, `CA_CUSTOM_BASE_URL`, `CA_CUSTOM_API_KEY`, `STALL_S`, `TOOL_STALL_S`, `THINK_S`, `MAX_RETRIES`, `MAX_FIXES`,
`CHECK_TIMEOUT`, `LANE_TIMEOUT`, `NO_COMMIT_S` (900; `0` disables: a running builder with no commit this long raises a blocker at once), `FIRST_WRITE_S`
(300) and `READ_STREAK` (25) (runner steers a builder idle this long or reading this many times before any file change; `0` disables each, brief
`WRITE_FIRST: off` disables both), `NO_REVIEW=1`, `CA_DASH=0`, `CA_DASH_PORT`, `CA_REGISTRY`, `CA_CREDENTIALS`, `RATE_WAIT_S` (1800), `RATE_BACKOFF_S` (45),
`NET_WAIT_S` (1800), `CA_MAX_LANES_PER_MODEL` (e.g. `maas/glm-5.3=2,default=4`, `off`), `CA_DASH_HOSTS` (extra dashboard hosts for a proxy).
