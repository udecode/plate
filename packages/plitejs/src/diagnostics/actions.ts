import {
  hasAuthoredRuntime,
  isAuthoredPreview,
} from '../core/authored-runtime';
import { isDocumentView } from '../core/document-view-read';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { hasNonWritableAt } from '../core/non-writable';
import { createEditorViewRuntime } from '../editor-runtime-view';
import {
  type Editor,
  type EditorCanonicalUpdateTag,
  type EditorUpdateTransaction,
  ElementApi,
  PathApi,
  PointApi,
  type Range,
  RangeApi,
  type RootKey,
} from '../index';
import {
  computeBlockKind,
  crossesVoid,
  locatePointInBlock,
  projectBlock,
} from './projection';
import { resolveDiagnosticTarget } from './resolve';
import { getDiagnosticStoreExtras } from './store';
import type {
  ApplyDiagnosticActionOptions,
  Diagnostic,
  DiagnosticAction,
  DiagnosticActionOutcome,
  DiagnosticActionRequest,
  DiagnosticActionWriteGuard,
  DiagnosticBatchActionOutcome,
  DiagnosticStore,
  ResolvedDiagnosticTarget,
} from './types';

const HISTORY_TAGS = [
  'history-isolate',
  'history-merge',
  'history-push',
  'history-skip',
] as const satisfies readonly EditorCanonicalUpdateTag[];

const MAIN_ROOT = 'main' as RootKey;

class DiagnosticActionDeclinedSentinelError extends Error {
  readonly actionId: string;
  readonly diagnosticId: string;

  constructor(diagnosticId: string, actionId: string) {
    super('Diagnostic action declined');
    this.name = 'DiagnosticActionDeclinedSentinelError';
    this.diagnosticId = diagnosticId;
    this.actionId = actionId;
  }
}

export const selectDiagnosticAction = (
  diagnostic: Diagnostic,
  actionOrIndex?: DiagnosticAction | number | string
): DiagnosticAction | null => {
  if (actionOrIndex !== undefined && typeof actionOrIndex === 'object') {
    return actionOrIndex;
  }
  if (typeof actionOrIndex === 'string') {
    return (
      diagnostic.actions.find((action) => action.id === actionOrIndex) ?? null
    );
  }

  const index = actionOrIndex ?? 0;

  return diagnostic.actions[index] ?? null;
};

const applyHistoryTag = (
  tx: EditorUpdateTransaction,
  history?: 'isolate' | 'merge' | 'push' | 'skip'
) => {
  if (history !== undefined) {
    tx.tags.add(`history-${history}`);

    return;
  }

  if (!HISTORY_TAGS.some((tag) => tx.tags.has(tag))) {
    tx.tags.add('history-isolate');
  }
};

const checkWritableTarget = (
  editor: Editor,
  tx: EditorUpdateTransaction,
  resolved: ResolvedDiagnosticTarget,
  canWrite?: DiagnosticActionWriteGuard
): DiagnosticActionOutcome | null => {
  if (editor.read.view.isReadOnly()) {
    return Object.freeze({
      diagnosticId: '',
      reason: 'read-only',
      status: 'read-only',
    });
  }

  if (resolved.kind === 'range') {
    const root = resolved.root ?? MAIN_ROOT;

    if (
      hasNonWritableAt(editor, resolved.range, { root }) ||
      tx.nodes.some({
        at: resolved.range,
        match: (node) =>
          ElementApi.isElement(node) && tx.schema.isReadOnly(node),
        voids: true,
      })
    ) {
      return Object.freeze({
        diagnosticId: '',
        reason: 'read-only',
        status: 'read-only',
      });
    }
  } else if (resolved.kind === 'node') {
    const root = resolved.root ?? MAIN_ROOT;

    if (hasNonWritableAt(editor, resolved.path, { root })) {
      return Object.freeze({
        diagnosticId: '',
        reason: 'read-only',
        status: 'read-only',
      });
    }
  }

  if (canWrite && !canWrite(editor, resolved)) {
    return Object.freeze({
      diagnosticId: '',
      reason: 'write-denied',
      status: 'refused',
    });
  }

  return null;
};

