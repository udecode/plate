import {
  type DocumentJSON,
  type EditorState,
  type ElementNode,
  isElementNode,
  type Ledger,
  type NodeJSON,
  type NodeKey,
  type Span,
  type Step,
} from '../core';
import { SUGGESTED } from '../core/ai-ports';
import { sameJson } from '../core/json';
import { recall } from '../core/recall';
import type { EditorLens } from '../lens';
import { type LensImage, lensImageOf, rootImageOf } from '../lens/image';
import { placedAt } from '../lens/moves';
import { isInlineFlowNode } from '../lens/text-mask';
import {
  arrivalRefusal,
  protectionOf,
  removalRefusal,
  stepRoot,
} from '../lens/write-check';
import { lensesIn } from './shown';

type Rows = readonly NodeJSON[];
export type Projection = ReturnType<Ledger['project']>;
export type Placed = ReturnType<Projection['toBase']>;
/** The gap next to a block that new blocks go into. */
export interface Gap {
  readonly key: NodeKey;
  readonly side: 'after' | 'before';
}
/** What a suggestion does to one block of the main part. */
type BlockOp = Readonly<{ before: NodeJSON; key: NodeKey }> &
  (
    | Readonly<{ kind: 'delete' }>
    | Readonly<{ kind: 'update'; after: ElementNode }>
    | (Readonly<{ kind: 'insert'; keys: readonly NodeKey[]; nodes: Rows }> &
        Pick<Gap, 'side'>)
  );
interface Entry {
  readonly id: string;
  readonly op: BlockOp;
  /** Ids that the suggestion brings in. */
  readonly fresh: readonly string[];
  readonly revision: number;
  /** The blocks before and after, where the place of the suggestion depends on them. */
  beside: readonly [NodeJSON | undefined, NodeJSON | undefined];
}
type Slots = Partial<Record<'after' | 'before' | 'self', Entry>>;
/**
 * The pending suggestions of a document that each change one block, so that a read does not have to work out the
 * document with all of them in it. It is brought up to date when somebody reads.
 */
export interface Overlay {
  readonly entries: Map<string, Entry>;
  readonly places: Map<NodeJSON, Slots>;
  rows: Rows;
  state: EditorState;
}

const overlays =
  /*#__PURE__*/
  new WeakMap<Ledger, Overlay>();

const rowsIn = ({ doc }: EditorState): Rows => doc.toJSON().children;
const keyAt = ({ doc }: EditorState, index: number): NodeKey | undefined =>
  placedAt(doc, [index], undefined)?.key;
const isSame = (a: NodeJSON | undefined, b: NodeJSON | undefined): boolean =>
  a === b || (typeof a?.id === 'string' && a.id === b?.id);

function idsIn(nodes: Rows, into = new Set<string>()): Set<string> {
  for (const { children, id } of nodes) {
    if (typeof id === 'string') into.add(id);
    if (children) idsIn(children, into);
  }
  return into;
}

/** Reads an edit as a change of one block. Null when it is more than that. */
function opOf(
  start: EditorState,
  next: EditorState,
  steps: readonly Step[],
  gap: Gap | undefined
): BlockOp | null {
  if (
    steps.some((step) =>
      step.kind === 'record'
        ? step.collection !== SUGGESTED
        : step.kind !== 'selection' && stepRoot(step) !== 'main'
    )
  ) {
    return null;
  }
  const was = rowsIn(start);
  const now = rowsIn(next);
  let from = 0;
  let to = was.length;
  let end = now.length;
  while (from < to && from < end && was[from] === now[from]) from += 1;
  while (to > from && end > from && was[to - 1] === now[end - 1]) {
    to -= 1;
    end -= 1;
  }
  if (to - from === 1 && end - from <= 1) {
    const before = was[from];
    const key = keyAt(start, from);
    if (!key) return null;
    if (end === from) {
      return next.doc.node(key) ? null : { before, key, kind: 'delete' };
    }
    const after = now[from];
    return isElementNode(after) &&
      before.id !== undefined &&
      after.id === before.id &&
      next.doc.node(key)?.value === after
      ? { after, before, key, kind: 'update' }
      : null;
  }
  if (from !== to || end === from || !gap) return null;
  const at = gap.side === 'after' ? from - 1 : from;
  const nodes = now.slice(from, end);
  const keys = nodes.map((_, i) => keyAt(next, from + i));
  return at in was &&
    keyAt(start, at) === gap.key &&
    keys.every((key) => key !== undefined)
    ? {
        before: was[at],
        key: gap.key,
        keys,
        kind: 'insert',
        nodes,
        side: gap.side,
      }
    : null;
}

