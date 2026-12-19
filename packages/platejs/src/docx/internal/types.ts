import type { Path, Range, RootKey } from '../../core';
import type {
  DocxAuthoredProjectionDiagnostic as AuthoredProjectionDiagnostic,
  Value,
  EditorSchemaRepairCode,
} from './plateAdapter.internal';

/** Resource and size limits enforced while parsing a `.docx` package. */
export type DocxImportLimits = Readonly<{
  maxComments: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxExpandedBytes: number;
  maxImageBytes: number;
  maxInputBytes: number;
  maxRelationships: number;
  maxRevisions: number;
  maxTotalImageBytes: number;
  maxXmlDepth: number;
  maxXmlNodes: number;
}>;

/** Source XML part and code-unit range for an imported DOCX diagnostic. */
export type DocxSourceLocation = Readonly<{
  endCodeUnit: number;
  part: string;
  qName: string;
  startCodeUnit: number;
}>;

/** Author display name and optional initials used for DOCX comments and tracked changes. */
export type DocxCommentAuthor = Readonly<{
  initials?: string;
  name: string;
}>;

/** Modern Word comment reaction stored in `word/commentsExtensible.xml` (`w16cex`). */
export type DocxCommentReaction = Readonly<{
  author?: DocxCommentAuthor | null;
  createdAt?: string | null;
  emoji: string;
  userId?: string | null;
}>;

/** Imported or exported Word comment entry and optional target range. */
export type DocxComment = Readonly<{
  author: DocxCommentAuthor | null;
  body: Value;
  createdAt: string | null;
  durableId: string | null;
  id: string;
  parentId: string | null;
  reactions?: readonly DocxCommentReaction[];
  resolved: boolean | null;
  target: Readonly<{ range: Range }> | null;
}>;

/** Canonical model location affected by one DOCX schema repair. */
type DocxModelLocation = Readonly<{
  path: readonly number[];
  property?: string;
  root: RootKey;
}>;

type DocxPolicyDiagnostic<T extends object> =
  | Readonly<T & { severity: 'error' }>
  | Readonly<T & { severity: 'warning' }>;

/** Structured warning or error reported during DOCX import or export. */
export type DocxDiagnostic =
  | AuthoredProjectionDiagnostic
  | Readonly<{
      actual: number;
      code: 'limit-exceeded';
      limit: keyof DocxImportLimits;
      maximum: number;
      message: string;
      severity: 'error';
    }>
  | Readonly<{
      code: 'decode-failed' | 'invalid-package';
      message: string;
      part?: string;
      severity: 'error';
    }>
  | Readonly<{
      code: 'source-unavailable';
      message: string;
      reason: 'disposed' | 'invalid' | 'schema-mismatch';
      severity: 'warning';
    }>
  | Readonly<{
      code: 'source-unavailable';
      message: string;
      /** Package part outside the passive vocabulary exact reuse admits. */
      part: string;
      reason: 'ineligible';
      severity: 'warning';
    }>
  | Readonly<{
      code: 'source-rewritten';
      message: string;
      reason:
        | 'comments-changed'
        | 'document-changed'
        | 'output-options-changed'
        | 'projection-changed';
      severity: 'warning';
    }>
  | Readonly<{
      code: 'source-part-omitted';
      message: string;
      part: string;
      reason:
        | 'active-content'
        | 'conflict'
        | 'external-relationship'
        | 'invalidated'
        | 'multiple-sections'
        | 'unreachable';
      severity: 'warning';
    }>
  | Readonly<{
      code: 'property-dropped';
      /** How many runs, paragraphs, cells or elements lost the property. */
      count: number;
      feature: string;
      impact: 'lossy';
      message: string;
      part?: string;
      severity: 'warning';
    }>
  | DocxPolicyDiagnostic<{
      code: 'lossy-content';
      feature?: string;
      impact: 'lossy';
      message: string;
      part?: string;
      path?: Path;
      root?: string;
      sourceId?: string;
    }>
  | DocxPolicyDiagnostic<{
      code: 'resource-omitted';
      feature?: string;
      impact: 'lossless' | 'lossy';
      message: string;
      part?: string;
      path?: Path;
      root?: string;
      sourceId?: string;
    }>
  | DocxPolicyDiagnostic<{
      code: 'schema-repair';
      impact: 'lossless' | 'lossy';
      inputs: readonly DocxModelLocation[];
      message: string;
      outputs: readonly DocxModelLocation[];
      owner: 'document' | 'grammar' | 'property' | 'representation';
      repair: EditorSchemaRepairCode;
    }>
  | DocxPolicyDiagnostic<{
      action: 'dropped' | 'replaced' | 'unwrapped';
      code: 'unsupported-content';
      feature?: string;
      impact: 'lossless' | 'lossy';
      message: string;
      part?: string;
      path?: Path;
      root?: string;
      sourceId?: string;
      sourceLocation?: DocxSourceLocation;
    }>;

/** Warning-severity diagnostic reported by DOCX import or export. */
export type DocxWarningDiagnostic = Extract<
  DocxDiagnostic,
  { severity: 'warning' }
>;

/** Error-severity diagnostic reported by DOCX import or export. */
export type DocxErrorDiagnostic = Extract<
  DocxDiagnostic,
  { severity: 'error' }
>;
