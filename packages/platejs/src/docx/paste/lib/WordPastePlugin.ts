import {
  type ContentSlice,
  dataTransferFormatFacet,
  definePlugin,
  type Descendant,
  EditorHtmlApiPort,
  type ElementNode as EditorElement,
  isElementNode,
  isTextNode,
  type PluginDataTransferFormatDeclaration,
  provide,
} from '../../../core';
import { HtmlPlugin } from '../../../html';
import {
  getHtmlComments,
  isHtmlComment,
  removeHtmlNodesBetweenComments,
  traverseHtmlElements,
  traverseHtmlNode,
} from '../../../html/html-dom.internal';
import {
  cleanWordHtmlDocument,
  DEFAULT_TEXT_PARSE_LIMITS,
  decideInterchangeUrl,
  hasAsciiControl,
  inlineHtmlDocumentStyleRules,
  isWordHtml,
  normalizeWordClipboardHtml,
  utf8ByteLength,
} from '../../html/cleanWordHtml.internal';
import { MARKER_END, MARKER_START } from '../../internal/markerCharacters';
import {
  type EquationMarkers,
  materializeEquations,
  parseClipboardEquation,
} from '../../internal/wordMath';
import { hasDocxDomParser, parseDocxHtml } from '../parser';

const fitsHtmlByteLimit = (source: string) =>
  utf8ByteLength(source) <= DEFAULT_TEXT_PARSE_LIMITS.maxBytes;

const WORD_EQUATION_PATTERN =
  /^\[if gte msEquation \d+\]>([\s\S]*)<!\[endif\]$/;

const createEquationMarkers = (html: string): EquationMarkers => {
  let tag = 'WordPasteEquation';

  while (html.includes(tag)) tag += 'x';

  return {
    block: `${MARKER_START}${tag}-block${MARKER_END}`,
    end: `${MARKER_START}${tag}-end${MARKER_END}`,
    inline: `${MARKER_START}${tag}-inline${MARKER_END}`,
  };
};

const markWordEquations = (body: HTMLElement, markers: EquationMarkers) => {
  const comments: Comment[] = [];

  traverseHtmlNode(body, (node) => {
    if (isHtmlComment(node)) comments.push(node);

    return true;
  });
  let equations = 0;
  let fallbacks = 0;
  let readable = 0;

  for (const comment of comments) {
    if (comment.data === '[if !msEquation]') fallbacks += 1;
    const markup = WORD_EQUATION_PATTERN.exec(comment.data)?.[1];

    if (markup === undefined) continue;
    const equation = parseClipboardEquation(markup);

    equations += 1;
    if (equation) readable += 1;
    comment.replaceWith(
      equation
        ? `${equation.block ? markers.block : markers.inline}${equation.tex}${markers.end}`
        : ''
    );
  }
  removeHtmlNodesBetweenComments(body, '[if !msEquation]', '[endif]');

  // Each fallback picture stands in for one equation, so a fallback without a
  // readable equation counts as unread.
  return { unread: readable < Math.max(equations, fallbacks) };
};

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

const parseAlphaOrdinal = (value: string) =>
  Array.from(value.toLowerCase()).reduce(
    (ordinal, character) =>
      ordinal * 26 + character.charCodeAt(0) - 'a'.charCodeAt(0) + 1,
    0
  );

const parseRomanOrdinal = (value: string) => {
  const values: Record<string, number> = {
    c: 100,
    d: 500,
    i: 1,
    l: 50,
    m: 1000,
    v: 5,
    x: 10,
  };
  const characters = Array.from(value.toLowerCase());

  return characters.reduce((ordinal, character, index) => {
    const current = values[character] ?? 0;
    const next = values[characters[index + 1] ?? ''] ?? 0;

    return ordinal + (current < next ? -current : current);
  }, 0);
};

const parseListOrdinal = (text: string, listStyle: string) => {
  const marker = LIST_MARKER_PATTERN.exec(text)?.[1].split('.').at(-1);

  if (!marker) return undefined;
  if (listStyle.startsWith('decimal')) {
    return DECIMAL_COMPONENT_PATTERN.test(marker) ? Number(marker) : undefined;
  }
  if (listStyle.includes('alpha')) return parseAlphaOrdinal(marker);
  if (listStyle.includes('roman')) return parseRomanOrdinal(marker);

  return undefined;
};

