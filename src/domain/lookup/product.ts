// A product as Open Food Facts describes it, reduced to what this app uses: a name, per-100g values, and the vitamins and minerals it
// lists. Only the `_100g` fields are ever read (never per-serving, never "prepared"). Community data: every number here is checked by
// `checkProduct` before the person can use it, and the person always confirms.
export interface LookupExtra {
  name: string;
  value: number;
  unit: string;
}

export interface LookupProduct {
  barcode: string;
  name: string;
  brand: string | null;
  countries: string[];
  /** Open Food Facts' own 0..1 score of how much of the entry is filled in */
  completeness: number | null;
  /** what the values are per: grams, or millilitres (liquids, oils, sauces) */
  per: '100g' | '100ml';
  carbs: number | null;
  fat: number | null;
  protein: number | null;
  fiber: number | null;
  sugars: number | null;
  saturates: number | null;
  salt: number | null;
  energyKcal: number | null;
  extras: LookupExtra[];
}

const MICRO = '\u00B5g';
/** Open Food Facts key -> the app's own nutrient name, unit, and the factor from the grams Open Food Facts stores. */
const EXTRAS: readonly (readonly [key: string, name: string, unit: string, factor: number])[] = [
  ['calcium', 'Calcium', 'mg', 1e3],
  ['iron', 'Iron', 'mg', 1e3],
  ['potassium', 'Potassium', 'mg', 1e3],
  ['magnesium', 'Magnesium', 'mg', 1e3],
  ['zinc', 'Zinc', 'mg', 1e3],
  ['phosphorus', 'Phosphorus', 'mg', 1e3],
  ['cholesterol', 'Cholesterol', 'mg', 1e3],
  ['chloride', 'Chloride', 'mg', 1e3],
  ['copper', 'Copper', 'mg', 1e3],
  ['manganese', 'Manganese', 'mg', 1e3],
  ['iodine', 'Iodine', MICRO, 1e6],
  ['selenium', 'Selenium', MICRO, 1e6],
  ['vitamin-a', 'Vitamin A', MICRO, 1e6],
  ['vitamin-c', 'Vitamin C', 'mg', 1e3],
  ['vitamin-d', 'Vitamin D', MICRO, 1e6],
  ['vitamin-e', 'Vitamin E', 'mg', 1e3],
  ['vitamin-k', 'Vitamin K', MICRO, 1e6],
  ['vitamin-b6', 'Vitamin B6', 'mg', 1e3],
  ['vitamin-b12', 'Vitamin B12', MICRO, 1e6],
  ['vitamin-b1', 'Thiamin', 'mg', 1e3],
  ['vitamin-b2', 'Riboflavin', 'mg', 1e3],
  ['vitamin-pp', 'Niacin', 'mg', 1e3],
  ['vitamin-b9', 'Folate', MICRO, 1e6],
  ['biotin', 'Biotin', MICRO, 1e6],
];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A finite, non-negative number from a value that may be a number or a numeric string; otherwise null. */
function amount(value: unknown): number | null {
  // decimal numbers only: Number() would also read "0x10" as 16
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** "en:united-kingdom" -> "United Kingdom". */
function countryName(tag: string): string {
  return tag
    .replace(/^[a-z]{2}:/, '')
    .split('-')
    .map((word) => (word === '' ? word : word[0]!.toUpperCase() + word.slice(1)))
    .join(' ');
}

const LIQUID_UNITS = new Set(['ml', 'cl', 'dl', 'l', 'fl oz', 'fl.oz', 'oz fl']);

/**
 * Whether the `_100g` values are really per 100 ml. Open Food Facts documents only "100g" and "serving" for `nutrition_data_per` and writes
 * the per-100 ml values of a liquid into the same `_100g` fields (a real answer for a 330 ml cola says "100g"), so the pack's own
 * quantity decides: "330 ml", "1 l", "6 x 33 cl", or a quantity unit of ml/cl/l.
 */
function isLiquid(product: Record<string, unknown>, perText: string): boolean {
  if (/ml/.test(perText)) return true;
  for (const key of ['product_quantity_unit', 'serving_quantity_unit']) {
    const unit = product[key];
    if (typeof unit === 'string' && LIQUID_UNITS.has(unit.trim().toLowerCase())) return true;
  }
  const quantity = product['quantity'];
  return typeof quantity === 'string' && /\d\s*(ml|cl|dl|l|litres?|liters?|fl\.?\s*oz)\b/i.test(quantity);
}

/** The product from an Open Food Facts product answer, or null when there is none (status 0: not found or an invalid code). */
export function parseOffProduct(answer: unknown): LookupProduct | null {
  if (!isObject(answer) || answer['status'] !== 1 || !isObject(answer['product'])) return null;
  const product = answer['product'];
  const nutriments = isObject(product['nutriments']) ? product['nutriments'] : {};
  const per100 = (key: string) => amount(nutriments[`${key}_100g`]);
  const salt = per100('salt');

  const extras: LookupExtra[] = [];
  for (const [key, name, unit, factor] of EXTRAS) {
    const grams = per100(key);
    // Open Food Facts writes 0 for most vitamins and minerals a packet does not declare: a zero is "not given", never a fact worth adding.
    if (grams !== null && grams > 0 && grams < 100) extras.push({ name, unit, value: Number((grams * factor).toPrecision(4)) });
  }
  const sodium = per100('sodium');
  if (salt === null && sodium !== null && sodium > 0 && sodium < 100) extras.push({ name: 'Sodium', unit: 'mg', value: Number((sodium * 1e3).toPrecision(4)) });

  const brand = typeof product['brands'] === 'string' ? (product['brands'].split(',')[0] ?? '').trim() : '';
  const tags = Array.isArray(product['countries_tags']) ? product['countries_tags'].filter((t): t is string => typeof t === 'string') : [];
  const perText = typeof product['nutrition_data_per'] === 'string' ? product['nutrition_data_per'].toLowerCase() : '100g';
  return {
    barcode: typeof product['code'] === 'string' ? product['code'] : typeof answer['code'] === 'string' ? answer['code'] : '',
    name: typeof product['product_name'] === 'string' ? product['product_name'].trim() : '',
    brand: brand === '' ? null : brand,
    countries: tags.map(countryName),
    completeness: amount(product['completeness']),
    per: isLiquid(product, perText) ? '100ml' : '100g',
    carbs: per100('carbohydrates'),
    fat: per100('fat'),
    protein: per100('proteins'),
    fiber: per100('fiber'),
    sugars: per100('sugars'),
    saturates: per100('saturated-fat'),
    salt,
    energyKcal: per100('energy-kcal'),
    extras,
  };
}

/** The food's name as "Brand Product": the brand is left off when the product's own name already starts with it. */
export function productDisplayName(product: LookupProduct): string {
  const name = product.name;
  if (product.brand === null) return name;
  if (name === '') return product.brand;
  return name.toLowerCase().startsWith(product.brand.toLowerCase()) ? name : `${product.brand} ${name}`;
}

/** Values given per 100 ml, restated per 100 g from what 100 ml weighs. A product already per 100 g is returned as it is. */
export function perHundredGrams(product: LookupProduct, gramsPer100ml: number | null): LookupProduct {
  if (product.per === '100g') return product;
  if (gramsPer100ml === null || !(gramsPer100ml > 0)) return product;
  const k = 100 / gramsPer100ml;
  const scale = (value: number | null) => (value === null ? null : Number((value * k).toPrecision(6)));
  return {
    ...product,
    per: '100g',
    carbs: scale(product.carbs),
    fat: scale(product.fat),
    protein: scale(product.protein),
    fiber: scale(product.fiber),
    sugars: scale(product.sugars),
    saturates: scale(product.saturates),
    salt: scale(product.salt),
    energyKcal: scale(product.energyKcal),
    extras: product.extras.map((e) => ({ ...e, value: Number((e.value * k).toPrecision(4)) })),
  };
}
