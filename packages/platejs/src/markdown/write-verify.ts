import { decideInterchangeUrl } from '../interchange';
import { asReference, type EscapeStyle } from './escape';
import * as T from './grammar/text';
import { escapeMarkdownTagAttribute, readMarkdown } from './read';
import type { IrNode } from './types';

const LINE_ENDING = /\r\n?|\n/g;
const BLOCK_NAMES =
  /^(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)$/i;
const REFUSED_START = /^(\[\^(?:\\.|[^\\\]])*\]:)(?: |\n {4})/;
const MDX_COMMENT = /^\s*\/\*((?:(?!\*\/)[\s\S])*)\*\/\s*$/;
const BREAK_TAGS = /<br\s*\/?>/gi;
const [OPEN, INNER, CLOSE, TAG_MARK] = ['\u0001', '\u0002', '\u0003', '\u0004'];

export const firstChar = ([first = '']: string) => first;
export const lastChar = (s: string) =>
  (s.codePointAt(s.length - 2) ?? 0) > 0xff_ff ? s.slice(-2) : s.slice(-1);
export const associationId = ({ identifier, label }: IrNode) =>
  label || T.unescape(identifier ?? '');
export const countOpeners = (s: string) =>
  s.match(/<[!/?A-Za-z]/g)?.length ?? 0;

export const indentLines = (
  value: string,
  map: (line: string, index: number, blank: boolean) => string
): string => {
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

export const htmlKind = (value: string): 'any' | 'block' | 'closed' | null => {
  const [, markup, slash, name] =
    /^[\t ]*<(?:(!--|!\[|![a-z]|\?)|(\/?)([a-z][a-z\d-]*))/i.exec(value) ?? [];
  if (markup) return 'closed';
  if (!name) return null;
  if (!slash && /^(?:pre|script|style|textarea)$/i.test(name)) return 'closed';
  return BLOCK_NAMES.test(name) ? 'block' : 'any';
};

export const longestRun = (text: string, mark: string): number => {
  let max = 0;
  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at)) {
    const from = at;
    while (text[at] === mark) at += 1;
    max = Math.max(max, at - from);
  }
  return max;
};

