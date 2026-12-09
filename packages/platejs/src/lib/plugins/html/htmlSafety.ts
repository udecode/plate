import {
  decideUrl,
  isScriptCapableUrl,
  isScriptUrl,
  type UrlRole,
} from '../../../internal/utils/urlPolicy';
import { isCssWhitespaceCode } from './cssLexer.internal';
import { isResourceBearingCss } from './cssSafety.internal';
import {
  domAttributeNames,
  domAttributes,
  domCreateElement,
  domCreateTextNode,
  domFirstChild,
  domGetAttribute,
  domNamespaceURI,
  domNextSibling,
  domNodeType,
  domOwnerDocument,
  domParentElement,
  domRemove,
  domRemoveAttribute,
  domReplaceChildren,
  domReplaceWith,
  domSetAttribute,
  domTagName,
  MATHML_ELEMENTS,
} from './htmlDom';
import { MATHML_FIRST_CHILD_DRAWN } from './htmlLimits.internal';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML';
const MATHML_URL_ATTRIBUTES = new Set([
  'altimg',
  'definitionurl',
  'href',
  'src',
  'xlink:href',
]);

/** Elements removed with their subtree wherever HTML is read or written. */
export const HTML_UNSAFE_TAGS: ReadonlySet<string> = new Set([
  'base',
  'embed',
  'link',
  'meta',
  'object',
  'script',
  'style',
  'title',
]);

const NON_RENDERING_TAGS = new Set([
  'base',
  'link',
  'meta',
  'script',
  'style',
  'template',
  'title',
]);

export const trimHtmlWhitespace = (
  value: string,
  work?: { steps: number }
): string => {
  let start = 0;
  let end = value.length;
  let steps = 0;

  while (start < end && isCssWhitespaceCode(value.charCodeAt(start))) {
    start += 1;
    steps += 1;
  }
  while (end > start && isCssWhitespaceCode(value.charCodeAt(end - 1))) {
    end -= 1;
    steps += 1;
  }
  if (work) work.steps += steps + 2;

  return start === 0 && end === value.length ? value : value.slice(start, end);
};

export type HtmlUnsafeRemoval = Readonly<{
  /**
   * `unwrapped` when a link loses its destination and keeps its label, a loss
   * that warns under every policy; `removed` otherwise.
   */
  action: 'removed' | 'unwrapped';
  /** Whether the removal also dropped content a reader would have seen. */
  impact: 'lossless' | 'lossy';
  kind: 'attribute' | 'element' | 'style' | 'url';
  message: string;
}>;

/** Keep the attribute, keep it with a normalized value, or remove it. */
type HtmlAttributeDecision =
  | Readonly<{ removal: HtmlUnsafeRemoval }>
  | Readonly<{ value: string }>
  | undefined;

const urlRole = (tag: string, name: string): UrlRole | undefined => {
  if (name === 'href' || name === 'xlink:href') return 'navigation';
  if (name === 'poster') return 'image';
  if (name !== 'src') return undefined;
  if (tag === 'img') return 'image';

  return tag === 'iframe' || tag === 'frame' ? 'embed' : 'media';
};

export type HtmlMathmlPlace = 'hidden' | 'inside' | 'outside';

/**
 * Decide whether an element is removed with its subtree. `isDecorative` is
 * read only for a removal: content hidden from assistive technology is not
 * content a reader loses.
 */
export const decideHtmlElement = (
  namespace: string | null,
  tag: string,
  isDecorative: () => boolean,
  mathml?: HtmlMathmlPlace
): HtmlUnsafeRemoval | undefined => {
  const isHtml = namespace === HTML_NAMESPACE;
  const inMath = mathml === 'inside' || mathml === 'hidden';

  // The HTML parser puts an element inside a MathML token, such as KaTeX's
  // `<mo><mrow>`, in the HTML namespace.
  if (
    mathml &&
    MATHML_ELEMENTS.has(tag) &&
    (namespace === MATHML_NAMESPACE || (inMath && isHtml))
  ) {
    return undefined;
  }
  if (!inMath && isHtml && !HTML_UNSAFE_TAGS.has(tag)) {
    return undefined;
  }

  return Object.freeze({
    action: 'removed' as const,
    impact:
      mathml === 'hidden' ||
      (isHtml && NON_RENDERING_TAGS.has(tag)) ||
      isDecorative()
        ? ('lossless' as const)
        : ('lossy' as const),
    kind: 'element' as const,
    message: inMath
      ? `Removed <${tag}> from inside <math>.`
      : `Removed unsafe HTML element <${tag}>.`,
  });
};

