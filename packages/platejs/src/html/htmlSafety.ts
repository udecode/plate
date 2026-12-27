import {
  decideHtmlAttribute as checkAttribute,
  decideHtmlElement as checkElement,
  HTML_NS,
  MATHML_NS,
  type HtmlMathmlPlace,
  type HtmlUnsafeRemoval,
} from '../interchange/markup-policy';
import {
  domAttributeNames,
  domCall,
  domGet,
  hasMathAncestor,
  MATHML_ELEMENTS,
} from './html-dom.internal';
import type {
  HtmlDiagnostic,
  HtmlModelLocation,
  HtmlSourceLocation,
} from './types';

export type { HtmlMathmlPlace, HtmlUnsafeRemoval };
export { isResourceBearingHtmlCss as isResourceBearingCss } from '../interchange/css-safety';
export { decideHtmlUrl as decideSafeUrl } from '../interchange/url-policy';

export const decideHtmlElement = (
  ns: string | null,
  tag: string,
  isDec: () => boolean,
  mathml?: HtmlMathmlPlace
) => checkElement(ns, tag, MATHML_ELEMENTS.has(tag), isDec, mathml);

export const decideHtmlAttribute = (
  tag: string,
  rawName: string,
  value: string,
  inMath = false,
  allowBlobs = false
) =>
  checkAttribute(
    tag,
    rawName,
    value,
    inMath,
    MATHML_ELEMENTS.has(tag),
    allowBlobs
  );

const isAriaHidden = (el: Element) => {
  for (
    let c: Element | null = el;
    c;
    c = domGet<Element | null>(c, 'parentElement')
  ) {
    if (
      domCall<string | null>(c, 'getAttribute', 'aria-hidden')
        ?.trim()
        .toLowerCase() === 'true'
    ) {
      return true;
    }
  }
  return false;
};

