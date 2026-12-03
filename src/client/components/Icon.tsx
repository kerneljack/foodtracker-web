// A handful of simple line icons, drawn by hand as inline SVG (no icon library, so no new dependency).
// They are decoration: the button or link that holds one always carries its own accessible name.
export type IconName = 'diary' | 'nutrition' | 'foods' | 'recipes' | 'settings' | 'plus' | 'search' | 'undo' | 'copy' | 'chevron';

const PATHS: Record<IconName, string> = {
  diary: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 3v4M16 3v4',
  nutrition: 'M6 20v-8M12 20V5M18 20v-11',
  foods: 'M3 11h18c0 5-4 9-9 9s-9-4-9-9zM9 3c0 1.5-1 2-1 3.5M13 3c0 1.5-1 2-1 3.5',
  recipes: 'M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 8h6M9 12h6M9 16h4',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 7m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M9 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  plus: 'M12 5v14M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM16.5 16.5L21 21',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  copy: 'M11 9h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM5 15V6a2 2 0 0 1 2-2h9',
  chevron: 'M9 6l6 6-6 6',
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
