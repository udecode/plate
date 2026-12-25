'use client';

import { cn } from 'cn';
import {
  type HorizontalRulePlugin,
  type EditorElementProps,
  EditorElement,
  useEditorReadOnly,
} from 'platejs/react';

const HR_DOM_SPEC = Object.freeze({
  attrs: { draggable: 'true', role: 'separator' },
  className:
    'editor-horizontalRule group/selected py-3 after:block after:h-0.5 after:rounded-sm after:bg-border after:transition-colors in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:after:ring-2 in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:after:ring-ring in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:after:ring-offset-2 in-[[contenteditable=true]]:cursor-pointer in-[[contenteditable=true]]:hover:after:bg-muted-foreground/40',
  tag: 'div',
  wrappers: [
    {
      attrs: { 'data-editor-spacer': 'true' },
      className:
        'h-0 overflow-hidden pointer-events-none caret-transparent text-transparent text-[0px] leading-none',
      tag: 'div',
    },
  ],
});

export function HrElement(
  props: EditorElementProps<typeof HorizontalRulePlugin>
) {
  const readOnly = useEditorReadOnly();

  return (
    <EditorElement {...props} className="group/selected">
      <div
        className={cn('py-3', !readOnly && 'group cursor-pointer')}
        contentEditable={false}
      >
        <hr
          className={cn(
            'h-0.5 rounded-sm border-none bg-border bg-clip-content transition-colors in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-offset-2',
            !readOnly && 'group-hover:bg-muted-foreground/40'
          )}
        />
      </div>
      {props.children}
    </EditorElement>
  );
}

HrElement.domSpec = () => HR_DOM_SPEC;
