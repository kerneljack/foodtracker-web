// Label scanning (docs/adr/0008 "Web version"): reading the per-100g values off a nutrition table, from the text boxes the
// OCR found (each with its position).
//
// WHY BY ORDER, NOT BY ROW. On a photo of a curved or tilted packet the value column drifts down (or up) relative to the names:
// "Fat" can sit level with the value that belongs to "of which saturates". Matching a name to the value on its own row is then
// WRONG. The rows are still in the same ORDER though, so this pairs the nth nutrient name with the nth amount of the per-100g
// column. If the two lists cannot be made the same length, or the answer contradicts itself, it refuses: no number is better
// than a wrong one. (Measured on six real packet photos: 34 of 40 printed values right, 0 wrong, the rest refused.)
import type { OcrBox } from './types.ts';

/** Per-100g values found on a label. No calories: the app derives them from carbs, fat and protein. */
export interface ParsedNutritionLabel {
  carbsPer100g: number | null;
  fatPer100g: number | null;
  proteinPer100g: number | null;
  fiberPer100g: number | null;
  sugarPer100g: number | null;
  saturatedFatPer100g: number | null;
  saltPer100g: number | null;
}

export function emptyLabel(): ParsedNutritionLabel {
  return { carbsPer100g: null, fatPer100g: null, proteinPer100g: null, fiberPer100g: null, sugarPer100g: null, saturatedFatPer100g: null, saltPer100g: null };
}

export function isEmptyLabel(label: ParsedNutritionLabel): boolean {
  return Object.values(label).every((v) => v === null);
}

/** A vitamin or mineral row read off the table ("Calcium (mg)  124mg"): the name in the app's wording, the number as printed, the unit as printed. */
export interface ScannedNutrient {
  name: string;
  value: number;
  /** "g", "mg" or the micro sign + "g" (the app's three nutrient units) */
  unit: string;
}

export interface TableResult {
  label: ParsedNutritionLabel;
  /** vitamins and minerals found IN the table; empty unless they could be paired with their amounts with certainty */
  extras: ScannedNutrient[];
  /** one line saying how the answer was reached, or why there is none (shown under "Show what the scanner read") */
  how: string;
}

/** `other`: a row in grams that the app does not store (mono-unsaturates, polyunsaturates, trans fat, starch, water, ash, alcohol, lactose). It has an amount in the column, so it must
 *  take its place in the order, or every amount below it would be paired with the wrong name. */
type Role = 'energy' | 'fat' | 'sat' | 'carbs' | 'sugars' | 'fibre' | 'protein' | 'salt' | 'other';

const FIELD: Record<Exclude<Role, 'energy' | 'other'>, keyof ParsedNutritionLabel> = {
  fat: 'fatPer100g',
  sat: 'saturatedFatPer100g',
  carbs: 'carbsPer100g',
  sugars: 'sugarPer100g',
  fibre: 'fiberPer100g',
  protein: 'proteinPer100g',
  salt: 'saltPer100g',
};

interface Spot extends OcrBox {
  cx: number;
  cy: number;
}
interface Named extends Spot {
  role: Exclude<Role, 'energy'>;
}
interface Amount extends Spot {
  value: number;
}

/** Round numbers that head a column ("100g", "50g") rather than being a nutrient amount. */
const COLUMN_HEADERS = new Set([100, 50, 30, 25, 20, 10, 40, 45, 75, 125, 150, 200, 250]);

/** "100g" on its own, or "100g provides:" / "100g" followed by words: the heading of a column of amounts, not an amount. A real amount is
 *  only the number and its unit ("9.1g"), so words after the "g" mean a heading. */
const isColumnHeader = (text: string) => /^\d+\s*g(?![a-z0-9.,])/i.test(text.trim());

const letters = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '');
const squash = (text: string) => text.replace(/\s+/g, '');

/** Which nutrient a row name is. "of which ..." sub-rows are the saturates under Fat and the sugars under Carbohydrate, by position
 *  (the reader often garbles the second word: "ofwhichaurt"). Row names in other languages are recognised by their English word. */
