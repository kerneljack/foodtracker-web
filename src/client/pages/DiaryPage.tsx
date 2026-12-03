import { useImperativeHandle, useRef, useState, type FormEvent, type Ref } from 'react';
import { MacroFormatter, calories, entryNutrients, group, plainNumber, total, type CategorySection, type MealCategory, type MealEntry } from '../../domain/index.ts';
import { api, ApiError } from '../api.ts';
import { DateNavigationBar } from '../components/DateNavigationBar.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { EntryEditor } from '../components/EntryEditor.tsx';
import { ErrorBanner } from '../components/ErrorBanner.tsx';
import { Icon } from '../components/Icon.tsx';
import { MacroSummary } from '../components/MacroSummary.tsx';
import { Menu } from '../components/Menu.tsx';
import { addDays, dayRange, isSameDay, startOfDay } from '../dates.ts';
import { useLoad } from '../hooks.ts';
import { useDay } from '../layout.tsx';

/** What the page header can ask of the day being shown. */
interface DayViewHandle {
  /** Opens the Add Entry sheet (does nothing until the day has loaded). */
  add(): void;
}

export function DiaryPage() {
  const [date, setDate] = useDay('diary');
  const [finding, setFinding] = useState(false);
  const day = useRef<DayViewHandle>(null);

  return (
    <section className="stack">
      <div className="page-header">
        <h1>Diary</h1>
        <div className="header-actions">
          <button type="button" className="icon-button quiet" aria-label="Find in Diary" title="Find in Diary" onClick={() => setFinding(true)}>
            <Icon name="search" />
          </button>
          <button type="button" className="icon-button add" aria-label="Add Entry" title="Add Entry" onClick={() => day.current?.add()}>
            <Icon name="plus" />
          </button>
        </div>
      </div>
      <DateNavigationBar date={date} onChange={setDate} />
      {/* A new DayView per day, so nothing of the previous day (entries, collapsed headers) lingers. */}
      <DayView key={startOfDay(date).getTime()} date={date} ref={day} />

      <Dialog open={finding} title="Find in Diary" onClose={() => setFinding(false)}>
        <FindInDiary
          onFound={(ms) => {
            setDate(startOfDay(new Date(ms)));
            setFinding(false);
          }}
        />
      </Dialog>
    </section>
  );
}

type Editing = { entry: MealEntry | null; categoryId: string } | null;

