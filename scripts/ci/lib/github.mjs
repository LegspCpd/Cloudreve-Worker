// GitHub REST 的最小客户端：只做这件事，所以不引 @octokit。
//
// CI 里要用的端点就十来个，多一个依赖就多一次 npm ci 的时间、多一份供应链面。
// 重试只对 5xx 和网络错误做；403/404/422 是语义结果，重试只会烧额度。

import { appendFileSync, readFileSync } from 'node:fs';

const BASE = 'https://api.github.com';
const MAX_ATTEMPTS = 4;

export class HttpError extends Error {
  constructor(status, method, path, detail) {
    super(`${method} ${path} → ${status} ${detail}`);
    this.status = status;
    this.method = method;
    this.path = path;
    this.detail = detail;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function authHeaders() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  return token ? { authorization: `Bearer ${token}` } : {};
}

export async function apiJson(path, { method = 'GET', body, headers = {} } = {}) {
  const url = path.startsWith('http') ? path : BASE + path;
  let lastErr = null;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await sleep(400 * 2 ** (attempt - 1));
    try {
      const res = await fetch(url, {
        method,
        headers: {
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          ...authHeaders(),
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (res.status === 204) return null;
      const text = await res.text();
      if (res.ok) return text ? JSON.parse(text) : null;

      const err = new HttpError(res.status, method, path, text.slice(0, 400));
      // 4xx 是确定的结论，重试没有意义。
      if (res.status < 500) throw err;
      lastErr = err;
    } catch (e) {
      if (e instanceof HttpError && e.status < 500) throw e;
      lastErr = e;
    }
  }
  throw lastErr ?? new Error(`${method} ${path} failed`);
}

/** 分页拉全量（GitHub 单页上限 100）。 */
export async function apiList(path) {
  const out = [];
  const sep = path.includes('?') ? '&' : '?';
  for (let page = 1; page <= 30; page += 1) {
    const batch = await apiJson(`${path}${sep}per_page=100&page=${page}`);
    if (!Array.isArray(batch) || batch.length === 0) break;
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

/** 读某个仓库某个 ref 下的文件，读不到返回 null（fork 的分支、二进制、不存在）。 */
export async function readRepoFile(fullName, ref, filePath) {
  try {
    const r = await apiJson(`/repos/${fullName}/contents/${encodeURI(filePath)}?ref=${ref}`);
    if (!r || !r.content) return null;
    return Buffer.from(r.content, 'base64').toString('utf8');
  } catch (e) {
    if (e instanceof HttpError && (e.status === 404 || e.status === 403 || e.status === 422)) return null;
    throw e;
  }
}

/** 递归 tree：path → size（字节）。取不到就返回空 Map，调用方按「未知」处理。 */
export async function repoTree(fullName, ref) {
  const sizes = new Map();
  try {
    const tree = await apiJson(`/repos/${fullName}/git/trees/${ref}?recursive=1`);
    for (const node of tree?.tree ?? []) {
      if (node.type === 'blob') sizes.set(node.path, node.size ?? 0);
    }
  } catch {
    // tree 取不到不影响主判定，只是跳过体积检查。
  }
  return sizes;
}

// ---------------------------------------------------------------------------
// 评论：同一条 sticky 评论复用，避免每次 push 都在 PR 里堆一层机器人发言。
// ---------------------------------------------------------------------------

export async function stickyComment(issueNumber, marker, body) {
  const comments = await apiList(`/repos/${repo()}/issues/${issueNumber}/comments`);
  const existing = comments.find((c) => typeof c.body === 'string' && c.body.includes(marker));
  if (existing) {
    await apiJson(`/repos/${repo()}/issues/comments/${existing.id}`, { method: 'PATCH', body: { body } });
    return `updated ${existing.html_url}`;
  }
  const created = await apiJson(`/repos/${repo()}/issues/${issueNumber}/comments`, { method: 'POST', body: { body } });
  return `created ${created.html_url}`;
}

export async function closeComment(issueNumber, body) {
  return apiJson(`/repos/${repo()}/issues/${issueNumber}/comments`, { method: 'POST', body: { body } });
}

export async function addLabels(issueNumber, labels) {
  if (!labels.length) return;
  await apiJson(`/repos/${repo()}/issues/${issueNumber}/labels`, { method: 'POST', body: { labels } });
}

export async function removeLabel(issueNumber, name) {
  try {
    await apiJson(`/repos/${repo()}/issues/${issueNumber}/labels/${encodeURIComponent(name)}`, { method: 'DELETE' });
  } catch (e) {
    if (e instanceof HttpError && (e.status === 404 || e.status === 410)) return;
    throw e;
  }
}

/** label 不存在时 GitHub 会 422，所以先补齐。已存在则不覆盖颜色。 */
export async function ensureLabel(name, color, description) {
  try {
    await apiJson(`/repos/${repo()}/labels/${encodeURIComponent(name)}`);
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 404) throw e;
    try {
      await apiJson(`/repos/${repo()}/labels`, { method: 'POST', body: { name, color, description } });
    } catch (e2) {
      // 并发创建撞车（422）不算失败。
      if (!(e2 instanceof HttpError) || e2.status !== 422) throw e2;
    }
  }
}

export function repo() {
  const r = process.env.GITHUB_REPOSITORY;
  if (!r) throw new Error('GITHUB_REPOSITORY 未设置');
  return r;
}

/** 事件 JSON（workflow 统一把 event 写进 GITHUB_EVENT_PATH）。 */
export function readEvent() {
  const p = process.env.GITHUB_EVENT_PATH;
  if (!p) throw new Error('GITHUB_EVENT_PATH 未设置');
  return JSON.parse(readFileSync(p, 'utf8'));
}

// ---------------------------------------------------------------------------
// 输出：annotations 在 diff 里直接标红，summary 是给人看的表格。
// ---------------------------------------------------------------------------

function esc(s) {
  return String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export function annotate(level, message, { file, line, title } = {}) {
  const props = [];
  if (file) props.push(`file=${esc(file)}`);
  if (line) props.push(`line=${line}`);
  if (title) props.push(`title=${esc(title)}`);
  console.log(`::${level}${props.length ? ' ' + props.join(',') : ''}::${esc(message)}`);
}

export function stepSummary(md) {
  const p = process.env.GITHUB_STEP_SUMMARY;
  if (!p) {
    console.log('\n--- summary (no GITHUB_STEP_SUMMARY) ---\n' + md);
    return;
  }
  appendFileSync(p, md + '\n');
}

export function setOutput(key, value) {
  const p = process.env.GITHUB_OUTPUT;
  if (!p) return;
  appendFileSync(p, `${key}=${value}\n`);
}
