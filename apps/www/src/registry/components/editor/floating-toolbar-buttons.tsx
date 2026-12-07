'use client';

import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BaselineIcon,
  BoldIcon,
  CheckIcon,
  Code2Icon,
  ItalicIcon,
  KeyboardIcon,
  BadgeHelp,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  RemoveFormattingIcon,
  StrikethroughIcon,
  SubscriptIcon,
  SuperscriptIcon,
  UnderlineIcon,
} from 'lucide-react';
import { ElementApi, RangeApi } from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  BoldPlugin,
  CodePlugin,
  definePlugin,
  FormattingPlugin,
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
  readAISelectionExcerpt,
  useWorkspaceAiHandoff,
} from '@/registry/components/editor/ai-config';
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
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import {
  useFormatShortcut,
  useShortcutProps,
} from '@/registry/hooks/use-shortcut-props';

import {
  AIToolbarButton,
  type InlineAIChat,
  InlineAIChatContext,
  type InlineAIIntent,
} from './ai-toolbar-button';
import { createCommentValue } from './comment';
import { CommentToolbarButton } from './comment-toolbar-button';
import { useEditorActionGuard } from './editor';
import { InlineEquationToolbarButton } from './equation-toolbar-button';
import { FloatingToolbar } from './floating-toolbar';
import { TextColorToolbarButton } from './font-color-toolbar-button';
import { LinkToolbarButton } from './link-toolbar-button';
import { MarkToolbarButton } from './mark-toolbar-button';
import { SuggestionToolbarButton } from './suggestion-toolbar-button';
import { TurnIntoToolbarButton } from './turn-into-toolbar-button';

const MENU_CONTENT =
  'ignore-click-outside/toolbar animate-none! rounded-lg border border-border bg-popover p-1 shadow-md transition-none!';

const QUICK_ACTIONS: ReadonlyArray<{
  intent: InlineAIIntent;
  label: string;
  prompt: string;
}> = [
  {
    intent: 'edit',
    label: 'Improve writing',
    prompt:
      'Improve the writing for clarity and flow, without changing meaning or adding new information.',
  },
  {
    intent: 'edit',
    label: 'Fix spelling & grammar',
    prompt:
      'Fix spelling, grammar, and punctuation errors within each block only, without changing meaning, tone, or adding new information.',
  },
  {
    intent: 'edit',
    label: 'Make shorter',
    prompt:
      'Make the content shorter by reducing verbosity within each block only, without changing meaning or removing essential information.',
  },
  {
    intent: 'edit',
    label: 'Make longer',
    prompt:
      'Make the content longer by elaborating on existing ideas within each block only, without changing meaning or adding new information.',
  },
  {
    intent: 'edit',
    label: 'Simplify language',
    prompt:
      'Simplify the language by using clearer and more straightforward wording within each block only, without changing meaning or adding new information.',
  },
  {
    intent: 'generate',
    label: 'Summarize',
    prompt: 'Summarize the <selection> in a short paragraph.',
  },
  {
    intent: 'generate',
    label: 'Explain',
    prompt: 'Explain the <selection> in plain words.',
  },
  {
    intent: 'generate',
    label: 'Find action items',
    prompt:
      'Find the action items in the <selection>. Return a Markdown task list, naming the owner and the due date when the text gives one.',
  },
  {
    intent: 'generate',
    label: 'Brainstorm ideas',
    prompt:
      'Brainstorm ideas that build on the <selection>. Return a short Markdown bullet list of ideas it does not already cover.',
  },
];

const REACTIONS = ['👍', '❤️', '🎉', '👀', '😂', '🚀'] as const;

const ALIGNMENTS = [
  { icon: <AlignLeftIcon />, label: 'Left', value: 'left' },
  { icon: <AlignCenterIcon />, label: 'Center', value: 'center' },
  { icon: <AlignRightIcon />, label: 'Right', value: 'right' },
  { icon: <AlignJustifyIcon />, label: 'Justify', value: 'justify' },
] as const;

