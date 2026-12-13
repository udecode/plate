import {
  PathApi,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
} from '../..';
import { isModelOnlySelection } from '../../core/selection-protocol';
import { setShownSelectionAsView } from '../../core/view-carets';
import {
  containsShadowAware,
  type DOMPoint,
  type DOMRange,
  getSelection,
  isDOMText,
} from '../../dom';
import {
  type DOMCoverageSession,
  hasPointPath,
  resolveDOMTextFlowEntry,
} from '../../dom/internal';
import { resolveDOMRangeInRoot } from '../../dom/plugin/dom-editor';
import {
  canWriteDOMSelection,
  canWriteEditableDOMSelection,
  getEventTargetInRoot,
  isElementFocused,
  readEditableDOMSelectionEndpoints,
  readEditableDOMSelectionPoints,
  shouldClearEditableDOMSelection,
} from '../../dom/plugin/dom-root-runtime';
import { resolveNextKeyCaret } from '../../dom/plugin/dom-view-caret';
import { getFlatTreeParentElement } from '../../dom/utils/dom';
import {
  type DOMSelectionPoints,
  getDOMRangeSelectionPoints,
  readDOMSelectionRange,
} from '../../dom/utils/selection-writes';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { recordPliteReactRender } from '../render-profiler';
import {
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
  writePliteViewSelection,
} from '../view-selection';
import { snapSelectionOutOfAtomicRanges } from './atomic-range-navigation';
import { applyDOMCoverageSelectionPolicy } from './dom-coverage-selection';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import type { EditableInputController } from './input-state';
import {
  endEditableSelectionUpdate,
  exportEditableDOMSelection,
  isEditableComposingForDOMSelection,
  isEditableOutsideFocusBoundarySettling,
  isSelectionHeldForNativeMove,
  scheduleEditableDOMSelectionClear,
} from './input-state';
import { classifyEditableTarget } from './interaction-owner';
import { readModelSelectionDOMPreference } from './model-selection-dom-preference';
import { getMountedEditableDOMRuntime } from './mounted-dom-runtimes';
import { failInvariant, getSelectionDOMRange } from './runtime-editor-api';
import {
  getTextHostForDOMPoint,
  isSelectionInEditorView,
  samePliteRootRange,
  setEditableModelSelectionPreference,
  shouldKeepFullDocumentSelectionModelBacked,
} from './selection-controller';
import {
  canUseNativeViewSelection,
  resolveNativeViewSelectionDOMRange,
  resolveViewBoundaryDOMPoint,
} from './selection-projected-dom';
import {
  shouldSkipDOMSelection,
  shouldSkipSelectionFocus,
  shouldSkipSelectionScroll,
} from './selection-side-effect-policy';
import { claimPageSelection } from './unread-press';
import { reachesRoot } from './view-caret-restore';
import {
  isVisualViewportShrunk,
  readObscuredEditableDOMSelectionRange,
} from './visual-viewport-scroll';

export type EditableDOMSelectionSyncOptions = {
  clearDelayMs?: number;
  coverageMode?: 'all' | 'model-only';
  forceModelExport?: boolean;
  mode?: 'direct' | 'reconcile';
  onCleanup?: (cleanup: () => void) => void;
  onOutcome?: (outcome: 'deferred' | 'exported' | 'unresolved') => void;
  preserveScroll?: boolean;
  requireFocused?: boolean;
  skipScroll?: boolean;
};

const getDOMSelectionOffsetLimit = (node: globalThis.Node) =>
  isDOMText(node) ? (node.textContent?.length ?? 0) : node.childNodes.length;

const clampDOMSelectionPoint = (
  node: globalThis.Node,
  offset: number
): [globalThis.Node, number] => [
  node,
  Math.max(0, Math.min(offset, getDOMSelectionOffsetLimit(node))),
];

const showsDOMSelection = (
  editor: ReactRuntimeEditor,
  editorElement: HTMLElement,
  domSelection: globalThis.Selection | null,
  selection: Range
) => {
  const { anchorNode, isCollapsed } = readEditableDOMSelectionEndpoints(
    editorElement,
    domSelection
  );

  if (!anchorNode || isCollapsed || !domSelection) return false;

  const shown = ReactEditor.resolveRange(editor, domSelection, {
    exactMatch: false,
  });

  return !!shown && samePliteRootRange(editor, shown, selection);
};

