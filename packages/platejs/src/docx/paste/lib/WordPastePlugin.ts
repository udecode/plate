import {
  type ContentSlice,
  dataTransferFormatFacet,
  definePlugin,
  type Descendant,
  EditorHtmlApiPort,
  type ElementNode,
  isElementNode,
  isTextNode,
  type PluginDataTransferFormatDeclaration,
  provide,
} from '../../../core';
import { HtmlPlugin } from '../../../html';
import {
  getHtmlByteLength,
  getHtmlComments,
  isHtmlComment,
  removeHtmlNodesBetweenComments,
  traverseHtmlNode,
  withinDomParseLimits,
} from '../../../html/engine/dom';
import { inlineHtmlDocumentStyleRules } from '../../../html/style';
import { DEFAULT_TEXT_PARSE_LIMITS } from '../../../interchange/conversion-laws';
import {
  cleanWordHtmlDocument,
  isWordHtml,
  normalizeWordClipboardHtml,
  stashUploadBlobImages,
} from '../../html/cleanWordHtml.internal';
import { MARKER_END, MARKER_START } from '../../internal/markerCharacters';
import {
  type EquationMarkers,
  materializeEquations,
  parseClipboardEquation,
} from '../../internal/wordMath';
import { hasDocxDomParser, parseDocxHtml } from '../parser';

const OFFICE_HTML_PATTERN =
  /urn:schemas-microsoft-com|class\s*=\s*["']?Mso|mso-(?:list|style|spacerun)|ProgId[^>]*Word\.Document|\bmso|_msocom|\bprogid\b/i;
const WORD_EQUATION_PATTERN =
  /^\[if gte msEquation \d+\]>([\s\S]*)<!\[endif\]$/;
const DECIMAL_COMPONENT_PATTERN = /^\d+$/;
const LEVEL_PATTERN = /level(\d+)/i;
const LIST_IDENTITY_PATTERN =
  /mso-list:\s*(l\d+)(?:\s+level\d+)?(?:\s+(lfo\d+))?/i;
const LIST_MARKER_PATTERN =
  /^\(?([A-Za-z\d]+(?:\.[A-Za-z\d]+)*)(?:\.(?![A-Za-z\d])|[)\\]|\s|$)/;
const LIST_DECLARATION_PATTERN = /@list\s+(l\d+):level(\d+)\s*\{([^}]*)\}/gi;
const LOWER_ALPHA_PATTERN = /^[a-z]+$/;
const LOWER_ROMAN_PATTERN = /^[cdilmvx]+$/;
const MSO_LIST_PATTERN = /mso-list:\s*l/i;
const MSO_LIST_IGNORE_PATTERN = /mso-list:\s*ignore/i;
const MSO_LEVEL_NUMBER_FORMAT_PATTERN = /mso-level-number-format:\s*([^;}]*)/i;
const NON_NUMERIC_PATTERN = /[^\d,.]+/;
const UPPER_ALPHA_PATTERN = /^[A-Z]+$/;
const UPPER_ROMAN_PATTERN = /^[CDILMVX]+$/;
const MSO_HIDE_ALL_PATTERN = /(?:^|;)\s*mso-hide\s*:\s*all\b/i;
const WORD_COMMENT_STYLE_PATTERN =
  /mso-(?:element:\s*comment-list|special-character:\s*comment)/i;

const ROMAN_VALUES: Readonly<Record<string, number>> = {
  c: 100,
  d: 500,
  i: 1,
  l: 50,
  m: 1000,
  v: 5,
  x: 10,
};

const DECLARED_LIST_STYLES = new Map<string, string>([
  ['alpha-lower', 'lower-alpha'],
  ['alpha-upper', 'upper-alpha'],
  ['bullet', 'disc'],
  ['decimal', 'decimal'],
  ['decimal-leading-zero', 'decimal-leading-zero'],
  ['roman-lower', 'lower-roman'],
  ['roman-upper', 'upper-roman'],
]);

const WORD_LEFT_OUT_PAYLOADS = [
  {
    matches: (el: HTMLElement) =>
      el.style.display === 'none' ||
      MSO_HIDE_ALL_PATTERN.test(el.getAttribute('style') ?? ''),
    message: 'Word hidden text was left out.',
  },
  {
    matches: (el: HTMLElement) =>
      el.matches('a.msocomanchor, a[href^="#_msocom"]') ||
      WORD_COMMENT_STYLE_PATTERN.test(el.getAttribute('style') ?? ''),
    message: 'Word comments were left out.',
    range: '[if !supportAnnotations]',
  },
  {
    matches: (el: HTMLElement) => el.matches('del, .msoDel'),
    message: 'Word tracked changes were accepted.',
    unwrap: 'ins, .msoIns',
  },
];

