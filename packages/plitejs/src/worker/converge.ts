import { canonicalDocumentDigest } from '../core/canonical-digest';
import {
  DocumentChange,
  documentChangeBetween,
} from '../core/change/document-change';
import { jsonEqual } from '../core/change/json';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../core/change/tokens';
import { gridSchemaSpecOf } from '../core/change/v4/grid';
import type { V4Place, V4Step } from '../core/change/v4/types';
import { cloneValue } from '../core/clone';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { getEditorSessionRecords, getOwnerStore } from '../core/owner-store';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import { clearSnapshotCache } from '../core/projection-index';
import {
  getValueRecords,
  recordStoreToJson,
  withValueRecords,
} from '../core/record-store';
import {
  createSelectionBookmark,
  mapSelectionBookmark,
  resolveSelectionBookmark,
  type SelectionBookmark,
} from '../core/selection-bookmark';
import {
  applyDocumentChange,
  applyUnnamedDocumentChange,
} from '../core/transaction-step';
import { REMOTE_SNAPSHOT_UPDATE, REMOTE_UPDATE } from '../core/update-policy';
import type { Editor, EditorDocumentValue } from '../interfaces/editor';
import type { EditorSelection } from '../interfaces/selection';
import {
  documentOf,
  sameDocument,
  setValuedIn,
  SYNC_REBASE,
  type SyncRebaseOptions,
} from '../sync/wire/protocol';
import type {
  RemoteSelectionPayload,
  RemoteSessionRecordOp,
  RemoteSessionRecordSnapshot,
} from './types';

type RemintRepairResult = Readonly<{
  change: DocumentChange;
  idMap: ReadonlyMap<string, string>;
}>;

const remapJsonNodeIds = (
  node: JsonNode,
  mapId: (id: string) => string
): JsonNode => {
  if (!isElementNode(node)) return node;

  const nextId = typeof node.id === 'string' ? mapId(node.id) : node.id;
  const nextChildren = node.children.map((child) =>
    remapJsonNodeIds(child, mapId)
  );

  if (
    nextId === node.id &&
    nextChildren.every((child, index) => child === node.children[index])
  ) {
    return node;
  }

  return {
    ...node,
    ...(nextId === undefined ? {} : { id: nextId }),
    children: nextChildren,
  };
};

/**
 * Remap element IDs across a canonical `JsonEditorValue` (primary and named
 * roots) while preserving `RecordStore` metadata.
 *
 * @internal
 */
export const remapDocumentElementIds = (
  doc: JsonEditorValue,
  idMap: ReadonlyMap<string, string>
): JsonEditorValue => {
  if (idMap.size === 0) return doc;
  const mapId = (id: string): string => idMap.get(id) ?? id;
  let changed = false;

  const nextChildren = doc.children.map((child) => {
    const next = remapJsonNodeIds(child, mapId) as JsonElementNode;

    if (next !== child) changed = true;

    return next;
  });

  let nextRoots: Readonly<Record<string, readonly JsonNode[]>> | undefined =
    doc.roots;

  if (doc.roots) {
    const mappedRoots: Record<string, readonly JsonNode[]> = {};
    let rootsChanged = false;

    for (const [rootKey, children] of Object.entries(doc.roots)) {
      const mapped = children.map((child) => {
        const next = remapJsonNodeIds(child, mapId);

        if (next !== child) rootsChanged = true;

        return next;
      });

      mappedRoots[rootKey] = mapped;
    }
    if (rootsChanged) {
      changed = true;
      nextRoots = mappedRoots;
    }
  }

  if (!changed) return doc;

  return withValueRecords(
    {
      ...doc,
      children: nextChildren,
      ...(nextRoots === undefined ? {} : { roots: nextRoots }),
    },
    getValueRecords(doc)
  );
};

