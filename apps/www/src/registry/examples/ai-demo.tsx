'use client';

import type { UIMessage } from 'ai';
import {
  BoldIcon,
  Code2Icon,
  ItalicIcon,
  MessageSquareTextIcon,
  UnderlineIcon,
} from 'lucide-react';
import { createEditorView } from 'platejs';
import type { EditorAgentAccess } from 'platejs/ai';
import { useEditorAgent } from 'platejs/ai/react';
import { useAuthoredGroups } from 'platejs/authored/react';
import {
  BoldPlugin,
  CodePlugin,
  createEditor,
  EditorRoot,
  ItalicPlugin,
  UnderlinePlugin,
} from 'platejs/react';
import * as React from 'react';

import {
  AgentChat,
  type AgentChatStarterPrompt,
} from '@/registry/components/editor/agent-chat';
import { AiCaret } from '@/registry/components/editor/ai-caret';
import { aiVisibilityLens } from '@/registry/components/editor/ai-config';
import { AIToolbarButton } from '@/registry/components/editor/ai-toolbar-button';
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
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { InsertToolbarButton } from '@/registry/components/editor/insert-toolbar-button';
import { LinkToolbarButton } from '@/registry/components/editor/link-toolbar-button';
import {
  BulletedListToolbarButton,
  NumberedListToolbarButton,
} from '@/registry/components/editor/list-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { EditorKit } from '@/registry/components/editor/plugins';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { TableToolbarButton } from '@/registry/components/editor/table-toolbar-button';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { TurnIntoToolbarButton } from '@/registry/components/editor/turn-into-toolbar-button';
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { AI_VALUE_RESULTS, aiValue } from './values/ai-value';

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
const getInitialAccessFlag = (): EditorAgentAccess =>
  new URLSearchParams(window.location.search).get('access') === 'edit'
    ? 'edit'
    : 'suggest';
const getServerAccessFlag = (): EditorAgentAccess => 'suggest';

const AI_DEMO_PLUGINS = [
  ...EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin),
  ...DiscussionKit,
];

function createSeededAIValue() {
  const seedEditor = createEditor({
    plugins: AI_DEMO_PLUGINS,
    initialValue: aiValue,
  });
  const claim = 'dropped by half';
  const from = AI_VALUE_RESULTS.indexOf(claim);

  // Fixed change ids render identically on the server and client and group
  // into one replacement edit with both delete and insert marks.
  const aiView = createEditorView(seedEditor, { authorId: aiUser.id });
  const reason = 'Use 48% October figure';

  aiView.update((tx) => {
    tx.history.skip();
    tx.authored.propose({
      changeId: 'ai-results-metric-delete',
      data: { reason },
    });
    tx.text.delete({
      at: {
        anchor: { offset: from, path: [3, 0] },
        focus: { offset: from + claim.length, path: [3, 0] },
      },
    });
  });
  aiView.update((tx) => {
    tx.history.skip();
    tx.authored.propose({
      changeId: 'ai-results-metric-insert',
      data: { reason },
    });
    // The proposed deletion splits the leaf, so [3, 1] is the struck claim.
    tx.text.insert('fell 48% in October', {
      at: { offset: claim.length, path: [3, 1] },
    });
  });

  return seedEditor.read.value();
}

function createAIDemoEditor() {
  return createEditor({
    plugins: AI_DEMO_PLUGINS,
    initialValue: createSeededAIValue(),
  });
}

