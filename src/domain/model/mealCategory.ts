// Port of android/.../domain/model/MealCategory.kt.
// Ids across the domain are lowercase UUID strings (docs/adr/0007: compare UUIDs case-insensitively,
// emit lowercase) — callers normalize at the boundary, so `===` is correct inside the domain.

export interface MealCategory {
  readonly id: string;
  readonly name: string;
  readonly isCustom: boolean;
  readonly sortOrder: number;
  /** Epoch milliseconds. */
  readonly createdDate: number;
}
