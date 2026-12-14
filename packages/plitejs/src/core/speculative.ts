import type {
  BlockReplaceDecoration,
  BlockWidgetDecoration,
  Decoration,
  DecorationBlockTag,
  DecorationSource,
  InlineReplaceDecoration,
  InlineWidgetDecoration,
} from '../interfaces/decoration';
import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorUpdatePolicy,
  EditorUpdateTag,
  NamedRootKey,
  NodeKey,
  RootKey,
} from '../interfaces/editor';
import { ElementApi } from '../interfaces/element';
import { type Descendant, NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import type {
  OpenSpeculativeLaneOptions,
  ResolvedSpeculativeAnchor,
  SpeculativeAnchorInput,
  SpeculativeConflictPolicy,
  SpeculativeDecorationSourceOptions,
  SpeculativeLane,
  SpeculativeLaneSnapshot,
  SpeculativeLaneStatus,
  SpeculativePromoteApplyOptions,
  SpeculativePromoteBaseOptions,
  SpeculativePromoteContext,
  SpeculativePromoteResult,
  SpeculativePromoteScope,
  SpeculativePromotionRecord,
  SpeculativeReviseInput,
  SpeculativeScheduler,
  SpeculativeStaleReason,
  SpeculativeTransaction,
  SpeculativeTransactionOption,
  SpeculativeValue,
  WidenSpeculativeValue,
} from '../interfaces/speculative';
import { TextApi } from '../interfaces/text';
import { readDocumentRootChildren } from '../internal/root-location';
import { createAnchor, createScopedAnchor } from './anchor';
import {
  type Anchor,
  type AnchorAssociation,
  type AnchorDeletionPolicy,
  indexedRoot,
  type RangeAnchorAssociation,
  resolveStoredAnchor,
} from './anchor-shared';
import { isAuthoredPreview } from './authored-runtime';
import { getInternalDocumentRootChange } from './change/document-change';
import { jsonEqual } from './change/json';
import { ContentSlice } from './content-slice';
import { ensureCoreEditorHydrated } from './create-core-editor';
import { getEditorDocumentValue } from './document-revisions';
import { isDocumentView } from './document-view-read';
import { withEditorUpdateRootScope } from './draft-selection';
import { getEditorLifetime } from './editor-lifetime';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  getEditorSchema,
  hasEditorRuntime,
  setEditorTxInterestBit,
  TX_INTEREST,
} from './editor-runtime';
import { getViewLensSession } from './lens-host';
import { reportEditorLifecycleError } from './lifecycle-error';
import {
  evaluateMutationBudget,
  type MutationBudget,
  type MutationBudgetViolation,
  tightestMutationBudget,
  validateMutationBudget,
} from './mutation-budget';
import {
  documentReplacement,
  getOwnerStore,
  getSnapshotVersion,
  isEditorDryRun,
  peekOwnerStore,
  type TransactionSnapshot,
  type TransactionToken,
  hasOpenDraft,
} from './owner-store';
import { MAIN_ROOT_KEY, toPublicRoot } from './public-root';
import { registerEditorAdmissionCheck } from './record-commit-enforcement';
import { EditorRefusalError } from './refusal';
import { getSnapshot } from './state-snapshots';
import {
  applyTransactionSpec,
  buildTransactionSpec,
  hasTransactionSpecMutation,
} from './transaction-spec';
import { defineUpdateAnnotation } from './transaction-values';
import {
  getUpdateViewBinding,
  type UpdateViewBinding,
} from './tx-plugin-groups';
import { isProposeOnlyEditor } from './view-presentation';
import { isOwnerComposing, subscribeOwnerComposition } from './view-state';

const EMPTY_LANES: readonly SpeculativeLaneSnapshot[] = Object.freeze([]);
const EMPTY_DESCENDANTS: readonly Descendant[] = Object.freeze([]);
const SNAPSHOT_INSTANCE_IDS = new WeakMap<SpeculativeLaneSnapshot, number>();
const SPECULATIVE_BUDGET_REFUSALS = new WeakMap<
  object,
  MutationBudgetViolation
>();

/** Commit annotation stamped on commits that promote one or more speculative lanes. */
export const speculativePromotion = defineUpdateAnnotation<
  readonly SpeculativePromotionRecord[]
>({
  key: 'speculative.promotion',
});

type StoredLaneAnchor =
  | {
      anchor: Anchor<Point>;
      association: AnchorAssociation;
      deletion: AnchorDeletionPolicy;
      kind: 'point';
      side: number;
    }
  | {
      anchor: Anchor<Range>;
      association: RangeAnchorAssociation;
      coveredSlice: readonly Descendant[];
      deletion: AnchorDeletionPolicy;
      kind: 'range';
      lastCanonicalRangePos: readonly [number, number] | null;
    }
  | {
      anchor: Anchor<Path>;
      deletion: AnchorDeletionPolicy;
      kind: 'block';
      side: number;
    }
  | {
      coveredNodes: readonly Descendant[];
      coveredSiblingKeys: readonly NodeKey[];
      deletion: AnchorDeletionPolicy;
      fromAnchor: Anchor<Path>;
      kind: 'blocks';
      lastCanonicalSpanPos: readonly [number, number] | null;
      parentKey: NodeKey | null;
      toAnchor: Anchor<Path>;
    };

type PromoteLandingRef = {
  blockPath?: Path;
  blockTracker?: Anchor<Path>;
  customAnchor?: SpeculativeAnchorInput | null;
  point?: Point;
  pointTracker?: Anchor<Point>;
};

type PromoteReceipt = {
  committedVersion: number | null;
};

type StagedSpeculativeAction =
  | {
      kind: 'open';
      lane: LaneRecord;
      requireCommit: false;
    }
  | {
      input: SpeculativeReviseInput<SpeculativeValue>;
      kind: 'revise';
      lane: LaneRecord;
      requireCommit: false;
    }
  | {
      kind: 'abort';
      lane: LaneRecord;
      requireCommit: false;
    }
  | {
      expectedRevision: number;
      kind: 'promote';
      landingRef: PromoteLandingRef;
      lane: LaneRecord;
      promotedHypothesisTail: SpeculativeValue;
      promotedStablePrefix: SpeculativeValue;
      receipt?: PromoteReceipt;
      requireCommit: true;
      scope: SpeculativePromoteScope;
      targetView: Editor;
    };

type LaneRecord = {
  anchor: StoredLaneAnchor | null;
  budget: MutationBudget | undefined;
  cancelScheduledFlush: (() => void) | null;
  createdAt: number;
  deferDuringComposition: boolean;
  hypothesisTail: SpeculativeValue;
  id: string;
  instanceId: number;
  isTextLane: boolean;
  laneListeners: Set<(snapshot: SpeculativeLaneSnapshot) => void>;
  meta: unknown;
  onConflict: SpeculativeConflictPolicy;
  openToken: TransactionToken | null;
  originLensSession: ReturnType<typeof getViewLensSession>;
  originProposeOnly: boolean;
  originRoot: RootKey;
  originView: Editor;
  owner: Editor;
  paintDirty: boolean;
  paintHypothesisTail: SpeculativeValue;
  paintMeta: unknown;
  paintRevision: number;
  paintStablePrefix: SpeculativeValue;
  paintStaleReason: SpeculativeStaleReason | null;
  paintStatus: SpeculativeLaneStatus;
  pendingAllPromoteToken: TransactionToken | null;
  pendingOpen: boolean;
  revision: number;
  root: RootKey;
  scheduler: SpeculativeScheduler;
  stablePrefix: SpeculativeValue;
  staleReason: SpeculativeStaleReason | null;
  status: SpeculativeLaneStatus;
  terminalSnapshot: SpeculativeLaneSnapshot | null;
  ttlMs: number | undefined;
  ttlTimer: ReturnType<typeof setTimeout> | null;
  unflushedCount: number;
  updatedAt: number;
};

type ViewSnapshotCacheEntry = {
  editorVersion: number;
  list: readonly SpeculativeLaneSnapshot[];
  registryVersion: number;
};

type PaintSnapshotCacheEntry = {
  byOwnerKey: ReadonlyMap<NodeKey, readonly SpeculativeLaneSnapshot[]>;
  editorVersion: number;
  ownerKeyByLaneId: ReadonlyMap<string, NodeKey>;
  paintVersion: number;
};

type SpeculativeRegistry = {
  compositionUnsub: (() => void) | null;
  lanes: Map<string, LaneRecord>;
  logicalListeners: Set<() => void>;
  nextIdCounter: number;
  owner: Editor;
  paintCache: WeakMap<Editor, PaintSnapshotCacheEntry>;
  paintListeners: Set<() => void>;
  paintVersion: number;
  registryVersion: number;
  viewCache: WeakMap<Editor, ViewSnapshotCacheEntry>;
};

const REGISTRIES = new WeakMap<Editor, SpeculativeRegistry>();

const isNonEmptyValue = (value: SpeculativeValue): boolean =>
  typeof value === 'string' ? value.length > 0 : value.length > 0;

const emptyValueFor = (isText: boolean): SpeculativeValue =>
  isText ? '' : EMPTY_DESCENDANTS;

const combineValues = (
  prefix: SpeculativeValue,
  tail: SpeculativeValue,
  isText: boolean
): SpeculativeValue => {
  if (isText) {
    return `${typeof prefix === 'string' ? prefix : ''}${typeof tail === 'string' ? tail : ''}`;
  }
  const left = Array.isArray(prefix) ? prefix : EMPTY_DESCENDANTS;
  const right = Array.isArray(tail) ? tail : EMPTY_DESCENDANTS;

  if (left.length === 0) return right;
  if (right.length === 0) return left;

  return Object.freeze([...left, ...right]);
};

const freezeValue = (value: SpeculativeValue): SpeculativeValue =>
  typeof value === 'string' ? value : Object.freeze([...value]);

const historyPolicyToTag = (
  policy: EditorUpdatePolicy['history']
): EditorUpdateTag | null => {
  switch (policy) {
    case 'isolate': {
      return 'history-isolate';
    }
    case 'merge': {
      return 'history-merge';
    }
    case 'new-batch': {
      return 'history-push';
    }
    case 'skip': {
      return 'history-skip';
    }
    default: {
      return null;
    }
  }
};

const withPointRoot = (point: Point, root: RootKey): Point =>
  root === MAIN_ROOT_KEY
    ? { offset: point.offset, path: [...point.path] }
    : { offset: point.offset, path: [...point.path], root };

const withRangeRoot = (range: Range, root: RootKey): Range => ({
  anchor: withPointRoot(range.anchor, root),
  focus: withPointRoot(range.focus, root),
});

const resolveAnchorInputRoot = (
  view: Editor,
  input: SpeculativeAnchorInput
): RootKey => {
  if (input.kind === 'point') {
    return input.at.root ?? input.root ?? getEditorRuntimeRoot(view);
  }
  if (input.kind === 'range') {
    return (
      input.at.anchor.root ??
      input.at.focus.root ??
      input.root ??
      getEditorRuntimeRoot(view)
    );
  }

  return input.root ?? getEditorRuntimeRoot(view);
};

const validateActiveBinding = (
  tx: object,
  owner: Editor
): UpdateViewBinding | null => {
  const binding = getUpdateViewBinding(tx);

  if (!binding || !binding.token.active) return null;
  if (getEditorRuntimeOwner(binding.editor) !== owner) return null;

  const ownerStore = peekOwnerStore(owner);

  if (!ownerStore) return null;

  const currentContext = ownerStore.draft.specContexts.at(-1);

  if (currentContext && currentContext.snapshot !== binding.snapshot) {
    return null;
  }

  return binding;
};

const getNodeAtPath = (
  children: readonly Descendant[],
  path: Path
): Descendant | null => {
  let current: readonly Descendant[] = children;
  let node: Descendant | undefined;

  for (const index of path) {
    node = current[index];
    if (!node) return null;
    if (ElementApi.isElement(node)) {
      current = node.children;
    } else {
      current = EMPTY_DESCENDANTS;
    }
  }

  return node ?? null;
};

const readSnapshotForRoot = (view: Editor, root: RootKey) =>
  getEditorRuntimeRoot(view) === root
    ? getSnapshot(view)
    : withEditorUpdateRootScope(view, root, () => getSnapshot(view));

const extractCanonicalRangeSlice = (
  value: EditorDocumentValue,
  root: RootKey,
  range: Range
): readonly Descendant[] => {
  const rootChildren = readDocumentRootChildren(value, root);

  if (!rootChildren) return EMPTY_DESCENDANTS;

  const [start, end] = RangeApi.edges(range);
  const leaves: Descendant[] = [];

  try {
    for (const [textNode, path] of NodeApi.texts(
      { children: rootChildren, type: '' },
      { from: start.path, to: end.path }
    )) {
      const fromOffset = PathApi.equals(path, start.path) ? start.offset : 0;
      const toOffset = PathApi.equals(path, end.path)
        ? end.offset
        : textNode.text.length;
      const slicedText = textNode.text.slice(fromOffset, toOffset);

      if (slicedText.length > 0 || PathApi.equals(start.path, end.path)) {
        leaves.push({ ...textNode, text: slicedText });
      }
    }
  } catch {
    return EMPTY_DESCENDANTS;
  }

  return Object.freeze(leaves);
};

