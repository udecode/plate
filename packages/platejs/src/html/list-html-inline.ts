import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  sameValue,
} from '../core';
import { sanitizeUrl } from '../core/render-spec';
import { htmlInlineMarks } from './html-inline-style';
import {
  type BaseHtmlCodecDescriptor,
  createSyntheticHtmlAstElement,
  findFirstAstElementByTag,
  HTML_MARK_TAGS,
  type HtmlAstElement,
  type HtmlAstNode,
  isTodoCheckboxAst,
  isWhitespaceAst,
  matchesBaseHtmlCodec,
  parseCssWidthValue,
  parseHtmlStyleDeclarations,
  parseSafeIntAttr,
  parseSafePositiveNumber,
  SAFE_HTML_LINK_TARGETS,
  sanitizeImageHtmlSrc,
} from './list-html-ast';
import { resolveIndentOptions } from './list-shared';

const VALID_TEXT_ALIGNS = new Set([
  'center',
  'end',
  'justify',
  'left',
  'right',
  'start',
]);

export function createBlockStyleExtractor(
  knownMarkKeys: ReadonlySet<string>,
  indentOptions: unknown
): (el: HtmlAstElement, includeIndent?: boolean) => Record<string, unknown> {
  const hasAlignPlugin =
    knownMarkKeys.has('textAlign') || knownMarkKeys.has('align');
  const hasLineHeightPlugin = knownMarkKeys.has('lineHeight');
  const hasIndentPlugin = knownMarkKeys.has('indent');
  const {
    indentMax,
    offset: indentOffset,
    unit: indentUnit,
  } = resolveIndentOptions(indentOptions);
  const cssLength = (value?: string) => {
    const m = value?.trim().match(/^(-?\d*\.?\d+)(px|em|rem|pt|in|cm|mm)?$/i);
    if (!m) return 0;
    const px: Record<string, number> = {
      cm: 96 / 2.54,
      em: 16,
      in: 96,
      mm: 96 / 25.4,
      pt: 96 / 72,
      px: 1,
      rem: 16,
    };
    const amount =
      (Number(m[1]) * (px[m[2]?.toLowerCase() ?? 'px'] ?? 1)) /
      (px[indentUnit] ?? 1);
    return Number.isFinite(amount) ? amount : 0;
  };
  return (
    el: HtmlAstElement,
    includeIndent = true
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const styleMap = parseHtmlStyleDeclarations(el.attrs.style);
    if (hasAlignPlugin) {
      const rawAlign = styleMap['text-align']?.trim().toLowerCase();
      if (rawAlign && VALID_TEXT_ALIGNS.has(rawAlign)) {
        out.textAlign = rawAlign;
      }
    }
    if (hasLineHeightPlugin) {
      const rawLh = styleMap['line-height']?.trim();
      if (rawLh) {
        const pct = /^(\d+(?:\.\d+)?)%$/.exec(rawLh);
        const parsedLh = pct
          ? Math.round(Number(pct[1])) / 100
          : /^\d+(?:\.\d+)?$/.test(rawLh)
            ? Number(rawLh)
            : Number.NaN;
        if (Number.isFinite(parsedLh) && parsedLh > 0) {
          out.lineHeight = parsedLh;
        }
      }
    }
    if (includeIndent && hasIndentPlugin) {
      const rtl = el.attrs.dir?.toLowerCase() === 'rtl';
      const margin =
        cssLength(styleMap['margin-inline-start']) ||
        cssLength(styleMap[rtl ? 'margin-right' : 'margin-left']);
      const end =
        cssLength(styleMap['margin-inline-end']) ||
        cssLength(styleMap[rtl ? 'margin-left' : 'margin-right']);
      const line = cssLength(styleMap['text-indent']);
      const start = Number(el.attrs['data-editor-html-indent-start']);
      const level =
        parseSafeIntAttr(
          el.attrs['data-editor-html-indent'] ?? el.attrs['data-indent']
        ) ?? Math.round(margin / indentOffset);
      if (Number.isFinite(start) && start > 0) out.indentStart = start;
      else if (Number.isSafeInteger(level) && level > 0 && indentMax > 0) {
        out.indent = Math.min(level, indentMax);
      }
      if (end > 0) out.indentEnd = end;
      if (line) out.firstLineIndent = line;
    }
    return out;
  };
}

