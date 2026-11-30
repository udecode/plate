import type { Editor, EditorStateSchemaApi, Value } from '../..';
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
import { isBoundToSharedRoom } from '../../core/shared-room';
import type { SpeculativeUpdate } from '../../core/update-policy';
import { isProposeOnlyView } from '../../editor-runtime-view';
import { isEditor } from '../../editor/is-editor';
import type { AnyEditor } from '../../interfaces/editor';
import {
  type ComparisonDocument,
  comparisonElementIdCoverage,
  detachComparisonEnvelope,
  renewInsertedIds,
  validComparison,
} from './comparison-internal';
import { closeOverRequired, comparisonPlanOf } from './comparison-plan';
import type {
  ApplyDiffResult,
  Comparison,
  ComparisonSnapshot,
  PrepareDiffResult,
  PreparedDiff,
} from './comparison-types';

type PreparedDiffPayload<V extends Value = Value> = Readonly<{
  after: ComparisonDocument<V>;
  before: ComparisonSnapshot<V>;
  change: DocumentChange;
}>;

type DiffTarget<V extends Value> = Readonly<{
  id: string;
  read: Pick<Editor<V>['read'], 'schema' | 'value'>;
}>;

const PREPARED_DIFFS = new WeakMap<object, PreparedDiffPayload>();

const createPreparedDiff = <V extends Value>(
  payload: PreparedDiffPayload<V>
): PreparedDiff<V> => {
  const diff = Object.freeze({
    after: payload.after,
    before: payload.before,
  }) as PreparedDiff<V>;

  PREPARED_DIFFS.set(diff, payload);

  return diff;
};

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

  const payload = PREPARED_DIFFS.get(input.diff);

  if (!payload) {
    return Promise.resolve({ kind: 'blocked', reason: 'invalid-diff' });
  }

  const liveEditor = input.editor as unknown as AnyEditor;

  if (
    liveEditor.read.view.isReadOnly() ||
    isDocumentView(liveEditor) ||
    isAuthoredPreview(liveEditor) ||
    isProposeOnlyView(liveEditor) ||
    readAuthoredView(liveEditor)?.intent === 'propose'
  ) {
    return Promise.resolve({ kind: 'blocked', reason: 'write-policy' });
  }

  if (isBoundToSharedRoom(liveEditor)) {
    return Promise.resolve({ kind: 'blocked', reason: 'room-unavailable' });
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

  const reminted = renewInsertedIds(
    liveEditor,
    payload.before.document,
    payload.change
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
