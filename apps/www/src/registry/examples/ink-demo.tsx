'use client';

import { MessageSquareTextIcon, SettingsIcon } from 'lucide-react';
import type { InitialValue, Value } from 'platejs';
import { useEditorAgent } from 'platejs/ai/react';
import type { SavedComments } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  AgentChat,
  type AgentChatInkRequest,
} from '@/registry/components/editor/agent-chat';
import { aiVisibilityFilter } from '@/registry/components/editor/ai-config';
import {
  AllCommentsButton,
  CommentToolbarButton,
} from '@/registry/components/editor/comment-toolbar-button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { DrawToolbarButton } from '@/registry/components/editor/draw-toolbar-button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import { InkKit } from '@/registry/components/editor/ink';
import { registerInkSendHandler } from '@/registry/components/editor/ink-dock';
import { InkSwitchToolbarButton } from '@/registry/components/editor/ink-switch-toolbar-button';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { EditorKit } from '@/registry/components/editor/plugins';
import { SettingsDialog } from '@/registry/components/editor/settings-dialog';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { aiUser } from '@/registry/components/editor/use-chat';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

const VALUE_KEY = 'ink-demo-value';

const INK_USERS: Readonly<Record<string, UserProfile>> = {
  alice: { id: 'alice', name: 'Alice' },
  [aiUser.id]: aiUser,
};

type SavedInkDemoState = Readonly<{
  comments: SavedComments;
  document: InitialValue;
}>;

const EMPTY_COMMENTS: SavedComments = {
  anchors: {},
  threads: [],
};

