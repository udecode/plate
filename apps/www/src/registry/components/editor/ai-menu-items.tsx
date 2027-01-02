'use client';

import {
  Album,
  ArrowLeftIcon,
  BadgeHelp,
  Check,
  ChevronRightIcon,
  CopyIcon,
  CornerUpLeft,
  FeatherIcon,
  FileTextIcon,
  LanguagesIcon,
  LightbulbIcon,
  ListEnd,
  ListMinus,
  ListPlus,
  ListTodoIcon,
  MegaphoneIcon,
  MessagesSquareIcon,
  PenLine,
  PencilLine,
  SmileIcon,
  X,
} from 'lucide-react';
import { hasPlugin, isElementNode } from 'platejs';
import type { AIRefusal, AIWritten } from 'platejs/ai';
import { aiAccept, type AIDone, aiReject } from 'platejs/ai/react';
import { AuthoredPlugin } from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import { focusEditor } from 'platejs/dom';
import { MarkdownPlugin, parseMarkdown } from 'platejs/markdown';
import { type Editor, useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  closeInlineAI,
  setInlineAIError,
} from '@/registry/components/editor/ai-kit-core';
import {
  AI_MODEL_CATALOG,
  resolveAiGatewayModelId,
  useAIConfig,
} from '@/registry/components/editor/ai-models';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-spec';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-spec';
import {
  CommandGroup,
  CommandItem,
} from '@/registry/components/editor/command';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import type {
  InlineAIAsk,
  InlineAIChat,
  InlineAIIntent,
} from '@/registry/components/editor/use-chat';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

import { EditorStatic } from './editor-shell';

const AI_ASK_PRESENTATION = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
] as const;

export type AISubMenu = 'tone' | 'translate';

/** `askSelection` opens ask mode; `workspace` hands off to the workspace chat. */
export type AIMenuAction = 'askSelection' | 'workspace';

/**
 * The answer to a question about the selection. It renders through the static
 * editor, so model Markdown never becomes raw HTML, and nothing reaches the
 * document until Insert below.
 */
