'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Columns2Icon,
  CopyIcon,
  GripVertical,
  LockIcon,
  LockOpenIcon,
  PlusIcon,
  ScissorsIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  type Element,
  ElementApi,
  type NodeKey,
  PathApi,
  SelectionApi,
} from 'platejs';
import { BaseLockPlugin } from 'platejs/lock';
import {
  definePlugin,
  type Editor,
  type RenderNodeWrapperProps,
  type WrapRootProps,
  useDropIndicator,
  useEditor,
  useEditorSelector,
  useElementSelected,
} from 'platejs/react';
import { BaseTablePlugin } from 'platejs/table';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';

const MAX_DRAG_PREVIEWS = 3;

/**
 * Start a native block drag from a handle and use the dragged blocks as the
 * drag image, held at the pointer's offset from the first block.
 */
export const startBlockDrag = (
  editor: Editor,
  event: React.DragEvent,
  element: Element
) => {
  const drag = editor.api.dom.drag.start(event.nativeEvent, { node: element });

  if (!drag) {
    event.preventDefault();

    return;
  }

  const document = event.currentTarget.ownerDocument;
  const rect = editor.api.dom.resolveDOMNode(element)?.getBoundingClientRect();
  const image = document.createElement('div');

  image.style.cssText = `position:fixed;pointer-events:none;left:${rect?.left ?? 0}px;top:${rect?.top ?? 0}px;width:${rect?.width ?? 0}px;`;
  image.className = 'flow-root opacity-50';
  image.append(...drag.previews.slice(0, MAX_DRAG_PREVIEWS));

  if (drag.previews.length > MAX_DRAG_PREVIEWS) {
    const more = document.createElement('div');

    more.className =
      'mt-1 inline-flex rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground text-xs';
    more.textContent = `+${drag.previews.length - MAX_DRAG_PREVIEWS} more`;
    image.append(more);
  }

  document.body.append(image);
  event.dataTransfer.setDragImage(image, drag.origin.x, drag.origin.y);
  // The browser snapshots the image during dragstart.
  requestAnimationFrame(() => image.remove());
};

type HandleAction = {
  disabled?: boolean;
  icon: React.ReactNode;
  label: string;
  run: () => void;
  shortcut?: string;
};

/**
 * Extra items for the block handle menu, placed among its core actions.
 * `BlockMenuKit` provides them when installed, so `DndKit` alone still opens a
 * complete menu.
 */
export type BlockHandleMenuExtension = {
  /** After Delete, such as Comment and Ask AI. */
  actions?: React.ReactNode;
  /** After the moves, such as Align and Indent. */
  end?: React.ReactNode;
  /** Before Duplicate, such as Turn into and Color. */
  start?: React.ReactNode;
};

export const BlockHandleMenuContext =
  React.createContext<BlockHandleMenuExtension | null>(null);

const BlockMenuQueryContext = React.createContext('');

/** The block menu's search query, trimmed and lowercased. */
export function useBlockMenuQuery() {
  return React.useContext(BlockMenuQueryContext);
}

/** Whether any of `terms` matches the block menu's search query. */
export function useBlockMenuMatch(...terms: readonly string[]) {
  const query = useBlockMenuQuery();

  return !query || terms.some((term) => term.toLowerCase().includes(query));
}

const firstMenuItem = (from: HTMLElement) =>
  from
    .closest('[role=menu]')
    ?.querySelector<HTMLElement>(
      '[role^=menuitem]:not([data-disabled]):not([aria-disabled=true])'
    );

/**
 * A search field over a block menu's items. Items call `useBlockMenuMatch` to
 * hide themselves; Enter runs the first match.
 */
