import * as React from 'react';

import type { Descendant, Editor, ElementNode, NodeKey } from '../../../core';
import {
  type AILockedBlockRef,
  type AIVisibilityLens,
  type EditorAgent,
  type EditorToolDefinition,
  registerEditorTools as registerHeadlessEditorTools,
  type RegisterEditorToolsOptions,
  type WebMCPProducerContext,
} from '../../../features/ai';

/** Mode controlling whether AI edits apply as detached drafts or tracked suggestions. */
export type AIDraftMode = 'detached' | 'suggestion';

/** Lifecycle status of an active AI plugin draft session. */
export type AIPluginStatus = 'idle' | 'reviewing' | 'streaming';

/** Lifecycle status of a workspace AI chat and edit session. */
export type WorkspaceAiSessionStatus =
  | 'error'
  | 'idle'
  | 'review'
  | 'streaming';

/** Outcome returned when applying, aborting, or refusing an AI draft action. */
export type AIDraftActionResult =
  | Readonly<{ changeId?: string; status: 'applied' }>
  | Readonly<{
      refusal?: unknown;
      status: 'aborted' | 'empty' | 'refused' | 'stale';
    }>;

/** Immutable snapshot of the active AI draft anchor, nodes, error, and status. */
export type AIDraftSnapshot = Readonly<{
  anchorKey: NodeKey | null;
  changeId: string | null;
  draftNodes: readonly ElementNode[];
  error: string | null;
  mode: AIDraftMode | null;
  root: string | undefined;
  sourceText: string;
  status: AIPluginStatus;
}>;

/** Markdown payload paired with a table cell reference for AI draft edits. */
export type AIDraftTableCellRecord = Readonly<{
  markdown: string;
  ref: string;
}>;

/** Comment content and optional block reference matched during an AI draft. */
export type AIDraftCommentMatch = Readonly<{
  blockRef?: string;
  content: string;
}>;

/** Options configuring an AI draft session, author, mode, and locked targets. */
export type AIDraftSessionOptions = Readonly<{
  allowRemoteMediaUrl?: (url: string) => boolean;
  authorId: string;
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
  mode: AIDraftMode;
  tableCells?: readonly AILockedBlockRef[];
}>;

/** Mutable React plugin state for the AI popover, active draft, and preview flags. */
export type AIPluginState = {
  anchorKey: NodeKey | null;
  authorId: string;
  changeId: string | null;
  draftNodes: readonly ElementNode[];
  error: string | null;
  mode: AIDraftMode | null;
  open: boolean;
  showChanges: boolean;
  sourceText: string;
  status: AIPluginStatus;
  turnCount: number;
};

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
  aiExportContextMarkdown,
  aiFindCommentRange,
  aiFinish,
  aiHide,
  AIPlugin,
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
} from './AIPlugin';

export {
  copilotAccept,
  copilotAcceptNextWord,
  copilotIsSuggested,
  CopilotPlugin,
  copilotReject,
  copilotSetBlockSuggestion,
  copilotStop,
  copilotTriggerSuggestion,
} from './CopilotPlugin';
export { getSuggestionPlainText } from './copilotInline.internal';

/** Entry describing an editor agent tool registered with WebMCP. */
export interface RegisteredWebMCPTool {
  readonly agent: EditorAgent;
  readonly definition: EditorToolDefinition;
  readonly execute: (
    input: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  readonly name: string;
}

const WEB_MCP_TOOL_REGISTRY = new Map<string, RegisteredWebMCPTool>();

/** Returns the map of editor agent tools currently registered with WebMCP. */
export function getRegisteredWebMCPTools(): ReadonlyMap<
  string,
  RegisteredWebMCPTool
> {
  return WEB_MCP_TOOL_REGISTRY;
}

const isWebMCPProducerContext = (
  value: unknown
): value is WebMCPProducerContext =>
  typeof value === 'object' &&
  value !== null &&
  'registerTool' in value &&
  typeof (value as { registerTool?: unknown }).registerTool === 'function';

function resolveDefaultBrowserModelContext(): WebMCPProducerContext | null {
  if (typeof document !== 'undefined') {
    const docContext: unknown = Reflect.get(document, 'modelContext');
    if (isWebMCPProducerContext(docContext)) return docContext;
  }
  if (typeof navigator !== 'undefined') {
    const navContext: unknown = Reflect.get(navigator, 'modelContext');
    if (isWebMCPProducerContext(navContext)) return navContext;
  }
  return null;
}

/** Browser-aware WebMCP tool registration resolving document/navigator modelContext when omitted. */
export function registerEditorTools(
  agent: EditorAgent,
  options: RegisterEditorToolsOptions
): () => void {
  const modelContext =
    options.modelContext === undefined
      ? resolveDefaultBrowserModelContext()
      : options.modelContext;
  return registerHeadlessEditorTools(agent, {
    ...options,
    modelContext,
  });
}

export {
  useEditorAgent,
  useEditorAgentCaretGeometry,
  useEditorAgentPresence,
  useWebMCP,
} from './useEditorAgent';
export {
  useWorkspaceAiSession,
  type UseWorkspaceAiSessionOptions,
  type UseWorkspaceAiSessionResult,
} from './useWorkspaceAiSession';
