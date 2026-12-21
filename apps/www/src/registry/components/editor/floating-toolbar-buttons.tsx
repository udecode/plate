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
  type ElementNode,
  ElementApi,
  type NodeKey,
  type NodeSelection,
  PathApi,
  RangeApi,
  SelectionApi,
  TextApi,
} from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import { AuthoredPlugin } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { CommentsPlugin } from 'platejs/comments/react';
import { BaseDndPlugin } from 'platejs/dnd';
import { BaseLockPlugin } from 'platejs/lock';
import { BaseImagePlugin } from 'platejs/media';
import { BaseMentionPlugin } from 'platejs/mention';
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
  usePluginStore,
  useSelectionFragmentProp,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import { UploadPlugin } from 'platejs/upload';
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
  useKeyboardToolbarController,
  useKeyboardToolbarMenuSide,
} from '@/registry/components/editor/toolbar-overlay';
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
import { InsertBlockSheet } from './insert-toolbar-button';
import { LinkToolbarButton } from './link-toolbar-button';
import { MarkToolbarButton } from './mark-toolbar-button';
import {
  MediaUrlAlertDialog,
  MediaUrlPlugin,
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
  const keyboardToolbar = useKeyboardToolbarController();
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
        if (keyboardToolbar?.mode !== 'block-preview') {
          editor.api.dom.focus();
        }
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
  const keyboardToolbar = useKeyboardToolbarController();
  const installed = useEditorSelector(
    (current) => current.plugin(BaseMentionPlugin).installed,
    { dependsOn: 'configuration' }
  );

  if (!installed) return null;

  return (
    <ToolbarButton
      aria-label="Mention"
      disabled={readOnly}
      tooltip="Mention"
      onClick={() => {
        if (editor.read.view.isReadOnly()) return;

        const selection = editor.read.selection();
        let needsLeadingSpace = false;

        if (selection && RangeApi.isCollapsed(selection)) {
          const node = editor.read.nodes.get(selection.focus.path)?.[0];

          if (TextApi.isText(node) && selection.focus.offset > 0) {
            const prev = node.text[selection.focus.offset - 1] ?? '';

            needsLeadingSpace = prev !== '' && !/[\s"']/.test(prev);
          }
        }

        if (keyboardToolbar) {
          keyboardToolbar.openKeyboard();
        } else {
          editor.api.dom.focus();
        }
        editor
          .update({ origin: 'input:insertText' })
          .text.insert(needsLeadingSpace ? ' @' : '@');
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
      image: current.plugin(BaseImagePlugin).installed,
      upload: current.plugin(UploadPlugin).installed,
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
  const accept = usePluginStore(UploadPlugin, 'accept', 'image');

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
  const mediaUrlInstalled = editor.plugin(MediaUrlPlugin).installed;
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

            const upload = editor.plugin(UploadPlugin);

            if (!upload.installed) return;

            upload.update.submit(files, { kind: 'image' });
          }}
        />
      )}
      <ToolbarButton
        aria-label="Insert image"
        disabled={readOnly}
        tooltip="Insert image"
        onClick={() => {
          if (editor.read.view.isReadOnly()) return;

          if (canUpload && fileInputRef.current) {
            fileInputRef.current.click();

            return;
          }

          const mediaUrl = editor.plugin(MediaUrlPlugin);

          if (mediaUrl.installed) {
            mediaUrl.api.open(BaseImagePlugin, { select: true });
          } else {
            localUrlDialog.open(BaseImagePlugin, { select: true });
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
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const [open, setOpen] = React.useState(false);
  const commentsInstalled = useEditorSelector(
    (current) => current.plugin(CommentsPlugin).installed,
    { dependsOn: 'configuration' }
  );
  const expanded = useEditorSelector(
    (current) => {
      const selection = current.read.selection();

      return !!selection && RangeApi.isExpanded(selection);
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
        data-editor-keep-selection-visible=""
        data-slot="reaction-menu"
        side={side}
        sideOffset={6}
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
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
  const keyboardToolbar = useKeyboardToolbarController();
  const guard = useEditorActionGuard();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const snapshot = useEditorSelector(readMobileBlockActions, {
    dependsOn: ['structure', 'selection', 'properties'],
  });
  const installed = useEditorSelector(
    (current) => ({
      ai: current.plugin(AIPlugin).installed,
      align: current.plugin(TextAlignPlugin).installed,
      authored: current.plugin(AuthoredReactPlugin).installed,
      formatting: current.plugin(FormattingPlugin).installed,
      kbd: current.plugin(KbdPlugin).installed,
      script: current.plugin(ScriptPlugin).installed,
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
  const authoredState = useEditorSelector(
    (current) => {
      if (!current.plugin(AuthoredReactPlugin).installed) return null;
      const view = current.plugin(AuthoredPlugin).read.view();
      const viewing = current.read.view.isViewing();

      return {
        available: !viewing && 'intent' in view,
        proposing: 'intent' in view && view.intent === 'propose',
      };
    },
    {
      dependsOn: ['authored', 'readOnly'],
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
      ElementApi.isElement(node) ? (node.textAlign ?? 'default') : undefined,
  });
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');
  const syncSuggestOnly = syncApi !== null && syncStatus.access === 'suggest';
  const showSuggest =
    installed.authored && authoredState?.available && !syncReadOnly;
  const lockedSuggest = Boolean(syncSuggestOnly && authoredState?.proposing);

  const setLocked = (locked: boolean) => {
    if (!snapshot || editor.read.view.isReadOnly()) return;

    editor.update((tx) => {
      const lock = tx.plugin(BaseLockPlugin);

      for (const key of snapshot.keys) {
        if (locked) lock.lock({ at: key });
        else lock.unlock({ at: key });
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
      data-editor-keep-selection-visible=""
      data-slot="mobile-more-menu"
      side={side}
      sideOffset={6}
      onFinalFocus={(event) => {
        event.preventDefault();
        if (keyboardToolbar?.mode !== 'block-preview') {
          editor.api.dom.focus();
        }
      }}
    >
      {installed.ai && (
        <>
          <DropdownMenuItem
            className="whitespace-nowrap"
            onSelect={() => {
              if (guard && !guard('ai')) return;
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(AIPlugin).api.show();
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
              if (editor.read.view.isReadOnly()) return;

              const at = snapshot.selection;

              if (at) {
                editor.update((tx) => {
                  tx.blocks.duplicate({ at });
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
              insertBlockAfterElement(editor, snapshot.element);
              if (keyboardToolbar?.mode !== 'block-preview') {
                editor.api.dom.focus();
              }
            }}
          >
            <PlusIcon />
            Insert below
          </DropdownMenuItem>
          <DropdownMenuItem
            className="whitespace-nowrap"
            disabled={!snapshot.canRemove}
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

              void editor.api.dom.clipboard.cut({ at: snapshot.keys });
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
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(FormattingPlugin).update.clear();
                if (keyboardToolbar?.mode !== 'block-preview') {
                  editor.api.dom.focus();
                }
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
                editor.plugin(AuthoredPlugin).api.setView({
                  intent: authoredState?.proposing ? 'edit' : 'propose',
                });
              }}
            >
              <PencilLineIcon />
              {authoredState?.proposing
                ? 'Turn off suggesting'
                : 'Suggestion edits'}
              {authoredState?.proposing && <CheckIcon className="ms-auto" />}
            </DropdownMenuItem>
          )}
          {installed.kbd && (
            <DropdownMenuItem
              className="whitespace-nowrap"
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
                  shortcut={undefined}
                />
              </DropdownMenuItem>
              <DropdownMenuItem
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
  const keyboardToolbar = useKeyboardToolbarController();
  const menuSide = useKeyboardToolbarMenuSide();
  const isBlockPreview = keyboardToolbar?.mode === 'block-preview';
  const [insertOpen, setInsertOpen] = React.useState(false);
  const [scrollElement, setScrollElement] =
    React.useState<HTMLDivElement | null>(null);
  const scrollFades = useHorizontalScrollFades(scrollElement);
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
            className="no-scrollbar flex min-w-0 flex-1 touch-pan-x items-center overflow-x-auto overscroll-none whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
                        editor.update.nodes.remove({ at });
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
                      if (!isBlockPreview) {
                        editor.api.dom.focus();
                      }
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
                      if (!isBlockPreview) {
                        editor.api.dom.focus();
                      }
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
              aria-label={isBlockPreview ? 'Open keyboard' : 'Dismiss keyboard'}
              aria-pressed={!isBlockPreview}
              tooltip={isBlockPreview ? 'Open keyboard' : 'Dismiss keyboard'}
              onClick={() => {
                if (isBlockPreview) {
                  keyboardToolbar.openKeyboard();
                } else if (keyboardToolbar) {
                  keyboardToolbar.dismiss();
                } else {
                  editor.api.dom.blur();
                }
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
