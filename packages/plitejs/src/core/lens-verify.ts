import type { EditorDocumentValue } from '../interfaces/editor';
import {
  type Element,
  ElementApi,
  type ReadElement,
} from '../interfaces/element';
import { EditorLensError } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { getDefined } from '../internal/get-defined';
import { getLensIndexHost } from './active-scope';
import { hasAuthoredRuntime } from './authored-runtime';
import { type DocumentChange, getV4Steps } from './change/document-change';
import { DocumentIndex } from './change/document-index';
import { jsonEqual } from './change/json';
import { V4_RECORD_META_SET, V4_REGISTER_SET } from './change/v4/types';
import { collectAuthoredIdsInNodes } from './lens-elements';
import type { LensSession } from './lens-runtime';
import {
  collectProtectedSlices,
  verifyProtectedTextSlicesPreserved,
} from './lens-text-mask';
import {
  collectDocRootNames,
  createFallbackSchemaView,
  readElementAtPath,
  rootChildrenOfDoc,
} from './lens-tree-utils';
import type { LensProjectionSnapshot, LensRootMapping } from './lens-types';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import {
  AUTHORED_INTERNAL_RECORD_SETS,
  diffRecordJsonFieldKeys,
} from './record-policy';
import {
  EMPTY_RECORD_STORE,
  type RecordStore,
  applyRecordOps,
  getRecordIds,
  getRecordSetVersion,
  getRecordText,
  getValueRecords,
  readRecord,
  recordPut,
} from './record-store';
import { EditorReadOnlyError } from './refusal';
import { readExplicitSensitivityLabelFailClosed } from './sensitivity-document';

const getRegisteredLensIndexHost = () => getLensIndexHost();

/**
 * Verify that a canonical `(beforeDoc -> afterDoc)` + `(beforeSession -> afterSession)`
 * transition strictly obeys this lens's non-interference and write-policy invariants.
 */
