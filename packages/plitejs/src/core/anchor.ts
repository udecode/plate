import type {
  BaseEditor,
  AnyEditor as Editor,
  EditorDocumentValue,
  RootKey,
  NodeKey,
  EditorAnchorApi,
} from '../interfaces/editor';
import { LocationApi } from '../interfaces/location';
import { PathApi, type Path } from '../interfaces/path';
import { PointApi, type Point } from '../interfaces/point';
import { RangeApi, type Range } from '../interfaces/range';
import type { Text } from '../interfaces/text';
import { getDefined } from '../internal/get-defined';
import { assertDocumentRootKey } from '../internal/root-location';
import { getNodeKeyForNode } from '../utils/node-keys';
import { createDocumentViewAnchor } from './anchor-document-view';
import {
  changeCoversSourceRange,
  mapAnchorEndpoints,
  mapAnchorPosition,
} from './anchor-map';
import {
  ANCHOR_RUNTIME_IDS,
  ANCHOR_STORED_RESOLVERS,
  type Anchor,
  type AnchorAssociation,
  type AnchorDeletionPolicy,
  type AnchorOptions,
  type AnchorValue,
  type HistoryRangeAnchor,
  type RangeAnchorAssociation,
  type ReadonlyAnchor,
  assertAnchorView,
  cloneAnchorValue,
  freezeAnchorValue,
  getAnchorRuntimeId,
  hasRoot,
  indexedRoot,
  normalizeCapturedRangeRoot,
  resolveAnchorRoot,
  resolveStoredAnchor,
  rootNodes,
  withPublicPointRoot,
} from './anchor-shared';
import {
  type AnchorChangeContext,
  type AnchorRestoreTag,
  getAnchorRootIndex,
  getAnchorStateValue,
  type ReadonlyCommitAnchor,
  RECOVERY_AFTER_A,
  RECOVERY_AFTER_A_FORWARD,
  RECOVERY_AFTER_B,
  RECOVERY_AFTER_B_FORWARD,
  RECOVERY_ASSOCIATION_BACKWARD,
  RECOVERY_ASSOCIATION_FORWARD,
  RECOVERY_ASSOCIATION_INWARD,
  RECOVERY_ASSOCIATION_OUTWARD,
  RECOVERY_ASSOCIATION_SHIFT,
  RECOVERY_BEFORE_A,
  RECOVERY_BEFORE_A_FORWARD,
  RECOVERY_BEFORE_B,
  RECOVERY_BEFORE_B_FORWARD,
  RECOVERY_FLAGS,
  RECOVERY_ID,
  RECOVERY_INCLUDE_ROOT_A,
  RECOVERY_INCLUDE_ROOT_B,
  RECOVERY_KIND_PATH,
  RECOVERY_KIND_POINT,
  RECOVERY_KIND_RANGE,
  RECOVERY_NULL_POSITION,
  RECOVERY_PATH_MODE_BOUNDARY,
  RECOVERY_PATH_MODE_NODE,
  RECOVERY_PATH_MODE_ROOT,
  RECOVERY_PATH_MODE_SHIFT,
  RECOVERY_ROOT,
  subscribeAnchorState,
} from './anchor-state';
import {
  mapFromAuthoredView,
  mapToAuthoredView,
  withStoredAuthoredRead,
} from './authored-runtime';
import {
  DocumentChange,
  getAuthoritativeV4Steps,
  getInternalDocumentRootChange,
  getV4Steps,
  isDocumentRangeReplacementSlice,
  isLoweredV4DocumentChange,
  valueRootIndex,
} from './change/document-change';
import { DocumentIndex, nodeAtPath } from './change/document-index';
import { jsonEqual } from './change/json';
import { getRangeEndpointAssociations } from './change/range-association';
import { coversContent } from './change/range-content';
import type { JsonEditorValue, JsonNode } from './change/tokens';
import { getEditorDocumentValue } from './document-revisions';
import {
  assertNoDocumentViewRead,
  getDocumentViewDocument,
  isDocumentView,
} from './document-view-read';
import { withEditorRootChildren } from './draft-selection';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  getEditorSchema,
} from './editor-runtime';
import {
  registerScopedTransactionAnchor,
  getEditorUpdateRoot,
} from './owner-store';
import { withEditorDocumentProjection } from './projection-index';
import {
  assertPublicLocationRoot,
  assertPublicRootKey,
  toPublicRoot,
} from './public-root';

export {
  getAnchorRuntimeId,
  resolveStoredAnchor,
  type Anchor,
  type AnchorAssociation,
  type AnchorDeletionPolicy,
  type AnchorOptions,
  type AnchorValue,
  type HistoryRangeAnchor,
  type RangeAnchorAssociation,
  type ReadonlyAnchor,
};

const readStoredAnchorValue = (editor: Editor): JsonEditorValue => {
  const runtimeEditor = getEditorRuntimeOwner(editor);

  return isDocumentView(editor)
    ? readValue(editor)
    : ((getAnchorStateValue(runtimeEditor) as JsonEditorValue | undefined) ??
        withEditorDocumentProjection(runtimeEditor, undefined, () =>
          readValue(runtimeEditor)
        ));
};

/** Capture a stored range and its document snapshot for an existing range anchor. */
export const captureHistoryAnchor = (
  editor: Editor,
  anchor: Anchor<Range>
): HistoryRangeAnchor | null => {
  const runtimeEditor = getEditorRuntimeOwner(editor);

  if (!isDocumentView(editor)) assertNoDocumentViewRead(runtimeEditor);
  const range = resolveStoredAnchor(anchor);

  if (!range) return null;

  const root = anchor.root ?? 'main';
  const sourceValue = readStoredAnchorValue(editor);

  if (!hasRoot(sourceValue, root)) return null;

  const schema = getEditorSchema(runtimeEditor);
  const voidTypes = schema
    .getVocabulary()
    .elementTypes.filter((type) =>
      schema.isVoid({ children: [{ text: '' }], type })
    );

  return Object.freeze({
    association: anchor.association,
    deletion: anchor.deletion,
    range: cloneAnchorValue(range) as Range,
    ...(anchor.root ? { root: anchor.root } : {}),
    value: sourceValue,
    ...(voidTypes.length > 0 ? { voidTypes: Object.freeze(voidTypes) } : {}),
  });
};

/**
 * Test whether a change removed a range as part of a larger atomic replacement.
 * A `nearest` anchor on that range lands on replacement content unrelated to
 * the range.
 */
export const isRangeReplacedAsSlice = (
  change: DocumentChange,
  before: Pick<EditorDocumentValue, 'children' | 'roots'>,
  range: Range,
  root: string | undefined
) => {
  const rootKey = root ?? 'main';
  const value = before as JsonEditorValue;
  if (!hasRoot(value, rootKey)) return false;
  try {
    return isDocumentRangeReplacementSlice(change, rootKey, () => {
      const index = valueRootIndex(value, rootKey);

      return [index.positionAt(range.anchor), index.positionAt(range.focus)];
    });
  } catch {
    return false;
  }
};

