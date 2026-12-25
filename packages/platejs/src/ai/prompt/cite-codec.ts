/** Source surface for an inline citation chip. */
export type PromptCiteSource = 'artifact' | 'assistant' | 'document';

/** An anchored passage cited from an assistant reply, document, or artifact. */
export type PromptCite = Readonly<{
  blockId?: string;
  comment?: string;
  end: number;
  label?: string;
  prefix: string;
  source: PromptCiteSource;
  sourceId: string;
  start: number;
  suffix: string;
  text: string;
}>;

/** Context selector used to relocate cited text after minor edits. */
export type PromptCiteTextSelector = Readonly<{
  end: number;
  prefix: string;
  start: number;
  suffix: string;
  text: string;
}>;

/** Maximum character length accepted for cited passage text. */
export const PROMPT_CITE_MAX_TEXT_LENGTH = 8000;
/** Maximum character length accepted for an inline citation comment. */
export const PROMPT_CITE_MAX_COMMENT_LENGTH = 8000;
/** Number of surrounding characters stored on each side of a citation selector. */
export const PROMPT_CITE_CONTEXT_LENGTH = 32;

const PROMPT_CITE_PROTOCOL = 'prompt-cite:';
const PROMPT_CITE_HREF_PREFIX = `${PROMPT_CITE_PROTOCOL}//v1/`;
const PROMPT_CITE_MAX_ID_LENGTH = 512;
const PROMPT_CITE_MAX_HREF_LENGTH =
  9 *
    (PROMPT_CITE_MAX_TEXT_LENGTH +
      PROMPT_CITE_MAX_COMMENT_LENGTH +
      PROMPT_CITE_MAX_ID_LENGTH * 2 +
      PROMPT_CITE_CONTEXT_LENGTH * 2) +
  1024;

const normalizeWhitespace = (text: string) => text.replace(/\s+/g, ' ');

const splitsSurrogatePair = (text: string, offset: number): boolean => {
  if (offset <= 0 || offset >= text.length) return false;
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);

  return (
    before >= 0xd8_00 &&
    before <= 0xdb_ff &&
    after >= 0xdc_00 &&
    after <= 0xdf_ff
  );
};

const encodePathPart = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );

const isCiteSource = (value: unknown): value is PromptCiteSource =>
  value === 'assistant' || value === 'document' || value === 'artifact';

/** Runtime guard validating a `PromptCite` payload. */
export function isPromptCite(value: unknown): value is PromptCite {
  if (typeof value !== 'object' || value === null) return false;

  const cite = value as Record<string, unknown>;

  if (
    !isCiteSource(cite.source) ||
    typeof cite.sourceId !== 'string' ||
    cite.sourceId.length === 0 ||
    cite.sourceId.length > PROMPT_CITE_MAX_ID_LENGTH ||
    typeof cite.text !== 'string' ||
    cite.text.trim().length === 0 ||
    cite.text.length > PROMPT_CITE_MAX_TEXT_LENGTH ||
    typeof cite.start !== 'number' ||
    typeof cite.end !== 'number' ||
    !Number.isSafeInteger(cite.start) ||
    !Number.isSafeInteger(cite.end) ||
    cite.start < 0 ||
    cite.end <= cite.start ||
    typeof cite.prefix !== 'string' ||
    cite.prefix.length > PROMPT_CITE_CONTEXT_LENGTH ||
    typeof cite.suffix !== 'string' ||
    cite.suffix.length > PROMPT_CITE_CONTEXT_LENGTH
  ) {
    return false;
  }

  if (
    cite.comment !== undefined &&
    (typeof cite.comment !== 'string' ||
      cite.comment.length > PROMPT_CITE_MAX_COMMENT_LENGTH)
  ) {
    return false;
  }

  if (
    cite.blockId !== undefined &&
    (typeof cite.blockId !== 'string' ||
      cite.blockId.length === 0 ||
      cite.blockId.length > PROMPT_CITE_MAX_ID_LENGTH)
  ) {
    return false;
  }

  if (
    cite.label !== undefined &&
    (typeof cite.label !== 'string' ||
      cite.label.length > PROMPT_CITE_MAX_ID_LENGTH)
  ) {
    return false;
  }

  return true;
}

/** Returns a copy of `cite` with a trimmed optional comment. */
export function withPromptCiteComment(
  cite: PromptCite,
  comment: string
): PromptCite {
  const { comment: _prev, ...rest } = cite;
  const trimmed = comment.trim();

  return trimmed
    ? { ...rest, comment: trimmed.slice(0, PROMPT_CITE_MAX_COMMENT_LENGTH) }
    : rest;
}

/** Compact single-line label for a cite chip (prefers user comment over quoted text). */
export function promptCiteLabel(cite: PromptCite, maxLength = 64): string {
  const preview = normalizeWhitespace(cite.comment?.trim() || cite.text).trim();

  if (preview.length <= maxLength) return preview;

  let end = maxLength;

  if (splitsSurrogatePair(preview, end)) end -= 1;

  return `${preview.slice(0, end)}…`;
}

/** Encodes a `PromptCite` as a single-line `prompt-cite://v1/...` href. */
export function formatPromptCiteHref(cite: PromptCite): string {
  const path = `${encodePathPart(cite.source)}/${encodePathPart(cite.sourceId)}`;
  const query = new URLSearchParams({
    end: String(cite.end),
    prefix: cite.prefix,
    start: String(cite.start),
    suffix: cite.suffix,
    text: cite.text,
  });

  if (cite.blockId) query.set('block', cite.blockId);
  if (cite.label) query.set('label', cite.label);
  if (cite.comment !== undefined) query.set('comment', cite.comment);

  return `${PROMPT_CITE_HREF_PREFIX}${path}?${query.toString()}`;
}