/**
 * Decide one attribute by its sink: `href` navigates, `src` and `poster` load
 * a resource of the element's role, and handlers, inline documents, form
 * targets, image candidate lists and resource-bearing CSS never survive.
 */
export const decideHtmlAttribute = (
  tag: string,
  rawName: string,
  value: string,
  inMath = false
): HtmlAttributeDecision => {
  const name = rawName.toLowerCase();
  const remove = (
    kind: HtmlUnsafeRemoval['kind'],
    impact: HtmlUnsafeRemoval['impact'],
    action: HtmlUnsafeRemoval['action'] = 'removed'
  ) =>
    Object.freeze({
      removal: Object.freeze({
        action,
        impact,
        kind,
        message: `Removed unsafe HTML attribute "${rawName}" from <${tag}>.`,
      }),
    });

  if (name.startsWith('on')) return remove('attribute', 'lossless');
  if (name === 'srcdoc') return remove('attribute', 'lossy');
  if (name === 'action' || name === 'formaction' || name === 'srcset') {
    return remove('url', 'lossless');
  }
  if (name === 'style') {
    return isResourceBearingCss(value) ? remove('style', 'lossy') : undefined;
  }
  if (inMath && MATHML_ELEMENTS.has(tag) && MATHML_URL_ATTRIBUTES.has(name)) {
    return remove('url', 'lossless');
  }
  const role = urlRole(tag, name);

  if (!role) return undefined;
  const url = trimHtmlWhitespace(value);
  const decision = decideUrl(role, url);

  if (decision.ok || decision.reason === 'empty') {
    return url === value ? undefined : Object.freeze({ value: url });
  }

  // A label outlives its destination, so that loss warns; only a destination
  // that could run script loses nothing. A script resource never rendered.
  return role === 'navigation'
    ? remove('url', isScriptCapableUrl(url) ? 'lossless' : 'lossy', 'unwrapped')
    : remove('url', isScriptUrl(url) ? 'lossless' : 'lossy');
};

const isAriaHidden = (element: Element) => {
  for (
    let current: Element | null = element;
    current;
    current = domParentElement(current)
  ) {
    if (
      domGetAttribute(current, 'aria-hidden')?.trim().toLowerCase() === 'true'
    ) {
      return true;
    }
  }

  return false;
};

const hasMathAncestor = (element: Element | null) => {
  for (
    let current: Element | null = element;
    current;
    current = domParentElement(current)
  ) {
    if (domTagName(current).toLowerCase() === 'math') return true;
  }

  return false;
};

const neutralizeFormElement = (form: Element) => {
  const ownerDocument = domOwnerDocument(form);

  if (!ownerDocument) return;
  const replacement = domCreateElement(ownerDocument, 'div');

  for (const name of domAttributeNames(form)) {
    const value = domGetAttribute(form, name);

    if (value === null) continue;
    try {
      replacement.setAttribute(name, value);
    } catch {
      // Skip attribute names rejected by the host DOM engine.
    }
  }
  while (true) {
    const child = domFirstChild(form);

    if (!child) break;
    replacement.appendChild(child);
  }
  domReplaceWith(form, replacement);
};

/**
 * Remove unsafe elements and attributes from `root` and its descendants,
 * including template contents, and replace descendant `<form>` elements with
 * neutral `<div>` containers so named form controls cannot shadow DOM
 * properties downstream. `report` runs before each removal, while the element
 * is still in place. An image whose source is removed leaves its alt text, as
 * a browser shows for an image that cannot load.
 */
