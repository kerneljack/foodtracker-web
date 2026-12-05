// Reading barcode stripes from pixels. The pictures are drawn here from the barcode's own encoding (tilted, blurred, upside down,
// sideways, low contrast), so the test knows exactly what is in them; the check digit is what stands between a damaged picture and a wrong number.
import { describe, expect, it } from 'vitest';
import { decodeRuns, findBarcodeInGray, scanAtAngle } from '../../src/domain/index.ts';

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const R = L.map((c) => [...c].map((b) => (b === '1' ? '0' : '1')).join(''));
// G is R written backwards; these three well-known entries are written out so a mistake in the rule shows up
const G = R.map((c) => [...c].reverse().join(''));
const KNOWN = { L0: '0001101', G0: '0100111', R0: '1110010', G9: '0010111' };
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

function modulesOf(digits: string): string {
  if (digits.length === 8) {
    return `101${[...digits.slice(0, 4)].map((d) => L[+d]).join('')}01010${[...digits.slice(4)].map((d) => R[+d]).join('')}101`;
  }
  const parity = PARITY[+digits[0]!]!;
  const left = [...digits.slice(1, 7)].map((d, i) => (parity[i] === 'L' ? L : G)[+d]).join('');
  return `101${left}01010${[...digits.slice(7)].map((d) => R[+d]).join('')}101`;
}

interface Look {
  module?: number; // pixels per module
  degrees?: number;
  blur?: number; // box-blur radius
  contrast?: number; // 0..1: how far the bars are from the paper
  height?: number;
  noise?: number;
}

/** A photo-like grey picture of the barcode: white paper, tilted by `degrees` (clockwise), optional blur and noise. */
function picture(modules: string, look: Look = {}): { gray: Uint8Array; width: number; height: number } {
  const m = look.module ?? 3;
  const barH = look.height ?? 90;
  const quiet = 12 * m;
  const bw = modules.length * m + 2 * quiet;
  const bh = barH + 2 * 30;
  const rad = ((look.degrees ?? 0) * Math.PI) / 180;
  const width = Math.ceil(Math.abs(bw * Math.cos(rad)) + Math.abs(bh * Math.sin(rad))) + 20;
  const height = Math.ceil(Math.abs(bw * Math.sin(rad)) + Math.abs(bh * Math.cos(rad))) + 20;
  const contrast = look.contrast ?? 1;
  const dark = 230 - 200 * contrast;
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const raw = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x - width / 2;
      const py = y - height / 2;
      const u = px * Math.cos(rad) + py * Math.sin(rad) + bw / 2;
      const v = -px * Math.sin(rad) + py * Math.cos(rad) + bh / 2;
      let value = 230;
      if (u >= quiet && u < bw - quiet && v >= 30 && v < 30 + barH && modules[Math.floor((u - quiet) / m)] === '1') value = dark;
      raw[y * width + x] = value + (look.noise ? (rand() - 0.5) * look.noise : 0);
    }
  }
  const r = look.blur ?? 0;
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let n = 0;
      for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
        const xx = x + i;
        const yy = y + j;
        if (xx >= 0 && yy >= 0 && xx < width && yy < height) {
          sum += raw[yy * width + xx]!;
          n++;
        }
      }
      gray[y * width + x] = Math.max(0, Math.min(255, Math.round(sum / n)));
    }
  }
  return { gray, width, height };
}

const read = (digits: string, look?: Look) => {
  const p = picture(modulesOf(digits), look);
  return findBarcodeInGray(p.gray, p.width, p.height);
};

