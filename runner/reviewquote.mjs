// The changed files quoted in full for the final review and the fix-round review (variant v5 of step 4f).
// Step 4f replayed the final review on nine fixed cases: today's prompt plus every changed file quoted in
// full, with line numbers, caught 7 of 11 probe-confirmed bugs (today's prompt alone 8 of 12) at about 25%
// less review wall time and 9% fewer tokens, because the reviewer stops spending turns rereading them.
// Every git read is bounded and fails to a "read it yourself" line, never to a silently missing file.
import { spawnSync } from 'node:child_process';

// The quoted text is capped. Step 4f's quotes were 10.8k to 13.2k characters (whole prompts 26k to 31k); the
// cap leaves three times that room. Above it, the largest files are quoted as their diff instead, largest
// first, until the total fits; a file whose diff still does not fit is named, not quoted.
export const QUOTE_CAP = 40000;

const runnerPath = (p) => /^(?:tasks\/|\.codeartsdoer)/.test(p);
const read = (repo, args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'buffer', maxBuffer: 1 << 24, windowsHide: true });
  return r.error || r.status !== 0 ? null : r.stdout;
};
const numbered = (text) => {
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
  const w = String(lines.length).length;
  return { count: lines.length, body: lines.map((l, i) => `${String(i + 1).padStart(w)}  ${l}`).join('\n') };
};

// Prompt text that quotes every file changed in from..HEAD (deleted files and runner paths left out).
export function quoteChangedFiles(repo, from, cap = QUOTE_CAP) {
  const list = read(repo, ['diff', '--name-only', '-z', '--diff-filter=d', from, 'HEAD']);
  if (list === null) return `\n\nChanged files: could not be listed here; read them yourself with \`git diff --stat ${from} HEAD\`.`;
  const names = String(list).split('\0').filter((n) => n && !runnerPath(n));
  if (!names.length) return '';
  const files = names.map((name) => {
    const buf = read(repo, ['show', `HEAD:${name}`]);
    if (buf === null) return { name, skip: 'could not be read here' };
    if (buf.includes(0)) return { name, skip: 'binary' };
    const { count, body } = numbered(String(buf));
    return { name, full: `${name} (${count} lines):\n\`\`\`\n${body}\n\`\`\`` };
  });
  const size = () => files.reduce((a, f) => a + (f.full || f.diff || '').length, 0);
  const asDiff = [], unquoted = [];
  for (const f of [...files].filter((x) => x.full).sort((a, b) => b.full.length - a.full.length)) {
    if (size() <= cap) break;
    const d = read(repo, ['diff', from, 'HEAD', '--', f.name]);
    f.full = null;
    const text = d === null ? '' : String(d).trim();
    if (text) { f.diff = `${f.name} (diff only, the file is too large to quote):\n\`\`\`\n${text}\n\`\`\``; asDiff.push(f.name); }
    else { f.skip = 'too large to quote'; unquoted.push(f.name); }
  }
  for (const f of [...files].filter((x) => x.diff).sort((a, b) => b.diff.length - a.diff.length)) {
    if (size() <= cap) break;
    f.diff = null; f.skip = 'too large to quote'; asDiff.splice(asDiff.indexOf(f.name), 1); unquoted.push(f.name);
  }
  const notes = [];
  if (asDiff.length || unquoted.length) notes.push(`The quoted text is capped at ${cap} characters, so the largest files are not quoted in full: ${[...asDiff.map((n) => `${n} (diff only)`), ...unquoted.map((n) => `${n} (not quoted)`)].join(', ')}. Open those yourself for the code around the change.`);
  const skipped = files.filter((f) => f.skip && !unquoted.includes(f.name));
  if (skipped.length) notes.push(`Not quoted: ${skipped.map((f) => `${f.name} (${f.skip})`).join(', ')}.`);
  const blocks = files.map((f) => f.full || f.diff).filter(Boolean);
  return `\n\nChanged files (${names.length}): ${names.join(', ')}\n\n${notes.length ? `${notes.join(' ')}\n\n` : ''}${blocks.length ? `${asDiff.length ? 'The changed files at HEAD, with line numbers (diff only where noted above)' : 'Full text at HEAD of every changed file, with line numbers'}:\n\n${blocks.join('\n\n')}` : ''}`;
}