function roleOf(text: string, previousMain: 'fat' | 'carbs' | null): Role | null {
  const c = letters(text);
  const low = text.toLowerCase();
  if (c.includes('energy') || c.includes('enerji') || c.includes('energie')) return 'energy';
  // sub-rows that are not saturates although they may contain the word ("mono-saturates", "polyunsaturates") or are not stored at all
  if (c.includes('mono') || c.includes('poly') || c.includes('unsaturat') || c.includes('trans') || c.includes('starch')) return 'other';
  // water, ash, alcohol, and the individual sugars (glucose, fructose, ...): rows in grams that the app does not store. A row that says
  // "sugars" is still the sugars row ("of which sugars (glucose, fructose)").
  if (!c.includes('sugar') && (c === 'water' || c.startsWith('water') || c.includes('moisture') || c === 'ash' || c.startsWith('alcohol') || /glucose|fructose|galactose|sucrose|maltose|lactose/.test(c))) return 'other';
  if (c.includes('saturat')) return 'sat';
  if (c.includes('sugar') || c.includes('suga')) return 'sugars';
  if (/(^|[^a-z])fat([^a-z]|$)/.test(low)) return 'fat';
  if (c.includes('carbohyd') || c.startsWith('carbo')) return 'carbs';
  if (c.includes('protein')) return 'protein';
  if (c.includes('fibre') || c.includes('fiber')) return 'fibre';
  if (/(^|[^a-z])salt([^a-z]|$)/.test(low) || c.startsWith('salt')) return 'salt';
  // "of which" is read as "ofwhich", "ofwhihugas", "oFwichars", "ofichare" ... on a curved packet: any word of six letters or more that starts
  // with "of" is taken as the "of which" prefix (its second word is unreliable anyway, so the row is named by its position instead)
  if (c.includes('ofwhich') || (c.length >= 6 && c.startsWith('of'))) return previousMain === 'fat' ? 'sat' : previousMain === 'carbs' ? 'sugars' : null;
  return null;
}

/** "3.8g", "25,8g", "0.12g" -> the number. Milligram, microgram and kJ/kcal amounts are not per-100g macro amounts. Two things the printed
 *  label does that a plain number pattern misses: "<0.01g" ("less than"; taken as printed, 0.01), and a zero that the reader returns as the
 *  letter O ("Og" for 0 g, "1O.5g"): O is taken for 0 only inside a number that ends in the unit. */
function gramsOf(text: string): number | null {
  const m = /^[<\u2264]?([\dOo]+(?:[.,][\dOo]+)?)(mg|ug|g)/i.exec(squash(text));
  return m && (m[2] as string).toLowerCase() === 'g' ? Number((m[1] as string).replace(/[Oo]/g, '0').replace(',', '.')) : null;
}

/** "nil" (none) and "trace" (too little to measure) are how UK labels print a zero ("Fibre  nil"). They take their row's place in the column like any
 *  amount, as 0 g; without them every amount below would be paired with the wrong name. */
const isZeroWord = (text: string) => /^(nil|trace)$/i.test(text.trim());

/** A bare number with no unit ("15.5", "<0.1"): only meaningful when the row names carry the unit ("Fat (g)"). */
function bareNumberOf(text: string): number | null {
  const m = /^[<\u2264]?(\d+(?:[.,]\d+)?)$/.exec(squash(text));
  return m ? Number((m[1] as string).replace(',', '.')) : null;
}

/** A number whose "g" was read as a 9 ("129" for 12 g, "6.79" for 6.7 g). Only used when the column cannot add up without it. */
function misreadGramsOf(text: string): number | null {
  const m = /^(\d+(?:[.,]\d)?)9$/.exec(squash(text));
  return m ? Number((m[1] as string).replace(',', '.')) : null;
}

/** The vitamins and minerals a label commonly lists, by how the row is named, in the app's own wording. A row not in this list is simply
 *  not read (and stops the extras being read at all, see readExtras: the amounts could no longer be matched to names with certainty). */
