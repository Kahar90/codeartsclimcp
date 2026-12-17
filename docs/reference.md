# Reference

## Commands

| Command | What it does |
|---|---|
| `ca onboard [--harness h] [--repo d] [--repo-only] [--yes] [--smoke] [--dry-run] [--json]` | guided setup, once per machine (`--repo-only`: config in this repo only) |
| `ca auth [--wait [--timeout S]] [--status] [--stdin] [--force] [--no-open] [--json]` | keys through a local browser form (never through chat), stored in a user-only file |
| `ca doctor [--json] [repo]` | preflight: node, codearts, credentials, MaaS key, git, trust, shell, dashboard |
| `ca setup <harness> [repo] [--dry-run] [--user]` | MCP + rules config for claude, kiro, cursor, codex, opencode, vscode (`--user`: machine-wide) |
| `ca init <repo> <task> [--goal ..] [--force]` | scaffold `tasks/<task>.md` from the brief template |
| `ca brief-check <repo> <task> [--json]` | lint the brief before a lane: `brief warning:` lines (or `brief: no warnings`); always exit 0 |
| `ca lane <repo> <task> [--detach] [--resume]` | run a lane (foreground, or detached with a log file) |
| `ca wait <lane...> [--timeout S] [--json] [--quiet]` | block until lanes finish; exit code = worst result |
| `ca status [--json] [--all]` | one row per lane: health, phase, step, idle, verdict, now |
| `ca summary <lane> [--json]` | the lane summary (commits, gates, review, VERDICT) |
| `ca tail <lane> [-f] [-n N]` | readable transcript |
| `ca steer <lane> <message>` | queue a message into the running session |
| `ca attach <lane>` | CodeArts TUI on the live session (typing there steers it) |
| `ca stop <lane>` | abort the session and end the lane |
| `ca dash [port]` | dashboard (starts on demand) |
| `ca plan [plan.json]`, `ca note [--now] <text>` | show the lead plan and decisions on the dashboard |
| `ca plan list`, `ca plan close [id] [--reason t]`, `ca plan rm <id>` | plan state from real lanes; close marks never-started lanes Dropped; rm unregisters |
| `ca workflow` | print the lead workflow (`docs/workflow.md`) |
| `ca mcp` | MCP stdio server |
| `ca kick <lane> [--fresh|--server|--now] [msg]` | unstick a turn: retry it, start a fresh session, restart the CodeArts server, or skip a backoff wait |
| `ca resume <lane> [--note t]` | continue a paused, failed, stopped or DEAD lane in place (detached) |
| `ca ack <lane> [--note t] [--undo]` | mark a finished lane seen; a failed or paused one you dealt with becomes "handled" |
| `ca ack --stale [--older-than 48h] [--dry-run] [--note t]` | mark every finished Needs-you lane older than that handled (the dashboard's Mark all handled); running lanes are never touched |
| `ca lead-tokens [--session f | --set m ...]` | record the lead's own token use on the plan |
| `ca update [--dry-run]` | reinstall the latest version and refresh every harness config |
| `ca uninstall [--harness h] [--keys] [--dry-run]` | remove exactly what setup added (and the keys with `--keys`) |
| `ca gc` | forget lanes finished more than 3 days ago |

MCP tools: `ca_doctor`, `ca_init`, `ca_brief_check`, `ca_lane_start`, `ca_status`, `ca_wait`, `ca_summary`,
`ca_tail`, `ca_steer`, `ca_stop`, `ca_kick`, `ca_resume`, `ca_ack`, `ca_plan`, `ca_plan_list`,
`ca_plan_close`, `ca_note`, `ca_lead_tokens`, `ca_gc`, plus the prompt `codearts_build` (the lead
workflow in [workflow.md](workflow.md)). Read-only tools carry `readOnlyHint`, so clients can
auto-approve them; `ca_wait` returns every result (including 3 keys and 5 paused) with a `next` hint.
The supervisor also runs two guards each tick: the helper guard restores `tasks/<task>.lane/check.mjs` if a
worker overwrites it, and the orphan guard stops the lane and its own server when the repo's `.git` is deleted.

## Exit codes

`0` done (review ready or skipped), `1` failed / stopped / killed, `2` usage or unknown lane,
`3` keys missing or rejected (the summary names which: run `ca auth --force`), `4` needs review, `5` paused at LANE_TIMEOUT (`ca lane <repo> <task>
--resume`), `11` a lane is blocked: a worker question or no new commit for `NO_COMMIT_S`; `ca wait`
prints one line `CA_BLOCKED {"lane":..,"kind":..,"text":..,"at":..}` per blocked lane, answer with
`ca steer` (that clears it) or dismiss with `ca ack`, `124` wait timeout. Lanes and `ca wait` also
print a machine-readable line: `CA_RESULT {"lane":..,"result":..,"verdict":..,"exit":..,"summaryPath":..}`.

## Lane health

| Health | Meaning | What to do |
|---|---|---|
| running / running tool | working, events in the last minute | nothing |
| quiet | no events for 60 s (normal model gaps are 5 to 15 s) | wait |
| STALLED | silent past STALL_S (240 s) or one tool over 900 s | nothing: the watchdog aborts and resumes |
| rate limited / offline / queued | waiting out a model rate limit (RATE_WAIT_S, 30 min budget), a network drop (NET_WAIT_S) or a free model slot (CA_MAX_LANES_PER_MODEL) | nothing: it continues by itself |
| DEAD | supervisor process gone | `ca resume <lane>` continues it, or `ca stop <lane>` cleans up |
| done / needs review / failed / stopped | finished | `ca summary <lane>` |

## Models

- With a MaaS key: builder `maas/deepseek-v4.1-flash-1017` (default for every lane, UI and 8-step lanes
  included), reviewer `maas/glm-5.3`. GLM 5.3 builds only very complex lanes (many files across
  modules, long context, hard design reasoning). After 2 thinking stalls the runner switches a
  stuck builder to flash (brief line `FALLBACK_MODEL:`, env `THINK_FALLBACK_MODEL`, `none` disables).
- Without it: `huaweicloud-maas/GLM-5.2` (builder) and `huaweicloud-maas/GLM-5.1` (reviewer) on
  the CodeArts quota.
- Per lane: first brief line `MODEL: maas/glm-5.3` (complex lanes only) and/or `REVIEW_MODEL: ...`. Globally: env
  `BUILD_MODEL`, `REVIEW_MODEL`. `NO_REVIEW=1` skips the review.
- Build effort: the default flash builder (`maas/deepseek-v4.1-flash-1017`) runs with thinking off, effort
  `none` (the lane uses the alias `maas/<model>-effort-<level>`); every other build model gets no effort.
  `CA_BUILD_EFFORT=<level>` sends that reasoning effort with the build model's calls only (a `maas/` build
  model), and `CA_BUILD_EFFORT=default` sends none (thinking on). A brief line `BUILD_EFFORT: <level|default>`
  wins over the env var for that lane. DeepSeek V4.1 Flash honours only `none`; GLM 5.3 takes `low`, `high`
  or `max` and MaaS rejects `none` and other levels with HTTP 400. Review, step-review and think-fallback calls
  keep their defaults.
