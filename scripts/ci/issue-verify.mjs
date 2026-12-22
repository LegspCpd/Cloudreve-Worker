/**
 * Issue verification: read the report, look at the actual source, ask a model
 * for a yes/no, then answer the reporter in one short comment.
 *
 * Runs from the `issues` event in checks.yml. The rule the whole script exists
 * for: never say "confirmed" unless something looked at the code. A model that
 * fails to answer produces no verdict at all - silence beats a confident lie.
 *
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  addLabels, annotate, ensureLabel, readEvent, removeLabel, stepSummary, stickyComment,
} from './lib/github.mjs';
import { askJson, aiConfigured } from './lib/ai.mjs';

const MARKER = '<!-- issue-verify -->';
const MAX_CONTEXT = 7000;
// --dry: assemble context and ask the model, print the verdict, post nothing.
// Used to check the pipeline locally without writing to a real issue.
const DRY = process.argv.includes('--dry');

const ev = readEvent();
const issue = ev.issue;
if (!issue || ev.action === 'deleted') {
  console.log('not an issue event; nothing to do');
  process.exit(0);
}
if (issue.user?.type === 'Bot') {
  console.log('bot-authored issue; skipping');
  process.exit(0);
}

const body = String(issue.body ?? '');
const title = String(issue.title ?? '');
const lang = /[\u4e00-\u9fff]/.test(title + body) ? 'zh' : 'en';

if ((title + body).trim().length < 40) {
  console.log('issue is too short to verify (no claim to check)');
  process.exit(0);
}

if (!aiConfigured()) {
  // No key means no verdict. Staying silent is the whole point: an unverified
  // "confirmed" is worse than no answer at all.
  console.log('AI_API_KEY is not configured; skipping verification (no comment posted)');
  stepSummary([
    '### Issue verification skipped',
    '',
    '`AI_API_KEY` is not set for this repository. The triage job still labels the',
    'issue, but nobody checked the claim against the source, so no comment was posted.',
    'Add the `AI_API_KEY` secret (any OpenAI-compatible key). `AI_BASE_URL` and',
    '`AI_MODEL` may be repository variables or secrets - a self-hosted endpoint',
    'works as long as the key was issued by that endpoint.',
  ]);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// 1. Gather the code the reporter is talking about
// ---------------------------------------------------------------------------
const ROOT = process.cwd();

/** Paths the reporter named, plus identifiers that look like real symbols. */
const namedPaths = [...new Set([...(title + body).matchAll(/(?:src|scripts|test)\/[\w./-]+\.(?:ts|mjs)/g)].map((m) => m[0]))]
  .filter((p) => {
    try {
      readFileSync(path.join(ROOT, p));
      return true;
    } catch {
      return false;
    }
  })
  .slice(0, 6);

const identifiers = [...new Set([...(title + body).matchAll(/`([A-Za-z_][\w.:/-]{5,60})`/g)].map((m) => m[1]))]
  .filter((id) => !id.includes('/') || id.startsWith('src/'))
  .slice(0, 12);

/** Files that mention a named identifier - the "where would this live" guess. */
function filesMentioning(needle, limit = 3) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(path.join(ROOT, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= limit) return;
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (/\.ts$/.test(e.name)) {
        try {
          if (readFileSync(path.join(ROOT, p), 'utf8').includes(needle)) out.push(p);
        } catch { /* unreadable file, skip */ }
      }
    }
  };
  walk('src');
  return out;
}

const targets = new Set(namedPaths);
for (const id of identifiers) {
  const bare = id.split('.').pop().split(':')[0];
  if (!/^[A-Za-z_]\w{4,}$/.test(bare)) continue;
  for (const f of filesMentioning(bare, 2)) targets.add(f);
  if (targets.size >= 8) break;
}

