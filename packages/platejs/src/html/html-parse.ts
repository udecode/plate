import { isSafeObjectKey } from '../core/clone';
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
  isUnsafeStyleAttr,
  sanitizeUrl,
} from './core-html';
import { canvasWhite, htmlInlineMarks } from './html-inline-style';
import {
  LEAF_MARK_TAGS,
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  tagMap,
  VOID_HTML_TAGS,
  words,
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

const STRUCTURAL_CONTAINER_TAGS = words('ol table tbody tfoot thead tr ul');
const SAFE_LINK_TARGETS = words('_blank _parent _self _top');
const PARSE_SKIP_RAW_TAGS: ReadonlySet<string> = new Set(
  [...RAW_SKIP_HTML_TAGS].filter((t) => t !== 'iframe')
);
const MAX_NESTING_DEPTH = 256;
const MAX_TABLE_SPAN = 1000;

/** Descriptor for matching and decoding/encoding an HTML element or mark codec. */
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

/** Options controlling HTML-to-editor-node compilation. */
export interface CompileHtmlOptions {
  readonly allowImages?: boolean;
  readonly htmlCodecs?: ReadonlyMap<string, unknown>;
  readonly inlineElementTypes?: ReadonlySet<string>;
  readonly knownMarkKeys?: ReadonlySet<string>;
  readonly schema?: CompiledSchema;
  readonly voidElementTypes?: ReadonlySet<string>;
}

/** Parses a sanitized CSS inline style attribute into a lowercase property map. */
export function parseStyleDeclarations(
  style: string | undefined
): Record<string, string> {
  const map: Record<string, string> = {};
  if (!style) return map;
  for (const decl of style.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (
      prop &&
      val &&
      isSafeObjectKey(prop) &&
      !isUnsafeStyleAttr(`${prop}: ${val}`)
    ) {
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
  const style: Record<string, unknown> = {
    getPropertyValue: (prop: string) => styleMap[prop.toLowerCase()] ?? '',
  };
  for (const [k, v] of Object.entries(styleMap)) {
    style[k] = v;
    style[k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())] = v;
  }
  const upper = tag.toUpperCase();
  return {
    attributes: attrs,
    getAttribute: (name: string) => {
      const k = name.toLowerCase();
      return Object.hasOwn(attrs, k) ? attrs[k] : null;
    },
    hasAttribute: (name: string) => Object.hasOwn(attrs, name.toLowerCase()),
    nodeName: upper,
    style,
    tagName: upper,
  };
}

/** Returns whether an HTML element matches a single codec rule's tags, classes, attributes, and styles. */
export function matchesSingleHtmlRule(
  rule: Record<string, unknown>,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean {
  if (isString(rule.tag) && rule.tag.toLowerCase() !== tag) return false;
  for (const names of [rule.tag, rule.tags, rule.nodeNames]) {
    if (
      Array.isArray(names) &&
      !names.some((n) => isString(n) && n.toLowerCase() === tag)
    ) {
      return false;
    }
  }
  for (const isStyle of [false, true]) {
    const props = isStyle ? (rule.styles ?? rule.style) : rule.attributes;
    if (!isObj(props) || Array.isArray(props)) continue;
    for (const [key, expected] of Object.entries(props)) {
      const prop = (
        isStyle ? key.replace(/[A-Z]/g, (c) => `-${c}`) : key
      ).toLowerCase();
      const val = isStyle ? styleMap[prop] : attrs[prop];
      const has = Object.hasOwn(isStyle ? styleMap : attrs, prop);
      if (
        (typeof expected === 'boolean' && expected !== has) ||
        (isString(expected) &&
          (isStyle && expected === '*'
            ? !has
            : (!isStyle && !has) || val !== expected)) ||
        (expected instanceof RegExp && (!has || !expected.test(val))) ||
        (!isStyle &&
          Array.isArray(expected) &&
          (!has || !expected.includes(val)))
      ) {
        return false;
      }
    }
  }
  if (Array.isArray(rule.classes) && rule.classes.length) {
    const classSet = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    if (rule.classes.some((c) => isString(c) && !classSet.has(c))) return false;
  }
  return true;
}

type InlineCheck = (node: Descendant) => boolean;

const isWhitespaceOnlyText = (node: Descendant) =>
  isTextNode(node) && /^\s+$/.test(node.text);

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
    const kids = flattenWrapperParagraphs(
      node.children as Descendant[],
      isInlineContentNode
    );
    if (node.type === 'callout' && kids.length && isTextNode(kids[0])) {
      const first = kids[0];
      const icon = first.text.match(/^(\p{Extended_Pictographic}\uFE0F?)\s+/u);
      if (icon) kids[0] = { ...first, text: first.text.slice(icon[0].length) };
      out.push({
        ...node,
        ...(icon ? { icon: icon[1] } : {}),
        children: [{ children: kids, type: 'paragraph' }],
      });
      continue;
    }
    if (
      (node.type === 'paragraph' || node.type === '__div__') &&
      kids.some((c) => !isInlineContentNode(c))
    ) {
      groupBlocks(kids, out, isInlineContentNode, false);
    } else {
      out.push({
        ...node,
        children: kids,
        ...(node.type === '__div__' ? { type: 'paragraph' } : {}),
      });
    }
  }
  return out;
}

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

/** Compiles an HTML string into normalized editor descendant nodes. */
export function compileHtmlToNodes(
  html: string,
  options?: CompileHtmlOptions
): Descendant[] {
  const root: ElementNode = { children: [], type: '__root__' };
  const stack: Array<{
    readonly figure?: {
      isEmbed?: boolean;
      provider?: string;
      sourceUrl?: string;
      url?: string;
      width?: number | string;
    };
    readonly marks?: Record<string, unknown>;
    readonly node: ElementNode;
    readonly shade?: string;
    readonly tag: string;
  }> = [{ node: root, tag: '__root__' }];

  const { inlineElementTypes, knownMarkKeys, schema, voidElementTypes } =
    options ?? {};
  const markCodecs: Array<readonly [string, HtmlCodecDescriptor]> = [];
  const elementCodecs: Array<readonly [string, HtmlCodecDescriptor]> = [];
  for (const [key, raw] of options?.htmlCodecs ?? []) {
    const entry = Array.isArray(raw) ? raw[0] : raw;
    if (!isObj(entry)) continue;
    const desc = entry as HtmlCodecDescriptor;
    if (
      typeof desc.decode === 'function' ||
      typeof desc.deserialize === 'function'
    ) {
      const isMark =
        Boolean(desc.__isMark) ||
        (!schema?.nodes.has(key) &&
          Boolean(schema?.property?.({ key, placement: 'text' })));
      (isMark ? markCodecs : elementCodecs).push([desc.__key ?? key, desc]);
    }
  }
  const allowImages = options?.allowImages !== false;
  const isInlineType = (t: string) =>
    Boolean(inlineElementTypes?.has(t)) || schema?.isInline(t) === true;
  const isInlineContentNode: InlineCheck = (n) =>
    isTextNode(n) || n.type === 'link' || isInlineType(n.type);
  const isVoidType = (t: string) =>
    Boolean(voidElementTypes?.has(t)) || schema?.isVoid(t) === true;
  const isVoidCodecTarget = (t: string, rec: Record<string, unknown>) =>
    isVoidType(t) ||
    (Array.isArray(rec.children) &&
      rec.children.length > 0 &&
      rec.children.every(
        (c) => isTextNode(c as Descendant) && !(c as TextNode).text
      ));

  let activeMarks: Record<string, unknown> = {};
  const docs = /id=["']docs-internal-guid/i.test(html);
  const inlineStack: Array<{
    computed: number;
    marks: Record<string, unknown>;
  }> = [];
  const current = () => stack.at(-1) ?? stack[0];
  const append = (node: Descendant) => {
    (current().node.children as Descendant[]).push(node);
  };
  const closeFrame = (tag: string) => {
    for (let i = stack.length - 1; i > 0; i -= 1) {
      if (stack[i].tag === tag) {
        const frame = stack[i];
        stack.length = i;
        return frame;
      }
    }
    return undefined;
  };
  const applyInlineStyle = (
    tag: string,
    attrs: Readonly<Record<string, string>>,
    semantic?: string
  ) => {
    const top = current();
    const heading = /^h[1-6]$/.test(top.tag)
      ? knownMarkKeys?.has('heading')
        ? Number(top.tag[1])
        : -1
      : 0;
    const inherited = inlineStack.at(-1)?.computed ?? (heading ? 700 : 400);
    const { computed, marks } = htmlInlineMarks(
      activeMarks,
      tag,
      semantic,
      parseStyleDeclarations(attrs.style),
      knownMarkKeys ?? new Set(),
      {
        clipboard: true,
        docs,
        heading,
        inherited,
        shaded: !!top.shade,
        tab: attrs.class === 'Apple-tab-span',
      }
    );
    inlineStack.push({ computed, marks: activeMarks });
    activeMarks = marks;
  };
  const popInlineStyle = () => {
    activeMarks = inlineStack.pop()?.marks ?? activeMarks;
  };

  const spans: Array<
    'element' | { index: number; leaf?: TextNode; parent: ElementNode } | null
  > = [];
  const codecMarkFrameStack: Array<{
    previous: Map<string, unknown>;
    tag: string;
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
    if (iframeDepth || mediaDepth || voidCodecDepth) return;
    let text = decodeHtmlEntities(raw);
    if (!text) return;
    const top = current();
    if (collapseNextLeadingSpace) {
      collapseNextLeadingSpace = false;
      const prev = top.node.children.at(-1);
      if (prev && isTextNode(prev) && /[ \t]$/.test(prev.text)) {
        text = text.replace(/^[ \t]+/, '');
        if (!text) return;
      }
    }
    if (/^\s+$/.test(text)) {
      if (STRUCTURAL_CONTAINER_TAGS.has(top.tag)) return;
      if (top.tag === '__root__') {
        const prev = top.node.children.at(-1);
        if (!prev || !isInlineContentNode(prev)) return;
      }
    }
    if (top.node.type === '__skip__') return;
    const leaf: TextNode = { ...top.marks, ...activeMarks, text };
    const children = top.node.children as Descendant[];
    const idx = children.length;
    children.push(leaf);
    const activeSpan = spans.at(-1);
    if (
      activeSpan &&
      activeSpan !== 'element' &&
      activeSpan.parent === top.node
    ) {
      if (activeSpan.leaf) spans[spans.length - 1] = null;
      else {
        activeSpan.leaf = leaf;
        activeSpan.index = idx;
      }
    }
  };

  const decodeCodecs = (
    codecs: typeof markCodecs,
    tag: string,
    attrs: Record<string, string>,
    accept: (key: string, decoded: unknown) => boolean | void
  ) => {
    const styleMap = parseStyleDeclarations(attrs.style);
    let synthEl: Record<string, unknown> | null = null;
    for (const [key, codec] of codecs) {
      const { match } = codec;
      const matched = isObj(match)
        ? (Array.isArray(match) ? match : [match]).some(
            (r) => isObj(r) && matchesSingleHtmlRule(r, tag, attrs, styleMap)
          )
        : isString(codec.tag) && codec.tag.toLowerCase() === tag;
      if (!matched) continue;
      synthEl ??= createSyntheticElement(tag, attrs, styleMap);
      let decoded: unknown;
      try {
        decoded = codec.decode
          ? codec.decode({
              attributes: attrs,
              attrs,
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
      if (voidCodecDepth) {
        if (tag === voidCodecTag) {
          if (isClose) {
            voidCodecDepth -= 1;
            if (!voidCodecDepth) {
              if (tag === 'span') spans.pop();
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
        for (const [k, v] of frame?.previous ?? []) {
          if (v === undefined) delete activeMarks[k];
          else activeMarks[k] = v;
        }
        return;
      }
      if (!isClose && markCodecs.length) {
        const previous = new Map<string, unknown>();
        decodeCodecs(
          markCodecs,
          tag,
          parseHtmlAttrs(rawAttrs),
          (k, decoded) => {
            if (decoded == null || decoded === false) return;
            if (!previous.has(k)) {
              previous.set(
                k,
                Object.hasOwn(activeMarks, k) ? activeMarks[k] : undefined
              );
            }
            if (!isSelfClose) activeMarks[k] = decoded;
          }
        );
        if (previous.size) {
          if (!isSelfClose) codecMarkFrameStack.push({ previous, tag });
          return;
        }
      }
      if (Object.hasOwn(MARK_TAGS, tag)) {
        if (isSelfClose) return;
        if (isClose) popInlineStyle();
        else {
          applyInlineStyle(
            tag,
            rawAttrs ? parseHtmlAttrs(rawAttrs) : {},
            tag === 'code' && stack.some((f) => f.tag === 'pre')
              ? undefined
              : MARK_TAGS[tag]
          );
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
          if (!isObj(decoded) || Array.isArray(decoded)) return false;
          collapseNextLeadingSpace = false;
          const resolvedType =
            isString(decoded.type) && decoded.type ? decoded.type : elType;
          const el: ElementNode = {
            ...decoded,
            children: Array.isArray(decoded.children)
              ? (decoded.children as Descendant[])
              : [],
            type: resolvedType,
          };
          append(el);
          if (!isSelfClose) {
            if (tag === 'span') spans.push('element');
            if (isVoidCodecTarget(resolvedType, decoded)) {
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
          const isAppleSpace =
            !Object.keys(attrs).length ||
            Boolean(
              attrs.class?.split(/\s+/).includes('Apple-converted-space')
            );
          applyInlineStyle(tag, attrs);
          spans.push(
            isAppleSpace ? { index: -1, parent: current().node } : null
          );
        }
        return;
      }
      if (tag === 'figure') {
        if (isClose) {
          const figFrame = closeFrame(tag);
          if (!figFrame) return;
          const figMeta = figFrame.figure;
          let image: ElementNode | undefined;
          let embed: ElementNode | undefined;
          let caption: readonly Descendant[] = [];
          const others: Descendant[] = [];
          for (const child of figFrame.node.children) {
            if (isElementNode(child)) {
              if (!image && (child.type === 'img' || child.type === 'image')) {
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
          if (!image && !embed && figMeta?.isEmbed && figMeta.url) {
            embed = {
              children: [{ text: '' }],
              type: 'mediaEmbed',
              url: figMeta.url,
            };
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
              for (const k of ['provider', 'sourceUrl'] as const) {
                if (figMeta[k] && updated[k] === undefined) {
                  updated[k] = figMeta[k];
                }
              }
            }
            append(updated);
          } else {
            for (const c of others) append(c);
            if (caption.length) {
              append({ children: caption, type: 'paragraph' });
            }
          }
          return;
        }
        const width = (
          attrs['data-editor-html-media-width'] ??
          parseStyleDeclarations(attrs.style).width
        )?.trim();
        const source = attrs['data-editor-html-media-source-url'];
        const rawMediaUrl = attrs['data-editor-html-media-url'];
        const isEmbed = Boolean(
          attrs.class?.split(/\s+/).includes('editor-media-embed')
        );
        if (canNest) {
          stack.push({
            figure: {
              isEmbed,
              provider: attrs['data-editor-html-media-provider'],
              sourceUrl: (source && sanitizeUrl(source)) || undefined,
              url: (rawMediaUrl && sanitizeUrl(rawMediaUrl)) || undefined,
              width:
                width && /^\d+(?:\.\d+)?px$/i.test(width)
                  ? Number(width.slice(0, -2))
                  : width && /^\d+(?:\.\d+)?%$/.test(width)
                    ? width
                    : undefined,
            },
            node: { children: [], type: '__figure__' },
            tag,
          });
        }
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
          const w = Number(attrs.width);
          const h = Number(attrs.height);
          append({
            ...(isString(attrs.alt) && attrs.alt ? { alt: attrs.alt } : {}),
            children: [{ text: '' }],
            ...(Number.isFinite(h) && h > 0 ? { height: h } : {}),
            type: 'img',
            url: safeSrc,
            ...(Number.isFinite(w) && w > 0 ? { width: w } : {}),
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
        append({ children: [{ text: '' }], type: 'horizontalRule' });
        return;
      }
      if (Object.hasOwn(BLOCK_TAG_TO_TYPE, tag)) {
        if (tag === 'p' && stack.at(-1)?.tag === 'p') stack.pop();
        const parentFrame = current();
        const unsupported =
          docs &&
          ((!knownMarkKeys?.has('list') && /^(?:li|ol|ul)$/.test(tag)) ||
            (!knownMarkKeys?.has('table') && /^(?:table|tr|td|th)$/.test(tag)));
        const type =
          (tag === 'aside' && !knownMarkKeys?.has('callout')) ||
          tag === 'div' ||
          unsupported
            ? '__div__'
            : BLOCK_TAG_TO_TYPE[tag];
        const extra: Record<string, unknown> = {};
        if (knownMarkKeys?.has('bookmark') && attrs['data-bookmark']) {
          extra.bookmark = attrs['data-bookmark'];
        }
        const cell = tag === 'td' || tag === 'th';
        if (cell) {
          for (const key of ['colSpan', 'rowSpan']) {
            const v = Number(attrs[key.toLowerCase()]);
            if (Number.isInteger(v) && v > 1) {
              extra[key] = Math.min(MAX_TABLE_SPAN, v);
            }
          }
        }
        const css = parseStyleDeclarations(attrs.style);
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
        if (canNest) {
          stack.push({
            marks,
            node: el,
            tag,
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

  const normalized: Descendant[] = [];
  groupBlocks(
    flattenWrapperParagraphs(
      root.children as Descendant[],
      isInlineContentNode
    ),
    normalized,
    isInlineContentNode
  );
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
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        if (isElementNode(child) && isInlineType(child.type)) {
          rebuilt ??= children.slice(0, i);
          if (!isTextNode(rebuilt.at(-1))) rebuilt.push({ text: '' });
          rebuilt.push(child);
          if (!isTextNode(children[i + 1])) rebuilt.push({ text: '' });
        } else {
          rebuilt?.push(child);
        }
      }
      if (rebuilt) children.splice(0, children.length, ...rebuilt);
    }
  };
  for (const node of normalized) {
    finish(node, !!(schema || inlineElementTypes?.size));
  }
  return normalized.length
    ? normalized
    : [{ children: [{ text: '' }], type: 'paragraph' }];
}
