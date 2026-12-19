'use client';

import React from 'react';
import { createPortal } from 'react-dom';

import {
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  LockPolicyPort,
  NodeApi,
  type NodeKey,
  PathApi,
  type PluginHandle,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
  subscribeEditorViewState,
} from '../../../core';
import { isEditorViewComposing } from '../../../core/editor-view';
import { ContentSlice } from '../../../core/tree-api';
import {
  type AIVisibilityLens,
  isAIPathNonWritable,
} from '../../../features/ai/aiPolicy.internal';
import {
  createAIEditorView as createEditorView,
  MarkdownPlugin,
  type MarkdownStream,
} from '../../../features/ai/copilotRuntime.internal';
import {
  definePlugin,
  type Editor,
  ElementContext,
  type ReactPluginConfigOptions,
} from '../../react';
import { AIPlugin } from './AIPlugin';
import {
  buildCopilotFIMPrompt,
  coalesceInlineNodes,
  getSuggestionPlainText,
  isCopilotCodeBlock,
  isSingleWordPlainMatch,
  matchCopilotTypeAhead,
  normalizeCopilotInlineNodes,
  normalizeTextMarks,
  preserveIntermediateTrailingSpace,
  splitNextSuggestionWord,
  subtractConsumedInlineNodes,
  truncateCopilotInlineText,
} from './copilotInline.internal';
import {
  type CopilotLaneSnapshot as SpeculativeLaneSnapshot,
  type CopilotSpeculativeLane as SpeculativeLane,
  createCopilotDecorationSource as createSpeculativeDecorationSource,
  ensureCopilotTxToken,
  flushCopilotLaneTxOps,
  getCopilotSpeculativeLane as getSpeculativeLane,
  openCopilotSpeculativeLane as openSpeculativeLane,
  readCopilotLaneRoot,
  readCopilotTxToken,
  scheduleCopilotAfterCommit,
} from './copilotLane.internal';

const PROMPT_EDITOR_RECEIVE_TAG = 'prompt-editor-receive';

const PROMPT_EDITOR_PLUGIN_HANDLE = {
  key: 'prompt_editor',
} as unknown as PluginHandle<
  'prompt_editor',
  Record<string, unknown>,
  ElementNode,
  Record<string, never>,
  Readonly<{ isTriggerActive: () => boolean }>,
  Readonly<{ isReceiving: boolean }>
>;

const PLUGINS = Object.freeze({
  footnote: 'footnoteReference',
});

type DebouncedFn<TArgs extends unknown[]> = ((...args: TArgs) => void) & {
  cancel: () => void;
};

