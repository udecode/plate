import type {
  Change,
  DocumentJSON,
  Json,
  Point,
  Slice,
  Step,
} from '../../model/types';
import type { Segment } from './anchor';
import { openDocument, piecesToSlice, stepRecord } from './bridge';
import { canonicalParse, refuse, sameJson } from './canonical';
import type { Home } from './core';
import {
  frameAt,
  rootOf,
  type DocumentJSON as Seed,
  type Piece,
  addPieces,
  docOf,
  elementsIn,
  piecesSize,
  slicePieces,
  sliceTree,
  toJSON,
} from './doc';
import { type Edit, applyEdits } from './edit';
import {
  ByWriter,
  type Local,
  type LocalRuns,
  type Run,
  type Stamp,
  local,
  withRoot,
} from './local';
import { must } from './loom-helpers';
import { type Token, partsOf } from './op';
import {
  type LocalChange,
  type Replay,
  type Session,
  isOwn,
  replayEdits,
  mapPoint,
  mapPointAcrossCores,
  saveHeader,
} from './session';
import { type Tree, childBy, sizeOf } from './tree';

export type Saved = ReturnType<typeof saveHeader> & {
  seed?: Seed;
  changes?: LocalChange[];
};
/** An edit, and without a log what the document was before and after it. */
export type Item = {
  change: LocalChange;
  size?: number;
  from?: Stamp;
  to?: Stamp;
};
export type Items = Map<string, Item>;
/** An undo makes no more than about this many steps again, which takes a millisecond or two. A run keeps one frame. */
const LONG = 64;
/** The frames of the last run that an undo went through. */
let made: { run: Run; frames: Local[] } | undefined;

/** Puts an edit in the run of the one before it, or in a new one. */
export function place(
  change: LocalChange,
  size: number,
  base: Local,
  { stamp: to }: Local
): Item {
  const { stamp: from, schema } = base;
  made = undefined;
  if (
    !from.run ||
    from.run.changes.length !== from.at ||
    from.run.base.schema !== schema ||
    from.run.changes.flatMap(({ steps }) => steps).length >= LONG
  ) {
    from.run = { base, changes: [] };
    from.at = 0;
  }
  if (size) {
    to.run = from.run;
    to.at = to.run.changes.push(change);
  }
  return { change, size, from, to };
}
export function frameOf(stamp: Stamp): Local {
  const run = must(stamp.run);
  if (made?.run !== run) made = { run, frames: [run.base] };
  const { frames } = made;
  for (const change of run.changes.slice(frames.length - 1, stamp.at)) {
    frames.push(applyLocal(must(frames.at(-1)), change.id, change).frame);
  }
  return must(frames[must(stamp.at)]);
}
export type Switch = { ops: readonly string[]; on: boolean };
const turnOf = ({ origin, effects }: Change) =>
  origin === 'undo' || origin === 'redo'
    ? (must(effects[0]).value as Switch & { patches?: string })
    : undefined;

/** Whether a change currently applies, and which changes it switched. */
export function localStatus(changes: readonly Change[], id: string) {
  let found: { on: boolean; turn: Switch | undefined } | undefined;
  for (const change of changes) {
    const turn = turnOf(change);
    if (change.id === id) found = { on: true, turn };
    else if (found && turn?.ops.includes(id)) found.on = turn.on;
  }
  return found;
}

type Typing = Extract<Step, { kind: 'replace' }>;
const isText = ({ openStart, openEnd, value }: Slice): boolean =>
  !openStart && !openEnd && value.children.every((node) => 'text' in node);
/** The edit and its inverse, when all it does is to put text in the place of text. */
function typingOf({ steps, inverse, effects, plans }: LocalChange) {
  const [step, back] = [steps[0], inverse[0]];
  return steps.length === 1 &&
    inverse.length === 1 &&
    !effects.length &&
    !plans &&
    step?.kind === 'replace' &&
    back?.kind === 'replace' &&
    isText(step.insert) &&
    isText(back.insert)
    ? { step, back, at: step.range.anchor }
    : null;
}
const piecesOf = ({ insert }: Typing) =>
  insert.value.children as readonly Piece[];
