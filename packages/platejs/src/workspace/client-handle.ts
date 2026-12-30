import {
  contributionFacet,
  createEditor,
  definePlugin,
  type DocumentJSON,
  type Editor,
  hasEdits,
  isElementNode,
  lifecycleFacet,
  type NodeJSON,
  type Plugin,
  provide,
  type Receipt,
  recordDelete,
  recordSet,
  rootsReplace,
  span,
  type Transaction,
  valueOf,
  widthOf,
} from '../core';
import type {
  DocHandle,
  DocHandleSnapshot,
  DocHandleStatus,
  DocSummaryInput,
  WorkspaceCommit,
  WorkspaceDelta,
  WorkspaceDocDelta,
} from './client-types';
import { formatDocUrl } from './documents';
import {
  type DocProjectionSpec,
  defaultDocProjection,
  runDocProjection,
} from './projection';
import type { WorkspaceStore } from './store';
import type { DocId, DocSummary } from './types';
import {
  cloneValue,
  nodeText,
  sameValue,
  type WorkspaceLensLike,
} from './value-utils.internal';

export interface DirtyCheckEntry {
  readonly dirty: boolean;
  readonly live: DocumentJSON;
  readonly saved: DocumentJSON;
}

export interface ReadyWaiter<TEditor> {
  readonly cleanup: () => void;
  readonly reject: (reason?: unknown) => void;
  readonly resolve: (handle: DocHandle<TEditor>) => void;
}

export interface WorkspaceRuntime<TEditor> {
  readonly bumpRev: () => number;
  readonly bumpSeq: () => number;
  readonly detachEditor: (id: DocId) => boolean;
  readonly dirtyCheckCache: Map<DocId, DirtyCheckEntry>;
  readonly dirtyDocs: Set<DocId>;
  readonly editorUnsubs: Map<DocId, () => void>;
  readonly editors: Map<DocId, TEditor>;
  readonly emitCommitAndDelta: (
    commit: WorkspaceCommit,
    delta: WorkspaceDelta
  ) => void;
  readonly getRev: () => number;
  readonly handleLenses: ReadonlyMap<DocId, readonly WorkspaceLensLike[]>;
  readonly handleListeners: Map<DocId, Set<() => void>>;
  readonly notifyHandle: (id: DocId) => void;
  readonly openingDocs: ReadonlySet<DocId>;
  readonly persistedDocs: Map<DocId, DocumentJSON>;
  readonly readyWaiters: Map<DocId, Set<ReadyWaiter<TEditor>>>;
  readonly store: WorkspaceStore;
  readonly summaries: Map<DocId, DocSummary>;
  readonly summaryOverrides: ReadonlyMap<DocId, DocSummaryInput>;
  readonly toSummary: (
    id: DocId,
    input?: DocSummaryInput,
    doc?: DocumentJSON
  ) => DocSummary;
}

type LensWithPlugin = WorkspaceLensLike &
  Readonly<{
    readonly blockParent?: (blocks: readonly NodeJSON[]) => number;
    readonly plugin?: Plugin;
  }>;

export function isPlateEditor(editor: unknown): editor is Editor {
  return (
    Boolean(editor) &&
    typeof editor === 'object' &&
    'state' in (editor as object) &&
    'plugins' in (editor as object) &&
    'update' in (editor as object)
  );
}

export function extractPlainTextFromEditor(editor: Editor): string {
  const { doc } = editor.state;
  const totalSize = doc.size();
  if (totalSize === 0) return '';
  const parts: string[] = [];
  let nextPos = 0;
  for (const [, at, node] of doc.nodes(span(0, totalSize))) {
    if (at.pos < nextPos) continue;
    parts.push(nodeText(node));
    nextPos = at.pos + widthOf(editor.state, node);
  }
  return parts.join('\n');
}

function createAbortError(signal: AbortSignal, fallback: string): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const err = new Error(
    typeof signal.reason === 'string' && signal.reason
      ? signal.reason
      : fallback
  );
  err.name = 'AbortError';
  return err;
}

