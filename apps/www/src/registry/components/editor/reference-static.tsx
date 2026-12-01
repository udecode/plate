import { cn } from 'cn';
import { BaseReferencePlugin } from 'platejs/reference';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

export function ReferenceElementStatic(
  props: EditorElementProps<typeof BaseReferencePlugin>
) {
  const { element } = props;
  const label = element.alias ?? element.label ?? element.ref;
  const leaf = element.children[0];
  const hasUnderline = leaf.underline === true;
  const hasStrikethrough = leaf.strikethrough === true;

  return (
    <EditorElement
      {...props}
      as="span"
      className={cn(
        'inline-block rounded-md border border-border bg-muted/70 px-1.5 py-0.5 align-baseline font-medium text-sm',
        leaf.bold === true && 'font-bold',
        leaf.italic === true && 'italic',
        hasUnderline && hasStrikethrough
          ? '[text-decoration-line:underline_line-through]'
          : cn(hasUnderline && 'underline', hasStrikethrough && 'line-through')
      )}
      attributes={{
        ...props.attributes,
        'data-editor-value': label,
        'data-slot': 'reference-static',
      }}
    >
      {props.children}
      {label}
    </EditorElement>
  );
}

export const BaseReferenceKit = [
  BaseReferencePlugin.configure({
    component: ReferenceElementStatic,
  }),
];
