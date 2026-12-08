import {
  type MouseEvent,
  type MouseEventHandler,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  type RootKey,
  type Selection,
  SelectionApi,
} from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { getMutationVersion } from '../../core/owner-store';
import {
  getPlacementGeneration,
  placedSince,
  toViewStoredTarget,
} from '../../core/view-carets';
import { getSelection } from '../../dom';
import {
  canWriteEditableDOMSelection,
  clearEditableDOMSelection,
  documentOf,
  type DOMGeometryPoint,
  type DOMPhase,
  type DOMPhaseScheduler,
  type DOMPhaseTiming,
  caretShowsPointOffTextFlowCharacters,
  findDOMRootRuntime,
  getTextFlowPointAtCoordinates,
  hasMountedDOMRoot,
  hasNativeTextPointInTarget,
  isSelectionOwnedByEditable,
  resolveDOMTargetView,
  writeEditableDOMSelection,
} from '../../dom/internal';
import { getDragAutoScrollTarget } from '../../dom/plugin/dom-drag-scroll';
import {
  resolveDOMPointInRoot,
  watchFocusSuperseded,
} from '../../dom/plugin/dom-editor';
import {
  getEventTargetInRoot,
  isElementFocused,
  readEditableDOMSelectionEndpoints,
  readEditableDOMSelectionPoints,
  resolveInnermostElementAtPoint,
} from '../../dom/plugin/dom-root-runtime';
import {
  closestShadowAware,
  containsShadowAware,
  getFlatTreeParentElement,
  isDOMHTMLElement,
} from '../../dom/utils/dom';
import {
  isGeckoDOMHost,
  usesAppleDOMHotkeys,
} from '../../dom/utils/environment';
import { sameDOMSelectionPoints } from '../../dom/utils/selection-writes';
import { PliteContentRootContext } from '../context';
import {
  type focusPliteEditable,
  focusPliteEditableAfterEventFrame,
} from '../hooks/focus-plite-editable';
import { getPliteNodePathFromDOMElement } from '../hooks/use-plite-node-ref';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { profilePliteReactDuration } from '../render-profiler';
import { MAIN_ROOT_KEY } from '../root-key';
import {
  getPliteRootBoundaryPoint,
  PliteViewBoundaryGraph,
  type PliteViewBoundaryGraphModel,
  type PliteViewBoundaryPoint,
} from '../view-boundary-graph';
import {
  createPliteViewSelection,
  type PliteViewSelection,
  readPliteViewSelection,
  refreshPliteViewSelection,
  writePliteViewSelection,
} from '../view-selection';
import {
  type PliteViewBoundaryOwner,
  createContentRootViewBoundaryGraph,
  findContentRootOwners,
} from './content-root-navigation';
import {
  closestFlatTree,
  findElementInFlatSubtree,
  findElementsInFlatSubtree,
  getContentRootOwnerFromTarget,
  getEditableRootFromTarget,
} from './content-root-owner-target';
import {
  findCrossingContentRootOwners,
  isKnownContentRootOwner,
  isSameContentRootOwner,
  readRootNodes,
} from './content-root-owners';
import {
  findMountedEditableDOMRuntime,
  focusPressedView,
  getMountedEditableDOMRuntime,
  type EditableDOMRuntime,
} from './editable-dom-runtime';
import type { EditableDOMSelectionSyncOptions } from './input-controller';
import { getDeferredSelectionWriteStatus } from './input-state';
import { findNestedEditable } from './interaction-owner';
import { writeCollapsedModelSelectionDOMPreference } from './model-selection-dom-preference';
import {
  getEditableRootPliteStringCoordinatePlacement,
  getPliteStringPlacementDOMPoint,
  type PliteStringCoordinatePlacement,
  resolvePliteStringPlacementRange,
  type PliteStringPlacementDOMPoint,
} from './plite-string-coordinate-placement';
import {
  getExpandedDOMSelectionInTarget,
  hasExpandedDOMSelectionInTarget,
  isPointInsideDOMSelection,
  needsMouseUpDOMSelectionReplay,
  restoreDOMSelectionInTarget,
  shouldReplayMouseUpDOMSelection,
} from './root-interaction-dom-selection-replay';
import {
  eventTargetToElement,
  type RootInteractionFocusSelection,
  type RootInteractionMouseDownAction,
  type RootInteractionMouseUpAction,
  type RootInteractionSelectionMode,
  resolveRootInteractionMouseDown,
  resolveRootInteractionMouseUp,
  resolveRootInteractionTarget,
} from './root-interaction-resolver';
import {
  dispatchCommand,
  editorCommands,
  getSelection as getEditorSelection,
  getSelectionDOMRange,
  toInternalRoot,
} from './runtime-editor-api';
import { canUseNativeViewSelection } from './selection-projected-dom';
import { settleViewFocus } from './set-root-endpoints';
import { activateViewCaret } from './view-caret-restore';

type PliteFocusableEditor = Parameters<typeof focusPliteEditable>[0];
const NATIVE_EDITABLE_TEXT_TARGET =
  '[data-editor-string], [data-editor-zero-width], [data-editor-leaf], [data-editor-node="text"]';

const isInlineElementTextFlowHost = (host: HTMLElement) =>
  closestShadowAware(host, '[data-editor-node="element"]')?.matches(
    '[data-editor-inline="true"]'
  ) === true;

export type RootInteractionEditor = ReactRuntimeEditor &
  PliteFocusableEditor & {
    api: ReactRuntimeEditor['api'] &
      PliteFocusableEditor['api'] & {
        dom: ReactRuntimeEditor['api']['dom'] & {
          resolveEventRange: (event: Event) => Range | null;
        };
      };
  };

export type RootInteractionControllerOptions = {
  disabled: boolean;
  editor: RootInteractionEditor;
  getMountedViewEditor: (root: RootKey) => RootInteractionEditor | null;
  ignoreBlankEditableRootClicks?: boolean;
  root: RootKey;
  runtime?: EditableDOMRuntime;
  selection: RootInteractionSelectionMode;
  selectionBridge?: {
    beginProjectedDrag: () => void;
    beforeModelSelection: () => void;
    finishProjectedDrag: () => void;
    importDOMSelection: () => void;
    isViewportBackedSelection: (selection: Range | null) => boolean;
    syncDOMSelectionToEditor: (
      options?: EditableDOMSelectionSyncOptions
    ) => void;
  };
};

export type RootInteractionController = {
  onMouseDownCapture: MouseEventHandler<HTMLElement>;
  onMouseMoveCapture: MouseEventHandler<HTMLElement>;
  onMouseUpCapture: MouseEventHandler<HTMLElement>;
};

const shouldRestoreMouseUpDOMSelection = ({
  currentSelection,
  replaySelection,
  sameDocument,
  sameInteraction,
}: {
  currentSelection: Selection;
  replaySelection: Selection;
  sameDocument: boolean;
  sameInteraction: boolean;
}) => {
  if (!sameDocument || !sameInteraction) return false;
  if (SelectionApi.equals(currentSelection, replaySelection)) return true;

  return (
    currentSelection?.kind === 'text' &&
    replaySelection?.kind === 'text' &&
    RangeApi.isExpanded(replaySelection) &&
    RangeApi.isBackward(replaySelection) &&
    RangeApi.isCollapsed(currentSelection) &&
    PointApi.equals(currentSelection.anchor, replaySelection.focus)
  );
};

type PendingRootInteraction = {
  action: RootInteractionMouseDownAction;
  clientX: number;
  clientY: number;
  coordinateDragSelection: boolean;
  currentRange: Range | null;
  dragAnchor: Point | null;
  nativeSelectedTextClick: boolean;
  placementDOMPoint: PliteStringPlacementDOMPoint | null;
  preventNativeSelection: boolean;
  primaryButton: boolean;
  startRange: Range | null;
};

type RootInteractionDragEndpoint = {
  affinity?: 'backward' | 'forward';
  isDOMCoverageBoundary: boolean;
  owner?: PliteViewBoundaryOwner | null;
  point: Point;
  root: RootKey;
};

type PendingProjectedDrag = {
  browserOwned: boolean;
  cancel: () => void;
  clientX: number;
  clientY: number;
  editableElement: HTMLElement | null;
  editor: RootInteractionEditor;
  endpoint: RootInteractionDragEndpoint;
  finish: () => void;
  ownerDocument: Document;
  /**
   * Whether the drag holds a model selection the set law settled. WebKit runs
   * its own drag selection after a cancelled mousemove, so the drag projects
   * until release and then draws its selection again.
   */
  ownsSettledSelection: boolean;
  runtime: EditableDOMRuntime | undefined;
  wroteViewSelection: boolean;
  releaseCleanup: () => void;
};

type PendingDragAutoScroll = {
  cancelScheduledFrame: (() => void) | null;
  clientX: number;
  clientY: number;
  currentRange: Range;
  dragAnchor?: Point | null;
  editor: RootInteractionEditor;
  releaseCleanup: (() => void) | null;
  root: RootKey;
  rootElement: HTMLElement;
  selectionBridge?: RootInteractionControllerOptions['selectionBridge'];
  startRange: Range;
};

type PendingDragAutoScrollRef = {
  current: PendingDragAutoScroll | null;
};

const isEditableTextBlock = (target: Element): target is HTMLElement =>
  isDOMHTMLElement(target) &&
  target.isContentEditable &&
  !target.matches('[data-editor-void="true"]') &&
  closestFlatTree(
    findElementInFlatSubtree(target, '[data-editor-node="text"]'),
    '[data-editor-node="element"]'
  ) === target;

const TOUCH_SELECTION_SLOP_X = 4;
const TOUCH_SELECTION_SLOP_Y = 12;

// Chromium shows its touch handles only beside a caret the tap placed itself,
// and marks the mouse events it synthesizes from that tap.
const isTapOnTextBlock = (event: MouseEvent<HTMLElement>, target: Element) =>
  (
    event.nativeEvent as globalThis.MouseEvent & {
      sourceCapabilities?: { firesTouchEvents: boolean } | null;
    }
  ).sourceCapabilities?.firesTouchEvents === true &&
  isEditableTextBlock(target);

// WebKit on macOS and iOS, and Blink on macOS, keep the end of the selection
// farther from the click. Elsewhere, and in Gecko, the anchor stays.
const getShiftSpanFrom = ({
  editor,
  keepsFarEnd,
  point,
  selection,
}: Readonly<{
  editor: ReactRuntimeEditor;
  keepsFarEnd: boolean;
  point: Point;
  selection: Range;
}>): Range => {
  if (!keepsFarEnd) {
    return { anchor: selection.anchor, focus: selection.anchor };
  }
  const [start, end] = RangeApi.edges(selection);
  const pivot =
    PointApi.compare(point, start) < 0 ||
    (PointApi.compare(point, end) <= 0 &&
      editor.read.text.string({ anchor: start, focus: point }).length <=
        editor.read.text.string({ anchor: point, focus: end }).length)
      ? end
      : start;

  return { anchor: pivot, focus: pivot };
};

const PENDING_PROJECTED_DRAGS = new WeakMap<Document, PendingProjectedDrag>();

const getPendingProjectedDrag = (
  ownerDocument: Document
): PendingProjectedDrag | null =>
  PENDING_PROJECTED_DRAGS.get(ownerDocument) ?? null;

