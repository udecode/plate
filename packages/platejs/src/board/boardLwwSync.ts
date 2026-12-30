import { type Editor, isElementNode, type NodeJSON, valueOf } from '../core';
import { shapeIdOf } from './boardCopy.internal';
import { isBoardFramePlace, isBoardShapePlace } from './boardFrame.internal';

function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneValue) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = cloneValue(v);
  }
  return out as T;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((v, i) => sameValue(v, b[i]));
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  if (keysA.length !== Object.keys(recB).length) return false;
  return keysA.every(
    (k) => Object.hasOwn(recB, k) && sameValue(recA[k], recB[k])
  );
}

/** Printable ASCII base-95 digit alphabet (`0x20`..`0x7e`) preserving UTF-16 lexicographic order. */
export const BASE95_DIGITS =
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~';

const BASE95_MIN_CODE = 0x20;
const BASE95_MAX_CODE = 0x7e;
const BASE95_RADIX = 95;

/** Returns true when `value` is a valid non-empty base-95 fractional index without trailing zero digits. */
export function isValidBase95FractionalIndex(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < BASE95_MIN_CODE || code > BASE95_MAX_CODE) return false;
  }
  return value.charCodeAt(value.length - 1) !== BASE95_MIN_CODE;
}

function digitAt(str: string | null, index: number, fallback: number): number {
  if (str === null || index >= str.length) return fallback;
  return str.charCodeAt(index) - BASE95_MIN_CODE;
}

/**
 * Generates a Figma-style base-95 fractional index strictly between `lower` and `upper`.
 *
 * Passing `null` leaves that bound open (`lower = null` prepends before `upper`;
 * `upper = null` appends after `lower`; both `null` returns the midpoint key `'O'`).
 */
export function generateBase95FractionalIndex(
  lower: string | null,
  upper: string | null
): string {
  if (lower !== null && !isValidBase95FractionalIndex(lower)) {
    throw new RangeError(
      `Invalid lower base95 fractional index: "${String(lower)}"`
    );
  }
  if (upper !== null && !isValidBase95FractionalIndex(upper)) {
    throw new RangeError(
      `Invalid upper base95 fractional index: "${String(upper)}"`
    );
  }
  if (lower !== null && upper !== null && lower >= upper) {
    throw new RangeError(
      `Lower base95 index "${lower}" must sort strictly before upper "${upper}"`
    );
  }

  let out = '';
  let i = 0;
  let equalPrefix = true;
  while (true) {
    const lo = digitAt(lower, i, 0);
    const hi = equalPrefix ? digitAt(upper, i, BASE95_RADIX) : BASE95_RADIX;
    if (hi - lo > 1) {
      const mid = lo + Math.floor((hi - lo) / 2);
      out += BASE95_DIGITS[mid];
      return out;
    }
    out += BASE95_DIGITS[lo];
    if (hi === lo) {
      equalPrefix = true;
    } else {
      equalPrefix = false;
    }
    i += 1;
  }
}

/** Generates `count` strictly ascending base-95 fractional indices between `lower` and `upper`. */
export function generateBase95KeysBetween(
  lower: string | null,
  upper: string | null,
  count: number
): string[] {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(`Invalid base95 key count: ${count}`);
  }
  if (count === 0) return [];
  if (count === 1) return [generateBase95FractionalIndex(lower, upper)];

  const midCount = Math.floor(count / 2);
  const midKey = generateBase95FractionalIndex(lower, upper);
  const left = generateBase95KeysBetween(lower, midKey, midCount);
  const right = generateBase95KeysBetween(midKey, upper, count - midCount - 1);
  return [...left, midKey, ...right];
}

/** Last-writer-wins field register storing value, Lamport clock, and actor tie-breaker. */
export interface BoardLwwField<T = unknown> {
  readonly actorId: string;
  readonly lamport: number;
  readonly value: T;
}

/** Atomic child-to-parent placement pairing `parent` ID with a base-95 fractional `index`. */
export interface BoardParentOrder {
  readonly index: string;
  readonly parent: string | null;
}

