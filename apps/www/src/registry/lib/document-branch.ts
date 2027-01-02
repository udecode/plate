import {
  createBranch,
  type DocumentJSON,
  type Editor,
  hasRoot,
  type NodeJSON,
  recordDelete,
  recordSet,
  replace,
  rootsCreate,
  rootsDelete,
  span,
  type Transaction,
  valueOf,
  widthOf,
} from 'platejs';
import { diffDocumentBlocks, merge as mergeDocuments } from 'platejs/diff';
import type { DocId, DocSummaryInput } from 'platejs/labs/workspace';

import type { OpenDocuments } from '@/registry/lib/open-documents';

/** A staged document that differs from its live version. */
export interface DocumentBranchChange {
  /** The live document when the branch staged it. */
  readonly base: DocumentJSON;
  readonly head: DocumentJSON;
  readonly live: DocumentJSON;
  /** Whether the live document changed since. */
  readonly parentChanged: boolean;
}

/** What a merge would change in the live documents now. */
export interface DocumentBranchDiff {
  readonly created: ReadonlyMap<
    DocId,
    Readonly<{ head: DocumentJSON; summary?: DocSummaryInput }>
  >;
  readonly deleted: ReadonlyMap<DocId, Omit<DocumentBranchChange, 'head'>>;
  readonly modified: ReadonlyMap<DocId, DocumentBranchChange>;
}

/** Why a staged document cannot go into the live ones. */
export interface DocumentBranchConflict {
  readonly id: DocId;
  /**
   * - `id-taken`: a live document already has the ID of a new one.
   * - `live-changed`: the live document changed since the branch staged it.
   * - `refused`: the document does not accept the change, as when it goes over a locked block.
   */
  readonly reason: 'id-taken' | 'live-changed' | 'refused';
}

interface DocumentBranchConflicts {
  readonly conflicts: readonly DocumentBranchConflict[];
  readonly status: 'conflict';
}

export type DocumentBranchMergeResult =
  | DocumentBranchConflicts
  | Readonly<{
      created: readonly DocId[];
      deleted: readonly DocId[];
      modified: readonly DocId[];
      status: 'merged';
    }>
  | Readonly<{ status: 'unchanged' }>;

export type DocumentBranchRebaseResult =
  | DocumentBranchConflicts
  | Readonly<{ rebased: readonly DocId[]; status: 'rebased' }>;

/**
 * What a rebase does where the branch and the live document changed the same thing. It takes one of them, or stops. A
 * block that is locked in the live document stays as it is there.
 */
export type DocumentBranchRebaseChoice = 'branch' | 'live' | 'stop';

