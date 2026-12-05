// Ported from the Android app's PortionUnit. Kept for the wire format and legacy rows only:
// the cups UI is removed (docs/adr/0004-cup-based-portions.md), but `enteredUnit` still
// round-trips through import/export. The values are the exact wire strings.

export type PortionUnit = 'g' | 'cups';

export const PORTION_UNIT_LABELS: Readonly<Record<PortionUnit, string>> = {
  g: 'Grams',
  cups: 'Cups',
};

/** Converts an amount in `unit` to grams. `gramsPerCup` is meaningless for grams. */
export function portionUnitToGrams(unit: PortionUnit, amount: number, gramsPerCup: number): number {
  return unit === 'cups' ? amount * gramsPerCup : amount;
}

/** Anything unrecognized (or missing) is grams, like `PortionUnit(rawValue:) ?? .grams` on iOS. */
export function portionUnitFromRaw(raw: string | null | undefined): PortionUnit {
  return raw === 'cups' ? 'cups' : 'g';
}