const EMPTY_SLICE: ContentSlice = Object.freeze({
  content: Object.freeze([]),
  openEnd: 0,
  openStart: 0,
});

const createEquationMarkers = (html: string): EquationMarkers => {
  let tag = 'WordPasteEquation';
  while (html.includes(tag)) tag += 'x';
  return {
    block: `${MARKER_START}${tag}-block${MARKER_END}`,
    end: `${MARKER_START}${tag}-end${MARKER_END}`,
    inline: `${MARKER_START}${tag}-inline${MARKER_END}`,
  };
};

// Excel stores its mso- markers inside its style block until rules are inlined.
const isOfficeDocument = (doc: Document): boolean =>
  isWordHtml(doc.body) ||
  doc
    .querySelector('meta[name="ProgId" i]')
    ?.getAttribute('content')
    ?.startsWith('Excel.') === true ||
  /microsoft\s+excel/i.test(
    doc.querySelector('meta[name="Generator" i]')?.getAttribute('content') ?? ''
  );

const parseListOrdinal = (text: string, listStyle: string) => {
  const marker = LIST_MARKER_PATTERN.exec(text)?.[1].split('.').at(-1);
  if (!marker) return undefined;
  if (listStyle.startsWith('decimal')) {
    return DECIMAL_COMPONENT_PATTERN.test(marker) ? Number(marker) : undefined;
  }
  if (listStyle.includes('alpha')) {
    return Array.from(marker.toLowerCase()).reduce(
      (n, ch) => n * 26 + ch.charCodeAt(0) - 96,
      0
    );
  }
  if (listStyle.includes('roman')) {
    const chars = Array.from(marker.toLowerCase());
    return chars.reduce((n, ch, i) => {
      const cur = ROMAN_VALUES[ch] ?? 0;
      const next = ROMAN_VALUES[chars[i + 1] ?? ''] ?? 0;
      return n + (cur < next ? -cur : cur);
    }, 0);
  }
  return undefined;
};

const inferWordListStyle = (
  marker: string | undefined,
  declared: string | undefined
): string => {
  if (declared) return declared;
  if (!marker) return 'disc';
  if (DECIMAL_COMPONENT_PATTERN.test(marker)) {
    return marker.length > 1 && marker.startsWith('0')
      ? 'decimal-leading-zero'
      : 'decimal';
  }
  if (LOWER_ROMAN_PATTERN.test(marker)) return 'lower-roman';
  if (LOWER_ALPHA_PATTERN.test(marker)) return 'lower-alpha';
  if (UPPER_ROMAN_PATTERN.test(marker)) return 'upper-roman';
  if (UPPER_ALPHA_PATTERN.test(marker)) return 'upper-alpha';
  return 'disc';
};

const getMarginLeftIndent = (el: HTMLElement): number => {
  const val = el.style.marginLeft;
  if (!val || val.startsWith('-')) return 0;
  const raw = val.replace(NON_NUMERIC_PATTERN, '');
  const parsed = Number.parseFloat(raw.startsWith('.') ? `0${raw}` : raw);
  return parsed ? Math.round(val.includes('in') ? parsed * 2 : parsed / 36) : 0;
};

const processLeftOutPayloads = (
  body: HTMLElement,
  apply: boolean
): string[] => {
  const elements = Array.from(body.querySelectorAll<HTMLElement>('*'));
  const comments = getHtmlComments(body);
  const leftOut: string[] = [];
  const toRemove: HTMLElement[] = [];
  const toUnwrap: Element[] = [];
  const ranges: string[] = [];

  for (const { matches, message, range, unwrap } of WORD_LEFT_OUT_PAYLOADS) {
    const removed = elements.filter(matches);
    const unwrapped = unwrap ? Array.from(body.querySelectorAll(unwrap)) : [];
    const matchedRange = range && comments.includes(range) ? range : undefined;
    if (removed.length === 0 && unwrapped.length === 0 && !matchedRange) {
      continue;
    }
    leftOut.push(message);
    if (apply) {
      toRemove.push(...removed);
      toUnwrap.push(...unwrapped);
      if (matchedRange) ranges.push(matchedRange);
    }
  }
  for (const el of toRemove) el.remove();
  for (const range of ranges) {
    removeHtmlNodesBetweenComments(body, range, '[endif]');
  }
  for (const el of toUnwrap) el.replaceWith(...el.childNodes);
  return leftOut;
};

