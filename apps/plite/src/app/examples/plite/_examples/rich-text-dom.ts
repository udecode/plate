import type { ElementNode } from 'platejs';
import type { RenderElementProps } from 'platejs/react';
import { createElement } from 'react';

const blockTags = new Map([
  ['block-quote', 'blockquote'],
  ['bulleted-list', 'ul'],
  ['heading-one', 'h1'],
  ['heading-two', 'h2'],
  ['heading-three', 'h3'],
  ['heading-four', 'h4'],
  ['heading-five', 'h5'],
  ['heading-six', 'h6'],
  ['list-item', 'li'],
  ['numbered-list', 'ol'],
]);

export const RichTextBlock = (props: RenderElementProps) => {
  const { attrs, style, tag } = RichTextBlock.domSpec(props);
  return createElement(
    tag,
    { ...props.attributes, ...attrs, style },
    props.children
  );
};

RichTextBlock.domSpec = ({ element }: { element: ElementNode }) => ({
  tag: blockTags.get(element.type) ?? 'p',
  ...(typeof element.align === 'string'
    ? { style: { textAlign: element.align } }
    : {}),
  ...(element.type === 'numbered-list' && typeof element.start === 'number'
    ? { attrs: { start: String(element.start) } }
    : {}),
});
