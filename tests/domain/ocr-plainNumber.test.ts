import { describe, expect, it } from 'vitest';
import { plainNumber } from '../../src/domain/index.ts';
import { parseDecimal } from '../../src/client/numbers.ts';

describe('plainNumber', () => {
  it('writes an amount as printed, without padding', () => {
    expect(plainNumber(19)).toBe('19');
    expect(plainNumber(4.2)).toBe('4.2');
    expect(plainNumber(63.4)).toBe('63.4');
    expect(plainNumber(0)).toBe('0');
  });

  it('keeps two-decimal amounts such as salt exactly (the normal display would round them to one)', () => {
    expect(plainNumber(0.03)).toBe('0.03');
    expect(plainNumber(0.66)).toBe('0.66');
    expect(plainNumber(0.12)).toBe('0.12');
    expect(plainNumber(0.005)).toBe('0.005');
  });

  it('keeps at most three decimals', () => {
    expect(plainNumber(1.23456)).toBe('1.235');
    expect(plainNumber(0.0001)).toBe('0');
    expect(plainNumber(100)).toBe('100');
  });

  it('always reads back through the app\'s own number parser', () => {
    for (const v of [0, 0.03, 0.12, 0.66, 3.8, 4.9, 15.5, 19, 63.4, 100, 0.005]) expect(parseDecimal(plainNumber(v)), String(v)).toBe(v);
  });

  it('refuses a number that is not finite', () => {
    expect(() => plainNumber(NaN)).toThrow(RangeError);
    expect(() => plainNumber(Infinity)).toThrow(RangeError);
  });
});
