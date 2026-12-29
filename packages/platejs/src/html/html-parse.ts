import { asArr, isObj, isString } from '../core/plugin-utils';
import type { CompiledSchema } from '../core/schema';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../core/types';
import { decodeHtmlEntities, sanitizeUrl } from './core-html';
import { Builder } from './engine/builder';
import { LightDocument, type LightNode } from './engine/node';
import { createWalker, type HtmlElementKind, type Scope } from './engine/read';
import { htmlInlineMarks, isShade } from './html-inline-style';
import {
  childOf,
  codeTextOf,
  compileHtmlRule,
  createStyleReader,
  elementView,
  HEADING,
  type HtmlCodecDescriptor,
  isInlineTag,
  isRawSpace,
  MARK_TAGS,
  matchesHtml,
  PLAIN_TAGS,
} from './html-parse.rules.internal';
import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
} from './html-scan';

/** Options controlling HTML-to-editor-node compilation. */
export interface CompileHtmlOptions {
  readonly allowImages?: boolean;
  readonly htmlCodecs?: ReadonlyMap<string, unknown>;
  readonly inlineElementTypes?: ReadonlySet<string>;
  readonly knownMarkKeys?: ReadonlySet<string>;
  readonly schema?: CompiledSchema;
  readonly voidElementTypes?: ReadonlySet<string>;
}

interface Place extends Scope {
  /** The level of the heading around, or -1 for one that the editor does not know. */
  readonly heading: number;
  readonly isShaded: boolean;
  readonly weight: number;
}
type Own = Readonly<Record<string, unknown>>;

const MAX_SPAN = 1000;
const TARGET = /^_(?:blank|parent|self|top)$/;
const IMAGE_DATA = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i;
const ICON = /^(\p{Extended_Pictographic}\uFE0F?)\s+/u;
const MEDIA = 'data-editor-html-media-';
/** The open tags that a start tag ends, and those that it stands in. */
const ENDS: ReadonlyMap<string, readonly [RegExp, RegExp]> = new Map([
  ['li', [/^li$/, /^(?:ol|ul)$/]],
  ['p', [/^p$/, /^(?!p$)/]],
  ['td', [/^t[dh]$/, /^t(?:able|r)$/]],
  ['th', [/^t[dh]$/, /^t(?:able|r)$/]],
  ['tr', [/^tr$/, /^table$/]],
]);
const LISTS: Readonly<Record<string, string>> = {
  ol: 'numbered-list',
  ul: 'bulleted-list',
};

const listOf = (given: unknown): readonly unknown[] =>
  Array.isArray(given) ? given : [given];
const paragraph = (): ElementNode => ({ children: [], type: 'paragraph' });
const filled = (nodes: Descendant[]): Descendant[] =>
  nodes.length ? nodes : [{ text: '' }];
/** Keeps a space that does not collapse apart from the others. */
const decodeText = (raw: string): string =>
  decodeHtmlEntities(raw.replace(/&nbsp;?/g, '\u00A0'));
const typeOf = (node?: Descendant): string =>
  node && isElementNode(node) ? node.type : '';
const isMedia = (node: Descendant): node is ElementNode =>
  /^(?:img|mediaEmbed)$/.test(typeOf(node));

/**
 * Makes a page without a DOM, and returns its body. Tags that nothing ends end with the
 * element around.
 */
