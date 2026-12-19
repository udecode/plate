import { cn } from 'cn';
import {
  BaseListPlugin,
  type Editor,
  type Element,
  type ListType,
} from 'platejs';
import { BaseDetailsPlugin } from 'platejs/details';
import { BaseImagePlugin } from 'platejs/media';
import type { RenderStaticNodeWrapper } from 'platejs/static';
import { BaseUploadPlugin } from 'platejs/upload';
import * as React from 'react';

type ListWrapper = RenderStaticNodeWrapper<typeof BaseListPlugin>;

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

// Toggles, images, and uploads draw no wrapped children, so their bullets keep
// the marker on the block itself.
export const drawsBulletOnRoot = (editor: Editor, element: Element) =>
  element.listType === 'bulleted' &&
  [BaseDetailsPlugin, BaseImagePlugin, BaseUploadPlugin].some((descriptor) => {
    const plugin = editor.plugin(descriptor);

    return plugin.installed && element.type === plugin.schema.type;
  });

export const BlockListStatic: ListWrapper = (props) => {
  const { listStyle, listType } = props.element;

  if (!listType || drawsBulletOnRoot(props.editor, props.element)) {
    return undefined;
  }

  return function BlockListStaticWrapper(innerProps) {
    const list = innerProps.editor.plugin(BaseListPlugin);
    const marker = list.read.marker(innerProps.path);
    const listStart = listType === 'numbered' ? marker?.ordinal : undefined;

    return (
      <List
        {...innerProps}
        listMarkerLabel={marker?.label}
        listMarkerStyle={marker?.cssStyle}
        listStart={listStart}
        listStyle={listStyle}
        listType={listType}
      />
    );
  };
};

function List(
  props: Parameters<NonNullable<ReturnType<ListWrapper>>>[0] & {
    listMarkerLabel?: string;
    listMarkerStyle?: string;
    listStart?: number;
    listStyle?: string;
    listType: ListType;
  }
) {
  const { listMarkerLabel, listMarkerStyle, listStart, listStyle, listType } =
    props;
  const isTask = listType === 'task';
  const isBullet = listType === 'bulleted';
  const isNumbered = listType === 'numbered';
  const InnerList = isNumbered ? 'ol' : 'ul';
  const markerStyle =
    isNumbered && listStart === undefined
      ? 'none'
      : (listMarkerStyle ??
        listStyle ??
        (isNumbered ? 'decimal' : isBullet ? 'disc' : 'none'));
  const markerOverflowPx = isNumbered
    ? getMarkerOverflowPx(listMarkerLabel, props.element.indent)
    : 0;

  return (
    <InnerList
      className="relative m-0 p-0"
      data-editor-html-list-id={props.element.listId ?? ''}
      data-editor-html-list-levels={
        props.element.listLevels
          ? JSON.stringify(props.element.listLevels)
          : undefined
      }
      data-list-marker={listMarkerLabel}
      style={{
        listStyleType: markerStyle,
        ...(markerOverflowPx > 0 && {
          paddingInlineStart: `${markerOverflowPx}px`,
        }),
      }}
      start={isNumbered ? listStart : undefined}
    >
      <li
        data-editor-html-checked={
          isTask ? String(props.element.checked === true) : undefined
        }
        data-editor-html-indent={props.element.indent}
        data-editor-html-list-id={props.element.listId ?? ''}
        data-editor-html-list-levels={
          props.element.listLevels
            ? JSON.stringify(props.element.listLevels)
            : undefined
        }
        data-editor-html-list-restart={props.element.listRestart}
        data-editor-html-list-start={props.element.listStart}
        data-editor-html-list-style={listStyle}
        data-editor-html-list-type={listType}
        className={
          isTask
            ? cn(
                'list-none',
                props.element.checked === true &&
                  listStyle !== 'no-strikethrough' &&
                  'text-muted-foreground line-through'
              )
            : undefined
        }
      >
        {isTask && <TodoMarkerStatic {...props} />}
        {props.children}
      </li>
    </InnerList>
  );
}

function TodoMarkerStatic(
  props: Parameters<NonNullable<ReturnType<ListWrapper>>>[0] & {
    listStart?: number;
    listStyle?: string;
    listType: ListType;
  }
) {
  const checked = props.element.checked === true;

  return (
    <div className="absolute -start-6 top-0 flex h-[1lh] items-center select-none has-[+.py-1]:top-1 has-[+[data-widget-content]>.py-1]:top-1 has-[+[data-widget-content]>blockquote]:top-1 has-[+blockquote]:top-1">
      <button
        aria-checked={checked}
        aria-label={checked ? 'Completed task' : 'Incomplete task'}
        className={cn(
          'cn-checkbox peer relative pointer-events-none shrink-0 border-muted-foreground data-checked:border-primary',
          props.className
        )}
        data-checked={checked || undefined}
        data-slot="checkbox"
        data-state={checked ? 'checked' : 'unchecked'}
        role="checkbox"
        type="button"
      >
        <div
          className="cn-checkbox-indicator grid place-content-center text-current"
          data-slot="checkbox-indicator"
        >
          {checked && (
            <svg
              aria-hidden="true"
              className="size-3.5"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              viewBox="0 0 24 24"
            >
              <path d="M20 6 9 17l-5-5" />
            </svg>
          )}
        </div>
      </button>
    </div>
  );
}
