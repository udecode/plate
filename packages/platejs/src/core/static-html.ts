import {
  decodeHtmlEntities,
  escapeHtmlText,
  SAFE_HTML_TAGS,
  serializeAttrs,
  VOID_TAGS,
} from '../html/core-html';
import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
} from '../html/html-scan';

/** Sanitizes an arbitrary HTML fragment string through the safe tag and attr allowlist in O(n). */
export function sanitizeHtmlFragment(
  html: string,
  options?: { readonly inertRemoteMedia?: boolean }
): string {
  if (!html) return '';
  let out = '';
  const openStack: string[] = [];
  const tagCounts = new Map<string, number>();
  const closeThrough = (tag?: string) => {
    while (openStack.length) {
      const current = openStack.pop();
      if (current === undefined) break;
      tagCounts.set(current, (tagCounts.get(current) ?? 1) - 1);
      out += `</${current}>`;
      if (current === tag) break;
    }
  };

  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose) => {
      if (!SAFE_HTML_TAGS.has(tag)) return;
      if (isClose) {
        if (tagCounts.get(tag)) closeThrough(tag);
        return;
      }
      const attrs = parseHtmlAttrs(rawAttrs);
      out += `<${tag}${serializeAttrs(attrs, undefined, undefined, undefined, options)}>`;
      if (!isSelfClose) {
        openStack.push(tag);
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    },
    onText: (rawText) => {
      out += escapeHtmlText(decodeHtmlEntities(rawText));
    },
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_TAGS,
  });

  closeThrough();
  return out;
}
