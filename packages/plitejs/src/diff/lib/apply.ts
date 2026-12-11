import type { EditorStateSchemaApi, Value } from '../..';
import {
  isAuthoredPreview,
  readAuthoredView,
} from '../../core/authored-runtime';
import {
  DocumentChange,
  getInternalDocumentChangeRecords,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
} from '../../core/change/tokens';
import { registerEditorDraftGuard } from '../../core/document-recorder';
import { isDocumentView } from '../../core/document-view-read';
import { getEditorRuntime } from '../../core/editor-runtime';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { uniquePropertiesOf } from '../../core/schema-compiler';
import {
  commitSharedRoomConditional,
  isBoundToSharedRoom,
  readSharedRoomCommitState,
  readSharedRoomHead,
  readSyncActorElementMint,
} from '../../core/shared-room';
import { readEditorSyncPolicy } from '../../core/sync-runtime';
import { runTrustedUpdate } from '../../core/transaction-runner';
import type { SpeculativeUpdate } from '../../core/update-policy';
import { getViewAuthor, isProposeOnlyView } from '../../editor-runtime-view';
import { isEditor } from '../../editor/is-editor';
import type { AnyEditor } from '../../interfaces/editor';
import {
  type ComparisonDocument,
  comparisonElementIdCoverage,
  createPreparedDiff,
  detachComparisonEnvelope,
  type DiffTarget,
  getPreparedDiffPayload,
  renewInsertedIds,
  validComparison,
} from './comparison-internal';
import {
  closeOverRequired,
  comparisonPlanOf,
  registerComparisonTextSections,
} from './comparison-plan';
import { textBlockSectionsBetween } from './comparison-text-sections';
import type {
  ApplyDiffResult,
  Comparison,
  PrepareDiffResult,
  PreparedDiff,
} from './comparison-types';

const stripUniquePropsFromNodes = (
  nodes: readonly JsonNode[],
  uniqueKeys: ReadonlySet<string>
): readonly JsonNode[] =>
  nodes.map((node) => {
    if (!isElementNode(node)) return node;

    const children = stripUniquePropsFromNodes(node.children, uniqueKeys);
    let stripped = false;
    const next: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(node)) {
      if (key === 'children') continue;
      if (uniqueKeys.has(key)) {
        stripped = true;
        continue;
      }
      next[key] = value;
    }

    if (!stripped && children === node.children) return node;
    next.children = children;

    return next as JsonNode;
  });

const stripUniqueProps = (
  document: JsonEditorValue,
  uniqueKeys: ReadonlySet<string>
): JsonEditorValue => {
  if (uniqueKeys.size === 0) return document;

  const { roots } = document;

  return {
    children: stripUniquePropsFromNodes(document.children, uniqueKeys),
    ...(roots
      ? {
          roots: Object.fromEntries(
            Object.entries(roots).map(([root, nodes]) => [
              root,
              stripUniquePropsFromNodes(nodes, uniqueKeys),
            ])
          ),
        }
      : {}),
  };
};

const documentContentOf = (value: JsonEditorValue): JsonEditorValue => ({
  children: value.children,
  ...(value.roots ? { roots: value.roots } : {}),
});

const REWRITTEN_REFUSAL = new Error('diff-rewritten');

/**
 * Compile a validated comparison or `requiredChangeIds`-closed subset into an
 * opaque `PreparedDiff` ready for direct application via `applyDiff`.
 */
