import type {
  EditorTransactionRecordsApi,
  NamedRootKey,
  NodeTarget,
  PersistedSelection,
  RootKey,
  SnapshotInput,
  Value,
  ValueReplaceOptions,
} from '../interfaces/editor';
import { type Descendant, NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import type { RecordSetHandle } from '../interfaces/schema';
import { SelectionApi } from '../interfaces/selection';
import { readNamedRootChildren } from '../internal/root-location';
import {
  createInternalDocumentChange,
  createRegisterDocumentChange,
} from './change/document-change';
import { cloneJson } from './change/json';
import {
  applyRecordPropDelta,
  isEmptyRecordPropDelta,
  touchedRecordDeltaKeys,
} from './change/v4/record-delta';
import { isInternalRecordSet, type V4RecordPropDelta } from './change/v4/types';
import { ContentSlice } from './content-slice';
import { getEditorDocumentValue } from './document-revisions';
import {
  EDITOR_ROOT_SNAPSHOT_FIELDS,
  isEnvelopeInput,
  readDocumentRecord,
} from './document-shape';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  setCurrentMarks,
  withEditorRootChildren,
} from './draft-selection';
import { createRootFitTransactionSpec } from './editor-can';
import { getEditorSchema } from './editor-runtime';
import { getCompiledEditorSchemaFromApi } from './editor-schema';
import { renewCopy, withRenewalOff } from './landed-names';
import {
  bumpMutationVersion,
  getActiveDocumentChangeBuilder,
  getCurrentChildrenRoot,
  getEditorDocumentRecords,
  getEditorSessionRecords,
  getTransactionSnapshot,
  markTransactionChanged,
  peekOwnerStore,
} from './owner-store';
import { MAIN_ROOT_KEY, requireMutableRoot } from './public-root';
import { diffRecordJsonFieldKeys, readRecordOwner } from './record-policy';
import {
  assertNoOverlappingPropDeltaKeys,
  isRecordFieldSuggestWritable,
  materializeRecordForPut,
  resolveRecordSetName,
  validateRecordAgainstSet,
  validateRecordPatchDelta,
} from './record-schema';
import {
  applyRecordOps,
  canonicalRecordJson,
  copyPlainRecordObject,
  getRecordSetVersion,
  getRecordText,
  hasRecord,
  readRecord,
  recordDrop,
  recordPut,
} from './record-store';
import { readRootEntries } from './root-entries';
import { hasSlotCarryHosts, querySlotCarryHosts } from './root-target';
import { normalizeSelectionRoot } from './selection-helpers';
import { isBoundToSharedRoom } from './shared-room';
import { prepareCopiedRootContent, takenRootNames } from './slice-fit';
import {
  replaceSnapshot,
  replaceTransformedSnapshot,
} from './snapshot-replace';
import { getEditorDocumentRoots } from './state-live-queries';
import { getNodeKey } from './state-snapshots';
import { activeProposeOnly } from './transaction-draft';
import {
  applyTransactionSpec,
  getPendingOrphanedRoots,
} from './transaction-spec';
import { applyDocumentChangeStep, applyRecordChange } from './transaction-step';
import type { TxExecContext } from './tx-context';
import { assertEditorJsonValue } from './value-codec';
import { rejectRootSnapshot } from './view-document';
import {
  isProposeOnlyPresentation,
  refuseWritePolicy,
} from './view-presentation';
import { runRootTransform } from './view-scope';

