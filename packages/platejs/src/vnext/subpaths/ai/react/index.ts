import type * as React from 'react';
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type AnyPluginHandle,
  type Descendant,
  definePlugin,
  type Editor,
  type ElementNode,
  type NodeKey,
} from '../../../core';
import {
  type AILockedBlockRef,
  AIPlugin as BaseAIPlugin,
  type AIVisibilityLens,
  createEditorAgent,
  type EditorAgent,
  type EditorAgentOptions,
  type EditorAgentPresence,
  type EditorEditItem,
  type EditorReadBlock,
  type LocalEditorAgent,
  type RegisterEditorToolsOptions,
} from '../../../features/ai';
import { toReactPlugin, useEditor } from '../../react';

export type AIDraftMode = 'detached' | 'suggestion';

export type AIPluginStatus = 'idle' | 'reviewing' | 'streaming';

export type AIDraftActionResult =
  | Readonly<{ changeId?: string; status: 'applied' }>
  | Readonly<{
      refusal?: unknown;
      status: 'aborted' | 'empty' | 'refused' | 'stale';
    }>;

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

export type AIDraftTableCellRecord = Readonly<{
  markdown: string;
  ref: string;
}>;

export type AIDraftCommentMatch = Readonly<{
  blockRef?: string;
  content: string;
}>;

export type AIDraftSessionOptions = Readonly<{
  allowRemoteMediaUrl?: (url: string) => boolean;
  authorId: string;
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
  mode: AIDraftMode;
  tableCells?: readonly AILockedBlockRef[];
}>;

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

export type AIPluginStartOptions = Omit<AIDraftSessionOptions, 'authorId'> &
  Readonly<{
    authorId?: string;
    preserveShowChanges?: boolean;
  }>;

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

export type CopilotCompleteContext = Readonly<{
  editor: Editor;
  prompt: string;
  signal: AbortSignal;
}>;

export type CopilotCompletionResult =
  | AsyncIterable<string>
  | Promise<AsyncIterable<string> | string | null | undefined>
  | string
  | null
  | undefined;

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

export type UseWebMCPOptions = RegisterEditorToolsOptions &
  Readonly<{ enabled?: boolean }>;

export type EditorAgentCaretRect = Readonly<{
  bottom: number;
  height: number;
  left: number;
  right: number;
  top: number;
  width: number;
}>;

export type EditorAgentCaretGeometry = Readonly<{
  clipRect: EditorAgentCaretRect;
  focusRect: EditorAgentCaretRect | null;
  rects: readonly EditorAgentCaretRect[];
  visible: Readonly<{
    focusRect: EditorAgentCaretRect | null;
    rects: readonly EditorAgentCaretRect[];
  }> | null;
}>;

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

type PluginShortcutMap = Readonly<
  Record<
    string,
    null | Readonly<{
      handler?: (ctx: {
        readonly editor: Editor;
        readonly event?: unknown;
        readonly [key: string]: unknown;
      }) => unknown;
      keys?: string | readonly string[];
      priority?: number;
      readonly [key: string]: unknown;
    }>
  >
>;

type AIPluginExtensionConfig = Readonly<{
  initialState?: Partial<AIPluginState> & Readonly<Record<string, unknown>>;
  render?: Readonly<Record<string, unknown>>;
  shortcuts?: PluginShortcutMap;
  slots?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}>;

type CopilotPluginConfig = Readonly<{
  initialState?: Partial<CopilotPluginState>;
  render?: Readonly<Record<string, unknown>>;
  shortcuts?: PluginShortcutMap;
  slots?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}>;

type ExtensibleReactPlugin<
  THandle extends AnyPluginHandle,
  TConfig = AIPluginExtensionConfig,
> = Omit<THandle, 'configure' | 'extend'> & {
  readonly base: THandle;
  readonly configure: (
    config:
      | TConfig
      | ((ctx: { api: any; editor: Editor; store: any }) => TConfig)
  ) => any;
  readonly extend: (
    config:
      | TConfig
      | ((ctx: { api: any; editor: Editor; store: any }) => TConfig)
  ) => ExtensibleReactPlugin<THandle, TConfig>;
  readonly [key: string]: unknown;
};

const wrapExtensible = <
  THandle extends AnyPluginHandle,
  TConfig = AIPluginExtensionConfig,
