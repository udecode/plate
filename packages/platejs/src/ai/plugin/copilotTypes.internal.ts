import {
  type Commit,
  contentSliceFromJSON,
  createPortToken,
  type Descendant,
  type Editor,
  getNodeAtDoc,
  getSpeculativeLane,
  type InsertTextInput,
  isRange,
  type NodeKey,
  nodesBlock,
  nodesInsert,
  nodesIsEmpty,
  nodesReplaceChildren,
  nodeText,
  type Point,
  type Range,
  rangeIsCollapsed,
  selectionGet,
  selectionIsAtBlockEnd,
  selectionIsCollapsed,
  selectionRoot as plateSelectionRoot,
  selectionSet,
  sliceReplace,
  type SpeculativeLane,
  type StateStore,
  textDelete,
  textInsert,
  type Transaction,
} from '../../core';
import {
  parseMarkdown,
  MarkdownPlugin,
  type MarkdownStream,
} from '../../markdown';
import { createAIEditorView, getRootOwner } from './aiDraftRuntime.internal';
import type { AIVisibilityLens } from './aiPolicy.internal';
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
  suggestionNodes: readonly Descendant[];
  suggestionText: string | null;
  triggerQuery: (options: { editor: Editor }) => boolean;
};

export type CopilotLaneMeta = Readonly<{
  blockKey: NodeKey;
  clearStream?: boolean;
  consumedDelta?: readonly Descendant[];
}>;

export type ActiveStreamSession = {
  abortController: AbortController;
  blockKey: NodeKey | null;
  consumedNodes: readonly Descendant[];
  lastGoodNodes: readonly Descendant[];
  markdownStream: MarkdownStream;
  point: Point | null;
  poisoned: boolean;
  rawAccepted: string;
  rootView: Editor;
  truncated: boolean;
};

export interface CopilotDomViewAdapter {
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
  activeLane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta> | null;
  activeStream: ActiveStreamSession | null;
  debouncedDelay: number | null;
  debouncedTrigger: DebouncedFn<[Editor]> | null;
  disposed: boolean;
  readonly domAdapters: Set<CopilotDomViewAdapter>;
  mounted: boolean;
  ops: CopilotRuntimeOps | null;
  pendingTypeAhead: {
    readonly consumed: readonly Descendant[];
    readonly prevAnchor: Point;
    readonly remaining: readonly Descendant[];
  } | null;
  previousSelection: Range | null;
  store: StateStore<BaseCopilotPluginState> | null;
  readonly txConsumed: WeakMap<object, readonly Descendant[]>;
  readonly txDraftLanes: WeakMap<
    object,
    {
      blockKey: NodeKey;
      lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>;
      nodes: readonly Descendant[];
    } | null
  >;
  unsubActiveLane: (() => void) | null;
}

export type CopilotController = Readonly<{
  readonly dispose: () => void;
  readonly isWritable: () => boolean;
  readonly onBlur: () => void;
  readonly onCommit: (commit: Commit) => void;
  readonly onInsertText: (ctx: {
    readonly input: InsertTextInput;
    readonly next: (input?: InsertTextInput) => boolean;
    readonly tx: Transaction;
  }) => boolean;
  readonly onMouseDown: () => void;
  readonly ops: CopilotRuntimeOps;
  readonly registerDomAdapter: (adapter: CopilotDomViewAdapter) => () => void;
  readonly stop: () => void;
}>;

export const EMPTY_COPILOT_NODES: readonly Descendant[] = Object.freeze([]);
export const COPILOT_LANE_ID = 'copilot.suggestion';
export const COPILOT_SKIP_ABORT_TAG = 'skip-copilot-abort';
export const COPILOT_STOP_STREAM_TAG = 'copilot-stop-stream';
export const COPILOT_CLEAR_STREAM_TAG = 'copilot-clear-stream';
export const COPILOT_DEPENDENCIES = [MarkdownPlugin] as const;

