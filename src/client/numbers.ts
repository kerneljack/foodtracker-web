// Parsing of numbers typed into editable fields (docs/adr/0009: accept "." only, reject garbage with
// a message; never use the browser's locale). Blank means 0, as on the native apps ("0 means blank").

/** Returns the number, or null when the text is not a plain non-negative decimal like "12", "12.5" or ".5". */
export function parseDecimal(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  if (!/^(\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** Same, but a blank field means "not entered" (null) and garbage is `'invalid'`. */
export function parseOptionalDecimal(text: string): number | null | 'invalid' {
  if (text.trim() === '') return null;
  return parseDecimal(text) ?? 'invalid';
}
