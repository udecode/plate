import { isDocumentView } from '../core/document-view-read';
import {
  type Anchor,
  type Decoration,
  type DecorationRefresh,
  type DecorationSource,
  type Descendant,
  type Editor,
  type EditorCommit,
  type Element,
  ElementApi,
  type Node,
  type NodeEntry,
  type NodeKey,
  type NodeTextRangeView,
  type Path,
  PathApi,
  type Range,
  RangeApi,
  type RootKey,
} from '../index';
import { defaultDiagnosticAttributes } from './decorations';
import {
  type BlockProjection,
  captureSingleBlockQuote,
  computeBlockKind,
  crossesVoid,
  diffSpan,
  getDurableElementId,
  locatePointInBlock,
  sameNode,
  shiftBlockTextTarget,
} from './projection';
import { createDiagnosticStore, getDiagnosticStoreExtras } from './store';
import type {
  BlockDiagnosticInput,
  Diagnostic,
  DiagnosticAction,
  DiagnosticActionOutcome,
  DiagnosticAnalyzer,
  DiagnosticInput,
  DiagnosticProducer,
  DiagnosticStore,
  DiagnosticsPluginOptions,
  DiagnosticsPluginState,
} from './types';

export type BlockHit = Readonly<{
  actions: readonly DiagnosticAction[];
  analyzerKey: string;
  code?: string;
  data?: Diagnostic['data'];
  end: number;
  hasLazyActions: boolean;
  message: string;
  owner: string;
  severity: Diagnostic['severity'];
  source?: string;
  start: number;
  tags?: Diagnostic['tags'];
}>;

export type BlockItem = Readonly<{
  diagnostic: Diagnostic;
  end: number;
  start: number;
}>;

export type BlockEntry = Readonly<{
  block: Element;
  group: number;
  items: readonly BlockItem[];
  local: readonly BlockHit[];
  projection: BlockProjection;
  text: string;
}>;

export type DismissedRecord = Readonly<{
  anchor: Anchor<Range>;
  code?: string;
  message: string;
  owner: string;
  text: string;
}>;

export type InflightBlockRequest = Readonly<{
  block: Element;
  controller: AbortController;
  key: NodeKey;
  resend: boolean;
  text: string;
}>;

type PlacedAction = Readonly<{
  framed: boolean;
  id: string;
  key: NodeKey;
  range: Range;
}>;

/** Runtime controller managing incremental diagnostic analysis, dismissals, navigation, decorations, and actions for one editor. */
export type DiagnosticsController = Readonly<{
  acquire: () => () => void;
  applyActionInTx: (
    view: Editor,
    tx: any,
    diagnosticId: string,
    actionOrIndex?: DiagnosticAction | number | string
  ) => DiagnosticActionOutcome;
  at: () => readonly Diagnostic[];
  beforePublish: () => void;
  clear: () => void;
  clearDismissals: () => boolean;
  decorationSource: () => DecorationSource;
  diagnostics: () => readonly Diagnostic[];
  dismiss: (id: string) => boolean;
  dispose: () => void;
  docId: () => string;
  flush: () => Promise<void>;
  handleCommit: (commit: EditorCommit) => void;
  locateForTx: (
    view: NodeTextRangeView,
    id: string,
    exactBlock: boolean
  ) => Readonly<{
    diagnostic: Diagnostic;
    key: NodeKey;
    path: Path;
    range: Range;
  }> | null;
  moveInTx: (view: Editor, tx: any, delta: -1 | 1) => boolean;
  observeDecorations: (
    refresh: (input: DecorationRefresh) => void
  ) => () => void;
  placedAction: { current: PlacedAction | null };
  range: (id: string) => Range | null;
  readDecorations: (view: Editor, entry: NodeEntry) => Decoration[];
  rootMatches: (view: Editor) => boolean;
  run: (analyzers?: readonly DiagnosticAnalyzer[]) => void;
  selectInTx: (view: Editor, tx: any, id: string) => boolean;
  state: () => DiagnosticsPluginState;
  store: () => DiagnosticStore;
  subscribeState: (listener: () => void) => () => void;
}>;

