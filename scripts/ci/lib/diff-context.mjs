/**
 * Compact, diff-only context for PR model reviews.
 *
 * Only lines actually added/removed by the PR are sent. Unchanged files,
 * context lines, generated bundles and lockfiles stay out, so token spend is
 * proportional to the real change rather than to repository size.
 */

export const AI_TEXT_CAP = 3600;
const MAX_FILES = 6;
const MAX_LINE = 240;

const SKIP = /^(package-lock\.json|frontend\/|cloud-functions\/|.*\.map$|.*\.min\.js$)/;
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|sql|ya?ml)$/;
const DOC = /\.(md|txt|json)$/;

function priority(p) {
  if (p === 'package.json') return 1;
  if (CODE.test(p)) return 0;
  if (DOC.test(p)) return 2;
  return 1;
}

/** Strip diff metadata and context lines, keeping hunk headers and +/- lines. */
export function compactPatch(patch, maxChars = 1200) {
  const lines = String(patch ?? '').split('\n');
  const kept = [];
  let size = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (i < 6 && /^(\+\+\+|---)/.test(line)) continue;
    if (!/^(@@|[+-])/.test(line)) continue;
    const s = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line;
    if (size + s.length + 1 > maxChars) {
      kept.push('… (truncated)');
      break;
    }
    kept.push(s);
    size += s.length + 1;
  }
  return kept.join('\n');
}

/**
 * Build a bounded PR-only review context, preferring source changes over docs.
 * @param {Array<{filename:string,status:string,additions?:number,deletions?:number,patch?:string}>} files
 */
export function buildPrDiffContext(files, { cap = AI_TEXT_CAP, maxFiles = MAX_FILES } = {}) {
  const candidates = (files ?? [])
    .filter((f) => f && f.patch && f.status !== 'removed' && !SKIP.test(f.filename))
    .sort((a, b) => priority(a.filename) - priority(b.filename));

  const chunks = [];
  const used = [];
  let size = 0;
  for (const f of candidates.slice(0, maxFiles * 2)) {
    if (chunks.length >= maxFiles) break;
    const header = `--- ${f.filename} (${f.status}, +${f.additions ?? 0}/-${f.deletions ?? 0})`;
    const perFile = Math.min(1200, Math.max(200, cap - size - header.length - 4));
    if (perFile < 200) break;
    const body = compactPatch(f.patch, perFile);
    if (!body) continue;
    const block = `${header}\n${body}`;
    if (size + block.length + 2 > cap) break;
    chunks.push(block);
    used.push(f.filename);
    size += block.length + 2;
  }
  return {
    text: chunks.join('\n\n'),
    stats: { files: used.length, chars: size, candidates: candidates.length },
  };
}
