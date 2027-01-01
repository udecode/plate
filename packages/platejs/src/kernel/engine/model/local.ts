import type { Indexed, Locations, Place, Segment } from './anchor';
import type { Draft } from './author';
import { writeOn } from './bridge';
import { refuse } from './canonical';
import type { Home } from './core';
import {
  type Doc,
  type Piece,
  addPieces,
  elementsIn,
  frameAt,
  isName,
  isShell,
  isTextPiece,
  piecesSize,
  rootOf,
  slicePieces,
  sliceTree,
  withKey,
} from './doc';
import {
  type Edit,
  applyEdits,
  changedRanges,
  inOrder,
  mapEdits,
  withAttrs,
} from './edit';
import { neededEdits } from './fit';
import { must } from './loom-helpers';
import {
  type Token,
  type TokenRun,
  addRun,
  foldWrites,
  partsOf,
  isShallow,
} from './op';
import { type Schema, named, checkContent } from './schema';
import type { LocalChange } from './session';
import type { Step } from './state';
import {
  type ElementJSON,
  type TextJSON,
  type Tree,
  adopt,
  childBy,
  isText,
  toArray,
  treeOf,
} from './tree';

// Each run names consecutive UTF-16 units and structural boundaries. Moving a
// sibling moves the run. Deleting it leaves a gap for earlier bookmarks.
function run(writer: string, at: number, size: number): Segment {
  return { writer, at, size, shown: true, hidden: null, gone: [] };
}

/** Parts of a weave by who wrote them, in the order of their numbers. */
export class ByWriter {
  readonly #lists = new Map<string, Array<[index: number, part: Segment]>>();
  constructor(
    parts: readonly Segment[],
    filter: (part: Segment) => boolean = () => true
  ) {
    for (const [index, part] of parts.entries()) {
      if (!filter(part)) continue;
      const list = this.#lists.get(part.writer);
      if (list) list.push([index, part]);
      else this.#lists.set(part.writer, [[index, part]]);
    }
    for (const list of this.#lists.values()) {
      list.sort((a, b) => a[1].at - b[1].at);
    }
  }
  /** Those that have something of a run. */
  in({ writer, at, size }: Pick<Segment, 'writer' | 'at' | 'size'>) {
    const list = this.#lists.get(writer) ?? [];
    let [low, high] = [0, list.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      const part = must(list[middle])[1];
      if (part.at + part.size > at) high = middle;
      else low = middle + 1;
    }
    while (high < list.length && must(list[high])[1].at < at + size) high += 1;
    return list.slice(low, high);
  }
}

/** The list that was last searched by writer, and its index. An index for each frame would outweigh the frames. */
let searched: { parts: readonly Segment[]; index: ByWriter } | undefined;

