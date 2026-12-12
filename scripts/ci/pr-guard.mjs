#!/usr/bin/env node
// PR guard: turns "things that must not be in a PR" into red checks.
//
// Triggered on pull_request (see checks.yml): the token is read-only there, so
// this script only READS REST data — no checkout, no execution of PR code. The
// verdict is written to a local file (--emit) that upload-artifact carries to
// the reporter workflow, which has a write token and posts it back to the PR.
//
// Rules fall into two buckets:
//   error — would put the repo into an inconsistent state, or could smuggle in
//           code execution rights / credentials
//   warn  — does not block, but review should know (size, conflicts, issue link)
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  apiJson,
  apiList,
  ensureLabel,
  stickyComment,
  addLabels,
  removeLabel,
  readEvent,
  readRepoFile,
  repo,
  repoTree,
  sleep,
} from './lib/github.mjs';
import { auditWorkflow } from './lib/workflow-audit.mjs';

const DRY = process.argv.includes('--dry');
// --emit <dir>: artifact mode for the pull_request event. That event's token
// is read-only, so commenting and labelling are impossible here — the verdict
// is written to a local file, carried by upload-artifact, and posted by the
// reporter workflow (workflow_run event, write token). See checks.yml.
// The flag must come in pairs: when workflow and script do not deploy in the
// same commit (base.sha lags one push), an old script would silently ignore
// the unknown flag and fall into the write path, dying on a 403 with a
// read-only token — fail fast instead, so the mismatch shows on the first
// log line.
const EMIT_IDX = process.argv.indexOf('--emit');
let EMIT_DIR = null;
if (EMIT_IDX >= 0) {
  EMIT_DIR = process.argv[EMIT_IDX + 1];
  if (!EMIT_DIR || EMIT_DIR.startsWith('--')) {
    console.error('--emit requires an output directory argument');
    process.exit(2);
  }
}
const MARKER = '<!-- pr-guard -->';

// Title: conventional commits, non-empty summary after the colon.
// Chinese summaries are fine (`fix: pagination total degrades to 0`).
const TITLE_RE = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([\w./-]+\))?!?:\s+\S.{5,}$/i;

// Files that must never enter the repo. `*.log` / `*.tmp` match by suffix only,
// to avoid false positives on documentation.
const JUNK_RE = /(^|\/)(\.DS_Store|Thumbs\.db|npm-debug\.log|yarn-error\.log|pnpm-debug\.log)$|\.(log|tmp|orig|rej)$|(^|\/)node_modules\//;
const ENV_EXEMPT = /(^|\/)\.env\.(example|sample|template)$/;

const ARTIFACT_PREFIXES = ['cloud-functions/', 'frontend/'];
const WORKFLOW_PREFIXES = ['.github/workflows/', '.github/actions/'];

const event = readEvent();
const pr = event.pull_request;
if (!pr) {
  console.log('Not a pull_request event, skipping');
  process.exit(0);
}

const repoName = repo();
const prNumber = pr.number;
// OWNER / MEMBER / COLLABORATOR get softer handling on style rules (title /
// description); hard rules apply to everyone.
const internal = ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(pr.author_association);

// GitHub computes `mergeable` asynchronously and often returns null on the
// first call. Wait up to three times; still null → report as "unknown".
let info = await apiJson(`/repos/${repoName}/pulls/${prNumber}`);
for (let i = 0; i < 3 && info.mergeable === null; i += 1) {
  await sleep(2500);
  info = await apiJson(`/repos/${repoName}/pulls/${prNumber}`);
}

// Read labels from the live API object, never from the workflow event payload:
// rerun-failed-jobs replays the original snapshot. Kept generic because labels
// still drive other rules (e.g. release / ci-approved-style external waivers).
const labels = new Set((info.labels ?? pr.labels ?? []).map((l) => l.name));

const files = await apiList(`/repos/${repoName}/pulls/${prNumber}/files`);
const touched = files.map((f) => f.filename);
const headRepo = pr.head?.repo?.full_name ?? repoName;
const headSha = pr.head?.sha;

