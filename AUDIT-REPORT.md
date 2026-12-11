# Cloudreve-Worker — Deep Audit Report

Scope: 150 TypeScript source files under `src/` — payments, sharing, auth, storage, archiving, search, admin, database sharding, primary/backup sync, caching, upload drivers.

**31 issues found and fixed** (11 high / 4 medium-high / 14 medium / 2 low-medium).

**Verification baseline**

- 62 test suites green — 31 of them new contract tests, most running real SQL against **PGlite** (an actual Postgres engine in WASM) or executing the code under test after an **esbuild** bundle
- `npx tsc --noEmit` passes
- The EdgeOne build artifact is **byte-for-byte reproducible** (rebuild sha256 matches the committed file)

---

## 1. Failure-mode taxonomy

The useful part of this report is not the count — it is *what shape the bugs in this project take*. Each mode comes with a reusable detection method.

| Failure mode | Count | Signature | How to find it |
|---|---|---|---|
| Silent failure | 8 | No error; the result is just wrong | Grep `.catch(() => undefined)`, bare `catch {}`, unguarded `JSON.parse`; look for paths that report success on bad data |
| Authorization | 7 | One gate missing on a secondary entry point | Follow **every entry point** that reaches the same data and compare their checks |
| Boundary | 4 | Only triggers on specific input | Feed parsers extreme input: over-long, multi-byte, percent-escaped, negative |
| Config drift | 4 | Code is self-consistent but disagrees with reality | **Mechanical diff**: generate both sides (list vs actual tables/keys/constants) with a script |
| Atomicity | 3 | A window in the middle of a multi-step write | Find `read → check → write` and `step1 → step2 → step3` outside a transaction |
| Consistency | 3 | A cross-table or cross-entity reference is broken | Trace the lifecycle of shared resources (entities, shares, direct links) through every operation that touches them |
| Deployment shape | 2 | Fine single-node; breaks with sharding or multiple instances | Take code that assumes "the data is in one database" and re-check it with sharding configured |

### Why these slip through

- **Silent failure (8)** — the operation reports success. Nothing in the logs indicates a problem, and the symptom surfaces elsewhere (a truncated file, a stale directory listing, an empty search result).
- **Authorization (7)** — the *main* path has the check; a secondary entry point added later forgot to copy it. The two share a data-access helper, so the omission is invisible unless you enumerate callers.
- **Config drift (4)** — the code compiles, the types line up, and the list looks plausible. Only a mechanical comparison against the real schema or key set reveals the gap.
- **Deployment shape (2)** — both require `DATABASE_URL_2`/`_3` to be set to appear at all, and CI runs single-database.

---

## 2. Issue list

