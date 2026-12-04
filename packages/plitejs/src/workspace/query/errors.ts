/** Machine-readable error code carried by `WorkspaceQueryError`. */
export type QueryErrorCode =
  | 'aborted'
  | 'already-attached'
  | 'closed'
  | 'driver-error'
  | 'invalid-config'
  | 'invalid-cursor'
  | 'invalid-query'
  | 'rebuilding'
  | 'unsupported-sqlite'
  | 'worker-error';

/** Structured error thrown by workspace query store operations. */
export class WorkspaceQueryError extends Error {
  readonly code: QueryErrorCode;

  constructor(
    code: QueryErrorCode,
    message: string,
    options?: Readonly<{ cause?: unknown }>
  ) {
    super(message, options);
    this.name = 'WorkspaceQueryError';
    this.code = code;
  }
}
