import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../api.ts';
import { useAuth, useUser } from '../auth.tsx';
import { CategoriesSection } from '../components/CategoriesSection.tsx';
import { DataSection } from '../components/DataSection.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { ErrorBanner } from '../components/ErrorBanner.tsx';
import { useIsWide } from '../layout.tsx';

const MIN_PASSWORD = 12; // the server's rule (app.ts), checked here only to save a round trip

export function SettingsPage() {
  const user = useUser();
  const { logout } = useAuth();
  const wide = useIsWide();
  const [changing, setChanging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [categoriesKey, setCategoriesKey] = useState(0); // an import replaces the categories: reload the list

  async function signOutOthers() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { signedOut } = await api.signOutOthers();
      setNotice(signedOut === 0 ? 'No other devices were signed in.' : `Signed out ${signedOut} other ${signedOut === 1 ? 'device' : 'devices'}.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not sign out other devices.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack">
      <h1>Settings</h1>
      <p>
        Signed in as <strong>{user.username}</strong>
      </p>
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      {notice && (
        <p role="status" className="banner banner-ok">
          {notice}
        </p>
      )}

      {!wide && (
        <Link to="/recipes" className="list-link">
          Recipes ›
        </Link>
      )}

      <div className="card stack">
        <h2>Account</h2>
        <button type="button" onClick={() => { setNotice(null); setChanging(true); }}>
          Change password
        </button>
        <button type="button" onClick={signOutOthers} disabled={busy}>
          Sign out other devices
        </button>
        <p className="muted">Ends every other session of your account, for example on a lost phone. This device stays signed in.</p>
        <button type="button" onClick={() => void logout()}>
          Log out
        </button>
      </div>

      <CategoriesSection key={categoriesKey} />
      <DataSection onImported={() => setCategoriesKey((n) => n + 1)} />

      <Dialog open={changing} title="Change password" onClose={() => setChanging(false)}>
        <ChangePasswordForm
          onDone={() => {
            setChanging(false);
            setNotice('Password changed. Other devices have been signed out.');
          }}
          onCancel={() => setChanging(false)}
        />
      </Dialog>
    </section>
  );
}

function ChangePasswordForm({ onDone, onCancel }: { onDone(): void; onCancel(): void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (next !== again) return setError('The new passwords do not match.');
    if (next.length < MIN_PASSWORD) return setError(`The new password must be at least ${MIN_PASSWORD} characters.`);
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(current, next);
      onDone();
    } catch (e) {
      // Nothing typed is cleared: the person corrects one field and presses the button again.
      setError(e instanceof ApiError ? e.message : 'Could not change the password. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <ErrorBanner message={error} />
      <label>
        Current password
        <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      <label>
        New password
        <input type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} />
      </label>
      <label>
        New password again
        <input type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
      </label>
      <div className="button-row">
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Saving…' : 'Change password'}
        </button>
      </div>
    </form>
  );
}
