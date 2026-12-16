// Pure brief lint for `ca brief-check` and `ca lane`: protected-dependent and missing-check-file warnings.
// Caller passes listFiles() and readFile(rel); no fs or child_process here.
const PROTECTED_RE = /\b(?:do not|don't|never)\s+(?:edit|touch|change|modify)\b/i;
const NUM_STEP_RE = /^\s*\d+\.\s+/;
const CHECK_RE = /^\s*(?:[-*]\s*)?CHECK:\s*(.+?)\s*$/i;
// Relative script path after node/python/bash/sh: the CHECK worth validating.
const SCRIPT_RE = /\b(?:node|python|python3|bash|sh)\b\s+(?:"([^"]+\.[A-Za-z0-9]+)"|'([^']+\.[A-Za-z0-9]+)'|((?:\.?\/)?[^\s'"]+\.[A-Za-z0-9]+))/i;

const isPathLike = (t) => /[\\/]/.test(t) || /\.[A-Za-z0-9]{1,8}$/.test(t);
const norm = (p) => String(p).trim().replace(/^[`"']+|[`"']+$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/[.,:;]+$/, ''); // a path ending a sentence keeps no period

function tokens(text) {
  const out = [];
  for (const m of String(text).matchAll(/`([^`\n]+)`/g)) { const t = norm(m[1]); if (t) out.push(t); }
  for (const m of String(text).matchAll(/[A-Za-z0-9_.@-]+(?:[\\/][A-Za-z0-9_.@-]+)+\/?/g)) { const t = norm(m[0]); if (isPathLike(t)) out.push(t); }
  for (const m of String(text).matchAll(/(?:^|[\s(])([A-Za-z0-9_@-]+\.[A-Za-z0-9]{1,8})(?=$|[\s),.;:])/g)) { const t = norm(m[1]); if (isPathLike(t)) out.push(t); }
  return [...new Set(out)];
}

// Only the clause a protecting phrase opens is protected; a sentence ends at ". " or line end, not a path dot.
const PROTECTED_G = new RegExp(PROTECTED_RE.source, 'gi');
export function protectedClauses(text) {
  const t = String(text); const out = [];
  for (const m of t.matchAll(PROTECTED_G)) {
    const rest = t.slice(m.index); const end = rest.search(/[.;!?](\s|$)/);
    out.push(end >= 0 ? rest.slice(0, end + 1) : rest);
  }
  return out.join(' ');
}
export function lintBrief({ repo, briefText, listFiles, readFile } = {}) {
  const files = new Set((listFiles ? listFiles() : []).map((f) => norm(f)).filter(Boolean));
  const lines = String(briefText || '').split(/\r?\n/);
  const warnings = [];

  const protectedFiles = new Map();
  lines.forEach((text, i) => {
    if (!PROTECTED_RE.test(text)) return;
    const rule = text.trim();
    for (const t of tokens(protectedClauses(text))) for (const f of files) {
      if (f === t || f.startsWith(t.endsWith('/') ? t : t + '/')) if (!protectedFiles.has(f)) protectedFiles.set(f, { rule, line: i + 1 });
    }
  });

  const changed = new Set();
  lines.forEach((text) => {
    if (!NUM_STEP_RE.test(text)) return;
    for (const t of tokens(text)) if (files.has(t)) changed.add(t);
  });

  for (const [f, meta] of protectedFiles) {
    if (changed.has(f)) continue;
    let body = ''; try { body = readFile ? String(readFile(f) ?? '') : ''; } catch { body = ''; }
    const references = [];
    for (const c of changed) {
      const base = c.split('/').pop();
      if (body.includes(c) || (base && body.includes(base))) references.push(c);
    }
    if (references.length) warnings.push({ kind: 'protected-dependent', file: f, references, rule: meta.rule, line: meta.line });
  }

  lines.forEach((text, i) => {
    const m = text.match(CHECK_RE);
    if (!m) return;
    const cmd = m[1].replace(/`/g, '');
    const sm = cmd.match(SCRIPT_RE);
    if (!sm) return;
    const p = norm(sm[1] || sm[2] || sm[3] || '');
    // Only a relative path is checked: skip root-level or Windows-drive absolute paths.
    if (!p || /^([\\/]|[A-Za-z]:[\\/])/.test(p) || files.has(p)) return;
    warnings.push({ kind: 'missing-check-file', file: p, line: i + 1 });
  });

  return warnings;
}
