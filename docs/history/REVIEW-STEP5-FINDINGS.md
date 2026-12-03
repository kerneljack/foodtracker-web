# Security review of Steps 4-5: findings (2026-10-12)

An independent review of Steps 4-5. Scope: `src/server/` (schema, data layer, app, auth, config, CLI, server).
**Verdict: OK to proceed to Step 6.** Three bugs were found and fixed (each with a test that fails without the fix). The
rest are deployment risks, rules for Step 6, or questions. None of them blocks Step 6.

Afterwards: 418 tests pass, typecheck is clean, and the mutation script, now at 88 mutants (was 81), includes new ones for each fix.
The mutants touching login, password, limiter, proxy and sessions were re-run, and all were caught.

## Fixed (confirmed: failing test first, then the fix)

| # | Severity | Where | Problem | Commit |
|---|---|---|---|---|
| F1 | **Medium** | `app.ts` login and `/api/me/password` | **The lockout could be bypassed by sending requests in parallel.** The limit was checked before the ~260 ms Argon2 verification, but the failure was recorded only after it, so all simultaneous requests passed the check. Reproduced: 100 parallel guesses at one username got 100 verifications (limit 10); the same applied to the per-address limit (20) and the password-change limit (5, i.e. a stolen cookie could guess the current password at full hashing speed). Fix: count the attempt in the same synchronous step as the check, and on success give back that one charge (`FailureLimiter.forgive`) and reset the username counter as before. | `dd0ed67` |
| F2 | Low-Medium | `config.ts` `normalizeIp` | IPv6 addresses were only lowercased, not put in canonical form. `TRUSTED_PROXY_IP=fd00:0::2` never matched a socket reporting `fd00::2`, and `::ffff:a00:5` was not recognised as `10.0.0.5`. The gateway then went unrecognised and **every client was rate-limited under the gateway's own address**, so 20 failed logins by anyone locked out everyone. Fix: canonicalise IPv6 using the WHATWG URL parser, and convert both IPv4-mapped spellings to plain IPv4. | `490cdab` |
| F3 | Low | `app.ts` `startSession`, `data/sessions.ts` | Each login added a session row with no per-user cap. A user with valid credentials could grow the table (and the database file on the Pi) without limit. Fix: a login trims that user's sessions to the 20 most recently used. | `db4d0f8` |

## Open: deployment risks, rules for Step 6, questions

