import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorSelectionTarget,
  EditorStateRecordsApi,
  EditorUpdateTransaction,
  NodeTarget,
  ReadValue,
  Selection,
  Value,
} from '../interfaces/editor';
import {
  type Element,
  ElementApi,
  type ReadElement,
} from '../interfaces/element';
import type {
  EditorIndexReader,
  IndexReadRecordsApi,
  IndexSchemaView,
} from '../interfaces/index-engine';
import type { EditorJsonValue } from '../interfaces/json';
import {
  type EditorLens,
  EditorLensError,
  type LensBlockContext,
  type LensReadContext,
  type LensRecordFieldAccess,
} from '../interfaces/lens';
import { type Descendant, NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import type { RecordSetHandle, SchemaRecordScope } from '../interfaces/schema';
import { type EditorSelection, SelectionApi } from '../interfaces/selection';
import { TextApi } from '../interfaces/text';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import { type ProjectionLane, getOrCreateNodeKey } from '../utils/node-keys';
import {
  type ActiveLensProjection,
  type ActiveProjectionLane,
  getLensIndexHost,
  withActiveScopeFrame,
} from './active-scope';
import { hasAuthoredRuntime } from './authored-runtime';
import { classifyDocumentChange } from './change/builder';
import {
  DocumentChange,
  createV4DocumentChange,
  getInternalDocumentChangeEntries,
  getV4Steps,
} from './change/document-change';
import { DocumentIndex } from './change/document-index';
import { cloneJson, jsonEqual } from './change/json';
import { extractV4Between } from './change/v4/extract';
import { registerValueIdLookup } from './change/v4/lower';
import {
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4PropDelta,
  type V4RecordStep,
  type V4Step,
  isInternalRecordSet,
} from './change/v4/types';
import {
  createEditorCommit,
  getEditorCommitSessionRecords,
  getEditorCommitSnapshot,
  getEditorCommitValue,
} from './commit';
import {
  COMMIT_DOCUMENT_VALUE_SOURCES,
  getEditorDocumentValue,
} from './document-revisions';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
} from './editor-runtime';
import { compareFractionalKeys } from './fractional-index';
import {
  type InternalEditorLens,
  type InternalLensSensitivity,
  type InternalLensStage,
  type InternalRecordSetLens,
  getInternalEditorLens,
} from './lens';
import {
  type PrunedElementMapping,
  type PrunedElementMappingStack,
  collectAuthoredIdsInNodes,
  doesRangeTouchHiddenDescendants,
  isPathHiddenByDescendants,
  mapCanonicalChildThroughPrunedStack,
  mapViewChildThroughPrunedStack,
  projectTopLevelBlockWithElementsWhere,
} from './lens-elements';
import {
  type CompiledElementTextMask,
  type ElementTextMaskStack,
  childPointToStreamOffset,
  collectProtectedSlices,
  isTextBearingChildren,
  mapCanonicalOffsetToView,
  mapCanonicalRangeToView,
  mapViewOffsetToCanonical,
  projectChildrenWithTextMask,
  streamOffsetToChildPoint,
  streamOffsetToInlineChildIndex,
  verifyProtectedTextSlicesPreserved,
} from './lens-text-mask';
import { runEditorObserver } from './lifecycle-error';
import {
  getEditorSessionRecords,
  isInTransaction,
  peekOwnerStore,
} from './owner-store';
import { getCompiledEditorSchema, getPluginRegistry } from './plugin-registry';
import { MAIN_ROOT_KEY, toInternalRoot } from './public-root';
import {
  type RecordConstraintLensCommitGuard,
  type RecordConstraintLensVisibility,
  getRecordConstraintViolations,
  getRecordReferences,
} from './record-constraints';
import {
  AUTHORED_INTERNAL_RECORD_SETS,
  diffRecordJsonFieldKeys,
} from './record-policy';
import { materializeRecordForPut, resolveRecordSetName } from './record-schema';
import {
  EMPTY_RECORD_STORE,
  NO_RECORD_OPS,
  type RecordStore,
  applyRecordOps,
  getRecordCount,
  getRecordIds,
  getRecordSetVersion,
  getRecordText,
  getValueRecords,
  hasRecord,
  readRecord,
  recordOpsBetween,
  recordPut,
  recordStoreToJson,
  showValueRecords,
} from './record-store';
import { EditorReadOnlyError } from './refusal';
import type { CompiledEditorSchema } from './schema-compiler/types';
import {
  filterRecordSelectionIds,
  pickNearestSurvivingIndex,
} from './selection-helpers';
import { settleSelectionMode } from './selection-protocol';
import { readExplicitSensitivityLabelFailClosed } from './sensitivity-document';
import { snapshotIndexOf } from './snapshot-index';
import { registerDocumentValueRoots } from './unique-directory';
import { countCoreWork } from './work';

const getRegisteredLensIndexHost = () => getLensIndexHost();

/** Minimal transaction records delegate used by lens lifting helpers. */
export type LensBaseRecordsTx = Pick<EditorUpdateTransaction, 'records'>;

/** Resolved access policy for one record set across all composed lens stages. */
export type ResolvedRecordSetPolicy = Readonly<{
  allowCreate: boolean;
  allowDelete: boolean;
  /** `undefined` means all fields permitted by `scopeTags` are visible. */
  fields: ReadonlyMap<string, LensRecordFieldAccess> | undefined;
  hidesAnyField: boolean;
  mode: 'deny' | 'read-only' | 'write';
  orderFieldVisible: boolean;
  scopeTags: ReadonlySet<string> | undefined;
  stageRules: ReadonlyArray<
    Readonly<{
      rule: InternalRecordSetLens;
      stage: InternalLensStage;
      stageIndex: number;
    }>
  >;
  stageScopeTags: ReadonlyArray<ReadonlySet<string> | undefined>;
  stageSensitivities: readonly InternalLensSensitivity[];
}>;

/** Resolved block & hoist coordinate map for one visible root. */
export type LensRootMapping = Readonly<{
  basePath: Path;
  canonicalChildren: readonly Descendant[];
  canonicalToView: ReadonlyMap<number, number>;
  /** Canonical paths of descendants hidden by `elements.where` inside surviving blocks. */
  hiddenDescendantPaths: readonly Path[];
  /** Strictly increasing indices into `canonicalChildren` that are hidden. */
  hiddenIndices: readonly number[];
  /** Canonical index of the hoisted section anchor within `canonicalChildren` (section mode). */
  hoistAnchorCanonicalIndex: number | undefined;
  /** Stored element `id` of the hoisted target block (for error messages & anchor protection). */
  hoistAnchorId: string | undefined;
  hoistMode: 'container' | 'section' | undefined;
  /** Contiguous canonical sibling range writable by a section hoist. */
  hoistWritableSpan:
    | Readonly<{ endCanonical: number; startCanonical: number }>
    | undefined;
  missingSubtree: boolean;
  /** Stored element `id` of the container at `basePath` when `basePath.length > 0`, if any. */
  parentContainerId: string | undefined;
  projectedChildren: readonly Descendant[];
  protectAnchor: boolean;
  /** Accumulated canonical anchor indices protected across all composed section-hoist stages at `basePath`. */
  protectedAnchorCanonicalIndices: ReadonlySet<number>;
  /** Accumulated anchor element IDs protected across all composed section-hoist stages. */
  protectedAnchorIds: ReadonlySet<string>;
  /** Canonical indices of surviving top-level blocks that had descendants pruned (opaque read-only). */
  prunedCanonicalIndices: ReadonlySet<number>;
  /** Strictly increasing indices into `canonicalChildren` that are visible. */
  viewToCanonical: readonly number[];
}>;

type StageRootBlockFrame = Readonly<{
  basePath: Path;
  canonicalToStageIndex: ReadonlyMap<number, number>;
  children: readonly Descendant[];
}>;

/** Cached immutable projection snapshot for one `LensSession` evaluation. */
export type LensProjectionSnapshot = Readonly<{
  baseDoc: EditorDocumentValue;
  baseLane: ActiveProjectionLane;
  baseSessionRecords: RecordStore;
  document: EditorDocumentValue;
  /** Composed outer -> inner text-mask stacks keyed by element `id`. */
  elementTextMasks: ReadonlyMap<string, ElementTextMaskStack>;
  hiddenOwnedRoots: ReadonlySet<string>;
  indexRevision: number;
  /** Composed outer -> inner text-mask stacks keyed by canonical or projected `Element` reference. */
  maskedElementRefs: WeakMap<Element, ElementTextMaskStack>;
  /** Composed outer -> inner pruned-descendant child maps keyed by canonical or projected `Element` reference. */
  prunedElementRefs: WeakMap<Element, PrunedElementMappingStack>;
  recordPolicies: ReadonlyMap<string, ResolvedRecordSetPolicy>;
  recordsApi: EditorStateRecordsApi;
  rootMappings: ReadonlyMap<string, LensRootMapping>;
  sessionRecords: RecordStore;
  stageSnapshots: readonly StageProjectionFrame[];
  /** Authored change IDs touching hidden roots, hidden blocks, or hidden descendants. */
  suppressedAuthoredChangeIds: ReadonlySet<string>;
  /** Authored change IDs present exclusively on visible content (`undefined` when no authored records were pruned). */
  visibleAuthoredChangeIds: ReadonlySet<string> | undefined;
  visibleRoots: ReadonlySet<string>;
}>;

type StageProjectionFrame = Readonly<{
  document: EditorDocumentValue;
  prepared: unknown;
  recordsApi: IndexReadRecordsApi;
  rootBlockFrames: ReadonlyMap<string, StageRootBlockFrame>;
  sessionRecords: RecordStore;
}>;

/** Active transaction-draft authority scope while executing a lens view update or `can()`. */
export type ActiveLensDraftScope = {
  /** Authorized newly created records `(set -> Map<id, authorizedFieldSet | 'all'>)`. */
  readonly authorizedRecordCreates: Map<string, Map<string, Set<string>>>;
  /** Authorized deleted records `(set -> Set<id>)`. */
  readonly authorizedRecordDrops: Map<string, Set<string>>;
  /** Baseline canonical document at start of the outermost lens transaction. */
  readonly beforeDoc: EditorDocumentValue;
  /** Baseline canonical session records at start of the outermost lens transaction. */
  readonly beforeSessionRecords: RecordStore;
  /** Baseline projection snapshot at start of the transaction. */
  readonly beforeSnapshot: LensProjectionSnapshot;
  /** Whether a raw `changes.apply` was already lifted by the lens runtime. */
  liftedChangeBypass: boolean;
  /** Pinned subtree container targets per visible root `(root -> { id, path })`. */
  readonly pinnedSubtrees: Map<string, Readonly<{ id: string; path: Path }>>;
  readonly session: LensSession;
};

/** Result of lifting a view `Range` to canonical coordinates. */
export type LiftedViewRange = Readonly<{
  contiguous: boolean;
  range: Range;
  vEnd: number;
  vStart: number;
  visibleRanges: readonly Range[];
}>;

/** Return the active `ActiveLensDraftScope` on `editor`'s owner draft, if any. */
export const getActiveLensDraftScope = (
  editor: EditorRuntimeCarrier
): ActiveLensDraftScope | undefined =>
  peekOwnerStore(getEditorRuntimeOwner(editor))?.draft.activeLensDraft as
    | ActiveLensDraftScope
    | undefined;

const intersectScopeTags = (
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined
): ReadonlySet<string> | undefined => {
  if (left === undefined) return right;
  if (right === undefined) return left;

  const out = new Set<string>();

  for (const tag of left) {
    if (right.has(tag)) out.add(tag);
  }

  return out;
};

const matchesScopeTags = (
  requiredTags: readonly string[] | undefined,
  viewerTags: ReadonlySet<string> | undefined
): boolean => {
  if (!requiredTags || requiredTags.length === 0) return true;
  if (viewerTags === undefined) return true;

  for (const tag of requiredTags) {
    if (viewerTags.has(tag)) return true;
  }

  return false;
};

const findElementPathById = (
  children: readonly Descendant[],
  targetId: string,
  prefix: Path = []
): Readonly<{ element: ReadElement; path: Path }> | null => {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (!child || !ElementApi.isElement(child)) continue;
    const path = [...prefix, i];

    if ((child as Readonly<{ id?: unknown }>).id === targetId) {
      return { element: child as ReadElement, path };
    }
    const nested = findElementPathById(child.children, targetId, path);

    if (nested) return nested;
  }

  return null;
};

const readElementAtPath = (
  children: readonly Descendant[],
  path: Path
): ReadElement | null => {
  if (path.length === 0) return null;

  let currentList: readonly Descendant[] = children;
  let current: Descendant | undefined;

  for (const idx of path) {
    if (idx < 0 || idx >= currentList.length) return null;
    current = currentList[idx];
    if (!current || !ElementApi.isElement(current)) return null;
    currentList = current.children;
  }

  return current && ElementApi.isElement(current)
    ? (current as ReadElement)
    : null;
};

const isContainerBlockElement = (
  element: ReadElement,
  owner: Editor
): boolean => {
  if (getEditorSchema(owner).isVoid(element)) return false;
  if (element.children.length === 0) return true;

  return element.children.every((child) => ElementApi.isElement(child));
};

const createRecordReadApiForStores = (
  docStore: RecordStore,
  sessionStore: RecordStore,
  schema: CompiledEditorSchema | null | undefined,
  policies: ReadonlyMap<string, ResolvedRecordSetPolicy>,
  canonicalDocStore: RecordStore = docStore,
  canonicalSessionStore: RecordStore = sessionStore,
  isFieldVisible?: (
    setName: string,
    fieldKey: string,
    policy: ResolvedRecordSetPolicy
  ) => boolean
): EditorStateRecordsApi => {
  const resolveReadable = (set: string | RecordSetHandle) => {
    const setName = resolveRecordSetName(set);

    if (isInternalRecordSet(setName)) {
      throw new Error(
        `Record set "${setName}" is reserved for internal engine state.`
      );
    }

    const spec = schema?.recordSets.get(setName);
    const policy = policies.get(setName);
    const store =
      !policy || policy.mode === 'deny'
        ? EMPTY_RECORD_STORE
        : spec?.scope === 'session'
          ? sessionStore
          : docStore;

    return { policy, setName, spec, store };
  };

  const lensVisibility: RecordConstraintLensVisibility = Object.freeze({
    hidesAnyField: (setName: string) =>
      policies.get(setName)?.hidesAnyField === true,
    isFieldVisible: (setName: string, fieldKey: string) => {
      const policy = policies.get(setName);

      if (!policy || policy.mode === 'deny') return false;
      if (isFieldVisible) return isFieldVisible(setName, fieldKey, policy);
      if (policy.fields !== undefined && !policy.fields.has(fieldKey)) {
        return false;
      }

      return true;
    },
    isRecordVisible: (setName: string, recordId: string) => {
      const policy = policies.get(setName);

      if (!policy || policy.mode === 'deny') return false;
      const spec = schema?.recordSets.get(setName);
      const store = spec?.scope === 'session' ? sessionStore : docStore;

      return hasRecord(store, setName, recordId);
    },
    isSetVisible: (setName: string) => {
      const policy = policies.get(setName);

      return Boolean(policy && policy.mode !== 'deny');
    },
  });

  const readEntries = (set: string | RecordSetHandle) => {
    const { setName, store } = resolveReadable(set);
    const version = getRecordSetVersion(store, setName);
    const result: Array<readonly [string, Readonly<Record<string, unknown>>]> =
      [];

    for (const id of getRecordIds(store, setName)) {
      const record = readRecord(version, id);

      if (record !== undefined) {
        result.push(Object.freeze([id, record] as const));
      }
    }

    return Object.freeze(result);
  };

  return Object.freeze({
    count: (set: string | RecordSetHandle) => {
      const { setName, store } = resolveReadable(set);

      return getRecordCount(store, setName);
    },
    entries: readEntries,
    get: (set: string | RecordSetHandle, id: string) => {
      const { setName, store } = resolveReadable(set);

      return readRecord(getRecordSetVersion(store, setName), id);
    },
    has: (set: string | RecordSetHandle, id: string) => {
      const { setName, store } = resolveReadable(set);

      return hasRecord(store, setName, id);
    },
    ids: (set: string | RecordSetHandle) => {
      const { setName, store } = resolveReadable(set);

      return Object.freeze([...getRecordIds(store, setName)]);
    },
    ordered: (set: string | RecordSetHandle) => {
      const { policy, setName, spec } = resolveReadable(set);
      const orderField = spec?.orderField;

      if (!orderField) {
        throw new Error(
          `Record set "${setName}" does not declare an orderField.`
        );
      }

      const entries = [...readEntries(set)];

      // Only sort by `orderField` when that column is visible through the lens;
      // otherwise fall back to deterministic `id` order so hidden sort keys never leak order.
      if (policy?.orderFieldVisible) {
        entries.sort(([aId, aRec], [bId, bRec]) => {
          const aKey =
            typeof aRec[orderField] === 'string' ? aRec[orderField] : undefined;
          const bKey =
            typeof bRec[orderField] === 'string' ? bRec[orderField] : undefined;

          if (aKey !== undefined && bKey !== undefined) {
            const cmp = compareFractionalKeys(aKey, bKey);

            if (cmp !== 0) return cmp;
          } else if (aKey !== undefined) {
            return -1;
          } else if (bKey !== undefined) {
            return 1;
          }

          return aId < bId ? -1 : aId > bId ? 1 : 0;
        });
      } else {
        entries.sort(([aId], [bId]) => (aId < bId ? -1 : aId > bId ? 1 : 0));
      }

      return Object.freeze(entries);
    },
    referencing: (targetSet, targetId, options) =>
      getRecordReferences(
        schema,
        canonicalDocStore,
        canonicalSessionStore,
        targetSet,
        targetId,
        options,
        lensVisibility
      ),
    violations: (filter) =>
      getRecordConstraintViolations(
        schema,
        canonicalDocStore,
        canonicalSessionStore,
        filter,
        lensVisibility
      ),
  }) as EditorStateRecordsApi;
};

export const toIndexRecordsApi = (
  recordsApi: EditorStateRecordsApi
): IndexReadRecordsApi =>
  Object.freeze({
    count: recordsApi.count,
    entries: recordsApi.entries,
    get: recordsApi.get,
    getField: (set: string | RecordSetHandle, id: string, field: string) => {
      const readRecordByName = recordsApi.get as (
        setArg: string | RecordSetHandle,
        idArg: string
      ) => Readonly<Record<string, EditorJsonValue>> | undefined;
      const rec = readRecordByName(set, id);

      return rec && Object.hasOwn(rec, field) ? rec[field] : undefined;
    },
    has: recordsApi.has,
    ids: recordsApi.ids,
    ordered: recordsApi.ordered,
  });

const createFallbackSchemaView = (owner: Editor): IndexSchemaView => {
  const schema = getEditorSchema(owner);

  return Object.freeze({
    allowsElementType: schema.allowsElementType,
    element: schema.element,
    elementType: () => undefined,
    getElementBehavior: schema.getElementBehavior,
    getElementContentRoots: schema.getElementContentRoots,
    getElementSlicePolicy: schema.getElementSlicePolicy,
    getProperty: schema.getProperty,
    getVocabulary: schema.getVocabulary,
    hasContentRoots: schema.hasContentRoots,
    identity: schema.identity,
    isAtom: schema.isAtom,
    isBlock: schema.isBlock,
    isElementTypeInGroup: schema.isElementTypeInGroup,
    isInline: schema.isInline,
    isInstalled: (plugin) => {
      const name = typeof plugin === 'string' ? plugin : plugin.name;

      return getPluginRegistry(owner).plugins.has(name);
    },
    isIsolating: schema.isIsolating,
    isMarkableVoid: schema.isMarkableVoid,
    isObject: schema.isObject,
    isReadOnly: schema.isReadOnly,
    isSelectable: schema.isSelectable,
    isVoid: schema.isVoid,
    property: schema.property,
  });
};

const areRecordStoresEqual = (
  left: RecordStore,
  right: RecordStore
): boolean => {
  if (left === right) return true;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const setName of leftKeys) {
    if (!Object.hasOwn(right, setName)) return false;
    const leftVer = getRecordSetVersion(left, setName);
    const rightVer = getRecordSetVersion(right, setName);

    if (leftVer === rightVer) continue;
    const leftIds = [...getRecordIds(left, setName)];
    const rightIds = [...getRecordIds(right, setName)];

    if (leftIds.length !== rightIds.length) return false;
    for (let i = 0; i < leftIds.length; i += 1) {
      const id = getDefined(leftIds[i]);

      if (id !== rightIds[i]) return false;
      if (
        getRecordText(left, setName, id) !== getRecordText(right, setName, id)
      ) {
        return false;
      }
    }
  }

  return true;
};

/**
 * Diff two lens-projected documents into a single `DocumentChange` carrying
 * tree V4 steps, field-level `V4RecordStep`s for mutable record sets, and
 * `RecordOps` for immutable record sets.
 */
