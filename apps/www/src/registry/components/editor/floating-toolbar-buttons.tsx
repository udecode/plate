'use client';

import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownToLineIcon,
  ArrowLeftToLineIcon,
  ArrowRightToLineIcon,
  ArrowUpToLineIcon,
  AtSignIcon,
  BaselineIcon,
  BoldIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  ImageIcon,
  ItalicIcon,
  KeyboardIcon,
  Link2Icon,
  LockIcon,
  LockOpenIcon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  PencilLineIcon,
  PlusIcon,
  RemoveFormattingIcon,
  ScissorsIcon,
  SmilePlusIcon,
  StrikethroughIcon,
  SubscriptIcon,
  SuperscriptIcon,
  Trash2Icon,
  UnderlineIcon,
} from 'lucide-react';
import {
  BoldPlugin,
  CodePlugin,
  definePlugin,
  elementOf,
  type ElementNode,
  ends,
  formattingClear,
  FormattingPlugin,
  hasPlugin,
  indentDecrease,
  indentIncrease,
  IndentPlugin,
  insertBlocks,
  insertText,
  isCollapsed,
  isElementNode,
  ItalicPlugin,
  kbdIsActive,
  KbdPlugin,
  kbdToggle,
  MentionPlugin,
  move,
  type NodeKey,
  pluginShortcuts,
  point,
  rangeOf,
  removeNode,
  scriptIsActive,
  ScriptPlugin,
  scriptToggle,
  select,
  type Selection,
  selectionOf,
  span,
  StrikethroughPlugin,
  textAlignClear,
  TextAlignPlugin,
  textAlignSet,
  textOf,
  type Transaction,
  UnderlinePlugin,
  widthOf,
} from 'platejs';
import { aiOpen, AIPlugin } from 'platejs/ai/react';
import { authoredSetView, authoredView } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { commentsSetActive, commentsCreateThread } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  DndPlugin,
  dndBlockActions,
  dndBlockSelection,
  dndInsertBlockBelow,
} from 'platejs/dnd';
import { blurEditor, focusEditor } from 'platejs/dom';
import {
  LockPlugin,
  containsLocked,
  isLocked as plateIsLocked,
  isOwnLocked,
  lockNodes,
  unlockNodes,
} from 'platejs/lock';
import { ImagePlugin } from 'platejs/media';
import {
  slotView,
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
  useSelectionFragmentProp,
} from 'platejs/react';
import {
  UploadPlugin,
  type UploadPluginState,
  uploadSubmit,
} from 'platejs/upload';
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
import {
  useCoarsePointer,
  useKeyboardToolbarMenuSide,
} from '@/registry/components/editor/toolbar-overlay';
import { useHorizontalScrollFades } from '@/registry/hooks/use-horizontal-scroll-fades';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

import { AIToolbarButton } from './ai-toolbar-button';
import {
  BlockMenuFooter,
  copyBlockLink,
  formatBlockTypeLabel,
  readMenuBlocks,
} from './block-meta';
import { createCommentValue } from './comment';
import { CommentToolbarButton } from './comment-toolbar-button';
import { useEditorActionGuard } from './editor-action-guard';
import { InlineEquationToolbarButton } from './equation-toolbar-button';
import {
  FloatingToolbar,
  hasTableCellSelection,
  useIsKeyboardToolbar,
} from './floating-toolbar';
import { TextColorToolbarButton } from './font-color-toolbar-button';
import { RedoToolbarButton, UndoToolbarButton } from './history-toolbar-button';
import { InsertBlockSheet } from './insert-toolbar-button';
import { LinkToolbarButton } from './link-toolbar-button';
import { MarkToolbarButton } from './mark-toolbar-button';
import {
  MediaUrlAlertDialog,
  MediaUrlPlugin,
  openMediaUrlDialog,
  useLocalMediaUrlDialog,
} from './media-url-dialog';
import { PlateAiIcon } from './plate-ai-icon';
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

type NodeSelection = Extract<Selection, { kind: 'node' }>;

const readPrimaryEntry = (
  editor: Editor
): readonly [ElementNode, NodeKey] | null => {
  const entry = readMenuBlocks(editor)[0];

  return entry && isElementNode(entry[0]) ? entry : null;
};

const readBlockSelection = (editor: Editor): NodeSelection | null => {
  const entry = readPrimaryEntry(editor);

  if (!entry) return null;
  if (hasPlugin(editor, DndPlugin)) {
    return dndBlockSelection(editor, entry[1]);
  }

  return { kind: 'node', keys: [entry[1]], mode: 'block' };
};

