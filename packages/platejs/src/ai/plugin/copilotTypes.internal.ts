import {
  blockOf,
  deleteRange,
  type Editor,
  ends,
  insertSlice,
  isCollapsed,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  point,
  type Point,
  rangeOf,
  type Receipt,
  replace,
  select,
  selectionOf,
  sliceOf,
  type Span,
  speculativeLanes,
  type SpeculativeLane,
  type StateStore,
  textOf,
  type Transaction,
  widthOf,
} from '../../core';
import {
  MarkdownPlugin,
  type MarkdownStream,
  parseMarkdown,
} from '../../markdown';
import { getRootOwner } from './aiDraftRuntime.internal';
import type { AIVisibilityLens } from './aiPolicy.internal';
import { pathOfBlock } from './aiTree.internal';
import {
  buildCopilotFIMPrompt,
  isCopilotCodeBlock,
  normalizeCopilotInlineNodes,
  normalizeTextMarks,
  truncateCopilotInlineText,
} from './copilotInline.internal';
import { isAIPathNonWritable } from './lockedContext.internal';

export const COPILOT_PLUGINS = Object.freeze({
  footnote: 'footnoteReference',
});

export type DebouncedFn<TArgs extends unknown[]> = ((
  ...args: TArgs
) => void) & {
  cancel: () => void;
};

export function debounce<TArgs extends unknown[]>(
  fn: (...args: TArgs) => void,
  waitMs: number
): DebouncedFn<TArgs> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const debounced = ((...args: TArgs) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, waitMs);
  }) as DebouncedFn<TArgs>;
  debounced.cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return debounced;
}

