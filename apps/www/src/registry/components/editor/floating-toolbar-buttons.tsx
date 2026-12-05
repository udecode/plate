'use client';

import { cn } from 'cn';
import {
  BaselineIcon,
  BoldIcon,
  Code2Icon,
  ItalicIcon,
  MessageSquareTextIcon,
  SmilePlusIcon,
  SparklesIcon,
  StrikethroughIcon,
  UnderlineIcon,
} from 'lucide-react';
import { RangeApi } from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  BoldPlugin,
  CodePlugin,
  definePlugin,
  ItalicPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';

import {
  AIToolbarButton,
  InlineAIChatContext,
  type InlineAIIntent,
} from './ai-toolbar-button';
import { ClearFormattingToolbarButton } from './clear-formatting-toolbar-button';
import { createCommentValue } from './comment';
import { CommentToolbarButton } from './comment-toolbar-button';
import { useEditorActionGuard } from './editor';
import { InlineEquationToolbarButton } from './equation-toolbar-button';
import { FloatingToolbar, useFloatingToolbarSurface } from './floating-toolbar';
import { TextColorToolbarButton } from './font-color-toolbar-button';
import { LinkToolbarButton } from './link-toolbar-button';
import { MarkToolbarButton } from './mark-toolbar-button';
import { MoreToolbarButton } from './more-toolbar-button';
import { SuggestionToolbarButton } from './suggestion-toolbar-button';
import { TurnIntoToolbarButton } from './turn-into-toolbar-button';

/**
 * Renders a vertical selection card in the desktop floating toolbar and a
 * single horizontal strip in the touch keyboard dock.
 */
export function FloatingToolbarButtons() {
  return useFloatingToolbarSurface() === 'card' ? (
    <SelectionCard />
  ) : (
    <SelectionStrip />
  );
}

function SelectionStrip() {
  const readOnly = useEditorReadOnly();

  return (
    <>
      {!readOnly && (
        <ToolbarGroup>
          <AIToolbarButton tooltip="AI commands" />
        </ToolbarGroup>
      )}

      {!readOnly && (
        <ToolbarGroup>
          <TurnIntoToolbarButton />
          <StyleButtons />
          <TextColorToolbarButton>
            <BaselineIcon />
          </TextColorToolbarButton>
          <InlineEquationToolbarButton />
          <LinkToolbarButton />
        </ToolbarGroup>
      )}

      <ToolbarGroup>
        <CommentToolbarButton />
        <SuggestionToolbarButton />

        {!readOnly && <MoreToolbarButton />}
      </ToolbarGroup>
    </>
  );
}

function StyleButtons() {
  return (
    <>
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
    </>
  );
}

// The pressed fill is a foreground tint so it stays distinct from bg-popover in dark mode.
const CELL =
  'h-7 w-full min-w-0 justify-center rounded-md px-0 transition-none hover:bg-foreground/6 aria-pressed:bg-foreground/10 data-[state=on]:bg-foreground/10';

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
];

const REACTIONS = ['👍', '❤️', '🎉', '👀', '😂', '🚀'] as const;

function CardDivider() {
  return <div aria-hidden="true" className="mx-1.5 my-1 h-px bg-border/70" />;
}

