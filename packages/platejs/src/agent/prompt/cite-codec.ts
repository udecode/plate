import { truncateSurrogateSafe } from '../../safety/untrusted';

/** Where a cited passage comes from. */
export type PromptCiteSource = 'artifact' | 'assistant' | 'document';

/** A passage and its surroundings, so that it is found again after small edits. */
export type PromptCiteTextSelector = Readonly<{
  end: number;
  prefix: string;
  start: number;
  suffix: string;
  text: string;
}>;

/** An anchored passage cited from an assistant reply, document, or artifact. */
export type PromptCite = PromptCiteTextSelector &
  Readonly<{
    blockId?: string;
    comment?: string;
    label?: string;
    source: PromptCiteSource;
    sourceId: string;
  }>;

/** Maximum character length accepted for cited passage text. */
export const PROMPT_CITE_MAX_TEXT_LENGTH = 8000;
/** Maximum character length accepted for an inline citation comment. */
export const PROMPT_CITE_MAX_COMMENT_LENGTH = 8000;

const MAX_ID_LENGTH = 512;
const CONTEXT_LENGTH = 32;
const HREF_PREFIX = 'prompt-cite://v1/';
const MAX_HREF_LENGTH =
  9 *
    (PROMPT_CITE_MAX_TEXT_LENGTH +
      PROMPT_CITE_MAX_COMMENT_LENGTH +
      MAX_ID_LENGTH * 2 +
      CONTEXT_LENGTH * 2) +
  1024;

const collapse = (text: string) => text.replace(/\s+/g, ' ');

const encodePathPart = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );

/** Whether a value is a complete cite within all length limits. */
export function isPromptCite(value: unknown): value is PromptCite {
  if (typeof value !== 'object' || value === null) return false;
  const cite = value as Record<string, unknown>;
  const isText = (key: string, max: number, min = 0) => {
    const text = cite[key];
    return typeof text === 'string' && text.length >= min && text.length <= max;
  };
  const isMissing = (key: string) => cite[key] === undefined;
  const { end, source, start, text } = cite;

  return (
    (source === 'assistant' ||
      source === 'document' ||
      source === 'artifact') &&
    isText('sourceId', MAX_ID_LENGTH, 1) &&
    isText('text', PROMPT_CITE_MAX_TEXT_LENGTH) &&
    (text as string).trim().length > 0 &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    (start as number) >= 0 &&
    (end as number) > (start as number) &&
    isText('prefix', CONTEXT_LENGTH) &&
    isText('suffix', CONTEXT_LENGTH) &&
    (isMissing('comment') ||
      isText('comment', PROMPT_CITE_MAX_COMMENT_LENGTH)) &&
    (isMissing('blockId') || isText('blockId', MAX_ID_LENGTH, 1)) &&
    (isMissing('label') || isText('label', MAX_ID_LENGTH))
  );
}

/** Returns a copy of `cite` with a trimmed optional comment. */
export function withPromptCiteComment(
  cite: PromptCite,
  comment: string
): PromptCite {
  const { comment: _previous, ...rest } = cite;
  const trimmed = comment.trim();
  return trimmed
    ? { ...rest, comment: trimmed.slice(0, PROMPT_CITE_MAX_COMMENT_LENGTH) }
    : rest;
}

/** Compact single-line label for a cite chip (prefers user comment over quoted text). */
export function promptCiteLabel(cite: PromptCite, maxLength = 64): string {
  const preview = collapse(cite.comment?.trim() || cite.text).trim();
  return preview.length <= maxLength
    ? preview
    : `${truncateSurrogateSafe(preview, maxLength)}…`;
}

/** Encodes a cite as a single-line `prompt-cite://v1/...` href. */
export function formatPromptCiteHref(cite: PromptCite): string {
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
  return `${HREF_PREFIX}${encodePathPart(cite.source)}/${encodePathPart(cite.sourceId)}?${query}`;
}

/** Reads a `prompt-cite://v1/...` href, or null when any part of it is invalid. */
export function parsePromptCiteHref(href: string): PromptCite | null {
  if (!href.startsWith(HREF_PREFIX) || href.length > MAX_HREF_LENGTH) {
    return null;
  }
  try {
    const { hash, searchParams } = new URL(href);
    const parts = href.slice(HREF_PREFIX.length).split('?', 1)[0].split('/');
    const start = searchParams.get('start') ?? '';
    const end = searchParams.get('end') ?? '';
    if (hash || parts.length !== 2 || !/^\d{1,16}$/.test(start)) return null;
    if (!/^\d{1,16}$/.test(end)) return null;

    const blockId = searchParams.get('block');
    const comment = searchParams.get('comment');
    const label = searchParams.get('label');
    const cite = {
      ...(blockId ? { blockId } : {}),
      ...(comment !== null ? { comment } : {}),
      end: Number(end),
      ...(label ? { label } : {}),
      prefix: searchParams.get('prefix'),
      source: decodeURIComponent(parts[0]),
      sourceId: decodeURIComponent(parts[1]),
      start: Number(start),
      suffix: searchParams.get('suffix'),
      text: searchParams.get('text'),
    };
    return isPromptCite(cite) ? cite : null;
  } catch {
    return null;
  }
}

/** Formats an inline cite as its single-line `<cite href="prompt-cite://v1/…"/>` tag. */
export function formatPromptCite(cite: PromptCite): string {
  return `<cite href="${formatPromptCiteHref(cite)}"/>`;
}

/**
 * Records a passage with 32 characters of context on each side. Offsets count
 * UTF-16 units of the text with its whitespace collapsed.
 */
export function createPromptCiteSelector(
  fullText: string,
  rawStart: number,
  rawEnd: number
): PromptCiteTextSelector | null {
  const text = fullText.slice(rawStart, rawEnd);
  if (!text.trim()) return null;

  const normalized = collapse(fullText);
  const startsInRun =
    rawStart > 0 && /^\s\s$/.test(fullText.slice(rawStart - 1, rawStart + 1));
  const start =
    collapse(fullText.slice(0, rawStart)).length - Number(startsInRun);
  const end = Math.max(start + 1, collapse(fullText.slice(0, rawEnd)).length);
  return {
    end,
    prefix: normalized
      .slice(Math.max(0, start - CONTEXT_LENGTH), start)
      .replace(/^[\uDC00-\uDFFF]/, ''),
    start,
    suffix: truncateSurrogateSafe(normalized.slice(end), CONTEXT_LENGTH),
    text,
  };
}

/** Finds a recorded passage in a text: the only place with the same context, or else the only place at all. */
export function findPromptCiteText(
  fullText: string,
  selector: PromptCiteTextSelector
): { end: number; start: number } | null {
  const normalized = collapse(fullText);
  const quote = collapse(selector.text);
  if (!quote.trim()) return null;

  const prefix = collapse(selector.prefix);
  const suffix = collapse(selector.suffix);
  let match: { end: number; start: number } | null = null;
  let only: { end: number; start: number } | null = null;
  let count = 0;
  for (
    let start = normalized.indexOf(quote);
    start !== -1;
    start = normalized.indexOf(quote, start + 1)
  ) {
    const end = start + quote.length;
    count += 1;
    only = { end, start };
    if (
      normalized.slice(Math.max(0, start - prefix.length), start) === prefix &&
      normalized.slice(end, end + suffix.length) === suffix
    ) {
      if (match) return null;
      match = only;
    }
  }
  return match ?? (count === 1 ? only : null);
}