export function BlockMenuSearch({ children }: { children: React.ReactNode }) {
  const [query, setQuery] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement>(null);
  const normalizedQuery = query.trim().toLowerCase();

  React.useEffect(() => {
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });

    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <BlockMenuQueryContext value={normalizedQuery}>
      <div className="px-1 pt-0.5 pb-1" data-slot="block-menu-search">
        <input
          ref={inputRef}
          aria-label="Search actions"
          className="h-7 w-full rounded-md border border-border/80 bg-muted/40 px-2 text-sm outline-none placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          placeholder="Search actions..."
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              firstMenuItem(event.currentTarget)?.focus();
            } else if (event.key === 'Enter') {
              event.preventDefault();
              firstMenuItem(event.currentTarget)?.click();
            } else if (event.key !== 'Escape' && event.key !== 'Tab') {
              event.stopPropagation();
            }
          }}
        />
      </div>
      <div data-slot="block-menu-list">
        {children}
        <p className="hidden px-2 py-1.5 text-sm text-muted-foreground [[data-slot=block-menu-list]:not(:has([role^=menuitem]))>&]:block">
          No actions
        </p>
      </div>
    </BlockMenuQueryContext>
  );
}

function HandleActionItem({
  action: { disabled, icon, label, run, shortcut },
}: {
  action: HandleAction;
}) {
  const editor = useEditor();

  const visible = useBlockMenuMatch(label);

  if (!visible) return null;

  return (
    <DropdownMenuItem
      disabled={disabled}
      finalFocus={() => editor.api.dom.focus()}
      onSelect={run}
    >
      {icon}
      {label}
      {shortcut && (
        <DropdownMenuShortcut aria-hidden="true">
          {shortcut}
        </DropdownMenuShortcut>
      )}
    </DropdownMenuItem>
  );
}

/** Separates block menu sections while no search filters them. */
export function BlockMenuSeparator() {
  return useBlockMenuQuery() ? null : <DropdownMenuSeparator />;
}

/**
 * A drag handle's actions. The handle opens it on click, which a drag never
 * fires, so the anchor stays out of pointer events.
 */
const NO_ACTIONS: readonly HandleAction[] = [];

export function HandleActionsMenu({
  actions = NO_ACTIONS,
  children,
  className,
  onOpenChange,
  open,
  rtl,
  style,
  triggerRef,
}: {
  actions?: readonly HandleAction[];
  children?: React.ReactNode;
  className?: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  rtl: boolean;
  style?: React.CSSProperties;
  triggerRef?: React.RefObject<HTMLElement | null>;
}) {
  const editor = useEditor();

  return (
    <DropdownMenu
      modal={false}
      open={open}
      triggerRef={triggerRef}
      onOpenChange={onOpenChange}
    >
      <DropdownMenuTrigger tabIndex={-1}>
        <span
          aria-hidden
          className={cn('pointer-events-none absolute', className)}
          style={style}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-[248px] rounded-xl border border-border/80 p-1 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)] [&_[role^=menuitem]]:h-[30px] [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4"
        data-editor-keep-selection-visible=""
        side={rtl ? 'right' : 'left'}
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <BlockMenuSearch>
          <HandleActionItems actions={actions} />
          {children}
        </BlockMenuSearch>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Renders handle actions, each hidden while the menu search skips it. */
export function HandleActionItems({
  actions,
}: {
  actions: readonly HandleAction[];
}) {
  return actions.map((action) => (
    <HandleActionItem key={action.label} action={action} />
  ));
}

const HANDLE_HEIGHT = 24;

// The middle of the first editable character, so the handle sits on the first
// line whatever margin, padding or line height the block has.
const firstLineMiddle = (block: HTMLElement): number | null => {
  const document = block.ownerDocument;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const range = document.createRange();

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue || node.parentElement?.isContentEditable === false) {
      continue;
    }

    range.setStart(node, 0);
    range.setEnd(node, 1);

    const rect = range.getClientRects()[0];

    if (rect && rect.height > 0) return rect.top + rect.height / 2;
  }

  return null;
};

/**
 * The handle's top inside its `.editor-draggable`, in that element's own CSS
 * pixels: on the first line of text, on a table's top border, or at the
 * content top of a void block such as media.
 */
