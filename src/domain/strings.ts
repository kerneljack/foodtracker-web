// Locale-independent string helpers. Never use `localeCompare` or `toLocale*Case` in the domain:
// they depend on the runtime's locale, so the same data would sort/group differently per device.
// Kotlin's `lowercase()` and `String.compareTo` (UTF-16 code units) are the behaviour being matched.

/** The key used for every case-insensitive grouping and sort in the app. */
export function lowerKey(text: string): string {
  return text.toLowerCase();
}

/** Compares two strings by their `lowerKey`, by UTF-16 code unit (not by locale rules). */
export function compareByLowerKey(a: string, b: string): number {
  const x = lowerKey(a);
  const y = lowerKey(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function equalsIgnoreCase(a: string, b: string): boolean {
  return lowerKey(a) === lowerKey(b);
}
