import type { Descendant } from '../../../core';
import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { DocxFormatDiagnosticInput } from '../../internal/docxMappingTypes.internal';
import type { BoundedDocxPackage } from '../../internal/docxPackage';
import {
  decideUrl,
  isCanonicalBlobUri,
} from '../../internal/listAndTableHelpers.internal';
import {
  assertErrorFirstDiagnostics,
  type EditorDocumentValue,
  EditorSchemaValidationError,
  partitionErrorFirstDiagnostics,
  type Value,
} from '../../internal/plateAdapter.internal';
import type {
  DocxComment,
  DocxDiagnostic,
  DocxErrorDiagnostic,
} from '../../internal/types';
import type {
  DocxBlobSink,
  DocxFormatReporter,
  DocxImportFailure,
  DroppedPropertiesMap,
} from './importDocxTypes.internal';
import {
  createDocxImportImageBudget,
  type DocxImportImageBudget,
} from './readWordTypes';
import { replacePlaceholderImageUrls } from './reviewRestore';

const DOCX_MAX_AGGREGATE_INLINE_IMAGE_BYTES = 1_048_576;

export const createAbortError = (): Error => {
  const error = new Error('The operation was aborted.');

  error.name = 'AbortError';

  return error;
};

export const createDocxFormatReporter = (
  diagnostics: DocxDiagnostic[],
  droppedProperties: DroppedPropertiesMap,
  part: string
): DocxFormatReporter => {
  const recordDroppedProp = (feature: string, message?: string) => {
    const existing = droppedProperties.get(feature);

    droppedProperties.set(feature, {
      count: (existing?.count ?? 0) + 1,
      message:
        existing?.message ??
        message ??
        `DOCX ${feature} formatting was omitted.`,
    });
  };

  const makeReport =
    () =>
    (input: DocxFormatDiagnosticInput): void => {
      if (input.code === 'property-dropped') {
        recordDroppedProp(input.feature ?? 'property', input.message);

        return;
      }
      if (input.code === 'unsupported-content') {
        diagnostics.push(
          docxUnsupportedContent({
            action: input.action ?? 'unwrapped',
            ...(input.feature ? { feature: input.feature } : {}),
            impact: input.impact ?? 'lossy',
            message: input.message,
            part,
          })
        );

        return;
      }
      if (input.code === 'lossy-content') {
        diagnostics.push(
          docxLossyContent({
            ...(input.feature ? { feature: input.feature } : {}),
            message: input.message,
            part,
          })
        );

        return;
      }
      diagnostics.push({
        code: 'resource-omitted',
        ...(input.feature ? { feature: input.feature } : {}),
        impact: input.impact ?? 'lossy',
        message: input.message,
        part,
        severity: 'warning',
      });
    };

  return { makeReport, recordDroppedProp };
};

export const failed = (
  diagnostic: DocxErrorDiagnostic,
  diagnostics: readonly DocxDiagnostic[] = []
): DocxImportFailure =>
  Object.freeze({
    diagnostics: assertErrorFirstDiagnostics('DOCX', [
      diagnostic,
      ...diagnostics,
    ]),
    ok: false,
  });

/**
 * Vision law (`docs/vision/plate.md`): dropped properties warn under every
 * policy; exclusive-mark schema fitting (`resolve-exclusive-property`) drops a
 * property, so it warns without failing strict import.
 */
const isVisibleLoss = (diagnostic: DocxDiagnostic) =>
  diagnostic.code === 'lossy-content' ||
  (diagnostic.code === 'schema-repair' &&
    diagnostic.impact === 'lossy' &&
    diagnostic.repair !== 'resolve-exclusive-property') ||
  (diagnostic.code === 'resource-omitted' && diagnostic.impact === 'lossy') ||
  (diagnostic.code === 'unsupported-content' && diagnostic.impact === 'lossy');

export const applyLossPolicy = (
  diagnostics: readonly DocxDiagnostic[],
  lossPolicy: 'allow' | 'reject'
): readonly DocxDiagnostic[] =>
  Object.freeze(
    diagnostics.map((diagnostic) =>
      lossPolicy === 'reject' &&
      diagnostic.severity === 'warning' &&
      isVisibleLoss(diagnostic)
        ? (Object.freeze({
            ...diagnostic,
            severity: 'error' as const,
          }) as DocxDiagnostic)
        : diagnostic
    )
  );

export const failureFromDiagnostics = (
  diagnostics: readonly DocxDiagnostic[]
): DocxImportFailure | null => {
  const partitioned = partitionErrorFirstDiagnostics(diagnostics);

  return partitioned
    ? Object.freeze({ diagnostics: partitioned, ok: false })
    : null;
};

export const decodeFailure = (
  part: string,
  cause?: unknown
): DocxErrorDiagnostic => {
  let detail = '';

  if (cause instanceof EditorSchemaValidationError) {
    const firstDiag =
      'diagnostics' in cause && Array.isArray(cause.diagnostics)
        ? cause.diagnostics[0]
        : undefined;
    const diagMessage =
      firstDiag &&
      typeof firstDiag === 'object' &&
      'message' in firstDiag &&
      typeof firstDiag.message === 'string'
        ? firstDiag.message
        : undefined;

    detail = (diagMessage ?? cause.message).trim();
  } else if (cause instanceof Error) {
    detail = cause.message.trim();
  }

  return Object.freeze({
    code: 'decode-failed',
    message: detail
      ? `DOCX content could not be decoded by the installed editor schema: ${detail}`
      : 'DOCX content could not be decoded by the installed editor schema.',
    part,
    severity: 'error',
  });
};