const findings = [];
const add = (level, id, title, detail, files2 = []) => {
  findings.push({ level, id, title, detail, files: files2 });
};

const touchList = (predicate) => touched.filter((p) => predicate(p));

// ---------------------------------------------------------------------------
// error: build artifacts
// ---------------------------------------------------------------------------
const artifacts = touchList((p) => ARTIFACT_PREFIXES.some((x) => p.startsWith(x)));
if (artifacts.length) {
  add(
    'error',
    'artifact',
    'CI artifacts must not be committed',
    `${artifacts.length} file(s) are build artifacts; CI generates and commits them itself`,
    artifacts.slice(0, 12),
  );
}

// ---------------------------------------------------------------------------
// error: CI / action definitions (privilege surface)
//
// Workflow edits are reviewed automatically, not waved through by a human
// label. The old `ci-approved` gate was a manual approval step with three
// failure modes: a maintainer had to notice and add the label, a re-run replayed
// the original event payload so the fresh label was invisible, and the only
// way to refresh that payload was to close and re-open the PR. None of those
// are safety properties — they are toil.
//
// What actually matters is whether the changed workflow widens privileges. The
// guard reads the PR's own copy of each changed workflow and checks the known
// escalation patterns. Clean edits pass with no human in the loop; only a real
// privilege change blocks. Dependabot bumps and branch PRs are not exempt from
// the content check — the check itself has no false positives for a normal
// SHA pin or test wiring.
// ---------------------------------------------------------------------------
const workflowFiles = touchList((p) => WORKFLOW_PREFIXES.some((x) => p.startsWith(x)));
for (const wfFile of workflowFiles) {
  const text = await readRepoFile(headRepo, headSha, wfFile);
  if (text === null) continue; // unreadable fork ref: workflow-audit still scans the merge ref
  for (const f of auditWorkflow(text, wfFile)) {
    add('error', f.id, f.title, f.detail, [wfFile]);
  }
}

// ---------------------------------------------------------------------------
// error: dependencies out of sync with the lockfile (npm ci would fail hard)
//
// Adding or editing scripts does not require a lockfile change — compare the
// dependency sets instead of rejecting any package.json touch, otherwise every
// test-script-only PR would be a false positive.
// ---------------------------------------------------------------------------
const touchedPkg = touched.includes('package.json');
const touchedLock = touched.includes('package-lock.json');
if (touchedPkg && !touchedLock) {
  const depSnap = (text) => {
    try {
      const p = JSON.parse(text);
      return JSON.stringify(
        ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].map((k) => [k, p[k] ?? {}]),
      );
    } catch {
      return null;
    }
  };
  const [headPkg, basePkg] = await Promise.all([
    readRepoFile(headRepo, headSha, 'package.json'),
    readRepoFile(repoName, info.base?.sha, 'package.json'),
  ]);
  const [headDeps, baseDeps] = [depSnap(headPkg), depSnap(basePkg)];
  // Unreadable base or head (shallow clone, oversized file) → conservative
  // assumption: treat it as a dependency change.
  if (!headDeps || !baseDeps || headDeps !== baseDeps) {
    add('error', 'lockfile', 'Dependencies changed but the lockfile did not', '`npm ci` requires `package-lock.json` to match `package.json`, otherwise it exits with EUSAGE', [
      'package.json',
    ]);
  }
}

// ---------------------------------------------------------------------------
// error: published migrations rewritten (rename / delete / in-place edits
// never re-run, so existing databases would silently diverge from fresh ones)
// ---------------------------------------------------------------------------
const oldMigrations = files.filter((f) => /^migrations\/.*\.sql$/.test(f.filename) && f.status !== 'added');
if (oldMigrations.length) {
  add(
    'error',
    'migration-rewrite',
    'Published migrations must not be modified',
    'migrations run once; editing an old file does not re-run it. Add a new file and bump `BOOTSTRAP_FLAG` instead',
    oldMigrations.map((f) => `${f.filename} (${f.status})`).slice(0, 12),
  );
}