const besideOf = (rows: Rows, index: number): Entry['beside'] => [
  rows[index - 1],
  rows[index + 1],
];
/** Whether new blocks could have come between a suggestion and what it is next to. */
function isBesideSame(
  { beside: [before, after], op }: Entry,
  next: Entry['beside']
): boolean {
  const side = op.kind === 'insert' ? op.side : null;
  return (
    op.kind === 'update' ||
    ((side === 'after' || isSame(before, next[0])) &&
      (side === 'before' || isSame(after, next[1])))
  );
}

function add(
  overlay: Overlay,
  id: string,
  op: BlockOp,
  revision: number
): boolean {
  const { entries, places, rows, state } = overlay;
  const at = rows.indexOf(op.before);
  if (at === -1 || rows.includes(op.before, at + 1)) return false;
  const slots = places.get(op.before) ?? {};
  const slot = op.kind === 'insert' ? op.side : 'self';
  if (slots[slot] || (op.kind !== 'insert' && slots.self)) return false;
  // One gap is after a block and before the next. Two suggestions in it have an order that only the ledger knows.
  const [before, after] = besideOf(rows, at);
  const across =
    slot === 'after' ? after : slot === 'before' ? before : undefined;
  if (across && places.get(across)?.[slot === 'after' ? 'before' : 'after']) {
    return false;
  }
  const known = idsIn([op.before]);
  const fresh = [
    ...idsIn(
      op.kind === 'insert' ? op.nodes : op.kind === 'update' ? [op.after] : []
    ),
  ].filter((each) => op.kind === 'insert' || !known.has(each));
  if (
    fresh.some(
      (each) =>
        state.doc.byId(each) ||
        [...entries.values()].some((entry) => entry.fresh.includes(each))
    )
  ) {
    return false;
  }
  const entry = { beside: besideOf(rows, at), fresh, id, op, revision };
  entries.set(id, entry);
  places.set(op.before, { ...slots, [slot]: entry });
  return true;
}
function remove({ entries, places }: Overlay, { id, op }: Entry): void {
  entries.delete(id);
  const { [op.kind === 'insert' ? op.side : 'self']: _, ...rest } =
    places.get(op.before) ?? {};
  if (Object.keys(rest).length) places.set(op.before, rest);
  else places.delete(op.before);
}

/** Takes the edits since the last read in. False when one of them met a suggestion. */
function follow(
  overlay: Overlay,
  state: EditorState,
  pending: ReadonlyMap<string, number>
): boolean {
  const { entries, places } = overlay;
  for (const entry of [...entries.values()]) {
    const revision = pending.get(entry.id);
    if (revision === undefined) remove(overlay, entry);
    else if (revision !== entry.revision) return false;
  }
  if (entries.size !== pending.size) return false;
  const rows = rowsIn(state);
  if (rows !== overlay.rows && entries.size) {
    let left = places.size;
    for (const [i, node] of rows.entries()) {
      const slots = places.get(node);
      if (!slots) continue;
      left -= 1;
      const beside = besideOf(rows, i);
      for (const entry of Object.values(slots)) {
        if (!isBesideSame(entry, beside)) return false;
        entry.beside = beside;
      }
    }
    if (left !== 0) return false;
    for (const { fresh } of entries.values()) {
      if (fresh.some((id) => state.doc.byId(id))) return false;
    }
  }
  overlay.rows = rows;
  overlay.state = state;
  return true;
}

/** What a suggestion touches in the document with it: the blocks that hold a piece of it, and those around them. */
export function keysOf(
  { doc }: Projection,
  { deleted, pieces }: Placed
): Set<NodeKey> {
  const keys = new Set<NodeKey>();
  const visit = (at: Span['anchor']) => {
    for (const { key } of doc.resolve(at)) keys.add(key);
  };
  for (const piece of pieces) {
    visit(piece.anchor);
    visit(piece.focus);
    for (const [key, , node] of doc.nodes(piece)) {
      if (isElementNode(node)) keys.add(key);
    }
  }
  for (const { at } of deleted) if (at) visit(at);
  return keys;
}
/** Whether a suggestion takes a stored block away. */
export const takesAway = ({ deleted }: Placed, node: NodeJSON): boolean =>
  deleted.some(({ slice }) =>
    slice.value.children.some(
      (each) =>
        each === node ||
        (node.id === undefined ? sameJson(each, node) : each.id === node.id)
    )
  );