export function AIAskAnswer({
  ask,
  keyboardViewportHeight,
  onContinue,
  onDismiss,
  onInsert,
}: {
  ask: InlineAIAsk;
  keyboardViewportHeight: number | null;
  onDismiss: () => void;
  onInsert: (suggest: boolean) => void;
  /** Continues the exchange in the host's workspace chat, when it has one. */
  onContinue?: () => void;
}) {
  const editor = useEditor();
  const { model } = useAIConfig();
  const syncApi = getOptionalSyncApi(editor);
  const suggestOnly =
    useOptionalSyncStatus(syncApi ? editor : null).access === 'suggest';
  const [copied, setCopied] = React.useState(false);
  const deferredAnswer = React.useDeferredValue(ask.answer);
  const streaming = ask.status === 'streaming';
  const answer = streaming ? deferredAnswer : ask.answer;
  const fragment = useEditorSelector((currentEditor) => {
    if (!hasPlugin(currentEditor, MarkdownPlugin) || !answer) return null;

    const parsed = parseMarkdown(answer, currentEditor, {
      lossPolicy: 'allow',
      mode: 'slice',
    });

    return parsed.ok &&
      Array.isArray(parsed.slice.content) &&
      parsed.slice.content.every(isElementNode)
      ? parsed.slice.content
      : null;
  });

  return (
    <section
      aria-label="Answer"
      className="border-b"
      data-slot="ai-ask-answer"
      data-state={ask.status}
    >
      <header className="flex items-center gap-1.5 px-3 pt-2 text-xs font-medium text-muted-foreground">
        <PlateAiIcon
          className="size-3.5 text-editor-primary"
          state={streaming ? (ask.answer ? 'writing' : 'thinking') : 'done'}
        />
        <span className="text-foreground">Answer</span>
        <span
          className="truncate rounded-full border border-border/80 px-1.5 py-px font-normal"
          data-slot="ai-ask-model"
        >
          {AI_MODEL_CATALOG.find((option) => option.id === model)?.label ??
            resolveAiGatewayModelId(model)}
        </span>
        <Button
          aria-label={copied ? 'Copied' : 'Copy answer'}
          className="extend-touch-target ms-auto size-6 text-muted-foreground"
          disabled={!ask.answer}
          onClick={() => {
            void navigator.clipboard.writeText(ask.answer).then(
              () => setCopied(true),
              () => setCopied(false)
            );
          }}
          onMouseDown={(event) => event.preventDefault()}
          size="icon-sm"
          variant="ghost"
        >
          {copied ? <Check /> : <CopyIcon />}
        </Button>
      </header>
      <p
        className="truncate px-3 pt-0.5 text-xs text-muted-foreground"
        data-slot="ai-ask-question"
      >
        {ask.question}
      </p>
      <div
        aria-busy={streaming}
        aria-live="polite"
        className="max-h-[min(280px,40vh,calc(var(--floating-popover-available-height,280px)-120px))] overflow-y-auto overscroll-contain px-3 py-2"
        data-slot="ai-ask-body"
        style={
          keyboardViewportHeight === null
            ? undefined
            : {
                maxHeight: Math.max(
                  120,
                  Math.min(280, keyboardViewportHeight - 180)
                ),
              }
        }
      >
        {fragment ? (
          <EditorStatic
            className="text-sm leading-relaxed break-words [&_:is(h1,h2,h3,h4)]:mt-3 [&_:is(h1,h2,h3,h4)]:mb-1 [&_:is(h1,h2,h3,h4)]:text-sm [&_:is(h1,h2,h3,h4)]:font-semibold [&_:is(h1,h2,h3,h4):first-child]:mt-0 [&_:is(ul,ol)]:my-1 [&_[data-slot=editor-content]]:p-0 [&_p]:my-0 [&_pre]:my-1.5 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:text-xs"
            editor={editor}
            fragment={fragment}
            inertRemoteMedia
            presentation={AI_ASK_PRESENTATION}
            variant="none"
          />
        ) : (
          <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
            {answer}
          </p>
        )}
      </div>
      <footer className="flex flex-wrap items-center gap-1.5 px-3 pb-2">
        <Button
          data-ai-ask-action="insert"
          disabled={streaming || !ask.answer}
          onClick={() => onInsert(suggestOnly)}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
        >
          <ListEnd />
          {suggestOnly ? 'Suggest below' : 'Insert below'}
        </Button>
        {onContinue && (
          <Button
            data-ai-ask-action="continue"
            disabled={streaming || !ask.answer}
            onClick={onContinue}
            onMouseDown={(event) => event.preventDefault()}
            size="sm"
            variant="outline"
          >
            <MessagesSquareIcon />
            Continue in chat
          </Button>
        )}
        <Button
          className="ms-auto"
          data-ai-ask-action="dismiss"
          onClick={onDismiss}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
          variant="ghost"
        >
          Dismiss
        </Button>
      </footer>
    </section>
  );
}

const AICommentIcon = () => (
  <svg
    fill="none"
    height="24"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="2"
    viewBox="0 0 24 24"
    width="24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M0 0h24v24H0z" fill="none" stroke="none" />
    <path d="M8 9h8" />
    <path d="M8 13h4.5" />
    <path d="M10 19l-1 -1h-3a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v4.5" />
    <path d="M17.8 20.817l-2.172 1.138a.392 .392 0 0 1 -.568 -.41l.415 -2.411l-1.757 -1.707a.389 .389 0 0 1 .217 -.665l2.428 -.352l1.086 -2.193a.392 .392 0 0 1 .702 0l1.086 2.193l2.428 .352a.39 .39 0 0 1 .217 .665l-1.757 1.707l.414 2.41a.39 .39 0 0 1 -.567 .411l-2.172 -1.138z" />
  </svg>
);

type AIMenuItem = Readonly<{
  icon: React.ReactNode;
  label: string;
  value: string;
}> &
  (
    | Readonly<{ action: AIMenuAction }>
    | Readonly<{ intent: InlineAIIntent; prompt: string }>
    | Readonly<{
        run: (ctx: Readonly<{ chat: InlineAIChat; editor: Editor }>) => void;
      }>
    | Readonly<{ subMenu: AISubMenu }>
  );

type AIMenuGroup = Readonly<{ heading: string; items: readonly AIMenuItem[] }>;

const landed = (editor: Editor, result: AIDone | AIRefusal | AIWritten) => {
  if (result.ok) {
    focusEditor(editor);

    return;
  }

  setInlineAIError(
    editor,
    result.code === 'stale'
      ? 'The document changed since the AI wrote this. Try again.'
      : result.reason || 'Could not apply the AI output.'
  );
};

