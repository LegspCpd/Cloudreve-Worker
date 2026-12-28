#!/usr/bin/env node
// Explain why the Checks workflow failed, so the deploy gate and the failure
// issue show the actual cause instead of a bare "Checks concluded failure".
//
// Usage: node scripts/ci/checks-report.mjs <checks_run_id>
// Env:   GH_TOKEN, REPO, GITHUB_STEP_SUMMARY (optional)
//
// Read-only. Always exits 0: this is a diagnostic report, the caller decides
// the gate outcome.
import { appendFileSync } from 'node:fs';
import { extractFailureLines, renderFailureDigest } from './failure-digest.mjs';

const TOKEN = process.env.GH_TOKEN || '';
const REPO = process.env.REPO || '';
const SUMMARY = process.env.GITHUB_STEP_SUMMARY || '';
const RUN_ID = process.argv[2] || '';

function headers() {
  return {
    Authorization: `Bearer ${TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: headers() });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

async function main() {
  if (!TOKEN || !REPO || !RUN_ID) {
    console.log('checks-report: GH_TOKEN, REPO and a run id are required - skipping detailed report');
    return;
  }
  const data = await fetchJson(`https://api.github.com/repos/${REPO}/actions/runs/${RUN_ID}/jobs?per_page=100`);
  const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
  const failedJobs = jobs.filter((j) => j.conclusion === 'failure' || j.conclusion === 'cancelled');
  if (failedJobs.length === 0) {
    console.log(`checks-report: run ${RUN_ID} has no failed jobs listed`);
    return;
  }
  const digest = [];
  for (const job of failedJobs) {
    const failedSteps = (job.steps || [])
      .filter((s) => s.conclusion === 'failure' || s.conclusion === 'cancelled')
      .map((s) => s.name)
      .filter(Boolean);
    let lines = [];
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/actions/jobs/${job.id}/logs`, {
        headers: headers(),
        redirect: 'follow',
      });
      if (res.ok) lines = extractFailureLines(await res.text());
    } catch (e) {
      console.log(`checks-report: could not download log for ${job.name}: ${e?.message || e}`);
    }
    digest.push({ name: job.name, result: job.conclusion, failedSteps, lines, link: job.html_url });
  }
  const runUrl = `https://github.com/${REPO}/actions/runs/${RUN_ID}`;
  const report = [
    '## Checks workflow failed - why',
    '',
    renderFailureDigest(digest, { runUrl }),
  ].join('\n');
  console.log(report);
  if (SUMMARY) {
    try {
      // Only a static diagnostic pointer goes to the step summary file:
      // job logs are remote data and must not be written to disk verbatim.
      appendFileSync(SUMMARY, '## Checks workflow failed - why\n\nSee the failing step diagnostics in the job log.\n');
    } catch {
      /* summary is best-effort */
    }
  }
}

main().catch((e) => {
  console.log(`checks-report: failed to build report: ${e?.message || e}`);
});
