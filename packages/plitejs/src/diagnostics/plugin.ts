import { getEditorRuntimeOwner } from '../core/editor-runtime';
import {
  type DecorationSource,
  type Editor,
  type NodeKey,
  RangeApi,
  definePlugin,
  txLocate,
  txSelection,
} from '../index';
import {
  executeDiagnosticBatchOnEditor,
  executeSingleDiagnosticActionInTx,
  registerDiagnosticsPluginBridge,
  selectDiagnosticAction,
  unregisterDiagnosticsPluginBridge,
} from './actions';
import {
  type DiagnosticsController,
  createControllerContext,
} from './controller-context';
import { createControllerNavigation } from './controller-navigation';
import { createControllerRunner } from './controller-runner';
import type {
  ApplyDiagnosticActionOptions,
  Diagnostic,
  DiagnosticAction,
  DiagnosticActionOutcome,
  DiagnosticActionRequest,
  DiagnosticAnalyzer,
  DiagnosticBatchActionOutcome,
  DiagnosticsPluginOptions,
} from './types';

export type { DiagnosticsController } from './controller-context';

/** Create a standalone diagnostics controller bound to an editor for incremental analysis, dismissals, navigation, and actions. */
export const createDiagnosticsController = (
  editor: Editor,
  options: DiagnosticsPluginOptions = {}
): DiagnosticsController => {
  const ctx = createControllerContext(editor, options);
  const runner = createControllerRunner(ctx);
  const navigation = createControllerNavigation(ctx, runner);

  ctx.syncProducersAndProviders(ctx.state.analyzers);

  const pluginBridge = Object.freeze({
    applyAction: (
      viewEditor: Editor,
      diagnosticOrId: Diagnostic | string,
      actionOrIndex?: DiagnosticAction | number | string,
      applyOpts?: ApplyDiagnosticActionOptions
    ): DiagnosticActionOutcome => {
      const diagId =
        typeof diagnosticOrId === 'string' ? diagnosticOrId : diagnosticOrId.id;
      const diag =
        typeof diagnosticOrId === 'string'
          ? ctx.diagnosticStore.get(diagnosticOrId)
          : diagnosticOrId;

      if (!diag) {
        return Object.freeze({
          diagnosticId: diagId,
          reason: 'diagnostic-not-found',
          status: 'not-found',
        });
      }

      const action = selectDiagnosticAction(diag, actionOrIndex);

      if (!action) {
        return Object.freeze({
          diagnosticId: diag.id,
          reason: 'action-not-found',
          status: 'not-found',
        });
      }

      let outcome: DiagnosticActionOutcome | null = null;

      try {
        viewEditor.update((tx) => {
          outcome = executeSingleDiagnosticActionInTx(
            viewEditor,
            tx,
            diag,
            action,
            {
              canWrite: applyOpts?.canWrite ?? options.canWrite,
              history: applyOpts?.history,
              rollbackOnDecline: true,
              store: ctx.diagnosticStore,
            }
          );
        });
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === 'Diagnostic action declined'
        ) {
          return Object.freeze({
            actionId: action.id,
            diagnosticId: diag.id,
            reason: 'declined',
            status: 'refused',
          });
        }

        return Object.freeze({
          actionId: action.id,
          diagnosticId: diag.id,
          error: error instanceof Error ? error : new Error(String(error)),
          status: 'failed',
        });
      }

      return (
        outcome ??
        Object.freeze({
          actionId: action.id,
          diagnosticId: diag.id,
          reason: 'no-op',
          status: 'refused',
        })
      );
    },
    applyActions: (
      viewEditor: Editor,
      requests: readonly DiagnosticActionRequest[],
      applyOpts?: ApplyDiagnosticActionOptions
    ): DiagnosticBatchActionOutcome =>
      executeDiagnosticBatchOnEditor(viewEditor, requests, {
        ...applyOpts,
        canWrite: applyOpts?.canWrite ?? options.canWrite,
        store: ctx.diagnosticStore,
      }),
  });

  registerDiagnosticsPluginBridge(editor, pluginBridge);

  const cachedDecorationSource: DecorationSource = Object.freeze({
    id: `diagnostics:${ctx.docId}`,
    observe: ({ refresh }) => navigation.observeDecorations(refresh),
    read: ({ editor: view, entry }) => navigation.readDecorations(view, entry),
  });

  const controller: DiagnosticsController = Object.freeze({
    acquire: () => {
      ctx.state.acquired = true;
      ctx.state.documentChildren = ctx.readRootChildren(editor.read);
      ctx.syncProducersAndProviders(ctx.state.analyzers);

      if (ctx.unacquiredKeys.size > 0) {
        const keys = [...ctx.unacquiredKeys];
        const repainted: NodeKey[] = [];
        let changed = false;

        ctx.unacquiredKeys.clear();
        for (const key of keys) {
          const found = ctx.getNodeEntry(editor.read, key);

          if (!found || !ctx.isTextBlock(editor.read, found[0])) continue;
          const previous = ctx.entries.get(key);
          const next = runner.resolveBlock(
            editor.read,
            found[0],
            found[1],
            key,
            true
          );

          if (!previous || next.group !== previous.group) {
            changed = true;
            repainted.push(key);
          }
        }
        if (changed) ctx.bump();
        ctx.publishFailure();
        if (repainted.length > 0) ctx.paint(repainted);
      }

      for (const aKey of ctx.waitingBlocks.keys()) runner.pumpBlock(aKey);

      if (ctx.pendingDocs.size > 0) {
        ctx.pendingDocs.clear();
        runner.runDocumentAnalyzers([]);
      }

      return () => {
        ctx.state.acquired = false;
        runner.abortBlockRequests();
      };
    },
    applyActionInTx: (view, tx, diagnosticId, actionOrIndex) => {
      const placement =
        ctx.placedAction.current?.id === diagnosticId
          ? ctx.placedAction.current
          : null;

      ctx.placedAction.current = null;

      if (!ctx.rootMatches(view)) {
        return Object.freeze({
          diagnosticId,
          reason: 'read-only',
          status: 'read-only',
        });
      }

      const diag = ctx.diagnosticStore.get(diagnosticId);

      if (!diag) {
        return Object.freeze({
          diagnosticId,
          reason: 'diagnostic-not-found',
          status: 'not-found',
        });
      }

      const action = selectDiagnosticAction(diag, actionOrIndex);

      if (!action) {
        return Object.freeze({
          diagnosticId: diag.id,
          reason: 'action-not-found',
          status: 'not-found',
        });
      }

      return executeSingleDiagnosticActionInTx(view, tx, diag, action, {
        canWrite: options.canWrite,
        framed: placement?.framed,
        placedRange: placement?.range,
        store: ctx.diagnosticStore,
      });
    },
    at: navigation.atSelection,
    beforePublish: () => {
      ctx.state.documentChildren = ctx.readRootChildren(editor.read);
    },
    clear: () => {
      runner.reset(false);
      ctx.paint('all');
    },
    clearDismissals: navigation.clearDismissals,
    decorationSource: () => cachedDecorationSource,
    diagnostics: navigation.listDiagnostics,
    dismiss: navigation.dismiss,
    dispose: () => {
      ctx.state.destroyed = true;
      ctx.state.acquired = false;
      unregisterDiagnosticsPluginBridge(editor);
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
    },
    docId: () => ctx.docId,
    flush: () => {
      if (!ctx.hasPendingAsync()) return Promise.resolve();

      return new Promise<void>((resolveWait) => {
        ctx.flushWaiters.add(resolveWait);
      });
    },
    handleCommit: runner.handleCommit,
    locateForTx: (view, id, exactBlock) => {
      const located = navigation.locateBlockDiagnostic(
        view,
        (nodeKey) => ctx.getNodeEntry(view, nodeKey),
        id,
        exactBlock
      );

      if (!located) return null;

      return {
        diagnostic: located.diagnostic,
        key: located.key,
        path: located.path,
        range: located.range,
      };
    },
    moveInTx: navigation.moveInTx,
    observeDecorations: navigation.observeDecorations,
    placedAction: ctx.placedAction,
    range: navigation.range,
    readDecorations: navigation.readDecorations,
    rootMatches: ctx.rootMatches,
    run: (nextAnalyzers?: readonly DiagnosticAnalyzer[]) => {
      runner.reset(true, nextAnalyzers);
      navigation.listDiagnostics();
      runner.runDocumentAnalyzers([]);
      ctx.publishFailure();
      ctx.paint('all');
    },
    selectInTx: navigation.selectInTx,
    state: () => ctx.state.stateSnapshot,
    store: () => ctx.diagnosticStore,
    subscribeState: (listener) => {
      ctx.stateListeners.add(listener);

      return () => {
        ctx.stateListeners.delete(listener);
      };
    },
  });

  return controller;
};

