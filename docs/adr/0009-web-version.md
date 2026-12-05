# Web version: a self-hosted, multi-user, server-backed app

FoodTracker had two native apps (iOS and Android, not in this repository), both deliberately local-only with explicit JSON export/import as the only way to move data between devices. A web version was requested so a person can **log on a laptop and see the same data on their phone**. This ADR records the decisions made when the web version was planned (2026-10-11), before any web code was written, and above all *why*, so they are not reopened without a reason.

## Decision summary

| Area | Decision |
|---|---|
| Location | The repository root (originally a `web/` folder beside the iOS and Android apps, which are no longer part of this repository). Shared no code with either. |
| Data location | **On a server**, not in the browser. |
| Native app sync | **None.** iOS/Android stay local-only and untouched. Web ↔ native moves via the ADR 0007 JSON file only. |
| Phone experience | The web app itself, installed as a PWA. Must work on iOS Safari and Android Chrome. |
| Users | **A few invited users**, each with fully separate data. |
| Server storage | **SQLite**, tables mirroring the six domain entities + users/sessions, every row keyed by `(user_id, id)`. |
| Import | ADR 0007 format. **Main import = merge** (amended 2026-10-14, below): adds, and updates what exists from the file, deleting nothing. **Replace-all** (destructive, scoped to the importing user, validate-then-single-transaction) is kept as an advanced, heavily guarded option. |
| Export | ADR 0007 format, same two scopes as native (`full`, `foodDatabaseAndRecipes`). |
| Hosting | **A small home server** (a Raspberry Pi was the target), in **hardened Docker**. |
| Network | Designed for: client → a private network such as Tailscale → a separate gateway machine running **Nginx**, which terminates HTTPS → `proxy_pass https://` over the LAN → the server. |
| Auth | **Username + password** in the app (not Tailscale identity headers). |
| Accounts | **Admin CLI only** (`user add`, `user reset-password`); no sign-up page; in-app change-password. |
| Stack | **TypeScript** throughout: React + Vite SPA, Node + Hono, SQLite via Drizzle. Shared pure `domain/` module. |
| Package manager | **pnpm**, with install scripts blocked by default and a minimum release age. |
| Offline | **Online-only** (installable PWA shell, no offline writes). |
| Layout | Mirrors native, mobile-first: bottom tabs on phone; sidebar on laptop with **Recipes promoted** to its own section. |
| Day boundaries | **Browser's local timezone**; the server only ever handles instant ranges. |
| Testing | Vitest domain tests (ported from Android) + API integration tests on real SQLite + a few Playwright E2E flows. |
| Deployment | Build on the server from git (`docker compose build`), images tagged by commit hash. |
| Scope | v1: Diary, Nutrition, Food Database, Recipes, categories, import/export. Then label scanning (ADR 0008) and barcode lookup through Open Food Facts (ADR 0010). |

## Why a server, and why not sync the native apps

The requirement is cross-device visibility (laptop + phone). A local-only browser app (IndexedDB) can't provide that without manual export/import on every switch, which is the exact friction the request is trying to remove.

Syncing the native apps too was explicitly declined. It would mean retrofitting a network layer, auth, and conflict resolution into two apps whose entire storage design (Core Data, Room) and stated posture (ADR 0003) is local-only — several times the work of the web app, mostly outside the web app. Phones use the web PWA instead. The server API and stable UUIDs don't preclude native sync later, but nothing is built for it.

## Why SQLite, not a JSON file per user