/** Edits to several documents that stay out of the live ones until a merge. */
export interface DocumentBranch {
  /** Stages a new document. Null when a document already has the ID. */
  create(
    document: Readonly<{
      id: DocId;
      summary?: DocSummaryInput;
      value: DocumentJSON;
    }>
  ): Editor | null;
  /** Stages the removal of a document as it is now. */
  delete(id: DocId): void;
  destroy(): void;
  diff(): DocumentBranchDiff;
  /** The staged editor of a document, copied from the live one on the first call. */
  doc(id: DocId): Editor;
  /**
   * Writes the staged documents to the live ones, or only the ones in `ids`. With a conflict in any of them, all live
   * documents stay as they are.
   */
  merge(ids?: ReadonlySet<string>): DocumentBranchMergeResult;
  /**
   * Puts the staged changes of `docs` on top of the live documents that changed since. With a conflict that stops it,
   * all staged documents stay as they are.
   */
  rebase(
    docs: ReadonlyMap<DocId, DocumentBranchRebaseChoice>
  ): Promise<DocumentBranchRebaseResult>;
}

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const stableJson = (value: unknown) =>
  JSON.stringify(value, (_key, part: unknown) =>
    isFields(part)
      ? Object.fromEntries(
          Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : part
  );

const isSame = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

const keysOf = (...parts: ReadonlyArray<object | undefined>) =>
  new Set(parts.flatMap((part) => Object.keys(part ?? {})));

const childrenIn = ({ state: { doc } }: Transaction, root?: string) =>
  doc.slice(span(0, doc.size(root), root)).value.children;

const placeOf = (tx: Transaction, index: number, root?: string) =>
  childrenIn(tx, root)
    .slice(0, index)
    .reduce((at, node) => at + widthOf(tx.state, node), 0);

/** LockPlugin refuses an edit that goes over a locked block, so this replaces only the blocks that differ. */
const writeBlocks = (
  tx: Transaction,
  children: readonly NodeJSON[],
  root?: string
) => {
  const hunks = diffDocumentBlocks(childrenIn(tx, root), children);
  // A moved block is taken out before it comes back in, because its id can only be there once.
  for (const { afterNode, beforeIndex, kind } of [...hunks].reverse()) {
    if (kind === 'added') continue;
    const from = placeOf(tx, beforeIndex, root);
    const to = placeOf(tx, beforeIndex + 1, root);
    replace(tx, from, to, root, afterNode ? [afterNode] : []);
  }
  for (const { afterIndex, afterNode, kind } of hunks) {
    if (kind !== 'added' || !afterNode) continue;
    const at = placeOf(tx, afterIndex, root);
    replace(tx, at, at, root, [afterNode]);
  }
};

const writeDocument =
  (now: DocumentJSON, next: DocumentJSON) => (tx: Transaction) => {
    writeBlocks(tx, next.children);
    for (const name of keysOf(now.roots, next.roots)) {
      const children = next.roots?.[name];
      if (children && hasRoot(tx, name)) writeBlocks(tx, children, name);
      else if (children) rootsCreate(tx, name, children);
      else if (hasRoot(tx, name)) rootsDelete(tx, name);
    }
    for (const collection of keysOf(now.records, next.records)) {
      const before = now.records?.[collection];
      const after = next.records?.[collection];
      for (const id of keysOf(before, after)) {
        const record = after?.[id];
        if (isSame(before?.[id], record)) continue;
        if (record) recordSet(tx, collection, id, record);
        else recordDelete(tx, collection, id);
      }
    }
    if (!isSame(now.meta, next.meta)) {
      tx.step({ kind: 'meta', value: next.meta ?? null });
    }
  };

/** Changes a document to `next`, with its named roots, records and meta. False when the document refuses it. */
export const replaceDocument = (editor: Editor, next: DocumentJSON): boolean =>
  editor.updateResult(writeDocument(valueOf(editor), next), { merge: false })
    .status !== 'refused';

/** Changes the blocks of a document to `children`, and keeps everything else in it. */
export const rewriteDocument = (
  editor: Editor,
  children: readonly NodeJSON[]
): boolean => replaceDocument(editor, { ...valueOf(editor), children });

/** Whether the branch wins where both sides changed the same thing. */
type TakesBranch = () => boolean;

const mergeFields = <T>(
  base: T,
  live: T,
  head: T,
  takesBranch: TakesBranch
): T => {
  if (isSame(base, head) || isSame(live, head)) return live;
  if (isSame(base, live)) return head;
  if (!isFields(live) || !isFields(head)) return takesBranch() ? head : live;
  const before: Fields = isFields(base) ? base : {};
  return Object.fromEntries(
    [...keysOf(live, head)].flatMap((key) => {
      const field = mergeFields(before[key], live[key], head[key], takesBranch);
      return field === undefined ? [] : [[key, field]];
    })
  ) as T;
};

const isLocked = (node: NodeJSON | undefined) =>
  !!node && 'locked' in node && node.locked === true;

/** Keys the blocks of a root by their id, or by their place when they have none. */
const blocksByKey = (nodes: readonly NodeJSON[] = []) => {
  const blocks = new Map<string, NodeJSON>();
  for (const [index, node] of nodes.entries()) {
    const id = 'id' in node ? node.id : null;
    const hasKey = typeof id === 'string' && !blocks.has(id);
    blocks.set(hasKey ? id : `#${index}`, node);
  }
  return blocks;
};

type Blocks = ReturnType<typeof blocksByKey>;

const isReordered = (base: Blocks, side: Blocks) =>
  !isSame(
    [...base.keys()].filter((key) => side.has(key)),
    [...side.keys()].filter((key) => base.has(key))
  );

/**
 * Merges the blocks of one root. `merge` from `platejs/diff` pairs blocks by their place, and a block that one side
 * added would move the edits of the other side to the wrong block. So it only gets two versions of the same block.
 */
const mergeBlocks = async (
  base: Blocks,
  live: Blocks,
  head: Blocks,
  takesBranch: TakesBranch
): Promise<readonly NodeJSON[]> => {
  const isLiveFirst =
    !isReordered(base, head) ||
    (isReordered(base, live) && isReordered(live, head) && !takesBranch());
  const [first, second] = isLiveFirst ? [live, head] : [head, live];
  const order = [...first.keys()];
  let at = 0;
  for (const key of second.keys()) {
    const known = order.indexOf(key);
    if (known === -1) order.splice(at, 0, key);
    at = (known === -1 ? at : known) + 1;
  }

  const blocks: NodeJSON[] = [];
  for (const key of order) {
    const before = base.get(key);
    const current = live.get(key);
    const incoming = head.get(key);
    let block = current;
    if (!isSame(before, incoming) && !isSame(current, incoming)) {
      const isClean = isSame(before, current);
      const merged =
        !isClean && before && current && incoming && !key.startsWith('#')
          ? await mergeDocuments({
              base: { children: [before] },
              current: { children: [current] },
              incoming: { children: [incoming] },
            })
          : null;
      if (isClean) block = incoming;
      else if (merged?.kind === 'ready') [block] = merged.diff.after.children;
      else if (takesBranch() && !isLocked(current)) block = incoming;
    }
    if (block) blocks.push(block);
  }
  return blocks;
};

const mergeChange = async (
  { base, head, live }: DocumentBranchChange,
  choice: DocumentBranchRebaseChoice
) => {
  let hasConflict = false;
  const takesBranch = () => {
    hasConflict = true;
    return choice === 'branch';
  };
  const blocksIn = (pick: (document: DocumentJSON) => typeof base.children) =>
    mergeBlocks(
      blocksByKey(pick(base)),
      blocksByKey(pick(live)),
      blocksByKey(pick(head)),
      takesBranch
    );
  const roots: Record<string, readonly NodeJSON[]> = {};
  for (const name of keysOf(live.roots, head.roots)) {
    const children = await blocksIn(({ roots: named }) => named?.[name] ?? []);
    const hasBase = !!base.roots?.[name];
    const hasLive = !!live.roots?.[name];
    const isKept = hasBase === hasLive ? !!head.roots?.[name] : hasLive;
    if (isKept || children.length > 0) roots[name] = children;
  }
  const records = mergeFields(
    base.records,
    live.records,
    head.records,
    takesBranch
  );
  const meta = mergeFields(base.meta, live.meta, head.meta, takesBranch);
  const next: DocumentJSON = {
    children: await blocksIn(({ children }) => children),
    ...(Object.keys(roots).length > 0 && { roots }),
    ...(records && { records }),
    ...(meta && { meta }),
  };
  return { isStopped: hasConflict && choice === 'stop', next };
};

export function createDocumentBranch(documents: OpenDocuments): DocumentBranch {
  const created = new Map<
    DocId,
    Readonly<{ editor: Editor; summary?: DocSummaryInput }>
  >();
  /** Each document as it was when the branch staged its removal. */
  const deleted = new Map<DocId, DocumentJSON>();
  const staged = new Map<
    DocId,
    Readonly<{ base: DocumentJSON; editor: Editor }>
  >();

  const liveValue = (id: DocId) => {
    const live = documents.open(id);
    return live && valueOf(live);
  };
  const copy = (id: DocId) => {
    const live = documents.open(id);
    if (!live) throw new Error(`Document "${id}" does not exist`);
    const base = valueOf(live);
    return { base, editor: createBranch(live, { initialValue: base }) };
  };
  const stage = (id: DocId) => {
    const copied = copy(id);
    staged.set(id, copied);
    return copied.editor;
  };
  const unstage = (id: DocId) => {
    created.get(id)?.editor.destroy();
    staged.get(id)?.editor.destroy();
    created.delete(id);
    deleted.delete(id);
    staged.delete(id);
  };
  const catalogIds = () => new Set(documents.list().map(({ id }) => id));

  const diff = (): DocumentBranchDiff => {
    const removed = new Map<DocId, Omit<DocumentBranchChange, 'head'>>();
    for (const [id, base] of deleted) {
      const live = liveValue(id);
      if (!live) continue;
      removed.set(id, { base, live, parentChanged: !isSame(base, live) });
    }
    const modified = new Map<DocId, DocumentBranchChange>();
    for (const [id, { base, editor }] of staged) {
      const live = liveValue(id);
      if (!live || deleted.has(id)) continue;
      const head = valueOf(editor);
      if (isSame(base, head) || isSame(live, head)) continue;
      const parentChanged = !isSame(base, live);
      modified.set(id, { base, head, live, parentChanged });
    }
    return {
      created: new Map(
        [...created].map(([id, { editor, summary }]) => [
          id,
          { head: valueOf(editor), summary },
        ])
      ),
      deleted: removed,
      modified,
    };
  };

  return {
    create: ({ id, summary, value }) => {
      if (created.has(id) || catalogIds().has(id)) return null;
      unstage(id);
      const editor = documents.createEditor({ id, value });
      created.set(id, { editor, summary });
      return editor;
    },
    delete: (id) => {
      unstage(id);
      const live = liveValue(id);
      if (live) deleted.set(id, live);
    },
    destroy: () => {
      for (const id of [...created.keys(), ...staged.keys()]) unstage(id);
      deleted.clear();
    },
    diff,
    doc: (id) => (created.get(id) ?? staged.get(id))?.editor ?? stage(id),
    merge: (ids) => {
      const isIn = ([id]: readonly [DocId, unknown]) => !ids || ids.has(id);
      const changes = diff();
      const additions = [...changes.created].filter(isIn);
      const removals = [...changes.deleted].filter(isIn);
      const edits = [...changes.modified].filter(isIn);

      const taken = additions.length > 0 ? catalogIds() : new Set();
      const conflicts: DocumentBranchConflict[] = [];
      for (const [id] of additions) {
        if (taken.has(id)) conflicts.push({ id, reason: 'id-taken' });
      }
      for (const [id, { parentChanged }] of [...removals, ...edits]) {
        if (parentChanged) conflicts.push({ id, reason: 'live-changed' });
      }
      for (const [id, { head, live, parentChanged }] of edits) {
        if (parentChanged) continue;
        if (!documents.open(id)?.can(writeDocument(live, head))) {
          conflicts.push({ id, reason: 'refused' });
        }
      }
      for (const [id, { base, editor }] of [...staged].filter(isIn)) {
        const isGone = !deleted.has(id) && !documents.open(id);
        if (isGone && !isSame(base, valueOf(editor))) {
          conflicts.push({ id, reason: 'live-changed' });
        }
      }
      if (conflicts.length > 0) return { conflicts, status: 'conflict' };

      for (const [id, { head }] of edits) {
        const live = documents.open(id);
        const entry = staged.get(id);
        if (!live || !entry || !replaceDocument(live, head)) {
          throw new Error(`Document "${id}" changed during the merge`);
        }
        staged.set(id, { ...entry, base: head });
      }
      for (const [id, { head, summary }] of additions) {
        unstage(id);
        documents.create({ id, summary, value: head });
      }
      for (const [id] of removals) {
        unstage(id);
        documents.delete(id);
      }
      const idsOf = (entries: ReadonlyArray<readonly [DocId, unknown]>) =>
        entries.map(([id]) => id);
      return additions.length + removals.length + edits.length > 0
        ? {
            created: idsOf(additions),
            deleted: idsOf(removals),
            modified: idsOf(edits),
            status: 'merged',
          }
        : { status: 'unchanged' };
    },
    rebase: async (docs) => {
      for (;;) {
        const changes = diff();
        const merged = await Promise.all(
          [...changes.modified].flatMap(([id, change]) => {
            const choice = docs.get(id);
            return choice && change.parentChanged
              ? [
                  mergeChange(change, choice).then((result) => ({
                    ...result,
                    change,
                    id,
                  })),
                ]
              : [];
          })
        );
        const now = diff();
        // An edit that came in meanwhile is not in what was merged, so the merge runs again with it.
        if (
          merged.some(({ change, id }) => !isSame(now.modified.get(id), change))
        ) {
          continue;
        }

        const removals = [...now.deleted].filter(
          ([id, { parentChanged }]) => parentChanged && docs.has(id)
        );
        const conflicts: DocumentBranchConflict[] = [
          ...removals.flatMap(([id]) => (docs.get(id) === 'stop' ? [id] : [])),
          ...merged.flatMap(({ id, isStopped }) => (isStopped ? [id] : [])),
        ].map((id) => ({ id, reason: 'live-changed' }));
        if (conflicts.length > 0) return { conflicts, status: 'conflict' };

        const copies = merged.map(({ id, next }) => {
          const copied = copy(id);
          if (!replaceDocument(copied.editor, next)) {
            conflicts.push({ id, reason: 'refused' });
          }
          return [id, copied] as const;
        });
        if (conflicts.length > 0) {
          for (const [, { editor }] of copies) editor.destroy();
          return { conflicts, status: 'conflict' };
        }
        for (const [id, copied] of copies) {
          unstage(id);
          staged.set(id, copied);
        }
        // There is nothing to merge in a removal. It now stands for the document as it is live.
        for (const [id, { live }] of removals) deleted.set(id, live);
        return {
          rebased: [...removals, ...copies].map(([id]) => id),
          status: 'rebased',
        };
      }
    },
  };
}