>(
  base: THandle
): ExtensibleReactPlugin<THandle, TConfig> => {
  const reactPlugin = toReactPlugin(base);
  const wrapped: ExtensibleReactPlugin<THandle, TConfig> = Object.freeze({
    ...reactPlugin,
    base,
    configure: (config: any) =>
      reactPlugin.configure(typeof config === 'function' ? {} : config),
    defaultOptions: base.defaultOptions,
    extend: (config: any) =>
      wrapExtensible<THandle, TConfig>(
        reactPlugin.extend(
          typeof config === 'function' ? {} : config
        ) as unknown as THandle
      ),
    key: base.key,
    of: base.of,
    spec: base.spec,
  }) as unknown as ExtensibleReactPlugin<THandle, TConfig>;
  return wrapped;
};

const ReactAIBase = BaseAIPlugin.extend({
  stateFields: (): AIPluginState & {
    pending: import('../../../features/ai').AIProposal | null;
    streaming: boolean;
  } => ({
    anchorKey: null,
    authorId: 'ai',
    changeId: null,
    draftNodes: [],
    error: null,
    mode: null,
    open: false,
    pending: null,
    showChanges: false,
    sourceText: '',
    status: 'idle',
    streaming: false,
    turnCount: 0,
  }),
});

export const AIPlugin = wrapExtensible(ReactAIBase);

const DEFAULT_COPILOT_OPTIONS: CopilotPluginConfig = {};

const BaseCopilotPlugin = definePlugin({
  api: ({ state }) => ({
    stop: (): void => {
      state.get('abortController')?.abort();
      state.set('abortController', null);
      state.set('isLoading', false);
    },
    triggerSuggestion: async (): Promise<void> => {},
  }),
  commands: ({ state }) => ({
    accept: (): boolean => {
      if (state.get('suggestionNodes').length === 0) return false;
      state.set('suggestionNodes', []);
      state.set('suggestionText', null);
      return true;
    },
    acceptNextWord: (): boolean => false,
    reject: (): boolean => {
      if (state.get('suggestionNodes').length === 0) return false;
      state.set('suggestionNodes', []);
      state.set('suggestionText', null);
      return true;
    },
  }),
  key: 'copilot',
  options: DEFAULT_COPILOT_OPTIONS,
  stateFields: (): CopilotPluginState => ({
    abortController: null,
    autoTriggerQuery: () => false,
    completeOptions: null,
    completion: null,
    debounceDelay: 0,
    error: null,
    getNextWord: ({ text }) => ({ firstWord: text, remainingText: '' }),
    getPrompt: () => '',
    isLoading: false,
    lens: 'allow-all',
    renderGhostText: null,
    shouldAbort: true,
    suggestionNodeKey: null,
    suggestionNodes: [],
    suggestionText: null,
    triggerQuery: () => false,
  }),
});
export const CopilotPlugin = wrapExtensible<
  typeof BaseCopilotPlugin,
  CopilotPluginConfig
>(BaseCopilotPlugin);

export function useEditorAgent(
  options?: Partial<EditorAgentOptions>
): LocalEditorAgent {
  const editor = useEditor();
  return useMemo(
    () =>
      createEditorAgent(editor, {
        authorId: options?.authorId ?? 'ai',
        ...options,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable agent handle per editor & key config
    [editor, options?.access, options?.authorId, options?.prefix]
  );
}

export function useEditorAgentCaretGeometry(
  _agent: EditorAgent | null | undefined,
  _options?: Readonly<{
    editableRef: React.RefObject<HTMLElement | null>;
    editor?: Editor | null;
  }>
): EditorAgentCaretGeometry | null {
  return useState<EditorAgentCaretGeometry | null>(null)[0];
}

const NOOP_SUBSCRIBE = () => () => {};
const GET_NULL_PRESENCE = (): EditorAgentPresence | null => null;

export function useEditorAgentPresence(
  agent?: EditorAgent | null
): EditorAgentPresence | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      agent ? agent.subscribePresence(onStoreChange) : NOOP_SUBSCRIBE(),
    [agent]
  );
  const getSnapshot = useCallback(
    () => (agent ? agent.presence() : null),
    [agent]
  );
  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL_PRESENCE);
}

export function useWebMCP(
  _agent?: EditorAgent | null,
  _options?: UseWebMCPOptions
): void {
  useRef(_agent);
}

export type UseWorkspaceAiSessionOptions<
  TThread = any,
  TTools = any,
  TReply extends Readonly<{ edits?: readonly EditorEditItem[]; text: string }> =
    Readonly<{ edits?: readonly EditorEditItem[]; text: string }>,
  TClient = any,
