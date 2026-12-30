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
  isOpen,
  isClose,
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
} from './edit';
import { neededEdits, type Ranges } from './fit';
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
import type { Step } from './state';
import {
  type ElementJSON,
  type Tree,
  adopt,
  childBy,
  isText,
  sizeOf,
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
  *in({ writer, at, size }: Pick<Segment, 'writer' | 'at' | 'size'>) {
    const list = this.#lists.get(writer) ?? [];
    let [low, high] = [0, list.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      const part = must(list[middle])[1];
      if (part.at + part.size > at) high = middle;
      else low = middle + 1;
    }
    for (const entry of list.slice(low)) {
      if (entry[1].at >= at + size) return;
      yield entry;
    }
  }
}

class Runs implements Locations {
  readonly spans = this;
  readonly parts: readonly Segment[];
  constructor(parts: readonly Segment[]) {
    this.parts = parts;
  }
  with(parts: readonly Segment[]) {
    return new Runs(parts);
  }
  *places(): Generator<Place> {
    let start = 0;
    for (const value of this.parts) {
      yield { start, value };
      if (value.shown) start += value.size;
    }
  }
  at(pos: number) {
    if (pos >= 0) {
      for (const entry of this.places()) {
        if (entry.value.shown && pos < entry.start + entry.value.size) {
          return entry;
        }
      }
    }
    return null;
  }
  tokenAt(pos: number): Token | null {
    const entry = this.at(pos);
    return entry && [entry.value.writer, entry.value.at + pos - entry.start];
  }
  positionOf([writer, n]: Token) {
    for (const { start, value: v } of this.places()) {
      if (v.writer === writer && n >= v.at && n < v.at + v.size) {
        return { shown: v.shown, pos: v.shown ? start + n - v.at : start };
      }
    }
    return null;
  }
  runsIn(from: number, to: number) {
    const out: TokenRun[] = [];
    for (const { start, value: v } of this.places()) {
      if (start >= to) break;
      const a = Math.max(0, from - start);
      if (v.shown && a < v.size) {
        addRun(out, [v.writer, v.at + a, Math.min(v.size, to - start) - a]);
      }
    }
    return out;
  }
  *within([writer, at, size]: TokenRun) {
    const found: Place[] = [];
    for (const place of this.places()) {
      const v = place.value;
      if (v.writer === writer && v.at < at + size && v.at + v.size > at) {
        found.push(place);
      }
    }
    yield* found.sort((a, b) => a.value.at - b.value.at);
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
  keeping(other: Runs, tree: Tree, name: string) {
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
      for (const [to, extra] of more.get(index) ?? []) {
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
    const parts = [...this.parts];
    function split(position: number) {
      let pos = position;
      let i = 0;
      for (const value of parts) {
        if (!pos) break;
        if (value.shown) {
          if (pos < value.size) {
            parts.splice(
              i,
              1,
              { ...value, size: pos },
              { ...value, at: value.at + pos, size: value.size - pos }
            );
            return i + 1;
          }
          pos -= value.size;
        }
        i += 1;
      }
      return i;
    }
    const partsIn = (from: number, to: number): [number, number] => {
      let a = split(from);
      const b = split(to);
      if (from < to) while (!must(parts[a]).shown) a += 1;
      return [a, b];
    };
    // What moves takes along what was removed from inside it.
    const moved = new Map<number, Segment[]>();
    for (const { from, size } of edits.flatMap((e) => e.taken ?? [])) {
      moved.set(from, parts.slice(...partsIn(from, from + size)));
    }
    let shift = 0;
    for (const { from, to, insert, attrs, taken } of edits) {
      if (attrs) continue;
      // What replaces a node goes where the node was, after anything removed before it.
      const [a, b] = partsIn(from + shift, to + shift);
      const put: Segment[] = [];
      if (taken) for (const t of taken) put.push(...must(moved.get(t.from)));
      else if (insert?.length) put.push(make(insert));
      let at = from;
      for (const old of moved.has(from) && from < to ? [] : parts.slice(a, b)) {
        if (!old.shown) put.push(old);
        else {
          put.push({
            ...old,
            shown: false,
            hidden: sliceTree(tree, at, at + old.size),
            gone: [id],
          });
          at += old.size;
        }
      }
      parts.splice(a, b - a, ...put);
      shift += piecesSize(insert ?? []) - (to - from);
    }
    const next: Segment[] = [];
    for (const part of parts) {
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
export interface Local extends Indexed {
  readonly lines: Readonly<
    Record<string, { weave: Runs; tree: Tree; gone?: string }>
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
  /** The document as it was before any change. */
  open(doc: Doc): Local;
}

export function local(schema: Schema, doc: Doc): Local {
  checkContent(schema, doc);
  const names = new Map<string, Home>();
  const lines = Object.fromEntries(
    Object.entries(doc.roots).map(([root, tree]) => {
      const writer = root === 'main' ? '@' : `@${root}`;
      for (const [id, n] of elementsIn(toArray(tree))) {
        names.set(id, { root, token: [writer, n] });
      }
      return [root, { tree, weave: new Runs([run(writer, 0, tree.size)]) }];
    })
  );
  return {
    doc,
    seed: doc,
    schema,
    lines,
    order: 0,
    added: new Map(),
    begin(id) {
      return draftOn(this, id);
    },
    open(from) {
      return local(this.schema, from);
    },
    find(id) {
      return this.added.get(id) ?? names.get(id);
    },
    removal(root) {
      return [this.lines[root]?.gone ?? 'settled'];
    },
  };
}

/** A saved Plate document may hold text beside its top blocks. Only a shared room gathers it into one. */
const holdsText = (schema: Schema, node: ElementJSON | null): boolean =>
  node ? schema.isTextblock(node) : schema.types.has('*');

function marks(tree: Tree, draft: Draft, schema: Schema): Edit[] {
  const { from, to, writes } = draft;
  const left = frameAt(tree, from);
  if (!holdsText(schema, left.node) || left.start !== frameAt(tree, to).start) {
    refuse('invalid-point');
  }
  const edits: Edit[] = [];
  let at = from;
  for (const piece of sliceTree(tree, from, to)) {
    if (isOpen(piece) || isClose(piece)) refuse('invalid-point');
    const end = at + sizeOf(piece);
    if (isText(piece)) {
      const attrs: Record<string, unknown> = {};
      for (const [key, write] of Object.entries(must(writes))) {
        if (!schema.marks['*'] && !Object.hasOwn(schema.marks, key)) {
          refuse('unknown-mark');
        }
        attrs[key] = foldWrites(piece[key], [write]);
      }
      edits.push({ from: at, to: end, attrs });
    }
    at = end;
  }
  return edits;
}

function draftOn(base: Local, id: string) {
  const [writer, clock] = partsOf(id);
  const { schema } = base;
  let frame = base;
  let count = 0;
  let repair = false;
  const dirty = new Map<string, Ranges>();
  const reused: Home[] = [];
  function make(root: string, pieces: readonly Piece[]) {
    const start = clock + count;
    const size = piecesSize(pieces);
    count += size;
    let added: Map<string, Home> | undefined;
    for (const [key, at] of elementsIn(pieces, start)) {
      if (!key || key.startsWith('~')) refuse('bad-node');
      const home = frame.find(key);
      if (home && !schema.partialIds) {
        if (!schema.types.has('*')) refuse('duplicate-id');
        reused.push(home);
      }
      (added ??= new Map(frame.added)).set(key, { root, token: [writer, at] });
    }
    if (added) frame = { ...frame, added };
    return run(writer, start, size);
  }
  function apply(root: string, all: readonly Edit[]) {
    const edits = all.filter((e) => e.from < e.to || e.insert?.length);
    if (!edits.length) return;
    const tree = rootOf(frame.doc, root);
    const weave = must(frame.lines[root]).weave.edit(
      tree,
      edits,
      id,
      (pieces) => make(root, pieces)
    );
    const next = applyEdits(tree, edits);
    const prev = dirty.get(root) ?? [];
    dirty.set(
      root,
      [
        ...prev.map(
          ([a, b]) => [mapEdits(edits, a, -1), mapEdits(edits, b, 1)] as const
        ),
        ...changedRanges(edits),
      ].sort((a, b) => a[0] - b[0])
    );
    frame = {
      ...frame,
      lines: { ...frame.lines, [root]: { tree: next, weave } },
      doc: { ...frame.doc, roots: withKey(frame.doc.roots, root, next) },
    };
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
      const edits = (input as readonly Draft[]).flatMap((draft) => {
        const { from, to, attrs, insert, writes } = draft;
        if (to > tree.size || from > to) refuse('invalid-point');
        if (!isShallow([attrs, insert, writes])) refuse('bad-node');
        if (writes) return marks(tree, draft, schema);
        const here = frameAt(tree, from);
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
      for (const [root, ranges] of dirty) {
        let touched = ranges;
        for (let pass = 0; ; pass++) {
          if (!Object.hasOwn(frame.doc.roots, root)) break;
          const tree = rootOf(frame.doc, root);
          const fixes = neededEdits(schema, tree, touched, {
            was: () => null,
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
          touched = must(dirty.get(root));
        }
      }
      const size = frame === base ? 0 : Math.max(1, count);
      return {
        frame: size ? { ...frame, order: base.order + 1 } : base,
        size,
        op: null,
        repairs,
      };
    },
  });
}
