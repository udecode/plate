import {
  type DocumentChange,
  getV4Steps,
} from '../../core/change/document-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../../core/change/tokens';
import {
  mapV4StreamPoints,
  type MapV4PointOptions,
} from '../../core/change/v4/map-point';
import type { V4Step } from '../../core/change/v4/types';
import type { Path } from '../../interfaces/path';
import type { Point } from '../../interfaces/point';
import type { Range } from '../../interfaces/range';
import {
  MAIN_ROOT_KEY,
  readDocumentRootChildren,
} from '../../internal/root-location';
import {
  canonicalPresenceMeta,
  sameLeaseReservation,
  samePresencePointer,
  samePresenceViewport,
  sameWireRecordSelection,
  type SyncLeaseReservation,
  type SyncPresenceMeta,
  type SyncPresencePeerState,
  type SyncPresencePointer,
  type SyncPresenceServerFrame,
  type SyncPresenceViewport,
  type SyncWirePoint,
  type SyncWireRecordSelection,
  type SyncWireSelection,
} from '../wire/presence';

const MAX_ENTRY_RING = 64;

/** Remote collaborator text-selection presence projected onto the local editor's live document. */
export type SyncRemoteCursor = Readonly<{
  actor: string;
  /** Optional ephemeral metadata advertised by the peer (`<= 256 B`). */
  meta?: SyncPresenceMeta;
  peer: string;
  selection: Range | null;
}>;

/** Remote collaborator's active document-record selection projected from ephemeral sync presence. */
export type SyncRemoteRecordSelection = Readonly<{
  actor: string;
  /** Optional ephemeral metadata advertised by the peer (`<= 256 B`). */
  meta?: SyncPresenceMeta;
  peer: string;
  recordSelection: SyncWireRecordSelection;
}>;

/** Remote collaborator's active spatial pointer projected from ephemeral sync presence. */
export type SyncRemotePointer = Readonly<{
  actor: string;
  /** Optional ephemeral metadata advertised by the peer (`<= 256 B`). */
  meta?: SyncPresenceMeta;
  peer: string;
  pointer: SyncPresencePointer;
}>;

/** Remote collaborator's active collaborative viewport projected from ephemeral sync presence. */
export type SyncRemoteViewport = Readonly<{
  actor: string;
  /** Optional ephemeral metadata advertised by the peer (`<= 256 B`). */
  meta?: SyncPresenceMeta;
  peer: string;
  viewport: SyncPresenceViewport;
}>;

/** Server-verified soft block/range reservation advertised by an active `SyncActorLease`. */
export type SyncRemoteReservation = Readonly<{
  actor: string;
  /** Optional ephemeral metadata advertised by the peer (`<= 256 B`). */
  meta?: SyncPresenceMeta;
  peer: string;
  reservation: SyncLeaseReservation;
}>;

const rootChildrenOf = (
  value: JsonEditorValue,
  root: string
): readonly JsonNode[] | null => readDocumentRootChildren(value, root) ?? null;

const isTextBearingElement = (node: JsonElementNode): boolean =>
  node.children.length > 0 &&
  node.children.some((child) => !isElementNode(child));

const textStreamLengthOf = (node: JsonElementNode): number => {
  let len = 0;

  for (const child of node.children) {
    len += isElementNode(child) ? 1 : child.text.length;
  }

  return len;
};

/**
 * Encodes a Plite `Point` (in `root`) as a v4 element-ID + text-stream offset
 * so remote peers can project it across concurrent edits.
 */
const encodePointToWire = (
  value: JsonEditorValue,
  point: Point,
  root: string = MAIN_ROOT_KEY
): SyncWirePoint | null => {
  const children = rootChildrenOf(value, root);

  if (!children) return null;

  let list: readonly JsonNode[] = children;
  let lastElement: JsonElementNode | null = null;
  let lastElementDepth = -1;

  for (let depth = 0; depth < point.path.length; depth += 1) {
    const index = point.path[depth];
    const node = index === undefined ? undefined : list[index];

    if (!node) return null;
    if (isElementNode(node)) {
      lastElement = node;
      lastElementDepth = depth;
      list = node.children;
    } else if (depth === point.path.length - 1) {
      if (!lastElement || typeof lastElement.id !== 'string') return null;

      let streamOffset = 0;

      for (let i = 0; i < index; i += 1) {
        const sibling = lastElement.children[i];

        if (!sibling) break;
        streamOffset += isElementNode(sibling) ? 1 : sibling.text.length;
      }

      const clampedLeafOffset = Math.max(
        0,
        Math.min(point.offset, node.text.length)
      );

      return {
        id: lastElement.id,
        offset: streamOffset + clampedLeafOffset,
        ...(root === MAIN_ROOT_KEY ? {} : { root }),
      };
    } else {
      return null;
    }
  }

  // Fallback when point path ended on an element directly.
  if (
    lastElement &&
    lastElementDepth >= 0 &&
    typeof lastElement.id === 'string'
  ) {
    return {
      id: lastElement.id,
      offset: Math.max(
        0,
        Math.min(point.offset, textStreamLengthOf(lastElement))
      ),
      ...(root === MAIN_ROOT_KEY ? {} : { root }),
    };
  }

  return null;
};

export const encodeSelectionToWire = (
  value: JsonEditorValue,
  selection: Range | null,
  root: string = MAIN_ROOT_KEY
): SyncWireSelection | null => {
  if (!selection) return null;

  const anchorRoot = selection.anchor.root ?? root;
  const focusRoot = selection.focus.root ?? root;
  const anchor = encodePointToWire(value, selection.anchor, anchorRoot);
  const focus = encodePointToWire(value, selection.focus, focusRoot);

  if (!anchor || !focus) return null;

  return { anchor, focus };
};

const nodeAtElementPath = (
  value: JsonEditorValue,
  root: string,
  path: Path
): JsonElementNode | null => {
  const children = rootChildrenOf(value, root);

  if (!children || path.length === 0) return null;

  let list: readonly JsonNode[] = children;
  let current: JsonNode | undefined;

  for (const index of path) {
    current = list[index];
    if (!current || !isElementNode(current)) return null;
    list = current.children;
  }

  return current && isElementNode(current) ? current : null;
};

const findElementById = (
  value: JsonEditorValue,
  id: string,
  preferredRoot?: string,
  hint?: Readonly<{ path: Path; root: string }> | null
): Readonly<{ node: JsonElementNode; path: Path; root: string }> | null => {
  if (hint && hint.path.length > 0) {
    const hinted = nodeAtElementPath(value, hint.root, hint.path);

    if (hinted && hinted.id === id) {
      return { node: hinted, path: hint.path, root: hint.root };
    }
  }

  const searchList = (
    nodes: readonly JsonNode[],
    root: string,
    prefix: Path
  ): Readonly<{ node: JsonElementNode; path: Path; root: string }> | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];

      if (!child || !isElementNode(child)) continue;

      const path = [...prefix, i];

      if (child.id === id) return { node: child, path, root };

      const nested = searchList(child.children, root, path);

      if (nested) return nested;
    }

    return null;
  };

  if (preferredRoot) {
    const preferred = rootChildrenOf(value, preferredRoot);

    if (preferred) {
      const hit = searchList(preferred, preferredRoot, []);

      if (hit) return hit;
    }
  }

  if (preferredRoot !== MAIN_ROOT_KEY) {
    const mainHit = searchList(value.children, MAIN_ROOT_KEY, []);

    if (mainHit) return mainHit;
  }

  if (value.roots) {
    for (const [rootName, nodes] of Object.entries(value.roots)) {
      if (rootName === preferredRoot) continue;
      const hit = searchList(nodes, rootName, []);

      if (hit) return hit;
    }
  }

  return null;
};

/**
 * Decodes a v4 wire point back to a live Plite `Point` on `value`. Returns
 * `null` if the target element no longer exists in `value`.
 */
const decodeWirePointToPoint = (
  value: JsonEditorValue,
  wire: SyncWirePoint,
  hint?: Readonly<{ path: Path; root: string }> | null
): Point | null => {
  const located = findElementById(value, wire.id, wire.root, hint);

  if (!located) return null;

  const { node, path, root } = located;

  if (!isTextBearingElement(node)) {
    // Descend to first text leaf if the element wraps block children.
    let current: JsonNode = node;
    const leafPath = [...path];

    while (isElementNode(current) && current.children.length > 0) {
      const firstChild: JsonNode | undefined = current.children[0];

      if (!firstChild) break;
      leafPath.push(0);
      current = firstChild;
    }
    if (isElementNode(current)) return null;

    return {
      offset: Math.max(0, Math.min(wire.offset, current.text.length)),
      path: leafPath,
      ...(root === MAIN_ROOT_KEY ? {} : { root }),
    };
  }

  const total = textStreamLengthOf(node);
  const clamped = Math.max(0, Math.min(wire.offset, total));
  let cursor = 0;
  let lastTextIndex = -1;
  let lastTextLen = 0;

  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];

    if (!child) continue;

    if (isElementNode(child)) {
      if (clamped === cursor && lastTextIndex !== -1) {
        return {
          offset: lastTextLen,
          path: [...path, lastTextIndex],
          ...(root === MAIN_ROOT_KEY ? {} : { root }),
        };
      }
      cursor += 1;
      continue;
    }

    const len = child.text.length;

    lastTextIndex = i;
    lastTextLen = len;
    if (clamped <= cursor + len) {
      return {
        offset: clamped - cursor,
        path: [...path, i],
        ...(root === MAIN_ROOT_KEY ? {} : { root }),
      };
    }
    cursor += len;
  }

  if (lastTextIndex !== -1) {
    return {
      offset: lastTextLen,
      path: [...path, lastTextIndex],
      ...(root === MAIN_ROOT_KEY ? {} : { root }),
    };
  }

  return null;
};

