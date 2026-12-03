import { MacroFormatter, calories, groupedNutrientFacts, saturatedFatTotal, sugarTotal, total, type ScaledNutrientFact } from '../../domain/index.ts';
import { api } from '../api.ts';
import { DateNavigationBar } from '../components/DateNavigationBar.tsx';
import { ErrorBanner } from '../components/ErrorBanner.tsx';
import { dayRange, startOfDay } from '../dates.ts';
import { useLoad } from '../hooks.ts';
import { useDay } from '../layout.tsx';

export function NutritionPage() {
  const [date, setDate] = useDay('nutrition');
  return (
    <section className="stack">
      <h1>Nutrition</h1>
      <DateNavigationBar date={date} onChange={setDate} />
      {/* One view per day: nothing of the previous day is shown while the next one loads. */}
      <NutritionDay key={startOfDay(date).getTime()} date={date} />
    </section>
  );
}

function Row({ label, value, indented = false }: { label: string; value: string; indented?: boolean }) {
  return (
    <div className={indented ? 'fact-row indented' : 'fact-row'}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

const withUnit = (fact: ScaledNutrientFact) => `${MacroFormatter.formatNutrientFact(fact.value, fact.unit)} ${fact.unit}`;

/** A read-only overview of one day: macros and calories, then every micronutrient logged. */
function NutritionDay({ date }: { date: Date }) {
  const loaded = useLoad(() => {
    const { from, to } = dayRange(date);
    return api.listEntries(from, to);
  });

  if (loaded.data === null) {
    return loaded.error ? (
      <div className="stack">
        <ErrorBanner message={loaded.error} />
        <button type="button" onClick={loaded.reload}>Try again</button>
      </div>
    ) : (
      <p className="muted" role="status">Loading…</p>
    );
  }
  const entries = loaded.data;
  if (entries.length === 0) {
    return (
      <div className="empty">
        <h2>No Entries Yet</h2>
        <p className="muted">Log a food in your Diary to see its nutrition breakdown here.</p>
      </div>
    );
  }

  const totals = total(entries);
  const sugar = sugarTotal(entries);
  const saturatedFat = saturatedFatTotal(entries);
  const micronutrients = groupedNutrientFacts(entries);
  return (
    <div className="stack">
      <div className="card">
        <h2>Macros</h2>
        <dl className="facts" aria-label="Macros">
          <Row label="Calories" value={`${MacroFormatter.formatCalories(calories(totals))} kcal`} />
          <Row label="Carbohydrates" value={`${MacroFormatter.format(totals.carbs)} g`} />
          {sugar && <Row label="Sugar" value={withUnit(sugar)} indented />}
          <Row label="Fat" value={`${MacroFormatter.format(totals.fat)} g`} />
          {saturatedFat && <Row label="Saturated Fat" value={withUnit(saturatedFat)} indented />}
          <Row label="Protein" value={`${MacroFormatter.format(totals.protein)} g`} />
          <Row label="Fiber" value={`${MacroFormatter.format(totals.fiber)} g`} />
        </dl>
      </div>
      <div className="card">
        <h2>Micronutrients</h2>
        {micronutrients.length === 0 ? (
          <p className="muted">No micronutrient data logged for foods eaten today.</p>
        ) : (
          <dl className="facts" aria-label="Micronutrients">
            {micronutrients.map((fact) => (
              <Row key={fact.name} label={fact.name} value={withUnit(fact)} />
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}
