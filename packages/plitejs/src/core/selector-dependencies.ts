import type {
  AnyEditor,
  EditorCommit,
  EditorCommitChangeKind,
  EditorCommitRuntimeChangeKind,
  EditorStateField,
  NodeKey,
} from '../interfaces/editor';
import type {
  EditorIndex,
  EditorMixedKeyIndexHandle,
  EditorNumberKeyIndexHandle,
  EditorStringKeyIndexHandle,
} from '../interfaces/index-engine';
import type { RecordSetHandle } from '../interfaces/schema';
import { hasCommitNodeKeyAny } from './commit';
import {
  type InternalAnyIndexHandle,
  getIndexDefinition,
  indexKeyTag,
  isEditorIndex,
  isValidIndexKey,
} from './index-definition';
import { isDefinedStateField } from './plugin-registry';
import { isRecordSetHandle, resolveRecordSetName } from './record-schema';

/** View-state dependency declared by a public selector hook. */
export type EditorViewStateDependency =
  | 'authored'
  | 'composing'
  | 'focused'
  | 'readOnly'
  | 'view';

export type EditorViewStateBucket =
  | 'authored'
  | 'composing'
  | 'focused'
  | 'readOnly';

/** Dependency declared by a public selector hook to scope commit and view-state invalidation. */
export type EditorSelectorDependency =
  | EditorCommitChangeKind
  | EditorIndex
  | EditorStateField<any>
  | EditorViewStateDependency
  | Readonly<{
      index: EditorStringKeyIndexHandle;
      key: string;
    }>
  | Readonly<{
      index: EditorNumberKeyIndexHandle;
      key: number;
    }>
  | Readonly<{
      index: EditorMixedKeyIndexHandle;
      key: string | number;
    }>
  | Readonly<{
      kind?: EditorCommitRuntimeChangeKind;
      nodeKey: NodeKey | null | undefined;
      nodeKeys?: never;
    }>
  | Readonly<{
      kind?: EditorCommitRuntimeChangeKind;
      nodeKey?: never;
      nodeKeys: readonly NodeKey[] | null | undefined;
    }>
  | Readonly<{
      field?: string;
      id?: string;
      recordSet: string | RecordSetHandle;
    }>;

/** Single dependency or non-empty tuple of dependencies for a public selector hook. */
export type EditorSelectorDependencies =
  | EditorSelectorDependency
  | readonly [EditorSelectorDependency, ...EditorSelectorDependency[]];

type NormalizedNodeDependency = Readonly<{
  kind: EditorCommitRuntimeChangeKind | null;
  nodeKey: NodeKey;
}>;

export type NormalizedIndexDependency = Readonly<{
  index: InternalAnyIndexHandle;
  key: string | number | undefined;
  keyTag: string;
}>;

export type NormalizedRecordDependency = Readonly<{
  field: string | null;
  id: string | null;
  recordSet: string;
}>;

export type NormalizedSelectorDependencies = Readonly<{
  all: boolean;
  allCommits: boolean;
  allViewKinds: boolean;
  changeKinds: readonly EditorCommitChangeKind[];
  indexEntries: readonly NormalizedIndexDependency[];
  nodeEntries: readonly NormalizedNodeDependency[];
  recordEntries: readonly NormalizedRecordDependency[];
  stateFieldKeys: readonly string[];
  viewKinds: readonly EditorViewStateBucket[];
}>;

const ALL_DEPENDENCIES: NormalizedSelectorDependencies = Object.freeze({
  all: true,
  allCommits: true,
  allViewKinds: true,
  changeKinds: Object.freeze([]),
  indexEntries: Object.freeze([]),
  nodeEntries: Object.freeze([]),
  recordEntries: Object.freeze([]),
  stateFieldKeys: Object.freeze([]),
  viewKinds: Object.freeze([]),
});

const EMPTY_FROZEN_ARRAY = Object.freeze([]);

export const EMPTY_SELECTOR_DEPENDENCIES: NormalizedSelectorDependencies =
  Object.freeze({
    all: false,
    allCommits: false,
    allViewKinds: false,
    changeKinds: EMPTY_FROZEN_ARRAY,
    indexEntries: EMPTY_FROZEN_ARRAY,
    nodeEntries: EMPTY_FROZEN_ARRAY,
    recordEntries: EMPTY_FROZEN_ARRAY,
    stateFieldKeys: EMPTY_FROZEN_ARRAY,
    viewKinds: EMPTY_FROZEN_ARRAY,
  });

