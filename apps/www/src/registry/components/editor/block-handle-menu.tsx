'use client';

import { cn } from 'cn';
import {
  Columns2Icon,
  CopyIcon,
  Link2Icon,
  LockOpenIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  allowsTransfer,
  chainAt,
  type Editor,
  elementOf,
  type ElementNode,
  insertBlocks,
  move,
  point,
  setProps,
  span,
  type Transaction,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  replace,
} from 'platejs';
import {
  BLOCK_LINK_KEYS,
  dndBlockActions,
  dndIsDraggable,
  DUPLICATE_BLOCK_KEYS,
} from 'platejs/dnd';
import { readDndGutterTop, type SpatialDropTarget } from 'platejs/dnd/react';
import { focusEditor, isComposingKeyEvent } from 'platejs/dom';
import {
  containsLocked,
  isLocked,
  isOwnLocked,
  unlockNodes,
} from 'platejs/lock';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import {
  CommandItems,
  useBlockCommands,
} from '@/registry/components/editor/block-commands';
import {
  BlockMenuFooter as BlockMenuFooterBase,
  copyBlockLink,
  formatBlockTypeLabel,
  readMenuBlocks,
} from '@/registry/components/editor/block-meta';
import * as Menu from '@/registry/components/editor/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import {
  type ShortcutKeys,
  useFormatShortcut,
} from '@/registry/hooks/use-shortcut-props';

type HandleAction = {
  disabled?: boolean;
  icon: React.ReactNode;
  keys?: ShortcutKeys;
  label: string;
  run: () => void;
  shortcut?: string;
};

function leadingOverhang(
  el: HTMLElement,
  rect: DOMRect,
  rtl: boolean,
  scaleX: number
) {
  const style = getComputedStyle(el);
  const px = (value: string) => Number.parseFloat(value) || 0;
  const start = (box: DOMRect) =>
    (rtl ? box.right - rect.right : rect.left - box.left) / scaleX;
  const inset = px(style.borderInlineStartWidth) + px(style.paddingInlineStart);
  let gap = Math.max(0, -px(style.textIndent) - inset);
  const ignore = '[data-editor-root-chrome-ignore], [data-table-overlay]';
  for (const chrome of el.querySelectorAll('[contenteditable="false"]')) {
    if (chrome.closest(ignore)) continue;
    if (chrome.closest('[data-editor-node="element"]') !== el) continue;
    const box = chrome.getBoundingClientRect();
    if (box.width && box.height && start(box) > 0) {
      gap = Math.max(gap, start(box) + 4);
    }
  }
  const item =
    style.display === 'list-item'
      ? el
      : el.querySelector<HTMLElement>(':scope > :is(ol, ul) > li');
  if (!item) return gap;
  const marker = getComputedStyle(item);
  const { listStylePosition, listStyleType } = marker;
  if (listStylePosition === 'inside' || listStyleType === 'none') return gap;
  const list = item === el ? el : item.parentElement;
  const label = list?.dataset.listMarker ?? list?.getAttribute('start');
  const em = px(marker.fontSize) || 16;
  let width = 1.5 * em;
  if (label) {
    const ctx = el.ownerDocument.createElement('canvas').getContext('2d');
    if (ctx) {
      ctx.font = marker.font;
      width = Math.max(width, ctx.measureText(label).width + em * 0.75);
    }
  }
  return Math.max(gap, width + start(item.getBoundingClientRect()));
}

export function placeBlockHandle(
  box: HTMLElement,
  el: HTMLElement,
  mobile: boolean,
  rtl: boolean
) {
  const parent = box.offsetParent as HTMLElement | null;
  const origin = parent?.getBoundingClientRect() ?? new DOMRect();
  const scaleX = origin.width / (parent?.offsetWidth || origin.width) || 1;
  const scaleY = origin.height / (parent?.offsetHeight || origin.height) || 1;
  const rect = el.getBoundingClientRect();
  const x = mobile !== rtl ? rect.right : rect.left;
  const gap = mobile ? 0 : leadingOverhang(el, rect, rtl, scaleX);
  box.style.left = `${(x - origin.left) / scaleX + (parent?.scrollLeft ?? 0) + (rtl ? gap : -gap)}px`;
  box.style.top = `${(rect.top - origin.top) / scaleY + (parent?.scrollTop ?? 0) + readDndGutterTop(el)}px`;
}

