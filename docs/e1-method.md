# E1 measurement method

How the E1 experiment (acceptance tests as `CHECK` lines, [lane-performance-plan.md](lane-performance-plan.md) sections 3 to 5) measures route B against route C on workloads S and M.

## Run it

```sh
node tools/bench.mjs --label e1-B-S --route B --workload S --runs 3
node tools/bench.mjs --label e1-C-S --route C --workload S --runs 3
node tools/bench.mjs --label e1-B-M --route B --workload M --runs 3
node tools/bench.mjs --label e1-C-M --route C --workload M --runs 3
node tools/bench-report.mjs --label '^e1-'
```

Add `--ca <path to runner/ca.mjs>` to pin a runner, and `--e2-line "<line>"` to replace route C's E2 line (`COMMIT: runner` by default), or `--e2-line none` to run route C without E2. `--fake` runs the same plumbing against `checks/lib/fake-codearts.cjs` with no model calls. Write those rows elsewhere with `--results <file>`. bench-report skips them unless you pass `--include-fake`.

To compare two runners (or two settings) on the same route, name each with `--variant` and compare them. A row without `--variant` records its route letter as the variant. `--compare` applies the same thresholds and decision text, per workload and overall:

```sh
node tools/bench.mjs --label v-M --route B --workload M --runs 3 --variant v0.12.0 --ca <0.12.0 runner>/ca.mjs
node tools/bench.mjs --label v-M --route B --workload M --runs 3 --variant v0.13.0
node tools/bench-report.mjs --label '^v-' --compare v0.13.0,v0.12.0
```

## Workloads and routes

| | S | M |
| --- | --- | --- |
| Task | `usage.mjs` CLI, the pilot's request and brief | 4-step notes API, `tasks/notes.md` |
| Fixture | `bench/fixture-s` (pilot start revision `29d3851`) | `bench/fixture` |
| Route B CHECK | `node smoke.mjs` (two-case smoke test) | `node checks/api.check.mjs` (29 checks) |
| Route C adds | `CHECK: node checks/accept.check.mjs` (8 cases, from `bench/accept/S.check.mjs`) | nothing: the contract is already a CHECK |
| Hidden suite | `bench/hidden/S.hidden.mjs`, 25 cases | `bench/hidden/M.hidden.mjs`, 43 cases |
| Scope | `usage.mjs` | `server.mjs`, `data/`, `.gitignore` |

Route C appends the runner's own brief lines: `HANDTEST: off` (E1: the runner tells the builder to stop once every CHECK passes, not to hand-test, and to add any extra case as a test file) and `COMMIT: runner` (E2: the runner commits each step once its CHECK lines pass). The rule text lives in `runner/briefmode.mjs`, not in the bench. A scope line puts new files under `checks/` in scope, for route C only. Changing a visible check file is out of scope on every route.

Route D is route C with `HANDTEST: batch` in place of `HANDTEST: off`: once every CHECK passes, the builder writes one throwaway script for the edge cases the brief's rules imply, runs it once, fixes what fails and deletes it. It has no `checks/` scope line, because batch adds no test files. Compare it with `node tools/bench-report.mjs --compare D,C` (or `D,B`).

The hidden suites were written from the request text alone and committed before anyone read `verify.mjs` or `api.check.mjs`. They live in `bench/hidden/`, which bench never copies into a lane, and run only after the lead's fix loop ends.

## Metrics, one row per run

- **wallMs.** From the first `ca lane` call to the last CHECK rerun outside the lane, fix lanes included. Lead preparation is not in it, because the acceptance tests are pre-written. `lead` is `null`. Record the lead's own time separately if it matters.
- **firstCheckPassMs.** The first passing worker check or CHECK gate, from the same start.
- **builderTurns, reviewerTurns.** `step-finish` events per role, from `tools/lane-profile.mjs`.
- **fresh.** Input, output, reasoning and cache write. Cache reads are excluded. The total is what the 25% rule uses, and `freshByRole` splits it into build and review.
- **reported.** The runner's own total (input, output, reasoning and cache read), as the dashboard shows it.
- **fixRounds.** Runner fix rounds actually sent (`state.fixes`, 0.12.0 and later), plus lead fix lanes.
- **outOfScope.** Files changed between the fixture commit and HEAD that fall outside the scope. `tasks/` belongs to the lead and is excluded.
- **hidden.** Passed and total cases, with the names of the failed cases.
- **tags.** Builder turns, wall time and tokens per lane-profile tag (orient, implement, check, hand-test, commit, reply).

## Reading lane-profile

A turn's wall time runs from the previous `step-finish` in the same session, or from the prompt that started the turn, to its own `step-finish`. So it includes tool execution and excludes idle time between prompts. A token field the provider does not report is `null`, shown as `?`, and never zero. On the pilot lane, the tags put hand-testing on turns 7-14 (19 bash calls, 251k tokens). They put the pre-commit `git status` and `git diff` on turn 15 with the commit work. The plan's 7-15 / 16-18 split counts turn 15 as hand-testing.

## Known limits

- The fake server sends no `step-finish` token parts, so dry-run rows have no turns or token metrics.
- On every recorded M lane that passed the visible contract, the M hidden suite also passed in full. On M, expect the hidden pass rate to separate routes only when a route ships a weaker server.
- Wall-time medians include failed runs: a run that never verified still spent its time.
