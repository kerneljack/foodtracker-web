// Ported from android/.../data/transfer/TransferSerializationTest.kt (all 14 cases) + web-specific
// additions (marked below). docs/adr/0007-cross-platform-json-interchange.md is the spec these pin.
//
// The Android tests construct DTO objects and run them through kotlinx.serialization; there is no
// such layer here, so the "decode one DTO" cases decode a whole (minimal) export instead.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  DataTransferError,
  decodeExport,
  encodeExport,
  validateExport,
  type FoodItemDto,
  type FoodTrackerExportDto,
  type MealCategoryDto,
  type MealEntryDto,
  type RecipeDto,
} from '../../src/domain/index.ts';

const MICRO = String.fromCharCode(0x00b5);
const T0 = Date.UTC(2026, 0, 1);

// ---- builders -------------------------------------------------------------------------------

const foodDto = (overrides: Partial<FoodItemDto> = {}): FoodItemDto => ({
  id: randomUUID(),
  name: 'Test Food',
  carbsPer100g: 10,
  fatPer100g: 5,
  proteinPer100g: 2,
  fiberPer100g: 1,
  isDeleted: false,
  createdDate: T0,
  updatedDate: T0,
  nutrientFacts: [],
  ...overrides,
});

const categoryDto = (overrides: Partial<MealCategoryDto> = {}): MealCategoryDto => ({
  id: randomUUID(),
  name: 'Breakfast',
  isCustom: false,
  sortOrder: 0,
  createdDate: T0,
  ...overrides,
});

const recipeDto = (overrides: Partial<RecipeDto> = {}): RecipeDto => ({
  id: randomUUID(),
  name: 'R',
  isDeleted: false,
  createdDate: T0,
  updatedDate: T0,
  ingredients: [],
  ...overrides,
});

const entryDto = (categoryID: string, overrides: Partial<MealEntryDto> = {}): MealEntryDto => ({
  id: randomUUID(),
  date: T0,
  portionGrams: 100,
  createdDate: T0,
  updatedDate: T0,
  categoryID,
  ...overrides,
});

const minimalExport = (overrides: Partial<FoodTrackerExportDto> = {}): FoodTrackerExportDto => ({
  schemaVersion: CURRENT_SCHEMA_VERSION,
  exportedAt: T0,
  scope: 'full',
  mealCategories: [],
  foodItems: [],
  recipes: [],
  mealEntries: [],
  ...overrides,
});

const GOLDEN_PATH = 'tests/fixtures/ios-export-v1.json';
const goldenText = () => readFileSync(GOLDEN_PATH, 'utf8');
const goldenObject = () => JSON.parse(goldenText()) as Record<string, any>;

/** Runs `fn`, requires it to throw a DataTransferError, and returns it. */
function thrown(fn: () => unknown): DataTransferError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DataTransferError);
    return error as DataTransferError;
  }
  throw new Error('expected the call to throw a DataTransferError, but it returned normally');
}

// ---- ported: UUID handling ---------------------------------------------------------------------

describe('UUID handling', () => {
  it('UUID decodes case-insensitively but always encodes lowercase', () => {
    const uppercase = 'E621E1F8-C36C-495A-93FC-0C247A3E6E5F';
    const raw = goldenObject();
    raw.foodItems[0].nutrientFacts[0].id = uppercase;

    const dto = decodeExport(JSON.stringify(raw));
    expect(dto.foodItems[0]!.nutrientFacts[0]!.id).toBe(uppercase.toLowerCase());

    const reencoded = encodeExport(dto);
    expect(reencoded, 'expected a lowercase UUID').toContain(uppercase.toLowerCase());
    expect(reencoded, 'must not re-emit the uppercase form').not.toContain(uppercase);
  });
});

// ---- ported: dates --------------------------------------------------------------------------------

