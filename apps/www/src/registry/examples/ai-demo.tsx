'use client';

import { MessageSquareTextIcon } from 'lucide-react';
import type { EditorAgentAccess } from 'platejs/ai';
import { useEditorAgent } from 'platejs/ai/react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { AgentChat } from '@/registry/components/editor/agent-chat';
import { AiCaret } from '@/registry/components/editor/ai-caret';
import { aiVisibilityFilter } from '@/registry/components/editor/ai-config';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EditorKit } from '@/registry/components/editor/plugins';
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { aiValue } from './values/ai-value';

const AI_DEMO_USERS = {
  local: { id: 'local', name: 'You' },
  [aiUser.id]: aiUser,
};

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
  const agent = useEditorAgent({
    access,
    authorId: aiUser.id,
    comments: true,
    debug: process.env.NODE_ENV === 'development',
    filter: aiVisibilityFilter,
    ink: true,
  });

  return (
    <div className="relative flex h-[650px] min-w-0">
      <EditorFrame className="h-full min-w-0 grow">
        <EditorContainer>
          <Editor ref={editableRef} />
          <AiCaret agent={chatOpen ? agent : null} editableRef={editableRef} />
        </EditorContainer>
      </EditorFrame>
      {chatOpen ? (
        <div className="flex w-80 shrink-0 flex-col border-s bg-background max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-20 max-md:shadow-lg">
          <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
            <span className="text-muted-foreground">Agent mode</span>
            <div className="inline-flex rounded-md border p-0.5">
              <button
                className={`rounded-xs px-2 py-0.5 text-xs ${
                  access === 'suggest'
                    ? 'bg-secondary font-medium text-foreground'
                    : 'text-muted-foreground'
                }`}
                data-agent-access="suggest"
                onClick={() => onAccessChange('suggest')}
                type="button"
              >
                Suggest
              </button>
              <button
                className={`rounded-xs px-2 py-0.5 text-xs ${
                  access === 'edit'
                    ? 'bg-secondary font-medium text-foreground'
                    : 'text-muted-foreground'
                }`}
                data-agent-access="edit"
                onClick={() => onAccessChange('edit')}
                type="button"
              >
                Direct
              </button>
            </div>
          </div>
          <AgentChat
            access={access}
            agent={agent}
            browserWebMCP={
              browserWebMCPEnabled ? { allow: allowWebMCPDemoTool } : false
            }
            className="min-h-0 flex-1"
            onClose={() => onChatOpenChange(false)}
          />
        </div>
      ) : (
        <Button
          aria-label="Open agent chat"
          className="absolute end-4 top-14 z-30 bg-background shadow-sm"
          data-slot="agent-chat-toggle"
          onClick={() => onChatOpenChange(true)}
          size="sm"
          variant="outline"
        >
          <MessageSquareTextIcon />
          Agent
        </Button>
      )}
    </div>
  );
}

export default function AIDemo() {
  const editor = useCreateEditor({
    plugins: [...EditorKit, ...DiscussionKit],
    initialValue: aiValue,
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
