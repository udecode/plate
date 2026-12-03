export {
  type CommandArgument,
  type CommandArgumentOption,
  type ParameterizedCommandLike,
  getCommandDefaultArguments,
  matchParameterizedCommand,
  validateCommandArguments,
} from './command-arguments';

export type PromptEditorItem = {
  description?: string;
  group?: string;
  keywords?: readonly string[];
  label: string;
  preview?: string;
  ref: string;
};

export type PromptMessagePart =
  | { text: string; type: 'text' }
  | { label: string; ref: string; type: 'mention' };

const MENTION_TAG = /<mention ref="([^"<>\r\n]+)">([^<>\r\n]*)<\/mention>/g;

const escapeMentionText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const unescapeMentionText = (text: string) =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');

const normalizeMentionField = (text: string) => text.replace(/[\r\n]+/g, ' ');

/** Formats a mention chip as its `<mention ref="…">label</mention>` tag. */
export function formatPromptMention({
  label,
  ref,
}: {
  label?: string;
  ref: string;
}) {
  const safeRef = escapeMentionText(normalizeMentionField(ref)).replaceAll(
    '"',
    '&quot;'
  );
  const safeLabel = escapeMentionText(normalizeMentionField(label ?? ref));

  return `<mention ref="${safeRef}">${safeLabel}</mention>`;
}

/** A quoted excerpt that a prompt sends ahead of its typed text. */
export type PromptQuote = Readonly<{
  blockId?: string;
  id: string;
  label: string;
  source: 'assistant' | 'document';
  text: string;
}>;

const QUOTE_LINE =
  /^<quote source="(assistant|document)" label="([^"<>\r\n]*)"(?: block="([^"<>\r\n]+)")?>([^<>\r\n]*)<\/quote>$/;

const escapeQuoteAttribute = (text: string) =>
  escapeMentionText(normalizeMentionField(text)).replaceAll('"', '&quot;');

/** Appends a quote unless the list already holds the same source and text. */
export function appendPromptQuote(
  current: readonly PromptQuote[],
  quote: Omit<PromptQuote, 'id'>,
  id: string
): readonly PromptQuote[] {
  return current.some(
    (item) => item.source === quote.source && item.text === quote.text
  )
    ? current
    : [...current, { ...quote, id }];
}

/**
 * Puts each quote on its own `<quote source="…" label="…">text</quote>` line
 * ahead of the text. Returns the text unchanged when there are no quotes.
 */
export function formatQuotedPrompt(
  quotes: readonly PromptQuote[],
  text: string
) {
  if (quotes.length === 0) return text;

  const tags = quotes.map((quote) => {
    const block = quote.blockId
      ? ` block="${escapeQuoteAttribute(quote.blockId)}"`
      : '';
    const body = escapeMentionText(normalizeMentionField(quote.text));

    return `<quote source="${quote.source}" label="${escapeQuoteAttribute(quote.label)}"${block}>${body}</quote>`;
  });

  return text ? `${tags.join('\n')}\n${text}` : tags.join('\n');
}

/**
 * Splits the leading `<quote>` lines of a message from the text after them.
 * Safe to import from Server Components and route handlers.
 */
export function parseQuotedPrompt(message: string): {
  quotes: PromptQuote[];
  text: string;
} {
  const quotes: PromptQuote[] = [];
  let start = 0;

  while (message.startsWith('<quote ', start)) {
    const lineEnd = message.indexOf('\n', start);
    const end = lineEnd === -1 ? message.length : lineEnd;
    const match = QUOTE_LINE.exec(message.slice(start, end));

    if (!match) break;

    const [, source, label, blockId, text] = match;

    quotes.push({
      ...(blockId ? { blockId: unescapeMentionText(blockId) } : {}),
      id: `quote-${quotes.length}`,
      label: unescapeMentionText(label),
      source: source === 'document' ? 'document' : 'assistant',
      text: unescapeMentionText(text),
    });
    start = lineEnd === -1 ? message.length : lineEnd + 1;
  }

  return quotes.length === 0
    ? { quotes, text: message }
    : { quotes, text: message.slice(start) };
}

/**
 * Splits a prompt message into raw text parts and unescaped mention parts.
 * Safe to import from Server Components and route handlers.
 */
export function parsePromptMessage(message: string): PromptMessagePart[] {
  const parts: PromptMessagePart[] = [];
  let textStart = 0;

  const pushText = (text: string) => {
    if (!text) return;

    const prev = parts.at(-1);

    if (prev?.type === 'text') {
      prev.text += text;
    } else {
      parts.push({ text, type: 'text' });
    }
  };

  for (const match of message.matchAll(MENTION_TAG)) {
    const rawRef = match[1];

    if (!rawRef.trim()) continue;

    pushText(message.slice(textStart, match.index));
    parts.push({
      label: unescapeMentionText(match[2]),
      ref: unescapeMentionText(rawRef),
      type: 'mention',
    });
    textStart = match.index + match[0].length;
  }

  pushText(message.slice(textStart));

  return parts;
}