export const sanitizeHtmlDom = (
  root: Element,
  report: (el: Element, r: HtmlUnsafeRemoval) => void,
  options?: Readonly<{ admitsMathml?: boolean; allowUploadBlobs?: boolean }>
) => {
  const admits = options?.admitsMathml ?? false;
  const blobs = options?.allowUploadBlobs ?? false;
  const rmAttr = (el: Element, n: string) => {
    try {
      domCall(el, 'removeAttribute', n);
    } catch {
      /* ignore */
    }
  };
  const sanKids = (
    parent: ParentNode,
    m: HtmlMathmlPlace | undefined,
    hide = false
  ) => {
    let first = true;
    for (let cur = domGet<ChildNode | null>(parent, 'firstChild'); cur;) {
      const next = domGet<ChildNode | null>(cur, 'nextSibling');
      const t = domGet<number>(cur, 'nodeType');
      if (t === 8) domCall(cur, 'remove');
      else if (t === 1) {
        const el = cur as Element;
        const hid = hide && !first;
        first = false;
        sanEl(
          el,
          !m
            ? undefined
            : m === 'outside'
              ? domGet<string>(el, 'tagName').toLowerCase() === 'math'
                ? 'outside'
                : undefined
              : hid
                ? 'hidden'
                : m,
          false,
          m
        );
      }
      cur = next;
    }
  };
  const sanEl = (
    el: Element,
    place: HtmlMathmlPlace | undefined,
    isRoot: boolean,
    fbM: HtmlMathmlPlace | undefined
  ) => {
    const tag = domGet<string>(el, 'tagName').toLowerCase();
    const ns = domGet<string | null>(el, 'namespaceURI');
    const rem = decideHtmlElement(ns, tag, () => isAriaHidden(el), place);
    if (rem) {
      report(el, rem);
      if (isRoot) {
        domCall(el, 'replaceChildren');
        for (const n of domAttributeNames(el)) rmAttr(el, n);
      } else domCall(el, 'remove');
      return;
    }
    const enters = place === 'outside' && (ns === MATHML_NS || tag === 'math');
    const inM = enters || place === 'inside' || place === 'hidden';
    let rmSrc = false;
    if (domGet<NamedNodeMap>(el, 'attributes').length) {
      for (const name of domAttributeNames(el)) {
        const d = decideHtmlAttribute(
          tag,
          name,
          domCall<string | null>(el, 'getAttribute', name) ?? '',
          inM,
          blobs
        );
        if (!d) continue;
        if ('value' in d) {
          domCall(el, 'setAttribute', name, d.value);
          continue;
        }
        report(el, d.removal);
        if (d.safeStyle) domCall(el, 'setAttribute', name, d.safeStyle);
        else rmAttr(el, name);
        rmSrc ||= name.toLowerCase() === 'src';
      }
    }
    if (!isRoot && rmSrc && (tag === 'img' || tag === 'iframe')) {
      const alt =
        tag === 'img'
          ? domCall<string | null>(el, 'getAttribute', 'alt')
          : null;
      const doc = domGet<Document | null>(el, 'ownerDocument');
      if (alt && doc) {
        domCall(el, 'replaceWith', domCall<Text>(doc, 'createTextNode', alt));
      } else domCall(el, 'remove');
      return;
    }
    const nextM = enters ? 'inside' : (place ?? fbM);
    sanKids(
      el,
      nextM,
      (nextM === 'inside' || nextM === 'hidden') &&
        (tag === 'maction' || tag === 'semantics')
    );
    if (tag === 'template' && 'content' in el) {
      sanKids((el as HTMLTemplateElement).content, undefined);
    }
    if (ns === HTML_NS) {
      if (!isRoot && tag === 'form') {
        const doc = domGet<Document | null>(el, 'ownerDocument');
        if (doc) {
          const div = domCall<Element>(doc, 'createElement', 'div');
          for (const n of domAttributeNames(el)) {
            const v = domCall<string | null>(el, 'getAttribute', n);
            if (v !== null) {
              try {
                div.setAttribute(n, v);
              } catch {
                /* ignore */
              }
            }
          }
          for (
            let c = domGet<ChildNode | null>(el, 'firstChild');
            c;
            c = domGet<ChildNode | null>(el, 'firstChild')
          ) {
            div.appendChild(c);
          }
          domCall(el, 'replaceWith', div);
        }
      } else if (tag === 'img' || tag === 'iframe') rmAttr(el, 'name');
    }
  };
  sanEl(
    root,
    admits
      ? hasMathAncestor(domGet<Element | null>(root, 'parentElement'))
        ? isAriaHidden(root)
          ? 'hidden'
          : 'inside'
        : domGet<string>(root, 'tagName').toLowerCase() === 'math'
          ? 'outside'
          : undefined
      : undefined,
    true,
    admits ? 'outside' : undefined
  );
};

export const htmlTreeLocation = (
  root: Element,
  el: Element
): Extract<HtmlSourceLocation, { readonly kind: 'tree' }> => {
  const path: number[] = [];
  for (let cur: Node | null = el; cur && cur !== root;) {
    const p: ParentNode | null = domGet<ParentNode | null>(cur, 'parentNode');
    if (!p) break;
    let i = 0;
    for (
      let at = domGet<ChildNode | null>(p, 'firstChild');
      at && at !== cur;
      at = domGet<ChildNode | null>(at, 'nextSibling')
    ) {
      i += 1;
    }
    path.unshift(i);
    cur = p;
  }
  return {
    kind: 'tree',
    path,
    tag: domGet<string>(el, 'tagName').toLowerCase(),
  };
};

const isRejectedRemoval = (
  r: Readonly<{ action: string; impact: string }>,
  policy: 'allow' | 'reject'
) => policy === 'reject' && r.impact === 'lossy' && r.action === 'removed';

export const unsafeContentDiagnostic = (
  r: HtmlUnsafeRemoval,
  loc:
    | Readonly<{ model: HtmlModelLocation }>
    | Readonly<{ source: HtmlSourceLocation }>,
  policy: 'allow' | 'reject'
): HtmlDiagnostic =>
  ({
    ...('model' in loc ? { model: loc.model } : { source: loc.source }),
    action: r.action,
    code: 'html-unsafe-content' as const,
    impact: r.impact,
    kind: r.kind,
    message: r.message,
    severity: isRejectedRemoval(r, policy) ? 'error' : 'warning',
  }) as HtmlDiagnostic;
