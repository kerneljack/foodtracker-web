// The parts of the label reader that are plain logic (the reading itself runs in a browser: tests/e2e/label-scan.spec.ts).
import { describe, expect, it } from 'vitest';
import { DETECTION_SIDES, detectionSize, plannedAttempts } from '../../src/client/ocr.ts';

describe('detectionSize', () => {
  it('shrinks a big photo so its longest side is the detection size, in multiples of 32', () => {
    expect(detectionSize(4032, 3024, 1536)).toEqual({ width: 1536, height: 1152 });
    expect(detectionSize(3024, 4032, 1536)).toEqual({ width: 1152, height: 1536 });
    expect(detectionSize(3000, 4000, 1920)).toEqual({ width: 1440, height: 1920 });
  });

  it('rounds each side UP to a multiple of 32 (the network needs it)', () => {
    const { width, height } = detectionSize(1125, 1500, 1536);
    expect(width % 32).toBe(0);
    expect(height % 32).toBe(0);
    expect(width).toBeGreaterThanOrEqual(1125);
    expect(height).toBeGreaterThanOrEqual(1500);
  });

  it('never enlarges a small photo beyond rounding it up to a multiple of 32', () => {
    expect(detectionSize(500, 300, 1536)).toEqual({ width: 512, height: 320 });
    expect(detectionSize(1, 1, 1536)).toEqual({ width: 32, height: 32 });
  });
});

describe('plannedAttempts', () => {
  it('tries 1536, then 1920, then 1280 for a large photo', () => {
    expect(DETECTION_SIDES).toEqual([1536, 1920, 1280]);
    expect(plannedAttempts(4032, 3024)).toEqual([1536, 1920, 1280]);
  });

  it('skips an attempt that would show the detector exactly the same picture', () => {
    expect(plannedAttempts(800, 600)).toEqual([1536]); // smaller than every size: all three pictures are identical
    expect(plannedAttempts(1400, 1000)).toEqual([1536, 1280]); // 1920 would show the same picture as 1536; 1280 shrinks it
    expect(plannedAttempts(1125, 1500)).toEqual([1536, 1280]);
    expect(plannedAttempts(1700, 1200)).toEqual([1536, 1920, 1280]); // all three differ
  });

  it('keeps the order it was given', () => {
    expect(plannedAttempts(4000, 3000, [960, 1920])).toEqual([960, 1920]);
  });
});