const setPendingProjectedDrag = (
  ownerDocument: Document,
  projectedDrag: PendingProjectedDrag | null
) => {
  if (projectedDrag) {
    PENDING_PROJECTED_DRAGS.set(ownerDocument, projectedDrag);
  } else {
    PENDING_PROJECTED_DRAGS.delete(ownerDocument);
  }
};

const setNativeSelectionDragActive = (
  runtime: EditableDOMRuntime | undefined,
  active: boolean
) => {
  if (runtime) {
    runtime.inputController.state.isNativeSelectionDragActive = active;
  }
};

const finishPendingProjectedDrag = (projectedDrag: PendingProjectedDrag) => {
  projectedDrag.releaseCleanup();
  projectedDrag.finish();
  if (getPendingProjectedDrag(projectedDrag.ownerDocument) === projectedDrag) {
    PENDING_PROJECTED_DRAGS.delete(projectedDrag.ownerDocument);
  }
};

const cancelPendingProjectedDrag = (projectedDrag: PendingProjectedDrag) => {
  projectedDrag.releaseCleanup();
  if (getPendingProjectedDrag(projectedDrag.ownerDocument) !== projectedDrag) {
    return;
  }
  PENDING_PROJECTED_DRAGS.delete(projectedDrag.ownerDocument);
  projectedDrag.cancel();
};

const attachProjectedDragReleaseListeners = (
  projectedDrag: PendingProjectedDrag,
  rootElement: HTMLElement
) => {
  const document = rootElement.ownerDocument;
  const window = document.defaultView;
  const release = () => {
    if (getPendingProjectedDrag(document) === projectedDrag) {
      finishPendingProjectedDrag(projectedDrag);
    }
  };
  const releaseOnBlur = () => {
    if (getPendingProjectedDrag(document) === projectedDrag) {
      finishPendingProjectedDrag(projectedDrag);
    }
  };

  document.addEventListener('mouseup', release);
  window?.addEventListener('blur', releaseOnBlur);

  return () => {
    document.removeEventListener('mouseup', release);
    window?.removeEventListener('blur', releaseOnBlur);
  };
};

const onNextPress = (rootElement: HTMLElement, run: () => void) => {
  const document = rootElement.ownerDocument;
  let active = true;
  const cancel = () => {
    if (!active) return;
    active = false;
    document.removeEventListener('mousedown', next, true);
  };
  const next = () => {
    cancel();
    run();
  };

  document.addEventListener('mousedown', next, true);

  return cancel;
};

const getComposedMouseEventTarget = (
  event: MouseEvent<HTMLElement>
): EventTarget | null =>
  event.nativeEvent
    ? (getEventTargetInRoot(event.currentTarget, event.nativeEvent) ??
      event.target)
    : event.target;

const withInteractionRangeRoot = (range: Range, root: RootKey): Range => {
  if (root === MAIN_ROOT_KEY) {
    return range;
  }

  return {
    anchor:
      range.anchor.root === undefined
        ? { ...range.anchor, root }
        : range.anchor,
    focus:
      range.focus.root === undefined ? { ...range.focus, root } : range.focus,
  };
};

const ignoreInteraction = (): PendingRootInteraction => ({
  action: { type: 'ignore' },
  clientX: 0,
  clientY: 0,
  coordinateDragSelection: false,
  currentRange: null,
  dragAnchor: null,
  nativeSelectedTextClick: false,
  placementDOMPoint: null,
  preventNativeSelection: false,
  primaryButton: false,
  startRange: null,
});

const isSameProjectedEndpoint = (
  left: RootInteractionDragEndpoint,
  right: RootInteractionDragEndpoint
) =>
  left.root === right.root &&
  isSameContentRootOwner(left.owner, right.owner) &&
  PathApi.equals(left.point.path, right.point.path) &&
  left.point.offset === right.point.offset;

const toRootedPoint = (point: Point, root: RootKey): Point =>
  root === MAIN_ROOT_KEY ? point : { ...point, root };

const isDOMCoverageBoundaryTarget = (target: EventTarget | null) =>
  !!closestShadowAware(
    eventTargetToElement(target),
    '[data-editor-dom-coverage-boundary]'
  );

const shouldUseViewProjectedDragSelection = ({
  anchor,
  editor,
  focus,
}: {
  anchor: RootInteractionDragEndpoint;
  editor: RootInteractionEditor;
  focus: RootInteractionDragEndpoint;
}) =>
  anchor.root !== focus.root ||
  !isSameContentRootOwner(anchor.owner, focus.owner) ||
  hasContentRootOwnerBetweenDragEndpoints({ anchor, editor, focus });

const comparePoints = (left: Point, right: Point) => {
  const pathComparison = PathApi.compare(left.path, right.path);

  if (pathComparison !== 0) {
    return pathComparison;
  }

  if (left.offset === right.offset) {
    return 0;
  }

  return left.offset < right.offset ? -1 : 1;
};

const hasContentRootOwnerBetweenDragEndpoints = ({
  anchor,
  editor,
  focus,
}: {
  anchor: RootInteractionDragEndpoint;
  editor: RootInteractionEditor;
  focus: RootInteractionDragEndpoint;
}) => {
  if (
    anchor.root !== focus.root ||
    anchor.owner ||
    focus.owner ||
    anchor.root !== MAIN_ROOT_KEY
  ) {
    return false;
  }

  const [start, end] =
    comparePoints(anchor.point, focus.point) <= 0
      ? [anchor.point, focus.point]
      : [focus.point, anchor.point];

  return findCrossingContentRootOwners(editor).some(
    (owner) =>
      owner.ownerRoot === anchor.root &&
      PathApi.compare(owner.ownerPath, start.path) >= 0 &&
      PathApi.compare(owner.ownerPath, end.path) <= 0
  );
};

const hasContentRootHolderStrictlyBetween = ({
  anchor,
  editor,
  focus,
  root,
}: {
  anchor: Point;
  editor: RootInteractionEditor;
  focus: Point;
  root: RootKey;
}) => {
  const [start, end] =
    comparePoints(anchor, focus) <= 0 ? [anchor, focus] : [focus, anchor];

  return findContentRootOwners(editor).some(
    (owner) =>
      owner.ownerRoot === root &&
      PathApi.compare(owner.ownerPath, start.path) > 0 &&
      PathApi.compare(owner.ownerPath, end.path) < 0
  );
};

const isStoredViewSelectionAcrossRootsOrOwners = (
  viewSelection: PliteViewSelection | null,
  root: RootKey
) => {
  if (!viewSelection) return false;
  const anchorRoot = viewSelection.anchor.point.root ?? MAIN_ROOT_KEY;
  const focusRoot = viewSelection.focus.point.root ?? MAIN_ROOT_KEY;

  return (
    Boolean(viewSelection.anchor.owner || viewSelection.focus.owner) ||
    anchorRoot !== root ||
    focusRoot !== root ||
    viewSelection.segments.parts.some(
      (part) => part.root !== root || Boolean(part.owner)
    )
  );
};

const isDOMPointInPressedEditable = (
  editableRoot: HTMLElement,
  [node]: readonly [Node, number]
) =>
  node.isConnected &&
  containsShadowAware(editableRoot, node) &&
  !findNestedEditable(editableRoot, node);

const anchorDragAtHeldSelection = (
  pressed: RootInteractionDragEndpoint | null,
  pivot: Point,
  root: RootKey
): RootInteractionDragEndpoint | null =>
  pressed?.root === root
    ? { ...pressed, isDOMCoverageBoundary: false, point: pivot }
    : null;

const shouldUseModelProjectedDragSelection = ({
  anchor,
  focus,
  settled,
}: {
  anchor: RootInteractionDragEndpoint;
  focus: RootInteractionDragEndpoint;
  settled: boolean;
}) =>
  anchor.root === focus.root &&
  isSameContentRootOwner(anchor.owner, focus.owner) &&
  (settled || anchor.isDOMCoverageBoundary || focus.isDOMCoverageBoundary);

const findOwnerContainingPoint = (
  owners: readonly PliteViewBoundaryOwner[],
  root: RootKey,
  point: Point
) =>
  root === MAIN_ROOT_KEY
    ? (owners.find(
        (owner) =>
          owner.ownerRoot === root &&
          (PathApi.equals(owner.ownerPath, point.path) ||
            PathApi.isAncestor(owner.ownerPath, point.path))
      ) ?? null)
    : null;

// A content root owner renders no model text, so the native hit test on its
// chrome returns an engine-dependent point, which can sit in another block.
const findOwnerAtChromeTarget = (
  owners: readonly PliteViewBoundaryOwner[],
  root: RootKey,
  target: EventTarget | null
) => {
  if (root !== MAIN_ROOT_KEY || getEditableRootFromTarget(target) !== root) {
    return null;
  }

  const element = closestFlatTree(
    eventTargetToElement(target),
    '[data-editor-node="element"]'
  );
  const path = element ? getPliteNodePathFromDOMElement(element) : null;

  return path
    ? (owners.find(
        (owner) =>
          owner.ownerRoot === root && PathApi.equals(owner.ownerPath, path)
      ) ?? null)
    : null;
};

const resolveContentRootOwnerChromeEdge = ({
  event,
  owner,
}: {
  event: MouseEvent<HTMLElement>;
  owner: PliteViewBoundaryOwner;
}): 'end' | 'start' => {
  const element = eventTargetToElement(getComposedMouseEventTarget(event));
  let ownerElement: Element | null = closestFlatTree(
    element,
    '[data-editor-node="element"]'
  );

  while (ownerElement) {
    const candidatePath =
      getEditableRootFromTarget(ownerElement) === owner.ownerRoot
        ? getPliteNodePathFromDOMElement(ownerElement)
        : null;

    if (candidatePath && PathApi.equals(candidatePath, owner.ownerPath)) {
      break;
    }

    ownerElement = closestFlatTree(
      getFlatTreeParentElement(ownerElement),
      '[data-editor-node="element"]'
    );
  }
  const slotElement = ownerElement
    ? findElementInFlatSubtree(ownerElement, '[data-editor-content-root-slot]')
    : null;

  if (!slotElement) {
    return 'start';
  }

  const slotRect = slotElement.getBoundingClientRect();

  return event.clientY > slotRect.bottom ? 'end' : 'start';
};

const resolveContentRootOwnerChromeEndpoint = ({
  editor,
  event,
  owners,
  point,
  root,
}: {
  editor: RootInteractionEditor;
  event: MouseEvent<HTMLElement>;
  owners: readonly PliteViewBoundaryOwner[];
  point: Point;
  root: RootKey;
}): RootInteractionDragEndpoint | null => {
  const composedTarget = getComposedMouseEventTarget(event);
  const owner =
    findOwnerAtChromeTarget(owners, root, composedTarget) ??
    findOwnerContainingPoint(owners, root, point);

  if (!owner) {
    return null;
  }

  const edge = resolveContentRootOwnerChromeEdge({ event, owner });
  const childPoint = editor.read((state) =>
    getPliteRootBoundaryPoint(
      readRootNodes(editor, state, owner.childRoot),
      edge
    )
  );

  return childPoint
    ? {
        isDOMCoverageBoundary: isDOMCoverageBoundaryTarget(composedTarget),
        owner,
        point: toRootedPoint(childPoint, owner.childRoot),
        root: owner.childRoot,
      }
    : null;
};

