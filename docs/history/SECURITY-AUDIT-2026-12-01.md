# FoodTracker Web Security Audit

**Audit date:** 2026-12-01 · **Reviewed commit:** `bfdb4d9c97ba` (`main`)

The highest-priority finding is that the supplied systemd units run scripts as root from an operator-selected checkout. A user who can write to that checkout can gain host-root execution if the units are installed there. The application findings cover password rotation, request resource limits, and the trust placed in restored database files.

The review covered the client and API, authentication and data ownership, JSON import and export, static file serving, backup and restore, deployment scripts and configuration, dependency advisories, and secrets in the checkout and available Git history. Findings describe the reviewed commit. Deployment-dependent findings identify the conditions needed for exposure.

## Findings

### 1. High — Root services execute code from the checkout

The installer permits an arbitrary checkout location and substitutes it into `WorkingDirectory` and `ExecStart`. The backup and firewall units run as root under the system manager. The firewall unit also runs its checkout script on stop. The audited checkout and its scripts were owner- and group-writable. If an account with checkout write access lacks equivalent host privileges, a scheduled backup or firewall service action can cross that boundary. The backup service also uses the checkout’s Compose configuration when invoking Docker. [Installer](../../scripts/install-units.sh#L39) · [Backup unit](../../deploy/foodtracker-backup.service#L12) · [Backup script](../../scripts/backup.sh#L12) · [Firewall unit](../../deploy/foodtracker-firewall.service#L14) · [systemd service identity defaults](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#User=)

Install the privileged scripts and their Compose configuration into a root-owned directory with protected parent directories. Keep the operator’s writable checkout outside that execution path.

### 2. Medium — A login can survive a concurrent password change or reset

Login reads the password hash and awaits verification before creating a session. Password rotation can replace the hash and revoke sessions during that wait. A login verified against the old hash can then create a session after revocation. If the old hash needs upgrading, login also awaits a rehash and can overwrite the newly set password with a fresh hash of the old password. The same stale-credential issue applies when the admin CLI resets a password. [Login](../../src/server/app.ts#L148) · [Password change](../../src/server/app.ts#L224) · [Admin reset](../../src/server/cli.ts#L85) · [Hash update](../../src/server/data/users.ts#L48)

Make session creation and rehash conditional on the credential version verified by login. Update the password and revoke the relevant sessions in one transaction, including through the CLI.

### 3. Medium — Import bodies can be buffered before authentication

The app mounts Hono’s body limiter before the origin check, authentication gate, and import lock. For chunked requests or requests without a declared length, the pinned Hono implementation reads and buffers the body before calling downstream middleware. A directly reachable backend, or a proxy that forwards chunked bodies, can therefore hold multiple unauthenticated request buffers of up to 20 MiB each. The supplied Nginx configuration uses default request buffering, which limits that backend exposure on the intended route. [Middleware order](../../src/server/app.ts#L106) · [Authentication gate](../../src/server/app.ts#L170) · [Import lock](../../src/server/routes/transfer.ts#L11) · [Hono body limiter](https://raw.githubusercontent.com/honojs/hono/v4.13.21/src/middleware/body-limit/index.ts) · [Nginx request buffering](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_request_buffering)

Authenticate and acquire the import slot before reading the body stream. Preserve the byte limit and bound concurrent uploads at the gateway.

### 4. Medium — Failed logins can lock a known account out

Ten failed attempts consume the account’s login budget for the remainder of a 15-minute window. The username limit applies across source addresses and blocks the legitimate user even with the correct password. Any unauthenticated caller who can reach the login endpoint and knows the username can trigger this condition. [Limiter configuration](../../src/server/app.ts#L58) · [Login checks](../../src/server/app.ts#L133)

Combine per-source and per-account/source throttling with an account-wide safeguard that preserves a recovery path for legitimate users.

### 5. Medium — Restore trusts a supplied SQLite schema and account records

The administrative restore script runs `integrity_check` and checks for three expected table names before putting the supplied database into service. A database that passes those checks can still contain altered accounts or unexpected schema objects. Restore clears saved sessions and installs the account records from the file, so a genuine older backup can restore old password hashes and deleted accounts. The lockfile pins `better-sqlite3` `13.0.3`, which reported SQLite `3.53.4` when loaded on the audit machine. SQLite `3.54.0` includes security fixes relevant to untrusted database files, and `better-sqlite3` `13.1.1` moves to SQLite `3.54.1`. This path requires an operator to restore the file. [Restore script](../../scripts/restore.sh#L27) · [Pinned driver](../../package.json#L23) · [SQLite vulnerabilities](https://www.sqlite.org/cves.html) · [SQLite guidance for untrusted files](https://www.sqlite.org/security.html) · [Driver release notes](https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.1.1)

Authenticate backup artifacts, validate restored data against the expected schema, define how credentials and account deletions are handled after a restore, and update the driver.

### 6. Low — The deployment script executes `.env` as Bash

`deploy.sh` sources `.env` before performing deployment checks. The audited file was mode `0664` and ignored by Git. Anyone with write access to it can execute code as the deployment operator the next time the script runs. [Deployment script](../../deploy.sh#L33) · [Git ignore rule](../../.gitignore#L6)

Use Compose’s settings parser and restrict write access to deployment configuration.

### 7. Low — Static file containment is lexical

The static handler rejects traversal syntax and checks the lexical path before opening the file. Its filesystem calls follow symlinks, so a symlink in a modified build could expose files readable by the app outside the static root. This requires influence over the static directory or build output. [Static handler](../../src/server/static.ts#L37)

Reject symlinks in build output and verify that resolved paths remain under the static root.

## Data flows and exposure

- **Full database backups.** The backup script copies SQLite out of the container and can send it to a configured destination via SSH. It contains all users’ diary data, password hashes, and session-token hashes. The script prunes local copies. Remote retention and at-rest protection depend on the destination. [Backup script](../../scripts/backup.sh#L14) · [Database schema](../../src/server/schema.ts#L19)
- **User exports.** The authenticated export sends the requesting user’s data as a JSON attachment. Full exports include diary entries. The client writes a browser download, and the service worker excludes API responses from its cache. [Export route](../../src/server/routes/transfer.ts#L27) · [Export data selection](../../src/server/data/transfer.ts#L44) · [Browser download](../../src/client/components/DataSection.tsx#L59) · [Service worker](../../src/client/public/sw.js#L32)
- **Barcode lookup and OCR.** Open Food Facts receives the requested barcode, the browser’s IP address, and its app origin. The request omits cookies. Nutrition-label OCR processes the image in the browser using same-origin models. [Barcode lookup](../../src/client/offLookup.ts#L23) · [OCR model loading](../../src/client/ocr.ts#L70)
- **Container DNS.** The supplied firewall filters forwarded bridge traffic. Docker’s embedded resolver on a custom bridge can forward through a host-side resolver, depending on the deployed DNS configuration. Treat that as a potential egress path when assessing containment after a container compromise. [Firewall rules](../../scripts/firewall.sh#L75) · [Docker DNS](https://docs.docker.com/engine/network/#dns-services) · [Moby resolver implementation](https://github.com/moby/moby/blob/master/daemon/libnetwork/resolver.go)

## Verification record

| Check | Result |
| --- | --- |
| Secret scanning | Gitleaks `8.30.1` returned zero matches across the working directory, including the ignored `.env`, and all nine reachable commits. Output was redacted. |
| npm and OSV | Both returned zero matches for 161 distinct locked package versions from the application and bootstrap lockfiles. The queries sent package names and versions. |
| Hono upstream review | The app pins `4.13.21`. The upstream `4.13.23` release documents fixes involving arbitrary HTTP methods on TrieRouter, a particular `except()` pattern, and Bun URL handling. The reviewed server uses Node’s HTTPS server, fixed HTTP methods, and directly registered middleware. [Hono release notes](https://github.com/honojs/hono/releases/tag/v4.13.23) |
| Type check and test suite | `pnpm typecheck` passed. `pnpm test` reported 54 files passed, 927 tests passed, and one skipped in an isolated checkout running Node `24.22.3` and pnpm `12.9.1`. The skipped test compares the fixture against a sibling Android checkout when present. A targeted rerun of authentication, route isolation, import limits, static serving, and backups passed all 146 tests. [Fixture comparison test](../../tests/domain/transfer.test.ts#L564) |
| Other checks | Shell syntax checks passed. The three OCR assets matched their recorded SHA-256 checksums. [OCR checksums](../../ocr-models/SHA256SUMS) |

Manual review found no reachable SQL injection, stored XSS, prototype pollution, or cross-account read in the app paths reviewed. Database queries bind request values, the JSON importer reads recognized own properties into typed records, and database ownership is enforced through scoped queries and composite foreign keys. The findings above are based on source review and existing tests. The built container image and live gateway, firewall, and backup destination remain unverified. [JSON import decoder](../../src/domain/transfer/decode.ts#L45) · [Ownership constraints](../../src/server/schema.ts#L190) · [API isolation tests](../../tests/api/routes-isolation.test.ts)

## Resolution (2026-12-02, by the maintainer's session; not re-reviewed by the auditor)

Every finding was checked against the code and confirmed. The maintainer chose to fix findings 1-7; the container-DNS note was not changed.

| # | Status | What was done | Tests |
|---|---|---|---|
| 1 | Fixed | The firewall unit (root, for iptables) now runs a root-owned copy of `scripts/firewall.sh` installed at `/usr/local/sbin/foodtracker-firewall` by `scripts/install-units.sh`; it runs nothing from the checkout. The backup unit runs as the checkout's owner (who must be in the docker group), never as root; `/var/backups/foodtracker` is given to that user, mode 0700. | `tests/deploy/deploy-files.test.ts` (templates, installer output, the copy) |
| 2 | Fixed | After the slow verification, login creates the session (and writes any re-hash) only if the stored hash is still the one verified, inside one immediate transaction. Password change and the CLI `reset-password` update the hash and remove sessions in one transaction; a change whose current password was replaced meanwhile is refused (409). | `tests/api/auth.test.ts` (a reset during verification, a re-hash racing a change, a change racing a change) |
| 3 | Fixed | Middleware order: headers-only checks (Origin, then the sign-in gate) run before any body limit; only the three public routes have a limit before the gate. The one-import-at-a-time lock is taken in middleware before the 20 MB limit or the route reads the body. | `tests/api/auth.test.ts` (signed-out chunked uploads to the import paths, a data route and an unknown path are refused without being read; a second import is refused while one runs) |
| 4 | Fixed (owner's choice) | Failures are counted per username at one address (10 / 15 min), per address (20) and per username across all addresses (100). A successful login resets only its own username-and-address counter and takes back only its own charge on the other two. | `tests/api/auth.test.ts` (lockouts) |
| 5 | Fixed (driver, schema); by design (accounts) | `better-sqlite3` 13.0.3 -> 13.2.0 (bundles SQLite 3.54.1; the newest version at least 7 days old; same publisher; audit and provenance clean). `scripts/restore.sh` now runs `src/server/restoreCheck.ts`: integrity, foreign keys, the migration history (each migration's time AND file SHA-256 must be this app's), and a schema identical to what those migrations create (no extra or changed table, index, trigger or view). Restoring old accounts and password hashes is what a restore means; the script now says so when it finishes. Backup signing was not added (backups are written and read only by the operator). | `tests/api/restore-check.test.ts` |
| 6 | Fixed | `deploy.sh` reads `TLS_CERT_DIR` from `.env` with `sed` and never sources it, and refuses a `.env` that group or others can write (`chmod 600 .env`). | `tests/deploy/deploy-files.test.ts` |
| 7 | Fixed | The static handler serves a file only if its real path (symlinks followed) is inside the client folder. | `tests/api/static.test.ts` (links out of the folder are 404, a link inside it is served) |
| DNS | Not changed | Owner's choice for now. `dns: 127.0.0.1` in the Compose file would stop outside names resolving from the container; it would need checking on the Pi. | - |

Each fix was mutation-checked: removing it makes at least one of the listed tests fail (10 of 10). Full suite after the changes: typecheck clean, 941 unit tests passed (1 skipped: the Android-fixture comparison), 92 browser tests passed.