/** 2D object-graph node (BoardSurface shape/frame or Deck slide/element) synchronized via LWW. */
export interface BoardGraphNode {
  readonly deleted: BoardLwwField<boolean>;
  readonly id: string;
  readonly placement: BoardLwwField<BoardParentOrder>;
  readonly props: Readonly<Record<string, BoardLwwField>>;
  readonly syncGroup: string;
  readonly syncGroupField: BoardLwwField<string>;
  readonly type: string;
  readonly typeField: BoardLwwField<string>;
}

/** Incoming LWW mutation targeting a 2D board or deck object-graph node. */
export interface BoardGraphMutation {
  readonly actorId: string;
  readonly deleted?: boolean;
  readonly id: string;
  readonly lamport: number;
  readonly placement?: BoardParentOrder;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly syncGroup?: string;
  readonly type?: string;
}

/** Immutable ordered delta-log entry assigned a monotonic `syncId` (Linear delta-sync model). */
export interface BoardSyncAction {
  readonly mutation: BoardGraphMutation;
  readonly syncGroup: string;
  readonly syncId: number;
  readonly timestamp: number;
}

/** Permission-filtered delta batch returned by `pullDelta(sinceSyncId)`. */
export interface BoardSyncDeltaBatch {
  readonly actions: readonly BoardSyncAction[];
  readonly hasMore: boolean;
  readonly lastSyncId: number;
}

/** Serializable local checkpoint for offline/IndexedDB restoration. */
export interface BoardLwwCheckpoint {
  readonly lamport: number;
  readonly lastSyncId: number;
  readonly localLogSyncId?: number;
  readonly nodes: readonly BoardGraphNode[];
  readonly version: 1;
}

/** Result returned when applying a 2D object-graph mutation on client or server. */
export type BoardGraphMutationResult =
  | {
      readonly action: BoardSyncAction;
      readonly changed: boolean;
      readonly node: BoardGraphNode;
      readonly ok: true;
    }
  | {
      readonly cyclePath?: readonly string[];
      readonly ok: false;
      readonly reason: 'invalid-base95-index' | 'parent-cycle';
    };

function compareLww(
  aLamport: number,
  aActor: string,
  bLamport: number,
  bActor: string
): number {
  if (aLamport !== bLamport) return aLamport - bLamport;
  if (aActor === bActor) return 0;
  return aActor < bActor ? -1 : 1;
}

/**
 * Checks whether assigning `proposedParent` to `nodeId` would create a cycle in
 * the child-to-parent object graph (Figma multiplayer server cycle rejection).
 *
 * Traverses all nodes including tombstones so reparenting across a deleted
 * ancestor cannot create a latent cycle that resurrects upon undelete.
 */
export function wouldCreateParentCycle(
  nodes: ReadonlyMap<string, BoardGraphNode>,
  nodeId: string,
  proposedParent: string | null
): readonly string[] | null {
  if (proposedParent === null) return null;
  if (proposedParent === nodeId) return [nodeId, nodeId];

  const path: string[] = [nodeId, proposedParent];
  const visited = new Set<string>([nodeId, proposedParent]);
  let cursor: string | null = proposedParent;

  while (cursor !== null) {
    const parentNode = nodes.get(cursor);
    if (!parentNode) return null;
    const nextParent = parentNode.placement.value.parent;
    if (nextParent === null) return null;
    if (nextParent === nodeId) {
      path.push(nodeId);
      return path;
    }
    if (visited.has(nextParent)) {
      path.push(nextParent);
      return path;
    }
    visited.add(nextParent);
    path.push(nextParent);
    cursor = nextParent;
  }

  return null;
}

/**
 * Checks a live board root's child nodes for any parent-frame cycle
 * (`shape.place.frame` forming a loop). Returns the cycle path or `null`.
 */