const readGutterTop = (
  editor: Editor,
  element: Element,
  draggable: HTMLElement
): number | null => {
  const block = editor.api.dom.resolveDOMNode(element);

  if (!block) return null;

  const box = draggable.getBoundingClientRect();
  // A scaled page, such as a paged editor's zoom, reports screen pixels.
  const scale =
    draggable.offsetHeight > 0 ? box.height / draggable.offsetHeight : 1;
  const local = (y: number) => (y - box.top) / (scale || 1);
  const tablePlugin = editor.plugin(BaseTablePlugin);
  const table =
    tablePlugin.installed && element.type === tablePlugin.schema.type
      ? block.querySelector('table')
      : null;

  if (table) return local(table.getBoundingClientRect().top);
  if (!editor.read.schema.isVoid(element)) {
    const middle = firstLineMiddle(block);

    if (middle !== null) return local(middle) - HANDLE_HEIGHT / 2;
  }

  const style = block.ownerDocument.defaultView?.getComputedStyle(block);

  return (
    local(block.getBoundingClientRect().top) +
    (Number.parseFloat(style?.borderTopWidth ?? '') || 0) +
    (Number.parseFloat(style?.paddingTop ?? '') || 0)
  );
};

const writeGutterTop = (draggable: HTMLElement, top: number | null) => {
  if (top !== null) {
    draggable.style.setProperty('--editor-gutter-top', `${Math.round(top)}px`);
  }
};

// Handles mounting in one commit measure together: every read runs before any
// write, so a long document lays out once instead of once per block.
const pendingGutters = new Map<HTMLElement, () => number | null>();

const queueGutterTop = (draggable: HTMLElement, read: () => number | null) => {
  if (pendingGutters.size === 0) {
    queueMicrotask(() => {
      const entries = [...pendingGutters];

      pendingGutters.clear();

      const tops = entries.map(([node, readTop]) => [node, readTop()] as const);

      for (const [node, top] of tops) writeGutterTop(node, top);
    });
  }

  pendingGutters.set(draggable, read);
};

// One pointer hovers one block, so a single pending close is enough. Leaving a
// block keeps its handle for a short grace so the pointer can cross the gap to
// the gutter; hovering any other block ends that grace at once.
const HOVER_CLOSE_GRACE_MS = 175;

let pendingHoverClose: {
  close: () => void;
  draggable: HTMLElement;
  timer: ReturnType<typeof setTimeout>;
} | null = null;

const cancelHoverClose = (draggable: HTMLElement) => {
  if (pendingHoverClose?.draggable !== draggable) return;
  clearTimeout(pendingHoverClose.timer);
  pendingHoverClose = null;
  draggable.removeAttribute('data-hover-grace');
};

const claimHover = (draggable: HTMLElement) => {
  const pending = pendingHoverClose;

  if (!pending) return;
  cancelHoverClose(pending.draggable);
  if (pending.draggable !== draggable) pending.close();
};

const scheduleHoverClose = (draggable: HTMLElement, close: () => void) => {
  claimHover(draggable);
  draggable.setAttribute('data-hover-grace', '');

  const timer = setTimeout(() => {
    cancelHoverClose(draggable);
    close();
  }, HOVER_CLOSE_GRACE_MS);

  pendingHoverClose = { close, draggable, timer };
};

// A slash plugin opens on typed input only, so the new block gets a real
// beforeinput once the editor holds focus.
const typeSlash = (editor: Editor) => {
  const editorRoot = editor.api.dom.root();
  const win = editor.api.dom.resolveWindow() as
    | (Window & typeof globalThis)
    | null;
  const active = win?.document.activeElement ?? null;

  if (
    !editorRoot ||
    !win ||
    !active ||
    !(active instanceof win.HTMLElement) ||
    !active.isContentEditable ||
    active.closest('[data-editor-root]') !== editorRoot
  ) {
    return;
  }

  active.dispatchEvent(
    new win.InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      data: '/',
      inputType: 'insertText',
    })
  );
};

const addBlockBelow = (editor: Editor, element: Element) => {
  const key = editor.key(element);
  let inserted = false;
  let slash = false;

  if (!key || editor.read.view.isReadOnly()) return;

  editor.update((tx) => {
    const path = tx.nodes.get(key)?.[1];
    const block =
      path && tx.schema.createDefaultChild({ at: PathApi.next(path) });

    if (!ElementApi.isElement(block)) return;

    inserted = !!tx.blocks.insert(block, { after: key, select: true });
    slash = tx.plugins.has('slashCommand');
  });

  if (!inserted) return;

  editor.api.dom.focus();

  if (slash) requestAnimationFrame(() => typeSlash(editor));
};