> = Readonly<{
  activeEditor?: Readonly<{ documentId: string; editor: Editor }> | null;
  activePage?: any;
  actor?: any;
  agentId?: string;
  approvalMode?: any;
  buildSystemInstructions?: (...args: any[]) => string | undefined;
  citationJumpMaxFrames?: number;
  client?: TClient;
  createInitialThread?: () => TThread;
  defaultModelId?: string;
  defaultSettingsForPage?: (pageId: string) => any;
  demoGrant?: any;
  draftThread?: TThread | null;
  editLens?: AIVisibilityLens;
  fallbackRespond?: (...args: any[]) => Promise<TReply> | TReply;
  initialTools?: TTools;
  isAllowedModel?: (modelId: string) => boolean;
  isPage?: boolean;
  jumpToBlockAnchor?: (editor: Editor, anchor: any) => boolean;
  live?: boolean;
  liveAccess?: any;
  model?: string;
  onAttachmentWarning?: (warning: string) => void;
  onCitationJumpSettled?: () => void;
  onThreadDeleted?: (threadId: string) => void;
  onThreadDeleteStarted?: (promise: Promise<void>) => void;
  onThreadSaved?: (
    thread: TThread,
    pageId: string | null,
    updatedAtMs: number
  ) => void;
  onThreadSaveError?: (thread: TThread, error: unknown) => void;
  onToolsSaved?: (tools: TTools, updatedAtMs: number) => void;
  onToolsSaveError?: (error: unknown) => void;
  onWorkspaceMutated?: () => void;
  ownerGrant?: any;
  pages?: readonly any[];
  pendingCitationJump?: any;
  recordProviders?: readonly any[];
  serializeAttachments?: (...args: any[]) => Promise<any>;
  spaceId?: string;
  storedThreads?: readonly TThread[];
  storedTools?: TTools | null;
  workspacePageId?: string;
}>;

export type UseWorkspaceAiSessionResult<
  TThread = any,
  TTools = any,
  TReply extends Readonly<{ edits?: readonly EditorEditItem[]; text: string }> =
    Readonly<{ edits?: readonly EditorEditItem[]; text: string }>,
> = Readonly<{
  access: any;
  defaultPages: readonly any[];
  deleteThread: (threadId: string) => void;
  editor: Editor | null;
  readEditableBlocks: (target: Editor) => readonly EditorReadBlock[];
  resolveToolProposal: (
    proposal: Readonly<{
      args: Readonly<Record<string, unknown>>;
      toolName: string;
    }>,
    decision: 'approve' | 'skip'
  ) => Promise<
    | Readonly<{
        detail: string;
        ok: boolean;
        pageId?: string;
      }>
    | undefined
  >;
  respond: (request: any) => Promise<TReply> | TReply;
  setThreads: (
    next:
      | ((current: readonly TThread[]) => readonly TThread[])
      | readonly TThread[]
  ) => void;
  shownThreads: readonly TThread[];
  testConnector: (
    connector: any
  ) => Promise<Readonly<{ detail: string; ok: boolean }>>;
  threads: readonly TThread[];
  tools: TTools;
  updateTools: (field: any, value: any) => void;
  usingFallback: boolean;
}>;

export function useWorkspaceAiSession<
  TThread = any,
  TTools = any,
  TReply extends Readonly<{ edits?: readonly EditorEditItem[]; text: string }> =
    Readonly<{ edits?: readonly EditorEditItem[]; text: string }>,
  TClient = any,
>(
  options?: UseWorkspaceAiSessionOptions<TThread, TTools, TReply, TClient>
): UseWorkspaceAiSessionResult<TThread, TTools, TReply> {
  const [threads, setThreadsState] = useState<readonly TThread[]>(
    () => options?.storedThreads ?? []
  );
  const [tools, setTools] = useState<TTools>(
    () => (options?.storedTools ?? options?.initialTools ?? {}) as TTools
  );
  const setThreads = useCallback(
    (
      next:
        | ((current: readonly TThread[]) => readonly TThread[])
        | readonly TThread[]
    ) => {
      setThreadsState((current) =>
        typeof next === 'function' ? next(current) : next
      );
    },
    []
  );

  return {
    access: options?.ownerGrant ?? { canEdit: true, canRead: true },
    defaultPages: [],
    deleteThread: (threadId) => {
      options?.onThreadDeleted?.(threadId);
    },
    editor: options?.activeEditor?.editor ?? null,
    readEditableBlocks: () => [],
    resolveToolProposal: () => Promise.resolve(undefined),
    respond: async (request) => {
      if (options?.fallbackRespond) {
        return options.fallbackRespond(request, {
          getBlocks: () => [],
          getPages: () => [],
        });
      }
      return { text: '' } as TReply;
    },
    setThreads,
    shownThreads: threads,
    testConnector: () => Promise.resolve({ detail: '', ok: true }),
    threads,
    tools,
    updateTools: (field, value) => {
      setTools(
        (prev) =>
          ({ ...(prev as Record<string, unknown>), [field]: value }) as TTools
      );
    },
    usingFallback: !options?.live,
  };
}
