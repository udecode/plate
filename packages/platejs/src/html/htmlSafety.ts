import { isResourceBearingCss } from '../interchange/css-safety';
import {
  type InterchangeUrlRole as UrlRole,
  decideInterchangeUrl as decideUrl,
  isScriptCapableUrl,
  isScriptUrl,
} from '../interchange/url-policy';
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
  hasMathAncestor,
  MATHML_ELEMENTS,
} from './html-dom.internal';
import { words } from './html-scan';
import { MATHML_FIRST_CHILD_DRAWN } from './htmlLimits.internal';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML';
const MATHML_URL_ATTRIBUTES = words('altimg definitionurl href src xlink:href');

/** Elements removed with their subtree wherever HTML is read or written. */
export const HTML_UNSAFE_TAGS: ReadonlySet<string> = words(
  'base embed link meta object script style title'
);
const NON_RENDERING_TAGS = words('base link meta script style template title');

const trimHtmlWhitespace = (v: string) =>
  v.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');

export type HtmlUnsafeRemoval = Readonly<{
  action: 'removed' | 'unwrapped';
  impact: 'lossless' | 'lossy';
  kind: 'attribute' | 'element' | 'style' | 'url';
  message: string;
}>;

type HtmlAttributeDecision =
  | Readonly<{ removal: HtmlUnsafeRemoval }>
  | Readonly<{ value: string }>
  | undefined;

const urlRole = (tag: string, name: string): UrlRole | undefined =>
  name === 'href' || name === 'xlink:href'
    ? 'navigation'
    : name === 'poster'
      ? 'image'
      : name !== 'src'
        ? undefined
        : tag === 'img'
          ? 'image'
          : tag === 'iframe' || tag === 'frame'
            ? 'embed'
            : 'media';

export type HtmlMathmlPlace = 'hidden' | 'inside' | 'outside';

export const decideHtmlElement = (
  namespace: string | null,
  tag: string,
  isDecorative: () => boolean,
  mathml?: HtmlMathmlPlace
): HtmlUnsafeRemoval | undefined => {
  const isHtml = namespace === HTML_NAMESPACE;
  const inMath = mathml === 'inside' || mathml === 'hidden';
  if (
    (mathml &&
      MATHML_ELEMENTS.has(tag) &&
      (namespace === MATHML_NAMESPACE || (inMath && isHtml))) ||
    (!inMath && isHtml && !HTML_UNSAFE_TAGS.has(tag))
  ) {
    return undefined;
  }
  return {
    action: 'removed',
    impact:
      mathml === 'hidden' ||
      (isHtml && NON_RENDERING_TAGS.has(tag)) ||
      isDecorative()
        ? 'lossless'
        : 'lossy',
    kind: 'element',
    message: inMath
      ? `Removed <${tag}> from inside <math>.`
      : `Removed unsafe HTML element <${tag}>.`,
  };
};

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
  ) => ({
    removal: {
      action,
      impact,
      kind,
      message: `Removed unsafe HTML attribute "${rawName}" from <${tag}>.`,
    },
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
    return url === value ? undefined : { value: url };
  }
  return role === 'navigation'
    ? remove('url', isScriptCapableUrl(url) ? 'lossless' : 'lossy', 'unwrapped')
    : remove('url', isScriptUrl(url) ? 'lossless' : 'lossy');
};

const isAriaHidden = (element: Element) => {
  for (let cur: Element | null = element; cur; cur = domParentElement(cur)) {
    if (domGetAttribute(cur, 'aria-hidden')?.trim().toLowerCase() === 'true') {
      return true;
    }
  }
  return false;
};

const neutralizeFormElement = (form: Element) => {
  const doc = domOwnerDocument(form);
  if (!doc) return;
  const div = domCreateElement(doc, 'div');
  for (const name of domAttributeNames(form)) {
    const v = domGetAttribute(form, name);
    if (v === null) continue;
    try {
      div.setAttribute(name, v);
    } catch {
      // Skip attribute names rejected by the host DOM engine.
    }
  }
  for (let c = domFirstChild(form); c; c = domFirstChild(form)) {
    div.appendChild(c);
  }
  domReplaceWith(form, div);
};