export const diffProjectedDocuments = (
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  schema?: CompiledEditorSchema | null
): DocumentChange => {
  const treeSteps = extractV4Between(before, after);
  const beforeRecords = getValueRecords(before);
  const afterRecords = getValueRecords(after);
  const rawRecordOps = recordOpsBetween(beforeRecords, afterRecords);
  const recordSteps: V4RecordStep[] = [];
  const immutableOps = new Map<string, Map<string, string | null>>();
  let writeSeq = 0;

  for (const [setName, writes] of rawRecordOps) {
    if (isInternalRecordSet(setName)) continue;

    const compiledSet = schema?.recordSets.get(setName);

    if (compiledSet?.mutable) {
      const beforeVer = getRecordSetVersion(beforeRecords, setName);
      const afterVer = getRecordSetVersion(afterRecords, setName);

      for (const [id, json] of writes) {
        writeSeq += 1;
        const writeId = `lens-diff:${writeSeq}`;

        if (json === null) {
          recordSteps.push({
            action: 'drop',
            id,
            op: 'patch_record',
            recordSet: setName,
            writeId,
          });
          continue;
        }
        const beforeRec = readRecord(beforeVer, id);
        const afterRec = readRecord(afterVer, id);

        if (!afterRec) continue;
        if (!beforeRec) {
          recordSteps.push({
            action: 'put',
            id,
            op: 'patch_record',
            record: cloneJson(afterRec),
            recordSet: setName,
            writeId,
          });
          continue;
        }

        const setDelta: Record<string, EditorJsonValue> = {};
        const unsetKeys: string[] = [];
        const allKeys = new Set([
          ...Object.keys(beforeRec),
          ...Object.keys(afterRec),
        ]);

        for (const key of allKeys) {
          const hadBefore = Object.hasOwn(beforeRec, key);
          const hasAfter = Object.hasOwn(afterRec, key);

          if (
            hadBefore &&
            hasAfter &&
            jsonEqual(beforeRec[key], afterRec[key])
          ) {
            continue;
          }
          if (hasAfter) {
            setDelta[key] = cloneJson(afterRec[key]) as EditorJsonValue;
          } else if (hadBefore) {
            unsetKeys.push(key);
          }
        }

        if (Object.keys(setDelta).length > 0 || unsetKeys.length > 0) {
          recordSteps.push({
            action: 'patch',
            delta: {
              ...(Object.keys(setDelta).length > 0 ? { set: setDelta } : {}),
              ...(unsetKeys.length > 0 ? { unset: unsetKeys } : {}),
            },
            id,
            op: 'patch_record',
            recordSet: setName,
            writeId,
          });
        }
      }
      continue;
    }

    immutableOps.set(setName, new Map(writes));
  }

  const allSteps: readonly V4Step[] =
    recordSteps.length > 0 ? [...treeSteps, ...recordSteps] : treeSteps;

  if (allSteps.length === 0 && immutableOps.size === 0) {
    return DocumentChange.empty;
  }

  const change = createV4DocumentChange(allSteps, {
    records: immutableOps.size > 0 ? immutableOps : NO_RECORD_OPS,
  });

  return classifyDocumentChange(before, after, change);
};

export const areProjectedDocsEqual = (
  left: EditorDocumentValue,
  right: EditorDocumentValue
): boolean => {
  if (left === right) return true;
  if (!jsonEqual(left.children, right.children)) return false;
  if (!jsonEqual(left.meta ?? null, right.meta ?? null)) return false;

  const leftRoots = left.roots ?? {};
  const rightRoots = right.roots ?? {};
  const leftRootNames = Object.keys(leftRoots);
  const rightRootNames = Object.keys(rightRoots);

  if (leftRootNames.length !== rightRootNames.length) return false;
  for (const name of leftRootNames) {
    if (!Object.hasOwn(rightRoots, name)) return false;
    if (
      !jsonEqual(
        readNamedRootChildren(leftRoots, name),
        readNamedRootChildren(rightRoots, name)
      )
    ) {
      return false;
    }
  }

  return areRecordStoresEqual(getValueRecords(left), getValueRecords(right));
};

export const collectOwnedRootsInChildren = (
  children: readonly Descendant[],
  owner: Editor,
  out: Set<string>
): void => {
  const schema = getEditorSchema(owner);

  for (const node of children) {
    if (!ElementApi.isElement(node)) continue;
    for (const owned of schema.getElementOwnedRoots(node)) {
      if (owned.root) out.add(owned.root);
    }
    collectOwnedRootsInChildren(node.children, owner, out);
  }
};

const rootChildrenOfDoc = (
  doc: EditorDocumentValue,
  root: string
): readonly Descendant[] | undefined =>
  root === MAIN_ROOT_KEY
    ? doc.children
    : readNamedRootChildren(doc.roots, root);

const collectDocRootNames = (doc: EditorDocumentValue): readonly string[] => {
  const names: string[] = [MAIN_ROOT_KEY];

  if (doc.roots) {
    for (const key of Object.keys(doc.roots)) {
      if (key !== MAIN_ROOT_KEY) names.push(key);
    }
  }

  return names;
};

const getFirstTextPointInSubtree = (
  node: Descendant,
  path: Path
): Point | null => {
  if (TextApi.isText(node)) {
    return { offset: 0, path };
  }
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];

    if (!child) continue;
    const found = getFirstTextPointInSubtree(child, [...path, i]);

    if (found) return found;
  }

  return null;
};

const getLastTextPointInSubtree = (
  node: Descendant,
  path: Path
): Point | null => {
  if (TextApi.isText(node)) {
    return { offset: node.text.length, path };
  }
  for (let i = node.children.length - 1; i >= 0; i -= 1) {
    const child = node.children[i];

    if (!child) continue;
    const found = getLastTextPointInSubtree(child, [...path, i]);

    if (found) return found;
  }

  return null;
};

/**
 * Per-view bidirectional lens session owning projection caching, base-lane
 * NodeKey preservation, coordinate lifting, record ACLs, commit projection,
 * index cache isolation, and non-interference verification.
 */
type LensCommitStream = {
  committedVersion: number;
  lastVisibleCommitValue: EditorCommit | null;
  readonly projectedCommits: WeakMap<EditorCommit, EditorCommit | null>;
};

const resolveCoordinateRoot = (
  explicitRoot: string | undefined,
  defaultRoot: string
) => (explicitRoot === undefined ? defaultRoot : toInternalRoot(explicitRoot));

const createLensCommitStream = (): LensCommitStream => ({
  committedVersion: 0,
  lastVisibleCommitValue: null,
  projectedCommits: new WeakMap(),
});

export class LensSession {
  readonly internal: InternalEditorLens;
  readonly lens: EditorLens;
  readonly owner: Editor;
  readonly indexCaches = new WeakMap<object, unknown>();

  private cacheKey:
    | Readonly<{
        authoredRev: number;
        baseDoc: EditorDocumentValue;
        baseLane: ActiveProjectionLane;
        baseSessionRecords: RecordStore;
        configRev: number;
        schemaId: unknown;
      }>
    | undefined;

  private cachedSnapshot: LensProjectionSnapshot | undefined;
  private readonly canonicalStream: LensCommitStream = createLensCommitStream();
  private readonly dirtyListeners = new Set<() => void>();
  private lastMemoConfigRev = -1;
  private lastMemoSchemaId: unknown = undefined;
  private materializing = false;
  private activeMaterializingVisibleRoots: ReadonlySet<string> | undefined;
  private readonly previewStreams = new WeakMap<object, LensCommitStream>();
  private projectionRevision = 1;
  private unsubscribeOwnerDirty: (() => void) | null = null;
  private readonly emittedCommits = new WeakSet<EditorCommit>();

  // O(1) per-block memoization for pure `blocks.where` predicates that never read
  // `siblings`, `childIndex`, `index`, `prepared`, or `records` (or only read `block` + `records`).
  private pureBlockMemo = new WeakMap<
    InternalLensStage,
    WeakMap<object, boolean>
  >();
  private recordAwareBlockMemo = new WeakMap<
    InternalLensStage,
    WeakMap<object, WeakMap<object, WeakMap<object, boolean>>>
  >();
  private prepareMemo = new WeakMap<
    InternalLensStage,
    WeakMap<
      object,
      Array<
        Readonly<{
          docRecords: RecordStore;
          meta: unknown;
          roots: EditorDocumentValue['roots'];
          sessionRecords: RecordStore;
          value: unknown;
        }>
      >
    >
  >();

  constructor(owner: Editor, lens: EditorLens) {
    this.owner = owner;
    this.lens = lens;
    this.internal = getInternalEditorLens(lens);
  }

  subscribeDirty(listener: () => void): () => void {
    this.dirtyListeners.add(listener);
    if (!this.unsubscribeOwnerDirty) {
      const runtime = getEditorRuntime(this.owner);

      this.unsubscribeOwnerDirty = runtime.subscribeCommit((commit) => {
        const projected = this.projectCommit(commit);

        if (projected) {
          for (const cb of [...this.dirtyListeners]) {
            runEditorObserver(this.owner, 'commit-listener', cb);
          }
        }
      });
    }

    return () => {
      this.dirtyListeners.delete(listener);
      if (this.dirtyListeners.size === 0 && this.unsubscribeOwnerDirty) {
        this.unsubscribeOwnerDirty();
        this.unsubscribeOwnerDirty = null;
      }
    };
  }

  isReadOnly(): boolean {
    return this.internal.readOnly;
  }

  isBlocksReadOnly(): boolean {
    if (this.internal.readOnly) return true;

    return this.internal.stages.some(
      (stage) => stage.blocks?.readOnly === true
    );
  }

  getStateFieldsPolicy(): 'deny' | 'passthrough' | 'read-only' {
    if (this.internal.readOnly) {
      return this.internal.stages.some((s) => s.stateFields === 'deny')
        ? 'deny'
        : 'read-only';
    }

    let policy: 'deny' | 'passthrough' | 'read-only' = 'passthrough';

    for (const stage of this.internal.stages) {
      if (stage.stateFields === 'deny') return 'deny';
      if (stage.stateFields === 'read-only') policy = 'read-only';
    }

    return policy;
  }

  private isRootAllowedInSnapshotStages(
    root: string,
    snap: LensProjectionSnapshot,
    mode: 'create' | 'delete' | 'read'
  ): boolean {
    if (mode !== 'read' && this.internal.readOnly) return false;

    const schemaView =
      getRegisteredLensIndexHost()?.createSchemaView(this.owner) ??
      createFallbackSchemaView(this.owner);

    for (let i = 0; i < this.internal.stages.length; i += 1) {
      const stage = getDefined(this.internal.stages[i]);

      if (!stage.roots) continue;
      if (mode === 'create' && !stage.roots.allowCreate) return false;
      if (mode === 'delete' && !stage.roots.allowDelete) return false;
      const stageFrame = snap.stageSnapshots[i];

      if (!stageFrame) return false;
      const ctx = this.buildStageReadContext(
        root,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        i,
        snap.baseLane,
        stageFrame.prepared
      );

      if (!stage.roots.allow(root, ctx)) {
        return false;
      }
    }

    return true;
  }

  isRootAllowedInSnapshot(root: string, snap: LensProjectionSnapshot): boolean {
    if (snap.hiddenOwnedRoots.has(root)) return false;
    if (snap.visibleRoots.has(root)) return true;

    return this.isRootAllowedInSnapshotStages(root, snap, 'read');
  }

  isRootAllowed(root: string): boolean {
    if (this.materializing) {
      if (this.activeMaterializingVisibleRoots) {
        return this.activeMaterializingVisibleRoots.has(root);
      }

      return !this.internal.stages.some((stage) => stage.roots !== undefined);
    }

    const snap = this.projectCurrent('stored');

    return this.isRootAllowedInSnapshot(root, snap);
  }

  canCreateRoot(root: string, snap?: LensProjectionSnapshot): boolean {
    if (this.internal.readOnly) return false;
    const resolvedSnap = snap ?? this.projectCurrent('stored');

    return this.isRootAllowedInSnapshotStages(root, resolvedSnap, 'create');
  }

  canDeleteRoot(root: string, snap?: LensProjectionSnapshot): boolean {
    if (this.internal.readOnly) return false;
    const resolvedSnap = snap ?? this.projectCurrent('stored');

    return this.isRootAllowedInSnapshotStages(root, resolvedSnap, 'delete');
  }

  private streamOf(streamKey?: object): LensCommitStream {
    if (!streamKey) return this.canonicalStream;

    let stream = this.previewStreams.get(streamKey);

    if (!stream) {
      stream = createLensCommitStream();
      this.previewStreams.set(streamKey, stream);
    }

    return stream;
  }

  getLastVisibleCommit(
    sourceCommit?: EditorCommit | null,
    streamKey?: object
  ): EditorCommit | null {
    const stream = this.streamOf(streamKey);
    const ownerLast =
      sourceCommit === undefined ? this.owner.read.lastCommit() : sourceCommit;

    if (ownerLast && !stream.projectedCommits.has(ownerLast)) {
      this.projectCommit(ownerLast, streamKey);
    }

    return stream.lastVisibleCommitValue;
  }

  getProjectionRevision(): number {
    return this.projectionRevision;
  }

  /**
   * Resolve effective policy for one record set across all composed stages.
   */
  resolveRecordSetPolicy(
    setName: string,
    schema: CompiledEditorSchema | null | undefined
  ): ResolvedRecordSetPolicy {
    const compiledSet = schema?.recordSets.get(setName);
    let mode: 'deny' | 'read-only' | 'write' = this.internal.readOnly
      ? 'read-only'
      : 'write';
    let effectiveTags: ReadonlySet<string> | undefined;
    let effectiveFields: Map<string, LensRecordFieldAccess> | undefined;
    let allowCreate = !this.internal.readOnly;
    let allowDelete = !this.internal.readOnly;
    let hidesAnyField = false;
    const stageRules: Array<{
      rule: InternalRecordSetLens;
      stage: InternalLensStage;
      stageIndex: number;
    }> = [];
    const stageScopeTags: Array<ReadonlySet<string> | undefined> = [];
    const stageSensitivities: InternalLensSensitivity[] = [];

    const stageHidesFieldsBySensitivity = (
      sens: InternalLensSensitivity | undefined
    ): boolean => {
      if (!sens || !compiledSet) return false;
      const checkMap = (
        map:
          | ReadonlyMap<
              string,
              Readonly<{
                acl?: Readonly<{
                  sensitivity?: {
                    compartments?: readonly string[];
                    level: string;
                  };
                }>;
              }>
            >
          | undefined
      ): boolean => {
        if (!map) return false;
        for (const field of map.values()) {
          if (
            field.acl?.sensitivity &&
            !sens.lattice.dominates(sens.clearance, field.acl.sensitivity)
          ) {
            return true;
          }
        }

        return false;
      };

      if (checkMap(compiledSet.fields)) return true;
      if (compiledSet.mixins) {
        for (const mixinFields of compiledSet.mixins.values()) {
          if (checkMap(mixinFields)) return true;
        }
      }

      return false;
    };

    const stageHidesFieldsByTags = (
      tags: ReadonlySet<string> | undefined
    ): boolean => {
      if (tags === undefined || !compiledSet) return false;
      if (compiledSet.fields) {
        for (const field of compiledSet.fields.values()) {
          if (
            field.acl?.scopeTags &&
            !matchesScopeTags(field.acl.scopeTags, tags)
          ) {
            return true;
          }
        }
      }
      if (compiledSet.mixins) {
        for (const mixinFields of compiledSet.mixins.values()) {
          for (const field of mixinFields.values()) {
            if (
              field.acl?.scopeTags &&
              !matchesScopeTags(field.acl.scopeTags, tags)
            ) {
              return true;
            }
          }
        }
      }

      return false;
    };

    for (let i = 0; i < this.internal.stages.length; i += 1) {
      const stage = getDefined(this.internal.stages[i]);
      const rule = stage.records?.sets.get(setName);
      const stageTags = intersectScopeTags(stage.scopeTags, rule?.scopeTags);

      stageScopeTags.push(stageTags);
      effectiveTags = intersectScopeTags(effectiveTags, stageTags);
      if (stage.sensitivity) {
        stageSensitivities.push(stage.sensitivity);
      }

      if (stage.readOnly) {
        if (mode === 'write') mode = 'read-only';
        allowCreate = false;
        allowDelete = false;
      }

      if (
        compiledSet?.scopeTags &&
        !matchesScopeTags(compiledSet.scopeTags, stageTags)
      ) {
        mode = 'deny';
      }

      const stageHidesByTags =
        stageHidesFieldsByTags(stageTags) ||
        stageHidesFieldsBySensitivity(stage.sensitivity);

      if (stageHidesByTags) hidesAnyField = true;

      if (stage.records) {
        if (!rule) {
          if (stage.records.defaultAccess === 'deny') {
            mode = 'deny';
          } else if (
            stage.records.defaultAccess === 'read-only' &&
            mode === 'write'
          ) {
            mode = 'read-only';
            allowCreate = false;
            allowDelete = false;
          }
          if (stageHidesByTags) allowDelete = false;
        } else {
          stageRules.push({ rule, stage, stageIndex: i });

          if (rule.readOnly) {
            if (mode === 'write') mode = 'read-only';
            allowCreate = false;
            allowDelete = false;
          }
          if (rule.allowCreate === false) allowCreate = false;

          const stageHidesAny = rule.fields !== undefined || stageHidesByTags;

          if (rule.fields) {
            hidesAnyField = true;
            if (!effectiveFields) {
              effectiveFields = new Map(rule.fields);
            } else {
              for (const [fieldKey, prevAccess] of [...effectiveFields]) {
                const nextAccess = rule.fields.get(fieldKey);

                if (!nextAccess) {
                  effectiveFields.delete(fieldKey);
                } else if (prevAccess === 'read' || nextAccess === 'read') {
                  effectiveFields.set(fieldKey, 'read');
                }
              }
            }
          }

          // Strict monotonic intersection per stage: an inner `allowDelete: true`
          // can never widen an outer stage that hid fields without opting in.
          const stageAllowDelete =
            rule.allowDelete !== undefined ? rule.allowDelete : !stageHidesAny;

          allowDelete &&= stageAllowDelete;
        }
      } else if (stageHidesByTags) {
        allowDelete = false;
      }
    }

    // Check schema-level record set `scopeTags` (`#1`).
    if (
      compiledSet?.scopeTags &&
      !matchesScopeTags(compiledSet.scopeTags, effectiveTags)
    ) {
      mode = 'deny';
    }

    // Remove fields denied by any stage's `scopeTags` or `sensitivity`.
    if (mode !== 'deny' && compiledSet) {
      const checkFieldMap = (
        map: ReadonlyMap<
          string,
          Readonly<{
            acl?: Readonly<{
              scopeTags?: readonly string[];
              sensitivity?: { compartments?: readonly string[]; level: string };
            }>;
          }>
        >
      ) => {
        for (const [key, field] of map) {
          if (field.acl?.scopeTags) {
            const allowedInAll = stageScopeTags.every((tags) =>
              matchesScopeTags(field.acl?.scopeTags, tags)
            );

            if (!allowedInAll) {
              hidesAnyField = true;
              effectiveFields?.delete(key);
            }
          }
          const fieldSens = field.acl?.sensitivity;

          if (fieldSens && stageSensitivities.length > 0) {
            const sensAllowed = stageSensitivities.every((sens) =>
              sens.lattice.dominates(sens.clearance, fieldSens)
            );

            if (!sensAllowed) {
              hidesAnyField = true;
              effectiveFields?.delete(key);
            }
          }
        }
      };

      if (compiledSet.fields) checkFieldMap(compiledSet.fields);
      if (compiledSet.mixins) {
        for (const mixinFields of compiledSet.mixins.values()) {
          checkFieldMap(mixinFields);
        }
      }
    }

    if (mode !== 'write') {
      allowCreate = false;
      allowDelete = false;
    }

    let orderFieldVisible = false;

    if (mode !== 'deny' && compiledSet?.orderField) {
      const { orderField } = compiledSet;
      const inFields =
        effectiveFields === undefined || effectiveFields.has(orderField);
      const schemaField = compiledSet.fields?.get(orderField);
      const tagAllowed = stageScopeTags.every((tags) =>
        matchesScopeTags(schemaField?.acl?.scopeTags, tags)
      );
      const orderFieldSens = schemaField?.acl?.sensitivity;
      const sensAllowed =
        !orderFieldSens ||
        stageSensitivities.every((sens) =>
          sens.lattice.dominates(sens.clearance, orderFieldSens)
        );

      orderFieldVisible = inFields && tagAllowed && sensAllowed;
    }

    return Object.freeze({
      allowCreate,
      allowDelete,
      fields: effectiveFields,
      hidesAnyField,
      mode,
      orderFieldVisible,
      scopeTags: effectiveTags,
      stageRules: Object.freeze(stageRules),
      stageScopeTags: Object.freeze(stageScopeTags),
      stageSensitivities: Object.freeze(stageSensitivities),
    });
  }

  isFieldVisibleInPolicy(
    setName: string,
    fieldKey: string,
    policy: ResolvedRecordSetPolicy,
    schema: CompiledEditorSchema | null | undefined
  ): boolean {
    if (policy.mode === 'deny') return false;
    if (policy.fields !== undefined && !policy.fields.has(fieldKey)) {
      return false;
    }
    const compiledSet = schema?.recordSets.get(setName);
    const field =
      compiledSet?.fields?.get(fieldKey) ??
      (compiledSet?.mixins
        ? [...compiledSet.mixins.values()]
            .map((m) => m.get(fieldKey))
            .find(Boolean)
        : undefined);

    if (field?.acl?.scopeTags) {
      for (const tags of policy.stageScopeTags) {
        if (!matchesScopeTags(field.acl.scopeTags, tags)) {
          return false;
        }
      }
    }
    if (field?.acl?.sensitivity) {
      for (const sens of policy.stageSensitivities) {
        if (!sens.lattice.dominates(sens.clearance, field.acl.sensitivity)) {
          return false;
        }
      }
    }

    return true;
  }

