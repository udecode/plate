'use no memo';

import { LinkPlugin, linkGetAttributes } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export const LINK_CLASS_NAME =
  'font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground';

export function LinkElementStatic(
  props: EditorElementProps<typeof LinkPlugin>
) {
  return (
    <EditorElement
      {...props}
      as="a"
      className={LINK_CLASS_NAME}
      attributes={{
        ...props.attributes,
        ...linkGetAttributes(props.editor, props.element),
      }}
    >
      {props.children}
    </EditorElement>
  );
}

export const BaseLinkKit = [
  LinkPlugin.configure({ component: LinkElementStatic }),
];
