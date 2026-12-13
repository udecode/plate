import type {
  AnyEditor as Editor,
  EditorCanTransaction,
  EditorDocumentValue,
  EditorSnapshot,
  RootKey,
  Selection,
  Value,
} from '../interfaces/editor';
import { EditorLensError } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { readDocumentRootChildren } from '../internal/root-location';
import { clearStagedAnchorHistory } from './anchor-state';
import { valueRoot, valueRootIndex } from './change/document-change';
import type { JsonEditorValue } from './change/tokens';
import { cloneValue } from './clone';
import { createEditorCommit } from './commit';
import { buildCommonCommitFields } from './commit-observers';
import { ContentSlice } from './content-slice';
import { endEditorTransactionDraftGuards } from './document-recorder';
import { isDocumentView } from './document-view-read';
import { assertEditorNotDestroyed } from './editor-lifetime';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
  getRuntimeUpdateView,
  type InternalEditorCanOptions,
} from './editor-runtime';
import type { InternalEditorSchemaApi } from './editor-schema';
import { keepElementIds } from './element-id';
import { TransferRefusalError } from './landing';
import {
  assertSynchronousTransactionAuthorResult,
  getActiveDocumentChangeBuilder,
  getOwnerStore,
  rootsOfValue,
  type TransactionDraft,
  type TransactionSnapshot,
} from './owner-store';
import {
  assertPluginPublicationInactive,
  getCompiledEditorSchema,
} from './plugin-registry';
import { getChangeValue } from './projection-index';
import { MAIN_ROOT_KEY } from './public-root';
import { deriveValue, getValueRecords } from './record-store';
import { runEditorCommitChecks } from './recorded-draft';
import { EditorReadOnlyError, EditorRefusalError } from './refusal';
import { EditorSchemaValidationError } from './schema-validation';
import { snapshotIndexOf } from './snapshot-index';
import { getSelectionOnlySnapshot } from './state-snapshots';
import {
  createEditorUpdateDraftContext,
  decrementEditorTransactionDepth,
  enforceAndVerifyBeforeCommit,
  finalizeTransactionDraftCorrections,
  hasTransactionNetChanges,
  incrementEditorTransactionDepth,
  reconcileSpeculativeCaret,
  requireCommittedTransactionSnapshot,
  resolveCommitMainContext,
  rollbackRuntimeIndexes,
  runCommitPreserveRemoteGuard,
} from './transaction-commit-phases';
import { withDraftIsolation } from './transaction-draft';
import {
  createTransactionSpec,
  disposeTransactionSpecContext,
} from './transaction-spec';
import { applyDocumentChangeStep } from './transaction-step';
import { getEditorViewState } from './view-state';

const isEditorCanRefusal = (error: unknown): boolean =>
  error instanceof EditorRefusalError ||
  error instanceof EditorSchemaValidationError ||
  error instanceof TransferRefusalError ||
  error instanceof EditorReadOnlyError ||
  error instanceof EditorLensError;

const createDryRunRootSnapshot = (
  owner: Editor,
  afterValue: EditorDocumentValue,
  snapshot: TransactionSnapshot,
  draftContext: TransactionDraft,
  beforeSnapshot: EditorSnapshot,
  mainRootChanged: boolean
): EditorSnapshot => {
  if (!mainRootChanged) {
    return getSelectionOnlySnapshot(
      owner,
      beforeSnapshot,
      snapshot.previousVersion + 1
    );
  }

  const selection =
    draftContext.caret.root === MAIN_ROOT_KEY
      ? cloneValue(draftContext.caret.selection)
      : null;
  const afterRoot = valueRootIndex(afterValue, MAIN_ROOT_KEY);
  let cachedIndex = snapshot.rootIndexes.get(MAIN_ROOT_KEY);
  const nextSnapshot: Record<string, unknown> = {
    selection,
    version: snapshot.previousVersion + 1,
  };

  Object.defineProperty(nextSnapshot, 'children', {
    enumerable: true,
    get: () => afterValue.children,
  });
  Object.defineProperty(nextSnapshot, 'index', {
    enumerable: true,
    get: () => (cachedIndex ??= snapshotIndexOf(owner, afterRoot.nodes)),
  });

  return Object.freeze(nextSnapshot) as unknown as EditorSnapshot;
};

const buildDryRunCommit = (
  owner: Editor,
  snapshot: TransactionSnapshot & { previousSnapshot: EditorSnapshot },
  draftContext: TransactionDraft
) => {
  const draftValue = snapshot.builder.value as EditorDocumentValue;
  const draftRoots = rootsOfValue(draftValue);
  const beforeValue = Object.freeze(
    getChangeValue(snapshot.roots, snapshot.records)
  ) as EditorDocumentValue;
  const afterValue = Object.freeze(
    getChangeValue(draftRoots, getValueRecords(draftValue))
  ) as EditorDocumentValue;
  const canonicalChanges = snapshot.activeChange.change;
  const { beforeSnapshot, mainRootChanged } = resolveCommitMainContext(
    owner,
    snapshot,
    canonicalChanges
  );
  const afterSnapshot = createDryRunRootSnapshot(
    owner,
    afterValue,
    snapshot,
    draftContext,
    beforeSnapshot,
    mainRootChanged
  );
  const schema = getCompiledEditorSchema(owner);
  const commit = createEditorCommit(
    {
      ...buildCommonCommitFields(
        owner,
        snapshot,
        draftContext,
        beforeSnapshot,
        afterSnapshot,
        beforeValue,
        afterValue,
        canonicalChanges
      ),
      configurationChanged: false,
      groupingIntent: null,
      schemas: {
        after: schema,
        before: schema,
      },
    },
    {
      previousVersion: snapshot.previousVersion,
      startedAt: 0,
      version: snapshot.previousVersion + 1,
    }
  );

  return {
    afterValue,
    beforeValue,
    canonicalChanges,
    commit,
  };
};

