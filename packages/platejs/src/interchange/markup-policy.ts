import { words } from '../core/render-values';
import { isResourceBearingHtmlCss } from './css-safety';
import {
  decideHtmlUrl,
  isDataUrl,
  isScriptUrl,
  trimHtmlUrl,
} from './url-policy';

export const HTML_NS = 'http://www.w3.org/1999/xhtml';
export const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';

const HTML_UNSAFE_TAGS: ReadonlySet<string> =
  /*#__PURE__*/
  words('base embed link meta object script style title');

export type HtmlUnsafeRemoval = Readonly<{
  action: 'removed' | 'unwrapped';
  impact: 'lossless' | 'lossy';
  kind: 'attribute' | 'element' | 'style' | 'url';
  message: string;
}>;
export type HtmlMathmlPlace = 'hidden' | 'inside' | 'outside';

export const decideHtmlElement = (
  ns: string | null,
  tag: string,
  isMathTag: boolean,
  isDecorative: () => boolean,
  mathml?: HtmlMathmlPlace
): HtmlUnsafeRemoval | undefined => {
  const isHtml = ns === HTML_NS;
  const insideMath = mathml === 'inside' || mathml === 'hidden';
  if (
    (mathml &&
      isMathTag &&
      (ns === MATHML_NS ||
        (insideMath && isHtml) ||
        (tag === 'math' && isHtml))) ||
    (!insideMath &&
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
        /^(?:base|link|meta|script|style|template|title)$/.test(tag)) ||
      isDecorative()
        ? 'lossless'
        : 'lossy',
    kind: 'element',
    message: insideMath
      ? `Removed <${tag}> from inside <math>.`
      : `Removed unsafe HTML element <${tag}>.`,
  };
};

export const decideHtmlAttribute = (
  tag: string,
  rawName: string,
  value: string,
  inMath: boolean,
  isMathTag: boolean,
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
    if (!isResourceBearingHtmlCss(value)) return undefined;
    const kept = value
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s && !isResourceBearingHtmlCss(s))
      .join('; ');
    return rem('style', 'lossy', 'removed', kept || undefined);
  }
  if (
    inMath &&
    isMathTag &&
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
  const decision = decideHtmlUrl(role, value, allowBlobs);
  if (decision.ok || decision.reason === 'empty') {
    const url = decision.ok ? decision.url : '';
    return url === value ? undefined : { value: url };
  }
  const url = trimHtmlUrl(value);
  const script = isScriptUrl(url);
  return role === 'navigation'
    ? rem('url', script || isDataUrl(url) ? 'lossless' : 'lossy', 'unwrapped')
    : rem('url', script ? 'lossless' : 'lossy');
};
