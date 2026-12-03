// Label scanning (v3, docs/adr/0008 "Web version"): read a photographed nutrition label in the BROWSER. The photo never leaves the
// phone, and nothing is loaded from another site: the runtime (onnxruntime-web, WebAssembly), the two PaddleOCR models and their
// character list are served from /ocr/<id>/ on this server (see vite-ocr-plugin.ts). The runtime is imported lazily, so none of
// this is part of the app's first download.
//
// Pipeline, per attempt: shrink the photo to a detection size -> the DETECTION model marks where text is -> boxes around the text
// (src/domain/ocr/detection.ts) -> each box is cropped from the full-size photo and the RECOGNITION model reads it
// (src/domain/ocr/recognition.ts) -> parseLabelTable pairs the nutrient names with the per-100g amounts (src/domain/ocr/labelTable.ts).
// Measured on real packet photos, a larger detection size reads more labels, and a result that does not add up is refused, so
// the attempts go 1536 px, then 1920, then 1280, and the first answer that passes wins.
import { DownloadError, downloadAll, type DownloadProgress } from './download.ts';
import { SCAN_ANGLES, scanAtAngle, barcodeFromBoxes, boxesFromProbabilityMap, decodeCtc, isEmptyLabel, loadDictionary, parseLabelTable, readingLines, type OcrBox, type ParsedNutritionLabel, type ScannedNutrient } from '../domain/index.ts';

/** A failure with a message that is safe to show. */
export class OcrError extends Error {}

export const DETECTION_SIDES = [1536, 1920, 1280] as const;

export interface ScanProgress {
  stage: 'loading' | 'reading';
  /** while loading: how much of the reader's files has arrived (the first scan downloads them; later scans find them cached) */
  download?: DownloadProgress;
  /** which attempt (1-based) and how many are planned */
  attempt: number;
  attempts: number;
  /** 0..1 through the current attempt */
  fraction: number;
}

export interface ScanResult {
  label: ParsedNutritionLabel;
  /** vitamins and minerals read from the same table (empty unless they could be matched with certainty) */
  extras: ScannedNutrient[];
  /** the text the scanner read, one line per row of text, for "Show what the scanner read" */
  lines: string[];
  /** how the answer was reached, or why there is none */
  how: string;
}

/** The size the detector sees: longest side at most `side` (never enlarged), each side a multiple of 32 as the network needs. */
export function detectionSize(width: number, height: number, side: number): { width: number; height: number } {
  const scale = Math.min(1, side / Math.max(width, height));
  const round = (n: number) => Math.max(32, Math.ceil((n * scale) / 32) * 32);
  return { width: round(width), height: round(height) };
}

/** The detection sizes worth trying for this photo: sizes that give the detector an identical picture are tried once. */
export function plannedAttempts(width: number, height: number, sides: readonly number[] = DETECTION_SIDES): number[] {
  const seen = new Set<string>();
  const planned: number[] = [];
  for (const side of sides) {
    const { width: w, height: h } = detectionSize(width, height, side);
    const key = `${w}x${h}`;
    if (seen.has(key)) continue;
    seen.add(key);
    planned.push(side);
  }
  return planned;
}

type Ort = typeof import('onnxruntime-web/wasm');
type Session = import('onnxruntime-web/wasm').InferenceSession;
interface Reader {
  ort: Ort;
  detection: Session;
  recognition: Session;
  dictionary: string[];
}

// The models are loaded once and kept for the rest of the page's life (the second scan starts straight away). The files are downloaded
// here, with progress, rather than by onnxruntime itself, so a slow or stalled connection shows up instead of an endless wait.
let reader: Promise<Reader> | null = null;
const downloadListeners = new Set<(progress: DownloadProgress) => void>();

