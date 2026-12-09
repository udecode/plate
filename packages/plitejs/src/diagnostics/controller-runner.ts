import {
  type Descendant,
  type EditorCommit,
  type Element,
  ElementApi,
  type NodeKey,
  type NodeTextRangeView,
  type Path,
} from '../index';
import {
  type BlockEntry,
  type DiagnosticsControllerContext,
  type InflightBlockRequest,
  NO_DIAGNOSTICS,
  analyzerKeyOf,
  isPromiseLike,
  readBlockHits,
  sameInput,
} from './controller-context';
import { getDurableElementId, projectBlock } from './projection';
import type {
  BlockDiagnosticInput,
  DiagnosticAnalyzer,
  DiagnosticInput,
} from './types';

export const createControllerRunner = (ctx: DiagnosticsControllerContext) => {
  const queueOf = (analyzerKey: string) => {
    let queued = ctx.waitingBlocks.get(analyzerKey);

    if (!queued) {
      queued = { queue: new Set(), resend: new Set() };
      ctx.waitingBlocks.set(analyzerKey, queued);
    }

    return queued;
  };

  const findBlockAnalyzer = (analyzerKey: string) =>
    ctx.getBlockAnalyzers().find((a) => analyzerKeyOf(a) === analyzerKey);

  const requestBlock = (analyzerKey: string, key: NodeKey, resend: boolean) => {
    if (ctx.state.destroyed || ctx.inflightBlocks.get(analyzerKey)?.has(key)) {
      return;
    }

    const queued = queueOf(analyzerKey);

    if (resend) {
      queued.queue.delete(key);
      queued.resend.add(key);
    } else if (!queued.resend.has(key)) {
      queued.queue.add(key);
    }

    if (ctx.state.acquired && !ctx.state.resolvingCommit) {
      pumpBlock(analyzerKey);
    }
  };

  const pumpBlock = (analyzerKey: string) => {
    if (!ctx.state.acquired || ctx.state.destroyed) return;

    const analyzer = findBlockAnalyzer(analyzerKey);

    if (!analyzer) return;

    const queued = queueOf(analyzerKey);

    for (;;) {
      const flying = ctx.inflightBlocks.get(analyzerKey);
      const count = flying?.size ?? 0;

      if (count >= ctx.maxConcurrent) return;

      const resends = flying
        ? [...flying.values()].filter((sent) => sent.resend).length
        : 0;
      const resend =
        queued.resend.size > 0 &&
        (resends < ctx.resendSlots || queued.queue.size === 0);
      const source = resend ? queued.resend : queued.queue;
      const [key] = source;

      if (key === undefined) {
        ctx.notifyFlushIfSettled();

        return;
      }
      source.delete(key);
      sendBlock(analyzer, analyzerKey, key, resend);
    }
  };

  const sendBlock = (
    analyzer: Extract<DiagnosticAnalyzer, { scope: 'block' }>,
    analyzerKey: string,
    key: NodeKey,
    resend: boolean
  ) => {
    if (!ctx.state.acquired || ctx.state.destroyed) return;

    const found = ctx.getNodeEntry(ctx.editor.read, key);

    if (!found || !ctx.isTextBlock(ctx.editor.read, found[0])) {
      ctx.notifyFlushIfSettled();

      return;
    }

    const [block, path] = found;
    const { text } = resolveBlock(ctx.editor.read, block, path, key);
    const seen = ctx.accepted.get(key)?.get(analyzerKey);

    if (seen && sameInput(seen, block, text)) {
      ctx.notifyFlushIfSettled();

      return;
    }

    const controller = new AbortController();
    const blockId = getDurableElementId(block);

    try {
      const result = analyzer.check({
        block,
        ...(blockId !== undefined ? { blockId } : {}),
        blockKey: key,
        docId: ctx.docId,
        editor: ctx.editor,
        path,
        ...(ctx.targetRoot !== undefined ? { root: ctx.targetRoot } : {}),
        signal: controller.signal,
        text,
      });

      if (isPromiseLike<Iterable<BlockDiagnosticInput>>(result)) {
        trackBlock(
          analyzer,
          analyzerKey,
          { block, controller, key, resend, text },
          result
        );
      } else {
        applyAsyncBlockHits(analyzer, analyzerKey, key, block, text, result);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        ctx.fail(error);
        ctx.publishFailure();
      }
      ctx.notifyFlushIfSettled();
    }
  };

  const trackBlock = (
    analyzer: Extract<DiagnosticAnalyzer, { scope: 'block' }>,
    analyzerKey: string,
    req: InflightBlockRequest,
    promise: PromiseLike<Iterable<BlockDiagnosticInput>>
  ) => {
    let flying = ctx.inflightBlocks.get(analyzerKey);

    if (!flying) {
      flying = new Map();
      ctx.inflightBlocks.set(analyzerKey, flying);
    }
    flying.set(req.key, req);

    Promise.resolve(promise).then(
      (matches) => {
        const isCurrent =
          !ctx.state.destroyed &&
          !req.controller.signal.aborted &&
          ctx.inflightBlocks.get(analyzerKey)?.get(req.key) === req &&
          ctx.state.active;
        let stale = false;

        try {
          if (isCurrent) {
            const found = ctx.getNodeEntry(ctx.editor.read, req.key);

            if (found && ctx.isTextBlock(ctx.editor.read, found[0])) {
              const liveProjection = projectBlock(ctx.editor.read, found[0]);

              if (sameInput(req, found[0], liveProjection.text)) {
                applyAsyncBlockHits(
                  analyzer,
                  analyzerKey,
                  req.key,
                  found[0],
                  liveProjection.text,
                  matches
                );
              } else {
                stale = true;
              }
            }
          }
        } catch (error) {
          ctx.fail(error);
          ctx.publishFailure();
        } finally {
          const current = ctx.inflightBlocks.get(analyzerKey);

          if (current?.get(req.key) === req) {
            current.delete(req.key);
            if (current.size === 0) ctx.inflightBlocks.delete(analyzerKey);
          }
          if (stale && isCurrent) requestBlock(analyzerKey, req.key, true);
          pumpBlock(analyzerKey);
          ctx.notifyFlushIfSettled();
        }
      },
      (error: unknown) => {
        const isCurrent =
          !ctx.state.destroyed &&
          !req.controller.signal.aborted &&
          ctx.inflightBlocks.get(analyzerKey)?.get(req.key) === req &&
          ctx.state.active;
        let stale = false;

        if (isCurrent) {
          const found = ctx.getNodeEntry(ctx.editor.read, req.key);

          if (found && ctx.isTextBlock(ctx.editor.read, found[0])) {
            const liveProjection = projectBlock(ctx.editor.read, found[0]);

            if (sameInput(req, found[0], liveProjection.text)) {
              ctx.fail(error);
              ctx.publishFailure();
            } else {
              stale = true;
            }
          }
        }
        const current = ctx.inflightBlocks.get(analyzerKey);

        if (current?.get(req.key) === req) {
          current.delete(req.key);
          if (current.size === 0) ctx.inflightBlocks.delete(analyzerKey);
        }
        if (stale && isCurrent) requestBlock(analyzerKey, req.key, true);
        pumpBlock(analyzerKey);
        ctx.notifyFlushIfSettled();
      }
    );
  };

  const applyAsyncBlockHits = (
    analyzer: Extract<DiagnosticAnalyzer, { scope: 'block' }>,
    analyzerKey: string,
    key: NodeKey,
    block: Element,
    text: string,
    matches: Iterable<BlockDiagnosticInput>
  ) => {
    const found = ctx.getNodeEntry(ctx.editor.read, key);

    if (!found || !ctx.isTextBlock(ctx.editor.read, found[0])) return;

    const currentEntry = resolveBlock(ctx.editor.read, found[0], found[1], key);

    if (!sameInput({ block, text }, currentEntry.block, currentEntry.text)) {
      return;
    }

    const hits = readBlockHits(
      analyzer,
      analyzerKey,
      currentEntry.projection.text,
      currentEntry.projection.voidOffsets,
      matches
    );
    let blockAccepted = ctx.accepted.get(key);

    if (!blockAccepted) {
      blockAccepted = new Map();
      ctx.accepted.set(key, blockAccepted);
    }
    blockAccepted.set(analyzerKey, {
      block: currentEntry.block,
      hits,
      text: currentEntry.text,
    });

    const next = ctx.compose(
      ctx.editor.read,
      key,
      currentEntry.block,
      found[1],
      currentEntry.projection,
      currentEntry.local,
      currentEntry
    );

    ctx.setEntry(key, next);
    if (next.group !== currentEntry.group) {
      ctx.bump();
      ctx.paint([key]);
    }
  };

  const resolveBlock = (
    view: NodeTextRangeView,
    block: Element,
    blockPath: Path,
    key: NodeKey,
    force = false
  ): BlockEntry => {
    const previous = ctx.entries.get(key);

    if (!force && previous?.block === block) return previous;

    const projection = projectBlock(view, block);
    const preAcquire = !ctx.state.acquired || ctx.state.destroyed;
    const { discovered, errors, local, pending } = ctx.runBlockAnalyzers(
      projection,
      block,
      key,
      blockPath,
      preAcquire
    );
    const entry = ctx.compose(
      view,
      key,
      block,
      blockPath,
      projection,
      local,
      previous
    );

    for (const error of errors) ctx.fail(error);
    ctx.setEntry(key, entry);

    if (preAcquire) {
      ctx.unacquiredKeys.add(key);
    } else {
      ctx.unacquiredKeys.delete(key);
    }

    for (const { analyzer, analyzerKey, controller, result } of discovered) {
      ctx.asyncBlockAnalyzers.add(analyzerKey);
      if (ctx.state.acquired && !ctx.state.destroyed) {
        trackBlock(
          analyzer,
          analyzerKey,
          { block, controller, key, resend: false, text: projection.text },
          result
        );
      } else {
        if (!controller.signal.aborted) controller.abort();
        void Promise.resolve(result).catch(() => undefined);
        requestBlock(analyzerKey, key, false);
      }
    }

    for (const { analyzerKey } of pending) {
      const seen = ctx.accepted.get(key)?.get(analyzerKey);

      if (!seen || !sameInput(seen, block, projection.text)) {
        requestBlock(analyzerKey, key, previous !== undefined);
      }
    }

    return entry;
  };

  const runDocumentAnalyzers = (
    dirtyBlockKeys: readonly NodeKey[],
    changed?: EditorCommit['changed']
  ) => {
    const docAnalyzers = ctx.getDocAnalyzers();

    if (docAnalyzers.length === 0 || !ctx.state.active || ctx.state.destroyed) {
      return;
    }

    for (const analyzer of docAnalyzers) {
      const aKey = analyzerKeyOf(analyzer);
      const prevController = ctx.inflightDocs.get(aKey);

      if (prevController) {
        prevController.abort();
        ctx.inflightDocs.delete(aKey);
      }

      const preAcquire = !ctx.state.acquired;
      const controller = new AbortController();

      if (preAcquire) {
        controller.abort();
        ctx.pendingDocs.add(aKey);
        continue;
      }

      const producer = ctx.ensureProducer(analyzer.owner);

      try {
        const result = analyzer.check({
          ...(changed !== undefined ? { changed } : {}),
          dirtyBlockKeys,
          docId: ctx.docId,
          editor: ctx.editor,
          ...(ctx.targetRoot !== undefined ? { root: ctx.targetRoot } : {}),
          signal: controller.signal,
        });

        if (isPromiseLike<Iterable<DiagnosticInput>>(result)) {
          ctx.inflightDocs.set(aKey, controller);
          Promise.resolve(result).then(
            (inputs) => {
              const stillCurrent =
                !ctx.state.destroyed &&
                !controller.signal.aborted &&
                ctx.inflightDocs.get(aKey) === controller &&
                ctx.state.active &&
                producer.isActive();

              if (ctx.inflightDocs.get(aKey) === controller) {
                ctx.inflightDocs.delete(aKey);
              }

              if (stillCurrent) {
                const created = producer.set([...inputs]);

                ctx.docDiagnosticsByAnalyzer.set(aKey, created);
                ctx.bump();
                ctx.paint('all');
              }
              ctx.notifyFlushIfSettled();
            },
            (error: unknown) => {
              const stillCurrent =
                !ctx.state.destroyed &&
                !controller.signal.aborted &&
                ctx.inflightDocs.get(aKey) === controller &&
                ctx.state.active;

              if (ctx.inflightDocs.get(aKey) === controller) {
                ctx.inflightDocs.delete(aKey);
              }
              if (stillCurrent) {
                ctx.fail(error);
                ctx.publishFailure();
              }
              ctx.notifyFlushIfSettled();
            }
          );
        } else {
          const created = producer.set([...result]);

          ctx.docDiagnosticsByAnalyzer.set(aKey, created);
          ctx.bump();
        }
      } catch (error) {
        if (!controller.signal.aborted) ctx.fail(error);
      }
    }
  };

  const abortBlockRequests = (key?: NodeKey) => {
    if (key === undefined) {
      for (const flying of ctx.inflightBlocks.values()) {
        for (const req of flying.values()) req.controller.abort();
      }
      ctx.inflightBlocks.clear();
      ctx.waitingBlocks.clear();
      for (const controller of ctx.inflightDocs.values()) controller.abort();
      ctx.inflightDocs.clear();
      ctx.pendingDocs.clear();
      ctx.notifyFlushIfSettled();

      return;
    }

    for (const [aKey, flying] of [...ctx.inflightBlocks.entries()]) {
      const req = flying.get(key);

      if (req) {
        req.controller.abort();
        flying.delete(key);
        if (flying.size === 0) ctx.inflightBlocks.delete(aKey);
      }
    }
    for (const queued of ctx.waitingBlocks.values()) {
      queued.queue.delete(key);
      queued.resend.delete(key);
    }
  };

  const forgetBlock = (key: NodeKey) => {
    const previous = ctx.entries.get(key);

    if (previous) {
      ctx.entries.delete(key);
      ctx.state.byBlock.delete(previous.block);
      ctx.groupKeys.delete(previous.group);
      for (const item of previous.items) {
        ctx.idToBlockKey.delete(item.diagnostic.id);
      }
    }
    ctx.accepted.delete(key);
    ctx.unacquiredKeys.delete(key);
    abortBlockRequests(key);
    ctx.diagnosticStore.batch(() => {
      for (const producer of ctx.producers.values()) {
        producer.deleteBlock(key);
      }
    });
  };

  const reset = (
    nextActive: boolean,
    nextAnalyzers?: readonly DiagnosticAnalyzer[]
  ) => {
    for (const producer of ctx.producers.values()) {
      producer.clear();
      producer.close();
    }
    ctx.producers.clear();

    abortBlockRequests();
    ctx.entries.clear();
    ctx.state.byBlock = new WeakMap();
    ctx.state.containerDiagnostics = new WeakMap();
    ctx.groupKeys.clear();
    ctx.idToBlockKey.clear();
    ctx.docDiagnosticsByAnalyzer.clear();
    ctx.accepted.clear();
    ctx.asyncBlockAnalyzers.clear();
    ctx.unacquiredKeys.clear();
    ctx.releaseDismissals();
    ctx.state.lastAt = NO_DIAGNOSTICS;
    ctx.state.cachedList = { diagnostics: NO_DIAGNOSTICS, version: -1 };
    ctx.state.pendingFailure = null;
    ctx.state.lastError = null;
    ctx.state.active = nextActive;

    if (nextAnalyzers !== undefined) {
      ctx.state.analyzers = Object.freeze([...nextAnalyzers]);
    }

    if (ctx.state.active) {
      ctx.syncProducersAndProviders(ctx.state.analyzers);
    } else {
      for (const unsub of ctx.providerUnsubs) unsub();
      ctx.providerUnsubs.length = 0;
    }

    ctx.state.stateVersion += 1;
    ctx.emitState();
  };

  const handleCommit = (commit: EditorCommit) => {
    if (!ctx.state.active || ctx.state.destroyed) return;

    const rootChildren = ctx.readRootChildren(ctx.editor.read);

    ctx.state.documentChildren = rootChildren;

    if (commit.changed.has('replace')) {
      reset(true);
      runDocumentAnalyzers([], commit.changed);
      ctx.publishFailure();
      ctx.paint('all');

      return;
    }

    const hasDocChange =
      commit.changed.hasAny('document') || commit.changed.hasAny('records');
    const touchedRoot =
      ctx.targetRoot !== undefined
        ? commit.changed.has('document', ctx.targetRoot) ||
          commit.changed.has('text', ctx.targetRoot) ||
          commit.changed.has('structure', ctx.targetRoot) ||
          commit.changed.has('marks', ctx.targetRoot) ||
          commit.changed.has('properties', ctx.targetRoot)
        : commit.changed.has('document') ||
          commit.changed.has('text') ||
          commit.changed.has('structure') ||
          commit.changed.has('marks') ||
          commit.changed.has('properties');

    if (!touchedRoot && !hasDocChange) return;

    ctx.state.resolvingCommit = true;
    const dirtyKeys = new Set<NodeKey>();
    let changedAny = false;

    try {
      ctx.pruneDismissals();

      const hasCrossBlockAnalyzer = ctx
        .getBlockAnalyzers()
        .some((analyzer) => analyzer.invalidateOnAnyBlockChange === true);

      if (touchedRoot) {
        if (hasCrossBlockAnalyzer) {
          ctx.state.containerDiagnostics = new WeakMap();
          const seenKeys = new Set<NodeKey>();
          const walkAll = (nodes: readonly Descendant[], parent: Path) => {
            for (let i = 0; i < nodes.length; i += 1) {
              const node = nodes[i];

              if (!ElementApi.isElement(node)) continue;
              const path = [...parent, i];
              const kind = ctx.kindOf(ctx.editor.read, node);

              if (kind === 'container') {
                walkAll(node.children, path);
              } else if (kind === 'text-block') {
                const key = ctx.editor.key(node);

                seenKeys.add(key);
                const prev = ctx.entries.get(key);
                const next = resolveBlock(
                  ctx.editor.read,
                  node,
                  path,
                  key,
                  true
                );

                if (!prev || prev.group !== next.group) {
                  dirtyKeys.add(key);
                  changedAny = true;
                }
              }
            }
          };

          walkAll(rootChildren, []);
          for (const key of [...ctx.entries.keys()]) {
            if (!seenKeys.has(key)) {
              forgetBlock(key);
              changedAny = true;
            }
          }
        } else {
          const topRanges =
            ctx.targetRoot !== undefined
              ? commit.changed.topLevelRanges(ctx.targetRoot)
              : commit.changed.topLevelRanges();
          const touchedNodeKeys =
            ctx.targetRoot !== undefined
              ? commit.changed.nodeKeys('node', ctx.targetRoot)
              : commit.changed.nodeKeys('node');
          const touchedTextKeys =
            ctx.targetRoot !== undefined
              ? commit.changed.nodeKeys('text', ctx.targetRoot)
              : commit.changed.nodeKeys('text');

          for (const key of [...touchedNodeKeys, ...touchedTextKeys]) {
            const found = ctx.getNodeEntry(ctx.editor.read, key);

            if (!found || !ctx.isTextBlock(ctx.editor.read, found[0])) {
              if (ctx.entries.has(key)) {
                forgetBlock(key);
                dirtyKeys.add(key);
                changedAny = true;
              }
              continue;
            }

            const [block, path] = found;
            const prev = ctx.entries.get(key);
            const next = resolveBlock(ctx.editor.read, block, path, key);

            if (!prev || prev.group !== next.group || prev.block !== block) {
              dirtyKeys.add(key);
              changedAny = true;
            }
          }

          const visitSubtree = (node: Descendant, path: Path) => {
            if (!ElementApi.isElement(node)) return;

            const kind = ctx.kindOf(ctx.editor.read, node);

            if (kind === 'other') return;

            if (kind === 'container') {
              if (ctx.state.containerDiagnostics.has(node)) return;
              for (let i = 0; i < node.children.length; i += 1) {
                visitSubtree(node.children[i], [...path, i]);
              }

              return;
            }

            if (ctx.state.byBlock.has(node)) return;

            const key = ctx.editor.key(node);
            const prev = ctx.entries.get(key);
            const next = resolveBlock(ctx.editor.read, node, path, key);

            if (!prev || prev.group !== next.group || prev.block !== node) {
              dirtyKeys.add(key);
              changedAny = true;
            }
          };

          for (const [rangeStart, rangeEnd] of topRanges) {
            const start = Math.max(0, rangeStart);
            const end = Math.min(rootChildren.length - 1, rangeEnd);

            for (let index = start; index <= end; index += 1) {
              visitSubtree(rootChildren[index], [index]);
            }
          }

          const hasStructureChange =
            ctx.targetRoot !== undefined
              ? commit.changed.has('structure', ctx.targetRoot)
              : commit.changed.has('structure');

          if (hasStructureChange) {
            ctx.state.containerDiagnostics = new WeakMap();
            changedAny = true;
            for (const key of [...ctx.entries.keys()]) {
              const found = ctx.getNodeEntry(ctx.editor.read, key);

              if (!found || !ctx.isTextBlock(ctx.editor.read, found[0])) {
                forgetBlock(key);
                dirtyKeys.add(key);
              }
            }
          }
        }
      }

      if (hasDocChange) {
        runDocumentAnalyzers([...dirtyKeys], commit.changed);
      }
    } finally {
      ctx.state.resolvingCommit = false;
    }

    for (const aKey of ctx.waitingBlocks.keys()) pumpBlock(aKey);

    if (changedAny) {
      ctx.bump();
      ctx.paint(dirtyKeys.size > 0 ? [...dirtyKeys] : 'all');
    }
    ctx.publishFailure();
  };

  return {
    abortBlockRequests,
    handleCommit,
    pumpBlock,
    reset,
    resolveBlock,
    runDocumentAnalyzers,
  };
};

export type ControllerRunner = ReturnType<typeof createControllerRunner>;
