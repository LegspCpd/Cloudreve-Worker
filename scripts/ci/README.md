# CI check scripts

Used by `.github/workflows/checks.yml` (one workflow, jobs split by event type).

| File | Runs on | Purpose |
| --- | --- | --- |
| `pr-guard.mjs` | `checks.yml` job `guard` (`pull_request`) | PR rule evaluation; read-only token, verdict goes to an artifact |
| `pr-guard-report.mjs` | `checks.yml` job `guard-report` (`workflow_run`) | posts the verdict back to the PR (sticky comment + labels) with a write token |
| `repo-checks.mjs` | `checks.yml` job `structure` (`pull_request` / push) | reference existence, test registration, syntax, action pinning |
| `issue-triage.mjs` | `checks.yml` job `triage` (`issues`) | kind labels, template completeness, possible duplicates |
| `lib/github.mjs` | — | minimal REST client (fetch + backoff retry + pagination) |

The PR guard is two-step because GitHub blocks `pull_request_target` on public
repos by default since 2026-12-02 (startup_failure with zero jobs, and no REST
API to create the event policy). The judgement runs on `pull_request` with a
read-only token and checks out only `base.sha` — the rules must come from the
base branch, never the PR's scripts. The reporter runs on `workflow_run`, which
gets a write token, and only reads the verdict artifact. Rule changes therefore
take effect on the **base branch**: merge to main first.

## Run locally

```bash
npm run check:repo                      # structure self-check, a few seconds
node scripts/ci/pr-guard.mjs --dry      # needs GITHUB_EVENT_PATH pointing at a PR event JSON
```

`--dry` prints the verdict without commenting or labelling.

## Tuning

Thresholds live at the top of each script or next to the rule itself. Push and
the next event picks them up (the guard reads the **base branch** copy, so
merge first).
