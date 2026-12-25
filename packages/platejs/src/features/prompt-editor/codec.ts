import {
  formatPromptCite,
  formatPromptMention,
  isPromptChipKind,
  isPromptCite,
  parsePromptMessage,
  type PromptChipKind,
  type PromptCite,
} from '../../ai/prompt';
import {
  type Descendant,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  nodeText,
  pluginElementType,
} from '../../core';

/** Element type used for inline citation chips managed by `PromptEditorPlugin`. */
export const PROMPT_CITE_TYPE = 'promptCite' as const;

/** Inline void element node holding a validated `PromptCite` payload. */
export interface PromptCiteElement extends ElementNode {
  readonly cite: PromptCite;
  readonly citeKey: string;
  readonly type: typeof PROMPT_CITE_TYPE;
}

let promptCiteKeyCounter = 0;

/** Returns a fresh editor-local key for a `promptCite` element node. */
export function nextPromptCiteKey(): string {
  promptCiteKeyCounter += 1;

  return `cite-${promptCiteKeyCounter}`;
}

export const getMentionType = (editor: Editor): string | null =>
  hasPlugin(editor, 'mention')
    ? (pluginElementType(editor, 'mention') ?? 'mention')
    : null;

export const isMentionElement = (
  node: Descendant,
  mentionType: string
): node is ElementNode & {
  kind?: PromptChipKind;
  label?: string;
  ref: string;
} =>
  isElementNode(node) &&
  node.type === mentionType &&
  typeof (node as Readonly<Record<string, unknown>>).ref === 'string';

export const isPromptCiteElement = (
  node: Descendant
): node is PromptCiteElement =>
  isElementNode(node) &&
  node.type === PROMPT_CITE_TYPE &&
  isPromptCite((node as Readonly<Record<string, unknown>>).cite);

export const collectDocMentions = (
  nodes: readonly Descendant[],
  mentionType: string | null,
  out = new Set<string>()
): Set<string> => {
  if (!mentionType) return out;
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (isMentionElement(node, mentionType)) {
      const label =
        typeof node.label === 'string' && node.label.length > 0
          ? node.label
          : node.ref;
      out.add(`${node.ref}\0${label}`);
    } else {
      collectDocMentions(node.children, mentionType, out);
    }
  }
  return out;
};

/** Serializes a prompt editor document into its canonical wire string. */
export const defaultSerializeValue = (
  children: readonly Descendant[],
  editor: Editor
): string => {
  const mentionType = getMentionType(editor);
  return children
    .map((block) =>
      isElementNode(block)
        ? block.children
            .map((node) => {
              if (mentionType && isMentionElement(node, mentionType)) {
                return formatPromptMention({
                  kind: isPromptChipKind(node.kind) ? node.kind : undefined,
                  label: node.label,
                  ref: node.ref,
                });
              }
              if (isPromptCiteElement(node)) {
                return formatPromptCite(node.cite);
              }
              return nodeText(node);
            })
            .join('')
        : ''
    )
    .join('\n');
};

/** Parses a prompt wire string into paragraph lines with typed mention and cite chips. */
export const defaultParseValue = (
  message: string,
  editor: Editor
): Descendant[] => {
  const mentionType = getMentionType(editor);

  return message.split('\n').map((line) => {
    const children: Descendant[] = [];

    for (const part of parsePromptMessage(line)) {
      if (part.type === 'text') {
        children.push({ text: part.text });
        continue;
      }

      if (part.type === 'mention') {
        if (!mentionType) {
          children.push({ text: formatPromptMention(part) });
          continue;
        }
        const prev = children.at(-1);
        if (!prev || isElementNode(prev)) children.push({ text: '' });
        children.push({
          children: [{ text: '' }],
          kind: part.kind,
          ...(part.label.trim().length > 0 ? { label: part.label } : {}),
          ref: part.ref,
          type: mentionType,
        });
        continue;
      }

      const prev = children.at(-1);
      if (!prev || isElementNode(prev)) children.push({ text: '' });
      children.push({
        children: [{ text: '' }],
        cite: part.cite,
        citeKey: nextPromptCiteKey(),
        type: PROMPT_CITE_TYPE,
      });
    }

    const last = children.at(-1);
    if (!last || isElementNode(last)) children.push({ text: '' });

    return { children, type: 'paragraph' };
  });
};