export function BlockMenuHeader() {
  const query = useBlockMenuQuery();
  const label = useEditorSelector((editor) => {
    const blocks = readMenuBlocks(editor);
    const node = blocks[0]?.[0];

    if (blocks.length > 1) return `${blocks.length} blocks`;

    return isElementNode(node) ? formatBlockTypeLabel(node) : null;
  });
  if (query || !label) return null;
  return (
    <div
      className="truncate px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground select-none"
      data-slot="block-menu-header"
    >
      {label}
    </div>
  );
}

export function BlockMenuFooter() {
  return <BlockMenuFooterBase hidden={!!useBlockMenuQuery()} />;
}

export type BlockHandleMenuExtension = {
  end?: React.ReactNode;
  layout?: React.ReactNode;
  quickActions?: React.ReactNode;
  start?: React.ReactNode;
};

export const BlockHandleMenuContext =
  React.createContext<BlockHandleMenuExtension | null>(null);

const BlockMenuQueryContext = React.createContext('');

export function useBlockMenuQuery() {
  return React.useContext(BlockMenuQueryContext);
}

export function useBlockMenuMatch(...terms: readonly string[]) {
  const query = useBlockMenuQuery();
  return !query || terms.some((term) => term.toLowerCase().includes(query));
}

const enabled =
  '[role^=menuitem]:not([data-disabled]):not([aria-disabled=true])';
const isMenuKey = (e: React.KeyboardEvent) =>
  e.key === '/' && !e.altKey && (e.metaKey || e.ctrlKey);

export function BlockMenuSearch({
  children,
  footer,
}: {
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const [query, setQuery] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;

      const menu = input?.closest('[role=menu]');
      const active =
        '[role^=menuitem]:is(:focus,[data-highlighted],[aria-expanded=true])';
      if (!menu?.querySelector(active)) input?.focus({ preventScroll: true });
    });

    return () => cancelAnimationFrame(frame);
  }, []);
  const search = query.trim().toLowerCase();
  return (
    <BlockMenuQueryContext value={search}>
      <div className="shrink-0 px-1 pt-0.5 pb-1" data-slot="block-menu-search">
        <input
          ref={inputRef}
          aria-label="Search actions"
          className="h-7 w-full rounded-md border border-border/80 bg-muted/40 px-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:text-base"
          placeholder="Search actions..."
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (isComposingKeyEvent(event) || isMenuKey(event)) return;
            if (event.key === 'ArrowDown' || event.key === 'Enter') {
              event.preventDefault();
              const first = event.currentTarget
                .closest('[role=menu]')
                ?.querySelector<HTMLElement>(enabled);
              if (event.key === 'Enter') first?.click();
              else first?.focus({ preventScroll: true });
            } else if (event.key !== 'Escape' && event.key !== 'Tab') {
              event.stopPropagation();
            }
          }}
        />
      </div>
      <div
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
        data-slot="block-menu-list"
      >
        {children}
        <p className="hidden px-2 py-1.5 text-sm text-muted-foreground [[data-slot=block-menu-list]:not(:has([role^=menuitem]))>&]:block">
          No actions
        </p>
      </div>
      {footer}
    </BlockMenuQueryContext>
  );
}

export function BlockMenuSeparator() {
  return useBlockMenuQuery() ? null : (
    <Menu.DropdownMenuSeparator className="mx-0" />
  );
}

type Part<P = unknown> = React.ComponentType<P & { children: React.ReactNode }>;
export type BlockMenuParts = {
  Item: Part<{
    'aria-keyshortcuts'?: string;
    className?: string;
    disabled?: boolean;
    finalFocus?: () => void;
    onSelect?: () => void;
    variant?: 'default' | 'destructive';
  }>;
  Shortcut: Part;
  Sub: Part;
  SubContent: Part<{
    className?: string;
    onKeyDownCapture?: React.KeyboardEventHandler<HTMLDivElement>;
  }>;
  SubTrigger: Part<{ disabled?: boolean }>;
};

