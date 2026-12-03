# Independent security and QA review, 2026-11-10

Scope: everything since `41e4439` up to HEAD `d28ff54` (barcode lookup, the stripe decoder, food barcode/note/typical weights, import/export/merge changes, client editors, Debian 13 base images, `scripts/audit.sh`). No source, test or package file was changed; the only file written in the repository is this one. Scratch scripts used for the reproductions are listed at the end (outside the repository).

## Verdict

**Security: OK to deploy.** No injection, XSS, prototype pollution, SSRF, validation bypass or user-isolation problem was found in the new code; the CSP has exactly the one documented new host; no package was added; all suites and both supply-chain audits pass; the two pinned base-image digests match Docker Hub. **Correctness: not yet "never wrong".** The stripe decoder's central promise ("a damaged or mis-read line gives nothing, never a wrong number") is false: it returns a different, check-valid EAN-8 from clean tilted EAN-13/UPC-A photos (about 1 in 100 leading-zero codes at 20-30 degrees), from glare over one digit, and from every 2000x1500 picture of random pixel noise (finding 1). And per-100 ml products are never detected on real Open Food Facts answers, so a drink's or oil's per-100 ml values are taken as per 100 g (finding 2). Both are mitigated, not prevented, by the confirmation card (product name and barcode shown, nothing saved without "Use these values"). Recommendation: deploy if wanted, but fix findings 1 and 2 before telling anyone the barcode feature cannot give a wrong number.

## Results of the runs

