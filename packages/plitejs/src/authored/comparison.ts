import { isAuthoredPreview } from '../core/authored-runtime';
import {
  bindV4DocumentChange,
  createInternalDocumentChange,
  DocumentChange,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getInternalDocumentRootChange,
  isUnboundV4DocumentChange,
  valueRoot,
  withDocumentChangeV4,
} from '../core/change/document-change';
import {
  DocumentIndex,
  type IndexedNodeRange,
} from '../core/change/document-index';
import { jsonEqual } from '../core/change/json';
import {
  RootChange,
  type RootChangeJson,
  type SectionData,
} from '../core/change/root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
  PreparedTokenSlice,
} from '../core/change/tokens';
import { applyV4Steps } from '../core/change/v4/apply';
import { extractV4Between } from '../core/change/v4/extract';
import { registerEditorDraftGuard } from '../core/document-recorder';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../core/editor-runtime';
import { ownedRootsOf } from '../core/element-owned-root-index';
import {
  hasNonWritableAt,
  hasNonWritableContributors,
  hasNonWritableDescendant,
  isElementNonWritable,
} from '../core/non-writable';
import { getActiveEditorUpdateId } from '../core/owner-store';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import { getValueRecords, withValueRecords } from '../core/record-store';
import {
  getActiveDraftChange,
  hasEditorAdmissionChecks,
  runEditorDocumentRecorder,
} from '../core/recorded-draft';
import { EditorRefusalError, publishEditorRefusal } from '../core/refusal';
import {
  type CompiledEditorSchema,
  schemaSetValuedResolver,
} from '../core/schema-compiler';
import { alike } from '../core/stored-element-id';
import { gridRolesOf } from '../core/survival';
import type { SpeculativeUpdate } from '../core/update-policy';
import {
  collectDocumentElementIds,
  comparisonElementIdCoverage,
  detachComparisonEnvelope,
  disjointSets,
  type InsertedIdPool,
  renewInsertedIds,
  validComparison,
} from '../diff/lib/comparison-internal';
import {
  closeOverRequired,
  type ComparisonForm,
  type ComparisonPlan,
  comparisonPlanOf,
  type PlanWindow,
  recordableSections,
} from '../diff/lib/comparison-plan';
import type { ComparedChange, Comparison } from '../diff/lib/comparison-types';
import type { Editor, EditorStateSchemaApi, Value } from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import type { EditorJsonObject } from '../interfaces/json';
import { getDefined } from '../internal/get-defined';
import {
  MAIN_ROOT_KEY,
  readNamedRootChildren,
} from '../internal/root-location';
import { factsOf, membersOf, type ReviewFacts } from './facts/facts';
import { isMetaDataObject } from './facts/records';
import { elementTouches, isAuthoredRefusal, unrepresentable } from './refusal';
import { authoredResolveSchemaOf } from './resolve-schema';
import { AUTHORED_MARKS_KEY, readMembers } from './tree/marks';
import { resolveAuthoredValue } from './tree/resolve';

/** Outcome of proposing a validated document comparison as native proposals. */
export type AuthoredComparisonImportResult =
  | Readonly<{
      ids: readonly string[];
      mappings: ReadonlyArray<Readonly<{ changeId: string; groupId: string }>>;
      status: 'applied' | 'unchanged';
    }>
  | Readonly<{
      reason: 'authored-frontier' | 'document' | 'schema';
      status: 'stale';
    }>
  | Readonly<{
      reason: 'ambiguous-selection' | 'dependency';
      status: 'blocked';
    }>
  | Readonly<{
      reason: 'comparison' | 'selection';
      status: 'invalid';
    }>
  | Readonly<{ reason: 'actor'; status: 'unavailable' }>;

type AuthoredComparisonBatchUnit = Readonly<{
  at: number;
  changeId: string;
  data?: EditorJsonObject;
  deferMetaSweep: boolean;
}>;

export type AuthoredComparisonProposer = Readonly<{
  authorId: () => string | null;
  createChangeId: () => string;
  now: () => number;
  pendingIds: (authorId: string) => ReadonlySet<string>;
  setBatchUnit: (update: object, unit: AuthoredComparisonBatchUnit) => void;
}>;

type PlanLifecycle = ComparisonPlan['lifecycle'][number];

type ComparisonUnit = {
  groupIds: string[];
  lifecycle: PlanLifecycle[];
  windows: PlanWindow[];
};

const isWritePolicyRefusal = (
  value: unknown
): value is Readonly<{ operation?: unknown; reason: 'write-policy' }> =>
  typeof value === 'object' &&
  value !== null &&
  (value as { reason?: unknown }).reason === 'write-policy';

const throwWritePolicyRefusal = (
  refusal: Readonly<{ operation?: unknown; reason: 'write-policy' }>
): never => {
  const { operation } = refusal;

  throw new EditorRefusalError(
    refusal,
    typeof operation === 'string'
      ? `A propose-only view does not allow ${operation}.`
      : 'A propose-only view refused this write.'
  );
};

const changeSignature = (write: DocumentChange): unknown =>
  isUnboundV4DocumentChange(write)
    ? write.toJSON()
    : {
        createRoots: [...write.createRoots].sort(),
        deleteRoots: [...write.deleteRoots].sort(),
        roots: [...getInternalDocumentChangeEntries(write)]
          .map(([root, rootChange]) => [root, rootChange.toJSON()] as const)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      };

const rootNodesOfDoc = (
  doc: JsonEditorValue,
  root: string | null
): readonly JsonNode[] =>
  root === null ? doc.children : (readNamedRootChildren(doc.roots, root) ?? []);

const docIndexCache = (doc: JsonEditorValue) => {
  const cache = new Map<string | null, DocumentIndex>();

  return (root: string | null): DocumentIndex => {
    let index = cache.get(root);

    if (!index) {
      index = DocumentIndex.fromValue(rootNodesOfDoc(doc, root));
      cache.set(root, index);
    }

    return index;
  };
};

type TopLevelBlockSpan = Readonly<{
  from: number;
  index: number;
  node: JsonNode;
  to: number;
}>;

const topLevelBlocksOf = (
  doc: JsonEditorValue,
  root: string | null,
  getIndex: (root: string | null) => DocumentIndex
): readonly TopLevelBlockSpan[] => {
  const nodes = rootNodesOfDoc(doc, root);
  const index = getIndex(root);

  return nodes.map((node, i) => {
    const range = index.nodeRange([i]);

    return { from: range.from, index: i, node, to: range.to };
  });
};

const sortWindows = (windows: readonly PlanWindow[]): PlanWindow[] =>
  [...windows].sort((left, right) => {
    const leftRoot = left.root ?? '';
    const rightRoot = right.root ?? '';

    if (leftRoot !== rightRoot) {
      if (left.root === null) return -1;
      if (right.root === null) return 1;

      return leftRoot < rightRoot ? -1 : 1;
    }

    return (
      left.before.from - right.before.from || left.after.from - right.after.from
    );
  });

const buildUnitChange = (
  before: JsonEditorValue,
  beforeIndexOf: (root: string | null) => DocumentIndex,
  compiled: CompiledEditorSchema,
  beforeAllHaveIds: boolean,
  windows: readonly PlanWindow[],
  lifecycle: readonly PlanLifecycle[],
  form: ComparisonForm
): DocumentChange => {
  const v4Options = { isSetValued: schemaSetValuedResolver(compiled) };
  const rootsPresent = new Set<string | null>();

  for (const window of windows) rootsPresent.add(window.root);
  const rootChanges = new Map<string, RootChange>();

  for (const root of rootsPresent) {
    const kept = sortWindows(windows.filter((window) => window.root === root));

    if (kept.length === 0) continue;
    const { length } = beforeIndexOf(root);
    const sections: Array<RootChangeJson[number]> = [];
    let cursor = 0;

    for (const window of kept) {
      if (window.before.from < cursor) {
        throw new Error('Comparison unit windows overlap.');
      }
      if (window.before.from > cursor) {
        sections.push({ length: window.before.from - cursor });
      }
      sections.push(...window[form]);
      cursor = window.before.to;
    }
    if (length > cursor) sections.push({ length: length - cursor });
    rootChanges.set(root ?? MAIN_ROOT_KEY, RootChange.fromJSON(sections));
  }

  const createRoots = lifecycle
    .filter((flag) => flag.kind === 'create')
    .map(({ root }) => root);
  const deleteRoots = lifecycle
    .filter((flag) => flag.kind === 'delete')
    .map(({ root }) => root);
  const selected = createInternalDocumentChange(rootChanges, {
    createRoots,
    deleteRoots,
  });
  const target = selected.apply(before);

  if (
    form === 'sections' &&
    !selected.empty &&
    beforeAllHaveIds &&
    comparisonElementIdCoverage(target) === 'all'
  ) {
    try {
      const steps = extractV4Between(before, target, v4Options);

      if (jsonEqual(applyV4Steps(before, steps), target)) {
        return withDocumentChangeV4(selected, {
          fromLoweredV4: true,
          kind: 'heuristic',
          steps: Object.freeze([...steps]),
        });
      }
    } catch {
      // Unextractable shapes fall back to lazy V4 steps.
    }
  }

  return withDocumentChangeV4(selected, {
    after: target,
    before,
    isSetValued: v4Options?.isSetValued,
    kind: 'snapshot',
  });
};

const openElementIdsInRange = (
  index: DocumentIndex,
  from: number,
  to: number
): Set<string> => {
  const ids = new Set<string>();

  if (to <= from) return ids;
  for (const token of index.slice(from, to).tokens) {
    if (
      token.kind === 'open' &&
      token.nodeKind === 'element' &&
      typeof token.props.id === 'string' &&
      token.props.id.length > 0
    ) {
      ids.add(token.props.id);
    }
  }

  return ids;
};

