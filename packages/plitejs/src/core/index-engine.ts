import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorElementEntry,
  EditorStateField,
  NamedRootKey,
  NodeKey,
  PluginReference,
  ReadValue,
  RootKey,
} from '../interfaces/editor';
import {
  type Element,
  ElementApi,
  type ReadElement,
} from '../interfaces/element';
import {
  type EditorBucketIndex,
  type EditorIndex,
  EditorIndexCycleError,
  type EditorIndexReader,
  type EditorKeyedIndex,
  type IndexElementEntry,
  type IndexElementPathEntry,
  type IndexReadContext,
  type IndexReadNodesApi,
  type IndexReadRecordsApi,
  type IndexSchemaView,
} from '../interfaces/index-engine';
import type { EditorJsonValue } from '../interfaces/json';
import type { Descendant, Node, ReadNode } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { RecordSetHandle } from '../interfaces/schema';
import { TextApi } from '../interfaces/text';
import { readNamedRootChildren } from '../internal/root-location';
import {
  getActiveTelemetrySink,
  getAttachedMemoryGovernor,
  getAttachedTelemetrySink,
  isAnyTelemetryActive,
  runTelemetrySyncSpan,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../telemetry/internal';
import {
  type MemoryPool,
  type MemoryPressureGovernor,
  TelemetryOp,
} from '../telemetry/types';
import type { ProjectionLane } from '../utils/node-keys';
import { registerLensIndexHost, getActiveScopeFrame } from './active-scope';
import { getAuthoredSyncCapability } from './authored-runtime';
import {
  getInternalDocumentChangeClassification,
  getInternalDocumentChangeEntries,
} from './change/document-change';
import {
  getDocumentValueNode,
  getEditorCommitSnapshot,
  getEditorCommitValue,
} from './commit';
import { isEditorContent } from './content';
import { getEditorDocumentValue } from './document-revisions';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
  setEditorMemoryGovernorAttacher,
  setEditorTxInterestBit,
  TX_INTEREST,
} from './editor-runtime';
import { compareFractionalKeys } from './fractional-index';
import {
  type InternalAnyIndexHandle,
  type InternalBucketIndexDef,
  type InternalIndexDef,
  type InternalKeyedIndexDef,
  type InternalRecordFoldChange,
  type InternalRecordFoldIndexDef,
  type InternalSingletonIndexDef,
  getIndexDefinition,
  indexKeyTag,
  isValidIndexKey,
} from './index-definition';
import {
  type EditorIndexRuntimeHooks,
  type EditorOwnerStore,
  getEditorChildrenRoot,
  getEditorDocumentRecords,
  getEditorSessionRecords,
  getMutationVersion,
  getOwnerStore,
  getReadProjection,
  getTransactionSnapshot,
  getTransactionSpecContext,
  isInTransaction,
  peekOwnerStore,
} from './owner-store';
import { getPluginState } from './plugin-definition';
import {
  getCompiledEditorSchema,
  getPluginRegistry,
  resolvePluginByDescriptor,
} from './plugin-registry';
import { MAIN_ROOT_KEY, toInternalRoot, toPublicRoot } from './public-root';
import { resolveRecordSetName } from './record-schema';
import {
  EMPTY_RECORD_STORE,
  getValueRecords,
  type RecordStore,
} from './record-store';
import { readStateFieldFromDocumentValue } from './state-field-runtime';
import { getTransactionViewRuntimeHost } from './state-hosts';
import {
  createEditorRecordsReadApi,
  getChildrenSource,
  getEditorDocumentRoots,
  getEditorNodeKeyForNode,
  getEditorRuntimeElementEntries,
  getLiveNode,
  getPathByNodeKey,
  getStateView,
} from './state-view';
import {
  getReadProjectionLane,
  hasActiveTransactionDocumentChange,
  withEditorDocumentProjection,
  withEditorRootChildren,
} from './transaction-runner';
import { lookupElementId } from './unique-directory';

const getActiveLensProjection = (owner: Editor) =>
  getActiveScopeFrame(owner).lensProjection;

type EntryState = 'clean' | 'dirty' | 'maybeDirty';

type UpstreamDep = {
  node: DependencyNode;
  seenChangedAt: number;
  seenErrorToken: number;
};

type DependencyNode = {
  changedAt: number;
  errorToken: number;
  kind: 'bucket-key' | 'entry' | 'record-fold';
  reverseDependents: Set<IndexEntry>;
  subscribers: Set<IndexSubscriber>;
};

type IndexEntry = DependencyNode & {
  channels: Set<string>;
  cycleGroup: Set<IndexEntry> | null;
  def: InternalKeyedIndexDef | InternalSingletonIndexDef;
  error: unknown;
  handle: EditorIndex | EditorKeyedIndex<string | number>;
  hasError: boolean;
  hasValue: boolean;
  indexDeps: Map<DependencyNode, UpstreamDep>;
  key: string | number | undefined;
  keyTag: string | undefined;
  kind: 'entry';
  maxTrackedTopLevel: Map<RootKey, number>;
  scope: LiveEvalScope;
  state: EntryState;
  value: unknown;
  verifiedAt: number;
};

type BucketKeyNode = DependencyNode & {
  bucketKey: string | number;
  bucketTag: string;
  ids: readonly string[];
  kind: 'bucket-key';
  table: LiveBucketTable;
};

type LiveBucketTable = {
  buckets: Map<string, Set<string>>;
  def: InternalBucketIndexDef;
  entryKeys: Map<string, readonly string[]>;
  entryOrderValues: Map<string, string | undefined>;
  errorToken: number;
  handle: EditorBucketIndex<string | number>;
  initialized: boolean;
  keyValues: Map<string, string | number>;
  nodes: Map<string, BucketKeyNode>;
  pendingIds: Set<string> | 'full';
  sortedCache: Map<string, readonly string[]>;
};

type LiveEvalScope = {
  entries: WeakMap<object, IndexEntry | Map<string, IndexEntry>>;
  entriesSet: Set<IndexEntry>;
  keyedLru: WeakMap<object, Map<string, IndexEntry>>;
  lane: ProjectionLane;
  lastRootChildren: unknown;
  root: RootKey;
  runtime: LiveIndexRuntime;
};

type IndexSubscriber = Readonly<{
  notify: () => void;
}>;

type LiveRecordFoldTable = DependencyNode & {
  def: InternalRecordFoldIndexDef;
  handle: EditorIndex;
  hasValue: boolean;
  initialized: boolean;
  kind: 'record-fold';
  pendingIds: Set<string> | 'full';
  state: unknown;
  value: unknown;
};

type LiveIndexRuntime = EditorIndexRuntimeHooks & {
  buckets: Map<EditorBucketIndex<string | number>, LiveBucketTable>;
  bucketsByRecordSet: Map<string, Set<LiveBucketTable>>;
  channels: Map<string, Set<IndexEntry>>;
  configRevision: number;
  draftCache: EphemeralEvalCache | null;
  elementIdChannels: Map<string, Set<IndexEntry>>;
  folds: Map<EditorIndex, LiveRecordFoldTable>;
  foldsByRecordSet: Map<string, Set<LiveRecordFoldTable>>;
  keyedOrder: Set<IndexEntry>;
  nodeTypeChannelsByRoot: Map<RootKey, Map<string, Set<IndexEntry>>>;
  owner: Editor;
  revision: number;
  rootStructureChannels: Map<RootKey, Set<IndexEntry>>;
  scopes: Map<string, LiveEvalScope>;
};

type EphemeralEntry = {
  error: unknown;
  hasError: boolean;
  hasValue: boolean;
  value: unknown;
};

type EphemeralEvalCache = {
  buckets: WeakMap<object, Map<string, readonly string[]>>;
  entries: WeakMap<object, EphemeralEntry | Map<string, EphemeralEntry>>;
  lane: ProjectionLane;
  mutationVersion: number;
  root: RootKey;
  txKey: object;
};

type ActiveFrame = {
  channels: Set<string>;
  def: InternalKeyedIndexDef | InternalSingletonIndexDef;
  entry: IndexEntry | null;
  ephemeralKey: string;
  handle: EditorIndex | EditorKeyedIndex<string | number>;
  indexDeps: Map<DependencyNode, UpstreamDep>;
  key: string | number | undefined;
  maxTrackedTopLevel: Map<RootKey, number>;
};

class EvalDepthRestartError extends Error {
  readonly snapshotFrames: readonly ActiveFrame[];
  readonly target: IndexEntry;

  constructor(target: IndexEntry, snapshotFrames: readonly ActiveFrame[]) {
    super('index eval depth restart');
    this.name = 'EvalDepthRestartError';
    this.target = target;
    this.snapshotFrames = snapshotFrames;
  }
}

class EphemeralDepthRestartError extends Error {
  readonly def: InternalKeyedIndexDef | InternalSingletonIndexDef;
  readonly handle: EditorIndex | EditorKeyedIndex<string | number>;
  readonly key: string | number | undefined;
  readonly snapshotFrames: readonly ActiveFrame[];

  constructor(
    handle: EditorIndex | EditorKeyedIndex<string | number>,
    def: InternalKeyedIndexDef | InternalSingletonIndexDef,
    key: string | number | undefined,
    snapshotFrames: readonly ActiveFrame[]
  ) {
    super('index ephemeral eval depth restart');
    this.name = 'EphemeralDepthRestartError';
    this.handle = handle;
    this.def = def;
    this.key = key;
    this.snapshotFrames = snapshotFrames;
  }
}

class CycleDetectedError extends Error {
  readonly canonicalCycle: readonly string[];
  readonly headEntry: IndexEntry | null;
  readonly headEphemeralKey: string;
  readonly headHandle: object | null;
  readonly participants: readonly ActiveFrame[];

  constructor(
    headEntry: IndexEntry | null,
    headHandle: object | null,
    headEphemeralKey: string,
    participants: readonly ActiveFrame[],
    canonicalCycle: readonly string[]
  ) {
    super('index cycle detected');
    this.name = 'CycleDetectedError';
    this.headEntry = headEntry;
    this.headHandle = headHandle;
    this.headEphemeralKey = headEphemeralKey;
    this.participants = participants;
    this.canonicalCycle = canonicalCycle;
  }
}

type InternalEvalSignal =
  | CycleDetectedError
  | EphemeralDepthRestartError
  | EvalDepthRestartError;

const EMPTY_IDS: readonly string[] = Object.freeze([]);
const MAX_SYNC_EVAL_DEPTH = 400;

const FROZEN_SCOPES = new WeakMap<
  EditorDocumentValue,
  WeakMap<object, Map<string, EphemeralEvalCache>>
>();

type LensEvalCacheSlot = {
  cache: EphemeralEvalCache;
  configRevision: number;
  document: EditorDocumentValue;
  lane: ProjectionLane;
  root: RootKey;
  sessionRecords: unknown;
};

const LENS_EVAL_CACHES = new WeakMap<object, Map<string, LensEvalCacheSlot>>();

const getOrCreateLensEvalCache = (
  owner: Editor,
  session: object,
  document: EditorDocumentValue,
  sessionRecords: unknown,
  root: RootKey,
  lane: ProjectionLane
): EphemeralEvalCache => {
  const configRevision =
    (
      peekOwnerStore(owner) as
        | (EditorOwnerStore & { indexRuntime?: LiveIndexRuntime })
        | undefined
    )?.indexRuntime?.configRevision ?? 0;
  let byRootLane = LENS_EVAL_CACHES.get(session);

  if (!byRootLane) {
    byRootLane = new Map();
    LENS_EVAL_CACHES.set(session, byRootLane);
  }
  const slotKey = `${root}\u0000${lane}`;
  const existing = byRootLane.get(slotKey);

  if (
    existing &&
    existing.document === document &&
    existing.sessionRecords === sessionRecords &&
    existing.configRevision === configRevision
  ) {
    return existing.cache;
  }

  const cache: EphemeralEvalCache = {
    buckets: new WeakMap(),
    entries: new WeakMap(),
    lane,
    mutationVersion: 0,
    root,
    txKey: session,
  };

  byRootLane.set(slotKey, {
    cache,
    configRevision,
    document,
    lane,
    root,
    sessionRecords,
  });

  return cache;
};

const withIsolatedIndexEvalStacks = <T>(owner: Editor, fn: () => T): T => {
  const prevActive = ACTIVE_STACKS.get(owner);
  const prevPaused = PAUSED_CHAINS.get(owner);
  const prevActiveLive = ACTIVE_LIVE_INDICES.get(owner);
  const prevPausedLive = PAUSED_LIVE_INDICES.get(owner);
  const prevActiveEph = ACTIVE_EPHEMERAL_INDICES.get(owner);
  const prevPausedEph = PAUSED_EPHEMERAL_INDICES.get(owner);
  const prevSignal = PENDING_SIGNALS.get(owner);

  ACTIVE_STACKS.delete(owner);
  PAUSED_CHAINS.delete(owner);
  ACTIVE_LIVE_INDICES.delete(owner);
  PAUSED_LIVE_INDICES.delete(owner);
  ACTIVE_EPHEMERAL_INDICES.delete(owner);
  PAUSED_EPHEMERAL_INDICES.delete(owner);
  PENDING_SIGNALS.delete(owner);

  try {
    return fn();
  } finally {
    if (prevActive) ACTIVE_STACKS.set(owner, prevActive);
    else ACTIVE_STACKS.delete(owner);
    if (prevPaused) PAUSED_CHAINS.set(owner, prevPaused);
    else PAUSED_CHAINS.delete(owner);
    if (prevActiveLive) ACTIVE_LIVE_INDICES.set(owner, prevActiveLive);
    else ACTIVE_LIVE_INDICES.delete(owner);
    if (prevPausedLive) PAUSED_LIVE_INDICES.set(owner, prevPausedLive);
    else PAUSED_LIVE_INDICES.delete(owner);
    if (prevActiveEph) ACTIVE_EPHEMERAL_INDICES.set(owner, prevActiveEph);
    else ACTIVE_EPHEMERAL_INDICES.delete(owner);
    if (prevPausedEph) PAUSED_EPHEMERAL_INDICES.set(owner, prevPausedEph);
    else PAUSED_EPHEMERAL_INDICES.delete(owner);
    if (prevSignal) PENDING_SIGNALS.set(owner, prevSignal);
    else PENDING_SIGNALS.delete(owner);
  }
};

const ACTIVE_STACKS = new WeakMap<Editor, ActiveFrame[]>();
const PAUSED_CHAINS = new WeakMap<Editor, ActiveFrame[]>();
const ACTIVE_LIVE_INDICES = new WeakMap<Editor, Map<IndexEntry, number>>();
const PAUSED_LIVE_INDICES = new WeakMap<Editor, Map<IndexEntry, number>>();
const ACTIVE_EPHEMERAL_INDICES = new WeakMap<
  Editor,
  Map<object, Map<string, number>>
>();
const PAUSED_EPHEMERAL_INDICES = new WeakMap<
  Editor,
  Map<object, Map<string, number>>
>();
const VERIFYING_ENTRIES = new WeakMap<Editor, Set<IndexEntry>>();
const PENDING_SIGNALS = new WeakMap<Editor, InternalEvalSignal>();

const getVerifyingEntries = (owner: Editor): Set<IndexEntry> => {
  let set = VERIFYING_ENTRIES.get(owner);

  if (!set) {
    set = new Set();
    VERIFYING_ENTRIES.set(owner, set);
  }

  return set;
};

const getActiveStack = (owner: Editor): ActiveFrame[] => {
  let stack = ACTIVE_STACKS.get(owner);

  if (!stack) {
    stack = [];
    ACTIVE_STACKS.set(owner, stack);
  }

  return stack;
};

const getPausedChain = (owner: Editor): ActiveFrame[] => {
  let chain = PAUSED_CHAINS.get(owner);

  if (!chain) {
    chain = [];
    PAUSED_CHAINS.set(owner, chain);
  }

  return chain;
};

const getLiveIndexMap = (
  store: WeakMap<Editor, Map<IndexEntry, number>>,
  owner: Editor
): Map<IndexEntry, number> => {
  let map = store.get(owner);

  if (!map) {
    map = new Map();
    store.set(owner, map);
  }

  return map;
};

const getEphemeralIndexMap = (
  store: WeakMap<Editor, Map<object, Map<string, number>>>,
  owner: Editor
): Map<object, Map<string, number>> => {
  let map = store.get(owner);

  if (!map) {
    map = new Map();
    store.set(owner, map);
  }

  return map;
};

const setEphemeralIndexEntry = (
  byHandle: Map<object, Map<string, number>>,
  handle: object,
  ephemeralKey: string,
  index: number
) => {
  let inner = byHandle.get(handle);

  if (!inner) {
    inner = new Map();
    byHandle.set(handle, inner);
  }
  inner.set(ephemeralKey, index);
};

const deleteEphemeralIndexEntry = (
  byHandle: Map<object, Map<string, number>>,
  handle: object,
  ephemeralKey: string
) => {
  const inner = byHandle.get(handle);

  if (!inner) return;
  inner.delete(ephemeralKey);
  if (inner.size === 0) {
    byHandle.delete(handle);
  }
};

const pushActiveLiveFrame = (owner: Editor, frame: ActiveFrame) => {
  const stack = getActiveStack(owner);
  const idx = stack.length;

  stack.push(frame);
  if (frame.entry) {
    getLiveIndexMap(ACTIVE_LIVE_INDICES, owner).set(frame.entry, idx);
  }
};

const popActiveLiveFrame = (owner: Editor) => {
  const stack = getActiveStack(owner);
  const popped = stack.pop();

  if (popped?.entry) {
    ACTIVE_LIVE_INDICES.get(owner)?.delete(popped.entry);
  }
};

const clearActiveLiveFrames = (owner: Editor) => {
  const stack = getActiveStack(owner);

  stack.length = 0;
  ACTIVE_LIVE_INDICES.get(owner)?.clear();
};

const pushPausedLiveSlice = (owner: Editor, slice: readonly ActiveFrame[]) => {
  const chain = getPausedChain(owner);
  const map = getLiveIndexMap(PAUSED_LIVE_INDICES, owner);

  for (const frame of slice) {
    const idx = chain.length;

    chain.push(frame);
    if (frame.entry) {
      map.set(frame.entry, idx);
    }
  }
};

