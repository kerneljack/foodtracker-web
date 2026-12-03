# QA scripts

Scripts used to check the work beyond what `pnpm test` shows. They are **not** part of `pnpm test` (they are slow
or start real processes), but re-run them after touching the code they cover, and always before a security review.

Both need **Node 24** on `PATH`
and `pnpm install --frozen-lockfile` already done. Each will ask for approval the first time (`python3` / `bash` are
not on the default allow-list).

## `audit.mjs` - known vulnerabilities in the npm packages

`pnpm audit:deps` (or `node scripts/qa/audit.mjs`) checks every package in `pnpm-lock.yaml`, direct and transitive, against npm's
public advisory database. Needs Node 24 and outbound HTTPS to registry.npmjs.org; installs nothing; sends only package names and
versions. Exit 0 = nothing new, 1 = an advisory that is not in the script's `ACCEPTED` list (each entry has a written reason),
2 = it could not run. Covers npm packages only, not Node, the base images or the OS (scan the built image for those).

## `mutate_step5.py` - mutation testing of the authentication code

**Why:** a passing test only counts if it can fail. This script deliberately breaks the Step 5 code in 89 specific
ways (a cookie flag removed, the CSRF check skipped, a lockout counter reset, a user filter dropped, ...), runs the
tests after each, and reports whether any test noticed.

```bash
python3 scripts/qa/mutate_step5.py                 # all 89 (~10 minutes)
python3 scripts/qa/mutate_step5.py cookie csrf     # only mutations whose name contains one of these words
```

**Expected result at the Step 5 commit:** `{'caught': 89, 'survived': 0, 'missing': 0}`. Output lines say
`caught` / `SURVIVED`, with the number of failing tests.

- `SURVIVED` -> a test is missing, or the mutant is equivalent (changes no behaviour). Decide which, and add a test
  if it is real. Three survivors in the first run (token-shape check, orphan-session check, Argon2 parallelism bound)
  each turned out to be a genuine gap and now have tests.
- `missing` -> the code the mutation targets has changed; update the `old` string in the `M` list to match.
- **Adding a mutation:** append `(name, file, old_text, new_text)` to the list `M`. `old_text` must occur in the file.
- **Safety:** it edits `src/server/` in place and restores it after every mutation. It refuses to start if
  `src/server/` has uncommitted changes. If a run is interrupted, `git checkout -- src/server` restores everything.
  Do not edit `src/server/` while it runs.

Mutations for Steps 2-4 were run ad hoc and were **not** saved as a script.
(Step 2: 10 breakages of the domain maths, wire date and formatter; Step 3: 13 of the transfer code; Step 4: 29 of
the data layer's user filters). Write a similar script for Step 6 onward - the data layer in particular has
a pattern worth repeating: remove a `user_id` filter from one query and confirm `tests/api/data-isolation.test.ts` or
the colliding-ids tests fail.

## `mutate_step6.py` - mutation testing of the Step 6 API code

Same mechanics as `mutate_step5.py` (77 breakages of the user filters in the new data-layer code, the routes, the
validators, the import limits and the error mapping; runs the Step 6 test files). Expected: `caught 74, survived 3`
- the 3 are equivalent mutants (a finite-number check that the range check repeats, an integer check that
`Number.isSafeInteger` repeats, and a scope check that `EXPORT_SCOPES.includes` repeats).

## `smoke_step5.sh` - the real server and CLI as processes

**Why:** the unit tests use an in-memory app with a fake socket. This starts the real `main.ts` and `cli.ts` and talks
to them over HTTP with `curl`.

```bash
bash scripts/qa/smoke_step5.sh
```

It checks, in order: production refuses to start without TLS / `PUBLIC_ORIGIN`; the CLI (usage, add, duplicate, list);
the dev server starts; signed-out requests get 401; a wrong password gets 401, a missing or foreign `Origin` gets 403;
login sets the cookie; `/api/me` works with it; logout kills the session server-side; SIGTERM shuts down cleanly; the
temporary password appears nowhere in the database files; the data directory is `700` and the database `600`.
Everything happens in a temporary directory that is deleted at the end. Read the printed output - it is a narrative,
not a pass/fail summary.

It does **not** cover HTTPS (see `tests/api/tls.test.ts`, which uses `openssl`), Nginx, Docker, or a real browser;
those are covered by the end-to-end and deployment tests.
