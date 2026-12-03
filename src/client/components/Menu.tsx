import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

interface MenuProps {
  /** The button's visible text (also its name, unless `ariaLabel` is given). */
  label: string;
  /** Shown on the button instead of the text; `ariaLabel` should then name it. */
  icon?: ReactNode;
  /** Names the button for assistive technology when several menus look alike. */
  ariaLabel?: string;
  /** A non-interactive heading inside the menu, saying what choosing an item will do. */
  heading: string;
  items: { label: string; onSelect(): void }[];
}

/**
 * A small pop-up menu: the button opens a list of choices under a heading; choosing one, pressing
 * Escape, or clicking elsewhere closes it. (No library: this is the only menu the app has.)
 */
export function Menu({ label, icon, ariaLabel, heading, items }: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const headingId = useId();

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div className="menu" ref={root}>
      <button type="button" className={icon ? 'icon-button quiet' : undefined} aria-haspopup="menu" aria-expanded={open} {...(ariaLabel ? { 'aria-label': ariaLabel } : {})} {...(icon ? { title: ariaLabel ?? label } : {})} onClick={() => setOpen((o) => !o)}>
        {icon ?? label}
      </button>
      {open && (
        <div className="menu-list" role="menu" aria-labelledby={headingId}>
          <div id={headingId} className="menu-heading">
            {heading}
          </div>
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
