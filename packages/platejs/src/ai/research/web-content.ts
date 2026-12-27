import { sha256HexSync } from '../../internal/edge-crypto';
import { utf8Bytes, HEX_32_PATTERN } from './identity';

/** Version tag identifying the HTML-to-canonical-text extraction algorithm. */
export const DEEP_RESEARCH_EXTRACTOR_VERSION = 'dr-extract-v1';

/** Maximum response body bytes accepted when extracting text from a web source. */
export const DEEP_RESEARCH_MAX_BODY_BYTES = 262_144;

/** Captured web source snapshot with canonical text, content digest, and untrusted taint. */
export type SpotlightedWebSource = Readonly<{
  byteLength: number;
  canonicalText: string;
  citationKey: string;
  contentSha256: string;
  domain: string;
  egressVerified: boolean;
  extractorVersion: string;
  fetchedAtMs: number;
  finalUrl: string;
  requestedUrl: string;
  sourceId: string;
  sourceKind: 'web';
  strippedHiddenBlocks: number;
  taint: 'untrusted-web';
  title: string;
}>;

function isInvisibleResearchCodePoint(cp: number): boolean {
  return (
    cp === 0x00_ad ||
    cp === 0x03_4f ||
    cp === 0x06_1c ||
    cp === 0x11_5f ||
    cp === 0x11_60 ||
    cp === 0x17_b4 ||
    cp === 0x17_b5 ||
    cp === 0x18_0e ||
    (cp >= 0x20_0b && cp <= 0x20_0f) ||
    (cp >= 0x20_2a && cp <= 0x20_2e) ||
    (cp >= 0x20_60 && cp <= 0x20_6f) ||
    cp === 0xfe_ff ||
    cp === 0xff_a0 ||
    (cp >= 0xe_00_00 && cp <= 0xe_00_7f)
  );
}

/** Removes zero-width and bidi control characters from captured web or quote text. */
export function stripInvisibleResearchChars(input: string): string {
  let out = '';
  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isInvisibleResearchCodePoint(cp)) continue;
    out += ch;
  }
  return out;
}

/** Canonicalizes whitespace and strips invisible characters so quote matching is deterministic. */
export function normalizeResearchQuoteText(input: string): string {
  return stripInvisibleResearchChars(input).replace(/\s+/g, ' ').trim();
}

/** Strips scripts, hidden HTML blocks, and tags from fetched HTML and hashes the canonical text. */
export function extractCleanWebText(rawHtmlOrText: string): Readonly<{
  byteLength: number;
  canonicalText: string;
  contentSha256: string;
  extractorVersion: string;
  strippedHiddenBlocks: number;
}> {
  let strippedHiddenBlocks = 0;
  let text = rawHtmlOrText;

  // Strip HTML comments
  text = text.replace(/<!--[\s\S]*?-->/g, () => {
    strippedHiddenBlocks += 1;
    return ' ';
  });

  // Strip executable/style/template blocks
  text = text.replace(
    /<(script|style|noscript|template|iframe|svg)\b[^>]*>[\s\S]*?<\/\1>/gi,
    () => {
      strippedHiddenBlocks += 1;
      return ' ';
    }
  );

  // Strip hidden HTML elements (hidden attr, aria-hidden="true", CSS hiding)
  text = text.replace(
    /<([a-z][a-z0-9-]*)\b([^>]*)>([\s\S]*?)<\/\1>/gi,
    (full, _tag: string, attrs: string) => {
      const normalizedAttrs = attrs.toLowerCase();
      const isHiddenAttr =
        /\bhidden(?:\s*=|\s|$)/i.test(normalizedAttrs) ||
        /\baria-hidden\s*=\s*["']?true["']?/i.test(normalizedAttrs);
      const isHiddenCss =
        /style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s|;|"|'|$)|font-size\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?(?:\s|;|"|'|$)|color\s*:\s*transparent)/i.test(
          normalizedAttrs
        );
      if (isHiddenAttr || isHiddenCss) {
        strippedHiddenBlocks += 1;
        return ' ';
      }
      return full;
    }
  );

  // Strip remaining HTML tags
  text = text.replace(/<[^>]+>/g, ' ');

  // Decode standard HTML entities
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");

  // Strip invisible/bidi/tag chars FIRST (no destructive NFKC)
  const canonicalText = normalizeResearchQuoteText(text);
  return {
    byteLength: utf8Bytes(rawHtmlOrText).length,
    canonicalText,
    contentSha256: sha256HexSync(canonicalText),
    extractorVersion: DEEP_RESEARCH_EXTRACTOR_VERSION,
    strippedHiddenBlocks,
  };
}

/** Wraps untrusted web text in a nonce-delimited envelope with source metadata for safe synthesis. */
export function spotlightWebContent(
  rawOrCanonicalText: string,
  nonceHex32: string,
  meta: Readonly<{
    contentSha256: string;
    sourceId: string;
    url: string;
  }>
): Readonly<{
  closeDelimiter: string;
  nonce: string;
  openDelimiter: string;
  sanitizedBreakouts: number;
  spotlightedText: string;
}> {
  if (!HEX_32_PATTERN.test(nonceHex32)) {
    throw new Error(
      'spotlightWebContent requires a 32-character lowercase hex CSPRNG nonce.'
    );
  }

  // Strip invisible chars FIRST so split delimiter tokens cannot reassemble after stripping
  let body = stripInvisibleResearchChars(rawOrCanonicalText);
  let sanitizedBreakouts = 0;

  body = body.replace(/<<<|>>>|END_UNTRUSTED_WEB|UNTRUSTED_WEB/gi, () => {
    sanitizedBreakouts += 1;
    return '[REDACTED_DELIMITER]';
  });

  const openDelimiter = `<<<UNTRUSTED_WEB_${nonceHex32}>>>`;
  const closeDelimiter = `<<<END_UNTRUSTED_WEB_${nonceHex32}>>>`;
  const safeHeader = `source=${meta.sourceId} url=${meta.url} sha256=${meta.contentSha256} trust=untrusted-web`;
  const spotlightedText = `${openDelimiter}\n${safeHeader}\n${body}\n${closeDelimiter}`;

  return {
    closeDelimiter,
    nonce: nonceHex32,
    openDelimiter,
    sanitizedBreakouts,
    spotlightedText,
  };
}