const VALID_COMMIT_CHANGE_KINDS = new Set<EditorCommitChangeKind>([
  'configuration',
  'document',
  'marks',
  'properties',
  'records',
  'replace',
  'root-order',
  'selection',
  'snapshot',
  'state',
  'structure',
  'text',
]);

const VALID_VIEW_STATE_KINDS = new Set<EditorViewStateDependency>([
  'authored',
  'composing',
  'focused',
  'readOnly',
  'view',
]);

const SINGLE_STRING_DEPENDENCIES = new Map<
  string,
  NormalizedSelectorDependencies
>();

for (const kind of VALID_COMMIT_CHANGE_KINDS) {
  SINGLE_STRING_DEPENDENCIES.set(
    kind,
    Object.freeze({
      all: false,
      allCommits: false,
      allViewKinds: false,
      changeKinds: Object.freeze([kind]),
      indexEntries: EMPTY_FROZEN_ARRAY,
      nodeEntries: EMPTY_FROZEN_ARRAY,
      recordEntries: EMPTY_FROZEN_ARRAY,
      stateFieldKeys: EMPTY_FROZEN_ARRAY,
      viewKinds: EMPTY_FROZEN_ARRAY,
    })
  );
}

for (const kind of VALID_VIEW_STATE_KINDS) {
  SINGLE_STRING_DEPENDENCIES.set(
    kind,
    Object.freeze({
      all: false,
      allCommits: false,
      allViewKinds: kind === 'view',
      changeKinds: EMPTY_FROZEN_ARRAY,
      indexEntries: EMPTY_FROZEN_ARRAY,
      nodeEntries: EMPTY_FROZEN_ARRAY,
      recordEntries: EMPTY_FROZEN_ARRAY,
      stateFieldKeys: EMPTY_FROZEN_ARRAY,
      viewKinds: kind === 'view' ? EMPTY_FROZEN_ARRAY : Object.freeze([kind]),
    })
  );
}

const INDEX_DEPENDENCIES = new WeakMap<
  object,
  NormalizedSelectorDependencies
>();

const STATE_FIELD_DEPENDENCIES = new WeakMap<
  object,
  NormalizedSelectorDependencies
>();

const FROZEN_ARRAY_DEPENDENCIES = new WeakMap<
  readonly unknown[],
  NormalizedSelectorDependencies
>();

const VALID_RUNTIME_CHANGE_KINDS = new Set<EditorCommitRuntimeChangeKind>([
  'decoration',
  'node',
  'path',
  'presence',
  'selection',
  'text',
]);

const DEFAULT_NODE_KINDS: readonly EditorCommitRuntimeChangeKind[] = [
  'node',
  'path',
  'presence',
];

const validateRuntimeKind = (
  kind: unknown
): EditorCommitRuntimeChangeKind | null => {
  if (kind === undefined) return null;
  if (
    typeof kind !== 'string' ||
    !VALID_RUNTIME_CHANGE_KINDS.has(kind as EditorCommitRuntimeChangeKind)
  ) {
    throw new TypeError(
      `Invalid selector dependency runtime kind "${typeof kind === 'string' ? kind : typeof kind}".`
    );
  }
  return kind as EditorCommitRuntimeChangeKind;
};

const validateNodeKey = (value: unknown): NodeKey => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(
      'Selector dependency nodeKey must be a non-empty NodeKey string, null, or undefined.'
    );
  }
  return value as NodeKey;
};

