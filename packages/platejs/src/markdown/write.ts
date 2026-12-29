import { isBareAutolinkLiteral } from '../interchange';
import { createSigner, findMisread } from './compare';
import {
  asReference,
  compilePattern,
  createEscaper,
  type EscapeStyle,
  unsafeIn,
} from './escape';
import { NestingError } from './grammar/blocks';
import { inlineScanner } from './grammar/inline';
import * as T from './grammar/text';
import {
  associationId,
  createHandlers,
  htmlKind,
  joinBlocks,
  joinDefinitions,
  type Tracker,
  type WriteInfo,
  type WriterState,
} from './handlers';
import type { Link, Nodes, Root, RootContent } from './mdast';
import { readTaggedMarkdown } from './rules/tags';
import type { MarkdownStringifyOptions } from './types';

const LINE_ENDING = /\r\n?|\n/g;
/** Punctuation since CommonMark 0.31 only. GitHub takes these for letters. */
const SYMBOL = /[^\P{S}\0-\u007F]$/u;

const createTracker = ({
  lineShift = 0,
  now = { column: 1, line: 1 },
}: Partial<ReturnType<Tracker['current']>>): Tracker => {
  let { column, line } = now;
  let shift = lineShift;

  return {
    current: () => ({ lineShift: shift, now: { column, line } }),
    move(value) {
      const text = value ?? '';
      let from = 0;

      for (const { 0: ending, index } of text.matchAll(LINE_ENDING)) {
        line += 1;
        column = 1 + shift;
        from = index + ending.length;
      }
      column += text.length - from;

      return text;
    },
    shift(size) {
      shift += size;
    },
  };
};

const indentLines: WriterState['indentLines'] = (value, map) => {
  let out = '';
  let from = 0;
  let line = 0;

  for (const { 0: ending, index } of value.matchAll(LINE_ENDING)) {
    const text = value.slice(from, index);

    out += map(text, line, !text) + ending;
    from = index + ending.length;
    line += 1;
  }
  const rest = value.slice(from);

  return out + map(rest, line, !rest);
};

const configure = (
  state: Pick<WriterState, 'handlers' | 'join' | 'options' | 'unsafe'>,
  { extensions, handlers, join, unsafe, ...options }: MarkdownStringifyOptions
): void => {
  for (const extension of extensions ?? []) configure(state, extension);
  for (const [type, handle] of Object.entries(handlers ?? {})) {
    if (handle) state.handlers[type] = handle;
  }
  state.join.push(...(join ?? []));
  state.unsafe.push(...(unsafe ?? []));
  Object.assign(state.options, options);
};

/** Types with a handler in `options` or in one of its extensions. */
const typesIn = ({
  extensions,
  handlers,
}: MarkdownStringifyOptions): string[] => [
  ...(extensions ?? []).flatMap(typesIn),
  ...Object.keys(handlers ?? {}),
];

const firstCharacter = ([first = '']: string): string => first;
const lastCharacter = (text: string): string =>
  (text.codePointAt(text.length - 2) ?? 0) > 0xff_ff
    ? text.slice(-2)
    : text.slice(-1);

/** Text, or items between marks that are chosen once their neighbors are known. */
type Item = Marked | string;
type Marked = { items: Item[]; sequences: readonly string[] };
type Token = { isMark: boolean; value: string };

/** Encodes the first or the last character of a line, unless that is a mark. */
const encode = (tokens: readonly Token[], isFirst: boolean): void => {
  const token = isFirst ? tokens[0] : tokens.at(-1);

  if (!token || token.isMark) return;
  const { value } = token;

  if (isFirst) {
    const character = firstCharacter(value);

    token.value = asReference(character) + value.slice(character.length);

    return;
  }
  const character = lastCharacter(value);
  const rest = value.slice(0, value.length - character.length);
  const [slashes = ''] = /\\*$/.exec(rest) ?? [];

  // A single backslash would escape the reference.
  token.value =
    rest + (slashes.length % 2 ? '\\' : '') + asReference(character);
};

/**
 * Which marker a mark takes: its first one, or another one where it would touch
 * the same marker (`besides`) or stand inside of a mark that has it (`inside`).
 */
type Marking = 'besides' | 'first' | 'inside';
type Style = Readonly<{
  escape: EscapeStyle;
  /** Whether letters beside a mark are written as references, which are marks too. */
  isFenced: boolean;
  marking: Marking;
}>;

