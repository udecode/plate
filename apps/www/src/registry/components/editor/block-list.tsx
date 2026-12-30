'use client';

import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import { isElementNode, listMarker, type NodeJSON, setProps } from 'platejs';
import type { EditorElementProps } from 'platejs/react';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

type ListWrapperProps = EditorElementProps;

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
    const { listType } = props.element;

    if (!listType || listType === 'bulleted') return undefined;

    return function BlockListWrapper(innerProps: ListWrapperProps) {
      const marker = listMarker(innerProps.editor, innerProps.element);

      if (listType === 'task') {
        return <TaskListItem {...innerProps} />;
      }

      const listStyle =
        typeof innerProps.element.listStyle === 'string'
          ? innerProps.element.listStyle
          : undefined;
      const listId =
        typeof innerProps.element.listId === 'string'
          ? innerProps.element.listId
          : '';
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
          data-editor-html-list-id={listId}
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
      const marker = listMarker(editor, element);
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
  const strikeWhenChecked = props.element.listStyle !== 'no-strikethrough';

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
          props.element.checked === true &&
            strikeWhenChecked &&
            'text-muted-foreground line-through'
        )}
        data-list-style={
          typeof props.element.listStyle === 'string'
            ? props.element.listStyle
            : undefined
        }
      >
        <TodoMarker {...props} />
        {props.children}
      </li>
    </ul>
  );
}

function TodoMarker(props: ListWrapperProps) {
  const checked = props.element.checked === true;
  const taskText = nodeText(props.element).replace(/\s+/g, ' ').trim();
  const actionLabel = checked ? 'Mark task incomplete' : 'Mark task complete';

  return (
    <div
      className="absolute -start-6 top-0 flex h-[1lh] items-center select-none has-[+:is(.py-1,blockquote)]:top-1 has-[+:is([data-editor-content-host],[data-widget-content])>:is(.py-1,blockquote)]:top-1 has-[+[data-editor-content-host]>[data-widget-content]>:is(.py-1,blockquote)]:top-1 pointer-coarse:-start-10"
      contentEditable={false}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={taskText ? `${actionLabel}: ${taskText}` : actionLabel}
        data-checked={checked || undefined}
        data-slot="checkbox"
        data-state={checked ? 'checked' : 'unchecked'}
        className="group/checkbox peer relative flex size-4 shrink-0 items-center justify-center rounded-[4px] outline-none in-[[data-editor=true][contenteditable=false]]:pointer-events-none pointer-coarse:size-12 pointer-coarse:touch-manipulation"
        onClick={() => {
          if (props.editor.readOnly) return;

          props.editor.update((tx) => {
            setProps(tx, props.nodeKey, { checked: !checked });
          });
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
      >
        <span
          aria-hidden="true"
          data-checked={checked || undefined}
          data-state={checked ? 'checked' : 'unchecked'}
          className="cn-checkbox shrink-0 border-muted-foreground group-hover/checkbox:border-foreground group-focus-visible/checkbox:border-ring group-focus-visible/checkbox:ring-3 group-focus-visible/checkbox:ring-ring/50 data-checked:border-primary"
        >
          {checked && (
            <span
              data-slot="checkbox-indicator"
              className="cn-checkbox-indicator grid place-content-center text-current transition-none"
            >
              <CheckIcon className="size-3.5" />
            </span>
          )}
        </span>
      </button>
    </div>
  );
}
