import {
  decodeHtmlEntities,
  escapeHtmlText,
  SAFE_HTML_TAGS,
  serializeAttrs,
  VOID_TAGS,
} from './html';
import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
} from './html-scan';

/** Sanitizes an arbitrary HTML fragment string through the safe tag and attr allowlist in O(n). */
export function sanitizeHtmlFragment(
  html: string,
  options?: { readonly inertRemoteMedia?: boolean }
): string {
  if (!html) return '';
  let out = '';
  const openStack: string[] = [];

  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose) => {
      if (!SAFE_HTML_TAGS.has(tag)) return;
      if (isClose) {
        if (VOID_TAGS.has(tag)) return;
        const matchIdx = openStack.lastIndexOf(tag);
        if (matchIdx === -1) return;
        while (openStack.length > matchIdx) {
          out += `</${openStack.pop()}>`;
        }
        return;
      }
      const attrs = parseHtmlAttrs(rawAttrs);
      out += `<${tag}${serializeAttrs(attrs, undefined, undefined, undefined, options)}>`;
      if (!VOID_TAGS.has(tag)) {
        if (isSelfClose) {
          out += `</${tag}>`;
        } else {
          openStack.push(tag);
        }
      }
    },
    onText: (rawText) => {
      out += escapeHtmlText(decodeHtmlEntities(rawText));
    },
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_TAGS,
  });

  while (openStack.length > 0) {
    out += `</${openStack.pop()}>`;
  }
  return out;
}
