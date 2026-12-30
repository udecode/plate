import { type Base, type Fact, Homes, hiddenIn } from '../engine/model/core';
import type {
  Decision,
  Part as ProposalPart,
  Proposal,
} from '../engine/model/dependencies';
import type { Doc, RootId } from '../engine/model/doc';
import { must } from '../engine/model/loom-helpers';
import { ownOp } from '../engine/model/op';
import { Names as Dictionary, Roster, Rows } from '../engine/model/persistent';
import { KEPT } from '../engine/model/settle';
import { type Page, Sorted } from '../engine/model/sorted';
import {
  type NodeJSON,
  type Placed,
  type Props,
  type Tree,
  adopt,
  branch,
  deepFreeze,
  element,
  headOf,
  keptContent,
  leaf,
} from '../engine/model/tree';
import {
  type Span,
  NONE,
  SETTLED,
  UNDONE,
  WITHDRAWN,
  Weave,
  span,
} from '../engine/model/weave';
import { BadBytesError, In, Out, bytesOf } from './bytes';
import type { Names } from './codec';

/** A page of a checkpoint, by number. */
export type Part = readonly [id: number, bytes: Uint8Array];
/** Everything that a checkpoint hangs from. */
interface Tops {
  readonly bytes: Uint8Array;
  readonly ids: readonly number[];
}
/** Work that stops after every page. */
type Paced<T> = Generator<void, T, void>;
interface Kept {
  readonly bytes: Uint8Array | null;
  readonly kids: readonly number[];
  refs: number;
}
const light = () => 0;
const weighSpan = ({ shown, size }: Span) => (shown ? size : 0);
const CLAIMS = [NONE, SETTLED, WITHDRAWN, [UNDONE]];
const KEEPS = [NONE, KEPT];
const writeList = (
  out: Out,
  list: readonly string[],
  common: ReadonlyArray<readonly string[]>
) => {
  const index = common.findIndex(
    (each) =>
      each.length === list.length && each.every((name, i) => name === list[i])
  );
  out.u(index + 1);
  if (index === -1) out.json(list);
};
const readList = (input: In, common: ReadonlyArray<readonly string[]>) => {
  const index = input.u();
  return index ? (common[index - 1] ?? NONE) : (input.json() as string[]);
};

/**
 * The checkpoint as pages that a store holds once each. Trees and maps share every page that an edit did not touch, so
 * the next checkpoint only costs what changed since the last one. It never changes, so its pages can be written over
 * many turns while edits go on.
 */
