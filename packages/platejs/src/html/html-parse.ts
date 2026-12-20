import { isObj, isString } from '../core/plugin-utils';
import type { CompiledSchema } from '../core/schema';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type TextNode,
} from '../core/types';
import {
  decodeHtmlEntities,
  sanitizeUrl,
  isUnsafeStyleAttr,
} from './core-html';
import { htmlInlineMarks, canvasWhite } from './html-inline-style';
import {
  tagMap,
  LEAF_MARK_TAGS,
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from './html-scan';

const MARK_TAGS: Record<string, string> = { b: 'bold', i: 'italic' };
for (const [key, tag] of LEAF_MARK_TAGS) MARK_TAGS[tag] = key;

const BLOCK_TAG_TO_TYPE = tagMap(
  'blockquote h1 h2 h3 h4 h5 h6 li table td th tr',
  {
    aside: 'callout',
    div: 'paragraph',
    ol: 'numbered-list',
    p: 'paragraph',
    pre: 'codeBlock',
    ul: 'bulleted-list',
  }
);

const STRUCTURAL_CONTAINER_TAGS = new Set([
  'ol',
  'table',
  'tbody',
  'tfoot',
  'thead',
  'tr',
  'ul',
]);

const MAX_NESTING_DEPTH = 256;
const MAX_TABLE_SPAN = 1000;
const SAFE_LINK_TARGETS = new Set(['_blank', '_parent', '_self', '_top']);

/** Descriptor defining HTML matching, decoding, and encoding hooks for a node or mark. */
export interface HtmlCodecDescriptor {
  readonly __isMark?: boolean;
  readonly __key?: string;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly deserialize?: (input: unknown, ctx?: unknown) => unknown;
  readonly encode?: (ctx: Record<string, unknown>) => unknown;
  readonly match?:
    | ReadonlyArray<Record<string, unknown>>
    | Record<string, unknown>;
  readonly serialize?: (node: unknown, ctx?: unknown) => unknown;
  readonly tag?: string;
}

/** Options providing HTML codecs and known mark keys when compiling HTML parsers. */
export interface CompileHtmlOptions {
  readonly allowImages?: boolean;
  readonly htmlCodecs?: ReadonlyMap<string, unknown>;
  readonly inlineElementTypes?: ReadonlySet<string>;
  readonly knownMarkKeys?: ReadonlySet<string>;
  readonly schema?: CompiledSchema;
  readonly voidElementTypes?: ReadonlySet<string>;
}

function parseStyleDeclarations(style: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const decl of style.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val && !isUnsafeStyleAttr(decl)) {
      map[prop] = val.replace(/\s*!important$/i, '');
    }
  }
  return map;
}

function createSyntheticElement(
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): Record<string, unknown> {
  const styleProxy: Record<string, unknown> = {
    getPropertyValue: (prop: string) => styleMap[prop.toLowerCase()] ?? '',
  };
  for (const [k, v] of Object.entries(styleMap)) {
    styleProxy[k] = v;
    const camel = k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    styleProxy[camel] = v;
  }
  return {
    attributes: attrs,
    getAttribute: (name: string) => {
      const lower = name.toLowerCase();
      return Object.hasOwn(attrs, lower) ? attrs[lower] : null;
    },
    hasAttribute: (name: string) => Object.hasOwn(attrs, name.toLowerCase()),
    nodeName: tag.toUpperCase(),
    style: styleProxy,
    tagName: tag.toUpperCase(),
  };
}

