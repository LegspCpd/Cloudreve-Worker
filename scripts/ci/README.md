# CI check scripts

Used by `.github/workflows/checks.yml` (one workflow, jobs split by event type).
All CI, build and deploy scripts are English-first; workflow comments, logs and
error messages must stay English.

## Build & Deploy pipeline scripts

| File | Runs on | Purpose |
| --- | --- | --- |
| `../deploy.mjs` | `ci.yml` job `deploy-cloudflare` | KV/R2 provisioning, pinned local wrangler deploy, DB secrets, cache purge, health probe and automatic `wrangler rollback` |
| `../deploy-edgeone.mjs` | `ci.yml` job `deploy-edgeone` | Tencent Cloud API v3 signing, project/env resolution, deployment snapshot, upload and `deployments.revert` on failed health probe |
| `../verify-build.mjs` | `ci.yml` job `build` and `deploy-edgeone` | publish-dir verification (platform config, index refs, bundle syntax, secret patterns, size budgets) and SHA-256 manifest write/verify |
| `../verify-live.mjs` / `../lib/health-check.mjs` | deploy scripts, manual runs | read-only post-deploy probe for the SPA shell, `/api/v4/site/ping` and `/manifest.json` |
| `../fetch-frontend.mjs` | frontend/artifact/build jobs | release/source frontend acquisition with archive path-traversal and link-entry rejection |
| `../build-edgeone.mjs`, `../assemble-edgeone.mjs` | build/artifact jobs | function bundle build and self-contained `edgeone-publish/` assembly |
| `build-aftermath.mjs` | `ci.yml` job `aftermath` | opens/updates one deduplicated `ci-failure` issue on main failures, attaches the failure digest and closes it after recovery |
| `failure-digest.mjs` | `build-aftermath.mjs`, `checks-report.mjs` | pure helpers that strip log timestamps, extract the error lines a failed step printed and render a "Why it failed" markdown section |
| `checks-report.mjs` | `await-checks.mjs` (`--report`) | on a failed Checks run, downloads the failed job logs and prints the failed jobs, failed steps and error lines before the gate exits |
| `await-checks.mjs` | `ci.yml` job `checks-gate`, `simulate.yml` job `gate` | polls the Checks workflow for the triggering commit, aggregates ALL runs for that SHA (fail-closed on any completed non-success, timeout or config error; `--soft` reports `ready=no` instead), unit-tested decision function |
| `test-groups.mjs` | `run-test-group.mjs`, contract tests | single source of truth for the 4-way test matrix: explicit domain suites plus every remaining test file placed by stable hash |
| `run-test-group.mjs` | `checks.yml` job `tests` (matrix `core` / `security` / `storage` / `contracts`) | runs one group sequentially in child processes (failure does not stop the group; output tail printed and exit 1) |
| `../test/build-pipeline-contract.mjs` | `checks.yml` job `tests` | contract tests for workflow gates, credential scoping, rollback paths, artifact verifier and health probe |

## Code scanning matrix

All scanners upload SARIF to GitHub Code Scanning with distinct categories.

| Source | Covers | Config |
| --- | --- | --- |
| `codeql` matrix | `javascript-typescript`, `actions`, `python` | `.github/codeql/<language>.yml` (`security-and-quality` / `security-extended`) |
| `semgrep` | language registry packs + Worker SSRF, header, redirect, DOM taint rules | `.semgrepignore`, `.semgrep/rules.yml` |
| `devskim` | insecure API patterns in `src` | inline exclusion list |
| `bandit` | Python scripts (`-ll -ii`) | inline |
| `trivy` | filesystem vulnerabilities, secrets, misconfigurations | inline |
| `osv-scan` / `scorecard` / `zizmor` | lockfile advisories, repo posture, workflow risk | inline |
| `static-audit` | zero-dependency dangerous-pattern rules | `scripts/ci/static-audit.mjs` |

