import { node as getNode } from '../editor/node';
import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  PersistedDocument,
  PersistedSelection,
  RootKey,
  Selection,
  SnapshotInput,
  Value,
  ValueReplaceOptions,
} from '../interfaces/editor';
import { type Descendant, NodeApi } from '../interfaces/node';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type EditorSelection, SelectionApi } from '../interfaces/selection';
import { readNamedRootChildren } from '../internal/root-location';
import { hydrateKernelIfRegistered } from '../kernel/editor-kernel';
import {
  assertDocumentRootKey,
  createInternalDocumentChange,
  createRegisterDocumentChange,
} from './change/document-change';
import { DocumentIndex } from './change/document-index';
import { isRecord } from './change/json';
import { RootChange } from './change/root-change';
import type { JsonNode } from './change/tokens';
import {
  assertRecordMetaSet,
  omitUndeclaredRecordSets,
  parseRecordMetaKey,
  readRecordMeta,
  recordMetaKey,
} from './change/v4/record-steps';
import { V4_REGISTER_SET } from './change/v4/types';
import { cloneFrozen } from './clone';
import {
  admitEditorDocument,
  editorDocumentAdmission,
} from './document-admission';
import {
  EDITOR_DOCUMENT_FIELDS,
  EDITOR_SNAPSHOT_FIELDS,
  type EditorDocumentShapeIssue,
  getEditorDocumentShapeIssueMessage,
  isEnvelopeInput,
  readDocumentRecord,
  readPersistedEnvelope,
  rejectEditorRecord,
} from './document-shape';
import {
  getCurrentSelection,
  initializeEditorSchemaSelection,
  mapSelectionRoot,
  setCurrentSelection,
  withEditorRootChildren,
  withEditorUpdateRootScope,
} from './draft-selection';
import { createRootFitTransactionSpec } from './editor-can';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
  getRuntimeActiveUpdateView,
} from './editor-runtime';
import type { InternalEditorSchemaApi } from './editor-schema';
import { keepElementIds, loadElementIds } from './element-id';
import {
  bumpMutationVersion,
  documentRecordsReplacement,
  documentReplacement,
  getActiveDocumentChangeBuilder,
  getActiveUpdateRoot,
  getDocumentState,
  getEditorDocumentRecords,
  getOwnerStore,
  getTransactionSnapshot,
  markTransactionChanged,
  peekOwnerStore,
  stateFieldValuesEqual,
} from './owner-store';
import {
  assertCompatiblePostFitAdmission,
  assertNoDroppedInputRecords,
  type CompatibleSchemaMismatch,
} from './persisted-compat';
import {
  assertSharedStateRecordSet,
  parseSharedStateRegisterEntry,
} from './persisted-document';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY, toPublicRoot } from './public-root';
import {
  collectValueRecords,
  deriveValue,
  EMPTY_RECORD_STORE,
  getRecordSetVersion,
  getValueRecords,
  hasRecord,
  hasValueRecords,
  readRecord,
  recordOpsBetween,
  recordSetIds,
  withValueRecords,
} from './record-store';
import { getProtectedInlineSpacerEntries } from './representation';
import {
  areEditorSchemaIdentitiesEqual,
  createSchemaMismatchError,
  hasIncompatiblePersistedRepair,
  isPersistedSchemaCompatible,
} from './schema-compiler';
import {
  filterRecordSelectionIds,
  pickNearestSurvivingIndex,
} from './selection-helpers';
import {
  assertSelectionSupported,
  mapSelectionThroughChange,
} from './selection-protocol';
import { isBoundToSharedRoom } from './shared-room';
import {
  deserializeLocalAndLegacySharedMeta,
  migrateLegacySharedMetaToRecords,
} from './snapshot-meta';
import {
  getOwnStateValue,
  setStateValueByKey,
  stageSharedFieldWrite,
} from './state-field-runtime';
import {
  getStateFieldIdentityMap,
  getStateFieldMap,
  resolveStateFieldInitial,
} from './state-fields';
import { getStateFieldRuntime } from './state-handles';
import { getEditorDocumentRoots } from './state-live-queries';
import {
  createEditorDocumentValue,
  initializeEditorSchemaDocument,
} from './state-snapshots';
import { readPointEdge } from './state-target-routing';
import { runEditorTransaction } from './transaction-runner';
import {
  applyTransactionSpec,
  finalizeWithoutOrphanedRoots,
  placeSelection,
} from './transaction-spec';
import {
  applyDocumentChange,
  applyDocumentChangeStep,
  applyRecordChange,
} from './transaction-step';
import { areEditorJsonValuesEqual } from './value-codec';

type DirectSnapshotInput = Exclude<SnapshotInput, PersistedDocument>;

const rejectSnapshotShape = (issue: EditorDocumentShapeIssue): never => {
  throw new TypeError(getEditorDocumentShapeIssueMessage(issue));
};

/** Read a snapshot's or envelope's admitted fields, without matching schemas. */
const readSnapshotRecord = (input: unknown) => {
  if (!isEnvelopeInput(input)) {
    return {
      document: readDocumentRecord(
        input,
        EDITOR_SNAPSHOT_FIELDS,
        rejectSnapshotShape
      ),
      envelope: undefined,
    };
  }

  const envelope = readPersistedEnvelope(input);

  return {
    document: readDocumentRecord(
      envelope.document,
      EDITOR_DOCUMENT_FIELDS,
      rejectEditorRecord('Persisted document')
    ),
    envelope,
  };
};