export const rootValue = (
  nodes: readonly Descendant[],
  defaultBlockType: string
): Value =>
  (nodes.length > 0
    ? nodes
    : [{ children: [{ text: '' }], type: defaultBlockType }]) as Value;

export const createDocxImportBlobBudget = (
  blobs: DocxBlobSink | undefined,
  blobInlineThresholdBytes: number | undefined
): DocxImportImageBudget => {
  const offloadNonce =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  return createDocxImportImageBudget(
    blobs
      ? {
          inlineThresholdBytes: blobInlineThresholdBytes ?? 0,
          inlineTotalBytes: 0,
          maxInlineTotalBytes: DOCX_MAX_AGGREGATE_INLINE_IMAGE_BYTES,
          nonce: offloadNonce,
          offloadedParts: new Map(),
        }
      : undefined
  );
};

export const reconcileXmlInventory = ({
  commentsPart,
  consumedInventoryByPart,
  decodedHeaderFooterParts,
  diagnostics,
  footnotesPart,
  hasFootnotes,
  mainDocumentPart,
  pkg,
}: Readonly<{
  commentsPart: string | undefined;
  consumedInventoryByPart: ReadonlyMap<string, ReadonlySet<number>>;
  decodedHeaderFooterParts: ReadonlySet<string>;
  diagnostics: DocxDiagnostic[];
  footnotesPart: string | undefined;
  hasFootnotes: boolean;
  mainDocumentPart: string;
  pkg: BoundedDocxPackage;
}>): void => {
  for (const entry of pkg.xmlInventory) {
    const { part } = entry.location;

    if (
      part !== mainDocumentPart &&
      !(hasFootnotes && part === footnotesPart) &&
      part !== commentsPart &&
      !decodedHeaderFooterParts.has(part)
    ) {
      continue;
    }
    if (
      entry.location.startCodeUnit !== undefined &&
      consumedInventoryByPart.get(part)?.has(entry.location.startCodeUnit)
    ) {
      continue;
    }
    diagnostics.push(
      Object.freeze({
        action: entry.action,
        code: 'unsupported-content' as const,
        feature: entry.feature,
        impact: entry.lossy ? ('lossy' as const) : ('lossless' as const),
        message: `DOCX ${entry.feature} content was ${entry.action}.`,
        part,
        severity: 'warning' as const,
        sourceLocation: entry.location,
      })
    );
  }
};

export type BlobOffloadResult<V extends Value> =
  | Readonly<{ failure: DocxImportFailure; ok: false }>
  | Readonly<{
      comments: DocxComment[];
      document: EditorDocumentValue<V>;
      ok: true;
    }>;

export const offloadDocxBlobs = async <V extends Value>({
  abortError,
  blobs,
  diagnostics,
  imageBudget,
  importedComments,
  mainDocumentPart,
  resultDocument,
  signal,
}: Readonly<{
  abortError: () => Error;
  blobs: DocxBlobSink | undefined;
  diagnostics: readonly DocxDiagnostic[];
  imageBudget: DocxImportImageBudget;
  importedComments: DocxComment[];
  mainDocumentPart: string;
  resultDocument: EditorDocumentValue<V>;
  signal: AbortSignal | undefined;
}>): Promise<BlobOffloadResult<V>> => {
  if (
    !blobs ||
    !imageBudget.blobOffload ||
    imageBudget.blobOffload.offloadedParts.size === 0
  ) {
    return { comments: importedComments, document: resultDocument, ok: true };
  }

  const replacements = new Map<string, string>();

  for (const entry of imageBudget.blobOffload.offloadedParts.values()) {
    throwIfDocxAborted(signal, abortError);
    let stored: Readonly<{ uri: string }>;

    try {
      stored = await blobs.put(entry.bytes, { signal });
    } catch (error) {
      throwIfDocxAborted(signal, abortError);

      return {
        failure: failed(decodeFailure(mainDocumentPart, error), diagnostics),
        ok: false,
      };
    }
    throwIfDocxAborted(signal, abortError);
    const uri = typeof stored?.uri === 'string' ? stored.uri : '';

    if (!isCanonicalBlobUri(uri) || !decideUrl('image', uri).ok) {
      return {
        failure: failed(
          decodeFailure(
            mainDocumentPart,
            new Error(
              `DOCX blob sink must return a canonical blob:<sha256> URI; received ${JSON.stringify(uri)}.`
            )
          ),
          diagnostics
        ),
        ok: false,
      };
    }
    replacements.set(entry.placeholder, uri);
  }

  return {
    comments: replacePlaceholderImageUrls(importedComments, replacements),
    document: replacePlaceholderImageUrls(resultDocument, replacements),
    ok: true,
  };
};