export function findBoardRootParentCycle(
  nodes: readonly NodeJSON[]
): readonly string[] | null {
  const parentById = new Map<string, string | null>();
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const id = shapeIdOf(node);
    if (!id) continue;
    let parent: string | null = null;
    if (isBoardShapePlace(node.place) && 'frame' in node.place) {
      parent = node.place.frame;
    } else if (
      isBoardFramePlace(node.place) &&
      'frame' in node.place &&
      typeof (node.place as { readonly frame?: unknown }).frame === 'string'
    ) {
      parent = (node.place as { readonly frame: string }).frame;
    }
    parentById.set(id, parent);
  }
  for (const [id, parent] of parentById) {
    if (parent === null) continue;
    if (parent === id) return [id, id];
    const path: string[] = [id, parent];
    const visited = new Set<string>([id, parent]);
    let cursor: string | null = parent;
    while (cursor !== null) {
      const next: string | null = parentById.get(cursor) ?? null;
      if (next === null) break;
      if (next === id) {
        path.push(id);
        return path;
      }
      if (visited.has(next)) {
        path.push(next);
        return path;
      }
      visited.add(next);
      path.push(next);
      cursor = next;
    }
  }
  return null;
}

/**
 * 2D object-graph LWW store for `BoardSurface` and `Deck` state.
 *
 * Combines Figma's per-property LWW registers, child-to-parent links with
 * server-side cycle rejection, and atomic `{ parent, base95FractionalIndex }`
 * ordering with Linear's immutable `syncId` delta log and permission-aware
 * `syncGroup` filtering.
 */
export class BoardLwwGraphStore {
  private readonly actionLog: BoardSyncAction[] = [];
  private lamport = 0;
  private lastSyncId = 0;
  private localLogSyncId = 0;
  private readonly listeners = new Set<() => void>();
  private readonly nodes = new Map<string, BoardGraphNode>();

  /** Subscribes to observable graph mutations and delta applications. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }

  /** Returns the highest applied or committed `syncId` checkpoint. */
  getLastSyncId(): number {
    return this.lastSyncId;
  }

  /** Returns the current logical Lamport clock value. */
  getLamport(): number {
    return this.lamport;
  }

  /** Allocates the next monotonic Lamport clock tick for a local write. */
  nextLamport(): number {
    this.lamport += 1;
    return this.lamport;
  }

  /** Reads a single live or tombstoned object-graph node by ID. */
  getNode(id: string): BoardGraphNode | null {
    const node = this.nodes.get(id);
    return node ? cloneValue(node) : null;
  }