function loadReader(onDownload?: (progress: DownloadProgress) => void): Promise<Reader> {
  if (onDownload) downloadListeners.add(onDownload);
  if (reader) return reader;
  const base = __OCR_BASE__;
  const loading = (async (): Promise<Reader> => {
    const [wasm, det, rec, dict] = await downloadAll(
      [`${base}/ort-wasm-simd-threaded.wasm`, `${base}/det.onnx`, `${base}/rec.onnx`, `${base}/rec_dict.txt`],
      (progress) => downloadListeners.forEach((listener) => listener(progress)),
    );
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.wasmPaths = `${base}/`; // the small glue script still comes from here; the engine itself is the bytes below
    ort.env.wasm.wasmBinary = wasm!;
    ort.env.wasm.numThreads = 1; // no threads: they need cross-origin isolation, and no extra workers are wanted under the CSP
    ort.env.wasm.proxy = false;
    const options = { executionProviders: ['wasm'] };
    const detection = await ort.InferenceSession.create(det!, options);
    const recognition = await ort.InferenceSession.create(rec!, options);
    return { ort, detection, recognition, dictionary: loadDictionary(new TextDecoder().decode(dict!)) };
  })();
  reader = loading;
  // a failed load must not be remembered: the next scan tries again
  loading.catch(() => {
    if (reader === loading) reader = null;
  });
  loading.finally(() => downloadListeners.clear()).catch(() => {});
  return loading;
}

/** The message for a reader that did not start: the download's own explanation when it was the download. */
function startFailure(error: unknown, what: string): OcrError {
  return new OcrError(error instanceof DownloadError ? error.message : `Couldn't start the ${what}. Check your connection and try again.`);
}

/** B, G, R planes (the order these models were trained on), each pixel (value / 255 - mean) / std. */
function planes(pixels: Uint8ClampedArray, width: number, height: number, mean: readonly [number, number, number], std: readonly [number, number, number]): Float32Array {
  const n = width * height;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = ((pixels[i * 4 + 2] as number) / 255 - mean[0]) / std[0];
    out[n + i] = ((pixels[i * 4 + 1] as number) / 255 - mean[1]) / std[1];
    out[2 * n + i] = ((pixels[i * 4] as number) / 255 - mean[2]) / std[2];
  }
  return out;
}

function contextOf(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new OcrError("This browser can't prepare the photo for reading.");
  return context;
}

const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0)); // lets the page repaint between slow steps

/** One attempt: detect the text, read every box. Boxes are in the photo's own pixels. */
async function readBoxes(r: Reader, bitmap: ImageBitmap, side: number, onFraction: (fraction: number) => void, signal?: AbortSignal): Promise<OcrBox[]> {
  const { width: w, height: h } = detectionSize(bitmap.width, bitmap.height, side);
  const context = contextOf(w, h);
  context.drawImage(bitmap, 0, 0, w, h);
  const input = planes(context.getImageData(0, 0, w, h).data, w, h, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
  signal?.throwIfAborted();
  const detected = await r.detection.run({ [r.detection.inputNames[0] as string]: new r.ort.Tensor('float32', input, [1, 3, h, w]) });
  const probabilities = detected[r.detection.outputNames[0] as string]?.data as Float32Array;
  const found = boxesFromProbabilityMap(probabilities, w, h);
  onFraction(0.3);

  const kx = bitmap.width / w;
  const ky = bitmap.height / h;
  const boxes: OcrBox[] = [];
  for (const [index, area] of found.entries()) {
    signal?.throwIfAborted();
    await nextTurn();
    const x0 = area.x0 * kx;
    const y0 = area.y0 * ky;
    const bw = (area.x1 - area.x0) * kx;
    const bh = (area.y1 - area.y0) * ky;
    if (bw < 6 || bh < 6) continue;
    // the recogniser wants a strip 48 px high, as wide as the text's shape says
    const rh = 48;
    const rw = Math.max(16, Math.min(1600, Math.round((bw / bh) * rh)));
    const strip = contextOf(rw, rh);
    strip.drawImage(bitmap, x0, y0, bw, bh, 0, 0, rw, rh);
    const stripInput = planes(strip.getImageData(0, 0, rw, rh).data, rw, rh, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
    const read = await r.recognition.run({ [r.recognition.inputNames[0] as string]: new r.ort.Tensor('float32', stripInput, [1, 3, rh, rw]) });
    const scores = read[r.recognition.outputNames[0] as string];
    if (!scores) continue;
    const [, steps, classes] = scores.dims as readonly number[];
    const { text, confidence } = decodeCtc(scores.data as Float32Array, steps as number, classes as number, r.dictionary);
    if (text.trim() !== '') boxes.push({ text, confidence, x0, y0, x1: x0 + bw, y1: y0 + bh });
    onFraction(0.3 + (0.7 * (index + 1)) / found.length);
  }
  return boxes;
}

/**
 * Reads the per-100g values off a label photo. Resolves with a result whose `label` is empty (and `how` says why) when the label
 * could not be read reliably; rejects with an OcrError for a file that is not a photo or a reader that failed to start.
 * Aborting stops the work and rejects.
 */
export async function readLabel(file: Blob, onProgress?: (progress: ScanProgress) => void, signal?: AbortSignal): Promise<ScanResult> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file); // honours the photo's rotation
  } catch {
    throw new OcrError("That doesn't look like a photo this browser can open. Try a JPEG or PNG.");
  }
  try {
    const attempts = plannedAttempts(bitmap.width, bitmap.height);
    onProgress?.({ stage: 'loading', attempt: 1, attempts: attempts.length, fraction: 0 });
    let r: Reader;
    try {
      r = await loadReader((download) => onProgress?.({ stage: 'loading', attempt: 1, attempts: attempts.length, fraction: 0, download }));
    } catch (error) {
      throw startFailure(error, 'label reader');
    }
    signal?.throwIfAborted();

    let first: ScanResult | null = null;
    for (const [index, side] of attempts.entries()) {
      const boxes = await readBoxes(r, bitmap, side, (fraction) => onProgress?.({ stage: 'reading', attempt: index + 1, attempts: attempts.length, fraction }), signal);
      const { label, extras, how } = parseLabelTable(boxes);
      const result: ScanResult = { label, extras, lines: readingLines(boxes), how: `${how} (detection size ${side} px)` };
      if (!isEmptyLabel(label)) return result;
      first ??= result;
    }
    return first ?? { label: parseLabelTable([]).label, extras: [], lines: [], how: 'no text was found' };
  } finally {
    bitmap.close();
  }
}

