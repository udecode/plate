import {
  decodeHtmlEntities,
  escapeHtmlText,
  SAFE_HTML_TAGS,
  serializeAttrs,
  VOID_TAGS,
} from './html';

const SKIP_RAW_HTML_TAGS = new Set([
  'iframe',
  'math',
  'noembed',
  'noframes',
  'noscript',
  'object',
  'plaintext',
  'script',
  'style',
  'svg',
  'template',
  'textarea',
  'title',
  'xmp',
]);

/** Sanitizes an arbitrary HTML fragment string through the safe tag and attr allowlist in O(n). */
export function sanitizeHtmlFragment(html: string): string {
  if (!html) return '';
  let out = '';
  let i = 0;
  const n = html.length;
  let skipRawTag: string | null = null;
  const openStack: string[] = [];

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (skipRawTag === null) {
        out += escapeHtmlText(decodeHtmlEntities(html.slice(i)));
      }
      break;
    }
    if (lt > i && skipRawTag === null) {
      out += escapeHtmlText(decodeHtmlEntities(html.slice(i, lt)));
    }
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? n : endComment + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? n : gt + 1;
      continue;
    }
    let pos = lt + 1;
    const isClose = pos < n && html.charCodeAt(pos) === 47;
    if (isClose) pos += 1;
    const nameStart = pos;
    while (pos < n) {
      const ch = html.charCodeAt(pos);
      const isNameChar =
        (ch >= 97 && ch <= 122) ||
        (ch >= 65 && ch <= 90) ||
        (ch >= 48 && ch <= 57) ||
        ch === 45;
      if (!isNameChar) break;
      pos += 1;
    }
    if (pos === nameStart) {
      if (skipRawTag === null) out += '&lt;';
      i = lt + 1;
      continue;
    }
    const tag = html.slice(nameStart, pos).toLowerCase();
    const attrs: Record<string, string> = {};
    let quote: number | null = null;
    const attrStart = pos;
    let endTag = -1;
    while (pos < n) {
      const ch = html.charCodeAt(pos);
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === 34 || ch === 39) {
        quote = ch;
      } else if (ch === 62) {
        endTag = pos;
        break;
      }
      pos += 1;
    }
    if (endTag === -1) {
      if (skipRawTag === null) out += '&lt;';
      i = lt + 1;
      continue;
    }
    const rawAttrSlice = html.slice(attrStart, endTag);
    i = endTag + 1;

    if (skipRawTag !== null) {
      if (isClose && tag === skipRawTag) {
        skipRawTag = null;
      }
      continue;
    }
    if (SKIP_RAW_HTML_TAGS.has(tag)) {
      if (!isClose) {
        skipRawTag = tag;
      }
      continue;
    }
    if (!SAFE_HTML_TAGS.has(tag)) continue;
    if (isClose) {
      if (VOID_TAGS.has(tag)) continue;
      const matchIdx = openStack.lastIndexOf(tag);
      if (matchIdx === -1) continue;
      while (openStack.length > matchIdx) {
        out += `</${openStack.pop()}>`;
      }
      continue;
    }
    const isSelfClose = rawAttrSlice.trimEnd().endsWith('/');
    let aPos = 0;
    const aLen = rawAttrSlice.length;
    while (aPos < aLen) {
      while (aPos < aLen && /[\s/]/.test(rawAttrSlice[aPos])) aPos += 1;
      const kStart = aPos;
      while (aPos < aLen && !/[\s=/>]/.test(rawAttrSlice[aPos])) aPos += 1;
      if (aPos === kStart) break;
      const k = rawAttrSlice.slice(kStart, aPos);
      while (aPos < aLen && /\s/.test(rawAttrSlice[aPos])) aPos += 1;
      let val = '';
      if (aPos < aLen && rawAttrSlice[aPos] === '=') {
        aPos += 1;
        while (aPos < aLen && /\s/.test(rawAttrSlice[aPos])) aPos += 1;
        if (
          aPos < aLen &&
          (rawAttrSlice[aPos] === '"' || rawAttrSlice[aPos] === "'")
        ) {
          const q = rawAttrSlice[aPos];
          aPos += 1;
          const vStart = aPos;
          const vEnd = rawAttrSlice.indexOf(q, aPos);
          if (vEnd === -1) {
            val = rawAttrSlice.slice(vStart);
            aPos = aLen;
          } else {
            val = rawAttrSlice.slice(vStart, vEnd);
            aPos = vEnd + 1;
          }
        } else {
          const vStart = aPos;
          while (aPos < aLen && !/[\s>]/.test(rawAttrSlice[aPos])) aPos += 1;
          val = rawAttrSlice.slice(vStart, aPos);
        }
      }
      attrs[k] = decodeHtmlEntities(val);
    }
    out += `<${tag}${serializeAttrs(attrs)}>`;
    if (!VOID_TAGS.has(tag)) {
      if (isSelfClose) {
        out += `</${tag}>`;
      } else {
        openStack.push(tag);
      }
    }
  }
  while (openStack.length > 0) {
    out += `</${openStack.pop()}>`;
  }
  return out;
}