  /** Returns all non-deleted children of `parentId`, sorted by `(index, id)`. */
  getChildrenOrdered(parentId: string | null): BoardGraphNode[] {
    const out: BoardGraphNode[] = [];
    for (const node of this.nodes.values()) {
      if (node.deleted.value) continue;
      if (node.placement.value.parent === parentId) {
        out.push(cloneValue(node));
      }
    }
    out.sort((a, b) => {
      const ia = a.placement.value.index;
      const ib = b.placement.value.index;
      if (ia !== ib) return ia < ib ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return out;
  }

  /**
   * Validates and merges an LWW mutation into the 2D object graph, rejecting
   * parent cycles and malformed base-95 fractional indices.
   */
  applyMutation(
    mutation: BoardGraphMutation,
    options?: Readonly<{
      readonly assignSyncId?: number;
      readonly timestamp?: number;
    }>
  ): BoardGraphMutationResult {
    if (
      mutation.placement &&
      !isValidBase95FractionalIndex(mutation.placement.index)
    ) {
      return { ok: false, reason: 'invalid-base95-index' };
    }

    const existing = this.nodes.get(mutation.id);
    const winsPlacement =
      mutation.placement !== undefined &&
      (!existing ||
        compareLww(
          mutation.lamport,
          mutation.actorId,
          existing.placement.lamport,
          existing.placement.actorId
        ) > 0);
    const winsUndelete =
      mutation.deleted === false &&
      existing !== undefined &&
      existing.deleted.value &&
      compareLww(
        mutation.lamport,
        mutation.actorId,
        existing.deleted.lamport,
        existing.deleted.actorId
      ) > 0;

    if (winsPlacement || winsUndelete) {
      const candidateParent =
        winsPlacement && mutation.placement
          ? mutation.placement.parent
          : (existing?.placement.value.parent ?? null);
      const cyclePath = wouldCreateParentCycle(
        this.nodes,
        mutation.id,
        candidateParent
      );
      if (cyclePath) {
        return { cyclePath, ok: false, reason: 'parent-cycle' };
      }
    }

    if (mutation.lamport > this.lamport) {
      this.lamport = mutation.lamport;
    }

    let changed = false;

    const existingSyncGroupField: BoardLwwField<string> | undefined =
      existing?.syncGroupField ??
      (existing
        ? {
            actorId: existing.placement.actorId,
            lamport: existing.placement.lamport,
            value: existing.syncGroup,
          }
        : undefined);
    const nextSyncGroupField: BoardLwwField<string> = existingSyncGroupField
      ? mutation.syncGroup !== undefined &&
        compareLww(
          mutation.lamport,
          mutation.actorId,
          existingSyncGroupField.lamport,
          existingSyncGroupField.actorId
        ) > 0
        ? ((changed ||= mutation.syncGroup !== existingSyncGroupField.value),
          {
            actorId: mutation.actorId,
            lamport: mutation.lamport,
            value: mutation.syncGroup,
          })
        : existingSyncGroupField
      : mutation.syncGroup !== undefined
        ? {
            actorId: mutation.actorId,
            lamport: mutation.lamport,
            value: mutation.syncGroup,
          }
        : {
            actorId: '',
            lamport: 0,
            value: 'default',
          };
    const syncGroup = nextSyncGroupField.value;

    const nextDeleted: BoardLwwField<boolean> = existing
      ? mutation.deleted !== undefined &&
        compareLww(
          mutation.lamport,
          mutation.actorId,
          existing.deleted.lamport,
          existing.deleted.actorId
        ) > 0
        ? ((changed = true),
          {
            actorId: mutation.actorId,
            lamport: mutation.lamport,
            value: mutation.deleted,
          })
        : existing.deleted
      : ((changed = true),
        mutation.deleted !== undefined
          ? {
              actorId: mutation.actorId,
              lamport: mutation.lamport,
              value: mutation.deleted,
            }
          : {
              actorId: '',
              lamport: 0,
              value: false,
            });

    const defaultIndex =
      mutation.placement?.index ?? generateBase95FractionalIndex(null, null);
    const nextPlacement: BoardLwwField<BoardParentOrder> = existing
      ? mutation.placement !== undefined &&
        compareLww(
          mutation.lamport,
          mutation.actorId,
          existing.placement.lamport,
          existing.placement.actorId
        ) > 0
        ? ((changed = true),
          {
            actorId: mutation.actorId,
            lamport: mutation.lamport,
            value: {
              index: mutation.placement.index,
              parent: mutation.placement.parent,
            },
          })
        : existing.placement
      : ((changed = true),
        mutation.placement !== undefined
          ? {
              actorId: mutation.actorId,
              lamport: mutation.lamport,
              value: {
                index: mutation.placement.index,
                parent: mutation.placement.parent,
              },
            }
          : {
              actorId: '',
              lamport: 0,
              value: {
                index: defaultIndex,
                parent: null,
              },
            });

    const nextProps: Record<string, BoardLwwField> = existing
      ? { ...existing.props }
      : {};
    if (mutation.props) {
      for (const [key, val] of Object.entries(mutation.props)) {
        const prevField = Object.hasOwn(nextProps, key)
          ? nextProps[key]
          : undefined;
        if (
          !prevField ||
          compareLww(
            mutation.lamport,
            mutation.actorId,
            prevField.lamport,
            prevField.actorId
          ) > 0
        ) {
          if (!prevField || !sameValue(prevField.value, val)) {
            changed = true;
          }
          nextProps[key] = {
            actorId: mutation.actorId,
            lamport: mutation.lamport,
            value: cloneValue(val),
          };
        }
      }
    }

    const existingTypeField: BoardLwwField<string> | undefined =
      existing?.typeField ??
      (existing
        ? {
            actorId: '',
            lamport: 0,
            value: existing.type,
          }
        : undefined);
    const nextTypeField: BoardLwwField<string> = existingTypeField
      ? mutation.type !== undefined &&
        compareLww(
          mutation.lamport,
          mutation.actorId,
          existingTypeField.lamport,
          existingTypeField.actorId
        ) > 0
        ? ((changed ||= mutation.type !== existingTypeField.value),
          {
            actorId: mutation.actorId,
            lamport: mutation.lamport,
            value: mutation.type,
          })
        : existingTypeField
      : mutation.type !== undefined
        ? {
            actorId: mutation.actorId,
            lamport: mutation.lamport,
            value: mutation.type,
          }
        : {
            actorId: '',
            lamport: 0,
            value: 'boardNode',
          };

    const node: BoardGraphNode = {
      deleted: nextDeleted,
      id: mutation.id,
      placement: nextPlacement,
      props: nextProps,
      syncGroup,
      syncGroupField: nextSyncGroupField,
      type: nextTypeField.value,
      typeField: nextTypeField,
    };
    this.nodes.set(mutation.id, node);

    let assignedSyncId: number;
    if (options?.assignSyncId !== undefined) {
      assignedSyncId = options.assignSyncId;
      if (assignedSyncId > this.lastSyncId) {
        this.lastSyncId = assignedSyncId;
      }
      if (assignedSyncId > this.localLogSyncId) {
        this.localLogSyncId = assignedSyncId;
      }
    } else {
      // Keep local/unassigned action IDs strictly above the confirmed server checkpoint cursor.
      this.localLogSyncId = Math.max(this.localLogSyncId, this.lastSyncId) + 1;
      assignedSyncId = this.localLogSyncId;
    }

    const action: BoardSyncAction = {
      mutation: cloneValue(mutation),
      syncGroup,
      syncId: assignedSyncId,
      timestamp: options?.timestamp ?? Date.now(),
    };
    const lastAction = this.actionLog.at(-1);
    if (!lastAction || lastAction.syncId < assignedSyncId) {
      this.actionLog.push(action);
    }

    if (changed) this.notify();
    return { action, changed, node: cloneValue(node), ok: true };
  }

  /**
   * Pulls permission-filtered delta actions after `sinceSyncId` (Linear
   * `lastSyncId` + sync-group filtered delta sync read path).
   */
  pullDelta(
    sinceSyncId: number,
    options?: Readonly<{
      readonly allowedSyncGroups?: ReadonlySet<string>;
      readonly limit?: number;
    }>
  ): BoardSyncDeltaBatch {
    const allowed = options?.allowedSyncGroups;
    const limit =
      options?.limit !== undefined && options.limit > 0
        ? Math.floor(options.limit)
        : undefined;
    const actions: BoardSyncAction[] = [];
    let hasMore = false;
    let cursorSyncId = sinceSyncId;

    for (const action of this.actionLog) {
      if (action.syncId <= sinceSyncId) continue;
      if (allowed && !allowed.has(action.syncGroup)) {
        cursorSyncId = Math.max(cursorSyncId, action.syncId);
        continue;
      }
      if (limit !== undefined && actions.length >= limit) {
        hasMore = true;
        break;
      }
      actions.push(cloneValue(action));
      cursorSyncId = Math.max(cursorSyncId, action.syncId);
    }

    return {
      actions,
      hasMore,
      lastSyncId: cursorSyncId,
    };
  }

  /** Idempotently applies a delta batch and advances the local `lastSyncId` checkpoint. */
  applyDelta(batch: BoardSyncDeltaBatch): Readonly<{
    readonly applied: number;
    readonly lastSyncId: number;
    readonly rejected: number;
  }> {
    let applied = 0;
    let rejected = 0;
    for (const action of batch.actions) {
      if (action.syncId <= this.lastSyncId) continue;
      const res = this.applyMutation(action.mutation, {
        assignSyncId: action.syncId,
        timestamp: action.timestamp,
      });
      if (res.ok) {
        applied += 1;
      } else {
        rejected += 1;
      }
    }
    if (batch.lastSyncId > this.lastSyncId) {
      this.lastSyncId = batch.lastSyncId;
    }
    if (this.lastSyncId > this.localLogSyncId) {
      this.localLogSyncId = this.lastSyncId;
    }
    return { applied, lastSyncId: this.lastSyncId, rejected };
  }

  /** Exports a serializable local checkpoint (`lastSyncId` + LWW node table). */
  getCheckpoint(): BoardLwwCheckpoint {
    return {
      lamport: this.lamport,
      lastSyncId: this.lastSyncId,
      ...(this.localLogSyncId > this.lastSyncId
        ? { localLogSyncId: this.localLogSyncId }
        : {}),
      nodes: [...this.nodes.values()].map((n) => cloneValue(n)),
      version: 1,
    };
  }

  /** Restores graph state and `lastSyncId` from a persisted local checkpoint. */
  restoreCheckpoint(checkpoint: BoardLwwCheckpoint): void {
    if (!checkpoint || checkpoint.version !== 1) {
      throw new TypeError('Invalid BoardLwwCheckpoint payload.');
    }
    this.nodes.clear();
    this.actionLog.length = 0;
    for (const node of checkpoint.nodes) {
      const cloned = cloneValue(node);
      const normalized: BoardGraphNode = {
        ...cloned,
        syncGroupField: cloned.syncGroupField ?? {
          actorId: cloned.placement.actorId,
          lamport: cloned.placement.lamport,
          value: cloned.syncGroup,
        },
        typeField: cloned.typeField ?? {
          actorId: '',
          lamport: 0,
          value: cloned.type,
        },
      };
      this.nodes.set(normalized.id, normalized);
    }
    this.lamport = checkpoint.lamport;
    this.lastSyncId = checkpoint.lastSyncId;
    this.localLogSyncId = Math.max(
      checkpoint.lastSyncId,
      checkpoint.localLogSyncId ?? 0
    );
    this.notify();
  }
}

/**
 * Projects a live `BaseBoardPlugin` board root's shapes and frames into a
 * `BoardLwwGraphStore` using base-95 fractional paint order and parent-frame links.
 */
export function syncBoardRootToLwwStore(
  editor: Editor,
  boardRoot: string,
  store: BoardLwwGraphStore,
  options?: Readonly<{
    readonly actorId?: string;
    readonly syncGroup?: string;
  }>
): readonly BoardGraphMutationResult[] {
  const actorId = options?.actorId ?? 'local';
  const doc = valueOf(editor);
  const rootChildren =
    doc.roots && Object.hasOwn(doc.roots, boardRoot)
      ? doc.roots[boardRoot]
      : [];
  const elements = rootChildren.filter(isElementNode);
  const indices = generateBase95KeysBetween(null, null, elements.length);
  const results: BoardGraphMutationResult[] = [];

  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    const id = shapeIdOf(el);
    if (!id) continue;
    const parent =
      isBoardShapePlace(el.place) && 'frame' in el.place
        ? el.place.frame
        : null;
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(
      el as Readonly<Record<string, unknown>>
    )) {
      if (k === 'children' || k === 'id' || k === 'shapeId' || k === 'type') {
        continue;
      }
      props[k] = cloneValue(v);
    }
    results.push(
      store.applyMutation({
        actorId,
        deleted: false,
        id,
        lamport: store.nextLamport(),
        placement: { index: indices[i], parent },
        props,
        ...(options?.syncGroup !== undefined
          ? { syncGroup: options.syncGroup }
          : {}),
        type: el.type,
      })
    );
  }
  return results;
}