export const runEditorCan = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  fn: (transaction: EditorCanTransaction<V, TPlugins>) => boolean | void,
  options: InternalEditorCanOptions = {}
): boolean => {
  const owner = getEditorRuntimeOwner(editor);

  assertEditorNotDestroyed(owner);
  assertPluginPublicationInactive(owner);

  if (isDocumentView(editor) || getEditorViewState(editor, 'readOnly')) {
    return false;
  }

  const store = getOwnerStore(owner);
  const targetRoot = options.root ?? MAIN_ROOT_KEY;

  return withDraftIsolation(
    owner,
    { root: targetRoot, tags: options.tags },
    () => {
      const draftContext = createEditorUpdateDraftContext(
        owner,
        options.placement ?? null,
        { dryRun: true }
      );
      const snapshot = requireCommittedTransactionSnapshot(
        draftContext.snapshot
      );

      if (options.skipCorrections) {
        snapshot.skipCorrections = true;
      }
      if (options.origin !== undefined) {
        snapshot.origin = options.origin;
      }

      incrementEditorTransactionDepth(owner, 0);

      try {
        const tx = getRuntimeUpdateView(
          owner
        ) as unknown as EditorCanTransaction<V, TPlugins>;
        const answer = fn(tx);

        assertSynchronousTransactionAuthorResult(answer);
        if (answer === false) {
          return false;
        }

        finalizeTransactionDraftCorrections(
          owner,
          store,
          snapshot,
          draftContext
        );
        snapshot.token.active = false;
        enforceAndVerifyBeforeCommit(
          owner,
          store,
          snapshot,
          draftContext,
          false
        );
        reconcileSpeculativeCaret(owner, snapshot, draftContext, true);

        const changed =
          draftContext.changed && hasTransactionNetChanges(owner, snapshot);

        if (answer !== true && !changed) {
          return false;
        }

        const admissionChecks = [...(store.admissionChecks ?? [])];
        const compiledSchema = getCompiledEditorSchema(owner);

        if (
          admissionChecks.length > 0 ||
          Boolean(compiledSchema?.closedLocalWrites)
        ) {
          store.draft.preparingCommit = true;
          try {
            const { afterValue, beforeValue, canonicalChanges, commit } =
              buildDryRunCommit(owner, snapshot, draftContext);
            runCommitPreserveRemoteGuard(
              owner,
              compiledSchema,
              snapshot,
              beforeValue,
              afterValue,
              canonicalChanges
            );
            if (admissionChecks.length > 0) {
              runEditorCommitChecks(
                admissionChecks,
                [],
                {
                  after: afterValue,
                  before: beforeValue,
                  change: canonicalChanges,
                  commit,
                  effects: snapshot.effects,
                  replace: snapshot.reason === 'replace',
                  schema: getEditorSchema(owner).identity(),
                },
                false
              );
            }
          } finally {
            store.draft.preparingCommit = false;
          }
        }

        return true;
      } catch (error) {
        if (isEditorCanRefusal(error)) {
          if (error instanceof EditorRefusalError) {
            options.onRefusal?.(error.refusal);
          }

          return false;
        }
        throw error;
      } finally {
        endEditorTransactionDraftGuards(owner);
        decrementEditorTransactionDepth(owner);
        clearStagedAnchorHistory(owner);
        rollbackRuntimeIndexes(snapshot);
        disposeTransactionSpecContext(owner, draftContext);
      }
    }
  );
};

export const createRootFitTransactionSpec = (
  editor: Editor,
  root: RootKey,
  content: readonly Descendant[],
  selection?: NonNullable<Selection>
) => {
  const [kept] = keepElementIds(editor, [
    [valueRoot(getActiveDocumentChangeBuilder(editor).value, root), content],
  ]);
  const input = ContentSlice.closed(kept);
  let applicable = false;
  const spec = createTransactionSpec(editor, () => {
    applicable = getEditorSchema(editor).fit(input, {
      apply: (step, mappedSelection) => {
        applyDocumentChangeStep(
          editor,
          step,
          mappedSelection ? { selection: { root, value: mappedSelection } } : {}
        );
      },
      builder: getActiveDocumentChangeBuilder(editor),
      target: {
        kind: 'root',
        root,
        ...(selection ? { selection } : {}),
      },
    });
  });

  if (!applicable) {
    const current = getActiveDocumentChangeBuilder(editor)
      .value as EditorDocumentValue;
    const candidate = deriveValue<JsonEditorValue>(
      current,
      root === MAIN_ROOT_KEY
        ? { children: input.content }
        : { roots: { ...current.roots, [root]: input.content } }
    );

    const schema: InternalEditorSchemaApi = getEditorSchema(editor);

    schema.assertDocument(candidate);
    return createTransactionSpec(editor, () => {
      const builder = getActiveDocumentChangeBuilder(editor);
      const currentRoot =
        readDocumentRootChildren(builder.value as EditorDocumentValue, root) ??
        [];
      const step = builder.replaceChildren(
        root,
        [],
        0,
        currentRoot.length,
        input.content
      );

      applyDocumentChangeStep(
        editor,
        step,
        selection ? { selection: { root, value: selection } } : {}
      );
    });
  }

  return spec;
};
