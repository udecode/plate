'use client';

import {
  type Block,
  decoration,
  definePlugin,
  type DocumentJSON,
  type DOMPart,
  type Editor as CoreEditor,
  elementOf,
  hasEdits,
  HistoryPlugin,
  type NodeJSON,
  type NodeKey,
  type Plugin,
  type Point,
  rangeOf,
  type Reader,
  type Receipt,
  rootsReplace,
  select,
  selectionOf,
  span,
  stateOf,
  valueOf,
} from 'platejs';
import {
  createHistoryCoordinator,
  type HistoryCoordinator,
} from 'platejs/history';
import type { DocSummaryInput } from 'platejs/labs/workspace';
import {
  type BranchDocChangeKind,
  type BranchInboxFileEntry,
  inspectLockedBlockIntegrity,
  type WorkspaceRefactorPlan,
} from 'platejs/labs/workspace/branch-inbox';
import { createEditor, type Editor, widgetView } from 'platejs/react';
import * as React from 'react';

/** One changed document in a workspace branch, as the inbox reviews it. */
export interface BranchInboxDocSnapshot {
  /** Branch head. `null` when the branch deletes the document. */
  readonly after: DocumentJSON | null;
  readonly baseRevision?: string;
  /** Live base. `null` when the branch creates the document. */
  readonly before: DocumentJSON | null;
  readonly changeKind: BranchDocChangeKind;
  readonly cloudSafePrivate?: boolean;
  readonly docId: string;
  readonly headDigest?: string;
  readonly liveRevision?: string;
  readonly locked?: boolean;
  readonly lockedBlockIds?: readonly string[];
  readonly parentChanged?: boolean;
  readonly path: string;
  readonly readOnly?: boolean;
  /** Summary a created document lands with. */
  readonly summary?: DocSummaryInput;
  readonly title: string;
}

/** The part of one document that the composite editor shows. */
export interface BranchExcerpt {
  readonly blockCount: number;
  readonly docId: string;
  readonly id: string;
  /** Whether it shows the whole document, and not only the blocks around the changes. */
  readonly isFull: boolean;
  readonly readOnly: boolean;
  readonly startBlockIndex: number;
}

/** Why an edit in the composite editor was taken back, or why undo cannot change a document. */
export interface BranchExcerptEditRefusal {
  readonly docId?: string;
  readonly reason: 'cross-excerpt-boundary' | 'lens-denied' | 'read-only';
}

export interface CreateBranchInboxMultiBufferOptions {
  readonly plugins?: readonly Plugin[];
  readonly renderExcerptHeader?: (excerpt: BranchExcerpt) => React.ReactNode;
}

export interface BranchInboxMultiBufferSyncInput {
  readonly files: readonly BranchInboxFileEntry[];
  readonly onActiveDocChange?: (docId: string) => void;
  readonly onEditDocs?: (
    updates: Readonly<Record<string, DocumentJSON>>
  ) => void;
  readonly onEditRefused?: (refusal: BranchExcerptEditRefusal) => void;
  readonly readOnly?: boolean;
  readonly snapshots: readonly BranchInboxDocSnapshot[];
  /** Documents that get an excerpt. Defaults to all of them. */
  readonly visibleDocIds?: ReadonlySet<string>;
}

export interface BranchInboxMultiBuffer {
  readonly dispose: () => void;
  readonly editor: Editor;
  readonly excerpts: () => readonly BranchExcerpt[];
  /** Shows the whole document in its excerpt. */
  readonly expand: (docId: string) => void;
  readonly focusDoc: (docId: string, container?: HTMLElement | null) => boolean;
  /** Undo order of the edits here. One step can hold several documents. */
  readonly history: HistoryCoordinator;
  /** Branch head of a document. Null for a private or unknown one. */
  readonly readDocument: (docId: string) => DocumentJSON | null;
  readonly stageRefactor: (plan: WorkspaceRefactorPlan) => readonly string[];
  readonly subscribe: (listener: () => void) => () => void;
  readonly sync: (input: BranchInboxMultiBufferSyncInput) => void;
}

type BlockDiffStatus = 'added' | 'locked' | 'modified';

/** First and last changed block. Null stands for the whole document. */
type ExcerptRange = Readonly<{
  endBlockId: string;
  startBlockId: string;
}> | null;