export const createTxRecordsApi = <V extends Value>(
  ctx: TxExecContext<V>
): EditorTransactionRecordsApi => {
  const { lens, owner: editor, runActive, state } = ctx;
  const readApi = state.records;
  const readMethods = {
    count: (set: string | RecordSetHandle) =>
      runActive(() => readApi.count(set as string)),
    entries: (set: string | RecordSetHandle) =>
      runActive(() => readApi.entries(set as string)),
    get: (set: string | RecordSetHandle, id: string) =>
      runActive(() => readApi.get(set as string, id)),
    has: (set: string | RecordSetHandle, id: string) =>
      runActive(() => readApi.has(set as string, id)),
    ids: (set: string | RecordSetHandle) =>
      runActive(() => readApi.ids(set as string)),
    ordered: (set: string | RecordSetHandle) =>
      runActive(() => readApi.ordered(set as string)),
    referencing: (
      targetSet: Parameters<EditorTransactionRecordsApi['referencing']>[0],
      targetId: string,
      options?: Parameters<EditorTransactionRecordsApi['referencing']>[2]
    ) => runActive(() => readApi.referencing(targetSet, targetId, options)),
    violations: (
      filter?: Parameters<EditorTransactionRecordsApi['violations']>[0]
    ) => runActive(() => readApi.violations(filter)),
  };

  if (lens) {
    return Object.freeze({
      ...readMethods,
      ...lens.records,
    });
  }

  return (() => {
    const recordsApi: EditorTransactionRecordsApi = {
      ...readMethods,
      drop: (set: string | RecordSetHandle, id: string) => {
        runActive(() => {
          const setName = resolveRecordSetName(set);

          if (isInternalRecordSet(setName)) {
            throw new Error(
              `Record set "${setName}" is reserved for internal engine state.`
            );
          }

          const compiled = getCompiledEditorSchemaFromApi(
            getEditorSchema(editor)
          );
          const spec = compiled?.recordSets.get(setName);

          if (spec?.scope === 'session') {
            const snapshot = getTransactionSnapshot(editor);

            if (!snapshot) {
              throw new Error('Session record writes require an active draft.');
            }
            const nextSession = applyRecordOps(
              snapshot.sessionRecords,
              recordDrop(setName, id)
            );

            if (nextSession !== snapshot.sessionRecords) {
              snapshot.sessionRecords = nextSession;
              snapshot.sessionRecordsChanged = true;
              bumpMutationVersion(editor);
              markTransactionChanged(editor);
            }
            return;
          }

          const confined = activeProposeOnly(editor);

          if (confined) {
            if (!spec || spec.suggestWritable !== true) {
              refuseWritePolicy('records.drop');
              return;
            }
            const before =
              getRecordText(getEditorDocumentRecords(editor), setName, id) ??
              null;

            if (
              spec.ownerField !== undefined &&
              readRecordOwner(before, spec.ownerField) !== confined.authorId
            ) {
              refuseWritePolicy('records.drop');
            }
            if (before !== null) {
              for (const key of diffRecordJsonFieldKeys(before, '{}')) {
                if (key === spec.ownerField) continue;
                if (!isRecordFieldSuggestWritable(spec, key)) {
                  refuseWritePolicy('records.drop');
                }
              }
            }
          }

          if (
            spec?.history === 'retain' &&
            spec.namedBy !== undefined &&
            (isBoundToSharedRoom(editor) ||
              peekOwnerStore(editor)?.historyRuntime?.referencesNamedRecord?.(
                spec.namedBy.set,
                spec.namedBy.names,
                id
              ))
          ) {
            return;
          }

          if (spec?.mutable && compiled) {
            if (!hasRecord(getEditorDocumentRecords(editor), setName, id)) {
              return;
            }
            const writeId = compiled.elementIdMint.next();

            applyRecordChange(
              editor,
              createRegisterDocumentChange([
                {
                  action: 'drop',
                  id,
                  op: 'patch_record',
                  recordSet: setName,
                  writeId,
                },
              ])
            );
            return;
          }

          applyRecordChange(
            editor,
            createInternalDocumentChange(new Map(), {
              records: recordDrop(setName, id),
            })
          );
        });
      },
      patch: (
        set: string | RecordSetHandle,
        id: string,
        delta: Readonly<Record<string, unknown>>
      ) => {
        runActive(() => {
          const setName = resolveRecordSetName(set);

          if (isInternalRecordSet(setName)) {
            throw new Error(
              `Record set "${setName}" is reserved for internal engine state.`
            );
          }

          const compiled = getCompiledEditorSchemaFromApi(
            getEditorSchema(editor)
          );
          const spec = compiled?.recordSets.get(setName);

          if (!compiled || !spec || !spec.mutable) {
            throw new TypeError(
              `Record set "${setName}" is not mutable; declare mutable: true to use records.patch.`
            );
          }

          const rawDelta = delta as V4RecordPropDelta;
          const normalizedIncrement: Record<string, number> = {};

          if (rawDelta.increment) {
            for (const [key, amount] of Object.entries(rawDelta.increment)) {
              if (amount !== 0) normalizedIncrement[key] = amount;
            }
          }
          const v4Delta: V4RecordPropDelta = {
            ...(rawDelta.add ? { add: rawDelta.add } : {}),
            ...(Object.keys(normalizedIncrement).length > 0
              ? { increment: normalizedIncrement }
              : {}),
            ...(rawDelta.remove ? { remove: rawDelta.remove } : {}),
            ...(rawDelta.set ? { set: rawDelta.set } : {}),
            ...(rawDelta.unset ? { unset: rawDelta.unset } : {}),
          };

          assertNoOverlappingPropDeltaKeys(rawDelta);
          validateRecordPatchDelta(spec, setName, id, rawDelta);

          const isSession = spec.scope === 'session';
          const store = isSession
            ? getEditorSessionRecords(editor)
            : getEditorDocumentRecords(editor);
          const current = readRecord(getRecordSetVersion(store, setName), id);

          if (!current) {
            throw new Error(
              `Record "${id}" does not exist in record set "${setName}".`
            );
          }

          const nextRecord = applyRecordPropDelta(current, v4Delta);

          validateRecordAgainstSet(spec, setName, id, nextRecord);

          const beforeText = getRecordText(store, setName, id) ?? null;
          const afterText = canonicalRecordJson(nextRecord);

          if (isSession) {
            if (beforeText === afterText) return;
            const snapshot = getTransactionSnapshot(editor);

            if (!snapshot) {
              throw new Error('Session record writes require an active draft.');
            }
            snapshot.sessionRecords = applyRecordOps(
              snapshot.sessionRecords,
              new Map([[setName, new Map([[id, afterText]])]])
            );
            snapshot.sessionRecordsChanged = true;
            bumpMutationVersion(editor);
            markTransactionChanged(editor);
            return;
          }

          const confined = activeProposeOnly(editor);

          if (confined) {
            if (spec.suggestWritable !== true) {
              refuseWritePolicy('records.patch');
              return;
            }
            if (
              spec.ownerField !== undefined &&
              (readRecordOwner(beforeText, spec.ownerField) !==
                confined.authorId ||
                readRecordOwner(afterText, spec.ownerField) !==
                  confined.authorId)
            ) {
              refuseWritePolicy('records.patch');
            }
            for (const key of touchedRecordDeltaKeys(v4Delta)) {
              if (!isRecordFieldSuggestWritable(spec, key)) {
                refuseWritePolicy('records.patch');
              }
            }
          }

          if (isEmptyRecordPropDelta(v4Delta) || beforeText === afterText) {
            return;
          }

          const writeId = compiled.elementIdMint.next();

          applyRecordChange(
            editor,
            createRegisterDocumentChange([
              {
                action: 'patch',
                delta: cloneJson(v4Delta),
                id,
                op: 'patch_record',
                recordSet: setName,
                writeId,
              },
            ])
          );
        });
      },
      put: (
        set: string | RecordSetHandle,
        id: string,
        record: Readonly<Record<string, unknown>>
      ) => {
        runActive(() => {
          const setName = resolveRecordSetName(set);

          if (isInternalRecordSet(setName)) {
            throw new Error(
              `Record set "${setName}" is reserved for internal engine state.`
            );
          }

          const compiled = getCompiledEditorSchemaFromApi(
            getEditorSchema(editor)
          );
          const spec = compiled?.recordSets.get(setName);
          const label = `Record ${id} in record set ${setName}`;
          const plainRecord = copyPlainRecordObject(record, label);
          const hasRecordContract =
            spec !== undefined &&
            (spec.mutable ||
              spec.fields !== undefined ||
              spec.mixins !== undefined ||
              spec.orderField !== undefined);
          const materialized = hasRecordContract
            ? materializeRecordForPut(spec, setName, id, plainRecord)
            : plainRecord;

          if (hasRecordContract) {
            assertEditorJsonValue(materialized, label);
          }

          if (spec?.scope === 'session') {
            const snapshot = getTransactionSnapshot(editor);

            if (!snapshot) {
              throw new Error('Session record writes require an active draft.');
            }
            const ops = spec.mutable
              ? new Map([
                  [setName, new Map([[id, canonicalRecordJson(materialized)]])],
                ])
              : recordPut(snapshot.sessionRecords, setName, id, materialized);
            const nextSession = applyRecordOps(snapshot.sessionRecords, ops);

            if (nextSession !== snapshot.sessionRecords) {
              snapshot.sessionRecords = nextSession;
              snapshot.sessionRecordsChanged = true;
              bumpMutationVersion(editor);
              markTransactionChanged(editor);
            }
            return;
          }

          const confined = activeProposeOnly(editor);
          const recordsStore = getEditorDocumentRecords(editor);

          if (spec?.mutable && compiled) {
            const before = getRecordText(recordsStore, setName, id) ?? null;
            const after = canonicalRecordJson(materialized);

            if (confined) {
              if (spec.suggestWritable !== true) {
                refuseWritePolicy('records.put');
                return;
              }
              if (
                spec.ownerField !== undefined &&
                (readRecordOwner(after, spec.ownerField) !==
                  confined.authorId ||
                  (before !== null &&
                    readRecordOwner(before, spec.ownerField) !==
                      confined.authorId))
              ) {
                refuseWritePolicy('records.put');
              }
              const changedKeys =
                before !== null
                  ? diffRecordJsonFieldKeys(before, after)
                  : Object.keys(materialized);

              for (const key of changedKeys) {
                if (before === null && key === spec.ownerField) continue;
                if (!isRecordFieldSuggestWritable(spec, key)) {
                  refuseWritePolicy('records.put');
                }
              }
              if (
                spec.namedBy !== undefined &&
                before !== null &&
                before !== after
              ) {
                refuseWritePolicy('records.put');
              }
            }

            if (before === after) return;

            const writeId = compiled.elementIdMint.next();

            applyRecordChange(
              editor,
              createRegisterDocumentChange([
                {
                  action: 'put',
                  id,
                  op: 'patch_record',
                  record: cloneJson(materialized),
                  recordSet: setName,
                  writeId,
                },
              ])
            );
            return;
          }

          const ops = recordPut(recordsStore, setName, id, materialized);

          if (confined) {
            if (!spec || spec.suggestWritable !== true) {
              refuseWritePolicy('records.put');
              return;
            }

            const before = getRecordText(recordsStore, setName, id) ?? null;
            const after = ops.get(setName)?.get(id) ?? null;

            if (
              spec.ownerField !== undefined &&
              (readRecordOwner(after, spec.ownerField) !== confined.authorId ||
                (before !== null &&
                  readRecordOwner(before, spec.ownerField) !==
                    confined.authorId))
            ) {
              refuseWritePolicy('records.put');
            }
            const changedKeys =
              before !== null && after !== null
                ? diffRecordJsonFieldKeys(before, after)
                : Object.keys(materialized);

            for (const key of changedKeys) {
              if (before === null && key === spec.ownerField) continue;
              if (!isRecordFieldSuggestWritable(spec, key)) {
                refuseWritePolicy('records.put');
              }
            }
            if (
              spec.namedBy !== undefined &&
              before !== null &&
              before !== after
            ) {
              refuseWritePolicy('records.put');
            }
          }

          applyRecordChange(
            editor,
            createInternalDocumentChange(new Map(), {
              records: ops,
            })
          );
        });
      },
    };

    return Object.freeze(recordsApi);
  })();
};

