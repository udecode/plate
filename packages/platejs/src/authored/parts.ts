import {
  childBeside,
  elementOf,
  ends,
  isCollapsed,
  point,
  span,
  textblockAt,
  widthOf,
} from '../core/read';
import { selectionRoot } from '../core/tree-selection';
import {
  type Doc,
  type EditorState,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  type Point,
  type Receipt,
  type Span,
  type Step,
} from '../core/types';
import type { Proposal } from '../kernel/model';
import { sliceRange } from '../kernel/model/slice';
import {
  type AuthoredLedger,
  type Desk,
  isPending,
  proposalsOf,
} from './ledger';
import type { AuthoredPart } from './types';

/** The document as some suggestions would make it. */
export type Projection = ReturnType<AuthoredLedger['project']>;
/** A part with its place in the projection that it was read from. A deletion is a point there. */
interface PlacedPart extends AuthoredPart {
  readonly shown: Span;
}
export type Parts = ReadonlyMap<string, readonly PlacedPart[]>;
type Range = readonly [from: number, to: number];

const rangesOf = (spans: readonly Span[], root?: string): readonly Range[] =>
  spans
    .map(ends)
    .filter((each) => each.root === root && each.from < each.to)
    .map(({ from, to }): Range => [from, to])
    .sort((a, b) => a[0] - b[0]);
/** What some ranges in order leave out. */
function gapsIn(ranges: readonly Range[], size: number): readonly Range[] {
  const gaps: Range[] = [];
  let at = 0;
  for (const [from, to] of ranges) {
    if (from > at) gaps.push([at, from]);
    at = Math.max(at, to);
  }
  if (at < size) gaps.push([at, size]);
  return gaps;
}
/** The ranges without what the cuts cover, joined where they touch. Both are in order. */
function without(
  ranges: readonly Range[],
  cuts: readonly Range[]
): readonly Range[] {
  return joined(
    ranges.flatMap(([start, to]) => {
      const left: Range[] = [];
      let from = start;
      for (const cut of cuts) {
        if (cut[1] <= from) continue;
        if (cut[0] >= to) break;
        if (cut[0] > from) left.push([from, cut[0]]);
        [, from] = cut;
      }
      if (from < to) left.push([from, to]);
      return left;
    })
  );
}
function joined(ranges: readonly Range[]): readonly Range[] {
  const out: Range[] = [];
  for (const [from, to] of ranges) {
    const last = out.at(-1);
    if (last && from <= last[1]) {
      out[out.length - 1] = [last[0], Math.max(to, last[1])];
    } else out.push([from, to]);
  }
  return out;
}
/** How much of the ranges is before a position. */
const rankOf = (ranges: readonly Range[], pos: number): number =>
  ranges.reduce(
    (sum, [from, to]) => sum + Math.max(0, Math.min(to, pos) - from),
    0
  );
const isSameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((each) => b.includes(each));

/** Reads its content on the first use, because most parts are never on the page. */
function makePart(
  kind: AuthoredPart['kind'],
  base: Span,
  shown: Span,
  node: NodeKey | null,
  read: () => AuthoredPart['content']
): PlacedPart {
  let content: AuthoredPart['content'] | undefined;
  return {
    kind,
    base,
    shown,
    node,
    get content() {
      content ??= read();
      return content;
    },
  };
}
const moved = (part: PlacedPart, base: Span): PlacedPart =>
  makePart(part.kind, base, part.shown, part.node, () => part.content);

/**
 * Compares the document with a projection of it, by what became of each piece of content. Nothing is guessed from text:
 * what the projection has and the document has not is an insertion, and the other way around it is a deletion.
 */