describe('reading barcode stripes', () => {
  it('uses the standard digit codes', () => {
    expect([L[0], G[0], R[0], G[9]]).toEqual([KNOWN.L0, KNOWN.G0, KNOWN.R0, KNOWN.G9]);
  });

  it('reads EAN-13, UPC-A (as 13 digits with a leading 0) and EAN-8', () => {
    expect(read('7622210448101')).toBe('7622210448101');
    expect(read('5017689065690')).toBe('5017689065690');
    expect(read('0078895300017')).toBe('0078895300017');
    expect(read('49645309')).toBe('49645309');
  });

  it('reads a tilted, blurred, upside-down or sideways barcode', () => {
    expect(read('7622210448101', { degrees: 9 })).toBe('7622210448101');
    expect(read('7622210448101', { degrees: -14, blur: 1 })).toBe('7622210448101');
    expect(read('7622210448101', { degrees: 180 })).toBe('7622210448101');
    expect(read('5000157024886', { degrees: 90 })).toBe('5000157024886');
    expect(read('5000157024886', { degrees: 63, module: 4 })).toBe('5000157024886');
  });

  it('copes with low contrast, noise and small stripes', () => {
    expect(read('7622210448101', { contrast: 0.5, noise: 30, blur: 1 })).toBe('7622210448101');
    expect(read('7622210448101', { module: 2, blur: 0 })).toBe('7622210448101');
  });

  it('reads the run lengths measured along a scan line of a real photo (a Cadbury bar, tilted, on foil)', () => {
    // pixels: light runs and dark runs as they came out of the photo, uneven because the foil is curved
    const line = 'D84 L96 D8 L6 D7 L6 D6 L6 D26 L13 D13 L6 D13 L13 D6 L14 D12 L13 D14 L6 D14 L14 D13 L13 D6 L7 D6 L14 D21 L7 D6 L7 D6 L7 D7 L7 D20 L14 D7 L7 D20 L14 D6 L14 D6 L21 D16 L13 D14 L7 D20 L13 D7 L7 D15 L13 D15 L7 D6 L8 D7 L111 D7 L21 D16';
    const widths = line.split(' ').map((run) => Number(run.slice(1)));
    expect(decodeRuns(widths, true)).toBe('7622210448101');
    widths[20] = widths[20]! + 12; // one bar printed too wide: a different digit pattern, so the check digit must refuse it
    expect(decodeRuns(widths, true)).toBeNull();
  });

  it('never reads a stretch of a longer barcode as an EAN-8 (clean pictures, tilted past the scan angles)', () => {
    // the pictures the independent review used: before a blank margin was required these read as 75125127 / 91285270 / 29250707
    const cases: [string, Look][] = [
      ['0597512512713', { degrees: 25, module: 3, height: 120 }],
      ['0912822706520', { degrees: 25, module: 3, height: 120 }],
      ['0612925070718', { degrees: 20, module: 2, height: 60 }],
    ];
    for (const [digits, look] of cases) {
      const found = read(digits, look);
      expect(found === null || found === digits, `${digits} read as ${found}`).toBe(true);
    }
  });

  it('needs a blank margin on both sides of the guards (run level)', () => {
    // a perfect EAN-8 (49645309) as run lengths, 6 px per module, with and without margins
    const mods = modulesOf('49645309');
    const runs: number[] = [];
    let n = 1;
    for (let i = 1; i < mods.length; i++) {
      if (mods[i] === mods[i - 1]) n++;
      else {
        runs.push(n * 6);
        n = 1;
      }
    }
    runs.push(n * 6);
    expect(decodeRuns([60, ...runs, 60], false, true)).toBe('49645309'); // light margins, then dark..dark
    expect(decodeRuns(runs, true, true)).toBeNull(); // starts and ends on the bars: no margin
    expect(decodeRuns([12, ...runs, 60], false, true)).toBeNull(); // margin of 2 modules on the left
    expect(decodeRuns([60, ...runs, 12], false, true)).toBeNull(); // and on the right
  });

  it('reads an EAN-8 only when asked to, and only when two scan lines agree', () => {
    const tall = picture(modulesOf('49645309'), { module: 3, height: 60 });
    expect(scanAtAngle(tall.gray, tall.width, tall.height, 0, false)).toBeNull();
    expect(scanAtAngle(tall.gray, tall.width, tall.height, 0, true)).toBe('49645309');
    // bars `barRows` pixels tall at row 10: scan lines are 7 px apart, so a 2-px strip is crossed by one line only
    const strip = (barRows: number) => {
      const modules = modulesOf('5000157024886');
      const width = modules.length * 3 + 80;
      const height = 40;
      const gray = new Uint8Array(width * height).fill(230);
      for (let y = 10; y < 10 + barRows; y++) for (let x = 0; x < modules.length * 3; x++) if (modules[Math.floor(x / 3)] === '1') gray[y * width + 40 + x] = 30;
      return scanAtAngle(gray, width, height, 0, false);
    };
    expect(strip(2)).toBeNull(); // one line read it: not enough
    expect(strip(12)).toBe('5000157024886'); // two lines or more agree
  });

  it('returns nothing for random pixel noise, large or small', () => {
    for (const [width, height, seed] of [[2000, 1500, 1], [2000, 1500, 2], [800, 600, 3], [400, 300, 4]] as const) {
      let s = seed * 7919;
      const gray = new Uint8Array(width * height).map(() => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) % 256);
      expect(findBarcodeInGray(gray, width, height), `noise ${width}x${height} seed ${seed}`).toBeNull();
    }
  }, 120_000);

  it('needs a blank margin: a barcode cropped right to its guards is not read', () => {
    const digits = '5000157024886';
    const m = 3;
    const modules = modulesOf(digits);
    const width = modules.length * m; // no quiet zone at all
    const height = 60;
    const gray = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) gray[y * width + x] = modules[Math.floor(x / m)] === '1' ? 30 : 230;
    expect(findBarcodeInGray(gray, width, height)).toBeNull();
  });

  it('copes with pictures of odd shapes without reading outside them', () => {
    for (const [width, height] of [[1, 500], [500, 1], [2, 2], [3000, 3], [5, 3000]] as const) {
      expect(findBarcodeInGray(new Uint8Array(width * height).fill(128), width, height)).toBeNull();
    }
  });

  it('never returns a number whose check digit fails', () => {
    expect(read('7622210448102')).toBeNull(); // drawn with a wrong last digit
    expect(read('5000157024887', { degrees: 5 })).toBeNull();
  });

  it('returns nothing for a picture with no barcode in it', () => {
    const width = 300;
    const height = 200;
    let seed = 3;
    const gray = new Uint8Array(width * height).map(() => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 256);
    expect(findBarcodeInGray(gray, width, height)).toBeNull();
    expect(findBarcodeInGray(new Uint8Array(width * height).fill(200), width, height)).toBeNull();
  });
});
