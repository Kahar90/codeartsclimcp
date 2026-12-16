TOOL_PROFILE: core   (this lane's private server keeps only the core coding tools; set to full, or set CA_TOOL_PROFILE=full, for a broader task)
You are working in a git repo (current directory). <one sentence goal, the files to touch, the stack>.
Do the steps in order. After each step that works, run its checks, then
`git add -A && git commit -m "step N: <summary>"` (N = the step number; the dashboard tracks
progress from it). Do not ask questions; decide and keep going. Follow this brief directly; do not write another plan
or restate the requirements. Read only relevant code and keep tool output focused.

1. <step: exact behaviour, file names>. Commit.
2. <step>. Commit.
...

Work only on the named files. Do not delegate, start other lanes or change the brief.

Safety rules
- Never kill processes you did not start (no taskkill / Stop-Process on chrome, node or git).
- Never change file permissions or ownership (no icacls, takeown, chmod).
- Do not launch browsers or write your own browser scripts; use only the checks below.
- If `git commit` fails, do NOT try workarounds: stop and put the exact error in your final reply.

Checks: run targeted checks for changed behavior before committing. Run each check in the foreground with a timeout (for example `timeout 600 node checks/x.check.mjs`); never sleep-poll a background job (`sleep N; cat log`), because every idle turn replays the whole context. Do not repeat the full suite for every step. The runner runs the CHECK lines once when you finish and sends failures back for fixes.
CHECK: <exact command, e.g. npm run typecheck>
CHECK: <another command, e.g. npm test>
Optional: put `CHECK_PARALLEL: 8` on its own line to run independent CHECK lines side by side (1 by
default, because checks may depend on order; capped at 8). The CHECK_PARALLEL env var overrides it.
Constraints: no em dashes anywhere. Only touch <files>. Numbers only, never print private data.

Final reply: the steps with their commit hashes, and anything skipped.