const getListStyleFromDeclaredFormat = (format: string | undefined) => {
  switch (format) {
    case 'alpha-lower': {
      return 'lower-alpha';
    }
    case 'alpha-upper': {
      return 'upper-alpha';
    }
    case 'bullet': {
      return 'disc';
    }
    case 'decimal': {
      return 'decimal';
    }
    case 'decimal-leading-zero': {
      return 'decimal-leading-zero';
    }
    case 'roman-lower': {
      return 'lower-roman';
    }
    case 'roman-upper': {
      return 'upper-roman';
    }
    case undefined: {
      return undefined;
    }
  }

  return undefined;
};

const getDeclaredListStyles = (html: string) => {
  const styles = new Map<string, string>();

  for (const match of html.matchAll(LIST_DECLARATION_PATTERN)) {
    const format = MSO_LEVEL_NUMBER_FORMAT_PATTERN.exec(match[3])?.[1]
      .trim()
      .toLowerCase();
    const style = getListStyleFromDeclaredFormat(format);

    if (style) styles.set(`${match[1]}:${match[2]}`, style);
  }

  return styles;
};

const OFFICE_HTML_MARKER_PATTERN = /\bmso|_msocom|\bprogid\b/i;
const MSO_HIDE_ALL_PATTERN = /(?:^|;)\s*mso-hide\s*:\s*all\b/i;

// Excel holds its cell formatting and mso- markers in its style block, so its
// cells carry no inline Word markers until Word paste inlines that block.
const isOfficeDocument = (document: Document) =>
  isWordHtml(document.body) ||
  document
    .querySelector('meta[name="ProgId" i]')
    ?.getAttribute('content')
    ?.startsWith('Excel.') === true ||
  /microsoft\s+excel/i.test(
    document
      .querySelector('meta[name="Generator" i]')
      ?.getAttribute('content') ?? ''
  );

const WORD_COMMENT_STYLE_PATTERN =
  /mso-(?:element:\s*comment-list|special-character:\s*comment)/i;

const WORD_LEFT_OUT_PAYLOADS = [
  {
    matches: (element: HTMLElement) =>
      element.style.display === 'none' ||
      MSO_HIDE_ALL_PATTERN.test(element.getAttribute('style') ?? ''),
    message: 'Word hidden text was left out.',
  },
  {
    matches: (element: HTMLElement) =>
      element.matches('a.msocomanchor, a[href^="#_msocom"]') ||
      WORD_COMMENT_STYLE_PATTERN.test(element.getAttribute('style') ?? ''),
    message: 'Word comments were left out.',
    range: '[if !supportAnnotations]',
  },
  {
    matches: (element: HTMLElement) => element.matches('del, .msoDel'),
    message: 'Word tracked changes were accepted.',
    unwrap: 'ins, .msoIns',
  },
];

const hasSupportListsComment = (element: Element): boolean => {
  let found = false;

  traverseHtmlNode(element, (node) => {
    if (isHtmlComment(node) && node.data === '[if !supportLists]') {
      found = true;

      return false;
    }

    return true;
  });

  return found;
};

const exceedsDomLimits = (root: Node): boolean => {
  let nodes = 0;
  const stack: Array<{ depth: number; node: Node }> = [
    { depth: 0, node: root },
  ];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    nodes += 1;
    if (
      nodes > DEFAULT_TEXT_PARSE_LIMITS.maxNodes ||
      current.depth > DEFAULT_TEXT_PARSE_LIMITS.maxDepth
    ) {
      return true;
    }
    const { childNodes } = current.node;
    for (let i = childNodes.length - 1; i >= 0; i -= 1) {
      stack.push({ depth: current.depth + 1, node: childNodes[i] });
    }
  }

  return false;
};

const detectLeftOutQuick = (body: HTMLElement): string[] => {
  const elements = Array.from(body.querySelectorAll<HTMLElement>('*'));
  const comments = getHtmlComments(body);
  const leftOut: string[] = [];

  for (const { matches, message, range, unwrap } of WORD_LEFT_OUT_PAYLOADS) {
    const hasMatch =
      (matches && elements.some(matches)) ||
      (unwrap && body.querySelector(unwrap) !== null) ||
      Boolean(range && comments.includes(range));
    if (hasMatch) leftOut.push(message);
  }

  return leftOut;
};

