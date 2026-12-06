import { NodeApi, PathApi, type Point, PointApi, type Range } from '../..';
import {
  createDOMGeometryKernel,
  type DOMCoverageBoundary,
  type DOMCoverageSession,
  type DOMGeometryPoint,
  readWritingAxes,
  rectBlockEnd,
  rectBlockSize,
  rectBlockStart,
  type ViewportRect,
} from '../../dom/internal';
import { resolveDOMPointInRoot } from '../../dom/plugin/dom-editor';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { profilePliteReactDuration } from '../render-profiler';
import {
  above as editorAbove,
  failInvariant,
  isBlock as editorIsBlock,
  before as editorBefore,
  getSelection as getEditorSelection,
  after as editorAfter,
  getSelectionDOMRange,
} from './runtime-editor-api';

type VerticalPluginEvent = Pick<
  KeyboardEvent,
  'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'
>;

const getVerticalKeyReverse = (event: VerticalPluginEvent) => {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  if (event.key === 'ArrowUp') return true;
  if (event.key === 'ArrowDown') return false;

  return null;
};

export const getPlainVerticalPluginReverse = (event: VerticalPluginEvent) =>
  event.shiftKey ? getVerticalKeyReverse(event) : null;

type PlainVerticalDOMCoveragePlugin = {
  reverse: boolean;
  target: Point;
};

type VerticalDOMCoverageMove = PlainVerticalDOMCoveragePlugin & {
  extend: boolean;
};

const isMaterializeBoundary = (boundary: DOMCoverageBoundary) =>
  boundary.selectionPolicy === 'materialize';

type RectLike = Pick<
  ViewportRect,
  'bottom' | 'height' | 'left' | 'right' | 'top' | 'width'
>;
type ResolvedDOMPoint = DOMGeometryPoint;

const VERTICAL_LINE_EDGE_TOLERANCE = 2;
const LARGE_DOCUMENT_PLAIN_VERTICAL_PLUGIN_THRESHOLD = 1000;

type ViewportRuntimeLike = {
  mountedTopLevelRanges?: ReadonlyArray<{
    endIndex: number;
    startIndex: number;
  }>;
  type?: unknown;
};

const getEditorGeometry = (
  editor: ReactRuntimeEditor,
  target?: Element | null
) => {
  const root = editor.api.dom.root() ?? editor.api.dom.resolveDOMNode(editor);

  return root ? createDOMGeometryKernel({ root, target }) : null;
};

const getVisualLineRects = (
  editor: ReactRuntimeEditor,
  range: globalThis.Range
): RectLike[] => getEditorGeometry(editor)?.visualLines(range) ?? [];

const getRenderedLineHostFromDOMPoint = (
  editor: ReactRuntimeEditor,
  domPoint: ResolvedDOMPoint
) => getEditorGeometry(editor)?.visualLineHost(domPoint) ?? null;

const getPointProbeRect = (
  editor: ReactRuntimeEditor,
  domPoint: ResolvedDOMPoint
) => getEditorGeometry(editor)?.pointRect(domPoint, { mode: 'probe' }) ?? null;

const getPointCaretRect = (
  editor: ReactRuntimeEditor,
  domPoint: ResolvedDOMPoint
) => getEditorGeometry(editor)?.pointRect(domPoint) ?? null;

const resolvePointProbeRect = (editor: ReactRuntimeEditor, point: Point) => {
  const domPoint = resolveDOMPointInRoot(editor, point);

  return domPoint ? getPointProbeRect(editor, domPoint) : null;
};

const resolvePointCaretRect = (editor: ReactRuntimeEditor, point: Point) => {
  const domPoint = resolveDOMPointInRoot(editor, point);

  return domPoint ? getPointCaretRect(editor, domPoint) : null;
};