const mapChangeStepElementIds = (
  change: DocumentChange,
  mapRefId: (id: string) => string,
  mapIntroducedId: (id: string) => string
): DocumentChange => {
  const json = change.toJSON();

  if (!json.steps || json.steps.length === 0) return change;

  const remapPlace = (place: V4Place): V4Place => {
    if (!('id' in place)) return place;
    const nextId = mapRefId(place.id);

    return nextId === place.id ? place : { ...place, id: nextId };
  };

  let changed = false;
  const nextSteps: V4Step[] = json.steps.map((step): V4Step => {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        const target = mapRefId(step.target);

        if (target === step.target) return step;
        changed = true;

        return { ...step, target };
      }
      case 'insert_node': {
        const node = remapJsonNodeIds(
          step.node,
          mapIntroducedId
        ) as JsonElementNode;
        const to = remapPlace(step.to);

        if (node === step.node && to === step.to) return step;
        changed = true;

        return { ...step, node, to };
      }
      case 'remove_node':
      case 'set_props': {
        const id = mapRefId(step.id);

        if (id === step.id) return step;
        changed = true;

        return { ...step, id };
      }
      case 'move_node': {
        const id = mapRefId(step.id);
        const to = remapPlace(step.to);

        if (id === step.id && to === step.to) return step;
        changed = true;

        return { ...step, id, to };
      }
      case 'split_node': {
        const id = mapRefId(step.id);
        const newId = mapIntroducedId(step.newId);

        if (id === step.id && newId === step.newId) return step;
        changed = true;

        return { ...step, id, newId };
      }
      case 'join_nodes': {
        const source = mapRefId(step.source);
        const target = mapRefId(step.target);

        if (source === step.source && target === step.target) return step;
        changed = true;

        return { ...step, source, target };
      }
      case 'wrap_inline': {
        const node = remapJsonNodeIds(
          step.node,
          mapIntroducedId
        ) as JsonElementNode;
        const target = mapRefId(step.target);

        if (node === step.node && target === step.target) return step;
        changed = true;

        return { ...step, node, target };
      }
      case 'unwrap_inline': {
        const id = mapRefId(step.id);
        const parent = mapRefId(step.parent);

        if (id === step.id && parent === step.parent) return step;
        changed = true;

        return { ...step, id, parent };
      }
      default: {
        return step;
      }
    }
  });

  if (!changed) return change;

  return DocumentChange.fromJSON({
    ...json,
    steps: nextSteps,
  });
};

/**
 * Check whether a `DocumentChange` introduces any canonicalizer `repair.*` IDs.
 *
 * @internal
 */
export const changeIntroducesRepairId = (change: DocumentChange): boolean => {
  const json = change.toJSON();

  if (!json.steps || json.steps.length === 0) return false;

  const nodeHasRepairId = (node: JsonNode): boolean => {
    if (!isElementNode(node)) return false;
    if (typeof node.id === 'string' && node.id.startsWith('repair.')) {
      return true;
    }

    return node.children.some(nodeHasRepairId);
  };

  for (const step of json.steps) {
    if (step.op === 'split_node' && step.newId.startsWith('repair.')) {
      return true;
    }
    if (
      (step.op === 'insert_node' || step.op === 'wrap_inline') &&
      nodeHasRepairId(step.node)
    ) {
      return true;
    }
  }

  return false;
};

/**
 * Remap element IDs across an existing `DocumentChange` using an established
 * `oldId -> newId` map (used to propagate `repair.*` remints through queued
 * tail edits).
 *
 * @internal
 */
export const remapChangeElementIds = (
  change: DocumentChange,
  idMap: ReadonlyMap<string, string>
): DocumentChange => {
  if (idMap.size === 0) return change;
  const mapId = (id: string): string => idMap.get(id) ?? id;

  return mapChangeStepElementIds(change, mapId, mapId);
};

/**
 * Remap any element IDs referenced inside a `SelectionBookmark`.
 *
 * @internal
 */
