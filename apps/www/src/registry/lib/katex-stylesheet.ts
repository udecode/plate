export const KATEX_STYLESHEET_URL =
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css';
const KATEX_STYLESHEET_ATTR = 'data-editor-katex-css';
const KATEX_FALLBACK_STYLE_ATTR = 'data-editor-katex-fallback';

// Keep MathML accessible to screen readers without duplicating the visible
// HTML glyphs before the external KaTeX stylesheet finishes loading.
export function ensureKatexStylesheet(
  ownerDocument: Document | null | undefined
) {
  if (!ownerDocument?.head) return;

  if (
    !ownerDocument.head.querySelector(`style[${KATEX_FALLBACK_STYLE_ATTR}]`)
  ) {
    const style = ownerDocument.createElement('style');
    style.setAttribute(KATEX_FALLBACK_STYLE_ATTR, '');
    style.textContent =
      '.katex .katex-mathml{position:absolute;clip:rect(1px,1px,1px,1px);padding:0;border:0;height:1px;width:1px;overflow:hidden}';
    ownerDocument.head.append(style);
  }

  if (ownerDocument.head.querySelector(`link[${KATEX_STYLESHEET_ATTR}]`)) {
    return;
  }

  const existing = ownerDocument.querySelectorAll<HTMLLinkElement>(
    'link[rel="stylesheet"][href]'
  );

  for (const link of existing) {
    if (link.href.includes('katex')) return;
  }

  const link = ownerDocument.createElement('link');
  link.rel = 'stylesheet';
  link.href = KATEX_STYLESHEET_URL;
  link.crossOrigin = 'anonymous';
  link.setAttribute(KATEX_STYLESHEET_ATTR, '');
  ownerDocument.head.append(link);
}
