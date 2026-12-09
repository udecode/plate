import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import {
  getDiagnosticStoreExtras,
  type DiagnosticAnalyzer,
  type DiagnosticProducer,
  type DiagnosticStore,
} from '../diagnostics/internal-bridge';
import {
  captureSingleBlockQuote,
  computeBlockKind,
  crossesVoid,
  getDurableElementId,
  projectBlock,
  sameNode,
} from '../diagnostics/projection';
import {
  type Descendant,
  type Editor,
  type EditorCommit,
  type Element,
  ElementApi,
  type NodeKey,
  type Path,
} from '../index';
import { getWorkspaceDiagnosticsHost } from './diagnostics-host';
import type { DocId, DocUrl, Workspace } from './types';
import { parseDocId, parseDocUrl } from './url';

export {
  applyWorkspaceDiagnosticActions,
  type ApplyWorkspaceDiagnosticActionsOptions,
  type WorkspaceDiagnosticBatchOutcome,
} from './diagnostics-actions';
export {
  createMultiBufferDiagnosticDecorationSource,
  locateMultiBufferDiagnostic,
  type MultiBufferDiagnosticDecorationOptions,
  type MultiBufferDiagnosticLocation,
} from './diagnostics-multibuffer';

/** Configuration options for `connectWorkspaceDiagnostics`, including per-document analyzers, quote capture, and concurrency limits. */
export type ConnectWorkspaceDiagnosticsOptions<
  TEditor extends EditorRuntimeCarrier = Editor,
> = Readonly<{
  analyzers?:
    | readonly DiagnosticAnalyzer[]
    | ((
        context: Readonly<{ docId: DocId; editor: TEditor }>
      ) => readonly DiagnosticAnalyzer[]);
  captureQuotes?: boolean;
  maxConcurrent?: number;
}>;

/** Handle returned by `connectWorkspaceDiagnostics` to flush async checks, rerun documents, or dispose the workspace bridge. */
export type WorkspaceDiagnosticsConnection = Readonly<{
  dispose: () => void;
  flush: () => Promise<void>;
  rerunDoc: (doc: DocId | DocUrl) => void;
  runAll: () => void;
}>;

const normalizeDocId = (idOrUrl: string): DocId | null => {
  const parsed = parseDocUrl(idOrUrl);

  return parsed ? parsed.id : parseDocId(idOrUrl);
};

const isPromiseLike = <T>(value: unknown): value is PromiseLike<T> =>
  value !== null &&
  (typeof value === 'object' || typeof value === 'function') &&
  typeof (value as Partial<PromiseLike<unknown>>).then === 'function';

type DocRunnerHandle = Readonly<{
  dispose: () => void;
  flush: () => Promise<void>;
  rerun: () => void;
}>;