function debounce<TArgs extends unknown[]>(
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

const hasNonWritableAt = (editor: Editor, selection: unknown): boolean => {
  const lockPort = editor.getPort(LockPolicyPort);
  if (!lockPort || !selection || typeof selection !== 'object') return false;
  const root = editor.read.view.root();
  if (RangeApi.isRange(selection)) {
    const [start, end] = RangeApi.edges(selection);
    return (
      lockPort.isPathLocked(start.path, root) ||
      lockPort.isPathLocked(end.path, root)
    );
  }
  return false;
};

const nonSpaceRegex = /^\s*(\S)/;
const cjkCharRegex =
  /[\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;
const cjkMatchRegex =
  /^(\s*)([\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF])([\u3000-\u303F\uFF00-\uFFEF])?/;
const nonCjkMatchRegex =
  /^(\s*\S+?)(?=[\s\u1100-\u11FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]|$)/;

/** Context passed to an in-process `CopilotPlugin` completion callback. */
type CopilotCompleteContext = Readonly<{
  editor: Editor;
  prompt: string;
  signal: AbortSignal;
}>;

/** Return value accepted from an in-process `CopilotPlugin` completion callback. */
type CopilotCompletionResult =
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

/** Transport and callback configuration for `CopilotPlugin` completion requests. */
type CopilotCompleteOptions =
  | CopilotCallbackCompleteOptions
  | CopilotHttpCompleteOptions;

type CallCompletionOptions = CopilotCompleteOptions & {
  editor: Editor;
  prompt: string;
  onChunk?: (delta: string, accumulated: string) => boolean;
};

const isAsyncIterable = (value: unknown): value is AsyncIterable<string> =>
  typeof value === 'object' && value !== null && Symbol.asyncIterator in value;

const hasIteratorReturn = (
  value: unknown
): value is { return: () => unknown } =>
  typeof value === 'object' &&
  value !== null &&
  'return' in value &&
  typeof value.return === 'function';

/** Reactive store state and configuration owned by `CopilotPlugin`. */
type CopilotPluginState = {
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

type CopilotLaneMeta = Readonly<{
  blockKey: NodeKey;
  clearStream?: boolean;
}>;

const EMPTY_NODES: readonly Descendant[] = Object.freeze([]);
const insertCopilotInlineNodes = (
  tx: any,
  nodes: readonly Descendant[]
): void => {
  if (nodes.length === 0) return;
  const sel = tx.selection();
  if (!sel || !RangeApi.isRange(sel)) {
    tx.slice.replace(ContentSlice.closed(nodes));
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
  if (!hasRichNodes) {
    const plain = nodes
      .map((n) =>
        typeof (n as { text?: unknown }).text === 'string'
          ? (n as { text: string }).text
          : ''
      )
      .join('');
    if (plain.length > 0) {
      tx.text.insert(plain);
    }
    return;
  }

  if (!RangeApi.isCollapsed(sel)) {
    tx.text.delete();
  }
  const curSel = tx.selection();
  if (!curSel || !RangeApi.isRange(curSel)) return;
  const root = SelectionApi.root(curSel);
  const { offset, path } = curSel.anchor;
  const parentPath = path.slice(0, -1);
  const leafIndex = path.at(-1) ?? 0;
  const rawLeaf = getNodeAtDoc(tx.getValue(), path, root);
  if (!rawLeaf || typeof (rawLeaf as { text?: unknown }).text !== 'string') {
    tx.slice.replace(ContentSlice.closed(nodes));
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
      replacement.push({ ...leafRest, text: afterText });
      if (lastInserted && 'children' in lastInserted) {
        caretOffsetInReplacement = replacement.length - 1;
        caretTextOffset = 0;
      }
    }
  }

  tx.removeNodes(parentPath, leafIndex, 1, root);
  tx.insertNodes(parentPath, leafIndex, replacement, root);

  const caretPoint: Point = {
    offset: caretTextOffset,
    path: [...parentPath, leafIndex + caretOffsetInReplacement],
    ...(root !== undefined ? { root } : {}),
  };
  tx.selection.set({
    anchor: caretPoint,
    focus: caretPoint,
    kind: 'text',
    ...(root !== undefined ? { root } : {}),
  });
};

const COPILOT_LANE_ID = 'copilot.suggestion';
const COPILOT_SKIP_ABORT_TAG = 'skip-copilot-abort';

const isCopilotLaneSnapshot = (
  lane: SpeculativeLaneSnapshot
): lane is SpeculativeLaneSnapshot<readonly Descendant[], CopilotLaneMeta> =>
  lane.id === COPILOT_LANE_ID;

const COPILOT_CONSUMED_KEY = 'copilot.consumed';

const dependencies = [MarkdownPlugin] as const;

const parseInlineBlockText = (
  editor: Editor,
  rawText: string
): readonly Descendant[] => {
  const { text } = truncateCopilotInlineText(rawText);

  if (!text) return EMPTY_NODES;

  const parsed = editor.plugin(MarkdownPlugin).api.parseInline(text, {
    lossPolicy: 'allow',
  });

  if (parsed.ok) {
    return normalizeCopilotInlineNodes(parsed.slice.content);
  }

  return Object.freeze([{ text }]);
};

const initialState: CopilotPluginState = {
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
  suggestionNodes: EMPTY_NODES,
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

    const block = editor.read.nodes.block();

    return (
      !!block &&
      !isCopilotCodeBlock(editor, block[0]) &&
      !editor.read.nodes.isEmpty(block[0]) &&
      NodeApi.string(block[0]).at(-1) === ' '
    );
  },
  getPrompt: ({ editor }) => {
    const lens = editor.plugin(BaseCopilotPlugin).store.get('lens');

    return buildCopilotFIMPrompt(editor, lens);
  },
  triggerQuery: ({ editor }) => {
    const selection = editor.read.selection();

    if (
      !selection ||
      !editor.read.selection.isCollapsed() ||
      !editor.read.selection.isAtBlockEnd()
    ) {
      return false;
    }

    const selectionRoot = SelectionApi.root(selection);
    const view =
      selectionRoot !== undefined && selectionRoot !== editor.read.view.root()
        ? createEditorView(editor, { root: selectionRoot })
        : editor;
    const block = view.read.nodes.block({ at: selection });

    if (!block) return false;

    return (
      !isCopilotCodeBlock(view, block[0]) &&
      !isAIPathNonWritable(view, block[1])
    );
  },
};

type ActiveStreamSession = {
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

/**
 * React plugin for inline ghost-text completions backed by `SpeculativeLane`,
 * streaming inline Markdown parsing, parsed-node word acceptance, mark-aware
 * type-ahead, and visibility-filtered FIM prompts.
 */
interface CopilotEditorRuntime {
  activeLane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta> | null;
  activeStream: ActiveStreamSession | null;
  debouncedDelay: number | null;
  debouncedTrigger: DebouncedFn<[Editor]> | null;
  mounted: boolean;
  pendingTypeAhead: {
    readonly consumed: readonly Descendant[];
    readonly prevAnchor: Point;
    readonly remaining: readonly Descendant[];
  } | null;
  previousSelection: Range | null;
  skipNextTypeAheadCommit: boolean;
  readonly txDraftLanes: Map<
    number,
    {
      blockKey: NodeKey;
      lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>;
      nodes: readonly Descendant[];
    } | null
  >;
  unsubActiveLane: (() => void) | null;
  readonly views: Set<HTMLElement>;
}

const COPILOT_RUNTIMES = new WeakMap<Editor, CopilotEditorRuntime>();

const getCopilotRuntime = (editor: Editor): CopilotEditorRuntime => {
  let rt = COPILOT_RUNTIMES.get(editor);
  if (!rt) {
    rt = {
      activeLane: null,
      activeStream: null,
      debouncedDelay: null,
      debouncedTrigger: null,
      mounted: false,
      pendingTypeAhead: null,
      previousSelection: null,
      skipNextTypeAheadCommit: false,
      txDraftLanes: new Map(),
      unsubActiveLane: null,
      views: new Set(),
    };
    COPILOT_RUNTIMES.set(editor, rt);
  }
  return rt;
};

const BaseCopilotPlugin = definePlugin({
  dependencies,
  editOnly: { on: false },
  initialState,
  key: 'copilot',
  shortcuts: {
    accept: {
      handler: ({ editor }) =>
        editor.plugin(BaseCopilotPlugin).update.accept() !== false,
      keys: 'tab',
      priority: 20,
    },
    reject: {
      handler: ({ editor }) =>
        editor.plugin(BaseCopilotPlugin).update.reject() !== false,
      keys: 'escape',
    },
  },
}).extend((context) => {
  const rt = getCopilotRuntime(context.editor);
  const freezeCompleteOptionsHeaders = () => {
    const opts = context.store.get().completeOptions;
    if (
      opts &&
      'headers' in opts &&
      Array.isArray(opts.headers) &&
      !Object.isFrozen(opts.headers)
    ) {
      const frozenTuples = Object.freeze(
        opts.headers.map((entry: unknown) =>
          Array.isArray(entry) ? Object.freeze([...entry]) : entry
        )
      );
      context.store.set({
        completeOptions: {
          ...opts,
          headers: frozenTuples as unknown as HeadersInit,
        },
      });
    }
  };
  context.store.subscribe(freezeCompleteOptionsHeaders);

  const { txDraftLanes, views } = rt;

  const syncStoreFromSnapshot = (
    snap: SpeculativeLaneSnapshot<readonly Descendant[], CopilotLaneMeta> | null
  ) => {
    const nextNodes =
      snap && snap.status === 'active' && snap.hypothesisTail.length > 0
        ? snap.hypothesisTail
        : EMPTY_NODES;
    const nextKey = nextNodes.length > 0 && snap ? snap.meta.blockKey : null;
    const currentStore = context.store.get();

    if (
      currentStore.suggestionNodeKey !== nextKey ||
      currentStore.suggestionNodes !== nextNodes
    ) {
      const footnoteEntry = context.editor.kit?.pluginsByKey?.get(
        PLUGINS.footnote
      );
      const footnoteType =
        (
          footnoteEntry?.handle as
            | { readonly node?: { readonly type?: string } }
            | undefined
        )?.node?.type ?? 'footnoteReference';

      context.store.set({
        suggestionNodeKey: nextKey,
        suggestionNodes: nextNodes,
        suggestionText: getSuggestionPlainText(nextNodes, footnoteType),
      });
    }
  };

  const readLiveLane = () => {
    if (!rt.activeLane) return null;
    const snap = rt.activeLane.snapshot();

    if (snap.status !== 'active') {
      return null;
    }

    return { lane: rt.activeLane, snap };
  };

  const readCurrentLane = () => {
    const live = readLiveLane();

    if (!live || live.snap.hypothesisTail.length === 0) {
      return null;
    }

    return live;
  };

  const getDraftLaneEntry = (tx: object) => {
    const tok = readCopilotTxToken(context.editor, tx);
    return tok !== null && txDraftLanes.has(tok)
      ? { has: true as const, value: txDraftLanes.get(tok) ?? null }
      : { has: false as const, value: null };
  };

  const setDraftLaneEntry = (
    tx: object,
    value: {
      blockKey: NodeKey;
      lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>;
      nodes: readonly Descendant[];
    } | null
  ) => {
    const tok = ensureCopilotTxToken(context.editor, tx);
    txDraftLanes.set(tok, value);
  };

  const readDraftLane = (tx: object) => {
    const entry = getDraftLaneEntry(tx);
    if (entry.has) {
      return entry.value;
    }
    const current = readCurrentLane();

    if (!current) return null;

    return {
      blockKey: current.snap.meta.blockKey,
      lane: current.lane,
      nodes: current.snap.hypothesisTail,
    };
  };

  const detachLane = () => {
    rt.unsubActiveLane?.();
    rt.unsubActiveLane = null;
    rt.activeLane = null;
    syncStoreFromSnapshot(null);
  };

  const subscribeLane = (
    lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>,
    attachImmediately: boolean
  ) => {
    const unsub = lane.subscribe((rawSnap) => {
      const snap = rawSnap ?? lane.snapshot();
      if (snap.status === 'active') {
        if (rt.activeLane !== lane) {
          rt.unsubActiveLane?.();
          rt.activeLane = lane;
          rt.unsubActiveLane = unsub;
        }
        syncStoreFromSnapshot(snap);
      } else if (rt.activeLane === lane) {
        if (snap.status === 'stale') {
          lane.abort();
        }
        detachLane();
        if (snap.meta.clearStream) {
          stop();
          context.store.set({ completion: null });
        }
      } else {
        unsub();
        if (snap.meta.clearStream) {
          stop();
          context.store.set({ completion: null });
        }
      }
    });

    if (attachImmediately) {
      rt.unsubActiveLane?.();
      rt.activeLane = lane;
      rt.unsubActiveLane = unsub;
      syncStoreFromSnapshot(lane.snapshot());
    }
  };

  const openOrUpdateLane = (
    targetView: Editor,
    blockKey: NodeKey,
    point: Point | null,
    nodes: readonly Descendant[],
    options?: {
      allowEmpty?: boolean;
      flush?: boolean;
      tx?: Parameters<SpeculativeLane['abort']>[0] extends
        | { tx?: infer T }
        | undefined
        ? T
        : never;
    }
  ): SpeculativeLane<readonly Descendant[], CopilotLaneMeta> | null => {
    if ((nodes.length === 0 && !options?.allowEmpty) || !point) {
      const draftToAbort = options?.tx
        ? getDraftLaneEntry(options.tx).value
        : undefined;

      if (draftToAbort && options?.tx) {
        draftToAbort.lane.abort({ tx: options.tx });
      } else if (rt.activeLane) {
        if (options?.tx) {
          rt.activeLane.abort({ tx: options.tx });
        } else {
          rt.activeLane.abort();
          detachLane();
        }
      }
      return null;
    }

    const existingDraft = options?.tx
      ? getDraftLaneEntry(options.tx).value
      : undefined;
    const existingSnap = existingDraft ? null : rt.activeLane?.snapshot();
    const targetRoot = point.root ?? targetView.read.view.root() ?? 'main';
    const samePoint =
      !existingDraft &&
      existingSnap &&
      existingSnap.status === 'active' &&
      existingSnap.anchor?.kind === 'point' &&
      PointApi.equals(existingSnap.anchor.at, point) &&
      (existingSnap.anchor.root ?? 'main') === targetRoot;

    if (rt.activeLane && samePoint) {
      const nextSnap = rt.activeLane.revise(
        { hypothesisTail: nodes, meta: { blockKey } },
        options?.tx ? { tx: options.tx } : undefined
      );
      if (!options?.tx) {
        if (options?.flush) rt.activeLane.flush();
        syncStoreFromSnapshot(nextSnap);
      }
      return rt.activeLane;
    }

    if (existingDraft && options?.tx) {
      existingDraft.lane.abort({ tx: options.tx });
    } else if (rt.activeLane) {
      if (options?.tx) {
        rt.activeLane.abort({ tx: options.tx });
      } else {
        rt.activeLane.abort();
        detachLane();
      }
    }

    const lane = openSpeculativeLane<readonly Descendant[], CopilotLaneMeta>(
      targetView,
      {
        anchor: {
          association: 'forward',
          at: point,
          deletion: 'drop',
          kind: 'point',
          ...(point.root !== undefined ? { root: point.root } : {}),
          side: 1,
        },
        deferDuringComposition: true,
        hypothesisTail: nodes,
        id: COPILOT_LANE_ID,
        meta: { blockKey },
        onConflict: 'abort',
        scheduler: options?.flush ? 'sync' : 'microtask',
        ...(options?.tx ? { tx: options.tx } : {}),
      }
    );

    subscribeLane(lane, !options?.tx);
    return lane;
  };

  const isAIActive = () => {
    const ai = context.editor.plugin(AIPlugin);
    const aiState = ai.installed ? ai.store.get() : undefined;

    return (
      aiState?.status === 'streaming' ||
      aiState?.status === 'reviewing' ||
      aiState?.open === true
    );
  };

  const isPromptEditorSuppressed = () => {
    const promptEditor = context.editor.plugin(PROMPT_EDITOR_PLUGIN_HANDLE);

    if (!promptEditor.installed) return false;

    return (
      promptEditor.store.get('isReceiving') ||
      promptEditor.read.isTriggerActive()
    );
  };

  const isWritable = () => {
    if (context.editor.read.view.isReadOnly()) return false;

    const selection = context.editor.read.selection();

    if (selection && hasNonWritableAt(context.editor, selection)) {
      return false;
    }

    return (
      !rt.mounted ||
      Array.from(views).some(
        (element) =>
          element.isConnected &&
          element.getAttribute('data-readonly') !== 'true' &&
          element.getAttribute('aria-readonly') !== 'true' &&
          element.getAttribute('aria-disabled') !== 'true'
      )
    );
  };

  const isMountedViewFocused = () => {
    if (context.editor.api.dom.isFocused()) return true;

    for (const element of views) {
      if (!element.isConnected) continue;
      const rootNode = element.getRootNode();
      const active =
        rootNode.nodeType === 11
          ? (rootNode as ShadowRoot).activeElement
          : element.ownerDocument?.activeElement;
      if (!active) continue;
      if (active === element) return true;
      if (element.contains(active)) {
        const nearestEditor = active.closest?.('[data-editor="true"]');
        if (nearestEditor && nearestEditor !== element) continue;
        let cursor: Element | null = active;
        let insideNonEditable = false;
        while (cursor && cursor !== element) {
          const ce = cursor.getAttribute('contenteditable');
          if (ce === 'false') {
            insideNonEditable = true;
            break;
          }
          if (ce === 'true' || ce === '' || ce === 'plaintext-only') break;
          cursor = cursor.parentElement;
        }
        if (!insideNonEditable) return true;
      }
    }

    return false;
  };

  const rejectOutsideTx = () => {
    const live = readLiveLane();
    const { abortController } = context.store.get();

    if (!live && !abortController) return false;

    if (live) {
      live.lane.abort();
      detachLane();
    }
    stop();
    context.store.set({ completion: null });

    return true;
  };

  const stop = () => {
    rt.debouncedTrigger?.cancel();
    const { abortController } = context.store.get();

    rt.activeStream = null;
    abortController?.abort();
    context.store.set({ abortController: null, isLoading: false });
  };

  const publishStreamNodes = (
    session: ActiveStreamSession,
    fullNodes: readonly Descendant[],
    flush = false
  ) => {
    if (rt.activeStream !== session) return;

    const remaining = subtractConsumedInlineNodes(
      fullNodes,
      session.consumedNodes
    );

    if (remaining === null) {
      stop();

      return;
    }

    if (
      session.blockKey &&
      hasNonWritableAt(session.rootView, session.blockKey)
    ) {
      stop();

      return;
    }

    const liveSelection = session.rootView.read.selection();
    const resolvedPoint =
      liveSelection && RangeApi.isCollapsed(liveSelection)
        ? liveSelection.anchor
        : session.point;

    if (!session.blockKey || !resolvedPoint) return;

    openOrUpdateLane(
      session.rootView,
      session.blockKey,
      resolvedPoint,
      remaining,
      {
        flush,
      }
    );
  };

  const attach = (element: HTMLElement) => {
    rt.mounted = true;
    views.add(element);
    const refresh = () => {
      if (!isWritable()) stop();
    };
    const observer = new MutationObserver(refresh);
    observer.observe(element, {
      attributes: true,
      attributeFilter: ['data-readonly', 'aria-readonly', 'aria-disabled'],
    });
    refresh();

    return () => {
      observer.disconnect();
      views.delete(element);
      refresh();
    };
  };

  const callCompletion = async (
    session: ActiveStreamSession,
    options: CallCompletionOptions
  ) => {
    const { abortController } = session;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let iterator: AsyncIterator<string> | undefined;
    let iteratorClosed = false;
    const closeIterator = () => {
      if (iteratorClosed || !iterator) return Promise.resolve();
      iteratorClosed = true;
      const target = iterator;

      return Promise.resolve()
        .then(() => target.return?.())
        .catch(() => {});
    };
    const isCurrent = () =>
      rt.activeStream === session &&
      context.store.get('abortController') === abortController &&
      !abortController.signal.aborted &&
      isWritable() &&
      !isAIActive() &&
      !isPromptEditorSuppressed();
    const abortActive = () => {
      void reader?.cancel().catch(() => {});
      void closeIterator();
    };
    abortController.signal.addEventListener('abort', abortActive, {
      once: true,
    });

    try {
      context.store.set({
        abortController,
        completion: '',
        error: null,
        isLoading: true,
      });

      let text = '';

      if (options.complete) {
        const result = await options.complete({
          editor: options.editor,
          prompt: options.prompt,
          signal: abortController.signal,
        });

        if (!isCurrent()) {
          if (hasIteratorReturn(result)) {
            void Promise.resolve()
              .then(() => result.return())
              .catch(() => {});
          }

          return null;
        }

        if (typeof result === 'string') {
          text = result;
          context.store.set({ completion: text });
          if (text) options.onChunk?.(text, text);
        } else if (isAsyncIterable(result)) {
          iterator = result[Symbol.asyncIterator]();

          while (true) {
            const step = await iterator.next();

            if (!isCurrent()) {
              await closeIterator();

              return null;
            }

            if (step.done) {
              iteratorClosed = true;
              break;
            }

            const delta = step.value;

            if (typeof delta !== 'string' || !delta) continue;

            text += delta;
            context.store.set({ completion: text });

            if (options.onChunk && !options.onChunk(delta, text)) {
              await closeIterator();
              break;
            }
          }
        }
      } else {
        const {
          api,
          body,
          credentials,
          fetch: fetcher = fetch,
          headers,
          onChunk,
          onResponse,
          prompt,
        } = options;
        const requestHeaders: Record<string, string> = {};

        if (headers instanceof Headers) {
          headers.forEach((value, key) => {
            requestHeaders[key] = value;
          });
        } else if (Array.isArray(headers)) {
          for (const [key, value] of headers) {
            requestHeaders[key] = value;
          }
        } else if (headers) {
          Object.assign(requestHeaders, headers);
        }

        if (
          !Object.keys(requestHeaders).some(
            (key) => key.toLowerCase() === 'content-type'
          )
        ) {
          requestHeaders['Content-Type'] = 'application/json';
        }

        const response = await fetcher(api, {
          body: JSON.stringify({
            prompt,
            ...(typeof body === 'function' ? body() : body),
          }),
          credentials,
          headers: requestHeaders,
          method: 'POST',
          signal: abortController.signal,
        });

        if (!isCurrent()) {
          await response.body?.cancel();

          return null;
        }
        await onResponse?.(response);
        if (!isCurrent()) {
          await response.body?.cancel();

          return null;
        }

        if (!response.ok) {
          throw new Error(
            (await response.text()) ||
              'Failed to fetch the completion response.'
          );
        }

        if (
          response.headers.get('content-type')?.includes('application/json')
        ) {
          const payload: unknown = await response.json();

          if (!isCurrent()) return null;

          if (
            typeof payload === 'object' &&
            payload !== null &&
            'text' in payload &&
            typeof payload.text === 'string'
          ) {
            ({ text } = payload);
            context.store.set({ completion: text });
            if (text) onChunk?.(text, text);
          }
        } else if (response.body) {
          reader = response.body.getReader();
          const decoder = new TextDecoder();

          while (true) {
            const { done, value } = await reader.read();

            if (!isCurrent()) {
              await reader.cancel().catch(() => {});

              return null;
            }

            if (done) break;

            const delta = decoder.decode(value, { stream: true });

            if (!delta) continue;

            text += delta;
            context.store.set({ completion: text });

            if (onChunk && !onChunk(delta, text)) {
              await reader.cancel().catch(() => {});
              break;
            }
          }

          const tail = decoder.decode();

          if (tail && !session.truncated && isCurrent()) {
            text += tail;
            context.store.set({ completion: text });
            onChunk?.(tail, text);
          }
        }
      }

      if (!isCurrent()) return null;

      options.onFinish?.(options.prompt, session.rawAccepted || text);

      return session.rawAccepted || text;
    } catch (error) {
      if (
        !isCurrent() ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        return null;
      }
      const failure = error instanceof Error ? error : new Error(String(error));
      context.store.set({ error: failure });
      options.onError?.(failure);
    } finally {
      abortController.signal.removeEventListener('abort', abortActive);
      void closeIterator();
      reader?.releaseLock();
      if (rt.activeStream === session) {
        rt.activeStream = null;
      }
      if (context.store.get('abortController') === abortController) {
        context.store.set({ abortController: null, isLoading: false });
      }
    }

    return undefined;
  };

  async function triggerImmediately(commandEditor: Editor) {
    const { completeOptions, getPrompt, isLoading, triggerQuery } =
      context.store.get();

    if (
      !isWritable() ||
      isLoading ||
      isAIActive() ||
      isPromptEditorSuppressed() ||
      isEditorViewComposing(commandEditor) ||
      !triggerQuery?.({ editor: commandEditor })
    ) {
      return false;
    }

    const prompt = getPrompt?.({ editor: commandEditor });

    if (!prompt) return false;

    const hasApi =
      typeof completeOptions?.api === 'string' &&
      completeOptions.api.length > 0;
    const hasComplete = typeof completeOptions?.complete === 'function';

    if (!completeOptions || (!hasApi && !hasComplete)) {
      context.store.set({
        error: new Error(
          'CopilotPlugin requires completeOptions.api or completeOptions.complete before requesting a completion.'
        ),
      });

      return false;
    }

    if (hasApi && hasComplete) {
      context.store.set({
        error: new Error(
          'CopilotPlugin accepts either completeOptions.api or completeOptions.complete, not both.'
        ),
      });

      return false;
    }

    stop();

    const selection = commandEditor.read.selection();
    const selectionRoot = selection ? SelectionApi.root(selection) : undefined;
    const rootView =
      selectionRoot !== undefined &&
      selectionRoot !== commandEditor.read.view.root()
        ? createEditorView(commandEditor, { root: selectionRoot })
        : commandEditor;
    const block = selection
      ? rootView.read.nodes.block({ at: selection })
      : rootView.read.nodes.block();
    const blockKey = block ? rootView.key(block[1]) : null;

    if (!blockKey || hasNonWritableAt(rootView, blockKey)) return false;

    const session: ActiveStreamSession = {
      abortController: new AbortController(),
      blockKey,
      consumedNodes: EMPTY_NODES,
      lastGoodNodes: EMPTY_NODES,
      markdownStream: commandEditor.plugin(MarkdownPlugin).api.stream({
        incompleteLinks: 'text',
        lossPolicy: 'allow',
        mode: 'inline',
      }),
      point:
        selection && RangeApi.isCollapsed(selection)
          ? selection.anchor
          : block
            ? (rootView.read.points.end(block[1]) ?? null)
            : null,
      poisoned: false,
      rawAccepted: '',
      rootView,
      truncated: false,
    };

    rt.activeStream = session;
    if (session.point && session.blockKey) {
      openOrUpdateLane(
        session.rootView,
        session.blockKey,
        session.point,
        EMPTY_NODES,
        { allowEmpty: true }
      );
    }

    const baseOptions = {
      editor: commandEditor,
      prompt,
      onChunk: (delta: string) => {
        if (
          rt.activeStream !== session ||
          session.poisoned ||
          session.truncated
        ) {
          return false;
        }

        const { cut, text: safeDelta } = truncateCopilotInlineText(delta);

        if (cut) {
          session.truncated = true;
        }

        if (safeDelta) {
          session.rawAccepted += safeDelta;
          const snapshot = session.markdownStream.append(safeDelta);

          if (snapshot.ok) {
            const normalized = preserveIntermediateTrailingSpace(
              normalizeCopilotInlineNodes(snapshot.nodes),
              session.rawAccepted
            );

            session.lastGoodNodes = normalized;
            publishStreamNodes(session, normalized);
          } else {
            session.poisoned = true;
            session.truncated = true;
            publishStreamNodes(session, session.lastGoodNodes);

            return false;
          }
        }

        if (cut) {
          if (session.lastGoodNodes.length > 0) {
            publishStreamNodes(session, session.lastGoodNodes);
          }

          return false;
        }

        return true;
      },
      onError: (error: Error) => {
        context.store.set({ error });
        completeOptions.onError?.(error);
      },
      onFinish: (sourcePrompt: string, completion: string) => {
        if (isAIActive() || isPromptEditorSuppressed()) return;
        if (blockKey && hasNonWritableAt(rootView, blockKey)) return;

        let finalNodes = session.lastGoodNodes;

        if (!session.poisoned && session.rawAccepted) {
          const finished = session.markdownStream.finish();

          if (finished.ok) {
            const normalizedFinished = normalizeCopilotInlineNodes(
              finished.slice.content
            );

            if (
              session.lastGoodNodes.length === 0 ||
              isSingleWordPlainMatch(session.lastGoodNodes, normalizedFinished)
            ) {
              finalNodes = normalizedFinished;
            }
          }
        }

        if (finalNodes.length > 0) {
          publishStreamNodes(session, finalNodes, true);
        }

        completeOptions.onFinish?.(sourcePrompt, completion);
      },
    };

    if (completeOptions.complete) {
      await callCompletion(session, {
        ...baseOptions,
        complete: completeOptions.complete,
      });
    } else {
      const { headers } = completeOptions;
      const isHeaderTupleList = (
        value: unknown
      ): value is ReadonlyArray<readonly [string, string]> =>
        Array.isArray(value);

      await callCompletion(session, {
        ...completeOptions,
        ...baseOptions,
        headers:
          headers instanceof Headers
            ? Object.fromEntries(headers.entries())
            : isHeaderTupleList(headers)
              ? Object.fromEntries(headers)
              : headers
                ? { ...headers }
                : undefined,
      });
    }

    return undefined;
  }

  const resolveTrigger = () => {
    const rawDelay = context.store.get().debounceDelay;
    const delay =
      typeof rawDelay === 'number' && Number.isFinite(rawDelay) && rawDelay > 0
        ? rawDelay
        : 0;

    if (delay === 0) {
      if (rt.debouncedTrigger) {
        rt.debouncedTrigger.cancel();
        rt.debouncedTrigger = null;
        rt.debouncedDelay = null;
      }

      return triggerImmediately;
    }

    if (!rt.debouncedTrigger || rt.debouncedDelay !== delay) {
      rt.debouncedTrigger?.cancel();
      const nextTrigger = debounce((commandEditor: Editor) => {
        void triggerImmediately(commandEditor);
      }, delay);
      rt.debouncedTrigger = nextTrigger;
      rt.debouncedDelay = delay;
      return nextTrigger;
    }

    return rt.debouncedTrigger;
  };

  return {
    slots: {
      // oxlint-disable-next-line eslint/func-name-matching -- React hooks require a named component in this slot.
      wrapRoot: function CopilotIntegration({ children, editableRef }) {
        const attachment = React.useRef<{
          element: HTMLElement;
          detach: () => void;
        } | null>(null);
        React.useLayoutEffect(() => {
          const element = editableRef.current;

          if (attachment.current?.element !== element) {
            attachment.current?.detach();
            attachment.current = element
              ? { element, detach: attach(element) }
              : null;
          }
          if (!isWritable()) stop();
        });
        React.useLayoutEffect(() => {
          const unsubscribeReadOnly = subscribeEditorViewState(
            context.editor,
            () => {
              if (!isWritable()) stop();
            }
          );

          return () => {
            unsubscribeReadOnly();
            attachment.current?.detach();
            attachment.current = null;
          };
        }, []);

        const [ghostRevision, setGhostRevision] = React.useState(0);
        React.useLayoutEffect(() => {
          let prevSnap = context.store.get();
          const checkStore = () => {
            const nextSnap = context.store.get();
            if (
              nextSnap.suggestionNodeKey !== prevSnap.suggestionNodeKey ||
              nextSnap.suggestionNodes !== prevSnap.suggestionNodes ||
              nextSnap.renderGhostText !== prevSnap.renderGhostText
            ) {
              prevSnap = nextSnap;
              setGhostRevision((v) => v + 1);
            }
          };
          const unsubStore = context.store.subscribe(checkStore);
          const unsubEd = context.editor.subscribe(() => {
            if (context.store.get().suggestionNodes.length > 0) {
              setGhostRevision((v) => v + 1);
            }
          });
          return () => {
            unsubStore();
            unsubEd();
          };
        }, []);

        const portalStoreRef = React.useRef<{
          current: HTMLElement | null;
          readonly listeners: Set<() => void>;
          readonly notify: () => void;
          readonly set: (next: HTMLElement | null) => void;
          readonly subscribe: (listener: () => void) => () => void;
        } | null>(null);
        if (!portalStoreRef.current) {
          const listeners = new Set<() => void>();
          const store = {
            current: null as HTMLElement | null,
            listeners,
            notify: () => {
              for (const listener of [...listeners]) {
                listener();
              }
            },
            set: (next: HTMLElement | null) => {
              if (store.current === next) return;
              store.current = next;
              store.notify();
            },
            subscribe: (listener: () => void) => {
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
              };
            },
          };
          portalStoreRef.current = store;
        }
        const portalStore = portalStoreRef.current;
        const portalHost = React.useSyncExternalStore(
          portalStore.subscribe,
          () => portalStore.current,
          () => null
        );

        React.useEffect(() => {
          void ghostRevision;
          const state = context.store.get();
          const hasGhost =
            state.suggestionNodes.length > 0 &&
            typeof state.renderGhostText === 'function';
          const editable =
            editableRef?.current ??
            (
              context.editor as unknown as {
                readonly api?: {
                  readonly dom?: {
                    readonly editable?: () => HTMLElement | null;
                  };
                };
              }
            ).api?.dom?.editable?.() ??
            null;
          const laneSnap = getSpeculativeLane(context.editor, COPILOT_LANE_ID);
          const laneRoot = readCopilotLaneRoot(laneSnap) ?? 'main';
          const editableRoot =
            editable?.getAttribute('data-editor-root') ?? 'main';

          if (!hasGhost || !editable || laneRoot !== editableRoot) {
            if (portalStore.current) {
              portalStore.current.remove();
              portalStore.set(null);
            }
            return undefined;
          }

          const syncPortalHost = () => {
            let target: HTMLElement | null = null;
            if (state.suggestionNodeKey !== null) {
              const keyStr = String(state.suggestionNodeKey);
              const matches = editable.querySelectorAll(
                `[data-editor-node-key="${keyStr}"], [data-node-key="${keyStr}"], [data-widget-key="${keyStr}"]`
              );
              for (const el of matches) {
                const candidate = el as HTMLElement;
                if (candidate.querySelector('li')) {
                  target = candidate;
                  break;
                }
                target ??= candidate;
              }
            }
            if (target) {
              const listItem =
                target.tagName === 'LI' ? target : target.querySelector('li');
              if (listItem && editable.contains(listItem)) {
                target = listItem;
              }
            }
            const mountParent = target ?? editable;
            if (
              portalStore.current?.parentElement === mountParent &&
              portalStore.current.isConnected
            ) {
              return;
            }
            portalStore.current?.remove();
            const span = mountParent.ownerDocument.createElement('span');
            span.setAttribute('data-editor-decoration-widget', 'true');
            span.setAttribute('data-copilot-ghost-host', 'true');
            span.setAttribute('contenteditable', 'false');
            mountParent.appendChild(span);
            portalStore.set(span);
          };

          syncPortalHost();

          if (typeof MutationObserver === 'undefined') return undefined;
          const observer = new MutationObserver(() => {
            syncPortalHost();
          });
          observer.observe(editable, { childList: true, subtree: true });
          return () => {
            observer.disconnect();
          };
        }, [children, editableRef, ghostRevision, portalHost, portalStore]);

        React.useEffect(
          () => () => {
            portalStore.current?.remove();
            portalStore.current = null;
          },
          [portalStore]
        );

        const ActiveGhost = context.store.get().renderGhostText;
        const activeState = context.store.get();
        const activeHasGhost =
          activeState.suggestionNodes.length > 0 &&
          typeof ActiveGhost === 'function';
        const laneSnapForGhost = activeHasGhost
          ? getSpeculativeLane(context.editor, COPILOT_LANE_ID)
          : null;
        const ghostBlockIndex = laneSnapForGhost?.anchor?.at?.path?.[0] ?? 0;
        const ghostBlockPath = React.useMemo(
          () => [ghostBlockIndex],
          [ghostBlockIndex]
        );
        const rawGhostRoot = readCopilotLaneRoot(laneSnapForGhost);
        const ghostRoot =
          rawGhostRoot && rawGhostRoot !== 'main' ? rawGhostRoot : undefined;
        const ghostElement = activeHasGhost
          ? context.editor.read.node(ghostBlockPath, ghostRoot)
          : null;
        const elementContextValue = React.useMemo(
          () =>
            ghostElement &&
            typeof ghostElement === 'object' &&
            'children' in ghostElement
              ? {
                  element: ghostElement as ElementNode,
                  path: ghostBlockPath,
                }
              : null,
          [ghostBlockPath, ghostElement]
        );

        return (
          <>
            {children}
            {portalHost && activeHasGhost && ActiveGhost
              ? createPortal(
                  elementContextValue ? (
                    <ElementContext.Provider value={elementContextValue}>
                      <ActiveGhost />
                    </ElementContext.Provider>
                  ) : (
                    <ActiveGhost />
                  ),
                  portalHost
                )
              : null}
          </>
        );
      },
    },
    update: ({ editor, tx }) => {
      const { store } = context;
      const applyPendingTypeAheadInTx = (
        current: NonNullable<ReturnType<typeof readDraftLane>>
      ): NonNullable<ReturnType<typeof readDraftLane>> | null => {
        let pendingTA = rt.pendingTypeAhead;
        if (pendingTA) {
          rt.pendingTypeAhead = null;
        } else if (!getDraftLaneEntry(tx).has) {
          const docSteps = tx.steps.filter((s) => s.kind !== 'setSelection');
          const snap = current.lane.snapshot();
          if (
            docSteps.length === 1 &&
            docSteps[0]?.kind === 'spliceText' &&
            docSteps[0].removed === '' &&
            PathApi.equals(docSteps[0].path, snap.anchor.at.path) &&
            docSteps[0].offset === snap.anchor.at.offset &&
            typeof docSteps[0].insert === 'string' &&
            docSteps[0].insert.length > 0
          ) {
            const leafEntry = tx.nodes.get(docSteps[0].path);
            const leafMarks =
              leafEntry &&
              typeof leafEntry[0] === 'object' &&
              leafEntry[0] !== null &&
              'text' in leafEntry[0]
                ? normalizeTextMarks(leafEntry[0])
                : normalizeTextMarks(null);
            const matched = matchCopilotTypeAhead(
              current.nodes,
              docSteps[0].insert,
              leafMarks
            );
            if (matched) {
              pendingTA = {
                consumed: matched.consumed,
                prevAnchor: snap.anchor.at,
                remaining: matched.remaining,
              };
            }
          }
        }
        if (!pendingTA) return current;
        if (rt.activeStream) {
          rt.activeStream.consumedNodes = coalesceInlineNodes([
            ...rt.activeStream.consumedNodes,
            ...pendingTA.consumed,
          ]);
        }
        if (pendingTA.remaining.length === 0) {
          current.lane.abort({ tx });
          setDraftLaneEntry(tx, null);
          return null;
        }
        current.lane.revise({ hypothesisTail: pendingTA.remaining }, { tx });
        const revised = {
          blockKey: current.blockKey,
          lane: current.lane,
          nodes: pendingTA.remaining,
        };
        setDraftLaneEntry(tx, revised);
        return revised;
      };
      return {
        accept: () => {
          const rawCurrent = readDraftLane(tx);

          if (!rawCurrent) return false;

          const current = applyPendingTypeAheadInTx(rawCurrent);

          if (!current) {
            tx.tags.add(COPILOT_SKIP_ABORT_TAG);
            return undefined;
          }

          const selection = tx.selection();
          const block = selection
            ? tx.nodes.block({ at: selection })
            : undefined;
          const liveBlockKey = block ? tx.key(block[0]) : null;

          if (
            !selection ||
            String(liveBlockKey) !== String(current.blockKey) ||
            hasNonWritableAt(editor, selection)
          ) {
            current.lane.abort({ tx });
            setDraftLaneEntry(tx, null);

            return false;
          }

          const promoteResult = current.lane.promote({
            apply: (targetTx, ctx) => {
              insertCopilotInlineNodes(targetTx, ctx.payload);
            },
            history: 'new-batch',
            selection: 'unchanged',
            tx,
          });

          if (promoteResult.status !== 'staged') {
            return false;
          }

          scheduleCopilotAfterCommit(editor, tx, () => {
            stop();
          });
          tx.tags.add(COPILOT_SKIP_ABORT_TAG);
          setDraftLaneEntry(tx, null);

          return undefined;
        },
        acceptNextWord: () => {
          const rawCurrent = readDraftLane(tx);
          const { getNextWord, isLoading } = store.get();

          if (!getNextWord || !rawCurrent) return false;

          const current = applyPendingTypeAheadInTx(rawCurrent);

          if (!current) {
            tx.tags.add(COPILOT_SKIP_ABORT_TAG);
            return undefined;
          }

          const selection = tx.selection();
          const block = selection
            ? tx.nodes.block({ at: selection })
            : undefined;
          const liveBlockKey = block ? tx.key(block[0]) : null;

          if (
            !selection ||
            String(liveBlockKey) !== String(current.blockKey) ||
            hasNonWritableAt(editor, selection)
          ) {
            current.lane.abort({ tx });
            setDraftLaneEntry(tx, null);

            return false;
          }

          const { accepted, remaining } = splitNextSuggestionWord(
            editor,
            current.nodes,
            getNextWord,
            { holdTrailing: isLoading }
          );

          if (accepted.length === 0) return false;

          tx.tags.add('history-push');
          tx.tags.add('history-isolate');
          (
            tx as { readonly history?: { readonly isolate?: () => void } }
          ).history?.isolate?.();
          tx.tags.add(COPILOT_SKIP_ABORT_TAG);
          if (rt.activeStream) {
            rt.activeStream.consumedNodes = coalesceInlineNodes([
              ...rt.activeStream.consumedNodes,
              ...accepted,
            ]);
          }
          insertCopilotInlineNodes(tx, accepted);
          if (remaining.length > 0) {
            current.lane.revise({ hypothesisTail: remaining }, { tx });
            setDraftLaneEntry(tx, {
              blockKey: current.blockKey,
              lane: current.lane,
              nodes: remaining,
            });
          } else {
            current.lane.abort({ tx });
            setDraftLaneEntry(tx, null);
          }

          return undefined;
        },
        reject: () => {
          const draftEntry = getDraftLaneEntry(tx);
          const hasDraft = draftEntry.has;
          const draft = draftEntry.value;
          const live = hasDraft
            ? draft
              ? { lane: draft.lane, meta: { blockKey: draft.blockKey } }
              : null
            : (() => {
                const existing = readLiveLane();
                return existing
                  ? { lane: existing.lane, meta: existing.snap.meta }
                  : null;
              })();
          const { abortController } = store.get();

          if (!live && (hasDraft || !abortController)) return false;

          if (live) {
            live.lane.revise(
              { meta: { ...live.meta, clearStream: true } },
              { tx }
            );
            live.lane.abort({ tx });
          }
          scheduleCopilotAfterCommit(editor, tx, () => {
            stop();
            store.set({ completion: null });
          });
          setDraftLaneEntry(tx, null);

          return undefined;
        },
        setBlockSuggestion: ({
          key = readDraftLane(tx)?.blockKey ?? null,
          text,
        }: {
          text: string;
          key?: NodeKey | null;
        }) => {
          const block = tx.nodes.block();
          const blockKey = key ?? (block ? tx.key(block[0]) : null);

          if (!blockKey || hasNonWritableAt(editor, blockKey)) return;

          const nodes = parseInlineBlockText(editor, text);
          const liveSelection = tx.selection();
          const liveBlock = liveSelection
            ? tx.nodes.block({ at: liveSelection })
            : undefined;
          const liveBlockKey = liveBlock ? tx.key(liveBlock[0]) : null;
          const targetBlockPath =
            liveBlockKey === blockKey && liveBlock
              ? liveBlock[1]
              : (tx.nodes.get(blockKey)?.[1] ?? block?.[1]);
          const resolvedPoint =
            liveSelection &&
            RangeApi.isCollapsed(liveSelection) &&
            liveBlockKey === blockKey
              ? liveSelection.anchor
              : targetBlockPath
                ? (tx.points.end(targetBlockPath) ?? null)
                : null;

          tx.tags.add(COPILOT_SKIP_ABORT_TAG);
          const lane = openOrUpdateLane(
            editor,
            blockKey,
            resolvedPoint,
            nodes,
            {
              flush: true,
              tx,
            }
          );
          setDraftLaneEntry(
            tx,
            lane && nodes.length > 0 ? { blockKey, lane, nodes } : null
          );
        },
      };
    },
    api: ({ editor }) => ({
      isSuggested: (key: NodeKey) => {
        const state = context.store.get();
        return (
          state.suggestionNodeKey !== null &&
          String(state.suggestionNodeKey) === String(key) &&
          state.suggestionNodes.length > 0
        );
      },
      stop,
      triggerSuggestion: () => resolveTrigger()(editor),
    }),
    decorate: (() => {
      let cachedGhostValue: Readonly<{
        lane: SpeculativeLaneSnapshot<readonly Descendant[], CopilotLaneMeta>;
        render: () => React.ReactNode;
      }> | null = null;

      const source = createSpeculativeDecorationSource<
        React.ReactNode,
        readonly Descendant[],
        CopilotLaneMeta
      >({
        filter: isCopilotLaneSnapshot,
        id: 'copilot-ghost',
        render: () => {
          const GhostText = context.store.get().renderGhostText;

          return GhostText ? <GhostText /> : null;
        },
      });

      return {
        observe: ({ editor, refresh, store }) => {
          const unsubSource =
            source.observe?.({ editor, refresh }) ?? (() => {});
          let lastRenderer = store.get().renderGhostText;
          const unsubStore = store.subscribe(() => {
            const nextRenderer = store.get().renderGhostText;

            if (nextRenderer === lastRenderer) return;
            lastRenderer = nextRenderer;
            const laneSnap = getSpeculativeLane(editor, COPILOT_LANE_ID);
            const key =
              laneSnap?.anchor?.kind === 'point'
                ? laneSnap.anchor.nodeKey
                : null;

            if (key) {
              refresh({ nodeKeys: [key] });
            }
          });

          return () => {
            unsubSource();
            unsubStore();
          };
        },
        read: ({ editor, entry, store }) => {
          const GhostText = store.get().renderGhostText;

          if (!GhostText) return [];

          const decorations = source.read({ editor, entry });

          if (decorations.length === 0) return decorations;

          return decorations.map((dec) => {
            if (dec.kind !== 'widget' || dec.block) return dec;
            const lane = dec.value as SpeculativeLaneSnapshot<
              readonly Descendant[],
              CopilotLaneMeta
            >;

            if (
              !cachedGhostValue ||
              cachedGhostValue.lane !== lane ||
              cachedGhostValue.render !== GhostText
            ) {
              cachedGhostValue = Object.freeze({
                lane,
                render: GhostText,
              });
            }

            return {
              ...dec,
              value: cachedGhostValue,
            };
          });
        },
        static: false,
      };
    })(),
    selectors: {
      isSuggested: (state: CopilotPluginState, key: NodeKey) =>
        state.suggestionNodeKey !== null &&
        String(state.suggestionNodeKey) === String(key) &&
        state.suggestionNodes.length > 0,
    },
    on: {
      blur: () => {
        rejectOutsideTx();
        stop();
      },
      commit({ commit }) {
        txDraftLanes.clear();
        flushCopilotLaneTxOps(context.editor);
        const consumed = (
          commit as {
            readonly annotations?: Record<string, readonly Descendant[]>;
          }
        ).annotations?.[COPILOT_CONSUMED_KEY];

        if (consumed && rt.activeStream) {
          rt.activeStream.consumedNodes = coalesceInlineNodes([
            ...rt.activeStream.consumedNodes,
            ...consumed,
          ]);
        }

        const isHistoryRestore = commit.tags.includes('history-restore');
        const isHistoric = commit.tags.includes('historic');
        const live = readLiveLane();

        if (
          commit.tags.includes(PROMPT_EDITOR_RECEIVE_TAG) ||
          isPromptEditorSuppressed()
        ) {
          if (live !== null || context.store.get().abortController) {
            rejectOutsideTx();
          }
          stop();
          syncStoreFromSnapshot(readCurrentLane()?.snap ?? null);
          rt.previousSelection = context.editor.read.selection();

          return;
        }

        if (
          !isHistoryRestore &&
          (!commit.changes.empty || commit.selectionChanged) &&
          context.store.get().shouldAbort &&
          !commit.tags.includes(COPILOT_SKIP_ABORT_TAG)
        ) {
          const pendingTA = rt.pendingTypeAhead;
          rt.pendingTypeAhead = null;
          let appliedTypeAhead = false;
          if (pendingTA && live !== null) {
            const { steps } = commit as {
              readonly steps?: ReadonlyArray<{
                readonly insert?: unknown;
                readonly kind?: string;
                readonly offset?: number;
                readonly path?: readonly number[];
                readonly removed?: unknown;
              }>;
            };
            const docSteps = Array.isArray(steps)
              ? steps.filter((s) => s.kind !== 'setSelection')
              : [];
            const selNow = context.editor.read.selection();
            const parentPath = pendingTA.prevAnchor.path.slice(0, -1);
            const isDirectTextInsert =
              docSteps.length === 1 &&
              ((docSteps[0]?.kind === 'spliceText' &&
                docSteps[0].removed === '' &&
                Array.isArray(docSteps[0].path) &&
                PathApi.equals(docSteps[0].path, pendingTA.prevAnchor.path) &&
                docSteps[0].offset === pendingTA.prevAnchor.offset) ||
                (docSteps[0]?.kind === 'spliceChildren' &&
                  Array.isArray(docSteps[0].removed) &&
                  docSteps[0].removed.length === 0 &&
                  Array.isArray(docSteps[0].path) &&
                  PathApi.equals(docSteps[0].path, parentPath) &&
                  Array.isArray(docSteps[0].insert) &&
                  docSteps[0].insert.length > 0 &&
                  docSteps[0].insert.every(
                    (n: unknown) =>
                      typeof n === 'object' &&
                      n !== null &&
                      typeof (n as { text?: unknown }).text === 'string' &&
                      !('children' in n)
                  )));
            if (isDirectTextInsert && selNow && RangeApi.isCollapsed(selNow)) {
              appliedTypeAhead = true;
              if (rt.activeStream) {
                rt.activeStream.consumedNodes = coalesceInlineNodes([
                  ...rt.activeStream.consumedNodes,
                  ...pendingTA.consumed,
                ]);
              }
              if (pendingTA.remaining.length > 0) {
                live.lane.revise({
                  anchor: {
                    ...live.snap.anchor,
                    at: selNow.anchor,
                  },
                  hypothesisTail: pendingTA.remaining,
                });
              } else {
                live.lane.abort();
                detachLane();
              }
            }
          }
          if (!appliedTypeAhead) {
            if (live !== null || context.store.get().abortController) {
              rejectOutsideTx();
              stop();
            } else {
              rt.debouncedTrigger?.cancel();
            }
          }
        } else if (isHistoric && context.store.get().abortController) {
          rt.pendingTypeAhead = null;
          stop();
        }

        syncStoreFromSnapshot(readCurrentLane()?.snap ?? null);

        if (!commit.selectionChanged || isHistoryRestore || isHistoric) {
          return;
        }

        const selection = context.editor.read.selection();

        if (
          selection &&
          (!rt.previousSelection ||
            !RangeApi.equals(rt.previousSelection, selection)) &&
          !isEditorViewComposing(context.editor) &&
          context.store.get().autoTriggerQuery?.({ editor: context.editor }) &&
          (!rt.mounted || isMountedViewFocused())
        ) {
          void resolveTrigger()(context.editor);
        }

        rt.previousSelection = selection;
      },
      mouseDown: () => {
        rejectOutsideTx();
        stop();
      },
    },
    commands: ({ around }) => [
      around('insertText', ({ input, state, next }) => {
        const selection = state.selection();
        const at = (input as { readonly at?: unknown }).at ?? input.options?.at;

        if (
          !input.text ||
          !selection ||
          isEditorViewComposing(context.editor) ||
          !state.selection.isCollapsed() ||
          (at !== undefined &&
            !(
              (RangeApi.isRange(at) && RangeApi.equals(at, selection)) ||
              (PointApi.isPoint(at) && PointApi.equals(at, selection.anchor))
            ))
        ) {
          return next();
        }

        const current = readCurrentLane();

        if (!current) {
          return next();
        }

        const block = state.nodes.block({ at: selection });
        const liveBlockKey = block ? context.editor.key(block[0]) : null;

        if (String(liveBlockKey) !== String(current.snap.meta.blockKey)) {
          return next();
        }

        const rawMarks = input.options?.marks;
        const effectiveMarks = normalizeTextMarks(
          rawMarks === false
            ? null
            : rawMarks === true || rawMarks === undefined
              ? state.marks()
              : rawMarks
        );
        const matched = matchCopilotTypeAhead(
          current.snap.hypothesisTail,
          input.text,
          effectiveMarks
        );

        if (!matched) return next();

        rt.pendingTypeAhead = {
          consumed: matched.consumed,
          prevAnchor: selection.anchor,
          remaining: matched.remaining,
        };

        return next();
      }),
    ],
  };
});

type WithoutShortcuts<T> = {
  [K in keyof T as K extends 'shortcuts' ? never : K]: T[K];
};

type CopilotShortcutValue =
  | NonNullable<
      ReactPluginConfigOptions<CopilotPluginState>['shortcuts']
    >[string]
  | null;

type CopilotPluginConfigOptions = WithoutShortcuts<
  ReactPluginConfigOptions<CopilotPluginState>
> & {
  readonly shortcuts?: Readonly<Record<string, CopilotShortcutValue>>;
};

type CopilotPluginExtendOptions = WithoutShortcuts<
  ReactPluginConfigOptions<any>
> & {
  readonly shortcuts?: Readonly<
    Record<
      string,
      NonNullable<ReactPluginConfigOptions<any>['shortcuts']>[string] | null
    >
  >;
};

type BaseCopilotPluginHandle = typeof BaseCopilotPlugin;

type CopilotPluginHandle = Omit<
  BaseCopilotPluginHandle,
  'configure' | 'extend'
> & {
  configure(
    config:
      | CopilotPluginConfigOptions
      | ((ctx: any) => CopilotPluginConfigOptions)
  ): ReturnType<BaseCopilotPluginHandle['configure']>;
  extend<TExt extends CopilotPluginExtendOptions = CopilotPluginExtendOptions>(
    config:
      | TExt
      | ((ctx: {
          readonly api: any;
          readonly editor: Editor;
          readonly plugin: BaseCopilotPluginHandle['base'];
          readonly schema: any;
          readonly slots: any;
          readonly store: any;
          readonly update: any;
          readonly viewStore: any;
        }) => TExt)
  ): CopilotPluginHandle;
};

/**
 * React plugin for inline ghost-text completions backed by `SpeculativeLane`,
 * streaming inline Markdown parsing, parsed-node word acceptance, mark-aware
 * type-ahead, and visibility-filtered FIM prompts.
 */
export const CopilotPlugin: CopilotPluginHandle =
  BaseCopilotPlugin as unknown as CopilotPluginHandle;
