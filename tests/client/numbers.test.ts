// Typed numbers: "." only, no locale, blank means 0 (src/client/numbers.ts).
import { describe, expect, it } from 'vitest';
import { parseDecimal, parseOptionalDecimal } from '../../src/client/numbers.ts';

describe('parseDecimal', () => {
  it('accepts plain decimals with a point, and blank as 0', () => {
    for (const [text, value] of [['12', 12], ['12.5', 12.5], ['.5', 0.5], ['5.', 5], ['  7.25 ', 7.25], ['', 0], ['   ', 0], ['0', 0], ['007', 7]] as const) {
      expect(parseDecimal(text), JSON.stringify(text)).toBe(value);
    }
  });

  it('rejects everything else: commas, signs, exponents, words, a second point, other digits', () => {
    for (const text of ['12,5', '1,000', '-1', '+1', '1e3', '1e999', 'abc', '1.2.3', '.', '12 g', 'Infinity', 'NaN', '0x10', '١٢', '1_000']) {
      expect(parseDecimal(text), JSON.stringify(text)).toBeNull();
    }
  });
});

describe('parseOptionalDecimal', () => {
  it('blank is "not entered", a number is a number, garbage is invalid', () => {
    expect(parseOptionalDecimal('')).toBeNull();
    expect(parseOptionalDecimal('  ')).toBeNull();
    expect(parseOptionalDecimal('0')).toBe(0);
    expect(parseOptionalDecimal('1.5')).toBe(1.5);
    expect(parseOptionalDecimal('1,5')).toBe('invalid');
  });
});
