import {
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
  resolvePositiveIntegerLimits,
} from '../../interchange/conversion-laws';
import type { DocxDiagnostic, DocxWarningDiagnostic } from './types';
import { defined } from './units';

export {
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
  resolvePositiveIntegerLimits,
};

const NON_BLOCKING_LOSSY_FEATURES: ReadonlySet<string> = new Set([
  'document-metadata',
  'list-marker',
  'list-start',
  'named-root',
  'quote-structure',
  'revision-author',
]);

export const isDocxExportContentLoss = (
  diagnostic: DocxDiagnostic
): boolean => {
  switch (diagnostic.code) {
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

type BaseWarnInit = Readonly<{
  feature?: string;
  message: string;
  part?: string;
  pos?: number;
  root?: string;
  sourceId?: string;
}>;

export const docxUnsupportedContent = (
  init: BaseWarnInit &
    Readonly<{
      action: 'dropped' | 'replaced' | 'unwrapped';
      impact: 'lossless' | 'lossy';
      sourceLocation?: Readonly<{
        endCodeUnit: number;
        part: string;
        qName: string;
        startCodeUnit: number;
      }>;
    }>
): DocxWarningDiagnostic =>
  Object.freeze(
    defined({
      ...init,
      code: 'unsupported-content' as const,
      severity: 'warning' as const,
    })
  );

export const docxLossyContent = (init: BaseWarnInit): DocxWarningDiagnostic =>
  Object.freeze(
    defined({
      ...init,
      code: 'lossy-content' as const,
      impact: 'lossy' as const,
      severity: 'warning' as const,
    })
  );

export const docxResourceOmitted = (
  init: BaseWarnInit & Readonly<{ impact: 'lossless' | 'lossy' }>
): DocxWarningDiagnostic =>
  Object.freeze(
    defined({
      ...init,
      code: 'resource-omitted' as const,
      severity: 'warning' as const,
    })
  );

export const docxPropertyDropped = (
  init: Readonly<{
    count: number;
    feature: string;
    message: string;
    part?: string;
  }>
): DocxWarningDiagnostic =>
  Object.freeze(
    defined({
      ...init,
      code: 'property-dropped' as const,
      impact: 'lossy' as const,
      severity: 'warning' as const,
    })
  );
