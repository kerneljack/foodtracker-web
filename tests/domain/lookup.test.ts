// Looking a food up by barcode: the check digit, finding a barcode in what an OCR read from a photo, reading an Open Food Facts product,
// and the sanity checks that stand between community data and the person's food database. Fixtures: tests/fixtures/off (answers shaped like
// the real API's, with the values the independent review found in the live data) and tests/fixtures/barcode (the reader's actual output on a
// real photo of the digits under a barcode).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  barcodeFromBoxes,
  barcodeProblem,
  barcodesInText,
  checkDigitOk,
  checkProduct,
  isValidBarcode,
  normalizeBarcode,
  parseOffProduct,
  perHundredGrams,
  productDisplayName,
  type LookupProduct,
  type OcrBox,
} from '../../src/domain/index.ts';

const off = (name: string) => parseOffProduct(JSON.parse(readFileSync(`tests/fixtures/off/${name}.json`, 'utf8')))!;
const photo = (side: number) => (JSON.parse(readFileSync(`tests/fixtures/barcode/trs-lentils-${side}.json`, 'utf8')) as { boxes: OcrBox[] }).boxes;
const box = (text: string, x0: number, y0 = 100, x1 = x0 + 100, y1 = y0 + 30): OcrBox => ({ text, confidence: 0.9, x0, y0, x1, y1 });

describe('the check digit', () => {
  it('accepts real EAN-13, EAN-8 and UPC-A numbers', () => {
    for (const code of ['5017689065690', '5000157024886', '0078895300017', '4006381333931', '8715035110106', '73513537', '036000291452']) {
      expect(checkDigitOk(code), code).toBe(true);
      expect(isValidBarcode(code), code).toBe(true);
    }
  });

  it('refuses any single wrong digit, and a swap of two neighbours that differ', () => {
    const real = '5017689065690';
    for (let i = 0; i < real.length; i++) {
      for (const wrong of '0123456789') {
        if (wrong === real[i]) continue;
        expect(checkDigitOk(real.slice(0, i) + wrong + real.slice(i + 1)), `digit ${i} -> ${wrong}`).toBe(false);
      }
    }
    expect(checkDigitOk('5017689065609')).toBe(false); // two neighbouring digits swapped
  });

  it('is only a valid barcode at the lengths a product has (8, 12, 13) and in digits', () => {
    expect(isValidBarcode('501768906569')).toBe(false); // 12 digits, wrong check
    expect(isValidBarcode('50176890656900')).toBe(false); // 14
    expect(isValidBarcode('50176A9065690')).toBe(false);
    expect(isValidBarcode('')).toBe(false);
  });

  it('says what is wrong with a typed number, in words, and nothing when it is fine', () => {
    expect(barcodeProblem('')).toMatch(/Type the digits/);
    expect(barcodeProblem('50176x')).toMatch(/digits only/);
    expect(barcodeProblem('12345')).toBe('A barcode has 8, 12 or 13 digits (this has 5).');
    expect(barcodeProblem('5017689065691')).toMatch(/last digit does not match/);
    expect(barcodeProblem('5 017689 065690')).toBeNull(); // groups and spaces are fine
    expect(barcodeProblem('5017689-065690')).toBeNull();
  });

  it('writes a UPC-A the way Open Food Facts stores it (a leading zero), and leaves the others alone', () => {
    expect(normalizeBarcode('036000291452')).toBe('0036000291452');
    expect(normalizeBarcode('5017689065690')).toBe('5017689065690');
    expect(normalizeBarcode('73513537')).toBe('73513537');
    expect(normalizeBarcode(' 5 017689 065690 ')).toBe('5017689065690');
  });
});