type HandleMenu = {
  beside: HandleAction[];
  canDuplicate: boolean;
  canMoveDown: boolean;
  canMoveUp: boolean;
  canRemove: boolean;
  lockState: 'inherited' | 'none' | 'own';
  locked: boolean;
  rtl: boolean;
};

const hiddenWhenClosed = 'data-closed:hidden data-[state=closed]:hidden';

function Draggable(props: RenderNodeWrapperProps) {
  const { children, editor, element, renderPath } = props;
  const draggableRef = React.useRef<HTMLDivElement>(null);
  const handleRef = React.useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = React.useState<HandleMenu | null>(null);
  const [actionsOpen, setActionsOpen] = React.useState(false);
  const [tooltipOpen, setTooltipOpen] = React.useState(false);
  const menuExtension = React.useContext(BlockHandleMenuContext);
  const ownLocked = element.locked === true;
  const topLevel = renderPath.length === 1;
  const selected = useElementSelected();
  // A drag node-selects the handle's blocks, so their gutter stays laid out.
  // Mode 'node' matches those blocks only, so with hover the blocks nested
  // inside them keep their gutters hidden.
  const nodeSelected = useElementSelected({ mode: 'node' });
  const hasTableCellSelection = React.useContext(TableCellSelectionContext);
  const table = editor.plugin(BaseTablePlugin);
  const isTable = table.installed && element.type === table.schema.type;
  const nodes = () => editor.read.transfer.nodes({ node: element });
  const blockSelection = () => {
    const [first, ...rest] = nodes().flatMap((key) => {
      const path = editor.read.nodes.path(key);

      return path ? [path] : [];
    });

    return first
      ? SelectionApi.nodes([first, ...rest], { mode: 'block' })
      : null;
  };
  const move = (to: 'next' | 'previous', announce: string) => {
    editor.api.transfer.move({ announce, nodes: nodes(), to });
  };
  // The siblings around the whole payload, such as a list item with its
  // nested items, not around the handle's own block.
  const besideOf = (keys: readonly NodeKey[]) => {
    const paths = keys.map((key) => editor.read.nodes.path(key));
    const first = paths[0];
    const last = paths.at(-1);

    if (
      !first ||
      !last ||
      !PathApi.equals(PathApi.parent(first), PathApi.parent(last))
    ) {
      return [];
    }

    return [
      {
        label: 'Move beside previous',
        sibling: PathApi.hasPrevious(first) ? PathApi.previous(first) : null,
        side: 'end' as const,
      },
      {
        label: 'Move beside next',
        sibling: PathApi.next(last),
        side: 'start' as const,
      },
    ].flatMap(({ label, sibling, side }) => {
      const key = sibling && editor.key(sibling);

      if (!key) return [];

      const to = { key, side };

      return editor.read.transfer.check({ nodes: keys, to }).admitted
        ? [
            {
              icon: <Columns2Icon />,
              label,
              run: () => {
                editor.api.transfer.move({
                  announce: 'Moved beside',
                  nodes: keys,
                  to,
                });
              },
            },
          ]
        : [];
    });
  };
  const selectBlocks = () => {
    const keys = nodes();
    const selectedEntries = editor.read.selection.nodes();
    const sameBlockSelection =
      editor.read.selection.nodeMode() === 'block' &&
      selectedEntries.length === keys.length &&
      keys.every((key) =>
        selectedEntries.some(([node]) => editor.key(node) === key)
      );

    if (!sameBlockSelection) {
      editor.update.selection.setNodes(keys);
    }
    return keys;
  };
  const openActions = (event: React.MouseEvent<HTMLElement>) => {
    const keys = selectBlocks();
    const lock = editor.plugin(BaseLockPlugin);
    const locked = lock.installed && lock.read.containsLocked(keys);
    const admits = (to: 'next' | 'previous') =>
      !locked && editor.read.transfer.check({ nodes: keys, to }).admitted;
    const at = blockSelection();

    setMenu({
      beside: locked ? [] : besideOf(keys),
      canDuplicate:
        Boolean(at) &&
        editor.can((tx) => {
          if (at) tx.blocks.duplicate({ at });
        }),
      canMoveDown: admits('next'),
      canMoveUp: admits('previous'),
      canRemove:
        !locked &&
        Boolean(at) &&
        editor.can((tx) => {
          if (at) tx.nodes.remove({ at });
        }),
      lockState:
        !lock.installed || keys.length === 0
          ? 'none'
          : keys.every((key) => lock.read.isLocked(key))
            ? keys.some((key) => lock.read.isOwnLocked(key))
              ? 'own'
              : 'inherited'
            : 'none',
      locked,
      rtl:
        event.currentTarget.ownerDocument.defaultView?.getComputedStyle(
          event.currentTarget
        ).direction === 'rtl',
    });
    setActionsOpen(true);
  };
  const setLocked = (locked: boolean) => {
    const keys = nodes();

    editor.update((tx) => {
      const lock = tx.plugin(BaseLockPlugin);

      for (const key of keys) {
        if (locked) lock.lock({ at: key });
        else lock.unlock({ at: key });
      }
    });
  };
  const lockAction: HandleAction[] =
    menu && editor.plugin(BaseLockPlugin).installed
      ? [
          menu.lockState === 'own'
            ? {
                icon: <LockOpenIcon />,
                label: 'Unlock block',
                run: () => setLocked(false),
              }
            : menu.lockState === 'inherited'
              ? {
                  disabled: true,
                  icon: <LockIcon />,
                  label: 'Locked by parent',
                  run: () => {},
                }
              : {
                  icon: <LockIcon />,
                  label: 'Lock block',
                  run: () => setLocked(true),
                },
        ]
      : [];
  const setHovered = (draggable: HTMLElement, hovered: boolean) => {
    if (hovered) claimHover(draggable);
    else cancelHoverClose(draggable);
    if (hovered && !draggable.hasAttribute('data-hovered')) {
      writeGutterTop(draggable, readGutterTop(editor, element, draggable));
    }

    draggable.toggleAttribute('data-hovered', hovered);

    if (!hovered) setTooltipOpen(false);
  };

  const showGutter = topLevel || ownLocked || nodeSelected || selected;

  React.useEffect(() => {
    const draggable = draggableRef.current;

    return () => {
      if (draggable) cancelHoverClose(draggable);
    };
  }, []);

  // Measured before paint and again on hover, never from React state, so the
  // handle shows where it rests. Nested unlocked blocks stay display: none
  // until hovered, so skip their mount read to keep large tables cheap.
  React.useLayoutEffect(() => {
    const draggable = draggableRef.current;

    if (!draggable || !showGutter) {
      return undefined;
    }

    queueGutterTop(draggable, () => readGutterTop(editor, element, draggable));

    return () => {
      pendingGutters.delete(draggable);
    };
  }, [editor, element, showGutter]);

  return (
    // Only the innermost hovered block shows its handle. The hovered flag is a
    // DOM attribute, not React state, so toggling it re-renders nothing, and a
    // nested gutter is display: none until hovered, so a large table lays out
    // no gutter per cell block.
    <div
      ref={draggableRef}
      className={cn(
        'editor-draggable relative data-hovered:[&>.editor-gutterLeft]:opacity-100 [&>.editor-blockWrapper>[data-editor-dragging]]:opacity-50',
        // A table keeps its handle while the pointer is anywhere inside it, so
        // the handles of its cell blocks do not make it flicker. Its row
        // control column stacks above this gutter, and isolate keeps that
        // stacking below menus and toolbars outside the table.
        isTable &&
          'isolate [&:is(:hover,[data-hover-grace])>.editor-gutterLeft]:opacity-100',
        renderPath.length > 1 &&
          isTable &&
          '[&:not(:hover,[data-hover-grace])>.editor-gutterLeft]:hidden',
        renderPath.length > 1 &&
          !isTable &&
          'not-data-hovered:[&>.editor-gutterLeft]:hidden'
      )}
      data-locked={ownLocked ? 'true' : undefined}
      onPointerLeave={(event) => {
        const draggable = event.currentTarget;

        scheduleHoverClose(draggable, () => setHovered(draggable, false));
      }}
      onPointerOver={(event) =>
        setHovered(
          event.currentTarget,
          (event.target as globalThis.Element).closest('.editor-draggable') ===
            event.currentTarget
        )
      }
    >
      {!hasTableCellSelection && (
        <Gutter
          className={cn(
            // Sit clear of a table's -ms-4 (16px) row-control column.
            isTable && 'end-[calc(100%+1rem)]',
            actionsOpen && 'opacity-100',
            // Without hover, a tap's pointerleave clears data-hovered, so
            // every block the selection touches keeps its gutter.
            selected &&
              '[@media(hover:none)]:flex! [@media(hover:none)]:opacity-100',
            (nodeSelected || actionsOpen) && 'flex!',
            ownLocked && 'flex! opacity-100'
          )}
        >
          {topLevel && (
            <button
              aria-label="Add block below"
              className={cn(
                // Hidden on phones and touch, where the gutter has no room.
                'pointer-events-auto absolute end-full top-(--editor-gutter-top) hidden h-6 w-4.5 cursor-pointer items-center justify-center rounded-sm p-0 text-muted-foreground/55 transition-colors hover:bg-accent hover:text-foreground sm:flex [@media(hover:none)]:hidden',
                ownLocked &&
                  'opacity-0 focus-visible:opacity-100 in-data-hovered:opacity-100'
              )}
              data-editor-prevent-deselect
              data-editor-selectable
              type="button"
              onClick={() => addBlockBelow(editor, element)}
            >
              <PlusIcon className="size-4" />
            </button>
          )}
          <Tooltip open={tooltipOpen} onOpenChange={setTooltipOpen}>
            <TooltipTrigger asChild>
              <button
                ref={handleRef}
                aria-expanded={actionsOpen}
                aria-haspopup="menu"
                aria-label={ownLocked ? 'Locked block actions' : 'Drag block'}
                className={cn(
                  'pointer-events-auto absolute start-0 top-(--editor-gutter-top) flex h-6 w-4.5 cursor-grab items-center justify-center rounded-sm p-0 text-muted-foreground/55 transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground [:is(td,th)_&]:w-3',
                  ownLocked && 'text-muted-foreground/70 [&_svg]:size-3.5'
                )}
                data-editor-prevent-deselect
                data-editor-selectable
                draggable
                type="button"
                onClick={openActions}
                onContextMenu={selectBlocks}
                onDragStart={(event) => startBlockDrag(editor, event, element)}
              >
                {ownLocked ? <LockIcon /> : <GripVertical />}
              </button>
            </TooltipTrigger>
            <TooltipContent className={hiddenWhenClosed}>
              {ownLocked
                ? 'Locked block, Option/Alt-drag to copy, click for actions'
                : 'Drag to move, click for actions'}
            </TooltipContent>
          </Tooltip>
          {menu && (
            <HandleActionsMenu
              className="start-0 top-(--editor-gutter-top) h-6 w-4.5"
              open={actionsOpen}
              rtl={menu.rtl}
              triggerRef={handleRef}
              onOpenChange={setActionsOpen}
            >
              {menuExtension?.start}
              <HandleActionItems
                actions={[
                  {
                    disabled: !menu.canDuplicate,
                    icon: <CopyIcon />,
                    label: 'Duplicate',
                    run: () => {
                      const at = blockSelection();

                      if (at) {
                        editor.update((tx) => {
                          tx.blocks.duplicate({ at });
                        });
                      }
                    },
                  },
                  {
                    disabled: !menu.canRemove,
                    icon: <Trash2Icon />,
                    label: 'Delete',
                    run: () => {
                      const at = blockSelection();

                      if (at) editor.update.nodes.remove({ at });
                    },
                    shortcut: 'Del',
                  },
                ]}
              />
              {menuExtension?.actions}
              <BlockMenuSeparator />
              <HandleActionItems
                actions={[
                  {
                    disabled: !menu.canMoveUp,
                    icon: <ArrowUpIcon />,
                    label: 'Move up',
                    run: () => move('previous', 'Moved up'),
                  },
                  {
                    disabled: !menu.canMoveDown,
                    icon: <ArrowDownIcon />,
                    label: 'Move down',
                    run: () => move('next', 'Moved down'),
                  },
                  ...menu.beside,
                ]}
              />
              {menuExtension?.end}
              <HandleActionItems
                actions={[
                  {
                    disabled: !menu.canRemove,
                    icon: <ScissorsIcon />,
                    label: 'Cut',
                    run: () => {
                      void editor.api.dom.clipboard.cut({ at: nodes() });
                    },
                  },
                  ...lockAction,
                ]}
              />
            </HandleActionsMenu>
          )}
        </Gutter>
      )}

      <div className="editor-blockWrapper flow-root">{children}</div>
    </div>
  );
}