export class Shelf {
  readonly pages = new Map<number, Kept>();
  private readonly proposals = new WeakMap<Proposal, Placed>();
  /** Pages of a store that no checkpoint uses. */
  readonly strays: number[] = [];
  private next = 1;
  private tops: readonly number[] = [];
  private added: Part[] = [];
  private records = Dictionary.empty<unknown>();
  private readonly holds: boolean;
  /** `holds` keeps the bytes at hand, for a server that hands them to new clients. */
  constructor(holds: boolean) {
    this.holds = holds;
  }
  private known({ place }: Placed): number | null {
    return place?.shelf === this && this.pages.has(place.id) ? place.id : null;
  }
  private *keep(
    page: Placed,
    kids: readonly number[],
    write: (out: Out) => void
  ): Paced<number> {
    const bytes = bytesOf(write);
    const id = this.next;
    this.next += 1;
    page.place = { shelf: this, id };
    this.shelve(id, bytes, kids);
    this.added.push([id, bytes]);
    yield;
    return id;
  }
  private shelve(id: number, bytes: Uint8Array, kids: readonly number[]) {
    this.pages.set(id, { bytes: this.holds ? bytes : null, kids, refs: 0 });
    for (const kid of kids) must(this.pages.get(kid)).refs += 1;
  }
  private *tree(tree: Tree): Paced<number> {
    const known = this.known(tree);
    if (known !== null) return known;
    const kids: number[] = [];
    if (tree.height) {
      for (const item of tree.items as readonly Tree[]) {
        kids.push(yield* this.tree(item));
      }
      return yield* this.keep(tree, kids, (out) => {
        out.u(tree.height).u(kids.length);
        for (const id of kids) out.u(id);
      });
    }
    const items: unknown[] = [];
    for (const node of tree.items as readonly NodeJSON[]) {
      const content = keptContent(node);
      items.push(content ? [headOf(node)] : node);
      if (content) kids.push(yield* this.tree(content));
    }
    return yield* this.keep(tree, kids, (out) => {
      out.u(0).u(items.length).json(items);
      for (const id of kids) out.u(id);
    });
  }
  private *sorted<V>(
    top: Page<V>,
    write: (out: Out, value: V) => void
  ): Paced<number> {
    const known = this.known(top);
    if (known !== null) return known;
    const kids: number[] = [];
    if (top.height) {
      for (const item of top.items) {
        kids.push(yield* this.sorted(item as Page<V>, write));
      }
    }
    return yield* this.keep(top, kids, (out) => {
      out.u(top.height).u(top.items.length);
      top.items.forEach((item, i) => {
        out.f(must(top.keys[i]));
        if (top.height) out.u(must(kids[i]));
        else write(out, item as V);
      });
    });
  }
  /** Writes the pages of a checkpoint that are new since the last one. `replace` puts it in the place of that one. */
  *save(
    { doc, weaves, facts, closed, proposals }: Base,
    names: Names
  ): Paced<Tops> {
    const ids: number[] = [];
    const out = new Out();
    const top = (id: number) => {
      ids.push(id);
      out.u(id);
    };
    const json = (page: Out, value: unknown) => page.json(value);
    const roots = Object.entries(doc.roots);
    out.u(roots.length);
    for (const [name, tree] of roots) {
      out.s(name);
      top(yield* this.tree(tree));
      top(
        yield* this.sorted(must(weaves[name]).spans.top, (page, value) =>
          writeSpan(page, value, names)
        )
      );
    }
    const lists = [...facts].filter(([, list]) => list.size);
    out.u(lists.length);
    for (const [writer, list] of lists) {
      names.write(out, writer);
      top(yield* this.sorted(list.top, json));
    }
    for (const id in doc.records) {
      if (this.records.get(id) !== doc.records[id]) {
        this.records = this.records.with(id, doc.records[id]);
      }
    }
    for (const [id] of this.records.all()) {
      if (!(id in doc.records)) this.records = this.records.without(id);
    }
    top(yield* this.sorted(this.records.pages.top, json));
    top(yield* this.sorted(closed.pages.top, json));
    const waiting = [...proposals];
    out.u(waiting.length);
    for (const each of waiting) {
      const { id, author, parts } = each;
      const at = this.proposals.get(each) ?? { place: null };
      this.proposals.set(each, at);
      top(
        this.known(at) ??
          (yield* this.keep(at, [], (page) =>
            page.json({ id, author, parts: parts.toArray() })
          ))
      );
    }
    return { bytes: out.done(), ids };
  }
  /** The pages written since the last call. */
  take(): readonly Part[] {
    const { added } = this;
    this.added = [];
    return added;
  }
  /** Lets go of the pages that only the last checkpoint had. */
  replace(ids: readonly number[]): readonly number[] {
    for (const id of ids) must(this.pages.get(id)).refs += 1;
    const dropped: number[] = [];
    for (const id of this.tops) this.release(id, dropped);
    this.tops = ids;
    return dropped;
  }
  /** The pages of the last checkpoint. The next one can be half written already. */
  *held(
    ids: readonly number[] = this.tops,
    done = new Set<number>()
  ): Iterable<Part> {
    for (const id of ids) {
      if (done.has(id)) continue;
      done.add(id);
      const { bytes, kids } = must(this.pages.get(id));
      if (bytes) yield [id, bytes];
      yield* this.held(kids, done);
    }
  }
  private release(id: number, dropped: number[]) {
    const page = must(this.pages.get(id));
    page.refs -= 1;
    if (page.refs) return;
    this.pages.delete(id);
    dropped.push(id);
    for (const kid of page.kids) this.release(kid, dropped);
  }
  /** Reads a checkpoint back. This shelf then goes on from its pages. */
  load(
    top: In,
    bytes: ReadonlyMap<number, Uint8Array>,
    names: Names
  ): Omit<Base, 'order'> {
    const tops: number[] = [];
    const known = new Map<number, unknown>();
    const page = <T extends Placed>(
      id: number,
      read: (input: In, kid: () => number) => T
    ): T => {
      let found = known.get(id) as T | undefined;
      if (found) return found;
      const part = bytes.get(id);
      if (!part) throw new BadBytesError(`Page ${id} is missing`);
      const kids: number[] = [];
      const input = new In(part);
      found = read(input, () => {
        const kid = input.u();
        kids.push(kid);
        return kid;
      });
      known.set(id, found);
      this.next = Math.max(this.next, id + 1);
      found.place = { shelf: this, id };
      this.shelve(id, part, kids);
      return found;
    };
    const tree = (id: number): Tree =>
      page(id, (input, kid) => {
        const height = input.u();
        const count = input.u();
        if (height) {
          return branch(Array.from({ length: count }, () => tree(kid())));
        }
        const items = input.json() as Array<NodeJSON | [Props]>;
        return leaf(
          items.map((item) =>
            Array.isArray(item)
              ? element(deepFreeze(item[0]), tree(kid()))
              : adopt(item)
          )
        );
      });
    const sorted = <V>(
      id: number,
      weigh: (value: V) => number,
      read: (input: In) => V
    ): Page<V> =>
      page(id, (input, kid) => {
        const height = input.u();
        const keys: number[] = [];
        const items: Array<V | Page<V>> = [];
        for (let count = input.u(); count; count -= 1) {
          keys.push(input.f());
          items.push(height ? sorted(kid(), weigh, read) : read(input));
        }
        return Sorted.page(weigh, height, keys, items);
      });
    const topId = () => {
      const id = top.u();
      tops.push(id);
      return id;
    };
    const roots: Record<RootId, Tree> = {};
    const weaves: Record<RootId, Weave> = {};
    for (let count = top.u(); count; count -= 1) {
      const name = top.s();
      roots[name] = tree(topId());
      weaves[name] = Weave.load(
        Sorted.load(
          weighSpan,
          sorted(topId(), weighSpan, (input) => readSpan(input, names))
        )
      );
    }
    const facts = new Map<string, Sorted<Fact>>();
    for (let count = top.u(); count; count -= 1) {
      const writer = names.read(top);
      facts.set(
        writer,
        Sorted.load(
          light,
          sorted(topId(), light, (input) => deepFreeze(input.json() as Fact))
        )
      );
    }
    type Bucket<V> = ReadonlyArray<readonly [string, V]>;
    const dictionary = <V>() =>
      Dictionary.load(
        Sorted.load(
          light,
          sorted<Bucket<V>>(topId(), light, (input) =>
            deepFreeze(input.json() as Bucket<V>)
          )
        )
      );
    this.records = dictionary<unknown>();
    const closed = dictionary<true>();
    const proposals: Proposal[] = [];
    for (let count = top.u(); count; count -= 1) {
      const held = page(topId(), (input) => {
        const data = input.json() as Pick<Proposal, 'id' | 'author'> & {
          parts: readonly ProposalPart[];
        };
        const proposal: Proposal = {
          id: data.id,
          author: data.author,
          status: 'pending',
          decisions: Rows.of<Decision>(),
          parts: Rows.of(
            data.parts.map((part) => ({ ...part, ops: part.ops.map(ownOp) }))
          ),
        };
        return { proposal, place: null };
      });
      this.proposals.set(held.proposal, held);
      proposals.push(held.proposal);
    }
    this.replace(tops);
    // Pages that nothing leads to come from a checkpoint that was never finished. Their numbers stay used.
    for (const id of bytes.keys()) {
      this.next = Math.max(this.next, id + 1);
      if (!this.pages.has(id)) this.strays.push(id);
    }
    const doc: Doc = Object.freeze({
      roots: Object.freeze(roots),
      records: Object.freeze(Object.fromEntries(this.records.all())),
    });
    return {
      doc,
      weaves,
      hidden: hiddenIn(weaves),
      facts,
      closed,
      proposals: Roster.of(proposals),
      homes: Homes.of(doc, weaves),
    };
  }
}
function writeSpan(
  out: Out,
  { writer, at, size, shown, gone, kept, hidden, forced, refit }: Span,
  names: Names
) {
  names.write(out, writer);
  out
    .u(at)
    .u(size)
    .u(
      (shown ? 1 : 0) +
        (hidden?.length ? 2 : 0) +
        (forced ? 4 : 0) +
        (refit ? 8 : 0)
    );
  writeList(out, gone, CLAIMS);
  writeList(out, kept, KEEPS);
  if (hidden?.length) out.json(hidden);
  if (refit) out.json(refit);
}
function readSpan(input: In, names: Names): Span {
  const [writer, at, size, flags] = [
    names.read(input),
    input.u(),
    input.u(),
    input.u(),
  ];
  const [gone, kept] = [readList(input, CLAIMS), readList(input, KEEPS)];
  const has = (flag: number) => Math.floor(flags / flag) % 2 === 1;
  const shown = has(1);
  const hidden = has(2)
    ? (input.json() as NonNullable<Span['hidden']>).map((piece) =>
        ownPiece(piece)
      )
    : shown
      ? null
      : [];
  const refit = has(8) ? (input.json() as Span['refit']) : null;
  const forced = has(4);
  return span({ writer, at, size, shown, gone, kept, hidden, forced, refit });
}
const ownPiece = (piece: NonNullable<Span['hidden']>[number]) =>
  'open' in piece || 'close' in piece ? deepFreeze(piece) : adopt(piece);