const prepareWordHtml = (
  document: Document,
  input: string,
  rtf: string,
  markers: EquationMarkers,
  allowUploadBlobs: boolean
) => {
  const { body } = document;
  if (
    !withinDomParseLimits(
      [body],
      DEFAULT_TEXT_PARSE_LIMITS.maxNodes,
      DEFAULT_TEXT_PARSE_LIMITS.maxDepth
    )
  ) {
    return {
      blobMap: new Map<string, string>(),
      exceededLimits: true,
      html: '',
      leftOut: processLeftOutPayloads(body, false),
    };
  }

  inlineHtmlDocumentStyleRules(document);
  const leftOut = processLeftOutPayloads(body, true);

  const comments: Comment[] = [];
  traverseHtmlNode(body, (node) => {
    if (isHtmlComment(node)) comments.push(node);
    return true;
  });
  let eqCount = 0;
  let fallbacks = 0;
  let readable = 0;
  for (const comment of comments) {
    if (comment.data === '[if !msEquation]') fallbacks += 1;
    const markup = WORD_EQUATION_PATTERN.exec(comment.data)?.[1];
    if (markup === undefined) continue;
    const eq = parseClipboardEquation(markup);
    eqCount += 1;
    if (eq) readable += 1;
    comment.replaceWith(
      eq
        ? `${eq.block ? markers.block : markers.inline}${eq.tex}${markers.end}`
        : ''
    );
  }
  removeHtmlNodesBetweenComments(body, '[if !msEquation]', '[endif]');
  if (readable < Math.max(eqCount, fallbacks)) {
    leftOut.push('Word equations were left out.');
  }

  const orderedStyleBySequence = new Map<string, string>();
  const countByList = new Map<string, { last: number[]; open: boolean[] }>();
  const declaredListStyles = new Map<string, string>();
  for (const m of input.matchAll(LIST_DECLARATION_PATTERN)) {
    const fmt = MSO_LEVEL_NUMBER_FORMAT_PATTERN.exec(m[3])?.[1]
      .trim()
      .toLowerCase();
    const mapped = fmt ? DECLARED_LIST_STYLES.get(fmt) : undefined;
    if (mapped) declaredListStyles.set(`${m[1]}:${m[2]}`, mapped);
  }

  body.querySelectorAll('p, h1, h2, h3, h4, h5, h6').forEach((element) => {
    const htmlEl = element as HTMLElement;
    const style = element.getAttribute('style') ?? '';
    const ignoreEls = Array.from(
      element.querySelectorAll<HTMLElement>('[style]')
    ).filter((c) =>
      MSO_LIST_IGNORE_PATTERN.test(c.getAttribute('style') ?? '')
    );

    // Firefox drops mso-list on copy while keeping the conditional comment.
    if (
      getHtmlComments(element).includes('[if !supportLists]') ||
      (MSO_LIST_PATTERN.test(style) && ignoreEls.length > 0)
    ) {
      const markerText =
        ignoreEls[0]?.textContent?.trim() ??
        element.textContent?.trimStart() ??
        '';
      const li = document.createElement(
        element.tagName === 'P' ? 'li' : element.tagName.toLowerCase()
      );
      for (const { name, value } of element.attributes) {
        li.setAttribute(name, value);
      }
      li.style.removeProperty('text-indent');
      removeHtmlNodesBetweenComments(element, '[if !supportLists]', '[endif]');
      for (const c of ignoreEls) c.remove();

      const level = LEVEL_PATTERN.exec(style)?.[1];
      const visualIndent = getMarginLeftIndent(htmlEl);
      const indent = level
        ? Math.max(Number.parseInt(level, 10), visualIndent)
        : Math.max(1, visualIndent);
      li.setAttribute('data-editor-html-indent', String(indent));

      const identity = LIST_IDENTITY_PATTERN.exec(style);
      const declared =
        identity?.[1] && level
          ? declaredListStyles.get(`${identity[1]}:${level}`)
          : undefined;
      const marker = LIST_MARKER_PATTERN.exec(markerText)?.[1]
        .split('.')
        .at(-1);
      let listStyle = inferWordListStyle(marker, declared);
      const seqKey = `${identity?.[1] ?? 'list'}:${identity?.[2] ?? ''}:${indent}`;
      const prevStyle = orderedStyleBySequence.get(seqKey);
      if (
        (prevStyle === 'lower-alpha' && listStyle === 'lower-roman') ||
        (prevStyle === 'upper-alpha' && listStyle === 'upper-roman')
      ) {
        listStyle = prevStyle;
      }
      if (listStyle !== 'disc') orderedStyleBySequence.set(seqKey, listStyle);
      li.setAttribute(
        'data-editor-html-list-type',
        listStyle === 'disc' ? 'bulleted' : 'numbered'
      );
      if (listStyle !== 'disc' && listStyle !== 'decimal') {
        li.setAttribute('data-editor-html-list-style', listStyle);
      }
      const listId = identity?.[1] ?? 'word';
      const count = countByList.get(listId) ?? { last: [], open: [] };
      countByList.set(listId, count);
      count.open.length = Math.min(count.open.length, indent + 1);
      li.setAttribute('data-editor-html-list-id', listId);
      if (listStyle !== 'disc') {
        const ordinal = parseListOrdinal(markerText, listStyle);
        const expected = count.open[indent] ? count.last[indent] + 1 : 1;
        if (ordinal !== undefined && ordinal !== expected) {
          li.setAttribute('data-editor-html-list-restart', String(ordinal));
        }
        count.last[indent] = ordinal ?? expected;
        count.open[indent] = true;
      }
      li.replaceChildren(...element.childNodes);
      element.replaceWith(li);
      return;
    }

    const indent = getMarginLeftIndent(htmlEl);
    if (indent) htmlEl.setAttribute('data-editor-html-indent', String(indent));
    if (htmlEl.style.textIndent) htmlEl.style.removeProperty('text-indent');
  });

  const { blobMap, rejectedBlobCount } = stashUploadBlobImages(
    body,
    allowUploadBlobs
  );
  if (rejectedBlobCount > 0) {
    leftOut.push('Unsafe or cross-origin blob images were left out.');
  }
  let oversizedImage = false;
  const html = cleanWordHtmlDocument(document, rtf, {
    forceOffice: true,
    onOversizedImage: () => {
      oversizedImage = true;
    },
  });
  if (oversizedImage) leftOut.push('Oversized Word pictures were left out.');
  return { blobMap, exceededLimits: false, html, leftOut };
};

