# CLAUDE.md: contributor guide

How FoodTracker's code is organised, the rules the tests enforce, and the reasoning behind them. It is written for anyone changing the code, including AI coding assistants (which read a file with this name automatically). For what the app does and how to install it, read `README.md`; for why things are built this way, read the decision records in `docs/adr/`, starting with `0009-web-version.md`. Shared vocabulary (Diary, MealEntry, NutrientFact, ...) is in `CONTEXT.md`. The domain and data layer were first ported from earlier native iOS and Android versions of the app, which are not in this repository; comments saying "Ported from the Android app's ..." refer to those.

**Keep this file current**: a change that adds or alters a feature, a rule or a build/test step updates the matching section here.

## Layout

A single TypeScript package (no monorepo):

```
src/domain/       pure logic shared by server and browser: nutrient maths, aggregation, the export format, the label reader's
                  table logic, the barcode decoder and Open Food Facts parsing. No Node or browser APIs (the compiler enforces it).
src/server/       the Hono app (app.ts), auth/, the data-access layer (data/, the ONLY code that touches the database),
                  routes/, validation/, config, the HTTPS listener, admin CLI, backup and restore checks
src/client/       the React app (Vite root, index.html here): pages/, components/, the OCR pipeline (ocr.ts, download.ts),
                  the Open Food Facts client (offLookup.ts), styles.css, public/ (manifest, service worker, icons)
drizzle/          the SQL migrations (hand-written) and their journal; applied at start-up
ocr-models/       the OCR models, vendored and pinned by SHA-256
tests/domain/     domain tests             tests/api/   the real app against a temporary SQLite file
tests/client/     browser-side unit tests  tests/e2e/   Playwright against the real server serving the built client
tests/deploy/     static checks of the Dockerfile, Compose file, scripts, supply chain and models
scripts/          deploy-time checks (audit.sh, trivy.sh), firewall, backup/restore, the systemd installer, dev.mjs, qa/
deploy/           systemd unit templates, the pnpm bootstrap lockfile, an Nginx example
```

## Commands

```bash
pnpm install --frozen-lockfile   # exactly the locked, reviewed versions (never `pnpm update` casually: see the dependency policy)
pnpm dev          # API on 127.0.0.1:3000 (node --watch) + Vite on 127.0.0.1:5173, /api proxied
pnpm typecheck    # four tsc runs: domain, server, client, tests (checking only; nothing is emitted)
pnpm test         # Vitest: domain, API, client and deployment tests
pnpm test:e2e     # builds the client, then Playwright (phone 390x844 and laptop 1280x800) against the real server
pnpm screenshots  # retakes the README screenshots (docs/screenshots) from the real app with made-up demo data (tests/e2e/screenshots.spec.ts)
pnpm build        # the client into dist/client
pnpm start        # node src/server/main.ts (production needs the environment variables below)
pnpm admin user add <name>   # the admin CLI: user add | reset-password | list | remove <name> --yes
```

`tests/deploy/docs.test.ts` fails on a Markdown link, `#anchor` or backticked repository path that does not exist (it runs only in a git checkout: the image build has no documents). Scripts are tested by running them with stand-in `docker`/`git` commands on `PATH`; do that for any new script behaviour. **The image build runs the whole test suite too, as root, with no network, no `.git` and only the files its `COPY` lines name**: a test must not depend on who runs it (every folder there belongs to root), on the network, on git, or on a file the image does not contain. `scripts/qa/` has slower checks that are not part of `pnpm test` (mutation testing of the auth and API code, the advisory and provenance audits, a process-level smoke test); see its README. A change is not done until `pnpm typecheck` and the tests pass.

## Stack