export const COPILOT_OPS_PORT =
  /*#__PURE__*/
  createPortToken<CopilotRuntimeOps>('CopilotOpsPort');

const COPILOT_RUNTIMES = new WeakMap<Editor, CopilotEditorRuntime>();

export const getCopilotRuntime = (editor: Editor): CopilotEditorRuntime => {
  const owner = getRootOwner(editor);
  let rt = COPILOT_RUNTIMES.get(owner);
  if (!rt) {
    rt = {
      activeLane: null,
      activeStream: null,
      debouncedDelay: null,
      debouncedTrigger: null,
      disposed: false,
      domAdapters: new Set(),
      mounted: false,
      ops: null,
      pendingTypeAhead: null,
      previousSelection: null,
      store: null,
      txConsumed: new WeakMap(),
      txDraftLanes: new WeakMap(),
      unsubActiveLane: null,
    };
    COPILOT_RUNTIMES.set(owner, rt);
  }
  return rt;
};

export const getCopilotOps = (editor: Editor): CopilotRuntimeOps | null =>
  editor.getPort(COPILOT_OPS_PORT) ?? getCopilotRuntime(editor).ops;

export const parseCopilotInlineBlockText = (
  editor: Editor,
  rawText: string
): readonly Descendant[] => {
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
  nodes: readonly Descendant[]
): void => {
  if (nodes.length === 0) return;
  const sel = tx.selection();
  if (!sel || !isRange(sel)) {
    sliceReplace(
      tx,
      contentSliceFromJSON({ content: nodes, openEnd: 0, openStart: 0 })
    );
    return;
  }
  const hasRichNodes = nodes.some(
    (n) =>
      typeof n === 'object' &&
      n !== null &&
      ('children' in n ||
        Object.keys(n).some(
          (k) => k !== 'text' && (n as Record<string, unknown>)[k] !== undefined
        ))
  );
  const isCollapsed = rangeIsCollapsed(sel);
  const selLeaf = isCollapsed
    ? getNodeAtDoc(tx.getValue(), sel.anchor.path, plateSelectionRoot(sel))
    : null;
  const canInsertPlainDirectly =
    !hasRichNodes &&
    isCollapsed &&
    selLeaf !== null &&
    typeof (selLeaf as { text?: unknown }).text === 'string' &&
    Object.keys(normalizeTextMarks(selLeaf)).length === 0;
  if (canInsertPlainDirectly) {
    const plain = nodes
      .map((n) =>
        typeof (n as { text?: unknown }).text === 'string'
          ? (n as { text: string }).text
          : ''
      )
      .join('');
    if (plain.length > 0) {
      tx.setStoredMarks?.(null);
      textInsert(tx, plain);
    }
    return;
  }

  if (!rangeIsCollapsed(sel)) {
    textDelete(tx);
  }
  const curSel = tx.selection();
  if (!curSel || !isRange(curSel)) return;
  const root = plateSelectionRoot(curSel);
  const { offset, path } = curSel.anchor;
  const parentPath = path.slice(0, -1);
  const leafIndex = path.at(-1) ?? 0;
  const rawLeaf = getNodeAtDoc(tx.getValue(), path, root);
  if (!rawLeaf || typeof (rawLeaf as { text?: unknown }).text !== 'string') {
    sliceReplace(
      tx,
      contentSliceFromJSON({ content: nodes, openEnd: 0, openStart: 0 })
    );
    return;
  }
  const leaf = rawLeaf as Record<string, unknown> & { readonly text: string };
  const leafMarks = normalizeTextMarks(leaf);
  const { text: _leafText, ...leafRest } = leaf;

  const beforeText = leaf.text.slice(0, offset);
  const afterText = leaf.text.slice(offset);
  const replacement: Descendant[] = [];

  if (beforeText.length > 0) {
    replacement.push({ ...leafRest, text: beforeText });
  }
  for (const node of nodes) {
    const prev = replacement.at(-1);
    if (
      prev &&
      typeof (prev as { text?: unknown }).text === 'string' &&
      !('children' in prev) &&
      typeof (node as { text?: unknown }).text === 'string' &&
      !('children' in node)
    ) {
      const prevMarks = normalizeTextMarks(prev);
      const nextMarks = normalizeTextMarks(node);
      if (
        Object.keys(prevMarks).length === Object.keys(nextMarks).length &&
        Object.keys(prevMarks).every((k) => prevMarks[k] === nextMarks[k])
      ) {
        replacement[replacement.length - 1] = {
          ...prev,
          text:
            (prev as { text: string }).text + (node as { text: string }).text,
        };
        continue;
      }
    }
    replacement.push(node);
  }

  const lastInsertedIdx = replacement.length - 1;
  const lastInserted = replacement[lastInsertedIdx];
  const needsTrailingText =
    afterText.length > 0 || !lastInserted || 'children' in lastInserted;

  let caretOffsetInReplacement = lastInsertedIdx;
  let caretTextOffset = 0;

  if (lastInserted && !('children' in lastInserted)) {
    caretTextOffset = (lastInserted as { text: string }).text.length;
  }

  if (needsTrailingText) {
    if (
      afterText.length > 0 &&
      lastInserted &&
      !('children' in lastInserted) &&
      Object.keys(leafMarks).length ===
        Object.keys(normalizeTextMarks(lastInserted)).length &&
      Object.keys(leafMarks).every(
        (k) => leafMarks[k] === (lastInserted as Record<string, unknown>)[k]
      )
    ) {
      replacement[lastInsertedIdx] = {
        ...lastInserted,
        text: (lastInserted as { text: string }).text + afterText,
      };
    } else {
      replacement.push(
        afterText.length > 0 ? { ...leafRest, text: afterText } : { text: '' }
      );
      if (lastInserted && 'children' in lastInserted) {
        caretOffsetInReplacement = replacement.length - 1;
        caretTextOffset = 0;
      }
    }
  }

  nodesReplaceChildren(tx, [], {
    at: parentPath,
    count: 1,
    index: leafIndex,
    root,
  });
  nodesInsert(tx, replacement, { at: [...parentPath, leafIndex], root });

  const caretPoint: Point = {
    offset: caretTextOffset,
    path: [...parentPath, leafIndex + caretOffsetInReplacement],
    ...(root !== undefined ? { root } : {}),
  };
  selectionSet(tx, {
    anchor: caretPoint,
    focus: caretPoint,
    kind: 'text',
    ...(root !== undefined ? { root } : {}),
  });
  tx.setStoredMarks?.(null);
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
    const activeLane = getSpeculativeLane(editor, COPILOT_LANE_ID);
    if (
      activeLane &&
      activeLane.status === 'active' &&
      Array.isArray(activeLane.hypothesisTail) &&
      activeLane.hypothesisTail.length > 0
    ) {
      return false;
    }
    const block = nodesBlock(editor);
    return (
      !!block &&
      !isCopilotCodeBlock(editor, block[0]) &&
      !nodesIsEmpty(editor, block[0]) &&
      nodeText(block[0]).at(-1) === ' '
    );
  },
  getPrompt: ({ editor }) => {
    const lens = getCopilotRuntime(editor).store?.get('lens');
    return buildCopilotFIMPrompt(editor, lens);
  },
  triggerQuery: ({ editor }) => {
    const selection = selectionGet(editor);
    if (
      !selection ||
      !selectionIsCollapsed(editor) ||
      !selectionIsAtBlockEnd(editor)
    ) {
      return false;
    }
    const selectionRoot = plateSelectionRoot(selection);
    const view =
      selectionRoot !== undefined && selectionRoot !== editor.state.root
        ? createAIEditorView(editor, { root: selectionRoot })
        : editor;
    const block = nodesBlock(view, { at: selection });
    if (!block) return false;
    return (
      !isCopilotCodeBlock(view, block[0]) &&
      !isAIPathNonWritable(view, block[1])
    );
  },
};