export const remapSelectionBookmarkIds = (
  bookmark: SelectionBookmark,
  idMap: ReadonlyMap<string, string>
): SelectionBookmark => {
  if (idMap.size === 0) return bookmark;
  const mapId = (id: string): string => idMap.get(id) ?? id;
  const remapTarget = <T extends Readonly<{ elementId?: string }>>(
    target: T
  ): T =>
    typeof target.elementId === 'string' && idMap.has(target.elementId)
      ? { ...target, elementId: mapId(target.elementId) }
      : target;

  switch (bookmark.kind) {
    case 'text': {
      return {
        ...bookmark,
        anchor: remapTarget(bookmark.anchor),
        focus: remapTarget(bookmark.focus),
      };
    }
    case 'node': {
      return {
        ...bookmark,
        anchor: remapTarget(bookmark.anchor),
        focus: remapTarget(bookmark.focus),
        nodes: bookmark.nodes.map(
          remapTarget
        ) as unknown as typeof bookmark.nodes,
      };
    }
    case 'multi-range': {
      return {
        ...bookmark,
        ranges: bookmark.ranges.map((range) => ({
          ...range,
          anchor: remapTarget(range.anchor),
          focus: remapTarget(range.focus),
        })) as unknown as typeof bookmark.ranges,
      };
    }
    case 'grid': {
      return {
        ...bookmark,
        anchorCell: remapTarget(bookmark.anchorCell),
        focusCell: remapTarget(bookmark.focusCell),
      };
    }
    default: {
      return bookmark;
    }
  }
};

/** @internal */
export type HistoryStep = Readonly<{
  baseDoc: JsonEditorValue;
  change: DocumentChange;
  revision: number;
}>;

/** @internal */
export const rebaseOptionsFor = (
  editor: Editor<any, any>
): SyncRebaseOptions => ({
  ...SYNC_REBASE,
  gridSpec: gridSchemaSpecOf(getCompiledEditorSchema(editor)),
  isSetValued: setValuedIn(editor),
});

/** @internal */
export const digestOfDocument = (value: JsonEditorValue): string =>
  canonicalDocumentDigest(documentOf(value));

/**
 * Remint canonicalizer `repair.*` IDs introduced in an unsent pending change
 * so rebased tail batches never collide on deterministic repair IDs.
 *
 * @internal
 */
export const remintRepairIds = (
  change: DocumentChange,
  mint: () => string
): RemintRepairResult => {
  const renamed = new Map<string, string>();
  const mapId = (id: string): string => renamed.get(id) ?? id;
  const maybeRemint = (id: string): string => {
    if (!id.startsWith('repair.')) return id;

    let next = renamed.get(id);

    if (!next) {
      next = mint();
      renamed.set(id, next);
    }

    return next;
  };

  const reminted = mapChangeStepElementIds(change, mapId, maybeRemint);

  return { change: reminted, idMap: renamed };
};

/** @internal */
export const setSelectionOnOwner = (
  owner: Editor,
  selection: EditorSelection | null,
  policy:
    | typeof REMOTE_SNAPSHOT_UPDATE
    | typeof REMOTE_UPDATE
    | Readonly<{ tags: readonly ['history-skip'] }>
) => {
  owner.update(policy, (tx) => {
    tx.selection.set(selection);
  });
};

const restoreMappedSelection = (
  editor: Editor<any, any>,
  owner: Editor,
  bookmark: SelectionBookmark,
  change: DocumentChange,
  base: JsonEditorValue,
  policy: typeof REMOTE_SNAPSHOT_UPDATE | typeof REMOTE_UPDATE,
  suppress: <T>(fn: () => T) => T
) => {
  const mapped = change.empty
    ? bookmark
    : mapSelectionBookmark(bookmark, change, {
        base: base as EditorDocumentValue,
      });
  const resolved = mapped ? resolveSelectionBookmark(editor, mapped) : null;

  if (resolved && !jsonEqual(editor.read.selection.value(), resolved)) {
    suppress(() => {
      setSelectionOnOwner(owner, resolved, policy);
    });
  }
};

/**
 * Map a pending `RemoteSelectionPayload` across a rebased peer/correction step
 * so queued submissions carry post-rebase coordinates matching their updated
 * `baseRevision`.
 *
 * @internal
 */
export const remapSelectionPayload = (
  payload: RemoteSelectionPayload | null | undefined,
  change: DocumentChange,
  baseDoc: JsonEditorValue,
  afterDoc: JsonEditorValue
): RemoteSelectionPayload | null | undefined => {
  if (
    payload === undefined ||
    payload === null ||
    payload.selection === null ||
    payload.bookmark === null ||
    change.empty
  ) {
    return payload;
  }

  const mapped = mapSelectionBookmark(payload.bookmark, change, {
    base: baseDoc as EditorDocumentValue,
  });

  if (!mapped) {
    return { bookmark: null, selection: null };
  }

  const targetDoc = afterDoc as EditorDocumentValue;
  const resolved = resolveSelectionBookmark(targetDoc, mapped);

  return resolved
    ? {
        bookmark: createSelectionBookmark(targetDoc, resolved),
        selection: cloneValue(resolved),
      }
    : { bookmark: null, selection: null };
};