export const sanitizeHtmlDom = (
  root: Element,
  report: (element: Element, removal: HtmlUnsafeRemoval) => void,
  options?: Readonly<{ admitsMathml?: boolean }>
) => {
  const admitsMathml = options?.admitsMathml ?? false;
  const sanitizeAttributes = (el: Element, tag: string, inMath: boolean) => {
    if (!domAttributes(el).length) return false;
    let removedSource = false;
    for (const name of domAttributeNames(el)) {
      const decision = decideHtmlAttribute(
        tag,
        name,
        domGetAttribute(el, name) ?? '',
        inMath
      );
      if (!decision) continue;
      if ('value' in decision) {
        domSetAttribute(el, name, decision.value);
        continue;
      }
      report(el, decision.removal);
      domRemoveAttribute(el, name);
      removedSource ||= name.toLowerCase() === 'src';
    }
    return removedSource;
  };
  const sanitizeContent = (
    el: Element,
    tag: string,
    mathml: HtmlMathmlPlace | undefined
  ) => {
    sanitizeChildren(
      el,
      mathml,
      (mathml === 'inside' || mathml === 'hidden') &&
        MATHML_FIRST_CHILD_DRAWN.has(tag)
    );
    if (tag === 'template' && 'content' in el) {
      sanitizeChildren((el as HTMLTemplateElement).content, undefined);
    }
  };
  const sanitizeChildren = (
    parent: ParentNode,
    mathml: HtmlMathmlPlace | undefined,
    parentHidesLater = false
  ) => {
    let firstEl = true;
    for (let cursor = domFirstChild(parent); cursor;) {
      const next = domNextSibling(cursor);
      const t = domNodeType(cursor);
      if (t === 8) {
        domRemove(cursor);
        cursor = next;
        continue;
      }
      if (t !== 1) {
        cursor = next;
        continue;
      }
      const el = cursor as Element;
      const tag = domTagName(el).toLowerCase();
      const ns = domNamespaceURI(el);
      const hidden = parentHidesLater && !firstEl;
      firstEl = false;
      const place: HtmlMathmlPlace | undefined = !mathml
        ? undefined
        : mathml === 'outside'
          ? tag === 'math'
            ? 'outside'
            : undefined
          : hidden
            ? 'hidden'
            : mathml;
      const removal = decideHtmlElement(ns, tag, () => isAriaHidden(el), place);
      if (removal) {
        report(el, removal);
        domRemove(el);
        cursor = next;
        continue;
      }
      const entersMath =
        place === 'outside' && (ns === MATHML_NAMESPACE || tag === 'math');
      if (
        sanitizeAttributes(
          el,
          tag,
          entersMath || place === 'inside' || place === 'hidden'
        ) &&
        tag === 'img'
      ) {
        const alt = domGetAttribute(el, 'alt');
        const doc = domOwnerDocument(el);
        if (alt && doc) domReplaceWith(el, domCreateTextNode(doc, alt));
        else domRemove(el);
        cursor = next;
        continue;
      }
      sanitizeContent(el, tag, entersMath ? 'inside' : (place ?? mathml));
      if (ns === HTML_NAMESPACE) {
        if (tag === 'form') neutralizeFormElement(el);
        else if (tag === 'img' || tag === 'iframe') {
          domRemoveAttribute(el, 'name');
        }
      }
      cursor = next;
    }
  };
  const tag = domTagName(root).toLowerCase();
  const ns = domNamespaceURI(root);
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
    ns,
    tag,
    () => isAriaHidden(root),
    rootPlace
  );
  if (removal) {
    report(root, removal);
    domReplaceChildren(root);
    for (const name of domAttributeNames(root)) domRemoveAttribute(root, name);
    return;
  }
  const entersMath =
    rootPlace === 'outside' && (ns === MATHML_NAMESPACE || tag === 'math');
  sanitizeAttributes(
    root,
    tag,
    entersMath || rootPlace === 'inside' || rootPlace === 'hidden'
  );
  if ((tag === 'img' || tag === 'iframe') && ns === HTML_NAMESPACE) {
    domRemoveAttribute(root, 'name');
  }
  sanitizeContent(
    root,
    tag,
    entersMath
      ? 'inside'
      : (rootPlace ?? (admitsMathml ? 'outside' : undefined))
  );
};
