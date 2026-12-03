import type {
  AnyEditor as Editor,
  EditorDocumentValue,
} from '../interfaces/editor';
import { ElementApi, type Element } from '../interfaces/element';
import type { EditorJsonValue } from '../interfaces/json';
import { EditorLensError } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { getDefined } from '../internal/get-defined';
import {
  DocumentChange,
  createV4DocumentChange,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  getV4Steps,
} from './change/document-change';
import { cloneJson, jsonEqual } from './change/json';
import type { JsonElementNode, JsonEditorValue } from './change/tokens';
import { applyV4Steps } from './change/v4/apply';
import {
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4Place,
  type V4PropDelta,
  type V4RecordStep,
  type V4Step,
} from './change/v4/types';
import type {
  ActiveLensDraftScope,
  LensProjectionSnapshot,
  LensSession,
} from './lens-runtime';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import { materializeRecordForPut } from './record-schema';
import {
  type RecordOps,
  type RecordStore,
  NO_RECORD_OPS,
  getRecordSetVersion,
  getValueRecords,
  hasRecord,
  readRecord,
} from './record-store';
import { EditorReadOnlyError } from './refusal';

const collectElementIds = (
  children: readonly Descendant[],
  out: Set<string>
): void => {
  for (const node of children) {
    if (!ElementApi.isElement(node)) continue;
    const { id } = node as Readonly<{ id?: unknown }>;

    if (typeof id === 'string' && id.length > 0) out.add(id);
    collectElementIds(node.children, out);
  }
};

const collectVisibleElementIds = (
  snap: LensProjectionSnapshot
): ReadonlySet<string> => {
  const ids = new Set<string>();

  for (const root of snap.visibleRoots) {
    const mapping = snap.rootMappings.get(root);

    if (!mapping || mapping.missingSubtree) continue;
    collectElementIds(mapping.projectedChildren, ids);
  }

  return ids;
};

const findTopLevelElementIdIndex = (
  children: readonly Descendant[],
  targetId: string
): number => {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (
      child &&
      ElementApi.isElement(child) &&
      (child as Readonly<{ id?: unknown }>).id === targetId
    ) {
      return i;
    }
  }

  return -1;
};

const findElementByIdInDoc = (
  doc: EditorDocumentValue,
  targetId: string
): Readonly<{ root: string; topIndex: number }> | null => {
  const checkRoot = (root: string, children: readonly Descendant[]) => {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];

      if (!child || !ElementApi.isElement(child)) continue;
      const ids = new Set<string>();

      collectElementIds([child], ids);
      if (ids.has(targetId)) return { root, topIndex: i };
    }

    return null;
  };

  const inMain = checkRoot(MAIN_ROOT_KEY, doc.children);

  if (inMain) return inMain;
  if (doc.roots) {
    for (const [root, children] of Object.entries(doc.roots)) {
      const found = checkRoot(root, children);

      if (found) return found;
    }
  }

  return null;
};

const findChildIndexContainingId = (
  children: readonly Descendant[],
  targetId: string
): number => {
  const walk = (node: Descendant): boolean => {
    if (!ElementApi.isElement(node)) return false;
    if ((node as Readonly<{ id?: unknown }>).id === targetId) return true;

    return node.children.some(walk);
  };

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (child && walk(child)) return i;
  }

  return -1;
};

const makeWriteId = (seed: number) => `lens-lift:${seed}`;

/**
 * Lift a projected-space `DocumentChange` (recorded in lens-projected coordinates,
 * such as from `#3 lensView.branch().merge()` or projected `changes.apply`) into
 * a canonical `DocumentChange` bound to `canonicalBaseDoc`.
 *
 * - Maps `V4Place` root/index slots through `viewToCanonical` + `basePath` (for `subtree`).
 * - Rejects hidden targets, missing subtrees, gap-spanning joins, and read-only blocks.
 * - Converts mutable record `put` steps into field-granular `patch` steps over visible
 *   writable fields so hidden canonical fields and untouched CRDT `writeId`s survive intact.
 */
