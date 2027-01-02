import { recall } from '../../model/types';
import {
  type Home,
  birthOf,
  isExtraAt,
  lineAt,
  matesOf,
  namesOf,
  wrapsAt,
} from './core';
import {
  type Frame,
  type Open,
  type Piece,
  type Pos,
  CLOSE,
  endOf,
  frameAt,
  isClose,
  isOpen,
  pieceSize,
  resolve,
  same,
  shared,
  sliceTree,
} from './doc';
import { type Edit, inOrder, patch } from './edit';
import { type Ranges, mergeRanges, neededEdits } from './fit';
import {
  must,
  Calm,
  type LoomHost,
  MAX_PASSES,
  type Range,
  type Repair,
  type Shown,
  WIDE,
  type Window,
  hidesText,
  isInline,
  widened,
} from './loom-helpers';
import { Between, type Item, OUTSIDE, condensed, mend } from './mend';
import { type Token, partsOf, refuseOp } from './op';
import { type Names, hashOf } from './persistent';
import { RESERVED, named } from './schema';
import {
  type ElementJSON,
  type NodeJSON,
  type Props,
  type Tree,
  childAt,
  childBy,
  contentOf,
  eachChild,
  elementId,
  isText,
  sizeOf,
  typeOf,
  typesBetween,
} from './tree';
import {
  type Place,
  type Span,
  type Weave,
  NONE,
  REPAIR,
  SETTLED,
} from './weave';

export interface LoomRepairHost extends LoomHost {
  readonly near: number;
  /** The root before the operation, and after its last step. */
  readonly first: Weave;
  readonly before: Weave;
  readonly tree: Tree;
  made: Names<Home>;
  readonly removed: Range[];
  unchecked: Ranges;
  disputed: boolean;
  unpaired: boolean;
  checking: boolean;
  homeOf(id: string): Home | undefined;
  claimsOf(span: Span): readonly string[];
  show(span: Span, rank: number, shown?: boolean): void;
  refresh(rank: number): void;
  written(span: Span): readonly Piece[];
  old(span: Span): { from: Pos; to: Pos; shown: boolean; owed: boolean } | null;
  gapAt(rank: number): Pos;
  isOwed(frame: Frame): boolean;
  unmake(rank: number): void;
  commit(): void;
  isKept(start: Pos): boolean;
  isRevived(start: Pos): boolean;
}
const coversWindow = (a: Window, b: Window) =>
  a.from <= b.from && b.to <= a.to && a.path.length <= b.path.length;
