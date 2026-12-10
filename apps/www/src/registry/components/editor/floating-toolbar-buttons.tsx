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
  type Element,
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet';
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
import { useToolbarOverlayHold } from '@/registry/components/editor/toolbar-overlay';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

import { AIToolbarButton } from './ai-toolbar-button';
import { createCommentValue } from './comment';
import { CommentToolbarButton } from './comment-toolbar-button';
import { BlockMenuFooter, copyBlockLink, formatBlockTypeLabel } from './dnd';
import { useEditorActionGuard } from './editor';
import { InlineEquationToolbarButton } from './equation-toolbar-button';
import { FloatingToolbar, useIsKeyboardToolbar } from './floating-toolbar';
import { TextColorToolbarButton } from './font-color-toolbar-button';
import { RedoToolbarButton, UndoToolbarButton } from './history-toolbar-button';
import { OutdentToolbarButton } from './indent-toolbar-button';
import { InsertBlockSheet } from './insert-toolbar-button';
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

const readTargetBlocks = (editor: Editor) => {
  const dnd = editor.plugin(BaseDndPlugin);

  if (dnd.installed) return dnd.read.menuBlocks();
  if (editor.read.selection.nodeMode()) return editor.read.selection.nodes();
  if (!editor.read.selection()) return [];

  return editor.read.nodes.blocks({ mode: 'highest' });
};

const readPrimaryBlock = (editor: Editor): Element | null => {
  const node = readTargetBlocks(editor)[0]?.[0];

  return ElementApi.isElement(node) ? node : null;
};

