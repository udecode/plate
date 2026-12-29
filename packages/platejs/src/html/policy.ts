import {
  decideHtmlAttribute,
  decideHtmlElement,
  HTML_NS,
  type HtmlMathmlPlace,
  type HtmlUnsafeRemoval,
  MATHML_NS,
} from '../interchange/markup-policy';
import { MATHML_ELEMENTS, real, templateContent } from './html-dom.internal';
import { MATHML_FIRST_CHILD_DRAWN } from './htmlLimits.internal';
import type {
  HtmlDiagnostic,
  HtmlModelLocation,
  HtmlSourceLocation,
} from './types';

export type { HtmlUnsafeRemoval };
export { decideHtmlUrl as decideSafeUrl } from '../interchange/url-policy';

type SanitizeOptions = Readonly<{
  admitsMathml?: boolean;
  allowUploadBlobs?: boolean;
  /** Paths start here. What stands outside has an empty one. */
  base?: Element;
}>;

/** The line endings that a system puts between its page and the copied part of it. */
const paddingOf = (comment: Node): ChildNode | null => {
  const { nextSibling, nodeValue, previousSibling } = comment;
  const beside =
    nodeValue === 'StartFragment'
      ? previousSibling
      : nodeValue === 'EndFragment'
        ? nextSibling
        : null;
  const isPadding = beside?.nodeType === 3 && !beside.nodeValue?.trim();
  return isPadding ? beside : null;
};

/**
 * Removes what may not come from outside: code, resources and unsafe addresses. The path
 * of a report counts the nodes that stay in front of each element.
 */
export const sanitizeHtmlDom = (
  root: Element,
  report: (
    element: Element,
    removal: HtmlUnsafeRemoval,
    path: readonly number[]
  ) => void,
  {
    admitsMathml = false,
    allowUploadBlobs = false,
    base = root,
  }: SanitizeOptions = {}
): void => {
  let path: number[] | null = null;
  const tell = (element: Element, removal: HtmlUnsafeRemoval) =>
    report(element, removal, [...(path ?? [])]);

  const cleanChildren = (
    parent: Node,
    place: HtmlMathmlPlace | undefined,
    isHidden: boolean,
    drawsFirst = false
  ): void => {
    let index = 0;
    let isLater = false;
    let next: Node | null = real(parent).firstChild;
    while (next) {
      const raw: Node = next;
      const node = real(raw);
      next = node.nextSibling;
      if (node.nodeType === 8) {
        const padding = paddingOf(node);
        if (padding && padding === next) next = padding.nextSibling;
        else if (padding) index -= 1;
        padding?.remove();
        (node as Comment).remove();
        continue;
      }
      let stays = true;
      if (node.nodeType === 1) {
        path?.push(index);
        stays = clean(
          raw as Element,
          drawsFirst && isLater ? 'hidden' : place,
          isHidden
        );
        path?.pop();
        isLater = true;
      }
      if (stays) index += 1;
    }
  };

  const clean = (
    raw: Element,
    place: HtmlMathmlPlace | undefined,
    isInHidden: boolean
  ): boolean => {
    const element = real(raw);
    const isRoot = raw === root;
    const tag = element.localName.toLowerCase();
    const space = element.namespaceURI;
    const isMathTag = MATHML_ELEMENTS.has(tag);
    const isHidden =
      isInHidden ||
      element.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true';
    const outer = path;
    if (raw === base) path = [];
    const removal = decideHtmlElement(
      space,
      tag,
      isMathTag,
      () => isHidden,
      place
    );
    if (removal) {
      tell(raw, removal);
      path = outer;
      if (!isRoot) {
        element.remove();
        return false;
      }
      element.replaceChildren();
      for (const name of element.getAttributeNames()) {
        element.removeAttribute(name);
      }
      return true;
    }
    const enters =
      place === 'outside' && (space === MATHML_NS || tag === 'math');
    const isInMath = enters || place === 'inside' || place === 'hidden';
    let hasLostSource = false;
    for (const name of element.getAttributeNames()) {
      const decision = decideHtmlAttribute(
        tag,
        name,
        element.getAttribute(name) ?? '',
        isInMath,
        isMathTag,
        allowUploadBlobs
      );
      if (!decision) continue;
      if ('value' in decision) {
        element.setAttribute(name, decision.value);
        continue;
      }
      tell(raw, decision.removal);
      if (decision.safeStyle) element.setAttribute(name, decision.safeStyle);
      else element.removeAttribute(name);
      hasLostSource ||= name.toLowerCase() === 'src';
    }
    if (hasLostSource && !isRoot && (tag === 'img' || tag === 'iframe')) {
      const alt = tag === 'img' ? element.getAttribute('alt') : null;
      const page = real(element.ownerDocument);
      if (alt) element.replaceWith(page.createTextNode(alt));
      else element.remove();
      return Boolean(alt);
    }
    cleanChildren(
      raw,
      enters ? 'inside' : place,
      isHidden,
      isInMath && MATHML_FIRST_CHILD_DRAWN.has(tag)
    );
    const content = templateContent(element);
    if (content) cleanChildren(content, undefined, isHidden);
    if (tag === 'img' || tag === 'iframe') element.removeAttribute('name');
    if (tag === 'form' && space === HTML_NS && !isRoot) unwrapForm(element);
    path = outer;
    return true;
  };

  clean(root, admitsMathml ? 'outside' : undefined, false);
};

/** Puts a plain box in place of a form, whose inputs would hide its own properties. */
const unwrapForm = (form: Element): void => {
  const box = real(form.ownerDocument).createElement('div');
  for (const name of form.getAttributeNames()) {
    const value = form.getAttribute(name);
    if (value !== null && /^[\w:.-]+$/.test(name)) {
      box.setAttribute(name, value);
    }
  }
  for (let kid = form.firstChild; kid; kid = form.firstChild) box.append(kid);
  form.replaceWith(box);
};

export const unsafeContentDiagnostic = (
  { action, impact, kind, message }: HtmlUnsafeRemoval,
  place:
    | Readonly<{ model: HtmlModelLocation }>
    | Readonly<{ source: HtmlSourceLocation }>,
  lossPolicy: 'allow' | 'reject'
): HtmlDiagnostic => {
  const isError =
    lossPolicy === 'reject' && impact === 'lossy' && action === 'removed';
  const code = 'html-unsafe-content';
  const own = { ...place, action, code, impact, kind, message } as const;
  return isError
    ? { ...own, severity: 'error' }
    : { ...own, severity: 'warning' };
};
