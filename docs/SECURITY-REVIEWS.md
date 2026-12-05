# Security reviews

Before the first public release, the code had several independent reviews by a separate, stronger AI model, each looking for real, reproducible problems. Every finding was reproduced before it was fixed, and each fix came with a test that fails on the old code. This page summarises them. None of this is a professional penetration test: the app is meant for a private network behind a reverse proxy.

## Sign-in and sessions (October 2026)

Reviewed: the database schema, the data layer, the HTTP app, sign-in, sessions, configuration and the admin CLI.

- **Fixed:** parallel login attempts could get past the lockout (failures were counted only after the slow password check); IPv6 addresses were not compared in canonical form, so a gateway address could fail to match; there was no limit on sessions per user.
- **Rules adopted:** no request method that is safe to repeat (GET) may change data; every API input is validated before it reaches the data layer.
- **Accepted:** sessions slide for 90 days with no absolute lifetime ("Sign out other devices" ends a stolen session); temporary passwords are printed once to the operator's terminal.

## The data API and user isolation (October 2026)

Reviewed: every API route, input validation, import/export and isolation between accounts.

- **Fixed:** copying a day onto itself could multiply entries without bound; a copy is now limited to 200 source entries.
- **Measured:** a maximum-size import (19 MB) takes about 4 seconds on a Raspberry Pi and peaks at about 420 MB of memory, which sets the container's memory limit.
- **Found sound:** isolation between accounts on every route and every data-layer method.

## Tools and dependencies (October 2026)

- Scans: the npm and OSV advisory databases over every locked package, a secret scanner over the full history, a container scanner, and a static-analysis tool with security rule sets.
- **Fixed:** a denial-of-service through many slow readers of the app's static files (every file is now streamed, with connection and time limits); the Node runtime was moved to that month's security release; two small issues in serving the label reader's files.
- **Supply chain:** no malicious code, hijacked releases or look-alike packages found; every locked package's hash and registry signature verified. Changes made: the build's test and bundling step runs with no network; pnpm is installed from a hash-checked lockfile; base images are pinned by digest; the container scanner is pinned by version and digest; a provenance check against a reviewed baseline was added (`scripts/qa/provenance.mjs`); an unused tool with an old advisory chain (drizzle-kit) was removed.

## Barcode lookup, notes and the Debian 13 images (November 2026)

Reviewed: everything added since October, the move to Debian 13, and the test and audit results.

- **Fixed:** the barcode stripe decoder could return a different number that still passed its check digit (it now needs a blank margin on both sides, two agreeing scan lines, and tries 8-digit codes only after every angle found no 13-digit one); liquids were not recognised from Open Food Facts data; some impossible values were not blocked; hexadecimal strings were read as numbers; the stored barcode could come from the answer instead of the request; imports did not normalise 12-digit barcodes or refuse blank typical-weight names.
- **Remaining:** glare over a leading digit can still very occasionally produce a valid but wrong barcode; the confirmation card (product name and brand) is the last guard.

## Independent audit by another provider (December 2026)

Reviewed: the client and API, authentication and data ownership, import/export, static files, backup and restore, deployment scripts, dependencies and secrets.

| Finding | Resolution |
|---|---|
| Root services ran scripts from a user-writable checkout | The firewall service runs a root-owned copy of its script; the backup runs as the checkout's owner |
| A login being verified could survive a concurrent password change | The session (and any password re-hash) is written only if the stored hash is unchanged, in one transaction; password changes and resets are transactions too |
| Upload bodies could be read before sign-in was checked | Header-only checks and the sign-in gate run before any body is read; the one-import-at-a-time lock is taken first |
| Anyone could lock a known account for 15 minutes | Failures are counted per username and address, per address, and per account with a much higher limit |
| Restore trusted the database file | The SQLite driver was updated; restore checks integrity, the migration history and an exact schema |
| `deploy.sh` executed `.env` | It reads the values instead, and refuses a `.env` other users can change |
| A symlink in the build output could escape the static folder | Files are served only if their real path is inside it |

Also raised: the container could make DNS lookups through Docker's built-in resolver, which passes them to the host's DNS servers outside the firewall's view (a way to leak small amounts of data, after a break-in). Closed afterwards: the container's `/etc/resolv.conf` now points at its own loopback (`deploy/container-resolv.conf`), so names do not resolve there at all; the server never needs them, and a test fails if server code starts making outbound requests.

## How these checks are kept

- `pnpm test` includes the isolation, authentication, migration, deployment-file and supply-chain tests.
- `scripts/qa/` holds the mutation tests (deliberate breakages that the tests must catch) and the advisory and provenance audits; `deploy.sh` runs the audits and a container scan on every deploy.
