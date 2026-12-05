# OCR models (label scanning)

The text-reading models used by the "Scan Nutrition Label" feature. They run in the user's browser through `onnxruntime-web`
and are served from this app's own origin (`vite-ocr-plugin.ts` copies them into the build); the photo never leaves the phone.

| File | What it is | SHA-256 |
|---|---|---|
| `ch_PP-OCRv4_det_infer.onnx` | PP-OCRv4 text **detection** (finds where the text is) | `d2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9` |
| `ch_PP-OCRv4_rec_infer.onnx` | PP-OCRv4 text **recognition** (reads each piece of text) | `48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b` |
| `ch_PP-OCRv4_rec_dict.txt` | the recognition model's character list (26,249 bytes), taken from the model's own embedded `character` metadata | `28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7` |

`SHA256SUMS` lists the same hashes; `tests/deploy/ocr-models.test.ts` fails if a file changes, and checks that the dictionary
equals the one embedded in the recognition model.

## Where they come from, and why these exact files

- **Trained by** the PaddleOCR project (Baidu), converted to ONNX by the **RapidOCR** project (RapidAI).
- **Taken from** the official wheel `rapidocr_onnxruntime-1.4.4-py3-none-any.whl` (uploaded to PyPI 2025-01-17, wheel SHA-256
  `971d7d5f223a7a808662229df1ef69893809d8457d834e6373d3854bc1782cbf`, checked against the hash PyPI publishes), path
  `rapidocr_onnxruntime/models/`.
- **Cross-checked:** the detection and recognition files are byte-identical in every RapidOCR wheel from 1.3.7 (2023-09) to 1.4.4
  (2025-01), and identical to the copies in RapidOCR's Hugging Face repository (`SWHL/RapidOCR`, folder `PP-OCRv4`, whose LFS
  object ids are these SHA-256 values).
- **Deliberately NOT used:** the copies inside the npm package `@gutenye/ocr-models`. They are not the official files: the
  detection model differs by one byte (its declared operator-set version, 11 instead of 12) and the recognition model was re-saved
  without its metadata. They behaved the same on test photos, but their origin could not be traced, so they were rejected.

To update the models: take the new files from a RapidOCR release the same way, update the hashes in `SHA256SUMS`, this file and the
test, and re-run the scan tests on real photos (the pairing logic was tuned on this model's output).

## Licence

PaddleOCR and RapidOCR are published under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). The model files
are redistributed unchanged. See `NOTICE`.