export const NO_DIAGNOSTICS: readonly Diagnostic[] = Object.freeze([]);
const DEFAULT_SLOTS = 4;
const DEFAULT_RESEND_SLOTS = 3;

export const analyzerKeyOf = (analyzer: DiagnosticAnalyzer): string =>
  `${analyzer.owner}\u0000${analyzer.id ?? analyzer.owner}`;

export const isPromiseLike = <T>(value: unknown): value is PromiseLike<T> =>
  value !== null &&
  (typeof value === 'object' || typeof value === 'function') &&
  typeof (value as Partial<PromiseLike<unknown>>).then === 'function';

const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

export const sameInput = (
  seen: Readonly<{ block: Element; text: string }>,
  block: Element,
  text: string
): boolean => seen.text === text && sameNode(seen.block, block);

const sameHitPayload = (a: BlockHit, b: Diagnostic): boolean =>
  a.owner === b.owner &&
  a.severity === b.severity &&
  a.message === b.message &&
  a.code === b.code &&
  a.source === b.source &&
  a.hasLazyActions === b.hasLazyActions &&
  a.actions.length === b.actions.length &&
  a.actions.every((left, index) => {
    const right = b.actions[index];

    if (
      left.id !== right.id ||
      left.title !== right.title ||
      left.edit.kind !== right.edit.kind
    ) {
      return false;
    }

    if (
      left.edit.kind === 'replace-text' &&
      right.edit.kind === 'replace-text'
    ) {
      return left.edit.text === right.edit.text;
    }

    return true;
  });

export const readBlockHits = (
  analyzer: Extract<DiagnosticAnalyzer, { scope: 'block' }>,
  analyzerKey: string,
  text: string,
  voidOffsets: readonly number[],
  matches: Iterable<BlockDiagnosticInput>
): BlockHit[] => {
  const out: BlockHit[] = [];

  for (const match of matches) {
    if (
      !Number.isInteger(match.start) ||
      !Number.isInteger(match.end) ||
      match.start < 0 ||
      match.start >= match.end ||
      match.end > text.length ||
      crossesVoid(voidOffsets, match.start, match.end)
    ) {
      continue;
    }
    out.push({
      actions: Object.freeze([...(match.actions ?? [])]),
      analyzerKey,
      ...(match.code !== undefined ? { code: match.code } : {}),
      ...(match.data !== undefined ? { data: match.data } : {}),
      end: match.end,
      hasLazyActions: Boolean(match.hasLazyActions || analyzer.resolveActions),
      message: match.message,
      owner: analyzer.owner,
      severity: match.severity,
      ...(match.source !== undefined ? { source: match.source } : {}),
      start: match.start,
      ...(match.tags !== undefined
        ? { tags: Object.freeze([...match.tags]) }
        : {}),
    });
  }

  return out;
};

const keepsGroup = (
  previous: BlockEntry,
  text: string,
  hits: readonly BlockHit[]
): boolean => {
  if (previous.items.length !== hits.length) return false;
  if (hits.length === 0) return true;

  const before = previous.text;
  const { prefix, shift, suffix } = diffSpan(before, text);

  return hits.every((hit, index) => {
    const { diagnostic, end, start } = previous.items[index];
    const offset =
      end <= prefix ? 0 : start >= before.length - suffix ? shift : null;

    return (
      offset !== null &&
      hit.start === start + offset &&
      hit.end === end + offset &&
      sameHitPayload(hit, diagnostic)
    );
  });
};

