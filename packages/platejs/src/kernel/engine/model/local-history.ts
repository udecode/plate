import type { Change, Json, Point, Slice, Step } from '../../model/types';
import { anchorAt, locate, type Segment } from './anchor';
import { piecesToSlice, stepRecord } from './bridge';
import {
  canonicalParse,
  canonicalStringify,
  KernelRefusalError,
} from './canonical';
import type { Home } from './core';
import {
  frameAt,
  rootOf,
  type DocumentJSON as Seed,
  type Piece,
  addPieces,
  elementsIn,
  fromJSON,
  piecesSize,
  sliceTree,
  toJSON,
} from './doc';
import { type Edit, applyEdits } from './edit';
import { ByWriter, type Local } from './local';
import { must } from './loom-helpers';
import { idOf, partsOf } from './op';
import {
  type LocalChange,
  type Session,
  replayEdits,
  mapPointAcrossCores,
  saveHeader,
} from './session';
import { childBy, sizeOf } from './tree';

export type Saved = ReturnType<typeof saveHeader> & {
  seed?: Seed;
  changes?: LocalChange[];
};
export type Item = {
  change: LocalChange;
  before?: Local;
  after?: Local;
  size?: number;
};
export type Items = Map<string, Item>;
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
function typingOf({ steps, inverse, effects }: Change) {
  const [step, back] = [steps[0], inverse[0]];
  return steps.length === 1 &&
    inverse.length === 1 &&
    !effects.length &&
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
  const [writer, clock] = partsOf(a.change.id);
  if (
    !one ||
    !two ||
    !a.before ||
    !a.size ||
    !b.after ||
    !b.size ||
    a.after !== b.before ||
    b.change.id !== idOf(writer, clock + a.size) ||
    one.at.root !== two.at.root ||
    !same(a.change.tags, b.change.tags)
  ) {
    return null;
  }
  const endsOf = ({ range: { anchor, focus } }: Typing) =>
    [anchor.pos, focus.pos].sort((x, y) => x - y) as [number, number];
  const [from, to] = endsOf(one.step);
  const [low, high] = endsOf(two.step);
  const [size, more] = [one, two].map(({ step }) => piecesSize(piecesOf(step)));
  let step: Typing;
  let back: Typing;
  if (more) {
    // What it typed has to have the numbers that one edit would give it.
    if (size !== a.size || low !== high || low !== from + size) return null;
    step = putting(one.step, from, to, [one.step, two.step]);
    back = putting(one.back, from, low + more, [one.back]);
  } else {
    if (size || (high !== from && low !== from)) return null;
    const texts = low < from ? [two.back, one.back] : [one.back, two.back];
    step = putting(one.step, low, to + high - Math.max(low, from), []);
    back = putting(one.back, low, low, texts);
  }
  const total = a.size + b.size;
  const { id } = a.change;
  const change = { ...a.change, steps: [step], inverse: [back], size: total };
  const { changes } = rec;
  if (changes.at(-1)?.id === b.change.id && changes.at(-2)?.id === id) {
    changes.splice(-2, 2, change);
  }
  let { after } = b;
  if (!more) {
    const { root = 'main' } = one.at;
    const line = must(after.lines[root]);
    const weave = line.weave.renamed(b.change.id, id);
    after = { ...after, lines: { ...after.lines, [root]: { ...line, weave } } };
    if (rec.engine === b.after) rec.engine = after;
  }
  return { change, before: a.before, after, size: total };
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
const same = (a: unknown, b: unknown) =>
  canonicalStringify(a ?? null) === canonicalStringify(b ?? null);
function invalid(): never {
  throw new KernelRefusalError('wrong-session', 'Incompatible history');
}

export function saveLocal(rec: Session, frame: Local): Saved {
  const { changes } = rec;
  const order = changes.length;
  return { ...saveHeader(rec), order, seed: toJSON(frame.seed), changes };
}

export function applyLocal(
  frame: Local,
  id: string,
  steps: readonly Step[],
  plans?: LocalChange['plans']
) {
  const draft = frame.begin(id);
  replayEdits(draft, steps, plans);
  return draft.finish();
}

/** A block comes back under a new id when another block took its id while it was gone. */
function unique(base: Local, back: ReadonlyArray<[string, Segment]>): Local {
  const added = new Map(base.added);
  const lines = { ...base.lines };
  const roots = { ...base.doc.roots };
  const frame = { ...base, added, lines, doc: { ...base.doc, roots } };
  for (const [root, { writer, at, hidden }] of back) {
    for (const [id, n] of elementsIn(must(hidden), at)) {
      const token = [writer, n] as const;
      const home = frame.find(id);
      const held = home && lines[home.root]?.weave.positionOf(home.token);
      if (!held?.shown || same(home?.token, token)) continue;
      let next = n;
      let name: string;
      let taken: Home | undefined;
      do {
        name = `${writer}.${next}`;
        next += 1;
        taken = frame.find(name);
      } while (taken);
      const line = must(lines[root]);
      const from = must(line.weave.positionOf(token)).pos;
      const tree = applyEdits(line.tree, [
        { from, to: from + 1, attrs: { id: name }, node: true },
      ]);
      added.set(name, { root, token });
      lines[root] = { ...line, tree };
      roots[root] = tree;
    }
  }
  return frame;
}

export function switchLocal(
  base: Local,
  items: Items,
  { ops, on }: Switch
): Local {
  let frame = base;
  for (const id of on ? ops : [...ops].reverse()) {
    const item = items.get(id);
    if (!item?.before || !item.after) invalid();
    const target = on ? item.after : item.before;
    const source = on ? item.before : item.after;
    if (frame.doc === source.doc) {
      const lines = { ...target.lines };
      for (const [root, line] of Object.entries(frame.lines)) {
        const next = lines[root];
        const name = `+${id}`;
        lines[root] = next
          ? { ...next, weave: next.weave.keeping(line.weave, line.tree, name) }
          : { ...line, gone: name };
      }
      frame = { ...target, added: frame.added, lines };
      continue;
    }
    const edits = on ? item.change.steps : item.change.inverse;
    const point = (p: Point, side: 1 | -1 = 1) => {
      const { root = 'main' } = p;
      const anchor =
        Object.hasOwn(source.doc.roots, root) &&
        Object.hasOwn(frame.doc.roots, root)
          ? anchorAt(source, p.pos, side, root)
          : null;
      const pos = anchor && locate(frame, anchor);
      return typeof pos === 'number' ? { ...p, pos } : null;
    };
    const mapped = edits.flatMap<Step>((edit) => {
      if (edit.kind === 'root' && edit.children) {
        const line = frame.lines[edit.name];
        if (!line?.gone) return edit;
        // It comes back as it was, with what is hidden in it.
        const { gone: _, ...rest } = line;
        const { doc, lines } = frame;
        frame = {
          ...frame,
          lines: { ...lines, [edit.name]: rest },
          doc: { ...doc, roots: { ...doc.roots, [edit.name]: line.tree } },
        };
        return [];
      }
      if (edit.kind === 'mark') {
        const { kind, add, rem } = edit;
        return mapPointAcrossCores(source, frame, edit.range).pieces.map(
          (range) => ({ kind, range, add, rem })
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
        const props = (view: Local, p: Point) => {
          const f = frameAt(rootOf(view.doc, p.root ?? 'main'), p.pos);
          return f.index < f.content.count
            ? childBy(f.content, f.index).node
            : undefined;
        };
        const before = props(source, edit.at);
        const now = props(frame, at);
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
    if (mapped.length) ({ frame } = applyLocal(frame, id, mapped));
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
        const f = frameAt(line.tree, right.pos);
        const dest = right.pos + sizeOf(childBy(f.content, f.index).node);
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
        item.before.lines[root] === item.after.lines[root] ||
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
                ? frame.find(node.id)?.token
                : item.after.lines[root]?.weave.tokenAt(edit.range.anchor.pos);
            const p = token && line.weave.positionOf(token);
            if (
              !p?.shown ||
              token?.[0] !== writer ||
              token[1] < clock ||
              token[1] >= end
            ) {
              continue;
            }
            const f = frameAt(line.tree, p.pos);
            shells.push([
              p.pos,
              p.pos + sizeOf(childBy(f.content, f.index).node),
            ]);
          }
        }
      }
      const removed = new ByWriter(
        on ? (item.after.lines[root]?.weave.parts ?? []) : [],
        ({ gone }) => gone.includes(id)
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
    frame = unique({ ...frame, lines, doc: { ...frame.doc, roots } }, revived);
  }
  return { ...frame, order: base.order + 1 };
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
    data.version !== 1 ||
    data.epoch !== rec.epoch ||
    data.actor !== rec.actor ||
    data.writer !== rec.writer ||
    data.schema !== rec.state.schema.id ||
    data.document !== data.room ||
    data.changes.length !== data.order ||
    !Number.isSafeInteger(data.clock) ||
    data.clock < 0 ||
    engine.order
  ) {
    invalid();
  }
  let before = engine.open(fromJSON(data.seed));
  for (const change of data.changes) {
    const op = turnOf(change);
    if (op) {
      before = switchLocal(before, items, op);
      if (op.patches) {
        before = {
          ...applyLocal(before, change.id, canonicalParse<Step[]>(op.patches))
            .frame,
          order: before.order,
        };
      }
    } else {
      const { frame: after, size } = applyLocal(
        before,
        change.id,
        change.steps,
        change.plans
      );
      items.set(change.id, {
        change,
        before,
        after,
        size: change.size ?? size,
      });
      before = after;
    }
  }
  if (!same(rec.wrap(before).toJSON(), rec.state.doc.toJSON())) invalid();
  rec.engine = before;
  rec.changes.splice(0, rec.changes.length, ...data.changes);
  rec.clock = data.clock;
  rec.connect(data.room);
}
