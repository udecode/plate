import type { Json, NodeJSON, Span } from '../../core';

/** Record collection key storing canonical Model B DOCX review proposals on DocumentJSON. */
export const DOCX_REVIEW_RECORD_COLLECTION = 'review-proposals';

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

/** Imported or exported Word comment entry and optional target range (Wave 2A Span). */
export type DocxComment = Readonly<{
  author: Readonly<{ initials?: string; name: string }> | null;
  body: readonly NodeJSON[];
  createdAt: string | null;
  durableId: string | null;
  id: string;
  /** What Word calls the last paragraph of the comment. Replies and the resolved state go by it. */
  paraId?: string;
  parentId: string | null;
  reactions?: ReadonlyArray<
    Readonly<{
      author?: Readonly<{ initials?: string; name: string }> | null;
      createdAt?: string | null;
      emoji: string;
      userId?: string | null;
      /** Where `userId` comes from, such as `AD`. Two of them can use one id for different people. */
      userProvider?: string | null;
    }>
  >;
  resolved: boolean | null;
  target: Readonly<{ range: Span }> | null;
}>;

/** One canonical Model B review operation recorded alongside a DocumentJSON. */
export type DocxReviewOp =
  | Readonly<{
      kind: 'insert';
      root?: string;
      from: number;
      to: number;
      move?: string;
    }>
  | Readonly<{
      kind: 'delete';
      root?: string;
      at: number;
      nodes: readonly NodeJSON[];
      move?: string;
    }>
  | Readonly<{
      kind: 'format';
      root?: string;
      from: number;
      to: number;
      previous: Readonly<Record<string, Json>>;
    }>
  | Readonly<{
      kind: 'blockProps';
      root?: string;
      at: number;
      previous: Readonly<Record<string, Json>>;
    }>
  | Readonly<{
      kind: 'paragraphBreak';
      root?: string;
      at: number;
      mode: 'join' | 'split';
    }>
  | Readonly<{
      kind: 'table';
      root?: string;
      at: number;
      change:
        | 'cell-del'
        | 'cell-ins'
        | 'cell-props'
        | 'grid'
        | 'row-del'
        | 'row-ins'
        | 'row-props'
        | 'table-props';
      rowIndex?: number;
      cellIndex?: number;
      previous?: Readonly<Record<string, Json>>;
    }>;

/** Canonical Model B proposal stored in `document.records['review-proposals']`. */
export type DocxReviewProposalRecord = Readonly<{
  author: string;
  createdAt: number;
  id: string;
  ops: readonly DocxReviewOp[];
  order?: number;
}>;

type DocxPolicyDiagnostic<T extends object> =
  | Readonly<T & { severity: 'error' }>
  | Readonly<T & { severity: 'warning' }>;

/** Structured warning or error reported during DOCX import or export. */
export type DocxDiagnostic =
  | Readonly<{
      code: 'authored-lossy-projection';
      message: string;
      severity: 'warning';
    }>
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
      pos?: number;
      root?: string;
      sourceId?: string;
    }>
  | DocxPolicyDiagnostic<{
      code: 'resource-omitted';
      feature?: string;
      impact: 'lossless' | 'lossy';
      message: string;
      part?: string;
      pos?: number;
      root?: string;
      sourceId?: string;
    }>
  | DocxPolicyDiagnostic<{
      code: 'schema-repair';
      impact: 'lossless' | 'lossy';
      message: string;
      owner: 'document' | 'grammar' | 'property' | 'representation';
      repair: string;
    }>
  | DocxPolicyDiagnostic<{
      action: 'dropped' | 'replaced' | 'unwrapped';
      code: 'unsupported-content';
      feature?: string;
      impact: 'lossless' | 'lossy';
      message: string;
      part?: string;
      pos?: number;
      root?: string;
      sourceId?: string;
      sourceLocation?: Readonly<{
        endCodeUnit: number;
        part: string;
        qName: string;
        startCodeUnit: number;
      }>;
    }>;

/** Non-fatal warning diagnostic emitted during DOCX import or export. */
export type DocxWarningDiagnostic = Extract<
  DocxDiagnostic,
  { severity: 'warning' }
>;
/** Fatal error diagnostic emitted when DOCX import or export fails. */
export type DocxErrorDiagnostic = Extract<
  DocxDiagnostic,
  { severity: 'error' }
>;
