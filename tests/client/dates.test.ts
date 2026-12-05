// Browser-local days (src/client/dates.ts): the day range the Diary sends to the API. The tricky
// part is a daylight-saving day, which is 23 or 25 hours long, so "+ 24 h" would be wrong.
import { describe, expect, it } from 'vitest';
import { addDays, dayRange, formatDay, isSameDay, startOfDay } from '../../src/client/dates.ts';
import { withTimezone } from '../domain/helpers.ts';

const HOUR = 3_600_000;

describe('dayRange', () => {
  it('is local midnight to the next local midnight (UTC+5:30)', () => {
    withTimezone('Asia/Kolkata', -330, () => {
      const { from, to } = dayRange(new Date(2026, 2, 10, 15, 45));
      expect(from).toBe(Date.UTC(2026, 2, 9, 18, 30)); // 10 Mar 00:00 IST
      expect(to - from).toBe(24 * HOUR);
    });
  });

  it('a spring-forward day is 23 hours, a fall-back day 25 (New York)', () => {
    withTimezone('America/New_York', 240, () => {
      const spring = dayRange(new Date(2026, 2, 8, 12)); // 8 Mar 2026: clocks go forward
      expect((spring.to - spring.from) / HOUR).toBe(23);
      const fall = dayRange(new Date(2026, 10, 1, 12)); // 1 Nov 2026: clocks go back
      expect((fall.to - fall.from) / HOUR).toBe(25);
      // consecutive days tile exactly: no gap, no overlap
      expect(dayRange(new Date(2026, 2, 9)).from).toBe(spring.to);
    });
  });

  it('an instant just before the end belongs to this day, the end instant to the next', () => {
    withTimezone('Europe/London', -60, () => {
      const day = new Date(2026, 7, 23);
      const { from, to } = dayRange(day);
      expect(isSameDay(new Date(to - 1), day)).toBe(true);
      expect(isSameDay(new Date(to), day)).toBe(false);
      expect(from).toBeLessThan(to);
    });
  });
});

describe('addDays / startOfDay', () => {
  it('moves by calendar days across month, year and daylight-saving boundaries', () => {
    withTimezone('America/New_York', 240, () => {
      expect(addDays(new Date(2026, 0, 31, 22), 1).getDate()).toBe(1);
      expect(addDays(new Date(2026, 11, 31), 1).getFullYear()).toBe(2027);
      const across = addDays(new Date(2026, 2, 8), 1); // over the spring-forward night
      expect([across.getMonth(), across.getDate(), across.getHours()]).toEqual([2, 9, 0]);
      expect(addDays(across, -1).getDate()).toBe(8);
      expect(startOfDay(new Date(2026, 2, 8, 23, 59, 59)).getHours()).toBe(0);
    });
  });
});

describe('formatDay', () => {
  it('writes the same label in every locale and time zone', () => {
    for (const [tz, offset] of [['Asia/Kolkata', -330], ['America/New_York', 240]] as const) {
      withTimezone(tz, offset, () => expect(formatDay(new Date(2026, 2, 10))).toBe('Tue 10 Mar 2026'));
    }
  });
});