const siblingMoveTarget = (
  editor: Editor,
  keys: readonly NodeKey[],
  to: 'next' | 'previous'
) => {
  const edgeKey = to === 'previous' ? keys[0] : keys.at(-1);
  if (!edgeKey) return null;
  const blk = elementOf(editor, edgeKey);
  if (!blk) return null;
  const chain = editor.doc.resolve(point(blk.at, blk.root));
  const parentEntry = chain.at(-1);
  const parentBlock = parentEntry ? elementOf(editor, parentEntry.key) : null;
  const siblings = parentBlock
    ? parentBlock.node.children
    : editor.doc.toJSON().children;
  let pos = parentBlock ? parentBlock.at + 1 : 0;
  const positions: Array<{ start: number; end: number }> = [];
  for (const child of siblings) {
    const w = widthOf(editor.state, child);
    positions.push({ end: pos + w, start: pos });
    pos += w;
  }
  const idx = positions.findIndex((p) => p.start === blk.at);
  if (idx === -1) return null;
  if (to === 'previous') {
    const prev = positions[idx - 1];
    return prev ? point(prev.start, blk.root) : null;
  }
  const next = positions[idx + 1];
  return next ? point(next.end, blk.root) : null;
};

const canMoveBlocks = (
  editor: Editor,
  keys: readonly NodeKey[],
  to: 'next' | 'previous'
): boolean => {
  const target = siblingMoveTarget(editor, keys, to);
  if (!target) return false;
  return editor.can((tx) => {
    for (const key of keys) {
      move(tx, key, target);
    }
  });
};

const duplicateBlocks = (tx: Transaction, keys: readonly NodeKey[]) => {
  const lastKey = keys.at(-1);
  if (!lastKey) return;
  const nodes = keys.flatMap((key) => {
    const blk = elementOf(tx, key);
    return blk ? [blk.node] : [];
  });
  if (nodes.length > 0) {
    insertBlocks(tx, nodes, lastKey, 'after');
  }
};

const removeBlocks = (tx: Transaction, keys: readonly NodeKey[]) => {
  for (const key of [...keys].reverse()) {
    removeNode(tx, key);
  }
};

const collapseToEnd = (tx: Transaction) => {
  const range = rangeOf(tx.state.selection);
  if (!range) return;
  const { to, root } = ends(range);
  select(tx, point(to, root));
};

type MobileBlockActionsSnapshot = Readonly<{
  canDuplicate: boolean;
  canMoveDown: boolean;
  canMoveUp: boolean;
  canRemove: boolean;
  element: ElementNode;
  key: NodeKey;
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
  const first = blocks[0];

  if (!first || !isElementNode(first[0])) return null;
  const [primary, primaryKey] = first;
  const label =
    blocks.length > 1
      ? `${blocks.length} blocks`
      : formatBlockTypeLabel(primary);

  if (hasPlugin(editor, DndPlugin)) {
    const actions = dndBlockActions(editor, primaryKey);

    return {
      canDuplicate: actions.canDuplicate,
      canMoveDown: actions.canMoveDown,
      canMoveUp: actions.canMoveUp,
      canRemove: actions.canRemove,
      element: primary,
      key: primaryKey,
      keys: actions.keys,
      label,
      lockInstalled: hasPlugin(editor, LockPlugin),
      lockState: actions.lockState,
      selection: actions.selection,
    };
  }

  const keys = blocks.map(([, key]) => key);
  const selection = readBlockSelection(editor);
  const locked = hasPlugin(editor, LockPlugin) && containsLocked(editor, keys);
  const lockState: 'inherited' | 'none' | 'own' =
    !hasPlugin(editor, LockPlugin) || keys.length === 0
      ? 'none'
      : keys.every((key) => plateIsLocked(editor, key))
        ? keys.some((key) => isOwnLocked(editor, key))
          ? 'own'
          : 'inherited'
        : 'none';

  return {
    canDuplicate: Boolean(selection),
    canMoveDown: !locked && canMoveBlocks(editor, keys, 'next'),
    canMoveUp: !locked && canMoveBlocks(editor, keys, 'previous'),
    canRemove: !locked && Boolean(selection),
    element: primary,
    key: primaryKey,
    keys,
    label,
    lockInstalled: hasPlugin(editor, LockPlugin),
    lockState,
    selection,
  };
};

const moveCurrentBlock = (
  editor: Editor,
  to: 'next' | 'previous',
  _announce: string
) => {
  if (editor.readOnly) return;

  const keys = readMenuBlocks(editor).map(([, key]) => key);
  const target = siblingMoveTarget(editor, keys, to);

  if (keys.length === 0 || !target) return;

  editor.update((tx) => {
    for (const key of keys) {
      move(tx, key, target);
    }
  });
};