/** Whether two documents differ in the main part only, and in what suggestions say about themselves. */
function isMainOnly(was: DocumentJSON, now: DocumentJSON): boolean {
  const restOf = ({ meta = {}, records, roots = {} }: DocumentJSON) => {
    const { [SUGGESTED]: _, ...others } = records ?? {};
    return { meta, others, roots };
  };
  return sameJson(restOf(was), restOf(now));
}
/** Reads the suggestions that are there already from the document with all of them. Null when one is more than a block. */
function adopt(
  state: EditorState,
  projection: Projection,
  pending: ReadonlyMap<string, number>
): Overlay | null {
  const { blocked, doc } = projection;
  const placed = [...projection.ranges].filter(([id]) => pending.has(id));
  if ([...blocked.keys()].length || placed.length !== pending.size) return null;
  if (!isMainOnly(state.doc.toJSON(), doc.toJSON())) return null;
  const now = { ...state, doc };
  const rows = rowsIn(state);
  const next = rowsIn(now);
  const overlay: Overlay = {
    entries: new Map(),
    places: new Map(),
    rows,
    state,
  };
  const owners = new Map<NodeKey, string[]>();
  for (const [id, range] of placed) {
    for (const key of keysOf(projection, range)) {
      const list = owners.get(key);
      if (list) list.push(id);
      else owners.set(key, [id]);
    }
  }
  const put = (ids: readonly string[] | undefined, op: BlockOp): boolean => {
    const [id] = ids ?? [];
    const revision = id === undefined ? undefined : pending.get(id);
    return (
      ids?.length === 1 &&
      id !== undefined &&
      revision !== undefined &&
      !overlay.entries.has(id) &&
      add(overlay, id, op, revision)
    );
  };
  let from = 0;
  // Once a block next to new ones is gone, only the ledger knows on which side of it they are.
  let last: 'gone' | 'new' | null = null;
  for (let at = 0; at < next.length || from < rows.length;) {
    const before = rows[from];
    const after = next[at];
    if (before !== undefined && before === after) {
      last = null;
      from += 1;
      at += 1;
      continue;
    }
    const key = before && keyAt(state, from);
    const own = after && keyAt(now, at);
    if (before && key && !doc.node(key)) {
      const ids = placed.flatMap(([id, range]) =>
        takesAway(range, before) ? [id] : []
      );
      if (last === 'new' || !put(ids, { before, key, kind: 'delete' })) {
        return null;
      }
      last = 'gone';
      from += 1;
    } else if (before && key && key === own) {
      if (
        !isElementNode(after) ||
        before.id === undefined ||
        before.id !== after.id ||
        !put(owners.get(key), { after, before, key, kind: 'update' })
      ) {
        return null;
      }
      last = null;
      from += 1;
      at += 1;
    } else if (own && !state.doc.node(own)) {
      // They are held by the block before them, or by the next one at the start.
      if (last) return null;
      const keys: NodeKey[] = [];
      const nodes: NodeJSON[] = [];
      const ids = owners.get(own);
      for (; at < next.length; at += 1) {
        const each = keyAt(now, at);
        if (!each || state.doc.node(each)) break;
        if (owners.get(each)?.join(',') !== ids?.join(',')) return null;
        keys.push(each);
        nodes.push(next[at]);
      }
      const side = from ? 'after' : 'before';
      const beside = from ? from - 1 : 0;
      const near = keyAt(state, beside);
      if (
        !near ||
        !put(ids, {
          before: rows[beside],
          key: near,
          keys,
          kind: 'insert',
          nodes,
          side,
        })
      ) {
        return null;
      }
      last = 'new';
    } else return null;
  }
  // They are in the order that the ledger has them in.
  for (const id of pending.keys()) {
    const entry = overlay.entries.get(id);
    if (!entry) return null;
    overlay.entries.delete(id);
    overlay.entries.set(id, entry);
  }
  const { rows: all } = patch(overlay, new Set());
  return all.length === next.length && all.every((node, i) => node === next[i])
    ? overlay
    : null;
}

const projections =
  /*#__PURE__*/
  new WeakMap<EditorState, Projection>();