const readCanonicalSiblingRun = (
  owner: Editor,
  root: RootKey,
  fromPath: Path,
  toPath: Path
): Readonly<{
  nodes: readonly Descendant[];
  parentKey: NodeKey | null;
  siblingKeys: readonly NodeKey[];
}> | null => {
  if (
    fromPath.length === 0 ||
    toPath.length === 0 ||
    !PathApi.equals(PathApi.parent(fromPath), PathApi.parent(toPath)) ||
    PathApi.compare(fromPath, toPath) > 0
  ) {
    return null;
  }

  const parentPath = PathApi.parent(fromPath);
  const startIndex = fromPath.at(-1);
  const endIndex = toPath.at(-1);
  if (startIndex === undefined || endIndex === undefined) return null;
  const rootChildren = readDocumentRootChildren(
    getEditorDocumentValue(owner),
    root
  );

  if (!rootChildren) return null;

  const siblings =
    parentPath.length === 0
      ? rootChildren
      : (() => {
          const parentNode = getNodeAtPath(rootChildren, parentPath);
          return parentNode && ElementApi.isElement(parentNode)
            ? parentNode.children
            : null;
        })();

  if (!siblings || endIndex >= siblings.length) return null;

  const snap = readSnapshotForRoot(owner, root);
  const parentKey =
    parentPath.length === 0 ? null : (snap.index.keyAt(parentPath) ?? null);
  const siblingKeys: NodeKey[] = [];
  const nodes: Descendant[] = [];

  for (let i = startIndex; i <= endIndex; i += 1) {
    const path = [...parentPath, i];
    const key = snap.index.keyAt(path);
    const child = siblings[i];

    if (!key || !child) return null;
    siblingKeys.push(key);
    nodes.push(child);
  }

  return {
    nodes: Object.freeze(nodes),
    parentKey,
    siblingKeys: Object.freeze(siblingKeys),
  };
};

const computeCanonicalRangePos = (
  value: EditorDocumentValue,
  root: RootKey,
  range: Range
): readonly [number, number] | null => {
  try {
    const idx = indexedRoot(value, root);
    const [start, end] = RangeApi.edges(range);
    const fromPos = idx.positionAt(start);
    const toPos = idx.positionAt(end);

    return [Math.min(fromPos, toPos), Math.max(fromPos, toPos)];
  } catch {
    return null;
  }
};

const computeCanonicalBlocksPos = (
  value: EditorDocumentValue,
  root: RootKey,
  fromPath: Path,
  toPath: Path
): readonly [number, number] | null => {
  try {
    const idx = indexedRoot(value, root);
    const fromRange = idx.nodeRange(fromPath);
    const toRange = idx.nodeRange(toPath);

    if (!fromRange || !toRange) return null;

    return [fromRange.from, toRange.to];
  } catch {
    return null;
  }
};

const hasStrictInteriorChange = (
  commit: EditorCommit,
  root: RootKey,
  startPos: number,
  endPos: number
): boolean => {
  const rootChange = getInternalDocumentRootChange(commit.changes, root);

  if (!rootChange) return false;

  let hit = false;

  rootChange.iterChangedRanges((fromA, toA) => {
    if (hit) return;
    if (fromA === toA) {
      if (fromA > startPos && fromA < endPos) hit = true;
    } else if (fromA < endPos && toA > startPos) {
      hit = true;
    }
  });

  return hit;
};

const releaseStoredAnchor = (stored: StoredLaneAnchor | null): void => {
  if (!stored) return;
  if (stored.kind === 'blocks') {
    stored.fromAnchor.release();
    stored.toAnchor.release();
  } else {
    stored.anchor.release();
  }
};

const viewKeyAt = (view: Editor, path: Path, root: RootKey): NodeKey | null => {
  if (getEditorRuntimeRoot(view) === root) {
    return view.key(path) ?? null;
  }

  return readSnapshotForRoot(view, root).index.keyAt(path) ?? null;
};

const collectRangeTextNodeKeys = (
  view: Editor,
  root: RootKey,
  range: Range
): readonly NodeKey[] => {
  const [start, end] = RangeApi.edges(range);
  const startKey = viewKeyAt(view, start.path, root);
  const endKey = viewKeyAt(view, end.path, root);

  if (PathApi.equals(start.path, end.path)) {
    return startKey ? Object.freeze([startKey]) : Object.freeze([]);
  }

  const keys: NodeKey[] = [];
  const seen = new Set<NodeKey>();
  const addKey = (key: NodeKey | null | undefined) => {
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  };

  addKey(startKey);
  try {
    const snap = readSnapshotForRoot(view, root);
    for (const [, path] of NodeApi.texts(
      { children: snap.children, type: '' },
      { from: start.path, to: end.path }
    )) {
      addKey(snap.index.keyAt(path));
    }
  } catch {
    // Fallback to endpoints if range cannot iterate in view.
  }
  addKey(endKey);

  return Object.freeze(keys);
};

const collectBlocksNodeKeys = (
  view: Editor,
  root: RootKey,
  fromPath: Path,
  toPath: Path
): readonly NodeKey[] => {
  if (
    fromPath.length === 0 ||
    toPath.length === 0 ||
    !PathApi.equals(PathApi.parent(fromPath), PathApi.parent(toPath)) ||
    PathApi.compare(fromPath, toPath) > 0
  ) {
    return Object.freeze([]);
  }

  const parent = PathApi.parent(fromPath);
  const startIndex = fromPath.at(-1);
  const endIndex = toPath.at(-1);
  if (startIndex === undefined || endIndex === undefined) {
    return Object.freeze([]);
  }
  const keys: NodeKey[] = [];

  for (let i = startIndex; i <= endIndex; i += 1) {
    const key = viewKeyAt(view, [...parent, i], root);
    if (key) keys.push(key);
  }

  return Object.freeze(keys);
};

const areAllCanonicalRangeBlocksVisible = (
  owner: Editor,
  view: Editor,
  root: RootKey,
  canonical: Range
): boolean => {
  const [start, end] = RangeApi.edges(canonical);
  const startTop = start.path[0];
  const endTop = end.path[0];

  if (startTop === undefined || endTop === undefined) return false;

  for (let idx = startTop; idx <= endTop; idx += 1) {
    const checkAnchor = createAnchor(owner, [idx], {
      deletion: 'drop',
      root,
    });
    const visible = checkAnchor.resolve(view);
    checkAnchor.release();
    if (!visible) return false;
  }

  return true;
};

const resolveAnchorInView = (
  lane: LaneRecord,
  view: Editor
): ResolvedSpeculativeAnchor | null => {
  if (lane.status === 'aborted' || lane.status === 'promoted' || !lane.anchor) {
    return null;
  }

  const viewRoot = getEditorRuntimeRoot(view);

  if (viewRoot !== lane.root && viewRoot !== MAIN_ROOT_KEY) return null;

  const publicRoot = toPublicRoot(lane.root);
  const stored = lane.anchor;
  const hasLens = getViewLensSession(view) !== undefined;

  try {
    switch (stored.kind) {
      case 'point': {
        const pt = stored.anchor.resolve(view);
        if (!pt) return null;
        const nodeKey = viewKeyAt(view, pt.path, lane.root);

        return Object.freeze({
          at: pt,
          kind: 'point',
          nodeKey,
          root: publicRoot,
          side: stored.side,
        });
      }
      case 'range': {
        const range = stored.anchor.resolve(view);
        if (!range) return null;
        if (hasLens) {
          const canonical = resolveStoredAnchor<Range>(stored.anchor);
          if (
            !canonical ||
            !areAllCanonicalRangeBlocksVisible(
              lane.owner,
              view,
              lane.root,
              canonical
            )
          ) {
            return null;
          }
        }
        const nodeKeys = collectRangeTextNodeKeys(view, lane.root, range);

        return Object.freeze({
          at: range,
          kind: 'range',
          nodeKeys,
          root: publicRoot,
        });
      }
      case 'block': {
        const path = stored.anchor.resolve(view);
        if (!path) return null;
        const nodeKey = viewKeyAt(view, path, lane.root);

        return Object.freeze({
          at: path,
          kind: 'block',
          nodeKey,
          root: publicRoot,
          side: stored.side,
        });
      }
      case 'blocks': {
        const from = stored.fromAnchor.resolve(view);
        const to = stored.toAnchor.resolve(view);

        if (
          !from ||
          !to ||
          !PathApi.equals(PathApi.parent(from), PathApi.parent(to)) ||
          PathApi.compare(from, to) > 0
        ) {
          return null;
        }
        const nodeKeys = collectBlocksNodeKeys(view, lane.root, from, to);

        if (
          hasLens &&
          (nodeKeys.length !== stored.coveredSiblingKeys.length ||
            nodeKeys.some((key, i) => key !== stored.coveredSiblingKeys[i]))
        ) {
          return null;
        }

        return Object.freeze({
          from,
          kind: 'blocks',
          nodeKeys,
          root: publicRoot,
          to,
        });
      }
      default: {
        return null;
      }
    }
  } catch {
    return null;
  }
};

const resolveStoredAnchorExists = (lane: LaneRecord): boolean => {
  const stored = lane.anchor;

  if (!stored) return false;

  switch (stored.kind) {
    case 'point': {
      return resolveStoredAnchor<Point>(stored.anchor) !== null;
    }
    case 'range': {
      return resolveStoredAnchor<Range>(stored.anchor) !== null;
    }
    case 'block': {
      return resolveStoredAnchor<Path>(stored.anchor) !== null;
    }
    case 'blocks': {
      const from = resolveStoredAnchor<Path>(stored.fromAnchor);
      const to = resolveStoredAnchor<Path>(stored.toAnchor);

      return (
        from !== null &&
        to !== null &&
        PathApi.equals(PathApi.parent(from), PathApi.parent(to)) &&
        PathApi.compare(from, to) <= 0
      );
    }
    default: {
      return false;
    }
  }
};

const ownerNodeKeyOfAnchor = (
  anchor: ResolvedSpeculativeAnchor | null
): NodeKey | null => {
  if (!anchor) return null;
  if (anchor.kind === 'point' || anchor.kind === 'block') {
    return anchor.nodeKey;
  }

  return anchor.nodeKeys[0] ?? null;
};

const isAbandonedPendingOpen = (lane: LaneRecord): boolean =>
  lane.pendingOpen && lane.openToken !== null && !lane.openToken.active;

const buildSnapshot = (
  lane: LaneRecord,
  view: Editor,
  usePaint: boolean
): SpeculativeLaneSnapshot => {
  if (isAbandonedPendingOpen(lane)) {
    const abandoned = Object.freeze({
      anchor: null,
      createdAt: lane.createdAt,
      hypothesisTail: lane.hypothesisTail,
      id: lane.id,
      meta: lane.meta,
      revision: lane.revision,
      root: toPublicRoot(lane.root),
      stablePrefix: lane.stablePrefix,
      staleReason: null,
      status: 'aborted' as const,
      unflushedCount: 0,
      updatedAt: lane.updatedAt,
    });
    SNAPSHOT_INSTANCE_IDS.set(abandoned, lane.instanceId);
    return abandoned;
  }

  if (
    !usePaint &&
    lane.terminalSnapshot &&
    (lane.status === 'aborted' || lane.status === 'promoted')
  ) {
    return lane.terminalSnapshot;
  }

  const status = usePaint ? lane.paintStatus : lane.status;
  const anchor =
    status === 'aborted' || status === 'promoted'
      ? null
      : resolveAnchorInView(lane, view);

  const snap = Object.freeze({
    anchor,
    createdAt: lane.createdAt,
    hypothesisTail: usePaint ? lane.paintHypothesisTail : lane.hypothesisTail,
    id: lane.id,
    meta: usePaint ? lane.paintMeta : lane.meta,
    revision: usePaint ? lane.paintRevision : lane.revision,
    root: toPublicRoot(lane.root),
    stablePrefix: usePaint ? lane.paintStablePrefix : lane.stablePrefix,
    staleReason: usePaint ? lane.paintStaleReason : lane.staleReason,
    status,
    unflushedCount: usePaint ? 0 : lane.unflushedCount,
    updatedAt: lane.updatedAt,
  });
  SNAPSHOT_INSTANCE_IDS.set(snap, lane.instanceId);
  return snap;
};

const clearLaneTimers = (lane: LaneRecord): void => {
  if (lane.cancelScheduledFlush) {
    lane.cancelScheduledFlush();
    lane.cancelScheduledFlush = null;
  }
  if (lane.ttlTimer !== null) {
    clearTimeout(lane.ttlTimer);
    lane.ttlTimer = null;
  }
};

const scheduleWith = (
  scheduler: SpeculativeScheduler,
  flush: () => void
): (() => void) => {
  if (scheduler === 'sync') {
    flush();
    return () => {};
  }
  if (scheduler === 'microtask') {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) flush();
    });
    return () => {
      cancelled = true;
    };
  }
  if (scheduler === 'raf') {
    const raf =
      typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame.bind(globalThis)
        : null;
    const caf =
      typeof globalThis.cancelAnimationFrame === 'function'
        ? globalThis.cancelAnimationFrame.bind(globalThis)
        : null;

    if (raf && caf) {
      let cancelled = false;
      const handle = raf(() => {
        if (!cancelled) flush();
      });
      return () => {
        cancelled = true;
        caf(handle);
      };
    }

    const handle = setTimeout(flush, 16);
    return () => {
      clearTimeout(handle);
    };
  }

  return scheduler.schedule(flush);
};