const isAllowedUploadBlobUrl = (rawSrc: string): boolean => {
  const trimmed = rawSrc.trim();
  if (!/^blob:/i.test(trimmed)) return false;
  if (hasAsciiControl(trimmed) || /\s/.test(trimmed)) return false;

  const pageOrigin =
    typeof globalThis.location?.origin === 'string'
      ? globalThis.location.origin
      : undefined;
  if (pageOrigin && /^https?:\/\//i.test(pageOrigin)) {
    return decideInterchangeUrl('image', trimmed, { origin: pageOrigin }).ok;
  }

  const inner = trimmed.slice('blob:'.length);
  try {
    const parsed = new URL(inner);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.host.length > 0
    );
  } catch {
    return false;
  }
};

const stashUploadBlobImages = (
  body: HTMLElement,
  allowUploadBlobs: boolean
): Readonly<{
  blobMap: Map<string, string>;
  rejectedBlobCount: number;
}> => {
  const blobMap = new Map<string, string>();
  let rejectedBlobCount = 0;

  traverseHtmlElements(body, (element) => {
    if (element.tagName !== 'IMG') return true;
    const rawSrc = element.getAttribute('src');
    if (!rawSrc || !/^blob:/i.test(rawSrc.trim())) return true;
    if (!allowUploadBlobs || !isAllowedUploadBlobUrl(rawSrc)) {
      element.removeAttribute('src');
      rejectedBlobCount += 1;
      return true;
    }

    const token = `https://editor-blob-image.invalid/${blobMap.size}`;
    blobMap.set(token, rawSrc.trim());
    element.setAttribute('src', token);
    return true;
  });

  return { blobMap, rejectedBlobCount };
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
    if (!restored && children === node.children) return node;
    return {
      ...node,
      ...(restored ? { url: restored } : {}),
      children,
    };
  });
};