const popPausedLiveSlice = (owner: Editor, count: number) => {
  if (count <= 0) return;
  const chain = getPausedChain(owner);
  const map = PAUSED_LIVE_INDICES.get(owner);

  for (let i = 0; i < count; i += 1) {
    const popped = chain.pop();

    if (popped?.entry) {
      map?.delete(popped.entry);
    }
  }
};

const pushActiveEphemeralFrame = (owner: Editor, frame: ActiveFrame) => {
  const stack = getActiveStack(owner);
  const idx = stack.length;

  stack.push(frame);
  setEphemeralIndexEntry(
    getEphemeralIndexMap(ACTIVE_EPHEMERAL_INDICES, owner),
    frame.handle,
    frame.ephemeralKey,
    idx
  );
};

const popActiveEphemeralFrame = (owner: Editor) => {
  const stack = getActiveStack(owner);
  const popped = stack.pop();
  const map = ACTIVE_EPHEMERAL_INDICES.get(owner);

  if (popped && map) {
    deleteEphemeralIndexEntry(map, popped.handle, popped.ephemeralKey);
  }
};

const clearActiveEphemeralFrames = (owner: Editor) => {
  const stack = getActiveStack(owner);

  stack.length = 0;
  ACTIVE_EPHEMERAL_INDICES.get(owner)?.clear();
};

const pushPausedEphemeralSlice = (
  owner: Editor,
  slice: readonly ActiveFrame[]
) => {
  const chain = getPausedChain(owner);
  const map = getEphemeralIndexMap(PAUSED_EPHEMERAL_INDICES, owner);

  for (const frame of slice) {
    const idx = chain.length;

    chain.push(frame);
    setEphemeralIndexEntry(map, frame.handle, frame.ephemeralKey, idx);
  }
};

const popPausedEphemeralSlice = (owner: Editor, count: number) => {
  if (count <= 0) return;
  const chain = getPausedChain(owner);
  const map = PAUSED_EPHEMERAL_INDICES.get(owner);

  for (let i = 0; i < count; i += 1) {
    const popped = chain.pop();

    if (popped && map) {
      deleteEphemeralIndexEntry(map, popped.handle, popped.ephemeralKey);
    }
  }
};

const formatFrameLabel = (
  name: string,
  key: string | number | undefined
): string => (key === undefined ? name : `${name}:${String(key)}`);

const canonicalizeCycle = (
  frames: readonly ActiveFrame[]
): readonly string[] => {
  const labels = frames.map((frame) =>
    formatFrameLabel(frame.def.name, frame.key)
  );
  const n = labels.length;

  if (n === 0) return Object.freeze([]);
  let minIndex = 0;

  // Compare full rotated label sequences so entry order never affects output
  // even when multiple distinct handles share identical diagnostic labels.
  for (let i = 1; i < n; i += 1) {
    for (let k = 0; k < n; k += 1) {
      const candidate = labels[(i + k) % n];
      const best = labels[(minIndex + k) % n];

      if (candidate === best) continue;
      if (candidate < best) {
        minIndex = i;
      }
      break;
    }
  }

  const rotated = [
    ...labels.slice(minIndex),
    ...labels.slice(0, minIndex),
    labels[minIndex],
  ];

  return Object.freeze(rotated);
};

const sameStringArray = (
  a: readonly string[],
  b: readonly string[]
): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }

  return true;
};

const addChannelEntry = (
  map: Map<string, Set<IndexEntry>>,
  key: string,
  entry: IndexEntry
) => {
  let set = map.get(key);

  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(entry);
};

const removeChannelEntry = (
  map: Map<string, Set<IndexEntry>>,
  key: string,
  entry: IndexEntry
) => {
  const set = map.get(key);

  if (!set) return;
  set.delete(entry);
  if (set.size === 0) {
    map.delete(key);
  }
};

const attachEntryChannel = (
  runtime: LiveIndexRuntime,
  channel: string,
  entry: IndexEntry
) => {
  if (channel.startsWith('nt:')) {
    const rest = channel.slice(3);
    const sep = rest.indexOf('\u0000');
    const root = rest.slice(0, sep);
    const type = rest.slice(sep + 1);
    let byType = runtime.nodeTypeChannelsByRoot.get(root);

    if (!byType) {
      byType = new Map();
      runtime.nodeTypeChannelsByRoot.set(root, byType);
    }
    addChannelEntry(byType, type, entry);
    return;
  }
  if (channel.startsWith('rs:')) {
    addChannelEntry(runtime.rootStructureChannels, channel.slice(3), entry);
    return;
  }
  if (channel.startsWith('eid:')) {
    addChannelEntry(runtime.elementIdChannels, channel.slice(4), entry);
    return;
  }
  addChannelEntry(runtime.channels, channel, entry);
};

const detachEntryChannel = (
  runtime: LiveIndexRuntime,
  channel: string,
  entry: IndexEntry
) => {
  if (channel.startsWith('nt:')) {
    const rest = channel.slice(3);
    const sep = rest.indexOf('\u0000');
    const root = rest.slice(0, sep);
    const type = rest.slice(sep + 1);
    const byType = runtime.nodeTypeChannelsByRoot.get(root);

    if (!byType) return;
    removeChannelEntry(byType, type, entry);
    if (byType.size === 0) {
      runtime.nodeTypeChannelsByRoot.delete(root);
    }
    return;
  }
  if (channel.startsWith('rs:')) {
    removeChannelEntry(runtime.rootStructureChannels, channel.slice(3), entry);
    return;
  }
  if (channel.startsWith('eid:')) {
    removeChannelEntry(runtime.elementIdChannels, channel.slice(4), entry);
    return;
  }
  removeChannelEntry(runtime.channels, channel, entry);
};

const detachAllEntryDeps = (entry: IndexEntry) => {
  const { runtime } = entry.scope;

  for (const channel of entry.channels) {
    detachEntryChannel(runtime, channel, entry);
  }
  entry.channels.clear();
  entry.maxTrackedTopLevel.clear();

  for (const depNode of entry.indexDeps.keys()) {
    depNode.reverseDependents.delete(entry);
    if (
      depNode.kind === 'bucket-key' &&
      depNode.reverseDependents.size === 0 &&
      depNode.subscribers.size === 0
    ) {
      const bNode = depNode as BucketKeyNode;

      if (!bNode.table.buckets.has(bNode.bucketTag)) {
        bNode.table.nodes.delete(bNode.bucketTag);
      }
    }
  }
  entry.indexDeps.clear();
  entry.cycleGroup = null;
};

const applyEntryDeps = (
  entry: IndexEntry,
  nextChannels: Set<string>,
  nextIndexDeps: Map<DependencyNode, UpstreamDep>,
  nextMaxTopLevel: Map<RootKey, number>
) => {
  const { runtime } = entry.scope;

  for (const oldChannel of entry.channels) {
    if (!nextChannels.has(oldChannel)) {
      detachEntryChannel(runtime, oldChannel, entry);
    }
  }
  for (const newChannel of nextChannels) {
    if (!entry.channels.has(newChannel)) {
      attachEntryChannel(runtime, newChannel, entry);
    }
  }
  entry.channels = nextChannels;
  entry.maxTrackedTopLevel = nextMaxTopLevel;

  // Re-canonicalize bucket-key dependencies against table.nodes so an entry can
  // never attach to a BucketKeyNode that another detach/eviction pruned mid-eval.
  const canonicalNextDeps = new Map<DependencyNode, UpstreamDep>();

  for (const [depNode, depInfo] of nextIndexDeps) {
    if (depNode.kind === 'bucket-key') {
      const bNode = depNode as BucketKeyNode;
      const canonical = getOrCreateBucketKeyNode(
        runtime,
        bNode.table,
        bNode.bucketKey
      );

      canonicalNextDeps.set(
        canonical,
        canonical === bNode ? depInfo : { ...depInfo, node: canonical }
      );
      continue;
    }
    canonicalNextDeps.set(depNode, depInfo);
  }

  for (const oldDep of entry.indexDeps.keys()) {
    if (!canonicalNextDeps.has(oldDep)) {
      oldDep.reverseDependents.delete(entry);
      if (
        oldDep.kind === 'bucket-key' &&
        oldDep.reverseDependents.size === 0 &&
        oldDep.subscribers.size === 0
      ) {
        const bNode = oldDep as BucketKeyNode;

        if (!bNode.table.buckets.has(bNode.bucketTag)) {
          bNode.table.nodes.delete(bNode.bucketTag);
        }
      }
    }
  }
  for (const newDep of canonicalNextDeps.keys()) {
    if (!entry.indexDeps.has(newDep)) {
      newDep.reverseDependents.add(entry);
    }
  }
  entry.indexDeps = canonicalNextDeps;
};

const propagateMaybeDirty = (
  startNodes: Iterable<DependencyNode>,
  dirtySubscribers: Set<IndexSubscriber>
) => {
  const queue: DependencyNode[] = [];

  for (const node of startNodes) {
    for (const sub of node.subscribers) {
      dirtySubscribers.add(sub);
    }
    for (const dependent of node.reverseDependents) {
      if (dependent.state === 'clean') {
        dependent.state = 'maybeDirty';
        queue.push(dependent);
      } else {
        for (const sub of dependent.subscribers) {
          dirtySubscribers.add(sub);
        }
      }
    }
  }

  while (queue.length > 0) {
    const current = queue.pop();

    if (!current) continue;

    for (const sub of current.subscribers) {
      dirtySubscribers.add(sub);
    }
    for (const dependent of current.reverseDependents) {
      if (dependent.state === 'clean') {
        dependent.state = 'maybeDirty';
        queue.push(dependent);
      } else {
        for (const sub of dependent.subscribers) {
          dirtySubscribers.add(sub);
        }
      }
    }
  }
};

const markEntriesDirty = (
  entries: Iterable<IndexEntry>,
  dirtySubscribers: Set<IndexSubscriber>
) => {
  const touched: IndexEntry[] = [];

  for (const entry of entries) {
    if (entry.state !== 'dirty') {
      entry.state = 'dirty';
      touched.push(entry);
    } else {
      for (const sub of entry.subscribers) {
        dirtySubscribers.add(sub);
      }
    }
  }
  if (touched.length > 0) {
    propagateMaybeDirty(touched, dirtySubscribers);
  }
};

const markChannelDirty = (
  map: Map<string, Set<IndexEntry>>,
  key: string,
  dirtySubscribers: Set<IndexSubscriber>
) => {
  const set = map.get(key);

  if (set && set.size > 0) {
    markEntriesDirty(set, dirtySubscribers);
  }
};

const isReferencedByActiveFrames = (
  owner: Editor,
  candidate: IndexEntry
): boolean => {
  if (VERIFYING_ENTRIES.get(owner)?.has(candidate)) {
    return true;
  }
  if (ACTIVE_LIVE_INDICES.get(owner)?.has(candidate)) {
    return true;
  }
  if (PAUSED_LIVE_INDICES.get(owner)?.has(candidate)) {
    return true;
  }
  const active = ACTIVE_STACKS.get(owner);

  if (active) {
    for (const frame of active) {
      if (frame.indexDeps.has(candidate)) {
        return true;
      }
    }
  }
  const paused = PAUSED_CHAINS.get(owner);

  if (paused) {
    for (const frame of paused) {
      if (frame.indexDeps.has(candidate)) {
        return true;
      }
    }
  }

  return false;
};

const canEvictLiveEntry = (
  owner: Editor,
  candidate: IndexEntry,
  protectedEntry: IndexEntry | null,
  allowedReverseDependents?: ReadonlySet<IndexEntry>
): boolean => {
  if (candidate === protectedEntry) return false;
  if (candidate.subscribers.size > 0) return false;
  if (isReferencedByActiveFrames(owner, candidate)) return false;

  if (candidate.reverseDependents.size > 0) {
    if (!allowedReverseDependents) return false;
    for (const dep of candidate.reverseDependents) {
      if (!allowedReverseDependents.has(dep)) return false;
    }
  }

  return true;
};

const estimateIndexValueBytes = (value: unknown, depth = 0): number => {
  if (value === null || value === undefined) return 8;
  const kind = typeof value;

  if (kind === 'string') return 32 + (value as string).length * 2;
  if (kind === 'number' || kind === 'boolean') return 8;
  if (depth >= 2) return 64;
  if (Array.isArray(value)) {
    let bytes = 64 + value.length * 8;
    const sample = Math.min(value.length, 8);

    for (let i = 0; i < sample; i += 1) {
      bytes += estimateIndexValueBytes(value[i], depth + 1);
    }

    return bytes;
  }
  if (value instanceof Map || value instanceof Set) {
    return 64 + value.size * 48;
  }
  if (kind === 'object') {
    const keys = Object.keys(value);
    let bytes = 64 + keys.length * 32;
    const sample = Math.min(keys.length, 8);

    for (let i = 0; i < sample; i += 1) {
      bytes += estimateIndexValueBytes(
        (value as Record<string, unknown>)[keys[i]],
        depth + 1
      );
    }

    return bytes;
  }

  return 32;
};

const estimateIndexEntryBytes = (entry: IndexEntry): number =>
  256 +
  (entry.channels.size + entry.indexDeps.size) * 48 +
  (entry.hasValue ? estimateIndexValueBytes(entry.value) : 0);

const evictSingleLiveEntry = (candidate: IndexEntry) => {
  if (candidate.def.kind === 'keyed' && candidate.keyTag !== undefined) {
    candidate.scope.keyedLru.get(candidate.handle)?.delete(candidate.keyTag);
    const keyedMap = candidate.scope.entries.get(candidate.handle) as
      | Map<string, IndexEntry>
      | undefined;

    keyedMap?.delete(candidate.keyTag);
  }
  candidate.scope.runtime.keyedOrder.delete(candidate);
  candidate.scope.entriesSet.delete(candidate);
  detachAllEntryDeps(candidate);
};

const touchKeyedLru = (scope: LiveEvalScope, entry: IndexEntry) => {
  if (entry.def.kind !== 'keyed' || entry.keyTag === undefined) return;
  scope.runtime.keyedOrder.delete(entry);
  scope.runtime.keyedOrder.add(entry);

  let lru = scope.keyedLru.get(entry.handle);

  if (!lru) {
    lru = new Map();
    scope.keyedLru.set(entry.handle, lru);
  }
  lru.delete(entry.keyTag);
  lru.set(entry.keyTag, entry);

  const { maxEntries } = entry.def;

  if (lru.size <= maxEntries) return;

  const { owner } = scope.runtime;

  for (const [, candidate] of [...lru]) {
    if (lru.size <= maxEntries) break;
    if (candidate === entry) continue;

    // Cycle groups must evict atomically so no surviving participant can lose
    // its cycle partner and diverge from a fresh evaluation.
    if (candidate.cycleGroup) {
      const group = candidate.cycleGroup;
      let allEvictable = true;

      for (const member of group) {
        if (
          member.def.kind !== 'keyed' ||
          !canEvictLiveEntry(owner, member, entry, group)
        ) {
          allEvictable = false;
          break;
        }
      }
      if (!allEvictable) continue;
      for (const member of group) {
        evictSingleLiveEntry(member);
      }
      continue;
    }

    if (!canEvictLiveEntry(owner, candidate, entry)) {
      continue;
    }
    evictSingleLiveEntry(candidate);
  }
};

const collectSubtreeTypesAndIds = (
  node: Descendant | null | undefined,
  types: Set<string>,
  ids: Set<string>,
  collectIds: boolean
) => {
  if (!node || !ElementApi.isElement(node)) return;
  const stack: Element[] = [node];

  while (stack.length > 0) {
    const current = stack.pop();

    if (!current) continue;

    if (typeof current.type === 'string') {
      types.add(current.type);
    }
    if (collectIds && typeof current.id === 'string') {
      ids.add(current.id);
    }
    for (const child of current.children) {
      if (ElementApi.isElement(child)) {
        stack.push(child);
      }
    }
  }
};

const sortBucketIds = (
  ids: Iterable<string>,
  table: LiveBucketTable,
  recordsApi: ReturnType<typeof createEditorRecordsReadApi>
): readonly string[] => {
  const list = [...ids];

  if (list.length === 0) return EMPTY_IDS;

  const orderField =
    table.def.order === 'record-order'
      ? table.def.from.spec.orderField
      : undefined;

  if (!orderField) {
    list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.freeze(list);
  }

  const orderKeys = new Map<string, string | undefined>();

  for (const id of list) {
    const rec = recordsApi.get(table.def.from, id) as
      | Readonly<Record<string, unknown>>
      | undefined;
    const raw = rec?.[orderField];

    orderKeys.set(id, typeof raw === 'string' ? raw : undefined);
  }

  list.sort((aId, bId) => {
    const aKey = orderKeys.get(aId);
    const bKey = orderKeys.get(bId);

    if (aKey === undefined && bKey === undefined) {
      return aId < bId ? -1 : aId > bId ? 1 : 0;
    }
    if (aKey === undefined) return 1;
    if (bKey === undefined) return -1;

    const cmp = compareFractionalKeys(aKey, bKey);

    return cmp !== 0 ? cmp : aId < bId ? -1 : aId > bId ? 1 : 0;
  });

  return Object.freeze(list);
};

const deduplicateBucketKeys = (
  rawKeys: ReadonlyArray<string | number>
): ReadonlyArray<{ key: string | number; tag: string }> => {
  if (rawKeys.length === 0) return [];
  const seen = new Set<string>();
  const out: Array<{ key: string | number; tag: string }> = [];

  for (const key of rawKeys) {
    if (!isValidIndexKey(key)) {
      throw new TypeError(
        'defineIndex bucket keys() must return finite numbers or strings.'
      );
    }
    const tag = indexKeyTag(key);

    if (!seen.has(tag)) {
      seen.add(tag);
      out.push({ key, tag });
    }
  }

  return out;
};

const compareBucketOrder = (
  aId: string,
  aKey: string | undefined,
  bId: string,
  bKey: string | undefined
): number => {
  if (aKey === undefined && bKey === undefined) {
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  }
  if (aKey === undefined) return 1;
  if (bKey === undefined) return -1;

  const cmp = compareFractionalKeys(aKey, bKey);

  return cmp !== 0 ? cmp : aId < bId ? -1 : aId > bId ? 1 : 0;
};