const blockSelectionOf = (
  editor: Editor,
  keys: readonly NodeKey[]
): NodeSelection | null => {
  const [first, ...rest] = keys.flatMap((key) => {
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
  element: Element;
  keys: readonly NodeKey[];
  label: string;
  lockInstalled: boolean;
  lockState: 'inherited' | 'none' | 'own';
  selection: NodeSelection | null;
}>;

const readMobileBlockActions = (
  editor: Editor
): MobileBlockActionsSnapshot | null => {
  const blocks = readTargetBlocks(editor);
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
  const selection = blockSelectionOf(editor, keys);
  const locked = lock.installed && lock.read.containsLocked(keys);
  const admits = (to: 'next' | 'previous') =>
    !locked &&
    keys.length > 0 &&
    editor.read.transfer.check({ nodes: keys, to }).admitted;

  return {
    canDuplicate:
      Boolean(selection) &&
      editor.can((tx) => {
        if (selection) tx.blocks.duplicate({ at: selection });
      }),
    canMoveDown: admits('next'),
    canMoveUp: admits('previous'),
    canRemove:
      !locked &&
      Boolean(selection) &&
      editor.can((tx) => {
        if (selection) tx.nodes.remove({ at: selection });
      }),
    element: primary,
    keys,
    label,
    lockInstalled: lock.installed,
    lockState:
      !lock.installed || keys.length === 0
        ? 'none'
        : keys.every((key) => lock.read.isLocked(key))
          ? keys.some((key) => lock.read.isOwnLocked(key))
            ? 'own'
            : 'inherited'
          : 'none',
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

  if (!primary) return;

  const keys = editor.read.transfer.nodes({ node: primary });

  if (keys.length === 0) return;

  editor.api.transfer.move({ announce, nodes: keys, to });
};

const insertBlockAfterElement = (editor: Editor, element: Element) => {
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

function MobileIndentButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const indent = editor.plugin(IndentPlugin);

  if (!indent.installed) return null;

  return (
    <ToolbarButton
      aria-label="Indent"
      disabled={readOnly}
      tooltip="Indent"
      onClick={() => {
        if (editor.read.view.isReadOnly()) return;

        indent.update.increase();
        editor.api.dom.focus();
      }}
    >
      <IndentIcon className="[&:dir(rtl)]:-scale-x-100" />
    </ToolbarButton>
  );
}

function MobileBlockActionsSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const editor = useEditor();
  const pendingFocusRef = React.useRef(false);
  useToolbarOverlayHold(open);

  React.useEffect(() => {
    if (open || !pendingFocusRef.current) return;

    pendingFocusRef.current = false;
    if (!editor.read.view.isReadOnly()) {
      editor.api.dom.focus();
    }
  }, [editor, open]);

  const snapshot = useEditorSelector(
    (current) => (open ? readMobileBlockActions(current) : null),
    { dependsOn: ['document', 'selection'] }
  );

  const runAndClose = (
    action: () => void,
    { focusEditor = false }: { focusEditor?: boolean } = {}
  ) => {
    if (editor.read.view.isReadOnly()) return;

    if (focusEditor) pendingFocusRef.current = true;
    onOpenChange(false);
    action();
    if (focusEditor) {
      editor.api.dom.focus();
    }
  };

  const setLocked = (locked: boolean) => {
    if (!snapshot) return;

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
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="ignore-click-outside/toolbar z-60 flex max-h-[75dvh] flex-col gap-0 rounded-t-2xl p-0 pb-[env(safe-area-inset-bottom)]"
        data-slot="mobile-block-actions-sheet"
        showCloseButton={false}
        side="bottom"
      >
        <div
          aria-hidden
          className="mx-auto mt-2 mb-1 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/30"
        />
        <div className="flex items-center justify-between border-b border-border/60 px-4 py-2">
          <div className="min-w-0">
            <SheetTitle className="text-sm font-semibold">Actions</SheetTitle>
            {snapshot && (
              <p className="truncate text-xs text-muted-foreground">
                {snapshot.label}
              </p>
            )}
          </div>
          <SheetDescription className="sr-only">
            Actions for the selected block
          </SheetDescription>
          <button
            className="rounded-md px-2 py-1 text-sm font-medium text-muted-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent active:text-foreground"
            type="button"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </button>
        </div>

        {snapshot && (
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
        )}
      </SheetContent>
    </Sheet>
  );
}

function MobileKeyboardToolbarButtons() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [insertOpen, setInsertOpen] = React.useState(false);
  const [actionsOpen, setActionsOpen] = React.useState(false);
  const aiInstalled = useEditorSelector(
    (current) => current.plugin(AIPlugin).installed,
    { dependsOn: 'configuration' }
  );
  const selectionMode = useEditorSelector(
    (current) => {
      if (current.read.selection.nodes().length > 0) return 'node' as const;

      const selection = current.read.selection();

      return selection && RangeApi.isExpanded(selection)
        ? ('format' as const)
        : ('block' as const);
    },
    { dependsOn: 'selection' }
  );
  const blockControls = useEditorSelector(
    (current) => {
      if (current.read.view.isReadOnly()) {
        return {
          canMoveDown: false,
          canMoveUp: false,
          hasBlock: false,
        };
      }

      const primary = readPrimaryBlock(current);

      if (!primary) {
        return {
          canMoveDown: false,
          canMoveUp: false,
          hasBlock: false,
        };
      }

      const keys = current.read.transfer.nodes({ node: primary });
      const lock = current.plugin(BaseLockPlugin);
      const locked =
        keys.length > 0 && lock.installed && lock.read.containsLocked(keys);

      return {
        canMoveDown:
          !locked &&
          keys.length > 0 &&
          current.read.transfer.check({ nodes: keys, to: 'next' }).admitted,
        canMoveUp:
          !locked &&
          keys.length > 0 &&
          current.read.transfer.check({ nodes: keys, to: 'previous' }).admitted,
        hasBlock: true,
      };
    },
    {
      dependsOn: ['document', 'selection'],
      equalityFn: (a, b) =>
        a.canMoveDown === b.canMoveDown &&
        a.canMoveUp === b.canMoveUp &&
        a.hasBlock === b.hasBlock,
    }
  );
  const nodeActions = useEditorSelector(
    (current) => {
      if (selectionMode !== 'node' || current.read.view.isReadOnly()) {
        return null;
      }

      return readMobileBlockActions(current);
    },
    {
      dependsOn: ['document', 'selection'],
      equalityFn: (a, b) =>
        a?.canDuplicate === b?.canDuplicate &&
        a?.canRemove === b?.canRemove &&
        a?.canMoveUp === b?.canMoveUp &&
        a?.canMoveDown === b?.canMoveDown,
    }
  );

  if (readOnly) {
    return <CollaborationToolbarGroup />;
  }

  return (
    <>
      <div
        className="flex w-full min-w-0 items-center"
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

        <div className="no-scrollbar flex min-w-0 flex-1 items-center overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {selectionMode === 'node' ? (
            <ToolbarGroup>
              <ToolbarButton
                aria-label="Move block up"
                disabled={!blockControls.canMoveUp}
                tooltip="Move block up"
                onClick={() => moveCurrentBlock(editor, 'previous', 'Moved up')}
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
                disabled={!nodeActions?.canDuplicate}
                tooltip="Duplicate block"
                onClick={() => {
                  const at = readMobileBlockActions(editor)?.selection;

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
                disabled={!nodeActions?.canRemove}
                tooltip="Delete block"
                onClick={() => {
                  const actions = readMobileBlockActions(editor);

                  if (actions?.selection) {
                    editor.update.nodes.remove({ at: actions.selection });
                  }
                }}
              >
                <Trash2Icon />
              </ToolbarButton>
            </ToolbarGroup>
          ) : selectionMode === 'format' ? (
            <>
              {aiInstalled && (
                <ToolbarGroup>
                  <AIToolbarButton
                    className="h-7 gap-1.5 px-2 text-[13px] font-medium text-foreground [&_svg]:text-current dark:[&_svg]:text-current"
                    tooltip="Ask AI"
                  />
                </ToolbarGroup>
              )}

              <CollaborationToolbarGroup />

              <InlineMarkToolbarGroups />

              <ToolbarGroup>
                <TurnIntoToolbarButton />
              </ToolbarGroup>

              <FloatingMoreToolbarButton />
            </>
          ) : (
            <>
              <ToolbarGroup>
                <TurnIntoToolbarButton />
              </ToolbarGroup>

              {aiInstalled && (
                <ToolbarGroup>
                  <AIToolbarButton
                    className="h-7 gap-1.5 px-2 text-[13px] font-medium text-foreground [&_svg]:text-current dark:[&_svg]:text-current"
                    tooltip="Ask AI"
                  />
                </ToolbarGroup>
              )}

              <ToolbarGroup>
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

              <ToolbarGroup>
                <OutdentToolbarButton />
                <MobileIndentButton />
              </ToolbarGroup>

              <ToolbarGroup>
                <UndoToolbarButton />
                <RedoToolbarButton />
              </ToolbarGroup>

              <InlineMarkToolbarGroups />

              <CollaborationToolbarGroup />

              <FloatingMoreToolbarButton />
            </>
          )}
        </div>

        <div className="ms-1 flex shrink-0 items-center gap-0.5 border-s border-border/60 ps-1">
          <ToolbarButton
            aria-expanded={actionsOpen}
            aria-haspopup="dialog"
            aria-label="Block actions"
            disabled={!blockControls.hasBlock}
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

function FloatingMoreToolbarButton() {
  const editor = useEditor();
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
          className={`${MENU_CONTENT} flex min-w-[200px] flex-col`}
          data-editor-keep-selection-visible=""
          sideOffset={6}
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
        >
          {installed.formatting && (
            <DropdownMenuItem
              aria-keyshortcuts={clear?.ariaKeyShortcuts}
              onSelect={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(FormattingPlugin).update.clear();
                editor.api.dom.focus();
              }}
            >
              <RemoveFormattingIcon />
              Clear formatting
              {clear && (
                <DropdownMenuShortcut aria-hidden="true">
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
                    onSelect={() => {
                      if (editor.read.view.isReadOnly()) return;

                      editor.plugin(ScriptPlugin).update.toggle('sup');
                    }}
                  >
                    <SuperscriptIcon />
                    Superscript
                    <MarkState
                      active={marks.script === 'sup'}
                      shortcut={superscript?.label}
                    />
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    aria-keyshortcuts={subscript?.ariaKeyShortcuts}
                    onSelect={() => {
                      if (editor.read.view.isReadOnly()) return;

                      editor.plugin(ScriptPlugin).update.toggle('sub');
                    }}
                  >
                    <SubscriptIcon />
                    Subscript
                    <MarkState
                      active={marks.script === 'sub'}
                      shortcut={subscript?.label}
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
        <DropdownMenuShortcut aria-hidden="true" className="ms-0">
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