describe('date fields', () => {
  it('Instant fields use the exact wire string, never fractional seconds', () => {
    const dto = minimalExport({ mealCategories: [categoryDto({ createdDate: 1_756_000_000_123 })] });
    const json = encodeExport(dto);
    const wire = JSON.parse(json) as Record<string, any>;
    const dateStrings = [wire.exportedAt, wire.mealCategories[0].createdDate] as string[];
    for (const text of dateStrings) expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(wire.mealCategories[0].createdDate).toBe('2025-08-24T01:46:40Z'); // 123 ms floored away
    expect(json).not.toContain('.000');
  });
});

// ---- ported: encodeDefaults / explicitNulls traps -------------------------------------------------

describe('optional and required fields (ADR 0007 traps)', () => {
  it('a null optional field is omitted from the JSON entirely, never written as null', () => {
    for (const gramsPerCup of [null, undefined]) {
      const json = encodeExport(minimalExport({ foodItems: [foodDto({ gramsPerCup })] }));
      expect(json, 'gramsPerCup must be absent, not explicit null').not.toContain('gramsPerCup');
      expect(json).not.toContain('null');
    }
  });

  it('a non-null optional field is always included', () => {
    const json = encodeExport(minimalExport({ foodItems: [foodDto({ gramsPerCup: 90 })] }));
    expect(json).toContain('"gramsPerCup": 90');
  });

  it('decoding a legacy payload with the optional key entirely absent produces absent, not an error', () => {
    const raw = goldenObject();
    delete raw.foodItems[0].gramsPerCup;
    const dto = decodeExport(JSON.stringify(raw));
    expect(dto.foodItems[0]!.gramsPerCup).toBeUndefined();
    expect('gramsPerCup' in dto.foodItems[0]!).toBe(false);
  });

  it('a required non-optional field is always encoded regardless of its value', () => {
    const json = encodeExport(minimalExport({ foodItems: [foodDto({ isDeleted: false })] }));
    expect(json).toContain('"isDeleted": false');
  });
});

// ---- ported: decode / validate --------------------------------------------------------------------

describe('decode and validate', () => {
  it('decode rejects a file from a newer, unsupported schema version', () => {
    const error = thrown(() => decodeExport(JSON.stringify({ ...goldenObject(), schemaVersion: CURRENT_SCHEMA_VERSION + 1 })));
    expect(error.kind).toBe('unsupported-schema-version');
    expect(error.version).toBe(CURRENT_SCHEMA_VERSION + 1);
    expect(error.message).toContain('newer format');
  });

  it('validate rejects a recipe ingredient referencing a food id absent from the file', () => {
    const export_ = minimalExport({
      recipes: [recipeDto({ name: 'Bad Recipe', ingredients: [{ id: randomUUID(), foodID: randomUUID(), portionGrams: 100 }] })],
    });
    expect(thrown(() => validateExport(export_)).kind).toBe('invalid-reference');
  });

  it('validate rejects a diary entry referencing neither a food nor a recipe', () => {
    const category = categoryDto();
    const export_ = minimalExport({ mealCategories: [category], mealEntries: [entryDto(category.id)] });
    expect(thrown(() => validateExport(export_)).kind).toBe('invalid-reference');
  });

  it('validate rejects a diary entry referencing both a food and a recipe', () => {
    const category = categoryDto();
    const food = foodDto();
    const recipe = recipeDto();
    const export_ = minimalExport({
      mealCategories: [category],
      foodItems: [food],
      recipes: [recipe],
      mealEntries: [entryDto(category.id, { foodID: food.id, recipeID: recipe.id })],
    });
    expect(thrown(() => validateExport(export_)).kind).toBe('invalid-reference');
  });

  it('validate accepts a well-formed export with no cross-reference errors', () => {
    const category = categoryDto();
    const food = foodDto();
    const export_ = minimalExport({
      mealCategories: [category],
      foodItems: [food],
      mealEntries: [entryDto(category.id, { foodID: food.id })],
    });
    expect(() => validateExport(export_)).not.toThrow();
  });
});

// ---- ported: golden fixture -----------------------------------------------------------------------