export const normalizeSelectorDependencies = (
  dependsOn: EditorSelectorDependencies | undefined
): NormalizedSelectorDependencies => {
  if (dependsOn === undefined) return ALL_DEPENDENCIES;

  if (typeof dependsOn === 'string') {
    const cached = SINGLE_STRING_DEPENDENCIES.get(dependsOn);

    if (cached) return cached;
    throw new TypeError(
      `Invalid selector dependency change kind "${dependsOn}".`
    );
  }

  if (!Array.isArray(dependsOn) && isDefinedStateField(dependsOn)) {
    const cached = STATE_FIELD_DEPENDENCIES.get(dependsOn);

    if (cached) return cached;

    const normalized: NormalizedSelectorDependencies = Object.freeze({
      all: false,
      allCommits: false,
      allViewKinds: false,
      changeKinds: EMPTY_FROZEN_ARRAY,
      indexEntries: EMPTY_FROZEN_ARRAY,
      nodeEntries: EMPTY_FROZEN_ARRAY,
      recordEntries: EMPTY_FROZEN_ARRAY,
      stateFieldKeys: Object.freeze([dependsOn.key]),
      viewKinds: EMPTY_FROZEN_ARRAY,
    });

    STATE_FIELD_DEPENDENCIES.set(dependsOn, normalized);

    return normalized;
  }

  if (!Array.isArray(dependsOn) && isEditorIndex(dependsOn)) {
    const def = getIndexDefinition(dependsOn);

    if (def.kind !== 'singleton') {
      throw new TypeError(
        `Selector dependency for ${def.kind} index "${def.name}" requires { index, key }.`
      );
    }

    const cached = INDEX_DEPENDENCIES.get(dependsOn);

    if (cached) return cached;

    const normalized: NormalizedSelectorDependencies = Object.freeze({
      all: false,
      allCommits: false,
      allViewKinds: false,
      changeKinds: EMPTY_FROZEN_ARRAY,
      indexEntries: Object.freeze([
        Object.freeze({
          index: dependsOn,
          key: undefined,
          keyTag: '',
        }),
      ]),
      nodeEntries: EMPTY_FROZEN_ARRAY,
      recordEntries: EMPTY_FROZEN_ARRAY,
      stateFieldKeys: EMPTY_FROZEN_ARRAY,
      viewKinds: EMPTY_FROZEN_ARRAY,
    });

    INDEX_DEPENDENCIES.set(dependsOn, normalized);

    return normalized;
  }

  const isFrozenArray = Array.isArray(dependsOn) && Object.isFrozen(dependsOn);

  if (isFrozenArray) {
    const cached = FROZEN_ARRAY_DEPENDENCIES.get(dependsOn);

    if (cached) return cached;
  }

  const entries = Array.isArray(dependsOn) ? dependsOn : [dependsOn];

  if (entries.length === 0) {
    throw new TypeError('Selector dependsOn cannot be an empty array.');
  }

  let allCommits = false;
  let allViewKinds = false;
  const changeKinds = new Set<EditorCommitChangeKind>();
  const stateFieldKeys = new Set<string>();
  const indexEntriesList: NormalizedIndexDependency[] = [];
  const indexDedup = new Map<object, Set<string>>();
  const nodeEntryMap = new Map<string, NormalizedNodeDependency>();
  const recordEntryMap = new Map<string, NormalizedRecordDependency>();
  const viewKinds = new Set<EditorViewStateBucket>();

  const addIndexEntry = (
    indexHandle: InternalAnyIndexHandle,
    key: string | number | undefined
  ) => {
    const tag = key === undefined ? '' : indexKeyTag(key);
    let seen = indexDedup.get(indexHandle);

    if (!seen) {
      seen = new Set();
      indexDedup.set(indexHandle, seen);
    }
    if (!seen.has(tag)) {
      seen.add(tag);
      indexEntriesList.push(
        Object.freeze({ index: indexHandle, key, keyTag: tag })
      );
    }
  };

  for (const entry of entries) {
    if (typeof entry === 'string') {
      if (VALID_COMMIT_CHANGE_KINDS.has(entry as EditorCommitChangeKind)) {
        changeKinds.add(entry as EditorCommitChangeKind);
        continue;
      }
      if (VALID_VIEW_STATE_KINDS.has(entry as EditorViewStateDependency)) {
        if (entry === 'view') {
          allViewKinds = true;
        } else {
          viewKinds.add(entry as EditorViewStateBucket);
        }
        continue;
      }
      throw new TypeError(
        `Invalid selector dependency change kind "${entry}".`
      );
    }

    if (isDefinedStateField(entry)) {
      stateFieldKeys.add(entry.key);
      continue;
    }

    if (isEditorIndex(entry)) {
      const def = getIndexDefinition(entry);

      if (def.kind !== 'singleton') {
        throw new TypeError(
          `Selector dependency for ${def.kind} index "${def.name}" requires { index, key }.`
        );
      }
      addIndexEntry(entry, undefined);
      continue;
    }

    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new TypeError(
        'Selector dependsOn entries must be a commit or view-state kind, a defineStateField descriptor, a defineIndex handle, or a { index, key } / { nodeKey } / { nodeKeys } / { recordSet } object.'
      );
    }

    const record = entry as Record<string, unknown>;

    if (Object.hasOwn(record, 'index')) {
      for (const key of Object.keys(record)) {
        if (key !== 'index' && key !== 'key') {
          throw new TypeError(
            `Unknown selector dependency option "${key}". Expected only "index" and "key".`
          );
        }
      }
      if (!isEditorIndex(record.index)) {
        throw new TypeError(
          'Selector dependency "index" must be a handle created with defineIndex.'
        );
      }
      const def = getIndexDefinition(record.index);

      if (def.kind === 'singleton') {
        throw new TypeError(
          `Selector dependency for singleton index "${def.name}" should pass the index handle directly without "key".`
        );
      }
      if (!isValidIndexKey(record.key)) {
        throw new TypeError(
          `Selector dependency for ${def.kind} index "${def.name}" requires a string or finite number "key".`
        );
      }
      addIndexEntry(record.index, record.key);
      continue;
    }

    if (Object.hasOwn(record, 'recordSet')) {
      for (const key of Object.keys(record)) {
        if (key !== 'recordSet' && key !== 'id' && key !== 'field') {
          throw new TypeError(
            `Unknown selector dependency option "${key}". Expected only "recordSet" with optional "id" and "field".`
          );
        }
      }
      const rawSet = record.recordSet;

      if (
        (typeof rawSet !== 'string' || rawSet.length === 0) &&
        !isRecordSetHandle(rawSet)
      ) {
        throw new TypeError(
          'Selector dependency recordSet must be a non-empty record set name or RecordSetHandle.'
        );
      }

      const recordSet = resolveRecordSetName(rawSet);
      const rawId = Object.hasOwn(record, 'id') ? record.id : undefined;
      const rawField = Object.hasOwn(record, 'field')
        ? record.field
        : undefined;

      if (
        rawId !== undefined &&
        (typeof rawId !== 'string' || rawId.length === 0)
      ) {
        throw new TypeError(
          'Selector dependency record id must be a non-empty string when provided.'
        );
      }
      if (
        rawField !== undefined &&
        (typeof rawField !== 'string' || rawField.length === 0)
      ) {
        throw new TypeError(
          'Selector dependency record field must be a non-empty string when provided.'
        );
      }

      const id = rawId ?? null;
      const field = rawField ?? null;
      const dedupeKey = `${recordSet}\u0000${id ?? ''}\u0000${field ?? ''}`;

      if (!recordEntryMap.has(dedupeKey)) {
        recordEntryMap.set(dedupeKey, Object.freeze({ field, id, recordSet }));
      }
      continue;
    }

    const hasOwnNodeKey = Object.hasOwn(record, 'nodeKey');
    const hasOwnNodeKeys = Object.hasOwn(record, 'nodeKeys');

    if (!hasOwnNodeKey && !hasOwnNodeKeys) {
      throw new TypeError(
        'Selector dependsOn object entry must specify exactly one of "nodeKey" or "nodeKeys".'
      );
    }
    if (
      hasOwnNodeKey &&
      hasOwnNodeKeys &&
      record.nodeKey !== undefined &&
      record.nodeKeys !== undefined
    ) {
      throw new TypeError(
        'Selector dependsOn object entry must specify exactly one of "nodeKey" or "nodeKeys".'
      );
    }

    for (const key of Object.keys(record)) {
      if (key !== 'kind' && key !== 'nodeKey' && key !== 'nodeKeys') {
        throw new TypeError(
          `Unknown selector dependency option "${key}". Expected only "nodeKey" or "nodeKeys" with optional "kind".`
        );
      }
    }

    const kind = validateRuntimeKind(
      Object.hasOwn(record, 'kind') ? record.kind : undefined
    );

    if (hasOwnNodeKey && (!hasOwnNodeKeys || record.nodeKeys === undefined)) {
      const { nodeKey } = record;
      if (nodeKey == null) {
        allCommits = true;
      } else {
        const validKey = validateNodeKey(nodeKey);
        const dedupeKey = `${validKey}\u0000${kind ?? ''}`;
        if (!nodeEntryMap.has(dedupeKey)) {
          nodeEntryMap.set(
            dedupeKey,
            Object.freeze({ kind, nodeKey: validKey })
          );
        }
      }
      continue;
    }

    const { nodeKeys } = record;
    if (nodeKeys == null) {
      allCommits = true;
      continue;
    }
    if (!Array.isArray(nodeKeys)) {
      throw new TypeError(
        'Selector dependency nodeKeys must be an array of NodeKey strings, null, or undefined.'
      );
    }
    if (nodeKeys.length === 0) {
      allCommits = true;
      continue;
    }
    for (const item of nodeKeys) {
      const validKey = validateNodeKey(item);
      const dedupeKey = `${validKey}\u0000${kind ?? ''}`;
      if (!nodeEntryMap.has(dedupeKey)) {
        nodeEntryMap.set(dedupeKey, Object.freeze({ kind, nodeKey: validKey }));
      }
    }
  }

  if (allCommits && allViewKinds) return ALL_DEPENDENCIES;

  const sortedChangeKinds = allCommits
    ? Object.freeze([])
    : Object.freeze([...changeKinds].sort());
  const sortedStateFieldKeys = allCommits
    ? Object.freeze([])
    : Object.freeze([...stateFieldKeys].sort());
  const sortedIndexEntries = allCommits
    ? EMPTY_FROZEN_ARRAY
    : Object.freeze(indexEntriesList);
  const sortedNodeEntries = allCommits
    ? Object.freeze([])
    : Object.freeze(
        [...nodeEntryMap.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([, value]) => value)
      );
  const sortedRecordEntries = allCommits
    ? Object.freeze([])
    : Object.freeze(
        [...recordEntryMap.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([, value]) => value)
      );
  const sortedViewKinds = allViewKinds
    ? Object.freeze([])
    : Object.freeze([...viewKinds].sort());

  const normalized = Object.freeze({
    all: false,
    allCommits,
    allViewKinds,
    changeKinds: sortedChangeKinds,
    indexEntries: sortedIndexEntries,
    nodeEntries: sortedNodeEntries,
    recordEntries: sortedRecordEntries,
    stateFieldKeys: sortedStateFieldKeys,
    viewKinds: sortedViewKinds,
  });

  if (
    isFrozenArray &&
    entries.every(
      (entry) =>
        typeof entry === 'string' ||
        isDefinedStateField(entry) ||
        isEditorIndex(entry)
    )
  ) {
    FROZEN_ARRAY_DEPENDENCIES.set(dependsOn, normalized);
  }

  return normalized;
};

