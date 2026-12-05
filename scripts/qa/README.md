# QA scripts

Checks beyond what `pnpm test` shows. They are **not** part of `pnpm test` (they are slow, start real processes or use the
network), but re-run them after touching the code they cover, and always before a security review.

All of them need **Node 24** on `PATH` and `pnpm install --frozen-lockfile` already done; the mutation scripts also need `python3`.
The file names keep the numbers of the build stages they were written for: "step 5" is sign-in and sessions, "step 6" is the
data API.

## `audit.mjs` - known vulnerabilities in the npm packages

`pnpm audit:deps` (or `node scripts/qa/audit.mjs`) checks every package version in `pnpm-lock.yaml`, direct and transitive,
against npm's public advisory database **and** OSV.dev. Needs outbound HTTPS to `registry.npmjs.org` and `api.osv.dev`;
installs nothing; sends only package names and versions. If OSV cannot be reached it says so and still reports npm's answer.
Exit 0 = nothing new, 1 = an advisory that is not in the script's `ACCEPTED` list (each entry has a written reason),
2 = it could not run. It covers npm packages only, not Node, the base images or the OS: `scripts/trivy.sh` scans the built
image for those. `scripts/audit.sh` runs this script and `provenance.mjs` in a throwaway container of the pinned Node image.

## `provenance.mjs` - where each package came from

`pnpm audit:provenance` (or `node scripts/qa/provenance.mjs`) checks, for every locked package, that the registry's hash is the
lockfile's hash and that npm's signature on it is valid, and compares each package with `provenance-baseline.json` (who
published it, whether it has a signed build attestation and from which repository). It asks the registry for metadata only.
It must end with `Nothing to review`. After a deliberate dependency update it lists what changed: read each change (a new
package, a new publisher account, lost provenance are the ones that matter), then run it with `--update` and commit the
baseline. Never `--update` just to make it quiet. A package with no attestation is trusted only as far as its publisher account
is; the check cannot make that stronger, it can only notice a change. `tests/deploy/provenance.test.ts` fails, offline, when
the lockfile and the baseline disagree.

## `mutate_step5.py` - mutation testing of the sign-in and session code

**Why:** a passing test only counts if it can fail. This script deliberately breaks the sign-in, session and request-handling
code in 96 specific ways (a cookie flag removed, the CSRF check skipped, a lockout counter reset, a user filter dropped, ...),
runs the tests after each, and reports whether any test noticed.

```bash
python3 scripts/qa/mutate_step5.py                 # all 96 (~10 minutes)
python3 scripts/qa/mutate_step5.py cookie csrf     # only mutations whose name contains one of these words
```

**Expected result (last run 2026-12-03):** `{'caught': 96, 'survived': 0, 'missing': 0}`. Output lines say `caught` /
`SURVIVED`, with the number of failing tests.

- `SURVIVED` -> a test is missing, or the mutant is equivalent (changes no behaviour). Decide which, and add a test if it is
  real.
- `missing` (`TARGET NOT FOUND`) -> the code the mutation targets has changed: update that mutation's `old` text to the new
  code, never just delete it.
- **Adding a mutation:** append `(name, file, old_text, new_text)` to the list `M`. `old_text` must occur in the file.
- **Safety:** it edits `src/server/` in place and restores it after every mutation. It refuses to start if `src/server/` has
  uncommitted changes. If a run is interrupted, `git checkout -- src/server` restores everything. Do not edit `src/server/`
  while it runs.

The domain, export-format and data-layer code were mutation-checked by hand when they were written (not saved as a script).
A pattern worth repeating for the data layer: remove a `user_id` filter from one query and confirm
`tests/api/data-isolation.test.ts` or the colliding-ids tests fail.

## `mutate_step6.py` - mutation testing of the data API

Same mechanics as `mutate_step5.py`: 94 breakages of the user filters in the data layer, the routes, the validators, the import
limits and the error mapping, run against the API test files. **Expected (last run 2026-12-03):** `caught 91, survived 3`. The 3
are equivalent mutants (a finite-number check that the range check repeats, an integer check that `Number.isSafeInteger`
repeats, and a scope check that `EXPORT_SCOPES.includes` repeats).

## `smoke_step5.sh` - the real server and CLI as processes

**Why:** the unit tests use an in-memory app with a fake socket. This starts the real `main.ts` and `cli.ts` and talks to them
over HTTP with `curl`.

```bash
bash scripts/qa/smoke_step5.sh
```

It checks, in order: production refuses to start without TLS / `PUBLIC_ORIGIN`; the CLI (usage, add, duplicate, list); the dev
server starts; signed-out requests get 401; a wrong password gets 401, a missing or foreign `Origin` gets 403; login sets the
cookie; `/api/me` works with it; logout ends the session server-side; SIGTERM shuts down cleanly; the temporary password appears
nowhere in the database files; the data directory is `700` and the database `600`. Everything happens in a temporary directory
that is deleted at the end. Read the printed output: it is a narrative, not a pass/fail summary.

It does **not** cover HTTPS (see `tests/api/tls.test.ts`, which uses `openssl`), Nginx, Docker, or a real browser; those are
covered by the end-to-end and deployment tests.