const isLeavingRenderedLine = ({
  editor,
  point,
  reverse,
}: {
  editor: ReactRuntimeEditor;
  point: Point;
  reverse: boolean;
}) => {
  try {
    const domPoint = resolveDOMPointInRoot(editor, point);

    if (!domPoint) {
      return true;
    }

    const lineHost = getRenderedLineHostFromDOMPoint(editor, domPoint);

    if (!lineHost) {
      return true;
    }

    const range = lineHost.ownerDocument.createRange();
    range.selectNodeContents(lineHost);
    const lineRects = getVisualLineRects(editor, range);

    if (lineRects.length <= 1) {
      return true;
    }

    const pointRect = getPointProbeRect(editor, domPoint);

    if (!pointRect) {
      return true;
    }

    const axes = readWritingAxes(lineHost);
    const pointMiddle =
      rectBlockStart(pointRect, axes) + rectBlockSize(pointRect, axes) / 2;
    const firstLine = lineRects[0];
    const lastLine = lineRects.at(-1);

    if (!firstLine || !lastLine) {
      return true;
    }

    if (axes.blockForwardSign > 0) {
      return reverse
        ? pointMiddle <=
            rectBlockEnd(firstLine, axes) + VERTICAL_LINE_EDGE_TOLERANCE
        : pointMiddle >=
            rectBlockStart(lastLine, axes) - VERTICAL_LINE_EDGE_TOLERANCE;
    }

    return reverse
      ? pointMiddle >=
          rectBlockStart(firstLine, axes) - VERTICAL_LINE_EDGE_TOLERANCE
      : pointMiddle <=
          rectBlockEnd(lastLine, axes) + VERTICAL_LINE_EDGE_TOLERANCE;
  } catch {
    return true;
  }
};

const isSameBlockPoint = ({
  editor,
  left,
  right,
}: {
  editor: ReactRuntimeEditor;
  left: Point;
  right: Point;
}) => {
  const leftBlock = editorAbove(editor, {
    at: left,
    match: (node) => NodeApi.isElement(node) && editorIsBlock(editor, node),
  });
  const rightBlock = editorAbove(editor, {
    at: right,
    match: (node) => NodeApi.isElement(node) && editorIsBlock(editor, node),
  });

  return (
    !!leftBlock && !!rightBlock && PathApi.equals(leftBlock[1], rightBlock[1])
  );
};

const resolveDOMPointInVisualLineByX = ({
  editor,
  lineHost,
  targetLine,
  targetX,
}: {
  editor: ReactRuntimeEditor;
  lineHost: HTMLElement;
  targetLine: RectLike;
  targetX: number;
}): ResolvedDOMPoint | null =>
  getEditorGeometry(editor, lineHost)?.pointInVisualLine({
    host: lineHost,
    line: targetLine,
    x: targetX,
  }) ?? null;

const resolveDOMPointAtVisualLineEdge = ({
  editor,
  lineHost,
  reverse,
  targetLine,
}: {
  editor: ReactRuntimeEditor;
  lineHost: HTMLElement;
  reverse: boolean;
  targetLine: RectLike;
}): ResolvedDOMPoint | null =>
  getEditorGeometry(editor, lineHost)?.pointAtVisualLineEdge({
    edge: reverse ? 'start' : 'end',
    host: lineHost,
    line: targetLine,
  }) ?? null;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const clampPlainVerticalLargeDocumentTarget = ({
  reverse,
  selection,
  target,
}: {
  reverse: boolean;
  selection: Range;
  target: Point;
}) => {
  if (PointApi.equals(selection.anchor, selection.focus)) {
    return target;
  }

  const anchorBeforeFocus = PointApi.isBefore(
    selection.anchor,
    selection.focus
  );

  if (
    reverse &&
    anchorBeforeFocus &&
    !PointApi.isAfter(target, selection.anchor)
  ) {
    return selection.anchor;
  }

  if (
    !reverse &&
    !anchorBeforeFocus &&
    !PointApi.isBefore(target, selection.anchor)
  ) {
    return selection.anchor;
  }

  return target;
};

const isDirectionalPlainVerticalTarget = ({
  reverse,
  source,
  target,
}: {
  reverse: boolean;
  source: Point;
  target: Point;
}) =>
  reverse
    ? PointApi.isBefore(target, source)
    : PointApi.isAfter(target, source);

const createPlainVerticalLargeDocumentPlugin = ({
  reverse,
  selection,
  target,
}: {
  reverse: boolean;
  selection: Range;
  target: Point;
}): PlainVerticalDOMCoveragePlugin | null => {
  if (
    !isDirectionalPlainVerticalTarget({
      reverse,
      source: selection.focus,
      target,
    })
  ) {
    return null;
  }

  return {
    reverse,
    target: clampPlainVerticalLargeDocumentTarget({
      reverse,
      selection,
      target,
    }),
  };
};