const captureStoredAnchor = (
  view: Editor,
  owner: Editor,
  input: SpeculativeAnchorInput
): Readonly<{ root: RootKey; stored: StoredLaneAnchor }> => {
  const deletion: AnchorDeletionPolicy = input.deletion ?? 'drop';
  const root = resolveAnchorInputRoot(view, input);
  const lensSession = getViewLensSession(view);
  const storedValue = getEditorDocumentValue(owner);

  switch (input.kind) {
    case 'point': {
      const association: AnchorAssociation = input.association ?? 'forward';
      const anchor = createAnchor(view, input.at, {
        association,
        deletion,
        root,
      });

      if (!resolveStoredAnchor(anchor)) {
        anchor.release();
        throw new Error(
          'Cannot open speculative lane: point anchor does not resolve in editor.'
        );
      }

      return {
        root,
        stored: {
          anchor,
          association,
          deletion,
          kind: 'point',
          side: input.side ?? 1,
        },
      };
    }
    case 'range': {
      const association: RangeAnchorAssociation = input.association ?? 'inward';
      const anchor = createAnchor(view, input.at, {
        association,
        deletion,
        root,
      });
      const canonical = resolveStoredAnchor<Range>(anchor);

      if (!canonical) {
        anchor.release();
        throw new Error(
          'Cannot open speculative lane: range anchor does not resolve in editor.'
        );
      }

      if (
        lensSession &&
        !areAllCanonicalRangeBlocksVisible(owner, view, root, canonical)
      ) {
        anchor.release();
        throw new Error(
          'Cannot open speculative lane: range anchor spans a block hidden by the active lens.'
        );
      }

      return {
        root,
        stored: {
          anchor,
          association,
          coveredSlice: extractCanonicalRangeSlice(
            storedValue,
            root,
            canonical
          ),
          deletion,
          kind: 'range',
          lastCanonicalRangePos: computeCanonicalRangePos(
            storedValue,
            root,
            canonical
          ),
        },
      };
    }
    case 'block': {
      const anchor = createAnchor(view, input.at, { deletion, root });

      if (!resolveStoredAnchor(anchor)) {
        anchor.release();
        throw new Error(
          'Cannot open speculative lane: block anchor does not resolve in editor.'
        );
      }

      return {
        root,
        stored: {
          anchor,
          deletion,
          kind: 'block',
          side: input.side ?? 1,
        },
      };
    }
    case 'blocks': {
      const toInput = input.to ?? input.from;

      if (
        !PathApi.equals(PathApi.parent(input.from), PathApi.parent(toInput)) ||
        PathApi.compare(input.from, toInput) > 0
      ) {
        throw new Error(
          'Cannot open speculative lane: blocks anchor requires sibling paths with from <= to.'
        );
      }

      const fromAnchor = createAnchor(view, input.from, { deletion, root });
      const toAnchor = createAnchor(view, toInput, { deletion, root });
      const canonicalFrom = resolveStoredAnchor<Path>(fromAnchor);
      const canonicalTo = resolveStoredAnchor<Path>(toAnchor);

      if (!canonicalFrom || !canonicalTo) {
        fromAnchor.release();
        toAnchor.release();
        throw new Error(
          'Cannot open speculative lane: blocks anchor does not resolve in editor.'
        );
      }

      const run = readCanonicalSiblingRun(
        owner,
        root,
        canonicalFrom,
        canonicalTo
      );

      if (!run) {
        fromAnchor.release();
        toAnchor.release();
        throw new Error(
          'Cannot open speculative lane: blocks anchor must resolve to a contiguous sibling run.'
        );
      }

      if (lensSession) {
        const parent = PathApi.parent(canonicalFrom);
        const startIdx = canonicalFrom.at(-1);
        const endIdx = canonicalTo.at(-1);

        if (startIdx !== undefined && endIdx !== undefined) {
          for (let i = startIdx; i <= endIdx; i += 1) {
            const checkAnchor = createAnchor(owner, [...parent, i], {
              deletion: 'drop',
              root,
            });
            const visible = checkAnchor.resolve(view);
            checkAnchor.release();
            if (!visible) {
              fromAnchor.release();
              toAnchor.release();
              throw new Error(
                'Cannot open speculative lane: blocks anchor spans a block hidden by the active lens.'
              );
            }
          }
        }
      }

      return {
        root,
        stored: {
          coveredNodes: run.nodes,
          coveredSiblingKeys: run.siblingKeys,
          deletion,
          fromAnchor,
          kind: 'blocks',
          lastCanonicalSpanPos: computeCanonicalBlocksPos(
            storedValue,
            root,
            canonicalFrom,
            canonicalTo
          ),
          parentKey: run.parentKey,
          toAnchor,
        },
      };
    }
    default: {
      throw new Error('Unsupported speculative anchor kind.');
    }
  }
};

const syncPaintFromLogical = (lane: LaneRecord): void => {
  lane.paintStablePrefix = lane.stablePrefix;
  lane.paintHypothesisTail = lane.hypothesisTail;
  lane.paintMeta = lane.meta;
  lane.paintRevision = lane.revision;
  lane.paintStatus = lane.status;
  lane.paintStaleReason = lane.staleReason;
  lane.paintDirty = false;
  lane.unflushedCount = 0;
};

const reportListenerFailure = (owner: Editor, cause: unknown): void => {
  reportEditorLifecycleError(
    Object.freeze({
      cause,
      editor: owner,
      phase: 'after-commit',
      pluginName: '$speculative',
    })
  );
};

const notifyPaint = (registry: SpeculativeRegistry): void => {
  registry.paintVersion += 1;
  for (const listener of [...registry.paintListeners]) {
    try {
      listener();
    } catch (error) {
      reportListenerFailure(registry.owner, error);
    }
  }
};

const notifyLogical = (
  registry: SpeculativeRegistry,
  changedLanes?: readonly LaneRecord[]
): void => {
  registry.registryVersion += 1;
  if (changedLanes) {
    for (const lane of changedLanes) {
      if (lane.laneListeners.size > 0) {
        const snap = buildSnapshot(lane, lane.originView, false);
        for (const listener of [...lane.laneListeners]) {
          try {
            listener(snap);
          } catch (error) {
            reportListenerFailure(registry.owner, error);
          }
        }
      }
    }
  }
  for (const listener of [...registry.logicalListeners]) {
    try {
      listener();
    } catch (error) {
      reportListenerFailure(registry.owner, error);
    }
  }
};

const maybeTeardownRegistryHooks = (registry: SpeculativeRegistry): void => {
  if (registry.lanes.size > 0) return;

  if (registry.compositionUnsub) {
    registry.compositionUnsub();
    registry.compositionUnsub = null;
  }
  const ownerStore = peekOwnerStore(registry.owner);

  if (
    ownerStore &&
    registry.logicalListeners.size === 0 &&
    registry.paintListeners.size === 0
  ) {
    ownerStore.speculativeRuntime = undefined;
    setEditorTxInterestBit(ownerStore.owner, TX_INTEREST.SPECULATIVE, false);
  }
};

const ensureCompositionSubscription = (registry: SpeculativeRegistry): void => {
  if (registry.compositionUnsub) return;

  registry.compositionUnsub = subscribeOwnerComposition(registry.owner, () => {
    if (isOwnerComposing(registry.owner)) return;

    const flushedLanes: LaneRecord[] = [];

    for (const lane of registry.lanes.values()) {
      if (lane.paintDirty) {
        if (lane.cancelScheduledFlush) {
          lane.cancelScheduledFlush();
          lane.cancelScheduledFlush = null;
        }
        syncPaintFromLogical(lane);
        flushedLanes.push(lane);
      }
    }
    if (flushedLanes.length > 0) {
      registry.registryVersion += 1;
      notifyPaint(registry);
    }
  });
};

const finalizeLaneTerminal = (
  registry: SpeculativeRegistry,
  lane: LaneRecord,
  status: 'aborted' | 'promoted',
  syncPaint: boolean,
  terminalOverride?: Readonly<{
    hypothesisTail: SpeculativeValue;
    revision: number;
    stablePrefix: SpeculativeValue;
  }>,
  deferTeardown = false
): void => {
  clearLaneTimers(lane);
  lane.status = status;
  lane.pendingAllPromoteToken = null;
  lane.pendingOpen = false;
  lane.openToken = null;
  lane.updatedAt = Date.now();
  releaseStoredAnchor(lane.anchor);
  lane.anchor = null;
  if (syncPaint) {
    syncPaintFromLogical(lane);
  }
  lane.terminalSnapshot = Object.freeze({
    anchor: null,
    createdAt: lane.createdAt,
    hypothesisTail: terminalOverride?.hypothesisTail ?? lane.hypothesisTail,
    id: lane.id,
    meta: lane.meta,
    revision: terminalOverride?.revision ?? lane.revision,
    root: toPublicRoot(lane.root),
    stablePrefix: terminalOverride?.stablePrefix ?? lane.stablePrefix,
    staleReason: lane.staleReason,
    status,
    unflushedCount: 0,
    updatedAt: lane.updatedAt,
  });
  SNAPSHOT_INSTANCE_IDS.set(lane.terminalSnapshot, lane.instanceId);
  if (registry.lanes.get(lane.id) === lane) {
    registry.lanes.delete(lane.id);
  }
  if (!deferTeardown) {
    maybeTeardownRegistryHooks(registry);
  }
};

const transitionLaneStale = (
  lane: LaneRecord,
  reason: SpeculativeStaleReason
): void => {
  clearLaneTimers(lane);
  lane.status = 'stale';
  lane.staleReason = reason;
  lane.pendingAllPromoteToken = null;
  lane.updatedAt = Date.now();
  syncPaintFromLogical(lane);
};

const applyReviseInput = (
  lane: LaneRecord,
  input: SpeculativeReviseInput<SpeculativeValue>
): void => {
  if (input.stablePrefix !== undefined && input.appendStable !== undefined) {
    throw new Error(
      'SpeculativeLane.revise() cannot set both stablePrefix and appendStable in one call.'
    );
  }
  if (input.stablePrefix !== undefined) {
    lane.stablePrefix = freezeValue(input.stablePrefix);
  } else if (input.appendStable !== undefined) {
    lane.stablePrefix = combineValues(
      lane.stablePrefix,
      freezeValue(input.appendStable),
      lane.isTextLane
    );
  }
  if (input.hypothesisTail !== undefined) {
    lane.hypothesisTail = freezeValue(input.hypothesisTail);
  }
  if ('meta' in input) {
    lane.meta = input.meta;
  }
  lane.revision += 1;
  lane.updatedAt = Date.now();
};

const resetTtlTimer = (
  registry: SpeculativeRegistry,
  lane: LaneRecord
): void => {
  if (lane.ttlTimer !== null) {
    clearTimeout(lane.ttlTimer);
    lane.ttlTimer = null;
  }
  if (lane.ttlMs === undefined || lane.status !== 'active') return;

  lane.ttlTimer = setTimeout(() => {
    if (lane.status !== 'active') return;
    finalizeLaneTerminal(registry, lane, 'aborted', true);
    notifyPaint(registry);
    notifyLogical(registry, [lane]);
  }, lane.ttlMs);
};

const flushLanePaint = (
  registry: SpeculativeRegistry,
  lane: LaneRecord
): void => {
  if (lane.cancelScheduledFlush) {
    lane.cancelScheduledFlush();
    lane.cancelScheduledFlush = null;
  }
  if (!lane.paintDirty) return;
  if (lane.deferDuringComposition && isOwnerComposing(registry.owner)) {
    return;
  }
  syncPaintFromLogical(lane);
  registry.registryVersion += 1;
  notifyPaint(registry);
};

const scheduleLanePaint = (
  registry: SpeculativeRegistry,
  lane: LaneRecord
): void => {
  lane.paintDirty = true;
  if (lane.deferDuringComposition && isOwnerComposing(registry.owner)) {
    return;
  }
  if (lane.scheduler === 'sync') {
    syncPaintFromLogical(lane);
    registry.registryVersion += 1;
    notifyPaint(registry);
    return;
  }
  if (lane.cancelScheduledFlush) return;
  lane.cancelScheduledFlush = scheduleWith(lane.scheduler, () => {
    lane.cancelScheduledFlush = null;
    flushLanePaint(registry, lane);
  });
};

const refreshLaneConflictBaseline = (
  owner: Editor,
  lane: LaneRecord,
  docValue: EditorDocumentValue
): void => {
  const stored = lane.anchor;

  if (!stored) return;

  if (stored.kind === 'range') {
    const nextCanonical = resolveStoredAnchor<Range>(stored.anchor);
    stored.coveredSlice = nextCanonical
      ? extractCanonicalRangeSlice(docValue, lane.root, nextCanonical)
      : EMPTY_DESCENDANTS;
    stored.lastCanonicalRangePos = nextCanonical
      ? computeCanonicalRangePos(docValue, lane.root, nextCanonical)
      : null;
  } else if (stored.kind === 'blocks') {
    const nextFrom = resolveStoredAnchor<Path>(stored.fromAnchor);
    const nextTo = resolveStoredAnchor<Path>(stored.toAnchor);
    const nextRun =
      nextFrom && nextTo
        ? readCanonicalSiblingRun(owner, lane.root, nextFrom, nextTo)
        : null;

    if (nextRun && nextFrom && nextTo) {
      stored.coveredNodes = nextRun.nodes;
      stored.coveredSiblingKeys = nextRun.siblingKeys;
      stored.parentKey = nextRun.parentKey;
      stored.lastCanonicalSpanPos = computeCanonicalBlocksPos(
        docValue,
        lane.root,
        nextFrom,
        nextTo
      );
    }
  }
};