export const liftProjectedDocumentChange = (
  owner: Editor,
  session: LensSession,
  canonicalBaseDoc: EditorDocumentValue,
  canonicalBaseSession: RecordStore,
  projectedChange: DocumentChange,
  draftScope?: ActiveLensDraftScope
): DocumentChange => {
  if (projectedChange.empty) return DocumentChange.empty;
  if (session.isReadOnly()) {
    throw new EditorReadOnlyError(
      'Cannot apply changes through a read-only lens view.'
    );
  }

  const schema = getCompiledEditorSchema(owner);
  const baseSnap = session.project(
    canonicalBaseDoc,
    canonicalBaseSession,
    'stored'
  );
  const rawSteps = getV4Steps(projectedChange) ?? [];
  const rawRecordSteps = getV4RecordSteps(projectedChange) ?? [];
  const rawRecordOps = getInternalDocumentChangeRecords(projectedChange);

  // Track live canonical document as we lift steps sequentially so multi-step
  // projected changes (insert followed by edit/move) resolve newly introduced IDs.
  let curCanonicalDoc: EditorDocumentValue = canonicalBaseDoc;
  let curSnap: LensProjectionSnapshot = baseSnap;
  const liftedTreeSteps: V4Step[] = [];
  const liftedRecordSteps: V4RecordStep[] = [];
  let writeIdCounter = 0;

  const refreshSnap = (nextDoc: EditorDocumentValue) => {
    curCanonicalDoc = nextDoc;
    curSnap = session.project(curCanonicalDoc, canonicalBaseSession, 'stored');
  };

  const applyTreeStepToCursor = (step: V4Step) => {
    const applied = applyV4Steps(
      curCanonicalDoc as unknown as JsonEditorValue,
      [step]
    ) as unknown as EditorDocumentValue;

    refreshSnap(applied);
  };

  const assertVisibleTargetId = (
    id: string,
    introducedIds: ReadonlySet<string>
  ) => {
    if (introducedIds.has(id)) return;
    const visibleIds = collectVisibleElementIds(curSnap);

    if (!visibleIds.has(id)) {
      throw new EditorLensError(
        'hidden-target',
        `Target element "${id}" is not visible in this lens.`
      );
    }

    const located = findElementByIdInDoc(curCanonicalDoc, id);

    if (located) {
      const mapping = curSnap.rootMappings.get(located.root);

      if (mapping && mapping.basePath.length === 0) {
        session.assertBlocksWritable([located.topIndex], located.root, curSnap);
      } else if (mapping && mapping.basePath.length > 0) {
        // Inside subtree: verify block writability of the subtree child holding `id` (or its descendant).
        const childIdx = findChildIndexContainingId(
          mapping.canonicalChildren,
          id
        );

        if (childIdx !== -1) {
          session.assertBlocksWritable([childIdx], located.root, curSnap);
        }
      }
    }
  };

  const liftPlace = (
    place: V4Place,
    introducedIds: ReadonlySet<string>
  ): V4Place => {
    if ('root' in place) {
      const { root } = place;
      const mapping = curSnap.rootMappings.get(root);

      if (!curSnap.visibleRoots.has(root)) {
        throw new EditorLensError(
          'hidden-target',
          `Root "${root}" is hidden by this lens.`
        );
      }
      if (!mapping || mapping.missingSubtree) {
        throw new EditorLensError(
          'subtree-missing',
          'Focused subtree container is missing.'
        );
      }

      const liftedPath = session.liftViewPath(
        [place.index],
        'insert',
        root,
        curSnap
      );

      if (mapping.basePath.length > 0 && mapping.subtreeId) {
        return {
          id: mapping.subtreeId,
          index: getDefined(liftedPath.at(-1)),
        };
      }

      return {
        index: getDefined(liftedPath[0]),
        root,
      };
    }

    assertVisibleTargetId(place.id, introducedIds);
    return place;
  };

  const introducedIds = new Set<string>();

  for (const step of rawSteps) {
    if (step.op === 'patch_record') {
      continue;
    }

    if (session.isBlocksReadOnly()) {
      throw new EditorReadOnlyError(
        'Cannot edit blocks through a read-only lens view.'
      );
    }

    switch (step.op) {
      case 'create_root': {
        if (!session.canCreateRoot(step.root)) {
          throw new EditorLensError(
            'create-denied',
            `Lens forbids creating root "${step.root}".`
          );
        }
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'delete_root': {
        if (!session.canDeleteRoot(step.root)) {
          throw new EditorLensError(
            'delete-denied',
            `Lens forbids deleting root "${step.root}".`
          );
        }
        const mapping = curSnap.rootMappings.get(step.root);

        if (
          mapping &&
          (mapping.hiddenIndices.length > 0 || mapping.basePath.length > 0)
        ) {
          throw new EditorLensError(
            'non-interference',
            `Cannot delete root "${step.root}" while it contains hidden blocks.`
          );
        }
        if (mapping && mapping.viewToCanonical.length > 0) {
          session.assertBlocksRemovable(
            mapping.viewToCanonical,
            step.root,
            curSnap
          );
        }
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'insert_node': {
        const to = liftPlace(step.to, introducedIds);
        const root = 'root' in step.to ? step.to.root : MAIN_ROOT_KEY;
        const [prepared] = session.prepareInsertedBlocks(
          [step.node as unknown as Element],
          root,
          curSnap
        );
        const lifted: V4Step = {
          node: prepared as unknown as JsonElementNode,
          op: 'insert_node',
          to,
        };

        collectElementIds([prepared], introducedIds);
        liftedTreeSteps.push(lifted);
        applyTreeStepToCursor(lifted);
        break;
      }
      case 'move_node': {
        assertVisibleTargetId(step.id, introducedIds);
        const to = liftPlace(step.to, introducedIds);
        const lifted: V4Step = {
          id: step.id,
          op: 'move_node',
          to,
        };

        liftedTreeSteps.push(lifted);
        applyTreeStepToCursor(lifted);
        break;
      }
      case 'remove_node': {
        assertVisibleTargetId(step.id, introducedIds);
        const located = findElementByIdInDoc(curCanonicalDoc, step.id);

        if (located) {
          const mapping = curSnap.rootMappings.get(located.root);

          if (mapping) {
            const topCanonical = findTopLevelElementIdIndex(
              mapping.canonicalChildren,
              step.id
            );

            if (topCanonical !== -1) {
              session.assertBlocksRemovable(
                [topCanonical],
                located.root,
                curSnap
              );
            }
          }
        }
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'join_nodes': {
        assertVisibleTargetId(step.source, introducedIds);
        assertVisibleTargetId(step.target, introducedIds);

        // Verify adjacency in canonical tree (cannot join across a hidden block gap,
        // both at root level and directly inside a focused subtree container).
        const locA = findElementByIdInDoc(curCanonicalDoc, step.target);
        const locB = findElementByIdInDoc(curCanonicalDoc, step.source);

        if (locA && locB && locA.root === locB.root) {
          const mapping = curSnap.rootMappings.get(locA.root);
          const idxA = mapping
            ? findChildIndexContainingId(mapping.canonicalChildren, step.target)
            : locA.topIndex;
          const idxB = mapping
            ? findChildIndexContainingId(mapping.canonicalChildren, step.source)
            : locB.topIndex;

          if (idxA !== -1 && idxB !== -1 && Math.abs(idxA - idxB) > 1) {
            throw new EditorLensError(
              'gap-spanning-write',
              'Cannot join blocks across a hidden block gap.'
            );
          }
        }
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'split_node': {
        assertVisibleTargetId(step.id, introducedIds);
        introducedIds.add(step.newId);
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        assertVisibleTargetId(step.target, introducedIds);
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'set_props': {
        assertVisibleTargetId(step.id, introducedIds);
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'wrap_inline': {
        assertVisibleTargetId(step.target, introducedIds);
        collectElementIds([step.node as unknown as Descendant], introducedIds);
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
      case 'unwrap_inline': {
        assertVisibleTargetId(step.id, introducedIds);
        assertVisibleTargetId(step.parent, introducedIds);
        liftedTreeSteps.push(step);
        applyTreeStepToCursor(step);
        break;
      }
    }
  }

  // Lift V4 record steps (preserving hidden canonical fields on existing mutable rows!).
  const canonicalDocRecords = getValueRecords(canonicalBaseDoc);
  const allRecordSteps =
    rawRecordSteps.length > 0
      ? rawRecordSteps
      : rawSteps.filter((s): s is V4RecordStep => s.op === 'patch_record');

  // Track in-flight record state across multiple record steps within one change
  // so creating then patching/dropping a record in the same change sees the new row.
  const inFlightVisible = new Map<
    string,
    Map<string, Readonly<Record<string, EditorJsonValue>> | null>
  >();
  const getInFlightVisible = (
    setName: string,
    id: string
  ): Readonly<Record<string, EditorJsonValue>> | undefined => {
    const setMap = inFlightVisible.get(setName);

    if (setMap?.has(id)) {
      return setMap.get(id) ?? undefined;
    }

    return baseSnap.recordsApi.get(setName, id) as
      | Readonly<Record<string, EditorJsonValue>>
      | undefined;
  };
  const setInFlightVisible = (
    setName: string,
    id: string,
    rec: Readonly<Record<string, EditorJsonValue>> | null
  ) => {
    let setMap = inFlightVisible.get(setName);

    if (!setMap) {
      setMap = new Map();
      inFlightVisible.set(setName, setMap);
    }
    setMap.set(id, rec);
  };
  const applyDeltaToVisible = (
    before: Readonly<Record<string, EditorJsonValue>>,
    delta: V4PropDelta
  ): Readonly<Record<string, EditorJsonValue>> => {
    const next: Record<string, EditorJsonValue> = { ...before };

    if (delta.set) {
      for (const [k, v] of Object.entries(delta.set)) {
        next[k] = cloneJson(v) as EditorJsonValue;
      }
    }
    if (delta.unset) {
      for (const k of delta.unset) delete next[k];
    }
    if (delta.add) {
      for (const [k, items] of Object.entries(delta.add)) {
        const cur = Array.isArray(next[k])
          ? [...(next[k] as EditorJsonValue[])]
          : [];

        for (const item of items) {
          if (!cur.some((e) => jsonEqual(e, item))) {
            cur.push(cloneJson(item) as EditorJsonValue);
          }
        }
        next[k] = cur;
      }
    }
    if (delta.remove) {
      for (const [k, items] of Object.entries(delta.remove)) {
        const cur = Array.isArray(next[k])
          ? (next[k] as EditorJsonValue[])
          : [];

        next[k] = cur.filter((e) => !items.some((r) => jsonEqual(e, r)));
      }
    }

    return Object.freeze(next);
  };

  for (const step of allRecordSteps) {
    const setName = step.recordSet;

    if (setName === V4_RECORD_META_SET) continue;
    if (setName === V4_REGISTER_SET) {
      if (session.getStateFieldsPolicy() !== 'passthrough') {
        throw new EditorLensError(
          'write-denied',
          'Lens forbids mutating shared stateFields.'
        );
      }
      liftedRecordSteps.push(step);
      continue;
    }

    const compiledSet = schema?.recordSets.get(setName);
    const policy =
      baseSnap.recordPolicies.get(setName) ??
      session.resolveRecordSetPolicy(setName, schema);

    if (policy.mode === 'deny') {
      throw new EditorLensError(
        'write-denied',
        `Record set "${setName}" is not writable through this lens.`
      );
    }
    if (policy.mode === 'read-only') {
      throw new EditorReadOnlyError(
        `Record set "${setName}" is read-only in this lens.`
      );
    }

    const inFlightMap = inFlightVisible.get(setName);
    const createdInFlight =
      inFlightMap?.has(step.id) === true && inFlightMap.get(step.id) !== null;
    const droppedInFlight =
      inFlightMap?.has(step.id) === true && inFlightMap.get(step.id) === null;
    const canonicalExists =
      !droppedInFlight &&
      (createdInFlight || hasRecord(canonicalDocRecords, setName, step.id));
    const beforeVisible = getInFlightVisible(setName, step.id);

    if (step.action === 'drop') {
      if (!beforeVisible) {
        throw new EditorLensError(
          'write-denied',
          `Record "${step.id}" in "${setName}" is not visible in this lens.`
        );
      }
      if (!policy.allowDelete) {
        throw new EditorLensError(
          'delete-denied',
          `Deleting records in "${setName}" is denied by this lens.`
        );
      }
      session.runStageRecordAdmit(
        setName,
        step.id,
        'drop',
        beforeVisible,
        undefined,
        Object.keys(beforeVisible).sort(),
        policy,
        baseSnap
      );
      if (draftScope) {
        let drops = draftScope.authorizedRecordDrops.get(setName);

        if (!drops) {
          drops = new Set();
          draftScope.authorizedRecordDrops.set(setName, drops);
        }
        drops.add(step.id);
      }
      setInFlightVisible(setName, step.id, null);
      liftedRecordSteps.push({
        action: 'drop',
        id: step.id,
        op: 'patch_record',
        recordSet: setName,
        writeId: makeWriteId((writeIdCounter += 1)),
      });
      continue;
    }

    if (step.action === 'patch') {
      if (!beforeVisible) {
        throw new EditorLensError(
          'write-denied',
          `Record "${step.id}" in "${setName}" is not visible in this lens.`
        );
      }
      const touched = new Set<string>([
        ...Object.keys(step.delta.set ?? {}),
        ...(step.delta.unset ?? []),
        ...Object.keys(step.delta.add ?? {}),
        ...Object.keys(step.delta.remove ?? {}),
      ]);

      for (const key of touched) {
        if (!session.isFieldWritableInPolicy(setName, key, policy, schema)) {
          throw new EditorLensError(
            'write-denied',
            `Field "${key}" on record set "${setName}" is not writable through this lens.`
          );
        }
      }
      const nextVisible = applyDeltaToVisible(beforeVisible, step.delta);

      session.runStageRecordAdmit(
        setName,
        step.id,
        'patch',
        beforeVisible,
        nextVisible,
        [...touched].sort(),
        policy,
        baseSnap
      );
      setInFlightVisible(setName, step.id, nextVisible);
      liftedRecordSteps.push({
        action: 'patch',
        delta: step.delta,
        id: step.id,
        op: 'patch_record',
        recordSet: setName,
        writeId: makeWriteId((writeIdCounter += 1)),
      });
      continue;
    }

    // step.action === 'put'
    if (canonicalExists && !beforeVisible) {
      throw new EditorLensError(
        'write-denied',
        `Cannot write record "${step.id}" in "${setName}" through this lens.`
      );
    }

    if (canonicalExists && beforeVisible) {
      // Convert existing-record put into a field-granular patch on visible writable fields
      // so hidden canonical fields are NEVER wiped!
      const setDelta: Record<string, EditorJsonValue> = {};
      const unsetKeys: string[] = [];
      const changedKeys: string[] = [];
      const allKeys = new Set([
        ...Object.keys(beforeVisible),
        ...Object.keys(step.record),
      ]);

      for (const key of allKeys) {
        const hadBefore = Object.hasOwn(beforeVisible, key);
        const hasAfter = Object.hasOwn(step.record, key);

        if (
          hadBefore &&
          hasAfter &&
          jsonEqual(beforeVisible[key], step.record[key])
        ) {
          continue;
        }
        if (!session.isFieldWritableInPolicy(setName, key, policy, schema)) {
          throw new EditorLensError(
            'write-denied',
            `Field "${key}" on record set "${setName}" is not writable through this lens.`
          );
        }
        changedKeys.push(key);
        if (hasAfter) {
          setDelta[key] = cloneJson(step.record[key]) as EditorJsonValue;
        } else {
          unsetKeys.push(key);
        }
      }

      if (changedKeys.length > 0) {
        const delta: V4PropDelta = {
          ...(Object.keys(setDelta).length > 0 ? { set: setDelta } : {}),
          ...(unsetKeys.length > 0 ? { unset: unsetKeys } : {}),
        };
        const nextVisible = applyDeltaToVisible(beforeVisible, delta);

        session.runStageRecordAdmit(
          setName,
          step.id,
          'patch',
          beforeVisible,
          nextVisible,
          changedKeys.sort(),
          policy,
          baseSnap
        );
        setInFlightVisible(setName, step.id, nextVisible);
        liftedRecordSteps.push({
          action: 'patch',
          delta,
          id: step.id,
          op: 'patch_record',
          recordSet: setName,
          writeId: makeWriteId((writeIdCounter += 1)),
        });
      }
      continue;
    }

    // New record creation via put (chains prepareCreate inner -> outer + admitWrite!)
    const { authorizedFields, prepared: preparedRec } =
      session.prepareRecordCreate(
        setName,
        step.id,
        step.record,
        policy,
        baseSnap
      );

    let finalPrepared = preparedRec;

    if (compiledSet) {
      finalPrepared = materializeRecordForPut(
        compiledSet,
        setName,
        step.id,
        finalPrepared
      );
      for (const key of Object.keys(finalPrepared)) authorizedFields.add(key);
    }

    if (draftScope) {
      let creates = draftScope.authorizedRecordCreates.get(setName);

      if (!creates) {
        creates = new Map();
        draftScope.authorizedRecordCreates.set(setName, creates);
      }
      creates.set(step.id, authorizedFields);
    }

    setInFlightVisible(setName, step.id, finalPrepared);
    liftedRecordSteps.push({
      action: 'put',
      id: step.id,
      op: 'patch_record',
      record: finalPrepared,
      recordSet: setName,
      writeId: makeWriteId((writeIdCounter += 1)),
    });
  }

  // Lift immutable RecordOps (non-mutable record sets).
  const liftedRecordOpsMap = new Map<string, Map<string, string | null>>();

  if (rawRecordOps && rawRecordOps.size > 0) {
    for (const [set, writes] of rawRecordOps) {
      const policy =
        baseSnap.recordPolicies.get(set) ??
        session.resolveRecordSetPolicy(set, schema);
      const canonicalVer = getRecordSetVersion(canonicalDocRecords, set);
      let outWrites: Map<string, string | null> | undefined;

      for (const [id, json] of writes) {
        if (json === null) {
          if (policy.mode !== 'write' || !policy.allowDelete) {
            throw new EditorLensError(
              'delete-denied',
              `Deleting records in "${set}" is denied by this lens.`
            );
          }
          const beforeImm = baseSnap.recordsApi.get(set, id) as
            | Readonly<Record<string, EditorJsonValue>>
            | undefined;

          if (!beforeImm) {
            throw new EditorLensError(
              'write-denied',
              `Record "${id}" in "${set}" is not visible in this lens.`
            );
          }
          session.runStageRecordAdmit(
            set,
            id,
            'drop',
            beforeImm,
            undefined,
            Object.keys(beforeImm).sort(),
            policy,
            baseSnap
          );
          if (draftScope) {
            let drops = draftScope.authorizedRecordDrops.get(set);

            if (!drops) {
              drops = new Set();
              draftScope.authorizedRecordDrops.set(set, drops);
            }
            drops.add(id);
          }
          outWrites ??= new Map();
          outWrites.set(id, null);
          continue;
        }

        if (policy.mode !== 'write') {
          throw new EditorLensError(
            'write-denied',
            `Record set "${set}" is not writable through this lens.`
          );
        }
        const existing = readRecord(canonicalVer, id);

        if (existing) {
          if (!baseSnap.recordsApi.has(set, id)) {
            throw new EditorLensError(
              'write-denied',
              `Cannot write record "${id}" in "${set}" through this lens.`
            );
          }
          continue;
        }
        const parsed = JSON.parse(json) as Readonly<Record<string, unknown>>;
        const { authorizedFields, prepared } = session.prepareRecordCreate(
          set,
          id,
          parsed,
          policy,
          baseSnap
        );

        if (draftScope) {
          let creates = draftScope.authorizedRecordCreates.get(set);

          if (!creates) {
            creates = new Map();
            draftScope.authorizedRecordCreates.set(set, creates);
          }
          creates.set(id, authorizedFields);
        }
        outWrites ??= new Map();
        outWrites.set(id, JSON.stringify(prepared));
      }

      if (outWrites && outWrites.size > 0) {
        liftedRecordOpsMap.set(set, outWrites);
      }
    }
  }

  const liftedRecordOps: RecordOps =
    liftedRecordOpsMap.size > 0 ? liftedRecordOpsMap : NO_RECORD_OPS;

  if (
    liftedTreeSteps.length === 0 &&
    liftedRecordSteps.length === 0 &&
    liftedRecordOps.size === 0
  ) {
    return DocumentChange.empty;
  }

  return createV4DocumentChange([...liftedTreeSteps, ...liftedRecordSteps], {
    records: liftedRecordOps,
  });
};
