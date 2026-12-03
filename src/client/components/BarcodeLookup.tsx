import { useEffect, useRef, useState } from 'react';
import { barcodeProblem, checkProduct, normalizeBarcode, perHundredGrams, plainNumber, type FoodItem, type LookupProduct } from '../../domain/index.ts';
import { fetchProduct, LookupError } from '../offLookup.ts';
import { downloadLabel } from '../download.ts';
import { OcrError, readBarcode, type ScanProgress } from '../ocr.ts';
import { parseOptionalDecimal } from '../numbers.ts';

type Phase =
  | { kind: 'idle' }
  | { kind: 'reading'; progress: ScanProgress }
  | { kind: 'fetching'; barcode: string }
  | { kind: 'card'; product: LookupProduct };

const dash = '–';
const show = (value: number | null, unit = 'g') => (value === null ? dash : `${plainNumber(value)} ${unit}`);

/**
 * "Look up barcode" (adding a new food): a photo of the barcode is read in this browser, then this browser asks Open Food Facts for the
 * product (docs/adr/0010). Nothing is filled in until the person has seen the confirmation card and pressed "Use these values".
 */
export function BarcodeLookup({ foods, disabled, onUse, onOpenExisting }: {
  foods: readonly FoodItem[];
  disabled: boolean;
  onUse(product: LookupProduct): void;
  onOpenExisting(food: FoodItem): void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [existing, setExisting] = useState<FoodItem | null>(null);
  const [seen, setSeen] = useState<string[] | null>(null); // what the reader saw in the last photo, to see why it failed
  const [gramsPer100ml, setGramsPer100ml] = useState('');
  const photoInput = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const working = phase.kind === 'reading' || phase.kind === 'fetching';

  function reset() {
    abort.current?.abort();
    setPhase({ kind: 'idle' });
    setOpen(false);
    setTyped('');
    setMessage(null);
    setExisting(null);
    setSeen(null);
    setGramsPer100ml('');
  }

  async function lookUp(rawDigits: string, controller: AbortController) {
    const barcode = normalizeBarcode(rawDigits);
    const have = foods.find((f) => f.barcode === barcode);
    if (have) {
      setExisting(have);
      setPhase({ kind: 'idle' });
      return;
    }
    setPhase({ kind: 'fetching', barcode });
    try {
      const product = await fetchProduct(barcode, controller.signal);
      if (controller.signal.aborted) return;
      setGramsPer100ml('');
      setPhase({ kind: 'card', product });
    } catch (e) {
      if (controller.signal.aborted) return;
      setMessage(e instanceof LookupError ? e.message : "Couldn't look this barcode up. Try again.");
      setPhase({ kind: 'idle' });
    }
  }

  function begin(): AbortController {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setMessage(null);
    setExisting(null);
    setSeen(null);
    return controller;
  }

  async function readPhoto(file: File) {
    const controller = begin();
    setOpen(true);
    setPhase({ kind: 'reading', progress: { stage: 'loading', attempt: 1, attempts: 1, fraction: 0 } });
    try {
      const result = await readBarcode(file, (progress) => setPhase({ kind: 'reading', progress }), controller.signal);
      if (controller.signal.aborted) return;
      if (result.barcode) await lookUp(result.barcode, controller);
      else {
        setSeen(result.lines);
        setMessage("Couldn't read the barcode number from this photo. Type the digits printed under the stripes instead.");
        setPhase({ kind: 'idle' });
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      setMessage(e instanceof OcrError ? e.message : "Couldn't read this photo. Type the digits printed under the stripes instead.");
      setPhase({ kind: 'idle' });
    }
  }

  const typedProblem = typed.trim() === '' ? null : barcodeProblem(typed);
  const typedReady = typed.trim() !== '' && typedProblem === null;
  const lookUpTyped = () => {
    if (!typedReady || working) return;
    void lookUp(typed, begin());
  };

  const card = phase.kind === 'card' ? phase.product : null;
  const weight = parseOptionalDecimal(gramsPer100ml);
  const grams = card && card.per === '100ml' ? (weight === 'invalid' ? null : weight) : null;
  const converted = card ? perHundredGrams(card, grams) : null;
  const needsWeight = card !== null && card.per === '100ml' && !(grams !== null && grams > 0);
  const checks = converted && !needsWeight ? checkProduct(converted) : null;

  return (
    <div className="stack lookup">
      <input
        ref={photoInput}
        type="file"
        accept="image/*"
        className="visually-hidden"
        tabIndex={-1}
        aria-label="Barcode photo"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void readPhoto(file);
        }}
      />
      <button type="button" onClick={() => (open ? reset() : (setOpen(true), photoInput.current?.click()))} disabled={disabled || working}>
        {phase.kind === 'reading'
          ? phase.progress.stage === 'loading'
            ? phase.progress.download ? downloadLabel(phase.progress.download) : 'Loading the reader…'
            : `Reading barcode… ${Math.round(phase.progress.fraction * 100)}%`
          : phase.kind === 'fetching'
            ? 'Asking Open Food Facts…'
            : open
              ? 'Close barcode lookup'
              : 'Look up barcode'}
      </button>

      {open && phase.kind !== 'card' && (
        <div className="stack">
          {message && <p className="muted" role="status">{message}</p>}
          {seen !== null && (
            <details className="advanced">
              <summary>Show what the reader saw</summary>
              {seen.length === 0 ? <p className="muted">No text was recognised in the photo.</p> : <pre className="scan-text" aria-label="Text the reader saw">{seen.join('\n')}</pre>}
            </details>
          )}
          {existing && (
            <p role="status">
              You already have <strong>{existing.name}</strong> with this barcode.{' '}
              <button type="button" className="link" onClick={() => onOpenExisting(existing)}>Open it</button>
            </p>
          )}
          <label>
            Barcode digits
            <input
              inputMode="numeric"
              autoComplete="off"
              value={typed}
              disabled={working}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  lookUpTyped();
                }
              }}
            />
          </label>
          {typedProblem && <p className="soft-warning" role="status">{typedProblem}</p>}
          <div className="button-row">
            <button type="button" onClick={() => photoInput.current?.click()} disabled={working}>Take another photo</button>
            <button type="button" onClick={lookUpTyped} disabled={!typedReady || working}>Look up these digits</button>
          </div>
        </div>
      )}

      {card && converted && (
        <div className="card lookup-card" role="group" aria-label="Open Food Facts result">
          <h3>{card.name === '' ? 'Unnamed product' : card.name}</h3>
          <p className="muted">
            {card.brand ?? 'No brand'} · barcode {card.barcode}
            {card.countries.length > 0 && ` · sold in ${card.countries.join(', ')}`}
            {card.completeness !== null && ` · entry ${Math.round(card.completeness * 100)}% complete`}
          </p>
          {card.per === '100ml' && (
            <label>
              This entry is per 100 ml. What does 100 ml weigh, in grams?
              <span className="with-suffix">
                <input inputMode="decimal" autoComplete="off" value={gramsPer100ml} onChange={(e) => setGramsPer100ml(e.target.value)} />
                <span className="suffix" aria-hidden="true">g</span>
              </span>
            </label>
          )}
          {!needsWeight && (
            <dl className="lookup-values" aria-label="Values per 100 g">
              <dt>Energy</dt><dd>{show(converted.energyKcal, 'kcal')}</dd>
              <dt>Carbohydrates</dt><dd>{show(converted.carbs)}</dd>
              <dt>Sugars</dt><dd>{show(converted.sugars)}</dd>
              <dt>Fat</dt><dd>{show(converted.fat)}</dd>
              <dt>Saturated Fat</dt><dd>{show(converted.saturates)}</dd>
              <dt>Protein</dt><dd>{show(converted.protein)}</dd>
              <dt>Fiber</dt><dd>{show(converted.fiber)}</dd>
              <dt>Salt</dt><dd>{show(converted.salt)}</dd>
            </dl>
          )}
          {!needsWeight && converted.extras.length > 0 && (
            <p className="muted">Also adds: {converted.extras.map((x) => `${x.name} ${plainNumber(x.value)} ${x.unit}`).join(', ')}.</p>
          )}
          {checks?.blockers.map((text) => <p key={text} className="banner-error lookup-problem" role="alert">{text}</p>)}
          {checks?.warnings.map((text) => <p key={text} className="soft-warning" role="status">Check: {text}</p>)}
          <p className="muted">Data from Open Food Facts (ODbL), entered by volunteers: check it against the packet.</p>
          <div className="button-row">
            <button type="button" onClick={reset}>Cancel</button>
            <button
              type="button"
              className="primary"
              disabled={checks === null || checks.blockers.length > 0}
              onClick={() => {
                onUse(converted);
                reset();
              }}
            >
              Use these values
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
