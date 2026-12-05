import { useEffect, useRef, useState, type FormEvent } from 'react';
import { foodNutrients, isEmptyLabel, productDisplayName, type LookupProduct, lowerKey, MacroFormatter, NUTRIENT_UNIT_OPTIONS, plainNumber, PINNED_NUTRIENT_NAMES, equalsIgnoreCase, type FoodItem, type ParsedNutritionLabel, type ScannedNutrient } from '../../domain/index.ts';
import { api, ApiError, type FoodInput } from '../api.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { BarcodeLookup } from '../components/BarcodeLookup.tsx';
import { ErrorBanner } from '../components/ErrorBanner.tsx';
import { MacroSummary } from '../components/MacroSummary.tsx';
import { useLoad } from '../hooks.ts';
import { parseDecimal, parseOptionalDecimal } from '../numbers.ts';
import { downloadLabel } from '../download.ts';
import { OcrError, readLabel, type ScanProgress } from '../ocr.ts';

const SUGARS = 'Sugars';
const SATURATED_FAT = 'Saturated Fat';

export function FoodsPage() {
  const foods = useLoad(api.listFoods);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<FoodItem | 'new' | null>(null);
  const [archiving, setArchiving] = useState<FoodItem | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const all = foods.data ?? [];
  const needle = lowerKey(query.trim());
  const shown = all.filter((food) => lowerKey(food.name).includes(needle));

  async function archive(food: FoodItem) {
    setBusy(true);
    try {
      await api.archiveFood(food.id);
      setArchiving(null);
      setArchiveError(null);
      foods.reload();
    } catch (e) {
      setArchiveError(e instanceof ApiError ? e.message : 'Could not archive the food.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack">
      <div className="page-header">
        <h1>Food Database</h1>
        <button type="button" className="primary" onClick={() => setEditing('new')}>
          Add Food
        </button>
      </div>
      <ErrorBanner message={foods.error} />
      {foods.error && foods.data === null && (
        <button type="button" onClick={foods.reload}>
          Try again
        </button>
      )}
      {foods.data !== null && all.length > 0 && (
        <input type="search" aria-label="Search foods" placeholder="Search foods" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {foods.loading && foods.data === null && <p className="muted" role="status">Loading…</p>}
      {foods.data !== null && all.length === 0 && (
        <div className="empty">
          <h2>No Foods Yet</h2>
          <p className="muted">Add a food to start tracking your meals.</p>
        </div>
      )}
      {all.length > 0 && shown.length === 0 && <p className="muted">No foods match “{query.trim()}”.</p>}
      <ul className="list">
        {shown.map((food) => (
          <li key={food.id} className="list-row">
            <button type="button" className="row-main" onClick={() => setEditing(food)}>
              <span className="row-title">{food.name}</span>
              <span className="muted"><MacroSummary values={foodNutrients(food, 100)} /> /100g</span>
            </button>
            <button type="button" className="row-action" aria-label={`Archive ${food.name}`} onClick={() => { setArchiveError(null); setArchiving(food); }}>
              Archive
            </button>
          </li>
        ))}
      </ul>

      <Dialog open={editing !== null} title={editing === 'new' ? 'Add Food' : 'Edit Food'} onClose={() => setEditing(null)}>
        <FoodEditor
          key={editing === 'new' || editing === null ? 'new' : editing.id}
          food={editing === 'new' || editing === null ? null : editing}
          foods={all}
          onOpenExisting={(existing) => setEditing(existing)}
          onSaved={() => {
            setEditing(null);
            foods.reload();
          }}
          onCancel={() => setEditing(null)}
        />
      </Dialog>

      <ConfirmDialog
        open={archiving !== null}
        title="Archive Food?"
        confirmLabel="Archive"
        busy={busy}
        onCancel={() => setArchiving(null)}
        onConfirm={() => archiving && void archive(archiving)}
      >
        <ErrorBanner message={archiveError} />
        <p>
          Archive <strong>{archiving?.name}</strong>? Existing diary entries and recipes using this food will be kept, but it won&apos;t appear in search anymore.
        </p>
      </ConfirmDialog>
    </section>
  );
}

interface NutrientDraft {
  key: number;
  name: string;
  value: string;
  unit: string;
}

const isPinned = (name: string) => PINNED_NUTRIENT_NAMES.some((pinned) => equalsIgnoreCase(pinned, name));

/** A pinned nutrient's field holds grams; one stored in another unit stays in the extra list so its unit is not lost. */
function pinnedValue(food: FoodItem | null, name: string): string {
  const fact = food?.nutrientFacts.find((f) => equalsIgnoreCase(f.name, name) && f.unit === 'g');
  return fact ? MacroFormatter.formatted(fact.value) : '';
}

interface PortionDraft {
  key: number;
  label: string;
  grams: string;
}

let nextKey = 1;

function FoodEditor({ food, foods, onOpenExisting, onSaved, onCancel }: { food: FoodItem | null; foods: readonly FoodItem[]; onOpenExisting(food: FoodItem): void; onSaved(): void; onCancel(): void }) {
  const [name, setName] = useState(food?.name ?? '');
  const [carbs, setCarbs] = useState(food ? MacroFormatter.formatted(food.carbsPer100g) : '');
  const [sugars, setSugars] = useState(pinnedValue(food, SUGARS));
  const [fat, setFat] = useState(food ? MacroFormatter.formatted(food.fatPer100g) : '');
  const [saturatedFat, setSaturatedFat] = useState(pinnedValue(food, SATURATED_FAT));
  const [protein, setProtein] = useState(food ? MacroFormatter.formatted(food.proteinPer100g) : '');
  const [fiber, setFiber] = useState(food ? MacroFormatter.formatted(food.fiberPer100g) : '');
  const [extra, setExtra] = useState<NutrientDraft[]>(() =>
    (food?.nutrientFacts ?? [])
      .filter((f) => !(isPinned(f.name) && f.unit === 'g'))
      .map((f) => ({ key: nextKey++, name: f.name, value: MacroFormatter.formatted(f.value), unit: f.unit })),
  );
  const [note, setNote] = useState(food?.note ?? '');
  const [portions, setPortions] = useState<PortionDraft[]>(() => (food?.portions ?? []).map((p) => ({ key: nextKey++, label: p.label, grams: plainNumber(p.grams) })));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const savedBarcode = food?.barcode ?? null;
  const [barcode, setBarcode] = useState<string | null>(savedBarcode); // set by a barcode lookup; shown with its source

  // Label scanning (adding a new food only): the OCR runs in this browser; see src/client/ocr.ts.
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null); // null = not scanning
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [scanText, setScanText] = useState<{ lines: string[]; how: string } | null>(null); // what the scanner actually read, to check a wrong number against
  const photoInput = useRef<HTMLInputElement>(null);
  const scanAbort = useRef<AbortController | null>(null);
  useEffect(() => () => scanAbort.current?.abort(), []); // closing the sheet stops a scan in progress

  /** Puts what the scan found into the form. Only the fields it FOUND are replaced; everything else stays as it was. */
  function applyScan(parsed: ParsedNutritionLabel, extras: ScannedNutrient[]): string {
    const set: [string, number | null, (text: string) => void][] = [
      ['Carbohydrates', parsed.carbsPer100g, setCarbs],
      ['Sugars', parsed.sugarPer100g, setSugars],
      ['Fat', parsed.fatPer100g, setFat],
      ['Saturated Fat', parsed.saturatedFatPer100g, setSaturatedFat],
      ['Protein', parsed.proteinPer100g, setProtein],
      ['Fiber', parsed.fiberPer100g, setFiber],
    ];
    for (const [, value, setter] of set) if (value !== null) setter(plainNumber(value));
    if (parsed.saltPer100g !== null) {
      const salt = plainNumber(parsed.saltPer100g);
      setExtra((rows) =>
        rows.some((row) => equalsIgnoreCase(row.name.trim(), 'Salt'))
          ? rows.map((row) => (equalsIgnoreCase(row.name.trim(), 'Salt') ? { ...row, value: salt, unit: 'g' } : row))
          : [...rows, { key: nextKey++, name: 'Salt', value: salt, unit: 'g' }],
      );
    }
    // vitamins and minerals from the same table go into Additional Nutrients too: a row with the same name is updated, otherwise one is added
    for (const extra of extras) {
      const value = plainNumber(extra.value);
      setExtra((rows) =>
        rows.some((row) => equalsIgnoreCase(row.name.trim(), extra.name))
          ? rows.map((row) => (equalsIgnoreCase(row.name.trim(), extra.name) ? { ...row, value, unit: extra.unit } : row))
          : [...rows, { key: nextKey++, name: extra.name, value, unit: extra.unit }],
      );
    }
    const labels: [string, number | null][] = [...set.map(([label, value]): [string, number | null] => [label, value]), ['Salt', parsed.saltPer100g]];
    const found = [...labels.filter(([, value]) => value !== null).map(([label]) => label), ...extras.map((extra) => extra.name)];
    const missing = labels.filter(([, value]) => value === null).map(([label]) => label);
    return `Filled in: ${found.join(', ')}.${missing.length > 0 ? ` Not found: ${missing.join(', ')}.` : ''} Check every number against the packet before saving.`;
  }

  async function scan(file: File) {
    scanAbort.current?.abort();
    const controller = new AbortController();
    scanAbort.current = controller;
    setError(null);
    setScanNote(null);
    setScanText(null);
    setScanProgress({ stage: 'loading', attempt: 1, attempts: 1, fraction: 0 });
    try {
      const result = await readLabel(file, setScanProgress, controller.signal);
      if (controller.signal.aborted) return;
      setScanText({ lines: result.lines, how: result.how });
      if (isEmptyLabel(result.label)) setError("Couldn't read this label reliably. Try a clearer, well-lit photo with the whole nutrition table in view, or enter the values manually.");
      else setScanNote(applyScan(result.label, result.extras));
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e instanceof OcrError ? e.message : "Couldn't read this label. Try a clearer, well-lit photo, or enter the values manually.");
    } finally {
      if (scanAbort.current === controller) setScanProgress(null);
    }
  }

  /** Puts a confirmed Open Food Facts product (already per 100 g) into the form: every value it has, nothing it lacks. */
  function applyLookup(product: LookupProduct) {
    setName(productDisplayName(product));
    const set: [number | null, (text: string) => void][] = [
      [product.carbs, setCarbs], [product.sugars, setSugars], [product.fat, setFat],
      [product.saturates, setSaturatedFat], [product.protein, setProtein], [product.fiber, setFiber],
    ];
    for (const [value, setter] of set) if (value !== null) setter(plainNumber(value));
    const incoming = [...(product.salt !== null ? [{ name: 'Salt', value: product.salt, unit: 'g' }] : []), ...product.extras];
    for (const item of incoming) {
      const value = plainNumber(item.value);
      setExtra((rows) =>
        rows.some((row) => equalsIgnoreCase(row.name.trim(), item.name))
          ? rows.map((row) => (equalsIgnoreCase(row.name.trim(), item.name) ? { ...row, value, unit: item.unit } : row))
          : [...rows, { key: nextKey++, name: item.name, value, unit: item.unit }],
      );
    }
    setBarcode(product.barcode);
    setError(null);
    setScanNote(`Filled in from Open Food Facts (barcode ${product.barcode}). Check every number against the packet before saving.`);
  }

  const updateExtra = (key: number, patch: Partial<NutrientDraft>) => setExtra((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  /** Builds what the server takes, or returns the first problem in words. */
  function build(): FoodInput | string {
    const trimmed = name.trim();
    if (trimmed === '') return 'Name is required.';
    const macro = (text: string, label: string) => parseDecimal(text) ?? `${label} must be a number such as 12.5 (use a point, not a comma).`;
    const macros = { carbs: macro(carbs, 'Carbohydrates'), fat: macro(fat, 'Fat'), protein: macro(protein, 'Protein'), fiber: macro(fiber, 'Fiber') };
    for (const value of Object.values(macros)) if (typeof value === 'string') return value;

    const facts: FoodInput['nutrientFacts'] = [];
    for (const [label, text] of [[SUGARS, sugars], [SATURATED_FAT, saturatedFat]] as const) {
      const value = parseOptionalDecimal(text);
      if (value === 'invalid') return `${label} must be a number such as 12.5 (use a point, not a comma).`;
      if (value !== null) facts.push({ name: label, value, unit: 'g' });
    }
    for (const row of extra) {
      const rowName = row.name.trim();
      if (rowName === '') continue; // a blank row is ignored, as on the native apps
      const value = parseDecimal(row.value);
      if (value === null) return `${rowName}: the value must be a number such as 12.5 (use a point, not a comma).`;
      facts.push({ name: rowName, value, unit: row.unit });
    }
    const typical: { label: string; grams: number }[] = [];
    for (const [i, row] of portions.entries()) {
      const label = row.label.trim();
      if (label === '' && row.grams.trim() === '') continue; // a blank row is ignored
      const grams = parseDecimal(row.grams);
      if (label === '') return `Typical weight ${i + 1}: enter what it is, such as "1 sausage".`;
      if (grams === null || grams <= 0) return `Typical weight ${i + 1} (${label}): the grams must be a number above 0, such as 45 (use a point, not a comma).`;
      typical.push({ label, grams });
    }
    return {
      name: trimmed,
      note: note.trim() === '' ? null : note.trim(),
      portions: typical,
      carbsPer100g: macros.carbs as number,
      fatPer100g: macros.fat as number,
      proteinPer100g: macros.protein as number,
      fiberPer100g: macros.fiber as number,
      nutrientFacts: facts,
      ...(barcode !== savedBarcode ? { barcode } : {}),
    };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const input = build();
    if (typeof input === 'string') return setError(input);
    setBusy(true);
    setError(null);
    try {
      if (food) await api.updateFood(food.id, input);
      else await api.createFood(input);
      onSaved();
    } catch (e) {
      // The sheet stays open with everything typed still in it.
      setError(e instanceof ApiError ? e.message : 'Could not save the food. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const field = (label: string, value: string, set: (v: string) => void, extraClass = '') => (
    <label className={extraClass}>
      {label}
      <span className="with-suffix">
        <input inputMode="decimal" autoComplete="off" value={value} onChange={(e) => set(e.target.value)} />
        <span className="suffix" aria-hidden="true">g</span>
      </span>
    </label>
  );

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <ErrorBanner message={error} />
      <label>
        Name
        <input autoComplete="off" data-autofocus={food === null ? true : undefined} value={name} onChange={(e) => setName(e.target.value)} />
      </label>

      {food === null && (
        <div className="stack">
          <input
            ref={photoInput}
            type="file"
            accept="image/*"
            className="visually-hidden"
            tabIndex={-1}
            aria-label="Nutrition label photo"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ''; // so the same photo can be chosen again
              if (file) void scan(file);
            }}
          />
          <button type="button" onClick={() => photoInput.current?.click()} disabled={scanProgress !== null || busy}>
            {scanProgress === null
              ? 'Scan Nutrition Label'
              : scanProgress.stage === 'loading'
                ? scanProgress.download ? downloadLabel(scanProgress.download) : 'Loading the reader…'
                : `Reading label… ${Math.round(scanProgress.fraction * 100)}%${scanProgress.attempt > 1 ? ` (try ${scanProgress.attempt} of ${scanProgress.attempts})` : ''}`}
          </button>
          <BarcodeLookup foods={foods} disabled={scanProgress !== null || busy} onUse={applyLookup} onOpenExisting={onOpenExisting} />
          {scanNote && <p className="muted" role="status">{scanNote}</p>}
          {scanText !== null && (
            <details className="advanced">
              <summary>Show what the scanner read</summary>
              {scanText.lines.length === 0 ? <p className="muted">No text was recognised in the photo.</p> : <pre className="scan-text" aria-label="Text the scanner read">{scanText.lines.join('\n')}</pre>}
              <p className="muted">How it was read: {scanText.how}.</p>
            </details>
          )}
        </div>
      )}

      {barcode !== null && (
        <p className="muted">
          From Open Food Facts · barcode {barcode}{' '}
          <button type="button" className="link" onClick={() => setBarcode(null)}>Remove</button>
        </p>
      )}

      <fieldset className="stack">
        <legend>Per 100g</legend>
        {field('Carbohydrates', carbs, setCarbs)}
        {field('Sugars', sugars, setSugars, 'pinned')}
        {field('Fat', fat, setFat)}
        {field('Saturated Fat', saturatedFat, setSaturatedFat, 'pinned')}
        {field('Protein', protein, setProtein)}
        {field('Fiber', fiber, setFiber)}
      </fieldset>

      <fieldset className="stack">
        <legend>Additional Nutrients</legend>
        {extra.map((row, i) => (
          <div key={row.key} className="nutrient-row">
            <label>
              Nutrient {i + 1} name
              <input autoComplete="off" value={row.name} onChange={(e) => updateExtra(row.key, { name: e.target.value })} />
            </label>
            <label>
              Nutrient {i + 1} value
              <input inputMode="decimal" autoComplete="off" value={row.value} onChange={(e) => updateExtra(row.key, { value: e.target.value })} />
            </label>
            <label>
              Nutrient {i + 1} unit
              <select value={row.unit} onChange={(e) => updateExtra(row.key, { unit: e.target.value })}>
                {(NUTRIENT_UNIT_OPTIONS.includes(row.unit) ? NUTRIENT_UNIT_OPTIONS : [...NUTRIENT_UNIT_OPTIONS, row.unit]).map((unit) => (
                  <option key={unit} value={unit}>
                    {unit}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="icon-button quiet" aria-label={`Remove nutrient ${i + 1}`} onClick={() => setExtra((rows) => rows.filter((r) => r.key !== row.key))}>
              ×
            </button>
          </div>
        ))}
        <button type="button" onClick={() => setExtra((rows) => [...rows, { key: nextKey++, name: '', value: '', unit: 'g' }])}>
          Add Nutrient
        </button>
      </fieldset>

      <fieldset className="stack">
        <legend>Notes and typical weights</legend>
        <label>
          Note
          <input autoComplete="off" placeholder="e.g. tin of beans, drained" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {portions.map((row, i) => (
          <div key={row.key} className="nutrient-row">
            <label>
              Typical weight {i + 1} name
              <input autoComplete="off" placeholder="1 sausage" value={row.label} onChange={(e) => setPortions((rows) => rows.map((r) => (r.key === row.key ? { ...r, label: e.target.value } : r)))} />
            </label>
            <label>
              Typical weight {i + 1} grams
              <span className="with-suffix">
                <input inputMode="decimal" autoComplete="off" value={row.grams} onChange={(e) => setPortions((rows) => rows.map((r) => (r.key === row.key ? { ...r, grams: e.target.value } : r)))} />
                <span className="suffix" aria-hidden="true">g</span>
              </span>
            </label>
            <button type="button" className="icon-button quiet" aria-label={`Remove typical weight ${i + 1}`} onClick={() => setPortions((rows) => rows.filter((r) => r.key !== row.key))}>
              ×
            </button>
          </div>
        ))}
        <button type="button" onClick={() => setPortions((rows) => [...rows, { key: nextKey++, label: '', grams: '' }])}>
          Add Typical Weight
        </button>
      </fieldset>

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
