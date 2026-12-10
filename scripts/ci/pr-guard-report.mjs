#!/usr/bin/env node
// 报告端：把 PR Guard 的判定结果贴回 PR。
//
// GitHub 从 2026-12-02 起默认拦截公开仓库上的 pull_request_target（没有事件
// 策略就 startup_failure，REST API 也配不了策略），所以判定在 pull_request 上
// 跑（token 只读，不评论），结果通过 artifact 交给这个 workflow —— workflow_run
// 事件跑在默认分支上下文，token 有写权限，且这里**不执行任何 PR 代码**：
// 读到的只是 base 分支脚本生成的 verdict.json。
//
// 防错位：verdict 里带生成它的 run id，和触发本 workflow 的 run id 对不上就不贴。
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
  console.log('非 workflow_run 事件，跳过');
  process.exit(0);
}

let verdict = null;
try {
  verdict = JSON.parse(readFileSync('verdict.json', 'utf8'));
} catch {
  // guard job 在写出 verdict 之前就崩了：PR 上有红叉，这里不重复发声。
  console.log('没有读到 verdict.json（guard job 未产出判定），跳过');
  process.exit(0);
}

if (verdict.runId !== run.id) {
  console.log(`verdict 来自 run ${verdict.runId}，本 workflow 由 run ${run.id} 触发，不匹配，跳过`);
  process.exit(0);
}

const prNumber = verdict.prNumber;
if (!prNumber) {
  console.log('verdict 里没有 PR 编号，跳过');
  process.exit(0);
}

await ensureLabel('guard:failed', 'd73a4a', 'PR 守卫未通过');
await ensureLabel('guard:passed', '0e8a16', 'PR 守卫通过');

// 判定跑的时候那次 push 可能已经又被顶掉了：过期结果不贴，等新一次判定。
const stale = verdict.headSha && run.head_sha && verdict.headSha !== run.head_sha;
if (stale) {
  console.log(`verdict 是 ${verdict.headSha} 的结果，触发的 head 已是 ${run.head_sha}，跳过`);
  process.exit(0);
}

const commentBody =
  verdict.comment +
  (verdict.errors.length
    ? `\n\n<sub>判定基于 ${verdict.headSha.slice(0, 7)} · [判定运行](${run.html_url})</sub>`
    : '');

const r = await stickyComment(prNumber, MARKER, commentBody);
console.log(`comment ${r}`);

if (verdict.errors.length) {
  await addLabels(prNumber, ['guard:failed']);
  await removeLabel(prNumber, 'guard:passed');
  stepSummary(`❌ PR #${prNumber}：${verdict.errors.map((e) => e.title).join(' / ')}`);
  process.exit(0); // 报告端的失败不该再翻红 PR，判定 job 已经翻过
}

await addLabels(prNumber, ['guard:passed']);
await removeLabel(prNumber, 'guard:failed');
stepSummary(`✅ PR #${prNumber} 守卫通过${verdict.warns.length ? `（${verdict.warns.length} 条提示）` : ''}`);
console.log('pr-guard report ok');