/** Map a saved history range anchor through a committed change against its tracked snapshot. */
export const mapHistoryAnchor = (
  saved: HistoryRangeAnchor,
  change: DocumentChange
): HistoryRangeAnchor | null => {
  const root = saved.root ?? 'main';

  if (root !== 'main' && change.deleteRoots.has(root)) return null;
  if (change.empty) return saved;

  let nextValue: JsonEditorValue;

  try {
    nextValue = change.apply(saved.value);
  } catch {
    return null;
  }

  if (!hasRoot(nextValue, root)) return null;
  if (!getInternalDocumentRootChange(change, root)) {
    return Object.freeze({
      ...saved,
      value: nextValue,
    });
  }

  const beforeDocument = valueRootIndex(saved.value, root);
  const afterDocument = valueRootIndex(nextValue, root);
  const wasCollapsed = PointApi.equals(saved.range.anchor, saved.range.focus);
  const beforeAnchorPos = beforeDocument.positionAt(saved.range.anchor);
  const beforeFocusPos = beforeDocument.positionAt(saved.range.focus);
  const [anchorSide, focusSide] = getRangeEndpointAssociations(
    wasCollapsed
      ? 'collapsed'
      : beforeAnchorPos <= beforeFocusPos
        ? 'forward'
        : 'backward',
    saved.association
  );
  const associations = [anchorSide, focusSide] as const;
  const endpoints = [saved.range.anchor, saved.range.focus] as const;
  const includeRoots = [
    saved.range.anchor.root !== undefined,
    saved.range.focus.root !== undefined,
  ] as const;
  const rootOption = saved.root ? { root: saved.root } : {};
  const { mappedPoints, replacement, v4AllResolved, v4RangeDeleted } =
    mapAnchorEndpoints<Point>({
      associations,
      beforeDocument,
      beforeValue: saved.value,
      change,
      deletion: saved.deletion,
      endpoints,
      fallbackPoint: (index) => {
        const mappedPos = mapAnchorPosition(
          change,
          index === 0 ? beforeAnchorPos : beforeFocusPos,
          associations[index],
          saved.deletion,
          rootOption.root
        );

        if (mappedPos == null) return null;

        const resolved = afterDocument.pointAt(mappedPos, associations[index]);

        return resolved
          ? withPublicPointRoot(resolved, root, includeRoots[index])
          : null;
      },
      getAfterDocument: () => afterDocument,
      includeRoots,
      nextValue,
      root,
      sourceFrom: beforeAnchorPos,
      sourceTo: beforeFocusPos,
      targetWasExpanded: !wasCollapsed,
      useChangedRangesOptimization: false,
      v4Steps: getAuthoritativeV4Steps(change),
      wrapPoint: (point) => point,
    });

  const mappedAnchor = mappedPoints[0];
  const mappedFocus = mappedPoints[1];

  if (!mappedAnchor || !mappedFocus) return null;

  let nextRange: Range = { anchor: mappedAnchor, focus: mappedFocus };

  if (!wasCollapsed && !replacement) {
    const afterAnchorPos = afterDocument.positionAt(mappedAnchor);
    const afterFocusPos = afterDocument.positionAt(mappedFocus);
    const sourceMin = Math.min(beforeAnchorPos, beforeFocusPos);
    const sourceMax = Math.max(beforeAnchorPos, beforeFocusPos);
    const afterMin = Math.min(afterAnchorPos, afterFocusPos);
    const afterMax = Math.max(afterAnchorPos, afterFocusPos);
    const crossed =
      afterAnchorPos === afterFocusPos ||
      (beforeAnchorPos < beforeFocusPos && afterAnchorPos > afterFocusPos) ||
      (beforeAnchorPos > beforeFocusPos && afterAnchorPos < afterFocusPos);
    const voidTypes = saved.voidTypes?.length ? new Set(saved.voidTypes) : null;
    const contentSchema = {
      isVoid: (node: unknown) => {
        if (
          voidTypes === null ||
          typeof node !== 'object' ||
          node === null ||
          !('children' in node)
        ) {
          return false;
        }
        const { type } = node as { type?: unknown };

        return typeof type === 'string' && voidTypes.has(type);
      },
    };
    const deleted =
      v4RangeDeleted ||
      crossed ||
      (!v4AllResolved &&
        changeCoversSourceRange(change, root, sourceMin, sourceMax)) ||
      (coversContent(beforeDocument, sourceMin, sourceMax, contentSchema) &&
        !coversContent(afterDocument, afterMin, afterMax, contentSchema));

    if (deleted) {
      if (saved.deletion === 'drop') return null;

      const startPoint =
        beforeAnchorPos <= beforeFocusPos ? mappedAnchor : mappedFocus;

      nextRange = {
        anchor: withPublicPointRoot(startPoint, root, includeRoots[0]),
        focus: withPublicPointRoot(startPoint, root, includeRoots[1]),
      };
    }
  }

  return Object.freeze({
    ...saved,
    range: nextRange,
    value: nextValue,
  });
};

/**
 * Restore a history range anchor under its prior runtime ID when no live anchor
 * holds that ID, so redoing a step that moved the released anchor moves this one.
 */
export const restoreHistoryAnchor = (
  editor: Editor,
  saved: HistoryRangeAnchor,
  options: AnchorOptions<Range>,
  runtimeId: number | null
): Anchor<Range> | null => {
  assertPublicRootKey(saved.root);
  assertPublicRootKey(options.root);
  const runtimeEditor = getEditorRuntimeOwner(editor);

  if (!isDocumentView(editor)) assertNoDocumentViewRead(runtimeEditor);

  const root = saved.root ?? options.root ?? 'main';
  assertDocumentRootKey(root);
  const sourceValue = readStoredAnchorValue(editor);

  if (!hasRoot(sourceValue, root)) return null;

  const document = getAnchorRootIndex(
    runtimeEditor,
    sourceValue as EditorDocumentValue,
    root
  );

  try {
    document.positionAt(saved.range.anchor);
    document.positionAt(saved.range.focus);
  } catch {
    return null;
  }

  assertPublicLocationRoot(saved.range);

  return withStoredAuthoredRead(editor, () =>
    createAnchor(
      editor,
      saved.range,
      {
        ...options,
        ...(saved.root ? { root: saved.root } : {}),
      },
      runtimeId ?? undefined,
      root
    )
  );
};

/** @internal */
export const createEditorAnchorApi = (
  getEditor: () => Editor
): EditorAnchorApi => {
  const resolveEditor = () => {
    const editor = getEditor();

    if (!isDocumentView(editor)) assertNoDocumentViewRead(editor);

    return editor;
  };

  return <TValue extends AnchorValue>(
    value: TValue,
    options?: AnchorOptions<TValue>
  ) => {
    const editor = resolveEditor();

    assertPublicLocationRoot(value);
    assertPublicRootKey(options?.root);
    return createAnchor(editor, value, options);
  };
};