const nonSpaceRegex = /^\s*(\S)/;
const cjkCharRegex =
  /[\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;
const cjkMatchRegex =
  /^(\s*)([\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF])([\u3000-\u303F\uFF00-\uFFEF])?/;
const nonCjkMatchRegex =
  /^(\s*\S+?)(?=[\s\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]|$)/;

/** Context passed to an in-process `BaseCopilotPlugin` completion callback. */
export type CopilotCompleteContext = Readonly<{
  editor: Editor;
  prompt: string;
  signal: AbortSignal;
}>;

/** Return value accepted from an in-process `BaseCopilotPlugin` completion callback. */
export type CopilotCompletionResult =
  | AsyncIterable<string>
  | Promise<AsyncIterable<string> | string | null | undefined>
  | string
  | null
  | undefined;

type CopilotCompleteCallbacks = {
  onError?: (error: Error) => void;
  onFinish?: (prompt: string, completion: string) => void;
};

type CopilotHttpCompleteOptions = CopilotCompleteCallbacks & {
  api: string;
  body?: Record<string, unknown> | (() => Record<string, unknown>);
  complete?: never;
  credentials?: RequestCredentials;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  headers?: HeadersInit;
  onResponse?: (response: Response) => Promise<void> | void;
};

type CopilotCallbackCompleteOptions = CopilotCompleteCallbacks & {
  api?: never;
  body?: never;
  complete: (context: CopilotCompleteContext) => CopilotCompletionResult;
  credentials?: never;
  fetch?: never;
  headers?: never;
  onResponse?: never;
};

/** Transport and callback configuration for `BaseCopilotPlugin` completion requests. */
export type CopilotCompleteOptions =
  | CopilotCallbackCompleteOptions
  | CopilotHttpCompleteOptions;

export type CallCompletionOptions = CopilotCompleteOptions & {
  editor: Editor;
  prompt: string;
  onChunk?: (delta: string, accumulated: string) => boolean;
};

/** Reactive store state and configuration owned by `BaseCopilotPlugin`. */
export type BaseCopilotPluginState = {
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
  renderGhostText: (() => unknown) | null;
  shouldAbort: boolean;
  suggestionNodeKey: NodeKey | null;
  suggestionNodes: readonly NodeJSON[];
  suggestionText: string | null;
  triggerQuery: (options: { editor: Editor }) => boolean;
};

export type CopilotLaneMeta = Readonly<{
  blockKey: NodeKey;
  clearStream?: boolean;
  consumedDelta?: readonly NodeJSON[];
}>;

export type ActiveStreamSession = {
  abortController: AbortController;
  blockKey: NodeKey | null;
  consumedNodes: readonly NodeJSON[];
  lastGoodNodes: readonly NodeJSON[];
  markdownStream: MarkdownStream;
  point: Point | null;
  poisoned: boolean;
  rawAccepted: string;
  rootView: Editor;
  truncated: boolean;
};

export interface CopilotDomViewAdapter {
  readonly isComposing?: () => boolean;
  readonly isFocused: () => boolean;
  readonly isWritable: () => boolean;
}

export interface CopilotRuntimeOps {
  readonly accept: (editor: Editor, tx: Transaction) => boolean | undefined;
  readonly acceptNextWord: (
    editor: Editor,
    tx: Transaction
  ) => boolean | undefined;
  readonly isSuggested: (key: NodeKey) => boolean;
  readonly reject: (editor: Editor, tx: Transaction) => boolean | undefined;
  readonly setBlockSuggestion: (
    editor: Editor,
    tx: Transaction,
    options: { readonly key?: NodeKey | null; readonly text: string }
  ) => void;
  readonly stop: () => void;
  readonly triggerSuggestion: (
    editor: Editor
  ) => Promise<boolean | undefined> | void;
}

export interface CopilotEditorRuntime {
  activeLane: SpeculativeLane<readonly NodeJSON[], CopilotLaneMeta> | null;
  activeStream: ActiveStreamSession | null;
  composing: boolean;
  debouncedDelay: number | null;
  debouncedTrigger: DebouncedFn<[Editor]> | null;
  disposed: boolean;
  readonly domAdapters: Set<CopilotDomViewAdapter>;
  mounted: boolean;
  ops: CopilotRuntimeOps | null;
  pendingTypeAhead: {
    readonly consumed: readonly NodeJSON[];
    readonly prevAnchor: Point;
    readonly remaining: readonly NodeJSON[];
  } | null;
  previousSelection: Span | null;
  skipAbortOnNextCommit: boolean;
  store: StateStore<BaseCopilotPluginState> | null;
  unsubActiveLane: (() => void) | null;
}

export type CopilotController = Readonly<{
  readonly dispose: () => void;
  readonly isWritable: () => boolean;
  readonly onBlur: () => void;
  readonly onCommit: (receipt: Receipt) => void;
  readonly onCompositionEnd: () => void;
  readonly onCompositionStart: () => void;
  readonly onInsertText: (ctx: {
    readonly input: string;
    readonly next: (input?: string) => boolean;
    readonly tx: Transaction;
  }) => boolean;
  readonly onMouseDown: () => void;
  readonly ops: CopilotRuntimeOps;
  readonly registerDomAdapter: (adapter: CopilotDomViewAdapter) => () => void;
  readonly stop: () => void;
}>;

export const EMPTY_COPILOT_NODES: readonly NodeJSON[] = Object.freeze([]);
export const COPILOT_LANE_ID = 'copilot.suggestion';
export const COPILOT_SKIP_ABORT_TAG = 'skip-copilot-abort';
export const COPILOT_STOP_STREAM_TAG = 'copilot-stop-stream';
export const COPILOT_CLEAR_STREAM_TAG = 'copilot-clear-stream';
export const COPILOT_DEPENDENCIES = [MarkdownPlugin] as const;

const COPILOT_RUNTIMES = new WeakMap<Editor, CopilotEditorRuntime>();

export const getCopilotRuntime = (editor: Editor): CopilotEditorRuntime => {
  const owner = getRootOwner(editor);
  let rt = COPILOT_RUNTIMES.get(owner);
  if (!rt) {
    rt = {
      activeLane: null,
      activeStream: null,
      composing: false,
      debouncedDelay: null,
      debouncedTrigger: null,
      disposed: false,
      domAdapters: new Set(),
      mounted: false,
      ops: null,
      pendingTypeAhead: null,
      previousSelection: null,
      skipAbortOnNextCommit: false,
      store: null,
      unsubActiveLane: null,
    };
    COPILOT_RUNTIMES.set(owner, rt);
  }
  return rt;
};

export const getCopilotOps = (editor: Editor): CopilotRuntimeOps | null =>
  getCopilotRuntime(editor).ops;

export const isCopilotComposing = (editor: Editor): boolean => {
  const rt = getCopilotRuntime(editor);
  if (rt.composing) return true;
  for (const adapter of rt.domAdapters) {
    if (adapter.isComposing?.()) return true;
  }
  return false;
};

export const parseCopilotInlineBlockText = (
  editor: Editor,
  rawText: string
): readonly NodeJSON[] => {
  const { text } = truncateCopilotInlineText(rawText);
  if (!text) return EMPTY_COPILOT_NODES;
  const parsed = parseMarkdown(text, editor, {
    lossPolicy: 'allow',
    mode: 'inline',
  });
  if (parsed.ok) {
    return normalizeCopilotInlineNodes(parsed.slice.content);
  }
  return Object.freeze([{ text }]);
};

export const insertCopilotInlineNodes = (
  tx: Transaction,
  nodes: readonly NodeJSON[]
): void => {
  if (nodes.length === 0) return;
  const sel = selectionOf(tx);
  const range = rangeOf(sel);
  if (!range) {
    insertSlice(tx, sliceOf(nodes, 0, 0));
    return;
  }

  const hasRichNodes = nodes.some(
    (n) => !isTextNode(n) || Object.keys(normalizeTextMarks(n)).length > 0
  );

  if (!isCollapsed(range)) {
    deleteRange(tx, range);
  }

  const curRange = rangeOf(selectionOf(tx));
  if (!curRange) return;
  const { from, root } = ends(curRange);

  if (!hasRichNodes) {
    const plain = nodes.map((n) => (isTextNode(n) ? n.text : '')).join('');
    if (plain.length > 0) {
      replace(tx, from, from, root, [{ text: plain }]);
      select(tx, point(from + plain.length, root));
      tx.marks({});
    }
    return;
  }

  const insertedWidth = nodes.reduce(
    (sum, node) => sum + widthOf(tx.state, node),
    0
  );
  replace(tx, from, from, root, nodes);
  select(tx, point(from + insertedWidth, root));
  tx.marks({});
};

export const initialCopilotState: BaseCopilotPluginState = {
  abortController: null,
  completeOptions: null,
  completion: '',
  debounceDelay: 0,
  error: null,
  getNextWord: ({ text }) => {
    if (!text) return { firstWord: '', remainingText: '' };
    const firstNonSpaceCharacter = nonSpaceRegex.exec(text)?.[1];
    if (!firstNonSpaceCharacter) {
      return { firstWord: '', remainingText: '' };
    }
    const match = cjkCharRegex.test(firstNonSpaceCharacter)
      ? cjkMatchRegex.exec(text)
      : nonCjkMatchRegex.exec(text);
    if (!match) {
      return cjkCharRegex.test(firstNonSpaceCharacter)
        ? { firstWord: '', remainingText: text }
        : { firstWord: text, remainingText: '' };
    }
    const firstWord = match[0];
    return {
      firstWord,
      remainingText: text.slice(firstWord.length),
    };
  },
  isLoading: false,
  lens: 'allow-all',
  renderGhostText: null,
  shouldAbort: true,
  suggestionNodeKey: null,
  suggestionNodes: EMPTY_COPILOT_NODES,
  suggestionText: null,
  autoTriggerQuery: ({ editor }) => {
    const activeLane = speculativeLanes(editor).find(
      (lane) => lane.id === COPILOT_LANE_ID
    );
    if (
      activeLane &&
      activeLane.status === 'active' &&
      Array.isArray(activeLane.tail) &&
      activeLane.tail.length > 0
    ) {
      return false;
    }
    const block = blockOf(editor);
    if (!block) return false;
    const text = textOf(editor, block.key);
    return (
      !isCopilotCodeBlock(editor, block.node) &&
      text.length > 0 &&
      text.at(-1) === ' '
    );
  },
  getPrompt: ({ editor }) => {
    const lens = getCopilotRuntime(editor).store?.get('lens');
    return buildCopilotFIMPrompt(editor, lens);
  },
  triggerQuery: ({ editor }) => {
    const range = rangeOf(selectionOf(editor));
    if (!range || !isCollapsed(range)) return false;
    const block = blockOf(editor, range.focus);
    if (!block) return false;
    if (range.focus.pos !== block.end) return false;
    const path = pathOfBlock(editor, block);
    if (path.length === 0) return false;
    return (
      !isCopilotCodeBlock(editor, block.node) &&
      !isAIPathNonWritable(editor, path, block.root)
    );
  },
};