const resolveProjectedDragEndpoint = ({
  editor,
  event,
  getMountedViewEditor,
  range: resolvedRange,
  root: resolvedRoot,
}: {
  editor: RootInteractionEditor;
  event: MouseEvent<HTMLElement>;
  getMountedViewEditor: (root: RootKey) => RootInteractionEditor | null;
  range?: Range | null;
  root?: RootKey;
}): RootInteractionDragEndpoint | null => {
  const composedTarget = getComposedMouseEventTarget(event);
  const targetRoot = resolvedRoot ?? getEditableRootFromTarget(composedTarget);
  const targetEditor = getMountedViewEditor(targetRoot) ?? editor;
  const eventRange =
    resolvedRange ?? targetEditor.api.dom.resolveEventRange(event.nativeEvent);
  const coordinatePlacement = eventRange
    ? null
    : getEditableRootChromeCoordinatePlacement({
        editor: targetEditor,
        event,
        includeInsideString: true,
      });
  const range =
    eventRange ??
    (coordinatePlacement
      ? resolvePliteStringPlacementRange({
          editor: targetEditor,
          placement: coordinatePlacement,
        })
      : null);

  if (!range) {
    return null;
  }

  const point = toRootedPoint(RangeApi.start(range), targetRoot);
  const ownerChromeEndpoint =
    targetRoot === MAIN_ROOT_KEY
      ? resolveContentRootOwnerChromeEndpoint({
          editor,
          event,
          owners: findContentRootOwners(editor),
          point,
          root: targetRoot,
        })
      : null;

  if (ownerChromeEndpoint) {
    return ownerChromeEndpoint;
  }

  return {
    isDOMCoverageBoundary: isDOMCoverageBoundaryTarget(composedTarget),
    owner: getContentRootOwnerFromTarget({
      childRoot: targetRoot,
      target: composedTarget,
    }),
    point,
    root: targetRoot,
  };
};

const resolveExistingSelectionProjectedDragEndpoint = ({
  editor,
  event,
  getMountedViewEditor,
}: {
  editor: RootInteractionEditor;
  event: MouseEvent<HTMLElement>;
  getMountedViewEditor: (root: RootKey) => RootInteractionEditor | null;
}): RootInteractionDragEndpoint | null => {
  const composedTarget = getComposedMouseEventTarget(event);
  const element = eventTargetToElement(composedTarget);
  const rawEditableRoot = closestFlatTree(element, '[data-editor="true"]');
  const editableRoot = isDOMHTMLElement(rawEditableRoot)
    ? rawEditableRoot
    : null;

  if (
    !editableRoot ||
    !hasExpandedDOMSelectionInTarget(editableRoot) ||
    !isPointInsideDOMSelection({
      clientX: event.clientX,
      clientY: event.clientY,
      target: editableRoot,
    })
  ) {
    return null;
  }

  const targetRoot = getEditableRootFromTarget(composedTarget);
  const targetEditor = getMountedViewEditor(targetRoot) ?? editor;
  const selection = getSelectionDOMRange(
    targetEditor,
    getEditorSelection(targetEditor)
  );

  if (!selection || !RangeApi.isExpanded(selection)) {
    return null;
  }

  return {
    isDOMCoverageBoundary: isDOMCoverageBoundaryTarget(composedTarget),
    owner: getContentRootOwnerFromTarget({
      childRoot: targetRoot,
      target: composedTarget,
    }),
    point: toRootedPoint(RangeApi.start(selection), targetRoot),
    root: targetRoot,
  };
};

const resolveKnownOwner = (
  owners: readonly PliteViewBoundaryOwner[],
  owner: PliteViewBoundaryOwner | null | undefined
) => (isKnownContentRootOwner(owners, owner) ? owner : null);

const toDragBoundaryPoint = (
  graph: PliteViewBoundaryGraphModel,
  owners: readonly PliteViewBoundaryOwner[],
  endpoint: RootInteractionDragEndpoint
): PliteViewBoundaryPoint | null => {
  const owner = resolveKnownOwner(owners, endpoint.owner);

  if (endpoint.owner && !owner) {
    return null;
  }

  const point = {
    ...(endpoint.affinity ? { affinity: endpoint.affinity } : {}),
    ...(owner ? { owner } : {}),
    point: endpoint.point,
  };

  // The graph holds the view the drag started in: its root and the content
  // roots it owns. A sibling root under the pointer, such as another root of a
  // multi-root document, is outside that view, so the drag stays with the
  // browser and the selection stays in the root where it started.
  return PliteViewBoundaryGraph.resolvePointNode(graph, point) ? point : null;
};

const applyProjectedDragSelection = ({
  anchor,
  editor,
  focus,
  selectionBridge,
}: {
  anchor: RootInteractionDragEndpoint;
  editor: RootInteractionEditor;
  focus: RootInteractionDragEndpoint;
  selectionBridge?: RootInteractionControllerOptions['selectionBridge'];
}) => {
  if (isSameProjectedEndpoint(anchor, focus)) {
    return false;
  }

  const owners = findContentRootOwners(editor);
  const graph = createContentRootViewBoundaryGraph(editor, owners);
  const anchorPoint = toDragBoundaryPoint(graph, owners, anchor);
  const focusPoint = toDragBoundaryPoint(graph, owners, focus);

  if (!anchorPoint || !focusPoint) {
    return false;
  }

  selectionBridge?.beginProjectedDrag();
  writePliteViewSelection(
    editor,
    createPliteViewSelection(graph, {
      anchor: anchorPoint,
      focus: focusPoint,
    }),
    {
      place: () =>
        collapseModelSelectionToProjectedDragAnchor({ anchor, editor }),
    }
  );

  return true;
};

const selectShown = (view: RootInteractionEditor, shown: Range) => {
  const target = toViewStoredTarget(view, shown);

  if (target) dispatchCommand(view, editorCommands.select, { target });
};

const collapseModelSelectionToProjectedDragAnchor = ({
  anchor,
  editor,
}: {
  anchor: RootInteractionDragEndpoint;
  editor: RootInteractionEditor;
}) => {
  const viewRoot = toInternalRoot(editor.read((state) => state.view.root()));

  if (anchor.root !== viewRoot) {
    return;
  }

  const range = withInteractionRangeRoot(
    {
      anchor: anchor.point,
      focus: anchor.point,
    },
    viewRoot
  );
  const selection = editor.read((state) => state.selection());

  if (selection && RangeApi.equals(selection, range)) {
    return;
  }

  selectShown(editor, range);
};

const applyModelProjectedDragSelection = ({
  anchor,
  editor,
  focus,
  projecting,
  selectionBridge,
}: {
  anchor: RootInteractionDragEndpoint;
  editor: RootInteractionEditor;
  focus: RootInteractionDragEndpoint;
  projecting: boolean;
  selectionBridge?: RootInteractionControllerOptions['selectionBridge'];
}) => {
  if (projecting) {
    selectionBridge?.beginProjectedDrag();
  } else if (isSameProjectedEndpoint(anchor, focus)) {
    return false;
  } else {
    selectionBridge?.beforeModelSelection();
  }
  writePliteViewSelection(editor, null, {
    place: () => {
      selectShown(editor, {
        anchor: anchor.point,
        focus: focus.point,
      });
    },
  });

  return true;
};

const getEditableRootChromeCoordinatePlacement = ({
  editor,
  event,
  includeInsideString = false,
}: {
  editor: RootInteractionEditor;
  event: MouseEvent<HTMLElement>;
  includeInsideString?: boolean;
}): PliteStringCoordinatePlacement => {
  const element = eventTargetToElement(getComposedMouseEventTarget(event));
  const isControlView = (candidate: HTMLElement) =>
    !!resolveDOMTargetView(editor, candidate);
  const rawTargetEditableRoot = closestShadowAware(
    element,
    '[data-editor="true"]'
  );
  const targetEditableRoot = isDOMHTMLElement(rawTargetEditableRoot)
    ? rawTargetEditableRoot
    : null;
  const findCurrentTargetEditableRoot = () =>
    event.currentTarget.matches('[data-editor="true"]')
      ? event.currentTarget
      : (findElementsInFlatSubtree(
          event.currentTarget,
          '[data-editor="true"]'
        ).find(
          (candidate): candidate is HTMLElement =>
            isDOMHTMLElement(candidate) && isControlView(candidate)
        ) ?? null);
  let mountedEditableRoot: HTMLElement | null = null;

  try {
    const mountedElement = editor.api.dom.resolveDOMNode(editor);

    mountedEditableRoot = isDOMHTMLElement(mountedElement)
      ? mountedElement
      : null;
  } catch {
    mountedEditableRoot = null;
  }

  const editableRoot =
    targetEditableRoot &&
    containsShadowAware(event.currentTarget, targetEditableRoot) &&
    isControlView(targetEditableRoot)
      ? targetEditableRoot
      : (mountedEditableRoot ?? findCurrentTargetEditableRoot());

  if (!editableRoot) {
    return null;
  }

  return getEditableRootPliteStringCoordinatePlacement({
    editableRoot,
    event: event.nativeEvent,
    includeInsideString,
    target: element,
  });
};

const resolveCoordinatePlacementTarget = ({
  editor,
  event,
  placement,
  textFlowPressPoint,
}: {
  editor: RootInteractionEditor;
  event: MouseEvent<HTMLElement>;
  placement: NonNullable<PliteStringCoordinatePlacement>;
  textFlowPressPoint?: DOMGeometryPoint | null;
}) => {
  const rawTextFlowHost =
    placement.offset == null
      ? closestShadowAware(
          placement.string,
          '[data-editor-text-flow-host="true"]'
        )
      : null;
  const textFlowHost = isDOMHTMLElement(rawTextFlowHost)
    ? rawTextFlowHost
    : null;
  const textFlowPoint =
    textFlowPressPoint ??
    (textFlowHost
      ? getTextFlowPointAtCoordinates({
          host: textFlowHost,
          x: event.clientX,
          y: event.clientY,
        })
      : null);
  const textFlowCaret = textFlowPoint
    ? editor.api.dom.resolvePoint([textFlowPoint[0], textFlowPoint[1]], {
        exactMatch: false,
      })
    : null;

  if (textFlowPoint && textFlowCaret) {
    return {
      placementDOMPoint: { node: textFlowPoint[0], offset: textFlowPoint[1] },
      range: { anchor: textFlowCaret, focus: textFlowCaret },
    };
  }

  return {
    placementDOMPoint: getPliteStringPlacementDOMPoint(placement),
    range:
      resolvePliteStringPlacementRange({ editor, placement }) ??
      editor.api.dom.resolveEventRange(event.nativeEvent),
  };
};

const hasPointerMoved = (
  pending: PendingRootInteraction,
  event: MouseEvent<HTMLElement>
) =>
  Math.abs(event.clientX - pending.clientX) > 4 ||
  Math.abs(event.clientY - pending.clientY) > 4;

const createDragSelectionRange = ({
  anchor,
  endRange,
  startRange,
}: {
  anchor?: Point | null;
  endRange: Range;
  startRange: Range;
}): Range => ({
  anchor: anchor ?? RangeApi.start(startRange),
  focus: RangeApi.end(endRange),
});

const isDragSelectionOppositePointerDirection = ({
  delta,
  nextRange,
  startRange,
}: {
  delta: number;
  nextRange: Range;
  startRange: Range;
}) => {
  const startPoint = RangeApi.start(startRange);
  const nextFocus = nextRange.focus;
  const nextProgress = comparePoints(nextFocus, startPoint);

  if (delta > 0) {
    return nextProgress < 0;
  }

  if (delta < 0) {
    return nextProgress > 0;
  }

  return false;
};