const ownedRootNamesInRange = (
  compiled: CompiledEditorSchema,
  index: DocumentIndex,
  from: number,
  to: number
): Set<string> => {
  const roots = new Set<string>();

  if (to <= from) return roots;
  for (const token of index.slice(from, to).tokens) {
    if (token.kind === 'open' && token.nodeKind === 'element') {
      for (const owned of ownedRootsOf(compiled, token.props)) {
        roots.add(owned);
      }
    }
  }

  return roots;
};

const buildAtomicComponents = (
  plan: ComparisonPlan,
  before: JsonEditorValue,
  after: JsonEditorValue,
  beforeIndexOf: (root: string | null) => DocumentIndex,
  afterIndexOf: (root: string | null) => DocumentIndex,
  compiled: CompiledEditorSchema,
  selectedGroups: readonly ComparedChange[],
  all: boolean
): ComparisonUnit[] => {
  const selectedSet = new Set(selectedGroups.map(({ id }) => id));
  const keep = (owners: readonly string[]) =>
    all || (owners.length > 0 && owners.every((id) => selectedSet.has(id)));
  const keptWindows = plan.windows.filter((window) => keep(window.owners));
  const keptLifecycle = plan.lifecycle.filter((entry) => keep(entry.owners));
  const windowCount = keptWindows.length;
  const lifecycleCount = keptLifecycle.length;
  const groupCount = selectedGroups.length;
  const total = windowCount + lifecycleCount + groupCount;

  if (windowCount === 0 && lifecycleCount === 0) return [];

  const { find, join } = disjointSets(total);
  const groupSlot = new Map(
    selectedGroups.map(({ id }, index) => [
      id,
      windowCount + lifecycleCount + index,
    ])
  );

  for (let i = 0; i < windowCount; i += 1) {
    for (const owner of keptWindows[i].owners) {
      const slot = groupSlot.get(owner);

      if (slot !== undefined) join(i, slot);
    }
  }
  for (let i = 0; i < lifecycleCount; i += 1) {
    for (const owner of keptLifecycle[i].owners) {
      const slot = groupSlot.get(owner);

      if (slot !== undefined) join(windowCount + i, slot);
    }
  }
  for (const group of selectedGroups) {
    const left = groupSlot.get(group.id);

    if (left === undefined) continue;
    for (const req of group.requiredChangeIds) {
      const right = groupSlot.get(req);

      if (right !== undefined) join(left, right);
    }
  }

  if (windowCount > 1) {
    const removedById = new Map<string, number[]>();
    const insertedById = new Map<string, number[]>();

    for (let i = 0; i < windowCount; i += 1) {
      const window = keptWindows[i];
      const beforeIds = openElementIdsInRange(
        beforeIndexOf(window.root),
        window.before.from,
        window.before.to
      );
      const afterIds = openElementIdsInRange(
        afterIndexOf(window.root),
        window.after.from,
        window.after.to
      );

      for (const id of beforeIds) {
        if (afterIds.has(id)) continue;
        const list = removedById.get(id) ?? [];

        list.push(i);
        removedById.set(id, list);
      }
      for (const id of afterIds) {
        if (beforeIds.has(id)) continue;
        const list = insertedById.get(id) ?? [];

        list.push(i);
        insertedById.set(id, list);
      }
    }

    for (const [id, insWindows] of insertedById) {
      const remWindows = removedById.get(id);

      if (!remWindows) continue;
      for (const rem of remWindows) {
        for (const ins of insWindows) join(rem, ins);
      }
    }
  }

  if (lifecycleCount > 0) {
    const lifecycleByRoot = new Map<string, number>();

    for (let i = 0; i < lifecycleCount; i += 1) {
      lifecycleByRoot.set(keptLifecycle[i].root, windowCount + i);
    }
    for (let i = 0; i < windowCount; i += 1) {
      const window = keptWindows[i];

      if (window.root !== null) {
        const lifeSlot = lifecycleByRoot.get(window.root);

        if (lifeSlot !== undefined) join(i, lifeSlot);
      }
      for (const owned of ownedRootNamesInRange(
        compiled,
        beforeIndexOf(window.root),
        window.before.from,
        window.before.to
      )) {
        const lifeSlot = lifecycleByRoot.get(owned);

        if (lifeSlot !== undefined) join(i, lifeSlot);
      }
      for (const owned of ownedRootNamesInRange(
        compiled,
        afterIndexOf(window.root),
        window.after.from,
        window.after.to
      )) {
        const lifeSlot = lifecycleByRoot.get(owned);

        if (lifeSlot !== undefined) join(i, lifeSlot);
      }
    }
  }

  const windowsByRoot = new Map<string | null, number[]>();

  for (let i = 0; i < windowCount; i += 1) {
    const list = windowsByRoot.get(keptWindows[i].root) ?? [];

    list.push(i);
    windowsByRoot.set(keptWindows[i].root, list);
  }
  for (const indices of windowsByRoot.values()) {
    indices.sort(
      (a, b) =>
        keptWindows[a].before.from - keptWindows[b].before.from ||
        keptWindows[a].after.from - keptWindows[b].after.from
    );
    let prevIndex = -1;
    let prevEnd = -1;

    for (const index of indices) {
      const { from, to } = keptWindows[index].before;

      if (prevIndex >= 0 && from < prevEnd) {
        join(prevIndex, index);
      }
      if (to > prevEnd) {
        prevEnd = to;
        prevIndex = index;
      }
    }
  }

  const byRoot = new Map<number, ComparisonUnit>();
  const ensureUnit = (root: number): ComparisonUnit => {
    let unit = byRoot.get(root);

    if (!unit) {
      unit = { groupIds: [], lifecycle: [], windows: [] };
      byRoot.set(root, unit);
    }

    return unit;
  };

  for (let i = 0; i < windowCount; i += 1) {
    ensureUnit(find(i)).windows.push(keptWindows[i]);
  }
  for (let i = 0; i < lifecycleCount; i += 1) {
    ensureUnit(find(windowCount + i)).lifecycle.push(keptLifecycle[i]);
  }
  for (let i = 0; i < groupCount; i += 1) {
    const unit = byRoot.get(find(windowCount + lifecycleCount + i));

    if (unit) unit.groupIds.push(selectedGroups[i].id);
  }

  return [...byRoot.values()].filter(
    (unit) => unit.windows.length > 0 || unit.lifecycle.length > 0
  );
};

const componentTouchesNonWritable = <V extends Value>(
  editor: Editor<V>,
  before: JsonEditorValue,
  beforeIndexOf: (root: string | null) => DocumentIndex,
  unit: ComparisonUnit
): boolean => {
  if (!hasNonWritableContributors(editor)) return false;

  for (const entry of unit.lifecycle) {
    if (entry.kind !== 'delete') continue;
    if (
      hasNonWritableAt(editor, [], { includeReadOnly: false, root: entry.root })
    ) {
      return true;
    }
    for (const node of rootNodesOfDoc(before, entry.root)) {
      if (
        isElementNode(node) &&
        hasNonWritableDescendant(editor, node as Element, false)
      ) {
        return true;
      }
    }
  }

  for (const window of unit.windows) {
    const rootKey = window.root ?? MAIN_ROOT_KEY;

    if (
      hasNonWritableAt(editor, [], { includeReadOnly: false, root: rootKey })
    ) {
      return true;
    }
    const index = beforeIndexOf(window.root);
    const { from, to } = window.before;

    for (const ancestor of index.openContextAt(from)) {
      const node = index.node(ancestor.path);

      if (
        isElementNode(node) &&
        isElementNonWritable(editor, node as Element, {
          includeReadOnly: false,
        })
      ) {
        return true;
      }
    }
    if (from < to) {
      for (const entry of index.nodeRangesTouching(from, to)) {
        if (entry.kind !== 'element') continue;
        if (entry.from < from && entry.to > to) continue;
        const node = index.node(entry.path);

        if (
          isElementNode(node) &&
          (isElementNonWritable(editor, node as Element, {
            includeReadOnly: false,
          }) ||
            hasNonWritableDescendant(editor, node as Element, false))
        ) {
          return true;
        }
      }
    }
  }

  return false;
};

type ProbeOutcome =
  | Readonly<{ admitted: true }>
  | Readonly<{ admitted: false; refusal?: unknown }>;

const probeCandidateAdmission = <V extends Value>(
  editor: Editor<V>,
  candidate: DocumentChange,
  proposer: AuthoredComparisonProposer
): ProbeOutcome => {
  const captured: { has: boolean; value?: unknown } = { has: false };
  const owner = getEditorRuntimeOwner(editor);
  const admitted = getEditorRuntime(editor).can(
    (tx) => {
      const update = getActiveEditorUpdateId(owner);

      if (update) {
        proposer.setBatchUnit(update, {
          at: 0,
          changeId: '__dry_run_change__',
          deferMetaSweep: false,
        });
      }
      tx.changes.apply(candidate);

      return true;
    },
    {
      onRefusal: (refusal) => {
        captured.has = true;
        captured.value = refusal;
      },
      skipCorrections: true,
    }
  );

  if (captured.has && isWritePolicyRefusal(captured.value)) {
    throwWritePolicyRefusal(captured.value);
  }

  return admitted
    ? { admitted: true }
    : captured.has
      ? { admitted: false, refusal: captured.value }
      : { admitted: false };
};

