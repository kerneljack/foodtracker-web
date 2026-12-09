// The label table reader: real OCR output of eight packet photos and seven screenshots of web tables (tests/fixtures/ocr: the text boxes the official PP-OCRv4 models
// found, at four detection sizes), plus hand-built tables for each rule. The rule that matters most: NEVER A WRONG NUMBER.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isEmptyLabel, parseLabelTable, type OcrBox, type ParsedNutritionLabel } from '../../src/domain/index.ts';

type Truth = Record<string, Record<string, number | number[] | null>>;
const truth = JSON.parse(readFileSync('tests/fixtures/ocr/truth.json', 'utf8')) as Truth;
const FIELD_OF: Record<string, keyof ParsedNutritionLabel> = { fat: 'fatPer100g', sat: 'saturatedFatPer100g', carbs: 'carbsPer100g', sugars: 'sugarPer100g', fibre: 'fiberPer100g', protein: 'proteinPer100g', salt: 'saltPer100g' };

interface Fixture {
  photo: string;
  detectionSide: number;
  boxes: OcrBox[];
}
const fixtures: Fixture[] = readdirSync('tests/fixtures/ocr')
  .filter((f) => f.endsWith('.json') && f !== 'truth.json')
  .sort()
  .map((f) => JSON.parse(readFileSync(`tests/fixtures/ocr/${f}`, 'utf8')) as Fixture);

const isRight = (want: number | number[] | null | undefined, got: number | null) => (want === null || want === undefined ? got === null : Array.isArray(want) ? got !== null && want.includes(got) : got === want);
/** every field of the packet is exactly right (rows the packet does not have must be null) */
const allRight = (photo: string, label: ParsedNutritionLabel) => Object.entries(FIELD_OF).every(([key, field]) => isRight(truth[photo]?.[key], label[field]));

describe('real packet photos (fixtures)', () => {
  it('has fixtures for all eleven packet photos at four detection sizes, and the seven screenshots at one', () => {
    expect(fixtures).toHaveLength(51);
  });

  it('NEVER gives a wrong number: every result is either refused or completely right', () => {
    for (const f of fixtures) {
      const { label, how } = parseLabelTable(f.boxes);
      if (isEmptyLabel(label)) continue; // refused: acceptable
      expect(allRight(f.photo, label), `${f.photo} at ${f.detectionSide}px: ${JSON.stringify(label)} (${how})`).toBe(true);
    }
  });

  it('reads ten of the eleven packet photos completely at the sizes the app uses (1536 and 1920 px)', () => {
    for (const side of [1536, 1920]) {
      for (const f of fixtures.filter((x) => x.detectionSide === side)) {
        const { label, how } = parseLabelTable(f.boxes);
        if (f.photo === 'cheese') expect(isEmptyLabel(label), `cheese at ${side}: ${how}`).toBe(true);
        else expect(allRight(f.photo, label), `${f.photo} at ${side}px: ${JSON.stringify(label)} (${how})`).toBe(true);
      }
    }
  });

  it('reads all seven screenshots of web tables completely: "Og" for 0 g, "<0.01g", a unit written in the row names, "Available Carbohydrate"', () => {
    const web = fixtures.filter((f) => f.photo.startsWith('web-'));
    expect(web.map((f) => f.photo).sort()).toEqual(['web-available-carbs', 'web-butter', 'web-calcium', 'web-cheese', 'web-mono-saturates', 'web-units-in-names', 'web-water-row']);
    for (const f of web) {
      const { label, how } = parseLabelTable(f.boxes);
      expect(allRight(f.photo, label), `${f.photo}: ${JSON.stringify(label)} (${how})`).toBe(true);
    }
  });

  it('reads the calcium row of a web table as an extra (Calcium, 124, mg) and none of the other screenshots or photos get an invented one', () => {
    const calcium = fixtures.find((f) => f.photo === 'web-calcium')!;
    expect(parseLabelTable(calcium.boxes).extras).toEqual([{ name: 'Calcium', value: 124, unit: 'mg' }]);
    for (const f of fixtures.filter((x) => x.photo !== 'web-calcium' && x.photo !== 'web-water-row')) expect(parseLabelTable(f.boxes).extras, `${f.photo} at ${f.detectionSide}px`).toEqual([]);
  });

  it('reads a table with a Water row (86 g) and vitamin and mineral rows after it: the macros, and Vitamin C, Potassium and Chloride as extras', () => {
    const water = fixtures.find((f) => f.photo === 'web-water-row')!;
    const result = parseLabelTable(water.boxes);
    expect(result.label).toEqual({ carbsPer100g: 11.6, sugarPer100g: 11.6, fiberPer100g: 1.2, proteinPer100g: 0.6, fatPer100g: 0.5, saturatedFatPer100g: 0.03, saltPer100g: 0.004 });
    expect(result.extras).toEqual([{ name: 'Vitamin C', value: 6, unit: 'mg' }, { name: 'Potassium', value: 100, unit: 'mg' }, { name: 'Chloride', value: 44, unit: 'mg' }]);
  });

  it('refuses the multilingual cheese label at every size, saying why (its row names cannot be read)', () => {
    for (const f of fixtures.filter((x) => x.photo === 'cheese')) {
      const { label, how } = parseLabelTable(f.boxes);
      expect(isEmptyLabel(label)).toBe(true);
      expect(how).toMatch(/nutrient names could be read|cannot be matched/);
    }
  });

  it('a smaller detection size reads fewer packets but never reads one wrongly (why the app retries at larger sizes)', () => {
    const rightAt = (side: number) => fixtures.filter((f) => f.detectionSide === side && f.photo !== 'cheese' && !f.photo.startsWith('web-') && allRight(f.photo, parseLabelTable(f.boxes).label)).length;
    expect(rightAt(1536)).toBe(10);
    expect(rightAt(1920)).toBe(10);
    expect(rightAt(960)).toBeLessThan(10);
  });
});

