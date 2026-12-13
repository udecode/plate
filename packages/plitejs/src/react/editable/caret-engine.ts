import type { KeyboardEvent } from 'react';

import {
  type EditorUpdatePolicyFor,
  type GridCellSelection,
  type MoveUnit,
  NodeApi,
  type NodeSelection,
  type Path,
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
} from '../..';
import { asSelectionMotion } from '../../core/draft-selection';
import { capturePlacement } from '../../core/view-carets';
import { getSelection, Hotkeys, usesAppleDOMHotkeys } from '../../dom';
import {
  classifyPhysicalArrowKey,
  createDOMGeometryKernel,
  type DOMCoverageSession,
  type DOMPhaseScheduler,
  getLineBoundaryKeyboardMove,
  isOnVisualRow,
  isPhysicalArrowKey,
  readWritingAxes,
  resolveVisualLineBoundaryPoint,
} from '../../dom/internal';
import { getFlatTreeParentElement } from '../../dom/utils/dom';
import type { ResolvedAtomicInterval } from '../decoration-source';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { profilePliteReactDuration } from '../render-profiler';
import {
  createMainRootPliteViewSelection,
  readPliteViewSelection,
  type PliteViewSelection,
  writePliteViewSelection,
} from '../view-selection';
import {
  findStrictlyContainingAtomicInterval,
  snapSelectionOutOfAtomicRanges,
} from './atomic-range-navigation';
import {
  getPointAtCoordinates,
  hasUsableRect,
  resolveUsableRangeRect,
} from './content-root-coordinate-navigation';
import {
  clamp,
  getPathElement,
  isPointOnVisualBoundaryLine,
  resolveVerticalNavigationPoint,
} from './content-root-vertical-geometry';
import {
  getPlainVerticalDOMCoveragePlugin,
  getPlainVerticalLargeDocumentPlugin,
  shouldModelOwnPlainVerticalLargeDocumentPlugin,
} from './dom-coverage-vertical-selection';
import {
  dispatchEditableSelectStart,
  getDocumentBoundaryKeyboardMove,
  isPlainVerticalDocumentBoundary,
} from './input-controller';
import { scheduleEditableDOMSelectionClear } from './input-state';
import { getLineBoundarySelection } from './line-boundary';
import {
  findMountedEditableDOMRuntime,
  getMountedEditableDOMRuntime,
} from './mounted-dom-runtimes';
import type { EditableRepairRequest } from './mutation-controller';
import {
  before as editorBefore,
  after as editorAfter,
  dispatchCommand,
  editorCommands,
  failInvariant,
  getSelection as getEditorSelection,
  getSelectionDOMRange,
  toInternalRoot,
} from './runtime-editor-api';
import {
  getSelectableOwnerAncestorNodeSelection,
  getSelectableOwnerNodeSelection,
} from './selection-void-target';
import { isSetHolderPoint, isSetRootOf } from './set-root-endpoints';
import { RTL_SCRIPT_MATCHER } from './text-direction';

export type EditableCaretMovementResult = {
  handled: boolean;
  repair?: EditableRepairRequest | null;
};

const BIDI_CONTROL_MATCHER = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

const hasVisualBidiText = (value: string) =>
  BIDI_CONTROL_MATCHER.test(value) || RTL_SCRIPT_MATCHER.test(value);

export const selectionSyncRepair = ({
  forceRender = true,
  syncDOMSelection = true,
}: {
  forceRender?: boolean;
  syncDOMSelection?: boolean;
} = {}): EditableRepairRequest => ({
  focus: true,
  forceRender,
  kind: 'sync-selection',
  selectionSourceTransition: {
    preferModelSelection: true,
    reason: 'model-command',
    selectionSource: 'model-owned',
  },
  syncDOMSelection,
});

const caretMovementHandled = (
  options?: Parameters<typeof selectionSyncRepair>[0]
): EditableCaretMovementResult => ({
  handled: true,
  repair: selectionSyncRepair(options),
});

const caretMovementUnhandled = (): EditableCaretMovementResult => ({
  handled: false,
});

const getBoundarySelectionIds = (
  coverage: DOMCoverageSession | undefined,
  selection: Range | null
) =>
  new Set(
    selection
      ? (coverage?.getBoundariesForRange(selection) ?? [])
          .filter((boundary) => boundary.selectionPolicy === 'skip')
          .map((boundary) => boundary.boundaryId)
      : []
  );

const largeDocumentVerticalSelectionUpdatePolicy = {
  tags: 'skip-scroll-into-view',
} satisfies EditorUpdatePolicyFor<ReactRuntimeEditor>;

const writeMainRootViewSelection = (
  editor: ReactRuntimeEditor,
  selection: Range | null,
  rootElement: HTMLElement | undefined,
  domPhaseScheduler: DOMPhaseScheduler,
  placedAt: number
) => {
  const viewSelection = profilePliteReactDuration(
    'caret.main-root-view-selection.create',
    () =>
      selection && RangeApi.isExpanded(selection)
        ? createMainRootPliteViewSelection(
            selection,
            toInternalRoot(editor.read((state) => state.view.root()))
          )
        : null
  );

  const shown = profilePliteReactDuration(
    'caret.main-root-view-selection.write',
    () => writePliteViewSelection(editor, viewSelection, { placedAt })
  );

  if (!shown || !viewSelection) return;
  profilePliteReactDuration(
    'caret.main-root-view-selection.clear-native',
    () => {
      clearNativeSelectionForViewSelection(
        editor,
        viewSelection,
        rootElement,
        domPhaseScheduler
      );
    }
  );
};

const clearNativeSelectionForViewSelection = (
  editor: ReactRuntimeEditor,
  viewSelection: PliteViewSelection,
  rootElement: HTMLElement | undefined,
  domPhaseScheduler: DOMPhaseScheduler
) => {
  if (!rootElement) {
    return;
  }

  scheduleEditableDOMSelectionClear({
    domPhaseScheduler,
    editable: rootElement,
    editor,
    inputController:
      findMountedEditableDOMRuntime(rootElement)?.inputController,
    label: 'clear-caret-view-selection',
    shouldRun: () => readPliteViewSelection(editor) === viewSelection,
  });
};

const getOwnerlessViewSelectionRange = (
  editor: ReactRuntimeEditor
): Range | null => {
  const viewSelection = readPliteViewSelection(editor);

  if (
    !viewSelection ||
    viewSelection.anchor.owner ||
    viewSelection.focus.owner
  ) {
    return null;
  }

  return {
    anchor: viewSelection.anchor.point,
    focus: viewSelection.focus.point,
  };
};

