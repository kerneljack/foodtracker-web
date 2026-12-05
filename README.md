# FoodTracker

**A private, self-hosted food diary and nutrition tracker.** Log what you eat, see calories, macros and micronutrients add up per meal and per day, build recipes, and fill in a new food from a photo of its nutrition label or its barcode. It runs on a small home server such as a Raspberry Pi, works in any browser, installs on your phone like an app, and keeps your data on hardware you own: no account with anyone, no advertising, no tracking, and your label photos never leave your device.

<p align="center">
  <img src="docs/screenshots/11-diary-laptop.png" alt="The Diary on a laptop: meals grouped into Breakfast, Lunch, Dinner and Other, each with macro subtotals" width="780">
</p>

This is the **web app**: self-hosted, multi-user, works on a phone and a laptop, installable as a PWA. (It began as iPhone and Android apps; this repository holds only the web app, which is the one that is maintained.)

---

## Contents

- [Screenshots](#screenshots)
- [What it does](#what-it-does)
- [Scanning a nutrition label](#scanning-a-nutrition-label)
- [Looking up a barcode](#looking-up-a-barcode)
- [Notes and typical weights on a food](#notes-and-typical-weights-on-a-food)
- [Try it on your own computer (5 minutes)](#try-it-on-your-own-computer-5-minutes)
- [Install it for real (self-hosting with Docker)](#install-it-for-real-self-hosting-with-docker)
- [Install it as an app on your phone or laptop](#install-it-as-an-app-on-your-phone-or-laptop)
- [Using the app](#using-the-app)
- [Looking after it](#looking-after-it): accounts, updates, backups
- [Privacy and security](#privacy-and-security)
- [How it is built](#how-it-is-built)
- [Development](#development)
- [Status and honest limitations](#status-and-honest-limitations)
- [Documentation map](#documentation-map)
- [Acknowledgements](#acknowledgements)
- [Licence](#licence)

---

## Screenshots

All screenshots show made-up demo data.

<table>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/screenshots/11-diary-laptop.png" alt="Diary on a laptop" width="420"><br><sub><b>On a laptop</b>: the Diary</sub></td>
    <td align="center" valign="top" width="50%"><img src="docs/screenshots/11-diary-laptop-dark.png" alt="Diary on a laptop in dark mode" width="420"><br><sub><b>Dark mode</b> follows your device's setting</sub></td>
  </tr>
</table>

**On a phone**, where the app is designed to be used first:

<table>
  <tr>
    <td align="center" valign="top" width="33%"><img src="docs/screenshots/02-diary-phone.png" alt="Diary on a phone" width="250"><br><sub><b>Diary</b><br>Your day by meal, with calorie and macro totals</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/screenshots/03b-add-entry-preview-phone.png" alt="Add Entry sheet with a live nutrition preview" width="250"><br><sub><b>Add an entry</b><br>Pick a food, type the grams, preview the nutrition</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/screenshots/04-nutrition-phone.png" alt="Nutrition tab with macros and micronutrients for the day" width="250"><br><sub><b>Nutrition</b><br>The day's calories, macros, vitamins and minerals</sub></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="33%"><img src="docs/screenshots/05-food-database-phone.png" alt="Food Database list" width="250"><br><sub><b>Food Database</b><br>Everything you eat, searchable, per 100 g</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/screenshots/06-food-editor-phone.png" alt="Food editor with macros and additional nutrients" width="250"><br><sub><b>Food editor</b><br>Macros, plus any nutrient in g, mg or µg</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/screenshots/07c-add-food-after-scan-phone.png" alt="Add Food sheet filled in by scanning a label" width="250"><br><sub><b>Scan a label</b><br>Filled in from a photo of <a href="docs/screenshots/07a-label-example.png">this label</a>; you check it</sub></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="33%"><img src="docs/screenshots/13-recipe-editor-phone.png" alt="Recipe editor with the cooked weight, servings and per-100 g and per-serving totals" width="250"><br><sub><b>Recipes</b><br>Weigh the cooked dish: per 100 g and per serving</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/screenshots/14-entry-in-servings-phone.png" alt="Add Entry sheet logging 1.5 servings of a recipe" width="250"><br><sub><b>Log servings</b><br>Type servings; the app works out the grams</sub></td>
    <td align="center" valign="top" width="33%"><img src="docs/screenshots/10b-settings-data-phone.png" alt="Settings with meal categories, export and import" width="250"><br><sub><b>Your data</b><br>Meal categories, export and import</sub></td>
  </tr>
</table>

---

## What it does

### Diary
- **Day by day.** Each day is split into meal categories: Breakfast, Lunch, Dinner and Other, plus any categories you add (for example "Second lunch"). Every category shows its own calories and macro subtotal; the day shows a big calorie figure and a daily total.
- **Foods and recipes in one picker.** Search, pick, type the amount **in grams** (or, for a recipe that has servings, in **servings**: a small *g | servings* switch converts what you typed), and see a live preview of calories, macros and micronutrients before you save. For a food with typical weights, tap one (and set *How many*) instead of typing grams. Add a note if you like. A recipe logged in servings shows as "1.5 servings · 420 g".
- **Fast repeats.** *Copy from yesterday* refills a meal from the same meal yesterday. *Copy to today* takes any meal from any day you are browsing and drops it into a meal of your choice on today's date. Both only ever add entries.
- **Find in Diary.** Search every day you have ever logged by food or recipe name and jump straight to the most recent day it appears.
- **Edit and delete.** Tap an entry to change the amount, meal, notes or food. Delete with the button, or on a touch screen swipe the row left. (Deleting a diary entry is immediate, by design: it is the one frequent, easy-to-redo action. Foods, recipes and categories always ask first.)
- Meals fold away with a tap, and the date bar steps a day back or forward, or jumps to *Today*.

### Nutrition
A read-only view of any day: **calories, carbohydrates (with sugars indented beneath), fat (with saturated fat indented), protein and fiber**, followed by every other nutrient you track (calcium, sodium, vitamins and so on) summed across the day, with units converted properly (a total can show as g, mg or µg, whichever reads best). Calories are always *derived*, never typed in: carbohydrate × 4 + protein × 4 + fat × 9 kcal per gram. Fiber is not counted as a carbohydrate and there is no "net carbs".

### Food Database
- Every food has **carbohydrates, fat, protein and fiber per 100 g**, plus **sugars** and **saturated fat** shown beneath carbs and fat, plus any number of **Additional Nutrients** (a name, a value and a unit of g, mg or µg).
- Search as you type. **Archive** a food you no longer use: it disappears from pickers but stays in the history of every day you logged it.
- **Scan Nutrition Label** fills a new food from a photo of its label ([details below](#scanning-a-nutrition-label)), and **Look up barcode** fills it from the free Open Food Facts database, from a photo of the barcode or its typed digits ([details below](#looking-up-a-barcode)).
- A food can carry a **note** and **typical weights** (*1 sausage* = 45 g, *1 tin* = 415 g) that appear as one-tap amounts when you log it ([details below](#notes-and-typical-weights-on-a-food)).

### Recipes
Compose a recipe from foods in your database, each with an amount in grams, then **weigh the finished dish** and enter that as its **"Weight after cooking"**. Cooked food rarely weighs what its raw ingredients did (rice and pasta take up water, a stew gets water you never weighed), so a portion is a share of the *cooked* weight: eat 140 g of a 1400 g dish and you have eaten a tenth of it, whatever the raw ingredients weighed. The recipe's total calories and nutrients are still just the sum of its ingredients; only the divisor changes.

- The editor shows the raw ingredients' weight, the as-made totals, the totals **per 100 g of the cooked dish**, and, if you give a number of **Servings**, the nutrition and weight of **one serving**. If your cooked weight is far from the raw weight (below 0.3 or above 5 times), a one-line note says "check it"; it never stops you saving.
- The cooked weight is **required**. A recipe that has none (an old one, or one from an imported file) stays in the list marked "Set cooked weight" and **cannot be logged or copied until you set it**; in the Diary's picker one tap takes you to its editor. Entries already logged keep working.
- Log a recipe in the Diary by grams, like a food, or by servings if it has a servings count.
- **Duplicate** makes a new recipe from an existing one (same ingredients and servings, a new name, an empty weight) for a batch that came out differently.

### Settings
- **Account:** change your password, **sign out other devices** (ends every other session, handy after losing a phone), log out.
- **Meal categories:** reorder them, add your own, rename or delete the ones you added (entries in a deleted category move to another one, never disappear).
- **Export / Import:** download your data as one JSON file (everything, or only the food database and recipes). **Import Data merges**: it adds what the file contains, updates items it recognises, and never deletes anything. A separate, heavily guarded *Advanced: replace everything* exists for starting from a file; it shows what will be lost, offers a backup first and makes you type a confirmation phrase.

### For a household
The server supports **several accounts**, each with a completely separate diary, foods, recipes and categories. Accounts are made by the person running the server; there is no sign-up page.

### It feels like an app
A responsive layout (bottom tab bar on a phone, sidebar on a laptop), light and dark themes that follow your device, installable to the home screen, quick to load, and forms that **never lose what you typed** if a request fails.

---

## Scanning a nutrition label

Adding a food by hand means copying seven numbers off a packet. Instead, open **Food Database → Add Food → Scan Nutrition Label**, choose a photo (or take one on a phone), and the app reads the per-100 g table and fills in the form.

1. **The reading happens in your browser.** The OCR models and their engine (about 30 MB) are downloaded from *your* server the first time, with the progress shown on the button, and kept by the browser afterwards; do that first scan on a fast connection. The photo is never uploaded anywhere, and nothing is fetched from another website.
2. **It fills only what it finds.** Carbohydrates, sugars, fat, saturated fat, protein, fiber and salt, plus vitamins and minerals in the same table (calcium, sodium, potassium, magnesium, iron, zinc, phosphorus, cholesterol, iodine, selenium, vitamins A, B6, B12, C, D, E, K, thiamin, riboflavin, niacin, folate, biotin) into *Additional Nutrients* with the unit as printed. Anything you had typed that the scan did not find is left alone.
3. **It would rather say nothing than guess.** It matches names to numbers by their *order* in the table (so a curved or tilted packet does not pair a name with the number on the wrong row), and it refuses, with a message, when the two lists cannot be matched with certainty or the answer contradicts itself (for example sugars larger than carbohydrate).
4. **You always review.** The notice lists what was filled and what was not found. *Show what the scanner read* shows the raw text, so a suspicious number can be checked against what the camera saw.

It copes with typical UK/EU layouts (per 100 g and per serving columns, "of which" sub-rows, rows for mono- and polyunsaturates that it ignores, `<0.5 g` values, units written in the row names such as `Fat (g)`, and the letter O read for zero). **Tips for a good scan:** put the whole table in the picture, hold the camera square to the packet, avoid glare and shadow across the table, and use a normal-sized photo. Expect it to be best on clear, flat labels and weaker on crumpled, curved or multilingual ones; it is tuned on a modest set of real packets, so always check the numbers before saving.

The reader is [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) PP-OCRv4 (official [RapidOCR](https://github.com/RapidAI/RapidOCR) ONNX files, checked by SHA-256) running on [onnxruntime-web](https://onnxruntime.ai/) (WebAssembly).

---

## Looking up a barcode

**Food Database → Add Food → Look up barcode** takes a photo of a packet's barcode, reads the stripes themselves (and, if that fails, the number printed under them with the same on-device text reader), and asks the free [Open Food Facts](https://world.openfoodfacts.org/) database for that product.

1. **Your browser asks Open Food Facts directly.** What they receive is the barcode, your internet address, and what every browser request carries: your browser's name and version (User-Agent) and the address of your FoodTracker site (the `Origin` header). No cookies and no referrer are sent. Your photo never leaves the device and nothing passes through your server.
2. **A wrong number is refused, not used.** A barcode's last digit is a checksum; a reading that fails it is rejected (when reading printed digits, one confusable character such as `S` for `5` is repaired). Stripes are read at any tilt, upside down or sideways, in a fraction of a second, with nothing to download. If the digits cannot be read you can type them.
3. **You confirm before anything is filled in.** A card shows the name, brand, countries, per-100 g values (`-` where the entry has none) and any vitamins and minerals. Impossible entries (sugars above carbohydrate, more than 100 g of macros in 100 g, no nutrition at all) cannot be used; suspicious ones (calories that do not match the macros, salt above 20 g) carry a warning. A product listed per 100 ml asks what 100 ml weighs, then is converted.
4. **The food remembers its barcode**, and the barcode is included in exports. Scanning a barcode you already have offers to open that food instead.

The data is entered by volunteers: always compare it with the packet. It is used under the Open Food Facts database licence (ODbL).

---

## Notes and typical weights on a food

Each food can carry a note (for example "tin of beans, drained") and any number of **typical weights**: *1 sausage* = 45 g, *1 tin* = 415 g, *whole pack* = 360 g. Add them in **Food Database → the food → Notes and typical weights**. When you log that food in the Diary, the note is shown and each typical weight is a button: tap *1 sausage · 45 g* to fill the amount, then change *How many* to 3 and the amount becomes 135 g by itself (a food with just one weight needs no tap at all). They are part of exports and imports.

---

## Try it on your own computer (5 minutes)

This runs the whole app on your computer so you can look around. It is plain HTTP on `localhost` and is for trying and developing, not for keeping real data on a server (see the next section for that).

**You need:** [Git](https://git-scm.com/), [Node.js](https://nodejs.org/) **24** (24.21.0 or later in the 24 line is accepted; the Docker images use 24.22.3, the version in `.nvmrc`, which `nvm install` reads), and [pnpm](https://pnpm.io/) 12.9.1 (`npm install -g pnpm@12.9.1`).

```bash
git clone <this repository's URL>
cd foodtracker-web          # the folder name the clone creates

pnpm install --frozen-lockfile      # installs exactly the versions in the lockfile
pnpm admin user add alice           # creates an account and prints a temporary password
pnpm dev                            # the app on http://127.0.0.1:5173
```

Open <http://127.0.0.1:5173>, sign in as `alice` with the printed password, and change the password in **Settings**. The data lives in `data/` (kept out of git).

To run it the way the server image does (the built client served by the server itself), use `pnpm build && pnpm start` and open <http://127.0.0.1:3000>.

> The project is deliberately careful about its dependencies (exact versions, a seven-day wait before a new release can be installed, install scripts blocked unless allowed by name). `--frozen-lockfile` keeps you on the audited set; please do not run `pnpm update` unless you mean to review what changes.

---

## Install it for real (self-hosting with Docker)

The production setup is a small hardened Docker container: the app serves HTTPS itself, stores everything in one SQLite file in a Docker volume, and is reachable only from the addresses you allow. It was built for a **Raspberry Pi** (arm64) behind a reverse proxy on a private network (the reference layout in [`DEPLOYMENT-CHECKLIST.md`](DEPLOYMENT-CHECKLIST.md#network-path)), but anything that runs Docker should do.

**What you need**
- A Linux machine with [Docker Engine and the Compose plugin](https://docs.docker.com/engine/install/) and Git (a Raspberry Pi 4 or 5 is plenty).
- An ordinary user account in the `docker` group (`sudo usermod -aG docker $USER`, then sign out and in again) to install and run it.
- Roughly 1 GB of memory for the container (the default limit; the largest import peaks at about 420 MB) and a few hundred MB of disk.
- A TLS certificate and key for the app (a self-signed one is fine for the first run).
- *Recommended:* a second machine as the front door (a reverse proxy such as Nginx with a real HTTPS name), on a private network such as [Tailscale](https://tailscale.com/). **The app is designed for a private network or VPN, not for the open internet.** There is no sign-up and logins are rate-limited, but it has not been hardened for public exposure.

The complete, ticked-off list lives in [`DEPLOYMENT-CHECKLIST.md`](DEPLOYMENT-CHECKLIST.md); this is the short route.

### 1. Get the code
Do this as the ordinary user who will run the app (a member of the `docker` group), not as root: `deploy.sh` updates the checkout with `git pull`, and the nightly backup runs as the checkout's owner.
```bash
sudo install -d -o "$USER" -g "$(id -gn)" /opt/foodtracker    # an empty folder that belongs to you
git clone <this repository's URL> /opt/foodtracker
cd /opt/foodtracker
```
Any folder you own works just as well (a folder in your home directory, for example); use it wherever this guide says `/opt/foodtracker`.

### 2. Make a certificate for the app
The container's user (id 10001) must be able to read the key.
```bash
sudo mkdir -p /etc/foodtracker/certs && cd /etc/foodtracker/certs
sudo openssl req -x509 -newkey rsa:3072 -nodes -days 365 \
  -keyout app.key -out app.crt -subj "/CN=foodtracker.lan" \
  -addext "subjectAltName=DNS:foodtracker.lan,IP:<the machine's LAN IP>"
sudo chown root:10001 app.key && sudo chmod 640 app.key
cd /opt/foodtracker
```
Put whatever name or IP you will actually use in the certificate. Remember its expiry date; after renewing it, run `docker compose restart app` (the app reads the certificate once, at start).

### 3. Configure
```bash
cp .env.example .env
nano .env
chmod 600 .env      # deploy.sh refuses a .env that other users can change
```
| Setting | Meaning |
|---|---|
| `PI_LAN_IP` | The machine's LAN address. The port is published on this address only, never on all interfaces. |
| `GATEWAY_IP` | The reverse proxy's LAN address: the only peer whose `X-Forwarded-For` header is believed. If people connect straight to the app with no proxy, set it to `none`. |
| `PUBLIC_ORIGIN` | Exactly what you type in the browser: scheme, host and port, no path, e.g. `https://food.example.ts.net` or `https://192.0.2.50:8443`. Logins and every change are refused if the browser's `Origin` differs. |
| `TLS_CERT_DIR` | The folder holding `app.crt` and `app.key` (mounted read-only). |
| `APP_PORT`, `MEM_LIMIT` | Optional: port (default 8443) and memory limit (default 1g). |

### 4. Build and start
```bash
./deploy.sh
```
It pulls the latest code and then, in this order, stops at the first problem with the running version left untouched:
1. checks every npm package against the advisory databases and their published hashes and signatures (`scripts/audit.sh`);
2. builds the image (the type check and the whole test suite run inside the build, so a broken commit cannot become an image);
3. scans the built image for known vulnerabilities with a pinned [Trivy](https://trivy.dev/) (`scripts/trivy.sh`; the first run downloads its database, a few hundred MB);
4. starts the container, waits for it to report healthy, and prints the one-line command to roll back to the previous version.

`./deploy.sh --scan-only` does the checks and the build without starting anything; `--no-scan` skips the checks (emergencies only). The first build on a Pi takes a few minutes.

### 5. Create the accounts
```bash
docker compose exec app node src/server/cli.ts user add alice     # prints a one-time temporary password
docker compose exec app node src/server/cli.ts user list
```
Give each person their name and temporary password; they change it in **Settings** after signing in.

### 6. Open it
Browse to your `PUBLIC_ORIGIN`. With a self-signed certificate your browser will warn once; accept it for a first look, then see the next step.

### 7. Put it behind a real front door (recommended)
[`deploy/nginx-foodtracker.conf`](deploy/nginx-foodtracker.conf) is a commented Nginx example: it listens only on the private-network address, terminates HTTPS with a trusted certificate (for a Tailscale name, `tailscale cert <name>`), allows imports of up to 21 MB, and forwards each client's real address so the login rate limit works per person. Then set `PUBLIC_ORIGIN` to the name people type, and `GATEWAY_IP` to the proxy's address, and apply the change with `./deploy.sh` (`docker compose restart` does not re-read `.env`, and a plain `docker compose up -d` would build an unchecked `dev` image instead). A trusted certificate also lets phones install the app properly (see below).

### 8. Lock down the host (recommended)
```bash
sudo scripts/install-units.sh firewall        # uses GATEWAY_IP (and APP_PORT) from your .env; or add --gateway <the proxy's LAN IP>
```
These `DOCKER-USER` rules let only the gateway reach the app and stop the container making outbound connections (the server never needs any: the barcode lookup is made by your browser). Name (DNS) lookups are blocked by the Compose file itself, firewall or not: the container's `/etc/resolv.conf` points at its own loopback (`deploy/container-resolv.conf`), so a lookup cannot reach Docker's resolver, which the firewall cannot see. The service runs as root, so the installer gives it a root-owned copy of `scripts/firewall.sh` at `/usr/local/sbin/foodtracker-firewall` rather than a file in your checkout; see the rules with `sudo /usr/local/sbin/foodtracker-firewall status`, and run the installer again if a `git pull` changes `scripts/firewall.sh`, or if you change `GATEWAY_IP` or `APP_PORT` in `.env` (the rules keep the values they were installed with; `deploy.sh` tells you in both cases). Check both rules from the checklist ("Check both rules") and reboot once to confirm they come back. Use this when you run a gateway; if people connect directly to the app, skip it (it would block them) and rely on your network's own protection.

### 9. Turn on backups
```bash
sudo scripts/install-units.sh backup --rsync user@nas:/backups/foodtracker
```
The nightly backup runs as the user who owns the checkout, not as root: that user must be in the `docker` group and have the SSH key for the destination. See [Backups](#backups) below. `scripts/install-units.sh` points the units at the checkout it is run from, so the repository can live anywhere (`--dir <folder>` names another one); `--dry-run` shows what it would write.

---

## Install it as an app on your phone or laptop

FoodTracker is a Progressive Web App, so there is nothing to download from an app store. Open your server's address in the browser and add it to your home screen:

| Device | How |
|---|---|
| **iPhone / iPad** (Safari) | Tap **Share** → **Add to Home Screen** |
| **Android** (Chrome) | Menu **⋮** → **Install app** (or **Add to Home screen**) |
| **Laptop** (Chrome, Edge) | Click the **install** icon at the right of the address bar |

It then opens full screen with its own icon. A few things to know:
- Browsers only enable installation and the offline shell on **trusted HTTPS**, so install it through your reverse proxy with a proper certificate rather than via the self-signed direct address.
- The app is **online-only**: there are no offline edits. Offline it shows a clear message instead of stale data.
- A home-screen icon only changes when you remove the shortcut and add it again.

---

## Using the app

**First time**
1. Sign in with the temporary password you were given and change it: **Settings → Change password**.
2. Add some foods: **Food Database → Add Food** (type the values, or **Scan Nutrition Label**), or bring your existing data in with **Settings → Import Data**.

**Every day**
1. On the **Diary** tab press the round **+** next to a meal, find a food or recipe, enter the grams and **Save**.
2. Repeat a meal with *Copy from yesterday*, or pull an old meal into today with *Copy to today*.
3. Check the **Nutrition** tab for the day's calories, macros and micronutrients. Use the arrows or **Today** to move between days.
4. Lost track of when you last ate something? **Find in Diary** (the magnifier).

**Now and then**
- **Recipes** (the **Recipes** link in the sidebar, or via Settings on a phone): build a dish once, then log it by weight.
- **Settings → Meal Categories**: reorder meals or add your own.
- **Settings → Export Data**: download a JSON copy of your own data whenever you like.
- **Settings → Sign out other devices** if a phone goes missing.

**Moving your data**
- *Export* → choose **Everything** (diary, foods, recipes, categories) or **Food Database & Recipes Only**.
- *Import Data* **adds and updates, and never deletes**. When the file and your data both contain an item, it is matched by id and then by name, and the file's version wins.
- The export file format is documented in [`docs/adr/0007-cross-platform-json-interchange.md`](docs/adr/0007-cross-platform-json-interchange.md) (this app's optional additions are in its last section, [Web app additions](docs/adr/0007-cross-platform-json-interchange.md#web-app-additions)); it is also what the older iPhone and Android versions of this project wrote, so their export files can be imported.

---

## Looking after it

### Accounts
```bash
docker compose exec app node src/server/cli.ts user add <name>               # new account, prints a temporary password
docker compose exec app node src/server/cli.ts user reset-password <name>    # new temporary password; signs the user out everywhere
docker compose exec app node src/server/cli.ts user list
docker compose exec app node src/server/cli.ts user remove <name> --yes      # deletes the account and ALL of its data
```
Usernames are lowercase letters, digits, `.`, `_` and `-`, up to 32 characters.

### Updating
```bash
cd /opt/foodtracker && ./deploy.sh
```
Each image is tagged with the git commit it was built from, so the previous version is still on the machine afterwards and **rolling back needs no rebuild**; `deploy.sh` prints the exact command.

`deploy.sh` runs the package checks and the image scan itself (see step 4). To run them on their own:
```bash
scripts/audit.sh      # npm advisories and package provenance, in a throwaway container of the pinned Node image (no Node needed on the machine)
scripts/trivy.sh      # the newest built image, with the pinned Trivy
```
`audit.sh` should end with `Both checks passed.`, and `trivy.sh` with `Trivy found nothing`.

### Backups
```bash
BACKUP_DIR=$HOME/foodtracker-backups scripts/backup.sh
```
makes a consistent copy of the database while the app is running (SQLite's own backup method, checked afterwards), keeps the newest 14, and, if `BACKUP_RSYNC_DEST` is set, copies each one **off the machine** over SSH. The nightly service runs as the user who owns your checkout (not root), so that user needs the SSH key for the destination. A restore brings accounts and passwords back exactly as they were in the backup. A backup that exists only on the same machine is lost with it, so set the destination, install the nightly timer (step 9 above) and **try a restore once**:
```bash
scripts/restore.sh <backup file>        # refuses anything that is not exactly a FoodTracker database; signs everyone out
```
A restore keeps what it replaced as a safety copy inside the volume, `/data/backups/before-restore-<time>.db`, so it needs free space there for about three times the database. To take a safety copy out (to undo a restore, say), or to delete them once you are happy:
```bash
docker compose exec app ls /data/backups
docker compose cp app:/data/backups/before-restore-<time>.db .
docker compose cp app:/data/backups/before-restore-<time>.db-wal .   # only if ls showed one: it holds the latest changes of a database that was damaged
docker compose exec app sh -c 'rm /data/backups/before-restore-*'
```
Everyone can also download their own data at any time with **Settings → Export Data**.

---

## Privacy and security

- **Your data stays with you.** One SQLite file on your server. No analytics, no third-party requests. The one exception is the barcode lookup, which only runs when you press it: your browser then contacts `world.openfoodfacts.org` (the only site the Content-Security-Policy allows). The label reader runs on your device.
- **Separate accounts, separate data.** Every row is tied to its owner and every relationship is checked against that owner (a database constraint, not only application code), so one account cannot read or reference another's data through the app. Automated tests call every API route and every data-access method as a second user and fail if they return or change anything of the first user's; tests show the checks are in place, they cannot prove there is no other way in.
- **Sign-in.** Passwords are hashed with Argon2id; failed logins are counted per username at each address (10 in 15 minutes), per address (20) and per username overall (100), whether or not the account exists, so someone guessing from another device does not lock you out of yours; sessions last 90 days with sliding expiry, are stored only as hashes, and live in a `__Host-` cookie (`HttpOnly; Secure; SameSite=Strict`). You can end every other session from Settings.
- **Web protections.** A strict Content-Security-Policy (no inline scripts or styles, `wasm-unsafe-eval` only for the label reader), an exact-`Origin` check on every change, JSON-only bodies with size limits, HSTS, and no state-changing GET requests.
- **A hardened container.** Debian 13 base images pinned by digest, non-root user, read-only filesystem, no Linux capabilities, `no-new-privileges`, a memory limit, one writable volume, the port published on one LAN address only, and optional firewall rules that stop the container reaching the internet.
- **Careful supply chain.** Exact dependency versions, a seven-day wait on new releases, install scripts denied by default, the package manager and base images pinned by hash, a build step with no network access, package checks and an image scan that gate every deploy, and vendored, hash-checked OCR models.
- **Reviewed, but not certified.** The code has had several automated and independent model-assisted security reviews (summarised in [`docs/SECURITY-REVIEWS.md`](docs/SECURITY-REVIEWS.md)), each finding was reproduced before it was fixed. None of this is a professional penetration test: keep it on a private network.

---

## How it is built

| Layer | Choice |
|---|---|
| Language | TypeScript 7 (strict). The server runs `.ts` files directly on **Node 24**: no build step for it. |
| Server | [Hono](https://hono.dev/) on Node's own HTTPS server, serving the API under `/api` and the built client from the same origin |
| Database | SQLite through [Drizzle ORM](https://orm.drizzle.team/) and [better-sqlite3](https://github.com/WiseLibs/better-sqlite3); hand-written SQL migrations applied at start-up |
| Passwords | Node's built-in Argon2id |
| Client | [React](https://react.dev/) 19 + [Vite](https://vite.dev/) 8, React Router, a hand-written service worker and manifest |
| Shared logic | `src/domain/`: pure TypeScript for nutrient maths, aggregation, import/export validation, the label reader's table logic and the barcode decoder, used by both server and browser |
| Label reading | PaddleOCR PP-OCRv4 models on onnxruntime-web (WebAssembly), in the browser |
| Tests | [Vitest](https://vitest.dev/) (about 1,000 tests: domain, API, isolation, deployment files, supply-chain checks) and [Playwright](https://playwright.dev/) (about 100 end-to-end tests against the real server at phone and laptop sizes) |
| Deployment | A multi-stage Dockerfile and Compose file, a deploy script gated on package checks and an image scan, and systemd units for the firewall and backups |

```
  src/domain/      pure logic shared by server and browser (and the label table reader)
  src/server/      the Hono app, auth, data-access layer, routes, import/export, admin CLI
  src/client/      the React app (pages, components, the in-browser OCR pipeline)
  drizzle/         the SQL migrations
  ocr-models/      the vendored, hash-pinned OCR models
  tests/           unit, API, deployment and end-to-end tests, plus real-label fixtures
  scripts/         deploy checks (audit, Trivy), firewall, backup, restore, the systemd installer, QA scripts
  deploy/          Nginx example and systemd units
```

---

## Development

```bash
pnpm install --frozen-lockfile
pnpm dev            # API on 127.0.0.1:3000 + Vite on 127.0.0.1:5173 (API proxied)
pnpm test           # the Vitest suite
pnpm test:e2e       # builds the client, then Playwright (phone + laptop) against the real server
pnpm screenshots    # retakes the screenshots in this README from the real app, with made-up demo data
pnpm typecheck      # four TypeScript projects: domain, server, client, tests
pnpm build          # production build of the client into dist/client
pnpm admin user add alice     # the admin CLI (uses ./data in development)
```

Developer notes, conventions and the reasoning behind them live in [`CLAUDE.md`](CLAUDE.md) (written for people and for AI coding assistants), and the decisions are recorded as architecture decision records in [`docs/adr/`](docs/adr/), starting with [`0009-web-version.md`](docs/adr/0009-web-version.md). Changing the database schema means hand-writing a numbered migration; the steps and the tests that guard them are in `CLAUDE.md` under "Data layer".

---

## Status and honest limitations

- The app is designed for a small home server (a Raspberry Pi is plenty) behind a reverse proxy on a private network (the reference layout in `DEPLOYMENT-CHECKLIST.md`). The firewall and backup steps are scripted and tested, but run their checks on your own machine (the checklist lists them) rather than assume them.
- **Label scanning** is the part to treat with most care. It is measured and tested on a modest collection of real packets and web nutrition tables (it reads the clear ones fully and correctly, refuses what it cannot match, and has never been observed giving a wrong number in that set), but a new layout can still fail or be refused. Always review the numbers. The first scan downloads about 30 MB (the button shows the progress); do it once on a fast connection, at home for example, and the browser keeps the files, so later scans work on any connection.
- **Barcode lookup** depends on Open Food Facts' volunteer data, which can be missing or wrong, so the confirmation card is there for you to compare with the packet. A barcode photo with glare across the digits can very occasionally be read as a different, valid number; the product name on the card shows it.
- **Online only.** No offline editing or sync queue; the app tells you when it cannot reach the server.
- **Meant for a private network.** Do not publish it to the open internet.
- **Browsers.** Tested in Chromium (desktop and mobile viewport) and used on a phone; Safari on iPhone is the least-tested combination for the label reader's speed and memory.
- Amounts are in **grams** (an older cups feature was removed from every screen).

If you find a label that will not scan, a layout bug, or a security issue, please open an issue. For a security problem, please report it privately instead, through the repository's **Security** tab ("Report a vulnerability"). If that option is not there, open an issue that only asks for a private way to send the details, without describing the problem.

---

## Documentation map

| Document | What it covers |
|---|---|
| [`DEPLOYMENT-CHECKLIST.md`](DEPLOYMENT-CHECKLIST.md) | The full self-hosting checklist: network path, certificates, hardening, firewall, backups |
| [`CLAUDE.md`](CLAUDE.md) | Developer guide to the web app: architecture, rules, notes for every part |
| [`docs/adr/`](docs/adr/) | Architecture decision records (import/export, label scanning, the web version, ...) |
| [`CONTEXT.md`](CONTEXT.md) | The shared vocabulary (Diary, MealEntry, Macro, NutrientFact, ...) |
| [`ocr-models/README.md`](ocr-models/README.md) | Where the OCR models come from and how they are verified |
| [`docs/SECURITY-REVIEWS.md`](docs/SECURITY-REVIEWS.md) | The independent security and supply-chain reviews, and how each finding was resolved |

---

## Acknowledgements

FoodTracker stands on excellent open-source work: [Hono](https://hono.dev/), [SQLite](https://www.sqlite.org/) and [better-sqlite3](https://github.com/WiseLibs/better-sqlite3), [Drizzle ORM](https://orm.drizzle.team/), [React](https://react.dev/), [Vite](https://vite.dev/), [Vitest](https://vitest.dev/), [Playwright](https://playwright.dev/), [onnxruntime-web](https://onnxruntime.ai/) (MIT), and the [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) PP-OCRv4 models as packaged by [RapidOCR](https://github.com/RapidAI/RapidOCR) (Apache-2.0; see `ocr-models/NOTICE`). The barcode lookup uses data from [Open Food Facts](https://world.openfoodfacts.org/), available under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/).

## Licence

[MIT](LICENSE). Third-party code the app serves to browsers, and its licences, are listed in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) (also served by the app as `/third-party-notices.txt`). The bundled OCR models are Apache-2.0 (see [`ocr-models/NOTICE`](ocr-models/NOTICE)). Data from Open Food Facts is under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/).
