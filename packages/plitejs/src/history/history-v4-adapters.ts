import {
  bindV4DocumentChange,
  createV4DocumentChange,
  type DocumentChange,
  getInternalDocumentChangeRecords,
  getV4Steps,
  hasAuthoritativeV4Source,
  rebaseDocumentChange,
  valueRootIndex,
} from '../core/change/document-change';
import { jsonEqual } from '../core/change/json';
import { visitRootNames } from '../core/change/lazy-root';
import type { DocumentSetPropertyResolver } from '../core/change/root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../core/change/tokens';
import { applyV4Steps } from '../core/change/v4/apply';
import { extractV4Between } from '../core/change/v4/extract';
import { mapV4Point } from '../core/change/v4/map-point';
import { rebaseV4Changes } from '../core/change/v4/rebase';
import type { V4Place, V4Step } from '../core/change/v4/types';
import { parseScopedElementId } from '../core/reserved-element-id';
import { withMappedTextSelection } from '../core/selection-helpers';
import { mapSelectionThroughChange } from '../core/selection-protocol';
import type { AnyEditor, EditorDocumentValue } from '../interfaces/editor';
import { SelectionApi, type Selection } from '../interfaces/selection';
import { readNamedRootChildren } from '../internal/root-location';
import type { HistoryReplaySchema } from './history-replay-schema';

type V4HistoryRebaseResult = Readonly<{
  a: DocumentChange;
  b: DocumentChange;
}>;

const collectElementIds = (
  nodes: readonly JsonNode[],
  into: Set<string>
): boolean => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (typeof node.id !== 'string' || node.id.length === 0) return false;
    into.add(node.id);
    if (!collectElementIds(node.children, into)) return false;
  }

  return true;
};

export const collectLiveElementIds = (
  value: JsonEditorValue
): Set<string> | null => {
  const ids = new Set<string>();

  if (!collectElementIds(value.children, ids)) return null;
  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      if (
        !collectElementIds(readNamedRootChildren(value.roots, root) ?? [], ids)
      ) {
        return null;
      }
    }
  }

  return ids;
};

const isAuthoredMarkKey = (key: string): boolean => key.startsWith('authored');

const isUserFormatStep = (step: V4Step): boolean => {
  if (step.op !== 'format_text') return false;
  if (step.set && Object.keys(step.set).some(isAuthoredMarkKey)) return false;
  if (step.unset && step.unset.some(isAuthoredMarkKey)) return false;
  if (step.add && Object.keys(step.add).some(isAuthoredMarkKey)) return false;
  if (step.remove && Object.keys(step.remove).some(isAuthoredMarkKey)) {
    return false;
  }

  return true;
};

export const isPureV4FormatChange = (
  base: JsonEditorValue,
  change: DocumentChange,
  after: JsonEditorValue,
  isSetValued: DocumentSetPropertyResolver,
  allowAuthored = false
): boolean => {
  if (change.empty) return false;

  let steps = getV4Steps(change);

  if (!steps) {
    try {
      steps = extractV4Between(base, after, { isSetValued });
    } catch {
      return false;
    }
  }

  return (
    steps.length > 0 &&
    steps.every((step) =>
      allowAuthored ? step.op === 'format_text' : isUserFormatStep(step)
    )
  );
};

export type V4FormatSplit<T extends JsonEditorValue = JsonEditorValue> =
  Readonly<{
    format: DocumentChange;
    formatInverse: DocumentChange;
    structure: DocumentChange;
    structureAfter: T;
  }>;