const restoreSelectionIfMovementEnteredBoundary = ({
  atomicIntervals = [],
  coverage,
  boundarySkipUnit,
  editor,
  preserveAnchorOnBoundarySkip,
  previousSelection,
  reverse,
}: {
  atomicIntervals?: readonly ResolvedAtomicInterval[];
  coverage: DOMCoverageSession | undefined;
  boundarySkipUnit?: MoveUnit;
  editor: ReactRuntimeEditor;
  preserveAnchorOnBoundarySkip: boolean;
  previousSelection: Range | null;
  reverse: boolean;
}) => {
  const nextSelection = editor.read((state) => state.selection());

  if (
    !previousSelection ||
    !nextSelection ||
    RangeApi.equals(previousSelection, nextSelection)
  ) {
    return;
  }

  const previousBoundaryIds = getBoundarySelectionIds(
    coverage,
    previousSelection
  );
  const focusedBoundary = coverage?.getBoundaryForPoint(nextSelection.focus);
  const enteredBoundary =
    focusedBoundary?.selectionPolicy === 'skip'
      ? focusedBoundary
      : (coverage?.getBoundariesForRange(nextSelection) ?? []).find(
          (boundary) =>
            boundary.selectionPolicy === 'skip' &&
            !previousBoundaryIds.has(boundary.boundaryId)
        );

  if (enteredBoundary) {
    const skipPoint = coverage?.getPointOutsideBoundary(
      enteredBoundary,
      nextSelection.focus,
      { reverse }
    );

    const focusPoint =
      skipPoint && preserveAnchorOnBoundarySkip && boundarySkipUnit
        ? getPointPastBoundarySkip({
            coverage,
            editor,
            point: skipPoint,
            reverse,
            unit: boundarySkipUnit,
          })
        : skipPoint;

    dispatchCommand(editor, editorCommands.select, {
      target: focusPoint
        ? {
            anchor: preserveAnchorOnBoundarySkip
              ? previousSelection.anchor
              : focusPoint,
            focus: focusPoint,
          }
        : previousSelection,
    });
  }

  if (atomicIntervals.length === 0) return;

  const afterBoundarySelection = editor.read((state) => state.selection());

  if (!afterBoundarySelection) return;

  const snapped = snapSelectionOutOfAtomicRanges(
    afterBoundarySelection,
    atomicIntervals,
    {
      direction: reverse ? 'backward' : 'forward',
      previousSelection,
    }
  );

  if (snapped !== afterBoundarySelection) {
    dispatchCommand(editor, editorCommands.select, {
      target: snapped,
    });
  }
};

const getPointPastBoundarySkip = ({
  coverage,
  editor,
  point,
  reverse,
  unit,
}: {
  coverage: DOMCoverageSession | undefined;
  editor: ReactRuntimeEditor;
  point: Point;
  reverse: boolean;
  unit: MoveUnit;
}): Point => {
  let current = point;

  for (let index = 0; index < 128; index++) {
    const next = reverse
      ? editorBefore(editor, current, { unit })
      : editorAfter(editor, current, { unit });

    if (!next) {
      return current;
    }

    const boundary = coverage?.getBoundaryForPoint(next);

    if (boundary?.selectionPolicy !== 'skip') {
      return next;
    }

    const outside = coverage?.getPointOutsideBoundary(boundary, next, {
      reverse,
    });

    if (!outside) {
      return current;
    }

    current = outside;
  }

  return current;
};

const moveSelectionAndRespectBoundaries = ({
  atomicIntervals = [],
  coverage,
  boundarySkipUnit,
  domPhaseScheduler,
  editor,
  move,
  preserveAnchorOnBoundarySkip = false,
  reverse,
  selection,
  updatePolicy,
  writeViewSelection = false,
  viewSelectionRootElement,
}: {
  atomicIntervals?: readonly ResolvedAtomicInterval[];
  coverage: DOMCoverageSession | undefined;
  boundarySkipUnit?: MoveUnit;
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  move: () => void;
  preserveAnchorOnBoundarySkip?: boolean;
  reverse: boolean;
  selection: Range | null;
  updatePolicy?: EditorUpdatePolicyFor<ReactRuntimeEditor>;
  writeViewSelection?: boolean;
  viewSelectionRootElement?: HTMLElement;
}) => {
  let moved = 0;

  writePliteViewSelection(editor, null, {
    place: () => {
      moved = capturePlacement(editor, () => {
        if (updatePolicy) {
          editor.update(updatePolicy, () => {
            move();
          });
        } else {
          editor.update(() => {
            move();
          });
        }
      });
    },
  });
  const placedAt = capturePlacement(
    editor,
    () =>
      restoreSelectionIfMovementEnteredBoundary({
        atomicIntervals,
        coverage,
        boundarySkipUnit,
        editor,
        preserveAnchorOnBoundarySkip,
        previousSelection: selection,
        reverse,
      }),
    moved
  );
  if (writeViewSelection) {
    writeMainRootViewSelection(
      editor,
      getSelectionDOMRange(editor, getEditorSelection(editor)),
      viewSelectionRootElement,
      domPhaseScheduler,
      placedAt
    );
  }
};

export const isElementDrawn = (
  element: HTMLElement,
  owner: HTMLElement | null = null
) => {
  const view = element.ownerDocument.defaultView;

  if (!view) return false;

  const { visibility } = view.getComputedStyle(element);

  if (visibility === 'hidden' || visibility === 'collapse') return false;

  for (
    let current: Element | null = element;
    current;
    current = getFlatTreeParentElement(current)
  ) {
    const { contentVisibility, display } = view.getComputedStyle(current);

    if (display === 'none' || contentVisibility === 'hidden') return false;
    if (current === owner) return true;
  }

  return owner === null;
};

// Apps own their copied caption UI and may hide child text in any state, so
// whether it is drawn comes from the mounted DOM, not from its model text.
const isObjectTextDrawn = (
  editor: ReactRuntimeEditor,
  ownerPath: Path,
  textPath: Path
) => {
  const owner = getPathElement(editor, ownerPath);
  const text = getPathElement(editor, textPath);

  return !!owner && !!text && isElementDrawn(text, owner);
};

// Child text the page does not draw has no keyboard stop, so an empty caption
// the stock UI hides is skipped in both directions (EDIT-CAPTION-NAV-003).
const getObjectReverseEntryTarget = (
  editor: ReactRuntimeEditor,
  point: Point
) => {
  const owner = getSelectableOwnerAncestorNodeSelection(editor, point);

  if (!owner || !getPathElement(editor, owner.path)) return null;

  return isObjectTextDrawn(editor, owner.path, point.path)
    ? SelectionApi.text({ anchor: point, focus: point })
    : owner.selection;
};

const getStepPastTarget = (editor: ReactRuntimeEditor, path: Path) => {
  const after = editor.read((state) => state.points.after(path));

  return after
    ? (getSelectableOwnerAncestorNodeSelection(editor, after)?.selection ??
        SelectionApi.text({ anchor: after, focus: after }))
    : null;
};

const getObjectOwnerForwardTarget = (
  editor: ReactRuntimeEditor,
  path: Path
) => {
  const start = editor.read((state) => state.points.start(path));

  return start && isObjectTextDrawn(editor, path, start.path)
    ? SelectionApi.text({ anchor: start, focus: start })
    : (getStepPastTarget(editor, path) ??
        getSelectableOwnerNodeSelection(editor, path));
};

const isObjectPath = (editor: ReactRuntimeEditor, path: Path) =>
  editor.read((state) => {
    const node = state.nodes.get(path)?.[0];

    return node ? state.schema.isObject(node) : false;
  });

