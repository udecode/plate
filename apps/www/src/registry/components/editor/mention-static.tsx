import { cn } from 'cn';
import { BaseMentionPlugin } from 'platejs/mention';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

export function MentionElementStatic(
  props: EditorElementProps<typeof BaseMentionPlugin> & {
    prefix?: string;
  }
) {
  const { prefix } = props;
  const { element } = props;
  const label = element.label ?? element.ref;
  const leaf = element.children[0];
  const hasUnderline = leaf.underline === true;
  const hasStrikethrough = leaf.strikethrough === true;

  return (
    <EditorElement
      {...props}
      as="span"
      className={cn(
        'inline-block rounded-md bg-muted px-1.5 py-0.5 align-baseline font-medium text-sm',
        leaf.bold === true && 'font-bold',
        leaf.italic === true && 'italic',
        hasUnderline && hasStrikethrough
          ? '[text-decoration-line:underline_line-through]'
          : cn(hasUnderline && 'underline', hasStrikethrough && 'line-through')
      )}
      attributes={{
        ...props.attributes,
        'data-editor-value': label,
      }}
    >
      {props.children}
      {prefix}
      {label}
    </EditorElement>
  );
}

export const BaseMentionKit = [
  BaseMentionPlugin.configure({
    component: MentionElementStatic,
  }),
];
