import {
  isHtmlBlockElement,
  isHtmlComment,
  isHtmlText,
  postCleanHtml,
  removeHtmlNodesBetweenComments,
  traverseHtmlElements,
  traverseHtmlNode,
} from '../../html/html-dom.internal';
import { splitCssDeclarations } from '../../interchange';
import { parseCssDeclaration } from '../../interchange/css-safety';
import { cleanWordHtmlImageElements } from './wordRtfImages.internal';
import { normalizeWordTableStyles } from './wordTableStyles.internal';

const MAX_MSO_TAB_COUNT = 32;
const ALLOWED_EMPTY_ELEMENTS = new Set([
  'BR',
  'COL',
  'COLGROUP',
  'IMG',
  'TD',
  'TH',
]);
const MSO_LIST_IGNORE_PATTERN = /mso-list:\s*ignore/gi;

const replaceTagName = (element: Element, tagName: string): Element => {
  const replacement = element.ownerDocument.createElement(tagName);

  replacement.replaceChildren(...element.childNodes);
  for (const { name, value } of element.attributes) {
    replacement.setAttribute(name, value);
  }
  element.replaceWith(replacement);

  return replacement;
};

export const isWordHtml = (body: HTMLElement): boolean => {
  let result = false;

  traverseHtmlElements(body, (element) => {
    result ||=
      (element.getAttribute('style') ?? '').includes('mso-') ||
      Array.from(element.classList).some((className) =>
        className.startsWith('Mso')
      );

    return !result;
  });

  return result;
};

const isEmptyWordParagraph = (element: Element): boolean =>
  element.children.length === 1 &&
  element.firstElementChild !== null &&
  ((element.firstElementChild.nodeName === 'O:P' &&
    element.firstElementChild.textContent === '\u00A0') ||
    isEmptyWordParagraph(element.firstElementChild));

const normalizeWordElements = (rootNode: Node): void => {
  traverseHtmlElements(rootNode, (element) => {
    if (element.tagName === 'P') {
      if (isEmptyWordParagraph(element)) element.innerHTML = '';
      if (element.parentNode && element.classList.contains('MsoQuote')) {
        const replacement = replaceTagName(element, 'blockquote');

        if (!replacement.nextSibling) normalizeWordElements(replacement);

        return false;
      }
    }

    const style = element.getAttribute('style');

    if (element.tagName === 'SPAN' && style) {
      for (const declaration of splitCssDeclarations(style, {
        stripComments: true,
      })) {
        const parsed = parseCssDeclaration(declaration);
        if (!parsed) continue;
        if (
          parsed.property === 'mso-spacerun' &&
          parsed.value.toLowerCase() === 'yes'
        ) {
          element.replaceWith(
            element.ownerDocument.createTextNode(
              ' '.repeat((element.textContent ?? '').length)
            )
          );

          return false;
        }
        if (parsed.property === 'mso-tab-count') {
          const parsedCount = Number.parseInt(parsed.value, 10);
          const safeCount =
            Number.isFinite(parsedCount) && parsedCount > 0
              ? Math.min(parsedCount, MAX_MSO_TAB_COUNT)
              : 0;

          element.replaceWith(
            element.ownerDocument.createTextNode('\t'.repeat(safeCount))
          );

          return false;
        }
      }
    }

    if (style) {
      const normalized = style.replaceAll(
        MSO_LIST_IGNORE_PATTERN,
        'mso-list:Ignore'
      );

      if (normalized !== style) element.setAttribute('style', normalized);
    }

    return true;
  });
};

// cleanWordHtml wraps its output in pre-wrap, which keeps every space, so the
// whitespace Word writes between tags goes first: a line-wrapped run beside
// any element, and any run beside a block.
const isMarkupWhitespace = (node: Text): boolean => {
  const {
    data,
    nextElementSibling: next,
    previousElementSibling: previous,
  } = node;

  if (data.trim().length > 0) return false;
  if (data.startsWith('\n')) {
    return Boolean(
      previous ||
      next ||
      (node.parentElement?.tagName === 'BODY' && !node.previousSibling)
    );
  }

  return (
    !data.includes('\u00A0') &&
    [previous, next].some((sibling) => sibling && isHtmlBlockElement(sibling))
  );
};

export const normalizeWordClipboardHtml = (html: string): string => {
  const endIndex = html.lastIndexOf('</html>');
  const withoutTrailing =
    endIndex === -1 ? html : html.slice(0, endIndex + '</html>'.length);
  const startIndex = withoutTrailing.indexOf('<html');

  return (
    startIndex === -1 ? withoutTrailing : withoutTrailing.slice(startIndex)
  ).replaceAll(/\r\n|\r/g, '\n');
};

