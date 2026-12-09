'use client';

import { AgentArtifactWorkspace } from '@/registry/components/editor/agent-artifact-workspace';
import {
  CHAT_DOC_ARTIFACTS,
  CHAT_DOC_MESSAGES,
  CHAT_DOC_REVIEW_COMMENTS,
  CHAT_DOC_STARTER,
  CHAT_DOC_USERS,
  scriptChatDocTurn,
} from '@/registry/examples/values/chat-doc-artifact-presets';

export function ChatDocArtifactDemo() {
  return (
    <div className="h-[min(660px,calc(100dvh-2rem))] min-h-[520px] w-full in-data-[block-preview]:h-full in-data-[block-preview]:min-h-0 sm:p-3">
      <AgentArtifactWorkspace
        artifacts={CHAT_DOC_ARTIFACTS}
        className="border-y shadow-xs sm:rounded-xl sm:border"
        defaultTier="supervised"
        initialComposer={CHAT_DOC_STARTER}
        initialMessages={CHAT_DOC_MESSAGES}
        onSubmitTurn={scriptChatDocTurn}
        reviewComments={CHAT_DOC_REVIEW_COMMENTS}
        submitLabel="Stream rewrite"
        title="Workspace Sync launch"
        users={CHAT_DOC_USERS}
      />
    </div>
  );
}

export default ChatDocArtifactDemo;
