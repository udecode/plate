'use client';

import { cn } from 'cn';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  MoreHorizontalIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  type NodeKey,
  type Path,
  isElementNode,
  nodesGet,
  nodesPath,
  selectionGet,
  selectionSet,
} from 'platejs';
import {
  canAddInlineTab,
  INLINE_TABS_MAX_COUNT,
  resolveSurvivingTabIndex,
  sanitizeInlineTabTitle,
} from 'platejs/ai/blocks';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorSelector,
  useViewStore,
  nodeView,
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
  BaseInlineTabGroupPlugin,
  BaseInlineTabItemPlugin,
  inlineTabGroupAddTab,
  inlineTabGroupRemoveTab,
  inlineTabGroupRenameTab,
  inlineTabGroupReorderTab,
  inlineTabGroupSetActiveTab,
} from './inline-tabs-plugin';

export const InlineTabItemPlugin = BaseInlineTabItemPlugin;
export const InlineTabGroupPlugin = BaseInlineTabGroupPlugin;

type InlineTabsEditor = ReturnType<typeof useEditor>;

const firstTextPath = (
  editor: InlineTabsEditor,
  path: Path
): Path | undefined => {
  const current = [...path];

  for (let entry = nodesGet(editor, current); entry;) {
    const [node] = entry;

    if (!isElementNode(node)) return current;
    if (node.children.length === 0) return undefined;
    current.push(0);
    entry = nodesGet(editor, [...current]);
  }

  return undefined;
};

export function InlineTabGroupElement(
  props: EditorElementProps<typeof InlineTabGroupPlugin>
) {
  const { element, slots } = props;
  const editor = useEditor();
  const groupKey = editor.key(element);
  const readOnly = useEditorSelector((current) => current.state.readOnly, {
    dependsOn: 'readOnly',
  });
  const storedKey = useViewStore(BaseInlineTabGroupPlugin, (state) =>
    groupKey === undefined ? undefined : state.activeTabs.get(groupKey)
  );
  const tabKeys = element.children.map((tab: any) => editor.key(tab));
  const storedIndex = storedKey === undefined ? -1 : tabKeys.indexOf(storedKey);
  const activeIndex = storedIndex === -1 ? 0 : storedIndex;
  const baseId = React.useId();
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const canAdd = canAddInlineTab(element.children.length);

  const activate = (index: number, options: { focus?: boolean } = {}) => {
    const tabKey = tabKeys[index];

    if (groupKey === undefined || tabKey === undefined) return;

    const groupPath = nodesPath(editor, groupKey);
    const selection = selectionGet(editor);
    const hiddenPath = groupPath ? [...groupPath, activeIndex] : undefined;
    const caretInHiddenTab =
      !!hiddenPath &&
      !!selection &&
      index !== activeIndex &&
      [selection.anchor.path, selection.focus.path].some((path) =>
        hiddenPath.every((segment, depth) => path[depth] === segment)
      );

    inlineTabGroupSetActiveTab(editor, groupKey, tabKey);

    // A caret left in a hidden tab would keep typing into content nobody sees.
    if (caretInHiddenTab && groupPath) {
      const textPath = firstTextPath(editor, [...groupPath, index]);

      if (textPath && !editor.state.readOnly) {
        editor.update((tx) => {
          selectionSet(tx, { offset: 0, path: textPath });
        });
      }
    }
    if (options.focus) tabRefs.current[index]?.focus();
  };

  const addTab = () => {
    if (groupKey === undefined || !canAdd) return;

    let added: NodeKey | undefined;

    editor.update((tx) => {
      added = inlineTabGroupAddTab(tx, groupKey);
    });
    if (added !== undefined) {
      inlineTabGroupSetActiveTab(editor, groupKey, added);
    }
  };

  const removeTab = (index: number) => {
    const tabKey = tabKeys[index];

    if (groupKey === undefined || tabKey === undefined) return;

    editor.update((tx) => {
      inlineTabGroupRemoveTab(tx, tabKey);
    });

    const survivor = resolveSurvivingTabIndex(index, tabKeys.length - 1);
    const survivorKey = tabKeys.filter((_: any, i: number) => i !== index)[
      survivor
    ];

    if (survivorKey !== undefined) {
      inlineTabGroupSetActiveTab(editor, groupKey, survivorKey);
    }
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

  const activeTab = element.children[activeIndex];
  const activeTitle = sanitizeInlineTabTitle(
    typeof activeTab?.title === 'string' ? activeTab.title : '',
    activeIndex + 1
  );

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
        {element.children.map((tab: any, index: number) => {
          const isActive = index === activeIndex;
          const title = sanitizeInlineTabTitle(
            typeof tab.title === 'string' ? tab.title : '',
            index + 1
          );

          return (
            <button
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              aria-controls={`${baseId}-panel-${index}`}
              aria-selected={isActive}
              className={cn(
                'relative flex h-9 max-w-48 shrink-0 items-center gap-1.5 truncate rounded-md px-2.5 text-sm text-muted-foreground transition-colors outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50',
                isActive &&
                  'font-medium text-foreground after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-foreground'
              )}
              data-state={isActive ? 'active' : 'inactive'}
              id={`${baseId}-tab-${index}`}
              key={String(tabKeys[index])}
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
          );
        })}
        {readOnly ? null : (
          <div className="ms-0.5 flex shrink-0 items-center gap-0.5">
            <Button
              aria-label={
                canAdd
                  ? 'Add tab'
                  : `Tabs are limited to ${INLINE_TABS_MAX_COUNT}`
              }
              className="size-7 shrink-0 text-muted-foreground"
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
            <InlineTabMenu
              count={element.children.length}
              index={activeIndex}
              title={activeTitle}
              onMove={(toIndex) => {
                const tabKey = tabKeys[activeIndex];

                if (tabKey === undefined) return;
                editor.update((tx) => {
                  inlineTabGroupReorderTab(tx, tabKey, toIndex);
                });
              }}
              onRemove={() => removeTab(activeIndex)}
              onRename={(next) => {
                const tabKey = tabKeys[activeIndex];

                if (tabKey === undefined) return;
                editor.update((tx) => {
                  inlineTabGroupRenameTab(tx, tabKey, next);
                });
              }}
            />
          </div>
        )}
      </div>

      {element.children.map((_tab: any, index: number) => {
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
              boundaryId: `${baseId}-panel-${index}`,
              copyPolicy: 'model',
              mounted: isActive,
              onMaterialize: () => {
                if (groupKey !== undefined && tabKey !== undefined) {
                  inlineTabGroupSetActiveTab(editor, groupKey, tabKey);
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
          className="size-7 shrink-0 text-muted-foreground"
          size="icon"
          title={`Edit tab ${title}`}
          type="button"
          variant="ghost"
          onMouseDown={(event) => event.preventDefault()}
        >
          <MoreHorizontalIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-2">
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
  InlineTabItemPlugin,
  nodeView({
    component: InlineTabItemElement,
    hydrate: 'eager',
    type: InlineTabItemPlugin.key,
  }),
  InlineTabGroupPlugin,
  nodeView({
    component: InlineTabGroupElement,
    hydrate: 'eager',
    type: InlineTabGroupPlugin.key,
  }),
] as const;
