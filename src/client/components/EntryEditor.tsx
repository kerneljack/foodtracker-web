import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import {
  MacroFormatter,
  plainNumber,
  foodAsNutrientSource,
  lowerKey,
  recipeAsNutrientSource,
  recipeCookedWeightGrams,
  recipeNeedsCookedWeight,
  recipeNutrients,
  recipeServingGrams,
  recipeTotalNutrients,
  type FoodItem,
  type MealCategory,
  type MealEntry,
  type NutrientSource,
  type Recipe,
} from '../../domain/index.ts';
import { api, ApiError, type EntryInput, type RecipeView } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { parseDecimal } from '../numbers.ts';
import { ErrorBanner } from './ErrorBanner.tsx';
import { MacroSummary } from './MacroSummary.tsx';

/** A food or a recipe in the combined picker (view-only, never sent as such). */
type Pickable = { kind: 'food'; food: FoodItem } | { kind: 'recipe'; recipe: Recipe };
const nameOf = (item: Pickable) => (item.kind === 'food' ? item.food.name : item.recipe.name);
const idOf = (item: Pickable) => (item.kind === 'food' ? item.food.id : item.recipe.id);
const sourceOf = (item: Pickable): NutrientSource => (item.kind === 'food' ? foodAsNutrientSource(item.food) : recipeAsNutrientSource(item.recipe));

interface EntryEditorProps {
  /** The entry being edited, or null to add one. */
  entry: MealEntry | null;
  categories: readonly MealCategory[];
  /** Add mode: the category to start on. */
  defaultCategoryId: string;
  /** Add mode: the day being viewed; the entry gets this day at the current time of day. */
  day: Date;
  onSaved(): void;
  onCancel(): void;
}

/**
 * Add / edit one Diary entry (port of AddEntryView / EditEntryView): pick a food or a recipe, a
 * portion in grams, a category and notes, with a live preview of what it adds up to. Until
 * something is picked the sheet shows the searchable picker; after, the form, with Save beside the
 * food's name at the top (Cancel stays at the bottom). Save is never disabled: a missing piece is
 * always answered with a message (Enter in the search box too, before anything is picked).
 */
