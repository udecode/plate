import {
  type AnyPlugin,
  createEditor,
  createKit,
  type Editor,
  type EditorLensPort,
  type Path,
  type Point,
  type Range,
  type Selection,
} from '../../core';
import type { DocHandleStatus, DocUrl, Workspace } from '../client';
import type { WorkspaceUndoManager } from '../history';
import type { DocId } from '../types';

export const WORKSPACE_MULTIBUFFER_ORIGIN = 'workspace-multibuffer';

export type ExcerptRange =
  | Readonly<{ kind: 'full' }>
  | Readonly<{
      contextAfter?: number;
      contextBefore?: number;
      endBlockId?: string;
      kind: 'blocks';
      startBlockId: string;
    }>;

export type ExcerptStatus = DocHandleStatus | 'empty' | 'missing-range';

export interface ExcerptInput {
  readonly authored?: Readonly<{
    authorId: string;
    intent: 'propose';
  }>;
  readonly doc: DocId | DocUrl;
  readonly id?: string;
  readonly lens?: EditorLensPort;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly range?: ExcerptRange;
  readonly readOnly?: boolean;
  readonly root?: string;
}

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

export interface MultiBufferLocation {
  readonly compositeBlockId: string;
  readonly compositeBlockIndex: number;
  readonly docId: DocId;
  readonly excerpt: MultiBufferExcerpt;
  readonly localBlockIndex: number;
  readonly root: string;
  readonly sourceBlockId: string | null;
  readonly sourcePath: Path;
}

export interface MultiBufferPointLocation extends MultiBufferLocation {
  readonly sourcePoint: Point;
}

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

export interface MultiBufferEditRefusal {
  readonly docId?: DocId;
  readonly excerptId?: string;
  readonly lensCode?: string;
  readonly message: string;
  readonly reason: MultiBufferRefusalReason;
  readonly status: 'refused';
}

export type MultiBufferEditResult =
  | Readonly<{
      docIds: readonly DocId[];
      excerptIds: readonly string[];
      status: 'committed';
      txid: string;
    }>
  | Readonly<{ status: 'unchanged' }>
  | MultiBufferEditRefusal;

export interface MultiBufferRangeEdit {
  readonly range: Range;
  readonly text: string;
}

export interface MultiBufferEditOptions {
  readonly author?: string;
  readonly origin?: string;
  readonly txid?: string;
}

export interface MultiBufferSnapshot {
  readonly blockCount: number;
  readonly excerptCount: number;
  readonly readyCount: number;
  readonly revision: number;
  readonly selection: Selection | null;
  readonly writableCount: number;
}

export interface MultiBufferCreateEditorContext {
  readonly plugins: readonly AnyPlugin[];
}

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

export interface MultiBufferExcerptPatch {
  readonly authored?: ExcerptInput['authored'] | null;
  readonly lens?: EditorLensPort | null;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly range?: ExcerptRange;
  readonly readOnly?: boolean;
}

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
    selection: Selection | Range | null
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