const restoreBlobUrls = (
  nodes: readonly Descendant[],
  blobMap: ReadonlyMap<string, string>
): readonly Descendant[] => {
  if (blobMap.size === 0) return nodes;
  return nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const restored =
      typeof node.url === 'string' ? blobMap.get(node.url) : undefined;
    const children = restoreBlobUrls(node.children, blobMap);
    return !restored && children === node.children
      ? node
      : { ...node, ...(restored ? { url: restored } : {}), children };
  });
};

const hasSlicePayload = (nodes: readonly Descendant[]): boolean =>
  nodes.some((node) =>
    isTextNode(node)
      ? node.text.length > 0
      : node.type !== 'paragraph' || hasSlicePayload(node.children)
  );

type ParsedHtmlSliceResult = Readonly<{
  diagnostics?: ReadonlyArray<
    Readonly<{ impact?: 'lossless' | 'lossy'; message?: string }>
  >;
  ok?: boolean;
  slice?: ContentSlice;
}>;

const wordPasteDataTransferFormats: readonly PluginDataTransferFormatDeclaration[] =
  [
    {
      accept: ({ data }) =>
        typeof data === 'string' &&
        getHtmlByteLength(data) <= DEFAULT_TEXT_PARSE_LIMITS.maxBytes &&
        OFFICE_HTML_PATTERN.test(data),
      decode: ({ data, editor, registry, report, snapshot }) => {
        if (!hasDocxDomParser()) return null;
        const document = parseDocxHtml(normalizeWordClipboardHtml(data));
        if (!isOfficeDocument(document)) return null;
        const markers = createEquationMarkers(data);
        const prepared = prepareWordHtml(
          document,
          data,
          snapshot?.getData('text/rtf') ?? '',
          markers,
          Boolean(editor?.state.plugins.pluginKeys.has('upload'))
        );

        const leftSomethingOut = prepared.leftOut.length > 0;
        if (prepared.exceededLimits) {
          if (!leftSomethingOut) return null;
          for (const message of prepared.leftOut) {
            report?.({ impact: 'lossy', message });
          }
          report?.({
            impact: 'lossy',
            message: 'Word content is too large or too deeply nested to paste.',
          });
          return EMPTY_SLICE;
        }

        const parsed = editor
          ?.getPort(EditorHtmlApiPort)
          ?.parseSlice(prepared.html, {
            limits: { maxBytes: Number.MAX_SAFE_INTEGER },
            lossPolicy: 'allow',
          }) as ParsedHtmlSliceResult | null | undefined;
        const rawSlice = parsed?.ok ? parsed.slice : null;
        const restoredContent = rawSlice
          ? restoreBlobUrls(rawSlice.content, prepared.blobMap)
          : null;
        const slice: ContentSlice | null =
          rawSlice && restoredContent
            ? {
                ...rawSlice,
                content: hasSlicePayload(restoredContent)
                  ? restoredContent
                  : Object.freeze([]),
                ...(rawSlice.roots
                  ? {
                      roots: Object.fromEntries(
                        Object.entries(rawSlice.roots).map(([root, kids]) => [
                          root,
                          restoreBlobUrls(kids, prepared.blobMap),
                        ])
                      ),
                    }
                  : {}),
              }
            : null;

        if (!leftSomethingOut && !slice?.content.length) return null;
        for (const message of prepared.leftOut) {
          report?.({ impact: 'lossy', message });
        }
        for (const diag of parsed?.diagnostics ?? []) {
          if (typeof diag.message === 'string') {
            report?.({
              impact: diag.impact ?? 'lossy',
              message: diag.message,
            });
          }
        }
        if (!slice) {
          report?.({
            impact: 'lossy',
            message: 'Word content is too large or too deeply nested to paste.',
          });
          return EMPTY_SLICE;
        }

        const hasRegistry = typeof registry?.has === 'function';
        const blockType =
          hasRegistry && registry.has('equation')
            ? registry.type('equation')
            : editor?.state.plugins.pluginKeys.has('equation')
              ? 'equation'
              : undefined;
        const inlineType =
          hasRegistry && registry.has('inlineEquation')
            ? registry.type('inlineEquation')
            : editor?.state.plugins.pluginKeys.has('inlineEquation')
              ? 'inlineEquation'
              : undefined;
        const compiledSchema = editor?.state.schema;
        const rootAdmission = new Map<string, boolean>();
        const isPlainTextBlock = (type: string) =>
          type === 'codeBlock' ||
          Boolean(compiledSchema?.getElementSlicePolicy?.(type)?.plainText);
        const equationKinds = {
          allowsBlockReplacement: (node: ElementNode) =>
            compiledSchema
              ? !compiledSchema.isVoid(node.type) &&
                !compiledSchema.isInline(node.type) &&
                !isPlainTextBlock(node.type)
              : true,
          allowsChild: (parentType: string | undefined, childType: string) => {
            if (!compiledSchema) return true;
            if (parentType !== undefined) {
              return (
                !isPlainTextBlock(parentType) &&
                compiledSchema.allowsElementType(parentType, childType)
              );
            }
            const cached = rootAdmission.get(childType);
            if (cached !== undefined) return cached;
            const allowed =
              typeof compiledSchema.canInsert === 'function'
                ? compiledSchema.canInsert('root', childType)
                : compiledSchema.element(childType) !== undefined &&
                  !compiledSchema.isInline(childType);
            rootAdmission.set(childType, allowed);
            return allowed;
          },
          block: blockType !== undefined,
          ...(blockType ? { blockType } : {}),
          inline: inlineType !== undefined,
          ...(inlineType ? { inlineType } : {}),
        };

        const clean = (nodes: readonly Descendant[]) =>
          materializeEquations(nodes, markers, equationKinds);
        return {
          ...slice,
          content: clean(slice.content),
          ...(slice.roots
            ? {
                roots: Object.fromEntries(
                  Object.entries(slice.roots).map(([root, kids]) => [
                    root,
                    clean(kids),
                  ])
                ),
              }
            : {}),
        };
      },
      mimeType: 'text/html',
      priority: 100,
      scope: 'document',
    },
  ];

/** Normalizes Word clipboard payloads before the installed HTML parser runs. */
export const WordPastePlugin = definePlugin({
  build: () =>
    wordPasteDataTransferFormats.map((format) =>
      provide(dataTransferFormatFacet, format)
    ),
  key: 'wordPaste',
  requires: [HtmlPlugin],
});