function applyWorkspaceLens(
  doc: DocumentJSON,
  lens: WorkspaceLensLike
): DocumentJSON {
  if (typeof lens.projectValue === 'function') {
    return lens.projectValue(cloneValue(doc));
  }
  if (typeof lens.project === 'function') {
    const projected = lens.project(cloneValue(doc.children));
    return Array.isArray(projected)
      ? { ...cloneValue(doc), children: projected }
      : (projected as DocumentJSON);
  }
  return cloneValue(doc);
}

function composeWorkspaceLenses(
  first: WorkspaceLensLike | undefined,
  second: WorkspaceLensLike | undefined
): WorkspaceLensLike | undefined {
  if (!first) return second;
  if (!second) return first;
  return {
    isIdentity: Boolean(first.isIdentity && second.isIdentity),
    projectValue: (doc) =>
      applyWorkspaceLens(applyWorkspaceLens(doc, first), second),
    readOnly: Boolean(first.readOnly || second.readOnly),
  };
}

function pruneSyncPlugins(plugins: readonly Plugin[]): readonly Plugin[] {
  return plugins
    .filter((p) => Array.isArray(p) || !('key' in p) || p.key !== 'sync')
    .map((p) => (Array.isArray(p) ? pruneSyncPlugins(p) : p));
}

function emptyFallbackChildren(editor: Editor): readonly NodeJSON[] {
  const { nodes } = editor.state.schema;
  const type = Object.hasOwn(nodes, 'paragraph')
    ? 'paragraph'
    : (Object.entries(nodes).find(([, s]) => !s.inline && !s.void)?.[0] ??
      'paragraph');
  return [{ children: [{ text: '' }], type }];
}

const nodeBlockId = (node: NodeJSON): string | undefined =>
  isElementNode(node) && typeof node.id === 'string' && node.id
    ? node.id
    : undefined;

const compatibleIds = (a: NodeJSON, b: NodeJSON): boolean => {
  const idA = nodeBlockId(a);
  const idB = nodeBlockId(b);
  return idA === undefined || idB === undefined || idA === idB;
};

function locateVisibleBlockIndices(
  base: readonly NodeJSON[],
  projected: readonly NodeJSON[]
): number[] {
  if (projected.length === 0) return [];
  if (
    projected.length === base.length &&
    base.every((node, i) => compatibleIds(node, projected[i]))
  ) {
    return base.map((_, i) => i);
  }
  const indices: number[] = [];
  let from = 0;
  for (const node of projected) {
    const id = nodeBlockId(node);
    const byId =
      id !== undefined
        ? base.findIndex((c, j) => j >= from && nodeBlockId(c) === id)
        : -1;
    const idx =
      byId >= 0
        ? byId
        : base.findIndex((c, j) => j >= from && sameValue(c, node));
    if (idx >= 0) {
      indices.push(idx);
      from = idx + 1;
    }
  }
  return indices;
}

