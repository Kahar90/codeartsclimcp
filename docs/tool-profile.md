# Tool profile (opt-in)
The live CodeArts backend exposes about 80 tools, so every `prompt_async` request ships the full tool schema. A coding lane only needs a
handful. `CA_TOOL_PROFILE=core` trims that schema on the private lane server, cutting irrelevant tool/context overhead per request.
**Opt-in and off by default.** A brief with no `TOOL_PROFILE:` header and no environment value behaves as before: request unchanged, nothing extra fetched.
## Select it per lane (brief header)
`ca init` writes coding briefs from `templates/brief.md`, which carries the header
```
TOOL_PROFILE: core
```
so a newly scaffolded coding lane opts into core with no environment change. The lane selects the mode **once**, before its private server
starts, and records it in lane state (`toolProfile`). Precedence, highest first:
1. `CA_TOOL_PROFILE` in the environment, including explicit empty value (means `full`).
2. `TOOL_PROFILE:` in the brief (`core` or `full`).
3. Neither present (legacy brief, no variable): `full`, as before.
Old briefs and direct Server callers stay `full`; scaffolded briefs opt into `core`; `CA_TOOL_PROFILE=full` escapes for broader tasks. The lane
reads brief and env only (never writes `process.env` or user config): no leak across lanes or global config.
## Enable it by environment
Set the variable for the lane process (overrides any brief header, per lane):
```sh
# one lane
CA_TOOL_PROFILE=core ca lane <repo> <task>

# or for this shell, every lane started from it
export CA_TOOL_PROFILE=core
```
Revert by unsetting it (the brief header then decides) or setting `CA_TOOL_PROFILE=full`.
## What it does
For `POST /session/:id/prompt_async` requests **only**, when the profile is `core`:
1. The server reads `GET /experimental/tool/ids` from the same private lane server once and caches it for that server's lifetime (restart clears cache).
2. It denies every non-core tool id by adding `tools: { <id>: false }` to the outgoing request.
Core tools (never added, never altered, so inherited permissions stay inherited): `bash`, `read`, `glob`, `grep`, `edit`, `write`, `apply_patch`, `question`.
Properties:
- **Deny only.** Never inserts `true` or alters a core id, preserving inherited core/plan read-only permissions. Caller `tools` entries kept
  (explicit `false` stays `false`); for reported non-core ids the deny map wins, so no unrelated known, future or duplicate id stays enabled.
  Unreported ids keep caller values; only endpoint-listed ids are denied.
- **Other fields intact.** `agent`, `parts` and all other fields unchanged; new body and `tools` object built; caller's request never mutated.
- **No new network.** Only extra call is `/experimental/tool/ids` on the same private local server, bounded by a 5 s timeout.
## Limitations
- **`prompt_async` only.** Session creation, aborts, health checks and event streams untouched.
- **Fail visible, never silent.** An unknown `CA_TOOL_PROFILE` value, or unavailable/malformed metadata, fails the request with a clear error.
- **No change to model, reasoning, quality gates, review or permissions** beyond the explicit non-core denies.
- **Token savings are not asserted here.** Enable only after measuring real provider token counts and confirming inherited permissions on your backend.
## Env summary
| Value | Effect |
|---|---|
| unset | Use the brief's `TOOL_PROFILE:` header; a brief without one stays `full` |
| `full` | Off: request unchanged, no metadata fetch |
| `core` | Deny every non-core tool id on `prompt_async` requests |
| anything else | Error (the request fails visibly) |
## Tests
`node checks/toolprofile.check.mjs`: off/on paths, explicit caller denies, per-server cache and reset on restart, malformed/unavailable metadata,
`prompt_async`-only scope, and no mutation of outgoing request or caller's body. `node checks/briefprofile.check.mjs`: per-lane selection, the
`TOOL_PROFILE:` header from `ca init`, environment override (including empty), legacy briefs, prompt denies from a `core` brief, and no mutation
of `process.env` or another lane's server.