export const sameSelectorDependencies = (
  left: NormalizedSelectorDependencies,
  right: NormalizedSelectorDependencies
): boolean => {
  if (left === right) return true;
  if (
    left.all !== right.all ||
    left.allCommits !== right.allCommits ||
    left.allViewKinds !== right.allViewKinds
  ) {
    return false;
  }
  if (left.all) return true;
  if (
    left.changeKinds.length !== right.changeKinds.length ||
    left.indexEntries.length !== right.indexEntries.length ||
    left.stateFieldKeys.length !== right.stateFieldKeys.length ||
    left.nodeEntries.length !== right.nodeEntries.length ||
    left.recordEntries.length !== right.recordEntries.length ||
    left.viewKinds.length !== right.viewKinds.length
  ) {
    return false;
  }
  for (let index = 0; index < left.changeKinds.length; index += 1) {
    if (left.changeKinds[index] !== right.changeKinds[index]) return false;
  }
  for (let index = 0; index < left.indexEntries.length; index += 1) {
    const a = left.indexEntries[index];
    const b = right.indexEntries[index];
    if (a.index !== b.index || a.keyTag !== b.keyTag) return false;
  }
  for (let index = 0; index < left.stateFieldKeys.length; index += 1) {
    if (left.stateFieldKeys[index] !== right.stateFieldKeys[index]) {
      return false;
    }
  }
  for (let index = 0; index < left.nodeEntries.length; index += 1) {
    const a = left.nodeEntries[index];
    const b = right.nodeEntries[index];
    if (a.nodeKey !== b.nodeKey || a.kind !== b.kind) return false;
  }
  for (let index = 0; index < left.recordEntries.length; index += 1) {
    const a = left.recordEntries[index];
    const b = right.recordEntries[index];
    if (a.recordSet !== b.recordSet || a.id !== b.id || a.field !== b.field) {
      return false;
    }
  }
  for (let index = 0; index < left.viewKinds.length; index += 1) {
    if (left.viewKinds[index] !== right.viewKinds[index]) return false;
  }
  return true;
};