| # | Issue | Level | Mode | Root cause | Fix |
|---|---|---|---|---|---|
| 1 | Share "save to my files" bypassed the ACL and ShareDownload gates | high | Authorization | `resolveShareSource` only checked expiry and password; `/share/save/:id` is a separate entry point that read `file.share_files` directly, so anyone outside the ACL (or a group with `ShareDownload` disabled) could copy the whole file into their own space and download it from there | Apply `shareAclAllows` + `GroupPermission.ShareDownload`, matching the navigator and `info()` |
| 2 | Paid share purchase was not atomic — double charge or lost funds | medium-high | Atomicity | Three-step sequence (addPurchase → transferCredit → removePurchase on failure). Purchase row landed before the money moved, so a concurrent `/share/save` saw `hasPurchased()=true` and let the buyer take the file; a later failure rolled the row back | Single statement with `already` + `seller_ok` CTEs |
| 3 | Download-quota-limited shares could be over-downloaded concurrently | medium | Atomicity | Read `remain_downloads`, serve content, then increment. Two concurrent requests both passed the read check | Reserve the slot atomically (`reserveShareDownload`) before emitting content |
| 4 | `list` name search did not escape LIKE wildcards | medium | Boundary | Searching a literal `_` matched every file with at least one character; `%` matched everything | `escapeLike` + `ESCAPE '\'` |
| 5 | Metadata value filters had the same wildcard problem | medium | Boundary | Same as #4, via `?meta_<key>=%` | Same as #4 |
| 6 | `searchUnder` returned total=0 on an empty page | medium | Silent failure | COUNT reused the LIMIT-ed query, so the last page reported zero results | Independent COUNT, plus reserve the root placeholder before snapshotting params |
| 7 | `setPolicyIds` updated the legacy column outside the transaction | low-medium | Atomicity | A failure mid-switch left a half-applied group policy set | Move the UPDATE inside the transaction |
| 8 | tar pax truncated multi-byte file names | high | Boundary | Sliced UTF-8 bytes using UTF-16 character indices | Rewrite `parsePax` to slice on bytes |
| 9 | `currency_unit` was never used in amount conversion | medium-high | Config drift | The configured currency unit was ignored, so amounts were off by 100× | `yuanToMinor(price, unit)` at all four call sites |
| 10 | Full-text search swallowed errors silently | medium | Silent failure | `.catch(() => undefined)` masked real errors; indexing failed quietly | `ignoreStatus(path, init, codes)` ignores only explicit status codes |
| 11 | Admin batch entity delete broke references and left orphan objects | high | Consistency | Deleted entity rows directly without checking reference counts, deleting physical objects, or refunding quota | `byIds` → filter orphans → delete objects → refund storage → `hardDelete` |
| 12 | Secret settings keys used two different sets for read and write | low-medium | Config drift | The set hidden on GET differed from the set protected on PATCH, so hidden keys could still be modified | Share one `SETTINGS_SECRET_KEYS` constant |
| 13 | Empty group policy set resolved differently depending on how it was called | medium | Authorization | Without a `user` argument it fell back to the default policy and treated it as *allowed*, granting upload rights that should not exist | Always fall back to `resolvePolicy(null)`; `assertPolicyAllowed` passes `requireUser()` |
| 14 | HashID encoding produced an empty string for invalid ids | medium | Silent failure | `hashids` returns `''` for negative, fractional, NaN, or unsafe-integer input instead of throwing; the empty id then went out in API responses and broke every downstream request with no server log | Validate non-negative safe integers first and throw |
| 15 | 2FA second step degraded to no verification at all | high | Authorization | `if (user.two_factor_secret && !validateTotp(...))` — an empty secret short-circuits `&&`, skipping verification entirely. The session's whole meaning is "password passed, second factor pending", so clearing 2FA while a session was pending let anyone holding the session id log in without a code | Reject when the secret is missing; verify unconditionally on the normal path |
| 16 | OIDC auto-register could reuse a banned account | high | Authorization | `byEmail` filters only on email and `deleted_at`, not `status`. On a unique-constraint conflict the code reused the existing row without checking whether it was banned | Check `status !== 'active'` before reuse |
| 17 | Social login had the identical ban bypass | high | Authorization | Same as #16 via `byEmailWithGroup` | Same as #16 |
| 18 | Entity detail listed trash files as related files | medium | Consistency | The `files` table has no `deleted_at`; trash is `file_children IS NULL AND name <> ''`. That condition was not excluded, so admins saw entries named after random UUIDs | `AND NOT (file_children IS NULL AND name <> '')` |
| 19 | Cross-policy transfer corrupted shared entities | high | Consistency | Copy and save-to-my-files share one physical entity (reference counting, no object copy). `transferOne` rewrote the shared entity's `source` in place and then deleted the old object, so every other referencing file still pointed at the old policy and got a 404 on download | When `reference_count > 1`, detach into a dedicated entity first |
| 20 | Batch delete reported only URIs; trash retention used the wrong user | medium | Silent failure | The real failure reason was discarded; retention read `ctx.user` (the actor) instead of the file owner | Report `URI: reason`; read the owner's group via `file.owner_id` |
| 21 | WebDAV PROPFIND silently truncated directories over 5000 entries | medium | Silent failure | Clients concluded the directory had only that many entries, so sync missed files | Return 507 + `X-Dav-Error` when `pagination.total_items` exceeds the cap |
| 22 | Primary→backup sync list was missing 6 business tables | high | Config drift | Tables outside the list were never synced, and `verifyTables()` only compares *within* the list, so a missing entry is invisible. After failover the data was simply gone while the report showed "0 rows" | Add the tables and a contract test that diffs `migrations/*.sql` against the list |
| 23 | Cache purge prefix was wrong, so one-shot sessions were never cleared | medium | Config drift | `prefix: 'session:'` gets the role prefix prepended again by `kvRouter`, so it actually queried `session:session:*` | Use an empty prefix (the role prefix is added by `kvRouter`) |
| 24 | Metadata-based search was completely broken with sharding enabled | high | Deployment shape | With `DATABASE_URL_3` set, `metadata` moves to a domain DB and `domainBootstrap` deletes the primary copy — but search still JOINed `metadata` on the primary, so it always matched nothing | Query the domain DB for candidate file ids, then filter the primary with `f.id = ANY(...)` |
| 25 | Primary→backup sync wiped the backup's audit logs and metadata when sharded | high | Deployment shape | Sync reads the (now empty) primary, TRUNCATEs the backup, and inserts zero rows | Skip sharded tables based on `auditDomainUrl` / `metadataDomainUrl` |
| 26 | Direct links stayed live after the file was moved to trash | medium-high | Authorization | Soft delete never touched `direct_links`, so `/f/<hashid>` and `/d/<slug>` still redirected to the real object | Reject trash entries before issuing the target URL |
| 27 | Segment-wise path decoding introduced new separators | medium | Boundary | `decodeURIComponent` per segment: `a%2Fb` decoded to `a/b`, changing the object key's depth and desynchronising name-addressed drivers like OneDrive/Graph | Leave `%2F` / `%2E` / `%5C` encoded |
| 28 | Corrupt TOTP secrets threw a 500 and locked the user out | medium | Silent failure | `'====='` decodes to a zero-length key, and `crypto.subtle.importKey` throws `Zero-length key is not supported` | `base32Decode` returns `null` for empty results |
| 29 | SSRF in node test endpoints and cap captcha verification | high | Authorization | Four outbound requests used addresses taken from the request body or site settings with a bare `fetch`, while `safeFetch` (protocol allowlist, DNS re-check, per-hop redirect validation, IPv4-in-IPv6 unwrapping) was available | Route all four through `safeFetch` |
| 30 | OneDrive chunked upload could silently truncate | medium-high | Silent failure | The stream loop only exits when `readAtMost` returns null; the declared `contentLength` was never compared against bytes actually pushed, so a short stream still committed as a complete file | Verify `offset === contentLength` after the loop |
| 31 | Upyun upload had the same silent truncation | medium | Silent failure | The whole stream is buffered and PUT once with no declared length, so a short stream stored a short object | Verify `buf.length === length` before the PUT |