const registerOpenedLane = (
  registry: SpeculativeRegistry,
  lane: LaneRecord,
  docValue?: EditorDocumentValue
): boolean => {
  ensureRegistry(registry.owner);

  const existing = registry.lanes.get(lane.id);

  if (existing && existing !== lane) {
    if (existing.status === 'active') {
      lane.pendingOpen = false;
      lane.openToken = null;
      releaseStoredAnchor(lane.anchor);
      lane.anchor = null;
      return false;
    }
    clearLaneTimers(existing);
    releaseStoredAnchor(existing.anchor);
    existing.anchor = null;
    registry.lanes.delete(existing.id);
  }

  lane.pendingOpen = false;
  lane.openToken = null;

  if (!resolveStoredAnchorExists(lane)) {
    if (lane.onConflict === 'abort') {
      finalizeLaneTerminal(registry, lane, 'aborted', true, undefined, true);
    } else {
      transitionLaneStale(lane, 'anchor-deleted');
      registry.lanes.set(lane.id, lane);
    }
    return false;
  }

  if (docValue) {
    refreshLaneConflictBaseline(registry.owner, lane, docValue);
  }

  if (lane.deferDuringComposition && isOwnerComposing(registry.owner)) {
    lane.paintHypothesisTail = emptyValueFor(lane.isTextLane);
    lane.paintStablePrefix = emptyValueFor(lane.isTextLane);
    lane.paintDirty = true;
    lane.unflushedCount =
      isNonEmptyValue(lane.stablePrefix) || isNonEmptyValue(lane.hypothesisTail)
        ? 1
        : 0;
  } else {
    syncPaintFromLogical(lane);
  }
  registry.lanes.set(lane.id, lane);
  if (lane.deferDuringComposition) {
    ensureCompositionSubscription(registry);
  }
  resetTtlTimer(registry, lane);
  return true;
};

const applyStagedActionsOnUnchanged = (
  registry: SpeculativeRegistry,
  snapshot: TransactionSnapshot
): void => {
  const actions = snapshot.stagedSpeculativeActions as
    | StagedSpeculativeAction[]
    | undefined;

  if (!actions || actions.length === 0) return;

  const changedLanes: LaneRecord[] = [];
  let anyPaintChanged = false;

  for (const action of actions) {
    if (action.requireCommit) continue;
    const { lane } = action;

    if (action.kind === 'open') {
      if (lane.pendingOpen && registerOpenedLane(registry, lane)) {
        changedLanes.push(lane);
        if (!lane.paintDirty) anyPaintChanged = true;
      }
      continue;
    }

    if (registry.lanes.get(lane.id) !== lane) continue;

    if (
      action.kind === 'abort' &&
      (lane.status === 'active' || lane.status === 'stale')
    ) {
      finalizeLaneTerminal(registry, lane, 'aborted', true, undefined, true);
      changedLanes.push(lane);
      anyPaintChanged = true;
    } else if (action.kind === 'revise' && lane.status === 'active') {
      applyReviseInput(lane, action.input);
      lane.unflushedCount += 1;
      resetTtlTimer(registry, lane);
      scheduleLanePaint(registry, lane);
      changedLanes.push(lane);
    }
  }

  if (anyPaintChanged) {
    notifyPaint(registry);
  }
  if (changedLanes.length > 0) {
    notifyLogical(registry, changedLanes);
  }
  maybeTeardownRegistryHooks(registry);
};

const handleRegistryCommit = (
  registry: SpeculativeRegistry,
  commit: EditorCommit,
  snapshot: TransactionSnapshot,
  beforeValue: EditorDocumentValue,
  afterValue: EditorDocumentValue
): (() => void) | undefined => {
  const actions = (snapshot.stagedSpeculativeActions ??
    []) as StagedSpeculativeAction[];
  const promotedLanes = new Set<LaneRecord>();

  for (const action of actions) {
    if (action.kind === 'promote') {
      promotedLanes.add(action.lane);
    }
  }

  const isDocReplace = commit.annotations[documentReplacement.key] === true;
  const changedLanes: LaneRecord[] = [];
  let anyPaintChanged = false;

  // 1. Evaluate anchor survival, conflict checks, and coordinate refresh for all active non-promoted lanes.
  for (const lane of [...registry.lanes.values()]) {
    if (lane.status !== 'active' || promotedLanes.has(lane)) continue;

    if (isDocReplace) {
      if (lane.onConflict === 'abort') {
        finalizeLaneTerminal(registry, lane, 'aborted', true, undefined, true);
      } else {
        transitionLaneStale(lane, 'document-replaced');
      }
      changedLanes.push(lane);
      anyPaintChanged = true;
      continue;
    }

    if (commit.changes.deleteRoots.has(lane.root)) {
      if (lane.onConflict === 'abort') {
        finalizeLaneTerminal(registry, lane, 'aborted', true, undefined, true);
      } else {
        transitionLaneStale(lane, 'root-deleted');
      }
      changedLanes.push(lane);
      anyPaintChanged = true;
      continue;
    }

    if (
      commit.changes.empty ||
      !getInternalDocumentRootChange(commit.changes, lane.root)
    ) {
      continue;
    }

    if (!resolveStoredAnchorExists(lane)) {
      if (lane.onConflict === 'abort') {
        finalizeLaneTerminal(registry, lane, 'aborted', true, undefined, true);
      } else {
        transitionLaneStale(lane, 'anchor-deleted');
      }
      changedLanes.push(lane);
      anyPaintChanged = true;
      continue;
    }

    const stored = lane.anchor;

    if (!stored) continue;

    if (stored.kind === 'range') {
      const prevPos = stored.lastCanonicalRangePos;
      const nextCanonical = resolveStoredAnchor<Range>(stored.anchor);
      const nextSlice = nextCanonical
        ? extractCanonicalRangeSlice(afterValue, lane.root, nextCanonical)
        : EMPTY_DESCENDANTS;
      const interiorHit =
        (prevPos !== null &&
          hasStrictInteriorChange(commit, lane.root, prevPos[0], prevPos[1])) ||
        !jsonEqual(stored.coveredSlice, nextSlice);

      if (interiorHit && lane.onConflict !== 'remap') {
        if (lane.onConflict === 'abort') {
          finalizeLaneTerminal(
            registry,
            lane,
            'aborted',
            true,
            undefined,
            true
          );
        } else {
          transitionLaneStale(lane, 'target-modified');
        }
        changedLanes.push(lane);
        anyPaintChanged = true;
        continue;
      }

      stored.coveredSlice = nextSlice;
      stored.lastCanonicalRangePos = nextCanonical
        ? computeCanonicalRangePos(afterValue, lane.root, nextCanonical)
        : null;
      anyPaintChanged = true;
      changedLanes.push(lane);
      continue;
    }

    if (stored.kind === 'blocks') {
      const nextFrom = resolveStoredAnchor<Path>(stored.fromAnchor);
      const nextTo = resolveStoredAnchor<Path>(stored.toAnchor);
      const nextRun =
        nextFrom && nextTo
          ? readCanonicalSiblingRun(registry.owner, lane.root, nextFrom, nextTo)
          : null;

      let conflicted = false;

      if (!nextRun) {
        conflicted = true;
      } else if (
        nextRun.parentKey !== stored.parentKey ||
        nextRun.siblingKeys.length !== stored.coveredSiblingKeys.length ||
        nextRun.siblingKeys.some(
          (key, i) => key !== stored.coveredSiblingKeys[i]
        ) ||
        !jsonEqual(stored.coveredNodes, nextRun.nodes)
      ) {
        conflicted = true;
      }

      if (conflicted && lane.onConflict !== 'remap') {
        if (lane.onConflict === 'abort') {
          finalizeLaneTerminal(
            registry,
            lane,
            'aborted',
            true,
            undefined,
            true
          );
        } else {
          transitionLaneStale(lane, 'target-modified');
        }
        changedLanes.push(lane);
        anyPaintChanged = true;
        continue;
      }

      if (nextRun && nextFrom && nextTo) {
        stored.coveredNodes = nextRun.nodes;
        stored.coveredSiblingKeys = nextRun.siblingKeys;
        stored.parentKey = nextRun.parentKey;
        stored.lastCanonicalSpanPos = computeCanonicalBlocksPos(
          afterValue,
          lane.root,
          nextFrom,
          nextTo
        );
      }
      anyPaintChanged = true;
      changedLanes.push(lane);
      continue;
    }

    // point or block anchor survived on the modified root: refresh paint emitters.
    anyPaintChanged = true;
    changedLanes.push(lane);
  }

  // 2. Apply staged actions atomically with the commit before indexRuntime and notifyListeners.
  for (const action of actions) {
    const { lane } = action;

    if (action.kind === 'open') {
      if (lane.pendingOpen && registerOpenedLane(registry, lane, afterValue)) {
        changedLanes.push(lane);
        if (!lane.paintDirty) anyPaintChanged = true;
      }
      continue;
    }

    if (registry.lanes.get(lane.id) !== lane) continue;

    if (action.kind === 'promote') {
      if (action.receipt) {
        action.receipt.committedVersion = commit.version;
      }
      if (action.scope === 'all') {
        action.landingRef.pointTracker?.release();
        action.landingRef.blockTracker?.release();
        finalizeLaneTerminal(
          registry,
          lane,
          'promoted',
          true,
          {
            hypothesisTail: action.promotedHypothesisTail,
            revision: action.expectedRevision,
            stablePrefix: action.promotedStablePrefix,
          },
          true
        );
      } else {
        lane.stablePrefix = emptyValueFor(lane.isTextLane);
        lane.revision += 1;
        lane.updatedAt = Date.now();
        try {
          if (action.landingRef.customAnchor) {
            const nextCaptured = captureStoredAnchor(
              action.targetView,
              registry.owner,
              action.landingRef.customAnchor
            );
            releaseStoredAnchor(lane.anchor);
            lane.anchor = nextCaptured.stored;
            lane.root = nextCaptured.root;
          } else if (lane.anchor?.kind === 'point') {
            const canonicalFromTracker = action.landingRef.pointTracker
              ? resolveStoredAnchor<Point>(action.landingRef.pointTracker)
              : null;
            const landingPoint =
              canonicalFromTracker ?? action.landingRef.point;
            const anchorTarget = canonicalFromTracker
              ? registry.owner
              : action.targetView;

            if (landingPoint) {
              const old = lane.anchor;
              const nextAnchor = createAnchor(anchorTarget, landingPoint, {
                association: old.association,
                deletion: old.deletion,
                root: lane.root,
              });
              if (!resolveStoredAnchor(nextAnchor)) {
                nextAnchor.release();
                transitionLaneStale(lane, 'anchor-deleted');
              } else {
                old.anchor.release();
                lane.anchor = {
                  ...old,
                  anchor: nextAnchor,
                };
              }
            }
          } else if (lane.anchor?.kind === 'block') {
            const canonicalBlockPath = action.landingRef.blockTracker
              ? resolveStoredAnchor<Path>(action.landingRef.blockTracker)
              : null;
            const landingBlockPath =
              canonicalBlockPath ?? action.landingRef.blockPath;
            const anchorTarget = canonicalBlockPath
              ? registry.owner
              : action.targetView;

            if (landingBlockPath) {
              const old = lane.anchor;
              const nextAnchor = createAnchor(anchorTarget, landingBlockPath, {
                deletion: old.deletion,
                root: lane.root,
              });
              if (!resolveStoredAnchor(nextAnchor)) {
                nextAnchor.release();
                transitionLaneStale(lane, 'anchor-deleted');
              } else {
                old.anchor.release();
                lane.anchor = {
                  ...old,
                  anchor: nextAnchor,
                };
              }
            }
          } else if (
            lane.anchor?.kind === 'range' ||
            lane.anchor?.kind === 'blocks'
          ) {
            if (!resolveStoredAnchorExists(lane)) {
              transitionLaneStale(lane, 'anchor-deleted');
            } else {
              refreshLaneConflictBaseline(registry.owner, lane, afterValue);
            }
          }
        } catch {
          transitionLaneStale(lane, 'anchor-deleted');
        } finally {
          action.landingRef.pointTracker?.release();
          action.landingRef.blockTracker?.release();
        }
        syncPaintFromLogical(lane);
        resetTtlTimer(registry, lane);
      }
      changedLanes.push(lane);
      anyPaintChanged = true;
    } else if (action.kind === 'revise') {
      if (lane.status !== 'active') continue;
      applyReviseInput(lane, action.input);
      resetTtlTimer(registry, lane);
      changedLanes.push(lane);
      if (lane.deferDuringComposition && isOwnerComposing(registry.owner)) {
        lane.paintDirty = true;
        lane.unflushedCount += 1;
      } else {
        syncPaintFromLogical(lane);
        anyPaintChanged = true;
      }
    } else if (
      action.kind === 'abort' &&
      (lane.status === 'active' || lane.status === 'stale')
    ) {
      finalizeLaneTerminal(registry, lane, 'aborted', true, undefined, true);
      changedLanes.push(lane);
      anyPaintChanged = true;
    }
  }

  // Silence unused-param lint while keeping beforeValue available for future extensions.
  void beforeValue;

  if (!anyPaintChanged && changedLanes.length === 0) {
    maybeTeardownRegistryHooks(registry);
    return undefined;
  }

  return () => {
    if (anyPaintChanged) {
      notifyPaint(registry);
    }
    if (changedLanes.length > 0) {
      notifyLogical(registry, changedLanes);
    }
    maybeTeardownRegistryHooks(registry);
  };
};