/** The detection sizes tried for a barcode photo: the digits under the stripes are small, so the larger sizes come first. */
const BARCODE_SIDES = [1920, 1536, 2400, 1280, 512] as const;

export interface BarcodeReadResult {
  /** a barcode whose check digit is right, or null */
  barcode: string | null;
  /** what the reader saw on the last attempt, for a message that says so */
  lines: string[];
}

/**
 * Reads the barcode NUMBER (the digits printed under the stripes) from a photo with the same reader as the label scan. The last digit of a
 * barcode is a checksum, so a reading is accepted only if it passes it: a wrong number is refused, never used. Tries several sizes, as the
 * label scan does, and stops at the first that gives a valid barcode.
 */
export async function readBarcode(file: Blob, onProgress?: (progress: ScanProgress) => void, signal?: AbortSignal): Promise<BarcodeReadResult> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file); // honours the photo's rotation
  } catch {
    throw new OcrError("That doesn't look like a photo this browser can open. Try a JPEG or PNG.");
  }
  try {
    // First the stripes themselves (quick, nothing to download); the printed digits are the fallback.
    const fromStripes = await readStripes(bitmap, signal);
    if (fromStripes) return { barcode: fromStripes, lines: [] };
    const attempts = plannedAttempts(bitmap.width, bitmap.height, BARCODE_SIDES);
    onProgress?.({ stage: 'loading', attempt: 1, attempts: attempts.length, fraction: 0 });
    let r: Reader;
    try {
      r = await loadReader((download) => onProgress?.({ stage: 'loading', attempt: 1, attempts: attempts.length, fraction: 0, download }));
    } catch (error) {
      throw startFailure(error, 'reader');
    }
    signal?.throwIfAborted();
    let lines: string[] = [];
    for (const [index, side] of attempts.entries()) {
      const boxes = await readBoxes(r, bitmap, side, (fraction) => onProgress?.({ stage: 'reading', attempt: index + 1, attempts: attempts.length, fraction }), signal);
      const barcode = barcodeFromBoxes(boxes);
      lines = readingLines(boxes);
      if (barcode) return { barcode, lines };
    }
    return { barcode: null, lines };
  } finally {
    bitmap.close();
  }
}

/** Reads the barcode from its stripes: the photo is shrunk to at most 2000 px, made grey, and scanned along lines at many angles. */
async function readStripes(bitmap: ImageBitmap, signal?: AbortSignal): Promise<string | null> {
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(bitmap, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4]! * 77 + data[i * 4 + 1]! * 150 + data[i * 4 + 2]! * 29) >> 8;
  for (const allowEan8 of [false, true]) {
    for (const angle of SCAN_ANGLES) {
      signal?.throwIfAborted();
      const found = scanAtAngle(gray, width, height, angle, allowEan8);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 0)); // let the page breathe between angles
    }
  }
  return null;
}
