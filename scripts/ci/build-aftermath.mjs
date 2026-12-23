#!/usr/bin/env node
// Build pipeline aftermath: leave a durable record when a main-branch build
// or deploy fails, and close that record automatically after a later run
// succeeds.
//
// Inputs (environment):
//   GH_TOKEN             token with issues: write
//   REPO                 owner/name
//   NEEDS_JSON           ${{ toJSON(needs) }} from the workflow job
//   RUN_URL, RUN_ID      current run identifiers
//   HEAD_SHA             commit being built
//   GITHUB_STEP_SUMMARY  optional path to append a summary table
//
// The open failure issue is deduplicated by title and label `ci-failure`, so
// repeated failures append a comment instead of creating a new issue.
import { appendFileSync } from 'node:fs';

const TOKEN = process.env.GH_TOKEN || '';
const REPO = process.env.REPO || '';
const RUN_URL = process.env.RUN_URL || '';
const RUN_ID = process.env.RUN_ID || '';
const HEAD_SHA = process.env.HEAD_SHA || '';
const SUMMARY = process.env.GITHUB_STEP_SUMMARY || '';
const TITLE = '[CI] Build & Deploy failed on main';
const LABEL = 'ci-failure';

function fail(message) {
  console.error(message);
  process.exit(1);
}

let needs = {};
try {
  needs = JSON.parse(process.env.NEEDS_JSON || '{}');
} catch (e) {
  fail(`cannot parse NEEDS_JSON: ${e?.message || e}`);
}

const failed = Object.entries(needs)
  .filter(([, v]) => v && (v.result === 'failure' || v.result === 'cancelled'))
  .map(([k, v]) => ({ job: k, result: v.result }));

async function api(method, endpoint, body) {
  if (!TOKEN || !REPO) fail('GH_TOKEN and REPO are required');
  const res = await fetch(`https://api.github.com/repos/${REPO}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    throw new Error(`${method} ${endpoint} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  return json;
}

function summary(markdown) {
  console.log(markdown);
  if (SUMMARY) {
    try {
      appendFileSync(SUMMARY, `${markdown}\n`);
    } catch {
      /* summary is best-effort */
    }
  }
}

async function ensureLabel() {
  try {
    await api('GET', `/labels/${encodeURIComponent(LABEL)}`);
  } catch {
    try {
      await api('POST', '/labels', {
        name: LABEL,
        color: 'd73a4a',
        description: 'Automated build/deploy failure record',
      });
    } catch (e) {
      console.error(`WARN: could not create label ${LABEL}: ${e?.message || e}`);
    }
  }
}

async function openFailureIssues() {
  const issues = await api('GET', `/issues?state=open&labels=${encodeURIComponent(LABEL)}&per_page=50`);
  return (Array.isArray(issues) ? issues : []).filter((i) => !i.pull_request);
}

async function main() {
  const runLine = `- Run: ${RUN_URL} (\`${HEAD_SHA.slice(0, 12)}\`)`;

  if (failed.length === 0) {
    const open = await openFailureIssues();
    if (open.length === 0) {
      summary('## Build aftermath\n\nNo failed jobs and no open `ci-failure` issue to close.');
      return;
    }
    for (const issue of open) {
      await api('POST', `/issues/${issue.number}/comments`, {
        body: `Build & Deploy succeeded again: ${RUN_URL} (\`${HEAD_SHA.slice(0, 12)}\`). Closing this failure record.`,
      });
      await api('PATCH', `/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' });
    }
    summary(`## Build aftermath\n\nRecovered: closed ${open.length} open \`ci-failure\` issue(s).`);
    return;
  }

  const rows = failed.map((f) => `| ${f.job} | ${f.result} |`).join('\n');
  const body = [
    `Build & Deploy failed on \`main\` for commit \`${HEAD_SHA}\`.`,
    '',
    '| Job | Result |',
    '| --- | --- |',
    rows,
    '',
    `Run: ${RUN_URL}`,
    '',
    'Diagnostics are attached to the failed run (logs and `edgeone-publish` artifact when the build stage was reached).',
    'This issue is closed automatically by the next successful main-branch run.',
  ].join('\n');

  const open = await openFailureIssues();
  const existing = open.find((i) => i.title === TITLE);
  if (existing) {
    await api('POST', `/issues/${existing.number}/comments`, { body });
    summary(`## Build aftermath\n\nFailure recorded on existing issue #${existing.number}.\n\n${body}`);
  } else {
    await ensureLabel();
    const created = await api('POST', '/issues', { title: TITLE, body, labels: [LABEL] });
    summary(`## Build aftermath\n\nOpened failure issue #${created.number}.\n\n${body}`);
  }
  summary(`\n${runLine}`);
}

main().catch((e) => fail(`build-aftermath failed: ${e?.message || e}`));
