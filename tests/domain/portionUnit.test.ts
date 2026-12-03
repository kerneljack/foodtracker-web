// Ported from android/.../domain/PortionUnitTest.kt (all 4 cases) + web-specific additions.
import { describe, expect, it } from 'vitest';
import { PORTION_UNIT_LABELS, portionUnitFromRaw, portionUnitToGrams } from '../../src/domain/index.ts';
import { assertNear } from './helpers.ts';

describe('PortionUnit', () => {
  it('GRAMS returns the amount unchanged regardless of gramsPerCup', () => {
    assertNear(portionUnitToGrams('g', 2, 130), 2);
  });

  it('CUPS multiplies amount by gramsPerCup', () => {
    assertNear(portionUnitToGrams('cups', 1.5, 130), 195);
  });

  it('fromRaw resolves known raw values', () => {
    expect(portionUnitFromRaw('g')).toBe('g');
    expect(portionUnitFromRaw('cups')).toBe('cups');
  });

  it('fromRaw falls back to GRAMS for null or unrecognized input', () => {
    expect(portionUnitFromRaw(null)).toBe('g');
    expect(portionUnitFromRaw(undefined)).toBe('g');
    expect(portionUnitFromRaw('bogus')).toBe('g');
  });

  // ---- Web-specific additions ----

  it('the raw values are the exact ADR 0007 wire strings, and labels match Android', () => {
    expect(Object.keys(PORTION_UNIT_LABELS).sort()).toEqual(['cups', 'g']);
    expect(PORTION_UNIT_LABELS).toEqual({ g: 'Grams', cups: 'Cups' });
  });

  it('fromRaw is case-sensitive, like Swift/Kotlin raw-value lookup', () => {
    expect(portionUnitFromRaw('CUPS')).toBe('g');
  });
});