describe('finding a barcode in OCR text', () => {
  it('reads the digits as printed, in groups, and among other text', () => {
    expect(barcodesInText('5017689065690')).toEqual(['5017689065690']);
    expect(barcodesInText('5 017689 065690')).toEqual(['5017689065690']);
    expect(barcodesInText('Batch 4 5017689065690 PC6600V')).toEqual(['5017689065690']);
    expect(barcodesInText('0 078895 300017')).toEqual(['0078895300017']);
  });

  it('repairs ONE confused character, and only if the check digit then passes: s017689"065690 is 5017689065690', () => {
    expect(barcodesInText('s017689"065690')).toEqual(['5017689065690']);
    expect(barcodesInText('50l7689O65690')).toEqual([]); // two repairs: refused even though they would fix it
    expect(barcodesInText('s017689065699')).toEqual([]); // one repair, but the number is still wrong
  });

  it('never returns a number that fails the check, or finds one in ordinary text and prices', () => {
    expect(barcodesInText('5017689065691')).toEqual([]);
    expect(barcodesInText('Cook for 12-15 mins at 230C, 100g provides 872kJ')).toEqual([]);
    expect(barcodesInText('2000 kcal 8400kJ Reference intake')).toEqual([]);
  });

  it('reads the digits when the reader split them into groups, one box each', () => {
    const boxes = [box('5', 100), box('017689', 160), box('065690', 300), box('Packed in Turkey', 100, 300)];
    expect(barcodeFromBoxes(boxes)).toBe('5017689065690');
  });

  it('finds the barcode in the reader\'s real output on a photo, at the two sizes where it read the digits, and never a wrong one at the third', () => {
    expect(barcodeFromBoxes(photo(1536))).toBe('5017689065690'); // read as s017689"065690, repaired and checked
    expect(barcodeFromBoxes(photo(1920))).toBe('5017689065690'); // read exactly
    expect(barcodeFromBoxes(photo(2400))).toBeNull(); // read 017689065690, a digit short: refused, not guessed
  });

  it('returns null when there is no barcode at all', () => {
    expect(barcodeFromBoxes([])).toBeNull();
    expect(barcodeFromBoxes([box('Nutrition information', 10), box('Energy 872kJ', 10, 200)])).toBeNull();
  });
});

describe('reading an Open Food Facts product', () => {
  it('reads the name, brand, countries and the per-100g values, using no per-serving field', () => {
    const p = off('panda-oyster-sauce');
    expect(p).toMatchObject({ barcode: '0078895300017', name: 'Panda Brand Oyster Sauce', brand: 'Lee Kum Kee', per: '100g', carbs: 27, fat: 0.5, protein: 1.2, fiber: 0, sugars: 21, saturates: 0.1, salt: 11.31, energyKcal: 113, completeness: 0.775 });
    expect(p.countries).toEqual(['Canada', 'France', 'United Kingdom', 'United States']);
  });

  it('returns null for a product that is not found, and for anything that is not a product answer', () => {
    expect(parseOffProduct(JSON.parse(readFileSync('tests/fixtures/off/not-found.json', 'utf8')))).toBeNull();
    for (const junk of [null, undefined, 5, 'x', [], {}, { status: 1 }, { status: 1, product: 'x' }, { status: 0, product: {} }]) expect(parseOffProduct(junk)).toBeNull();
  });

  it('turns missing and malformed numbers into "not given", never 0', () => {
    const p = parseOffProduct({ status: 1, product: { code: '1', product_name: 'x', nutriments: { carbohydrates_100g: 'abc', fat_100g: -3, proteins_100g: '4.5', fiber_100g: null, salt_100g: Infinity } } })!;
    expect(p).toMatchObject({ carbs: null, fat: null, protein: 4.5, fiber: null, salt: null });
  });

  it('adds only the vitamins and minerals that have a value above zero (Open Food Facts writes 0 for the ones a packet does not declare), in the app\'s own units', () => {
    expect(off('panda-oyster-sauce').extras).toEqual([]); // vitamins A and C, iron and calcium are all 0
    expect(off('with-vitamins-and-minerals').extras).toEqual([
      { name: 'Calcium', unit: 'mg', value: 120 },
      { name: 'Iodine', unit: '\u00B5g', value: 30 },
      { name: 'Vitamin D', unit: '\u00B5g', value: 1.5 },
      { name: 'Vitamin B12', unit: '\u00B5g', value: 0.4 },
      { name: 'Thiamin', unit: 'mg', value: 0.14 },
    ]);
  });

  it('adds sodium only when the entry has no salt', () => {
    expect(off('panda-oyster-sauce').extras.some((e) => e.name === 'Sodium')).toBe(false);
    const noSalt = parseOffProduct({ status: 1, product: { code: '1', product_name: 'x', nutriments: { sodium_100g: 0.4, carbohydrates_100g: 1 } } })!;
    expect(noSalt.extras).toEqual([{ name: 'Sodium', unit: 'mg', value: 400 }]);
  });

  it('writes the name as "Brand Product", without repeating a brand the name already starts with', () => {
    expect(productDisplayName(off('trs-brown-lentils'))).toBe('TRS Brown Lentils');
    expect(productDisplayName({ ...off('trs-brown-lentils'), name: 'TRS Brown Lentils' })).toBe('TRS Brown Lentils');
    expect(productDisplayName({ ...off('trs-brown-lentils'), brand: null })).toBe('Brown Lentils');
    expect(productDisplayName({ ...off('trs-brown-lentils'), name: '' })).toBe('TRS');
  });
});