function DayView({ date, ref }: { date: Date; ref: Ref<DayViewHandle> }) {
  const loaded = useLoad(async () => {
    const today = dayRange(date);
    const yesterday = dayRange(addDays(date, -1));
    const [categories, entries, previous] = await Promise.all([api.listCategories(), api.listEntries(today.from, today.to), api.listEntries(yesterday.from, yesterday.to)]);
    return { categories, entries, previous };
  });
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const isToday = isSameDay(date, new Date());
  useImperativeHandle(ref, () => ({
    add: () => {
      const first = loaded.data?.categories[0];
      if (first) setEditing({ entry: null, categoryId: first.id });
    },
  }));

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
  const { categories, entries, previous } = loaded.data;
  const sections = group(entries, categories);
  const dayTotal = total(entries);
  const withYesterday = new Set(previous.map((e) => e.category.id));

  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  async function run(action: () => Promise<string | null>) {
    setError(null);
    setNotice(null);
    try {
      const message = await action();
      if (message) setNotice(message);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
    }
    loaded.reload();
  }

  // "Copy from yesterday": yesterday's entries of this category onto the day being viewed, same category.
  const copyFromYesterday = (category: MealCategory) =>
    run(async () => {
      const source = dayRange(addDays(date, -1));
      const copied = await api.copyEntries({ sourceFrom: source.from, sourceTo: source.to, sourceCategoryId: category.id, targetCategoryId: category.id, targetDayStart: dayRange(date).from });
      return `Copied ${copied.length} ${copied.length === 1 ? 'entry' : 'entries'} from yesterday into ${category.name}.`;
    });

  // "Copy to today": this day's entries of this category into any category, landing on TODAY whichever day is viewed.
  const copyToToday = (from: MealCategory, to: MealCategory) =>
    run(async () => {
      const source = dayRange(date);
      const copied = await api.copyEntries({ sourceFrom: source.from, sourceTo: source.to, sourceCategoryId: from.id, targetCategoryId: to.id, targetDayStart: dayRange(new Date()).from });
      return `Copied ${copied.length} ${copied.length === 1 ? 'entry' : 'entries'} to ${to.name} today.`;
    });

  // Deleting an entry is immediate: no confirmation (the one delete that has none).
  const remove = (entry: MealEntry) =>
    run(async () => {
      await api.deleteEntry(entry.id);
      return null;
    });

  return (
    <div className="stack">
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      {notice && (
        <p role="status" className="banner banner-ok">
          {notice}
        </p>
      )}
      <ErrorBanner message={loaded.error} />

      <p className="calorie-banner" data-testid="calorie-banner">
        {MacroFormatter.formatCalories(calories(dayTotal))} kcal
      </p>

      {sections.map((section) => (
        <Section
          key={section.category.id}
          section={section}
          isCollapsed={collapsed.has(section.category.id)}
          canCopyFromYesterday={withYesterday.has(section.category.id)}
          copyTargets={sections.map((s) => s.category).filter((c) => !(isToday && c.id === section.category.id))}
          onToggle={() => toggle(section.category.id)}
          onAdd={() => setEditing({ entry: null, categoryId: section.category.id })}
          onEdit={(entry) => setEditing({ entry, categoryId: entry.category.id })}
          onDelete={remove}
          onCopyFromYesterday={() => void copyFromYesterday(section.category)}
          onCopyToToday={(target) => void copyToToday(section.category, target)}
        />
      ))}

      <div className="daily-total" data-testid="daily-total">
        <strong>Daily Total</strong>
        <MacroSummary values={dayTotal} />
      </div>

      <Dialog open={editing !== null} title={editing?.entry ? 'Edit Entry' : 'Add Entry'} onClose={() => setEditing(null)}>
        {editing && (
          <EntryEditor
            entry={editing.entry}
            categories={categories}
            defaultCategoryId={editing.categoryId}
            day={date}
            onSaved={() => {
              setEditing(null);
              setNotice(null);
              loaded.reload();
            }}
            onCancel={() => setEditing(null)}
          />
        )}
      </Dialog>
    </div>
  );
}

interface SectionProps {
  section: CategorySection;
  isCollapsed: boolean;
  canCopyFromYesterday: boolean;
  copyTargets: MealCategory[];
  onToggle(): void;
  onAdd(): void;
  onEdit(entry: MealEntry): void;
  onDelete(entry: MealEntry): void;
  onCopyFromYesterday(): void;
  onCopyToToday(target: MealCategory): void;
}

