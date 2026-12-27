'use no memo';

import { ColumnGroupPlugin, ColumnItemPlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import type * as React from 'react';

export function ColumnElementStatic(
  props: EditorElementProps<typeof ColumnItemPlugin>
) {
  return (
    <div
      className="group/column relative min-w-0 flex-(--column-weight)"
      style={
        { '--column-weight': props.element.width ?? 1 } as React.CSSProperties
      }
    >
      <EditorElement className="h-full pt-2" {...props}>
        <div className="relative h-full border border-transparent px-2.5 py-2.5 sm:px-3.5 sm:py-3 [&_[data-widget-content]>*:first-child]:mt-0 [&>*:first-child]:mt-0">
          {props.children}
        </div>
      </EditorElement>
    </div>
  );
}

export function ColumnGroupElementStatic(
  props: EditorElementProps<typeof ColumnGroupPlugin>
) {
  return (
    <EditorElement className="my-4" {...props}>
      <div className="flex size-full gap-4 rounded">{props.children}</div>
    </EditorElement>
  );
}

export const BaseColumnKit = [
  ColumnGroupPlugin.configure({
    component: ColumnGroupElementStatic,
  }),
  ColumnItemPlugin.configure({
    component: ColumnElementStatic,
  }),
];