const CONTROLLERS = new WeakMap<object, DiagnosticsController>();

const getController = (
  editor: Editor,
  options: DiagnosticsPluginOptions
): DiagnosticsController => {
  const owner = getEditorRuntimeOwner(editor);
  let controller = CONTROLLERS.get(owner);

  if (!controller) {
    controller = createDiagnosticsController(editor, options);
    CONTROLLERS.set(owner, controller);
  }

  return controller;
};

/** Create a configured `DiagnosticsPlugin`. */
export const createDiagnosticsPlugin = (
  options: DiagnosticsPluginOptions = {}
) =>
  definePlugin('diagnostics', {
    activate(context) {
      const owner = getEditorRuntimeOwner(context.editor);
      const controller = getController(context.editor, options);

      context.beforePublish(() => {
        controller.beforePublish();
      });
      context.acquire(() => controller.acquire());
      context.onCleanup(() => {
        controller.dispose();
        if (CONTROLLERS.get(owner) === controller) {
          CONTROLLERS.delete(owner);
        }
      });
    },
    api({ editor }) {
      const controller = getController(editor, options);

      return {
        at: () => controller.at(),
        clear: () => controller.clear(),
        clearDismissals: () => controller.clearDismissals(),
        decorationSource: () => controller.decorationSource(),
        diagnostics: () => controller.diagnostics(),
        dismiss: (id: string) => controller.dismiss(id),
        docId: () => controller.docId(),
        flush: () => controller.flush(),
        range: (id: string) => controller.range(id),
        run: (analyzers?: readonly DiagnosticAnalyzer[]) =>
          controller.run(analyzers),
        state: () => controller.state(),
        store: () => controller.store(),
        subscribeState: (listener: () => void) =>
          controller.subscribeState(listener),
      };
    },
    on: {
      commit: ({ commit, editor }) => {
        getController(editor, options).handleCommit(commit);
      },
    },
    update({ editor: view, tx }) {
      const controller = getController(view, options);

      return {
        applyAction: txLocate(
          (args, place) => {
            controller.placedAction.current = null;
            if (!controller.rootMatches(view)) return args;

            const draft = controller.locateForTx(tx, args[0], true);

            if (!draft) return args;

            const placedKey = place.location(draft.key);

            if (placedKey === null) return args;

            const placedRange = place.location(draft.range);

            if (!RangeApi.isRange(placedRange)) return args;

            controller.placedAction.current = {
              framed: placedRange !== draft.range,
              id: args[0],
              key: draft.key,
              range: placedRange,
            };

            return args;
          },
          (
            diagnosticId: string,
            actionOrIndex?: DiagnosticAction | number | string
          ): DiagnosticActionOutcome =>
            controller.applyActionInTx(view, tx, diagnosticId, actionOrIndex)
        ),
        move: txSelection((delta: -1 | 1): boolean =>
          controller.moveInTx(view, tx, delta)
        ),
        select: txSelection((id: string): boolean =>
          controller.selectInTx(view, tx, id)
        ),
      };
    },
  });

/** Default zero-config `DiagnosticsPlugin`. */
export const DiagnosticsPlugin = createDiagnosticsPlugin();
