import { useState } from 'react';
import type { FoodTrackerExportDto } from '../../domain/index.ts';
import { api } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { Dialog } from './Dialog.tsx';
import { ErrorBanner } from './ErrorBanner.tsx';

/** What the person has to type to enable the button. Deliberately not something one types by habit. */
export const REPLACE_PHRASE = 'REPLACE ALL';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface ReplaceAllDialogProps {
  open: boolean;
  fileName: string;
  file: FoodTrackerExportDto | null;
  busy: boolean;
  /** Downloads a full export of the current data; resolves true when it worked. */
  onBackup(): Promise<boolean>;
  onReplace(): void;
  onCancel(): void;
}

/**
 * The replace-all import: it DELETES everything the account has and puts the file's data in its
 * place (the earlier native apps always imported this way; here it is only under "Advanced"). It is made hard to do
 * by accident: it says exactly what will be deleted (with this account's real numbers), points to the
 * safe alternative, offers a backup download, starts with Cancel focused, and the button stays
 * disabled until the person types REPLACE ALL.
 */
export function ReplaceAllDialog(props: ReplaceAllDialogProps) {
  return (
    <Dialog open={props.open} title="Delete everything and replace it?" onClose={props.onCancel}>
      {props.file && <Body {...props} file={props.file} />}
    </Dialog>
  );
}

function Body({ fileName, file, busy, onBackup, onReplace, onCancel }: ReplaceAllDialogProps & { file: FoodTrackerExportDto }) {
  const current = useLoad(api.dataSummary);
  const [typed, setTyped] = useState('');
  const [backedUp, setBackedUp] = useState(false);
  const [backupError, setBackupError] = useState(false);

  const mine = current.data;
  const diaryLost = mine !== null && mine.entries > 0 && file.mealEntries.length === 0;
  const ready = typed.trim() === REPLACE_PHRASE;

  return (
    <div className="stack danger-zone">
      <p role="alert" className="banner banner-error">
        <strong>This permanently deletes all of your current data. It cannot be undone.</strong>
      </p>
      <p>
        Your diary, foods, recipes and categories will <strong>all</strong> be deleted and replaced with the contents of <strong>{fileName}</strong>.
      </p>
      <dl className="facts" aria-label="What happens to your data">
        <div className="fact-row">
          <dt>Deleted now</dt>
          <dd data-testid="replace-deleted">
            {mine ? `${plural(mine.entries, 'diary entry', 'diary entries')}, ${plural(mine.foods, 'food', 'foods')}, ${plural(mine.recipes, 'recipe', 'recipes')}, ${plural(mine.categories, 'category', 'categories')}` : '…'}
          </dd>
        </div>
        <div className="fact-row">
          <dt>Put in their place</dt>
          <dd data-testid="replace-added">
            {plural(file.mealEntries.length, 'diary entry', 'diary entries')}, {plural(file.foodItems.length, 'food', 'foods')}, {plural(file.recipes.length, 'recipe', 'recipes')}, {plural(file.mealCategories.length, 'category', 'categories')}
          </dd>
        </div>
      </dl>
      {diaryLost && (
        <p role="alert" className="banner banner-error">
          This file has no diary entries, so your {plural(mine.entries, 'diary entry', 'diary entries')} will be deleted and your diary will be empty.
        </p>
      )}
      <p>
        <strong>Only want to add what is in the file?</strong> Cancel and use <strong>Import Data</strong> instead. It never deletes anything.
      </p>

      <div className="stack">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBackupError(false);
            void onBackup().then((ok) => (ok ? setBackedUp(true) : setBackupError(true)));
          }}
        >
          Download a backup of my current data first
        </button>
        {backedUp && <p role="status" className="banner banner-ok">Backup downloaded.</p>}
        <ErrorBanner message={backupError ? 'The backup could not be downloaded.' : null} />
      </div>

      <label>
        To go ahead, type {REPLACE_PHRASE}
        <input autoComplete="off" autoCapitalize="characters" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>

      <div className="button-row">
        <button type="button" data-autofocus onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="danger" disabled={!ready || busy || current.data === null} onClick={onReplace}>
          Delete everything and replace
        </button>
      </div>
    </div>
  );
}
