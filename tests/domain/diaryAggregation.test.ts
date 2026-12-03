// Ported from android/.../domain/DiaryAggregationTest.kt (all 4 cases) + web-specific additions.
import { describe, expect, it } from 'vitest';
import {
  group,
  groupedNutrientFacts,
  PINNED_NUTRIENT_NAMES,
  pinnedNutrientTotal,
  saturatedFatTotal,
  sugarTotal,
  total,
} from '../../src/domain/index.ts';
import { assertNear, makeCategory, makeEntry, makeFact, makeFood } from './helpers.ts';

describe('Diary aggregation', () => {
  it('group preserves category order and keeps empty categories', () => {
    const breakfast = makeCategory('Breakfast', 0);
    const lunch = makeCategory('Lunch', 1);
    const entries = [makeEntry(breakfast, makeFood({ name: 'Oats' }))];

    const sections = group(entries, [breakfast, lunch]);

    expect(sections).toHaveLength(2);
    expect(sections[0]!.category.name).toBe('Breakfast');
    expect(sections[0]!.entries).toHaveLength(1);
    expect(sections[1]!.category.name).toBe('Lunch');
    expect(sections[1]!.entries).toHaveLength(0);
  });

  it('total sums nutrients across all entries', () => {
    const breakfast = makeCategory('Breakfast', 0);
    const entries = [
      makeEntry(breakfast, makeFood({ name: 'Oats' }), 100),
      makeEntry(breakfast, makeFood({ name: 'Milk' }), 100),
    ];
    assertNear(total(entries).carbs, 20);
  });

  it('groupedNutrientFacts excludes pinned names case-insensitively and sorts case-insensitively', () => {
    const breakfast = makeCategory('Breakfast', 0);
    const food = makeFood({
      name: 'Oats',
      nutrientFacts: [makeFact('sugars', 5, 'g'), makeFact('Sodium', 400, 'mg'), makeFact('calcium', 100, 'mg')],
    });

    const result = groupedNutrientFacts([makeEntry(breakfast, food)]);

    expect(result.map((f) => f.name)).toEqual(['calcium', 'Sodium']);
  });

  it('sugarTotal and saturatedFatTotal return the pinned totals or null when absent', () => {
    const breakfast = makeCategory('Breakfast', 0);
    const withSugar = [makeEntry(breakfast, makeFood({ name: 'Oats', nutrientFacts: [makeFact('Sugars', 5, 'g')] }))];
    const withoutSugar = [makeEntry(breakfast, makeFood({ name: 'Plain' }))];

    assertNear(sugarTotal(withSugar)!.value, 5);
    expect(sugarTotal(withoutSugar)).toBeNull();
    expect(saturatedFatTotal(withSugar)).toBeNull();
  });

  // ---- Web-specific additions ----

  it('PINNED_NUTRIENT_NAMES is exactly Sugars and Saturated Fat (ADR 0002: must not grow casually)', () => {
    expect([...PINNED_NUTRIENT_NAMES]).toEqual(['Sugars', 'Saturated Fat']);
  });

  it('pinnedNutrientTotal sums across entries and converts units', () => {
    const breakfast = makeCategory('Breakfast', 0);
    const entries = [
      makeEntry(breakfast, makeFood({ nutrientFacts: [makeFact('Saturated Fat', 2, 'g')] }), 100),
      makeEntry(breakfast, makeFood({ nutrientFacts: [makeFact('saturated fat', 500, 'mg')] }), 100),
    ];
    const result = pinnedNutrientTotal('SATURATED FAT', entries)!;
    expect(result.name).toBe('Saturated Fat'); // first-seen casing
    expect(result.unit).toBe('g');
    assertNear(result.value, 2.5);
  });

  it('group matches entries to categories by id, not by name', () => {
    const a = makeCategory('Snack', 0);
    const b = makeCategory('Snack', 1); // same name, different category
    const sections = group([makeEntry(a, makeFood())], [a, b]);
    expect(sections[0]!.entries).toHaveLength(1);
    expect(sections[1]!.entries).toHaveLength(0);
  });

  it('total of no entries is zero', () => {
    expect(total([])).toEqual({ carbs: 0, fat: 0, protein: 0, fiber: 0 });
  });
});