const PRESENCE_POINT_OPTIONS: MapV4PointOptions = {
  insertAssociation: 1,
  splitAssociation: -1,
};

const mapWireSelectionThroughSteps = (
  selection: SyncWireSelection,
  steps: readonly V4Step[],
  beforeDoc?: JsonEditorValue
): SyncWireSelection | null => {
  if (steps.length === 0) return selection;

  const { points } = mapV4StreamPoints(
    steps,
    [selection.anchor, selection.focus],
    [PRESENCE_POINT_OPTIONS, PRESENCE_POINT_OPTIONS],
    beforeDoc
  );
  const anchor = points[0];
  const focus = points[1];

  if (!anchor || !focus) return null;

  return { anchor, focus };
};

export const mapWireSelectionThroughChange = (
  selection: SyncWireSelection,
  change: DocumentChange,
  beforeDoc?: JsonEditorValue
): SyncWireSelection | null => {
  const steps = getV4Steps(change);

  if (!steps || steps.length === 0) return selection;

  return mapWireSelectionThroughSteps(selection, steps, beforeDoc);
};

type RingEntry = Readonly<{
  before: JsonEditorValue;
  change: DocumentChange;
  version: number;
}>;

const EMPTY_IDS: readonly string[] = Object.freeze([]);
const EMPTY_CURSORS: readonly SyncRemoteCursor[] = Object.freeze([]);
const EMPTY_POINTERS: readonly SyncRemotePointer[] = Object.freeze([]);

const samePoint = (left: Point, right: Point): boolean =>
  left.offset === right.offset &&
  left.root === right.root &&
  left.path.length === right.path.length &&
  left.path.every((segment, index) => segment === right.path[index]);

const sameRange = (left: Range | null, right: Range | null): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    samePoint(left.anchor, right.anchor) &&
    samePoint(left.focus, right.focus));

const sameCursor = (
  left: SyncRemoteCursor | undefined,
  right: SyncRemoteCursor
): boolean =>
  left !== undefined &&
  left.peer === right.peer &&
  left.actor === right.actor &&
  sameRange(left.selection, right.selection) &&
  canonicalPresenceMeta(left.meta) === canonicalPresenceMeta(right.meta);

const sameRemotePointer = (
  left: SyncRemotePointer | undefined,
  right: SyncRemotePointer | undefined
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.peer === right.peer &&
    left.actor === right.actor &&
    samePresencePointer(left.pointer, right.pointer) &&
    canonicalPresenceMeta(left.meta) === canonicalPresenceMeta(right.meta));

const sameRemoteViewport = (
  left: SyncRemoteViewport | undefined,
  right: SyncRemoteViewport | undefined
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.peer === right.peer &&
    left.actor === right.actor &&
    samePresenceViewport(left.viewport, right.viewport) &&
    canonicalPresenceMeta(left.meta) === canonicalPresenceMeta(right.meta));

const sameRemoteReservation = (
  left: SyncRemoteReservation | undefined,
  right: SyncRemoteReservation | undefined
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.peer === right.peer &&
    left.actor === right.actor &&
    sameLeaseReservation(left.reservation, right.reservation) &&
    canonicalPresenceMeta(left.meta) === canonicalPresenceMeta(right.meta));

const EMPTY_VIEWPORTS: readonly SyncRemoteViewport[] = Object.freeze([]);
const EMPTY_RESERVATIONS: readonly SyncRemoteReservation[] = Object.freeze([]);
const EMPTY_RECORD_SELECTIONS: readonly SyncRemoteRecordSelection[] =
  Object.freeze([]);

const viewportOfRaw = (
  raw: SyncPresencePeerState
): SyncRemoteViewport | undefined =>
  raw.viewport === undefined
    ? undefined
    : Object.freeze({
        actor: raw.actor,
        ...(raw.meta === undefined ? {} : { meta: raw.meta }),
        peer: raw.peer,
        viewport: raw.viewport,
      });

const reservationOfRaw = (
  raw: SyncPresencePeerState
): SyncRemoteReservation | undefined =>
  raw.reservation === undefined
    ? undefined
    : Object.freeze({
        actor: raw.actor,
        ...(raw.meta === undefined ? {} : { meta: raw.meta }),
        peer: raw.peer,
        reservation: raw.reservation,
      });

const recordSelectionOfRaw = (
  raw: SyncPresencePeerState
): SyncRemoteRecordSelection | undefined =>
  raw.recordSelection === undefined
    ? undefined
    : Object.freeze({
        actor: raw.actor,
        ...(raw.meta === undefined ? {} : { meta: raw.meta }),
        peer: raw.peer,
        recordSelection: raw.recordSelection,
      });

const sameRemoteRecordSelection = (
  left: SyncRemoteRecordSelection | undefined,
  right: SyncRemoteRecordSelection | undefined
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.actor === right.actor &&
    left.peer === right.peer &&
    sameWireRecordSelection(left.recordSelection, right.recordSelection) &&
    canonicalPresenceMeta(left.meta) === canonicalPresenceMeta(right.meta));

type TrackedRawPeer = SyncPresencePeerState &
  Readonly<{
    sourceSelection: SyncWireSelection | null;
    sourceVersion: number;
  }>;

const sameWirePoint = (left: SyncWirePoint, right: SyncWirePoint): boolean =>
  left.id === right.id &&
  left.offset === right.offset &&
  left.root === right.root;

const sameWireSelection = (
  left: SyncWireSelection | null,
  right: SyncWireSelection | null
): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    sameWirePoint(left.anchor, right.anchor) &&
    sameWirePoint(left.focus, right.focus));

const pointerOfRaw = (
  raw: SyncPresencePeerState
): SyncRemotePointer | undefined =>
  raw.pointer === undefined
    ? undefined
    : Object.freeze({
        actor: raw.actor,
        ...(raw.meta === undefined ? {} : { meta: raw.meta }),
        peer: raw.peer,
        pointer: raw.pointer,
      });

/**
 * Tracks ephemeral remote collaborator presence, projecting each remote
 * selection forward through confirmed entries (via a bounded ring buffer +
 * future-version re-projection) and local unsent edits onto the live editor
 * document, while keeping spatial pointer subscriptions isolated and O(1) per
 * peer move.
 */