export const verifyCanonicalTransition = (
  session: LensSession,
  beforeDoc: EditorDocumentValue,
  afterDoc: EditorDocumentValue,
  beforeSession: RecordStore,
  afterSession: RecordStore,
  change: DocumentChange,
  options?: Readonly<{
    afterMeta?: Readonly<Record<string, unknown>>;
    authorizedRecordCreates?: ReadonlyMap<
      string,
      ReadonlyMap<string, ReadonlySet<string>>
    >;
    authorizedRecordDrops?: ReadonlyMap<string, ReadonlySet<string>>;
    beforeMeta?: Readonly<Record<string, unknown>>;
    beforeSnapshot?: LensProjectionSnapshot;
  }>
): void => {
  const schema = getCompiledEditorSchema(session.owner);
  const beforeSnap =
    options?.beforeSnapshot ??
    session.project(beforeDoc, beforeSession, 'stored');

  // 1. Local `meta` check (use explicit draft meta when provided because
  // `snapshot.builder.value` omits local `meta` during commit preparation).
  const stateFieldsPolicy = session.getStateFieldsPolicy();
  const beforeMeta =
    options && 'beforeMeta' in options ? options.beforeMeta : beforeDoc.meta;
  const afterMeta =
    options && 'afterMeta' in options ? options.afterMeta : afterDoc.meta;

  if (
    stateFieldsPolicy !== 'passthrough' &&
    !jsonEqual(beforeMeta ?? null, afterMeta ?? null)
  ) {
    throw new EditorLensError(
      'non-interference',
      'Lens forbids mutating editor stateFields metadata.'
    );
  }

  // 2. Roots check: no hidden root (including hidden owned content roots) created, deleted, or modified
  const beforeRootNames = new Set(collectDocRootNames(beforeDoc));
  const afterRootNames = new Set(collectDocRootNames(afterDoc));
  const allRootNames = new Set([...beforeRootNames, ...afterRootNames]);
  const hasPerBlockWriteGuards = session.internal.stages.some(
    (s) =>
      s.blocks?.writable !== undefined ||
      s.blocks?.canRemove !== undefined ||
      s.blocks?.admitWrite !== undefined
  );

  for (const root of allRootNames) {
    const existedBefore = beforeRootNames.has(root);
    const existsAfter = afterRootNames.has(root);
    const beforeChildren = rootChildrenOfDoc(beforeDoc, root);
    const afterChildren = rootChildrenOfDoc(afterDoc, root);

    if (!session.isRootAllowedInSnapshot(root, beforeSnap)) {
      if (
        existedBefore !== existsAfter ||
        !jsonEqual(beforeChildren ?? null, afterChildren ?? null)
      ) {
        throw new EditorLensError(
          'non-interference',
          `Lens forbids modifying hidden root "${root}".`
        );
      }
      continue;
    }

    if (
      !existedBefore &&
      existsAfter &&
      !session.canCreateRoot(root, beforeSnap)
    ) {
      throw new EditorLensError(
        'create-denied',
        `Lens forbids creating root "${root}".`
      );
    }
    if (existedBefore && !existsAfter) {
      if (!session.canDeleteRoot(root, beforeSnap)) {
        throw new EditorLensError(
          'delete-denied',
          `Lens forbids deleting root "${root}".`
        );
      }
      const beforeMapping = beforeSnap.rootMappings.get(root);

      if (
        beforeMapping &&
        (beforeMapping.hiddenIndices.length > 0 ||
          beforeMapping.prunedCanonicalIndices.size > 0 ||
          beforeMapping.basePath.length > 0)
      ) {
        throw new EditorLensError(
          'non-interference',
          `Cannot delete root "${root}" while it contains hidden blocks.`
        );
      }
      if (beforeMapping && beforeMapping.viewToCanonical.length > 0) {
        session.assertBlocksRemovable(
          beforeMapping.viewToCanonical,
          root,
          beforeSnap
        );
      }
    }

    if (
      existedBefore &&
      existsAfter &&
      beforeChildren !== afterChildren &&
      !jsonEqual(beforeChildren, afterChildren)
    ) {
      if (session.isBlocksReadOnly()) {
        throw new EditorReadOnlyError(
          'Cannot edit blocks through a read-only lens view.'
        );
      }

      const mapping = beforeSnap.rootMappings.get(root);

      if (mapping) {
        if (mapping.missingSubtree) {
          throw new EditorLensError(
            'subtree-missing',
            'Cannot modify blocks when the focused subtree container is missing.'
          );
        }

        const verifyHoistSectionBounds = (
          beforeSibs: readonly Descendant[],
          afterSibs: readonly Descendant[]
        ) => {
          if (!mapping.hoistWritableSpan) return;
          const { endCanonical, startCanonical } = mapping.hoistWritableSpan;
          const trailingCount = beforeSibs.length - (endCanonical + 1);

          if (afterSibs.length < startCanonical + trailingCount) {
            throw new EditorLensError(
              'non-interference',
              'Lens forbids mutating or deleting siblings outside the hoisted section.'
            );
          }
          for (let i = 0; i < startCanonical; i += 1) {
            if (!jsonEqual(beforeSibs[i], afterSibs[i])) {
              throw new EditorLensError(
                'non-interference',
                'Lens forbids inserting or mutating siblings before the hoisted section.'
              );
            }
          }
          const afterTrailingStart = afterSibs.length - trailingCount;

          for (let t = 0; t < trailingCount; t += 1) {
            if (
              !jsonEqual(
                beforeSibs[endCanonical + 1 + t],
                afterSibs[afterTrailingStart + t]
              )
            ) {
              throw new EditorLensError(
                'non-interference',
                'Lens forbids inserting or mutating siblings after the hoisted section.'
              );
            }
          }
          if (mapping.protectedAnchorIds.size > 0) {
            const beforeSlice = beforeSibs.slice(
              startCanonical,
              endCanonical + 1
            );
            const writableSlice = afterSibs.slice(
              startCanonical,
              afterTrailingStart
            );

            for (const protectedId of mapping.protectedAnchorIds) {
              const existedInSpan = beforeSlice.some(
                (node) =>
                  ElementApi.isElement(node) &&
                  (node as Readonly<{ id?: unknown }>).id === protectedId
              );

              if (!existedInSpan) continue;
              const anchorAlive = writableSlice.some(
                (node) =>
                  ElementApi.isElement(node) &&
                  (node as Readonly<{ id?: unknown }>).id === protectedId
              );

              if (!anchorAlive) {
                throw new EditorLensError(
                  'delete-denied',
                  `Cannot remove or re-identify protected hoisted anchor "${protectedId}".`
                );
              }
            }
          }
        };

        if (mapping.basePath.length > 0) {
          // Subtree/nested-hoist containment: EVERYTHING outside the focused container's children
          // must be byte-for-byte identical between beforeChildren and afterChildren!
          const beforeContainer = readElementAtPath(
            beforeChildren ?? [],
            mapping.basePath
          );
          const afterContainer = readElementAtPath(
            afterChildren ?? [],
            mapping.basePath
          );

          if (
            !beforeContainer ||
            !afterContainer ||
            (mapping.parentContainerId !== undefined &&
              (afterContainer as Readonly<{ id?: unknown }>).id !==
                mapping.parentContainerId)
          ) {
            throw new EditorLensError(
              'non-interference',
              'Cannot remove or replace the focused hoist container.'
            );
          }

          // Compare trees outside the focused container's children by stripping
          // `children` on the container node at `basePath` on both sides.
          const maskContainer = (
            nodes: readonly Descendant[],
            path: Path,
            depth: number
          ): readonly Descendant[] => {
            const targetIdx = getDefined(path[depth]);

            return nodes.map((node, idx) => {
              if (idx !== targetIdx || !ElementApi.isElement(node)) {
                return node;
              }
              if (depth === path.length - 1) {
                return { ...node, children: [] };
              }

              return {
                ...node,
                children: maskContainer(node.children, path, depth + 1),
              };
            });
          };

          const maskedBefore = maskContainer(
            beforeChildren ?? [],
            mapping.basePath,
            0
          );
          const maskedAfter = maskContainer(
            afterChildren ?? [],
            mapping.basePath,
            0
          );

          if (!jsonEqual(maskedBefore, maskedAfter)) {
            throw new EditorLensError(
              'non-interference',
              'Lens forbids mutating blocks outside the focused hoist container.'
            );
          }

          verifyHoistSectionBounds(
            beforeContainer.children,
            afterContainer.children
          );

          // Also verify hidden subsequence inside the subtree container itself.
          if (mapping.hiddenIndices.length > 0) {
            verifyHiddenSubsequencePreserved(
              session,
              beforeContainer.children,
              afterContainer.children,
              mapping.hiddenIndices
            );
          }
          if (mapping.prunedCanonicalIndices.size > 0) {
            verifyPrunedContainersPreserved(
              session,
              beforeContainer.children,
              afterContainer.children,
              mapping.prunedCanonicalIndices
            );
          }
          if (hasPerBlockWriteGuards) {
            if (!jsonEqual(beforeContainer.children, afterContainer.children)) {
              session.assertEnclosingContainersWritable(root, beforeSnap);
            }
            verifyPerBlockWriteGuards(
              session,
              beforeContainer.children,
              afterContainer.children,
              mapping,
              root,
              beforeSnap
            );
          }
        } else {
          verifyHoistSectionBounds(beforeChildren ?? [], afterChildren ?? []);
          if (mapping.hiddenIndices.length > 0) {
            // Root-level filter: hidden blocks' ordered subsequence must survive byte-for-byte identical.
            verifyHiddenSubsequencePreserved(
              session,
              beforeChildren ?? [],
              afterChildren ?? [],
              mapping.hiddenIndices
            );
          }
          if (mapping.prunedCanonicalIndices.size > 0) {
            verifyPrunedContainersPreserved(
              session,
              beforeChildren ?? [],
              afterChildren ?? [],
              mapping.prunedCanonicalIndices
            );
          }
          if (hasPerBlockWriteGuards) {
            verifyPerBlockWriteGuards(
              session,
              beforeChildren ?? [],
              afterChildren ?? [],
              mapping,
              root,
              beforeSnap
            );
          }
        }
      }
    }
  }

  // 3. Records check (BOTH document store AND session store)
  const allowAuthoredInternal = hasAuthoredRuntime(session.owner);
  const verifyStore = (beforeStore: RecordStore, afterStore: RecordStore) => {
    if (beforeStore === afterStore) return;

    const setNames = new Set([
      ...Object.keys(beforeStore),
      ...Object.keys(afterStore),
    ]);

    for (const setName of setNames) {
      const beforeVer = getRecordSetVersion(beforeStore, setName);
      const afterVer = getRecordSetVersion(afterStore, setName);

      if (beforeVer === afterVer) continue;

      if (setName === V4_RECORD_META_SET) continue;
      if (allowAuthoredInternal && AUTHORED_INTERNAL_RECORD_SETS.has(setName)) {
        continue;
      }
      if (setName === V4_REGISTER_SET) {
        if (stateFieldsPolicy !== 'passthrough') {
          throw new EditorLensError(
            'non-interference',
            'Lens forbids mutating shared stateFields.'
          );
        }
        continue;
      }

      const policy =
        beforeSnap.recordPolicies.get(setName) ??
        session.resolveRecordSetPolicy(setName, schema);

      if (policy.mode !== 'write') {
        throw new EditorLensError(
          'non-interference',
          `Lens forbids modifying record set "${setName}".`
        );
      }

      const allIds = new Set([
        ...getRecordIds(beforeStore, setName),
        ...getRecordIds(afterStore, setName),
      ]);

      for (const id of allIds) {
        const beforeRaw = getRecordText(beforeStore, setName, id) ?? null;
        const afterRaw = getRecordText(afterStore, setName, id) ?? null;

        if (beforeRaw === afterRaw) continue;

        const existedBefore = beforeRaw !== null;
        const existsAfter = afterRaw !== null;
        const wasVisible = beforeSnap.recordsApi.has(setName, id);

        if (!existedBefore && existsAfter) {
          if (!policy.allowCreate) {
            throw new EditorLensError(
              'create-denied',
              `Lens forbids creating record "${id}" in "${setName}".`
            );
          }
          const changed = diffRecordJsonFieldKeys(beforeRaw, afterRaw);
          const authorizedCreateFields = options?.authorizedRecordCreates
            ?.get(setName)
            ?.get(id);

          for (const key of changed) {
            if (
              !authorizedCreateFields?.has(key) &&
              !session.isFieldWritableInPolicy(setName, key, policy, schema)
            ) {
              throw new EditorLensError(
                'non-interference',
                `Lens forbids setting field "${key}" on new record "${id}" in "${setName}".`
              );
            }
          }
          continue;
        }

        if (existedBefore && !existsAfter) {
          if (!wasVisible) {
            throw new EditorLensError(
              'non-interference',
              `Lens forbids dropping hidden record "${id}" in "${setName}".`
            );
          }
          if (
            !policy.allowDelete &&
            !options?.authorizedRecordDrops?.get(setName)?.has(id)
          ) {
            throw new EditorLensError(
              'delete-denied',
              `Lens forbids dropping record "${id}" in "${setName}".`
            );
          }
          continue;
        }

        // Existing record modified
        if (!wasVisible) {
          throw new EditorLensError(
            'non-interference',
            `Lens forbids modifying hidden record "${id}" in "${setName}".`
          );
        }

        const changed = diffRecordJsonFieldKeys(beforeRaw, afterRaw);

        for (const key of changed) {
          if (!session.isFieldWritableInPolicy(setName, key, policy, schema)) {
            throw new EditorLensError(
              'non-interference',
              `Lens forbids modifying non-writable field "${key}" on record "${id}" in "${setName}".`
            );
          }
        }
        if (
          policy.stageSensitivities.length > 0 &&
          beforeRaw !== null &&
          afterRaw !== null
        ) {
          const beforeParsed = JSON.parse(beforeRaw) as Readonly<
            Record<string, unknown>
          >;
          const afterParsed = JSON.parse(afterRaw) as Readonly<
            Record<string, unknown>
          >;

          for (const sens of policy.stageSensitivities) {
            if (sens.allowDeclassify) continue;
            const beforeLabel =
              readExplicitSensitivityLabelFailClosed(
                beforeParsed,
                sens.lattice,
                sens.labelProperty
              ) ?? sens.lattice.bottom;
            const afterLabel =
              readExplicitSensitivityLabelFailClosed(
                afterParsed,
                sens.lattice,
                sens.labelProperty
              ) ?? sens.lattice.bottom;

            if (!sens.lattice.dominates(afterLabel, beforeLabel)) {
              throw new EditorLensError(
                'write-denied',
                `Lens forbids declassifying record "${id}" in "${setName}".`
              );
            }
          }
        }
      }
    }
  };

  verifyStore(getValueRecords(beforeDoc), getValueRecords(afterDoc));
  verifyStore(beforeSession, afterSession);

  // 4. Complement provenance check for sub-block `text.mask` spans:
  // every protected canonical slice from `beforeDoc` must survive byte-identically
  // and remain covered by `text.mask` in `afterDoc` (blocking contextual regex
  // boundary unmasking, splits/joins/wraps/deletes that expose or destroy masked text).
  if (beforeSnap.elementTextMasks.size > 0) {
    const afterSnap = session.project(
      afterDoc,
      afterSession,
      beforeSnap.baseLane
    );
    const beforeSlices = collectProtectedSlices(beforeSnap.elementTextMasks);

    if (beforeSlices.size > 0) {
      const relocatedTargets = new Map<string, string[]>();
      const steps = getV4Steps(change) ?? [];

      for (const step of steps) {
        if (step.op === 'split_node') {
          const list = relocatedTargets.get(step.id) ?? [];

          list.push(step.newId);
          relocatedTargets.set(step.id, list);
        } else if (step.op === 'join_nodes') {
          const list = relocatedTargets.get(step.source) ?? [];

          list.push(step.target);
          relocatedTargets.set(step.source, list);
        }
      }

      const afterElementById = new Map<string, Element>();
      const indexElements = (nodes: readonly Descendant[]) => {
        for (const node of nodes) {
          if (!ElementApi.isElement(node)) continue;
          const rawId = (node as Readonly<{ id?: unknown }>).id;

          if (typeof rawId === 'string' && rawId.length > 0) {
            afterElementById.set(rawId, node);
          }
          indexElements(node.children);
        }
      };

      indexElements(afterDoc.children);
      if (afterDoc.roots) {
        for (const children of Object.values(afterDoc.roots)) {
          indexElements(children);
        }
      }

      verifyProtectedTextSlicesPreserved(
        beforeSlices,
        (id) => afterElementById.get(id) ?? null,
        afterSnap.elementTextMasks,
        relocatedTargets,
        {
          beforeDoc,
          liftedSteps: steps,
        }
      );
    }
  }
};

