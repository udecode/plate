'use client';

import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BaselineIcon,
  BoldIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  IndentIcon,
  ItalicIcon,
  KeyboardIcon,
  Link2Icon,
  LockIcon,
  LockOpenIcon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  OutdentIcon,
  PlusIcon,
  RemoveFormattingIcon,
  ScissorsIcon,
  StrikethroughIcon,
  SubscriptIcon,
  SuperscriptIcon,
  Trash2Icon,
  UnderlineIcon,
} from 'lucide-react';
import {
  type ElementNode,
  ElementApi,
  type NodeKey,
  type NodeSelection,
  PathApi,
  RangeApi,
  SelectionApi,
} from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import { CommentsPlugin } from 'platejs/comments/react';
import { BaseDndPlugin } from 'platejs/dnd';
import { BaseLockPlugin } from 'platejs/lock';
import {
  BoldPlugin,
  CodePlugin,
  definePlugin,
  type Editor,
  FormattingPlugin,
  IndentPlugin,
  ItalicPlugin,
  KbdPlugin,
  ScriptPlugin,
  StrikethroughPlugin,
  TextAlignPlugin,
  UnderlinePlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useSelectionFragmentProp,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { useKeyboardToolbarMenuSide } from '@/registry/components/editor/toolbar-overlay';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';
import { observeResize } from '@/registry/lib/resize-observer';

import { AIToolbarButton } from './ai-toolbar-button';
import {
  BlockMenuFooter,
  copyBlockLink,
  formatBlockTypeLabel,
  readMenuBlocks,
} from './block-meta';
import { createCommentValue } from './comment';
import { CommentToolbarButton } from './comment-toolbar-button';
import { useEditorActionGuard } from './editor';
import { InlineEquationToolbarButton } from './equation-toolbar-button';
import {
  FloatingToolbar,
  hasTableCellSelection,
  useIsKeyboardToolbar,
} from './floating-toolbar';
import { TextColorToolbarButton } from './font-color-toolbar-button';
import { RedoToolbarButton, UndoToolbarButton } from './history-toolbar-button';
import {
  InsertBlockSheet,
  MobileBottomSheet,
  useMobileBottomSheetClose,
} from './insert-toolbar-button';
import { LinkToolbarButton } from './link-toolbar-button';
import { MarkToolbarButton } from './mark-toolbar-button';
import { SuggestionToolbarButton } from './suggestion-toolbar-button';
import { TurnIntoToolbarButton } from './turn-into-toolbar-button';

const MENU_CONTENT =
  'ignore-click-outside/toolbar animate-none! rounded-lg border border-border bg-popover p-1 shadow-md transition-none!';

const REACTIONS = ['👍', '❤️', '🎉', '👀', '😂', '🚀'] as const;

const ALIGNMENTS = [
  { icon: <AlignLeftIcon />, label: 'Left', value: 'left' },
  { icon: <AlignCenterIcon />, label: 'Center', value: 'center' },
  { icon: <AlignRightIcon />, label: 'Right', value: 'right' },
  { icon: <AlignJustifyIcon />, label: 'Justify', value: 'justify' },
] as const;

const readPrimaryBlock = (editor: Editor): ElementNode | null => {
  const node = readMenuBlocks(editor)[0]?.[0];

  return ElementApi.isElement(node) ? node : null;
};

const readBlockSelection = (editor: Editor): NodeSelection | null => {
  const primary = readPrimaryBlock(editor);

  if (!primary) return null;

  const dnd = editor.plugin(BaseDndPlugin);

  if (dnd.installed) return dnd.read.blockSelection(primary);

  const [first, ...rest] = editor.read.transfer
    .nodes({ node: primary })
    .flatMap((key) => {
      const path = editor.read.nodes.path(key);

      return path ? [path] : [];
    });

  return first ? SelectionApi.nodes([first, ...rest], { mode: 'block' }) : null;
};

type MobileBlockActionsSnapshot = Readonly<{
  canDuplicate: boolean;
  canMoveDown: boolean;
  canMoveUp: boolean;
  canRemove: boolean;
  element: ElementNode;
  keys: readonly NodeKey[];
  label: string;
  lockInstalled: boolean;
  lockState: 'inherited' | 'none' | 'own';
  selection: NodeSelection | null;
}>;

// Call on demand when the block-actions sheet opens, never inside render selectors.
const readMobileBlockActions = (
  editor: Editor
): MobileBlockActionsSnapshot | null => {
  const blocks = readMenuBlocks(editor);
  const primary = blocks[0]?.[0];

  if (!ElementApi.isElement(primary)) return null;

  const dnd = editor.plugin(BaseDndPlugin);
  const lock = editor.plugin(BaseLockPlugin);
  const label =
    blocks.length > 1
      ? `${blocks.length} blocks`
      : formatBlockTypeLabel(primary);

  if (dnd.installed) {
    const actions = dnd.read.blockActions(primary);

    return {
      canDuplicate: actions.canDuplicate,
      canMoveDown: actions.canMoveDown,
      canMoveUp: actions.canMoveUp,
      canRemove: actions.canRemove,
      element: primary,
      keys: actions.keys,
      label,
      lockInstalled: lock.installed,
      lockState: actions.lockState,
      selection: actions.selection,
    };
  }

  const keys = editor.read.transfer.nodes({ node: primary });
  const selection = readBlockSelection(editor);
  const locked = lock.installed && lock.read.containsLocked(keys);
  const lockState: 'inherited' | 'none' | 'own' =
    !lock.installed || keys.length === 0
      ? 'none'
      : keys.every((key) => lock.read.isLocked(key))
        ? keys.some((key) => lock.read.isOwnLocked(key))
          ? 'own'
          : 'inherited'
        : 'none';

  return {
    canDuplicate: Boolean(selection),
    canMoveDown:
      !locked &&
      keys.length > 0 &&
      editor.read.transfer.check({ nodes: keys, to: 'next' }).admitted,
    canMoveUp:
      !locked &&
      keys.length > 0 &&
      editor.read.transfer.check({ nodes: keys, to: 'previous' }).admitted,
    canRemove: !locked && Boolean(selection),
    element: primary,
    keys,
    label,
    lockInstalled: lock.installed,
    lockState,
    selection,
  };
};

const moveCurrentBlock = (
  editor: Editor,
  to: 'next' | 'previous',
  announce: string
) => {
  if (editor.read.view.isReadOnly()) return;

  const primary = readPrimaryBlock(editor);
  const keys = primary ? editor.read.transfer.nodes({ node: primary }) : [];

  if (keys.length === 0) return;

  editor.api.transfer.move({ announce, nodes: keys, to });
};

const insertBlockAfterElement = (editor: Editor, element: ElementNode) => {
  if (editor.read.view.isReadOnly()) return;

  const dnd = editor.plugin(BaseDndPlugin);

  if (dnd.installed) {
    dnd.api.insertBlockBelow(element);

    return;
  }

  const key = editor.key(element);

  if (!key) return;

  editor.update((tx) => {
    const path = tx.nodes.get(key)?.[1];
    const block =
      path && tx.schema.createDefaultChild({ at: PathApi.next(path) });

    if (ElementApi.isElement(block)) {
      tx.blocks.insert(block, { after: key, select: true });
    }
  });
};

function InlineMarkToolbarGroups() {
  return (
    <>
      <ToolbarGroup>
        <MarkToolbarButton plugin={BoldPlugin} tooltip="Bold">
          <BoldIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={ItalicPlugin} tooltip="Italic">
          <ItalicIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={UnderlinePlugin} tooltip="Underline">
          <UnderlineIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={StrikethroughPlugin} tooltip="Strikethrough">
          <StrikethroughIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={CodePlugin} tooltip="Code">
          <Code2Icon />
        </MarkToolbarButton>
      </ToolbarGroup>

      <ToolbarGroup>
        <TextColorToolbarButton>
          <BaselineIcon />
        </TextColorToolbarButton>
        <LinkToolbarButton />
        <InlineEquationToolbarButton />
      </ToolbarGroup>
    </>
  );
}

function CollaborationToolbarGroup() {
  return (
    <ToolbarGroup>
      <CommentToolbarButton className="gap-1.5 px-2 text-[13px] font-normal">
        <MessageSquareTextIcon className="size-3.5 shrink-0" />
        <span>Comment</span>
      </CommentToolbarButton>
      <SuggestionToolbarButton />
    </ToolbarGroup>
  );
}

function MobileIndentToolbarButton({ direction }: { direction: 'in' | 'out' }) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const indent = editor.plugin(IndentPlugin);

  if (!indent.installed) return null;

  const label = direction === 'in' ? 'Indent' : 'Outdent';

  return (
    <ToolbarButton
      aria-label={label}
      disabled={readOnly}
      tooltip={label}
      onClick={() => {
        if (editor.read.view.isReadOnly()) return;

        if (direction === 'in') indent.update.increase();
        else indent.update.decrease();
        editor.api.dom.focus();
      }}
    >
      {direction === 'in' ? (
        <IndentIcon className="[&:dir(rtl)]:-scale-x-100" />
      ) : (
        <OutdentIcon className="[&:dir(rtl)]:-scale-x-100" />
      )}
    </ToolbarButton>
  );
}

