# Measuring delivery speed
Measure the whole path to checked, reviewed code: a shorter build is not faster delivery if it adds a review fix round or lead work.
`node tools/bench.mjs --label baseline --runs 3 --ca <baseline runner/ca.mjs>` copies the fixed four-step notes API fixture into temp repos.
Each run covers builder, checks, independent review, review fixes and follow-up lanes; it passes only if the final lane reports `done`, its
reviewer reports `ready` and the API contract passes again outside the lane. Results: gitignored `bench/results.jsonl`; logs stay outside the repo.
Repeat with the candidate and another label, keeping fixture, run count, models, review settings and machine identical. Compare passing-run
medians; report failures and time; never call deterministic check speedup end-to-end model speedup. Provider queueing, retries and token limits
affect benchmarks: keep phase timings, avoid universal claims from small samples.
Baseline (November 10, 2026, Windows, 0.7.1): three passes at 321.359, 410.994, 546.483 s; median **410.994 s**, default flash builder,
GLM 5.3 final reviewer, no checks or reviews disabled. First combined candidate (`c498fdf`): 546.214, 547.428, 730.971 s; median **547.428 s**,
slower. Exploratory single run `64b32cb`: 410.070 s. Neither meets the 50% target (205.497 s): review and repair dominate. Measure further
changes with the same fixture and gates.
Lead responsiveness: measure event-to-alert latency independently with the scripted fake server, since model response time differs from the
runner's time to make a question visible via `ca wait`, status and dashboards. The lead keeps waiting with step events enabled and acts on
`CA_BLOCKED`; visibility does not answer the worker.
## Using the delivery improvements
For independent CHECK lines, put `CHECK_PARALLEL: 4` in the brief (default sequential: one check may depend on another); env `CHECK_PARALLEL`
overrides the brief, `0` forces sequential. Results keep CHECK order; every executed result stays visible even when another line fails.
Worker checks use `node tasks/<task>.lane/check.mjs <N|all>`. Results are reused in that lane when command and tested source content match,
including across a commit; failures, unreadable content, mutations and dirty submodules do not qualify. The final gate revalidates content
before accepting reused results.
The first builder prompt includes a bounded packet of explicitly named source files; final review gets prepared brief and diff context.
Omitted files still need reading when relevant; the reviewer remains responsible for every requirement. A review beyond the speculative polling
budget continues in its existing session instead of restarting on the same commit.
A focused repair review reuses the healthy reviewer session when model and completed-turn evidence match, but must return a fresh answer; an
old cached verdict cannot approve the fix. A queued async turn owns its start allowance; if reuse is unsafe, start fresh. Once full final review
covers completed work, no optional step review starts.
The lead can steer, stop or kick the reviewer during final review. Taking over a speculative review preserves its session instead of aborting;
control and watchdog checks continue. Review watchdog continuations keep read-only instructions. Any change to reviewed commit or working tree
invalidates approval.
## Reserving the shared model for foreground builders
Early step reviews usually share the fast builder model, so parallel lanes and step reviews compete for one token-per-minute budget.
`runner/reviewbudget.mjs` makes step reviews postpone while another lane is alive, unfinished, not queued and building or fixing on the same
model. Dead, finished, review-only and queued peers reserve nothing; a different model and the lane's own builder never block. One lane keeps
immediate step review; mandatory final review is never gated. Built-in flash-fast shares flash's provider quota, so both names are one model;
the same name on another provider differs.
While postponed, the lane publishes bounded `stepReviewDeferred` (`model`, `peers`, `steps`, one-line `reason`) without advancing its reviewed
hash or dropping pending step evidence. When competing builders stop, the next eligible early review coalesces all unreviewed steps; final
review covers the required range. The cost is early warning latency: a bug may surface later. Early warning is convenience; final review and
CHECK gates remain the authority.
