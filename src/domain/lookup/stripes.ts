// Reading the STRIPES of an EAN-13 / UPC-A / EAN-8 barcode from a grey-scale photo: scan lines are sampled across the picture at many
// angles, each is cut into dark and light runs, and the runs are matched against the barcode's digit patterns. A reading counts only if
// the barcode's own check digit passes and the barcode has a blank margin on both sides and two scan lines agree. A check digit alone is
// not proof (it passes by chance one time in ten for an EAN-8), so a damaged picture usually gives nothing, but the person still compares
// the confirmation card with the packet (docs/adr/0010, amendment 2026-11-10). Pure: no DOM, takes pixels.
import { isValidBarcode } from './barcode.ts';

const L_BITS = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'] as const;
const R_BITS = L_BITS.map((bits) => [...bits].map((bit) => (bit === '1' ? '0' : '1')).join(''));
const G_BITS = R_BITS.map((bits) => [...bits].reverse().join('')); // G is R written backwards
/** which of L/G each of the six left digits uses, by the number's first digit */
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'] as const;

const MAX_DIGIT_ERROR = 1.5; // summed deviation, in modules, over a digit's four runs

function runPatterns(bitsTable: readonly string[]): number[][] {
  return bitsTable.map((bits) => {
    const out: number[] = [];
    let n = 1;
    for (let i = 1; i < bits.length; i++) {
      if (bits[i] === bits[i - 1]) n++;
      else {
        out.push(n);
        n = 1;
      }
    }
    out.push(n);
    return out;
  });
}
const L_RUNS = runPatterns(L_BITS);
const G_RUNS = runPatterns(G_BITS);
const R_RUNS = runPatterns(R_BITS);

/**
 * The digit whose pattern the four runs at `at` match best, each digit measured against its OWN width (a photo of a curved or tilted
 * packet stretches the barcode unevenly, so one module size for the whole barcode would drift). Left digits (L/G) are four runs starting
 * with a space; right digits (R) four runs starting with a bar: a digit never merges with its neighbour's runs.
 */
function closest(widths: number[], at: number, m: number, tables: readonly (readonly number[][])[]): { digit: number; table: number } | null {
  const total = widths[at]! + widths[at + 1]! + widths[at + 2]! + widths[at + 3]!;
  const unit = total / 7;
  if (unit < 0.55 * m || unit > 1.8 * m) return null;
  let result: { digit: number; table: number; error: number } | null = null;
  for (let t = 0; t < tables.length; t++) {
    for (let d = 0; d < 10; d++) {
      const pattern = tables[t]![d]!;
      let error = 0;
      for (let k = 0; k < 4; k++) error += Math.abs(widths[at + k]! / unit - pattern[k]!);
      if (result === null || error < result.error) result = { digit: d, table: t, error };
    }
  }
  return result !== null && result.error <= MAX_DIGIT_ERROR ? result : null;
}

/** Decodes a barcode whose first run (index `s`) is a dark bar; `side` is 6 (EAN-13/UPC-A) or 4 (EAN-8) digits per half. */
function decodeAt(widths: number[], s: number, side: 6 | 4): string | null {
  const need = 3 + 4 * side + 5 + 4 * side + 3; // 59 or 43 runs: start guard, left digits, centre, right digits, end guard
  if (s + need > widths.length) return null;
  const guardOk = (at: number) => {
    const a = widths[at]!;
    const b = widths[at + 1]!;
    const c = widths[at + 2]!;
    return Math.max(a, b, c) <= 2.5 * Math.min(a, b, c);
  };
  if (!guardOk(s) || !guardOk(s + need - 3)) return null;
  const m = (widths[s]! + widths[s + 1]! + widths[s + 2]!) / 3;
  if (!(m >= 1)) return null;
  // A real barcode has a blank margin (at least 5 modules here; the standard asks for 9 or more) on both sides. Without this a stretch of a
  // longer barcode, or of noise, that merely looks like guards and digits is read as an EAN-8 (it passes its check digit one time in ten).
  if (s < 1 || s + need >= widths.length || widths[s - 1]! < 5 * m || widths[s + need]! < 5 * m) return null;
  const mid = s + 3 + 4 * side;
  for (let k = 0; k < 5; k++) if (widths[mid + k]! < 0.4 * m || widths[mid + k]! > 2.2 * m) return null;
  let sum = 0;
  for (let i = s; i < s + need; i++) sum += widths[i]!;
  const modules = side === 6 ? 95 : 67;
  if (Math.abs(sum / m - modules) > 0.2 * modules) return null;
  const left: { digit: number; table: number }[] = [];
  for (let i = 0; i < side; i++) {
    const hit = closest(widths, s + 3 + 4 * i, m, side === 6 ? [L_RUNS, G_RUNS] : [L_RUNS]);
    if (!hit) return null;
    left.push(hit);
  }
  const right: number[] = [];
  for (let i = 0; i < side; i++) {
    const hit = closest(widths, mid + 5 + 4 * i, m, [R_RUNS]);
    if (!hit) return null;
    right.push(hit.digit);
  }
  let digits: string;
  if (side === 6) {
    const parity = left.map((h) => (h.table === 0 ? 'L' : 'G')).join('');
    const first = PARITY.indexOf(parity as (typeof PARITY)[number]);
    if (first < 0) return null;
    digits = `${first}${left.map((h) => h.digit).join('')}${right.join('')}`;
  } else {
    digits = `${left.map((h) => h.digit).join('')}${right.join('')}`;
  }
  return isValidBarcode(digits) ? digits : null;
}

