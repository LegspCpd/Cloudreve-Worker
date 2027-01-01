#!/usr/bin/env node
/**
 * Wait for the Checks workflow to finish for the commit that triggered this
 * pipeline, and decide whether it passed. Used by:
 *
 *   - ci.yml checks-gate     (default: hard fail-closed, exits non-zero)
 *   - simulate.yml gate      (--soft --emit-output: always exits 0 and writes
 *                             ready=yes|no to $GITHUB_OUTPUT instead)
 *
 * All runs for the exact commit are aggregated: a manual workflow_dispatch can
 * coexist with the push-triggered run, and inspecting only one record would
 * let a queued run mask a failed one. Any completed non-success run blocks
 * immediately; waiting continues while every run is pending/in progress.
 *
 * Usage: node scripts/ci/await-checks.mjs
 *          [--soft] [--emit-output] [--report]
 *          [--interval <seconds>] [--timeout <seconds>]
 * Env: GH_TOKEN, REPO, HEAD_SHA (required); GITHUB_OUTPUT (for --emit-output)
 *
 * Exit codes: 0 passed (--soft always exits 0), 1 Checks concluded non-success,
 *             2 timed out, 3 configuration/usage error.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Pure decision over the Checks runs list for one commit.
 *   - no runs yet                → waiting
 *   - any run completed non-2xx  → failed (fail-closed, do not wait for a
 *                                  queued sibling)
 *   - any run still pending      → waiting
 *   - all completed successfully → passed
 */
export function decideChecksRuns(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return { state: 'waiting' };
  const failed = runs.find(
    (r) => r && r.status === 'completed' && (r.conclusion ?? '') !== 'success',
  );
  if (failed) return { state: 'failed', runId: failed.id, conclusion: failed.conclusion ?? '' };
  if (runs.some((r) => !r || r.status !== 'completed')) return { state: 'waiting' };
  return { state: 'passed', runId: runs[0]?.id };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const soft = flag('--soft');
  const emitOutput = flag('--emit-output');
  const report = flag('--report');
  const intervalMs = Math.max(1, Number(opt('--interval', '15'))) * 1000;
  const timeoutMs = Math.max(1, Number(opt('--timeout', '1500'))) * 1000;
  const token = process.env.GH_TOKEN || '';
  const repo = process.env.REPO || '';
  const sha = process.env.HEAD_SHA || '';

  const setReady = (value) => {
    if (!emitOutput || !process.env.GITHUB_OUTPUT) return;
    appendFileSync(process.env.GITHUB_OUTPUT, `ready=${value}\n`);
  };
  const finish = (code) => {
    process.exit(soft ? 0 : code);
  };

  if (!token || !repo || !sha) {
    console.error('await-checks: GH_TOKEN, REPO and HEAD_SHA are required');
    setReady('no');
    finish(3);
    return;
  }

  const api = `https://api.github.com/repos/${repo}/actions/workflows/checks.yml/runs?head_sha=${sha}&per_page=30`;
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  for (;;) {
    attempt += 1;
    let payload = null;
    // A transient API failure (502/429) must not crash the gate itself.
    for (let retry = 0; retry < 3 && payload === null; retry += 1) {
      try {
        const res = await fetch(api, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        payload = await res.json();
      } catch (e) {
        console.log(`Checks API error (${e?.message || e}) - retrying`);
        if (retry < 2) await sleep(5000);
      }
    }

    if (payload !== null) {
      const runs = Array.isArray(payload.workflow_runs) ? payload.workflow_runs : [];
      const d = decideChecksRuns(runs);
      const newest = runs[0];
      console.log(
        `Checks: ${runs.length} run(s) for ${sha}` +
          (newest
            ? ` (newest ${newest.id}: ${newest.status}/${newest.conclusion ?? '-'})`
            : '') +
          ` [${d.state}] (attempt ${attempt})`,
      );
      if (d.state === 'passed') {
        console.log('Checks passed');
        setReady('yes');
        process.exit(0);
      }
      if (d.state === 'failed') {
        console.error(
          `::error::Checks concluded '${d.conclusion}' for ${sha}; ${
            soft ? 'skipping' : 'refusing to deploy'
          }`,
        );
        if (report && d.runId) {
          const reportPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'checks-report.mjs');
          spawnSync(process.execPath, [reportPath, String(d.runId)], { stdio: 'inherit' });
        }
        setReady('no');
        finish(1);
        return;
      }
    }

    if (Date.now() >= deadline) {
      console.error(
        `::error::Timed out waiting for Checks on ${sha}; ${soft ? 'skipping' : 'refusing to deploy'}`,
      );
      setReady('no');
      finish(2);
      return;
    }
    await sleep(intervalMs);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