describe('golden iOS-shaped fixture', () => {
  it('decodes with every field intact', () => {
    const dto = decodeExport(goldenText());

    expect(dto.schemaVersion).toBe(1);
    expect(dto.scope).toBe('full');
    expect(dto.exportedAt).toBe(Date.UTC(2026, 7, 23, 14, 30, 0));
    expect(dto.mealCategories).toHaveLength(2);
    expect(dto.foodItems).toHaveLength(2);
    expect(dto.recipes).toHaveLength(1);
    expect(dto.mealEntries).toHaveLength(2);

    const oats = dto.foodItems.find((f) => f.name === 'Rolled Oats')!;
    expect(oats.gramsPerCup).toBe(90);
    expect(oats.nutrientFacts).toHaveLength(2);
    expect(oats.isDeleted).toBe(false);
    expect(oats.createdDate).toBe(Date.UTC(2026, 0, 5, 12, 0, 0));

    const discontinued = dto.foodItems.find((f) => f.name === 'Discontinued Snack Bar')!;
    expect(discontinued.isDeleted).toBe(true);
    expect(discontinued.gramsPerCup, 'legacy-shaped food with an absent key must decode as absent').toBeUndefined();

    const cupsEntry = dto.mealEntries.find((e) => e.enteredUnit === 'cups')!;
    expect(cupsEntry.enteredAmount).toBe(2.5);
    expect(cupsEntry.notes).toBe('Breakfast, felt great');

    const legacyShaped = dto.mealEntries.find((e) => e.id === 'f2222222-2222-4222-8222-222222222222')!;
    expect(legacyShaped.notes, 'omitted notes key must decode as absent').toBeUndefined();
    expect(legacyShaped.enteredAmount, 'omitted enteredAmount key must decode as absent').toBeUndefined();
    expect(legacyShaped.enteredUnit, 'omitted enteredUnit key must decode as absent').toBeUndefined();
    expect(legacyShaped.recipeID).toBe(dto.recipes[0]!.id);
  });

  it('survives a decode-encode-decode round trip with an identical object graph', () => {
    const original = decodeExport(goldenText());
    const roundTripped = decodeExport(encodeExport(original));
    expect(roundTripped).toEqual(original);
  });

  it('passes cross-reference validation unchanged', () => {
    expect(() => validateExport(decodeExport(goldenText()))).not.toThrow();
  });
});

// ================================ Web-specific additions ========================================

