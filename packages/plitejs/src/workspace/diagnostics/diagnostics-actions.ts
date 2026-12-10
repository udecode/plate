import {
  hasAuthoredRuntime,
  isAuthoredPreview,
} from '../../core/authored-runtime';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import {
  executeDiagnosticBatchOnEditor,
  type DiagnosticActionOutcome,
  type DiagnosticActionRequest,
  type DiagnosticActionWriteGuard,
  type DiagnosticStore,
} from '../../diagnostics/internal-bridge';
import { createEditorViewRuntime } from '../../editor-runtime-view';
import type { Editor } from '../../index';
import type { StagedDoc } from '../history/branch-types';
import { createWorkspaceBranch } from '../history/workspace-branch';
import type { DocId, Workspace } from '../types';
import { parseDocId, parseDocUrl } from '../url';
import { getWorkspaceHost } from '../workspace-host';

/** Options controlling atomicity, author attribution, write guards, and proposing intent for multi-document diagnostic quick-fix batches. */
export type ApplyWorkspaceDiagnosticActionsOptions = Readonly<{
  atomic?: boolean;
  authorId?: string;
  canWrite?: DiagnosticActionWriteGuard;
  intent?: 'edit' | 'propose';
}>;

/** Aggregated commit status and per-action outcomes returned by `applyWorkspaceDiagnosticActions`. */
export type WorkspaceDiagnosticBatchOutcome = Readonly<{
  appliedCount: number;
  committed: boolean;
  outcomes: ReadonlyArray<
    DiagnosticActionOutcome & Readonly<{ docId?: DocId }>
  >;
  skippedCount: number;
}>;

const normalizeDocId = (idOrUrl: string): DocId | null => {
  const parsed = parseDocUrl(idOrUrl);

  return parsed ? parsed.id : parseDocId(idOrUrl);
};

