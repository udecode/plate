import { LinkPlugin, linkGetAttributes } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export function LinkElementStatic(
  props: EditorElementProps<typeof LinkPlugin>
) {
  return (
    <EditorElement
      {...props}
      as="a"
      className="font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground"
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