function SelectionCard() {
  const readOnly = useEditorReadOnly();
  const aiInstalled = useEditorSelector(
    (current) => current.plugin(AIPlugin).installed,
    { dependsOn: 'configuration' }
  );

  return (
    // 202px plus the container's p-1.5 and 1px border makes a 216px card.
    <div
      className="flex w-[202px] max-w-full flex-col items-stretch"
      data-slot="floating-toolbar-card"
    >
      {!readOnly && (
        <>
          <TurnIntoToolbarButton variant="card" />
          <CardDivider />
          <div
            aria-label="Text formatting"
            className="grid grid-cols-5 gap-0.5"
            role="group"
          >
            <TextColorToolbarButton className={CELL} variant="swatch" />
            <MarkToolbarButton
              className={CELL}
              plugin={BoldPlugin}
              tooltip="Bold"
            >
              <BoldIcon />
            </MarkToolbarButton>
            <MarkToolbarButton
              className={CELL}
              plugin={ItalicPlugin}
              tooltip="Italic"
            >
              <ItalicIcon />
            </MarkToolbarButton>
            <MarkToolbarButton
              className={CELL}
              plugin={UnderlinePlugin}
              tooltip="Underline"
            >
              <UnderlineIcon />
            </MarkToolbarButton>
            <ClearFormattingToolbarButton className={CELL} />
            <LinkToolbarButton className={CELL} />
            <MarkToolbarButton
              className={CELL}
              plugin={StrikethroughPlugin}
              tooltip="Strikethrough"
            >
              <StrikethroughIcon />
            </MarkToolbarButton>
            <MarkToolbarButton
              className={CELL}
              plugin={CodePlugin}
              tooltip="Code"
            >
              <Code2Icon />
            </MarkToolbarButton>
            <InlineEquationToolbarButton className={CELL} />
            <MoreToolbarButton className={CELL} variant="card" />
          </div>
        </>
      )}

      {/* Comment, reaction, and suggest each hide themselves when unavailable, so the band collapses with its divider. */}
      <div
        className="hidden flex-col has-[button]:flex"
        data-slot="floating-toolbar-collaboration"
      >
        {!readOnly && <CardDivider />}
        <div className="flex items-center gap-0.5">
          <CommentToolbarButton className="h-7 min-w-0 flex-1 justify-start gap-2 px-2 text-[13px] font-normal transition-none hover:bg-foreground/6">
            <MessageSquareTextIcon className="size-3.5 shrink-0" />
            <span>Comment</span>
          </CommentToolbarButton>
          {!readOnly && <ReactionToolbarButton />}
          <SuggestionToolbarButton className={cn(CELL, 'w-8 shrink-0')} />
        </div>
      </div>

      {!readOnly && aiInstalled && (
        <>
          <CardDivider />
          <QuickActions />
          <AIToolbarButton
            className="h-8 w-full justify-start gap-2 px-2 text-[13px] font-medium transition-none hover:bg-foreground/6"
            tooltip="Edit with AI"
          >
            <SparklesIcon className="size-3.5 shrink-0 text-purple-600 dark:text-purple-400" />
            <span>Edit with AI</span>
          </AIToolbarButton>
        </>
      )}
    </div>
  );
}

function ReactionToolbarButton() {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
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

  if (!commentsInstalled || syncReadOnly) return null;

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

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          className={cn(CELL, 'w-8 shrink-0')}
          disabled={!expanded}
          tooltip="Add reaction"
        >
          <SmilePlusIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className="ignore-click-outside/toolbar flex w-auto min-w-0 animate-none! gap-0.5 rounded-xl border border-border/80 p-1 transition-none!"
        data-editor-keep-selection-visible=""
        data-slot="reaction-menu"
      >
        {REACTIONS.map((emoji) => (
          <DropdownMenuItem
            key={emoji}
            aria-label={`React with ${emoji}`}
            className="size-8 justify-center rounded-md p-0 text-base"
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

function QuickActions() {
  const editor = useEditor();
  const chat = React.use(InlineAIChatContext);
  const guard = useEditorActionGuard();

  if (!chat) return null;

  return (
    <div className="mb-0.5 border-b border-border/60 pb-1">
      <div className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground select-none">
        Quick actions
      </div>
      <div className="relative">
        <div
          aria-label="Quick actions"
          className="flex max-h-[108px] flex-col overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="group"
        >
          {QUICK_ACTIONS.map((action) => (
            <ToolbarButton
              key={action.label}
              className="h-7 w-full shrink-0 justify-start px-2 text-[13px] font-normal transition-none hover:bg-foreground/6"
              onClick={() => {
                const ai = editor.plugin(AIPlugin);

                if (!ai.installed || (guard && !guard('ai'))) return;

                // show() clears the menu error, so it runs before a refused submit sets one.
                ai.api.show();
                chat.submit(action.prompt, { editor, intent: action.intent });
              }}
            >
              {action.label}
            </ToolbarButton>
          ))}
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-linear-to-t from-popover to-transparent"
        />
      </div>
    </div>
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
