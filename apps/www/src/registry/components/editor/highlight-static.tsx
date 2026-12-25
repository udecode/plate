import type { HighlightPlugin } from 'platejs';
import { type EditorLeafProps, EditorLeaf } from 'platejs/static';

export function HighlightLeafStatic(
  props: EditorLeafProps<typeof HighlightPlugin>
) {
  return (
    <EditorLeaf {...props} as="mark" className="bg-highlight/30 text-inherit">
      {props.children}
    </EditorLeaf>
  );
}
