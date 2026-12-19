import * as React from 'react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  type AnyPluginHandle,
  type Descendant,
  definePlugin,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  RangeApi,
  type StateStore,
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

const ReactAIBase = BaseAIPlugin.extend({
  api: ({ editor, state }) => ({
    hide: (): boolean => {
      if (state.get('changeId') !== null) {
        editor.plugin(BaseAIPlugin).api.discard();
      }
      state.set({
        anchorKey: null,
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
      });
      return true;
    },
    reset: (): void => {
      if (state.get('changeId') !== null) {
        editor.plugin(BaseAIPlugin).api.discard();
      }
      state.set({
        anchorKey: null,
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
      });
    },
    show: (opts?: {
      readonly anchorKey?: NodeKey | null;
      readonly mode?: AIDraftMode | null;
    }): boolean => {
      let anchorKey: NodeKey | null = opts?.anchorKey ?? state.get('anchorKey');
      if (!anchorKey) {
        const sel = editor.read.selection();
        if (sel?.kind === 'text') {
          const [, end] = RangeApi.edges(sel);
          const lowestBlock = editor.read.nodes.block({
            at: end,
            mode: 'lowest',
            ...(sel.root ? { root: sel.root } : {}),
          });
          const blk =
            lowestBlock?.[0] ?? editor.read.blockAt(end.path[0] ?? 0, sel.root);
          if (blk) {
            const k =
              (lowestBlock
                ? editor.read.key(lowestBlock[1], sel.root)
                : null) ?? editor.read.key(blk, sel.root);
            if (k !== null) anchorKey = String(k);
          }
        }
      }
      state.set({
        anchorKey,
        ...(opts?.mode !== undefined ? { mode: opts.mode } : {}),
        error: null,
        open: true,
      });
      return true;
    },
    stop: (_sessionId?: number | string): AIDraftActionResult => {
      const hasDraft = state.get('draftNodes').length > 0;
      state.set({
        status: hasDraft ? 'reviewing' : 'idle',
        streaming: false,
      });
      return { status: 'applied' };
    },
    toggle: (opts?: {
      readonly anchorKey?: NodeKey | null;
      readonly mode?: AIDraftMode | null;
    }): boolean => {
      const currentlyOpen = state.get('open');
      if (currentlyOpen) {
        state.set({ error: null, open: false });
        return false;
      }
      state.set({
        ...(opts?.anchorKey !== undefined ? { anchorKey: opts.anchorKey } : {}),
        ...(opts?.mode !== undefined ? { mode: opts.mode } : {}),
        error: null,
        open: true,
      });
      return true;
    },
    toggleShowChanges: (): boolean => {
      const next = !state.get('showChanges');
      state.set('showChanges', next);
      return next;
    },
  }),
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

/** React plugin for interactive AI drafting, streaming previews, and review actions. */
export const AIPlugin = toReactPlugin(
  ReactAIBase
) as unknown as ExtensibleReactPlugin<typeof ReactAIBase>;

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

function parseCopilotResponseText(
  raw: string,
  contentType: string | null
): string {
  const trimmed = raw.trim();
  if (
    (contentType?.includes('application/json') ||
      (trimmed.startsWith('{') && trimmed.endsWith('}'))) &&
    trimmed.length > 0
  ) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed.text === 'string') return parsed.text;
      if (typeof parsed.completion === 'string') return parsed.completion;
    } catch {
      // fall back to raw text
    }
  }
  return raw;
}

function truncateCopilotBeforeNewline(text: string): string {
  const idx = text.search(/[\r\n]/);
  return idx === -1 ? text : text.slice(0, idx);
}