export const executeSingleDiagnosticActionInTx = (
  editor: Editor,
  tx: EditorUpdateTransaction,
  diagnostic: Diagnostic,
  action: DiagnosticAction,
  options: Readonly<{
    allowDurableBlockId?: boolean;
    canWrite?: DiagnosticActionWriteGuard;
    checkedBlock?: Element | undefined;
    framed?: boolean;
    history?: 'isolate' | 'merge' | 'push' | 'skip';
    placedRange?: Range | undefined;
    rollbackOnDecline?: boolean;
    store?: DiagnosticStore;
  }> = {}
): DiagnosticActionOutcome => {
  const checkedBlock =
    options.checkedBlock ??
    (options.store
      ? getDiagnosticStoreExtras(options.store)?.getCheckedBlock(diagnostic.id)
      : undefined);

  let resolved: ResolvedDiagnosticTarget;

  if (options.placedRange !== undefined) {
    if (options.framed && diagnostic.target.kind === 'block-text') {
      const found = tx.nodes.get(diagnostic.target.blockKey);

      if (
        !found ||
        !ElementApi.isElement(found[0]) ||
        computeBlockKind(tx, found[0]) !== 'text-block'
      ) {
        return Object.freeze({
          actionId: action.id,
          diagnosticId: diagnostic.id,
          reason: 'stale-block',
          status: 'stale',
        });
      }

      const block = found[0];
      const [startEdge, endEdge] = RangeApi.edges(options.placedRange);
      const startLoc = locatePointInBlock(tx, block, found[1], startEdge);
      const endLoc = locatePointInBlock(tx, block, found[1], endEdge);
      const projection = projectBlock(tx, block);

      if (
        startLoc?.kind !== 'text' ||
        endLoc?.kind !== 'text' ||
        crossesVoid(projection.voidOffsets, startLoc.offset, endLoc.offset)
      ) {
        return Object.freeze({
          actionId: action.id,
          diagnosticId: diagnostic.id,
          reason: 'crosses-void',
          status: 'stale',
        });
      }

      if (
        diagnostic.matchedText !== undefined &&
        projection.text.slice(startLoc.offset, endLoc.offset) !==
          diagnostic.matchedText
      ) {
        return Object.freeze({
          actionId: action.id,
          diagnosticId: diagnostic.id,
          reason: 'stale-text',
          status: 'stale',
        });
      }
    }

    resolved = Object.freeze({
      ...(diagnostic.target.kind === 'block-text'
        ? { blockKey: diagnostic.target.blockKey }
        : {}),
      kind: 'range',
      range: options.placedRange,
      ...(diagnostic.target.kind !== 'quote' &&
      diagnostic.target.kind !== 'record' &&
      diagnostic.target.root !== undefined
        ? { root: diagnostic.target.root }
        : {}),
      status: 'exact',
      verifiedLive: true,
    });
  } else {
    if (
      !options.allowDurableBlockId &&
      checkedBlock !== undefined &&
      diagnostic.target.kind === 'block-text'
    ) {
      const found = tx.nodes.get(diagnostic.target.blockKey);

      if (!found || found[0] !== checkedBlock) {
        return Object.freeze({
          actionId: action.id,
          diagnosticId: diagnostic.id,
          reason: 'stale-block',
          status: 'stale',
        });
      }
    }

    resolved = resolveDiagnosticTarget(tx, diagnostic);
  }

  if (resolved.kind === 'orphaned') {
    return Object.freeze({
      actionId: action.id,
      diagnosticId: diagnostic.id,
      reason: 'orphaned',
      status: 'stale',
    });
  }

  // Never blindly write to a relocated TextQuoteAnchor without live verification.
  if (!resolved.verifiedLive) {
    return Object.freeze({
      actionId: action.id,
      diagnosticId: diagnostic.id,
      reason: 'relocated-unverified',
      status: 'refused',
    });
  }

  const writeDeny = checkWritableTarget(editor, tx, resolved, options.canWrite);

  if (writeDeny) {
    return Object.freeze({
      ...writeDeny,
      actionId: action.id,
      diagnosticId: diagnostic.id,
    });
  }

  if (action.edit.kind === 'replace-text') {
    if (resolved.kind !== 'range') {
      return Object.freeze({
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'no-op',
        status: 'refused',
      });
    }

    applyHistoryTag(tx, options.history);
    tx.selection.set(resolved.range);
    tx.text.insert(action.edit.text, {
      marks: action.edit.preserveMarks === true,
    });

    return Object.freeze({
      actionId: action.id,
      diagnosticId: diagnostic.id,
      status: 'applied',
    });
  }

  applyHistoryTag(tx, options.history);

  try {
    const result = action.edit.apply({
      diagnostic,
      editor,
      resolved,
      tx,
    });

    if (result === false) {
      if (options.rollbackOnDecline) {
        throw new DiagnosticActionDeclinedSentinelError(
          diagnostic.id,
          action.id
        );
      }

      return Object.freeze({
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'declined',
        status: 'refused',
      });
    }

    return Object.freeze({
      actionId: action.id,
      diagnosticId: diagnostic.id,
      status: 'applied',
    });
  } catch (error) {
    if (error instanceof DiagnosticActionDeclinedSentinelError) throw error;

    return Object.freeze({
      actionId: action.id,
      diagnosticId: diagnostic.id,
      error: error instanceof Error ? error : new Error(String(error)),
      status: 'failed',
    });
  }
};