/** Ways to write a line, plainest first. The first that reads back wins. */
const stylesFor = ({ cjk }: T.Syntax): Style[] =>
  (['needed', 'every'] as const).flatMap((escape) => {
    const besides: Style = { escape, isFenced: false, marking: 'besides' };
    const first: Style = { ...besides, marking: 'first' };
    const inside: Style = { ...besides, marking: 'inside' };

    return [
      // Beside CJK text, a different marker reads no better than the usual one.
      ...(cjk ? [first, besides] : [besides, first]),
      inside,
      { ...inside, isFenced: true },
    ];
  });

export type WriterOptions = Readonly<{
  /** Whether an address that reads as a link by itself takes no brackets. */
  bareLinks?: boolean;
  /** Writers of plugins and of the caller, the last one first. */
  extensions?: readonly MarkdownStringifyOptions[];
  syntax: T.Syntax;
}>;

type WriteReport = Readonly<{
  /** A block that reads back as something else, in every way to write it. */
  misread?: (node: RootContent) => void;
  /** A node without a writer, which is left out. */
  unwritable?: (node: Nodes) => void;
}>;

/**
 * Writes a tree and takes nodes without a writer out of it. The text ends with a
 * line ending only if its last node does.
 */
export type WriteMarkdown = (tree: Root, report?: WriteReport) => string;

const LINE_TYPES = /^(?:heading|paragraph|tableCell)$/;
const REFERENCE_TYPES =
  /^(?:definition|imageReference|linkReference|toml|yaml)$/;

/**
 * Turns mdast into Markdown that reads back as the same tree. The plain form comes
 * first. Only blocks that read back differently are written again with more care.
 */