const MICRONUTRIENTS: [RegExp, string][] = [
  [/calcium/, 'Calcium'],
  [/sodium/, 'Sodium'],
  [/potassium/, 'Potassium'],
  [/magnesium/, 'Magnesium'],
  [/(^|[^a-z])iron([^a-z]|$)/, 'Iron'],
  [/zinc/, 'Zinc'],
  [/phosph/, 'Phosphorus'],
  [/cholesterol/, 'Cholesterol'],
  [/iodine/, 'Iodine'],
  [/selenium/, 'Selenium'],
  [/vitamin\s*b\s*12|cobalamin/, 'Vitamin B12'],
  [/vitamin\s*b\s*6|pyridox/, 'Vitamin B6'],
  [/vitamin\s*a([^a-z]|$)|retinol/, 'Vitamin A'],
  [/vitamin\s*c([^a-z]|$)|ascorbic/, 'Vitamin C'],
  [/vitamin\s*d([^a-z]|$)/, 'Vitamin D'],
  [/vitamin\s*e([^a-z]|$)/, 'Vitamin E'],
  [/vitamin\s*k([^a-z]|$)/, 'Vitamin K'],
  [/thiamin/, 'Thiamin'],
  [/riboflavin/, 'Riboflavin'],
  [/niacin/, 'Niacin'],
  [/folic|folate/, 'Folate'],
  [/biotin/, 'Biotin'],
  [/chloride/, 'Chloride'],
  [/(^|[^a-z])copper([^a-z]|$)/, 'Copper'],
  [/manganese/, 'Manganese'],
];

function microNameOf(text: string): string | null {
  const low = text.toLowerCase();
  for (const [pattern, name] of MICRONUTRIENTS) if (pattern.test(low)) return name;
  return null;
}

/** "124mg", "0.4mg (15% RI)", "30ug", "30\u00B5g", "2.5g" -> number and unit, in the app's three units (g, mg, micro sign + g). */
function nutrientAmountOf(text: string): { value: number; unit: string } | null {
  const m = /^[<\u2264]?([\dOo]+(?:[.,][\dOo]+)?)\s*(mcg|mg|ug|[\u00B5\u03BC]g|g)(?![a-z])/i.exec(text.trim());
  if (!m) return null;
  const unit = (m[2] as string).toLowerCase();
  return { value: Number((m[1] as string).replace(/[Oo]/g, '0').replace(',', '.')), unit: unit === 'g' ? 'g' : unit === 'mg' ? 'mg' : '\u00B5g' };
}

const spot = (box: OcrBox): Spot => ({ ...box, cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2 });

/**
 * Vitamins and minerals in the same table ("Calcium (mg)  124mg"). They are read only when it is CERTAIN which amount belongs to which
 * name: every name row of the table (the macros already read, plus the listed vitamins and minerals) is sorted top to bottom, every amount
 * in the per-100g column (grams, milligrams, micrograms) too, and the two lists must be the same length and agree on every macro already
 * read. Any other row (an unlisted mineral, a name that could not be read) breaks the count, and then NOTHING extra is returned: the macros
 * stand, and a missing extra is better than a wrong one.
 */
function readExtras(spots: Spot[], names: Named[], column: Amount[], label: ParsedNutritionLabel, left: number, right: number, tableTop: number): ScannedNutrient[] {
  const first = column[0] as Amount;
  const amounts: { cy: number; value: number; unit: string }[] = column.map((c) => ({ cy: c.cy, value: c.value, unit: 'g' }));
  for (const box of spots) {
    const a = nutrientAmountOf(box.text);
    if (!a || a.unit === 'g' || box.x0 < left - 15 || box.x0 > right || box.cy < first.cy - 30) continue;
    amounts.push({ cy: box.cy, ...a });
  }
  const bottom = Math.max(...amounts.map((a) => a.cy)) + 160;
  const micros: (Spot & { name: string })[] = [];
  for (const box of [...spots].sort((a, b) => a.cy - b.cy)) {
    if (!(box.x0 < left - 20 && box.cy > tableTop && box.cy < bottom) || names.some((n) => n.x0 === box.x0 && n.y0 === box.y0)) continue;
    const name = microNameOf(box.text);
    if (name && !micros.some((m) => m.name === name)) micros.push({ ...box, name });
  }
  if (micros.length === 0) return [];
  const rows = [...names.map((n) => ({ cy: n.cy, macro: n.role as string | null, name: '' })), ...micros.map((m) => ({ cy: m.cy, macro: null, name: m.name }))].sort((a, b) => a.cy - b.cy);
  amounts.sort((a, b) => a.cy - b.cy);
  if (rows.length !== amounts.length) return [];
  const extras: ScannedNutrient[] = [];
  for (const [i, row] of rows.entries()) {
    const amount = amounts[i] as { value: number; unit: string };
    if (row.macro === 'other') {
      if (amount.unit !== 'g') return [];
    } else if (row.macro !== null) {
      // a macro must still land on the value it was given, in grams
      if (amount.unit !== 'g' || label[FIELD[row.macro as keyof typeof FIELD]] !== amount.value) return [];
    } else {
      extras.push({ name: row.name, value: amount.value, unit: amount.unit });
    }
  }
  return extras;
}

