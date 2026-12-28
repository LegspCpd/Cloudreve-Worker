// Failure digest: turn raw GitHub Actions job logs into a short, readable
// "why did it fail" section for the aftermath issue and step summary.
// Pure functions only (no network, no filesystem) so they can be contract-tested.
//
// A bare "job failed" leaves the reader to open the run log and hunt for the
// cause. The digest extracts the lines each gate already prints (FAIL ...,
// [STRICT] ..., [error] ..., ##[error]...) and keeps them next to the job and
// step name, so the failure issue answers "what broke and where".

import { stripVTControlCharacters } from 'node:util';

const ERROR_HINTS = [
  // Match annotations at the start of output, never inside listed shell commands.
  /^##\[error\]/,
  /^::error(?: |::)/,
  /^FAIL\b/,
  /^\[STRICT\]/,
  /^FAILED:/,
  /^\s*\[error\]/,
  /^error TS\d+/,
  /^ERR!/,
  /^Error:\s/,
  /failed, \d+ failed\b/,
];

const NOISE = [
  /^##\[error\]Process completed with exit code \d+\.?$/,
  /^Process completed with exit code \d+\.?$/,
  /^echo\s+["']/, // workflow script source echoed by bash -x / step listing, not a runtime error
];

/** Strip the ISO timestamp GitHub prepends to every log line. */
export function stripLogTimestamp(line) {
  return String(line).replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?/, '').trimEnd();
}

/**
 * Pull the actionable error lines out of one job log, deduplicated and capped.
 * @param {string} logText raw log download
 * @param {{ limit?: number }} [opts]
 * @returns {string[]}
 */
export function extractFailureLines(logText, { limit = 20 } = {}) {
  const out = [];
  const seen = new Set();
  for (const raw of String(logText || '').split(/\r?\n/)) {
    const line = stripLogTimestamp(stripVTControlCharacters(raw)).trim();
    if (!line) continue;
    if (NOISE.some((re) => re.test(line))) continue;
    if (!ERROR_HINTS.some((re) => re.test(line))) continue;
    // Collapse very long single lines (stack dumps, serialized objects).
    const clipped = line.length > 400 ? `${line.slice(0, 397)}...` : line;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    out.push(clipped);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Render the failure digest markdown.
 * @param {Array<{ name: string, result?: string, failedSteps?: string[], lines?: string[], link?: string }>} jobs
 * @param {{ maxLinesPerJob?: number, runUrl?: string }} [opts]
 * @returns {string}
 */
export function renderFailureDigest(jobs, { maxLinesPerJob = 12, runUrl = '' } = {}) {
  const list = Array.isArray(jobs) ? jobs.filter(Boolean) : [];
  if (list.length === 0) return '';
  const blocks = [];
  for (const job of list) {
    const name = job.name || '(unnamed job)';
    const steps = Array.isArray(job.failedSteps) ? job.failedSteps.filter(Boolean) : [];
    const lines = Array.isArray(job.lines) ? job.lines.slice(0, maxLinesPerJob) : [];
    const header = [
      steps.length > 0 ? `Failed step(s): ${steps.join(', ')}` : null,
      job.link ? `Job log: ${job.link}` : null,
    ].filter(Boolean);
    const body =
      lines.length > 0
        ? ['```text', ...lines, '```'].join('\n')
        : '_No error lines could be extracted from the job log — open the run log to inspect it._';
    const parts = [`#### ${name}${job.result && job.result !== 'failure' ? ` (${job.result})` : ''}`];
    if (header.length > 0) parts.push('', header.join('\n\n'));
    parts.push('', body);
    blocks.push(parts.join('\n'));
  }
  const footer = runUrl ? `\nFull run log: ${runUrl}` : '';
  return `${blocks.join('\n\n')}${footer}`;
}