const resolveVisualLineTargetPoint = ({
  editor,
  point,
  preferredX,
  preferredXPoint,
  reverse,
}: {
  editor: ReactRuntimeEditor;
  point: Point;
  preferredX?: number;
  preferredXPoint?: Point | null;
  reverse: boolean;
}): Point | null => {
  try {
    const domPoint = resolveDOMPointInRoot(editor, point);

    if (!domPoint) {
      return null;
    }

    const lineHost = getRenderedLineHostFromDOMPoint(editor, domPoint);

    if (!lineHost) {
      return null;
    }

    const pointRect = getPointProbeRect(editor, domPoint);

    if (!pointRect) {
      return null;
    }

    const range = lineHost.ownerDocument.createRange();
    range.selectNodeContents(lineHost);
    const lineRects = getVisualLineRects(editor, range);

    if (lineRects.length === 0) {
      return null;
    }

    const pointMiddle = pointRect.top + pointRect.height / 2;
    const currentLineIndex = lineRects.findIndex(
      (rect) => rect.top <= pointMiddle && rect.bottom >= pointMiddle
    );
    const currentLine =
      lineRects[currentLineIndex] ??
      (reverse ? lineRects[0] : lineRects.at(-1));

    if (!currentLine) {
      return null;
    }

    const preferredXRect =
      preferredXPoint && !PointApi.equals(preferredXPoint, point)
        ? resolvePointCaretRect(editor, preferredXPoint)
        : null;
    const targetLine = lineRects[
      reverse ? currentLineIndex - 1 : currentLineIndex + 1
    ] as RectLike | undefined;

    const targetRect = targetLine ?? currentLine;
    const targetX = clamp(
      preferredX ??
        preferredXRect?.left ??
        resolvePointCaretRect(editor, point)?.left ??
        pointRect.left,
      targetRect.left + 1,
      Math.max(targetRect.left + 1, targetRect.right - 1)
    );
    const targetDOMPoint = targetLine
      ? resolveDOMPointInVisualLineByX({
          editor,
          lineHost,
          targetLine,
          targetX,
        })
      : resolveDOMPointAtVisualLineEdge({
          editor,
          lineHost,
          reverse,
          targetLine: currentLine,
        });

    if (!targetDOMPoint) {
      return null;
    }

    const targetPoint = editor.api.dom.resolvePoint(
      [targetDOMPoint[0], targetDOMPoint[1]],
      { exactMatch: false }
    );

    if (!targetPoint) {
      return null;
    }

    if (PathApi.equals(targetPoint.path, point.path)) {
      if (targetPoint.offset === point.offset) {
        return null;
      }

      return targetPoint;
    }

    return targetPoint;
  } catch {
    return null;
  }
};

const getUnselectedMaterializeBoundariesForRange = ({
  coverage,
  range,
  selectedBoundaryIds,
}: {
  coverage: DOMCoverageSession | undefined;
  range: Range;
  selectedBoundaryIds: Set<string>;
}) =>
  (coverage?.getBoundariesForRange(range) ?? []).filter(
    (boundary) =>
      isMaterializeBoundary(boundary) &&
      !selectedBoundaryIds.has(boundary.boundaryId)
  );

const isViewportRuntime = (
  viewportRuntime: unknown
): viewportRuntime is ViewportRuntimeLike =>
  typeof viewportRuntime === 'object' &&
  viewportRuntime !== null &&
  (viewportRuntime as ViewportRuntimeLike).type === 'virtualized';

const isPlainVerticalLargeDocumentSelection = ({
  viewportRuntime,
  editor,
  event,
  selection = getSelectionDOMRange(editor, getEditorSelection(editor)),
}: {
  viewportRuntime: unknown;
  editor: ReactRuntimeEditor;
  event: VerticalPluginEvent;
  selection?: Range | null;
}) => {
  if (
    getPlainVerticalPluginReverse(event) === null ||
    !selection ||
    !isViewportRuntime(viewportRuntime)
  ) {
    return false;
  }

  const topLevelCount = editor.read((state) => state.nodes.children().length);

  return topLevelCount >= LARGE_DOCUMENT_PLAIN_VERTICAL_PLUGIN_THRESHOLD;
};

