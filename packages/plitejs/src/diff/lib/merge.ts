import type { EditorStateSchemaApi, Value } from '../..';
import {
  DocumentChange,
  withDocumentChangeV4,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import {
  isElementNode,
  type JsonElementNode,
  type JsonNode,
} from '../../core/change/tokens';
import { extractV4Between } from '../../core/change/v4/extract';
import {
  analyzeGridLayout,
  type GridSchemaSpec,
} from '../../core/change/v4/grid';
import { getCompiledEditorSchemaFromApi } from '../../core/editor-schema';
import { schemaSetValuedResolver } from '../../core/schema-compiler';
import { readSharedRoomHead } from '../../core/shared-room';
import { storedElementIdOf } from '../../core/stored-element-id';
import { snapshotEditorJsonValue } from '../../core/value-codec';
import { isEditor } from '../../editor/is-editor';
import { readNamedRootChildren } from '../../internal/root-location';
import { createComparisonIndex } from './comparison-index';
import {
  assertComparisonActive,
  type ComparisonDocument,
  comparisonElementIdCoverage,
  comparisonHash,
  createComparisonSnapshot,
  createPreparedDiff,
  detachComparisonDocument,
  detachComparisonEnvelope,
  type DiffTarget,
} from './comparison-internal';
import type {
  ComparisonSpan,
  MergeConflict,
  MergeConflictProperty,
  MergeConflictReason,
  MergeRegion,
  MergeResolution,
  MergeResult,
} from './comparison-types';
import {
  createMergeBudget,
  DEFAULT_MERGE_WORK_LIMIT,
  mergeTextChildren,
  MergeWorkLimitError,
  type TextMarkPolicy,
  type TextMarkPolicyEntry,
} from './merge-text';
import {
  buildElementNode,
  buildMergeRegion,
  closedSliceOf,
  collectAllElementIds,
  detectGridConflict,
  type ElementRecord,
  gridSpecFromSchemaApi,
  indexDocumentElements,
  mergeContainerChildOrder,
  mergeScalarProps,
  reconcileBranchDocument,
  spansByElementId,
} from './merge-tree';

type InternalConflict<V extends Value> = Readonly<{
  address: string;
  base: ReadonlyArray<MergeRegion<V>>;
  choices: ReadonlyArray<'both' | 'current' | 'custom' | 'incoming'>;
  current: ReadonlyArray<MergeRegion<V>>;
  id: string;
  incoming: ReadonlyArray<MergeRegion<V>>;
  previewElementIds: readonly string[];
  previewRoot: string | null;
  properties?: readonly MergeConflictProperty[];
  reason: MergeConflictReason;
}>;

const isClosedCustomSlice = (
  value: unknown
): value is Readonly<{
  content: readonly JsonNode[];
  openEnd: 0;
  openStart: 0;
}> => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;

  if (candidate.openStart !== 0 || candidate.openEnd !== 0) return false;
  if (!Array.isArray(candidate.content)) return false;

  try {
    snapshotEditorJsonValue(candidate.content, 'Merge custom resolution');

    return true;
  } catch {
    return false;
  }
};

const mintFreshIdsInNodes = (
  nodes: readonly JsonNode[],
  usedIds: Set<string>,
  prefix: string
): readonly JsonNode[] => {
  let next = 0;
  const draw = () => {
    while (usedIds.has(`${prefix}${next}`)) next += 1;
    const id = `${prefix}${next}`;

    usedIds.add(id);
    next += 1;

    return id;
  };
  const visit = (list: readonly JsonNode[]): readonly JsonNode[] =>
    list.map((node) => {
      if (!isElementNode(node)) return node;
      const children = visit(node.children);
      const id = storedElementIdOf(node);
      const nextId = id !== undefined && !usedIds.has(id) ? id : draw();

      usedIds.add(nextId);

      return Object.freeze({
        ...node,
        children,
        id: nextId,
      });
    });

  return visit(nodes);
};

const cloneNodeWithFreshIds = (
  node: JsonElementNode,
  usedIds: Set<string>,
  prefix: string
): JsonElementNode => {
  let next = 0;
  const draw = () => {
    while (usedIds.has(`${prefix}${next}`)) next += 1;
    const id = `${prefix}${next}`;

    usedIds.add(id);
    next += 1;

    return id;
  };
  const visit = (item: JsonNode): JsonNode => {
    if (!isElementNode(item)) return item;
    const id = draw();

    return Object.freeze({
      ...item,
      children: item.children.map(visit),
      id,
    });
  };

  return visit(node) as JsonElementNode;
};

const rootSpansOf = (
  doc: ComparisonDocument,
  root: string | null,
  spans: ReadonlyMap<string, ComparisonSpan>
): ComparisonSpan => {
  const nodes =
    root === null
      ? doc.children
      : (readNamedRootChildren(doc.roots, root) ?? []);
  let from = Number.POSITIVE_INFINITY;
  let to = 0;

  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const id = storedElementIdOf(node);
    const span = id ? spans.get(id) : undefined;

    if (span) {
      from = Math.min(from, span.from);
      to = Math.max(to, span.to);
    }
  }

  return Object.freeze({
    from: Number.isFinite(from) ? from : 0,
    root,
    to,
  });
};

const makeConflictId = (
  address: string,
  reason: MergeConflictReason,
  basePayload: unknown,
  currentPayload: unknown,
  incomingPayload: unknown
) =>
  `merge-conflict:${comparisonHash({
    address,
    basePayload,
    currentPayload,
    incomingPayload,
    reason,
  })}`;

const detectParentCycles = (
  parentMap: ReadonlyMap<string, string | null>
): ReadonlyArray<readonly string[]> => {
  const state = new Map<string, 0 | 1 | 2>();
  const cycles: string[][] = [];

  for (const id of [...parentMap.keys()].sort()) {
    if (state.get(id) === 2) continue;

    const trail: string[] = [];
    const trailPos = new Map<string, number>();
    let cursor: string | null | undefined = id;

    while (cursor && parentMap.has(cursor)) {
      const currentState = state.get(cursor) ?? 0;

      if (currentState === 2) break;
      if (currentState === 1) {
        const start = trailPos.get(cursor) ?? 0;

        cycles.push(trail.slice(start).sort());
        break;
      }
      state.set(cursor, 1);
      trailPos.set(cursor, trail.length);
      trail.push(cursor);
      cursor = parentMap.get(cursor);
    }

    for (const visited of trail) {
      state.set(visited, 2);
    }
  }

  const unique = new Map<string, readonly string[]>();

  for (const cycle of cycles) {
    unique.set(cycle.join(','), cycle);
  }

  return [...unique.values()];
};

