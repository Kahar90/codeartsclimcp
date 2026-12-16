# CodeArts lanes
![The Office view: lead, builder and reviewer at work with a live lane window](docs/images/office.png)

*The Office view on built-in demo data: follow the lead, builder and reviewer as lanes work.*

**Hand coding work to the Huawei CodeArts agent from the coding agent you already use.**

Your agent (Claude Code, Kiro, Cursor, Codex, opencode, VS Code) plans the work. A CodeArts **lane** writes code, commits each step, runs your
tests, fixes failures and gets a review. You read one summary and decide.

[Quick install](#quick-install) | [Use it](#use-it) | [Visual tour](#visual-tour) | [Reference](#reference)
## Quick install
Send your coding agent this prompt:
```text
Set up CodeArts lanes by following
https://raw.githubusercontent.com/Kahar90/codeartsclimcp/main/INSTALL.md
```

It installs everything, connects itself and runs a short test lane. Setup is once per machine; every repo works afterwards. Needs Node 20+,
git and a Huawei Cloud account with CodeArts access; the agent handles the CodeArts CLI, config and trust. Runs on Windows, macOS and Linux.

**Your only step:** a browser tab asks for Huawei Cloud keys. Create an AK/SK at
[CodeArts CLI auth settings](https://codearts.ap-southeast-1.huaweicloud.com/portal/settings/cli-auth), paste and Save. Keys stay on your
computer, never through chat.

<img src="docs/images/keys-form.png" alt="The local keys form opened by setup" width="420">
## Use it
Restart your coding agent once, then ask in any repo:

| Your agent | Type |
|---|---|
| Claude Code | `/codearts-build add a /health endpoint with a test` |
| Kiro | `#codearts-lanes add a /health endpoint with a test` |
| Cursor, Codex, opencode, VS Code | `Use CodeArts lanes to add a /health endpoint with a test` |

A non-git folder is fine: the agent makes it a repo before the first lane. It splits the goal into steps, starts lanes, waits, checks results,
and reports what was built, the commits and the review verdict. Its registered plan shows phase, latest activity and update age on the dashboard.
## Visual tour
Screenshots use **built-in demo data** (`?demo=1`), so no real project appears; open **http://127.0.0.1:4777** to watch your own lanes.

### Control room: what needs you, first
Plans and lanes show duration. Hover, focus or tap the **Time** chip on a plan (Lanes) or Office runstrip for the breakdown: lead planning,
lanes running, lead between lanes, lead verifying, plus worker time per phase and lane.

![The Control room groups every lane into Needs you, Running, Done and Ended](docs/images/lanes-control-room.png)

Lanes home groups all lanes from all projects into **Needs you**, **Running**, **Done** and **Ended**, with reason, age and one-click fix.
Nothing leaves Needs you by itself: each row has Resume, Kick or Mark handled.

### Plan and waves: watch a goal split into steps
![The plan view shows waves, the current step and the decisions log](docs/images/lanes.png)

A plan shows waves of lanes, each lane's current step and the agent's recorded decisions. At top: the lead's phase, latest activity and
update age; a stale age means no update, not that the agent stopped.

### Lane detail: transcript, brief, steering and checks
![Lane progress, token usage, brief steps and steering controls](docs/images/lane-detail.png)

Open a lane for its live transcript, brief, steering box and checks run before done. Step counts come from committed `step N:` evidence; a
partial lane keeps its partial count and the plan stays active while the lead verifies. Worker questions and actionable tool failures wake
the lead via `ca wait` with `CA_BLOCKED`, including during the final reviewer; the lead replies with `ca steer` or marks it with `ca ack`.
## Reference
### Why it is safe to leave running
- **Checked, not trusted:** the runner runs your test commands on done; failures return to the agent (up to 3 rounds); uncommitted work is never done.
- **Honest about checks:** unrun checks read `unverified` (exit 4), failing read `checks failing` (exit 1); only a real breakdown reads `failed`.
- **Never silently stuck:** a watchdog tells running from stuck, resumes stalled sessions and backs off on model service problems. Rate limits,
  network drops and a sleeping laptop are waited out; `rate limited`, `offline` or `queued` lanes continue.
- **Clear when wrong:** a rejected key ends the lane in seconds and names the key (`ca auth --force`).
- **Reviewed:** a separate read-only reviewer reads every lane's work first.
- **You stay in control:** starting, steering and stopping ask for approval; everything is a normal git commit you can inspect or revert.
### Controls and tokens
Anyone watching can **kick** a stuck turn (`ca kick`), **resume** a paused, failed, stopped or DEAD lane (`ca resume`, optional note applied
first), or **mark handled** (`ca ack`) to clear Needs you. Views show tokens per agent and model, per lane and per plan.
### Keep it current
- `ca --version` shows the version; `ca update` installs latest and refreshes agent config; `ca doctor` checks all and names each fix command.
- Newer releases print a one-line stderr notice, show a dashboard pill and warn in `ca doctor`; `ca update --check` prints version and news,
  `ca update` installs it (restart agent and dashboard). `CA_NO_UPDATE_CHECK=1` disables it (no notice, no network).
- `ca uninstall` removes exactly what setup added and nothing else (`--keys` also deletes saved keys). See the [changelog](CHANGELOG.md).
### Privacy
Code and briefs go to Huawei Cloud models. Keys stay local (Windows: user-encrypted; elsewhere a user-only file), never in the repo or shown to the agent.
### More
- [Manual setup](docs/manual-setup.md): run setup yourself or for CI. [Reference](docs/reference.md): commands, exit codes, health, models, troubleshooting.
- [Lead workflow](docs/workflow.md): how the agent plans, briefs and verifies lanes.
- [Real-client checklist](docs/client-checklist.md): 10-minute test for Kiro, Cursor, VS Code.
- [Screenshot sources](docs/images/README.md): how images were captured; [AGENTS.md](AGENTS.md), [INSTALL.md](INSTALL.md): instructions for coding agents.
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Security: [SECURITY.md](SECURITY.md).
