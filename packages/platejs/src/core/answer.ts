import { sameJson } from './json';
import { nanoid } from './nanoid';
import { ends, isInline, isTextOnly, span, widthOf } from './read';
import {
  cut,
  diff,
  flat,
  isAlike,
  marksOf,
  patchPlain,
  propsOf,
  rewriteContent,
  shapeOf,
} from './rewrite';
import {
  type EditorState,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  type Props,
  type Span,
  type Transaction,
} from './types';
import { replace } from './verbs';
import { diffTokens } from './word-diff';

type Nodes = readonly NodeJSON[];

// ---- what Markdown cannot say

/** Writes nodes as Markdown and reads them back. */
export type RoundTrip = (nodes: Nodes) => Nodes | null;

/** A word, a sign or an element without text, with the links around it. */
interface Unit {
  readonly atom?: ElementNode;
  readonly marks: Props;
  readonly run: object;
  readonly shells: readonly ElementNode[];
  readonly text: string;
}
const TOKENS = /\s|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
const tokensOf = (text: string): readonly string[] => text.match(TOKENS) ?? [];

function unitsOf(
  state: EditorState,
  nodes: Nodes,
  shells: readonly ElementNode[] = []
): Unit[] {
  return nodes.flatMap((node): Unit[] => {
    if (!isElementNode(node)) {
      const marks = marksOf(node);
      return tokensOf(node.text).map((text) => ({
        marks,
        run: node,
        shells,
        text,
      }));
    }
    return state.schema.nodes[node.type]?.void || !flat(node)
      ? [{ atom: node, marks: {}, run: node, shells, text: '' }]
      : unitsOf(state, node.children, [...shells, node]);
  });
}
function nodesOf(units: readonly Unit[], depth = 0): NodeJSON[] {
  const out: NodeJSON[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const { atom, marks, shells, text } = units[i];
    const shell = shells[depth];
    const last = out.at(-1);
    if (shell) {
      let end = i + 1;
      while (units[end]?.shells[depth] === shell) end += 1;
      out.push({ ...shell, children: nodesOf(units.slice(i, end), depth + 1) });
      i = end - 1;
    } else if (atom) out.push(atom);
    else if (last && isTextNode(last) && sameJson(marksOf(last), marks)) {
      out[out.length - 1] = { ...last, text: last.text + text };
    } else out.push({ ...marks, text });
  }
  return out;
}
const changesOf = (a: string[], b: string[]) =>
  diffTokens(a, b).filter(
    ({ from, newFrom, newTo, to }) => from < to || newFrom < newTo
  );
const shapesIn = (state: EditorState, units: readonly Unit[]): string[] =>
  units.map(({ atom, text }) => (atom ? shapeOf(state, atom) : text));