const commentItem: AIMenuItem = {
  icon: <AICommentIcon />,
  intent: 'comment',
  label: 'Comment',
  prompt:
    'Comment on the content and give concise, meaningful feedback on specific passages.',
  value: 'comment',
};

const explainItem: AIMenuItem = {
  icon: <BadgeHelp />,
  intent: 'generate',
  label: 'Explain',
  prompt: 'Explain the <selection> in plain words.',
  value: 'explain',
};

const askSelectionItem: AIMenuItem = {
  action: 'askSelection',
  icon: <BadgeHelp />,
  label: 'Ask about selection',
  value: 'askSelection',
};

const workspaceItem: AIMenuItem = {
  action: 'workspace',
  icon: <MessagesSquareIcon />,
  label: 'Ask in Workspace AI',
  value: 'askWorkspace',
};

const ASK_GROUP: AIMenuGroup = {
  heading: 'Ask about selection',
  items: [
    'What are the key points?',
    'What is unclear or missing?',
    'Explain this in plain words.',
  ].map((question) => ({
    icon: <BadgeHelp />,
    intent: 'ask',
    label: question,
    prompt: question,
    value: `ask:${question}`,
  })),
};

const CURSOR_GROUPS: readonly AIMenuGroup[] = [
  {
    heading: 'Draft with AI',
    items: [
      {
        icon: <PenLine />,
        intent: 'generate',
        label: 'Continue writing',
        prompt:
          'Continue writing after the <selection> block with only one sentence. Do not repeat its text. If it is empty, start a new paragraph that fits the document.',
        value: 'continueWrite',
      },
      {
        icon: <FileTextIcon />,
        intent: 'generate',
        label: 'Draft with page context',
        prompt:
          'Draft the next section after the <selection> block, using the rest of the document for context. Match its voice and do not repeat existing text.',
        value: 'draftWithPageContext',
      },
      {
        icon: <Album />,
        intent: 'generate',
        label: 'Add a summary',
        prompt: 'Summarize the document in a short paragraph.',
        value: 'summarize',
      },
      {
        icon: <ListTodoIcon />,
        intent: 'generate',
        label: 'Find action items',
        prompt:
          'Find the action items in the document. Return a Markdown task list, naming the owner and the due date when the text gives one.',
        value: 'findActionItems',
      },
      {
        icon: <LightbulbIcon />,
        intent: 'generate',
        label: 'Brainstorm ideas',
        prompt:
          'Brainstorm ideas that build on the document. Return a short Markdown bullet list of ideas it does not already cover.',
        value: 'brainstormIdeas',
      },
      explainItem,
    ],
  },
  { heading: 'Review', items: [commentItem, workspaceItem] },
];

const editItem = (
  value: string,
  label: string,
  icon: React.ReactNode,
  prompt: string
): AIMenuItem => ({ icon, intent: 'edit', label, prompt, value });

const SELECTION_GROUPS: readonly AIMenuGroup[] = [
  {
    heading: 'Edit or review',
    items: [
      editItem(
        'improveWriting',
        'Improve writing',
        <PlateAiIcon still />,
        'Improve the writing for clarity and flow, without changing meaning or adding new information.'
      ),
      editItem(
        'fixSpelling',
        'Fix spelling & grammar',
        <Check />,
        'Fix spelling, grammar, and punctuation errors within each block only, without changing meaning, tone, or adding new information.'
      ),
      editItem(
        'makeShorter',
        'Make shorter',
        <ListMinus />,
        'Make the content shorter by reducing verbosity within each block only, without changing meaning or removing essential information.'
      ),
      editItem(
        'makeLonger',
        'Make longer',
        <ListPlus />,
        'Make the content longer by elaborating on existing ideas within each block only, without changing meaning or adding new information.'
      ),
      editItem(
        'simplifyLanguage',
        'Simplify language',
        <FeatherIcon />,
        'Simplify the language by using clearer and more straightforward wording within each block only, without changing meaning or adding new information.'
      ),
      {
        icon: <MegaphoneIcon />,
        label: 'Change tone',
        subMenu: 'tone',
        value: 'changeTone',
      },
      editItem(
        'emojify',
        'Emojify',
        <SmileIcon />,
        'Add a small number of contextually relevant emojis within each block only. You may insert emojis, but do not remove, replace, or rewrite existing text, and do not modify Markdown syntax, links, or line breaks.'
      ),
    ],
  },
  {
    heading: 'Understand & generate',
    items: [
      {
        icon: <Album />,
        intent: 'generate',
        label: 'Summarize',
        prompt: 'Summarize the <selection> in a short paragraph.',
        value: 'summarizeSelection',
      },
      {
        icon: <ListTodoIcon />,
        intent: 'generate',
        label: 'Find action items',
        prompt:
          'Find the action items in the <selection>. Return a Markdown task list, naming the owner and the due date when the text gives one.',
        value: 'findActionItems',
      },
      {
        icon: <LightbulbIcon />,
        intent: 'generate',
        label: 'Brainstorm ideas',
        prompt:
          'Brainstorm ideas that build on the <selection>. Return a short Markdown bullet list of ideas it does not already cover.',
        value: 'brainstormIdeas',
      },
      {
        icon: <LanguagesIcon />,
        label: 'Translate',
        subMenu: 'translate',
        value: 'translate',
      },
      explainItem,
      commentItem,
    ],
  },
  { heading: 'Ask', items: [askSelectionItem, workspaceItem] },
];