export const createControllerContext = (
  editor: Editor,
  options: DiagnosticsPluginOptions = {}
) => {
  const diagnosticStore: DiagnosticStore =
    options.store ?? createDiagnosticStore();
  const extras = getDiagnosticStoreExtras(diagnosticStore);
  const docId = options.docId ?? editor.id;
  const targetRoot: RootKey | undefined = options.root;
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_SLOTS);
  const resendSlots = Math.min(maxConcurrent, DEFAULT_RESEND_SLOTS);
  const captureQuotes = options.captureQuotes === true;
  const getAttributes = options.attributes ?? defaultDiagnosticAttributes;

  const state = {
    acquired: false,
    active: true,
    analyzers: Object.freeze([...(options.analyzers ?? [])]),
    byBlock: new WeakMap<Node, BlockEntry>(),
    cachedList: {
      diagnostics: NO_DIAGNOSTICS,
      version: -1,
    } as Readonly<{
      diagnostics: readonly Diagnostic[];
      version: number;
    }>,
    containerDiagnostics: new WeakMap<Node, readonly Diagnostic[]>(),
    destroyed: false,
    documentChildren: null as readonly Descendant[] | null,
    groups: 0,
    lastAt: NO_DIAGNOSTICS,
    lastError: null as Error | null,
    pendingFailure: null as Error | null,
    resolvingCommit: false,
    stateSnapshot: null as unknown as DiagnosticsPluginState,
    stateVersion: 0,
  };

  state.stateSnapshot = Object.freeze({
    active: state.active,
    analyzers: state.analyzers,
    error: state.lastError,
    version: state.stateVersion,
  });

  const stateListeners = new Set<() => void>();
  const entries = new Map<NodeKey, BlockEntry>();
  const kinds = new WeakMap<Node, 'container' | 'other' | 'text-block'>();
  const groupKeys = new Map<number, NodeKey>();
  const idToBlockKey = new Map<string, NodeKey>();
  const docDiagnosticsByAnalyzer = new Map<string, readonly Diagnostic[]>();
  const dismissals = new Set<DismissedRecord>();
  const accepted = new Map<
    NodeKey,
    Map<
      string,
      Readonly<{ block: Element; hits: readonly BlockHit[]; text: string }>
    >
  >();
  const asyncBlockAnalyzers = new Set<string>();
  const inflightBlocks = new Map<string, Map<NodeKey, InflightBlockRequest>>();
  const waitingBlocks = new Map<
    string,
    Readonly<{ queue: Set<NodeKey>; resend: Set<NodeKey> }>
  >();
  const inflightDocs = new Map<string, AbortController>();
  const pendingDocs = new Set<string>();
  const producers = new Map<string, DiagnosticProducer>();
  const providerUnsubs: Array<() => void> = [];
  const painters = new Set<(input: DecorationRefresh) => void>();
  const unacquiredKeys = new Set<NodeKey>();
  const flushWaiters = new Set<() => void>();
  const placedAction: { current: PlacedAction | null } = { current: null };

  const emitState = () => {
    state.stateSnapshot = Object.freeze({
      active: state.active,
      analyzers: state.analyzers,
      error: state.lastError,
      version: state.stateVersion,
    });
    for (const listener of [...stateListeners]) listener();
  };

  const getBlockAnalyzers = () =>
    state.analyzers.filter(
      (analyzer): analyzer is Extract<DiagnosticAnalyzer, { scope: 'block' }> =>
        analyzer.scope === 'block'
    );

  const getDocAnalyzers = () =>
    state.analyzers.filter(
      (
        analyzer
      ): analyzer is Extract<DiagnosticAnalyzer, { scope: 'document' }> =>
        analyzer.scope === 'document'
    );

  const rootMatches = (view: Editor): boolean =>
    targetRoot === undefined
      ? view.read.view.root() === undefined
      : view.read.view.root() === targetRoot;

  const readRootChildren = (view: NodeTextRangeView): readonly Descendant[] => {
    if (targetRoot === undefined || targetRoot === 'main') {
      return (
        view as unknown as { children: () => readonly Descendant[] }
      ).children();
    }

    return (
      (
        view as unknown as {
          roots?: { get: (key: RootKey) => readonly Descendant[] | undefined };
        }
      ).roots?.get(targetRoot) ?? []
    );
  };

  const getNodeEntry = (
    view: NodeTextRangeView,
    key: NodeKey
  ): NodeEntry | null => {
    const nodesApi = view.nodes as unknown as {
      get: (
        nodeKey: NodeKey,
        opts?: Readonly<{ root?: RootKey }>
      ) => NodeEntry | null;
    };

    return targetRoot !== undefined
      ? nodesApi.get(key, { root: targetRoot })
      : nodesApi.get(key);
  };

  const kindOf = (view: NodeTextRangeView, node: Node) => {
    let kind = kinds.get(node);

    if (!kind) {
      kind = computeBlockKind(view, node);
      kinds.set(node, kind);
    }

    return kind;
  };

  const isTextBlock = (view: NodeTextRangeView, node: Node): node is Element =>
    kindOf(view, node) === 'text-block';

  const blockAbove = (
    view: NodeTextRangeView,
    path: Path
  ): readonly [Element, Path] | null => {
    const children = readRootChildren(view);
    let currentList: readonly Descendant[] = children;
    let lastTextBlock: readonly [Element, Path] | null = null;

    for (let depth = 0; depth < path.length; depth += 1) {
      const node = currentList[path[depth]];

      if (!node || !ElementApi.isElement(node)) break;
      const nodePath = path.slice(0, depth + 1);

      if (kindOf(view, node) === 'text-block') {
        lastTextBlock = [node, nodePath];
      }
      currentList = node.children;
    }

    return lastTextBlock;
  };

  const paint = (nodeKeys: 'all' | readonly NodeKey[]) => {
    for (const refresh of painters) refresh({ nodeKeys });
  };

  const bump = () => {
    state.stateVersion += 1;
    emitState();
  };

  const publishFailure = () => {
    if (state.destroyed || !state.pendingFailure) return;
    state.lastError = state.pendingFailure;
    state.pendingFailure = null;
    emitState();
  };

  const fail = (error: unknown) => {
    if (state.destroyed) return;
    state.pendingFailure = toError(error);
    queueMicrotask(publishFailure);
  };

  const hasPendingAsync = (): boolean => {
    for (const flying of inflightBlocks.values()) {
      if (flying.size > 0) return true;
    }
    for (const queued of waitingBlocks.values()) {
      if (queued.queue.size > 0 || queued.resend.size > 0) return true;
    }

    return inflightDocs.size > 0 || pendingDocs.size > 0;
  };

  const notifyFlushIfSettled = () => {
    if (hasPendingAsync()) return;
    for (const resolveWaiter of [...flushWaiters]) {
      flushWaiters.delete(resolveWaiter);
      resolveWaiter();
    }
  };

  const syncProducersAndProviders = (list: readonly DiagnosticAnalyzer[]) => {
    for (const unsub of providerUnsubs) unsub();
    providerUnsubs.length = 0;

    const neededOwners = new Set(list.map((a) => a.owner));

    for (const [owner, producer] of [...producers.entries()]) {
      if (!neededOwners.has(owner)) {
        producer.clear();
        producer.close();
        producers.delete(owner);
      }
    }

    for (const owner of neededOwners) {
      if (!producers.has(owner) || !producers.get(owner)?.isActive()) {
        producers.set(owner, diagnosticStore.openProducer(owner, docId));
      }
    }

    for (const analyzer of list) {
      if (analyzer.resolveActions) {
        providerUnsubs.push(
          diagnosticStore.registerActionProvider(
            analyzer.owner,
            analyzer.resolveActions
          )
        );
      }
    }
  };

  const ensureProducer = (owner: string): DiagnosticProducer => {
    let producer = producers.get(owner);

    if (!producer || !producer.isActive()) {
      producer = diagnosticStore.openProducer(owner, docId);
      producers.set(owner, producer);
    }

    return producer;
  };

  const releaseDismissals = () => {
    for (const record of dismissals) {
      try {
        record.anchor.release();
      } catch {
        // Ignore teardown errors on already-released anchors.
      }
    }
    dismissals.clear();
  };

  const pruneDismissals = () => {
    if (dismissals.size === 0 || isDocumentView(editor)) return;

    for (const record of [...dismissals]) {
      const range = record.anchor.resolve();

      if (!range) {
        record.anchor.release();
        dismissals.delete(record);
        continue;
      }

      const anchorBlock = blockAbove(editor.read, range.anchor.path);
      const focusBlock = blockAbove(editor.read, range.focus.path);

      if (
        !anchorBlock ||
        !focusBlock ||
        !PathApi.equals(anchorBlock[1], focusBlock[1])
      ) {
        record.anchor.release();
        dismissals.delete(record);
      }
    }
  };

  const dismissedSpansFor = (
    view: NodeTextRangeView,
    block: Element,
    blockPath: Path | null,
    text: string,
    prune: boolean
  ) => {
    if (dismissals.size === 0 || !blockPath) return null;

    const spans: Array<
      Readonly<{
        code?: string;
        end: number;
        message: string;
        owner: string;
        start: number;
      }>
    > = [];

    for (const record of [...dismissals]) {
      const range = record.anchor.resolve();

      if (!range) {
        if (prune) {
          record.anchor.release();
          dismissals.delete(record);
        }
        continue;
      }

      const anchorInBlock = PathApi.isCommon(blockPath, range.anchor.path);
      const focusInBlock = PathApi.isCommon(blockPath, range.focus.path);

      if (!anchorInBlock || !focusInBlock) {
        if (prune && anchorInBlock !== focusInBlock) {
          record.anchor.release();
          dismissals.delete(record);
        }
        continue;
      }

      const [startEdge, endEdge] = RangeApi.edges(range);
      const startLoc = locatePointInBlock(view, block, blockPath, startEdge);
      const endLoc = locatePointInBlock(view, block, blockPath, endEdge);

      if (
        startLoc?.kind === 'text' &&
        endLoc?.kind === 'text' &&
        text.slice(startLoc.offset, endLoc.offset) === record.text
      ) {
        spans.push({
          ...(record.code !== undefined ? { code: record.code } : {}),
          end: endLoc.offset,
          message: record.message,
          owner: record.owner,
          start: startLoc.offset,
        });
      } else if (prune) {
        record.anchor.release();
        dismissals.delete(record);
      }
    }

    return spans.length > 0 ? spans : null;
  };

  const validAccepted = (
    key: NodeKey,
    block: Element,
    text: string
  ): BlockHit[] => {
    const results = accepted.get(key);

    if (!results) return [];

    const out: BlockHit[] = [];

    for (const result of results.values()) {
      if (sameInput(result, block, text)) {
        out.push(...result.hits);
      }
    }

    return out;
  };

  const hitsOf = (
    view: NodeTextRangeView,
    key: NodeKey,
    block: Element,
    blockPath: Path | null,
    text: string,
    local: readonly BlockHit[],
    prune: boolean
  ): BlockHit[] => {
    const blockAnalyzers = getBlockAnalyzers();
    const orderByKey = new Map<string, number>();

    blockAnalyzers.forEach((analyzer, index) => {
      orderByKey.set(analyzerKeyOf(analyzer), index);
    });

    const hidden = dismissedSpansFor(view, block, blockPath, text, prune);

    return [...local, ...validAccepted(key, block, text)]
      .filter(
        (hit) =>
          !hidden?.some(
            (span) =>
              span.owner === hit.owner &&
              span.code === hit.code &&
              span.message === hit.message &&
              span.start === hit.start &&
              span.end === hit.end
          )
      )
      .sort(
        (a, b) =>
          a.start - b.start ||
          a.end - b.end ||
          (orderByKey.get(a.analyzerKey) ?? 0) -
            (orderByKey.get(b.analyzerKey) ?? 0)
      );
  };

  const publishBlockToStore = (
    key: NodeKey,
    block: Element,
    projection: BlockProjection,
    hits: readonly BlockHit[]
  ): readonly BlockItem[] => {
    const blockId = getDurableElementId(block);
    const byOwner = new Map<
      string,
      Array<{ hit: BlockHit; input: DiagnosticInput; order: number }>
    >();

    for (const owner of producers.keys()) {
      byOwner.set(owner, []);
    }

    hits.forEach((hit, order) => {
      const quote = captureQuotes
        ? captureSingleBlockQuote(
            projection,
            block,
            hit.start,
            hit.end,
            targetRoot
          )
        : null;
      const input: DiagnosticInput = {
        actions: hit.actions,
        ...(hit.code !== undefined ? { code: hit.code } : {}),
        ...(hit.data !== undefined ? { data: hit.data } : {}),
        hasLazyActions: hit.hasLazyActions,
        matchedText: projection.text.slice(hit.start, hit.end),
        message: hit.message,
        severity: hit.severity,
        ...(hit.source !== undefined ? { source: hit.source } : {}),
        ...(hit.tags !== undefined ? { tags: hit.tags } : {}),
        target: Object.freeze({
          ...(blockId !== undefined ? { blockId } : {}),
          blockKey: key,
          end: hit.end,
          kind: 'block-text' as const,
          ...(quote !== null ? { quote } : {}),
          ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          start: hit.start,
        }),
      };

      let list = byOwner.get(hit.owner);

      if (!list) {
        list = [];
        byOwner.set(hit.owner, list);
      }
      list.push({ hit, input, order });
    });

    const itemsWithOrder: Array<{ item: BlockItem; order: number }> = [];

    diagnosticStore.batch(() => {
      for (const [owner, ownerEntries] of byOwner.entries()) {
        const producer = ensureProducer(owner);

        if (ownerEntries.length === 0) {
          producer.deleteBlock(key);
          continue;
        }

        const created = producer.setBlock(
          key,
          ownerEntries.map((entry) => entry.input)
        );

        created.forEach((diagnostic, idx) => {
          const { hit, order } = ownerEntries[idx];

          idToBlockKey.set(diagnostic.id, key);
          extras?.setCheckedBlock(diagnostic.id, block);
          itemsWithOrder.push({
            item: { diagnostic, end: hit.end, start: hit.start },
            order,
          });
        });
      }
    });

    itemsWithOrder.sort((a, b) => a.order - b.order);

    return Object.freeze(itemsWithOrder.map((entry) => entry.item));
  };

  const compose = (
    view: NodeTextRangeView,
    key: NodeKey,
    block: Element,
    blockPath: Path | null,
    projection: BlockProjection,
    local: readonly BlockHit[],
    previous: BlockEntry | undefined
  ): BlockEntry => {
    const { text } = projection;
    const hits = hitsOf(view, key, block, blockPath, text, local, true);

    if (previous && keepsGroup(previous, text, hits)) {
      const items = diagnosticStore.batch(() =>
        previous.items.map((item, index) => {
          const hit = hits[index];
          let { diagnostic } = item;

          if (
            extras &&
            diagnostic.target.kind === 'block-text' &&
            (diagnostic.target.start !== hit.start ||
              diagnostic.target.end !== hit.end)
          ) {
            const nextTarget = shiftBlockTextTarget(
              diagnostic.target,
              projection,
              block,
              hit.start,
              hit.end,
              captureQuotes,
              targetRoot
            );

            diagnostic =
              extras.updateBlockTarget(diagnostic.id, block, nextTarget) ??
              diagnostic;
          } else {
            extras?.setCheckedBlock(diagnostic.id, block);
          }

          return { diagnostic, end: hit.end, start: hit.start };
        })
      );

      return { block, group: previous.group, items, local, projection, text };
    }

    if (previous) {
      groupKeys.delete(previous.group);
      for (const old of previous.items) idToBlockKey.delete(old.diagnostic.id);
    }

    state.groups += 1;
    const group = state.groups;

    groupKeys.set(group, key);

    const items = publishBlockToStore(key, block, projection, hits);

    return {
      block,
      group,
      items,
      local,
      projection,
      text,
    };
  };

  const setEntry = (key: NodeKey, entry: BlockEntry) => {
    const previous = entries.get(key);

    if (previous?.block === entry.block) {
      if (previous.group !== entry.group) {
        state.containerDiagnostics = new WeakMap();
      }
    } else if (previous) {
      state.byBlock.delete(previous.block);
    }
    entries.set(key, entry);
    state.byBlock.set(entry.block, entry);
  };

  const runBlockAnalyzers = (
    projection: BlockProjection,
    block: Element,
    blockKey: NodeKey,
    path: Path,
    abortBeforeCheck = false
  ) => {
    const discovered: Array<
      Readonly<{
        analyzer: Extract<DiagnosticAnalyzer, { scope: 'block' }>;
        analyzerKey: string;
        controller: AbortController;
        result: PromiseLike<Iterable<BlockDiagnosticInput>>;
      }>
    > = [];
    const errors: unknown[] = [];
    const local: BlockHit[] = [];
    const pending: Array<
      Readonly<{
        analyzer: Extract<DiagnosticAnalyzer, { scope: 'block' }>;
        analyzerKey: string;
      }>
    > = [];
    const { text, voidOffsets } = projection;
    const blockId = getDurableElementId(block);

    for (const analyzer of getBlockAnalyzers()) {
      const analyzerKey = analyzerKeyOf(analyzer);

      if (asyncBlockAnalyzers.has(analyzerKey)) {
        pending.push({ analyzer, analyzerKey });
        continue;
      }

      const controller = new AbortController();

      if (abortBeforeCheck) controller.abort();

      try {
        const result = analyzer.check({
          block,
          ...(blockId !== undefined ? { blockId } : {}),
          blockKey,
          docId,
          editor,
          path,
          ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          signal: controller.signal,
          text,
        });

        if (isPromiseLike<Iterable<BlockDiagnosticInput>>(result)) {
          discovered.push({ analyzer, analyzerKey, controller, result });
        } else {
          local.push(
            ...readBlockHits(analyzer, analyzerKey, text, voidOffsets, result)
          );
        }
      } catch (error) {
        if (
          !(
            abortBeforeCheck &&
            (error === controller.signal.reason ||
              (error instanceof Error && error.name === 'AbortError'))
          )
        ) {
          errors.push(error);
        }
      }
    }

    return { discovered, errors, local, pending };
  };

  return {
    accepted,
    asyncBlockAnalyzers,
    blockAbove,
    bump,
    compose,
    diagnosticStore,
    dismissals,
    docDiagnosticsByAnalyzer,
    docId,
    editor,
    emitState,
    ensureProducer,
    entries,
    fail,
    flushWaiters,
    getAttributes,
    getBlockAnalyzers,
    getDocAnalyzers,
    getNodeEntry,
    groupKeys,
    hasPendingAsync,
    hitsOf,
    idToBlockKey,
    inflightBlocks,
    inflightDocs,
    isTextBlock,
    kindOf,
    maxConcurrent,
    notifyFlushIfSettled,
    options,
    paint,
    painters,
    pendingDocs,
    placedAction,
    producers,
    providerUnsubs,
    pruneDismissals,
    publishFailure,
    readRootChildren,
    releaseDismissals,
    resendSlots,
    rootMatches,
    runBlockAnalyzers,
    setEntry,
    state,
    stateListeners,
    syncProducersAndProviders,
    targetRoot,
    unacquiredKeys,
    waitingBlocks,
  };
};

export type DiagnosticsControllerContext = ReturnType<
  typeof createControllerContext
>;
