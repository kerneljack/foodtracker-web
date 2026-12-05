import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  lowerKey,
  MacroFormatter,
  plainNumber,
  recipeIngredientsWeightGrams,
  recipeNutrients,
  recipeServingGrams,
  recipeTotalNutrients,
  type FoodItem,
  type Recipe,
} from '../../domain/index.ts';
import { api, ApiError, type RecipeInput, type RecipeView } from '../api.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { ErrorBanner } from '../components/ErrorBanner.tsx';
import { MacroSummary } from '../components/MacroSummary.tsx';
import { useLoad } from '../hooks.ts';
import { useIsWide } from '../layout.tsx';
import { parseDecimal } from '../numbers.ts';

/** A cooked weight this many times the raw ingredients' weight, or this fraction of it, gets a gentle "check it" note (never a refusal). */
const ODD_RATIO_LOW = 0.3;
const ODD_RATIO_HIGH = 5;

type Editing = RecipeView | 'new' | { copyOf: RecipeView } | null;

export function RecipesPage() {
  const wide = useIsWide();
  const recipes = useLoad(api.listRecipes);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Editing>(null);
  const [archiving, setArchiving] = useState<RecipeView | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();

  const all = recipes.data ?? [];
  const needle = lowerKey(query.trim());
  const shown = all.filter((recipe) => lowerKey(recipe.name).includes(needle));

  // /recipes?edit=<id>: the Diary's picker sends a recipe that has no cooked weight yet here, straight into its editor.
  const wanted = params.get('edit');
  useEffect(() => {
    if (!wanted || recipes.data === null) return;
    const target = recipes.data.find((r) => r.id === wanted);
    if (target) setEditing(target);
    setParams({}, { replace: true });
  }, [wanted, recipes.data, setParams]);

  async function archive(recipe: RecipeView) {
    setBusy(true);
    try {
      await api.archiveRecipe(recipe.id);
      setArchiving(null);
      setArchiveError(null);
      recipes.reload();
    } catch (e) {
      setArchiveError(e instanceof ApiError ? e.message : 'Could not archive the recipe.');
    } finally {
      setBusy(false);
    }
  }

  const editingRecipe = editing !== null && editing !== 'new' && !('copyOf' in editing) ? editing : null;
  const copyOf = editing !== null && editing !== 'new' && 'copyOf' in editing ? editing.copyOf : null;

  return (
    <section className="stack">
      {!wide && <Link to="/settings">‹ Settings</Link>}
      <div className="page-header">
        <h1>Recipes</h1>
        <button type="button" className="primary" onClick={() => setEditing('new')}>
          Add Recipe
        </button>
      </div>
      <ErrorBanner message={recipes.error} />
      {recipes.error && recipes.data === null && (
        <button type="button" onClick={recipes.reload}>
          Try again
        </button>
      )}
      {recipes.data !== null && all.length > 0 && (
        <input type="search" aria-label="Search recipes" placeholder="Search recipes" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {recipes.loading && recipes.data === null && <p className="muted" role="status">Loading…</p>}
      {recipes.data !== null && all.length === 0 && (
        <div className="empty">
          <h2>No Recipes Yet</h2>
          <p className="muted">Group foods together into a recipe to log them as a single entry.</p>
        </div>
      )}
      {all.length > 0 && shown.length === 0 && <p className="muted">No recipes match “{query.trim()}”.</p>}
      <ul className="list">
        {shown.map((recipe) => (
          <li key={recipe.id} className="list-row">
            <button type="button" className="row-main" onClick={() => setEditing(recipe)}>
              <span className="row-title">{recipe.name}</span>
              <span className="muted">
                <MacroSummary values={recipe.totalNutrients} />{' '}
                {recipe.needsCookedWeight ? (
                  <span className="needs-weight">· Set cooked weight</span>
                ) : (
                  <>
                    · {MacroFormatter.format(recipe.cookedWeightGrams ?? 0)}g cooked
                    {recipe.servings !== null && ` · ${plainNumber(recipe.servings)} ${recipe.servings === 1 ? 'serving' : 'servings'}`}
                  </>
                )}
              </span>
            </button>
            <button type="button" className="row-action quiet-action" aria-label={`Duplicate ${recipe.name}`} onClick={() => setEditing({ copyOf: recipe })}>
              Duplicate
            </button>
            <button type="button" className="row-action" aria-label={`Archive ${recipe.name}`} onClick={() => { setArchiveError(null); setArchiving(recipe); }}>
              Archive
            </button>
          </li>
        ))}
      </ul>

      <Dialog open={editing !== null} title={editing === 'new' || copyOf ? 'New Recipe' : 'Edit Recipe'} onClose={() => setEditing(null)}>
        <RecipeEditor
          recipe={editingRecipe}
          copyOf={copyOf}
          onSaved={() => {
            setEditing(null);
            recipes.reload();
          }}
          onCancel={() => setEditing(null)}
        />
      </Dialog>

      <ConfirmDialog
        open={archiving !== null}
        title="Archive Recipe?"
        confirmLabel="Archive"
        busy={busy}
        onCancel={() => setArchiving(null)}
        onConfirm={() => archiving && void archive(archiving)}
      >
        <ErrorBanner message={archiveError} />
        <p>
          Archive <strong>{archiving?.name}</strong>? Existing diary entries using this recipe will be kept, but it won&apos;t appear in search anymore.
        </p>
      </ConfirmDialog>
    </section>
  );
}

interface IngredientDraft {
  key: number;
  food: FoodItem;
  amount: string;
}

let nextKey = 1;

function RecipeEditor({ recipe, copyOf, onSaved, onCancel }: { recipe: RecipeView | null; copyOf: RecipeView | null; onSaved(): void; onCancel(): void }) {
  const foods = useLoad(api.listFoods);
  // Editing a recipe, or starting a new one: from nothing, or as a copy of another (same ingredients and servings, a new name, and
  // NO cooked weight: a different batch weighs what it weighs).
  const source = recipe ?? copyOf;
  const [name, setName] = useState(recipe?.name ?? (copyOf ? `Copy of ${copyOf.name}` : ''));
  const [drafts, setDrafts] = useState<IngredientDraft[]>(() => (source?.ingredients ?? []).map((i) => ({ key: nextKey++, food: i.food, amount: String(i.portionGrams) })));
  const [cooked, setCooked] = useState(recipe?.cookedWeightGrams != null ? String(recipe.cookedWeightGrams) : '');
  const [servings, setServings] = useState(source?.servings != null ? String(source.servings) : '');
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A recipe that has no cooked weight yet opens on that field: it is the one thing missing.
  const focusWeight = recipe !== null && recipe.needsCookedWeight;

  // Running totals, from the same domain maths the server uses. A blank or invalid amount counts as 0 until the person fixes it.
  const cookedValue = cooked.trim() === '' ? null : parseDecimal(cooked);
  const servingsValue = servings.trim() === '' ? null : parseDecimal(servings);
  const asRecipe: Recipe = {
    id: '',
    name,
    isDeleted: false,
    createdDate: 0,
    updatedDate: 0,
    ingredients: drafts.map((d) => ({ id: String(d.key), food: d.food, portionGrams: parseDecimal(d.amount) ?? 0, enteredAmount: 0, enteredUnit: 'g' })),
    cookedWeightGrams: cookedValue !== null && cookedValue > 0 ? cookedValue : null,
    servings: servingsValue !== null && servingsValue > 0 ? servingsValue : null,
  };
  const rawWeight = recipeIngredientsWeightGrams(asRecipe);
  const totals = recipeTotalNutrients(asRecipe);
  const perHundred = asRecipe.cookedWeightGrams !== null ? recipeNutrients(asRecipe, 100) : null;
  const serving = recipeServingGrams(asRecipe);
  const perServing = serving !== null ? recipeNutrients(asRecipe, serving) : null;
  const ratio = asRecipe.cookedWeightGrams !== null && rawWeight > 0 ? asRecipe.cookedWeightGrams / rawWeight : null;
  const odd = ratio !== null && (ratio < ODD_RATIO_LOW || ratio > ODD_RATIO_HIGH);

  const taken = new Set(drafts.map((d) => d.food.id));
  const needle = lowerKey(search.trim());
  const candidates = (foods.data ?? []).filter((f) => !taken.has(f.id) && lowerKey(f.name).includes(needle));

  function build(): RecipeInput | string {
    const trimmed = name.trim();
    if (trimmed === '') return 'Name is required.';
    if (drafts.length === 0) return 'Add at least one ingredient.';
    const ingredients: RecipeInput['ingredients'] = [];
    for (const draft of drafts) {
      const grams = parseDecimal(draft.amount);
      if (grams === null || grams <= 0) return `Enter the amount of ${draft.food.name} in grams (more than 0, using a point for decimals).`;
      ingredients.push({ foodId: draft.food.id, portionGrams: grams });
    }
    if (cooked.trim() === '' || cookedValue === null || cookedValue <= 0) {
      return 'Enter the weight of the finished dish in grams (weigh it after cooking; more than 0, using a point for decimals).';
    }
    if (servings.trim() !== '' && (servingsValue === null || servingsValue <= 0)) return 'Enter the number of servings as a number more than 0, or leave it blank.';
    return { name: trimmed, cookedWeightGrams: cookedValue, servings: servingsValue, ingredients };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const input = build();
    if (typeof input === 'string') return setError(input);
    setBusy(true);
    setError(null);
    try {
      if (recipe) await api.updateRecipe(recipe.id, input);
      else await api.createRecipe(input);
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the recipe. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <ErrorBanner message={error} />
      <label>
        Recipe name
        <input autoComplete="off" data-autofocus={recipe === null ? true : undefined} value={name} onChange={(e) => setName(e.target.value)} />
      </label>

      <fieldset className="stack">
        <legend>Ingredients</legend>
        {drafts.map((draft) => (
          <div key={draft.key} className="ingredient-row">
            <span className="row-title">
              {draft.food.name}
              {draft.food.isDeleted && <span className="muted"> (archived)</span>}
            </span>
            <label className="with-suffix">
              <span className="visually-hidden">Amount of {draft.food.name} in grams</span>
              <input
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={draft.amount}
                onChange={(e) => setDrafts((rows) => rows.map((r) => (r.key === draft.key ? { ...r, amount: e.target.value } : r)))}
              />
              <span className="suffix" aria-hidden="true">g</span>
            </label>
            <button type="button" className="icon-button quiet" aria-label={`Remove ${draft.food.name}`} onClick={() => setDrafts((rows) => rows.filter((r) => r.key !== draft.key))}>
              ×
            </button>
          </div>
        ))}

        {picking ? (
          <div className="stack picker">
            <input type="search" aria-label="Search foods" placeholder="Search foods" autoFocus value={search} onChange={(e) => setSearch(e.target.value)} />
            {foods.error && <ErrorBanner message={foods.error} />}
            {foods.loading && foods.data === null && <p className="muted" role="status">Loading…</p>}
            {foods.data !== null && candidates.length === 0 && <p className="muted">{(foods.data.length === 0) ? 'No foods yet. Add some in the Food Database first.' : 'No foods to add.'}</p>}
            <ul className="list picker-list">
              {candidates.map((food) => (
                <li key={food.id}>
                  <button
                    type="button"
                    className="row-main"
                    onClick={() => {
                      setDrafts((rows) => [...rows, { key: nextKey++, food, amount: '' }]);
                      setPicking(false);
                      setSearch('');
                    }}
                  >
                    {food.name}
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" onClick={() => { setPicking(false); setSearch(''); }}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setPicking(true)}>
            Add Ingredient
          </button>
        )}
      </fieldset>

      <div className="stack">
        <label>
          Weight after cooking
          <span className="with-suffix">
            <input
              inputMode="decimal"
              autoComplete="off"
              aria-describedby="cooked-hint"
              data-autofocus={focusWeight ? true : undefined}
              value={cooked}
              onChange={(e) => setCooked(e.target.value)}
            />
            <span className="suffix" aria-hidden="true">g</span>
          </span>
        </label>
        <p id="cooked-hint" className="muted">
          Weigh the finished dish and enter it here. Portions are shares of this weight, so it is what makes the calories per gram right.
        </p>
        {odd && ratio !== null && (
          <p className="soft-warning" role="note" data-testid="weight-note">
            That is {MacroFormatter.format(ratio)}× the weight of the raw ingredients ({MacroFormatter.format(rawWeight)}g), so check it.
          </p>
        )}
        <label>
          Servings (optional)
          <input inputMode="decimal" autoComplete="off" placeholder="e.g. 5" value={servings} onChange={(e) => setServings(e.target.value)} />
        </label>
      </div>

      <div className="card totals" aria-label="Recipe totals">
        <h2>Total</h2>
        <p>
          Raw ingredients: <strong data-testid="total-weight">{MacroFormatter.format(rawWeight)}g</strong>
        </p>
        <p data-testid="total-macros">
          As made: <MacroSummary values={totals} />
        </p>
        {perHundred !== null && (
          <p data-testid="per-100g">
            Per 100 g cooked: <MacroSummary values={perHundred} />
          </p>
        )}
        {serving !== null && perServing !== null && (
          <p data-testid="per-serving">
            Per serving ({MacroFormatter.format(serving)}g): <MacroSummary values={perServing} />
          </p>
        )}
      </div>

      <div className="button-row">
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}