/** Takes what the answer changed, and the source for all else. */
function mergeProps(source: Props, read: Props, answer: Props): Props {
  const out: Record<string, Json> = {};
  for (const key of new Set([...Object.keys(source), ...Object.keys(answer)])) {
    const value = sameJson(answer[key], read[key]) ? source[key] : answer[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * What an element without text is after it went through Markdown: an element of the same type, or the text that stands
 * for it, which is empty when Markdown leaves it out. This is about one element and not about its type, because an
 * equation can be read back and an empty equation cannot.
 */
function roundTripVoid(
  node: ElementNode,
  roundTrip: RoundTrip
): ElementNode | string {
  const [block] =
    roundTrip([
      { type: 'paragraph', children: [{ text: 'a' }, node, { text: 'b' }] },
    ]) ?? [];
  if (!block || !isElementNode(block)) return '';
  const found = block.children.filter(isElementNode);
  return found.length === 1 && found[0].type === node.type
    ? found[0]
    : flat(block).slice(1, -1);
}

/**
 * Puts back what Markdown left out of a block of text: elements without text, links and marks that it has no sign for,
 * and properties of all of them. It is null when the answer changes text that has such a mark, since nobody can tell
 * whether the mark still holds.
 */
function preserveAtoms(
  state: EditorState,
  source: Nodes,
  answer: Nodes,
  roundTrip: RoundTrip
): NodeJSON[] | null {
  const read = roundTrip([{ type: 'paragraph', children: source }]);
  const [block] = read ?? [];
  return mergeInline(
    state,
    source,
    read?.length === 1 && isElementNode(block) ? block.children : source,
    answer,
    roundTrip
  );
}
/** Units `from` to `to` of what was read back, for these units of the source. */
interface Part {
  /** The units between them that Markdown leaves out. */
  readonly between: number[];
  from: number;
  to: number;
  units: number[];
}
const NOTHING: Unit = { marks: {}, run: {}, shells: [], text: '' };
function mergeInline(
  state: EditorState,
  source: Nodes,
  read: Nodes,
  answer: Nodes,
  roundTrip: RoundTrip
): NodeJSON[] | null {
  const was = unitsOf(state, source);
  const seen = unitsOf(state, read);
  const said = unitsOf(state, answer);
  const seenShapes = shapesIn(state, seen);

  // The source in the words of its Markdown. What Markdown leaves out has no words there.
  const words: string[] = [];
  const owners: number[] = [];
  for (const [index, { atom, text }] of was.entries()) {
    const sign = atom ? roundTripVoid(atom, roundTrip) : text;
    const own =
      typeof sign === 'string'
        ? atom
          ? tokensOf(sign)
          : [sign]
        : [shapeOf(state, sign)];
    for (const word of own) {
      words.push(word);
      owners.push(index);
    }
  }
  /** Runs of read units, each for the units of the source that it stands for. */
  const parts: Part[] = [];
  let next = 0;
  let at = 0;
  const pass = (until: number) => {
    // Each word stands for one unit, or some words stand for the same one.
    for (; at < until; at += 1, next += 1) {
      const owner = owners[at];
      const last = parts.at(-1);
      if (last?.units.at(-1) === owner && last.to === next) last.to += 1;
      else {
        parts.push({ between: [], from: next, to: next + 1, units: [owner] });
      }
    }
  };
  for (const { from, newTo, to } of changesOf(words, seenShapes)) {
    pass(from);
    const units = [...new Set(owners.slice(from, to))].filter(
      (unit) => !parts.at(-1)?.units.includes(unit)
    );
    if (newTo > next) {
      parts.push({ between: [], from: next, to: newTo, units });
    }
    at = to;
    next = newTo;
  }
  pass(words.length);

  const listed = new Set(parts.flatMap(({ units }) => units));
  /** The units that have no words in the Markdown, by the place in it where they would be. */
  const hidden = new Map<number, number[]>();
  let place = 0;
  let from = 0;
  for (const index of was.keys()) {
    if (listed.has(index)) {
      while (place < parts.length && !parts[place].units.includes(index)) {
        place += 1;
      }
      from = parts[place]?.to ?? from;
    } else {
      hidden.set(from, [...(hidden.get(from) ?? []), index]);
      const part = parts[place];
      if (part?.units.some((unit) => unit > index) && part.units[0] < index) {
        part.between.push(index);
      }
    }
  }

  const partAt = parts.flatMap((part) =>
    Array.from({ length: part.to - part.from }, () => part)
  );
  /** The first unit of the source that a read unit stands for. */
  const owned = (index: number): number => partAt[index]?.units[0] ?? -1;
  const known = new Set(seen.flatMap(({ marks }) => Object.keys(marks)));
  /** Whether text has a mark or an element around it that Markdown has no sign for. */
  const isUnsaid = (index: number): boolean => {
    const { atom, marks, shells: around, text } = was[owned(index)] ?? NOTHING;
    return (
      !atom &&
      text.trim() !== '' &&
      (Object.keys(marks).some((name) => !known.has(name)) ||
        around.length > seen[index].shells.length)
    );
  };
  const edits = changesOf(seenShapes, shapesIn(state, said));

  /** The links of the answer, each with what the source has and Markdown cannot say. */
  const shells = new Map<ElementNode, ElementNode>();
  const taken = new Set<ElementNode>();
  const out: Unit[] = [];
  const show = (index: number) => {
    for (const unit of hidden.get(index) ?? []) out.push(was[unit]);
    hidden.delete(index);
  };
  const say = ({ shells: around, ...unit }: Unit) =>
    out.push({
      ...unit,
      shells: around.map((shell) => shells.get(shell) ?? shell),
    });
  /** Gives a link of the answer what its link in the source has besides. */
  const match = (
    shell: ElementNode,
    mine: ElementNode | undefined,
    theirs: ElementNode | undefined
  ) => {
    if (
      shells.has(shell) ||
      mine?.type !== shell.type ||
      theirs?.type !== shell.type
    ) {
      return;
    }
    shells.set(shell, {
      ...mergeProps(propsOf(mine), propsOf(theirs), propsOf(shell)),
      ...(mine.id !== undefined && !taken.has(mine) && { id: mine.id }),
      type: shell.type,
      children: shell.children,
    });
    taken.add(mine);
  };
  /** Whether a part is one unit that Markdown can write. */
  const isPlain = (part: Part): boolean =>
    part.units.length === 1 &&
    part.to === part.from + 1 &&
    Boolean(was[part.units[0]].atom) === Boolean(seen[part.from].atom);
  const isWhole = (part: Part): boolean =>
    !edits.some((edit) =>
      edit.from < edit.to
        ? edit.from < part.to && edit.to > part.from
        : edit.from > part.from && edit.from < part.to
    );

  let i = 0;
  let j = 0;
  /** Goes over units that the answer left as they were, up to `until`. */
  const keep = (until: number) => {
    for (; i < until; i += 1, j += 1) {
      show(i);
      const part = partAt[i];
      const [unit, back] = [said[j], seen[i]];
      if (!isPlain(part)) {
        // What stands for something else goes away again, unless the answer has other words there.
        if (!isWhole(part)) say(unit);
        else if (i === part.from) {
          const { between, to, units } = part;
          for (const each of [...units, ...between].sort((a, b) => a - b)) {
            out.push(was[each]);
          }
          const rest = hidden
            .get(to)
            ?.filter((each) => !between.includes(each));
          if (rest) hidden.set(to, rest);
        }
        continue;
      }
      const own = was[part.units[0]];
      for (const [depth, shell] of unit.shells.entries()) {
        match(shell, own.shells[depth], back.shells[depth]);
      }
      const merged: Unit = {
        ...unit,
        marks: mergeProps(own.marks, back.marks, unit.marks),
        ...(own.atom && back.atom && unit.atom
          ? {
              atom: {
                ...own.atom,
                ...mergeProps(
                  propsOf(own.atom),
                  propsOf(back.atom),
                  propsOf(unit.atom)
                ),
              },
            }
          : {}),
      };
      if (own.shells.length > back.shells.length) {
        out.push({ ...merged, shells: own.shells });
      } else say(merged);
    }
  };
  for (const { from: low, newTo, to: high } of edits) {
    keep(low);
    for (let index = low; index < high; index += 1) {
      if (isUnsaid(index)) return null;
    }
    if (
      low > 0 &&
      high < seen.length &&
      isUnsaid(high) &&
      was[owned(low - 1)]?.run === was[owned(high)].run
    ) {
      return null;
    }
    if (low < high) show(low);
    // All of the words of a link can be new, and it is still the same link when it goes to the same place.
    for (let index = low; index < high; index += 1) {
      for (const [depth, theirs] of seen[index].shells.entries()) {
        const shell = said
          .slice(j, newTo)
          .map(({ shells: around }) => around[depth])
          .find((each) => each && sameJson(propsOf(each), propsOf(theirs)));
        const mine = was[owned(index)]?.shells[depth];
        if (shell && mine && !taken.has(mine)) match(shell, mine, theirs);
      }
    }
    for (; j < newTo; j += 1) say(said[j]);
    for (i = low; i < high; i += 1) show(i);
    show(low);
  }
  keep(seen.length);
  show(seen.length);
  return out.length ? nodesOf(out) : [{ text: '' }];
}

type ListItem = ElementNode & Readonly<{ listType: string }>;
const isListItem = (node: NodeJSON | undefined): node is ListItem =>
  !!node && isElementNode(node) && typeof node.listType === 'string';
const depthOf = ({ indent }: ElementNode): number =>
  typeof indent === 'number' && indent > 0 ? Math.floor(indent) : 1;
/** The same for an item of any list, as each reading of Markdown names its lists anew. */
function withoutList(node: ElementNode): ElementNode {
  const { listId: _, ...rest } = node;
  return rest;
}
/** Where a list of an answer goes: which list it is, and how much deeper than Markdown says. */
interface ListPlace {
  readonly id: Json | undefined;
  readonly levels?: Json | undefined;
  readonly shift: number;
}
const listOf = ({ listId }: ElementNode) => listId;
class Lists {
  /** By the id that the answer has for the list. */
  readonly #places = new Map<Json | undefined, ListPlace>();
  /** The list of the answer that goes on with a list of the source, by the id that was read back. */
  readonly #heirs = new Map<Json | undefined, Json | undefined>();

  add(item: ElementNode, place: ListPlace): void {
    if (!this.#places.has(listOf(item))) this.#places.set(listOf(item), place);
  }
  pair(source: ElementNode, read: ElementNode, item: ElementNode): void {
    // Two lists in the answer that were one are apart now, and only the first goes on with the id.
    if (this.#heirs.has(listOf(read))) return;
    this.#heirs.set(listOf(read), listOf(item));
    this.add(item, {
      id: listOf(source),
      levels: source.listLevels,
      shift: depthOf(source) - depthOf(read),
    });
  }
  isSame(read: ElementNode, item: ElementNode): boolean {
    return this.#heirs.get(listOf(read)) === listOf(item);
  }
  put(node: NodeJSON, isTop = true): NodeJSON {
    if (!isElementNode(node)) return node;
    const children = node.children.map((child) => this.put(child, false));
    if (!isListItem(node)) return { ...node, children };
    // Each reading of Markdown numbers its lists from the start, so a list that is new gets an id of its own.
    const place = this.#places.get(listOf(node)) ?? { id: nanoid(), shift: 0 };
    this.add(node, place);
    const { id, levels, shift } = place;
    return {
      ...withoutList(node),
      children,
      indent: depthOf(node) + (isTop ? shift : 0),
      ...(id !== undefined && { listId: id }),
      ...(levels !== undefined && { listLevels: levels }),
    };
  }
}
/** Makes the lists of new blocks part of the list that a block is in, when they are of the same kind. */
export function joinLists(nodes: Nodes, beside: ElementNode): Nodes {
  const lists = new Lists();
  if (isListItem(beside)) {
    const shift = depthOf(beside) - 1;
    const items = nodes.filter(isListItem);
    for (const item of items) {
      const isJoined =
        listOf(item) === listOf(items[0]) &&
        item.listType === beside.listType &&
        (item.type === 'heading') === (beside.type === 'heading');
      lists.add(
        item,
        isJoined
          ? {
              id: listOf(beside),
              levels: beside.listLevels,
              shift,
            }
          : { id: nanoid(), shift }
      );
    }
  }
  return nodes.map((node) => lists.put(node));
}

/**
 * Makes blocks out of an answer in Markdown to the Markdown of some blocks. What Markdown cannot say, such as an
 * alignment, a list that goes on or the type of a product's own block, comes from the source. It is null when the answer
 * changes text that has a mark Markdown cannot write. With `isLine` a list item that is answered as a line of plain text
 * stays an item, for a prompt that shows one item that way.
 */
function preserveBlockProps(
  state: EditorState,
  source: Nodes,
  answer: Nodes,
  roundTrip: RoundTrip,
  isLine = false
): Nodes | null {
  const whole = roundTrip(source);
  const read =
    whole?.length === source.length &&
    whole.every((node, index) => isAlike(state, source[index], node))
      ? whole
      : source.map((node) => {
          const own = roundTrip([node]);
          return own?.length === 1 ? own[0] : undefined;
        });
  const [first, ...others] = read;
  const [reply] = answer;
  if (
    isLine &&
    others.length === 0 &&
    isListItem(first) &&
    isElementNode(reply) &&
    !isListItem(reply) &&
    reply.type === first.type
  ) {
    const line = Object.entries(first).filter(([key]) =>
      Object.hasOwn(reply, key)
    );
    return mergeBlocks(
      state,
      source,
      [Object.fromEntries(line) as ElementNode],
      answer,
      roundTrip
    );
  }
  return mergeBlocks(state, source, read, answer, roundTrip);
}

function mergeBlocks(
  state: EditorState,
  source: Nodes,
  read: ReadonlyArray<NodeJSON | undefined>,
  answer: Nodes,
  roundTrip: RoundTrip
): NodeJSON[] | null {
  const seen: NodeJSON[] = [];
  const was: NodeJSON[] = [];
  /** Blocks that Markdown leaves out, by the place in it where they would be. */
  const hidden = new Map<number, NodeJSON[]>();
  for (const [index, node] of source.entries()) {
    const back = read[index];
    if (back) {
      seen.push(back);
      was.push(node);
    } else if (source.length > 1) {
      hidden.set(seen.length, [...(hidden.get(seen.length) ?? []), node]);
    }
  }
  const shapes = (nodes: Nodes) =>
    nodes.map((node) =>
      shapeOf(state, isListItem(node) ? withoutList(node) : node)
    );
  /** The place in the source of each block of the answer that stands for one. */
  const pairs = new Map<number, number>();
  let i = 0;
  let j = 0;
  const pass = (until: number) => {
    for (; i < until; i += 1, j += 1) pairs.set(j, i);
  };
  for (const { from, newTo, to } of changesOf(shapes(seen), shapes(answer))) {
    pass(from);
    const isEven = to - i === newTo - j;
    const isPair = (a: number, b: number) =>
      a >= i && b >= j && isAlike(state, seen[a], answer[b]);
    let [a, b] = [i, j];
    for (; a < to && b < newTo; a += 1, b += 1) {
      if (isPair(a, b)) pairs.set(b, a);
      else if (!isEven) break;
    }
    for (let k = 1; to - k >= a && newTo - k >= b; k += 1) {
      if (!isPair(to - k, newTo - k)) break;
      pairs.set(newTo - k, to - k);
    }
    i = to;
    j = newTo;
  }
  pass(seen.length);

  const lists = new Lists();
  for (const [index, place] of [...pairs].sort(([x], [y]) => x - y)) {
    const [node, back, own] = [answer[index], seen[place], was[place]];
    if (isListItem(node) && isListItem(back) && isListItem(own)) {
      lists.pair(own, back, node);
    }
  }

  const out: NodeJSON[] = [];
  let shown = 0;
  const show = (until: number) => {
    for (; shown <= until; shown += 1) out.push(...(hidden.get(shown) ?? []));
  };
  for (const [index, node] of answer.entries()) {
    const place = pairs.get(index);
    if (place === undefined) {
      out.push(lists.put(node));
      continue;
    }
    show(place);
    const merged = mergeBlock(
      state,
      was[place],
      seen[place],
      node,
      roundTrip,
      lists
    );
    if (!merged) return null;
    out.push(merged);
  }
  show(seen.length);
  return out;
}

function mergeBlock(
  state: EditorState,
  source: NodeJSON,
  read: NodeJSON,
  answer: NodeJSON,
  roundTrip: RoundTrip,
  lists: Lists
): NodeJSON | null {
  if (
    !isElementNode(source) ||
    !isElementNode(read) ||
    !isElementNode(answer)
  ) {
    return answer;
  }
  const isText = ({ children }: ElementNode) =>
    children.every((child) => isInline(state, child));
  const isKept = answer.type === read.type;
  const type = isKept ? source.type : answer.type;
  let children: Nodes | null = answer.children;
  if (state.schema.nodes[type]?.void) {
    if (isKept) ({ children } = source);
  } else if (isText(source) && isText(answer)) {
    const text = mergeInline(
      state,
      source.children,
      read.children,
      answer.children,
      roundTrip
    );
    children =
      text && isTextOnly(state, type)
        ? [{ text: text.map(flat).join('') }]
        : text;
  } else if (!isText(source) && !isText(answer) && !isText(read)) {
    children = mergeBlocks(
      state,
      source.children,
      read.children,
      answer.children,
      roundTrip
    );
  }
  if (!children) return null;
  const id = source.id === undefined ? {} : { id: source.id };
  if (!isKept) {
    return { ...lists.put({ ...answer, children }), ...id };
  }
  let own = propsOf(source);
  let item: NodeJSON = answer;
  if (isListItem(answer)) {
    item = lists.put(answer);
    if (isListItem(read)) {
      item = {
        ...answer,
        indent:
          answer.indent === read.indent
            ? answer.indent
            : depthOf(answer) + depthOf(source) - depthOf(read),
        listId: lists.isSame(read, answer) ? read.listId : item.listId,
      };
    }
  } else if (isListItem(read)) {
    own = Object.fromEntries(
      Object.entries(own).filter(([key]) => !/^list|^indent$/.test(key))
    );
  }
  return {
    ...mergeProps(own, propsOf(read), propsOf(item)),
    ...id,
    type,
    children,
  };
}

// ---- answers

/**
 * Rewrites blocks to an answer in Markdown. The range goes from the start of a block to the end of one. Without a round
 * trip the answer is plain text, which has a say about words and about nothing else.
 */
export function rewriteBlocks(
  tx: Transaction,
  answer: Nodes,
  range: Span,
  roundTrip?: RoundTrip,
  isLine = false
): void {
  const { from, to, root } = ends(range);
  const source = tx.state.doc.slice(range).value.children;
  if (roundTrip) {
    const nodes = preserveBlockProps(
      tx.state,
      source,
      answer,
      roundTrip,
      isLine
    );
    rewriteContent(tx, nodes ?? tx.refuse('invalid'), range);
    return;
  }
  const isPlain = (node: NodeJSON | undefined): node is ElementNode =>
    !!node &&
    isElementNode(node) &&
    !tx.state.schema.nodes[node.type]?.void &&
    node.children.every((child) => isInline(tx.state, child));
  const count = Math.min(source.length, answer.length);
  if (!source.slice(0, count).every(isPlain)) {
    rewriteContent(tx, answer, range);
    return;
  }
  let at = to;
  for (const [index, node] of [...source.entries()].reverse()) {
    const end = at;
    at -= widthOf(tx.state, node);
    if (index >= count) replace(tx, at, end, root, []);
    else {
      if (index === count - 1 && count < answer.length) {
        replace(tx, end, end, root, answer.slice(count));
      }
      patchPlain(tx, node as ElementNode, at, root, flat(answer[index]));
    }
  }
  if (from === to) replace(tx, from, to, root, answer);
}

/** Rewrites a part of the text of a block that starts at `at`. */
export function rewritePartial(
  tx: Transaction,
  block: ElementNode,
  at: number,
  root: string | undefined,
  from: number,
  to: number,
  answer: ElementNode,
  roundTrip?: RoundTrip
): void {
  if (!roundTrip) {
    patchPlain(tx, block, at, root, flat(answer), from, to);
    return;
  }
  const { children } = block;
  const total = flat(block).length;
  const merged = preserveAtoms(
    tx.state,
    cut(children, from, to, from === 0, to === total),
    answer.children,
    roundTrip
  );
  const next: ElementNode = {
    ...block,
    children: [
      ...(from > 0 ? cut(children, 0, from, true, true) : []),
      ...(merged ?? tx.refuse('invalid')),
      ...(to < total
        ? cut(children, to, total, to !== from || from === 0, true)
        : []),
    ],
  };
  rewriteContent(tx, [next], span(at, at + widthOf(tx.state, block), root));
}

/**
 * Applies an answer to a block that somebody else has changed since. Each changed part goes in only when it and the word
 * on each side of it are still there in one piece, with the same marks. Otherwise the edit is refused with `stale`.
 */
export function rebase(
  tx: Transaction,
  old: EditorState,
  block: ElementNode,
  at: number,
  root: string | undefined,
  reply: ElementNode,
  part?: Readonly<{ from: number; to: number }>,
  roundTrip?: RoundTrip
): void {
  const isWords = (nodes: Nodes) => nodes.every(isTextNode);
  if (!isWords(block.children) || !isWords(reply.children)) tx.refuse('stale');
  const text = flat(block);
  const offset = part?.from ?? 0;
  const source = cut(block.children, offset, part?.to ?? text.length);
  const answer = roundTrip
    ? (preserveAtoms(tx.state, source, reply.children, roundTrip) ??
      tx.refuse('invalid'))
    : reply.children;
  const said = answer.map(flat).join('');
  const locate = (range: Span): Span => {
    const { conflicts, deleted, pieces } = tx.state.doc.locate(
      old.doc.anchor(range)
    );
    return pieces.length === 1 && !deleted.length && !conflicts.length
      ? pieces[0]
      : tx.refuse('stale');
  };
  // Text with a mark that somebody split in two no longer has one place for it.
  let start = at + 1;
  for (const run of block.children) {
    const end = start + flat(run).length;
    if (Object.keys(run).length > 1 && start < end) {
      locate(span(start, end, root));
    }
    start = end;
  }
  const hunks = diff(source.map(flat).join(''), said);
  // A new format has no words to find it by.
  const isSame = (left: number, right: number, length: number) =>
    !roundTrip ||
    sameJson(
      cut(source, left, left + length),
      cut(answer, right, right + length)
    );
  let [from, place] = [0, 0];
  for (const hunk of hunks) {
    if (!isSame(from, place, hunk.from - from)) tx.refuse('stale');
    [from, place] = [hunk.to, hunk.end];
  }
  if (!isSame(from, place, said.length - place)) tx.refuse('stale');
  for (const hunk of [...hunks].reverse()) {
    const low = hunk.from + offset;
    const high = hunk.to + offset;
    const left = Math.max(0, text.slice(0, low).search(/\S+\s*$/));
    const right = high + (/^\s*\S+/.exec(text.slice(high))?.[0].length ?? 0);
    const guard = span(at + 1 + left, at + 1 + right, root);
    const now = locate(guard);
    if (!sameJson(old.doc.slice(guard).value, tx.state.doc.slice(now).value)) {
      tx.refuse('stale');
    }
    const pos = ends(now).from + low - left;
    const [beside] = cut(block.children, low, low + 1);
    replace(
      tx,
      pos,
      pos + high - low,
      root,
      cut(answer, hunk.start, hunk.end).map((node) => ({
        ...beside,
        ...node,
      })),
      'precise'
    );
  }
}