export function prepareDiff<V extends Value>(
  input: Readonly<{
    comparison: Comparison<V>;
    editor?: DiffTarget<V>;
    groupIds?: readonly string[];
    schema: EditorStateSchemaApi<V>;
  }>
): PrepareDiffResult<V> {
  const { comparison } = input;
  const roomHead =
    input.editor && isEditor(input.editor)
      ? (readSharedRoomHead(input.editor) ?? undefined)
      : undefined;
  const schema: EditorStateSchemaApi<V> = input.schema;

  if (!validComparison(comparison)) {
    return { kind: 'blocked', reason: 'comparison' };
  }
  if (!jsonEqual(schema.identity(), comparison.before.schema)) {
    return { kind: 'blocked', reason: 'schema' };
  }
  if (getInternalDocumentChangeRecords(comparison.change).size > 0) {
    return { kind: 'blocked', reason: 'comparison' };
  }
  if (
    comparisonElementIdCoverage(comparison.before.document) !== 'all' ||
    comparisonElementIdCoverage(comparison.after.document) !== 'all'
  ) {
    return { kind: 'blocked', reason: 'identity' };
  }

  registerComparisonTextSections(textBlockSectionsBetween);
  const plan = comparisonPlanOf(comparison, schema);

  if (plan === null) {
    return { kind: 'blocked', reason: 'comparison' };
  }

  const groups = new Map(comparison.changes.map((group) => [group.id, group]));
  const requested = input.groupIds ?? [...groups.keys()];

  if (
    new Set(requested).size !== requested.length ||
    requested.some((id) => !groups.has(id))
  ) {
    return { kind: 'blocked', reason: 'selection' };
  }

  const selected = closeOverRequired([...groups.values()], requested);

  if ([...selected].some((id) => !groups.has(id))) {
    return { kind: 'blocked', reason: 'comparison' };
  }

  const selectedIds = [...groups.keys()].filter((id) => selected.has(id));
  const all = selectedIds.length === groups.size;

  if (
    !all &&
    (comparison.diagnostics.some(({ code }) => code === 'ambiguous') ||
      !plan.partitioned)
  ) {
    return { kind: 'blocked', reason: 'ambiguous-selection' };
  }

  try {
    schema.assertDocument(comparison.before.document);
    schema.assertDocument(comparison.after.document);
  } catch {
    return { kind: 'blocked', reason: 'schema' };
  }

  if (selectedIds.length === 0 || comparison.change.empty) {
    const diff = createPreparedDiff({
      after: comparison.before.document,
      before: comparison.before,
      change: DocumentChange.empty,
      ...(roomHead ? { roomHead } : {}),
    });

    return { diff, kind: 'ready' };
  }

  let change: DocumentChange;
  let target: ComparisonDocument<V>;

  try {
    change = plan.select(all ? 'all' : selected);
    const next = change.empty
      ? comparison.before.document
      : change.apply(comparison.before.document);

    schema.assertDocument(next);
    target = {
      children: next.children,
      ...(next.roots ? { roots: next.roots } : {}),
    };
  } catch {
    return { kind: 'blocked', reason: 'selection' };
  }

  const diff = createPreparedDiff({
    after: target,
    before: comparison.before,
    change,
    ...(roomHead ? { roomHead } : {}),
  });

  return { diff, kind: 'ready' };
}

/**
 * Apply a checked `PreparedDiff` directly to a live editor without suggestion
 * marks, verifying exact baseline, reminting introduced element IDs, and
 * isolating the commit into one Undo step when history is installed.
 */