---

## 3. Deliberately excluded (verified correct)

Recorded so future audits do not repeat the investigation. Each entry was suspected and then **disproved by execution**, not by reading.

| Module | Suspicion | Finding |
|---|---|---|
| `lib/webauthn.ts` CBOR | Array declaring a huge element count causes DoS | Throws on the first missing element, 0 ms — the loop never materialises |
| `lib/webauthn.ts` tags | Unbounded recursion | Throws immediately when a tag has no payload |
| `services/passkey.ts` | Incomplete assertion validation | rpIdHash (two sites), UP flag, userHandle, signCount all present |
| `lib/totp.ts` | Deviates from the Go upstream | Matches RFC 6238 Appendix B vectors exactly (287082 / 081804 / 005924) |
| `lib/sevenzip.ts` `Cursor.num` | 56-bit values lose precision | Only reachable above a 9 PB offset; not a practical concern |
| `lib/kvRouter` `pIdem` | `list` → `get` round-trip double-prefixes | Designed for exactly this; `startsWith` returns the key unchanged |
| `FileRepo.ancestorPaths` | Path breaks when parent and child are in one batch | Parent pointers are recorded on the first round; batch and deep-chain cases are correct |
| `lib/rateLimit.ts` | Inaccurate distributed counter | Atomic SQL, fails closed, with an isolate fallback |
| `lib/cronLease.ts` | Leak causes a permanent lock | Atomic CAS, expiry reclaim, holder check |
| `FileSystemService.eachChild` | `orderBy: 'name'` pagination skips entries | It walks the source directory while writing to the destination; source ordering is unaffected |
| `verify-backup.mjs` | Independent decrypt implementation drifts | Byte-identical (magic / IV / AAD / tag position) |
| `lib/oidcHttp.ts` | OIDC endpoints fetched without guards | Already enforces https, 10 s timeout, 256 KiB cap, no redirects on credentialed requests |
| `storage/s3.ts` `writeChunk` | Chunk length unverified | Sends `content-length`; the transport layer enforces it |
| `storage/r2.ts` `writeChunk` | Same | `mpu.uploadPart` + `complete(parts)` is enforced by the binding |
| `storage/nodeRelay.ts` | Same | Forwards to the slave node; the receiver validates |
| `FileSystemService.deleteVersion` | Four writes, no transaction | `collectStaleEntities` cron reclaims orphaned entities |
| `services/search.ts` Meilisearch | Configurable endpoint permits SSRF | Admin-supplied endpoint; treated as trusted input, same as OIDC |
| `routes/slave.ts` `bodyOf` | Unhandled `JSON.parse` on external input | Zero call sites (dead code) and the middleware already verified the HMAC signature |
| `FileRepo` pagination | Negative page / oversized page size | `Math.max(0, page)` and `Math.min(maxPageSize)` |

---

## 4. Regression guards

Each of the 31 fixes ships with a contract test. Three rules apply throughout:

1. **Establish the premise first.** `sync-shard-skip` asserts that `domainBootstrap` really does `DELETE FROM` before testing the skip — otherwise the fix would be pointless.
2. **Include a counter-proof.** `cache-prefix` matches 10 real keys against the wrong prefix and asserts zero hits, reproducing the bug. `transfer-shared` shows that without the detach all three referencing files move together.
3. **Prefer an external reference.** The TOTP test uses RFC 6238 vectors rather than recomputing the expected value with the same code.

Two cross-module invariants are now enforced structurally:

- `replicate-tables` — scans `migrations/*.sql` and diffs against the sync list, so a newly added table that was not registered fails the build.
- `upload-length` — records which layer guarantees length for each of the five drivers, so the S3/R2 guarantees are not mistaken for redundant code and deleted.
