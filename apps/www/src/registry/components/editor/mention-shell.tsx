'use no memo';

import { cn } from 'cn';
import { MentionPlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export function MentionElementStatic(
  props: EditorElementProps & {
    prefix?: string;
  }
) {
  const { prefix } = props;
  const { element } = props;
  const label =
    typeof element.label === 'string'
      ? element.label
      : typeof element.ref === 'string'
        ? element.ref
        : '';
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
      data-editor-value={label}
    >
      {props.children}
      {prefix}
      {label}
    </EditorElement>
  );
}

export const BaseMentionKit = [
  MentionPlugin.configure({
    component: MentionElementStatic,
  }),
];
