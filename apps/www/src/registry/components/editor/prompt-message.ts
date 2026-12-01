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