export const createTxRootsApi = <V extends Value>(ctx: TxExecContext<V>) => {
  const {
    lens,
    owner: editor,
    ownerState,
    runActive,
    runRootScoped,
    runTargetMutation,
    state,
  } = ctx;

  const forkRoot = <TRoot extends RootKey>(
    root: NamedRootKey<TRoot>,
    options: Readonly<{ at: NodeTarget; slot: string }>
  ) => {
    runRootScoped(() => {
      if (activeProposeOnly(editor)) {
        refuseWritePolicy('roots.fork');
      }
      requireMutableRoot(root);
      const documentRoots = getEditorDocumentRoots(editor);

      if (
        Object.hasOwn(documentRoots, root) ||
        takenRootNames(editor).has(root)
      ) {
        throw new Error(`Cannot fork into existing editor root "${root}".`);
      }

      let resolvedHit = false;

      runTargetMutation({ at: options.at }, (resolved) => {
        const resolvedAt = resolved?.at;
        const entry = resolvedAt ? ownerState.nodes.get(resolvedAt) : undefined;

        if (!entry || !NodeApi.isElement(entry[0])) {
          throw new Error(
            `Cannot fork content root slot "${options.slot}" without a valid element target.`
          );
        }

        resolvedHit = true;

        const [node, path] = entry;
        const activeRoot = getCurrentChildrenRoot(editor);
        const schema = getEditorSchema(editor);
        const owned = schema
          .getElementOwnedRoots(node)
          .find((item) => item.slot === options.slot);

        if (!owned) {
          throw new Error(
            `Element at [${path.join(', ')}] holds no declared content root in slot "${options.slot}".`
          );
        }

        const sourceChildren = Object.hasOwn(documentRoots, owned.root)
          ? documentRoots[owned.root]
          : undefined;

        if (sourceChildren === undefined) {
          throw new Error(`Cannot fork missing content root "${owned.root}".`);
        }

        const elementKey = getNodeKey(editor, path);
        const currentSelection = getCurrentSelection(editor);
        const currentSelectionRoot = getCurrentSelectionRoot(editor);
        const rootEntries = readRootEntries(editor);
        const pendingOrphaned = new Set(getPendingOrphanedRoots(editor));
        const ownedEntry = rootEntries.find((item) => item.root === owned.root);
        const hasOtherHolder =
          ownedEntry?.owners.some(
            (owner) =>
              !pendingOrphaned.has(owner.root ?? MAIN_ROOT_KEY) &&
              ((owner.root ?? MAIN_ROOT_KEY) !== activeRoot ||
                !PathApi.equals(owner.path, path) ||
                owner.slot !== options.slot)
          ) ?? false;
        const rootRemap = new Map<string, string>([[owned.root, root]]);
        let renewedContent: readonly Descendant[] = sourceChildren;
        let copiedExclusiveRoots: Readonly<
          Record<string, readonly Descendant[]>
        > = {};

        if (hasOtherHolder) {
          const usedRoots = takenRootNames(editor);
          const exclusiveRoots = new Map<string, string>();
          const ownRoots = new Map<string, readonly Descendant[]>();

          usedRoots.add(root);

          const preparedContent = prepareCopiedRootContent(
            editor,
            sourceChildren,
            owned.root,
            {
              exclusiveRoots,
              ownership: new Map(),
              ownRoots,
              readRoot: (name) =>
                Object.hasOwn(documentRoots, name)
                  ? documentRoots[name]
                  : undefined,
              sharedRoots: 'keep',
              usedRoots,
            }
          );

          if (!preparedContent) {
            throw new Error(`Cannot fork content root "${owned.root}".`);
          }

          const whole = ContentSlice.fromJSON<V>({
            content: preparedContent,
            openEnd: 0,
            openStart: 0,
            roots: Object.fromEntries(ownRoots),
          });
          const renewed = renewCopy(editor, whole)?.slice ?? whole;

          renewedContent = renewed.content;
          copiedExclusiveRoots = renewed.roots ?? {};
          for (const [from, to] of exclusiveRoots) {
            rootRemap.set(from, to);
          }
        }

        let selectionRoot: string | null = null;

        if (currentSelection) {
          switch (currentSelection.kind) {
            case 'node':
            case 'grid': {
              const candidate = currentSelection.root ?? currentSelectionRoot;

              if (rootRemap.has(candidate)) selectionRoot = candidate;
              break;
            }

            case 'multi-range': {
              const firstRange = currentSelection.ranges[0];
              const candidate = firstRange.anchor.root ?? currentSelectionRoot;
              const allSameRoot = currentSelection.ranges.every(
                (range) =>
                  (range.anchor.root ?? currentSelectionRoot) === candidate &&
                  (range.focus.root ?? currentSelectionRoot) === candidate
              );

              if (allSameRoot && rootRemap.has(candidate)) {
                selectionRoot = candidate;
              }
              break;
            }

            case 'record': {
              break;
            }

            case 'text': {
              const anchorRoot =
                currentSelection.anchor.root ?? currentSelectionRoot;
              const focusRoot =
                currentSelection.focus.root ?? currentSelectionRoot;

              if (anchorRoot === focusRoot && rootRemap.has(anchorRoot)) {
                selectionRoot = anchorRoot;
              }
              break;
            }

            default: {
              const _exhaustive: never = currentSelection;

              void _exhaustive;
            }
          }
        }

        const hostDecision =
          hasOtherHolder && selectionRoot && elementKey
            ? querySlotCarryHosts(editor, {
                elementKey,
                oldRoot: owned.root,
                selectionRoot,
                slot: options.slot,
              })
            : 'unshown';

        withRenewalOff(editor, () => {
          const snapshot = getTransactionSnapshot(editor);
          const createCopiedRoot = (
            name: string,
            children: readonly Descendant[]
          ) => {
            applyDocumentChangeStep(
              editor,
              getActiveDocumentChangeBuilder(editor).createRoot(name, children)
            );
            snapshot?.contentSliceRoots.add(name);
          };

          for (const [copyName, copyChildren] of Object.entries(
            copiedExclusiveRoots
          )) {
            createCopiedRoot(copyName, copyChildren);
          }
          createCopiedRoot(root, renewedContent);

          const rawChildRoots =
            'childRoots' in node ? node.childRoots : undefined;
          const existingChildRoots =
            typeof rawChildRoots === 'object' && rawChildRoots !== null
              ? (rawChildRoots as Readonly<Record<string, string>>)
              : {};

          applyDocumentChangeStep(
            editor,
            getActiveDocumentChangeBuilder(editor).setNodes(activeRoot, [
              {
                newProperties: {
                  childRoots: {
                    ...existingChildRoots,
                    [options.slot]: root,
                  },
                },
                path,
                properties:
                  rawChildRoots === undefined
                    ? {}
                    : { childRoots: existingChildRoots },
              },
            ])
          );

          if (snapshot && elementKey && hasSlotCarryHosts(editor)) {
            const keyRemap = new Map<string, string>();
            const collectForkElementKeys = (
              fromRoot: string,
              toRoot: string,
              nodes: readonly Descendant[],
              prefix: readonly number[] = []
            ) => {
              nodes.forEach((child, index) => {
                if (!NodeApi.isElement(child)) return;

                const childPath = [...prefix, index];

                if (schema.getElementOwnedRoots(child).length > 0) {
                  const fromKey = withEditorRootChildren(editor, fromRoot, () =>
                    getNodeKey(editor, childPath)
                  );
                  const toKey = withEditorRootChildren(editor, toRoot, () =>
                    getNodeKey(editor, childPath)
                  );

                  if (fromKey && toKey) {
                    keyRemap.set(fromKey, toKey);
                  }
                }

                collectForkElementKeys(
                  fromRoot,
                  toRoot,
                  child.children,
                  childPath
                );
              });
            };

            for (const [fromRoot, toRoot] of rootRemap) {
              const fromNodes = Object.hasOwn(documentRoots, fromRoot)
                ? documentRoots[fromRoot]
                : undefined;

              if (fromNodes) {
                collectForkElementKeys(fromRoot, toRoot, fromNodes);
              }
            }

            snapshot.slotForks.push({
              elementKey,
              keyRemap,
              newRoot: root,
              oldRoot: owned.root,
              slot: options.slot,
            });
          }

          if (!hasOtherHolder) {
            applyDocumentChangeStep(
              editor,
              getActiveDocumentChangeBuilder(editor).deleteRoot(owned.root)
            );
          }

          if (renewedContent.length === 0) {
            applyTransactionSpec(
              editor,
              createRootFitTransactionSpec(editor, root, [])
            );
          }
        });

        if (currentSelection && selectionRoot) {
          const nextRoot = rootRemap.get(selectionRoot);

          if (nextRoot && (hostDecision === 'carry' || !hasOtherHolder)) {
            const isRangeValidInNextRoot = (range: {
              anchor: { offset: number; path: Path };
              focus: { offset: number; path: Path };
            }) => {
              const anchorEntry = ownerState.nodes.get(range.anchor.path);
              const focusEntry = ownerState.nodes.get(range.focus.path);

              return (
                !!anchorEntry &&
                !!focusEntry &&
                NodeApi.isText(anchorEntry[0]) &&
                NodeApi.isText(focusEntry[0]) &&
                range.anchor.offset >= 0 &&
                range.anchor.offset <= anchorEntry[0].text.length &&
                range.focus.offset >= 0 &&
                range.focus.offset <= focusEntry[0].text.length
              );
            };

            switch (currentSelection.kind) {
              case 'node': {
                const pathsValid = withEditorRootChildren(
                  editor,
                  nextRoot,
                  () =>
                    currentSelection.paths.every((targetPath) =>
                      Boolean(ownerState.nodes.get(targetPath))
                    )
                );

                if (pathsValid) {
                  ctx
                    .getTxRecord()
                    .selection.set(
                      normalizeSelectionRoot(currentSelection, nextRoot)
                    );
                }
                break;
              }

              case 'grid': {
                const gridValid = withEditorRootChildren(
                  editor,
                  nextRoot,
                  () =>
                    Boolean(
                      ownerState.nodes.get(currentSelection.anchorCellPath)
                    ) &&
                    Boolean(
                      ownerState.nodes.get(currentSelection.focusCellPath)
                    )
                );

                if (gridValid) {
                  ctx
                    .getTxRecord()
                    .selection.set(
                      normalizeSelectionRoot(currentSelection, nextRoot)
                    );
                }
                break;
              }

              case 'multi-range': {
                const allValid = withEditorRootChildren(editor, nextRoot, () =>
                  currentSelection.ranges.every((range) =>
                    isRangeValidInNextRoot(range)
                  )
                );

                if (allValid) {
                  ctx
                    .getTxRecord()
                    .selection.set(
                      normalizeSelectionRoot(currentSelection, nextRoot)
                    );
                } else {
                  const fallbackStart = withEditorRootChildren(
                    editor,
                    nextRoot,
                    () => ownerState.points.start([])
                  );

                  if (fallbackStart) {
                    ctx.getTxRecord().selection.set({
                      anchor: { ...fallbackStart, root: nextRoot },
                      focus: { ...fallbackStart, root: nextRoot },
                    });
                  }
                }
                break;
              }

              case 'record': {
                break;
              }

              case 'text': {
                const rangeValid = withEditorRootChildren(
                  editor,
                  nextRoot,
                  () => isRangeValidInNextRoot(currentSelection)
                );

                if (rangeValid) {
                  const { marks } = currentSelection;

                  ctx
                    .getTxRecord()
                    .selection.set(
                      normalizeSelectionRoot(currentSelection, nextRoot)
                    );
                  if (marks) {
                    setCurrentMarks(editor, marks);
                  }
                } else {
                  const fallbackStart = withEditorRootChildren(
                    editor,
                    nextRoot,
                    () => ownerState.points.start([])
                  );

                  if (fallbackStart) {
                    ctx.getTxRecord().selection.set({
                      anchor: { ...fallbackStart, root: nextRoot },
                      focus: { ...fallbackStart, root: nextRoot },
                    });
                  }
                }
                break;
              }

              default: {
                const _exhaustive: never = currentSelection;

                void _exhaustive;
              }
            }
          }
        }
      });

      if (!resolvedHit) {
        throw new Error(
          `Cannot fork content root slot "${options.slot}" at missing element.`
        );
      }
    });
  };

  if (lens) {
    return Object.freeze(
      Object.assign(() => runActive(() => state.roots()), lens.roots)
    );
  }

  return Object.freeze(
    Object.assign(() => runActive(() => state.roots()), {
      create: <TRoot extends RootKey>(
        root: NamedRootKey<TRoot>,
        children: V
      ) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('roots.create');
          }
          requireMutableRoot(root);
          if (
            Object.hasOwn(getEditorDocumentRoots(editor), root) ||
            takenRootNames(editor).has(root)
          ) {
            throw new Error(`Cannot create existing editor root "${root}".`);
          }

          applyTransactionSpec(
            editor,
            createRootFitTransactionSpec(editor, root, children)
          );
        });
      },
      delete: <TRoot extends RootKey>(root: NamedRootKey<TRoot>) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('roots.delete');
          }
          requireMutableRoot(root);
          const roots = getEditorDocumentRoots(editor);
          const children = readNamedRootChildren(roots, root);

          if (children === undefined) {
            throw new Error(`Cannot delete missing editor root "${root}".`);
          }

          applyDocumentChangeStep(
            editor,
            getActiveDocumentChangeBuilder(editor).deleteRoot(root)
          );
        });
      },
      fork: forkRoot,
      replace: <TRoot extends RootKey>(
        root: NamedRootKey<TRoot>,
        children: V
      ) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('roots.replace');
          }
          requireMutableRoot(root);
          const roots = getEditorDocumentRoots(editor);
          const previousChildren = readNamedRootChildren(roots, root);

          if (previousChildren === undefined) {
            throw new Error(`Cannot replace missing editor root "${root}".`);
          }

          applyTransactionSpec(
            editor,
            createRootFitTransactionSpec(editor, root, children)
          );
        });
      },
    })
  );
};

