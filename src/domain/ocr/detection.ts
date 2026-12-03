// Label scanning (v3): turning the text DETECTOR's output into boxes. The detector (PP-OCRv4 "DB" network) answers, for every
// pixel of the (resized) photo, how likely it is to be part of some text. This finds the connected blobs of likely pixels and
// grows each a little (the network's blobs are drawn tighter than the text). Pure arithmetic on a flat array: no browser needed.
export interface BoxOptions {
  /** a pixel counts as text above this probability */
  threshold: number;
  /** blobs thinner than this (in map pixels) are specks, not text */
  minSide: number;
  /** blobs smaller than this many pixels are specks */
  minArea: number;
  /** the mean probability inside a blob must reach this, or it is dropped */
  minScore: number;
  /** how far to grow a blob; the DB network's standard value */
  unclip: number;
}

export const DEFAULT_BOX_OPTIONS: BoxOptions = { threshold: 0.3, minSide: 4, minArea: 12, minScore: 0.5, unclip: 1.5 };

export interface MapBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** mean probability inside the blob */
  score: number;
}

/** Boxes (axis-aligned, in map coordinates) around the blobs of `probabilities` (row-major, `width` x `height`). */
export function boxesFromProbabilityMap(probabilities: ArrayLike<number>, width: number, height: number, options: BoxOptions = DEFAULT_BOX_OPTIONS): MapBox[] {
  const total = width * height;
  if (probabilities.length < total) throw new RangeError(`probability map has ${probabilities.length} values, expected ${total}`);
  const seen = new Uint8Array(total);
  const stack = new Int32Array(total);
  let top = 0;
  const visit = (q: number): void => {
    if (!seen[q] && (probabilities[q] as number) > options.threshold) {
      seen[q] = 1;
      stack[top++] = q;
    }
  };
  const boxes: MapBox[] = [];
  for (let start = 0; start < total; start++) {
    if (seen[start] || (probabilities[start] as number) <= options.threshold) continue;
    visit(start);
    let x0 = width;
    let y0 = height;
    let x1 = 0;
    let y1 = 0;
    let area = 0;
    let sum = 0;
    while (top > 0) {
      const p = stack[--top] as number;
      const x = p % width;
      const y = (p - x) / width;
      area++;
      sum += probabilities[p] as number;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      // the four neighbours, never wrapping across a row edge
      if (x > 0) visit(p - 1);
      if (x < width - 1) visit(p + 1);
      if (y > 0) visit(p - width);
      if (y < height - 1) visit(p + width);
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (Math.min(w, h) < options.minSide || area < options.minArea) continue;
    const score = sum / area;
    if (score < options.minScore) continue;
    const grow = (w * h * options.unclip) / (2 * (w + h)); // the DB unclip distance, for a rectangle
    boxes.push({ x0: Math.max(0, x0 - grow), y0: Math.max(0, y0 - grow), x1: Math.min(width - 1, x1 + grow), y1: Math.min(height - 1, y1 + grow), score });
  }
  return boxes;
}