type PointState = {
  includeRoot: boolean;
  point: Point;
  nodeKey: NodeKey | null;
};

type MappedPoint = {
  point: Point;
  runtimeStable: boolean;
};

const nodeKeyAt = (editor: Editor, root: string, path: Path) =>
  withEditorRootChildren(editor, root, () =>
    getEditorRuntime(editor).getNodeKey(path)
  );

const pathOfNodeKey = (editor: Editor, root: string, nodeKey: NodeKey) =>
  withEditorRootChildren(editor, root, () =>
    getEditorRuntime(editor).getPathByNodeKey(nodeKey)
  );

const readValue = (editor: Editor) =>
  getEditorDocumentValue(editor) as JsonEditorValue;

// A document view renders its own document. An anchor's source position
// applies there only to nodes both documents share, which keep their identity.
const findNodePathInRoot = (
  nodes: readonly JsonNode[],
  target: JsonNode,
  prefix: Path = []
): Path | null => {
  for (let index = 0; index < nodes.length; index += 1) {
    const candidate = nodes[index];
    const nextPath = [...prefix, index];

    if (candidate === target) return nextPath;
    if (
      candidate &&
      'children' in candidate &&
      Array.isArray(candidate.children)
    ) {
      const nested = findNodePathInRoot(
        candidate.children as readonly JsonNode[],
        target,
        nextPath
      );

      if (nested) return nested;
    }
  }

  return null;
};

const toViewValue = (
  editor: Editor,
  root: string,
  view: Editor | undefined,
  value: AnchorValue | null
): AnchorValue | null => {
  if (!view || value === null) return value;
  // A preview reads the stored document with its pending changes decided.
  if (!isDocumentView(view)) return mapToAuthoredView(view, root, value);

  const sourceNodes = rootNodes(
    withEditorDocumentProjection(editor, undefined, () => readValue(editor)),
    root
  );
  const toViewPath = (path: Path): Path | null => {
    let node: JsonNode;

    try {
      node = nodeAtPath(sourceNodes, path);
    } catch {
      return null;
    }

    if (root === getEditorRuntimeRoot(view)) {
      return view.read.nodes.path(node as never) ?? null;
    }

    const viewDocument = getDocumentViewDocument(view) as
      | JsonEditorValue
      | undefined;

    return viewDocument
      ? findNodePathInRoot(rootNodes(viewDocument, root), node)
      : null;
  };
  const toViewPoint = (point: Point): Point | null => {
    const path = toViewPath(point.path);

    return path ? { ...point, path } : null;
  };

  if (PathApi.isPath(value)) return toViewPath(value);
  if (PointApi.isPoint(value)) return toViewPoint(value);

  const anchor = toViewPoint(value.anchor);
  const focus = toViewPoint(value.focus);

  return anchor && focus ? { ...value, anchor, focus } : null;
};

const isTextNode = (node: JsonNode): node is JsonNode & Text =>
  typeof node.text === 'string';

const mapTextOffset = (
  source: JsonNode & Text,
  current: JsonNode & Text,
  offset: number,
  association: -1 | 1,
  deletion: AnchorDeletionPolicy,
  context: AnchorChangeContext | undefined,
  root: string,
  identity: readonly unknown[]
) => {
  if (source.text === current.text) {
    return Math.min(offset, current.text.length);
  }

  const prepare = () => {
    const before = { children: [source] } satisfies JsonEditorValue;
    const after = { children: [current] } satisfies JsonEditorValue;

    return {
      after: DocumentIndex.fromValue(after.children),
      before: DocumentIndex.fromValue(before.children),
      change: DocumentChange.between(before, after),
    };
  };
  const mapping = context
    ? context.memoize(
        JSON.stringify(['text-pair-change', root, identity]),
        prepare
      )
    : prepare();
  const position = mapping.before.positionAt({ offset, path: [0] });
  const mapped = mapAnchorPosition(
    mapping.change,
    position,
    association,
    deletion
  );

  return mapped == null
    ? null
    : (mapping.after.pointAt(mapped, association)?.offset ?? null);
};

const createPointState = (
  editor: Editor,
  value: JsonEditorValue,
  point: Point,
  root: RootKey,
  document = indexedRoot(value, root)
): PointState => {
  const localPoint = { offset: point.offset, path: [...point.path] };

  document.positionAt(localPoint);

  return {
    includeRoot: point.root !== undefined,
    point: localPoint,
    nodeKey: nodeKeyAt(editor, root, point.path),
  };
};

