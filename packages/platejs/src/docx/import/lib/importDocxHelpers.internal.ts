import type { Descendant } from '../../../core';
import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { DocxFormatDiagnosticInput } from '../../internal/docxMappingTypes.internal';
import {
  assertErrorFirstDiagnostics,
  EditorSchemaValidationError,
  partitionErrorFirstDiagnostics,
  type Value,
} from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic, DocxErrorDiagnostic } from '../../internal/types';
import type {
  DocxFormatReporter,
  DocxImportFailure,
  DroppedPropertiesMap,
} from './importDocxTypes.internal';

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
        const feature = input.feature ?? 'property';

        recordDroppedProp(feature, input.message);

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