  private isFieldWritableInStage(
    setName: string,
    fieldKey: string,
    stage: InternalLensStage,
    schema: CompiledEditorSchema | null | undefined
  ): boolean {
    if (stage.readOnly) return false;
    const compiledSet = schema?.recordSets.get(setName);
    const rule = stage.records?.sets.get(setName);

    if (
      stage.records &&
      !rule &&
      stage.records.defaultAccess !== 'passthrough'
    ) {
      return false;
    }
    if (rule?.readOnly) return false;
    if (rule?.fields && rule.fields.get(fieldKey) !== 'write') {
      return false;
    }
    const stageTags = intersectScopeTags(stage.scopeTags, rule?.scopeTags);

    if (
      compiledSet?.scopeTags &&
      !matchesScopeTags(compiledSet.scopeTags, stageTags)
    ) {
      return false;
    }
    const field =
      compiledSet?.fields?.get(fieldKey) ??
      (compiledSet?.mixins
        ? [...compiledSet.mixins.values()]
            .map((m) => m.get(fieldKey))
            .find(Boolean)
        : undefined);

    if (
      field?.acl?.scopeTags &&
      !matchesScopeTags(field.acl.scopeTags, stageTags)
    ) {
      return false;
    }
    if (
      field?.acl?.sensitivity &&
      stage.sensitivity &&
      !stage.sensitivity.lattice.dominates(
        stage.sensitivity.clearance,
        field.acl.sensitivity
      )
    ) {
      return false;
    }

    return true;
  }

  isFieldWritableInPolicy(
    setName: string,
    fieldKey: string,
    policy: ResolvedRecordSetPolicy,
    schema: CompiledEditorSchema | null | undefined
  ): boolean {
    if (policy.mode !== 'write') return false;
    if (!this.isFieldVisibleInPolicy(setName, fieldKey, policy, schema)) {
      return false;
    }
    if (policy.fields !== undefined) {
      return policy.fields.get(fieldKey) === 'write';
    }

    return true;
  }

  private projectRecordObject(
    setName: string,
    record: Readonly<Record<string, EditorJsonValue>>,
    policy: ResolvedRecordSetPolicy,
    schema: CompiledEditorSchema | null | undefined
  ): Readonly<Record<string, EditorJsonValue>> {
    if (
      policy.fields === undefined &&
      policy.scopeTags === undefined &&
      policy.stageSensitivities.length === 0
    ) {
      return record;
    }

    const projected: Record<string, EditorJsonValue> = {};

    for (const [key, value] of Object.entries(record)) {
      if (this.isFieldVisibleInPolicy(setName, key, policy, schema)) {
        projected[key] = value;
      }
    }

    return Object.freeze(projected);
  }

  private projectRecordStoreForStage(
    stage: InternalLensStage,
    inputStore: RecordStore,
    schema: CompiledEditorSchema | null | undefined,
    upstreamCtx: LensReadContext,
    scope: SchemaRecordScope
  ): RecordStore {
    const nextStore: Record<string, RecordStore[string]> = {};
    const setNames = Object.keys(inputStore);

    for (const setName of setNames) {
      if (isInternalRecordSet(setName)) {
        // `shared-state` only flows when stateFields !== 'deny'.
        if (
          setName === V4_REGISTER_SET &&
          stage.stateFields !== 'deny' &&
          scope === 'document'
        ) {
          nextStore[setName] = getDefined(inputStore[setName]);
        }
        continue;
      }

      const compiledSet = schema?.recordSets.get(setName);
      const setScope =
        compiledSet?.scope === 'session' ? 'session' : 'document';

      if (setScope !== scope) continue;

      // Preserve authored-mode internal record sets past `records.defaultAccess: 'deny'`
      // so `pruneUnreachableAuthoredRecords` remains the single visibility filter.
      if (
        hasAuthoredRuntime(this.owner) &&
        AUTHORED_INTERNAL_RECORD_SETS.has(setName)
      ) {
        const authoredVersion = getRecordSetVersion(inputStore, setName);

        if (authoredVersion) nextStore[setName] = authoredVersion;
        continue;
      }

      const rule = stage.records?.sets.get(setName);

      if (stage.records && !rule && stage.records.defaultAccess === 'deny') {
        continue;
      }

      const stageTags = intersectScopeTags(stage.scopeTags, rule?.scopeTags);

      if (
        compiledSet?.scopeTags &&
        !matchesScopeTags(compiledSet.scopeTags, stageTags)
      ) {
        continue;
      }

      const version = getRecordSetVersion(inputStore, setName);

      if (!version) continue;

      const ids = getRecordIds(inputStore, setName);

      const stageSens = stage.sensitivity;

      // Fast path: no row filter, no field filter, no tag filter, no sensitivity filter -> reuse persistent set version O(1).
      if (
        !rule?.where &&
        !rule?.fields &&
        stageTags === undefined &&
        stageSens === undefined
      ) {
        nextStore[setName] = version;
        continue;
      }

      let ops: RecordStore = EMPTY_RECORD_STORE;

      for (const id of ids) {
        const rec = readRecord(version, id) as
          | Readonly<Record<string, EditorJsonValue>>
          | undefined;

        if (!rec) continue;
        if (stageSens) {
          const rowLabel = readExplicitSensitivityLabelFailClosed(
            rec,
            stageSens.lattice,
            stageSens.labelProperty
          );

          if (
            rowLabel &&
            !stageSens.lattice.dominates(stageSens.clearance, rowLabel)
          ) {
            continue;
          }
        }
        if (rule?.where && !rule.where(rec, id, upstreamCtx)) {
          continue;
        }

        let projectedRec = rec;

        if (
          rule?.fields ||
          stageTags !== undefined ||
          stageSens !== undefined
        ) {
          const filtered: Record<string, EditorJsonValue> = {};

          for (const [key, val] of Object.entries(rec)) {
            if (rule?.fields && !rule.fields.has(key)) continue;
            if (
              (stageTags !== undefined || stageSens !== undefined) &&
              compiledSet
            ) {
              const fieldDef =
                compiledSet.fields?.get(key) ??
                (compiledSet.mixins
                  ? [...compiledSet.mixins.values()]
                      .map((m) => m.get(key))
                      .find(Boolean)
                  : undefined);

              if (
                stageTags !== undefined &&
                fieldDef?.acl?.scopeTags &&
                !matchesScopeTags(fieldDef.acl.scopeTags, stageTags)
              ) {
                continue;
              }
              if (
                stageSens !== undefined &&
                fieldDef?.acl?.sensitivity &&
                !stageSens.lattice.dominates(
                  stageSens.clearance,
                  fieldDef.acl.sensitivity
                )
              ) {
                continue;
              }
            }
            filtered[key] = val;
          }
          projectedRec = Object.freeze(filtered);
        }

        ops = applyRecordOps(ops, recordPut(ops, setName, id, projectedRec));
      }

      const builtVersion = getRecordSetVersion(ops, setName);

      if (builtVersion) {
        nextStore[setName] = builtVersion;
      }
    }

    return Object.keys(nextStore).length === 0
      ? EMPTY_RECORD_STORE
      : Object.freeze(nextStore);
  }

  private buildStageReadContext(
    root: string,
    stageDoc: EditorDocumentValue,
    stageSessionRecords: RecordStore,
    stageRecordsApi: IndexReadRecordsApi,
    schemaView: IndexSchemaView,
    stageIndex: number,
    baseLane: ActiveProjectionLane = 'stored',
    prepared: unknown = undefined
  ): LensReadContext {
    const { owner } = this;

    const indexReader: EditorIndexReader = ((
      handle: unknown,
      key?: string | number
    ) => {
      const host = getRegisteredLensIndexHost();

      if (!host) {
        throw new Error('Lens index host is not registered.');
      }

      // Evaluate index strictly inside the upstream stage's frame (including stage 0
      // on frozen `{ document, lens }` or `{ authored, lens }` projections) so predicates
      // never observe live owner state or outer-hidden blocks/records.
      const upstreamProjection: ActiveLensProjection = Object.freeze({
        document: stageDoc,
        indexRevision: this.projectionRevision,
        readRecords: stageRecordsApi,
        session: { outerStage: stageIndex, session: this },
        sessionRecords: stageSessionRecords,
      });

      return withActiveScopeFrame(
        owner,
        {
          lensProjection: upstreamProjection,
          readProjection: { lane: baseLane, value: stageDoc },
        },
        () => host.readIndex(owner, handle, key)
      );
    }) as EditorIndexReader;

    return Object.freeze({
      index: indexReader,
      prepared,
      records: stageRecordsApi,
      root,
      schema: schemaView,
    });
  }

  private resolveStagePrepared(
    stage: InternalLensStage,
    stageDoc: EditorDocumentValue,
    stageDocRecords: RecordStore,
    stageSessionRecords: RecordStore,
    baseCtx: LensReadContext
  ): unknown {
    if (!stage.prepare) return undefined;

    let byChildren = this.prepareMemo.get(stage);

    if (!byChildren) {
      byChildren = new WeakMap();
      this.prepareMemo.set(stage, byChildren);
    }

    let entries = byChildren.get(stageDoc.children);

    if (!entries) {
      entries = [];
      byChildren.set(stageDoc.children, entries);
    }

    const rootsShallowEqual = (
      a: EditorDocumentValue['roots'],
      b: EditorDocumentValue['roots']
    ): boolean => {
      if (a === b) return true;
      if (!a || !b) return false;
      const aKeys = Object.keys(a);
      const bKeys = Object.keys(b);

      if (aKeys.length !== bKeys.length) return false;
      for (const key of aKeys) {
        if (a[key] !== b[key]) return false;
      }

      return true;
    };

    for (const entry of entries) {
      if (
        entry.docRecords === stageDocRecords &&
        entry.sessionRecords === stageSessionRecords &&
        entry.meta === stageDoc.meta &&
        rootsShallowEqual(entry.roots, stageDoc.roots)
      ) {
        return entry.value;
      }
    }

    const value = stage.prepare(
      stageDoc,
      baseCtx as LensReadContext<undefined>
    );

    // Cap per-children entries so edits to named roots or records never grow unboundedly.
    if (entries.length >= 4) {
      entries.shift();
    }
    entries.push(
      Object.freeze({
        docRecords: stageDocRecords,
        meta: stageDoc.meta,
        roots: stageDoc.roots,
        sessionRecords: stageSessionRecords,
        value,
      })
    );

    return value;
  }

  /**
   * Evaluate `stage.blocks.where` with automatic dependency-tracked O(1) per-block memoization.
   */
  private evaluateBlockWhere(
    stage: InternalLensStage,
    where: (block: ReadElement, ctx: LensBlockContext) => boolean,
    block: ReadElement,
    childIndex: number,
    siblings: readonly ReadElement[],
    baseCtx: LensReadContext,
    docRecordsToken: object,
    sessionRecordsToken: object
  ): boolean {
    const pureMap = this.pureBlockMemo.get(stage);

    if (pureMap?.has(block)) {
      return getDefined(pureMap.get(block));
    }

    const recMap = this.recordAwareBlockMemo
      .get(stage)
      ?.get(docRecordsToken)
      ?.get(sessionRecordsToken);

    if (recMap?.has(block)) {
      return getDefined(recMap.get(block));
    }

    let readPosition = false;
    let readPrepared = false;
    let readRecordsOrIndex = false;

    const trackedCtx: LensBlockContext = {
      get childIndex() {
        readPosition = true;
        return childIndex;
      },
      get index() {
        readPosition = true;
        return baseCtx.index;
      },
      get prepared() {
        readPrepared = true;
        return baseCtx.prepared;
      },
      get records() {
        readRecordsOrIndex = true;
        return baseCtx.records;
      },
      get root() {
        readPosition = true;
        return baseCtx.root;
      },
      get schema() {
        return baseCtx.schema;
      },
      get siblings() {
        readPosition = true;
        return siblings;
      },
    };

    const result = Boolean(where(block, trackedCtx));

    if (!readPosition && !readRecordsOrIndex && !readPrepared) {
      let map = this.pureBlockMemo.get(stage);

      if (!map) {
        map = new WeakMap();
        this.pureBlockMemo.set(stage, map);
      }
      map.set(block, result);
    } else if (!readPosition && readRecordsOrIndex && !readPrepared) {
      let byDoc = this.recordAwareBlockMemo.get(stage);

      if (!byDoc) {
        byDoc = new WeakMap();
        this.recordAwareBlockMemo.set(stage, byDoc);
      }
      let bySession = byDoc.get(docRecordsToken);

      if (!bySession) {
        bySession = new WeakMap();
        byDoc.set(docRecordsToken, bySession);
      }
      let map = bySession.get(sessionRecordsToken);

      if (!map) {
        map = new WeakMap();
        bySession.set(sessionRecordsToken, map);
      }
      map.set(block, result);
    }

    return result;
  }