function normalizeDocId(doc: DocId | DocUrl): DocId {
  return String(doc)
    .replace(/^(?:doc:\/\/|plate:\/\/doc\/)/, '')
    .split(/[?#]/)[0] as DocId;
}

export function createMultiBuffer<
  TSourceEditor = Editor,
  TCompositeEditor = Editor,
>(
  workspace: Workspace<TSourceEditor>,
  options?: CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>
): MultiBuffer<TCompositeEditor>;
export function createMultiBuffer<TCompositeEditor = Editor>(
  options: CreateMultiBufferOptions<Editor, TCompositeEditor>
): MultiBuffer<TCompositeEditor>;
export function createMultiBuffer<
  TSourceEditor = Editor,
  TCompositeEditor = Editor,
>(
  workspaceOrOptions:
    | Workspace<TSourceEditor>
    | CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>,
  maybeOptions?: CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>
): MultiBuffer<TCompositeEditor> {
  const isWorkspace =
    typeof workspaceOrOptions === 'object' &&
    workspaceOrOptions !== null &&
    'doc' in workspaceOrOptions;
  const options = isWorkspace ? (maybeOptions ?? {}) : workspaceOrOptions;

  const compositeEditor = (
    options.createEditor
      ? options.createEditor({ plugins: [] })
      : createEditor(createKit([]), {
          children: [{ children: [{ text: '' }], type: 'p' }],
        })
  ) as TCompositeEditor;

  let revision = 0;
  let seq = 0;
  let currentExcerpts: MultiBufferExcerpt[] = [];
  const listeners = new Set<() => void>();

  const buildSnapshot = (): MultiBufferSnapshot =>
    Object.freeze({
      blockCount: currentExcerpts.reduce((sum, e) => sum + e.blockCount, 0),
      excerptCount: currentExcerpts.length,
      readyCount: currentExcerpts.filter((e) => e.status === 'ready').length,
      revision,
      selection: null,
      writableCount: currentExcerpts.filter((e) => e.writable).length,
    });

  let cachedSnapshot = buildSnapshot();

  const notify = () => {
    revision += 1;
    cachedSnapshot = buildSnapshot();
    for (const l of [...listeners]) l();
  };

  const toExcerpt = (
    input: ExcerptInput,
    excerptIndex: number
  ): MultiBufferExcerpt => {
    seq += 1;
    const docId = normalizeDocId(input.doc);
    const excerpt: MultiBufferExcerpt = {
      blockCount: 0,
      docId,
      endBlockIndex: 0,
      excerptIndex,
      id: input.id ?? `excerpt-${seq}`,
      meta: input.meta ?? {},
      range: input.range ?? { kind: 'full' },
      readOnly: input.readOnly ?? options.readOnly ?? false,
      root: input.root ?? 'main',
      startBlockIndex: 0,
      status: 'ready' as const,
      writable: !(input.readOnly ?? options.readOnly ?? false),
    };
    return Object.freeze(excerpt);
  };

  if (options.excerpts?.length) {
    currentExcerpts = options.excerpts.map((inp, idx) => toExcerpt(inp, idx));
    cachedSnapshot = buildSnapshot();
  }

  return {
    destroy: () => {
      listeners.clear();
      currentExcerpts = [];
      (compositeEditor as unknown as Editor)?.destroy?.();
    },
    editor: compositeEditor,
    excerpt: (id) => currentExcerpts.find((e) => e.id === id) ?? null,
    excerpts: () => currentExcerpts,
    expandExcerpt: (id, delta) => {
      const idx = currentExcerpts.findIndex((e) => e.id === id);
      if (idx === -1) return null;
      const cur = currentExcerpts[idx];
      const nextRange: ExcerptRange =
        cur.range.kind === 'blocks'
          ? {
              ...cur.range,
              contextAfter: (cur.range.contextAfter ?? 0) + (delta.after ?? 0),
              contextBefore:
                (cur.range.contextBefore ?? 0) + (delta.before ?? 0),
            }
          : cur.range;
      const updated: MultiBufferExcerpt = Object.freeze({
        ...cur,
        range: nextRange,
      });
      currentExcerpts = currentExcerpts.map((e, i) =>
        i === idx ? updated : e
      );
      notify();
      return updated;
    },
    insertExcerpts: (inputs, atIndex) => {
      const idx = atIndex ?? currentExcerpts.length;
      const created = inputs.map((inp, i) => toExcerpt(inp, idx + i));
      const next = [...currentExcerpts];
      next.splice(idx, 0, ...created);
      currentExcerpts = next.map((e, i) => ({ ...e, excerptIndex: i }));
      notify();
      return created.map((e) => e.id);
    },
    locateBlock: (compositeBlockIndex) => {
      for (const ex of currentExcerpts) {
        if (
          compositeBlockIndex >= ex.startBlockIndex &&
          compositeBlockIndex < ex.endBlockIndex
        ) {
          const localBlockIndex = compositeBlockIndex - ex.startBlockIndex;
          return {
            compositeBlockId: '',
            compositeBlockIndex,
            docId: ex.docId,
            excerpt: ex,
            localBlockIndex,
            root: ex.root,
            sourceBlockId: null,
            sourcePath: [localBlockIndex],
          };
        }
      }
      return null;
    },
    locatePoint: () => null,
    removeExcerpts: (ids) => {
      const removeSet = new Set(ids);
      const before = currentExcerpts.length;
      currentExcerpts = currentExcerpts
        .filter((e) => !removeSet.has(e.id))
        .map((e, i) => ({ ...e, excerptIndex: i }));
      const removed = before - currentExcerpts.length;
      if (removed > 0) notify();
      return removed;
    },
    replaceRanges: () => ({ status: 'unchanged' as const }),
    setExcerpts: (inputs) => {
      currentExcerpts = inputs.map((inp, i) => toExcerpt(inp, i));
      notify();
      return currentExcerpts.map((e) => e.id);
    },
    setSelection: () => null,
    snapshot: () => cachedSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toCompositeBlockIndex: (excerptId, target) => {
      const ex = currentExcerpts.find((e) => e.id === excerptId);
      if (!ex) return null;
      return typeof target === 'number'
        ? ex.startBlockIndex + target
        : ex.startBlockIndex;
    },
    toCompositePoint: () => null,
    updateExcerpt: (id, patch) => {
      const idx = currentExcerpts.findIndex((e) => e.id === id);
      if (idx === -1) return null;
      const cur = currentExcerpts[idx];
      const readOnly = patch.readOnly ?? cur.readOnly;
      const updated: MultiBufferExcerpt = Object.freeze({
        ...cur,
        meta: patch.meta ?? cur.meta,
        range: patch.range ?? cur.range,
        readOnly,
        writable: !readOnly,
      });
      currentExcerpts = currentExcerpts.map((e, i) =>
        i === idx ? updated : e
      );
      notify();
      return updated;
    },
  };
}