export const selectorDependenciesWantCommits = (
  deps: NormalizedSelectorDependencies
): boolean =>
  deps.allCommits ||
  deps.changeKinds.length > 0 ||
  deps.indexEntries.length > 0 ||
  deps.stateFieldKeys.length > 0 ||
  deps.nodeEntries.length > 0 ||
  deps.recordEntries.length > 0;

export const selectorDependenciesWantViewKind = (
  deps: NormalizedSelectorDependencies,
  kind: EditorViewStateBucket
): boolean => deps.allViewKinds || deps.viewKinds.includes(kind);

export const selectorDependenciesWantShownPreview = (
  deps: NormalizedSelectorDependencies
): boolean =>
  deps.allCommits ||
  deps.indexEntries.length > 0 ||
  deps.nodeEntries.length > 0 ||
  deps.changeKinds.some(
    (kind) => kind !== 'state' && kind !== 'configuration' && kind !== 'records'
  );

export const selectorDependenciesViewSubscription = (
  deps: NormalizedSelectorDependencies
): 'any' | readonly EditorViewStateBucket[] | null => {
  if (deps.allViewKinds) return 'any';

  const wantsPreview = selectorDependenciesWantShownPreview(deps);

  if (!wantsPreview) {
    return deps.viewKinds.length > 0 ? deps.viewKinds : null;
  }
  if (deps.viewKinds.includes('authored')) {
    return deps.viewKinds;
  }

  return [...deps.viewKinds, 'authored'];
};

