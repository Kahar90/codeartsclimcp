# Review role (scoped, on by default)
Every lane review (final, fix round, each step) runs on the private lane server as the **plan** agent; the builder runs its own sessions as
the default/build agent (see `agent: 'plan'` prompts in `runner/lane.mjs`).
When the private server starts, `runner/server.mjs` computes one child environment through `runner/reviewrole.mjs`, scoping **only `agent.plan`**:
- `agent.plan.prompt` becomes a focused read-only reviewer: work under the lead, follow the full/fix/step prompt and every requirement including
  output format, read needed source but not prepared source, no parent preflight or replanning, never read live lane logs, never rerun CHECK
  gates, never edit, commit or run a mutating shell, report concrete bugs with file/line evidence, end with numbered item list and VERDICT.
- `agent.plan.permission` denies `edit`, `write`, `apply_patch` and `deleteFile`.
No mutation allow is inserted. Provider credentials/config, builder settings, plan model/options and unrelated permissions are preserved. A coarse
permission (single `allow`/`ask`/`deny` string) stays as its `'*'` catch-all before the specific denies, so non-mutation tools keep the rule.
On by default. Builders use another agent and are unaffected; only review sessions get the role. No model, reasoning, quality gate or final
acceptance changes.
## Turn it off
```sh
CA_REVIEW_ROLE=native ca lane <repo> <task>
```
An **unknown** value, or an `OPENCODE_CONFIG_CONTENT` present but not a JSON object, fails visibly instead of applying a partial role. Neither
the raw value nor config body is printed (it can carry the provider key).
## Scope
- **Private Server start only:** `runner/server.mjs` `start()` computes the child env once for the spawn and redacted `CA_DUMP_ENV`; the debug
  dump matches the spawn with secrets redacted. Global `caEnv` and user/harness config are untouched.
- **`agent.plan` only:** builder, other agents and the provider block pass by value.
- **Pure and testable:** `reviewRoleConfig(config)` and `reviewRoleEnv(env)` have no I/O or dependencies, so tests need no server.
## Env summary
| Value | Effect |
|---|---|
| unset / blank / `default` | Scoped read-only reviewer role on `agent.plan`, mutation tools denied |
| `native` | Prior environment exactly, nothing injected |
| anything else | Error (server start fails visibly) |
## Tests
`node checks/reviewrole.check.mjs` covers config/environment preservation, caller immutability, permission forms (absent, coarse string,
object, wildcard), `native`/unknown/malformed behaviour, and a fake private-server capture: real `Server` against fake `codearts serve`, reading
redacted `CA_DUMP_ENV` to prove role and denies reach the child while provider key stays redacted. No model used.