const destroyRegistry = (registry: SpeculativeRegistry): void => {
  const affected: LaneRecord[] = [];

  for (const lane of [...registry.lanes.values()]) {
    clearLaneTimers(lane);
    if (lane.status === 'active') {
      lane.status = 'stale';
      lane.staleReason = 'editor-destroyed';
      lane.updatedAt = Date.now();
      syncPaintFromLogical(lane);
      affected.push(lane);
    }
    releaseStoredAnchor(lane.anchor);
    lane.anchor = null;
  }
  registry.lanes.clear();
  if (registry.compositionUnsub) {
    registry.compositionUnsub();
    registry.compositionUnsub = null;
  }
  if (affected.length > 0) {
    notifyPaint(registry);
    notifyLogical(registry, affected);
  }
};

const ensureRegistry = (owner: Editor): SpeculativeRegistry => {
  let registry = REGISTRIES.get(owner);

  if (!registry) {
    registry = {
      compositionUnsub: null,
      lanes: new Map(),
      logicalListeners: new Set(),
      nextIdCounter: 0,
      owner,
      paintCache: new WeakMap(),
      paintListeners: new Set(),
      paintVersion: 0,
      registryVersion: 0,
      viewCache: new WeakMap(),
    };
    REGISTRIES.set(owner, registry);
  }

  const ownerStore = getOwnerStore(owner);

  if (!ownerStore.speculativeRuntime) {
    const reg = registry;
    setEditorTxInterestBit(ownerStore.owner, TX_INTEREST.SPECULATIVE, true);
    ownerStore.speculativeRuntime = {
      destroy: () => destroyRegistry(reg),
      onCommit: (commit, snapshot, beforeValue, afterValue) =>
        handleRegistryCommit(reg, commit, snapshot, beforeValue, afterValue),
      onUnchanged: (snapshot) => applyStagedActionsOnUnchanged(reg, snapshot),
    };
  }

  return registry;
};

const peekRegistry = (owner: Editor): SpeculativeRegistry | undefined =>
  REGISTRIES.get(owner);

const appendPromotionAnnotation = (
  tx: SpeculativeTransaction,
  record: SpeculativePromotionRecord
): void => {
  const existing = tx.annotations.get(speculativePromotion) ?? [];

  tx.annotations.set(
    speculativePromotion,
    Object.freeze([...existing, Object.freeze(record)])
  );
};

const validateDefaultPayload = (
  anchor: ResolvedSpeculativeAnchor,
  payload: SpeculativeValue
): boolean => {
  if (anchor.kind === 'point' || anchor.kind === 'range') {
    return typeof payload === 'string' || Array.isArray(payload);
  }
  if (!Array.isArray(payload) || payload.length === 0) return false;

  return payload.every((node) => ElementApi.isElement(node));
};

const applyDefaultWrite = (
  tx: SpeculativeTransaction,
  targetView: Editor,
  anchor: ResolvedSpeculativeAnchor,
  payload: SpeculativeValue,
  selectionPolicy: 'after' | 'preserve' | 'unchanged',
  landingRef: PromoteLandingRef,
  trackLanding: boolean
): void => {
  const isLens = getViewLensSession(targetView) !== undefined;
  const beforeSelection: Range | null =
    selectionPolicy === 'preserve' ? tx.selection() : null;
  const laneRoot = anchor.root ?? MAIN_ROOT_KEY;
  const selectionRoot =
    beforeSelection?.anchor.root ?? getEditorRuntimeRoot(targetView);
  const sameRootSelection =
    beforeSelection !== null && selectionRoot === laneRoot;
  const preservedSelectionAnchor =
    selectionPolicy === 'preserve' && sameRootSelection
      ? createScopedAnchor(targetView, beforeSelection, {
          association: 'backward',
          deletion: 'nearest',
          root: laneRoot,
        })
      : null;

  let afterPoint: Point | undefined;

  const runInLaneRoot = <T>(fn: () => T): T =>
    getEditorRuntimeRoot(targetView) === laneRoot
      ? fn()
      : withEditorUpdateRootScope(targetView, laneRoot, fn);

  switch (anchor.kind) {
    case 'point': {
      const targetPoint = withPointRoot(anchor.at, laneRoot);
      const endTracker = createScopedAnchor(targetView, targetPoint, {
        association: 'forward',
        deletion: 'nearest',
        root: laneRoot,
      });

      if (typeof payload === 'string') {
        tx.text.insert(payload, { at: targetPoint });
        afterPoint = endTracker.resolve() ?? {
          ...targetPoint,
          offset: targetPoint.offset + payload.length,
        };
      } else {
        tx.slice.replace(ContentSlice.closed(payload), { at: targetPoint });
        const postSel = tx.selection();
        const postSelRoot =
          postSel?.anchor.root ?? getEditorRuntimeRoot(targetView);
        afterPoint =
          postSel && RangeApi.isCollapsed(postSel) && postSelRoot === laneRoot
            ? postSel.anchor
            : (endTracker.resolve() ?? targetPoint);
      }
      landingRef.point = afterPoint;
      if (trackLanding && afterPoint) {
        landingRef.pointTracker = createAnchor(targetView, afterPoint, {
          association: 'forward',
          deletion: 'nearest',
          root: laneRoot,
        });
      }
      break;
    }
    case 'range': {
      const targetRange = withRangeRoot(anchor.at, laneRoot);
      const [start] = RangeApi.edges(targetRange);
      const endTracker = createScopedAnchor(targetView, start, {
        association: 'forward',
        deletion: 'nearest',
        root: laneRoot,
      });

      if (typeof payload === 'string') {
        tx.text.insert(payload, { at: targetRange });
        afterPoint = endTracker.resolve() ?? {
          ...start,
          offset: start.offset + payload.length,
        };
      } else {
        tx.slice.replace(ContentSlice.closed(payload), { at: targetRange });
        const postSel = tx.selection();
        const postSelRoot =
          postSel?.anchor.root ?? getEditorRuntimeRoot(targetView);
        afterPoint =
          postSel && RangeApi.isCollapsed(postSel) && postSelRoot === laneRoot
            ? postSel.anchor
            : (endTracker.resolve() ?? RangeApi.start(targetRange));
      }
      break;
    }
    case 'block': {
      const elements = payload as readonly Descendant[];
      const insertAt = anchor.side < 0 ? anchor.at : PathApi.next(anchor.at);
      const insertIndex = insertAt.at(-1);

      runInLaneRoot(() => {
        tx.nodes.insert(elements, { at: insertAt });
        if (insertIndex !== undefined) {
          const lastInsertedPath = [
            ...PathApi.parent(insertAt),
            insertIndex + elements.length - 1,
          ];

          if (anchor.side >= 0) {
            landingRef.blockPath = lastInsertedPath;
            if (trackLanding) {
              landingRef.blockTracker = createAnchor(
                targetView,
                lastInsertedPath,
                {
                  deletion: 'nearest',
                  root: laneRoot,
                }
              );
            }
          }
          const rawEnd = tx.points.end(lastInsertedPath);
          afterPoint = rawEnd ? withPointRoot(rawEnd, laneRoot) : undefined;
        }
      });
      break;
    }
    case 'blocks': {
      const elements = payload as readonly Descendant[];
      const parent = PathApi.parent(anchor.from);
      const startIndex = anchor.from.at(-1);
      const endIndex = anchor.to.at(-1);
      if (startIndex === undefined || endIndex === undefined) break;
      const insertAt = PathApi.next(anchor.to);

      runInLaneRoot(() => {
        tx.nodes.insert(elements, { at: insertAt });
        for (let i = endIndex; i >= startIndex; i -= 1) {
          tx.nodes.remove({ at: [...parent, i] });
        }
        const lastInsertedPath = [...parent, startIndex + elements.length - 1];
        const rawEnd = tx.points.end(lastInsertedPath);
        afterPoint = rawEnd ? withPointRoot(rawEnd, laneRoot) : undefined;
      });
      break;
    }
  }

  if (selectionPolicy === 'preserve') {
    if (preservedSelectionAnchor) {
      const mapped = preservedSelectionAnchor.resolve();
      if (mapped) {
        tx.selection.set(mapped);
      }
    } else if (beforeSelection !== null && !isLens) {
      tx.selection.set(beforeSelection);
    }
  } else if (selectionPolicy === 'after' && afterPoint) {
    tx.selection.set({
      anchor: afterPoint,
      focus: afterPoint,
    });
  }
};

const validatePromoteTarget = (
  lane: LaneRecord,
  rawTarget: EditorRuntimeCarrier,
  allowOpenDraft: boolean
):
  | Readonly<{ ok: true; target: Editor }>
  | Readonly<{
      ok: false;
      reason:
        | 'active-update'
        | 'editor-destroyed'
        | 'invalid-target'
        | 'read-only'
        | 'write-policy';
    }> => {
  if (!hasEditorRuntime(rawTarget)) {
    return { ok: false, reason: 'invalid-target' };
  }
  const target = rawTarget;

  if (getEditorRuntimeOwner(target) !== lane.owner) {
    return { ok: false, reason: 'invalid-target' };
  }
  if (getEditorLifetime(lane.owner) === 'destroyed') {
    return { ok: false, reason: 'editor-destroyed' };
  }
  if (lane.originProposeOnly && !isProposeOnlyEditor(target)) {
    return { ok: false, reason: 'write-policy' };
  }
  if (
    lane.originLensSession &&
    getViewLensSession(target) !== lane.originLensSession
  ) {
    return { ok: false, reason: 'write-policy' };
  }
  if (
    lane.originRoot !== MAIN_ROOT_KEY &&
    getEditorRuntimeRoot(target) !== lane.originRoot
  ) {
    return { ok: false, reason: 'write-policy' };
  }
  if (!allowOpenDraft && hasOpenDraft(lane.owner)) {
    return { ok: false, reason: 'active-update' };
  }
  if (isDocumentView(target) || target.read.view.isReadOnly()) {
    return { ok: false, reason: 'read-only' };
  }
  if (isAuthoredPreview(target)) {
    return { ok: false, reason: 'write-policy' };
  }

  return { ok: true, target };
};

const hasStagedTerminalForLane = (
  snapshot: TransactionSnapshot,
  lane: LaneRecord
): boolean => {
  const actions = snapshot.stagedSpeculativeActions as
    | StagedSpeculativeAction[]
    | undefined;

  if (!actions) return false;

  return actions.some(
    (action) =>
      action.lane === lane &&
      (action.kind === 'abort' ||
        (action.kind === 'promote' && action.scope === 'all'))
  );
};

const hasActiveStagedOpenForId = (
  snapshot: TransactionSnapshot,
  id: string
): boolean => {
  const actions = snapshot.stagedSpeculativeActions as
    | StagedSpeculativeAction[]
    | undefined;

  if (!actions) return false;

  let activeLane: LaneRecord | null = null;

  for (const action of actions) {
    if (action.kind === 'open' && action.lane.id === id) {
      activeLane = action.lane;
    } else if (
      activeLane &&
      action.lane === activeLane &&
      (action.kind === 'abort' ||
        (action.kind === 'promote' && action.scope === 'all'))
    ) {
      activeLane = null;
    }
  }

  return activeLane !== null;
};

const computeDraftLaneState = (
  snapshot: TransactionSnapshot,
  lane: LaneRecord
) => {
  let { stablePrefix } = lane;
  let { hypothesisTail } = lane;
  let { meta } = lane;
  let { revision } = lane;
  let status: SpeculativeLaneStatus = lane.status;
  let overridePointTracker: Anchor<Point> | null = null;
  let overrideBlockTracker: Anchor<Path> | null = null;

  const actions = snapshot.stagedSpeculativeActions as
    | StagedSpeculativeAction[]
    | undefined;

  if (actions) {
    for (const action of actions) {
      if (action.lane !== lane) continue;
      if (action.kind === 'revise' && status === 'active') {
        if (action.input.stablePrefix !== undefined) {
          stablePrefix = freezeValue(action.input.stablePrefix);
        } else if (action.input.appendStable !== undefined) {
          stablePrefix = combineValues(
            stablePrefix,
            freezeValue(action.input.appendStable),
            lane.isTextLane
          );
        }
        if (action.input.hypothesisTail !== undefined) {
          hypothesisTail = freezeValue(action.input.hypothesisTail);
        }
        if ('meta' in action.input) {
          ({ meta } = action.input);
        }
        revision += 1;
      } else if (action.kind === 'promote' && status === 'active') {
        if (action.scope === 'all') {
          status = 'promoted';
        } else {
          stablePrefix = emptyValueFor(lane.isTextLane);
          revision += 1;
          if (action.landingRef.pointTracker) {
            overridePointTracker = action.landingRef.pointTracker;
          }
          if (action.landingRef.blockTracker) {
            overrideBlockTracker = action.landingRef.blockTracker;
          }
        }
      } else if (action.kind === 'abort') {
        status = 'aborted';
      }
    }
  }

  return {
    hypothesisTail,
    meta,
    overrideBlockTracker,
    overridePointTracker,
    revision,
    stablePrefix,
    status,
  };
};

const getActiveDraftMutationVersion = (owner: Editor): number =>
  peekOwnerStore(owner)?.draft.specContexts.at(-1)?.mutationVersion ?? -1;