function mergeProjectedChildren(
  base: readonly NodeJSON[],
  prevProjected: readonly NodeJSON[],
  nextView: readonly NodeJSON[]
): readonly NodeJSON[] {
  const visible = locateVisibleBlockIndices(base, prevProjected);
  if (visible.length === 0) return [...base, ...nextView];

  if (
    visible.length === nextView.length &&
    visible.every((idx, s) => compatibleIds(base[idx], nextView[s]))
  ) {
    const out = [...base];
    for (let s = 0; s < visible.length; s += 1) {
      if (!sameValue(nextView[s], prevProjected[s])) {
        out[visible[s]] = nextView[s];
      }
    }
    return out;
  }

  const idToSlot = new Map<string, number>();
  visible.forEach((idx, s) => {
    const id = nodeBlockId(base[idx]);
    if (id !== undefined && !idToSlot.has(id)) idToSlot.set(id, s);
  });

  const claimed = new Set<number>();
  const viewSlot: Array<number | null> = nextView.map((node) => {
    const id = nodeBlockId(node);
    const slot = id !== undefined ? idToSlot.get(id) : undefined;
    if (slot === undefined || claimed.has(slot)) return null;
    claimed.add(slot);
    return slot;
  });
  nextView.forEach((node, v) => {
    if (viewSlot[v] !== null) return;
    const slot = prevProjected.findIndex(
      (prev, s) =>
        s < visible.length && !claimed.has(s) && sameValue(node, prev)
    );
    if (slot !== -1) {
      viewSlot[v] = slot;
      claimed.add(slot);
    }
  });

  const matched = viewSlot.filter((s): s is number => s !== null);
  const monotonic = matched.every((s, i) => i === 0 || s > matched[i - 1]);
  const sorted = [...matched].sort((a, b) => a - b);
  let cursor = 0;
  const beforeFirst: NodeJSON[] = [];
  const slotReplacement = new Map<number, NodeJSON>();
  const afterSlot = new Map<number, NodeJSON[]>();
  let lastSlot: number | null = null;

  viewSlot.forEach((slot, v) => {
    if (slot !== null) {
      const target = monotonic ? slot : sorted[cursor];
      cursor += 1;
      slotReplacement.set(
        target,
        sameValue(nextView[v], prevProjected[slot])
          ? base[visible[slot]]
          : nextView[v]
      );
      lastSlot = target;
    } else if (lastSlot === null) {
      beforeFirst.push(nextView[v]);
    } else {
      const trailing = afterSlot.get(lastSlot) ?? [];
      trailing.push(nextView[v]);
      afterSlot.set(lastSlot, trailing);
    }
  });

  const idxToSlot = new Map(visible.map((idx, s) => [idx, s] as const));
  const firstAnchor =
    visible.find((_, s) => slotReplacement.has(s)) ?? visible[0];
  const merged: NodeJSON[] = [];
  let emittedLeading = false;
  for (let i = 0; i < base.length; i += 1) {
    if (!emittedLeading && i === firstAnchor) {
      merged.push(...beforeFirst);
      emittedLeading = true;
    }
    const slot = idxToSlot.get(i);
    if (slot === undefined) {
      merged.push(base[i]);
      continue;
    }
    const replacement = slotReplacement.get(slot);
    if (replacement !== undefined) merged.push(replacement);
    const trailing = afterSlot.get(slot);
    if (trailing) merged.push(...trailing);
  }
  if (!emittedLeading) merged.push(...beforeFirst);
  return merged;
}

const readRoot = (
  roots: DocumentJSON['roots'],
  name: string
): readonly NodeJSON[] =>
  roots && Object.hasOwn(roots, name) ? roots[name] : [];

