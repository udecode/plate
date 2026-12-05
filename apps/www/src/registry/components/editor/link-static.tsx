import { BaseLinkPlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

export function LinkElementStatic(
  props: EditorElementProps<typeof BaseLinkPlugin>
) {
  return (
    <EditorElement
      {...props}
      as="a"
      className="font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground"
      attributes={{
        ...props.attributes,
        ...props.editor.plugin(BaseLinkPlugin).api.getAttributes(props.element),
      }}
    >
      {props.children}
    </EditorElement>
  );
}

export const BaseLinkKit = [
  BaseLinkPlugin.configure({ component: LinkElementStatic }),
];