/** An excerpt with its place in the document, from one block up to another. */
interface PlacedExcerpt extends BranchExcerpt {
  readonly from: number;
  readonly range: ExcerptRange;
  readonly to: number;
}

interface ReviewedDocument {
  readonly diff: ReturnType<typeof diffBranchBlocks>;
  readonly digest: string;
  readonly head: DocumentJSON;
  readonly lockedBlockIds: ReadonlySet<string>;
  readonly readOnly: boolean;
  /** Another number each time the head changes outside of the editor. */
  readonly revision: number;
  readonly snapshot: BranchInboxDocSnapshot;
}

const HEADER_WIDGET = 'branch-inbox-excerpt';
const MERGE_WINDOW_MS = 400;
const EMPTY_BLOCK: NodeJSON = { children: [{ text: '' }], type: 'paragraph' };

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const prop = (value as Record<string, unknown>)[key];
      if (prop !== undefined) out[key] = canonicalizeValue(prop);
    }
    return out;
  }
  return value;
};

const hashCanonicalJson = (input: string): string => {
  let h1 = 0xde_ad_be_ef;
  let h2 = 0x41_c6_ce_57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2_654_435_761);
    h2 = Math.imul(h2 ^ ch, 1_597_334_677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
};

/** Stable canonical digest of a document's content, used to pin reviews. */
export function digestBranchDocument(doc: DocumentJSON | null): string {
  return doc
    ? hashCanonicalJson(JSON.stringify(canonicalizeValue(doc)))
    : 'none';
}

export const isPrivateDoc = (
  snap: BranchInboxDocSnapshot,
  file?: BranchInboxFileEntry
) =>
  snap.cloudSafePrivate === true ||
  file?.cloudSafePrivate === true ||
  file?.violationCode === 'cloud-safe-private';

const blockIdOf = (block: unknown): string | null =>
  typeof block === 'object' &&
  block !== null &&
  'id' in block &&
  typeof block.id === 'string' &&
  block.id.length > 0
    ? block.id
    : null;

const isLockedElement = (
  block: unknown,
  lockedBlockIds: ReadonlySet<string>
): boolean => {
  if (typeof block !== 'object' || block === null) return false;
  if ('locked' in block && block.locked === true) return true;
  const id = blockIdOf(block);
  return id !== null && lockedBlockIds.has(id);
};

export const diffBranchBlocks = (
  before: DocumentJSON | null,
  after: DocumentJSON | null,
  lockedBlockIds: ReadonlySet<string> = new Set()
) => {
  const afterChildren = after?.children ?? [];
  const remaining = new Map<string, number>();
  const beforeIds = new Set<string>();

  for (const block of before?.children ?? []) {
    const serialized = JSON.stringify(canonicalizeValue(block));
    remaining.set(serialized, (remaining.get(serialized) ?? 0) + 1);
    const id = blockIdOf(block);
    if (id) beforeIds.add(id);
  }

  const changedIndices: number[] = [];
  const statusByIndex = new Map<number, BlockDiffStatus>();

  for (const [index, block] of afterChildren.entries()) {
    const serialized = JSON.stringify(canonicalizeValue(block));
    const count = remaining.get(serialized) ?? 0;

    if (count > 0) {
      remaining.set(serialized, count - 1);
      if (isLockedElement(block, lockedBlockIds)) {
        statusByIndex.set(index, 'locked');
      }
      continue;
    }

    const id = blockIdOf(block);
    changedIndices.push(index);
    statusByIndex.set(
      index,
      before === null || (id !== null && !beforeIds.has(id))
        ? 'added'
        : 'modified'
    );
  }

  let removedCount = 0;
  for (const count of remaining.values()) removedCount += count;

  let excerptRange: ExcerptRange = null;
  const firstIdx = changedIndices[0];
  const lastIdx = changedIndices.at(-1);
  if (before !== null && firstIdx !== undefined && lastIdx !== undefined) {
    const coversAll = firstIdx <= 1 && lastIdx >= afterChildren.length - 2;
    const startBlockId = blockIdOf(afterChildren[firstIdx]);
    const endBlockId = blockIdOf(afterChildren[lastIdx]);
    if (!coversAll && startBlockId && endBlockId) {
      excerptRange = { endBlockId, startBlockId };
    }
  }

  const addedCount = changedIndices.length;
  return {
    addedCount,
    excerptRange,
    hunkCount: Math.max(addedCount, removedCount),
    removedCount,
    statusByIndex,
  };
};

