import { type Descendant, type SlateEditor, ElementApi } from 'platejs';

import type { DeserializeMdOptions } from '../deserializeMd';

import { MarkdownPlugin } from '../../MarkdownPlugin';
import { stripMarkdownBlocks } from './stripMarkdown';

export const deserializeInlineMd = (
  editor: SlateEditor,
  text: string,
  options?: DeserializeMdOptions
) => {
  const trimmedStart = text.trimStart();
  const leadingSpaces = text.slice(0, text.length - trimmedStart.length);
  const trimmedText = trimmedStart.trimEnd();
  const trailingSpaces = trimmedStart.slice(trimmedText.length);

  const strippedText = stripMarkdownBlocks(trimmedText);

  if (!strippedText) {
    return text ? [{ text }] : [];
  }

  const fragment: Descendant[] = [];

  if (leadingSpaces) {
    fragment.push({ text: leadingSpaces });
  }

  const result = editor
    .getApi(MarkdownPlugin)
    .markdown.deserialize(strippedText, options)[0];

  if (result) {
    const nodes = ElementApi.isElement(result) ? result.children : [result];
    fragment.push(...nodes);
  }
  if (trailingSpaces) {
    fragment.push({ text: trailingSpaces });
  }

  return fragment;
};