export const replaceTransactionValue = <V extends Value>(
  ctx: TxExecContext<V>,
  rawInput: SnapshotInput<V>,
  options?: ValueReplaceOptions
): void => {
  const { lens, owner: editor, runActive, scope, state } = ctx;

  if (lens) {
    lens.replaceValue(rawInput, (prepared) => {
      replaceTransactionValue({ ...ctx, lens: undefined }, prepared, options);
    });
    return;
  }

  if (!scope) {
    runActive(() => {
      if (activeProposeOnly(editor)) {
        refuseWritePolicy('value.replace');
      }
      replaceSnapshot(editor, rawInput, options);
    });
    return;
  }

  runActive(() => {
    if (isProposeOnlyPresentation(scope.presentation)) {
      refuseWritePolicy('value.replace');
    }
    if (options?.records === 'replace') {
      if (scope.root !== MAIN_ROOT_KEY) {
        throw new Error(
          'Cannot replace document records through a named-root view.'
        );
      }
      runRootTransform(editor, scope, () => {
        replaceTransformedSnapshot(editor, rawInput, undefined, options);
      });
      return;
    }
    if (isEnvelopeInput(rawInput)) {
      throw new Error(
        'A persisted document envelope can replace only the complete editor, not one editor view root.'
      );
    }
    const input = readDocumentRecord(
      rawInput,
      EDITOR_ROOT_SNAPSHOT_FIELDS,
      rejectRootSnapshot
    ) as Readonly<{
      children: V | readonly Descendant[];
      selection?: PersistedSelection;
    }>;

    runRootTransform(editor, scope, () => {
      const value = getEditorDocumentValue(editor);
      const selectionInput = input.selection;
      const rawSelection: unknown = selectionInput;
      const selection =
        selectionInput &&
        selectionInput !== 'start' &&
        selectionInput !== 'end' &&
        scope.root !== MAIN_ROOT_KEY
          ? SelectionApi.isSelection(selectionInput)
            ? normalizeSelectionRoot(selectionInput, scope.root)
            : RangeApi.isRange(rawSelection)
              ? SelectionApi.text({
                  anchor: {
                    ...rawSelection.anchor,
                    root: scope.root,
                  },
                  focus: { ...rawSelection.focus, root: scope.root },
                })
              : selectionInput
          : selectionInput;

      // A replacement that names no records keeps the editor's.
      const { records: _records, ...content } = value;
      const scopedInput: SnapshotInput<V> = {
        ...(scope.root === MAIN_ROOT_KEY
          ? { ...content, children: input.children }
          : {
              ...content,
              roots: {
                ...content.roots,
                [scope.root]: input.children,
              },
            }),
        selection:
          input.selection === 'start' || input.selection === 'end'
            ? null
            : selection,
      };
      replaceTransformedSnapshot(editor, scopedInput, scope.root);

      if (input.selection === 'start' || input.selection === 'end') {
        const point =
          input.selection === 'start'
            ? state.points.start([])
            : state.points.end([]);

        if (point) ctx.getTxRecord().selection.set(point);
      }
    });
  });
};
