import type { Path } from '../../core';
import type {
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxWarningDiagnostic,
} from './types';

const NON_BLOCKING_LOSSY_FEATURES: ReadonlySet<string> = new Set([
  'document-metadata',
  'list-marker',
  'list-start',
  'named-root',
  'quote-structure',
]);

/**
 * Whether an export diagnostic counts as content loss under `lossPolicy: 'reject'`.
 * Unmapped elements and marks fail `reject`, while unwrapped link hrefs and
 * non-blocking structural notices stay warnings.
 */
export const isDocxExportContentLoss = (
  diagnostic: DocxDiagnostic
): boolean => {
  switch (diagnostic.code) {
    case 'missing-static-presentation': {
      return true;
    }
    case 'resource-omitted':
    case 'schema-repair': {
      return diagnostic.impact === 'lossy';
    }
    case 'unsupported-content': {
      return diagnostic.impact === 'lossy' && diagnostic.feature !== 'link';
    }
    case 'lossy-content': {
      return (
        diagnostic.feature === undefined ||
        !NON_BLOCKING_LOSSY_FEATURES.has(diagnostic.feature)
      );
    }
    default: {
      return false;
    }
  }
};

/** Promote lossy warning diagnostics to error severity for `lossPolicy: 'reject'`. */
export const promoteDocxContentLoss = (
  diagnostics: readonly DocxDiagnostic[]
): readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]] | null => {
  const firstLossIndex = diagnostics.findIndex(isDocxExportContentLoss);

  if (firstLossIndex === -1) return null;

  const promoted = diagnostics.map((diagnostic) =>
    isDocxExportContentLoss(diagnostic)
      ? ({ ...diagnostic, severity: 'error' } as DocxErrorDiagnostic)
      : diagnostic
  );
  const primary = promoted[firstLossIndex] as DocxErrorDiagnostic;

  return Object.freeze([
    primary,
    ...promoted.slice(0, firstLossIndex),
    ...promoted.slice(firstLossIndex + 1),
  ]);
};

export const docxUnsupportedContent = (
  init: Readonly<{
    action: 'dropped' | 'replaced' | 'unwrapped';
    feature?: string;
    impact: 'lossless' | 'lossy';
    message: string;
    part?: string;
    path?: Path;
    root?: string;
    sourceId?: string;
  }>
): DocxWarningDiagnostic =>
  Object.freeze({
    action: init.action,
    code: 'unsupported-content',
    ...(init.feature === undefined ? {} : { feature: init.feature }),
    impact: init.impact,
    message: init.message,
    ...(init.part === undefined ? {} : { part: init.part }),
    ...(init.path === undefined ? {} : { path: init.path }),
    ...(init.root === undefined ? {} : { root: init.root }),
    ...(init.sourceId === undefined ? {} : { sourceId: init.sourceId }),
    severity: 'warning',
  });

export const docxLossyContent = (
  init: Readonly<{
    feature?: string;
    message: string;
    part?: string;
    path?: Path;
    root?: string;
    sourceId?: string;
  }>
): DocxWarningDiagnostic =>
  Object.freeze({
    code: 'lossy-content',
    ...(init.feature === undefined ? {} : { feature: init.feature }),
    impact: 'lossy',
    message: init.message,
    ...(init.part === undefined ? {} : { part: init.part }),
    ...(init.path === undefined ? {} : { path: init.path }),
    ...(init.root === undefined ? {} : { root: init.root }),
    ...(init.sourceId === undefined ? {} : { sourceId: init.sourceId }),
    severity: 'warning',
  });

export const docxResourceOmitted = (
  init: Readonly<{
    feature?: string;
    impact: 'lossless' | 'lossy';
    message: string;
    part?: string;
    path?: Path;
    root?: string;
    sourceId?: string;
  }>
): DocxWarningDiagnostic =>
  Object.freeze({
    code: 'resource-omitted',
    ...(init.feature === undefined ? {} : { feature: init.feature }),
    impact: init.impact,
    message: init.message,
    ...(init.part === undefined ? {} : { part: init.part }),
    ...(init.path === undefined ? {} : { path: init.path }),
    ...(init.root === undefined ? {} : { root: init.root }),
    ...(init.sourceId === undefined ? {} : { sourceId: init.sourceId }),
    severity: 'warning',
  });

export const docxPropertyDropped = (
  init: Readonly<{
    count: number;
    feature: string;
    message: string;
    part?: string;
  }>
): DocxWarningDiagnostic =>
  Object.freeze({
    code: 'property-dropped',
    count: init.count,
    feature: init.feature,
    impact: 'lossy',
    message: init.message,
    ...(init.part === undefined ? {} : { part: init.part }),
    severity: 'warning',
  });