/** Create one root-aware anchor mapped by canonical document changes. */
export function createAnchor<TValue extends AnchorValue>(
  editor: BaseEditor<any, any>,
  value: TValue,
  rawOptions?: Omit<AnchorOptions<TValue>, 'root'> &
    Readonly<{ root?: RootKey }>,
  runtimeId?: number,
  explicitRoot?: string,
  onRelease?: () => void
): Anchor<TValue> {
  const viewEditor = editor as Editor;
  const options = {
    deletion: 'nearest',
    ...rawOptions,
  } as Omit<AnchorOptions<TValue>, 'root'> & Readonly<{ root?: RootKey }>;

  if (isDocumentView(viewEditor)) {
    return createDocumentViewAnchor(viewEditor, value, options, explicitRoot);
  }

  const runtimeEditor = getEditorRuntimeOwner(viewEditor);
  const kind = LocationApi.isPath(value)
    ? 'path'
    : PointApi.isPoint(value)
      ? 'point'
      : RangeApi.isRange(value)
        ? 'range'
        : null;

  if (!kind) throw new Error('Anchor value must be a path, point, or range.');

  const rawCapturedValue = cloneAnchorValue(value) as AnchorValue;
  const rawPointValue = kind === 'point' ? (rawCapturedValue as Point) : null;
  const rawRangeValue = kind === 'range' ? (rawCapturedValue as Range) : null;

  const root = resolveAnchorRoot(
    explicitRoot,
    options.root,
    getEditorUpdateRoot(viewEditor),
    rawPointValue,
    rawRangeValue
  );
  const normalizedRawValue = rawRangeValue
    ? normalizeCapturedRangeRoot(rawRangeValue, root)
    : rawCapturedValue;

  const association =
    options.association ?? (kind === 'range' ? 'inward' : 'forward');
  const capturedValue = mapFromAuthoredView(
    viewEditor,
    root,
    normalizedRawValue,
    association,
    options.deletion
  );
  const pathValue = kind === 'path' ? (capturedValue as Path | null) : null;
  const pointValue = kind === 'point' ? (capturedValue as Point | null) : null;
  const rangeValue = kind === 'range' ? (capturedValue as Range | null) : null;
  let sourceValue = readStoredAnchorValue(viewEditor);
  let released = false;
  let current: AnchorValue | null =
    pathValue?.length === 0 && !hasRoot(sourceValue, root)
      ? null
      : capturedValue;
  const sourceDocument = getAnchorRootIndex(
    runtimeEditor,
    sourceValue as EditorDocumentValue,
    root
  );
  const readStored = <T>(read: () => T): T =>
    withEditorDocumentProjection(runtimeEditor, undefined, read);
  let pathNodeKey = pathValue
    ? readStored(() => {
        try {
          return nodeKeyAt(runtimeEditor, root, pathValue);
        } catch {
          return null;
        }
      })
    : null;
  const pathMode =
    pathValue?.length === 0
      ? 'root'
      : pathValue && !pathNodeKey
        ? 'boundary'
        : 'node';
  let pathBoundaryParentNodeKey =
    pathMode === 'boundary' && pathValue && pathValue.length > 1
      ? readStored(() => {
          try {
            return nodeKeyAt(runtimeEditor, root, pathValue.slice(0, -1));
          } catch {
            return null;
          }
        })
      : null;
  if (pathValue && pathMode !== 'root') {
    if (pathMode === 'node') {
      sourceDocument.nodeRange(pathValue);
    } else {
      sourceDocument.childPosition(
        pathValue.slice(0, -1),
        getDefined(pathValue.at(-1))
      );
    }
  }
  let pointStates = readStored(() =>
    pointValue
      ? [
          createPointState(
            runtimeEditor,
            sourceValue,
            pointValue,
            root,
            sourceDocument
          ),
        ]
      : rangeValue
        ? [
            createPointState(
              runtimeEditor,
              sourceValue,
              rangeValue.anchor,
              root,
              sourceDocument
            ),
            createPointState(
              runtimeEditor,
              sourceValue,
              rangeValue.focus,
              root,
              sourceDocument
            ),
          ]
        : []
  );
  const checkpoints: Array<{
    current: AnchorValue | null;
    pointStates: PointState[];
    pathBoundaryParentNodeKey: NodeKey | null;
    pathNodeKey: NodeKey | null;
  }> = [];

  const recoveryAssociation =
    association === 'backward'
      ? RECOVERY_ASSOCIATION_BACKWARD
      : association === 'forward'
        ? RECOVERY_ASSOCIATION_FORWARD
        : association === 'inward'
          ? RECOVERY_ASSOCIATION_INWARD
          : RECOVERY_ASSOCIATION_OUTWARD;
  const recoveryKind =
    kind === 'path'
      ? RECOVERY_KIND_PATH
      : kind === 'point'
        ? RECOVERY_KIND_POINT
        : RECOVERY_KIND_RANGE;
  const recoveryPathMode =
    pathMode === 'root'
      ? RECOVERY_PATH_MODE_ROOT
      : pathMode === 'node'
        ? RECOVERY_PATH_MODE_NODE
        : RECOVERY_PATH_MODE_BOUNDARY;
  const baseRecoveryFlags =
    recoveryKind |
    (recoveryPathMode << RECOVERY_PATH_MODE_SHIFT) |
    (recoveryAssociation << RECOVERY_ASSOCIATION_SHIFT);
  const encodeRecoveryPoint = (
    document: DocumentIndex,
    state: PointState,
    memoize: <T>(
      phase: 'after' | 'before',
      nodeKey: NodeKey | null,
      path: readonly number[],
      pointOffset: number,
      read: () => T
    ) => T,
    phase: 'after' | 'before'
  ) =>
    memoize(
      phase,
      state.nodeKey,
      state.point.path,
      state.point.offset,
      (): readonly [number, -1 | 1] => {
        const position = document.positionAt(state.point);
        const backward = document.pointAt(position, -1);

        if (backward && PointApi.equals(backward, state.point)) {
          return [position, -1];
        }
        const forward = document.pointAt(position, 1);

        if (forward && PointApi.equals(forward, state.point)) {
          return [position, 1];
        }
        throw new Error('Cannot encode anchor point recovery.');
      }
    );
  const recoveryPathPosition = (
    anchorValue: AnchorValue | null,
    document: DocumentIndex
  ) => {
    if (anchorValue === null) return RECOVERY_NULL_POSITION;
    if (pathMode === 'root') return 0;
    const path = anchorValue as Path;

    return pathMode === 'node'
      ? document.nodeRange(path).from
      : document.childPosition(path.slice(0, -1), getDefined(path.at(-1)));
  };
  const appendHistoryRecovery = (
    data: Int32Array,
    offset: number,
    id: number,
    rootIndex: number,
    beforeDocument: DocumentIndex,
    afterDocument: DocumentIndex,
    memoize: <T>(
      phase: 'after' | 'before',
      nodeKey: NodeKey | null,
      path: readonly number[],
      pointOffset: number,
      read: () => T
    ) => T
  ) => {
    const checkpoint = checkpoints.at(-1);

    if (!checkpoint) return false;
    let flags = baseRecoveryFlags;
    let beforeA = RECOVERY_NULL_POSITION;
    let beforeB = RECOVERY_NULL_POSITION;
    let afterA = RECOVERY_NULL_POSITION;
    let afterB = RECOVERY_NULL_POSITION;

    if (kind === 'path') {
      beforeA = recoveryPathPosition(checkpoint.current, beforeDocument);
    } else {
      const beforeStates = checkpoint.pointStates;

      if (checkpoint.current && beforeStates[0]) {
        const [position, side] = encodeRecoveryPoint(
          beforeDocument,
          beforeStates[0],
          memoize,
          'before'
        );

        beforeA = position;
        if (beforeStates[0].includeRoot) flags |= RECOVERY_INCLUDE_ROOT_A;
        if (side === 1) {
          flags |= RECOVERY_BEFORE_A_FORWARD;
        }
      }
      if (kind === 'range' && checkpoint.current && beforeStates[1]) {
        const [position, side] = encodeRecoveryPoint(
          beforeDocument,
          beforeStates[1],
          memoize,
          'before'
        );

        beforeB = position;
        if (beforeStates[1].includeRoot) flags |= RECOVERY_INCLUDE_ROOT_B;
        if (side === 1) {
          flags |= RECOVERY_BEFORE_B_FORWARD;
        }
      }
    }

    if (kind === 'path') {
      afterA = recoveryPathPosition(current, afterDocument);
    } else {
      if (current && pointStates[0]) {
        const [position, side] = encodeRecoveryPoint(
          afterDocument,
          pointStates[0],
          memoize,
          'after'
        );

        afterA = position;
        if (pointStates[0].includeRoot) flags |= RECOVERY_INCLUDE_ROOT_A;
        if (side === 1) {
          flags |= RECOVERY_AFTER_A_FORWARD;
        }
      }
      if (kind === 'range' && current && pointStates[1]) {
        const [position, side] = encodeRecoveryPoint(
          afterDocument,
          pointStates[1],
          memoize,
          'after'
        );

        afterB = position;
        if (pointStates[1].includeRoot) flags |= RECOVERY_INCLUDE_ROOT_B;
        if (side === 1) {
          flags |= RECOVERY_AFTER_B_FORWARD;
        }
      }
    }

    data[offset + RECOVERY_ID] = id;
    data[offset + RECOVERY_ROOT] = rootIndex;
    data[offset + RECOVERY_FLAGS] = flags;
    data[offset + RECOVERY_BEFORE_A] = beforeA;
    data[offset + RECOVERY_BEFORE_B] = beforeB;
    data[offset + RECOVERY_AFTER_A] = afterA;
    data[offset + RECOVERY_AFTER_B] = afterB;

    return true;
  };
  const isFallback = () =>
    kind === 'path' &&
    current !== null &&
    (pathMode === 'root' ||
      (pathMode === 'boundary' && !pathBoundaryParentNodeKey));
  const restoreHistoryRecovery = (
    data: Int32Array,
    offset: number,
    target: 'after' | 'before',
    documentValue: EditorDocumentValue,
    memoize: <T>(position: number, tag: AnchorRestoreTag, read: () => T) => T
  ) => {
    const before = target === 'before';
    const first =
      data[offset + (before ? RECOVERY_BEFORE_A : RECOVERY_AFTER_A)];
    const second =
      data[offset + (before ? RECOVERY_BEFORE_B : RECOVERY_AFTER_B)];
    const flags = data[offset + RECOVERY_FLAGS];
    const previousNodeKeys =
      kind === 'path'
        ? [pathNodeKey, pathBoundaryParentNodeKey]
        : pointStates.map((state) => state.nodeKey);
    const document = getAnchorRootIndex(runtimeEditor, documentValue, root);

    if (kind === 'path') {
      const previousFallback = isFallback();
      const restoredPath =
        first === RECOVERY_NULL_POSITION
          ? null
          : pathMode === 'root'
            ? hasRoot(documentValue, root)
              ? []
              : null
            : pathMode === 'node'
              ? memoize(first, 2, () => document.nodeStartingAt(first)?.path)
              : memoize(first, 3, () => {
                  const boundary = document.childBoundaryAt(first);

                  return boundary
                    ? [...boundary.parentPath, boundary.index]
                    : null;
                });

      current = restoredPath ? [...restoredPath] : null;
      pathNodeKey =
        pathMode === 'node' && restoredPath
          ? nodeKeyAt(runtimeEditor, root, restoredPath)
          : null;
      pathBoundaryParentNodeKey =
        pathMode === 'boundary' && restoredPath && restoredPath.length > 1
          ? nodeKeyAt(runtimeEditor, root, restoredPath.slice(0, -1))
          : null;
      sourceValue = documentValue;

      return (
        previousNodeKeys[0] !== pathNodeKey ||
        previousNodeKeys[1] !== pathBoundaryParentNodeKey ||
        previousFallback !== isFallback()
      );
    }

    const firstSideBit = before
      ? RECOVERY_BEFORE_A_FORWARD
      : RECOVERY_AFTER_A_FORWARD;
    const secondSideBit = before
      ? RECOVERY_BEFORE_B_FORWARD
      : RECOVERY_AFTER_B_FORWARD;
    const restorePoint = (
      position: number,
      sideBit: number,
      includeRootBit: number
    ) => {
      if (position === RECOVERY_NULL_POSITION) return null;
      const side = (flags & sideBit) === 0 ? -1 : 1;
      const point = memoize(position, side, () =>
        document.pointAt(position, side)
      );

      return point
        ? withPublicPointRoot(point, root, (flags & includeRootBit) !== 0)
        : null;
    };
    const restoredFirstPoint = restorePoint(
      first,
      firstSideBit,
      RECOVERY_INCLUDE_ROOT_A
    );
    const secondPoint =
      kind === 'range'
        ? restorePoint(second, secondSideBit, RECOVERY_INCLUDE_ROOT_B)
        : null;

    current =
      kind === 'point'
        ? restoredFirstPoint
        : restoredFirstPoint && secondPoint
          ? { anchor: restoredFirstPoint, focus: secondPoint }
          : null;
    const restoredPoints = current
      ? kind === 'point'
        ? [current as Point]
        : [(current as Range).anchor, (current as Range).focus]
      : [];
    pointStates = restoredPoints.map((point, index) => {
      const previous = previousNodeKeys[index];
      const previousState = pointStates[index];
      const localPoint = { offset: point.offset, path: [...point.path] };
      const nodeKey =
        previous &&
        previousState &&
        PathApi.equals(previousState.point.path, localPoint.path)
          ? previous
          : nodeKeyAt(runtimeEditor, root, localPoint.path);

      return {
        includeRoot: point.root !== undefined,
        nodeKey,
        point: localPoint,
      };
    });
    sourceValue = documentValue;

    return (
      previousNodeKeys.length !== pointStates.length ||
      previousNodeKeys.some(
        (nodeKey, index) => nodeKey !== pointStates[index]?.nodeKey
      )
    );
  };

  const syncStableNodeKeys = (nextValue: JsonEditorValue) => {
    if (current === null) {
      sourceValue = nextValue;
      return true;
    }

    if (kind === 'path') {
      if (pathMode === 'root') {
        current = hasRoot(nextValue, root) ? [] : null;
        sourceValue = nextValue;
        return true;
      }

      const stableNodeKey =
        pathMode === 'node' ? pathNodeKey : pathBoundaryParentNodeKey;
      const sourcePath =
        pathMode === 'node'
          ? (current as Path)
          : (current as Path).slice(0, -1);
      const runtimePath = stableNodeKey
        ? pathOfNodeKey(runtimeEditor, root, stableNodeKey)
        : null;

      if (!runtimePath) return false;

      try {
        const sourceNode = nodeAtPath(rootNodes(sourceValue, root), sourcePath);
        const nextNode = nodeAtPath(rootNodes(nextValue, root), runtimePath);

        if (sourceNode !== nextNode) return false;
      } catch {
        return false;
      }

      const nextPath =
        pathMode === 'node'
          ? [...runtimePath]
          : [...runtimePath, getDefined((current as Path).at(-1))];

      current = nextPath;
      sourceValue = nextValue;
      return true;
    }

    const stablePoints = pointStates.map((state) => {
      const runtimePath = state.nodeKey
        ? pathOfNodeKey(runtimeEditor, root, state.nodeKey)
        : null;

      if (!runtimePath) return null;

      try {
        const sourceNode = nodeAtPath(
          rootNodes(sourceValue, root),
          state.point.path
        );
        const nextNode = nodeAtPath(rootNodes(nextValue, root), runtimePath);

        if (sourceNode !== nextNode) return null;
      } catch {
        return null;
      }

      return { runtimePath, state };
    });

    if (stablePoints.some((entry) => entry === null)) return false;

    pointStates = stablePoints.map((entry) => {
      const stable = getDefined(entry);
      const point = {
        offset: stable.state.point.offset,
        path: [...stable.runtimePath],
      };

      return {
        ...stable.state,
        point,
      };
    });
    const points = pointStates.map((state) =>
      withPublicPointRoot(state.point, root, state.includeRoot)
    );

    if (kind === 'point') {
      if (!PointApi.equals(current as Point, points[0])) current = points[0];
    } else if (
      !PointApi.equals((current as Range).anchor, points[0]) ||
      !PointApi.equals((current as Range).focus, points[1])
    ) {
      current = { anchor: points[0], focus: points[1] };
    }
    sourceValue = nextValue;
    return true;
  };

  const runtimePathOf = (
    nodeKey: NodeKey | null,
    context: AnchorChangeContext | undefined
  ) =>
    nodeKey &&
    context?.runtimePaths !== false &&
    (!context || hasRoot(context.after, root))
      ? pathOfNodeKey(runtimeEditor, root, nodeKey)
      : null;

  const resolveMappedPoint = (
    state: PointState,
    change: DocumentChange,
    source: DocumentIndex,
    next: DocumentIndex,
    endpointAssociation: -1 | 1,
    preserveSamePathOffset: boolean,
    context?: AnchorChangeContext
  ): MappedPoint | null => {
    const runtimePath = runtimePathOf(state.nodeKey, context);
    // Skipped edits can shift absolute positions without changing this point.
    const position = mapAnchorPosition(
      change,
      source.positionAt(state.point),
      endpointAssociation,
      options.deletion,
      root
    );
    const canonicalPoint =
      position == null ? null : next.pointAt(position, endpointAssociation);
    const canonicalMapping = canonicalPoint
      ? {
          point: withPublicPointRoot(canonicalPoint, root, state.includeRoot),
          runtimeStable:
            runtimePath !== null &&
            PathApi.equals((canonicalPoint as Point).path, runtimePath),
        }
      : null;
    const canonicalMovedOffRuntimePath =
      runtimePath !== null &&
      canonicalMapping !== null &&
      !PathApi.equals(canonicalMapping.point.path, runtimePath);

    if (runtimePath) {
      const sourceNode = source.node(state.point.path);
      const currentNode = next.node(runtimePath);

      if (sourceNode === currentNode && isTextNode(currentNode)) {
        return {
          point: withPublicPointRoot(
            { offset: state.point.offset, path: runtimePath },
            root,
            state.includeRoot
          ),
          runtimeStable: true,
        };
      }
    }
    if (canonicalMovedOffRuntimePath) return canonicalMapping;

    if (runtimePath) {
      const sourceNode = source.node(state.point.path);
      const currentNode = next.node(runtimePath);

      if (isTextNode(sourceNode) && isTextNode(currentNode)) {
        if (canonicalMapping?.runtimeStable) return canonicalMapping;

        if (
          preserveSamePathOffset &&
          PathApi.equals(runtimePath, state.point.path)
        ) {
          return {
            point: withPublicPointRoot(
              {
                offset: Math.min(state.point.offset, currentNode.text.length),
                path: runtimePath,
              },
              root,
              state.includeRoot
            ),
            runtimeStable: true,
          };
        }

        const readOffset = () =>
          mapTextOffset(
            sourceNode,
            currentNode,
            state.point.offset,
            endpointAssociation,
            options.deletion,
            context,
            root,
            state.nodeKey === null
              ? ['path', state.point.path]
              : ['node', state.nodeKey]
          );
        const offset = context
          ? context.memoize(
              [
                'text-offset',
                root,
                state.nodeKey ?? state.point.path.join('.'),
                state.point.offset,
                endpointAssociation,
                options.deletion,
              ].join('\u0000'),
              readOffset
            )
          : readOffset();

        if (offset != null) {
          return {
            point: withPublicPointRoot(
              { offset, path: runtimePath },
              root,
              state.includeRoot
            ),
            runtimeStable: true,
          };
        }
      }
    }

    if (canonicalMapping) return canonicalMapping;

    return null;
  };

  const mapTo = (
    nextValue: JsonEditorValue,
    providedChange?: DocumentChange,
    context?: AnchorChangeContext
  ) => {
    if (nextValue === sourceValue) return;
    if (current == null) {
      sourceValue = nextValue;
      return;
    }

    if (!providedChange && syncStableNodeKeys(nextValue)) return;

    const change =
      providedChange ?? DocumentChange.between(sourceValue, nextValue);

    if (change.empty) {
      sourceValue = nextValue;
      return;
    }

    const getSourceDocument = () =>
      context?.beforeRoot(root) ?? indexedRoot(sourceValue, root);
    const nextDocument = () =>
      context?.afterRoot(root) ?? indexedRoot(nextValue, root);

    if (kind === 'path') {
      if (pathMode === 'root') {
        current = hasRoot(nextValue, root) ? [] : null;
        sourceValue = nextValue;
        return;
      }

      const stableNodeKey =
        pathMode === 'node' ? pathNodeKey : pathBoundaryParentNodeKey;
      const runtimePath = runtimePathOf(stableNodeKey, context);

      if (runtimePath) {
        if (pathMode === 'node') {
          current = [...runtimePath];
          sourceValue = nextValue;
          return;
        }

        try {
          const sourceParent = nodeAtPath(
            rootNodes(sourceValue, root),
            (current as Path).slice(0, -1)
          );
          const nextParent = nodeAtPath(
            rootNodes(nextValue, root),
            runtimePath
          );

          if (sourceParent === nextParent) {
            current = [...runtimePath, getDefined((current as Path).at(-1))];
            sourceValue = nextValue;
            return;
          }
        } catch {
          // Canonical position mapping below handles a replaced parent.
        }
      }

      const pathWasRemoved = (() => {
        if (pathMode !== 'node' || !current) return false;

        const nodeRange = getSourceDocument().nodeRange(current as Path);
        let removed = false;

        getInternalDocumentRootChange(change, root)?.iterChangedRanges(
          (from, to) => {
            if (from <= nodeRange.from && to >= nodeRange.to) removed = true;
          }
        );

        return removed;
      })();

      if (pathWasRemoved && options.deletion === 'drop') {
        current = null;
        pathNodeKey = null;
        pathBoundaryParentNodeKey = null;
        sourceValue = nextValue;
        return;
      }

      const path = current as Path;
      const position = mapAnchorPosition(
        change,
        pathMode === 'node'
          ? getSourceDocument().nodeRange(path).from
          : getSourceDocument().childPosition(
              path.slice(0, -1),
              getDefined(path.at(-1))
            ),
        association === 'backward' ? -1 : 1,
        options.deletion,
        root
      );
      const nextPath =
        position == null
          ? null
          : pathMode === 'boundary'
            ? (() => {
                const boundary = nextDocument().childBoundaryAt(position);

                return boundary
                  ? [...boundary.parentPath, boundary.index]
                  : null;
              })()
            : (nextDocument().nodeStartingAt(position)?.path ?? null);

      current = nextPath ? [...nextPath] : null;
      if (context?.runtimePaths !== false) {
        pathNodeKey =
          pathMode === 'node' && nextPath
            ? getNodeKeyForNode(nextDocument().node(nextPath), runtimeEditor)
            : null;
        pathBoundaryParentNodeKey =
          pathMode === 'boundary' && nextPath && nextPath.length > 1
            ? getNodeKeyForNode(
                nextDocument().node(nextPath.slice(0, -1)),
                runtimeEditor
              )
            : null;
      }
    } else {
      const beforeDocument = getSourceDocument();
      const targetWasExpanded =
        kind === 'range' &&
        !PointApi.equals(
          pointStates[0].point,
          getDefined(pointStates[1]).point
        );
      const sourceFrom = beforeDocument.positionAt(pointStates[0].point);
      const sourceTo =
        kind === 'range'
          ? beforeDocument.positionAt(getDefined(pointStates[1]).point)
          : sourceFrom;
      const associations =
        kind === 'point'
          ? ([association === 'backward' ? -1 : 1] as const)
          : getRangeEndpointAssociations(
              PointApi.equals(
                (current as Range).anchor,
                (current as Range).focus
              )
                ? 'collapsed'
                : PointApi.isBefore(
                      (current as Range).anchor,
                      (current as Range).focus
                    )
                  ? 'forward'
                  : 'backward',
              association
            );

      const v4Steps =
        context?.replace === true || !isLoweredV4DocumentChange(change)
          ? null
          : getV4Steps(change);
      const { mappedPoints, replacement, v4AllResolved, v4RangeDeleted } =
        mapAnchorEndpoints<MappedPoint>({
          associations,
          beforeDocument,
          beforeValue: sourceValue,
          change,
          deletion: options.deletion,
          endpoints: pointStates.map((state) => state.point),
          fallbackPoint: (index) => {
            const state = pointStates[index];
            const read = () =>
              resolveMappedPoint(
                state,
                change,
                getSourceDocument(),
                nextDocument(),
                associations[index],
                context?.replace === true,
                context
              );
            if (!context) return read();
            const mapped = context.memoize(
              JSON.stringify([
                'point',
                root,
                state.point.path,
                state.point.offset,
                state.nodeKey,
                state.includeRoot,
                associations[index],
                options.deletion,
              ]),
              read
            );

            return mapped
              ? {
                  ...mapped,
                  point: withPublicPointRoot(
                    mapped.point,
                    root,
                    state.includeRoot
                  ),
                }
              : null;
          },
          getAfterDocument: nextDocument,
          includeRoots: pointStates.map((state) => state.includeRoot),
          nextValue,
          root,
          sourceFrom,
          sourceTo,
          targetWasExpanded,
          useChangedRangesOptimization: true,
          v4Steps,
          wrapPoint: (point, index) => {
            const runtimePath = runtimePathOf(
              pointStates[index].nodeKey,
              context
            );

            return {
              point,
              runtimeStable:
                runtimePath !== null && PathApi.equals(point.path, runtimePath),
            };
          },
        });
      const sourceRangeWasDeleted = (() => {
        if (!targetWasExpanded || replacement !== null) return false;
        if (v4RangeDeleted) return true;

        const afterDocument = nextDocument();
        const sourceNodesKeepIdentity = pointStates.every((state) => {
          const runtimePath = runtimePathOf(state.nodeKey, context);
          if (!runtimePath) return false;

          try {
            return (
              beforeDocument.node(state.point.path) ===
              afterDocument.node(runtimePath)
            );
          } catch {
            return false;
          }
        });

        if (sourceNodesKeepIdentity) return false;

        const sourceMin = Math.min(sourceFrom, sourceTo);
        const sourceMax = Math.max(sourceFrom, sourceTo);

        if (
          !v4AllResolved &&
          changeCoversSourceRange(change, root, sourceMin, sourceMax)
        ) {
          return true;
        }

        const mappedStart = mappedPoints[0]?.point;
        const mappedEnd = mappedPoints[1]?.point;

        if (!mappedStart || !mappedEnd) return false;

        const mappedFrom = afterDocument.positionAt(mappedStart);
        const mappedTo = afterDocument.positionAt(mappedEnd);
        const schema = getEditorSchema(runtimeEditor);

        if (
          coversContent(
            afterDocument,
            Math.min(mappedFrom, mappedTo),
            Math.max(mappedFrom, mappedTo),
            schema
          )
        ) {
          return false;
        }

        return coversContent(beforeDocument, sourceMin, sourceMax, schema);
      })();
      const start = sourceFrom <= sourceTo ? 0 : 1;
      const sources =
        options.deletion === 'nearest' && sourceRangeWasDeleted && !replacement
          ? [start, start]
          : mappedPoints.map((_, index) => index);
      const points = sources.map((index) => mappedPoints[index]?.point ?? null);
      const nextPointStates = sources.map((source) => {
        const mapped = mappedPoints[source];
        if (!mapped) return null;

        const previous = pointStates[source];
        if (mapped.runtimeStable) {
          return {
            ...previous,
            point: {
              offset: mapped.point.offset,
              path: [...mapped.point.path],
            },
          };
        }

        return createPointState(
          runtimeEditor,
          nextValue,
          mapped.point,
          root,
          nextDocument()
        );
      });

      current =
        options.deletion === 'drop' && sourceRangeWasDeleted
          ? null
          : kind === 'point'
            ? points[0]
            : points[0] && points[1]
              ? { anchor: points[0], focus: points[1] }
              : null;
      pointStates = current
        ? kind === 'point'
          ? [getDefined(nextPointStates[0])]
          : [getDefined(nextPointStates[0]), getDefined(nextPointStates[1])]
        : [];
    }

    sourceValue = nextValue;
  };
  const readMappedTo = <T>(target: JsonEditorValue, read: () => T) => {
    const saved = {
      current: cloneAnchorValue(current),
      pathBoundaryParentNodeKey,
      pathNodeKey,
      pointStates,
      sourceValue,
    };

    try {
      mapTo(target);
      return read();
    } finally {
      ({
        current,
        pathBoundaryParentNodeKey,
        pathNodeKey,
        pointStates,
        sourceValue,
      } = saved);
    }
  };

  const subscription = subscribeAnchorState(
    runtimeEditor,
    {
      begin() {
        checkpoints.push({
          current: cloneAnchorValue(current),
          pointStates,
          pathBoundaryParentNodeKey,
          pathNodeKey,
        });
      },
      change(context) {
        mapTo(context.after, context.change, context);
      },
      changedSinceBegin: () =>
        !jsonEqual(getDefined(checkpoints.at(-1)).current, current),
      prepareCommit() {
        const next = {
          current,
          pathBoundaryParentNodeKey,
          pathNodeKey,
          pointStates,
          sourceValue,
        };

        return () => {
          ({
            current,
            pathBoundaryParentNodeKey,
            pathNodeKey,
            pointStates,
            sourceValue,
          } = next);
          checkpoints.length = 0;
        };
      },
      snapshotState() {
        const saved = {
          current,
          pathBoundaryParentNodeKey,
          pathNodeKey,
          pointStates: [...pointStates],
          sourceValue,
        };

        return () => {
          ({
            current,
            pathBoundaryParentNodeKey,
            pathNodeKey,
            pointStates,
            sourceValue,
          } = saved);
        };
      },
      commit(innerValue) {
        if (innerValue) mapTo(innerValue);
        checkpoints.length = 0;
      },
      discard(innerValue2) {
        const checkpoint = checkpoints.pop();

        if (checkpoint) {
          ({ current, pathBoundaryParentNodeKey, pathNodeKey, pointStates } =
            checkpoint);
          sourceValue = innerValue2;
          return;
        }

        // An anchor created inside an aborted transaction cannot safely retain a
        // location that only existed in the discarded draft.
        current = null;
        pathNodeKey = null;
        pathBoundaryParentNodeKey = null;
        pointStates = [];
        sourceValue = innerValue2;
      },
      fallback: isFallback,
      handle: () => anchor as ReadonlyCommitAnchor,
      ...(options.deletion === 'nearest'
        ? {
            history: {
              capture: appendHistoryRecovery,
              restore: restoreHistoryRecovery,
            },
          }
        : {}),
      ...(options.deletion === 'nearest' && kind === 'range'
        ? {
            move: {
              span(document, documentValue) {
                return readMappedTo(
                  documentValue as unknown as JsonEditorValue,
                  () =>
                    current &&
                    pointStates.map((state) => document.positionAt(state.point))
                );
              },
              place(document, documentValue, first, second) {
                const sides = getRangeEndpointAssociations(
                  first.forward[0] <= second.forward[0]
                    ? 'forward'
                    : 'backward',
                  association
                );
                const [anchor, focus] = [first, second].map((place, index) => {
                  const point = document.pointAt(
                    ...(sides[index] === 1 ? place.forward : place.backward)
                  );
                  const includeRoot = pointStates[index]?.includeRoot ?? false;

                  return point && withPublicPointRoot(point, root, includeRoot);
                });

                if (!anchor || !focus) return false;
                sourceValue = documentValue;
                pointStates = [anchor, focus].map((point) =>
                  createPointState(
                    runtimeEditor,
                    sourceValue,
                    point,
                    root,
                    document
                  )
                );
                current = { anchor, focus };

                return true;
              },
            },
          }
        : {}),
      nodeKeys: () => {
        if (current === null) return [];
        if (kind === 'path') {
          const nodeKey =
            pathMode === 'node' ? pathNodeKey : pathBoundaryParentNodeKey;

          return nodeKey ? [nodeKey] : [];
        }

        return pointStates.flatMap((state) =>
          state.nodeKey ? [state.nodeKey] : []
        );
      },
      onDiscard() {
        if (released) return;
        released = true;
        current = null;
        subscription.unsubscribe();
      },
      onPromote(nextRuntimeId, committedValue) {
        ANCHOR_RUNTIME_IDS.set(anchor, nextRuntimeId);
        sourceValue = committedValue;
        if (current === null) return;
        withEditorDocumentProjection(runtimeEditor, undefined, () => {
          if (kind === 'path') {
            const path = current as Path;

            pathNodeKey =
              pathMode === 'node'
                ? (() => {
                    try {
                      return nodeKeyAt(runtimeEditor, root, path);
                    } catch {
                      return null;
                    }
                  })()
                : null;
            pathBoundaryParentNodeKey =
              pathMode === 'boundary' && path.length > 1
                ? (() => {
                    try {
                      return nodeKeyAt(runtimeEditor, root, path.slice(0, -1));
                    } catch {
                      return null;
                    }
                  })()
                : null;
          } else {
            const doc = getAnchorRootIndex(runtimeEditor, committedValue, root);

            pointStates = pointStates.map((state) => ({
              ...state,
              nodeKey: (() => {
                try {
                  doc.positionAt(state.point);
                  return nodeKeyAt(runtimeEditor, root, state.point.path);
                } catch {
                  return null;
                }
              })(),
            }));
          }
        });
      },
      root,
    },
    () =>
      withEditorDocumentProjection(runtimeEditor, undefined, () =>
        readValue(runtimeEditor)
      ) as unknown as EditorDocumentValue,
    runtimeId
  );

  const resolveRawValue = (): TValue | null => {
    if (released) return null;

    return withEditorDocumentProjection(runtimeEditor, undefined, () => {
      const innerValue3 =
        (getAnchorStateValue(runtimeEditor) as JsonEditorValue | undefined) ??
        readValue(runtimeEditor);

      if (innerValue3 !== sourceValue) {
        if (!subscription.isShadowed()) {
          mapTo(innerValue3);
        } else {
          return freezeAnchorValue(
            readMappedTo(innerValue3, () => cloneAnchorValue(current))
          ) as TValue | null;
        }
      }

      return freezeAnchorValue(current) as TValue | null;
    });
  };

  const anchor = Object.freeze({
    association,
    deletion: options.deletion,
    kind,
    release() {
      assertNoDocumentViewRead(runtimeEditor);
      const resolved = this.resolve();

      if (!released) {
        released = true;
        current = null;
        onRelease?.();
        subscription.unsubscribe();
      }

      return resolved;
    },
    resolve(view?: Editor) {
      if (!view || !isDocumentView(view)) {
        assertNoDocumentViewRead(runtimeEditor);
      }
      if (released) return null;
      assertAnchorView(viewEditor, root, view);
      const raw = resolveRawValue();

      return freezeAnchorValue(
        toViewValue(runtimeEditor, root, view ?? viewEditor, raw)
      ) as TValue | null;
    },
    root: toPublicRoot(root),
  }) as Anchor<TValue>;
  ANCHOR_STORED_RESOLVERS.set(anchor, () => {
    assertNoDocumentViewRead(runtimeEditor);

    return resolveRawValue();
  });
  if (subscription.runtimeId !== undefined) {
    ANCHOR_RUNTIME_IDS.set(anchor, subscription.runtimeId);
  }
  return anchor;
}

/**
 * Create a temporary transaction-scoped anchor for internal transforms.
 * Registers into the active transaction's `scopedAnchors` so caught inner
 * throws inside a committing outer update never promote or leak the handle.
 */
export function createScopedAnchor<TValue extends AnchorValue>(
  editor: BaseEditor<any, any>,
  value: TValue,
  options: Omit<AnchorOptions<TValue>, 'root'> & Readonly<{ root?: RootKey }>
): Anchor<TValue> {
  let unregister: (() => void) | undefined;
  const anchor = createAnchor(
    editor,
    value,
    options,
    undefined,
    undefined,
    () => {
      unregister?.();
    }
  );
  unregister = registerScopedTransactionAnchor(editor as Editor, anchor);

  return anchor;
}