function createLensWritebackPlugin(
  baseEditor: Editor,
  combined: WorkspaceLensLike,
  lenses: readonly WorkspaceLensLike[]
): Plugin {
  const hoistLens =
    lenses.length === 1 ? (lenses[0] as LensWithPlugin) : undefined;
  const replaceView = (viewEd: Editor, children: readonly NodeJSON[]) => {
    viewEd.update(
      (tx) => {
        rootsReplace(tx, undefined, children);
      },
      { save: false }
    );
  };

  const syncViewToBase = (viewEd: Editor): void => {
    const nextViewDoc = valueOf(viewEd);
    const baseDoc = valueOf(baseEditor);
    const prevProjected = applyWorkspaceLens(baseDoc, combined);
    const ops: Array<(tx: Transaction) => void> = [];

    const hoistIdx = hoistLens?.blockParent?.(baseDoc.children);
    const hoistCandidate =
      hoistIdx !== undefined ? baseDoc.children[hoistIdx] : undefined;
    const hoistParent =
      hoistCandidate && isElementNode(hoistCandidate)
        ? hoistCandidate
        : undefined;
    if (hoistIdx === undefined || hoistParent) {
      const targetBase = hoistParent ? hoistParent.children : baseDoc.children;
      const merged = mergeProjectedChildren(
        targetBase,
        prevProjected.children,
        nextViewDoc.children
      );
      if (!sameValue(merged, targetBase)) {
        const nextMain = hoistParent
          ? baseDoc.children.map((c, i) =>
              i === hoistIdx ? { ...hoistParent, children: merged } : c
            )
          : merged;
        ops.push((tx) => {
          rootsReplace(tx, undefined, nextMain);
        });
      }
    }

    for (const [name, nextRoot] of Object.entries(nextViewDoc.roots ?? {})) {
      const prevRoot = readRoot(prevProjected.roots, name);
      if (sameValue(nextRoot, prevRoot)) continue;
      const baseRoot = readRoot(baseDoc.roots, name);
      const mergedRoot = mergeProjectedChildren(baseRoot, prevRoot, nextRoot);
      if (!sameValue(mergedRoot, baseRoot)) {
        ops.push((tx) => {
          rootsReplace(tx, name, mergedRoot);
        });
      }
    }

    const prevRecs = prevProjected.records ?? {};
    const nextRecs = nextViewDoc.records ?? {};
    if (!sameValue(nextRecs, prevRecs)) {
      for (const col of new Set([
        ...Object.keys(prevRecs),
        ...Object.keys(nextRecs),
      ])) {
        const prevB = prevRecs[col] ?? {};
        const nextB = nextRecs[col] ?? {};
        for (const id of Object.keys(prevB)) {
          if (!Object.hasOwn(nextB, id)) {
            ops.push((tx) => {
              recordDelete(tx, col, id);
            });
          }
        }
        for (const [id, entry] of Object.entries(nextB)) {
          if (!Object.hasOwn(prevB, id) || !sameValue(prevB[id], entry)) {
            ops.push((tx) => {
              recordSet(tx, col, id, entry);
            });
          }
        }
      }
    }

    if (ops.length === 0) return;

    const committed = baseEditor.update((tx) => {
      for (const op of ops) op(tx);
    });
    if (committed === null) {
      const reverted = applyWorkspaceLens(valueOf(baseEditor), combined);
      replaceView(
        viewEd,
        reverted.children.length > 0
          ? reverted.children
          : emptyFallbackChildren(baseEditor)
      );
    }
  };

  return definePlugin({
    build: () => [
      provide(lifecycleFacet, {
        mount: ({ editor: viewEd }) => {
          let syncing = false;
          const guard = (fn: () => void) => {
            if (syncing) return;
            syncing = true;
            try {
              fn();
            } finally {
              syncing = false;
            }
          };
          const unsubView = viewEd.subscribe((receipt) => {
            if (hasEdits(receipt)) guard(() => syncViewToBase(viewEd));
          });
          const unsubBase = baseEditor.subscribe((receipt) => {
            if (!hasEdits(receipt)) return;
            guard(() => {
              const next = applyWorkspaceLens(valueOf(baseEditor), combined);
              if (
                next.children.length > 0 &&
                !sameValue(next.children, valueOf(viewEd).children)
              ) {
                replaceView(viewEd, next.children);
              }
            });
          });
          return () => {
            unsubView();
            unsubBase();
          };
        },
      }),
    ],
    key: 'workspace-lens-writeback',
  });
}

function projectEditorWithLens<TEditor>(
  baseEditor: TEditor,
  lenses: readonly WorkspaceLensLike[]
): TEditor {
  const combined = lenses.reduce<WorkspaceLensLike | undefined>(
    composeWorkspaceLenses,
    undefined
  );
  if (!combined || combined.isIdentity === true) return baseEditor;

  const rawDoc = readEditorDocumentValue(baseEditor);
  if (!rawDoc) return baseEditor;
  const projectedDoc = applyWorkspaceLens(rawDoc, combined);

  if (isPlateEditor(baseEditor)) {
    const extraPlugins: Plugin[] = lenses.flatMap((l) => {
      const p = (l as LensWithPlugin).plugin;
      return p ? [p] : [];
    });
    const hasBlocks = projectedDoc.children.length > 0;
    const isReadOnly =
      baseEditor.readOnly || combined.readOnly === true || !hasBlocks;
    const initialValue: DocumentJSON = hasBlocks
      ? projectedDoc
      : { ...projectedDoc, children: emptyFallbackChildren(baseEditor) };

    if (!hasBlocks) {
      const emptyExport = cloneValue(projectedDoc);
      extraPlugins.push(
        definePlugin({
          build: () => [
            provide(contributionFacet, {
              id: 'core.exportValue',
              pluginKey: 'workspace-lens-empty-export',
              value: () => cloneValue(emptyExport),
            }),
          ],
          key: 'workspace-lens-empty-export',
        })
      );
    }
    if (!isReadOnly) {
      extraPlugins.push(
        createLensWritebackPlugin(baseEditor, combined, lenses)
      );
    }

    return createEditor({
      id: `${baseEditor.id}:view`,
      initialValue,
      plugins: [...pruneSyncPlugins(baseEditor.plugins.input), ...extraPlugins],
      readOnly: isReadOnly,
      userId: baseEditor.userId,
    }) as unknown as TEditor;
  }

  const candidate = baseEditor as {
    readonly read?: { readonly value?: () => DocumentJSON };
  };
  const readValue = candidate.read?.value;
  if (candidate.read && typeof readValue === 'function') {
    const baseRead = candidate.read;
    return {
      ...baseEditor,
      read: {
        ...baseRead,
        value: () => applyWorkspaceLens(readValue.call(baseRead), combined),
      },
    };
  }
  return baseEditor;
}

