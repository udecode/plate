import { isObj, isString } from '../core/plugin-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type TextNode,
} from '../core/types';
import { decodeHtmlEntities, sanitizeUrl } from './core-html';
import { canvasWhite, htmlInlineMarks } from './html-inline-style';
import {
  BLOCK_TAG_TO_TYPE,
  type CompileHtmlOptions,
  decodeHtmlCodecs,
  finalizeCompiledNodes,
  flattenWrapperParagraphs,
  groupBlocks,
  type HtmlCodecDescriptor,
  type InlineCheck,
  MARK_TAGS,
  MAX_NESTING_DEPTH,
  MAX_TABLE_SPAN,
  PARSE_SKIP_RAW_TAGS,
  parseStyleDeclarations,
  SAFE_LINK_TARGETS,
  STRUCTURAL_CONTAINER_TAGS,
} from './html-parse.rules.internal';
import { parseHtmlAttrs, scanHtmlTokens, VOID_HTML_TAGS } from './html-scan';

export {
  type CompileHtmlOptions,
  matchesSingleHtmlRule,
  parseStyleDeclarations,
} from './html-parse.rules.internal';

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
        decodeHtmlCodecs(
          markCodecs,
          html,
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
        decodeHtmlCodecs(elementCodecs, html, tag, attrs, (elType, decoded) => {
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
  return finalizeCompiledNodes(
    normalized,
    isInlineType,
    isVoidType,
    !!(schema || inlineElementTypes?.size)
  );
}