/**
 * Apply an authoritative remote change to a mirror `Editor` inside a suppressed
 * `REMOTE_UPDATE` transaction, returning whether the mirror kept the change
 * exact or rewrote it.
 *
 * @internal
 */
export const applyRemoteChangeToEditor = (
  editor: Editor<any, any>,
  change: DocumentChange,
  suppress: <T>(fn: () => T) => T,
  options: Readonly<{
    diffed?: boolean;
    policy?: typeof REMOTE_SNAPSHOT_UPDATE | typeof REMOTE_UPDATE;
  }> = {}
): 'exact' | 'rewritten' => {
  if (change.empty) return 'exact';

  const policy = options.policy ?? REMOTE_UPDATE;
  const owner = getEditorRuntimeOwner(editor);
  const beforeVersion = editor.read.runtime.snapshot().version;
  const bookmarkBefore = createSelectionBookmark(editor);
  const baseBefore = documentOf(editor.read.value());

  suppress(() => {
    owner.update(policy, () => {
      if (options.diffed) {
        applyDocumentChange(owner, change);
      } else {
        applyUnnamedDocumentChange(owner, change);
      }
    });
  });

  // Evaluate exact vs rewritten BEFORE any separate selection-restore commit
  // so restoring non-text selections never bumps version past beforeVersion + 1.
  const afterCommit = editor.read.lastCommit();
  const outcome: 'exact' | 'rewritten' =
    afterCommit !== null &&
    afterCommit.version === beforeVersion + 1 &&
    jsonEqual(afterCommit.changes.toJSON(), change.toJSON())
      ? 'exact'
      : 'rewritten';

  // Restore mapped non-text selections (#23 node/multi-range/grid) if needed.
  if (bookmarkBefore && bookmarkBefore.kind !== 'text') {
    restoreMappedSelection(
      editor,
      owner,
      bookmarkBefore,
      change,
      baseBefore,
      policy,
      suppress
    );
  }

  return outcome;
};

/**
 * Converge a mirror `Editor` to an exact target document (including
 * `history: 'retain'` records and `V4_RECORD_META_SET` metadata so rejected
 * `PN-Counter` / `OR-Set` writes leave zero stray CRDT metadata).
 *
 * @internal
 */
export const convergeEditorToDocument = (
  editor: Editor<any, any>,
  targetDoc: JsonEditorValue,
  suppress: <T>(fn: () => T) => T,
  options: Readonly<{ snapshot?: boolean }> = {}
): 'exact' | 'rewritten' => {
  const owner = getEditorRuntimeOwner(editor);
  const current = documentOf(editor.read.value());
  const targetRecords = getValueRecords(targetDoc);
  const target = withValueRecords({ ...documentOf(targetDoc) }, targetRecords);

  if (sameDocument(current, target)) {
    // Still ensure internal record-meta matches byte-for-byte.
    const currentDigest = digestOfDocument(current);
    const targetDigest = digestOfDocument(target);

    if (currentDigest === targetDigest) return 'exact';
  }

  const diff = documentChangeBetween(current, target, {
    isSetValued: setValuedIn(editor),
  });
  const policy = options.snapshot ? REMOTE_SNAPSHOT_UPDATE : REMOTE_UPDATE;
  const bookmarkBefore = createSelectionBookmark(editor);

  suppress(() => {
    if (!diff.empty) {
      owner.update(policy, () => {
        applyDocumentChange(owner, diff);
      });
    }

    // Restore exact RecordStore (including V4_RECORD_META_SET and history: 'retain')
    // if CRDT rollback left residual write IDs in record-meta.
    const afterDoc = documentOf(editor.read.value());

    if (digestOfDocument(afterDoc) !== digestOfDocument(target)) {
      const store = getOwnerStore(owner);

      store.records = targetRecords;
      clearSnapshotCache(owner);
      const lastCommit = editor.read.lastCommit();

      if (lastCommit) {
        store.indexRuntime?.onCommit(lastCommit);
      }
    }
  });

  if (bookmarkBefore) {
    restoreMappedSelection(
      editor,
      owner,
      bookmarkBefore,
      diff,
      current,
      policy,
      suppress
    );
  }

  const finalDoc = documentOf(editor.read.value());

  return digestOfDocument(finalDoc) === digestOfDocument(target)
    ? 'exact'
    : 'rewritten';
};