const stripExplicitSelectionRoot = (
  selection: EditorSelection
): EditorSelection => mapSelectionRoot(selection, undefined);

const readDirectSnapshotInput = (
  editor: Editor,
  transformedInput: SnapshotInput,
  options?: Readonly<{ exactSchema?: boolean }>
): Readonly<{
  compatibleSchemaMismatch?: CompatibleSchemaMismatch;
  input: DirectSnapshotInput;
}> => {
  const { document, envelope } = readSnapshotRecord(transformedInput);

  if (!envelope) return { input: document as DirectSnapshotInput };

  const source = envelope.schema;
  const current = getEditorSchema(editor).identity();
  const exact = areEditorSchemaIdentitiesEqual(source, current);
  const allowed = options?.exactSchema
    ? exact
    : isPersistedSchemaCompatible(source, current);

  if (!allowed) {
    throw createSchemaMismatchError(source, current);
  }

  const selection =
    envelope.selection === undefined
      ? {}
      : { selection: envelope.selection as PersistedSelection };
  const compatibleSchemaMismatch = exact ? undefined : { current, source };

  if (!Object.hasOwn(document, 'records')) {
    return {
      compatibleSchemaMismatch,
      input: deriveValue(document as DirectSnapshotInput, selection),
    };
  }

  // Saved records stay unread here, so only the open that adopts them loads them.
  const { records, ...fields } = document as DirectSnapshotInput;

  return {
    compatibleSchemaMismatch,
    input: { ...fields, records, ...selection },
  };
};

const keepSnapshotIds = (
  editor: Editor,
  input: DirectSnapshotInput
): Pick<DirectSnapshotInput, 'children' | 'roots'> => {
  const inputRoots = isRecord(input.roots) ? Object.entries(input.roots) : [];

  if (
    !Array.isArray(input.children) ||
    (input.roots !== undefined && !isRecord(input.roots)) ||
    !inputRoots.every(([, nodes]) => Array.isArray(nodes))
  ) {
    return input;
  }

  const current = getActiveDocumentChangeBuilder(editor).value;
  const [children, ...roots] = keepElementIds(editor, [
    [current.children, input.children],
    ...inputRoots.map(
      ([root, nodes]) =>
        [readNamedRootChildren(current.roots, root) ?? [], nodes] as const
    ),
  ]);

  return children === input.children &&
    roots.every((nodes, at) => nodes === inputRoots[at][1])
    ? input
    : {
        children,
        ...(input.roots === undefined
          ? {}
          : {
              roots: Object.fromEntries(
                inputRoots.map(([root], at) => [root, roots[at]])
              ),
            }),
      };
};

