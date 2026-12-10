#!/usr/bin/env node
// PR guard reporter: posts the verdict back to the PR.
//
// GitHub blocks pull_request_target on public repos by default since
// 2026-12-02 (startup_failure with zero jobs unless an Actions event policy
// allows it, and the REST API cannot create that policy). So the judgement
// runs on pull_request (read-only token, no commenting), and its result is
// handed over via an artifact to this workflow — a workflow_run event runs in
// the default-branch context with a write token, and this script **never
// executes PR code**: what it reads is only the verdict produced by the
// base-branch script.
//
// Misdelivery guard: the verdict carries the run id that produced it, and a
// stale verdict (head moved on) is dropped instead of posted.
import { readFileSync } from 'node:fs';
import {
  addLabels,
  ensureLabel,
  readEvent,
  removeLabel,
  repo,
  stickyComment,
  stepSummary,
} from './lib/github.mjs';

const MARKER = '<!-- pr-guard -->';

const event = readEvent();
const run = event.workflow_run;
if (!run) {
  console.log('Not a workflow_run event, skipping');
  process.exit(0);
}

let verdict = null;
try {
  verdict = JSON.parse(readFileSync('verdict.json', 'utf8'));
} catch {
  // The guard job crashed before writing a verdict: the PR already shows a
  // bare red X, and repeating that here would add nothing.
  console.log('No verdict.json found (guard job produced no verdict), skipping');
  process.exit(0);
}

if (verdict.runId !== run.id) {
  console.log(`verdict came from run ${verdict.runId} but this workflow was triggered by run ${run.id}, skipping`);
  process.exit(0);
}

const prNumber = verdict.prNumber;
if (!prNumber) {
  console.log('verdict has no PR number, skipping');
  process.exit(0);
}

await ensureLabel('guard:failed', 'd73a4a', 'PR guard failed');
await ensureLabel('guard:passed', '0e8a16', 'PR guard passed');

// The judged commit may already be superseded by a newer push: a stale
// verdict would contradict the fresh run, so drop it silently.
if (verdict.headSha && run.head_sha && verdict.headSha !== run.head_sha) {
  console.log(`verdict is for ${verdict.headSha} but the triggering head is ${run.head_sha}, skipping`);
  process.exit(0);
}

const commentBody =
  verdict.comment +
  (verdict.errors.length
    ? `\n\n<sub>Verdict based on ${verdict.headSha.slice(0, 7)} · [judging run](${run.html_url})</sub>`
    : '');

const r = await stickyComment(prNumber, MARKER, commentBody);
console.log(`comment ${r}`);

if (verdict.errors.length) {
  await addLabels(prNumber, ['guard:failed']);
  await removeLabel(prNumber, 'guard:passed');
  stepSummary(`❌ PR #${prNumber}: ${verdict.errors.map((e) => e.title).join(' / ')}`);
  process.exit(0); // the judging run already turned the PR red; failing here too would only add noise
}

await addLabels(prNumber, ['guard:passed']);
await removeLabel(prNumber, 'guard:failed');
stepSummary(`✅ PR #${prNumber} passed guard${verdict.warns.length ? ` (${verdict.warns.length} notice(s))` : ''}`);
console.log('pr-guard report ok');
