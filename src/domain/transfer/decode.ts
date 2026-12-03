// Decoding of an untrusted export file into typed DTOs. Android relies on kotlinx.serialization
// for this; here it is a small hand-written reader so the project needs no schema library.
//
// Behaviour pinned by docs/adr/0007:
//  - unknown keys are ignored (forward compatibility);
//  - a missing OPTIONAL key decodes as absent, never an error;
//  - UUIDs are accepted in either case and normalised to lowercase;
//  - dates go through the one sanctioned decoder (`decodeIsoDate`);
//  - a file with a NEWER schemaVersion is rejected with a clear message.
//
// Deliberately stricter than Android in one respect: numbers must be finite (JSON.parse turns
// `1e999` into Infinity, which would poison every total), and the schema version is read FIRST so
// a newer file whose layout also changed reports "newer format" instead of a confusing shape error.
import { decodeIsoDate } from '../isoDate.ts';
import { isValidBarcode, normalizeBarcode } from '../lookup/barcode.ts';
import { normalizeUuid } from '../uuid.ts';
import { DataTransferError, invalidFormat, unsupportedSchemaVersion } from './errors.ts';
import {
  CURRENT_SCHEMA_VERSION,
  EXPORT_SCOPES,
  type ExportScope,
  type FoodItemDto,
  type FoodTrackerExportDto,
  type MealCategoryDto,
  type MealEntryDto,
  type NutrientFactDto,
  type RecipeDto,
  type RecipeIngredientDto,
} from './dto.ts';

type JsonObject = Record<string, unknown>;

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

