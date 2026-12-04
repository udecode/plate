'use client';

import { cn } from 'cn';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  MoreHorizontalIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import { ElementApi, type NodeKey, type Path } from 'platejs';
import {
  type EditorElementProps,
  EditorElement,
  toReactPlugin,
  useEditor,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  canAddInlineTab,
  INLINE_TABS_MAX_COUNT,
  resolveSurvivingTabIndex,
  sanitizeInlineTabTitle,
} from '@/registry/lib/ai-block-engine';

import {
  BaseInlineTabGroupPlugin,
  BaseInlineTabItemPlugin,
} from './inline-tabs-plugin';

export const InlineTabItemPlugin = toReactPlugin(BaseInlineTabItemPlugin);
export const InlineTabGroupPlugin = toReactPlugin(BaseInlineTabGroupPlugin);

type InlineTabsEditor = ReturnType<typeof useEditor>;

const firstTextPath = (
  editor: InlineTabsEditor,
  path: Path
): Path | undefined => {
  const current = [...path];

  for (let entry = editor.read.nodes.get(current); entry;) {
    const [node] = entry;

    if (!ElementApi.isElement(node)) return current;
    if (node.children.length === 0) return undefined;
    current.push(0);
    entry = editor.read.nodes.get([...current]);
  }

  return undefined;
};

export function InlineTabGroupElement(
  props: EditorElementProps<typeof InlineTabGroupPlugin>
) {
  const { element, slots } = props;
  const editor = useEditor();
  const groupKey = editor.key(element);
  const { api } = editor.plugin(BaseInlineTabGroupPlugin);
  const readOnly = useEditorSelector(
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const storedKey = useViewStore(BaseInlineTabGroupPlugin, (state) =>
    groupKey === undefined ? undefined : state.activeTabs.get(groupKey)
  );
  const tabKeys = element.children.map((tab) => editor.key(tab));
  const storedIndex = storedKey === undefined ? -1 : tabKeys.indexOf(storedKey);
  const activeIndex = storedIndex === -1 ? 0 : storedIndex;
  const baseId = React.useId();
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const canAdd = canAddInlineTab(element.children.length);

  const activate = (index: number, options: { focus?: boolean } = {}) => {
    const tabKey = tabKeys[index];

    if (groupKey === undefined || tabKey === undefined) return;

    const groupPath = editor.read.nodes.path(groupKey);
    const selection = editor.read.selection();
    const hiddenPath = groupPath ? [...groupPath, activeIndex] : undefined;
    const caretInHiddenTab =
      !!hiddenPath &&
      !!selection &&
      index !== activeIndex &&
      [selection.anchor.path, selection.focus.path].some((path) =>
        hiddenPath.every((segment, depth) => path[depth] === segment)
      );

    api.setActiveTab(groupKey, tabKey);

    // A caret left in a hidden tab would keep typing into content nobody sees.
    if (caretInHiddenTab && groupPath) {
      const textPath = firstTextPath(editor, [...groupPath, index]);

      if (textPath) {
        editor.update((tx) => {
          tx.selection.set({ offset: 0, path: textPath });
        });
      }
    }
    if (options.focus) tabRefs.current[index]?.focus();
  };

  const addTab = () => {
    if (groupKey === undefined || !canAdd) return;

    let added: NodeKey | undefined;

    editor.update((tx) => {
      added = tx.plugin(BaseInlineTabGroupPlugin).addTab(groupKey);
    });
    if (added !== undefined) api.setActiveTab(groupKey, added);
  };

  const removeTab = (index: number) => {
    const tabKey = tabKeys[index];

    if (groupKey === undefined || tabKey === undefined) return;

    editor.update((tx) => {
      tx.plugin(BaseInlineTabGroupPlugin).removeTab(tabKey);
    });

    const survivor = resolveSurvivingTabIndex(index, tabKeys.length - 1);
    const survivorKey = tabKeys.filter((_, i) => i !== index)[survivor];

    if (survivorKey !== undefined) api.setActiveTab(groupKey, survivorKey);
  };

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const last = element.children.length - 1;
    const next =
      event.key === 'ArrowRight'
        ? activeIndex === last
          ? 0
          : activeIndex + 1
        : event.key === 'ArrowLeft'
          ? activeIndex === 0
            ? last
            : activeIndex - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : undefined;

    if (next === undefined) return;

    event.preventDefault();
    activate(next, { focus: true });
  };

  return (
    <EditorElement
      {...props}
      className="my-2 rounded-lg border border-border/80 bg-background"
      data-slot="inline-tabs"
    >
      <div
        aria-label="Tabs"
        className="flex items-center gap-0.5 overflow-x-auto border-b border-border/70 px-1.5 pt-1"
        contentEditable={false}
        data-slot="inline-tabs-list"
        role="tablist"
      >
        {element.children.map((tab, index) => {
          const isActive = index === activeIndex;
          const title = sanitizeInlineTabTitle(
            typeof tab.title === 'string' ? tab.title : '',
            index + 1
          );

          return (
            <div
              className="group/tab relative flex shrink-0 items-center"
              key={String(tabKeys[index])}
            >
              <button
                ref={(node) => {
                  tabRefs.current[index] = node;
                }}
                aria-controls={`${baseId}-panel-${index}`}
                aria-selected={isActive}
                className={cn(
                  'relative flex h-9 max-w-48 items-center gap-1.5 truncate rounded-md px-2.5 text-sm text-muted-foreground transition-colors outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50',
                  isActive &&
                    'font-medium text-foreground after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-foreground'
                )}
                data-state={isActive ? 'active' : 'inactive'}
                id={`${baseId}-tab-${index}`}
                role="tab"
                tabIndex={isActive ? 0 : -1}
                type="button"
                onClick={() => activate(index)}
                onKeyDown={onTabKeyDown}
                onMouseDown={(event) => event.preventDefault()}
              >
                {typeof tab.iconEmoji === 'string' && tab.iconEmoji ? (
                  <span aria-hidden="true">{tab.iconEmoji}</span>
                ) : null}
                <span className="truncate">{title}</span>
              </button>
              {!readOnly && isActive ? (
                <InlineTabMenu
                  count={element.children.length}
                  index={index}
                  title={title}
                  onMove={(toIndex) => {
                    const tabKey = tabKeys[index];

                    if (tabKey === undefined) return;
                    editor.update((tx) => {
                      tx.plugin(BaseInlineTabGroupPlugin).reorderTab(
                        tabKey,
                        toIndex
                      );
                    });
                  }}
                  onRemove={() => removeTab(index)}
                  onRename={(next) => {
                    const tabKey = tabKeys[index];

                    if (tabKey === undefined) return;
                    editor.update((tx) => {
                      tx.plugin(BaseInlineTabGroupPlugin).renameTab(
                        tabKey,
                        next
                      );
                    });
                  }}
                />
              ) : null}
            </div>
          );
        })}
        {readOnly ? null : (
          <Button
            aria-label={
              canAdd
                ? 'Add tab'
                : `Tabs are limited to ${INLINE_TABS_MAX_COUNT}`
            }
            className="ms-0.5 size-7 shrink-0 text-muted-foreground"
            disabled={!canAdd}
            size="icon"
            title={
              canAdd
                ? 'Add tab'
                : `Tabs are limited to ${INLINE_TABS_MAX_COUNT}`
            }
            type="button"
            variant="ghost"
            onClick={addTab}
            onMouseDown={(event) => event.preventDefault()}
          >
            <PlusIcon />
          </Button>
        )}
      </div>

      {element.children.map((_tab, index) => {
        const isActive = index === activeIndex;
        const tabKey = tabKeys[index];

        return (
          <div
            aria-labelledby={`${baseId}-tab-${index}`}
            className={cn('px-4 py-2', !isActive && 'hidden')}
            id={`${baseId}-panel-${index}`}
            key={String(tabKey)}
            role="tabpanel"
          >
            {slots.contentBoundary({
              boundaryId: tabKey === undefined ? undefined : String(tabKey),
              copyPolicy: 'model',
              mounted: isActive,
              onMaterialize: () => {
                if (groupKey !== undefined && tabKey !== undefined) {
                  api.setActiveTab(groupKey, tabKey);
                }
              },
              reason: 'app-collapse',
              renderPlaceholder: () => null,
              scope: { from: index, to: index, type: 'children' },
              selectionPolicy: 'materialize',
            })}
          </div>
        );
      })}
    </EditorElement>
  );
}

