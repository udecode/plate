import {
  type Block,
  type BlockOptions,
  NestingError,
  parseBlocks,
  splitRow,
} from './grammar/blocks';
import * as I from './grammar/inline';
import * as T from './grammar/text';
import type { IrNode, IrPoint, IrPosition, IrRoot } from './types';

export const BYTE_ORDER_MARK = '\uFEFF';
export const MARKDOWN_TAG_NAME = /^[A-Za-z][\w-]*$/;
export type MarkdownTagKind = 'block' | 'inline';
type MarkdownTagRegistry = ReadonlyMap<string, MarkdownTagKind>;

const BREAK_TAG = /^<br\s*\/?>$/;
const LIST_TAG = /^(?:input|li|ol|ul)$/;
const VOID_TAGS = new Set(
  'area base br col embed hr img input link meta source track wbr'.split(' ')
);
const ATTR_ESC: Record<string, string> = {
  '\0': '&#0;',
  '\n': '&#10;',
  '\r': '&#13;',
  '"': '&quot;',
  '&': '&amp;',
  '|': '&#124;',
};

export const escapeMarkdownTagAttribute = (value: string): string =>
  value.replaceAll(/["&\n\r|\0]/g, (ch) => ATTR_ESC[ch]);

export const sourcePoints = (source: string) => {
  const ending = /\r\n?|\n/g;
  const starts = [0];
  let line = 0;
  while (ending.test(source)) starts.push(ending.lastIndex);
  return (offset: number): Required<IrPoint> => {
    const isIn = (idx: number) =>
      offset >= starts[idx] &&
      offset < (starts[idx + 1] ?? Number.POSITIVE_INFINITY);
    if (isIn(line + 1)) line += 1;
    else if (!isIn(line)) {
      let high = starts.length - 1;
      line = 0;
      while (line < high) {
        const mid = Math.ceil((line + high) / 2);
        if (starts[mid] <= offset) line = mid;
        else high = mid - 1;
      }
    }
    return { column: offset - starts[line] + 1, line: line + 1, offset };
  };
};

const escapes =
  /*#__PURE__*/
  new WeakMap<IrNode, Array<readonly [from: number, to: number]>>();
const markEscaped = (text: IrNode, from: number, to: number): void => {
  const p = escapes.get(text);
  if (p) p.push([from, to]);
  else escapes.set(text, [[from, to]]);
};
export const isEscapedIn = (text: IrNode, from: number, to: number): boolean =>
  !!escapes.get(text)?.some(([s, e]) => s < to && e > from);
export const copyEscapes = (from: IrNode, to: IrNode, offset = 0): void => {
  for (const [s, e] of escapes.get(from) ?? []) {
    markEscaped(to, s + offset, e + offset);
  }
};

type TagPlace = {
  atEnd?: boolean;
  close?: IrPosition;
  open: IrPosition;
  raw: string;
  repair?: 'unclosed';
};
type TagData = {
  markdownTag?: TagPlace;
  markdownTagClose?: boolean;
  markdownTagRepair?: 'misplaced' | 'unmatched';
};
type TagMarker = IrNode & {
  flow: boolean;
  position: IrPosition;
  raw: string;
  tag: T.Tag;
  type: 'markdownTagMarker';
};

export const getMarkdownTagRepair = (node: { data?: unknown }) => {
  const data = node.data as TagData | undefined;
  if (data?.markdownTagRepair) {
    return {
      atEnd: false,
      repair: data.markdownTagRepair,
      reported: !data.markdownTagClose,
    };
  }
  return data?.markdownTag?.repair
    ? {
        atEnd: data.markdownTag.atEnd ?? false,
        repair: data.markdownTag.repair,
        reported: true,
      }
    : undefined;
};

export const getRepairImpact = ({
  lossPolicy,
  mdx,
}: Readonly<{ lossPolicy: 'allow' | 'reject'; mdx: boolean }>) =>
  ({
    impact: mdx ? 'lossy' : 'lossless',
    severity: mdx && lossPolicy === 'reject' ? 'error' : 'warning',
  }) as const;

export type ReadOptions = Readonly<{
  maxDepth?: number;
  unfinished?: T.OpenLinks;
}>;
const MARKS = { bold: 'strong', italic: 'emphasis', strike: 'delete' } as const;
const inBraces = (raw: string) => raw.slice(1, -1);

const createReader = (
  source: string,
  syntax: T.Syntax,
  refs: T.References,
  {
    growing,
    maxDepth = 1000,
    unfinished,
  }: ReadOptions & { growing?: Block | null } = {}
) => {
  const point = sourcePoints(source);
  const range = (from: number, to: number): IrPosition => ({
    end: point(to),
    start: point(from),
  });
  const scanner = I.inlineScanner(syntax, refs);
  let s = '';
  let cuts: number[] = [];
  let starts: readonly number[] = [];
  let piece = 0;
  let parent: { children: IrNode[]; position: IrPosition } = {
    children: [],
    position: range(0, 0),
  };
  const outer: Array<{ children: IrNode[]; position: IrPosition }> = [];
  let depth = 0;
  let alt: string | null = null;
  let images = 0;
  let imageFrom = 0;
  let hasTags = false;
  let isInCell = false;

  const sourceOf = (at: number, isEnd = false): number => {
    const starting = (idx: number) =>
      isEnd ? cuts[idx] < at : cuts[idx] <= at;
    while (piece + 1 < cuts.length && starting(piece + 1)) piece += 1;
    while (piece > 0 && !starting(piece)) piece -= 1;
    const from = starts[piece] + at - cuts[piece];
    return !isEnd &&
      s[at] === '|' &&
      at === cuts[piece] &&
      source[from - 1] === '\\'
      ? from - 1
      : from;
  };
  const rangeOf = ({ from, to }: { from: number; to: number }): IrPosition =>
    range(sourceOf(from), sourceOf(to, true));
  const push = (node: IrNode) => {
    parent.children.push(node);
  };
  const behindLine = (at: number) => {
    const from = sourceOf(at);
    return from + (source.startsWith('\r\n', from) ? 2 : 1);
  };
  const put = (value: string, from: number, end: number, isEscape = false) => {
    if (alt !== null) {
      alt += value;
      return;
    }
    const last = parent.children.at(-1);
    if (last?.type === 'text' && last.position) {
      const prevLen = (last.value ?? '').length;
      last.value = (last.value ?? '') + value;
      last.position.end = point(end);
      if (isEscape) markEscaped(last, prevLen, last.value.length);
      return;
    }
    const text: IrNode = {
      position: range(sourceOf(from), end),
      type: 'text',
      value,
    };
    push(text);
    if (isEscape) markEscaped(text, 0, value.length);
  };
  const enter = (
    node: IrNode & { children: IrNode[]; position: IrPosition }
  ) => {
    if (depth + outer.length >= maxDepth) throw new NestingError(maxDepth);
    push(node);
    outer.push(parent);
    parent = node;
  };
  const leave = () => {
    parent = outer.pop() ?? parent;
  };
  const element = (
    { attributes, name }: T.Tag,
    type: 'mdxJsxFlowElement' | 'mdxJsxTextElement',
    position: IrPosition
  ) => ({
    attributes: attributes as IrNode['attributes'],
    children: [] as IrNode[],
    name: name || null,
    position,
    type,
  });
  const isHtml = ({ name }: T.Tag, raw: string) =>
    !syntax.tags?.has(name) &&
    (BREAK_TAG.test(raw) || (isInCell && LIST_TAG.test(name)));
  const marker = (
    raw: string,
    tag: T.Tag,
    position: IrPosition,
    flow: boolean
  ): IrNode => {
    hasTags = true;
    return {
      flow,
      position,
      raw,
      tag,
      type: 'markdownTagMarker',
    } as TagMarker;
  };
  const note = (label: string) => {
    const key = T.normalizeLabel(label);
    return {
      identifier: key.slice(1).toLowerCase(),
      label: T.unescape(refs.notes.get(key) ?? label.slice(1)),
    };
  };
  const atomNode = (atom: I.Atom): IrNode => {
    const { from, kind, tag, value } = atom;
    const position = rangeOf(atom);
    if (tag && kind === 'tag') {
      if (!syntax.mdx) return marker(value, tag, position, false);
      return isHtml(tag, value)
        ? { position, type: 'html', value }
        : element(tag, 'mdxJsxTextElement', position);
    }
    if (kind === 'code') return { position, type: 'inlineCode', value };
    if (kind === 'expression') {
      return { position, type: 'mdxTextExpression', value: inBraces(value) };
    }
    if (kind === 'html') {
      return {
        ...(tag ? { data: { markdownTagRepair: 'unmatched' } } : {}),
        position,
        type: 'html',
        value,
      };
    }
    if (kind === 'math') return { position, type: 'inlineMath', value };
    if (kind === 'note') {
      return { ...note(`^${value}`), position, type: 'footnoteReference' };
    }
    const { aliasFrom: _, ...parts } = I.readWikilink(value) ?? {
      aliasFrom: 0,
      target: value,
    };
    return {
      ...parts,
      ...(s[from] === '!' ? { embed: true } : {}),
      position,
      type: 'wikilink',
    };
  };
  const sink: I.InlineSink = {
    atom(atom) {
      const { close, from, kind, open, tag, to, value } = atom;
      if (kind === 'char') {
        if (!value) return;
        if (value === '\n' && s[open] === '\n') {
          put(value, open, behindLine(open));
        } else put(value, from, sourceOf(to, true), /[&\\]/.test(s[from]));
        return;
      }
      if (kind === 'autolink') {
        if (value && alt === null) {
          enter({
            children: [],
            position: rangeOf(atom),
            title: null,
            type: 'link',
            url: value,
          });
        }
        put(s.slice(open, close), open, sourceOf(close, true));
        if (value && alt === null) leave();
        return;
      }
      if (kind === 'break' && alt === null) {
        push({
          position: range(sourceOf(from), behindLine(open)),
          type: 'break',
        });
      } else if (alt === null) push(atomNode(atom));
      else if (kind === 'wikilink') alt += s.slice(from, to);
      else if (!tag && kind !== 'note') alt += value;
    },
    close(edge) {
      const { kind, title = null, to, url = '' } = edge;
      const end = sourceOf(to, true);
      if (kind === 'image') images -= 1;
      if (alt === null) {
        if (edge.tag && isHtml(edge.tag, '')) {
          push({
            position: rangeOf(edge),
            type: 'html',
            value: s.slice(edge.from, to),
          });
          return;
        }
        parent.position.end = point(end);
        leave();
      } else if (images === 0) {
        push({
          alt,
          position: range(imageFrom, end),
          title,
          type: 'image',
          url,
        });
        alt = null;
      }
    },
    open(edge) {
      const { kind, tag, title = null, url = '' } = edge;
      if (kind === 'image') {
        if (images === 0) {
          alt = '';
          imageFrom = sourceOf(edge.from);
        }
        images += 1;
        return;
      }
      if (alt !== null) return;
      const position = rangeOf(edge);
      if (tag && isHtml(tag, '')) {
        push({ position, type: 'html', value: s.slice(edge.from, edge.to) });
      } else if (tag) enter(element(tag, 'mdxJsxTextElement', position));
      else if (kind === 'link') {
        enter({ children: [], position, title, type: 'link', url });
      } else if (kind !== 'highlight' && kind !== 'tag') {
        enter({ children: [], position, type: MARKS[kind] });
      }
    },
    text(from, to) {
      put(s.slice(from, to), from, sourceOf(to, true));
    },
  };

  const inline = <
    TNode extends IrNode & { children: IrNode[]; position: IrPosition },
  >(
    node: TNode,
    text: string,
    pieces: { cuts: number[]; starts: readonly number[] },
    isGrowing = false
  ): TNode => {
    if (!text) return node;
    s = text;
    ({ cuts, starts } = pieces);
    piece = 0;
    outer.push(parent);
    parent = node;
    scanner.scan(text, sink, isGrowing ? unfinished : undefined);
    leave();
    return node;
  };
  const lines = ({ starts: from, text }: Block) => {
    const at = [0];
    for (
      let end = text.indexOf('\n');
      end >= 0;
      end = text.indexOf('\n', end + 1)
    ) {
      at.push(end + 1);
    }
    return { cuts: at, starts: from };
  };
  const cellText = (raw: string, from: number) => {
    const code: Array<{ from: number; to: number }> = [];
    const keep = (part: I.Atom | I.Edge) => {
      if (part.tag || /^(?:expression|html)$/.test(part.kind)) code.push(part);
    };
    if (syntax.mdx && /[<{]/.test(raw) && raw.includes('\\|')) {
      scanner.scan(raw, { atom: keep, close: keep, open: keep, text() {} });
    }
    const pieces = { cuts: [0], starts: [from] };
    let next = 0;
    let gone = 0;
    const text = raw.replace(/\\\|/g, (mark, at: number) => {
      while (next < code.length && code[next].to <= at) next += 1;
      if (next < code.length && code[next].from < at) return mark;
      pieces.cuts.push(at - gone);
      pieces.starts.push(from + at + 1);
      gone += 1;
      return '|';
    });
    return { pieces, text };
  };
  const table = (block: Block): IrNode => {
    const { align, lines: rows, starts: from, to } = block;
    return {
      align: [...align],
      children: rows.map((row, idx) => {
        const at = from[idx];
        const cells = splitRow(row);
        const last = cells.at(-1);
        const isOpen =
          block === growing &&
          at + row.length === source.length &&
          !!last &&
          last.from + last.text.length === T.trimEnd(row).length;
        if (cells.length === 0) {
          cells.push({
            from: 0,
            left: 0,
            right: row.length,
            start: 0,
            text: '',
            to: row.length,
          });
        }
        return {
          children: cells.map((cell) => {
            const { pieces, text } = cellText(cell.text, at + cell.from);
            isInCell = true;
            const node = inline(
              {
                children: [],
                position: range(at + cell.start, at + cell.to),
                type: 'tableCell',
              },
              text,
              pieces,
              isOpen && cell === last
            );
            isInCell = false;
            return node;
          }),
          position: range(at, at + row.length),
          type: 'tableRow',
        };
      }),
      position: range(from[0], to),
      type: 'table',
    };
  };
  const read = (block: Block, into: IrNode[]): void => {
    const { checked, info, kids, kind, level, loose, start, tag, text } = block;
    if (kind === 'definition') return;
    if (kind === 'tags') {
      for (const { from, tag: placed } of block.tags) {
        into.push(
          marker(
            source.slice(from, placed.to),
            placed,
            range(from, placed.to),
            true
          )
        );
      }
      return;
    }
    const position = range(start, block.to);
    const children = (): IrNode[] => {
      const nodes: IrNode[] = [];
      depth += 1;
      for (const kid of kids) read(kid, nodes);
      depth -= 1;
      return nodes;
    };
    if (kind === 'code') {
      const [, lang, meta] = /^([^ \t]*)[ \t]*(.*)$/s.exec(info) ?? [];
      into.push({
        lang: lang ? T.unescape(lang) : null,
        meta: meta ? T.unescape(meta) : null,
        position,
        type: 'code',
        value: text,
      });
    } else if (kind === 'element') {
      if (tag) {
        into.push(
          kids.length === 0 && isHtml(tag, info)
            ? { position, type: 'html', value: info }
            : {
                ...element(tag, 'mdxJsxFlowElement', position),
                children: children(),
              }
        );
      }
    } else if (kind === 'expression') {
      into.push(
        text.startsWith('{')
          ? { position, type: 'mdxFlowExpression', value: inBraces(text) }
          : { position, type: 'mdxjsEsm', value: text }
      );
    } else if (kind === 'heading' || kind === 'paragraph') {
      into.push(
        inline(
          kind === 'paragraph'
            ? { children: [] as IrNode[], position, type: 'paragraph' }
            : {
                children: [] as IrNode[],
                depth: level as 1 | 2 | 3 | 4 | 5 | 6,
                position,
                type: 'heading',
              },
          text,
          lines(block),
          block === growing
        )
      );
    } else if (kind === 'html') {
      into.push({
        ...(syntax.mdx ? { data: { markdownTagRepair: 'unmatched' } } : {}),
        position,
        type: 'html',
        value: text,
      });
    } else if (kind === 'item') {
      into.push({
        checked,
        children: children(),
        position,
        spread: loose,
        type: 'listItem',
      });
    } else if (kind === 'list') {
      into.push({
        children: children(),
        ordered: level >= 0,
        position,
        spread: loose,
        start: level < 0 ? null : level,
        type: 'list',
      });
    } else if (kind === 'math') {
      into.push({
        meta: info ? T.unescape(info) : null,
        position,
        type: 'math',
        value: text,
      });
    } else if (kind === 'note') {
      into.push({
        ...note(`^${info}`),
        children: children(),
        position,
        type: 'footnoteDefinition',
      });
    } else if (kind === 'quote') {
      into.push({ children: children(), position, type: 'blockquote' });
    } else if (kind === 'rule') {
      into.push({ position, type: 'thematicBreak' });
    } else if (kind === 'table') {
      into.push(table(block));
    } else {
      throw new TypeError(`Unknown Markdown block "${kind}".`);
    }
  };

  return {
    get hasTags() {
      return hasTags;
    },
    point,
    read(block: Block): IrNode[] {
      const nodes: IrNode[] = [];
      hasTags = false;
      read(block, nodes);
      return nodes;
    },
  };
};

const markerOf = (n: IrNode | undefined): TagMarker | undefined =>
  n?.type === 'markdownTagMarker' ? (n as TagMarker) : undefined;
const isPaired = ({ empty, name }: T.Tag) =>
  !empty && !VOID_TAGS.has(name.toLowerCase());
const isSpaceText = ({ type, value = '' }: IrNode) =>
  type === 'text' && value.trim() === '';
const paragraphOf = (children: IrNode[]): IrNode => {
  const start = children[0]?.position?.start;
  const end = children.at(-1)?.position?.end;
  return {
    children,
    ...(start && end ? { position: { end, start } } : {}),
    type: 'paragraph',
  };
};
const rangeWithOffset = ({ position }: IrNode) =>
  position?.start.offset === undefined || position.end.offset === undefined
    ? undefined
    : (position as { end: Required<IrPoint>; start: Required<IrPoint> });

const isLeftOpen = (nodes: readonly IrNode[], from: number): boolean => {
  const name = markerOf(nodes[from])?.tag.name;
  let depth = 0;
  for (let i = from; i < nodes.length; i += 1) {
    const tag = markerOf(nodes[i])?.tag;
    if (!tag || tag.name !== name || tag.empty) continue;
    depth += tag.closing ? -1 : 1;
    if (depth === 0) return false;
  }
  return true;
};

const pairTags = (tree: IrNode, tags: MarkdownTagRegistry): number => {
  let unsure = Number.POSITIVE_INFINITY;
  const blockOpener = (node: IrNode | undefined) => {
    const m = markerOf(node);
    return m?.tag &&
      !m.tag.closing &&
      isPaired(m.tag) &&
      tags.get(m.tag.name) === 'block'
      ? m
      : undefined;
  };
  const findLeadingOpeners = ({ children: kids = [] }: IrNode) => {
    const behindSpace = (from: number) => {
      let at = from;
      while (at < kids.length && isSpaceText(kids[at])) at += 1;
      return at;
    };
    for (let i = 0; i < kids.length; i += 1) {
      let opener = blockOpener(kids[i]);
      if (!opener) continue;
      const isFirst = behindSpace(0) === i;
      const prev = kids[i - 1];
      const text = prev?.type === 'text' ? (prev.value ?? '') : '';
      if (!isFirst && !/\n[ \t]*$/.test(text)) continue;
      const openers: TagMarker[] = [];
      let at = i;
      while (opener && isLeftOpen(kids, at)) {
        const next = behindSpace(at + 1);
        const following = blockOpener(kids[next]);
        if (!following) break;
        openers.push(opener);
        opener = following;
        at = next;
      }
      if (openers.length === 0) continue;
      const before = isFirst ? [] : kids.slice(0, i - 1);
      if (!isFirst) {
        const value = text.replace(/\n[ \t]*$/, '');
        if (value) before.push({ ...prev, value });
      }
      return { after: kids.slice(at), before, openers };
    }
    return null;
  };
  const hasLaterCloser = (
    siblings: readonly IrNode[],
    from: number,
    name: string
  ): boolean => {
    let depth = 0;
    for (let i = from; i < siblings.length; i += 1) {
      const sibling = siblings[i];
      const tag = markerOf(sibling)?.tag;
      if (tag?.name === name && isPaired(tag)) {
        depth += tag.closing ? -1 : 1;
        if (depth < 0) return true;
      } else if (sibling.type === 'paragraph') {
        depth += (findLeadingOpeners(sibling)?.openers ?? []).filter(
          (o) => o.tag.name === name
        ).length;
      }
    }
    return false;
  };
  const splitOpeners = (
    p: IrNode,
    siblings: readonly IrNode[],
    at: number
  ): IrNode[] => {
    const found = findLeadingOpeners(p);
    if (!found) return [p];
    const unmatched = found.openers.findIndex(
      ({ tag }) => !hasLaterCloser(siblings, at + 1, tag.name)
    );
    const count = unmatched === -1 ? found.openers.length : unmatched;
    if (unmatched !== -1 && siblings === tree.children) {
      unsure = Math.min(unsure, p.position?.start.offset ?? 0);
    }
    if (count === 0) return [p];
    return [
      ...(found.before.length > 0 ? [paragraphOf(found.before)] : []),
      ...found.openers
        .slice(0, count)
        .map((o): TagMarker => ({ ...o, flow: true })),
      paragraphOf([...found.openers.slice(count), ...found.after]),
    ];
  };
  const closeUnclosed = (el: IrNode) => {
    const last = el.children?.at(-1)?.position;
    const tag = (el.data as TagData).markdownTag;
    if (tag) tag.repair = 'unclosed';
    if (last && el.position) el.position.end = { ...last.end };
  };
  const pair = (parent: IrNode): void => {
    if (!parent.children) return;
    const siblings = parent.children;
    const out: IrNode[] = [];
    const stack: IrNode[] = [];
    const add = (node: IrNode) => {
      const top = stack.at(-1);
      if (top?.children) top.children.push(node);
      else out.push(node);
    };
    const place = (node: IrNode) => {
      const found = markerOf(node);
      if (!found) {
        pair(node);
        add(node);
        return;
      }
      const { flow, position, raw, tag } = found;
      if (tag.closing) {
        const idx = stack.findLastIndex(({ name }) => name === tag.name);
        if (idx === -1) {
          add({
            data: { markdownTagRepair: 'unmatched' },
            position,
            type: 'html',
            value: raw,
          });
          return;
        }
        const [el, ...inner] = stack.splice(idx);
        for (const open of inner.reverse()) closeUnclosed(open);
        const tagData = (el.data as TagData).markdownTag;
        if (tagData) tagData.close = position;
        if (el.position) el.position.end = { ...position.end };
        return;
      }
      const el: IrNode = {
        attributes: tag.attributes,
        children: [],
        data: { markdownTag: { open: position, raw } },
        name: tag.name,
        position: { end: { ...position.end }, start: { ...position.start } },
        type: flow ? 'mdxJsxFlowElement' : 'mdxJsxTextElement',
      };
      add(el);
      if (isPaired(tag)) stack.push(el);
    };
    siblings.forEach((child, at) => {
      if (parent.type !== 'paragraph' && child.type === 'paragraph') {
        splitOpeners(child, siblings, at).forEach(place);
      } else place(child);
    });
    for (const open of stack.reverse()) closeUnclosed(open);
    parent.children = out;
  };
  pair(tree);
  return unsure;
};

const behindIndent = (text: string): number => {
  let col = 0;
  let at = 0;
  for (; col < 4 && (text[at] === ' ' || text[at] === '\t'); at += 1) {
    col += text[at] === ' ' ? 1 : 4 - (col % 4);
  }
  return at;
};

const rereadIndented = (
  tree: IrNode,
  source: string,
  point: (offset: number) => IrPoint,
  read: (text: string, isLast: boolean) => IrNode,
  isUnfinished: boolean
) => {
  const reread = (pos: {
    end: Required<IrPoint>;
    start: Required<IrPoint>;
  }): IrNode[] => {
    const isLast = isUnfinished && !T.trim(source.slice(pos.end.offset));
    const stop = isLast ? source.length : pos.end.offset;
    const prefix = pos.start.column - 1;
    const starts: number[] = [];
    const texts: string[] = [];
    let at = pos.start.offset - prefix;
    while (at < stop) {
      const from = at + prefix;
      at += T.sizeAt(/[^\r\n]*/y, source, at);
      const line = source.slice(from, at);
      const indent = behindIndent(line);
      starts.push(from + indent);
      texts.push(line.slice(indent));
      at += T.sizeAt(/\r\n?|\n/y, source, at);
    }
    if (isLast && /[\r\n]$/.test(source)) {
      starts.push(stop);
      texts.push('');
    }
    const text = texts.join('\n');
    const pointIn = sourcePoints(text);
    const move = ({ offset = 0 }: IrPoint): IrPoint => {
      const { column, line } = pointIn(offset);
      return point(starts[line - 1] + column - 1);
    };
    const movePos = (r: IrPosition): IrPosition => ({
      end: move(r.end),
      start: move(r.start),
    });
    const moveNode = (n: IrNode) => {
      const tag = (n.data as TagData | undefined)?.markdownTag;
      if (n.position) n.position = movePos(n.position);
      if (tag) {
        tag.open = movePos(tag.open);
        if (tag.close) tag.close = movePos(tag.close);
      }
      n.children?.forEach(moveNode);
    };
    const kids = read(text, isLast).children ?? [];
    kids.forEach(moveNode);
    return kids;
  };
  const visit = (node: IrNode) => {
    if (!node.children) return;
    if (node.type === 'mdxJsxFlowElement') {
      node.children = node.children.flatMap((child) => {
        const pos = child.type === 'code' ? rangeWithOffset(child) : undefined;
        return pos &&
          !/^[ \t]{0,3}(?:`{3}|~{3})/.test(source.slice(pos.start.offset))
          ? reread(pos)
          : [child];
      });
    }
    node.children.forEach(visit);
  };
  visit(tree);
};

const EDGE = { end: /(?:\r\n|\r|\n)[ \t]*$/, start: /^[ \t]*(?:\r\n|\r|\n)/ };

const placeBlocks = (
  tree: IrNode,
  tags: MarkdownTagRegistry,
  source: string,
  point: (offset: number) => IrPoint
) => {
  const isBlockEl = (n: IrNode) =>
    n.type === 'mdxJsxTextElement' && tags.get(n.name ?? '') === 'block';
  const sourceOf = ({ position, value }: IrNode) =>
    position
      ? source.slice(position.start.offset, position.end.offset)
      : (value ?? '');
  const isLayout = (n: IrNode) =>
    n.type === 'text' && sourceOf(n).trim() === '';
  const hasEdge = (n: IrNode | undefined, side: 'end' | 'start') =>
    n?.type === 'text' && EDGE[side].test(sourceOf(n));
  const trimText = (n: IrNode, side: 'end' | 'start'): IrNode | null => {
    const edge = n.type === 'text' ? EDGE[side].exec(sourceOf(n)) : null;
    const text = n.value ?? '';
    const isEnd = side === 'end';
    if (!edge || !(isEnd ? text.endsWith('\n') : text.startsWith('\n'))) {
      return n;
    }
    const value = isEnd ? text.slice(0, -1) : text.slice(1);
    if (!value) return null;
    const pos = rangeWithOffset(n);
    const trimmed: IrNode = { ...n, value };
    if (pos) {
      trimmed.position = isEnd
        ? { end: point(pos.end.offset - edge[0].length), start: pos.start }
        : { end: pos.end, start: point(pos.start.offset + edge[0].length) };
    }
    copyEscapes(n, trimmed, isEnd ? 0 : -1);
    return trimmed;
  };
  const splitParagraph = (p: IrNode): IrNode[] => {
    const kids = p.children ?? [];
    if (!kids.some(isBlockEl)) return [p];
    const isAlone = (at: number) =>
      (hasEdge(kids[at - 1], 'end') || kids.slice(0, at).every(isLayout)) &&
      (hasEdge(kids[at + 1], 'start') || kids.slice(at + 1).every(isLayout));
    const result: IrNode[] = [];
    let line: IrNode[] = [];
    let behindBlock = false;
    const flush = () => {
      const tail = line.pop();
      const last = tail && trimText(tail, 'end');
      if (last) line.push(last);
      if (!line.every(isLayout)) result.push(paragraphOf(line));
      line = [];
    };
    kids.forEach((child, at) => {
      if (isBlockEl(child) && isAlone(at)) {
        const ch = child.children ?? [];
        flush();
        result.push({
          ...child,
          children:
            ch.length > 0
              ? [{ children: ch, position: child.position, type: 'paragraph' }]
              : [],
          type: 'mdxJsxFlowElement',
        });
        behindBlock = true;
        return;
      }
      const kept = behindBlock ? trimText(child, 'start') : child;
      behindBlock = false;
      if (kept) line.push(kept);
    });
    flush();
    return result;
  };
  const demote = (node: IrNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child): IrNode[] => {
      const isBlock = isBlockEl(child);
      if (node.type === 'tableCell' && isBlock && !child.children?.length) {
        return [child];
      }
      demote(child);
      const tag = (child.data as TagData | undefined)?.markdownTag;
      if (!isBlock || !tag) return [child];
      return [
        {
          data: { markdownTagRepair: 'misplaced' },
          position: tag.open,
          type: 'html',
          value: tag.raw,
        },
        ...(child.children ?? []),
        ...(tag.close
          ? [
              {
                data: {
                  markdownTagClose: true,
                  markdownTagRepair: 'misplaced',
                },
                position: tag.close,
                type: 'html',
                value: `</${child.name ?? ''}>`,
              },
            ]
          : []),
      ];
    });
  };
  const visit = (node: IrNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((c) =>
      c.type === 'paragraph' ? splitParagraph(c) : [c]
    );
    for (const child of node.children) {
      if (/^(?:heading|paragraph|tableCell)$/.test(child.type)) demote(child);
      else visit(child);
    }
  };
  visit(tree);
};

export const readMarkdown = (
  source: string,
  syntax: T.Syntax = T.commonmark,
  options: BlockOptions & ReadOptions = {}
) => {
  const from = options.from ?? Number(source.startsWith(BYTE_ORDER_MARK));
  const { growing, kids, refs, unsure } = parseBlocks(source, syntax, {
    ...options,
    from,
  });
  const reader = createReader(source, syntax, refs, { ...options, growing });
  const children: IrNode[] = [];
  let hasTags = false;
  for (const block of kids) {
    children.push(...reader.read(block));
    hasTags ||= reader.hasTags;
  }
  const tree: IrRoot = {
    children,
    position: { end: reader.point(source.length), start: reader.point(from) },
    type: 'root',
  };
  return { growing, hasTags, refs, tree, unsure };
};

export const readTaggedMarkdown = (
  source: string,
  syntax: T.Syntax,
  options: BlockOptions & ReadOptions = {}
): ReturnType<typeof readMarkdown> => {
  const { maxDepth, unfinished } = options;
  const { tags } = syntax;
  const readPart = (text: string, how: BlockOptions & ReadOptions) => {
    const read = readMarkdown(text, syntax, how);
    if (!read.hasTags || !tags) return read;
    const { refs, tree } = read;
    const point = sourcePoints(text);
    const tagUnsure = pairTags(tree, tags);
    rereadIndented(
      tree,
      text,
      point,
      (inner, isLast) =>
        readPart(inner, {
          maxDepth,
          refs: { ...T.references(refs), seen: refs.seen },
          unfinished: isLast ? unfinished : undefined,
        }).tree,
      !!how.unfinished
    );
    placeBlocks(tree, tags, text, point);
    return { ...read, unsure: Math.min(read.unsure, tagUnsure) };
  };
  const read = readPart(source, options);
  if (read.hasTags) {
    const end = T.trimEnd(source).length;
    const markAtEnd = ({ children, data, position }: IrNode) => {
      const tag = (data as TagData | undefined)?.markdownTag;
      if (tag?.repair && (position?.end.offset ?? 0) >= end) tag.atEnd = true;
      children?.forEach(markAtEnd);
    };
    markAtEnd(read.tree);
  }
  return read;
};
