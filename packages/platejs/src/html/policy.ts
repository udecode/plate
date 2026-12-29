import {
  decideHtmlAttribute,
  decideHtmlElement,
  HTML_NS,
  type HtmlMathmlPlace,
  type HtmlUnsafeRemoval,
  MATHML_NS,
} from '../interchange/markup-policy';
import {
  MATHML_ELEMENTS,
  MATHML_FIRST_CHILD_DRAWN,
  real,
  templateContent,
} from './engine/dom';
import type {
  HtmlDiagnostic,
  HtmlModelLocation,
  HtmlSourceLocation,
} from './types';

export type { HtmlUnsafeRemoval };
export { decideHtmlUrl as decideSafeUrl } from '../interchange/url-policy';

const paddingOf = (comment: Node): ChildNode | null => {
  const beside =
    comment.nodeValue === 'StartFragment'
      ? comment.previousSibling
      : comment.nodeValue === 'EndFragment'
        ? comment.nextSibling
        : null;
  return beside?.nodeType === 3 && !beside.nodeValue?.trim() ? beside : null;
};

/** Strips disallowed elements, attributes, styles, and URLs in place and reports each removal. */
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
  }: Readonly<{
    admitsMathml?: boolean;
    allowUploadBlobs?: boolean;
    base?: Element;
  }> = {}
): void => {
  let path: number[] | null = null;
  const cleanChildren = (
    parent: Node,
    place: HtmlMathmlPlace | undefined,
    isHidden: boolean,
    drawsFirst = false
  ): void => {
    let [index, isLater] = [0, false];
    for (let next: Node | null = real(parent).firstChild; next;) {
      const raw: Node = next;
      const node = real(raw);
      next = node.nextSibling;
      if (node.nodeType === 8) {
        const pad = paddingOf(node);
        if (pad && pad === next) {
          next = pad.nextSibling;
        } else if (pad) {
          index -= 1;
        }
        pad?.remove();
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
      if (stays) {
        index += 1;
      }
    }
  };

  const clean = (
    raw: Element,
    place: HtmlMathmlPlace | undefined,
    isInHidden: boolean
  ): boolean => {
    const [el, isRoot, outer] = [real(raw), raw === root, path];
    const [tag, space] = [el.localName.toLowerCase(), el.namespaceURI];
    const isMathTag = MATHML_ELEMENTS.has(tag);
    const isHidden =
      isInHidden ||
      el.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true';
    if (raw === base) {
      path = [];
    }
    const removal = decideHtmlElement(
      space,
      tag,
      isMathTag,
      () => isHidden,
      place
    );
    if (removal) {
      report(raw, removal, [...(path ?? [])]);
      path = outer;
      if (!isRoot) {
        el.remove();
        return false;
      }
      el.replaceChildren();
      for (const n of el.getAttributeNames()) {
        el.removeAttribute(n);
      }
      return true;
    }
    const enters =
      place === 'outside' && (space === MATHML_NS || tag === 'math');
    const isInMath = enters || place === 'inside' || place === 'hidden';
    let lostSrc = false;
    for (const name of el.getAttributeNames()) {
      const d = decideHtmlAttribute(
        tag,
        name,
        el.getAttribute(name) ?? '',
        isInMath,
        isMathTag,
        allowUploadBlobs
      );
      if (!d) {
        continue;
      }
      if ('value' in d) {
        el.setAttribute(name, d.value);
        continue;
      }
      report(raw, d.removal, [...(path ?? [])]);
      if (d.safeStyle) {
        el.setAttribute(name, d.safeStyle);
      } else {
        el.removeAttribute(name);
      }
      lostSrc ||= name.toLowerCase() === 'src';
    }
    if (lostSrc && !isRoot && (tag === 'img' || tag === 'iframe')) {
      const alt = tag === 'img' ? el.getAttribute('alt') : null;
      if (alt) {
        el.replaceWith(real(el.ownerDocument).createTextNode(alt));
      } else {
        el.remove();
      }
      return Boolean(alt);
    }
    cleanChildren(
      raw,
      enters ? 'inside' : place,
      isHidden,
      isInMath && MATHML_FIRST_CHILD_DRAWN.has(tag)
    );
    const content = templateContent(el);
    if (content) {
      cleanChildren(content, undefined, isHidden);
    }
    if (tag === 'img' || tag === 'iframe') {
      el.removeAttribute('name');
    }
    if (tag === 'form' && space === HTML_NS && !isRoot) {
      const box = real(el.ownerDocument).createElement('div');
      for (const name of el.getAttributeNames()) {
        const v = el.getAttribute(name);
        if (v !== null && /^[\w:.-]+$/.test(name)) {
          box.setAttribute(name, v);
        }
      }
      while (el.firstChild) {
        box.append(el.firstChild);
      }
      el.replaceWith(box);
    }
    path = outer;
    return true;
  };
  clean(root, admitsMathml ? 'outside' : undefined, false);
};

export const unsafeContentDiagnostic = (
  { action, impact, kind, message }: HtmlUnsafeRemoval,
  place:
    | Readonly<{ model: HtmlModelLocation }>
    | Readonly<{ source: HtmlSourceLocation }>,
  lossPolicy: 'allow' | 'reject'
): HtmlDiagnostic => {
  const own = {
    ...place,
    action,
    code: 'html-unsafe-content',
    impact,
    kind,
    message,
  } as const;
  return lossPolicy === 'reject' && impact === 'lossy' && action === 'removed'
    ? { ...own, severity: 'error' }
    : { ...own, severity: 'warning' };
};