const dropdownParts: BlockMenuParts = {
  Item: Menu.DropdownMenuItem,
  Shortcut: Menu.DropdownMenuShortcut,
  Sub: Menu.DropdownMenuSub,
  SubContent: Menu.DropdownMenuSubContent,
  SubTrigger: Menu.DropdownMenuSubTrigger,
};

export function BlockMenuQuickActions({
  children,
}: {
  children: React.ReactNode;
}) {
  if (useBlockMenuQuery()) return children;
  return (
    <TooltipProvider>
      <div
        aria-label="Quick actions"
        className="flex gap-0.5 px-1 pb-1"
        data-slot="block-menu-quick-actions"
        role="group"
      >
        {children}
      </div>
    </TooltipProvider>
  );
}

export function BlockMenuQuickAction({
  icon,
  keys,
  label,
  parts = dropdownParts,
  searchLabel = label,
  shortcut,
  ...item
}: Omit<HandleAction, 'run'> & {
  finalFocus?: () => void;
  onSelect?: () => void;
  parts?: BlockMenuParts;
  searchLabel?: string;
  variant?: 'default' | 'destructive';
}) {
  const { Item, Shortcut } = parts;
  const query = useBlockMenuQuery();
  const hotkey = useFormatShortcut()(keys);
  const visible = useBlockMenuMatch(label, searchLabel);
  if (!visible) return null;
  const hint = hotkey?.label ?? shortcut;
  if (query) {
    return (
      <Item aria-keyshortcuts={hotkey?.ariaKeyShortcuts} {...item}>
        {icon}
        {searchLabel}
        {hint && <Shortcut aria-hidden="true">{hint}</Shortcut>}
      </Item>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex flex-1" />}>
        <Item
          aria-keyshortcuts={hotkey?.ariaKeyShortcuts}
          aria-label={label}
          className={cn(
            'flex h-8! w-full flex-1 items-center justify-center rounded-md px-0! py-0! text-muted-foreground hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground [@media(pointer:coarse)]:h-9!',
            item.variant === 'destructive' &&
              'hover:bg-destructive/10 hover:text-destructive focus:bg-destructive/10 focus:text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive'
          )}
          data-quick-action=""
          {...item}
        >
          {icon}
        </Item>
      </TooltipTrigger>
      <TooltipContent className="animate-none! transition-none!">
        {label}
        {hint && <span className="ms-2 opacity-80">{hint}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

export function BlockMenuLayout({
  children,
  parts: { Sub, SubContent, SubTrigger } = dropdownParts,
}: {
  children: React.ReactNode;
  parts?: BlockMenuParts;
}) {
  if (useBlockMenuQuery()) return children;
  return (
    <Sub>
      <SubTrigger>
        <SlidersHorizontalIcon />
        Layout
      </SubTrigger>
      <SubContent className="w-52 animate-none! rounded-xl border border-border/80 p-1 shadow-md transition-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:gap-2 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4">
        {children}
      </SubContent>
    </Sub>
  );
}

export function HandleActionsMenu(props: {
  actions?: readonly HandleAction[];
  nodeKey?: NodeKey;
  children?: React.ReactNode;
  className?: string;
  footer?: React.ReactNode;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  rtl: boolean;
  style?: React.CSSProperties;
  triggerRef?: React.RefObject<HTMLElement | null>;
}) {
  const { open, onOpenChange, triggerRef, actions, nodeKey } = props;
  const editor = useEditor();
  return (
    <Menu.DropdownMenu
      modal={false}
      open={open}
      triggerRef={triggerRef}
      onOpenChange={onOpenChange}
    >
      <Menu.DropdownMenuTrigger tabIndex={-1}>
        <span
          aria-hidden
          className={cn('pointer-events-none absolute', props.className)}
          style={props.style}
        />
      </Menu.DropdownMenuTrigger>
      <Menu.DropdownMenuContent
        align="start"
        className="flex max-h-[min(78dvh,640px)] w-[256px] max-w-[calc(100vw-16px)] animate-none! flex-col overflow-hidden rounded-xl border border-border/80 p-1 shadow-md transition-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4"
        data-editor-keep-selection-visible=""
        side={props.rtl ? 'right' : 'left'}
        onKeyDown={(event) => {
          if (isMenuKey(event) && !isComposingKeyEvent(event)) {
            event.preventDefault();
            onOpenChange(false);
            focusEditor(editor);
          }
        }}
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        <BlockMenuSearch footer={props.footer}>
          {actions && <HandleActionItems actions={actions} />}
          {nodeKey && <BlockHandleItems nodeKey={nodeKey} />}
          {props.children}
        </BlockMenuSearch>
      </Menu.DropdownMenuContent>
    </Menu.DropdownMenu>
  );
}

export function HandleActionItems({
  actions,
}: {
  actions: readonly HandleAction[];
}) {
  const query = useBlockMenuQuery();
  const format = useFormatShortcut();
  const editor = useEditor();
  return actions.map(({ disabled, icon, keys, label, run, shortcut }) => {
    if (!label.toLowerCase().includes(query)) return null;
    const hint = format(keys);
    return (
      <Menu.DropdownMenuItem
        key={label}
        disabled={disabled}
        aria-keyshortcuts={hint?.ariaKeyShortcuts}
        finalFocus={() => focusEditor(editor)}
        onSelect={run}
      >
        {icon}
        {label}
        {(hint || shortcut) && (
          <Menu.DropdownMenuShortcut aria-hidden="true">
            {hint?.label ?? shortcut}
          </Menu.DropdownMenuShortcut>
        )}
      </Menu.DropdownMenuItem>
    );
  });
}

function copyNode(node: NodeJSON, fresh = false): NodeJSON {
  if (!isElementNode(node)) return { ...node };
  const { id: _id, ...rest } = node;
  const children = node.children.map((child) => copyNode(child, fresh));
  return fresh
    ? { ...rest, id: crypto.randomUUID(), children }
    : { ...rest, children };
}

export const listDepth = (node?: ElementNode) =>
  node && (node.listType || node.listStyleType || node.type === 'list')
    ? Number(node.indent) || 1
    : 0;

export function dropBlocks(
  source: Editor,
  keys: readonly NodeKey[],
  editor: Editor,
  { key, position }: SpatialDropTarget,
  rtl: boolean,
  delta = 0
) {
  const to = elementOf(editor, key);
  if (!to || editor.readOnly || isLocked(editor, key)) return;
  if (containsLocked(source, keys)) return;
  const { root } = to;
  const copy = source !== editor;
  const selected = keys.flatMap((k) => elementOf(source, k) ?? []);
  if (selected.length !== keys.length) return;
  selected.sort((a, b) => a.at - b.at);
  const blocks = selected.filter((b, i) => !i || selected[i - 1].end < b.at);
  for (const b of blocks) {
    if (!dndIsDraggable(source, b.key)) return;
    if (copy) {
      if (!allowsTransfer(source, 'copy', span(b.at, b.end + 1, b.root))) {
        return;
      }
    } else if (root !== b.root || (b.at <= to.at && b.end >= to.end)) return;
  }
  const side = position === 'left' || position === 'right';
  const before = side ? (position === 'left') !== rtl : position === 'before';
  const parent = side && chainAt(editor, point(to.at, root)).at(-1);
  const anchor = parent && parent.node.type === 'column' ? parent : to;
  const at = before ? anchor.at : anchor.end + 1;
  if (!allowsTransfer(editor, 'drop', span(at, at, root))) return;
  if (side && containsLocked(editor, [key])) return;
  const drop = (tx: Transaction) => {
    const target = () =>
      elementOf(tx, anchor.key) ?? tx.refuse('missing-target');
    if (copy) {
      const nodes = blocks.map((b) => copyNode(b.node, true));
      insertBlocks(tx, nodes, point(at, root));
    } else {
      for (const b of before ? blocks : blocks.reverse()) {
        const level = listDepth(b.node);
        if (delta && level) {
          setProps(tx, b.key, { indent: Math.max(1, level + delta) });
        }
        const dest = target();
        move(tx, b.key, point(before ? dest.at : dest.end + 1, root));
      }
    }
    if (!side) return;
    const wrap = (type: string, start: number, end: number) => {
      const range = span(start, end, root);
      tx.step({ kind: 'wrap', shell: { type, children: [] }, range });
    };
    const size = blocks.reduce((sum, b) => sum + b.end + 1 - b.at, 0);
    const start = before ? target().at - size : target().end + 1;
    wrap('column', start, start + size);
    if (anchor !== to) return;
    wrap('column', target().at, target().end + 1);
    const left = before ? start : target().at - 1;
    // Each column wrapper adds one position at either end.
    const right = before ? target().end + 2 : start + size + 4;
    wrap('columnGroup', left, right);
  };
  editor.update(drop, { merge: false });
}

function BlockHandleItems({ nodeKey }: { nodeKey: NodeKey }) {
  const editor = useEditor();
  const extra = React.useContext(BlockHandleMenuContext);
  const query = useBlockMenuQuery();
  const commands = useBlockCommands('context', { query });
  const layout = useBlockCommands('context', { menu: 'layout', query });
  const { keys, canRemove, beside } = dndBlockActions(editor, nodeKey);
  const blocks = keys.flatMap((key) => elementOf(editor, key) ?? []);
  const last = blocks.at(-1);
  const clones = blocks.map((b) => copyNode(b.node));
  const duplicate = (tx: Transaction) => {
    if (!last) return;
    const at = last.end + 1;
    replace(tx, at, at, last.root, clones, 'precise');
  };
  const mixed =
    keys.some((key) => isOwnLocked(editor, key)) &&
    !keys.every((key) => isOwnLocked(editor, key));
  const actions = mixed
    ? commands.rows.filter((row) => row.def.id === 'Cut')
    : commands.rows;
  const canUnlock = useBlockMenuMatch('Unlock block');
  return (
    <>
      <BlockMenuHeader />
      <BlockMenuQuickActions>
        <BlockMenuQuickAction
          icon={<CopyIcon />}
          keys={DUPLICATE_BLOCK_KEYS}
          label="Duplicate"
          disabled={!last || !editor.can(duplicate)}
          onSelect={() => editor.update(duplicate)}
        />
        <BlockMenuQuickAction
          icon={<Link2Icon />}
          keys={BLOCK_LINK_KEYS}
          label="Copy link"
          searchLabel="Copy link to block"
          onSelect={() => {
            const block = elementOf(editor, nodeKey);
            if (block) void copyBlockLink(editor, block.node);
          }}
        />
        {extra?.quickActions}
        <BlockMenuQuickAction
          icon={<Trash2Icon />}
          disabled={!canRemove}
          label="Delete"
          shortcut="Del"
          variant="destructive"
          onSelect={() => commands.run('Delete')}
        />
      </BlockMenuQuickActions>
      <BlockMenuSeparator />
      {extra?.start}
      <BlockMenuLayout>
        <CommandItems commands={layout} group="move" parts={dropdownParts} />
        {editor.state.schema.nodes.columnGroup && (
          <HandleActionItems
            actions={beside.map(({ direction }) => ({
              icon: <Columns2Icon />,
              label: `Move beside ${direction}`,
              run: () =>
                layout.run(direction === 'previous' ? 'Move up' : 'Move down'),
            }))}
          />
        )}
        {extra?.layout}
      </BlockMenuLayout>
      <BlockMenuSeparator />
      {extra?.end}
      <CommandItems
        commands={{ ...commands, rows: actions }}
        group="block"
        parts={dropdownParts}
      />
      {mixed && canUnlock && (
        <Menu.DropdownMenuItem
          onSelect={() =>
            editor.update((tx) => {
              for (const key of keys) {
                if (isOwnLocked(editor, key)) unlockNodes(tx, { at: key });
              }
            })
          }
        >
          <LockOpenIcon />
          Unlock block
        </Menu.DropdownMenuItem>
      )}
    </>
  );
}
