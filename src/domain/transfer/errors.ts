// Port of `DataTransferError` (android/.../data/transfer/DataTransferService.kt). A specific,
// user-presentable reason, never a crash: the input is an untrusted file, and a malformed one is
// an expected, recoverable outcome (docs/adr/0007, "Errors are caught and surface as a message").

export type DataTransferErrorKind = 'invalid-format' | 'unsupported-schema-version' | 'invalid-reference';

export class DataTransferError extends Error {
  readonly kind: DataTransferErrorKind;
  /** Set for 'unsupported-schema-version': the version found in the file. */
  readonly version: number | undefined;

  constructor(kind: DataTransferErrorKind, message: string, version?: number) {
    super(message);
    this.name = 'DataTransferError';
    this.kind = kind;
    this.version = version;
  }
}

export function unsupportedSchemaVersion(version: number): DataTransferError {
  return new DataTransferError(
    'unsupported-schema-version',
    `This file uses a newer format (version ${version}) than this app version supports.`,
    version,
  );
}

export function invalidReference(detail: string): DataTransferError {
  return new DataTransferError('invalid-reference', `This file is corrupted or invalid: ${detail}`);
}

export function invalidFormat(detail: string): DataTransferError {
  return new DataTransferError('invalid-format', `This file is not a valid FoodTracker export: ${detail}`);
}
