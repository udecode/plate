import { decideInterchangeUrl } from '../interchange';
import {
  isInScope,
  keepTagsInLine,
  type SafeConfig,
  type UnsafePattern,
} from './escape';
import { skipBlank, type Syntax, unescape } from './grammar/text';
import type {
  Definition,
  FootnoteDefinition,
  FootnoteReference,
  Heading,
  Image,
  Link,
  List,
  ListItem,
  MdWikilink,
  MdxJsxFlowElement,
  MdxJsxTextElement,
  Nodes,
  Parent,
  PhrasingContent,
  Root,
  TableCell,
  TableRow,
} from './mdast';
import { readMarkdown } from './read';
import { escapeMarkdownTagAttribute } from './rules/tags';
import type { MarkdownStyle, TagLayout } from './style';
import type { MarkdownStringifyOptions } from './types';

type Place = Readonly<{
  lineShift: number;
  now: Readonly<{ column: number; line: number }>;
}>;

/** Where a node is written, and the characters around it. */
export type WriteInfo = Place & Readonly<{ after: string; before: string }>;

/** Follows the position in the output. */
export type Tracker = Readonly<{
  current: () => Place;
  move: (value?: string | null) => string;
  /** Adds an indent that later lines have. */
  shift: (size: number) => void;
}>;

/** Marks that open and close around a node. The first of the sequences is preferred. */
type Attention = Readonly<{
  construct: string;
  markers: readonly string[];
  sizes: readonly number[];
}>;

type Peek = (
  node: any,
  parent: any,
  state: WriterState,
  info: WriteInfo
) => string;

/** Writes one node. Follows the contract of `mdast-util-to-markdown`. */
export type Handle = Peek & {
  attention?: (node: any, state: WriterState) => Attention;
  /** How the output starts, for the node before this one. */
  peek?: Peek;
};

type WriteJoin = (
  left: any,
  right: any,
  parent: any,
  state: WriterState
) => unknown;

export type WriterState = {
  associationId: (node: {
    identifier?: string;
    label?: string | null;
  }) => string;
  bulletCurrent: string | undefined;
  bulletLastUsed: string | undefined;
  compilePattern: (pattern: UnsafePattern) => RegExp;
  containerFlow: (parent: any, info: Place) => string;
  containerPhrasing: (parent: any, info: WriteInfo) => string;
  createTracker: (info: Partial<Place>) => Tracker;
  enter: (construct: string) => () => void;
  handle: Handle & { handlers: Record<string, Handle> };
  handlers: Record<string, Handle>;
  indentLines: (
    value: string,
    map: (line: string, index: number, blank: boolean) => string
  ) => string;
  indexStack: number[];
  join: WriteJoin[];
  options: MarkdownStringifyOptions & Pick<MarkdownStyle, 'tags'>;
  safe: (value: string | null | undefined, config: SafeConfig) => string;
  stack: string[];
  unsafe: UnsafePattern[];
};

type Choice =
  | 'bullet'
  | 'bulletOrdered'
  | 'emphasis'
  | 'fence'
  | 'listItemIndent'
  | 'quote'
  | 'rule'
  | 'strong';

const CHOICES: Readonly<Record<Choice, readonly string[]>> = {
  bullet: ['*', '+', '-'],
  bulletOrdered: ['.', ')'],
  emphasis: ['*', '_'],
  fence: ['`', '~'],
  listItemIndent: ['one', 'mixed', 'tab'],
  quote: ['"', "'"],
  rule: ['*', '-', '_'],
  strong: ['*', '_'],
};