const mergeUnits = (units: readonly ComparisonUnit[]): ComparisonUnit => {
  const groupIdSet = new Set<string>();
  const lifecycle: PlanLifecycle[] = [];
  const windows: PlanWindow[] = [];

  for (const unit of units) {
    for (const id of unit.groupIds) groupIdSet.add(id);
    lifecycle.push(...unit.lifecycle);
    windows.push(...unit.windows);
  }

  return {
    groupIds: [...groupIdSet],
    lifecycle,
    windows: sortWindows(windows),
  };
};

const pairRewriteGaps = (
  units: readonly ComparisonUnit[],
  before: JsonEditorValue,
  after: JsonEditorValue,
  beforeIndexOf: (root: string | null) => DocumentIndex,
  afterIndexOf: (root: string | null) => DocumentIndex,
  compiled: CompiledEditorSchema,
  beforeAllHaveIds: boolean,
  schema: EditorStateSchemaApi
): ComparisonUnit[] => {
  if (units.length < 2) return [...units];

  const blocksByRoot = new Map<string | null, readonly TopLevelBlockSpan[]>();
  const afterBlocksByRoot = new Map<
    string | null,
    readonly TopLevelBlockSpan[]
  >();
  const getBeforeBlocks = (root: string | null) => {
    let list = blocksByRoot.get(root);

    if (!list) {
      list = topLevelBlocksOf(before, root, beforeIndexOf);
      blocksByRoot.set(root, list);
    }

    return list;
  };
  const getAfterBlocks = (root: string | null) => {
    let list = afterBlocksByRoot.get(root);

    if (!list) {
      list = topLevelBlocksOf(after, root, afterIndexOf);
      afterBlocksByRoot.set(root, list);
    }

    return list;
  };

  type PureDelete = Readonly<{
    blockIndex: number;
    endOffset: number;
    root: string | null;
    startOffset: number;
    unitIndex: number;
  }>;
  type PureInsert = Readonly<{
    afterBlock: TopLevelBlockSpan;
    atOffset: number;
    root: string | null;
    unitIndex: number;
  }>;

  const pureDeletes = new Map<string | null, PureDelete[]>();
  const pureInserts = new Map<string | null, PureInsert[]>();

  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];

    if (unit.lifecycle.length > 0 || unit.windows.length !== 1) continue;
    const [window] = unit.windows;

    if (
      window.before.from < window.before.to &&
      window.after.from === window.after.to
    ) {
      const block = getBeforeBlocks(window.root).find(
        (candidate) =>
          candidate.from === window.before.from &&
          candidate.to === window.before.to
      );

      if (block) {
        const list = pureDeletes.get(window.root) ?? [];

        list.push({
          blockIndex: block.index,
          endOffset: block.to,
          root: window.root,
          startOffset: block.from,
          unitIndex: i,
        });
        pureDeletes.set(window.root, list);
      }
    } else if (
      window.before.from === window.before.to &&
      window.after.from < window.after.to
    ) {
      const afterBlock = getAfterBlocks(window.root).find(
        (candidate) =>
          candidate.from === window.after.from &&
          candidate.to === window.after.to
      );

      if (afterBlock) {
        const list = pureInserts.get(window.root) ?? [];

        list.push({
          afterBlock,
          atOffset: window.before.from,
          root: window.root,
          unitIndex: i,
        });
        pureInserts.set(window.root, list);
      }
    }
  }

  const consumed = new Set<number>();
  const replacements: ComparisonUnit[] = [];

  for (const [root, deletes] of pureDeletes) {
    const inserts = pureInserts.get(root);

    if (!inserts || inserts.length === 0) continue;
    deletes.sort((a, b) => a.blockIndex - b.blockIndex);
    const insertsByOffset = new Map<number, PureInsert[]>();

    for (const ins of inserts) {
      const list = insertsByOffset.get(ins.atOffset) ?? [];

      list.push(ins);
      insertsByOffset.set(ins.atOffset, list);
    }
    for (const list of insertsByOffset.values()) {
      list.sort((a, b) => a.afterBlock.from - b.afterBlock.from);
    }

    let runStart = 0;

    while (runStart < deletes.length) {
      let runEnd = runStart;

      while (
        runEnd + 1 < deletes.length &&
        deletes[runEnd + 1].blockIndex === deletes[runEnd].blockIndex + 1
      ) {
        runEnd += 1;
      }
      const deleteRun = deletes.slice(runStart, runEnd + 1);
      const boundaryOffset = getDefined(deleteRun.at(-1)).endOffset;
      const insertRun = insertsByOffset.get(boundaryOffset);

      if (insertRun && insertRun.length > 0) {
        const gapStart = deleteRun[0].startOffset;
        const gapUnitSet = new Set([
          ...deleteRun.map((d) => d.unitIndex),
          ...insertRun.map((ins) => ins.unitIndex),
        ]);
        const interferes = units.some((other, index) => {
          if (gapUnitSet.has(index)) return false;

          return other.windows.some(
            (w) =>
              w.root === root &&
              w.before.to > gapStart &&
              w.before.from <= boundaryOffset &&
              !(
                w.before.from === boundaryOffset && w.before.to > boundaryOffset
              )
          );
        });

        if (!interferes) {
          for (const idx of gapUnitSet) consumed.add(idx);

          if (deleteRun.length === insertRun.length) {
            const beforeBlocks = getBeforeBlocks(root);
            const paired: ComparisonUnit[] = [];
            let allValid = true;

            for (let k = 0; k < deleteRun.length; k += 1) {
              const del = deleteRun[k];
              const ins = insertRun[k];
              const beforeBlock = beforeBlocks[del.blockIndex];
              const { blocks, sections } = recordableSections(
                [beforeBlock.node],
                [ins.afterBlock.node]
              );
              const delUnit = units[del.unitIndex];
              const insUnit = units[ins.unitIndex];
              const owners = [
                ...new Set([...delUnit.groupIds, ...insUnit.groupIds]),
              ];
              const pairedWindow: PlanWindow = Object.freeze({
                addsOrRemoves: false,
                after: { from: ins.afterBlock.from, to: ins.afterBlock.to },
                before: { from: beforeBlock.from, to: beforeBlock.to },
                blocks,
                level: 0,
                marks: true,
                owners,
                root,
                sections,
                structural: true,
                text: true,
              });
              const pairedUnit: ComparisonUnit = {
                groupIds: owners,
                lifecycle: [],
                windows: [pairedWindow],
              };

              try {
                const candidateChange = buildUnitChange(
                  before,
                  beforeIndexOf,
                  compiled,
                  beforeAllHaveIds,
                  pairedUnit.windows,
                  pairedUnit.lifecycle,
                  'sections'
                );

                schema.assertDocument(candidateChange.apply(before));
                paired.push(pairedUnit);
              } catch {
                allValid = false;
                break;
              }
            }

            if (allValid) {
              replacements.push(...paired);
            } else {
              replacements.push(
                mergeUnits([
                  ...deleteRun.map((d) => units[d.unitIndex]),
                  ...insertRun.map((ins) => units[ins.unitIndex]),
                ])
              );
            }
          } else {
            replacements.push(
              mergeUnits([
                ...deleteRun.map((d) => units[d.unitIndex]),
                ...insertRun.map((ins) => units[ins.unitIndex]),
              ])
            );
          }
        }
      }

      runStart = runEnd + 1;
    }
  }

  if (consumed.size === 0) return [...units];

  return [
    ...units.filter((_unit, index) => !consumed.has(index)),
    ...replacements,
  ];
};

const unitOrderKey = (
  unit: ComparisonUnit
): Readonly<{ afterFrom: number; beforeFrom: number; rootRank: string }> => {
  const sorted = sortWindows(unit.windows);
  const first = sorted[0];

  if (!first) {
    const firstLife = unit.lifecycle[0];

    return {
      afterFrom: 0,
      beforeFrom: 0,
      rootRank: firstLife ? `\u0001${firstLife.root}` : '',
    };
  }

  return {
    afterFrom: first.after.from,
    beforeFrom: first.before.from,
    rootRank: first.root === null ? '' : `\u0001${first.root}`,
  };
};

const compareUnits = (left: ComparisonUnit, right: ComparisonUnit): number => {
  const a = unitOrderKey(left);
  const b = unitOrderKey(right);

  if (a.rootRank !== b.rootRank) return a.rootRank < b.rootRank ? -1 : 1;

  return a.beforeFrom - b.beforeFrom || a.afterFrom - b.afterFrom;
};

/**
 * Topologically order units so shared-boundary pure insertions run strictly in
 * `after.from` order, coalescing any strongly connected cycle.
 */