export const isMountedPlainVerticalLargeDocumentMovement = ({
  viewportRuntime,
  editor,
  event,
  selection,
}: {
  viewportRuntime: unknown;
  editor?: ReactRuntimeEditor;
  event: VerticalPluginEvent;
  selection?: Range | null;
}) => {
  const reverse = getPlainVerticalPluginReverse(event);
  const runtime = viewportRuntime as ViewportRuntimeLike | null;

  if (reverse === null || !selection || runtime?.type !== 'virtualized') {
    return false;
  }

  const focusIndex = selection.focus.path[0];
  const mountedRanges = runtime.mountedTopLevelRanges;

  if (typeof focusIndex !== 'number' || !mountedRanges?.length) {
    return false;
  }

  const sortedRanges = [...mountedRanges].sort(
    (left, right) => left.startIndex - right.startIndex
  );
  const currentRangeIndex = sortedRanges.findIndex(
    (range) => range.startIndex <= focusIndex && range.endIndex >= focusIndex
  );
  const currentRange = sortedRanges[currentRangeIndex];

  if (!currentRange) {
    return false;
  }

  if (reverse) {
    if (focusIndex > currentRange.startIndex) {
      return true;
    }
  } else if (focusIndex < currentRange.endIndex) {
    return true;
  }

  return editor
    ? !isLeavingRenderedLine({
        editor,
        point: selection.focus,
        reverse,
      })
    : false;
};

const getSingleTextPointInTopLevelBlock = ({
  blockIndex,
  editor,
  offset,
}: {
  blockIndex: number;
  editor: ReactRuntimeEditor;
  offset: number;
}): Point | null =>
  editor.read((state) => {
    const children = state.nodes.children();

    if (blockIndex < 0 || blockIndex >= children.length) {
      return null;
    }

    const block = children[blockIndex];
    const textEntries = Array.from(NodeApi.texts(block));

    if (textEntries.length !== 1) {
      return null;
    }

    const [textNode, relativePath] = textEntries[0];

    return {
      path: [blockIndex, ...relativePath],
      offset: Math.min(offset, textNode.text.length),
    };
  });

const getSingleTextInTopLevelBlock = ({
  blockIndex,
  editor,
}: {
  blockIndex: number;
  editor: ReactRuntimeEditor;
}): { path: Point['path']; text: string } | null =>
  editor.read((state) => {
    const children = state.nodes.children();

    if (blockIndex < 0 || blockIndex >= children.length) {
      return null;
    }

    const block = children[blockIndex];
    const textEntries = Array.from(NodeApi.texts(block));

    if (textEntries.length !== 1) {
      return null;
    }

    const [textNode, relativePath] = textEntries[0];

    return {
      path: [blockIndex, ...relativePath],
      text: textNode.text,
    };
  });

const resolveMeasuredAdjacentBlockVisualLineTargetPoint = ({
  blockIndex,
  editor,
  preferredX,
  preferredXPoint,
  reverse,
  sourceLineHost,
  sourcePoint,
}: {
  blockIndex: number;
  editor: ReactRuntimeEditor;
  preferredX?: number;
  preferredXPoint?: Point | null;
  reverse: boolean;
  sourceLineHost: HTMLElement;
  sourcePoint: Point;
}): Point | null => {
  const adjacentText = getSingleTextInTopLevelBlock({ blockIndex, editor });

  if (!adjacentText) {
    return null;
  }

  const preferredXRect =
    preferredXPoint && !PointApi.equals(preferredXPoint, sourcePoint)
      ? resolvePointCaretRect(editor, preferredXPoint)
      : null;
  const sourceRect = resolvePointProbeRect(editor, sourcePoint);
  const sourceCaretRect = resolvePointCaretRect(editor, sourcePoint);

  if (
    preferredX == null &&
    !preferredXRect &&
    !sourceCaretRect &&
    !sourceRect
  ) {
    return null;
  }

  const offset = getEditorGeometry(
    editor,
    sourceLineHost
  )?.measureTextVisualLineOffset({
    edge: reverse ? 'end' : 'start',
    sourceHost: sourceLineHost,
    text: adjacentText.text,
    x:
      preferredX ??
      preferredXRect?.left ??
      sourceCaretRect?.left ??
      (sourceRect ?? failInvariant('Expected value to be defined')).left,
  });

  return typeof offset === 'number'
    ? { path: adjacentText.path, offset }
    : null;
};

