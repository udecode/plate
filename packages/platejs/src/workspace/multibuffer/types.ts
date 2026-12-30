import type { Editor, Plugin, Point, Selection, Span } from '../../core';
import type { DocHandleStatus } from '../client-types';
import type { DocUrl } from '../documents';
import type { WorkspaceUndoManager } from '../history';
import type { DocId } from '../types';
import type { WorkspaceLensLike } from '../value-utils.internal';

/** Default transaction origin tag stamped on edits committed through a multi-buffer. */
export const WORKSPACE_MULTIBUFFER_ORIGIN = 'workspace-multibuffer';

/** Selector defining whether a multi-buffer excerpt spans a full document or block slice. */
export type ExcerptRange =
  | Readonly<{ kind: 'full' }>
  | Readonly<{
      contextAfter?: number;
      contextBefore?: number;
      endBlockId?: string;
      kind: 'blocks';
      startBlockId: string;
    }>;

/** Loading and resolution state of an excerpt mounted inside a multi-buffer. */
export type ExcerptStatus = DocHandleStatus | 'empty' | 'missing-range';

/** Descriptor specifying a document, range, lens, and options for an excerpt. */
export interface ExcerptInput {
  readonly authored?: Readonly<{
    authorId: string;
    intent: 'propose';
  }>;
  readonly doc: DocId | DocUrl;
  readonly id?: string;
  readonly lens?: WorkspaceLensLike;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly range?: ExcerptRange;
  readonly readOnly?: boolean;
  readonly root?: string;
}

/** Mounted excerpt metadata mapping composite block positions to its source document. */
export interface MultiBufferExcerpt {
  readonly blockCount: number;
  readonly docId: DocId;
  readonly endBlockIndex: number;
  readonly excerptIndex: number;
  readonly id: string;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly range: ExcerptRange;
  readonly readOnly: boolean;
  readonly root: string;
  readonly startBlockIndex: number;
  readonly status: ExcerptStatus;
  readonly writable: boolean;
}

/** Mapping from a composite multi-buffer block index back to its source document path. */
export interface MultiBufferLocation {
  readonly compositeBlockId: string;
  readonly compositeBlockIndex: number;
  readonly docId: DocId;
  readonly excerpt: MultiBufferExcerpt;
  readonly localBlockIndex: number;
  readonly root: string;
  readonly sourceBlockId: string | null;
  readonly sourcePath: readonly number[];
}

/** Multi-buffer location extended with the exact translated source document point. */
export interface MultiBufferPointLocation extends MultiBufferLocation {
  readonly sourcePoint: Point;
}

/** Reason code explaining why a multi-buffer edit request was refused. */
export type MultiBufferRefusalReason =
  | 'branch-blocked'
  | 'branch-conflict'
  | 'cross-excerpt-boundary'
  | 'disposed'
  | 'empty-buffer'
  | 'excerpt-unavailable'
  | 'invalid-range'
  | 'lens-denied'
  | 'overlapping-edit'
  | 'read-only';

/** Structured refusal payload returned when a multi-buffer edit cannot commit. */
export interface MultiBufferEditRefusal {
  readonly docId?: DocId;
  readonly excerptId?: string;
  readonly lensCode?: string;
  readonly message: string;
  readonly reason: MultiBufferRefusalReason;
  readonly status: 'refused';
}

/** Result returned by `MultiBuffer.replaceRanges` indicating commit, noop, or refusal. */
export type MultiBufferEditResult =
  | Readonly<{
      docIds: readonly DocId[];
      excerptIds: readonly string[];
      status: 'committed';
      txid: string;
    }>
  | Readonly<{ status: 'unchanged' }>
  | MultiBufferEditRefusal;

/** Single composite range replacement instruction passed to `MultiBuffer.replaceRanges`. */
export interface MultiBufferRangeEdit {
  readonly range: Span;
  readonly text: string;
}

/** Author, origin, and transaction ID metadata attached to multi-buffer edits. */
export interface MultiBufferEditOptions {
  readonly author?: string;
  readonly origin?: string;
  readonly txid?: string;
}

/** Immutable summary of composite counts, revision, and selection in a multi-buffer. */
export interface MultiBufferSnapshot {
  readonly blockCount: number;
  readonly excerptCount: number;
  readonly readyCount: number;
  readonly revision: number;
  readonly selection: Selection | null;
  readonly writableCount: number;
}

/** Context passed to a custom composite editor factory for a multi-buffer. */
export interface MultiBufferCreateEditorContext {
  readonly plugins: readonly Plugin[];
}

/** Configuration options for creating a multi-document `MultiBuffer` editor. */
export interface CreateMultiBufferOptions<
  TSourceEditor = Editor,
  TCompositeEditor = Editor,
> {
  readonly author?: string;
  readonly autoOpen?: boolean;
  readonly createEditor?: (
    context: MultiBufferCreateEditorContext
  ) => TCompositeEditor;
  readonly excerpts?: readonly ExcerptInput[];
  readonly maxAutoOpen?: number;
  readonly onEditRefused?: (refusal: MultiBufferEditRefusal) => void;
  readonly origin?: string;
  readonly readOnly?: boolean;
  readonly undoManager?: WorkspaceUndoManager;
  readonly '~source'?: (editor: TSourceEditor) => void;
}

/** Partial update applied to an existing excerpt's range, lens, metadata, or mutability. */
export interface MultiBufferExcerptPatch {
  readonly authored?: ExcerptInput['authored'] | null;
  readonly lens?: WorkspaceLensLike | null;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly range?: ExcerptRange;
  readonly readOnly?: boolean;
}

/** Composite multi-document editor projecting live editable excerpts from a workspace. */
export interface MultiBuffer<TCompositeEditor = Editor> {
  readonly destroy: () => void;
  readonly editor: TCompositeEditor;
  readonly excerpt: (id: string) => MultiBufferExcerpt | null;
  readonly excerpts: () => readonly MultiBufferExcerpt[];
  readonly expandExcerpt: (
    id: string,
    delta: Readonly<{ after?: number; before?: number }>
  ) => MultiBufferExcerpt | null;
  readonly insertExcerpts: (
    inputs: readonly ExcerptInput[],
    atIndex?: number
  ) => readonly string[];
  readonly locateBlock: (
    compositeBlockIndex: number
  ) => MultiBufferLocation | null;
  readonly locatePoint: (point: Point) => MultiBufferPointLocation | null;
  readonly removeExcerpts: (ids: readonly string[]) => number;
  readonly replaceRanges: (
    edits: readonly MultiBufferRangeEdit[],
    options?: MultiBufferEditOptions
  ) => MultiBufferEditResult;
  readonly setExcerpts: (inputs: readonly ExcerptInput[]) => readonly string[];
  readonly setSelection: (
    selection: Selection | Span | null
  ) => Selection | null;
  readonly snapshot: () => MultiBufferSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly toCompositeBlockIndex: (
    excerptId: string,
    target: number | string
  ) => number | null;
  readonly toCompositePoint: (
    excerptId: string,
    sourcePoint: Point
  ) => Point | null;
  readonly updateExcerpt: (
    id: string,
    patch: MultiBufferExcerptPatch
  ) => MultiBufferExcerpt | null;
}
