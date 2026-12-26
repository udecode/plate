'use client';

import { cn } from 'cn';
import {
  type HorizontalRulePlugin,
  type EditorElementProps,
  EditorElement,
  useEditorReadOnly,
} from 'platejs/react';

import { HR_DOM_SPEC } from './basic-blocks-spec';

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