  /**
   * Compute (or return cached) immutable projection snapshot for `(baseDoc, baseSessionRecords, baseLane)`.
   */
  project(
    baseDoc: EditorDocumentValue,
    baseSessionRecords: RecordStore,
    baseLane: ActiveProjectionLane = 'stored'
  ): LensProjectionSnapshot {
    const { owner } = this;
    const schema = getCompiledEditorSchema(owner);
    const schemaId = getEditorSchema(owner).identity();
    const store = peekOwnerStore(owner);
    const configRev = store?.admissionRevision ?? 0;
    const authoredRev = store?.editedVersion ?? 0;

    if (
      this.cachedSnapshot &&
      this.cacheKey &&
      this.cacheKey.baseDoc === baseDoc &&
      this.cacheKey.baseSessionRecords === baseSessionRecords &&
      this.cacheKey.baseLane === baseLane &&
      this.cacheKey.schemaId === schemaId &&
      this.cacheKey.configRev === configRev &&
      this.cacheKey.authoredRev === authoredRev
    ) {
      return this.cachedSnapshot;
    }

    if (
      this.lastMemoSchemaId !== schemaId ||
      this.lastMemoConfigRev !== configRev
    ) {
      this.pureBlockMemo = new WeakMap();
      this.recordAwareBlockMemo = new WeakMap();
      this.prepareMemo = new WeakMap();
      this.lastMemoSchemaId = schemaId;
      this.lastMemoConfigRev = configRev;
    }

    if (this.materializing) {
      throw new EditorLensError(
        'reentrant-lens',
        'Cannot re-enter a lens projection while it is already materializing.'
      );
    }

    this.materializing = true;
    try {
      const schemaView =
        getRegisteredLensIndexHost()?.createSchemaView(owner) ??
        createFallbackSchemaView(owner);
      const allCanonicalRoots = collectDocRootNames(baseDoc);

      // Compute final effective record policies for all known sets (schema + present stores).
      const allSetNames = new Set<string>();

      if (schema) {
        for (const name of schema.recordSets.keys()) allSetNames.add(name);
      }
      for (const name of Object.keys(getValueRecords(baseDoc))) {
        if (!isInternalRecordSet(name)) allSetNames.add(name);
      }
      for (const name of Object.keys(baseSessionRecords)) {
        if (!isInternalRecordSet(name)) allSetNames.add(name);
      }
      for (const stage of this.internal.stages) {
        if (stage.records) {
          for (const name of stage.records.sets.keys()) allSetNames.add(name);
        }
      }

      const finalPolicies = new Map<string, ResolvedRecordSetPolicy>();

      for (const name of allSetNames) {
        finalPolicies.set(name, this.resolveRecordSetPolicy(name, schema));
      }

      // Stage-by-stage forward evaluation (outer -> inner).
      let curDoc = baseDoc;
      let curDocRecords = getValueRecords(baseDoc);
      let curSessionRecords = baseSessionRecords;
      let curVisibleRoots = new Set<string>(allCanonicalRoots);
      this.activeMaterializingVisibleRoots = curVisibleRoots;
      const stageSnapshots: StageProjectionFrame[] = [];

      const allOwnedRoots = new Set<string>();

      for (const root of allCanonicalRoots) {
        const children = rootChildrenOfDoc(baseDoc, root);

        if (children) {
          collectOwnedRootsInChildren(children, owner, allOwnedRoots);
        }
      }
      const hiddenOwnedRoots = new Set<string>();

      // Track composed root coordinate mappings from canonical -> current stage output.
      const composedRoots = new Map<
        string,
        {
          basePath: Path;
          canonicalChildren: readonly Descendant[];
          hiddenDescendantPaths: Path[];
          hoistAnchorCanonicalIndex: number | undefined;
          hoistAnchorId: string | undefined;
          hoistMode: 'container' | 'section' | undefined;
          hoistWritableSpan:
            | Readonly<{ endCanonical: number; startCanonical: number }>
            | undefined;
          missingSubtree: boolean;
          parentContainerId: string | undefined;
          protectAnchor: boolean;
          protectedAnchorCanonicalIndices: ReadonlySet<number>;
          protectedAnchorIds: ReadonlySet<string>;
          prunedCanonicalIndices: Set<number>;
          viewToCanonical: number[];
        }
      >();

      for (const root of allCanonicalRoots) {
        const children = rootChildrenOfDoc(baseDoc, root) ?? [];

        composedRoots.set(root, {
          basePath: [],
          canonicalChildren: children,
          hiddenDescendantPaths: [],
          hoistAnchorCanonicalIndex: undefined,
          hoistAnchorId: undefined,
          hoistMode: undefined,
          hoistWritableSpan: undefined,
          missingSubtree: false,
          parentContainerId: undefined,
          protectAnchor: false,
          protectedAnchorCanonicalIndices: new Set<number>(),
          protectedAnchorIds: new Set<string>(),
          prunedCanonicalIndices: new Set<number>(),
          viewToCanonical: children.map((_, idx) => idx),
        });
      }

      const fullPassthroughPolicies = new Map<
        string,
        ResolvedRecordSetPolicy
      >();

      for (const name of allSetNames) {
        const compiledSet = schema?.recordSets.get(name);

        fullPassthroughPolicies.set(
          name,
          Object.freeze({
            allowCreate: true,
            allowDelete: true,
            fields: undefined,
            hidesAnyField: false,
            mode: 'write' as const,
            orderFieldVisible: Boolean(compiledSet?.orderField),
            scopeTags: undefined,
            stageRules: Object.freeze([]),
            stageScopeTags: Object.freeze([]),
            stageSensitivities: Object.freeze([]),
          })
        );
      }

      const elementTextMasksMutable = new Map<
        string,
        CompiledElementTextMask[]
      >();
      const maskedElementRefs = new WeakMap<Element, ElementTextMaskStack>();
      const canonicalRefToMaskList = new Map<
        Element,
        CompiledElementTextMask[]
      >();
      const prunedElementRefs = new WeakMap<
        Element,
        PrunedElementMappingStack
      >();
      const canonicalRefToPruneList = new Map<
        Element,
        PrunedElementMapping[]
      >();
      const projectedToCanonicalEl = new WeakMap<Element, Element>();
      let narrowedAnyTreeContent = false;

      for (
        let stageIdx = 0;
        stageIdx < this.internal.stages.length;
        stageIdx += 1
      ) {
        const stage = getDefined(this.internal.stages[stageIdx]);
        const upstreamRecordsApi = toIndexRecordsApi(
          createRecordReadApiForStores(
            curDocRecords,
            curSessionRecords,
            schema,
            fullPassthroughPolicies
          )
        );
        const stageBlockFrames = new Map<string, StageRootBlockFrame>();

        const prepareBaseCtx = this.buildStageReadContext(
          MAIN_ROOT_KEY,
          curDoc,
          curSessionRecords,
          upstreamRecordsApi,
          schemaView,
          stageIdx,
          baseLane
        );
        const stagePrepared = this.resolveStagePrepared(
          stage,
          curDoc,
          curDocRecords,
          curSessionRecords,
          prepareBaseCtx
        );

        stageSnapshots.push(
          Object.freeze({
            document: curDoc,
            prepared: stagePrepared,
            recordsApi: upstreamRecordsApi,
            rootBlockFrames: stageBlockFrames,
            sessionRecords: curSessionRecords,
          })
        );

        const upstreamMainCtx =
          stagePrepared === undefined
            ? prepareBaseCtx
            : this.buildStageReadContext(
                MAIN_ROOT_KEY,
                curDoc,
                curSessionRecords,
                upstreamRecordsApi,
                schemaView,
                stageIdx,
                baseLane,
                stagePrepared
              );

        // 1. Roots narrowing
        const nextVisibleRoots = new Set<string>();

        for (const root of curVisibleRoots) {
          if (!stage.roots) {
            nextVisibleRoots.add(root);
            continue;
          }
          const rootCtx =
            root === MAIN_ROOT_KEY
              ? upstreamMainCtx
              : this.buildStageReadContext(
                  root,
                  curDoc,
                  curSessionRecords,
                  upstreamRecordsApi,
                  schemaView,
                  stageIdx,
                  baseLane,
                  stagePrepared
                );

          if (stage.roots.allow(root, rootCtx)) {
            nextVisibleRoots.add(root);
          }
        }
        curVisibleRoots = nextVisibleRoots;
        this.activeMaterializingVisibleRoots = curVisibleRoots;

        // 2. Record stores narrowing (document + session)
        const nextDocRecords = this.projectRecordStoreForStage(
          stage,
          curDocRecords,
          schema,
          upstreamMainCtx,
          'document'
        );
        const nextSessionRecords = this.projectRecordStoreForStage(
          stage,
          curSessionRecords,
          schema,
          upstreamMainCtx,
          'session'
        );

        // 3. Blocks & subtree narrowing per visible root
        const nextRootsMap: Record<string, readonly Descendant[]> = {};
        const docRecordsToken = curDocRecords;
        const sessionRecordsToken = curSessionRecords;

        for (const root of curVisibleRoots) {
          const curChildren = rootChildrenOfDoc(curDoc, root) ?? [];
          const prevComposed = getDefined(composedRoots.get(root));
          const stageCtx =
            root === MAIN_ROOT_KEY
              ? upstreamMainCtx
              : this.buildStageReadContext(
                  root,
                  curDoc,
                  curSessionRecords,
                  upstreamRecordsApi,
                  schemaView,
                  stageIdx,
                  baseLane,
                  stagePrepared
                );

          let workingChildren: readonly Descendant[] = curChildren;
          let workingStageIndices: number[] = curChildren.map((_, idx) => idx);
          let stageBasePath: Path = prevComposed.basePath;
          let stageCanonicalChildren: readonly Descendant[] =
            prevComposed.canonicalChildren;
          let stageViewToCanonical: number[] = prevComposed.viewToCanonical;
          let stageMissingSubtree = prevComposed.missingSubtree;
          let stageParentContainerId = prevComposed.parentContainerId;
          let stageHoistAnchorId = prevComposed.hoistAnchorId;
          let stageHoistAnchorCanonicalIndex =
            prevComposed.hoistAnchorCanonicalIndex;
          let stageHoistMode = prevComposed.hoistMode;
          let stageHoistWritableSpan = prevComposed.hoistWritableSpan;
          let stageProtectAnchor = prevComposed.protectAnchor;
          let stageProtectedAnchorIndices = new Set(
            prevComposed.protectedAnchorCanonicalIndices
          );
          const stageProtectedAnchorIds = new Set(
            prevComposed.protectedAnchorIds
          );
          const stageHiddenDescendantPaths = [
            ...prevComposed.hiddenDescendantPaths,
          ];
          const stagePrunedCanonicalIndices = new Set(
            prevComposed.prunedCanonicalIndices
          );

          if (!stageMissingSubtree && stage.blocks?.hoist !== undefined) {
            const { hoist } = stage.blocks;
            const found = findElementPathById(curChildren, hoist.id);

            stageHoistAnchorId = hoist.id;
            if (!found) {
              stageMissingSubtree = true;
              workingChildren = [];
              stageCanonicalChildren = [];
              stageViewToCanonical = [];
              stageHoistAnchorCanonicalIndex = undefined;
              stageHoistWritableSpan = undefined;
              stageProtectAnchor = false;
            } else {
              const topViewIdx = getDefined(found.path[0]);
              const topCanonicalIdx = getDefined(
                prevComposed.viewToCanonical[topViewIdx]
              );
              const canonicalAnchorPath: Path = [
                ...prevComposed.basePath,
                topCanonicalIdx,
                ...found.path.slice(1),
              ];

              let resolvedSection = false;
              let resolvedContainer = false;

              if (
                hoist.mode === 'section' ||
                (hoist.mode === 'auto' && hoist.range !== undefined)
              ) {
                const isTopLevelInStage = found.path.length === 1;
                const parentElement = isTopLevelInStage
                  ? null
                  : readElementAtPath(curChildren, found.path.slice(0, -1));
                const siblings = (
                  isTopLevelInStage
                    ? curChildren
                    : (parentElement?.children ?? [])
                ) as readonly ReadElement[];
                const anchorSiblingIdx = getDefined(found.path.at(-1));
                const hoistCtx = Object.freeze({
                  ...stageCtx,
                  parentPath: Object.freeze(found.path.slice(0, -1)),
                });
                const rangeResult = hoist.range
                  ? hoist.range(siblings, anchorSiblingIdx, hoistCtx)
                  : null;

                if (rangeResult !== null) {
                  const { endIndex, startIndex } = rangeResult;

                  if (
                    !Number.isInteger(startIndex) ||
                    !Number.isInteger(endIndex) ||
                    startIndex < 0 ||
                    endIndex >= siblings.length ||
                    startIndex > anchorSiblingIdx ||
                    endIndex < anchorSiblingIdx
                  ) {
                    throw new RangeError(
                      `Lens blocks.hoist.range returned invalid range [${String(startIndex)}..${String(endIndex)}] for anchor index ${anchorSiblingIdx} in ${siblings.length} siblings.`
                    );
                  }

                  if (isTopLevelInStage) {
                    const nextIndices: number[] = [];

                    for (let idx = startIndex; idx <= endIndex; idx += 1) {
                      nextIndices.push(
                        getDefined(prevComposed.viewToCanonical[idx])
                      );
                    }
                    stageViewToCanonical = nextIndices;
                    workingChildren = siblings.slice(startIndex, endIndex + 1);
                    workingStageIndices = workingStageIndices.slice(
                      startIndex,
                      endIndex + 1
                    );
                    stageHoistAnchorCanonicalIndex = getDefined(
                      prevComposed.viewToCanonical[anchorSiblingIdx]
                    );
                    const nextStart = getDefined(nextIndices[0]);
                    const nextEnd = getDefined(nextIndices.at(-1));
                    const prevSpan = prevComposed.hoistWritableSpan;

                    stageHoistWritableSpan = Object.freeze({
                      endCanonical: prevSpan
                        ? Math.min(prevSpan.endCanonical, nextEnd)
                        : nextEnd,
                      startCanonical: prevSpan
                        ? Math.max(prevSpan.startCanonical, nextStart)
                        : nextStart,
                    });
                    if (hoist.protectAnchor) {
                      stageProtectedAnchorIndices.add(
                        stageHoistAnchorCanonicalIndex
                      );
                      stageProtectedAnchorIds.add(hoist.id);
                    }
                  } else {
                    const parentId =
                      parentElement &&
                      typeof (parentElement as Readonly<{ id?: unknown }>)
                        .id === 'string' &&
                      (parentElement as Readonly<{ id: string }>).id.length > 0
                        ? (parentElement as Readonly<{ id: string }>).id
                        : undefined;
                    const nextIndices: number[] = [];

                    for (let idx = startIndex; idx <= endIndex; idx += 1) {
                      nextIndices.push(idx);
                    }
                    stageBasePath = canonicalAnchorPath.slice(0, -1);
                    stageParentContainerId = parentId;
                    stageCanonicalChildren = parentElement?.children ?? [];
                    stageViewToCanonical = nextIndices;
                    workingChildren = siblings.slice(startIndex, endIndex + 1);
                    workingStageIndices = [...nextIndices];
                    stageHoistAnchorCanonicalIndex = anchorSiblingIdx;
                    stageHoistWritableSpan = Object.freeze({
                      endCanonical: endIndex,
                      startCanonical: startIndex,
                    });
                    stageProtectedAnchorIndices = hoist.protectAnchor
                      ? new Set([anchorSiblingIdx])
                      : new Set();
                    if (hoist.protectAnchor) {
                      stageProtectedAnchorIds.add(hoist.id);
                    }
                  }

                  stageHoistMode = 'section';
                  stageProtectAnchor =
                    hoist.protectAnchor || stageProtectedAnchorIndices.size > 0;
                  resolvedSection = true;
                }
              }

              if (
                !resolvedSection &&
                (hoist.mode === 'container' || hoist.mode === 'auto') &&
                isContainerBlockElement(found.element, this.owner)
              ) {
                stageBasePath = canonicalAnchorPath;
                stageParentContainerId = hoist.id;
                stageCanonicalChildren = found.element.children;
                workingChildren = found.element.children;
                stageViewToCanonical = found.element.children.map((_, i) => i);
                workingStageIndices = [...stageViewToCanonical];
                stageHoistMode = 'container';
                stageHoistAnchorCanonicalIndex = undefined;
                stageHoistWritableSpan = undefined;
                stageProtectAnchor = false;
                stageProtectedAnchorIndices = new Set();
                resolvedContainer = true;
              }

              if (!resolvedSection && !resolvedContainer) {
                stageMissingSubtree = true;
                workingChildren = [];
                stageCanonicalChildren = [];
                stageViewToCanonical = [];
                stageHoistAnchorCanonicalIndex = undefined;
                stageHoistWritableSpan = undefined;
                stageProtectAnchor = false;
              }
            }
          }

          // Snapshot this stage's own upstream sibling list, basePath & index mapping so
          // `blocks.writable` and `blocks.canRemove` resolve each stage's enclosing block cleanly.
          const canonicalToStageIndex = new Map<number, number>();

          for (let idx = 0; idx < stageViewToCanonical.length; idx += 1) {
            canonicalToStageIndex.set(
              getDefined(stageViewToCanonical[idx]),
              idx
            );
          }
          stageBlockFrames.set(
            root,
            Object.freeze({
              basePath: Object.freeze([...stageBasePath]),
              canonicalToStageIndex,
              children: Object.freeze([...workingChildren]),
            })
          );

          if (!stageMissingSubtree && stage.blocks?.select) {
            const elements = workingChildren as readonly ReadElement[];
            const selected = stage.blocks.select(elements, stageCtx);
            const nextIndices: number[] = [];
            let last = -1;

            for (const rawIdx of selected) {
              if (
                !Number.isInteger(rawIdx) ||
                rawIdx < 0 ||
                rawIdx >= workingChildren.length
              ) {
                throw new RangeError(
                  `Lens blocks.select returned out-of-bounds index ${String(rawIdx)}.`
                );
              }
              if (rawIdx <= last) {
                throw new RangeError(
                  `Lens blocks.select must return strictly increasing indices (got ${rawIdx} after ${last}).`
                );
              }
              last = rawIdx;
              nextIndices.push(getDefined(stageViewToCanonical[rawIdx]));
            }
            stageViewToCanonical = nextIndices;
            workingChildren = selected.map((idx) =>
              getDefined(workingChildren[idx])
            );
            workingStageIndices = selected.map((idx) =>
              getDefined(workingStageIndices[idx])
            );
          } else if (!stageMissingSubtree && stage.blocks?.where) {
            const elements = workingChildren as readonly ReadElement[];
            const nextIndices: number[] = [];
            const nextStageIndices: number[] = [];
            const nextBlocks: Descendant[] = [];

            for (let i = 0; i < elements.length; i += 1) {
              const block = getDefined(elements[i]);

              if (
                this.evaluateBlockWhere(
                  stage,
                  stage.blocks.where,
                  block,
                  i,
                  elements,
                  stageCtx,
                  docRecordsToken,
                  sessionRecordsToken
                )
              ) {
                nextIndices.push(getDefined(stageViewToCanonical[i]));
                nextStageIndices.push(getDefined(workingStageIndices[i]));
                nextBlocks.push(block);
              }
            }
            stageViewToCanonical = nextIndices;
            workingStageIndices = nextStageIndices;
            workingChildren = nextBlocks;
          }

          const hasHiddenOwnedRoots =
            allOwnedRoots.size > 0 &&
            [...allOwnedRoots].some(
              (ownedRoot) => !curVisibleRoots.has(ownedRoot)
            );

          if (
            !stageMissingSubtree &&
            (stage.elements?.where || hasHiddenOwnedRoots)
          ) {
            const where = stage.elements?.where ?? (() => true);
            const nextIndices: number[] = [];
            const nextStageIndices: number[] = [];
            const nextBlocks: Descendant[] = [];
            const ownerSchema = getEditorSchema(owner);
            const ownsHiddenRoot = hasHiddenOwnedRoots
              ? (el: Element): boolean =>
                  ownerSchema
                    .getElementOwnedRoots(el)
                    .some(
                      (owned) =>
                        Boolean(owned.root) && !curVisibleRoots.has(owned.root)
                    )
              : undefined;
            const mapUpstreamChildToCanonical = (
              parentEl: Element,
              childIndex: number
            ): number => {
              const prevStack = canonicalRefToPruneList.get(parentEl);

              if (!prevStack || prevStack.length === 0) return childIndex;

              return (
                mapViewChildThroughPrunedStack(prevStack, childIndex) ??
                childIndex
              );
            };

            for (let i = 0; i < workingChildren.length; i += 1) {
              const node = getDefined(workingChildren[i]);
              const cIdx = getDefined(stageViewToCanonical[i]);
              const sIdx = getDefined(workingStageIndices[i]);

              if (!ElementApi.isElement(node)) {
                nextIndices.push(cIdx);
                nextStageIndices.push(sIdx);
                nextBlocks.push(node);
                continue;
              }

              const outcome = projectTopLevelBlockWithElementsWhere(
                node,
                sIdx,
                [...stageBasePath, cIdx],
                where,
                stageCtx,
                stageHiddenDescendantPaths,
                (upstreamEl, projectedEl, mapping) => {
                  narrowedAnyTreeContent = true;
                  const rootCanonicalEl =
                    projectedToCanonicalEl.get(upstreamEl) ?? upstreamEl;

                  projectedToCanonicalEl.set(projectedEl, rootCanonicalEl);
                  const prevList = canonicalRefToPruneList.get(upstreamEl);
                  const nextList = prevList
                    ? [...prevList, mapping]
                    : [mapping];

                  canonicalRefToPruneList.set(projectedEl, nextList);
                  const frozenStack = Object.freeze([...nextList]);

                  prunedElementRefs.set(rootCanonicalEl, frozenStack);
                  prunedElementRefs.set(upstreamEl, frozenStack);
                  prunedElementRefs.set(projectedEl, frozenStack);
                },
                ownsHiddenRoot,
                mapUpstreamChildToCanonical
              );

              if (outcome.hidden) {
                narrowedAnyTreeContent = true;
                continue;
              }

              if (outcome.pruned) {
                stagePrunedCanonicalIndices.add(cIdx);
              }
              nextIndices.push(cIdx);
              nextStageIndices.push(sIdx);
              nextBlocks.push(outcome.element);
            }

            stageViewToCanonical = nextIndices;
            workingStageIndices = nextStageIndices;
            workingChildren = nextBlocks;
          }

          if (stageViewToCanonical.length < stageCanonicalChildren.length) {
            narrowedAnyTreeContent = true;
          }

          if (!stageMissingSubtree && stage.text?.mask) {
            workingChildren = projectChildrenWithTextMask(
              workingChildren,
              stage.text.mask,
              stageCtx,
              owner,
              baseLane,
              (upstreamEl, maskedEl, compiledMask) => {
                narrowedAnyTreeContent = true;
                const prevList = canonicalRefToMaskList.get(upstreamEl);
                const nextList = prevList
                  ? [...prevList, compiledMask]
                  : [compiledMask];

                canonicalRefToMaskList.set(maskedEl, nextList);
                const frozenStack = Object.freeze([...nextList]);

                maskedElementRefs.set(upstreamEl, frozenStack);
                maskedElementRefs.set(maskedEl, frozenStack);
                if (compiledMask.elementId) {
                  let byId = elementTextMasksMutable.get(
                    compiledMask.elementId
                  );

                  if (!byId) {
                    byId = [];
                    elementTextMasksMutable.set(compiledMask.elementId, byId);
                  }
                  byId.push(compiledMask);
                }
              }
            );
          }

          // Always allocate a fresh outer array shell reusing exact frozen Element items
          // so each lens view gets its own SnapshotIndex keyed by array identity while
          // sharing canonical base-lane NodeKeys.
          const freshChildren = Object.freeze([...workingChildren]);

          composedRoots.set(root, {
            basePath: stageBasePath,
            canonicalChildren: stageCanonicalChildren,
            hiddenDescendantPaths: stageHiddenDescendantPaths,
            hoistAnchorCanonicalIndex: stageHoistAnchorCanonicalIndex,
            hoistAnchorId: stageHoistAnchorId,
            hoistMode: stageHoistMode,
            hoistWritableSpan: stageHoistWritableSpan,
            missingSubtree: stageMissingSubtree,
            parentContainerId: stageParentContainerId,
            protectAnchor: stageProtectAnchor,
            protectedAnchorCanonicalIndices: stageProtectedAnchorIndices,
            protectedAnchorIds: stageProtectedAnchorIds,
            prunedCanonicalIndices: stagePrunedCanonicalIndices,
            viewToCanonical: stageViewToCanonical,
          });
          nextRootsMap[root] = freshChildren;
        }

        // Assemble stage output EditorDocumentValue
        const mainChildren = curVisibleRoots.has(MAIN_ROOT_KEY)
          ? (nextRootsMap[MAIN_ROOT_KEY] ?? Object.freeze([]))
          : Object.freeze([]);
        const namedRoots: Record<string, readonly Descendant[]> = {};
        let hasNamedRoots = false;

        for (const root of curVisibleRoots) {
          if (root === MAIN_ROOT_KEY) continue;
          namedRoots[root] = nextRootsMap[root] ?? Object.freeze([]);
          hasNamedRoots = true;
        }

        const rawDoc: Record<string, unknown> = {
          children: mainChildren,
        };

        if (stage.stateFields !== 'deny' && curDoc.meta !== undefined) {
          rawDoc.meta = curDoc.meta;
        }
        if (hasNamedRoots) {
          rawDoc.roots = Object.freeze(namedRoots);
        }

        showValueRecords(rawDoc, nextDocRecords, (s) => recordStoreToJson(s));
        curDoc = Object.freeze(rawDoc) as EditorDocumentValue;
        curDocRecords = nextDocRecords;
        curSessionRecords = nextSessionRecords;

        // Prune content roots owned exclusively by hidden blocks before the next stage sees `curDoc`.
        if (allOwnedRoots.size > 0) {
          const reachableRoots = new Set<string>();
          const queue: string[] = [];

          for (const root of curVisibleRoots) {
            if (!allOwnedRoots.has(root)) {
              reachableRoots.add(root);
              queue.push(root);
            }
          }
          while (queue.length > 0) {
            const current = getDefined(queue.shift());
            const children = rootChildrenOfDoc(curDoc, current);

            if (!children) continue;
            const ownedHere = new Set<string>();

            collectOwnedRootsInChildren(children, owner, ownedHere);
            for (const ownedRoot of ownedHere) {
              if (
                curVisibleRoots.has(ownedRoot) &&
                !reachableRoots.has(ownedRoot)
              ) {
                reachableRoots.add(ownedRoot);
                queue.push(ownedRoot);
              }
            }
          }

          let prunedAny = false;

          for (const ownedRoot of allOwnedRoots) {
            if (!reachableRoots.has(ownedRoot)) {
              hiddenOwnedRoots.add(ownedRoot);
              if (curVisibleRoots.delete(ownedRoot)) {
                prunedAny = true;
              }
            }
          }

          if (prunedAny) {
            const prunedNamedRoots: Record<string, readonly Descendant[]> = {};
            let hasPrunedNamed = false;

            for (const root of curVisibleRoots) {
              if (root === MAIN_ROOT_KEY) continue;
              prunedNamedRoots[root] =
                readNamedRootChildren(curDoc.roots, root) ?? Object.freeze([]);
              hasPrunedNamed = true;
            }
            const prunedRaw: Record<string, unknown> = {
              children: curVisibleRoots.has(MAIN_ROOT_KEY)
                ? curDoc.children
                : Object.freeze([]),
            };

            if (curDoc.meta !== undefined) prunedRaw.meta = curDoc.meta;
            if (hasPrunedNamed) {
              prunedRaw.roots = Object.freeze(prunedNamedRoots);
            }
            showValueRecords(prunedRaw, curDocRecords, (s) =>
              recordStoreToJson(s)
            );
            curDoc = Object.freeze(prunedRaw) as EditorDocumentValue;
            this.activeMaterializingVisibleRoots = curVisibleRoots;
          }
        }
      }

      if (curVisibleRoots.size < allCanonicalRoots.length) {
        narrowedAnyTreeContent = true;
      }

      const elementTextMasks = new Map<string, ElementTextMaskStack>();

      for (const [elId, list] of elementTextMasksMutable) {
        elementTextMasks.set(elId, Object.freeze([...list]));
      }

      // Seed base-lane NodeKeys on every reused canonical element so lazy editors
      // never diverge between stored and lens NodeKeys (Panel R1 Fable C2, Neon #7).
      const keyLane: ProjectionLane = baseLane;
      const rootMappings = new Map<string, LensRootMapping>();
      const projectedRootsForRegistry: Record<string, readonly Descendant[]> =
        {};

      for (const root of curVisibleRoots) {
        const composed = getDefined(composedRoots.get(root));
        const projectedChildren =
          root === MAIN_ROOT_KEY
            ? curDoc.children
            : (readNamedRootChildren(curDoc.roots, root) ?? Object.freeze([]));

        // Ensure canonical base-lane keys exist on visible elements before SnapshotIndex builds.
        for (const node of projectedChildren) {
          getOrCreateNodeKey(node, owner, keyLane);
        }

        const canonicalToView = new Map<number, number>();
        const visibleSet = new Set<number>();

        for (let v = 0; v < composed.viewToCanonical.length; v += 1) {
          const c = getDefined(composed.viewToCanonical[v]);

          canonicalToView.set(c, v);
          visibleSet.add(c);
        }

        const hiddenIndices: number[] = [];

        for (let c = 0; c < composed.canonicalChildren.length; c += 1) {
          if (!visibleSet.has(c)) hiddenIndices.push(c);
        }

        rootMappings.set(
          root,
          Object.freeze({
            basePath: Object.freeze([...composed.basePath]),
            canonicalChildren: composed.canonicalChildren,
            canonicalToView,
            hiddenDescendantPaths: Object.freeze([
              ...composed.hiddenDescendantPaths,
            ]),
            hiddenIndices: Object.freeze(hiddenIndices),
            hoistAnchorCanonicalIndex: composed.hoistAnchorCanonicalIndex,
            hoistAnchorId: composed.hoistAnchorId,
            hoistMode: composed.hoistMode,
            hoistWritableSpan: composed.hoistWritableSpan,
            missingSubtree: composed.missingSubtree,
            parentContainerId: composed.parentContainerId,
            projectedChildren,
            protectAnchor: composed.protectAnchor,
            protectedAnchorCanonicalIndices:
              composed.protectedAnchorCanonicalIndices,
            protectedAnchorIds: composed.protectedAnchorIds,
            prunedCanonicalIndices: new Set(composed.prunedCanonicalIndices),
            viewToCanonical: Object.freeze([...composed.viewToCanonical]),
          })
        );
        projectedRootsForRegistry[root] = projectedChildren;
      }

      const hasFilteringStage = this.internal.stages.some(
        (stage) =>
          stage.blocks !== undefined ||
          stage.elements !== undefined ||
          stage.roots !== undefined ||
          stage.text !== undefined
      );

      const suppressedAuthoredChangeIds = new Set<string>();
      let visibleAuthoredChangeIds: ReadonlySet<string> | undefined;

      if (narrowedAnyTreeContent || hasFilteringStage) {
        const visibleIds = new Set<string>();
        const prunedAuthored = this.pruneUnreachableAuthoredRecords(
          baseDoc,
          curDoc,
          curDocRecords,
          curVisibleRoots,
          rootMappings,
          suppressedAuthoredChangeIds,
          visibleIds
        );

        visibleAuthoredChangeIds = visibleIds;
        if (prunedAuthored !== curDocRecords) {
          curDocRecords = prunedAuthored;
          const nextRaw: Record<string, unknown> = {
            children: curDoc.children,
          };

          if (curDoc.meta !== undefined) nextRaw.meta = curDoc.meta;
          if (curDoc.roots !== undefined) nextRaw.roots = curDoc.roots;
          showValueRecords(nextRaw, curDocRecords, (s) => recordStoreToJson(s));
          curDoc = Object.freeze(nextRaw) as EditorDocumentValue;
        }
      }

      if (!curVisibleRoots.has(MAIN_ROOT_KEY)) {
        projectedRootsForRegistry[MAIN_ROOT_KEY] = Object.freeze([]);
      }

      const frozenRegistryRoots = Object.freeze(projectedRootsForRegistry);

      registerDocumentValueRoots(curDoc, frozenRegistryRoots);
      registerValueIdLookup(curDoc, (id) => {
        for (const root of curVisibleRoots) {
          const children = projectedRootsForRegistry[root];

          if (!children) continue;
          const found = findElementPathById(children, id);

          if (found) return { path: found.path, root };
        }

        return null;
      });

      // Early cutoff: bump projectionRevision only when projected document or session records changed.
      // Never mutate committed cache or projectionRevision during an uncommitted draft transaction.
      const inDraftTx = isInTransaction(this.owner);
      const prev = this.cachedSnapshot;
      const changed =
        !prev ||
        !areProjectedDocsEqual(prev.document, curDoc) ||
        !areRecordStoresEqual(prev.sessionRecords, curSessionRecords);

      if (!inDraftTx && prev && changed) {
        this.projectionRevision += 1;
      }

      const indexRevision =
        inDraftTx && prev && changed
          ? this.projectionRevision + 1
          : this.projectionRevision;

      const recordsApi = createRecordReadApiForStores(
        curDocRecords,
        curSessionRecords,
        schema,
        finalPolicies,
        getValueRecords(baseDoc),
        baseSessionRecords,
        (setName, fieldKey, policy) =>
          this.isFieldVisibleInPolicy(setName, fieldKey, policy, schema)
      );

      const snapshot: LensProjectionSnapshot = Object.freeze({
        baseDoc,
        baseLane,
        baseSessionRecords,
        document:
          prev && !changed && prev.baseLane === baseLane
            ? prev.document
            : curDoc,
        elementTextMasks,
        hiddenOwnedRoots,
        indexRevision,
        maskedElementRefs,
        prunedElementRefs,
        recordPolicies: finalPolicies,
        recordsApi,
        rootMappings,
        sessionRecords:
          prev && !changed && prev.baseLane === baseLane
            ? prev.sessionRecords
            : curSessionRecords,
        stageSnapshots: Object.freeze(stageSnapshots),
        suppressedAuthoredChangeIds,
        visibleAuthoredChangeIds,
        visibleRoots: curVisibleRoots,
      });

      if (!inDraftTx) {
        this.cacheKey = Object.freeze({
          authoredRev,
          baseDoc,
          baseLane,
          baseSessionRecords,
          configRev,
          schemaId,
        });
        this.cachedSnapshot = snapshot;
      }

      return snapshot;
    } finally {
      this.activeMaterializingVisibleRoots = undefined;
      this.materializing = false;
    }
  }

