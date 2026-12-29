import {
  getHtmlComments,
  isHtmlComment,
  removeHtmlNodesBetweenComments,
  traverseHtmlNode,
  withinDomParseLimits,
} from '../../../html/html-dom.internal';
import { DEFAULT_TEXT_PARSE_LIMITS } from '../../../html/htmlLimits.internal';
import { inlineHtmlDocumentStyleRules } from '../../../html/htmlStyleInlineCore.internal';
import {
  cleanWordHtmlDocument,
  isWordHtml,
} from '../../html/cleanWordHtml.internal';
import { stashUploadBlobImages } from '../../html/wordRtfImages.internal';
import { MARKER_END, MARKER_START } from '../../internal/markerCharacters';
import {
  type EquationMarkers,
  parseClipboardEquation,
} from '../../internal/wordMath';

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

export const createEquationMarkers = (html: string): EquationMarkers => {
  let tag = 'WordPasteEquation';
  while (html.includes(tag)) tag += 'x';

  return {
    block: `${MARKER_START}${tag}-block${MARKER_END}`,
    end: `${MARKER_START}${tag}-end${MARKER_END}`,
    inline: `${MARKER_START}${tag}-inline${MARKER_END}`,
  };
};

// Excel holds its cell formatting and mso- markers in its style block, so its
// cells carry no inline Word markers until Word paste inlines that block.
export const isOfficeDocument = (document: Document): boolean =>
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

const parseAlphaOrdinal = (value: string) =>
  Array.from(value.toLowerCase()).reduce(
    (ordinal, character) =>
      ordinal * 26 + character.charCodeAt(0) - 'a'.charCodeAt(0) + 1,
    0
  );

const parseRomanOrdinal = (value: string) => {
  const characters = Array.from(value.toLowerCase());
  return characters.reduce((ordinal, character, index) => {
    const current = ROMAN_VALUES[character] ?? 0;
    const next = ROMAN_VALUES[characters[index + 1] ?? ''] ?? 0;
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

const getDeclaredListStyles = (html: string) => {
  const styles = new Map<string, string>();
  for (const match of html.matchAll(LIST_DECLARATION_PATTERN)) {
    const format = MSO_LEVEL_NUMBER_FORMAT_PATTERN.exec(match[3])?.[1]
      .trim()
      .toLowerCase();
    const style = format ? DECLARED_LIST_STYLES.get(format) : undefined;
    if (style) styles.set(`${match[1]}:${match[2]}`, style);
  }
  return styles;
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

  for (const element of toRemove) element.remove();
  for (const range of ranges) {
    removeHtmlNodesBetweenComments(body, range, '[endif]');
  }
  for (const element of toUnwrap) element.replaceWith(...element.childNodes);

  return leftOut;
};

const getMarginLeftIndent = (element: HTMLElement): number => {
  const value = element.style.marginLeft;
  if (!value || value.startsWith('-')) return 0;
  const raw = value.replace(NON_NUMERIC_PATTERN, '');
  const parsed = Number.parseFloat(raw.startsWith('.') ? `0${raw}` : raw);
  return parsed
    ? Math.round(value.includes('in') ? parsed * 2 : parsed / 36)
    : 0;
};

const inferWordListStyle = (
  marker: string | undefined,
  declaredListStyle: string | undefined
): string => {
  if (declaredListStyle) return declaredListStyle;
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

export const prepareWordHtml = (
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
  if (
    !withinDomParseLimits(
      [body],
      DEFAULT_TEXT_PARSE_LIMITS.maxNodes,
      DEFAULT_TEXT_PARSE_LIMITS.maxDepth
    )
  ) {
    return {
      blobMap: new Map(),
      exceededLimits: true,
      html: '',
      leftOut: processLeftOutPayloads(body, false),
    };
  }

  inlineHtmlDocumentStyleRules(document);
  const leftOut = processLeftOutPayloads(body, true);
  if (markWordEquations(body, markers).unread) {
    leftOut.push('Word equations were left out.');
  }

  const orderedStyleBySequence = new Map<string, string>();
  const countByList = new Map<string, { last: number[]; open: boolean[] }>();
  const declaredListStyles = getDeclaredListStyles(input);

  body.querySelectorAll('p, h1, h2, h3, h4, h5, h6').forEach((element) => {
    const htmlElement = element as HTMLElement;
    const style = element.getAttribute('style') ?? '';
    const ignoreElements = Array.from(
      element.querySelectorAll<HTMLElement>('[style]')
    ).filter((child) =>
      MSO_LIST_IGNORE_PATTERN.test(child.getAttribute('style') ?? '')
    );

    // Firefox's CSS parser drops the mso-list style on copy, while the
    // marker's conditional comment survives.
    if (
      getHtmlComments(element).includes('[if !supportLists]') ||
      (MSO_LIST_PATTERN.test(style) && ignoreElements.length > 0)
    ) {
      const markerText =
        ignoreElements[0]?.textContent?.trim() ??
        element.textContent?.trimStart() ??
        '';
      const listItem = document.createElement(
        element.tagName === 'P' ? 'li' : element.tagName.toLowerCase()
      );

      for (const { name, value } of element.attributes) {
        listItem.setAttribute(name, value);
      }
      // Word hangs the marker into the margin with it, and Plate places that itself.
      listItem.style.removeProperty('text-indent');
      removeHtmlNodesBetweenComments(element, '[if !supportLists]', '[endif]');
      for (const child of ignoreElements) child.remove();

      const level = LEVEL_PATTERN.exec(style)?.[1];
      const visualIndent = getMarginLeftIndent(htmlElement);
      const indent = level
        ? Math.max(Number.parseInt(level, 10), visualIndent)
        : Math.max(1, visualIndent);
      listItem.setAttribute('data-editor-html-indent', String(indent));

      const identity = LIST_IDENTITY_PATTERN.exec(style);
      const declaredListStyle =
        identity?.[1] && level
          ? declaredListStyles.get(`${identity[1]}:${level}`)
          : undefined;
      const marker = LIST_MARKER_PATTERN.exec(markerText)?.[1]
        .split('.')
        .at(-1);
      let listStyle = inferWordListStyle(marker, declaredListStyle);
      const sequenceKey = `${identity?.[1] ?? 'list'}:${identity?.[2] ?? ''}:${indent}`;
      const previousStyle = orderedStyleBySequence.get(sequenceKey);

      if (
        (previousStyle === 'lower-alpha' && listStyle === 'lower-roman') ||
        (previousStyle === 'upper-alpha' && listStyle === 'upper-roman')
      ) {
        listStyle = previousStyle;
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
      listItem.replaceChildren(...element.childNodes);
      element.replaceWith(listItem);
      return;
    }

    const indent = getMarginLeftIndent(htmlElement);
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