const getNodeSelectionExitTarget = (
  editor: ReactRuntimeEditor,
  selection: NodeSelection,
  reverse: boolean
) => {
  if (!reverse) {
    return getStepPastTarget(
      editor,
      selection.paths.at(-1) ?? selection.paths[0]
    );
  }

  const point = editor.read((state) => state.points.before(selection.paths[0]));

  return point
    ? (getObjectReverseEntryTarget(editor, point) ??
        SelectionApi.text({ anchor: point, focus: point }))
    : null;
};

const getNodeSelectionEscapeTarget = (
  editor: ReactRuntimeEditor,
  selection: GridCellSelection | NodeSelection
): Selection | null => {
  if (SelectionApi.isGrid(selection)) {
    const end = editor.read((state) =>
      state.points.end(selection.focusCellPath)
    );

    if (end) return SelectionApi.text({ anchor: end, focus: end });

    return null;
  }

  const { focusPath } = selection;
  const isObjectOrVoid = editor.read((state) => {
    const node = state.nodes.get(focusPath)?.[0];

    return !!node && (state.schema.isObject(node) || state.schema.isVoid(node));
  });

  if (!isObjectOrVoid) {
    const end = editor.read((state) => state.points.end(focusPath));

    if (end) return SelectionApi.text({ anchor: end, focus: end });
  }

  const focusSelection: NodeSelection = {
    ...selection,
    anchorPath: focusPath,
    focusPath,
    paths: [focusPath],
  };
  const forward = getNodeSelectionExitTarget(editor, focusSelection, false);

  if (forward && SelectionApi.isText(forward)) return forward;

  const backward = getNodeSelectionExitTarget(editor, focusSelection, true);

  return backward && SelectionApi.isText(backward) ? backward : null;
};

export const collapseNodeSelectionOnEscape = (
  editor: ReactRuntimeEditor,
  selection: GridCellSelection | NodeSelection,
  rootElement: HTMLDivElement
): boolean => {
  const target = getNodeSelectionEscapeTarget(editor, selection);

  if (!target) return false;

  writePliteViewSelection(editor, null, {
    place: () => {
      findMountedEditableDOMRuntime(
        rootElement
      )?.clearModelSelectionDOMPreference();
      dispatchCommand(editor, editorCommands.select, { target });
    },
  });

  return true;
};

const stepTextLineOffset = (
  text: string,
  offset: number,
  reverse: boolean
): number | null => {
  const lineStart = offset === 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1;
  const rawLineEnd = text.indexOf('\n', offset);
  const lineEnd = rawLineEnd === -1 ? text.length : rawLineEnd;
  const col = offset - lineStart;

  if (!reverse) {
    if (lineEnd >= text.length) return null;

    const nextLineStart = lineEnd + 1;
    const rawNextEnd = text.indexOf('\n', nextLineStart);
    const nextLineEnd = rawNextEnd === -1 ? text.length : rawNextEnd;

    return Math.min(nextLineStart + col, nextLineEnd);
  }

  if (lineStart === 0) return null;

  const prevLineEnd = lineStart - 1;
  const prevLineStart =
    prevLineEnd === 0 ? 0 : text.lastIndexOf('\n', prevLineEnd - 1) + 1;

  return Math.min(prevLineStart + col, prevLineEnd);
};