// ---------------------------------------------------------------------------
// error: junk files
// ---------------------------------------------------------------------------
const junk = touched.filter((p) => JUNK_RE.test(p) && !ENV_EXEMPT.test(p));
if (junk.length) {
  add('error', 'junk', 'Local junk files in the commit', 'once committed, these show up on every checkout', junk.slice(0, 12));
}

// ---------------------------------------------------------------------------
// error: oversized added files (GitHub rejects >100MB outright, but a single
// 2MB file is already an incident)
// ---------------------------------------------------------------------------
const added = files.filter((f) => f.status === 'added');
if (added.length) {
  const sizes = await repoTree(headRepo, headSha);
  const big = added
    .map((f) => ({ path: f.filename, size: sizes.get(f.filename) ?? 0 }))
    .filter((x) => x.size > 2 * 1024 * 1024);
  if (big.length) {
    add(
      'error',
      'large-file',
      'Added files larger than 2MiB',
      'binaries / data files do not belong in git; upload to a Release or object storage instead',
      big.map((x) => `${x.path} (${(x.size / 1024 / 1024).toFixed(1)}MiB)`),
    );
  }
}

// ---------------------------------------------------------------------------
// error: new scripts/test-*.mjs not registered in package.json (never runs)
// ---------------------------------------------------------------------------
const newTestScripts = added.map((f) => f.filename).filter((p) => /^scripts\/test-[\w-]+\.mjs$/.test(p));
if (newTestScripts.length) {
  const pkgText = await readRepoFile(headRepo, headSha, 'package.json');
  if (pkgText) {
    let pkg = null;
    try {
      pkg = JSON.parse(pkgText);
    } catch {
      add('error', 'package-json', 'package.json is not valid JSON', 'parsing failed — check for trailing commas or comments');
    }
    if (pkg) {
      const blob = JSON.stringify(pkg.scripts ?? {});
      const unregistered = newTestScripts.filter((p) => !blob.includes(p.split('/').pop()));
      if (unregistered.length) {
        add(
          'error',
          'unregistered-test',
          'New test is not wired to an npm script',
          'not referenced in `package.json` scripts, so CI will never run it',
          unregistered,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// error (warn for members): title / description
// ---------------------------------------------------------------------------
const title = (pr.title ?? '').trim();
if (!TITLE_RE.test(title)) {
  add(
    internal ? 'warn' : 'error',
    'title',
    'Title does not follow the convention',
    'expected `type(scope): what changed` with a concrete summary. `fix: misc fixes` / `update` cannot drive a changelog',
  );
}

const bodyText = (info.body ?? '').replace(/\s+/g, ' ').trim();
if (bodyText.length < 80) {
  add(
    internal ? 'warn' : 'error',
    'description',
    'PR description is too short',
    'state what changed, why, and how to verify (80+ chars; empty template shells do not count)',
  );
}

// ---------------------------------------------------------------------------
// warn: size, conflicts, issue link, commit messages
// ---------------------------------------------------------------------------
const totalChurn = (info.additions ?? 0) + (info.deletions ?? 0);
if (files.length > 40 || totalChurn > 3000) {
  add(
    'warn',
    'size',
    'PR is very large',
    `${files.length} files / +${info.additions ?? 0} −${info.deletions ?? 0}. Past this size, bisecting a regression is painful — consider splitting by topic`,
  );
}

if (info.mergeable === false) {
  add('warn', 'conflict', 'Conflicts with the base branch', 'GitHub status is `dirty`; rebase before merging');
}

const refsIssue = /(close[sd]?|fix(e[sd])?|resolve[sd]?)\s+#\d+/i.test(bodyText) || /#\d+/.test(bodyText);
if (!refsIssue) {
  add('warn', 'no-issue', 'No linked issue', 'no `Closes #N` or issue link in the description; ignore for purely discussion changes');
}

const badCommits = await apiList(`/repos/${repoName}/pulls/${prNumber}/commits`).catch(() => []);
const messy = badCommits
  .map((c) => c.commit.message.split('\n')[0].trim())
  .filter((m) => /^(wip|tmp|test|update|fix|fix bug|changes?|asdf|\.+)$/i.test(m) || m.length > 120);
if (messy.length) {
  add('warn', 'commit-msg', 'Commit titles carry no information', 'run `git rebase -i` before merging — these titles end up in main history', messy.slice(0, 6));
}

// ---------------------------------------------------------------------------
// warn (advisory): what the change itself looks wrong about
//
// The rules above are mechanical. This one reads the diff and asks a model to
// point at concrete defects ("this throws before the await", "this deletes the
// row the loop still uses"). Findings are warnings, never errors: a model is
// not the merge gate, and a false positive must not block a correct PR. The
// diff text is the only PR content used - nothing from the branch is executed.
// ---------------------------------------------------------------------------
const AI_TEXT_CAP = 6000;
const AI_SKIP = /^(package-lock\.json|frontend\/|cloud-functions\/|.*\.map$|.*\.min\.js$)/;
const aiPatch = files
  .filter((f) => !AI_SKIP.test(f.filename))
  .map((f) => `--- ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})\n${(f.patch ?? '').slice(0, 1500)}`)
  .join('\n\n')
  .slice(0, AI_TEXT_CAP);

const { askJson, aiConfigured } = await import('./lib/ai.mjs');
if (aiPatch.length > 200 && aiConfigured()) {
  const verdict = await askJson(
    [
      'You review a pull request diff for a Cloudflare Workers codebase (TypeScript, Hono, Postgres).',
      'Report only defects you can point at in the diff: wrong logic, unhandled rejection,',
      'missing await, broken error path, secret/CPU-heavy work on a hot path, SQL that can',
      'return the wrong rows. Do not restate style preferences, do not ask for tests, do not',
      'guess about code outside the diff. If you see nothing solid, return an empty list.',
      'JSON only: {"issues":[{"file":"<path>","line":"<new line number or ?>",',
      '"severity":"high|medium|low","problem":"<=20 words","fix":"<=12 words"}]}',
    ].join(' '),
    `PR title: ${pr.title}\n\nDiff:\n${aiPatch}`,
    { maxTokens: 900 },
  );
  if (!verdict.ok) {
    console.log(`AI review skipped: ${verdict.error}`);
  } else {
    const list = Array.isArray(verdict.data?.issues) ? verdict.data.issues : [];
    for (const [i, it] of list.slice(0, 5).entries()) {
      if (!it || typeof it.problem !== 'string') continue;
      add(
        'warn',
        `ai-${i}`,
        `Reviewer: ${it.problem}`,
        `${it.fix ? `${it.fix} — ` : ''}\`${it.file ?? '?'}:${it.line ?? '?'}\` (${it.severity ?? 'medium'}). Advisory: check it, do not take it as an order.`,
        it.file ? [String(it.file)] : [],
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Output: annotations → verdict file / sticky comment / label
// ---------------------------------------------------------------------------
const errors = findings.filter((f) => f.level === 'error');
const warns = findings.filter((f) => f.level === 'warn');

const escAnnotation = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

for (const f of findings) {
  const props = [];
  if (f.files[0]) props.push(`file=${escAnnotation(f.files[0])}`);
  props.push(`title=${escAnnotation(f.title)}`);
  console.log(`::${f.level === 'error' ? 'error' : 'warning'} ${props.join(',')}::${escAnnotation(f.detail)}`);
}

const lines = [];
lines.push(MARKER);
lines.push(`### PR checks: ${errors.length ? `**${errors.length} failed**` : 'passed'}${warns.length ? ` · ${warns.length} notice(s)` : ''}`);
lines.push('');
lines.push('| Level | Rule | Detail |');
lines.push('| --- | --- | --- |');
for (const f of findings) {
  const icon = f.level === 'error' ? '❌' : '⚠️';
  const detail = f.files.length ? `${f.detail}<br>\`${f.files.slice(0, 6).join('` \`')}\`` : f.detail;
  lines.push(`| ${icon} | ${f.title} | ${detail} |`);
}
if (!findings.length) lines.push('| ✅ | — | no rule matched |');
lines.push('');

const explained = new Set(findings.map((f) => f.id));
const notes = [];
if (explained.has('artifact'))
  notes.push(
    '**CI artifacts**: `cloud-functions/[[default]].js` is generated and committed by the artifact job in `ci.yml`. Committing it from a PR means: racing the pipeline, burying the real code diff under hundreds of KB of compressed output, and letting the next build get overwritten by a stale artifact. To verify reproducibility, rebuild locally and compare sha256 — do not commit the file.',
  );
for (const id of ['workflow-trigger', 'workflow-self-run', 'workflow-unpinned', 'workflow-write-all']) {
  if (!explained.has(id)) continue;
  notes.push(
    `**Workflow safety**: the changed workflow was checked automatically. Fix the reported pattern in \`.github/workflows/\` and push — no label or maintainer action is needed.`,
  );
  break;
}
if (explained.has('migration-rewrite'))
  notes.push(
    '**Migrations**: `migrations/*.sql` may only be added. Editing an old file does not re-run it (the bootstrap marker is already past), so existing and fresh databases would diverge.',
  );
if (explained.has('lockfile'))
  notes.push('**Lockfile**: CI installs with `npm ci`, which requires `package-lock.json` to match `package.json` exactly, or it exits with EUSAGE.');
if (notes.length) {
  lines.push('<details><summary>Why these rules exist</summary>', '', ...notes.map((n) => '- ' + n), '', '</details>');
}

lines.push('');
lines.push(
  `<sub>Generated by \`.github/workflows/checks.yml\` · [run log](${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repoName}/actions/runs/${process.env.GITHUB_RUN_ID ?? ''}) · rules in \`scripts/ci/README.md\`</sub>`,
);

const commentBody = lines.join('\n');

if (EMIT_DIR) {
  mkdirSync(EMIT_DIR, { recursive: true });
  const verdict = {
    prNumber,
    headSha,
    runId: Number(process.env.GITHUB_RUN_ID || 0),
    errors: errors.map((f) => ({ id: f.id, title: f.title })),
    warns: warns.map((f) => ({ id: f.id, title: f.title })),
    comment: commentBody,
  };
  writeFileSync(path.join(EMIT_DIR, 'verdict.json'), JSON.stringify(verdict, null, 2));
  writeFileSync(path.join(EMIT_DIR, 'verdict.md'), commentBody);
  console.log(`verdict written to ${EMIT_DIR}/ (${errors.length} error(s))`);
  process.exit(errors.length ? 1 : 0);
}

if (DRY) {
  console.log('\n===== sticky comment (dry) =====\n' + commentBody);
  const p = process.env.GITHUB_STEP_SUMMARY;
  if (p) appendFileSync(p, commentBody.replace(MARKER, '') + '\n');
  process.exit(errors.length ? 1 : 0);
}

// Direct write mode (only usable where a write-capable token exists):
// posts the sticky comment and labels itself. In the current two-step setup
// the reporter does this instead.
await ensureLabel('guard:failed', 'd73a4a', 'PR guard failed');
await ensureLabel('guard:passed', '0e8a16', 'PR guard passed');

const commentUrl = await stickyComment(prNumber, MARKER, commentBody);
console.log(`comment ${commentUrl}`);

if (errors.length) {
  await addLabels(prNumber, ['guard:failed']);
  await removeLabel(prNumber, 'guard:passed');
  const p = process.env.GITHUB_STEP_SUMMARY;
  if (p) appendFileSync(p, `❌ PR #${prNumber} failed guard: ${errors.map((e) => e.title).join(' / ')}\n`);
  console.log(`\n${errors.length} error(s)`);
  process.exit(1);
}

await addLabels(prNumber, ['guard:passed']);
await removeLabel(prNumber, 'guard:failed');
const p = process.env.GITHUB_STEP_SUMMARY;
if (p) appendFileSync(p, `✅ PR #${prNumber} passed guard${warns.length ? ` (${warns.length} notice(s))` : ''}\n`);
console.log('pr-guard ok');
