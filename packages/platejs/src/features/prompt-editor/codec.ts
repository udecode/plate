import {
  formatPromptCite,
  formatPromptMention,
  isPromptChipKind,
  isPromptCite,
  parsePromptMessage,
  type PromptChipKind,
  type PromptCite,
} from '../../agent/prompt';
import {
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  type Json,
  type NodeJSON,
  pluginElementType,
} from '../../core';

/** Element type used for inline citation chips managed by `PromptEditorPlugin`. */
export const PROMPT_CITE_TYPE = 'promptCite' as const;

/** Inline void element node holding a validated `PromptCite` payload. */
export type PromptCiteElement = ElementNode & {
  readonly cite: PromptCite;
  readonly citeKey: string;
  readonly type: typeof PROMPT_CITE_TYPE;
};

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
  node: NodeJSON,
  mentionType: string
): node is ElementNode & {
  kind?: PromptChipKind;
  label?: string;
  ref: string;
} =>
  isElementNode(node) &&
  node.type === mentionType &&
  typeof node.ref === 'string';

export const isPromptCiteElement = (
  node: NodeJSON
): node is PromptCiteElement =>
  isElementNode(node) &&
  node.type === PROMPT_CITE_TYPE &&
  isPromptCite(node.cite);

export function nodePlainText(node: NodeJSON): string {
  if (!isElementNode(node)) return node.text;
  return (node.children ?? []).map(nodePlainText).join('');
}

export const collectDocMentions = (
  nodes: readonly NodeJSON[],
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
  children: readonly NodeJSON[],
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
              return nodePlainText(node);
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
): NodeJSON[] => {
  const mentionType = getMentionType(editor);

  return message.split('\n').map((line) => {
    const children: NodeJSON[] = [];

    for (const part of parsePromptMessage(line)) {
      if (part.type === 'text') {
        if (part.text) children.push({ text: part.text });
        continue;
      }

      if (part.type === 'mention') {
        if (!mentionType) {
          children.push({ text: formatPromptMention(part) });
          continue;
        }
        children.push({
          children: [],
          kind: part.kind,
          ...(part.label.trim().length > 0 ? { label: part.label } : {}),
          ref: part.ref,
          type: mentionType,
        });
        continue;
      }

      children.push({
        children: [],
        cite: part.cite as unknown as Json,
        citeKey: nextPromptCiteKey(),
        type: PROMPT_CITE_TYPE,
      });
    }

    return { children, type: 'paragraph' };
  });
};