  /** Build the `ActiveLensProjection` object installed on `ActiveScopeFrame`. */
  toActiveProjection(snap: LensProjectionSnapshot): ActiveLensProjection {
    return Object.freeze({
      document: snap.document,
      indexRevision: snap.indexRevision,
      readRecords: toIndexRecordsApi(snap.recordsApi),
      session: this,
      sessionRecords: snap.sessionRecords,
      snapshot: snap,
      subscribeDirty: (listener: () => void) => this.subscribeDirty(listener),
    });
  }

  /** Project `baseDoc` (or live owner document when omitted) with live session records. */
  projectOver(
    baseDoc: EditorDocumentValue | null,
    baseLane: ActiveProjectionLane = 'stored'
  ): LensProjectionSnapshot {
    if (!baseDoc) return this.projectCurrent(baseLane);

    return this.project(baseDoc, getEditorSessionRecords(this.owner), baseLane);
  }

  /** Get the current live (or active-draft) projection snapshot. */
  projectCurrent(
    baseLane: ActiveProjectionLane = 'stored'
  ): LensProjectionSnapshot {
    const baseDoc = withActiveScopeFrame(
      this.owner,
      { lensProjection: undefined, readProjection: undefined },
      () => getEditorDocumentValue(this.owner)
    );
    const baseSession = getEditorSessionRecords(this.owner);

    return this.project(baseDoc, baseSession, baseLane);
  }

  // Coordinate & Selection Mapping

  mapCanonicalPathToView(
    canonicalPath: Path,
    root: string,
    snap: LensProjectionSnapshot
  ): Path | null {
    const mapping = snap.rootMappings.get(root);

    if (!mapping || mapping.missingSubtree) return null;
    if (canonicalPath.length === 0) {
      return mapping.basePath.length === 0 ? [] : null;
    }

    const baseLen = mapping.basePath.length;

    if (canonicalPath.length <= baseLen) return null;
    for (let i = 0; i < baseLen; i += 1) {
      if (canonicalPath[i] !== mapping.basePath[i]) return null;
    }

    const childIdx = getDefined(canonicalPath[baseLen]);
    const viewIdx = mapping.canonicalToView.get(childIdx);

    if (viewIdx === undefined) return null;

    if (
      mapping.hiddenDescendantPaths.length > 0 &&
      isPathHiddenByDescendants(canonicalPath, mapping.hiddenDescendantPaths)
    ) {
      return null;
    }

    const canonicalTail = canonicalPath.slice(baseLen + 1);
    const blockPruned = mapping.prunedCanonicalIndices.has(childIdx);

    if ((!this.hasTextMask() && !blockPruned) || canonicalTail.length === 0) {
      return [viewIdx, ...canonicalTail];
    }

    const canonicalRootChildren = rootChildrenOfDoc(snap.baseDoc, root);
    const projectedRootChildren = mapping.projectedChildren;

    if (!canonicalRootChildren || !projectedRootChildren) {
      return [viewIdx, ...canonicalTail];
    }

    let projNode: Descendant | undefined = projectedRootChildren[viewIdx];
    let canonNode: Descendant | undefined = DocumentIndex.fromValue(
      canonicalRootChildren
    ).node([...mapping.basePath, childIdx]) as Descendant | undefined;
    const mappedTail: number[] = [];

    for (const cChildIdx of canonicalTail) {
      if (
        !projNode ||
        !ElementApi.isElement(projNode) ||
        !canonNode ||
        !ElementApi.isElement(canonNode)
      ) {
        mappedTail.push(cChildIdx);
        projNode = undefined;
        canonNode = undefined;
        continue;
      }

      const prunedStack =
        snap.prunedElementRefs.get(canonNode) ??
        snap.prunedElementRefs.get(projNode);
      let workingChildIdx = cChildIdx;

      if (prunedStack && prunedStack.length > 0) {
        const mapped = mapCanonicalChildThroughPrunedStack(
          prunedStack,
          workingChildIdx
        );

        if (!mapped) return null;
        workingChildIdx = mapped.childIndex;
      }

      const stack =
        snap.maskedElementRefs.get(projNode) ??
        (typeof (canonNode as Readonly<{ id?: unknown }>).id === 'string'
          ? snap.elementTextMasks.get(
              (canonNode as Readonly<{ id: string }>).id
            )
          : undefined);
      const nextCanon: Descendant | undefined = canonNode.children[cChildIdx];

      if (
        stack &&
        stack.length > 0 &&
        nextCanon &&
        ElementApi.isElement(nextCanon)
      ) {
        const nextId = (nextCanon as Readonly<{ id?: unknown }>).id;
        let matchedIdx = -1;

        if (typeof nextId === 'string' && nextId.length > 0) {
          matchedIdx = projNode.children.findIndex(
            (c) =>
              ElementApi.isElement(c) &&
              (c as Readonly<{ id?: unknown }>).id === nextId
          );
          if (matchedIdx === -1) return null;
        } else {
          const cOff = childPointToStreamOffset(
            canonNode.children,
            workingChildIdx,
            0
          );

          if (cOff === null) return null;
          const intervals = mapCanonicalRangeToView(stack, cOff, cOff + 1);

          if (
            intervals.length !== 1 ||
            intervals[0][1] - intervals[0][0] !== 1
          ) {
            return null;
          }
          const vInlineIdx = streamOffsetToInlineChildIndex(
            projNode.children,
            intervals[0][0]
          );

          if (vInlineIdx === null) return null;
          matchedIdx = vInlineIdx;
        }

        mappedTail.push(matchedIdx);
        projNode = projNode.children[matchedIdx];
        canonNode = nextCanon;
        continue;
      }

      mappedTail.push(workingChildIdx);
      projNode = projNode.children[workingChildIdx];
      canonNode = nextCanon;
    }

    return [viewIdx, ...mappedTail];
  }

  mapCanonicalPointToView(
    point: Point,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): Point | null {
    const root = resolveCoordinateRoot(point.root, defaultRoot);
    const viewPath = this.mapCanonicalPathToView(point.path, root, snap);

    if (!viewPath) return null;

    let mappedOffset = point.offset;
    let mappedViewPath = viewPath;
    const mapping = snap.rootMappings.get(root);
    const topCanonicalIdx =
      mapping && point.path.length > mapping.basePath.length
        ? mapping.viewToCanonical[getDefined(viewPath[0])]
        : undefined;
    const blockPruned =
      mapping !== undefined &&
      topCanonicalIdx !== undefined &&
      mapping.prunedCanonicalIndices.has(topCanonicalIdx);

    if ((this.hasTextMask() || blockPruned) && viewPath.length >= 2) {
      const parentCanonicalPath = point.path.slice(0, -1);
      const parentViewPath = viewPath.slice(0, -1);
      const canonicalRootChildren = rootChildrenOfDoc(snap.baseDoc, root);
      const projectedRootChildren = mapping?.projectedChildren;

      if (canonicalRootChildren && projectedRootChildren) {
        const canonicalParent = DocumentIndex.fromValue(
          canonicalRootChildren
        ).node(parentCanonicalPath);
        const projectedParent = DocumentIndex.fromValue(
          projectedRootChildren
        ).node(parentViewPath);

        if (
          canonicalParent &&
          ElementApi.isElement(canonicalParent) &&
          projectedParent &&
          ElementApi.isElement(projectedParent)
        ) {
          const prunedStack =
            snap.prunedElementRefs.get(canonicalParent) ??
            snap.prunedElementRefs.get(projectedParent);

          if (prunedStack && prunedStack.length > 0) {
            const cLeafIdx = getDefined(point.path.at(-1));
            const mapped = mapCanonicalChildThroughPrunedStack(
              prunedStack,
              cLeafIdx,
              mappedOffset
            );

            if (!mapped) return null;
            mappedViewPath = [...parentViewPath, mapped.childIndex];
            mappedOffset = mapped.offset ?? mappedOffset;
          }

          if (
            this.hasTextMask() &&
            isTextBearingChildren(canonicalParent.children)
          ) {
            const stack =
              snap.maskedElementRefs.get(projectedParent) ??
              (typeof (canonicalParent as Readonly<{ id?: unknown }>).id ===
              'string'
                ? snap.elementTextMasks.get(
                    (canonicalParent as Readonly<{ id: string }>).id
                  )
                : undefined);

            if (stack && stack.length > 0) {
              const cLeafIdx = getDefined(point.path.at(-1));
              const cStreamOffset = childPointToStreamOffset(
                canonicalParent.children,
                cLeafIdx,
                point.offset
              );

              if (cStreamOffset === null) return null;
              const vStreamOffset = mapCanonicalOffsetToView(
                stack,
                cStreamOffset
              );

              if (vStreamOffset === null) return null;
              const vLeaf = streamOffsetToChildPoint(
                projectedParent.children,
                vStreamOffset
              );

              if (!vLeaf) return null;
              mappedViewPath = [...parentViewPath, vLeaf.childIndex];
              mappedOffset = vLeaf.leafOffset;
            }
          }
        }
      }
    }

    return point.root !== undefined
      ? { offset: mappedOffset, path: mappedViewPath, root: point.root }
      : { offset: mappedOffset, path: mappedViewPath };
  }

  mapSelectionToView(
    selection: Selection,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): Selection {
    if (!selection) return null;

    switch (selection.kind) {
      case 'node': {
        const root = resolveCoordinateRoot(selection.root, defaultRoot);
        const anchorPath = this.mapCanonicalPathToView(
          selection.anchorPath,
          root,
          snap
        );
        const focusPath = this.mapCanonicalPathToView(
          selection.focusPath,
          root,
          snap
        );

        if (!anchorPath || !focusPath) return null;

        const mappedPaths: Path[] = [];

        for (const p of selection.paths) {
          const mapped = this.mapCanonicalPathToView(p, root, snap);

          if (!mapped) return null;
          mappedPaths.push(mapped);
        }

        const firstMapped = mappedPaths[0];

        if (!firstMapped) return null;

        return SelectionApi.nodes([firstMapped, ...mappedPaths.slice(1)], {
          anchorPath,
          focusPath,
          mode: selection.mode,
          ...(selection.root !== undefined ? { root: selection.root } : {}),
        });
      }

      case 'grid': {
        const root = resolveCoordinateRoot(selection.root, defaultRoot);
        const anchorCellPath = this.mapCanonicalPathToView(
          selection.anchorCellPath,
          root,
          snap
        );
        const focusCellPath = this.mapCanonicalPathToView(
          selection.focusCellPath,
          root,
          snap
        );

        if (
          !anchorCellPath ||
          !focusCellPath ||
          anchorCellPath.length < 3 ||
          focusCellPath.length !== anchorCellPath.length ||
          !PathApi.equals(
            anchorCellPath.slice(0, -2),
            focusCellPath.slice(0, -2)
          )
        ) {
          return null;
        }

        return SelectionApi.grid({
          anchorCellPath,
          focusCellPath,
          ...(selection.root !== undefined ? { root: selection.root } : {}),
        });
      }

      case 'multi-range': {
        const mappedEntries: Array<
          Readonly<{ origIndex: number; range: Range }>
        > = [];

        for (let index = 0; index < selection.ranges.length; index += 1) {
          const range = selection.ranges[index];
          const anchorRoot = resolveCoordinateRoot(
            range.anchor.root,
            defaultRoot
          );
          const focusRoot = resolveCoordinateRoot(
            range.focus.root,
            defaultRoot
          );

          if (anchorRoot !== focusRoot) continue;
          const rangeMapping = snap.rootMappings.get(anchorRoot);

          if (
            rangeMapping &&
            doesRangeTouchHiddenDescendants(
              range.anchor.path,
              range.focus.path,
              rangeMapping.hiddenDescendantPaths
            )
          ) {
            continue;
          }
          const anchor = this.mapCanonicalPointToView(
            range.anchor,
            anchorRoot,
            snap
          );
          const focus = this.mapCanonicalPointToView(
            range.focus,
            focusRoot,
            snap
          );

          if (anchor && focus) {
            mappedEntries.push({ origIndex: index, range: { anchor, focus } });
          }
        }

        if (mappedEntries.length === 0) return null;

        const primaryIndex = pickNearestSurvivingIndex(
          mappedEntries,
          selection.primaryIndex
        );

        return SelectionApi.multiRange(
          mappedEntries.map((entry) => entry.range) as [Range, ...Range[]],
          { primaryIndex }
        );
      }

      case 'record': {
        if (snap.recordPolicies.get(selection.recordSet)?.mode === 'deny') {
          return null;
        }

        return filterRecordSelectionIds(selection, (id) =>
          snap.recordsApi.has(selection.recordSet, id)
        );
      }

      case 'text': {
        const anchorRoot = resolveCoordinateRoot(
          selection.anchor.root,
          defaultRoot
        );
        const focusRoot = resolveCoordinateRoot(
          selection.focus.root,
          defaultRoot
        );

        if (anchorRoot !== focusRoot) return null;

        const textMapping = snap.rootMappings.get(anchorRoot);

        if (
          textMapping &&
          doesRangeTouchHiddenDescendants(
            selection.anchor.path,
            selection.focus.path,
            textMapping.hiddenDescendantPaths
          )
        ) {
          return null;
        }

        const anchor = this.mapCanonicalPointToView(
          selection.anchor,
          anchorRoot,
          snap
        );
        const focus = this.mapCanonicalPointToView(
          selection.focus,
          focusRoot,
          snap
        );

        if (!anchor || !focus) return null;

        return SelectionApi.text(
          { anchor, focus },
          {
            ...(selection.affinity !== undefined
              ? { affinity: selection.affinity }
              : {}),
            ...(selection.marks !== undefined
              ? { marks: selection.marks }
              : {}),
          }
        );
      }

      default: {
        const _exhaustive: never = selection;

        return _exhaustive;
      }
    }
  }

