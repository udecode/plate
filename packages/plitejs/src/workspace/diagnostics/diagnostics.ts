import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import {
  createControllerContext,
  createControllerNavigation,
  createControllerRunner,
  type DiagnosticAnalyzer,
  type DiagnosticStore,
} from '../../diagnostics/internal-bridge';
import type { Editor } from '../../index';
import type { DocId, DocUrl, Workspace } from '../types';
import { parseDocId, parseDocUrl } from '../url';
import { getWorkspaceHost } from '../workspace-host';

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

/** Handle returned by `connectWorkspaceDiagnostics` to flush async checks, rerun documents, or destroy the workspace bridge. */
export type WorkspaceDiagnosticsConnection = Readonly<{
  destroy: () => void;
  flush: () => Promise<void>;
  rerunDoc: (doc: DocId | DocUrl) => void;
  runAll: () => void;
}>;

const normalizeDocId = (idOrUrl: string): DocId | null => {
  const parsed = parseDocUrl(idOrUrl);

  return parsed ? parsed.id : parseDocId(idOrUrl);
};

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
    maxConcurrent: number;
  }>
): DocRunnerHandle => {
  const ctx = createControllerContext(editor, {
    analyzers,
    captureQuotes: options.captureQuotes,
    docId,
    maxConcurrent: options.maxConcurrent,
    store,
  });
  const runner = createControllerRunner(ctx);
  const navigation = createControllerNavigation(ctx, runner);

  ctx.state.acquired = true;
  ctx.state.documentChildren = ctx.readRootChildren(editor.read);
  ctx.syncProducersAndProviders(ctx.state.analyzers);
  navigation.listDiagnostics();
  runner.runDocumentAnalyzers([]);

  const unsubCommit = editor.subscribeCommit((commit) => {
    if (ctx.state.destroyed) return;
    runner.handleCommit(commit);
  });

  const dispose = () => {
    if (ctx.state.destroyed) return;
    ctx.state.destroyed = true;
    ctx.state.acquired = false;
    unsubCommit();
    for (const producer of ctx.producers.values()) {
      producer.clear();
      producer.close();
    }
    ctx.producers.clear();
    for (const unsub of ctx.providerUnsubs) unsub();
    ctx.providerUnsubs.length = 0;
    runner.abortBlockRequests();
    ctx.releaseDismissals();
    ctx.entries.clear();
    ctx.groupKeys.clear();
    ctx.idToBlockKey.clear();
    ctx.docDiagnosticsByAnalyzer.clear();
    ctx.accepted.clear();
    ctx.painters.clear();
    ctx.stateListeners.clear();
    ctx.notifyFlushIfSettled();
  };

  return Object.freeze({
    dispose,
    flush: () => {
      if (!ctx.hasPendingAsync()) return Promise.resolve();

      return new Promise<void>((resolveWait) => {
        ctx.flushWaiters.add(resolveWait);
      });
    },
    rerun: () => {
      if (ctx.state.destroyed) return;
      runner.reset(true);
      navigation.listDiagnostics();
      runner.runDocumentAnalyzers([]);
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
  const host = getWorkspaceHost(workspace);
  const runners = new Map<DocId, DocRunnerHandle>();
  const captureQuotes = options.captureQuotes === true;
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? 4);
  let disposed = false;
  let lastGrantGeneration = host?.getGrantGeneration() ?? 0;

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

  const attachDoc = (docId: DocId, rawEditor: Editor) => {
    if (disposed) return;
    detachDoc(docId);
    const handleLens = host?.getHandleLens(docId);
    let targetEditor: Editor;

    if (handleLens) {
      const view = workspace.doc(docId).view();

      if (!view) return;
      targetEditor = view as unknown as Editor;
    } else {
      targetEditor = rawEditor;
    }
    const analyzers = resolveAnalyzers(
      docId,
      targetEditor as unknown as TEditor
    );

    if (analyzers.length === 0) return;

    runners.set(
      docId,
      attachWorkspaceDocAnalyzers(docId, targetEditor, store, analyzers, {
        captureQuotes,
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
      for (const docId of [...runners.keys()]) {
        const liveEditor = workspace.doc(docId).editor();

        if (liveEditor) {
          attachDoc(docId, liveEditor as unknown as Editor);
        } else {
          detachDoc(docId);
        }
      }
    }
  });

  const destroy = () => {
    if (disposed) return;
    disposed = true;
    stopLifecycle();
    stopDeltas();
    stopDestroy();
    for (const docId of [...runners.keys()]) detachDoc(docId);
  };

  const stopDestroy = host ? host.subscribeDestroy(destroy) : () => {};

  return Object.freeze({
    destroy,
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
