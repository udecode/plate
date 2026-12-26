import type * as React from 'react';

import type { Descendant, Editor, NodeKey } from '../../../core';
import type {
  AIVisibilityLens,
  RegisterEditorToolsOptions,
} from '../../../features/ai';
import type {
  AIDraftActionResult,
  AIDraftCommentMatch,
  AIDraftMode,
  AIDraftSessionOptions,
  AIDraftSnapshot,
  AIDraftTableCellRecord,
  AIPluginStatus,
} from '../../../features/ai/aiDraftSession';

export type {
  AIDraftActionResult,
  AIDraftCommentMatch,
  AIDraftMode,
  AIDraftSessionOptions,
  AIDraftSnapshot,
  AIDraftTableCellRecord,
  AIPluginStatus,
};

/** Lifecycle status of a workspace AI chat and edit session. */
export type WorkspaceAiSessionStatus =
  | 'error'
  | 'idle'
  | 'review'
  | 'streaming';

/** Options passed when starting a new AI draft session through the plugin. */
export type AIPluginStartOptions = Omit<AIDraftSessionOptions, 'authorId'> &
  Readonly<{
    authorId?: string;
    preserveShowChanges?: boolean;
  }>;

/** Result returned when starting an AI draft session, either started or refused. */
export type AIPluginStartResult =
  | Readonly<{
      sessionId: number;
      snapshot: AIDraftSnapshot;
      status: 'started';
    }>
  | Readonly<{
      refusal?: unknown;
      status: 'refused';
    }>;

/** Prompt, editor instance, and abort signal passed to a custom copilot completer. */
export type CopilotCompleteContext = Readonly<{
  editor: Editor;
  prompt: string;
  signal: AbortSignal;
}>;

/** Return value accepted from a copilot completion callback or async stream. */
export type CopilotCompletionResult =
  | AsyncIterable<string>
  | Promise<AsyncIterable<string> | string | null | undefined>
  | string
  | null
  | undefined;

/** Configuration specifying either a custom completer or HTTP endpoint for copilot. */
export type CopilotCompleteOptions =
  | Readonly<{
      api?: never;
      body?: never;
      complete: (context: CopilotCompleteContext) => CopilotCompletionResult;
      credentials?: never;
      fetch?: never;
      headers?: never;
      onError?: (error: Error) => void;
      onFinish?: (prompt: string, completion: string) => void;
      onResponse?: never;
      prompt?: string;
    }>
  | Readonly<{
      api: string;
      body?: Record<string, unknown> | (() => Record<string, unknown>);
      complete?: never;
      credentials?: RequestCredentials;
      fetch?: (
        input: RequestInfo | URL,
        init?: RequestInit
      ) => Promise<Response>;
      headers?: HeadersInit;
      onError?: (error: Error) => void;
      onFinish?: (prompt: string, completion: string) => void;
      onResponse?: (response: Response) => Promise<void> | void;
      prompt?: string;
    }>;

/** Options for registering editor tools with the browser WebMCP registry. */
export type UseWebMCPOptions = RegisterEditorToolsOptions &
  Readonly<{ enabled?: boolean }>;

/** Viewport bounding box coordinates for an AI agent caret or selection highlight. */
export type EditorAgentCaretRect = Readonly<{
  bottom: number;
  height: number;
  left: number;
  right: number;
  top: number;
  width: number;
}>;

/** Measured selection rectangles, focus caret, and clip bounds for an AI agent. */
export type EditorAgentCaretGeometry = Readonly<{
  clipRect: EditorAgentCaretRect;
  focusRect: EditorAgentCaretRect | null;
  rects: readonly EditorAgentCaretRect[];
  visible: Readonly<{
    focusRect: EditorAgentCaretRect | null;
    rects: readonly EditorAgentCaretRect[];
  }> | null;
}>;

/** Plugin state managing copilot completion text, trigger rules, and abort control. */
export type CopilotPluginState = {
  abortController: AbortController | null;
  autoTriggerQuery: (options: { editor: Editor }) => boolean;
  completeOptions: CopilotCompleteOptions | null;
  completion: string | null;
  debounceDelay: number;
  error: Error | null;
  getNextWord: (options: { text: string }) => {
    firstWord: string;
    remainingText: string;
  };
  getPrompt: (options: { editor: Editor }) => string;
  isLoading: boolean;
  lens: AIVisibilityLens;
  renderGhostText: (() => React.ReactNode) | null;
  shouldAbort: boolean;
  suggestionNodeKey: NodeKey | null;
  suggestionNodes: readonly Descendant[];
  suggestionText: string | null;
  triggerQuery: (options: { editor: Editor }) => boolean;
};

/** React plugin for interactive AI drafting, streaming previews, and review actions. */
export {
  aiAccept,
  aiApply,
  type AIDefinition,
  aiDiscard,
  aiFindCommentRange,
  aiFinish,
  aiHide,
  AIPlugin,
  type AIPluginState,
  aiPush,
  aiPushTableCell,
  aiReject,
  aiReset,
  aiSet,
  aiSetError,
  aiSetShowChanges,
  aiShow,
  aiStart,
  aiStop,
  aiSuggest,
  aiToggleShowChanges,
  getAIOwnerEditor,
  getAIPluginState,
} from './AIPlugin';

export {
  copilotAccept,
  copilotAcceptNextWord,
  CopilotPlugin,
  copilotReject,
  copilotSetBlockSuggestion,
  copilotStop,
  copilotTriggerSuggestion,
} from './CopilotPlugin';

export {
  registerEditorTools,
  useEditorAgent,
  useEditorAgentCaretGeometry,
  useEditorAgentPresence,
  useWebMCP,
} from './useEditorAgent';
export {
  type InlineAIAsk,
  type InlineAIBlockRef,
  type InlineAIChat,
  type InlineAIChatStatus,
  type InlineAICommentPayload,
  type InlineAIControllerSendPayload,
  type InlineAIIntent,
  type InlineAIRequestContext,
  type InlineAIStreamSink,
  type InlineAITableCellPayload,
  useInlineAIController,
  type UseInlineAIControllerOptions,
  type UseInlineAIControllerResult,
} from './useInlineAIController';
export {
  useWorkspaceAiSession,
  type UseWorkspaceAiSessionOptions,
  type UseWorkspaceAiSessionResult,
  type WorkspaceAiPreparedTurn,
} from './useWorkspaceAiSession';