| File | Runs on | Purpose |
| --- | --- | --- |
| `pr-guard.mjs` | `checks.yml` job `guard` (`pull_request`) | PR rule evaluation; read-only token, verdict goes to an artifact |
| `pr-guard-report.mjs` | `checks.yml` job `guard-report` (`workflow_run`) | posts the verdict back to the PR (sticky comment + labels) with a write token |
| `repo-checks.mjs` | `checks.yml` job `structure` (`pull_request` / push) | reference existence, test registration, syntax, action pinning, source anti-patterns, workflow triggers GitHub refuses to start |
| `privacy-check.mjs` | `checks.yml` job `privacy` (push / `pull_request` / Mondays) | credentials echoed into CI logs, PII in runtime logs, outbound analytics beacons, committed `.env` / private keys / database dumps |
| `issue-triage.mjs` | `checks.yml` job `triage` (`issues`) | AI-chosen label set from the latest body (adds and removes), template completeness, possible duplicates |
| `issue-verify.mjs` | `checks.yml` job `triage` (`issues`) | reads the source the report names, asks a model yes/no, answers in one short comment |
| `lib/issue-labels.mjs` | — | managed label whitelist, objective signals, AI prompt, label diff and mechanical fallback |
| `../test/issue-label-decisions.mjs` | `checks.yml` job `tests` | contract tests for label add/remove on edit and prompt budget |
| `lib/github.mjs` | — | minimal REST client (fetch + backoff retry + pagination) |
| `lib/workflow-audit.mjs` | — | pure privilege review of a workflow's contents; used by `pr-guard.mjs` on the PR's own copy so workflow edits need no manual label |
| `lib/ai.mjs` | — | one JSON answer from any OpenAI-compatible API (`AI_API_KEY`, optional `AI_BASE_URL` / `AI_MODEL`) |
| `lib/diff-context.mjs` | — | compact PR-only review context: changed lines (`+`/`-` + hunk headers), budgeted to keep token spend proportional to the diff |
| `../test/ai-compat-contract.mjs` | `checks.yml` job `tests` | contract tests for self-hosted endpoints, error sanitising and model discovery |
| `../test/pr-diff-context.mjs` | `checks.yml` job `tests` | contract tests for diff-only scope and token budget |
| `../test/workflow-audit.mjs` | `checks.yml` job `tests` (via the CI test matrix) | contract tests for the automatic workflow review (escalation patterns caught, clean edits pass) |

The PR guard is two-step because GitHub blocks `pull_request_target` on public
repos by default since 2026-12-02 (startup_failure with zero jobs, and no REST
API to create the event policy). The judgement runs on `pull_request` with a
read-only token and checks out only `base.sha` — the rules must come from the
base branch, never the PR's scripts. The reporter runs on `workflow_run`, which
gets a write token, and only reads the verdict artifact. Rule changes therefore
take effect on the **base branch**: merge to main first.

## Model calls

`lib/ai.mjs` is the only place that talks to a model, and it needs a key:

| Name | Kind | Meaning |
| --- | --- | --- |
| `AI_API_KEY` | secret | key issued by the configured endpoint (`OPENAI_API_KEY` also accepted). Unset = the AI parts switch themselves off |
| `AI_BASE_URL` | variable **or** secret | default `https://api.openai.com/v1`. Accepts `https://host/v1`, a bare host, or a full `.../chat/completions` URL |
| `AI_MODEL` | variable **or** secret | optional; default `gpt-4o-mini`. If it is not served, the client queries `GET /models` and tries an advertised model; set it to pin one |

Both `AI_BASE_URL` and `AI_MODEL` are read from Variables first, then Secrets,
so either storage location works. A self-hosted gateway only needs its own key
and URL — the workflow never sends that key to `api.openai.com` when a base URL
is configured. If a gateway rejects `response_format` or sampling parameters,
the client retries once with a minimal OpenAI-compatible request.

(GitHub Models was retired on 2026-07-30, so the workflow token alone is not
enough any more — the old endpoint now answers a `text/plain: OK` tombstone.)

Failure is always `{ ok: false }`, and callers treat that as "no verdict":

- `issue-triage` falls back to its mechanical label rules (including removing
  `needs-template` once the body follows the template);
- `issue-verify` posts **nothing** — a confident wrong answer on a public issue
  costs more than silence, and the step summary records the failure;
- the guard drops the advisory section and keeps judging by rules.

Issue labels are recomputed on `opened`, `edited` and `reopened`: the model
receives the current title, body (<= 5,000 chars), current labels and objective
signals, then returns the complete target set of managed labels. The diff
against existing labels decides what to add and what to remove (only managed
labels are touched; maintainer and verification labels stay intact). When no
further notice is needed, the previous triage comment is deleted.

Nothing from a branch is executed. `issue-verify` reads only the source files
named by the reporter (<= 7,000 chars). `pr-guard` uses `lib/diff-context.mjs`:
only `+`/`-` lines and hunk headers of the PR's own diff, no unchanged context,
no full-repo tree; generated bundles, lockfiles and build artifacts are skipped,
source files come before docs, capped at 6 files / 3,600 chars (~900 tokens) of
input. It reports defects only, as advisory `warn` rows.

## Run locally

```bash
npm run check:repo                      # structure self-check, a few seconds
node scripts/ci/run-test-group.mjs contracts   # one CI test group locally (core|security|storage|contracts)
node scripts/ci/pr-guard.mjs --dry      # needs GITHUB_EVENT_PATH pointing at a PR event JSON
node scripts/ci/issue-verify.mjs --dry  # needs GITHUB_EVENT_PATH with an `issues` event
```

`--dry` prints the verdict without commenting or labelling.

## Tuning

Thresholds live at the top of each script or next to the rule itself. Push and
the next event picks them up (the guard reads the **base branch** copy, so
merge first).