export const getSelectableOwnerVerticalNavigationTarget = ({
  editor,
  event,
  selection,
}: {
  editor: ReactRuntimeEditor;
  event: Pick<
    KeyboardEvent<HTMLDivElement>,
    'altKey' | 'ctrlKey' | 'currentTarget' | 'key' | 'metaKey' | 'shiftKey'
  >;
  selection: Range | Selection;
}) => {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
  ) {
    return null;
  }

  const extend = event.shiftKey;

  if (SelectionApi.isNode(selection)) {
    if (extend) return null;

    const firstPath = selection.paths[0];
    const lastPath = selection.paths.at(-1) ?? firstPath;

    if (
      event.key === 'ArrowDown' &&
      selection.mode === 'object' &&
      isObjectPath(editor, lastPath)
    ) {
      return getObjectOwnerForwardTarget(editor, lastPath);
    }

    const exit = getNodeSelectionExitTarget(
      editor,
      selection,
      event.key === 'ArrowUp'
    );

    if (exit) return exit;

    const edge = editor.read((state) =>
      event.key === 'ArrowUp'
        ? state.points.start(firstPath)
        : state.points.end(lastPath)
    );

    if (!edge) return null;

    return event.key === 'ArrowUp'
      ? (getObjectReverseEntryTarget(editor, edge) ??
          SelectionApi.text({ anchor: edge, focus: edge }))
      : SelectionApi.text({ anchor: edge, focus: edge });
  }

  if (
    !SelectionApi.isText(selection) ||
    (!extend && !RangeApi.isCollapsed(selection))
  ) {
    return null;
  }

  const leavesBlock = (blockPath: Path, edge: Point, reverse: boolean) => {
    if (PointApi.equals(selection.focus, edge)) return true;
    try {
      const container = getPathElement(editor, blockPath);
      const root =
        selection.focus.root ??
        toInternalRoot(editor.read((state) => state.view.root()));

      return (
        !!container &&
        isPointOnVisualBoundaryLine({
          container,
          direction: reverse ? 'backward' : 'forward',
          editor,
          point: selection.focus,
          root,
        })
      );
    } catch {
      return false;
    }
  };

  const getAdjacentTarget = (reverse: boolean) => {
    const coverage = getMountedEditableDOMRuntime(
      editor,
      event.currentTarget
    )?.domCoverage;
    const focusInModelSelectedText =
      coverage?.getBoundaryForPoint(selection.focus)?.selectionPolicy ===
      'model';

    if (extend && focusInModelSelectedText) {
      const nextOffset = editor.read((state) => {
        const node = state.nodes.get(selection.focus.path)?.[0];

        return NodeApi.isText(node)
          ? stepTextLineOffset(node.text, selection.focus.offset, reverse)
          : null;
      });

      if (nextOffset !== null) {
        return SelectionApi.text({
          anchor: selection.anchor,
          focus: { ...selection.focus, offset: nextOffset },
        });
      }
    }

    const adjacent = editor.read((state) => {
      const block = state.nodes.block({ at: selection.focus });
      const edge =
        block &&
        (reverse ? state.points.start(block[1]) : state.points.end(block[1]));
      const point =
        edge &&
        (reverse
          ? state.points.before(edge, { unit: 'offset' })
          : state.points.after(edge, { unit: 'offset' }));

      return block && edge ? { blockPath: block[1], edge, point } : null;
    });

    if (!adjacent) return null;
    const hidden = adjacent.point
      ? coverage?.getBoundaryForPoint(adjacent.point)
      : null;
    const skippedCollapsedBoundary =
      hidden?.reason === 'app-collapse' && hidden.selectionPolicy === 'skip';
    const shown =
      adjacent.point && hidden?.selectionPolicy === 'skip'
        ? coverage?.getPointOutsideBoundary(hidden, adjacent.point, {
            reverse,
          })
        : adjacent.point;
    // Chromium and WebKit bound a line move by the highest editable ancestor
    // (HighestEditableRoot, highestEditableRoot), so it can carry the caret
    // into a nested editing host, and the model owns each step onto and off a
    // void that holds a set root.
    const holderStep =
      isSetHolderPoint(editor, selection.focus) ||
      (!!shown && isSetHolderPoint(editor, shown));
    const point =
      holderStep || skippedCollapsedBoundary ? shown : adjacent.point;

    if ((holderStep || skippedCollapsedBoundary) && !point) {
      return holderStep ||
        leavesBlock(adjacent.blockPath, adjacent.edge, reverse)
        ? selection
        : null;
    }
    if (extend) {
      if (focusInModelSelectedText) {
        return point
          ? SelectionApi.text({ anchor: selection.anchor, focus: point })
          : selection;
      }

      const anchorInModelSelectedText =
        coverage?.getBoundaryForPoint(selection.anchor)?.selectionPolicy ===
        'model';
      const pointInModelSelectedText =
        !anchorInModelSelectedText &&
        !!point &&
        coverage
          ?.getBoundariesForRange({ anchor: point, focus: point })
          .some(({ selectionPolicy }) => selectionPolicy === 'model');

      return (holderStep ||
        skippedCollapsedBoundary ||
        pointInModelSelectedText) &&
        point &&
        leavesBlock(adjacent.blockPath, adjacent.edge, reverse)
        ? SelectionApi.text({ anchor: selection.anchor, focus: point })
        : null;
    }
    // The browser moves a caret by layout, which can carry it into another
    // member of a set root, so the model moves it to this member's edge.
    if (
      point?.path[0] !== selection.focus.path[0] &&
      selection.focus.root !== undefined &&
      isSetRootOf(editor, selection.focus.root)
    ) {
      return leavesBlock(adjacent.blockPath, adjacent.edge, reverse)
        ? SelectionApi.text({ anchor: adjacent.edge, focus: adjacent.edge })
        : null;
    }
    if (!point) return null;

    const ancestorOwner = getSelectableOwnerAncestorNodeSelection(
      editor,
      point
    );
    const owner =
      ancestorOwner && !PathApi.equals(ancestorOwner.path, adjacent.blockPath)
        ? ancestorOwner
        : null;
    const modelSelectedText =
      !owner &&
      coverage
        ?.getBoundariesForRange({ anchor: point, focus: point })
        .some(({ selectionPolicy }) => selectionPolicy === 'model');

    if (
      !owner &&
      !modelSelectedText &&
      !holderStep &&
      !skippedCollapsedBoundary
    ) {
      return null;
    }
    if (!leavesBlock(adjacent.blockPath, adjacent.edge, reverse)) return null;

    if (!owner) return SelectionApi.text({ anchor: point, focus: point });

    if (reverse) {
      const captionEnd = editor.read((state) => state.points.end(owner.path));

      if (
        captionEnd &&
        isObjectTextDrawn(editor, owner.path, captionEnd.path)
      ) {
        const captionHost = getPathElement(editor, captionEnd.path);
        const sourceRect = resolveUsableRangeRect(editor, {
          anchor: selection.focus,
          focus: selection.focus,
        });
        const captionRect = captionHost?.getBoundingClientRect();
        const captionPoint =
          hasUsableRect(sourceRect) &&
          captionHost &&
          captionRect &&
          captionRect.width > 2 &&
          captionRect.height > 2
            ? getPointAtCoordinates(
                editor,
                clamp(
                  sourceRect.left,
                  captionRect.left + 1,
                  captionRect.right - 1
                ),
                captionRect.bottom - Math.min(captionRect.height / 2, 4),
                { target: captionHost }
              )
            : null;
        const target =
          captionPoint && PathApi.isDescendant(captionPoint.path, owner.path)
            ? captionPoint
            : captionEnd;

        return SelectionApi.text({ anchor: target, focus: target });
      }
    }

    return getSelectableOwnerNodeSelection(editor, owner.path);
  };

  if (event.key === 'ArrowDown') {
    return getAdjacentTarget(false);
  }

  const owner = extend
    ? null
    : getSelectableOwnerAncestorNodeSelection(editor, selection.focus);

  if (!owner) return getAdjacentTarget(true);

  if (PointApi.equals(selection.focus, owner.start)) {
    return owner.selection;
  }

  try {
    const container = getPathElement(editor, owner.path);
    const root =
      selection.focus.root ??
      toInternalRoot(editor.read((state) => state.view.root()));

    return container &&
      isPointOnVisualBoundaryLine({
        container,
        direction: 'backward',
        editor,
        point: selection.focus,
        root,
      })
      ? owner.selection
      : null;
  } catch {
    return null;
  }
};

const getHorizontalModelReverse = (
  editor: ReactRuntimeEditor,
  event: Pick<KeyboardEvent<HTMLDivElement>, 'currentTarget' | 'key'>,
  selection: Range | Selection
) => {
  const directionNode = editor.read((state) =>
    SelectionApi.isNode(selection)
      ? state.nodes.get(selection.focusPath)?.[0]
      : SelectionApi.isGrid(selection)
        ? state.nodes.get(selection.focusCellPath)?.[0]
        : SelectionApi.isMultiRange(selection)
          ? state.nodes.block({
              at: selection.ranges[selection.primaryIndex].focus,
              mode: 'lowest',
            })?.[0]
          : SelectionApi.isRecord(selection)
            ? undefined
            : selection
              ? state.nodes.block({ at: selection.focus, mode: 'lowest' })?.[0]
              : undefined
  );
  const directionTarget =
    (directionNode && editor.api.dom?.resolveDOMNode(directionNode)) ??
    event.currentTarget ??
    editor.api.dom?.root();
  const isRTL = directionTarget
    ? directionTarget.ownerDocument.defaultView?.getComputedStyle(
        directionTarget
      ).direction === 'rtl'
    : false;

  return isRTL ? event.key === 'ArrowRight' : event.key === 'ArrowLeft';
};

export const getSelectableOwnerHorizontalNavigationTarget = ({
  editor,
  event,
  selection,
}: {
  editor: ReactRuntimeEditor;
  event: Pick<
    KeyboardEvent<HTMLDivElement>,
    'altKey' | 'ctrlKey' | 'currentTarget' | 'key' | 'metaKey' | 'shiftKey'
  >;
  selection: Range | Selection;
}) => {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
  ) {
    return null;
  }

  if (SelectionApi.isText(selection)) {
    if (!RangeApi.isCollapsed(selection)) return null;

    const insideText = editor.read((state) => {
      const node = state.nodes.get(selection.focus.path)?.[0];

      return (
        NodeApi.isText(node) &&
        selection.focus.offset > 0 &&
        selection.focus.offset < node.text.length
      );
    });

    if (insideText) return null;
  }

  const reverse = getHorizontalModelReverse(editor, event, selection);

  if (SelectionApi.isNode(selection)) {
    const path = selection.paths[0];

    if (selection.mode === 'block') {
      return (
        getNodeSelectionExitTarget(editor, selection, reverse) ?? selection
      );
    }
    if (!isObjectPath(editor, path)) return null;

    if (!reverse) return getObjectOwnerForwardTarget(editor, path);

    const point = editor.read((state) => state.points.before(path));

    if (!point) return null;

    return (
      getObjectReverseEntryTarget(editor, point) ??
      SelectionApi.text({ anchor: point, focus: point })
    );
  }

  if (!SelectionApi.isText(selection)) return null;

  if (reverse) {
    if (selection.focus.offset > 0) return null;

    const owner = getSelectableOwnerAncestorNodeSelection(
      editor,
      selection.focus
    );

    if (owner) {
      return PointApi.equals(selection.focus, owner.start)
        ? owner.selection
        : null;
    }

    const previous = editor.read((state) =>
      state.points.before(selection.focus, { unit: 'character' })
    );

    return previous ? getObjectReverseEntryTarget(editor, previous) : null;
  }

  const next = editor.read((state) => {
    const node = state.nodes.get(selection.focus.path)?.[0];

    if (NodeApi.isText(node) && selection.focus.offset < node.text.length) {
      return null;
    }

    return state.points.after(selection.focus, { unit: 'character' });
  });

  if (!next) return null;

  const nextOwner = getSelectableOwnerAncestorNodeSelection(editor, next);

  if (!nextOwner) return null;

  const owner = getSelectableOwnerAncestorNodeSelection(
    editor,
    selection.focus
  );

  return !owner || !PathApi.equals(owner.path, nextOwner.path)
    ? nextOwner.selection
    : null;
};