function MobileBlockActionsSheetBody({
  snapshot,
}: {
  snapshot: MobileBlockActionsSnapshot;
}) {
  const editor = useEditor();
  const close = useMobileBottomSheetClose();

  const runAndClose = (
    action: () => void,
    { focusEditor = false }: { focusEditor?: boolean } = {}
  ) => {
    if (editor.read.view.isReadOnly()) return;

    close({ focusEditor });
    action();
    if (focusEditor) {
      editor.api.dom.focus();
    }
  };

  const setLocked = (locked: boolean) => {
    runAndClose(() => {
      editor.update((tx) => {
        const lock = tx.plugin(BaseLockPlugin);

        for (const key of snapshot.keys) {
          if (locked) lock.lock({ at: key });
          else lock.unlock({ at: key });
        }
      });
    });
  };

  const rowClass =
    'flex min-h-11 w-full items-center gap-3 px-3.5 text-left text-sm text-foreground transition-colors active:bg-accent disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground';

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
      <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card">
        <button
          className={rowClass}
          type="button"
          onClick={() =>
            runAndClose(
              () => insertBlockAfterElement(editor, snapshot.element),
              { focusEditor: true }
            )
          }
        >
          <PlusIcon />
          <span>Insert below</span>
        </button>
        <button
          className={rowClass}
          disabled={!snapshot.canMoveUp}
          type="button"
          onClick={() =>
            runAndClose(() =>
              editor.api.transfer.move({
                announce: 'Moved up',
                nodes: snapshot.keys,
                to: 'previous',
              })
            )
          }
        >
          <ArrowUpIcon />
          <span>Move up</span>
        </button>
        <button
          className={rowClass}
          disabled={!snapshot.canMoveDown}
          type="button"
          onClick={() =>
            runAndClose(() =>
              editor.api.transfer.move({
                announce: 'Moved down',
                nodes: snapshot.keys,
                to: 'next',
              })
            )
          }
        >
          <ArrowDownIcon />
          <span>Move down</span>
        </button>
      </div>

      <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card">
        <button
          className={rowClass}
          type="button"
          onClick={() =>
            runAndClose(() => {
              void copyBlockLink(editor, snapshot.element);
            })
          }
        >
          <Link2Icon />
          <span>Copy link to block</span>
        </button>
        <button
          className={rowClass}
          disabled={!snapshot.canDuplicate}
          type="button"
          onClick={() =>
            runAndClose(() => {
              const at = snapshot.selection;

              if (at) {
                editor.update((tx) => {
                  tx.blocks.duplicate({ at });
                });
              }
            })
          }
        >
          <CopyIcon />
          <span>Duplicate</span>
        </button>
        <button
          className={rowClass}
          disabled={!snapshot.canRemove}
          type="button"
          onClick={() =>
            runAndClose(() => {
              void editor.api.dom.clipboard.cut({ at: snapshot.keys });
            })
          }
        >
          <ScissorsIcon />
          <span>Cut</span>
        </button>
        {snapshot.lockInstalled &&
          (snapshot.lockState === 'own' ? (
            <button
              className={rowClass}
              type="button"
              onClick={() => setLocked(false)}
            >
              <LockOpenIcon />
              <span>Unlock block</span>
            </button>
          ) : snapshot.lockState === 'inherited' ? (
            <button className={rowClass} disabled type="button">
              <LockIcon />
              <span>Locked by parent</span>
            </button>
          ) : (
            <button
              className={rowClass}
              type="button"
              onClick={() => setLocked(true)}
            >
              <LockIcon />
              <span>Lock block</span>
            </button>
          ))}
        <button
          className="flex min-h-11 w-full items-center gap-3 px-3.5 text-left text-sm text-destructive transition-colors active:bg-destructive/10 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0"
          disabled={!snapshot.canRemove}
          type="button"
          onClick={() =>
            runAndClose(() => {
              if (snapshot.selection) {
                editor.update.nodes.remove({ at: snapshot.selection });
              }
            })
          }
        >
          <Trash2Icon />
          <span>Delete</span>
        </button>
      </div>

      <div className="overflow-hidden rounded-xl border border-border/60 bg-card px-1 py-1 [&_[data-slot=block-menu-footer]]:mx-0 [&_[data-slot=block-menu-footer]]:mt-0 [&_[data-slot=block-menu-footer]]:border-t-0">
        <BlockMenuFooter />
      </div>
    </div>
  );
}