const isRegressiveDragAutoScrollRange = ({
  currentRange,
  delta,
  nextRange,
  startRange,
}: {
  currentRange: Range;
  delta: number;
  nextRange: Range;
  startRange: Range;
}) => {
  if (
    isDragSelectionOppositePointerDirection({
      delta,
      nextRange,
      startRange,
    })
  ) {
    return true;
  }

  const startPoint = RangeApi.start(startRange);
  const currentFocus = currentRange.focus;
  const nextFocus = nextRange.focus;
  const currentProgress = comparePoints(currentFocus, startPoint);

  if (delta > 0) {
    return currentProgress > 0 && comparePoints(nextFocus, currentFocus) < 0;
  }

  if (delta < 0) {
    return currentProgress < 0 && comparePoints(nextFocus, currentFocus) > 0;
  }

  return false;
};

const isRootLocalRange = (range: Range | null, root: RootKey) =>
  !range || (range.anchor.root ?? root) === root;

const canApplyCoordinateDragSelection = (
  pendingInteraction: PendingRootInteraction,
  root: RootKey
) =>
  pendingInteraction.primaryButton &&
  isRootLocalRange(pendingInteraction.startRange, root) &&
  (pendingInteraction.action.type === 'place-native-editable' ||
    pendingInteraction.coordinateDragSelection);

const belongsToInteractionEditor = (
  editor: RootInteractionEditor,
  candidate: HTMLElement
) => {
  const runtimeEditor = findDOMRootRuntime(candidate)?.editor;

  if (!runtimeEditor) return false;
  if (runtimeEditor === editor) return true;

  return (
    !hasMountedDOMRoot(editor) &&
    resolveDOMTargetView(editor, candidate) === runtimeEditor
  );
};

const resolveInteractionEditable = (
  event: MouseEvent<HTMLElement>,
  editor: RootInteractionEditor,
  fallbackEditable?: HTMLElement | null
): HTMLElement | null => {
  if (
    fallbackEditable?.matches('[data-editor="true"]') &&
    belongsToInteractionEditor(editor, fallbackEditable)
  ) {
    return fallbackEditable;
  }

  const current = event.currentTarget;

  if (
    current.matches('[data-editor="true"]') &&
    belongsToInteractionEditor(editor, current)
  ) {
    return current;
  }

  const targetElement = eventTargetToElement(
    getComposedMouseEventTarget(event)
  );
  const targetEditable = closestShadowAware(
    targetElement,
    '[data-editor="true"]'
  );

  if (
    isDOMHTMLElement(targetEditable) &&
    containsShadowAware(current, targetEditable) &&
    belongsToInteractionEditor(editor, targetEditable)
  ) {
    return targetEditable;
  }

  if (!current.matches('[data-editor="true"]')) {
    const ownedDescendants = findElementsInFlatSubtree(
      current,
      '[data-editor="true"]'
    ).filter(
      (candidate): candidate is HTMLElement =>
        isDOMHTMLElement(candidate) &&
        belongsToInteractionEditor(editor, candidate)
    );

    if (ownedDescendants.length === 1) {
      return ownedDescendants[0];
    }

    if (ownedDescendants.length > 1) {
      return (
        ownedDescendants.find((candidate) =>
          isSelectionOwnedByEditable(
            candidate,
            getSelection(candidate.getRootNode() as Document | ShadowRoot),
            findDOMRootRuntime(candidate)?.nodeSelectionFocus()
          )
        ) ?? ownedDescendants[0]
      );
    }
  }

  return null;
};

const clearEditableDOMSelectionForEvent = (
  event: MouseEvent<HTMLElement>,
  editor: RootInteractionEditor,
  fallbackEditable?: HTMLElement | null
) => {
  const editable = resolveInteractionEditable(event, editor, fallbackEditable);

  if (!editable) return;

  const editableEditor = findDOMRootRuntime(editable)?.editor ?? editor;

  if (
    clearEditableDOMSelection(editable, {
      editor: editableEditor,
      policy: 'owned',
    })
  ) {
    return;
  }

  const selection = getSelection(
    editable.getRootNode() as Document | ShadowRoot
  );
  const { anchorNode, focusNode } = readEditableDOMSelectionEndpoints(
    editable,
    selection
  );
  const targetDocument = documentOf(editableEditor);
  const selectionRuntime = [anchorNode, focusNode]
    .map((node) => (node ? findDOMRootRuntime(node) : null))
    .find(
      (runtime) =>
        runtime !== null &&
        runtime.rootRef.current !== null &&
        runtime.rootRef.current !== editable &&
        documentOf(runtime.editor) === targetDocument
    );

  if (!selectionRuntime?.rootRef.current) return;

  clearEditableDOMSelection(selectionRuntime.rootRef.current, {
    editor: selectionRuntime.editor,
    policy: 'owned',
  });
};

const shouldIgnoreDragTarget = (event: MouseEvent<HTMLElement>) => {
  const target = resolveRootInteractionTarget({
    currentTarget: event.currentTarget,
    target: event.target,
  });

  return target.kind === 'external' || target.kind === 'interactive-descendant';
};

const applyProjectedDragSelectionFromEvent = ({
  event,
  getMountedViewEditor,
  projectedDrag,
  selectionBridge,
}: {
  event: MouseEvent<HTMLElement>;
  getMountedViewEditor: (root: RootKey) => RootInteractionEditor | null;
  projectedDrag: PendingProjectedDrag;
  selectionBridge?: RootInteractionControllerOptions['selectionBridge'];
}) => {
  if (
    !hasPointerMoved(
      {
        action: { type: 'ignore' },
        clientX: projectedDrag.clientX,
        clientY: projectedDrag.clientY,
        coordinateDragSelection: false,
        currentRange: null,
        dragAnchor: null,
        nativeSelectedTextClick: false,
        placementDOMPoint: null,
        preventNativeSelection: false,
        primaryButton: true,
        startRange: null,
      },
      event
    )
  ) {
    return false;
  }

  const resolvedFocus = resolveProjectedDragEndpoint({
    editor: projectedDrag.editor,
    event,
    getMountedViewEditor,
  });

  if (!resolvedFocus) {
    return false;
  }
  const focus = settleViewFocus(
    projectedDrag.editor,
    projectedDrag.endpoint,
    resolvedFocus
  );

  const shouldUseView =
    projectedDrag.wroteViewSelection ||
    shouldUseViewProjectedDragSelection({
      anchor: projectedDrag.endpoint,
      editor: projectedDrag.editor,
      focus,
    });
  const appliedView =
    shouldUseView &&
    applyProjectedDragSelection({
      anchor: projectedDrag.endpoint,
      editor: projectedDrag.editor,
      focus,
      selectionBridge,
    });
  if (appliedView) {
    projectedDrag.wroteViewSelection = true;
  }
  const settled = projectedDrag.ownsSettledSelection || focus !== resolvedFocus;
  const shouldUseModel =
    !appliedView &&
    shouldUseModelProjectedDragSelection({
      anchor: projectedDrag.endpoint,
      focus,
      settled,
    });
  const appliedModel =
    shouldUseModel &&
    applyModelProjectedDragSelection({
      anchor: projectedDrag.endpoint,
      editor: projectedDrag.editor,
      focus,
      projecting: settled,
      selectionBridge,
    });

  if (!(appliedView || appliedModel)) {
    return false;
  }
  if (appliedModel && settled) {
    projectedDrag.ownsSettledSelection = true;
  }

  // native-override: prevent native drag selection and runtime mouseup resync once Plite owns a cross-root, boundary, or settled projected drag
  event.preventDefault();
  const viewSelection = readPliteViewSelection(projectedDrag.editor);
  if (
    (appliedModel && settled) ||
    (viewSelection &&
      canUseNativeViewSelection(projectedDrag.editor, viewSelection))
  ) {
    selectionBridge?.syncDOMSelectionToEditor({ preserveScroll: true });
  } else {
    clearEditableDOMSelectionForEvent(
      event,
      projectedDrag.editor,
      projectedDrag.editableElement
    );
  }

  return true;
};

const applyModelDragSelection = ({
  editor,
  range,
  root,
  selectionBridge,
}: {
  editor: RootInteractionEditor;
  range: Range;
  root: RootKey;
  selectionBridge?: RootInteractionControllerOptions['selectionBridge'];
}) => {
  const rootedRange = withInteractionRangeRoot(range, root);
  const useViewSelection =
    (selectionBridge?.isViewportBackedSelection(rootedRange) ?? false) ||
    hasContentRootOwnerBetweenDragEndpoints({
      anchor: {
        isDOMCoverageBoundary: false,
        owner: null,
        point: rootedRange.anchor,
        root,
      },
      editor,
      focus: {
        isDOMCoverageBoundary: false,
        owner: null,
        point: rootedRange.focus,
        root,
      },
    });

  selectionBridge?.beforeModelSelection();
  writePliteViewSelection(
    editor,
    useViewSelection
      ? createPliteViewSelection(
          createContentRootViewBoundaryGraph(
            editor,
            findContentRootOwners(editor)
          ),
          {
            anchor: { point: rootedRange.anchor },
            focus: { point: rootedRange.focus },
          }
        )
      : null,
    {
      place: () =>
        editor.update({ tags: 'skip-scroll-into-view' }, () => {
          selectShown(editor, rootedRange);
        }),
    }
  );
  selectionBridge?.syncDOMSelectionToEditor({ preserveScroll: true });
};

const stopDragAutoScroll = (ref: PendingDragAutoScrollRef) => {
  const state = ref.current;

  state?.cancelScheduledFrame?.();

  state?.releaseCleanup?.();
  ref.current = null;
};

const attachDragAutoScrollReleaseListeners = (
  ref: PendingDragAutoScrollRef,
  rootElement: HTMLElement
) => {
  const document = rootElement.ownerDocument;
  const window = document.defaultView;
  const stop = () => {
    stopDragAutoScroll(ref);
  };

  document.addEventListener('mouseup', stop, true);
  document.addEventListener('pointerup', stop, true);
  document.addEventListener('dragend', stop, true);
  window?.addEventListener('blur', stop, true);

  return () => {
    document.removeEventListener('mouseup', stop, true);
    document.removeEventListener('pointerup', stop, true);
    document.removeEventListener('dragend', stop, true);
    window?.removeEventListener('blur', stop, true);
  };
};

const resolveDragAutoScrollEventRange = ({
  clientX,
  clientY,
  editor,
  rootElement,
}: {
  clientX: number;
  clientY: number;
  editor: RootInteractionEditor;
  rootElement: HTMLElement;
}) => {
  const rootNode = rootElement.getRootNode();
  const hitTestRoot =
    rootNode &&
    'elementFromPoint' in rootNode &&
    typeof (rootNode as ShadowRoot).elementFromPoint === 'function'
      ? (rootNode as Document | ShadowRoot)
      : rootElement.ownerDocument;
  const targetAtPoint = resolveInnermostElementAtPoint(
    hitTestRoot,
    clientX,
    clientY
  );
  let target: EventTarget = rootElement;

  if (targetAtPoint) {
    try {
      if (editor.api.dom.hasDOMNode(targetAtPoint)) {
        target = targetAtPoint;
      }
    } catch {
      target = rootElement;
    }
  }

  return editor.api.dom.resolveEventRange({
    clientX,
    clientY,
    target,
  } as unknown as Event);
};

