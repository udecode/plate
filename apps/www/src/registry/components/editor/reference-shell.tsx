'use no memo';

import { cn } from 'cn';
import { ReferencePlugin } from 'platejs/labs/reference';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export function ReferenceElementStatic(props: EditorElementProps) {
  const { element } = props;
  const label =
    typeof element.alias === 'string'
      ? element.alias
      : typeof element.label === 'string'
        ? element.label
        : typeof element.ref === 'string'
          ? element.ref
          : '';
  const leaf = element.children[0];
  const isBold = element.bold === true || leaf?.bold === true;
  const isItalic = element.italic === true || leaf?.italic === true;
  const hasUnderline = element.underline === true || leaf?.underline === true;
  const hasStrikethrough =
    element.strikethrough === true || leaf?.strikethrough === true;

  return (
    <EditorElement
      {...props}
      as="span"
      className={cn(
        'inline-block rounded-md border border-border bg-muted/70 px-1.5 py-0.5 align-baseline font-medium text-sm',
        isBold && 'font-bold',
        isItalic && 'italic',
        hasUnderline && hasStrikethrough
          ? '[text-decoration-line:underline_line-through]'
          : cn(hasUnderline && 'underline', hasStrikethrough && 'line-through')
      )}
      data-editor-value={label}
      data-slot="reference-static"
    >
      {props.children}
      {label}
    </EditorElement>
  );
}

export const BaseReferenceKit = [
  ReferencePlugin.configure({
    component: ReferenceElementStatic,
  }),
];