type PluginActionBridge = Readonly<{
  applyAction: (
    editor: Editor,
    diagnosticOrId: Diagnostic | string,
    actionOrIndex?: DiagnosticAction | number | string,
    options?: ApplyDiagnosticActionOptions
  ) => DiagnosticActionOutcome;
  applyActions: (
    editor: Editor,
    requests: readonly DiagnosticActionRequest[],
    options?: ApplyDiagnosticActionOptions
  ) => DiagnosticBatchActionOutcome;
}>;

const PLUGIN_BRIDGES = new WeakMap<object, PluginActionBridge>();

export const registerDiagnosticsPluginBridge = (
  editor: Editor,
  bridge: PluginActionBridge
) => {
  PLUGIN_BRIDGES.set(getEditorRuntimeOwner(editor), bridge);
};

export const unregisterDiagnosticsPluginBridge = (editor: Editor) => {
  PLUGIN_BRIDGES.delete(getEditorRuntimeOwner(editor));
};

const resolveWriteEditor = (
  editor: Editor,
  options?: ApplyDiagnosticActionOptions
):
  | Readonly<{ ok: true; targetEditor: Editor }>
  | Readonly<{
      ok: false;
      reason: 'authored-not-installed' | 'read-only';
      status: 'read-only' | 'refused';
    }> => {
  if (isDocumentView(editor) || editor.read.view.isReadOnly()) {
    return { ok: false, reason: 'read-only', status: 'read-only' };
  }

  if (options?.intent === 'propose') {
    if (!hasAuthoredRuntime(editor)) {
      return {
        ok: false,
        reason: 'authored-not-installed',
        status: 'refused',
      };
    }
    if (isAuthoredPreview(editor)) {
      return { ok: false, reason: 'read-only', status: 'read-only' };
    }

    try {
      const targetEditor = createEditorViewRuntime(editor, {
        authored: { intent: 'propose' },
        ...(options.authorId !== undefined
          ? { authorId: options.authorId }
          : {}),
      });

      return { ok: true, targetEditor };
    } catch {
      return {
        ok: false,
        reason: 'authored-not-installed',
        status: 'refused',
      };
    }
  }

  return { ok: true, targetEditor: editor };
};

const rangesOverlap = (a: Range, b: Range): boolean => {
  const [aStart, aEnd] = RangeApi.edges(a);
  const [bStart, bEnd] = RangeApi.edges(b);

  return (
    PointApi.compare(aStart, bEnd) < 0 && PointApi.compare(bStart, aEnd) < 0
  );
};

const compareRangesReverse = (a: Range, b: Range): number => {
  const [aStart, aEnd] = RangeApi.edges(a);
  const [bStart, bEnd] = RangeApi.edges(b);

  return PointApi.compare(bStart, aStart) || PointApi.compare(bEnd, aEnd);
};

const comparePathsReverse = (a: readonly number[], b: readonly number[]) =>
  PathApi.compare([...b], [...a]);

