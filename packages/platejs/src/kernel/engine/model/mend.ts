import { recall } from '../../model/types';
import { must } from './loom-helpers';
import { type Token, idOf } from './op';
import { holds, type Schema } from './schema';

export interface Item {
  readonly kind: 'open' | 'close' | 'inline' | 'block';
  readonly token: Token;
  readonly on: boolean;
  readonly by: readonly string[];
  readonly joins?: ReadonlyArray<readonly [by: string, mate: string]>;
  readonly mates?: readonly string[];
  readonly types: readonly string[];
  readonly line?: string;
  readonly half?: boolean;
  readonly wraps?: boolean;
  readonly blind?: boolean;
  /** Whether it showed before the operation. Missing for what the operation brought. */
  readonly was?: boolean | undefined;
  /** Whether something hides it that the author of the operation had not seen. */
  readonly news?: boolean;
}
export interface Mended {
  readonly on: readonly boolean[];
  readonly closes: readonly number[];
  readonly loose: boolean;
}
export const OUTSIDE = 'outside';
/** Whether one deletion hid an element that is empty now, or the halves of a split that it joined again. */
export const isSpent = (
  a: Pick<Item, 'kind' | 'line' | 'by' | 'joins'>,
  b: Pick<Item, 'kind' | 'line' | 'by' | 'token'>
): boolean =>
  a.kind !== b.kind &&
  a.line === b.line &&
  (a.kind === 'open'
    ? a.by.some((name) => b.by.includes(name))
    : a.joins?.some(
        ([name, mate]) => mate === idOf(...b.token) && b.by.includes(name)
      ) === true);
/**
 * The items as they are without what a checkpoint can have dropped. Two hidden shells that only stand for something
 * deleted before this operation count as one deleted block.
 */
