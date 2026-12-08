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
import {
  applyDocumentChange,
  applyUnnamedDocumentChange,
} from '../core/public-state';
import {
  getValueRecords,
  recordOpsBetween,
  recordStoreToJson,
  withValueRecords,
} from '../core/record-store';
import {
  createSelectionBookmark,
  mapSelectionBookmark,
  resolveSelectionBookmark,
  type SelectionBookmark,
} from '../core/selection-bookmark';
import { clearSnapshotCache } from '../core/transaction-runner';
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
  RemoteSessionRecordOp,
  RemoteSessionRecordSnapshot,
} from './types';

/** @internal */
export type RemintRepairResult = Readonly<{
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

  const json = change.toJSON();

  if (!json.steps || json.steps.length === 0) return change;

  const mapId = (id: string): string => idMap.get(id) ?? id;
  const remapPlace = (place: V4Place): V4Place =>
    'id' in place ? { ...place, id: mapId(place.id) } : place;

  let changed = false;
  const nextSteps: V4Step[] = json.steps.map((step): V4Step => {
    const mark = <T extends V4Step>(next: T): T => {
      if (!jsonEqual(next, step)) changed = true;

      return next;
    };

    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        return mark({ ...step, target: mapId(step.target) });
      }
      case 'insert_node': {
        return mark({
          ...step,
          node: remapJsonNodeIds(step.node, mapId) as JsonElementNode,
          to: remapPlace(step.to),
        });
      }
      case 'remove_node':
      case 'set_props': {
        return mark({ ...step, id: mapId(step.id) });
      }
      case 'move_node': {
        return mark({
          ...step,
          id: mapId(step.id),
          to: remapPlace(step.to),
        });
      }
      case 'split_node': {
        return mark({
          ...step,
          id: mapId(step.id),
          newId: mapId(step.newId),
        });
      }
      case 'join_nodes': {
        return mark({
          ...step,
          source: mapId(step.source),
          target: mapId(step.target),
        });
      }
      case 'wrap_inline': {
        return mark({
          ...step,
          node: remapJsonNodeIds(step.node, mapId) as JsonElementNode,
          target: mapId(step.target),
        });
      }
      case 'unwrap_inline': {
        return mark({
          ...step,
          id: mapId(step.id),
          parent: mapId(step.parent),
        });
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
  const json = change.toJSON();

  if (!json.steps || json.steps.length === 0) {
    return { change, idMap: new Map() };
  }

  const renamed = new Map<string, string>();
  let changed = false;

  const mapId = (id: string): string => renamed.get(id) ?? id;
  const maybeRemint = (id: string): string => {
    if (!id.startsWith('repair.')) return id;

    let next = renamed.get(id);

    if (!next) {
      next = mint();
      renamed.set(id, next);
      changed = true;
    }

    return next;
  };

  const remapNode = (node: JsonNode): JsonNode => {
    if (!isElementNode(node)) return node;

    const nextId = typeof node.id === 'string' ? maybeRemint(node.id) : node.id;
    const nextChildren = node.children.map(remapNode);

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

  const remapPlace = (place: V4Place): V4Place =>
    'id' in place ? { ...place, id: mapId(place.id) } : place;

  const nextSteps: V4Step[] = json.steps.map((step): V4Step => {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        return { ...step, target: mapId(step.target) };
      }
      case 'insert_node': {
        return {
          ...step,
          node: remapNode(step.node) as JsonElementNode,
          to: remapPlace(step.to),
        };
      }
      case 'remove_node':
      case 'set_props': {
        return { ...step, id: mapId(step.id) };
      }
      case 'move_node': {
        return {
          ...step,
          id: mapId(step.id),
          to: remapPlace(step.to),
        };
      }
      case 'split_node': {
        return {
          ...step,
          id: mapId(step.id),
          newId: maybeRemint(step.newId),
        };
      }
      case 'join_nodes': {
        return {
          ...step,
          source: mapId(step.source),
          target: mapId(step.target),
        };
      }
      case 'wrap_inline': {
        return {
          ...step,
          node: remapNode(step.node) as JsonElementNode,
          target: mapId(step.target),
        };
      }
      case 'unwrap_inline': {
        return {
          ...step,
          id: mapId(step.id),
          parent: mapId(step.parent),
        };
      }
      default: {
        return step;
      }
    }
  });

  if (!changed) return { change, idMap: renamed };

  return {
    change: DocumentChange.fromJSON({
      ...json,
      steps: nextSteps,
    }),
    idMap: renamed,
  };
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
    const mapped = mapSelectionBookmark(bookmarkBefore, change, {
      base: baseBefore as EditorDocumentValue,
    });

    if (mapped) {
      const resolved = resolveSelectionBookmark(editor, mapped);

      if (resolved) {
        const currentSel = editor.read.selection.value();

        if (!jsonEqual(currentSel, resolved)) {
          suppress(() => {
            setSelectionOnOwner(owner, resolved, policy);
          });
        }
      }
    }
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
    const mapped = diff.empty
      ? bookmarkBefore
      : mapSelectionBookmark(bookmarkBefore, diff, {
          base: current as EditorDocumentValue,
        });
    const resolved = mapped ? resolveSelectionBookmark(editor, mapped) : null;

    if (resolved) {
      const currentSel = editor.read.selection.value();

      if (!jsonEqual(currentSel, resolved)) {
        suppress(() => {
          setSelectionOnOwner(owner, resolved, policy);
        });
      }
    }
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

/** @internal */
export const hasRecordDiff = (
  before: JsonEditorValue,
  after: JsonEditorValue
): boolean =>
  recordOpsBetween(getValueRecords(before), getValueRecords(after)).size > 0;