const SUB_MENUS: Record<AISubMenu, AIMenuGroup> = {
  tone: {
    heading: 'Change tone',
    items: (
      [
        'Professional',
        'Casual',
        'Straightforward',
        'Confident',
        'Friendly',
      ] as const
    ).map((tone) =>
      editItem(
        `tone${tone}`,
        tone,
        <MegaphoneIcon />,
        `Rewrite the content in a ${tone.toLowerCase()} tone within each block only, without changing meaning or adding new information.`
      )
    ),
  },
  translate: {
    heading: 'Translate',
    items: (
      ['English', 'Spanish', 'French', 'German', 'Japanese', 'Chinese'] as const
    ).map((language) =>
      editItem(
        `translate${language}`,
        language,
        <LanguagesIcon />,
        `Translate the content into ${language} within each block only. Keep Markdown syntax, links, and line breaks unchanged.`
      )
    ),
  },
};

const tryAgainItem: AIMenuItem = {
  icon: <CornerUpLeft />,
  label: 'Try again',
  run: ({ chat }) => {
    chat.reload();
  },
  value: 'tryAgain',
};

const discardDraftItem: AIMenuItem = {
  icon: <X />,
  label: 'Discard',
  run: ({ editor }) => {
    closeInlineAI(editor, { restoreFocus: true });
  },
  value: 'discard',
};

const insertBelowItem: AIMenuItem = {
  icon: <ListEnd />,
  label: 'Insert below',
  run: ({ editor }) =>
    landed(editor, aiAccept(editor, { delivery: 'direct', place: 'below' })),
  value: 'insertBelow',
};

const SUGGESTION_REVIEW: readonly AIMenuItem[] = [
  {
    icon: <Check />,
    label: 'Accept',
    run: ({ editor }) => landed(editor, aiAccept(editor)),
    value: 'accept',
  },
  {
    icon: <X />,
    label: 'Discard',
    run: ({ editor }) => {
      const result = aiReject(editor);

      if (result.ok) {
        closeInlineAI(editor, { restoreFocus: true });
      } else {
        landed(editor, result);
      }
    },
    value: 'discard',
  },
  tryAgainItem,
];

/**
 * Review actions for a draft that has not touched the document yet. An edit
 * replaces its selection; a generated draft lands below it. Suggest proposes
 * it as a tracked change instead, and is the only way in when the room grants
 * suggest access only.
 */
const draftReviewItems = ({
  canSuggest,
  replaces,
  suggestOnly,
}: Readonly<{
  canSuggest: boolean;
  replaces: boolean;
  suggestOnly: boolean;
}>): readonly AIMenuItem[] => {
  const place = replaces ? 'replace' : 'below';
  const accept: AIMenuItem = {
    icon: <Check />,
    label: 'Accept',
    run: ({ editor }) =>
      landed(editor, aiAccept(editor, { delivery: 'direct', place })),
    value: 'accept',
  };
  const suggest: AIMenuItem = {
    icon: <PencilLine />,
    label: 'Suggest',
    run: ({ editor }) =>
      landed(editor, aiAccept(editor, { delivery: 'suggest', place })),
    value: 'suggest',
  };

  return [
    ...(suggestOnly ? [] : [accept]),
    ...(canSuggest ? [suggest] : []),
    ...(replaces && !suggestOnly ? [insertBelowItem] : []),
    tryAgainItem,
    workspaceItem,
    discardDraftItem,
  ];
};