/** @internal */
export const extractSessionRecordSnapshot = (
  editor: Editor<any, any>
): RemoteSessionRecordSnapshot => {
  const store = getEditorSessionRecords(getEditorRuntimeOwner(editor));

  return recordStoreToJson(store) as RemoteSessionRecordSnapshot;
};

/** @internal */
export const diffSessionRecordSnapshots = (
  before: RemoteSessionRecordSnapshot,
  after: RemoteSessionRecordSnapshot
): readonly RemoteSessionRecordOp[] => {
  const ops: RemoteSessionRecordOp[] = [];
  const allSets = new Set([...Object.keys(before), ...Object.keys(after)]);

  for (const recordSet of allSets) {
    const beforeSet = before[recordSet];
    const afterSet = after[recordSet];
    const ids = new Set([
      ...(beforeSet ? Object.keys(beforeSet) : []),
      ...(afterSet ? Object.keys(afterSet) : []),
    ]);

    for (const id of ids) {
      const prev = beforeSet?.[id];
      const next = afterSet?.[id];

      if (next === undefined) {
        if (prev !== undefined) {
          ops.push({ action: 'drop', id, recordSet });
        }
      } else if (prev === undefined || !jsonEqual(prev, next)) {
        ops.push({
          action: 'put',
          id,
          recordSet,
          value: cloneValue(next),
        });
      }
    }
  }

  return ops;
};

/** @internal */
export const applySessionRecordOpsToEditor = (
  editor: Editor<any, any>,
  ops: readonly RemoteSessionRecordOp[],
  suppress: <T>(fn: () => T) => T
): void => {
  if (ops.length === 0) return;

  const owner = getEditorRuntimeOwner(editor);
  const compiledSets = getCompiledEditorSchema(editor).recordSets;
  const applicable = ops.filter(
    (op) => compiledSets.get(op.recordSet)?.scope === 'session'
  );

  if (applicable.length === 0) return;

  suppress(() => {
    owner.update(REMOTE_UPDATE, (tx) => {
      for (const op of applicable) {
        if (op.action === 'drop') {
          if (editor.read.records.get(op.recordSet, op.id) !== undefined) {
            tx.records.drop(op.recordSet, op.id);
          }
        } else {
          // Drop-before-put avoids EditorRecordConflictError on mutable:false session sets.
          if (editor.read.records.get(op.recordSet, op.id) !== undefined) {
            tx.records.drop(op.recordSet, op.id);
          }
          tx.records.put(op.recordSet, op.id, cloneValue(op.value));
        }
      }
    });
  });
};

/** @internal */
export const replaceSessionRecordsOnEditor = (
  editor: Editor<any, any>,
  snapshot: RemoteSessionRecordSnapshot,
  suppress: <T>(fn: () => T) => T
): void => {
  const current = extractSessionRecordSnapshot(editor);
  const ops = diffSessionRecordSnapshots(current, snapshot);

  applySessionRecordOpsToEditor(editor, ops, suppress);
};

/** @internal */
export const mapBookmarkForward = (
  bookmark: SelectionBookmark | null,
  steps: readonly HistoryStep[]
): SelectionBookmark | null => {
  if (!bookmark) return null;

  let current: SelectionBookmark | null = bookmark;

  for (const step of steps) {
    if (!current) return null;
    current = mapSelectionBookmark(current, step.change, {
      base: step.baseDoc as EditorDocumentValue,
    });
  }

  return current;
};

/** @internal */
export const snapshotToEditorDocumentValue = (
  value: JsonEditorValue
): EditorDocumentValue => cloneValue(documentOf(value)) as EditorDocumentValue;
