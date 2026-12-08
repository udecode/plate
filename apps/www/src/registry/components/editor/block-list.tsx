'use client';

import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import type { ListType } from 'platejs';
import { ListPlugin, type RenderNodeWrapper } from 'platejs/react';
import React from 'react';

type ListWrapper = RenderNodeWrapper<typeof ListPlugin>;

export const BlockList: ListWrapper = (props) => {
  const { listStyle, listType } = props.element;

  if (!listType || listType === 'bulleted') return undefined;

  return function BlockListWrapper(innerProps) {
    const list = innerProps.editor.plugin(ListPlugin);
    const marker = list.read.marker?.(innerProps.element);
    const isNumbered = listType === 'numbered';
    const listStart = isNumbered
      ? marker
        ? marker.ordinal
        : list.read.ordinal(innerProps.element)
      : undefined;

    if (listType !== 'task') {
      const InnerList = isNumbered ? 'ol' : 'ul';
      const markerStyle =
        isNumbered && listStart === undefined
          ? 'none'
          : (marker?.cssStyle ??
            listStyle ??
            (isNumbered ? 'decimal' : 'none'));

      return (
        <InnerList
          className="relative m-0 p-0"
          data-editor-html-list-id={innerProps.element.listId ?? ''}
          data-editor-html-list-levels={
            innerProps.element.listLevels
              ? JSON.stringify(innerProps.element.listLevels)
              : undefined
          }
          data-list-marker={marker?.label}
          style={{ listStyleType: markerStyle }}
          start={isNumbered ? listStart : undefined}
        >
          <li>{innerProps.children}</li>
        </InnerList>
      );
    }

    return (
      <List
        {...innerProps}
        listMarkerLabel={marker?.label}
        listStart={listStart}
        listStyle={marker?.cssStyle ?? listStyle}
        listType={listType}
      />
    );
  };
};

function List(
  props: Parameters<ListWrapper>[0] & {
    lineBreakBadge?: React.ReactNode;
    listMarkerLabel?: string;
    listStart?: number;
    listStyle?: string;
    listType: ListType;
  }
) {
  const { listMarkerLabel, listStart, listStyle, listType } = props;
  const isTask = listType === 'task';
  const isNumbered = listType === 'numbered';
  const InnerList = isNumbered ? 'ol' : 'ul';
  const markerStyle =
    isNumbered && listStart === undefined
      ? 'none'
      : (listStyle ?? (isNumbered ? 'decimal' : 'none'));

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
      style={{ listStyleType: markerStyle }}
      start={isNumbered ? listStart : undefined}
    >
      <li
        className={
          isTask
            ? cn(
                'list-none',
                props.element.checked === true &&
                  'text-muted-foreground line-through'
              )
            : undefined
        }
      >
        {isTask && <TodoMarker {...props} />}
        {props.children}
        {props.lineBreakBadge}
      </li>
    </InnerList>
  );
}

function TodoMarker(
  props: Parameters<ListWrapper>[0] & {
    lineBreakBadge?: React.ReactNode;
    listStart?: number;
    listStyle?: string;
    listType: ListType;
  }
) {
  const checked = props.element.checked === true;

  return (
    <div
      className="absolute -start-6 top-1 flex h-[1lh] items-center select-none"
      contentEditable={false}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={checked ? 'Mark task incomplete' : 'Mark task complete'}
        data-slot="checkbox"
        data-state={checked ? 'checked' : 'unchecked'}
        className="peer grid size-4 shrink-0 place-content-center rounded-[4px] border border-input transition-shadow outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 in-[[data-editor=true][contenteditable=false]]:pointer-events-none data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground dark:bg-input/30 dark:data-[state=checked]:bg-primary"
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
            className="grid place-content-center text-current transition-none"
          >
            <CheckIcon className="size-3.5" />
          </span>
        )}
      </button>
    </div>
  );
}
