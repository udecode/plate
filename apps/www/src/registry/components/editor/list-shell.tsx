'use no memo';

import { cn } from 'cn';
import {
  DetailsPlugin,
  type Editor,
  type ElementNode,
  hasPlugin,
  injectFacet,
  listMarker,
  ListPlugin,
  type ListType,
  type Path,
  pluginElementType,
  PLUGINS,
  provide,
  slotFacet,
} from 'platejs';
import { ImagePlugin } from 'platejs/media';
import { UploadPlugin } from 'platejs/upload';
import type * as React from 'react';

import { BaseIndentKit } from './indent-config';

type ListWrapper = (props: {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: ElementNode & {
    readonly listStyle?: string;
    readonly listType?: ListType;
  };
  readonly path: Path;
}) =>
  | ((props: {
      readonly attributes?: Readonly<Record<string, unknown>>;
      readonly children?: React.ReactNode;
      readonly className?: string;
      readonly editor: Editor;
      readonly element: ElementNode & {
        readonly listStyle?: string;
        readonly listType?: ListType;
      };
      readonly path: Path;
    }) => React.ReactNode)
  | undefined;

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
export const drawsBulletOnRoot = (editor: Editor, element: ElementNode) =>
  element.listType === 'bulleted' &&
  [DetailsPlugin, ImagePlugin, UploadPlugin].some(
    (descriptor) =>
      hasPlugin(editor, descriptor) &&
      element.type === pluginElementType(editor, descriptor)
  );

export function createBlockListStatic(
  checkmark?: React.ReactNode
): ListWrapper {
  return (props) => {
    const { listStyle, listType } = props.element;

    if (!listType || drawsBulletOnRoot(props.editor, props.element)) {
      return undefined;
    }

    return function BlockListStaticWrapper(innerProps) {
      const marker = listMarker(innerProps.editor, innerProps.path);
      const listStart = listType === 'numbered' ? marker?.ordinal : undefined;

      return (
        <List
          {...innerProps}
          checkmark={checkmark}
          listMarkerLabel={marker?.label}
          listMarkerStyle={marker?.cssStyle}
          listStart={listStart}
          listStyle={listStyle}
          listType={listType}
        />
      );
    };
  };
}

export const BlockListStatic: ListWrapper = createBlockListStatic();

function List(
  props: Parameters<NonNullable<ReturnType<ListWrapper>>>[0] & {
    checkmark?: React.ReactNode;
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
    checkmark?: React.ReactNode;
    listStart?: number;
    listStyle?: string;
    listType: ListType;
  }
) {
  const checked = props.element.checked === true;

  return (
    <div className="absolute -start-6 top-0 flex h-[1lh] items-center select-none has-[+:is(.py-1,blockquote)]:top-1 has-[+:is([data-editor-content-host],[data-widget-content])>:is(.py-1,blockquote)]:top-1 has-[+[data-editor-content-host]>[data-widget-content]>:is(.py-1,blockquote)]:top-1">
      <span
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
        aria-disabled="true"
      >
        <span
          className="cn-checkbox-indicator grid place-content-center text-current"
          data-slot="checkbox-indicator"
        >
          {checked &&
            (props.checkmark ?? (
              <span
                aria-hidden="true"
                className="mb-0.5 h-2.5 w-1.5 rotate-45 border-r-2 border-b-2 border-current"
              />
            ))}
        </span>
      </span>
    </div>
  );
}

export function createBaseListKit(checkmark?: React.ReactNode) {
  const targetPlugins = [
    PLUGINS.paragraph,
    PLUGINS.heading,
    PLUGINS.blockquote,
    PLUGINS.codeBlock,
    PLUGINS.details,
    PLUGINS.image,
    PLUGINS.upload,
  ];

  return [
    ...BaseIndentKit,
    ListPlugin.configure({
      targetPlugins,
    }),
    provide(injectFacet, {
      inject: {
        isElement: true,
        nodeProps: {
          nodeKey: 'listType',
          query: ({
            editor,
            nodeProps,
          }: {
            editor: Editor;
            nodeProps: { readonly element?: ElementNode };
          }) =>
            !!nodeProps.element && drawsBulletOnRoot(editor, nodeProps.element),
          transformProps: ({
            editor,
            element,
            path,
            props,
          }: {
            editor: Editor;
            element?: ElementNode;
            path?: Path;
            props: Readonly<Record<string, unknown>> & {
              readonly style?: Readonly<Record<string, unknown>>;
            };
          }) => {
            const marker = element
              ? listMarker(editor, path ?? element)
              : undefined;

            return {
              ...props,
              'data-list-marker': marker?.label,
              role: 'listitem',
              style: {
                ...props.style,
                display: 'list-item',
                listStyleType: marker?.cssStyle ?? element?.listStyle,
              },
            };
          },
        },
      },
      pluginKey: ListPlugin.key,
      targetPlugins,
    }),
    provide(slotFacet, {
      component: createBlockListStatic(checkmark),
      name: 'wrapNodeChildren',
      pluginKey: ListPlugin.key,
    }),
  ];
}

export const BaseListKit = createBaseListKit();