const check = (name: string, value: string, allowed: readonly string[]) => {
  if (allowed.includes(value)) return value;
  throw new Error(
    `Cannot write Markdown with \`${value}\` for \`options.${name}\`. Use one of: ${allowed.map((item) => `\`${item}\``).join(', ')}.`
  );
};

/** An option of the writer. The first value it allows is the default. */
const chosen = ({ options }: WriterState, name: Choice): string =>
  check(name, options[name] || CHOICES[name][0], CHOICES[name]);

const otherBullet = (state: WriterState, bullet: string): string => {
  const { bulletOther } = state.options;

  return bulletOther
    ? check(
        'bulletOther',
        bulletOther,
        CHOICES.bullet.filter((mark) => mark !== bullet)
      )
    : bullet === '*'
      ? '-'
      : '*';
};

const longestRun = (text: string, mark: string): number => {
  let longest = 0;

  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at)) {
    const from = at;

    while (text[at] === mark) at += 1;
    longest = Math.max(longest, at - from);
  }

  return longest;
};

/** The shortest run of `mark` that `text` does not hold, from `least` on. */
const freeRun = (text: string, mark: string, least: number): string => {
  const sizes = new Set<number>();

  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at)) {
    const from = at;

    while (text[at] === mark) at += 1;
    sizes.add(at - from);
  }
  let size = least;

  while (sizes.has(size)) size += 1;

  return mark.repeat(size);
};

/** Text between two runs of `mark`, which cannot hold a line ending. */
const spanOf = (value: string, mark: string, run: string): string => {
  const text = value.replace(/\r\n?|\n/g, ' ');
  const isPadded =
    /[^ ]/.test(text) &&
    ((text.startsWith(' ') && text.endsWith(' ')) ||
      text.startsWith(mark) ||
      text.endsWith(mark));

  return isPadded ? `${run} ${text} ${run}` : run + text + run;
};

/** A cell takes the backslash of a pipe away, also from code. */
const inCell = (value: string, { stack }: WriterState): string =>
  stack.includes('tableCell') ? value.replaceAll('|', String.raw`\|`) : value;

const isIndentedCode = (node: Nodes, { options }: WriterState): boolean =>
  node.type === 'code' &&
  options.fences === false &&
  !node.lang &&
  /[^\n\r ]/.test(node.value) &&
  !/^[\t ]*(?:[\n\r]|$)|(?:^|[\n\r])[\t ]*$/.test(node.value);

const someLeaf = (node: Nodes, isWanted: (leaf: Nodes) => boolean): boolean =>
  'children' in node
    ? (node.children as Nodes[]).some((kid) => someLeaf(kid, isWanted))
    : isWanted(node);
/** Two lines need an underline, and an underline needs something above it. */
const isUnderlined = (node: Heading, { options }: WriterState): boolean =>
  (!node.depth || node.depth < 3) &&
  someLeaf(
    node,
    (leaf) => leaf.type !== 'break' && (!('value' in leaf) || !!leaf.value)
  ) &&
  (!!options.setext ||
    someLeaf(
      node,
      (leaf) =>
        leaf.type === 'break' || ('value' in leaf && /[\n\r]/.test(leaf.value))
    ));

const BLOCK_NAMES =
  /^(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)$/i;

/** Whether HTML opens a block that may interrupt a paragraph, or needs a blank line to end. */
export const htmlKind = (value: string): 'any' | 'block' | 'closed' | null => {
  const [, markup, slash, name] =
    /^[\t ]*<(?:(!--|!\[|![a-z]|\?)|(\/?)([a-z][a-z\d-]*))/i.exec(value) ?? [];

  if (markup) return 'closed';
  if (!name) return null;
  if (!slash && /^(?:pre|script|style|textarea)$/i.test(name)) return 'closed';

  return BLOCK_NAMES.test(name) ? 'block' : 'any';
};

/** The block at the end of a quote or a list, or `node` itself. */
const tailOf = (node: Nodes): Nodes => {
  const isHolder =
    node.type === 'blockquote' ||
    node.type === 'list' ||
    node.type === 'listItem';
  const last = isHolder ? node.children.at(-1) : undefined;

  return last ? tailOf(last) : node;
};

/** How many line endings go between two blocks. */
export const joinBlocks: WriteJoin = (
  left: Nodes,
  right: Nodes,
  parent: Parent,
  state
) => {
  if (
    isIndentedCode(right, state) &&
    (left.type === 'list' || isIndentedCode(left, state))
  ) {
    return false;
  }
  if (!('spread' in parent) || typeof parent.spread !== 'boolean') {
    return undefined;
  }
  if (parent.spread) return 1;
  if (left.type === 'html' && htmlKind(left.value) !== 'closed') return 1;
  if (left.type === 'blockquote' && right.type === 'blockquote') return 1;
  if (
    (left.type === 'definition' || left.type === 'paragraph') &&
    right.type === 'list' &&
    // Only a list from 1 whose first item has text can follow text directly.
    ((right.ordered && typeof right.start === 'number' && right.start !== 1) ||
      right.children[0]?.children.length === 0)
  ) {
    return 1;
  }
  if (
    left.type === 'paragraph' &&
    right.type === 'thematicBreak' &&
    chosen(state, 'rule') === '-' &&
    !state.options.ruleSpaces
  ) {
    return 1;
  }
  const tail = tailOf(left);
  // The box of an empty task is text, too.
  const isBox = tail.type === 'listItem' && typeof tail.checked === 'boolean';

  if (!isBox && !/^(?:definition|paragraph|table)$/.test(tail.type)) return 0;
  if (isIndentedCode(right, state)) return 1;
  if (right.type === 'html') {
    const kind = htmlKind(right.value);

    if (kind === null || kind === 'any') return 1;
  }
  // Such a block goes on where the text, or the rows, before it end.
  const joins =
    right.type === 'definition' ||
    right.type === 'paragraph' ||
    (right.type === 'heading' && isUnderlined(right, state))
      ? left.type !== 'definition'
      : right.type === 'table' && left.type !== 'paragraph';

  return joins ? 1 : 0;
};

export const joinDefinitions: WriteJoin = (left: Nodes, right: Nodes) =>
  left.type === 'definition' && right.type === 'definition' ? 0 : undefined;

/** Writes text inside a construct, right behind what was written before it. */
const part = (
  state: WriterState,
  construct: string,
  text: string | null | undefined,
  config: SafeConfig
): string => {
  const exit = state.enter(construct);
  const value = state.safe(text, config);

  exit();

  return value;
};

/** Writes an address and its title, up to and with `close`. */
const target = (
  state: WriterState,
  before: string,
  url: string,
  title: string | null | undefined,
  close: string
): string => {
  const hasTitle = typeof title === 'string';
  const quote = chosen(state, 'quote');
  let value = '';
  const add = (construct: string, text: string, after: string) => {
    value += part(state, construct, text, { after, before: before + value });
  };

  if ((!url && (hasTitle || !close)) || /^<|[\0- \u007F]/.test(url)) {
    value += '<';
    add('destinationLiteral', url, '>');
    value += '>';
  } else add('destinationRaw', url, hasTitle ? ' ' : close || '\n');
  if (hasTitle) {
    value += ` ${quote}`;
    add(quote === '"' ? 'titleQuote' : 'titleApostrophe', title, quote);
    value += quote;
  }

  return value + close;
};

const REFUSED_START = /^(\[\^(?:\\.|[^\\\]])*\]:)(?: |\n {4})/;

/**
 * Without footnotes, `[^1]: javascript:alert(1)` defines a link, and so may the
 * lines below it. Behind a blank line both readings are safe.
 */
const refuseUrls = (note: string): string => {
  const [head, label] = REFUSED_START.exec(note) ?? [];

  if (!head) return note;
  const defined = [...readMarkdown(note).refs.links.values()];
  const isSafe = defined.every(
    ({ url }) => decideInterchangeUrl('navigation', url).ok
  );

  return isSafe ? note : `${label}\n\n    ${note.slice(head.length)}`;
};

type Fence = Readonly<{
  info: Array<readonly [construct: string, text: string | null | undefined]>;
  least: number;
  mark: string;
  name: string;
}>;

const fenced = (
  text: string,
  state: WriterState,
  { info, least, mark, name }: Fence
): string => {
  const run = mark.repeat(Math.max(longestRun(text, mark) + 1, least));
  const exit = state.enter(name);
  let value = run;

  info.forEach(([construct, words], index) => {
    if (!words) return;
    value += part(state, construct, words, {
      after: index < info.length - 1 ? ' ' : '\n',
      before: value,
      encode: [mark],
    });
    if (info[index + 1]?.[1]) value += ' ';
  });
  exit();

  return `${value}\n${text}${text && '\n'}${run}`;
};

type Side = 'center' | 'left' | 'right' | null | undefined;

const layTable = (
  rows: readonly string[][],
  align: readonly Side[],
  isAligned: boolean
): string => {
  const sizes: number[] = [];

  for (const row of rows) {
    for (const [at, cell] of row.entries()) {
      sizes[at] = Math.max(sizes[at] ?? 0, cell.length);
    }
  }
  const sides = sizes.map((_, at) => align[at]);
  const ends = sides.map((side) => ({
    after: side === 'center' || side === 'right' ? ':' : '',
    before: side === 'center' || side === 'left' ? ':' : '',
  }));
  const widths = ends.map(({ after, before }, at) =>
    Math.max(before.length + after.length + 1, sizes[at])
  );
  // Without columns to line up, three hyphens are what people write.
  const rule = ends.map(({ after, before }, at) => {
    const size = isAligned ? widths[at] - before.length - after.length : 3;

    return before + '-'.repeat(size) + after;
  });
  const line = (row: readonly string[]) =>
    `|${sides
      .map((side, at) => {
        const cell = row[at] ?? '';

        if (!isAligned) return cell ? ` ${cell} |` : ' |';
        const free = widths[at] - cell.length;
        const before =
          side === 'right' ? free : side === 'center' ? Math.ceil(free / 2) : 0;

        return ` ${' '.repeat(before)}${cell}${' '.repeat(free - before)} |`;
      })
      .join('')}`;
  const [head = [], ...body] = rows;

  return [head, rule, ...body].map(line).join('\n');
};

const countOpeners = (text: string) => text.match(/<[!/?A-Za-z]/g)?.length ?? 0;

const attributesOf = (
  { attributes }: MdxJsxFlowElement | MdxJsxTextElement,
  isMdx: boolean | undefined
): string =>
  attributes
    .map((attribute) => {
      if (attribute.type !== 'mdxJsxAttribute') {
        return isMdx ? ` {${attribute.value}}` : '';
      }
      const { name, value } = attribute;

      if (value === null || value === undefined) return ` ${name}`;
      if (typeof value !== 'object') {
        return ` ${name}="${escapeMarkdownTagAttribute(value)}"`;
      }

      return isMdx
        ? ` ${name}={${value.value}}`
        : ` ${name}="${escapeMarkdownTagAttribute(value.value)}"`;
    })
    .join('');

const withPeek = (handle: Handle, peek: Peek): Handle =>
  Object.assign(handle, { peek });

/** What writes each kind of node that `syntax` can read. */
export const createHandlers = (
  syntax: Syntax,
  /** Whether this link reads back as an address without brackets. */
  isBare: (node: Link) => boolean
): Record<string, Handle> => {
  const { mdx, singleDollar } = syntax;
  const inLines = (text: string) => (mdx ? keepTagsInLine(text) : text);

  /** Marks around a node. The writer chooses them once it knows what is beside them. */
  const attention = (
    get: (state: WriterState) => Attention,
    first: Peek
  ): Handle =>
    Object.assign(
      (node: Nodes, _: unknown, state: WriterState, info: WriteInfo) => {
        const exit = state.enter('phrasing');
        const value = state.containerPhrasing({ children: [node] }, info);

        exit();

        return value;
      },
      { attention: (_: unknown, state: WriterState) => get(state), peek: first }
    );
  const starred = (name: 'emphasis' | 'strong', size: number): Handle =>
    attention(
      (state) => ({
        construct: name,
        markers:
          chosen(state, name) === '*'
            ? CHOICES[name]
            : [...CHOICES[name]].reverse(),
        sizes: [size],
      }),
      (_, __, state) => chosen(state, name)
    );
  const isAutolink = (node: Link, { options }: WriterState): boolean => {
    const [only, more] = node.children;

    return (
      !options.resourceLink &&
      !node.title &&
      !more &&
      only?.type === 'text' &&
      (only.value === node.url || `mailto:${only.value}` === node.url) &&
      /^[a-z][+\-.a-z]+:[^\0- <>\u007F]*$/i.test(node.url)
    );
  };
  /** MDX has no address between angle brackets, and in a cell none can hold a pipe. */
  const isExplicit = (node: Link, state: WriterState): boolean =>
    !isAutolink(node, state) ||
    (mdx && !isBare(node)) ||
    (node.url.includes('|') && state.stack.includes('tableCell'));
  /** Hides `phrasing`, because no other markup can form in what comes next. */
  const plainly = <T>(state: WriterState, write: () => T): T => {
    const { stack } = state;

    state.stack = stack.filter((name) => name !== 'phrasing');
    const value = write();

    state.stack = stack;

    return value;
  };
  const reference = (
    node: Parameters<WriterState['associationId']>[0] & {
      referenceType?: string;
    },
    state: WriterState,
    before: string,
    text: string
  ): string => {
    const label = plainly(state, () =>
      part(state, 'reference', state.associationId(node), {
        after: ']',
        before: `${before}${text}][`,
      })
    );

    if (node.referenceType === 'full' || !text || text !== label) {
      return `${before}${text}][${label}]`;
    }

    return `${before}${text}]${node.referenceType === 'shortcut' ? '' : '[]'}`;
  };
  const link: Handle = (node: Link, _, state, info) => {
    if (!isExplicit(node, state)) {
      if (isBare(node)) return node.url;

      return plainly(state, () => {
        const exit = state.enter('autolink');
        const value = state.containerPhrasing(node, {
          ...info,
          after: '>',
          before: '<',
        });

        exit();

        return `<${value}>`;
      });
    }
    const exit = state.enter('link');
    const leave = state.enter('label');
    const tracker = state.createTracker(info);

    tracker.move('[');
    const text = state.containerPhrasing(node, {
      ...tracker.current(),
      after: '](',
      before: '[',
    });

    leave();
    let title = node.title || undefined;
    // With a colon behind its first bracket, this would define a link.
    const close = /^(?:\\[^]|[^\\[\]])*\]:/;

    if (!title && /[\n\r]$/.test(info.before) && close.test(text)) title = '';
    const open = `[${text}](`;
    const value = open + target(state, open, node.url, title, ')');

    exit();

    return value;
  };
  /** In MDX a paragraph in a tag needs lines of its own. */
  const TAG_LAYOUT: TagLayout = mdx
    ? { gap: '\n', indent: '  ' }
    : { gap: '', indent: '' };
  const flowTag: Handle = (node: MdxJsxFlowElement, _, state, info) => {
    const name = node.name ?? '';
    const open = `<${name}${attributesOf(node, mdx)}`;
    const [only, more] = node.children;

    if (!only) return `${open} />`;
    const { tags = {} } = state.options;
    const layout = Object.hasOwn(tags, name) ? tags[name] : TAG_LAYOUT;
    const { gap, indent } = layout.gap ? layout : TAG_LAYOUT;
    const exit = state.enter('mdxJsxFlowElement');
    let value = '';

    if (!more && only.type === 'paragraph' && !layout.gap) {
      const line = state.handle(only, node, state, {
        ...info,
        after: '<',
        before: '>',
      });
      // Such a line may be HTML to other readers, where a backslash escapes nothing.
      const isSafe =
        mdx ||
        (!line.includes('\n') &&
          countOpeners(line) === openersIn(only.children));

      if (isSafe) value = inLines(`${open}>${line}</${name}>`);
    }
    if (!value) {
      const inner = state.indentLines(
        state.containerFlow(node, info),
        (line, __, isBlank) => (isBlank ? '' : indent) + line
      );

      value = `${open}>${gap || '\n\n'}${inner}${gap || '\n\n'}</${name}>`;
    }
    exit();

    return value;
  };
  const openersIn = (nodes: readonly PhrasingContent[]): number =>
    nodes.reduce((count, node) => {
      if (node.type === 'html') return count + countOpeners(node.value);
      const inner = 'children' in node ? openersIn(node.children) : 0;
      const own =
        node.type === 'mdxJsxTextElement'
          ? (node.children.length === 0 ? 1 : 2) +
            countOpeners(attributesOf(node, mdx))
          : 0;

      return count + own + inner;
    }, 0);
  const textTag: Handle = (node: MdxJsxTextElement, _, state, info) => {
    const name = node.name ?? '';
    const open = `<${name}${attributesOf(node, mdx)}`;

    if (node.children.length === 0) return `${open} />`;
    const exit = state.enter('mdxJsxTextElement');
    const tracker = state.createTracker(info);

    tracker.move(`${open}>`);
    const text = state.containerPhrasing(node, {
      ...tracker.current(),
      after: '<',
      before: '>',
    });

    exit();

    return `${open}>${text}</${name}>`;
  };
  const cell: Handle = (node: TableCell, _, state, info) => {
    const exit = state.enter('tableCell');
    const leave = state.enter('phrasing');
    const value = state.containerPhrasing(node, {
      ...info,
      after: '|',
      before: '|',
    });

    leave();
    exit();

    return value;
  };
  const cells = (node: TableRow, state: WriterState, info: WriteInfo) => {
    const exit = state.enter('tableRow');
    const values = node.children.map((kid) =>
      state.handle(kid, node, state, info)
    );

    exit();

    return values;
  };
  const list: Handle = (node: List, parent, state, info) => {
    const exit = state.enter('list');
    const { bulletCurrent, bulletLastUsed, indexStack, stack } = state;
    const [first] = node.children;
    const name = node.ordered ? 'bulletOrdered' : 'bullet';
    const bullet = chosen(state, name);
    const isAlone =
      !first?.children[0] &&
      [1, 2, 3].every((up) => indexStack.at(-up) === 0) &&
      ['list', 'listItem', 'list', 'listItem'].every(
        (it, up) => stack.at(-1 - up) === it
      );
    const rule = node.children.some(
      (it) => it.children[0]?.type === 'thematicBreak'
    )
      ? chosen(state, 'rule')
      : undefined;
    const marks = node.ordered
      ? [bullet, ...CHOICES[name]]
      : [bullet, otherBullet(state, bullet), ...CHOICES[name]];

    // The same marker again would go on with the list before. Three of them
    // alone on a line, or one before a rule, would be a rule.
    state.bulletCurrent =
      marks.find(
        (mark) =>
          !(parent && mark === bulletLastUsed) &&
          mark !== rule &&
          !(isAlone && mark !== '+' && mark === bulletCurrent)
      ) ?? bullet;
    const value = state.containerFlow(node, info);

    state.bulletLastUsed = state.bulletCurrent;
    state.bulletCurrent = bulletCurrent;
    exit();

    return value;
  };
  const listItem: Handle = (
    node: ListItem,
    parent: List | undefined,
    state,
    info
  ) => {
    const indent = chosen(state, 'listItemIndent');
    let bullet = state.bulletCurrent || chosen(state, 'bullet');

    if (parent?.type === 'list' && parent.ordered) {
      const at = state.indexStack.at(-1) ?? 0;
      const index =
        parent.children[at] === node ? at : parent.children.indexOf(node);
      const { start } = parent;
      const from = typeof start === 'number' && start > -1 ? start : 1;

      bullet = `${from + (state.options.incrementListMarker === false ? 0 : index)}${bullet}`;
    }
    const isWide =
      indent === 'tab' ||
      (indent === 'mixed' && !!(parent?.spread || node.spread));
    const width = bullet.length + 1;
    const size = isWide ? Math.ceil(width / 4) * 4 : width;
    const isTask =
      !!syntax.tasks &&
      typeof node.checked === 'boolean' &&
      (node.children[0]?.type ?? 'paragraph') === 'paragraph';
    const box = isTask ? `[${node.checked ? 'x' : ' '}]` : '';
    const tracker = state.createTracker(info);

    tracker.move(bullet.padEnd(size) + box);
    tracker.shift(size);
    const exit = state.enter('listItem');
    const value = state.indentLines(
      state.containerFlow(node, tracker.current()),
      (line, index, blank) => {
        if (index) return (blank ? '' : ' '.repeat(size)) + line;
        const head = [box, line].filter(Boolean).join(' ');

        return head ? bullet.padEnd(size) + head : bullet;
      }
    );

    exit();

    return value;
  };
  const heading: Handle = (node: Heading, _, state, info) => {
    const rank = Math.max(Math.min(6, node.depth || 1), 1);
    // A break tag fits on the line of its heading.
    const isUnder =
      isUnderlined(node, state) && (!mdx || !!state.options.setext);
    const mark = '#'.repeat(rank);
    const tracker = state.createTracker(info);

    if (!isUnder) tracker.move(`${mark} `);
    const exit = state.enter(isUnder ? 'headingSetext' : 'headingAtx');
    const leave = state.enter('phrasing');
    const text = inLines(
      state.containerPhrasing(node, {
        ...tracker.current(),
        after: '\n',
        before: isUnder ? '\n' : '# ',
      })
    );

    leave();
    exit();
    if (isUnder) {
      const last = text.slice(
        Math.max(text.lastIndexOf('\r'), text.lastIndexOf('\n')) + 1
      );

      return `${text}\n${(rank === 1 ? '=' : '-').repeat(last.length)}`;
    }
    // A space at the start would only be layout.
    const own = text.replace(
      /^[\t ]/,
      (space) => `&#x${space === ' ' ? 20 : 9};`
    );

    return [mark, own, state.options.closeAtx ? mark : '']
      .filter(Boolean)
      .join(' ');
  };
  const PHRASING =
    /^(?:break|delete|emphasis|footnoteReference|image|imageReference|inlineCode|inlineMath|link|linkReference|mdxJsxTextElement|mdxTextExpression|strong|text|wikilink)$/;
  const html = withPeek(
    ({ value }, parent: { children?: Nodes[] } | undefined, { indexStack }) => {
      const above = parent?.children?.[(indexStack.at(-1) ?? 0) - 1]?.type;

      const source = mdx
        ? (value || '').replace(
            /<!--([\s\S]*?)-->/g,
            (_: string, text: string) => `{/*${text.replaceAll('*/', '* /')}*/}`
          )
        : value || '';

      // Behind spaces, a tag would join the list or the note above it.
      return above === 'list' || above === 'footnoteDefinition'
        ? source.slice(skipBlank(source, 0))
        : source;
    },
    ({ value }) => value || ''
  );
  const handlers: Record<string, Handle> = {
    blockquote(node, _, state, info) {
      const exit = state.enter('blockquote');
      const tracker = state.createTracker(info);

      tracker.move('> ');
      tracker.shift(2);
      const value = state.indentLines(
        state.containerFlow(node, tracker.current()),
        (line, __, blank) => `>${blank ? '' : ' '}${line}`
      );

      exit();

      return value;
    },
    break(_, __, { stack, unsafe }, { before }) {
      // A heading or a cell has one line.
      const isFlat = unsafe.some(
        (pattern) =>
          pattern.character === '\n' &&
          !pattern.before &&
          !pattern.after &&
          isInScope(stack, pattern)
      );

      if (!isFlat) return '\\\n';
      if (mdx) return '<br />';

      return /[\t ]/.test(before) ? '' : ' ';
    },
    code(node, _, state) {
      const text = node.value || '';
      const mark = chosen(state, 'fence');
      const kind = mark === '`' ? 'GraveAccent' : 'Tilde';

      if (isIndentedCode(node, state)) {
        return state.indentLines(text, (line, __, blank) =>
          blank ? line : `    ${line}`
        );
      }

      return fenced(text, state, {
        info: [
          [`codeFencedLang${kind}`, node.lang],
          [`codeFencedMeta${kind}`, node.lang ? node.meta : null],
        ],
        least: 3,
        mark,
        name: 'codeFenced',
      });
    },
    definition(node: Definition, _, state) {
      const exit = state.enter('definition');
      const label = part(state, 'label', state.associationId(node), {
        after: ']',
        before: '[',
      });
      const open = `[${label}]: `;
      const value =
        open + target(state, open, node.url, node.title || null, '');

      exit();

      return value;
    },
    emphasis: starred('emphasis', 1),
    heading,
    html,
    image: withPeek(
      (node: Image, _, state) => {
        const exit = state.enter('image');
        const alt = part(state, 'label', node.alt, {
          after: ']',
          before: '![',
        });
        const open = `![${alt}](`;
        const value =
          open + target(state, open, node.url, node.title || null, ')');

        exit();

        return value;
      },
      () => '!'
    ),
    imageReference: withPeek(
      (node, _, state) => {
        const exit = state.enter('imageReference');
        const alt = part(state, 'label', node.alt, {
          after: ']',
          before: '![',
        });
        const value = reference(node, state, '![', alt);

        exit();

        return value;
      },
      () => '!'
    ),
    inlineCode: withPeek(
      ({ value }, _, state) =>
        value ? inCell(spanOf(value, '`', freeRun(value, '`', 1)), state) : '',
      () => '`'
    ),
    link: withPeek(link, (node: Link, _, state) =>
      isExplicit(node, state) ? '[' : isBare(node) ? node.url[0] : '<'
    ),
    linkReference: withPeek(
      (node, _, state, info) => {
        const exit = state.enter('linkReference');
        const leave = state.enter('label');
        const text = state.containerPhrasing(node, {
          ...info,
          after: ']',
          before: '[',
        });

        leave();
        const value = reference(node, state, '[', text);

        exit();

        return value;
      },
      () => '['
    ),
    list,
    listItem,
    mdxJsxFlowElement: flowTag,
    mdxJsxTextElement: withPeek(textTag, () => '<'),
    paragraph(node, _, state, info) {
      const exit = state.enter('paragraph');
      const leave = state.enter('phrasing');
      const value = inLines(state.containerPhrasing(node, info));

      leave();
      exit();

      return value;
    },
    root(node: Root, _, state, info) {
      if (!node.children.some(({ type }) => PHRASING.test(type))) {
        return state.containerFlow(node, info);
      }
      const exit = state.enter('phrasing');
      const value = state.containerPhrasing(node, info);

      exit();

      return value;
    },
    strong: starred('strong', 2),
    text(node, parent: Parent | undefined, state, info) {
      const index = state.indexStack.at(-1) ?? 0;
      const siblings: readonly Nodes[] = parent?.children ?? [];

      return state.safe(node.value, {
        ...info,
        afterNode: siblings[index + 1],
        beforeNode: siblings[index - 1],
      });
    },
    thematicBreak(_, __, state) {
      const { ruleRepetition, ruleSpaces } = state.options;
      const size = ruleRepetition || 3;

      if (size < 3) {
        throw new Error(
          `Cannot write Markdown with \`${size}\` for \`options.ruleRepetition\`. Use 3 or more.`
        );
      }

      return Array.from({ length: size }, () => chosen(state, 'rule')).join(
        ruleSpaces ? ' ' : ''
      );
    },
  };

  handlers.hardBreak = handlers.break;
  if (syntax.strike) {
    handlers.delete = attention(
      () => ({ construct: 'strikethrough', markers: ['~'], sizes: [2, 1] }),
      () => '~'
    );
  }
  if (syntax.tables) {
    Object.assign(handlers, {
      table(node, _, state, info) {
        const exit = state.enter('table');
        const rows = (node.children as TableRow[]).map((row) =>
          cells(row, state, info)
        );
        const [head = []] = rows;

        exit();
        // Such a first row would turn the line above it into the first row.
        if (
          head[0] &&
          head.every((text) => /^[\t ]*:?-+:?[\t ]*$/.test(text))
        ) {
          head[0] = head[0].replace(/[:-]/, (mark) => `\\${mark}`);
        }

        return layTable(
          rows,
          node.align ?? [],
          state.options.tablePipeAlign !== false
        );
      },
      tableCell: cell,
      tableRow: (node, _, state, info) =>
        layTable([cells(node, state, info)], [], true).split('\n')[0],
    } satisfies Record<string, Handle>);
  }
  if (syntax.footnotes) {
    Object.assign(handlers, {
      footnoteDefinition(node: FootnoteDefinition, _, state, info) {
        const exit = state.enter('footnoteDefinition');
        const label = part(state, 'label', state.associationId(node), {
          after: ']',
          before: '[^',
        });
        const open = `[^${label}]:`;
        const tracker = state.createTracker(info);

        tracker.move(open);
        tracker.shift(4);
        const value =
          node.children.length > 0
            ? `${open} ${state.indentLines(
                state.containerFlow(node, tracker.current()),
                (line, index, blank) => (index && !blank ? `    ${line}` : line)
              )}`
            : open;

        exit();

        return refuseUrls(value);
      },
      footnoteReference: withPeek(
        (node: FootnoteReference, _, state) => {
          const exit = state.enter('footnoteReference');
          const label = part(state, 'reference', state.associationId(node), {
            after: ']',
            before: '[^',
          });

          exit();

          return `[^${label}]`;
        },
        () => '['
      ),
    } satisfies Record<string, Handle>);
  }
  if (syntax.math) {
    Object.assign(handlers, {
      inlineMath: withPeek(
        ({ value }, _, state, { after }) => {
          const text = value || '';
          // Before a digit, one dollar sign would end a price.
          const least = singleDollar && !/^\d/.test(after) ? 1 : 2;

          return inCell(spanOf(text, '$', freeRun(text, '$', least)), state);
        },
        () => '$'
      ),
      math: (node, _, state) =>
        fenced(node.value || '', state, {
          info: [['mathFlowMeta', node.meta]],
          least: 2,
          mark: '$',
          name: 'mathFlow',
        }),
    } satisfies Record<string, Handle>);
  }
  if (syntax.wikilinks) {
    handlers.wikilink = withPeek(
      (node: MdWikilink, _, { stack }) => {
        const { alias, blockId, embed, heading: place, target: page } = node;
        const pipe = stack.includes('tableCell') ? String.raw`\|` : '|';
        const at =
          blockId === undefined
            ? place === undefined
              ? ''
              : `#${place}`
            : `#^${blockId}`;

        return `${embed ? '!' : ''}[[${page}${at}${alias === undefined ? '' : pipe + alias}]]`;
      },
      ({ embed }: MdWikilink) => (embed ? '!' : '[')
    );
  }
  if (mdx) {
    const braces: Handle = ({ value }) => `{${value}}`;

    Object.assign(handlers, {
      mdxFlowExpression: braces,
      mdxjsEsm: ({ value }) => value,
      mdxTextExpression: withPeek(braces, () => '{'),
    } satisfies Record<string, Handle>);
  }

  return handlers;
};

/** The label of a node that refers to another one, as it was typed. */
export const associationId: WriterState['associationId'] = ({
  identifier,
  label,
}) => label || unescape(identifier ?? '');