export function partsIn(
  base: EditorState,
  view: Projection,
  proposals: ReadonlyMap<string, Proposal>
): Parts {
  const found = new Map<string, PlacedPart[]>();
  const add = (id: string, part: PlacedPart) => {
    const list = found.get(id);
    if (list) list.push(part);
    else found.set(id, [part]);
  };
  const after: EditorState = { ...base, doc: view.doc };
  const ranges = [...view.ranges];
  const owners = new Map<string, string>();
  const roots = new Set<string | undefined>();
  for (const [id, { pieces, deleted }] of ranges) {
    found.set(id, []);
    for (const { id: edit } of proposals.get(id)?.changes ?? []) {
      owners.set(edit, id);
    }
    for (const { anchor } of pieces) roots.add(anchor.root);
    for (const { at } of deleted) if (at) roots.add(at.root);
  }
  const has = (doc: Doc, root?: string) =>
    root === undefined || doc.roots().includes(root);
  for (const root of roots) {
    // A root that comes or goes as a whole has no place in the other document.
    if (!has(base.doc, root) || !has(view.doc, root)) continue;
    readRoot(root);
  }
  return found;

  function readRoot(root: string | undefined) {
    const at = (from: number, to = from) => span(from, to, root);
    const baseSize = base.doc.size(root);
    const viewSize = view.doc.size(root);
    const kept = rangesOf(view.toBase(at(0, viewSize)).pieces, root);
    const shown = rangesOf(view.fromBase(at(0, baseSize)).pieces, root);
    const added = gapsIn(shown, viewSize);

    const byOf = (range: Span) => {
      const [first, ...rest] = view.fromBase(range).deleted;
      const ids = [
        ...new Set((first?.by ?? []).flatMap((edit) => owners.get(edit) ?? [])),
      ];
      const isOne = rest.every(({ by }) => isSameSet(by, first?.by ?? []));
      return { ids, isOne, place: first?.at?.pos ?? 0 };
    };
    const remove = (from: number, to: number) => {
      const range = at(from, to);
      const { ids, isOne, place } = byOf(range);
      const middle = isOne ? null : middleOf(base.doc, from, to, root);
      if (middle !== null) {
        remove(from, middle);
        remove(middle, to);
        return;
      }
      for (const id of ids) {
        const last = found.get(id)?.at(-1);
        const isNext =
          last?.kind === 'delete' &&
          ends(last.base).root === root &&
          ends(last.base).to === from;
        const whole = isNext ? at(ends(last.base).from, to) : range;
        if (isNext) found.get(id)?.pop();
        add(
          id,
          makePart('delete', whole, at(place), wholeNode(base, whole), () =>
            sliceRange(base, whole)
          )
        );
      }
    };
    for (const [from, to] of gapsIn(kept, baseSize)) remove(from, to);

    /** Where the content before a gap is in the document. */
    const placeOf = (gap: number): number => {
      if (gap === 0) return 0;
      const [near = 0] = shown.findLast(([, to]) => to === gap) ?? [];
      const inner = view.doc.resolve(point(gap, root)).at(-1)?.start ?? 0;
      const from = Math.min(Math.max(near, inner), gap - 1);
      const last = view.toBase(at(from, gap)).pieces.at(-1);
      return last ? ends(last).to : 0;
    };
    for (const [id, { pieces }] of ranges) {
      const mine = rangesOf(pieces, root);
      for (const [from, to] of joined(without(mine, shown))) {
        const [gap = from] = added.find((each) => each[1] >= to) ?? [];
        const range = at(from, to);
        add(
          id,
          makePart(
            'insert',
            at(placeOf(gap)),
            range,
            wholeNode(after, range),
            () => sliceRange(after, range)
          )
        );
      }
      for (const [from, to] of without(mine, added)) {
        const place = view.toBase(at(from, to)).pieces[0];
        if (!place) continue;
        // One position with an element at it is its opening, and the end of an element says nothing on its own.
        let key: NodeKey | null = null;
        if (to - from === 1) {
          let hasText = false;
          for (const [nodeKey, p, n] of base.doc.nodes(place)) {
            if (isElementNode(n)) {
              if (p.pos === ends(place).from) {
                key = nodeKey;
                break;
              }
            } else {
              hasText = true;
            }
          }
          if (key === null && !hasText) continue;
        }
        const block = key && elementOf(base, key);
        const now = key && elementOf(after, key);
        const isMoved = rankOf(kept, ends(place).from) !== rankOf(shown, from);
        const seen = now ? at(now.at, now.end + 1) : at(from, to);
        if (
          block &&
          now &&
          block.node.type !== now.node.type &&
          base.schema.nodes[block.node.type]?.void &&
          base.schema.nodes[now.node.type]?.void
        ) {
          const baseSpan = at(block.at, block.end + 1);
          add(
            id,
            makePart('delete', baseSpan, at(from), key, () =>
              sliceRange(base, baseSpan)
            )
          );
          add(
            id,
            makePart('insert', at(block.at), seen, key, () =>
              sliceRange(after, seen)
            )
          );
          continue;
        }
        add(
          id,
          makePart(
            isMoved ? 'move' : 'format',
            block ? at(block.at, block.end + 1) : place,
            seen,
            key,
            () => sliceRange(after, seen)
          )
        );
      }
    }
  }
}
/** The element that a range covers from its start to its end, or null. */
function wholeNode(state: EditorState, range: Span): NodeKey | null {
  const { from, to, root } = ends(range);
  for (const [key, at, node] of state.doc.nodes(range)) {
    if (at.pos > from) return null;
    if (at.pos !== from || !isElementNode(node)) continue;
    const end = at.pos + widthOf(state, node);
    return end === to && at.root === root ? key : null;
  }
  return null;
}
/** A place near the middle of a range that is not inside of a letter, or null when there is none. */
function middleOf(
  doc: Doc,
  from: number,
  to: number,
  root: string | undefined
): number | null {
  const middle = (from + to) >> 1;
  for (const at of [middle, middle + 1]) {
    if (at <= from || at >= to) continue;
    try {
      doc.resolve(point(at, root));
      return at;
    } catch {
      // The place between the two halves of a letter is none.
    }
  }
  return null;
}