const orderUnitsTopologically = (
  initialUnits: readonly ComparisonUnit[]
): ComparisonUnit[] => {
  let units = [...initialUnits];

  for (;;) {
    if (units.length <= 1) return units;
    const count = units.length;
    const edges = Array.from({ length: count }, () => new Set<number>());
    const byBoundary = new Map<
      string,
      Array<Readonly<{ afterFrom: number; unitIndex: number }>>
    >();

    for (let i = 0; i < count; i += 1) {
      for (const window of units[i].windows) {
        if (window.before.from !== window.before.to) continue;
        const key = `${window.root === null ? '\u0000' : window.root}:${window.before.from}`;
        const list = byBoundary.get(key) ?? [];

        list.push({ afterFrom: window.after.from, unitIndex: i });
        byBoundary.set(key, list);
      }
    }

    for (const entries of byBoundary.values()) {
      if (entries.length < 2) continue;
      entries.sort((a, b) => a.afterFrom - b.afterFrom);
      for (let i = 0; i + 1 < entries.length; i += 1) {
        const from = entries[i].unitIndex;
        const to = entries[i + 1].unitIndex;

        if (from !== to) edges[from].add(to);
      }
    }

    let nextIndex = 0;
    const indices = new Int32Array(count).fill(-1);
    const lowlink = new Int32Array(count);
    const onStack = new Uint8Array(count);
    const stack: number[] = [];
    const sccs: number[][] = [];

    const strongConnect = (v: number) => {
      indices[v] = nextIndex;
      lowlink[v] = nextIndex;
      nextIndex += 1;
      stack.push(v);
      onStack[v] = 1;

      for (const w of edges[v]) {
        if (indices[w] === -1) {
          strongConnect(w);
          lowlink[v] = Math.min(lowlink[v], lowlink[w]);
        } else if (onStack[w]) {
          lowlink[v] = Math.min(lowlink[v], indices[w]);
        }
      }

      if (lowlink[v] === indices[v]) {
        const component: number[] = [];

        for (;;) {
          const w = getDefined(stack.pop());

          onStack[w] = 0;
          component.push(w);
          if (w === v) break;
        }
        sccs.push(component);
      }
    };

    for (let i = 0; i < count; i += 1) {
      if (indices[i] === -1) strongConnect(i);
    }

    if (sccs.some((component) => component.length > 1)) {
      units = sccs.map((component) =>
        component.length === 1
          ? units[component[0]]
          : mergeUnits(component.map((idx) => units[idx]))
      );
      continue;
    }

    const indegree = new Int32Array(count);

    for (let u = 0; u < count; u += 1) {
      for (const v of edges[u]) indegree[v] += 1;
    }
    const ready: number[] = [];

    for (let i = 0; i < count; i += 1) {
      if (indegree[i] === 0) ready.push(i);
    }
    const ordered: ComparisonUnit[] = [];

    while (ready.length > 0) {
      ready.sort((a, b) => compareUnits(units[a], units[b]));
      const next = getDefined(ready.shift());

      ordered.push(units[next]);
      for (const neighbor of edges[next]) {
        indegree[neighbor] -= 1;
        if (indegree[neighbor] === 0) ready.push(neighbor);
      }
    }

    return ordered;
  }
};

const enforceMixedDecisionSchemaValidity = <V extends Value>(
  editor: Editor<V>,
  units: readonly ComparisonUnit[],
  before: JsonEditorValue,
  beforeIndexOf: (root: string | null) => DocumentIndex,
  compiled: CompiledEditorSchema,
  beforeAllHaveIds: boolean,
  schema: EditorStateSchemaApi<V>
): ComparisonUnit[] => {
  if (units.length <= 1) return [...units];

  const resolveSchema = authoredResolveSchemaOf(editor);
  let current = [...units];

  for (;;) {
    const unitInfo = current.map((unit) => {
      const change = buildUnitChange(
        before,
        beforeIndexOf,
        compiled,
        beforeAllHaveIds,
        unit.windows,
        unit.lifecycle,
        'sections'
      );
      const target = change.apply(before);
      let valid = true;

      try {
        schema.assertDocument(target);
      } catch {
        valid = false;
      }

      const deltas = new Map<string | null, number>();
      const touchedRoots = new Set<string | null>();

      for (const window of unit.windows) touchedRoots.add(window.root);
      for (const root of touchedRoots) {
        if (root !== null && !Object.hasOwn(before.roots ?? {}, root)) continue;
        const beforeCount = rootNodesOfDoc(before, root).length;
        const afterCount = rootNodesOfDoc(target, root).length;

        deltas.set(root, afterCount - beforeCount);
      }

      return { deltas, touchedRoots, unit, valid };
    });

    const roots = new Set<string | null>();

    for (const info of unitInfo) {
      for (const root of info.touchedRoots) roots.add(root);
    }

    let coalesceIndices: number[] | null = null;

    for (const root of roots) {
      if (root !== null && !Object.hasOwn(before.roots ?? {}, root)) continue;
      const rootKey = root ?? MAIN_ROOT_KEY;
      const spec = resolveSchema.content(null, rootKey);
      const baseCount = rootNodesOfDoc(before, root).length;
      const rootUnitIndices: number[] = [];
      const countChangingIndices: number[] = [];
      let minDelta = 0;
      let maxDelta = 0;
      let anyInvalid = false;

      for (let i = 0; i < unitInfo.length; i += 1) {
        const info = unitInfo[i];

        if (!info.touchedRoots.has(root)) continue;
        rootUnitIndices.push(i);
        if (!info.valid) anyInvalid = true;
        const delta = info.deltas.get(root) ?? 0;

        if (delta !== 0) {
          countChangingIndices.push(i);
          if (delta < 0) minDelta += delta;
          if (delta > 0) maxDelta += delta;
        }
      }

      if (rootUnitIndices.length <= 1) continue;

      const minBound = spec?.min ?? 0;
      const maxBound = spec?.max ?? Number.POSITIVE_INFINITY;
      const minPossible = baseCount + minDelta;
      const maxPossible = baseCount + maxDelta;
      const prefix = spec?.prefix ?? 0;
      const prefixConflict =
        prefix > 0 &&
        countChangingIndices.length > 0 &&
        rootUnitIndices.length > 1;

      if (anyInvalid || prefixConflict) {
        coalesceIndices = rootUnitIndices;
        break;
      }
      if (
        (minPossible < minBound || maxPossible > maxBound) &&
        countChangingIndices.length > 1
      ) {
        coalesceIndices = countChangingIndices;
        break;
      }
      if (minPossible < minBound || maxPossible > maxBound) {
        coalesceIndices = rootUnitIndices;
        break;
      }
    }

    if (!coalesceIndices || coalesceIndices.length <= 1) return current;

    const toMerge = new Set(coalesceIndices);
    const merged = mergeUnits(coalesceIndices.map((idx) => current[idx]));

    current = [...current.filter((_unit, idx) => !toMerge.has(idx)), merged];
  }
};

const rebaseDisjointChange = (
  candidate: DocumentChange,
  accContentChange: DocumentChange | null,
  before: JsonEditorValue,
  beforeIndexOf: (root: string | null) => DocumentIndex,
  accValue: JsonEditorValue,
  compiled: CompiledEditorSchema,
  beforeAllHaveIds: boolean,
  extractV4: boolean
): DocumentChange | null => {
  if (!accContentChange || accContentChange.empty) return candidate;

  const bound = isUnboundV4DocumentChange(candidate)
    ? bindV4DocumentChange(candidate, before)
    : candidate;
  const nextRoots = new Map<string, RootChange>();

  for (const [root, rootChange] of getInternalDocumentChangeEntries(bound)) {
    const accRoot = getInternalDocumentRootChange(accContentChange, root);

    if (!accRoot || accRoot.empty) {
      nextRoots.set(root, rootChange);
      continue;
    }

    const beforeIndex = beforeIndexOf(root === MAIN_ROOT_KEY ? null : root);
    const accIndex = DocumentIndex.fromValue(valueRoot(accValue, root));
    const nextSections: number[] = [];
    const nextData: SectionData[] = [];
    let pos = 0;
    let accCursor = 0;

    for (let i = 0; i < rootChange.sections.length; i += 2) {
      const length = rootChange.sections[i];
      const inserted = rootChange.sections[i + 1];
      const value = rootChange.data[i >> 1];

      if (inserted === -1) {
        pos += length;
        continue;
      }

      if (length === 0) {
        const at = accRoot.mapPos(pos, 1);

        if (at === null || at < accCursor) return null;
        pushRootSection(nextSections, nextData, at - accCursor, -1, null);
        pushRootSection(nextSections, nextData, 0, inserted, value);
        accCursor = at;
        continue;
      }

      const mappedFrom = accRoot.mapPos(pos, 1);
      const mappedTo = accRoot.mapPos(pos + length, -1);

      if (
        mappedFrom === null ||
        mappedTo === null ||
        mappedFrom < accCursor ||
        mappedTo - mappedFrom !== length
      ) {
        return null;
      }

      if (
        !jsonEqual(
          beforeIndex.slice(pos, pos + length).tokens,
          accIndex.slice(mappedFrom, mappedTo).tokens
        )
      ) {
        return null;
      }

      pushRootSection(nextSections, nextData, mappedFrom - accCursor, -1, null);
      pushRootSection(nextSections, nextData, length, inserted, value);
      accCursor = mappedTo;
      pos += length;
    }

    if (accRoot.newLength < accCursor) return null;
    pushRootSection(
      nextSections,
      nextData,
      accRoot.newLength - accCursor,
      -1,
      null
    );
    nextRoots.set(root, RootChange.fromSections(nextSections, nextData));
  }

  const rebased = createInternalDocumentChange(nextRoots, {
    createRoots: bound.createRoots,
    deleteRoots: bound.deleteRoots,
    records: getInternalDocumentChangeRecords(bound),
  });
  const target = rebased.apply(accValue);
  const v4Options = { isSetValued: schemaSetValuedResolver(compiled) };

  if (
    extractV4 &&
    !rebased.empty &&
    beforeAllHaveIds &&
    comparisonElementIdCoverage(target) === 'all'
  ) {
    try {
      const steps = extractV4Between(accValue, target, v4Options);

      if (jsonEqual(applyV4Steps(accValue, steps), target)) {
        return withDocumentChangeV4(rebased, {
          fromLoweredV4: true,
          kind: 'heuristic',
          steps: Object.freeze([...steps]),
        });
      }
    } catch {
      // Unextractable shapes fall back to lazy V4 steps.
    }
  }

  return withDocumentChangeV4(rebased, {
    after: target,
    before: accValue,
    isSetValued: v4Options.isSetValued,
    kind: 'snapshot',
  });
};

