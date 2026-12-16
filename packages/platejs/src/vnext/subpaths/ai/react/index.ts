import type * as React from 'react';
import {
  useCallback,
  useEffect,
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
  getPlainText,
  isTextNode,
  type NodeKey,
  type Path,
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
  type EditorToolDefinition,
  type LocalEditorAgent,
  readWorkspaceAiEditableBlocks,
  type RegisterEditorToolsOptions,
} from '../../../features/ai';
import { toReactPlugin, useEditor } from '../../react';

export type AIDraftMode = 'detached' | 'suggestion';

export type AIPluginStatus = 'idle' | 'reviewing' | 'streaming';

export type WorkspaceAiSessionStatus =
  | 'error'
  | 'idle'
  | 'review'
  | 'streaming';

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
    __configured: true as const,
    base,
    configure: (config: unknown) =>
      reactPlugin.configure(
        typeof config === 'function' ? {} : (config as Record<string, unknown>)
      ),
    defaultOptions: base.defaultOptions,
    extend: (config: unknown) =>
      wrapExtensible<THandle, TConfig>(
        reactPlugin.extend(
          typeof config === 'function'
            ? {}
            : (config as Record<string, unknown>)
        ) as unknown as THandle
      ),
    handle: base,
    key: base.key,
    of: base.of,
    options: Object.freeze({}),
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

function isAsyncIterable(value: unknown): value is AsyncIterable<string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Symbol.asyncIterator in value &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[
      Symbol.asyncIterator
    ] === 'function'
  );
}

function splitFirstWord(text: string): {
  firstWord: string;
  remainingText: string;
} {
  const match = /^(\s*\S+)/.exec(text);
  if (!match) return { firstWord: text, remainingText: '' };
  return {
    firstWord: match[1],
    remainingText: text.slice(match[1].length),
  };
}

function insertTextAtSelection(editor: Editor, text: string): boolean {
  if (!text) return false;
  const sel = editor.read.selection();
  let leafPath: Path | null = null;
  let offset = 0;

  if (sel && 'focus' in sel && sel.focus && Array.isArray(sel.focus.path)) {
    const node = editor.read.node(sel.focus.path);
    if (node && isTextNode(node)) {
      leafPath = sel.focus.path;
      offset = Math.min(sel.focus.offset, node.text.length);
    }
  }

  if (!leafPath) {
    const children = editor.read.children();
    if (children.length > 0) {
      const lastIdx = children.length - 1;
      const last = children[lastIdx];
      if (
        typeof last === 'object' &&
        last !== null &&
        'children' in last &&
        Array.isArray(last.children) &&
        last.children.length > 0
      ) {
        const lastLeafIdx = last.children.length - 1;
        const leaf = last.children[lastLeafIdx];
        if (isTextNode(leaf)) {
          leafPath = [lastIdx, lastLeafIdx];
          offset = leaf.text.length;
        }
      }
    }
  }

  const committed = editor.tx(
    (tx) => {
      if (leafPath) {
        tx.insertText(leafPath, offset, text);
        tx.setSelection({
          anchor: { offset: offset + text.length, path: leafPath },
          focus: { offset: offset + text.length, path: leafPath },
        });
      } else {
        tx.insertNodes([], editor.read.children().length, [
          { children: [{ text }], type: 'paragraph' },
        ]);
      }
    },
    { merge: false, origin: 'copilot:accept' }
  );
  return committed !== null;
}