const attachWorkspaceDocAnalyzers = (
  docId: DocId,
  editor: Editor,
  store: DiagnosticStore,
  analyzers: readonly DiagnosticAnalyzer[],
  options: Readonly<{
    captureQuotes: boolean;
    getGrantGeneration: () => number;
    maxConcurrent: number;
  }>
): DocRunnerHandle => {
  const extras = getDiagnosticStoreExtras(store);
  const producers = new Map<string, DiagnosticProducer>();
  const providerUnsubs: Array<() => void> = [];
  const inflight = new Map<string, AbortController>();
  const blockCache = new WeakMap<Element, boolean>();
  const flushWaiters = new Set<() => void>();

  let disposed = false;
  let capturedGrantGen = options.getGrantGeneration();
  let pendingAsyncCount = 0;

  const isLeaseValid = (): boolean =>
    !disposed && options.getGrantGeneration() === capturedGrantGen;

  const notifyIfSettled = () => {
    if (pendingAsyncCount > 0) return;
    for (const resolve of [...flushWaiters]) {
      flushWaiters.delete(resolve);
      resolve();
    }
  };

  const openProducers = () => {
    for (const unsub of providerUnsubs) unsub();
    providerUnsubs.length = 0;
    for (const producer of producers.values()) {
      producer.clear();
      producer.close();
    }
    producers.clear();

    const owners = new Set(analyzers.map((a) => a.owner));

    for (const owner of owners) {
      producers.set(owner, store.openProducer(owner, docId));
    }
    for (const analyzer of analyzers) {
      if (analyzer.resolveActions) {
        providerUnsubs.push(
          store.registerActionProvider(analyzer.owner, analyzer.resolveActions)
        );
      }
    }
  };

  const abortAll = () => {
    for (const controller of inflight.values()) controller.abort();
    inflight.clear();
  };

  const runBlock = (block: Element, path: Path, blockKey: NodeKey) => {
    if (!isLeaseValid()) return;
    const projection = projectBlock(editor.read, block);
    const blockId = getDurableElementId(block);
    const blockAnalyzers = analyzers.filter(
      (a): a is Extract<DiagnosticAnalyzer, { scope: 'block' }> =>
        a.scope === 'block'
    );

    const syncByOwner = new Map<
      string,
      Array<{ input: any; block: Element }>
    >();

    for (const owner of producers.keys()) syncByOwner.set(owner, []);

    for (const analyzer of blockAnalyzers) {
      const aKey = `${analyzer.owner}\u0000${analyzer.id ?? analyzer.owner}\u0000${blockKey}`;
      const prev = inflight.get(aKey);

      if (prev) {
        prev.abort();
        inflight.delete(aKey);
      }

      const controller = new AbortController();
      const result = analyzer.check({
        block,
        ...(blockId !== undefined ? { blockId } : {}),
        blockKey,
        docId,
        editor,
        path,
        signal: controller.signal,
        text: projection.text,
      });

      const toInputs = (matches: Iterable<any>) => {
        const list: any[] = [];

        for (const match of matches) {
          if (
            !Number.isInteger(match.start) ||
            !Number.isInteger(match.end) ||
            match.start < 0 ||
            match.start >= match.end ||
            match.end > projection.text.length ||
            crossesVoid(projection.voidOffsets, match.start, match.end)
          ) {
            continue;
          }
          const quote = options.captureQuotes
            ? captureSingleBlockQuote(projection, block, match.start, match.end)
            : null;

          list.push({
            actions: match.actions ?? [],
            ...(match.code !== undefined ? { code: match.code } : {}),
            ...(match.data !== undefined ? { data: match.data } : {}),
            hasLazyActions: Boolean(
              match.hasLazyActions || analyzer.resolveActions
            ),
            matchedText: projection.text.slice(match.start, match.end),
            message: match.message,
            severity: match.severity,
            ...(match.source !== undefined ? { source: match.source } : {}),
            ...(match.tags !== undefined ? { tags: match.tags } : {}),
            target: Object.freeze({
              ...(blockId !== undefined ? { blockId } : {}),
              blockKey,
              end: match.end,
              kind: 'block-text' as const,
              ...(quote !== null ? { quote } : {}),
              start: match.start,
            }),
          });
        }

        return list;
      };

      if (isPromiseLike<Iterable<any>>(result)) {
        inflight.set(aKey, controller);
        pendingAsyncCount += 1;
        const checkedBlock = block;
        const checkedText = projection.text;
        const producer = producers.get(analyzer.owner);

        Promise.resolve(result).then(
          (matches) => {
            if (inflight.get(aKey) === controller) inflight.delete(aKey);
            if (
              isLeaseValid() &&
              !controller.signal.aborted &&
              producer?.isActive()
            ) {
              const live = editor.read.nodes.get(blockKey);

              if (live && ElementApi.isElement(live[0])) {
                const liveProj = projectBlock(editor.read, live[0]);

                if (
                  liveProj.text === checkedText &&
                  sameNode(live[0], checkedBlock)
                ) {
                  const created = producer.setBlock(
                    blockKey,
                    toInputs(matches)
                  );

                  for (const d of created) {
                    extras?.setCheckedBlock(d.id, live[0]);
                  }
                }
              }
            }
            pendingAsyncCount -= 1;
            notifyIfSettled();
          },
          () => {
            if (inflight.get(aKey) === controller) inflight.delete(aKey);
            pendingAsyncCount -= 1;
            notifyIfSettled();
          }
        );
      } else {
        const list = syncByOwner.get(analyzer.owner);

        if (list) {
          for (const input of toInputs(result)) {
            list.push({ block, input });
          }
        }
      }
    }

    store.batch(() => {
      for (const [owner, entries] of syncByOwner.entries()) {
        const producer = producers.get(owner);

        if (!producer?.isActive()) continue;
        if (entries.length === 0) {
          producer.deleteBlock(blockKey);
          continue;
        }
        const created = producer.setBlock(
          blockKey,
          entries.map((entry) => entry.input)
        );

        for (const d of created) extras?.setCheckedBlock(d.id, block);
      }
    });
  };

  const runDocAnalyzers = (
    dirtyBlockKeys: readonly NodeKey[],
    changed?: EditorCommit['changed']
  ) => {
    if (!isLeaseValid()) return;
    const docAnalyzers = analyzers.filter(
      (a): a is Extract<DiagnosticAnalyzer, { scope: 'document' }> =>
        a.scope === 'document'
    );

    for (const analyzer of docAnalyzers) {
      const aKey = `doc\u0000${analyzer.owner}\u0000${analyzer.id ?? analyzer.owner}`;
      const prev = inflight.get(aKey);

      if (prev) {
        prev.abort();
        inflight.delete(aKey);
      }

      const controller = new AbortController();
      const producer = producers.get(analyzer.owner);

      if (!producer?.isActive()) continue;

      const result = analyzer.check({
        ...(changed !== undefined ? { changed } : {}),
        dirtyBlockKeys,
        docId,
        editor,
        signal: controller.signal,
      });

      if (isPromiseLike<Iterable<any>>(result)) {
        inflight.set(aKey, controller);
        pendingAsyncCount += 1;
        Promise.resolve(result).then(
          (inputs) => {
            if (inflight.get(aKey) === controller) inflight.delete(aKey);
            if (
              isLeaseValid() &&
              !controller.signal.aborted &&
              producer.isActive()
            ) {
              producer.set([...inputs]);
            }
            pendingAsyncCount -= 1;
            notifyIfSettled();
          },
          () => {
            if (inflight.get(aKey) === controller) inflight.delete(aKey);
            pendingAsyncCount -= 1;
            notifyIfSettled();
          }
        );
      } else {
        producer.set([...result]);
      }
    }
  };

  const runAllBlocks = () => {
    if (!isLeaseValid()) return;
    const walk = (nodes: readonly Descendant[], parent: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];

        if (!ElementApi.isElement(node)) continue;
        const path = [...parent, i];
        const kind = computeBlockKind(editor.read, node);

        if (kind === 'container') {
          walk(node.children, path);
        } else if (kind === 'text-block') {
          blockCache.set(node, true);
          runBlock(node, path, editor.key(node));
        }
      }
    };

    store.batch(() => {
      walk(editor.read.children(), []);
      runDocAnalyzers([]);
    });
  };

  openProducers();
  runAllBlocks();

  const stopCommit = editor.subscribeCommit((commit) => {
    if (!isLeaseValid()) return;
    if (commit.changed.has('replace')) {
      abortAll();
      openProducers();
      runAllBlocks();

      return;
    }

    const hasDocChange = commit.changed.hasAny('document');
    const hasRecordChange = commit.changed.hasAny('records');

    if (!hasDocChange && !hasRecordChange) return;

    const dirtyKeys: NodeKey[] = [];
    const topRanges = hasDocChange ? commit.changed.topLevelRanges() : [];
    const children = hasDocChange ? editor.read.children() : [];

    const visit = (node: Descendant, path: Path) => {
      if (!ElementApi.isElement(node)) return;
      const kind = computeBlockKind(editor.read, node);

      if (kind === 'container') {
        for (let i = 0; i < node.children.length; i += 1) {
          visit(node.children[i], [...path, i]);
        }

        return;
      }
      if (kind !== 'text-block') return;
      if (blockCache.has(node)) return;
      blockCache.set(node, true);
      const key = editor.key(node);

      dirtyKeys.push(key);
      runBlock(node, path, key);
    };

    store.batch(() => {
      for (const [rangeStart, rangeEnd] of topRanges) {
        for (
          let i = Math.max(0, rangeStart);
          i <= Math.min(children.length - 1, rangeEnd);
          i += 1
        ) {
          visit(children[i], [i]);
        }
      }
      runDocAnalyzers(dirtyKeys, commit.changed);
    });
  });

  return Object.freeze({
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopCommit();
      // Invalidate producer leases before aborting in-flight async checks.
      for (const producer of producers.values()) {
        producer.clear();
        producer.close();
      }
      producers.clear();
      for (const unsub of providerUnsubs) unsub();
      providerUnsubs.length = 0;
      abortAll();
      notifyIfSettled();
    },
    flush: () => {
      if (pendingAsyncCount === 0) return Promise.resolve();

      return new Promise<void>((resolve) => {
        flushWaiters.add(resolve);
      });
    },
    rerun: () => {
      if (disposed) return;
      capturedGrantGen = options.getGrantGeneration();
      abortAll();
      openProducers();
      runAllBlocks();
    },
  });
};