function putting(step: Typing, from: number, to: number, texts: Typing[]) {
  const { anchor, focus } = step.range;
  const pieces: Piece[] = [];
  for (const text of texts) addPieces(pieces, piecesOf(text));
  const range = {
    anchor: { ...anchor, pos: from },
    focus: { ...focus, pos: to },
  };
  return { ...step, range, insert: piecesToSlice(pieces) };
}
/**
 * One change instead of two that follow each other, when they type or delete in a row. A long run then takes one entry
 * and one step to undo. Null when they are something else.
 */
export function join(rec: Session, a: Item, b: Item): Item | null {
  const [one, two] = [typingOf(a.change), typingOf(b.change)];
  if (
    !one ||
    !two ||
    !a.size ||
    !b.size ||
    rec.changes.at(-2) !== a.change ||
    'core' in rec.engine ||
    one.at.root !== two.at.root ||
    !same(a.change.tags, b.change.tags)
  ) {
    return null;
  }
  const endsOf = ({ range: { anchor, focus } }: Typing) =>
    [anchor.pos, focus.pos].sort((x, y) => x - y) as [number, number];
  const [start, end] = endsOf(one.step);
  const [low, high] = endsOf(two.step);
  const [size, more] = [one, two].map(({ step }) => piecesSize(piecesOf(step)));
  let step: Typing;
  let back: Typing;
  if (more) {
    // What it typed has to have the numbers that one edit would give it.
    if (size !== a.size || low !== high || low !== start + size) return null;
    step = putting(one.step, start, end, [one.step, two.step]);
    back = putting(one.back, start, low + more, [one.back]);
  } else {
    if (size || (high !== start && low !== start)) return null;
    const texts = low < start ? [two.back, one.back] : [one.back, two.back];
    step = putting(one.step, low, end + high - Math.max(low, start), []);
    back = putting(one.back, low, low, texts);
  }
  const total = a.size + b.size;
  const { id, parts = [size || end - start] } = a.change;
  parts.push(more || (low < start ? low - high : high - low));
  const change: LocalChange = {
    ...a.change,
    steps: [step],
    inverse: [back],
    size: total,
    parts,
  };
  rec.changes.splice(-2, 2, change);
  const to = Object.assign(rec.engine.stamp, a.to);
  must(to.run).changes.splice(-1, 1, change);
  made = undefined;
  if (!more) {
    const { root = 'main' } = one.at;
    const { lines } = rec.engine;
    const line = must(lines[root]);
    const weave = renamed(line.weave, b.change.id, id);
    rec.engine = {
      ...rec.engine,
      lines: { ...lines, [root]: { ...line, weave } },
    };
  }
  return { ...a, change, size: total, to };
}
/** The change that an edit is a part of. Edits in a row have the name of the first one. */
export function changeWith(items: Items, id: string): string {
  if (items.has(id)) return id;
  const [writer, clock] = partsOf(id);
  for (const [name, { size = 1 }] of items) {
    const [owner, from] = partsOf(name);
    if (owner === writer && clock > from && clock < from + size) return name;
  }
  return id;
}
type Fields = Record<string, Json> | undefined;
const same = (a: unknown, b: unknown) => sameJson(a ?? null, b ?? null);
const nodeAt = (tree: Local['doc']['roots'][string], pos: number) => {
  const f = frameAt(tree, pos);
  return f.index < f.content.count
    ? childBy(f.content, f.index).node
    : undefined;
};
function invalid(): never {
  refuse('wrong-session', 'Incompatible history');
}

export function saveLocal(rec: Session, frame: Local): Saved {
  const { changes } = rec;
  const order = changes.length;
  return { ...saveHeader(rec), order, seed: toJSON(frame.seed), changes };
}

export function applyLocal(frame: Local, id: string, change: Replay) {
  const draft = frame.begin(id);
  replayEdits(draft, change);
  return draft.finish();
}