const getVisibleOwnerTarget = (
  coverage: DOMCoverageSession | undefined,
  target: Selection,
  reverse: boolean
) => {
  if (!SelectionApi.isText(target)) return target;

  const collapsed = RangeApi.isCollapsed(target);
  const boundary = collapsed
    ? coverage
        ?.getBoundariesForRange(target)
        .find(({ selectionPolicy }) => selectionPolicy === 'skip')
    : coverage?.getBoundaryForPoint(target.focus);

  if (boundary?.selectionPolicy !== 'skip') return target;

  const outside = coverage?.getPointOutsideBoundary(boundary, target.focus, {
    reverse,
  });

  return outside
    ? SelectionApi.text({
        anchor: collapsed ? outside : target.anchor,
        focus: outside,
      })
    : null;
};

type EditableCaretMovementInput = {
  domPhaseScheduler: DOMPhaseScheduler;
  viewportRuntime: unknown;
  editor: ReactRuntimeEditor;
  event: KeyboardEvent<HTMLDivElement>;
  ownerNavigationTarget?: Selection;
  preferredX?: number;
  selection: Range | Selection;
};

export const applyEditableCaretMovement = (
  input: EditableCaretMovementInput
): EditableCaretMovementResult =>
  asSelectionMotion(input.editor, () => moveEditableCaret(input));