  /**
   * Lift a view `Path` to canonical coordinates.
   * - `mode === 'existing'`: path must refer to an existing visible block/descendant.
   * - `mode === 'insert'`: allows slot `[viewLen]` (append after last visible block) and
   *   checks `blocks.select` gap anchoring when inserting before a visible block after a gap.
   */
  liftViewPath(
    viewPath: Path,
    mode: 'existing' | 'insert',
    root: string,
    snap: LensProjectionSnapshot
  ): Path {
    if (!snap.visibleRoots.has(root)) {
      throw new EditorLensError(
        'hidden-target',
        `Root "${root}" is hidden by this lens.`
      );
    }

    const mapping = snap.rootMappings.get(root);

    if (!mapping || mapping.missingSubtree) {
      throw new EditorLensError(
        'subtree-missing',
        mapping?.hoistAnchorId
          ? `Focused hoist target "${mapping.hoistAnchorId}" is missing.`
          : `Root "${root}" is unavailable in this lens.`
      );
    }

    if (viewPath.length === 0) {
      if (mode === 'insert' && mapping.hiddenIndices.length === 0) {
        return [...mapping.basePath];
      }
      if (mapping.basePath.length > 0 && mapping.hiddenIndices.length === 0) {
        return [...mapping.basePath];
      }
      throw new EditorLensError(
        'non-interference',
        'Cannot target the entire root of a filtered lens.'
      );
    }

    const v0 = getDefined(viewPath[0]);
    const len = mapping.viewToCanonical.length;

    if (mode === 'insert' && viewPath.length === 1) {
      if (v0 < 0 || v0 > len) {
        throw new RangeError(
          `Insertion index ${v0} is out of bounds for view length ${len}.`
        );
      }
      if (
        mapping.hoistMode === 'section' &&
        v0 === 0 &&
        len > 0 &&
        mapping.protectedAnchorCanonicalIndices.has(
          getDefined(mapping.viewToCanonical[0])
        )
      ) {
        throw new EditorLensError(
          'create-denied',
          'Cannot insert before a protected hoisted section anchor.'
        );
      }

      if (v0 === len) {
        const canonicalSlot =
          len > 0
            ? getDefined(mapping.viewToCanonical[len - 1]) + 1
            : mapping.hoistWritableSpan
              ? mapping.hoistWritableSpan.endCanonical + 1
              : mapping.canonicalChildren.length;

        return [...mapping.basePath, canonicalSlot];
      }

      // If there is a hidden gap immediately before `v0` (e.g. hidden heading section S2
      // between S1 and S3) and `v0 > 0`, anchor right after `v0 - 1` when `blocks.select`
      // is active so inserts between S1 and S3 stay inside S1 instead of vanishing into S2.
      const hasSelectStage = this.internal.stages.some(
        (s) => s.blocks?.select !== undefined
      );
      const targetCanonical = getDefined(mapping.viewToCanonical[v0]);

      if (hasSelectStage && v0 > 0) {
        const prevCanonical = getDefined(mapping.viewToCanonical[v0 - 1]);

        if (targetCanonical > prevCanonical + 1) {
          return [...mapping.basePath, prevCanonical + 1];
        }
      }

      return [...mapping.basePath, targetCanonical];
    }

    if (v0 < 0 || v0 >= len) {
      throw new EditorLensError(
        'hidden-target',
        `Path [${viewPath.join(', ')}] is outside the visible blocks of this lens.`
      );
    }

    const c0 = getDefined(mapping.viewToCanonical[v0]);
    const liftedTail = viewPath.slice(1);
    const blockPruned = mapping.prunedCanonicalIndices.has(c0);

    if ((!this.hasTextMask() && !blockPruned) || liftedTail.length === 0) {
      return [...mapping.basePath, c0, ...liftedTail];
    }

    const canonicalRootChildren = rootChildrenOfDoc(snap.baseDoc, root);
    const projectedRootChildren = mapping.projectedChildren;

    if (!canonicalRootChildren || !projectedRootChildren) {
      return [...mapping.basePath, c0, ...liftedTail];
    }

    let projNode: Descendant | undefined = projectedRootChildren[v0];
    let canonNode: Descendant | undefined = DocumentIndex.fromValue(
      canonicalRootChildren
    ).node([...mapping.basePath, c0]) as Descendant | undefined;
    const mappedTail: number[] = [];

    for (const vChildIdx of liftedTail) {
      if (
        !projNode ||
        !ElementApi.isElement(projNode) ||
        !canonNode ||
        !ElementApi.isElement(canonNode)
      ) {
        mappedTail.push(vChildIdx);
        projNode = undefined;
        canonNode = undefined;
        continue;
      }

      const prunedStack =
        snap.prunedElementRefs.get(projNode) ??
        snap.prunedElementRefs.get(canonNode);

      if (prunedStack && prunedStack.length > 0) {
        const mappedCanonIdx = mapViewChildThroughPrunedStack(
          prunedStack,
          vChildIdx
        );

        if (mappedCanonIdx === null) {
          throw new EditorLensError(
            'hidden-target',
            `Path [${viewPath.join(', ')}] targets a pruned container.`
          );
        }
        mappedTail.push(mappedCanonIdx);
        projNode = projNode.children[vChildIdx];
        canonNode = canonNode.children[mappedCanonIdx];
        continue;
      }

      const stack =
        snap.maskedElementRefs.get(projNode) ??
        (typeof (canonNode as Readonly<{ id?: unknown }>).id === 'string'
          ? snap.elementTextMasks.get(
              (canonNode as Readonly<{ id: string }>).id
            )
          : undefined);
      const nextProj: Descendant | undefined = projNode.children[vChildIdx];

      if (
        stack &&
        stack.length > 0 &&
        nextProj &&
        ElementApi.isElement(nextProj)
      ) {
        const nextId = (nextProj as Readonly<{ id?: unknown }>).id;
        let matchedIdx = -1;

        if (typeof nextId === 'string' && nextId.length > 0) {
          matchedIdx = canonNode.children.findIndex(
            (c) =>
              ElementApi.isElement(c) &&
              (c as Readonly<{ id?: unknown }>).id === nextId
          );
        }
        if (matchedIdx === -1) {
          const vOff = childPointToStreamOffset(
            projNode.children,
            vChildIdx,
            0
          );

          if (vOff !== null) {
            const cOff = mapViewOffsetToCanonical(stack, vOff, 'right');
            const cInlineIdx = streamOffsetToInlineChildIndex(
              canonNode.children,
              cOff
            );

            if (cInlineIdx !== null) matchedIdx = cInlineIdx;
          }
        }
        const finalIdx = matchedIdx !== -1 ? matchedIdx : vChildIdx;

        mappedTail.push(finalIdx);
        projNode = nextProj;
        canonNode = canonNode.children[finalIdx];
        continue;
      }

      mappedTail.push(vChildIdx);
      projNode = nextProj;
      canonNode = canonNode.children[vChildIdx];
    }

    return [...mapping.basePath, c0, ...mappedTail];
  }

  liftViewPoint(
    point: Point,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): Point {
    const root = resolveCoordinateRoot(point.root, defaultRoot);
    const path = this.liftViewPath(point.path, 'existing', root, snap);

    if (this.hasTextMask() && point.path.length >= 2) {
      const mapping = snap.rootMappings.get(root);
      const parentViewPath = point.path.slice(0, -1);
      const parentCanonicalPath = path.slice(0, -1);
      const canonicalRootChildren = rootChildrenOfDoc(snap.baseDoc, root);
      const projectedRootChildren = mapping?.projectedChildren;

      if (canonicalRootChildren && projectedRootChildren) {
        const projectedParent = DocumentIndex.fromValue(
          projectedRootChildren
        ).node(parentViewPath);
        const canonicalParent = DocumentIndex.fromValue(
          canonicalRootChildren
        ).node(parentCanonicalPath);

        if (
          projectedParent &&
          ElementApi.isElement(projectedParent) &&
          canonicalParent &&
          ElementApi.isElement(canonicalParent) &&
          isTextBearingChildren(canonicalParent.children)
        ) {
          const stack =
            snap.maskedElementRefs.get(projectedParent) ??
            (typeof (canonicalParent as Readonly<{ id?: unknown }>).id ===
            'string'
              ? snap.elementTextMasks.get(
                  (canonicalParent as Readonly<{ id: string }>).id
                )
              : undefined);

          if (stack && stack.length > 0) {
            const vLeafIdx = getDefined(point.path.at(-1));
            const vStreamOffset = childPointToStreamOffset(
              projectedParent.children,
              vLeafIdx,
              point.offset
            );

            if (vStreamOffset === null) {
              throw new EditorLensError(
                'hidden-target',
                'View point is outside the projected text stream.'
              );
            }
            const cStreamOffset = mapViewOffsetToCanonical(
              stack,
              vStreamOffset,
              'caret'
            );
            const cLeaf = streamOffsetToChildPoint(
              canonicalParent.children,
              cStreamOffset
            );

            if (!cLeaf) {
              throw new EditorLensError(
                'hidden-target',
                'Cannot map masked text offset to a canonical leaf.'
              );
            }
            const mappedPath: Path = [...parentCanonicalPath, cLeaf.childIndex];

            return point.root !== undefined
              ? { offset: cLeaf.leafOffset, path: mappedPath, root: point.root }
              : { offset: cLeaf.leafOffset, path: mappedPath };
          }
        }
      }
    }

    return point.root !== undefined
      ? { offset: point.offset, path, root: point.root }
      : { offset: point.offset, path };
  }

  liftViewRange(
    range: Range,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): LiftedViewRange {
    const anchorRoot = resolveCoordinateRoot(range.anchor.root, defaultRoot);
    const focusRoot = resolveCoordinateRoot(range.focus.root, defaultRoot);

    if (anchorRoot !== focusRoot) {
      throw new EditorLensError(
        'hidden-target',
        'Cannot span a range across different roots in a lens view.'
      );
    }

    const [start, end] = RangeApi.edges(range);
    const vStart = start.path[0];
    const vEnd = end.path[0];
    const mapping = snap.rootMappings.get(anchorRoot);

    if (!mapping) {
      throw new EditorLensError(
        'hidden-target',
        `Root "${anchorRoot}" is hidden by this lens.`
      );
    }
    if (mapping.missingSubtree) {
      throw new EditorLensError(
        'subtree-missing',
        'Focused subtree container is missing.'
      );
    }
    if (
      vStart === undefined ||
      vEnd === undefined ||
      vStart < 0 ||
      vEnd < 0 ||
      vStart >= mapping.viewToCanonical.length ||
      vEnd >= mapping.viewToCanonical.length
    ) {
      throw new EditorLensError(
        'hidden-target',
        'Range endpoint lies outside the visible blocks of this lens.'
      );
    }

    const cStart = getDefined(mapping.viewToCanonical[vStart]);
    const cEnd = getDefined(mapping.viewToCanonical[vEnd]);
    const contiguous = cEnd - cStart === vEnd - vStart;

    const liftedAnchor = this.liftViewPoint(range.anchor, anchorRoot, snap);
    const liftedFocus = this.liftViewPoint(range.focus, anchorRoot, snap);
    const liftedRange: Range = { anchor: liftedAnchor, focus: liftedFocus };

    if (contiguous) {
      return Object.freeze({
        contiguous: true,
        range: liftedRange,
        vEnd,
        vStart,
        visibleRanges: Object.freeze([liftedRange]),
      });
    }

    // Build per-visible-block canonical sub-ranges for non-destructive ops across a gap.
    const visibleRanges: Range[] = [];
    const rootProp =
      start.root !== undefined ? { root: start.root } : undefined;

    for (let v = vStart; v <= vEnd; v += 1) {
      const c = getDefined(mapping.viewToCanonical[v]);
      const block = getDefined(mapping.canonicalChildren[c]);
      const blockCanonicalPath: Path = [...mapping.basePath, c];
      const subStart =
        v === vStart
          ? this.liftViewPoint(start, anchorRoot, snap)
          : getFirstTextPointInSubtree(block, blockCanonicalPath);
      const subEnd =
        v === vEnd
          ? this.liftViewPoint(end, anchorRoot, snap)
          : getLastTextPointInSubtree(block, blockCanonicalPath);

      if (subStart && subEnd) {
        visibleRanges.push({
          anchor: rootProp ? { ...subStart, ...rootProp } : subStart,
          focus: rootProp ? { ...subEnd, ...rootProp } : subEnd,
        });
      }
    }

    return Object.freeze({
      contiguous: false,
      range: liftedRange,
      vEnd,
      vStart,
      visibleRanges: Object.freeze(visibleRanges),
    });
  }

  liftSelectionTarget(
    target: EditorSelectionTarget,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): EditorSelection | null {
    if (SelectionApi.isNode(target)) {
      const root = resolveCoordinateRoot(target.root, defaultRoot);
      const paths: Path[] = [];

      for (const p of target.paths) {
        try {
          paths.push(this.liftViewPath(p, 'existing', root, snap));
        } catch {
          return null;
        }
      }
      try {
        const anchorPath = this.liftViewPath(
          target.anchorPath,
          'existing',
          root,
          snap
        );
        const focusPath = this.liftViewPath(
          target.focusPath,
          'existing',
          root,
          snap
        );

        const firstPath = paths[0];

        if (!firstPath) return null;

        return SelectionApi.nodes([firstPath, ...paths.slice(1)], {
          anchorPath,
          focusPath,
          mode: target.mode,
          ...(target.root !== undefined ? { root: target.root } : {}),
        });
      } catch {
        return null;
      }
    }

    if (SelectionApi.isGrid(target)) {
      const root = resolveCoordinateRoot(target.root, defaultRoot);

      try {
        const anchorCellPath = this.liftViewPath(
          target.anchorCellPath,
          'existing',
          root,
          snap
        );
        const focusCellPath = this.liftViewPath(
          target.focusCellPath,
          'existing',
          root,
          snap
        );

        if (
          anchorCellPath.length < 3 ||
          focusCellPath.length !== anchorCellPath.length ||
          !PathApi.equals(
            anchorCellPath.slice(0, -2),
            focusCellPath.slice(0, -2)
          )
        ) {
          return null;
        }

        return SelectionApi.grid({
          anchorCellPath,
          focusCellPath,
          ...(target.root !== undefined ? { root: target.root } : {}),
        });
      } catch {
        return null;
      }
    }

    if (SelectionApi.isMultiRange(target)) {
      const liftedRanges: Range[] = [];

      for (const range of target.ranges) {
        try {
          liftedRanges.push(this.liftViewRange(range, defaultRoot, snap).range);
        } catch {
          return null;
        }
      }

      if (liftedRanges.length === 0) return null;

      return SelectionApi.multiRange(liftedRanges as [Range, ...Range[]], {
        primaryIndex: Math.min(target.primaryIndex, liftedRanges.length - 1),
      });
    }

    if (SelectionApi.isRecord(target)) {
      if (snap.recordPolicies.get(target.recordSet)?.mode === 'deny') {
        return null;
      }
      for (const id of target.ids) {
        if (!snap.recordsApi.has(target.recordSet, id)) {
          return null;
        }
      }

      return target;
    }

    if (RangeApi.isRange(target)) {
      try {
        const lifted = this.liftViewRange(target, defaultRoot, snap);

        return SelectionApi.text(lifted.range, {
          ...(SelectionApi.isText(target) && target.affinity !== undefined
            ? { affinity: target.affinity }
            : {}),
          ...(SelectionApi.isText(target) && target.marks !== undefined
            ? { marks: target.marks }
            : {}),
        });
      } catch {
        return null;
      }
    }

    if (PointApi.isPoint(target)) {
      try {
        const point = this.liftViewPoint(target, defaultRoot, snap);

        return SelectionApi.text({ anchor: point, focus: point });
      } catch {
        return null;
      }
    }

    if (PathApi.isPath(target)) {
      try {
        const canonicalPath = this.liftViewPath(
          target,
          'existing',
          defaultRoot,
          snap
        );
        const mapping = snap.rootMappings.get(defaultRoot);
        const canonicalRoot =
          rootChildrenOfDoc(snap.baseDoc, defaultRoot) ?? [];
        const docIndex = DocumentIndex.fromValue(canonicalRoot);
        const node = docIndex.node(canonicalPath);

        if (!node) return null;
        if (TextApi.isText(node)) {
          const point: Point = {
            offset: 0,
            path: canonicalPath,
            ...(defaultRoot === MAIN_ROOT_KEY ? {} : { root: defaultRoot }),
          };

          return SelectionApi.text({ anchor: point, focus: point });
        }

        const first = getFirstTextPointInSubtree(
          node as unknown as Descendant,
          canonicalPath
        );

        if (first) {
          const point: Point =
            defaultRoot === MAIN_ROOT_KEY
              ? first
              : { ...first, root: defaultRoot };

          return SelectionApi.text({ anchor: point, focus: point });
        }

        if (mapping) {
          return settleSelectionMode(
            getEditorSchema(this.owner),
            SelectionApi.nodes([canonicalPath], {
              anchorPath: canonicalPath,
              focusPath: canonicalPath,
              mode: 'block',
              ...(defaultRoot === MAIN_ROOT_KEY ? {} : { root: defaultRoot }),
            }),
            docIndex
          );
        }

        return null;
      } catch {
        return null;
      }
    }

    return null;
  }

  /**
   * Resolve a `NodeTarget` (`Path | NodeKey | Descendant | { id }`) strictly within
   * the lens-projected frame, rejecting any hidden node with `EditorLensError('hidden-target')`.
   */
  resolveVisibleNodePath(
    target: NodeTarget,
    root: string,
    snap: LensProjectionSnapshot
  ): Path {
    if (PathApi.isPath(target)) {
      return target;
    }

    const mapping = snap.rootMappings.get(root);

    if (!mapping || mapping.missingSubtree) {
      throw new EditorLensError(
        'subtree-missing',
        'Focused subtree container is missing.'
      );
    }

    // `{ id }` target
    if (
      typeof target === 'object' &&
      target !== null &&
      !Array.isArray(target) &&
      Object.hasOwn(target, 'id') &&
      Reflect.ownKeys(target).length === 1 &&
      typeof (target as Readonly<{ id?: unknown }>).id === 'string'
    ) {
      const { id } = target as Readonly<{ id: string }>;
      const found = findElementPathById(mapping.projectedChildren, id);

      if (!found) {
        throw new EditorLensError(
          'hidden-target',
          `Element "${id}" is not visible in this lens.`
        );
      }

      return found.path;
    }

    // `NodeKey` or `Descendant`
    const snapIndex = snapshotIndexOf(
      this.owner,
      mapping.projectedChildren,
      snap.baseLane
    );

    if (typeof target === 'string') {
      const path = snapIndex.pathOf(target);

      if (!path) {
        throw new EditorLensError(
          'hidden-target',
          `Node key "${target}" is not visible in this lens.`
        );
      }

      return [...path];
    }

    if (NodeApi.isDescendant(target)) {
      const key = getOrCreateNodeKey(target, this.owner, snap.baseLane);
      const path = snapIndex.pathOf(key);

      if (!path) {
        throw new EditorLensError(
          'hidden-target',
          'Target node is not visible in this lens.'
        );
      }

      return [...path];
    }

    throw new EditorLensError(
      'hidden-target',
      'Target is not visible in this lens.'
    );
  }

  /**
   * Clamp a canonical point (for example a post-delete fallback caret that landed
   * inside a hidden block) to the nearest surviving visible text point.
   */
  clampCanonicalPointToVisible(
    canonicalPoint: Point,
    root: string,
    snap: LensProjectionSnapshot
  ): Point | null {
    const mapped = this.mapCanonicalPointToView(canonicalPoint, root, snap);

    if (mapped) return canonicalPoint;

    const mapping = snap.rootMappings.get(root);

    if (
      !mapping ||
      mapping.missingSubtree ||
      mapping.viewToCanonical.length === 0
    ) {
      return null;
    }

    const baseLen = mapping.basePath.length;
    const rawIdx =
      canonicalPoint.path.length > baseLen
        ? getDefined(canonicalPoint.path[baseLen])
        : 0;

    // Prefer nearest preceding visible block (end of text), else nearest following (start of text).
    let prevVisible = -1;
    let nextVisible = -1;

    for (const c of mapping.viewToCanonical) {
      if (c < rawIdx) prevVisible = c;
      else if (c > rawIdx && nextVisible === -1) nextVisible = c;
    }

    const chosen = prevVisible !== -1 ? prevVisible : nextVisible;

    if (chosen === -1) return null;

    const block = getDefined(mapping.canonicalChildren[chosen]);
    const blockPath: Path = [...mapping.basePath, chosen];
    const point =
      prevVisible !== -1
        ? getLastTextPointInSubtree(block, blockPath)
        : getFirstTextPointInSubtree(block, blockPath);

    if (!point) return null;

    return canonicalPoint.root !== undefined
      ? { ...point, root: canonicalPoint.root }
      : point;
  }

  /** Lift a view-coordinate `Path`, `Point`, or `Range` for `editor.anchor` / `tx.anchor`. */
  liftLocationForAnchor(
    value: Path | Point | Range,
    root: string,
    snap: LensProjectionSnapshot
  ): Path | Point | Range | null {
    const mapping = snap.rootMappings.get(root);

    if (!mapping || mapping.missingSubtree) return null;

    try {
      if (PathApi.isPath(value)) {
        if (value.length === 0) return [...mapping.basePath];

        return this.liftViewPath(value, 'existing', root, snap);
      }
      if (PointApi.isPoint(value)) {
        return this.liftViewPoint(value, root, snap);
      }
      if (RangeApi.isRange(value)) {
        const anchor = this.liftViewPoint(value.anchor, root, snap);
        const focus = this.liftViewPoint(value.focus, root, snap);

        return { anchor, focus };
      }
    } catch {
      return null;
    }

    return null;
  }

  /** Project a canonical `Path`, `Point`, or `Range` back to view coordinates for `anchor.resolve()`. */
  projectLocationForAnchor(
    value: Path | Point | Range,
    root: string,
    snap: LensProjectionSnapshot
  ): Path | Point | Range | null {
    const mapping = snap.rootMappings.get(root);

    if (!mapping || mapping.missingSubtree) return null;

    if (PathApi.isPath(value)) {
      if (
        mapping.basePath.length > 0 &&
        PathApi.equals(value, mapping.basePath)
      ) {
        return [];
      }

      return this.mapCanonicalPathToView(value, root, snap);
    }
    if (PointApi.isPoint(value)) {
      return this.mapCanonicalPointToView(value, root, snap);
    }
    if (RangeApi.isRange(value)) {
      const anchor = this.mapCanonicalPointToView(value.anchor, root, snap);
      const focus = this.mapCanonicalPointToView(value.focus, root, snap);

      return anchor && focus ? { anchor, focus } : null;
    }

    return null;
  }

  // Block Write Guards & Preparation

