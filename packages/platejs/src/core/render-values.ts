export { isLazyChildrenGetter } from '../kernel/model/slice';

export const hasAsciiControl = (raw: string, includeC1 = false): boolean => {
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    if (c <= 31 || (c >= 127 && c <= (includeC1 ? 159 : 127))) return true;
  }
  return false;
};
export const urlHead = (s: string): string => {
  const i = s.search(/[/?#]/);
  return i === -1 ? s : s.slice(0, i);
};
export function decodeUrlEntities(raw: string, maxPasses = 5): string {
  let cur = raw;
  for (let i = 0; i < maxPasses && cur.includes('&'); i += 1) {
    const next = decodeHtmlEntities(cur);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}
export const stripCssComments = (raw: string): string =>
  raw.includes('/*') ? raw.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '') : raw;
// Callers reject ASCII controls before scanning, leaving space as the only HTML whitespace.
export function splitSrcsetCandidates(
  raw: string
): Array<{ descriptor: string; url: string }> {
  const out: Array<{ descriptor: string; url: string }> = [];
  let i = 0;
  while (i < raw.length) {
    while (raw[i] === ' ' || raw[i] === ',') i += 1;
    if (i === raw.length) break;
    const start = i;
    while (i < raw.length && raw[i] !== ' ') i += 1;
    let end = i;
    while (raw[end - 1] === ',') end -= 1;
    let descriptor = '';
    if (end === i) {
      const comma = raw.indexOf(',', i);
      descriptor = raw.slice(i, comma === -1 ? raw.length : comma).trim();
      i = comma === -1 ? raw.length : comma + 1;
    }
    out.push({ descriptor, url: raw.slice(start, end) });
  }
  return out;
}
export const words = (s: string): Set<string> => new Set(s.split(' '));
const NAMED_ENTITIES: Readonly<Record<string, string>> =
  /*#__PURE__*/
  (() => {
    const m: Record<string, string> = Object.create(null);
    const raw =
      'AMP=&|Colon=\u2237|GT=>|LT=<|NewLine=\n|QUOT="|Tab=\t|amp=&|apos=\'|ast=*|bsol=\\|colon=:|commat=@|excl=!|gt=>|lbrace={|lcub={|lpar=(|lt=<|midast=*|nbsp= |newline=\n|quot="|rbrace=}|rcub=}|rpar=)|semi=;|sol=/|tab=\t';
    for (const p of raw.split('|')) {
      const eq = p.indexOf('=');
      m[p.slice(0, eq)] = p.slice(eq + 1);
    }
    return m;
  })();
const decodeNum = (raw: string, radix: number): string => {
  const cp = Number.parseInt(raw, radix);
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10_ff_ff) return '';
  return cp >= 0xd8_00 && cp <= 0xdf_ff ? '\uFFFD' : String.fromCodePoint(cp);
};
/** Decodes named and numeric HTML character references in O(n) time. */
export function decodeHtmlEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(
    /&(?:#[xX]0*([0-9a-fA-F]{1,6});?|#0*([0-9]{1,7});?|([a-zA-Z][a-zA-Z0-9]{1,15});|(amp|AMP|lt|LT|gt|GT|quot|QUOT|nbsp)(?![a-zA-Z0-9=]))/g,
    (full, hex?: string, dec?: string, named?: string, legacy?: string) => {
      if (hex !== undefined) return decodeNum(hex, 16);
      if (dec !== undefined) return decodeNum(dec, 10);
      return NAMED_ENTITIES[named ?? legacy ?? ''] ?? full;
    }
  );
}
/** Writes the characters that markup reads by their numbers. */
export const escapeMarkup = (text: string): string =>
  text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
const HTML_ESC: Readonly<Record<string, string>> = {
  '"': '&quot;',
  '&': '&amp;',
  "'": '&#39;',
  '<': '&lt;',
  '>': '&gt;',
};
const esc = (v: string, re: RegExp, g: RegExp) =>
  re.test(v) ? v.replace(g, (c) => HTML_ESC[c] ?? c) : v;
/** Escapes ampersands and angle brackets for HTML text content. */
export const escapeHtmlText = (v: string): string => esc(v, /[&<>]/, /[&<>]/g);
/** Escapes special characters for safe double-quoted HTML attribute values. */
export const escapeHtmlAttr = (v: string): string =>
  esc(v, /[&<>"']/, /[&<>"']/g);
