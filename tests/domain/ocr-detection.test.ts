import { describe, expect, it } from 'vitest';
import { boxesFromProbabilityMap, DEFAULT_BOX_OPTIONS } from '../../src/domain/index.ts';

/** a width x height map of zeros with filled rectangles (inclusive corners) at the given probability */
function map(width: number, height: number, rects: [number, number, number, number, number][]): Float32Array {
  const m = new Float32Array(width * height);
  for (const [x0, y0, x1, y1, p] of rects) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) m[y * width + x] = p;
  return m;
}
const NO_GROWTH = { ...DEFAULT_BOX_OPTIONS, unclip: 0 };

describe('boxesFromProbabilityMap', () => {
  it('finds one box per separate blob', () => {
    const boxes = boxesFromProbabilityMap(map(100, 60, [[10, 10, 40, 20, 0.9], [60, 30, 90, 45, 0.8]]), 100, 60, NO_GROWTH);
    expect(boxes).toHaveLength(2);
    expect(boxes.map((b) => [b.x0, b.y0, b.x1, b.y1])).toEqual([[10, 10, 40, 20], [60, 30, 90, 45]]);
  });

  it('scores each blob by its mean probability', () => {
    const [box] = boxesFromProbabilityMap(map(60, 40, [[5, 5, 30, 15, 0.8]]), 60, 40, NO_GROWTH);
    expect(box?.score).toBeCloseTo(0.8, 5);
  });

  it('drops specks: too thin, too small, or too unsure', () => {
    const m = map(100, 60, [[5, 5, 60, 6, 0.9], [70, 10, 72, 12, 0.9], [10, 30, 50, 40, 0.35]]); // thin, tiny, low score
    expect(boxesFromProbabilityMap(m, 100, 60, NO_GROWTH)).toEqual([]);
    expect(boxesFromProbabilityMap(m, 100, 60, { ...NO_GROWTH, minScore: 0.3 })).toHaveLength(1); // the unsure one passes when allowed
  });

  it('ignores pixels at or below the threshold, and takes those just above it', () => {
    // 0.5 and 0.75 are exact in 32-bit floats, so "at the threshold" really is at it
    const at = map(50, 30, [[5, 5, 40, 20, 0.5]]);
    expect(boxesFromProbabilityMap(at, 50, 30, { ...NO_GROWTH, threshold: 0.5, minScore: 0 })).toEqual([]);
    expect(boxesFromProbabilityMap(at, 50, 30, { ...NO_GROWTH, threshold: 0.49, minScore: 0 })).toHaveLength(1);
    const above = map(50, 30, [[5, 5, 40, 20, 0.75]]);
    expect(boxesFromProbabilityMap(above, 50, 30, { ...NO_GROWTH, threshold: 0.5, minScore: 0 })).toHaveLength(1);
  });

  it('a ring of pixels exactly at the threshold around a stronger core is not part of the blob', () => {
    const ring = map(60, 40, [[10, 10, 40, 25, 0.5], [15, 14, 35, 21, 0.75]]); // the 0.75 core sits inside a 0.5 ring
    const boxes = boxesFromProbabilityMap(ring, 60, 40, { ...NO_GROWTH, threshold: 0.5, minScore: 0 });
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ x0: 15, y0: 14, x1: 35, y1: 21 });
  });

  it('drops a blob smaller than the minimum area even when it is thick enough', () => {
    const speck = map(40, 30, [[5, 5, 7, 7, 0.9]]); // 3 x 3 = 9 pixels
    const options = { ...NO_GROWTH, minSide: 1, minArea: 12 };
    expect(boxesFromProbabilityMap(speck, 40, 30, options)).toEqual([]);
    expect(boxesFromProbabilityMap(speck, 40, 30, { ...options, minArea: 9 })).toHaveLength(1);
  });

  it('grows each box by the DB unclip distance and stays inside the map', () => {
    const [grown] = boxesFromProbabilityMap(map(100, 60, [[20, 20, 59, 29, 0.9]]), 100, 60);
    // 40 x 10 blob: distance = area * 1.5 / perimeter = 400 * 1.5 / 100 = 6
    expect(grown).toMatchObject({ x0: 14, y0: 14, x1: 65, y1: 35 });
    const [atEdge] = boxesFromProbabilityMap(map(100, 60, [[0, 0, 39, 9, 0.9]]), 100, 60);
    expect(atEdge?.x0).toBe(0);
    expect(atEdge?.y0).toBe(0);
  });

  it('does not join blobs across a row edge', () => {
    // the last pixel of one row and the first pixel of the next are neighbours in memory, not in the picture
    const rightThenLeft = map(40, 20, [[30, 4, 39, 8, 0.9], [0, 9, 9, 13, 0.9]]);
    expect(boxesFromProbabilityMap(rightThenLeft, 40, 20, NO_GROWTH)).toHaveLength(2);
    // ...and the same the other way round: a blob at the left edge must not reach back into the end of the row above
    const leftThenRight = map(40, 20, [[0, 5, 9, 12, 0.9], [30, 5, 39, 12, 0.9]]);
    expect(boxesFromProbabilityMap(leftThenRight, 40, 20, NO_GROWTH)).toHaveLength(2);
  });

  it('does not join blobs that touch only at a corner (4-connectivity), in either diagonal direction', () => {
    const downRight = map(60, 40, [[5, 5, 20, 15, 0.9], [21, 16, 36, 26, 0.9]]);
    expect(boxesFromProbabilityMap(downRight, 60, 40, NO_GROWTH)).toHaveLength(2);
    const downLeft = map(60, 40, [[30, 5, 45, 15, 0.9], [14, 16, 29, 26, 0.9]]);
    expect(boxesFromProbabilityMap(downLeft, 60, 40, NO_GROWTH)).toHaveLength(2);
  });

  it('joins pixels that touch along an edge into one blob (an L shape is one box)', () => {
    const l = map(60, 40, [[5, 5, 12, 30, 0.9], [5, 26, 40, 30, 0.9]]);
    const boxes = boxesFromProbabilityMap(l, 60, 40, NO_GROWTH);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ x0: 5, y0: 5, x1: 40, y1: 30 });
  });

  it('copes with an empty map and rejects one that is too short', () => {
    expect(boxesFromProbabilityMap(new Float32Array(100 * 50), 100, 50)).toEqual([]);
    expect(() => boxesFromProbabilityMap(new Float32Array(10), 100, 50)).toThrow(RangeError);
  });

  it('handles a large map without trouble (the detector output for a phone photo is about 1.7 million values)', () => {
    const w = 1152;
    const h = 1504;
    const big = map(w, h, [[100, 100, 900, 140, 0.9], [100, 300, 700, 340, 0.9]]);
    expect(boxesFromProbabilityMap(big, w, h, NO_GROWTH)).toHaveLength(2);
  });
});