export const sanitizeHtmlDom = (
  root: Element,
  report: (element: Element, removal: HtmlUnsafeRemoval) => void,
  options?: Readonly<{ admitsMathml?: boolean }>
) => {
  const admitsMathml = options?.admitsMathml ?? false;
  const resolveElementMathmlPlace = (
    tag: string,
    parentPlace: HtmlMathmlPlace | undefined,
    hiddenByParent: boolean
  ): HtmlMathmlPlace | undefined => {
    if (!parentPlace) return undefined;
    if (parentPlace === 'outside') {
      return tag === 'math' ? 'outside' : undefined;
    }

    return hiddenByParent ? 'hidden' : parentPlace;
  };
  const sanitizeAttributes = (
    element: Element,
    tag: string,
    inMath: boolean
  ) => {
    if (domAttributes(element).length === 0) return false;
    let removedSource = false;

    for (const name of domAttributeNames(element)) {
      const decision = decideHtmlAttribute(
        tag,
        name,
        domGetAttribute(element, name) ?? '',
        inMath
      );

      if (!decision) continue;
      if ('value' in decision) {
        domSetAttribute(element, name, decision.value);
        continue;
      }
      report(element, decision.removal);
      domRemoveAttribute(element, name);
      removedSource ||= name.toLowerCase() === 'src';
    }

    return removedSource;
  };
  const sanitizeChildren = (
    parent: Element | DocumentFragment,
    mathml: HtmlMathmlPlace | undefined,
    parentHidesLaterChildren = false
  ) => {
    let isFirstElement = true;
    let cursor = domFirstChild(parent);

    while (cursor) {
      const next = domNextSibling(cursor);
      const cursorType = domNodeType(cursor);

      if (cursorType === 8) {
        domRemove(cursor);
        cursor = next;
        continue;
      }
      if (cursorType !== 1) {
        cursor = next;
        continue;
      }
      const element = cursor as Element;
      const tag = domTagName(element).toLowerCase();
      const namespace = domNamespaceURI(element);
      const hiddenByParent = parentHidesLaterChildren && !isFirstElement;

      isFirstElement = false;
      const place = resolveElementMathmlPlace(tag, mathml, hiddenByParent);
      const removal = decideHtmlElement(
        namespace,
        tag,
        () => isAriaHidden(element),
        place
      );

      if (removal) {
        report(element, removal);
        domRemove(element);
        cursor = next;
        continue;
      }
      const entersMathml =
        place === 'outside' &&
        (namespace === MATHML_NAMESPACE || tag === 'math');
      const readAsMathml =
        entersMathml || place === 'inside' || place === 'hidden';

      if (sanitizeAttributes(element, tag, readAsMathml) && tag === 'img') {
        const alt = domGetAttribute(element, 'alt');
        const ownerDocument = domOwnerDocument(element);

        if (alt && ownerDocument) {
          domReplaceWith(element, domCreateTextNode(ownerDocument, alt));
        } else {
          domRemove(element);
        }
        cursor = next;
        continue;
      }
      const childPlace = entersMathml ? 'inside' : (place ?? mathml);
      const hidesLater =
        (childPlace === 'inside' || childPlace === 'hidden') &&
        MATHML_FIRST_CHILD_DRAWN.has(tag);

      sanitizeContent(element, tag, childPlace, hidesLater);
      if (tag === 'form' && namespace === HTML_NAMESPACE) {
        neutralizeFormElement(element);
      } else if (
        (tag === 'img' || tag === 'iframe') &&
        namespace === HTML_NAMESPACE
      ) {
        domRemoveAttribute(element, 'name');
      }
      cursor = next;
    }
  };
  const sanitizeContent = (
    element: Element,
    tag: string,
    mathml: HtmlMathmlPlace | undefined,
    hidesLaterChildren = false
  ) => {
    sanitizeChildren(element, mathml, hidesLaterChildren);
    if (tag === 'template' && 'content' in element) {
      sanitizeChildren((element as HTMLTemplateElement).content, undefined);
    }
  };
  const tag = domTagName(root).toLowerCase();
  const rootNamespace = domNamespaceURI(root);
  const rootPlace: HtmlMathmlPlace | undefined = admitsMathml
    ? hasMathAncestor(domParentElement(root))
      ? isAriaHidden(root)
        ? 'hidden'
        : 'inside'
      : tag === 'math'
        ? 'outside'
        : undefined
    : undefined;
  const removal = decideHtmlElement(
    rootNamespace,
    tag,
    () => isAriaHidden(root),
    rootPlace
  );

  // The caller holds the root, so an unsafe root is emptied instead of removed.
  if (removal) {
    report(root, removal);
    domReplaceChildren(root);
    for (const name of domAttributeNames(root)) {
      domRemoveAttribute(root, name);
    }

    return;
  }
  const rootEntersMathml =
    rootPlace === 'outside' &&
    (rootNamespace === MATHML_NAMESPACE || tag === 'math');
  const rootInMath =
    rootEntersMathml || rootPlace === 'inside' || rootPlace === 'hidden';

  sanitizeAttributes(root, tag, rootInMath);
  if ((tag === 'img' || tag === 'iframe') && rootNamespace === HTML_NAMESPACE) {
    domRemoveAttribute(root, 'name');
  }
  const rootChildPlace: HtmlMathmlPlace | undefined = rootEntersMathml
    ? 'inside'
    : (rootPlace ?? (admitsMathml ? 'outside' : undefined));
  const rootHidesLater =
    (rootChildPlace === 'inside' || rootChildPlace === 'hidden') &&
    MATHML_FIRST_CHILD_DRAWN.has(tag);

  sanitizeContent(root, tag, rootChildPlace, rootHidesLater);
};