function matchesSingleHtmlRule(
  rule: Record<string, unknown>,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean {
  if (isString(rule.tag) && rule.tag.toLowerCase() !== tag) {
    return false;
  }
  for (const names of [rule.tags, rule.nodeNames]) {
    if (
      Array.isArray(names) &&
      !names.some((name) => isString(name) && name.toLowerCase() === tag)
    ) {
      return false;
    }
  }
  for (const style of [false, true]) {
    const properties = style ? (rule.styles ?? rule.style) : rule.attributes;
    if (!isObj(properties) || Array.isArray(properties)) {
      continue;
    }
    for (const [key, expected] of Object.entries(properties)) {
      const prop = (
        style ? key.replace(/[A-Z]/g, (c) => `-${c}`) : key
      ).toLowerCase();
      const value = style ? styleMap[prop] : attrs[prop];
      const has = style ? !!value : Object.hasOwn(attrs, prop);
      if (typeof expected === 'boolean' && expected !== has) return false;
      if (isString(expected) && ((!style && !has) || value !== expected)) {
        return false;
      }
      if (expected instanceof RegExp && (!has || !expected.test(value))) {
        return false;
      }
      if (
        !style &&
        Array.isArray(expected) &&
        (!has || !expected.includes(value))
      ) {
        return false;
      }
    }
  }
  if (Array.isArray(rule.classes) && rule.classes.length > 0) {
    const classSet = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    for (const cls of rule.classes) {
      if (isString(cls) && !classSet.has(cls)) return false;
    }
  }
  return true;
}

function matchesHtmlCodec(
  codec: HtmlCodecDescriptor,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean {
  const { match } = codec;
  if (!isObj(match)) {
    return isString(codec.tag) && codec.tag.toLowerCase() === tag;
  }
  return (Array.isArray(match) ? match : [match]).some(
    (rule) => isObj(rule) && matchesSingleHtmlRule(rule, tag, attrs, styleMap)
  );
}

type InlineCheck = (node: Descendant) => boolean;

function isWhitespaceOnlyText(node: Descendant): boolean {
  return isTextNode(node) && /^\s+$/.test(node.text);
}

/**
 * Unwraps `paragraph` wrappers created from `<div>` when they contain block children,
 * so `<div><p>A</p><p>B</p></div>` produces sibling paragraphs instead of nested `<p>`.
 */
function flattenWrapperParagraphs(
  nodes: Descendant[],
  isInlineContentNode: InlineCheck
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (!isElementNode(node)) {
      out.push(node);
      continue;
    }
    const normalizedChildren = flattenWrapperParagraphs(
      node.children as Descendant[],
      isInlineContentNode
    );
    if (
      node.type === 'callout' &&
      normalizedChildren.length &&
      isTextNode(normalizedChildren[0])
    ) {
      const first = normalizedChildren[0];
      const icon = first.text.match(/^(\p{Extended_Pictographic}\uFE0F?)\s+/u);
      if (icon) {
        normalizedChildren[0] = {
          ...first,
          text: first.text.slice(icon[0].length),
        };
      }
      out.push({
        ...node,
        ...(icon ? { icon: icon[1] } : {}),
        children: [{ type: 'paragraph', children: normalizedChildren }],
      });
      continue;
    }
    const hasBlockChild = normalizedChildren.some(
      (c) => !isInlineContentNode(c)
    );
    if (
      (node.type === 'paragraph' || node.type === '__div__') &&
      hasBlockChild
    ) {
      groupBlocks(normalizedChildren, out, isInlineContentNode, false);
    } else if (node.type === '__div__') {
      out.push({ ...node, children: normalizedChildren, type: 'paragraph' });
    } else {
      out.push({ ...node, children: normalizedChildren });
    }
  }
  return out;
}

/**
 * Guarantees valid top-level block elements: wraps orphan `td`/`th` in `tr`,
 * orphan `tr` in `table`, orphan `li` in `bulleted-list`, and inline/text runs
 * in `paragraph` so DOM insertion into `<div contenteditable>` never drops tags.
 */
function groupBlocks(
  nodes: Descendant[],
  out: Descendant[],
  isInlineContentNode: InlineCheck,
  top = true
) {
  let type = '';
  let run: Descendant[] = [];
  let cells: Descendant[] | undefined;
  const flush = () => {
    if (type && (type !== 'paragraph' || !run.every(isWhitespaceOnlyText))) {
      out.push({ children: run, type });
    }
    run = [];
  };
  for (const node of nodes) {
    const inline = (top && !isElementNode(node)) || isInlineContentNode(node);
    if (inline && type && type !== 'paragraph' && isWhitespaceOnlyText(node)) {
      continue;
    }
    const cell = top && !inline && (node.type === 'td' || node.type === 'th');
    const next = inline
      ? 'paragraph'
      : !top
        ? ''
        : cell || node.type === 'tr'
          ? 'table'
          : node.type === 'li'
            ? 'bulleted-list'
            : '';
    if (type !== next) {
      flush();
      type = next;
    }
    if (cell) {
      if (!cells) {
        cells = [];
        run.push({ children: cells, type: 'tr' });
      }
      cells.push(node);
    } else {
      cells = undefined;
      (type ? run : out).push(node);
    }
  }
  flush();
}

const PARSE_SKIP_RAW_TAGS: ReadonlySet<string> = new Set(
  [...RAW_SKIP_HTML_TAGS].filter((t) => t !== 'iframe')
);

/** Parses an arbitrary HTML string into sanitized vNext document nodes in linear O(n) time without DOM. */
export function compileHtmlToNodes(
  html: string,
  options?: CompileHtmlOptions
): Descendant[] {
  const root: ElementNode = { children: [], type: '__root__' };
  const stack: Array<{
    readonly node: ElementNode;
    readonly tag: string;
    readonly shade?: string;
    readonly figure?: {
      provider?: string;
      sourceUrl?: string;
      width?: number | string;
    };
    readonly marks?: Record<string, unknown>;
  }> = [{ node: root, tag: '__root__' }];

  const markCodecs: Array<readonly [string, HtmlCodecDescriptor]> = [];
  const elementCodecs: Array<readonly [string, HtmlCodecDescriptor]> = [];
  if (options?.htmlCodecs) {
    for (const [key, raw] of options.htmlCodecs) {
      if (!isObj(raw)) continue;
      const desc = raw as HtmlCodecDescriptor;
      if (
        typeof desc.decode !== 'function' &&
        typeof desc.deserialize !== 'function'
      ) {
        continue;
      }
      (desc.__isMark ? markCodecs : elementCodecs).push([
        desc.__key ?? key,
        desc,
      ]);
    }
  }
  const knownMarkKeys = options?.knownMarkKeys;
  const schema = options?.schema;
  const inlineElementTypes = options?.inlineElementTypes;
  const voidElementTypes = options?.voidElementTypes;
  const allowImages = options?.allowImages !== false;
  const isInlineType = (type: string): boolean =>
    Boolean(inlineElementTypes?.has(type)) || schema?.isInline(type) === true;
  const isInlineContentNode: InlineCheck = (node) =>
    isTextNode(node) || node.type === 'link' || isInlineType(node.type);
  const isVoidType = (type: string): boolean =>
    Boolean(voidElementTypes?.has(type)) || schema?.isVoid(type) === true;
  const isVoidCodecTarget = (
    resolvedType: string,
    decodedRec: Record<string, unknown>
  ): boolean => {
    if (isVoidType(resolvedType)) return true;
    return (
      Array.isArray(decodedRec.children) &&
      decodedRec.children.length > 0 &&
      decodedRec.children.every(
        (c) => isTextNode(c as Descendant) && (c as TextNode).text === ''
      )
    );
  };

  let activeMarks: Record<string, unknown> = {};
  const docs = /id=["']docs-internal-guid/i.test(html);
  const inlineStack: Array<{
    marks: Record<string, unknown>;
    computed: number;
  }> = [];
  const applyInlineStyle = (
    tag: string,
    attrs: Readonly<Record<string, string>>,
    semantic?: string
  ) => {
    const top = current();
    const heading = /^h[1-6]$/.test(top.tag)
      ? knownMarkKeys?.has('heading')
        ? Number(top.tag.slice(1))
        : -1
      : 0;
    const inherited = inlineStack.at(-1)?.computed ?? (heading ? 700 : 400);
    const css = parseStyleDeclarations(attrs.style ?? '');
    const { marks, computed } = htmlInlineMarks(
      activeMarks,
      tag,
      semantic,
      css,
      knownMarkKeys ?? new Set(),
      {
        docs,
        heading,
        inherited,
        clipboard: true,
        tab: attrs.class === 'Apple-tab-span',
        shaded: !!top?.shade,
      }
    );
    inlineStack.push({ marks: activeMarks, computed });
    activeMarks = marks;
  };
  const popInlineStyle = () => {
    activeMarks = inlineStack.pop()?.marks ?? activeMarks;
  };
  const spans: Array<
    | 'element'
    | {
        parent: ElementNode;
        index: number;
        leaf?: TextNode;
      }
    | null
  > = [];
  const codecMarkFrameStack: Array<{
    tag: string;
    previous: Map<string, unknown>;
  }> = [];
  let iframeDepth = 0;
  let mediaDepth = 0;
  let voidCodecDepth = 0;
  let voidCodecTag: string | null = null;
  let collapseNextLeadingSpace = false;
  let activeMediaTag: 'audio' | 'video' | null = null;
  const appendMedia = (type: string, rawAttrs: string) => {
    const { src } = parseHtmlAttrs(rawAttrs);
    const url = src && sanitizeUrl(src);
    if (url) append({ children: [{ text: '' }], type, url });
    return url;
  };
  const pushText = (raw: string) => {
    if (iframeDepth > 0 || mediaDepth > 0 || voidCodecDepth > 0) return;
    let text = decodeHtmlEntities(raw);
    if (text.length === 0) return;
    const top = current();
    if (collapseNextLeadingSpace) {
      collapseNextLeadingSpace = false;
      const prev = top.node.children.at(-1);
      if (prev && isTextNode(prev) && /[ \t]$/.test(prev.text)) {
        text = text.replace(/^[ \t]+/, '');
        if (text.length === 0) return;
      }
    }
    if (/^\s+$/.test(text)) {
      if (STRUCTURAL_CONTAINER_TAGS.has(top.tag)) return;
      if (top.tag === '__root__') {
        const prev = top.node.children.at(-1);
        if (!prev || !isInlineContentNode(prev)) {
          return;
        }
      }
    }
    if (top.node.type === '__skip__') return;
    const leaf: TextNode = { ...top.marks, ...activeMarks, text };
    const children = top.node.children as Descendant[];
    const parentChildIndex = children.length;
    children.push(leaf);
    const activeSpan = spans.at(-1);
    if (
      activeSpan &&
      activeSpan !== 'element' &&
      activeSpan.parent === top.node
    ) {
      if (activeSpan.leaf) {
        spans[spans.length - 1] = null;
      } else {
        activeSpan.leaf = leaf;
        activeSpan.index = parentChildIndex;
      }
    }
  };

  const current = () => stack.at(-1) ?? stack[0];
  const append = (node: Descendant) => {
    (current().node.children as Descendant[]).push(node);
  };
  const closeFrame = (tag: string) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i].tag === tag) {
        const frame = stack[i];
        stack.length = i;
        return frame;
      }
    }
    return undefined;
  };
  const decodeCodecs = (
    codecs: typeof markCodecs,
    tag: string,
    attrs: Record<string, string>,
    accept: (key: string, decoded: unknown) => boolean | void
  ) => {
    const styleMap = attrs.style ? parseStyleDeclarations(attrs.style) : {};
    let synthEl: Record<string, unknown> | null = null;
    for (const [key, codec] of codecs) {
      if (!matchesHtmlCodec(codec, tag, attrs, styleMap)) continue;
      synthEl ??= createSyntheticElement(tag, attrs, styleMap);
      let decoded: unknown;
      try {
        decoded = codec.decode
          ? codec.decode({
              attrs,
              attributes: attrs,
              element: synthEl,
              html,
              preserve: () => {},
              tag,
            })
          : codec.deserialize?.(synthEl, { html, tag });
      } catch {
        decoded = undefined;
      }
      if (accept(key, decoded)) return true;
    }
    return false;
  };

  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose, hasTrailingSlash) => {
      if (voidCodecDepth > 0) {
        if (tag === voidCodecTag) {
          if (isClose) {
            voidCodecDepth -= 1;
            if (voidCodecDepth === 0) {
              if (tag === 'span') {
                spans.pop();
              }
              voidCodecTag = null;
            }
          } else if (!isSelfClose) {
            voidCodecDepth += 1;
          }
        }
        return;
      }
      const isMediaSelfClose = isSelfClose || hasTrailingSlash === true;
      if (!isClose && spans.length && spans.at(-1) !== 'element') {
        spans[spans.length - 1] = null;
      }
      if (tag === 'iframe') {
        if (isClose) iframeDepth = Math.max(0, iframeDepth - 1);
        else if (
          (iframeDepth || appendMedia('mediaEmbed', rawAttrs)) &&
          !isMediaSelfClose
        ) {
          iframeDepth += 1;
        }
        return;
      }
      if (iframeDepth) return;
      if (tag === 'video' || tag === 'audio') {
        if (isClose) mediaDepth = Math.max(0, mediaDepth - 1);
        else {
          if (!mediaDepth) {
            activeMediaTag = appendMedia(tag, rawAttrs) ? null : tag;
          }
          if (!isMediaSelfClose) mediaDepth += 1;
        }
        return;
      }
      if (mediaDepth) {
        if (
          !isClose &&
          tag === 'source' &&
          mediaDepth === 1 &&
          activeMediaTag &&
          appendMedia(activeMediaTag, rawAttrs)
        ) {
          activeMediaTag = null;
        }
        return;
      }

      if (isClose && codecMarkFrameStack.at(-1)?.tag === tag) {
        const frame = codecMarkFrameStack.pop();
        if (frame) {
          for (const [key, value] of frame.previous) {
            if (value === undefined) delete activeMarks[key];
            else activeMarks[key] = value;
          }
        }
        return;
      }

      if (!isClose && markCodecs.length) {
        const previous = new Map<string, unknown>();
        decodeCodecs(
          markCodecs,
          tag,
          parseHtmlAttrs(rawAttrs),
          (key, decoded) => {
            if (decoded == null || decoded === false) return;
            if (!previous.has(key)) {
              previous.set(
                key,
                Object.hasOwn(activeMarks, key) ? activeMarks[key] : undefined
              );
            }
            if (!isSelfClose) activeMarks[key] = decoded;
          }
        );
        if (previous.size) {
          if (!isSelfClose) codecMarkFrameStack.push({ tag, previous });
          return;
        }
      }

      if (Object.hasOwn(MARK_TAGS, tag)) {
        if (isSelfClose) return;
        if (isClose) popInlineStyle();
        else {
          const attrs = rawAttrs ? parseHtmlAttrs(rawAttrs) : {};
          const semantic =
            tag === 'code' && stack.some((f) => f.tag === 'pre')
              ? undefined
              : MARK_TAGS[tag];
          applyInlineStyle(tag, attrs, semantic);
        }
        return;
      }

      if (isClose && tag !== 'span' && tag !== 'figure') {
        closeFrame(tag);
        return;
      }
      if (tag === 'br') {
        pushText('\n');
        return;
      }
      const attrs = isClose ? {} : parseHtmlAttrs(rawAttrs);
      const canNest = !isSelfClose && stack.length < MAX_NESTING_DEPTH;
      if (
        !isClose &&
        elementCodecs.length &&
        tag !== 'figure' &&
        tag !== 'figcaption' &&
        decodeCodecs(elementCodecs, tag, attrs, (elType, decoded) => {
          if (!isObj(decoded) || Array.isArray(decoded)) {
            return false;
          }
          collapseNextLeadingSpace = false;
          const decodedRec = decoded;
          const resolvedType =
            isString(decodedRec.type) && decodedRec.type.length > 0
              ? decodedRec.type
              : elType;
          const el: ElementNode = {
            ...decodedRec,
            children: Array.isArray(decodedRec.children)
              ? (decodedRec.children as Descendant[])
              : [],
            type: resolvedType,
          };
          append(el);
          if (!isSelfClose) {
            if (tag === 'span') spans.push('element');
            if (isVoidCodecTarget(resolvedType, decodedRec)) {
              voidCodecDepth = 1;
              voidCodecTag = tag;
            } else if (canNest) {
              stack.push({ node: el, tag });
            }
          }
          return true;
        })
      ) {
        return;
      }

      if (tag === 'span') {
        if (isClose) {
          const space = spans.pop();
          if (space === 'element') {
            closeFrame(tag);
            return;
          }
          if (space?.leaf?.text === '\u00A0') {
            const children = space.parent.children as Descendant[];
            if (children[space.index] === space.leaf) {
              children[space.index] = { ...space.leaf, text: ' ' };
            }
          }
          if (space !== undefined) popInlineStyle();
        } else if (!isSelfClose) {
          const spanAttrs = elementCodecs.length
            ? parseHtmlAttrs(rawAttrs)
            : attrs;
          const isAppleSpace = Boolean(
            Object.keys(spanAttrs).length === 0 ||
            (spanAttrs.class &&
              spanAttrs.class.split(/\s+/).includes('Apple-converted-space'))
          );
          applyInlineStyle(tag, spanAttrs);
          spans.push(
            isAppleSpace ? { parent: current().node, index: -1 } : null
          );
        }
        return;
      }

      if (tag === 'figure') {
        if (isClose) {
          const figFrame = closeFrame(tag);
          if (figFrame) {
            const figMeta = figFrame.figure;
            let image: ElementNode | undefined;
            let embed: ElementNode | undefined;
            let caption: readonly Descendant[] = [];
            const others: Descendant[] = [];
            for (const child of figFrame.node.children) {
              if (isElementNode(child)) {
                if (
                  !image &&
                  (child.type === 'img' || child.type === 'image')
                ) {
                  image = child;
                  continue;
                }
                if (!embed && child.type === 'mediaEmbed') {
                  embed = child;
                  continue;
                }
                if (child.type === '__figcaption__') {
                  caption = child.children;
                  continue;
                }
              }
              others.push(child);
            }
            const media = image ?? embed;
            if (media) {
              const updated: ElementNode & Record<string, unknown> = {
                ...media,
                children: caption.length ? caption : [{ text: '' }],
              };
              if (figMeta?.width !== undefined && updated.width === undefined) {
                updated.width = figMeta.width;
              }
              if (!image && figMeta) {
                for (const key of ['provider', 'sourceUrl'] as const) {
                  if (figMeta[key] && updated[key] === undefined) {
                    updated[key] = figMeta[key];
                  }
                }
              }
              append(updated);
            } else {
              for (const child of others) append(child);
              if (caption.length) {
                append({ children: caption, type: 'paragraph' });
              }
            }
          }
          return;
        }
        const width = parseStyleDeclarations(attrs.style ?? '').width?.trim();
        const source = attrs['data-editor-html-media-source-url'];
        const figNode: ElementNode = { children: [], type: '__figure__' };
        const figure = {
          provider: attrs['data-editor-html-media-provider'],
          sourceUrl: (source && sanitizeUrl(source)) || undefined,
          width:
            width && /^\d+(?:\.\d+)?px$/i.test(width)
              ? Number(width.slice(0, -2))
              : width && /^\d+(?:\.\d+)?%$/.test(width)
                ? width
                : undefined,
        };
        if (canNest) stack.push({ node: figNode, tag, figure });
        return;
      }

      if (tag === 'img') {
        if (!allowImages) {
          const prev = current().node.children.at(-1);
          if (prev && isTextNode(prev) && /[ \t]$/.test(prev.text)) {
            collapseNextLeadingSpace = true;
          }
          return;
        }
        collapseNextLeadingSpace = false;
        const rawSrc = isString(attrs.src) ? attrs.src.trim() : '';
        const safeSrc = rawSrc
          ? (sanitizeUrl(rawSrc) ??
            (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i.test(
              rawSrc
            )
              ? rawSrc
              : null))
          : null;
        if (safeSrc) {
          const widthNum = Number(attrs.width);
          const heightNum = Number(attrs.height);
          append({
            ...(isString(attrs.alt) && attrs.alt.length > 0
              ? { alt: attrs.alt }
              : {}),
            children: [{ text: '' }],
            ...(Number.isFinite(heightNum) && heightNum > 0
              ? { height: heightNum }
              : {}),
            type: 'img',
            url: safeSrc,
            ...(Number.isFinite(widthNum) && widthNum > 0
              ? { width: widthNum }
              : {}),
          });
        }
        return;
      }

      if (tag === 'a' || tag === 'figcaption') {
        const url = tag === 'a' && sanitizeUrl(attrs.href);
        const el: ElementNode =
          tag === 'a'
            ? {
                children: [],
                ...(SAFE_LINK_TARGETS.has(attrs.target)
                  ? { target: attrs.target }
                  : {}),
                type: 'link',
                ...(url ? { url } : {}),
              }
            : { children: [], type: '__figcaption__' };
        append(el);
        if (canNest) stack.push({ node: el, tag });
        return;
      }

      if (tag === 'hr') {
        append({
          children: [{ text: '' }],
          type: 'horizontalRule',
        });
        return;
      }

      if (Object.hasOwn(BLOCK_TAG_TO_TYPE, tag)) {
        if (tag === 'p' && stack.at(-1)?.tag === 'p') {
          stack.pop();
        }
        const parentFrame = current();
        const unsupportedList =
          docs &&
          !knownMarkKeys?.has('list') &&
          ['li', 'ol', 'ul'].includes(tag);
        const unsupportedTable =
          docs &&
          !knownMarkKeys?.has('table') &&
          ['table', 'tr', 'td', 'th'].includes(tag);
        const type =
          (tag === 'aside' && !knownMarkKeys?.has('callout')) ||
          tag === 'div' ||
          unsupportedList ||
          unsupportedTable
            ? '__div__'
            : BLOCK_TAG_TO_TYPE[tag];
        const extra: Record<string, unknown> = {};
        if (knownMarkKeys?.has('bookmark') && attrs['data-bookmark']) {
          extra.bookmark = attrs['data-bookmark'];
        }
        const cell = tag === 'td' || tag === 'th';
        if (cell) {
          for (const key of ['colSpan', 'rowSpan']) {
            const value = Number(attrs[key.toLowerCase()]);
            if (Number.isInteger(value) && value > 1) {
              extra[key] = Math.min(MAX_TABLE_SPAN, value);
            }
          }
        }
        const css = attrs.style ? parseStyleDeclarations(attrs.style) : {};
        const bg = css['background-color'];
        const shade =
          bg && !canvasWhite(bg) && bg !== 'transparent'
            ? bg
            : parentFrame.shade;
        if (shade && cell && knownMarkKeys?.has('table')) {
          extra.backgroundColor = shade;
        }
        if (shade && tag === 'p' && knownMarkKeys?.has('paragraphShading')) {
          extra.paragraphShading = shade;
        }
        const marks =
          tag === 'p' && !docs && knownMarkKeys
            ? htmlInlineMarks({}, tag, undefined, css, knownMarkKeys, {
                clipboard: true,
                shaded: !!shade,
              }).marks
            : {};
        if (extra.paragraphShading) delete marks.backgroundColor;
        const el: ElementNode = { children: [], type, ...extra };
        append(el);
        if (!isSelfClose && stack.length < MAX_NESTING_DEPTH) {
          stack.push({
            node: el,
            tag,
            marks,
            ...(shade && (tag === 'p' || knownMarkKeys?.has('table'))
              ? { shade }
              : {}),
          });
        }
      }
    },
    onText: pushText,
    skipRawTags: PARSE_SKIP_RAW_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  const flattened = flattenWrapperParagraphs(
    root.children as Descendant[],
    isInlineContentNode
  );
  const normalized: Descendant[] = [];
  groupBlocks(flattened, normalized, isInlineContentNode);

  const finish = (node: Descendant, boundaries: boolean): void => {
    if (!isElementNode(node)) return;
    const children = node.children as Descendant[];
    const check = boundaries && !isVoidType(node.type);
    for (const child of children) {
      if (isElementNode(child)) finish(child, check);
    }
    if (!children.length) children.push({ text: '' });
    else if (check) {
      let rebuilt: Descendant[] | undefined;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (isElementNode(child) && isInlineType(child.type)) {
          rebuilt ??= children.slice(0, i);
          if (!isTextNode(rebuilt.at(-1))) rebuilt.push({ text: '' });
          rebuilt.push(child);
          if (!isTextNode(children[i + 1])) rebuilt.push({ text: '' });
        } else rebuilt?.push(child);
      }
      if (rebuilt) children.splice(0, children.length, ...rebuilt);
    }
  };
  for (const node of normalized) {
    finish(node, !!(schema || inlineElementTypes?.size));
  }

  if (normalized.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  return normalized;
}
