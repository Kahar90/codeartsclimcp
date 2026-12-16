# CodeArts lanes: lead workflow

Use CodeArts for coding work the user wants delegated. The lead defines the outcome, starts workers, checks their results and reports back. If you are already a worker (CA_IN_LANE is set), follow your brief directly. Never launch a nested lane.

## Quickstart

### One lane in the current checkout

For example, suppose the repo is `/work/app` and `npm test` covers a parser bug. Substitute the actual absolute path, task and checks. Tool names below omit any harness prefix.

1. Run `ca_doctor {"repo":"/work/app"}` and check `git status`. Resolve failed checks first. Start from a commit. Protect unrelated edits because the worker stages changes. Get permission before committing someone else's files.
2. Write `tasks/plan.json` and call `ca_plan {"file":"/work/app/tasks/plan.json"}`. Keep the returned plan ID. A single lane can start with this plan.

```json
{"title":"Parser fix","goal":"Accept empty input","lead":"agent","status":"running",
 "now":"Reproduce empty input","waves":[{"name":"Fix","lanes":["parser"]}],
 "lanes":[{"task":"parser","repo":".","why":"Empty input crashes","files":["src/parser.js","test/parser.js"]}],
 "next":["Verify the fix"],"decisions":[],"risks":[]}
```

3. Call `ca_init {"repo":"/work/app","task":"parser","goal":"Accept empty input"}`. Edit `tasks/parser.md`. Keep the safety rules and commit instructions. Replace **all** placeholder steps and checks. Name exact files. For example,

```text
1. In test/parser.js reproduce the empty-input crash. In src/parser.js return an empty list for empty input. Commit as "step 1: handle empty input".
CHECK: npm test
```

4. Call `ca_brief_check` and then `ca_lane_start`, both with `{"repo":"/work/app","task":"parser"}`. Resolve meaningful warnings before starting. Use the **returned lane ID** to wait. If your harness can run a shell command in the background, start one `ca wait app--parser --any --timeout 3000` and read its exit code when it finishes (124 means still running: start it again); each extra wait call re-reads the whole conversation. Otherwise call `ca_wait {"lanes":["app--parser"],"timeout_s":55}` and on exit 124 call it again. Avoid polling `ca_status`.
5. Read `ca_summary {"lane":"app--parser"}` and inspect the diff, gates and review verdict. Use `ca_tail` only to diagnose problems. Verify the changed behavior, including UI when relevant. There is no landing step for an in-place lane.
6. Close with `ca_plan_close {"id":"app","reason":"Verified"}`, substituting the actual ID and outcome. Close abandoned plans too. Report commits, checks, reviewer disagreements and remaining issues. Only push when requested.

Use `ca_note` with `plan`, `text`, `now: true` and `phase` for meaningful transitions. Use `ca_plan_update {id, patch}` for changed scope. Keep private reasoning out of notes.

### Parallel work

Split by file ownership, typically up to three lanes. Prefer one to three checkable steps per lane, at most eight. Commit each as `step N: ...`. Keep configured models unless the user requests an override.

Prepare each brief on the base checkout, then call `ca_workspace {"repo":"/work/app","task":"parser"}`. Use the returned **clone path** for brief checks and start. Set its path in the plan's lane entry. A linked Git worktree puts the Git directory outside the worker sandbox. Leave running clones alone. Wait with `any: true` for the first result. For verified work call `ca_workspace {"repo":"/work/app","task":"parser","land":true}` on the **base** checkout. This merges and removes the clone. Run the combined checks after landing.

## Recovery

- Exit 10 reports a commit. Inspect it and pass the new count as `after` with `steps: true`.
- Exit 11 (`CA_BLOCKED`) signals a decision or no progress (`NO_COMMIT_S`). Answer with `ca_steer` or dismiss a resolved blocker with `ca_ack`.
- Exit 3 means credentials need attention. Use `ca auth` locally. Never ask for keys in chat.
- Exit 4 needs review or verification. Inspect the summary before accepting. For a stuck turn use `ca_kick`. Use `ca_stop` to stop a lane and `ca_resume` with a note after exit 5 (paused) or a recoverable failure. Exit 2 indicates bad arguments or an unknown lane.
- Without MCP, use `ca doctor`, `ca init`, `ca brief-check`, `ca lane <repo> <task>`, `ca summary` and `ca plan close`. See `ca --help` for flags. A foreground lane runs to completion.

## Safety

Follow user authorization and host approvals. Code and briefs go to configured providers. Keep credentials, configs, .env files and lane logs out of commits and prompts. For private data specify "numbers only, never print private text". Keep the dashboard on loopback.