interface Kept {
  /** Tells whether the suggestion is the same as when its parts were read. Empty when they have to be read again. */
  readonly stamp: string;
  readonly parts: readonly PlacedPart[];
  /** Goes up when the parts are others, and not when they only moved. */
  readonly version: number;
  readonly isOutdated: boolean | null;
  /**
   * Roots that it takes away, with what it needs. None of its parts is in there, and what others write there makes it
   * outdated.
   */
  readonly gone: readonly string[];
}
const isSameContent = (
  a: readonly PlacedPart[],
  b: readonly PlacedPart[]
): boolean =>
  a.length === b.length &&
  a.every((part, at) => {
    const other = b[at];
    return (
      part.kind === other?.kind &&
      part.node === other.node &&
      JSON.stringify(part.content) === JSON.stringify(other.content)
    );
  });
function stampOf(
  { id, needs }: Proposal,
  proposals: ReadonlyMap<string, Proposal>
): string {
  return [id, ...needs]
    .map((each) => {
      const { status, changes = [] } = proposals.get(each) ?? {};
      return `${each} ${status} ${changes.map((edit) => edit.id).join(',')}`;
    })
    .join('\n');
}
interface PartsCache {
  /** The parts of all open suggestions, in the document as it is now. */
  read(): Parts;
  /** Another number each time a suggestion gets other parts. */
  versionOf(id: string): number;
  /** Whether the text that a suggestion is about has changed since. */
  isOutdated(id: string): boolean;
}
const caches =
  /*#__PURE__*/
  new WeakMap<Desk, PartsCache>();
/**
 * Keeps the parts of all suggestions. An edit to the document only moves them, and one that touches a suggestion makes
 * this read that suggestion again, and no other.
 */