export const freeRun = (text: string, mark: string, least: number): string => {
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

export const spanOf = (value: string, mark: string, run: string): string => {
  const text = value.replace(/\r\n?|\n/g, ' ');
  const pad =
    /[^ ]/.test(text) &&
    ((text.startsWith(' ') && text.endsWith(' ')) ||
      text.startsWith(mark) ||
      text.endsWith(mark));
  return pad ? `${run} ${text} ${run}` : run + text + run;
};

export const someLeaf = (
  node: IrNode,
  pred: (n: IrNode) => boolean
): boolean =>
  node.children ? node.children.some((k) => someLeaf(k, pred)) : pred(node);

export const tailOf = (node: IrNode): IrNode =>
  (node.type === 'blockquote' ||
    node.type === 'list' ||
    node.type === 'listItem') &&
  node.children?.length
    ? tailOf(node.children.at(-1) as IrNode)
    : node;

export const attributesOf = (
  node: IrNode,
  isMdx: boolean | undefined
): string =>
  (node.attributes ?? [])
    .map((a) =>
      a.type !== 'mdxJsxAttribute'
        ? isMdx
          ? ` {${a.value}}`
          : ''
        : a.value == null
          ? ` ${a.name}`
          : typeof a.value !== 'object'
            ? ` ${a.name}="${escapeMarkdownTagAttribute(a.value)}"`
            : isMdx
              ? ` ${a.name}={${a.value.value}}`
              : ` ${a.name}="${escapeMarkdownTagAttribute(a.value.value)}"`
    )
    .join('');

export const refuseUrls = (note: string): string => {
  const [head, label] = REFUSED_START.exec(note) ?? [];
  if (!head) return note;
  const isSafe = [...readMarkdown(note).refs.links.values()].every(
    ({ url }) => decideInterchangeUrl('navigation', url).ok
  );
  return isSafe ? note : `${label}\n\n    ${note.slice(head.length)}`;
};

export type Token = { isMark: boolean; value: string };
export type Style = Readonly<{
  escape: EscapeStyle;
  isFenced: boolean;
  marking: 'besides' | 'first' | 'inside';
}>;

export const encodeTokenEdge = (tokens: readonly Token[], isFirst: boolean) => {
  const token = isFirst ? tokens[0] : tokens.at(-1);
  if (!token || token.isMark) return;
  const { value } = token;
  if (isFirst) {
    const ch = firstChar(value);
    token.value = asReference(ch) + value.slice(ch.length);
    return;
  }
  const ch = lastChar(value);
  const rest = value.slice(0, value.length - ch.length);
  const [slashes = ''] = /\\*$/.exec(rest) ?? [];
  token.value = rest + (slashes.length % 2 ? '\\' : '') + asReference(ch);
};

export const stylesFor = ({ cjk }: T.Syntax): Style[] =>
  (['needed', 'every'] as const).flatMap((escape) => {
    const besides: Style = { escape, isFenced: false, marking: 'besides' };
    const first: Style = { ...besides, marking: 'first' };
    const inside: Style = { ...besides, marking: 'inside' };
    return [
      ...(cjk ? [first, besides] : [besides, first]),
      inside,
      { ...inside, isFenced: true },
    ];
  });

const box = (
  kind: string,
  props: readonly unknown[] = [],
  inner = ''
): string =>
  `${OPEN}${kind}${JSON.stringify(props.map((p) => p ?? ''))}${INNER}${inner}${CLOSE}`;
const isJsxText = ({ type }: IrNode) =>
  type === 'mdxJsxTextElement' || type === 'mdxTextExpression';

export const layTable = (
  rows: readonly string[][],
  align: ReadonlyArray<'center' | 'left' | 'right' | null | undefined>,
  isAligned: boolean
): string => {
  const sizes: number[] = [];
  for (const row of rows) {
    row.forEach((cell, at) => {
      sizes[at] = Math.max(sizes[at] ?? 0, cell.length);
    });
  }
  const ends = sizes.map((_, at) => {
    const s = align[at];
    return {
      after: s === 'center' || s === 'right' ? ':' : '',
      before: s === 'center' || s === 'left' ? ':' : '',
      side: s,
    };
  });
  const widths = ends.map(({ after, before }, at) =>
    Math.max(before.length + after.length + 1, sizes[at])
  );
  const rule = ends.map(
    ({ after, before }, at) =>
      before +
      '-'.repeat(isAligned ? widths[at] - before.length - after.length : 3) +
      after
  );
  const line = (row: readonly string[]) =>
    `|${ends
      .map(({ side }, at) => {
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

export const createSigner = (
  isOpaque: (node: IrNode) => boolean,
  hasNote: (label: string) => boolean
) => {
  let hasOpaque = false;
  const all = (nodes: readonly IrNode[] = []): string =>
    nodes.map(sign).join('');
  const row = (node: IrNode): string => {
    const cells = (node.children ?? []).map((c) =>
      box('cell', [], T.trim(all(c.children)))
    );
    const empty = box('cell');
    return box(
      'row',
      [],
      cells.slice(0, cells.findLastIndex((c) => c !== empty) + 1).join('')
    );
  };
  const tag = (n: IrNode) => {
    const [only, more] = n.children ?? [];
    return box(
      'tag',
      [
        n.name,
        (n.attributes ?? []).map((a) =>
          'name' in a ? [a.name, a.value] : [a.value]
        ),
      ],
      all(!more && only?.type === 'paragraph' ? only.children : n.children)
    );
  };
  const expr = (n: IrNode) => {
    const cm = MDX_COMMENT.exec(n.value ?? '');
    return cm
      ? `${TAG_MARK}!--${cm[1]}-->`
      : box('expression', [n.value ?? '']);
  };
  const math = (n: IrNode) => box(n.type, [T.trim(n.value ?? '')]);
  const HANDLERS: Record<string, (n: IrNode) => string> = {
    break: () => box('break'),
    code: (n) => box('code', [n.lang, T.trim(n.meta ?? ''), n.value ?? '']),
    footnoteDefinition: (n) =>
      box(
        'note',
        [T.normalizeLabel(n.label || n.identifier || '')],
        all(n.children)
      ),
    footnoteReference: (n) => {
      const l = T.normalizeLabel(n.label || n.identifier || '');
      return hasNote(l)
        ? box('mark', [l])
        : `[^${n.label || n.identifier || ''}]`;
    },
    heading: (n) => box('heading', [n.depth], all(n.children)),
    html: (n) => {
      const v = n.value ?? '';
      return !v.includes('<')
        ? T.unescape(v)
        : v
            .slice(T.skipBlank(v, 0))
            .replace(BREAK_TAGS, box('break'))
            .replaceAll('<', TAG_MARK);
    },
    image: (n) => box('image', [n.url, n.title, n.alt]),
    inlineCode: (n) => box('inlineCode', [n.value ?? '']),
    inlineMath: math,
    link: (n) => box('link', [n.url, n.title], all(n.children)),
    list: (n) =>
      box('list', [n.ordered ? (n.start ?? 1) : -1], all(n.children)),
    listItem: (n) => box('item', [n.checked], all(n.children)),
    math,
    mdxFlowExpression: expr,
    mdxjsEsm: (n) => box('mdxjsEsm', [n.value ?? '']),
    mdxJsxFlowElement: tag,
    mdxJsxTextElement: tag,
    mdxTextExpression: expr,
    paragraph: (n) => {
      const ch = n.children ?? [];
      const tags = ch.filter(isJsxText);
      if (
        tags.length > 0 &&
        ch.every(
          (c) => isJsxText(c) || (c.type === 'text' && !T.trim(c.value ?? ''))
        )
      ) {
        return all(tags);
      }
      const inner = all(ch);
      return inner && box('paragraph', [], inner);
    },
    table: (n) => {
      const align = [...(n.align ?? [])];
      while (align.length > 0 && !align.at(-1)) align.pop();
      return box('table', align, (n.children ?? []).map(row).join(''));
    },
    tableRow: row,
    text: (n) => n.value ?? '',
    thematicBreak: () => box('rule'),
    wikilink: (n) =>
      box('wikilink', [n.alias, n.blockId, n.embed, n.heading, n.target]),
  };
  const sign = (node: IrNode): string => {
    if (isOpaque(node)) {
      hasOpaque = true;
      return '';
    }
    const h = HANDLERS[node.type];
    return h
      ? h(node)
      : box(node.type, [], node.children ? all(node.children) : '');
  };
  return (node: IrNode): string | null => {
    hasOpaque = false;
    const signed = sign(node);
    return hasOpaque ? null : signed;
  };
};

export const findMisread = (
  want: ReadonlyArray<string | null>,
  got: readonly string[]
): number[] => {
  const wrong: number[] = [];
  let places: Map<string, number[]> | null = null;
  let at = 0;
  let isLoose = false;
  const find = (signed: string): number => {
    if (!places) {
      places = new Map();
      got.forEach((v, idx) => {
        const known = places?.get(v);
        if (known) known.push(idx);
        else places?.set(v, [idx]);
      });
    }
    const known = places.get(signed) ?? [];
    while (known.length > 0 && known[0] < at) known.shift();
    return known[0] ?? -1;
  };
  for (const [index, signed] of want.entries()) {
    if (signed === '') continue;
    if (signed === null) {
      isLoose = true;
      continue;
    }
    const found: number = isLoose ? find(signed) : got[at] === signed ? at : -1;
    isLoose = found < 0;
    if (isLoose) wrong.push(index);
    else at = found + 1;
  }
  if (!isLoose && at < got.length) wrong.push(want.length - 1);
  return wrong;
};
