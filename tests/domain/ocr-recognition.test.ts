import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeCtc, loadDictionary } from '../../src/domain/index.ts';

/** scores for `steps` steps: each entry is the winning class (0 = blank) with probability `p` */
function scores(winners: number[], classes: number, p = 0.9): Float32Array {
  const s = new Float32Array(winners.length * classes).fill(0.001);
  winners.forEach((k, step) => {
    s[step * classes + k] = p;
  });
  return s;
}
const DICT = ['a', 'b', 'c', '.', 'g', ' '];

describe('loadDictionary', () => {
  it('indexes class k as entry k-1 and appends the space as the last class', () => {
    expect(loadDictionary('a\nb\nc')).toEqual(['a', 'b', 'c', ' ']);
  });

  it('does not count a trailing newline as a character', () => {
    expect(loadDictionary('a\nb\n')).toEqual(['a', 'b', ' ']);
  });

  it('the real PP-OCRv4 dictionary matches the recogniser: 6,625 classes = blank + 6,623 characters + space', () => {
    const dictionary = loadDictionary(readFileSync('ocr-models/ch_PP-OCRv4_rec_dict.txt', 'utf8'));
    expect(dictionary).toHaveLength(6624); // classes minus the blank
    for (const digit of '0123456789') expect(dictionary).toContain(digit);
    expect(dictionary).toContain('g');
    expect(dictionary).toContain('k');
    expect(dictionary).toContain('.');
    expect(dictionary[dictionary.length - 1]).toBe(' ');
  });
});

describe('decodeCtc', () => {
  it('reads the best class at each step', () => {
    expect(decodeCtc(scores([1, 2, 3], 7), 3, 7, DICT).text).toBe('abc');
  });

  it('merges repeats, and a blank between two equal characters keeps both', () => {
    expect(decodeCtc(scores([1, 1, 1, 2, 2], 7), 5, 7, DICT).text).toBe('ab');
    expect(decodeCtc(scores([1, 0, 1], 7), 3, 7, DICT).text).toBe('aa');
  });

  it('drops blanks', () => {
    expect(decodeCtc(scores([0, 1, 0, 0, 2, 0], 7), 6, 7, DICT).text).toBe('ab');
  });

  it('reports the mean probability of the characters it kept', () => {
    const s = scores([1, 0, 2], 7);
    s[1] = 0.6; // step 0 winner is class 1 at 0.6
    s[2 * 7 + 2] = 1; // step 2 winner is class 2 at 1.0
    expect(decodeCtc(s, 3, 7, DICT).confidence).toBeCloseTo(0.8, 5);
  });

  it('reads nothing as an empty string with zero confidence', () => {
    expect(decodeCtc(scores([0, 0, 0], 7), 3, 7, DICT)).toEqual({ text: '', confidence: 0 });
  });

  it('reads a realistic amount: "6.7g"', () => {
    const dict = ['6', '7', '.', 'g', ' '];
    expect(decodeCtc(scores([1, 1, 0, 3, 0, 2, 2, 0, 4], 6), 9, 6, dict).text).toBe('6.7g');
  });

  it('rejects scores that are too short', () => {
    expect(() => decodeCtc(new Float32Array(5), 3, 7, DICT)).toThrow(RangeError);
  });
});