/** The barcode in a line of dark/light run lengths (`firstDark`: the first run is a bar), read either way round. */
export function decodeRuns(widths: number[], firstDark: boolean, allowEan8 = false): string | null {
  const attempt = (w: number[], dark0: boolean): string | null => {
    for (let s = dark0 ? 0 : 1; s <= w.length - 43; s += 2) {
      const a = decodeAt(w, s, 6) ?? (allowEan8 ? decodeAt(w, s, 4) : null);
      if (a) return a;
    }
    return null;
  };
  const forward = attempt(widths, firstDark);
  if (forward) return forward;
  const lastIsDark = (widths.length - 1) % 2 === 0 ? firstDark : !firstDark;
  return attempt([...widths].reverse(), lastIsDark);
}

/** Cuts a line of grey samples into runs with a threshold that follows the local brightness. */
function runsOfLine(samples: Float32Array, n: number): { widths: number[]; firstDark: boolean } | null {
  const block = 64;
  const blocks = Math.ceil(n / block);
  const thr = new Float32Array(blocks).fill(Number.NaN);
  for (let b = 0; b < blocks; b++) {
    let lo = 255;
    let hi = 0;
    const from = Math.max(0, (b - 1) * block);
    const to = Math.min(n, (b + 1) * block);
    for (let i = from; i < to; i++) {
      const v = samples[i]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (hi - lo >= 50) thr[b] = (lo + hi) / 2;
  }
  const widths: number[] = [];
  let firstDark = false;
  let current: boolean | null = null;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const b = Math.floor(i / block);
    const t1 = thr[b]!;
    const t0 = b > 0 ? thr[b - 1]! : Number.NaN;
    const t = Number.isNaN(t1) ? t0 : Number.isNaN(t0) ? t1 : (t0 + t1) / 2;
    const isDark = !Number.isNaN(t) && samples[i]! < t;
    if (current === null) {
      current = isDark;
      firstDark = isDark;
      count = 1;
    } else if (isDark === current) count++;
    else {
      widths.push(count);
      current = isDark;
      count = 1;
    }
  }
  if (current !== null) widths.push(count);
  return widths.length >= 40 ? { widths, firstDark } : null;
}

/** every scan angle in degrees, nearest to level first (a barcode held sideways is found last) */
export const SCAN_ANGLES: readonly number[] = (() => {
  const angles: number[] = [0];
  for (let a = 3; a < 90; a += 3) angles.push(a, -a);
  return angles;
})();

const STEP = 0.5; // pixels between samples along a scan line
const SPACING = 7; // pixels between scan lines

/**
 * Scans the picture along lines at one angle. A barcode counts only when two different scan lines read the same number (a stray stretch of
 * noise or glare rarely does that twice). EAN-8 is read only when `allowEan8` is set: callers scan every angle for EAN-13 / UPC-A first.
 */
export function scanAtAngle(gray: Uint8Array | Uint8ClampedArray, width: number, height: number, degrees: number, allowEan8 = false): string | null {
  const rad = (degrees * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const nx = -dy;
  const ny = dx;
  const cx = width / 2;
  const cy = height / 2;
  const reach = Math.hypot(width, height) / 2;
  const samples = new Float32Array(Math.ceil((2 * reach) / STEP) + 2);
  const at = (x: number, y: number) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const i = y0 * width + x0;
    return (gray[i]! * (1 - fx) + gray[i + 1]! * fx) * (1 - fy) + (gray[i + width]! * (1 - fx) + gray[i + width + 1]! * fx) * fy;
  };
  let seen: string | null = null; // the first number a line read at this angle, waiting for a second line to agree
  for (let p = -reach; p <= reach; p += SPACING) {
    const ox = cx + nx * p;
    const oy = cy + ny * p;
    // only the part of the line inside the picture is sampled
    let from = -reach;
    let to = reach;
    for (const [o, d, size] of [[ox, dx, width - 1], [oy, dy, height - 1]] as const) {
      if (Math.abs(d) < 1e-9) {
        if (o < 0 || o >= size) to = from - 1; // parallel to this edge and outside it
      } else {
        const a = (0 - o) / d;
        const b = (size - o) / d;
        from = Math.max(from, Math.min(a, b));
        to = Math.min(to, Math.max(a, b));
      }
    }
    let n = 0;
    for (let t = from; t < to; t += STEP) samples[n++] = at(ox + dx * t, oy + dy * t);
    if (n < 200) continue;
    const runs = runsOfLine(samples, n);
    if (!runs) continue;
    const found = decodeRuns(runs.widths, runs.firstDark, allowEan8);
    if (found === null) continue;
    if (seen === found) return found;
    if (seen === null) seen = found;
  }
  return null;
}

/** The barcode in a grey-scale picture (all angles; EAN-13 / UPC-A first, an EAN-8 only if there is none), or null. */
export function findBarcodeInGray(gray: Uint8Array | Uint8ClampedArray, width: number, height: number): string | null {
  for (const allowEan8 of [false, true]) {
    for (const angle of SCAN_ANGLES) {
      const found = scanAtAngle(gray, width, height, angle, allowEan8);
      if (found) return found;
    }
  }
  return null;
}