/** Connect incremental diagnostic analyzers and workspace lifecycle/ACL invalidation events to a shared `DiagnosticStore`. */
export const connectWorkspaceDiagnostics = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  store: DiagnosticStore,
  options: ConnectWorkspaceDiagnosticsOptions<TEditor> = {}
): WorkspaceDiagnosticsConnection => {
  const host = getWorkspaceDiagnosticsHost(workspace);
  const runners = new Map<DocId, DocRunnerHandle>();
  const captureQuotes = options.captureQuotes === true;
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? 4);
  let disposed = false;
  let lastGrantGeneration = host?.grantGeneration() ?? 0;

  const resolveAnalyzers = (
    docId: DocId,
    editor: TEditor
  ): readonly DiagnosticAnalyzer[] => {
    if (!options.analyzers) return [];

    return typeof options.analyzers === 'function'
      ? options.analyzers({ docId, editor })
      : options.analyzers;
  };

  const detachDoc = (docId: DocId) => {
    const runner = runners.get(docId);

    if (runner) {
      runners.delete(docId);
      runner.dispose();
    }
  };

  const attachDoc = (docId: DocId, editor: Editor) => {
    if (disposed) return;
    detachDoc(docId);
    const analyzers = resolveAnalyzers(docId, editor as unknown as TEditor);

    if (analyzers.length === 0) return;

    runners.set(
      docId,
      attachWorkspaceDocAnalyzers(docId, editor, store, analyzers, {
        captureQuotes,
        getGrantGeneration: () =>
          host?.grantGeneration() ?? lastGrantGeneration,
        maxConcurrent,
      })
    );
  };

  if (host) {
    for (const { docId, editor } of host.listHydrated()) {
      attachDoc(docId, editor);
    }
  }

  const stopLifecycle = host
    ? host.subscribeHandleLifecycle((event) => {
        if (disposed) return;
        if (event.kind === 'hydrated') {
          attachDoc(event.docId, event.editor);
        } else if (event.kind === 'beforeEvict') {
          // Clear runner-owned diagnostics cleanly before editor.destroy() so no dead NodeKeys linger.
          detachDoc(event.docId);
        }
      })
    : () => {};

  const stopDeltas = workspace.subscribeDeltas((delta) => {
    if (disposed) return;
    const grantBumped = delta.grantGeneration !== lastGrantGeneration;

    lastGrantGeneration = delta.grantGeneration;

    store.batch(() => {
      for (const entry of delta.entries) {
        if (entry.kind === 'clear') {
          for (const docId of [...runners.keys()]) detachDoc(docId);
          store.clear();
          continue;
        }
        if (entry.kind === 'remove' || entry.kind === 'invalidate-content') {
          // Purge ALL owners (runner + external push) so redacted/revoked body text never leaks.
          detachDoc(entry.docId);
          store.clear({ docId: entry.docId });
        }
      }
    });

    if (grantBumped) {
      for (const runner of runners.values()) runner.rerun();
    }
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopLifecycle();
    stopDeltas();
    stopDestroy();
    for (const docId of [...runners.keys()]) detachDoc(docId);
  };

  const stopDestroy = host ? host.subscribeDestroy(dispose) : () => {};

  return Object.freeze({
    dispose,
    flush: async () => {
      await Promise.all([...runners.values()].map((runner) => runner.flush()));
    },
    rerunDoc: (doc) => {
      if (disposed) return;
      const docId = normalizeDocId(doc);

      if (!docId) return;
      const runner = runners.get(docId);

      if (runner) {
        runner.rerun();
        return;
      }

      const liveEditor = workspace.doc(docId).editor();

      if (liveEditor) attachDoc(docId, liveEditor as unknown as Editor);
    },
    runAll: () => {
      if (disposed) return;
      for (const runner of runners.values()) runner.rerun();
    },
  });
};