describe('web-specific: decode rejects malformed files with a specific message', () => {
  it('rejects text that is not JSON, and roots that are not objects', () => {
    for (const text of ['', 'not json', '{"schemaVersion":', '[]', 'null', '42', '"str"']) {
      const error = thrown(() => decodeExport(text));
      expect(error.kind).toBe('invalid-format');
    }
  });

  it('accepts a leading UTF-8 byte-order mark', () => {
    const bom = String.fromCharCode(0xfeff);
    expect(decodeExport(bom + goldenText()).foodItems).toHaveLength(2);
  });

  it('reports the path of the offending field', () => {
    const raw = goldenObject();
    raw.foodItems[1].nutrientFacts = [{ id: randomUUID(), name: 'X', value: 'lots', unit: 'g' }];
    const error = thrown(() => decodeExport(JSON.stringify(raw)));
    expect(error.message).toContain('foodItems[1].nutrientFacts[0].value');
    expect(error.message).toContain('expected a number');
  });

  it.each([
    ['missing exportedAt', (r: any) => delete r.exportedAt, 'exportedAt'],
    ['missing scope', (r: any) => delete r.scope, 'scope'],
    ['unknown scope', (r: any) => (r.scope = 'everything'), 'scope'],
    ['missing foodItems', (r: any) => delete r.foodItems, 'foodItems'],
    ['foodItems not an array', (r: any) => (r.foodItems = {}), 'foodItems'],
    ['mealEntries is null', (r: any) => (r.mealEntries = null), 'mealEntries'],
    ['food without a name', (r: any) => delete r.foodItems[0].name, 'foodItems[0].name'],
    ['numeric name', (r: any) => (r.foodItems[0].name = 5), 'foodItems[0].name'],
    ['macro as a string', (r: any) => (r.foodItems[0].carbsPer100g = '66'), 'foodItems[0].carbsPer100g'],
    ['isDeleted as a string', (r: any) => (r.foodItems[0].isDeleted = 'false'), 'foodItems[0].isDeleted'],
    ['isDeleted as 0', (r: any) => (r.foodItems[0].isDeleted = 0), 'foodItems[0].isDeleted'],
    ['sortOrder fractional', (r: any) => (r.mealCategories[0].sortOrder = 1.5), 'mealCategories[0].sortOrder'],
    ['sortOrder beyond int32', (r: any) => (r.mealCategories[0].sortOrder = 3_000_000_000), 'mealCategories[0].sortOrder'],
    ['bad UUID', (r: any) => (r.foodItems[0].id = 'not-a-uuid'), 'foodItems[0].id'],
    ['UUID in braces', (r: any) => (r.foodItems[0].id = '{B1111111-1111-4111-8111-111111111111}'), 'foodItems[0].id'],
    ['short UUID Java would accept', (r: any) => (r.foodItems[0].id = '1-1-1-1-1'), 'foodItems[0].id'],
    ['numeric UUID', (r: any) => (r.foodItems[0].id = 12345), 'foodItems[0].id'],
    ['date without an offset', (r: any) => (r.mealEntries[0].date = '2026-08-20T08:00:00'), 'mealEntries[0].date'],
    ['date-only value', (r: any) => (r.mealEntries[0].date = '2026-08-20'), 'mealEntries[0].date'],
    ['numeric date', (r: any) => (r.mealEntries[0].date = 1_756_000_000), 'mealEntries[0].date'],
    ['impossible date', (r: any) => (r.mealEntries[0].date = '2026-02-30T00:00:00Z'), 'mealEntries[0].date'],
    ['NUL in a name', (r: any) => (r.foodItems[0].name = 'bad\0name'), 'foodItems[0].name'],
    ['entry without a category', (r: any) => delete r.mealEntries[0].categoryID, 'mealEntries[0].categoryID'],
    ['ingredient without a food', (r: any) => delete r.recipes[0].ingredients[0].foodID, 'recipes[0].ingredients[0].foodID'],
    ['non-object array element', (r: any) => (r.mealEntries[1] = 'x'), 'mealEntries[1]'],
    ['optional field of the wrong type', (r: any) => (r.foodItems[0].gramsPerCup = 'ninety'), 'foodItems[0].gramsPerCup'],
    ['notes not a string', (r: any) => (r.mealEntries[0].notes = 7), 'mealEntries[0].notes'],
  ])('rejects: %s', (_label, mutate, expectedPath) => {
    const raw = goldenObject();
    mutate(raw);
    const error = thrown(() => decodeExport(JSON.stringify(raw)));
    expect(error.kind).toBe('invalid-format');
    expect(error.message).toContain(expectedPath);
  });

  it('rejects numbers that parse to Infinity (1e999)', () => {
    const text = goldenText().replace('"carbsPer100g": 66.0', '"carbsPer100g": 1e999');
    expect(text).toContain('1e999');
    const error = thrown(() => decodeExport(text));
    expect(error.message).toContain('foodItems[0].carbsPer100g');
    expect(error.message).toContain('finite');
  });

  it('rejects schemaVersion that is missing, non-integer, non-numeric, zero or negative', () => {
    for (const bad of [undefined, 1.5, '1', null, 0, -3]) {
      const raw = goldenObject();
      if (bad === undefined) delete raw.schemaVersion;
      else raw.schemaVersion = bad;
      const error = thrown(() => decodeExport(JSON.stringify(raw)));
      expect(error.kind).toBe('invalid-format');
      expect(error.message).toContain('schemaVersion');
    }
  });

  it('reports a newer schemaVersion even when the rest of the file no longer matches', () => {
    // A future format may rename required fields; the user must still be told it is "newer".
    const error = thrown(() => decodeExport(JSON.stringify({ schemaVersion: 2, somethingNew: [1, 2, 3] })));
    expect(error.kind).toBe('unsupported-schema-version');
    expect(error.version).toBe(2);
  });
});

