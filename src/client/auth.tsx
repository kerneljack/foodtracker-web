import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, setUnauthorizedHandler, type User } from './api.ts';

type AuthState =
  | { status: 'loading' }
  | { status: 'signedOut' }
  | { status: 'unreachable'; message: string }
  | { status: 'signedIn'; user: User };

interface Auth {
  state: AuthState;
  login(username: string, password: string): Promise<void>;
  logout(): Promise<void>;
  /** Asks the server again who is signed in (after "can't reach the server"). */
  retry(): void;
}

const AuthContext = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    api
      .me()
      .then((user) => current && setState(user ? { status: 'signedIn', user } : { status: 'signedOut' }))
      .catch((error: unknown) => current && setState({ status: 'unreachable', message: error instanceof ApiError ? error.message : 'Could not reach the server.' }));
    return () => {
      current = false;
    };
  }, [attempt]);

  // A request that comes back 401 while signed in means the session ended (expired, or signed out
  // from another device): show the login page.
  useEffect(() => {
    setUnauthorizedHandler(() => setState({ status: 'signedOut' }));
    return () => setUnauthorizedHandler(null);
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const user = await api.login(username, password);
    setState({ status: 'signedIn', user });
  }, []);

  const logout = useCallback(async () => {
    // Whatever the server says, this browser is done: the cookie is cleared by the answer, and
    // if the request failed the person can still not use the app without a session.
    await api.logout().catch(() => undefined);
    setState({ status: 'signedOut' });
  }, []);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  const value = useMemo(() => ({ state, login, logout, retry }), [state, login, logout, retry]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth must be used inside <AuthProvider>');
  return auth;
}

/** The signed-in user; only call inside routes that `RequireAuth` guards. */
export function useUser(): User {
  const { state } = useAuth();
  if (state.status !== 'signedIn') throw new Error('useUser called while signed out');
  return state.user;
}