function Gutter({
  children,
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      {...props}
      className={cn(
        'editor-gutterLeft',
        'absolute end-full top-0 z-50 flex h-full w-[22px] cursor-text select-none opacity-0 hover:opacity-100 [:is(td,th)_&]:w-3 print:hidden',
        'focus-within:opacity-100',
        className
      )}
      contentEditable={false}
      data-editor-selectable
    >
      {children}
    </div>
  );
}

function DropIndicator() {
  const editor = useEditor();
  const indicator = useDropIndicator();

  if (!indicator) return null;

  const win = editor.api.dom.resolveWindow();

  if (!win) return null;

  const { axis, line } = indicator;

  return createPortal(
    <div
      aria-hidden
      className="pointer-events-none fixed top-0 [left:0] z-50 rounded-full bg-editor-primary/50 print:hidden"
      data-drop-indicator={axis}
      style={
        axis === 'y'
          ? {
              height: 2,
              transform: `translate(${line.x}px, ${line.y - 1}px)`,
              width: line.width,
            }
          : {
              height: line.height,
              transform: `translate(${line.x - 1}px, ${line.y}px)`,
              width: 2,
            }
      }
    >
      <div
        className={cn(
          'absolute size-2 rounded-full border-2 border-editor-primary bg-background',
          axis === 'y'
            ? '-start-1 -translate-y-1/2 top-1/2'
            : '-top-1 -translate-x-1/2 left-1/2'
        )}
        data-drop-indicator-terminal
      />
    </div>,
    win.document.body
  );
}