const exportDOMCoverageSelection = ({
  coverage,
  editor,
  editorElement,
  inputController,
  onExport,
  policy,
  selection,
  state,
}: {
  coverage: DOMCoverageSession;
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  inputController: EditableInputController;
  onExport?: (version: number) => void;
  policy: 'editable' | 'focused';
  selection: Range;
  state: Pick<
    EditableInputController['state'],
    'activeSelectionExport' | 'exportTokenSeq' | 'selectionAuthority'
  > & {
    parkedExport?: EditableInputController['state']['parkedExport'];
  };
}) =>
  applyDOMCoverageSelectionPolicy({
    coverage,
    editor,
    editorElement,
    exportSelection: (points, modelOwned) => {
      if (!canWriteEditableDOMSelection(editorElement, { editor, policy })) {
        return false;
      }

      if (points) {
        const exported = exportEditableDOMSelection(
          state,
          editorElement,
          points,
          {
            editor,
            onExport,
            writePolicy: policy,
          }
        );

        if (!exported) return false;
      } else {
        exportEditableDOMSelection(state, editorElement, null, {
          clearPolicy: policy,
          editor,
          onExport,
          writePolicy: policy,
        });
        inputController.state.parkedExport = null;
      }

      if (
        modelOwned &&
        canWriteEditableDOMSelection(editorElement, { editor, policy })
      ) {
        setEditableModelSelectionPreference({
          inputController,
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        });
      }

      return true;
    },
    inputController,
    selection,
  });

const createScrollPreserver = (startElement: HTMLElement) => {
  let elements: Array<{
    element: Element;
    scrollLeft: number;
    scrollTop: number;
  }> | null = null;

  return {
    capture: () => {
      elements = [];
      for (
        let element: Element | null = startElement;
        element;
        element = getFlatTreeParentElement(element)
      ) {
        elements.push({
          element,
          scrollLeft: element.scrollLeft,
          scrollTop: element.scrollTop,
        });
      }
    },
    restore: () => {
      if (!elements) return;

      for (const { element, scrollLeft, scrollTop } of elements) {
        if (element.scrollLeft !== scrollLeft) element.scrollLeft = scrollLeft;
        if (element.scrollTop !== scrollTop) element.scrollTop = scrollTop;
      }

      const window = startElement.ownerDocument.defaultView;
      const { scrollingElement } = startElement.ownerDocument;

      if (
        window &&
        scrollingElement &&
        (scrollingElement.scrollLeft !== window.scrollX ||
          scrollingElement.scrollTop !== window.scrollY)
      ) {
        window.scrollTo(
          scrollingElement.scrollLeft,
          scrollingElement.scrollTop
        );
      }
    },
  };
};

