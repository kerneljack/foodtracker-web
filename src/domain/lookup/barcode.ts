// Barcode numbers: the check digit, and finding a barcode in the text an OCR read off a photo (the digits printed under the stripes).
// The last digit of an EAN-13, EAN-8 or UPC-A is a checksum of the others, so ANY single misread digit is detected: a number that passes
// the check is, to a very high degree of certainty, the number that is printed. That is what lets a noisy reading be used at all.
import type { OcrBox } from '../ocr/types.ts';

/** The lengths a retail product barcode has: EAN-8, UPC-A (12) and EAN-13. */
const LENGTHS = new Set([8, 12, 13]);

/** The GS1 check: the digits before the last, weighted 3, 1, 3, 1 ... from the right, must sum with the last digit to a multiple of ten. */
export function checkDigitOk(digits: string): boolean {
  if (!/^\d+$/.test(digits) || digits.length < 2) return false;
  const payload = digits.slice(0, -1);
  let sum = 0;
  for (let i = 0; i < payload.length; i++) sum += Number(payload[payload.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

/** True for an EAN-13, EAN-8 or UPC-A whose check digit is right. */
export function isValidBarcode(text: string): boolean {
  return /^\d+$/.test(text) && LENGTHS.has(text.length) && checkDigitOk(text);
}

/** What a typed barcode is wrong with, in words, or null when it is fine (so the box can say so while the person types). */
export function barcodeProblem(text: string): string | null {
  const digits = text.replace(/[\s-]/g, '');
  if (digits === '') return 'Type the digits printed under the barcode.';
  if (!/^\d+$/.test(digits)) return 'A barcode is made of digits only.';
  if (!LENGTHS.has(digits.length)) return `A barcode has 8, 12 or 13 digits (this has ${digits.length}).`;
  if (!checkDigitOk(digits)) return 'The last digit does not match the others: check the number again.';
  return null;
}

/** The form Open Food Facts stores: a 12-digit UPC-A is its EAN-13 with a leading zero. EAN-13 and EAN-8 are kept as they are. */
export function normalizeBarcode(text: string): string {
  const digits = text.replace(/[\s-]/g, '');
  return digits.length === 12 ? `0${digits}` : digits;
}

/** Characters an OCR commonly returns for a digit; a repair is accepted only when at most one is used and the check digit then passes. */
const CONFUSED: Record<string, string> = { s: '5', S: '5', O: '0', o: '0', l: '1', I: '1', '|': '1', B: '8', Z: '2', z: '2' };

/** Every valid barcode found in a piece of text, longest first, in order of appearance. Handles groups ("5 017689 065690"), stray
 *  quotes and dots, and one confused character ("s017689065690"). */
export function barcodesInText(text: string): string[] {
  const found: string[] = [];
  const runs = text.match(/(?:[0-9sSOolIB|Zz][ "'.’]?){8,16}/g) ?? [];
  for (const run of runs) {
    const cleaned = run.replace(/[ "'.’]/g, '');
    const taken: [number, number][] = []; // a longer barcode is not also read as a shorter one inside it
    for (const length of [13, 12, 8]) {
      for (let start = 0; start + length <= cleaned.length; start++) {
        if (taken.some(([from, to]) => start < to && start + length > from)) continue;
        const window = cleaned.slice(start, start + length);
        let repairs = 0;
        const digits = [...window].map((ch) => {
          if (/\d/.test(ch)) return ch;
          repairs++;
          return CONFUSED[ch] ?? '?';
        });
        const candidate = digits.join('');
        if (repairs <= 1 && isValidBarcode(candidate)) {
          taken.push([start, start + length]);
          if (!found.includes(candidate)) found.push(candidate);
        }
      }
    }
  }
  return found;
}

/**
 * The barcode in a photo, from the text boxes the reader found: each box alone, and runs of neighbouring boxes on the same line (the digits
 * under a barcode are printed in groups the reader may split). The first valid one wins; null when there is none.
 */
export function barcodeFromBoxes(boxes: readonly OcrBox[]): string | null {
  const pieces = boxes.filter((b) => b.text.trim() !== '').map((b) => ({ ...b, cy: (b.y0 + b.y1) / 2, h: b.y1 - b.y0 }));
  const candidates: string[] = [];
  for (const piece of pieces) candidates.push(piece.text);
  // runs of neighbours on one line, left to right
  const sorted = [...pieces].sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
  for (const first of sorted) {
    const line = sorted.filter((b) => Math.abs(b.cy - first.cy) < 0.6 * Math.max(first.h, b.h)).sort((a, b) => a.x0 - b.x0);
    if (line[0] !== first) continue; // one pass per line
    for (let from = 0; from < line.length; from++) for (let to = from + 2; to <= Math.min(line.length, from + 4); to++) candidates.push(line.slice(from, to).map((b) => b.text).join(' '));
  }
  for (const text of candidates) {
    const [barcode] = barcodesInText(text);
    if (barcode) return barcode;
  }
  return null;
}
