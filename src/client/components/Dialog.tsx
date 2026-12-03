import { useEffect, useRef, type ReactNode } from 'react';

interface DialogProps {
  open: boolean;
  title: string;
  onClose(): void;
  children: ReactNode;
}

/**
 * A modal sheet (docs/adr/0009): it slides up from the bottom on a phone and is a centred dialog on
 * a laptop (that is only CSS, see styles.css). Built on the browser's own <dialog>, which gives the
 * focus trap, Escape to close and the inert page behind for free. Its content is only mounted while
 * open, so a form inside starts fresh each time it is opened.
 */
export function Dialog({ open, title, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // React's `autoFocus` cannot work here: the content is created while the dialog is still closed.
      // Without this the browser focuses the first control it finds, the close button. A form marks the
      // field that should have the focus with `data-autofocus`.
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby="sheet-title"
      onCancel={(event) => {
        event.preventDefault(); // let React state decide, so open and the element never disagree
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose(); // a click on the backdrop
      }}
    >
      {open && (
        <div className="sheet-body">
          <div className="sheet-header">
            <h2 id="sheet-title">{title}</h2>
            <button type="button" className="icon-button quiet" aria-label="Close" onClick={onClose}>
              ×
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
