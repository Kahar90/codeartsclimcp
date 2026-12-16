// Scoped read-only reviewer role on the private lane server: overrides only agent.plan (prompt and
// mutation-tool denies), carrying provider, build agent, plan model and other permissions through.
// Pure except reviewRoleEnv; reviewRoleEnv fails visibly and never prints the config (may carry keys).

// Mutation tools a reviewer must never use; only ever set to "deny".
export const REVIEW_ROLE_MUTATION_TOOLS = Object.freeze(['edit', 'write', 'apply_patch', 'deleteFile']);

export const REVIEW_ROLE_PROMPT = [
  'You are the independent read-only reviewer working under the lead.',
  'Follow the full review, fix-round or step prompt you were given and satisfy every requirement it states, including the requested output format.',
  'Serve the task only: read the source you need. Complete source supplied in the prompt counts as read. Diffs, excerpts and truncated context do not replace missing surrounding source; read every relevant omitted range.',
  'Do not run the parent preflight, planning or replanning, do not read live lane logs, and do not rerun the CHECK gate commands.',
  'You are read-only: never edit or create files, never commit, and never run a mutating shell command. Use read-only inspection (read, glob, grep and similar) only.',
  'Report concrete bugs with the file and line evidence, then finish with the requested output format (the numbered item list and the final VERDICT line).',
].join('\n');

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// ""/unset and "default" keep the scoped role; "native" keeps prior env; anything else is "unknown" (typo fails visibly).
export function reviewRoleMode(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === '' || v === 'default') return 'default';
  if (v === 'native') return 'native';
  return 'unknown';
}

// A coarse allow/ask/deny string becomes the "*" catch-all; an object is copied; anything else is malformed.
function permissionFor(perm) {
  if (perm === undefined) return {};
  if (typeof perm === 'string' && ['allow', 'ask', 'deny'].includes(perm)) return { '*': perm };
  if (isObject(perm)) return { ...perm };
  throw new Error('review role: agent.plan.permission must be an allow/ask/deny string or a JSON object');
}

// Return a new config with the scoped role on agent.plan; malformed input fails visibly and input is never mutated.
export function reviewRoleConfig(config) {
  const src = config === undefined ? {} : config;
  if (!isObject(src)) throw new Error('review role: explicit config must be a JSON object');
  if (src.agent !== undefined && !isObject(src.agent)) throw new Error('review role: explicit config agent must be a JSON object');
  const agent = src.agent || {};
  if (agent.plan !== undefined && !isObject(agent.plan)) throw new Error('review role: explicit config agent.plan must be a JSON object');
  const plan = agent.plan || {};
  const permission = permissionFor(plan.permission);
  for (const tool of REVIEW_ROLE_MUTATION_TOOLS) permission[tool] = 'deny';
  return { ...src, agent: { ...agent, plan: { ...plan, prompt: REVIEW_ROLE_PROMPT, permission } } };
}

// Merge the scoped role into OPENCODE_CONFIG_CONTENT on a copy of env; "native" returns env unchanged.
// Unknown role or unparseable config fails visibly; raw value/config is never printed (may carry the provider key).
export function reviewRoleEnv(env) {
  const src = isObject(env) ? env : {};
  const role = src.CA_REVIEW_ROLE ?? (process.platform === 'win32' ? Object.entries(src).find(([k]) => k.toUpperCase() === 'CA_REVIEW_ROLE')?.[1] : undefined);
  const mode = reviewRoleMode(role);
  if (mode === 'native') return env; // prior environment exactly: nothing added, same object back
  if (mode === 'unknown') throw new Error('review role: unknown CA_REVIEW_ROLE (expected "default" or "native")');
  const raw = src.OPENCODE_CONFIG_CONTENT;
  let config;
  if (raw === undefined || raw === '') config = {};
  else {
    try { config = JSON.parse(raw); }
    catch { throw new Error('review role: OPENCODE_CONFIG_CONTENT is not valid JSON'); }
  }
  return { ...src, OPENCODE_CONFIG_CONTENT: JSON.stringify(reviewRoleConfig(config)) };
}