export function EntryEditor({ entry, categories, defaultCategoryId, day, onSaved, onCancel }: EntryEditorProps) {
  const initial: Pickable | null = entry?.food ? { kind: 'food', food: entry.food } : entry?.recipe ? { kind: 'recipe', recipe: entry.recipe } : null;
  const [selected, setSelected] = useState<Pickable | null>(initial);
  const [search, setSearch] = useState('');
  // How the amount is typed: grams, or (a recipe that has servings) servings. An entry logged in servings reopens in servings.
  const [unit, setUnit] = useState<'g' | 'servings'>(entry?.enteredServings != null ? 'servings' : 'g');
  const [count, setCount] = useState('1'); // how many of the chosen typical weight (2 sausages)
  const [chosenWeight, setChosenWeight] = useState<number | null>(null); // index of the typical weight whose count x grams is in Amount; typing an amount by hand lets go of it
  /** Amount = how many x the typical weight, when "how many" is a number above 0 (anything else leaves Amount alone). */
  function fillFromWeight(grams: number, howMany: string) {
    const n = parseDecimal(howMany);
    if (n === null || n <= 0) return;
    setAmount(plainNumber(Math.round(n * grams * 100) / 100));
    setUnit('g');
  }
  const [amount, setAmount] = useState(entry ? (entry.enteredServings != null ? plainNumber(entry.enteredServings) : MacroFormatter.formatted(entry.portionGrams)) : '');
  const navigate = useNavigate();
  const [categoryId, setCategoryId] = useState(entry?.category.id ?? defaultCategoryId);
  const [notes, setNotes] = useState(entry?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The picker's data is only needed while nothing is picked.
  const items = useLoad(() => Promise.all([api.listFoods(), api.listRecipes()]));

  // One serving in grams, for a recipe that has servings and a cooked weight (the only case the grams | servings switch exists).
  const servingGrams = selected?.kind === 'recipe' ? recipeServingGrams(selected.recipe) : null;
  const typed = parseDecimal(amount) ?? 0;
  const inServings = unit === 'servings' && servingGrams !== null;
  const grams = inServings ? typed * (servingGrams as number) : typed;
  const source = selected ? sourceOf(selected) : null;
  const preview = source?.nutrients(grams) ?? null;
  const previewFacts = source ? [...source.scaledNutrientFacts(grams)].sort((a, b) => (lowerKey(a.name) < lowerKey(b.name) ? -1 : lowerKey(a.name) > lowerKey(b.name) ? 1 : 0)) : [];

  const available: Pickable[] = [
    ...(items.data?.[0] ?? []).map((food): Pickable => ({ kind: 'food', food })),
    ...(items.data?.[1] ?? []).map((recipe: RecipeView): Pickable => ({ kind: 'recipe', recipe })),
  ]
    .filter((item) => lowerKey(nameOf(item)).includes(lowerKey(search.trim())))
    .sort((a, b) => (lowerKey(nameOf(a)) < lowerKey(nameOf(b)) ? -1 : lowerKey(nameOf(a)) > lowerKey(nameOf(b)) ? 1 : 0));

  /** Switching the unit converts what is typed, so the same portion stays the same portion. */
  function chooseUnit(next: 'g' | 'servings') {
    if (next === unit || servingGrams === null) return;
    const value = parseDecimal(amount);
    if (value !== null && amount.trim() !== '') {
      setAmount(next === 'servings' ? plainNumber(Math.round((value / servingGrams) * 100) / 100) : MacroFormatter.formatted(Math.round(value * servingGrams * 10) / 10));
    }
    setUnit(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!selected) return setError('Select a food to log.');
    if (!categories.some((c) => c.id === categoryId)) return setError('Select a category.');
    const portion = parseDecimal(amount);
    if (portion === null) return setError('The amount must be a number such as 150 or 12.5 (use a point, not a comma).');
    if (portion <= 0) return setError('Enter a portion greater than zero.');

    const now = new Date();
    const input: EntryInput = {
      // A new entry is stamped with the viewed day at the current time of day; an edit keeps its date.
      date: entry?.date ?? new Date(day.getFullYear(), day.getMonth(), day.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()).getTime(),
      // In servings the server works the grams out from the recipe's serving weight; the number sent is the same arithmetic, for the preview.
      portionGrams: inServings ? portion * (servingGrams as number) : portion,
      notes: notes.trim() === '' ? null : notes.trim(),
      categoryId,
      foodId: selected.kind === 'food' ? selected.food.id : null,
      recipeId: selected.kind === 'recipe' ? selected.recipe.id : null,
      enteredServings: inServings ? portion : null,
    };
    setBusy(true);
    setError(null);
    try {
      if (entry) await api.updateEntry(entry.id, input);
      else await api.createEntry(input);
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the entry. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <ErrorBanner message={error} />

      {selected === null ? (
        <div className="stack">
          <input type="search" aria-label="Search foods" placeholder="Search foods" data-autofocus value={search} onChange={(e) => setSearch(e.target.value)} />
          {items.error && <ErrorBanner message={items.error} />}
          {items.loading && items.data === null && <p className="muted" role="status">Loading…</p>}
          {items.data !== null && available.length === 0 && (
            <p className="muted">{items.data[0].length + items.data[1].length === 0 ? 'No foods or recipes yet. Add some in the Food Database first.' : 'Nothing matches.'}</p>
          )}
          <ul className="list picker-list">
            {available.map((item) => (
              <li key={`${item.kind}-${idOf(item)}`}>
                {item.kind === 'recipe' && recipeNeedsCookedWeight(item.recipe) ? (
                  // The strict rule: a recipe with no cooked weight cannot be logged. It stays in the list, and one tap goes to its editor.
                  <button type="button" className="row-main" onClick={() => navigate(`/recipes?edit=${item.recipe.id}`)}>
                    <span className="row-title">{nameOf(item)}</span>
                    <span className="needs-weight">Set cooked weight to log it</span>
                  </button>
                ) : (
                  <button type="button" className="row-main" onClick={() => { setSelected(item); setError(null); setUnit('g'); setChosenWeight(null); setCount('1'); }}>
                    <span className="row-title">{nameOf(item)}</span>
                    {item.kind === 'recipe' && <span className="muted">Recipe</span>}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <div className="page-header">
            <h3 className="selected-name">{nameOf(selected)}</h3>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
          {selected.kind === 'food' && (selected.food.note !== null || selected.food.portions.length > 0) && (
            <div className="food-memo stack" aria-label="Notes for this food">
              {selected.food.note !== null && <p data-testid="food-note">{selected.food.note}</p>}
              {selected.food.portions.length > 0 && (
                <>
                  <div className="chip-row" role="group" aria-label="Typical weights">
                    {selected.food.portions.map((p, index) => (
                      <button key={`${p.label}-${p.grams}`} type="button" className="chip" aria-pressed={chosenWeight === index} onClick={() => { setChosenWeight(index); fillFromWeight(selected.food.portions[index]!.grams, count); }}>
                        {p.label} · {plainNumber(p.grams)} g
                      </button>
                    ))}
                  </div>
                  <label className="count-field">
                    How many
                    <input
                      inputMode="decimal"
                      autoComplete="off"
                      value={count}
                      onChange={(e) => {
                        setCount(e.target.value);
                        // changing the number multiplies the chosen weight straight away; a food with only one weight needs no tap first
                        const index = chosenWeight ?? (selected.food.portions.length === 1 ? 0 : null);
                        if (index !== null) {
                          setChosenWeight(index);
                          fillFromWeight(selected.food.portions[index]!.grams, e.target.value);
                        }
                      }}
                    />
                  </label>
                </>
              )}
            </div>
          )}
          <label>
            Amount
            <span className="with-suffix">
              <input inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => { setAmount(e.target.value); setChosenWeight(null); }} />
              <span className="suffix" aria-hidden="true">{inServings ? (typed === 1 ? 'serving' : 'servings') : 'g'}</span>
            </span>
          </label>
          {servingGrams !== null && (
            <div className="unit-switch" role="group" aria-label="Grams or servings">
              <button type="button" aria-pressed={unit === 'g'} onClick={() => chooseUnit('g')}>
                g
              </button>
              <button type="button" aria-pressed={unit === 'servings'} onClick={() => chooseUnit('servings')}>
                servings
              </button>
            </div>
          )}
          {inServings && (
            <p className="muted" data-testid="serving-equivalent">
              = {MacroFormatter.format(grams)} g ({MacroFormatter.format(servingGrams as number)} g per serving)
            </p>
          )}
          <label>
            Category
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Notes
            <input autoComplete="off" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>

          <div className="card stack" aria-label="Preview">
            <h4>Preview</h4>
            <p data-testid="preview-macros"><MacroSummary values={preview!} /></p>
            {selected.kind === 'recipe' && (
              <p className="muted">
                Whole recipe: {MacroFormatter.format(recipeCookedWeightGrams(selected.recipe))}g cooked · <MacroSummary values={recipeTotalNutrients(selected.recipe)} />
              </p>
            )}
            {selected.kind === 'recipe' && servingGrams !== null && (
              <p className="muted" data-testid="per-serving-preview">
                One serving ({MacroFormatter.format(servingGrams)}g): <MacroSummary values={recipeNutrients(selected.recipe, servingGrams)} />
              </p>
            )}
            {previewFacts.length > 0 && (
              <>
                <h4>Micronutrients</h4>
                <dl className="facts" data-testid="preview-facts">
                  {previewFacts.map((fact) => (
                    <div key={fact.name} className="fact-row">
                      <dt>{fact.name}</dt>
                      <dd>
                        {MacroFormatter.formatNutrientFact(fact.value, fact.unit)} {fact.unit}
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </div>
        </>
      )}

      <div className="button-row">
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