const BaseCopilotPlugin = definePlugin({
  api: ({ editor, state }) => ({
    stop: (): void => {
      state.get('abortController')?.abort();
      state.set('abortController', null);
      state.set('isLoading', false);
    },
    triggerSuggestion: async (overridePrompt?: string): Promise<void> => {
      const completeOptions = state.get('completeOptions');
      const prompt =
        overridePrompt ??
        completeOptions?.prompt ??
        state.get('getPrompt')({ editor });

      state.get('abortController')?.abort();
      const controller = new AbortController();
      state.set('abortController', controller);
      state.set('error', null);
      state.set('isLoading', true);

      try {
        if (!completeOptions) {
          state.set('isLoading', false);
          state.set('abortController', null);
          return;
        }

        let accumulated = '';
        const applyText = (text: string) => {
          state.set('completion', text);
          state.set('suggestionText', text.length > 0 ? text : null);
          state.set('suggestionNodes', text.length > 0 ? [{ text }] : []);
          const sel = editor.read.selection();
          if (sel && 'focus' in sel && sel.focus) {
            state.set('suggestionNodeKey', editor.read.key(sel.focus.path));
          }
        };

        if (completeOptions.complete) {
          const raw = await completeOptions.complete({
            editor,
            prompt,
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          if (typeof raw === 'string') {
            accumulated = raw;
            applyText(accumulated);
          } else if (isAsyncIterable(raw)) {
            for await (const chunk of raw) {
              if (controller.signal.aborted) return;
              accumulated += chunk;
              applyText(accumulated);
            }
          }
        } else if (completeOptions.api) {
          const fetchFn = completeOptions.fetch ?? globalThis.fetch;
          const extraBody =
            typeof completeOptions.body === 'function'
              ? completeOptions.body()
              : completeOptions.body;
          const response = await fetchFn(completeOptions.api, {
            body: JSON.stringify({ prompt, ...extraBody }),
            credentials: completeOptions.credentials,
            headers: {
              'content-type': 'application/json',
              ...(completeOptions.headers as
                | Record<string, string>
                | undefined),
            },
            method: 'POST',
            signal: controller.signal,
          });
          await completeOptions.onResponse?.(response);
          if (!response.ok) {
            throw new Error(`Copilot completion failed (${response.status})`);
          }
          accumulated = await response.text();
          if (!controller.signal.aborted) {
            applyText(accumulated);
          }
        }

        if (!controller.signal.aborted) {
          completeOptions.onFinish?.(prompt, accumulated);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          const resolvedError =
            error instanceof Error ? error : new Error(String(error));
          state.set('error', resolvedError);
          completeOptions?.onError?.(resolvedError);
        }
      } finally {
        if (state.get('abortController') === controller) {
          state.set('abortController', null);
          state.set('isLoading', false);
        }
      }
    },
  }),
  commands: ({ editor, state }) => ({
    accept: (): boolean => {
      const suggestionText =
        state.get('suggestionText') ??
        getPlainText(state.get('suggestionNodes'));
      if (!suggestionText) return false;
      const inserted = insertTextAtSelection(editor, suggestionText);
      if (!inserted) return false;
      state.set('suggestionNodes', []);
      state.set('suggestionText', null);
      state.set('suggestionNodeKey', null);
      state.set('completion', null);
      return true;
    },
    acceptNextWord: (): boolean => {
      const suggestionText =
        state.get('suggestionText') ??
        getPlainText(state.get('suggestionNodes'));
      if (!suggestionText) return false;
      const { firstWord, remainingText } = state.get('getNextWord')({
        text: suggestionText,
      });
      if (!firstWord) return false;
      const inserted = insertTextAtSelection(editor, firstWord);
      if (!inserted) return false;
      if (remainingText.length > 0) {
        state.set('suggestionText', remainingText);
        state.set('suggestionNodes', [{ text: remainingText }]);
        state.set('completion', remainingText);
      } else {
        state.set('suggestionNodes', []);
        state.set('suggestionText', null);
        state.set('suggestionNodeKey', null);
        state.set('completion', null);
      }
      return true;
    },
    reject: (): boolean => {
      const hadActive =
        state.get('isLoading') ||
        state.get('suggestionText') !== null ||
        state.get('suggestionNodes').length > 0;
      state.get('abortController')?.abort();
      state.set('abortController', null);
      state.set('isLoading', false);
      if (!hadActive) return false;
      state.set('suggestionNodes', []);
      state.set('suggestionText', null);
      state.set('suggestionNodeKey', null);
      state.set('completion', null);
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
    getNextWord: ({ text }) => splitFirstWord(text),
    getPrompt: ({ editor }) => getPlainText(editor.read.children()),
    isLoading: false,
    lens: 'allow-all',
    renderGhostText: null,
    shouldAbort: true,
    suggestionNodeKey: null,
    suggestionNodes: [],
    suggestionText: null,
    triggerQuery: () => true,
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
  const agent = useMemo(
    () =>
      createEditorAgent(editor, {
        authorId: options?.authorId ?? 'ai',
        ...options,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable agent handle per editor & key config
    [editor, options?.access, options?.authorId, options?.prefix]
  );
  useEffect(
    () => () => {
      agent.dispose?.();
    },
    [agent]
  );
  return agent;
}

const emptySubscribe = (_listener: () => void) => () => {};
const getNullPresence = (): EditorAgentPresence | null => null;

export function useEditorAgentPresence(
  agent?: EditorAgent | null
): EditorAgentPresence | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      agent
        ? agent.subscribePresence(onStoreChange)
        : emptySubscribe(onStoreChange),
    [agent]
  );
  const getSnapshot = useCallback(
    () => (agent ? agent.presence() : null),
    [agent]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getNullPresence);
}

export function useEditorAgentCaretGeometry(
  agent: EditorAgent | null | undefined,
  options?: Readonly<{
    editableRef: React.RefObject<HTMLElement | null>;
    editor?: Editor | null;
  }>
): EditorAgentCaretGeometry | null {
  const presence = useEditorAgentPresence(agent);
  const el = options?.editableRef.current ?? null;
  return useMemo(() => {
    if (!presence || !presence.selection || !el) return null;
    const domRect = el.getBoundingClientRect();
    const rect: EditorAgentCaretRect = {
      bottom: domRect.bottom,
      height: Math.max(1, domRect.height),
      left: domRect.left,
      right: domRect.right,
      top: domRect.top,
      width: Math.max(1, domRect.width),
    };
    const focusRect: EditorAgentCaretRect = {
      bottom: domRect.top + 18,
      height: 18,
      left: domRect.left,
      right: domRect.left + 2,
      top: domRect.top,
      width: 2,
    };
    return {
      clipRect: rect,
      focusRect,
      rects: [rect],
      visible: { focusRect, rects: [rect] },
    };
  }, [el, presence]);
}

export interface RegisteredWebMCPTool {
  readonly agent: EditorAgent;
  readonly definition: EditorToolDefinition;
  readonly execute: (
    input: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  readonly name: string;
}

const WEB_MCP_TOOL_REGISTRY = new Map<string, RegisteredWebMCPTool>();

export function getRegisteredWebMCPTools(): ReadonlyMap<
  string,
  RegisteredWebMCPTool
> {
  return WEB_MCP_TOOL_REGISTRY;
}

interface NavigatorModelContext {
  registerTool?: (tool: {
    description: string;
    execute: (input: Readonly<Record<string, unknown>>) => Promise<unknown>;
    inputSchema: Readonly<Record<string, unknown>>;
    name: string;
  }) => (() => void) | void;
  unregisterTool?: (name: string) => void;
}

export function useWebMCP(
  agent?: EditorAgent | null,
  options?: UseWebMCPOptions
): void {
  const enabled = options?.enabled !== false;
  const prefix =
    options && 'prefix' in options && typeof options.prefix === 'string'
      ? options.prefix
      : '';

  useEffect(() => {
    if (!agent || !enabled) return undefined;

    const registeredNames: string[] = [];
    const disposers: Array<() => void> = [];
    const modelContext =
      typeof navigator !== 'undefined'
        ? (navigator as Navigator & { modelContext?: NavigatorModelContext })
            .modelContext
        : undefined;

    for (const definition of agent.tools) {
      const name = prefix ? `${prefix}${definition.name}` : definition.name;
      const execute = (input: Readonly<Record<string, unknown>>) =>
        Promise.resolve(agent.execute(definition.name, input));
      WEB_MCP_TOOL_REGISTRY.set(name, {
        agent,
        definition,
        execute,
        name,
      });
      registeredNames.push(name);

      if (modelContext?.registerTool) {
        const dispose = modelContext.registerTool({
          description: definition.description,
          execute,
          inputSchema: definition.inputSchema,
          name,
        });
        if (typeof dispose === 'function') {
          disposers.push(dispose);
        } else if (modelContext.unregisterTool) {
          disposers.push(() => modelContext.unregisterTool?.(name));
        }
      }
    }

    return () => {
      for (const name of registeredNames) {
        if (WEB_MCP_TOOL_REGISTRY.get(name)?.agent === agent) {
          WEB_MCP_TOOL_REGISTRY.delete(name);
        }
      }
      for (const dispose of disposers) {
        dispose();
      }
    };
  }, [agent, enabled, prefix]);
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
  cancel: () => void;
  defaultPages: readonly any[];
  deleteThread: (threadId: string) => void;
  editor: Editor | null;
  error: Error | null;
  readEditableBlocks: (target: Editor) => readonly EditorReadBlock[];
  reset: () => void;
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
  send: (request: any) => Promise<TReply>;
  setThreads: (
    next:
      | ((current: readonly TThread[]) => readonly TThread[])
      | readonly TThread[]
  ) => void;
  shownThreads: readonly TThread[];
  status: WorkspaceAiSessionStatus;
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
  const [status, setStatus] = useState<WorkspaceAiSessionStatus>('idle');
  const [sessionError, setSessionError] = useState<Error | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const activeEditor = options?.activeEditor?.editor ?? null;
  const authorId = options?.agentId ?? 'ai';
  const editLens = options?.editLens ?? 'allow-all';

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

  const readEditableBlocks = useCallback(
    (target: Editor): readonly EditorReadBlock[] =>
      readWorkspaceAiEditableBlocks(target, {
        authorId,
        lens: editLens,
      }),
    [authorId, editLens]
  );

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus('idle');
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSessionError(null);
    setStatus('idle');
  }, []);

  const deleteThread = useCallback(
    (threadId: string) => {
      setThreadsState((current) =>
        current.filter(
          (item) =>
            !(
              typeof item === 'object' &&
              item !== null &&
              'id' in item &&
              (item as { id?: unknown }).id === threadId
            )
        )
      );
      options?.onThreadDeleted?.(threadId);
    },
    [options]
  );

  const resolveToolProposal = useCallback(
    async (
      proposal: Readonly<{
        args: Readonly<Record<string, unknown>>;
        toolName: string;
      }>,
      decision: 'approve' | 'skip'
    ) => {
      if (decision === 'skip') {
        return { detail: 'Skipped tool proposal', ok: true };
      }
      if (!activeEditor) {
        return { detail: 'No active editor available', ok: false };
      }
      const agent = createEditorAgent(activeEditor, {
        authorId,
        lens: editLens,
      });
      try {
        const res = await agent.execute(proposal.toolName, proposal.args);
        if (res.ok) {
          options?.onWorkspaceMutated?.();
          return {
            detail: `Applied ${proposal.toolName}`,
            ok: true,
            pageId: options?.activeEditor?.documentId,
          };
        }
        return {
          detail:
            'message' in res ? String(res.message) : 'Tool execution failed',
          ok: false,
        };
      } finally {
        agent.dispose();
      }
    },
    [activeEditor, authorId, editLens, options]
  );

  const respond = useCallback(
    async (request: unknown): Promise<TReply> => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setSessionError(null);
      setStatus('streaming');
      try {
        let reply: TReply;
        if (options?.fallbackRespond) {
          reply = await options.fallbackRespond(request, {
            getBlocks: () =>
              activeEditor ? readEditableBlocks(activeEditor) : [],
            getPages: () => options.pages ?? [],
            signal: controller.signal,
          });
        } else {
          reply = { text: '' } as TReply;
        }
        if (controller.signal.aborted) {
          setStatus('idle');
          return reply;
        }
        setStatus(
          Array.isArray(reply.edits) && reply.edits.length > 0
            ? 'review'
            : 'idle'
        );
        return reply;
      } catch (error) {
        if (controller.signal.aborted) {
          setStatus('idle');
          return { text: '' } as TReply;
        }
        const resolvedError =
          error instanceof Error ? error : new Error(String(error));
        setSessionError(resolvedError);
        setStatus('error');
        throw resolvedError;
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [activeEditor, options, readEditableBlocks]
  );

  const testConnector = useCallback(
    (
      connector: unknown
    ): Promise<Readonly<{ detail: string; ok: boolean }>> => {
      if (!connector || typeof connector !== 'object') {
        return Promise.resolve({
          detail: 'Invalid connector configuration',
          ok: false,
        });
      }
      const rec = connector as { endpoint?: unknown; url?: unknown };
      const targetUrl =
        typeof rec.url === 'string'
          ? rec.url
          : typeof rec.endpoint === 'string'
            ? rec.endpoint
            : null;
      if (!targetUrl) {
        return Promise.resolve({ detail: 'Connector ready (local)', ok: true });
      }
      try {
        const parsed = new URL(targetUrl);
        return Promise.resolve({
          detail: `Connector endpoint valid (${parsed.href})`,
          ok: true,
        });
      } catch {
        return Promise.resolve({
          detail: `Invalid connector URL: ${targetUrl}`,
          ok: false,
        });
      }
    },
    []
  );

  const updateTools = useCallback(
    (field: string, value: unknown) => {
      setTools((prev) => {
        const next = {
          ...(prev as Record<string, unknown>),
          [field]: value,
        } as TTools;
        options?.onToolsSaved?.(next, Date.now());
        return next;
      });
    },
    [options]
  );

  return {
    access: options?.ownerGrant ?? { canEdit: true, canRead: true },
    cancel,
    defaultPages: options?.pages ?? [],
    deleteThread,
    editor: activeEditor,
    error: sessionError,
    readEditableBlocks,
    reset,
    resolveToolProposal,
    respond,
    send: respond,
    setThreads,
    shownThreads: threads,
    status,
    testConnector,
    threads,
    tools,
    updateTools,
    usingFallback: !options?.live,
  };
}