/**
 * Open an anchored ephemeral speculative streaming lane on an editor or view.
 *
 * Revisions never emit `DocumentChange`, never pollute undo history or CRDT
 * oplogs, coalesce paint via the configured scheduler (default `'raf'`), defer
 * paint during IME composition, and promote atomically via `lane.promote()`.
 */
export function openSpeculativeLane<
  TValue extends SpeculativeValue = string,
  TMeta = undefined,
>(
  editor: EditorRuntimeCarrier,
  options: OpenSpeculativeLaneOptions<TValue, TMeta>
): SpeculativeLane<WidenSpeculativeValue<TValue>, TMeta> {
  if (!hasEditorRuntime(editor)) {
    throw new Error('openSpeculativeLane requires a valid editor or view.');
  }
  const view = editor;

  if (isDocumentView(view)) {
    throw new Error(
      'Cannot open a speculative lane on a read-only document view.'
    );
  }
  const owner = getEditorRuntimeOwner(view);

  ensureCoreEditorHydrated(owner);

  if (getEditorLifetime(owner) === 'destroyed') {
    throw new Error('Cannot open a speculative lane on a destroyed editor.');
  }
  if (
    options.ttlMs !== undefined &&
    (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0)
  ) {
    throw new RangeError(
      'SpeculativeLane ttlMs must be a positive finite number.'
    );
  }
  const laneBudget =
    options.budget === undefined
      ? undefined
      : validateMutationBudget(options.budget);

  let stagedBinding: UpdateViewBinding | null = null;

  if (options.tx) {
    stagedBinding = validateActiveBinding(options.tx, owner);
    if (!stagedBinding) {
      throw new Error(
        'openSpeculativeLane({ tx }) requires an active transaction on the same editor.'
      );
    }
  } else if (isEditorDryRun(owner)) {
    throw new Error(
      'Cannot open a live speculative lane inside editor.can without { tx }.'
    );
  }

  const originRoot = getEditorRuntimeRoot(view);
  const requestedRoot = resolveAnchorInputRoot(view, options.anchor);

  if (originRoot !== MAIN_ROOT_KEY && requestedRoot !== originRoot) {
    throw new Error(
      'Cannot open a speculative lane on a different root from a root-scoped editor view.'
    );
  }

  const registry = ensureRegistry(owner);
  registry.nextIdCounter += 1;
  const instanceId = registry.nextIdCounter;
  const id = options.id ?? `speculative-${instanceId}`;
  const existing = registry.lanes.get(id);

  if (existing) {
    if (
      existing.status === 'active' &&
      (!stagedBinding ||
        !hasStagedTerminalForLane(stagedBinding.snapshot, existing))
    ) {
      throw new Error(`A speculative lane with id "${id}" is already active.`);
    }
    if (existing.status === 'stale' && !stagedBinding) {
      clearLaneTimers(existing);
      releaseStoredAnchor(existing.anchor);
      existing.anchor = null;
      registry.lanes.delete(id);
    }
  }
  if (stagedBinding && hasActiveStagedOpenForId(stagedBinding.snapshot, id)) {
    throw new Error(`A speculative lane with id "${id}" is already active.`);
  }

  const isTextLane =
    options.stablePrefix !== undefined
      ? typeof options.stablePrefix === 'string'
      : options.hypothesisTail !== undefined
        ? typeof options.hypothesisTail === 'string'
        : true;
  const stablePrefix =
    options.stablePrefix !== undefined
      ? freezeValue(options.stablePrefix)
      : emptyValueFor(isTextLane);
  const hypothesisTail =
    options.hypothesisTail !== undefined
      ? freezeValue(options.hypothesisTail)
      : emptyValueFor(isTextLane);

  const defaultConflict: SpeculativeConflictPolicy =
    options.anchor.kind === 'range' || options.anchor.kind === 'blocks'
      ? 'stale'
      : 'remap';
  const now = Date.now();
  const deferDuringComposition = options.deferDuringComposition ?? true;

  const captured = captureStoredAnchor(view, owner, options.anchor);
  const resolvedRoot = captured.root;
  const lane: LaneRecord = {
    anchor: captured.stored,
    budget: laneBudget,
    cancelScheduledFlush: null,
    createdAt: now,
    deferDuringComposition,
    hypothesisTail,
    id,
    instanceId,
    isTextLane,
    laneListeners: new Set(),
    meta: 'meta' in options ? options.meta : undefined,
    onConflict: options.onConflict ?? defaultConflict,
    openToken: stagedBinding?.token ?? null,
    originLensSession: getViewLensSession(view),
    originProposeOnly: isProposeOnlyEditor(view),
    originRoot,
    originView: view,
    owner,
    paintDirty: false,
    paintHypothesisTail: hypothesisTail,
    paintMeta: 'meta' in options ? options.meta : undefined,
    paintRevision: 0,
    paintStablePrefix: stablePrefix,
    paintStaleReason: null,
    paintStatus: 'active',
    pendingAllPromoteToken: null,
    pendingOpen: Boolean(stagedBinding),
    revision: 0,
    root: resolvedRoot,
    scheduler: options.scheduler ?? 'raf',
    stablePrefix,
    staleReason: null,
    status: 'active',
    terminalSnapshot: null,
    ttlMs: options.ttlMs,
    ttlTimer: null,
    unflushedCount: 0,
    updatedAt: now,
  };

  if (stagedBinding) {
    (stagedBinding.snapshot.stagedSpeculativeActions ??= []).push({
      kind: 'open',
      lane,
      requireCommit: false,
    } satisfies StagedSpeculativeAction);
  } else {
    if (deferDuringComposition && isOwnerComposing(owner)) {
      lane.paintHypothesisTail = emptyValueFor(isTextLane);
      lane.paintStablePrefix = emptyValueFor(isTextLane);
      lane.paintDirty = true;
      lane.unflushedCount =
        isNonEmptyValue(stablePrefix) || isNonEmptyValue(hypothesisTail)
          ? 1
          : 0;
    }

    registry.lanes.set(id, lane);
    if (deferDuringComposition) {
      ensureCompositionSubscription(registry);
    }
    resetTtlTimer(registry, lane);
    if (!lane.paintDirty) {
      notifyPaint(registry);
    }
    notifyLogical(registry);
  }

  const promoteImpl = (
    promoteOptions?:
      | Omit<SpeculativePromoteBaseOptions<any, any>, '__brand'>
      | SpeculativePromoteApplyOptions<any, any, any>
  ): SpeculativePromoteResult<any> => {
    if (lane.status === 'aborted' || isAbandonedPendingOpen(lane)) {
      return Object.freeze({ status: 'aborted' });
    }
    if (lane.status === 'stale') {
      return Object.freeze({
        reason: lane.staleReason ?? 'anchor-deleted',
        status: 'stale',
      });
    }
    if (lane.status === 'promoted') {
      return Object.freeze({ status: 'empty' });
    }

    const scope: SpeculativePromoteScope = promoteOptions?.scope ?? 'all';
    const applyFn =
      promoteOptions && 'apply' in promoteOptions
        ? promoteOptions.apply
        : undefined;
    const nextAnchorFn =
      promoteOptions && 'nextAnchor' in promoteOptions
        ? promoteOptions.nextAnchor
        : undefined;

    const selectionPolicy = promoteOptions?.selection ?? 'preserve';
    const historyPolicy = promoteOptions?.history ?? 'isolate';
    const effectiveBudget = tightestMutationBudget(
      lane.budget,
      promoteOptions?.budget
    );

    // Transaction-staged promotion (`{ tx }`).
    if (promoteOptions?.tx) {
      const binding = validateActiveBinding(promoteOptions.tx, owner);

      if (!binding) {
        return Object.freeze({
          reason: 'invalid-target',
          status: 'blocked',
        });
      }
      const draftState = computeDraftLaneState(binding.snapshot, lane);

      if (draftState.status === 'aborted') {
        return Object.freeze({ status: 'aborted' });
      }
      if (draftState.status === 'promoted') {
        return Object.freeze({ status: 'empty' });
      }

      const payload =
        scope === 'stable'
          ? draftState.stablePrefix
          : combineValues(
              draftState.stablePrefix,
              draftState.hypothesisTail,
              lane.isTextLane
            );

      if (!isNonEmptyValue(payload) && !applyFn) {
        return Object.freeze({ status: 'empty' });
      }
      if (
        scope === 'stable' &&
        !applyFn &&
        (lane.anchor?.kind === 'range' || lane.anchor?.kind === 'blocks')
      ) {
        return Object.freeze({
          reason: 'unsupported-scope',
          status: 'blocked',
        });
      }

      const targetCheck = validatePromoteTarget(lane, binding.editor, true);

      if (!targetCheck.ok) {
        return Object.freeze({
          reason: targetCheck.reason,
          status: 'blocked',
        });
      }
      if (!resolveStoredAnchorExists(lane)) {
        return Object.freeze({
          reason: 'anchor-deleted',
          status: 'blocked',
        });
      }

      let resolvedAnchor = resolveAnchorInView(lane, targetCheck.target);

      if (
        resolvedAnchor &&
        resolvedAnchor.kind === 'point' &&
        draftState.overridePointTracker
      ) {
        const overriddenPoint = draftState.overridePointTracker.resolve(
          targetCheck.target
        );
        if (overriddenPoint) {
          resolvedAnchor = Object.freeze({
            ...resolvedAnchor,
            at: overriddenPoint,
            nodeKey: viewKeyAt(
              targetCheck.target,
              overriddenPoint.path,
              lane.root
            ),
          });
        }
      } else if (
        resolvedAnchor &&
        resolvedAnchor.kind === 'block' &&
        draftState.overrideBlockTracker
      ) {
        const overriddenPath = draftState.overrideBlockTracker.resolve(
          targetCheck.target
        );
        if (overriddenPath) {
          resolvedAnchor = Object.freeze({
            ...resolvedAnchor,
            at: overriddenPath,
            nodeKey: viewKeyAt(targetCheck.target, overriddenPath, lane.root),
          });
        }
      }

      if (!resolvedAnchor) {
        return Object.freeze({
          reason: 'anchor-hidden',
          status: 'blocked',
        });
      }
      if (!applyFn && !validateDefaultPayload(resolvedAnchor, payload)) {
        return Object.freeze({
          reason: 'unsupported-payload',
          status: 'blocked',
        });
      }

      const beforeSteps = binding.snapshot.builder.draftSteps.length;
      const beforeChange = binding.snapshot.activeChange.change;
      const beforeEffects = binding.snapshot.effects.length;
      const beforeDirtyKeys = binding.snapshot.dirtyStateKeys.size;
      const beforeSessionChanged = binding.snapshot.sessionRecordsChanged;
      const beforeMutationVersion = getActiveDraftMutationVersion(owner);

      const landingRef: PromoteLandingRef = {};
      const context: SpeculativePromoteContext<any, any> = Object.freeze({
        anchor: resolvedAnchor,
        hypothesisTail: draftState.hypothesisTail,
        laneId: lane.id,
        meta: draftState.meta,
        payload,
        revision: draftState.revision,
        scope,
        stablePrefix: draftState.stablePrefix,
      });

      let resultValue: unknown;

      if (effectiveBudget !== undefined) {
        const beforeDoc = getEditorDocumentValue(binding.editor);
        let afterDoc = beforeDoc;
        const spec = buildTransactionSpec(
          binding.editor,
          (specTx) => {
            if (applyFn) {
              resultValue = applyFn(specTx as SpeculativeTransaction, context);
              if (scope === 'stable' && nextAnchorFn) {
                landingRef.customAnchor = nextAnchorFn(
                  specTx as SpeculativeTransaction,
                  context,
                  resultValue
                );
              }
            } else {
              applyDefaultWrite(
                specTx as SpeculativeTransaction,
                targetCheck.target,
                resolvedAnchor,
                payload,
                selectionPolicy,
                landingRef,
                false
              );
            }
            afterDoc = getEditorDocumentValue(binding.editor);
          },
          undefined,
          { allowTxOnly: true }
        );

        if (!hasTransactionSpecMutation(spec)) {
          return Object.freeze({ status: 'empty' });
        }

        const budgetCheck = evaluateMutationBudget(
          spec.changes,
          effectiveBudget,
          {
            after: afterDoc,
            before: beforeDoc,
            schema: getEditorSchema(owner),
          }
        );

        if (!budgetCheck.ok) {
          return Object.freeze({
            budget: Object.freeze({
              exceeded: budgetCheck.exceeded,
              limit: budgetCheck.limit,
              usage: budgetCheck.usage,
            }),
            reason: 'mutation-budget',
            status: 'blocked',
          });
        }

        applyTransactionSpec(binding.editor, spec);
        if (scope === 'stable' && !applyFn) {
          if (landingRef.point) {
            landingRef.pointTracker = createAnchor(
              targetCheck.target,
              landingRef.point,
              {
                association: 'forward',
                deletion: 'nearest',
                root: lane.root,
              }
            );
          } else if (landingRef.blockPath) {
            landingRef.blockTracker = createAnchor(
              targetCheck.target,
              landingRef.blockPath,
              {
                deletion: 'nearest',
                root: lane.root,
              }
            );
          }
        }
      } else {
        if (applyFn) {
          resultValue = applyFn(promoteOptions.tx, context);
          if (scope === 'stable' && nextAnchorFn) {
            landingRef.customAnchor = nextAnchorFn(
              promoteOptions.tx,
              context,
              resultValue
            );
          }
        } else {
          applyDefaultWrite(
            promoteOptions.tx,
            targetCheck.target,
            resolvedAnchor,
            payload,
            selectionPolicy,
            landingRef,
            scope === 'stable'
          );
        }

        const didMutate =
          binding.snapshot.builder.draftSteps.length !== beforeSteps ||
          binding.snapshot.activeChange.change !== beforeChange ||
          binding.snapshot.effects.length !== beforeEffects ||
          binding.snapshot.dirtyStateKeys.size !== beforeDirtyKeys ||
          binding.snapshot.sessionRecordsChanged !== beforeSessionChanged ||
          getActiveDraftMutationVersion(owner) !== beforeMutationVersion;

        if (!didMutate) {
          landingRef.pointTracker?.release();
          landingRef.blockTracker?.release();
          return Object.freeze({ status: 'empty' });
        }
      }

      if (!isProposeOnlyEditor(targetCheck.target)) {
        const tag = historyPolicyToTag(historyPolicy);
        if (tag) promoteOptions.tx.tags.add(tag);
        appendPromotionAnnotation(promoteOptions.tx, {
          laneId: lane.id,
          revision: draftState.revision,
          scope,
        });
      }

      if (scope === 'all') {
        lane.pendingAllPromoteToken = binding.token;
      }

      (binding.snapshot.stagedSpeculativeActions ??= []).push({
        expectedRevision: draftState.revision,
        kind: 'promote',
        landingRef,
        lane,
        promotedHypothesisTail: draftState.hypothesisTail,
        promotedStablePrefix: draftState.stablePrefix,
        requireCommit: true,
        scope,
        targetView: targetCheck.target,
      } satisfies StagedSpeculativeAction);

      return Object.freeze({
        status: 'staged',
        value: resultValue,
      });
    }

    const payload =
      scope === 'stable'
        ? lane.stablePrefix
        : combineValues(
            lane.stablePrefix,
            lane.hypothesisTail,
            lane.isTextLane
          );

    if (!isNonEmptyValue(payload) && !applyFn) {
      return Object.freeze({ status: 'empty' });
    }

    if (
      scope === 'stable' &&
      !applyFn &&
      (lane.anchor?.kind === 'range' || lane.anchor?.kind === 'blocks')
    ) {
      return Object.freeze({
        reason: 'unsupported-scope',
        status: 'blocked',
      });
    }

    // Standalone atomic promotion via `target.update.result(...)`.
    const rawTarget = promoteOptions?.target ?? lane.originView;
    const targetCheck = validatePromoteTarget(lane, rawTarget, false);

    if (!targetCheck.ok) {
      return Object.freeze({
        reason: targetCheck.reason,
        status: 'blocked',
      });
    }
    if (!resolveStoredAnchorExists(lane)) {
      return Object.freeze({
        reason: 'anchor-deleted',
        status: 'blocked',
      });
    }
    const resolvedAnchor = resolveAnchorInView(lane, targetCheck.target);

    if (!resolvedAnchor) {
      return Object.freeze({
        reason: 'anchor-hidden',
        status: 'blocked',
      });
    }
    if (!applyFn && !validateDefaultPayload(resolvedAnchor, payload)) {
      return Object.freeze({
        reason: 'unsupported-payload',
        status: 'blocked',
      });
    }

    const receipt: PromoteReceipt = { committedVersion: null };
    let resultValue: unknown;

    let budgetCheckConsumed = false;
    const unregisterBudgetCheck =
      effectiveBudget === undefined
        ? null
        : registerEditorAdmissionCheck(owner, ({ after, before, change }) => {
            if (budgetCheckConsumed) return;
            budgetCheckConsumed = true;
            const check = evaluateMutationBudget(change, effectiveBudget, {
              after,
              before,
              schema: getEditorSchema(owner),
            });

            if (!check.ok) {
              const violation: MutationBudgetViolation = Object.freeze({
                exceeded: check.exceeded,
                limit: check.limit,
                usage: check.usage,
              });
              const refusalPayload = Object.freeze({
                code: 'mutation-budget',
                ...violation,
              });

              SPECULATIVE_BUDGET_REFUSALS.set(refusalPayload, violation);
              throw new EditorRefusalError(
                refusalPayload,
                `Speculative promotion exceeded mutation budget (${check.exceeded} > ${check.limit}).`
              );
            }
          });

    let updateResult: ReturnType<typeof targetCheck.target.update.result>;

    try {
      updateResult = targetCheck.target.update.result((tx) => {
        const binding = validateActiveBinding(tx, owner);

        if (!binding) return;

        const beforeSteps = binding.snapshot.builder.draftSteps.length;
        const beforeChange = binding.snapshot.activeChange.change;
        const beforeEffects = binding.snapshot.effects.length;
        const beforeDirtyKeys = binding.snapshot.dirtyStateKeys.size;
        const beforeSessionChanged = binding.snapshot.sessionRecordsChanged;
        const beforeMutationVersion = getActiveDraftMutationVersion(owner);

        const landingRef: PromoteLandingRef = {};
        const context: SpeculativePromoteContext<any, any> = Object.freeze({
          anchor: resolvedAnchor,
          hypothesisTail: lane.hypothesisTail,
          laneId: lane.id,
          meta: lane.meta,
          payload,
          revision: lane.revision,
          scope,
          stablePrefix: lane.stablePrefix,
        });

        if (applyFn) {
          resultValue = applyFn(tx, context);
          if (scope === 'stable' && nextAnchorFn) {
            landingRef.customAnchor = nextAnchorFn(tx, context, resultValue);
          }
        } else {
          applyDefaultWrite(
            tx,
            targetCheck.target,
            resolvedAnchor,
            payload,
            selectionPolicy,
            landingRef,
            scope === 'stable'
          );
        }

        const didMutate =
          binding.snapshot.builder.draftSteps.length !== beforeSteps ||
          binding.snapshot.activeChange.change !== beforeChange ||
          binding.snapshot.effects.length !== beforeEffects ||
          binding.snapshot.dirtyStateKeys.size !== beforeDirtyKeys ||
          binding.snapshot.sessionRecordsChanged !== beforeSessionChanged ||
          getActiveDraftMutationVersion(owner) !== beforeMutationVersion;

        if (!didMutate) {
          landingRef.pointTracker?.release();
          landingRef.blockTracker?.release();
          return;
        }

        if (!isProposeOnlyEditor(targetCheck.target)) {
          const tag = historyPolicyToTag(historyPolicy);
          if (tag) tx.tags.add(tag);
          appendPromotionAnnotation(tx, {
            laneId: lane.id,
            revision: lane.revision,
            scope,
          });
        }

        if (scope === 'all') {
          lane.pendingAllPromoteToken = binding.token;
        }

        (binding.snapshot.stagedSpeculativeActions ??= []).push({
          expectedRevision: lane.revision,
          kind: 'promote',
          landingRef,
          lane,
          promotedHypothesisTail: lane.hypothesisTail,
          promotedStablePrefix: lane.stablePrefix,
          receipt,
          requireCommit: true,
          scope,
          targetView: targetCheck.target,
        } satisfies StagedSpeculativeAction);
      });
    } finally {
      unregisterBudgetCheck?.();
    }

    if (updateResult.status === 'refused') {
      const budgetViolation =
        typeof updateResult.refusal === 'object' &&
        updateResult.refusal !== null
          ? SPECULATIVE_BUDGET_REFUSALS.get(updateResult.refusal)
          : undefined;

      if (budgetViolation) {
        return Object.freeze({
          budget: budgetViolation,
          reason: 'mutation-budget',
          status: 'blocked',
        });
      }

      return Object.freeze({
        refusal: updateResult.refusal,
        status: 'refused',
      });
    }
    if (updateResult.status === 'unchanged') {
      return Object.freeze({ status: 'empty' });
    }

    return Object.freeze({
      commitVersion:
        receipt.committedVersion ?? getSnapshotVersion(targetCheck.target),
      status: 'promoted',
      value: resultValue,
    });
  };

  const handle: SpeculativeLane<
    WidenSpeculativeValue<TValue>,
    TMeta
  > = Object.freeze({
    abort(abortOptions?: SpeculativeTransactionOption) {
      if (abortOptions?.tx) {
        const binding = validateActiveBinding(abortOptions.tx, owner);

        if (!binding) {
          throw new Error(
            'SpeculativeLane.abort({ tx }) requires an active transaction on the same editor.'
          );
        }
        if (
          lane.status === 'aborted' ||
          lane.status === 'promoted' ||
          isAbandonedPendingOpen(lane)
        ) {
          return false;
        }
        (binding.snapshot.stagedSpeculativeActions ??= []).push({
          kind: 'abort',
          lane,
          requireCommit: false,
        } satisfies StagedSpeculativeAction);

        return true;
      }

      if (isEditorDryRun(owner)) {
        throw new Error(
          'Cannot abort a live speculative lane inside editor.can without { tx }.'
        );
      }

      if (
        lane.status === 'aborted' ||
        lane.status === 'promoted' ||
        isAbandonedPendingOpen(lane)
      ) {
        return false;
      }
      finalizeLaneTerminal(registry, lane, 'aborted', true);
      notifyPaint(registry);
      notifyLogical(registry, [lane]);

      return true;
    },
    flush() {
      if (isEditorDryRun(owner)) {
        throw new Error(
          'Cannot flush a live speculative lane inside editor.can.'
        );
      }
      flushLanePaint(registry, lane);
    },
    id,
    promote: promoteImpl as SpeculativeLane<
      WidenSpeculativeValue<TValue>,
      TMeta
    >['promote'],
    revise(
      input: SpeculativeReviseInput<WidenSpeculativeValue<TValue>, TMeta>,
      reviseOptions?: SpeculativeTransactionOption
    ) {
      if (
        input.stablePrefix !== undefined &&
        input.appendStable !== undefined
      ) {
        throw new Error(
          'SpeculativeLane.revise() cannot set both stablePrefix and appendStable in one call.'
        );
      }

      if (reviseOptions?.tx) {
        const binding = validateActiveBinding(reviseOptions.tx, owner);

        if (!binding) {
          throw new Error(
            'SpeculativeLane.revise(input, { tx }) requires an active transaction on the same editor.'
          );
        }
        if (
          lane.status !== 'active' ||
          isAbandonedPendingOpen(lane) ||
          hasStagedTerminalForLane(binding.snapshot, lane)
        ) {
          return buildSnapshot(
            lane,
            lane.originView,
            false
          ) as SpeculativeLaneSnapshot<WidenSpeculativeValue<TValue>, TMeta>;
        }
        (binding.snapshot.stagedSpeculativeActions ??= []).push({
          input,
          kind: 'revise',
          lane,
          requireCommit: false,
        } satisfies StagedSpeculativeAction);

        const nextDraft = computeDraftLaneState(binding.snapshot, lane);

        return Object.freeze({
          ...buildSnapshot(lane, lane.originView, false),
          hypothesisTail: nextDraft.hypothesisTail,
          meta: nextDraft.meta,
          revision: nextDraft.revision,
          stablePrefix: nextDraft.stablePrefix,
        }) as SpeculativeLaneSnapshot<WidenSpeculativeValue<TValue>, TMeta>;
      }

      if (isEditorDryRun(owner)) {
        throw new Error(
          'Cannot revise a live speculative lane inside editor.can without { tx }.'
        );
      }

      if (
        lane.status !== 'active' ||
        isAbandonedPendingOpen(lane) ||
        lane.pendingAllPromoteToken?.active === true
      ) {
        return buildSnapshot(
          lane,
          lane.originView,
          false
        ) as SpeculativeLaneSnapshot<WidenSpeculativeValue<TValue>, TMeta>;
      }

      applyReviseInput(lane, input);
      lane.unflushedCount += 1;
      resetTtlTimer(registry, lane);
      scheduleLanePaint(registry, lane);
      notifyLogical(registry, [lane]);

      return buildSnapshot(
        lane,
        lane.originView,
        false
      ) as SpeculativeLaneSnapshot<WidenSpeculativeValue<TValue>, TMeta>;
    },
    snapshot(readerView?: EditorRuntimeCarrier) {
      const targetView =
        readerView && hasEditorRuntime(readerView)
          ? readerView
          : lane.originView;

      return buildSnapshot(lane, targetView, false) as SpeculativeLaneSnapshot<
        WidenSpeculativeValue<TValue>,
        TMeta
      >;
    },
    subscribe(
      listener: (
        snapshot: SpeculativeLaneSnapshot<WidenSpeculativeValue<TValue>, TMeta>
      ) => void
    ) {
      const wrapped = listener as (snap: SpeculativeLaneSnapshot) => void;
      lane.laneListeners.add(wrapped);

      return () => {
        lane.laneListeners.delete(wrapped);
      };
    },
  });

  return handle;
}

