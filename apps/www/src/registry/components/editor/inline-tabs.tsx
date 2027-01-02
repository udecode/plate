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
  domElementSpecFacet,
  draw,
  elementOf,
  type NodeKey,
  provide,
  rangeOf,
  select,
  selectionOf,
  span,
} from 'platejs';
import {
  canAddInlineTab,
  INLINE_TAB_GROUP_TYPE,
  INLINE_TAB_ITEM_TYPE,
  INLINE_TABS_MAX_COUNT,
  resolveSurvivingTabIndex,
  sanitizeInlineTabTitle,
} from 'platejs/ai';
import { getActiveElement, mountsOf } from 'platejs/dom';
import {
  type EditorElementProps,
  EditorElement,
  nodeView,
  SlotSlice,
  useEditorSelector,
  useNodeKey,
  useScope,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';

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

export function InlineTabGroupElement(props: EditorElementProps) {
  const { element } = props;
  const scope = useScope();
  const { editor } = scope;
  const groupKey = useNodeKey();
  const readOnly = useEditorSelector((current) => current.readOnly, {
    dependsOn: 'configuration',
  });
  const storedKey = useViewStore(BaseInlineTabGroupPlugin, (state) =>
    groupKey === undefined ? undefined : state.activeTabs.get(groupKey)
  );
  const tabKeys: NodeKey[] = [];
  const groupEl = groupKey ? elementOf(editor, groupKey) : null;
  if (groupKey && groupEl) {
    for (const [key, at] of editor.doc.nodes(
      span(groupEl.at, groupEl.end, groupEl.root)
    )) {
      if (key === groupKey) continue;
      const chain = editor.doc.resolve(at);
      if (chain.at(-1)?.key === groupKey) tabKeys.push(key);
    }
  }
  const storedIndex = storedKey === undefined ? -1 : tabKeys.indexOf(storedKey);
  const activeIndex = storedIndex === -1 ? 0 : storedIndex;
  const activeTabKey = tabKeys[activeIndex];
  const baseId = React.useId();
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const panelRefs = React.useRef<Array<HTMLDivElement | null>>([]);
  const prevActiveKeyRef = React.useRef<NodeKey | undefined>(activeTabKey);
  const canAdd = canAddInlineTab(element.children.length);

  React.useLayoutEffect(() => {
    if (prevActiveKeyRef.current === activeTabKey) return;
    prevActiveKeyRef.current = activeTabKey;

    const panel = panelRefs.current[activeIndex];
    if (!panel) return;

    const mount = [...mountsOf(editor)].find(
      (each) => each.scope === scope && each.host.contains(panel)
    );
    if (!mount) return;

    mount.view.decorate();

    if (getActiveElement(mount.host.ownerDocument) !== mount.host) return;
    const selRange = rangeOf(selectionOf(editor));
    const activeEl =
      activeTabKey !== undefined ? elementOf(editor, activeTabKey) : null;
    if (
      !selRange ||
      !activeEl ||
      selRange.anchor.root !== activeEl.root ||
      ((selRange.anchor.pos < activeEl.at ||
        selRange.anchor.pos > activeEl.end) &&
        (selRange.focus.pos < activeEl.at ||
          selRange.focus.pos > activeEl.end)) ||
      panel.getClientRects().length === 0
    ) {
      return;
    }

    const anchorDom = mount.view.toDOM(selRange.anchor);
    const focusDom = mount.view.toDOM(selRange.focus);
    if (!anchorDom || !focusDom) return;

    // Re-apply native selection after removing `hidden` so engines like WebKit
    // recompute the visible caret instead of keeping one snapped while hidden.
    const rootNode = mount.host.getRootNode() as ShadowRoot & {
      getSelection?: () => Selection | null;
    };
    const nativeSel =
      rootNode.getSelection?.() ?? panel.ownerDocument.getSelection();
    if (nativeSel) {
      nativeSel.removeAllRanges();
      nativeSel.setBaseAndExtent(
        anchorDom[0],
        anchorDom[1],
        focusDom[0],
        focusDom[1]
      );
    }
    void mount.view.reveal(selRange.focus);
  }, [activeIndex, activeTabKey, editor, scope]);

  const activate = (index: number, options: { focus?: boolean } = {}) => {
    const tabKey = tabKeys[index];

    if (groupKey === undefined || tabKey === undefined) return;

    const hiddenEl =
      activeTabKey !== undefined ? elementOf(editor, activeTabKey) : null;
    const selRange = rangeOf(selectionOf(editor));
    const caretInHiddenTab =
      !!hiddenEl &&
      !!selRange &&
      index !== activeIndex &&
      selRange.anchor.root === hiddenEl.root &&
      ((selRange.anchor.pos >= hiddenEl.at &&
        selRange.anchor.pos <= hiddenEl.end) ||
        (selRange.focus.pos >= hiddenEl.at &&
          selRange.focus.pos <= hiddenEl.end));

    inlineTabGroupSetActiveTab(scope, groupKey, tabKey);

    // A caret left in a hidden tab would keep typing into content nobody sees.
    if (caretInHiddenTab) {
      const nextTab = elementOf(editor, tabKey);

      if (nextTab && !editor.readOnly) {
        const pos = Math.min(nextTab.at + 1, nextTab.end);
        editor.update((tx) => {
          select(tx, span(pos, pos, nextTab.root));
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
      inlineTabGroupSetActiveTab(scope, groupKey, added);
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
      inlineTabGroupSetActiveTab(scope, groupKey, survivorKey);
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

      {element.children.map((_tab: unknown, index: number) => {
        const isActive = index === activeIndex;
        const tabKey = tabKeys[index];

        return (
          <div
            ref={(node) => {
              panelRefs.current[index] = node;
            }}
            aria-labelledby={`${baseId}-tab-${index}`}
            className={cn('px-4 py-2', !isActive && 'hidden')}
            hidden={!isActive}
            id={`${baseId}-panel-${index}`}
            key={String(tabKey)}
            role="tabpanel"
          >
            <SlotSlice from={index} to={index + 1} />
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
      <PopoverTrigger
        aria-label={`Edit tab ${title}`}
        className="size-7 shrink-0 text-muted-foreground"
        title={`Edit tab ${title}`}
        onMouseDown={(event) => event.preventDefault()}
        render={<Button size="icon" variant="ghost" />}
      >
        <MoreHorizontalIcon />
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

export function InlineTabItemElement(props: EditorElementProps) {
  return (
    <EditorElement {...props} data-slot="inline-tab">
      {props.children}
    </EditorElement>
  );
}

export const InlineTabsKit = [
  InlineTabItemPlugin,
  provide(domElementSpecFacet, {
    renderer: () => draw({ tag: 'div', attrs: { 'data-slot': 'inline-tab' } }),
    type: INLINE_TAB_ITEM_TYPE,
  }),
  InlineTabGroupPlugin,
  nodeView({
    component: InlineTabGroupElement,
    type: INLINE_TAB_GROUP_TYPE,
  }),
] as const;