const patchSortedBucketIds = (
  prevSorted: readonly string[],
  removed: ReadonlySet<string>,
  added: readonly string[],
  table: LiveBucketTable,
  orderField: string | undefined
): readonly string[] => {
  const list =
    removed.size > 0
      ? prevSorted.filter((id) => !removed.has(id))
      : [...prevSorted];

  for (const id of added) {
    const addKey = orderField ? table.entryOrderValues.get(id) : undefined;
    let lo = 0;
    let hi = list.length;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const midId = list[mid];
      const midKey = orderField ? table.entryOrderValues.get(midId) : undefined;
      const cmp = orderField
        ? compareBucketOrder(midId, midKey, id, addKey)
        : midId < id
          ? -1
          : midId > id
            ? 1
            : 0;

      if (cmp < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    list.splice(lo, 0, id);
  }

  return list.length === 0 ? EMPTY_IDS : Object.freeze(list);
};

const drainLiveBucketTable = (
  runtime: LiveIndexRuntime,
  table: LiveBucketTable,
  dirtySubscribers?: Set<IndexSubscriber>,
  overrideDocumentRecords?: RecordStore
) => {
  if (
    table.initialized &&
    table.pendingIds !== 'full' &&
    table.pendingIds.size === 0
  ) {
    return;
  }

  const recordsApi = createEditorRecordsReadApi(
    (scope) =>
      scope === 'session'
        ? getEditorSessionRecords(runtime.owner)
        : (overrideDocumentRecords ?? getEditorDocumentRecords(runtime.owner)),
    () => getCompiledEditorSchema(runtime.owner)
  );
  const orderField =
    table.def.order === 'record-order'
      ? table.def.from.spec.orderField
      : undefined;
  const affectedTags = new Set<string>();
  const removedByTag = new Map<string, Set<string>>();
  const addedByTag = new Map<string, string[]>();
  const orderChangedTags = new Set<string>();
  const isFullRebuild = !table.initialized || table.pendingIds === 'full';

  if (isFullRebuild) {
    const entries = recordsApi.entries(table.def.from);
    const staged = new Map<
      string,
      Readonly<{
        deduped: ReadonlyArray<Readonly<{ key: string | number; tag: string }>>;
        orderValue: string | undefined;
      }>
    >();

    // Stage all user keys() results before mutating table state so a throwing callback
    // never drops pending invalidation or leaves buckets half-rebuilt.
    for (const [id, record] of entries) {
      const rec = record as Readonly<Record<string, unknown>>;
      const deduped = deduplicateBucketKeys(table.def.keys(rec, id));
      const rawOrder = orderField ? rec[orderField] : undefined;

      if (deduped.length > 0) {
        staged.set(id, {
          deduped,
          orderValue: typeof rawOrder === 'string' ? rawOrder : undefined,
        });
      }
    }

    for (const tag of table.buckets.keys()) affectedTags.add(tag);
    for (const tag of table.nodes.keys()) affectedTags.add(tag);
    table.buckets.clear();
    table.entryKeys.clear();
    table.entryOrderValues.clear();
    table.keyValues.clear();

    for (const [id, { deduped, orderValue }] of staged) {
      const tags: string[] = [];

      for (const { key, tag } of deduped) {
        tags.push(tag);
        table.keyValues.set(tag, key);
        let bucket = table.buckets.get(tag);

        if (!bucket) {
          bucket = new Set();
          table.buckets.set(tag, bucket);
        }
        bucket.add(id);
        affectedTags.add(tag);
      }
      table.entryKeys.set(id, tags);
      if (orderField) {
        table.entryOrderValues.set(id, orderValue);
      }
    }

    table.initialized = true;
    table.pendingIds = new Set();
  } else {
    const staged = new Map<
      string,
      Readonly<{
        deduped: ReadonlyArray<Readonly<{ key: string | number; tag: string }>>;
        exists: boolean;
        orderValue: string | undefined;
      }>
    >();

    for (const id of table.pendingIds) {
      const record = recordsApi.get(table.def.from, id) as
        | Readonly<Record<string, unknown>>
        | undefined;
      const nextDeduped = record
        ? deduplicateBucketKeys(table.def.keys(record, id))
        : [];
      const rawOrder = orderField && record ? record[orderField] : undefined;

      staged.set(id, {
        deduped: nextDeduped,
        exists: record !== undefined,
        orderValue: typeof rawOrder === 'string' ? rawOrder : undefined,
      });
    }

    table.pendingIds = new Set();
    for (const [id, { deduped, exists, orderValue }] of staged) {
      const prevTags = table.entryKeys.get(id) ?? [];
      const prevOrderValue = orderField
        ? table.entryOrderValues.get(id)
        : undefined;
      const nextTags = deduped.map((item) => item.tag);
      const nextTagSet = new Set(nextTags);
      const prevTagSet = new Set(prevTags);
      const membershipSame =
        prevTags.length === nextTags.length &&
        prevTags.every((tag) => nextTagSet.has(tag));
      const orderSame = !orderField || prevOrderValue === orderValue;

      if (membershipSame && orderSame) {
        // Membership and sort key did not change: O(1) skip with zero bucket work.
        continue;
      }

      if (exists && nextTags.length > 0) {
        if (orderField) {
          table.entryOrderValues.set(id, orderValue);
        }
        table.entryKeys.set(id, nextTags);
      } else {
        table.entryOrderValues.delete(id);
        table.entryKeys.delete(id);
      }

      for (const oldTag of prevTags) {
        if (nextTagSet.has(oldTag)) {
          if (!orderSame) {
            affectedTags.add(oldTag);
            orderChangedTags.add(oldTag);
          }
          continue;
        }
        const bucket = table.buckets.get(oldTag);

        if (bucket) {
          bucket.delete(id);
          if (bucket.size === 0) {
            table.buckets.delete(oldTag);
            table.keyValues.delete(oldTag);
          }
        }
        affectedTags.add(oldTag);
        let rem = removedByTag.get(oldTag);

        if (!rem) {
          rem = new Set();
          removedByTag.set(oldTag, rem);
        }
        rem.add(id);
      }

      for (const { key, tag } of deduped) {
        if (prevTagSet.has(tag)) continue;
        table.keyValues.set(tag, key);
        let bucket = table.buckets.get(tag);

        if (!bucket) {
          bucket = new Set();
          table.buckets.set(tag, bucket);
        }
        bucket.add(id);
        affectedTags.add(tag);
        let add = addedByTag.get(tag);

        if (!add) {
          add = [];
          addedByTag.set(tag, add);
        }
        add.push(id);
      }
    }
  }

  const changedNodes: BucketKeyNode[] = [];

  for (const tag of affectedTags) {
    const bucket = table.buckets.get(tag);
    const prevSorted = table.sortedCache.get(tag) ?? EMPTY_IDS;
    const removed = removedByTag.get(tag);
    const added = addedByTag.get(tag);
    const canPatchIncrementally =
      !isFullRebuild &&
      !orderChangedTags.has(tag) &&
      prevSorted.length > 0 &&
      (removed?.size ?? 0) + (added?.length ?? 0) <= 16;
    const nextSorted =
      bucket && bucket.size > 0
        ? canPatchIncrementally
          ? patchSortedBucketIds(
              prevSorted,
              removed ?? new Set(),
              added ?? [],
              table,
              orderField
            )
          : sortBucketIds(bucket, table, recordsApi)
        : EMPTY_IDS;

    const node = table.nodes.get(tag);

    if (!sameStringArray(prevSorted, nextSorted)) {
      if (nextSorted.length === 0) {
        table.sortedCache.delete(tag);
      } else {
        table.sortedCache.set(tag, nextSorted);
      }
      if (node) {
        node.ids = nextSorted;
        node.changedAt = runtime.revision;
        changedNodes.push(node);
      }
    } else if (node) {
      node.ids = prevSorted;
    }

    if (
      node &&
      nextSorted.length === 0 &&
      node.reverseDependents.size === 0 &&
      node.subscribers.size === 0
    ) {
      table.nodes.delete(tag);
    }
  }

  if (changedNodes.length > 0 && dirtySubscribers) {
    propagateMaybeDirty(changedNodes, dirtySubscribers);
  }
};

const getOrCreateBucketTable = (
  runtime: LiveIndexRuntime,
  handle: EditorBucketIndex<string | number>,
  def: InternalBucketIndexDef
): LiveBucketTable => {
  let table = runtime.buckets.get(handle);

  if (table) return table;

  table = {
    buckets: new Map(),
    def,
    entryKeys: new Map(),
    entryOrderValues: new Map(),
    errorToken: 0,
    handle,
    initialized: false,
    keyValues: new Map(),
    nodes: new Map(),
    pendingIds: new Set(),
    sortedCache: new Map(),
  };
  runtime.buckets.set(handle, table);

  const setName = def.from.name;
  let setTables = runtime.bucketsByRecordSet.get(setName);

  if (!setTables) {
    setTables = new Set();
    runtime.bucketsByRecordSet.set(setName, setTables);
  }
  setTables.add(table);

  return table;
};

const getOrCreateBucketKeyNode = (
  runtime: LiveIndexRuntime,
  table: LiveBucketTable,
  key: string | number
): BucketKeyNode => {
  const tag = indexKeyTag(key);
  let node = table.nodes.get(tag);

  if (!node) {
    node = {
      bucketKey: key,
      bucketTag: tag,
      changedAt: runtime.revision,
      errorToken: 0,
      ids: table.sortedCache.get(tag) ?? EMPTY_IDS,
      kind: 'bucket-key',
      reverseDependents: new Set(),
      subscribers: new Set(),
      table,
    };
    table.nodes.set(tag, node);
  }

  return node;
};

const invalidateScopeTree = (
  runtime: LiveIndexRuntime,
  root: RootKey,
  dirtySubscribers: Set<IndexSubscriber>
) => {
  markChannelDirty(runtime.channels, `t:${root}`, dirtySubscribers);
  markChannelDirty(runtime.channels, 'at', dirtySubscribers);
  markChannelDirty(runtime.rootStructureChannels, root, dirtySubscribers);

  const typeChannels = runtime.nodeTypeChannelsByRoot.get(root);

  if (typeChannels) {
    for (const set of typeChannels.values()) {
      markEntriesDirty(set, dirtySubscribers);
    }
  }

  const nkPrefix = `nk:${root}\u0000`;

  for (const [channel, set] of runtime.channels) {
    if (channel.startsWith(nkPrefix)) {
      markEntriesDirty(set, dirtySubscribers);
    }
  }
};

const invalidateSingleScope = (
  scope: LiveEvalScope,
  dirtySubscribers: Set<IndexSubscriber>
) => {
  if (scope.entriesSet.size > 0) {
    markEntriesDirty(scope.entriesSet, dirtySubscribers);
  }
};

const invalidatePreviewScopes = (
  runtime: LiveIndexRuntime,
  dirtySubscribers: Set<IndexSubscriber>
) => {
  for (const scope of runtime.scopes.values()) {
    if (scope.lane === 'stored') continue;
    scope.lastRootChildren = undefined;
    invalidateSingleScope(scope, dirtySubscribers);
  }
};

const hasWatchedBucketNodes = (table: LiveBucketTable): boolean => {
  for (const node of table.nodes.values()) {
    if (node.subscribers.size > 0 || node.reverseDependents.size > 0) {
      return true;
    }
  }

  return false;
};

const markBucketTableDirty = (
  table: LiveBucketTable,
  dirtySubscribers: Set<IndexSubscriber>
) => {
  if (table.nodes.size === 0) return;
  const activeNodes: BucketKeyNode[] = [];

  for (const node of table.nodes.values()) {
    if (node.subscribers.size > 0 || node.reverseDependents.size > 0) {
      activeNodes.push(node);
    }
  }
  if (activeNodes.length > 0) {
    propagateMaybeDirty(activeNodes, dirtySubscribers);
  }
};

const markRecordFoldTableDirty = (
  table: LiveRecordFoldTable,
  dirtySubscribers: Set<IndexSubscriber>
) => {
  if (table.subscribers.size === 0 && table.reverseDependents.size === 0) {
    return;
  }
  propagateMaybeDirty([table], dirtySubscribers);
};

const getOrCreateRecordFoldTable = (
  runtime: LiveIndexRuntime,
  handle: EditorIndex,
  def: InternalRecordFoldIndexDef
): LiveRecordFoldTable => {
  let table = runtime.folds.get(handle);

  if (table) return table;

  table = {
    changedAt: runtime.revision,
    def,
    errorToken: 0,
    handle,
    hasValue: false,
    initialized: false,
    kind: 'record-fold',
    pendingIds: 'full',
    reverseDependents: new Set(),
    state: undefined,
    subscribers: new Set(),
    value: undefined,
  };
  runtime.folds.set(handle, table);

  const setName = resolveRecordSetName(def.from);
  let set = runtime.foldsByRecordSet.get(setName);

  if (!set) {
    set = new Set();
    runtime.foldsByRecordSet.set(setName, set);
  }
  set.add(table);

  return table;
};

const drainLiveRecordFoldTable = (
  runtime: LiveIndexRuntime,
  table: LiveRecordFoldTable,
  dirtySubscribers?: Set<IndexSubscriber>
): unknown => {
  if (
    table.initialized &&
    table.pendingIds !== 'full' &&
    table.pendingIds.size === 0
  ) {
    return table.value;
  }

  const recordsApi = createEditorRecordsReadApi(
    (scope) =>
      scope === 'session'
        ? getEditorSessionRecords(runtime.owner)
        : getEditorDocumentRecords(runtime.owner),
    () => getCompiledEditorSchema(runtime.owner)
  );
  const isFullRebuild = !table.initialized || table.pendingIds === 'full';

  if (isFullRebuild) {
    const entries = recordsApi.entries(table.def.from) as ReadonlyArray<
      readonly [string, Readonly<Record<string, unknown>>]
    >;
    const nextState = table.def.init(entries);
    const nextValue = table.def.snapshot(nextState);
    const changed = !table.hasValue || !Object.is(table.value, nextValue);

    table.state = nextState;
    table.value = nextValue;
    table.hasValue = true;
    table.initialized = true;
    table.pendingIds = new Set();

    if (changed) {
      table.changedAt = runtime.revision;
      if (dirtySubscribers) {
        markRecordFoldTableDirty(table, dirtySubscribers);
      }
    }

    return table.value;
  }

  const pendingSet = table.pendingIds;

  if (pendingSet === 'full') return table.value;
  const pending = [...pendingSet];
  const changes: InternalRecordFoldChange[] = pending.map((id) => ({
    id,
    record: recordsApi.get(table.def.from, id) as
      | Readonly<Record<string, unknown>>
      | undefined,
  }));

  let mutated: boolean;

  try {
    mutated = table.def.apply(table.state, changes);
  } catch (error) {
    table.pendingIds = 'full';
    throw error;
  }

  table.pendingIds = new Set();

  if (mutated) {
    const nextValue = table.def.snapshot(table.state);
    const changed = !table.hasValue || !Object.is(table.value, nextValue);

    table.value = nextValue;
    table.hasValue = true;
    if (changed) {
      table.changedAt = runtime.revision;
      if (dirtySubscribers) {
        markRecordFoldTableDirty(table, dirtySubscribers);
      }
    }
  }

  return table.value;
};

const createLiveIndexRuntime = (owner: Editor): LiveIndexRuntime => {
  const runtime: LiveIndexRuntime = {
    buckets: new Map(),
    bucketsByRecordSet: new Map(),
    channels: new Map(),
    configRevision: 0,
    destroy: () => {
      runtime.draftCache = null;
      runtime.scopes.clear();
      runtime.channels.clear();
      runtime.nodeTypeChannelsByRoot.clear();
      runtime.rootStructureChannels.clear();
      runtime.elementIdChannels.clear();
      runtime.buckets.clear();
      runtime.bucketsByRecordSet.clear();
      runtime.folds.clear();
      runtime.foldsByRecordSet.clear();
      runtime.keyedOrder.clear();
      ACTIVE_STACKS.delete(owner);
      PAUSED_CHAINS.delete(owner);
      ACTIVE_LIVE_INDICES.delete(owner);
      PAUSED_LIVE_INDICES.delete(owner);
      ACTIVE_EPHEMERAL_INDICES.delete(owner);
      PAUSED_EPHEMERAL_INDICES.delete(owner);
      VERIFYING_ENTRIES.delete(owner);
      PENDING_SIGNALS.delete(owner);
    },
    draftCache: null,
    elementIdChannels: new Map(),
    folds: new Map(),
    foldsByRecordSet: new Map(),
    keyedOrder: new Set(),
    nodeTypeChannelsByRoot: new Map(),
    onCommit: (commit: EditorCommit) =>
      runTelemetrySyncSpan(
        getAttachedTelemetrySink(owner),
        TelemetryOp.SalsaCommitInvalidate,
        () => {
          runtime.revision += 1;
          runtime.draftCache = null;

          const dirtySubscribers = new Set<IndexSubscriber>();

          if (commit.changed.hasAny('configuration')) {
            runtime.configRevision += 1;
            // Configuration/schema change marks all cached scope entries and bucket tables dirty.
            for (const scope of runtime.scopes.values()) {
              scope.lastRootChildren = undefined;
              invalidateSingleScope(scope, dirtySubscribers);
            }

            for (const table of runtime.buckets.values()) {
              table.pendingIds = 'full';
              markBucketTableDirty(table, dirtySubscribers);
            }
            for (const table of runtime.folds.values()) {
              table.pendingIds = 'full';
              markRecordFoldTableDirty(table, dirtySubscribers);
            }
            for (const sub of dirtySubscribers) {
              sub.notify();
            }
            return;
          }

          const isReplace = commit.changed.hasAny('replace');
          const hasRecords = commit.changed.hasAny('records');

          // 1. State fields
          if (commit.dirtyStateKeys.length > 0) {
            markChannelDirty(runtime.channels, 'asf', dirtySubscribers);
            for (const key of commit.dirtyStateKeys) {
              markChannelDirty(runtime.channels, `sf:${key}`, dirtySubscribers);
            }
          }

          // 2. Records & bucket tables (record pending IDs now; isolate any active delta
          // drain in step 7 after all tree/record/state push-marking finishes).
          const touchedBucketTables = new Set<LiveBucketTable>();
          const touchedFoldTables = new Set<LiveRecordFoldTable>();

          if (isReplace) {
            for (const [channel, set] of runtime.channels) {
              if (
                channel === 'ar' ||
                channel.startsWith('rset:') ||
                channel.startsWith('rid:') ||
                channel.startsWith('rf:')
              ) {
                markEntriesDirty(set, dirtySubscribers);
              }
            }
            for (const table of runtime.buckets.values()) {
              table.pendingIds = 'full';
              markBucketTableDirty(table, dirtySubscribers);
            }
            for (const table of runtime.folds.values()) {
              table.pendingIds = 'full';
              markRecordFoldTableDirty(table, dirtySubscribers);
            }
          } else if (hasRecords) {
            markChannelDirty(runtime.channels, 'ar', dirtySubscribers);

            for (const delta of commit.changed.records()) {
              markChannelDirty(
                runtime.channels,
                `rset:${delta.recordSet}`,
                dirtySubscribers
              );
              markChannelDirty(
                runtime.channels,
                `rid:${delta.recordSet}\u0000${delta.id}`,
                dirtySubscribers
              );
              for (const field of delta.changedFields) {
                markChannelDirty(
                  runtime.channels,
                  `rf:${delta.recordSet}\u0000${delta.id}\u0000${field}`,
                  dirtySubscribers
                );
              }

              const foldTables = runtime.foldsByRecordSet.get(delta.recordSet);

              if (foldTables) {
                for (const table of foldTables) {
                  if (table.pendingIds !== 'full') {
                    table.pendingIds.add(delta.id);
                  }
                  touchedFoldTables.add(table);
                }
              }

              const tables = runtime.bucketsByRecordSet.get(delta.recordSet);

              if (tables) {
                for (const table of tables) {
                  if (table.pendingIds !== 'full') {
                    table.pendingIds.add(delta.id);
                    if (
                      table.pendingIds.size >
                      Math.max(256, table.entryKeys.size)
                    ) {
                      table.pendingIds = 'full';
                    }
                  }
                  touchedBucketTables.add(table);
                }
              }
            }
          }

          // 3. Authored content channel
          const authoredCapability = getAuthoredSyncCapability(owner);
          const authoredChanged =
            isReplace ||
            hasRecords ||
            Boolean(authoredCapability?.writesAuthored(commit.changes)) ||
            Boolean(authoredCapability?.changesVerdicts(commit.changes));

          if (authoredChanged) {
            markChannelDirty(runtime.channels, 'auth', dirtySubscribers);
          }

          // 4. Roots registry channel
          if (
            isReplace ||
            commit.changes.createRoots.size > 0 ||
            commit.changes.deleteRoots.size > 0 ||
            commit.changed.rootPlacements().length > 0
          ) {
            markChannelDirty(runtime.channels, 'roots', dirtySubscribers);
          }

          // 5. Tree / nodeType / nodeKey / elementId / rootStructure channels per affected root
          const hasAnyDocChange =
            isReplace ||
            commit.changed.hasAny('document') ||
            commit.changes.createRoots.size > 0 ||
            commit.changes.deleteRoots.size > 0;

          if (hasAnyDocChange) {
            markChannelDirty(runtime.channels, 'at', dirtySubscribers);

            if (isReplace) {
              for (const root of new Set<RootKey>([
                MAIN_ROOT_KEY,
                ...runtime.nodeTypeChannelsByRoot.keys(),
                ...runtime.rootStructureChannels.keys(),
              ])) {
                invalidateScopeTree(runtime, root, dirtySubscribers);
              }
              for (const [channel, set] of runtime.channels) {
                if (channel.startsWith('t:') || channel.startsWith('nk:')) {
                  markEntriesDirty(set, dirtySubscribers);
                }
              }
              for (const set of runtime.elementIdChannels.values()) {
                markEntriesDirty(set, dirtySubscribers);
              }
            } else {
              const affectedRoots = new Set<RootKey>();

              for (const [root] of getInternalDocumentChangeEntries(
                commit.changes
              )) {
                affectedRoots.add(root);
              }
              for (const root of commit.changes.createRoots) {
                affectedRoots.add(root);
              }
              for (const root of commit.changes.deleteRoots) {
                affectedRoots.add(root);
              }
              if (affectedRoots.size === 0 && commit.changed.has('document')) {
                affectedRoots.add(MAIN_ROOT_KEY);
              }

              const beforeValue = getEditorCommitValue(commit, 'before');
              const afterValue = getEditorCommitValue(commit, 'after');
              const hasIdListeners = runtime.elementIdChannels.size > 0;

              for (const root of affectedRoots) {
                const publicRoot = toPublicRoot(root);
                const rootCreatedOrDeleted =
                  commit.changes.createRoots.has(root) ||
                  commit.changes.deleteRoots.has(root);

                markChannelDirty(
                  runtime.channels,
                  `t:${root}`,
                  dirtySubscribers
                );

                if (rootCreatedOrDeleted) {
                  invalidateScopeTree(runtime, root, dirtySubscribers);
                  if (hasIdListeners) {
                    for (const set of runtime.elementIdChannels.values()) {
                      markEntriesDirty(set, dirtySubscribers);
                    }
                  }
                  continue;
                }

                const typeChannels = runtime.nodeTypeChannelsByRoot.get(root);
                const rsSet = runtime.rootStructureChannels.get(root);
                const hasTypeListeners = Boolean(
                  typeChannels && typeChannels.size > 0
                );
                const hasStructureListeners = Boolean(rsSet && rsSet.size > 0);
                const classification = getInternalDocumentChangeClassification(
                  commit.changes,
                  root
                );
                const isFastPath =
                  classification !== undefined &&
                  !classification.structure &&
                  !commit.changed.has('structure', publicRoot);

                if (isFastPath && classification) {
                  const beforeSnap = getEditorCommitSnapshot(
                    commit,
                    root,
                    'before'
                  );
                  const afterSnap = getEditorCommitSnapshot(
                    commit,
                    root,
                    'after'
                  );
                  const touchedTypes = new Set<string>();
                  const touchedIds = new Set<string>();
                  const touchedKeys = new Set<NodeKey>();

                  for (const changedPath of classification.paths) {
                    for (
                      let depth = 1;
                      depth <= changedPath.length;
                      depth += 1
                    ) {
                      const subPath = changedPath.slice(0, depth) as Path;
                      const bKey = beforeSnap.index.keyAt(subPath);
                      const aKey = afterSnap.index.keyAt(subPath);

                      if (bKey) touchedKeys.add(bKey);
                      if (aKey) touchedKeys.add(aKey);

                      if (hasTypeListeners || hasIdListeners) {
                        const bNode = getDocumentValueNode(
                          beforeValue,
                          subPath,
                          root
                        );
                        const aNode = getDocumentValueNode(
                          afterValue,
                          subPath,
                          root
                        );

                        if (bNode && ElementApi.isElement(bNode)) {
                          if (hasTypeListeners) touchedTypes.add(bNode.type);
                          if (hasIdListeners && typeof bNode.id === 'string') {
                            touchedIds.add(bNode.id);
                          }
                        }
                        if (aNode && ElementApi.isElement(aNode)) {
                          if (hasTypeListeners) touchedTypes.add(aNode.type);
                          if (hasIdListeners && typeof aNode.id === 'string') {
                            touchedIds.add(aNode.id);
                          }
                        }
                      }
                    }
                  }

                  for (const key of touchedKeys) {
                    markChannelDirty(
                      runtime.channels,
                      `nk:${root}\u0000${key}`,
                      dirtySubscribers
                    );
                  }
                  if (typeChannels) {
                    for (const type of touchedTypes) {
                      markChannelDirty(typeChannels, type, dirtySubscribers);
                    }
                  }
                  if (hasIdListeners) {
                    for (const id of touchedIds) {
                      markChannelDirty(
                        runtime.elementIdChannels,
                        id,
                        dirtySubscribers
                      );
                    }
                  }
                  continue;
                }

                // Structural path: inspect changed node keys + presence + touched subtrees
                // without ever calling commit.changed.nodeKeys('path')!
                const beforeSnap = getEditorCommitSnapshot(
                  commit,
                  root,
                  'before'
                );
                const afterSnap = getEditorCommitSnapshot(
                  commit,
                  root,
                  'after'
                );
                const nodeKeys = commit.changed.nodeKeys('node', publicRoot);
                const presenceKeys = commit.changed.nodeKeys(
                  'presence',
                  publicRoot
                );
                const touchedTypes = new Set<string>();
                const touchedIds = new Set<string>();
                const presenceSet = new Set<NodeKey>(presenceKeys);

                for (const key of presenceKeys) {
                  markChannelDirty(
                    runtime.channels,
                    `nk:${root}\u0000${key}`,
                    dirtySubscribers
                  );
                  if (hasTypeListeners || hasIdListeners) {
                    const bPath = beforeSnap.index.pathOf(key);
                    const aPath = afterSnap.index.pathOf(key);

                    if (bPath) {
                      collectSubtreeTypesAndIds(
                        getDocumentValueNode(beforeValue, bPath, root),
                        touchedTypes,
                        touchedIds,
                        hasIdListeners
                      );
                    }
                    if (aPath) {
                      collectSubtreeTypesAndIds(
                        getDocumentValueNode(afterValue, aPath, root),
                        touchedTypes,
                        touchedIds,
                        hasIdListeners
                      );
                    }
                  }
                }

                for (const key of nodeKeys) {
                  markChannelDirty(
                    runtime.channels,
                    `nk:${root}\u0000${key}`,
                    dirtySubscribers
                  );
                  if (
                    !presenceSet.has(key) &&
                    (hasTypeListeners || hasIdListeners)
                  ) {
                    const bPath = beforeSnap.index.pathOf(key);
                    const aPath = afterSnap.index.pathOf(key);
                    const bNode = bPath
                      ? getDocumentValueNode(beforeValue, bPath, root)
                      : null;
                    const aNode = aPath
                      ? getDocumentValueNode(afterValue, aPath, root)
                      : null;

                    // If the node moved (path changed) or its type changed, inspect its
                    // subtree too so moved containers invalidate nested element types.
                    const pathShifted =
                      !bPath ||
                      !aPath ||
                      bPath.length !== aPath.length ||
                      bPath.some((segment, idx) => segment !== aPath[idx]);

                    if (pathShifted) {
                      collectSubtreeTypesAndIds(
                        bNode,
                        touchedTypes,
                        touchedIds,
                        hasIdListeners
                      );
                      collectSubtreeTypesAndIds(
                        aNode,
                        touchedTypes,
                        touchedIds,
                        hasIdListeners
                      );
                    } else {
                      if (bNode && ElementApi.isElement(bNode)) {
                        if (hasTypeListeners) touchedTypes.add(bNode.type);
                        if (hasIdListeners && typeof bNode.id === 'string') {
                          touchedIds.add(bNode.id);
                        }
                      }
                      if (aNode && ElementApi.isElement(aNode)) {
                        if (hasTypeListeners) touchedTypes.add(aNode.type);
                        if (hasIdListeners && typeof aNode.id === 'string') {
                          touchedIds.add(aNode.id);
                        }
                      }
                    }
                  }
                }

                if (typeChannels) {
                  for (const type of touchedTypes) {
                    markChannelDirty(typeChannels, type, dirtySubscribers);
                  }
                }
                if (hasIdListeners) {
                  for (const id of touchedIds) {
                    markChannelDirty(
                      runtime.elementIdChannels,
                      id,
                      dirtySubscribers
                    );
                  }
                }

                // Structure/path listeners: O(1) topLevelRanges check so edits strictly
                // after tracked elements do not invalidate their paths.
                if (hasStructureListeners && rsSet) {
                  const ranges = commit.changed.topLevelRanges(publicRoot);
                  const minChangedTop = ranges.length > 0 ? ranges[0][0] : 0;
                  const toDirty: IndexEntry[] = [];

                  for (const entry of rsSet) {
                    const maxTracked = entry.maxTrackedTopLevel.get(root);

                    if (
                      maxTracked === undefined ||
                      minChangedTop <= maxTracked
                    ) {
                      toDirty.push(entry);
                    }
                  }
                  if (toDirty.length > 0) {
                    markEntriesDirty(toDirty, dirtySubscribers);
                  }
                }
              }
            }
          }

          // 6. Preview lanes (`accepted` / `proposed`) run on projected trees and can
          // change on any document or authored/record commit; invalidate conservatively.
          if (hasAnyDocChange || authoredChanged) {
            invalidatePreviewScopes(runtime, dirtySubscribers);
          }

          // 7. Active bucket delta drain: runs after all pure push-marking finishes,
          // isolated per table so a throwing keys() callback can never abort commit
          // invalidation for unrelated indexes, while small record deltas stay O(delta).
          for (const table of touchedBucketTables) {
            if (!hasWatchedBucketNodes(table)) continue;
            if (
              table.initialized &&
              table.pendingIds !== 'full' &&
              table.pendingIds.size <= 64
            ) {
              try {
                drainLiveBucketTable(runtime, table, dirtySubscribers);
              } catch {
                table.errorToken += 1;
                markBucketTableDirty(table, dirtySubscribers);
              }
            } else {
              markBucketTableDirty(table, dirtySubscribers);
            }
          }

          for (const table of touchedFoldTables) {
            if (
              table.subscribers.size === 0 &&
              table.reverseDependents.size === 0
            ) {
              continue;
            }
            if (
              table.initialized &&
              table.pendingIds !== 'full' &&
              table.pendingIds.size <= 64
            ) {
              try {
                drainLiveRecordFoldTable(runtime, table, dirtySubscribers);
              } catch {
                table.errorToken += 1;
                markRecordFoldTableDirty(table, dirtySubscribers);
              }
            } else {
              markRecordFoldTableDirty(table, dirtySubscribers);
            }
          }

          for (const sub of dirtySubscribers) {
            sub.notify();
          }
        }
      ),
    owner,
    revision: 1,
    rootStructureChannels: new Map(),
    scopes: new Map(),
  };

  return runtime;
};

const getOrCreateLiveIndexRuntime = (owner: Editor): LiveIndexRuntime => {
  const store = getOwnerStore(owner) as EditorOwnerStore & {
    indexRuntime?: LiveIndexRuntime;
  };

  if (store.indexRuntime) return store.indexRuntime;

  const created = createLiveIndexRuntime(owner);

  store.indexRuntime = created;
  setEditorTxInterestBit(owner, TX_INTEREST.INDEX_RUNTIME, true);

  return created;
};

const getOrCreateLiveScope = (
  runtime: LiveIndexRuntime,
  root: RootKey,
  lane: ProjectionLane,
  editor: Editor
): LiveEvalScope => {
  const scopeKey = `${root}\u0000${lane}`;
  let scope = runtime.scopes.get(scopeKey);

  if (!scope) {
    scope = {
      entries: new WeakMap(),
      entriesSet: new Set(),
      keyedLru: new WeakMap(),
      lane,
      lastRootChildren:
        lane === 'stored' ? undefined : getChildrenSource(editor),
      root,
      runtime,
    };
    runtime.scopes.set(scopeKey, scope);
    return scope;
  }

  // O(1) safety net for preview lanes: if this scope's projected children
  // reference changed (e.g. via non-commit view/ledger refresh), dirty only this scope.
  if (lane !== 'stored') {
    const currentChildren = getChildrenSource(editor);

    if (scope.lastRootChildren !== currentChildren) {
      scope.lastRootChildren = currentChildren;
      const dirtySubs = new Set<IndexSubscriber>();

      invalidateSingleScope(scope, dirtySubs);
    }
  }

  return scope;
};

const getOrCreateLiveEntry = (
  scope: LiveEvalScope,
  handle: EditorIndex | EditorKeyedIndex<string | number>,
  def: InternalKeyedIndexDef | InternalSingletonIndexDef,
  key: string | number | undefined
): IndexEntry => {
  if (def.kind === 'singleton') {
    let entry = scope.entries.get(handle) as IndexEntry | undefined;

    if (!entry) {
      entry = {
        changedAt: 0,
        channels: new Set(),
        cycleGroup: null,
        def,
        error: undefined,
        errorToken: 0,
        handle,
        hasError: false,
        hasValue: false,
        indexDeps: new Map(),
        key: undefined,
        keyTag: undefined,
        kind: 'entry',
        maxTrackedTopLevel: new Map(),
        reverseDependents: new Set(),
        scope,
        state: 'dirty',
        subscribers: new Set(),
        value: undefined,
        verifiedAt: -1,
      };
      scope.entries.set(handle, entry);
      scope.entriesSet.add(entry);
    }

    return entry;
  }

  if (key === undefined) {
    throw new TypeError(`Keyed index "${def.name}" requires a key.`);
  }
  const tag = indexKeyTag(key);
  let keyedMap = scope.entries.get(handle) as
    | Map<string, IndexEntry>
    | undefined;

  if (!keyedMap) {
    keyedMap = new Map();
    scope.entries.set(handle, keyedMap);
  }

  let entry = keyedMap.get(tag);

  if (!entry) {
    entry = {
      changedAt: 0,
      channels: new Set(),
      cycleGroup: null,
      def,
      error: undefined,
      errorToken: 0,
      handle,
      hasError: false,
      hasValue: false,
      indexDeps: new Map(),
      key,
      keyTag: tag,
      kind: 'entry',
      maxTrackedTopLevel: new Map(),
      reverseDependents: new Set(),
      scope,
      state: 'dirty',
      subscribers: new Set(),
      value: undefined,
      verifiedAt: -1,
    };
    keyedMap.set(tag, entry);
    scope.entriesSet.add(entry);
  }

  return entry;
};

const createTrackedSchemaView = (
  editor: Editor,
  recordChannel: (channel: string) => void
): IndexSchemaView => {
  const owner = getEditorRuntimeOwner(editor);
  const baseSchema = getEditorSchema(editor);

  const track = () => {
    recordChannel('schema');
  };
  const getPropertyImpl = (...args: unknown[]) => {
    track();
    return Reflect.apply(baseSchema.getProperty, baseSchema, args);
  };

  return Object.freeze({
    allowsElementType: (
      ...args: Parameters<IndexSchemaView['allowsElementType']>
    ) => {
      track();
      return baseSchema.allowsElementType(...args);
    },
    element: (...args: Parameters<IndexSchemaView['element']>) => {
      track();
      return baseSchema.element(...args);
    },
    elementType: (plugin: PluginReference | string) => {
      track();
      const pluginState = getPluginState(owner);
      const registry = getPluginRegistry(owner);
      const registered =
        typeof plugin === 'string'
          ? registry.plugins.get(plugin)
          : resolvePluginByDescriptor(owner, registry, plugin);
      const record = registered
        ? (pluginState.records.get(registered.name) ??
          (Reflect.get(registered, Symbol.for('editor.plugin.foldedMember')) as
            | {
                createPortal?: (
                  editor: Editor,
                  descriptor: PluginReference
                ) => unknown;
                definition: { schema?: unknown };
                descriptor: PluginReference;
              }
            | undefined))
        : undefined;

      if (!record) return undefined;

      const portal = record.createPortal?.(owner, record.descriptor) as
        | Readonly<{ schema?: Readonly<{ type?: unknown }> }>
        | undefined;

      if (typeof portal?.schema?.type === 'string') {
        return portal.schema.type;
      }

      const elements = (
        record.definition.schema as
          | Readonly<{ elements?: Readonly<Record<string, unknown>> }>
          | undefined
      )?.elements;

      if (elements) {
        const keys = Object.keys(elements);

        if (keys.length === 1) return keys[0];
      }

      return undefined;
    },
    getElementBehavior: (
      ...args: Parameters<IndexSchemaView['getElementBehavior']>
    ) => {
      track();
      return baseSchema.getElementBehavior(...args);
    },
    getElementContentRoots: (
      ...args: Parameters<IndexSchemaView['getElementContentRoots']>
    ) => {
      track();
      return baseSchema.getElementContentRoots(...args);
    },
    getElementSlicePolicy: (
      ...args: Parameters<IndexSchemaView['getElementSlicePolicy']>
    ) => {
      track();
      return baseSchema.getElementSlicePolicy(...args);
    },
    getProperty: getPropertyImpl as IndexSchemaView['getProperty'],
    getVocabulary: () => {
      track();
      return baseSchema.getVocabulary();
    },
    hasContentRoots: (
      ...args: Parameters<IndexSchemaView['hasContentRoots']>
    ) => {
      track();
      return baseSchema.hasContentRoots(...args);
    },
    identity: () => {
      track();
      return baseSchema.identity();
    },
    isAtom: (...args: Parameters<IndexSchemaView['isAtom']>) => {
      track();
      return baseSchema.isAtom(...args);
    },
    isBlock: (...args: Parameters<IndexSchemaView['isBlock']>) => {
      track();
      return baseSchema.isBlock(...args);
    },
    isElementTypeInGroup: (
      ...args: Parameters<IndexSchemaView['isElementTypeInGroup']>
    ) => {
      track();
      return baseSchema.isElementTypeInGroup(...args);
    },
    isInline: (...args: Parameters<IndexSchemaView['isInline']>) => {
      track();
      return baseSchema.isInline(...args);
    },
    isInstalled: (plugin: PluginReference | string) => {
      track();
      const registry = getPluginRegistry(owner);

      if (typeof plugin === 'string') {
        return (
          getPluginState(owner).records.has(plugin) ||
          registry.plugins.has(plugin)
        );
      }

      return resolvePluginByDescriptor(owner, registry, plugin) !== undefined;
    },
    isIsolating: (...args: Parameters<IndexSchemaView['isIsolating']>) => {
      track();
      return baseSchema.isIsolating(...args);
    },
    isMarkableVoid: (
      ...args: Parameters<IndexSchemaView['isMarkableVoid']>
    ) => {
      track();
      return baseSchema.isMarkableVoid(...args);
    },
    isObject: (...args: Parameters<IndexSchemaView['isObject']>) => {
      track();
      return baseSchema.isObject(...args);
    },
    isReadOnly: (...args: Parameters<IndexSchemaView['isReadOnly']>) => {
      track();
      return baseSchema.isReadOnly(...args);
    },
    isSelectable: (...args: Parameters<IndexSchemaView['isSelectable']>) => {
      track();
      return baseSchema.isSelectable(...args);
    },
    isVoid: (...args: Parameters<IndexSchemaView['isVoid']>) => {
      track();
      return baseSchema.isVoid(...args);
    },
    property: ((...args: unknown[]) => {
      track();
      return (baseSchema.property as (...inner: unknown[]) => unknown)(...args);
    }) as IndexSchemaView['property'],
  });
};

const createTrackedContext = (
  editor: Editor,
  activeRoot: RootKey,
  frozenDocument: EditorDocumentValue | null,
  recordChannel: (channel: string) => void,
  recordMaxTopLevel: (root: RootKey, topIndex: number) => void,
  readNestedIndex: EditorIndexReader
): IndexReadContext => {
  const owner = getEditorRuntimeOwner(editor);
  const schemaView = createTrackedSchemaView(editor, recordChannel);

  const activeLens = getActiveLensProjection(owner);
  const lensRecordsApi =
    activeLens && frozenDocument === activeLens.document
      ? (activeLens.readRecords as IndexReadRecordsApi)
      : null;

  const recordsApi =
    lensRecordsApi ??
    createEditorRecordsReadApi(
      (scope) => {
        if (frozenDocument) {
          return scope === 'session'
            ? EMPTY_RECORD_STORE
            : getValueRecords(frozenDocument);
        }

        return scope === 'session'
          ? getEditorSessionRecords(owner)
          : getEditorDocumentRecords(owner);
      },
      () => getCompiledEditorSchema(owner)
    );

  const resolveRoot = (root?: NamedRootKey): RootKey =>
    root === undefined ? activeRoot : toInternalRoot(root);

  const readNodeAtPath = (root: RootKey, path: Path): ReadNode | undefined =>
    withEditorRootChildren(
      owner,
      root,
      () => (getLiveNode(owner, path) ?? undefined) as ReadNode | undefined
    );

  const nodesApi: IndexReadNodesApi = Object.freeze({
    ancestors: (key: NodeKey, root?: NamedRootKey) => {
      const targetRoot = resolveRoot(root);

      recordChannel(`nk:${targetRoot}\u0000${key}`);
      return withEditorRootChildren(owner, targetRoot, () => {
        const path = getPathByNodeKey(owner, key);

        if (!path || path.length <= 1) return Object.freeze([]);
        recordChannel(`rs:${targetRoot}`);
        recordMaxTopLevel(targetRoot, path[0]);

        const result: ReadElement[] = [];

        for (let depth = 1; depth < path.length; depth += 1) {
          const ancPath = path.slice(0, depth) as Path;
          const ancNode = getLiveNode(owner, ancPath);

          if (ancNode && ElementApi.isElement(ancNode)) {
            const ancKey = getEditorNodeKeyForNode(owner, ancNode);

            if (ancKey) {
              recordChannel(`nk:${targetRoot}\u0000${ancKey}`);
            }
            result.push(ancNode as ReadElement);
          }
        }

        return Object.freeze(result);
      });
    },
    byId: (id: string): EditorElementEntry | null => {
      recordChannel(`eid:${id}`);
      const holder = lookupElementId(owner, id);

      if (!holder) return null;
      const targetRoot = holder.root;

      recordChannel(`nk:${targetRoot}\u0000${holder.key}`);
      recordChannel(`rs:${targetRoot}`);
      if (holder.path.length > 0) {
        recordMaxTopLevel(targetRoot, holder.path[0]);
      }

      const node = readNodeAtPath(targetRoot, holder.path);

      if (!node || !ElementApi.isElement(node)) return null;

      return Object.freeze({
        key: holder.key,
        node,
        path: holder.path,
        ...(targetRoot === MAIN_ROOT_KEY ? {} : { root: targetRoot }),
      });
    },
    byType: ((
      types: string | readonly string[],
      options?: Readonly<{ paths?: boolean; root?: NamedRootKey }>
    ) => {
      const targetRoot = resolveRoot(options?.root);
      const typeList = typeof types === 'string' ? [types] : types;
      const includePaths = options?.paths === true;

      for (const type of typeList) {
        recordChannel(`nt:${targetRoot}\u0000${type}`);
      }
      if (includePaths) {
        recordChannel(`rs:${targetRoot}`);
      }
      if (typeList.length === 0) return Object.freeze([]);

      const entries = getEditorRuntimeElementEntries(
        owner,
        typeList,
        targetRoot
      );

      if (entries.length === 0) {
        if (includePaths) {
          recordMaxTopLevel(targetRoot, -1);
        }
        return Object.freeze([]);
      }

      let maxTop = -1;
      const result: Array<IndexElementEntry | IndexElementPathEntry> = [];

      withEditorRootChildren(owner, targetRoot, () => {
        for (const entry of entries) {
          const node = getLiveNode(owner, entry.path);

          if (!node || !ElementApi.isElement(node)) continue;
          if (entry.path.length > 0 && entry.path[0] > maxTop) {
            maxTop = entry.path[0];
          }
          if (includePaths) {
            result.push(
              Object.freeze({
                key: entry.nodeKey,
                node,
                path: entry.path,
              })
            );
          } else {
            result.push(
              Object.freeze({
                key: entry.nodeKey,
                node,
              })
            );
          }
        }
      });

      if (includePaths) {
        recordMaxTopLevel(targetRoot, maxTop);
      }

      return Object.freeze(result);
    }) as IndexReadNodesApi['byType'],
    children: (root?: NamedRootKey) => {
      const targetRoot = resolveRoot(root);

      recordChannel(`t:${targetRoot}`);
      if (targetRoot === MAIN_ROOT_KEY) {
        return getEditorDocumentRoots(owner)[MAIN_ROOT_KEY] as ReadValue;
      }

      return (readNamedRootChildren(
        getEditorDocumentRoots(owner),
        targetRoot
      ) ?? Object.freeze([])) as ReadValue;
    },
    isContent: (node: Node) => {
      recordChannel('auth');
      return isEditorContent(owner, node);
    },
    node: (key: NodeKey, root?: NamedRootKey) => {
      const targetRoot = resolveRoot(root);

      recordChannel(`nk:${targetRoot}\u0000${key}`);
      return withEditorRootChildren(owner, targetRoot, () => {
        const path = getPathByNodeKey(owner, key);

        return path
          ? ((getLiveNode(owner, path) ?? undefined) as ReadNode | undefined)
          : undefined;
      });
    },
    path: (key: NodeKey, root?: NamedRootKey) => {
      const targetRoot = resolveRoot(root);

      recordChannel(`nk:${targetRoot}\u0000${key}`);
      recordChannel(`rs:${targetRoot}`);
      return withEditorRootChildren(owner, targetRoot, () => {
        const path = getPathByNodeKey(owner, key);

        if (path && path.length > 0) {
          recordMaxTopLevel(targetRoot, path[0]);
        } else {
          recordMaxTopLevel(targetRoot, -1);
        }

        return path ?? undefined;
      });
    },
  });

  const trackedRecordsApi: IndexReadRecordsApi = Object.freeze({
    count: (set) => {
      recordChannel(`rset:${resolveRecordSetName(set)}`);
      return recordsApi.count(set);
    },
    entries: ((set: string | RecordSetHandle) => {
      recordChannel(`rset:${resolveRecordSetName(set)}`);
      return (recordsApi.entries as (s: string | RecordSetHandle) => unknown)(
        set
      );
    }) as IndexReadRecordsApi['entries'],
    get: ((set: string | RecordSetHandle, id: string) => {
      recordChannel(`rid:${resolveRecordSetName(set)}\u0000${id}`);
      return (
        recordsApi.get as (s: string | RecordSetHandle, k: string) => unknown
      )(set, id);
    }) as IndexReadRecordsApi['get'],
    getField: (set: string | RecordSetHandle, id: string, field: string) => {
      const setName = resolveRecordSetName(set);

      recordChannel(`rf:${setName}\u0000${id}\u0000${field}`);
      const record = (
        recordsApi.get as (
          s: string | RecordSetHandle,
          k: string
        ) => Readonly<Record<string, EditorJsonValue>> | undefined
      )(set, id);

      return record && Object.hasOwn(record, field) ? record[field] : undefined;
    },
    has: (set, id) => {
      recordChannel(`rid:${resolveRecordSetName(set)}\u0000${id}`);
      return recordsApi.has(set, id);
    },
    ids: (set) => {
      recordChannel(`rset:${resolveRecordSetName(set)}`);
      return recordsApi.ids(set);
    },
    ordered: ((set: string | RecordSetHandle) => {
      recordChannel(`rset:${resolveRecordSetName(set)}`);
      return (recordsApi.ordered as (s: string | RecordSetHandle) => unknown)(
        set
      );
    }) as IndexReadRecordsApi['ordered'],
  });

  const readContentText = (node: Descendant): string => {
    if (TextApi.isText(node)) {
      return isEditorContent(owner, node) ? node.text : '';
    }
    if (!isEditorContent(owner, node) || schemaView.isVoid(node)) {
      return '';
    }
    let text = '';

    for (const child of node.children) {
      text += readContentText(child);
    }

    return text;
  };

  return Object.freeze({
    getField: <TValue>(field: EditorStateField<TValue>): TValue => {
      recordChannel(`sf:${field.key}`);
      if (frozenDocument) {
        return readStateFieldFromDocumentValue(owner, field, frozenDocument);
      }

      return getStateView(owner).getField(field);
    },
    index: readNestedIndex,
    key: (node: Descendant): NodeKey => getEditorNodeKeyForNode(owner, node),
    nodes: nodesApi,
    records: trackedRecordsApi,
    root: toPublicRoot(activeRoot),
    roots: () => {
      recordChannel('roots');
      return getStateView(owner).roots();
    },
    schema: schemaView,
    text: Object.freeze({
      content: (node: Descendant): string => {
        recordChannel('auth');
        return readContentText(node);
      },
    }),
    value: () => {
      recordChannel('at');
      recordChannel('roots');
      recordChannel('ar');
      recordChannel('asf');
      if (frozenDocument) {
        return frozenDocument;
      }

      return withEditorDocumentProjection(owner, undefined, () =>
        getEditorDocumentValue(owner)
      );
    },
  });
};

const commitEntryValue = (
  entry: IndexEntry,
  nextValue: unknown,
  nextChannels: Set<string>,
  nextIndexDeps: Map<DependencyNode, UpstreamDep>,
  nextMaxTopLevel: Map<RootKey, number>,
  startRevision: number
) => {
  const { runtime } = entry.scope;

  // Guard against re-entrant mutations during compute: do not mark clean at stale revision.
  if (runtime.revision !== startRevision) {
    entry.state = 'dirty';
    return nextValue;
  }

  applyEntryDeps(entry, nextChannels, nextIndexDeps, nextMaxTopLevel);

  const unchanged =
    entry.hasValue &&
    !entry.hasError &&
    entry.def.equals(entry.value, nextValue);

  const activeSink = getActiveTelemetrySink();

  if (activeSink !== null) {
    activeSink.countWorkByIndex(
      TELEMETRY_WORK_COUNTER_INDEX.salsaRecomputes,
      1
    );
  }

  if (unchanged) {
    // Salsa early cutoff: backdate changedAt and keep the exact previous reference!
    if (activeSink !== null) {
      activeSink.countWorkByIndex(
        TELEMETRY_WORK_COUNTER_INDEX.salsaEarlyCutoffs,
        1
      );
    }
    entry.verifiedAt = runtime.revision;
    entry.state = 'clean';
    touchKeyedLru(entry.scope, entry);
    return entry.value;
  }

  entry.value = nextValue;
  entry.hasValue = true;
  entry.hasError = false;
  entry.error = undefined;
  entry.verifiedAt = runtime.revision;
  entry.changedAt = runtime.revision;
  entry.state = 'clean';
  touchKeyedLru(entry.scope, entry);
  if (entry.def.kind === 'keyed') {
    getAttachedMemoryGovernor(runtime.owner)?.markDirty();
  }

  return nextValue;
};

const commitEntryError = (
  entry: IndexEntry,
  error: unknown,
  nextChannels: Set<string>,
  nextIndexDeps: Map<DependencyNode, UpstreamDep>,
  nextMaxTopLevel: Map<RootKey, number>,
  startRevision: number
) => {
  const { runtime } = entry.scope;

  if (runtime.revision !== startRevision) {
    entry.state = 'dirty';
    return;
  }

  applyEntryDeps(entry, nextChannels, nextIndexDeps, nextMaxTopLevel);
  entry.hasError = true;
  entry.error = error;
  entry.errorToken += 1;
  entry.verifiedAt = runtime.revision;
  entry.changedAt = runtime.revision;
  entry.state = 'clean';
  touchKeyedLru(entry.scope, entry);
};

const recordUpstreamIntoActiveFrame = (owner: Editor, node: DependencyNode) => {
  const stack = getActiveStack(owner);
  const top = stack.at(-1);

  if (!top) return;
  top.indexDeps.set(node, {
    node,
    seenChangedAt: node.changedAt,
    seenErrorToken: node.errorToken,
  });
};

const resolveLiveCycle = (
  editor: Editor,
  owner: Editor,
  headEntry: IndexEntry,
  error: CycleDetectedError,
  startRevision: number
): unknown => {
  PENDING_SIGNALS.delete(owner);
  const participantList: IndexEntry[] = [];
  const participantEntries = new Set<DependencyNode>();

  for (const p of error.participants) {
    if (p.entry && !participantEntries.has(p.entry)) {
      participantEntries.add(p.entry);
      participantList.push(p.entry);
    }
  }

  const sharedChannels = new Set<string>();
  const sharedIndexDeps = new Map<DependencyNode, UpstreamDep>();
  const sharedMaxTopLevel = new Map<RootKey, number>();

  for (const p of error.participants) {
    for (const ch of p.channels) sharedChannels.add(ch);
    for (const [root, maxTop] of p.maxTrackedTopLevel) {
      const prev = sharedMaxTopLevel.get(root);

      if (prev === undefined || maxTop > prev) {
        sharedMaxTopLevel.set(root, maxTop);
      }
    }
    for (const [depNode, depInfo] of p.indexDeps) {
      if (!participantEntries.has(depNode)) {
        sharedIndexDeps.set(depNode, depInfo);
      }
    }
  }

  // Pin every participant during atomic cycle resolution so LRU eviction cannot
  // drop any participant while fallbacks evaluate or commit.
  const verifying = getVerifyingEntries(owner);
  const addedToVerifying: IndexEntry[] = [];

  for (const pEntry of participantList) {
    if (!verifying.has(pEntry)) {
      verifying.add(pEntry);
      addedToVerifying.push(pEntry);
    }
  }

  // Detach the outer live chain state so fallback reads inside onCycle get a
  // clean trampoline (handling >400-deep chains without leaking restart signals).
  const savedActiveStack = ACTIVE_STACKS.get(owner);
  const savedActiveMap = ACTIVE_LIVE_INDICES.get(owner);
  const savedPausedChain = PAUSED_CHAINS.get(owner);
  const savedPausedMap = PAUSED_LIVE_INDICES.get(owner);
  const savedPendingSignal = PENDING_SIGNALS.get(owner);

  ACTIVE_STACKS.set(owner, []);
  ACTIVE_LIVE_INDICES.set(owner, new Map());
  PAUSED_CHAINS.set(owner, []);
  PAUSED_LIVE_INDICES.set(owner, new Map());
  PENDING_SIGNALS.delete(owner);

  const readNestedForOnCycle: EditorIndexReader = ((
    nestedHandle: InternalAnyIndexHandle,
    nestedKey?: string | number
  ) => {
    const nestedDef = getIndexDefinition(nestedHandle);
    const runtime = getOrCreateLiveIndexRuntime(owner);
    const lane = getReadProjectionLane(owner);
    const activeRoot = getActiveRootKey(owner);
    let depNode: DependencyNode | null = null;

    if (nestedDef.kind === 'bucket' && isValidIndexKey(nestedKey)) {
      const table = getOrCreateBucketTable(
        runtime,
        nestedHandle as EditorBucketIndex<string | number>,
        nestedDef
      );

      depNode = getOrCreateBucketKeyNode(runtime, table, nestedKey);
    } else if (
      nestedDef.kind === 'singleton' ||
      (nestedDef.kind === 'keyed' && isValidIndexKey(nestedKey))
    ) {
      const scope = getOrCreateLiveScope(runtime, activeRoot, lane, owner);

      depNode = getOrCreateLiveEntry(
        scope,
        nestedHandle as EditorIndex | EditorKeyedIndex<string | number>,
        nestedDef,
        nestedKey
      );
      if (participantEntries.has(depNode)) {
        throw new EditorIndexCycleError(error.canonicalCycle);
      }
    }

    try {
      return readEditorIndex(editor, nestedHandle, nestedKey);
    } finally {
      if (depNode && !participantEntries.has(depNode)) {
        sharedIndexDeps.set(depNode, {
          node: depNode,
          seenChangedAt: depNode.changedAt,
          seenErrorToken: depNode.errorToken,
        });
      }
    }
  }) as EditorIndexReader;

  const staged: Array<{ entry: IndexEntry; value: unknown }> = [];

  try {
    for (const p of error.participants) {
      const pEntry = p.entry;

      if (!pEntry || p.def.kind !== 'keyed' || !p.def.onCycle) continue;
      if (p.key === undefined) continue;
      const pCtx = createTrackedContext(
        editor,
        pEntry.scope.root,
        null,
        (ch) => sharedChannels.add(ch),
        (root, top) => {
          const prev = sharedMaxTopLevel.get(root);

          if (prev === undefined || top > prev) {
            sharedMaxTopLevel.set(root, top);
          }
        },
        readNestedForOnCycle
      );
      const val = p.def.onCycle(pCtx, p.key, error.canonicalCycle);
      const leakedSignal = PENDING_SIGNALS.get(owner);

      if (leakedSignal) {
        PENDING_SIGNALS.delete(owner);
        throw leakedSignal;
      }
      staged.push({ entry: pEntry, value: val });
    }
  } finally {
    if (savedActiveStack) ACTIVE_STACKS.set(owner, savedActiveStack);
    else ACTIVE_STACKS.delete(owner);
    if (savedActiveMap) ACTIVE_LIVE_INDICES.set(owner, savedActiveMap);
    else ACTIVE_LIVE_INDICES.delete(owner);
    if (savedPausedChain) PAUSED_CHAINS.set(owner, savedPausedChain);
    else PAUSED_CHAINS.delete(owner);
    if (savedPausedMap) PAUSED_LIVE_INDICES.set(owner, savedPausedMap);
    else PAUSED_LIVE_INDICES.delete(owner);
    if (savedPendingSignal) PENDING_SIGNALS.set(owner, savedPendingSignal);
    else PENDING_SIGNALS.delete(owner);
    for (const item of addedToVerifying) {
      verifying.delete(item);
    }
  }

  // Commit all participants atomically with the shared dependency union and
  // shared cycleGroup so changing any participant's input or fallback dirties
  // the entire cycle together.
  const cycleGroup = new Set(participantList);
  let headResult: unknown;

  for (const { entry: pEntry, value: val } of staged) {
    const committed = commitEntryValue(
      pEntry,
      val,
      new Set(sharedChannels),
      new Map(sharedIndexDeps),
      new Map(sharedMaxTopLevel),
      startRevision
    );

    if (pEntry.scope.runtime.revision === startRevision) {
      pEntry.cycleGroup = cycleGroup;
    }
    if (pEntry === headEntry) {
      headResult = committed;
    }
  }

  return headResult;
};

const evaluateLiveEntryOnce = (
  editor: Editor,
  entry: IndexEntry,
  readNestedIndex: EditorIndexReader
): unknown => {
  const { scope } = entry;
  const { runtime } = scope;
  const { owner } = runtime;
  const activeStack = getActiveStack(owner);
  const pausedChain = getPausedChain(owner);

  // 1. O(1) cycle check across paused + active chains
  const pausedIdx = PAUSED_LIVE_INDICES.get(owner)?.get(entry);
  const activeIdx =
    pausedIdx === undefined
      ? ACTIVE_LIVE_INDICES.get(owner)?.get(entry)
      : undefined;

  if (pausedIdx !== undefined || activeIdx !== undefined) {
    const participants =
      pausedIdx !== undefined
        ? [...pausedChain.slice(pausedIdx), ...activeStack]
        : activeStack.slice(activeIdx);
    const canonicalCycle = canonicalizeCycle(participants);
    const allHaveOnCycle = participants.every(
      (p) => p.def.kind === 'keyed' && p.def.onCycle !== undefined
    );

    if (!allHaveOnCycle) {
      throw new EditorIndexCycleError(canonicalCycle);
    }
    const signal = new CycleDetectedError(
      entry,
      entry.handle,
      '',
      participants,
      canonicalCycle
    );

    PENDING_SIGNALS.set(owner, signal);
    throw signal;
  }

  // 2. Depth-guarded trampoline for deep cold chains
  if (activeStack.length >= MAX_SYNC_EVAL_DEPTH) {
    const signal = new EvalDepthRestartError(entry, [...activeStack]);

    PENDING_SIGNALS.set(owner, signal);
    throw signal;
  }

  const startRevision = runtime.revision;
  const frame: ActiveFrame = {
    channels: new Set(),
    def: entry.def,
    entry,
    ephemeralKey: '',
    handle: entry.handle,
    indexDeps: new Map(),
    key: entry.key,
    maxTrackedTopLevel: new Map(),
  };

  const recordChannel = (channel: string) => {
    frame.channels.add(channel);
  };
  const recordMaxTopLevel = (root: RootKey, topIndex: number) => {
    const prev = frame.maxTrackedTopLevel.get(root);

    if (prev === undefined || topIndex > prev) {
      frame.maxTrackedTopLevel.set(root, topIndex);
    }
  };

  const ctx = createTrackedContext(
    editor,
    scope.root,
    null,
    recordChannel,
    recordMaxTopLevel,
    readNestedIndex
  );

  pushActiveLiveFrame(owner, frame);
  try {
    const nextValue =
      entry.def.kind === 'singleton'
        ? entry.def.compute(ctx)
        : entry.def.compute(ctx, entry.key as string | number);

    // If user compute caught an internal trampoline/cycle signal via try/catch,
    // discard the swallowed return value and resume unwinding the real signal!
    const pendingSignal = PENDING_SIGNALS.get(owner);

    if (pendingSignal) {
      if (
        pendingSignal instanceof CycleDetectedError &&
        pendingSignal.headEntry === entry
      ) {
        return resolveLiveCycle(
          editor,
          owner,
          entry,
          pendingSignal,
          startRevision
        );
      }
      throw pendingSignal;
    }

    entry.cycleGroup = null;
    return commitEntryValue(
      entry,
      nextValue,
      frame.channels,
      frame.indexDeps,
      frame.maxTrackedTopLevel,
      startRevision
    );
  } catch (error) {
    const pendingSignal = PENDING_SIGNALS.get(owner);
    const effectiveError = pendingSignal ?? error;

    if (effectiveError instanceof EvalDepthRestartError) {
      throw effectiveError;
    }
    if (effectiveError instanceof EphemeralDepthRestartError) {
      throw effectiveError;
    }
    if (effectiveError instanceof CycleDetectedError) {
      if (effectiveError.headEntry !== entry) {
        // Unwind intermediate cycle frames without committing partial results!
        throw effectiveError;
      }

      return resolveLiveCycle(
        editor,
        owner,
        entry,
        effectiveError,
        startRevision
      );
    }

    entry.cycleGroup = null;
    commitEntryError(
      entry,
      effectiveError,
      frame.channels,
      frame.indexDeps,
      frame.maxTrackedTopLevel,
      startRevision
    );
    throw effectiveError;
  } finally {
    popActiveLiveFrame(owner);
  }
};

const verifyOrEvaluateLiveEntry = (
  editor: Editor,
  rootEntry: IndexEntry,
  readNestedIndex: EditorIndexReader
): unknown => {
  const { owner } = rootEntry.scope.runtime;
  const activeStack = getActiveStack(owner);

  // Fast O(1) clean hit
  if (rootEntry.state === 'clean') {
    touchKeyedLru(rootEntry.scope, rootEntry);
    if (rootEntry.hasError) throw rootEntry.error;
    return rootEntry.value;
  }

  // Iterative verification for `maybeDirty` subgraphs (zero recursion depth!)
  if (rootEntry.state === 'maybeDirty') {
    type VerifyFrame = {
      deps: readonly UpstreamDep[];
      depIndex: number;
      entry: IndexEntry;
    };
    const verifying = getVerifyingEntries(owner);
    const vStack: VerifyFrame[] = [
      {
        depIndex: 0,
        deps: [...rootEntry.indexDeps.values()],
        entry: rootEntry,
      },
    ];
    const inVerify = new Set<IndexEntry>([rootEntry]);
    const addedToVerifying: IndexEntry[] = [];

    if (!verifying.has(rootEntry)) {
      verifying.add(rootEntry);
      addedToVerifying.push(rootEntry);
    }

    try {
      while (vStack.length > 0) {
        const top = vStack.at(-1);

        if (!top) break;
        const current = top.entry;

        if (current.state === 'clean') {
          vStack.pop();
          inVerify.delete(current);
          continue;
        }

        if (current.state === 'dirty') {
          vStack.pop();
          inVerify.delete(current);
          if (current === rootEntry) {
            runEntryWithTrampoline(editor, current, readNestedIndex);
          } else {
            try {
              runEntryWithTrampoline(editor, current, readNestedIndex);
            } catch (error) {
              if (
                error instanceof EvalDepthRestartError ||
                error instanceof EphemeralDepthRestartError ||
                error instanceof CycleDetectedError
              ) {
                throw error;
              }
              // Upstream memoized error: continue verifying so parent sees errorToken
              // change and recomputes inside its own try/catch or advances its own token.
            }
          }
          continue;
        }

        // current.state === 'maybeDirty'
        let needsRecompute = false;
        let pushedChild = false;

        while (top.depIndex < top.deps.length) {
          const dep = top.deps[top.depIndex];

          if (dep.node.kind === 'record-fold') {
            const fTable = dep.node as LiveRecordFoldTable;
            let drainErrored = false;

            try {
              drainLiveRecordFoldTable(current.scope.runtime, fTable);
            } catch {
              fTable.errorToken += 1;
              drainErrored = true;
            }
            if (
              drainErrored ||
              fTable.changedAt !== dep.seenChangedAt ||
              fTable.errorToken !== dep.seenErrorToken
            ) {
              needsRecompute = true;
              break;
            }
            top.depIndex += 1;
            continue;
          }

          if (dep.node.kind === 'bucket-key') {
            const bNode = dep.node as BucketKeyNode;
            let drainErrored = false;

            try {
              drainLiveBucketTable(current.scope.runtime, bNode.table);
            } catch {
              bNode.table.errorToken += 1;
              bNode.errorToken = bNode.table.errorToken;
              drainErrored = true;
            }
            if (
              drainErrored ||
              bNode.changedAt !== dep.seenChangedAt ||
              bNode.errorToken !== dep.seenErrorToken
            ) {
              needsRecompute = true;
              break;
            }
            top.depIndex += 1;
            continue;
          }

          const depEntry = dep.node as IndexEntry;

          if (depEntry.state !== 'clean') {
            if (inVerify.has(depEntry)) {
              needsRecompute = true;
              break;
            }
            inVerify.add(depEntry);
            if (!verifying.has(depEntry)) {
              verifying.add(depEntry);
              addedToVerifying.push(depEntry);
            }
            vStack.push({
              depIndex: 0,
              deps: [...depEntry.indexDeps.values()],
              entry: depEntry,
            });
            pushedChild = true;
            break;
          }

          if (
            depEntry.changedAt !== dep.seenChangedAt ||
            depEntry.errorToken !== dep.seenErrorToken
          ) {
            needsRecompute = true;
            break;
          }
          top.depIndex += 1;
        }

        if (pushedChild) continue;

        vStack.pop();
        inVerify.delete(current);

        if (needsRecompute) {
          if (current === rootEntry) {
            runEntryWithTrampoline(editor, current, readNestedIndex);
          } else {
            try {
              runEntryWithTrampoline(editor, current, readNestedIndex);
            } catch (error) {
              if (
                error instanceof EvalDepthRestartError ||
                error instanceof EphemeralDepthRestartError ||
                error instanceof CycleDetectedError
              ) {
                throw error;
              }
            }
          }
        } else {
          current.state = 'clean';
          current.verifiedAt = current.scope.runtime.revision;
          touchKeyedLru(current.scope, current);
        }
      }
    } finally {
      for (const item of addedToVerifying) {
        verifying.delete(item);
      }
    }

    if (rootEntry.hasError) throw rootEntry.error;
    return rootEntry.value;
  }

  // rootEntry.state === 'dirty'
  if (activeStack.length > 0) {
    return evaluateLiveEntryOnce(editor, rootEntry, readNestedIndex);
  }

  return runEntryWithTrampoline(editor, rootEntry, readNestedIndex);
};

const runEntryWithTrampoline = (
  editor: Editor,
  entry: IndexEntry,
  readNestedIndex: EditorIndexReader
): unknown => {
  const { owner } = entry.scope.runtime;
  const activeStack = getActiveStack(owner);

  // If already nested inside an outer trampoline, delegate directly so the outer
  // trampoline handles EvalDepthRestartError cleanly.
  if (activeStack.length > 0) {
    return evaluateLiveEntryOnce(editor, entry, readNestedIndex);
  }

  const pausedChain = getPausedChain(owner);
  const initialPausedLen = pausedChain.length;
  const verifying = getVerifyingEntries(owner);
  const worklist: Array<{
    entry: IndexEntry;
    pausedSlice: readonly ActiveFrame[];
  }> = [{ entry, pausedSlice: [] }];
  const addedToVerifying: IndexEntry[] = [];
  const protect = (target: IndexEntry) => {
    if (!verifying.has(target)) {
      verifying.add(target);
      addedToVerifying.push(target);
    }
  };

  protect(entry);

  try {
    while (worklist.length > 0) {
      const currentItem = worklist.at(-1);

      if (!currentItem) break;
      const current = currentItem.entry;

      if (current.state === 'clean') {
        worklist.pop();
        popPausedLiveSlice(owner, currentItem.pausedSlice.length);
        continue;
      }

      try {
        evaluateLiveEntryOnce(editor, current, readNestedIndex);
        worklist.pop();
        popPausedLiveSlice(owner, currentItem.pausedSlice.length);
      } catch (error) {
        const pendingSignal = PENDING_SIGNALS.get(owner);
        const effectiveError = pendingSignal ?? error;

        if (effectiveError instanceof EvalDepthRestartError) {
          PENDING_SIGNALS.delete(owner);
          clearActiveLiveFrames(owner);
          const { snapshotFrames } = effectiveError;

          pushPausedLiveSlice(owner, snapshotFrames);
          protect(effectiveError.target);
          worklist.push({
            entry: effectiveError.target,
            pausedSlice: snapshotFrames,
          });
          continue;
        }

        if (
          effectiveError instanceof CycleDetectedError &&
          effectiveError.headEntry !== null
        ) {
          // Cross-segment cycle whose headEntry sits inside pausedChain:
          // unwind paused worklist segments back to the segment containing headEntry
          // and resolve all participants deterministically.
          const head = effectiveError.headEntry;

          while (worklist.length > 0) {
            const topItem = worklist.pop();

            if (!topItem) break;
            popPausedLiveSlice(owner, topItem.pausedSlice.length);
            if (
              topItem.entry === head ||
              topItem.pausedSlice.some((f) => f.entry === head)
            ) {
              break;
            }
          }

          clearActiveLiveFrames(owner);
          protect(head);
          resolveLiveCycle(
            editor,
            owner,
            head,
            effectiveError,
            head.scope.runtime.revision
          );
          continue;
        }

        // Normal user error: current already memoized the error in evaluateLiveEntryOnce.
        // Pop current and resume suspended parent worklist items so any caller try/catch
        // catches the error on read #1 just like a non-trampolined evaluation.
        PENDING_SIGNALS.delete(owner);
        clearActiveLiveFrames(owner);
        worklist.pop();
        popPausedLiveSlice(owner, currentItem.pausedSlice.length);
        if (worklist.length > 0) {
          continue;
        }
        throw effectiveError;
      }
    }
  } finally {
    PENDING_SIGNALS.delete(owner);
    clearActiveLiveFrames(owner);
    if (pausedChain.length > initialPausedLen) {
      popPausedLiveSlice(owner, pausedChain.length - initialPausedLen);
    }
    for (const item of addedToVerifying) {
      verifying.delete(item);
    }
  }

  if (entry.hasError) throw entry.error;
  return entry.value;
};

const readEphemeralEntry = (
  cache: EphemeralEvalCache,
  handle: object,
  def: InternalKeyedIndexDef | InternalSingletonIndexDef,
  tag: string
): EphemeralEntry | undefined =>
  def.kind === 'singleton'
    ? (cache.entries.get(handle) as EphemeralEntry | undefined)
    : (
        cache.entries.get(handle) as Map<string, EphemeralEntry> | undefined
      )?.get(tag);

const storeEphemeralEntry = (
  cache: EphemeralEvalCache,
  targetHandle: object,
  targetDef: InternalKeyedIndexDef | InternalSingletonIndexDef,
  targetTag: string,
  record: EphemeralEntry
) => {
  if (targetDef.kind === 'singleton') {
    cache.entries.set(targetHandle, record);
  } else {
    let map = cache.entries.get(targetHandle) as
      | Map<string, EphemeralEntry>
      | undefined;

    if (!map) {
      map = new Map();
      cache.entries.set(targetHandle, map);
    }
    map.set(targetTag, record);
  }
};

const resolveEphemeralCycle = (
  editor: Editor,
  owner: Editor,
  cache: EphemeralEvalCache,
  frozenDocument: EditorDocumentValue | null,
  headHandle: object,
  headTag: string,
  error: CycleDetectedError
): unknown => {
  PENDING_SIGNALS.delete(owner);
  const participantTags = new Map<object, Set<string>>();

  for (const p of error.participants) {
    const pTag =
      p.def.kind === 'keyed' && p.key !== undefined ? indexKeyTag(p.key) : '';
    let set = participantTags.get(p.handle);

    if (!set) {
      set = new Set();
      participantTags.set(p.handle, set);
    }
    set.add(pTag);
  }

  // Detach outer ephemeral chain state so fallback reads inside onCycle get a
  // clean trampoline (handling >400-deep chains without leaking restart signals).
  const savedActiveStack = ACTIVE_STACKS.get(owner);
  const savedActiveMap = ACTIVE_EPHEMERAL_INDICES.get(owner);
  const savedPausedChain = PAUSED_CHAINS.get(owner);
  const savedPausedMap = PAUSED_EPHEMERAL_INDICES.get(owner);
  const savedPendingSignal = PENDING_SIGNALS.get(owner);

  ACTIVE_STACKS.set(owner, []);
  ACTIVE_EPHEMERAL_INDICES.set(owner, new Map());
  PAUSED_CHAINS.set(owner, []);
  PAUSED_EPHEMERAL_INDICES.set(owner, new Map());
  PENDING_SIGNALS.delete(owner);

  const guardedReadNested: EditorIndexReader = ((
    nestedHandle: InternalAnyIndexHandle,
    nestedKey?: string | number
  ) => {
    const nestedDef = getIndexDefinition(nestedHandle);
    const nestedTag =
      nestedDef.kind === 'keyed' && isValidIndexKey(nestedKey)
        ? indexKeyTag(nestedKey)
        : '';

    if (participantTags.get(nestedHandle)?.has(nestedTag)) {
      throw new EditorIndexCycleError(error.canonicalCycle);
    }

    return evaluateEphemeralIndex(
      editor,
      cache,
      frozenDocument,
      nestedHandle,
      nestedDef,
      nestedKey
    );
  }) as EditorIndexReader;

  const noop = () => {};
  const ctx = createTrackedContext(
    editor,
    cache.root,
    frozenDocument,
    noop,
    noop,
    guardedReadNested
  );
  const staged: Array<{
    def: InternalKeyedIndexDef | InternalSingletonIndexDef;
    handle: object;
    tag: string;
    value: unknown;
  }> = [];

  try {
    for (const p of error.participants) {
      if (p.def.kind !== 'keyed' || !p.def.onCycle || p.key === undefined) {
        continue;
      }
      const pTag = indexKeyTag(p.key);
      const val = p.def.onCycle(ctx, p.key, error.canonicalCycle);
      const leakedSignal = PENDING_SIGNALS.get(owner);

      if (leakedSignal) {
        PENDING_SIGNALS.delete(owner);
        throw leakedSignal;
      }
      staged.push({ def: p.def, handle: p.handle, tag: pTag, value: val });
    }
  } finally {
    if (savedActiveStack) ACTIVE_STACKS.set(owner, savedActiveStack);
    else ACTIVE_STACKS.delete(owner);
    if (savedActiveMap) ACTIVE_EPHEMERAL_INDICES.set(owner, savedActiveMap);
    else ACTIVE_EPHEMERAL_INDICES.delete(owner);
    if (savedPausedChain) PAUSED_CHAINS.set(owner, savedPausedChain);
    else PAUSED_CHAINS.delete(owner);
    if (savedPausedMap) PAUSED_EPHEMERAL_INDICES.set(owner, savedPausedMap);
    else PAUSED_EPHEMERAL_INDICES.delete(owner);
    if (savedPendingSignal) PENDING_SIGNALS.set(owner, savedPendingSignal);
    else PENDING_SIGNALS.delete(owner);
  }

  let headResult: unknown;

  for (const item of staged) {
    storeEphemeralEntry(cache, item.handle, item.def, item.tag, {
      error: undefined,
      hasError: false,
      hasValue: true,
      value: item.value,
    });
    if (item.handle === headHandle && item.tag === headTag) {
      headResult = item.value;
    }
  }

  return headResult;
};

const evaluateEphemeralOnce = (
  editor: Editor,
  cache: EphemeralEvalCache,
  frozenDocument: EditorDocumentValue | null,
  handle: EditorIndex | EditorKeyedIndex<string | number>,
  def: InternalKeyedIndexDef | InternalSingletonIndexDef,
  key: string | number | undefined,
  readNested: EditorIndexReader
): unknown => {
  const owner = getEditorRuntimeOwner(editor);
  const validKey = key as string | number;
  const tag = def.kind === 'keyed' ? indexKeyTag(validKey) : '';
  const existing = readEphemeralEntry(cache, handle, def, tag);

  if (existing) {
    if (existing.hasError) throw existing.error;
    return existing.value;
  }

  const ephemeralKey = `${def.name}\u0000${tag}`;
  const activeStack = getActiveStack(owner);
  const pausedChain = getPausedChain(owner);
  const pausedIdx = PAUSED_EPHEMERAL_INDICES.get(owner)
    ?.get(handle)
    ?.get(ephemeralKey);
  const activeIdx =
    pausedIdx === undefined
      ? ACTIVE_EPHEMERAL_INDICES.get(owner)?.get(handle)?.get(ephemeralKey)
      : undefined;

  if (pausedIdx !== undefined || activeIdx !== undefined) {
    const participants =
      pausedIdx !== undefined
        ? [...pausedChain.slice(pausedIdx), ...activeStack]
        : activeStack.slice(activeIdx);
    const canonicalCycle = canonicalizeCycle(participants);
    const allHaveOnCycle = participants.every(
      (p) => p.def.kind === 'keyed' && p.def.onCycle !== undefined
    );

    if (!allHaveOnCycle) {
      throw new EditorIndexCycleError(canonicalCycle);
    }
    const signal = new CycleDetectedError(
      null,
      handle,
      ephemeralKey,
      participants,
      canonicalCycle
    );

    PENDING_SIGNALS.set(owner, signal);
    throw signal;
  }

  if (activeStack.length >= MAX_SYNC_EVAL_DEPTH) {
    const signal = new EphemeralDepthRestartError(handle, def, key, [
      ...activeStack,
    ]);

    PENDING_SIGNALS.set(owner, signal);
    throw signal;
  }

  const frame: ActiveFrame = {
    channels: new Set(),
    def,
    entry: null,
    ephemeralKey,
    handle,
    indexDeps: new Map(),
    key,
    maxTrackedTopLevel: new Map(),
  };
  const noop = () => {};
  const ctx = createTrackedContext(
    editor,
    cache.root,
    frozenDocument,
    noop,
    noop,
    readNested
  );

  pushActiveEphemeralFrame(owner, frame);
  try {
    const value =
      def.kind === 'singleton' ? def.compute(ctx) : def.compute(ctx, validKey);
    const pendingSignal = PENDING_SIGNALS.get(owner);

    if (pendingSignal) {
      if (
        pendingSignal instanceof CycleDetectedError &&
        pendingSignal.headHandle === handle &&
        pendingSignal.headEphemeralKey === ephemeralKey
      ) {
        return resolveEphemeralCycle(
          editor,
          owner,
          cache,
          frozenDocument,
          handle,
          tag,
          pendingSignal
        );
      }
      throw pendingSignal;
    }

    storeEphemeralEntry(cache, handle, def, tag, {
      error: undefined,
      hasError: false,
      hasValue: true,
      value,
    });
    return value;
  } catch (error) {
    const pendingSignal = PENDING_SIGNALS.get(owner);
    const effectiveError = pendingSignal ?? error;

    if (effectiveError instanceof EphemeralDepthRestartError) {
      throw effectiveError;
    }
    if (effectiveError instanceof EvalDepthRestartError) {
      throw effectiveError;
    }
    if (effectiveError instanceof CycleDetectedError) {
      if (
        effectiveError.headHandle !== handle ||
        effectiveError.headEphemeralKey !== ephemeralKey
      ) {
        throw effectiveError;
      }

      return resolveEphemeralCycle(
        editor,
        owner,
        cache,
        frozenDocument,
        handle,
        tag,
        effectiveError
      );
    }

    storeEphemeralEntry(cache, handle, def, tag, {
      error: effectiveError,
      hasError: true,
      hasValue: false,
      value: undefined,
    });
    throw effectiveError;
  } finally {
    popActiveEphemeralFrame(owner);
  }
};

const evaluateEphemeralIndex = (
  editor: Editor,
  cache: EphemeralEvalCache,
  frozenDocument: EditorDocumentValue | null,
  handle: InternalAnyIndexHandle,
  def: InternalIndexDef,
  key: string | number | undefined
): unknown => {
  const owner = getEditorRuntimeOwner(editor);

  const readNested: EditorIndexReader = ((
    nestedHandle: InternalAnyIndexHandle,
    nestedKey?: string | number
  ) => {
    const nestedDef = getIndexDefinition(nestedHandle);

    return evaluateEphemeralIndex(
      editor,
      cache,
      frozenDocument,
      nestedHandle,
      nestedDef,
      nestedKey
    );
  }) as EditorIndexReader;

  if (def.kind === 'record-fold') {
    let cached = cache.entries.get(handle) as EphemeralEntry | undefined;

    if (!cached) {
      const activeLens = getActiveLensProjection(owner);
      const lensRecordsApi =
        activeLens && frozenDocument === activeLens.document
          ? (activeLens.readRecords as ReturnType<
              typeof createEditorRecordsReadApi
            >)
          : null;
      const recordsApi =
        lensRecordsApi ??
        createEditorRecordsReadApi(
          (scope) => {
            if (frozenDocument) {
              return scope === 'session'
                ? EMPTY_RECORD_STORE
                : getValueRecords(frozenDocument);
            }

            return scope === 'session'
              ? getEditorSessionRecords(owner)
              : getEditorDocumentRecords(owner);
          },
          () => getCompiledEditorSchema(owner)
        );
      const entries = recordsApi.entries(def.from) as ReadonlyArray<
        readonly [string, Readonly<Record<string, unknown>>]
      >;
      const state = def.init(entries);
      const value = def.snapshot(state);

      cached = {
        error: undefined,
        hasError: false,
        hasValue: true,
        value,
      };
      cache.entries.set(handle, cached);
    }

    return cached.value;
  }

  if (def.kind === 'bucket') {
    if (!isValidIndexKey(key)) {
      throw new TypeError(
        `Reading bucket index "${def.name}" requires a string or finite number key.`
      );
    }
    let map = cache.buckets.get(handle);

    if (!map) {
      map = new Map();
      const activeLens = getActiveLensProjection(owner);
      const lensRecordsApi =
        activeLens && frozenDocument === activeLens.document
          ? (activeLens.readRecords as ReturnType<
              typeof createEditorRecordsReadApi
            >)
          : null;
      const recordsApi =
        lensRecordsApi ??
        createEditorRecordsReadApi(
          (scope) => {
            if (frozenDocument) {
              return scope === 'session'
                ? EMPTY_RECORD_STORE
                : getValueRecords(frozenDocument);
            }

            return scope === 'session'
              ? getEditorSessionRecords(owner)
              : getEditorDocumentRecords(owner);
          },
          () => getCompiledEditorSchema(owner)
        );
      const tempBuckets = new Map<string, Set<string>>();

      for (const [id, record] of recordsApi.entries(def.from)) {
        const deduped = deduplicateBucketKeys(def.keys(record, id));

        for (const { tag } of deduped) {
          let set = tempBuckets.get(tag);

          if (!set) {
            set = new Set();
            tempBuckets.set(tag, set);
          }
          set.add(id);
        }
      }
      const dummyTable: LiveBucketTable = {
        buckets: tempBuckets,
        def,
        entryKeys: new Map(),
        entryOrderValues: new Map(),
        errorToken: 0,
        handle: handle as EditorBucketIndex<string | number>,
        initialized: true,
        keyValues: new Map(),
        nodes: new Map(),
        pendingIds: new Set(),
        sortedCache: new Map(),
      };

      for (const [tag, ids] of tempBuckets) {
        map.set(tag, sortBucketIds(ids, dummyTable, recordsApi));
      }
      cache.buckets.set(handle, map);
    }

    return map.get(indexKeyTag(key)) ?? EMPTY_IDS;
  }

  if (def.kind === 'keyed' && !isValidIndexKey(key)) {
    throw new TypeError(
      `Reading keyed index "${def.name}" requires a string or finite number key.`
    );
  }

  const rootHandle = handle as EditorIndex | EditorKeyedIndex<string | number>;
  const rootTag =
    def.kind === 'keyed' ? indexKeyTag(key as string | number) : '';
  const activeStack = getActiveStack(owner);

  if (activeStack.length > 0) {
    return evaluateEphemeralOnce(
      editor,
      cache,
      frozenDocument,
      rootHandle,
      def,
      key,
      readNested
    );
  }

  const pausedChain = getPausedChain(owner);
  const initialPausedLen = pausedChain.length;
  const worklist: Array<{
    def: InternalKeyedIndexDef | InternalSingletonIndexDef;
    ephemeralKey: string;
    handle: EditorIndex | EditorKeyedIndex<string | number>;
    key: string | number | undefined;
    pausedSlice: readonly ActiveFrame[];
    tag: string;
  }> = [
    {
      def,
      ephemeralKey: `${def.name}\u0000${rootTag}`,
      handle: rootHandle,
      key,
      pausedSlice: [],
      tag: rootTag,
    },
  ];

  try {
    while (worklist.length > 0) {
      const currentItem = worklist.at(-1);

      if (!currentItem) break;
      const cached = readEphemeralEntry(
        cache,
        currentItem.handle,
        currentItem.def,
        currentItem.tag
      );

      if (cached) {
        worklist.pop();
        popPausedEphemeralSlice(owner, currentItem.pausedSlice.length);
        continue;
      }

      try {
        evaluateEphemeralOnce(
          editor,
          cache,
          frozenDocument,
          currentItem.handle,
          currentItem.def,
          currentItem.key,
          readNested
        );
        worklist.pop();
        popPausedEphemeralSlice(owner, currentItem.pausedSlice.length);
      } catch (error) {
        const pendingSignal = PENDING_SIGNALS.get(owner);
        const effectiveError = pendingSignal ?? error;

        if (effectiveError instanceof EphemeralDepthRestartError) {
          PENDING_SIGNALS.delete(owner);
          clearActiveEphemeralFrames(owner);
          const { snapshotFrames } = effectiveError;
          const nextTag =
            effectiveError.def.kind === 'keyed'
              ? indexKeyTag(effectiveError.key as string | number)
              : '';

          pushPausedEphemeralSlice(owner, snapshotFrames);
          worklist.push({
            def: effectiveError.def,
            ephemeralKey: `${effectiveError.def.name}\u0000${nextTag}`,
            handle: effectiveError.handle,
            key: effectiveError.key,
            pausedSlice: snapshotFrames,
            tag: nextTag,
          });
          continue;
        }

        if (
          effectiveError instanceof CycleDetectedError &&
          effectiveError.headHandle !== null
        ) {
          const { headHandle } = effectiveError;
          const headKey = effectiveError.headEphemeralKey;
          const headParticipant = effectiveError.participants.find(
            (p) => p.handle === headHandle && p.ephemeralKey === headKey
          );
          const headTag =
            headParticipant &&
            headParticipant.def.kind === 'keyed' &&
            headParticipant.key !== undefined
              ? indexKeyTag(headParticipant.key)
              : '';

          while (worklist.length > 0) {
            const topItem = worklist.pop();

            if (!topItem) break;
            popPausedEphemeralSlice(owner, topItem.pausedSlice.length);
            if (
              (topItem.handle === headHandle &&
                topItem.ephemeralKey === headKey) ||
              topItem.pausedSlice.some(
                (f) => f.handle === headHandle && f.ephemeralKey === headKey
              )
            ) {
              break;
            }
          }

          clearActiveEphemeralFrames(owner);
          resolveEphemeralCycle(
            editor,
            owner,
            cache,
            frozenDocument,
            headHandle,
            headTag,
            effectiveError
          );
          continue;
        }

        // Normal user error: currentItem already stored the error in cache.
        // Resume suspended callers so any caller try/catch catches on read #1.
        PENDING_SIGNALS.delete(owner);
        clearActiveEphemeralFrames(owner);
        worklist.pop();
        popPausedEphemeralSlice(owner, currentItem.pausedSlice.length);
        if (worklist.length > 0) {
          continue;
        }
        throw effectiveError;
      }
    }
  } finally {
    PENDING_SIGNALS.delete(owner);
    clearActiveEphemeralFrames(owner);
    if (pausedChain.length > initialPausedLen) {
      popPausedEphemeralSlice(owner, pausedChain.length - initialPausedLen);
    }
  }

  const finalEntry = readEphemeralEntry(cache, rootHandle, def, rootTag);

  if (finalEntry?.hasError) throw finalEntry.error;
  return finalEntry?.value;
};

const getOrCreateFrozenCache = (
  owner: Editor,
  document: EditorDocumentValue,
  root: RootKey
): EphemeralEvalCache => {
  const schema = getCompiledEditorSchema(owner);
  const { configRevision } = getOrCreateLiveIndexRuntime(owner);
  const cacheKey = `${root}\u0000${configRevision}`;
  let bySchema = FROZEN_SCOPES.get(document);

  if (!bySchema) {
    bySchema = new WeakMap();
    FROZEN_SCOPES.set(document, bySchema);
  }
  let byRoot = bySchema.get(schema);

  if (!byRoot) {
    byRoot = new Map();
    bySchema.set(schema, byRoot);
  }
  let cache = byRoot.get(cacheKey);

  if (!cache) {
    cache = {
      buckets: new WeakMap(),
      entries: new WeakMap(),
      lane: 'document',
      mutationVersion: 0,
      root,
      txKey: document,
    };
    byRoot.set(cacheKey, cache);
  }

  return cache;
};

const isDraftMutated = (owner: Editor): boolean => {
  if (!isInTransaction(owner)) return false;
  const snapshot = getTransactionSnapshot(owner);

  return (
    hasActiveTransactionDocumentChange(owner) ||
    Boolean(snapshot?.sessionRecordsChanged) ||
    Boolean(snapshot?.dirtyStateKeys.size) ||
    Boolean(snapshot?.stagedSharedFields.size) ||
    Boolean(snapshot?.pluginReconfigurations.size)
  );
};

const getActiveRootKey = (owner: Editor): RootKey =>
  getEditorChildrenRoot(owner) ?? MAIN_ROOT_KEY;

/**
 * Evaluate a `defineIndex` handle against the current effective read frame
 * (live committed editor, named root, authored lane, `tx` draft, or frozen document).
 *
 * @internal
 */
export const readEditorIndex = (
  editor: Editor,
  handle: unknown,
  key?: string | number
): unknown => {
  const owner = getEditorRuntimeOwner(editor);

  if (!isAnyTelemetryActive()) {
    return readEditorIndexInner(editor, owner, handle, key);
  }

  return runTelemetrySyncSpan(
    getAttachedTelemetrySink(owner),
    TelemetryOp.SalsaRead,
    () => {
      const sink = getActiveTelemetrySink();

      if (sink !== null) {
        sink.countWorkByIndex(TELEMETRY_WORK_COUNTER_INDEX.salsaReads, 1);
      }

      return readEditorIndexInner(editor, owner, handle, key);
    }
  );
};

const readEditorIndexInner = (
  editor: Editor,
  owner: Editor,
  handle: unknown,
  key?: string | number
): unknown => {
  const def = getIndexDefinition(handle);
  const lane = getReadProjectionLane(owner);
  const activeRoot = getActiveRootKey(owner);

  // 0. Active lens projection (`createEditorView(editor, { lens })`)
  const activeLens = getActiveLensProjection(owner);

  if (activeLens) {
    const lensCache = getOrCreateLensEvalCache(
      owner,
      activeLens.session,
      activeLens.document,
      activeLens.sessionRecords,
      activeRoot,
      lane
    );

    return evaluateEphemeralIndex(
      editor,
      lensCache,
      activeLens.document,
      handle as InternalAnyIndexHandle,
      def,
      key
    );
  }

  // 1. Frozen document view (`createEditorView(editor, { document })`)
  if (lane === 'document') {
    const frozenDoc = getReadProjection(owner);

    if (frozenDoc) {
      const frozenCache = getOrCreateFrozenCache(owner, frozenDoc, activeRoot);

      return evaluateEphemeralIndex(
        editor,
        frozenCache,
        frozenDoc,
        handle as InternalAnyIndexHandle,
        def,
        key
      );
    }
  }

  const runtime = getOrCreateLiveIndexRuntime(owner);

  // 2. Active transaction draft with uncommitted writes (isolated from committed cache)
  if (isDraftMutated(owner)) {
    const txContext = getTransactionSpecContext(owner);
    const txKey: object = txContext ?? owner;
    const mutationVersion = getMutationVersion(owner);
    let draft = runtime.draftCache;

    if (
      !draft ||
      draft.txKey !== txKey ||
      draft.root !== activeRoot ||
      draft.lane !== lane ||
      draft.mutationVersion !== mutationVersion
    ) {
      draft = {
        buckets: new WeakMap(),
        entries: new WeakMap(),
        lane,
        mutationVersion,
        root: activeRoot,
        txKey,
      };
      runtime.draftCache = draft;
    }

    return evaluateEphemeralIndex(
      editor,
      draft,
      null,
      handle as InternalAnyIndexHandle,
      def,
      key
    );
  }

  // 3. Live committed read
  const readNested: EditorIndexReader = ((
    nestedHandle: InternalAnyIndexHandle,
    nestedKey?: string | number
  ) => readEditorIndex(editor, nestedHandle, nestedKey)) as EditorIndexReader;

  if (def.kind === 'record-fold') {
    const table = getOrCreateRecordFoldTable(
      runtime,
      handle as EditorIndex,
      def
    );
    const activeStack = ACTIVE_STACKS.get(owner);

    if (activeStack && activeStack.length > 0) {
      recordUpstreamIntoActiveFrame(owner, table);
    }

    try {
      const result = drainLiveRecordFoldTable(runtime, table);

      if (activeStack && activeStack.length > 0) {
        recordUpstreamIntoActiveFrame(owner, table);
      }

      return result;
    } catch (error) {
      table.errorToken += 1;
      if (activeStack && activeStack.length > 0) {
        recordUpstreamIntoActiveFrame(owner, table);
      }
      throw error;
    }
  }

  if (def.kind === 'bucket') {
    if (!isValidIndexKey(key)) {
      throw new TypeError(
        `Reading bucket index "${def.name}" requires a string or finite number key.`
      );
    }
    const table = getOrCreateBucketTable(
      runtime,
      handle as EditorBucketIndex<string | number>,
      def
    );
    const activeStack = ACTIVE_STACKS.get(owner);
    let activeNode: BucketKeyNode | null = null;

    if (activeStack && activeStack.length > 0) {
      // Register bucket dependency BEFORE draining so a parent that catches a
      // throwing keys() callback still tracks this bucket and recovers when fixed.
      activeNode = getOrCreateBucketKeyNode(runtime, table, key);
      activeNode.errorToken = table.errorToken;
      recordUpstreamIntoActiveFrame(owner, activeNode);
    }

    try {
      drainLiveBucketTable(runtime, table);
    } catch (error) {
      table.errorToken += 1;
      if (activeNode) {
        activeNode.errorToken = table.errorToken;
        recordUpstreamIntoActiveFrame(owner, activeNode);
      }
      throw error;
    }

    if (activeNode) {
      activeNode.ids = table.sortedCache.get(activeNode.bucketTag) ?? EMPTY_IDS;
      activeNode.errorToken = table.errorToken;
      recordUpstreamIntoActiveFrame(owner, activeNode);
      return activeNode.ids;
    }

    const tag = indexKeyTag(key);

    return table.sortedCache.get(tag) ?? EMPTY_IDS;
  }

  if (def.kind === 'keyed' && !isValidIndexKey(key)) {
    throw new TypeError(
      `Reading keyed index "${def.name}" requires a string or finite number key.`
    );
  }

  const scope = getOrCreateLiveScope(runtime, activeRoot, lane, owner);
  const entry = getOrCreateLiveEntry(
    scope,
    handle as EditorIndex | EditorKeyedIndex<string | number>,
    def,
    key
  );

  try {
    return verifyOrEvaluateLiveEntry(editor, entry, readNested);
  } finally {
    recordUpstreamIntoActiveFrame(owner, entry);
  }
};

/**
 * Verify an index target and return its current `(changedAt, errorToken)` token
 * for selector early-cutoff gating.
 *
 * @internal
 */
export const verifyIndexChangeToken = (
  editor: Editor,
  handle: InternalAnyIndexHandle,
  key: string | number | undefined
): Readonly<{ changedAt: number; errorToken: number; scopeKey: string }> => {
  const def = getIndexDefinition(handle);
  const owner = getEditorRuntimeOwner(editor);
  const runtime = getOrCreateLiveIndexRuntime(owner);

  return getTransactionViewRuntimeHost().runInEditorViewReadFrame(
    editor,
    () => {
      const lane = getReadProjectionLane(owner);
      const activeRoot = getActiveRootKey(owner);
      const activeLens = getActiveLensProjection(owner);

      if (activeLens) {
        return {
          changedAt: activeLens.indexRevision,
          errorToken: 0,
          scopeKey: `${activeRoot}\u0000${lane}\u0000lens`,
        };
      }

      const scopeKey = `${activeRoot}\u0000${lane}`;

      if (lane === 'document') {
        return { changedAt: 0, errorToken: 0, scopeKey };
      }

      if (def.kind === 'record-fold') {
        const table = getOrCreateRecordFoldTable(
          runtime,
          handle as EditorIndex,
          def
        );

        try {
          drainLiveRecordFoldTable(runtime, table);
        } catch {
          table.errorToken += 1;
        }

        return {
          changedAt: table.changedAt,
          errorToken: table.errorToken,
          scopeKey: 'record-fold',
        };
      }

      if (def.kind === 'bucket') {
        const table = getOrCreateBucketTable(
          runtime,
          handle as EditorBucketIndex<string | number>,
          def
        );
        let { errorToken } = table;

        try {
          drainLiveBucketTable(runtime, table);
        } catch {
          const nextErrorToken = table.errorToken + 1;

          table.errorToken = nextErrorToken;
          errorToken = nextErrorToken;
        }
        const node = getOrCreateBucketKeyNode(
          runtime,
          table,
          key as string | number
        );

        node.errorToken = errorToken;

        return { changedAt: node.changedAt, errorToken, scopeKey: 'bucket' };
      }

      const scope = getOrCreateLiveScope(runtime, activeRoot, lane, owner);
      const entry = getOrCreateLiveEntry(
        scope,
        handle as EditorIndex | EditorKeyedIndex<string | number>,
        def,
        key
      );

      try {
        verifyOrEvaluateLiveEntry(editor, entry, ((
          nestedHandle: InternalAnyIndexHandle,
          nestedKey?: string | number
        ) =>
          readEditorIndex(
            editor,
            nestedHandle,
            nestedKey
          )) as EditorIndexReader);
      } catch {
        // Error is memoized with incremented errorToken; selector read will surface it.
      }

      return {
        changedAt: entry.changedAt,
        errorToken: entry.errorToken,
        scopeKey,
      };
    }
  );
};

/**
 * Pin an index target while a selector subscription is mounted so keyed LRU
 * eviction never drops it and `onCommit` push-marks the selector dirty in O(dirty).
 *
 * @internal
 */
export const pinIndexTarget = (
  editor: Editor,
  handle: InternalAnyIndexHandle,
  key: string | number | undefined,
  onDirty?: () => void
): (() => void) => {
  const def = getIndexDefinition(handle);
  const owner = getEditorRuntimeOwner(editor);
  const runtime = getOrCreateLiveIndexRuntime(owner);
  const pin: IndexSubscriber = {
    notify: onDirty ?? (() => {}),
  };
  let boundNode: DependencyNode | null = null;
  let unsubscribeLens: (() => void) | null = null;
  let active = true;

  getTransactionViewRuntimeHost().runInEditorViewReadFrame(editor, () => {
    const lane = getReadProjectionLane(owner);
    const activeRoot = getActiveRootKey(owner);

    if (lane === 'document') return;
    const activeLens = getActiveLensProjection(owner);

    if (activeLens) {
      unsubscribeLens = activeLens.subscribeDirty?.(pin.notify) ?? null;
      return;
    }
    if (def.kind === 'record-fold') {
      boundNode = getOrCreateRecordFoldTable(
        runtime,
        handle as EditorIndex,
        def
      );
      boundNode.subscribers.add(pin);
      return;
    }
    if (def.kind === 'bucket') {
      const table = getOrCreateBucketTable(
        runtime,
        handle as EditorBucketIndex<string | number>,
        def
      );

      boundNode = getOrCreateBucketKeyNode(
        runtime,
        table,
        key as string | number
      );
      boundNode.subscribers.add(pin);
      return;
    }

    const scope = getOrCreateLiveScope(runtime, activeRoot, lane, owner);

    boundNode = getOrCreateLiveEntry(
      scope,
      handle as EditorIndex | EditorKeyedIndex<string | number>,
      def,
      key
    );
    boundNode.subscribers.add(pin);
  });

  return () => {
    if (!active) return;
    active = false;
    unsubscribeLens?.();
    unsubscribeLens = null;
    boundNode?.subscribers.delete(pin);
    if (
      boundNode &&
      boundNode.kind === 'bucket-key' &&
      boundNode.subscribers.size === 0 &&
      boundNode.reverseDependents.size === 0
    ) {
      const bNode = boundNode as BucketKeyNode;

      if (!bNode.table.buckets.has(bNode.bucketTag)) {
        bNode.table.nodes.delete(bNode.bucketTag);
      }
    }
  };
};

/**
 * Read a document-scoped `#2` bucket index directly from its committed live table,
 * draining any pending committed delta against `committedDocumentRecords` without
 * touching active-draft ephemeral rebuilds.
 *
 * @internal
 */
export const readCommittedBucketIndex = <TKey extends string | number>(
  editor: Editor,
  handle: EditorBucketIndex<TKey>,
  key: TKey,
  committedDocumentRecords: RecordStore
): readonly string[] => {
  const def = getIndexDefinition(handle);

  if (def.kind !== 'bucket') {
    throw new TypeError(
      `readCommittedBucketIndex expected a bucket index handle.`
    );
  }
  if (!isValidIndexKey(key)) {
    throw new TypeError(
      `Reading bucket index "${def.name}" requires a string or finite number key.`
    );
  }
  const owner = getEditorRuntimeOwner(editor);
  const runtime = getOrCreateLiveIndexRuntime(owner);
  const table = getOrCreateBucketTable(
    runtime,
    handle as unknown as EditorBucketIndex<string | number>,
    def
  );

  drainLiveBucketTable(runtime, table, undefined, committedDocumentRecords);

  return table.sortedCache.get(indexKeyTag(key)) ?? EMPTY_IDS;
};

let nextSalsaPoolSeq = 0;

const attachEditorIndexMemoryGovernor = (
  owner: Editor,
  governor: MemoryPressureGovernor
): (() => void) => {
  nextSalsaPoolSeq += 1;
  const poolId = `salsa:${owner.id}:${nextSalsaPoolSeq}`;

  const getRuntimeIfCreated = (): LiveIndexRuntime | undefined =>
    (
      getOwnerStore(owner) as EditorOwnerStore & {
        indexRuntime?: LiveIndexRuntime;
      }
    ).indexRuntime;

  const isGroupEvictable = (candidate: IndexEntry): boolean => {
    if (candidate.cycleGroup) {
      for (const member of candidate.cycleGroup) {
        if (
          member.def.kind !== 'keyed' ||
          !canEvictLiveEntry(owner, member, null, candidate.cycleGroup)
        ) {
          return false;
        }
      }

      return true;
    }

    return canEvictLiveEntry(owner, candidate, null);
  };

  const measurePool = (): Readonly<{ pinned: number; used: number }> => {
    const runtime = getRuntimeIfCreated();

    if (!runtime) return { pinned: 0, used: 0 };

    let used = 0;
    let pinned = 0;
    const seen = new Set<IndexEntry>();

    for (const entry of runtime.keyedOrder) {
      if (seen.has(entry)) continue;
      if (entry.cycleGroup) {
        let groupBytes = 0;

        for (const member of entry.cycleGroup) {
          seen.add(member);
          groupBytes += estimateIndexEntryBytes(member);
        }
        used += groupBytes;
        if (!isGroupEvictable(entry)) {
          pinned += groupBytes;
        }
      } else {
        seen.add(entry);
        const bytes = estimateIndexEntryBytes(entry);

        used += bytes;
        if (!isGroupEvictable(entry)) {
          pinned += bytes;
        }
      }
    }

    return { pinned, used };
  };

  const pool: MemoryPool = Object.freeze({
    evictBytes: (targetBytes: number) => {
      if (targetBytes <= 0) return 0;
      const runtime = getRuntimeIfCreated();

      if (!runtime) return 0;
      // Refuse eviction mid-evaluation or mid-verification so partial cycle groups are never torn.
      if (
        (ACTIVE_STACKS.get(owner)?.length ?? 0) > 0 ||
        (VERIFYING_ENTRIES.get(owner)?.size ?? 0) > 0
      ) {
        return 0;
      }

      let freed = 0;

      for (const candidate of [...runtime.keyedOrder]) {
        if (freed >= targetBytes) break;
        if (!runtime.keyedOrder.has(candidate)) continue;

        if (candidate.cycleGroup) {
          if (!isGroupEvictable(candidate)) continue;
          const group = [...candidate.cycleGroup];

          for (const member of group) {
            freed += estimateIndexEntryBytes(member);
            evictSingleLiveEntry(member);
          }
          continue;
        }

        if (!isGroupEvictable(candidate)) continue;
        freed += estimateIndexEntryBytes(candidate);
        evictSingleLiveEntry(candidate);
      }

      return freed;
    },
    id: poolId,
    pinnedBytes: () => measurePool().pinned,
    tier: 1,
    usedBytes: () => measurePool().used,
  });

  return governor.registerPool(pool);
};

setEditorMemoryGovernorAttacher(attachEditorIndexMemoryGovernor);

registerLensIndexHost({
  createSchemaView: (owner) => createTrackedSchemaView(owner, () => {}),
  readIndex: (owner, handle, key) =>
    withIsolatedIndexEvalStacks(owner, () =>
      readEditorIndex(owner, handle, key)
    ),
});