  assertBlocksWritable(
    canonicalIndices: readonly number[],
    root: string,
    snap: LensProjectionSnapshot
  ): void {
    if (this.isBlocksReadOnly()) {
      throw new EditorReadOnlyError(
        'Cannot edit blocks through a read-only lens view.'
      );
    }

    const mapping = snap.rootMappings.get(root);

    if (!mapping || mapping.missingSubtree) {
      throw new EditorLensError(
        'subtree-missing',
        'Focused subtree container is missing.'
      );
    }

    const schemaView =
      getRegisteredLensIndexHost()?.createSchemaView(this.owner) ??
      createFallbackSchemaView(this.owner);

    for (const cIdx of canonicalIndices) {
      if (!mapping.canonicalToView.has(cIdx)) {
        throw new EditorLensError(
          'hidden-target',
          'Cannot edit a hidden block through this lens.'
        );
      }
      if (mapping.prunedCanonicalIndices.has(cIdx)) {
        throw new EditorLensError(
          'hidden-target',
          'Cannot edit a block containing hidden descendants through this lens.'
        );
      }

      const block = mapping.canonicalChildren[cIdx];

      if (!block || !ElementApi.isElement(block)) continue;

      for (let s = 0; s < this.internal.stages.length; s += 1) {
        const stage = getDefined(this.internal.stages[s]);

        if (!stage.blocks?.writable) continue;
        const stageFrame = getDefined(snap.stageSnapshots[s]);
        const stageCtx = this.buildStageReadContext(
          root,
          stageFrame.document,
          stageFrame.sessionRecords,
          stageFrame.recordsApi,
          schemaView,
          s,
          snap.baseLane,
          stageFrame.prepared
        );
        const blockFrame = stageFrame.rootBlockFrames.get(root);
        const stageChildren = (blockFrame?.children ??
          mapping.projectedChildren) as readonly ReadElement[];
        const fullCanonicalPath = [...mapping.basePath, cIdx];
        const stageCanonicalIdx =
          blockFrame && blockFrame.basePath.length < fullCanonicalPath.length
            ? getDefined(fullCanonicalPath[blockFrame.basePath.length])
            : cIdx;
        const stageChildIndex =
          blockFrame?.canonicalToStageIndex.get(stageCanonicalIdx) ??
          mapping.canonicalToView.get(cIdx) ??
          0;
        const stageBlock = stageChildren[stageChildIndex] ?? block;
        const blockCtx: LensBlockContext = Object.freeze({
          ...stageCtx,
          childIndex: stageChildIndex,
          siblings: stageChildren,
        });

        if (!stage.blocks.writable(stageBlock, blockCtx)) {
          throw new EditorLensError(
            'write-denied',
            'Lens blocks.writable denied editing this block.'
          );
        }
      }
    }
  }

  assertEnclosingContainersWritable(
    root: string,
    snap: LensProjectionSnapshot
  ): void {
    const mapping = snap.rootMappings.get(root);

    if (!mapping || mapping.basePath.length === 0) return;

    const schemaView =
      getRegisteredLensIndexHost()?.createSchemaView(this.owner) ??
      createFallbackSchemaView(this.owner);

    for (let s = 0; s < this.internal.stages.length; s += 1) {
      const stage = getDefined(this.internal.stages[s]);

      if (!stage.blocks?.writable) continue;
      const stageFrame = getDefined(snap.stageSnapshots[s]);
      const blockFrame = stageFrame.rootBlockFrames.get(root);

      if (
        !blockFrame ||
        blockFrame.basePath.length >= mapping.basePath.length
      ) {
        continue;
      }
      const enclosingCanonicalIdx = getDefined(
        mapping.basePath[blockFrame.basePath.length]
      );
      const stageChildIndex = blockFrame.canonicalToStageIndex.get(
        enclosingCanonicalIdx
      );

      if (stageChildIndex === undefined) continue;
      const stageChildren = blockFrame.children as readonly ReadElement[];
      const stageBlock = stageChildren[stageChildIndex];

      if (!stageBlock || !ElementApi.isElement(stageBlock)) continue;
      const stageCtx = this.buildStageReadContext(
        root,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        s,
        snap.baseLane,
        stageFrame.prepared
      );
      const blockCtx: LensBlockContext = Object.freeze({
        ...stageCtx,
        childIndex: stageChildIndex,
        siblings: stageChildren,
      });

      if (!stage.blocks.writable(stageBlock, blockCtx)) {
        throw new EditorLensError(
          'write-denied',
          'Lens blocks.writable denied editing inside a non-writable hoisted container.'
        );
      }
    }
  }

  assertBlocksRemovable(
    canonicalIndices: readonly number[],
    root: string,
    snap: LensProjectionSnapshot
  ): void {
    this.assertBlocksWritable(canonicalIndices, root, snap);

    const mapping = getDefined(snap.rootMappings.get(root));
    const schemaView =
      getRegisteredLensIndexHost()?.createSchemaView(this.owner) ??
      createFallbackSchemaView(this.owner);

    for (const cIdx of canonicalIndices) {
      if (mapping.protectedAnchorCanonicalIndices.has(cIdx)) {
        throw new EditorLensError(
          'delete-denied',
          'Cannot remove a protected hoisted anchor block.'
        );
      }
      const block = mapping.canonicalChildren[cIdx];

      if (!block || !ElementApi.isElement(block)) continue;
      for (let s = 0; s < this.internal.stages.length; s += 1) {
        const stage = getDefined(this.internal.stages[s]);

        if (!stage.blocks?.canRemove) continue;
        const stageFrame = getDefined(snap.stageSnapshots[s]);
        const stageCtx = this.buildStageReadContext(
          root,
          stageFrame.document,
          stageFrame.sessionRecords,
          stageFrame.recordsApi,
          schemaView,
          s,
          snap.baseLane,
          stageFrame.prepared
        );
        const blockFrame = stageFrame.rootBlockFrames.get(root);
        const stageChildren = (blockFrame?.children ??
          mapping.projectedChildren) as readonly ReadElement[];
        const fullCanonicalPath = [...mapping.basePath, cIdx];
        const stageCanonicalIdx =
          blockFrame && blockFrame.basePath.length < fullCanonicalPath.length
            ? getDefined(fullCanonicalPath[blockFrame.basePath.length])
            : cIdx;
        const stageChildIndex =
          blockFrame?.canonicalToStageIndex.get(stageCanonicalIdx) ??
          mapping.canonicalToView.get(cIdx) ??
          0;
        const stageBlock = stageChildren[stageChildIndex] ?? block;
        const blockCtx: LensBlockContext = Object.freeze({
          ...stageCtx,
          childIndex: stageChildIndex,
          siblings: stageChildren,
        });

        if (!stage.blocks.canRemove(stageBlock, blockCtx)) {
          throw new EditorLensError(
            'delete-denied',
            'Lens blocks.canRemove denied removing this block.'
          );
        }
      }
    }
  }

  /**
   * Run `prepareInsert` (`inner -> outer`) and `canInsert` across all stages on newly inserted blocks.
   */
  prepareInsertedBlocks<T extends Descendant>(
    nodes: readonly T[],
    root: string,
    snap: LensProjectionSnapshot
  ): T[] {
    if (this.isBlocksReadOnly()) {
      throw new EditorReadOnlyError(
        'Cannot insert blocks through a read-only lens view.'
      );
    }

    const schemaView =
      getRegisteredLensIndexHost()?.createSchemaView(this.owner) ??
      createFallbackSchemaView(this.owner);

    return nodes.map((rawNode) => {
      if (!ElementApi.isElement(rawNode)) return rawNode;

      let current: Element = rawNode;

      // Apply prepareInsert inner -> outer, checking canInsert at each stage.
      for (let s = this.internal.stages.length - 1; s >= 0; s -= 1) {
        const stage = getDefined(this.internal.stages[s]);
        const stageFrame = getDefined(snap.stageSnapshots[s]);
        const stageCtx = this.buildStageReadContext(
          root,
          stageFrame.document,
          stageFrame.sessionRecords,
          stageFrame.recordsApi,
          schemaView,
          s,
          snap.baseLane,
          stageFrame.prepared
        );

        if (stage.blocks?.prepareInsert) {
          current = stage.blocks.prepareInsert(current, stageCtx);
        }
        if (
          stage.blocks?.canInsert &&
          !stage.blocks.canInsert(current, stageCtx)
        ) {
          throw new EditorLensError(
            'create-denied',
            'Lens blocks.canInsert denied inserting this block.'
          );
        }
      }

      return current as unknown as T;
    });
  }

  // Record Write Lifting (`put`, `patch`, `drop`)

  runStageRecordAdmit(
    setName: string,
    id: string,
    kind: 'create' | 'drop' | 'patch',
    before: Readonly<Record<string, EditorJsonValue>> | undefined,
    next: Readonly<Record<string, EditorJsonValue>> | undefined,
    changedFields: readonly string[],
    policy: ResolvedRecordSetPolicy,
    snap: LensProjectionSnapshot
  ): void {
    const schemaView =
      getRegisteredLensIndexHost()?.createSchemaView(this.owner) ??
      createFallbackSchemaView(this.owner);

    // Validate inner -> outer
    for (let i = policy.stageRules.length - 1; i >= 0; i -= 1) {
      const { rule, stageIndex } = getDefined(policy.stageRules[i]);

      if (!rule.admitWrite) continue;
      const stageFrame = getDefined(snap.stageSnapshots[stageIndex]);
      const ctx = this.buildStageReadContext(
        MAIN_ROOT_KEY,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        stageIndex,
        snap.baseLane,
        stageFrame.prepared
      );

      if (
        !rule.admitWrite({
          before,
          changedFields,
          ctx,
          id,
          kind,
          next,
          set: setName,
        })
      ) {
        throw new EditorLensError(
          'write-denied',
          `Lens admitWrite denied ${kind} on record "${id}" in "${setName}".`
        );
      }
    }
  }

  /**
   * Prepare a newly created record by validating caller fields, chaining
   * `prepareCreate` inner -> outer while rejecting any inner write to an
   * outer-hidden or outer-read-only field, authorizing schema defaults, and
   * running `admitWrite`. Shared by `tx.records.put` and `liftProjectedDocumentChange`.
   */
  prepareRecordCreate(
    setName: string,
    id: string,
    rawRecord: Readonly<Record<string, unknown>>,
    policy: ResolvedRecordSetPolicy,
    snap: LensProjectionSnapshot
  ): Readonly<{
    authorizedFields: Set<string>;
    prepared: Readonly<Record<string, EditorJsonValue>>;
  }> {
    const schema = getCompiledEditorSchema(this.owner);
    const compiledSet = schema?.recordSets.get(setName);

    if (!policy.allowCreate) {
      throw new EditorLensError(
        'create-denied',
        `Creating records in "${setName}" is denied by this lens.`
      );
    }

    const callerKeys = new Set<string>();

    for (const [key, val] of Object.entries(rawRecord)) {
      if (val === undefined) continue;
      if (!this.isFieldWritableInPolicy(setName, key, policy, schema)) {
        throw new EditorLensError(
          'write-denied',
          `Field "${key}" on record set "${setName}" is not writable through this lens.`
        );
      }
      callerKeys.add(key);
    }

    const schemaView =
      getRegisteredLensIndexHost()?.createSchemaView(this.owner) ??
      createFallbackSchemaView(this.owner);
    let prepared: Readonly<Record<string, EditorJsonValue>> = cloneJson(
      rawRecord
    ) as Readonly<Record<string, EditorJsonValue>>;
    const authorizedFields = new Set<string>(callerKeys);

    // Chain prepareCreate inner -> outer: any key added or modified by inner
    // stage `stageIndex` must be writable in every outer stage `0..stageIndex-1`.
    for (let i = policy.stageRules.length - 1; i >= 0; i -= 1) {
      const { rule, stageIndex } = getDefined(policy.stageRules[i]);

      if (!rule.prepareCreate) continue;
      const stageFrame = getDefined(snap.stageSnapshots[stageIndex]);
      const ctx = this.buildStageReadContext(
        MAIN_ROOT_KEY,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        stageIndex,
        snap.baseLane,
        stageFrame.prepared
      );
      const nextPrepared = cloneJson(rule.prepareCreate(prepared, id, ctx));

      for (const [key, val] of Object.entries(nextPrepared)) {
        if (val === undefined) continue;
        const changedByStage =
          !Object.hasOwn(prepared, key) || !jsonEqual(prepared[key], val);

        if (!changedByStage) continue;

        for (let outerIdx = 0; outerIdx < stageIndex; outerIdx += 1) {
          const outerStage = getDefined(this.internal.stages[outerIdx]);

          if (!this.isFieldWritableInStage(setName, key, outerStage, schema)) {
            throw new EditorLensError(
              'write-denied',
              `Inner lens prepareCreate cannot set field "${key}" restricted by an outer lens.`
            );
          }
        }
        authorizedFields.add(key);
      }
      prepared = nextPrepared;
    }

    let materializedForChecks: Readonly<Record<string, EditorJsonValue>> =
      prepared;

    if (compiledSet) {
      const materialized = materializeRecordForPut(
        compiledSet,
        setName,
        id,
        prepared
      );

      materializedForChecks = materialized;
      for (const key of Object.keys(materialized)) {
        authorizedFields.add(key);
      }
    }

    // Created records must satisfy every stage's visibility predicate (`where`)
    // so neither caller nor inner `prepareCreate` can smuggle records into the
    // hidden partition.
    for (const { rule, stageIndex } of policy.stageRules) {
      if (!rule.where) continue;
      const stageFrame = getDefined(snap.stageSnapshots[stageIndex]);
      const ctx = this.buildStageReadContext(
        MAIN_ROOT_KEY,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        stageIndex,
        snap.baseLane,
        stageFrame.prepared
      );

      if (!rule.where(materializedForChecks, id, ctx)) {
        throw new EditorLensError(
          'create-denied',
          `Created record "${id}" in "${setName}" violates lens visibility predicate.`
        );
      }
    }

    this.runStageRecordAdmit(
      setName,
      id,
      'create',
      undefined,
      prepared,
      Object.keys(prepared).sort(),
      policy,
      snap
    );

    return { authorizedFields, prepared };
  }

  liftRecordPatch(
    set: string | RecordSetHandle,
    id: string,
    delta: V4PropDelta,
    baseTx: LensBaseRecordsTx,
    snap: LensProjectionSnapshot
  ): void {
    const setName = resolveRecordSetName(set);
    const schema = getCompiledEditorSchema(this.owner);
    const policy =
      snap.recordPolicies.get(setName) ??
      this.resolveRecordSetPolicy(setName, schema);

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

    const beforeVisible = snap.recordsApi.get(setName, id) as
      | Readonly<Record<string, EditorJsonValue>>
      | undefined;

    if (beforeVisible === undefined) {
      throw new EditorLensError(
        'write-denied',
        `Record "${id}" in "${setName}" is not visible in this lens.`
      );
    }

    const touchedKeys = new Set<string>();

    if (delta.set) {
      for (const key of Object.keys(delta.set)) touchedKeys.add(key);
    }
    if (delta.unset) {
      for (const key of delta.unset) touchedKeys.add(key);
    }
    if (delta.add) {
      for (const key of Object.keys(delta.add)) touchedKeys.add(key);
    }
    if (delta.remove) {
      for (const key of Object.keys(delta.remove)) touchedKeys.add(key);
    }

    for (const key of touchedKeys) {
      if (!this.isFieldWritableInPolicy(setName, key, policy, schema)) {
        throw new EditorLensError(
          'write-denied',
          `Field "${key}" on record set "${setName}" is not writable through this lens.`
        );
      }
    }

    const nextVisible: Record<string, EditorJsonValue> = { ...beforeVisible };

    if (delta.set) {
      for (const [k, v] of Object.entries(delta.set)) {
        nextVisible[k] = v as EditorJsonValue;
      }
    }
    if (delta.unset) {
      for (const k of delta.unset) delete nextVisible[k];
    }
    if (delta.add) {
      for (const [k, items] of Object.entries(delta.add)) {
        const current = Array.isArray(nextVisible[k])
          ? [...(nextVisible[k] as EditorJsonValue[])]
          : [];

        for (const item of items) {
          if (!current.some((existing) => jsonEqual(existing, item))) {
            current.push(cloneJson(item) as EditorJsonValue);
          }
        }
        nextVisible[k] = current;
      }
    }
    if (delta.remove) {
      for (const [k, items] of Object.entries(delta.remove)) {
        const current = Array.isArray(nextVisible[k])
          ? (nextVisible[k] as EditorJsonValue[])
          : [];

        nextVisible[k] = current.filter(
          (existing) => !items.some((rem) => jsonEqual(existing, rem))
        );
      }
    }

    this.runStageRecordAdmit(
      setName,
      id,
      'patch',
      beforeVisible,
      Object.freeze(nextVisible),
      [...touchedKeys].sort(),
      policy,
      snap
    );

    (
      baseTx.records as unknown as {
        patch: (
          setArg: string | RecordSetHandle,
          idArg: string,
          deltaArg: V4PropDelta
        ) => void;
      }
    ).patch(set, id, delta);
  }

  liftRecordPut(
    set: string | RecordSetHandle,
    id: string,
    record: Readonly<Record<string, unknown>>,
    baseTx: LensBaseRecordsTx,
    snap: LensProjectionSnapshot,
    draftScope: ActiveLensDraftScope
  ): void {
    const setName = resolveRecordSetName(set);
    const schema = getCompiledEditorSchema(this.owner);
    const compiledSet = schema?.recordSets.get(setName);
    const policy =
      snap.recordPolicies.get(setName) ??
      this.resolveRecordSetPolicy(setName, schema);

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

    const canonicalStore =
      compiledSet?.scope === 'session'
        ? snap.baseSessionRecords
        : getValueRecords(snap.baseDoc);
    const canonicalExists = hasRecord(canonicalStore, setName, id);
    const beforeVisible = snap.recordsApi.get(setName, id) as
      | Readonly<Record<string, EditorJsonValue>>
      | undefined;

    // Existing hidden record -> normalize refusal to 'write-denied' (zero distinct oracle code).
    if (canonicalExists && beforeVisible === undefined) {
      throw new EditorLensError(
        'write-denied',
        `Cannot write record "${id}" in "${setName}" through this lens.`
      );
    }

    // Existing visible record
    if (canonicalExists && beforeVisible !== undefined) {
      const setDelta: Record<string, EditorJsonValue> = {};
      const unsetKeys: string[] = [];
      const changedKeys: string[] = [];

      const allKeys = new Set([
        ...Object.keys(beforeVisible),
        ...Object.keys(record),
      ]);

      for (const key of allKeys) {
        const hadBefore = Object.hasOwn(beforeVisible, key);
        const hasAfter =
          Object.hasOwn(record, key) && record[key] !== undefined;

        if (!this.isFieldVisibleInPolicy(setName, key, policy, schema)) {
          if (hasAfter) {
            throw new EditorLensError(
              'write-denied',
              `Field "${key}" on record set "${setName}" is not writable through this lens.`
            );
          }
          continue;
        }

        const equal =
          hadBefore && hasAfter && jsonEqual(beforeVisible[key], record[key]);

        if (equal) continue;

        if (!this.isFieldWritableInPolicy(setName, key, policy, schema)) {
          throw new EditorLensError(
            'write-denied',
            `Field "${key}" on record set "${setName}" is read-only in this lens.`
          );
        }

        changedKeys.push(key);
        if (hasAfter) {
          setDelta[key] = cloneJson(record[key]) as EditorJsonValue;
        } else {
          unsetKeys.push(key);
        }
      }

      // Immutable set: Get-Put identity is a no-op; any difference fails via canonical put conflict.
      if (!compiledSet?.mutable) {
        if (changedKeys.length === 0) return;

        (
          baseTx.records as unknown as {
            put: (
              setArg: string | RecordSetHandle,
              idArg: string,
              recArg: Readonly<Record<string, unknown>>
            ) => void;
          }
        ).put(set, id, record);
        return;
      }

      if (changedKeys.length === 0) return;

      const patchDelta: V4PropDelta = {
        ...(Object.keys(setDelta).length > 0 ? { set: setDelta } : {}),
        ...(unsetKeys.length > 0 ? { unset: unsetKeys } : {}),
      };

      const nextVisible: Record<string, EditorJsonValue> = {
        ...beforeVisible,
        ...setDelta,
      };

      for (const k of unsetKeys) delete nextVisible[k];

      this.runStageRecordAdmit(
        setName,
        id,
        'patch',
        beforeVisible,
        Object.freeze(nextVisible),
        changedKeys.sort(),
        policy,
        snap
      );

      // Emit field-granular patch on mutable sets so hidden fields & untouched CRDT writeIds survive intact!
      (
        baseTx.records as unknown as {
          patch: (
            setArg: string | RecordSetHandle,
            idArg: string,
            deltaArg: V4PropDelta
          ) => void;
        }
      ).patch(set, id, patchDelta);
      return;
    }

    // Creating a new record
    const { authorizedFields, prepared } = this.prepareRecordCreate(
      setName,
      id,
      record,
      policy,
      snap
    );

    let setCreates = draftScope.authorizedRecordCreates.get(setName);

    if (!setCreates) {
      setCreates = new Map();
      draftScope.authorizedRecordCreates.set(setName, setCreates);
    }
    setCreates.set(id, authorizedFields);

    (
      baseTx.records as unknown as {
        put: (
          setArg: string | RecordSetHandle,
          idArg: string,
          recArg: Readonly<Record<string, EditorJsonValue>>
        ) => void;
      }
    ).put(set, id, prepared);
  }