const resolveAdjacentBlockVisualLineTargetPoint = ({
  blockIndex,
  editor,
  preferredX,
  preferredXPoint,
  reverse,
  sourcePoint,
}: {
  blockIndex: number;
  editor: ReactRuntimeEditor;
  preferredX?: number;
  preferredXPoint?: Point | null;
  reverse: boolean;
  sourcePoint: Point;
}): Point | null => {
  const adjacentPoint = getSingleTextPointInTopLevelBlock({
    blockIndex,
    editor,
    offset: 0,
  });

  if (!adjacentPoint) {
    return null;
  }

  try {
    const sourceDOMPoint = resolveDOMPointInRoot(editor, sourcePoint);
    const sourceLineHost = sourceDOMPoint
      ? getRenderedLineHostFromDOMPoint(editor, sourceDOMPoint)
      : null;
    const adjacentDOMPoint = resolveDOMPointInRoot(editor, adjacentPoint);

    if (!adjacentDOMPoint) {
      return sourceLineHost
        ? resolveMeasuredAdjacentBlockVisualLineTargetPoint({
            blockIndex,
            editor,
            preferredX,
            preferredXPoint,
            reverse,
            sourceLineHost,
            sourcePoint,
          })
        : null;
    }

    const lineHost = getRenderedLineHostFromDOMPoint(editor, adjacentDOMPoint);

    if (!lineHost) {
      return null;
    }

    const range = lineHost.ownerDocument.createRange();
    range.selectNodeContents(lineHost);
    const lineRects = getVisualLineRects(editor, range);
    const targetLine = reverse ? lineRects.at(-1) : lineRects[0];

    if (!targetLine) {
      return null;
    }

    const preferredXRect =
      preferredXPoint && !PointApi.equals(preferredXPoint, sourcePoint)
        ? resolvePointCaretRect(editor, preferredXPoint)
        : null;
    const sourceRect = resolvePointProbeRect(editor, sourcePoint);
    const sourceCaretRect = resolvePointCaretRect(editor, sourcePoint);

    if (
      preferredX == null &&
      !preferredXRect &&
      !sourceCaretRect &&
      !sourceRect
    ) {
      return null;
    }

    const targetX = clamp(
      preferredX ??
        preferredXRect?.left ??
        sourceCaretRect?.left ??
        (sourceRect ?? failInvariant('Expected value to be defined')).left,
      targetLine.left + 1,
      Math.max(targetLine.left + 1, targetLine.right - 1)
    );
    const targetDOMPoint = resolveDOMPointInVisualLineByX({
      editor,
      lineHost,
      targetLine,
      targetX,
    });

    if (!targetDOMPoint) {
      return sourceLineHost
        ? resolveMeasuredAdjacentBlockVisualLineTargetPoint({
            blockIndex,
            editor,
            preferredX,
            preferredXPoint,
            reverse,
            sourceLineHost,
            sourcePoint,
          })
        : null;
    }

    return editor.api.dom.resolvePoint([targetDOMPoint[0], targetDOMPoint[1]], {
      exactMatch: false,
    });
  } catch {
    return null;
  }
};