export const splitV4FormatTail = <T extends JsonEditorValue>(
  base: T,
  change: DocumentChange,
  after: T,
  isSetValued: DocumentSetPropertyResolver,
  allowExtract = false
): V4FormatSplit<T> | null => {
  const attached = getV4Steps(change);

  if (attached || (allowExtract && !change.empty)) {
    let steps: readonly V4Step[] | null = null;

    try {
      steps = attached ?? extractV4Between(base, after, { isSetValued });
    } catch {
      steps = null;
    }

    if (steps && steps.length > 0) {
      const structSteps: V4Step[] = [];
      const formatSteps: V4Step[] = [];
      let sawFormat = false;
      let interleaved = false;

      for (const step of steps) {
        if (isUserFormatStep(step)) {
          sawFormat = true;
          formatSteps.push(step);
        } else {
          if (sawFormat) interleaved = true;
          structSteps.push(step);
        }
      }

      if (formatSteps.length > 0 && structSteps.length > 0) {
        try {
          const structureAfter = applyV4Steps(base, structSteps);
          let tailFormatSteps: readonly V4Step[] = formatSteps;

          if (interleaved) {
            // Commute earlier user format_text steps past subsequent structural
            // steps via rebaseV4Changes (format_text leaves structure/offsets
            // unchanged, so structSuffix applies at the same coordinates).
            const moved: V4Step[] = [];
            let structCursor = base;
            let structIdx = 0;

            for (const step of steps) {
              if (isUserFormatStep(step)) {
                const remainingStruct = structSteps.slice(structIdx);

                if (remainingStruct.length === 0) {
                  moved.push(step);
                } else {
                  const rebased = rebaseV4Changes(
                    structCursor,
                    remainingStruct,
                    [step],
                    { computeAfter: false, isSetValued }
                  );

                  if (!rebased.ok) return null;
                  moved.push(...rebased.bPrime);
                }
              } else {
                structCursor = applyV4Steps(structCursor, [step]);
                structIdx += 1;
              }
            }
            if (
              moved.length === 0 ||
              !moved.every(isUserFormatStep) ||
              !jsonEqual(applyV4Steps(structureAfter, moved), after)
            ) {
              return null;
            }
            tailFormatSteps = moved;
          }

          const authoritative = hasAuthoritativeV4Source(change);
          const format = bindV4DocumentChange(
            createV4DocumentChange(tailFormatSteps, { authoritative }),
            structureAfter
          );
          const formatInverse = format.invert(structureAfter);
          const structure = bindV4DocumentChange(
            createV4DocumentChange(structSteps, {
              authoritative,
              records: getInternalDocumentChangeRecords(change),
            }),
            base
          );

          return {
            format,
            formatInverse,
            structure,
            structureAfter,
          };
        } catch {
          return null;
        }
      }
    }
  }

  return null;
};

const HISTORY_SELECTION_POINT_OPTIONS = {
  insertAssociation: -1 as const,
  splitAssociation: -1 as const,
};

const HISTORY_EMPTY_LINE_CARET_POINT_OPTIONS = {
  insertAssociation: 1 as const,
  splitAssociation: -1 as const,
};

const isCollapsedAtEmptyLine = (
  doc: EditorDocumentValue,
  root: string,
  point: Readonly<{ offset: number; path: readonly number[] }>
): boolean => {
  if (point.offset !== 0 || point.path.length < 2) return false;
  const parent = valueRootIndex(doc, root).find(point.path.slice(0, -1));

  if (!parent || !isElementNode(parent) || parent.children.length !== 1) {
    return false;
  }
  const leaf = parent.children[0];

  return leaf !== undefined && !isElementNode(leaf) && leaf.text.length === 0;
};

export const mapTextSelectionViaV4 = (
  editor: AnyEditor,
  selection: Selection,
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  root: string,
  exact = false
): Selection => {
  if (!exact && !change.empty && selection && SelectionApi.isText(selection)) {
    const v4Steps = getV4Steps(change);

    if (v4Steps && v4Steps.length > 0) {
      const anchorRoot = selection.anchor.root ?? root;
      const focusRoot = selection.focus.root ?? root;
      const isCollapsed =
        anchorRoot === focusRoot &&
        selection.anchor.offset === selection.focus.offset &&
        selection.anchor.path.length === selection.focus.path.length &&
        selection.anchor.path.every((v, i) => v === selection.focus.path[i]);
      const pointOptions =
        isCollapsed &&
        isCollapsedAtEmptyLine(before, anchorRoot, selection.anchor)
          ? HISTORY_EMPTY_LINE_CARET_POINT_OPTIONS
          : HISTORY_SELECTION_POINT_OPTIONS;
      const mappedAnchor = mapV4Point(
        before,
        after,
        v4Steps,
        selection.anchor,
        anchorRoot,
        pointOptions
      );
      const mappedFocus = isCollapsed
        ? mappedAnchor
        : mapV4Point(
            before,
            after,
            v4Steps,
            selection.focus,
            focusRoot,
            pointOptions
          );

      if (mappedAnchor && mappedFocus) {
        return withMappedTextSelection(
          selection,
          { ...selection.anchor, ...mappedAnchor },
          { ...selection.focus, ...mappedFocus }
        );
      }
    }
  }

  return mapSelectionThroughChange(
    editor,
    selection,
    change,
    before,
    after,
    root
  ).selection;
};