export function partsOf(desk: Desk): PartsCache {
  const known = caches.get(desk);
  if (known) return known;
  const { session } = desk;
  let kept: Map<string, Kept> | null = null;
  let parts: Parts | null = null;
  /** The state that the positions belong to. */
  let on: EditorState | null = null;
  let isStale = true;
  let count = 0;
  const stale = (receipt: Receipt) => {
    if (!kept) return;
    const { before, after, change, changes } = receipt;
    const effects = changes.flatMap((each) => each.effects);
    // What an undo brings back can be content that suggestions had changed.
    const isTurn =
      /undo|redo/.test(change.origin) ||
      effects.some(({ key }) => key === 'switch');
    if (
      !changes.length ||
      before !== on ||
      (isTurn && before.doc !== after.doc)
    ) {
      kept = null;
      return;
    }
    on = after;
    if (change.origin !== 'user' || effects.length) isStale = true;
    if (before.doc === after.doc) return;
    const dirty = new Set(receipt.dirty);
    const isStructural = !isTyping(receipt);
    const steps = changes.flatMap((each) => each.steps);
    const isRecord = steps.some(({ kind }) => /record|meta/.test(kind));
    const touched = new Set(steps.map(rootOf));
    for (const [id, each] of kept) {
      if (!each.stamp) continue;
      const { parts: list } = each;
      // Nothing here follows a record, the place that a block goes to, or what is set on it.
      const isBlind =
        !list.length ||
        isRecord ||
        each.gone.some((root) => touched.has(root)) ||
        (isStructural &&
          (each.isOutdated !== false ||
            list.some(
              ({ kind, node }) => kind === 'move' || (node && dirty.has(node))
            )));
      const next = isBlind ? null : shifted(list, receipt, dirty, isStructural);
      if (next === null) isStale = true;
      if (next !== list) {
        parts = null;
        kept.set(id, next ? { ...each, parts: next } : { ...each, stamp: '' });
      }
    }
  };
  desk.onCommit.add(stale);
  const readAgain = (state: EditorState, before: typeof kept) => {
    const proposals = proposalsOf(desk);
    const next = new Map<string, Kept>();
    // An accept takes what a suggestion needs along, so that has to be as it was too.
    const isFresh = (id: string) => before?.get(id)?.stamp !== '';
    for (const [id, proposal] of proposals) {
      if (!isPending(proposal)) continue;
      const last = before?.get(id);
      const stamp = stampOf(proposal, proposals);
      if (last?.stamp === stamp && proposal.needs.every(isFresh)) {
        next.set(id, last);
        continue;
      }
      // Each one by itself, so that what it says about its places does not depend on the others.
      const view = desk.ledger.project({ kind: 'proposed', ids: [id] });
      const list = partsIn(state, view, proposals).get(id) ?? [];
      const { isOutdated = null } = view;
      const left = new Set(view.doc.roots());
      const gone = state.doc.roots().filter((root) => !left.has(root));
      const isSame =
        last?.isOutdated === isOutdated && isSameContent(last.parts, list);
      if (!isSame) count += 1;
      next.set(id, {
        stamp,
        parts: list,
        version: isSame ? last.version : count,
        isOutdated,
        gone,
      });
    }
    return next;
  };
  const cache: PartsCache = {
    read() {
      const { state } = session;
      if (!kept || on !== state || isStale) {
        kept = readAgain(state, on === state ? kept : null);
        on = state;
        isStale = false;
        parts = null;
      }
      parts ??= new Map([...kept].map(([id, each]) => [id, each.parts]));
      return parts;
    },
    versionOf(id) {
      cache.read();
      return kept?.get(id)?.version ?? 0;
    },
    isOutdated(id) {
      cache.read();
      return !!kept?.get(id)?.isOutdated;
    },
  };
  caches.set(desk, cache);
  return cache;
}
/** The root that a step is about. */
function rootOf(step: Step): string | undefined {
  if (step.kind === 'root') return step.name;
  if ('range' in step) return selectionRoot(step.range);
  return 'at' in step ? step.at.root : undefined;
}
/** Whether a commit only typed or deleted text in one block, or did not touch the text at all. */
function isTyping({ before, changes }: Receipt): boolean {
  const steps = changes.flatMap((each) => each.steps);
  return steps.every((step) => {
    if (step.kind !== 'replace') {
      return /mark|record|selection|meta/.test(step.kind);
    }
    const { insert, range } = step;
    if (!insert.value.children.every(isTextNode)) return false;
    if (isCollapsed(range)) return true;
    // Later steps, and those of a suggestion on top of others, count positions in a document that is not at hand.
    if (steps.length > 1 || /remote|review/.test(changes[0]?.origin ?? '')) {
      return false;
    }
    const [a, b] = [range.anchor, range.focus].map(
      (at) => textblockAt(before, at)?.key
    );
    return a !== undefined && a === b;
  });
}
/** The node on the other side of the edge of a block, or null for a place that is not at an edge. */
function beside(state: EditorState, at: Point, side: -1 | 1): NodeJSON | null {
  const block = textblockAt(state, at);
  if (block && (side < 0 ? at.pos > block.start : at.pos < block.end)) {
    return null;
  }
  const edge = side < 0 ? block?.at : block && block.end + 1;
  return childBeside(state, point(edge ?? at.pos, at.root), side)?.node ?? null;
}
const doTouch = (list: readonly PlacedPart[]): boolean => {
  const [a, b] = list.slice(-2);
  return !!a && !!b && ends(a.base).to === ends(b.base).from;
};
/** The parts after an edit that did not touch them, or null when it did. */
function shifted(
  list: readonly PlacedPart[],
  receipt: Receipt,
  dirty: ReadonlySet<NodeKey>,
  isStructural: boolean
): readonly PlacedPart[] | null {
  const { before, after } = receipt;
  const isIn = (at: Point) =>
    after.doc.resolve(at).some(({ key }) => dirty.has(key));
  // A place in deleted text maps to where that text was, which can be another block.
  const isElsewhere = (was: Point, now: Point) =>
    textblockAt(before, was)?.key !== textblockAt(after, now)?.key;
  const isBeside = (was: Span, now: Span) =>
    isElsewhere(was.anchor, now.anchor) ||
    beside(before, was.anchor, -1) !== beside(after, now.anchor, -1) ||
    beside(before, was.focus, 1) !== beside(after, now.focus, 1);
  let isSame = true;
  const next: PlacedPart[] = [];
  for (const part of list) {
    const { base } = part;
    const from = ends(base);
    // Both sides of a point have to stay together. Something new between them can be on either side of the insertion.
    const places = isCollapsed(base)
      ? ([-1, 1] as const).map((assoc) =>
          receipt.map({ ...base.anchor, assoc })
        )
      : [receipt.map(base)];
    const pieces = places.flatMap((place) => place.pieces);
    const [piece] = pieces;
    if (!piece || pieces.length !== places.length) return null;
    if (places.some(({ deleted }) => deleted.length)) return null;
    const to = ends(piece);
    if (to.to - to.from !== from.to - from.from) return null;
    if (pieces.some((each) => ends(each).from !== to.from)) return null;
    if (
      part.kind === 'delete' &&
      list.some((other) => {
        if (other.kind !== 'insert') return false;
        const oe = ends(other.base);
        return (
          oe.root === from.root &&
          oe.from >= from.from - 2 &&
          oe.from <= from.to + 2
        );
      })
    ) {
      const touchesEdge = [base.anchor, base.focus].some((edge) => {
        const left = receipt.map({ ...edge, assoc: -1 }).pieces[0];
        const right = receipt.map({ ...edge, assoc: 1 }).pieces[0];
        return !left || !right || ends(left).from !== ends(right).from;
      });
      if (touchesEdge) return null;
    }
    if (isIn(piece.anchor) || isIn(piece.focus)) return null;
    if (isStructural && isBeside(base, piece)) return null;
    if (to.from === from.from) next.push(part);
    else {
      isSame = false;
      next.push(moved(part, piece));
    }
    // Two deletions become one when what was between them goes.
    if (doTouch(next) && !doTouch(list.slice(0, next.length))) return null;
  }
  return isSame ? list : next;
}