export const getPlainVerticalLargeDocumentPlugin = ({
  viewportRuntime,
  editor,
  event,
  forceModelMovement = false,
  preferredX,
  selection = getSelectionDOMRange(editor, getEditorSelection(editor)),
}: {
  viewportRuntime: unknown;
  editor: ReactRuntimeEditor;
  event: VerticalPluginEvent;
  forceModelMovement?: boolean;
  preferredX?: number;
  selection?: Range | null;
}): PlainVerticalDOMCoveragePlugin | null => {
  const reverse = getPlainVerticalPluginReverse(event);

  if (
    reverse === null ||
    !selection ||
    !isPlainVerticalLargeDocumentSelection({
      viewportRuntime,
      editor,
      event,
      selection,
    })
  ) {
    return null;
  }

  const focusBlockIndex = selection.focus.path[0];

  if (typeof focusBlockIndex !== 'number') {
    return null;
  }

  const getAdjacentBlockPlugin = () => {
    const target = getSingleTextPointInTopLevelBlock({
      blockIndex: reverse ? focusBlockIndex - 1 : focusBlockIndex + 1,
      editor,
      offset: selection.focus.offset,
    });

    return target
      ? createPlainVerticalLargeDocumentPlugin({
          reverse,
          selection,
          target,
        })
      : null;
  };
  const mountedRangeEdge =
    (viewportRuntime as ViewportRuntimeLike).mountedTopLevelRanges?.some(
      (range) =>
        range.startIndex <= focusBlockIndex &&
        range.endIndex >= focusBlockIndex &&
        (reverse
          ? focusBlockIndex === range.startIndex
          : focusBlockIndex === range.endIndex)
    ) ?? false;
  const leavingRenderedLine = profilePliteReactDuration(
    'plain-vertical.is-leaving-rendered-line',
    () =>
      isLeavingRenderedLine({
        editor,
        point: selection.focus,
        reverse,
      })
  );
  const preferredXPoint = PointApi.equals(selection.anchor, selection.focus)
    ? null
    : selection.anchor;
  const visualTarget = profilePliteReactDuration(
    'plain-vertical.resolve-visual-target',
    () =>
      resolveVisualLineTargetPoint({
        editor,
        point: selection.focus,
        preferredX,
        preferredXPoint,
        reverse,
      })
  );
  const visualTargetIsDirectional =
    visualTarget &&
    isDirectionalPlainVerticalTarget({
      reverse,
      source: selection.focus,
      target: visualTarget,
    });
  const visualTargetStaysInFocusBlock =
    typeof visualTarget?.path[0] === 'number' &&
    visualTarget.path[0] === focusBlockIndex;

  if (visualTargetIsDirectional && !leavingRenderedLine) {
    return createPlainVerticalLargeDocumentPlugin({
      reverse,
      selection,
      target: visualTarget,
    });
  }

  const adjacentVisualTarget = leavingRenderedLine
    ? profilePliteReactDuration(
        'plain-vertical.resolve-adjacent-visual-target',
        () =>
          resolveAdjacentBlockVisualLineTargetPoint({
            blockIndex: reverse ? focusBlockIndex - 1 : focusBlockIndex + 1,
            editor,
            preferredX,
            preferredXPoint,
            reverse,
            sourcePoint: selection.focus,
          })
      )
    : null;

  if (
    adjacentVisualTarget &&
    isDirectionalPlainVerticalTarget({
      reverse,
      source: selection.focus,
      target: adjacentVisualTarget,
    })
  ) {
    return createPlainVerticalLargeDocumentPlugin({
      reverse,
      selection,
      target: adjacentVisualTarget,
    });
  }

  if (
    visualTargetIsDirectional &&
    (!leavingRenderedLine || !visualTargetStaysInFocusBlock)
  ) {
    return createPlainVerticalLargeDocumentPlugin({
      reverse,
      selection,
      target: visualTarget,
    });
  }

  const currentFocus = getSingleTextPointInTopLevelBlock({
    blockIndex: focusBlockIndex,
    editor,
    offset: selection.focus.offset,
  });

  if (
    currentFocus &&
    PathApi.equals(currentFocus.path, selection.focus.path) &&
    leavingRenderedLine
  ) {
    const adjacentBlockPlugin = getAdjacentBlockPlugin();

    if (adjacentBlockPlugin) {
      return adjacentBlockPlugin;
    }
  }

  const modelLineTarget = profilePliteReactDuration(
    'plain-vertical.resolve-model-line-target',
    () =>
      reverse
        ? editorBefore(editor, selection.focus, { unit: 'line' })
        : editorAfter(editor, selection.focus, { unit: 'line' })
  );

  const modelLineTargetIsDirectional =
    modelLineTarget &&
    isDirectionalPlainVerticalTarget({
      reverse,
      source: selection.focus,
      target: modelLineTarget,
    });

  if (modelLineTargetIsDirectional) {
    if (forceModelMovement) {
      return createPlainVerticalLargeDocumentPlugin({
        reverse,
        selection,
        target: modelLineTarget,
      });
    }

    if (mountedRangeEdge && leavingRenderedLine) {
      const innerAdjacentVisualTarget =
        resolveAdjacentBlockVisualLineTargetPoint({
          blockIndex: reverse ? focusBlockIndex - 1 : focusBlockIndex + 1,
          editor,
          preferredX,
          preferredXPoint,
          reverse,
          sourcePoint: selection.focus,
        });

      return createPlainVerticalLargeDocumentPlugin({
        reverse,
        selection,
        target: innerAdjacentVisualTarget ?? modelLineTarget,
      });
    }

    if (leavingRenderedLine && modelLineTarget.path[0] === focusBlockIndex) {
      return getAdjacentBlockPlugin();
    }

    return createPlainVerticalLargeDocumentPlugin({
      reverse,
      selection,
      target: modelLineTarget,
    });
  }

  const getModelLinePlugin = () => {
    if (
      typeof modelLineTarget?.path[0] === 'number' &&
      modelLineTarget.path[0] !== focusBlockIndex
    ) {
      return null;
    }

    return modelLineTarget
      ? createPlainVerticalLargeDocumentPlugin({
          reverse,
          selection,
          target: modelLineTarget,
        })
      : null;
  };

  if (
    !currentFocus ||
    !PathApi.equals(currentFocus.path, selection.focus.path)
  ) {
    return getModelLinePlugin();
  }

  if (leavingRenderedLine) {
    return getAdjacentBlockPlugin() ?? getModelLinePlugin();
  }

  return getModelLinePlugin() ?? getAdjacentBlockPlugin();
};