export const syncEditableDOMSelectionToEditor = ({
  editor,
  editorElement: explicitEditorElement,
  options,
  runtime: explicitRuntime,
  scrollSelectionIntoView,
  viewportBackedSelection,
  state,
}: {
  editor: ReactRuntimeEditor<any>;
  editorElement?: HTMLElement;
  options?: EditableDOMSelectionSyncOptions;
  runtime?: EditableDOMRuntime;
  scrollSelectionIntoView: (
    editor: ReactRuntimeEditor,
    domRange: DOMRange
  ) => void;
  viewportBackedSelection: boolean;
  state: Pick<
    EditableInputController['state'],
    | 'activeSelectionExport'
    | 'exportTokenSeq'
    | 'outsideFocusBoundarySettleUntil'
    | 'selectionAuthority'
  >;
}): boolean => {
  const isReconcile = options?.mode === 'reconcile';
  const runtime =
    explicitRuntime ??
    getMountedEditableDOMRuntime(editor, explicitEditorElement);

  if (!runtime) return false;
  const skipFocus = shouldSkipSelectionFocus(editor);

  if (!isReconcile) {
    if (!claimPageSelection()) {
      options?.onOutcome?.('deferred');
      return true;
    }
    if (runtime.externalText.focusSelection({ allowFocus: !skipFocus })) {
      options?.onOutcome?.('exported');
      return true;
    }
    if (runtime.shouldDeferCompositionSelectionExport()) {
      options?.onOutcome?.('deferred');
      return true;
    }
    if (runtime.androidInputManagerRef.current?.hasPendingAction()) {
      options?.onOutcome?.('deferred');
      return true;
    }
    if (
      isSelectionHeldForNativeMove(
        runtime.inputController,
        editor,
        explicitEditorElement ?? runtime.rootElement
      )
    ) {
      options?.onOutcome?.('deferred');
      return true;
    }
    if (
      runtime.inputController.state.isNativeSelectionDragActive &&
      !runtime.inputController.state.isProjectingSelection
    ) {
      options?.onOutcome?.('deferred');
      return true;
    }
  }
  const { androidInputManagerRef, domPhaseScheduler } = runtime;
  const selection = resolveNextKeyCaret(
    editor,
    explicitEditorElement ?? runtime.rootElement
  );
  const rawViewSelection = readPliteViewSelection(editor);
  const viewSelection =
    rawViewSelection && reachesRoot(editor, rawViewSelection)
      ? rawViewSelection
      : null;
  const collapsedViewSelection =
    !isReconcile &&
    viewSelection &&
    isPliteViewSelectionCollapsed(viewSelection);
  const nativeViewSelection =
    !isReconcile &&
    viewSelection &&
    canUseNativeViewSelection(
      editor,
      viewSelection,
      explicitEditorElement ?? runtime.rootElement
    );
  const rawProjectedSelection = getSelectionDOMRange(editor, selection);
  const atomicIntervals = runtime.getAtomicIntervals?.() ?? [];
  const projectedSelection =
    rawProjectedSelection && atomicIntervals.length > 0
      ? snapSelectionOutOfAtomicRanges(rawProjectedSelection, atomicIntervals)
      : rawProjectedSelection;
  const selectionBoundaries =
    projectedSelection &&
    (options?.coverageMode !== 'model-only' ||
      runtime.domCoverage.hasModelBoundaries())
      ? runtime.domCoverage.getBoundariesForRange(projectedSelection)
      : [];
  const selectionHasDOMCoverage =
    options?.coverageMode === 'model-only'
      ? selectionBoundaries.some(
          (boundary) => boundary.selectionPolicy === 'model'
        )
      : selectionBoundaries.length > 0;
  const scheduleClearSelectionUpdate = (
    label: string,
    version: number,
    delay = 0
  ) => {
    const clear = () => {
      endEditableSelectionUpdate(state, version);
    };

    domPhaseScheduler.schedule('selection-repair', label, clear, {
      delay: options?.clearDelayMs ?? delay,
      timing: 'timeout',
    });
  };
  const clearAfter = (label: string, delay?: number) => (version: number) =>
    scheduleClearSelectionUpdate(label, version, delay);

  if (!isReconcile) {
    if (!selection && !collapsedViewSelection && !nativeViewSelection) {
      return false;
    }
    if (
      (viewportBackedSelection && selectionHasDOMCoverage && !viewSelection) ||
      (!collapsedViewSelection &&
        !nativeViewSelection &&
        !isSelectionInEditorView(editor, selection)) ||
      shouldSkipDOMSelection(editor, { force: options?.forceModelExport })
    ) {
      return true;
    }

    if (
      !options?.forceModelExport &&
      isEditableOutsideFocusBoundarySettling(state)
    ) {
      return true;
    }
  }

  try {
    const editorElement =
      explicitEditorElement ??
      runtime.rootElement ??
      ReactEditor.editable(editor);
    const rootNode = editorElement?.isConnected
      ? editorElement.getRootNode()
      : null;
    const root =
      rootNode && (rootNode.nodeType === 9 || rootNode.nodeType === 11)
        ? (rootNode as Document | ShadowRoot)
        : ReactEditor.resolveDocumentOrShadowRoot(editor);
    const domSelection = root ? getSelection(root) : null;

    if (!root || !domSelection || !editorElement) {
      return false;
    }

    const requireFocused =
      options?.requireFocused ||
      (skipFocus &&
        (!options?.forceModelExport ||
          runtime.isHistoryReplayInFlight ||
          shouldSkipDOMSelection(editor)));

    if (
      !isReconcile &&
      (requireFocused
        ? !isElementFocused(editorElement)
        : !canWriteDOMSelection(editorElement, editor))
    ) {
      options?.onOutcome?.('deferred');
      return true;
    }

    if (
      isReconcile &&
      viewportBackedSelection &&
      projectedSelection &&
      selectionHasDOMCoverage
    ) {
      // A range the browser drew across the unmounted blocks already shows
      // the selection, and clearing it makes Chromium put the next caret at
      // the editable's start. When a view selection is drawing markers, clear
      // any native range so the two highlights never stack.
      if (
        !viewSelection &&
        showsDOMSelection(
          editor,
          editorElement,
          domSelection,
          projectedSelection
        )
      ) {
        return true;
      }
      exportEditableDOMSelection(state, editorElement, null, {
        clearPolicy: requireFocused ? 'focused' : 'editable',
        editor,
        onExport: clearAfter('clear-reconciled-view-selection-update', 80),
      });
      return true;
    }

    if (isReconcile || viewSelection || !isModelOnlySelection(selection)) {
      runtime.inputController.state.clearedNodeSelectionState = null;
    }

    const preserveScroll =
      options?.preserveScroll || shouldSkipSelectionScroll(editor);
    const skipScroll = preserveScroll || options?.skipScroll;

    if (!isReconcile) {
      if (nativeViewSelection) {
        const range = resolveNativeViewSelectionDOMRange(
          editor,
          viewSelection,
          editorElement
        );
        if (!range) return false;
        const points = getDOMRangeSelectionPoints(
          range,
          viewSelection.segments.backward
        );
        const scrollPreserver = preserveScroll
          ? createScrollPreserver(editorElement)
          : null;
        const onViewRangeExport = clearAfter(
          'clear-exported-view-range-update'
        );
        const wrote = exportEditableDOMSelection(state, editorElement, points, {
          editor,
          onExport: scrollPreserver
            ? (token) => {
                scrollPreserver.capture();
                onViewRangeExport(token);
              }
            : onViewRangeExport,
          writePolicy: requireFocused ? 'focused' : 'editable',
        });

        if (wrote) {
          scrollPreserver?.restore();
        }
        options?.onOutcome?.(wrote ? 'exported' : 'deferred');
        return true;
      }
      if (collapsedViewSelection) {
        const point = resolveViewBoundaryDOMPoint(editor, viewSelection.focus);
        if (!point) return false;
        const wrote = exportEditableDOMSelection(
          state,
          editorElement,
          { anchor: point, focus: point },
          {
            editor,
            onExport: clearAfter('clear-exported-view-caret-update'),
            writePolicy: requireFocused ? 'focused' : 'editable',
          }
        );
        options?.onOutcome?.(wrote ? 'exported' : 'deferred');
        return true;
      }
      if (viewSelection || !projectedSelection) {
        const isPureModelOnlySelection =
          !viewSelection && isModelOnlySelection(selection);

        if (isPureModelOnlySelection) {
          const {
            clearedNodeSelectionState: previousClear,
            lastUserGesture,
            selectionChangeSeq,
          } = runtime.inputController.state;

          if (
            previousClear &&
            previousClear.selectionChangeSeq === selectionChangeSeq &&
            previousClear.lastUserGesture === lastUserGesture &&
            !shouldClearEditableDOMSelection(editorElement, editor)
          ) {
            options?.onOutcome?.('exported');
            return true;
          }

          runtime.inputController.state.clearedNodeSelectionState = {
            lastUserGesture,
            selectionChangeSeq,
          };
        }

        const label = viewSelection
          ? 'view-selection'
          : SelectionApi.isNode(selection)
            ? 'node-selection'
            : SelectionApi.isGrid(selection)
              ? 'grid-selection'
              : 'model-only-selection';
        const clearUpdate = clearAfter(`clear-${label}-update`);
        const isSuperseded = () =>
          !SelectionApi.equals(
            resolveNextKeyCaret(
              editor,
              explicitEditorElement ?? runtime.rootElement
            ),
            selection
          );
        let immediateCleared: boolean | null = null;

        scheduleEditableDOMSelectionClear({
          clear: () => {
            const cleared = exportEditableDOMSelection(
              state,
              editorElement,
              null,
              {
                clearPolicy: requireFocused ? 'focused' : 'editable',
                editor,
                onExport: clearUpdate,
              }
            );

            if (immediateCleared === null) {
              immediateCleared = cleared;
            }
          },
          domPhaseScheduler,
          editable: editorElement,
          editor,
          immediate: 'direct',
          inputController: runtime.inputController,
          label: `clear-${label}`,
          shouldRunDeferred: () => {
            if (isSuperseded()) return false;
            const current = readPliteViewSelection(editor);
            if (
              current &&
              canUseNativeViewSelection(editor, current, editorElement)
            ) {
              return false;
            }
            if (
              viewSelection &&
              (!current || isPliteViewSelectionCollapsed(current))
            ) {
              return false;
            }

            return true;
          },
        });
        options?.onOutcome?.(
          immediateCleared === false ? 'deferred' : 'exported'
        );
        return true;
      }

      if (
        shouldKeepFullDocumentSelectionModelBacked({
          editor,
          editorElement,
          selection: projectedSelection,
        })
      ) {
        options?.onOutcome?.('exported');
        return true;
      }
    }

    const ensureSelection =
      isReconcile && androidInputManagerRef.current?.isFlushing() === 'action';
    const useAndroidReapply = runtime.isAndroidHost && ensureSelection;
    let latestReapplyVersion: number | undefined;
    const clearReconciledSelectionUpdate = (version: number) => {
      if (useAndroidReapply) {
        latestReapplyVersion = version;
        return;
      }
      scheduleClearSelectionUpdate(
        'clear-reconciled-selection-update',
        version,
        80
      );
    };
    const writePolicy = requireFocused ? 'focused' : 'editable';
    const onCoverageExport = isReconcile
      ? clearReconciledSelectionUpdate
      : clearAfter('clear-dom-coverage-selection-update');
    const onRangeExport = isReconcile
      ? clearReconciledSelectionUpdate
      : clearAfter('clear-exported-selection-update', 80);

    const writeModelSelection = (forceChange?: boolean): boolean => {
      const previousReapplyVersion = latestReapplyVersion;
      let wrote = false;

      try {
        wrote = runWriteModelSelection(forceChange);
        return wrote;
      } finally {
        if (
          useAndroidReapply &&
          latestReapplyVersion !== previousReapplyVersion &&
          state.activeSelectionExport?.token === previousReapplyVersion
        ) {
          latestReapplyVersion = previousReapplyVersion;
        }
      }
    };

    const runWriteModelSelection = (forceChange?: boolean): boolean => {
      let hasDomSelection = false;
      let hasDomSelectionInEditor = false;
      let resolvedDOMSelection: Range | null = null;

      if (isReconcile) {
        const shadowPoints =
          editorElement.getRootNode().nodeType === 11
            ? readEditableDOMSelectionPoints(editorElement, domSelection)
            : null;
        hasDomSelection = domSelection.type !== 'None' || shadowPoints !== null;

        if (!selection && !hasDomSelection) {
          return true;
        }
        const focusNode: globalThis.Node | null = shadowPoints
          ? shadowPoints.focus[0]
          : domSelection.focusNode;
        let anchorNode: globalThis.Node | null = null;
        const isDomSelectionCollapsed = shadowPoints
          ? shadowPoints.anchor[0] === shadowPoints.focus[0] &&
            shadowPoints.anchor[1] === shadowPoints.focus[1]
          : domSelection.isCollapsed;

        // COMPAT: In firefox the normal selection way does not work
        // (https://github.com/ianstormtaylor/slate/pull/5486#issue-1820720223)
        if (shadowPoints) {
          anchorNode = shadowPoints.anchor[0];
        } else if (runtime.isGeckoHost && domSelection.rangeCount > 1) {
          const firstRange = readDOMSelectionRange(domSelection);
          const lastRange = readDOMSelectionRange(
            domSelection,
            domSelection.rangeCount - 1
          );
          const rightToLeft = firstRange.startContainer === focusNode;

          anchorNode = rightToLeft
            ? lastRange.endContainer
            : firstRange.startContainer;
        } else {
          ({ anchorNode } = domSelection);
        }

        hasDomSelectionInEditor =
          containsShadowAware(editorElement, anchorNode) &&
          containsShadowAware(editorElement, focusNode);

        if (
          hasDomSelection &&
          hasDomSelectionInEditor &&
          selection &&
          !forceChange
        ) {
          const pliteRange = ReactEditor.resolveRange(editor, domSelection, {
            exactMatch: true,
          });
          resolvedDOMSelection = pliteRange;
          const retainedTextHost = getTextHostForDOMPoint(anchorNode);
          const isRetainedTextFlowHost =
            retainedTextHost?.getAttribute('data-editor-text-flow-host') ===
              'true' ||
            (anchorNode != null &&
              resolveDOMTextFlowEntry(anchorNode, 0)?.host.getAttribute(
                'data-editor-text-flow-host'
              ) === 'true') ||
            (retainedTextHost?.getAttribute('data-editor-dom-sync') ===
              'true' &&
              retainedTextHost.getAttribute('data-editor-dom-sync-reason') !==
                'decoration');
          const isPendingRetainedNativeInsert =
            pliteRange &&
            projectedSelection &&
            isDomSelectionCollapsed &&
            RangeApi.isCollapsed(pliteRange) &&
            RangeApi.isCollapsed(projectedSelection) &&
            isRetainedTextFlowHost &&
            (runtime.inputController.state.textInputOwnership === 'native' ||
              runtime.inputController.state.pendingRootDOMInput?.inputType ===
                'insertText') &&
            PathApi.equals(
              pliteRange.anchor.path,
              projectedSelection.anchor.path
            ) &&
            pliteRange.anchor.offset === projectedSelection.anchor.offset + 1;

          if (isPendingRetainedNativeInsert) {
            recordPliteReactRender({
              id: 'selection-export-skip-pending-native-insert',
              kind: 'runtime-time',
            });
            return true;
          }

          const isCollapsedElementSelection =
            isDomSelectionCollapsed && !isDOMText(anchorNode);

          if (
            pliteRange &&
            projectedSelection &&
            samePliteRootRange(editor, pliteRange, projectedSelection) &&
            !isCollapsedElementSelection
          ) {
            if (
              !skipScroll &&
              (isVisualViewportShrunk(editorElement) ||
                (runtime.isAndroidHost && runtime.receivedUserInput.current))
            ) {
              const currentRange = readObscuredEditableDOMSelectionRange(
                editorElement,
                editor,
                { isBackward: RangeApi.isBackward(projectedSelection) }
              );

              if (currentRange) {
                scrollSelectionIntoView(editor, currentRange);
              }
            }
            recordPliteReactRender({
              id: 'selection-export-skip-equal',
              kind: 'runtime-time',
            });
            return true;
          }
        }

        // When controlled through an external value, children can change
        // without transforming selection through an intent.
        if (
          projectedSelection &&
          (!hasPointPath(editor, projectedSelection.anchor) ||
            !hasPointPath(editor, projectedSelection.focus))
        ) {
          if (
            isEditableComposingForDOMSelection(
              runtime.inputController,
              ReactEditor.isComposing(editor),
              { mode: 'strict' }
            )
          ) {
            return true;
          }
          const resolvedRange = ReactEditor.resolveRange(editor, domSelection, {
            exactMatch: false,
          });

          setShownSelectionAsView(
            editor,
            resolvedRange ? SelectionApi.text(resolvedRange) : null
          );
          return true;
        }

        const activeViewSelection = readPliteViewSelection(editor);

        if (activeViewSelection && reachesRoot(editor, activeViewSelection)) {
          return true;
        }
      }

      if (
        projectedSelection &&
        selectionHasDOMCoverage &&
        exportDOMCoverageSelection({
          coverage: runtime.domCoverage,
          editor,
          editorElement,
          inputController: runtime.inputController,
          onExport: onCoverageExport,
          policy: writePolicy,
          selection: projectedSelection,
          state,
        })
      ) {
        if (!isReconcile) {
          options?.onOutcome?.('exported');
        }
        return true;
      }

      if (isReconcile) {
        const mismatchDetail =
          resolvedDOMSelection && projectedSelection
            ? `:${resolvedDOMSelection.anchor.path.join('.')}:${
                resolvedDOMSelection.anchor.offset
              }->${projectedSelection.anchor.path.join('.')}:${
                projectedSelection.anchor.offset
              }`
            : '';

        recordPliteReactRender({
          id: `selection-export-write:${
            forceChange
              ? 'forced'
              : !hasDomSelection
                ? 'missing-dom-selection'
                : !hasDomSelectionInEditor
                  ? 'outside-editor'
                  : resolvedDOMSelection
                    ? 'range-mismatch'
                    : 'unresolved-dom-selection'
          }${mismatchDetail}`,
          kind: 'runtime-time',
        });
      }

      const domRange = projectedSelection
        ? (readModelSelectionDOMPreference({
            editor,
            editorElement,
            selection: projectedSelection,
          }) ??
          resolveDOMRangeInRoot(editor, projectedSelection, editorElement))
        : null;

      if (!domRange) {
        if (
          isReconcile &&
          (!selection || isModelOnlySelection(selection) || !projectedSelection)
        ) {
          exportEditableDOMSelection(state, editorElement, null, {
            editor,
            onExport: onRangeExport,
            writePolicy,
          });
          return true;
        }

        return false;
      }

      let points: DOMSelectionPoints;

      if (isReconcile) {
        const start = clampDOMSelectionPoint(
          domRange.startContainer,
          domRange.startOffset
        );
        const end = clampDOMSelectionPoint(
          domRange.endContainer,
          domRange.endOffset
        );

        if (ReactEditor.isComposing(editor) && !runtime.isAndroidHost) {
          const shadowEndpoints =
            editorElement.getRootNode().nodeType === 11
              ? readEditableDOMSelectionEndpoints(editorElement, domSelection)
              : null;
          const range =
            domSelection.rangeCount > 0
              ? readDOMSelectionRange(domSelection)
              : null;
          const nativeCaret: DOMPoint | null =
            shadowEndpoints?.focusNode &&
            shadowEndpoints.isCollapsed &&
            containsShadowAware(editorElement, shadowEndpoints.focusNode)
              ? [shadowEndpoints.focusNode, shadowEndpoints.focusOffset]
              : range &&
                  range.collapsed &&
                  containsShadowAware(editorElement, range.endContainer)
                ? [range.endContainer, range.endOffset]
                : null;
          const keepNativeCaret =
            !runtime.inputController.domInputRuntime.compositionEpoch
              ?.ownerAfterDeletion && nativeCaret !== null;
          const caret: DOMPoint = keepNativeCaret ? nativeCaret : end;

          points = { anchor: caret, focus: caret };
        } else if (
          RangeApi.isBackward(
            projectedSelection ?? failInvariant('Expected value to be defined')
          )
        ) {
          points = { anchor: end, focus: start };
        } else {
          points = { anchor: start, focus: end };
        }
      } else {
        points = getDOMRangeSelectionPoints(
          domRange,
          RangeApi.isBackward(
            projectedSelection ?? failInvariant('Expected value to be defined')
          )
        );
      }

      const scrollPreserver =
        !isReconcile && preserveScroll
          ? createScrollPreserver(editorElement)
          : null;
      const wrote = exportEditableDOMSelection(state, editorElement, points, {
        editor,
        onExport: scrollPreserver
          ? (token) => {
              scrollPreserver.capture();
              onRangeExport(token);
            }
          : onRangeExport,
        writePolicy,
      });

      if (scrollPreserver) {
        if (wrote) {
          scrollPreserver.restore();
        }
      } else if (!skipScroll) {
        scrollSelectionIntoView(editor, domRange);
      }

      if (isReconcile) {
        const postExportViewSelection = readPliteViewSelection(editor);

        if (
          postExportViewSelection &&
          reachesRoot(editor, postExportViewSelection) &&
          !selectionHasDOMCoverage
        ) {
          writePliteViewSelection(editor, null);
        }
      } else {
        options?.onOutcome?.(wrote ? 'exported' : 'deferred');
      }

      return true;
    };

    if (!isReconcile) {
      return writeModelSelection();
    }

    // In Firefox, writing selection while rangeCount > 1 breaks multi-cell
    // table selection; still allow clearing when the model has no DOM range.
    let wroteModelSelection = true;

    if (
      domSelection.rangeCount <= 1 ||
      !selection ||
      isModelOnlySelection(selection)
    ) {
      try {
        wroteModelSelection = writeModelSelection();
      } catch {
        if (latestReapplyVersion !== undefined) {
          endEditableSelectionUpdate(state, latestReapplyVersion);
        }
        return false;
      }
    }

    if (!wroteModelSelection) {
      return false;
    }

    if (!useAndroidReapply) {
      return true;
    }

    scheduleAndroidSelectionReapply({
      androidInputManagerRef,
      domPhaseScheduler,
      editor,
      editorElement,
      getLatestReapplyVersion: () => latestReapplyVersion,
      onCleanup: options?.onCleanup,
      runtime,
      selection,
      state,
      writeModelSelection,
    });

    return true;
  } catch {
    // Leave browser selection unchanged if the DOM bridge is between commits.
    return false;
  }
};