/**
 * Prune `AUTHORED_INTERNAL_RECORD_SETS` entries that are not reachable from
 * visible projected roots/elements/marks, and suppress any authored change ID
 * that spans hidden roots, hidden blocks, or hidden descendants.
 */
export const pruneUnreachableAuthoredRecords = (
  session: LensSession,
  baseDoc: EditorDocumentValue,
  projectedDoc: EditorDocumentValue,
  store: RecordStore,
  visibleRoots: ReadonlySet<string>,
  rootMappings: ReadonlyMap<string, LensRootMapping>,
  suppressedOut: Set<string>,
  visibleOut: Set<string>
): RecordStore => {
  let hasAnyAuthoredSet = false;

  for (const setName of AUTHORED_INTERNAL_RECORD_SETS) {
    if (getRecordSetVersion(store, setName)) {
      hasAnyAuthoredSet = true;
      break;
    }
  }

  const visibleChangeIds = visibleOut;

  if (visibleRoots.has(MAIN_ROOT_KEY)) {
    collectAuthoredIdsInNodes(projectedDoc.children, visibleChangeIds);
  }
  if (projectedDoc.roots) {
    for (const [root, children] of Object.entries(projectedDoc.roots)) {
      if (visibleRoots.has(root)) {
        collectAuthoredIdsInNodes(children, visibleChangeIds);
      }
    }
  }

  const hiddenChangeIds = suppressedOut;

  if (!visibleRoots.has(MAIN_ROOT_KEY)) {
    collectAuthoredIdsInNodes(baseDoc.children, hiddenChangeIds);
  }
  if (baseDoc.roots) {
    for (const [root, children] of Object.entries(baseDoc.roots)) {
      if (!visibleRoots.has(root)) {
        collectAuthoredIdsInNodes(children, hiddenChangeIds);
      }
    }
  }
  for (const [root, mapping] of rootMappings) {
    for (const hIdx of mapping.hiddenIndices) {
      const hiddenBlock = mapping.canonicalChildren[hIdx];

      if (hiddenBlock) {
        collectAuthoredIdsInNodes([hiddenBlock], hiddenChangeIds);
      }
    }
    if (mapping.hiddenDescendantPaths.length > 0) {
      const canonicalRootChildren = rootChildrenOfDoc(baseDoc, root);

      if (canonicalRootChildren) {
        const docIndex = DocumentIndex.fromValue(canonicalRootChildren);

        for (const hPath of mapping.hiddenDescendantPaths) {
          const hiddenNode = docIndex.node(hPath) as Descendant | undefined;

          if (hiddenNode) {
            collectAuthoredIdsInNodes([hiddenNode], hiddenChangeIds);
          }
          for (let depth = hPath.length - 1; depth >= 1; depth -= 1) {
            const ancestor = docIndex.node(hPath.slice(0, depth)) as
              | Readonly<{ authored?: unknown }>
              | undefined;
            const marks = ancestor?.authored;

            if (Array.isArray(marks)) {
              for (const mark of marks) {
                if (
                  mark &&
                  typeof mark === 'object' &&
                  typeof (mark as { change?: unknown }).change === 'string'
                ) {
                  hiddenChangeIds.add((mark as { change: string }).change);
                }
              }
            }
          }
        }
      }
    }
  }

  for (const hiddenId of hiddenChangeIds) {
    visibleChangeIds.delete(hiddenId);
  }

  if (!hasAnyAuthoredSet) return store;

  const nextStore: Record<string, RecordStore[string]> = {};
  let modified = false;

  for (const setName of Object.keys(store)) {
    const version = getRecordSetVersion(store, setName);

    if (!version) continue;
    if (!AUTHORED_INTERNAL_RECORD_SETS.has(setName)) {
      nextStore[setName] = version;
      continue;
    }

    let filtered: RecordStore = EMPTY_RECORD_STORE;
    let keptCount = 0;
    let totalCount = 0;

    const extractRecordChangeId = (
      recId: string,
      rec: Readonly<Record<string, unknown>>
    ): string | undefined => {
      if (typeof rec.change === 'string' && rec.change.length > 0) {
        return rec.change;
      }
      const { member } = rec;

      if (
        typeof member === 'object' &&
        member !== null &&
        typeof (member as Readonly<{ change?: unknown }>).change === 'string' &&
        (member as Readonly<{ change: string }>).change.length > 0
      ) {
        return (member as Readonly<{ change: string }>).change;
      }
      if (recId.startsWith('[')) {
        try {
          const parsed = JSON.parse(recId) as unknown;

          if (
            Array.isArray(parsed) &&
            typeof parsed[0] === 'string' &&
            parsed[0].length > 0
          ) {
            return parsed[0];
          }
        } catch {
          // Fall through to raw id.
        }
      }

      return recId;
    };

    for (const id of getRecordIds(store, setName)) {
      totalCount += 1;
      const rec = readRecord(version, id);

      if (!rec) continue;

      let reachable = false;
      const recChangeId = extractRecordChangeId(id, rec);

      if (setName === 'authored-reserves') {
        const reserveRoot = typeof rec.root === 'string' ? rec.root : undefined;

        reachable =
          reserveRoot !== undefined &&
          visibleRoots.has(reserveRoot) &&
          recChangeId !== undefined &&
          visibleChangeIds.has(recChangeId) &&
          !session.hasTextMask() &&
          !session.hasElementsFilter() &&
          !session.internal.stages.some((s) => s.blocks !== undefined);
      } else {
        reachable =
          recChangeId !== undefined && visibleChangeIds.has(recChangeId);
      }

      if (reachable) {
        filtered = applyRecordOps(
          filtered,
          recordPut(filtered, setName, id, rec)
        );
        keptCount += 1;
      }
    }

    if (keptCount < totalCount) {
      modified = true;
    }
    if (keptCount > 0) {
      const builtVersion = getRecordSetVersion(filtered, setName);

      if (builtVersion) {
        nextStore[setName] = builtVersion;
      }
    }
  }

  return modified ? Object.freeze(nextStore) : store;
};

