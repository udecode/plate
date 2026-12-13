'use client';

import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import { ListPlugin, type RenderNodeWrapperProps } from 'platejs/react';
import React from 'react';

type ListWrapperProps = RenderNodeWrapperProps<typeof ListPlugin>;

const getMarkerOverflowPx = (
  label: string | undefined,
  indent: unknown
): number => {
  if (!label) return 0;

  const depth = typeof indent === 'number' && indent > 0 ? indent : 1;

  return label.length <= depth * 3
    ? 0
    : Math.ceil((label.length - depth * 3) * 8);
};

export const BlockList = Object.assign(
  (props: ListWrapperProps) => {
    const { listStyle, listType } = props.element;

    if (!listType || listType === 'bulleted') return undefined;

    return function BlockListWrapper(innerProps: ListWrapperProps) {
      const list = innerProps.editor.plugin(ListPlugin);
      const marker = list.read.marker(innerProps.element);

      if (listType === 'task') {
        return <TaskListItem {...innerProps} />;
      }

      const listStart = marker?.ordinal;
      const markerStyle =
        listStart === undefined
          ? 'none'
          : (marker?.cssStyle ?? listStyle ?? 'decimal');
      const markerOverflowPx = getMarkerOverflowPx(
        marker?.label,
        innerProps.element.indent
      );

      return (
        <ol
          className="relative m-0 p-0"
          data-editor-html-list-id={innerProps.element.listId ?? ''}
          data-editor-html-list-levels={
            innerProps.element.listLevels
              ? JSON.stringify(innerProps.element.listLevels)
              : undefined
          }
          data-list-marker={marker?.label}
          style={{
            listStyleType: markerStyle,
            ...(markerOverflowPx > 0 && {
              paddingInlineStart: `${markerOverflowPx}px`,
            }),
          }}
          start={listStart}
        >
          <li>{innerProps.children}</li>
        </ol>
      );
    };
  },
  {
    domSpec: ({
      editor,
      element,
    }: {
      editor: ListWrapperProps['editor'];
      element: ListWrapperProps['element'];
    }) => {
      const { listStyle, listType } = element;

      if (!listType || listType === 'bulleted') return [];
      if (listType === 'task') return null;

      const list = editor.plugin(ListPlugin);
      const marker = list.read.marker(element);
      const listStart = marker?.ordinal;
      const markerStyle =
        listStart === undefined
          ? 'none'
          : (marker?.cssStyle ?? listStyle ?? 'decimal');
      const markerOverflowPx = getMarkerOverflowPx(
        marker?.label,
        element.indent
      );

      return [
        {
          attrs: {
            'data-editor-html-list-id': element.listId ?? '',
            'data-editor-html-list-levels': element.listLevels
              ? JSON.stringify(element.listLevels)
              : undefined,
            'data-list-marker': marker?.label,
            start: listStart,
          },
          className: 'relative m-0 p-0',
          style: {
            listStyleType: markerStyle,
            ...(markerOverflowPx > 0 && {
              paddingInlineStart: `${markerOverflowPx}px`,
            }),
          },
          tag: 'ol',
        },
        { tag: 'li' },
      ];
    },
  }
);

function TaskListItem(props: ListWrapperProps) {
  return (
    <ul
      className="relative m-0 p-0"
      data-editor-html-list-id={props.element.listId ?? ''}
      data-editor-html-list-levels={
        props.element.listLevels
          ? JSON.stringify(props.element.listLevels)
          : undefined
      }
      style={{ listStyleType: 'none' }}
    >
      <li
        className={cn(
          'list-none',
          props.element.checked === true && 'text-muted-foreground line-through'
        )}
      >
        <TodoMarker {...props} />
        {props.children}
      </li>
    </ul>
  );
}

function TodoMarker(props: ListWrapperProps) {
  const checked = props.element.checked === true;

  return (
    <div
      className="absolute -start-6 top-0 flex h-[1lh] items-center select-none has-[+.py-1]:top-1"
      contentEditable={false}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={checked ? 'Mark task incomplete' : 'Mark task complete'}
        data-checked={checked || undefined}
        data-slot="checkbox"
        data-state={checked ? 'checked' : 'unchecked'}
        className="cn-checkbox peer relative shrink-0 border-muted-foreground outline-none hover:border-foreground in-[[data-editor=true][contenteditable=false]]:pointer-events-none data-checked:border-primary"
        onClick={() => {
          if (props.editor.read.view.isReadOnly()) return;

          props.editor
            .update({ history: 'new-batch' })
            .nodes.set({ checked: !checked }, { at: props.element });
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
      >
        {checked && (
          <span
            data-slot="checkbox-indicator"
            className="cn-checkbox-indicator grid place-content-center text-current transition-none"
          >
            <CheckIcon className="size-3.5" />
          </span>
        )}
      </button>
    </div>
  );
}