const initialValue = [
  { children: [{ text: 'Pen markup' }], level: 2, type: 'heading' },
  {
    children: [
      {
        text: 'Turn on Draw and mark these words with a pen or the mouse. Ask ',
      },
      {
        children: [{ text: '' }],
        label: 'Ada Lovelace',
        ref: 'ada',
        type: 'mention',
      },
      {
        text: ' to review a circled word, strike through a phrase, or write a note in the margin. A finger still scrolls, and typing keeps working while Draw is on.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    type: 'image',
    url: 'https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=600&auto=format&fit=crop&ixlib=rb-4.0.3&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D',
    width: '50%',
  },
  {
    children: [
      {
        text: 'Ink is saved in the document alongside comment threads. Marks stay attached as you edit text or resize the photo, and deleting marked text or the photo deletes its ink cleanly with Cmd+Z undo. Click Send on the ink dock to send rough markup to the document agent for suggestions and anchored comments.',
      },
    ],
    type: 'paragraph',
  },
] as Value;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const parseSavedComments = (value: unknown): SavedComments =>
  isPlainRecord(value) &&
  Array.isArray(value.threads) &&
  isPlainRecord(value.anchors)
    ? (value as SavedComments)
    : EMPTY_COMMENTS;

const isSavedDocument = (value: unknown): value is InitialValue =>
  (Array.isArray(value) && value.length > 0) ||
  (isPlainRecord(value) &&
    Array.isArray(value.children) &&
    value.children.length > 0);

const parseSavedInkDemo = (raw: string | null): SavedInkDemoState => {
  if (!raw) {
    return { comments: EMPTY_COMMENTS, document: initialValue };
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (isPlainRecord(parsed) && 'document' in parsed) {
      return {
        comments: parseSavedComments(parsed.comments),
        document: isSavedDocument(parsed.document)
          ? parsed.document
          : initialValue,
      };
    }

    return {
      comments: EMPTY_COMMENTS,
      document: isSavedDocument(parsed) ? parsed : initialValue,
    };
  } catch {
    return { comments: EMPTY_COMMENTS, document: initialValue };
  }
};

const subscribe = () => () => {};
const getServerSnapshot = () => undefined;

export default function InkDemo() {
  const saved = React.useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(VALUE_KEY),
    getServerSnapshot
  );

  if (saved === undefined) return null;

  return <InkDemoEditor initialState={parseSavedInkDemo(saved)} />;
}

function InkDemoEditor({ initialState }: { initialState: SavedInkDemoState }) {
  const editor = useCreateEditor({
    initialValue: initialState.document,
    plugins: [
      ...EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin),
      ...DiscussionKit,
      CommentsPlugin.configure({
        initialState: {
          initialComments: initialState.comments,
        },
      }),
      ...InkKit,
    ],
    userId: 'alice',
  });

  const persist = React.useCallback(() => {
    const comments = editor.plugin(CommentsPlugin).api;

    localStorage.setItem(
      VALUE_KEY,
      JSON.stringify({
        comments: {
          anchors: comments.anchors(),
          threads: comments.getThreads(),
        },
        document: editor.read.value(),
      })
    );
  }, [editor]);

  React.useEffect(() => {
    const comments = editor.plugin(CommentsPlugin).api;
    const stopThreads = comments.subscribeThreads(persist);
    const stopAnchors = comments.subscribeAnchors(persist);

    return () => {
      stopThreads();
      stopAnchors();
    };
  }, [editor, persist]);

  const [chatOpen, setChatOpen] = React.useState(false);
  const [pendingInkRequests, setPendingInkRequests] = React.useState<
    readonly AgentChatInkRequest[]
  >([]);
  const nextInkRequestIdRef = React.useRef(1);

  React.useEffect(
    () =>
      registerInkSendHandler(editor, (request) => {
        const id = nextInkRequestIdRef.current;

        nextInkRequestIdRef.current += 1;
        setChatOpen(true);
        setPendingInkRequests((current) => [...current, { id, ...request }]);
      }),
    [editor]
  );

  const handleInkRequestHandled = React.useCallback((id: number) => {
    setPendingInkRequests((current) =>
      current.filter((request) => request.id !== id)
    );
  }, []);

  const handleCloseChat = React.useCallback(() => {
    setChatOpen(false);
    setPendingInkRequests([]);
  }, []);

  return (
    <div className="flex h-full flex-col">
      <UserDirectoryProvider initialUsers={INK_USERS}>
        <EditorRoot editor={editor} onValueChange={persist}>
          <FixedToolbar className="justify-start rounded-none">
            <ToolbarGroup>
              <DrawToolbarButton />
              <InkSwitchToolbarButton />
              <ModeToolbarButton />
              <CommentToolbarButton />
              <AllCommentsButton />
              <SettingsDialog
                trigger={
                  <ToolbarButton aria-label="AI Settings" tooltip="AI Settings">
                    <SettingsIcon />
                  </ToolbarButton>
                }
              />
            </ToolbarGroup>
          </FixedToolbar>
          <div className="relative flex min-h-0 flex-1">
            <EditorFrame className="min-h-0 min-w-0 flex-1">
              <EditorContainer>
                <Editor />
              </EditorContainer>
            </EditorFrame>
            {chatOpen ? (
              <InkDemoAgentChat
                onClose={handleCloseChat}
                onInkRequestHandled={handleInkRequestHandled}
                pendingInkRequest={pendingInkRequests[0] ?? null}
              />
            ) : (
              <>
                <InkDemoAgentHost />
                <Button
                  aria-label="Open agent chat"
                  className="absolute end-4 top-3 z-30 bg-background shadow-sm"
                  data-slot="agent-chat-toggle"
                  onClick={() => setChatOpen(true)}
                  size="sm"
                  variant="outline"
                >
                  <MessageSquareTextIcon />
                  Agent
                </Button>
              </>
            )}
          </div>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}

const useInkDemoAgent = () =>
  useEditorAgent({
    access: 'suggest',
    authorId: aiUser.id,
    comments: true,
    debug: process.env.NODE_ENV === 'development',
    filter: aiVisibilityFilter,
    ink: true,
  });

function InkDemoAgentHost() {
  useInkDemoAgent();

  return null;
}

function InkDemoAgentChat({
  onClose,
  onInkRequestHandled,
  pendingInkRequest,
}: {
  onClose: () => void;
  onInkRequestHandled: (id: number) => void;
  pendingInkRequest: AgentChatInkRequest | null;
}) {
  const agent = useInkDemoAgent();

  return (
    <AgentChat
      agent={agent}
      className="w-80 shrink-0 border-s max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-20 max-md:shadow-lg"
      onClose={onClose}
      onInkRequestHandled={onInkRequestHandled}
      pendingInkRequest={pendingInkRequest}
    />
  );
}