export function pairLoom(host: LoomRepairHost): void {
  const extra: Range[] = [...host.unchecked];
  const tried: Window[] = [];
  host.unpaired = false;
  let full = false;
  for (;;) {
    const groups = full
      ? [[windowOf(host, [0, host.tree.size])]]
      : groupsOf(host, extra);
    const debts = host.weave.debts.size;
    const stripped = groups.filter((w) => stripRepairs(host, w)).length;
    if (stripped && host.weave.debts.size < debts) continue;
    // Windows have integral endpoints and bounded depth. Never retry a plan already covered by an ancestor.
    const windows = groups.flat();
    const hasFresh =
      full ||
      !tried.length ||
      windows.some((w) => !tried.some((p) => coversWindow(p, w)));
    if (!stripped && hasFresh) {
      const outer = groups.flatMap((group) => pairIn(host, group));
      if (!outer.length) return;
      if (!full && outer.every(([a, b]) => a >= 0 && b <= host.tree.size)) {
        tried.push(...windows);
        extra.push(...outer);
        continue;
      }
    }
    if (full) refuseOp('nonterminating-repair', 'Cannot pair the root');
    full = true;
  }
}
function groupsOf(host: LoomRepairHost, extra: readonly Range[]): Window[][] {
  const ranges: Range[] = [...extra, ...host.removed];
  for (const rank of host.dirty) {
    const span = host.weave.spans.get(rank);
    if (!span) continue;
    const old = host.old(span);
    const { hidden } = span;
    const isTextOnly = hidden !== null && hidesText(span);
    if (
      old &&
      (old.shown || old.owed || !isTextOnly || !host.moved.has(rank))
    ) {
      ranges.push([old.from, old.to]);
    }
    if (!old || host.moved.has(rank)) {
      const pos = host.gapAt(rank);
      ranges.push([pos, pos]);
    }
  }
  const windows = [...ranges, ...owedNear(host, ranges)]
    .map((range) => windowOf(host, range))
    .sort(
      (a, b) => a.from - b.from || b.to - a.to || a.path.length - b.path.length
    );
  const kept: Window[] = [];
  for (const window of windows) {
    const { frame, from, to } = window;
    const last = kept.findLast((w) => w.frame.start <= from);
    const inside = kept.some(
      (w) =>
        w.from < frame.start &&
        frame.start <= w.to &&
        w.frame !== frame &&
        w.frame.start < frame.start &&
        to < w.to
    );
    if (inside) continue;
    if (last && last.frame.start === frame.start && from <= last.to) {
      last.to = Math.max(last.to, to);
    } else kept.push({ ...window });
  }
  const groups = new Map<Pos, Window[]>();
  for (const window of kept) {
    recall(groups, window.frame.start, () => []).push(window);
  }
  return [...groups.values()];
}
function owedNear(host: LoomRepairHost, ranges: readonly Range[]): Range[] {
  const { debts, spans } = host.before;
  if (!debts.size) return [];
  const blocks = ranges.map(([from, to]): Range => {
    const [a, b] = [from, to].map((pos) => resolve(host.tree, pos));
    const outer = must(a).slice(0, shared(must(a), must(b)));
    const rule = outer.findIndex(
      ({ node }) => node && host.schema.isGoverned(node.type)
    );
    const depth = outer
      .slice(0, rule === -1 ? undefined : rule)
      .findLastIndex(({ content }) => content.count > WIDE);
    const [first, last] = [must(a), must(b)].map((path) =>
      must(path[Math.max(depth, 0)])
    );
    const { content, index, childStart, start } = must(first);
    const before = childStart === from && index > 0;
    const low = before
      ? childStart - sizeOf(childBy(content, index - 1).node)
      : childStart;
    const next = must(last).index < content.count;
    return [
      low,
      next
        ? must(last).childStart +
          sizeOf(childBy(content, must(last).index).node)
        : start + content.size,
    ];
  });
  return mergeRanges(blocks).flatMap(([low, high]) => {
    const out: Range[] = [];
    const [left, right] = [
      low > 0 ? must(spans.at(low - 1)).key : undefined,
      spans.at(high)?.key ?? Infinity,
    ];
    for (const { key } of debts.from(left)) {
      if (key > right) break;
      const { start, value } = must(spans.floor(key));
      out.push([start, start + (value.shown ? value.size : 0)]);
    }
    return out;
  });
}
function windowOf(host: LoomRepairHost, [from, to]: Range): Window {
  const a = resolve(host.tree, from);
  const b = from === to ? a : resolve(host.tree, to);
  let depth = shared(a, b) - 1;
  while (
    depth > 0 &&
    (host.schema.isTextblock(must(a[depth]).node) ||
      must(a[depth]).content.size <= host.near ||
      host.isOwed(must(a[depth])))
  ) {
    depth -= 1;
  }
  const frame = must(a[depth]);
  const { content, start } = frame;
  const low = from - start - host.near;
  const high = to - start + host.near;
  const last = high < content.size ? childAt(content, high) : null;
  return {
    frame,
    path: a.slice(0, depth + 1),
    from: low > 0 ? start + childAt(content, low).start : start,
    to: start + (last ? last.start + sizeOf(last.node) : content.size),
  };
}
function edgesOf(
  host: LoomRepairHost,
  { from, to }: Window
): readonly [number | null, number | null] {
  const { before, weave } = host;
  const left = from > 0 ? weave.endAt(must(before.tokenAt(from - 1))) : null;
  const token = before.tokenAt(to);
  return [left, token && weave.startAt(token)];
}
function pairIn(host: LoomRepairHost, windows: readonly Window[]): Range[] {
  const { frame, path } = must(windows[0]);
  const items: Item[] = [];
  const ends: Array<{ count: number; stop: number | null }> = [];
  const known: Shown = { on: true, by: NONE, was: true };
  const calm = new Calm((from, to) => outline(host, items, from, to, known));
  windows.forEach((window, i) => {
    const previous = windows[i - 1];
    if (previous) {
      outline(host, items, previous.to, window.from, { ...known, blind: true });
    }
    const { weave } = host;
    const count = items.length;
    const [left, stop] = edgesOf(host, window);
    let next = left === null ? weave.spans.first() : weave.spans.above(left);
    for (; next && next.key !== stop; next = weave.spans.above(next.key)) {
      const range = unchanged(host, next);
      if (range) calm.add(next.value, range, isTextRange(host, next, range));
      else {
        calm.end();
        itemize(host, items, next);
      }
    }
    calm.end();
    items.push(...condensed(items.splice(count)));
    ends.push({ count: items.length, stop });
  });
  const around = () =>
    path.slice(1).flatMap((outer) =>
      [outer.start - 1, endOf(outer) - 1].map((pos) => {
        const token = must(host.before.tokenAt(pos));
        return token[0] === REPAIR ? '' : lineAt(host.run, host.root, token);
      })
    );
  const result = mend(
    host.schema,
    frame.node?.type ?? null,
    around,
    ({ token, line }) => isExtraAt(host.run, token, must(line)),
    items
  );
  const { start, node, content } = frame;
  const { from, to } = must(windows[0]);
  const all = from === start && to === start + content.size;
  if (result === OUTSIDE) return [[start - 1, endOf(frame)]];
  if (result.loose && !all) return windows.map(widened);
  if (node) {
    const empty = all && !result.on.includes(true);
    if (
      result.loose ||
      (empty && wrapsAt(host.run, must(host.before.tokenAt(start - 1))))
    ) {
      return [[start - 1, endOf(frame)]];
    }
  }
  const { weave } = host;
  result.on.forEach((on, i) => {
    const { kind, token } = must(items[i]);
    if (kind !== 'open' && kind !== 'close') return;
    if (must(items[i]).on === on) return;
    const rank = must(weave.startAt(token));
    weave.endAt(token);
    const span = { ...must(weave.spans.get(rank)), forced: true };
    const id = on && kind === 'open' ? newIdOf(host, span, token) : null;
    host.show(id ? { ...span, refit: { id } } : span, rank, on);
    if (id) host.refresh(rank);
  });
  for (const at of result.closes) {
    const end = must(ends.find(({ count }) => at <= count));
    const next =
      at < end.count ? weave.startAt(must(items[at]).token) : end.stop;
    const after = next === null ? weave.spans.last() : weave.spans.below(next);
    host.dirty.add(weave.insertRepair(after?.key ?? null, [CLOSE]));
  }
  return [];
}
/** The id for an element that comes back while another one has its own. */
function newIdOf(host: LoomRepairHost, span: Span, token: Token) {
  const { root, run } = host;
  const [piece] = span.hidden ?? birthOf(run, root, [...token, 1]);
  const { open } = piece as Open;
  const home = host.homeOf(open.id as string);
  if (!home || same(home.token, token)) return null;
  const id = `${RESERVED}${token.join('.')}`;
  host.made = host.made.with(id, { root, token });
  return id;
}
function stripRepairs(
  host: LoomRepairHost,
  windows: readonly Window[]
): boolean {
  const { weave } = host;
  if (!weave.debts.size) return false;
  const found = windows.flatMap((window) => {
    const [left, stop] = edgesOf(host, window);
    const ranks: number[] = [];
    for (const { key } of weave.debts.from(left ?? undefined)) {
      if (stop !== null && key >= stop) break;
      if (key !== left) ranks.push(key);
    }
    return ranks;
  });
  for (const rank of found) {
    const span = must(weave.spans.get(rank));
    host.disputed = true;
    if (span.writer === REPAIR) {
      host.unmake(rank);
      continue;
    }
    const next = { ...span, refit: null, forced: false };
    host.show(next, rank);
    if (span.refit) host.refresh(rank);
  }
  return found.length > 0;
}
function isTextRange(
  host: LoomRepairHost,
  { value }: Place,
  [from, to]: Range
): boolean {
  if (value.hidden) return true;
  const { node, start, content } = frameAt(host.tree, from);
  return host.schema.isTextblock(node) && to <= start + content.size;
}
function unchanged(
  host: LoomRepairHost,
  { key, value: span }: Place
): Range | null {
  const { bracket, forced, hidden, shown } = span;
  const isNew = [host.dirty, host.moved, host.rewritten].some((set) =>
    set.has(key)
  );
  if (isNew || bracket || forced) return null;
  if (hidden && !hidesText(span)) return null;
  const old = host.old(span);
  return old?.shown === shown ? [old.from, old.to] : null;
}
function itemize(
  host: LoomRepairHost,
  items: Item[],
  { key, value: span }: Place
): void {
  if (span.bracket) return;
  const old = host.old(span);
  const how: Shown = {
    on: span.shown,
    by: host.claimsOf(span),
    // What a checkpoint had dropped was hidden before it comes back.
    was:
      host.first.find(span.writer, span.at)?.value.shown ??
      (span.gone === SETTLED ? false : undefined),
    news: !span.shown && !host.isPast(span),
  };
  if (old?.shown && !host.rewritten.has(key)) {
    outline(host, items, old.from, old.to, how);
    return;
  }
  let { at } = span;
  for (const piece of span.hidden ?? host.written(span)) {
    const token = [span.writer, at] as const;
    if (isOpen(piece)) shellItem(host, items, 'open', token, how, piece.open);
    else if (isClose(piece)) shellItem(host, items, 'close', token, how);
    else {
      const inline = isInline(host.schema, piece);
      const kind = inline ? 'inline' : 'block';
      const types = [typeOf(piece)];
      items.push({ kind, token, ...how, types });
    }
    at += pieceSize(piece);
  }
}
function shellItem(
  host: LoomRepairHost,
  items: Item[],
  kind: 'open' | 'close',
  token: Token,
  how: Shown,
  head?: Props
): void {
  const types = head ? [head.type as string] : [];
  if (token[0] === REPAIR) {
    items.push({ kind, token, ...how, types, line: '' });
    return;
  }
  const line = lineAt(host.run, host.root, token);
  const half = head !== undefined && head.id !== line;
  const by = namesOf(host.run, how.by, token);
  const mates = matesOf(host.run, by, token);
  const joins = mates.filter(([name, mate]) => {
    const other = partsOf(mate);
    return head
      ? meetTokens(host, other, token, name)
      : meetTokens(host, token, other, name);
  });
  items.push({
    kind,
    token,
    ...how,
    by,
    types,
    line,
    half,
    joins,
    mates: mates.map(([, mate]) => mate),
    wraps: wrapsAt(host.run, token),
  });
}
function meetTokens(
  host: LoomRepairHost,
  close: Token,
  open: Token,
  name: string
): boolean {
  const [first, last] = [close, open].map((token) => host.weave.find(...token));
  if (!first || !last || last.key < first.key) return false;
  const hides = (span: Span, at: number) =>
    !span.shown &&
    namesOf(host.run, host.claimsOf(span), [span.writer, at]).includes(name);
  if (!hides(first.value, close[1]) || !hides(last.value, open[1])) {
    return false;
  }
  const between = new Between();
  for (const { key, value: span } of host.weave.spans.from(first.key)) {
    if (key > last.key || between.isSure) break;
    if (span.bracket) continue;
    if (span.shown) {
      between.show();
      continue;
    }
    let { at } = span;
    for (const piece of span.hidden ?? host.written(span)) {
      const isBetween =
        !(key === first.key && at <= close[1]) &&
        !(key === last.key && at >= open[1]);
      const kind = isOpen(piece) ? 'open' : isClose(piece) ? 'close' : null;
      if (kind && isBetween && hides(span, at)) between.hide(kind);
      at += pieceSize(piece);
    }
  }
  return !between.shows;
}
function outline(
  host: LoomRepairHost,
  items: Item[],
  from: Pos,
  to: Pos,
  how: Shown
): void {
  const token = (pos: Pos): Token => must(host.before.tokenAt(pos));
  const walk = (content: Tree, base: Pos): void => {
    let low = Math.max(from - base, 0);
    let high = Math.min(to - base, content.size);
    if (low >= high) return;
    const partial = (pos: Pos) => {
      const { node, start } = childAt(content, pos);
      const end = start + sizeOf(node);
      const whole = start >= low && end <= high;
      return whole || isText(node) ? null : { node, start, end };
    };
    const enter = ({ node, start }: { node: ElementJSON; start: number }) => {
      const [open, close] = [base + start, base + start + sizeOf(node) - 1];
      if (open >= from) shellItem(host, items, 'open', token(open), how, node);
      walk(contentOf(node), open + 1);
      if (close < to) shellItem(host, items, 'close', token(close), how);
    };
    const first = partial(low);
    const last = partial(high - 1);
    if (first) {
      enter(first);
      low = first.end;
    }
    if (last && last.start !== first?.start) high = last.start;
    const add = (kind: Item['kind'], at: Pos, types: readonly string[]) =>
      items.push({ kind, token: token(base + at), ...how, types });
    const isWithin = (type: string): boolean =>
      type === 'text' || host.schema.type(type).spec.inline === true;
    /** Children between two places that are all part of a text, or all blocks. */
    const addAll = (start: number, end: number, types: readonly string[]) => {
      if (types.every(isWithin)) {
        add('inline', start, types);
        return;
      }
      const child = childAt(content, start);
      const next = child.start + sizeOf(child.node);
      add('block', start, [typeOf(child.node)]);
      if (next < end) add('block', next, typesBetween(content, next, end));
    };
    if (low < high) {
      const types = typesBetween(content, low, high);
      if (types.every(isWithin) || !types.some(isWithin)) {
        addAll(low, high, types);
      } else {
        // Text between blocks is an item of its own, wherever the spans are cut.
        let start = low;
        let kinds: string[] = [];
        eachChild(content, low, high, (child, at, _index, end) => {
          if (at >= high || end <= low) return;
          const type = typeOf(child);
          if (kinds[0] !== undefined && isWithin(kinds[0]) !== isWithin(type)) {
            addAll(start, at, kinds);
            [start, kinds] = [at, []];
          }
          if (!kinds.includes(type)) kinds.push(type);
        });
        addAll(start, high, kinds);
      }
    }
    if (last && last.start !== first?.start) enter(last);
  };
  walk(host.tree, 0);
}
export function checkLoomGrammar(host: LoomRepairHost, repair?: Repair): void {
  host.checking = true;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const found = neededEdits(host.schema, host.tree, host.unchecked, host);
    if (!found.length) return;
    const edits = inOrder(
      named(host.schema, found, repair?.name ?? namer(host))
    );
    if (repair?.owns(host.root, edits)) repair.apply(host.root, edits);
    else deriveEdits(host, edits);
    host.commit();
  }
  refuseOp('malformed', 'The repair did not settle');
}
function namer(host: LoomRepairHost): (type: string, pos: Pos) => string {
  const used = new Set<string>();
  return (type, pos) => {
    const frame = frameAt(host.tree, pos);
    const { node, content, index } = frame;
    const left = index ? childBy(content, index - 1).node : null;
    const place = `${node ? elementId(node) : ''}/${left && !isText(left) ? elementId(left) : ''}`;
    const name = hashOf(`${host.root}/${place}/${type}`).toString(36);
    for (let i = 0; ; i += 1) {
      const id = `${RESERVED}${name}${i ? `-${i}` : ''}`;
      const taken = host.homeOf(id);
      if (used.has(id) || (taken && isTaken(host, taken))) continue;
      used.add(id);
      return id;
    }
  };
}
/** Whether an element with a generated name is there. Only a repair gives such a name, and it can make the same one again. */
function isTaken(host: LoomRepairHost, { root, token }: Home): boolean {
  return root !== host.root || host.weave.positionOf(token)?.shown === true;
}
function deriveEdits(host: LoomRepairHost, edits: readonly Edit[]): void {
  const { weave, before } = host;
  for (let i = edits.length - 1; i >= 0; i -= 1) {
    const { from, insert } = must(edits[i]);
    if (!insert) continue;
    const after = from > 0 ? weave.endAt(must(before.tokenAt(from - 1))) : null;
    const rank = weave.insertRepair(after, insert);
    host.dirty.add(rank);
    rememberPieces(host, insert, must(weave.spans.get(rank)));
  }
  for (const { from, to, attrs } of edits) {
    for (const run of before.runsIn(from, to, true)) {
      for (const rank of weave.isolate(run)) {
        const span = must(weave.spans.get(rank));
        if (attrs && span.writer !== REPAIR) {
          const refit = { ...span.refit, ...attrs };
          weave.put(rank, { ...span, refit });
          host.refresh(rank);
        } else if (attrs) {
          const { from: start, to: end } = must(host.old(span));
          const pieces = sliceTree(host.tree, start, end);
          host.dirty.add(weave.insertRepair(rank, patch(pieces, attrs, true)));
          host.unmake(rank);
        } else if (span.writer === REPAIR) host.unmake(rank);
        else host.show({ ...span, forced: true }, rank, false);
      }
    }
  }
}
function rememberPieces(
  host: LoomRepairHost,
  pieces: readonly Piece[],
  { writer, at }: Span
): void {
  let pos = at;
  const visit = (node: NodeJSON): void => {
    if (isText(node)) return void (pos += node.text.length);
    const curPos = pos;
    pos += 1;
    host.made = host.made.with(elementId(node), {
      root: host.root,
      token: [writer, curPos],
    });
    const { children } = node;
    if (!children) return;
    children.forEach(visit);
    pos += 1;
  };
  for (const piece of pieces) {
    if (isClose(piece)) pos += 1;
    else if (isOpen(piece)) visit(piece.open as ElementJSON);
    else visit(piece);
  }
}
