import type { DocId, WorkspaceErrorCode } from './types';

/**
 * Structured error thrown by workspace operations for addressing,
 * lifecycle, authorization, cycle, or transaction failures.
 */
export class WorkspaceError extends Error {
  override readonly name = 'WorkspaceError';
  /** Machine-readable failure classification. */
  readonly code: WorkspaceErrorCode;
  /** Cycle path when `code === 'index-cycle'`. */
  readonly cycle?: readonly string[];
  /** Related document ID when the failure applies to one document. */
  readonly docId?: DocId;

  constructor(
    code: WorkspaceErrorCode,
    message: string,
    options?: Readonly<{
      cycle?: readonly string[];
      docId?: DocId;
    }>
  ) {
    super(message);
    this.code = code;
    if (options?.docId !== undefined) {
      this.docId = options.docId;
    }
    if (options?.cycle !== undefined) {
      this.cycle = Object.freeze([...options.cycle]);
    }
  }
}

/** Validates that an options object contains only keys from `allowedKeys`. */
export const assertClosedWorkspaceOptions = (
  options: unknown,
  allowedKeys: ReadonlySet<string>,
  caller: string
): void => {
  if (options === undefined) return;
  if (
    typeof options !== 'object' ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new TypeError(`${caller} options must be a plain object.`);
  }

  const obj = options as Record<string, unknown>;
  let current: object | null = obj;

  while (current !== null && current !== Object.prototype) {
    for (const key of Object.keys(current)) {
      if (!allowedKeys.has(key)) {
        throw new TypeError(`Unknown option "${key}" passed to ${caller}.`);
      }
    }
    current = Object.getPrototypeOf(current) as object | null;
  }
};