export interface ListHtmlInlineHelpers {
  readonly applyInlineStyleMarks: (
    base: Record<string, unknown>,
    style?: string,
    heading?: number
  ) => Record<string, unknown>;
  readonly decodeFigureBlock: (node: HtmlAstElement) => ElementNode | null;
  readonly decodeInline: (
    nodes: readonly HtmlAstNode[],
    marks: Record<string, unknown>,
    inCodeBlock?: boolean,
    heading?: number
  ) => Descendant[];
  readonly decodeMatchedMarkCodecs: (
    n: HtmlAstElement
  ) => Record<string, unknown> | null;
  readonly findSingleListWrapper: (
    nodes: readonly HtmlAstNode[]
  ) => HtmlAstElement | null;
  readonly hasBlockDescendant: (node: HtmlAstNode) => boolean;
  readonly isInlineAstElement: (n: HtmlAstElement) => boolean;
  readonly matchesAnyMarkCodec: (n: HtmlAstElement) => boolean;
  readonly splitInlineIntoBlocks: (
    children: readonly Descendant[],
    baseType?: string,
    firstBlockProps?: Record<string, unknown> | null,
    emitEmptyParagraph?: boolean,
    preserveSpaces?: boolean
  ) => ElementNode[];
}

export function createListHtmlInlineHelpers(opts: {
  readonly docs: boolean;
  readonly html: string;
  readonly imageType: 'image' | 'img' | undefined;
  readonly knownMarkKeys: ReadonlySet<string>;
  readonly markCodecs: ReadonlyArray<
    readonly [string, BaseHtmlCodecDescriptor]
  >;
  readonly preformatted: WeakSet<HtmlAstNode>;
}): ListHtmlInlineHelpers {
  const { docs, html, imageType, knownMarkKeys, markCodecs, preformatted } =
    opts;

  const applyInlineStyleMarks = (
    base: Record<string, unknown>,
    style?: string,
    heading = 0
  ) =>
    htmlInlineMarks(
      base,
      'span',
      undefined,
      parseHtmlStyleDeclarations(style),
      knownMarkKeys,
      { clipboard: true, docs, heading }
    ).marks;

  const decodeMatchedMarkCodecs = (
    n: HtmlAstElement
  ): Record<string, unknown> | null => {
    if (markCodecs.length === 0) return null;
    const styleMap = parseHtmlStyleDeclarations(n.attrs.style);
    let synthEl: Record<string, unknown> | null = null;
    let decodedMarks: Record<string, unknown> | null = null;
    for (const [markKey, codec] of markCodecs) {
      if (!matchesBaseHtmlCodec(codec, n.tag, n.attrs, styleMap)) continue;
      synthEl ??= createSyntheticHtmlAstElement(n.tag, n.attrs, styleMap);
      let decoded: unknown;
      try {
        decoded = codec.decode
          ? codec.decode({
              element: synthEl,
              html,
              preserve: () => undefined,
              tag: n.tag,
            })
          : codec.deserialize?.(synthEl, { html, tag: n.tag });
      } catch {
        decoded = undefined;
      }
      if (decoded !== undefined && decoded !== null && decoded !== false) {
        decodedMarks ??= {};
        decodedMarks[markKey] = decoded;
      }
    }
    return decodedMarks;
  };

  const matchesAnyMarkCodec = (n: HtmlAstElement): boolean => {
    if (markCodecs.length === 0) return false;
    const styleMap = parseHtmlStyleDeclarations(n.attrs.style);
    return markCodecs.some(([, codec]) =>
      matchesBaseHtmlCodec(codec, n.tag, n.attrs, styleMap)
    );
  };

  const decodeInline = (
    nodes: readonly HtmlAstNode[],
    marks: Record<string, unknown>,
    inCodeBlock = false,
    heading = 0
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (const n of nodes) {
      if (n.kind === 'text') {
        const text =
          inCodeBlock || preformatted.has(n)
            ? n.text
            : n.text.replace(/[ \t\r\n]+/g, ' ');
        if (text.length > 0) out.push({ ...marks, text });
        continue;
      }
      if (isTodoCheckboxAst(n)) continue;
      if (n.tag === 'iframe') continue;
      if (n.tag === 'br') {
        out.push({ ...marks, text: '\n' });
        continue;
      }
      const codecMarks = decodeMatchedMarkCodecs(n);
      if (codecMarks) {
        const nextMarks =
          n.tag === 'span'
            ? applyInlineStyleMarks({ ...marks, ...codecMarks }, n.attrs.style)
            : { ...marks, ...codecMarks };
        out.push(...decodeInline(n.children, nextMarks, inCodeBlock));
        continue;
      }
      if (n.tag === 'a') {
        const href = n.attrs.href ? sanitizeUrl(n.attrs.href) : null;
        const safeTarget =
          typeof n.attrs.target === 'string' &&
          SAFE_HTML_LINK_TARGETS.has(n.attrs.target)
            ? n.attrs.target
            : undefined;
        const inner = decodeInline(n.children, marks, inCodeBlock);
        if (!href) {
          out.push(...inner);
          continue;
        }
        out.push({
          children: inner.length > 0 ? inner : [{ text: '' }],
          ...(safeTarget ? { target: safeTarget } : {}),
          type: 'link',
          url: href,
        });
        continue;
      }
      if (n.tag === 'code' && inCodeBlock) {
        out.push(...decodeInline(n.children, marks, true));
        continue;
      }
      if (Object.hasOwn(HTML_MARK_TAGS, n.tag)) {
        const m = HTML_MARK_TAGS[n.tag];
        const baseMark =
          n.tag === 'b' &&
          n.attrs.style &&
          /font-weight\s*:\s*(?:normal|[1-4]\d\d)\b/i.test(n.attrs.style)
            ? marks
            : { ...marks, [m]: true as const };
        const nextMarks = n.attrs.style
          ? applyInlineStyleMarks(baseMark, n.attrs.style, heading)
          : baseMark;
        out.push(...decodeInline(n.children, nextMarks, inCodeBlock));
        continue;
      }
      if (n.tag === 'span') {
        const extra = applyInlineStyleMarks(marks, n.attrs.style, heading);
        out.push(...decodeInline(n.children, extra, inCodeBlock));
        continue;
      }
      if (n.tag === 'img') {
        if (!imageType) continue;
        const src = sanitizeImageHtmlSrc(n.attrs.src);
        if (src) {
          const widthNum = parseSafePositiveNumber(n.attrs.width);
          const heightNum = parseSafePositiveNumber(n.attrs.height);
          out.push({
            ...(n.attrs.alt ? { alt: n.attrs.alt } : {}),
            children: [{ text: '' }],
            ...(heightNum !== undefined ? { height: heightNum } : {}),
            type: imageType,
            url: src,
            ...(widthNum !== undefined ? { width: widthNum } : {}),
          });
        }
        continue;
      }
      out.push(...decodeInline(n.children, marks, inCodeBlock));
    }
    const merged: Descendant[] = [];
    for (const leaf of out) {
      const prev = merged.at(-1);
      if (
        prev &&
        isTextNode(prev) &&
        isTextNode(leaf) &&
        sameValue({ ...prev, text: '' }, { ...leaf, text: '' })
      ) {
        merged[merged.length - 1] = { ...prev, text: prev.text + leaf.text };
      } else merged.push(leaf);
    }
    return merged;
  };

  const decodeFigureBlock = (node: HtmlAstElement): ElementNode | null => {
    const classSet = new Set(
      (node.attrs.class ?? '').split(/\s+/).filter(Boolean)
    );
    const figStyle = parseHtmlStyleDeclarations(node.attrs.style);
    const figWidth = parseCssWidthValue(figStyle.width);
    const captionEl = findFirstAstElementByTag(node.children, 'figcaption');
    const captionChildren = captionEl
      ? decodeInline(captionEl.children, {})
      : [];
    if (imageType && classSet.has('editor-image')) {
      const imgEl = findFirstAstElementByTag(node.children, 'img');
      const src = sanitizeImageHtmlSrc(imgEl?.attrs.src);
      if (src && imgEl) {
        const naturalWidth = parseSafePositiveNumber(imgEl.attrs.width);
        const naturalHeight = parseSafePositiveNumber(imgEl.attrs.height);
        return {
          ...(imgEl.attrs.alt ? { alt: imgEl.attrs.alt } : {}),
          children:
            captionChildren.length > 0 ? captionChildren : [{ text: '' }],
          ...(naturalHeight !== undefined ? { naturalHeight } : {}),
          ...(naturalWidth !== undefined ? { naturalWidth } : {}),
          type: imageType,
          url: src,
          ...(figWidth !== undefined ? { width: figWidth } : {}),
        };
      }
    }
    if (classSet.has('editor-media-embed')) {
      const iframeEl = findFirstAstElementByTag(node.children, 'iframe');
      const src = iframeEl?.attrs.src ? sanitizeUrl(iframeEl.attrs.src) : null;
      if (src) {
        const provider = node.attrs['data-editor-html-media-provider'];
        const rawSourceUrl = node.attrs['data-editor-html-media-source-url'];
        const sourceUrl = rawSourceUrl ? sanitizeUrl(rawSourceUrl) : null;
        return {
          children:
            captionChildren.length > 0 ? captionChildren : [{ text: '' }],
          ...(provider ? { provider } : {}),
          ...(sourceUrl ? { sourceUrl } : {}),
          type: 'mediaEmbed',
          url: src,
          ...(figWidth !== undefined ? { width: figWidth } : {}),
        };
      }
    }
    return null;
  };

  const findSingleListWrapper = (
    nodes: readonly HtmlAstNode[]
  ): HtmlAstElement | null => {
    const nonWs = nodes.filter((c) => !isWhitespaceAst(c));
    if (nonWs.length !== 1) return null;
    const only = nonWs[0];
    if (only.kind !== 'element') return null;
    if (only.tag === 'ul' || only.tag === 'ol') return only;
    if (only.tag === 'code') return findSingleListWrapper(only.children);
    return null;
  };

  const isBlockDecodedChild = (child: Descendant): child is ElementNode =>
    isElementNode(child) && child.type !== 'link' && child.type !== 'a';

  const splitInlineIntoBlocks = (
    children: readonly Descendant[],
    baseType = 'paragraph',
    firstBlockProps?: Record<string, unknown> | null,
    emitEmptyParagraph = false,
    preserveSpaces = false
  ): ElementNode[] => {
    const hasBlock = children.some(isBlockDecodedChild);
    if (!hasBlock) {
      if (children.length === 0 && !emitEmptyParagraph) return [];
      return [
        {
          ...firstBlockProps,
          children: children.length > 0 ? [...children] : [{ text: '' }],
          type: baseType,
        },
      ];
    }
    const blocks: ElementNode[] = [];
    let inlineRun: Descendant[] = [];
    let appliedFirstProps = false;
    const attachFirstProps = (el: ElementNode): ElementNode => {
      if (appliedFirstProps || !firstBlockProps) return el;
      appliedFirstProps = true;
      return { ...el, ...firstBlockProps };
    };
    const flushRun = () => {
      if (inlineRun.length === 0) return;
      const nonWs = inlineRun.some(
        (n) => !(isTextNode(n) && /^\s+$/.test(n.text))
      );
      if (nonWs || preserveSpaces) {
        blocks.push(
          attachFirstProps({
            children: inlineRun,
            type: blocks.length === 0 ? baseType : 'paragraph',
          })
        );
      }
      inlineRun = [];
    };
    for (const child of children) {
      if (isBlockDecodedChild(child)) {
        flushRun();
        blocks.push(attachFirstProps(child));
      } else {
        if (
          !preserveSpaces &&
          blocks.length &&
          !inlineRun.length &&
          isTextNode(child) &&
          !child.text.trim()
        ) {
          continue;
        }
        inlineRun.push(child);
      }
    }
    flushRun();
    return blocks;
  };

  const isInlineAstElement = (n: HtmlAstElement): boolean =>
    Object.hasOwn(HTML_MARK_TAGS, n.tag) ||
    ['datalist', 'noscript', 'rp', 'rt', 'ruby', 'slot', 'span'].includes(
      n.tag
    ) ||
    n.tag === 'a' ||
    n.tag === 'br' ||
    n.tag === 'img' ||
    matchesAnyMarkCodec(n);

  const hasBlockDescendant = (node: HtmlAstNode): boolean => {
    if (node.kind !== 'element') return false;
    for (const child of node.children) {
      if (child.kind !== 'element') continue;
      if (!isInlineAstElement(child)) return true;
      if (hasBlockDescendant(child)) return true;
    }
    return false;
  };

  return {
    applyInlineStyleMarks,
    decodeFigureBlock,
    decodeInline,
    decodeMatchedMarkCodecs,
    findSingleListWrapper,
    hasBlockDescendant,
    isInlineAstElement,
    matchesAnyMarkCodec,
    splitInlineIntoBlocks,
  };
}