describe('values given per 100 ml', () => {
  it('are recognised, and left as they are until the weight of 100 ml is known', () => {
    const soy = off('kikkoman-soy-sauce-per-100ml');
    expect(soy.per).toBe('100ml');
    expect(perHundredGrams(soy, null)).toBe(soy);
    expect(perHundredGrams(soy, 0)).toBe(soy);
    expect(perHundredGrams(soy, -5)).toBe(soy);
  });

  it('are restated per 100 g from what 100 ml weighs: 100 ml of soy sauce weighing 115 g holds 100/115 of the figures per gram', () => {
    const converted = perHundredGrams(off('kikkoman-soy-sauce-per-100ml'), 115);
    expect(converted.per).toBe('100g');
    expect(converted.salt).toBeCloseTo(16.9 * (100 / 115), 4);
    expect(converted.carbs).toBeCloseTo(6.7 * (100 / 115), 4);
    expect(converted.protein).toBeCloseTo(10.4 * (100 / 115), 4);
    expect(converted.energyKcal).toBeCloseTo(61 * (100 / 115), 4);
  });

  it('scale the vitamins and minerals the same way, and a product already per 100 g is untouched', () => {
    const drink: LookupProduct = { ...off('with-vitamins-and-minerals'), per: '100ml' };
    expect(perHundredGrams(drink, 50).extras[0]).toEqual({ name: 'Calcium', unit: 'mg', value: 240 });
    const grams = off('panda-oyster-sauce');
    expect(perHundredGrams(grams, 115)).toBe(grams);
  });
});

