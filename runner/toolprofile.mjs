// Opt-in per-lane core tool profile: CA_TOOL_PROFILE=core denies non-core tool ids on this lane's private server.
// Pure logic: no I/O, so the check can exercise it without a CodeArts server.
export const CORE_TOOLS = Object.freeze(['bash', 'read', 'glob', 'grep', 'edit', 'write', 'apply_patch', 'question']);
const CORE = new Set(CORE_TOOLS);

// ""/unset and "full" mean unprofiled; "core" opts in; anything else is "unknown" and fails visibly.
export function profileMode(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === '' || v === 'full') return 'full';
  if (v === 'core') return 'core';
  return 'unknown';
}

// Choose once per lane: explicit env value (including "") wins over the brief; undefined/null defers to TOOL_PROFILE:.
// Unknown values throw so a typo never becomes a silent off or an unprofiled request.
export function selectToolProfile(brief, envValue) {
  if (envValue !== undefined && envValue !== null) {
    const mode = profileMode(envValue);
    if (mode === 'unknown') throw new Error(`tool profile: unknown CA_TOOL_PROFILE "${envValue}" (expected "core", "full" or unset)`);
    return mode;
  }
  const header = (String(brief ?? '').match(/^\s*TOOL_PROFILE:\s*(\S+)/m) || [])[1];
  if (header === undefined) return 'full';
  const mode = profileMode(header);
  if (mode === 'unknown') throw new Error(`tool profile: unknown TOOL_PROFILE "${header}" (expected "core", "full" or unset)`);
  return mode;
}

// /experimental/tool/ids must be a non-empty array of non-empty strings; [] is rejected so a version skew
// cannot make core deny nothing while labelling the request profiled.
export function parseToolIds(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.some((id) => typeof id !== 'string' || id === '')) {
    throw new Error('tool profile: /experimental/tool/ids returned malformed metadata');
  }
  return raw;
}

// Deny every non-core id (never insert true or core ids, caller's entries kept); returns a new body.
export function applyCoreProfile(body, toolIds) {
  const deny = {};
  for (const id of toolIds || []) if (typeof id === 'string' && id && !CORE.has(id)) deny[id] = false;
  return { ...body, tools: { ...(body.tools || {}), ...deny } };
}
