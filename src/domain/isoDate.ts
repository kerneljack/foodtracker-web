// Port of android/.../domain/IsoDateFormat.kt. Read docs/adr/0007-cross-platform-json-interchange.md
// before touching this file — it is the single highest-risk spot in the cross-platform contract.
//
// The wire format is Swift's `.iso8601` strategy: `yyyy-MM-dd'T'HH:mm:ss'Z'`, UTC, and NO
// FRACTIONAL SECONDS (e.g. `2026-08-23T14:30:00Z`). Swift's decoder rejects fractional seconds
// outright. So `Date.prototype.toISOString()` — which always writes `.000Z` — must NEVER be used on
// this path: it would produce a file whose every date fails to import on iOS.
//
// Instants are epoch milliseconds (a plain number), matching how the server stores them. Only
// UTC getters are used, so the process timezone and locale can't leak into the output.

/** Strict out: always exactly `yyyy-MM-ddTHH:mm:ssZ` in UTC, truncated (floored) to whole seconds. */
export function encodeIsoDate(epochMillis: number): string {
  if (!Number.isFinite(epochMillis)) throw new RangeError(`Cannot encode a non-finite instant: ${epochMillis}`);
  const date = new Date(Math.floor(epochMillis / 1000) * 1000);
  const year = date.getUTCFullYear();
  if (Number.isNaN(year) || year < 0 || year > 9999) {
    throw new RangeError(`Instant is outside the years 0000-9999: ${epochMillis}`);
  }
  const p = (n: number, width = 2) => String(n).padStart(width, '0');
  return (
    `${p(year, 4)}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())}` +
    `T${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:${p(date.getUTCSeconds())}Z`
  );
}

const ISO_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2}(?::\d{2})?)$/i;

/**
 * Liberal in: accepts a literal `Z`, a numeric offset (`+00:00`, `+01:00`), and optional fractional
 * seconds (truncated to milliseconds), for robustness against any other producer — but
 * `encodeIsoDate` never emits anything but the canonical form. An offset is required, as it is for
 * `OffsetDateTime.parse` on Android. Throws `Error` on anything malformed or out of range.
 */
export function decodeIsoDate(text: string): number {
  const match = ISO_PATTERN.exec(text);
  if (!match) throw new Error(`Not an ISO-8601 date-time with an offset: "${text}"`);
  const [, y, mo, d, h, mi, s, fraction, zone] = match as unknown as [
    string, string, string, string, string, string, string, string | undefined, string,
  ];
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  const millis = fraction ? Number(fraction.padEnd(3, '0').slice(0, 3)) : 0;
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    throw new Error(`Date-time field out of range: "${text}"`);
  }

  // setUTCFullYear, not Date.UTC: Date.UTC maps years 0-99 to 1900-1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, millis);
  // Reject days that rolled over (e.g. Feb 30 -> Mar 2).
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`No such calendar day: "${text}"`);
  }
  return date.getTime() - offsetMillis(zone, text);
}

function offsetMillis(zone: string, original: string): number {
  if (zone === 'Z' || zone === 'z') return 0;
  const sign = zone.startsWith('-') ? -1 : 1;
  const [oh, om, os] = zone.slice(1).split(':').map(Number) as [number, number, number | undefined];
  const seconds = os ?? 0;
  const total = oh * 3600 + om * 60 + seconds;
  if (om > 59 || seconds > 59 || total > 18 * 3600) throw new Error(`Offset out of range: "${original}"`);
  return sign * total * 1000;
}
