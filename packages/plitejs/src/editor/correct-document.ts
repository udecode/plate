import {
  getAttachedV4Steps,
  getInternalDocumentChangeClassification,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getInternalDocumentRootChange,
  isUnboundV4DocumentChange,
  type DocumentChange,
} from '../core/change/document-change';
import {
  matchesEditorCorrection,
  runEditorCorrection,
} from '../core/correction';
import { withEditorUpdateRootChildren } from '../core/draft-selection';
import {
  getEditorUpdateRoot,
  isInTransaction,
  withEditorUpdateRoot,
} from '../core/owner-store';
import { getPluginRegistry } from '../core/plugin-registry';
import { toPublicRoot } from '../core/public-root';
import { getChildList } from '../core/state-live-queries';
import { getNodeKey, getPathByNodeKey } from '../core/state-snapshots';
import { runEditorTransaction } from '../core/transaction-runner';
import {
  getActiveTransactionDocumentChange,
  withTransactionDocumentChangeObserver,
} from '../core/transaction-step';
import type {
  AnyEditor as Editor,
  EditorCorrection,
  EditorCorrectionEvent,
  EditorTransactionChangeHandler,
  EditorTransactionChanged,
  NodeKey,
} from '../interfaces/editor';
import { NodeApi, type NodeEntry } from '../interfaces/node';
import { PathApi, type Path } from '../interfaces/path';
import { getDefined } from '../internal/get-defined';
import { node } from './node';

const CORRECTION_EVENTS: readonly EditorCorrectionEvent[] = [
  'properties',
  'children',
  'content',
];

const MAX_CORRECTION_MUTATIONS = 100_000;
const ROOT_NODE_KEY = '@root';

type IndexedCorrection = Readonly<{
  correction: EditorCorrection;
  id: string;
}>;

type IndexedCorrectionBucket = Readonly<{
  byType: ReadonlyMap<string, readonly IndexedCorrection[]>;
  root: readonly IndexedCorrection[];
  wildcard: readonly IndexedCorrection[];
}>;

type CorrectionTarget = Readonly<{
  correction: EditorCorrection;
  correctionId: string;
  enqueuedAtCounter: number;
  entry: NodeEntry;
  event: EditorCorrectionEvent;
  key: string;
  path: Path;
  nodeKey: NodeKey | null;
}>;

const comparePaths = (left: Path, right: Path) =>
  left.length - right.length || PathApi.compare(left, right);

const targetKey = (
  root: string,
  nodeKey: NodeKey | null,
  path: Path,
  correctionId: string
) =>
  `${root}\u0000${
    nodeKey ?? `${ROOT_NODE_KEY}:${path.join(',')}`
  }\u0000${correctionId}`;

const fingerprintValue = (value: unknown) => {
  let left = 0x81_1c_9d_c5;
  let right = 0x9e_37_79_b9;

  const write = (text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);

      left = Math.imul(left ^ code, 0x01_00_01_93) >>> 0;
      right = Math.imul(right ^ (code + index), 0x85_eb_ca_6b) >>> 0;
    }
  };
  const visit = (current: unknown): void => {
    if (current === null) {
      write('null;');
      return;
    }

    switch (typeof current) {
      case 'boolean':
      case 'number':
      case 'string': {
        write(`${typeof current}:${String(current)};`);
        return;
      }
      case 'undefined': {
        write('undefined;');
        return;
      }
      case 'object': {
        if (Array.isArray(current)) {
          write(`array:${current.length}[`);
          current.forEach(visit);
          write(']');
          return;
        }

        const record = current as Record<string, unknown>;
        const keys = Object.keys(record).sort();

        write(`object:${keys.length}{`);
        for (const key of keys) {
          write(`${key}:`);
          visit(record[key]);
        }
        write('}');
        return;
      }
      default: {
        throw new Error('Correction fingerprints require serializable data.');
      }
    }
  };

  visit(value);

  return `${left.toString(16).padStart(8, '0')}${right
    .toString(16)
    .padStart(8, '0')}`;
};

const readTargetState = (
  beforeRootChildCount: number,
  root: string,
  entry: NodeEntry
) => {
  const [targetNode, path] = entry;

  if (path.length === 0) {
    return {
      childCount: beforeRootChildCount,
      root,
    };
  }

  const properties = Object.fromEntries(
    Object.entries(targetNode).filter(
      ([key]) => key !== 'children' && key !== 'text'
    )
  );

  return {
    childCount:
      'children' in targetNode && Array.isArray(targetNode.children)
        ? targetNode.children.length
        : undefined,
    properties,
    text: 'text' in targetNode ? targetNode.text : undefined,
  };
};