const extendDragAutoScrollSelection = (
  state: PendingDragAutoScroll,
  {
    clientX,
    clientY,
    delta,
  }: { clientX: number; clientY: number; delta: number }
) => {
  const eventRange = resolveDragAutoScrollEventRange({
    clientX,
    clientY,
    editor: state.editor,
    rootElement: state.rootElement,
  });

  if (!eventRange) return;

  const nextRange = createDragSelectionRange({
    anchor: state.dragAnchor,
    endRange: eventRange,
    startRange: state.startRange,
  });

  if (
    isRegressiveDragAutoScrollRange({
      currentRange: state.currentRange,
      delta,
      nextRange,
      startRange: state.startRange,
    })
  ) {
    return;
  }

  applyModelDragSelection({
    editor: state.editor,
    range: nextRange,
    root: state.root,
    selectionBridge: state.selectionBridge,
  });
  state.currentRange = nextRange;
};

export const applyDragAutoScrollFrame = (state: PendingDragAutoScroll) => {
  const target = getDragAutoScrollTarget({
    clientX: state.clientX,
    clientY: state.clientY,
    rootElement: state.rootElement,
  });

  if (!target?.scroll()) {
    return false;
  }

  extendDragAutoScrollSelection(state, target);

  return true;
};

const scheduleDragAutoScroll = (
  ref: PendingDragAutoScrollRef,
  domPhaseScheduler: DOMPhaseScheduler
) => {
  const state = ref.current;

  if (!state || state.cancelScheduledFrame !== null) {
    return;
  }

  state.cancelScheduledFrame = domPhaseScheduler.schedule(
    'dom-read',
    'drag-auto-scroll',
    () => {
      const latest = ref.current;

      if (!latest) {
        return;
      }

      latest.cancelScheduledFrame = null;

      if (applyDragAutoScrollFrame(latest)) {
        scheduleDragAutoScroll(ref, domPhaseScheduler);
      } else {
        stopDragAutoScroll(ref);
      }
    },
    { timing: 'animation-frame' }
  );
};

const updateDragAutoScroll = (
  ref: PendingDragAutoScrollRef,
  state: Omit<PendingDragAutoScroll, 'cancelScheduledFrame' | 'releaseCleanup'>,
  domPhaseScheduler: DOMPhaseScheduler
) => {
  if (
    !getDragAutoScrollTarget({
      clientX: state.clientX,
      clientY: state.clientY,
      rootElement: state.rootElement,
    })
  ) {
    stopDragAutoScroll(ref);
    return;
  }

  const cancelScheduledFrame = ref.current?.cancelScheduledFrame ?? null;
  let releaseCleanup = ref.current?.releaseCleanup ?? null;

  if (ref.current?.rootElement !== state.rootElement) {
    releaseCleanup?.();
    releaseCleanup = attachDragAutoScrollReleaseListeners(
      ref,
      state.rootElement
    );
  }

  ref.current = {
    ...state,
    cancelScheduledFrame,
    releaseCleanup,
  };
  scheduleDragAutoScroll(ref, domPhaseScheduler);
};