Storing each user's data as one ADR-0007-format JSON file was the first idea and was considered seriously: trivially inspectable, trivially backed up. Rejected because the core use case — the *same user* editing from laptop and phone — makes whole-document read-modify-write lose updates: both devices load, both save, the second silently erases the first's changes. Preventing that needs version checks and merge logic, i.e. a hand-rolled database. SQLite keeps the "one file on disk, easy to back up" property, gives per-row writes and real transactions (which import's validate-then-replace needs anyway), and its schema maps almost 1:1 onto the Room schema in ADR 0006. JSON remains the import/export and human-readable-backup format.

**Composite keys `(user_id, id)`**: import preserves source UUIDs exactly (ADR 0003/0007). Two users importing files that share UUIDs (e.g. both derived from the same export) would collide on a global `id` primary key. Every user-owned table is therefore keyed — and foreign-keyed — by `(user_id, id)`.

## Why username + password, not Tailscale identity

Behind `tailscale serve`, the app could have trusted Tailscale's `Tailscale-User-Login` header and had no passwords at all. The maintainer chose real in-app auth instead, which also suits the reference layout below: it ends the private network on a *separate* gateway machine and reaches the server over the LAN via Nginx, where Tailscale identity headers wouldn't reach the app anyway. Auth is independent of the network path, so the app isn't coupled to Tailscale.

Baseline (not separately decided — standard practice): Argon2id password hashing; server-side sessions in SQLite referenced by an opaque random token stored hashed; cookie `HttpOnly; Secure; SameSite=Strict`; 90-day sliding expiry (so the phone PWA doesn't re-prompt); login rate limiting per client IP and per username; `Origin` check on state-changing requests.

Accounts are created and reset only from the server CLI. With a handful of invited people, "run one command, text them a temporary password" is less work than building and securing an invite-token system, and there is no public sign-up surface at all.

## Network topology and the trust it implies

The app was designed and tested for this reference layout; another layout works if it keeps the same properties.

```
browser ──private network (e.g. Tailscale)──▶ gateway (Nginx, terminates HTTPS) ──https over LAN──▶ server: Docker ──▶ app
```

- The login page is reachable only from the private network, never from the open internet.
- The LAN hop is **TLS** (`proxy_pass https://`), with `proxy_ssl_verify on` so Nginx authenticates the server rather than merely encrypting.
- The container's port is published on the server's LAN IP only, and a `DOCKER-USER` firewall rule accepts it **only from the gateway's IP** — otherwise any LAN device could bypass Nginx.
- The app trusts `X-Forwarded-For`/`X-Forwarded-Proto` **only when the TCP peer is the gateway's IP**. Rate limiting keys on client IP; trusting the header from anyone would let an attacker spoof it.

Operator-side settings are tracked in `DEPLOYMENT-CHECKLIST.md`.

## npm supply-chain posture

The maintainer raised npm compromise (2025's hijacked `chalk`/`debug` releases, the Shai-Hulud worm) as a concern about choosing TypeScript. The response is layered, assuming something will eventually get through:

1. **Minimal dependencies** — prefer zero-dependency libraries and Node built-ins; every dependency is justified in `CLAUDE.md`.
2. **pnpm** with lifecycle/install scripts **blocked by default** (only explicitly allow-listed native packages may build) and a **minimum release age** (~7 days) so freshly published — and possibly hijacked — versions can't be installed. Exact versions, committed lockfile, frozen-lockfile installs, deliberate updates only.
3. **Containment** — install and build run inside a throwaway Docker build stage, never on the host. The runtime container is non-root, read-only root filesystem, all capabilities dropped, `no-new-privileges` and one writable data volume, and the host firewall (`scripts/firewall.sh`, when installed) drops new outbound connections from it (the server never calls out; the barcode lookup is made by the browser, ADR 0010). Name lookups are blocked in the container itself (its `/etc/resolv.conf` points at its own loopback, `deploy/container-resolv.conf`), so they cannot be used as a way out through Docker's resolver either. This limits what a compromised package could do, but does not make it harmless: it would still run with the app's own access to the data.
4. App-level: parameterized queries only, strict CSP, `pnpm audit` review.
5. Nightly backups of the SQLite file, copied off the machine.

**Docker vs. systemd sandboxing**: systemd was initially recommended (simpler egress blocking via `IPAddressDeny`, no root daemon). Docker was chosen because it is widely available on home servers, and — decisively for the npm concern — a multi-stage Docker build contains install-time scripts during the *build*, which systemd sandboxing of the runtime process alone doesn't cover.

## Day boundaries: the browser's clock

Entries are stored as UTC instants (as in ADR 0007). Which "day" an instant belongs to depends on a timezone, and the server, laptop, and phone could differ. Decided: the **browser** computes `[startOfDay, startOfNextDay)` in its local timezone and asks the server for that instant range; "today" for copy-to-today likewise comes from the browser. This matches native behavior exactly (device-local days), lines imported iOS data up identically, and means the server has no concept of a "day" at all. A per-user configured timezone and server-timezone days were both rejected.

## Online-only

Fully offline-capable logging (queue writes, sync later) reintroduces the conflict-resolution problem declined above, for the same user across devices. v1 is online-only: installable PWA with a cached app shell, a clear "can't reach server" state, and forms that keep their contents when a save fails so nothing typed is lost.

## Domain rules carried over unchanged

All native domain decisions apply as-is (see `CONTEXT.md`, ADRs 0001–0004, 0007): soft delete (Archive) for FoodItem/Recipe; real delete for custom MealCategories with reassignment to a fallback non-custom category (and a silent no-op if none exists, a finding of the Android app's security review); the four fixed Macros with 4/4/9 Calories and no net carbs; generic NutrientFacts restricted to `g`/`mg`/`µg` (U+00B5); `PINNED_NUTRIENT_NAMES = ["Sugars", "Saturated Fat"]` and the rule for when that list may grow (ADR 0002); grams-only portion UI while the schema and wire format keep `gramsPerCup`/`enteredAmount`/`enteredUnit` (ADR 0004 amendment); immediate Diary-entry delete, confirmation for every other destructive action; new users seeded with Breakfast/Lunch/Dinner/Other.

## Considered and rejected

- **Local-only browser app (IndexedDB)** — no cross-device visibility.
- **Syncing the native apps** — see above.
- **JSON file per user on the server** — lost updates across one user's devices.
- **Hosted DB (Postgres/Supabase)** — another service to run or pay for, unjustified at this scale.
- **Cloud VM / managed platform** — the goal is self-hosting on hardware the user owns.
- **Cloudflare Tunnel** — would expose the login page publicly; a private network in front of a reverse proxy keeps it off the internet.
- **Tailscale identity-header auth** — see above.
- **Invite links / open sign-up** — more surface than a few accounts justify.
- **Server-rendered (htmx) or SvelteKit** — chose the most conventional interactive stack with a shared, unit-testable TS domain layer.
- **Merge-on-import** — *rejected at first, adopted 2026-10-14; see the amendment below.* (Original reasoning: reintroduces resurrection/conflict edge cases ADR 0003 deliberately avoided; the expected flow was a one-time iOS → web migration.)
- **CI + registry deployment** — no CI exists; building on the server needs no new infrastructure.

## Consequences

- Three independent codebases now implement the same domain. Drift risk was managed as for the Android port: `CONTEXT.md`, the ADRs, and the ADR 0007 wire contract are the shared source of truth, and the web domain tests are ported from Android's suite file-for-file, with the golden iOS export file reused as the import test fixture (`tests/fixtures/ios-export-v1.json`).
- Unlike the native apps, user data now lives on a network-reachable server. The private-network, Nginx and firewall layering and the auth baseline above are what keep that acceptable; changing the network path (e.g. exposing it publicly) requires revisiting this ADR first.
- Operational responsibilities that didn't exist before: certificate renewal for the app's backend certificate, backups, dependency updates, and account administration.

## Amendment (2026-10-14): the main import is a merge; replace-all is advanced

In use, replacing everything on import was a trap: adding a phone's new foods to the web app also deleted the diary entries made on the web. Merge was reconsidered and adopted, with these rules:

- **Nothing is ever deleted** by the main "Import Data". New items are added; items that already exist **take the file's version ("the import wins")**, on the reasoning that the file is the later edit.
- **Matching:** by id; otherwise, for categories and *active* foods and recipes, by name ignoring case. Each device creates its own default categories with ids of its own, and the apps already forbid two active foods, recipes or categories with one name, so the name is the item's identity to the person. Archived items match by id only. A matched food takes all of the file's nutrient facts, a matched recipe all of its ingredients; references in the file are redirected to the matched item. A matched category takes the file's name but keeps its position.
- **Not solved, by design:** an entry logged independently on two devices has two ids and is kept twice; there is no per-field comparison of timestamps (the file always wins); there is no undo of the updates (replace-all has a backup button; merge has none).
- **Replace-all stays** (it is what the native apps do) but is under "Advanced: replace everything", names exactly what it deletes with the account's real counts, points to the merge, offers a backup download, starts on Cancel and needs `REPLACE ALL` typed.
- Code: `src/server/data/merge.ts`, `POST /api/import/merge`, `GET /api/data-summary`; the native apps are unchanged (ADR 0003 still describes them).

## Amendment (2026-10-28): a recipe's cooked weight and servings

**Problem.** A portion of a recipe was a share of the recipe's *ingredient* weight. A dish that cooks up heavier than its raw ingredients
(rice and pasta take up water, a stew has water added that nobody weighs) has more grams than its ingredients; a gram of it carries fewer
calories than the sum of the ingredients says. Eating 140 g of a 1400 g dish whose ingredients weighed 1000 g was counted as 14% of the
dish when it was 10%, so every portion of such a recipe was overstated.

**Decision.** Every recipe has a **cooked weight** (grams, required whenever a recipe is created or saved from the editor). A portion is a
share of the cooked weight. The recipe's total calories, macros and nutrients are still the sum of its ingredients: cooking changes the
weight, not what the ingredients add up to. Diary entries stay in grams. Decisions taken with the maintainer, one at a time:

- **Required, strict for old recipes.** A recipe with no cooked weight (every recipe that existed before this, and recipes arriving in an
  imported file that has none) cannot be logged, nor copied (a copy is logging again). It stays visible in the Diary picker, marked "Set
  cooked weight to log it", and one tap opens its editor with the weight field focused. The column is nullable for exactly these.
- **Past entries follow the recipe.** An entry stores "this recipe, this many grams" and its nutrition is worked out live, as it always was
  for ingredients; so setting or changing a cooked weight recalculates the past days that used it. Until a weight is set, such a recipe
  scales by its ingredients' weight (the old behaviour), so nothing already logged changes silently. To keep an earlier batch's numbers, make
  a copy of the recipe for the new batch (the editor has **Duplicate**: same ingredients and servings, a new name, no cooked weight).
- **Sanity check.** The weight must be above zero and within the usual amount limit. A weight below 0.3 or above 5 times the raw
  ingredients' weight shows a one-line "check it" note; it never blocks saving (cooked meat loses a third, rice triples, a soup with water
  added can be many times its raw weight).
- **The editor** starts the weight empty (it has to be weighed, never guessed) and shows the raw ingredients' weight, the as-made totals, the
  totals per 100 g of the cooked dish and, with servings, per serving.
- **Servings** are an optional count (more than zero, decimals allowed); one serving weighs `cookedWeightGrams / servings`. For such a
  recipe the entry editor has a **g | servings** switch (it converts what is typed). The server works the grams out from the recipe's
  *current* serving weight when an entry is saved in servings, so grams and servings cannot disagree at that moment, and stores the number
  typed in its own column (`entered_servings`, recipe entries only) so the Diary shows "1.5 servings · 420 g" and the editor reopens in
  servings. Later changes to the recipe's servings or weight do not rewrite an entry's stored grams or its servings; its nutrition follows
  the cooked weight, as above. The existing amount-and-unit pair (`entered_amount`/`entered_unit`) is not used for this.
- **Data.** Migration `0001_cooked_weight_and_servings.sql`: `recipe.cooked_weight_grams`, `recipe.servings`, `meal_entry.entered_servings`,
  all nullable with CHECK constraints. The export file carries `cookedWeightGrams` and `servings` on recipes and `enteredServings` on
  entries as optional keys, so old files still import (their recipes arrive needing a weight). **Merge import:** a value in the file wins; a
  recipe the file has no weight or servings for keeps the account's own (an old export must not undo a weight already set). **Replace-all:**
  recipes without a weight arrive as "not set".
- **Web only.** The iPhone and Android apps are not changed (they are no longer maintained); they ignore the new keys.

**Considered and rejected.** Making the weight optional with a silent fallback (the error stays hidden); backfilling existing recipes with
their raw weight (same); freezing each entry's nutrition when it is logged (a larger change, and it would need a decision about every
existing entry); storing servings in the entered amount/unit pair (another app would show "1.5 g" for a 420 g portion); servings as the only
way to log a recipe (portions by weight are the norm).