function Section({ section, isCollapsed, canCopyFromYesterday, copyTargets, onToggle, onAdd, onEdit, onDelete, onCopyFromYesterday, onCopyToToday }: SectionProps) {
  const name = section.category.name;
  return (
    <section className="diary-section" aria-label={name}>
      <header className="category-header">
        <button type="button" className="chevron icon-button quiet" aria-expanded={!isCollapsed} aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${name}`} onClick={onToggle}>
          <span aria-hidden="true" className={isCollapsed ? 'chevron-icon' : 'chevron-icon open'}>
            <Icon name="chevron" />
          </span>
        </button>
        <div className="category-title">
          <h2>{name}</h2>
          <span className="muted">
            <MacroSummary values={total(section.entries)} />
          </span>
        </div>
        <div className="category-actions">
          {canCopyFromYesterday && (
            <button type="button" className="icon-button quiet" aria-label={`Copy ${name} from yesterday`} title="Copy from yesterday" onClick={onCopyFromYesterday}>
              <Icon name="undo" />
            </button>
          )}
          {section.entries.length > 0 && (
            <Menu label="Copy to today" icon={<Icon name="copy" />} ariaLabel={`Copy ${name} to today`} heading="Copy to Today" items={copyTargets.map((c) => ({ label: c.name, onSelect: () => onCopyToToday(c) }))} />
          )}
          <button type="button" className="icon-button add" aria-label={`Add to ${name}`} title={`Add to ${name}`} onClick={onAdd}>
            <Icon name="plus" />
          </button>
        </div>
      </header>
      {!isCollapsed && (
        <ul className="list">
          {section.entries.map((entry) => (
            <EntryRow key={entry.id} entry={entry} onEdit={() => onEdit(entry)} onDelete={() => onDelete(entry)} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** "1.5 servings · 420 g" for a recipe logged in servings, "2.5 cups" for an entry imported with a cup amount (kept on the wire), otherwise the grams. */
function portionLabel(entry: MealEntry): string {
  if (entry.enteredServings !== null) {
    return `${plainNumber(entry.enteredServings)} ${entry.enteredServings === 1 ? 'serving' : 'servings'} · ${MacroFormatter.format(entry.portionGrams)} g`;
  }
  return entry.enteredAmount > 0 ? `${MacroFormatter.format(entry.enteredAmount)} ${entry.enteredUnit}` : `${MacroFormatter.format(entry.portionGrams)} g`;
}

const SWIPE_DELETE_PX = 90;

function EntryRow({ entry, onEdit, onDelete }: { entry: MealEntry; onEdit(): void; onDelete(): void }) {
  const name = entry.food?.name ?? entry.recipe?.name ?? 'Unknown';
  const row = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const [swiping, setSwiping] = useState(false);

  // Swipe left on a touch screen to delete (a mouse or keyboard uses the Delete button). The row follows
  // the finger; far enough and it is deleted at once, otherwise it springs back.
  const move = (x: number) => {
    if (row.current) row.current.style.transform = x === 0 ? '' : `translateX(${x}px)`;
  };

  return (
    <li className={swiping ? 'entry swiping' : 'entry'}>
      <div className="entry-swipe-bg" aria-hidden="true">Delete</div>
      <div
        ref={row}
        className="entry-row"
        onPointerDown={(e) => {
          if (e.pointerType === 'touch') start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s || s.id !== e.pointerId) return;
          const dx = e.clientX - s.x;
          if (dx < -8 && Math.abs(dx) > Math.abs(e.clientY - s.y)) {
            setSwiping(true);
            move(Math.min(0, dx));
          }
        }}
        onPointerUp={(e) => {
          const s = start.current;
          start.current = null;
          setSwiping(false);
          if (s && e.clientX - s.x < -SWIPE_DELETE_PX) onDelete();
          else move(0);
        }}
        onPointerCancel={() => {
          start.current = null;
          setSwiping(false);
          move(0);
        }}
      >
        <button type="button" className="row-main" onClick={onEdit}>
          <span className="row-title">{name}</span>
          <span className="muted">
            {portionLabel(entry)} · <MacroSummary values={entryNutrients(entry)} />
          </span>
        </button>
        <button type="button" className="row-action entry-delete" aria-label={`Delete ${name}`} onClick={onDelete}>
          Delete
        </button>
      </div>
    </li>
  );
}

function FindInDiary({ onFound }: { onFound(ms: number): void }) {
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Explicit submit, not as-you-type: a match moves the whole Diary to another day.
  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed === '' || busy) return;
    setBusy(true);
    setError(null);
    try {
      const date = await api.findInDiary(trimmed);
      if (date === null) setError(`No entries found for "${trimmed}".`);
      else onFound(date);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not search. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <p className="muted">Jumps to the most recent day this food or recipe was logged.</p>
      <ErrorBanner message={error} />
      <div className="inline-form">
        <input aria-label="Food or recipe name" placeholder="Food or recipe name" data-autofocus autoComplete="off" value={query} onChange={(e) => { setQuery(e.target.value); setError(null); }} />
        <button type="submit" className="primary" disabled={query.trim() === '' || busy}>
          Go
        </button>
      </div>
    </form>
  );
}