- Step reviews (a short read-only review of each `step N:` commit while the builder works on) are off
  by default. Turn them on for one lane with a brief line `STEP_REVIEW: on`, or everywhere with env
  `STEP_REVIEW=1`. A brief line `STEP_REVIEW: off` wins over the env var. They use `STEP_REVIEW_MODEL`
  (MaaS: flash). The final review always runs and covers every commit.
- OpenAI-compatible direct endpoint: set `CA_CUSTOM_BASE_URL` and `CA_CUSTOM_API_KEY` in the
  environment, then use `custom/<id>` for a build or review model. Custom keys are
  environment-only (never persisted by `ca auth`) and stay separate from `MAAS_API_KEY`.
  Split a direct DeepSeek build from a MaaS GLM review:

  ```sh
  export CA_CUSTOM_BASE_URL="<your-openai-compatible-base-url>"
  export CA_CUSTOM_API_KEY="<your-custom-api-key>"
  export MAAS_API_KEY="<your-maas-api-key>"
  BUILD_MODEL="custom/deepseek-chat" REVIEW_MODEL="maas/glm-5.3" ca lane myrepo mytask
  ```

  MCP servers inherit the environment they were launched with, so restart the MCP server or
  harness after changing these variables.

## Brief lines: who commits and how the builder verifies

Two lines, each on its own line anywhere in the brief. Since 0.14.0 a brief with at least one `CHECK` line
and neither line runs `COMMIT: runner` and `HANDTEST: batch`; `COMMIT: worker` and `HANDTEST: on` opt
out. A brief with no `CHECK` line runs as `COMMIT: worker` and `HANDTEST: on`, as every brief did before
0.14.0: the worker commits each step and may test by hand.