const topBlocksOf = (editor: CoreEditor): Block[] => {
  const { doc } = editor;
  return [...doc.nodes(span(0, doc.size()))].flatMap(([key, at]) =>
    doc.resolve(at).length === 0 ? (elementOf(editor, key) ?? []) : []
  );
};

const topIndexOf = (reader: Reader, at: Point | undefined) =>
  at && stateOf(reader).doc.path(at)?.path[0];

/** Finds the changed blocks of a document, with one more block on each side. */
const placeRange = ({ children }: DocumentJSON, range: ExcerptRange) => {
  const indexOf = (id: string | undefined) =>
    children.findIndex((node) => blockIdOf(node) === id);
  const first = indexOf(range?.startBlockId);
  const last = indexOf(range?.endBlockId);
  return range && first !== -1 && last !== -1
    ? {
        from: Math.max(0, Math.min(first, last) - 1),
        to: Math.min(children.length, Math.max(first, last) + 2),
      }
    : { from: 0, to: children.length };
};

/** What differs between two block lists, without what they share at the start and at the end. */
const trimSameBlocks = (
  before: readonly NodeJSON[],
  after: readonly NodeJSON[]
) => {
  const isSame = (i: number, j: number) =>
    JSON.stringify(before[i]) === JSON.stringify(after[j]);
  const shortest = Math.min(before.length, after.length);
  let from = 0;
  while (from < shortest && isSame(from, from)) from += 1;
  let to = before.length;
  let newTo = after.length;
  while (to > from && newTo > from && isSame(to - 1, newTo - 1)) {
    to -= 1;
    newTo -= 1;
  }
  return { from, newTo, to };
};

/**
 * Two documents can use the same block id, and a block can have none. Both get an id that names their excerpt while they
 * are in the composite editor. `toSourceBlock` takes it off again.
 */
const toCompositeBlock = (
  block: NodeJSON,
  excerptId: string,
  index: number,
  usedIds: Set<string>
): NodeJSON => {
  const sourceId = blockIdOf(block);
  const id =
    sourceId && !usedIds.has(sourceId)
      ? sourceId
      : `${excerptId}:${sourceId ?? `#${index}`}`;
  usedIds.add(id);
  return { ...block, id };
};

const toSourceBlock = (block: NodeJSON, excerptId: string): NodeJSON => {
  const id = blockIdOf(block);
  const prefix = `${excerptId}:`;
  if (!id?.startsWith(prefix)) return block;
  const sourceId = id.slice(prefix.length);
  const { id: _id, ...rest } = block;
  return sourceId.startsWith('#') ? rest : { ...rest, id: sourceId };
};

/**
 * Shows the changed parts of all branch documents in one editor. An edit goes back to the document it was made in, and
 * private documents never enter.
 */