// ---- hand-built tables ---------------------------------------------------------------------------------------------------

let nextY = 0;
const box = (text: string, x0: number, y0: number, x1 = x0 + 100, y1 = y0 + 40): OcrBox => ({ text, confidence: 0.95, x0, y0, x1, y1 });
/** names in a left column and amounts in a right column, one row every 60 px; `drift` shifts the amounts down (a tilted packet) */
function table(rows: [string, string][], drift = 0, nameX = 100, amountX = 600): OcrBox[] {
  nextY = 300;
  return rows.flatMap(([name, amount]) => {
    const y = nextY;
    nextY += 60;
    return [box(name, nameX, y, nameX + 300), box(amount, amountX, y + drift, amountX + 100)];
  });
}
const STANDARD: [string, string][] = [
  ['Fat', '3.8g'],
  ['of which saturates', '2.5g'],
  ['Carbohydrate', '4.9g'],
  ['of which sugars', '4.9g'],
  ['Protein', '4.2g'],
  ['Salt', '0.12g'],
];
const ENERGY = [box('Energy', 100, 240, 400, 280), box('298kJ/72kcal', 560, 240, 700, 280)];
const HEADER = [box('Typical values', 100, 120, 400, 160), box('100g', 600, 120, 700, 160)];

describe('parseLabelTable: the rules', () => {
  it('pairs the nth name with the nth amount', () => {
    const { label, how } = parseLabelTable(table(STANDARD));
    expect(label).toEqual({ fatPer100g: 3.8, saturatedFatPer100g: 2.5, carbsPer100g: 4.9, sugarPer100g: 4.9, proteinPer100g: 4.2, saltPer100g: 0.12, fiberPer100g: null });
    expect(how).toBe('6 names, 6 amounts, paired by order');
  });

  it('is not fooled by a tilted packet: values a whole row lower (or higher) than their names pair by ORDER', () => {
    for (const drift of [-55, 0, 55, 80]) {
      expect(parseLabelTable(table(STANDARD, drift)).label.proteinPer100g, `drift ${drift}`).toBe(4.2);
      expect(parseLabelTable(table(STANDARD, drift)).label.fatPer100g, `drift ${drift}`).toBe(3.8);
    }
  });

  it('skips the round "100g" column header above the Energy row', () => {
    const { label } = parseLabelTable([...HEADER, ...ENERGY, ...table(STANDARD)]);
    expect(label.fatPer100g).toBe(3.8);
    expect(label.saltPer100g).toBe(0.12);
  });

  it('skips a column heading that has words after the "100g" ("100g provides:"), which is not an amount', () => {
    const heading = [box('Average values', 100, 120, 400, 160), box('100g provides:', 560, 120, 760, 160), box('Per 4 fish fingers', 900, 120, 1100, 160)];
    const { label, how } = parseLabelTable([...heading, ...ENERGY, ...table(STANDARD)]);
    expect(how).toBe('6 names, 6 amounts, paired by order');
    expect(label.fatPer100g).toBe(3.8);
    expect(label.saltPer100g).toBe(0.12);
    // and without an Energy row to tell, the same heading is still not an amount
    expect(parseLabelTable([...heading, ...table(STANDARD)]).label.fatPer100g).toBe(3.8);
  });

  it('still counts a lone amount of exactly 100 g inside the table (only a heading ABOVE the Energy row is skipped)', () => {
    const rows: [string, string][] = [['Fat', '100g'], ['Carbohydrate', '0g'], ['Protein', '0g'], ['Salt', '0g']];
    expect(parseLabelTable([...ENERGY, ...table(rows)]).label.fatPer100g).toBe(100);
  });

  it('reads the letter O as a zero in an amount ("Og", "1O.5g") but only inside a number that ends in the unit', () => {
    const rows: [string, string][] = [['Fat', '3.8g'], ['of which saturates', '2.5g'], ['Carbohydrate', '4.9g'], ['of which sugars', '4.9g'], ['Fibre', 'Og'], ['Protein', '1O.5g'], ['Salt', '0.12g']];
    const { label } = parseLabelTable(table(rows));
    expect(label.fiberPer100g).toBe(0);
    expect(label.proteinPer100g).toBe(10.5);
    // a word that merely starts with O is not an amount
    const withWord: [string, string][] = [['Fat', '3.8g'], ['of which saturates', '2.5g'], ['Carbohydrate', '4.9g'], ['of which sugars', '4.9g'], ['Protein', '4.2g'], ['Salt', '0.12g']];
    const extra = [box('Omega 3', 100, 720, 400, 760), box('Omg', 600, 720, 700, 760)];
    expect(parseLabelTable([...table(withWord), ...extra]).label.fatPer100g).toBe(3.8);
  });

  it('reads "nil" and "trace" in the amounts column as 0 g, in their row\'s place (a Cheddar label: "Fibre  nil")', () => {
    const rows: [string, string][] = [['Fat', '33.2g'], ['of which saturates', '21.3g'], ['Carbohydrate', '3.8g'], ['of which sugars', 'trace'], ['Fibre', 'nil'], ['Protein', '24.4g'], ['Salt', '1.6g']];
    const { label, how } = parseLabelTable([...ENERGY, ...table(rows)]);
    expect(how).toBe('7 names, 7 amounts, paired by order');
    expect(label).toEqual({ fatPer100g: 33.2, saturatedFatPer100g: 21.3, carbsPer100g: 3.8, sugarPer100g: 0, fiberPer100g: 0, proteinPer100g: 24.4, saltPer100g: 1.6 });
    // on their own (no amount in grams anywhere) they are not a column of amounts
    expect(parseLabelTable(table([['Fat', 'nil'], ['Carbohydrate', 'trace'], ['Protein', 'nil']])).how).toBe('no amounts in grams were found');
  });

  it('ignores amounts well above the Energy row: the net weight of the packet ("240g") printed above the table is not the first amount', () => {
    const packet = [box('240ge', 600, 0, 760, 60), box('Extra mature Cheddar', 100, 70, 500, 110)];
    const { label, how } = parseLabelTable([...packet, ...ENERGY, ...table(STANDARD)]);
    expect(how).toBe('6 names, 6 amounts, paired by order');
    expect(label.fatPer100g).toBe(3.8);
    expect(label.saltPer100g).toBe(0.12);
    // an amount a row above its name on a curved packet still counts (only "well above" the Energy row is left out)
    expect(parseLabelTable([...ENERGY, ...table(STANDARD, -55)]).label.fatPer100g).toBe(3.8);
  });

  describe('vitamins and minerals (extras)', () => {
    const MACROS: [string, string][] = [['Fat', '1.8g'], ['of which saturates', '1.1g'], ['Carbohydrate', '4.8g'], ['of which sugars', '4.8g'], ['Protein', '3.6g'], ['Salt', '0.11g']];
    const micro = (rows: [string, string][]) => parseLabelTable([...ENERGY, ...table([...MACROS, ...rows])]);

    it('reads milligram and microgram rows under the macros, with the unit as printed (the micro sign is the app\'s own)', () => {
      const result = micro([['Calcium (mg)', '124mg (15.5% RI)'], ['Iron', '2.1mg'], ['Vitamin D', '5ug'], ['Vitamin B12', '2.5\u00B5g'], ['Vitamin C', '0.8mcg']]);
      expect(result.extras).toEqual([
        { name: 'Calcium', value: 124, unit: 'mg' },
        { name: 'Iron', value: 2.1, unit: 'mg' },
        { name: 'Vitamin D', value: 5, unit: '\u00B5g' },
        { name: 'Vitamin B12', value: 2.5, unit: '\u00B5g' },
        { name: 'Vitamin C', value: 0.8, unit: '\u00B5g' },
      ]);
      expect(result.label.fatPer100g).toBe(1.8); // the macros are unchanged
    });

    it('pairs by order, so a tilted packet (amounts a row lower) still gives the right values', () => {
      nextY = 0;
      for (const drift of [-55, 55]) {
        const rows: [string, string][] = [...MACROS, ['Calcium', '124mg'], ['Sodium', '44mg']];
        expect(parseLabelTable([...ENERGY, ...table(rows, drift)]).extras, `drift ${drift}`).toEqual([{ name: 'Calcium', value: 124, unit: 'mg' }, { name: 'Sodium', value: 44, unit: 'mg' }]);
      }
    });

    it('returns NO extras when a row is not one it knows (an unlisted mineral, here Molybdenum, breaks the count), while the macros stand', () => {
      const result = micro([['Calcium', '124mg'], ['Molybdenum', '80mg']]);
      expect(result.extras).toEqual([]);
      expect(result.label.fatPer100g).toBe(1.8);
    });

    it('returns no extras when a name is listed but its amount has no unit the reader can use, or the macros no longer line up', () => {
      expect(micro([['Calcium', '124']]).extras).toEqual([]);
      const rows: [string, string][] = [['Fat', '1.8g'], ['of which saturates', '1.1g'], ['Calcium', '124mg'], ['Carbohydrate', '4.8g'], ['of which sugars', '4.8g'], ['Protein', '3.6g'], ['Salt', '0.11g']];
      expect(parseLabelTable([...ENERGY, ...table(rows)]).extras).toEqual([{ name: 'Calcium', value: 124, unit: 'mg' }]); // an interleaved row is still matched by order
    });

    it('does not read a mineral named in a footnote or the ingredients (only rows left of the amounts column, inside the table)', () => {
      const result = parseLabelTable([...ENERGY, ...table(MACROS), box('Contains calcium from milk', 700, 300, 1000, 340), box('Calcium 200mg', 100, 900, 400, 940)]);
      expect(result.extras).toEqual([]);
    });

    it('returns no extras when pairing them would move a macro onto a different value (a milligram amount sorted in among the grams)', () => {
      // an unnamed 124mg amount sits level with the first row, and the Calcium name is at the bottom: by order Fat would get 124mg
      const stray = box('124mg', 600, 292, 700, 332);
      const result = parseLabelTable([...ENERGY, ...table([...MACROS, ['Calcium', '']].filter(([, amount]) => amount !== '') as [string, string][]), stray, box('Calcium', 100, 660, 400, 700)]);
      expect(result.label.fatPer100g).toBe(1.8);
      expect(result.extras).toEqual([]);
    });

    it('ignores a mineral name that is not in the name column even when an unnamed amount would balance the count', () => {
      const result = parseLabelTable([...ENERGY, ...table(MACROS), box('Contains calcium from milk', 700, 650, 1000, 690), box('55mg', 600, 660, 700, 700)]);
      expect(result.label.fatPer100g).toBe(1.8);
      expect(result.extras).toEqual([]);
    });

    it('reads nothing extra when there are none, and nothing at all when the macros are refused', () => {
      expect(parseLabelTable([...ENERGY, ...table(MACROS)]).extras).toEqual([]);
      expect(parseLabelTable([]).extras).toEqual([]);
    });
  });

  it('gives a sub-row the app does not store its own place in the order (mono-saturates, polyunsaturates, trans fat, starch), so nothing below it shifts', () => {
    const base = (extra: [string, string][]): [string, string][] => [['Fat', '26g'], ['of which saturates', '2.6g'], ...extra, ['Carbohydrate', '6.1g'], ['of which sugars', '2.3g'], ['Protein', '0.5g'], ['Salt', '1.7g']];
    for (const [name, amount] of [['of which mono-saturates (g)', '16g'], ['of which polyunsaturates', '5.2g'], ['of which mono-unsaturates', '16g'], ['Trans fat', '0.1g']] as [string, string][]) {
      const { label } = parseLabelTable(table(base([[name, amount]])));
      expect(label, name).toEqual({ fatPer100g: 26, saturatedFatPer100g: 2.6, carbsPer100g: 6.1, sugarPer100g: 2.3, proteinPer100g: 0.5, saltPer100g: 1.7, fiberPer100g: null });
    }
    // several of them in a row (mono- and polyunsaturates both listed) each keep their place
    const two: [string, string][] = [['Fat', '26g'], ['of which saturates', '2.6g'], ['of which mono-unsaturates', '16g'], ['of which polyunsaturates', '5.2g'], ['Carbohydrate', '6.1g'], ['of which sugars', '2.3g'], ['Protein', '0.5g'], ['Salt', '1.7g']];
    expect(parseLabelTable(table(two)).label).toMatchObject({ fatPer100g: 26, saturatedFatPer100g: 2.6, carbsPer100g: 6.1, sugarPer100g: 2.3, proteinPer100g: 0.5, saltPer100g: 1.7 });
    // starch and lactose sit under Carbohydrate
    const underCarbs: [string, string][] = [['Fat', '26g'], ['of which saturates', '2.6g'], ['Carbohydrate', '6.1g'], ['of which sugars', '2.3g'], ['of which starch', '3.8g'], ['Protein', '0.5g'], ['Salt', '1.7g']];
    expect(parseLabelTable(table(underCarbs)).label).toMatchObject({ carbsPer100g: 6.1, sugarPer100g: 2.3, proteinPer100g: 0.5, saltPer100g: 1.7 });
  });

  it('gives rows in grams that the app does not store (water, ash, alcohol, the individual sugars) their own place, so nothing shifts', () => {
    for (const [name, amount] of [['Water', '86.0g'], ['Moisture', '12g'], ['Ash', '1.1g'], ['Alcohol', '4.2g'], ['of which glucose', '3.1g'], ['of which fructose', '2.9g'], ['Sucrose', '5g']] as [string, string][]) {
      const rows: [string, string][] = [['Carbohydrate', '11.6g'], ['of which sugars', '11.6g'], ['Fibre', '1.2g'], ['Protein', '0.6g'], ['Fat', '0.5g'], [name, amount], ['Salt', '0.004g']];
      expect(parseLabelTable(table(rows)).label, name).toMatchObject({ carbsPer100g: 11.6, sugarPer100g: 11.6, fiberPer100g: 1.2, proteinPer100g: 0.6, fatPer100g: 0.5, saltPer100g: 0.004 });
    }
  });

  it('a row that says "sugars" is still the sugars row even when it lists the individual sugars; and an Omega 3 row in milligrams does not count', () => {
    const rows: [string, string][] = [['Carbohydrate', '11.6g'], ['of which sugars (glucose, fructose)', '9.4g'], ['Fibre', '1.2g'], ['Protein', '0.6g'], ['Fat', '0.5g'], ['Omega 3', '130mg'], ['Salt', '0.004g']];
    expect(parseLabelTable(table(rows)).label).toMatchObject({ carbsPer100g: 11.6, sugarPer100g: 9.4, fiberPer100g: 1.2, fatPer100g: 0.5, saltPer100g: 0.004 });
  });

  it('still takes a plain "saturates" row for the saturates, and a sub-row only counts once the name is not one of the unstored kinds', () => {
    const rows: [string, string][] = [['Fat', '3.8g'], ['Saturates', '2.5g'], ['Carbohydrate', '4.9g'], ['Sugars', '4.9g'], ['Protein', '4.2g'], ['Salt', '0.12g']];
    expect(parseLabelTable(table(rows)).label).toMatchObject({ saturatedFatPer100g: 2.5, sugarPer100g: 4.9 });
  });

  it('takes "<0.01g" as the number printed (0.01)', () => {
    const rows: [string, string][] = [['Fat', '3.8g'], ['of which saturates', '2.5g'], ['Carbohydrate', '4.9g'], ['of which sugars', '4.9g'], ['Protein', '4.2g'], ['Salt', '<0.01g']];
    expect(parseLabelTable(table(rows)).label.saltPer100g).toBe(0.01);
  });

  it('reads a table that writes the unit in the row names and only numbers in the column, dropping the Energy rows', () => {
    const rows: [string, string][] = [['Energy (kJ)', '338'], ['Energy (kcal)', '81'], ['Fat (g)', '0.4'], ['of which saturates (g)', '0.1'], ['Carbohydrate (g)', '15.5'], ['of which sugars (g)', '4.3'], ['Fibre (g)', '3.9'], ['Protein (g)', '4.8'], ['Salt (g)', '0.6']];
    const { label, how } = parseLabelTable(table(rows));
    expect(label).toEqual({ fatPer100g: 0.4, saturatedFatPer100g: 0.1, carbsPer100g: 15.5, sugarPer100g: 4.3, fiberPer100g: 3.9, proteinPer100g: 4.8, saltPer100g: 0.6 });
    expect(how).toContain('the unit is read from the row names');
  });

  it('refuses bare numbers when a row name does not say "(g)" (it could be milligrams or a percentage), and never uses them when a "g" amount exists', () => {
    const noUnit: [string, string][] = [['Energy (kJ)', '338'], ['Energy (kcal)', '81'], ['Fat (g)', '0.4'], ['of which saturates (g)', '0.1'], ['Carbohydrate', '15.5'], ['of which sugars (g)', '4.3'], ['Protein (g)', '4.8'], ['Salt (g)', '0.6']];
    const refused = parseLabelTable(table(noUnit));
    expect(isEmptyLabel(refused.label)).toBe(true);
    expect(refused.how).toMatch(/row names do not all say "\(g\)"/);
    // one real "g" amount in the table: the bare numbers are not guessed at
    const mixed: [string, string][] = [['Fat (g)', '0.4'], ['Carbohydrate (g)', '15.5g'], ['Protein (g)', '4.8'], ['Salt (g)', '0.6']];
    expect(parseLabelTable(table(mixed)).label.carbsPer100g).toBeNull();
  });

  it('takes the left-most column (per 100g) when there are several', () => {
    const second = STANDARD.map(([, amount], i) => box(`${(i + 1) * 7}g`, 900, 300 + i * 60, 1000, 340 + i * 60));
    const { label } = parseLabelTable([...table(STANDARD), ...second]);
    expect(label.fatPer100g).toBe(3.8);
    expect(label.saltPer100g).toBe(0.12);
  });

  it('accepts comma decimals and ignores milligram and kilojoule amounts', () => {
    const rows: [string, string][] = [['Fat', '3,8g'], ['of which saturates', '2,5g'], ['Carbohydrate', '4,9g'], ['of which sugars', '4,9g'], ['Protein', '4,2g'], ['Salt', '0,12g']];
    const extra = [box('Calcium', 100, 660, 400, 700), box('166mg', 600, 660, 700, 700)];
    const { label } = parseLabelTable([...ENERGY, ...table(rows), ...extra]);
    expect(label.fatPer100g).toBe(3.8);
    expect(label.saltPer100g).toBe(0.12);
  });

  it('recognises row names by their English word inside a multilingual name', () => {
    const rows: [string, string][] = [['Yağ / Fett / Fat / Matières grasses', '25.8g'], ['-of which saturates -dont acides gras saturés', '17.4g'], ['Carbohydrates / Glucides', '0.6g'], ['-of which sugar -dont sucres', '0.6g'], ['Protein / Eiweiß / Protéines', '25.6g'], ['Tuz / Salz / salt / Sel', '1.9g']];
    const { label } = parseLabelTable(table(rows));
    expect(label).toMatchObject({ fatPer100g: 25.8, saturatedFatPer100g: 17.4, carbsPer100g: 0.6, sugarPer100g: 0.6, proteinPer100g: 25.6, saltPer100g: 1.9 });
  });

  it('reads the sub-rows by position even when the reader garbles "of which saturates"', () => {
    const rows: [string, string][] = [['Fat', '3.8g'], ['ofwhichaurt', '2.5g'], ['Carbohydrate', '4.9g'], ['ofwhichsuga', '4.9g'], ['Protein', '4.2g'], ['Salt', '0.12g']];
    const { label } = parseLabelTable(table(rows));
    expect(label.saturatedFatPer100g).toBe(2.5);
    expect(label.sugarPer100g).toBe(4.9);
  });

  it('names the sub-rows by position when "of which ..." is read as unrecognisable text (a curved bag: "oFwichars", "ofhihugas")', () => {
    const rows: [string, string][] = [['Fat', '9.1g'], ['oFwichars', '0.8g'], ['Carbohdrat', '19g'], ['ofhihugas', '1.0g'], ['Fibre', '0.8g'], ['Protein', '12g'], ['Salt', '0.68g']];
    expect(parseLabelTable(table(rows)).label).toEqual({ fatPer100g: 9.1, saturatedFatPer100g: 0.8, carbsPer100g: 19, sugarPer100g: 1, fiberPer100g: 0.8, proteinPer100g: 12, saltPer100g: 0.68 });
  });

  it('does not take a short or unrelated word beginning with "of" for an "of which" row, nor one that is not under Fat or Carbohydrate', () => {
    const rows: [string, string][] = [['Fat', '9.1g'], ['of', '0.8g'], ['Carbohydrate', '19g'], ['Protein', '12g'], ['Salt', '0.68g']];
    expect(parseLabelTable(table(rows)).label).toEqual({ fatPer100g: null, saturatedFatPer100g: null, carbsPer100g: null, sugarPer100g: null, fiberPer100g: null, proteinPer100g: null, saltPer100g: null }); // 4 names, 5 amounts: refused, not guessed
    const afterProtein: [string, string][] = [['Fat', '9.1g'], ['Carbohydrate', '19g'], ['Protein', '12g'], ['offering', '1g'], ['Salt', '0.68g']];
    expect(parseLabelTable(table(afterProtein)).how).toMatch(/cannot be matched/);
  });

  it('recognises a row that is simply named "Saturates" or "Saturated fat" (no "of which")', () => {
    const plain: [string, string][] = [['Fat', '3.8g'], ['Saturates', '2.5g'], ['Carbohydrate', '4.9g'], ['Sugars', '4.9g'], ['Protein', '4.2g'], ['Salt', '0.12g']];
    expect(parseLabelTable(table(plain)).label).toMatchObject({ fatPer100g: 3.8, saturatedFatPer100g: 2.5, carbsPer100g: 4.9, sugarPer100g: 4.9 });
    const spelledOut: [string, string][] = [['Total fat', '3.8g'], ['Saturated fat', '2.5g'], ['Carbohydrate', '4.9g'], ['Sugars', '4.9g'], ['Protein', '4.2g'], ['Salt', '0.12g']];
    expect(parseLabelTable(table(spelledOut)).label).toMatchObject({ fatPer100g: 3.8, saturatedFatPer100g: 2.5 });
  });

  it('only counts names that sit in the table: a "Salt" printed to the right of the amounts, above the table, is ignored', () => {
    const footnote = box('Salt', 900, 200, 1000, 240); // to the right of the amounts column (x 600-700), higher than every row
    const { label } = parseLabelTable([footnote, ...table(STANDARD)]);
    expect(label.saltPer100g).toBe(0.12);
    expect(label.fatPer100g).toBe(3.8);
  });

  it('ignores nutrient words in text above the table (an ingredients line that says "sugar")', () => {
    const ingredients = [box('No added sugar. This yogurt contains', 100, 150, 560, 190), box('only milk\'s naturally occurring sugar and fat', 100, 200, 560, 240)];
    const { label, how } = parseLabelTable([...ingredients, ...ENERGY, ...table(STANDARD)]);
    expect(label).toMatchObject({ fatPer100g: 3.8, saturatedFatPer100g: 2.5, carbsPer100g: 4.9, sugarPer100g: 4.9, proteinPer100g: 4.2, saltPer100g: 0.12 });
    expect(how).toBe('6 names, 6 amounts, paired by order');
    // without an Energy row to mark the top, text far above the first amount is still ignored
    const far = parseLabelTable([box('No added sugar.', 100, 20, 560, 60), ...table(STANDARD)]);
    expect(far.label.sugarPer100g).toBe(4.9);
  });

  it('ignores nutrient words in footnotes below the table (a table with no Fibre row, and a note that mentions fibre)', () => {
    const note = box('Contains naturally occurring fibre.', 100, 900, 560, 940); // well below the last row (y ~ 600)
    const { label, how } = parseLabelTable([...ENERGY, ...table(STANDARD), note]);
    expect(label.fiberPer100g).toBeNull();
    expect(label.fatPer100g).toBe(3.8);
    expect(how).toBe('6 names, 6 amounts, paired by order');
  });

  it('needs at least three readable row names before it will pair anything', () => {
    const two = parseLabelTable(table([['Fat', '3.8g'], ['Protein', '4.2g']]));
    expect(isEmptyLabel(two.label)).toBe(true);
    expect(two.how).toBe('only 2 nutrient names could be read');
    expect(isEmptyLabel(parseLabelTable(table([['Fat', '3.8g'], ['Carbohydrate', '4.9g'], ['Protein', '4.2g']])).label)).toBe(false); // three is enough
  });

  it('accepts a misread "g" (a 9) only when that is the only way the names and amounts can match', () => {
    const rows: [string, string][] = STANDARD.map(([name, amount], i) => [name, i === 4 ? '129' : amount]);
    const withMisread = parseLabelTable(table(rows.map(([n, a]) => [n, a === '129' ? '129' : a])));
    expect(withMisread.label.proteinPer100g).toBe(12);
    expect(withMisread.how).toContain('misread "g"');
    // a stray 9-ending number in the band is NOT used when the counts already match
    const noNeed = parseLabelTable([...table(STANDARD), box('129', 600, 700, 700, 740)]);
    expect(noNeed.label.proteinPer100g).toBe(4.2);
    expect(noNeed.how).toBe('6 names, 6 amounts, paired by order');
  });

  it('refuses when the names and amounts cannot be matched', () => {
    const rows: [string, string][] = STANDARD.map(([name, amount], i) => [name, i === 4 ? 'smudge' : amount]);
    const { label, how } = parseLabelTable(table(rows));
    expect(isEmptyLabel(label)).toBe(true);
    expect(how).toBe('6 names but 5 amounts: they cannot be matched');
  });

  it('refuses when too few row names can be read', () => {
    const rows: [string, string][] = STANDARD.map(([, amount]) => ['...', amount]);
    const { label, how } = parseLabelTable([...ENERGY, ...table(rows)]);
    expect(isEmptyLabel(label)).toBe(true);
    expect(how).toMatch(/only \d nutrient names/);
  });

  it('refuses a result that contradicts itself', () => {
    const sugarsAboveCarbs = parseLabelTable(table(STANDARD.map(([n, a]) => [n, n === 'of which sugars' ? '9.9g' : a])));
    expect(isEmptyLabel(sugarsAboveCarbs.label)).toBe(true);
    expect(sugarsAboveCarbs.how).toContain('sugars exceed carbohydrate');
    const satAboveFat = parseLabelTable(table(STANDARD.map(([n, a]) => [n, n === 'of which saturates' ? '9.9g' : a])));
    expect(satAboveFat.how).toContain('saturates exceed fat');
    const tooMuch = parseLabelTable(table(STANDARD.map(([n, a]) => [n, n === 'Protein' ? '99g' : n === 'Fat' ? '60g' : a])));
    expect(tooMuch.how).toContain('exceed 100 g');
    expect(isEmptyLabel(tooMuch.label)).toBe(true);
  });

  it('handles no text at all, and text with no amounts', () => {
    expect(parseLabelTable([]).how).toBe('no amounts in grams were found');
    expect(parseLabelTable([box('Ingredients: oats, water', 100, 100, 600, 140)]).how).toBe('no amounts in grams were found');
  });

  it('ignores empty boxes', () => {
    const { label } = parseLabelTable([...table(STANDARD), box('   ', 100, 900), box('', 300, 900)]);
    expect(label.fatPer100g).toBe(3.8);
  });
});
