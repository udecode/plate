import { type Descendant, type Element, ElementApi } from '../../core';
import type { PluginFormatRegistry } from '../../lib/plugin/PluginFormatContext';
import { PLUGINS } from '../../utils/plate-keys';

export const UNLANDED_MARKDOWN_PARAGRAPH_TYPE = 'markdown:paragraph';

export const getMarkdownParagraphType = (
  registry: Pick<PluginFormatRegistry, 'type'>
) => registry.type(PLUGINS.paragraph) ?? UNLANDED_MARKDOWN_PARAGRAPH_TYPE;

export const landsMarkdownParagraph = (
  registry: Pick<PluginFormatRegistry, 'type'>
) => registry.type(PLUGINS.paragraph) === undefined;

export const groupMarkdownInlineRuns = (
  children: readonly Descendant[],
  options: Readonly<{
    defaultEmpty?: boolean;
    isBlock: (node: Element) => boolean;
    paragraphType: string;
  }>
): Element[] => {
  const content: Element[] = [];
  let inline: Descendant[] = [];
  const flush = () => {
    if (inline.length === 0) return;
    content.push({
      children: inline,
      type: options.paragraphType,
    });
    inline = [];
  };

  for (const child of children) {
    if (ElementApi.isElement(child) && options.isBlock(child)) {
      flush();
      content.push(child);
    } else {
      inline.push(child);
    }
  }
  flush();

  return content.length > 0 || !options.defaultEmpty
    ? content
    : [
        {
          children: [{ text: '' }],
          type: options.paragraphType,
        },
      ];
};
