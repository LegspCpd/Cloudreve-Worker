#!/usr/bin/env node
// Issue triage: decide labels from the LATEST body, check template completeness
// and find near-duplicates.
//
// Runs on opened / edited / reopened. Every run recomputes the full target set
// of managed labels and diffs it against the current labels, so editing an issue
// into shape flips the labels back (`needs-template` is removed, `needs-info`
// clears, `triage/ready` is added). The model chooses the target set when
// configured; the mechanical rules are the fallback when it is not.
//
// Only managed labels are ever added or removed, and issues are never auto-closed.
import {
  HttpError,
  addLabels,
  annotate,
  apiJson,
  deleteStickyComment,
  ensureLabel,
  readEvent,
  removeLabel,
  repo,
  stickyComment,
  stepSummary,
} from './lib/github.mjs';
import { askJson, aiConfigured } from './lib/ai.mjs';
import {
  TRIAGE_LABELS,
  analyzeIssue,
  buildLabelReview,
  fallbackTargetLabels,
  labelDiff,
  normalizeTargetLabels,
} from './lib/issue-labels.mjs';

const MARKER = '<!-- issue-triage -->';

const event = readEvent();
const issue = event.issue;
if (!issue) {
  console.log('Not an issue event, skipping');
  process.exit(0);
}
if (issue.user?.type === 'Bot') {
  console.log('Issue filed by a bot, skipping');
  process.exit(0);
}

const number = issue.number;
const labels = new Set((issue.labels ?? []).map((l) => l.name));
const title = (issue.title ?? '').trim();
const body = (issue.body ?? '').trim();
const currentLabels = [...labels];

for (const [name, color, desc] of TRIAGE_LABELS) await ensureLabel(name, color, desc);

// ---------------------------------------------------------------------------
// Possible duplicates: search old issues by title keywords, then compare
// character bigram similarity
// ---------------------------------------------------------------------------
function bigrams(s) {
  const t = s.replace(/[[\]【】()（）`#*_]/g, ' ').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const set = new Set();
  for (let i = 0; i < t.length - 1; i += 1) set.add(t.slice(i, i + 2));
  return set;
}

function similarity(a, b) {
  const [x, y] = [bigrams(a), bigrams(b)];
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const g of x) if (y.has(g)) inter += 1;
  return inter / (x.size + y.size - inter);
}

function searchTerms(t) {
  const words = t
    .replace(/\[[^\]]*\]/g, ' ')
    .split(/[\s,，。:：;；、/|]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !/^(bug|feat|feature|error|help|about|the|and|for|with|not)$/i.test(w));
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 2);
}

let duplicate = null;
const terms = searchTerms(title);
if (terms.length) {
  const query = encodeURIComponent(`repo:${repo()} is:issue ${terms.map((w) => `"${w}"`).join(' ')}`);
  try {
    const found = await apiJson(`/search/issues?q=${query}&per_page=10`);
    const scored = (found.items ?? [])
      .filter((i) => i.number !== number)
      .map((i) => ({ i, s: similarity(title, i.title ?? '') }))
      .sort((a, b) => b.s - a.s);
    if (scored.length && scored[0].s >= 0.55) duplicate = scored[0];
  } catch (e) {
    // Search has its own rate limit (30/min authenticated); hitting it skips
    // the duplicate check without failing the run.
    if (!(e instanceof HttpError)) throw e;
    console.log(`search skipped: ${e.status}`);
  }
}

// ---------------------------------------------------------------------------
// Label decision: AI on the current body, rules as fallback
// ---------------------------------------------------------------------------
const signal = analyzeIssue({ title, body, currentLabels, duplicate });
let target = fallbackTargetLabels(signal, currentLabels);
let source = 'rules';

if (aiConfigured()) {
  const review = buildLabelReview(signal, { number, title, body, currentLabels });
  const verdict = await askJson(review.system, review.user, { maxTokens: 200 });
  if (!verdict.ok) {
    console.log(`AI label review skipped: ${verdict.error}`);
    annotate('warning', `AI label review skipped: ${verdict.error}`);
  } else {
    const parsed = normalizeTargetLabels(verdict.data, signal, currentLabels);
    if (parsed) {
      target = parsed;
      source = 'AI';
    } else {
      console.log('AI label review returned no usable labels; falling back to rules');
    }
  }
}

const { toAdd, toRemove } = labelDiff(target, currentLabels);
for (const name of toRemove) await removeLabel(number, name);
if (toAdd.length) await addLabels(number, toAdd);
console.log(`labels (${source}) +${toAdd.join(',') || '-'} -${toRemove.join(',') || '-'}`);

// ---------------------------------------------------------------------------
// Sticky comment
// ---------------------------------------------------------------------------
const lines = [MARKER];
if (signal.missing.length) {
  lines.push(`These required sections are still empty. Fill them in and this comment updates automatically:`, '');
  for (const f of signal.missing) lines.push(`- \`${f}\``);
  lines.push(
    '',
    'Edit the **issue body itself** (not a comment) — the body is what the template check reads, and details added as comments still count as missing next time.',
  );
} else if (signal.tooThin) {
  lines.push(
    'The description is too short to act on. Please follow the [bug report template](https://github.com/' +
      repo() +
      '/blob/main/.github/ISSUE_TEMPLATE/bug_report.yml): deployment platform, version, reproduction steps, expected vs actual behavior.',
    '',
    'Paste raw error text — screenshots cannot be searched or copied.',
  );
} else if (!signal.usedTemplate) {
  lines.push(
    'This issue was not filed via a template, so completeness cannot be checked automatically. Using the form next time saves a round trip.',
    '',
    'If the information is already complete, feel free to ignore this note.',
  );
}

if (duplicate) {
  lines.push(
    '',
    `Possibly a duplicate of #${duplicate.i.number} (title similarity ${(duplicate.s * 100).toFixed(0)}%): ${duplicate.i.title}`,
    '',
    `If it is the same problem, say so here and I will merge the reports; if it triggers under different conditions, describe the difference.`,
  );
}

if (lines.length > 1) {
  lines.push('', `<sub>Generated by \`.github/workflows/checks.yml\` · recalculated on every edit</sub>`);
  const r = await stickyComment(number, MARKER, lines.join('\n'));
  console.log(`comment ${r}`);
} else {
  const r = await deleteStickyComment(number, MARKER);
  console.log(`comment ${r}`);
}

stepSummary(
  [
    `### Issue #${number} triage`,
    '',
    `- Label source: ${source}`,
    `- Added: ${toAdd.join(', ') || 'none'}`,
    `- Removed: ${toRemove.join(', ') || 'none'}`,
    `- Template used: ${signal.usedTemplate ? 'yes' : 'no'}`,
    `- Missing sections: ${signal.missing.length ? signal.missing.join(', ') : 'none'}`,
    `- Possible duplicate: ${duplicate ? `#${duplicate.i.number} (${(duplicate.s * 100).toFixed(0)}%)` : 'none'}`,
  ].join('\n'),
);

console.log(`done: source=${source} missing=${signal.missing.length} duplicate=${duplicate ? duplicate.i.number : '-'}`);
