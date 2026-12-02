'use client';

import { cn } from 'cn';
import {
  type HorizontalRulePlugin,
  type EditorElementProps,
  EditorElement,
  useEditorFocused,
  useEditorReadOnly,
  useElementSelected,
} from 'platejs/react';
import * as React from 'react';

export function HrElement(
  props: EditorElementProps<typeof HorizontalRulePlugin>
) {
  const readOnly = useEditorReadOnly();
  const selected = useElementSelected({ mode: 'text' });
  const focused = useEditorFocused();

  return (
    <EditorElement {...props}>
      <div
        className={cn('py-3', !readOnly && 'group cursor-pointer')}
        contentEditable={false}
      >
        <hr
          className={cn(
            'h-0.5 rounded-sm border-none bg-border bg-clip-content transition-colors',
            !readOnly && 'group-hover:bg-muted-foreground/40',
            selected && focused && 'ring-2 ring-ring ring-offset-2'
          )}
        />
      </div>
      {props.children}
    </EditorElement>
  );
}