/** Parses a `prompt-cite://v1/...` href back into a validated `PromptCite`. */
export function parsePromptCiteHref(href: string): PromptCite | null {
  if (
    !href.startsWith(PROMPT_CITE_HREF_PREFIX) ||
    href.length > PROMPT_CITE_MAX_HREF_LENGTH
  ) {
    return null;
  }

  try {
    const url = new URL(href);
    const rawPath = href.slice(PROMPT_CITE_HREF_PREFIX.length).split('?', 1)[0];
    const parts = rawPath ? rawPath.split('/') : [];

    if (
      url.protocol !== PROMPT_CITE_PROTOCOL ||
      url.hostname !== 'v1' ||
      parts.length !== 2 ||
      url.username ||
      url.password ||
      url.port ||
      url.hash
    ) {
      return null;
    }

    const source = decodeURIComponent(parts[0] ?? '');
    const sourceId = decodeURIComponent(parts[1] ?? '');
    const text = url.searchParams.get('text');
    const startRaw = url.searchParams.get('start') ?? '';
    const endRaw = url.searchParams.get('end') ?? '';
    const prefix = url.searchParams.get('prefix');
    const suffix = url.searchParams.get('suffix');

    if (
      text === null ||
      prefix === null ||
      suffix === null ||
      !/^\d{1,16}$/.test(startRaw) ||
      !/^\d{1,16}$/.test(endRaw)
    ) {
      return null;
    }

    const blockId = url.searchParams.get('block') ?? undefined;
    const label = url.searchParams.get('label') ?? undefined;
    const comment = url.searchParams.get('comment') ?? undefined;
    const candidate: PromptCite = {
      ...(blockId ? { blockId } : {}),
      ...(comment !== undefined ? { comment } : {}),
      end: Number(endRaw),
      ...(label ? { label } : {}),
      prefix,
      source: source as PromptCiteSource,
      sourceId,
      start: Number(startRaw),
      suffix,
      text,
    };

    return isPromptCite(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/** Formats an inline cite as its single-line `<cite href="prompt-cite://v1/…"/>` tag. */
export function formatPromptCite(cite: PromptCite): string {
  return `<cite href="${formatPromptCiteHref(cite)}"/>`;
}

/**
 * Computes a normalized-whitespace UTF-16 offset selector with 32-char prefix
 * and suffix context so a citation can relocate its span after minor edits.
 */
export function createPromptCiteSelector(
  fullText: string,
  rawStart: number,
  rawEnd: number
): PromptCiteTextSelector | null {
  const quote = fullText.slice(rawStart, rawEnd);

  if (quote.trim().length === 0) return null;

  const normalized = normalizeWhitespace(fullText);
  let start = normalizeWhitespace(fullText.slice(0, rawStart)).length;

  if (
    rawStart > 0 &&
    /\s/.test(fullText[rawStart - 1] ?? '') &&
    /\s/.test(fullText[rawStart] ?? '')
  ) {
    start -= 1;
  }

  const end = Math.max(
    start + 1,
    normalizeWhitespace(fullText.slice(0, rawEnd)).length
  );
  let prefixStart = Math.max(0, start - PROMPT_CITE_CONTEXT_LENGTH);
  let suffixEnd = Math.min(normalized.length, end + PROMPT_CITE_CONTEXT_LENGTH);

  if (splitsSurrogatePair(normalized, prefixStart)) prefixStart += 1;
  if (splitsSurrogatePair(normalized, suffixEnd)) suffixEnd -= 1;

  return {
    end,
    prefix: normalized.slice(prefixStart, start),
    start,
    suffix: normalized.slice(end, suffixEnd),
    text: quote,
  };
}

/**
 * Locates a saved `PromptCiteTextSelector` inside `fullText` (normalized UTF-16
 * offsets). Prefers exact offset + prefix/suffix match, then unique context
 * match, then unique text occurrence.
 */
export function findPromptCiteText(
  fullText: string,
  selector: PromptCiteTextSelector
): { end: number; start: number } | null {
  const normalized = normalizeWhitespace(fullText);
  const quote = normalizeWhitespace(selector.text);

  if (quote.trim().length === 0) return null;

  const prefix = normalizeWhitespace(selector.prefix);
  const suffix = normalizeWhitespace(selector.suffix);
  const matchesContext = (start: number, end: number) =>
    normalized.slice(Math.max(0, start - prefix.length), start) === prefix &&
    normalized.slice(end, end + suffix.length) === suffix;

  let match: { end: number; start: number } | null =
    Number.isSafeInteger(selector.start) &&
    Number.isSafeInteger(selector.end) &&
    selector.start >= 0 &&
    selector.end - selector.start === quote.length &&
    normalized.slice(selector.start, selector.end) === quote &&
    matchesContext(selector.start, selector.end)
      ? { end: selector.end, start: selector.start }
      : null;

  let onlyQuote: { end: number; start: number } | null = null;
  let quoteCount = 0;

  for (
    let start = normalized.indexOf(quote);
    start !== -1;
    start = normalized.indexOf(quote, start + 1)
  ) {
    const end = start + quote.length;

    quoteCount += 1;
    onlyQuote = { end, start };
    if (!matchesContext(start, end)) continue;
    if (match !== null && match.start !== start) return null;
    match = { end, start };
  }

  return match ?? (quoteCount === 1 ? onlyQuote : null);
}