const unitRestatesOwnChanges = <V extends Value>(
  editor: Editor<V>,
  current: JsonEditorValue,
  before: JsonEditorValue,
  target: JsonEditorValue,
  pending: ReadonlySet<string>
): boolean => {
  if (pending.size === 0) return false;
  try {
    const compare = compareDecided(editor, current, before, target);
    const marked = changesMarkedIn(target, factsOf(current));
    const restated = (id: string) => pending.has(id) && !marked.has(id);

    return (
      [...pending].some(restated) &&
      compare(current).acceptGivesTarget(restated)
    );
  } catch {
    return false;
  }
};

export const proposeAuthoredComparison = <V extends Value>(
  editor: Editor<V>,
  input: Readonly<{
    comparison: Comparison<V>;
    data?: EditorJsonObject;
    granularity?: 'block' | 'document';
    groupIds?: readonly string[];
  }>,
  proposer: AuthoredComparisonProposer
): AuthoredComparisonImportResult => {
  if (editor.read.view.isReadOnly()) {
    throw new Error('Cannot update a read-only editor view.');
  }
  if (isAuthoredPreview(editor)) {
    throw new Error('A preview view does not take this write.');
  }
  if (input.data !== undefined && !isMetaDataObject(input.data)) {
    throw new Error('Authored proposal data must be a plain JSON object.');
  }
  if (
    input.granularity !== undefined &&
    input.granularity !== 'block' &&
    input.granularity !== 'document'
  ) {
    throw new Error(
      'Authored comparison granularity must be "block" or "document".'
    );
  }
  const { comparison } = input;
  if (!validComparison(comparison)) {
    return { reason: 'comparison', status: 'invalid' };
  }
  const schema: EditorStateSchemaApi<V> = editor.read.schema;
  // A plan derived under a changed schema can fail and report `invalid`, so it
  // is derived only under the comparison's own schema and a mismatch reports
  // `stale`.
  const schemaCurrent = jsonEqual(schema.identity(), comparison.before.schema);
  const plan = schemaCurrent ? comparisonPlanOf(comparison, schema) : undefined;
  if (plan === null) {
    return { reason: 'comparison', status: 'invalid' };
  }
  const groups = new Map(comparison.changes.map((group) => [group.id, group]));
  const requested = input.groupIds ?? [...groups.keys()];
  if (
    new Set(requested).size !== requested.length ||
    requested.some((id) => !groups.has(id))
  ) {
    return { reason: 'selection', status: 'invalid' };
  }
  const selected = closeOverRequired([...groups.values()], requested);
  if ([...selected].some((id) => !groups.has(id))) {
    return { reason: 'comparison', status: 'invalid' };
  }
  const selectedIds = [...groups.keys()].filter((id) => selected.has(id));
  const all = selectedIds.length === groups.size;
  if (!all && comparison.diagnostics.some(({ code }) => code === 'ambiguous')) {
    return { reason: 'ambiguous-selection', status: 'blocked' };
  }
  if (selectedIds.length === 0 || comparison.change.empty) {
    return { ids: [], mappings: [], status: 'unchanged' };
  }
  if (!all && plan && !plan.partitioned) {
    return { reason: 'ambiguous-selection', status: 'blocked' };
  }

  if (!plan) {
    return { reason: 'schema', status: 'stale' };
  }
  const current = editor.read.value();
  const document = {
    children: current.children,
    ...(current.roots ? { roots: current.roots } : {}),
  };
  if (!jsonEqual(document, comparison.before.document)) {
    return { reason: 'document', status: 'stale' };
  }
  const envelopeFingerprint = detachComparisonEnvelope(current);
  if (envelopeFingerprint !== comparison.before.envelopeFingerprint) {
    return { reason: 'authored-frontier', status: 'stale' };
  }

  const ids = all ? 'all' : selected;
  let change: DocumentChange;
  let target: JsonEditorValue;
  try {
    schema.assertDocument(comparison.before.document);
    schema.assertDocument(comparison.after.document);
    change = plan.select(ids);
    target = change.apply(comparison.before.document);
    schema.assertDocument(target);
  } catch {
    return { reason: 'dependency', status: 'blocked' };
  }
  if (change.empty) {
    return { ids: [], mappings: [], status: 'unchanged' };
  }
  const authorId = proposer.authorId();
  if (authorId === null) {
    return { reason: 'actor', status: 'unavailable' };
  }
  const pending = proposer.pendingIds(authorId);

  if (input.granularity === 'block') {
    return proposeComparisonByBlock({
      all,
      authorId,
      change,
      comparison,
      current,
      data: input.data,
      editor,
      groups,
      pending,
      plan,
      proposer,
      schema,
      selectedIds,
    });
  }

  if (
    unitRestatesOwnChanges(
      editor,
      current,
      comparison.before.document,
      target,
      pending
    )
  ) {
    return { ids: [], mappings: [], status: 'unchanged' };
  }

  const compare = compareDecided(
    editor,
    current,
    comparison.before.document,
    target
  );
  const changeId = `comparison-import:${authorId}:${proposer.createChangeId()}`;
  const mappings = selectedIds.map((groupId) => ({ changeId, groupId }));
  const renew = (candidate: DocumentChange) =>
    renewInsertedIds(editor, comparison.before.document, candidate);
  const exact = () => renew(change);
  const wholeBase = () =>
    renew(
      DocumentChange.between(
        comparison.before.document,
        comparison.after.document
      )
    );
  const wholeBlocks = () => renew(plan.select(ids, 'blocks'));
  const wholeGrids = () =>
    wholeGridChange(editor, comparison.before.document, target, renew(change));
  const selectedMoves = selectedIds
    .flatMap((id) => groups.get(id)?.effects ?? [])
    .filter(
      (
        effect
      ): effect is Extract<
        ComparedChange['effects'][number],
        { kind: 'move'; unit: 'block' | 'inline' | 'row' }
      > =>
        effect.kind === 'move' &&
        (effect.unit === 'block' ||
          effect.unit === 'inline' ||
          effect.unit === 'row') &&
        effect.sourceRoot === null &&
        effect.targetRoot === null
    );
  const forms = all
    ? [exact, wholeBase, wholeBlocks, wholeGrids]
    : [exact, wholeBlocks, wholeGrids];
  const guard = (written: JsonEditorValue) => {
    const read = compare(written);
    const imported = (id: string) => id === changeId;

    if (!read.acceptGivesTarget(imported) || !read.rejectGivesLive(imported)) {
      throw unrepresentable(
        'The review marks cannot hold this comparison import.',
        'diverged'
      );
    }
  };
  let refusal: Readonly<{ value: unknown }> | null = null;

  if (selectedMoves.length === 1) {
    const [moveEffect] = selectedMoves;
    const trial: SpeculativeUpdate = { committed: false };

    try {
      getEditorRuntime(editor).update(
        (tx) => {
          registerEditorDraftGuard(editor, guard, 'recorded', 'transaction');
          tx.authored.propose(
            input.data !== undefined
              ? { changeId, data: input.data }
              : { changeId }
          );
          tx.nodes.move({
            at: [...moveEffect.sourcePath],
            to: [...moveEffect.targetPath],
          });
          const afterMove = tx.value();
          const afterMoveDoc = {
            children: afterMove.children,
            ...(afterMove.roots ? { roots: afterMove.roots } : {}),
          };
          const remainder = DocumentChange.between(afterMoveDoc, target);

          if (!remainder.empty) {
            tx.changes.apply(renewInsertedIds(editor, afterMoveDoc, remainder));
          }
        },
        { skipCorrections: true, speculative: trial }
      );
    } catch (error) {
      if (
        trial.committed ||
        editor.read.view.isReadOnly() ||
        isAuthoredPreview(editor)
      ) {
        throw error;
      }
    }
    if (trial.committed) {
      return { ids: [changeId], mappings, status: 'applied' };
    }
    if ('refusal' in trial) {
      if (isWritePolicyRefusal(trial.refusal)) {
        throwWritePolicyRefusal(trial.refusal);
      }
      refusal = { value: trial.refusal };
    }
  }

  const tried: unknown[] = [];

  for (const form of forms) {
    const write = form();
    if (!write) continue;
    const signature = changeSignature(write);
    if (tried.some((other) => jsonEqual(other, signature))) continue;
    tried.push(signature);
    const trial: SpeculativeUpdate = { committed: false };
    try {
      getEditorRuntime(editor).update(
        (tx) => {
          registerEditorDraftGuard(editor, guard, 'recorded', 'transaction');
          tx.authored.propose(
            input.data !== undefined
              ? { changeId, data: input.data }
              : { changeId }
          );
          tx.changes.apply(write);
        },
        { skipCorrections: true, speculative: trial }
      );
    } catch (error) {
      if (
        trial.committed ||
        editor.read.view.isReadOnly() ||
        isAuthoredPreview(editor)
      ) {
        throw error;
      }
      continue;
    }
    if (trial.committed) {
      return { ids: [changeId], mappings, status: 'applied' };
    }
    if ('refusal' in trial) {
      if (isWritePolicyRefusal(trial.refusal)) {
        throwWritePolicyRefusal(trial.refusal);
      }
      refusal = { value: trial.refusal };
    }
  }
  if (refusal) publishEditorRefusal(editor, refusal.value);

  return { reason: 'dependency', status: 'blocked' };
};