/**
 * Check that the ordered subsequence of hidden blocks from `beforeChildren`
 * appears byte-for-byte identically (and in the exact same relative order) in `afterChildren`.
 */
const verifyPerBlockWriteGuards = (
  session: LensSession,
  beforeList: readonly Descendant[],
  afterList: readonly Descendant[],
  mapping: LensRootMapping,
  root: string,
  beforeSnap: LensProjectionSnapshot
): void => {
  const afterById = new Map<string, Descendant>();
  const beforeIds = new Set<string>();
  const hasBlockAdmitWrite = session.internal.stages.some(
    (s) => s.blocks?.admitWrite !== undefined
  );

  const runBlockAdmitWrite = (
    kind: 'insert' | 'remove' | 'update',
    beforeBlock: ReadElement | undefined,
    afterBlock: Element | undefined
  ): void => {
    if (!hasBlockAdmitWrite) return;
    const schemaView =
      getRegisteredLensIndexHost()?.createSchemaView(session.owner) ??
      createFallbackSchemaView(session.owner);

    for (let i = 0; i < session.internal.stages.length; i += 1) {
      const stage = getDefined(session.internal.stages[i]);
      const admit = stage.blocks?.admitWrite;

      if (!admit) continue;
      const stageFrame = beforeSnap.stageSnapshots[i];

      if (!stageFrame) continue;
      const ctx = session.buildStageReadContext(
        root,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        i,
        beforeSnap.baseLane,
        stageFrame.prepared
      );

      if (!admit({ before: beforeBlock, ctx, kind, next: afterBlock, root })) {
        throw new EditorLensError(
          'write-denied',
          `Lens blocks.admitWrite rejected ${kind} in root "${root}".`
        );
      }
    }
  };

  for (const node of beforeList) {
    if (ElementApi.isElement(node)) {
      const { id } = node as Readonly<{ id?: unknown }>;

      if (typeof id === 'string') beforeIds.add(id);
    }
  }

  for (const node of afterList) {
    if (ElementApi.isElement(node)) {
      const { id } = node as Readonly<{ id?: unknown }>;

      if (typeof id === 'string') {
        afterById.set(id, node);
        if (!beforeIds.has(id)) {
          runBlockAdmitWrite('insert', undefined, node);
        }
      }
    }
  }

  for (const cIdx of mapping.viewToCanonical) {
    const beforeBlock = beforeList[cIdx];

    if (!beforeBlock || !ElementApi.isElement(beforeBlock)) continue;
    const { id } = beforeBlock as Readonly<{ id?: unknown }>;

    if (typeof id === 'string') {
      const afterBlock = afterById.get(id);

      if (!afterBlock) {
        session.assertBlocksRemovable([cIdx], root, beforeSnap);
        runBlockAdmitWrite('remove', beforeBlock as ReadElement, undefined);
      } else if (
        afterBlock !== beforeBlock &&
        !jsonEqual(beforeBlock, afterBlock)
      ) {
        session.assertBlocksWritable([cIdx], root, beforeSnap);
        runBlockAdmitWrite(
          'update',
          beforeBlock as ReadElement,
          afterBlock as Element
        );
      }
      continue;
    }

    const afterAtPos = afterList[cIdx];

    if (!afterAtPos) {
      session.assertBlocksRemovable([cIdx], root, beforeSnap);
      runBlockAdmitWrite('remove', beforeBlock as ReadElement, undefined);
    } else if (
      afterAtPos !== beforeBlock &&
      !jsonEqual(beforeBlock, afterAtPos)
    ) {
      session.assertBlocksWritable([cIdx], root, beforeSnap);
      runBlockAdmitWrite(
        'update',
        beforeBlock as ReadElement,
        afterAtPos as Element
      );
    }
  }
};

