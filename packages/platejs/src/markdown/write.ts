import { isBareAutolinkLiteral } from '../interchange';
import {
  createEscaper,
  isInScope,
  keepTagsInLine,
  type SafeConfig,
  unsafeIn,
} from './escape';
import { NestingError } from './grammar/blocks';
import { inlineScanner } from './grammar/inline';
import * as T from './grammar/text';
import { readTaggedMarkdown } from './read';
import type { IrNode, IrRoot, MarkdownFormatOptions } from './types';
import {
  associationId,
  attributesOf,
  countOpeners,
  createSigner,
  encodeTokenEdge,
  findMisread,
  firstChar,
  freeRun,
  htmlKind,
  indentLines,
  lastChar,
  layTable,
  longestRun,
  refuseUrls,
  someLeaf,
  spanOf,
  stylesFor,
  tailOf,
  type Token,
} from './write-verify';

export type TagLayout = Readonly<{ gap: string; indent: string }>;
export type WriterStyleOptions = MarkdownFormatOptions &
  Readonly<{ tags?: Readonly<Record<string, TagLayout>> }>;
export type WriterOptions = Readonly<{
  bareLinks?: boolean;
  options?: WriterStyleOptions | null;
  syntax: T.Syntax;
}>;
type WriteReport = Readonly<{
  misread?: (node: IrNode) => void;
  unwritable?: (node: IrNode) => void;
}>;
export type WriteMarkdown = (tree: IrRoot, report?: WriteReport) => string;

const SYMBOL = /(?![\0-\u007F])\p{S}$/u;
const PHRASING =
  /^(?:break|delete|emphasis|footnoteReference|image|imageReference|inlineCode|inlineMath|link|linkReference|mdxJsxTextElement|mdxTextExpression|strong|text|wikilink)$/;
const LINE_TYPES = /^(?:heading|paragraph|tableCell)$/;
const REFERENCE_TYPES =
  /^(?:definition|imageReference|linkReference|toml|yaml)$/;

const CHOICES = {
  bullet: ['*', '+', '-'],
  bulletOrdered: ['.', ')'],
  emphasis: ['*', '_'],
  fence: ['`', '~'],
  listItemIndent: ['one', 'mixed', 'tab'],
  quote: ['"', "'"],
  rule: ['*', '-', '_'],
  strong: ['*', '_'],
} as const;
type Choice = keyof typeof CHOICES;

type Item = Marked | string;
type Marked = { items: Item[]; sequences: readonly string[] };

const BASE_TYPES =
  'blockquote break code definition emphasis heading html image imageReference inlineCode link linkReference list listItem mdxJsxFlowElement mdxJsxTextElement paragraph root strong text thematicBreak'.split(
    ' '
  );

