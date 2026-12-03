import { createContext, useContext, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { NavLink, Navigate, Outlet, useLocation } from 'react-router';
import { useAuth } from './auth.tsx';
import { Icon, type IconName } from './components/Icon.tsx';

/** Laptop layout from this width up (also in styles.css). Below it: the phone layout. */
const WIDE_QUERY = '(min-width: 900px)';

export function useIsWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(WIDE_QUERY);
    const update = () => setWide(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);
  return wide;
}

const PHONE_TABS = [
  { to: '/diary', label: 'Diary', icon: 'diary' },
  { to: '/nutrition', label: 'Nutrition', icon: 'nutrition' },
  { to: '/foods', label: 'Food Database', icon: 'foods' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
] as const satisfies readonly { to: string; label: string; icon: IconName }[];

// Recipes is promoted to its own entry on the laptop; on a phone it is reached from Settings.
const SIDEBAR = [
  { to: '/diary', label: 'Diary', icon: 'diary' },
  { to: '/nutrition', label: 'Nutrition', icon: 'nutrition' },
  { to: '/foods', label: 'Food Database', icon: 'foods' },
  { to: '/recipes', label: 'Recipes', icon: 'recipes' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
] as const satisfies readonly { to: string; label: string; icon: IconName }[];

type DayState = [Date, Dispatch<SetStateAction<Date>>];
const DayContext = createContext<{ diary: DayState; nutrition: DayState } | null>(null);

/**
 * The day each of the two day-based tabs is showing. Held here, above the pages, so leaving the Diary
 * for Settings and coming back does not snap it back to today (the native tabs keep theirs too).
 * Not stored anywhere: a reload starts on today.
 */
export function useDay(tab: 'diary' | 'nutrition'): DayState {
  const days = useContext(DayContext);
  if (!days) throw new Error('useDay must be used inside <Shell>');
  return days[tab];
}

/** Only one of the two navigations exists at a time (not both with one hidden). */
export function Shell() {
  const wide = useIsWide();
  const items = wide ? SIDEBAR : PHONE_TABS;
  const diary = useState(() => new Date());
  const nutrition = useState(() => new Date());
  return (
    <DayContext.Provider value={{ diary, nutrition }}>
    <div className={wide ? 'shell shell-wide' : 'shell shell-phone'}>
      <nav aria-label="Main" className={wide ? 'sidebar' : 'tabbar'}>
        {wide && <div className="brand">FoodTracker</div>}
        {items.map((item) => (
          <NavLink key={item.to} to={item.to} className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
            <Icon name={item.icon} />
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>
      <main className="content">
        <Outlet />
      </main>
    </div>
    </DayContext.Provider>
  );
}

/** Everything inside needs a session; otherwise go to the login page and come back afterwards. */
export function RequireAuth() {
  const { state, retry } = useAuth();
  const location = useLocation();
  if (state.status === 'loading') return <p className="centered" role="status">Loading…</p>;
  if (state.status === 'unreachable') {
    return (
      <div className="centered stack">
        <div role="alert" className="banner banner-error">{state.message}</div>
        <button type="button" onClick={retry}>Try again</button>
      </div>
    );
  }
  if (state.status === 'signedOut') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <Outlet />;
}