const verifyPrunedContainersPreserved = (
  session: LensSession,
  beforeChildren: readonly Descendant[],
  afterChildren: readonly Descendant[],
  prunedCanonicalIndices: ReadonlySet<number>
): void => {
  const ordered = [...prunedCanonicalIndices].sort((a, b) => a - b);
  let cursor = 0;

  for (const pIdx of ordered) {
    const prunedNode = getDefined(beforeChildren[pIdx]);
    let matched = false;

    while (cursor < afterChildren.length) {
      const candidate = getDefined(afterChildren[cursor]);

      cursor += 1;
      if (candidate === prunedNode || jsonEqual(candidate, prunedNode)) {
        matched = true;
        break;
      }
    }

    if (!matched) {
      throw new EditorLensError(
        'hidden-target',
        'Cannot modify or remove a block containing hidden descendants through this lens.'
      );
    }
  }
};

const verifyHiddenSubsequencePreserved = (
  session: LensSession,
  beforeChildren: readonly Descendant[],
  afterChildren: readonly Descendant[],
  hiddenIndices: readonly number[]
): void => {
  let cursor = 0;

  for (const hIdx of hiddenIndices) {
    const hiddenNode = getDefined(beforeChildren[hIdx]);
    let matched = false;

    while (cursor < afterChildren.length) {
      const candidate = getDefined(afterChildren[cursor]);

      cursor += 1;
      if (candidate === hiddenNode || jsonEqual(candidate, hiddenNode)) {
        matched = true;
        break;
      }
    }

    if (!matched) {
      throw new EditorLensError(
        'non-interference',
        'Write would mutate, merge into, or delete a block hidden by this lens.'
      );
    }
  }
};

/**
 * Non-throwing check used by `history-plugin.ts` to verify whether replaying a
 * history step is 100% confined within this lens's visible writable region.
 */
export const isCanonicalChangeConfined = (
  session: LensSession,
  beforeDoc: EditorDocumentValue,
  afterDoc: EditorDocumentValue,
  beforeSession: RecordStore,
  afterSession: RecordStore,
  change: DocumentChange
): boolean => {
  try {
    verifyCanonicalTransition(
      session,
      beforeDoc,
      afterDoc,
      beforeSession,
      afterSession,
      change
    );
    return true;
  } catch {
    return false;
  }
};
