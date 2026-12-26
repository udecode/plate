import { abortReason, throwIfDocxAborted } from '../../internal/abort';
import {
  DocxPackageError,
  readBoundedDocxPackage,
  resolveDocxImportLimits,
} from '../../internal/docxPackage';
import {
  assertDetachedPlugins,
  resolveLossPolicy,
  type Value,
} from '../../internal/plateAdapter.internal';
import { retainDocxSource } from '../../internal/source';
import {
  describeDocxSourceViolation,
  type DocxSourceViolation,
} from '../../internal/sourceEligibility';
import type {
  DocxComment,
  DocxCommentAuthor,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxSourceLocation,
  DocxWarningDiagnostic,
} from '../../internal/types';
import { importBoundedDocx } from './importDocxBounded.internal';
import { failed } from './importDocxHelpers.internal';
import { compileDocxImportTarget } from './importDocxTarget.internal';
import type {
  DocxBlobSink,
  DocxImportOptions,
  DocxImportOutcome,
  DocxImportPageChrome,
  DocxImportResult,
  DocxImportTarget,
} from './importDocxTypes.internal';

export { DocxSource } from '../../internal/source';
export {
  type DocxCommentReaction,
  type DocxCommentUser,
  fromDocxComments,
  type ImportedDocxComments,
} from './docxComments';
export type {
  DocxBlobSink,
  DocxComment,
  DocxCommentAuthor,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxImportOptions,
  DocxImportPageChrome,
  DocxImportResult,
  DocxSourceLocation,
  DocxWarningDiagnostic,
};

const sourceIneligibleDiagnostic = (
  violation: DocxSourceViolation
): DocxWarningDiagnostic =>
  Object.freeze({
    code: 'source-unavailable' as const,
    message: `The DOCX source cannot be retained because ${describeDocxSourceViolation(
      violation
    )}; export will generate the document from editor content.`,
    part: violation.part,
    reason: 'ineligible' as const,
    severity: 'warning' as const,
  });

const createImportAuthorResolver = (
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined
): ((userId: string) => string) => {
  if (!getAuthor) return (userId) => userId;
  const cache = new Map<string, string>();

  return (userId: string) => {
    const cached = cache.get(userId);

    if (cached !== undefined) return cached;
    const raw = getAuthor(userId);
    const trimmed = typeof raw?.name === 'string' ? raw.name.trim() : '';
    const resolved = trimmed.length > 0 ? trimmed : userId;

    cache.set(userId, resolved);

    return resolved;
  };
};

const runDocxImport = async <V extends Value, TRetainSource extends boolean>(
  target: DocxImportTarget<V>,
  source: ArrayBuffer | Blob | Uint8Array,
  options: Readonly<{
    blobInlineThresholdBytes: number | undefined;
    blobs: DocxBlobSink | undefined;
    getAuthor:
      | ((userId: string) => DocxCommentAuthor | null | undefined)
      | undefined;
    limits: DocxImportLimits;
    lossPolicy: 'allow' | 'reject';
    retainSource: TRetainSource;
    signal: AbortSignal | undefined;
  }>
): Promise<DocxImportOutcome<TRetainSource, V>> => {
  try {
    const pkg = await readBoundedDocxPackage(
      source,
      options.limits,
      options.signal,
      target.abortError
    );

    throwIfDocxAborted(options.signal, target.abortError);
    const resolveAuthorName = createImportAuthorResolver(options.getAuthor);
    const result = await importBoundedDocx(
      target,
      pkg,
      options.limits,
      options.lossPolicy,
      options.retainSource,
      resolveAuthorName,
      options.blobs,
      options.blobInlineThresholdBytes,
      options.signal
    );

    throwIfDocxAborted(options.signal, target.abortError);
    if (!result.ok) {
      return result;
    }
    const { envelope, ...publicResult } = result;

    if (!options.retainSource) {
      return Object.freeze(publicResult);
    }
    const rejectedReviewPart = publicResult.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'lossy-content' &&
        diagnostic.feature === 'authored-review'
    );

    if (rejectedReviewPart) {
      return Object.freeze({
        ...publicResult,
        diagnostics: Object.freeze([
          ...publicResult.diagnostics,
          Object.freeze({
            code: 'source-unavailable' as const,
            message:
              'DOCX source cannot be reused because its review part failed verification; export will generate the document from editor content.',
            part: 'customXml',
            reason: 'ineligible' as const,
            severity: 'warning' as const,
          }),
        ]),
        source: null,
      });
    }
    const retained = retainDocxSource(pkg, {
      comments: publicResult.comments,
      document: publicResult.document,
      envelope,
      limits: options.limits,
      schema: target.schemaIdentity,
    });

    throwIfDocxAborted(options.signal, target.abortError);

    return Object.freeze({
      ...publicResult,
      diagnostics: retained.violation
        ? Object.freeze([
            ...publicResult.diagnostics,
            sourceIneligibleDiagnostic(retained.violation),
          ])
        : publicResult.diagnostics,
      source: retained.source,
    });
  } catch (error) {
    throwIfDocxAborted(options.signal, target.abortError);
    if (error instanceof DocxPackageError) {
      return failed(error.diagnostic);
    }

    throw error;
  }
};

/** Import a bounded DOCX package against one synchronously captured target. */
export function importDocx<const TRetainSource extends boolean = false>(
  source: ArrayBuffer | Blob | Uint8Array,
  options: DocxImportOptions<TRetainSource>
): Promise<DocxImportResult<TRetainSource>> {
  if (
    !(source instanceof ArrayBuffer) &&
    !(source instanceof Blob) &&
    !(source instanceof Uint8Array)
  ) {
    throw new TypeError(
      'DOCX import requires an ArrayBuffer, Uint8Array, or Blob source.'
    );
  }
  assertDetachedPlugins('DOCX import', options);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);

  if (
    options.retainSource !== undefined &&
    typeof options.retainSource !== 'boolean'
  ) {
    throw new TypeError('retainSource must be a boolean.');
  }
  if (
    options.blobInlineThresholdBytes !== undefined &&
    (!Number.isSafeInteger(options.blobInlineThresholdBytes) ||
      options.blobInlineThresholdBytes < 0)
  ) {
    throw new TypeError(
      'blobInlineThresholdBytes must be a non-negative safe integer.'
    );
  }
  const limits = resolveDocxImportLimits(options.limits);
  const { signal } = options;

  if (signal?.aborted) {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Reject with the caller's AbortSignal.reason, as fetch does.
    return Promise.reject(abortReason(signal));
  }
  const retainSource = (options.retainSource ?? false) as TRetainSource;
  const plugins = Object.freeze([...options.plugins]);
  const target = compileDocxImportTarget<Value>(plugins, options.schema);
  const sourceByteLength =
    source instanceof Blob ? source.size : source.byteLength;

  if (sourceByteLength > limits.maxInputBytes) {
    return Promise.resolve(
      failed(
        Object.freeze({
          actual: sourceByteLength,
          code: 'limit-exceeded',
          limit: 'maxInputBytes',
          maximum: limits.maxInputBytes,
          message: 'DOCX exceeds maxInputBytes.',
          severity: 'error',
        })
      )
    );
  }
  const capturedSource =
    source instanceof ArrayBuffer
      ? source.slice(0)
      : source instanceof Uint8Array
        ? new Uint8Array(source)
        : source.slice(0, source.size);

  return runDocxImport(target, capturedSource, {
    blobInlineThresholdBytes: options.blobInlineThresholdBytes,
    blobs: options.blobs,
    getAuthor: options.getAuthor,
    limits,
    lossPolicy,
    retainSource,
    signal,
  });
}