/** Takes deletions under one name as part of those under another. */
function renamed(runs: LocalRuns, from: string, to: string) {
  const next: Segment[] = [];
  for (const part of runs.parts) {
    const gone = part.gone.map((name) => (name === from ? to : name));
    const prev = next.at(-1);
    if (
      prev?.hidden &&
      part.hidden &&
      prev.writer === part.writer &&
      prev.at + prev.size === part.at &&
      [prev.gone, gone].every((names) => names.length === 1 && names[0] === to)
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
  return runs.with(next);
}
/** Runs with what only `other` has. That stays hidden, behind what it follows there. */
function keeping(runs: LocalRuns, other: LocalRuns, tree: Tree, name: string) {
  const known = new ByWriter(runs.parts);
  /** What comes before the first part, and then behind each of them. */
  const more: Array<Array<[offset: number, part: Segment]>> = [];
  let behind = 0;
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
      (more[behind] ??= []).push([offset, part]);
    };
    for (const [index, part] of known.in(v)) {
      add(part.at);
      at = Math.min(end, part.at + part.size);
      behind = index + 1;
      offset = at - part.at;
    }
    add(end);
  }
  if (!more.length) return runs;
  const parts = (more[0] ?? []).map(([, part]) => part);
  for (const [index, part] of runs.parts.entries()) {
    let from = 0;
    const cut = (to: number) => {
      if (from === to) return;
      const hidden = part.hidden && slicePieces(part.hidden, from, to);
      parts.push({ ...part, at: part.at + from, size: to - from, hidden });
      from = to;
    };
    // A move in the other runs can turn the order around.
    const extras = (more[index + 1] ?? []).sort(([a], [b]) => a - b);
    for (const [to, extra] of extras) {
      cut(to);
      parts.push(extra);
    }
    cut(part.size);
  }
  return runs.with(parts);
}
/** The elements that had an id, without the one at a token. */
const without = (home: Home, token: Token): Home | undefined =>
  same(home.token, token)
    ? home.was
    : { ...home, was: home.was && without(home.was, token) };
/** A block comes back under a new id when another block took its id while it was gone. */
function unique(base: Local, back: ReadonlyArray<[string, Segment]>): Local {
  const added = new Map(base.added);
  const lines = { ...base.lines };
  const roots = { ...base.doc.roots };
  const frame = { ...base, added, lines, doc: { ...base.doc, roots } };
  for (const [root, { writer, at, hidden }] of back) {
    for (const [id, n] of elementsIn(must(hidden), at)) {
      const token = [writer, n] as const;
      if (same(frame.find(id)?.token, token)) continue;
      let next = n;
      let name: string;
      do {
        name = `${writer}.${next}`;
        next += 1;
        // oxlint-disable-next-line unicorn/prefer-array-some -- it finds a block by its id, not Array.prototype.find
      } while (frame.find(name));
      const line = must(lines[root]);
      const from = must(line.weave.positionOf(token)).pos;
      const tree = applyEdits(line.tree, [
        { from, to: from + 1, attrs: { id: name }, node: true },
      ]);
      added.set(name, { root, token });
      // The other block has the id, and when that one goes, nothing has it.
      added.set(id, without(must(added.get(id)), token) as Home);
      lines[root] = { ...line, tree };
      roots[root] = tree;
    }
  }
  return frame;
}