const proposeComparisonByBlock = <V extends Value>({
  all,
  authorId,
  change: fullChange,
  comparison,
  current,
  data,
  editor,
  groups,
  pending,
  plan,
  proposer,
  schema,
  selectedIds,
}: Readonly<{
  all: boolean;
  authorId: string;
  change: DocumentChange;
  comparison: Comparison<V>;
  current: JsonEditorValue;
  data?: EditorJsonObject;
  editor: Editor<V>;
  groups: ReadonlyMap<string, ComparedChange>;
  pending: ReadonlySet<string>;
  plan: ComparisonPlan;
  proposer: AuthoredComparisonProposer;
  schema: EditorStateSchemaApi<V>;
  selectedIds: readonly string[];
}>): AuthoredComparisonImportResult => {
  const before = comparison.before.document;
  const after = comparison.after.document;
  const docSchema: EditorStateSchemaApi<V> = schema;
  const compiled = getCompiledEditorSchema(editor);
  const beforeIndexOf = docIndexCache(before);
  const afterIndexOf = docIndexCache(after);
  const beforeAllHaveIds = comparisonElementIdCoverage(before) === 'all';
  const selectedGroups = selectedIds.map((id) => getDefined(groups.get(id)));
  const isAmbiguous = comparison.diagnostics.some(
    ({ code }) => code === 'ambiguous'
  );

  // Build atomic dependency components first so admission filtering runs
  // before siblings in a shared container merge into one top-level block unit.
  let components: ComparisonUnit[] = isAmbiguous
    ? [
        {
          groupIds: [...selectedIds],
          lifecycle: [...plan.lifecycle],
          windows: sortWindows(plan.windows),
        },
      ]
    : buildAtomicComponents(
        plan,
        before,
        after,
        beforeIndexOf,
        afterIndexOf,
        compiled,
        selectedGroups,
        all
      );

  if (components.length === 0) {
    return { ids: [], mappings: [], status: 'unchanged' };
  }

  let skippedByAdmission = false;
  let admissionRefusal: Readonly<{ value: unknown }> | null = null;
  const hasAdmission = hasEditorAdmissionChecks(editor);

  if (hasAdmission) {
    const fullProbe = probeCandidateAdmission(editor, fullChange, proposer);

    if (!fullProbe.admitted) {
      const admittedComponents: ComparisonUnit[] = [];

      for (const component of components) {
        let compChange: DocumentChange;

        try {
          compChange = buildUnitChange(
            before,
            beforeIndexOf,
            compiled,
            beforeAllHaveIds,
            component.windows,
            component.lifecycle,
            'sections'
          );
        } catch {
          admittedComponents.push(component);
          continue;
        }
        if (compChange.empty) continue;

        const probe = probeCandidateAdmission(editor, compChange, proposer);

        if (probe.admitted) {
          admittedComponents.push(component);
          continue;
        }
        if ('refusal' in probe) {
          if (!isAuthoredRefusal(probe.refusal)) {
            skippedByAdmission = true;
            admissionRefusal = { value: probe.refusal };
            continue;
          }
          // When an authored veto fires before admission on a non-writable
          // block (such as a locked code block), skip it to preserve the lock.
          if (
            componentTouchesNonWritable(
              editor,
              before,
              beforeIndexOf,
              component
            )
          ) {
            skippedByAdmission = true;
            admissionRefusal = { value: probe.refusal };
            continue;
          }
        }
        admittedComponents.push(component);
      }

      if (admittedComponents.length === 0) {
        const refusalToPublish =
          admissionRefusal?.value ??
          ('refusal' in fullProbe ? fullProbe.refusal : undefined);

        if (refusalToPublish !== undefined) {
          publishEditorRefusal(editor, refusalToPublish);
        }

        return { reason: 'dependency', status: 'blocked' };
      }

      components = admittedComponents;
    }
  }

  const blockBlocksByRoot = new Map<
    string | null,
    readonly TopLevelBlockSpan[]
  >();
  const getBeforeBlocks = (root: string | null) => {
    let list = blockBlocksByRoot.get(root);

    if (!list) {
      list = topLevelBlocksOf(before, root, beforeIndexOf);
      blockBlocksByRoot.set(root, list);
    }

    return list;
  };
  const { find, join } = disjointSets(components.length);
  const blockOwner = new Map<string, number>();

  for (let i = 0; i < components.length; i += 1) {
    for (const window of components[i].windows) {
      if (
        window.root !== null &&
        !Object.hasOwn(before.roots ?? {}, window.root)
      ) {
        continue;
      }
      const blocks = getBeforeBlocks(window.root);
      const { from, to } = window.before;

      for (const block of blocks) {
        const overlaps =
          from < to
            ? block.from < to && from < block.to
            : block.from < from && from < block.to;

        if (!overlaps) continue;
        const key = `${window.root === null ? '\u0000' : window.root}:${block.index}`;
        const existing = blockOwner.get(key);

        if (existing === undefined) {
          blockOwner.set(key, i);
        } else {
          join(existing, i);
        }
      }
    }
  }

  const mergedByRoot = new Map<number, ComparisonUnit[]>();

  for (let i = 0; i < components.length; i += 1) {
    const root = find(i);
    const list = mergedByRoot.get(root) ?? [];

    list.push(components[i]);
    mergedByRoot.set(root, list);
  }
  let units = [...mergedByRoot.values()].map((list) =>
    list.length === 1 ? list[0] : mergeUnits(list)
  );

  units = pairRewriteGaps(
    units,
    before,
    after,
    beforeIndexOf,
    afterIndexOf,
    compiled,
    beforeAllHaveIds,
    schema
  );

  let skippedByRestatement = false;

  if (pending.size > 0) {
    const kept: ComparisonUnit[] = [];

    for (const unit of units) {
      try {
        const unitChange = buildUnitChange(
          before,
          beforeIndexOf,
          compiled,
          beforeAllHaveIds,
          unit.windows,
          unit.lifecycle,
          'sections'
        );

        if (unitChange.empty) continue;
        const unitTarget = unitChange.apply(before);

        if (
          unitRestatesOwnChanges(editor, current, before, unitTarget, pending)
        ) {
          skippedByRestatement = true;
          continue;
        }
      } catch {
        // Keep unit so schema/fallback handling decides cleanly.
      }
      kept.push(unit);
    }

    if (kept.length === 0) {
      return { ids: [], mappings: [], status: 'unchanged' };
    }
    units = kept;
  }

  units = enforceMixedDecisionSchemaValidity(
    editor,
    units,
    before,
    beforeIndexOf,
    compiled,
    beforeAllHaveIds,
    schema
  );

  units = orderUnitsTopologically(units);

  const originalBeforeIds = collectDocumentElementIds(before);
  const selectedOrder = new Map(selectedIds.map((id, index) => [id, index]));

  type ActiveUnit = {
    changeId: string;
    formIndex: number;
    forms: Array<() => DocumentChange | null>;
    triedSignatures: unknown[];
    unit: ComparisonUnit;
  };

  const buildUnitForms = (
    unit: ComparisonUnit,
    allowWholeBase: boolean
  ): Array<() => DocumentChange | null> => {
    const exact = () =>
      buildUnitChange(
        before,
        beforeIndexOf,
        compiled,
        beforeAllHaveIds,
        unit.windows,
        unit.lifecycle,
        'sections'
      );
    const wholeBase = () => DocumentChange.between(before, after);
    const wholeBlocks = () =>
      buildUnitChange(
        before,
        beforeIndexOf,
        compiled,
        beforeAllHaveIds,
        unit.windows,
        unit.lifecycle,
        'blocks'
      );
    const wholeGrids = () => {
      const baseChange = exact();
      const unitTarget = baseChange.apply(before);

      return wholeGridChange(editor, before, unitTarget, baseChange);
    };

    return allowWholeBase
      ? [exact, wholeBase, wholeBlocks, wholeGrids]
      : [exact, wholeBlocks, wholeGrids];
  };

  let activeUnits: ActiveUnit[] = units.map((unit) => ({
    changeId: `comparison-import:${authorId}:${proposer.createChangeId()}`,
    formIndex: 0,
    forms: buildUnitForms(
      unit,
      units.length === 1 && all && !skippedByAdmission && !skippedByRestatement
    ),
    triedSignatures: [],
    unit,
  }));

  const advanceUnitForm = (entry: ActiveUnit): boolean => {
    for (let next = entry.formIndex + 1; next < entry.forms.length; next += 1) {
      const candidate = entry.forms[next]();

      if (!candidate) continue;
      const signature = changeSignature(candidate);

      if (entry.triedSignatures.some((other) => jsonEqual(other, signature))) {
        continue;
      }
      if (hasAdmission) {
        const probe = probeCandidateAdmission(editor, candidate, proposer);

        if (!probe.admitted) {
          if ('refusal' in probe && !isAuthoredRefusal(probe.refusal)) {
            admissionRefusal = { value: probe.refusal };
          }
          continue;
        }
      }
      entry.formIndex = next;

      return true;
    }

    return false;
  };

  const owner = getEditorRuntimeOwner(editor);
  let lastRefusal: Readonly<{ value: unknown }> | null = admissionRefusal;

  while (activeUnits.length > 0) {
    const combinedWindows = sortWindows(
      activeUnits.flatMap((entry) => entry.unit.windows)
    );
    const combinedLifecycle = activeUnits.flatMap(
      (entry) => entry.unit.lifecycle
    );
    let combinedChange: DocumentChange;
    let effectiveTarget: JsonEditorValue;

    try {
      combinedChange = buildUnitChange(
        before,
        beforeIndexOf,
        compiled,
        beforeAllHaveIds,
        combinedWindows,
        combinedLifecycle,
        'sections'
      );
      effectiveTarget = combinedChange.apply(before);
      docSchema.assertDocument(effectiveTarget);
    } catch {
      return { reason: 'dependency', status: 'blocked' };
    }

    if (combinedChange.empty) {
      return { ids: [], mappings: [], status: 'unchanged' };
    }

    if (
      unitRestatesOwnChanges(editor, current, before, effectiveTarget, pending)
    ) {
      return { ids: [], mappings: [], status: 'unchanged' };
    }

    const activeCandidates: DocumentChange[] = [];
    let missingCandidate = false;

    for (const entry of activeUnits) {
      const candidate = entry.forms[entry.formIndex]();

      if (!candidate) {
        missingCandidate = true;
        break;
      }
      const signature = changeSignature(candidate);

      if (!entry.triedSignatures.some((other) => jsonEqual(other, signature))) {
        entry.triedSignatures.push(signature);
      }
      activeCandidates.push(candidate);
    }
    if (missingCandidate) break;

    const batchAt = proposer.now();
    const usedIds = new Set(originalBeforeIds);
    const idPool: InsertedIdPool = {
      beforeIds: originalBeforeIds,
      usedIds,
    };
    const emittedIdSet = new Set(activeUnits.map((entry) => entry.changeId));
    const compare = compareDecided(editor, current, before, effectiveTarget);
    let failedUnitIndex = -1;
    let guardDiverged = false;
    const finalGuard = (written: JsonEditorValue) => {
      const read = compare(written);
      const imported = (id: string) => emittedIdSet.has(id);

      if (
        !read.acceptGivesTarget(imported) ||
        !read.rejectGivesLive(imported)
      ) {
        guardDiverged = true;
        throw unrepresentable(
          'The review marks cannot hold this comparison import.',
          'diverged'
        );
      }
    };
    const trial: SpeculativeUpdate = { committed: false };

    try {
      getEditorRuntime(editor).update(
        (tx) => {
          registerEditorDraftGuard(
            editor,
            finalGuard,
            'recorded',
            'transaction'
          );
          const update = getActiveEditorUpdateId(owner);

          if (!update) {
            throw new Error('Authored proposals require an active update.');
          }

          for (let k = 0; k < activeUnits.length; k += 1) {
            failedUnitIndex = k;
            const entry = activeUnits[k];
            const accContentChange =
              k === 0 ? null : getActiveDraftChange(owner);
            const accValue = tx.value() as JsonEditorValue;
            const rebased = rebaseDisjointChange(
              activeCandidates[k],
              accContentChange,
              before,
              beforeIndexOf,
              accValue,
              compiled,
              beforeAllHaveIds,
              entry.formIndex === 0
            );

            if (!rebased) {
              throw unrepresentable(
                'The review marks cannot hold this comparison import.',
                'diverged'
              );
            }
            const renewed = renewInsertedIds(
              editor,
              accValue,
              rebased,
              undefined,
              idPool
            );

            proposer.setBatchUnit(update, {
              at: batchAt,
              changeId: entry.changeId,
              ...(data !== undefined ? { data } : {}),
              deferMetaSweep: k < activeUnits.length - 1,
            });
            tx.changes.apply(renewed);
            runEditorDocumentRecorder(owner);
          }
          failedUnitIndex = -1;
        },
        { skipCorrections: true, speculative: trial }
      );
    } catch (error) {
      if (
        trial.committed ||
        editor.read.view.isReadOnly() ||
        isAuthoredPreview(editor)
      ) {
        throw error;
      }
      if (
        failedUnitIndex >= 0 &&
        advanceUnitForm(activeUnits[failedUnitIndex])
      ) {
        continue;
      }
      break;
    }

    if (trial.committed) {
      const mappingList: Array<
        Readonly<{ changeId: string; groupId: string }>
      > = [];

      for (const entry of activeUnits) {
        for (const groupId of entry.unit.groupIds) {
          mappingList.push({ changeId: entry.changeId, groupId });
        }
      }
      mappingList.sort(
        (a, b) =>
          (selectedOrder.get(a.groupId) ?? Number.MAX_SAFE_INTEGER) -
          (selectedOrder.get(b.groupId) ?? Number.MAX_SAFE_INTEGER)
      );

      return {
        ids: activeUnits.map((entry) => entry.changeId),
        mappings: mappingList,
        status: 'applied',
      };
    }

    if ('refusal' in trial) {
      if (isWritePolicyRefusal(trial.refusal)) {
        throwWritePolicyRefusal(trial.refusal);
      }
      lastRefusal = { value: trial.refusal };
    }

    // Unit threw an authored refusal during recording: try its next fallback form.
    if (failedUnitIndex >= 0) {
      if (advanceUnitForm(activeUnits[failedUnitIndex])) continue;
      break;
    }

    // Final whole-document guard diverged: pinpoint diverging unit(s) on `before`
    // and advance their candidate form.
    if (guardDiverged) {
      let advancedAny = false;

      for (let k = 0; k < activeUnits.length; k += 1) {
        const candidate = activeCandidates[k];
        const unitTarget = candidate.apply(before);
        const unitCompare = compareDecided(editor, current, before, unitTarget);
        let unitDiverged = false;

        getEditorRuntime(editor).can(
          (tx) => {
            registerEditorDraftGuard(
              editor,
              (written) => {
                const read = unitCompare(written);
                const own = (id: string) => id === '__dry_run_change__';

                if (
                  !read.acceptGivesTarget(own) ||
                  !read.rejectGivesLive(own)
                ) {
                  unitDiverged = true;
                  throw unrepresentable('Unit diverged.', 'diverged');
                }
              },
              'recorded',
              'transaction'
            );
            const update = getActiveEditorUpdateId(owner);

            if (update) {
              proposer.setBatchUnit(update, {
                at: 0,
                changeId: '__dry_run_change__',
                deferMetaSweep: false,
              });
            }
            tx.changes.apply(candidate);

            return true;
          },
          { skipCorrections: true }
        );

        if (unitDiverged && advanceUnitForm(activeUnits[k])) {
          advancedAny = true;
        }
      }

      if (advancedAny) continue;
      // If no single unit diverged alone, try advancing any unit with a remaining form.
      if (activeUnits.some((entry) => advanceUnitForm(entry))) continue;
      break;
    }

    // Final admission check refused (for example a fallback form expanded onto
    // a locked sibling): drop admission-refused units and retry if any remain.
    if (
      hasAdmission &&
      'refusal' in trial &&
      !isAuthoredRefusal(trial.refusal)
    ) {
      const surviving: ActiveUnit[] = [];

      for (let k = 0; k < activeUnits.length; k += 1) {
        const probe = probeCandidateAdmission(
          editor,
          activeCandidates[k],
          proposer
        );

        if (probe.admitted) {
          surviving.push(activeUnits[k]);
        } else if ('refusal' in probe && !isAuthoredRefusal(probe.refusal)) {
          lastRefusal = { value: probe.refusal };
        } else {
          surviving.push(activeUnits[k]);
        }
      }
      if (surviving.length > 0 && surviving.length < activeUnits.length) {
        const revalidated = orderUnitsTopologically(
          enforceMixedDecisionSchemaValidity(
            editor,
            surviving.map((entry) => entry.unit),
            before,
            beforeIndexOf,
            compiled,
            beforeAllHaveIds,
            schema
          )
        );

        activeUnits = revalidated.map((unit) => ({
          changeId: `comparison-import:${authorId}:${proposer.createChangeId()}`,
          formIndex: 0,
          forms: buildUnitForms(unit, false),
          triedSignatures: [],
          unit,
        }));
        continue;
      }
    }

    break;
  }

  if (lastRefusal) publishEditorRefusal(editor, lastRefusal.value);

  return { reason: 'dependency', status: 'blocked' };
};