export const readHtmlTree = (
  html: string,
  { decode = decodeText, maxDepth = 256, readsMathml = false } = {}
): Element => {
  const page = new LightDocument();
  const open: LightNode[] = [page.createElement('body')];
  page.append(page.createElement('html'));
  page.documentElement?.append(open[0]);
  const end = (
    isEnded: (tag: string) => boolean,
    isWall?: (tag: string) => boolean
  ) => {
    for (let n = open.length - 1; n > 0; n -= 1) {
      const tag = open[n].localName ?? '';
      if (isEnded(tag)) {
        open.length = n;
        return;
      }
      if (isWall?.(tag)) return;
    }
  };
  const add = (tag: string, rawAttrs: string, isEmpty: boolean) => {
    const element = page.createElement(tag);
    for (const [name, value] of Object.entries(parseHtmlAttrs(rawAttrs))) {
      element.setAttribute(name, value);
    }
    open.at(-1)?.append(element);
    if (!isEmpty && open.length < maxDepth) open.push(element);
  };
  const isInMathml = () => open.some(({ localName }) => localName === 'math');
  scanHtmlTokens(html, {
    onSkipRawTag: (tag, rawAttrs, isClose) => {
      if (tag === 'iframe' && !isClose) add(tag, rawAttrs, true);
    },
    onTag: (tag, rawAttrs, isClose, isVoid, isClosed) => {
      if (isClose) {
        end((own) => own === tag);
        return;
      }
      const ends = ENDS.get(tag);
      if (ends) {
        const [ended, wall] = ends;
        end(
          (own) => ended.test(own),
          (own) => !isInlineTag(own) && wall.test(own)
        );
      }
      add(tag, rawAttrs, isVoid || (isClosed === true && isInMathml()));
    },
    onText: (text) => {
      open.at(-1)?.append(page.createTextNode(decode(text)));
    },
    ...(readsMathml && {
      skipRawTags: new Set(
        Array.from(RAW_SKIP_HTML_TAGS).filter((tag) => tag !== 'math')
      ),
    }),
  });
  return open[0] as unknown as Element;
};

/** Puts cells, rows and items that stand in no table or list into one. */
const group = (nodes: readonly Descendant[]): Descendant[] => {
  const out: Descendant[] = [];
  let kids: Descendant[] = [];
  let cells: Descendant[] | null = null;
  let open = '';
  for (const node of nodes) {
    const own = typeOf(node);
    const isCell = own === 'td' || own === 'th';
    const type =
      isCell || own === 'tr' ? 'table' : own === 'li' ? LISTS.ul : '';
    if (type && type !== open) {
      kids = [];
      cells = null;
      out.push({ children: kids, type });
    }
    open = type;
    if (!type) out.push(node);
    else if (isCell && cells) cells.push(node);
    else {
      cells = isCell ? [node] : null;
      kids.push(cells ? { children: cells, type: 'tr' } : node);
    }
  }
  return out;
};

const compileCodecs = (
  codecs: ReadonlyMap<string, unknown> | undefined,
  schema: CompiledSchema | undefined
) =>
  Array.from(codecs ?? []).flatMap(([name, given]) => {
    const [own] = listOf(given);
    if (!isObj(own) || !(own.decode || own.deserialize)) return [];
    const codec = own as HtmlCodecDescriptor;
    const { match = isString(codec.tag) ? { tag: codec.tag } : [] } = codec;
    return {
      codec,
      isMark:
        codec.__isMark ??
        (!schema?.nodes.has(name) &&
          Boolean(schema?.property?.({ key: name, placement: 'text' }))),
      key: codec.__key ?? name,
      match: listOf(match).filter(isObj).map(compileHtmlRule),
    };
  });
type Codec = ReturnType<typeof compileCodecs>[number];