const isLaneVisibleInView = (
  lane: LaneRecord,
  view: Editor,
  snap: SpeculativeLaneSnapshot
): boolean => {
  if (snap.status === 'active' && snap.anchor === null) return false;
  if (
    snap.status === 'stale' &&
    getViewLensSession(view) !== undefined &&
    lane.originView !== view &&
    snap.anchor === null
  ) {
    return false;
  }

  return true;
};

/** Read one speculative lane projected for `editor` (returns `null` if absent, hidden, or frozen view). */
export function getSpeculativeLane(
  editor: EditorRuntimeCarrier,
  id: string
): SpeculativeLaneSnapshot | null {
  if (!hasEditorRuntime(editor)) return null;
  const view = editor;

  if (isDocumentView(view)) return null;

  const owner = getEditorRuntimeOwner(view);

  ensureCoreEditorHydrated(owner);
  const registry = peekRegistry(owner);

  if (!registry) return null;

  const lane = registry.lanes.get(id);

  if (!lane) return null;

  const snap = buildSnapshot(lane, view, false);

  if (!isLaneVisibleInView(lane, view, snap)) return null;

  return snap;
}

/**
 * Read all visible speculative lanes projected for `editor`.
 * Returns a referentially stable frozen array suitable for `useSyncExternalStore`.
 */