const scheduleAndroidSelectionReapply = ({
  androidInputManagerRef,
  domPhaseScheduler,
  editor,
  editorElement,
  getLatestReapplyVersion,
  onCleanup,
  runtime,
  selection,
  state,
  writeModelSelection,
}: {
  androidInputManagerRef: EditableDOMRuntime['androidInputManagerRef'];
  domPhaseScheduler: EditableDOMRuntime['domPhaseScheduler'];
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  getLatestReapplyVersion: () => number | undefined;
  onCleanup: EditableDOMSelectionSyncOptions['onCleanup'];
  runtime: EditableDOMRuntime;
  selection: Selection;
  state: Parameters<typeof endEditableSelectionUpdate>[0];
  writeModelSelection: (forceChange?: boolean) => void;
}) => {
  let pressed = false;
  let listenerDetached = false;
  const notePress = (event: PointerEvent) => {
    pressed ||=
      classifyEditableTarget(
        editorElement,
        getEventTargetInRoot(editorElement, event)
      ).kind === 'editor';
  };
  const detachPressListener = () => {
    if (listenerDetached) return;
    listenerDetached = true;
    editorElement.removeEventListener('pointerdown', notePress, true);
  };
  const endReapplySelectionUpdate = () => {
    const version = getLatestReapplyVersion();

    if (version !== undefined) {
      endEditableSelectionUpdate(state, version);
    }
  };

  editorElement.addEventListener('pointerdown', notePress, true);

  let cancelTimeout = () => {};
  const cancelAnimationFrame = domPhaseScheduler.schedule(
    'selection-repair',
    'android-selection-reapply-frame',
    () => {
      const ensureDomSelection = (forceChange?: boolean) => {
        if (pressed || !ReactEditor.isFocused(editor)) return;

        const caret = resolveNextKeyCaret(editor, editorElement);
        const caretMoved =
          caret?.kind === 'text' && selection?.kind === 'text'
            ? !RangeApi.equals(caret, selection)
            : !SelectionApi.equals(caret, selection);

        if (caretMoved || androidInputManagerRef.current?.hasPendingChanges()) {
          return;
        }

        try {
          const el = runtime.rootRef.current;

          if (!el || el !== editorElement || !isElementFocused(el)) return;
          if (!shouldSkipSelectionFocus(editor)) {
            el.focus({ preventScroll: true });
          }

          writeModelSelection(forceChange);
        } catch {
          // Ignore, dom and state might be out of sync
        }
      };

      try {
        // Compat: Android IMEs re-apply their own selection after we set it;
        // re-exporting on animation-frame avoids visible flicker, and the
        // follow-up timeout forces GBoard's spellchecker to refresh.
        ensureDomSelection();

        cancelTimeout = domPhaseScheduler.schedule(
          'selection-repair',
          'android-selection-spellcheck-refresh',
          () => {
            try {
              ensureDomSelection(true);
            } finally {
              detachPressListener();
              endReapplySelectionUpdate();
            }
          },
          { timing: 'timeout' }
        );
      } catch {
        detachPressListener();
        endReapplySelectionUpdate();
      }
    },
    { timing: 'animation-frame' }
  );

  onCleanup?.(() => {
    cancelAnimationFrame();
    cancelTimeout();
    endReapplySelectionUpdate();
    detachPressListener();
  });
};
