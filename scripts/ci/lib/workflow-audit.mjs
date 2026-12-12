// Automatic privilege review for a workflow file's contents.
//
// Shared by scripts/ci/pr-guard.mjs (applied to the PR's own copy of each
// changed workflow) and test/workflow-audit.mjs (contract tests). Keeping the
// detection in one place means the guard and its tests cannot drift apart.
//
// Pure: returns an array of { id, title, detail } and never touches the network
// or the filesystem, so it is safe to run on untrusted content.

const OFFICIAL_OWNERS = new Set(['actions', 'github']);

/** Strip full-line comments so a documented pattern is not flagged as live. */
function liveLines(text) {
  return text
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');
}

/**
 * Audit one workflow file.
 * @param {string} text  raw workflow YAML
 * @param {string} file  repo-relative path, used only in messages
 * @returns {{id: string, title: string, detail: string}[]}
 */
export function auditWorkflow(text, file) {
  const out = [];
  const live = liveLines(text);
  const report = (id, title, detail) => out.push({ id, title, detail });

  // (1) pull_request_target is disabled by default on public repos since
  // 2026-12-02, and is the classic token-exfiltration trigger.
  if (/^\s{0,4}pull_request_target:\s*$/m.test(live)) {
    report(
      'workflow-trigger',
      'workflow uses pull_request_target',
      `${file} enables pull_request_target: the workflow runs with a write token and secrets on untrusted PR content. Split it into pull_request + workflow_run.`,
    );
  }

  // (2) workflow_run listening to itself makes GitHub reject the whole file.
  const selfName = text.match(/^name:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
  const hasWorkflowRun = /^\s{0,4}workflow_run:\s*$/m.test(live);
  const wrBlock = hasWorkflowRun ? live.slice(live.indexOf('workflow_run:')) : '';
  if (selfName && wrBlock && wrBlock.includes(selfName)) {
    report(
      'workflow-self-run',
      'workflow listens to itself',
      `${file} has a workflow_run trigger naming its own workflow; GitHub fails the file to parse.`,
    );
  }

  // (3) a third-party action on a floating tag is a supply-chain hole: the
  // tag can be repointed after approval. Official actions may stay on vN.
  for (const m of live.matchAll(/uses:\s*([^@\s]+)@(\S+)/g)) {
    const [target, rawRef] = [m[1], m[2].replace(/["']$/, '')];
    if (target.startsWith('docker://') || target.startsWith('./')) continue;
    const owner = target.split('/')[0].toLowerCase();
    if (/^[0-9a-f]{40}$/i.test(rawRef) || OFFICIAL_OWNERS.has(owner)) continue;
    report(
      'workflow-unpinned',
      'third-party action is not pinned',
      `${file} uses ${target}@${rawRef}; a floating tag can be repointed after merge. Pin the 40-char commit SHA.`,
    );
  }

  // (4) write-all grants every scope, including contents: write, to every job.
  if (/^\s{0,2}permissions:\s*write-all\s*$/m.test(live)) {
    report(
      'workflow-write-all',
      'workflow grants write-all permissions',
      `${file} sets permissions: write-all; grant only the scopes the job needs.`,
    );
  }

  return out;
}