export function createBranchInboxMultiBuffer({
  plugins = [],
  renderExcerptHeader,
}: CreateBranchInboxMultiBufferOptions = {}): BranchInboxMultiBuffer {
  const documents = new Map<string, ReviewedDocument>();
  const listeners = new Set<() => void>();
  const history = createHistoryCoordinator({ maxDepth: 100 });
  let input: BranchInboxMultiBufferSyncInput = { files: [], snapshots: [] };
  let excerpts: readonly PlacedExcerpt[] = [];
  let excerptKey = '';
  let activeDocId: string | null = null;
  let revisions = 0;
  let isProjecting = false;
  let disposed = false;

  const getExcerpts = () => excerpts;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const excerptAt = (index: number) =>
    excerpts.find(
      ({ blockCount, startBlockIndex }) =>
        index >= startBlockIndex && index < startBlockIndex + blockCount
    );

  const ExcerptHeader = ({ widget }: { widget: string }) => {
    const excerpt = React.useSyncExternalStore(
      subscribe,
      getExcerpts,
      getExcerpts
    ).find(({ id }) => widget === `${HEADER_WIDGET}:${id}`);
    return excerpt ? renderExcerptHeader?.(excerpt) : null;
  };
  const ExcerptsPlugin = definePlugin({
    key: 'branchInboxExcerpts',
    build: () => [
      widgetView({ component: ExcerptHeader, name: HEADER_WIDGET }),
      decoration({
        pluginKey: 'branchInboxExcerpts',
        nodes: (_, { editor: view }) =>
          topBlocksOf(view).flatMap((block, index) => {
            const excerpt = excerptAt(index);
            if (!excerpt) return [];
            const offset = index - excerpt.startBlockIndex;
            const status = documents
              .get(excerpt.docId)
              ?.diff.statusByIndex.get(excerpt.from + offset);
            const parts: Array<readonly [NodeKey, DOMPart]> = [];
            if (offset === 0) {
              parts.push([
                block.key,
                {
                  at: 0,
                  block: true,
                  key: `${HEADER_WIDGET}:${excerpt.id}`,
                  kind: 'widget',
                },
              ]);
            }
            if (status) {
              parts.push([
                block.key,
                {
                  attrs: { 'data-branch-diff': status },
                  kind: 'node',
                },
              ]);
            }
            return parts;
          }),
        observe: ({ refresh }) => {
          const trigger = () => refresh([]);
          const stop = subscribe(trigger);
          // The first draw can come before the view knows its widgets.
          queueMicrotask(() => {
            if (listeners.has(trigger)) trigger();
          });
          return stop;
        },
      }),
    ],
  });

  const editor = createEditor({
    plugins: [
      // The session refuses edits to locked blocks itself, with a notice.
      ...plugins.filter(
        (plugin) => !('key' in plugin) || plugin.key !== 'lock'
      ),
      HistoryPlugin.configure({ enabled: false }),
      ExcerptsPlugin,
    ],
  });

  /** Lines the excerpts up with the blocks in the editor, and writes the blocks unless they came from there. */
  const project = (isFromEditor = false) => {
    const blocks: NodeJSON[] = [];
    const usedIds = new Set<string>();
    excerpts = excerpts.map((excerpt) => {
      const startBlockIndex = blocks.length;
      const children = documents.get(excerpt.docId)?.head.children ?? [];
      for (const block of children.slice(excerpt.from, excerpt.to)) {
        const index = blocks.length - startBlockIndex;
        blocks.push(toCompositeBlock(block, excerpt.id, index, usedIds));
      }
      return {
        ...excerpt,
        blockCount: blocks.length - startBlockIndex,
        startBlockIndex,
      };
    });
    if (blocks.length === 0) blocks.push(EMPTY_BLOCK);
    if (
      isFromEditor ||
      JSON.stringify(valueOf(editor).children) === JSON.stringify(blocks)
    ) {
      return;
    }
    isProjecting = true;
    try {
      editor.update((tx) => rootsReplace(tx, undefined, blocks), {
        merge: false,
        save: false,
      });
    } finally {
      isProjecting = false;
    }
  };

  const review = ({
    digest,
    head,
    snapshot,
    ...state
  }: Pick<ReviewedDocument, 'head' | 'readOnly' | 'revision' | 'snapshot'> & {
    readonly digest?: string;
  }) => {
    const lockedBlockIds = new Set(snapshot.lockedBlockIds);
    documents.set(snapshot.docId, {
      ...state,
      diff: diffBranchBlocks(snapshot.before, head, lockedBlockIds),
      digest: digest ?? digestBranchDocument(head),
      head,
      lockedBlockIds,
      snapshot,
    });
  };
  const writeHeads = (heads: ReadonlyMap<string, DocumentJSON>) => {
    for (const [docId, head] of heads) {
      const known = documents.get(docId);
      if (known) review({ ...known, digest: undefined, head });
    }
  };
  /** Shows documents that changed outside of the editor. */
  const reproject = (heads: ReadonlyMap<string, unknown>) => {
    excerpts = excerpts.map((excerpt) => {
      const known = heads.has(excerpt.docId) && documents.get(excerpt.docId);
      return known
        ? { ...excerpt, ...placeRange(known.head, excerpt.range) }
        : excerpt;
    });
    project();
  };
  /**
   * Runs an undo step, for all of its documents or for none. A step from before an outside change can never run again. A
   * locked document can open again, so its step waits.
   */
  const replay = (
    heads: ReadonlyMap<string, DocumentJSON>,
    revisionOf: ReadonlyMap<string, number>
  ) => {
    for (const docId of heads.keys()) {
      const known = documents.get(docId);
      if (!known || known.revision !== revisionOf.get(docId)) return 'skipped';
    }
    for (const [docId, head] of heads) {
      const known = documents.get(docId);
      const reason = known?.readOnly
        ? 'read-only'
        : known &&
            !inspectLockedBlockIntegrity(known.head, head, [
              ...known.lockedBlockIds,
            ]).ok
          ? 'lens-denied'
          : null;
      if (reason) {
        input.onEditRefused?.({ docId, reason });
        return 'blocked';
      }
    }
    writeHeads(heads);
    reproject(heads);
    tell();
    input.onEditDocs?.(Object.fromEntries(heads));
    return 'applied';
  };
  /** Takes in new heads of known documents as one undo step. Edits to the same single document can join. */
  const commit = (
    heads: ReadonlyMap<string, DocumentJSON>,
    canJoin: boolean
  ) => {
    const before = new Map<string, DocumentJSON>();
    const revisionOf = new Map<string, number>();
    for (const docId of heads.keys()) {
      const known = documents.get(docId);
      if (!known) continue;
      before.set(docId, known.head);
      revisionOf.set(docId, known.revision);
    }
    writeHeads(heads);
    const docIds = [...heads.keys()];
    history.record({
      // When a step is lost, the older steps of its documents are too.
      footprint: { read: docIds, write: docIds },
      label: `${heads.size} ${heads.size === 1 ? 'doc' : 'docs'}`,
      mergeKey:
        canJoin && heads.size === 1
          ? JSON.stringify([...revisionOf])
          : undefined,
      mergeWindowMs: MERGE_WINDOW_MS,
      redo: () => replay(heads, revisionOf),
      undo: () => replay(before, revisionOf),
    });
  };

  const refuse = (refusal: BranchExcerptEditRefusal) => {
    input.onEditRefused?.(refusal);
    project();
    tell();
  };
  const acceptEdit = (receipt: Receipt) => {
    const before = valueOf(receipt.before).children;
    const after = valueOf(receipt.after).children;
    const { from, newTo, to } = trimSameBlocks(before, after);
    if (excerpts.length === 0 || (from === to && from === newTo)) return;

    // A new block between two excerpts belongs to the one that had the caret.
    const caret = rangeOf(selectionOf(receipt.before))?.focus;
    const near =
      topIndexOf(receipt.before, caret) === from ? from : Math.max(0, from - 1);
    const touched = excerpts.filter((excerpt) =>
      from < to
        ? excerpt.startBlockIndex < to &&
          excerpt.startBlockIndex + excerpt.blockCount > from
        : excerpt === excerptAt(near)
    );
    const delta = after.length - before.length;
    if (touched.length > 1 && delta !== 0) {
      refuse({ reason: 'cross-excerpt-boundary' });
      return;
    }

    const heads = new Map<string, DocumentJSON>();
    for (const excerpt of touched) {
      const { docId, startBlockIndex } = excerpt;
      const known = documents.get(docId);
      if (!known) continue;
      if (excerpt.readOnly) {
        refuse({ docId, reason: 'read-only' });
        return;
      }
      const low = Math.max(from, startBlockIndex);
      const high = Math.min(to, startBlockIndex + excerpt.blockCount);
      const { children } = known.head;
      const start = excerpt.from + low - startBlockIndex;
      const end = start + high - low;
      if (
        children
          .slice(start, end)
          .some((block) => isLockedElement(block, known.lockedBlockIds))
      ) {
        refuse({ docId, reason: 'lens-denied' });
        return;
      }
      heads.set(docId, {
        ...known.head,
        children: [
          ...children.slice(0, start),
          ...after
            .slice(low, high + delta)
            .map((block) => toSourceBlock(block, excerpt.id)),
          ...children.slice(end),
        ],
      });
    }
    if (heads.size === 0) return;
    commit(heads, true);
    excerpts = excerpts.map((excerpt) =>
      heads.has(excerpt.docId)
        ? { ...excerpt, to: excerpt.to + delta }
        : excerpt
    );
    project(true);
    tell();
    input.onEditDocs?.(Object.fromEntries(heads));
  };
  const stopEditor = editor.subscribe((receipt) => {
    if (disposed || isProjecting) return;
    if (hasEdits(receipt)) acceptEdit(receipt);
    const index = topIndexOf(editor, rangeOf(selectionOf(editor))?.focus);
    const docId = index === undefined ? undefined : excerptAt(index)?.docId;
    if (!docId || docId === activeDocId) return;
    activeDocId = docId;
    input.onActiveDocChange?.(docId);
  });

  const sync = (next: BranchInboxMultiBufferSyncInput) => {
    if (disposed) return;
    input = next;
    const fileById = new Map(next.files.map((file) => [file.docId, file]));
    const changed = new Map<string, DocumentJSON>();
    const reviewed = new Set<string>();
    const nextExcerpts: PlacedExcerpt[] = [];

    for (const snapshot of next.snapshots) {
      const { after, docId } = snapshot;
      const file = fileById.get(docId);
      if (!after || isPrivateDoc(snapshot, file)) continue;

      reviewed.add(docId);
      const digest = snapshot.headDigest ?? digestBranchDocument(after);
      const known = documents.get(docId);
      const isKnown = known?.digest === digest;
      const head = isKnown ? known.head : after;
      if (head === after) changed.set(docId, after);
      const readOnly =
        next.readOnly === true ||
        snapshot.readOnly === true ||
        snapshot.locked === true ||
        file?.disposition === 'blocked';
      const revision = isKnown ? known.revision : (revisions += 1);
      review({ digest, head, readOnly, revision, snapshot });

      if (next.visibleDocIds && !next.visibleDocIds.has(docId)) continue;
      const range = documents.get(docId)?.diff.excerptRange ?? null;
      nextExcerpts.push({
        ...placeRange(head, range),
        blockCount: 0,
        docId,
        id: `excerpt:${docId}`,
        isFull: range === null,
        range,
        readOnly,
        startBlockIndex: 0,
      });
    }
    for (const docId of [...documents.keys()]) {
      if (!reviewed.has(docId)) documents.delete(docId);
    }

    const nextKey = JSON.stringify(
      nextExcerpts.map(({ docId, readOnly }) => [
        docId,
        readOnly,
        ...(documents.get(docId)?.lockedBlockIds ?? []),
      ])
    );
    if (nextKey === excerptKey) {
      if (changed.size > 0) reproject(changed);
    } else {
      excerptKey = nextKey;
      excerpts = nextExcerpts;
      project();
    }
    tell();
  };

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopEditor();
      listeners.clear();
      history.destroy();
      documents.clear();
      editor.destroy();
    },
    editor,
    excerpts: getExcerpts,
    expand: (docId) => {
      excerpts = excerpts.map((excerpt) =>
        excerpt.docId === docId
          ? { ...excerpt, isFull: true, range: null }
          : excerpt
      );
      reproject(new Map([[docId, null]]));
      tell();
    },
    focusDoc: (docId, container) => {
      const excerpt = excerpts.find((entry) => entry.docId === docId);
      const block = excerpt && topBlocksOf(editor)[excerpt.startBlockIndex];
      if (disposed || !block || excerpt.blockCount === 0) return false;

      activeDocId = docId;
      container
        ?.querySelector<HTMLElement>(
          `[data-slot="branch-inbox-excerpt-header"][data-doc-id="${CSS.escape(docId)}"]`
        )
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      editor.update(
        (tx) => select(tx, span(block.start, block.start, block.root)),
        { save: false }
      );
      return true;
    },
    history,
    readDocument: (docId) => documents.get(docId)?.head ?? null,
    stageRefactor: (plan) => {
      if (disposed || !plan.ok) return [];
      const planned = plan.docs.filter(({ matchCount }) => matchCount > 0);
      const heads = new Map(
        planned.map(({ docId, nextDocument }) => [
          docId,
          nextDocument as DocumentJSON,
        ])
      );
      const known = new Map(
        [...heads].filter(([docId]) => documents.has(docId))
      );
      if (known.size > 0) {
        commit(known, false);
        reproject(known);
        tell();
      }
      if (heads.size > 0) input.onEditDocs?.(Object.fromEntries(heads));
      return [...heads.keys()];
    },
    subscribe,
    sync,
  };
}