/** Apply diagnostic actions across one or more workspace documents atomically via a `WorkspaceBranch` (including `intent: 'propose'`). */
export const applyWorkspaceDiagnosticActions = async <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  store: DiagnosticStore,
  requests: readonly DiagnosticActionRequest[],
  options: ApplyWorkspaceDiagnosticActionsOptions = {}
): Promise<WorkspaceDiagnosticBatchOutcome> => {
  if (requests.length === 0) {
    return Object.freeze({
      appliedCount: 0,
      committed: true,
      outcomes: Object.freeze([]),
      skippedCount: 0,
    });
  }

  const atomic = options.atomic !== false;
  const outcomes = new Array<
    DiagnosticActionOutcome & Readonly<{ docId?: DocId }>
  >(requests.length);
  const byDoc = new Map<
    DocId,
    Array<Readonly<{ index: number; request: DiagnosticActionRequest }>>
  >();

  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index];
    const diag = store.get(request.diagnosticId);

    if (!diag) {
      outcomes[index] = Object.freeze({
        diagnosticId: request.diagnosticId,
        reason: 'diagnostic-not-found',
        status: 'not-found',
      });
      continue;
    }

    const docId = normalizeDocId(diag.docId);

    if (!docId) {
      outcomes[index] = Object.freeze({
        diagnosticId: request.diagnosticId,
        reason: 'orphaned',
        status: 'stale',
      });
      continue;
    }

    let list = byDoc.get(docId);

    if (!list) {
      list = [];
      byDoc.set(docId, list);
    }
    list.push({ index, request });
  }

  if (byDoc.size === 0) {
    return Object.freeze({
      appliedCount: 0,
      committed: true,
      outcomes: Object.freeze(outcomes),
      skippedCount: requests.length,
    });
  }

  const host = getWorkspaceHost(workspace);
  const startGrantGen = host?.getGrantGeneration();
  const isGrantChanged = (): boolean =>
    startGrantGen !== undefined && host?.getGrantGeneration() !== startGrantGen;
  const failGrantChanged = (): WorkspaceDiagnosticBatchOutcome => {
    branch.destroy();
    for (let i = 0; i < requests.length; i += 1) {
      if (!outcomes[i]) {
        outcomes[i] = Object.freeze({
          diagnosticId: requests[i].diagnosticId,
          reason: 'write-denied',
          status: 'refused',
        });
      }
    }

    return Object.freeze({
      appliedCount: 0,
      committed: false,
      outcomes: Object.freeze(outcomes),
      skippedCount: requests.length,
    });
  };

  const branch = createWorkspaceBranch(workspace);
  let stagedAppliedCount = 0;

  try {
    for (const [docId, docRequests] of byDoc.entries()) {
      if (isGrantChanged()) {
        return failGrantChanged();
      }
      let stagedDoc: StagedDoc<TEditor>;

      try {
        stagedDoc = await branch.open(docId);
      } catch {
        for (const item of docRequests) {
          outcomes[item.index] = Object.freeze({
            diagnosticId: item.request.diagnosticId,
            docId,
            reason: 'orphaned',
            status: 'stale',
          });
        }
        if (atomic) {
          branch.destroy();

          return Object.freeze({
            appliedCount: 0,
            committed: false,
            outcomes: Object.freeze(outcomes),
            skippedCount: requests.length,
          });
        }
        continue;
      }

      if (isGrantChanged()) {
        return failGrantChanged();
      }

      const stagedEditor = stagedDoc as unknown as Editor;
      const handleLens = host?.getHandleLens(docId);

      if (
        options.intent === 'propose' &&
        (!hasAuthoredRuntime(stagedEditor) || isAuthoredPreview(stagedEditor))
      ) {
        for (const item of docRequests) {
          outcomes[item.index] = Object.freeze({
            diagnosticId: item.request.diagnosticId,
            docId,
            reason: hasAuthoredRuntime(stagedEditor)
              ? 'read-only'
              : 'authored-not-installed',
            status: hasAuthoredRuntime(stagedEditor) ? 'read-only' : 'refused',
          });
        }
        if (atomic) {
          branch.destroy();

          return Object.freeze({
            appliedCount: 0,
            committed: false,
            outcomes: Object.freeze(outcomes),
            skippedCount: requests.length,
          });
        }
        continue;
      }

      const writeTarget =
        handleLens !== undefined || options.intent === 'propose'
          ? createEditorViewRuntime(stagedEditor, {
              ...(options.intent === 'propose'
                ? { authored: { intent: 'propose' } }
                : {}),
              ...(options.authorId !== undefined
                ? { authorId: options.authorId }
                : {}),
              ...(handleLens !== undefined ? { lens: handleLens } : {}),
            })
          : stagedEditor;

      if (writeTarget.read.view.isReadOnly()) {
        for (const item of docRequests) {
          outcomes[item.index] = Object.freeze({
            diagnosticId: item.request.diagnosticId,
            docId,
            reason: 'read-only',
            status: 'read-only',
          });
        }
        if (atomic) {
          branch.destroy();

          return Object.freeze({
            appliedCount: 0,
            committed: false,
            outcomes: Object.freeze(outcomes),
            skippedCount: requests.length,
          });
        }
        continue;
      }

      const batchResult = executeDiagnosticBatchOnEditor(
        writeTarget,
        docRequests.map((item) => item.request),
        {
          allowDurableBlockId: true,
          canWrite: options.canWrite,
          store,
        }
      );

      for (let i = 0; i < docRequests.length; i += 1) {
        const res = batchResult.outcomes[i];

        outcomes[docRequests[i].index] = Object.freeze({ ...res, docId });
      }
      stagedAppliedCount += batchResult.appliedCount;
    }

    if (stagedAppliedCount === 0) {
      branch.destroy();

      return Object.freeze({
        appliedCount: 0,
        committed: true,
        outcomes: Object.freeze(outcomes),
        skippedCount: requests.length,
      });
    }

    if (isGrantChanged()) {
      return failGrantChanged();
    }

    const mergeResult = branch.merge(
      options.authorId !== undefined ? { author: options.authorId } : undefined
    );

    if (mergeResult.status !== 'merged') {
      branch.destroy();

      return Object.freeze({
        appliedCount: 0,
        committed: false,
        outcomes: Object.freeze(outcomes),
        skippedCount: requests.length,
      });
    }

    return Object.freeze({
      appliedCount: stagedAppliedCount,
      committed: true,
      outcomes: Object.freeze(outcomes),
      skippedCount: requests.length - stagedAppliedCount,
    });
  } catch {
    branch.destroy();

    return Object.freeze({
      appliedCount: 0,
      committed: false,
      outcomes: Object.freeze(outcomes),
      skippedCount: requests.length,
    });
  }
};