const pushRootSection = (
  sections: number[],
  data: SectionData[],
  length: number,
  inserted: number,
  value: SectionData
) => {
  if (length === 0 && inserted === -1) return;
  if (inserted === -1 && sections.length >= 2 && sections.at(-1) === -1) {
    sections[sections.length - 2] += length;

    return;
  }
  sections.push(length, inserted);
  data.push(value);
};

const wholeGridChange = <V extends Value>(
  editor: Editor<V>,
  before: JsonEditorValue,
  target: JsonEditorValue,
  baseChange: DocumentChange
): DocumentChange | null => {
  const compiled = getCompiledEditorSchema(editor);
  let hasGrid = false;

  for (const element of compiled.elements.byType.values()) {
    if (element.structure?.kind === 'grid') {
      hasGrid = true;
      break;
    }
  }
  if (!hasGrid) return null;

  const gridRoles = gridRolesOf(compiled);
  const bound = isUnboundV4DocumentChange(baseChange)
    ? bindV4DocumentChange(baseChange, before)
    : baseChange;
  const usedIds = new Set<string>();
  const collectUsedIds = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (isElementNode(node)) {
        if (typeof node.id === 'string') usedIds.add(node.id);
        collectUsedIds(node.children);
      }
    }
  };

  if (compiled.reservedElementId) {
    collectUsedIds(before.children);
    for (const nodes of Object.values(before.roots ?? {})) {
      collectUsedIds(nodes);
    }
    collectUsedIds(target.children);
    for (const nodes of Object.values(target.roots ?? {})) {
      collectUsedIds(nodes);
    }
  }
  const mintUnusedId = (): string => {
    let id = compiled.elementIdMint.next();

    while (usedIds.has(id)) id = compiled.elementIdMint.next();
    usedIds.add(id);

    return id;
  };
  const freshIds = (node: JsonNode): JsonNode => {
    if (!isElementNode(node)) return node;

    return {
      ...node,
      ...(compiled.reservedElementId ? { id: mintUnusedId() } : {}),
      children: node.children.map(freshIds),
    };
  };
  const nextRoots = new Map<string, RootChange>();
  let changed = false;

  for (const [root, rootChange] of getInternalDocumentChangeEntries(bound)) {
    if (rootChange.empty) {
      nextRoots.set(root, rootChange);
      continue;
    }

    const beforeIndex = DocumentIndex.fromValue(valueRoot(before, root));
    const targetIndex = DocumentIndex.fromValue(valueRoot(target, root));
    const touches = elementTouches(rootChange, beforeIndex, targetIndex, {
      cutEnclosed: false,
    });
    const gridsByFrom = new Map<
      number,
      Readonly<{ after: IndexedNodeRange; before: IndexedNodeRange }>
    >();

    for (const { at, props, propsAfter, touch } of touches) {
      if (
        touch === 'content' ||
        (!gridRoles.isPart(props) &&
          !(propsAfter && gridRoles.isPart(propsAfter)))
      ) {
        continue;
      }

      const started = beforeIndex.nodeStartingAt(at);
      const enclosing = [
        ...beforeIndex.openContextAt(at),
        ...(started ? [started] : []),
      ].find(
        (entry) =>
          entry.kind === 'element' &&
          entry.from <= at &&
          at < entry.to &&
          gridRoles.roleOf(beforeIndex.node(entry.path)) === 'grid'
      );

      if (!enclosing || gridsByFrom.has(enclosing.from)) continue;

      const afterOpen = rootChange.mapPos(enclosing.from, 1, 'after');
      const afterClose = rootChange.mapPos(enclosing.contentTo, 1, 'after');
      const paired =
        afterOpen === null ? undefined : targetIndex.nodeStartingAt(afterOpen);

      if (
        paired?.kind === 'element' &&
        paired.from === afterOpen &&
        paired.contentTo === afterClose &&
        gridRoles.roleOf(targetIndex.node(paired.path)) === 'grid'
      ) {
        gridsByFrom.set(enclosing.from, { after: paired, before: enclosing });
      }
    }

    const outerSpans: Array<
      Readonly<{ after: IndexedNodeRange; before: IndexedNodeRange }>
    > = [];

    for (const span of [...gridsByFrom.values()].sort(
      (left, right) => left.before.from - right.before.from
    )) {
      const prev = outerSpans.at(-1);

      if (prev && span.before.from < prev.before.to) continue;

      let clean = true;
      let pos = 0;

      for (let i = 0; i < rootChange.sections.length; i += 2) {
        const length = rootChange.sections[i];
        const inserted = rootChange.sections[i + 1];
        const end = pos + length;

        if (
          inserted !== -1 &&
          ((pos < span.before.from && span.before.from < end) ||
            (pos < span.before.to && span.before.to < end))
        ) {
          clean = false;
          break;
        }
        pos = end;
      }
      if (clean) outerSpans.push(span);
    }

    if (outerSpans.length === 0) {
      nextRoots.set(root, rootChange);
      continue;
    }

    changed = true;
    const nextSections: number[] = [];
    const nextData: SectionData[] = [];
    let spanIndex = 0;
    let skipUntil = 0;
    let pos = 0;

    for (let i = 0; i < rootChange.sections.length; i += 2) {
      let length = rootChange.sections[i];
      const inserted = rootChange.sections[i + 1];
      const value = rootChange.data[i >> 1];

      if (length === 0) {
        if (pos >= skipUntil) {
          pushRootSection(nextSections, nextData, 0, inserted, value);
        }
        continue;
      }

      while (length > 0) {
        if (pos < skipUntil) {
          const skip = Math.min(length, skipUntil - pos);

          pos += skip;
          length -= skip;
          continue;
        }

        const span = outerSpans[spanIndex];

        if (!span || pos + length <= span.before.from) {
          pushRootSection(nextSections, nextData, length, inserted, value);
          pos += length;
          length = 0;
          break;
        }
        if (pos < span.before.from) {
          const head = span.before.from - pos;

          pushRootSection(nextSections, nextData, head, -1, null);
          pos += head;
          length -= head;
          continue;
        }

        const slice = PreparedTokenSlice.fromNodes([
          freshIds(targetIndex.node(span.after.path)),
        ]);

        pushRootSection(
          nextSections,
          nextData,
          span.before.to - span.before.from,
          slice.length,
          slice
        );
        skipUntil = span.before.to;
        spanIndex += 1;
      }
    }

    nextRoots.set(root, RootChange.fromSections(nextSections, nextData));
  }

  if (!changed) return null;

  const next = createInternalDocumentChange(nextRoots, {
    createRoots: bound.createRoots,
    deleteRoots: bound.deleteRoots,
    records: getInternalDocumentChangeRecords(bound),
  });

  const v4Options = { isSetValued: schemaSetValuedResolver(compiled) };

  return withDocumentChangeV4(next, {
    after: next.apply(before),
    before,
    isSetValued: v4Options.isSetValued,
    kind: 'snapshot',
  });
};