- `COMMIT: runner`: the runner commits, the builder does not (the first prompt tells it never to run
  `git commit`, `git add`, `git stash` or `git reset`). With more than one numbered step the builder does
  one step per turn. When a builder turn ends with a dirty tree, the runner runs that step's `CHECK` lines
  and, when every one passes, commits `step N: <step title>` with the body "committed by the runner
  (COMMIT: runner)", then sends the next step with a note that the previous one is committed. A `CHECK`
  line belongs to the numbered step above it, and the last step runs every `CHECK` line, so lines after
  the step list gate the last step. A step with no `CHECK` line of its own commits on a dirty tree alone.
  A failing `CHECK` commits nothing and is a normal fix round (`MAX_FIXES`). A step before the last whose
  own lines fail again after that fix round is committed anyway, with the body naming the lines still
  failing; they are carried to the final gate, `state.carriedChecks` lists them (`{ step, lines, head }`)
  and the summary has a `carried checks:` line. The last step is never carried. After the last step, fixes
  are committed as `fix: make the checks pass` or `fix: review findings`. The final gate still runs every
  `CHECK` line and reuses the runner's green runs on identical content. If the runner cannot prove the
  git state (status or HEAD unreadable, staging or commit fails, the tree stays dirty), it commits
  nothing, logs `runner commit off: <why>` (an interruption of kind `runner-commit-off`) and the worker
  commits for the rest of the lane. It is the default when the brief has a `CHECK` line.
- `COMMIT: worker`: the builder commits each step itself.
- `HANDTEST: off`: the builder rule "once every `CHECK` line passes, stop; do not hand-test; add any extra
  case you want as a test file". It needs at least one `CHECK` line and is ignored without one. Without
  `COMMIT: runner` the rule says to stop after the worker's commit.
- `HANDTEST: batch`: no ad hoc hand-testing while building; once every `CHECK` line passes, the builder
  writes ONE throwaway script that exercises the edge cases the brief's rules imply (each invalid-input or
  error rule and its variants: a value missing, repeated, conflicting or malformed, empty input,
  boundaries, error paths), runs it once, fixes what fails, deletes it and ends. Under `COMMIT: runner`
  with several steps, only the last step's prompt carries it. Like `off`, it needs a `CHECK` line. It is
  the default when the brief has a `CHECK` line.
- `HANDTEST: on`: the builder hand-tests as it likes. Any other `HANDTEST:` value warns and leaves
  hand-testing on.

`state.modes` records both (`{ commit, handTest, runnerCommitOff? }`) and `state.runnerCommits` lists
each runner commit with the number of `CHECK` lines it ran.

## Troubleshooting

Run `ca doctor`; every failing row has a fix line. Common ones:

- **Credentials missing or rejected** (exit 3): `ca auth` (or `ca auth --force` to replace a
  rejected key); the summary names the key (AK/SK, MaaS or custom). For a rejected custom key,
  update `CA_CUSTOM_API_KEY` and restart the lane; `ca auth` does not store custom keys.
- **CodeArts CLI not found**: `ca onboard --yes` installs it.
- **Folder not trusted**: `ca onboard --yes` adds the repo to the CodeArts trusted folders.
- **Harness does not show the tools**: restart or reload the harness after setup (Claude
  Code: restart, or `/mcp`).
- **First bash call hangs** (Windows): SHELL points to Git's MSYS `usr/bin/bash.exe`; the
  runner forces `Git/bin/bash.exe`, `ca doctor` shows which one it uses.
- **Model service timeouts**: lanes back off 2, 4, 6 minutes and resume; see
  `interruptions` in the summary.

Env knobs: `BUILD_MODEL`, `REVIEW_MODEL`, `CA_CUSTOM_BASE_URL`, `CA_CUSTOM_API_KEY`, `STALL_S`, `TOOL_STALL_S`, `THINK_S`, `MAX_RETRIES`,
`MAX_FIXES`, `CHECK_TIMEOUT`, `LANE_TIMEOUT`, `NO_COMMIT_S` (900; `0` disables: a running builder
with no new commit this long raises a blocker the lead sees at once), `FIRST_WRITE_S` (300) and `READ_STREAK` (25) (the runner steers a builder
that stays this long or reads this many times without changing a file to make its first change; `0` disables each, a brief line
`WRITE_FIRST: off` disables both), `NO_REVIEW=1`, `STEP_REVIEW=1` (opt in to step reviews), `CA_DASH=0`, `CA_DASH_PORT`,
`CA_REGISTRY`, `CA_CREDENTIALS`, `RATE_WAIT_S` (1800), `RATE_BACKOFF_S` (45), `NET_WAIT_S` (1800),
`CA_MAX_LANES_PER_MODEL` (e.g. `maas/glm-5.3=2,default=4`, `off`), `CA_DASH_HOSTS` (extra dashboard hosts for a proxy).
