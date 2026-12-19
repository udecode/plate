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
  const tagCounts = new Map<string, number>();
  const pushOpen = (tag: string): void => {
    openStack.push(tag);
    tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  };
  const popOpen = (): string | undefined => {
    const popped = openStack.pop();
    if (popped !== undefined) {
      const next = (tagCounts.get(popped) ?? 1) - 1;
      if (next <= 0) tagCounts.delete(popped);
      else tagCounts.set(popped, next);
    }
    return popped;
  };

  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose) => {
      if (!SAFE_HTML_TAGS.has(tag)) return;
      if (isClose) {
        if (VOID_TAGS.has(tag) || (tagCounts.get(tag) ?? 0) === 0) return;
        const matchIdx = openStack.lastIndexOf(tag);
        if (matchIdx === -1) return;
        while (openStack.length > matchIdx) {
          out += `</${popOpen()}>`;
        }
        return;
      }
      const attrs = parseHtmlAttrs(rawAttrs);
      out += `<${tag}${serializeAttrs(attrs, undefined, undefined, undefined, options)}>`;
      if (!VOID_TAGS.has(tag)) {
        if (isSelfClose) {
          out += `</${tag}>`;
        } else {
          pushOpen(tag);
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
    out += `</${popOpen()}>`;
  }
  return out;
}
