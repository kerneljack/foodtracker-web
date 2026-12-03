// Ported from android/.../domain/IsoDateFormatTest.kt (all 5 cases) + web-specific additions.
// Pins the exact wire format for cross-platform (iOS/Android/web) JSON date compatibility —
// see src/domain/isoDate.ts and docs/adr/0007-cross-platform-json-interchange.md.
//
// Android runs its cases once under defaults and once under a hostile locale (th-TH, Buddhist
// calendar) + non-UTC timezone (Asia/Kolkata). Here the timezone is genuinely switched
// (process.env.TZ), and the locale is "hostile" in the sense that every locale API throws.
import { describe, expect, it } from 'vitest';
import { decodeIsoDate, encodeIsoDate } from '../../src/domain/index.ts';
import { withLocaleApisForbidden, withTimezone } from './helpers.ts';

const AUG_23_2026_1430_UTC = Date.UTC(2026, 7, 23, 14, 30, 0);

describe('isoDate wire format', () => {
  it('encode produces the exact canonical string', () => {
    expect(encodeIsoDate(AUG_23_2026_1430_UTC)).toBe('2026-08-23T14:30:00Z');
  });

  it('encode never emits fractional seconds', () => {
    const encoded = encodeIsoDate(1_756_000_000_123);
    expect(encoded, `must not contain a decimal point: ${encoded}`).not.toContain('.');
    expect(encoded.endsWith('Z'), `must end with Z: ${encoded}`).toBe(true);
    // The trap this guards against: toISOString() always writes ".000Z" and iOS rejects it.
    expect(new Date(1_756_000_000_123).toISOString()).toContain('.');
  });

  it('decode accepts Z, numeric zero offset, and non-zero offsets as the same instant', () => {
    const viaZ = decodeIsoDate('2026-08-23T14:30:00Z');
    expect(decodeIsoDate('2026-08-23T14:30:00+00:00')).toBe(viaZ);
    expect(decodeIsoDate('2026-08-23T15:30:00+01:00')).toBe(viaZ);
    expect(viaZ).toBe(AUG_23_2026_1430_UTC);
  });

  it('encode and decode round-trip exactly for the canonical form', () => {
    const canonical = '2026-08-23T14:30:00Z';
    expect(encodeIsoDate(decodeIsoDate(canonical))).toBe(canonical);
  });

  it('output is identical under a hostile locale and non-UTC default timezone', () => {
    withTimezone('Asia/Kolkata', -330, () =>
      withLocaleApisForbidden(() => {
        expect(encodeIsoDate(AUG_23_2026_1430_UTC)).toBe('2026-08-23T14:30:00Z');
        expect(decodeIsoDate('2026-08-23T14:30:00Z')).toBe(AUG_23_2026_1430_UTC);
      }),
    );
  });

  // ---- Web-specific additions ----

  it('the hostile-environment guards are real: they make locale APIs throw and really switch the timezone', () => {
    withLocaleApisForbidden(() => {
      expect(() => (1.5).toLocaleString()).toThrow(/locale-sensitive/);
      expect(() => new Intl.NumberFormat()).toThrow(/locale-sensitive/);
      expect(() => 'a'.localeCompare('b')).toThrow(/locale-sensitive/);
    });
    expect((1.5).toLocaleString()).toBeTypeOf('string'); // restored afterwards
    withTimezone('America/Los_Angeles', 420, () => undefined); // UTC-7 in August
  });

  it('encode floors sub-second values to the whole second (including before 1970)', () => {
    expect(encodeIsoDate(AUG_23_2026_1430_UTC + 999)).toBe('2026-08-23T14:30:00Z');
    expect(encodeIsoDate(-1)).toBe('1969-12-31T23:59:59Z'); // floor, not truncate toward zero
    expect(encodeIsoDate(0)).toBe('1970-01-01T00:00:00Z');
  });

  it('encode pads every field and handles the year boundaries', () => {
    expect(encodeIsoDate(Date.UTC(2026, 0, 2, 3, 4, 5))).toBe('2026-01-02T03:04:05Z');
    expect(encodeIsoDate(Date.UTC(2026, 11, 31, 23, 59, 59))).toBe('2026-12-31T23:59:59Z');
  });

  it('encode rejects non-finite instants and years outside 0000-9999', () => {
    expect(() => encodeIsoDate(Number.NaN)).toThrow(RangeError);
    expect(() => encodeIsoDate(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => encodeIsoDate(Date.UTC(10000, 0, 1))).toThrow(RangeError);
  });

  it('decode accepts fractional seconds (liberal in) and truncates to milliseconds', () => {
    expect(decodeIsoDate('2026-08-23T14:30:00.123Z')).toBe(AUG_23_2026_1430_UTC + 123);
    expect(decodeIsoDate('2026-08-23T14:30:00.5Z')).toBe(AUG_23_2026_1430_UTC + 500);
    expect(decodeIsoDate('2026-08-23T14:30:00.123456789Z')).toBe(AUG_23_2026_1430_UTC + 123);
  });

  it('decode handles negative offsets, offsets with seconds, and lowercase t/z', () => {
    expect(decodeIsoDate('2026-08-23T09:30:00-05:00')).toBe(AUG_23_2026_1430_UTC);
    expect(decodeIsoDate('2026-08-23T14:30:30+00:00:30')).toBe(AUG_23_2026_1430_UTC);
    expect(decodeIsoDate('2026-08-23t14:30:00z')).toBe(AUG_23_2026_1430_UTC);
  });

  it('decode handles years 0-99 correctly (Date.UTC would map them to 19xx)', () => {
    const decoded = decodeIsoDate('0050-06-15T00:00:00Z');
    expect(new Date(decoded).getUTCFullYear()).toBe(50);
    expect(encodeIsoDate(decoded)).toBe('0050-06-15T00:00:00Z');
  });

  it('decode handles leap days and rejects them in non-leap years', () => {
    expect(encodeIsoDate(decodeIsoDate('2024-02-29T12:00:00Z'))).toBe('2024-02-29T12:00:00Z');
    expect(() => decodeIsoDate('2025-02-29T12:00:00Z')).toThrow(/calendar day/);
  });

  it.each([
    ['empty string', ''],
    ['garbage', 'not a date'],
    ['date only', '2026-08-23'],
    ['missing offset (OffsetDateTime requires one)', '2026-08-23T14:30:00'],
    ['space instead of T', '2026-08-23 14:30:00Z'],
    ['month 13', '2026-13-01T00:00:00Z'],
    ['month 00', '2026-00-10T00:00:00Z'],
    ['day 32', '2026-08-32T00:00:00Z'],
    ['April 31', '2026-04-31T00:00:00Z'],
    ['hour 24', '2026-08-23T24:00:00Z'],
    ['minute 60', '2026-08-23T14:60:00Z'],
    ['second 60 (leap second)', '2026-08-23T14:30:60Z'],
    ['offset beyond +18:00', '2026-08-23T14:30:00+19:00'],
    ['offset minutes 60', '2026-08-23T14:30:00+01:60'],
    ['trailing junk', '2026-08-23T14:30:00Zjunk'],
    ['leading whitespace', ' 2026-08-23T14:30:00Z'],
    ['10-digit fraction', '2026-08-23T14:30:00.1234567890Z'],
  ])('decode rejects %s', (_label, text) => {
    expect(() => decodeIsoDate(text)).toThrow(Error);
  });

  it('round-trips a spread of instants through encode -> decode', () => {
    for (const ms of [0, 1_000, 86_400_000, 1_756_000_000_000, 4_102_444_800_000, -86_400_000, Date.UTC(1999, 11, 31, 23, 59, 59)]) {
      expect(decodeIsoDate(encodeIsoDate(ms))).toBe(ms);
    }
  });
});