export const cleanWordHtmlDocument = (
  document: Document,
  rtf: string,
  options?: Readonly<{
    forceOffice?: boolean;
    onOversizedImage?: () => void;
    originalHtml?: string;
  }>
): string => {
  const { body } = document;

  if (!options?.forceOffice && !rtf && !isWordHtml(body)) {
    return options?.originalHtml ?? body.innerHTML;
  }

  traverseHtmlElements(body, (element) => {
    if (
      element.tagName === 'SPAN' &&
      element.classList.contains('MsoFootnoteReference')
    ) {
      const replacement = document.createElement('sup');

      replacement.textContent = (element.textContent ?? '')
        .trim()
        .replaceAll(/[[\]]/g, '');
      element.replaceWith(replacement);

      return false;
    }

    return true;
  });

  cleanWordHtmlImageElements(document, rtf, body, options?.onOversizedImage);

  const removeIfEmpty = (element: Element): void => {
    if (
      ALLOWED_EMPTY_ELEMENTS.has(element.nodeName) ||
      element.innerHTML.trim()
    ) {
      return;
    }

    const { parentElement } = element;

    element.remove();
    if (parentElement) removeIfEmpty(parentElement);
  };

  traverseHtmlElements(body, (element) => {
    removeIfEmpty(element);

    return true;
  });

  normalizeWordElements(body);

  traverseHtmlNode(body, (node) => {
    if (!isHtmlText(node)) return true;
    if (isMarkupWhitespace(node)) {
      node.remove();

      return true;
    }

    node.data = node.data.replaceAll(/\n\s*/g, '\n');
    if (!/[\r\n\u00A0]/.test(node.data)) return true;

    if (
      !node.data.includes(' ') &&
      !node.data.trim() &&
      !node.data.includes('\n')
    ) {
      if (node.data === '\u00A0') node.data = ' ';
      else node.remove();

      return true;
    }

    if (node.previousSibling?.nodeName === 'BR' && node.parentElement) {
      node.previousSibling.remove();
      node.data = `\n${node.data.replace(/^[\n\r]+/, '').replaceAll(/[\n\r]/g, ' ')}`;
    } else {
      node.data = node.data.replaceAll(/[\n\r]/g, ' ');
    }

    return true;
  });

  traverseHtmlElements(body, (element) => {
    if (element.tagName !== 'BR') return true;
    if (
      element.nextSibling &&
      isHtmlComment(element.nextSibling) &&
      element.nextSibling.data === '[if !supportLineBreakNewLine]'
    ) {
      removeHtmlNodesBetweenComments(
        element.nextSibling,
        '[if !supportLineBreakNewLine]',
        '[endif]'
      );
    }
    element.parentElement?.replaceChild(document.createTextNode('\n'), element);

    return false;
  });

  traverseHtmlElements(body, (element) => {
    if (element.tagName !== 'A') return true;

    const href = element.getAttribute('href');

    if (!href || href.startsWith('#')) {
      element.replaceWith(...element.childNodes);
    } else if (element.querySelector('img')) {
      for (const span of element.querySelectorAll('span')) {
        if (!span.textContent) span.replaceWith(...span.childNodes);
      }
    }

    return true;
  });

  traverseHtmlElements(body, (element) => {
    if (element.tagName !== 'FONT') return true;

    if (element.textContent) replaceTagName(element, 'span');
    else element.remove();

    return true;
  });

  normalizeWordTableStyles(body);

  traverseHtmlElements(body, (element) => {
    const htmlElement = element as HTMLElement;

    // Strip white-space (e.g. Excel nowrap) so pre-wrap preserves line feeds.
    if (htmlElement.style.whiteSpace) {
      htmlElement.style.removeProperty('white-space');
    }

    if (
      !element.hasAttribute('style') ||
      !isHtmlBlockElement(htmlElement) ||
      htmlElement.nodeName === 'TABLE' ||
      Array.from(htmlElement.querySelectorAll('*')).some(isHtmlBlockElement)
    ) {
      return true;
    }

    const { color, fontFamily, fontSize, fontStyle, textDecoration } =
      htmlElement.style;

    if (!color && !fontFamily && !fontSize && !fontStyle && !textDecoration) {
      return true;
    }

    const span = document.createElement('span');

    if (
      !['inherit', 'initial', 'transparent', 'windowtext'].includes(
        color.toLowerCase()
      )
    ) {
      span.style.color = color;
    }
    span.style.fontFamily = fontFamily;
    span.style.fontSize = fontSize;
    if (!['inherit', 'initial', 'normal'].includes(fontStyle.toLowerCase())) {
      span.style.fontStyle = fontStyle;
    }
    span.style.textDecoration = textDecoration;

    span.replaceChildren(...htmlElement.childNodes);
    htmlElement.replaceChildren(span);

    return true;
  });

  const preformattedWrapper = document.createElement('div');
  preformattedWrapper.style.whiteSpace = 'pre-wrap';
  preformattedWrapper.replaceChildren(...body.childNodes);

  return postCleanHtml(preformattedWrapper.outerHTML);
};
