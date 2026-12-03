// Browser-local days (docs/adr/0009: the browser decides what "a day" is and sends the server
// instants). A day is a Date at LOCAL midnight; its range is [midnight, next midnight) in epoch
// milliseconds. Next midnight is built from calendar fields, not "+ 24 h", so a daylight-saving
// day is 23 or 25 hours long, exactly as on the native apps. No Intl / locale APIs: the labels
// are the same wherever the browser runs.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** Local midnight at the start of `date`'s calendar day. */
export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** The local midnight `days` calendar days after (or before, if negative) `date`'s day. */
export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** `[from, to)` as epoch milliseconds: what the API's `from` / `to` (and the copy range) take. */
export function dayRange(date: Date): { from: number; to: number } {
  return { from: startOfDay(date).getTime(), to: addDays(date, 1).getTime() };
}

export function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "Tue 10 Mar 2026". */
export function formatDay(date: Date): string {
  return `${DAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}