/** Compiles an HTML string into editor nodes, without a DOM and without plugins. */
export function compileHtmlToNodes(
  html: string,
  {
    allowImages = true,
    htmlCodecs,
    inlineElementTypes,
    knownMarkKeys: known = new Set(),
    schema,
    voidElementTypes,
  }: CompileHtmlOptions = {}
): Descendant[] {
  const isDocs = /id=["']docs-internal-guid/i.test(html);
  const cssOf = createStyleReader();
  const codecs = compileCodecs(htmlCodecs, schema);
  const knows = (key: string): boolean =>
    known.has(key) || schema?.nodes.has(key) || htmlCodecs?.has(key) === true;
  const codecsOf = (element: Element, tag: string): readonly Codec[] =>
    codecs.filter(({ match }) =>
      matchesHtml(match, tag, {
        css: () => cssOf(element),
        get: (name) => element.getAttribute(name),
      })
    );
  const isInlineType = (type: string): boolean =>
    inlineElementTypes?.has(type) || schema?.isInline(type) === true;
  const isVoidType = (type: string): boolean =>
    voidElementTypes?.has(type) || schema?.isVoid(type) === true;
  const valueOf = (
    { codec }: Codec,
    element: Element,
    tag: string
  ): unknown => {
    const view = elementView(element);
    const { attributes } = view;
    try {
      return codec.decode
        ? codec.decode({
            attributes,
            attrs: attributes,
            element: view,
            html,
            preserve: () => {},
            tag,
          })
        : codec.deserialize?.(view, { html, tag });
    } catch {
      return undefined;
    }
  };

  const kindOf = (element: Element, tag: string): HtmlElementKind => {
    const codec = codecsOf(element, tag).find(({ isMark }) => !isMark);
    if (codec) {
      return isInlineType(codec.key)
        ? isVoidType(codec.key)
          ? 'void'
          : 'inline'
        : 'block';
    }
    if (tag === 'img') return allowImages ? 'cut' : 'void';
    if (/^(?:audio|iframe|video)$/.test(tag)) return 'cut';
    return isInlineTag(tag) ? 'inline' : 'block';
  };
  const out = new Builder({ isSlice: true, readsNbsp: true });
  const { hasBlocks, walk } = createWalker<Place>(out, {
    element: (element, tag, scope) => readElement(element, tag, scope),
    kindOf,
  });
  /** Adds a block that holds the text of an element, or its blocks when it has any. */
  const hold = (element: Element, own: Own, type: string, scope: Place) => {
    const read = () => walk(element, scope);
    if (hasBlocks(element)) {
      out.add({ ...own, children: filled(out.collect(read)), type });
    } else out.open({ ...own, children: [], type }, read);
  };

  const styled = (element: Element, tag: string, scope: Place): Place => {
    const css = cssOf(element);
    const semantic = MARK_TAGS.get(tag);
    const isScript = tag === 'sub' || tag === 'sup';
    if (!semantic && !isScript && !element.hasAttribute('style')) return scope;
    const isShaded = scope.isShaded || (!isInlineTag(tag) && isShade(css));
    const { computed: weight, marks } = htmlInlineMarks(
      scope.marks,
      tag,
      semantic,
      css,
      known,
      {
        clipboard: true,
        docs: isDocs,
        heading: scope.heading,
        inherited: scope.weight,
        shaded: isShaded,
        tab: element.getAttribute('class') === 'Apple-tab-span',
      }
    );
    const script = isScript && { script: tag };
    return { ...scope, isShaded, marks: { ...marks, ...script }, weight };
  };
  const propsOf = (element: Element, tag: string): Own => {
    const css = cssOf(element);
    const bookmark = element.getAttribute('data-bookmark');
    const isCell = tag === 'td' || tag === 'th';
    const key = isCell ? 'backgroundColor' : 'paragraphShading';
    const hasShade =
      isShade(css) &&
      (isCell ? known.has('table') : tag === 'p' && known.has(key));
    const spanOf = (name: string) => {
      const span = isCell ? Number(element.getAttribute(name)) : 0;
      return Number.isInteger(span) && span > 1 && Math.min(MAX_SPAN, span);
    };
    const [colSpan, rowSpan] = [spanOf('colspan'), spanOf('rowspan')];
    return {
      ...(bookmark && known.has('bookmark') && { bookmark }),
      ...(colSpan && { colSpan }),
      ...(rowSpan && { rowSpan }),
      ...(hasShade && { [key]: css['background-color'] }),
    };
  };

  const claim = (
    codec: Codec,
    element: Element,
    tag: string,
    scope: Place
  ): boolean => {
    const given = valueOf(codec, element, tag);
    if (!isObj(given) || Array.isArray(given)) return false;
    const type = isString(given.type) && given.type ? given.type : codec.key;
    const kids = [...asArr(given.children)] as Descendant[];
    if (kids.length || isVoidType(type)) {
      const node = { ...given, children: filled(kids), type };
      if (isInlineType(type)) out.inline(node);
      else out.add(node, isInlineTag(tag));
    } else if (isInlineType(type)) {
      out.wrap({ ...given, children: [], type }, () => walk(element, scope));
    } else hold(element, given, type, scope);
    return true;
  };
  const readImage = (element: Element): void => {
    const src = element.getAttribute('src')?.trim();
    const url = src && (sanitizeUrl(src) ?? (IMAGE_DATA.test(src) && src));
    if (!allowImages || !url) return;
    const alt = element.getAttribute('alt');
    const [height, width] = ['height', 'width'].map((name) => {
      const size = Number(element.getAttribute(name));
      return Number.isFinite(size) && size > 0 && size;
    });
    const own = {
      ...(alt && { alt }),
      ...(height && { height }),
      ...(width && { width }),
    };
    out.add({ ...own, children: [{ text: '' }], type: 'img', url }, true);
  };
  const readMedia = (element: Element, tag: string): void => {
    let url: string | null | undefined;
    for (const own of [element, ...Array.from(element.children)]) {
      const src = own.getAttribute('src');
      url ??= src ? sanitizeUrl(src) : null;
    }
    const type = tag === 'iframe' ? 'mediaEmbed' : tag;
    if (url) out.add({ children: [{ text: '' }], type, url }, true);
  };
  /** Reads a figure, whose caption becomes the text of its image. */
  const readFigure = (element: Element, scope: Place): void => {
    const caption = childOf(element, 'figcaption');
    const blocks = out.collect(() => walk(element, scope, caption));
    const read = () => {
      if (caption) out.box(paragraph, () => walk(caption, scope));
    };
    const media = blocks.find(isMedia);
    for (const block of blocks) {
      if (!isElementNode(block)) continue;
      if (block !== media) {
        out.add(block);
        continue;
      }
      const lines = out.collect(read).filter(isElementNode);
      const size =
        element.getAttribute(`${MEDIA}width`) ?? cssOf(element).width ?? '';
      const [, digits, unit] = /^(\d+(?:\.\d+)?)(px|%)$/i.exec(size) ?? [];
      const width = unit === '%' ? size : digits && Number(digits);
      out.add({
        ...(width && { width }),
        ...block,
        children: filled(lines.flatMap(({ children }) => children)),
      });
    }
    if (!media) read();
  };
  const readTable = (element: Element, own: Own, scope: Place): void => {
    const blocks = out.collect(() => walk(element, scope));
    const rows = group(blocks).flatMap((node) =>
      typeOf(node) === 'table' ? (node as ElementNode).children : []
    );
    for (const block of blocks) {
      const isRow = /^t[dhr]$/.test(typeOf(block));
      if (!isRow && isElementNode(block)) out.add(block);
    }
    if (rows.length) out.add({ ...own, children: rows, type: 'table' });
  };
  const readCallout = (element: Element, own: Own, scope: Place): void => {
    const [first, ...rest] = out.collect(() => walk(element, scope));
    if (!first || !isElementNode(first)) return;
    const [lead, ...others] = first.children;
    const icon = isTextNode(lead) ? ICON.exec(lead.text) : null;
    const text = isTextNode(lead) && {
      ...lead,
      text: lead.text.slice(icon?.[0].length ?? 0),
    };
    out.add({
      ...own,
      children: [
        { ...first, children: text ? [text, ...others] : first.children },
        ...rest,
      ],
      ...(icon && { icon: icon[1] }),
      type: 'callout',
    });
  };

  const readBlock = (element: Element, tag: string, scope: Place): void => {
    const own = propsOf(element, tag);
    if (HEADING.test(tag)) {
      const heading = known.has('heading') ? Number(tag[1]) : -1;
      const inner = { ...scope, heading, weight: 700 };
      out.open({ ...own, children: [], type: tag }, () => walk(element, inner));
    } else if (tag === 'p') {
      out.open({ ...own, ...paragraph() }, () => walk(element, scope));
    } else if (tag === 'pre') {
      const text = codeTextOf(element).replaceAll('\u00A0', ' ');
      const children = [{ text }];
      out.add({ ...own, children, type: 'codeBlock' });
    } else if (tag === 'hr') {
      out.add({ children: [{ text: '' }], type: 'horizontalRule' });
    } else if (tag === 'figure') readFigure(element, scope);
    else if (tag === 'aside' && known.has('callout')) {
      readCallout(element, own, scope);
    } else if (isDocs && /^(?:li|ol|ul)$/.test(tag) && !known.has('list')) {
      out.box(paragraph, () => walk(element, scope));
    } else if (tag in LISTS) {
      const children = filled(out.collect(() => walk(element, scope)));
      out.add({ ...own, children, type: LISTS[tag] });
    } else if (isDocs && /^t[dhr]$|^table$/.test(tag) && !known.has('table')) {
      out.box(paragraph, () => walk(element, scope));
    } else if (tag === 'table') readTable(element, own, scope);
    else if (tag === 'tr') {
      const children = filled(out.collect(() => walk(element, scope)));
      out.add({ ...own, children, type: 'tr' });
    } else if (/^(?:blockquote|li|t[dh])$/.test(tag)) {
      hold(element, own, tag, scope);
    } else if (PLAIN_TAGS.has(tag)) {
      out.boundary();
      walk(element, scope);
      out.boundary();
    } else out.box(paragraph, () => walk(element, scope));
  };
  const readInline = (element: Element, tag: string, scope: Place): void => {
    const href = tag === 'a' && element.getAttribute('href');
    const url = href && sanitizeUrl(href);
    if (!url) {
      walk(element, scope);
      return;
    }
    const target = element.getAttribute('target') ?? '';
    const own = { ...(TARGET.test(target) && { target }), url };
    out.wrap({ ...own, children: [], type: 'link' }, () =>
      walk(element, scope)
    );
  };
  const readElement = (element: Element, tag: string, outer: Place): void => {
    if (tag === 'br') {
      const isHint =
        element.getAttribute('class') === 'Apple-interchange-newline';
      if (!isHint) out.br(outer.marks);
      return;
    }
    const isRaw = isRawSpace(cssOf(element), outer.isRaw);
    let scope = isRaw === outer.isRaw ? outer : { ...outer, isRaw };
    let marks: Record<string, unknown> | undefined;
    for (const codec of codecsOf(element, tag)) {
      if (!codec.isMark) {
        const place = marks ? { ...scope, marks } : scope;
        if (claim(codec, element, tag, place)) return;
        continue;
      }
      const value = valueOf(codec, element, tag);
      if (value === undefined || value === null || value === false) continue;
      marks ??= { ...scope.marks };
      marks[codec.key] = value;
    }
    scope = marks ? { ...scope, marks } : styled(element, tag, scope);
    if (tag === 'img') readImage(element);
    else if (/^(?:audio|iframe|video)$/.test(tag)) readMedia(element, tag);
    else if (isInlineTag(tag)) readInline(element, tag, scope);
    else readBlock(element, tag, scope);
  };

  const root = readHtmlTree(html, {
    readsMathml: codecs.some(({ match }) =>
      match.some(({ tags }) => tags?.includes('math'))
    ),
  });
  for (const prepareDocument of new Set(
    codecs.flatMap(({ codec }) => codec.prepareDocument ?? [])
  )) {
    try {
      prepareDocument({
        document: root.ownerDocument,
        has: knows,
        report: () => {},
      });
    } catch {
      continue;
    }
  }
  walk(root, {
    heading: 0,
    isRaw: false,
    isShaded: false,
    marks: {},
    weight: 400,
  });
  const nodes = group(out.finish());
  return nodes.length ? nodes : [{ ...paragraph(), children: [{ text: '' }] }];
}