describe('the sanity checks', () => {
  it('pass a clean entry with nothing to say', () => {
    expect(checkProduct(off('panda-oyster-sauce'))).toEqual({ blockers: [], warnings: [] });
  });

  it('BLOCK an entry with no nutrition values at all', () => {
    const result = checkProduct(off('no-nutrition'));
    expect(result.blockers).toHaveLength(1);
    expect(result.blockers[0]).toMatch(/no nutrition values/);
  });

  it('BLOCK sugars above carbohydrate, saturates above fat, and macros that add up to more than 100 g, saying why', () => {
    expect(checkProduct(off('sugars-more-than-carbs')).blockers[0]).toBe('Sugars (12 g) are more than carbohydrate (9 g), so this entry has an error. Use the label scan or type the values.');
    const fat = { ...off('trs-brown-lentils'), fat: 5, saturates: 7 };
    expect(checkProduct(fat).blockers[0]).toMatch(/Saturated fat \(7 g\) is more than fat \(5 g\)/);
    const heavy = { ...off('trs-brown-lentils'), carbs: 60, fat: 30, protein: 20, fiber: 5 };
    expect(checkProduct(heavy).blockers[0]).toMatch(/add up to 115 g in 100 g/);
  });

  it('allow a hair of rounding (sugars 0.04 g over carbohydrate) without blocking', () => {
    expect(checkProduct({ ...off('trs-brown-lentils'), carbs: 10, sugars: 10.04 }).blockers).toEqual([]);
  });

  it('WARN, without blocking, when the entry\'s calories do not fit its macros: the Heinz entry with 19.33 g carbohydrate and 81 kcal', () => {
    const result = checkProduct(off('heinz-baked-beans-bad-carbs'));
    expect(result.blockers).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/says 81 kcal.*about 105 kcal/);
  });

  it('WARN about the Morrisons tomatoes entry with 20 g of fibre in 100 g at 20 kcal, though no single number is impossible', () => {
    const result = checkProduct(off('morrisons-tomatoes-impossible-fibre'));
    expect(result.blockers).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/says 20 kcal/);
  });

  it('allow label rounding in the energy check (a few kcal either way is not a warning)', () => {
    const fine = { ...off('trs-brown-lentils'), carbs: 12.5, fat: 0.2, protein: 4.7, fiber: 3.7, energyKcal: 81 }; // 4*12.5 + 4*4.7 + 9*0.2 + 2*3.7 = 78
    expect(checkProduct(fine).warnings).toEqual([]);
  });

  it('WARN about very high salt, salt equal to fat (a copied value) and very high fibre; and do not warn when salt is simply high on a sauce', () => {
    expect(checkProduct({ ...off('trs-brown-lentils'), salt: 25 }).warnings.join(' ')).toMatch(/Salt of 25 g/);
    expect(checkProduct({ ...off('trs-brown-lentils'), fat: 10.1, salt: 10.1 }).warnings.join(' ')).toMatch(/exactly the same value/);
    expect(checkProduct({ ...off('trs-brown-lentils'), fiber: 55, carbs: 20, protein: 10, fat: 5 }).warnings.join(' ')).toMatch(/Fibre of 55 g/);
    expect(checkProduct(off('panda-oyster-sauce')).warnings).toEqual([]); // 11.3 g of salt in an oyster sauce is normal
  });

  it('check the values AFTER conversion from 100 ml, so a conversion cannot hide or create an impossible entry', () => {
    const soy = off('kikkoman-soy-sauce-per-100ml');
    expect(checkProduct(perHundredGrams(soy, 115)).blockers).toEqual([]);
    const light = checkProduct(perHundredGrams({ ...soy, carbs: 60, protein: 30, fat: 20 }, 50)).blockers; // per 100 ml it fits, per 100 g of something light it cannot
    expect(light.some((text) => /add up to/.test(text))).toBe(true);
  });

  it('blocks a single value above 100 g in 100 g, and energy above what pure fat gives', () => {
    const base = off('trs-brown-lentils');
    for (const [field, label] of [['sugars', 'Sugars'], ['saturates', 'Saturated fat'], ['fiber', 'Fibre'], ['salt', 'Salt']] as const) {
      const blockers = checkProduct({ ...base, carbs: null, fat: null, protein: 5, sugars: null, saturates: null, [field]: 300 }).blockers;
      expect(blockers.join(' '), field).toContain(label);
    }
    expect(checkProduct({ ...base, energyKcal: 1e9 }).blockers.join(' ')).toMatch(/impossible/);
    expect(checkProduct({ ...base, energyKcal: 900 }).blockers).toEqual([]);
  });
});

describe('liquids and numbers in a real Open Food Facts answer', () => {
  it('recognises a liquid from its pack quantity, because the answer says "100g" even for a drink', () => {
    const cola = off('coca-cola-330ml-answers-100g');
    expect(cola.per).toBe('100ml');
    const answer = (quantity: unknown, extra: Record<string, unknown> = {}) => parseOffProduct({ status: 1, product: { product_name: 'X', nutrition_data_per: '100g', quantity, nutriments: { carbohydrates_100g: 5 }, ...extra } })!.per;
    expect(answer('1 l')).toBe('100ml');
    expect(answer('6 x 33 cl')).toBe('100ml');
    expect(answer('750ml')).toBe('100ml');
    expect(answer('1.5 litres')).toBe('100ml');
    expect(answer('500 g')).toBe('100g');
    expect(answer('400 g (240 g drained)')).toBe('100g');
    expect(answer(undefined)).toBe('100g');
    expect(answer('x', { product_quantity_unit: 'ml' })).toBe('100ml');
    expect(answer('x', { product_quantity_unit: 'g' })).toBe('100g');
  });

  it('reads only decimal numbers: a hexadecimal or binary string is not a value', () => {
    const read = (value: unknown) => parseOffProduct({ status: 1, product: { product_name: 'X', nutriments: { proteins_100g: value } } })!.protein;
    expect(read('0x10')).toBeNull();
    expect(read('0b11')).toBeNull();
    expect(read('1e3')).toBeNull();
    expect(read('16')).toBe(16);
    expect(read(' 12.5 ')).toBe(12.5);
    expect(read(7)).toBe(7);
  });
});