export const replaceTransformedSnapshot = (
  editor: Editor,
  transformedInput: SnapshotInput,
  replacedRoot?: RootKey,
  options?: ValueReplaceOptions
) => {
  const apply = () => {
    const replaceRecords = options?.records === 'replace';

    if (
      replaceRecords &&
      replacedRoot === undefined &&
      isBoundToSharedRoom(editor)
    ) {
      throw new Error(
        'Cannot replace document records while bound to a shared room.'
      );
    }

    const { compatibleSchemaMismatch, input: snapshotInput } =
      readDirectSnapshotInput(editor, transformedInput);
    const { children, roots } = keepSnapshotIds(editor, snapshotInput);
    const transaction = getTransactionSnapshot(editor);
    const explicitSelection =
      snapshotInput.selection !== undefined &&
      snapshotInput.selection !== null &&
      snapshotInput.selection !== 'start' &&
      snapshotInput.selection !== 'end'
        ? snapshotInput.selection
        : null;
    if (
      explicitSelection !== null &&
      !SelectionApi.isSelection(explicitSelection)
    ) {
      assertSelectionSupported(editor, explicitSelection);
    }
    const selectedRoot =
      replacedRoot ??
      (explicitSelection !== null
        ? (SelectionApi.root(explicitSelection) ?? MAIN_ROOT_KEY)
        : MAIN_ROOT_KEY);
    assertDocumentRootKey(selectedRoot);
    const rawFitInput = {
      children: children as Value,
      ...(snapshotInput.meta === undefined ? {} : { meta: snapshotInput.meta }),
      ...(roots === undefined
        ? {}
        : { roots: roots as Record<RootKey, Value> }),
    };
    const editorSchema: InternalEditorSchemaApi = getEditorSchema(editor);
    let fitted: EditorDocumentValue;

    if (compatibleSchemaMismatch) {
      let report: ReturnType<typeof editorSchema.fitDocumentRawWithReport>;

      try {
        report = editorSchema.fitDocumentRawWithReport(rawFitInput);
      } catch (error) {
        throw createSchemaMismatchError(
          compatibleSchemaMismatch.source,
          compatibleSchemaMismatch.current,
          { cause: error }
        );
      }
      if (hasIncompatiblePersistedRepair(report.repairs)) {
        throw createSchemaMismatchError(
          compatibleSchemaMismatch.source,
          compatibleSchemaMismatch.current
        );
      }
      fitted = report.document;

      const compiled = getCompiledEditorSchema(editor);
      const candidateRecords = hasValueRecords(snapshotInput)
        ? collectValueRecords(snapshotInput, compiled?.recordSets ?? new Map())
        : null;

      if (candidateRecords) {
        assertNoDroppedInputRecords(
          snapshotInput,
          candidateRecords,
          compatibleSchemaMismatch
        );
      }
      const filled =
        loadElementIds(compiled, fitted, null).fill(fitted, {
          omitChange: true,
        })?.value ?? fitted;
      const candidate = candidateRecords
        ? withValueRecords(filled, candidateRecords)
        : filled;
      const admission = editorDocumentAdmission(editor);
      const probedAfter =
        admission?.load(candidate, compiled)?.value ?? candidate;

      assertCompatiblePostFitAdmission(
        candidate,
        probedAfter,
        compiled,
        compatibleSchemaMismatch,
        candidateRecords ?? undefined
      );
      try {
        editorSchema.assertDocument(candidate);
      } catch (error) {
        throw createSchemaMismatchError(
          compatibleSchemaMismatch.source,
          compatibleSchemaMismatch.current,
          { cause: error }
        );
      }
    } else {
      fitted = editorSchema.fitDocumentRaw(rawFitInput);
    }
    const representationSelection =
      explicitSelection !== null
        ? stripExplicitSelectionRoot(explicitSelection)
        : null;
    const selectedInputChildren =
      selectedRoot === MAIN_ROOT_KEY
        ? children
        : readNamedRootChildren(roots, selectedRoot);
    const protectedInlineSpacerPaths =
      representationSelection && RangeApi.isRange(representationSelection)
        ? getProtectedInlineSpacerEntries(editor, selectedInputChildren ?? [], [
            representationSelection.anchor,
            representationSelection.focus,
          ]).map(({ path }) => path)
        : [];
    const previousReason = transaction?.reason;
    if (transaction) {
      transaction.reason = 'replace';
      transaction.protectedInlineSpacerPaths.set(
        selectedRoot,
        protectedInlineSpacerPaths
      );
    }

    try {
      const fittedRoots: Record<string, readonly Descendant[]> = {
        [MAIN_ROOT_KEY]: fitted.children,
        ...fitted.roots,
      };
      const currentRoots = getEditorDocumentRoots(editor);

      const createdRoots: Array<readonly [string, readonly JsonNode[]]> = [];
      const modifiedRootChanges = new Map<string, RootChange>();

      for (const root of Object.keys(fittedRoots).sort((left, right) =>
        left === MAIN_ROOT_KEY
          ? -1
          : right === MAIN_ROOT_KEY
            ? 1
            : left.localeCompare(right)
      )) {
        if (replacedRoot !== undefined && root !== replacedRoot) continue;
        const mapsSelection =
          root === selectedRoot &&
          !!selectedInputChildren &&
          !!representationSelection;

        if (mapsSelection) {
          applyTransactionSpec(
            editor,
            createRootFitTransactionSpec(
              editor,
              root,
              selectedInputChildren,
              representationSelection
            )
          );
          continue;
        }

        const builder = getActiveDocumentChangeBuilder(editor);
        const nextChildren = (readNamedRootChildren(fittedRoots, root) ??
          []) as readonly JsonNode[];

        if (
          root !== MAIN_ROOT_KEY &&
          !Object.hasOwn(builder.value.roots ?? {}, root)
        ) {
          createdRoots.push([root, nextChildren]);
          continue;
        }

        const rootChange = RootChange.betweenWhole(
          builder.getIndex(root),
          DocumentIndex.fromValue(nextChildren),
          { preserveElementIds: true }
        );

        if (rootChange.empty) continue;
        modifiedRootChanges.set(root, rootChange);
      }

      if (createdRoots.length > 0) {
        applyDocumentChangeStep(
          editor,
          getActiveDocumentChangeBuilder(editor).createRoots(createdRoots)
        );
      }
      if (modifiedRootChanges.size > 0) {
        applyDocumentChangeStep(
          editor,
          getActiveDocumentChangeBuilder(editor).apply(
            createInternalDocumentChange(modifiedRootChanges),
            { origin: 'slice' }
          )
        );
      }

      finalizeWithoutOrphanedRoots(editor);

      const removedRoots =
        replacedRoot === undefined
          ? Object.keys(currentRoots)
              .sort()
              .filter(
                (root) =>
                  root !== MAIN_ROOT_KEY &&
                  !Object.hasOwn(fittedRoots, root) &&
                  Object.hasOwn(getEditorDocumentRoots(editor), root)
              )
          : [];

      if (removedRoots.length > 0) {
        applyDocumentChangeStep(
          editor,
          getActiveDocumentChangeBuilder(editor).deleteRoots(removedRoots)
        );
      }

      if (replacedRoot === undefined) {
        const { legacySharedMeta, localMeta } =
          deserializeLocalAndLegacySharedMeta(editor, fitted.meta);

        const previousMeta = getDocumentState(editor) ?? {};

        for (const key of new Set([
          ...Object.keys(previousMeta),
          ...Object.keys(localMeta),
        ])) {
          setStateValueByKey(editor, key, getOwnStateValue(localMeta, key));
        }
        // Records are never removed while a room is live, since content a peer
        // writes at the same time can still name them, so a replacement's
        // records add to the editor's by default. Explicit `records: 'replace'`
        // drops stale non-retained records for local rewind/restore workflows.
        const inputRecords = hasValueRecords(snapshotInput)
          ? getValueRecords(snapshotInput)
          : EMPTY_RECORD_STORE;

        assertRecordMetaSet(inputRecords);

        if (hasValueRecords(snapshotInput) || replaceRecords) {
          const compiledRecordSets = getCompiledEditorSchema(editor).recordSets;

          for (const set of Object.keys(inputRecords)) {
            if (compiledRecordSets.get(set)?.scope === 'session') {
              throw new Error(
                `Session record set "${set}" cannot be loaded through value.replace.`
              );
            }
          }

          const allOps = recordOpsBetween(
            getEditorDocumentRecords(editor),
            inputRecords
          );
          const mutableRecordSteps: Array<
            import('./change/v4/types').V4RecordStep
          > = [];
          const emittedMutableKeys = new Set<string>();
          const immutableOps = new Map<string, Map<string, string | null>>();
          const preserveIncomingMeta = !isBoundToSharedRoom(editor);

          for (const [set, entries] of allOps) {
            if (set === V4_REGISTER_SET || set === 'record-meta') continue;

            const spec = compiledRecordSets.get(set);
            if (replaceRecords && spec?.history === 'retain') continue;
            const dropMissing = replaceRecords;

            if (spec?.mutable) {
              const inputSetVer = getRecordSetVersion(inputRecords, set);

              for (const [id, json] of entries) {
                if (json === null) {
                  if (!dropMissing) continue;
                  emittedMutableKeys.add(recordMetaKey(set, id));
                  mutableRecordSteps.push({
                    action: 'drop',
                    id,
                    op: 'patch_record',
                    recordSet: set,
                    writeId:
                      getCompiledEditorSchema(editor).elementIdMint.next(),
                  });
                  continue;
                }
                const rec = readRecord(inputSetVer, id);

                if (!rec) continue;
                const incomingMeta = preserveIncomingMeta
                  ? readRecordMeta(inputRecords, set, id)
                  : null;

                emittedMutableKeys.add(recordMetaKey(set, id));
                mutableRecordSteps.push({
                  action: 'put',
                  ...(incomingMeta?.fields &&
                  Object.keys(incomingMeta.fields).length > 0
                    ? { fieldWriteIds: incomingMeta.fields }
                    : {}),
                  id,
                  op: 'patch_record',
                  record: rec,
                  recordSet: set,
                  writeId:
                    incomingMeta?.baseWriteId ??
                    getCompiledEditorSchema(editor).elementIdMint.next(),
                });
              }
            } else {
              const puts = new Map<string, string | null>();

              for (const [id, json] of entries) {
                if (json !== null || dropMissing) puts.set(id, json);
              }
              if (puts.size > 0) immutableOps.set(set, puts);
            }
          }

          if (preserveIncomingMeta) {
            const metaEntries = allOps.get('record-meta');

            if (metaEntries) {
              for (const [metaKey, json] of metaEntries) {
                if (json === null || emittedMutableKeys.has(metaKey)) continue;
                const parsed = parseRecordMetaKey(metaKey);

                if (!parsed) continue;
                const { id, recordSet } = parsed;

                const spec = compiledRecordSets.get(recordSet);

                if (!spec?.mutable) continue;
                if (replaceRecords && spec.history === 'retain') continue;
                const rec = readRecord(
                  getRecordSetVersion(inputRecords, recordSet),
                  id
                );

                if (!rec) continue;
                const incomingMeta = readRecordMeta(
                  inputRecords,
                  recordSet,
                  id
                );

                if (!incomingMeta) continue;
                emittedMutableKeys.add(metaKey);
                mutableRecordSteps.push({
                  action: 'put',
                  ...(incomingMeta.fields &&
                  Object.keys(incomingMeta.fields).length > 0
                    ? { fieldWriteIds: incomingMeta.fields }
                    : {}),
                  id,
                  op: 'patch_record',
                  record: rec,
                  recordSet,
                  writeId: incomingMeta.baseWriteId,
                });
              }
            }
          }

          if (immutableOps.size > 0) {
            applyDocumentChange(
              editor,
              createInternalDocumentChange(new Map(), { records: immutableOps })
            );
          }
          if (mutableRecordSteps.length > 0) {
            applyDocumentChange(
              editor,
              createRegisterDocumentChange(mutableRecordSteps)
            );
          }
        }

        assertSharedStateRecordSet(inputRecords);

        const activeSnapshot = getTransactionSnapshot(editor);
        const inputSharedVer = getRecordSetVersion(
          inputRecords,
          V4_REGISTER_SET
        );
        const hasExplicitSharedRecords =
          hasValueRecords(snapshotInput) &&
          ((isRecord(snapshotInput.records) &&
            Object.hasOwn(snapshotInput.records, V4_REGISTER_SET)) ||
            inputSharedVer !== null);
        const installedFields = getStateFieldMap(editor);
        const currentRawSharedVer = getRecordSetVersion(
          getValueRecords(getActiveDocumentChangeBuilder(editor).value),
          V4_REGISTER_SET
        );

        if (activeSnapshot) {
          for (const field of installedFields.values()) {
            const runtime = getStateFieldRuntime(field);

            if (runtime.collab !== 'shared') continue;

            const beforeEntry = readRecord(currentRawSharedVer, field.key);
            const inputEntry = readRecord(inputSharedVer, field.key);
            const outerContexts = peekOwnerStore(editor)?.draft.specContexts;
            const hasOuterStaged =
              outerContexts?.some(
                (frame) =>
                  frame.snapshot !== activeSnapshot &&
                  frame.snapshot.stagedSharedFields.has(field.key)
              ) ?? false;

            if (inputEntry !== undefined) {
              const parsed = parseSharedStateRegisterEntry(
                inputEntry,
                field.key
              );
              const rawDecoded = runtime.deserialize(parsed.value);

              if (rawDecoded === undefined) {
                if (beforeEntry !== undefined || hasOuterStaged) {
                  stageSharedFieldWrite(
                    editor,
                    activeSnapshot,
                    field,
                    resolveStateFieldInitial(field),
                    { clearRegister: true }
                  );
                } else {
                  activeSnapshot.stagedSharedFields.delete(field.key);
                }
              } else {
                stageSharedFieldWrite(
                  editor,
                  activeSnapshot,
                  field,
                  cloneFrozen(rawDecoded),
                  {
                    replaceFromAbsent: beforeEntry === undefined,
                    sourceWriteId: inputEntry.writeId as string,
                  }
                );
              }
              continue;
            }

            if (Object.hasOwn(legacySharedMeta, field.key)) {
              const legacyValue = legacySharedMeta[field.key];

              if (legacyValue === undefined) {
                if (beforeEntry !== undefined || hasOuterStaged) {
                  stageSharedFieldWrite(
                    editor,
                    activeSnapshot,
                    field,
                    resolveStateFieldInitial(field),
                    { clearRegister: true }
                  );
                } else {
                  activeSnapshot.stagedSharedFields.delete(field.key);
                }
              } else {
                stageSharedFieldWrite(
                  editor,
                  activeSnapshot,
                  field,
                  cloneFrozen(legacyValue)
                );
              }
              continue;
            }

            if (beforeEntry !== undefined || hasOuterStaged) {
              stageSharedFieldWrite(
                editor,
                activeSnapshot,
                field,
                resolveStateFieldInitial(field),
                { clearRegister: true }
              );
            } else {
              activeSnapshot.stagedSharedFields.delete(field.key);
            }
          }
        }

        const identityFields = getStateFieldIdentityMap(editor);
        const isInstalledSharedField = (key: string) => {
          const installedField = installedFields.get(key);

          return (
            installedField !== undefined &&
            getStateFieldRuntime(installedField).collab === 'shared'
          );
        };
        const uninstalledLegacyKeys = Object.keys(legacySharedMeta).filter(
          (key) => !isInstalledSharedField(key)
        );

        if (hasExplicitSharedRecords || uninstalledLegacyKeys.length > 0) {
          const allSharedKeys = new Set([
            ...(hasExplicitSharedRecords
              ? [
                  ...recordSetIds(currentRawSharedVer),
                  ...recordSetIds(inputSharedVer),
                ]
              : []),
            ...uninstalledLegacyKeys,
          ]);

          const stageRawRegister = (
            key: string,
            rawValue: import('../interfaces/json').EditorJsonValue | undefined,
            replaceFromAbsent: boolean,
            sourceWriteId?: string
          ) => {
            if (activeSnapshot) {
              activeSnapshot.stagedSharedFields.set(key, {
                baselineValue: undefined,
                compare: Object.is,
                hasRawValue: true,
                key,
                rawValue,
                ...(replaceFromAbsent ? { replaceFromAbsent: true } : {}),
                ...(sourceWriteId !== undefined ? { sourceWriteId } : {}),
                value: undefined,
              });
              bumpMutationVersion(editor);
              markTransactionChanged(editor);
            } else {
              const writeId =
                sourceWriteId !== undefined &&
                !isBoundToSharedRoom(editor) &&
                replaceFromAbsent
                  ? sourceWriteId
                  : getCompiledEditorSchema(editor).elementIdMint.next();

              applyRecordChange(
                editor,
                createRegisterDocumentChange([
                  rawValue === undefined
                    ? {
                        action: 'drop',
                        id: key,
                        op: 'patch_record',
                        recordSet: V4_REGISTER_SET,
                        writeId,
                      }
                    : {
                        action: 'put',
                        id: key,
                        op: 'patch_record',
                        record: { value: rawValue },
                        recordSet: V4_REGISTER_SET,
                        writeId,
                      },
                ])
              );
            }
          };

          for (const key of [...allSharedKeys].sort()) {
            if (isInstalledSharedField(key)) continue;

            const beforeEntry = readRecord(currentRawSharedVer, key);
            const afterEntry = hasExplicitSharedRecords
              ? readRecord(inputSharedVer, key)
              : undefined;

            if (afterEntry !== undefined) {
              const parsed = parseSharedStateRegisterEntry(afterEntry, key);
              if (areEditorJsonValuesEqual(beforeEntry, afterEntry)) continue;
              stageRawRegister(
                key,
                parsed.value,
                beforeEntry === undefined,
                parsed.writeId
              );
              continue;
            }

            if (Object.hasOwn(legacySharedMeta, key)) {
              const field = identityFields.get(key);
              const runtime = field ? getStateFieldRuntime(field) : undefined;

              if (field && runtime?.collab === 'shared') {
                const legacyValue = legacySharedMeta[key];
                const initialValue = resolveStateFieldInitial(field);

                if (
                  legacyValue !== undefined &&
                  !stateFieldValuesEqual(field, legacyValue, initialValue)
                ) {
                  const serialized = runtime.serialize(legacyValue);

                  if (
                    !isRecord(beforeEntry) ||
                    !areEditorJsonValuesEqual(beforeEntry.value, serialized)
                  ) {
                    stageRawRegister(
                      key,
                      serialized,
                      beforeEntry === undefined
                    );
                  }
                  continue;
                }
              }
            }

            if (
              (hasExplicitSharedRecords ||
                Object.hasOwn(legacySharedMeta, key)) &&
              beforeEntry !== undefined
            ) {
              stageRawRegister(key, undefined, false);
            }
          }
        }

        const activeUpdateView = getRuntimeActiveUpdateView(editor);

        activeUpdateView.annotations.set(documentReplacement, true);
        activeUpdateView.annotations.set(
          documentRecordsReplacement,
          replaceRecords
        );
      }
    } catch (error) {
      if (transaction && previousReason !== undefined) {
        transaction.reason = previousReason;
      }
      throw error;
    }

    const mappedInputSelection = representationSelection
      ? getCurrentSelection(editor)
      : snapshotInput.selection;

    withEditorUpdateRootScope(editor, selectedRoot, () => {
      placeSelection(editor, () =>
        setCurrentSelection(
          editor,
          resolveSnapshotSelection(editor, mappedInputSelection),
          selectedRoot
        )
      );
    });
  };
  runEditorTransaction(
    editor,
    () => {
      const store = getOwnerStore(editor);

      store.draft.inDocumentReplacement = true;
      try {
        apply();
      } finally {
        store.draft.inDocumentReplacement = false;
      }
    },
    {
      authority: 'replace',
    }
  );
};

