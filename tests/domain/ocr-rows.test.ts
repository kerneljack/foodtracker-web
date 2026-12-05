import { describe, expect, it } from 'vitest';
import { readingLines, type OcrBox } from '../../src/domain/index.ts';

const box = (text: string, x0: number, y0: number, x1 = x0 + 100, y1 = y0 + 40): OcrBox => ({ text, confidence: 1, x0, y0, x1, y1 });

describe('readingLines', () => {
  it('puts boxes on the same level on one line, left to right, and lines top to bottom', () => {
    const lines = readingLines([box('3.8g', 600, 300), box('Protein', 100, 360), box('Fat', 100, 305), box('4.2g', 600, 362)]);
    expect(lines).toEqual(['Fat  3.8g', 'Protein  4.2g']);
  });

  it('keeps a name and its value on separate lines when the value has drifted a whole row down', () => {
    expect(readingLines([box('Fat', 100, 300), box('3.8g', 600, 360)])).toEqual(['Fat', '3.8g']);
  });

  it('drops empty boxes and trims text', () => {
    expect(readingLines([box('  Salt ', 100, 300), box('   ', 400, 300), box('', 500, 300)])).toEqual(['Salt']);
  });

  it('handles nothing', () => {
    expect(readingLines([])).toEqual([]);
  });
});