function InlineTabMenu({
  count,
  index,
  onMove,
  onRemove,
  onRename,
  title,
}: {
  count: number;
  index: number;
  title: string;
  onMove: (toIndex: number) => void;
  onRemove: () => void;
  onRename: (title: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState(title);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(title);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          aria-label={`Edit tab ${title}`}
          className="size-6 text-muted-foreground opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          size="icon"
          type="button"
          variant="ghost"
          onMouseDown={(event) => event.preventDefault()}
        >
          <MoreHorizontalIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-2">
        <form
          className="flex flex-col gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            onRename(draft);
            setOpen(false);
          }}
        >
          <Input
            aria-label="Tab name"
            className="h-8"
            maxLength={80}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="mt-1 flex gap-1">
            <Button
              className="flex-1"
              disabled={index === 0}
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => onMove(index - 1)}
            >
              <ArrowLeftIcon className="[&:dir(rtl)]:rotate-180" />
              Move left
            </Button>
            <Button
              className="flex-1"
              disabled={index === count - 1}
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => onMove(index + 1)}
            >
              Move right
              <ArrowRightIcon className="[&:dir(rtl)]:rotate-180" />
            </Button>
          </div>
          <Button
            className="justify-start text-destructive hover:text-destructive"
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => {
              setOpen(false);
              onRemove();
            }}
          >
            <Trash2Icon />
            {count === 1 ? 'Remove tabs, keep content' : 'Delete tab'}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function InlineTabItemElement(
  props: EditorElementProps<typeof InlineTabItemPlugin>
) {
  return (
    <EditorElement {...props} data-slot="inline-tab">
      {props.children}
    </EditorElement>
  );
}

export const InlineTabsKit = [
  InlineTabItemPlugin.configure({ component: InlineTabItemElement }),
  InlineTabGroupPlugin.configure({ component: InlineTabGroupElement }),
] as const;