/** The frame with edits taken back, or done again. The order is for the caller to set. */
export function switchLocal(
  first: Local,
  items: Items,
  { ops, on }: Switch
): Local {
  let frame = first;
  for (const id of on ? ops : [...ops].reverse()) {
    const item = items.get(id);
    if (!item?.from || !item.to) invalid();
    const [held, stamp] = on ? [item.from, item.to] : [item.to, item.from];
    if (held === stamp) continue;
    const target = frameOf(stamp);
    if (frame.stamp === held) {
      const lines = { ...target.lines };
      for (const [root, line] of Object.entries(frame.lines)) {
        const next = lines[root];
        const name = `+${id}`;
        lines[root] = next
          ? { ...next, weave: keeping(next.weave, line.weave, line.tree, name) }
          : { ...line, gone: name };
      }
      const { added, schema } = frame;
      frame = { ...target, added, lines, schema, stamp };
      continue;
    }
    const source = frameOf(held);
    const edits = on ? item.change.steps : item.change.inverse;
    const point = (p: Point, side: 1 | -1 = 1) =>
      mapPoint(source, frame, p, side);
    const mapped = edits.flatMap<Step>((edit) => {
      if (edit.kind === 'root' && edit.children) {
        const line = frame.lines[edit.name];
        if (!line?.gone) return edit;
        // It comes back as it was, with what is hidden in it.
        const { gone: _, ...rest } = line;
        frame = withRoot(frame, edit.name, rest, line.tree);
        return [];
      }
      if (edit.kind === 'mark') {
        return mapPointAcrossCores(source, frame, edit.range).pieces.map(
          (range) => ({ ...edit, range })
        );
      }
      if (edit.kind === 'move') {
        const anchor = point(edit.range.anchor);
        const focus = point(edit.range.focus, -1);
        const to = point(edit.to);
        return anchor && focus && to
          ? { ...edit, to, range: { anchor, focus } }
          : [];
      }
      if (edit.kind === 'props') {
        const at = point(edit.at);
        if (!at) return [];
        const before = nodeAt(rootOf(source.doc, at.root), edit.at.pos);
        const now = nodeAt(rootOf(frame.doc, at.root), at.pos);
        const unchanged = (key: string) => same(before?.[key], now?.[key]);
        return {
          ...edit,
          at,
          set: Object.fromEntries(
            Object.entries(edit.set).filter(([k]) => unchanged(k))
          ),
          unset: edit.unset.filter(unchanged),
        };
      }
      if (edit.kind === 'record' || edit.kind === 'meta') {
        const key = stepRecord(edit);
        const was = source.doc.records[key] as Fields;
        const now = frame.doc.records[key] as Fields;
        if (same(was, now)) return edit;
        if (edit.kind === 'record') return [];
        const value = { ...now };
        for (const name of Object.keys({ ...was, ...edit.value })) {
          if (!same(was?.[name], now?.[name])) continue;
          const next = edit.value?.[name];
          if (next === undefined) delete value[name];
          else value[name] = next;
        }
        return { ...edit, value };
      }
      return edit.kind === 'root' ? edit : [];
    });
    if (mapped.length) ({ frame } = applyLocal(frame, id, { steps: mapped }));
    const [writer, clock] = partsOf(id);
    const end = clock + must(item.size);
    const [only, ...others] = item.change.steps;
    if (!on && !others.length && only?.kind === 'split' && only.depth === 1) {
      const root = only.at.root ?? 'main';
      const line = frame.lines[root];
      const left = line?.weave.positionOf([writer, clock]);
      const right = line?.weave.positionOf([writer, clock + 1]);
      if (line && left?.shown && right?.shown && right.pos > left.pos + 1) {
        // Concurrent siblings between the halves stay siblings when the split is undone.
        const dest = right.pos + sizeOf(must(nodeAt(line.tree, right.pos)));
        const draft = frame.begin(id);
        const move = { from: left.pos + 1, to: right.pos, dest };
        draft.apply({ root, g3Steps: [move], repair: false });
        ({ frame } = draft.finish());
      }
    }
    const lines = { ...frame.lines };
    const roots = { ...frame.doc.roots };
    const revived: Array<[string, Segment]> = [];
    for (const [root, line] of Object.entries(frame.lines)) {
      if (
        source.lines[root] === target.lines[root] ||
        edits.some(
          (e) =>
            (e.kind === 'root' && e.name === root) ||
            (e.kind === 'move' && (e.range.anchor.root ?? 'main') === root)
        )
      ) {
        continue;
      }
      const parts: Segment[] = [];
      const patches: Edit[] = [];
      const shells: Array<[number, number]> = [];
      if (!on) {
        for (const edit of item.change.steps) {
          if (
            edit.kind !== 'replace' ||
            (edit.range.anchor.root ?? 'main') !== root
          ) {
            continue;
          }
          for (const node of edit.insert.value.children) {
            if ('text' in node) continue;
            const token =
              typeof node.id === 'string'
                ? source.find(node.id)?.token
                : source.lines[root]?.weave.tokenAt(edit.range.anchor.pos);
            const p = token && line.weave.positionOf(token);
            if (
              !p?.shown ||
              token?.[0] !== writer ||
              token[1] < clock ||
              token[1] >= end
            ) {
              continue;
            }
            shells.push([
              p.pos,
              p.pos + sizeOf(must(nodeAt(line.tree, p.pos))),
            ]);
          }
        }
      }
      const removed = new ByWriter(
        ((on && target.lines[root]?.weave.parts) || []).filter(({ gone }) =>
          gone.includes(id)
        )
      );
      for (const { start, value: v } of line.weave.places()) {
        const enclosed = shells.some(
          ([from, to]) => start >= from && start + v.size <= to
        );
        const a = Math.max(0, clock - v.at);
        const b = Math.min(v.size, end - v.at);
        if (!v.shown) {
          const back = v.gone.includes(on ? `+${id}` : id) && !enclosed;
          if (!back) parts.push(v);
          else {
            patches.push({ from: start, to: start, insert: must(v.hidden) });
            revived.push([root, v]);
            parts.push({ ...v, shown: true, hidden: null, gone: [] });
          }
          continue;
        }
        const hide: Array<readonly [number, number]> = [];
        if (enclosed) hide.push([0, v.size]);
        else if (!on && v.writer === writer && a < b) hide.push([a, b]);
        for (const [, { at, size }] of removed.in(v)) {
          hide.push([
            Math.max(0, at - v.at),
            Math.min(v.size, at + size - v.at),
          ]);
        }
        let done = 0;
        for (const [low, high] of hide) {
          const [from, to] = [start + low, start + high];
          if (done < low) {
            parts.push({ ...v, at: v.at + done, size: low - done });
          }
          parts.push({
            ...v,
            at: v.at + low,
            size: high - low,
            shown: false,
            gone: [on ? id : `+${id}`],
            hidden: sliceTree(line.tree, from, to),
          });
          patches.push({ from, to });
          done = high;
        }
        if (done < v.size) {
          parts.push({ ...v, at: v.at + done, size: v.size - done });
        }
      }
      const tree = applyEdits(line.tree, patches);
      lines[root] = { ...line, tree, weave: line.weave.with(parts) };
      if (!line.gone) roots[root] = tree;
    }
    const doc = { ...frame.doc, roots };
    frame = unique({ ...frame, lines, doc, stamp: {} }, revived);
  }
  return frame;
}