function AIDemoToolbar({
  chatOpen,
  onChatOpenChange,
}: {
  chatOpen: boolean;
  onChatOpenChange: (open: boolean) => void;
}) {
  const chatLabel = chatOpen ? 'Hide agent chat' : 'Open agent chat';

  return (
    <FixedToolbar className="h-11 rounded-none [&_[data-slot=fixed-toolbar-overflow]]:ms-0">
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
        <MarkToolbarButton plugin={BoldPlugin} tooltip="Bold">
          <BoldIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={ItalicPlugin} tooltip="Italic">
          <ItalicIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={UnderlinePlugin} tooltip="Underline">
          <UnderlineIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={CodePlugin} tooltip="Code">
          <Code2Icon />
        </MarkToolbarButton>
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
      <div className="order-last ms-auto me-1 flex shrink-0 items-center">
        <ToolbarButton
          aria-expanded={chatOpen}
          aria-label={chatLabel}
          className="gap-1.5 px-2"
          data-slot="agent-chat-toggle"
          onClick={() => onChatOpenChange(!chatOpen)}
          pressed={chatOpen}
          tooltip={chatLabel}
        >
          <MessageSquareTextIcon />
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
  access: EditorAgentAccess;
  browserWebMCPEnabled: boolean;
  chatOpen: boolean;
  onAccessChange: (next: EditorAgentAccess) => void;
  onChatOpenChange: (open: boolean) => void;
}) {
  const editableRef = React.useRef<HTMLDivElement>(null);
  const pendingSuggestionCount = useAuthoredGroups().length;
  const agent = useEditorAgent({
    access,
    authorId: aiUser.id,
    comments: true,
    ink: true,
    lens: aiVisibilityLens,
  });

  return (
    <div className="relative flex h-[650px] min-w-0">
      <EditorFrame className="h-full min-w-0 grow max-sm:[&_div:has(>[data-discussion-block-trigger])]:hidden">
        <AIDemoToolbar
          chatOpen={chatOpen}
          onChatOpenChange={onChatOpenChange}
        />
        <SuggestionReviewBar
          className={[
            'flex-nowrap! max-sm:min-h-10 max-sm:px-4! max-sm:py-1',
            'sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))]! sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]!',
            'max-md:[&_button]:h-7 max-md:[&_button]:min-h-0 max-md:[&_button]:min-w-7',
            '[&_.sr-only]:not-sr-only! [&_[aria-label^="Accept"]]:px-2! [&_[aria-label^="Reject"]]:px-2!',
            '[&_[data-slot=suggestion-review-more]]:hidden',
            '[&>div:first-child>span:first-child]:hidden',
            pendingSuggestionCount <= 1 ? '[&>div:first-child]:hidden' : '',
            '[&_[data-slot=suggestion-review-meta]>span:nth-child(2)]:hidden!',
            '[&_[data-slot=suggestion-review-meta]>span:has([data-slot=suggestion-review-reason])]:block!',
            '[&_[data-slot=suggestion-review-reason]]:block!',
          ]
            .filter(Boolean)
            .join(' ')}
          showViewToggle={false}
        />
        <EditorContainer>
          <Editor
            ref={editableRef}
            className="max-sm:[&_:is(th,td)]:whitespace-nowrap [&_[data-table-scroll]]:pt-3 [&_[data-table-scroll]]:pb-2 max-sm:[&_div:has(>[data-slot=callout-body])]:pe-0! max-sm:[&_table]:table-auto!"
          />
          <AiCaret agent={chatOpen ? agent : null} editableRef={editableRef} />
        </EditorContainer>
      </EditorFrame>
      {chatOpen && (
        <AgentChat
          access={access}
          agent={agent}
          browserWebMCP={
            browserWebMCPEnabled ? { allow: allowWebMCPDemoTool } : false
          }
          className="w-88 max-w-full shrink-0 border-s max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-50 max-md:shadow-lg"
          initialMessages={AI_DEMO_INITIAL_MESSAGES}
          onAccessChange={onAccessChange}
          onClose={() => onChatOpenChange(false)}
          starterPrompts={AI_DEMO_STARTER_PROMPTS}
        />
      )}
    </div>
  );
}

export default function AIDemo() {
  const [editor] = React.useState(createAIDemoEditor);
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
    React.useState<EditorAgentAccess | null>(null);
  const access = accessOverride ?? defaultAccess;

  return (
    <UserDirectoryProvider initialUsers={AI_DEMO_USERS}>
      <EditorRoot editor={editor} authored={{ intent: 'edit' }}>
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