function MobileBlockActionsSheetOpen({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void;
}) {
  const snapshot = useEditorSelector(readMobileBlockActions, {
    dependsOn: ['structure', 'selection', 'properties'],
  });

  return (
    <MobileBottomSheet
      dataSlot="mobile-block-actions-sheet"
      description="Actions for the selected block"
      open
      subtitle={snapshot?.label}
      title="Actions"
      onOpenChange={onOpenChange}
    >
      {snapshot ? <MobileBlockActionsSheetBody snapshot={snapshot} /> : null}
    </MobileBottomSheet>
  );
}

function MobileBlockActionsSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (!open) {
    return (
      <MobileBottomSheet
        dataSlot="mobile-block-actions-sheet"
        description="Actions for the selected block"
        open={false}
        title="Actions"
        onOpenChange={onOpenChange}
      />
    );
  }

  return <MobileBlockActionsSheetOpen onOpenChange={onOpenChange} />;
}

const EMPTY_SCROLL_FADE_MASK = 0;

function readHorizontalScrollFadeMask(element: HTMLDivElement | null) {
  if (!element) return EMPTY_SCROLL_FADE_MASK;
  const left = element.scrollLeft > 1 ? 1 : 0;
  const right =
    element.scrollWidth - element.clientWidth - element.scrollLeft > 1 ? 2 : 0;

  return left | right;
}

