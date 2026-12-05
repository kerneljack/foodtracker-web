import { useState, type FormEvent } from 'react';
import type { MealCategory } from '../../domain/index.ts';
import { api, ApiError } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { Dialog } from './Dialog.tsx';
import { ErrorBanner } from './ErrorBanner.tsx';

/**
 * Meal categories: list in Diary order, add, rename and delete the custom ones, and move any of them
 * up or down. The four built-in categories cannot be renamed or deleted ("Other" is where a deleted
 * category's entries go), but they can be reordered.
 */
export function CategoriesSection() {
  const categories = useLoad(api.listCategories);
  const [editing, setEditing] = useState<MealCategory | 'new' | null>(null);
  const [deleting, setDeleting] = useState<MealCategory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const list = categories.data ?? [];

  async function remove(category: MealCategory) {
    setBusy(true);
    setError(null);
    try {
      await api.deleteCategory(category.id);
      setDeleting(null);
    } catch (e) {
      setDeleting(null);
      setError(e instanceof ApiError ? e.message : 'Could not delete the category.');
    } finally {
      setBusy(false);
      categories.reload();
    }
  }

  // Moving swaps two neighbours, then every category whose stored position no longer matches its
  // place in the list is updated (positions may have gaps after an import).
  async function move(index: number, by: -1 | 1) {
    const order = [...list];
    const other = index + by;
    if (other < 0 || other >= order.length) return;
    [order[index], order[other]] = [order[other]!, order[index]!];
    setBusy(true);
    setError(null);
    try {
      for (const [position, category] of order.entries()) {
        if (category.sortOrder !== position) await api.updateCategory(category.id, { sortOrder: position });
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reorder the categories.');
    } finally {
      setBusy(false);
      categories.reload();
    }
  }

  return (
    <div className="card stack">
      <div className="page-header">
        <h2>Meal Categories</h2>
        <button type="button" onClick={() => setEditing('new')}>
          Add Category
        </button>
      </div>
      <ErrorBanner message={error ?? categories.error} onDismiss={error ? () => setError(null) : undefined} />
      {categories.loading && categories.data === null && <p className="muted" role="status">Loading…</p>}
      <ul className="list">
        {list.map((category, index) => (
          <li key={category.id} className="list-row category-row">
            <span className="row-title category-name">
              {category.name}
              {!category.isCustom && <span className="muted"> · built in</span>}
            </span>
            <button type="button" className="icon-button quiet" aria-label={`Move ${category.name} up`} disabled={busy || index === 0} onClick={() => void move(index, -1)}>
              ↑
            </button>
            <button type="button" className="icon-button quiet" aria-label={`Move ${category.name} down`} disabled={busy || index === list.length - 1} onClick={() => void move(index, 1)}>
              ↓
            </button>
            {category.isCustom && (
              <>
                <button type="button" aria-label={`Rename ${category.name}`} onClick={() => setEditing(category)}>
                  Rename
                </button>
                <button type="button" className="row-action" aria-label={`Delete ${category.name}`} onClick={() => setDeleting(category)}>
                  Delete
                </button>
              </>
            )}
          </li>
        ))}
      </ul>

      <Dialog open={editing !== null} title={editing === 'new' ? 'Add Category' : 'Rename Category'} onClose={() => setEditing(null)}>
        <CategoryForm
          category={editing === 'new' || editing === null ? null : editing}
          onSaved={() => {
            setEditing(null);
            categories.reload();
          }}
          onCancel={() => setEditing(null)}
        />
      </Dialog>

      <ConfirmDialog open={deleting !== null} title="Delete Category?" confirmLabel="Delete" busy={busy} onCancel={() => setDeleting(null)} onConfirm={() => deleting && void remove(deleting)}>
        <p>
          Entries in <strong>{deleting?.name}</strong> will be moved to another category.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function CategoryForm({ category, onSaved, onCancel }: { category: MealCategory | null; onSaved(): void; onCancel(): void }) {
  const [name, setName] = useState(category?.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (trimmed === '') return setError('Name is required.');
    setBusy(true);
    setError(null);
    try {
      if (category) await api.updateCategory(category.id, { name: trimmed });
      else await api.createCategory(trimmed);
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the category. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <ErrorBanner message={error} />
      <label>
        Name
        <input autoComplete="off" data-autofocus value={name} onChange={(e) => setName(e.target.value)} />
      </label>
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