/** One row of selection actions: AI, block type, marks, inserts, collaboration, and an overflow menu. */
export function FloatingToolbarButtons() {
  const readOnly = useEditorReadOnly();
  const aiInstalled = useEditorSelector(
    (current) => current.plugin(AIPlugin).installed,
    { dependsOn: 'configuration' }
  );

  return (
    <>
      {!readOnly && aiInstalled && (
        <ToolbarGroup>
          <AskAIToolbarButton />
        </ToolbarGroup>
      )}

      {!readOnly && (
        <ToolbarGroup>
          <TurnIntoToolbarButton />
        </ToolbarGroup>
      )}

      {!readOnly && (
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
          <MarkToolbarButton
            plugin={StrikethroughPlugin}
            tooltip="Strikethrough"
          >
            <StrikethroughIcon />
          </MarkToolbarButton>
          <MarkToolbarButton plugin={CodePlugin} tooltip="Code">
            <Code2Icon />
          </MarkToolbarButton>
        </ToolbarGroup>
      )}

      {!readOnly && (
        <ToolbarGroup>
          <TextColorToolbarButton>
            <BaselineIcon />
          </TextColorToolbarButton>
          <LinkToolbarButton />
          <InlineEquationToolbarButton />
        </ToolbarGroup>
      )}

      <ToolbarGroup>
        <CommentToolbarButton className="gap-1.5 px-2 text-[13px] font-normal">
          <MessageSquareTextIcon className="size-3.5 shrink-0" />
          <span>Comment</span>
        </CommentToolbarButton>
        <SuggestionToolbarButton />
      </ToolbarGroup>

      {!readOnly && <FloatingMoreToolbarButton />}
    </>
  );
}

function AskAIToolbarButton() {
  const chat = React.use(InlineAIChatContext);

  if (!chat) {
    return (
      <AIToolbarButton
        className="h-7 gap-1.5 px-2 text-[13px] font-medium [&_svg]:text-current dark:[&_svg]:text-current"
        tooltip="Ask AI"
      />
    );
  }

  return <AskAIMenu chat={chat} />;
}

function AskAIMenu({ chat }: { chat: InlineAIChat }) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const [open, setOpen] = React.useState(false);
  const handoff = useWorkspaceAiHandoff();
  const ai = editor.plugin(AIPlugin);
  const shortcutProps = useShortcutProps(
    { tooltip: 'Ask AI' },
    ai.installed ? ai.shortcuts.show?.keys : undefined
  );

  const showAI = () => {
    const current = editor.plugin(AIPlugin);

    if (!current.installed || (guard && !guard('ai'))) return null;

    current.api.show();

    return current;
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          tooltip="Ask AI"
          {...shortcutProps}
          className="h-7 gap-1.5 px-2 text-[13px] font-medium text-foreground"
          data-slot="ai-toolbar-button"
          pressed={open}
        >
          <PlateAiIcon />
          Ask AI
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className={`${MENU_CONTENT} min-w-[220px]`}
        data-editor-keep-selection-visible=""
        sideOffset={6}
      >
        <DropdownMenuItem finalFocus={false} onSelect={() => showAI()}>
          <PlateAiIcon className="text-muted-foreground" />
          Ask AI…
        </DropdownMenuItem>
        <DropdownMenuItem
          finalFocus={false}
          onSelect={() => {
            if (showAI()) chat.beginAsk();
          }}
        >
          <BadgeHelp className="text-muted-foreground" />
          Ask about selection
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuGroup aria-label="Quick actions">
          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
            Quick actions
          </DropdownMenuLabel>
          {QUICK_ACTIONS.map((action) => (
            <DropdownMenuItem
              key={action.label}
              finalFocus={false}
              onSelect={() => {
                // show() clears the menu error, so it runs before a refused submit sets one.
                if (!showAI()) return;

                chat.submit(action.prompt, { editor, intent: action.intent });
              }}
            >
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>

        {handoff && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                const excerpt = readAISelectionExcerpt(editor);

                handoff({
                  blockIds: excerpt.blockIds,
                  selectionText: excerpt.markdown,
                });
              }}
            >
              <MessagesSquareIcon className="text-muted-foreground" />
              Ask in Workspace AI
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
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
