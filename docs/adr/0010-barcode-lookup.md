# 0010 - Barcode lookup from Open Food Facts (web)

Status: accepted 2026-11-05 (web version only).

## Decision

Add Food can fill a new food from [Open Food Facts](https://world.openfoodfacts.org/) (OFF) by barcode. The photo of the barcode is read in the browser: first the stripes are decoded (a small pure-TypeScript EAN-13/UPC-A/EAN-8 decoder), then, if that fails, the printed digits are read by the existing on-device OCR; either way the barcode's check digit must pass, and the **browser** requests `GET /api/v2/product/<barcode>` from OFF directly.

## Why the browser, not the server

OFF's product endpoint allows any origin (CORS `*`), so nothing needs to pass through the Pi; no outbound firewall exception is needed, and OFF's rate limit is per person's address, not shared by every user of the server.

## Consequences

- **Privacy changes from ADR 0008/0009:** the barcode, the person's internet address, the browser's User-Agent and the app's own address (the `Origin` header, which a cross-origin request always carries; it cannot be removed while the browser calls OFF directly) are now sent to OFF, only when the person presses the button. No cookies and no `Referer`. The photo is still never uploaded.
- **CSP:** `connect-src` gains exactly `https://world.openfoodfacts.org`.
- **Data quality:** OFF is volunteer-entered. Every value is shown for confirmation; impossible values block use, suspicious ones warn; only `_100g` fields are read; per-100 ml needs the weight of 100 ml.
- **Storage:** `food_item.barcode` (optional), exported and imported as the optional key `barcode` (an additive change to the ADR 0007 format; the native apps ignore unknown keys).
- **Licence:** ODbL; attribution in the card and README.
- Rejected for this step: text search (later, server-side proxy because search-a-licious has no CORS), AI reading of photos (separate decision), CoFID.

## Amendment 2026-11-10 (independent review, docs/history/SECURITY-SCAN-2026-11-10.md)

- **A check digit does not make a reading right**: it passes by chance one time in ten for an EAN-8 and for two-digit errors. The stripe decoder therefore (a) requires a blank margin of 5 modules on both sides, (b) needs two different scan lines at one angle to read the same number, (c) reads an EAN-8 only after every angle found no EAN-13/UPC-A. The confirmation card (name, brand, barcode) remains the last guard: the person compares it with the packet.
- **Liquids**: Open Food Facts documents `nutrition_data_per` as only "100g" or "serving" and stores a drink's per-100 ml values in the `_100g` fields. A product is treated as per 100 ml when its `quantity` (or `product_quantity_unit` / `serving_quantity_unit`) is a volume, and the person then enters what 100 ml weighs. Not detected: a liquid with no quantity recorded.
- The barcode saved is the one looked up, never the text in the answer; numbers in the answer must be plain decimals; impossible single values (above 100 g in 100 g, above 910 kcal) block "Use these values".