const prepareWordHtml = (
  document: Document,
  input: string,
  rtf: string,
  markers: EquationMarkers,
  allowUploadBlobs: boolean
): {
  blobMap: Map<string, string>;
  exceededLimits: boolean;
  html: string;
  leftOut: string[];
} => {
  const { body } = document;
  if (exceedsDomLimits(body)) {
    return {
      blobMap: new Map(),
      exceededLimits: true,
      html: '',
      leftOut: detectLeftOutQuick(body),
    };
  }

  inlineHtmlDocumentStyleRules(document);
  const elements = Array.from(body.querySelectorAll<HTMLElement>('*'));
  const comments = getHtmlComments(body);
  const found = WORD_LEFT_OUT_PAYLOADS.map(
    ({ matches, message, range, unwrap }) => ({
      message,
      range: range && comments.includes(range) ? range : undefined,
      removed: matches ? elements.filter(matches) : [],
      unwrapped: unwrap ? Array.from(body.querySelectorAll(unwrap)) : [],
    })
  );
  const leftOut: string[] = [];

  for (const { message, range, removed, unwrapped } of found) {
    for (const element of removed) element.remove();
    for (const element of unwrapped) element.replaceWith(...element.childNodes);
    if (range) removeHtmlNodesBetweenComments(body, range, '[endif]');
    if (removed.length > 0 || unwrapped.length > 0 || range) {
      leftOut.push(message);
    }
  }
  if (markWordEquations(body, markers).unread) {
    leftOut.push('Word equations were left out.');
  }

  const getIndent = (element: HTMLElement, property: 'marginLeft') => {
    const value = element.style[property];

    if (!value || value.startsWith('-')) return 0;

    let number = value.replace(NON_NUMERIC_PATTERN, '');

    if (number.startsWith('.')) number = `0${number}`;

    const parsed = Number.parseFloat(number);

    if (!parsed) return 0;

    return Math.round(value.includes('in') ? (parsed * 72) / 36 : parsed / 36);
  };
  const orderedStyleBySequence = new Map<string, string>();
  const countByList = new Map<string, { last: number[]; open: boolean[] }>();
  const declaredListStyles = getDeclaredListStyles(input);

  body.querySelectorAll('p, h1, h2, h3, h4, h5, h6').forEach((element) => {
    const htmlElement = element as HTMLElement;
    const style = element.getAttribute('style') ?? '';

    // Firefox's CSS parser drops the mso-list style on copy, while the
    // marker's conditional comment survives.
    if (
      hasSupportListsComment(element) ||
      (MSO_LIST_PATTERN.test(style) &&
        [...element.querySelectorAll('[style]')].some((child) =>
          MSO_LIST_IGNORE_PATTERN.test(child.getAttribute('style') ?? '')
        ))
    ) {
      const listItem = document.createElement(
        element.tagName === 'P' ? 'li' : element.tagName.toLowerCase()
      );
      const clonedElement = element.cloneNode(true) as Element;

      Array.from(element.attributes).forEach(({ name, value }) => {
        listItem.setAttribute(name, value);
      });
      removeHtmlNodesBetweenComments(
        clonedElement,
        '[if !supportLists]',
        '[endif]'
      );
      traverseHtmlElements(clonedElement, (child) => {
        if (MSO_LIST_IGNORE_PATTERN.test(child.getAttribute('style') ?? '')) {
          child.remove();
        }

        return true;
      });

      const level = LEVEL_PATTERN.exec(style)?.[1];
      const visualIndent = getIndent(htmlElement, 'marginLeft');

      const indent = level
        ? Math.max(Number.parseInt(level, 10), visualIndent)
        : Math.max(1, visualIndent);

      listItem.setAttribute('data-editor-html-indent', String(indent));

      const markerText =
        Array.from(element.querySelectorAll<HTMLElement>('[style]'))
          .find((child) =>
            MSO_LIST_IGNORE_PATTERN.test(child.getAttribute('style') ?? '')
          )
          ?.textContent?.trim() ??
        element.textContent?.trimStart() ??
        '';
      const identity = LIST_IDENTITY_PATTERN.exec(style);
      const declaredListStyle =
        identity?.[1] && level
          ? declaredListStyles.get(`${identity[1]}:${level}`)
          : undefined;
      const marker = LIST_MARKER_PATTERN.exec(markerText)?.[1]
        .split('.')
        .at(-1);
      let listStyle =
        declaredListStyle ??
        (marker && DECIMAL_COMPONENT_PATTERN.test(marker)
          ? marker.length > 1 && marker.startsWith('0')
            ? 'decimal-leading-zero'
            : 'decimal'
          : marker && LOWER_ROMAN_PATTERN.test(marker)
            ? 'lower-roman'
            : marker && LOWER_ALPHA_PATTERN.test(marker)
              ? 'lower-alpha'
              : marker && UPPER_ROMAN_PATTERN.test(marker)
                ? 'upper-roman'
                : marker && UPPER_ALPHA_PATTERN.test(marker)
                  ? 'upper-alpha'
                  : 'disc');
      const sequenceKey = `${identity?.[1] ?? 'list'}:${
        identity?.[2] ?? ''
      }:${indent}`;
      const previousStyle = orderedStyleBySequence.get(sequenceKey);

      if (previousStyle === 'lower-alpha' && listStyle === 'lower-roman') {
        listStyle = 'lower-alpha';
      } else if (
        previousStyle === 'upper-alpha' &&
        listStyle === 'upper-roman'
      ) {
        listStyle = 'upper-alpha';
      }
      if (listStyle !== 'disc') {
        orderedStyleBySequence.set(sequenceKey, listStyle);
      }
      listItem.setAttribute(
        'data-editor-html-list-type',
        listStyle === 'disc' ? 'bulleted' : 'numbered'
      );
      if (listStyle !== 'disc' && listStyle !== 'decimal') {
        listItem.setAttribute('data-editor-html-list-style', listStyle);
      }
      // Each Word list counts on its own across other blocks, as a Plate list
      // does, so only a marker that differs from that count becomes a restart.
      const listId = identity?.[1] ?? 'word';
      const count = countByList.get(listId) ?? { last: [], open: [] };

      countByList.set(listId, count);
      count.open.length = Math.min(count.open.length, indent + 1);
      listItem.setAttribute('data-editor-html-list-id', listId);
      if (listStyle !== 'disc') {
        const ordinal = parseListOrdinal(markerText, listStyle);
        const expected = count.open[indent] ? count.last[indent] + 1 : 1;

        if (ordinal !== undefined && ordinal !== expected) {
          listItem.setAttribute(
            'data-editor-html-list-restart',
            String(ordinal)
          );
        }
        count.last[indent] = ordinal ?? expected;
        count.open[indent] = true;
      }
      listItem.replaceChildren(...clonedElement.childNodes);
      element.replaceWith(listItem);

      return;
    }

    const indent = getIndent(htmlElement, 'marginLeft');

    if (indent) {
      htmlElement.setAttribute('data-editor-html-indent', String(indent));
    }
    if (htmlElement.style.textIndent) {
      htmlElement.style.removeProperty('text-indent');
    }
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

  if (oversizedImage) {
    leftOut.push('Oversized Word pictures were left out.');
  }

  return { blobMap, exceededLimits: false, html, leftOut };
};

const hasSlicePayload = (nodes: readonly Descendant[]): boolean =>
  nodes.some((node) => {
    if (isTextNode(node)) return node.text.length > 0;
    if (node.type !== 'paragraph') return true;
    return hasSlicePayload(node.children);
  });

const EMPTY_SLICE: ContentSlice = Object.freeze({
  content: Object.freeze([]),
  openEnd: 0,
  openStart: 0,
});

const cleanWordSlice = (
  slice: ContentSlice,
  markers: EquationMarkers,
  equationKinds: Readonly<{
    allowsBlockReplacement: (node: EditorElement) => boolean;
    allowsChild: (parentType: string | undefined, childType: string) => boolean;
    block: boolean;
    blockType?: string;
    inline: boolean;
    inlineType?: string;
  }>
): ContentSlice => {
  const clean = (nodes: readonly Descendant[]) =>
    materializeEquations(nodes, markers, equationKinds);

  return {
    ...slice,
    content: clean(slice.content),
    ...(slice.roots
      ? {
          roots: Object.fromEntries(
            Object.entries(slice.roots).map(([root, children]) => [
              root,
              clean(children),
            ])
          ),
        }
      : {}),
  };
};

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
        fitsHtmlByteLimit(data) &&
        OFFICE_HTML_MARKER_PATTERN.test(data),
      decode: (context) => {
        const { data, editor, registry, report, snapshot } = context;
        if (!hasDocxDomParser()) return null;
        const document = parseDocxHtml(normalizeWordClipboardHtml(data));

        if (!isOfficeDocument(document)) return null;
        const markers = createEquationMarkers(data);
        const allowUploadBlobs = Boolean(
          editor?.state.plugins.pluginKeys.has('upload')
        );
        const prepared = prepareWordHtml(
          document,
          data,
          snapshot?.getData('text/rtf') ?? '',
          markers,
          allowUploadBlobs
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

        const htmlPort = editor?.getPort(EditorHtmlApiPort);
        const parsed = htmlPort?.parseSlice(prepared.html, {
          limits: { maxBytes: Number.MAX_SAFE_INTEGER },
          lossPolicy: 'allow',
        }) as ParsedHtmlSliceResult | null | undefined;

        const rawSlice = parsed?.ok ? parsed.slice : null;
        const restoredContent = rawSlice
          ? restoreBlobUrls(rawSlice.content, prepared.blobMap)
          : null;
        const hasContent =
          restoredContent !== null && hasSlicePayload(restoredContent);
        const slice: ContentSlice | null =
          rawSlice && restoredContent
            ? {
                ...rawSlice,
                content: hasContent ? restoredContent : Object.freeze([]),
                ...(rawSlice.roots
                  ? {
                      roots: Object.fromEntries(
                        Object.entries(rawSlice.roots).map(
                          ([root, children]) => [
                            root,
                            restoreBlobUrls(children, prepared.blobMap),
                          ]
                        )
                      ),
                    }
                  : {}),
              }
            : null;

        if (!leftSomethingOut && !slice?.content.length) return null;
        for (const message of prepared.leftOut) {
          report?.({ impact: 'lossy', message });
        }
        if (parsed?.diagnostics) {
          for (const diagnostic of parsed.diagnostics) {
            if (typeof diagnostic.message === 'string') {
              report?.({
                impact: diagnostic.impact ?? 'lossy',
                message: diagnostic.message,
              });
            }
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
        const allowsChild = (
          parentType: string | undefined,
          childType: string
        ) => {
          if (!compiledSchema) return true;
          if (parentType !== undefined) {
            if (
              parentType === 'codeBlock' ||
              parentType === 'code_block' ||
              compiledSchema.getElementSlicePolicy?.(parentType)?.plainText
            ) {
              return false;
            }
            return compiledSchema.allowsElementType(parentType, childType);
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
        };

        return cleanWordSlice(slice, markers, {
          allowsBlockReplacement: (node) =>
            compiledSchema
              ? !compiledSchema.isVoid(node.type) &&
                !compiledSchema.isInline(node.type) &&
                !compiledSchema.getElementSlicePolicy?.(node.type)?.plainText &&
                node.type !== 'codeBlock' &&
                node.type !== 'code_block'
              : true,
          allowsChild,
          block: blockType !== undefined,
          ...(blockType ? { blockType } : {}),
          inline: inlineType !== undefined,
          ...(inlineType ? { inlineType } : {}),
        });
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
