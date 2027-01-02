import { stripPromptTokens } from './token-codec';

/** File attached to a turn, read back from the text of the message. */
export type PromptMessageAttachment = Readonly<{
  body?: string;
  mimeType?: string;
  name: string;
  sizeLabel?: string;
  truncated?: boolean;
}>;

type PromptTurnMetadata = Readonly<{
  attachments: readonly PromptMessageAttachment[];
  body: string;
  reviewComment: boolean;
  skills: readonly string[];
  webSearch: boolean;
}>;

const LEADING_TAG_RE =
  /^\s*\[(web-search|review-comment|skills:[^\r\n\]]+)\](?:[ \t]+|\r?\n|$)/i;
const ATTACHMENT_HEADER_RE = /(?:^|\r?\n\r?\n)\[attachment:\s*([^\r\n\]]+)\]/g;
const SIZE_RE = /^\d+(?:\.\d+)?\s*(?:B|KB|MB|GB)$/i;
const TRUNCATED = '…(truncated)';

function parseAttachment(header: string, text: string) {
  const [name = 'Attachment', second, third] = header
    .split('·')
    .map((part) => part.trim())
    .filter(Boolean);
  const isSize = third === undefined && SIZE_RE.test(second ?? '');
  const mimeType = isSize ? undefined : second;
  const sizeLabel = isSize ? second : third;
  const trimmed = text.replace(/^\r?\n/, '').trimEnd();
  const truncated = trimmed.endsWith(TRUNCATED);
  const body = truncated
    ? trimmed.slice(0, -TRUNCATED.length).trimEnd()
    : trimmed;
  return {
    ...(body ? { body } : {}),
    ...(mimeType ? { mimeType } : {}),
    name,
    ...(sizeLabel ? { sizeLabel } : {}),
    ...(truncated ? { truncated } : {}),
  };
}

/**
 * Reads the leading mode tags (`[web-search]`, `[skills:...]`, `[review-comment]`)
 * and the trailing `[attachment: name · mime · size]` blocks of a user turn.
 */
export function parsePromptTurnMetadata(message: string): PromptTurnMetadata {
  let rest = message;
  let reviewComment = false;
  let webSearch = false;
  const skills = new Set<string>();
  for (
    let match = LEADING_TAG_RE.exec(rest);
    match;
    match = LEADING_TAG_RE.exec(rest)
  ) {
    const [tag, list] = match[1].split(/:(.*)/s);
    if (tag.toLowerCase() === 'web-search') webSearch = true;
    if (tag.toLowerCase() === 'review-comment') reviewComment = true;
    for (const skill of (list ?? '').split(',')) {
      if (skill.trim()) skills.add(skill.trim());
    }
    rest = rest.slice(match[0].length);
  }

  const headers = [...rest.matchAll(ATTACHMENT_HEADER_RE)].filter(
    ([, header]) => header.trim()
  );
  return {
    attachments: headers.map((match, index) =>
      parseAttachment(
        match[1],
        rest.slice(match.index + match[0].length, headers[index + 1]?.index)
      )
    ),
    body: rest.slice(0, headers[0]?.index).trim(),
    reviewComment,
    skills: [...skills],
    webSearch,
  };
}

/** Turns a prompt into a plain one-line thread title, without tags, quotes and Markdown emphasis. */
export function formatPromptTitle(message: string): string {
  const { attachments, body } = parsePromptTurnMetadata(message);
  return stripPromptTokens(body || attachments[0]?.name || '')
    .replaceAll('&#x20;', ' ')
    .replace(/^\s*(?:>\s*)+/gm, '')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(
      /(^|[^\w\\])([*_`])([^\s*_`][\s\S]*?[^\s*_`]|[^\s*_`])\2(?=$|[^\w])/g,
      '$1$3'
    )
    .replace(/\s+/g, ' ')
    .trim();
}
