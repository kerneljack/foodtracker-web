# Security scan record, 2026-10-22

Run before deploying label scanning (v3). Tools were downloaded into a scratch folder (not the repository), each version at least
7 days old except where stated, and verified before use.

| Tool | Version | How it was verified | What it scanned | Result |
|---|---|---|---|---|
| `scripts/qa/audit.mjs` (`pnpm audit:deps`) | repo | n/a | every package in `pnpm-lock.yaml` (220 versions), against npm's advisory service AND OSV.dev | nothing new; only the accepted esbuild dev-server advisory |
| gitleaks | 8.30.1 (215 days old) | release tarball SHA-256: GitHub API == project checksums file == computed | full git history (FoodTracker 73 commits, starter 12) and the working files | no secrets |
| Trivy | 0.75.0 (20 days old; the newest, 0.76.1, was 0 days old and was not used) | same three-way hash check | `pnpm-lock.yaml` including dev dependencies, `Dockerfile`, secrets | esbuild (accepted); `DS-0026 no HEALTHCHECK` in the Dockerfile (the health check is defined in `docker-compose.yml`, which Trivy does not read) |
| Semgrep | 1.180.0 (14 days old) in a venv; pip bootstrapped from its own wheel; all 66 wheels hash-checked against PyPI and checked in OSV | `--require-hashes` install | 114 files with p/default, p/security-audit, p/owasp-top-ten, p/typescript, p/react, p/nodejs, p/dockerfile; telemetry off | `request-host-used` (Nginx example), `unsafe-formatstring` (`app.ts` log line): both fixed |
| live attack scripts (author) | scratch | n/a | the running server | all pass, including 22 new probes on `/ocr/` (traversal in 10 encodings, types, caching, 200 abandoned downloads) |

Not covered by these tools: logic flaws in authorisation and parsing (an independent review covered those),
the real Docker image (scan it on the Pi with the Trivy command in `DEPLOYMENT-CHECKLIST.md`), Nginx, the firewall, the Pi's operating
system.

## Round 3 (independent Opus review, 2026-10-22; fixes 2026-10-25)

Latest databases (npm advisories, OSV, GitHub Advisory DB, Trivy 0.76.0 with a DB from 2026-10-22, Semgrep 1.181.0): no dependency advisory
affects a locked version. Findings and what was done:

- **F1 (medium, reproduced): unauthenticated memory exhaustion by stalled readers of files of 512 KB or less** (3000 connections that never
  read a 331 KB bundle took the server from 266 MB to 1.15 GB). Fixed: `static.ts` streams every file; `server.ts` sets `maxConnections` 256,
  `requestTimeout` 60 s, `headersTimeout` 30 s, 120 s socket idle timeout. Tests fail on the old code and pass on the new. NOT re-measured with
  the reviewer's 3000-connection script against the real server, and not measured through Nginx. Still advisable: `scripts/firewall.sh`, and
  `limit_conn` plus a lower `proxy_max_temp_file_size` in Nginx.
- **F2 (deployment): Node 24.21.0 missed the 2026-10-21 release (24.22.1) and its image tag is no longer rebuilt.** Dockerfile, compose and
  `.env.example` now name `24.22.1-bookworm(-slim)`; the `--pull` comment in `deploy.sh` corrected. No digest pinned yet (resolve on the Pi).
  No reachable exploit was found in 24.21.0 for this app (no outgoing TLS, no decompression, no fetch).
- **F3 (info):** `/ocr/<...>` paths no longer fall back to the app shell (they were served as immutable-cached HTML). Fixed with a test.
- **F4 (info, dev server only):** `/ocr/<id>/constructor` etc. caused a 500; the plugin now uses `Object.hasOwn`. Fixed with a test.

Not done: gitleaks was not re-run; the real image was not built or scanned (no Docker here); Nginx untested.

## Round 4 (independent supply-chain review by Opus, 2026-10-25; fixes the same day)

Findings of the review (no malicious code, hijacked releases or lookalikes found; all 220 locked hashes and registry signatures verified, 94
versions with sigstore provenance verified, models traced to RapidOCR's PyPI wheel and Hugging Face) and what was done about its weak points:

- **Build stage ran every dev tool with network access** -> `RUN --network=none` for typecheck, tests and build (see CLAUDE.md for what is unverified).
- **pnpm installed with an unchecked `npm install -g`** -> `npm ci` from `deploy/pnpm-bootstrap/package-lock.json` (hash-checked, rehearsed in a scratch folder).
- **Base images pinned by tag only** -> pinned by digest (Docker Hub index digests of 2026-10-25).
- **Checklist used `aquasec/trivy:latest`** (reported compromised in March 2026) -> pinned to 0.76.0 and its digest.
- **126 of 220 locked versions have no build attestation** -> cannot be fixed from here; added `scripts/qa/provenance.mjs` and a reviewed baseline
  (`pnpm audit:provenance`), which fails on a hash or signature mismatch, lost provenance, a changed attested repository, a new publisher
  account, or an unreviewed package. Live control: a lockfile with one altered hash is reported.
- Not done: Debian 13, Gradle checksums for the Android build, replacing drizzle-kit (the maintainer's choices).

## drizzle-kit removed (2026-10-25, at the maintainer's request)

`drizzle-kit` (a generator of SQL migrations; dev only) pulled in 59 packages, including deprecated `@esbuild-kit/*` and esbuild 0.18.20 (the one
accepted advisory). Removed with `pnpm remove drizzle-kit` (the lockfile diff only deletes entries, plus `optional: true` on two that stayed).
Now 161 locked versions, `audit:deps` says "No new advisories" with nothing accepted, and `audit:provenance` is clean. Migrations are
hand-written SQL plus a journal entry; `tests/api/migrations-match-schema.test.ts` replaces the old drift test (schema.ts vs the migrated
database, journal vs files, committed migrations pinned by hash, a new migration applied to an existing database). The existing database on
the Pi is unaffected: the same migrator reads the same `drizzle/` folder.
