interface ErrorBannerProps {
  /** Nothing is rendered for null. */
  message: string | null;
  onDismiss?: () => void;
}

/**
 * A failed save or load, shown ABOVE the form that caused it. The banner never replaces or resets
 * the form: the form keeps its own state, so the person can fix the problem and press the button
 * again without retyping (docs/adr/0009: forms keep their contents when a save fails).
 */
export function ErrorBanner({ message, onDismiss }: ErrorBannerProps) {
  if (message === null) return null;
  return (
    <div role="alert" className="banner banner-error">
      <span>{message}</span>
      {onDismiss && (
        <button type="button" className="icon-button quiet" aria-label="Dismiss" onClick={onDismiss}>
          ×
        </button>
      )}
    </div>
  );
}