/** Synchronously apply a single diagnostic action to an editor in one transaction with live target verification and proposing-mode support. */
export const applyDiagnosticAction = (
  editor: Editor,
  diagnosticOrId: Diagnostic | string,
  actionOrIndex?: DiagnosticAction | number | string,
  options?: ApplyDiagnosticActionOptions
): DiagnosticActionOutcome => {
  const diagId =
    typeof diagnosticOrId === 'string' ? diagnosticOrId : diagnosticOrId.id;
  const viewRes = resolveWriteEditor(editor, options);

  if (!viewRes.ok) {
    return Object.freeze({
      diagnosticId: diagId,
      reason: viewRes.reason,
      status: viewRes.status,
    });
  }

  const bridge = PLUGIN_BRIDGES.get(getEditorRuntimeOwner(editor));

  if (bridge) {
    return bridge.applyAction(
      viewRes.targetEditor,
      diagnosticOrId,
      actionOrIndex,
      options
    );
  }

  const diagnostic =
    typeof diagnosticOrId === 'string'
      ? options?.store?.get(diagnosticOrId)
      : diagnosticOrId;

  if (!diagnostic) {
    return Object.freeze({
      diagnosticId: diagId,
      reason: 'diagnostic-not-found',
      status: 'not-found',
    });
  }

  const action = selectDiagnosticAction(diagnostic, actionOrIndex);

  if (!action) {
    return Object.freeze({
      diagnosticId: diagnostic.id,
      reason: 'action-not-found',
      status: 'not-found',
    });
  }

  let outcome: DiagnosticActionOutcome | null = null;

  try {
    viewRes.targetEditor.update((tx) => {
      outcome = executeSingleDiagnosticActionInTx(
        viewRes.targetEditor,
        tx,
        diagnostic,
        action,
        {
          canWrite: options?.canWrite,
          history: options?.history,
          rollbackOnDecline: true,
          store: options?.store,
        }
      );
    });
  } catch (error) {
    if (error instanceof DiagnosticActionDeclinedSentinelError) {
      return Object.freeze({
        actionId: error.actionId,
        diagnosticId: error.diagnosticId,
        reason: 'declined',
        status: 'refused',
      });
    }

    return Object.freeze({
      actionId: action.id,
      diagnosticId: diagnostic.id,
      error: error instanceof Error ? error : new Error(String(error)),
      status: 'failed',
    });
  }

  return (
    outcome ??
    Object.freeze({
      actionId: action.id,
      diagnosticId: diagnostic.id,
      reason: 'no-op',
      status: 'refused',
    })
  );
};

/** Synchronously apply a batch of non-overlapping diagnostic actions in reverse document order inside one atomic editor transaction. */
export const applyDiagnosticActions = (
  editor: Editor,
  requests: readonly DiagnosticActionRequest[],
  options?: ApplyDiagnosticActionOptions
): DiagnosticBatchActionOutcome => {
  if (requests.length === 0) {
    return Object.freeze({
      appliedCount: 0,
      outcomes: Object.freeze([]),
      skippedCount: 0,
    });
  }

  const viewRes = resolveWriteEditor(editor, options);

  if (!viewRes.ok) {
    const outcomes = Object.freeze(
      requests.map((req) =>
        Object.freeze({
          diagnosticId: req.diagnosticId,
          reason: viewRes.reason,
          status: viewRes.status,
        })
      )
    );

    return Object.freeze({
      appliedCount: 0,
      outcomes,
      skippedCount: requests.length,
    });
  }

  const bridge = PLUGIN_BRIDGES.get(getEditorRuntimeOwner(editor));

  if (bridge) {
    return bridge.applyActions(viewRes.targetEditor, requests, options);
  }

  return executeDiagnosticBatchOnEditor(
    viewRes.targetEditor,
    requests,
    options
  );
};

