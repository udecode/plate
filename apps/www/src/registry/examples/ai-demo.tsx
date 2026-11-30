'use client';

import { MessageSquareTextIcon } from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { AgentChat } from '@/registry/components/editor/agent-chat';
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

  return (
    <UserDirectoryProvider initialUsers={AI_DEMO_USERS}>
      <EditorRoot editor={editor} authored={{ intent: 'edit' }}>
        <div className="relative flex h-[650px] min-w-0">
          <EditorFrame className="h-full min-w-0 grow">
            <EditorContainer>
              <Editor />
            </EditorContainer>
          </EditorFrame>
          {chatOpen ? (
            <AgentChat
              browserWebMCP={
                browserWebMCPEnabled ? { allow: allowWebMCPDemoTool } : false
              }
              className="w-80 shrink-0 border-s max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-20 max-md:shadow-lg"
              onClose={() => setChatOpen(false)}
            />
          ) : (
            <Button
              aria-label="Open agent chat"
              className="absolute end-4 top-14 z-30 bg-background shadow-sm"
              data-slot="agent-chat-toggle"
              onClick={() => setChatOpen(true)}
              size="sm"
              variant="outline"
            >
              <MessageSquareTextIcon />
              Agent
            </Button>
          )}
        </div>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