export const tryV4HistoryRebase = (
  schema: HistoryReplaySchema,
  base: JsonEditorValue,
  edit: DocumentChange,
  editAfter: JsonEditorValue,
  step: DocumentChange,
  stepAfter: JsonEditorValue,
  exact = false,
  canRemoveEmptyParent = false,
  absorbDeleted = false,
  deduplicateEqualRestores = false
): V4HistoryRebaseResult | null => {
  const res = rebaseDocumentChange(edit, step, base, {
    aAfter: editAfter,
    absorbDeleted,
    bAfter: stepAfter,
    bindAfter: true,
    canRemoveEmptyParent,
    deduplicateEqualRestores,
    exact,
    gridSpec: schema.gridSpec,
    isSetValued: schema.isSetValued,
    keepRecordWrites: true,
    policy: 'history',
    replay: {
      anchor: false,
      canContain: schema.canContain,
      pieceProps: schema.pieceProps,
    },
  });

  return res.kind === 'pair' ? { a: res.a, b: res.b } : null;
};

export const remintForeignRestoredV4Change = (
  change: DocumentChange,
  liveIds: ReadonlySet<string>,
  currentScope: string,
  mint: () => string,
  renamed: Map<string, string>
): DocumentChange => {
  const steps = getV4Steps(change);

  if (!steps || steps.length === 0) return change;

  let changed = false;

  const mapRef = (id: string): string => {
    const mapped = renamed.get(id);

    if (mapped !== undefined) {
      changed = true;
      return mapped;
    }

    return id;
  };

  const mintIfForeignNonLive = (id: string): string => {
    if (liveIds.has(id)) return id;

    const existing = renamed.get(id);

    if (existing !== undefined) {
      changed = true;
      return existing;
    }

    const parsed = parseScopedElementId(id);

    if (parsed && parsed.scope === currentScope) return id;

    const fresh = mint();

    renamed.set(id, fresh);
    changed = true;

    return fresh;
  };

  const remapNode = (node: JsonNode): JsonNode => {
    if (!isElementNode(node)) return node;

    const nextId =
      typeof node.id === 'string' ? mintIfForeignNonLive(node.id) : node.id;
    const nextChildren = node.children.map(remapNode);

    if (
      nextId === node.id &&
      nextChildren.every((child, index) => child === node.children[index])
    ) {
      return node;
    }

    return {
      ...node,
      ...(nextId === undefined ? {} : { id: nextId }),
      children: nextChildren,
    };
  };

  const remapPlace = (place: V4Place): V4Place =>
    'id' in place ? { ...place, id: mapRef(place.id) } : place;

  const nextSteps: V4Step[] = steps.map((step): V4Step => {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        return { ...step, target: mapRef(step.target) };
      }
      case 'insert_node': {
        return {
          ...step,
          node: remapNode(step.node) as JsonElementNode,
          to: remapPlace(step.to),
        };
      }
      case 'remove_node':
      case 'set_props': {
        return { ...step, id: mapRef(step.id) };
      }
      case 'move_node': {
        return {
          ...step,
          id: mapRef(step.id),
          to: remapPlace(step.to),
        };
      }
      case 'split_node': {
        return {
          ...step,
          id: mapRef(step.id),
          newId: mintIfForeignNonLive(step.newId),
        };
      }
      case 'join_nodes': {
        return {
          ...step,
          source: mapRef(step.source),
          target: mapRef(step.target),
        };
      }
      case 'wrap_inline': {
        return {
          ...step,
          node: remapNode(step.node) as JsonElementNode,
          target: mapRef(step.target),
        };
      }
      case 'unwrap_inline': {
        return {
          ...step,
          id: mapRef(step.id),
          parent: mapRef(step.parent),
        };
      }
      default: {
        return step;
      }
    }
  });

  if (!changed) return change;

  return createV4DocumentChange(nextSteps, {
    authoritative: hasAuthoritativeV4Source(change),
    records: getInternalDocumentChangeRecords(change),
  });
};
