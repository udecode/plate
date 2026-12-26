import { sanitizeUrl } from '../core/render-spec';
import {
  decodeHtmlEntities,
  decodeUrlEntities,
  hasAsciiControl,
  stripCssComments,
  urlHead,
  words,
} from '../core/render-values';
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

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
const BLOB_IMG = /^blob:(?:null\/|[a-z][\d+.a-z-]*:\/\/[^/\s\\]+\/)[^\s\\]+$/i;
const RASTER_DATA =
  /^data:image\/(?:avif|bmp|gif|ico|jpe?g|png|webp|x-icon);base64,[a-z\d+/]+={0,2}$/i;
const BLOB_SHA = /^blob:(?:sha256:)?[0-9a-f]{64}$/;
const NAV_DENY =
  /^(?:blob|data|filesystem|javascript|jscript|livescript|vbscript)$/i;
const SCRIPT_SCH = /^(?:javascript|jscript|livescript|vbscript):/i;
const INVIS = /[\s\p{Cf}\u180E\u2028\u2029]/gu;
const RES_CSS =
  /(?:(?:^|[^a-z0-9_-])(?:url|-webkit-image-set|image-set|src|expression)\s*\(|@import\b|behavior\s*:|-moz-binding\s*:)/i;

export const HTML_UNSAFE_TAGS: ReadonlySet<string> =
  /*#__PURE__*/
  words('base embed link meta object script style title');

export type HtmlUnsafeRemoval = Readonly<{
  action: 'removed' | 'unwrapped';
  impact: 'lossless' | 'lossy';
  kind: 'attribute' | 'element' | 'style' | 'url';
  message: string;
}>;
export type HtmlMathmlPlace = 'hidden' | 'inside' | 'outside';

const decCss = (s: string) =>
  s.includes('\\')
    ? s.replace(
        /\\(?:([\da-f]{1,6})[\t\n\f\r ]?|([^\n\f\r\da-f]))/gi,
        (_, h?: string, c?: string) => {
          if (!h) return c ?? '';
          const cp = Number.parseInt(h, 16);
          return cp > 0 && cp <= 0x10_ff_ff && !(cp >= 0xd8_00 && cp <= 0xdf_ff)
            ? String.fromCodePoint(cp)
            : '\uFFFD';
        }
      )
    : s;

export const isResourceBearingCss = (value: string): boolean =>
  RES_CSS.test(
    decCss(stripCssComments(value)).replace(
      /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
      '""'
    )
  );

export const decideSafeUrl = (
  role: 'embed' | 'image' | 'media' | 'navigation',
  raw: string,
  allowBlobs = false
):
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; reason: 'empty' | 'malformed' | 'scheme' }> => {
  const url = raw.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
  if (!url) return { ok: false, reason: 'empty' };
  if (
    url.startsWith('//') ||
    url.includes('\\') ||
    hasAsciiControl(url, true) ||
    /[\uD800-\uDFFF]/.test(url)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const dec = decodeUrlEntities(url);
  if (SCRIPT_SCH.test(dec.replace(INVIS, ''))) {
    return { ok: false, reason: 'scheme' };
  }
  if (
    /[\p{Cf}\u180E\u2028\u2029]/u.test(urlHead(url)) ||
    (dec.includes('&') && decodeHtmlEntities(dec) !== dec)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const sch = /^([a-z][a-z\d+.-]*):/i.exec(url)?.[1].toLowerCase();
  if (!sch) {
    if (/[:\s]/.test(urlHead(url))) return { ok: false, reason: 'malformed' };
    return role === 'embed'
      ? { ok: false, reason: 'scheme' }
      : { ok: true, url };
  }
  if (sch === 'http' || sch === 'https') {
    return sanitizeUrl(url) && !/^https?:\/\/[/?#]/i.test(url)
      ? { ok: true, url }
      : { ok: false, reason: 'malformed' };
  }
  const ok =
    role === 'navigation'
      ? !NAV_DENY.test(sch)
      : role === 'embed'
        ? url.toLowerCase() === 'about:blank'
        : role === 'image'
          ? RASTER_DATA.test(url) ||
            BLOB_SHA.test(url) ||
            (allowBlobs && BLOB_IMG.test(url))
          : BLOB_SHA.test(url);
  return ok ? { ok: true, url } : { ok: false, reason: 'scheme' };
};

export const decideHtmlElement = (
  ns: string | null,
  tag: string,
  isDec: () => boolean,
  mathml?: HtmlMathmlPlace,
  inMT = false
): HtmlUnsafeRemoval | undefined => {
  const isHtml = ns === HTML_NS;
  const inM = mathml === 'inside' || mathml === 'hidden';
  if (
    (mathml &&
      MATHML_ELEMENTS.has(tag) &&
      (ns === MATHML_NS || (inM && isHtml) || (tag === 'math' && isHtml))) ||
    (!inM &&
      isHtml &&
      !HTML_UNSAFE_TAGS.has(tag) &&
      tag !== 'math' &&
      tag !== 'svg')
  ) {
    return undefined;
  }
  return {
    action: 'removed',
    impact:
      mathml === 'hidden' ||
      (isHtml &&
        /^(?:base|link|meta|script|style|template|title)$/.test(tag) &&
        (!inM || inMT)) ||
      isDec()
        ? 'lossless'
        : 'lossy',
    kind: 'element',
    message: inM
      ? `Removed <${tag}> from inside <math>.`
      : `Removed unsafe HTML element <${tag}>.`,
  };
};

export const decideHtmlAttribute = (
  tag: string,
  rawName: string,
  value: string,
  inMath = false,
  allowBlobs = false
):
  | Readonly<{ removal: HtmlUnsafeRemoval; safeStyle?: string }>
  | Readonly<{ value: string }>
  | undefined => {
  const n = rawName.toLowerCase();
  const rem = (
    kind: HtmlUnsafeRemoval['kind'],
    impact: HtmlUnsafeRemoval['impact'],
    action: HtmlUnsafeRemoval['action'] = 'removed',
    safeStyle?: string
  ) => ({
    removal: {
      action,
      impact,
      kind,
      message: `Removed unsafe HTML attribute "${inMath && n === 'definitionurl' ? 'definitionURL' : rawName}" from <${tag}>.`,
    },
    ...(safeStyle && { safeStyle }),
  });
  if (n.startsWith('on')) return rem('attribute', 'lossless');
  if (n === 'srcdoc') return rem('attribute', 'lossy');
  if (/^(?:action|formaction|srcset)$/.test(n)) return rem('url', 'lossless');
  if (n === 'style') {
    if (!isResourceBearingCss(value)) return undefined;
    const kept = value
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s && !isResourceBearingCss(s))
      .join('; ');
    return rem('style', 'lossy', 'removed', kept || undefined);
  }
  if (
    inMath &&
    MATHML_ELEMENTS.has(tag) &&
    /^(?:altimg|definitionurl|href|src|xlink:href)$/.test(n)
  ) {
    return rem('url', 'lossless');
  }
  const role =
    n === 'href' || n === 'xlink:href'
      ? 'navigation'
      : n === 'poster'
        ? 'image'
        : n !== 'src'
          ? undefined
          : tag === 'img'
            ? 'image'
            : tag === 'iframe' || tag === 'frame'
              ? 'embed'
              : 'media';
  if (!role) return undefined;
  const d = decideSafeUrl(role, value, allowBlobs);
  const tr = value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
  if (d.ok || d.reason === 'empty') {
    return tr === value ? undefined : { value: tr };
  }
  const c = decodeUrlEntities(tr).replace(INVIS, '');
  const sc = SCRIPT_SCH.test(c);
  return role === 'navigation'
    ? rem('url', sc || /^data:/i.test(c) ? 'lossless' : 'lossy', 'unwrapped')
    : rem('url', sc ? 'lossless' : 'lossy');
};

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
    hide = false,
    inMT = false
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
          m,
          inMT
        );
      }
      cur = next;
    }
  };
  const sanEl = (
    el: Element,
    place: HtmlMathmlPlace | undefined,
    isRoot: boolean,
    fbM: HtmlMathmlPlace | undefined,
    inMT = false
  ) => {
    const tag = domGet<string>(el, 'tagName').toLowerCase();
    const ns = domGet<string | null>(el, 'namespaceURI');
    const rem = decideHtmlElement(ns, tag, () => isAriaHidden(el), place, inMT);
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
    if (!isRoot && rmSrc && tag === 'img') {
      const alt = domCall<string | null>(el, 'getAttribute', 'alt');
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
        (tag === 'maction' || tag === 'semantics'),
      (nextM === 'inside' || nextM === 'hidden') &&
        (tag === 'math'
          ? false
          : /^(?:annotation-xml|mi|mn|mo|ms|mtext)$/.test(tag) || inMT)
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