const insertBlockAfterElement = (editor: Editor, key: NodeKey) => {
  if (editor.readOnly) return;
  if (hasPlugin(editor, DndPlugin)) {
    dndInsertBlockBelow(editor, key);

    return;
  }

  editor.update((tx) => {
    const blk = elementOf(tx, key);
    if (!blk) return;
    insertBlocks(tx, [{ children: [{ text: '' }], type: 'p' }], key, 'after');
    select(tx, point(blk.at + widthOf(tx.state, blk.node) + 1, blk.root));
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
  if (!hasPlugin(editor, IndentPlugin)) return null;

  const label = direction === 'in' ? 'Indent' : 'Outdent';

  return (
    <ToolbarButton
      aria-label={label}
      disabled={readOnly}
      tooltip={label}
      onClick={() => {
        if (editor.readOnly) return;

        if (direction === 'in') indentIncrease(editor);
        else indentDecrease(editor);
        focusEditor(editor);
      }}
    >
      {direction === 'in' ? (
        <ArrowRightToLineIcon className="[&:dir(rtl)]:-scale-x-100" />
      ) : (
        <ArrowLeftToLineIcon className="[&:dir(rtl)]:-scale-x-100" />
      )}
    </ToolbarButton>
  );
}

function MobileMentionToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const installed = useEditorSelector(
    (current) => hasPlugin(current, MentionPlugin),
    { dependsOn: 'configuration' }
  );

  if (!installed) return null;

  return (
    <ToolbarButton
      aria-label="Mention"
      disabled={readOnly}
      tooltip="Mention"
      onClick={() => {
        if (editor.readOnly) return;

        const range = rangeOf(selectionOf(editor));
        let needsLeadingSpace = false;

        if (range && isCollapsed(range) && range.focus.pos > 0) {
          const prev = textOf(
            editor,
            span(range.focus.pos - 1, range.focus.pos, ends(range).root)
          );
          needsLeadingSpace = prev !== '' && !/[\s"']/.test(prev);
        }

        focusEditor(editor);
        editor.update((tx) => {
          insertText(tx, needsLeadingSpace ? ' @' : '@');
        });
      }}
    >
      <AtSignIcon />
    </ToolbarButton>
  );
}

const toImagePickerAccept = (accept: readonly string[] | null) => {
  if (!accept || accept.length === 0) return 'image/*';

  return accept.map((token) => token.trim()).join(',');
};

function MobileImageToolbarButton() {
  const installed = useEditorSelector(
    (current) => ({
      image: hasPlugin(current, ImagePlugin),
      upload: hasPlugin(current, UploadPlugin),
    }),
    {
      dependsOn: 'configuration',
      equalityFn: (a, b) => a.image === b.image && a.upload === b.upload,
    }
  );

  if (!installed.image) return null;

  if (installed.upload) {
    return <UploadEnabledMobileImageToolbarButton />;
  }

  return <MobileImageToolbarButtonView accept={null} />;
}

function UploadEnabledMobileImageToolbarButton() {
  const accept = usePluginStore(
    UploadPlugin,
    (state) => (state as UploadPluginState).accept?.('image') ?? null
  );

  return <MobileImageToolbarButtonView accept={accept} />;
}

function MobileImageToolbarButtonView({
  accept,
}: {
  accept: readonly string[] | null;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const canUpload = !readOnly && accept !== null;
  const mediaUrlInstalled = hasPlugin(editor, MediaUrlPlugin);
  const localUrlDialog = useLocalMediaUrlDialog();

  return (
    <>
      {canUpload && (
        <input
          ref={fileInputRef}
          accept={toImagePickerAccept(accept)}
          aria-hidden="true"
          className="hidden"
          multiple
          tabIndex={-1}
          type="file"
          onChange={(event) => {
            const files = event.target.files
              ? Array.from(event.target.files)
              : [];

            event.target.value = '';
            if (files.length === 0) return;
            if (!hasPlugin(editor, UploadPlugin)) return;

            uploadSubmit(editor, files, { kind: 'image' });
          }}
        />
      )}
      <ToolbarButton
        aria-label="Insert image"
        disabled={readOnly}
        tooltip="Insert image"
        onClick={() => {
          if (editor.readOnly) return;

          if (canUpload && fileInputRef.current) {
            fileInputRef.current.click();

            return;
          }
          if (hasPlugin(editor, MediaUrlPlugin)) {
            openMediaUrlDialog(editor, ImagePlugin, { select: true });
          } else {
            localUrlDialog.open(ImagePlugin, { select: true });
          }
        }}
      >
        <ImageIcon />
      </ToolbarButton>
      {!mediaUrlInstalled && localUrlDialog.props.open ? (
        <MediaUrlAlertDialog {...localUrlDialog.props} />
      ) : null}
    </>
  );
}

function MobileReactionToolbarButton({ side }: { side: 'bottom' | 'top' }) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const [open, setOpen] = React.useState(false);
  const commentsInstalled = useEditorSelector(
    (current) => hasPlugin(current, CommentsPlugin),
    { dependsOn: 'configuration' }
  );
  const expanded = useEditorSelector(
    (current) => {
      const range = rangeOf(selectionOf(current));

      return !!range && !isCollapsed(range);
    },
    { dependsOn: 'selection' }
  );
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');

  if (!commentsInstalled || (syncReadOnly && !guard)) return null;

  const react = async (emoji: string) => {
    if (guard && !guard('comment')) return;
    if (syncReadOnly) return;

    const range = rangeOf(selectionOf(editor));
    if (!range || isCollapsed(range) || !hasPlugin(editor, CommentsPlugin)) {
      return;
    }

    const result = await commentsCreateThread(editor, {
      body: createCommentValue(emoji),
      excerpt: textOf(editor, range),
      target: { range, type: 'range' },
    });

    if (result.status === 'applied') {
      commentsSetActive(editor, [result.value]);
    }
  };

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger>
        <ToolbarButton
          aria-label="React"
          disabled={!expanded}
          pressed={open}
          tooltip="React"
        >
          <SmilePlusIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className={`${MENU_CONTENT} flex gap-0.5 p-1`}
        data-slot="reaction-menu"
        side={side}
        sideOffset={6}
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        {REACTIONS.map((emoji) => (
          <DropdownMenuItem
            key={emoji}
            aria-label={`React with ${emoji}`}
            className="size-9 justify-center rounded-md p-0 text-base"
            disabled={!expanded}
            onSelect={() => {
              void react(emoji);
            }}
          >
            {emoji}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MobileMoreMenuContent({ side }: { side: 'bottom' | 'top' }) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const snapshot = useEditorSelector(readMobileBlockActions, {
    dependsOn: ['document', 'selection', 'document'],
  });
  const installed = useEditorSelector(
    (current) => ({
      ai: hasPlugin(current, AIPlugin),
      align: hasPlugin(current, TextAlignPlugin),
      authored: hasPlugin(current, AuthoredReactPlugin),
      formatting: hasPlugin(current, FormattingPlugin),
      kbd: hasPlugin(current, KbdPlugin),
      script: hasPlugin(current, ScriptPlugin),
    }),
    {
      dependsOn: 'configuration',
      equalityFn: (a, b) =>
        a.ai === b.ai &&
        a.align === b.align &&
        a.authored === b.authored &&
        a.formatting === b.formatting &&
        a.kbd === b.kbd &&
        a.script === b.script,
    }
  );
  const marks = useEditorSelector(
    (current) => ({
      kbd: hasPlugin(current, KbdPlugin) && kbdIsActive(current),
      script: hasPlugin(current, ScriptPlugin)
        ? scriptIsActive(current, 'sup')
          ? 'sup'
          : scriptIsActive(current, 'sub')
            ? 'sub'
            : null
        : null,
    }),
    {
      dependsOn: ['document', 'selection', 'marks'],
      equalityFn: (a, b) => a.kbd === b.kbd && a.script === b.script,
    }
  );
  const authoredState = useEditorSelector(
    (current) => {
      if (!hasPlugin(current, AuthoredReactPlugin)) return null;
      const view = authoredView(current);
      const viewing = current.readOnly;

      return {
        available: !viewing && 'intent' in view,
        proposing: 'intent' in view && view.intent === 'propose',
      };
    },
    {
      equalityFn: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.available === b.available &&
          a.proposing === b.proposing),
    }
  );
  const align = useSelectionFragmentProp({
    getProp: (node) =>
      isElementNode(node) ? (node.textAlign ?? 'default') : undefined,
  });
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');
  const syncSuggestOnly = syncApi !== null && syncStatus.access === 'suggest';
  const showSuggest =
    installed.authored && authoredState?.available && !syncReadOnly;
  const lockedSuggest = Boolean(syncSuggestOnly && authoredState?.proposing);

  const setLocked = (locked: boolean) => {
    if (!snapshot || editor.readOnly) return;

    editor.update((tx) => {
      for (const key of snapshot.keys) {
        if (locked) lockNodes(tx, { at: key });
        else unlockNodes(tx, { at: key });
      }
    });
  };

  const hasBlockActions = Boolean(snapshot);
  const hasFormattingItems =
    installed.formatting ||
    installed.kbd ||
    installed.script ||
    installed.align ||
    showSuggest;

  return (
    <DropdownMenuContent
      align="end"
      className={`${MENU_CONTENT} flex max-h-[min(var(--available-height,320px),var(--keyboard-toolbar-menu-max-height,50dvh))] min-w-[210px] flex-col overflow-y-auto`}
      data-slot="mobile-more-menu"
      side={side}
      sideOffset={6}
      onFinalFocus={(event) => {
        event.preventDefault();
        focusEditor(editor);
      }}
    >
      {installed.ai && (
        <>
          <DropdownMenuItem
            className="whitespace-nowrap"
            onSelect={() => {
              if (guard && !guard('ai')) return;
              if (editor.readOnly) return;

              aiOpen(editor);
            }}
          >
            <PlateAiIcon className="size-4" />
            Ask AI
          </DropdownMenuItem>
          {(hasBlockActions || hasFormattingItems) && <DropdownMenuSeparator />}
        </>
      )}

      {snapshot && (
        <DropdownMenuGroup>
          <DropdownMenuItem
            className="whitespace-nowrap"
            disabled={!snapshot.canDuplicate}
            onSelect={() => {
              if (editor.readOnly) return;

              const at = snapshot.selection;

              if (at) {
                editor.update((tx) => {
                  duplicateBlocks(tx, at.keys);
                });
              }
            }}
          >
            <CopyIcon />
            Duplicate
          </DropdownMenuItem>
          <DropdownMenuItem
            className="whitespace-nowrap"
            onSelect={() => {
              void copyBlockLink(editor, snapshot.element);
            }}
          >
            <Link2Icon />
            Copy link to block
          </DropdownMenuItem>
          <DropdownMenuItem
            className="whitespace-nowrap"
            onSelect={() => {
              insertBlockAfterElement(editor, snapshot.key);
              focusEditor(editor);
            }}
          >
            <PlusIcon />
            Insert below
          </DropdownMenuItem>
          <DropdownMenuItem
            className="whitespace-nowrap"
            disabled={!snapshot.canRemove}
            onSelect={() => {
              if (editor.readOnly) return;

              const text = snapshot.keys
                .map((key) => textOf(editor, key))
                .join('\n');
              void globalThis.navigator?.clipboard?.writeText(text);
              editor.update((tx) => {
                removeBlocks(tx, snapshot.keys);
              });
            }}
          >
            <ScissorsIcon />
            Cut
          </DropdownMenuItem>
          {snapshot.lockInstalled &&
            (snapshot.lockState === 'own' ? (
              <DropdownMenuItem
                className="whitespace-nowrap"
                onSelect={() => setLocked(false)}
              >
                <LockOpenIcon />
                Unlock block
              </DropdownMenuItem>
            ) : snapshot.lockState === 'inherited' ? (
              <DropdownMenuItem className="whitespace-nowrap" disabled>
                <LockIcon />
                Locked by parent
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                className="whitespace-nowrap"
                onSelect={() => setLocked(true)}
              >
                <LockIcon />
                Lock block
              </DropdownMenuItem>
            ))}
        </DropdownMenuGroup>
      )}

      {hasFormattingItems && (
        <>
          {hasBlockActions && <DropdownMenuSeparator />}
          {installed.formatting && (
            <DropdownMenuItem
              className="whitespace-nowrap"
              onSelect={() => {
                if (editor.readOnly) return;

                formattingClear(editor);
                focusEditor(editor);
              }}
            >
              <RemoveFormattingIcon />
              Clear formatting
            </DropdownMenuItem>
          )}
          {showSuggest && (
            <DropdownMenuItem
              className="whitespace-nowrap"
              disabled={lockedSuggest}
              onSelect={() => {
                if (lockedSuggest || (guard && !guard('suggestion'))) return;
                authoredSetView(editor, {
                  intent: authoredState?.proposing ? 'edit' : 'propose',
                });
              }}
            >
              <PencilLineIcon />
              {authoredState?.proposing
                ? 'Turn off suggesting'
                : 'Suggest edits'}
              {authoredState?.proposing && <CheckIcon className="ms-auto" />}
            </DropdownMenuItem>
          )}
          {installed.kbd && (
            <DropdownMenuItem
              className="whitespace-nowrap"
              onSelect={() => {
                if (editor.readOnly) return;

                editor.update((tx) => {
                  kbdToggle(tx);
                  collapseToEnd(tx);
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
                className="whitespace-nowrap"
                onSelect={() => {
                  if (editor.readOnly) return;

                  scriptToggle(editor, 'sup');
                }}
              >
                <SuperscriptIcon />
                Superscript
                <MarkState
                  active={marks.script === 'sup'}
                  shortcut={undefined}
                />
              </DropdownMenuItem>
              <DropdownMenuItem
                className="whitespace-nowrap"
                onSelect={() => {
                  if (editor.readOnly) return;

                  scriptToggle(editor, 'sub');
                }}
              >
                <SubscriptIcon />
                Subscript
                <MarkState
                  active={marks.script === 'sub'}
                  shortcut={undefined}
                />
              </DropdownMenuItem>
            </>
          )}
          {installed.align && (
            <DropdownMenuGroup aria-label="Align">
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
                        if (editor.readOnly) return;
                        if (active) textAlignClear(editor);
                        else textAlignSet(editor, item.value);
                      }}
                    >
                      {item.icon}
                    </DropdownMenuItem>
                  );
                })}
              </div>
            </DropdownMenuGroup>
          )}
        </>
      )}

      {snapshot && (
        <div className="mt-1 border-t border-border/60 pt-1 [&_[data-slot=block-menu-footer]]:mx-0 [&_[data-slot=block-menu-footer]]:mt-0 [&_[data-slot=block-menu-footer]]:border-t-0">
          <BlockMenuFooter />
        </div>
      )}
    </DropdownMenuContent>
  );
}

function MobileMoreToolbarButton({
  hasBlock,
  side,
}: {
  hasBlock: boolean;
  side: 'bottom' | 'top';
}) {
  const [open, setOpen] = React.useState(false);

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger>
        <ToolbarButton
          aria-label="More"
          className="w-auto gap-1 px-2.5 text-[13px] font-normal"
          disabled={!hasBlock}
          isDropdown
          pressed={open}
          tooltip="More"
        >
          More
        </ToolbarButton>
      </DropdownMenuTrigger>
      {open ? <MobileMoreMenuContent side={side} /> : null}
    </DropdownMenu>
  );
}

function MobileKeyboardToolbarButtons() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const menuSide = useKeyboardToolbarMenuSide();
  const [insertOpen, setInsertOpen] = React.useState(false);
  const [scrollElement, setScrollElement] =
    React.useState<HTMLDivElement | null>(null);
  const scrollFades = useHorizontalScrollFades(scrollElement);
  const selectionState = useEditorSelector(
    (current) => {
      const sel = selectionOf(current);

      if (
        sel?.kind === 'node' &&
        sel.keys.length > 0 &&
        !hasTableCellSelection(current) &&
        !(
          sel.keys.length > 1 &&
          sel.keys.every((k) => {
            const type = elementOf(current, k)?.node.type;
            return (
              type === 'td' ||
              type === 'th' ||
              type === 'tableCell' ||
              type === 'tableHeaderCell' ||
              type === 'table_cell' ||
              type === 'table_header_cell'
            );
          })
        )
      ) {
        const primaryKey = sel.keys[0] ?? null;

        return {
          hasBlock: primaryKey !== null,
          mode: 'node' as const,
          primaryKey,
          selectionKey: sel.keys.join(','),
        };
      }

      const range = rangeOf(sel);
      const primary = readPrimaryEntry(current);
      const primaryKey = primary ? primary[1] : null;

      return {
        hasBlock: primaryKey !== null,
        mode:
          range && !isCollapsed(range)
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
  const blockControlsMeta = useEditorSelector(
    (current) => {
      if (readOnly || !primaryKey || !selectionKey) {
        return {
          hasNext: false,
          hasPrev: false,
          isLocked: false,
          keysSig: '',
        };
      }

      const keys = readMenuBlocks(current).map(([, key]) => key);
      const isLocked =
        keys.length > 0 &&
        hasPlugin(current, LockPlugin) &&
        containsLocked(current, keys);
      const hasPrev =
        !isLocked && siblingMoveTarget(current, keys, 'previous') !== null;
      const hasNext =
        !isLocked && siblingMoveTarget(current, keys, 'next') !== null;

      return {
        hasNext,
        hasPrev,
        isLocked,
        keysSig: keys.join(','),
      };
    },
    {
      dependsOn: ['document', 'selection'],
      equalityFn: (a, b) =>
        a.isLocked === b.isLocked &&
        a.keysSig === b.keysSig &&
        a.hasPrev === b.hasPrev &&
        a.hasNext === b.hasNext,
    }
  );
  const blockControls = React.useMemo(() => {
    if (readOnly || !blockControlsMeta.keysSig || blockControlsMeta.isLocked) {
      return {
        canMoveDown: false,
        canMoveUp: false,
        isLocked: blockControlsMeta.isLocked,
      };
    }
    const keys = blockControlsMeta.keysSig.split(',') as NodeKey[];
    return {
      canMoveDown:
        blockControlsMeta.hasNext && canMoveBlocks(editor, keys, 'next'),
      canMoveUp:
        blockControlsMeta.hasPrev && canMoveBlocks(editor, keys, 'previous'),
      isLocked: false,
    };
  }, [blockControlsMeta, editor, readOnly]);

  if (readOnly) {
    return <CollaborationToolbarGroup />;
  }

  return (
    <>
      <div
        className="flex w-full min-w-0 items-center [&_[data-slot=toolbar-group-separator]]:mx-0 [&_[data-slot=toolbar-group-separator]]:h-6 [&_[data-slot=toolbar-group-separator]]:bg-border/60 [&_button]:h-10 [&_button]:min-h-10 [&_button]:min-w-10"
        data-mobile-toolbar-mode={selectionMode}
      >
        {selectionMode !== 'format' && (
          <div className="flex shrink-0 items-center border-e border-border/60">
            <ToolbarButton
              aria-expanded={insertOpen}
              aria-haspopup="dialog"
              aria-label="Insert block"
              className="w-auto gap-0.5 px-2"
              isDropdown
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
            className="no-scrollbar flex min-w-0 flex-1 touch-pan-x [scrollbar-width:none] items-center overflow-x-auto overscroll-none whitespace-nowrap [&::-webkit-scrollbar]:hidden"
          >
            {selectionMode === 'node' ? (
              <>
                <ToolbarGroup className="items-center">
                  <ToolbarButton
                    aria-label="Move block up"
                    disabled={!blockControls.canMoveUp}
                    tooltip="Move block up"
                    onClick={() =>
                      moveCurrentBlock(editor, 'previous', 'Moved up')
                    }
                  >
                    <ArrowUpToLineIcon />
                  </ToolbarButton>
                  <ToolbarButton
                    aria-label="Move block down"
                    disabled={!blockControls.canMoveDown}
                    tooltip="Move block down"
                    onClick={() =>
                      moveCurrentBlock(editor, 'next', 'Moved down')
                    }
                  >
                    <ArrowDownToLineIcon />
                  </ToolbarButton>
                  <ToolbarButton
                    aria-label="Duplicate block"
                    disabled={!hasBlock}
                    tooltip="Duplicate block"
                    onClick={() => {
                      const at = readBlockSelection(editor);

                      if (at) {
                        editor.update((tx) => {
                          duplicateBlocks(tx, at.keys);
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
                        editor.update((tx) => {
                          removeBlocks(tx, at.keys);
                        });
                      }
                    }}
                  >
                    <Trash2Icon />
                  </ToolbarButton>
                </ToolbarGroup>
                <ToolbarGroup className="items-center">
                  <MobileMoreToolbarButton
                    hasBlock={hasBlock}
                    side={menuSide}
                  />
                </ToolbarGroup>
              </>
            ) : selectionMode === 'format' ? (
              <>
                <ToolbarGroup className="items-center">
                  <CommentToolbarButton />
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MobileReactionToolbarButton side={menuSide} />
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MarkToolbarButton plugin={BoldPlugin} tooltip="Bold">
                    <BoldIcon />
                  </MarkToolbarButton>
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MarkToolbarButton plugin={ItalicPlugin} tooltip="Italic">
                    <ItalicIcon />
                  </MarkToolbarButton>
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MarkToolbarButton
                    plugin={UnderlinePlugin}
                    tooltip="Underline"
                  >
                    <UnderlineIcon />
                  </MarkToolbarButton>
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MarkToolbarButton
                    plugin={StrikethroughPlugin}
                    tooltip="Strikethrough"
                  >
                    <StrikethroughIcon />
                  </MarkToolbarButton>
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MobileIndentToolbarButton direction="out" />
                  <MobileIndentToolbarButton direction="in" />
                  <MarkToolbarButton
                    className="w-auto px-2.5 text-[13px] font-normal"
                    plugin={CodePlugin}
                    tooltip="Code"
                  >
                    Code
                  </MarkToolbarButton>
                  <LinkToolbarButton className="w-auto px-2.5 text-[13px] font-normal">
                    <span className="underline underline-offset-2">Link</span>
                  </LinkToolbarButton>
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <InlineEquationToolbarButton />
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <TextColorToolbarButton
                    className="w-auto px-2.5 text-[13px] font-normal"
                    isDropdown={false}
                    side={menuSide}
                  >
                    Color
                  </TextColorToolbarButton>
                </ToolbarGroup>
              </>
            ) : (
              <>
                <ToolbarGroup className="items-center">
                  <TurnIntoToolbarButton label="Turn into" side={menuSide} />
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MobileMentionToolbarButton />
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <CommentToolbarButton />
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MobileImageToolbarButton />
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <ToolbarButton
                    aria-label="Delete block"
                    disabled={!hasBlock || blockControls.isLocked}
                    tooltip="Delete block"
                    onClick={() => {
                      const at = readBlockSelection(editor);

                      if (at) {
                        editor.update((tx) => {
                          removeBlocks(tx, at.keys);
                        });
                      }
                    }}
                  >
                    <Trash2Icon />
                  </ToolbarButton>
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MobileIndentToolbarButton direction="out" />
                  <MobileIndentToolbarButton direction="in" />
                  <ToolbarButton
                    aria-label="Move block up"
                    disabled={!blockControls.canMoveUp}
                    tooltip="Move block up"
                    onClick={() => {
                      moveCurrentBlock(editor, 'previous', 'Moved up');
                      focusEditor(editor);
                    }}
                  >
                    <ArrowUpToLineIcon />
                  </ToolbarButton>
                  <ToolbarButton
                    aria-label="Move block down"
                    disabled={!blockControls.canMoveDown}
                    tooltip="Move block down"
                    onClick={() => {
                      moveCurrentBlock(editor, 'next', 'Moved down');
                      focusEditor(editor);
                    }}
                  >
                    <ArrowDownToLineIcon />
                  </ToolbarButton>
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <UndoToolbarButton />
                  <RedoToolbarButton />
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <TextColorToolbarButton
                    className="w-auto gap-1 px-2.5 text-[13px] font-normal"
                    side={menuSide}
                  >
                    Color
                  </TextColorToolbarButton>
                </ToolbarGroup>

                <ToolbarGroup className="items-center">
                  <MobileMoreToolbarButton
                    hasBlock={hasBlock}
                    side={menuSide}
                  />
                </ToolbarGroup>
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

        {selectionMode !== 'node' && (
          <div className="flex shrink-0 items-center border-s border-border/60">
            <ToolbarButton
              aria-label="Dismiss keyboard"
              tooltip="Dismiss keyboard"
              onClick={() => {
                blurEditor(editor);
              }}
            >
              <KeyboardIcon />
            </ToolbarButton>
          </div>
        )}
      </div>

      <InsertBlockSheet open={insertOpen} onOpenChange={setInsertOpen} />
    </>
  );
}

/** One row of selection actions: AI, block type, marks, inserts, collaboration, and an overflow menu. */
export function FloatingToolbarButtons() {
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const readOnly = useEditorReadOnly();
  const aiInstalled = useEditorSelector(
    (current) => hasPlugin(current, AIPlugin),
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
  const isCoarsePointer = useCoarsePointer();
  const showShortcuts = !isKeyboardToolbar && !isCoarsePointer;
  const guard = useEditorActionGuard();
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const [open, setOpen] = React.useState(false);
  const formatShortcut = useFormatShortcut();
  const installed = useEditorSelector(
    (current) => ({
      align: hasPlugin(current, TextAlignPlugin),
      comments: hasPlugin(current, CommentsPlugin),
      formatting: hasPlugin(current, FormattingPlugin),
      kbd: hasPlugin(current, KbdPlugin),
      script: hasPlugin(current, ScriptPlugin),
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
      const range = rangeOf(selectionOf(current));

      return !!range && !isCollapsed(range);
    },
    { dependsOn: 'selection' }
  );
  const marks = useEditorSelector(
    (current) => ({
      kbd: hasPlugin(current, KbdPlugin) && kbdIsActive(current),
      script: hasPlugin(current, ScriptPlugin)
        ? scriptIsActive(current, 'sup')
          ? 'sup'
          : scriptIsActive(current, 'sub')
            ? 'sub'
            : null
        : null,
    }),
    {
      dependsOn: ['document', 'selection', 'marks'],
      equalityFn: (a, b) => a.kbd === b.kbd && a.script === b.script,
    }
  );
  const align = useSelectionFragmentProp({
    getProp: (node) =>
      isElementNode(node) ? (node.textAlign ?? 'default') : undefined,
  });
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');
  const reactions = installed.comments && !syncReadOnly;
  const clear = formatShortcut(
    installed.formatting
      ? pluginShortcuts(editor, FormattingPlugin).find(
          (shortcut) => shortcut.name === 'clear'
        )?.keys
      : undefined
  );
  const superscript = formatShortcut(
    installed.script
      ? pluginShortcuts(editor, ScriptPlugin).find(
          (shortcut) => shortcut.name === 'superscript'
        )?.keys
      : undefined
  );
  const subscript = formatShortcut(
    installed.script
      ? pluginShortcuts(editor, ScriptPlugin).find(
          (shortcut) => shortcut.name === 'subscript'
        )?.keys
      : undefined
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

    const range = rangeOf(selectionOf(editor));
    if (!range || isCollapsed(range) || !hasPlugin(editor, CommentsPlugin)) {
      return;
    }

    const result = await commentsCreateThread(editor, {
      body: createCommentValue(emoji),
      excerpt: textOf(editor, range),
      target: { range, type: 'range' },
    });

    if (result.status === 'applied') {
      commentsSetActive(editor, [result.value]);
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
          side={side}
          sideOffset={6}
          onFinalFocus={(event) => {
            event.preventDefault();
            focusEditor(editor);
          }}
        >
          {installed.formatting && (
            <DropdownMenuItem
              aria-keyshortcuts={clear?.ariaKeyShortcuts}
              className="whitespace-nowrap"
              onSelect={() => {
                if (editor.readOnly) return;

                formattingClear(editor);
                focusEditor(editor);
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
                    if (editor.readOnly) return;

                    editor.update((tx) => {
                      kbdToggle(tx);
                      collapseToEnd(tx);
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
                      if (editor.readOnly) return;

                      scriptToggle(editor, 'sup');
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
                      if (editor.readOnly) return;

                      scriptToggle(editor, 'sub');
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
                        if (editor.readOnly) return;
                        if (active) textAlignClear(editor);
                        else textAlignSet(editor, item.value);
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

export function FloatingToolbarSlot() {
  const editor = useEditor();
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const guard = useEditorActionGuard();
  const commentsInstalled = useEditorSelector(
    (current) => hasPlugin(current, CommentsPlugin),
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

export const FloatingToolbarPlugin = definePlugin({
  key: 'floatingToolbar',
  build: () => [slotView('afterEditable', FloatingToolbarSlot)],
});

export const FloatingToolbarKit = [FloatingToolbarPlugin] as const;
