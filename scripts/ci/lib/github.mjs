// Minimal GitHub REST client on purpose — no @octokit.
//
// CI needs about a dozen endpoints; every extra dependency costs an npm ci and
// widens the supply chain. Retries only cover 5xx and network errors:
// 403/404/422 are semantic results, retrying them just burns quota.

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
      // A 4xx is a definite answer; retrying is pointless.
      if (res.status < 500) throw err;
      lastErr = err;
    } catch (e) {
      if (e instanceof HttpError && e.status < 500) throw e;
      lastErr = e;
    }
  }
  throw lastErr ?? new Error(`${method} ${path} failed`);
}

/** Fetch all pages (GitHub caps a page at 100 items). */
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

/** Read a file at a ref; null when missing/unreadable (fork branch, binary, absent). */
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

/** Recursive tree: path → size in bytes. Empty Map on failure — callers treat as "unknown". */
export async function repoTree(fullName, ref) {
  const sizes = new Map();
  try {
    const tree = await apiJson(`/repos/${fullName}/git/trees/${ref}?recursive=1`);
    for (const node of tree?.tree ?? []) {
      if (node.type === 'blob') sizes.set(node.path, node.size ?? 0);
    }
  } catch {
    // An unavailable tree does not affect the main verdict — size checks are skipped.
  }
  return sizes;
}

// ---------------------------------------------------------------------------
// Comments: reuse one sticky comment per marker, so pushes don't stack bot noise.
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

export async function deleteStickyComment(issueNumber, marker) {
  const comments = await apiList(`/repos/${repo()}/issues/${issueNumber}/comments`);
  const existing = comments.find((c) => typeof c.body === 'string' && c.body.includes(marker));
  if (!existing) return 'none';
  await apiJson(`/repos/${repo()}/issues/comments/${existing.id}`, { method: 'DELETE' });
  return `deleted ${existing.id}`;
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

/** GitHub 422s on unknown labels, so create first; existing colors are left alone. */
export async function ensureLabel(name, color, description) {
  try {
    await apiJson(`/repos/${repo()}/labels/${encodeURIComponent(name)}`);
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 404) throw e;
    try {
      await apiJson(`/repos/${repo()}/labels`, { method: 'POST', body: { name, color, description } });
    } catch (e2) {
      // Concurrent creation racing to a 422 is fine.
      if (!(e2 instanceof HttpError) || e2.status !== 422) throw e2;
    }
  }
}

export function repo() {
  const r = process.env.GITHUB_REPOSITORY;
  if (!r) throw new Error('GITHUB_REPOSITORY is not set');
  return r;
}

/** Event JSON (workflows expose it via GITHUB_EVENT_PATH). */
export function readEvent() {
  const p = process.env.GITHUB_EVENT_PATH;
  if (!p) throw new Error('GITHUB_EVENT_PATH is not set');
  return JSON.parse(readFileSync(p, 'utf8'));
}

// ---------------------------------------------------------------------------
// Output: annotations mark the diff directly; the summary is for humans.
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