function useHorizontalScrollFades(element: HTMLDivElement | null) {
  const mask = React.useSyncExternalStore(
    React.useCallback(
      (onStoreChange) => {
        if (!element) return () => {};

        element.addEventListener('scroll', onStoreChange, { passive: true });
        const stopResize = observeResize(element, onStoreChange);

        return () => {
          element.removeEventListener('scroll', onStoreChange);
          stopResize();
        };
      },
      [element]
    ),
    () => readHorizontalScrollFadeMask(element),
    () => EMPTY_SCROLL_FADE_MASK
  );

  return { left: (mask & 1) !== 0, right: (mask & 2) !== 0 };
}

function MobileKeyboardToolbarButtons() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const menuSide = useKeyboardToolbarMenuSide();
  const [insertOpen, setInsertOpen] = React.useState(false);
  const [actionsOpen, setActionsOpen] = React.useState(false);
  const [scrollElement, setScrollElement] =
    React.useState<HTMLDivElement | null>(null);
  const scrollFades = useHorizontalScrollFades(scrollElement);
  const aiInstalled = useEditorSelector(
    (current) => current.plugin(AIPlugin).installed,
    { dependsOn: 'configuration' }
  );
  const selectionState = useEditorSelector(
    (current) => {
      const nodes = current.read.selection.nodes();

      if (nodes.length > 0 && !hasTableCellSelection(current)) {
        const first = nodes[0]?.[0];
        const primaryKey = ElementApi.isElement(first)
          ? current.key(first)
          : null;

        return {
          hasBlock: primaryKey !== null,
          mode: 'node' as const,
          primaryKey,
          selectionKey: nodes.map(([node]) => current.key(node)).join(','),
        };
      }

      const selection = current.read.selection();
      const primary = readPrimaryBlock(current);
      const primaryKey = primary ? current.key(primary) : null;

      return {
        hasBlock: primaryKey !== null,
        mode:
          selection && RangeApi.isExpanded(selection)
            ? ('format' as const)
            : ('block' as const),
        primaryKey,
        selectionKey: primaryKey ?? '',
      };
    },
    {
      dependsOn: 'selection',
      equalityFn: (a, b) =>
        a.hasBlock === b.hasBlock &&
        a.mode === b.mode &&
        a.primaryKey === b.primaryKey &&
        a.selectionKey === b.selectionKey,
    }
  );
  const {
    hasBlock,
    mode: selectionMode,
    primaryKey,
    selectionKey,
  } = selectionState;
  const blockControls = useEditorSelector(
    (current) => {
      if (readOnly || !primaryKey || !selectionKey) {
        return {
          canMoveDown: false,
          canMoveUp: false,
          isLocked: false,
        };
      }

      const primary = readPrimaryBlock(current);

      if (!primary) {
        return {
          canMoveDown: false,
          canMoveUp: false,
          isLocked: false,
        };
      }

      const keys = current.read.transfer.nodes({ node: primary });
      const lock = current.plugin(BaseLockPlugin);
      const isLocked =
        keys.length > 0 && lock.installed && lock.read.containsLocked(keys);

      return {
        canMoveDown:
          !isLocked &&
          keys.length > 0 &&
          current.read.transfer.check({ nodes: keys, to: 'next' }).admitted,
        canMoveUp:
          !isLocked &&
          keys.length > 0 &&
          current.read.transfer.check({ nodes: keys, to: 'previous' }).admitted,
        isLocked,
      };
    },
    {
      dependsOn: ['structure', 'properties'],
      equalityFn: (a, b) =>
        a.canMoveDown === b.canMoveDown &&
        a.canMoveUp === b.canMoveUp &&
        a.isLocked === b.isLocked,
    }
  );

  if (readOnly) {
    return <CollaborationToolbarGroup />;
  }

  return (
    <>
      <div
        className="flex w-full min-w-0 items-center [&_button]:h-10 [&_button]:min-h-10 [&_button]:min-w-10"
        data-mobile-toolbar-mode={selectionMode}
      >
        {selectionMode !== 'format' && (
          <div className="me-1 flex shrink-0 items-center border-e border-border/60 pe-1">
            <ToolbarButton
              aria-expanded={insertOpen}
              aria-haspopup="dialog"
              aria-label="Insert block"
              tooltip="Insert block"
              onClick={() => setInsertOpen(true)}
            >
              <PlusIcon />
            </ToolbarButton>
          </div>
        )}

        <div className="relative flex min-w-0 flex-1 items-center overflow-hidden">
          <div
            ref={setScrollElement}
            className="no-scrollbar flex min-w-0 flex-1 touch-pan-x items-center overflow-x-auto overscroll-none whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {selectionMode === 'node' ? (
              <ToolbarGroup className="items-center">
                <ToolbarButton
                  aria-label="Move block up"
                  disabled={!blockControls.canMoveUp}
                  tooltip="Move block up"
                  onClick={() =>
                    moveCurrentBlock(editor, 'previous', 'Moved up')
                  }
                >
                  <ArrowUpIcon />
                </ToolbarButton>
                <ToolbarButton
                  aria-label="Move block down"
                  disabled={!blockControls.canMoveDown}
                  tooltip="Move block down"
                  onClick={() => moveCurrentBlock(editor, 'next', 'Moved down')}
                >
                  <ArrowDownIcon />
                </ToolbarButton>
                <ToolbarButton
                  aria-label="Duplicate block"
                  disabled={!hasBlock}
                  tooltip="Duplicate block"
                  onClick={() => {
                    const at = readBlockSelection(editor);

                    if (at) {
                      editor.update((tx) => {
                        tx.blocks.duplicate({ at });
                      });
                    }
                  }}
                >
                  <CopyIcon />
                </ToolbarButton>
                <ToolbarButton
                  aria-label="Delete block"
                  className="text-destructive hover:text-destructive"
                  disabled={!hasBlock || blockControls.isLocked}
                  tooltip="Delete block"
                  onClick={() => {
                    const at = readBlockSelection(editor);

                    if (at) {
                      editor.update.nodes.remove({ at });
                    }
                  }}
                >
                  <Trash2Icon />
                </ToolbarButton>
              </ToolbarGroup>
            ) : selectionMode === 'format' ? (
              <>
                <InlineMarkToolbarGroups />

                {aiInstalled && (
                  <ToolbarGroup className="items-center">
                    <AIToolbarButton
                      className="h-10 gap-1.5 px-2 text-[13px] font-medium text-foreground [&_svg]:text-current dark:[&_svg]:text-current"
                      tooltip="Ask AI"
                    />
                  </ToolbarGroup>
                )}

                <CollaborationToolbarGroup />

                <ToolbarGroup className="items-center">
                  <TurnIntoToolbarButton side={menuSide} />
                </ToolbarGroup>

                <FloatingMoreToolbarButton side={menuSide} />
              </>
            ) : (
              <>
                <ToolbarGroup className="items-center">
                  <TurnIntoToolbarButton side={menuSide} />
                </ToolbarGroup>

                {aiInstalled && (
                  <ToolbarGroup className="items-center">
                    <AIToolbarButton
                      className="h-10 gap-1.5 px-2 text-[13px] font-medium text-foreground [&_svg]:text-current dark:[&_svg]:text-current"
                      tooltip="Ask AI"
                    />
                  </ToolbarGroup>
                )}

                <ToolbarGroup className="items-center">
                  <ToolbarButton
                    aria-label="Move block up"
                    disabled={!blockControls.canMoveUp}
                    tooltip="Move block up"
                    onClick={() => {
                      moveCurrentBlock(editor, 'previous', 'Moved up');
                      editor.api.dom.focus();
                    }}
                  >
                    <ArrowUpIcon />
                  </ToolbarButton>
                  <ToolbarButton
                    aria-label="Move block down"
                    disabled={!blockControls.canMoveDown}
                    tooltip="Move block down"
                    onClick={() => {
                      moveCurrentBlock(editor, 'next', 'Moved down');
                      editor.api.dom.focus();
                    }}
                  >
                    <ArrowDownIcon />
                  </ToolbarButton>
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MobileIndentToolbarButton direction="out" />
                  <MobileIndentToolbarButton direction="in" />
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <UndoToolbarButton />
                  <RedoToolbarButton />
                </ToolbarGroup>

                <InlineMarkToolbarGroups />

                <CollaborationToolbarGroup />

                <FloatingMoreToolbarButton side={menuSide} />
              </>
            )}
          </div>
          {scrollFades.left && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 z-10 w-8 bg-linear-to-r from-popover via-popover/90 to-transparent"
              data-mobile-toolbar-fade="left"
            />
          )}
          {scrollFades.right && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 z-10 w-8 bg-linear-to-l from-popover via-popover/90 to-transparent"
              data-mobile-toolbar-fade="right"
            />
          )}
        </div>

        <div className="ms-1 flex shrink-0 items-center gap-0.5 border-s border-border/60 ps-1">
          <ToolbarButton
            aria-expanded={actionsOpen}
            aria-haspopup="dialog"
            aria-label="Block actions"
            disabled={!hasBlock}
            tooltip="Block actions"
            onClick={() => setActionsOpen(true)}
          >
            <MoreHorizontalIcon />
          </ToolbarButton>
          {selectionMode !== 'node' && (
            <ToolbarButton
              aria-label="Dismiss keyboard"
              tooltip="Dismiss keyboard"
              onClick={() => {
                editor.api.dom.blur();
              }}
            >
              <KeyboardIcon />
            </ToolbarButton>
          )}
        </div>
      </div>

      <InsertBlockSheet open={insertOpen} onOpenChange={setInsertOpen} />
      <MobileBlockActionsSheet
        open={actionsOpen}
        onOpenChange={setActionsOpen}
      />
    </>
  );
}