export function buildDocSummary(
  docId: DocId,
  rev: number,
  projection: DocProjectionSpec | undefined,
  input?: DocSummaryInput,
  doc?: DocumentJSON
): DocSummary {
  const projected = doc
    ? runDocProjection(projection ?? defaultDocProjection, doc, docId)
    : undefined;
  const bodyText = input?.bodyText ?? projected?.bodyText;
  const collection = input?.collection ?? projected?.collection;
  return {
    aliases: [...(input?.aliases ?? projected?.aliases ?? [])],
    ...(bodyText ? { bodyText } : {}),
    ...(collection ? { collection } : {}),
    docId,
    id: docId,
    links: [...(input?.links ?? projected?.links ?? [])],
    properties: { ...projected?.properties, ...input?.properties },
    summaryRevision: rev,
    tags: [...(input?.tags ?? projected?.tags ?? [])],
    title:
      input?.title && input.title.length > 0
        ? input.title
        : (projected?.title ?? input?.title ?? ''),
    updatedAt: Date.now(),
  };
}

export function readEditorDocumentValue(editor: unknown): DocumentJSON | null {
  if (!editor || typeof editor !== 'object') return null;
  if ('state' in editor) {
    try {
      return valueOf(editor as Editor);
    } catch {
      // Fall through to duck-typed reader objects.
    }
  }
  const candidate = editor as {
    readonly read?: { readonly value?: () => DocumentJSON };
  };
  return typeof candidate.read?.value === 'function'
    ? candidate.read.value()
    : null;
}

type CommitMeta = Readonly<{
  readonly author?: string;
  readonly origin?: string;
  readonly txid?: string;
}>;

function subscribeEditorCommits(
  editor: unknown,
  listener: (docChanged: boolean, meta?: CommitMeta) => void
): (() => void) | null {
  if (!editor || typeof editor !== 'object') return null;
  type ReceiptLike = {
    readonly change?: {
      readonly actor?: string;
      readonly origin?: string;
      readonly tags?: readonly string[];
    };
    readonly changes?: readonly unknown[];
    readonly docChanged?: boolean;
    readonly meta?: CommitMeta;
  };
  const candidate = editor as {
    readonly subscribe?: (cb: (commit?: ReceiptLike) => void) => () => void;
  };
  if (typeof candidate.subscribe !== 'function') return null;
  return candidate.subscribe((receipt) => {
    if (!receipt) {
      listener(true);
      return;
    }
    if ('changes' in receipt && Array.isArray(receipt.changes)) {
      const txTag = receipt.change?.tags?.find((t) => t.startsWith('txid:'));
      listener(hasEdits(receipt as Receipt), {
        ...(receipt.change?.actor ? { author: receipt.change.actor } : {}),
        ...(receipt.change?.origin ? { origin: receipt.change.origin } : {}),
        ...(txTag ? { txid: txTag.slice('txid:'.length) } : {}),
      });
      return;
    }
    listener(receipt.docChanged !== false, receipt.meta);
  });
}