export function applyDiff<V extends Value>(
  input: Readonly<{
    diff: PreparedDiff<V>;
    editor: DiffTarget<V>;
  }>
): Promise<ApplyDiffResult> {
  if (!isEditor(input.editor)) {
    return Promise.reject(new TypeError('applyDiff requires a live editor.'));
  }

  const payload = getPreparedDiffPayload(input.diff);

  if (!payload) {
    return Promise.resolve({ kind: 'blocked', reason: 'invalid-diff' });
  }

  const liveEditor = input.editor as unknown as AnyEditor;
  const bound = isBoundToSharedRoom(liveEditor);
  const roomState = bound ? readSharedRoomCommitState(liveEditor) : null;

  if (bound && roomState?.kind !== 'ready') {
    return Promise.resolve({ kind: 'blocked', reason: 'room-unavailable' });
  }

  const syncPolicy = bound
    ? readEditorSyncPolicy(liveEditor, getViewAuthor(liveEditor))
    : undefined;

  if (
    liveEditor.read.view.isReadOnly() ||
    isDocumentView(liveEditor) ||
    isAuthoredPreview(liveEditor) ||
    isProposeOnlyView(liveEditor) ||
    readAuthoredView(liveEditor)?.intent === 'propose' ||
    (syncPolicy !== undefined && syncPolicy.access !== 'edit')
  ) {
    return Promise.resolve({ kind: 'blocked', reason: 'write-policy' });
  }

  if (!jsonEqual(liveEditor.read.schema.identity(), payload.before.schema)) {
    return Promise.resolve({ kind: 'stale', reason: 'schema' });
  }

  const current = liveEditor.read.value();
  const liveDocument = documentContentOf(current);

  if (!jsonEqual(liveDocument, payload.before.document)) {
    return Promise.resolve({ kind: 'stale', reason: 'document' });
  }

  if (payload.before.envelopeFingerprint !== null) {
    if (
      detachComparisonEnvelope(current) !== payload.before.envelopeFingerprint
    ) {
      return Promise.resolve({ kind: 'stale', reason: 'envelope' });
    }
  } else if (
    current.records !== undefined &&
    Object.keys(current.records).length > 0
  ) {
    return Promise.resolve({ kind: 'stale', reason: 'envelope' });
  }

  if (payload.change.empty) {
    return Promise.resolve({ kind: 'unchanged' });
  }

  const viewAuthor = getViewAuthor(liveEditor);
  const actorMint =
    viewAuthor === undefined
      ? null
      : readSyncActorElementMint(liveEditor, viewAuthor);
  const reminted = renewInsertedIds(
    liveEditor,
    payload.before.document,
    payload.change,
    actorMint ? () => actorMint.next() : undefined
  );
  const expected = documentContentOf(reminted.apply(payload.before.document));
  const compiled = getCompiledEditorSchema(liveEditor);
  const uniqueKeys = new Set(
    [...uniquePropertiesOf(compiled).keys()].filter((key) => key !== 'id')
  );
  const expectedNormalized = stripUniqueProps(expected, uniqueKeys);
  const guard = (written: JsonEditorValue) => {
    const writtenNormalized = stripUniqueProps(
      documentContentOf(written),
      uniqueKeys
    );

    if (!jsonEqual(writtenNormalized, expectedNormalized)) {
      throw REWRITTEN_REFUSAL;
    }
  };

  if (bound && roomState?.kind === 'ready') {
    if (roomState.unsent > 0) {
      return Promise.resolve({ kind: 'stale', reason: 'room-head' });
    }

    let targetHead = payload.roomHead;

    if (targetHead) {
      if (
        targetHead.epoch !== roomState.head.epoch ||
        targetHead.version !== roomState.head.version
      ) {
        return Promise.resolve({ kind: 'stale', reason: 'room-head' });
      }
    } else {
      const confirmed = roomState.confirmedDocument;
      const confirmedContent = documentContentOf(confirmed);
      const confirmedEnvelopeMatches =
        payload.before.envelopeFingerprint !== null
          ? detachComparisonEnvelope(confirmed) ===
            payload.before.envelopeFingerprint
          : confirmed.records === undefined ||
            Object.keys(confirmed.records).length === 0;

      if (
        !jsonEqual(confirmedContent, payload.before.document) ||
        !confirmedEnvelopeMatches
      ) {
        return Promise.resolve({ kind: 'stale', reason: 'room-head' });
      }
      targetHead = roomState.head;
    }

    let rewritten = false;

    try {
      const allowed = liveEditor.can(() => {
        runTrustedUpdate(liveEditor, (rawTx) => {
          registerEditorDraftGuard(
            liveEditor,
            (written) => {
              const writtenNormalized = stripUniqueProps(
                documentContentOf(written),
                uniqueKeys
              );

              if (!jsonEqual(writtenNormalized, expectedNormalized)) {
                rewritten = true;
                throw REWRITTEN_REFUSAL;
              }
            },
            'recorded',
            'transaction'
          );
          rawTx.changes.apply(reminted);
        });
      });

      if (!allowed) {
        return Promise.resolve({
          kind: 'blocked',
          reason: rewritten ? 'rewritten' : 'write-policy',
        });
      }
    } catch (error) {
      if (error === REWRITTEN_REFUSAL) {
        return Promise.resolve({ kind: 'blocked', reason: 'rewritten' });
      }

      return Promise.resolve({ kind: 'blocked', reason: 'write-policy' });
    }

    return commitSharedRoomConditional(liveEditor, {
      change: reminted,
      expectedHead: targetHead,
      view: liveEditor,
    });
  }

  const trial: SpeculativeUpdate = { committed: false };

  try {
    getEditorRuntime(liveEditor).update(
      (tx) => {
        registerEditorDraftGuard(liveEditor, guard, 'recorded', 'transaction');
        tx.changes.apply(reminted);
      },
      {
        skipCorrections: true,
        speculative: trial,
        tags: ['history-isolate'],
      }
    );
  } catch (error) {
    if (error === REWRITTEN_REFUSAL) {
      return Promise.resolve({ kind: 'blocked', reason: 'rewritten' });
    }
    if (trial.committed) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }

    return Promise.resolve({ kind: 'blocked', reason: 'rewritten' });
  }

  if (trial.committed) {
    return Promise.resolve({ kind: 'applied' });
  }
  if (
    typeof trial.refusal === 'object' &&
    trial.refusal !== null &&
    (trial.refusal as { reason?: unknown }).reason === 'write-policy'
  ) {
    return Promise.resolve({ kind: 'blocked', reason: 'write-policy' });
  }

  return Promise.resolve({ kind: 'blocked', reason: 'rewritten' });
}
