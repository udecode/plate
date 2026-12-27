export type {
  AIDraftActionResult,
  AIDraftCommentMatch,
  AIDraftMode,
  AIDraftSessionOptions,
  AIDraftSnapshot,
  AIDraftTableCellRecord,
  AIPluginStatus,
} from '../../../features/ai/aiDraftSession';

export type {
  CopilotCompleteContext,
  CopilotCompleteOptions,
  CopilotCompletionResult,
} from '../../../features/ai/BaseCopilotPlugin';

/** React plugin for interactive AI drafting, streaming previews, and review actions. */
export {
  aiAccept,
  aiApply,
  aiDiscard,
  aiFindCommentRange,
  aiFinish,
  aiHide,
  AIPlugin,
  type AIPluginStartOptions,
  type AIPluginStartResult,
  type AIPluginState,
  aiPush,
  aiPushTableCell,
  aiReject,
  aiReset,
  aiSet,
  aiSetError,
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
  type UseWebMCPOptions,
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