/** The parts of a list in order, with an index by position. */
class Runs implements LocalRuns {
  readonly spans = this;
  readonly parts: readonly Segment[];
  /** Where each part starts, and where the last one ends. */
  readonly #starts: number[] = [0];
  constructor(parts: readonly Segment[]) {
    this.parts = parts;
    let end = 0;
    for (const { shown, size } of parts) {
      this.#starts.push((end += shown ? size : 0));
    }
  }
  with(parts: readonly Segment[]) {
    return new Runs(parts);
  }
  *places(from = 0): Generator<Place> {
    for (let i = from; i < this.parts.length; i += 1) {
      yield { start: must(this.#starts[i]), value: must(this.parts[i]) };
    }
  }
  /** The index of the shown part that has a position, or the number of parts. */
  #indexAt(pos: number) {
    const starts = this.#starts;
    let [low, high] = [0, starts.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (must(starts[middle]) > pos) high = middle;
      else low = middle + 1;
    }
    return low - 1;
  }
  at(pos: number): Place | null {
    const from = pos < 0 ? Infinity : this.#indexAt(pos);
    return this.places(from).next().value ?? null;
  }
  tokenAt(pos: number): Token | null {
    const entry = this.at(pos);
    return entry && [entry.value.writer, entry.value.at + pos - entry.start];
  }
  positionOf([writer, n]: Token) {
    const [place] = this.within([writer, n, 1]);
    if (!place) return null;
    const { start, value: v } = place;
    return { shown: v.shown, pos: v.shown ? start + n - v.at : start };
  }
  runsIn(from: number, to: number) {
    const out: TokenRun[] = [];
    for (const { start, value: v } of this.places(this.#indexAt(from))) {
      if (start >= to) break;
      const a = Math.max(0, from - start);
      if (v.shown && a < v.size) {
        addRun(out, [v.writer, v.at + a, Math.min(v.size, to - start) - a]);
      }
    }
    return out;
  }
  within([writer, at, size]: TokenRun): Place[] {
    const { parts } = this;
    if (searched?.parts !== parts) {
      searched = { parts, index: new ByWriter(parts) };
    }
    return searched.index
      .in({ writer, at, size })
      .map(([i, value]) => ({ start: must(this.#starts[i]), value }));
  }
  /** Takes deletions under one name as part of those under another. */
  renamed(from: string, to: string) {
    const next: Segment[] = [];
    for (const part of this.parts) {
      const gone = part.gone.map((name) => (name === from ? to : name));
      const prev = next.at(-1);
      if (
        prev?.hidden &&
        part.hidden &&
        prev.writer === part.writer &&
        prev.at + prev.size === part.at &&
        [prev.gone, gone].every(
          (names) => names.length === 1 && names[0] === to
        )
      ) {
        const hidden = [...prev.hidden];
        addPieces(hidden, part.hidden);
        next[next.length - 1] = {
          ...prev,
          size: prev.size + part.size,
          hidden,
        };
      } else next.push({ ...part, gone });
    }
    return this.with(next);
  }
  /** These runs, with what only `other` has. That stays hidden, behind what it follows there. */
  keeping(other: LocalRuns, tree: Tree, name: string) {
    const known = new ByWriter(this.parts);
    const more = new Map<number, Array<[offset: number, part: Segment]>>();
    let behind = -1;
    let offset = 0;
    for (const { start, value: v } of other.places()) {
      const end = v.at + v.size;
      let { at } = v;
      const add = (stop: number) => {
        if (stop <= at) return;
        const [from, to] = [at - v.at, stop - v.at];
        const part = {
          ...v,
          at,
          size: stop - at,
          shown: false,
          gone: v.shown ? [name] : v.gone,
          hidden: v.shown
            ? sliceTree(tree, start + from, start + to)
            : slicePieces(must(v.hidden), from, to),
        };
        const parts = more.get(behind);
        if (parts) parts.push([offset, part]);
        else more.set(behind, [[offset, part]]);
      };
      for (const [index, part] of known.in(v)) {
        add(part.at);
        at = Math.min(end, part.at + part.size);
        behind = index;
        offset = at - part.at;
      }
      add(end);
    }
    if (!more.size) return this;
    const parts = (more.get(-1) ?? []).map(([, part]) => part);
    for (const [index, part] of this.parts.entries()) {
      let from = 0;
      const cut = (to: number) => {
        if (from === to) return;
        const hidden = part.hidden && slicePieces(part.hidden, from, to);
        parts.push({ ...part, at: part.at + from, size: to - from, hidden });
        from = to;
      };
      // A move in the other runs can turn the order around.
      const extras = (more.get(index) ?? []).sort(([a], [b]) => a - b);
      for (const [to, extra] of extras) {
        cut(to);
        parts.push(extra);
      }
      cut(part.size);
    }
    return this.with(parts);
  }
  edit(
    tree: Tree,
    edits: readonly Edit[],
    id: string,
    make: (pieces: readonly Piece[]) => Segment
  ) {
    if (edits.every((e) => e.attrs)) return this;
    // Both lists are in order, so one walk does all edits.
    const { parts } = this;
    const out: Segment[] = [];
    let [i, used, pos] = [0, 0, 0];
    /** Goes on to a place, and with `past` over what was removed there. */
    const walk = (
      to: number,
      each: (part: Segment, at: number) => void,
      past = false
    ) => {
      while (i < parts.length) {
        const part = must(parts[i]);
        const { shown } = part;
        if (pos === to && (shown || !past)) return;
        const size = shown ? Math.min(part.size - used, to - pos) : part.size;
        const isWhole = size === part.size;
        each(isWhole ? part : { ...part, at: part.at + used, size }, pos);
        if (shown) pos += size;
        used += size;
        if (used < part.size) return;
        [i, used] = [i + 1, 0];
      }
    };
    const keep = (part: Segment) => out.push(part);
    // What moves takes along what was removed from inside it.
    const moved = new Map<number, Segment[]>();
    for (const { from, size } of edits.flatMap((e) => e.taken ?? [])) {
      const own: Segment[] = [];
      [i, used] = [this.#indexAt(from), 0];
      pos = must(this.#starts[i]);
      walk(from, () => {});
      walk(from + size, (part) => own.push(part));
      moved.set(from, own);
    }
    [i, used, pos] = [0, 0, 0];
    for (const { from, to, insert, attrs, taken } of edits) {
      if (attrs) continue;
      // What replaces a node goes where the node was, after anything removed before it.
      walk(from, keep, from < to);
      let end = out.length;
      if (from === to) while (end && !must(out[end - 1]).shown) end -= 1;
      const put = taken
        ? taken.flatMap((t) => must(moved.get(t.from)))
        : insert?.length
          ? [make(insert)]
          : [];
      out.splice(end, 0, ...put);
      const isMoved = from < to && moved.has(from);
      walk(to, (old, at) => {
        if (isMoved) return;
        out.push(
          old.shown
            ? {
                ...old,
                shown: false,
                hidden: sliceTree(tree, at, at + old.size),
                gone: [id],
              }
            : old
        );
      });
    }
    walk(Infinity, keep);
    const next: Segment[] = [];
    for (const part of out) {
      const prev = next.at(-1);
      if (
        prev?.shown &&
        part.shown &&
        prev.writer === part.writer &&
        prev.at + prev.size === part.at
      ) {
        next[next.length - 1] = { ...prev, size: prev.size + part.size };
      } else next.push(part);
    }
    return this.with(next);
  }
}

/** Edits that made the document valid again, on the frame they apply to. */
export interface Repaired {
  readonly root: string;
  readonly edits: readonly Edit[];
  readonly was: Local;
  readonly now: Local;
}
interface LocalRuns extends Locations {
  readonly parts: readonly Segment[];
  with(parts: readonly Segment[]): LocalRuns;
  places(from?: number): Generator<Place>;
  renamed(from: string, to: string): LocalRuns;
  keeping(other: LocalRuns, tree: Tree, name: string): LocalRuns;
  edit(
    tree: Tree,
    edits: readonly Edit[],
    id: string,
    make: (pieces: readonly Piece[]) => Segment
  ): LocalRuns;
}
/** Edits in a row. A history keeps the frame before the first one, and makes the others again when an undo needs them. */
export interface Run {
  readonly base: Local;
  readonly changes: LocalChange[];
}
/** What frames that read the same have in common. A history notes here after how many edits of which run they come. */
export interface Stamp {
  run?: Run;
  at?: number;
}
export interface Local extends Indexed {
  readonly stamp: Stamp;
  readonly lines: Readonly<
    Record<string, { weave: LocalRuns; tree: Tree; gone?: string }>
  >;
  readonly added: ReadonlyMap<string, Home>;
  readonly seed: Doc;
  begin(
    id: string
  ): ReturnType<
    typeof writeOn<
      Local,
      { frame: Local; size: number; op: null; repairs: readonly Repaired[] }
    >
  >;
}

export function local(schema: Schema, doc: Doc): Local {
  checkContent(schema, doc);
  const writerOf = (root: string) => (root === 'main' ? '@' : `@${root}`);
  /** Where the elements of each root are. One object for each element would take longer than the rest of this. */
  const names = new Map<string, Map<string, number>>();
  const lines = Object.fromEntries(
    Object.entries(doc.roots).map(([root, tree]) => {
      names.set(root, new Map(elementsIn(toArray(tree))));
      const weave = new Runs([run(writerOf(root), 0, tree.size)]);
      return [root, { tree, weave }];
    })
  );
  return {
    doc,
    seed: doc,
    stamp: {},
    schema,
    lines,
    order: 0,
    added: new Map(),
    begin(id) {
      return draftOn(this, id);
    },
    find(id) {
      let home = this.added.get(id);
      if (home) return home;
      for (const [root, ids] of names) {
        const n = ids.get(id);
        if (n !== undefined) home = { root, token: [writerOf(root), n] };
      }
      return home;
    },
    removal(root) {
      return [this.lines[root]?.gone ?? 'settled'];
    },
  };
}

/** A saved Plate document may hold text beside its top blocks. Only a shared room gathers it into one. */
const holdsText = (schema: Schema, node: ElementJSON | null): boolean =>
  node ? schema.isTextblock(node) : schema.types.has('*');

function draftOn(base: Local, id: string) {
  const [writer, clock] = partsOf(id);
  const { schema } = base;
  let frame = base;
  let count = 0;
  let repair = false;
  const dirty = new Map<string, Array<readonly [from: number, to: number]>>();
  const reused: Home[] = [];
  /** The homes that this draft added to, once it has made something. */
  let added: Map<string, Home> | undefined;
  function make(root: string, pieces: readonly Piece[]) {
    const start = clock + count;
    const size = piecesSize(pieces);
    count += size;
    const made = elementsIn(pieces, start);
    let isShared = frame.added === added;
    for (const [key] of made) {
      if (!key || key.startsWith('~')) refuse('bad-node');
      const home = frame.find(key);
      if (!home) continue;
      isShared = false;
      if (schema.partialIds) continue;
      if (!schema.types.has('*')) refuse('duplicate-id');
      reused.push(home);
    }
    // New names go in the map of the frames before, which have no place for them. One that is taken again needs a copy.
    if (made.length && !isShared) {
      frame = { ...frame, added: (added = new Map(frame.added)) };
    }
    for (const [key, at] of made) {
      added?.set(key, { root, token: [writer, at] });
    }
    return run(writer, start, size);
  }
  function put(root: string, tree: Tree, weave: LocalRuns) {
    frame = {
      ...frame,
      lines: { ...frame.lines, [root]: { tree, weave } },
      doc: { ...frame.doc, roots: withKey(frame.doc.roots, root, tree) },
    };
  }
  function apply(root: string, all: readonly Edit[]) {
    const edits = all.filter((e) => e.from < e.to || e.insert?.length);
    if (!edits.length) return;
    const tree = rootOf(frame.doc, root);
    const { weave: was } = must(frame.lines[root]);
    const weave = was.edit(tree, edits, id, (pieces) => make(root, pieces));
    const next = applyEdits(tree, edits);
    let ranges = dirty.get(root) ?? [];
    // Marks and properties move nothing.
    if (weave !== was) {
      ranges = ranges.map(([a, b]) => [
        mapEdits(edits, a, -1),
        mapEdits(edits, b, 1),
      ]);
    }
    ranges.push(...changedRanges(edits));
    dirty.set(root, ranges);
    put(root, next, weave);
  }
  function step(input: Step, root: string, fit: boolean) {
    repair ||= fit;
    const { doc, lines } = frame;
    if ('record' in input) {
      frame = {
        ...frame,
        doc: {
          ...doc,
          records: withKey(doc.records, input.record, input.value ?? undefined),
        },
      };
    } else if ('root' in input) {
      const { children } = input;
      if (Boolean(lines[root]) === Boolean(children)) refuse('duplicate-id');
      const tree = children ? treeOf(children.map(adopt)) : undefined;
      const line = tree
        ? { tree, weave: new Runs([make(root, must(children))]) }
        : { ...must(lines[root]), gone: id };
      frame = {
        ...frame,
        lines: { ...lines, [root]: line },
        doc: { ...doc, roots: withKey(doc.roots, root, tree) },
      };
      if (tree) dirty.set(root, [[0, tree.size]]);
    } else if ('dest' in input) {
      const { from, to, dest } = input;
      const tree = rootOf(doc, root);
      const a = frameAt(tree, from);
      const b = frameAt(tree, to);
      const c = frameAt(tree, dest);
      if (
        from >= to ||
        (dest >= from && dest <= to) ||
        a.start !== b.start ||
        a.childStart !== from ||
        b.childStart !== to ||
        c.childStart !== dest ||
        (!schema.types.has('*') &&
          (schema.isTextblock(a.node) || schema.isTextblock(c.node)))
      ) {
        refuse('invalid-point');
      }
      apply(
        root,
        inOrder([
          { from, to },
          {
            from: dest,
            to: dest,
            insert: sliceTree(tree, from, to),
            taken: [{ from, at: 0, size: to - from }],
          },
        ])
      );
    } else if (Array.isArray(input)) {
      const tree = rootOf(doc, root);
      const inked: Edit[] = [];
      const checked: Array<readonly [from: number, to: number]> = [];
      let isInked = false;
      const edits = (input as readonly Draft[]).flatMap((draft) => {
        const { from, to, attrs, insert, writes } = draft;
        if (to > tree.size || from > to) refuse('invalid-point');
        if (!isShallow([attrs, insert, writes])) refuse('bad-node');
        const here = frameAt(tree, from);
        if (writes) {
          if (!holdsText(schema, here.node)) refuse('invalid-point');
          const ink = (piece: Piece) => {
            if (isShell(piece)) refuse('invalid-point');
            if (!isTextPiece(piece)) return piece;
            const text = piece as TextJSON;
            const marks: Record<string, unknown> = {};
            for (const [key, write] of Object.entries(writes)) {
              if (!schema.marks['*'] && !Object.hasOwn(schema.marks, key)) {
                refuse('unknown-mark');
              }
              marks[key] = foldWrites(text[key], [write]);
            }
            isInked = true;
            return withAttrs(text, marks);
          };
          if (from < to) {
            inked.push({ from, to, ink });
            if (
              !(schema.matchOf(here.node).loop & 1n) ||
              (here.node !== null && schema.isGoverned(here.node.type))
            ) {
              checked.push([from, to]);
            }
          }
          return [];
        }
        if (attrs) {
          if (
            !Object.keys(attrs).every(isName) ||
            'children' in attrs ||
            'id' in attrs ||
            'text' in attrs
          ) {
            refuse('bad-node');
          }
          if (here.index === here.content.count || here.childStart !== from) {
            refuse('invalid-point');
          }
          const { node } = childBy(here.content, here.index);
          if (isText(node)) refuse('invalid-point');
          if ('type' in attrs) {
            const spec = (
              schema.types.get(String(attrs.type)) ?? schema.types.get('*')
            )?.spec;
            if (!spec) refuse('unknown-type');
            if (
              (spec.content === undefined) !==
              (node.children === undefined)
            ) {
              refuse('bad-node');
            }
          }
        }
        if (insert?.some(isTextPiece) && !holdsText(schema, here.node)) {
          refuse('text-outside-block');
        }
        return [draft];
      });
      const next = applyEdits(tree, inOrder(inked));
      // Looping text grammars stay valid when marks split or join leaves; stricter ones still validate.
      if (isInked) {
        if (checked.length) {
          const ranges = dirty.get(root) ?? [];
          ranges.push(...checked);
          dirty.set(root, ranges);
        }
        put(root, next, must(lines[root]).weave);
      }
      apply(root, inOrder(edits));
    }
    return frame;
  }
  return writeOn(base, id, {
    step,
    finish() {
      const { lines } = frame;
      if (reused.some((h) => lines[h.root]?.weave.positionOf(h.token)?.shown)) {
        refuse('duplicate-id');
      }
      let n = 0;
      const repairs: Repaired[] = [];
      for (const root of dirty.keys()) {
        for (let pass = 0; ; pass++) {
          if (!Object.hasOwn(frame.doc.roots, root)) break;
          const tree = rootOf(frame.doc, root);
          const ranges = must(dirty.get(root)).sort((a, b) => a[0] - b[0]);
          const fixes = neededEdits(schema, tree, ranges, {
            isKept: () => false,
            isRevived: () => false,
          });
          if (!fixes.length) break;
          if (!repair) refuse('illegal-content');
          if (pass >= 31) refuse('nonterminating-repair');
          const was = frame;
          const edits = named(schema, fixes, () => {
            const v = n;
            n += 1;
            return `${id}.~${v}`;
          });
          apply(root, edits);
          repairs.push({ root, edits, was, now: frame });
        }
      }
      const size = frame === base ? 0 : Math.max(1, count);
      return {
        frame: size ? { ...frame, order: base.order + 1, stamp: {} } : base,
        size,
        op: null,
        repairs,
      };
    },
  });
}