const compileVerifiedChange = <V extends Value>(
  currentDoc: ComparisonDocument<V>,
  mergedDoc: ComparisonDocument<V>,
  schema: EditorStateSchemaApi<V>
): DocumentChange | null => {
  if (jsonEqual(currentDoc, mergedDoc)) return DocumentChange.empty;

  const baseChange = DocumentChange.between(currentDoc, mergedDoc);
  const compiled = getCompiledEditorSchemaFromApi(schema);
  const isSetValued = compiled ? schemaSetValuedResolver(compiled) : undefined;
  const steps = extractV4Between(currentDoc, mergedDoc, {
    ...(isSetValued ? { isSetValued } : {}),
  });
  const change =
    steps !== null
      ? withDocumentChangeV4(baseChange, {
          fromLoweredV4: true,
          kind: 'heuristic',
          steps: Object.freeze([...steps]),
        })
      : baseChange;

  if (
    !jsonEqual(change.apply(currentDoc), mergedDoc) ||
    !jsonEqual(change.invert(currentDoc).apply(mergedDoc), currentDoc)
  ) {
    return null;
  }

  return change;
};

const validateAllGridsInDoc = (
  doc: ComparisonDocument,
  gridSpec: GridSchemaSpec | null
): boolean => {
  if (!gridSpec) return true;

  const checkNodes = (nodes: readonly JsonNode[]): boolean => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.type === 'string' && gridSpec.grids.has(node.type)) {
        const layout = analyzeGridLayout(node, gridSpec);

        if (
          layout === 'overlap' ||
          layout.overflowClamps.length > 0 ||
          layout.rowCols.some((cols) => cols !== layout.colCount)
        ) {
          return false;
        }
      }
      if (!checkNodes(node.children)) return false;
    }

    return true;
  };

  if (!checkNodes(doc.children)) return false;
  if (doc.roots) {
    for (const key of Object.keys(doc.roots)) {
      if (!checkNodes(readNamedRootChildren(doc.roots, key) ?? [])) {
        return false;
      }
    }
  }

  return true;
};

/**
 * Pure stateless three-way document merge with identity-based alignment,
 * base-relative interval text merging, coupled conflict detection, and checked
 * `PreparedDiff` output ready for `applyDiff`.
 */