export function bindWorkspaceEditor<TEditor>(
  docId: DocId,
  ed: TEditor,
  rt: WorkspaceRuntime<TEditor>
): void {
  rt.detachEditor(docId);
  rt.editors.set(docId, ed);
  const unsub = subscribeEditorCommits(ed, (docChanged, meta) => {
    if (!docChanged || rt.editors.get(docId) !== ed) return;
    // Mark dirty without serializing doc.toJSON() on every keystroke; flush() persists lazily.
    rt.dirtyDocs.add(docId);
    const prevSummary = rt.summaries.get(docId);
    const rev = rt.bumpRev();
    const seq = rt.bumpSeq();
    const summary =
      prevSummary ?? rt.toSummary(docId, rt.summaryOverrides.get(docId));
    if (!prevSummary) rt.summaries.set(docId, summary);
    const optMeta = {
      ...(typeof meta?.author === 'string' ? { author: meta.author } : {}),
      ...(typeof meta?.origin === 'string' ? { origin: meta.origin } : {}),
      ...(typeof meta?.txid === 'string' ? { txid: meta.txid } : {}),
    };
    const ids = Object.freeze([docId]);
    const empty = Object.freeze([]);
    rt.emitCommitAndDelta(
      Object.freeze({
        ...optMeta,
        added: empty,
        changed: ids,
        removed: empty,
        revision: rev,
        revoked: empty,
        updated: ids,
      }),
      Object.freeze({
        ...optMeta,
        deltaSeq: seq,
        entries: Object.freeze([
          Object.freeze({
            bodyChanged: true,
            docId,
            kind: 'upsert' as const,
            recordDelta: Object.freeze({ kind: 'unchanged' as const }),
            summary,
            summaryChanged: false,
          }),
        ]),
        grantGeneration: 0,
        revision: rev,
      })
    );
    rt.notifyHandle(docId);
  });
  if (unsub) rt.editorUnsubs.set(docId, unsub);
}

function readSavedDoc<TEditor>(
  docId: DocId,
  rt: WorkspaceRuntime<TEditor>
): DocumentJSON | undefined {
  return (
    rt.persistedDocs.get(docId) ??
    rt.store.getDocument(docId)?.session.state.doc.toJSON()
  );
}

function isWorkspaceDocDirty<TEditor>(
  docId: DocId,
  rt: WorkspaceRuntime<TEditor>
): boolean {
  if (rt.dirtyDocs.has(docId)) return true;
  const ed = rt.editors.get(docId);
  if (!ed || rt.editorUnsubs.has(docId)) return false;
  const live = readEditorDocumentValue(ed);
  const saved = readSavedDoc(docId, rt);
  if (!live || !saved || live === saved) return false;
  const cached = rt.dirtyCheckCache.get(docId);
  if (cached && cached.live === live && cached.saved === saved) {
    return cached.dirty;
  }
  const dirty = !sameValue(live, saved);
  rt.dirtyCheckCache.set(docId, { dirty, live, saved });
  return dirty;
}

export function flushWorkspaceDocs<TEditor>(
  rt: WorkspaceRuntime<TEditor>
): Promise<void> {
  const toFlush = new Set<DocId>(rt.dirtyDocs);
  for (const [docId, ed] of rt.editors) {
    if (toFlush.has(docId) || rt.editorUnsubs.has(docId)) continue;
    const live = readEditorDocumentValue(ed);
    const saved = readSavedDoc(docId, rt);
    if (live && (!saved || !sameValue(live, saved))) toFlush.add(docId);
  }
  if (toFlush.size === 0) return Promise.resolve();

  const updatedIds: DocId[] = [];
  const deltaEntries: WorkspaceDocDelta[] = [];

  for (const docId of toFlush) {
    const ed = rt.editors.get(docId);
    rt.dirtyDocs.delete(docId);
    rt.dirtyCheckCache.delete(docId);
    const live = ed ? readEditorDocumentValue(ed) : null;
    if (!live) continue;
    const cloned = cloneValue(live);
    rt.persistedDocs.set(docId, cloned);
    const prevSummary = rt.summaries.get(docId);
    rt.bumpRev();
    const nextSummary = rt.toSummary(
      docId,
      rt.summaryOverrides.get(docId),
      cloned
    );
    rt.summaries.set(docId, nextSummary);
    rt.store.putDocument(docId, cloned, nextSummary.title);
    updatedIds.push(docId);
    deltaEntries.push({
      bodyChanged: true,
      docId,
      kind: 'upsert',
      recordDelta: { kind: 'replace' },
      summary: nextSummary,
      summaryChanged: !sameValue(prevSummary, nextSummary),
    });
    rt.notifyHandle(docId);
  }

  if (updatedIds.length > 0) {
    rt.emitCommitAndDelta(
      {
        added: [],
        changed: updatedIds,
        removed: [],
        revision: rt.getRev(),
        revoked: [],
        updated: updatedIds,
      },
      {
        deltaSeq: rt.bumpSeq(),
        entries: deltaEntries,
        grantGeneration: 0,
      }
    );
  }
  return Promise.resolve();
}

