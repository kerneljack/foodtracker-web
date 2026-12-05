import { addDays, formatDay, isSameDay } from '../dates.ts';

interface DateNavigationBarProps {
  /** The day being viewed (any time on it; only the calendar day matters). */
  date: Date;
  onChange(date: Date): void;
}

/** Previous / next / today for the Diary and Nutrition tabs, in the browser's own time zone. */
export function DateNavigationBar({ date, onChange }: DateNavigationBarProps) {
  const isToday = isSameDay(date, new Date());
  return (
    <div className="date-bar" role="group" aria-label="Choose day">
      <button type="button" onClick={() => onChange(addDays(date, -1))} aria-label="Previous day">
        ‹
      </button>
      <span className="date-bar-label" aria-live="polite">
        {formatDay(date)}
      </span>
      <button type="button" onClick={() => onChange(addDays(date, 1))} aria-label="Next day">
        ›
      </button>
      <button type="button" onClick={() => onChange(new Date())} disabled={isToday}>
        Today
      </button>
    </div>
  );
}