/** One row of selection actions: AI, block type, marks, inserts, collaboration, and an overflow menu. */
export function FloatingToolbarButtons() {
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const readOnly = useEditorReadOnly();
  const aiInstalled = useEditorSelector(
    (current) => current.plugin(AIPlugin).installed,
    { dependsOn: 'configuration' }
  );

  if (isKeyboardToolbar) {
    return <MobileKeyboardToolbarButtons />;
  }

  return (
    <>
      {!readOnly && aiInstalled && (
        <ToolbarGroup>
          <AIToolbarButton
            className="h-7 gap-1.5 px-2 text-[13px] font-medium text-foreground [&_svg]:text-current dark:[&_svg]:text-current"
            tooltip="Ask AI"
          />
        </ToolbarGroup>
      )}

      {!readOnly && (
        <ToolbarGroup>
          <TurnIntoToolbarButton />
        </ToolbarGroup>
      )}

      {!readOnly && <InlineMarkToolbarGroups />}

      <CollaborationToolbarGroup />

      {!readOnly && <FloatingMoreToolbarButton />}
    </>
  );
}

function FloatingMoreToolbarButton({
  side,
}: {
  side?: 'bottom' | 'left' | 'right' | 'top';
} = {}) {
  const editor = useEditor();
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const showShortcuts = !isKeyboardToolbar;
  const guard = useEditorActionGuard();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const [open, setOpen] = React.useState(false);
  const formatShortcut = useFormatShortcut();
  const installed = useEditorSelector(
    (current) => ({
      align: current.plugin(TextAlignPlugin).installed,
      comments: current.plugin(CommentsPlugin).installed,
      formatting: current.plugin(FormattingPlugin).installed,
      kbd: current.plugin(KbdPlugin).installed,
      script: current.plugin(ScriptPlugin).installed,
    }),
    {
      dependsOn: 'configuration',
      equalityFn: (a, b) =>
        a.align === b.align &&
        a.comments === b.comments &&
        a.formatting === b.formatting &&
        a.kbd === b.kbd &&
        a.script === b.script,
    }
  );
  const expanded = useEditorSelector(
    (current) => {
      const selection = current.read.selection();

      return !!selection && RangeApi.isExpanded(selection);
    },
    { dependsOn: 'selection' }
  );
  const marks = useEditorSelector(
    (current) => {
      const kbd = current.plugin(KbdPlugin);
      const script = current.plugin(ScriptPlugin);

      return {
        kbd: kbd.installed && kbd.read.isActive(),
        script: script.installed
          ? script.read.isActive('sup')
            ? 'sup'
            : script.read.isActive('sub')
              ? 'sub'
              : null
          : null,
      };
    },
    {
      dependsOn: ['document', 'selection', 'marks'],
      equalityFn: (a, b) => a.kbd === b.kbd && a.script === b.script,
    }
  );
  const align = useSelectionFragmentProp({
    getProp: (node) =>
      ElementApi.isElement(node) ? (node.textAlign ?? 'default') : undefined,
  });
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');
  const reactions = installed.comments && !syncReadOnly;
  const formatting = editor.plugin(FormattingPlugin);
  const script = editor.plugin(ScriptPlugin);
  const clear = formatShortcut(
    installed.formatting ? formatting.shortcuts.clear?.keys : undefined
  );
  const superscript = formatShortcut(
    installed.script ? script.shortcuts.superscript?.keys : undefined
  );
  const subscript = formatShortcut(
    installed.script ? script.shortcuts.subscript?.keys : undefined
  );

  if (
    !installed.formatting &&
    !reactions &&
    !installed.align &&
    !installed.kbd &&
    !installed.script
  ) {
    return null;
  }

  const react = async (emoji: string) => {
    if (guard && !guard('comment')) return;

    const range = editor.read.selection();
    const comments = editor.plugin(CommentsPlugin);

    if (!range || !RangeApi.isExpanded(range) || !comments.installed) return;

    const result = await comments.api.createThread({
      body: createCommentValue(emoji),
      excerpt: editor.read.text.string(range),
      target: { range, type: 'range' },
    });

    if (result.status === 'applied') {
      editor.plugin(CommentsPlugin).api.setActive([result.value]);
    }
  };

  const hasTextItems =
    installed.formatting || installed.kbd || installed.script;

  return (
    <ToolbarGroup>
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger>
          <ToolbarButton aria-label="More" pressed={open} tooltip="More">
            <MoreHorizontalIcon />
          </ToolbarButton>
        </DropdownMenuTrigger>

        <DropdownMenuContent
          align="end"
          className={`${MENU_CONTENT} flex min-w-[200px] flex-col ${
            isKeyboardToolbar || side === 'top'
              ? 'max-h-[min(var(--available-height,320px),var(--keyboard-toolbar-menu-max-height,50dvh))]'
              : ''
          }`}
          data-editor-keep-selection-visible=""
          side={side}
          sideOffset={6}
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
        >
          {installed.formatting && (
            <DropdownMenuItem
              aria-keyshortcuts={clear?.ariaKeyShortcuts}
              className="whitespace-nowrap"
              onSelect={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(FormattingPlugin).update.clear();
                editor.api.dom.focus();
              }}
            >
              <RemoveFormattingIcon />
              Clear formatting
              {showShortcuts && clear && (
                <DropdownMenuShortcut
                  aria-hidden="true"
                  className="whitespace-nowrap"
                >
                  {clear.label}
                </DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
          )}

          {(installed.kbd || installed.script) && (
            <DropdownMenuGroup>
              {installed.kbd && (
                <DropdownMenuItem
                  onSelect={() => {
                    if (editor.read.view.isReadOnly()) return;

                    editor.update((tx) => {
                      tx.plugin(KbdPlugin).toggle();
                      tx.selection.collapse({ edge: 'end' });
                    });
                  }}
                >
                  <KeyboardIcon />
                  Keyboard input
                  {marks.kbd && <CheckIcon className="ms-auto" />}
                </DropdownMenuItem>
              )}
              {installed.script && (
                <>
                  <DropdownMenuItem
                    aria-keyshortcuts={superscript?.ariaKeyShortcuts}
                    className="whitespace-nowrap"
                    onSelect={() => {
                      if (editor.read.view.isReadOnly()) return;

                      editor.plugin(ScriptPlugin).update.toggle('sup');
                    }}
                  >
                    <SuperscriptIcon />
                    Superscript
                    <MarkState
                      active={marks.script === 'sup'}
                      shortcut={showShortcuts ? superscript?.label : undefined}
                    />
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    aria-keyshortcuts={subscript?.ariaKeyShortcuts}
                    className="whitespace-nowrap"
                    onSelect={() => {
                      if (editor.read.view.isReadOnly()) return;

                      editor.plugin(ScriptPlugin).update.toggle('sub');
                    }}
                  >
                    <SubscriptIcon />
                    Subscript
                    <MarkState
                      active={marks.script === 'sub'}
                      shortcut={showShortcuts ? subscript?.label : undefined}
                    />
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuGroup>
          )}

          {installed.align && (
            <DropdownMenuGroup aria-label="Align">
              {hasTextItems && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
                Align
              </DropdownMenuLabel>
              <div className="flex gap-0.5 px-1 pb-0.5">
                {ALIGNMENTS.map((item) => {
                  const active = align === item.value;

                  return (
                    <DropdownMenuItem
                      key={item.value}
                      aria-checked={active}
                      aria-label={`Align ${item.label.toLowerCase()}`}
                      className="size-8 justify-center rounded-md p-0 aria-checked:bg-foreground/10"
                      role="menuitemradio"
                      onSelect={() => {
                        if (editor.read.view.isReadOnly()) return;

                        const textAlign = editor.plugin(TextAlignPlugin);

                        if (active) textAlign.update.clear();
                        else textAlign.update.set(item.value);
                      }}
                    >
                      {item.icon}
                    </DropdownMenuItem>
                  );
                })}
              </div>
            </DropdownMenuGroup>
          )}

          {reactions && (
            <DropdownMenuGroup aria-label="React">
              {(hasTextItems || installed.align) && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
                React
              </DropdownMenuLabel>
              <div
                className="flex gap-0.5 px-1 pb-0.5"
                data-slot="reaction-menu"
              >
                {REACTIONS.map((emoji) => (
                  <DropdownMenuItem
                    key={emoji}
                    aria-label={`React with ${emoji}`}
                    className="size-8 justify-center rounded-md p-0 text-base"
                    disabled={!expanded}
                    onSelect={() => {
                      void react(emoji);
                    }}
                  >
                    {emoji}
                  </DropdownMenuItem>
                ))}
              </div>
            </DropdownMenuGroup>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarGroup>
  );
}

function MarkState({
  active,
  shortcut,
}: {
  active: boolean;
  shortcut: string | undefined;
}) {
  if (!active && !shortcut) return null;

  return (
    <span className="ms-auto flex items-center gap-2">
      {active && <CheckIcon />}
      {shortcut && (
        <DropdownMenuShortcut
          aria-hidden="true"
          className="ms-0 whitespace-nowrap"
        >
          {shortcut}
        </DropdownMenuShortcut>
      )}
    </span>
  );
}

function FloatingToolbarSlot() {
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const guard = useEditorActionGuard();
  const commentsInstalled = useEditorSelector(
    (current) => current.plugin(CommentsPlugin).installed,
    { dependsOn: 'configuration' }
  );
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');

  return (
    <FloatingToolbar
      showInReadOnly={commentsInstalled && (!syncReadOnly || guard !== null)}
    >
      <FloatingToolbarButtons />
    </FloatingToolbar>
  );
}

export const FloatingToolbarPlugin = definePlugin('floatingToolbar', {
  slots: {
    caret: () => <FloatingToolbarSlot />,
  },
});

export const FloatingToolbarKit = [FloatingToolbarPlugin] as const;
