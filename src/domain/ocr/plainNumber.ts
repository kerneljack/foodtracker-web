/**
 * A scanned amount as text for an input box: as written on the packet, without padding. 19 -> "19", 4.2 -> "4.2", 0.03 -> "0.03".
 * (The app's usual number display rounds to one decimal, which would turn a salt of 0.03 g into 0.0: scanned values keep up to
 * three decimals.) Always a plain decimal with a point, so the app's own number parsing reads it back.
 */
export function plainNumber(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError(`not a finite number: ${value}`);
  return String(Number(value.toFixed(3)));
}
