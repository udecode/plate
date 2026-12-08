import type { BaseHighlightPlugin } from 'platejs';
import { EditorLeaf, type EditorLeafProps } from 'platejs/static';

export function HighlightLeafStatic(
  props: EditorLeafProps<typeof BaseHighlightPlugin>
) {
  return (
    <EditorLeaf {...props} as="mark" className="bg-highlight/30 text-inherit">
      {props.children}
    </EditorLeaf>
  );
}
