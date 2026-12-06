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
  samePresencePointer,
  type SyncPresenceMeta,
  type SyncPresencePeerState,
  type SyncPresencePointer,
  type SyncPresenceServerFrame,
  type SyncWirePoint,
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

/** Remote collaborator's active spatial pointer projected from ephemeral sync presence. */
export type SyncRemotePointer = Readonly<{
  actor: string;
  /** Optional ephemeral metadata advertised by the peer (`<= 256 B`). */
  meta?: SyncPresenceMeta;
  peer: string;
  pointer: SyncPresencePointer;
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
export const encodePointToWire = (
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
export const decodeWirePointToPoint = (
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

export const decodeWireSelectionToRange = (
  value: JsonEditorValue,
  wire: SyncWireSelection | null
): Range | null => {
  if (!wire) return null;

  const anchor = decodeWirePointToPoint(value, wire.anchor);
  const focus = decodeWirePointToPoint(value, wire.focus);

  if (!anchor || !focus) return null;

  return { anchor, focus };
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
  const ring: RingEntry[] = [];
  let confirmedVersion: number | null = null;
  let cachedIds: readonly string[] = EMPTY_IDS;
  let cachedCursors: readonly SyncRemoteCursor[] = EMPTY_CURSORS;
  let cachedPointerIds: readonly string[] | null = EMPTY_IDS;
  let cachedPointers: readonly SyncRemotePointer[] | null = EMPTY_POINTERS;
  const surfacePeers = new Map<string, Set<string>>();
  const surfacePointerIdsCache = new Map<string, readonly string[]>();
  const surfacePointersCache = new Map<string, readonly SyncRemotePointer[]>();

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
        ...(incoming.meta === undefined ? {} : { meta: incoming.meta }),
        peer: incoming.peer,
        ...(incoming.pointer === undefined
          ? {}
          : { pointer: incoming.pointer }),
        selection: previous.selection,
        sourceSelection: previous.sourceSelection,
        sourceVersion: previous.sourceVersion,
        version: previous.version,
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
        projectedPointers.size === 0
      ) {
        return;
      }
      const prevIds = new Set(projected.keys());
      const prevSelectionIds = new Set<string>();

      for (const [peerId, cursor] of projected) {
        if (cursor.selection !== null) prevSelectionIds.add(peerId);
      }

      const prevPointers = new Map(projectedPointers);

      rawPeers.clear();
      projected.clear();
      projectedPointers.clear();
      surfacePeers.clear();
      surfacePointerIdsCache.clear();
      surfacePointersCache.clear();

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
    },
    clearPointers: () => {
      if (projectedPointers.size === 0) return;
      for (const [peerId, raw] of rawPeers) {
        if (raw.pointer !== undefined) {
          const { pointer: _dropped, ...rest } = raw;

          rawPeers.set(peerId, rest);
        }
      }
      syncAllPointers();
    },
    handleFrame: (
      frame: SyncPresenceServerFrame,
      currentDoc: JsonEditorValue,
      unsentChanges: readonly DocumentChange[],
      unsentBase?: JsonEditorValue
    ) => {
      switch (frame.type) {
        case 'presence': {
          const previousRaw = rawPeers.get(frame.peer);
          const incoming: SyncPresencePeerState = {
            actor: frame.actor,
            ...(frame.meta === undefined ? {} : { meta: frame.meta }),
            peer: frame.peer,
            ...(frame.pointer === undefined ? {} : { pointer: frame.pointer }),
            selection: frame.selection,
            version: frame.version,
          };
          const merged = mergeIncomingPeer(incoming, previousRaw);

          rawPeers.set(frame.peer, merged);

          // O(1) per-peer fast path: skip selection re-decoding and cursor
          // notifications completely when only the spatial pointer changed.
          const cursorInputsUnchanged =
            previousRaw !== undefined &&
            projected.has(frame.peer) &&
            previousRaw.actor === merged.actor &&
            previousRaw.version === merged.version &&
            sameWireSelection(previousRaw.selection, merged.selection) &&
            canonicalPresenceMeta(previousRaw.meta) ===
              canonicalPresenceMeta(merged.meta);

          if (!cursorInputsUnchanged) {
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
          reproject(currentDoc, unsentChanges, unsentBase);
          syncAllPointers();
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
  };
};