| # | Severity | Where | Finding | Suggested action |
|---|---|---|---|---|
| O1 | **Medium (deployment, suspected)** | `auth/request.ts` `clientIp` | The same global-lockout failure as F2 happens, **silently**, whenever the app does not see the gateway's address as the TCP peer. Ways this can happen: Docker's userland proxy (an IPv6 published port, hairpin traffic) or rootless Docker rewrites the source to the bridge address; Nginx connects over IPv6 while `TRUSTED_PROXY_IP` is IPv4; or Nginx sits behind `tailscale serve`, so Nginx's own `$remote_addr` is `127.0.0.1` for every client. Anyone on the tailnet could then stop all users logging in for 15 minutes at a time. Not reproducible without the real gateway. | (a) Log a warning once when `X-Forwarded-For` arrives from a peer that is not trusted. (b) Add to `DEPLOYMENT-CHECKLIST.md` (Step 11): sign in from two devices and confirm that their failures count under different addresses; make sure Nginx listens on the tailnet interface itself; use `proxy_set_header X-Forwarded-For $remote_addr;` (the app's "last entry" rule is correct for that). |
| O2 | Rule for Step 6 | `app.ts` | CSRF protection and the auth gate are decided by HTTP method. GET/HEAD/OPTIONS skip the Origin check (HEAD and OPTIONS still get 401 from the gate, which I verified). **A GET handler that changes state would be open to CSRF from a top-level navigation.** | In Step 6: no mutations on GET, no `app.all`/`app.on([...GET...])`. A test that enumerates `app.routes` and allows only a listed set of GET routes would enforce this automatically. |
| O3 | Rule for Step 6 | data layer | API input must be validated (type, `Number.isFinite`, string length, lowercase UUID) **before** it reaches the data layer. better-sqlite3 binds `NaN` as NULL, which raises a NOT NULL error, which becomes a 500. That is not a leak (the 500 is generic) but it is the wrong answer. `foods.update` is also the one write method not wrapped in `translateConstraintErrors`, unlike the others. Imports must take `user_id` from the session, never from the file. | Add a validator per endpoint; wrap `foods.update` for consistency. |
| O4 | Low (suspected) | `auth/headers.ts` CSP | Vite inlines assets under 4 KB as `data:` URIs by default. `img-src` allows `data:` but `font-src 'self'` does not, so a small inlined font would be blocked. The Vite dev server (5173) is not served with this CSP, so violations show up only in a production build. Otherwise the CSP looks right for a Vite build, a service worker and PWA install: React's `style={}` goes through the CSSOM (not blocked), the module-preload polyfill is bundled, and `worker-src`/`manifest-src` are `'self'`. | Set `build.assetsInlineLimit: 0` (or allow `data:` fonts), and run the Step 7 E2E tests against the **built** bundle served by Hono, not the dev server. |
| O5 | Low (dev only) | `auth/request.ts` `expectedOrigin` | With no `PUBLIC_ORIGIN` set (dev), the Origin is compared with the `Host` header. A DNS-rebinding site can make those two match. Impact is small: the browser does not attach the dev cookie to the rebinding host. | Set `PUBLIC_ORIGIN` in dev too, or accept the risk. |
| Q1 | **Question for the user** | sessions | Stolen cookie: 90 days sliding with no absolute lifetime (accepted in the brief). Today the only way a user can kill a stolen session is to change their password. | **Agreed with the user, endpoint done:** `POST /api/me/sessions/sign-out-others` (tested). The Settings button is in the Step 7 checklist. |
| Q2 | Question for the user | CLI | The temporary password is printed once. Through `docker compose exec` it reaches the operator's terminal only: `docker logs` records PID 1's output, not exec sessions. **Acceptable**, given a forced password change is knowingly not built. | None. Optionally clear the scrollback afterwards. |
| I1 | Info | `server.ts` | The certificate is read once at startup, so renewing it needs a container restart. | Add to `DEPLOYMENT-CHECKLIST.md`. |
| I2 | Info | `main.ts` | `mkdirSync(..., {mode: 0o700})` does not tighten an existing directory (e.g. a Docker volume created as `0755`). The files are still `0600` because of the umask. | Optionally `chmodSync(dataDir, 0o700)` at startup. |
| I3 | Info | login timing | The remaining differences are negligible. The `findByUsername` lookup takes microseconds against a 260 ms hash. A stored hash with older parameters verifies at a different speed than the dummy, until that user's next login (it is then re-hashed). A malformed stored hash returns at once. | None. |
| I4 | Info | `cli.ts` `user add` | Two simultaneous `user add` runs for one name: the second dies with a raw `DataError` stack instead of the friendly message. Cosmetic. | Catch `DataError('conflict')`. |

## Checked and found sound

- **Data layer:** every query in `mappers.ts`, `categories.ts`, `foods.ts`, `recipes.ts` and `entries.ts` filters by `user_id`, including every hydration sub-query. Composite foreign keys make another user's ids indistinguishable from ids that do not exist. A NULL `food_id`/`recipe_id` correctly skips the composite check, and the CHECK still requires exactly one of them. `translateConstraintErrors` maps only constraint codes and re-throws everything else, which reaches the generic 500.
- **The gate:** registration order is correct, and login/logout return before the gate. Probed paths: `/api`, `/api/`, `/api//me`, `/%61pi/me`, `/api/./me`, `/x/../api/me` all give 401. `/API/me` and `/api%2fme` give 404 (no handler matches either). HEAD and OPTIONS give 401.
- **CSRF:** `Origin: null`, a missing Origin and a same-site sibling origin are all rejected by the exact comparison with `PUBLIC_ORIGIN`.
- **Sessions:** 256-bit token, only its SHA-256 stored, generated by the server at login (so no fixation), `__Host-` prefix enforced, a password change kills the other sessions.
- **Passwords and config:** PHC parameter bounds hold. Config fails fast.

## Steps 2-3

The **decoder** (`src/domain/transfer/decode.ts`) is careful. It reads only own properties, copies a fixed set of keys (so no prototype pollution), requires finite numbers and canonical UUIDs, catches `JSON.parse` failures, and puts only code-defined paths in its errors. Step 6 should add **size limits** (maximum string length for names and notes, maximum array lengths) on top of the 20 MB body cap, but it does not need a full second review. The domain arithmetic does not need one either.