export const selectorDependenciesSubscriptionKey = (
  deps: NormalizedSelectorDependencies
): string => {
  const commits = selectorDependenciesWantCommits(deps) ? '1' : '0';
  const view = selectorDependenciesViewSubscription(deps);
  const viewPart =
    view === null ? '' : view === 'any' ? '*' : [...view].sort().join(',');

  return `${commits}|${viewPart}`;
};

const hasNodeKeyInScope = (
  commit: EditorCommit<any>,
  root: ReturnType<AnyEditor['read']['view']['root']>,
  nodeKey: NodeKey,
  kind: EditorCommitRuntimeChangeKind
): boolean =>
  root !== undefined
    ? commit.changed.hasNodeKey(nodeKey, kind, root)
    : hasCommitNodeKeyAny(commit, nodeKey, kind);

const matchesNodeKeyKind = (
  commit: EditorCommit<any>,
  root: ReturnType<AnyEditor['read']['view']['root']>,
  nodeKey: NodeKey,
  kind: EditorCommitRuntimeChangeKind
): boolean => {
  if (
    kind === 'selection' &&
    !commit.selectionChanged &&
    (!commit.changed.hasAny('structure') ||
      (!hasNodeKeyInScope(commit, root, nodeKey, 'path') &&
        !hasNodeKeyInScope(commit, root, nodeKey, 'presence')))
  ) {
    return false;
  }

  return hasNodeKeyInScope(commit, root, nodeKey, kind);
};

export const commitMatchesSelectorDependencies = (
  editor: AnyEditor,
  commit: EditorCommit<any> | undefined,
  deps: NormalizedSelectorDependencies
): boolean => {
  if (!commit) return selectorDependenciesWantCommits(deps);
  if (deps.allCommits) return true;

  for (const kind of deps.changeKinds) {
    if (kind === 'selection') {
      if (commit.selectionChanged || commit.changed.hasAny('selection')) {
        return true;
      }
    } else if (kind === 'document' && commit.changed.hasAny('configuration')) {
      return true;
    } else if (commit.changed.hasAny(kind)) {
      return true;
    }
  }

  if (deps.stateFieldKeys.length > 0) {
    if (commit.changed.hasAny('configuration')) {
      return true;
    }
    for (const fieldKey of deps.stateFieldKeys) {
      if (commit.dirtyStateKeys.includes(fieldKey)) {
        return true;
      }
    }
  }

  if (deps.recordEntries.length > 0) {
    if (
      commit.changed.hasAny('configuration') ||
      commit.changed.hasAny('replace')
    ) {
      return true;
    }
    if (commit.changed.hasAny('records')) {
      const deltas = commit.changed.records();

      for (const entry of deps.recordEntries) {
        for (const delta of deltas) {
          if (delta.recordSet !== entry.recordSet) continue;
          if (entry.id !== null && delta.id !== entry.id) continue;
          if (
            entry.field !== null &&
            !delta.changedFields.includes(entry.field)
          ) {
            continue;
          }
          return true;
        }
      }
    }
  }

  if (deps.indexEntries.length > 0) {
    return true;
  }

  if (deps.nodeEntries.length > 0) {
    const root = editor.read.view.root();
    for (const { kind, nodeKey } of deps.nodeEntries) {
      if (kind !== null) {
        if (matchesNodeKeyKind(commit, root, nodeKey, kind)) {
          return true;
        }
      } else {
        for (const defaultKind of DEFAULT_NODE_KINDS) {
          if (matchesNodeKeyKind(commit, root, nodeKey, defaultKind)) {
            return true;
          }
        }
      }
    }
  }

  return false;
};