const INDEXED_CORRECTIONS_BY_REGISTRY = new WeakMap<
  object,
  ReadonlyMap<EditorCorrectionEvent, IndexedCorrectionBucket>
>();

const isImmutableCorrection = (correction: EditorCorrection): boolean => {
  if (!Object.isFrozen(correction)) return false;
  if (Array.isArray(correction.event) && !Object.isFrozen(correction.event)) {
    return false;
  }
  const { query } = correction;

  if (typeof query !== 'object' || query === null) return true;
  if (!Object.isFrozen(query)) return false;

  return !Array.isArray(query.type) || Object.isFrozen(query.type);
};

const indexCorrections = (editor: Editor) => {
  const registry = getPluginRegistry(editor);
  const cached = INDEXED_CORRECTIONS_BY_REGISTRY.get(registry);

  if (cached) return cached;

  let canCache = Object.isFrozen(registry);
  const byEvent = new Map<
    EditorCorrectionEvent,
    {
      byType: Map<string, IndexedCorrection[]>;
      root: IndexedCorrection[];
      wildcard: IndexedCorrection[];
    }
  >(
    CORRECTION_EVENTS.map((event) => [
      event,
      { byType: new Map(), root: [], wildcard: [] },
    ])
  );

  for (const [id, correction] of registry.corrections) {
    if (canCache && !isImmutableCorrection(correction)) {
      canCache = false;
    }
    const events = Array.isArray(correction.event)
      ? new Set(correction.event)
      : [correction.event];
    const indexed: IndexedCorrection = { correction, id };
    const { query } = correction;

    for (const event of events) {
      const bucket = byEvent.get(event);

      if (!bucket) {
        throw new Error(
          `Invalid editor correction event "${String(event)}". Expected "children", "content", or "properties".`
        );
      }

      if (query === 'root') {
        bucket.root.push(indexed);
        continue;
      }

      const queryType = query?.type;

      if (typeof queryType === 'string') {
        let list = bucket.byType.get(queryType);

        if (!list) {
          list = [];
          bucket.byType.set(queryType, list);
        }
        list.push(indexed);
      } else if (
        Array.isArray(queryType) &&
        queryType.every((t) => typeof t === 'string')
      ) {
        for (const typeName of queryType) {
          let list = bucket.byType.get(typeName);

          if (!list) {
            list = [];
            bucket.byType.set(typeName, list);
          }
          list.push(indexed);
        }
      } else {
        bucket.wildcard.push(indexed);
      }
    }
  }

  const indexedMap = byEvent as ReadonlyMap<
    EditorCorrectionEvent,
    IndexedCorrectionBucket
  >;

  if (canCache) {
    INDEXED_CORRECTIONS_BY_REGISTRY.set(registry, indexedMap);
  }

  return indexedMap;
};

const readDescendantAtPath = (
  editor: Editor,
  rootChildren: ReturnType<typeof getChildList>,
  path: Path
): NodeEntry | null => {
  if (path.length === 0) return [editor, path];

  let current: unknown = rootChildren.at(path[0]);

  if (!current) return null;

  for (let depth = 1; depth < path.length; depth += 1) {
    if (
      typeof current !== 'object' ||
      current === null ||
      !('children' in current) ||
      !Array.isArray(current.children)
    ) {
      return null;
    }
    current = (current.children as readonly unknown[])[path[depth]];
    if (!current) return null;
  }

  return [current as NodeEntry[0], path];
};