export function createDocHandle<TEditor>(
  docId: DocId,
  rt: WorkspaceRuntime<TEditor>
): DocHandle<TEditor> {
  let retainCount = 0;
  let cachedSnapshot: DocHandleSnapshot<TEditor> | null = null;
  let cachedDirty = false;

  const getStatus = (): DocHandleStatus =>
    rt.editors.has(docId) && rt.summaries.has(docId)
      ? 'ready'
      : rt.openingDocs.has(docId)
        ? 'opening'
        : 'idle';

  const readSnapshot = (): DocHandleSnapshot<TEditor> => {
    const ed = rt.editors.get(docId) ?? null;
    const sum = rt.summaries.get(docId) ?? null;
    const dirty = isWorkspaceDocDirty(docId, rt);
    const status = getStatus();
    const nextEditor = status === 'ready' ? ed : null;
    if (
      cachedSnapshot &&
      cachedSnapshot.status === status &&
      cachedSnapshot.editor === nextEditor &&
      cachedSnapshot.summary === sum &&
      cachedDirty === dirty
    ) {
      return cachedSnapshot;
    }
    cachedDirty = dirty;
    cachedSnapshot = Object.freeze(
      status === 'ready' && ed && sum
        ? { editor: ed, status: 'ready' as const, summary: sum }
        : status === 'opening'
          ? { editor: null, status: 'opening' as const, summary: sum }
          : { editor: null, status: 'idle' as const, summary: sum }
    );
    return cachedSnapshot;
  };

  const handle: DocHandle<TEditor> = {
    editor: () => rt.editors.get(docId) ?? null,
    id: docId,
    isDirty: () => isWorkspaceDocDirty(docId, rt),
    isRetained: () => retainCount > 0,
    retain: () => {
      retainCount += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        retainCount = Math.max(0, retainCount - 1);
      };
    },
    snapshot: readSnapshot,
    status: getStatus,
    subscribe: (listener) => {
      const set = rt.handleListeners.get(docId) ?? new Set<() => void>();
      rt.handleListeners.set(docId, set);
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) rt.handleListeners.delete(docId);
      };
    },
    summary: () => rt.summaries.get(docId) ?? null,
    url: formatDocUrl(docId),
    view: (lens) => {
      const baseEditor = rt.editors.get(docId) ?? null;
      if (!baseEditor) return null;
      const activeLenses = [...(rt.handleLenses.get(docId) ?? [])];
      if (lens) activeLenses.push(lens);
      return activeLenses.length === 0
        ? baseEditor
        : projectEditorWithLens(baseEditor, activeLenses);
    },
    whenReady: (waitOptions) => {
      if (getStatus() === 'ready' && rt.editors.get(docId) !== undefined) {
        return Promise.resolve(handle);
      }
      const signal = waitOptions?.signal;
      if (signal?.aborted) {
        return Promise.reject(
          createAbortError(signal, 'DocHandle.whenReady aborted.')
        );
      }
      return new Promise<DocHandle<TEditor>>((resolve, reject) => {
        const waiters =
          rt.readyWaiters.get(docId) ?? new Set<ReadyWaiter<TEditor>>();
        rt.readyWaiters.set(docId, waiters);
        const onAbort = () => {
          waiter.cleanup();
          waiters.delete(waiter);
          if (waiters.size === 0) rt.readyWaiters.delete(docId);
          reject(
            signal
              ? createAbortError(signal, 'DocHandle.whenReady aborted.')
              : new Error('DocHandle.whenReady aborted.')
          );
        };
        const waiter: ReadyWaiter<TEditor> = {
          cleanup: () => signal?.removeEventListener('abort', onAbort),
          reject,
          resolve,
        };
        waiters.add(waiter);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };

  return handle;
}