export const createMarkdownWriter = ({
  bareLinks: canBeBare = false,
  options: rawOptions,
  syntax,
}: WriterOptions): WriteMarkdown => {
  const options: WriterStyleOptions = rawOptions ?? {};
  const { mdx, singleDollar } = syntax;
  const styles = stylesFor(syntax);
  const wide = syntax.cjk ? T.CJK : 0;
  const unsafe = unsafeIn(syntax);
  const escape = createEscaper(syntax, unsafe);
  const enclosed = new WeakSet<IrNode>();
  const isBare = (node: IrNode): boolean => {
    const url = node.url ?? '';
    return (
      canBeBare &&
      !enclosed.has(node) &&
      node.children?.[0]?.type === 'text' &&
      node.children[0].value === url &&
      isBareAutolinkLiteral(url) &&
      // oxlint-disable-next-line no-control-regex -- an address cannot hold control chars
      !/[\u0000-\u001F\u007F]/.test(url)
    );
  };
  const chosen = (name: Choice): string =>
    (options[name] as string | undefined) || CHOICES[name][0];
  const inLines = (text: string) => (mdx ? keepTagsInLine(text) : text);

  const SUPPORTED = new Set([
    ...BASE_TYPES,
    ...(syntax.strike ? ['delete'] : []),
    ...(syntax.tables ? ['table', 'tableCell', 'tableRow'] : []),
    ...(syntax.footnotes ? ['footnoteDefinition', 'footnoteReference'] : []),
    ...(syntax.math ? ['inlineMath', 'math'] : []),
    ...(syntax.wikilinks ? ['wikilink'] : []),
    ...(mdx ? ['mdxFlowExpression', 'mdxjsEsm', 'mdxTextExpression'] : []),
  ]);

  let notes: T.References | null = null;
  let current: IrRoot = { children: [], type: 'root' };
  const collectNotes = (nodes: readonly IrNode[], into: T.References) => {
    for (const node of nodes) {
      if (node.type === 'footnoteDefinition') {
        into.links.set(T.normalizeLabel(`^${associationId(node)}`), T.NOTE);
      }
      if (node.children) collectNotes(node.children, into);
    }
    return into;
  };
  const notesInTree = (): T.References =>
    (notes ??= collectNotes(current.children, T.references()));
  const sign = createSigner(
    (n) => REFERENCE_TYPES.test(n.type) || !SUPPORTED.has(n.type),
    (l) => notesInTree().links.has(`^${l}`)
  );
  let scanner: ReturnType<typeof inlineScanner> | null = null;

  const isUnderlined = (node: IrNode): boolean =>
    (!node.depth || node.depth < 3) &&
    someLeaf(
      node,
      (l) => l.type !== 'break' && (!('value' in l) || !!l.value)
    ) &&
    (!!options.setext ||
      someLeaf(
        node,
        (l) =>
          l.type === 'break' || ('value' in l && /[\n\r]/.test(l.value ?? ''))
      ));

  const isAutolink = (node: IrNode): boolean => {
    const [only, more] = node.children ?? [];
    const url = node.url ?? '';
    return (
      !options.resourceLink &&
      !node.title &&
      !more &&
      only?.type === 'text' &&
      (only.value === url || `mailto:${only.value}` === url) &&
      /^[a-z][+\-.a-z]+:[^\0- <>\u007F]*$/i.test(url)
    );
  };

  const writeWith = (
    tree: IrRoot,
    careful: ReadonlySet<IrNode>,
    report: WriteReport
  ): string => {
    let isCareful = false;
    let style = styles[0];
    let isTrying = false;
    let isInLine = false;
    let bulletCurrent: string | undefined;
    let bulletLastUsed: string | undefined;
    const stack: string[] = [];
    const indexStack: number[] = [];

    const inCtx = <TVal>(names: readonly string[] | string, fn: () => TVal) => {
      const list = typeof names === 'string' ? [names] : names;
      stack.push(...list);
      const val = fn();
      stack.length -= list.length;
      return val;
    };
    const safe = (v: string | null | undefined, cfg: SafeConfig) =>
      escape(v, cfg, stack, style.escape);
    const part = (
      c: string,
      text: string | null | undefined,
      cfg: SafeConfig
    ): string => inCtx(c, () => safe(text, cfg));
    const plainly = <TVal>(fn: () => TVal): TVal => {
      const saved = [...stack];
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i] === 'phrasing') stack.splice(i, 1);
      }
      const val = fn();
      stack.length = 0;
      stack.push(...saved);
      return val;
    };
    const inCell = (v: string) =>
      stack.includes('tableCell') ? v.replaceAll('|', String.raw`\|`) : v;
    const isExplicit = (node: IrNode): boolean =>
      !isAutolink(node) ||
      (!!mdx && !isBare(node)) ||
      ((node.url ?? '').includes('|') && stack.includes('tableCell'));

    const target = (
      before: string,
      url: string,
      title: string | null | undefined,
      close: string
    ) => {
      const hasTitle = typeof title === 'string';
      const quote = chosen('quote');
      let value = '';
      const add = (c: string, text: string, after: string) => {
        value += part(c, text, { after, before: before + value });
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

    const fenced = (
      text: string,
      info: Array<readonly [string, string | null | undefined]>,
      least: number,
      mark: string,
      name: string
    ) => {
      const run = mark.repeat(Math.max(longestRun(text, mark) + 1, least));
      const head = inCtx(name, () => {
        let value = run;
        info.forEach(([c, words], idx) => {
          if (!words) return;
          value += part(c, words, {
            after: idx < info.length - 1 ? ' ' : '\n',
            before: value,
            encode: [mark],
          });
          if (info[idx + 1]?.[1]) value += ' ';
        });
        return value;
      });
      return `${head}\n${text}${text && '\n'}${run}`;
    };

    const reference = (node: IrNode, before: string, text: string) => {
      const label = plainly(() =>
        part('reference', associationId(node), {
          after: ']',
          before: `${before}${text}][`,
        })
      );
      if (node.referenceType === 'full' || !text || text !== label) {
        return `${before}${text}][${label}]`;
      }
      return `${before}${text}]${node.referenceType === 'shortcut' ? '' : '[]'}`;
    };

    const PEEK: Record<string, (n: IrNode) => string> = {
      delete: () => '~',
      emphasis: () => chosen('emphasis'),
      footnoteReference: () => '[',
      html: (n) => n.value || '',
      image: () => '!',
      imageReference: () => '!',
      inlineCode: () => '`',
      inlineMath: () => '$',
      link: (n) =>
        isExplicit(n) ? '[' : isBare(n) ? ((n.url ?? '')[0] ?? '') : '<',
      linkReference: () => '[',
      mdxJsxTextElement: () => '<',
      mdxTextExpression: () => '{',
      strong: () => chosen('strong'),
      text: (n) => safe(n.value, { after: '', before: '' }),
      wikilink: (n) => (n.embed ? '!' : '['),
    };

    const attentionOf = (node: IrNode) => {
      if (node.type === 'emphasis' || node.type === 'strong') {
        const m = chosen(node.type);
        return {
          construct: node.type,
          markers: m === '*' ? ['*', '_'] : ['_', '*'],
          sizes: [node.type === 'strong' ? 2 : 1],
        };
      }
      return node.type === 'delete' && syntax.strike
        ? { construct: 'strikethrough', markers: ['~'], sizes: [2, 1] }
        : null;
    };

    const itemsOf = (
      parent: IrNode,
      beforeStart: string,
      afterEnd: string
    ): Item[] => {
      const children = parent.children ?? [];
      const items: Item[] = [];
      let before = beforeStart;
      indexStack.push(-1);
      for (const [index, child] of children.entries()) {
        const next = children[index + 1];
        const last = items.at(-1);
        const after = next
          ? firstChar(PEEK[next.type]?.(next) ?? '')
          : afterEnd;
        indexStack[indexStack.length - 1] = index;
        const kind = child.type === 'html' ? htmlKind(child.value ?? '') : null;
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
          before = lastChar(ending);
        }
        const attn = attentionOf(child);
        if (attn) {
          const sequences = attn.markers.flatMap((m) =>
            attn.sizes.map((sz) => m.repeat(sz))
          );
          const [mark = ''] = sequences;
          const inner = inCtx(attn.construct, () => itemsOf(child, mark, mark));
          if (inner.length === 0) continue;
          items.push({ items: inner, sequences });
          before = lastChar(mark);
          continue;
        }
        const value = handle(child, parent, before, after);
        if (!value) continue;
        items.push(value);
        before = lastChar(value);
      }
      indexStack.pop();
      return items;
    };

    const chooseMarks = (
      items: readonly Item[],
      chosenMap: Map<Item, string>,
      before: string,
      after: string
    ) => {
      const isInside = style.marking === 'inside';
      const isLetter = (item: Item | undefined, isBefore: boolean): boolean =>
        typeof item === 'string' &&
        !(T.kindAt(item, isBefore ? item.length - 1 : 0) & (T.PUNCT | T.SPACE));
      const isInWord = (idx: number) =>
        !style.isFenced &&
        (isLetter(items[idx - 1], true) || isLetter(items[idx + 1], false));
      let previous = before;
      for (const [idx, item] of items.entries()) {
        if (typeof item === 'string') {
          previous = isInside ? before : '';
          continue;
        }
        const beside =
          typeof items[idx + 1] === 'object' && isInWord(idx + 1) ? '*' : '';
        const next = isInside || idx === items.length - 1 ? after : beside;
        const seq =
          item.sequences.find(
            (m) =>
              !(m.startsWith('_') && isInWord(idx)) &&
              ((m.codePointAt(0) !== previous.codePointAt(0) &&
                m.codePointAt(0) !== next.codePointAt(0)) ||
                (!isInside &&
                  items.length === 1 &&
                  /[*_]/.test(m) &&
                  m.length > before.length))
          ) ?? item.sequences[0];
        chosenMap.set(item, seq);
        chooseMarks(item.items, chosenMap, seq, seq);
        previous = seq;
      }
    };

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
      if (inner & T.SPACE) return { inside: true, outside: !(outer & T.PUNCT) };
      if (inner & T.PUNCT) {
        return { inside: false, outside: !T.flanks(inner, outer, wide) };
      }
      const inWord = mark === '_' && !(outer & (T.PUNCT | T.SPACE));
      return { inside: inWord, outside: inWord };
    };

    const renderItems = (
      items: readonly Item[],
      chosenMap: ReadonlyMap<Item, string>,
      before: string,
      after: string
    ): Token[] => {
      const markOf = (item: Marked) => chosenMap.get(item) ?? item.sequences[0];
      const tokens: Token[] = [];
      let toEncode = '';
      let previous = lastChar(before);
      for (const [idx, item] of items.entries()) {
        if (typeof item === 'string') {
          const token = { isMark: false, value: item };
          if (toEncode && toEncode === firstChar(item)) {
            encodeTokenEdge([token], true);
          }
          toEncode = '';
          tokens.push(token);
          previous = lastChar(token.value);
          continue;
        }
        const mark = markOf(item);
        const next = items[idx + 1];
        const inside = renderItems(item.items, chosenMap, mark, mark);
        let end = inside.length;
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
            : firstChar(
                next === undefined
                  ? after
                  : typeof next === 'string'
                    ? next
                    : markOf(next)
              );
        const opening = flanks(previous, firstChar(inside[0].value), mark[0]);
        if (opening.inside) encodeTokenEdge(inside, true);
        const closing = flanks(
          following,
          lastChar(inside.at(-1)?.value ?? ''),
          mark[0]
        );
        if (closing.inside) encodeTokenEdge(inside, false);
        if (opening.outside && !/[\n\r]/.test(previous)) {
          encodeTokenEdge(tokens, false);
        }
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

    const phrase = (parent: IrNode, before: string, after: string): string => {
      const items = itemsOf(parent, before, after);
      const chosenMap = new Map<Item, string>();
      if (style.marking !== 'first') {
        chooseMarks(items, chosenMap, before, after);
      }
      return renderItems(items, chosenMap, before, after)
        .map((t) => t.value)
        .join('');
    };

    const bareIn = (parent: IrNode): IrNode[] =>
      (parent.children ?? []).flatMap((n) =>
        n.type === 'link' ? (isBare(n) ? [n] : []) : n.children ? bareIn(n) : []
      );

    const badLinks = (text: string, links: readonly IrNode[]): IrNode[] => {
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
      return links.filter(({ url = '' }) => {
        const idx = found.indexOf(url, at);
        if (idx !== -1) at = idx + 1;
        return idx === -1;
      });
    };

    const containerPhrasing = (
      parent: IrNode,
      before: string,
      after: string
    ): string => {
      if (isInLine) return phrase(parent, before, after);
      let links = canBeBare ? bareIn(parent) : [];
      let out = '';
      isInLine = true;
      for (let left = 2; ; left -= 1) {
        out = phrase(parent, before, after);
        const wrong = links.length > 0 ? badLinks(out, links) : [];
        if (wrong.length === 0) break;
        for (const l of left > 0 ? wrong : links) enclosed.add(l);
        links = links.filter((l) => !enclosed.has(l));
      }
      isInLine = false;
      return out;
    };

    const joinBetween = (
      left: IrNode,
      right: IrNode,
      parent: IrNode
    ): string => {
      if (
        typeof parent.spread !== 'boolean' ||
        parent.spread ||
        (left.type === 'html' && htmlKind(left.value ?? '') !== 'closed') ||
        (left.type === 'blockquote' && right.type === 'blockquote') ||
        ((left.type === 'definition' || left.type === 'paragraph') &&
          right.type === 'list' &&
          ((right.ordered &&
            typeof right.start === 'number' &&
            right.start !== 1) ||
            !right.children?.[0]?.children?.length)) ||
        (left.type === 'paragraph' &&
          right.type === 'thematicBreak' &&
          chosen('rule') === '-' &&
          !options.ruleSpaces)
      ) {
        return '\n\n';
      }
      const tail = tailOf(left);
      if (
        !(tail.type === 'listItem' && typeof tail.checked === 'boolean') &&
        !/^(?:definition|paragraph|table)$/.test(tail.type)
      ) {
        return '\n';
      }
      if (right.type === 'html') {
        const kind = htmlKind(right.value ?? '');
        if (kind === null || kind === 'any') return '\n\n';
      }
      const joins =
        right.type === 'definition' ||
        right.type === 'paragraph' ||
        (right.type === 'heading' && isUnderlined(right))
          ? left.type !== 'definition'
          : right.type === 'table' && left.type !== 'paragraph';
      return joins ? '\n\n' : '\n';
    };

    const containerFlow = (parent: IrNode): string => {
      const children = parent.children ?? [];
      const isTop = indexStack.length === 0;
      let out = '';
      indexStack.push(-1);
      for (const [index, child] of children.entries()) {
        indexStack[indexStack.length - 1] = index;
        if (isTop) isCareful = careful.has(child);
        out += handle(child, parent, '\n', '\n');
        if (child.type !== 'list') bulletLastUsed = undefined;
        if (index < children.length - 1) {
          out += joinBetween(child, children[index + 1], parent);
        }
      }
      indexStack.pop();
      return out;
    };

    const openersIn = (nodes: readonly IrNode[] = []): number =>
      nodes.reduce(
        (c, n) =>
          c +
          (n.type === 'html'
            ? countOpeners(n.value ?? '')
            : n.type === 'mdxJsxTextElement'
              ? (n.children?.length ? 2 : 1) +
                countOpeners(attributesOf(n, mdx))
              : 0) +
          openersIn(n.children),
        0
      );

    const TAG_LAYOUT: TagLayout = mdx
      ? { gap: '\n', indent: '  ' }
      : { gap: '', indent: '' };

    const wrapAttn = (n: IrNode, _: IrNode | undefined, b: string, a: string) =>
      inCtx('phrasing', () =>
        containerPhrasing({ children: [n], type: 'paragraph' }, b, a)
      );
    const expr = (n: IrNode) => `{${n.value ?? ''}}`;

    const WRITERS: Record<
      string,
      (n: IrNode, p: IrNode | undefined, b: string, a: string) => string
    > = {
      blockquote: (n) =>
        inCtx('blockquote', () =>
          indentLines(
            containerFlow(n),
            (l, _, blank) => `>${blank ? '' : ' '}${l}`
          )
        ),
      break: (_, __, b) =>
        !unsafe.some(
          (p) =>
            p.character === '\n' && !p.before && !p.after && isInScope(stack, p)
        )
          ? '\\\n'
          : mdx
            ? '<br />'
            : /[\t ]/.test(b)
              ? ''
              : ' ',
      code: (n) => {
        const mark = chosen('fence');
        const kind = mark === '`' ? 'GraveAccent' : 'Tilde';
        return fenced(
          n.value || '',
          [
            [`codeFencedLang${kind}`, n.lang],
            [`codeFencedMeta${kind}`, n.lang ? n.meta : null],
          ],
          3,
          mark,
          'codeFenced'
        );
      },
      definition: (n) =>
        inCtx('definition', () => {
          const open = `[${part('label', associationId(n), { after: ']', before: '[' })}]: `;
          return open + target(open, n.url ?? '', n.title || null, '');
        }),
      delete: wrapAttn,
      emphasis: wrapAttn,
      footnoteDefinition: (n) =>
        inCtx('footnoteDefinition', () => {
          const open = `[^${part('label', associationId(n), { after: ']', before: '[^' })}]:`;
          return refuseUrls(
            n.children?.length
              ? `${open} ${indentLines(containerFlow(n), (l, idx, blank) => (idx && !blank ? `    ${l}` : l))}`
              : open
          );
        }),
      footnoteReference: (n) =>
        inCtx(
          'footnoteReference',
          () =>
            `[^${part('reference', associationId(n), { after: ']', before: '[^' })}]`
        ),
      heading: (n) => {
        const rank = Math.max(Math.min(6, n.depth || 1), 1);
        const isUnder = isUnderlined(n) && (!mdx || !!options.setext);
        const mark = '#'.repeat(rank);
        const text = inCtx(
          [isUnder ? 'headingSetext' : 'headingAtx', 'phrasing'],
          () => inLines(containerPhrasing(n, isUnder ? '\n' : '# ', '\n'))
        );
        if (isUnder) {
          const last = text.slice(
            Math.max(text.lastIndexOf('\r'), text.lastIndexOf('\n')) + 1
          );
          return `${text}\n${(rank === 1 ? '=' : '-').repeat(last.length)}`;
        }
        const own = text.replace(
          /^[\t ]/,
          (sp) => `&#x${sp === ' ' ? 20 : 9};`
        );
        return [mark, own, options.closeAtx ? mark : '']
          .filter(Boolean)
          .join(' ');
      },
      html: (n, p) => {
        const above = p?.children?.[(indexStack.at(-1) ?? 0) - 1]?.type;
        const src = mdx
          ? (n.value || '').replace(
              /<!--([\s\S]*?)-->/g,
              (_: string, t: string) => `{/*${t.replaceAll('*/', '* /')}*/}`
            )
          : n.value || '';
        return above === 'list' || above === 'footnoteDefinition'
          ? src.slice(T.skipBlank(src, 0))
          : src;
      },
      image: (n) =>
        inCtx('image', () => {
          const open = `![${part('label', n.alt, { after: ']', before: '![' })}](`;
          return open + target(open, n.url ?? '', n.title || null, ')');
        }),
      imageReference: (n) =>
        inCtx('imageReference', () =>
          reference(n, '![', part('label', n.alt, { after: ']', before: '![' }))
        ),
      inlineCode: (n) =>
        n.value ? inCell(spanOf(n.value, '`', freeRun(n.value, '`', 1))) : '',
      inlineMath: (n, _, __, a) => {
        const t = n.value || '';
        return inCell(
          spanOf(
            t,
            '$',
            freeRun(t, '$', singleDollar && !/^\d/.test(a) ? 1 : 2)
          )
        );
      },
      link: (n, _, b) => {
        const url = n.url ?? '';
        if (!isExplicit(n)) {
          return isBare(n)
            ? url
            : plainly(() =>
                inCtx('autolink', () => `<${containerPhrasing(n, '<', '>')}>`)
              );
        }
        return inCtx('link', () => {
          const text = inCtx('label', () => containerPhrasing(n, '[', ']('));
          let title = n.title || undefined;
          if (
            !title &&
            /[\n\r]$/.test(b) &&
            /^(?:\\[^]|[^\\[\]])*\]:/.test(text)
          ) {
            title = '';
          }
          const open = `[${text}](`;
          return open + target(open, url, title, ')');
        });
      },
      linkReference: (n) =>
        inCtx('linkReference', () =>
          reference(
            n,
            '[',
            inCtx('label', () => containerPhrasing(n, '[', ']'))
          )
        ),
      list: (n, p) =>
        inCtx('list', () => {
          const prevCurrent = bulletCurrent;
          const [first] = n.children ?? [];
          const name = n.ordered ? 'bulletOrdered' : 'bullet';
          const bullet = chosen(name);
          const isAlone =
            !first?.children?.[0] &&
            [1, 2, 3].every((up) => indexStack.at(-up) === 0) &&
            ['list', 'listItem', 'list', 'listItem'].every(
              (it, up) => stack.at(-1 - up) === it
            );
          const rule = n.children?.some(
            (it) => it.children?.[0]?.type === 'thematicBreak'
          )
            ? chosen('rule')
            : undefined;
          const marks = n.ordered
            ? [bullet, ...CHOICES[name]]
            : [bullet, bullet === '*' ? '-' : '*', ...CHOICES[name]];
          bulletCurrent =
            marks.find(
              (m) =>
                !(p && m === bulletLastUsed) &&
                m !== rule &&
                !(isAlone && m !== '+' && m === bulletCurrent)
            ) ?? bullet;
          const v = containerFlow(n);
          bulletLastUsed = bulletCurrent;
          bulletCurrent = prevCurrent;
          return v;
        }),
      listItem: (n, p) => {
        const indent = chosen('listItemIndent');
        let bullet = bulletCurrent || chosen('bullet');
        if (p?.type === 'list' && p.ordered) {
          const at = indexStack.at(-1) ?? 0;
          const idx =
            p.children?.[at] === n ? at : (p.children?.indexOf(n) ?? 0);
          const from =
            typeof p.start === 'number' && p.start > -1 ? p.start : 1;
          bullet = `${from + (options.incrementListMarker === false ? 0 : idx)}${bullet}`;
        }
        const isWide =
          indent === 'tab' || (indent === 'mixed' && !!(p?.spread || n.spread));
        const width = bullet.length + 1;
        const size = isWide ? Math.ceil(width / 4) * 4 : width;
        const boxMark =
          !!syntax.tasks &&
          typeof n.checked === 'boolean' &&
          (n.children?.[0]?.type ?? 'paragraph') === 'paragraph'
            ? `[${n.checked ? 'x' : ' '}]`
            : '';
        return inCtx('listItem', () =>
          indentLines(containerFlow(n), (line, idx, blank) => {
            if (idx) return (blank ? '' : ' '.repeat(size)) + line;
            const head = [boxMark, line].filter(Boolean).join(' ');
            return head ? bullet.padEnd(size) + head : bullet;
          })
        );
      },
      math: (n) =>
        fenced(n.value || '', [['mathFlowMeta', n.meta]], 2, '$', 'mathFlow'),
      mdxFlowExpression: expr,
      mdxjsEsm: (n) => n.value ?? '',
      mdxJsxFlowElement: (n) => {
        const name = n.name ?? '';
        const open = `<${name}${attributesOf(n, mdx)}`;
        const [only, more] = n.children ?? [];
        if (!only) return `${open} />`;
        const tags = options.tags ?? {};
        const layout = Object.hasOwn(tags, name) ? tags[name] : TAG_LAYOUT;
        const { gap, indent } = layout.gap ? layout : TAG_LAYOUT;
        return inCtx('mdxJsxFlowElement', () => {
          if (!more && only.type === 'paragraph' && !layout.gap && !mdx) {
            const line = handle(only, n, '>', '<');
            if (
              !/^[ \t]|[ \t]$/.test(line) &&
              !line.includes('\n') &&
              countOpeners(line) === openersIn(only.children)
            ) {
              return inLines(`${open}>${line}</${name}>`);
            }
          }
          return `${open}>${gap || '\n\n'}${indentLines(containerFlow(n), (l, _, blank) => (blank ? '' : indent) + l)}${gap || '\n\n'}</${name}>`;
        });
      },
      mdxJsxTextElement: (n) => {
        const name = n.name ?? '';
        const open = `<${name}${attributesOf(n, mdx)}`;
        return n.children?.length
          ? inCtx(
              'mdxJsxTextElement',
              () => `${open}>${containerPhrasing(n, '>', '<')}</${name}>`
            )
          : `${open} />`;
      },
      mdxTextExpression: expr,
      paragraph: (n, _, b, a) =>
        inCtx(['paragraph', 'phrasing'], () =>
          inLines(containerPhrasing(n, b, a))
        ),
      root: (n, _, b, a) =>
        n.children?.some(({ type }) => PHRASING.test(type))
          ? inCtx('phrasing', () => containerPhrasing(n, b, a))
          : containerFlow(n),
      strong: wrapAttn,
      table: (n) => {
        const rows = inCtx('table', () =>
          (n.children ?? []).map((r) =>
            inCtx('tableRow', () =>
              (r.children ?? []).map((x) => handle(x, r, '|', '|'))
            )
          )
        );
        const [head = []] = rows;
        if (head[0] && head.every((t) => /^[\t ]*:?-+:?[\t ]*$/.test(t))) {
          head[0] = head[0].replace(/[:-]/, (m) => `\\${m}`);
        }
        return layTable(rows, n.align ?? [], options.tablePipeAlign !== false);
      },
      tableCell: (n) =>
        inCtx(['tableCell', 'phrasing'], () => containerPhrasing(n, '|', '|')),
      tableRow: (n) => {
        const c = inCtx('tableRow', () =>
          (n.children ?? []).map((x) => handle(x, n, '|', '|'))
        );
        return layTable([c], [], true).split('\n')[0];
      },
      text: (n, _, b, a) => safe(n.value, { after: a, before: b }),
      thematicBreak: () =>
        Array.from({ length: options.ruleRepetition || 3 }, () =>
          chosen('rule')
        ).join(options.ruleSpaces ? ' ' : ''),
      wikilink: (n) => {
        const pipe = stack.includes('tableCell') ? String.raw`\|` : '|';
        const at =
          n.blockId !== undefined
            ? `#^${n.blockId}`
            : n.heading !== undefined
              ? `#${n.heading}`
              : '';
        return `${n.embed ? '!' : ''}[[${n.target ?? ''}${at}${n.alias === undefined ? '' : pipe + n.alias}]]`;
      },
    };

    const readsBack = (node: IrNode, text: string): boolean => {
      const isCell = node.type === 'tableCell';
      const want = sign(
        isCell
          ? {
              children: [{ children: [node], type: 'tableRow' }],
              type: 'table',
            }
          : node
      );
      const { tree: read } = readTaggedMarkdown(
        isCell ? `| ${text} |\n| - |\n` : `${text}\n`,
        syntax,
        { refs: { links: new Map(notesInTree().links), notes: new Map() } }
      );
      return want === null || want === read.children.map(sign).join('');
    };

    const handle = (
      node: IrNode,
      parent: IrNode | undefined,
      before: string,
      after: string
    ): string => {
      if (!SUPPORTED.has(node.type)) {
        report.unwritable?.(node);
        return '';
      }
      const fn = WRITERS[node.type];
      if (!fn) return '';
      if (isCareful && !isTrying && LINE_TYPES.test(node.type)) {
        let kept: string | undefined;
        isTrying = true;
        for (style of styles) {
          const text = fn(node, parent, before, after);
          kept ??= text;
          if (readsBack(node, text)) {
            kept = text;
            break;
          }
        }
        style = styles[0];
        isTrying = false;
        return kept ?? '';
      }
      return fn(node, parent, before, after);
    };

    return handle(tree, undefined, '\n', '\n');
  };

  const misreadIn = (tree: IrRoot, out: string): IrNode[] => {
    let read: IrNode[];
    try {
      read = readTaggedMarkdown(out, syntax).tree.children;
    } catch (error) {
      if (error instanceof NestingError) return [];
      throw error;
    }
    const got = read.map((n) => sign(n) ?? '').filter(Boolean);
    const want = tree.children.map((n) => (n.type === 'html' ? null : sign(n)));
    return findMisread(want, got).map((i) => tree.children[i]);
  };

  const prune = (parent: IrNode, report: WriteReport) => {
    if (!parent.children) return;
    parent.children = parent.children.filter((n) => {
      if (!SUPPORTED.has(n.type)) {
        report.unwritable?.(n);
        return false;
      }
      prune(n, report);
      return true;
    });
  };

  return (tree, report = {}) => {
    current = tree;
    notes = null;
    prune(tree, report);
    const plain = writeWith(tree, new Set(), report);
    const wrong = misreadIn(tree, plain);
    if (wrong.length === 0) return plain;
    const out = writeWith(tree, new Set(wrong), report);
    if (report.misread) misreadIn(tree, out).forEach(report.misread);
    return out;
  };
};