export function restoreLocal(
  rec: Session,
  engine: Local,
  items: Items,
  data: Saved
) {
  if (
    !data.seed ||
    !data.changes ||
    !isOwn(rec, data) ||
    data.writer !== rec.writer ||
    data.changes.length !== data.order ||
    engine.order
  ) {
    invalid();
  }
  const { records, ...content } = data.seed;
  const { doc, find } = openDocument(
    content as DocumentJSON,
    // What comes out has to be the live document, which was valid.
    { validate: () => [] },
    engine.schema
  );
  let before = local(engine.schema, docOf(doc.roots, records), find);
  for (const change of data.changes) {
    const op = turnOf(change);
    if (op) {
      const { order } = before;
      before = switchLocal(before, items, op);
      if (op.patches) {
        const steps = canonicalParse<Step[]>(op.patches);
        before = applyLocal(before, change.id, { steps }).frame;
      }
      before = { ...before, order: order + 1 };
    } else {
      const { frame: after, size } = applyLocal(before, change.id, change);
      items.set(change.id, place(change, change.size ?? size, before, after));
      before = after;
    }
  }
  if (!same(rec.wrap(before).toJSON(), rec.state.doc.toJSON())) invalid();
  rec.engine = before;
  rec.changes.splice(0, rec.changes.length, ...data.changes);
  rec.clock = data.clock;
  rec.connect(data.room);
}
