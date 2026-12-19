import type { Descendant, DocumentValue, Path, Range, RootKey } from '../core';

/** Author display name and optional initials used for DOCX comments and tracked changes. */
export type DocxCommentAuthor = Readonly<{
  initials?: string;
  name: string;
}>;

/** Synthetic Word comment author profile returned by `fromDocxComments`. */
export type DocxCommentUser = Readonly<{
  id: string;
  name: string;
}>;

/** Modern Word comment reaction stored in `word/commentsExtensible.xml` (`w16cex`). */
export type DocxCommentReaction = Readonly<{
  author?: DocxCommentAuthor | null;
  createdAt?: string | null;
  emoji: string;
  userId?: string | null;
}>;

/** Structured Word comment anchored in stored document coordinates. */
export type DocxComment = Readonly<{
  author: DocxCommentAuthor | null;
  body: readonly Descendant[];
  createdAt: string | null;
  durableId: string | null;
  id: string;
  parentId: string | null;
  reactions?: readonly DocxCommentReaction[];
  resolved: boolean | null;
  target: Readonly<{ range: Range }> | null;
}>;

/** Bounded resource limits enforced during DOCX import. */
export type DocxImportLimits = Readonly<{
  maxComments: number;
  maxCompressionRatio?: number;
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

/** XML part source location for a DOCX diagnostic. */
export type DocxSourceLocation = Readonly<{
  endCodeUnit: number;
  part: string;
  qName: string;
  startCodeUnit: number;
}>;

/** Legal line-numbering restart modes (`continuous`, `newPage`, `newSection`). */
type DocxLineNumberRestartMode = 'continuous' | 'newPage' | 'newSection';

/** Legal line-numbering configuration. */
export type DocxPageLineNumbersConfig = Readonly<{
  enabled: boolean;
  restart: DocxLineNumberRestartMode;
  start: number;
  step: number;
}>;

/** Supported page watermark layout styles. */
type DocxWatermarkLayout = 'banner' | 'diagonal' | 'tiled';

/** Page watermark configuration. */
export type DocxPageWatermarkConfig = Readonly<{
  angleDeg: number;
  color: string;
  enabled: boolean;
  fontSizePx: number;
  layout: DocxWatermarkLayout;
  opacity: number;
  text: string;
}>;

/** Authored projection diagnostic included in DOCX conversion diagnostics. */
type DocxAuthoredProjectionDiagnostic =
  | Readonly<{
      code: 'authored-lossy-projection';
      message: string;
      severity: 'warning';
    }>
  | Readonly<{
      code: 'authored-uncorrected';
      message: string;
      path: readonly number[];
      severity: 'warning';
      type: string | null;
    }>;

/** Canonical model location affected by one DOCX schema repair. */
type DocxModelLocation = Readonly<{
  path: readonly number[];
  property?: string;
  root: RootKey;
}>;

type DocxPolicyDiagnostic<T extends object> =
  | Readonly<T & { severity: 'error' }>
  | Readonly<T & { severity: 'info' }>
  | Readonly<T & { severity: 'warning' }>;

/** Structured diagnostic reported by DOCX import or export. */
export type DocxDiagnostic =
  | DocxAuthoredProjectionDiagnostic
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
      repair: string;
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

/** Internal retained archive and semantic baseline attached to a live `DocxSource`. */
export interface RetainedDocxSourceData {
  readonly comments: readonly DocxComment[];
  readonly document: DocumentValue;
  readonly documentXml: string;
  readonly entries: ReadonlyMap<string, Uint8Array>;
  readonly pageSettings?: unknown;
  readonly rawBytes: Uint8Array;
}

const retainedDocxSourceStore = new WeakMap<
  DocxSource,
  RetainedDocxSourceData
>();
const disposedDocxSources = new WeakSet<DocxSource>();
let constructDocxSource: (data: RetainedDocxSourceData) => DocxSource;

/** Retained DOCX source correspondence for exact and source-aware export. */
export class DocxSource {
  private constructor() {}

  static {
    constructDocxSource = (data) => {
      const instance = new DocxSource();
      retainedDocxSourceStore.set(instance, data);
      return Object.freeze(instance);
    };
  }

  /** Release retained package bytes and semantic correspondence. Idempotent. */
  dispose(): void {
    disposedDocxSources.add(this);
    retainedDocxSourceStore.delete(this);
  }
}

export function createRetainedDocxSource(
  data: RetainedDocxSourceData
): DocxSource {
  return constructDocxSource(data);
}

export function isDocxSourceDisposed(source: DocxSource): boolean {
  return disposedDocxSources.has(source);
}

export function readRetainedDocxSource(
  source: DocxSource
): RetainedDocxSourceData | undefined {
  if (disposedDocxSources.has(source)) return undefined;
  return retainedDocxSourceStore.get(source);
}