const changesMarkedIn = (value: JsonEditorValue, facts: ReviewFacts) => {
  const ids = new Set<string>();
  const visit = (node: JsonNode) => {
    for (const member of readMembers(node)) {
      if ('change' in member) {
        ids.add(member.change);
      } else if (member.kind === 'in') {
        for (const { change } of membersOf(facts, member.ctx)) ids.add(change);
      }
    }
    node.children?.forEach(visit);
  };

  value.children.forEach(visit);
  for (const nodes of Object.values(value.roots ?? {})) nodes.forEach(visit);

  return ids;
};

const readsAlone = (node: JsonNode, schema: CompiledEditorSchema): boolean =>
  !(AUTHORED_MARKS_KEY in node) &&
  ownedRootsOf(schema, node).length === 0 &&
  (node.children?.every((child) => readsAlone(child, schema)) ?? true);

const positions = (nodes: readonly JsonNode[]) => {
  const at = new Map<JsonNode, number>();
  const repeated = new Set<JsonNode>();

  nodes.forEach((node, index) => {
    if (at.has(node)) repeated.add(node);
    at.set(node, index);
  });
  for (const node of repeated) at.delete(node);

  return at;
};

const keepsNeighbors = (
  nodes: readonly JsonNode[],
  at: ReadonlyMap<JsonNode, number>,
  index: number
) => {
  const middle = at.get(nodes[index]);

  return (
    middle !== undefined &&
    at.get(nodes[index - 1]) === middle - 1 &&
    at.get(nodes[index + 1]) === middle + 1
  );
};

const droppedQuietBlocks = (
  live: JsonEditorValue,
  copy: JsonEditorValue,
  written: JsonEditorValue,
  target: JsonEditorValue,
  mustKeep: number,
  schema: CompiledEditorSchema
) => {
  const liveAt = positions(live.children);
  const copyAt = positions(copy.children);
  const writtenAt = positions(written.children);
  const targetAt = positions(target.children);
  const quiet = live.children.map(
    (node, index) =>
      liveAt.has(node) &&
      copyAt.has(copy.children[index]) &&
      writtenAt.has(node) &&
      targetAt.has(copy.children[index]) &&
      readsAlone(node, schema)
  );
  const dropped = {
    live: new Set<number>(),
    target: new Set<number>(),
    written: new Set<number>(),
  };
  let keptQuiet = 0;

  live.children.forEach((node, index) => {
    if (
      keptQuiet >= mustKeep &&
      quiet[index - 1] &&
      quiet[index] &&
      quiet[index + 1] &&
      keepsNeighbors(live.children, writtenAt, index) &&
      keepsNeighbors(copy.children, targetAt, index)
    ) {
      dropped.live.add(index);
      dropped.written.add(getDefined(writtenAt.get(node)));
      dropped.target.add(getDefined(targetAt.get(copy.children[index])));
    } else if (quiet[index]) {
      keptQuiet += 1;
    }
  });

  return dropped;
};

const compareDecided = <V extends Value>(
  editor: Editor<V>,
  live: JsonEditorValue,
  copy: JsonEditorValue,
  target: JsonEditorValue
) => {
  const schema = authoredResolveSchemaOf(editor);
  const liveRecords = getValueRecords(live);
  const root = schema.content(null, 'main');
  const mustKeep =
    root?.max == null ? Math.max(root?.prefix ?? 0, root?.min ?? 0) : Infinity;
  const read = (
    value: JsonEditorValue,
    drop: ReadonlySet<number>,
    records: ReturnType<typeof getValueRecords>,
    outcome: (change: string) => 'accept' | 'keep' | 'reject'
  ) => {
    const { children, roots } = resolveAuthoredValue(
      withValueRecords(
        {
          ...value,
          children: value.children.filter((_node, index) => !drop.has(index)),
        },
        records
      ),
      outcome,
      schema
    ).value;

    return { children, roots: roots ?? {} };
  };
  const keep = () => 'keep' as const;

  return (written: JsonEditorValue) => {
    const dropped = droppedQuietBlocks(
      live,
      copy,
      written,
      target,
      mustKeep,
      schema.ownership
    );
    const decided = (
      mine: (change: string) => boolean,
      action: 'accept' | 'reject'
    ) =>
      read(written, dropped.written, getValueRecords(written), (change) =>
        mine(change) ? action : 'keep'
      );

    return {
      acceptGivesTarget: (mine: (change: string) => boolean) =>
        alike(
          decided(mine, 'accept'),
          read(target, dropped.target, liveRecords, keep)
        ),
      rejectGivesLive: (mine: (change: string) => boolean) =>
        jsonEqual(
          decided(mine, 'reject'),
          read(live, dropped.live, liveRecords, keep)
        ),
    };
  };
};
