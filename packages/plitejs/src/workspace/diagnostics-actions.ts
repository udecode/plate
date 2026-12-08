import {
  hasAuthoredRuntime,
  isAuthoredPreview,
} from '../core/authored-runtime';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import {
  executeDiagnosticBatchOnEditor,
  type DiagnosticActionOutcome,
  type DiagnosticActionRequest,
  type DiagnosticActionWriteGuard,
  type DiagnosticStore,
} from '../diagnostics/internal-bridge';
import { createEditorViewRuntime } from '../editor-runtime-view';
import type { Editor } from '../index';
import type { DocId, StagedDoc, Workspace } from './types';
import { parseDocId, parseDocUrl } from './url';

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

  const branch = workspace.branch();
  let stagedAppliedCount = 0;

  try {
    for (const [docId, docRequests] of byDoc.entries()) {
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

      const stagedEditor = stagedDoc as unknown as Editor;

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
        options.intent === 'propose'
          ? createEditorViewRuntime(stagedEditor, {
              authored: { intent: 'propose' },
              ...(options.authorId !== undefined
                ? { authorId: options.authorId }
                : {}),
            })
          : stagedEditor;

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