export const correctDocument = (
  editor: Editor,
  options: {
    force?: boolean;
    root?: string;
    /**
     * Start from this change's paths, each placed by `place`, instead of the
     * active change's: a pass in a command frame starts from the update's
     * changes, placed in the frame's document.
     */
    seed?: Readonly<{
      change: DocumentChange;
      place: (path: Path) => Path | null;
    }>;
  } = {}
) => {
  if (getPluginRegistry(editor).corrections.size === 0) return;

  const { force = true, root = getEditorUpdateRoot(editor), seed } = options;

  const runCorrectionWorklist = () => {
    const corrections = indexCorrections(editor);
    const registry = getPluginRegistry(editor);
    const pending = new Map<string, CorrectionTarget>();
    const order: string[] = [];
    const seenTransitions = new Map<string, number>();
    let orderIndex = 0;
    let mutationStep = 0;
    let docMutationCounter = 0;
    let capturedChanges: DocumentChange[] | null = null;

    const enqueueCandidate = (
      entry: NodeEntry,
      event: EditorCorrectionEvent,
      indexed: IndexedCorrection,
      getCachedNodeKey: () => NodeKey | null
    ) => {
      if (!matchesEditorCorrection(entry, indexed.correction)) return;

      const [, path] = entry;
      const nodeKey = getCachedNodeKey();
      const key = targetKey(root, nodeKey, path, indexed.id);
      const target: CorrectionTarget = {
        correction: indexed.correction,
        correctionId: indexed.id,
        enqueuedAtCounter: docMutationCounter,
        entry,
        event,
        key,
        path: [...path],
        nodeKey,
      };

      if (!pending.has(key)) order.push(key);
      pending.set(key, target);
    };

    const enqueueEntry = (
      entry: NodeEntry,
      events: readonly EditorCorrectionEvent[]
    ) => {
      const [targetNode, path] = entry;
      let nodeKey: NodeKey | null | undefined;
      const getCachedNodeKey = () => {
        if (nodeKey === undefined) {
          nodeKey = getNodeKey(editor, path);
        }

        return nodeKey;
      };
      const isRoot = path.length === 0;
      const nodeType =
        !isRoot && 'type' in targetNode && typeof targetNode.type === 'string'
          ? targetNode.type
          : null;

      for (const event of events) {
        const bucket = getDefined(corrections.get(event));

        if (isRoot) {
          for (const indexed of bucket.root) {
            enqueueCandidate(entry, event, indexed, getCachedNodeKey);
          }
          continue;
        }
        if (nodeType !== null) {
          const typed = bucket.byType.get(nodeType);

          if (typed) {
            for (const indexed of typed) {
              enqueueCandidate(entry, event, indexed, getCachedNodeKey);
            }
          }
        }
        for (const indexed of bucket.wildcard) {
          enqueueCandidate(entry, event, indexed, getCachedNodeKey);
        }
      }
    };
    const enqueuePaths = (
      paths: Iterable<Path>,
      events: readonly EditorCorrectionEvent[]
    ) => {
      let hasAnyCorrectionForEvents = false;

      for (const event of events) {
        const bucket = getDefined(corrections.get(event));

        if (
          bucket.root.length > 0 ||
          bucket.byType.size > 0 ||
          bucket.wildcard.length > 0
        ) {
          hasAnyCorrectionForEvents = true;
          break;
        }
      }
      if (!hasAnyCorrectionForEvents) return;

      const rootChildren = getChildList(editor);

      for (const path of [...paths].sort(comparePaths)) {
        const entry = readDescendantAtPath(editor, rootChildren, path);

        if (!entry) continue;
        enqueueEntry(entry, events);
      }
    };
    const enqueueChangedDocument = (
      change: DocumentChange,
      changed?: EditorTransactionChanged,
      place: (path: Path) => Path | null = (path) => path
    ) => {
      const rootChange = getInternalDocumentRootChange(change, root);
      const classification = getInternalDocumentChangeClassification(
        change,
        root
      );
      const publicRoot = toPublicRoot(root);
      const paths = new Map<string, Path>();

      if (rootChange || change.createRoots.has(root)) paths.set('', []);

      if (rootChange && !classification && !changed) {
        throw new Error(
          `Correction work requires a classified document change for root "${root}".`
        );
      }

      for (const path of changed?.paths(publicRoot) ??
        classification?.paths ??
        []) {
        for (let depth = path.length; depth >= 1; depth--) {
          const ancestor = place(
            depth === path.length ? path : path.slice(0, depth)
          );

          if (!ancestor) continue;

          const key = ancestor.join(',');

          if (paths.has(key)) break;
          paths.set(key, ancestor);
        }
      }

      const events: EditorCorrectionEvent[] = [];

      const propertiesChanged =
        changed?.has('properties', publicRoot) ?? classification?.properties;
      const structureChanged =
        changed?.has('structure', publicRoot) ?? classification?.structure;
      const textChanged =
        changed?.has('text', publicRoot) ?? classification?.text;

      if (propertiesChanged) events.push('properties');
      if (structureChanged || change.createRoots.has(root)) {
        events.push('children');
      }
      if (
        propertiesChanged ||
        structureChanged ||
        textChanged ||
        change.createRoots.has(root)
      ) {
        events.push('content');
      }

      if (events.length > 0) enqueuePaths(paths.values(), events);
    };
    const remapPendingTargets = () => {
      for (const [key, target] of pending) {
        if (target.nodeKey === null) continue;

        const retainedPath = getPathByNodeKey(editor, target.nodeKey);

        if (!retainedPath) {
          pending.delete(key);
          continue;
        }

        pending.set(key, { ...target, path: retainedPath });
      }
    };
    const handleTransactionChange: EditorTransactionChangeHandler<Editor> = ({
      change,
      changed,
    }) => {
      capturedChanges?.push(change);

      if (
        !getInternalDocumentRootChange(change, root) &&
        !change.createRoots.has(root)
      ) {
        return;
      }

      docMutationCounter += 1;
      remapPendingTargets();
      enqueueChangedDocument(change, changed);
    };
    const takeTarget = () => {
      while (orderIndex < order.length) {
        const key = order[orderIndex];

        orderIndex += 1;
        const target = pending.get(key);

        if (!target) continue;

        pending.delete(key);
        return target;
      }

      return undefined;
    };
    const resolveTarget = (target: CorrectionTarget): NodeEntry | null => {
      if (
        target.enqueuedAtCounter === docMutationCounter &&
        registry.corrections.get(target.correctionId) === target.correction
      ) {
        return target.entry;
      }

      const runtimePath = target.nodeKey
        ? getPathByNodeKey(editor, target.nodeKey)
        : null;
      const path = runtimePath ?? target.path;

      if (!path || !NodeApi.has(editor, path)) return null;

      const entry = node(editor, path);

      if (
        runtimePath &&
        target.nodeKey !== null &&
        getNodeKey(editor, entry[1]) !== target.nodeKey
      ) {
        return null;
      }

      if (
        registry.corrections.get(target.correctionId) !== target.correction ||
        !matchesEditorCorrection(entry, target.correction)
      ) {
        return null;
      }

      return entry;
    };
    const recordMutation = (
      key: string,
      description: string,
      beforeState: unknown,
      changes: readonly DocumentChange[]
    ) => {
      mutationStep += 1;

      if (mutationStep > MAX_CORRECTION_MUTATIONS) {
        throw new Error(
          `Structural correction exhausted ${MAX_CORRECTION_MUTATIONS} mutations at ${description}.`
        );
      }

      if (changes.length === 0) return;

      const fingerprintChange = (change: DocumentChange) => {
        if (isUnboundV4DocumentChange(change)) {
          return {
            records: [...getInternalDocumentChangeRecords(change)],
            steps: getAttachedV4Steps(change) ?? [],
          };
        }

        return {
          createRoots: [...change.createRoots],
          deleteRoots: [...change.deleteRoots],
          records: [...getInternalDocumentChangeRecords(change)],
          roots: [...getInternalDocumentChangeEntries(change)].map(
            ([rootName, rootChange]) => [rootName, rootChange.toJSON()]
          ),
        };
      };

      const transitionFingerprint = `${key}\u0000${fingerprintValue(
        beforeState
      )}\u0000${fingerprintValue(changes.map(fingerprintChange))}`;
      const previousStep = seenTransitions.get(transitionFingerprint);

      if (previousStep !== undefined) {
        throw new Error(
          `Structural correction cycle at ${description}: transition ${transitionFingerprint.slice(
            -16
          )} from step ${previousStep} repeated at step ${mutationStep}.`
        );
      }

      seenTransitions.set(transitionFingerprint, mutationStep);
    };

    const activeChange = getActiveTransactionDocumentChange(editor);

    if (force) {
      enqueuePaths(
        [
          [],
          ...Array.from(NodeApi.nodes(editor), ([, path]) => [...path] as Path),
        ],
        CORRECTION_EVENTS
      );
    } else if (seed) {
      enqueueChangedDocument(seed.change, undefined, seed.place);
    } else {
      enqueueChangedDocument(activeChange);
    }

    try {
      withTransactionDocumentChangeObserver(
        editor,
        handleTransactionChange,
        () => {
          while (true) {
            const target = takeTarget();

            if (!target) return;

            const entry = resolveTarget(target);

            if (!entry) continue;

            const beforeRootChildCount =
              entry[1].length === 0 ? getChildList(editor).length : 0;
            const changes: DocumentChange[] = [];

            capturedChanges = changes;
            const changed = runEditorCorrection(
              editor,
              entry,
              target.correction
            );
            capturedChanges = null;

            if (changed) {
              recordMutation(
                target.key,
                `${target.event} correction "${target.correctionId}" for ${
                  target.nodeKey ?? ROOT_NODE_KEY
                } at [${target.path.join(',')}] in root "${root}"`,
                changes.length > 0
                  ? readTargetState(beforeRootChildCount, root, entry)
                  : null,
                changes
              );
            }
          }
        }
      );
    } finally {
      capturedChanges = null;
    }
  };
  const runInRoot = () => {
    withEditorUpdateRoot(editor, root, () =>
      withEditorUpdateRootChildren(editor, root, runCorrectionWorklist)
    );
  };

  if (!isInTransaction(editor)) {
    runEditorTransaction(editor, runInRoot, { skipCorrections: true });
    return;
  }

  runInRoot();
};
