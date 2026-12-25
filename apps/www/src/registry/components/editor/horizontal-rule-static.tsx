import type { HorizontalRulePlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export function HrElementStatic(
  props: EditorElementProps<typeof HorizontalRulePlugin>
) {
  return (
    <EditorElement {...props}>
      <div className="py-3">
        <hr className="h-0.5 rounded-sm border-none bg-border bg-clip-content" />
      </div>
      {props.children}
    </EditorElement>
  );
}
