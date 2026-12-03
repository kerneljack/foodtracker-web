# Web app deployment checklist

Infrastructure settings to confirm or set up before the FoodTracker web app goes live. Captured during the web-version planning session (2026-10-11); items marked **TODO** are facts or actions still outstanding.

See `docs/adr/0009-web-version.md` for why each of these was chosen.

## What is in this repository (Step 11)

All of it is written and checked as far as this development sandbox allows (no Docker here); **none of it has been built or run on the Pi yet** - that is what the unticked boxes below are for.

| File | What it does |
|---|---|
| `Dockerfile` | Multi-stage: type check + tests + build in a throwaway stage; production dependencies only at runtime; non-root user 10001 |
| `docker-compose.yml`, `.env.example` | The hardened service (read-only, no capabilities, one data volume, certs read-only, port on the Pi's LAN address only, memory limit); copy `.env.example` to `.env` |
| `deploy.sh` | `git pull` -> build tagged with the commit -> `up -d` -> wait for healthy -> print the rollback command |
| `scripts/firewall.sh`, `deploy/foodtracker-firewall.service` | `DOCKER-USER` rules: inbound only from the gateway, outbound from the container blocked; re-applied at boot and when Docker restarts |
| `src/server/backup.ts`, `scripts/backup.sh`, `scripts/restore.sh`, `deploy/foodtracker-backup.{service,timer}` | Online SQLite backup (checked), copy out of the volume, prune, copy off the Pi; restore |
| `deploy/nginx-foodtracker.conf` | The gateway's server block |

## First-time setup on the Pi, in order

1. **Gateway facts.** Fill in the blanks in "Network path" and "TLS certificate" below (gateway LAN IP, certificate scheme).
2. **Certificate for the Pi.** Issue `app.crt` / `app.key` (name = what Nginx's `proxy_ssl_name` checks) into a folder such as `/etc/foodtracker/certs`. The container's user (10001) must be able to read the key: `sudo chown root:10001 app.key && sudo chmod 640 app.key`. For a quick self-signed start:
   `openssl req -x509 -newkey rsa:3072 -nodes -days 365 -keyout app.key -out app.crt -subj "/CN=<name>" -addext "subjectAltName=DNS:<name>"` (then give Nginx `app.crt` as `proxy_ssl_trusted_certificate`).
3. **`.env`.** `cp .env.example .env`; set `PI_LAN_IP`, `GATEWAY_IP`, `PUBLIC_ORIGIN`, `TLS_CERT_DIR`. Optionally pin the base images by digest (top of the `Dockerfile`). Then `chmod 600 .env`: `deploy.sh` refuses a `.env` that other users can change.
4. **Deploy.** `deploy.sh` (first build takes a while on a Pi: it runs the whole test suite). The base image names `node:24.22.3-trixie(-slim)` and the arm64 build of `better-sqlite3` have not been verified; the build fails loudly at that step if either is wrong.
5. **Firewall.** `sudo scripts/install-units.sh firewall` (installs the service for the checkout it is run from, with `GATEWAY_IP` and `APP_PORT` from `.env`, or `--gateway <ip>`), then run the two checks under "Docker on the Raspberry Pi".
6. **Accounts.** `docker compose exec app node src/server/cli.ts user add <name>`.
7. **Nginx.** Adapt `deploy/nginx-foodtracker.conf` on the gateway, `nginx -t && nginx -s reload`.
8. **Backups.** `sudo scripts/install-units.sh backup --rsync user@nas:/backups/foodtracker` (the backup runs as the checkout's owner, who must be in the docker group and have the SSH key for the destination); run `scripts/backup.sh` once by hand, then test `scripts/restore.sh` once.
9. **Prove the client address.** From the phone, try to sign in 21 times with a made-up username (the 21st answer is "Too many failed attempts": the phone's address is locked). Then sign in normally from the laptop: it must work. If it is refused too, Nginx is not passing each client's own address (the container log then shows "Ignoring X-Forwarded-For from ..."; see "Nginx gateway machine").

## Network path (as decided)

```
Phone/laptop ──Tailscale──▶ Gateway machine (only tailnet node, runs Nginx, terminates HTTPS)
                                  │
                                  │  proxy_pass https://  (home LAN, TLS)
                                  ▼
                         Raspberry Pi ── Docker container (FoodTracker web app + SQLite)
```

## Nginx gateway machine

- [ ] **TODO — fixed LAN IP.** Confirm the Nginx machine has a fixed LAN IP (DHCP reservation or static). Needed for the Pi's firewall allow-list and the app's trusted-proxy setting. IP: `__________`
- [ ] Add a `location`/`server` block proxying to the Pi with `proxy_pass https://<pi-lan-ip>:<port>;`
- [ ] **Verify the backend certificate.** *(Decision 2026-10-18, the operator: NOT verified - `proxy_ssl_verify off`, a long-lived self-signed certificate on the Pi. The Nginx-to-Pi leg is encrypted but Nginx cannot tell if another LAN device impersonates the Pi. Accepted for a home LAN; revisit if the LAN is shared. The original recommendation follows.)* Nginx does *not* verify upstream certs by default. Set:
  ```nginx
  proxy_ssl_verify              on;
  proxy_ssl_trusted_certificate /path/to/issuing-ca-or-pinned-cert.pem;
  proxy_ssl_name                <name-on-the-pi-cert>;   # must match the cert's CN/SAN
  proxy_ssl_server_name         on;
  ```
  Worth checking whether your *existing* backends have this on too.
- [ ] **The gateway must see each client's real address.** Nginx has to listen on the tailnet interface itself (`listen <tailnet-ip>:443`, as in `deploy/nginx-foodtracker.conf`); if it sits behind `tailscale serve`, `$remote_addr` is `127.0.0.1` for everyone and all clients share one login rate limit (anyone could lock everyone out for 15 minutes) - REVIEW-STEP5-FINDINGS O1. Likewise the app must see the gateway's address as the TCP peer: if Docker rewrites the source (userland proxy, an IPv6 path), `TRUSTED_PROXY_IP` never matches; the app logs one warning, "Ignoring X-Forwarded-For from ...".
- [ ] Forward client info headers (the app trusts these only from the Nginx IP):
  ```nginx
  proxy_set_header Host              $host;
  proxy_set_header X-Forwarded-For   $remote_addr;   # overwrite, don't append client-supplied values
  proxy_set_header X-Forwarded-Proto $scheme;
  ```
- [ ] Confirm Nginx is reachable **only** over the tailnet (not the public internet or the wider LAN), so the login page isn't exposed beyond it.

## TLS certificate for the Pi backend

- [ ] **TODO — certificate scheme.** Reuse the same scheme your other LAN backends use (internal CA / self-signed / other): `__________`
- [ ] Issue a cert + key for the Pi web app; the name must match `proxy_ssl_name` above.
- [ ] Note the expiry date and how it gets renewed: `__________`
- [ ] **After renewing the certificate, restart the container** (`docker compose restart app`): the app reads the certificate once, at start (REVIEW-STEP5-FINDINGS I1).
- [ ] Cert and key get mounted **read-only** into the container (the app serves HTTPS itself via Node's built-in `node:https`).

## Environment variables for the container (the server refuses to start without them)

The app validates these at startup and prints a one-line `Configuration error:` if any is missing or inconsistent. Set them in the compose file (secrets such as the TLS key come in as read-only mounts, not variables).

- [ ] `NODE_ENV=production`
- [ ] `DATA_DIR=/data` — the writable volume that will hold `foodtracker.db` (the app creates it `0700` and the database files `0600`)
- [ ] `TLS_CERT_FILE=/certs/app.crt` and `TLS_KEY_FILE=/certs/app.key` — read-only mounts; both required
- [ ] `PUBLIC_ORIGIN=https://<the name users type>` — exactly what appears in the browser's address bar (scheme + host [+ port], no path). Login and every change are refused unless the browser's `Origin` header equals this, so it must match the gateway's public name.
- [ ] `TRUSTED_PROXY_IP=<the Nginx gateway's fixed LAN IP>` — the only address whose `X-Forwarded-For` is believed (it is what makes login rate limiting see real client addresses). Use `none` only if clients connect to the app directly.
- [ ] Optional: `APP_PORT` in `.env` (default 8443; the compose file passes it as `PORT`), `MEM_LIMIT` (default 1g)
- [ ] After the first start, create the accounts: `docker compose exec app node src/server/cli.ts user add <name>` (prints a one-time temporary password; also `reset-password`, `list`, `remove <name> --yes`)

## Docker on the Raspberry Pi

- [ ] Multi-stage build: `pnpm install` / build run inside a build stage, so npm install scripts never execute on the host. Only built output goes into the final image.
- [ ] Container hardening in the compose file:
  - `user:` non-root
  - `read_only: true`
  - `cap_drop: [ALL]`
  - `security_opt: ["no-new-privileges:true"]`
  - one writable volume for the SQLite data directory only
  - `mem_limit` of at least 768 MB-1 GB: a maximum-size import (20 MB) needs about 0.5 GB and holds the server for ~4 s on a Pi (REVIEW-STEP6-FINDINGS O2)
- [ ] Publish the port on the **Pi's LAN IP only**, e.g. `"<pi-lan-ip>:<port>:<port>"` — never `0.0.0.0` / bare `"<port>:<port>"`.
- [ ] **Inbound allow-list:** `DOCKER-USER` iptables/nftables rule accepting connections to the app port **only from the Nginx machine's IP**, dropping everything else. (Docker's own rules bypass ufw, so this has to go in `DOCKER-USER`.)
- [ ] **Outbound block:** `DOCKER-USER` rule dropping the container's outbound traffic to the internet (v1 never needs to call out). v2 (Open Food Facts search) will need an exception for `search.openfoodfacts.org` only.
- [ ] Make sure the firewall rules persist across reboots and Docker restarts (`deploy/foodtracker-firewall.service`; reboot the Pi once and run `sudo /usr/local/sbin/foodtracker-firewall status`).
- [ ] **Check both rules:** from a LAN host that is not the gateway, `curl -k --max-time 5 https://<pi-lan-ip>:<port>/api/health` must fail; `docker compose exec app node -e "require('https').get('https://example.com').on('error',e=>console.log('blocked:',e.code))"` must print `blocked:`.

## Deploying updates

- [ ] **TODO — repo on the Pi.** Confirm whether the Pi already has this repository cloned, and from which remote: `__________`
- [ ] Deploy = on the Pi: `git pull` → `docker compose build` → `docker compose up -d` (wrapped in `deploy.sh`).
- [ ] **Easiest: `scripts/audit.sh`** runs both audit scripts below in a throwaway container (`audit.sh deps` or `audit.sh provenance` for one). It reads the Node image from the `Dockerfile`, so there is nothing to keep in step. The manual form follows.
- [ ] **How to run the two audit scripts on the Pi (no Node or pnpm there):** from the checkout, in a throwaway container with the repo mounted read-only and the same pinned image as `BUILD_IMAGE` in the `Dockerfile` (change the digest here whenever that changes): `docker run --rm -v "$PWD":/app:ro -w /app node:24.22.3-trixie@sha256:770709aad57b8fdddbad76e76ce88139b9f8411eff7339bb0d923558498550b4 node scripts/qa/audit.mjs`, then the same with `scripts/qa/provenance.mjs`. Both use only Node built-ins, so nothing is installed. The two items below describe what each one checks.
- [ ] **`./deploy.sh` runs both scans itself, as a gate:** `scripts/audit.sh` (npm advisories + provenance) BEFORE the build, and `scripts/trivy.sh <tag>` (the built image, via a temporary tar, with the pinned Trivy below) AFTER the build and BEFORE the container is started or replaced. A failing check stops the deploy and leaves the running version untouched. `./deploy.sh --scan-only` does the checks and the build but does not start anything; `./deploy.sh --no-scan` skips the checks (emergencies only). You can also run `scripts/audit.sh` or `scripts/trivy.sh [tag]` by hand at any time. The manual commands follow in the next items.
- [ ] **Before each deploy: `pnpm audit:deps`** (or `node scripts/qa/audit.mjs`, no install needed) checks every locked npm package against the public advisory database; it must end with `No new advisories.` An advisory you have read and accept goes in `ACCEPTED` in that script with the reason. It does **not** cover Node itself, the base images or the Pi's OS: scan the built image too with Trivy (free, no account): on the Pi, `docker save foodtracker-web:<tag> -o /tmp/foodtracker-web.tar`, then `docker run --rm -v /tmp:/work -v trivy-cache:/root/.cache aquasec/trivy:0.76.0@sha256:2416d1f74045b57274df1a340eee6b510cacd73c66a6ccb8da092b117eb7d222 image --input /work/foodtracker-web.tar --severity HIGH,CRITICAL --ignore-unfixed`. It downloads its own database (a few hundred MB) and uses some memory, so run it when the app is quiet; prefer the tar over mounting the Docker socket into the scanner. **Never use `aquasec/trivy:latest`** (or any unpinned tag): in March 2026 that tag, and versions 0.69.4-0.69.6, were replaced with credential-stealing images (CVE-2026-33634; see the Docker blog post and GHSA-69fq-xp46-6x23). The digest above is the one Docker Hub listed for 0.76.0 (released 2026-10-14) on 2026-10-25; compare it with a second source (the same tag on ghcr.io/aquasecurity/trivy) before the first run, and bump version and digest together.
- [ ] **Before each deploy: `pnpm audit:provenance`** (`scripts/qa/provenance.mjs`, no install needed; it asks the npm registry for metadata only). It verifies, for every locked package, that the registry's hash is the lockfile's hash and that npm's signature on it is valid, and compares each package with `scripts/qa/provenance-baseline.json` (who published it, whether it has a signed build attestation and from which repository). It must end with `Nothing to review`. After a deliberate dependency update it will list the changes: read each one (a new package, a new publisher account, lost provenance are the ones that matter), then run it with `--update` and commit the baseline. A package with no attestation is trusted only as far as its publisher account is: the check cannot make that stronger, it can only notice a change. `tests/deploy/provenance.test.ts` also fails offline when `pnpm-lock.yaml` and the baseline disagree.
- [ ] **When bumping the Node image:** read the digest for the new tag from Docker Hub on the Pi (`docker pull` + `docker image inspect`, see the top of the `Dockerfile`), change `BUILD_IMAGE` and `RUNTIME_IMAGE` in the `Dockerfile` and `docker-compose.yml` together, rebuild, then scan the image with Trivy (above). Digest pins stop a re-pushed tag from changing the build, and also mean Debian security fixes arrive only when you bump.
- [ ] **Label scanning adds about 30 MB to the image** (`dist/client/ocr/<runtime version>-<models id>/`: the ONNX runtime engine and its loader, the two OCR models and the character list, copied in by `vite-ocr-plugin.ts` from `onnxruntime-web` and `ocr-models/`). The first scan on a phone downloads about 30 MB from this server (then the browser keeps it); no other site is contacted. If a scan fails to start ("Couldn't start the label reader"), check in the phone's browser that `/ocr/<id>/ort-wasm-simd-threaded.mjs` returns 200 with a JavaScript type, `.wasm` with `application/wasm`, and that nothing in Nginx rewrites or size-limits them (the biggest file is 14 MB), and that the response's CSP still contains `'wasm-unsafe-eval'`.
- [ ] Each image is tagged with the git commit hash; rollback = `docker compose up -d` with the previous tag (no rebuild).

## Backups

- [ ] Nightly copy of the SQLite file to somewhere **off the Pi**. `scripts/backup.sh` uses SQLite's online backup API (via `src/server/backup.ts`, which checks the copy) rather than a plain file copy while the app is running; set `BACKUP_RSYNC_DEST` so it leaves the Pi. A backup is a single `.db` file; restoring is `scripts/restore.sh <file>`.
- [ ] Test a restore at least once.

## User accounts

- [ ] After first deploy: create accounts with the admin CLI (`docker compose exec app node src/server/cli.ts user add <name>`); hand out the temporary passwords (shown once); each user changes theirs in Settings.
