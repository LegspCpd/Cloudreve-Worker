#!/usr/bin/env node
// Issue triage: fill labels, check template completeness, find near-duplicates.
//
// Three things, deliberately boring:
//   1. fill `kind/*` from content (labels already set by a template are kept)
//   2. flag `needs-info` when required template sections are empty, with one
//      sticky comment — the label flips back once the fields are filled
//   3. suggest possible duplicates by title similarity, **never auto-close**
//
// No intent guessing, no "did you mean X": the only evidence is body structure
// and labels.
import {
  HttpError,
  apiJson,
  addLabels,
  ensureLabel,
  readEvent,
  removeLabel,
  repo,
  stickyComment,
  stepSummary,
} from './lib/github.mjs';

const MARKER = '<!-- issue-triage -->';

// Section labels required by each template. Keep in sync with
// .github/ISSUE_TEMPLATE/*.yml — change both together.
const REQUIRED = {
  bug: ['Deployment platform', 'Project version', 'Steps to reproduce', 'Expected behavior', 'Describe the bug'],
  feature: ['What problem are you trying to solve', 'How should it be implemented'],
};

const LABELS = [
  ['kind/bug', 'd73a4a', 'Bug report'],
  ['kind/feature', 'a2eeef', 'Feature request'],
  ['kind/question', 'd876e3', 'Usage question'],
  ['kind/docs', '0075ca', 'Documentation'],
  ['kind/untriaged', 'ededed', 'Needs categorization'],
  ['needs-info', 'fbca04', 'Missing reproduction info'],
  ['needs-template', 'fef2c0', 'Not filed via a template'],
  ['triage/ready', '0e8a16', 'Complete and actionable'],
  ['possible-duplicate', 'd4c5f9', 'Possibly a duplicate'],
];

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

for (const [name, color, desc] of LABELS) await ensureLabel(name, color, desc);

// ---------------------------------------------------------------------------
// Categorize: template-provided kind/* labels are never overwritten
// ---------------------------------------------------------------------------
const kindLabels = [...labels].filter((l) => l.startsWith('kind/'));
if (!kindLabels.length) {
  const text = `${title}\n${body}`.toLowerCase();
  const guess = [];
  if (/bug|error|crash|exception|traceback|failure|broken|inconsisten|lost data/.test(text)) guess.push('kind/bug');
  if (/feat|suggest|would like|could you|enhancement|any plan|support for/.test(text)) guess.push('kind/feature');
  if (/how (do|to)|is there a way|question|asking/.test(text)) guess.push('kind/question');
  if (/docs|readme|documentation|typo|translation/.test(text)) guess.push('kind/docs');
  await addLabels(number, guess.length ? guess : ['kind/untriaged']);
  if (guess.length) console.log(`labels → ${guess.join(', ')}`);
}

// ---------------------------------------------------------------------------
// Section parsing: a rendered issue form is literally `### Field\n\ncontent`
// ---------------------------------------------------------------------------
function sectionsOf(md) {
  const marks = [...md.matchAll(/^###\s+(.+?)\s*$/gm)];
  const out = new Map();
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index + marks[i][0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : md.length;
    out.set(marks[i][1].trim(), md.slice(start, end).trim());
  }
  return out;
}

const isBlank = (v) => !v || /^_no response_$/i.test(v) || v.replace(/[#>*_`\-\s\d.]/g, '').length < 3;

const sections = sectionsOf(body);
const usedTemplate = sections.size >= 3;
const kind = labels.has('kind/feature') ? 'feature' : 'bug';
const required = REQUIRED[kind];
const missing = usedTemplate ? required.filter((f) => isBlank(sections.get(f))) : [];

// Not filed via a template and very thin → assume insufficient info. Length
// only, no semantic guessing.
const tooThin = !usedTemplate && body.replace(/\s/g, '').length < 120;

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
// Labels
// ---------------------------------------------------------------------------
const needInfo = missing.length > 0 || tooThin;
if (needInfo) {
  await addLabels(number, ['needs-info']);
  await removeLabel(number, 'triage/ready');
} else if (usedTemplate) {
  await removeLabel(number, 'needs-info');
  await addLabels(number, ['triage/ready']);
}
if (!usedTemplate) await addLabels(number, ['needs-template']);
if (duplicate) await addLabels(number, ['possible-duplicate']);
else await removeLabel(number, 'possible-duplicate');

// ---------------------------------------------------------------------------
// Sticky comment
// ---------------------------------------------------------------------------
const lines = [MARKER];
if (missing.length) {
  lines.push(`These required sections are still empty. Fill them in and this comment updates automatically:`, '');
  for (const f of missing) lines.push(`- \`${f}\``);
  lines.push(
    '',
    'Edit the **issue body itself** (not a comment) — the body is what the template check reads, and details added as comments still count as missing next time.',
  );
} else if (tooThin) {
  lines.push(
    'The description is too short to act on. Please follow the [bug report template](https://github.com/' +
      repo() +
      '/blob/main/.github/ISSUE_TEMPLATE/bug_report.yml): deployment platform, version, reproduction steps, expected vs actual behavior.',
    '',
    'Paste raw error text — screenshots cannot be searched or copied.',
  );
} else if (!usedTemplate) {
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
  console.log('No comment needed');
}

stepSummary(
  [
    `### Issue #${number} triage`,
    '',
    `- Template used: ${usedTemplate ? 'yes' : 'no'}`,
    `- Missing sections: ${missing.length ? missing.join(', ') : 'none'}`,
    `- Possible duplicate: ${duplicate ? `#${duplicate.i.number} (${(duplicate.s * 100).toFixed(0)}%)` : 'none'}`,
  ].join('\n'),
);

console.log(`done: missing=${missing.length} duplicate=${duplicate ? duplicate.i.number : '-'}`);