/** The document with all suggestions, worked out once for each state. */
export function projectAll(ledger: Ledger, state: EditorState): Projection {
  return recall(projections, state, () => ledger.project({ kind: 'proposed' }));
}
/** The suggestions that wait, with how often each was added to. */
export function pendingIn(ledger: Ledger): ReadonlyMap<string, number> {
  const found = new Map<string, number>();
  for (const { changes, id, revision, status } of ledger.proposals()) {
    if (status === 'pending' && changes.length) found.set(id, revision);
  }
  return found;
}
/** The overlay of a document as it is now. Null while the suggestions are more than an overlay can hold. */
export function overlayOf(ledger: Ledger, state: EditorState): Overlay | null {
  const known = overlays.get(ledger);
  if (known?.state === state) return known;
  const pending = pendingIn(ledger);
  if (known && follow(known, state, pending)) return known;
  const next: Overlay | null = pending.size
    ? adopt(state, projectAll(ledger, state), pending)
    : {
        entries: new Map(),
        places: new Map(),
        rows: rowsIn(state),
        state,
      };
  if (next) overlays.set(ledger, next);
  else overlays.delete(ledger);
  return next;
}
/** Adds a suggestion that was just made from the document alone. */
export function hold(
  ledger: Ledger,
  [was, now]: readonly [was: EditorState, now: EditorState],
  id: string,
  [start, next]: readonly [start: EditorState, next: EditorState],
  steps: readonly Step[],
  gap: Gap | undefined
): void {
  const overlay = overlays.get(ledger);
  if (overlay?.state !== was) return;
  const op = opOf(start, next, steps, gap);
  const revision = op ? pendingIn(ledger).get(id) : undefined;
  if (op && revision !== undefined && add(overlay, id, op, revision)) {
    overlay.state = now;
  } else overlays.delete(ledger);
}

/** The blocks of the main part with suggestions in them. */
export interface Patched {
  readonly rows: Rows;
  /** The key of each block that a suggestion made or changed, and the stored index of the others. */
  readonly origins: ReadonlyArray<NodeKey | number>;
  /** What each suggestion touches: the stored index of its block and the indexes of what it shows. */
  readonly touched: ReadonlyMap<string, readonly [number, readonly number[]]>;
}
function patch(
  { places, rows }: Overlay,
  skipped: ReadonlySet<string>
): Patched {
  const out: NodeJSON[] = [];
  const origins: Array<NodeKey | number> = [];
  const touched = new Map<string, readonly [number, readonly number[]]>();
  const put = (entry: Entry | undefined, index: number): boolean => {
    if (!entry || skipped.has(entry.id)) return false;
    const { id, op } = entry;
    const from = out.length;
    if (op.kind === 'insert') {
      out.push(...op.nodes);
      origins.push(...op.keys);
    } else if (op.kind === 'update') {
      out.push(op.after);
      origins.push(op.key);
    }
    touched.set(id, [index, out.slice(from).map((_, i) => from + i)]);
    return true;
  };
  for (const [index, node] of rows.entries()) {
    const slots = places.get(node);
    put(slots?.before, index);
    if (!put(slots?.self, index)) {
      out.push(node);
      origins.push(index);
    }
    put(slots?.after, index);
  }
  return { origins, rows: out, touched };
}

/** The suggestions that a lens does not let in. Null when what it shows of the other blocks changes. */
function deniedBy(
  { entries }: Overlay,
  { origins, touched }: Patched,
  was: LensImage,
  now: LensImage
): ReadonlySet<string> | null {
  const denied = new Set<string>();
  for (const [id, [index, shown]] of touched) {
    const op = entries.get(id)?.op;
    if (
      !op ||
      (op.kind === 'update' && protectionOf(was, index)) ||
      (op.kind === 'delete' && removalRefusal(was, index)) ||
      shown.some((at) =>
        arrivalRefusal(
          now,
          at,
          'main',
          op.kind === 'update' ? op.before : undefined
        )
      )
    ) {
      denied.add(id);
    }
  }
  const before = rootImageOf(was, 'main').views;
  const after = rootImageOf(now, 'main').views;
  const isRestSame = origins.every(
    (origin, at) =>
      typeof origin !== 'number' || sameJson(before.get(origin), after.get(at))
  );
  return isRestSame ? denied : null;
}

/**
 * The document with the suggestions of an overlay in it, as a lens lets it be. Null when only the ledger can tell: a
 * suggestion leaves nothing, or changes what the lens shows elsewhere.
 */
export function patched(
  overlay: Overlay,
  lens: EditorLens | null
): (Patched & Readonly<{ image: LensImage | null }>) | null {
  const raw = overlay.state.doc.toJSON();
  // Text between blocks is masked in one piece with what is next to it.
  if (lens && (lens.blockParent || raw.children.some(isInlineFlowNode))) {
    return null;
  }
  const lenses = lens ? lensesIn(lens) : [];
  const bases = lenses.map((each) => lensImageOf(each, raw));
  const skipped = new Set<string>();
  for (let pass = 0; pass < 2; pass += 1) {
    const found = patch(overlay, skipped);
    if (!found.rows.length) return null;
    const next = { ...raw, children: found.rows };
    const images = lenses.map((each) => lensImageOf(each, next));
    const before = skipped.size;
    for (const [i, image] of images.entries()) {
      const denied = deniedBy(overlay, found, bases[i], image);
      if (!denied) return null;
      for (const id of denied) skipped.add(id);
    }
    if (skipped.size === before) return { ...found, image: images[0] ?? null };
  }
  return null;
}