export const createMarkdownWriter = ({
  bareLinks: canBeBare = false,
  extensions = [],
  syntax,
}: WriterOptions): WriteMarkdown => {
  /** Types that a plugin or the caller has a writer for. */
  const configured = new Set(extensions.flatMap(typesIn));
  const styles = stylesFor(syntax);
  const bareLinks = canBeBare && !configured.has('link');
  const wide = syntax.cjk ? T.CJK : 0;
  /** Addresses that need brackets, because of the text beside them. */
  const enclosed = new WeakSet<Link>();
  const isBare = (node: Link): boolean =>
    bareLinks &&
    !enclosed.has(node) &&
    node.children[0]?.type === 'text' &&
    node.children[0].value === node.url &&
    isBareAutolinkLiteral(node.url) &&
    // oxlint-disable-next-line no-control-regex -- an address cannot hold these
    !/[\u0000-\u001F\u007F]/.test(node.url);
  const builtIn = createHandlers(syntax, isBare);
  const handlers = { ...builtIn };
  const join = [joinBlocks];
  const options: MarkdownStringifyOptions = {};
  const unsafe = unsafeIn(syntax);

  for (const extension of extensions) {
    configure({ handlers, join, options, unsafe }, extension);
  }
  if (options.tightDefinitions) join.push(joinDefinitions);
  const escape = createEscaper(syntax, unsafe);
  /** Labels of the footnotes in the tree that is written now. */
  let notes: T.References | null = null;
  let current: Root = { children: [], type: 'root' };
  const collectNotes = (nodes: readonly Nodes[], into: T.References) => {
    for (const node of nodes) {
      if (node.type === 'footnoteDefinition') {
        into.links.set(T.normalizeLabel(`^${associationId(node)}`), T.NOTE);
      }
      if ('children' in node) collectNotes(node.children as Nodes[], into);
    }

    return into;
  };
  const notesInTree = (): T.References =>
    (notes ??= collectNotes(current.children, T.references()));
  const sign = createSigner(
    (node) =>
      configured.has(node.type) ||
      REFERENCE_TYPES.test(node.type) ||
      !handlers[node.type],
    (label) => notesInTree().links.has(`^${label}`)
  );
  let scanner: ReturnType<typeof inlineScanner> | null = null;

  const writeWith = (
    tree: Root,
    careful: ReadonlySet<Nodes>,
    { unwritable }: WriteReport
  ): string => {
    let isCareful = false;
    let style = styles[0];
    let isTrying = false;
    /** Whether this is inside of a line, which is checked as a whole. */
    let isInLine = false;

    const itemsOf = (
      parent: { children?: Nodes[] },
      { after: end, before: start }: WriteInfo,
      tracker: Tracker
    ): Item[] => {
      const { indexStack } = state;
      const children = parent.children ?? [];
      const items: Item[] = [];
      let before = start;

      indexStack.push(-1);
      for (const [index, child] of children.entries()) {
        const next = children[index + 1];
        const last = items.at(-1);
        const place = tracker.current();
        const write = state.handlers[child.type];
        let after = end;

        indexStack[indexStack.length - 1] = index;
        if (next) {
          const peek = state.handlers[next.type];

          after = firstCharacter(
            (peek?.peek ?? peek)?.(next, parent, state, {
              ...place,
              after: '',
              before: '',
            }) ?? ''
          );
        }
        const kind = child.type === 'html' ? htmlKind(child.value) : null;

        // At the start of a line, this HTML would open a block.
        if (
          typeof last === 'string' &&
          /[\n\r]$/.test(before) &&
          (kind === 'block' || kind === 'closed')
        ) {
          const isBreak = last === '\\\n';
          const ending = isBreak || isTrying ? '&#xA;' : ' ';

          items[items.length - 1] = isBreak
            ? ending
            : last.replace(/(?:\r?\n|\r)$/, ending);
          before = lastCharacter(ending);
        }
        if (write?.attention) {
          const { construct, markers, sizes } = write.attention(child, state);
          const sequences = markers.flatMap((mark) =>
            sizes.map((size) => mark.repeat(size))
          );
          const [mark = ''] = sequences;
          const exit = state.enter(construct);

          tracker.move(mark);
          const inner = itemsOf(
            child as { children: Nodes[] },
            { ...tracker.current(), after: mark, before: mark },
            tracker
          );

          tracker.move(mark);
          exit();
          // Marks around nothing would be text.
          if (inner.length === 0) continue;
          items.push({ items: inner, sequences });
          before = lastCharacter(mark);
          continue;
        }
        const value = state.handle(child, parent, state, {
          ...place,
          after,
          before,
        });

        if (!value) continue;
        tracker.move(value);
        items.push(value);
        before = lastCharacter(value);
      }
      indexStack.pop();

      return items;
    };
    const choose = (
      items: readonly Item[],
      chosen: Map<Item, string>,
      before: string,
      after: string
    ): void => {
      const isInside = style.marking === 'inside';
      const isLetter = (item: Item | undefined, isBefore: boolean): boolean =>
        typeof item === 'string' &&
        !(T.kindAt(item, isBefore ? item.length - 1 : 0) & (T.PUNCT | T.SPACE));
      const isInWord = (index: number): boolean =>
        !style.isFenced &&
        (isLetter(items[index - 1], true) || isLetter(items[index + 1], false));
      let previous = before;

      for (const [index, item] of items.entries()) {
        if (typeof item === 'string') {
          previous = isInside ? before : '';
          continue;
        }
        // A mark in a word can only be a star, so the one before it takes another.
        const beside =
          typeof items[index + 1] === 'object' && isInWord(index + 1)
            ? '*'
            : '';
        const next = isInside || index === items.length - 1 ? after : beside;
        const sequence =
          item.sequences.find(
            (mark) =>
              !(mark.startsWith('_') && isInWord(index)) &&
              ((mark.codePointAt(0) !== previous.codePointAt(0) &&
                mark.codePointAt(0) !== next.codePointAt(0)) ||
                // Longer marks may go right inside of shorter ones, as in `***a***`.
                (!isInside &&
                  items.length === 1 &&
                  /[*_]/.test(mark) &&
                  mark.length > before.length))
          ) ?? item.sequences[0];

        chosen.set(item, sequence);
        choose(item.items, chosen, sequence, sequence);
        previous = sequence;
      }
    };
    /** Whether the characters on both sides of a mark let it open or close there. */
    const flanks = (outside: string, inside: string, mark: string) => {
      const outer = SYMBOL.test(outside)
        ? 0
        : T.kindAt(outside, outside.length - 1);
      const inner = T.kindAt(inside, inside.length - 1);

      if (style.isFenced) {
        return {
          inside: !(inner & T.PUNCT),
          outside: !(outer & (T.PUNCT | T.SPACE)),
        };
      }
      if (inner & T.SPACE) {
        return { inside: true, outside: !(outer & T.PUNCT) };
      }
      if (inner & T.PUNCT) {
        return { inside: false, outside: !T.flanks(inner, outer, wide) };
      }
      const isInWord = mark === '_' && !(outer & (T.PUNCT | T.SPACE));

      return { inside: isInWord, outside: isInWord };
    };
    const render = (
      items: readonly Item[],
      chosen: ReadonlyMap<Item, string>,
      before: string,
      after: string
    ): Token[] => {
      const markOf = (item: Marked) => chosen.get(item) ?? item.sequences[0];
      const tokens: Token[] = [];
      let toEncode = '';
      let previous = lastCharacter(before);

      for (const [index, item] of items.entries()) {
        if (typeof item === 'string') {
          const token = { isMark: false, value: item };

          if (toEncode && toEncode === firstCharacter(item)) {
            encode([token], true);
          }
          toEncode = '';
          tokens.push(token);
          previous = lastCharacter(token.value);
          continue;
        }
        const mark = markOf(item);
        const next = items[index + 1];
        const inside = render(item.items, chosen, mark, mark);
        let end = inside.length;

        // A mark cannot close behind a break.
        while (end > 0 && inside[end - 1].value === '\\\n') end -= 1;
        const breaks = inside.splice(end);

        if (inside.length === 0) {
          tokens.push(...breaks);
          previous = '\n';
          continue;
        }
        const following =
          breaks.length > 0
            ? '\\'
            : firstCharacter(
                next === undefined
                  ? after
                  : typeof next === 'string'
                    ? next
                    : markOf(next)
              );
        const opening = flanks(
          previous,
          firstCharacter(inside[0].value),
          mark[0]
        );

        if (opening.inside) encode(inside, true);
        const closing = flanks(
          following,
          lastCharacter(inside.at(-1)?.value ?? ''),
          mark[0]
        );

        if (closing.inside) encode(inside, false);
        if (opening.outside && !/[\n\r]/.test(previous)) encode(tokens, false);
        toEncode = closing.outside ? following : '';
        tokens.push(
          { isMark: true, value: mark },
          ...inside,
          { isMark: true, value: mark },
          ...breaks
        );
        previous = breaks.length > 0 ? '\n' : mark.slice(-1);
      }

      return tokens;
    };
    const phrase = (
      parent: { children?: Nodes[] },
      info: WriteInfo
    ): string => {
      const items = itemsOf(parent, info, createTracker(info));
      const chosen = new Map<Item, string>();
      let out = '';

      if (style.marking !== 'first') {
        choose(items, chosen, info.before, info.after);
      }
      for (const { value } of render(items, chosen, info.before, info.after)) {
        out += value;
      }

      return out;
    };
    const bareIn = (parent: { children?: Nodes[] }): Link[] =>
      (parent.children ?? []).flatMap((node) =>
        node.type === 'link'
          ? isBare(node)
            ? [node]
            : []
          : 'children' in node
            ? bareIn(node as { children: Nodes[] })
            : []
      );
    /** Bare addresses that the text beside them changes. */
    const badLinks = (text: string, links: readonly Link[]): Link[] => {
      const found: string[] = [];
      let at = 0;

      scanner ??= inlineScanner(syntax, T.references());
      scanner.scan(text, {
        atom({ from, kind, value }) {
          if (kind === 'autolink' && text[from] !== '<') found.push(value);
        },
        close() {},
        open() {},
        text() {},
      });

      return links.filter(({ url }) => {
        const index = found.indexOf(url, at);

        if (index !== -1) at = index + 1;

        return index === -1;
      });
    };
    const state: WriterState = {
      associationId,
      bulletCurrent: undefined,
      bulletLastUsed: undefined,
      compilePattern,
      containerFlow(parent: { children?: Nodes[] }, info) {
        const { indexStack } = state;
        const children = parent.children ?? [];
        const tracker = createTracker(info);
        const isTop = indexStack.length === 0;
        let out = '';

        indexStack.push(-1);
        for (const [index, child] of children.entries()) {
          indexStack[indexStack.length - 1] = index;
          if (isTop) isCareful = careful.has(child);
          out += tracker.move(
            state.handle(child, parent, state, {
              ...tracker.current(),
              after: '\n',
              before: '\n',
            })
          );
          if (child.type !== 'list') state.bulletLastUsed = undefined;
          if (index < children.length - 1) {
            out += tracker.move(between(child, children[index + 1], parent));
          }
        }
        indexStack.pop();

        return out;
      },
      containerPhrasing(parent, info) {
        if (isInLine) return phrase(parent, info);
        let links = bareLinks ? bareIn(parent) : [];
        let out = '';

        isInLine = true;
        for (let left = 2; ; left -= 1) {
          out = phrase(parent, info);
          const wrong = links.length > 0 ? badLinks(out, links) : [];

          if (wrong.length === 0) break;
          for (const link of left > 0 ? wrong : links) enclosed.add(link);
          links = links.filter((link) => !enclosed.has(link));
        }
        isInLine = false;

        return out;
      },
      createTracker,
      enter(construct) {
        const { stack } = state;

        stack.push(construct);

        return () => {
          stack.pop();
        };
      },
      handle: Object.assign(
        (node: Nodes, parent: unknown, _: unknown, info: WriteInfo) => {
          if (typeof node?.type !== 'string') {
            throw new Error(
              `Cannot write \`${typeof node === 'string' ? node : JSON.stringify(node)}\`, expected a node.`
            );
          }
          const write = state.handlers[node.type];

          if (!write) {
            unwritable?.(node);

            return '';
          }
          const run = () => write(node, parent, state, info);

          return isCareful && !isTrying && LINE_TYPES.test(node.type)
            ? tryStyles(node, run)
            : run();
        },
        { handlers }
      ),
      handlers,
      indentLines,
      indexStack: [],
      join,
      options,
      safe: (value, config) => escape(value, config, state.stack, style.escape),
      stack: [],
      unsafe,
    };
    const between = (left: Nodes, right: Nodes, parent: unknown): string => {
      for (let at = join.length - 1; at >= 0; at -= 1) {
        const result = join[at](left, right, parent, state);

        if (result === true || result === 1) break;
        if (typeof result === 'number') return '\n'.repeat(1 + result);
        if (result === false) {
          return `\n\n${syntax.mdx ? '{/**/}' : '<!---->'}\n\n`;
        }
      }

      return '\n\n';
    };
    const readsBack = (node: Nodes, text: string): boolean => {
      const isCell = node.type === 'tableCell';
      const want = sign(
        isCell
          ? {
              children: [{ children: [node], type: 'tableRow' }],
              type: 'table',
            }
          : node
      );

      // A line on its own may refer to a note somewhere else.
      const { tree: read } = readTaggedMarkdown(
        isCell ? `| ${text} |\n| - |\n` : `${text}\n`,
        syntax,
        { refs: { links: new Map(notesInTree().links), notes: new Map() } }
      );

      return want === null || want === read.children.map(sign).join('');
    };
    const tryStyles = (node: Nodes, run: () => string): string => {
      let kept: string | undefined;

      isTrying = true;
      for (style of styles) {
        const text = run();

        kept ??= text;
        if (!readsBack(node, text)) continue;
        kept = text;
        break;
      }
      style = styles[0];
      isTrying = false;

      return kept ?? '';
    };
    return state.handle(tree, undefined, state, {
      after: '\n',
      before: '\n',
      lineShift: 0,
      now: { column: 1, line: 1 },
    });
  };
  const misreadIn = (tree: Root, out: string): RootContent[] => {
    let read: RootContent[];

    try {
      read = readTaggedMarkdown(out, syntax).tree.children;
    } catch (error) {
      // No reader accepts blocks this deep, so there is nothing to compare.
      if (error instanceof NestingError) return [];
      throw error;
    }
    const got = read.map((node) => sign(node) ?? '').filter(Boolean);
    // A plugin may write any Markdown as raw text.
    const want = tree.children.map((node) =>
      node.type === 'html' ? null : sign(node)
    );

    return findMisread(want, got).map((index) => tree.children[index]);
  };
  /**
   * Takes out what nothing writes, before the nodes beside it are written. Under a
   * configured writer it stays, because only that writer knows what it needs.
   */
  const prune = (parent: { children: Nodes[] }, report: WriteReport): void => {
    parent.children = parent.children.filter((node) => {
      if (!handlers[node.type]) {
        report.unwritable?.(node);

        return false;
      }
      if ('children' in node && !configured.has(node.type)) {
        prune(node, report);
      }

      return true;
    });
  };

  return (tree, report = {}) => {
    current = tree;
    notes = null;
    if (configured.has('root')) return writeWith(tree, new Set(), report);
    prune(tree, report);
    const plain = writeWith(tree, new Set(), report);
    const wrong = misreadIn(tree, plain);

    if (wrong.length === 0) return plain;
    const out = writeWith(tree, new Set(wrong), report);

    if (report.misread) misreadIn(tree, out).forEach(report.misread);

    return out;
  };
};