function parseCopilotInlineMarkdown(rawText: string): readonly Descendant[] {
  const text = truncateCopilotBeforeNewline(rawText);
  if (!text) return [];
  const out: Descendant[] = [];
  const pattern =
    /(\[([^\]]+)\]\(([^)\s]+)\)|\$([^$\n]+)\$|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|`([^`]+)`|\*([^*]+)\*)/g;
  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      out.push({ text: text.slice(lastIndex, idx) });
    }
    if (match[2] !== undefined && match[3] !== undefined) {
      const url = match[3];
      if (/^(?:https?:\/\/|mailto:|\/|#)/i.test(url)) {
        out.push({
          children: [{ text: match[2] }],
          type: 'link',
          url,
        });
      } else {
        out.push({ text: match[0] });
      }
    } else if (match[4] !== undefined && match[4].trim().length > 0) {
      out.push({
        children: [{ text: '' }],
        latex: match[4],
        texExpression: match[4],
        type: 'inlineEquation',
      });
    } else if (match[5] !== undefined) {
      out.push({ bold: true, text: match[5] });
    } else if (match[6] !== undefined) {
      out.push({ bold: true, text: match[6] });
    } else if (match[7] !== undefined) {
      out.push({ strikethrough: true, text: match[7] });
    } else if (match[8] !== undefined) {
      out.push({ code: true, text: match[8] });
    } else if (match[9] !== undefined) {
      out.push({ italic: true, text: match[9] });
    }
    lastIndex = idx + match[0].length;
  }
  if (lastIndex < text.length) {
    out.push({ text: text.slice(lastIndex) });
  }
  return out.length > 0 ? out : [{ text }];
}

function getCopilotPlainText(nodes: readonly Descendant[]): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      out += node.text;
    } else if (
      typeof node === 'object' &&
      node !== null &&
      'type' in node &&
      node.type === 'inlineEquation'
    ) {
      const rec = node as Readonly<Record<string, unknown>>;
      const tex =
        typeof rec.latex === 'string'
          ? rec.latex
          : typeof rec.texExpression === 'string'
            ? rec.texExpression
            : '';
      out += tex;
    } else {
      out += getPlainText([node]);
    }
  }
  return out;
}

function sameTextLeafMarks(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>
): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => a[k] === b[k]);
}

function splitFirstSuggestionUnit(nodes: readonly Descendant[]): {
  readonly accepted: Descendant[];
  readonly remaining: Descendant[];
} {
  const accepted: Descendant[] = [];
  let i = 0;

  while (i < nodes.length) {
    const node = nodes[i];
    if (isTextNode(node) && /^[ \t]+$/.test(node.text)) {
      accepted.push(node);
      i += 1;
      continue;
    }
    break;
  }

  if (i >= nodes.length) {
    return { accepted, remaining: [] };
  }

  const target = nodes[i];
  if (!isTextNode(target)) {
    accepted.push(target);
    return { accepted, remaining: nodes.slice(i + 1) };
  }

  const wsMatch = /^([ \t]*)/.exec(target.text);
  const ws = wsMatch ? wsMatch[1] : '';
  const body = target.text.slice(ws.length);
  const unitMatch =
    /^(\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+)/u.exec(
      body
    );
  const unitLen = ws.length + (unitMatch ? unitMatch[1].length : body.length);
  const headText = target.text.slice(0, unitLen);
  const tailText = target.text.slice(unitLen);

  accepted.push({ ...target, text: headText });
  const remaining: Descendant[] = [];
  if (tailText.length > 0) {
    remaining.push({ ...target, text: tailText });
  }
  remaining.push(...nodes.slice(i + 1));
  return { accepted, remaining };
}

function hasRichSuggestionNodes(nodes: readonly Descendant[]): boolean {
  return nodes.some((node) => {
    if (!isTextNode(node)) return true;
    return Object.keys(node).some((k) => k !== 'text' && node[k] !== undefined);
  });
}

function insertSuggestionNodesAtSelection(
  editor: Editor,
  nodes: readonly Descendant[]
): boolean {
  if (nodes.length === 0) return false;
  if (!hasRichSuggestionNodes(nodes)) {
    return insertTextAtSelection(editor, getPlainText(nodes));
  }
  const sel = editor.read.selection();
  let leafPath: Path | null = null;
  let offset = 0;
  let leafLen = 0;
  let currentLeafMarks: Readonly<Record<string, unknown>> | null = null;

  if (sel && 'focus' in sel && sel.focus && Array.isArray(sel.focus.path)) {
    const node = editor.read.node(sel.focus.path);
    if (node && isTextNode(node)) {
      leafPath = sel.focus.path;
      leafLen = node.text.length;
      offset = Math.min(sel.focus.offset, leafLen);
      currentLeafMarks = node;
    }
  }

  if (!leafPath || leafPath.length < 2) {
    return insertTextAtSelection(editor, getCopilotPlainText(nodes));
  }

  const parentPath = leafPath.slice(0, -1);
  const leafIndex = leafPath.at(-1) ?? 0;

  const committed = editor.tx(
    (tx) => {
      const insertIdx = leafIndex + 1;
      let startIdx = 0;
      const first = nodes[0];
      if (
        offset === leafLen &&
        first &&
        isTextNode(first) &&
        currentLeafMarks &&
        sameTextLeafMarks(currentLeafMarks, first)
      ) {
        tx.insertText(leafPath, offset, first.text);
        startIdx = 1;
      } else if (offset < leafLen) {
        const currentLeaf = editor.read.node(leafPath);
        if (currentLeaf && isTextNode(currentLeaf)) {
          const tail = currentLeaf.text.slice(offset);
          tx.deleteText(leafPath, offset, tail.length);
          const tailLeaf: Record<string, unknown> = {
            ...currentLeaf,
            text: tail,
          };
          const toInsert: Descendant[] = [...nodes, tailLeaf as Descendant];
          tx.insertNodes(parentPath, insertIdx, toInsert);
          const lastInserted = nodes.at(-1);
          if (isTextNode(lastInserted)) {
            const endIdx = insertIdx + nodes.length - 1;
            tx.setSelection({
              anchor: {
                offset: lastInserted.text.length,
                path: [...parentPath, endIdx],
              },
              focus: {
                offset: lastInserted.text.length,
                path: [...parentPath, endIdx],
              },
            });
          } else {
            const afterElIdx = insertIdx + nodes.length;
            tx.setSelection({
              anchor: { offset: 0, path: [...parentPath, afterElIdx] },
              focus: { offset: 0, path: [...parentPath, afterElIdx] },
            });
          }
          return;
        }
      }

      const remaining = nodes.slice(startIdx);
      if (remaining.length > 0) {
        const lastRaw = remaining.at(-1);
        const needsTrailingLeaf = !isTextNode(lastRaw);
        const toInsert: Descendant[] = needsTrailingLeaf
          ? [...remaining, { text: '' }]
          : [...remaining];
        tx.insertNodes(parentPath, insertIdx, toInsert);
        const endIdx = insertIdx + toInsert.length - 1;
        const lastNode = toInsert.at(-1);
        const endOffset = isTextNode(lastNode) ? lastNode.text.length : 0;
        tx.setSelection({
          anchor: { offset: endOffset, path: [...parentPath, endIdx] },
          focus: { offset: endOffset, path: [...parentPath, endIdx] },
        });
      } else if (first && isTextNode(first)) {
        tx.setSelection({
          anchor: { offset: offset + first.text.length, path: leafPath },
          focus: { offset: offset + first.text.length, path: leafPath },
        });
      }
    },
    { merge: false, origin: 'copilot:accept' }
  );
  return committed !== null;
}

function createPortalHostStore() {
  let current: HTMLSpanElement | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next: HTMLSpanElement | null) => {
      if (current === next) return;
      current = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function CopilotGhostTextSlot({
  editableRef,
}: {
  readonly editableRef?: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement | null {
  const editor = useEditor();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const store = editor.use(BaseCopilotPlugin).state;
      const unsubStore = store.subscribe(onChange);
      const unsubEd = editor.subscribe(onChange);
      return () => {
        unsubStore();
        unsubEd();
      };
    },
    [editor]
  );
  const getSnapshot = () => editor.use(BaseCopilotPlugin).state.snapshot();
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const [hostStore] = useState(createPortalHostStore);
  const hostEl = useSyncExternalStore(
    hostStore.subscribe,
    hostStore.get,
    hostStore.get
  );

  const hasSuggestion =
    state.suggestionNodes.length > 0 &&
    typeof state.renderGhostText === 'function';

  useLayoutEffect(() => {
    if (!hasSuggestion) {
      hostStore.set(null);
      return undefined;
    }
    const editable = editableRef?.current ?? editor.api.dom.editable?.();
    if (!editable) return undefined;

    let target: HTMLElement | null = null;
    if (state.suggestionNodeKey !== null) {
      const resolved = editor.api.dom.resolveDOMNode(
        state.suggestionNodeKey
      ) as HTMLElement | null;
      if (resolved && editable.contains(resolved)) {
        target = resolved;
      }
    }
    if (!target) {
      const sel = editor.read.selection();
      if (sel?.kind === 'text' && sel.focus.path.length > 0) {
        const blk = editor.read.blockAt(sel.focus.path[0] ?? 0, sel.root);
        const resolved = blk
          ? (editor.api.dom.resolveDOMNode(blk) as HTMLElement | null)
          : null;
        if (resolved && editable.contains(resolved)) {
          target = resolved;
        }
      }
    }
    if (target) {
      const INLINE_TAGS = new Set([
        'A',
        'B',
        'CODE',
        'DEL',
        'EM',
        'I',
        'INS',
        'KBD',
        'MARK',
        'S',
        'SPAN',
        'STRONG',
        'SUB',
        'SUP',
        'U',
      ]);
      if (target.getAttribute('data-editor-node') === 'text') {
        let container: HTMLElement | null = target.parentElement;
        while (
          container &&
          container !== editable &&
          INLINE_TAGS.has(container.tagName)
        ) {
          container = container.parentElement;
        }
        if (container && editable.contains(container)) {
          target = container;
        }
      } else {
        const listItem = target.querySelector('li');
        if (listItem && editable.contains(listItem)) {
          target = listItem;
        }
        const textLeaves = target.querySelectorAll('[data-editor-node="text"]');
        const lastLeaf =
          textLeaves.length > 0 ? textLeaves.item(textLeaves.length - 1) : null;
        if (lastLeaf) {
          let container: HTMLElement | null = lastLeaf.parentElement;
          while (
            container &&
            container !== target &&
            INLINE_TAGS.has(container.tagName)
          ) {
            container = container.parentElement;
          }
          if (container && target.contains(container)) {
            target = container;
          }
        }
      }
    }
    const mountParent = target ?? editable;
    const span = mountParent.ownerDocument.createElement('span');
    span.setAttribute('data-widget-portal', 'true');
    span.setAttribute('data-copilot-ghost-host', 'true');
    span.setAttribute('contenteditable', 'false');
    mountParent.appendChild(span);
    hostStore.set(span);

    return () => {
      span.remove();
      hostStore.set(null);
    };
  }, [
    editableRef,
    editor,
    hasSuggestion,
    hostStore,
    state.suggestionNodeKey,
    state.suggestionNodes,
  ]);

  if (!hasSuggestion || !hostEl) return null;
  const RenderGhostText = state.renderGhostText;
  return createPortal(React.createElement(RenderGhostText, null), hostEl);
}

const COPILOT_DEBOUNCE_TIMERS = new WeakMap<
  Editor,
  ReturnType<typeof setTimeout>
>();

function clearCopilotTimer(editor: Editor): void {
  const timer = COPILOT_DEBOUNCE_TIMERS.get(editor);
  if (timer !== undefined) {
    clearTimeout(timer);
    COPILOT_DEBOUNCE_TIMERS.delete(editor);
  }
}

function isCopilotSelectionAtBlockEnd(editor: Editor): boolean {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text' || !RangeApi.isCollapsed(sel)) {
    return false;
  }
  if (typeof editor.read.selection.isAtBlockEnd === 'function') {
    return Boolean(editor.read.selection.isAtBlockEnd());
  }
  const focusPath = sel.focus.path;
  if (focusPath.length === 0) return false;
  const blockEntry = editor.read.nodes.block({ at: sel });
  const blockPath: Path = blockEntry ? blockEntry[1] : [focusPath[0]];
  const endPt = editor.read.points.end(blockPath, sel.root);
  return Boolean(
    endPt &&
    endPt.offset === sel.focus.offset &&
    endPt.path.length === focusPath.length &&
    endPt.path.every((v: number, i: number) => v === focusPath[i])
  );
}

const BaseCopilotPlugin = definePlugin({
  activate: (ctx) => {
    const ed = ctx.editor as Editor;
    const state = ctx.state as StateStore<CopilotPluginState>;
    const clearSuggestion = () => {
      clearCopilotTimer(ed);
      const hadActive =
        state.get('isLoading') ||
        state.get('suggestionText') !== null ||
        state.get('suggestionNodes').length > 0;
      if (state.get('shouldAbort')) {
        state.get('abortController')?.abort();
        state.set('abortController', null);
        state.set('isLoading', false);
      }
      if (hadActive) {
        state.set('suggestionNodes', []);
        state.set('suggestionText', null);
        state.set('suggestionNodeKey', null);
        state.set('completion', null);
      }
    };

    const unsub = ed.subscribeCommit((commit) => {
      if (commit.meta?.origin === 'copilot:accept') return;
      if (!commit.docChanged && !commit.selectionChanged) return;

      // Type-ahead matching: if user typed exact prefix matching leading ghost text & marks, advance ghost instead of clearing.
      const activeNodes = state.get('suggestionNodes');
      if (
        commit.docChanged &&
        activeNodes.length > 0 &&
        Array.isArray(commit.steps)
      ) {
        const textSteps = commit.steps.filter(
          (s: { readonly kind?: string }) => s.kind !== 'setSelection'
        );
        if (
          textSteps.length === 1 &&
          textSteps[0].kind === 'spliceText' &&
          typeof textSteps[0].insert === 'string' &&
          textSteps[0].insert.length > 0 &&
          textSteps[0].removed === ''
        ) {
          const typed = textSteps[0].insert;
          const firstGhost = activeNodes[0];
          const committedLeaf = ed.read.node(
            textSteps[0].path,
            textSteps[0].root
          );
          if (
            isTextNode(firstGhost) &&
            firstGhost.text.startsWith(typed) &&
            committedLeaf &&
            isTextNode(committedLeaf) &&
            sameTextLeafMarks(committedLeaf, firstGhost)
          ) {
            const restText = firstGhost.text.slice(typed.length);
            const nextNodes: Descendant[] = [];
            if (restText.length > 0) {
              nextNodes.push({ ...firstGhost, text: restText });
            }
            nextNodes.push(...activeNodes.slice(1));
            if (nextNodes.length > 0) {
              const plain = getCopilotPlainText(nextNodes);
              state.set('suggestionNodes', nextNodes);
              state.set('suggestionText', plain.length > 0 ? plain : null);
              state.set('completion', plain);
            } else {
              state.get('abortController')?.abort();
              state.set('abortController', null);
              state.set('isLoading', false);
              state.set('suggestionNodes', []);
              state.set('suggestionText', null);
              state.set('suggestionNodeKey', null);
              state.set('completion', null);
            }
            return;
          }
        }
      }

      clearSuggestion();

      if (!commit.docChanged) return;
      if (!state.get('completeOptions')) return;
      if (!isCopilotSelectionAtBlockEnd(ed)) return;

      const autoTrigger = state.get('autoTriggerQuery');
      if (typeof autoTrigger !== 'function' || !autoTrigger({ editor: ed })) {
        return;
      }

      const rawDelay = state.get('debounceDelay');
      const delay =
        typeof rawDelay === 'number' &&
        Number.isFinite(rawDelay) &&
        rawDelay > 0
          ? rawDelay
          : 0;
      const runTrigger = () => {
        COPILOT_DEBOUNCE_TIMERS.delete(ed);
        if (!state.get('completeOptions')) return;
        if (!isCopilotSelectionAtBlockEnd(ed)) return;
        const currentAutoTrigger = state.get('autoTriggerQuery');
        if (
          typeof currentAutoTrigger === 'function' &&
          !currentAutoTrigger({ editor: ed })
        ) {
          return;
        }
        void ed.plugin(BaseCopilotPlugin).api.triggerSuggestion();
      };

      if (delay > 0) {
        COPILOT_DEBOUNCE_TIMERS.set(ed, setTimeout(runTrigger, delay));
      } else {
        runTrigger();
      }
    });

    return () => {
      clearCopilotTimer(ed);
      unsub();
    };
  },
  api: ({ editor, state }) => ({
    stop: (): void => {
      clearCopilotTimer(editor);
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
          const singleLine = truncateCopilotBeforeNewline(text);
          const parsedNodes = parseCopilotInlineMarkdown(singleLine);
          const plain = getCopilotPlainText(parsedNodes);
          state.set('completion', singleLine);
          state.set('suggestionText', plain.length > 0 ? plain : null);
          state.set('suggestionNodes', parsedNodes);
          const sel = editor.read.selection();
          if (sel && 'focus' in sel && sel.focus) {
            const blk = editor.read.blockAt(sel.focus.path[0] ?? 0);
            state.set(
              'suggestionNodeKey',
              blk ? editor.read.key(blk) : editor.read.key(sel.focus.path)
            );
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
            accumulated = truncateCopilotBeforeNewline(raw);
            applyText(accumulated);
          } else if (isAsyncIterable(raw)) {
            let rawAcc = '';
            for await (const chunk of raw) {
              if (controller.signal.aborted) return;
              rawAcc += chunk;
              const nextText = truncateCopilotBeforeNewline(rawAcc);
              if (nextText !== accumulated) {
                accumulated = nextText;
                applyText(accumulated);
              }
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
          const contentType = response.headers.get('content-type') ?? '';
          const isJson = contentType.includes('application/json');
          if (
            !isJson &&
            response.body &&
            typeof response.body.getReader === 'function'
          ) {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            const onAbort = () => {
              void reader.cancel().catch(() => {});
            };
            controller.signal.addEventListener('abort', onAbort, {
              once: true,
            });
            try {
              let rawAcc = '';
              while (!controller.signal.aborted) {
                const { done, value } = await reader.read();
                if (done || controller.signal.aborted) break;
                if (value) {
                  rawAcc += decoder.decode(value, { stream: true });
                  const nextText = truncateCopilotBeforeNewline(rawAcc);
                  if (nextText !== accumulated) {
                    accumulated = nextText;
                    applyText(accumulated);
                  }
                }
              }
              if (!controller.signal.aborted) {
                rawAcc += decoder.decode();
                const finalText = truncateCopilotBeforeNewline(rawAcc);
                if (finalText !== accumulated) {
                  accumulated = finalText;
                  applyText(accumulated);
                }
              }
            } finally {
              controller.signal.removeEventListener('abort', onAbort);
              try {
                reader.releaseLock();
              } catch {
                // Reader may already be released on cancel.
              }
            }
          } else {
            const rawText = await response.text();
            accumulated = truncateCopilotBeforeNewline(
              parseCopilotResponseText(rawText, contentType)
            );
            if (!controller.signal.aborted && accumulated.length > 0) {
              applyText(accumulated);
            }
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
      clearCopilotTimer(editor);
      const suggestionNodes = state.get('suggestionNodes');
      const suggestionText =
        state.get('suggestionText') ?? getCopilotPlainText(suggestionNodes);
      if (!suggestionText && suggestionNodes.length === 0) return false;
      const inserted =
        suggestionNodes.length > 0
          ? insertSuggestionNodesAtSelection(editor, suggestionNodes)
          : insertTextAtSelection(editor, suggestionText);
      if (!inserted) return false;
      state.get('abortController')?.abort();
      state.set('abortController', null);
      state.set('isLoading', false);
      state.set('suggestionNodes', []);
      state.set('suggestionText', null);
      state.set('suggestionNodeKey', null);
      state.set('completion', null);
      return true;
    },
    acceptNextWord: (): boolean => {
      clearCopilotTimer(editor);
      const suggestionNodes = state.get('suggestionNodes');
      if (suggestionNodes.length > 0) {
        const { accepted, remaining } =
          splitFirstSuggestionUnit(suggestionNodes);
        if (accepted.length === 0) return false;
        const inserted = insertSuggestionNodesAtSelection(editor, accepted);
        if (!inserted) return false;
        const updateSuggestionNodeKeyFromSelection = () => {
          const sel = editor.read.selection();
          if (sel && 'focus' in sel && sel.focus) {
            const leafKey = editor.read.key(sel.focus.path, sel.root);
            const blk = editor.read.blockAt(sel.focus.path[0] ?? 0, sel.root);
            state.set(
              'suggestionNodeKey',
              leafKey ?? (blk ? editor.read.key(blk, sel.root) : null)
            );
          }
        };
        if (remaining.length > 0) {
          const plain = getCopilotPlainText(remaining);
          updateSuggestionNodeKeyFromSelection();
          state.set('suggestionNodes', remaining);
          state.set('suggestionText', plain.length > 0 ? plain : null);
          state.set('completion', plain);
        } else {
          state.set('suggestionNodes', []);
          state.set('suggestionText', null);
          state.set('suggestionNodeKey', null);
          state.set('completion', null);
        }
        return true;
      }
      const suggestionText = state.get('suggestionText');
      if (!suggestionText) return false;
      const { firstWord, remainingText } = state.get('getNextWord')({
        text: suggestionText,
      });
      if (!firstWord) return false;
      const inserted = insertTextAtSelection(editor, firstWord);
      if (!inserted) return false;
      if (remainingText.length > 0) {
        const sel = editor.read.selection();
        if (sel && 'focus' in sel && sel.focus) {
          const leafKey = editor.read.key(sel.focus.path, sel.root);
          const blk = editor.read.blockAt(sel.focus.path[0] ?? 0, sel.root);
          state.set(
            'suggestionNodeKey',
            leafKey ?? (blk ? editor.read.key(blk, sel.root) : null)
          );
        }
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
      clearCopilotTimer(editor);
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
  shortcuts: {
    accept: {
      handler: ({ editor }: { readonly editor: Editor }): boolean =>
        editor.plugin(BaseCopilotPlugin).commands.accept(),
      keys: 'tab',
      priority: 100,
    },
    acceptNextWord: {
      handler: ({ editor }: { readonly editor: Editor }): boolean =>
        editor.plugin(BaseCopilotPlugin).commands.acceptNextWord(),
      keys: 'mod+right',
    },
    reject: {
      handler: ({ editor }: { readonly editor: Editor }): boolean =>
        editor.plugin(BaseCopilotPlugin).commands.reject(),
      keys: 'escape',
    },
    triggerSuggestion: {
      handler: ({ editor }: { readonly editor: Editor }): boolean => {
        const inst = editor.plugin(BaseCopilotPlugin);
        const triggerQuery = inst.store.get('triggerQuery');
        if (typeof triggerQuery === 'function' && !triggerQuery({ editor })) {
          return false;
        }
        void inst.api.triggerSuggestion();
        return true;
      },
      keys: 'ctrl+space',
    },
  },
  slots: {
    caret: CopilotGhostTextSlot,
  },
  stateFields: (): CopilotPluginState => ({
    abortController: null,
    autoTriggerQuery: ({ editor }) => {
      const sel = editor.read.selection();
      if (!sel || sel.kind !== 'text' || !RangeApi.isCollapsed(sel)) {
        return false;
      }
      const blockEntry = editor.read.nodes.block({ at: sel });
      if (!blockEntry) return false;
      const [block] = blockEntry;
      if (!isElementNode(block)) return false;
      if (block.type === 'code_block' || block.type === 'code_line') {
        return false;
      }
      const text = getPlainText([block]);
      return text.length > 0 && text.endsWith(' ');
    },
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

/** React plugin for inline ghost-text AI autocomplete suggestions. */
export const CopilotPlugin = toReactPlugin(
  BaseCopilotPlugin
) as unknown as ExtensibleReactPlugin<
  typeof BaseCopilotPlugin,
  CopilotPluginConfig
>;

/** Creates and memoizes a local editor agent bound to the current editor. */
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

/** Subscribes to the live presence state of an editor agent. */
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

function toCaretRect(
  r:
    | DOMRect
    | {
        readonly bottom: number;
        readonly height: number;
        readonly left: number;
        readonly right: number;
        readonly top: number;
        readonly width: number;
      }
): EditorAgentCaretRect {
  return {
    bottom: r.bottom,
    height: Math.max(1, r.height),
    left: r.left,
    right: r.right,
    top: r.top,
    width: Math.max(1, r.width),
  };
}

function resolveDomRangeGeometry(
  el: HTMLElement,
  selection: NonNullable<EditorAgentPresence['selection']>,
  editor?: Editor | null
): {
  readonly focusRect: EditorAgentCaretRect;
  readonly rects: readonly EditorAgentCaretRect[];
} | null {
  const domRange =
    editor?.api?.dom?.toDOMRange?.(selection) ??
    editor?.api?.dom?.resolveDOMRange?.(selection) ??
    null;

  if (domRange && typeof domRange.getClientRects === 'function') {
    const clientRects = Array.from(domRange.getClientRects()).filter(
      (r) => r.width > 0 || r.height > 0
    );
    const bounding = domRange.getBoundingClientRect();
    const doc = el.ownerDocument;
    let rawFocusRect = bounding;
    if (doc?.createRange && domRange.endContainer) {
      try {
        const collapsed = doc.createRange();
        collapsed.setStart(domRange.endContainer, domRange.endOffset);
        collapsed.collapse(true);
        const cr = collapsed.getBoundingClientRect();
        if (cr.height > 0 || cr.left !== 0 || cr.top !== 0) {
          rawFocusRect = cr;
        }
      } catch {
        // fall back to bounding rect
      }
    }
    if (clientRects.length > 0 || bounding.width > 0 || bounding.height > 0) {
      const rects =
        clientRects.length > 0
          ? clientRects.map(toCaretRect)
          : [toCaretRect(bounding)];
      const h = Math.max(1, rawFocusRect.height || 18);
      const focusRect: EditorAgentCaretRect = {
        bottom: rawFocusRect.top + h,
        height: h,
        left: rawFocusRect.right || rawFocusRect.left,
        right: (rawFocusRect.right || rawFocusRect.left) + 2,
        top: rawFocusRect.top,
        width: 2,
      };
      return { focusRect, rects };
    }
  }

  const resolvedRect = editor?.api?.dom?.resolveRangeRect?.(selection) ?? null;
  if (
    resolvedRect &&
    (resolvedRect.width > 0 ||
      resolvedRect.height > 0 ||
      resolvedRect.left !== 0 ||
      resolvedRect.top !== 0)
  ) {
    const r = toCaretRect(resolvedRect);
    const focusRect: EditorAgentCaretRect = {
      bottom: r.top + r.height,
      height: r.height,
      left: r.right,
      right: r.right + 2,
      top: r.top,
      width: 2,
    };
    return { focusRect, rects: [r] };
  }

  // Try locating target block DOM node directly via selection focus path
  const focusPath =
    'focus' in selection &&
    selection.focus &&
    Array.isArray(selection.focus.path)
      ? selection.focus.path
      : null;
  const focusOffset =
    'focus' in selection &&
    selection.focus &&
    typeof selection.focus.offset === 'number'
      ? selection.focus.offset
      : 0;
  if (focusPath && focusPath.length > 0 && el.ownerDocument?.createRange) {
    const blocks = el.querySelectorAll(
      '[data-editor-node="element"], [data-widget-key]'
    );
    const blockEl = blocks[focusPath[0]] as HTMLElement | undefined;
    if (blockEl) {
      const walker = el.ownerDocument.createTreeWalker(blockEl, 4);
      let remaining = focusOffset;
      let targetText: Node | null = null;
      let targetOff = 0;
      for (let cur = walker.nextNode(); cur; cur = walker.nextNode()) {
        const len = cur.textContent?.length ?? 0;
        if (remaining <= len) {
          targetText = cur;
          targetOff = remaining;
          break;
        }
        remaining -= len;
        targetText = cur;
        targetOff = len;
      }
      if (targetText) {
        try {
          const r = el.ownerDocument.createRange();
          r.setStart(
            targetText,
            Math.min(targetOff, targetText.textContent?.length ?? 0)
          );
          r.collapse(true);
          const br = r.getBoundingClientRect();
          if (br.height > 0 || br.left !== 0 || br.top !== 0) {
            const h = Math.max(1, br.height || 18);
            const focusRect: EditorAgentCaretRect = {
              bottom: br.top + h,
              height: h,
              left: br.left,
              right: br.left + 2,
              top: br.top,
              width: 2,
            };
            return { focusRect, rects: [focusRect] };
          }
        } catch {
          // fall through to block/container rect
        }
      }
      const blkRect = blockEl.getBoundingClientRect();
      if (blkRect.width > 0 || blkRect.height > 0) {
        const r = toCaretRect(blkRect);
        const h = Math.max(1, Math.min(r.height, 24));
        const focusRect: EditorAgentCaretRect = {
          bottom: r.top + h,
          height: h,
          left: r.left,
          right: r.left + 2,
          top: r.top,
          width: 2,
        };
        return { focusRect, rects: [r] };
      }
    }
  }
  return null;
}

/** Measures viewport geometry for an editor agent's active caret and selection. */
export function useEditorAgentCaretGeometry(
  agent: EditorAgent | null | undefined,
  options?: Readonly<{
    editableRef: React.RefObject<HTMLElement | null>;
    editor?: Editor | null;
  }>
): EditorAgentCaretGeometry | null {
  const presence = useEditorAgentPresence(agent);
  const el = options?.editableRef.current ?? null;
  const editor = options?.editor ?? null;
  return useMemo(() => {
    if (!presence || !presence.selection || !el) return null;
    const domRect = el.getBoundingClientRect();
    const clipRect = toCaretRect(domRect);
    const measured = resolveDomRangeGeometry(el, presence.selection, editor);
    if (measured) {
      return {
        clipRect,
        focusRect: measured.focusRect,
        rects: measured.rects,
        visible: { focusRect: measured.focusRect, rects: measured.rects },
      };
    }
    const focusRect: EditorAgentCaretRect = {
      bottom: domRect.top + 18,
      height: 18,
      left: domRect.left,
      right: domRect.left + 2,
      top: domRect.top,
      width: 2,
    };
    return {
      clipRect,
      focusRect,
      rects: [clipRect],
      visible: { focusRect, rects: [clipRect] },
    };
  }, [editor, el, presence]);
}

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

interface NavigatorModelContext {
  registerTool?: (
    tool: {
      annotations?: EditorToolDefinition['annotations'];
      description: string;
      execute: (
        input: Readonly<Record<string, unknown>>,
        execCtx?: Readonly<{ signal?: AbortSignal }>
      ) => Promise<unknown>;
      inputSchema: Readonly<Record<string, unknown>>;
      name: string;
      title?: string;
    },
    options?: Readonly<{
      exposedTo?: readonly string[];
      signal?: AbortSignal;
    }>
  ) => (() => void) | Promise<unknown> | void;
  unregisterTool?: (name: string) => void;
}

function combineWebMCPSignals(
  disposeSignal: AbortSignal,
  callerSignal?: AbortSignal
): Readonly<{ cleanup: () => void; signal: AbortSignal }> {
  const noop = () => {};
  if (!callerSignal) return { cleanup: noop, signal: disposeSignal };
  if (typeof AbortSignal.any === 'function') {
    return {
      cleanup: noop,
      signal: AbortSignal.any([disposeSignal, callerSignal]),
    };
  }
  const combined = new AbortController();
  const abort = () => combined.abort();
  if (disposeSignal.aborted || callerSignal.aborted) {
    abort();
    return { cleanup: noop, signal: combined.signal };
  }
  disposeSignal.addEventListener('abort', abort, { once: true });
  callerSignal.addEventListener('abort', abort, { once: true });
  return {
    cleanup: () => {
      disposeSignal.removeEventListener('abort', abort);
      callerSignal.removeEventListener('abort', abort);
    },
    signal: combined.signal,
  };
}

/** Registers and cleans up an editor agent's tools on navigator.modelContext. */
export function useWebMCP(
  agent?: EditorAgent | null,
  options?: UseWebMCPOptions
): void {
  const enabled = options?.enabled !== false;
  const prefix =
    options && 'prefix' in options && typeof options.prefix === 'string'
      ? options.prefix
      : '';
  const allowRef = useRef(options?.allow);
  const onErrorRef = useRef(options?.onError);
  const exposedToKey = options?.exposedTo ? options.exposedTo.join('\0') : '';
  const exposedToRef = useRef(options?.exposedTo);
  const modelContextOpt = options?.modelContext;

  useEffect(() => {
    allowRef.current = options?.allow;
    onErrorRef.current = options?.onError;
    exposedToRef.current = options?.exposedTo;
  });

  useEffect(() => {
    if (!agent || !enabled) return undefined;

    const controller = new AbortController();
    const registeredNames: string[] = [];
    const disposers: Array<() => void> = [];
    const exposedTo = exposedToRef.current;

    const rawContexts: ReadonlyArray<NavigatorModelContext | null | undefined> =
      modelContextOpt !== undefined
        ? Array.isArray(modelContextOpt)
          ? (modelContextOpt as ReadonlyArray<
              NavigatorModelContext | null | undefined
            >)
          : [modelContextOpt as NavigatorModelContext | null]
        : typeof navigator !== 'undefined'
          ? [
              (
                navigator as Navigator & {
                  modelContext?: NavigatorModelContext;
                }
              ).modelContext,
            ]
          : [];
    const contexts = rawContexts.filter(
      (ctx): ctx is NavigatorModelContext =>
        Boolean(ctx) && typeof ctx?.registerTool === 'function'
    );

    const abortedRes = () => ({
      error: { code: 'aborted', message: 'Tool registration disposed' },
      ok: false,
      revision: '0',
    });

    for (const rawDefinition of agent.tools) {
      const isEditTool =
        rawDefinition.name === `${agent.prefix}_edit` ||
        rawDefinition.name === 'edit_block';
      const definition: EditorToolDefinition = isEditTool
        ? (() => {
            const schema = rawDefinition.inputSchema as
              | { readonly properties?: Readonly<Record<string, unknown>> }
              | undefined;
            if (!schema?.properties || !('delivery' in schema.properties)) {
              return rawDefinition;
            }
            const { delivery: _omitted, ...restProps } = schema.properties;
            return {
              ...rawDefinition,
              inputSchema: {
                ...schema,
                properties: restProps,
              },
            };
          })()
        : rawDefinition;
      const name = prefix ? `${prefix}${definition.name}` : definition.name;
      const execute = async (
        input: Readonly<Record<string, unknown>>,
        execCtx?: Readonly<{ signal?: AbortSignal }>
      ) => {
        if (controller.signal.aborted || execCtx?.signal?.aborted) {
          return abortedRes();
        }
        if (
          isEditTool &&
          (input.delivery === 'direct' || input.mode === 'direct')
        ) {
          return {
            code: 'denied',
            error: {
              code: 'denied',
              message: 'Direct edits are denied over WebMCP',
            },
            ok: false,
            postRevision: '0',
            preRevision: '0',
            reason: 'Direct edits are denied over WebMCP',
            revision: '0',
          };
        }
        const effectiveInput = isEditTool
          ? { ...input, delivery: 'suggest' }
          : input;
        const effective = combineWebMCPSignals(
          controller.signal,
          execCtx?.signal
        );
        try {
          const allow = allowRef.current;
          if (typeof allow === 'function') {
            const allowed = await allow(
              {
                ...(agent.editorId !== undefined
                  ? { editorId: agent.editorId }
                  : {}),
                input: effectiveInput,
                name: definition.name,
                readOnly: definition.readOnly,
                writes: definition.writes,
              },
              { signal: effective.signal }
            );
            if (effective.signal.aborted) return abortedRes();
            if (!allowed) {
              return {
                error: {
                  code: 'denied',
                  message: 'Tool execution denied by allow policy',
                },
                ok: false,
                revision: '0',
              };
            }
          }
          return await agent.execute(definition.name, effectiveInput, {
            signal: effective.signal,
          });
        } finally {
          effective.cleanup();
        }
      };

      WEB_MCP_TOOL_REGISTRY.set(name, {
        agent,
        definition,
        execute: (input) => execute(input),
        name,
      });
      registeredNames.push(name);

      for (const ctx of contexts) {
        try {
          const reg = ctx.registerTool?.(
            {
              ...(definition.annotations !== undefined
                ? { annotations: definition.annotations }
                : {}),
              description: definition.description,
              execute,
              inputSchema: definition.inputSchema,
              name,
              ...(definition.title !== undefined
                ? { title: definition.title }
                : {}),
            },
            {
              ...(exposedTo ? { exposedTo } : {}),
              signal: controller.signal,
            }
          );
          if (typeof reg === 'function') {
            disposers.push(reg);
          } else if (
            reg &&
            typeof (reg as PromiseLike<unknown>).then === 'function'
          ) {
            void Promise.resolve(reg).catch((error: unknown) => {
              onErrorRef.current?.(error);
            });
          }
        } catch (error) {
          onErrorRef.current?.(error);
        }
      }
    }

    return () => {
      controller.abort();
      for (const name of registeredNames) {
        if (WEB_MCP_TOOL_REGISTRY.get(name)?.agent === agent) {
          WEB_MCP_TOOL_REGISTRY.delete(name);
        }
      }
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // Best-effort cleanup for external modelContext disposers.
        }
      }
    };
  }, [agent, enabled, exposedToKey, modelContextOpt, prefix]);
}

/** Configuration options for managing multi-document workspace AI sessions. */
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

/** State and controls returned by the workspace AI session hook. */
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

/** Manages threads, streaming replies, and document edit review for workspace AI. */
export function useWorkspaceAiSession(
  options?: UseWorkspaceAiSessionOptions
): UseWorkspaceAiSessionResult {
  const [threads, setThreadsState] = useState<readonly any[]>(
    () => options?.storedThreads ?? []
  );
  const [tools, setTools] = useState<any>(
    () => options?.storedTools ?? options?.initialTools ?? {}
  );
  const [status, setStatus] = useState<WorkspaceAiSessionStatus>('idle');
  const [sessionError, setSessionError] = useState<Error | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const activeEditor = options?.activeEditor?.editor ?? null;
  const authorId = options?.agentId ?? 'ai';
  const editLens = options?.editLens ?? 'allow-all';

  const setThreads = useCallback(
    (next: ((current: readonly any[]) => readonly any[]) | readonly any[]) => {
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
    async (
      request: unknown
    ): Promise<
      Readonly<{ edits?: readonly EditorEditItem[]; text: string }>
    > => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setSessionError(null);
      setStatus('streaming');
      try {
        let reply: Readonly<{
          edits?: readonly EditorEditItem[];
          text: string;
        }>;
        if (options?.fallbackRespond) {
          reply = await options.fallbackRespond(request, {
            getBlocks: () =>
              activeEditor ? readEditableBlocks(activeEditor) : [],
            getPages: () => options.pages ?? [],
            signal: controller.signal,
          });
        } else {
          reply = { text: '' };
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
          return { text: '' };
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
      setTools((prev: unknown) => {
        const next = {
          ...(prev as Record<string, unknown>),
          [field]: value,
        };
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
