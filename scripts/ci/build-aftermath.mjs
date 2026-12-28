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
// The workflow's own failure issue is deduplicated by title and label `ci-failure`, so
// repeated failures append a comment instead of creating a new issue.
import { appendFileSync } from 'node:fs';
import { extractFailureLines, renderFailureDigest } from './failure-digest.mjs';

const TOKEN = process.env.GH_TOKEN || '';
const REPO = process.env.REPO || '';
const RUN_URL = process.env.RUN_URL || '';
const RUN_ID = process.env.RUN_ID || '';
const HEAD_SHA = process.env.HEAD_SHA || '';
const SUMMARY = process.env.GITHUB_STEP_SUMMARY || '';
const TITLE = '[CI] Build & Deploy failed on main';
const LABEL = 'ci-failure';

/** Needs key -> job `name:` (prefix match; reusable workflow jobs get a suffix). */
const JOB_NAME_BY_NEEDS_KEY = {
  'checks-gate': 'Gate on Checks',
  frontend: 'Ensure frontend bundle',
  artifact: 'Sync EdgeOne artifact',
  'artifact-pr': 'Check EdgeOne artifact',
  build: 'Build',
  'deploy-cloudflare': 'Deploy to Cloudflare',
  'deploy-edgeone': 'Deploy to EdgeOne',
};

function matchJob(job, needsKey) {
  const expected = JOB_NAME_BY_NEEDS_KEY[needsKey];
  if (!expected) return false;
  return job.name === expected || job.name.startsWith(`${expected} /`);
}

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
      // The full digest goes to the log and the issue, not to the summary file:
      // API-derived text must never be written to disk verbatim.
      appendFileSync(SUMMARY, '## Build aftermath\n\nSee the failure digest in the job log and the ci-failure issue.\n');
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
  // The label alone does not give the workflow ownership of an issue.
  return (Array.isArray(issues) ? issues : []).filter(
    (i) => !i.pull_request && i.title === TITLE && i.user?.login === 'github-actions[bot]',
  );
}

/**
 * Collect one digest entry per failed job in the current run: failed step
 * names plus the error lines those steps printed. Never throws - a missing
 * log only degrades the digest to a link to the run.
 */
async function collectFailedJobDigest() {
  if (!RUN_ID) return [];
  let jobs = [];
  try {
    const data = await api('GET', `/actions/runs/${RUN_ID}/jobs?per_page=100`);
    jobs = Array.isArray(data?.jobs) ? data.jobs : [];
  } catch (e) {
    console.error(`WARN: could not list jobs for digest: ${e?.message || e}`);
    return [];
  }
  const out = [];
  for (const job of jobs) {
    if (job.conclusion !== 'failure' && job.conclusion !== 'cancelled') continue;
    const failedSteps = (job.steps || [])
      .filter((s) => s.conclusion === 'failure' || s.conclusion === 'cancelled')
      .map((s) => s.name)
      .filter(Boolean);
    let lines = [];
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/actions/jobs/${job.id}/logs`, {
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        redirect: 'follow',
      });
      if (res.ok) lines = extractFailureLines(await res.text());
    } catch (e) {
      console.error(`WARN: could not download log for job ${job.name}: ${e?.message || e}`);
    }
    out.push({ name: job.name, result: job.conclusion, failedSteps, lines, link: job.html_url });
  }
  return out;
}

/** Why a job failed, in one line, for the summary table. */
function jobResultReason(job, needsResult) {
  if (job && job.failedSteps && job.failedSteps.length > 0) return `failed at: ${job.failedSteps.join(', ')}`;
  if (job && job.lines && job.lines.length > 0) return job.lines[0].slice(0, 140);
  if (needsResult === 'cancelled') return 'cancelled (upstream job failed or was skipped)';
  if (needsResult === 'skipped') return 'skipped (condition not met)';
  return 'no step detail available';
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

  const digest = await collectFailedJobDigest();
  const rows = failed
    .map((f) => {
      const job = digest.find((j) => matchJob(j, f.job));
      return `| ${f.job} | ${f.result} | ${jobResultReason(job, f.result)} |`;
    })
    .join('\n');
  const digestSection = renderFailureDigest(digest, { runUrl: RUN_URL });
  const body = [
    `Build & Deploy failed on \`main\` for commit \`${HEAD_SHA}\`.`,
    '',
    '| Job | Result | Reason |',
    '| --- | --- | --- |',
    rows,
    '',
    ...(digestSection ? ['## Why it failed', '', digestSection, ''] : []),
    `Run: ${RUN_URL}`,
    '',
    'The failure lines above are copied from the failed job logs by `scripts/ci/build-aftermath.mjs`.',
    'Fix the reported cause and push to `main`; this issue is closed automatically by the next successful run.',
  ].join('\n');

  const [existing] = await openFailureIssues();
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

await main().catch((e) => fail(`build-aftermath failed: ${e?.message || e}`));