| Layer | Choice |
|---|---|
| Language | TypeScript 7, `strict` plus `noUncheckedIndexedAccess`, `erasableSyntaxOnly`, `verbatimModuleSyntax` |
| Runtime | Node 24: `.nvmrc` names the version the Docker images use (24.22.3, pinned there by digest); `engines` accepts 24.21.0 or later in the 24 line |
| Server | Hono on `@hono/node-server`, serving HTTPS itself (`node:https`). **No build step**: Node runs the `.ts` files directly by stripping the types, so import paths carry `.ts` and only erasable syntax is allowed (no `enum`, `namespace` or constructor parameter properties) |
| Database | SQLite through Drizzle ORM and `better-sqlite3` (synchronous: a transaction callback must not `await`) |
| Passwords | Node's built-in Argon2id (`crypto.argon2`) |
| Client | React 19, Vite 8, React Router; client libraries are devDependencies because Vite bundles them, so the production image installs only the server packages |
| Tests | Vitest and Playwright |
| Package manager | pnpm (the exact version is in `package.json`'s `packageManager`) |

TypeScript is split per layer (`tsconfig.domain.json` has no Node or DOM types, so `src/domain` cannot use either; `tsconfig.server.json`, `tsconfig.client.json`, `tsconfig.test.json`), all extending `tsconfig.base.json`.

## Domain rules (`src/domain/`)

- **Functions over plain data**, not classes: `calories(v)`, `foodNutrients(food, grams)`, `recipeNutrients(recipe, grams)`, and so on, so the same objects cross JSON, the database and React.
- **Instants are epoch milliseconds**; ids are **lowercase UUID strings** compared with `===` (every boundary lowercases them).
- **Never use `localeCompare`, `toLocale*String` or `Intl.*`**: sorting and case-folding go through `strings.ts`, and number formatting through `MacroFormatter` (`toFixed`). Tests run the formatter and date code with every locale API made to throw, and under other time zones.
- **The export date format** is `yyyy-MM-dd'T'HH:mm:ss'Z'` (UTC, no fractional seconds), written and read only by `isoDate.ts`. Never `toISOString()` (it writes `.000Z`).
- **The micro sign**: µ (U+00B5) and the Greek μ (U+03BC) look identical. In code write the escapes `µ` / `μ`; `tests/domain/sourceHygiene.test.ts` fails on a literal one outside comments. Nutrient units are restricted to `NUTRIENT_UNIT_OPTIONS` (g, mg, µg).
- **Recipes**: a portion is a share of the recipe's **cooked weight** (`recipeCookedWeightGrams`), which falls back to the ingredients' weight only for old recipes that have none. The as-made totals never depend on it.

## The export format (`src/domain/transfer/`)

`decodeExport` -> `validateExport` -> import, and `encodeExport` for downloads. Documented in `docs/adr/0007-cross-platform-json-interchange.md`; it is also what the earlier iOS and Android versions wrote, so their files import.

- Strict on what matters: the schema version is read first (a newer file says so), numbers must be finite, strings may not contain NUL, ids must be canonical UUIDs, duplicate ids are reported, every reference must resolve, and a diary entry has exactly one of food/recipe.
- Liberal in: unknown keys are ignored, an explicit `null` means absent, a UTF-8 BOM is stripped, dates may carry an offset or fractional seconds.
- `encodeExport` rebuilds every object field by field, so database bookkeeping can never leak into a downloaded file. Optional keys are omitted when absent, never written as `null`.
- New fields are **optional** keys (as `cookedWeightGrams`, `servings`, `enteredServings`, `barcode`, `note`, `portions` were), so older files still import.

## Data layer (`src/server/data/`, `src/server/schema.ts`)

- **Every user-owned table is keyed `(user_id, id)`, and every relationship is a composite foreign key `(user_id, x_id)`**, so a row can never reference another user's row. `user_id` cascades from `users`.
- **Every method of `categories`, `foods`, `recipes`, `entries` and `transfer` takes `userId` first and filters by it**, including every sub-query that loads related rows. `tests/api/data-isolation.test.ts` attacks each method as a second user and fails if a method has no probe. `users` and `sessions` (account level) are the only exceptions.
- Foods and recipes are soft-deleted (archived), because diary entries keep referring to them. Category delete moves the entries to a built-in category first, and does nothing if there is none.
- Sorting happens in TypeScript (`compareByLowerKey`), not in SQL, so it matches the domain everywhere.
- `data.atomically(fn)` runs a check and the writes that depend on it in one immediate transaction (used by login, password change and the CLI's password reset).
- **Changing the schema**: edit `schema.ts`, hand-write the next numbered file in `drizzle/` (statements separated by a line `--> statement-breakpoint`), and add its entry to `drizzle/meta/_journal.json` (next `idx`, `version` `"6"`, a `when` later than the previous entry, `tag` = file name without `.sql`, `breakpoints` true). Add the new file's SHA-256 to `FROZEN` in `tests/api/migrations-match-schema.test.ts`, which compares the schema with the migrated database and pins every committed migration. **Never edit a committed migration**: databases that already ran it would silently diverge. The production image must contain `drizzle/`.

## Server, auth and API (`src/server/`)

- **Public routes** are only `GET /api/health`, `POST /api/login`, `POST /api/logout` (`PUBLIC_ROUTES`). A gate answers 401 for everything else under `/api`, unknown paths included; `tests/api/auth.test.ts` requests every registered route signed out, so a new route is covered automatically. Register routes on the one `app`, after the gate.
- **Middleware order**: security headers -> Origin check (every non-GET must carry `Origin` equal to `PUBLIC_ORIGIN`) -> body-size limit for the public routes only -> public routes -> sign-in gate -> one-import-at-a-time lock -> body-size limit for everything else (64 KB; 20 MB for the two import paths). The size limit reads chunked bodies, so it must never run before the gate for signed-in routes.
- **Login**: lockout checked before any password work; the attempt counted as a failure before hashing (so parallel guesses cannot all pass the check); exactly one Argon2 verification whether or not the user exists; one generic error message. Failures are counted per username at an address (10 per 15 minutes), per address (20) and per username overall (100). The session is created only if the stored hash is still the one just verified, in one transaction.
- **Sessions**: 32 random bytes in a `__Host-` cookie (`HttpOnly; Secure; SameSite=Strict`), only the SHA-256 stored, 90 days sliding, at most 20 per user. A password change signs every other session out; the CLI reset signs out all.
- **Trusted proxy**: `X-Forwarded-For` is believed only from `TRUSTED_PROXY_IP`.
- **Headers**: a strict Content-Security-Policy (no inline script or style; `'wasm-unsafe-eval'` for the OCR engine; `connect-src` adds exactly `https://world.openfoodfacts.org` for the barcode lookup), `nosniff`, framing denied, HSTS in production, `no-store` on `/api`. `tests/api/auth.test.ts` pins the CSP; add to it only deliberately.
- **Input**: `validation/inputs.ts` builds each typed input field by field (ids, owners and timestamps in a body are ignored); limits are in `LIMITS`. No state-changing GET: `tests/api/routes-isolation.test.ts` checks the GET routes are exactly a read-only allow-list and that calling every one changes nothing; every route also needs an isolation probe there.
- **Environment** (`config.ts`; in production a missing or inconsistent value stops the server): `NODE_ENV=production`, `DATA_DIR`, `TLS_CERT_FILE` + `TLS_KEY_FILE`, `PUBLIC_ORIGIN` (`https://`), `TRUSTED_PROXY_IP` (or `none`), optional `PORT` / `HOST`.
- **Admin CLI** (`cli.ts`): `user add | reset-password | list | remove <name> --yes`; temporary passwords are printed once and stored only as hashes. There is no sign-up route.

## Client (`src/client/`)

- **No inline styles or scripts** (the CSP forbids them): all styling is in `styles.css`. `tests/e2e/helpers.ts` fails any test that triggers a CSP violation.
- **Forms keep what was typed** when a request fails; the error appears in an `ErrorBanner`.
- **Days are the browser's local days**: the client sends `[from, to)` instants; the server has no notion of a day.
- **Typed numbers** go through `numbers.ts`: a point as the decimal separator, anything else is a message, never a silent 0.
- **The service worker** (`public/sw.js`) caches the app shell only; it never touches `/api`, other origins, non-GET requests or `/ocr/`.
- **Look**: the palette's text pairs must pass WCAG AA; `tests/client/contrast.test.ts` reads the colours from the stylesheet. Inputs are 16 px (smaller makes iOS Safari zoom). Macros are shown with `MacroSummary`.
- **E2E** runs against the built client served by the real server (the CSP only applies there), one worker, one test account per slot (`tests/e2e/users.ts`).

## Label scanning (`src/client/ocr.ts`, `src/domain/ocr/`, `ocr-models/`)

- Runs entirely in the browser: PaddleOCR PP-OCRv4 models on onnxruntime-web (WebAssembly), served from `/ocr/<runtime version>-<models id>/` by this server (cached for good by the browser), never from a CDN. `vite-ocr-plugin.ts` copies the engine, the models and the character list there. `src/client/download.ts` fetches them with progress and fails clearly when the download stalls.
- **The table reader pairs nutrient names with amounts by order**, not by row (a curved packet shifts rows), and **refuses rather than guesses**: when the counts differ, too few names are read, or the result contradicts itself. "nil" and "trace" in the amounts column count as 0 g; gram amounts well above the Energy row (the net weight printed above the table) are not part of it. Vitamins and minerals are read only when every row of the table can be paired.
- The fixtures in `tests/fixtures/ocr/` are the recognised text of real packet photos (with `truth.json`); the reader was tuned on them. **Changing the models, the detection sizes or the image resizing changes the results**: re-run the fixtures (and real photos) after any such change. `tests/deploy/ocr-models.test.ts` pins the model files.
- The form is filled only where the scan found a value; every number is shown for review.

## Barcode lookup (`src/domain/lookup/`, `src/client/offLookup.ts`, `components/BarcodeLookup.tsx`)

- A photo is read **first by decoding the stripes** (`stripes.ts`: scan lines at every angle; a 5-module blank margin on both sides, two agreeing scan lines, EAN-8 only after every angle found no EAN-13/UPC-A, and the check digit), then by OCR of the printed digits, or the digits are typed.
- The **browser** asks `https://world.openfoodfacts.org/api/v2/product/<code>` directly (no cookies, no referrer, a 15 s limit, no retries); the server never calls out. Only `_100g` values are read; liquids are recognised from the pack quantity and need what 100 ml weighs; `checkProduct` blocks impossible values and warns on suspicious ones. The barcode saved is the one looked up.
- **Tests use recorded answers only** (`tests/fixtures/off/`; the e2e tests mock the origin). Never call the live service from a test. Barcodes in tests must have valid check digits.

## Notes and typical weights

A food can carry a `note` and `portions` (`{ label, grams }[]`, stored as JSON text with a `json_valid` CHECK). The Diary entry editor shows them as one-tap amounts with a "How many" multiplier. API: undefined keeps what is stored, `null` or `[]` clears.

## Deployment (`Dockerfile`, `docker-compose.yml`, `deploy.sh`, `scripts/`, `deploy/`)

- **Image**: three stages. `build` installs everything (pnpm itself from `deploy/pnpm-bootstrap/` with `npm ci`, hash-checked) and runs `typecheck`, the tests and the client build **with no network** (`RUN --network=none`), so a failing check cannot become an image. `deps` installs the production packages and proves `better-sqlite3` loads. `runtime` is the slim Node image with npm/corepack/yarn removed, user 10001, `/data` 0700, and Debian's current security fixes (`apt-get upgrade` on every build; the Trivy gate scans the result before it starts). Base images are pinned by digest in the Dockerfile and the Compose file (a test makes them agree).
- **The build stage copies files by name.** A new root-level file or folder the build needs must be added to the `COPY` lines; `tests/deploy/deploy-files.test.ts` fails otherwise. Any `apt-get install` must name an exact `package=version`; the runtime stage's one `apt-get upgrade` is the only exception (it only updates packages already in the image).
- **Compose** is the hardening (non-root, read-only, no capabilities, `no-new-privileges`, one volume, certificates read-only, the port on one LAN address, a memory limit, and no name lookups: `deploy/container-resolv.conf` is mounted as the container's `/etc/resolv.conf`); the deploy tests fail if any of it is weakened. **The server must never call out** (no `fetch`, DNS or outbound sockets in `src/server` or `src/domain`; a test enforces it): the barcode lookup is the browser's.
- **`deploy.sh`** reads `.env` without executing it (`env_file_value`, the same Compose-compatible reader as in `scripts/install-units.sh`; a test keeps the two copies identical; it refuses a `.env` others can write), then runs `scripts/audit.sh` (advisories and provenance) **before** building and `scripts/trivy.sh` (pinned Trivy) **after** building and **before** starting; a failure leaves the running version untouched. Images are tagged with the commit; the rollback command is printed.
- **systemd units** in `deploy/` are templates installed by `scripts/install-units.sh`: the firewall service (root, for iptables) runs a root-owned copy at `/usr/local/sbin/foodtracker-firewall`, never a file in the checkout; the backup service runs as the checkout's owner, and the installer refuses a checkout owned by root. `scripts/firewall.sh` keeps its rules in its own `FOODTRACKER` chain jumped to from `DOCKER-USER`: inbound only from the gateway to the app port, nothing new outbound from the container.
- **Restore** (`scripts/restore.sh`) runs `src/server/restoreCheck.ts` first: integrity, a migration history matching this app's (times and file hashes), and a schema identical to what those migrations create.

## Dependency policy

Supply-chain attacks are treated as one of the project's main risks (`docs/adr/0009-web-version.md`, "npm supply-chain posture").

- Every dependency is justified in the table below; prefer Node built-ins and dependency-free packages.
- `pnpm-workspace.yaml`: install scripts are denied unless named in `allowBuilds` (an unlisted one fails the install); a new release must be at least **7 days old** (`minimumReleaseAge`); transitive dependencies may not come from git or tarball URLs; `trustPolicy: no-downgrade`; exact versions (`savePrefix: ''`).
- Install with `pnpm install --frozen-lockfile`. An update is a deliberate change: read what changed, update only the packages concerned, then run `pnpm audit:deps` (`scripts/qa/audit.mjs`: npm and OSV advisories) and `pnpm audit:provenance` (`scripts/qa/provenance.mjs`: registry hashes, npm signatures, publisher and build attestation against `scripts/qa/provenance-baseline.json`; `--update` only after reading what it reports), and the whole test suite.
- Accepted advisories go in `ACCEPTED` in `scripts/qa/audit.mjs` with a reason (none at present).

| Dependency | Kind | Why |
|---|---|---|
| `hono` | prod | Web framework; no dependencies of its own |
| `@hono/node-server` | prod | Runs Hono on Node's HTTPS server |
| `drizzle-orm` | prod | Typed SQL over SQLite |
| `better-sqlite3` (+ `node-addon-api`) | prod | SQLite driver; prebuilt binary in the package, no install script |
| `typescript` | dev | Type checking only |
| `vite`, `@vitejs/plugin-react` | dev | Client dev server and bundler |
| `vitest`, `@playwright/test` | dev | Tests |
| `react`, `react-dom`, `react-router` | dev | Client libraries, bundled into static files |
| `onnxruntime-web` | dev | Runs the OCR models in the browser (WebAssembly); served from this server, never a CDN. Its `protobufjs` dependency's install script is denied |
| `@types/*` | dev | Type declarations |

Exact versions are in `package.json`; `pnpm-lock.yaml` records every transitive package with its hash.