export const executeDiagnosticBatchOnEditor = (
  targetEditor: Editor,
  requests: readonly DiagnosticActionRequest[],
  options?: ApplyDiagnosticActionOptions &
    Readonly<{
      allowDurableBlockId?: boolean;
      lookupDiagnostic?: (id: string) => Diagnostic | undefined;
    }>
): DiagnosticBatchActionOutcome => {
  const outcomes: DiagnosticActionOutcome[] = new Array(requests.length);
  const store = options?.store;
  const lookup = options?.lookupDiagnostic ?? ((id: string) => store?.get(id));

  type PlannedItem = Readonly<{
    action: DiagnosticAction;
    diagnostic: Diagnostic;
    index: number;
    resolved: ResolvedDiagnosticTarget;
  }>;

  const planned: PlannedItem[] = [];
  const acceptedRanges: Range[] = [];

  for (let index = 0; index < requests.length; index += 1) {
    const req = requests[index];
    const diagnostic = lookup(req.diagnosticId);

    if (!diagnostic) {
      outcomes[index] = Object.freeze({
        diagnosticId: req.diagnosticId,
        reason: 'diagnostic-not-found',
        status: 'not-found',
      });
      continue;
    }

    const action =
      req.action === undefined && diagnostic.target.kind === 'record'
        ? (diagnostic.actions.find(
            (candidate) => candidate.isPreferred === true
          ) ?? null)
        : selectDiagnosticAction(diagnostic, req.action);

    if (!action) {
      outcomes[index] = Object.freeze({
        diagnosticId: diagnostic.id,
        reason:
          req.action === undefined &&
          diagnostic.target.kind === 'record' &&
          diagnostic.actions.length > 0
            ? 'declined'
            : 'action-not-found',
        status:
          req.action === undefined &&
          diagnostic.target.kind === 'record' &&
          diagnostic.actions.length > 0
            ? 'refused'
            : 'not-found',
      });
      continue;
    }

    const resolved = resolveDiagnosticTarget(targetEditor.read, diagnostic);

    if (resolved.kind === 'orphaned') {
      outcomes[index] = Object.freeze({
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'orphaned',
        status: 'stale',
      });
      continue;
    }

    if (!resolved.verifiedLive) {
      outcomes[index] = Object.freeze({
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'relocated-unverified',
        status: 'refused',
      });
      continue;
    }

    if (resolved.kind === 'range') {
      if (
        acceptedRanges.some((range) => rangesOverlap(range, resolved.range))
      ) {
        outcomes[index] = Object.freeze({
          actionId: action.id,
          diagnosticId: diagnostic.id,
          reason: 'overlapping-batch-target',
          status: 'refused',
        });
        continue;
      }
      acceptedRanges.push(resolved.range);
    }

    planned.push({ action, diagnostic, index, resolved });
  }

  if (planned.length === 0) {
    return Object.freeze({
      appliedCount: 0,
      outcomes: Object.freeze(outcomes),
      skippedCount: requests.length,
    });
  }

  // Sort reverse document order so earlier offsets never shift during one transaction.
  planned.sort((a, b) => {
    if (a.resolved.kind === 'range' && b.resolved.kind === 'range') {
      return compareRangesReverse(a.resolved.range, b.resolved.range);
    }
    if (a.resolved.kind === 'node' && b.resolved.kind === 'node') {
      return comparePathsReverse(a.resolved.path, b.resolved.path);
    }
    if (a.resolved.kind === 'range') return -1;
    if (b.resolved.kind === 'range') return 1;

    return b.index - a.index;
  });

  let appliedCount = 0;

  try {
    targetEditor.update((tx) => {
      applyHistoryTag(tx, options?.history);
      for (const item of planned) {
        const res = executeSingleDiagnosticActionInTx(
          targetEditor,
          tx,
          item.diagnostic,
          item.action,
          {
            allowDurableBlockId: options?.allowDurableBlockId,
            canWrite: options?.canWrite,
            history: options?.history,
            placedRange:
              item.resolved.kind === 'range' ? item.resolved.range : undefined,
            rollbackOnDecline: true,
            store,
          }
        );

        outcomes[item.index] = res;
        if (res.status === 'applied') appliedCount += 1;
      }
    });
  } catch (error) {
    if (error instanceof DiagnosticActionDeclinedSentinelError) {
      for (const item of planned) {
        outcomes[item.index] = Object.freeze({
          actionId: item.action.id,
          diagnosticId: item.diagnostic.id,
          reason:
            item.diagnostic.id === error.diagnosticId ? 'declined' : 'no-op',
          status: 'refused',
        });
      }

      return Object.freeze({
        appliedCount: 0,
        outcomes: Object.freeze(outcomes),
        skippedCount: requests.length,
      });
    }

    for (const item of planned) {
      if (!outcomes[item.index] || outcomes[item.index].status === 'applied') {
        outcomes[item.index] = Object.freeze({
          actionId: item.action.id,
          diagnosticId: item.diagnostic.id,
          error: error instanceof Error ? error : new Error(String(error)),
          status: 'failed',
        });
      }
    }

    return Object.freeze({
      appliedCount: 0,
      outcomes: Object.freeze(outcomes),
      skippedCount: requests.length,
    });
  }

  return Object.freeze({
    appliedCount,
    outcomes: Object.freeze(outcomes),
    skippedCount: requests.length - appliedCount,
  });
};