export function AIMenuItems({
  ask,
  canHandoff,
  chat,
  hasDraft,
  hasSuggestion,
  inputEmpty,
  isSelecting,
  onAction,
  onSubmit,
  setSubMenu,
  setValue,
  subMenu,
}: {
  ask: InlineAIAsk | null;
  /** Whether the host continues a selection in its workspace chat. */
  canHandoff: boolean;
  chat: InlineAIChat;
  hasDraft: boolean;
  hasSuggestion: boolean;
  inputEmpty: boolean;
  isSelecting: boolean;
  onAction: (action: AIMenuAction) => void;
  onSubmit: (prompt: string, intent: InlineAIIntent) => void;
  setSubMenu: (subMenu: AISubMenu | null) => void;
  setValue: (value: string | null) => void;
  subMenu: AISubMenu | null;
}) {
  const editor = useEditor();
  const commentsInstalled = hasPlugin(editor, CommentsPlugin);
  const canSuggest = hasPlugin(editor, AuthoredPlugin);
  const syncApi = getOptionalSyncApi(editor);
  const suggestOnly =
    useOptionalSyncStatus(syncApi ? editor : null).access === 'suggest';
  const reviewing = hasSuggestion || hasDraft;
  const activeSubMenu = reviewing ? null : subMenu;

  // An answer card carries its own actions, so it shows no menu groups.
  const baseGroups: readonly AIMenuGroup[] = ask
    ? ask.status === 'prompt'
      ? [ASK_GROUP]
      : []
    : hasSuggestion
      ? [{ heading: 'Review', items: [...SUGGESTION_REVIEW, workspaceItem] }]
      : hasDraft
        ? [
            {
              heading: 'Review',
              items: draftReviewItems({
                canSuggest,
                replaces: chat.intent === 'edit',
                suggestOnly,
              }),
            },
          ]
        : activeSubMenu
          ? [SUB_MENUS[activeSubMenu]]
          : isSelecting
            ? SELECTION_GROUPS
            : CURSOR_GROUPS;
  const groups = baseGroups.flatMap((group) => {
    const items = group.items.filter(
      (item) =>
        (commentsInstalled || item !== commentItem) &&
        (canHandoff || item !== workspaceItem)
    );

    return items.length > 0 ? [{ ...group, items }] : [];
  });
  const firstItemValue = groups[0]?.items[0]?.value;

  React.useEffect(() => {
    if (inputEmpty && firstItemValue) setValue(firstItemValue);
  }, [firstItemValue, inputEmpty, setValue]);

  return (
    <>
      {activeSubMenu && (
        <button
          className="extend-touch-target flex w-full items-center gap-1.5 border-b px-3 py-2 text-start text-xs font-medium text-muted-foreground hover:text-foreground"
          data-slot="ai-menu-back"
          onClick={() => setSubMenu(null)}
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          <ArrowLeftIcon className="size-3.5" />
          {SUB_MENUS[activeSubMenu].heading}
        </button>
      )}
      {groups.map((group) => (
        <CommandGroup
          key={group.heading}
          heading={activeSubMenu ? undefined : group.heading}
        >
          {group.items.map((item) => (
            <CommandItem
              key={`${group.heading}:${item.value}`}
              className="extend-touch-target h-8 [&_svg]:text-muted-foreground"
              label={item.label}
              value={item.value}
              onMouseDown={(event) => event.preventDefault()}
              onSelect={() => {
                if ('run' in item) item.run({ chat, editor });
                else if ('action' in item) onAction(item.action);
                else if ('subMenu' in item) setSubMenu(item.subMenu);
                else onSubmit(item.prompt, item.intent);
              }}
            >
              {item.icon}
              <span className="grow">{item.label}</span>
              {'subMenu' in item && <ChevronRightIcon className="size-3.5" />}
            </CommandItem>
          ))}
        </CommandGroup>
      ))}
    </>
  );
}