export function getSpeculativeLanes(
  editor: EditorRuntimeCarrier
): readonly SpeculativeLaneSnapshot[] {
  if (!hasEditorRuntime(editor)) return EMPTY_LANES;
  const view = editor;

  if (isDocumentView(view)) return EMPTY_LANES;

  const owner = getEditorRuntimeOwner(view);

  ensureCoreEditorHydrated(owner);
  const registry = peekRegistry(owner);

  if (!registry || registry.lanes.size === 0) return EMPTY_LANES;

  const editorVersion = getSnapshotVersion(owner);
  const cached = registry.viewCache.get(view);

  if (
    cached &&
    cached.editorVersion === editorVersion &&
    cached.registryVersion === registry.registryVersion
  ) {
    return cached.list;
  }

  const list: SpeculativeLaneSnapshot[] = [];

  for (const lane of registry.lanes.values()) {
    const snap = buildSnapshot(lane, view, false);

    if (!isLaneVisibleInView(lane, view, snap)) continue;
    list.push(snap);
  }

  const frozen = list.length === 0 ? EMPTY_LANES : Object.freeze(list);

  registry.viewCache.set(view, {
    editorVersion,
    list: frozen,
    registryVersion: registry.registryVersion,
  });

  return frozen;
}

/** Subscribe to synchronous speculative lane changes visible on `editor`. */
export function subscribeSpeculativeLanes(
  editor: EditorRuntimeCarrier,
  listener: (lanes: readonly SpeculativeLaneSnapshot[]) => void
): () => void {
  if (!hasEditorRuntime(editor)) return () => {};
  const view = editor;

  if (isDocumentView(view)) return () => {};

  const owner = getEditorRuntimeOwner(view);

  ensureCoreEditorHydrated(owner);
  const registry = ensureRegistry(owner);
  const onChange = () => {
    listener(getSpeculativeLanes(view));
  };

  registry.logicalListeners.add(onChange);

  return () => {
    registry.logicalListeners.delete(onChange);
    maybeTeardownRegistryHooks(registry);
  };
}

const getPaintIndexForView = (
  registry: SpeculativeRegistry,
  view: Editor
): PaintSnapshotCacheEntry => {
  const editorVersion = getSnapshotVersion(registry.owner);
  const cached = registry.paintCache.get(view);

  if (
    cached &&
    cached.editorVersion === editorVersion &&
    cached.paintVersion === registry.paintVersion
  ) {
    return cached;
  }

  const viewRoot = getEditorRuntimeRoot(view);
  const byOwnerKey = new Map<NodeKey, SpeculativeLaneSnapshot[]>();
  const ownerKeyByLaneId = new Map<string, NodeKey>();

  for (const lane of registry.lanes.values()) {
    if (lane.paintStatus !== 'active') continue;
    if (lane.root !== viewRoot) continue;

    const snap = buildSnapshot(lane, view, true);
    const ownerKey = ownerNodeKeyOfAnchor(snap.anchor);

    if (!ownerKey) continue;
    ownerKeyByLaneId.set(lane.id, ownerKey);
    const bucket = byOwnerKey.get(ownerKey);

    if (bucket) {
      bucket.push(snap);
    } else {
      byOwnerKey.set(ownerKey, [snap]);
    }
  }

  const entry: PaintSnapshotCacheEntry = {
    byOwnerKey,
    editorVersion,
    ownerKeyByLaneId,
    paintVersion: registry.paintVersion,
  };

  registry.paintCache.set(view, entry);

  return entry;
};

const isEligibleInlineReplace = (
  view: Editor,
  range: Range,
  root: NamedRootKey | undefined
): boolean => {
  const [start, end] = RangeApi.edges(range);

  if (PointApi.equals(start, end)) return false;

  const startParent = PathApi.parent(start.path);
  const endParent = PathApi.parent(end.path);

  if (!PathApi.equals(startParent, endParent)) return false;

  const startIndex = start.path.at(-1);
  const endIndex = end.path.at(-1);
  if (startIndex === undefined || endIndex === undefined) return false;
  const parentNode = getNodeAtPath(
    readSnapshotForRoot(view, root ?? MAIN_ROOT_KEY).children,
    startParent
  );

  if (!parentNode || !ElementApi.isElement(parentNode)) return false;

  let nonEmptyChars = 0;

  for (let i = startIndex; i <= endIndex; i += 1) {
    const child = parentNode.children[i];
    if (!child || !TextApi.isText(child)) return false;
    const segFrom = i === startIndex ? start.offset : 0;
    const segTo = i === endIndex ? end.offset : child.text.length;
    if (segTo > segFrom) {
      nonEmptyChars += segTo - segFrom;
    }
  }

  return nonEmptyChars > 0;
};

const isEligibleBlockReplace = (
  view: Editor,
  from: Path,
  to: Path,
  root: NamedRootKey | undefined
): boolean => {
  if (
    from.length === 0 ||
    to.length === 0 ||
    !PathApi.equals(PathApi.parent(from), PathApi.parent(to)) ||
    PathApi.compare(from, to) > 0
  ) {
    return false;
  }
  const parent = PathApi.parent(from);

  if (parent.length === 0) {
    const snap = readSnapshotForRoot(view, root ?? MAIN_ROOT_KEY);
    const count = snap.children.length;
    const fromFirst = from[0];
    const toFirst = to[0];
    if (fromFirst === undefined || toFirst === undefined) return false;
    const foldedCount = toFirst - fromFirst + 1;

    if (foldedCount >= count) return false;
  }

  return true;
};

/**
 * Create a headless-safe `#5` `DecorationSource` painting active speculative
 * lanes on their single deterministic owner `NodeKey`, with `value` memoization,
 * rAF-coalesced paint snapshots, IME deferral, and zero-flicker promotion settlement.
 */
export function createSpeculativeDecorationSource<
  TWidget = never,
  TValue extends SpeculativeValue = SpeculativeValue,
  TMeta = unknown,
>(
  options: SpeculativeDecorationSourceOptions<TWidget, TValue, TMeta>
): DecorationSource<EditorRuntimeCarrier, TWidget> {
  const presentation = options.presentation ?? 'widget';
  const renderEmpty = options.renderEmpty ?? false;

  const matchesLane = (
    lane: SpeculativeLaneSnapshot
  ): lane is SpeculativeLaneSnapshot<TValue, TMeta> => {
    if (
      !renderEmpty &&
      !isNonEmptyValue(lane.stablePrefix) &&
      !isNonEmptyValue(lane.hypothesisTail)
    ) {
      return false;
    }

    return options.filter ? options.filter(lane) : true;
  };

  return Object.freeze({
    id: options.id,
    observe({ editor, refresh }) {
      if (!hasEditorRuntime(editor)) return () => {};
      const view = editor;

      if (isDocumentView(view)) return () => {};

      const owner = getEditorRuntimeOwner(view);

      ensureCoreEditorHydrated(owner);
      const registry = ensureRegistry(owner);
      let prevByLaneId = new Map<
        string,
        Readonly<{ key: NodeKey; snap: SpeculativeLaneSnapshot }>
      >();

      const captureVisibleLanes = () => {
        const index = getPaintIndexForView(registry, view);
        const next = new Map<
          string,
          Readonly<{ key: NodeKey; snap: SpeculativeLaneSnapshot }>
        >();

        for (const [ownerKey, lanes] of index.byOwnerKey) {
          for (const lane of lanes) {
            if (matchesLane(lane)) {
              next.set(lane.id, { key: ownerKey, snap: lane });
            }
          }
        }

        return next;
      };

      prevByLaneId = captureVisibleLanes();

      const onPaint = () => {
        const nextByLaneId = captureVisibleLanes();
        const dirty = new Set<NodeKey>();

        for (const [laneId, prev] of prevByLaneId) {
          const next = nextByLaneId.get(laneId);
          if (!next) {
            dirty.add(prev.key);
          } else if (
            next.key !== prev.key ||
            SNAPSHOT_INSTANCE_IDS.get(next.snap) !==
              SNAPSHOT_INSTANCE_IDS.get(prev.snap) ||
            next.snap.revision !== prev.snap.revision ||
            next.snap.status !== prev.snap.status ||
            !jsonEqual(next.snap.anchor, prev.snap.anchor)
          ) {
            dirty.add(prev.key);
            dirty.add(next.key);
          }
        }
        for (const [laneId, next] of nextByLaneId) {
          if (!prevByLaneId.has(laneId)) {
            dirty.add(next.key);
          }
        }

        prevByLaneId = nextByLaneId;
        if (dirty.size > 0) {
          refresh({ nodeKeys: [...dirty] });
        }
      };

      registry.paintListeners.add(onPaint);

      return () => {
        registry.paintListeners.delete(onPaint);
        maybeTeardownRegistryHooks(registry);
      };
    },
    read({ editor, entry: [node, path] }) {
      if (!hasEditorRuntime(editor)) return [];
      const view = editor;

      if (isDocumentView(view)) return [];

      const owner = getEditorRuntimeOwner(view);

      ensureCoreEditorHydrated(owner);
      const registry = peekRegistry(owner);

      if (!registry || registry.lanes.size === 0) return [];

      const viewRoot = getEditorRuntimeRoot(view);
      const entryKey = viewKeyAt(view, path, viewRoot);

      if (!entryKey) return [];

      const index = getPaintIndexForView(registry, view);
      const bucket = index.byOwnerKey.get(entryKey);

      if (!bucket || bucket.length === 0) return [];

      const decorations: Array<Decoration<TWidget>> = [];

      for (const lane of bucket) {
        if (!matchesLane(lane)) continue;
        const { anchor } = lane;

        if (!anchor) continue;

        const key = `${options.id}:${lane.id}`;
        const attributes = options.attributes?.(lane);
        const render = () => options.render(lane);
        const blockTag: DecorationBlockTag | undefined =
          typeof options.as === 'function' ? options.as(lane) : options.as;

        switch (anchor.kind) {
          case 'point': {
            if (!TextApi.isText(node)) break;
            const offset = Math.max(
              0,
              Math.min(node.text.length, anchor.at.offset)
            );
            const dec: InlineWidgetDecoration<TWidget> = {
              at: {
                offset,
                path,
                ...(anchor.root !== undefined ? { root: anchor.root } : {}),
              },
              ...(attributes ? { attributes } : {}),
              key,
              kind: 'widget',
              render,
              side: anchor.side,
              value: lane,
            };
            decorations.push(dec);
            break;
          }
          case 'range': {
            if (!TextApi.isText(node)) break;
            const dec:
              | InlineReplaceDecoration<TWidget>
              | InlineWidgetDecoration<TWidget> =
              presentation === 'replace' &&
              isEligibleInlineReplace(view, anchor.at, anchor.root)
                ? {
                    ...(attributes ? { attributes } : {}),
                    key,
                    kind: 'replace',
                    range: anchor.at,
                    render,
                    value: lane,
                  }
                : {
                    at: RangeApi.end(anchor.at),
                    ...(attributes ? { attributes } : {}),
                    key,
                    kind: 'widget',
                    render,
                    side: 1,
                    value: lane,
                  };
            decorations.push(dec);
            break;
          }
          case 'block': {
            if (NodeApi.isText(node)) break;
            const dec: BlockWidgetDecoration<TWidget> = {
              ...(blockTag ? { as: blockTag } : {}),
              at: anchor.at,
              ...(attributes ? { attributes } : {}),
              block: true,
              key,
              kind: 'widget',
              render,
              ...(anchor.root !== undefined ? { root: anchor.root } : {}),
              side: anchor.side,
              value: lane,
            };
            decorations.push(dec);
            break;
          }
          case 'blocks': {
            if (NodeApi.isText(node)) break;
            const dec:
              | BlockReplaceDecoration<TWidget>
              | BlockWidgetDecoration<TWidget> =
              presentation === 'replace' &&
              isEligibleBlockReplace(view, anchor.from, anchor.to, anchor.root)
                ? {
                    ...(blockTag ? { as: blockTag } : {}),
                    ...(attributes ? { attributes } : {}),
                    block: true,
                    from: anchor.from,
                    key,
                    kind: 'replace',
                    render,
                    ...(anchor.root !== undefined ? { root: anchor.root } : {}),
                    to: anchor.to,
                    value: lane,
                  }
                : {
                    ...(blockTag ? { as: blockTag } : {}),
                    at: anchor.to,
                    ...(attributes ? { attributes } : {}),
                    block: true,
                    key,
                    kind: 'widget',
                    render,
                    ...(anchor.root !== undefined ? { root: anchor.root } : {}),
                    side: 1,
                    value: lane,
                  };
            decorations.push(dec);
            break;
          }
        }
      }

      return decorations;
    },
  });
}
