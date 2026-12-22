// Label decisions for issue triage.
//
// Every `issues` event (opened / edited / reopened) re-reads the LATEST body
// and decides the complete target set of triage labels. When AI is configured
// it picks that set; the mechanical rules are the fallback if the model is
// unavailable. Diffing target vs current labels is what adds and removes them,
// so an issue that is edited into a proper template loses `needs-template`.
//
// Only TRIAGE_LABEL_NAMES may be added or removed: labels applied by
// maintainers or by `issue-verify` (confirmed / needs-repro) stay untouched.

export const TRIAGE_LABELS = [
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

export const TRIAGE_LABEL_NAMES = new Set(TRIAGE_LABELS.map(([n]) => n));
const MAX_BODY = 5000;

// Required sections per template. Keep in sync with .github/ISSUE_TEMPLATE/*.yml.
export const REQUIRED = {
  bug: ['Deployment platform', 'Project version', 'Steps to reproduce', 'Expected behavior', 'Describe the bug'],
  feature: ['Describe the solution you\'d like'],
};

export function sectionsOf(md) {
  const marks = [...String(md ?? '').matchAll(/^###\s+(.+?)\s*$/gm)];
  const out = new Map();
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index + marks[i][0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : md.length;
    out.set(marks[i][1].trim(), md.slice(start, end).trim());
  }
  return out;
}

export function isBlank(v) {
  const s = String(v ?? '').trim();
  if (!s || /^_no response_$/i.test(s)) return true;
  // Version strings such as "4.20.0" are valid answers, not blank placeholders.
  return s.replace(/[#>*_`\-\s]/g, '').length < 3;
}

/** Objective signals from the current body, shared by the model prompt and the fallback. */
export function analyzeIssue({ title = '', body = '', currentLabels = [], duplicate = null }) {
  const t = String(title).trim();
  const b = String(body).trim();
  const sections = sectionsOf(b);
  const usedTemplate = sections.size >= 3;
  const current = new Set(currentLabels);
  const kind = current.has('kind/feature') || current.has('enhancement') ? 'feature' : 'bug';
  const missing = usedTemplate ? REQUIRED[kind].filter((f) => isBlank(sections.get(f))) : [];
  const tooThin = !usedTemplate && b.replace(/\s/g, '').length < 120;

  const text = `${t}\n${b}`.toLowerCase();
  const guess = [];
  if (/bug|error|crash|exception|traceback|failure|broken|inconsisten|lost data/.test(text)) guess.push('kind/bug');
  if (/feat|suggest|would like|could you|enhancement|any plan|support for/.test(text)) guess.push('kind/feature');
  if (/how (do|to)|is there a way|question|asking/.test(text)) guess.push('kind/question');
  if (/docs|readme|documentation|typo|translation/.test(text)) guess.push('kind/docs');

  return {
    usedTemplate,
    missing,
    tooThin,
    duplicate,
    sections: sections.size,
    kindGuess: guess.length ? guess : ['kind/untriaged'],
  };
}

/** Mechanical target set, used when no model is configured or it fails to answer. */
export function fallbackTargetLabels(signal, currentLabels = []) {
  const current = new Set(currentLabels);
  const target = new Set([...current].filter((l) => TRIAGE_LABEL_NAMES.has(l)));
  const existingKind = [...target].filter((l) => l.startsWith('kind/'));
  if (!existingKind.length) target.add(signal.kindGuess[0]);

  const needInfo = signal.missing.length > 0 || signal.tooThin;
  if (needInfo) {
    target.add('needs-info');
    target.delete('triage/ready');
  } else if (signal.usedTemplate) {
    target.delete('needs-info');
    target.add('triage/ready');
  }

  if (signal.usedTemplate) target.delete('needs-template');
  else target.add('needs-template');

  if (signal.duplicate) target.add('possible-duplicate');
  else target.delete('possible-duplicate');

  return [...target];
}

/** Small, focused prompt: current labels plus observed facts plus the latest body. */
export function buildLabelReview(signal, { number, title = '', body = '', currentLabels = [] }) {
  const system = [
    'You assign triage labels to a GitHub issue based on its LATEST body.',
    'If the issue was edited, judge the current content, not how it was originally filed.',
    'Decide the complete target set from these labels only:',
    TRIAGE_LABELS.map(([n, , desc]) => `${n} (${desc})`).join('; ') + '.',
    'Rules: exactly one kind/*; needs-info and triage/ready are mutually exclusive;',
    'drop needs-template once the body follows the issue template.',
    'Reply with JSON only: {"labels":["..."]}. No prose.',
  ].join(' ');

  const user = [
    `Issue #${number}`,
    `Title: ${String(title).trim()}`,
    `Current labels: ${currentLabels.join(', ') || '(none)'}`,
    `Observed: template=${signal.usedTemplate ? 'yes' : 'no'}, ` +
      `missing sections=${signal.missing.join(', ') || 'none'}, ` +
      `too short=${signal.tooThin ? 'yes' : 'no'}, ` +
      `kind hint=${signal.kindGuess.join(', ')}, ` +
      `possible duplicate=${signal.duplicate ? '#' + signal.duplicate.i.number : 'none'}`,
    '',
    'Latest issue body:',
    String(body).trim().slice(0, MAX_BODY),
  ].join('\n');

  return { system, user };
}

/**
 * Keep only allowed labels and repair structural invariants. Objective template
 * fact is a hard guardrail so an edited issue cannot keep `needs-template`.
 * Returns null when the model output is unusable (caller falls back to rules).
 */
export function normalizeTargetLabels(raw, signal, currentLabels = []) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.labels)) return null;
  const cleaned = raw.labels
    .filter((l) => typeof l === 'string' && TRIAGE_LABEL_NAMES.has(l.trim()))
    .map((l) => l.trim());
  if (!cleaned.length) return null;

  const target = new Set(cleaned);
  const kinds = [...target].filter((l) => l.startsWith('kind/'));
  if (!kinds.length) {
    const existingKind = currentLabels.find((l) => l.startsWith('kind/'));
    target.add(existingKind || signal.kindGuess[0]);
  } else if (kinds.length > 1) {
    for (const k of kinds.slice(1)) target.delete(k);
  }

  if (target.has('needs-info')) target.delete('triage/ready');
  if (signal.usedTemplate) target.delete('needs-template');
  else target.add('needs-template');

  return [...target];
}

/** Target minus current = add; managed labels in current minus target = remove. */
export function labelDiff(target, currentLabels = []) {
  const want = new Set(target);
  const have = new Set(currentLabels);
  return {
    toAdd: [...want].filter((l) => !have.has(l)),
    toRemove: [...have].filter((l) => TRIAGE_LABEL_NAMES.has(l) && !want.has(l)),
  };
}
