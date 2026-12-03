// The OCR models are vendored binary files that decide what the label scanner "reads". These tests pin them: a changed or
// swapped file fails here (see ocr-models/README.md for where the official files come from).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sha256 = (file: string) => createHash('sha256').update(readFileSync(`ocr-models/${file}`)).digest('hex');
const PINNED: Record<string, string> = {
  'ch_PP-OCRv4_det_infer.onnx': 'd2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9',
  'ch_PP-OCRv4_rec_infer.onnx': '48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b',
  'ch_PP-OCRv4_rec_dict.txt': '28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7',
};

describe('ocr-models', () => {
  it('every vendored file has exactly the pinned SHA-256 (the official RapidOCR files)', () => {
    for (const [file, hash] of Object.entries(PINNED)) expect(sha256(file), file).toBe(hash);
  });

  it('SHA256SUMS lists the same hashes', () => {
    const listed = Object.fromEntries(
      readFileSync('ocr-models/SHA256SUMS', 'utf8')
        .trim()
        .split('\n')
        .map((line) => {
          const [hash, file] = line.split(/\s+/);
          return [file, hash];
        }),
    );
    expect(listed).toEqual(PINNED);
  });

  it('the README states the same hashes, so the documentation cannot drift from the files', () => {
    const readme = readFileSync('ocr-models/README.md', 'utf8');
    for (const hash of Object.values(PINNED)) expect(readme).toContain(hash);
  });

  it('the dictionary is exactly the character list embedded in the recognition model', () => {
    const model = readFileSync('ocr-models/ch_PP-OCRv4_rec_infer.onnx');
    const key = model.indexOf('character');
    expect(key).toBeGreaterThan(0);
    // ONNX metadata_props entry: key "character", then tag 0x12, a varint length, the value
    let at = key + 'character'.length;
    expect(model[at]).toBe(0x12);
    at++;
    let length = 0;
    let shift = 0;
    for (;;) {
      const byte = model[at++] as number;
      length |= (byte & 0x7f) << shift;
      shift += 7;
      if (!(byte & 0x80)) break;
    }
    expect(model.subarray(at, at + length).equals(readFileSync('ocr-models/ch_PP-OCRv4_rec_dict.txt'))).toBe(true);
  });

  it('keeps the licence notice next to the models', () => {
    const notice = readFileSync('ocr-models/NOTICE', 'utf8');
    expect(notice).toContain('Apache License, Version 2.0');
    expect(notice).toContain('PaddleOCR');
    expect(notice).toContain('RapidOCR');
  });
});
