import { decodeHtmlEntities, sanitizeUrl } from './html';
import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from './html-scan';
import type { CompiledSchema } from './schema';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type TextNode,
} from './types';

const MARK_TAGS: Readonly<Record<string, string>> = {
  b: 'bold',
  code: 'code',
  em: 'italic',
  i: 'italic',
  mark: 'highlight',
  s: 'strikethrough',
  strong: 'bold',
  sub: 'subscript',
  sup: 'superscript',
  u: 'underline',
};

const BLOCK_TAG_TO_TYPE: Readonly<Record<string, string>> = {
  blockquote: 'blockquote',
  div: 'paragraph',
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  h4: 'h4',
  h5: 'h5',
  h6: 'h6',
  li: 'li',
  ol: 'numbered-list',
  p: 'paragraph',
  pre: 'codeBlock',
  table: 'table',
  td: 'td',
  th: 'th',
  tr: 'tr',
  ul: 'bulleted-list',
};

const STRUCTURAL_CONTAINER_TAGS = new Set([
  'ol',
  'table',
  'tbody',
  'tfoot',
  'thead',
  'tr',
  'ul',
]);

const INLINE_ELEMENT_TYPES = new Set(['link']);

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
    if (prop && val) map[prop] = val;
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
  if (typeof rule.tag === 'string' && rule.tag.toLowerCase() !== tag) {
    return false;
  }
  if (
    Array.isArray(rule.tags) &&
    !rule.tags.some((t) => typeof t === 'string' && t.toLowerCase() === tag)
  ) {
    return false;
  }
  if (
    Array.isArray(rule.nodeNames) &&
    !rule.nodeNames.some(
      (n) => typeof n === 'string' && n.toLowerCase() === tag
    )
  ) {
    return false;
  }
  if (
    rule.attributes &&
    typeof rule.attributes === 'object' &&
    !Array.isArray(rule.attributes)
  ) {
    for (const [attrKey, expected] of Object.entries(
      rule.attributes as Record<string, unknown>
    )) {
      const lower = attrKey.toLowerCase();
      const has = Object.hasOwn(attrs, lower);
      if (expected === true) {
        if (!has) return false;
      } else if (expected === false) {
        if (has) return false;
      } else if (typeof expected === 'string') {
        if (!has || attrs[lower] !== expected) return false;
      } else if (expected instanceof RegExp) {
        if (!has || !expected.test(attrs[lower])) return false;
      } else if (
        Array.isArray(expected) &&
        (!has || !expected.includes(attrs[lower]))
      ) {
        return false;
      }
    }
  }
  const styleRule = rule.styles ?? rule.style;
  if (styleRule && typeof styleRule === 'object' && !Array.isArray(styleRule)) {
    for (const [propKey, expected] of Object.entries(
      styleRule as Record<string, unknown>
    )) {
      const cssProp = propKey
        .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
        .toLowerCase();
      const val = styleMap[cssProp];
      if (expected === true) {
        if (!val) return false;
      } else if (expected === false) {
        if (val) return false;
      } else if (typeof expected === 'string') {
        if (val !== expected) return false;
      } else if (expected instanceof RegExp && (!val || !expected.test(val))) {
        return false;
      }
    }
  }
  if (Array.isArray(rule.classes) && rule.classes.length > 0) {
    const classSet = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    for (const cls of rule.classes) {
      if (typeof cls === 'string' && !classSet.has(cls)) return false;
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
  if (Array.isArray(codec.match)) {
    return codec.match.some(
      (rule) =>
        Boolean(rule) &&
        typeof rule === 'object' &&
        matchesSingleHtmlRule(rule, tag, attrs, styleMap)
    );
  }
  if (codec.match && typeof codec.match === 'object') {
    return matchesSingleHtmlRule(
      codec.match as Record<string, unknown>,
      tag,
      attrs,
      styleMap
    );
  }
  if (typeof codec.tag === 'string') {
    return codec.tag.toLowerCase() === tag;
  }
  return false;
}

function extractInlineStyleMarkEntries(
  style: string,
  knownMarkKeys?: ReadonlySet<string>
): Array<readonly [string, unknown]> {
  const entries: Array<readonly [string, unknown]> = [];
  if (/font-weight\s*:\s*(?:bold|[6-9]\d\d)/i.test(style)) {
    entries.push(['bold', true]);
  }
  if (/font-style\s*:\s*italic/i.test(style)) {
    entries.push(['italic', true]);
  }
  if (/text-decoration[^;]*underline/i.test(style)) {
    entries.push(['underline', true]);
  }
  if (/text-decoration[^;]*line-through/i.test(style)) {
    entries.push(['strikethrough', true]);
  }
  if (knownMarkKeys && knownMarkKeys.size > 0) {
    const styleMap = parseStyleDeclarations(style);
    if (knownMarkKeys.has('fontSize') && styleMap['font-size']) {
      entries.push(['fontSize', styleMap['font-size']]);
    }
    if (knownMarkKeys.has('color') && styleMap.color) {
      entries.push(['color', styleMap.color]);
    }
    if (knownMarkKeys.has('backgroundColor') && styleMap['background-color']) {
      entries.push(['backgroundColor', styleMap['background-color']]);
    }
    if (knownMarkKeys.has('fontFamily') && styleMap['font-family']) {
      entries.push(['fontFamily', styleMap['font-family']]);
    }
  }
  return entries;
}

function isInlineContentNode(
  node: Descendant,
  inlineElementTypes?: ReadonlySet<string>,
  schema?: CompiledSchema
): boolean {
  return (
    isTextNode(node) ||
    INLINE_ELEMENT_TYPES.has(node.type) ||
    Boolean(inlineElementTypes?.has(node.type)) ||
    Boolean(schema?.isInline(node.type))
  );
}

function isWhitespaceOnlyText(node: Descendant): boolean {
  return isTextNode(node) && /^\s+$/.test(node.text);
}

/**
 * Unwraps `paragraph` wrappers created from `<div>` when they contain block children,
 * so `<div><p>A</p><p>B</p></div>` produces sibling paragraphs instead of nested `<p>`.
 */
function flattenWrapperParagraphs(
  nodes: Descendant[],
  inlineElementTypes?: ReadonlySet<string>,
  schema?: CompiledSchema
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (!isElementNode(node)) {
      out.push(node);
      continue;
    }
    const normalizedChildren = flattenWrapperParagraphs(
      node.children as Descendant[],
      inlineElementTypes,
      schema
    );
    const hasBlockChild = normalizedChildren.some(
      (c) => !isInlineContentNode(c, inlineElementTypes, schema)
    );
    if (
      (node.type === 'paragraph' || node.type === '__div__') &&
      hasBlockChild
    ) {
      let inlineRun: Descendant[] = [];
      const flushInlineRun = () => {
        if (inlineRun.length === 0) return;
        if (!inlineRun.every(isWhitespaceOnlyText)) {
          out.push({ children: inlineRun, type: 'paragraph' });
        }
        inlineRun = [];
      };
      for (const child of normalizedChildren) {
        if (isInlineContentNode(child, inlineElementTypes, schema)) {
          inlineRun.push(child);
        } else {
          flushInlineRun();
          out.push(child);
        }
      }
      flushInlineRun();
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
function normalizeTopLevelBlocks(
  nodes: Descendant[],
  inlineElementTypes?: ReadonlySet<string>,
  schema?: CompiledSchema
): Descendant[] {
  const out: Descendant[] = [];
  let inlineRun: Descendant[] = [];
  let cellRun: ElementNode[] = [];
  let rowRun: ElementNode[] = [];
  let liRun: ElementNode[] = [];

  const flushInline = () => {
    if (inlineRun.length === 0) return;
    if (!inlineRun.every(isWhitespaceOnlyText)) {
      out.push({ children: inlineRun, type: 'paragraph' });
    }
    inlineRun = [];
  };

  const flushCells = () => {
    if (cellRun.length === 0) return;
    rowRun.push({ children: cellRun, type: 'tr' });
    cellRun = [];
  };

  const flushRows = () => {
    flushCells();
    if (rowRun.length === 0) return;
    out.push({ children: rowRun, type: 'table' });
    rowRun = [];
  };

  const flushLis = () => {
    if (liRun.length === 0) return;
    out.push({ children: liRun, type: 'bulleted-list' });
    liRun = [];
  };

  for (const node of nodes) {
    if (
      !isElementNode(node) ||
      isInlineContentNode(node, inlineElementTypes, schema)
    ) {
      if (
        (rowRun.length > 0 || cellRun.length > 0 || liRun.length > 0) &&
        isWhitespaceOnlyText(node)
      ) {
        continue;
      }
      flushRows();
      flushLis();
      inlineRun.push(node);
      continue;
    }

    flushInline();
    if (node.type === 'td' || node.type === 'th') {
      flushLis();
      cellRun.push(node);
    } else if (node.type === 'tr') {
      flushLis();
      flushCells();
      rowRun.push(node);
    } else if (node.type === 'li') {
      flushRows();
      liRun.push(node);
    } else {
      flushRows();
      flushLis();
      out.push(node);
    }
  }

  flushInline();
  flushRows();
  flushLis();
  return out;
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
  }> = [{ node: root, tag: '__root__' }];

  const markCodecs: Array<readonly [string, HtmlCodecDescriptor]> = [];
  const elementCodecs: Array<readonly [string, HtmlCodecDescriptor]> = [];
  if (options?.htmlCodecs) {
    for (const [key, raw] of options.htmlCodecs) {
      if (!raw || typeof raw !== 'object') continue;
      const desc = raw as HtmlCodecDescriptor;
      if (
        typeof desc.decode !== 'function' &&
        typeof desc.deserialize !== 'function'
      ) {
        continue;
      }
      if (desc.__isMark) {
        markCodecs.push([desc.__key ?? key, desc]);
      } else {
        elementCodecs.push([desc.__key ?? key, desc]);
      }
    }
  }
  const knownMarkKeys = options?.knownMarkKeys;
  const schema = options?.schema;
  const inlineElementTypes = options?.inlineElementTypes;
  const voidElementTypes = options?.voidElementTypes;
  const allowImages = options?.allowImages !== false;
  const isInlineType = (type: string): boolean =>
    Boolean(inlineElementTypes?.has(type)) || schema?.isInline(type) === true;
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

  const activeMarks: Record<string, unknown> = {};
  const markStack: string[] = [];
  const markTagAppliedStack: Array<string | null> = [];
  const spanFrameKinds: Array<'element' | 'style'> = [];
  const spanStyleMarksStack: Array<{
    readonly appleSpace?: {
      childCount: number;
      leaf: TextNode | null;
      parent: ElementNode;
      parentChildIndex: number;
    };
    readonly entries: Array<{
      readonly hadPrev: boolean;
      readonly key: string;
      readonly prev: unknown;
      readonly pushed?: boolean;
    }>;
  }> = [];
  const codecMarkFrameStack: Array<{
    readonly entries: Array<{
      readonly hadPrev: boolean;
      readonly key: string;
      readonly prev: unknown;
    }>;
    readonly tag: string;
  }> = [];
  let iframeDepth = 0;
  let mediaDepth = 0;
  let voidCodecDepth = 0;
  let voidCodecTag: string | null = null;
  let collapseNextLeadingSpace = false;
  let activeMediaTag: 'audio' | 'video' | null = null;
  let activeMediaPushed = false;
  const figureMetaByNode = new WeakMap<
    ElementNode,
    {
      readonly provider?: string;
      readonly sourceUrl?: string;
      readonly width?: number | string;
    }
  >();

  const restoreMarkEntries = (
    entries: ReadonlyArray<{
      readonly hadPrev: boolean;
      readonly key: string;
      readonly prev: unknown;
    }>
  ) => {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry.hadPrev) activeMarks[entry.key] = entry.prev;
      else delete activeMarks[entry.key];
    }
  };

  const pushText = (raw: string) => {
    if (iframeDepth > 0 || mediaDepth > 0 || voidCodecDepth > 0) return;
    let text = decodeHtmlEntities(raw);
    if (text.length === 0) return;
    const top = stack.at(-1);
    if (!top) return;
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
        if (!prev || !isInlineContentNode(prev, inlineElementTypes, schema)) {
          return;
        }
      }
    }
    if (top.node.type === '__skip__') return;
    const leaf: TextNode = { ...activeMarks, text };
    const children = top.node.children as Descendant[];
    const parentChildIndex = children.length;
    children.push(leaf);
    const activeSpan = spanStyleMarksStack.at(-1);
    if (activeSpan?.appleSpace && activeSpan.appleSpace.parent === top.node) {
      activeSpan.appleSpace.childCount += 1;
      if (activeSpan.appleSpace.childCount === 1) {
        activeSpan.appleSpace.leaf = leaf;
        activeSpan.appleSpace.parentChildIndex = parentChildIndex;
      } else {
        activeSpan.appleSpace.leaf = null;
      }
    }
  };

  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose, hasTrailingSlash) => {
      if (voidCodecDepth > 0) {
        if (tag === voidCodecTag) {
          if (isClose) {
            voidCodecDepth -= 1;
            if (voidCodecDepth === 0) {
              if (tag === 'span') {
                spanFrameKinds.pop();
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
      if (!isClose) {
        const activeSpan = spanStyleMarksStack.at(-1);
        if (activeSpan?.appleSpace) {
          activeSpan.appleSpace.childCount += 1;
          activeSpan.appleSpace.leaf = null;
        }
      }
      if (tag === 'iframe') {
        if (isClose) {
          iframeDepth = Math.max(0, iframeDepth - 1);
          return;
        }
        if (iframeDepth === 0) {
          const iframeAttrs = parseHtmlAttrs(rawAttrs);
          const safeSrc = iframeAttrs.src ? sanitizeUrl(iframeAttrs.src) : null;
          if (safeSrc) {
            const parentFrame = stack.at(-1);
            if (parentFrame) {
              (parentFrame.node.children as Descendant[]).push({
                children: [{ text: '' }],
                type: 'mediaEmbed',
                url: safeSrc,
              });
            }
            if (!isMediaSelfClose) iframeDepth += 1;
          }
        } else if (!isMediaSelfClose) {
          iframeDepth += 1;
        }
        return;
      }
      if (iframeDepth > 0) return;

      if (tag === 'video' || tag === 'audio') {
        if (isClose) {
          mediaDepth = Math.max(0, mediaDepth - 1);
          if (mediaDepth === 0) {
            activeMediaTag = null;
            activeMediaPushed = false;
          }
          return;
        }
        if (mediaDepth === 0) {
          activeMediaTag = tag;
          activeMediaPushed = false;
          const mediaAttrs = parseHtmlAttrs(rawAttrs);
          const safeSrc = mediaAttrs.src ? sanitizeUrl(mediaAttrs.src) : null;
          if (safeSrc) {
            const parentFrame = stack.at(-1);
            if (parentFrame) {
              (parentFrame.node.children as Descendant[]).push({
                children: [{ text: '' }],
                type: tag,
                url: safeSrc,
              });
              activeMediaPushed = true;
            }
          }
        }
        if (isMediaSelfClose) {
          if (mediaDepth === 0) {
            activeMediaTag = null;
            activeMediaPushed = false;
          }
        } else {
          mediaDepth += 1;
        }
        return;
      }
      if (mediaDepth > 0) {
        if (
          !isClose &&
          tag === 'source' &&
          mediaDepth === 1 &&
          activeMediaTag !== null &&
          !activeMediaPushed
        ) {
          const sourceAttrs = parseHtmlAttrs(rawAttrs);
          const safeSrc = sourceAttrs.src ? sanitizeUrl(sourceAttrs.src) : null;
          if (safeSrc) {
            const parentFrame = stack.at(-1);
            if (parentFrame) {
              (parentFrame.node.children as Descendant[]).push({
                children: [{ text: '' }],
                type: activeMediaTag,
                url: safeSrc,
              });
              activeMediaPushed = true;
            }
          }
        }
        return;
      }

      if (
        isClose &&
        codecMarkFrameStack.length > 0 &&
        codecMarkFrameStack.at(-1)?.tag === tag
      ) {
        const frame = codecMarkFrameStack.pop();
        if (frame) restoreMarkEntries(frame.entries);
        return;
      }

      if (!isClose && markCodecs.length > 0) {
        const attrs = rawAttrs.length > 0 ? parseHtmlAttrs(rawAttrs) : {};
        const styleMap = attrs.style ? parseStyleDeclarations(attrs.style) : {};
        const appliedEntries: Array<{
          readonly hadPrev: boolean;
          readonly key: string;
          readonly prev: unknown;
        }> = [];
        let synthEl: Record<string, unknown> | null = null;
        for (const [markKey, codec] of markCodecs) {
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
          if (decoded !== undefined && decoded !== null && decoded !== false) {
            appliedEntries.push({
              hadPrev: Object.hasOwn(activeMarks, markKey),
              key: markKey,
              prev: activeMarks[markKey],
            });
            activeMarks[markKey] = decoded;
          }
        }
        if (appliedEntries.length > 0) {
          if (!isSelfClose) {
            codecMarkFrameStack.push({ entries: appliedEntries, tag });
          } else {
            restoreMarkEntries(appliedEntries);
          }
          return;
        }
      }

      if (Object.hasOwn(MARK_TAGS, tag)) {
        if (isSelfClose) return;
        const markName = MARK_TAGS[tag];
        if (isClose) {
          const applied = markTagAppliedStack.pop();
          const targetMark = applied === undefined ? markName : applied;
          if (targetMark !== null) {
            const lastIdx = markStack.lastIndexOf(targetMark);
            if (lastIdx !== -1) markStack.splice(lastIdx, 1);
            if (!markStack.includes(targetMark)) delete activeMarks[targetMark];
          }
        } else {
          // Ignore Google Docs `<b style="font-weight:normal">` document wrapper
          if (tag === 'b' && rawAttrs.length > 0) {
            const bAttrs = parseHtmlAttrs(rawAttrs);
            if (
              bAttrs.style &&
              /font-weight\s*:\s*(?:normal|[1-4]\d\d)\b/i.test(bAttrs.style)
            ) {
              markTagAppliedStack.push(null);
              return;
            }
          }
          // Do not attach inline `code` mark to text inside `<pre><code>` code blocks.
          if (tag === 'code' && stack.some((f) => f.tag === 'pre')) {
            markTagAppliedStack.push(null);
            return;
          }
          markTagAppliedStack.push(markName);
          markStack.push(markName);
          activeMarks[markName] = true;
        }
        return;
      }

      if (!isClose && elementCodecs.length > 0 && tag === 'span') {
        const spanCodecAttrs =
          rawAttrs.length > 0 ? parseHtmlAttrs(rawAttrs) : {};
        const styleMap = spanCodecAttrs.style
          ? parseStyleDeclarations(spanCodecAttrs.style)
          : {};
        let synthEl: Record<string, unknown> | null = null;
        for (const [elType, codec] of elementCodecs) {
          if (!matchesHtmlCodec(codec, tag, spanCodecAttrs, styleMap)) continue;
          synthEl ??= createSyntheticElement(tag, spanCodecAttrs, styleMap);
          let decoded: unknown;
          try {
            decoded = codec.decode
              ? codec.decode({
                  attrs: spanCodecAttrs,
                  attributes: spanCodecAttrs,
                  element: synthEl,
                  html,
                  preserve: () => {},
                  tag,
                })
              : codec.deserialize?.(synthEl, { html, tag });
          } catch {
            decoded = undefined;
          }
          if (
            decoded &&
            typeof decoded === 'object' &&
            !Array.isArray(decoded)
          ) {
            const parentFrame = stack.at(-1);
            if (!parentFrame) return;
            collapseNextLeadingSpace = false;
            const decodedRec = decoded as Record<string, unknown>;
            const resolvedType =
              typeof decodedRec.type === 'string' && decodedRec.type.length > 0
                ? decodedRec.type
                : elType;
            const el: ElementNode = {
              ...decodedRec,
              children: Array.isArray(decodedRec.children)
                ? (decodedRec.children as Descendant[])
                : [],
              type: resolvedType,
            };
            (parentFrame.node.children as Descendant[]).push(el);
            if (!isSelfClose) {
              spanFrameKinds.push('element');
              if (isVoidCodecTarget(resolvedType, decodedRec)) {
                voidCodecDepth = 1;
                voidCodecTag = tag;
              } else if (stack.length < MAX_NESTING_DEPTH) {
                stack.push({ node: el, tag });
              }
            }
            return;
          }
        }
      }

      if (tag === 'span') {
        if (isClose) {
          const kind = spanFrameKinds.pop();
          if (kind === 'element') {
            for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
              if (stack[idx].tag === 'span') {
                stack.length = idx;
                break;
              }
            }
            return;
          }
          const popped = spanStyleMarksStack.pop();
          if (popped) {
            if (
              popped.appleSpace &&
              popped.appleSpace.childCount === 1 &&
              popped.appleSpace.leaf?.text === '\u00A0'
            ) {
              const { leaf, parent, parentChildIndex } = popped.appleSpace;
              const children = parent.children as Descendant[];
              if (children[parentChildIndex] === leaf) {
                children[parentChildIndex] = { ...leaf, text: ' ' };
              }
            }
            for (let i = popped.entries.length - 1; i >= 0; i -= 1) {
              const entry = popped.entries[i];
              if (entry.pushed) {
                const lastIdx = markStack.lastIndexOf(entry.key);
                if (lastIdx !== -1) markStack.splice(lastIdx, 1);
              }
              if (entry.hadPrev) {
                activeMarks[entry.key] = entry.prev;
              } else if (!entry.pushed || !markStack.includes(entry.key)) {
                delete activeMarks[entry.key];
              }
            }
          }
        } else if (!isSelfClose) {
          const spanAttrs = parseHtmlAttrs(rawAttrs);
          const isAppleSpace = Boolean(
            Object.keys(spanAttrs).length === 0 ||
            (spanAttrs.class &&
              spanAttrs.class.split(/\s+/).includes('Apple-converted-space'))
          );
          const styleEntries = spanAttrs.style
            ? extractInlineStyleMarkEntries(spanAttrs.style, knownMarkKeys)
            : [];
          const fw =
            spanAttrs.style && /font-weight/i.test(spanAttrs.style)
              ? parseStyleDeclarations(spanAttrs.style)['font-weight']
              : undefined;
          const clearsBold = Boolean(
            fw && /^(?:normal|[1-4]\d\d)(?:\s*!important)?$/i.test(fw.trim())
          );
          const entries: Array<{
            readonly hadPrev: boolean;
            readonly key: string;
            readonly prev: unknown;
            readonly pushed?: boolean;
          }> = [];
          for (const [markKey, markVal] of styleEntries) {
            if (clearsBold && markKey === 'bold') continue;
            const pushed = markVal === true;
            entries.push({
              hadPrev: Object.hasOwn(activeMarks, markKey),
              key: markKey,
              prev: activeMarks[markKey],
              pushed,
            });
            if (pushed) markStack.push(markKey);
            activeMarks[markKey] = markVal;
          }
          if (clearsBold) {
            entries.push({
              hadPrev: Object.hasOwn(activeMarks, 'bold'),
              key: 'bold',
              prev: activeMarks.bold,
              pushed: false,
            });
            delete activeMarks.bold;
          }
          const parentFrame = stack.at(-1);
          spanFrameKinds.push('style');
          spanStyleMarksStack.push({
            ...(isAppleSpace && parentFrame
              ? {
                  appleSpace: {
                    childCount: 0,
                    leaf: null,
                    parent: parentFrame.node,
                    parentChildIndex: -1,
                  },
                }
              : {}),
            entries,
          });
        }
        return;
      }

      if (tag === 'figure') {
        if (isClose) {
          let figIdx = -1;
          for (let i = stack.length - 1; i >= 0; i -= 1) {
            if (stack[i].tag === 'figure') {
              figIdx = i;
              break;
            }
          }
          if (figIdx > 0) {
            const figFrame = stack[figIdx];
            stack.length = figIdx;
            const parentFrame = stack.at(-1);
            if (parentFrame) {
              const figMeta = figureMetaByNode.get(figFrame.node);
              const figChildren = figFrame.node.children as Descendant[];
              let imgNode: ElementNode | null = null;
              let embedNode: ElementNode | null = null;
              let captionChildren: Descendant[] = [];
              const otherChildren: Descendant[] = [];
              for (const child of figChildren) {
                if (
                  isElementNode(child) &&
                  (child.type === 'img' || child.type === 'image') &&
                  !imgNode
                ) {
                  imgNode = child;
                } else if (
                  isElementNode(child) &&
                  child.type === 'mediaEmbed' &&
                  !embedNode
                ) {
                  embedNode = child;
                } else if (
                  isElementNode(child) &&
                  child.type === '__figcaption__'
                ) {
                  captionChildren = child.children as Descendant[];
                } else {
                  otherChildren.push(child);
                }
              }
              const targetMedia = imgNode ?? embedNode;
              if (targetMedia) {
                const updated: Record<string, unknown> = {
                  ...targetMedia,
                  children:
                    captionChildren.length > 0
                      ? captionChildren
                      : [{ text: '' }],
                };
                if (
                  figMeta?.width !== undefined &&
                  updated.width === undefined
                ) {
                  updated.width = figMeta.width;
                }
                if (
                  embedNode &&
                  targetMedia === embedNode &&
                  figMeta?.provider &&
                  updated.provider === undefined
                ) {
                  updated.provider = figMeta.provider;
                }
                if (
                  embedNode &&
                  targetMedia === embedNode &&
                  figMeta?.sourceUrl &&
                  updated.sourceUrl === undefined
                ) {
                  updated.sourceUrl = figMeta.sourceUrl;
                }
                (parentFrame.node.children as Descendant[]).push(
                  updated as unknown as ElementNode
                );
              } else {
                for (const other of otherChildren) {
                  (parentFrame.node.children as Descendant[]).push(other);
                }
                if (captionChildren.length > 0) {
                  (parentFrame.node.children as Descendant[]).push({
                    children: captionChildren,
                    type: 'paragraph',
                  });
                }
              }
            }
          }
          return;
        }
        const figAttrs = rawAttrs.length > 0 ? parseHtmlAttrs(rawAttrs) : {};
        const figStyle = figAttrs.style
          ? parseStyleDeclarations(figAttrs.style)
          : {};
        let figWidth: number | string | undefined;
        if (typeof figStyle.width === 'string') {
          const rawW = figStyle.width.trim();
          const pxMatch = /^(\d+(?:\.\d+)?)px$/i.exec(rawW);
          if (pxMatch) figWidth = Number(pxMatch[1]);
          else if (/^\d+(?:\.\d+)?%$/.test(rawW)) figWidth = rawW;
        }
        const rawSourceUrl = figAttrs['data-editor-html-media-source-url'];
        const safeSourceUrl = rawSourceUrl ? sanitizeUrl(rawSourceUrl) : null;
        const figNode: ElementNode = { children: [], type: '__figure__' };
        figureMetaByNode.set(figNode, {
          ...(figAttrs['data-editor-html-media-provider']
            ? { provider: figAttrs['data-editor-html-media-provider'] }
            : {}),
          ...(safeSourceUrl ? { sourceUrl: safeSourceUrl } : {}),
          ...(figWidth !== undefined ? { width: figWidth } : {}),
        });
        if (!isSelfClose && stack.length < MAX_NESTING_DEPTH) {
          stack.push({ node: figNode, tag: 'figure' });
        }
        return;
      }

      if (tag === 'figcaption') {
        if (isClose) {
          let capIdx = -1;
          for (let i = stack.length - 1; i >= 0; i -= 1) {
            if (stack[i].tag === 'figcaption') {
              capIdx = i;
              break;
            }
          }
          if (capIdx > 0) {
            stack.length = capIdx;
          }
          return;
        }
        const parentFrame = stack.at(-1);
        if (!parentFrame) return;
        const capNode: ElementNode = { children: [], type: '__figcaption__' };
        (parentFrame.node.children as Descendant[]).push(capNode);
        if (!isSelfClose && stack.length < MAX_NESTING_DEPTH) {
          stack.push({ node: capNode, tag: 'figcaption' });
        }
        return;
      }

      if (isClose) {
        for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
          if (stack[idx].tag === tag) {
            stack.length = idx;
            break;
          }
        }
        return;
      }

      if (tag === 'br') {
        pushText('\n');
        return;
      }

      const attrs = parseHtmlAttrs(rawAttrs);

      if (elementCodecs.length > 0) {
        const styleMap = attrs.style ? parseStyleDeclarations(attrs.style) : {};
        let synthEl: Record<string, unknown> | null = null;
        for (const [elType, codec] of elementCodecs) {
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
          if (
            decoded &&
            typeof decoded === 'object' &&
            !Array.isArray(decoded)
          ) {
            const parentFrame = stack.at(-1);
            if (!parentFrame) return;
            collapseNextLeadingSpace = false;
            const decodedRec = decoded as Record<string, unknown>;
            const resolvedType =
              typeof decodedRec.type === 'string' && decodedRec.type.length > 0
                ? decodedRec.type
                : elType;
            const el: ElementNode = {
              ...decodedRec,
              children: Array.isArray(decodedRec.children)
                ? (decodedRec.children as Descendant[])
                : [],
              type: resolvedType,
            };
            (parentFrame.node.children as Descendant[]).push(el);
            if (!isSelfClose) {
              if (isVoidCodecTarget(resolvedType, decodedRec)) {
                voidCodecDepth = 1;
                voidCodecTag = tag;
              } else if (stack.length < MAX_NESTING_DEPTH) {
                stack.push({ node: el, tag });
              }
            }
            return;
          }
        }
      }

      if (tag === 'img') {
        if (!allowImages) {
          const parentFrame = stack.at(-1);
          const prev = parentFrame?.node.children.at(-1);
          if (prev && isTextNode(prev) && /[ \t]$/.test(prev.text)) {
            collapseNextLeadingSpace = true;
          }
          return;
        }
        collapseNextLeadingSpace = false;
        const rawSrc = typeof attrs.src === 'string' ? attrs.src.trim() : '';
        const safeSrc = rawSrc
          ? (sanitizeUrl(rawSrc) ??
            (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i.test(
              rawSrc
            )
              ? rawSrc
              : null))
          : null;
        if (safeSrc) {
          const parentFrame = stack.at(-1);
          if (parentFrame) {
            const widthNum = Number(attrs.width);
            const heightNum = Number(attrs.height);
            (parentFrame.node.children as Descendant[]).push({
              ...(typeof attrs.alt === 'string' && attrs.alt.length > 0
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
        }
        return;
      }

      if (tag === 'iframe') {
        const safeSrc = attrs.src ? sanitizeUrl(attrs.src) : null;
        if (safeSrc) {
          const parentFrame = stack.at(-1);
          if (parentFrame) {
            (parentFrame.node.children as Descendant[]).push({
              children: [{ text: '' }],
              type: 'mediaEmbed',
              url: safeSrc,
            });
          }
        }
        return;
      }

      if (tag === 'a') {
        const safeHref = attrs.href ? sanitizeUrl(attrs.href) : null;
        const safeTarget =
          typeof attrs.target === 'string' &&
          SAFE_LINK_TARGETS.has(attrs.target)
            ? attrs.target
            : undefined;
        const linkEl: ElementNode = {
          children: [],
          ...(safeTarget ? { target: safeTarget } : {}),
          type: 'link',
          ...(safeHref ? { url: safeHref } : {}),
        };
        const parentFrame = stack.at(-1);
        if (!parentFrame) return;
        (parentFrame.node.children as Descendant[]).push(linkEl);
        if (!isSelfClose && stack.length < MAX_NESTING_DEPTH) {
          stack.push({ node: linkEl, tag });
        }
        return;
      }

      if (tag === 'hr') {
        const parentFrame = stack.at(-1);
        if (!parentFrame) return;
        (parentFrame.node.children as Descendant[]).push({
          children: [{ text: '' }],
          type: 'horizontalRule',
        });
        return;
      }

      if (Object.hasOwn(BLOCK_TAG_TO_TYPE, tag)) {
        if (tag === 'p' && stack.at(-1)?.tag === 'p') {
          stack.pop();
        }
        const parentFrame = stack.at(-1);
        if (!parentFrame) return;
        const type = tag === 'div' ? '__div__' : BLOCK_TAG_TO_TYPE[tag];
        const extra: Record<string, unknown> = {};
        if (tag === 'td' || tag === 'th') {
          const cs = Number(attrs.colspan);
          const rs = Number(attrs.rowspan);
          if (Number.isInteger(cs) && cs > 1) {
            extra.colSpan = Math.min(MAX_TABLE_SPAN, cs);
          }
          if (Number.isInteger(rs) && rs > 1) {
            extra.rowSpan = Math.min(MAX_TABLE_SPAN, rs);
          }
        }
        const el: ElementNode = { children: [], type, ...extra };
        (parentFrame.node.children as Descendant[]).push(el);
        if (!isSelfClose && stack.length < MAX_NESTING_DEPTH) {
          stack.push({ node: el, tag });
        }
      }
    },
    onText: pushText,
    skipRawTags: PARSE_SKIP_RAW_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  const flattened = flattenWrapperParagraphs(
    root.children as Descendant[],
    inlineElementTypes,
    schema
  );
  const normalized = normalizeTopLevelBlocks(
    flattened,
    inlineElementTypes,
    schema
  );

  if (schema || (inlineElementTypes && inlineElementTypes.size > 0)) {
    const ensureInlineBoundaries = (node: ElementNode): void => {
      if (isVoidType(node.type)) return;
      const ch = node.children as Descendant[];
      for (const c of ch) {
        if (isElementNode(c)) ensureInlineBoundaries(c);
      }
      let hasInline = false;
      for (const c of ch) {
        if (isElementNode(c) && isInlineType(c.type)) {
          hasInline = true;
          break;
        }
      }
      if (!hasInline) return;
      const rebuilt: Descendant[] = [];
      for (let i = 0; i < ch.length; i += 1) {
        const c = ch[i];
        if (isElementNode(c) && isInlineType(c.type)) {
          if (rebuilt.length === 0 || !isTextNode(rebuilt.at(-1))) {
            rebuilt.push({ text: '' });
          }
          rebuilt.push(c);
          if (i + 1 >= ch.length || !isTextNode(ch[i + 1])) {
            rebuilt.push({ text: '' });
          }
        } else {
          rebuilt.push(c);
        }
      }
      ch.splice(0, ch.length, ...rebuilt);
    };
    for (const top of normalized) {
      if (isElementNode(top)) ensureInlineBoundaries(top);
    }
  }

  const workStack: Array<{ node: ElementNode; visited: boolean }> = [];
  for (const top of normalized) {
    if (isElementNode(top)) workStack.push({ node: top, visited: false });
  }
  while (workStack.length > 0) {
    const item = workStack.pop();
    if (!item) break;
    if (!item.visited) {
      workStack.push({ node: item.node, visited: true });
      for (const child of item.node.children) {
        if (isElementNode(child)) {
          workStack.push({ node: child, visited: false });
        }
      }
    } else if (item.node.children.length === 0) {
      (item.node.children as Descendant[]).push({ text: '' });
    }
  }

  if (normalized.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  return normalized;
}