export const getPlainVerticalDOMCoveragePlugin = ({
  coverage,
  editor,
  event,
  selection = getSelectionDOMRange(editor, getEditorSelection(editor)),
}: {
  coverage: DOMCoverageSession | undefined;
  editor: ReactRuntimeEditor;
  event: VerticalPluginEvent;
  selection?: Range | null;
}): VerticalDOMCoverageMove | null => {
  const reverse = getVerticalKeyReverse(event);
  const extend = event.shiftKey;

  if (
    reverse === null ||
    !selection ||
    !coverage?.getBoundaries().some(isMaterializeBoundary)
  ) {
    return null;
  }

  const nextFocus = reverse
    ? editorBefore(editor, selection.focus, { unit: 'line' })
    : editorAfter(editor, selection.focus, { unit: 'line' });

  if (!nextFocus) {
    return null;
  }

  const selectedBoundaryIds = new Set(
    (coverage?.getBoundariesForRange(selection) ?? []).map(
      (boundary) => boundary.boundaryId
    )
  );
  const focusMovementRange = {
    anchor: selection.focus,
    focus: nextFocus,
  };

  if (
    getUnselectedMaterializeBoundariesForRange({
      coverage,
      range: focusMovementRange,
      selectedBoundaryIds,
    }).length > 0
  ) {
    return { extend, reverse, target: nextFocus };
  }

  if (!isSameBlockPoint({ editor, left: selection.focus, right: nextFocus })) {
    return null;
  }

  const boundaryFocus = reverse
    ? editorBefore(editor, nextFocus, { unit: 'line' })
    : editorAfter(editor, nextFocus, { unit: 'line' });

  if (!boundaryFocus) {
    return null;
  }

  const boundaryMovementRange = {
    anchor: nextFocus,
    focus: boundaryFocus,
  };

  if (
    getUnselectedMaterializeBoundariesForRange({
      coverage,
      range: boundaryMovementRange,
      selectedBoundaryIds,
    }).length === 0
  ) {
    return null;
  }

  return isLeavingRenderedLine({ editor, point: selection.focus, reverse })
    ? { extend, reverse, target: boundaryFocus }
    : null;
};

export const shouldModelOwnPlainVerticalDOMCoveragePlugin = ({
  coverage,
  editor,
  event,
  selection,
}: {
  coverage: DOMCoverageSession | undefined;
  editor: ReactRuntimeEditor;
  event: VerticalPluginEvent;
  selection?: Range | null;
}) =>
  getPlainVerticalDOMCoveragePlugin({
    coverage,
    editor,
    event,
    selection,
  }) !== null;

export const shouldModelOwnPlainVerticalLargeDocumentPlugin = ({
  viewportRuntime,
  editor,
  event,
  selection,
}: {
  viewportRuntime: unknown;
  editor: ReactRuntimeEditor;
  event: VerticalPluginEvent;
  selection?: Range | null;
}) =>
  isPlainVerticalLargeDocumentSelection({
    viewportRuntime,
    editor,
    event,
    selection,
  });