export async function merge<V extends Value>(
  input: Readonly<{
    base: unknown;
    current: unknown;
    editor?: DiffTarget<V>;
    incoming: unknown;
    resolutions?: ReadonlyArray<MergeResolution<V>>;
    schema: EditorStateSchemaApi<V>;
    signal?: AbortSignal;
    workLimit?: number;
  }>
): Promise<MergeResult<V>> {
  const { signal } = input;
  const roomHead =
    input.editor && isEditor(input.editor)
      ? (readSharedRoomHead(input.editor) ?? undefined)
      : undefined;
  const schema: EditorStateSchemaApi<V> = input.schema;
  const budget = createMergeBudget(
    input.workLimit ?? DEFAULT_MERGE_WORK_LIMIT,
    signal
  );

  assertComparisonActive(signal);

  let baseDoc: ComparisonDocument<V>;
  let rawCurrentDoc: ComparisonDocument<V>;
  let rawIncomingDoc: ComparisonDocument<V>;
  let currentEnvelope: string | null;

  try {
    baseDoc = detachComparisonDocument(input.base, schema);
    rawCurrentDoc = detachComparisonDocument(input.current, schema);
    rawIncomingDoc = detachComparisonDocument(input.incoming, schema);
    currentEnvelope = detachComparisonEnvelope(input.current);
  } catch {
    return { kind: 'blocked', reason: 'schema' };
  }

  if (comparisonElementIdCoverage(baseDoc) !== 'all') {
    return { kind: 'blocked', reason: 'identity' };
  }

  const baseScan = collectAllElementIds(baseDoc);

  if (baseScan.duplicate) {
    return { kind: 'blocked', reason: 'identity' };
  }

  let currentDoc: ComparisonDocument<V>;
  let incomingDoc: ComparisonDocument<V>;

  try {
    const reconciledCurrent = await reconcileBranchDocument(
      baseDoc,
      rawCurrentDoc,
      baseScan.ids,
      new Set(),
      'cur-fill.',
      schema,
      signal
    );

    if (!reconciledCurrent) return { kind: 'blocked', reason: 'identity' };
    currentDoc = reconciledCurrent;

    const currentScan = collectAllElementIds(currentDoc);

    if (currentScan.duplicate) return { kind: 'blocked', reason: 'identity' };

    if (
      jsonEqual(rawCurrentDoc, rawIncomingDoc) ||
      jsonEqual(baseDoc, rawIncomingDoc)
    ) {
      if (input.resolutions && input.resolutions.length > 0) {
        return { kind: 'blocked', reason: 'resolution' };
      }

      const beforeSnapshot = createComparisonSnapshot(
        currentDoc,
        schema,
        currentEnvelope
      );

      return Object.freeze({
        diff: createPreparedDiff({
          after: currentDoc,
          before: beforeSnapshot,
          change: DocumentChange.empty,
        }),
        kind: 'ready' as const,
      });
    }

    const reconciledIncoming = await reconcileBranchDocument(
      baseDoc,
      rawIncomingDoc,
      baseScan.ids,
      currentScan.ids,
      'inc-fill.',
      schema,
      signal
    );

    if (!reconciledIncoming) return { kind: 'blocked', reason: 'identity' };
    incomingDoc = reconciledIncoming;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;

    return { kind: 'blocked', reason: 'work-limit' };
  }

  try {
    const gridSpec = gridSpecFromSchemaApi(schema, [
      baseDoc,
      currentDoc,
      incomingDoc,
    ]);
    const textMarkPolicies = new Map<string, TextMarkPolicyEntry>();
    const defaultTextMarkPolicy: TextMarkPolicyEntry = Object.freeze({
      exclusiveGroupIds: Object.freeze([] as string[]),
      expand: 'after',
    });
    const markPolicy: TextMarkPolicy = (key) => {
      const cached = textMarkPolicies.get(key);

      if (cached) return cached;
      const prop = schema.property({ key, placement: 'text' });
      const entry: TextMarkPolicyEntry = prop
        ? Object.freeze({
            exclusiveGroupIds: prop.exclusive,
            expand: prop.lifecycle.expand ?? 'after',
          })
        : defaultTextMarkPolicy;

      textMarkPolicies.set(key, entry);

      return entry;
    };

    const baseElems = indexDocumentElements(baseDoc, budget);
    const curElems = indexDocumentElements(currentDoc, budget);
    const incElems = indexDocumentElements(incomingDoc, budget);

    if (baseElems.duplicateId || curElems.duplicateId || incElems.duplicateId) {
      return { kind: 'blocked', reason: 'identity' };
    }

    const baseSpanMap = spansByElementId(
      createComparisonIndex(baseDoc, schema)
    );
    const curSpanMap = spansByElementId(
      createComparisonIndex(currentDoc, schema)
    );
    const incSpanMap = spansByElementId(
      createComparisonIndex(incomingDoc, schema)
    );

    const usedIds = new Set<string>([
      ...baseElems.allIds,
      ...curElems.allIds,
      ...incElems.allIds,
    ]);

    const resolutionMap = new Map<string, MergeResolution<V>>();

    if (input.resolutions) {
      for (const resolution of input.resolutions) {
        if (resolutionMap.has(resolution.conflictId)) {
          return { kind: 'blocked', reason: 'resolution' };
        }
        resolutionMap.set(resolution.conflictId, resolution);
      }
    }

    const detectedConflicts: Array<InternalConflict<V>> = [];
    const seenConflictIds = new Set<string>();

    const registerConflict = (
      conflict: InternalConflict<V>
    ): MergeResolution<V> | null => {
      if (!seenConflictIds.has(conflict.id)) {
        seenConflictIds.add(conflict.id);
        detectedConflicts.push(conflict);
      }

      return resolutionMap.get(conflict.id) ?? null;
    };

    const validateResolutions = (): boolean => {
      for (const [conflictId, resolution] of resolutionMap) {
        const conflict = detectedConflicts.find(({ id }) => id === conflictId);

        if (!conflict) return false;
        if (!conflict.choices.includes(resolution.choice)) return false;
        if (
          resolution.choice === 'custom' &&
          !isClosedCustomSlice(resolution.content)
        ) {
          return false;
        }
      }

      return true;
    };

    const runAssembly = (
      activeResolutions: ReadonlyMap<string, MergeResolution<V>>
    ): Readonly<{
      doc: ComparisonDocument<V>;
      unresolved: ReadonlyArray<InternalConflict<V>>;
    }> => {
      const unresolved: Array<InternalConflict<V>> = [];
      const localConflicts = new Map<string, InternalConflict<V>>();
      const resolveOrQueue = (
        conflict: InternalConflict<V>
      ): MergeResolution<V> | null => {
        if (!localConflicts.has(conflict.id)) {
          localConflicts.set(conflict.id, conflict);
          if (!seenConflictIds.has(conflict.id)) {
            seenConflictIds.add(conflict.id);
            detectedConflicts.push(conflict);
          }
        }
        const res = activeResolutions.get(conflict.id) ?? null;

        if (!res) unresolved.push(conflict);

        return res;
      };

      const elementFate = new Map<
        string,
        | { kind: 'delete' }
        | { kind: 'keep'; root: string | null; parentId: string | null }
        | {
            kind: 'replace';
            nodes: readonly JsonNode[];
            parentId: string | null;
            root: string | null;
          }
      >();
      const placementMap = new Map<string, string | null>();
      const survivingInPlace = new Map<string, Set<string>>();

      const containerKeyOf = (root: string | null, parentId: string | null) =>
        parentId ? `el:${parentId}` : `root:${root ?? ''}`;

      const addSurviving = (
        root: string | null,
        parentId: string | null,
        id: string
      ) => {
        const key = containerKeyOf(root, parentId);
        const set = survivingInPlace.get(key) ?? new Set<string>();

        set.add(id);
        survivingInPlace.set(key, set);
      };

      const subtreeChanged = (
        baseRec: ElementRecord,
        branchRec: ElementRecord
      ) =>
        !jsonEqual(baseRec.node, branchRec.node) ||
        baseRec.parentId !== branchRec.parentId ||
        baseRec.root !== branchRec.root;

      const sortedBaseIds = [...baseElems.elements.keys()].sort();

      for (const id of sortedBaseIds) {
        budget.consume();
        const bRec = baseElems.elements.get(id);

        if (!bRec) continue;
        const cRec = curElems.elements.get(id);
        const iRec = incElems.elements.get(id);

        if (!cRec && !iRec) {
          elementFate.set(id, { kind: 'delete' });
          continue;
        }

        if (!cRec && iRec) {
          if (!subtreeChanged(bRec, iRec)) {
            elementFate.set(id, { kind: 'delete' });
          } else {
            const conflictId = makeConflictId(
              `el:${id}`,
              'delete-edit',
              bRec.node,
              null,
              iRec.node
            );
            const res = resolveOrQueue({
              address: `el:${id}`,
              base: buildMergeRegion<V>(bRec, baseSpanMap, 'base'),
              choices: Object.freeze(['current', 'incoming', 'custom']),
              current: Object.freeze([]),
              id: conflictId,
              incoming: buildMergeRegion<V>(iRec, incSpanMap, 'incoming'),
              previewElementIds: [id],
              previewRoot: iRec.root,
              reason: 'delete-edit',
            });

            if (res?.choice === 'current') {
              elementFate.set(id, { kind: 'delete' });
            } else if (
              res?.choice === 'custom' &&
              isClosedCustomSlice(res.content)
            ) {
              elementFate.set(id, {
                kind: 'replace',
                nodes: mintFreshIdsInNodes(
                  res.content.content,
                  usedIds,
                  'inc-fill.'
                ),
                parentId: iRec.parentId,
                root: iRec.root,
              });
            } else {
              elementFate.set(id, {
                kind: 'keep',
                parentId: iRec.parentId,
                root: iRec.root,
              });
              placementMap.set(id, iRec.parentId);
              if (iRec.parentId === bRec.parentId && iRec.root === bRec.root) {
                addSurviving(bRec.root, bRec.parentId, id);
              }
            }
          }
          continue;
        }

        if (cRec && !iRec) {
          if (!subtreeChanged(bRec, cRec)) {
            elementFate.set(id, { kind: 'delete' });
          } else {
            const conflictId = makeConflictId(
              `el:${id}`,
              'delete-edit',
              bRec.node,
              cRec.node,
              null
            );
            const res = resolveOrQueue({
              address: `el:${id}`,
              base: buildMergeRegion<V>(bRec, baseSpanMap, 'base'),
              choices: Object.freeze(['current', 'incoming', 'custom']),
              current: buildMergeRegion<V>(cRec, curSpanMap, 'current'),
              id: conflictId,
              incoming: Object.freeze([]),
              previewElementIds: [id],
              previewRoot: cRec.root,
              reason: 'delete-edit',
            });

            if (res?.choice === 'incoming') {
              elementFate.set(id, { kind: 'delete' });
            } else if (
              res?.choice === 'custom' &&
              isClosedCustomSlice(res.content)
            ) {
              elementFate.set(id, {
                kind: 'replace',
                nodes: mintFreshIdsInNodes(
                  res.content.content,
                  usedIds,
                  'inc-fill.'
                ),
                parentId: cRec.parentId,
                root: cRec.root,
              });
            } else {
              elementFate.set(id, {
                kind: 'keep',
                parentId: cRec.parentId,
                root: cRec.root,
              });
              placementMap.set(id, cRec.parentId);
              if (cRec.parentId === bRec.parentId && cRec.root === bRec.root) {
                addSurviving(bRec.root, bRec.parentId, id);
              }
            }
          }
          continue;
        }

        if (!cRec || !iRec) continue;
        const cPresent = cRec;
        const iPresent = iRec;
        const cMovedContainer =
          cPresent.parentId !== bRec.parentId || cPresent.root !== bRec.root;
        const iMovedContainer =
          iPresent.parentId !== bRec.parentId || iPresent.root !== bRec.root;

        let targetRoot = bRec.root;
        let targetParent = bRec.parentId;

        if (cMovedContainer && iMovedContainer) {
          if (
            cPresent.parentId === iPresent.parentId &&
            cPresent.root === iPresent.root
          ) {
            targetRoot = cPresent.root;
            targetParent = cPresent.parentId;
          } else {
            const conflictId = makeConflictId(
              `place:${id}`,
              'placement',
              { parentId: bRec.parentId, root: bRec.root },
              { parentId: cPresent.parentId, root: cPresent.root },
              { parentId: iPresent.parentId, root: iPresent.root }
            );
            const res = resolveOrQueue({
              address: `place:${id}`,
              base: buildMergeRegion<V>(bRec, baseSpanMap, 'base'),
              choices: Object.freeze(['current', 'incoming']),
              current: buildMergeRegion<V>(cPresent, curSpanMap, 'current'),
              id: conflictId,
              incoming: buildMergeRegion<V>(iPresent, incSpanMap, 'incoming'),
              previewElementIds: [id],
              previewRoot: cPresent.root,
              reason: 'placement',
            });

            if (res?.choice === 'incoming') {
              targetRoot = iPresent.root;
              targetParent = iPresent.parentId;
            } else {
              targetRoot = cPresent.root;
              targetParent = cPresent.parentId;
            }
          }
        } else if (cMovedContainer) {
          targetRoot = cPresent.root;
          targetParent = cPresent.parentId;
        } else if (iMovedContainer) {
          targetRoot = iPresent.root;
          targetParent = iPresent.parentId;
        } else {
          addSurviving(bRec.root, bRec.parentId, id);
        }

        elementFate.set(id, {
          kind: 'keep',
          parentId: targetParent,
          root: targetRoot,
        });
        placementMap.set(id, targetParent);
      }

      for (const id of [...curElems.elements.keys()].sort()) {
        if (baseElems.elements.has(id)) continue;
        const cRec = curElems.elements.get(id);

        if (!cRec) continue;
        elementFate.set(id, {
          kind: 'keep',
          parentId: cRec.parentId,
          root: cRec.root,
        });
        placementMap.set(id, cRec.parentId);
      }

      for (const id of [...incElems.elements.keys()].sort()) {
        if (baseElems.elements.has(id) || curElems.elements.has(id)) continue;
        const iRec = incElems.elements.get(id);

        if (!iRec) continue;
        elementFate.set(id, {
          kind: 'keep',
          parentId: iRec.parentId,
          root: iRec.root,
        });
        placementMap.set(id, iRec.parentId);
      }

      const cycles = detectParentCycles(placementMap);

      for (const cycleIds of cycles) {
        const conflictId = makeConflictId(
          `cycle:${cycleIds.join(',')}`,
          'placement',
          cycleIds.map((id) => baseElems.elements.get(id)?.parentId ?? null),
          cycleIds.map((id) => curElems.elements.get(id)?.parentId ?? null),
          cycleIds.map((id) => incElems.elements.get(id)?.parentId ?? null)
        );
        const res = resolveOrQueue({
          address: `cycle:${cycleIds.join(',')}`,
          base: cycleIds.flatMap((id) =>
            buildMergeRegion<V>(baseElems.elements.get(id), baseSpanMap, 'base')
          ),
          choices: Object.freeze(['current', 'incoming']),
          current: cycleIds.flatMap((id) =>
            buildMergeRegion<V>(
              curElems.elements.get(id),
              curSpanMap,
              'current'
            )
          ),
          id: conflictId,
          incoming: cycleIds.flatMap((id) =>
            buildMergeRegion<V>(
              incElems.elements.get(id),
              incSpanMap,
              'incoming'
            )
          ),
          previewElementIds: cycleIds,
          previewRoot: curElems.elements.get(cycleIds[0])?.root ?? null,
          reason: 'placement',
        });

        for (const id of cycleIds) {
          const chosen =
            res?.choice === 'incoming'
              ? incElems.elements.get(id)
              : curElems.elements.get(id);

          if (chosen) {
            elementFate.set(id, {
              kind: 'keep',
              parentId: chosen.parentId,
              root: chosen.root,
            });
            placementMap.set(id, chosen.parentId);
          }
        }
      }

      const belongingByContainer = new Map<string, Set<string>>();

      for (const [id, fate] of elementFate) {
        if (fate.kind === 'delete') continue;
        if (fate.parentId !== null) {
          const parentFate = elementFate.get(fate.parentId);

          if (!parentFate || parentFate.kind === 'delete') continue;
        }
        const key = containerKeyOf(fate.root, fate.parentId);
        const set = belongingByContainer.get(key) ?? new Set<string>();

        set.add(id);
        belongingByContainer.set(key, set);
      }

      const mergeInlineNode = (
        baseNode: JsonElementNode,
        curNode: JsonElementNode,
        incNode: JsonElementNode
      ) => {
        if (jsonEqual(baseNode, curNode)) {
          return { kind: 'merged' as const, node: incNode };
        }
        if (jsonEqual(baseNode, incNode)) {
          return { kind: 'merged' as const, node: curNode };
        }
        if (jsonEqual(curNode, incNode)) {
          return { kind: 'merged' as const, node: curNode };
        }
        if (
          curNode.type !== baseNode.type &&
          incNode.type !== baseNode.type &&
          curNode.type !== incNode.type
        ) {
          return { kind: 'conflict' as const, reason: 'structure' as const };
        }

        const nextType =
          curNode.type !== baseNode.type ? curNode.type : incNode.type;
        const propResult = mergeScalarProps(baseNode, curNode, incNode);

        if (propResult.conflicts.length > 0) {
          return { kind: 'conflict' as const, reason: 'property' as const };
        }

        const textResult = mergeTextChildren(
          baseNode.children,
          curNode.children,
          incNode.children,
          budget,
          mergeInlineNode,
          markPolicy
        );

        if (textResult.kind === 'conflict') {
          return { kind: 'conflict' as const, reason: textResult.reason };
        }

        const id =
          storedElementIdOf(baseNode) ?? storedElementIdOf(curNode) ?? '';

        return {
          kind: 'merged' as const,
          node: buildElementNode(
            baseNode,
            nextType,
            id,
            propResult.merged,
            textResult.children
          ),
        };
      };

      const buildNodeById = (
        id: string,
        visiting: Set<string>
      ): readonly JsonNode[] => {
        if (visiting.has(id)) return [];
        const fate = elementFate.get(id);

        if (!fate || fate.kind === 'delete') return [];
        if (fate.kind === 'replace') return fate.nodes;

        visiting.add(id);
        try {
          const bRec = baseElems.elements.get(id);
          const cRec = curElems.elements.get(id);
          const iRec = incElems.elements.get(id);

          if (!bRec) {
            const branch = cRec ?? iRec;

            if (!branch) return [];
            if (branch.isTextBlock) return [branch.node];

            const key = containerKeyOf(fate.root, id);
            const belonging =
              belongingByContainer.get(key) ?? new Set<string>();
            const childNodes = branch.childElementIds
              .filter((childId) => belonging.has(childId))
              .flatMap((childId) => buildNodeById(childId, visiting));

            return [
              Object.freeze({
                ...branch.node,
                children: childNodes,
              }),
            ];
          }

          if (!cRec && iRec) return [iRec.node];
          if (cRec && !iRec) return [cRec.node];
          if (!cRec || !iRec) return [];

          const cur = cRec;
          const inc = iRec;

          if (
            cur.node.type !== bRec.node.type &&
            inc.node.type !== bRec.node.type &&
            cur.node.type !== inc.node.type
          ) {
            const conflictId = makeConflictId(
              `type:${id}`,
              'structure',
              bRec.node,
              cur.node,
              inc.node
            );
            const res = resolveOrQueue({
              address: `type:${id}`,
              base: buildMergeRegion<V>(bRec, baseSpanMap, 'base'),
              choices: Object.freeze(['current', 'incoming', 'custom']),
              current: buildMergeRegion<V>(cur, curSpanMap, 'current'),
              id: conflictId,
              incoming: buildMergeRegion<V>(inc, incSpanMap, 'incoming'),
              previewElementIds: [id],
              previewRoot: fate.root,
              reason: 'structure',
            });

            if (res?.choice === 'incoming') return [inc.node];
            if (res?.choice === 'custom' && isClosedCustomSlice(res.content)) {
              return mintFreshIdsInNodes(
                res.content.content,
                usedIds,
                'inc-fill.'
              );
            }

            return [cur.node];
          }

          const mergedType =
            cur.node.type !== bRec.node.type ? cur.node.type : inc.node.type;
          const propMerge = mergeScalarProps(bRec.node, cur.node, inc.node);
          const resolvedProps: Record<string, unknown> = {
            ...propMerge.merged,
          };

          if (propMerge.conflicts.length > 0) {
            const conflictId = makeConflictId(
              `prop:${id}`,
              'property',
              propMerge.conflicts.map(({ base, key }) => [key, base]),
              propMerge.conflicts.map(({ current, key }) => [key, current]),
              propMerge.conflicts.map(({ incoming, key }) => [key, incoming])
            );
            const res = resolveOrQueue({
              address: `prop:${id}`,
              base: buildMergeRegion<V>(bRec, baseSpanMap, 'base'),
              choices: Object.freeze(['current', 'incoming']),
              current: buildMergeRegion<V>(cur, curSpanMap, 'current'),
              id: conflictId,
              incoming: buildMergeRegion<V>(inc, incSpanMap, 'incoming'),
              previewElementIds: [id],
              previewRoot: fate.root,
              properties: Object.freeze(propMerge.conflicts),
              reason: 'property',
            });

            for (const prop of propMerge.conflicts) {
              const value =
                res?.choice === 'incoming' ? prop.incoming : prop.current;

              if (value === undefined) delete resolvedProps[prop.key];
              else resolvedProps[prop.key] = value;
            }
          }

          if (bRec.isTextBlock && cur.isTextBlock && inc.isTextBlock) {
            const textResult = mergeTextChildren(
              bRec.node.children,
              cur.node.children,
              inc.node.children,
              budget,
              mergeInlineNode,
              markPolicy
            );

            if (textResult.kind === 'merged') {
              return [
                buildElementNode(
                  bRec.node,
                  mergedType,
                  id,
                  resolvedProps,
                  textResult.children
                ),
              ];
            }

            const choices =
              textResult.reason === 'delete-edit'
                ? Object.freeze(['current', 'incoming', 'custom'] as const)
                : Object.freeze([
                    'current',
                    'incoming',
                    'both',
                    'custom',
                  ] as const);
            const conflictId = makeConflictId(
              `text:${id}`,
              textResult.reason,
              bRec.node.children,
              cur.node.children,
              inc.node.children
            );
            const res = resolveOrQueue({
              address: `text:${id}`,
              base: buildMergeRegion<V>(bRec, baseSpanMap, 'base'),
              choices,
              current: buildMergeRegion<V>(cur, curSpanMap, 'current'),
              id: conflictId,
              incoming: buildMergeRegion<V>(inc, incSpanMap, 'incoming'),
              previewElementIds: [id],
              previewRoot: fate.root,
              reason: textResult.reason,
            });

            if (res?.choice === 'incoming') {
              return [
                buildElementNode(
                  bRec.node,
                  mergedType,
                  id,
                  resolvedProps,
                  inc.node.children
                ),
              ];
            }
            if (res?.choice === 'both') {
              const first = buildElementNode(
                bRec.node,
                mergedType,
                id,
                resolvedProps,
                cur.node.children
              );
              const second = cloneNodeWithFreshIds(
                buildElementNode(
                  bRec.node,
                  mergedType,
                  id,
                  resolvedProps,
                  inc.node.children
                ),
                usedIds,
                'inc-fill.'
              );

              return [first, second];
            }
            if (res?.choice === 'custom' && isClosedCustomSlice(res.content)) {
              return mintFreshIdsInNodes(
                res.content.content,
                usedIds,
                'inc-fill.'
              );
            }

            return [
              buildElementNode(
                bRec.node,
                mergedType,
                id,
                resolvedProps,
                cur.node.children
              ),
            ];
          }

          const containerKey = containerKeyOf(fate.root, id);
          const belonging =
            belongingByContainer.get(containerKey) ?? new Set<string>();
          const surviving =
            survivingInPlace.get(containerKey) ?? new Set<string>();
          const orderResult = mergeContainerChildOrder(
            bRec.childElementIds,
            cur.childElementIds,
            inc.childElementIds,
            surviving,
            belonging,
            budget
          );

          let orderedIds: readonly string[];

          if (orderResult.conflict) {
            const conflictId = makeConflictId(
              `order:${id}`,
              'placement',
              bRec.childElementIds,
              cur.childElementIds,
              inc.childElementIds
            );
            const res = resolveOrQueue({
              address: `order:${id}`,
              base: orderResult.conflictingIds.flatMap((cid) =>
                buildMergeRegion<V>(
                  baseElems.elements.get(cid),
                  baseSpanMap,
                  'base'
                )
              ),
              choices: Object.freeze(['current', 'incoming']),
              current: orderResult.conflictingIds.flatMap((cid) =>
                buildMergeRegion<V>(
                  curElems.elements.get(cid),
                  curSpanMap,
                  'current'
                )
              ),
              id: conflictId,
              incoming: orderResult.conflictingIds.flatMap((cid) =>
                buildMergeRegion<V>(
                  incElems.elements.get(cid),
                  incSpanMap,
                  'incoming'
                )
              ),
              previewElementIds: orderResult.conflictingIds,
              previewRoot: fate.root,
              reason: 'placement',
            });

            if (res?.choice === 'incoming') {
              orderedIds = [
                ...inc.childElementIds.filter((cid) => belonging.has(cid)),
                ...[...belonging].filter(
                  (cid) => !inc.childElementIds.includes(cid)
                ),
              ];
            } else {
              orderedIds = orderResult.fallbackIds;
            }
          } else {
            orderedIds = orderResult.ids;
          }

          const mergedChildren = orderedIds.flatMap((childId) =>
            buildNodeById(childId, visiting)
          );
          const builtContainer = buildElementNode(
            bRec.node,
            mergedType,
            id,
            resolvedProps,
            mergedChildren
          );

          if (
            gridSpec &&
            typeof builtContainer.type === 'string' &&
            gridSpec.grids.has(builtContainer.type) &&
            detectGridConflict(
              bRec.node,
              cur.node,
              inc.node,
              builtContainer,
              gridSpec
            )
          ) {
            const conflictId = makeConflictId(
              `grid:${id}`,
              'structure',
              bRec.node,
              cur.node,
              inc.node
            );
            const res = resolveOrQueue({
              address: `grid:${id}`,
              base: buildMergeRegion<V>(bRec, baseSpanMap, 'base'),
              choices: Object.freeze(['current', 'incoming']),
              current: buildMergeRegion<V>(cur, curSpanMap, 'current'),
              id: conflictId,
              incoming: buildMergeRegion<V>(inc, incSpanMap, 'incoming'),
              previewElementIds: [id],
              previewRoot: fate.root,
              reason: 'structure',
            });

            return [res?.choice === 'incoming' ? inc.node : cur.node];
          }

          return [builtContainer];
        } finally {
          visiting.delete(id);
        }
      };

      const buildRootChildren = (root: string | null): readonly JsonNode[] => {
        const containerKey = containerKeyOf(root, null);
        const baseRootIds = baseElems.roots.get(root) ?? [];
        const curRootIds = curElems.roots.get(root) ?? [];
        const incRootIds = incElems.roots.get(root) ?? [];
        const belonging =
          belongingByContainer.get(containerKey) ?? new Set<string>();
        const surviving =
          survivingInPlace.get(containerKey) ?? new Set<string>();
        const orderResult = mergeContainerChildOrder(
          baseRootIds,
          curRootIds,
          incRootIds,
          surviving,
          belonging,
          budget
        );

        let orderedIds: readonly string[];

        if (orderResult.conflict) {
          const conflictId = makeConflictId(
            `order:${containerKey}`,
            'placement',
            baseRootIds,
            curRootIds,
            incRootIds
          );
          const res = resolveOrQueue({
            address: `order:${containerKey}`,
            base: orderResult.conflictingIds.flatMap((cid) =>
              buildMergeRegion<V>(
                baseElems.elements.get(cid),
                baseSpanMap,
                'base'
              )
            ),
            choices: Object.freeze(['current', 'incoming']),
            current: orderResult.conflictingIds.flatMap((cid) =>
              buildMergeRegion<V>(
                curElems.elements.get(cid),
                curSpanMap,
                'current'
              )
            ),
            id: conflictId,
            incoming: orderResult.conflictingIds.flatMap((cid) =>
              buildMergeRegion<V>(
                incElems.elements.get(cid),
                incSpanMap,
                'incoming'
              )
            ),
            previewElementIds: orderResult.conflictingIds,
            previewRoot: root,
            reason: 'placement',
          });

          if (res?.choice === 'incoming') {
            orderedIds = [
              ...incRootIds.filter((cid) => belonging.has(cid)),
              ...[...belonging].filter((cid) => !incRootIds.includes(cid)),
            ];
          } else {
            orderedIds = orderResult.fallbackIds;
          }
        } else {
          orderedIds = orderResult.ids;
        }

        const visiting = new Set<string>();

        return orderedIds.flatMap((id) => buildNodeById(id, visiting));
      };

      const primaryChildren = buildRootChildren(null) as V;
      const namedRootKeys = [
        ...new Set([
          ...Object.keys(baseDoc.roots ?? {}),
          ...Object.keys(currentDoc.roots ?? {}),
          ...Object.keys(incomingDoc.roots ?? {}),
        ]),
      ].sort();
      const mergedRoots: Record<string, V> = {};

      for (const rootKey of namedRootKeys) {
        const bNodes = readNamedRootChildren(baseDoc.roots, rootKey);
        const cNodes = readNamedRootChildren(currentDoc.roots, rootKey);
        const iNodes = readNamedRootChildren(incomingDoc.roots, rootKey);

        if (!bNodes) {
          if (cNodes && !iNodes) {
            mergedRoots[rootKey] = cNodes;
          } else if (!cNodes && iNodes) {
            mergedRoots[rootKey] = iNodes;
          } else if (cNodes && iNodes) {
            if (jsonEqual(cNodes, iNodes)) {
              mergedRoots[rootKey] = cNodes;
            } else {
              const conflictId = makeConflictId(
                `root:${rootKey}`,
                'root',
                null,
                cNodes,
                iNodes
              );
              const res = resolveOrQueue({
                address: `root:${rootKey}`,
                base: Object.freeze([]),
                choices: Object.freeze(['current', 'incoming', 'custom']),
                current: Object.freeze([
                  Object.freeze({
                    content: closedSliceOf<V>(cNodes),
                    placement: Object.freeze({
                      namespace: 'current' as const,
                      nextId: null,
                      parentId: null,
                      previousId: null,
                    }),
                    span: rootSpansOf(currentDoc, rootKey, curSpanMap),
                  }),
                ]),
                id: conflictId,
                incoming: Object.freeze([
                  Object.freeze({
                    content: closedSliceOf<V>(iNodes),
                    placement: Object.freeze({
                      namespace: 'incoming' as const,
                      nextId: null,
                      parentId: null,
                      previousId: null,
                    }),
                    span: rootSpansOf(incomingDoc, rootKey, incSpanMap),
                  }),
                ]),
                previewElementIds: [],
                previewRoot: rootKey,
                reason: 'root',
              });

              if (res?.choice === 'incoming') {
                mergedRoots[rootKey] = iNodes;
              } else if (
                res?.choice === 'custom' &&
                isClosedCustomSlice(res.content)
              ) {
                mergedRoots[rootKey] = mintFreshIdsInNodes(
                  res.content.content,
                  usedIds,
                  'inc-fill.'
                ) as V;
              } else {
                mergedRoots[rootKey] = cNodes;
              }
            }
          }
          continue;
        }

        if (!cNodes && !iNodes) continue;

        if (!cNodes && iNodes) {
          if (!jsonEqual(bNodes, iNodes)) {
            const conflictId = makeConflictId(
              `root:${rootKey}`,
              'root',
              bNodes,
              null,
              iNodes
            );
            const res = resolveOrQueue({
              address: `root:${rootKey}`,
              base: Object.freeze([
                Object.freeze({
                  content: closedSliceOf<V>(bNodes),
                  placement: Object.freeze({
                    namespace: 'base' as const,
                    nextId: null,
                    parentId: null,
                    previousId: null,
                  }),
                  span: rootSpansOf(baseDoc, rootKey, baseSpanMap),
                }),
              ]),
              choices: Object.freeze(['current', 'incoming']),
              current: Object.freeze([]),
              id: conflictId,
              incoming: Object.freeze([
                Object.freeze({
                  content: closedSliceOf<V>(iNodes),
                  placement: Object.freeze({
                    namespace: 'incoming' as const,
                    nextId: null,
                    parentId: null,
                    previousId: null,
                  }),
                  span: rootSpansOf(incomingDoc, rootKey, incSpanMap),
                }),
              ]),
              previewElementIds: [],
              previewRoot: rootKey,
              reason: 'root',
            });

            if (res?.choice !== 'current') {
              mergedRoots[rootKey] = iNodes;
            }
          }
          continue;
        }

        if (cNodes && !iNodes) {
          if (!jsonEqual(bNodes, cNodes)) {
            const conflictId = makeConflictId(
              `root:${rootKey}`,
              'root',
              bNodes,
              cNodes,
              null
            );
            const res = resolveOrQueue({
              address: `root:${rootKey}`,
              base: Object.freeze([
                Object.freeze({
                  content: closedSliceOf<V>(bNodes),
                  placement: Object.freeze({
                    namespace: 'base' as const,
                    nextId: null,
                    parentId: null,
                    previousId: null,
                  }),
                  span: rootSpansOf(baseDoc, rootKey, baseSpanMap),
                }),
              ]),
              choices: Object.freeze(['current', 'incoming']),
              current: Object.freeze([
                Object.freeze({
                  content: closedSliceOf<V>(cNodes),
                  placement: Object.freeze({
                    namespace: 'current' as const,
                    nextId: null,
                    parentId: null,
                    previousId: null,
                  }),
                  span: rootSpansOf(currentDoc, rootKey, curSpanMap),
                }),
              ]),
              id: conflictId,
              incoming: Object.freeze([]),
              previewElementIds: [],
              previewRoot: rootKey,
              reason: 'root',
            });

            if (res?.choice !== 'incoming') {
              mergedRoots[rootKey] = cNodes;
            }
          }
          continue;
        }

        const built = buildRootChildren(rootKey) as V;

        if (built.length > 0) mergedRoots[rootKey] = built;
      }

      const doc: ComparisonDocument<V> = Object.freeze({
        children: primaryChildren,
        ...(Object.keys(mergedRoots).length > 0
          ? { roots: Object.freeze(mergedRoots) }
          : {}),
      });

      return { doc, unresolved };
    };

    const firstPass = runAssembly(resolutionMap);

    let finalDoc = firstPass.doc;
    let remaining = [...firstPass.unresolved];

    const docIsSchemaValid = (candidate: ComparisonDocument<V>): boolean => {
      try {
        schema.assertDocument(candidate);

        return validateAllGridsInDoc(candidate, gridSpec);
      } catch {
        return false;
      }
    };

    if (remaining.length === 0 && !docIsSchemaValid(finalDoc)) {
      const schemaConflictId = makeConflictId(
        'schema:document',
        'schema',
        baseDoc,
        currentDoc,
        incomingDoc
      );
      const schemaConflict: InternalConflict<V> = {
        address: 'schema:document',
        base: Object.freeze([
          Object.freeze({
            content: closedSliceOf<V>(baseDoc.children),
            placement: Object.freeze({
              namespace: 'base' as const,
              nextId: null,
              parentId: null,
              previousId: null,
            }),
            span: rootSpansOf(baseDoc, null, baseSpanMap),
          }),
        ]),
        choices: Object.freeze(['current', 'incoming']),
        current: Object.freeze([
          Object.freeze({
            content: closedSliceOf<V>(currentDoc.children),
            placement: Object.freeze({
              namespace: 'current' as const,
              nextId: null,
              parentId: null,
              previousId: null,
            }),
            span: rootSpansOf(currentDoc, null, curSpanMap),
          }),
        ]),
        id: schemaConflictId,
        incoming: Object.freeze([
          Object.freeze({
            content: closedSliceOf<V>(incomingDoc.children),
            placement: Object.freeze({
              namespace: 'incoming' as const,
              nextId: null,
              parentId: null,
              previousId: null,
            }),
            span: rootSpansOf(incomingDoc, null, incSpanMap),
          }),
        ]),
        previewElementIds: [],
        previewRoot: null,
        reason: 'schema',
      };
      const schemaRes = registerConflict(schemaConflict);

      if (resolutionMap.size > 0 && !schemaRes) {
        if (detectedConflicts.length > 1) {
          return { kind: 'blocked', reason: 'resolution' };
        }
        remaining = [schemaConflict];
        finalDoc = currentDoc;
      } else if (schemaRes) {
        finalDoc = schemaRes.choice === 'incoming' ? incomingDoc : currentDoc;
      } else {
        remaining = [schemaConflict];
        finalDoc = currentDoc;
      }
    }

    if (!validateResolutions()) {
      return { kind: 'blocked', reason: 'resolution' };
    }

    if (remaining.length > 0) {
      const previewDoc = docIsSchemaValid(finalDoc) ? finalDoc : currentDoc;
      const previewSpanMap = spansByElementId(
        createComparisonIndex(previewDoc, schema)
      );
      const publicConflicts = remaining.map((conflict): MergeConflict<V> => {
        const spans = conflict.previewElementIds
          .map((id) => previewSpanMap.get(id))
          .filter((span): span is ComparisonSpan => span !== undefined);
        const previewSpans =
          spans.length > 0
            ? Object.freeze(spans)
            : Object.freeze([
                rootSpansOf(previewDoc, conflict.previewRoot, previewSpanMap),
              ]);

        return Object.freeze({
          base: conflict.base,
          choices: conflict.choices,
          current: conflict.current,
          id: conflict.id,
          incoming: conflict.incoming,
          ...(conflict.properties ? { properties: conflict.properties } : {}),
          previewSpans,
          reason: conflict.reason,
        });
      }) as [MergeConflict<V>, ...Array<MergeConflict<V>>];

      return Object.freeze({
        conflicts: Object.freeze(publicConflicts),
        kind: 'conflicts' as const,
        preview: previewDoc,
      });
    }

    if (!docIsSchemaValid(finalDoc)) {
      return { kind: 'blocked', reason: 'resolution' };
    }

    const change = compileVerifiedChange(currentDoc, finalDoc, schema);

    if (!change) {
      return { kind: 'blocked', reason: 'unsupported' };
    }

    const beforeSnapshot = createComparisonSnapshot(
      currentDoc,
      schema,
      currentEnvelope
    );
    const diff = createPreparedDiff({
      after: finalDoc,
      before: beforeSnapshot,
      change,
      ...(roomHead ? { roomHead } : {}),
    });

    return Object.freeze({ diff, kind: 'ready' as const });
  } catch (error) {
    if (error instanceof MergeWorkLimitError) {
      return { kind: 'blocked', reason: 'work-limit' };
    }
    if (error instanceof Error && error.name === 'AbortError') {
      throw error;
    }

    return { kind: 'blocked', reason: 'unsupported' };
  }
}