describe('web-specific: decode is liberal where the contract says so', () => {
  it('ignores unknown keys at every level', () => {
    const raw = goldenObject();
    raw.futureRootField = { a: 1 };
    raw.foodItems[0].futureField = true;
    raw.foodItems[0].nutrientFacts[0].futureField = [1];
    raw.mealEntries[0].futureField = 'x';
    const dto = decodeExport(JSON.stringify(raw));
    expect(dto).toEqual(decodeExport(goldenText()));
    expect(JSON.stringify(dto)).not.toContain('futureField');
  });

  it('treats an explicit null on an optional field as absent', () => {
    const raw = goldenObject();
    raw.foodItems[0].gramsPerCup = null;
    raw.mealEntries[0].notes = null;
    raw.mealEntries[0].enteredAmount = null;
    raw.mealEntries[0].enteredUnit = null;
    const dto = decodeExport(JSON.stringify(raw));
    expect('gramsPerCup' in dto.foodItems[0]!).toBe(false);
    expect('notes' in dto.mealEntries[0]!).toBe(false);
    expect('enteredUnit' in dto.mealEntries[0]!).toBe(false);
  });

  it('keeps an unrecognised enteredUnit as the raw string (it is treated as grams downstream)', () => {
    const raw = goldenObject();
    raw.mealEntries[0].enteredUnit = 'bogus';
    expect(decodeExport(JSON.stringify(raw)).mealEntries[0]!.enteredUnit).toBe('bogus');
  });

  it('normalises dates written with an offset or fractional seconds to the same instant', () => {
    const raw = goldenObject();
    raw.mealEntries[0].date = '2026-08-20T09:00:00.250+01:00';
    expect(decodeExport(JSON.stringify(raw)).mealEntries[0]!.date).toBe(Date.UTC(2026, 7, 20, 8, 0, 0, 250));
  });

  it('resolves references whose UUIDs differ only by case', () => {
    const raw = goldenObject();
    raw.mealEntries[0].categoryID = raw.mealCategories[0].id.toLowerCase();
    raw.mealEntries[1].categoryID = raw.mealCategories[0].id.toUpperCase();
    expect(() => validateExport(decodeExport(JSON.stringify(raw)))).not.toThrow();
  });

  it('is not affected by __proto__ / constructor keys in the input', () => {
    const text = goldenText().replace('"schemaVersion": 1,', '"schemaVersion": 1, "__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}},');
    expect(text).toContain('__proto__');
    const dto = decodeExport(text);
    expect(dto.foodItems).toHaveLength(2);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect((dto as unknown as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});

describe('web-specific: validate', () => {
  const wellFormed = () => decodeExport(goldenText());

  it('rejects a diary entry whose single reference dangles, in either direction', () => {
    const category = categoryDto();
    const food = foodDto();
    const recipe = recipeDto();
    const base = { mealCategories: [category], foodItems: [food], recipes: [recipe] };
    const dangling = [
      { foodID: randomUUID() }, // food not in the file
      { recipeID: randomUUID() }, // recipe not in the file
      { foodID: food.id, recipeID: randomUUID() }, // valid food + dangling recipe: Android lets this through
      { recipeID: recipe.id, foodID: randomUUID() }, // valid recipe + dangling food: Android lets this through
    ];
    for (const refs of dangling) {
      const export_ = minimalExport({ ...base, mealEntries: [entryDto(category.id, refs)] });
      expect(thrown(() => validateExport(export_)).kind).toBe('invalid-reference');
    }
  });

  it('accepts entries that reference an archived food or recipe, and either explicit null', () => {
    const category = categoryDto();
    const food = foodDto({ isDeleted: true });
    const recipe = recipeDto({ isDeleted: true });
    const export_ = minimalExport({
      mealCategories: [category],
      foodItems: [food],
      recipes: [recipe],
      mealEntries: [
        entryDto(category.id, { foodID: food.id, recipeID: null }),
        entryDto(category.id, { recipeID: recipe.id, foodID: null }),
      ],
    });
    expect(() => validateExport(export_)).not.toThrow();
  });

  it('accepts a completely empty export', () => {
    expect(() => validateExport(minimalExport())).not.toThrow();
  });

  it('rejects a newer schema version on a hand-built object too', () => {
    expect(thrown(() => validateExport(minimalExport({ schemaVersion: 2 }))).kind).toBe('unsupported-schema-version');
  });

  it('names the kind of thing that has a duplicate id', () => {
    const dup = randomUUID();
    const food = foodDto();
    const cases: [string, Partial<FoodTrackerExportDto>][] = [
      ['meal categories', { mealCategories: [categoryDto({ id: dup }), categoryDto({ id: dup })] }],
      ['foods', { foodItems: [foodDto({ id: dup }), foodDto({ id: dup })] }],
      ['recipes', { recipes: [recipeDto({ id: dup }), recipeDto({ id: dup })] }],
      [
        'nutrient facts',
        {
          foodItems: [
            foodDto({ nutrientFacts: [{ id: dup, name: 'a', value: 1, unit: 'g' }] }),
            foodDto({ nutrientFacts: [{ id: dup, name: 'b', value: 1, unit: 'g' }] }),
          ],
        },
      ],
      [
        'recipe ingredients',
        {
          foodItems: [food],
          recipes: [
            recipeDto({ ingredients: [{ id: dup, foodID: food.id, portionGrams: 1 }] }),
            recipeDto({ ingredients: [{ id: dup, foodID: food.id, portionGrams: 1 }] }),
          ],
        },
      ],
    ];
    for (const [what, patch] of cases) {
      const error = thrown(() => validateExport(minimalExport(patch)));
      expect(error.kind).toBe('invalid-reference');
      expect(error.message).toContain(what);
      expect(error.message).toContain(dup);
    }
    const category = categoryDto();
    const entries = [entryDto(category.id, { id: dup, foodID: food.id }), entryDto(category.id, { id: dup, foodID: food.id })];
    const error = thrown(() => validateExport(minimalExport({ mealCategories: [category], foodItems: [food], mealEntries: entries })));
    expect(error.message).toContain('diary entries');
  });

  it('the golden file with one id duplicated is rejected', () => {
    const dto = wellFormed();
    dto.foodItems[1]!.id = dto.foodItems[0]!.id;
    expect(thrown(() => validateExport(dto)).message).toContain('foods');
  });
});

describe('web-specific: encode', () => {
  it('writes only the contract fields: extra properties on the input never reach the file', () => {
    const food = { ...foodDto(), passwordHash: 'secret', user_id: 'u1' } as FoodItemDto;
    const category = { ...categoryDto(), user_id: 'u1' } as MealCategoryDto;
    const json = encodeExport(minimalExport({ foodItems: [food], mealCategories: [category] }));
    expect(json).not.toContain('secret');
    expect(json).not.toContain('user_id');
    expect(json).not.toContain('passwordHash');
  });

  it('refuses to export a non-finite number instead of writing null', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => encodeExport(minimalExport({ foodItems: [foodDto({ carbsPer100g: bad })] }))).toThrow(RangeError);
      expect(() => encodeExport(minimalExport({ foodItems: [foodDto({ gramsPerCup: bad })] }))).toThrow(RangeError);
    }
  });

  it('writes every date as the strict wire string, whatever sub-second part the input had', () => {
    const json = encodeExport(minimalExport({ exportedAt: Date.UTC(2026, 7, 23, 14, 30, 0, 999), mealCategories: [categoryDto({ createdDate: -1 })] }));
    const wire = JSON.parse(json) as Record<string, any>;
    expect(wire.exportedAt).toBe('2026-08-23T14:30:00Z');
    expect(wire.mealCategories[0].createdDate).toBe('1969-12-31T23:59:59Z');
  });

  it('omits an absent optional on every entity but keeps empty strings and zeros', () => {
    const category = categoryDto();
    const food = foodDto({ gramsPerCup: 0 });
    const json = encodeExport(
      minimalExport({
        mealCategories: [category],
        foodItems: [food],
        mealEntries: [
          entryDto(category.id, { foodID: food.id, notes: '', enteredAmount: 0, enteredUnit: 'g' }),
          entryDto(category.id, { foodID: food.id }),
        ],
      }),
    );
    const wire = JSON.parse(json) as Record<string, any>;
    expect(wire.foodItems[0].gramsPerCup).toBe(0);
    expect(wire.mealEntries[0].notes).toBe('');
    expect(wire.mealEntries[0].enteredAmount).toBe(0);
    expect(Object.keys(wire.mealEntries[1]).sort()).toEqual(['categoryID', 'createdDate', 'date', 'foodID', 'id', 'portionGrams', 'updatedDate']);
  });

  it('uses the exact wire names for the ID-suffixed fields', () => {
    const wire = JSON.parse(encodeExport(decodeExport(goldenText()))) as Record<string, any>;
    expect(wire.mealEntries[0]).toHaveProperty('categoryID');
    expect(wire.mealEntries[0]).toHaveProperty('foodID');
    expect(wire.mealEntries[1]).toHaveProperty('recipeID');
    expect(wire.recipes[0].ingredients[0]).toHaveProperty('foodID');
    expect(JSON.stringify(wire)).not.toMatch(/"(categoryId|foodId|recipeId)"/);
  });

  it('round-trips the micro sign in a unit byte-for-byte, and does not turn it into Greek mu', () => {
    const food = foodDto({ nutrientFacts: [{ id: randomUUID(), name: 'Vitamin B12', value: 2.4, unit: `${MICRO}g` }] });
    const back = decodeExport(encodeExport(minimalExport({ foodItems: [food] })));
    const unit = back.foodItems[0]!.nutrientFacts[0]!.unit;
    expect(unit.codePointAt(0)).toBe(0x00b5);
    expect(unit).toBe(`${MICRO}g`);
  });

  it('round-trips awkward text: emoji, quotes, newlines, a lone backslash', () => {
    const name = 'Crème brûlée 🍮 "quoted"\nnew line \\ back';
    const food = foodDto({ name });
    expect(decodeExport(encodeExport(minimalExport({ foodItems: [food] }))).foodItems[0]!.name).toBe(name);
  });

  it('round-trips a large export (5,000 entries) intact and quickly enough', () => {
    const category = categoryDto();
    const food = foodDto();
    const entries = Array.from({ length: 5000 }, (_, i) => entryDto(category.id, { foodID: food.id, date: T0 + i * 60_000, portionGrams: i + 0.5 }));
    const original = minimalExport({ mealCategories: [category], foodItems: [food], mealEntries: entries });
    const started = performance.now();
    const back = decodeExport(encodeExport(original));
    validateExport(back);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(back.mealEntries).toHaveLength(5000);
    expect(back.mealEntries[4999]!.portionGrams).toBe(4999.5);
  });
});

describe('web-specific: the golden fixture', () => {
  const androidCopy = '../android/app/src/test/resources/ios-export-v1.json';

  it.skipIf(!existsSync(androidCopy))('is byte-identical to the Android copy (they must not drift apart)', () => {
    expect(readFileSync(GOLDEN_PATH, 'utf8')).toBe(readFileSync(androidCopy, 'utf8'));
  });

  it('exports in the same scope shape it was imported in, with lowercase ids', () => {
    const wire = JSON.parse(encodeExport(decodeExport(goldenText()))) as Record<string, any>;
    expect(wire.scope).toBe('full');
    expect(wire.schemaVersion).toBe(1);
    const ids = JSON.stringify(wire).match(/"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/gi) ?? [];
    expect(ids.length).toBeGreaterThan(10);
    for (const id of ids) expect(id).toBe(id.toLowerCase());
  });
});