export const replaceSnapshot = (
  editor: Editor,
  input: SnapshotInput,
  options?: ValueReplaceOptions
) => {
  replaceTransformedSnapshot(editor, input, undefined, options);
};

export const replaceEditorSnapshot = (
  editor: Editor,
  input: SnapshotInput,
  options?: ValueReplaceOptions
) => {
  hydrateKernelIfRegistered(editor);
  if (Object.hasOwn(editor, 'root')) {
    getEditorRuntime(editor).update((tx) => {
      tx.value.replace(input, options);
    });
    return;
  }

  replaceSnapshot(editor, input, options);
};

export const resolveSnapshotSelection = (
  editor: Editor,
  selection: PersistedSelection | undefined
): Selection => {
  if (selection === 'start' || selection === 'end') {
    const point = readPointEdge(editor, [], selection);

    return point ? SelectionApi.text({ anchor: point, focus: point }) : null;
  }

  if (selection === undefined || selection === null) return null;

  const roots = getEditorDocumentRoots(editor);
  const fallbackRoot = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;

  switch (selection.kind) {
    case 'node': {
      const targetRoot = selection.root ?? fallbackRoot;

      if (!Object.hasOwn(roots, targetRoot)) return null;

      const publicRoot = toPublicRoot(targetRoot);

      return withEditorRootChildren(editor, targetRoot, () =>
        selection.paths.every((path) => NodeApi.has(editor, path))
          ? SelectionApi.nodes(selection.paths, {
              anchorPath: selection.anchorPath,
              focusPath: selection.focusPath,
              mode: selection.mode,
              ...(publicRoot === undefined ? {} : { root: publicRoot }),
            })
          : null
      );
    }

    case 'grid': {
      const targetRoot = selection.root ?? fallbackRoot;

      if (!Object.hasOwn(roots, targetRoot)) return null;

      const publicRoot = toPublicRoot(targetRoot);

      return withEditorRootChildren(editor, targetRoot, () =>
        NodeApi.has(editor, selection.anchorCellPath) &&
        NodeApi.has(editor, selection.focusCellPath)
          ? SelectionApi.grid({
              anchorCellPath: selection.anchorCellPath,
              focusCellPath: selection.focusCellPath,
              ...(publicRoot === undefined ? {} : { root: publicRoot }),
            })
          : null
      );
    }

    case 'multi-range': {
      const resolvedEntries: Array<{ origIndex: number; range: Range }> = [];

      for (let index = 0; index < selection.ranges.length; index += 1) {
        const range = selection.ranges[index];
        const anchor = resolveSnapshotPoint(
          editor,
          range.anchor,
          roots,
          fallbackRoot
        );
        const focus = resolveSnapshotPoint(
          editor,
          range.focus,
          roots,
          fallbackRoot
        );

        if (anchor && focus) {
          resolvedEntries.push({ origIndex: index, range: { anchor, focus } });
        }
      }

      if (resolvedEntries.length === 0) return null;

      const primaryIndex = pickNearestSurvivingIndex(
        resolvedEntries,
        selection.primaryIndex
      );

      return SelectionApi.multiRange(
        resolvedEntries.map((entry) => entry.range) as [Range, ...Range[]],
        { primaryIndex }
      );
    }

    case 'record': {
      const store = getEditorDocumentRecords(editor);

      return filterRecordSelectionIds(selection, (id) =>
        hasRecord(store, selection.recordSet, id)
      );
    }

    case 'text': {
      const anchor = resolveSnapshotPoint(
        editor,
        selection.anchor,
        roots,
        fallbackRoot
      );
      const focus = resolveSnapshotPoint(
        editor,
        selection.focus,
        roots,
        fallbackRoot
      );

      if (!anchor || !focus) return null;

      const nextMarks =
        selection.marks !== undefined && PointApi.equals(anchor, focus)
          ? selection.marks
          : undefined;

      return SelectionApi.text(
        { anchor, focus },
        {
          ...(selection.affinity === undefined
            ? {}
            : { affinity: selection.affinity }),
          ...(nextMarks === undefined ? {} : { marks: nextMarks }),
        }
      );
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const withSnapshotPointRoot = (point: Point, root: Point['root']): Point =>
  root === undefined ? point : { ...point, root };

const resolveSnapshotPoint = (
  editor: Editor,
  point: Point,
  roots: Readonly<Record<string, unknown>>,
  fallbackRoot: RootKey
): Point | null => {
  const targetRoot = point.root ?? fallbackRoot;

  if (!Object.hasOwn(roots, targetRoot)) return null;

  const publicRoot = point.root ?? toPublicRoot(targetRoot);

  return withEditorRootChildren(editor, targetRoot, () => {
    try {
      const [node] = getNode(editor, point.path);

      if (NodeApi.isText(node)) {
        return withSnapshotPointRoot(
          {
            offset: Math.min(point.offset, node.text.length),
            path: point.path,
          },
          publicRoot
        );
      }
    } catch {
      // Fall through to the next compatible selection reader.
    }

    try {
      const edge = readPointEdge(editor, point.path, 'start');

      if (!edge) {
        return null;
      }

      const [node] = getNode(editor, edge.path);

      if (NodeApi.isText(node)) {
        return withSnapshotPointRoot(
          {
            offset: Math.min(point.offset, node.text.length),
            path: edge.path,
          },
          publicRoot
        );
      }

      return withSnapshotPointRoot(edge, publicRoot);
    } catch {
      // Fall through to the root-edge reader.
    }

    try {
      const fallback = readPointEdge(editor, [], 'start');

      return fallback ? withSnapshotPointRoot(fallback, publicRoot) : null;
    } catch {
      // Invalid or detached selections have no readable edge.
    }

    return null;
  });
};

/** Adopt one initial snapshot without live mutation authority. */
export const initializeEditorSchemaSnapshot = (
  editor: Editor,
  input: SnapshotInput,
  selectionOverride?: Readonly<{ selection: PersistedSelection }>,
  unknownRecords?: 'omit' | 'reject'
) => {
  const { compatibleSchemaMismatch, input: snapshotInput } =
    readDirectSnapshotInput(editor, input);
  const effectiveSelection = selectionOverride
    ? selectionOverride.selection
    : snapshotInput.selection;
  const explicitSelection =
    effectiveSelection !== undefined &&
    effectiveSelection !== null &&
    effectiveSelection !== 'start' &&
    effectiveSelection !== 'end'
      ? effectiveSelection
      : null;
  if (
    explicitSelection !== null &&
    !SelectionApi.isSelection(explicitSelection)
  ) {
    assertSelectionSupported(editor, explicitSelection);
  }
  const selectedRoot =
    explicitSelection !== null
      ? (SelectionApi.root(explicitSelection) ?? MAIN_ROOT_KEY)
      : MAIN_ROOT_KEY;
  const representationSelection =
    explicitSelection !== null
      ? stripExplicitSelectionRoot(explicitSelection)
      : null;
  const inputDocument = {
    children: snapshotInput.children as Value,
    ...(snapshotInput.meta === undefined ? {} : { meta: snapshotInput.meta }),
    ...(snapshotInput.roots === undefined
      ? {}
      : { roots: snapshotInput.roots as Record<RootKey, Value> }),
  };
  const admission = editorDocumentAdmission(editor);
  const ids = admission
    ? loadElementIds(getCompiledEditorSchema(editor), inputDocument, admission)
    : null;
  const editorSchema: InternalEditorSchemaApi = getEditorSchema(editor);
  const fit = () =>
    representationSelection
      ? editorSchema.fitDocumentWithSelection(inputDocument, {
          ...(compatibleSchemaMismatch ? { report: true } : {}),
          root: selectedRoot,
          selection: representationSelection,
        })
      : compatibleSchemaMismatch
        ? {
            ...editorSchema.fitDocumentWithReport(inputDocument),
            selection: undefined,
          }
        : {
            document: editorSchema.fitDocument(inputDocument),
            repairs: undefined,
            selection: undefined,
          };
  let fitted: ReturnType<typeof fit>;

  if (compatibleSchemaMismatch) {
    try {
      fitted = ids ? ids.withStandInIds(fit) : fit();
    } catch (error) {
      throw createSchemaMismatchError(
        compatibleSchemaMismatch.source,
        compatibleSchemaMismatch.current,
        { cause: error }
      );
    }
    if (hasIncompatiblePersistedRepair(fitted.repairs)) {
      throw createSchemaMismatchError(
        compatibleSchemaMismatch.source,
        compatibleSchemaMismatch.current
      );
    }
  } else {
    fitted = ids ? ids.withStandInIds(fit) : fit();
  }

  const compiled = getCompiledEditorSchema(editor);
  const rawCollectedRecords = collectValueRecords(
    snapshotInput,
    compiled?.recordSets ?? new Map()
  );

  if (compatibleSchemaMismatch) {
    assertNoDroppedInputRecords(
      snapshotInput,
      rawCollectedRecords,
      compatibleSchemaMismatch
    );
  }

  const collectedRecords =
    unknownRecords === 'omit'
      ? omitUndeclaredRecordSets(rawCollectedRecords, compiled?.recordSets)
      : rawCollectedRecords;

  const document = withValueRecords(
    {
      children: fitted.document.children,
      ...(fitted.document.meta === undefined
        ? {}
        : { meta: fitted.document.meta }),
      ...(fitted.document.roots === undefined
        ? {}
        : { roots: fitted.document.roots }),
    },
    collectedRecords
  );

  const admitted = admitEditorDocument(
    editor,
    document,
    ids,
    admission === null ? { skipReservedId: true } : undefined
  );

  if (compatibleSchemaMismatch) {
    assertCompatiblePostFitAdmission(
      document,
      admitted.document,
      compiled,
      compatibleSchemaMismatch,
      collectedRecords
    );
    try {
      editorSchema.assertDocument(
        admitted.document,
        unknownRecords === 'reject' ? { unknownRecords: 'reject' } : undefined
      );
    } catch (error) {
      throw createSchemaMismatchError(
        compatibleSchemaMismatch.source,
        compatibleSchemaMismatch.current,
        { cause: error }
      );
    }
  }

  initializeEditorSchemaDocument(
    editor,
    admitted.document,
    getCompiledEditorSchema(editor)
  );
  const fittedSelection = representationSelection
    ? fitted.selection
    : effectiveSelection;
  const selectionInput =
    fittedSelection === 'start' || fittedSelection === 'end'
      ? fittedSelection
      : mapSelectionThroughChange(
          editor,
          fittedSelection ?? null,
          admitted.change,
          document,
          admitted.document,
          selectedRoot,
          { association: 'backward', preferPositionMapping: true }
        ).selection;
  const resolvedSelection = withEditorUpdateRootScope(
    editor,
    selectedRoot,
    () => resolveSnapshotSelection(editor, selectionInput)
  );

  initializeEditorSchemaSelection(editor, resolvedSelection, selectedRoot);

  return {
    alreadyValidated:
      admitted.change.empty &&
      Object.keys(getValueRecords(admitted.document)).length === 0,
  };
};

/** Normalize a `SnapshotInput` into an admitted document value without mutating editor state. */
export const normalizeSnapshotDocumentValue = <V extends Value>(
  editor: Editor<V>,
  input: SnapshotInput<V>
): EditorDocumentValue<V> => {
  const owner = getEditorRuntimeOwner(editor);
  const { input: snapshotInput } = readDirectSnapshotInput(owner, input, {
    exactSchema: true,
  });
  const inputDocument = {
    children: snapshotInput.children as Value,
    ...(snapshotInput.meta === undefined ? {} : { meta: snapshotInput.meta }),
    ...(snapshotInput.roots === undefined
      ? {}
      : { roots: snapshotInput.roots as Record<RootKey, Value> }),
  };
  const admission = editorDocumentAdmission(owner);
  const ids = admission
    ? loadElementIds(getCompiledEditorSchema(owner), inputDocument, admission)
    : null;
  const fit = () => getEditorSchema(owner).fitDocument(inputDocument);
  const fitted = ids ? ids.withStandInIds(fit) : fit();
  const document = withValueRecords(
    {
      children: fitted.children,
      ...(fitted.meta === undefined ? {} : { meta: fitted.meta }),
      ...(fitted.roots === undefined ? {} : { roots: fitted.roots }),
    },
    collectValueRecords(
      snapshotInput,
      getCompiledEditorSchema(owner)?.recordSets ?? new Map()
    )
  );
  const admitted = admitEditorDocument(
    owner,
    document,
    ids,
    admission === null ? { skipReservedId: true } : undefined
  );
  const { legacySharedMeta, localMeta } = deserializeLocalAndLegacySharedMeta(
    owner,
    admitted.document.meta
  );
  const normalizedRecords = migrateLegacySharedMetaToRecords(
    owner,
    getValueRecords(admitted.document),
    legacySharedMeta
  );

  return createEditorDocumentValue<V>({
    editor: owner,
    fields: getStateFieldMap(owner),
    meta: Object.keys(localMeta).length === 0 ? undefined : localMeta,
    records: normalizedRecords,
    roots: {
      [MAIN_ROOT_KEY]: admitted.document.children,
      ...admitted.document.roots,
    },
  });
};
