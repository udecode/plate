'use client';

import type { UIMessage } from 'ai';
import {
  BoldIcon,
  Code2Icon,
  ItalicIcon,
  PanelRightIcon,
  UnderlineIcon,
} from 'lucide-react';
import {
  BoldPlugin,
  CodePlugin,
  deleteRange,
  HistoryPlugin,
  insertText,
  isElementNode,
  ItalicPlugin,
  type NodeJSON,
  TrailingBlockPlugin,
  UnderlinePlugin,
  valueOf,
} from 'platejs';
import type { EditorAIOptions } from 'platejs/ai';
import { useEditorAI } from 'platejs/ai/react';
import {
  authoredEditor,
  AuthoredPlugin,
  authoredPropose,
  saveAuthored,
} from 'platejs/authored';
import { createEditor, EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import type { AgentChatStarterPrompt } from '@/registry/components/editor/agent-chat';
import { AIKit } from '@/registry/components/editor/ai';
import { AiCaret } from '@/registry/components/editor/ai-caret';
import { aiVisibilityLens } from '@/registry/components/editor/ai-lens';
import { AIToolbarButton } from '@/registry/components/editor/ai-toolbar-button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BlockPlaceholderKit } from '@/registry/components/editor/block-placeholder';
import { CalloutKit } from '@/registry/components/editor/callout';
import {
  AllCommentsButton,
  CommentToolbarButton,
} from '@/registry/components/editor/comment-toolbar-button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { InsertToolbarButton } from '@/registry/components/editor/insert-toolbar-button';
import { LinkKit } from '@/registry/components/editor/link';
import { LinkToolbarButton } from '@/registry/components/editor/link-toolbar-button';
import { ListKit } from '@/registry/components/editor/list';
import {
  BulletedListToolbarButton,
  NumberedListToolbarButton,
} from '@/registry/components/editor/list-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { TableKit } from '@/registry/components/editor/table';
import { TableToolbarButton } from '@/registry/components/editor/table-toolbar-button';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { TurnIntoToolbarButton } from '@/registry/components/editor/turn-into-toolbar-button';
import {
  aiUser,
  UserDirectoryProvider,
} from '@/registry/components/editor/user-directory';

import { aiValue } from './values/ai-value';

const LazyAgentChat = React.lazy(() =>
  import('@/registry/components/editor/agent-chat').then((mod) => ({
    default: mod.AgentChat,
  }))
);

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const AI_DEMO_USERS = {
  local: { id: 'local', name: 'You' },
  [aiUser.id]: aiUser,
};

const AI_DEMO_INITIAL_MESSAGES: UIMessage[] = [
  {
    id: 'ai-demo-msg-user',
    parts: [
      {
        text: 'Replace the rounded support-ticket claim with the measured October figure.',
        type: 'text',
      },
    ],
    role: 'user',
  },
  {
    id: 'ai-demo-msg-assistant',
    parts: [
      {
        text: 'Suggested replacing "dropped by half" with "fell 48% in October" in the results paragraph.',
        type: 'text',
      },
    ],
    role: 'assistant',
  },
];

const AI_DEMO_STARTER_PROMPTS: readonly AgentChatStarterPrompt[] = [
  {
    label: 'Tighten the launch intro',
    prompt:
      'Tighten the opening paragraph of this launch brief into two crisp sentences.',
  },
  {
    label: 'Review callout risks',
    prompt:
      'Review the open-risk callout and suggest a clearer mitigation with an owner and date.',
  },
  {
    label: 'Draft the launch announcement',
    prompt:
      'Draft a concise customer-facing launch announcement based on this brief.',
  },
];

const allowWebMCPDemoTool = () => true;
const subscribeNoop = () => () => {};
const getWebMCPDemoFlag = () =>
  new URLSearchParams(window.location.search).get('webmcp') === '1';
const getServerWebMCPDemoFlag = () => false;
type DemoAgentAccess = NonNullable<EditorAIOptions['access']>;

const getInitialAccessFlag = (): DemoAgentAccess =>
  new URLSearchParams(window.location.search).get('access') === 'edit'
    ? 'edit'
    : 'suggest';
const getServerAccessFlag = (): DemoAgentAccess => 'suggest';

const AI_DEMO_PLUGINS = [
  ...AIKit,
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...CalloutKit,
  ...TableKit,
  ...ListKit,
  ...LinkKit,
  ...SuggestionKit,
  ...DiscussionKit,
  ...MarkdownKit,
  ...BlockPlaceholderKit,
  HistoryPlugin,
  TrailingBlockPlugin,
];

function createSeededAIValue() {
  const seedEditor = createEditor({
    initialValue: aiValue,
    plugins: AI_DEMO_PLUGINS,
    userId: aiUser.id,
  });
  try {
    const claim = 'dropped by half';
    const blocks = valueOf(seedEditor).children;
    const blockIndex = blocks.findIndex((block) =>
      nodeText(block).includes(claim)
    );
    if (blockIndex === -1) return saveAuthored(seedEditor);

    const blockText = nodeText(blocks[blockIndex]);
    const from = blockText.indexOf(claim);
    if (from === -1) return saveAuthored(seedEditor);

    // Fixed change id renders identically on the server and client and groups
    // the deletion and replacement insertion into one reviewable suggestion.
    const reason = 'Use 48% October figure';

    authoredPropose(
      seedEditor,
      (tx) => {
        const anchor = tx.state.doc.point([blockIndex, 0], from);
        const focus = tx.state.doc.point([blockIndex, 0], from + claim.length);
        if (anchor && focus) {
          insertText(tx, 'fell 48% in October', { anchor: focus, focus });
          deleteRange(tx, { anchor, focus });
        }
      },
      { data: { authorId: aiUser.id, reason }, id: 'ai-results-metric' }
    );

    return saveAuthored(seedEditor);
  } finally {
    seedEditor.destroy();
  }
}

const SEEDED_AI_VALUE = createSeededAIValue();

const AI_DEMO_MARK_BUTTONS = [
  { icon: <BoldIcon />, plugin: BoldPlugin, tooltip: 'Bold' },
  { icon: <ItalicIcon />, plugin: ItalicPlugin, tooltip: 'Italic' },
  { icon: <UnderlineIcon />, plugin: UnderlinePlugin, tooltip: 'Underline' },
  { icon: <Code2Icon />, plugin: CodePlugin, tooltip: 'Code' },
] as const;

function AIDemoToolbar({
  chatOpen,
  onChatOpenChange,
}: {
  chatOpen: boolean;
  onChatOpenChange: (open: boolean) => void;
}) {
  const chatLabel = chatOpen ? 'Hide agent chat' : 'Open agent chat';

  return (
    <FixedToolbar className="h-11 rounded-none">
      <ToolbarGroup>
        <UndoToolbarButton />
        <RedoToolbarButton />
      </ToolbarGroup>
      <ToolbarGroup>
        <AIToolbarButton tooltip="AI commands" />
      </ToolbarGroup>
      <ToolbarGroup>
        <InsertToolbarButton />
        <TurnIntoToolbarButton />
      </ToolbarGroup>
      <ToolbarGroup>
        {AI_DEMO_MARK_BUTTONS.map(({ icon, plugin, tooltip }) => (
          <MarkToolbarButton key={tooltip} plugin={plugin} tooltip={tooltip}>
            {icon}
          </MarkToolbarButton>
        ))}
      </ToolbarGroup>
      <ToolbarGroup>
        <NumberedListToolbarButton />
        <BulletedListToolbarButton />
        <LinkToolbarButton />
        <TableToolbarButton />
      </ToolbarGroup>
      <ToolbarGroup>
        <CommentToolbarButton />
        <AllCommentsButton />
        <ModeToolbarButton />
      </ToolbarGroup>
      <div className="in-data-[overflow=true]/fixed-toolbar:hidden grow" />
      <div className="order-last me-1 flex shrink-0 items-center">
        <ToolbarButton
          aria-expanded={chatOpen}
          aria-label={chatLabel}
          className="gap-1.5 px-2"
          data-slot="agent-chat-toggle"
          onClick={() => onChatOpenChange(!chatOpen)}
          pressed={chatOpen}
          tooltip={chatLabel}
        >
          <PanelRightIcon />
          Agent
        </ToolbarButton>
      </div>
    </FixedToolbar>
  );
}

function AIDemoWorkspace({
  access,
  browserWebMCPEnabled,
  chatOpen,
  onAccessChange,
  onChatOpenChange,
}: {
  access: DemoAgentAccess;
  browserWebMCPEnabled: boolean;
  chatOpen: boolean;
  onAccessChange: (next: DemoAgentAccess) => void;
  onChatOpenChange: (open: boolean) => void;
}) {
  const editableRef = React.useRef<HTMLDivElement>(null);
  const agent = useEditorAI({
    access,
    authorId: aiUser.id,
    lens: aiVisibilityLens,
  });

  return (
    <div className="relative flex h-[504px] min-w-0 md:h-[580px]">
      <EditorFrame className="h-full min-w-0 grow">
        <AIDemoToolbar
          chatOpen={chatOpen}
          onChatOpenChange={onChatOpenChange}
        />
        <SuggestionReviewBar align="editor" compact showViewToggle={false} />
        <EditorContainer
          ref={(el) => {
            editableRef.current =
              (el?.querySelector(
                '[data-editor="true"]'
              ) as HTMLDivElement | null) ?? el;
          }}
        >
          <Editor />
          <AiCaret
            agent={chatOpen ? agent : null}
            authorId={aiUser.id}
            editableRef={editableRef}
          />
        </EditorContainer>
      </EditorFrame>
      {chatOpen && (
        <React.Suspense
          fallback={
            <div
              aria-busy="true"
              className="flex w-88 max-w-full shrink-0 items-center justify-center border-s bg-background text-sm text-muted-foreground max-md:absolute max-md:inset-0 max-md:z-50 max-md:w-full max-md:border-s-0 max-md:shadow-lg"
            >
              Loading agent&hellip;
            </div>
          }
        >
          <LazyAgentChat
            access={access}
            agent={agent}
            browserWebMCP={
              browserWebMCPEnabled ? { allow: allowWebMCPDemoTool } : false
            }
            className="w-88 max-w-full shrink-0 border-s max-md:absolute max-md:inset-0 max-md:z-50 max-md:w-full max-md:border-s-0 max-md:shadow-lg"
            initialMessages={AI_DEMO_INITIAL_MESSAGES}
            onAccessChange={onAccessChange}
            onClose={() => onChatOpenChange(false)}
            starterPrompts={AI_DEMO_STARTER_PROMPTS}
          />
        </React.Suspense>
      )}
    </div>
  );
}

export default function AIDemo() {
  const editor = useCreateEditor({
    initialValue: SEEDED_AI_VALUE.value,
    plugins: [
      ...AI_DEMO_PLUGINS,
      AuthoredPlugin.configure({
        insertAfterDelete: true,
        saved: SEEDED_AI_VALUE.ledger,
      }),
    ],
  });
  const [chatOpen, setChatOpen] = React.useState(false);
  const browserWebMCPEnabled = React.useSyncExternalStore(
    subscribeNoop,
    getWebMCPDemoFlag,
    getServerWebMCPDemoFlag
  );
  const defaultAccess = React.useSyncExternalStore(
    subscribeNoop,
    getInitialAccessFlag,
    getServerAccessFlag
  );
  const [accessOverride, setAccessOverride] =
    React.useState<DemoAgentAccess | null>(null);
  const access = accessOverride ?? defaultAccess;

  return (
    <UserDirectoryProvider initialUsers={AI_DEMO_USERS}>
      <EditorRoot editor={authoredEditor(editor)}>
        <AIDemoWorkspace
          access={access}
          browserWebMCPEnabled={browserWebMCPEnabled}
          chatOpen={chatOpen}
          onAccessChange={setAccessOverride}
          onChatOpenChange={setChatOpen}
        />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
