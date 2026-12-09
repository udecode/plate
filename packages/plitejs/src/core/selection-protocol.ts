import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorValuePersistence,
  EditorSelectionMapContext,
  RootKey,
  SerializedEditorSelection,
  SnapshotIndex,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import type { Node } from '../interfaces/node';
import { PathApi, type Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import { RangeApi } from '../interfaces/range';
import {
  SelectionApi,
  type EditorSelection,
  type Selection,
} from '../interfaces/selection';
import {
  isDocumentRootKey,
  MAIN_ROOT_KEY,
  readDocumentRootChildren,
} from '../internal/root-location';
import {
  getInternalDocumentChangeRecords,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  getV4Steps,
  mapInternalDocumentChangePosition,
  type DocumentChange,
  valueRootIndex,
} from './change/document-change';
import type { DocumentIndex } from './change/document-index';
import { getRangeEndpointAssociations } from './change/range-association';
import { isRootChangeRangeReplaced } from './change/root-change';
import type { JsonEditorValue } from './change/tokens';
import { isInternalRecordSet } from './change/v4/types';
import {
  getCompiledEditorSchemaFromApi,
  getEditorSchema,
} from './editor-runtime';
import type { InternalEditorSchemaApi } from './editor-schema';
import { resolveGridSelectionInValue } from './grid-selection';
import { toPublicRoot } from './public-root';
import { getValueRecords, hasRecord } from './record-store';
import {
  collectCoveredTopLevelSlots,
  filterRecordSelectionIds,
  matchCanonicalNodePath,
  pickNearestSurvivingIndex,
  resolveSurvivingNodeEndpoints,
  withMappedTextSelection,
} from './selection-helpers';
import {
  carryCaret,
  holderSelection,
  landCaret,
  NO_CARET,
  type SettledCaret,
  valueSite,
} from './set-root';
import {
  assertEditorJsonValue,
  decodeVersionedValue,
  encodeVersionedValue,
} from './value-codec';

type MappingOptions = {
  association?: 'backward' | 'forward';
  deletion?: 'drop' | 'nearest';
  preferPositionMapping?: boolean;
};

type RangeMappingOptions = Omit<MappingOptions, 'association'> & {
  association?: 'backward' | 'forward' | 'inward' | 'outward';
};

type SelectionMappingOptions = RangeMappingOptions & {
  runtimeIndexes?: Readonly<{
    after: SnapshotIndex;
    before: SnapshotIndex;
  }>;
};

type SelectionSchemaContext = Editor &
  Partial<Readonly<{ getSchema: () => ReturnType<typeof getEditorSchema> }>>;
const selectionSchema = (context: SelectionSchemaContext) =>
  context.getSchema?.() ?? getEditorSchema(context);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (
  value: Record<string, unknown>,
  keys: readonly string[]
) => {
  const keySet = new Set(keys);

  return Object.keys(value).every((key) => keySet.has(key));
};

/** Whether `selection` is a model-only selection with no native DOM range (`node`, `grid`, or `record`). */
export const isModelOnlySelection = (
  selection: unknown
): selection is Extract<
  EditorSelection,
  { kind: 'grid' | 'node' | 'record' }
> =>
  SelectionApi.isNode(selection) ||
  SelectionApi.isGrid(selection) ||
  SelectionApi.isRecord(selection);

const compiledSchemaOf = (context: SelectionSchemaContext) =>
  getCompiledEditorSchemaFromApi(selectionSchema(context));

const assertBuiltInSelection: (
  selection: unknown
) => asserts selection is EditorSelection = (selection) => {
  if (!isRecord(selection)) {
    throw new Error('Invalid editor selection.');
  }

  if (selection.kind === 'text') {
    if (!SelectionApi.isText(selection)) {
      const anchorRoot = isRecord(selection.anchor)
        ? selection.anchor.root
        : undefined;
      const focusRoot = isRecord(selection.focus)
        ? selection.focus.root
        : undefined;

      if (anchorRoot === MAIN_ROOT_KEY || focusRoot === MAIN_ROOT_KEY) {
        throw new Error('Omit root to target the primary document.');
      }
      const validAnchorRoot =
        anchorRoot === undefined ||
        (typeof anchorRoot === 'string' && isDocumentRootKey(anchorRoot));
      const validFocusRoot =
        focusRoot === undefined ||
        (typeof focusRoot === 'string' && isDocumentRootKey(focusRoot));

      if (validAnchorRoot && validFocusRoot && anchorRoot !== focusRoot) {
        throw new Error('Cannot target multiple editor roots in one range.');
      }
      throw new Error('Invalid text editor selection.');
    }
    if (selection.marks !== undefined) {
      assertEditorJsonValue(selection.marks, 'text selection marks');
    }
    return;
  }

  if (selection.kind === 'multi-range') {
    if (!SelectionApi.isMultiRange(selection)) {
      throw new Error('Invalid multi-range editor selection.');
    }
    return;
  }

  if (selection.kind === 'grid') {
    if (!SelectionApi.isGrid(selection)) {
      if (selection.root === MAIN_ROOT_KEY) {
        throw new Error('Omit root to target the primary document.');
      }
      throw new Error('Invalid grid editor selection.');
    }
    return;
  }

  if (selection.kind === 'record') {
    if (!SelectionApi.isRecord(selection)) {
      throw new Error('Invalid record editor selection.');
    }
    return;
  }

  if (!SelectionApi.isNode(selection)) {
    if (selection.root === MAIN_ROOT_KEY) {
      throw new Error('Omit root to target the primary document.');
    }
    throw new Error('Invalid node editor selection.');
  }
};

const projectSelectionPoint = (point: Point): Point =>
  Object.freeze({
    offset: point.offset,
    path: Object.freeze([...point.path]),
    ...(point.root === undefined ? {} : { root: point.root }),
  });

const projectSelectionRange = (range: Range): Range =>
  Object.freeze({
    anchor: projectSelectionPoint(range.anchor),
    focus: projectSelectionPoint(range.focus),
  });

/** @internal */
export const rawNodeAt = (
  document: DocumentIndex,
  path: Path
): Record<string, unknown> | null => {
  let node: Record<string, unknown> | undefined =
    path.length === 0 ? undefined : document.child(path[0]);

  for (const index of path.slice(1)) {
    if (!node) return null;
    node = Array.isArray(node.children)
      ? (node.children as ReadonlyArray<Record<string, unknown>>)[index]
      : undefined;
  }

  return node ?? null;
};

const pointRoot = (point: Point, fallback: RootKey) => point.root ?? fallback;

export type SelectionModeSchema = Pick<
  ReturnType<typeof getEditorSchema>,
  'isAtom' | 'isObject' | 'isSelectable' | 'isVoid'
>;

export const isObjectSelectionTarget = (
  schema: SelectionModeSchema,
  node: unknown
) =>
  isRecord(node) &&
  Array.isArray(node.children) &&
  !schema.isVoid(node as Node) &&
  schema.isSelectable(node as Node) &&
  (schema.isObject(node as Node) || schema.isAtom(node as Node));

/** @internal */
export const settleSelectionMode = (
  schema: SelectionModeSchema,
  selection: Selection,
  document: DocumentIndex
): Selection =>
  SelectionApi.isNode(selection) &&
  selection.mode === 'object' &&
  !isObjectSelectionTarget(schema, rawNodeAt(document, selection.paths[0]))
    ? SelectionApi.nodes(selection.paths, {
        anchorPath: selection.anchorPath,
        focusPath: selection.focusPath,
        mode: 'block',
        ...(selection.root === undefined ? {} : { root: selection.root }),
      })
    : selection;

const publicPoint = (
  point: Point,
  root: RootKey,
  includeRoot: boolean
): Point =>
  Object.freeze({
    offset: point.offset,
    path: Object.freeze([...point.path]),
    ...(includeRoot ? { root } : {}),
  });

const TEXT_SELECTION_PERSISTENCE = {
  decode(value) {
    if (!SelectionApi.isText(value)) {
      throw new Error('Invalid text editor selection.');
    }

    return value;
  },
  encode(value) {
    if (!SelectionApi.isText(value)) {
      throw new Error('Invalid text editor selection.');
    }
    assertBuiltInSelection(value);

    return value as unknown as EditorJsonValue;
  },
  version: 1,
} satisfies EditorValuePersistence<EditorSelection>;

const NODE_SELECTION_PERSISTENCE = {
  decode(value) {
    if (!SelectionApi.isNode(value)) {
      throw new Error('Invalid node editor selection.');
    }

    return value;
  },
  encode(value) {
    if (!SelectionApi.isNode(value)) {
      throw new Error('Invalid node editor selection.');
    }

    return value;
  },
  version: 5,
} satisfies EditorValuePersistence<EditorSelection>;

const MULTI_RANGE_SELECTION_PERSISTENCE = {
  decode(value) {
    if (!SelectionApi.isMultiRange(value)) {
      throw new Error('Invalid multi-range editor selection.');
    }

    return value;
  },
  encode(value) {
    if (!SelectionApi.isMultiRange(value)) {
      throw new Error('Invalid multi-range editor selection.');
    }

    return value as unknown as EditorJsonValue;
  },
  version: 1,
} satisfies EditorValuePersistence<EditorSelection>;

const GRID_SELECTION_PERSISTENCE = {
  decode(value) {
    if (!SelectionApi.isGrid(value)) {
      throw new Error('Invalid grid editor selection.');
    }

    return value;
  },
  encode(value) {
    if (!SelectionApi.isGrid(value)) {
      throw new Error('Invalid grid editor selection.');
    }

    return value;
  },
  version: 1,
} satisfies EditorValuePersistence<EditorSelection>;

const RECORD_SELECTION_PERSISTENCE = {
  decode(value) {
    if (!SelectionApi.isRecord(value)) {
      throw new Error('Invalid record editor selection.');
    }

    return value;
  },
  encode(value) {
    if (!SelectionApi.isRecord(value)) {
      throw new Error('Invalid record editor selection.');
    }

    return value;
  },
  version: 1,
} satisfies EditorValuePersistence<EditorSelection>;

const getSelectionPersistence = (kind: string) => {
  if (kind === 'text') return TEXT_SELECTION_PERSISTENCE;
  if (kind === 'node') return NODE_SELECTION_PERSISTENCE;
  if (kind === 'multi-range') return MULTI_RANGE_SELECTION_PERSISTENCE;
  if (kind === 'grid') return GRID_SELECTION_PERSISTENCE;
  if (kind === 'record') return RECORD_SELECTION_PERSISTENCE;

  throw new Error(`Unsupported editor selection kind "${kind}".`);
};

export const encodeEditorSelection = (
  editor: Editor,
  selection: Selection,
  options: Readonly<{ validateDocument?: boolean }> = {}
): SerializedEditorSelection | null => {
  if (!selection) return null;

  const { kind } = selection;

  if (options.validateDocument === false) {
    assertBuiltInSelection(selection);
  } else {
    assertSelectionSupported(editor, selection);
  }

  return Object.freeze({
    kind,
    ...encodeVersionedValue(
      getSelectionPersistence(kind),
      selection,
      `editor selection "${kind}"`
    ),
  });
};

export const decodeEditorSelection = (
  editor: Editor,
  input: unknown,
  options: Readonly<{ validateDocument?: boolean }> = {}
): Selection => {
  if (input === null) return null;
  if (
    !isRecord(input) ||
    !hasOnlyKeys(input, ['kind', 'value', 'version']) ||
    typeof (input as { kind?: unknown }).kind !== 'string'
  ) {
    throw new Error('Invalid editor selection envelope.');
  }

  const { kind } = input as { kind: string };
  const selection = decodeVersionedValue(
    getSelectionPersistence(kind),
    input,
    `editor selection "${kind}"`
  );

  if (!SelectionApi.isSelection(selection) || selection.kind !== kind) {
    throw new Error(`Invalid editor selection "${kind}" value.`);
  }

  if (options.validateDocument !== false) {
    assertSelectionSupported(editor, selection);
  }

  return selection;
};

const createMapContext = (
  change: DocumentChange,
  before: JsonEditorValue,
  after: JsonEditorValue,
  root: RootKey,
  runtimeIndexes?: SelectionMappingOptions['runtimeIndexes']
): EditorSelectionMapContext => {
  const nearestDeletedPoint = (
    document: DocumentIndex,
    point: Point,
    targetRoot: RootKey,
    includeRoot: boolean,
    fallbackAssociation: -1 | 1
  ) => {
    const backwardPosition = mapInternalDocumentChangePosition(
      change,
      targetRoot,
      valueRootIndex(before, targetRoot).positionAt({
        offset: point.offset,
        path: point.path,
      }),
      -1
    );
    const forwardPosition = mapInternalDocumentChangePosition(
      change,
      targetRoot,
      valueRootIndex(before, targetRoot).positionAt({
        offset: point.offset,
        path: point.path,
      }),
      1
    );
    const backward =
      backwardPosition == null ? null : document.pointAt(backwardPosition, -1);
    const forward =
      forwardPosition == null ? null : document.pointAt(forwardPosition, 1);

    if (!backward && !forward) return null;
    if (!backward) {
      return publicPoint(forward as Point, targetRoot, includeRoot);
    }
    if (!forward) {
      return publicPoint(backward, targetRoot, includeRoot);
    }

    const backwardPoint = backward as Point;
    const forwardPoint = forward as Point;
    if (PathApi.equals(backwardPoint.path, forwardPoint.path)) {
      return publicPoint(backwardPoint, targetRoot, includeRoot);
    }
    const backwardCommon = PathApi.common(
      backwardPoint.path,
      point.path
    ).length;
    const forwardCommon = PathApi.common(forwardPoint.path, point.path).length;
    const nearest = PathApi.isSibling(backwardPoint.path, point.path)
      ? backwardPoint
      : PathApi.equals(forwardPoint.path, point.path)
        ? forwardPoint
        : backwardCommon > forwardCommon
          ? backwardPoint
          : forwardCommon > backwardCommon
            ? forwardPoint
            : fallbackAssociation === -1
              ? backwardPoint
              : forwardPoint;

    return publicPoint(nearest, targetRoot, includeRoot);
  };

  const mapPoint = (
    point: Point,
    options: MappingOptions = {}
  ): Point | null => {
    const targetRoot = pointRoot(point, root);

    if (change.deleteRoots.has(targetRoot)) return null;

    const beforeDocument = valueRootIndex(before, targetRoot);
    const afterDocument = valueRootIndex(after, targetRoot);
    const association = options.association === 'backward' ? -1 : 1;
    const position = beforeDocument.positionAt({
      offset: point.offset,
      path: point.path,
    });
    const nodeRange = beforeDocument.nodeRange(point.path);
    let nodeWasRemoved = false;

    getInternalDocumentRootChange(change, targetRoot)?.iterChangedRanges(
      (from, to) => {
        if (from <= nodeRange.from && to >= nodeRange.to) {
          nodeWasRemoved = true;
        }
      }
    );
    const dropped = mapInternalDocumentChangePosition(
      change,
      targetRoot,
      position,
      association,
      'around'
    );
    const mapped = mapInternalDocumentChangePosition(
      change,
      targetRoot,
      position,
      association,
      options.deletion === 'drop' ? 'around' : undefined
    );
    const next =
      mapped == null ? null : afterDocument.pointAt(mapped, association);
    const sourceNode = rawNodeAt(
      valueRootIndex(before, targetRoot),
      point.path
    );
    const preservesNonEmptyTextPosition =
      options.preferPositionMapping &&
      typeof sourceNode?.text === 'string' &&
      sourceNode.text.length > 0;

    const mappedPoint =
      !preservesNonEmptyTextPosition &&
      options.deletion !== 'drop' &&
      (dropped == null || nodeWasRemoved)
        ? nearestDeletedPoint(
            afterDocument,
            point,
            targetRoot,
            point.root !== undefined,
            association
          )
        : next
          ? publicPoint(next, targetRoot, point.root !== undefined)
          : null;
    const nodeKey = runtimeIndexes?.before.keyAt(point.path);
    const retainedPath = nodeKey
      ? runtimeIndexes?.after.pathOf(nodeKey)
      : undefined;
    const retainedNode = retainedPath
      ? rawNodeAt(valueRootIndex(after, targetRoot), retainedPath)
      : null;
    const sourceText = sourceNode?.text;
    const retainedText = retainedNode?.text;
    const retainedTextPosition =
      typeof sourceText === 'string' &&
      typeof retainedText === 'string' &&
      (sourceText === retainedText ||
        (options.preferPositionMapping && retainedText.startsWith(sourceText)));

    if (
      nodeKey &&
      retainedPath &&
      retainedTextPosition &&
      typeof sourceText === 'string'
    ) {
      return publicPoint(
        {
          offset: Math.min(point.offset, sourceText.length),
          path: retainedPath,
        },
        targetRoot,
        point.root !== undefined
      );
    }

    return mappedPoint;
  };

  const mapPath: EditorSelectionMapContext['mapPath'] = (
    path,
    options = {}
  ) => {
    if (change.deleteRoots.has(root)) return null;

    const nodeKey = runtimeIndexes?.before.keyAt(path);
    const retainedPath = nodeKey
      ? runtimeIndexes?.after.pathOf(nodeKey)
      : undefined;

    if (retainedPath) {
      return Object.freeze([...retainedPath]);
    }
    if (nodeKey) return null;

    const beforeDocument = valueRootIndex(before, root);
    const afterDocument = valueRootIndex(after, root);
    const nodeRange = beforeDocument.nodeRange(path);
    const rootChange = getInternalDocumentRootChange(change, root);

    if (
      options.deletion === 'drop' &&
      rootChange &&
      isRootChangeRangeReplaced(rootChange, nodeRange.from, nodeRange.to)
    ) {
      return null;
    }

    const association = options.association === 'backward' ? -1 : 1;
    const position = nodeRange.from;
    const mapped = mapInternalDocumentChangePosition(
      change,
      root,
      position,
      association,
      options.deletion === 'drop' ? 'around' : undefined
    );
    const next =
      mapped == null ? null : afterDocument.nodeStartingAt(mapped)?.path;

    return next ? Object.freeze([...next]) : null;
  };

  const mapRange: EditorSelectionMapContext['mapRange'] = (
    range,
    options: RangeMappingOptions = {}
  ) => {
    const targetRoot = pointRoot(range.anchor, root);

    if (pointRoot(range.focus, targetRoot) !== targetRoot) {
      throw new Error('An editor selection range cannot cross document roots.');
    }

    const beforeDocument = valueRootIndex(before, targetRoot);
    const anchorPosition = beforeDocument.positionAt(range.anchor);
    const focusPosition = beforeDocument.positionAt(range.focus);
    const associations = getRangeEndpointAssociations(
      anchorPosition === focusPosition
        ? 'collapsed'
        : anchorPosition < focusPosition
          ? 'forward'
          : 'backward',
      options.association
    );
    const anchor = mapPoint(range.anchor, {
      association: associations[0] === -1 ? 'backward' : 'forward',
      deletion: options.deletion,
      preferPositionMapping: options.preferPositionMapping,
    });
    const focus = mapPoint(range.focus, {
      association: associations[1] === -1 ? 'backward' : 'forward',
      deletion: options.deletion,
      preferPositionMapping: options.preferPositionMapping,
    });

    return anchor && focus ? Object.freeze({ anchor, focus }) : null;
  };

  return Object.freeze({
    mapPath,
    mapPoint,
    mapRange,
    root: toPublicRoot(root),
  });
};

const pathListToSelectionRanges = (
  document: DocumentIndex,
  paths: readonly Path[],
  root: RootKey,
  includeRoot: boolean,
  label: string
): readonly Range[] =>
  Object.freeze(
    paths.map((path) => {
      const { from, to } = document.nodeRange(path);
      const anchor = document.pointAt(from, 1);
      const focus = document.pointAt(to, -1);

      if (!anchor || !focus) {
        throw new Error(
          `${label} path [${path}] has no selectable document range.`
        );
      }

      return projectSelectionRange({
        anchor: publicPoint(anchor, root, includeRoot),
        focus: publicPoint(focus, root, includeRoot),
      });
    })
  );

export const getSelectionRanges = (
  editor: Editor,
  selection: Selection,
  documentValue: EditorDocumentValue = editor.read.value(),
  fallbackRoot = 'main'
): readonly Range[] => {
  if (!selection) return [];

  if (typeof selection.kind !== 'string') {
    return Object.freeze([projectSelectionRange(selection)]);
  }

  switch (selection.kind) {
    case 'node': {
      const root = SelectionApi.root(selection) ?? fallbackRoot;
      const includeRoot = selection.root !== undefined;
      const document = valueRootIndex(documentValue, root);

      return pathListToSelectionRanges(
        document,
        selection.paths,
        root,
        includeRoot,
        'Node selection'
      );
    }

    case 'grid': {
      const root = SelectionApi.root(selection) ?? fallbackRoot;
      const includeRoot = selection.root !== undefined;
      const compiled = compiledSchemaOf(editor);
      const resolved = compiled
        ? resolveGridSelectionInValue(compiled, selection, documentValue, root)
        : null;

      if (!resolved) {
        throw new Error(
          `Grid cell selection [${selection.anchorCellPath}]..[${selection.focusCellPath}] does not resolve to a schema-declared grid.`
        );
      }

      const document = valueRootIndex(documentValue, root);

      return pathListToSelectionRanges(
        document,
        resolved.cellPaths,
        root,
        includeRoot,
        'Grid selection'
      );
    }

    case 'multi-range': {
      return Object.freeze(selection.ranges.map(projectSelectionRange));
    }

    case 'record': {
      return Object.freeze([]);
    }

    case 'text': {
      return Object.freeze([projectSelectionRange(selection)]);
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const FROZEN_RANGE_SELECTION_RANGES = new WeakMap<object, Range>();

const FROZEN_NODE_SELECTION_RANGES = new WeakMap<
  object,
  Readonly<{
    range: Range | null;
    rootChildren: readonly unknown[] | null;
  }>
>();

const computeNodeSelectionRange = (
  editor: Editor,
  selection: Extract<EditorSelection, { kind: 'node' }>,
  documentValue: EditorDocumentValue,
  fallbackRoot?: string
): Range | null => {
  const ranges = getSelectionRanges(
    editor,
    selection,
    documentValue,
    fallbackRoot
  );
  const anchorIndex = selection.paths.findIndex((path) =>
    PathApi.equals(path, selection.anchorPath)
  );
  const focusIndex = selection.paths.findIndex((path) =>
    PathApi.equals(path, selection.focusPath)
  );
  const anchorRange = ranges[anchorIndex];
  const focusRange = ranges[focusIndex];

  if (!anchorRange || !focusRange) return null;

  const backward =
    PathApi.compare(selection.anchorPath, selection.focusPath) > 0;

  return projectSelectionRange({
    anchor: backward ? anchorRange.focus : anchorRange.anchor,
    focus: backward ? focusRange.anchor : focusRange.focus,
  });
};

const computeGridSelectionRange = (
  editor: Editor,
  selection: Extract<EditorSelection, { kind: 'grid' }>,
  documentValue: EditorDocumentValue,
  fallbackRoot?: string
): Range | null => {
  const root = SelectionApi.root(selection) ?? fallbackRoot ?? 'main';
  const includeRoot = selection.root !== undefined;
  const document = valueRootIndex(documentValue, root);
  const compiled = compiledSchemaOf(editor);
  const resolved = compiled
    ? resolveGridSelectionInValue(compiled, selection, documentValue, root)
    : null;
  const firstCellPath = resolved
    ? resolved.cellPaths[0]
    : PathApi.compare(selection.anchorCellPath, selection.focusCellPath) <= 0
      ? selection.anchorCellPath
      : selection.focusCellPath;
  const lastCellPath = resolved
    ? (resolved.cellPaths.at(-1) ?? firstCellPath)
    : PathApi.compare(selection.anchorCellPath, selection.focusCellPath) <= 0
      ? selection.focusCellPath
      : selection.anchorCellPath;
  const endpoints = pathListToSelectionRanges(
    document,
    [firstCellPath, lastCellPath],
    root,
    includeRoot,
    'Grid selection'
  );
  const firstRange = endpoints[0];
  const lastRange = endpoints[1];

  if (!firstRange || !lastRange) return null;

  const backward =
    PathApi.compare(selection.anchorCellPath, selection.focusCellPath) > 0;

  return projectSelectionRange({
    anchor: backward ? lastRange.focus : firstRange.anchor,
    focus: backward ? firstRange.anchor : lastRange.focus,
  });
};

/** @internal */
export const getSelectionRange = (
  editor: Editor,
  selection: Selection,
  documentValue?: EditorDocumentValue,
  fallbackRoot?: string
): Range | null => {
  if (!selection) return null;

  if (RangeApi.isRange(selection)) {
    if (!Object.isFrozen(selection)) {
      return projectSelectionRange(selection);
    }
    const cached = FROZEN_RANGE_SELECTION_RANGES.get(selection);
    if (cached) return cached;
    const projected = projectSelectionRange(selection);
    FROZEN_RANGE_SELECTION_RANGES.set(selection, projected);

    return projected;
  }

  if (SelectionApi.isMultiRange(selection)) {
    const primary = selection.ranges[selection.primaryIndex];

    if (!Object.isFrozen(selection)) {
      return projectSelectionRange(primary);
    }
    const cached = FROZEN_RANGE_SELECTION_RANGES.get(selection);
    if (cached) return cached;
    const projected = projectSelectionRange(primary);
    FROZEN_RANGE_SELECTION_RANGES.set(selection, projected);

    return projected;
  }

  if (SelectionApi.isRecord(selection)) {
    return null;
  }

  const resolvedDocumentValue = documentValue ?? editor.read.value();
  const computeRange = () =>
    SelectionApi.isGrid(selection)
      ? computeGridSelectionRange(
          editor,
          selection,
          resolvedDocumentValue,
          fallbackRoot
        )
      : computeNodeSelectionRange(
          editor,
          selection,
          resolvedDocumentValue,
          fallbackRoot
        );

  if (!Object.isFrozen(selection)) {
    return computeRange();
  }

  const root = SelectionApi.root(selection) ?? fallbackRoot ?? 'main';
  const rootChildren =
    readDocumentRootChildren(resolvedDocumentValue, root) ?? null;
  const cached = FROZEN_NODE_SELECTION_RANGES.get(selection);

  if (cached && cached.rootChildren === rootChildren) {
    return cached.range;
  }

  const nextRange = computeRange();
  const range =
    cached?.range && nextRange && RangeApi.equals(cached.range, nextRange)
      ? cached.range
      : nextRange;

  FROZEN_NODE_SELECTION_RANGES.set(selection, { range, rootChildren });

  return range;
};

/** @internal */
export const getSelectionDOMRange = (
  _editor: Editor,
  selection: Selection
): Range | null => {
  if (!selection) return null;
  if (isModelOnlySelection(selection)) return null;
  if (SelectionApi.isMultiRange(selection)) {
    return projectSelectionRange(selection.ranges[selection.primaryIndex]);
  }

  return projectSelectionRange(selection);
};

export const assertSelectionSupported = (
  editor: Editor,
  selection: unknown,
  documentValue: EditorDocumentValue = editor.read.value(),
  fallbackRoot = 'main'
) => {
  if (selection === null) return;
  assertEditorJsonValue(selection, 'editor selection');
  if (
    isRecord(selection) &&
    selection.kind !== 'text' &&
    Object.hasOwn(selection, 'marks')
  ) {
    throw new Error(
      'Only collapsed text selections can carry insertion marks.'
    );
  }
  if (!SelectionApi.isSelection(selection)) {
    if (
      isRecord(selection) &&
      (selection.kind === 'text' ||
        selection.kind === 'node' ||
        selection.kind === 'multi-range' ||
        selection.kind === 'grid' ||
        selection.kind === 'record')
    ) {
      assertBuiltInSelection(selection);
    }
    if (isRecord(selection) && typeof selection.kind === 'string') {
      throw new Error(`Unsupported editor selection kind "${selection.kind}".`);
    }
    if (RangeApi.isRange(selection) && !Object.hasOwn(selection, 'kind')) {
      throw new Error(
        'Invalid editor selection (missing kind). Use editor.read.persisted({ selection: true }) to save selections.'
      );
    }
    throw new Error('Invalid editor selection.');
  }
  assertBuiltInSelection(selection);

  if (SelectionApi.isRecord(selection)) {
    const jsonDocumentValue = documentValue as JsonEditorValue;

    if (isInternalRecordSet(selection.recordSet)) {
      throw new Error(
        `Record selection cannot target internal record set "${selection.recordSet}".`
      );
    }

    const compiled = compiledSchemaOf(editor);
    const declaredSet = compiled?.recordSets.get(selection.recordSet);

    if (declaredSet?.scope === 'session') {
      throw new Error(
        `Record selection cannot target session-scoped record set "${selection.recordSet}".`
      );
    }

    const store = getValueRecords(jsonDocumentValue);

    for (const id of selection.ids) {
      if (!hasRecord(store, selection.recordSet, id)) {
        throw new Error(
          `Record selection id "${id}" does not exist in record set "${selection.recordSet}".`
        );
      }
    }

    return;
  }

  const root = SelectionApi.root(selection) ?? fallbackRoot;

  const jsonDocumentValue = documentValue as JsonEditorValue;

  if (
    SelectionApi.isNode(selection) &&
    selection.mode === 'object' &&
    !isObjectSelectionTarget(
      selectionSchema(editor),
      rawNodeAt(valueRootIndex(jsonDocumentValue, root), selection.paths[0])
    )
  ) {
    throw new Error(
      'An object node selection must target one selectable object or atom that is not void.'
    );
  }
  if (SelectionApi.isGrid(selection)) {
    const compiled = compiledSchemaOf(editor);

    if (
      !compiled ||
      !resolveGridSelectionInValue(compiled, selection, documentValue, root)
    ) {
      throw new Error(
        `Grid cell selection [${selection.anchorCellPath}]..[${selection.focusCellPath}] does not resolve to a schema-declared grid in root "${root}".`
      );
    }
  }
  const ranges = getSelectionRanges(editor, selection, documentValue, root);

  for (const range of ranges) {
    if (!RangeApi.isRange(range)) {
      throw new Error(
        `Editor selection "${selection.kind}" returned an invalid range.`
      );
    }
    const rangeRoot = pointRoot(range.anchor, root);

    if (rangeRoot !== pointRoot(range.focus, rangeRoot)) {
      throw new Error('An editor selection range cannot cross document roots.');
    }

    try {
      const document = valueRootIndex(jsonDocumentValue, rangeRoot);

      document.positionAt(range.anchor);
      document.positionAt(range.focus);
    } catch {
      throw new Error(
        `Editor selection "${selection.kind}" range ${JSON.stringify(
          range
        )} points outside document root "${rangeRoot}".`
      );
    }
  }

  if (SelectionApi.isText(selection) && selection.marks !== undefined) {
    const marksRoot = pointRoot(selection.focus, root);
    selectionSchema(editor).validateTextPropertiesAtValue(
      selection.marks,
      selection.focus.path,
      documentValue,
      marksRoot
    );
  }

  if (SelectionApi.isNode(selection)) {
    const nodeRoot = selection.root ?? root;

    for (const path of selection.paths) {
      if (!rawNodeAt(valueRootIndex(jsonDocumentValue, nodeRoot), path)) {
        throw new Error(
          `Node selection path [${path}] points outside document root "${nodeRoot}".`
        );
      }
    }
  }
};

export const isValidEditorSelection = (
  editor: Editor,
  selection: unknown,
  documentValue?: EditorDocumentValue,
  fallbackRoot?: RootKey
): selection is Selection => {
  if (selection !== null && !SelectionApi.isSelection(selection)) return false;

  try {
    assertSelectionSupported(editor, selection, documentValue, fallbackRoot);
    return true;
  } catch {
    return false;
  }
};

export const mapSelectionWithContext = (
  selection: EditorSelection,
  context: EditorSelectionMapContext,
  options: RangeMappingOptions = {}
): Selection => {
  if (typeof selection.kind !== 'string') {
    const raw = selection as unknown as Range;
    const range = context.mapRange(raw, options);

    return range
      ? (Object.freeze({ ...raw, ...range }) as unknown as Selection)
      : null;
  }

  switch (selection.kind) {
    case 'node': {
      const mappedEntries = selection.paths.map((path) => {
        const mapped = context.mapPath(path, {
          association:
            options.association === 'backward' ? 'backward' : 'forward',
          deletion: 'drop',
        });

        return { mapped, source: path };
      });
      const paths = mappedEntries.flatMap(({ mapped }) =>
        mapped ? [mapped] : []
      );
      const first = paths[0];

      if (!first) return null;

      const rootOptions =
        context.root === undefined ? ({} as const) : { root: context.root };
      const canonical = SelectionApi.nodes([first, ...paths.slice(1)], {
        mode: 'block',
        ...rootOptions,
      });
      const backward =
        PathApi.compare(selection.anchorPath, selection.focusPath) > 0;
      const resolveEndpoint = (source: Path) => {
        const mapped = mappedEntries.find(({ source: candidate }) =>
          PathApi.equals(candidate, source)
        )?.mapped;

        return matchCanonicalNodePath(canonical.paths, mapped ?? null);
      };
      const endpoints = resolveSurvivingNodeEndpoints(
        canonical.paths,
        resolveEndpoint(selection.anchorPath),
        resolveEndpoint(selection.focusPath),
        backward
      );

      return Object.freeze(
        SelectionApi.nodes(canonical.paths, {
          anchorPath: endpoints.anchor,
          focusPath: endpoints.focus,
          mode: selection.mode,
          ...rootOptions,
        })
      );
    }

    case 'grid': {
      const pathOpts = {
        association:
          options.association === 'backward'
            ? ('backward' as const)
            : ('forward' as const),
        deletion: 'drop' as const,
      };
      const anchorCell = context.mapPath(selection.anchorCellPath, pathOpts);
      const focusCell = context.mapPath(selection.focusCellPath, pathOpts);

      if (!anchorCell && !focusCell) return null;

      const rootOptions =
        context.root === undefined ? ({} as const) : { root: context.root };

      if (
        anchorCell &&
        focusCell &&
        anchorCell.length >= 3 &&
        focusCell.length === anchorCell.length &&
        PathApi.equals(anchorCell.slice(0, -2), focusCell.slice(0, -2))
      ) {
        return SelectionApi.grid({
          anchorCellPath: anchorCell,
          focusCellPath: focusCell,
          ...rootOptions,
        });
      }

      const survivor = anchorCell ?? focusCell;

      if (!survivor || survivor.length < 3) return null;

      return SelectionApi.grid({
        anchorCellPath: survivor,
        focusCellPath: survivor,
        ...rootOptions,
      });
    }

    case 'multi-range': {
      const mappedEntries: Array<
        Readonly<{ origIndex: number; range: Range }>
      > = [];

      for (let index = 0; index < selection.ranges.length; index += 1) {
        const mapped = context.mapRange(selection.ranges[index], options);

        if (mapped) {
          mappedEntries.push({ origIndex: index, range: mapped });
        }
      }

      if (mappedEntries.length === 0) return null;

      const primaryIndex = pickNearestSurvivingIndex(
        mappedEntries,
        selection.primaryIndex
      );

      const ranges = mappedEntries.map((entry) => entry.range) as [
        Range,
        ...Range[],
      ];

      return SelectionApi.multiRange(ranges, { primaryIndex });
    }

    case 'record': {
      return selection;
    }

    case 'text': {
      const range = context.mapRange(selection, options);

      if (!range) return null;

      if (selection.affinity && options.association === undefined) {
        const focus = context.mapPoint(selection.focus, {
          association: selection.affinity,
          deletion: options.deletion,
        });

        if (!focus) return null;

        return RangeApi.isCollapsed(selection)
          ? withMappedTextSelection(selection, focus, focus)
          : withMappedTextSelection(selection, range.anchor, focus);
      }

      return withMappedTextSelection(selection, range.anchor, range.focus);
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

/** @internal */
export const withLandedMarks = (
  editor: Editor,
  selection: Selection,
  value: EditorDocumentValue,
  root: RootKey
): Selection => {
  if (!SelectionApi.isText(selection) || !selection.marks) return selection;

  const marks = selectionSchema(editor).landTextPropertiesAt(selection.marks, {
    path: selection.focus.path,
    root: pointRoot(selection.focus, root),
    value,
  });

  return marks === selection.marks
    ? selection
    : Object.freeze({ ...selection, marks });
};

const isSettledCaret = (
  value: Selection | SettledCaret
): value is SettledCaret => value !== null && Object.hasOwn(value, 'session');

const pointAfterOwner = (
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  owner: Readonly<{ path: Path; root: RootKey }>
): Selection => {
  if (change.deleteRoots.has(owner.root)) return null;
  const { to } = valueRootIndex(before, owner.root).nodeRange(owner.path);
  const mapped = mapInternalDocumentChangePosition(
    change,
    owner.root,
    to,
    1,
    undefined
  );

  if (mapped == null) return null;
  const document = valueRootIndex(after, owner.root);
  const point = document.pointAt(mapped, 1) ?? document.pointAt(mapped, -1);

  if (!point) return null;
  const at = publicPoint(point, owner.root, owner.root !== 'main');

  return { anchor: at, focus: at, kind: 'text' };
};

/** @internal */
export const landAfterRemovedHolder = (
  editor: Editor,
  caret: SettledCaret,
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue
): SettledCaret | null => {
  const schema = selectionSchema(editor);
  const owner = caret.inSetRoot
    ? schema.findRootOwner(caret.root, before)
    : null;

  if (!owner) return null;

  return landCaret(
    valueSite(schema, () => after),
    caret,
    {
      root: owner.root,
      selection: pointAfterOwner(change, before, after, owner),
    }
  );
};

const landSetSelection = (
  schema: InternalEditorSchemaApi,
  previous: SettledCaret,
  context: EditorSelectionMapContext,
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue
): Readonly<{ root: RootKey; selection: Selection }> | undefined => {
  const { root, selection } = previous;

  if (!previous.inSetRoot || !selection || selection.kind === 'record') {
    return undefined;
  }
  const landAfterHolder = () => {
    const owner = schema.findRootOwner(root, before);

    return owner
      ? {
          root: owner.root,
          selection: pointAfterOwner(change, before, after, owner),
        }
      : undefined;
  };

  if (change.deleteRoots.has(root)) return landAfterHolder();
  const slots = (() => {
    if (typeof selection.kind !== 'string') {
      const range = selection as Range;

      return collectCoveredTopLevelSlots(range.anchor.path, range.focus.path);
    }

    switch (selection.kind) {
      case 'node': {
        return [...new Set(selection.paths.map((path) => path[0] ?? 0))];
      }
      case 'grid': {
        return [
          ...new Set([
            selection.anchorCellPath[0] ?? 0,
            selection.focusCellPath[0] ?? 0,
          ]),
        ];
      }
      case 'multi-range': {
        return [
          ...new Set(
            selection.ranges.flatMap((range) =>
              collectCoveredTopLevelSlots(range.anchor.path, range.focus.path)
            )
          ),
        ];
      }
      case 'text': {
        return collectCoveredTopLevelSlots(
          selection.anchor.path,
          selection.focus.path
        );
      }
      default: {
        const _exhaustive: never = selection;

        return _exhaustive;
      }
    }
  })();
  const removed = (slot: number) =>
    context.mapPath([slot], { deletion: 'drop' }) === null;

  if (!slots.every(removed)) return undefined;
  const holder = schema.findRootOwner(root, after);

  return holder
    ? {
        root: holder.root,
        selection: holderSelection(holder.root, holder.path),
      }
    : landAfterHolder();
};

/** @internal */
export const mapSelectionThroughChange = (
  editor: Editor,
  from: Selection | SettledCaret,
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  fallbackRoot: RootKey,
  options: SelectionMappingOptions = {}
): SettledCaret => {
  const schema = selectionSchema(editor);
  const previous = isSettledCaret(from)
    ? from
    : carryCaret(
        valueSite(schema, () => before),
        NO_CARET,
        {
          root: (from && SelectionApi.root(from)) ?? fallbackRoot,
          selection: from,
        }
      );
  const { selection } = previous;

  if (!selection || change.empty) return previous;

  const root = SelectionApi.root(selection) ?? previous.root;

  if (SelectionApi.isRecord(selection)) {
    const droppedIds = new Set<string>();
    const v4Steps = getV4Steps(change);

    if (v4Steps) {
      for (const step of v4Steps) {
        if (
          step.op !== 'patch_record' ||
          step.recordSet !== selection.recordSet
        ) {
          continue;
        }
        if (step.action === 'drop') {
          droppedIds.add(step.id);
        } else {
          droppedIds.delete(step.id);
        }
      }
    } else {
      for (const step of getV4RecordSteps(change)) {
        if (step.recordSet !== selection.recordSet) continue;
        if (step.action === 'drop') {
          droppedIds.add(step.id);
        } else {
          droppedIds.delete(step.id);
        }
      }
    }

    const immutableOps = getInternalDocumentChangeRecords(change).get(
      selection.recordSet
    );

    if (immutableOps) {
      for (const [id, json] of immutableOps) {
        if (json === null) {
          droppedIds.add(id);
        } else {
          droppedIds.delete(id);
        }
      }
    }

    const afterStore = getValueRecords(after);
    const nextRecordSelection = filterRecordSelectionIds(
      selection,
      (id) =>
        !droppedIds.has(id) && hasRecord(afterStore, selection.recordSet, id)
    );
    const site = valueSite(schema, () => after);

    if (nextRecordSelection) {
      assertSelectionSupported(editor, nextRecordSelection, after, root);
    }

    return carryCaret(site, previous, { root, selection: nextRecordSelection });
  }

  const context = createMapContext(
    change,
    before,
    after,
    root,
    options.runtimeIndexes
  );
  const site = valueSite(schema, () => after);

  if (SelectionApi.isNode(selection)) {
    if (
      selection.paths.some(
        (path) => !rawNodeAt(valueRootIndex(before, root), path)
      )
    ) {
      return carryCaret(site, previous, { root, selection: null });
    }
  } else if (SelectionApi.isGrid(selection)) {
    const beforeDoc = valueRootIndex(before, root);

    if (
      !rawNodeAt(beforeDoc, selection.anchorCellPath) ||
      !rawNodeAt(beforeDoc, selection.focusCellPath)
    ) {
      return carryCaret(site, previous, { root, selection: null });
    }
  } else if (SelectionApi.isMultiRange(selection)) {
    const document = valueRootIndex(before, root);

    try {
      for (const range of selection.ranges) {
        if (
          pointRoot(range.anchor, root) !== root ||
          pointRoot(range.focus, root) !== root
        ) {
          throw new Error(
            'An editor selection range cannot cross document roots.'
          );
        }
        document.positionAt(range.anchor);
        document.positionAt(range.focus);
      }
    } catch {
      return carryCaret(site, previous, { root, selection: null });
    }
  } else if (RangeApi.isRange(selection)) {
    const rangeRoot = pointRoot(selection.anchor, root);

    if (pointRoot(selection.focus, rangeRoot) !== rangeRoot) {
      throw new Error('An editor selection range cannot cross document roots.');
    }

    try {
      const document = valueRootIndex(before, rangeRoot);

      document.positionAt(selection.anchor);
      document.positionAt(selection.focus);
    } catch {
      return carryCaret(site, previous, { root, selection: null });
    }
  }

  const landed = landSetSelection(
    schema,
    previous,
    context,
    change,
    before,
    after
  );

  if (landed) {
    if (landed.selection) {
      assertSelectionSupported(editor, landed.selection, after, landed.root);
    }

    return landCaret(site, previous, landed);
  }

  const result = withLandedMarks(
    editor,
    settleSelectionMode(
      selectionSchema(editor),
      mapSelectionWithContext(selection, context, options),
      valueRootIndex(after, root)
    ),
    after,
    root
  );

  if (result) {
    assertSelectionSupported(editor, result, after, root);
  }

  return carryCaret(site, previous, { root, selection: result });
};

const detachedSelectionContext = (schema: InternalEditorSchemaApi) =>
  Object.freeze({ getSchema: () => schema }) as unknown as Editor;

/** Map one persisted selection without a live editor runtime. @internal */
export const mapDetachedSelectionThroughChange = (
  schema: InternalEditorSchemaApi,
  selection: Selection,
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  fallbackRoot: RootKey,
  options: SelectionMappingOptions = {}
): Selection =>
  mapSelectionThroughChange(
    detachedSelectionContext(schema),
    selection,
    change,
    before,
    after,
    fallbackRoot,
    options
  ).selection;

/** Validate one persisted selection without a live editor runtime. @internal */
export const assertDetachedSelectionSupported = (
  schema: InternalEditorSchemaApi,
  selection: unknown,
  document: EditorDocumentValue,
  fallbackRoot: RootKey = 'main'
) =>
  assertSelectionSupported(
    detachedSelectionContext(schema),
    selection,
    document,
    fallbackRoot
  );