/** `at('foodItems[0]', 'name')` -> 'foodItems[0].name'; at the root, just the key. */
function at(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`;
}

function fail(path: string, problem: string): never {
  throw invalidFormat(`${path}: ${problem}`);
}

/** Own properties only, so a key such as "constructor" can never read something inherited. */
function get(obj: JsonObject, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function asObject(value: unknown, path: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'expected an object');
  return value as JsonObject;
}

function readArray<T>(obj: JsonObject, key: string, path: string, each: (item: unknown, itemPath: string) => T): T[] {
  const value = get(obj, key);
  if (!Array.isArray(value)) fail(at(path, key), value === undefined ? 'missing (expected an array)' : 'expected an array');
  return value.map((item, i) => each(item, `${at(path, key)}[${i}]`));
}

function readString(obj: JsonObject, key: string, path: string): string {
  const value = get(obj, key);
  if (typeof value !== 'string') fail(at(path, key), value === undefined ? 'missing (expected a string)' : 'expected a string');
  // NUL truncates text in some storage layers; nothing legitimate contains one.
  if (value.includes('\0')) fail(at(path, key), 'contains a NUL character');
  return value;
}

function readNumber(obj: JsonObject, key: string, path: string): number {
  const value = get(obj, key);
  if (typeof value !== 'number') fail(at(path, key), value === undefined ? 'missing (expected a number)' : 'expected a number');
  if (!Number.isFinite(value)) fail(at(path, key), 'must be a finite number');
  return value;
}

function readInt32(obj: JsonObject, key: string, path: string): number {
  const value = readNumber(obj, key, path);
  if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) fail(at(path, key), 'expected a 32-bit integer');
  return value;
}

function readBoolean(obj: JsonObject, key: string, path: string): boolean {
  const value = get(obj, key);
  if (typeof value !== 'boolean') fail(at(path, key), value === undefined ? 'missing (expected true or false)' : 'expected true or false');
  return value;
}

function parseUuid(value: unknown, at: string): string {
  const id = typeof value === 'string' ? normalizeUuid(value) : null;
  if (id === null) fail(at, 'expected a UUID such as "E621E1F8-C36C-495A-93FC-0C247A3E6E5F"');
  return id;
}

function readUuid(obj: JsonObject, key: string, path: string): string {
  if (get(obj, key) === undefined) fail(at(path, key), 'missing (expected a UUID)');
  return parseUuid(get(obj, key), at(path, key));
}

function readDate(obj: JsonObject, key: string, path: string): number {
  const value = get(obj, key);
  if (typeof value !== 'string') fail(at(path, key), value === undefined ? 'missing (expected a date string)' : 'expected a date string');
  try {
    return decodeIsoDate(value);
  } catch {
    return fail(at(path, key), 'expected an ISO-8601 date with a UTC offset, such as "2026-08-23T14:30:00Z"');
  }
}

/** An optional field: absent and `null` both mean "not set". */
function isAbsent(obj: JsonObject, key: string): boolean {
  const value = get(obj, key);
  return value === undefined || value === null;
}

function optNumber(obj: JsonObject, key: string, path: string): number | undefined {
  return isAbsent(obj, key) ? undefined : readNumber(obj, key, path);
}

function optString(obj: JsonObject, key: string, path: string): string | undefined {
  return isAbsent(obj, key) ? undefined : readString(obj, key, path);
}

function optUuid(obj: JsonObject, key: string, path: string): string | undefined {
  return isAbsent(obj, key) ? undefined : readUuid(obj, key, path);
}

/** Copies only the optional keys that are present, so an absent key stays absent in the result. */
function withOptional<T extends object>(base: T, extra: Record<string, unknown>): T {
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) (base as Record<string, unknown>)[key] = value;
  }
  return base;
}

function decodeNutrientFact(item: unknown, path: string): NutrientFactDto {
  const o = asObject(item, path);
  return {
    id: readUuid(o, 'id', path),
    name: readString(o, 'name', path),
    value: readNumber(o, 'value', path),
    unit: readString(o, 'unit', path),
  };
}

/** A barcode is kept in Open Food Facts' form (a 12-digit UPC-A gets its leading 0), as the API stores it; one that is not valid is left as it is for the import limits to refuse. */
function optBarcode(obj: JsonObject, path: string): string | undefined {
  const raw = optString(obj, 'barcode', path);
  return raw !== undefined && isValidBarcode(raw) ? normalizeBarcode(raw) : raw;
}

/** The memo, trimmed; a blank one is the same as none (as the API treats it). */
function optNote(obj: JsonObject, path: string): string | undefined {
  const raw = optString(obj, 'note', path)?.trim();
  return raw === '' ? undefined : raw;
}

function decodePortion(item: unknown, path: string): { label: string; grams: number } {
  const o = asObject(item, path);
  return { label: readString(o, 'label', path).trim(), grams: readNumber(o, 'grams', path) };
}

function optPortions(obj: JsonObject, path: string): { label: string; grams: number }[] | undefined {
  return isAbsent(obj, 'portions') ? undefined : readArray(obj, 'portions', path, decodePortion);
}

function decodeFoodItem(item: unknown, path: string): FoodItemDto {
  const o = asObject(item, path);
  return withOptional(
    {
      id: readUuid(o, 'id', path),
      name: readString(o, 'name', path),
      carbsPer100g: readNumber(o, 'carbsPer100g', path),
      fatPer100g: readNumber(o, 'fatPer100g', path),
      proteinPer100g: readNumber(o, 'proteinPer100g', path),
      fiberPer100g: readNumber(o, 'fiberPer100g', path),
      isDeleted: readBoolean(o, 'isDeleted', path),
      createdDate: readDate(o, 'createdDate', path),
      updatedDate: readDate(o, 'updatedDate', path),
      nutrientFacts: readArray(o, 'nutrientFacts', path, decodeNutrientFact),
    },
    { gramsPerCup: optNumber(o, 'gramsPerCup', path), barcode: optBarcode(o, path), note: optNote(o, path), portions: optPortions(o, path) },
  );
}

function decodeIngredient(item: unknown, path: string): RecipeIngredientDto {
  const o = asObject(item, path);
  return withOptional(
    {
      id: readUuid(o, 'id', path),
      foodID: readUuid(o, 'foodID', path),
      portionGrams: readNumber(o, 'portionGrams', path),
    },
    { enteredAmount: optNumber(o, 'enteredAmount', path), enteredUnit: optString(o, 'enteredUnit', path) },
  );
}

function decodeRecipe(item: unknown, path: string): RecipeDto {
  const o = asObject(item, path);
  return withOptional(
    {
      id: readUuid(o, 'id', path),
      name: readString(o, 'name', path),
      isDeleted: readBoolean(o, 'isDeleted', path),
      createdDate: readDate(o, 'createdDate', path),
      updatedDate: readDate(o, 'updatedDate', path),
      ingredients: readArray(o, 'ingredients', path, decodeIngredient),
    },
    { cookedWeightGrams: optNumber(o, 'cookedWeightGrams', path), servings: optNumber(o, 'servings', path) },
  );
}

function decodeCategory(item: unknown, path: string): MealCategoryDto {
  const o = asObject(item, path);
  return {
    id: readUuid(o, 'id', path),
    name: readString(o, 'name', path),
    isCustom: readBoolean(o, 'isCustom', path),
    sortOrder: readInt32(o, 'sortOrder', path),
    createdDate: readDate(o, 'createdDate', path),
  };
}

function decodeEntry(item: unknown, path: string): MealEntryDto {
  const o = asObject(item, path);
  return withOptional(
    {
      id: readUuid(o, 'id', path),
      date: readDate(o, 'date', path),
      portionGrams: readNumber(o, 'portionGrams', path),
      createdDate: readDate(o, 'createdDate', path),
      updatedDate: readDate(o, 'updatedDate', path),
      categoryID: readUuid(o, 'categoryID', path),
    },
    {
      notes: optString(o, 'notes', path),
      foodID: optUuid(o, 'foodID', path),
      recipeID: optUuid(o, 'recipeID', path),
      enteredAmount: optNumber(o, 'enteredAmount', path),
      enteredUnit: optString(o, 'enteredUnit', path),
      enteredServings: optNumber(o, 'enteredServings', path),
    },
  );
}

/**
 * Parses and checks an export file. Throws `DataTransferError` ('invalid-format' or
 * 'unsupported-schema-version') and never anything else. Does NOT check cross-references — that
 * is `validateExport`, which the import must call before touching storage.
 */
export function decodeExport(json: string): FoodTrackerExportDto {
  // A UTF-8 byte-order mark (some editors add one) would make JSON.parse fail.
  const text = json.charCodeAt(0) === 0xfeff ? json.slice(1) : json;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalidFormat('the file is not valid JSON.');
  }
  const root = asObject(parsed, 'the file');

  // Read the version before anything else: a newer file may well have a different layout.
  const versionValue = get(root, 'schemaVersion');
  if (typeof versionValue !== 'number' || !Number.isInteger(versionValue)) {
    fail('schemaVersion', versionValue === undefined ? 'missing (expected an integer)' : 'expected an integer');
  }
  if (versionValue > CURRENT_SCHEMA_VERSION) throw unsupportedSchemaVersion(versionValue);
  if (versionValue < 1) fail('schemaVersion', 'expected 1 or higher');

  const scope = get(root, 'scope');
  if (typeof scope !== 'string' || !EXPORT_SCOPES.includes(scope as ExportScope)) {
    fail('scope', `expected one of ${EXPORT_SCOPES.map((s) => `"${s}"`).join(', ')}`);
  }

  return {
    schemaVersion: versionValue,
    exportedAt: readDate(root, 'exportedAt', ''),
    scope: scope as ExportScope,
    mealCategories: readArray(root, 'mealCategories', '', decodeCategory),
    foodItems: readArray(root, 'foodItems', '', decodeFoodItem),
    recipes: readArray(root, 'recipes', '', decodeRecipe),
    mealEntries: readArray(root, 'mealEntries', '', decodeEntry),
  };
}

export { DataTransferError };