export function condensed(items: readonly Item[]): Item[] {
  const out: Item[] = [];
  /** Hidden shells since the last thing that showed or shows, by their places in the result. */
  let shells: number[] = [];
  for (const item of items) {
    const { kind, on, was } = item;
    const isShell = kind === 'open' || kind === 'close';
    const place = shells.at(-1);
    const left = place === undefined ? undefined : must(out[place]);
    if (on || was !== false) shells = [];
    else if (isShell && left && isSpent(left, item)) {
      shells.pop();
      const { token, by, news } = left;
      out.length = must(place);
      const isNews = news || item.news;
      out.push({
        ...{ kind: 'block', on, token, by, was, types: [] },
        ...(isNews && { news: true }),
      });
      continue;
    } else if (isShell) shells.push(out.length);
    out.push(item);
  }
  return out;
}
export class Between {
  readonly #open = [false];
  show(): void {
    this.#open[this.#open.length - 1] = true;
  }
  hide(kind: Item['kind']): void {
    if (kind === 'open') this.#open.push(false);
    else if (kind === 'close' && this.#open.length > 1) this.#open.pop();
  }
  get isSure(): boolean {
    return must(this.#open[0]);
  }
  get shows(): boolean {
    return this.#open.includes(true);
  }
}
interface Waiting {
  readonly open: number;
  spare?: number;
  /** Whether another half of the same element began inside. */
  isOuter?: boolean;
}
interface Pairs {
  readonly paired: ReadonlySet<number>;
  readonly root: (line: string) => string;
}
function pairUp(items: readonly Item[], on: readonly boolean[]): Pairs {
  const joined = new Map<string, string>();
  const root = (line: string): string => {
    let at = line;
    for (let next = joined.get(at); next !== undefined; next = joined.get(at)) {
      at = next;
    }
    return at;
  };
  const paired = new Set<number>();
  const places = new Map<string, number>();
  items.forEach(({ kind, token }, i) => {
    if (kind === 'open' && !on[i]) places.set(idOf(...token), i);
  });
  const isApart = (from: number, to: number, name: string): boolean => {
    const between = new Between();
    for (let i = from + 1; i < to && !between.isSure; i += 1) {
      const { kind, by } = must(items[i]);
      if (on[i]) between.show();
      else if (by.includes(name)) between.hide(kind);
    }
    return between.shows;
  };
  items.forEach(({ kind, joins, line }, close) => {
    if (on[close] || kind !== 'close') return;
    for (const [name, mate] of joins ?? []) {
      const open = places.get(mate);
      if (open === undefined || open < close) continue;
      if (!must(items[open]).by.includes(name) || isApart(close, open, name)) {
        continue;
      }
      paired.add(close).add(open);
      const [a, b] = [root(must(line)), root(must(must(items[open]).line))];
      if (a !== b) joined.set(b, a);
    }
  });
  const waiting = new Map<string, number[]>();
  items.forEach(({ kind, by, line }, i) => {
    if (on[i] || paired.has(i) || (kind !== 'open' && kind !== 'close')) return;
    for (const name of by) {
      const key = `${name}/${root(must(line))}`;
      const opens = recall(waiting, key, () => []);
      if (kind === 'open') {
        opens.push(i);
        continue;
      }
      const open = opens.pop();
      if (open !== undefined && !on.slice(open, i).includes(true)) {
        paired.add(open).add(i);
      }
    }
  });
  return { paired, root };
}
export function mend(
  schema: Schema,
  parent: string | null,
  /** Lines of the container and of everything around it, at both ends. */
  around: () => readonly string[],
  /** True for a close that only stands in for another one. */
  isExtra: (close: Item) => boolean,
  items: readonly Item[]
): Mended | typeof OUTSIDE {
  /** Hidden opens and closes that came back because something needs them. */
  const revived = new Set<number>();
  /** Shells of wrappers that lost their other half, or whose last content was deleted. They stay away. */
  const dropped = new Set<number>();
  /** Nothing comes back twice. So every round of the loop below settles at least one more token, and it ends. */
  const isTried = (i: number): boolean => revived.has(i) || dropped.has(i);
  let on: boolean[] = [];
  /** Visible shells without a partner. */
  let loose: number[] = [];
  const halved: number[] = [];
  let outer: readonly string[] | undefined;
  const isAround = (line: string, root: Pairs['root']): boolean =>
    (outer ??= around()).some((name) => root(name) === line);
  const isTextblock = (i: number): boolean =>
    schema.types.get(must(must(items[i]).types[0]))?.textblock === true;
  /** A token that the answer depends on stands outside, such as one half of a removed boundary. */
  let isTorn = items.some(({ joins }) =>
    joins?.some(
      ([, mate]) => !items.some(({ token }) => idOf(...token) === mate)
    )
  );
  /** Nobody wants a wrapper back whose author has undone it, also when someone gave it another close. */
  const isUndone = (open: number): boolean => {
    const { wraps, by } = must(items[open]);
    return wraps === true && by.some((name) => name.startsWith('+'));
  };
  /**
   * True for halves of a container whose own shell somebody took away. The split has nothing left to divide. What is
   * in it stands alone, or asks for the container again when it cannot.
   */
  const isUnwrapped = (open: number): boolean => {
    if (isTextblock(open)) return false;
    const own = items.filter(({ line }) => line === must(items[open]).line);
    const deletions = new Set(
      own.flatMap(({ kind, half, by }) =>
        kind === 'open' && !half
          ? by.filter((name) => !name.startsWith('+'))
          : []
      )
    );
    return own.some(
      ({ kind, by }) =>
        kind === 'close' && by.some((name) => deletions.has(name))
    );
  };
  /** A close in between belongs to something further out, so it does not count. */
  const hasContent = (from: number, to: number): boolean => {
    for (let i = from + 1; i < to; i += 1) {
      if (on[i] && must(items[i]).kind !== 'close') return true;
    }
    return false;
  };
  /**
   * Whether a wrapper without content goes. It does when a deletion took the last element in it, and it stays away then.
   * One whose content was only moved out stays, and so does one around something whose insertion was undone.
   */
  const isEmptied = (from: number, to: number): boolean => {
    const { was: wasThere } = must(items[from]);
    return (
      wasThere === false ||
      items
        .slice(from + 1, to)
        .some(
          ({ kind, by, was, news }) =>
            kind !== 'inline' &&
            by.length > 0 &&
            !by.some((name) => name.startsWith('+')) &&
            (was !== false || (wasThere === undefined && news === true))
        )
    );
  };
  /** A boundary that comes back does so on both sides, and one of them can stand outside. */
  const isSplit = ({ mates = [] }: Item): boolean =>
    mates.some((mate) => !items.some(({ token }) => idOf(...token) === mate));
  for (;;) {
    on = items.map((item, i) => (item.on || revived.has(i)) && !dropped.has(i));
    loose = [];
    const before = dropped.size;
    const pairs = pairUp(items, on);
    const ends = match(pairs);
    if (!ends) return OUTSIDE;
    if (dropped.size > before) continue;
    const result = walk(ends, pairs.root);
    if (!result) continue;
    isTorn ||= items.some((item, i) => on[i] && !item.on && isSplit(item));
    return { ...result, loose: result.loose || isTorn };
  }
  /** Finds the close of each visible open. Null when a boundary without a partner belongs further out. */
  function match({ paired, root }: Pairs): Map<number, number> | null {
    const ends = new Map<number, number>();
    /**
     * The opens that each line waits with, and the first hidden close that could end each. There are more when one half
     * of an element stands in another.
     */
    const current = new Map<string, Waiting[]>();
    const keep = (open: number, close: number): void => {
      on[open] = true;
      on[close] = true;
      ends.set(open, close);
    };
    /** One half of a shell shows. It stays when there is something in it. */
    const keepHalf = (open: number, close: number): void => {
      const whole = must(on[open]) && !must(items[open]).half;
      const hasBody = hasContent(open, close) && !isUnwrapped(open);
      const returns = !on[open] || !on[close];
      isTorn ||= hasBody && returns && isPart(open, root);
      if (hasBody || whole) keep(open, close);
      else {
        on[open] = false;
        on[close] = false;
      }
    };
    for (const [i, { kind, line: name }] of items.entries()) {
      if (paired.has(i) || (kind !== 'open' && kind !== 'close')) continue;
      const line = root(must(name));
      const list = current.get(line) ?? [];
      const last = list.at(-1);
      const { open, spare } = last ?? {};
      if (kind === 'open') {
        const waits = open !== undefined && on[open];
        // Nothing closed the last one yet. A hidden open in between says nothing new.
        if (waits && !on[i] && spare === undefined) continue;
        if (last && waits && on[i]) last.isOuter = true;
        else list.pop();
        if (waits && !on[i]) keepHalf(open, must(spare));
        current.set(line, [...list, { open: i }]);
        continue;
      }
      if (last && !on[i]) {
        // A close that shows may still come, also when someone put it in the place of this one.
        last.spare ??= i;
        continue;
      }
      list.pop();
      if (open === undefined) {
        if (isAround(line, root)) return null;
        if (on[i]) loose.push(i);
        on[i] = false;
      } else if (on[open]) {
        // A wrapper goes away with everything that was in it, and an empty half when its close had to come back.
        const { half, wraps } = must(items[open]);
        const drops = wraps ? isEmptied(open, i) : half && revived.has(i);
        if (drops && !hasContent(open, i)) {
          dropped.add(open).add(i);
          on[open] = false;
          on[i] = false;
        } else keep(open, i);
      } else if (on[i] && isUndone(open)) on[i] = false;
      else if (on[i]) keepHalf(open, i);
    }
    for (const [line, list] of current) {
      for (const { open, spare, isOuter } of list) {
        if (spare !== undefined) {
          if (on[open]) keepHalf(open, spare);
        } else if (on[open]) {
          loose.push(open);
          if (isOuter || !must(items[open]).wraps) continue;
          halved.push(open);
          dropped.add(open);
        } else if (isAround(line, root)) return null;
      }
    }
    return ends;
  }
  /** Reads the visible stream once. Null means that a hidden token had to come back, so everything starts over. */
  function walk(
    ends: ReadonlyMap<number, number>,
    root: Pairs['root']
  ): Mended | null {
    const starts = new Map([...ends].map(([open, close]) => [close, open]));
    const closes: number[] = [];
    /** Opens that end before the close they were paired with. */
    const early: number[] = [];
    const stack: Array<{ open: number; end: number; crossed: boolean }> = [];
    const top = () => stack.at(-1);
    let found = false;
    /** Ends an element before an item. Its own close comes back when it is hidden right there. */
    const close = (open: number, at: number): void => {
      const line = root(must(must(items[open]).line));
      for (let k = at - 1; k > open && !on[k]; k -= 1) {
        const { kind, by, line: own } = must(items[k]);
        const deleted = by.some((name) => !name.startsWith('+'));
        if (kind !== 'close' || !deleted || root(must(own)) !== line) continue;
        // It came back before and found another partner.
        if (isTried(k)) continue;
        revived.add(k);
        found = true;
        return;
      }
      isTorn ||= must(items[at - 1]).blind === true;
      closes.push(at);
    };
    /** An element without a close ends after its first child. */
    const finish = (at: number): void => {
      while (top() && must(top()).end < 0 && !isTextblock(must(top()).open)) {
        pop(at, true);
      }
    };
    const pop = (at: number, needsClose: boolean): void => {
      const { open, end } = must(stack.pop());
      // The close further on is perhaps not its own one, but that of a half that stands outside.
      if (needsClose && end >= 0) early.push(open);
      if (needsClose) close(open, at);
      // An outer element that ended in the middle of this one ends now.
      while (top()?.crossed) close(must(stack.pop()).open, at);
    };
    for (let i = 0; i < items.length; i += 1) {
      if (!on[i]) continue;
      const { kind, types, blind } = must(items[i]);
      if (kind === 'close') {
        const depth = stack.findIndex(({ open }) => open === starts.get(i));
        if (depth === -1) {
          on[i] = false;
          continue;
        }
        while (stack.length > depth + 1 && must(top()).end < 0) pop(i, true);
        if (found) return null;
        if (stack.length === depth + 1) {
          pop(i + 1, false);
          finish(i + 1);
        } else {
          must(stack[depth]).crossed = true;
          on[i] = false;
        }
        continue;
      }
      const inText = top() !== undefined && isTextblock(must(top()).open);
      // A text block never holds a block. An inline element is part of its text.
      if (
        inText &&
        kind !== 'inline' &&
        !types.every((type) => type === 'text' || schema.type(type).spec.inline)
      ) {
        pop(i, true);
      }
      if (found) return null;
      const holder = top()
        ? must(must(items[must(top()).open]).types[0])
        : parent;
      const isText = kind === 'inline';
      const stray = isText
        ? null
        : types.find((type) => !holds(schema, holder, type));
      const isLost = isText ? !inText : stray !== undefined;
      isTorn ||= isLost && blind === true;
      if (isLost && revive(i, holder, stray ?? null)) return null;
      if (isText) continue;
      if (kind === 'open') {
        stack.push({ open: i, end: ends.get(i) ?? -1, crossed: false });
      } else finish(i + 1);
      if (found) return null;
    }
    while (stack.length) pop(items.length, true);
    if (found) return null;
    const unsure = [...loose, ...halved, ...early];
    const isLoose = unsure.some((shell) => isPart(shell, root));
    return { on, closes, loose: isLoose || isTorn };
  }
  /**
   * Whether tokens of this line stand further out. A complete line has the open of the element itself, one more for
   * each half, and as many closes. So do several lines that a deletion has joined.
   */
  function isPart(shell: number, root: Pairs['root']): boolean {
    const own = root(must(must(items[shell]).line));
    const line = items.filter(
      (it) => it.line !== undefined && root(it.line) === own
    );
    const opens = line.filter(({ kind }) => kind === 'open');
    const closes = line.filter((it) => it.kind === 'close' && !isExtra(it));
    return opens.length !== closes.length || opens.every(({ half }) => half);
  }
  /**
   * Brings back the hidden elements around an item that has no place without them, and no more than it needs. The
   * closest ones win. A null type stands for text.
   */
  function revive(i: number, holder: string | null, stray: string | null) {
    type Chain = readonly number[];
    const shorter = (a: Chain | undefined, b: Chain) =>
      a && a.length <= b.length ? a : b;
    /** The shortest way to put the item into an element of each type. */
    const ways = new Map<string, Chain>();
    let whole: Chain | undefined;
    let longest: Chain = [];
    let skip = 0;
    for (let k = i - 1; k >= 0 && !on[k]; k -= 1) {
      const { kind, types } = must(items[k]);
      if (kind === 'close') skip += 1;
      else if (kind === 'open' && skip) skip -= 1;
      else if (kind === 'open' && !isTried(k)) {
        const type = must(types[0]);
        const fits =
          stray === null ? isTextblock(k) : holds(schema, type, stray);
        let way: Chain | undefined = fits ? [k] : undefined;
        for (const [inner, chain] of ways) {
          if (holds(schema, type, inner)) way = shorter(way, [...chain, k]);
        }
        if (!way) continue;
        ways.set(type, shorter(ways.get(type), way));
        if (way.length > longest.length) longest = way;
        if (holds(schema, holder, type)) whole = shorter(whole, way);
      }
    }
    const found = whole ?? longest;
    for (const k of found) revived.add(k);
    return found.length > 0;
  }
}
