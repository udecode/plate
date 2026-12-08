import type { BaseHorizontalRulePlugin } from 'platejs';
import { EditorElement, type EditorElementProps } from 'platejs/static';

export function HrElementStatic(
  props: EditorElementProps<typeof BaseHorizontalRulePlugin>
) {
  return (
    <EditorElement {...props}>
      <div className="cursor-text py-3" contentEditable={false}>
        <hr className="h-0.5 rounded-sm border-none bg-border bg-clip-content" />
      </div>
      {props.children}
    </EditorElement>
  );
}