  liftRecordDrop(
    set: string | RecordSetHandle,
    id: string,
    baseTx: LensBaseRecordsTx,
    snap: LensProjectionSnapshot,
    draftScope: ActiveLensDraftScope
  ): void {
    const setName = resolveRecordSetName(set);
    const schema = getCompiledEditorSchema(this.owner);
    const policy =
      snap.recordPolicies.get(setName) ??
      this.resolveRecordSetPolicy(setName, schema);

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
    if (!policy.allowDelete) {
      throw new EditorLensError(
        'delete-denied',
        `Deleting records in "${setName}" is denied by this lens.`
      );
    }

    const beforeVisible = snap.recordsApi.get(setName, id) as
      | Readonly<Record<string, EditorJsonValue>>
      | undefined;

    if (beforeVisible === undefined) {
      throw new EditorLensError(
        'write-denied',
        `Record "${id}" in "${setName}" is not visible in this lens.`
      );
    }

    this.runStageRecordAdmit(
      setName,
      id,
      'drop',
      beforeVisible,
      undefined,
      Object.keys(beforeVisible).sort(),
      policy,
      snap
    );

    let setDrops = draftScope.authorizedRecordDrops.get(setName);

    if (!setDrops) {
      setDrops = new Set();
      draftScope.authorizedRecordDrops.set(setName, setDrops);
    }
    setDrops.add(id);

    (
      baseTx.records as unknown as {
        drop: (setArg: string | RecordSetHandle, idArg: string) => void;
      }
    ).drop(set, id);
  }

  /**
   * Build a write-authority and redaction guard for commit-time relational
   * constraint closure and admission on an active lens transaction draft.
   */
  createRecordConstraintCommitGuard(
    draftScope: ActiveLensDraftScope
  ): RecordConstraintLensCommitGuard {
    const schema = getCompiledEditorSchema(this.owner);
    const { beforeSnapshot } = draftScope;
    const beforeProjectedDoc = getValueRecords(beforeSnapshot.document);
    const beforeProjectedSession = beforeSnapshot.sessionRecords;

    const getPolicy = (setName: string): ResolvedRecordSetPolicy =>
      beforeSnapshot.recordPolicies.get(setName) ??
      this.resolveRecordSetPolicy(setName, schema);

    const isRecordVisible = (setName: string, recordId: string): boolean => {
      const policy = getPolicy(setName);

      if (policy.mode === 'deny') return false;
      if (draftScope.authorizedRecordCreates.get(setName)?.has(recordId)) {
        return true;
      }
      const spec = schema?.recordSets.get(setName);
      const projectedStore =
        spec?.scope === 'session' ? beforeProjectedSession : beforeProjectedDoc;

      return hasRecord(projectedStore, setName, recordId);
    };

    const readVisibleBeforeRecord = (
      setName: string,
      recordId: string
    ): Readonly<Record<string, EditorJsonValue>> | undefined => {
      const spec = schema?.recordSets.get(setName);
      const projectedStore =
        spec?.scope === 'session' ? beforeProjectedSession : beforeProjectedDoc;

      return readRecord(
        getRecordSetVersion(projectedStore, setName),
        recordId
      ) as Readonly<Record<string, EditorJsonValue>> | undefined;
    };

    return Object.freeze({
      authorizeCascadeDrop: (setName: string, recordId: string) => {
        let drops = draftScope.authorizedRecordDrops.get(setName);

        if (!drops) {
          drops = new Set();
          draftScope.authorizedRecordDrops.set(setName, drops);
        }
        drops.add(recordId);
      },
      canDeleteRecord: (setName: string, recordId: string) => {
        const policy = getPolicy(setName);

        if (policy.mode !== 'write' || !policy.allowDelete) return false;
        if (!isRecordVisible(setName, recordId)) return false;

        const beforeVisible = readVisibleBeforeRecord(setName, recordId);

        if (beforeVisible !== undefined) {
          try {
            this.runStageRecordAdmit(
              setName,
              recordId,
              'drop',
              beforeVisible,
              undefined,
              Object.keys(beforeVisible).sort(),
              policy,
              beforeSnapshot
            );
          } catch {
            return false;
          }
        }

        return true;
      },
      canPatchField: (setName: string, recordId: string, fieldKey: string) => {
        const policy = getPolicy(setName);

        if (policy.mode !== 'write') return false;
        if (!isRecordVisible(setName, recordId)) return false;
        if (!this.isFieldWritableInPolicy(setName, fieldKey, policy, schema)) {
          return false;
        }

        const beforeVisible = readVisibleBeforeRecord(setName, recordId);

        if (beforeVisible !== undefined) {
          const simulatedAfter: Record<string, EditorJsonValue> = {
            ...beforeVisible,
          };

          delete simulatedAfter[fieldKey];
          try {
            this.runStageRecordAdmit(
              setName,
              recordId,
              'patch',
              beforeVisible,
              simulatedAfter,
              [fieldKey],
              policy,
              beforeSnapshot
            );
          } catch {
            return false;
          }
        }

        return true;
      },
      hidesAnyField: (setName: string) => getPolicy(setName).hidesAnyField,
      isFieldVisible: (setName: string, fieldKey: string) =>
        this.isFieldVisibleInPolicy(
          setName,
          fieldKey,
          getPolicy(setName),
          schema
        ),
      isRecordVisible,
      isSetVisible: (setName: string) => getPolicy(setName).mode !== 'deny',
    });
  }

  // Commit-Admission Non-Interference Verifier (Zero-Bypass Gate)

  /**
   * Verify that a canonical `(beforeDoc -> afterDoc)` + `(beforeSession -> afterSession)`
   * transition strictly obeys this lens's non-interference and write-policy invariants.
   */
  verifyCanonicalTransition(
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
  ): void {
    const schema = getCompiledEditorSchema(this.owner);
    const beforeSnap =
      options?.beforeSnapshot ??
      this.project(beforeDoc, beforeSession, 'stored');

    // 1. Local `meta` check (use explicit draft meta when provided because
    // `snapshot.builder.value` omits local `meta` during commit preparation).
    const stateFieldsPolicy = this.getStateFieldsPolicy();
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
    const hasPerBlockWriteGuards = this.internal.stages.some(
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

      if (!this.isRootAllowedInSnapshot(root, beforeSnap)) {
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
        !this.canCreateRoot(root, beforeSnap)
      ) {
        throw new EditorLensError(
          'create-denied',
          `Lens forbids creating root "${root}".`
        );
      }
      if (existedBefore && !existsAfter) {
        if (!this.canDeleteRoot(root, beforeSnap)) {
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
          this.assertBlocksRemovable(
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
        if (this.isBlocksReadOnly()) {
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
              this.verifyHiddenSubsequencePreserved(
                beforeContainer.children,
                afterContainer.children,
                mapping.hiddenIndices
              );
            }
            if (mapping.prunedCanonicalIndices.size > 0) {
              this.verifyPrunedContainersPreserved(
                beforeContainer.children,
                afterContainer.children,
                mapping.prunedCanonicalIndices
              );
            }
            if (hasPerBlockWriteGuards) {
              if (
                !jsonEqual(beforeContainer.children, afterContainer.children)
              ) {
                this.assertEnclosingContainersWritable(root, beforeSnap);
              }
              this.verifyPerBlockWriteGuards(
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
              this.verifyHiddenSubsequencePreserved(
                beforeChildren ?? [],
                afterChildren ?? [],
                mapping.hiddenIndices
              );
            }
            if (mapping.prunedCanonicalIndices.size > 0) {
              this.verifyPrunedContainersPreserved(
                beforeChildren ?? [],
                afterChildren ?? [],
                mapping.prunedCanonicalIndices
              );
            }
            if (hasPerBlockWriteGuards) {
              this.verifyPerBlockWriteGuards(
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
    const allowAuthoredInternal = hasAuthoredRuntime(this.owner);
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
        if (
          allowAuthoredInternal &&
          AUTHORED_INTERNAL_RECORD_SETS.has(setName)
        ) {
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
          this.resolveRecordSetPolicy(setName, schema);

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
                !this.isFieldWritableInPolicy(setName, key, policy, schema)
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
            if (!this.isFieldWritableInPolicy(setName, key, policy, schema)) {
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
      const afterSnap = this.project(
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
  }

  /** Return true if any stage of this lens defines a sub-block `text.mask`. */
  hasTextMask(): boolean {
    return this.internal.stages.some((stage) => stage.text?.mask !== undefined);
  }

  /** Return true if any stage of this lens defines a recursive `elements.where`. */
  hasElementsFilter(): boolean {
    return this.internal.stages.some(
      (stage) => stage.elements?.where !== undefined
    );
  }

  /**
   * Prune `AUTHORED_INTERNAL_RECORD_SETS` entries that are not reachable from
   * visible projected roots/elements/marks, and suppress any authored change ID
   * that spans hidden roots, hidden blocks, or hidden descendants.
   */
  private pruneUnreachableAuthoredRecords(
    baseDoc: EditorDocumentValue,
    projectedDoc: EditorDocumentValue,
    store: RecordStore,
    visibleRoots: ReadonlySet<string>,
    rootMappings: ReadonlyMap<string, LensRootMapping>,
    suppressedOut: Set<string>,
    visibleOut: Set<string>
  ): RecordStore {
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
          typeof (member as Readonly<{ change?: unknown }>).change ===
            'string' &&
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
          const reserveRoot =
            typeof rec.root === 'string' ? rec.root : undefined;

          reachable =
            reserveRoot !== undefined &&
            visibleRoots.has(reserveRoot) &&
            recChangeId !== undefined &&
            visibleChangeIds.has(recChangeId) &&
            !this.hasTextMask() &&
            !this.hasElementsFilter() &&
            !this.internal.stages.some((s) => s.blocks !== undefined);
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
  }

  /**
   * Check that the ordered subsequence of hidden blocks from `beforeChildren`
   * appears byte-for-byte identically (and in the exact same relative order) in `afterChildren`.
   */
  private verifyPerBlockWriteGuards(
    beforeList: readonly Descendant[],
    afterList: readonly Descendant[],
    mapping: LensRootMapping,
    root: string,
    beforeSnap: LensProjectionSnapshot
  ): void {
    const afterById = new Map<string, Descendant>();
    const beforeIds = new Set<string>();
    const hasBlockAdmitWrite = this.internal.stages.some(
      (s) => s.blocks?.admitWrite !== undefined
    );

    const runBlockAdmitWrite = (
      kind: 'insert' | 'remove' | 'update',
      beforeBlock: ReadElement | undefined,
      afterBlock: Element | undefined
    ): void => {
      if (!hasBlockAdmitWrite) return;
      const schemaView =
        getRegisteredLensIndexHost()?.createSchemaView(this.owner) ??
        createFallbackSchemaView(this.owner);

      for (let i = 0; i < this.internal.stages.length; i += 1) {
        const stage = getDefined(this.internal.stages[i]);
        const admit = stage.blocks?.admitWrite;

        if (!admit) continue;
        const stageFrame = beforeSnap.stageSnapshots[i];

        if (!stageFrame) continue;
        const ctx = this.buildStageReadContext(
          root,
          stageFrame.document,
          stageFrame.sessionRecords,
          stageFrame.recordsApi,
          schemaView,
          i,
          beforeSnap.baseLane,
          stageFrame.prepared
        );

        if (
          !admit({ before: beforeBlock, ctx, kind, next: afterBlock, root })
        ) {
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
          this.assertBlocksRemovable([cIdx], root, beforeSnap);
          runBlockAdmitWrite('remove', beforeBlock as ReadElement, undefined);
        } else if (
          afterBlock !== beforeBlock &&
          !jsonEqual(beforeBlock, afterBlock)
        ) {
          this.assertBlocksWritable([cIdx], root, beforeSnap);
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
        this.assertBlocksRemovable([cIdx], root, beforeSnap);
        runBlockAdmitWrite('remove', beforeBlock as ReadElement, undefined);
      } else if (
        afterAtPos !== beforeBlock &&
        !jsonEqual(beforeBlock, afterAtPos)
      ) {
        this.assertBlocksWritable([cIdx], root, beforeSnap);
        runBlockAdmitWrite(
          'update',
          beforeBlock as ReadElement,
          afterAtPos as Element
        );
      }
    }
  }

  private verifyPrunedContainersPreserved(
    beforeChildren: readonly Descendant[],
    afterChildren: readonly Descendant[],
    prunedCanonicalIndices: ReadonlySet<number>
  ): void {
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
  }

  private verifyHiddenSubsequencePreserved(
    beforeChildren: readonly Descendant[],
    afterChildren: readonly Descendant[],
    hiddenIndices: readonly number[]
  ): void {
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
  }

  /**
   * Non-throwing check used by `history-plugin.ts` to verify whether replaying a
   * history step is 100% confined within this lens's visible writable region.
   */
  isCanonicalChangeConfined(
    beforeDoc: EditorDocumentValue,
    afterDoc: EditorDocumentValue,
    beforeSession: RecordStore,
    afterSession: RecordStore,
    change: DocumentChange
  ): boolean {
    try {
      this.verifyCanonicalTransition(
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
  }

  // Commit Projection & Hidden-Only Commit Suppression

  projectCommit<V extends Value>(
    sourceCommit: EditorCommit<V>,
    streamKey?: object
  ): EditorCommit<V> | null {
    if (this.emittedCommits.has(sourceCommit)) {
      return sourceCommit;
    }
    const stream = this.streamOf(streamKey);

    if (stream.projectedCommits.has(sourceCommit)) {
      return (stream.projectedCommits.get(sourceCommit) ??
        null) as EditorCommit<V> | null;
    }

    countCoreWork('lensCommitProjections');
    const beforeDoc = getEditorCommitValue(sourceCommit, 'before');
    const afterDoc = getEditorCommitValue(sourceCommit, 'after');
    const commitSessions = getEditorCommitSessionRecords(sourceCommit);
    const currentSession = getEditorSessionRecords(this.owner);
    const beforeSession = commitSessions?.before ?? currentSession;
    const afterSession = commitSessions?.after ?? currentSession;
    const beforeSnap = this.project(beforeDoc, beforeSession, 'stored');
    const afterSnap = this.project(afterDoc, afterSession, 'stored');

    const selectionBeforeRoot = toInternalRoot(
      sourceCommit.selectionBeforeRoot
    );
    const selectionAfterRoot = toInternalRoot(sourceCommit.selectionAfterRoot);
    const selectionBefore = this.mapSelectionToView(
      sourceCommit.selectionBefore,
      selectionBeforeRoot,
      beforeSnap
    );
    const selectionAfter = this.mapSelectionToView(
      sourceCommit.selectionAfter,
      selectionAfterRoot,
      afterSnap
    );

    const docChanged = !areProjectedDocsEqual(
      beforeSnap.document,
      afterSnap.document
    );
    const sessionChanged = !areRecordStoresEqual(
      beforeSnap.sessionRecords,
      afterSnap.sessionRecords
    );
    const selectionChanged =
      !jsonEqual(selectionBefore, selectionAfter) ||
      (selectionBefore !== null &&
        selectionAfter !== null &&
        selectionBeforeRoot !== selectionAfterRoot);

    const configChanged = sourceCommit.changed.hasAny('configuration');

    // Suppress commits that touched ONLY hidden blocks, hidden roots, hidden records,
    // or hidden selection (zero side-channel leaks and zero wasted React re-renders).
    if (!docChanged && !sessionChanged && !selectionChanged && !configChanged) {
      stream.projectedCommits.set(sourceCommit, null);
      return null;
    }

    const prevVersion = stream.committedVersion;
    const nextVersion = prevVersion + 1;

    stream.committedVersion = nextVersion;

    const projectedChanges: DocumentChange = docChanged
      ? diffProjectedDocuments(
          beforeSnap.document,
          afterSnap.document,
          getCompiledEditorSchema(this.owner)
        )
      : DocumentChange.empty;

    const beforeIndex = snapshotIndexOf(
      this.owner,
      beforeSnap.document.children,
      'stored'
    );
    const afterIndex = snapshotIndexOf(
      this.owner,
      afterSnap.document.children,
      'stored'
    );

    const beforeSnapshot = Object.freeze({
      children: beforeSnap.document.children as unknown as ReadValue<V>,
      index: beforeIndex,
      selection: selectionBefore,
      version: prevVersion,
    });
    const afterSnapshot = Object.freeze({
      children: afterSnap.document.children as unknown as ReadValue<V>,
      index: afterIndex,
      selection: selectionAfter,
      version: nextVersion,
    });

    const projected = createEditorCommit<V>(
      {
        after: afterSnapshot,
        afterIndexAt: (root) => {
          const children = rootChildrenOfDoc(afterSnap.document, root);

          return children
            ? snapshotIndexOf(this.owner, children, 'stored')
            : undefined;
        },
        afterValue: afterSnap.document as unknown as EditorDocumentValue<V>,
        annotations: {},
        ...(sourceCommit.author !== undefined
          ? { author: sourceCommit.author }
          : {}),
        before: beforeSnapshot,
        beforeIndexAt: (root) => {
          const children = rootChildrenOfDoc(beforeSnap.document, root);

          return children
            ? snapshotIndexOf(this.owner, children, 'stored')
            : undefined;
        },
        beforeValue: beforeSnap.document as unknown as EditorDocumentValue<V>,
        changes: projectedChanges,
        configurationChanged: configChanged,
        dirtyStateKeys:
          this.getStateFieldsPolicy() === 'deny'
            ? []
            : sourceCommit.dirtyStateKeys,
        editor: this.owner,
        effects: [],
        ...(sourceCommit.origin !== undefined
          ? { origin: sourceCommit.origin }
          : {}),
        schemas: {
          after: getCompiledEditorSchema(this.owner),
          before: getCompiledEditorSchema(this.owner),
        },
        selectionAfter,
        selectionAfterRoot: selectionAfter ? selectionAfterRoot : MAIN_ROOT_KEY,
        selectionBefore,
        selectionBeforeRoot: selectionBefore
          ? selectionBeforeRoot
          : MAIN_ROOT_KEY,
        selectionChanged,
        sessionRecordsAfter: afterSnap.sessionRecords,
        sessionRecordsBefore: beforeSnap.sessionRecords,
        tags: sourceCommit.tags,
      },
      {
        previousVersion: prevVersion,
        version: nextVersion,
      }
    );

    const afterRootsRecord: Record<string, readonly Descendant[]> = {
      [MAIN_ROOT_KEY]: afterSnap.document.children,
    };

    if (afterSnap.document.roots) {
      for (const [rootName, rootChildren] of Object.entries(
        afterSnap.document.roots
      )) {
        if (rootChildren) afterRootsRecord[rootName] = rootChildren;
      }
    }

    COMMIT_DOCUMENT_VALUE_SOURCES.set(projected, {
      editor: this.owner,
      fields: getPluginRegistry(this.owner).stateFieldIdentities,
      meta: afterSnap.document.meta,
      records: getValueRecords(afterSnap.document),
      roots: Object.freeze(afterRootsRecord),
    });

    this.emittedCommits.add(projected);
    stream.projectedCommits.set(sourceCommit, projected);
    stream.lastVisibleCommitValue = projected;

    return projected;
  }

  /** Build a zero-delta projected commit from `snap` (used when no visible commit has occurred yet). */
  createEmptyProjectedCommit<V extends Value = Value>(
    snap: LensProjectionSnapshot,
    tags: readonly string[] = [],
    streamKey?: object
  ): EditorCommit<V> {
    const version = this.streamOf(streamKey).committedVersion;
    const idx = snapshotIndexOf(this.owner, snap.document.children, 'stored');
    const emptySnapshot = Object.freeze({
      children: snap.document.children as unknown as ReadValue<V>,
      index: idx,
      selection: null,
      version,
    });
    const projected = createEditorCommit<V>(
      {
        after: emptySnapshot,
        afterIndexAt: (root) => {
          const children = rootChildrenOfDoc(snap.document, root);

          return children
            ? snapshotIndexOf(this.owner, children, 'stored')
            : undefined;
        },
        afterValue: snap.document as unknown as EditorDocumentValue<V>,
        annotations: {},
        before: emptySnapshot,
        beforeIndexAt: (root) => {
          const children = rootChildrenOfDoc(snap.document, root);

          return children
            ? snapshotIndexOf(this.owner, children, 'stored')
            : undefined;
        },
        beforeValue: snap.document as unknown as EditorDocumentValue<V>,
        changes: DocumentChange.empty,
        configurationChanged: false,
        dirtyStateKeys: [],
        editor: this.owner,
        effects: [],
        schemas: {
          after: getCompiledEditorSchema(this.owner),
          before: getCompiledEditorSchema(this.owner),
        },
        selectionAfter: null,
        selectionAfterRoot: MAIN_ROOT_KEY,
        selectionBefore: null,
        selectionBeforeRoot: MAIN_ROOT_KEY,
        selectionChanged: false,
        sessionRecordsAfter: snap.sessionRecords,
        sessionRecordsBefore: snap.sessionRecords,
        tags,
      },
      {
        previousVersion: version,
        version,
      }
    );

    this.emittedCommits.add(projected);

    return projected;
  }

  /** Helper for tests/internal callers to verify whether a canonical commit changed any visible root. */
  hasVisibleRootChange(sourceCommit: EditorCommit): boolean {
    for (const [root] of getInternalDocumentChangeEntries(
      sourceCommit.changes
    )) {
      if (this.isRootAllowed(root)) return true;
    }

    return false;
  }

  /** Helper to build a root-scoped snapshot from a projected commit. */
  getProjectedCommitSnapshot<V extends Value>(
    projectedCommit: EditorCommit<V>,
    root: string,
    side: 'after' | 'before' = 'after'
  ) {
    return getEditorCommitSnapshot(projectedCommit, root, side);
  }
}