export const createPresenceTracker = () => {
  const rawPeers = new Map<string, TrackedRawPeer>();
  const projected = new Map<string, SyncRemoteCursor>();
  const projectedPointers = new Map<string, SyncRemotePointer>();
  const projectedViewports = new Map<string, SyncRemoteViewport>();
  const projectedReservations = new Map<string, SyncRemoteReservation>();
  const projectedRecordSelections = new Map<
    string,
    SyncRemoteRecordSelection
  >();
  const ring: RingEntry[] = [];
  let confirmedVersion: number | null = null;
  let cachedIds: readonly string[] = EMPTY_IDS;
  let cachedCursors: readonly SyncRemoteCursor[] = EMPTY_CURSORS;
  let cachedPointerIds: readonly string[] | null = EMPTY_IDS;
  let cachedPointers: readonly SyncRemotePointer[] | null = EMPTY_POINTERS;
  const surfacePeers = new Map<string, Set<string>>();
  const surfacePointerIdsCache = new Map<string, readonly string[]>();
  const surfacePointersCache = new Map<string, readonly SyncRemotePointer[]>();

  let cachedViewportIds: readonly string[] | null = EMPTY_IDS;
  let cachedViewports: readonly SyncRemoteViewport[] | null = EMPTY_VIEWPORTS;
  const viewportSurfacePeers = new Map<string, Set<string>>();
  const viewportSurfaceIdsCache = new Map<string, readonly string[]>();
  const viewportSurfaceValuesCache = new Map<
    string,
    readonly SyncRemoteViewport[]
  >();

  const spotlightPeers = new Set<string>();
  const spotlightSurfacePeers = new Map<string, Set<string>>();
  let cachedSpotlightIds: readonly string[] | null = EMPTY_IDS;
  const spotlightSurfaceIdsCache = new Map<string, readonly string[]>();

  const followTargetByPeer = new Map<string, string>();
  const followersByTarget = new Map<string, Set<string>>();
  const followerIdsCache = new Map<string, readonly string[]>();

  let cachedReservationIds: readonly string[] | null = EMPTY_IDS;
  let cachedReservations: readonly SyncRemoteReservation[] | null =
    EMPTY_RESERVATIONS;
  let cachedRecordSelectionIds: readonly string[] | null = EMPTY_IDS;
  let cachedRecordSelections: readonly SyncRemoteRecordSelection[] | null =
    EMPTY_RECORD_SELECTIONS;

  const anyListeners = new Set<() => void>();
  const idListeners = new Set<() => void>();
  const peerListeners = new Map<string, Set<() => void>>();
  const selectionListeners = new Map<string, Set<() => void>>();

  const anyPointerListeners = new Set<() => void>();
  const surfaceAnyPointerListeners = new Map<string, Set<() => void>>();
  const pointerIdListeners = new Set<() => void>();
  const surfacePointerIdListeners = new Map<string, Set<() => void>>();
  const peerPointerListeners = new Map<string, Set<() => void>>();
  const peerSurfacePointerListeners = new Map<
    string,
    Map<string, Set<() => void>>
  >();

  const anyViewportListeners = new Set<() => void>();
  const surfaceAnyViewportListeners = new Map<string, Set<() => void>>();
  const viewportIdListeners = new Set<() => void>();
  const surfaceViewportIdListeners = new Map<string, Set<() => void>>();
  const peerViewportListeners = new Map<string, Set<() => void>>();
  const peerSurfaceViewportListeners = new Map<
    string,
    Map<string, Set<() => void>>
  >();

  const spotlightIdListeners = new Set<() => void>();
  const surfaceSpotlightIdListeners = new Map<string, Set<() => void>>();
  const followerIdListeners = new Map<string, Set<() => void>>();

  const anyReservationListeners = new Set<() => void>();
  const reservationIdListeners = new Set<() => void>();
  const peerReservationListeners = new Map<string, Set<() => void>>();

  const anyRecordSelectionListeners = new Set<() => void>();
  const recordSelectionIdListeners = new Set<() => void>();
  const peerRecordSelectionListeners = new Map<string, Set<() => void>>();

  const fireSet = (set: ReadonlySet<() => void> | undefined) => {
    if (!set || set.size === 0) return;
    for (const listener of [...set]) listener();
  };

  const notifyCursors = (
    changedPeers: ReadonlySet<string>,
    selectionChangedPeers: ReadonlySet<string>,
    idsChanged: boolean
  ) => {
    if (idsChanged) {
      const nextIds = [...projected.keys()].sort((a, b) => a.localeCompare(b));

      cachedIds = nextIds.length === 0 ? EMPTY_IDS : Object.freeze(nextIds);
    }
    if (idsChanged || changedPeers.size > 0) {
      const nextCursors = cachedIds
        .map((peer) => projected.get(peer))
        .filter((cursor): cursor is SyncRemoteCursor => cursor !== undefined);

      cachedCursors =
        nextCursors.length === 0 ? EMPTY_CURSORS : Object.freeze(nextCursors);
    }

    if (idsChanged) fireSet(idListeners);
    for (const peer of changedPeers) fireSet(peerListeners.get(peer));
    for (const peer of selectionChangedPeers) {
      fireSet(selectionListeners.get(peer));
    }
    if (idsChanged || changedPeers.size > 0) fireSet(anyListeners);
  };

  const addSurfacePeer = (surface: string, peerId: string) => {
    let set = surfacePeers.get(surface);

    if (!set) {
      set = new Set();
      surfacePeers.set(surface, set);
    }
    set.add(peerId);
  };

  const removeSurfacePeer = (surface: string, peerId: string) => {
    const set = surfacePeers.get(surface);

    if (!set) return;
    set.delete(peerId);
    if (set.size === 0) {
      surfacePeers.delete(surface);
      surfacePointerIdsCache.delete(surface);
      surfacePointersCache.delete(surface);
    }
  };

  const getAllPointerIds = (): readonly string[] => {
    if (cachedPointerIds !== null) return cachedPointerIds;
    if (projectedPointers.size === 0) {
      cachedPointerIds = EMPTY_IDS;

      return cachedPointerIds;
    }

    const nextIds = [...projectedPointers.keys()].sort((a, b) =>
      a.localeCompare(b)
    );

    cachedPointerIds = Object.freeze(nextIds);

    return cachedPointerIds;
  };

  const getSurfacePointerIds = (surface: string): readonly string[] => {
    const cached = surfacePointerIdsCache.get(surface);

    if (cached !== undefined) return cached;

    const peers = surfacePeers.get(surface);

    if (!peers || peers.size === 0) return EMPTY_IDS;

    const ids = Object.freeze([...peers].sort((a, b) => a.localeCompare(b)));

    surfacePointerIdsCache.set(surface, ids);

    return ids;
  };

  const getAllPointers = (): readonly SyncRemotePointer[] => {
    if (cachedPointers !== null) return cachedPointers;

    const ids = getAllPointerIds();

    if (ids.length === 0) {
      cachedPointers = EMPTY_POINTERS;

      return cachedPointers;
    }

    const items: SyncRemotePointer[] = [];

    for (const peer of ids) {
      const entry = projectedPointers.get(peer);

      if (entry) items.push(entry);
    }
    cachedPointers = items.length === 0 ? EMPTY_POINTERS : Object.freeze(items);

    return cachedPointers;
  };

  const getSurfacePointers = (
    surface: string
  ): readonly SyncRemotePointer[] => {
    const cached = surfacePointersCache.get(surface);

    if (cached !== undefined) return cached;

    const ids = getSurfacePointerIds(surface);

    if (ids.length === 0) return EMPTY_POINTERS;

    const items: SyncRemotePointer[] = [];

    for (const peer of ids) {
      const entry = projectedPointers.get(peer);

      if (entry && entry.pointer.surface === surface) {
        items.push(entry);
      }
    }
    if (items.length === 0) return EMPTY_POINTERS;

    const frozen = Object.freeze(items);

    surfacePointersCache.set(surface, frozen);

    return frozen;
  };

  const notifyPointers = (
    changedPeers: ReadonlyMap<
      string,
      Readonly<{
        nextSurface: string | undefined;
        prevSurface: string | undefined;
      }>
    >,
    allIdsChanged: boolean,
    changedIdSurfaces: ReadonlySet<string>,
    changedValueSurfaces: ReadonlySet<string>
  ) => {
    if (allIdsChanged) {
      cachedPointerIds = projectedPointers.size === 0 ? EMPTY_IDS : null;
    }
    if (allIdsChanged || changedPeers.size > 0) {
      cachedPointers = projectedPointers.size === 0 ? EMPTY_POINTERS : null;
    }
    for (const surface of changedIdSurfaces) {
      surfacePointerIdsCache.delete(surface);
      surfacePointersCache.delete(surface);
    }
    for (const surface of changedValueSurfaces) {
      surfacePointersCache.delete(surface);
    }

    if (allIdsChanged) fireSet(pointerIdListeners);
    for (const surface of changedIdSurfaces) {
      fireSet(surfacePointerIdListeners.get(surface));
    }
    for (const [peer, { nextSurface, prevSurface }] of changedPeers) {
      fireSet(peerPointerListeners.get(peer));
      const bySurface = peerSurfacePointerListeners.get(peer);

      if (bySurface) {
        if (prevSurface !== undefined) fireSet(bySurface.get(prevSurface));
        if (nextSurface !== undefined && nextSurface !== prevSurface) {
          fireSet(bySurface.get(nextSurface));
        }
      }
    }
    if (allIdsChanged || changedPeers.size > 0) {
      fireSet(anyPointerListeners);
    }
    for (const surface of changedValueSurfaces) {
      fireSet(surfaceAnyPointerListeners.get(surface));
    }
  };

  const syncAllPointers = () => {
    const changedPeers = new Map<
      string,
      Readonly<{
        nextSurface: string | undefined;
        prevSurface: string | undefined;
      }>
    >();
    let allIdsChanged = false;
    const changedIdSurfaces = new Set<string>();
    const changedValueSurfaces = new Set<string>();

    for (const [peerId, prev] of [...projectedPointers]) {
      const raw = rawPeers.get(peerId);

      if (!raw || raw.pointer === undefined) {
        projectedPointers.delete(peerId);
        allIdsChanged = true;
        const prevSurface = prev.pointer.surface;

        if (prevSurface !== undefined) removeSurfacePeer(prevSurface, peerId);
        changedPeers.set(peerId, { nextSurface: undefined, prevSurface });
        if (prevSurface !== undefined) {
          changedIdSurfaces.add(prevSurface);
          changedValueSurfaces.add(prevSurface);
        }
      }
    }

    for (const [peerId, raw] of rawPeers) {
      const next = pointerOfRaw(raw);

      if (!next) continue;
      const prev = projectedPointers.get(peerId);

      if (!prev) {
        projectedPointers.set(peerId, next);
        allIdsChanged = true;
        const nextSurface = next.pointer.surface;

        if (nextSurface !== undefined) addSurfacePeer(nextSurface, peerId);
        changedPeers.set(peerId, { nextSurface, prevSurface: undefined });
        if (nextSurface !== undefined) {
          changedIdSurfaces.add(nextSurface);
          changedValueSurfaces.add(nextSurface);
        }
        continue;
      }
      if (!sameRemotePointer(prev, next)) {
        const prevSurface = prev.pointer.surface;
        const nextSurface = next.pointer.surface;

        projectedPointers.set(peerId, next);
        changedPeers.set(peerId, { nextSurface, prevSurface });
        if (prevSurface !== nextSurface) {
          if (prevSurface !== undefined) {
            removeSurfacePeer(prevSurface, peerId);
            changedIdSurfaces.add(prevSurface);
          }
          if (nextSurface !== undefined) {
            addSurfacePeer(nextSurface, peerId);
            changedIdSurfaces.add(nextSurface);
          }
        }
        if (prevSurface !== undefined) changedValueSurfaces.add(prevSurface);
        if (nextSurface !== undefined) changedValueSurfaces.add(nextSurface);
      }
    }

    if (allIdsChanged || changedPeers.size > 0) {
      notifyPointers(
        changedPeers,
        allIdsChanged,
        changedIdSurfaces,
        changedValueSurfaces
      );
    }
  };

  const syncSinglePeerPointer = (
    peerId: string,
    raw: SyncPresencePeerState | undefined
  ) => {
    const prev = projectedPointers.get(peerId);
    const next = raw ? pointerOfRaw(raw) : undefined;

    if (sameRemotePointer(prev, next)) return;

    const prevSurface = prev?.pointer.surface;
    const nextSurface = next?.pointer.surface;
    const allIdsChanged = (prev === undefined) !== (next === undefined);
    const changedIdSurfaces = new Set<string>();
    const changedValueSurfaces = new Set<string>();

    if (next === undefined) {
      projectedPointers.delete(peerId);
      if (prevSurface !== undefined) removeSurfacePeer(prevSurface, peerId);
    } else {
      projectedPointers.set(peerId, next);
      if (prevSurface !== nextSurface) {
        if (prevSurface !== undefined) removeSurfacePeer(prevSurface, peerId);
        if (nextSurface !== undefined) addSurfacePeer(nextSurface, peerId);
      }
    }

    if (allIdsChanged || prevSurface !== nextSurface) {
      if (prevSurface !== undefined) changedIdSurfaces.add(prevSurface);
      if (nextSurface !== undefined) changedIdSurfaces.add(nextSurface);
    }
    if (prevSurface !== undefined) changedValueSurfaces.add(prevSurface);
    if (nextSurface !== undefined) changedValueSurfaces.add(nextSurface);

    const changedPeers = new Map<
      string,
      Readonly<{
        nextSurface: string | undefined;
        prevSurface: string | undefined;
      }>
    >([[peerId, { nextSurface, prevSurface }]]);

    notifyPointers(
      changedPeers,
      allIdsChanged,
      changedIdSurfaces,
      changedValueSurfaces
    );
  };

  const addViewportSurfacePeer = (surface: string, peerId: string) => {
    let set = viewportSurfacePeers.get(surface);

    if (!set) {
      set = new Set();
      viewportSurfacePeers.set(surface, set);
    }
    set.add(peerId);
  };

  const removeViewportSurfacePeer = (surface: string, peerId: string) => {
    const set = viewportSurfacePeers.get(surface);

    if (!set) return;
    set.delete(peerId);
    if (set.size === 0) {
      viewportSurfacePeers.delete(surface);
      viewportSurfaceIdsCache.delete(surface);
      viewportSurfaceValuesCache.delete(surface);
    }
  };

  const addSpotlightSurfacePeer = (surface: string, peerId: string) => {
    let set = spotlightSurfacePeers.get(surface);

    if (!set) {
      set = new Set();
      spotlightSurfacePeers.set(surface, set);
    }
    set.add(peerId);
  };

  const removeSpotlightSurfacePeer = (surface: string, peerId: string) => {
    const set = spotlightSurfacePeers.get(surface);

    if (!set) return;
    set.delete(peerId);
    if (set.size === 0) {
      spotlightSurfacePeers.delete(surface);
      spotlightSurfaceIdsCache.delete(surface);
    }
  };

  const getAllViewportIds = (): readonly string[] => {
    if (cachedViewportIds !== null) return cachedViewportIds;
    if (projectedViewports.size === 0) {
      cachedViewportIds = EMPTY_IDS;

      return cachedViewportIds;
    }

    cachedViewportIds = Object.freeze(
      [...projectedViewports.keys()].sort((a, b) => a.localeCompare(b))
    );

    return cachedViewportIds;
  };

  const getSurfaceViewportIds = (surface: string): readonly string[] => {
    const cached = viewportSurfaceIdsCache.get(surface);

    if (cached !== undefined) return cached;

    const peers = viewportSurfacePeers.get(surface);

    if (!peers || peers.size === 0) return EMPTY_IDS;

    const ids = Object.freeze([...peers].sort((a, b) => a.localeCompare(b)));

    viewportSurfaceIdsCache.set(surface, ids);

    return ids;
  };

  const getAllViewports = (): readonly SyncRemoteViewport[] => {
    if (cachedViewports !== null) return cachedViewports;

    const ids = getAllViewportIds();

    if (ids.length === 0) {
      cachedViewports = EMPTY_VIEWPORTS;

      return cachedViewports;
    }

    const items: SyncRemoteViewport[] = [];

    for (const peer of ids) {
      const entry = projectedViewports.get(peer);

      if (entry) items.push(entry);
    }
    cachedViewports =
      items.length === 0 ? EMPTY_VIEWPORTS : Object.freeze(items);

    return cachedViewports;
  };

  const getSurfaceViewports = (
    surface: string
  ): readonly SyncRemoteViewport[] => {
    const cached = viewportSurfaceValuesCache.get(surface);

    if (cached !== undefined) return cached;

    const ids = getSurfaceViewportIds(surface);

    if (ids.length === 0) return EMPTY_VIEWPORTS;

    const items: SyncRemoteViewport[] = [];

    for (const peer of ids) {
      const entry = projectedViewports.get(peer);

      if (entry && entry.viewport.surface === surface) {
        items.push(entry);
      }
    }
    if (items.length === 0) return EMPTY_VIEWPORTS;

    const frozen = Object.freeze(items);

    viewportSurfaceValuesCache.set(surface, frozen);

    return frozen;
  };

  const getAllSpotlightIds = (): readonly string[] => {
    if (cachedSpotlightIds !== null) return cachedSpotlightIds;
    if (spotlightPeers.size === 0) {
      cachedSpotlightIds = EMPTY_IDS;

      return cachedSpotlightIds;
    }

    cachedSpotlightIds = Object.freeze(
      [...spotlightPeers].sort((a, b) => a.localeCompare(b))
    );

    return cachedSpotlightIds;
  };

  const getSurfaceSpotlightIds = (surface: string): readonly string[] => {
    const cached = spotlightSurfaceIdsCache.get(surface);

    if (cached !== undefined) return cached;

    const peers = spotlightSurfacePeers.get(surface);

    if (!peers || peers.size === 0) return EMPTY_IDS;

    const ids = Object.freeze([...peers].sort((a, b) => a.localeCompare(b)));

    spotlightSurfaceIdsCache.set(surface, ids);

    return ids;
  };

  const getFollowerIds = (targetPeer: string): readonly string[] => {
    const cached = followerIdsCache.get(targetPeer);

    if (cached !== undefined) return cached;

    const peers = followersByTarget.get(targetPeer);

    if (!peers || peers.size === 0) return EMPTY_IDS;

    const ids = Object.freeze([...peers].sort((a, b) => a.localeCompare(b)));

    followerIdsCache.set(targetPeer, ids);

    return ids;
  };

  const getAllRecordSelectionIds = (): readonly string[] => {
    if (cachedRecordSelectionIds !== null) return cachedRecordSelectionIds;
    if (projectedRecordSelections.size === 0) {
      cachedRecordSelectionIds = EMPTY_IDS;

      return cachedRecordSelectionIds;
    }

    cachedRecordSelectionIds = Object.freeze(
      [...projectedRecordSelections.keys()].sort((a, b) => a.localeCompare(b))
    );

    return cachedRecordSelectionIds;
  };

  const getAllRecordSelections = (): readonly SyncRemoteRecordSelection[] => {
    if (cachedRecordSelections !== null) return cachedRecordSelections;

    const ids = getAllRecordSelectionIds();

    if (ids.length === 0) {
      cachedRecordSelections = EMPTY_RECORD_SELECTIONS;

      return cachedRecordSelections;
    }

    const items: SyncRemoteRecordSelection[] = [];

    for (const peer of ids) {
      const entry = projectedRecordSelections.get(peer);

      if (entry) items.push(entry);
    }
    cachedRecordSelections =
      items.length === 0 ? EMPTY_RECORD_SELECTIONS : Object.freeze(items);

    return cachedRecordSelections;
  };

  const getAllReservationIds = (): readonly string[] => {
    if (cachedReservationIds !== null) return cachedReservationIds;
    if (projectedReservations.size === 0) {
      cachedReservationIds = EMPTY_IDS;

      return cachedReservationIds;
    }

    cachedReservationIds = Object.freeze(
      [...projectedReservations.keys()].sort((a, b) => a.localeCompare(b))
    );

    return cachedReservationIds;
  };

  const getAllReservations = (): readonly SyncRemoteReservation[] => {
    if (cachedReservations !== null) return cachedReservations;

    const ids = getAllReservationIds();

    if (ids.length === 0) {
      cachedReservations = EMPTY_RESERVATIONS;

      return cachedReservations;
    }

    const items: SyncRemoteReservation[] = [];

    for (const peer of ids) {
      const entry = projectedReservations.get(peer);

      if (entry) items.push(entry);
    }
    cachedReservations =
      items.length === 0 ? EMPTY_RESERVATIONS : Object.freeze(items);

    return cachedReservations;
  };

  const notifyViewports = (
    changedPeers: ReadonlyMap<
      string,
      Readonly<{
        nextSurface: string | undefined;
        prevSurface: string | undefined;
      }>
    >,
    allIdsChanged: boolean,
    changedIdSurfaces: ReadonlySet<string>,
    changedValueSurfaces: ReadonlySet<string>,
    allSpotlightsChanged: boolean,
    changedSpotlightSurfaces: ReadonlySet<string>
  ) => {
    if (allIdsChanged) {
      cachedViewportIds = projectedViewports.size === 0 ? EMPTY_IDS : null;
    }
    if (allIdsChanged || changedPeers.size > 0) {
      cachedViewports = projectedViewports.size === 0 ? EMPTY_VIEWPORTS : null;
    }
    for (const surface of changedIdSurfaces) {
      viewportSurfaceIdsCache.delete(surface);
      viewportSurfaceValuesCache.delete(surface);
    }
    for (const surface of changedValueSurfaces) {
      viewportSurfaceValuesCache.delete(surface);
    }
    if (allSpotlightsChanged) {
      cachedSpotlightIds = spotlightPeers.size === 0 ? EMPTY_IDS : null;
    }
    for (const surface of changedSpotlightSurfaces) {
      spotlightSurfaceIdsCache.delete(surface);
    }

    if (allIdsChanged) fireSet(viewportIdListeners);
    for (const surface of changedIdSurfaces) {
      fireSet(surfaceViewportIdListeners.get(surface));
    }
    for (const [peerId, { nextSurface, prevSurface }] of changedPeers) {
      fireSet(peerViewportListeners.get(peerId));
      const bySurface = peerSurfaceViewportListeners.get(peerId);

      if (bySurface) {
        if (prevSurface !== undefined) fireSet(bySurface.get(prevSurface));
        if (nextSurface !== undefined && nextSurface !== prevSurface) {
          fireSet(bySurface.get(nextSurface));
        }
      }
    }
    if (allIdsChanged || changedPeers.size > 0) fireSet(anyViewportListeners);
    for (const surface of changedValueSurfaces) {
      fireSet(surfaceAnyViewportListeners.get(surface));
    }
    if (allSpotlightsChanged) fireSet(spotlightIdListeners);
    for (const surface of changedSpotlightSurfaces) {
      fireSet(surfaceSpotlightIdListeners.get(surface));
    }
  };

  const syncSinglePeerViewport = (
    peerId: string,
    raw: SyncPresencePeerState | undefined
  ) => {
    const prev = projectedViewports.get(peerId);
    const next = raw ? viewportOfRaw(raw) : undefined;

    if (sameRemoteViewport(prev, next)) return;

    const prevSurface = prev?.viewport.surface;
    const nextSurface = next?.viewport.surface;
    const prevSpot = prev?.viewport.spotlight === true;
    const nextSpot = next?.viewport.spotlight === true;
    const allIdsChanged = (prev === undefined) !== (next === undefined);
    const changedIdSurfaces = new Set<string>();
    const changedValueSurfaces = new Set<string>();
    let allSpotlightsChanged = false;
    const changedSpotlightSurfaces = new Set<string>();

    if (next === undefined) {
      projectedViewports.delete(peerId);
      if (prevSurface !== undefined) {
        removeViewportSurfacePeer(prevSurface, peerId);
      }
    } else {
      projectedViewports.set(peerId, next);
      if (prevSurface !== nextSurface) {
        if (prevSurface !== undefined) {
          removeViewportSurfacePeer(prevSurface, peerId);
        }
        if (nextSurface !== undefined) {
          addViewportSurfacePeer(nextSurface, peerId);
        }
      }
    }

    if (prevSpot !== nextSpot || prevSurface !== nextSurface) {
      if (prevSpot && !nextSpot) {
        spotlightPeers.delete(peerId);
        allSpotlightsChanged = true;
        if (prevSurface !== undefined) {
          removeSpotlightSurfacePeer(prevSurface, peerId);
          changedSpotlightSurfaces.add(prevSurface);
        }
      } else if (!prevSpot && nextSpot) {
        spotlightPeers.add(peerId);
        allSpotlightsChanged = true;
        if (nextSurface !== undefined) {
          addSpotlightSurfacePeer(nextSurface, peerId);
          changedSpotlightSurfaces.add(nextSurface);
        }
      } else if (prevSpot && nextSpot && prevSurface !== nextSurface) {
        if (prevSurface !== undefined) {
          removeSpotlightSurfacePeer(prevSurface, peerId);
          changedSpotlightSurfaces.add(prevSurface);
        }
        if (nextSurface !== undefined) {
          addSpotlightSurfacePeer(nextSurface, peerId);
          changedSpotlightSurfaces.add(nextSurface);
        }
      }
    }

    if (allIdsChanged || prevSurface !== nextSurface) {
      if (prevSurface !== undefined) changedIdSurfaces.add(prevSurface);
      if (nextSurface !== undefined) changedIdSurfaces.add(nextSurface);
    }
    if (prevSurface !== undefined) changedValueSurfaces.add(prevSurface);
    if (nextSurface !== undefined) changedValueSurfaces.add(nextSurface);

    const changedPeers = new Map<
      string,
      Readonly<{
        nextSurface: string | undefined;
        prevSurface: string | undefined;
      }>
    >([[peerId, { nextSurface, prevSurface }]]);

    notifyViewports(
      changedPeers,
      allIdsChanged,
      changedIdSurfaces,
      changedValueSurfaces,
      allSpotlightsChanged,
      changedSpotlightSurfaces
    );
  };

  const syncAllViewports = () => {
    const changedPeers = new Map<
      string,
      Readonly<{
        nextSurface: string | undefined;
        prevSurface: string | undefined;
      }>
    >();
    const changedIdSurfaces = new Set<string>();
    const changedValueSurfaces = new Set<string>();
    const changedSpotlightSurfaces = new Set<string>();
    let allIdsChanged = false;
    let allSpotlightsChanged = false;

    for (const [peerId, prev] of [...projectedViewports]) {
      const raw = rawPeers.get(peerId);
      const next = raw ? viewportOfRaw(raw) : undefined;

      if (next === undefined) {
        const prevSurface = prev.viewport.surface;

        projectedViewports.delete(peerId);
        allIdsChanged = true;
        if (prevSurface !== undefined) {
          removeViewportSurfacePeer(prevSurface, peerId);
          changedIdSurfaces.add(prevSurface);
          changedValueSurfaces.add(prevSurface);
        }
        if (prev.viewport.spotlight === true) {
          spotlightPeers.delete(peerId);
          allSpotlightsChanged = true;
          if (prevSurface !== undefined) {
            removeSpotlightSurfacePeer(prevSurface, peerId);
            changedSpotlightSurfaces.add(prevSurface);
          }
        }
        changedPeers.set(peerId, { nextSurface: undefined, prevSurface });
      }
    }

    for (const [peerId, raw] of rawPeers) {
      const prev = projectedViewports.get(peerId);
      const next = viewportOfRaw(raw);

      if (sameRemoteViewport(prev, next)) continue;

      const prevSurface = prev?.viewport.surface;
      const nextSurface = next?.viewport.surface;
      const prevSpot = prev?.viewport.spotlight === true;
      const nextSpot = next?.viewport.spotlight === true;

      if ((prev === undefined) !== (next === undefined)) allIdsChanged = true;
      if (next !== undefined) {
        projectedViewports.set(peerId, next);
        if (prevSurface !== nextSurface) {
          if (prevSurface !== undefined) {
            removeViewportSurfacePeer(prevSurface, peerId);
          }
          if (nextSurface !== undefined) {
            addViewportSurfacePeer(nextSurface, peerId);
          }
        }
      }
      if (prevSpot !== nextSpot || prevSurface !== nextSurface) {
        if (prevSpot && !nextSpot) {
          spotlightPeers.delete(peerId);
          allSpotlightsChanged = true;
          if (prevSurface !== undefined) {
            removeSpotlightSurfacePeer(prevSurface, peerId);
            changedSpotlightSurfaces.add(prevSurface);
          }
        } else if (!prevSpot && nextSpot) {
          spotlightPeers.add(peerId);
          allSpotlightsChanged = true;
          if (nextSurface !== undefined) {
            addSpotlightSurfacePeer(nextSurface, peerId);
            changedSpotlightSurfaces.add(nextSurface);
          }
        } else if (prevSpot && nextSpot && prevSurface !== nextSurface) {
          if (prevSurface !== undefined) {
            removeSpotlightSurfacePeer(prevSurface, peerId);
            changedSpotlightSurfaces.add(prevSurface);
          }
          if (nextSurface !== undefined) {
            addSpotlightSurfacePeer(nextSurface, peerId);
            changedSpotlightSurfaces.add(nextSurface);
          }
        }
      }
      if (
        (prev === undefined) !== (next === undefined) ||
        prevSurface !== nextSurface
      ) {
        if (prevSurface !== undefined) changedIdSurfaces.add(prevSurface);
        if (nextSurface !== undefined) changedIdSurfaces.add(nextSurface);
      }
      if (prevSurface !== undefined) changedValueSurfaces.add(prevSurface);
      if (nextSurface !== undefined) changedValueSurfaces.add(nextSurface);
      changedPeers.set(peerId, { nextSurface, prevSurface });
    }

    if (
      allIdsChanged ||
      changedPeers.size > 0 ||
      allSpotlightsChanged ||
      changedSpotlightSurfaces.size > 0
    ) {
      notifyViewports(
        changedPeers,
        allIdsChanged,
        changedIdSurfaces,
        changedValueSurfaces,
        allSpotlightsChanged,
        changedSpotlightSurfaces
      );
    }
  };

  const syncSinglePeerFollow = (
    peerId: string,
    raw: SyncPresencePeerState | undefined
  ) => {
    const prevTarget = followTargetByPeer.get(peerId);
    const nextTarget =
      raw?.followPeerId !== undefined && raw.followPeerId !== peerId
        ? raw.followPeerId
        : undefined;

    if (prevTarget === nextTarget) return;

    const changedTargets = new Set<string>();

    if (prevTarget !== undefined) {
      const set = followersByTarget.get(prevTarget);

      if (set) {
        set.delete(peerId);
        if (set.size === 0) followersByTarget.delete(prevTarget);
      }
      followerIdsCache.delete(prevTarget);
      changedTargets.add(prevTarget);
    }

    if (nextTarget === undefined) {
      followTargetByPeer.delete(peerId);
    } else {
      followTargetByPeer.set(peerId, nextTarget);
      let set = followersByTarget.get(nextTarget);

      if (!set) {
        set = new Set();
        followersByTarget.set(nextTarget, set);
      }
      set.add(peerId);
      followerIdsCache.delete(nextTarget);
      changedTargets.add(nextTarget);
    }

    for (const target of changedTargets) {
      fireSet(followerIdListeners.get(target));
    }
  };

  const syncAllFollows = () => {
    const changedTargets = new Set<string>();

    for (const [peerId, prevTarget] of [...followTargetByPeer]) {
      const raw = rawPeers.get(peerId);
      const nextTarget =
        raw?.followPeerId !== undefined && raw.followPeerId !== peerId
          ? raw.followPeerId
          : undefined;

      if (nextTarget !== prevTarget) {
        const set = followersByTarget.get(prevTarget);

        if (set) {
          set.delete(peerId);
          if (set.size === 0) followersByTarget.delete(prevTarget);
        }
        followerIdsCache.delete(prevTarget);
        changedTargets.add(prevTarget);
        if (nextTarget === undefined) {
          followTargetByPeer.delete(peerId);
        }
      }
    }

    for (const [peerId, raw] of rawPeers) {
      const nextTarget =
        raw.followPeerId !== undefined && raw.followPeerId !== peerId
          ? raw.followPeerId
          : undefined;

      if (nextTarget === undefined) continue;
      if (followTargetByPeer.get(peerId) === nextTarget) continue;

      followTargetByPeer.set(peerId, nextTarget);
      let set = followersByTarget.get(nextTarget);

      if (!set) {
        set = new Set();
        followersByTarget.set(nextTarget, set);
      }
      set.add(peerId);
      followerIdsCache.delete(nextTarget);
      changedTargets.add(nextTarget);
    }

    for (const target of changedTargets) {
      fireSet(followerIdListeners.get(target));
    }
  };

  const notifyReservations = (
    changedPeers: ReadonlySet<string>,
    idsChanged: boolean
  ) => {
    if (idsChanged) {
      cachedReservationIds =
        projectedReservations.size === 0 ? EMPTY_IDS : null;
    }
    if (idsChanged || changedPeers.size > 0) {
      cachedReservations =
        projectedReservations.size === 0 ? EMPTY_RESERVATIONS : null;
    }
    if (idsChanged) fireSet(reservationIdListeners);
    for (const peerId of changedPeers) {
      fireSet(peerReservationListeners.get(peerId));
    }
    if (idsChanged || changedPeers.size > 0) fireSet(anyReservationListeners);
  };

  const syncSinglePeerReservation = (
    peerId: string,
    raw: SyncPresencePeerState | undefined
  ) => {
    const prev = projectedReservations.get(peerId);
    const next = raw ? reservationOfRaw(raw) : undefined;

    if (sameRemoteReservation(prev, next)) return;

    const idsChanged = (prev === undefined) !== (next === undefined);

    if (next === undefined) {
      projectedReservations.delete(peerId);
    } else {
      projectedReservations.set(peerId, next);
    }
    notifyReservations(new Set([peerId]), idsChanged);
  };

  const syncAllReservations = () => {
    const changedPeers = new Set<string>();
    let idsChanged = false;

    for (const peerId of [...projectedReservations.keys()]) {
      const raw = rawPeers.get(peerId);

      if (!raw || raw.reservation === undefined) {
        projectedReservations.delete(peerId);
        changedPeers.add(peerId);
        idsChanged = true;
      }
    }

    for (const [peerId, raw] of rawPeers) {
      const prev = projectedReservations.get(peerId);
      const next = reservationOfRaw(raw);

      if (sameRemoteReservation(prev, next)) continue;
      if ((prev === undefined) !== (next === undefined)) idsChanged = true;
      if (next !== undefined) {
        projectedReservations.set(peerId, next);
      }
      changedPeers.add(peerId);
    }

    if (idsChanged || changedPeers.size > 0) {
      notifyReservations(changedPeers, idsChanged);
    }
  };

  const notifyRecordSelections = (
    changedPeers: ReadonlySet<string>,
    idsChanged: boolean
  ) => {
    if (idsChanged) {
      cachedRecordSelectionIds =
        projectedRecordSelections.size === 0 ? EMPTY_IDS : null;
    }
    if (idsChanged || changedPeers.size > 0) {
      cachedRecordSelections =
        projectedRecordSelections.size === 0 ? EMPTY_RECORD_SELECTIONS : null;
    }
    if (idsChanged) fireSet(recordSelectionIdListeners);
    for (const peerId of changedPeers) {
      fireSet(peerRecordSelectionListeners.get(peerId));
    }
    if (idsChanged || changedPeers.size > 0) {
      fireSet(anyRecordSelectionListeners);
    }
  };

  const syncSinglePeerRecordSelection = (
    peerId: string,
    raw: SyncPresencePeerState | undefined
  ) => {
    const prev = projectedRecordSelections.get(peerId);
    const next = raw ? recordSelectionOfRaw(raw) : undefined;

    if (sameRemoteRecordSelection(prev, next)) return;

    const idsChanged = (prev === undefined) !== (next === undefined);

    if (next === undefined) {
      projectedRecordSelections.delete(peerId);
    } else {
      projectedRecordSelections.set(peerId, next);
    }
    notifyRecordSelections(new Set([peerId]), idsChanged);
  };

  const syncAllRecordSelections = () => {
    const changedPeers = new Set<string>();
    let idsChanged = false;

    for (const peerId of [...projectedRecordSelections.keys()]) {
      const raw = rawPeers.get(peerId);

      if (!raw || raw.recordSelection === undefined) {
        projectedRecordSelections.delete(peerId);
        changedPeers.add(peerId);
        idsChanged = true;
      }
    }

    for (const [peerId, raw] of rawPeers) {
      const prev = projectedRecordSelections.get(peerId);
      const next = recordSelectionOfRaw(raw);

      if (sameRemoteRecordSelection(prev, next)) continue;
      if ((prev === undefined) !== (next === undefined)) idsChanged = true;
      if (next !== undefined) {
        projectedRecordSelections.set(peerId, next);
      }
      changedPeers.add(peerId);
    }

    if (idsChanged || changedPeers.size > 0) {
      notifyRecordSelections(changedPeers, idsChanged);
    }
  };

  const projectPeer = (
    raw: SyncPresencePeerState,
    currentDoc: JsonEditorValue,
    unsentChanges: readonly DocumentChange[],
    unsentBase?: JsonEditorValue
  ): SyncRemoteCursor => {
    const metaField = raw.meta === undefined ? {} : { meta: raw.meta };

    if (raw.selection === null) {
      return {
        actor: raw.actor,
        ...metaField,
        peer: raw.peer,
        selection: null,
      };
    }

    // If a peer sent presence at a future version we have not confirmed yet,
    // still try decoding directly against currentDoc, and re-project once those
    // entries arrive in recordConfirmedEntry.
    let wire: SyncWireSelection | null = raw.selection;

    if (confirmedVersion !== null && raw.version < confirmedVersion) {
      for (const entry of ring) {
        if (
          wire &&
          entry.version > raw.version &&
          entry.version <= confirmedVersion
        ) {
          wire = mapWireSelectionThroughChange(
            wire,
            entry.change,
            entry.before
          );
        }
      }
      // Every reprojection would otherwise map this selection through the
      // same confirmed entries again, once per peer per local keystroke.
      const tracked = rawPeers.get(raw.peer);

      if (tracked === raw) {
        rawPeers.set(raw.peer, {
          ...tracked,
          selection: wire,
          version: confirmedVersion,
        });
      }
    }

    if (wire && unsentChanges.length > 0) {
      const unsentSteps: V4Step[] = [];

      for (const unsent of unsentChanges) {
        const steps = getV4Steps(unsent);

        if (steps && steps.length > 0) unsentSteps.push(...steps);
      }
      if (unsentSteps.length > 0) {
        wire = mapWireSelectionThroughSteps(wire, unsentSteps, unsentBase);
      }
    }

    if (!wire) {
      return {
        actor: raw.actor,
        ...metaField,
        peer: raw.peer,
        selection: null,
      };
    }

    const prevCursor = projected.get(raw.peer);
    const elementHintOf = (point: Point | undefined) =>
      point && point.path.length > 1
        ? {
            path: point.path.slice(0, -1),
            root: point.root ?? MAIN_ROOT_KEY,
          }
        : null;
    const anchor = decodeWirePointToPoint(
      currentDoc,
      wire.anchor,
      elementHintOf(prevCursor?.selection?.anchor)
    );
    const focus = decodeWirePointToPoint(
      currentDoc,
      wire.focus,
      elementHintOf(prevCursor?.selection?.focus)
    );

    return {
      actor: raw.actor,
      ...metaField,
      peer: raw.peer,
      selection: anchor && focus ? { anchor, focus } : null,
    };
  };

  const reproject = (
    currentDoc: JsonEditorValue,
    unsentChanges: readonly DocumentChange[],
    unsentBase?: JsonEditorValue
  ) => {
    if (rawPeers.size === 0 && projected.size === 0) return;

    const changedPeers = new Set<string>();
    const selectionChangedPeers = new Set<string>();
    let idsChanged = false;

    for (const peerId of [...projected.keys()]) {
      if (!rawPeers.has(peerId)) {
        const prev = projected.get(peerId);

        projected.delete(peerId);
        changedPeers.add(peerId);
        if (prev?.selection !== null) selectionChangedPeers.add(peerId);
        idsChanged = true;
      }
    }

    for (const [peerId, raw] of rawPeers) {
      const had = projected.has(peerId);
      const prev = projected.get(peerId);
      const next = projectPeer(raw, currentDoc, unsentChanges, unsentBase);

      if (!had) idsChanged = true;
      if (!sameCursor(prev, next)) {
        projected.set(peerId, next);
        changedPeers.add(peerId);
        if (!sameRange(prev?.selection ?? null, next.selection)) {
          selectionChangedPeers.add(peerId);
        }
      }
    }

    if (idsChanged || changedPeers.size > 0) {
      notifyCursors(changedPeers, selectionChangedPeers, idsChanged);
    }
  };

  const advanceRawPeersThrough = (entry: RingEntry) => {
    for (const [peerId, raw] of rawPeers) {
      if (raw.version >= entry.version) continue;
      const nextSelection =
        raw.selection === null
          ? null
          : mapWireSelectionThroughChange(
              raw.selection,
              entry.change,
              entry.before
            );

      rawPeers.set(peerId, {
        ...raw,
        selection: nextSelection,
        version: entry.version,
      });
    }
  };

  const mergeIncomingPeer = (
    incoming: SyncPresencePeerState,
    previous: TrackedRawPeer | undefined
  ): TrackedRawPeer => {
    if (
      previous &&
      previous.sourceVersion === incoming.version &&
      previous.version > incoming.version &&
      sameWireSelection(previous.sourceSelection, incoming.selection)
    ) {
      return {
        actor: incoming.actor,
        ...(incoming.followPeerId === undefined
          ? {}
          : { followPeerId: incoming.followPeerId }),
        ...(incoming.meta === undefined ? {} : { meta: incoming.meta }),
        peer: incoming.peer,
        ...(incoming.pointer === undefined
          ? {}
          : { pointer: incoming.pointer }),
        ...(incoming.recordSelection === undefined
          ? {}
          : { recordSelection: incoming.recordSelection }),
        ...(incoming.reservation === undefined
          ? {}
          : { reservation: incoming.reservation }),
        selection: previous.selection,
        sourceSelection: previous.sourceSelection,
        sourceVersion: previous.sourceVersion,
        version: previous.version,
        ...(incoming.viewport === undefined
          ? {}
          : { viewport: incoming.viewport }),
      };
    }

    return {
      ...incoming,
      sourceSelection: incoming.selection,
      sourceVersion: incoming.version,
    };
  };

  return {
    clear: () => {
      if (
        rawPeers.size === 0 &&
        projected.size === 0 &&
        projectedPointers.size === 0 &&
        projectedViewports.size === 0 &&
        spotlightPeers.size === 0 &&
        followTargetByPeer.size === 0 &&
        projectedReservations.size === 0 &&
        projectedRecordSelections.size === 0
      ) {
        return;
      }
      const prevIds = new Set(projected.keys());
      const prevSelectionIds = new Set<string>();

      for (const [peerId, cursor] of projected) {
        if (cursor.selection !== null) prevSelectionIds.add(peerId);
      }

      const prevPointers = new Map(projectedPointers);
      const prevViewports = new Map(projectedViewports);
      const prevSpotlights = new Set(spotlightPeers);
      const prevSpotlightSurfaces = new Set(spotlightSurfacePeers.keys());
      const prevFollowTargets = new Set(followersByTarget.keys());
      const prevReservationIds = new Set(projectedReservations.keys());
      const prevRecordSelectionIds = new Set(projectedRecordSelections.keys());

      rawPeers.clear();
      projected.clear();
      projectedPointers.clear();
      surfacePeers.clear();
      surfacePointerIdsCache.clear();
      surfacePointersCache.clear();
      projectedViewports.clear();
      viewportSurfacePeers.clear();
      viewportSurfaceIdsCache.clear();
      viewportSurfaceValuesCache.clear();
      spotlightPeers.clear();
      spotlightSurfacePeers.clear();
      spotlightSurfaceIdsCache.clear();
      followTargetByPeer.clear();
      followersByTarget.clear();
      followerIdsCache.clear();
      projectedReservations.clear();
      projectedRecordSelections.clear();

      if (prevIds.size > 0) {
        notifyCursors(prevIds, prevSelectionIds, true);
      }
      if (prevPointers.size > 0) {
        const changedPeers = new Map<
          string,
          Readonly<{
            nextSurface: string | undefined;
            prevSurface: string | undefined;
          }>
        >();
        const changedSurfaces = new Set<string>();

        for (const [peerId, entry] of prevPointers) {
          const prevSurface = entry.pointer.surface;

          changedPeers.set(peerId, { nextSurface: undefined, prevSurface });
          if (prevSurface !== undefined) changedSurfaces.add(prevSurface);
        }
        notifyPointers(changedPeers, true, changedSurfaces, changedSurfaces);
      }
      if (prevViewports.size > 0 || prevSpotlights.size > 0) {
        const changedPeers = new Map<
          string,
          Readonly<{
            nextSurface: string | undefined;
            prevSurface: string | undefined;
          }>
        >();
        const changedSurfaces = new Set<string>();

        for (const [peerId, entry] of prevViewports) {
          const prevSurface = entry.viewport.surface;

          changedPeers.set(peerId, { nextSurface: undefined, prevSurface });
          if (prevSurface !== undefined) changedSurfaces.add(prevSurface);
        }
        notifyViewports(
          changedPeers,
          prevViewports.size > 0,
          changedSurfaces,
          changedSurfaces,
          prevSpotlights.size > 0,
          prevSpotlightSurfaces
        );
      }
      for (const target of prevFollowTargets) {
        fireSet(followerIdListeners.get(target));
      }
      if (prevReservationIds.size > 0) {
        notifyReservations(prevReservationIds, true);
      }
      if (prevRecordSelectionIds.size > 0) {
        notifyRecordSelections(prevRecordSelectionIds, true);
      }
    },
    clearPointers: () => {
      if (
        projectedPointers.size === 0 &&
        projectedViewports.size === 0 &&
        spotlightPeers.size === 0 &&
        followTargetByPeer.size === 0 &&
        projectedReservations.size === 0 &&
        projectedRecordSelections.size === 0
      ) {
        return;
      }
      for (const [peerId, raw] of rawPeers) {
        if (
          raw.pointer !== undefined ||
          raw.recordSelection !== undefined ||
          raw.viewport !== undefined ||
          raw.followPeerId !== undefined ||
          raw.reservation !== undefined
        ) {
          const {
            followPeerId: _droppedFollow,
            pointer: _droppedPointer,
            recordSelection: _droppedRecordSelection,
            reservation: _droppedReservation,
            viewport: _droppedViewport,
            ...rest
          } = raw;

          rawPeers.set(peerId, rest);
        }
      }
      syncAllPointers();
      syncAllViewports();
      syncAllFollows();
      syncAllReservations();
      syncAllRecordSelections();
    },
    needsCursorProjection: (frame: SyncPresenceServerFrame): boolean => {
      if (frame.type === 'presence_leave') return false;
      if (frame.type !== 'presence') return true;
      const previousRaw = rawPeers.get(frame.peer);

      if (previousRaw === undefined || !projected.has(frame.peer)) return true;

      return !(
        previousRaw.actor === frame.actor &&
        previousRaw.sourceVersion === frame.version &&
        sameWireSelection(previousRaw.sourceSelection, frame.selection) &&
        canonicalPresenceMeta(previousRaw.meta) ===
          canonicalPresenceMeta(frame.meta)
      );
    },
    handleFrame: (
      frame: SyncPresenceServerFrame,
      currentDoc?: JsonEditorValue,
      unsentChanges: readonly DocumentChange[] = [],
      unsentBase?: JsonEditorValue
    ) => {
      switch (frame.type) {
        case 'presence': {
          const previousRaw = rawPeers.get(frame.peer);
          const incoming: SyncPresencePeerState = {
            actor: frame.actor,
            ...(frame.followPeerId === undefined
              ? {}
              : { followPeerId: frame.followPeerId }),
            ...(frame.meta === undefined ? {} : { meta: frame.meta }),
            peer: frame.peer,
            ...(frame.pointer === undefined ? {} : { pointer: frame.pointer }),
            ...(frame.recordSelection === undefined
              ? {}
              : { recordSelection: frame.recordSelection }),
            ...(frame.reservation === undefined
              ? {}
              : { reservation: frame.reservation }),
            selection: frame.selection,
            version: frame.version,
            ...(frame.viewport === undefined
              ? {}
              : { viewport: frame.viewport }),
          };
          const merged = mergeIncomingPeer(incoming, previousRaw);

          rawPeers.set(frame.peer, merged);

          // O(1) per-peer fast path: skip selection re-decoding and cursor
          // notifications completely when only pointer/viewport/follow/reservation changed.
          const cursorInputsUnchanged =
            previousRaw !== undefined &&
            projected.has(frame.peer) &&
            previousRaw.actor === merged.actor &&
            previousRaw.version === merged.version &&
            sameWireSelection(previousRaw.selection, merged.selection) &&
            canonicalPresenceMeta(previousRaw.meta) ===
              canonicalPresenceMeta(merged.meta);

          if (!cursorInputsUnchanged && currentDoc !== undefined) {
            const had = projected.has(frame.peer);
            const prevCursor = projected.get(frame.peer);
            const nextCursor = projectPeer(
              merged,
              currentDoc,
              unsentChanges,
              unsentBase
            );
            const cursorChanged = !sameCursor(prevCursor, nextCursor);

            if (!had || cursorChanged) {
              projected.set(frame.peer, nextCursor);
              const changedPeers = new Set([frame.peer]);
              const selectionChangedPeers = sameRange(
                prevCursor?.selection ?? null,
                nextCursor.selection
              )
                ? new Set<string>()
                : new Set([frame.peer]);

              notifyCursors(changedPeers, selectionChangedPeers, !had);
            }
          }

          syncSinglePeerPointer(frame.peer, merged);
          syncSinglePeerViewport(frame.peer, merged);
          syncSinglePeerFollow(frame.peer, merged);
          syncSinglePeerReservation(frame.peer, merged);
          syncSinglePeerRecordSelection(frame.peer, merged);

          return;
        }
        case 'presence_leave': {
          rawPeers.delete(frame.peer);
          const prevCursor = projected.get(frame.peer);

          if (prevCursor !== undefined) {
            projected.delete(frame.peer);
            notifyCursors(
              new Set([frame.peer]),
              prevCursor.selection !== null
                ? new Set([frame.peer])
                : new Set<string>(),
              true
            );
          }
          syncSinglePeerPointer(frame.peer, undefined);
          syncSinglePeerViewport(frame.peer, undefined);
          syncSinglePeerFollow(frame.peer, undefined);
          syncSinglePeerReservation(frame.peer, undefined);
          syncSinglePeerRecordSelection(frame.peer, undefined);

          return;
        }
        case 'presence_state': {
          const previousPeers = new Map(rawPeers);

          rawPeers.clear();
          for (const peer of frame.peers) {
            rawPeers.set(
              peer.peer,
              mergeIncomingPeer(peer, previousPeers.get(peer.peer))
            );
          }
          if (currentDoc !== undefined) {
            reproject(currentDoc, unsentChanges, unsentBase);
          }
          syncAllPointers();
          syncAllViewports();
          syncAllFollows();
          syncAllReservations();
          syncAllRecordSelections();
        }
      }
    },
    recordConfirmedEntry: (
      version: number,
      change: DocumentChange,
      before: JsonEditorValue,
      currentDoc: JsonEditorValue,
      unsentChanges: readonly DocumentChange[],
      unsentBase?: JsonEditorValue
    ) => {
      confirmedVersion = version;
      ring.push({ before, change, version });
      if (ring.length > MAX_ENTRY_RING) {
        const evicted = ring.shift();

        if (evicted) advanceRawPeersThrough(evicted);
      }
      reproject(currentDoc, unsentChanges, unsentBase);
    },
    recordSnapshot: (
      version: number,
      currentDoc: JsonEditorValue,
      unsentChanges: readonly DocumentChange[],
      unsentBase?: JsonEditorValue
    ) => {
      confirmedVersion = version;
      for (const entry of ring) {
        if (entry.version <= version) {
          advanceRawPeersThrough(entry);
        }
      }
      ring.length = 0;
      reproject(currentDoc, unsentChanges, unsentBase);
    },
    remoteCursor: (peer: string): SyncRemoteCursor | null =>
      projected.get(peer) ?? null,
    remoteCursorIds: (): readonly string[] => cachedIds,
    remoteCursors: (): readonly SyncRemoteCursor[] => cachedCursors,
    remoteFollowerIds: (targetPeer: string): readonly string[] =>
      getFollowerIds(targetPeer),
    remotePointer: (
      peer: string,
      surface?: string
    ): SyncRemotePointer | null => {
      const entry = projectedPointers.get(peer);

      if (!entry) return null;
      if (surface !== undefined && entry.pointer.surface !== surface) {
        return null;
      }

      return entry;
    },
    remotePointerIds: (surface?: string): readonly string[] =>
      surface === undefined
        ? getAllPointerIds()
        : getSurfacePointerIds(surface),
    remotePointers: (surface?: string): readonly SyncRemotePointer[] =>
      surface === undefined ? getAllPointers() : getSurfacePointers(surface),
    remoteRecordSelection: (peer: string): SyncRemoteRecordSelection | null =>
      projectedRecordSelections.get(peer) ?? null,
    remoteRecordSelectionIds: (): readonly string[] =>
      getAllRecordSelectionIds(),
    remoteRecordSelections: (): readonly SyncRemoteRecordSelection[] =>
      getAllRecordSelections(),
    remoteReservation: (peer: string): SyncRemoteReservation | null =>
      projectedReservations.get(peer) ?? null,
    remoteReservationIds: (): readonly string[] => getAllReservationIds(),
    remoteReservations: (): readonly SyncRemoteReservation[] =>
      getAllReservations(),
    remoteSpotlightIds: (surface?: string): readonly string[] =>
      surface === undefined
        ? getAllSpotlightIds()
        : getSurfaceSpotlightIds(surface),
    remoteViewport: (
      peer: string,
      surface?: string
    ): SyncRemoteViewport | null => {
      const entry = projectedViewports.get(peer);

      if (!entry) return null;
      if (surface !== undefined && entry.viewport.surface !== surface) {
        return null;
      }

      return entry;
    },
    remoteViewportIds: (surface?: string): readonly string[] =>
      surface === undefined
        ? getAllViewportIds()
        : getSurfaceViewportIds(surface),
    remoteViewports: (surface?: string): readonly SyncRemoteViewport[] =>
      surface === undefined ? getAllViewports() : getSurfaceViewports(surface),
    reproject,
    subscribeCursor: (peer: string, listener: () => void) => {
      let set = peerListeners.get(peer);

      if (!set) {
        set = new Set();
        peerListeners.set(peer, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) peerListeners.delete(peer);
      };
    },
    subscribeFollowerIds: (targetPeer: string, listener: () => void) => {
      let set = followerIdListeners.get(targetPeer);

      if (!set) {
        set = new Set();
        followerIdListeners.set(targetPeer, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) followerIdListeners.delete(targetPeer);
      };
    },
    subscribeIds: (listener: () => void) => {
      idListeners.add(listener);

      return () => {
        idListeners.delete(listener);
      };
    },
    subscribePointer: (
      peer: string,
      listener: () => void,
      surface?: string
    ) => {
      if (surface === undefined) {
        let set = peerPointerListeners.get(peer);

        if (!set) {
          set = new Set();
          peerPointerListeners.set(peer, set);
        }
        set.add(listener);

        return () => {
          set.delete(listener);
          if (set.size === 0) peerPointerListeners.delete(peer);
        };
      }

      let bySurface = peerSurfacePointerListeners.get(peer);

      if (!bySurface) {
        bySurface = new Map();
        peerSurfacePointerListeners.set(peer, bySurface);
      }

      let set = bySurface.get(surface);

      if (!set) {
        set = new Set();
        bySurface.set(surface, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) {
          bySurface.delete(surface);
          if (bySurface.size === 0) peerSurfacePointerListeners.delete(peer);
        }
      };
    },
    subscribePointerIds: (listener: () => void, surface?: string) => {
      if (surface === undefined) {
        pointerIdListeners.add(listener);

        return () => {
          pointerIdListeners.delete(listener);
        };
      }

      let set = surfacePointerIdListeners.get(surface);

      if (!set) {
        set = new Set();
        surfacePointerIdListeners.set(surface, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) surfacePointerIdListeners.delete(surface);
      };
    },
    subscribePointers: (listener: () => void, surface?: string) => {
      if (surface === undefined) {
        anyPointerListeners.add(listener);

        return () => {
          anyPointerListeners.delete(listener);
        };
      }

      let set = surfaceAnyPointerListeners.get(surface);

      if (!set) {
        set = new Set();
        surfaceAnyPointerListeners.set(surface, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) surfaceAnyPointerListeners.delete(surface);
      };
    },
    subscribeRemoteCursors: (listener: () => void) => {
      anyListeners.add(listener);

      return () => {
        anyListeners.delete(listener);
      };
    },
    subscribeRecordSelection: (peer: string, listener: () => void) => {
      let set = peerRecordSelectionListeners.get(peer);

      if (!set) {
        set = new Set();
        peerRecordSelectionListeners.set(peer, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) peerRecordSelectionListeners.delete(peer);
      };
    },
    subscribeRecordSelectionIds: (listener: () => void) => {
      recordSelectionIdListeners.add(listener);

      return () => {
        recordSelectionIdListeners.delete(listener);
      };
    },
    subscribeRecordSelections: (listener: () => void) => {
      anyRecordSelectionListeners.add(listener);

      return () => {
        anyRecordSelectionListeners.delete(listener);
      };
    },
    subscribeReservation: (peer: string, listener: () => void) => {
      let set = peerReservationListeners.get(peer);

      if (!set) {
        set = new Set();
        peerReservationListeners.set(peer, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) peerReservationListeners.delete(peer);
      };
    },
    subscribeReservationIds: (listener: () => void) => {
      reservationIdListeners.add(listener);

      return () => {
        reservationIdListeners.delete(listener);
      };
    },
    subscribeReservations: (listener: () => void) => {
      anyReservationListeners.add(listener);

      return () => {
        anyReservationListeners.delete(listener);
      };
    },
    subscribeSelection: (peer: string, listener: () => void) => {
      let set = selectionListeners.get(peer);

      if (!set) {
        set = new Set();
        selectionListeners.set(peer, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) selectionListeners.delete(peer);
      };
    },
    subscribeSpotlightIds: (listener: () => void, surface?: string) => {
      if (surface === undefined) {
        spotlightIdListeners.add(listener);

        return () => {
          spotlightIdListeners.delete(listener);
        };
      }

      let set = surfaceSpotlightIdListeners.get(surface);

      if (!set) {
        set = new Set();
        surfaceSpotlightIdListeners.set(surface, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) surfaceSpotlightIdListeners.delete(surface);
      };
    },
    subscribeViewport: (
      peer: string,
      listener: () => void,
      surface?: string
    ) => {
      if (surface === undefined) {
        let set = peerViewportListeners.get(peer);

        if (!set) {
          set = new Set();
          peerViewportListeners.set(peer, set);
        }
        set.add(listener);

        return () => {
          set.delete(listener);
          if (set.size === 0) peerViewportListeners.delete(peer);
        };
      }

      let bySurface = peerSurfaceViewportListeners.get(peer);

      if (!bySurface) {
        bySurface = new Map();
        peerSurfaceViewportListeners.set(peer, bySurface);
      }

      let set = bySurface.get(surface);

      if (!set) {
        set = new Set();
        bySurface.set(surface, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) {
          bySurface.delete(surface);
          if (bySurface.size === 0) peerSurfaceViewportListeners.delete(peer);
        }
      };
    },
    subscribeViewportIds: (listener: () => void, surface?: string) => {
      if (surface === undefined) {
        viewportIdListeners.add(listener);

        return () => {
          viewportIdListeners.delete(listener);
        };
      }

      let set = surfaceViewportIdListeners.get(surface);

      if (!set) {
        set = new Set();
        surfaceViewportIdListeners.set(surface, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) surfaceViewportIdListeners.delete(surface);
      };
    },
    subscribeViewports: (listener: () => void, surface?: string) => {
      if (surface === undefined) {
        anyViewportListeners.add(listener);

        return () => {
          anyViewportListeners.delete(listener);
        };
      }

      let set = surfaceAnyViewportListeners.get(surface);

      if (!set) {
        set = new Set();
        surfaceAnyViewportListeners.set(surface, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) surfaceAnyViewportListeners.delete(surface);
      };
    },
  };
};
