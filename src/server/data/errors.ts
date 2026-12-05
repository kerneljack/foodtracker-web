// Errors the data layer raises on purpose, so the API layer can map them to HTTP responses
// without parsing SQLite messages.
export type DataErrorKind = 'not-found' | 'invalid-reference' | 'conflict' | 'invalid-input';

export class DataError extends Error {
  readonly kind: DataErrorKind;

  constructor(kind: DataErrorKind, message: string) {
    super(message);
    this.name = 'DataError';
    this.kind = kind;
  }
}

/** Follows `cause` (Drizzle wraps driver errors) looking for a SQLite error code. */
function sqliteCode(error: unknown): string | undefined {
  for (let e: unknown = error, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && code.startsWith('SQLITE_')) return code;
  }
  return undefined;
}

/**
 * Runs `fn`; a constraint failure becomes a DataError. A foreign-key failure is the database
 * saying "that id does not exist FOR THIS USER" — the composite keys make another user's ids
 * indistinguishable from nonexistent ones, which is exactly what we want.
 */
export function translateConstraintErrors<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    switch (sqliteCode(error)) {
      case 'SQLITE_CONSTRAINT_FOREIGNKEY':
        throw new DataError('invalid-reference', 'A referenced item does not exist.');
      case 'SQLITE_CONSTRAINT_UNIQUE':
      case 'SQLITE_CONSTRAINT_PRIMARYKEY':
        throw new DataError('conflict', 'An item with that identity already exists.');
      case 'SQLITE_CONSTRAINT_CHECK':
        throw new DataError('invalid-input', 'The data violates a database rule.');
      default:
        throw error;
    }
  }
}
