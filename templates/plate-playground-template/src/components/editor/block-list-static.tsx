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

type ListWrapper = RenderStaticNodeWrapper<typeof BaseListPlugin>;

// Toggles and images draw no wrapped children, so their bullets keep the
// marker on the block itself.
export const drawsBulletOnRoot = (editor: Editor, element: Element) =>
  element.listType === 'bulleted' &&
  [BaseDetailsPlugin, BaseImagePlugin].some((descriptor) => {
    const plugin = editor.plugin(descriptor);

    return plugin.installed && element.type === plugin.schema.type;
  });

export const BlockListStatic: ListWrapper = (props) => {
  const { listStyle, listType } = props.element;

  if (!listType || drawsBulletOnRoot(props.editor, props.element)) {
    return;
  }

  return function BlockListStaticWrapper(innerProps) {
    const list = innerProps.editor.plugin(BaseListPlugin);
    const marker = list.read.marker?.(innerProps.path);
    const listStart =
      listType === 'numbered'
        ? marker
          ? marker.ordinal
          : list.read.ordinal(innerProps.path)
        : undefined;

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
        data-editor-html-list-style={
          isBullet || isNumbered ? listStyle : undefined
        }
        data-editor-html-list-type={listType}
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
    <div className="absolute -start-6 top-1 flex h-[1lh] select-none items-center">
      <button
        aria-checked={checked}
        aria-label={checked ? 'Completed task' : 'Incomplete task'}
        className={cn(
          'peer pointer-events-none relative flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 group-has-[:focus-visible]/field-label:not-data-checked:border-input group-has-disabled/field:opacity-50 group-has-[:focus-visible]/field-label:ring-0 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:bg-input/30 dark:data-checked:bg-primary dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40',
          props.className
        )}
        data-checked={checked || undefined}
        data-state={checked ? 'checked' : 'unchecked'}
        role="checkbox"
        type="button"
      >
        <div className="grid place-content-center text-current [&>svg]:size-3.5">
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