export function parseLabelTable(boxes: readonly OcrBox[]): TableResult {
  const refuse = (how: string): TableResult => ({ label: emptyLabel(), extras: [], how });
  const spots = boxes.filter((b) => b.text.trim() !== '').map(spot);

  // 1. where the Energy row is (it heads the table: a round "100g" above it is a column header, not an amount)
  const energyY = spots.filter((b) => roleOf(b.text, null) === 'energy').reduce((least, b) => Math.min(least, b.cy), Infinity);

  // 2. the amounts in grams. A round "100g" above the Energy row heads the column; it is not a value. Nothing well above the Energy row is an
  //    amount of the table either: that is the rest of the packet ("240g" net weight printed above the table). "Well above" leaves two rows
  //    of room, for the value column of a curved packet drifting up against its names.
  const energyHeight = spots.filter((b) => roleOf(b.text, null) === 'energy').reduce((h, b) => Math.max(h, b.y1 - b.y0), 0);
  const aboveTable = (box: Spot) => energyY < Infinity && box.cy < energyY - 2 * Math.max(energyHeight, 20);
  let amounts: Amount[] = [];
  for (const box of spots) {
    const value = gramsOf(box.text);
    if (value === null || aboveTable(box)) continue;
    if (COLUMN_HEADERS.has(value) && isColumnHeader(box.text) && box.cy < energyY - 10) continue;
    amounts.push({ ...box, value });
  }
  // Some tables print the unit in the row name ("Fat (g)") and only the number in the column. That is read only when NO amount with a
  // "g" exists anywhere, and only if every row name says "(g)" (checked below); the Energy rows' numbers are then dropped.
  let bare = false;
  if (amounts.length === 0) {
    for (const box of spots) {
      const value = bareNumberOf(box.text);
      if (value !== null) amounts.push({ ...box, value });
    }
    bare = amounts.length > 0;
  }
  if (amounts.length === 0) return refuse('no amounts in grams were found');
  // "nil" and "trace" join the amounts as 0 (only beside real amounts: on their own they are not a column)
  for (const box of spots) if (isZeroWord(box.text) && !aboveTable(box)) amounts.push({ ...box, value: 0 });

  // 3. the per-100g column is the left-most column of amounts (UK labels list per 100g first)
  amounts.sort((a, b) => a.cx - b.cx);
  const widths = amounts.map((a) => a.x1 - a.x0).sort((a, b) => a - b);
  const gap = (widths[Math.floor(widths.length / 2)] ?? 60) * 0.9;
  const columns: Amount[][] = [];
  for (const amount of amounts) {
    const last = columns[columns.length - 1];
    if (last && amount.cx - (last[last.length - 1] as Amount).cx < gap) last.push(amount);
    else columns.push([amount]);
  }
  let column = columns.find((c) => c.length >= 3) ?? (columns[0] as Amount[]);
  column.sort((a, b) => a.cy - b.cy);
  // without an Energy row to tell, a round amount far above the others heads the column
  if (energyY === Infinity && column.length > 6 && COLUMN_HEADERS.has((column[0] as Amount).value) && isColumnHeader((column[0] as Amount).text)) {
    const pitches = column
      .slice(1)
      .map((c, i, rest) => (i > 0 ? c.cy - (rest[i - 1] as Amount).cy : null))
      .filter((p): p is number => p !== null)
      .sort((a, b) => a - b);
    const typical = pitches[Math.floor(pitches.length / 2)] ?? 1;
    if ((column[1] as Amount).cy - (column[0] as Amount).cy > 1.25 * typical) column = column.slice(1);
  }
  const left = Math.min(...column.map((c) => c.x0));
  const right = Math.max(...column.map((c) => c.x1));

  // 4. the nutrient names of THIS table. Only boxes inside the table count (they start left of the amounts column, within a few rows
  //    of the amounts), so a stray "sugar" in the ingredients or a "Salt" in a footnote cannot take a row's place. Top to bottom,
  //    the first of each kind.
  const firstAmount = column[0] as Amount;
  const lastAmount = column[column.length - 1] as Amount;
  const tableTop = energyY < Infinity ? energyY - 10 : firstAmount.cy - 150; // names are below the Energy row (or near the first amount)
  const names: Named[] = [];
  let previousMain: 'fat' | 'carbs' | null = null;
  for (const box of [...spots].sort((a, b) => a.cy - b.cy)) {
    if (!(box.x0 < left - 20 && box.cy > tableTop && box.cy < lastAmount.cy + 160)) continue;
    const role = roleOf(box.text, previousMain);
    if (!role || role === 'energy' || (role !== 'other' && names.some((n) => n.role === role))) continue;
    names.push({ ...box, role });
    if (role === 'fat' || role === 'carbs') previousMain = role;
    else if (role === 'protein' || role === 'fibre' || role === 'salt') previousMain = null;
  }
  if (names.length < 3) return refuse(`only ${names.length} nutrient names could be read`);
  if (bare) {
    if (!names.every((n) => /\(\s*g\s*\)/i.test(n.text))) return refuse('the amounts have no unit and the row names do not all say "(g)"');
    // the Energy rows ("Energy (kJ)", "Energy (kcal)") have numbers in the same column, ahead of the nutrients: they are not grams
    const energyRows = spots.filter((b) => roleOf(b.text, null) === 'energy' && b.x0 < left - 20 && b.cy > tableTop && b.cy < lastAmount.cy + 160).length;
    column = column.slice(energyRows);
    if (column.length === 0) return refuse('no amounts were left after the Energy rows');
  }

  // 5. pair by order, allowing a misread "g" (a 9) only if that is the only way the two lists can match
  let values: number[];
  let how: string;
  const pairedCleanly = names.length === column.length;
  if (pairedCleanly) {
    values = column.map((c) => c.value);
    how = `${names.length} names, ${column.length} amounts, paired by order`;
  } else {
    const weak: Amount[] = [];
    for (const box of spots) {
      const value = misreadGramsOf(box.text);
      if (value !== null && box.cx > left - 10 && box.cx < right + 10 && box.cy > (column[0] as Amount).cy - 30 && !column.some((c) => c.x0 === box.x0 && c.y0 === box.y0)) weak.push({ ...box, value });
    }
    const merged = [...column, ...weak].sort((a, b) => a.cy - b.cy);
    if (names.length !== merged.length) return refuse(`${names.length} names but ${column.length} amounts: they cannot be matched`);
    values = merged.map((c) => c.value);
    how = `${names.length} names, ${column.length} amounts + ${weak.length} read with a misread "g", paired by order`;
  }
  if (bare) how += ' (the unit is read from the row names)';
  const label = emptyLabel();
  names.forEach((n, i) => {
    if (n.role !== 'other') label[FIELD[n.role]] = values[i] as number;
  });

  // 6. an answer that contradicts itself is refused
  const total = (label.fatPer100g ?? 0) + (label.carbsPer100g ?? 0) + (label.proteinPer100g ?? 0) + (label.fiberPer100g ?? 0);
  if (label.sugarPer100g !== null && label.carbsPer100g !== null && label.sugarPer100g > label.carbsPer100g) return refuse(`${how}, but sugars exceed carbohydrate`);
  if (label.saturatedFatPer100g !== null && label.fatPer100g !== null && label.saturatedFatPer100g > label.fatPer100g) return refuse(`${how}, but saturates exceed fat`);
  if (total > 101) return refuse(`${how}, but fat + carbohydrate + protein + fiber exceed 100 g`);
  const extras = pairedCleanly && !bare ? readExtras(spots, names, column, label, left, right, tableTop) : [];
  return { label, extras, how };
}
