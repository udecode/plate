import { sha256HexSync } from '../../internal/edge-crypto';
import { stripUnseen } from '../../safety/untrusted';
import { utf8Size } from '../canonical-json';

/** The version of the way that HTML becomes text. A stored source names it. */
export const DEEP_RESEARCH_EXTRACTOR_VERSION = 'dr-extract-v1';

/** The largest response body to read text from. */
export const DEEP_RESEARCH_MAX_BODY_BYTES = 262_144;

/** Folds spaces and drops hidden characters, so a quote matches its source. */
export const normalizeResearchQuoteText = (input: string): string =>
  stripUnseen(input, 'quote').replace(/\s+/g, ' ').trim();

/** A comment, or a tag with its attributes, as a browser reads it. One that never ends takes the rest of the page, so a match cannot fail halfway. */
const MARKUP_RE =
  /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(\/?)([a-z][^\s/>]*)((?:[\s/]+|[^\s/>][^\s/>=]*(?:\s*=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>"'][^\s>]*|(?=>|$)))?)*)(?:>|$)/gi;
const VOID_RE =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
const INERT_RE = /^(?:iframe|noscript|script|style|svg|template)$/;
/** Elements in which only their own end tag is a tag. */
const RAW_TEXT_RE =
  /^(?:iframe|noembed|noframes|noscript|script|style|textarea|title|xmp)$/;
const INLINE_RE =
  /^(?:a|abbr|b|cite|code|em|font|i|label|mark|q|s|small|span|strong|sub|sup|u)$/;
const BLOCK_RE =
  /^(?:article|aside|div|dl|footer|header|li|main|nav|ol|p|section|td|ul)$/;
const OPTIONAL_END_RE = /^(?:dd|dt|li|option|p)$/;
/** How deep a browser nests elements. */
const MAX_OPEN_ELEMENTS = 512;
const HIDDEN_ATTRIBUTES_RE =
  /\bhidden(?:\s*=|\s|$)|\baria-hidden\s*=\s*["']?true["']?|style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s|;|"|'|$)|font-size\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?(?:\s|;|"|'|$)|color\s*:\s*transparent)/i;
/** In this order, so that a doubly encoded entity decodes as it always did. */
const ENTITIES = [
  [/&nbsp;/gi, ' '],
  [/&amp;/gi, '&'],
  [/&lt;/gi, '<'],
  [/&gt;/gi, '>'],
  [/&quot;/gi, '"'],
  [/&#39;|&apos;/gi, "'"],
] as const;

/** Whether the end of one element also ends an element in it that is still open. Where a browser could keep the outer one open, the answer is no, as text must not come out of a hidden element. */
const endsWith = (outer: string, inner: string): boolean =>
  INLINE_RE.test(inner)
    ? INLINE_RE.test(outer) || BLOCK_RE.test(outer)
    : BLOCK_RE.test(outer) && OPTIONAL_END_RE.test(inner);

/** Puts a space for each comment and hidden element of a page, with all that is in it. */
function dropHidden(html: string): Readonly<{ count: number; text: string }> {
  const markup = new RegExp(MARKUP_RE);
  /** The hidden element, and the open ones in it. */
  let open: string[] = [];
  let count = 0;
  let from = 0;
  let text = '';

  for (let match = markup.exec(html); match; match = markup.exec(html)) {
    const [, slash, rawName, attributes = ''] = match;
    const name = rawName?.toLowerCase() ?? '';
    const isStart = !!name && !slash && !VOID_RE.test(name);
    const wasOpen = open.length > 0;

    if (isStart) {
      const isEmpty = name === 'svg' && /(?:^|[\s"'])\/$/.test(attributes);
      const isHidden =
        wasOpen || INERT_RE.test(name) || HIDDEN_ATTRIBUTES_RE.test(attributes);

      if (isHidden && !isEmpty) open.push(name);
      if (open.length > MAX_OPEN_ELEMENTS) break;
    } else if (slash) {
      const at = open.lastIndexOf(name);

      if (at !== -1 && open.slice(at + 1).every((in_) => endsWith(name, in_))) {
        open = open.slice(0, at);
      }
    }
    if (!wasOpen && (open.length || !name)) {
      count += 1;
      text += `${html.slice(from, match.index)} `;
    }
    if ((wasOpen && !open.length) || !name) from = markup.lastIndex;
    if (isStart && RAW_TEXT_RE.test(name)) {
      const end = new RegExp(`</${name}(?![^\\s/>])`, 'gi');

      end.lastIndex = markup.lastIndex;
      markup.lastIndex = end.exec(html)?.index ?? html.length;
    }
  }

  return { count, text: open.length ? text : text + html.slice(from) };
}

/** The text that a reader of a web page sees, with its digest. */
export function extractCleanWebText(rawHtmlOrText: string): Readonly<{
  byteLength: number;
  canonicalText: string;
  contentSha256: string;
  extractorVersion: string;
  strippedHiddenBlocks: number;
}> {
  const visible = dropHidden(rawHtmlOrText);
  const canonicalText = normalizeResearchQuoteText(
    ENTITIES.reduce(
      (text, [entity, char]) => text.replace(entity, char),
      visible.text.replace(/<[^>]+>/g, ' ')
    )
  );

  return {
    byteLength: utf8Size(rawHtmlOrText),
    canonicalText,
    contentSha256: sha256HexSync(canonicalText),
    extractorVersion: DEEP_RESEARCH_EXTRACTOR_VERSION,
    strippedHiddenBlocks: visible.count,
  };
}

/** Marks web text as data for a prompt, between delimiters that the text cannot guess or write. */
export function spotlightWebContent(
  rawOrCanonicalText: string,
  nonceHex32: string,
  meta: Readonly<{ contentSha256: string; sourceId: string; url: string }>
): Readonly<{
  closeDelimiter: string;
  nonce: string;
  openDelimiter: string;
  sanitizedBreakouts: number;
  spotlightedText: string;
}> {
  if (!/^[0-9a-f]{32}$/.test(nonceHex32)) {
    throw new Error(
      'spotlightWebContent requires a 32-character lowercase hex CSPRNG nonce.'
    );
  }
  let sanitizedBreakouts = 0;
  // Hidden characters go first, or a delimiter split by one would come back together.
  const body = stripUnseen(rawOrCanonicalText, 'quote').replace(
    /<<<|>>>|END_UNTRUSTED_WEB|UNTRUSTED_WEB/gi,
    () => {
      sanitizedBreakouts += 1;

      return '[REDACTED_DELIMITER]';
    }
  );
  const openDelimiter = `<<<UNTRUSTED_WEB_${nonceHex32}>>>`;
  const closeDelimiter = `<<<END_UNTRUSTED_WEB_${nonceHex32}>>>`;

  return {
    closeDelimiter,
    nonce: nonceHex32,
    openDelimiter,
    sanitizedBreakouts,
    spotlightedText: `${openDelimiter}\nsource=${meta.sourceId} url=${meta.url} sha256=${meta.contentSha256} trust=untrusted-web\n${body}\n${closeDelimiter}`,
  };
}