const TableCellSelectionContext = React.createContext(false);

/** One table-selection subscription for every handle in the editor. */
function DndRoot({ children }: WrapRootProps) {
  // A selected table node also reports its cells; only a selection of the
  // cells themselves, as text or as nodes, hides the handles, so a drag's own
  // selection never removes its source.
  const hasTableCellSelection = useEditorSelector((editor) => {
    const table = editor.plugin(BaseTablePlugin);
    const cells = table.installed ? (table.read.selection()?.cells ?? []) : [];

    if (cells.length < 2) return false;

    const cellKeys = new Set(cells.map(([cell]) => editor.key(cell)));

    return editor.read.selection
      .nodes()
      .every(([node]) => cellKeys.has(editor.key(node)));
  });

  return (
    <TableCellSelectionContext value={hasTableCellSelection}>
      <TooltipProvider>{children}</TooltipProvider>
    </TableCellSelectionContext>
  );
}

/** Block handles, the drop indicator and the keyboard block move. */
export const DndPlugin = definePlugin('dnd', {
  shortcuts: {
    moveBlockDown: {
      keys: 'mod+shift+arrowdown',
      handler: ({ editor }) =>
        editor.api.transfer.move({ announce: 'Moved down', to: 'next' })
          .status !== 'refused',
    },
    moveBlockUp: {
      keys: 'mod+shift+arrowup',
      handler: ({ editor }) =>
        editor.api.transfer.move({ announce: 'Moved up', to: 'previous' })
          .status !== 'refused',
    },
  },
  slots: {
    afterEditable: DropIndicator,
    wrapNode: {
      component: Draggable,
      // A board refuses every move of a block inside its notes, shapes and
      // arrows, which are objects, so a block whose parent is an object gets
      // no handle.
      match: ({ editor, element, renderPath }) => {
        if (
          editor.read.view.isReadOnly() ||
          !editor.read.schema.isBlockContent(element) ||
          !editor.read.nodes.isSelectable(element)
        ) {
          return false;
        }
        if (renderPath.length === 1) return true;

        const parent = editor.read.nodes.parent(element)?.[0];

        return !parent || !editor.read.schema.isObject(parent);
      },
    },
    wrapRoot: DndRoot,
  },
});

export const DndKit = [DndPlugin];