export const useRootInteractionController = ({
  disabled,
  editor,
  getMountedViewEditor,
  ignoreBlankEditableRootClicks = false,
  root,
  runtime: rootRuntime,
  selection,
  selectionBridge,
}: RootInteractionControllerOptions): RootInteractionController => {
  const { owner: slotOwner } = useContext(PliteContentRootContext);
  const viewOwner = slotOwner?.childRoot === root ? slotOwner : null;
  const [pendingInteractionRef] = useState(() => ({
    current: ignoreInteraction(),
  }));
  const interactionEpochRef = useRef(0);
  const pendingDragAutoScrollRef = useRef<PendingDragAutoScroll | null>(null);
  const ownedProjectedDragRef = useRef<PendingProjectedDrag | null>(null);
  const cancelNextPressRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      stopDragAutoScroll(pendingDragAutoScrollRef);
      cancelNextPressRef.current?.();
      cancelNextPressRef.current = null;
      const ownedProjectedDrag = ownedProjectedDragRef.current;
      if (ownedProjectedDrag) {
        ownedProjectedDragRef.current = null;
        cancelPendingProjectedDrag(ownedProjectedDrag);
      }
    },
    []
  );
  const scheduleInteractionFrame = useCallback(
    (
      label: string,
      callback: (runtime: EditableDOMRuntime) => void,
      {
        phase = 'selection-repair',
        target,
        timing = 'animation-frame',
      }: {
        phase?: DOMPhase;
        target?: HTMLElement | null;
        timing?: DOMPhaseTiming;
      } = {}
    ) => {
      const mountedEditor = getMountedViewEditor(root) ?? editor;
      const runtime =
        rootRuntime ??
        (target ? findMountedEditableDOMRuntime(target) : null) ??
        getMountedEditableDOMRuntime(mountedEditor) ??
        getMountedEditableDOMRuntime(editor);

      return runtime?.domPhaseScheduler.schedule(
        phase,
        label,
        () => callback(runtime),
        {
          timing,
        }
      );
    },
    [editor, getMountedViewEditor, root, rootRuntime]
  );
  const scheduleHeldFrame = useCallback(
    (
      label: string,
      callback: () => void,
      target: HTMLElement,
      phase: DOMPhase = 'selection-repair'
    ) => {
      const release =
        (
          rootRuntime ?? findMountedEditableDOMRuntime(target)
        )?.pressFence.hold() ?? (() => {});
      const scheduled = scheduleInteractionFrame(
        label,
        () => {
          try {
            callback();
          } finally {
            release();
          }
        },
        { phase, target }
      );

      if (!scheduled) release();

      return scheduled;
    },
    [rootRuntime, scheduleInteractionFrame]
  );
  const focusRoot = useCallback(
    ({
      fallbackSelection,
      receipt,
      superseded,
      selection: selectionPreference = selection,
    }: {
      fallbackSelection?: RootInteractionFocusSelection;
      receipt?: number;
      superseded?: ReturnType<typeof watchFocusSuperseded>;
      selection?: RootInteractionFocusSelection;
    } = {}) => {
      if (superseded?.()) return;

      const view = getMountedViewEditor(root) ?? editor;
      const element = rootRuntime?.rootElement;

      focusPressedView(element);
      activateViewCaret(view, {
        fallback: fallbackSelection === 'end' ? 'end' : undefined,
        focus: true,
        superseded: watchFocusSuperseded(view, element),
        press: true,
        receipt,
        target: selectionPreference === 'end' ? 'end' : undefined,
      });
    },
    [editor, getMountedViewEditor, root, rootRuntime, selection]
  );

  const applyInteractionAction = useCallback(
    (
      action: RootInteractionMouseUpAction,
      options: {
        keepScroll?: boolean;
        placementDOMPoint?: PliteStringPlacementDOMPoint | null;
        receipt?: number;
        superseded?: ReturnType<typeof watchFocusSuperseded>;
      } = {}
    ) => {
      if (action.type === 'ignore') {
        return;
      }
      const focusEditor = getMountedViewEditor(root) ?? editor;

      if (action.type === 'set-selection') {
        const range = withInteractionRangeRoot(action.range, root);
        const selectionRoot = range.anchor.root ?? root;

        if (selectionRoot !== root) {
          const selectionEditor = getMountedViewEditor(selectionRoot);

          if (selectionEditor) {
            writePliteViewSelection(focusEditor, null, {
              place: () => {
                selectShown(selectionEditor, range);
              },
            });
            focusPliteEditableAfterEventFrame(selectionEditor, {
              receipt: getPlacementGeneration(selectionEditor),
            });
          }
          return;
        }

        selectionBridge?.beforeModelSelection();
        focusPressedView(rootRuntime?.rootElement);
        focusEditor.api.dom.editable()?.focus({ preventScroll: true });
        writePliteViewSelection(
          focusEditor,
          hasContentRootOwnerBetweenDragEndpoints({
            anchor: {
              isDOMCoverageBoundary: false,
              owner: null,
              point: range.anchor,
              root,
            },
            editor: focusEditor,
            focus: {
              isDOMCoverageBoundary: false,
              owner: null,
              point: range.focus,
              root,
            },
          })
            ? createPliteViewSelection(
                createContentRootViewBoundaryGraph(
                  focusEditor,
                  findContentRootOwners(focusEditor)
                ),
                {
                  anchor: { point: range.anchor },
                  focus: { point: range.focus },
                }
              )
            : null,
          {
            place: () => {
              writeCollapsedModelSelectionDOMPreference(
                focusEditor,
                range,
                options.placementDOMPoint ?? null
              );
              const { keepScroll } = options;
              const select = () => selectShown(focusEditor, range);

              if (keepScroll) {
                focusEditor.update((tx) => {
                  select();
                  tx.tags.add('skip-scroll-into-view');
                });
              } else {
                select();
              }
            },
          }
        );
        const receipt = getPlacementGeneration(focusEditor);

        focusPliteEditableAfterEventFrame(focusEditor, { receipt });
        const syncOptions = { preserveScroll: options.keepScroll };

        selectionBridge?.syncDOMSelectionToEditor(syncOptions);
        scheduleInteractionFrame(
          'root-interaction-selection-sync',
          (focusRuntime) => {
            if (
              getDeferredSelectionWriteStatus({
                editable: focusRuntime.rootElement,
                editor: focusEditor,
                inputController: focusRuntime.inputController,
                receipt,
              }) !== 'ready'
            ) {
              return;
            }
            selectionBridge?.syncDOMSelectionToEditor(syncOptions);
          }
        );
        return;
      }

      focusRoot({
        fallbackSelection: action.fallbackSelection,
        receipt: options.receipt,
        superseded: options.superseded,
        selection: action.selection,
      });
    },
    [
      editor,
      focusRoot,
      getMountedViewEditor,
      root,
      rootRuntime,
      scheduleInteractionFrame,
      selectionBridge,
    ]
  );

  const onMouseDownCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event) => {
      profilePliteReactDuration('root-mousedown.capture', () => {
        const button = event.button ?? 0;

        if (
          disabled ||
          event.defaultPrevented ||
          (button !== 0 && button !== 2)
        ) {
          return;
        }

        const target = resolveRootInteractionTarget({
          control: editor,
          currentTarget: event.currentTarget,
          target: event.target,
        });

        if (
          button === 2 &&
          (target.kind === 'root-chrome' || target.kind === 'editable-root')
        ) {
          return;
        }

        interactionEpochRef.current += 1;

        stopDragAutoScroll(pendingDragAutoScrollRef);
        const editableRoot =
          target.kind === 'editable-root' || target.kind === 'native-editable'
            ? target.editableRoot
            : null;
        let action = resolveRootInteractionMouseDown({
          editableRootFocused: editableRoot
            ? isElementFocused(editableRoot)
            : undefined,
          target,
        });
        const pressRuntime =
          rootRuntime ??
          (editableRoot ? findMountedEditableDOMRuntime(editableRoot) : null) ??
          findMountedEditableDOMRuntime(event.currentTarget);
        const isTouchOrCoarsePress =
          pressRuntime?.inputController.state.lastTouchPointerDownTimestamp !=
            null ||
          (
            event.nativeEvent as globalThis.MouseEvent & {
              sourceCapabilities?: { firesTouchEvents: boolean } | null;
            }
          ).sourceCapabilities?.firesTouchEvents === true ||
          event.currentTarget.ownerDocument.defaultView?.matchMedia?.(
            '(pointer: coarse)'
          )?.matches === true;
        const pressOnExpandedSelection =
          target.kind === 'native-editable' &&
          isPointInsideDOMSelection({
            clientX: event.clientX,
            clientY: event.clientY,
            slopX: isTouchOrCoarsePress ? TOUCH_SELECTION_SLOP_X : 0,
            slopY: isTouchOrCoarsePress ? TOUCH_SELECTION_SLOP_Y : 0,
            target: event.currentTarget,
          });
        const rawTextFlowPressHost =
          target.kind === 'native-editable' &&
          event.button === 0 &&
          event.detail <= 1 &&
          !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) &&
          !pressOnExpandedSelection &&
          !closestShadowAware(target.target, '[data-editor-zero-width]') &&
          !isTapOnTextBlock(event, target.target)
            ? closestShadowAware(
                target.target,
                '[data-editor-text-flow-host="true"]'
              )
            : null;
        const textFlowPressHost = isDOMHTMLElement(rawTextFlowPressHost)
          ? rawTextFlowPressHost
          : null;
        const textFlowPressPoint =
          textFlowPressHost &&
          !isInlineElementTextFlowHost(textFlowPressHost) &&
          caretShowsPointOffTextFlowCharacters({
            host: textFlowPressHost,
            x: event.clientX,
            y: event.clientY,
          })
            ? getTextFlowPointAtCoordinates({
                host: textFlowPressHost,
                x: event.clientX,
                y: event.clientY,
              })
            : null;
        const nativeEditableTextBlockHit =
          !textFlowPressPoint &&
          !ignoreBlankEditableRootClicks &&
          target.kind === 'native-editable' &&
          event.button === 0 &&
          !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) &&
          isEditableTextBlock(target.target) &&
          hasNativeTextPointInTarget({
            target: target.target,
            x: event.clientX,
            y: event.clientY,
          });
        const nativeEditableTextHit =
          !textFlowPressPoint &&
          target.kind === 'native-editable' &&
          (isTapOnTextBlock(event, target.target) ||
            nativeEditableTextBlockHit ||
            closestShadowAware(target.target, NATIVE_EDITABLE_TEXT_TARGET) !==
              null);
        const nativeEditableTextTarget =
          nativeEditableTextHit ||
          (target.kind === 'native-editable' &&
            closestShadowAware(
              target.target,
              '[data-editor-inline="true"][data-editor-node="element"]'
            ) !== null);
        const nativeEditableMultiClick =
          nativeEditableTextTarget && event.detail > 1;
        const nativeEditableSelectedTextTarget =
          nativeEditableTextTarget && pressOnExpandedSelection;
        const nativeEditableModifiedClick =
          nativeEditableTextTarget &&
          (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);
        const modelOwnsExpandedSelectionReplacementClick =
          nativeEditableTextTarget &&
          !nativeEditableMultiClick &&
          !nativeEditableSelectedTextTarget &&
          !nativeEditableModifiedClick &&
          hasExpandedDOMSelectionInTarget(event.currentTarget);
        const nativeEditableTableCellTarget =
          nativeEditableTextTarget &&
          Boolean(closestShadowAware(target.target, 'td, th'));
        const nativeSelectionOwnsInteraction =
          nativeEditableTextTarget &&
          !modelOwnsExpandedSelectionReplacementClick &&
          (!nativeEditableTableCellTarget ||
            nativeEditableMultiClick ||
            nativeEditableSelectedTextTarget ||
            nativeEditableModifiedClick);

        if (modelOwnsExpandedSelectionReplacementClick) {
          action = { type: 'place-native-editable' };
        } else if (nativeSelectionOwnsInteraction) {
          action = { type: 'ignore' };
        }

        const nativeEditableChromeTarget =
          target.kind === 'native-editable' && !nativeEditableTextHit;
        const shouldResolveRootChromeFromCoordinates =
          !nativeEditableMultiClick &&
          !nativeEditableSelectedTextTarget &&
          !nativeEditableModifiedClick &&
          (action.type === 'place-editable-root' ||
            target.kind === 'editable-root' ||
            target.kind === 'root-chrome' ||
            (target.kind === 'native-editable' &&
              (action.type !== 'ignore' ||
                ignoreBlankEditableRootClicks ||
                nativeEditableChromeTarget)));
        const rootChromeCoordinatePlacement: PliteStringCoordinatePlacement =
          textFlowPressHost && textFlowPressPoint
            ? {
                edge: 'start',
                rect: textFlowPressHost.getBoundingClientRect(),
                source: 'string-edge',
                string: textFlowPressHost,
              }
            : shouldResolveRootChromeFromCoordinates
              ? profilePliteReactDuration(
                  'root-mousedown.resolve-coordinate-placement',
                  () =>
                    getEditableRootChromeCoordinatePlacement({
                      editor,
                      event,
                      includeInsideString: target.kind === 'native-editable',
                    })
                )
              : null;
        const rootEdgeCoordinatePlacement =
          rootChromeCoordinatePlacement?.source === 'root-edge';
        const placeRootChromeFromCoordinates =
          rootChromeCoordinatePlacement !== null;
        const focusedNativeEditableCoordinateTarget =
          !nativeEditableMultiClick &&
          !nativeEditableSelectedTextTarget &&
          !nativeEditableModifiedClick &&
          ignoreBlankEditableRootClicks &&
          action.type === 'ignore' &&
          target.kind === 'native-editable';
        const ignoreBlankNativeEditableClick =
          focusedNativeEditableCoordinateTarget &&
          (!placeRootChromeFromCoordinates || rootEdgeCoordinatePlacement);
        const rootChromeSelfTarget =
          target.kind === 'root-chrome' &&
          target.target === event.currentTarget;
        const coordinatePlacementOwnsMouseDown =
          placeRootChromeFromCoordinates &&
          !rootEdgeCoordinatePlacement &&
          (action.type !== 'ignore' ||
            focusedNativeEditableCoordinateTarget ||
            nativeEditableChromeTarget ||
            target.kind === 'editable-root' ||
            (target.kind === 'root-chrome' && !rootChromeSelfTarget));
        const coordinateDragRootChromePlacement =
          coordinatePlacementOwnsMouseDown && !rootEdgeCoordinatePlacement;
        const ignoreBlankEditableRootClick =
          ignoreBlankEditableRootClicks &&
          target.kind === 'editable-root' &&
          (action.type === 'place-editable-root' || action.type === 'ignore') &&
          (!placeRootChromeFromCoordinates || rootEdgeCoordinatePlacement);
        const ignoreBlankRootChromeClick =
          ignoreBlankEditableRootClicks &&
          action.type === 'activate-root' &&
          target.kind === 'root-chrome' &&
          (!placeRootChromeFromCoordinates || rootEdgeCoordinatePlacement);
        const ignoreBlankNativeEditableChromeClick =
          ignoreBlankEditableRootClicks &&
          nativeEditableChromeTarget &&
          (!placeRootChromeFromCoordinates || rootEdgeCoordinatePlacement);

        if (
          ignoreBlankEditableRootClick ||
          ignoreBlankNativeEditableClick ||
          ignoreBlankRootChromeClick ||
          ignoreBlankNativeEditableChromeClick
        ) {
          action = { type: 'ignore' };
        } else if (
          action.type === 'place-native-editable' ||
          coordinateDragRootChromePlacement
        ) {
          action = { type: 'place-native-editable' };
        }

        const preventNativeSelection =
          action.type === 'place-native-editable' ||
          coordinatePlacementOwnsMouseDown ||
          ignoreBlankEditableRootClick ||
          ignoreBlankNativeEditableClick ||
          ignoreBlankRootChromeClick ||
          ignoreBlankNativeEditableChromeClick;

        const focusEditor = getMountedViewEditor(root) ?? editor;
        const coordinatePlacementTarget = rootChromeCoordinatePlacement
          ? profilePliteReactDuration(
              'root-mousedown.resolve-start-range',
              () =>
                resolveCoordinatePlacementTarget({
                  editor: focusEditor,
                  event,
                  placement: rootChromeCoordinatePlacement,
                  textFlowPressPoint,
                })
            )
          : null;
        const startRange = coordinatePlacementTarget
          ? coordinatePlacementTarget.range
          : action.type === 'place-native-editable'
            ? profilePliteReactDuration(
                'root-mousedown.resolve-start-range',
                () => focusEditor.api.dom.resolveEventRange(event.nativeEvent)
              )
            : null;
        const placementDOMPoint =
          coordinatePlacementTarget?.placementDOMPoint ?? null;
        // A content root owner hides its own children, so a click on its
        // chrome places the caret in its content root instead.
        const ownerChromeClickEndpoint =
          startRange && RangeApi.isCollapsed(startRange)
            ? resolveContentRootOwnerChromeEndpoint({
                editor,
                event,
                owners: findContentRootOwners(editor),
                point: startRange.anchor,
                root,
              })
            : null;
        const clickRange = ownerChromeClickEndpoint
          ? {
              anchor: ownerChromeClickEndpoint.point,
              focus: ownerChromeClickEndpoint.point,
            }
          : startRange;
        const isPrimaryShiftPlacementPress =
          !viewOwner &&
          action.type === 'place-native-editable' &&
          !nativeEditableTextTarget &&
          event.button === 0 &&
          event.shiftKey &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          clickRange !== null &&
          !ownerChromeClickEndpoint;
        const modelSelection = isPrimaryShiftPlacementPress
          ? focusEditor.read((state) => state.selection())
          : null;
        const storedViewSelection = isPrimaryShiftPlacementPress
          ? readPliteViewSelection(focusEditor)
          : null;
        const pressedPoint =
          isPrimaryShiftPlacementPress &&
          clickRange &&
          (clickRange.focus.root ?? root) === root
            ? toRootedPoint(clickRange.focus, root)
            : null;
        const shiftFrom =
          pressedPoint &&
          RangeApi.isRange(modelSelection) &&
          (modelSelection.anchor.root ?? MAIN_ROOT_KEY) === root &&
          (modelSelection.focus.root ?? MAIN_ROOT_KEY) === root &&
          !isStoredViewSelectionAcrossRootsOrOwners(storedViewSelection, root)
            ? withInteractionRangeRoot(modelSelection, root)
            : null;
        const keepsFarEnd = rootRuntime
          ? rootRuntime.isAppleHost && !rootRuntime.isGeckoHost
          : usesAppleDOMHotkeys(event.nativeEvent) &&
            !isGeckoDOMHost(event.nativeEvent);
        const shiftPivot =
          shiftFrom && pressedPoint
            ? toRootedPoint(
                getShiftSpanFrom({
                  editor: focusEditor,
                  keepsFarEnd,
                  point: pressedPoint,
                  selection: shiftFrom,
                }).anchor,
                root
              )
            : null;
        const pressedEditable = shiftPivot
          ? target.kind === 'root-chrome'
            ? placementDOMPoint
              ? (findMountedEditableDOMRuntime(placementDOMPoint.node)
                  ?.rootElement ?? null)
              : null
            : editableRoot
          : null;
        const shiftSpanHasHolderBetween =
          shiftPivot && pressedPoint
            ? hasContentRootHolderStrictlyBetween({
                anchor: shiftPivot,
                editor: focusEditor,
                focus: pressedPoint,
                root,
              })
            : false;
        const pivotDOMPoint =
          shiftPivot &&
          pressedPoint &&
          !shiftSpanHasHolderBetween &&
          pressedEditable
            ? resolveDOMPointInRoot(focusEditor, shiftPivot, pressedEditable)
            : null;
        const focusDOMPoint =
          pivotDOMPoint && pressedPoint && pressedEditable
            ? placementDOMPoint &&
              placementDOMPoint.node.nodeType === 3 &&
              isDOMPointInPressedEditable(pressedEditable, [
                placementDOMPoint.node,
                placementDOMPoint.offset,
              ])
              ? ([placementDOMPoint.node, placementDOMPoint.offset] as [
                  Node,
                  number,
                ])
              : resolveDOMPointInRoot(
                  focusEditor,
                  pressedPoint,
                  pressedEditable
                )
            : null;
        const nativeShiftWrite =
          shiftPivot &&
          pressedPoint &&
          pressedEditable &&
          pivotDOMPoint &&
          focusDOMPoint &&
          isDOMPointInPressedEditable(pressedEditable, pivotDOMPoint) &&
          isDOMPointInPressedEditable(pressedEditable, focusDOMPoint)
            ? {
                editable: pressedEditable,
                focus: focusDOMPoint,
                pivot: pivotDOMPoint,
                range: { anchor: shiftPivot, focus: pressedPoint },
              }
            : null;

        if (ignoreBlankEditableRootClick && !startRange) {
          action = { type: 'ignore' };
        }

        const existingSelectionProjectedDragEndpoint = nativeEditableTextTarget
          ? profilePliteReactDuration(
              'root-mousedown.resolve-existing-selection-endpoint',
              () =>
                resolveExistingSelectionProjectedDragEndpoint({
                  editor,
                  event,
                  getMountedViewEditor,
                })
            )
          : null;
        const resolvedProjectedDragEndpoint =
          event.button !== 0 ||
          nativeEditableMultiClick ||
          ignoreBlankEditableRootClick ||
          ignoreBlankNativeEditableClick ||
          ignoreBlankRootChromeClick ||
          rootEdgeCoordinatePlacement
            ? null
            : (existingSelectionProjectedDragEndpoint ??
              profilePliteReactDuration(
                'root-mousedown.resolve-projected-drag-endpoint',
                () =>
                  resolveProjectedDragEndpoint({
                    editor,
                    event,
                    getMountedViewEditor,
                    range: startRange ?? undefined,
                    root: rootChromeCoordinatePlacement ? root : undefined,
                  })
              ));
        const projectedDragEndpoint = shiftPivot
          ? (anchorDragAtHeldSelection(
              resolvedProjectedDragEndpoint,
              shiftPivot,
              root
            ) ?? resolvedProjectedDragEndpoint)
          : resolvedProjectedDragEndpoint;

        const projectedDragEditor = projectedDragEndpoint?.owner
          ? (getMountedViewEditor(projectedDragEndpoint.owner.ownerRoot) ??
            editor)
          : editor;

        let nativeShiftPress = false;

        const eventDocument = event.currentTarget.ownerDocument;
        const previousProjectedDrag = getPendingProjectedDrag(eventDocument);

        previousProjectedDrag?.releaseCleanup();
        previousProjectedDrag?.finish();
        let activeProjectedDrag: PendingProjectedDrag | null = null;
        if (projectedDragEndpoint) {
          const nextProjectedDrag: PendingProjectedDrag = {
            clientX: event.clientX,
            clientY: event.clientY,
            browserOwned: nativeSelectionOwnsInteraction,
            cancel: () => {
              setNativeSelectionDragActive(rootRuntime, false);
              if (
                !nextProjectedDrag.browserOwned &&
                (!nativeShiftPress ||
                  nextProjectedDrag.wroteViewSelection ||
                  nextProjectedDrag.ownsSettledSelection)
              ) {
                selectionBridge?.finishProjectedDrag();
              }
            },
            editableElement: resolveInteractionEditable(
              event,
              projectedDragEditor
            ),
            editor: projectedDragEditor,
            endpoint: projectedDragEndpoint,
            ownerDocument: eventDocument,
            ownsSettledSelection: false,
            runtime: rootRuntime,
            wroteViewSelection: false,
            finish: () => {
              setNativeSelectionDragActive(rootRuntime, false);
              if (
                !nextProjectedDrag.browserOwned &&
                (!nativeShiftPress ||
                  nextProjectedDrag.wroteViewSelection ||
                  nextProjectedDrag.ownsSettledSelection)
              ) {
                selectionBridge?.finishProjectedDrag();
                refreshPliteViewSelection(projectedDragEditor);
              }
              if (nextProjectedDrag.ownsSettledSelection) {
                focusPliteEditableAfterEventFrame(
                  getMountedViewEditor(projectedDragEndpoint.root) ??
                    projectedDragEditor
                );
              }
            },
            releaseCleanup: () => {},
          };

          activeProjectedDrag = nextProjectedDrag;
          setPendingProjectedDrag(eventDocument, nextProjectedDrag);
          ownedProjectedDragRef.current = nextProjectedDrag;
        } else {
          setPendingProjectedDrag(eventDocument, null);
          ownedProjectedDragRef.current = null;
        }
        if (nativeSelectionOwnsInteraction && event.button === 0) {
          setNativeSelectionDragActive(rootRuntime, true);
        }
        if (
          activeProjectedDrag?.browserOwned &&
          !nativeEditableMultiClick &&
          !nativeEditableSelectedTextTarget &&
          !nativeEditableModifiedClick
        ) {
          writePliteViewSelection(activeProjectedDrag.editor, null);
          collapseModelSelectionToProjectedDragAnchor({
            anchor: activeProjectedDrag.endpoint,
            editor: activeProjectedDrag.editor,
          });
        }
        if (activeProjectedDrag) {
          activeProjectedDrag.releaseCleanup =
            attachProjectedDragReleaseListeners(
              activeProjectedDrag,
              event.currentTarget
            );
        }

        pendingInteractionRef.current = {
          action,
          clientX: event.clientX,
          clientY: event.clientY,
          coordinateDragSelection: coordinateDragRootChromePlacement,
          currentRange: nativeShiftWrite ? nativeShiftWrite.range : clickRange,
          dragAnchor: nativeShiftWrite ? nativeShiftWrite.range.anchor : null,
          nativeSelectedTextClick: nativeEditableSelectedTextTarget,
          placementDOMPoint,
          preventNativeSelection,
          primaryButton: button === 0,
          startRange: clickRange,
        };

        if (
          preventNativeSelection ||
          ('preventDefault' in action && action.preventDefault)
        ) {
          // native-override: prevent browser caret fallback or focus blur when Plite owns root activation, coordinate placement, Shift-click, or blank-click suppression
          event.preventDefault();
        }

        if (action.type === 'ignore') {
          return;
        }

        const armedInteraction = pendingInteractionRef.current;

        cancelNextPressRef.current?.();
        cancelNextPressRef.current = onNextPress(event.currentTarget, () => {
          cancelNextPressRef.current = null;
          if (pendingInteractionRef.current === armedInteraction) {
            pendingInteractionRef.current = ignoreInteraction();
          }
        });

        if (
          action.type === 'place-editable-root' &&
          rootEdgeCoordinatePlacement
        ) {
          clearEditableDOMSelectionForEvent(event, editor);
        }

        if (action.type === 'place-editable-root') {
          return;
        }

        if (action.type === 'place-native-editable') {
          if (nativeShiftWrite && shiftFrom) {
            const selectionTree = nativeShiftWrite.editable.getRootNode() as
              | Document
              | ShadowRoot;
            const domSelection = getSelection(selectionTree);

            if (domSelection) {
              const domMatches = sameDOMSelectionPoints(
                readEditableDOMSelectionPoints(
                  nativeShiftWrite.editable,
                  domSelection
                ),
                {
                  anchor: nativeShiftWrite.pivot,
                  focus: nativeShiftWrite.focus,
                }
              );
              const alreadySelected =
                domMatches &&
                RangeApi.equals(shiftFrom, nativeShiftWrite.range);

              if (readPliteViewSelection(focusEditor)) {
                writePliteViewSelection(focusEditor, null);
              }
              focusPressedView(nativeShiftWrite.editable);
              if (!isElementFocused(nativeShiftWrite.editable)) {
                nativeShiftWrite.editable.focus({ preventScroll: true });
              }
              const accepted = domMatches
                ? canWriteEditableDOMSelection(nativeShiftWrite.editable, {
                    editor: focusEditor,
                  })
                : writeEditableDOMSelection(
                    nativeShiftWrite.editable,
                    {
                      anchor: nativeShiftWrite.pivot,
                      focus: nativeShiftWrite.focus,
                    },
                    { editor: focusEditor, record: 'user' }
                  );

              if (!accepted) {
                return;
              }

              const mountedRuntime = findMountedEditableDOMRuntime(
                nativeShiftWrite.editable
              );

              nativeShiftPress = true;
              mountedRuntime?.markOwnedPressGesture();
              mountedRuntime?.prepareNativeShiftSelection(!alreadySelected);
              return;
            }
            pendingInteractionRef.current.dragAnchor = null;
            pendingInteractionRef.current.currentRange = clickRange;
          }
          if (clickRange) {
            profilePliteReactDuration(
              'root-mousedown.apply-place-native-selection',
              () =>
                applyInteractionAction(
                  {
                    range: clickRange,
                    type: 'set-selection',
                  },
                  { placementDOMPoint }
                )
            );
          }
          return;
        }

        const receipt = getPlacementGeneration(focusEditor);
        const superseded = watchFocusSuperseded(
          focusEditor,
          event.currentTarget
        );

        scheduleHeldFrame(
          'root-interaction-mouse-down',
          () => {
            applyInteractionAction(
              resolveRootInteractionMouseUp({
                eventRange: null,
                pendingAction: action,
                selection,
              }),
              { receipt, superseded }
            );
          },
          event.currentTarget,
          'model'
        );
      });
    },
    [
      applyInteractionAction,
      disabled,
      editor,
      getMountedViewEditor,
      ignoreBlankEditableRootClicks,
      pendingInteractionRef,
      root,
      rootRuntime,
      scheduleHeldFrame,
      selection,
      selectionBridge,
      viewOwner,
    ]
  );

  const onMouseMoveCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event) => {
      const pendingInteraction = pendingInteractionRef.current;
      const projectedDrag = getPendingProjectedDrag(
        event.currentTarget.ownerDocument
      );

      if ((event.buttons & 1) === 0) {
        setNativeSelectionDragActive(rootRuntime, false);
        if (projectedDrag) {
          finishPendingProjectedDrag(projectedDrag);
        }
        stopDragAutoScroll(pendingDragAutoScrollRef);
        return;
      }

      if (
        ((projectedDrag && !projectedDrag.browserOwned) ||
          canApplyCoordinateDragSelection(pendingInteraction, root)) &&
        shouldIgnoreDragTarget(event)
      ) {
        // native-override: prevent native text selection from leaking into external or interactive targets during an active Plite-owned drag
        event.preventDefault();
        stopDragAutoScroll(pendingDragAutoScrollRef);
        return;
      }

      if (
        projectedDrag &&
        applyProjectedDragSelectionFromEvent({
          event,
          getMountedViewEditor,
          projectedDrag,
          selectionBridge,
        })
      ) {
        projectedDrag.browserOwned = false;
        setNativeSelectionDragActive(rootRuntime, false);
        stopDragAutoScroll(pendingDragAutoScrollRef);
        return;
      }

      if (
        disabled ||
        !canApplyCoordinateDragSelection(pendingInteraction, root)
      ) {
        stopDragAutoScroll(pendingDragAutoScrollRef);
        return;
      }

      const focusEditor = getMountedViewEditor(root) ?? editor;
      const eventRange = focusEditor.api.dom.resolveEventRange(
        event.nativeEvent
      );

      if (
        pendingInteraction.startRange &&
        hasPointerMoved(pendingInteraction, event)
      ) {
        // native-override: prevent native browser drag selection while Plite owns coordinate drag selection and autoscroll
        event.preventDefault();

        if (eventRange) {
          const nextRange = createDragSelectionRange({
            anchor: pendingInteraction.dragAnchor,
            endRange: eventRange,
            startRange: pendingInteraction.startRange,
          });
          applyModelDragSelection({
            editor: focusEditor,
            range: nextRange,
            root,
            selectionBridge,
          });
          pendingInteraction.currentRange = nextRange;
        }

        const runtime =
          findMountedEditableDOMRuntime(event.currentTarget) ??
          getMountedEditableDOMRuntime(focusEditor);
        const phaseScheduler =
          rootRuntime?.domPhaseScheduler ?? runtime?.domPhaseScheduler;

        if (phaseScheduler) {
          updateDragAutoScroll(
            pendingDragAutoScrollRef,
            {
              clientX: event.clientX,
              clientY: event.clientY,
              currentRange:
                pendingInteraction.currentRange ??
                pendingInteraction.startRange,
              dragAnchor: pendingInteraction.dragAnchor,
              editor: focusEditor,
              root,
              rootElement: event.currentTarget,
              selectionBridge,
              startRange: pendingInteraction.startRange,
            },
            phaseScheduler
          );
        } else {
          stopDragAutoScroll(pendingDragAutoScrollRef);
        }
      } else {
        stopDragAutoScroll(pendingDragAutoScrollRef);
      }
    },
    [
      disabled,
      editor,
      getMountedViewEditor,
      pendingInteractionRef,
      root,
      rootRuntime,
      selectionBridge,
    ]
  );

  const onMouseUpCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event) => {
      const button = event.button ?? 0;

      if (button !== 0 && button !== 2) {
        return;
      }

      const pendingInteraction = pendingInteractionRef.current;
      pendingInteractionRef.current = ignoreInteraction();
      stopDragAutoScroll(pendingDragAutoScrollRef);
      setNativeSelectionDragActive(rootRuntime, false);
      const { action: pendingAction } = pendingInteraction;
      const eventDocument = event.currentTarget.ownerDocument;
      const projectedDrag = getPendingProjectedDrag(eventDocument);
      setPendingProjectedDrag(eventDocument, null);
      if (ownedProjectedDragRef.current === projectedDrag) {
        ownedProjectedDragRef.current = null;
      }
      projectedDrag?.releaseCleanup();
      const { currentTarget } = event;
      const pointerMoved = hasPointerMoved(pendingInteraction, event);

      if (
        pendingInteraction.nativeSelectedTextClick &&
        !pointerMoved &&
        event.button === 0 &&
        event.detail === 1 &&
        !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      ) {
        const pressFence = (
          rootRuntime ?? findMountedEditableDOMRuntime(currentTarget)
        )?.pressFence;

        if (pressFence?.isOpen) {
          const focusEditor = getMountedViewEditor(root) ?? editor;
          const placement = getEditableRootChromeCoordinatePlacement({
            editor,
            event,
            includeInsideString: true,
          });
          const caret = placement
            ? resolveCoordinatePlacementTarget({
                editor: focusEditor,
                event,
                placement,
              })
            : {
                placementDOMPoint: null,
                range: focusEditor.api.dom.resolveEventRange(event.nativeEvent),
              };

          pressFence.awaitCollapse(() => {
            if (caret.range) {
              applyInteractionAction(
                { range: caret.range, type: 'set-selection' },
                { placementDOMPoint: caret.placementDOMPoint }
              );
            }
          });
        }
      }

      if (
        pointerMoved &&
        ((projectedDrag && !projectedDrag.browserOwned) ||
          canApplyCoordinateDragSelection(pendingInteraction, root)) &&
        shouldIgnoreDragTarget(event)
      ) {
        // native-override: mark drag release over external or interactive targets handled so runtime mouseup sync does not overwrite Plite selection
        event.preventDefault();
        projectedDrag?.finish();
        return;
      }

      const importExpandedDOMSelection = () => {
        // Mouseup capture runs before the browser collapses a plain click.
        // The scheduled import below observes the native result instead.
        if (!pointerMoved) return 'none' as const;

        const expandedDOMSelection =
          getExpandedDOMSelectionInTarget(currentTarget);

        if (!expandedDOMSelection) return 'none' as const;

        selectionBridge?.importDOMSelection();
        if (
          shouldReplayMouseUpDOMSelection({
            hasExpandedDOMRange: true,
            isFirefox: needsMouseUpDOMSelectionReplay(currentTarget),
            nativeSelectedTextClick: pendingInteraction.nativeSelectedTextClick,
            pointerMoved,
          })
        ) {
          const replaySnapshot = editor.read.runtime.snapshot();
          const replayInteractionEpoch = interactionEpochRef.current;

          const scheduled = scheduleHeldFrame(
            'root-interaction-selection-replay',
            () => {
              const currentSnapshot = editor.read.runtime.snapshot();

              if (
                !shouldRestoreMouseUpDOMSelection({
                  currentSelection: currentSnapshot.selection,
                  replaySelection: replaySnapshot.selection,
                  sameDocument:
                    currentSnapshot.children === replaySnapshot.children,
                  sameInteraction:
                    interactionEpochRef.current === replayInteractionEpoch,
                })
              ) {
                return;
              }

              const claims = findMountedEditableDOMRuntime(
                expandedDOMSelection.anchor[0]
              )?.selectionClaims;

              if (claims && !claims.mayRedraw(expandedDOMSelection)) return;

              if (
                !hasExpandedDOMSelectionInTarget(currentTarget) &&
                !restoreDOMSelectionInTarget(
                  currentTarget,
                  expandedDOMSelection
                )
              ) {
                return;
              }

              selectionBridge?.importDOMSelection();
            },
            currentTarget
          );

          if (!scheduled) {
            return 'imported' as const;
          }

          return 'replay' as const;
        }

        return 'imported' as const;
      };

      if (projectedDrag) {
        const appliedProjectedDrag = applyProjectedDragSelectionFromEvent({
          event,
          getMountedViewEditor,
          projectedDrag,
          selectionBridge,
        });

        if (appliedProjectedDrag) {
          projectedDrag.browserOwned = false;
        }
        projectedDrag.finish();
        if (appliedProjectedDrag) {
          return;
        }
      }

      if (pendingAction.type === 'ignore') {
        const target = resolveRootInteractionTarget({
          currentTarget,
          target: event.target,
        });
        const nativeEditableTextTarget =
          target.kind === 'native-editable' &&
          !!closestShadowAware(target.target, NATIVE_EDITABLE_TEXT_TARGET);

        if (!disabled && !readPliteViewSelection(editor)) {
          const expandedSelectionImport = importExpandedDOMSelection();

          if (
            nativeEditableTextTarget &&
            expandedSelectionImport !== 'replay'
          ) {
            if (expandedSelectionImport === 'none') {
              selectionBridge?.importDOMSelection();
            }
            const importInteractionEpoch = interactionEpochRef.current;
            const importReceipt = getPlacementGeneration(editor);
            const importMutationVersion = getMutationVersion(
              getEditorRuntimeOwner(editor)
            );

            scheduleHeldFrame(
              'root-interaction-selection-import',
              () => {
                if (
                  interactionEpochRef.current !== importInteractionEpoch ||
                  placedSince(editor, importReceipt) ||
                  getMutationVersion(getEditorRuntimeOwner(editor)) !==
                    importMutationVersion
                ) {
                  return;
                }
                if (!readPliteViewSelection(editor)) {
                  selectionBridge?.importDOMSelection();
                }
              },
              currentTarget
            );
          }
        }

        return;
      }

      if (disabled) {
        return;
      }

      if (
        ('preventDefault' in pendingAction && pendingAction.preventDefault) ||
        pendingInteraction.preventNativeSelection
      ) {
        // native-override: mark owned mouseup handled so runtime mouseup sync does not overwrite Plite focus or placement
        event.preventDefault();
      }

      if (
        pendingAction.type === 'place-native-editable' &&
        importExpandedDOMSelection() !== 'none'
      ) {
        return;
      }

      const focusEditor = getMountedViewEditor(root) ?? editor;
      const eventRange = focusEditor.api.dom.resolveEventRange(
        event.nativeEvent
      );
      if (
        canApplyCoordinateDragSelection(pendingInteraction, root) &&
        eventRange &&
        pendingInteraction.startRange &&
        pointerMoved
      ) {
        const nextRange = createDragSelectionRange({
          anchor: pendingInteraction.dragAnchor,
          endRange: eventRange,
          startRange: pendingInteraction.startRange,
        });
        if (
          isDragSelectionOppositePointerDirection({
            delta: event.clientY - pendingInteraction.clientY,
            nextRange,
            startRange: pendingInteraction.startRange,
          })
        ) {
          return;
        }

        if (pendingInteraction.dragAnchor) {
          applyModelDragSelection({
            editor: focusEditor,
            range: nextRange,
            root,
            selectionBridge,
          });
          return;
        }

        applyInteractionAction({
          range: nextRange,
          type: 'set-selection',
        });
        return;
      }

      if (
        canApplyCoordinateDragSelection(pendingInteraction, root) &&
        pendingInteraction.startRange &&
        pointerMoved
      ) {
        return;
      }

      if (pendingInteraction.dragAnchor && !pointerMoved) {
        return;
      }

      if (
        pendingAction.type === 'place-native-editable' &&
        pendingInteraction.startRange &&
        (!pointerMoved ||
          !isRootLocalRange(pendingInteraction.startRange, root))
      ) {
        applyInteractionAction(
          {
            range: pendingInteraction.startRange,
            type: 'set-selection',
          },
          { placementDOMPoint: pendingInteraction.placementDOMPoint }
        );
        return;
      }

      if (
        (pendingAction.type === 'activate-root' ||
          pendingAction.type === 'place-editable-root') &&
        pendingInteraction.startRange &&
        !pointerMoved
      ) {
        applyInteractionAction(
          {
            range: pendingInteraction.startRange,
            type: 'set-selection',
          },
          { placementDOMPoint: pendingInteraction.placementDOMPoint }
        );
        return;
      }

      if (
        pendingAction.type === 'place-editable-root' &&
        !pendingInteraction.startRange &&
        pointerMoved
      ) {
        return;
      }

      applyInteractionAction(
        resolveRootInteractionMouseUp({
          eventRange,
          pendingAction,
          selection,
        })
      );
    },
    [
      applyInteractionAction,
      disabled,
      editor,
      getMountedViewEditor,
      pendingInteractionRef,
      root,
      rootRuntime,
      scheduleHeldFrame,
      selection,
      selectionBridge,
    ]
  );

  return {
    onMouseDownCapture,
    onMouseMoveCapture,
    onMouseUpCapture,
  };
};
