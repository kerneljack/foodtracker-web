import { useRef, useState, type ChangeEvent } from 'react';
import { DataTransferError, decodeExport, type ExportScope, type FoodTrackerExportDto } from '../../domain/index.ts';
import { api, ApiError, type MergeCount, type MergeResult } from '../api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { ErrorBanner } from './ErrorBanner.tsx';
import { Menu } from './Menu.tsx';
import { ReplaceAllDialog } from './ReplaceAllDialog.tsx';

const MAX_IMPORT_BYTES = 20 * 1024 * 1024; // the server's limit for an import request

interface Pending {
  fileName: string;
  text: string;
  summary: FoodTrackerExportDto;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const KINDS: [keyof MergeResult, string, string][] = [
  ['entries', 'diary entry', 'diary entries'],
  ['foods', 'food', 'foods'],
  ['recipes', 'recipe', 'recipes'],
  ['categories', 'category', 'categories'],
];

/** "Import complete. Added 2 foods and 3 diary entries. 1 item already here was updated from the file. Nothing was deleted." */
export function describeMerge(result: MergeResult): string {
  const sum = (pick: (c: MergeCount) => number) => KINDS.reduce((n, [key]) => n + pick(result[key]), 0);
  const added = KINDS.filter(([key]) => result[key].added > 0).map(([key, one, many]) => plural(result[key].added, one, many));
  const matched = sum((c) => c.matched);
  const byName = sum((c) => c.matchedByName);
  const parts = ['Import complete.'];
  parts.push(added.length > 0 ? `Added ${added.join(', ')}.` : 'There was nothing new in the file.');
  if (matched > 0) {
    parts.push(`${plural(matched, 'item that was', 'items that were')} already here ${matched === 1 ? 'was' : 'were'} updated from the file${byName > 0 ? ` (${byName} recognised by name, such as a category called Breakfast)` : ''}.`);
  }
  parts.push('Nothing was deleted.');
  return parts.join(' ');
}

/**
 * Export (download a .json, same two scopes as the native apps) and import.
 *  - "Import Data" ADDS the file's data to yours and updates what already exists from the file
 *    (the file wins). It never deletes anything.
 *  - "Replace everything" is the native apps' import: it deletes ALL your data first. It lives under
 *    Advanced and goes through a dialog designed to be hard to confirm by accident.
 * A chosen file is read and checked here first, so an invalid one is refused before the person is
 * asked anything; the server checks it again and is the one that decides.
 */
export function DataSection({ onImported }: { onImported(): void }) {
  const mergePicker = useRef<HTMLInputElement>(null);
  const replacePicker = useRef<HTMLInputElement>(null);
  const [merging, setMerging] = useState<Pending | null>(null);
  const [replacing, setReplacing] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function download(scope: ExportScope): Promise<boolean> {
    try {
      const { text, filename } = await api.exportData(scope);
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return true;
    } catch {
      return false;
    }
  }

  async function exportAs(scope: ExportScope) {
    setError(null);
    setNotice(null);
    setBusy(true);
    if (await download(scope)) setNotice('Export complete.');
    else setError('Export failed.');
    setBusy(false);
  }

  async function read(event: ChangeEvent<HTMLInputElement>): Promise<Pending | null> {
    const file = event.target.files?.[0];
    event.target.value = ''; // so choosing the same file again fires again
    if (!file) return null;
    setError(null);
    setNotice(null);
    if (file.size > MAX_IMPORT_BYTES) {
      setError('This file is too large to import (the limit is 20 MB).');
      return null;
    }
    try {
      const text = await file.text();
      return { fileName: file.name, text, summary: decodeExport(text) };
    } catch (e) {
      setError(e instanceof DataTransferError ? e.message : 'This file could not be read.');
      return null;
    }
  }

  async function runMerge(current: Pending) {
    setBusy(true);
    try {
      const { merged } = await api.importMerge(current.text);
      setMerging(null);
      setNotice(describeMerge(merged));
      onImported();
    } catch (e) {
      setMerging(null);
      setError(e instanceof ApiError ? `${e.message} Nothing was changed.` : 'Import failed. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  }

  async function runReplace(current: Pending) {
    setBusy(true);
    try {
      const { imported } = await api.importData(current.text);
      setReplacing(null);
      setNotice(`Everything was replaced: you now have ${plural(imported.entries, 'diary entry', 'diary entries')}, ${plural(imported.foods, 'food', 'foods')}, ${plural(imported.recipes, 'recipe', 'recipes')} and ${plural(imported.categories, 'category', 'categories')}, all from the file.`);
      onImported();
    } catch (e) {
      // The server replaces everything or nothing.
      setReplacing(null);
      setError(e instanceof ApiError ? `${e.message} Nothing was changed.` : 'Import failed. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  }

  const s = merging?.summary;
  return (
    <div className="card stack">
      <h2>Data</h2>
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      {notice && (
        <p role="status" className="banner banner-ok">
          {notice}
        </p>
      )}
      <div className="button-row start">
        <Menu
          label="Export Data"
          heading="Export"
          items={[
            { label: 'Everything', onSelect: () => void exportAs('full') },
            { label: 'Food Database & Recipes Only', onSelect: () => void exportAs('foodDatabaseAndRecipes') },
          ]}
        />
        <button type="button" className="primary" onClick={() => mergePicker.current?.click()} disabled={busy}>
          Import Data
        </button>
        <input ref={mergePicker} type="file" accept=".json,application/json" className="visually-hidden" aria-label="Choose an export file to add" tabIndex={-1} onChange={(e) => void read(e).then((p) => p && setMerging(p))} />
      </div>
      <p className="muted">Import adds what is in the file to your data and never deletes anything. The export file also works with the iPhone and Android apps.</p>

      <details className="advanced">
        <summary>Advanced: replace everything</summary>
        <div className="stack">
          <p>
            This is the import the iPhone and Android apps have: it <strong>deletes all of your current data</strong>, diary included, and puts the file&apos;s data in its place. You almost never need it; use <strong>Import Data</strong> above.
          </p>
          <div className="button-row start">
            <button type="button" className="danger" onClick={() => replacePicker.current?.click()} disabled={busy}>
              Replace all data from a file…
            </button>
            <input ref={replacePicker} type="file" accept=".json,application/json" className="visually-hidden" aria-label="Choose an export file to replace everything with" tabIndex={-1} onChange={(e) => void read(e).then((p) => p && setReplacing(p))} />
          </div>
        </div>
      </details>

      <ConfirmDialog open={merging !== null} title="Add data from this file?" confirmLabel="Add to my data" busy={busy} onCancel={() => setMerging(null)} onConfirm={() => merging && void runMerge(merging)}>
        <p>
          This adds the contents of <strong>{merging?.fileName}</strong> to your data. <strong>Nothing is deleted.</strong>
        </p>
        <p>
          If something in the file is already here, either the same item or one with the same name (such as a category called Breakfast), it is <strong>updated to match the file</strong>; otherwise it is added. There is no undo for those updates.
        </p>
        {s && (
          <p className="muted">
            The file has {plural(s.mealCategories.length, 'category', 'categories')}, {plural(s.foodItems.length, 'food', 'foods')}, {plural(s.recipes.length, 'recipe', 'recipes')} and {plural(s.mealEntries.length, 'diary entry', 'diary entries')}.
          </p>
        )}
      </ConfirmDialog>

      <ReplaceAllDialog
        open={replacing !== null}
        fileName={replacing?.fileName ?? ''}
        file={replacing?.summary ?? null}
        busy={busy}
        onBackup={() => download('full')}
        onReplace={() => replacing && void runReplace(replacing)}
        onCancel={() => setReplacing(null)}
      />
    </div>
  );
}