const moveEditableCaret = ({
  domPhaseScheduler,
  editor,
  event,
  ownerNavigationTarget,
  preferredX,
  selection,
  viewportRuntime,
}: EditableCaretMovementInput): EditableCaretMovementResult => {
  const { nativeEvent } = event;
  const runtime = getMountedEditableDOMRuntime(editor, event.currentTarget);
  const coverage = runtime?.domCoverage;
  const atomicIntervals = runtime?.getAtomicIntervals() ?? [];
  const selectableOwnerTarget =
    ownerNavigationTarget === undefined
      ? (getSelectableOwnerHorizontalNavigationTarget({
          editor,
          event,
          selection,
        }) ??
        getSelectableOwnerVerticalNavigationTarget({
          editor,
          event,
          selection,
        }))
      : ownerNavigationTarget;

  const allowKeyboardSelectStart = (
    root: HTMLElement,
    targetSelection: Range | Selection | null | undefined,
    extend: boolean
  ): boolean => {
    if (!extend) return true;
    if (
      targetSelection &&
      RangeApi.isRange(targetSelection) &&
      RangeApi.isExpanded(targetSelection)
    ) {
      return true;
    }

    const rootNode = root.getRootNode() as Document | ShadowRoot;
    const domSelection = getSelection(rootNode);

    return (
      dispatchEditableSelectStart(root, domSelection?.anchorNode ?? root) &&
      root.isConnected
    );
  };

  if (selectableOwnerTarget) {
    // native-override: model-owned navigation onto, off, or across a selectable void, object, or boundary owner must not run native arrow motion
    event.preventDefault();
    if (
      !allowKeyboardSelectStart(
        event.currentTarget,
        selection,
        nativeEvent.shiftKey
      )
    ) {
      return caretMovementHandled();
    }
    const target = getVisibleOwnerTarget(
      coverage,
      selectableOwnerTarget,
      nativeEvent.key === 'ArrowUp' ||
        (nativeEvent.key !== 'ArrowDown' &&
          getHorizontalModelReverse(editor, event, selection))
    );

    if (!target) return caretMovementHandled();
    const isVerticalArrow =
      nativeEvent.key === 'ArrowDown' || nativeEvent.key === 'ArrowUp';
    const enteringDifferentText =
      SelectionApi.isText(target) &&
      (!SelectionApi.isText(selection) ||
        !PathApi.equals(selection.focus.path, target.focus.path));
    const canResolveVerticalLanding =
      isVerticalArrow && preferredX !== undefined && enteringDifferentText;
    const externalLanding = canResolveVerticalLanding
      ? runtime?.externalText.verticalEntryPoint(
          target.focus,
          nativeEvent.key === 'ArrowDown' ? 'start' : 'end',
          preferredX
        )
      : null;
    const paragraphLanding =
      canResolveVerticalLanding &&
      !externalLanding &&
      runtime &&
      SelectionApi.isText(selection) &&
      coverage?.getBoundaryForPoint(selection.focus)?.selectionPolicy ===
        'model'
        ? resolveVerticalNavigationPoint({
            direction: nativeEvent.key === 'ArrowUp' ? 'backward' : 'forward',
            fallbackPoint: target.focus,
            preferredX,
            targetEditor: editor,
            targetRoot: toInternalRoot(
              editor.read((state) => state.view.root())
            ),
            targetRuntime: runtime,
          })
        : null;
    const landing = externalLanding ?? paragraphLanding;
    const rawTarget =
      landing && SelectionApi.isText(target)
        ? SelectionApi.text({
            anchor: nativeEvent.shiftKey ? target.anchor : landing,
            focus: landing,
          })
        : target;
    const finalTarget =
      atomicIntervals.length > 0 && SelectionApi.isText(rawTarget)
        ? snapSelectionOutOfAtomicRanges(rawTarget, atomicIntervals, {
            direction:
              nativeEvent.key === 'ArrowUp' ||
              (nativeEvent.key !== 'ArrowDown' &&
                getHorizontalModelReverse(editor, event, selection))
                ? 'backward'
                : 'forward',
            previousSelection: RangeApi.isRange(selection) ? selection : null,
          })
        : rawTarget;
    writePliteViewSelection(editor, null, {
      place: () => {
        runtime?.clearModelSelectionDOMPreference();
        dispatchCommand(editor, editorCommands.select, {
          target: finalTarget,
        });
      },
    });

    return caretMovementHandled();
  }

  if (!RangeApi.isRange(selection)) {
    return caretMovementUnhandled();
  }

  const focusDOMForAxes = ReactEditor.resolveRawDOMPoint(
    editor,
    selection.focus
  );
  const focusHostElForAxes = focusDOMForAxes
    ? focusDOMForAxes[0].nodeType === 1
      ? (focusDOMForAxes[0] as Element)
      : focusDOMForAxes[0].parentElement
    : null;
  const writingAxes = readWritingAxes(
    focusHostElForAxes ?? event.currentTarget
  );

  if (
    writingAxes.isVertical &&
    isPhysicalArrowKey(nativeEvent.key) &&
    !nativeEvent.metaKey
  ) {
    const motion = classifyPhysicalArrowKey(nativeEvent.key, writingAxes);
    const extend = nativeEvent.shiftKey;
    const usesWordMod = usesAppleDOMHotkeys(nativeEvent)
      ? nativeEvent.altKey && !nativeEvent.ctrlKey
      : nativeEvent.ctrlKey && !nativeEvent.altKey;
    const hasPlainMods = !nativeEvent.altKey && !nativeEvent.ctrlKey;

    if (motion.kind === 'inline' && (hasPlainMods || usesWordMod)) {
      // native-override: vertical writing modes map ArrowUp/ArrowDown to inline text flow
      event.preventDefault();
      const reverse = !motion.forward;
      const unit: MoveUnit = usesWordMod ? 'word' : 'character';

      if (extend && RangeApi.isCollapsed(selection)) {
        const candidate = reverse
          ? editorBefore(editor, selection.focus, { unit })
          : editorAfter(editor, selection.focus, { unit });

        if (!candidate || PointApi.equals(candidate, selection.focus)) {
          return caretMovementHandled();
        }
      }
      if (!allowKeyboardSelectStart(event.currentTarget, selection, extend)) {
        return caretMovementHandled();
      }

      moveSelectionAndRespectBoundaries({
        atomicIntervals,
        coverage,
        domPhaseScheduler,
        editor,
        move: () => {
          if (
            !extend &&
            unit === 'character' &&
            RangeApi.isExpanded(selection)
          ) {
            dispatchCommand(editor, editorCommands.select, {
              target: reverse
                ? RangeApi.start(selection)
                : RangeApi.end(selection),
            });
            return;
          }
          dispatchCommand(editor, editorCommands.move, {
            options: {
              edge: extend ? 'focus' : undefined,
              reverse,
              unit,
            },
          });
        },
        boundarySkipUnit: unit,
        preserveAnchorOnBoundarySkip: extend,
        reverse,
        selection,
      });

      return caretMovementHandled();
    }

    if (motion.kind === 'block' && hasPlainMods) {
      // native-override: vertical writing modes map ArrowLeft/ArrowRight to cross-column line motion
      event.preventDefault();
      if (!allowKeyboardSelectStart(event.currentTarget, selection, extend)) {
        return caretMovementHandled();
      }
      const kernel = createDOMGeometryKernel({ root: event.currentTarget });
      const blockHost = focusDOMForAxes
        ? kernel.visualLineHost(focusDOMForAxes)
        : null;
      const goalCoord =
        preferredX ??
        (focusDOMForAxes ? kernel.verticalNavigationX(focusDOMForAxes) : null);
      const columns = blockHost ? kernel.visualLines(blockHost) : [];
      const caretRect = focusDOMForAxes
        ? kernel.pointRect(focusDOMForAxes, { mode: 'probe' })
        : null;
      const colIndex = caretRect
        ? columns.findIndex((col) => isOnVisualRow(caretRect, col, writingAxes))
        : -1;
      const nextColIndex = colIndex + (motion.forward ? 1 : -1);

      let nextPoint: Point | null = null;

      if (
        blockHost &&
        goalCoord !== null &&
        colIndex !== -1 &&
        nextColIndex >= 0 &&
        nextColIndex < columns.length
      ) {
        const hit = kernel.pointInVisualLine({
          host: blockHost,
          line: columns[nextColIndex],
          x: goalCoord,
        });

        nextPoint =
          (hit &&
            editor.api.dom?.resolvePoint([hit[0], hit[1]], {
              exactMatch: false,
            })) ??
          null;
      }

      if (!nextPoint) {
        const adjacent = editor.read((state) => {
          const block = state.nodes.block({
            at: selection.focus,
            mode: 'lowest',
          });

          if (!block) return null;
          const edge = motion.forward
            ? state.points.end(block[1])
            : state.points.start(block[1]);

          if (!edge) return null;

          return {
            adjacentPoint: motion.forward
              ? state.points.after(edge, { unit: 'offset' })
              : state.points.before(edge, { unit: 'offset' }),
            edge,
          };
        });

        if (adjacent?.adjacentPoint) {
          const adjDOM = ReactEditor.resolveRawDOMPoint(
            editor,
            adjacent.adjacentPoint
          );
          const adjHost = adjDOM ? kernel.visualLineHost(adjDOM) : null;
          const adjCols = adjHost ? kernel.visualLines(adjHost) : [];
          const targetCol = motion.forward ? adjCols[0] : adjCols.at(-1);

          if (adjHost && targetCol && goalCoord !== null) {
            const hit = kernel.pointInVisualLine({
              host: adjHost,
              line: targetCol,
              x: goalCoord,
            });

            nextPoint =
              (hit &&
                editor.api.dom?.resolvePoint([hit[0], hit[1]], {
                  exactMatch: false,
                })) ??
              adjacent.adjacentPoint;
          } else {
            nextPoint = adjacent.adjacentPoint;
          }
        } else if (adjacent?.edge) {
          nextPoint = adjacent.edge;
        }
      }

      if (nextPoint) {
        const landed = nextPoint;

        moveSelectionAndRespectBoundaries({
          atomicIntervals,
          coverage,
          domPhaseScheduler,
          editor,
          move: () => {
            dispatchCommand(editor, editorCommands.select, {
              target: extend
                ? { anchor: selection.anchor, focus: landed }
                : { anchor: landed, focus: landed },
            });
          },
          preserveAnchorOnBoundarySkip: extend,
          reverse: !motion.forward,
          selection,
        });
      }

      return caretMovementHandled();
    }
  }

  if (
    isPlainVerticalDocumentBoundary({
      editor,
      event: nativeEvent,
      root: event.currentTarget,
      selection,
    })
  ) {
    // native-override: collapsed vertical arrow at the document start or end must stay at the boundary instead of letting the browser drift or scroll
    event.preventDefault();
    return caretMovementHandled();
  }

  const ownerlessViewSelectionRange = profilePliteReactDuration(
    'caret.ownerless-view-selection-range',
    () => getOwnerlessViewSelectionRange(editor)
  );
  const largeDocumentVerticalSelection =
    ownerlessViewSelectionRange ?? selection;
  const plainVerticalLargeDocumentSelection = profilePliteReactDuration(
    'caret.should-model-own-plain-vertical-large-document',
    () =>
      shouldModelOwnPlainVerticalLargeDocumentPlugin({
        viewportRuntime,
        editor,
        event: nativeEvent,
        selection: largeDocumentVerticalSelection,
      })
  );
  const plainVerticalLargeDocumentPlugin = profilePliteReactDuration(
    'caret.get-plain-vertical-large-document-plugin',
    () =>
      getPlainVerticalLargeDocumentPlugin({
        viewportRuntime,
        editor,
        event: nativeEvent,
        forceModelMovement: ownerlessViewSelectionRange !== null,
        preferredX,
        selection: largeDocumentVerticalSelection,
      })
  );

  if (plainVerticalLargeDocumentPlugin) {
    // native-override: virtualized large-document vertical Shift+Arrow extension crosses unmounted blocks so Plite computes and paints the model selection
    event.preventDefault();
    const nextSelection = {
      anchor:
        largeDocumentVerticalSelection?.anchor ??
        plainVerticalLargeDocumentPlugin.target,
      focus: plainVerticalLargeDocumentPlugin.target,
    };

    if (
      RangeApi.isExpanded(nextSelection) &&
      !allowKeyboardSelectStart(
        event.currentTarget,
        largeDocumentVerticalSelection,
        true
      )
    ) {
      return caretMovementHandled();
    }
    const placedAt = profilePliteReactDuration(
      'caret.large-document-select',
      () =>
        capturePlacement(editor, () => {
          editor
            .update(largeDocumentVerticalSelectionUpdatePolicy)
            .selection.set(nextSelection);
        })
    );
    profilePliteReactDuration('caret.large-document-view-selection', () => {
      writeMainRootViewSelection(
        editor,
        nextSelection,
        event.currentTarget,
        domPhaseScheduler,
        placedAt
      );
    });

    return caretMovementHandled({
      forceRender: false,
      syncDOMSelection: false,
    });
  }

  const plainVerticalDOMCoveragePlugin = profilePliteReactDuration(
    'caret.get-plain-vertical-dom-coverage-plugin',
    () =>
      getPlainVerticalDOMCoveragePlugin({
        coverage,
        editor,
        event: nativeEvent,
        selection,
      })
  );

  if (plainVerticalDOMCoveragePlugin) {
    // native-override: vertical arrow crosses an unrendered DOMCoverage materialize boundary so Plite updates selection in the model
    event.preventDefault();
    if (
      plainVerticalDOMCoveragePlugin.extend &&
      (!selection ||
        !PointApi.equals(
          selection.anchor,
          plainVerticalDOMCoveragePlugin.target
        )) &&
      !allowKeyboardSelectStart(event.currentTarget, selection, true)
    ) {
      return caretMovementHandled();
    }
    moveSelectionAndRespectBoundaries({
      atomicIntervals,
      coverage,
      domPhaseScheduler,
      editor,
      move: () => {
        dispatchCommand(editor, editorCommands.select, {
          target: {
            anchor: plainVerticalDOMCoveragePlugin.extend
              ? (selection?.anchor ?? plainVerticalDOMCoveragePlugin.target)
              : plainVerticalDOMCoveragePlugin.target,
            focus: plainVerticalDOMCoveragePlugin.target,
          },
        });
      },
      reverse: plainVerticalDOMCoveragePlugin.reverse,
      selection,
    });
    return caretMovementHandled();
  }

  const documentBoundaryMove = getDocumentBoundaryKeyboardMove(nativeEvent);

  if (documentBoundaryMove) {
    // native-override: Ctrl+Home/End and Cmd+ArrowUp/Down jump to document bounds in the model so virtualized, void, and skipped boundaries stay valid
    event.preventDefault();
    if (
      !allowKeyboardSelectStart(
        event.currentTarget,
        selection,
        documentBoundaryMove.extend
      )
    ) {
      return caretMovementHandled();
    }
    moveSelectionAndRespectBoundaries({
      atomicIntervals,
      coverage,
      domPhaseScheduler,
      editor,
      move: () => {
        const point = editor.read((state) =>
          documentBoundaryMove.reverse
            ? (state.points.start([]) ??
              failInvariant(
                'Expected a document start point for caret movement'
              ))
            : (state.points.end([]) ??
              failInvariant('Expected a document end point for caret movement'))
        );

        dispatchCommand(editor, editorCommands.select, {
          target: documentBoundaryMove.extend
            ? { anchor: selection?.anchor ?? point, focus: point }
            : { anchor: point, focus: point },
        });
      },
      preserveAnchorOnBoundarySkip: documentBoundaryMove.extend,
      reverse: documentBoundaryMove.reverse,
      selection,
    });
    return caretMovementHandled();
  }

  const lineBoundaryMove = getLineBoundaryKeyboardMove(nativeEvent);

  if (lineBoundaryMove) {
    // native-override: Home/End and macOS Ctrl+A/E line-boundary moves use Plite visual line geometry and respect DOMCoverage skip boundaries
    event.preventDefault();
    if (
      !allowKeyboardSelectStart(
        event.currentTarget,
        selection,
        lineBoundaryMove.extend
      )
    ) {
      return caretMovementHandled();
    }
    const bidiBlockEntry = !writingAxes.isVertical
      ? editor.read((state) => {
          const entry = state.nodes.block({
            at: selection.focus,
            mode: 'lowest',
          });

          if (!entry) return null;
          const hasBidi =
            writingAxes.direction === 'rtl' ||
            hasVisualBidiText(NodeApi.string(entry[0]));

          return hasBidi ? entry[1] : null;
        })
      : null;

    moveSelectionAndRespectBoundaries({
      atomicIntervals,
      coverage,
      domPhaseScheduler,
      editor,
      move: () => {
        if (bidiBlockEntry) {
          const visualDirection: 'left' | 'right' =
            nativeEvent.key === 'ArrowLeft'
              ? 'left'
              : nativeEvent.key === 'ArrowRight'
                ? 'right'
                : lineBoundaryMove.reverse
                  ? writingAxes.direction === 'rtl'
                    ? 'right'
                    : 'left'
                  : writingAxes.direction === 'rtl'
                    ? 'left'
                    : 'right';
          const visualBoundary = resolveVisualLineBoundaryPoint(
            editor,
            selection.focus,
            {
              alter: lineBoundaryMove.extend ? 'extend' : 'move',
              blockPath: bidiBlockEntry,
              direction: visualDirection,
            }
          );

          if (visualBoundary.status === 'moved') {
            dispatchCommand(editor, editorCommands.select, {
              target: SelectionApi.isText(selection)
                ? {
                    ...selection,
                    affinity: visualBoundary.affinity,
                    anchor: lineBoundaryMove.extend
                      ? selection.anchor
                      : visualBoundary.point,
                    focus: visualBoundary.point,
                  }
                : {
                    anchor: lineBoundaryMove.extend
                      ? selection.anchor
                      : visualBoundary.point,
                    focus: visualBoundary.point,
                  },
            });
            return;
          }
          if (visualBoundary.status === 'at-boundary') {
            dispatchCommand(editor, editorCommands.select, {
              target: {
                anchor: lineBoundaryMove.extend
                  ? selection.anchor
                  : selection.focus,
                focus: selection.focus,
              },
            });
            return;
          }
        }
        dispatchCommand(editor, editorCommands.select, {
          target: getLineBoundarySelection(editor, selection, lineBoundaryMove),
        });
      },
      preserveAnchorOnBoundarySkip: lineBoundaryMove.extend,
      reverse: lineBoundaryMove.reverse,
      selection,
    });
    return caretMovementHandled();
  }

  const lineMove = Hotkeys.isMoveLineBackward(nativeEvent)
    ? { extend: false, reverse: true }
    : Hotkeys.isMoveLineForward(nativeEvent)
      ? { extend: false, reverse: false }
      : Hotkeys.isExtendLineBackward(nativeEvent)
        ? { extend: true, reverse: true }
        : Hotkeys.isExtendLineForward(nativeEvent)
          ? { extend: true, reverse: false }
          : null;

  if (lineMove) {
    // native-override: line-unit move and extend hotkeys diverge across browsers and must respect DOMCoverage boundaries in the model
    event.preventDefault();
    if (
      !allowKeyboardSelectStart(event.currentTarget, selection, lineMove.extend)
    ) {
      return caretMovementHandled();
    }
    moveSelectionAndRespectBoundaries({
      atomicIntervals,
      coverage,
      domPhaseScheduler,
      editor,
      move: () => {
        dispatchCommand(editor, editorCommands.move, {
          options: {
            ...(lineMove.extend ? { edge: 'focus' } : {}),
            ...(lineMove.reverse ? { reverse: true } : {}),
            unit: 'line',
          },
        });
      },
      ...(lineMove.extend
        ? { boundarySkipUnit: 'line', preserveAnchorOnBoundarySkip: true }
        : {}),
      reverse: lineMove.reverse,
      selection,
      updatePolicy: plainVerticalLargeDocumentSelection
        ? largeDocumentVerticalSelectionUpdatePolicy
        : undefined,
      writeViewSelection: plainVerticalLargeDocumentSelection,
      viewSelectionRootElement: event.currentTarget,
    });
    return caretMovementHandled();
  }

  const horizontal = Hotkeys.isExtendBackward(nativeEvent)
    ? { direction: 'left' as const, extend: true, unit: 'character' as const }
    : Hotkeys.isExtendForward(nativeEvent)
      ? {
          direction: 'right' as const,
          extend: true,
          unit: 'character' as const,
        }
      : Hotkeys.isExtendWordBackward(nativeEvent)
        ? { direction: 'left' as const, extend: true, unit: 'word' as const }
        : Hotkeys.isExtendWordForward(nativeEvent)
          ? { direction: 'right' as const, extend: true, unit: 'word' as const }
          : Hotkeys.isMoveBackward(nativeEvent)
            ? {
                direction: 'left' as const,
                extend: false,
                unit: 'character' as const,
              }
            : Hotkeys.isMoveForward(nativeEvent)
              ? {
                  direction: 'right' as const,
                  extend: false,
                  unit: 'character' as const,
                }
              : Hotkeys.isMoveWordBackward(nativeEvent)
                ? {
                    direction: 'left' as const,
                    extend: false,
                    unit: 'word' as const,
                  }
                : Hotkeys.isMoveWordForward(nativeEvent)
                  ? {
                      direction: 'right' as const,
                      extend: false,
                      unit: 'word' as const,
                    }
                  : null;

  if (horizontal) {
    // native-override: horizontal character and word moves enforce visual bidi order, inline voids, non-selectable elements, and DOMCoverage boundaries
    event.preventDefault();
    if (
      !allowKeyboardSelectStart(
        event.currentTarget,
        selection,
        horizontal.extend
      )
    ) {
      return caretMovementHandled();
    }
    const reverse = horizontal.direction === 'left';
    const modelReverse = getHorizontalModelReverse(editor, event, selection);
    const isRTL = modelReverse !== reverse;

    moveSelectionAndRespectBoundaries({
      atomicIntervals,
      coverage,
      domPhaseScheduler,
      editor,
      move: () => {
        if (!selection) return;
        if (
          !horizontal.extend &&
          horizontal.unit === 'character' &&
          RangeApi.isExpanded(selection)
        ) {
          dispatchCommand(editor, editorCommands.select, {
            target: modelReverse
              ? RangeApi.start(selection)
              : RangeApi.end(selection),
          });
          return;
        }

        const moveLogically = () => {
          if (!horizontal.extend && RangeApi.isExpanded(selection)) {
            // Chromium and WebKit collapse a range one word step from its
            // focus.
            const next = editor.read((state) =>
              modelReverse
                ? state.points.before(selection.focus, {
                    unit: horizontal.unit,
                  })
                : state.points.after(selection.focus, { unit: horizontal.unit })
            );

            dispatchCommand(editor, editorCommands.select, {
              target: next ?? selection.focus,
            });
            return;
          }

          dispatchCommand(editor, editorCommands.move, {
            options: {
              edge: horizontal.extend ? 'focus' : undefined,
              reverse: modelReverse,
              unit: horizontal.unit,
            },
          });
        };

        const usesVisualBidiOrder = editor.read((state) => {
          const block = state.nodes.block({
            at: selection.focus,
            mode: 'lowest',
          })?.[0];

          return isRTL || (block && hasVisualBidiText(NodeApi.string(block)));
        });

        if (!usesVisualBidiOrder) {
          moveLogically();
          return;
        }

        const visualNext = editor.api.dom?.resolveVisualPoint(selection.focus, {
          affinity: SelectionApi.isText(selection)
            ? selection.affinity
            : undefined,
          direction: horizontal.direction,
          unit: horizontal.unit,
        });
        const next =
          visualNext && horizontal.unit === 'character'
            ? editor.read((state) => {
                const logicalNext = PointApi.isBefore(
                  selection.focus,
                  visualNext.point
                )
                  ? state.points.after(selection.focus, { unit: 'character' })
                  : PointApi.isAfter(selection.focus, visualNext.point)
                    ? state.points.before(selection.focus, {
                        unit: 'character',
                      })
                    : undefined;

                if (!logicalNext) {
                  return visualNext;
                }

                const enteredNonSelectable = state.nodes.above({
                  at: visualNext.point,
                  match: (node) =>
                    NodeApi.isElement(node) && !state.nodes.isSelectable(node),
                  mode: 'highest',
                  voids: true,
                });

                if (PointApi.equals(logicalNext, visualNext.point)) {
                  return visualNext;
                }

                const crossedInlineVoid = state.nodes.above({
                  at: logicalNext,
                  match: (node) =>
                    NodeApi.isElement(node) &&
                    state.schema.isInline(node) &&
                    state.schema.isVoid(node),
                  mode: 'lowest',
                  voids: true,
                });

                return enteredNonSelectable ||
                  crossedInlineVoid ||
                  coverage?.getBoundaryForPoint(logicalNext) ||
                  findStrictlyContainingAtomicInterval(
                    logicalNext,
                    atomicIntervals
                  )
                  ? { ...visualNext, point: logicalNext }
                  : visualNext;
              })
            : visualNext;

        if (next) {
          dispatchCommand(editor, editorCommands.select, {
            target: SelectionApi.isText(selection)
              ? {
                  ...selection,
                  affinity: next.affinity,
                  anchor: horizontal.extend ? selection.anchor : next.point,
                  focus: next.point,
                }
              : {
                  anchor: horizontal.extend ? selection.anchor : next.point,
                  focus: next.point,
                },
          });
          return;
        }

        moveLogically();
      },
      boundarySkipUnit: horizontal.unit,
      preserveAnchorOnBoundarySkip: horizontal.extend,
      reverse: modelReverse,
      selection,
    });
    return caretMovementHandled();
  }

  return caretMovementUnhandled();
};