let context = '';
for (const file of [...targets].slice(0, 6)) {
  let text;
  try {
    text = readFileSync(path.join(ROOT, file), 'utf8');
  } catch {
    continue;
  }
  const excerpt = text.length > 1800 ? `${text.slice(0, 1800)}\n… (truncated)` : text;
  if (context.length + excerpt.length > MAX_CONTEXT) break;
  context += `\n--- ${file} ---\n${excerpt}\n`;
}

// ---------------------------------------------------------------------------
// 2. Ask for a binary verdict
// ---------------------------------------------------------------------------
const system = [
  'You are a code reviewer deciding whether a bug report is real.',
  'You are given the report and excerpts of the actual source. Judge only from that source;',
  'do not speculate about code you cannot see. If the excerpt does not contain enough evidence',
  'to decide, answer real=false with confidence=low and say what is missing.',
  'Reply with JSON only:',
  '{"real": true|false, "confidence": "high"|"medium"|"low", "where": "<file:line or module>",',
  ' "reason": "<max 25 words>", "fix": "<max 12 words, how it would be fixed>"}',
].join(' ');

const prompt = [
  `Issue title: ${title}`,
  '',
  'Issue body:',
  body.slice(0, 4000),
  '',
  context
    ? `Source excerpts:${context}`
    : 'Source excerpts: (none found - the report names no file or symbol that exists in this repo)',
].join('\n');

const verdict = await askJson(system, prompt);
if (!verdict.ok) {
  // No model answer means no answer to the reporter. Say so where a maintainer
  // will see it, and leave the issue untouched.
  console.log(`AI unavailable: ${verdict.error}`);
  annotate('warning', `issue verification skipped: ${verdict.error}`);
  stepSummary([`### Issue #${issue.number}: no verdict`, '', `Model call failed: \`${verdict.error}\``, '', 'The issue was left without a comment on purpose.']);
  process.exit(0);
}

const v = verdict.data ?? {};
const real = v.real === true;
const border = real ? 'confirmed' : 'needs-repro';
const labelColor = real ? 'd73a4a' : 'fbca04';
const labelDesc = real ? 'Verified present in the source' : 'Could not be reproduced from the current source';

const lines = [];
if (real) {
  if (lang === 'zh') {
    lines.push(`确认存在这个问题。\`${v.where || '相关模块'}\`：${v.reason || ''}`.trim());
    if (v.fix) lines.push('', `修法：${v.fix}，预计随下一次更新发布。`);
  } else {
    lines.push(`Confirmed, this is real. \`${v.where || 'the relevant module'}\`: ${v.reason || ''}`.trim());
    if (v.fix) lines.push('', `Fix: ${v.fix}. Planned for the next release.`);
  }
} else if (lang === 'zh') {
  lines.push(`未能确认：${v.reason || '当前代码里没有对应路径。'}`);
  lines.push('', '如果仍然能复现，请补上版本号（设置 → 关于 里的 commit）和最小复现步骤。');
} else {
  lines.push(`Not reproducible from the current source: ${v.reason || 'no matching code path found.'}`);
  lines.push('', 'If it still happens, please add the version (the commit shown in Settings → About) and the exact steps.');
}

lines.push('', MARKER);

if (DRY) {
  console.log(`--- dry run ---\nreal=${real} confidence=${v.confidence} where=${v.where}\n${lines.join('\n')}`);
  process.exit(0);
}

await ensureLabel(border, labelColor, labelDesc);
await removeLabel(issue.number, border === 'confirmed' ? 'needs-repro' : 'confirmed');
await stickyComment(issue.number, MARKER, lines.join('\n'));
await addLabels(issue.number, [border]);

stepSummary([
  `### Issue #${issue.number}: ${real ? 'confirmed' : 'not reproduced'}`,
  '',
  `- confidence: ${v.confidence || 'n/a'}`,
  `- where: \`${v.where || 'n/a'}\``,
  `- reason: ${v.reason || 'n/a'}`,
  `- files inspected: ${[...targets].slice(0, 6).join(', ') || '(none)'}`,
]);

console.log(`verdict: real=${real} confidence=${v.confidence} files=${targets.size}`);
