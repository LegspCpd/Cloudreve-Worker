<div align="center">

<a href="https://cloudreve.org/"><img src="https://raw.githubusercontent.com/cloudreve/frontend/master/public/static/img/logo192.png" width="120" alt="Cloudreve"></a>

# Cloudreve-Worker

**Cloudreve v4 front/back end running on Cloudflare Workers — rewritten in TypeScript.**

![License](https://img.shields.io/badge/license-GPL--3.0-blue)
![Runtime](https://img.shields.io/badge/runtime-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Language](https://img.shields.io/badge/language-TypeScript-3178C6?logo=typescript&logoColor=white)
![Database](https://img.shields.io/badge/database-PostgreSQL-336791)
![Upstream](https://img.shields.io/badge/aligned%20with-Cloudreve%204.20.0-lightgrey)
[![Ask DeepWiki](https://img.shields.io/badge/Ask%20DeepWiki-deepwiki.com-8A2BE2?logo=wikipedia&logoColor=white)](https://deepwiki.com/LegspCpd/Cloudreve-Worker)

[Upstream home](https://cloudreve.org) • [Upstream demo](https://demo.cloudreve.org) • [Upstream docs](https://docs.cloudreve.org) • [Upstream repo](https://github.com/cloudreve/Cloudreve)

<br>

<img src="https://raw.githubusercontent.com/cloudreve/docs/master/images/homepage.png" width="860" alt="Cloudreve screenshot">

<sub>Logo and screenshot come from the upstream Cloudreve project. This project ships the official frontend, so the UI matches upstream.</sub>

</div>

> [!IMPORTANT]
> **This is not an official Cloudreve project.** It is a third-party port of Cloudreve and has no affiliation with the official project. The Cloudreve name, logo, and frontend belong to the upstream authors. If you run into problems, open an Issue in this repository — do not bother upstream.

> [!NOTE]
> **This project is developed with AI assistance.** If you are not comfortable with AI-generated code, feel free to skip this project; see the [AI-assisted development statement](#ai-assisted-development-statement).

---

[简体中文](./README.md) • English (US)

## Introduction

The Cloudreve v4 backend, rewritten in TypeScript to run on Cloudflare Workers. It is not a compiled Go binary — Go cannot run on Workers.

Storage goes through R2 / S3 / OneDrive / Upyun etc., the database is any PostgreSQL (Neon over the HTTP driver; Supabase / CockroachDB / Xata / Prisma Postgres / Railway / Render / self-hosted over the standard protocol), and the frontend is the official one, released together with the Worker.

## Runtimes

| Platform | Entry | Status |
|---|---|---|
| Cloudflare Workers | `src/index.ts` | Primary platform, most complete |
| EdgeOne Pages | `api/makers.ts` | Secondary platform, maintained |
| Alibaba Cloud ESA | `api/esa.ts` | Deprecated, files kept, no longer built or deployed |

## Deployment

> [!TIP]
> **Manual deployment is recommended**: fork this repo and connect it to Cloudflare; afterwards "Sync fork" brings in updates. The one-click deploy creates an independent copy that does not follow updates.

1. Create a project at [neon.tech](https://neon.tech) and copy the **Connection string** (starts with `postgresql://`).
2. **Fork** this repository on GitHub.
3. Cloudflare → Workers & Pages → Create → pick your fork; build command `npm install`, deploy command `npm run deploy`, leave the output directory empty.
4. Add `DATABASE_URL` under the project's environment variables, then redeploy.
5. Open the Worker URL and register the first account — it **automatically becomes the admin**.

`npm run deploy` automatically creates KV and R2 (reusing existing names) and writes them back into `wrangler.toml`. Tables are created automatically on first site visit.

> [!WARNING]
> Do not change the build command to `npm run build` — that is a CI dry-run check and would multiply the build time.

**Required after deploying:**

- Set `SITE_URL` to your Worker URL, otherwise share short links and download direct links are wrong
- Add a **storage policy** in the admin panel and bind it to a user group; there is no storage backend by default, so uploads fail

**Updates:** click "Sync fork" on your fork's page and Workers Builds redeploys automatically.

<details>
<summary>One-click deploy (not recommended — does not follow updates)</summary>

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LegspCpd/Cloudreve-Worker)

On the deploy page, set `DATABASE_URL` to a PostgreSQL connection string and click Deploy.

</details>

For the full walkthrough, storage policies, node storage, WebDAV, and troubleshooting see [DEPLOY.md](DEPLOY.md) (Chinese).

## Environment variables

Only `DATABASE_URL` is required; everything else is optional. Location: Workers → Settings → Variables and Secrets.

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string (Neon / Supabase / CockroachDB / Xata / Prisma Postgres / self-hosted) |
| `DB_PROVIDER` | No | `neon` or `postgres`; empty means auto-detect from the connection string host |
| `HYPERDRIVE` | No | A Cloudflare binding, not a variable. Recommended for non-Neon Postgres; edge connection pool |
| `SITE_URL` | Recommended | Public site URL; falls back to the panel's siteURL when unset |
| `JWT_SECRET` | No | Token signing secret; auto-generated and stored in the database when unset |
| `ADMIN_EMAIL` + `ADMIN_PASSWORD` | No | Fallback admin, both must be set to take effect; for recovering admin access. Store as a Secret. **Set these at deploy time**: an empty database lets the first registrant take over as admin, and a `*.workers.dev` subdomain can be claimed by someone else before you are |
| `FRONTEND_URL` | No | Only when the frontend is deployed separately; reverse proxy takes priority |
| `CORS_ALLOW_ORIGINS` | No | Allowed CORS origins, comma-separated; unnecessary for same-origin |
| `R2_PUBLIC_BASE` | No | R2 public domain; direct links become unsigned when set |
| `OPEN_VIP` | No | Frontend bundle variant. `1` = extended build; unset / other = stock build. Build-time variable (Workers Builds / repo Actions secrets & vars), not a runtime one. |
| `KV_COUNT` | No | Number of KV namespaces, 1–5, default 1 |
| `DATABASE_URL_2` … `_5` | No | Backup databases, in order. All are full-copied from the primary automatically; all but the last can serve as `DB_FAILOVER` targets |
| `AUDIT_DB` / `METADATA_DB` | No | Optional: write audit logs / file metadata to a separate database (split the hot path); does not occupy backup slots |
| `DB_FAILOVER` | No | Set `1` to enable primary failover, emergency use only |

> [!IMPORTANT]
> `KV_COUNT` must not go into "Variables and Secrets" — it is a build-time value: the number of bindings is fixed at build time, and if it cannot be read it **silently falls back to 1**. Configure it in **Workers Builds environment variables**, or place a `KV_COUNT` file in the repository root.

SMTP mail, storage policies, full-text search, group permissions, and WebDAV accounts are configured in the admin panel.

**Multi-KV:** with `KV_COUNT=2..5` namespaces are split by role (site cache / sessions / uploads / external credentials / bootstrap flag) to ease concurrent write rate limits.

**Backup databases:** read-only cold standby, **not active-active**. Data written during failover is overwritten by the primary on the next sync. With several configured, failover follows `DATABASE_URL_2`, `_3`… in order; the last one never serves traffic and is backup only. ⚠️ Sync is a **full-database overwrite**: if the primary is accidentally pointed at an empty or wrong database, the next sync wipes the last valid data out of the standby too — verify the target before changing connection strings, and pause writes first if you suspect a misconfiguration.

## Features

File management (upload/download, move/copy, rename, delete, recycle bin), shares and direct links, WebDAV (including RFC 4918 write locks), multiple storage policies, user groups and permissions, admin panel, offline downloads and archive extraction, payments and gift cards, OIDC / QQ login, OAuth provider, audit logs, file encryption, Windows desktop client support.

**Storage backends:** R2 / S3 / OSS / COS / OBS / KS3 / Qiniu / OneDrive / Upyun, plus **node storage**. S3-compatible backends (including Qiniu's S3 endpoint) support browser direct upload and multipart; Upyun has no S3 compatibility layer and only works relayed through the Worker — no multipart, no listing import. Per-provider endpoint, region, and bucket requirements are in [DEPLOY.md](DEPLOY.md) (Chinese).

**Node storage:** attach a machine with a disk as a slave node (official Cloudreve slave, or the bundled `agent/cloudreve-node-agent.mjs`) and files land on its local disk. The Worker has no hard drive — this is the only form "local filesystem storage" takes in a cloud function. Slave nodes can also take offline download tasks, without the 200MB size gate, and without consuming the Worker's CPU budget.

**File encryption:** with "file encryption" enabled on a storage policy, new uploads are encrypted in the browser with AES-256-CTR before upload; the storage backend (OneDrive/S3/R2) only ever sees ciphertext. On download the Worker restores the plaintext transparently. Keys live in the database, separate from the storage backend, so the storage provider cannot read plaintext — but the Worker itself can decrypt, so this is not passphrase-based zero knowledge. Relay policies are not encrypted (matching the official frontend), and encrypted files get no thumbnails.

**Pro features:** writable shares (guests can upload, rename, delete inside a share), share access whitelists (by user / user group), download-disabled shares and writable save-to-drive, paid shares, 2FA re-verification for sensitive actions, OAuth state CSRF protection, WOPI save-as, video first-frame covers, media metadata backfill for existing files.

**Pro group / site switches (aligned with Cloudreve Pro):** group-level `share_free` (group members bypass paid-share purchase), `esclate_anonymity` (allow granting write permission to anonymous visitors), `folder_direct_link` (folder direct links), `migrate_policy` (storage policy migration), `allowed_nodes` / `allow_select_node` (task node allowlist / node selection), `default_pinned` (default pinned shares), `compress_size` / `decompress_size` (archive size caps); site-level `default_symbolics` (initial share shortcuts for new users), `app_feedback` / `app_forum`, announcement. Custom property `user` type, email templates, audit events, SSO, VAS/credits/products/gift codes and the load-balance policy are all wired up.

Writable-share buttons and the whitelist UI ship via `frontend-patches` (the `useActionDisplayOpt` patch removes the two `owned` hardcodings in the official frontend and switches the write buttons to backend capability flags); [`patches-optional/`](patches-optional/README.md) keeps the old unsynthesized draft backups.

**Aligned with upstream `4.20.0` (2026-12-11, `4ed77c12`)**: all features and fixes from 4.15 ~ 4.20 are merged, covering all 24 commits in this upstream release. Frontend baseline is `cfa94b3` (since 2026-12-25, one commit ahead of the 4.20.0 submodule: Milkdown 7.26.1; the Sync upstream frontend job in CI follows upstream every 3 days).

| Category | Aligned behavior |
|---|---|
| Features | 3D model viewer (glb/gltf/fbx/obj/stl/ply), per-group custom sidebar navigation, owner-private share notes |
| Performance | Bottom-up batched large-directory deletion; bounded recursive search with pagination preserved; transaction and queue-reload deadlock guards; emoji preset cache locking |
| Security | Content-Type added to S3 multipart presigned URLs, separate HEAD signing for direct links; activation links bound to registration credentials; OAuth consent restricted to first-party sessions; WebDAV read-only method allowlist and malformed-path constraints; write scope required for direct-link mutations; remote-download path traversal guard; single-file shares confined to the authorized subtree; parent metadata redacted in single-file listings; OSS callback body size limit; passkey session key deleted by SessionID |
| Not applicable | qBittorrent 5.2 adaptation, post-commit file event dispatch (no such downloader / transaction layer in the edge build) |

`test/upstream-sync-4.20.mjs` pins these behaviors with contract tests; regressions fail the suite.

**Differences from the official build:** Pro features are fully aligned. The master/worker multi-machine cluster is approximated with a "load-balance virtual policy"; Office collaboration delegates to an external OnlyOffice (this site acts as the WOPI host); video transcoding is not implemented — edge runtimes have no resident transcoding process.

## Local development

Node.js 22.12+ runs it (`engines` floor); 24 LTS is recommended (`.node-version` pins 24.24.0).
All three major versions — 22 / 24 / 26 — run the full test suite in CI (the `Checks` workflow); upgrading is not forced.

```bash
npm install                      # install dependencies
cp .dev.vars.example .dev.vars   # fill in DATABASE_URL
npm run typecheck                # type check
npm run dev                      # start a local server
npm run deploy                   # deploy
```

Other scripts: `db:migrate` create tables, `kv:setup` configure KV, `kv:prepare` backfill KV IDs, `kv:purge` purge and refill caches, `smoke` smoke test, `test:node` slave-node end-to-end test, `test:share-og` share social-preview test.

## AI-assisted development statement

This project is heavily developed with AI models (the author mainly codes locally through APIs); a substantial part of the code in this repo was produced with AI involvement. Smoke tests and a slave-node end-to-end test are included (`npm run smoke`, `npm run test:node`), but omissions are still possible — evaluate it yourself before production and back up important data.

**If you do not want / do not accept AI-produced code, feel free to skip this project** and self-host the official [Cloudreve](https://github.com/cloudreve/Cloudreve) instead.

## License

GPL-3.0. This project is a port of [cloudreve/Cloudreve](https://github.com/cloudreve/Cloudreve) (GPL-3.0) and inherits the same license; see `LICENSE`.

## Acknowledgements

- [cloudreve/Cloudreve](https://github.com/cloudreve/Cloudreve) — upstream project; behavior reference and frontend both come from it
- [Cloudflare Workers](https://workers.cloudflare.com/) and [Neon](https://neon.tech) — making this architecture possible
- AI models — participated in writing and refactoring the code in this project:
  - Claude Opus 5.5
  - ChatGPT 5.6 Sol
  - DeepSeek 4.1 Flash