| Check | Command | Result |
|---|---|---|
| Typecheck | `pnpm typecheck` (Node 24.21.0) | clean, exit 0 |
| Unit/API tests | `pnpm test` (Vitest 5.0.3) | **52 files, 902 tests passed**, 0 failed, 27 s |
| Deploy tests | `pnpm vitest run tests/deploy` | **6 files, 67 tests passed** |
| E2E | `pnpm test:e2e` (builds first, headless Chromium, phone + laptop) | **92 passed, 8 skipped, 0 failed**, 3.0 min. The 8 skips are by design: `barcode-lookup.spec.ts` (5) and `label-scan.spec.ts` (3) run on the phone project only (`test.skip` for laptop) |
| npm advisories | `node scripts/qa/audit.mjs` | network reached; 161 locked versions checked against npm and OSV: **"No new advisories."**, exit 0 |
| Provenance | `node scripts/qa/provenance.mjs` (no `--update`) | network reached; 161 versions: hashes and registry signatures verified, 91 with build attestation, 70 without; **"Nothing to review: every package matches the baseline."**, exit 0 |
| Dependencies changed since 41e4439 | `git diff 41e4439..HEAD -- package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc` | **empty: no package added, removed or updated** |
| Migration 0002+0003 on a real older database | database built by the code of `41e4439` (migrations 0000+0001; two users holding the same ids from the golden iOS export + a food with gramsPerCup and a nutrient), copied, opened with HEAD's `openDatabase` | applied (4 journal rows), `integrity_check` ok, `foreign_key_check` empty, all 5 food rows and every entry kept, new columns NULL; second open idempotent; CHECKs refuse `'12345'`, `'123456789012a'`, a trailing space, `'not json'`, `'[{'` |
| Base-image digests | WebFetch `hub.docker.com/v2/repositories/library/node/tags/<tag>` | **both match** (see C) |

## Findings, most severe first

### 1. HIGH (correctness): the stripe decoder returns wrong barcodes whose check digit passes

`src/domain/lookup/stripes.ts:55-110` (`decodeAt`, `decodeRuns`): at every run offset it tries EAN-13 and then **EAN-8**, and nothing requires a quiet zone (light margin) around the guards. An EAN-8 needs only 43 runs and passes its check digit 1 time in 10, so any 43-run window inside a longer barcode, or inside noise, that looks like guards + digits can be returned.

Reproductions (scripts in the scratchpad; all use HEAD's `findBarcodeInGray`):
- **Clean, undamaged, tilted barcodes** (`repro-tilt.ts`: white 230 / black 30, no noise, no blur): printed `0597512512713`, 3 px per module, bars 120 px, tilted 25 degrees, 391x301 -> reads **`75125127`**; `0912822706520` same picture settings -> **`91285270`**; `0612925070718`, 2 px module, 60 px bars, 20 degrees -> **`29250707`** (the same code at 0 degrees reads correctly). A scan line at a smaller angle than the barcode's tilt enters and leaves the bars through their top and bottom edges, so it sees part of the barcode with white on both sides. Rate: 2 wrong of 200 random leading-zero codes at 20, 25 and 30 degrees; 0 of 200 at 15.
- **Glare over one digit** (that digit's 7 modules painted as paper over the full bar height): 6 of 400 leading-zero codes and 3 of 400 other EAN-13 return a wrong 8-digit code, e.g. `0704566540061 -> 45665400`, `6938656719288 -> 56159288`.
- **Random pixel noise**: 2000x1500 pictures of uniform random pixels (mulberry32 seeds 1..10) -> **10 of 10** return a "barcode" (seed 1 -> `39653895`); 800x600 -> 11 of 30. Text-like pictures (60) and pictures of random vertical stripes (200) gave none. Pure pixel noise is not a camera photo, but it shows how weak the EAN-8 acceptance is: thousands of lines x 59 angles x every offset is many lottery tickets with 1-in-10 odds.
- Run-level fuzz (`stripes-fuzz.ts`): with one or two runs damaged in a perfect EAN-13, 939 of 300,000 decodes were a different EAN-13 with two wrong digits (e.g. `4262674169841 -> 4269674169840`); this is the inherent 1-in-10 pass rate of the GS1 check for two-digit errors. With 30% random jitter on every run, 1 wrong in 300,000.

Consequence: Open Food Facts is asked for the wrong number; usually "not found", sometimes an unrelated product whose card the person must recognise as wrong; the wrong barcode is saved with the food if they continue.

Suggested fix (checked in a scratch copy, not in the repo): require a quiet zone of at least 5 modules (`widths[s-1]` and `widths[s+need]` >= 5 x the guard module, and a run must exist on each side). With that one change: tilt cases 0 wrong of 200 at 20 and 25 degrees, the three repros above read correctly, noise 0 of 10 and 0 of 30, speck fuzz 0 wrong of 300, the real Cadbury run lengths in `tests/domain/stripes.test.ts` still decode. **Residual:** glare over a leading digit still gave 4 wrong of 400 leading-zero codes, because glare itself looks like a quiet zone. So also: finish all angles looking for EAN-13/UPC-A before accepting any EAN-8; require two scan lines (different offsets or angles) to agree; and make the card show the number large with "compare with the digits under the stripes". Run the whole suite after any change; then correct the claims in the file header, ADR 0010, README and `CLAUDE.md`.

### 2. MEDIUM (number correctness): per-100 ml products are never recognised on real Open Food Facts answers

`src/domain/lookup/product.ts:186,193`: `per` is `'100ml'` only when `nutrition_data_per` contains "ml". Open Food Facts' published schema (`docs/api/ref/schemas/product_nutrition.yaml`, read with WebFetch) allows only `serving` and `100g`, and says `<nutrient>_100g` is "for 100g (or 100ml for liquids)". A read-only WebFetch of `api/v2/product/5449000000996` (Coca-Cola Original, quantity "330 ml") returned `nutrition_data_per: 100g` with `carbohydrates_100g: 10.6` (the per-100 ml label value). So the "What does 100 ml weigh?" question and `perHundredGrams` never run on real data, and per-100 ml values are stored as per 100 g: about 4% off for cola, about 8% for oil (fat 92 g per 100 ml is about 100 g per 100 g), about 15% for soy sauce. The fixture `tests/fixtures/off/kikkoman-soy-sauce-per-100ml.json` contains `"nutrition_data_per": "100ml"`, which does not match the documented API, so the tests pass on a case that does not occur.
Suggested fix: decide "liquid" from `quantity` / `product_quantity_unit` / `serving_quantity_unit` (ml, cl, l, fl oz) and add those to `FIELDS`; when liquid, ask for the weight of 100 ml as now. Replace the fixture with a real recorded answer of a liquid.

### 3. LOW (number correctness): impossible values that `checkProduct` does not block

`src/domain/lookup/checks.ts:251-275`. Reproduced with `parseOffProduct` + `checkProduct` (`off/probe.ts`): sugars 300 g with carbohydrate missing -> 0 blockers, 0 warnings (and "Use these values" puts 300 into Sugars); saturated fat 500 g with fat missing -> 0 blockers; salt 250 g per 100 g -> warning only; energy 1e9 kcal -> warning only; calcium 99 g (99000 mg) -> nothing. Suggested fix: block any single value above 100 g per 100 g (sugars, saturates, fibre, salt; and the vitamin/mineral extras converted back to grams), and energy above about 900 kcal per 100 g.

### 4. LOW: `amount()` accepts hexadecimal and binary strings

`src/domain/lookup/product.ts:154`: `Number("0x10")` is 16, so `"proteins_100g": "0x10"` reads as 16 g (reproduced). Community data could equally write 16, so the impact is small, but a decimal-only pattern (`/^\d+(\.\d+)?$/`) is the stricter reading.

### 5. LOW: the saved barcode is whatever Open Food Facts' answer says, not the number that was looked up

`src/client/offLookup.ts:51` + `product.ts:188` + `FoodsPage.tsx` `applyLookup` (`setBarcode(product.barcode)`). Reproduced with a fake fetch: asking for `5017689065690` with an answer whose `product.code` is `<b>1</b>` gives `product.barcode === "<b>1</b>"`. React escapes it (no XSS), but the card shows it, and Save then fails with 400 "The barcode is not valid" until the person presses Remove; a different valid code would be stored silently and the "you already have this barcode" check would miss next time. Suggested fix: always keep the barcode that was asked for (or refuse an answer whose code differs after normalisation).

### 6. LOW: imports store a 12-digit UPC-A unnormalised; the API stores 13 digits

`src/server/validation/importLimits.ts:75` (only `isValidBarcode`), `data/transfer.ts:180`, `data/merge.ts:113,135`. Reproduced (`mig/api-probe.ts`): POST `/api/foods` with `036000291452` stores `0036000291452`; `/api/import` and `/api/import/merge` with the same value store `036000291452`, so `BarcodeLookup`'s `foods.find(f => f.barcode === normalizeBarcode(raw))` misses it. Suggested fix: `normalizeBarcode` on the way in (decode or import).

### 7. LOW: imports accept blank typical-weight labels and whitespace-only notes that the API refuses

`importLimits.ts:76-81` checks only lengths. Reproduced: an import with `note: "   "` and portions `[{label:"",grams:45},{label:"  ",grams:1}]` is accepted and stored as is; POST `/api/foods` with a blank label is a 400. The Diary then shows a chip " · 45 g". Suggested fix: trim and require a non-empty label; store a blank note as null, as the API does.

### 8. LOW (privacy statement): the browser also sends the app's own address to Open Food Facts

README ("Only the barcode is sent (plus your internet address)") and ADR 0010. A CORS GET always carries `Origin`; `referrerPolicy: 'no-referrer'` does not remove it for GET. Captured in headless Chromium with the app's exact fetch options (the OFF origin intercepted; nothing left the machine): `origin: http://127.0.0.1:<port>`, plus `user-agent` and `sec-ch-ua*`. In production that is `PUBLIC_ORIGIN` (for example a Tailscale host name). Cookies and Referer are correctly absent. Suggested fix: state it in the README/ADR (it cannot be removed while the browser calls OFF directly; a server-side proxy would be needed).

### 9. LOW (performance): the stripe scan can occupy the main thread for seconds

`stripes.ts:165-203`, `ocr.ts` `readStripes` (picture capped at 2000 px, yields between the 59 angles). Measured in Node on this Pi: a 2000x1500 picture of 1-pixel stripes 7.3 s with no result; random noise without a hit (with the quiet-zone change) 3.5 s; 5000x1 3.0 s and 20000x2 21 s, because every line walks its full length outside the picture (`continue` instead of clipping); the browser's 2000-px cap brings those to about 1-3 s. Each angle is one uninterrupted block (up to about 125 ms here, likely more on a phone). Only the person's own photo can trigger it, so not a security issue. Suggested fix: clip each line to the picture rectangle before sampling, and/or run the scan in a Worker.

### 10. INFO: `parsePortions` trusts the stored JSON

`src/server/data/mappers.ts:163-175`: grams are accepted if `typeof === 'number'`. Reachable only by writing the database directly (API and import validate): `[{"label":"x","grams":1e400}]` reads as Infinity (export would then throw `RangeError` -> 500), `-5` reads as -5. `{"__proto__":...}` reads as no weights and pollutes nothing (checked). Optional hardening: keep only finite grams > 0.

### 11. INFO: unreproduced / reasoned only

- `EntryEditor.tsx` chip `key={`${p.label}-${p.grams}`}`: two identical typical weights (allowed by the API) give duplicate React keys. Not tried in a browser; the index-based key would avoid it.
- `perHundredGrams` rounds extras to 4 significant figures a second time (`toPrecision(4)` in parse and in convert). Error at most a few hundredths of a percent; noted only because of the "never wrong" goal.

### Checked and found correct

- **XSS:** OFF name, brand, countries, code and the reader's lines are rendered only as React text; no `dangerouslySetInnerHTML`, `innerHTML`, data-driven `href` or `window.open` in `src/client`.
- **CSP:** `connect-src 'self' https://world.openfoodfacts.org` is the only change (exact origin, https only, asserted in `tests/api/auth.test.ts`); `img-src` unchanged; the service worker ignores other origins. The exception allows any path on that host (including its write API), which matters only after an XSS, and none was found.
- **URL building / SSRF-like:** every route to `fetchProduct` passes a number that passed `isValidBarcode` (stripes, OCR) or `barcodeProblem` (typed; spaces and dashes removed by `normalizeBarcode`), and it is `encodeURIComponent`-ed. `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, no custom headers (no preflight), 15 s timeout.
- **Prototype pollution:** `parseOffProduct` only reads; an answer with `__proto__` keys parses to an empty product and pollutes nothing. Imports and POST bodies with `__proto__` portions: the decoder and `field()` read own keys only (a portion whose `grams` existed only on `__proto__` is a 400).
- **Validation through every path:** bad check digit, a barcode with a space, 21 weights, grams 0, grams 1e7, a 501-character note, a 61-character label, portions not an array, NUL in the note: all 400 on both `/api/import` and `/api/import/merge`; POST/PUT validate field by field (`inputs.ts`). Merge keeps the account's barcode/note/weights when the file has none; `[]` in a file clears weights (the encoder never writes `[]`).
- **User isolation:** new columns are read and written only through the existing user-scoped queries; Bob's GET/PUT of Alice's food id -> 404, her note unchanged; the isolation suites pass.
- **Migrations:** see the table; the CHECKs cannot reject existing rows (the columns are new and NULL). SQLite in better-sqlite3 has `json_valid`.
- **Numbers:** vitamin/mineral factors match OFF's documented standard unit (grams for everything measured by weight): mg x1e3 (calcium, iron, potassium, magnesium, zinc, phosphorus, cholesterol, chloride, copper, manganese, vitamins C, E, B6, B1, B2, niacin `vitamin-pp`), micrograms x1e6 (iodine, selenium, vitamins A, D, K, B12, folate `vitamin-b9`, biotin). Sodium is added only when salt is absent. `perHundredGrams` (k = 100 / grams per 100 ml, 6 significant figures) is right when it runs (but see finding 2). "How many" x weight rounds to 0.01 g (`Math.round(n*g*100)/100`; 3 x 45.1 = 135.3); a non-number or 0 leaves Amount alone, as documented.
- **Stripe decoder robustness:** 0x0, 1x1, 1x5000, 5000x1, 2x5000, 5000x2, 20000x2, all black, all white, a gray array shorter than width x height, NaN angle, fractional width: no exception, no out-of-bounds read inside the picture (bilinear reads are guarded by `x < width-1`, `y < height-1`), result null.

## C. Base images (Debian 12 bookworm -> Debian 13 trixie)

- **Digests, verified independently** (WebFetch, top-level index `digest`): `node:24.22.1-trixie` = `sha256:f1e034976f948cf212ef1f659c12e5dd58ac7eab947831813e81a62401ca38be` (last updated 2026-10-28, active; has `arm64/v8` = `sha256:5022b038...0dde6c`) and `node:24.22.1-trixie-slim` = `sha256:89c5244bc22a9bc3287d89ebc7e49b9cb5bb84cd40e6175ac3421d5a9f68b95a` (last updated 2026-10-28, active; `arm64/v8` = `sha256:a52166d8...ccb3f`). **Both match** `Dockerfile`, `docker-compose.yml`, `.env.example`, README and the checklist. Neither index lists 32-bit ARM (arm/v7), so the Pi must run a 64-bit OS (this one reports `aarch64`).
- **Nothing else depends on Debian 12:** no `apt-get` anywhere; the only remaining "bookworm" text is in the old `SECURITY-SCAN-2026-10-22.md` and a historical comment. The build stage needs the `openssl` CLI for `tests/api/tls.test.ts` (`req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -addext ...`), which the full trixie image has and OpenSSL 3.5 supports; note that test silently skips when `openssl` is missing, so check the build log shows it ran. `groupadd`/`useradd --system` and `/usr/sbin/nologin` exist in trixie-slim. The `deps` stage load test and the `node -e` healthcheck use only Node. `scripts/audit.sh` reads `BUILD_IMAGE` from the Dockerfile, so it follows the pin.
- **better-sqlite3 13.0.3 prebuilt `linux-arm64.node`** needs at most GLIBC_2.34, GLIBCXX_3.4.29, CXXABI_1.3.9 (read from the binary); trixie has glibc 2.41 and GCC 14's libstdc++. This sandbox is itself Debian 13 trixie, aarch64, glibc 2.41, and the whole suite runs on that binary here, which is good evidence it loads on the image.
- **Node's crypto** (`crypto.argon2Sync` present) uses Node's bundled OpenSSL (3.5.8 in the sandbox's Node 24.21.0), not Debian's libssl, so the Debian upgrade does not change it. The image's Node 24.22.1 was not run here.
- **Not done here (no Docker in this environment): the image was not built.** On the Pi: `deploy.sh` (the build runs typecheck + tests with `--network=none`; confirm the log shows "better-sqlite3 ok" and that the TLS tests ran rather than skipped); `docker image inspect --format '{{index .RepoDigests 0}}'` on both base images (expect the digests above); `docker inspect foodtracker` for `ReadonlyRootfs: true`, `User: 10001:10001`, the dropped capabilities and `no-new-privileges`; healthcheck "healthy"; then Trivy with the pinned command in `DEPLOYMENT-CHECKLIST.md` (`aquasec/trivy:0.76.0@sha256:2416d1f7...`, `--severity HIGH,CRITICAL --ignore-unfixed`) on `docker save` of the new image; and a quick sign-in plus a barcode lookup from the phone.

## What was not verified

- The Docker image (not built: no Docker here); Node 24.22.1 itself (the sandbox has 24.21.0); the arm64 image on the Pi.
- A real phone (iPhone Safari speed of the stripe scan, camera photos of real barcodes). The decoder was tested on drawn pictures and on the one real run-length line in the tests; no new real photos were available.
- Live Open Food Facts: never called from a test. Two read-only WebFetch lookups only (the schema file and Coca-Cola for finding 2). How often OFF's `code` differs from the requested code (finding 5) is not known.
- The suggested fixes: only the quiet-zone change for finding 1 was tried, in a scratch copy, against fuzz scripts and the real-photo line; it was not run against the full test suite.
- The false-positive rate on real-world textures (fabric, wood grain, text-dense packets) beyond the synthetic pictures described.

Scratch scripts (outside the repo, `/tmp/claude-1000/-git/1c80ec7a-e2d6-58ab-bcbe-411c039aca0c/scratchpad/`): `fuzz/repro-tilt.ts` (finding 1, clean tilted barcodes; run as `node repro-tilt.ts 0597512512713:3:120:25`), `fuzz/rate.ts` (glare), `fuzz/noise.ts` (noise), `fuzz/stripes-fuzz.ts`, `fuzz/img-fuzz.ts`, `fix/stripes.ts` (quiet-zone experiment), `mig/make-old.ts` + `mig/upgrade.ts` (migrations), `mig/api-probe.ts` (findings 6-7, validation, isolation), `off/probe.ts` (findings 3-5), `hdr/origin.mjs` (finding 8).

## Resolution (same day, by the maintainer's session; not re-reviewed by the reviewer)

| # | Status | What was done |
|---|---|---|
| 1 | Fixed, residual remains | Stripe decoder: blank margin of 5 modules on both sides required; two different scan lines at one angle must read the same number; an EAN-8 is tried only after every angle found no EAN-13/UPC-A. Tests: `tests/domain/stripes.test.ts` (run-level margin test, EAN-8 gating, single-line strip, noise 2000x1500, odd shapes; each mutation of those three rules fails a test). The real Cadbury photo still reads (50 ms). **Residual, as the reviewer measured:** glare over a leading digit can still give a check-valid wrong number about 1 time in 100; the confirmation card (name, brand, barcode) is the last guard. The reviewer's exact 25-degree pictures were not reproduced by the repository's own picture generator, so those cases are asserted as "null or correct". |
| 2 | Fixed | Liquids are recognised from `quantity` / `product_quantity_unit` / `serving_quantity_unit` (fields added to the request); new fixture `coca-cola-330ml-answers-100g.json` has the real API's shape. Not detected: a liquid with no quantity recorded. |
| 3 | Fixed | Single values above 100 g in 100 g and energy above 910 kcal now block. Extras (vitamins/minerals) are not range-checked beyond the existing < 100 g parse limit. |
| 4 | Fixed | Decimal strings only. |
| 5 | Fixed | The barcode kept is the one asked for (`tests/client/offLookup.test.ts`). |
| 6 | Fixed | Import decoding normalises a valid 12-digit UPC-A to 13 digits. |
| 7 | Fixed | Import trims notes (blank = none) and weight labels, and refuses a blank label. |
| 8 | Documented | README and ADR 0010 now list the Origin and User-Agent headers. |
| 9 | Partly fixed | Scan lines are clipped to the picture before sampling. Not moved to a Worker; a large detailed picture can still take a few seconds on a phone. |
| 10, 11 | Not changed | Informational. |
