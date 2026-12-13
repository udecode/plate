import type { RefObject } from 'react';

import {
  type Anchor,
  type EditorCommit,
  type HistoryApi,
  type HistoryOutcome,
  type HistoryReplayOptions,
  type HistoryResult,
  type HistoryRevertOptions,
  type HistoryRevertTarget,
  type NodeKey,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  type RootKey,
  type TransferOutcome,
  type Value,
} from '../..';
import { reportEditorLifecycleError } from '../../core/lifecycle-error';
import { getInstalledPlugin } from '../../core/plugin';
import {
  type EditorHistoryReplayReceipt,
  getMutationVersion,
  type MountedEditorHistoryOutcome,
  readEditorHistoryReplayReceipt,
  registerMountedEditorHistoryBridge,
  withPreFlushedEditorHistorySession,
  withSingleStepHistoryReplay,
  withUpdateTagContext,
} from '../../core/public-state';
import {
  markRootViewUsed,
  readLatestShownWritableRootView,
  readRootContentTarget,
} from '../../core/root-target';
import { isModelOnlySelection } from '../../core/selection-protocol';
import {
  getPlacementGeneration,
  placedSince,
  setShownSelectionAsView,
  watchFirstPlacement,
} from '../../core/view-carets';
import {
  containsShadowAware,
  type DataTransferDiagnostic,
  type DOMRange,
  getSelection,
} from '../../dom';
import {
  clearDOMNodeMapDirty,
  closestShadowAware,
  DOMRootRuntime,
  type DOMRootRuntimeOptions,
  type DOMRootSelectionExportOptions,
  type DOMPhaseScheduler,
  type DOMIntegrityMutationOwner,
  type DOMIntegrityRepairEvidence,
  findDOMRootRuntime,
  findEditorDOMRootRuntime,
  findExternalTextSurface,
  hasComposingForeignSurfaceForRoot,
  isCanonicalDOMTextHostDisplay,
  observeDataTransferInsertion,
  observeRootBoundaryEvent,
  readEditableDOMSelectionEndpoints,
  resolveDOMReach,
  resolveDOMTargetView,
  resolveDOMTextFlowEntry,
  resolveDOMTextFlowRecordDOMText,
} from '../../dom/internal';
import {
  focusEditableElement,
  watchFocusSuperseded,
} from '../../dom/plugin/dom-editor';
import {
  focusedElementOnPage,
  getEventTargetInRoot,
  isElementFocused,
  isSelectionOwnedByEditable,
  readEditableDOMSelectionPoints,
} from '../../dom/plugin/dom-root-runtime';
import { isDOMNode } from '../../dom/utils/dom';
import { hasDOMHostQuirk } from '../../dom/utils/environment';
import type {
  EditableHandlerContext,
  EditableViewportRuntime,
} from '../components/editable';
import type { PliteDecorationStore } from '../decoration-context';
import type {
  ResolvedAtomicInterval,
  ResolvedBlockFold,
} from '../decoration-source';
import { readHistoryStepUndoRange } from '../history-step-views';
import {
  type AndroidInputManager,
  createAndroidInputManager,
} from '../hooks/android-input-manager/android-input-manager';
import {
  focusSelectionTarget,
  hasExpandedViewSelection,
  supersedeEditableFocusRequests,
} from '../hooks/focus-plite-editable';
import {
  getPliteNodePathFromDOMElement,
  hasMountedUnretainedPliteNodeKey,
  isPliteNodeFlowRootBound,
} from '../hooks/use-plite-node-ref';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { toPublicRootOption } from '../root-key';
import { PLITE_REACT_PRESERVE_SELECTION_TAGS } from '../update-policy';
import {
  type PliteViewSelection,
  readPliteViewSelection,
  writePliteViewSelection,
} from '../view-selection';
import { isSelectionViewportBacked } from '../viewport-commands';
import {
  type AndroidCompositionEndReason,
  finishAndroidComposition,
  setAndroidCompositionLineRebuild,
} from './android-composition';
import { expandAtomicRangeForEdit } from './atomic-range-navigation';
import { isElementDrawn } from './caret-engine';
import { registerColdEditableRoot } from './cold-editable-hub.internal';
import { CompositionLease } from './composition-lease';
import { getContentRootOwnerFromTarget } from './content-root-owner-target';
import {
  isRangeAcrossContentRootOwners,
  isSameContentRootOwner,
} from './content-root-owners';
import type { DOMRepairQueue } from './dom-repair-queue';
import { ExternalTextRuntime } from './external-text-runtime';
import {
  createEditableInputController,
  createEditableInputControllerState,
  setEditableComposingState,
} from './input-controller';
import {
  beginEditableNativeSelectionImport,
  cancelCompositionReceipt,
  captureEditableCompositionRuntimeMarks,
  clearEditableCompositionRuntimeState,
  clearEditableUserGesture,
  clearModelOwnedTextInputGuard,
  endEditableSelectionUpdate,
  endHiddenAnchorPress,
  endSelectionImport,
  type EditableInputController,
  exportEditableDOMSelection,
  getDeferredSelectionWriteStatus,
  isSelectionHeldForPendingImport,
  markPendingDOMSelectionImport,
  readChangedNonMouseLongPressSelection,
  recordEditableUserGesture,
  restoreEditableCompositionRuntimeMarks,
  setEditableCompositionSelectionSource,
  transitionToNativeMove,
} from './input-state';
import {
  classifyEditableTarget,
  type EditableTarget,
} from './interaction-owner';
import type { DeferredMutation } from './model-input-strategy';
import {
  dispatchEditableCoordinatedHistory,
  getHistoryRuntime,
  type HistoryGateScope,
  readHistoryGate,
  shouldForceRenderAfterModelOwnedHistory,
} from './mutation-history';
import { PressFence } from './press-fence';
import { RenderContractMonitor } from './render-contract-monitor';
import {
  getEditorRuntimeOwner,
  getPathByNodeKey as editorGetPathByNodeKey,
  setEditorComposing,
  toInternalRoot,
} from './runtime-editor-api';
import { readRuntimeText } from './runtime-live-state';
import type { RuntimeSelectionChangeHandler } from './runtime-selection-engine';
import { importUnreadPressCaret } from './runtime-selection-engine';
import {
  readRuntimeSelection,
  readRuntimeSelectionRange,
} from './runtime-selection-state';
import { attachEditableSelectionChangeListener } from './selection-change-listener';
import { SelectionClaims } from './selection-claim';
import { setEditableModelSelectionPreference } from './selection-controller';
import { subscribeSharedTargetEvent } from './shared-window-hub.internal';
import { UnreadPress } from './unread-press';
import {
  activateViewCaret,
  clampCaretAtRegistration,
  reachesRoot,
  readNodeSelectionFocus,
} from './view-caret-restore';

const doesUndoRangeReachView = (
  range: PliteViewSelection,
  view: ReactRuntimeEditor,
  root: HTMLElement
) => {
  const owner = getContentRootOwnerFromTarget({
    childRoot: toInternalRoot(view.read.view.root()),
    target: root,
  });

  if (owner) {
    const rangeOwners = [
      range.anchor.owner,
      range.focus.owner,
      ...range.segments.parts.map((part) => part.owner),
    ].filter((item): item is NonNullable<typeof item> => Boolean(item));

    if (rangeOwners.length === 0) {
      return reachesRoot(view, range);
    }

    return rangeOwners.some((endpointOwner) => {
      for (
        let current: typeof endpointOwner | null | undefined = endpointOwner;
        current;
        current = current.parent
      ) {
        if (isSameContentRootOwner(current, owner)) return true;
      }

      return false;
    });
  }

  return reachesRoot(view, range);
};

type MutableCell<T> = { current: T };

export type EditorHistoryFocusPolicy = 'none' | 'preserve' | 'restore-root';

export type HistoryRootCheck = 'check' | 'skip';

export type NodeSelectionFocus = RefObject<HTMLElement | null>;

export type HistoryReplayOrigin = 'control' | 'view';

export type EditableHistoryReplay = Readonly<{
  changes: EditorCommit['changes'] | null;
  commit: EditorCommit | null;
  direction: 'redo' | 'undo';
  focusPolicy: EditorHistoryFocusPolicy;
  focusedView: EditableDOMRuntime;
  origin: HistoryReplayOrigin;
  receipt: EditorHistoryReplayReceipt;
  runtime: EditableDOMRuntime;
}>;

export type EditableHistoryReplayResult =
  | HistoryOutcome
  | Readonly<{
      reason: 'composing' | 'not-installed' | 'unmounted';
      status: 'unavailable';
    }>
  | Readonly<{
      /** No shown `Editable` of the presentation can edit `root`. */
      reason: 'hidden' | 'read-only';
      /** The root the replay would change, `undefined` for the primary document. */
      root: RootKey | undefined;
      status: 'unavailable';
    }>;

export type EditableHistoryReplayEvent = Readonly<{
  direction: 'redo' | 'undo';
  result: EditableHistoryReplayResult;
}>;

/** Hears the final range of a mouse selection made in an Editable's own text. */
export type EditablePointerSelectionEndHandler = (
  selection: Range,
  context: EditableHandlerContext
) => void;

/** Outcome of one paste that an editable's built-in insertion handled. */
export type EditablePasteResult = Readonly<{
  /**
   * Reports from the format that inserted or claimed the payload, plus loss
   * from payloads that could not be used. `impact: 'lossy'` means pasted
   * content was left out.
   */
  diagnostics: readonly DataTransferDiagnostic[];
  /** Whether the paste committed content. */
  inserted: boolean;
}>;

/** What one drop the Editable settled did. */
export type EditableDropResult =
  | Readonly<{
      kind: 'data';
      /** Format reports for external data inserted on the paste path. */
      diagnostics: readonly DataTransferDiagnostic[];
      inserted: boolean;
    }>
  | Readonly<{ kind: 'transfer'; outcome: TransferOutcome }>;

type CancelableCallback = {
  cancel: () => void;
  flush?: () => void;
};

const isPrimaryPointer = (event: { isPrimary?: boolean }) =>
  event.isPrimary !== false;

const ELEMENT_NODE = 1;

const EDITABLE_RUNTIMES_BY_EDITOR_OWNER = new WeakMap<
  object,
  Set<EditableDOMRuntime>
>();
const ACTIVE_HISTORY_REPLAYS = new WeakMap<object, number>();

export const isHistoryReplayInFlight = (editor: ReactRuntimeEditor) =>
  (ACTIVE_HISTORY_REPLAYS.get(getEditorRuntimeOwner(editor)) ?? 0) > 0;
const MODEL_SELECTION_DOM_PREFERENCE_TTL_MS = 5000;
const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  'Alt',
  'Control',
  'Meta',
  'Shift',
]);

const runAllRuntimeSteps = (steps: ReadonlyArray<() => void>) => {
  let firstError: unknown;
  let hasError = false;

  for (const step of steps) {
    try {
      step();
    } catch (error) {
      if (!hasError) {
        firstError = error;
        hasError = true;
      }
    }
  }

  if (hasError) throw firstError;
};

type ModelSelectionDOMPoint = {
  node: globalThis.Node;
  offset: number;
};

type ModelSelectionDOMPreference = {
  anchor: ModelSelectionDOMPoint;
  cancelDelete: (() => void) | null;
  expiresAt: number;
  focus: ModelSelectionDOMPoint;
  selection: Range;
};

const getTimestamp = () => globalThis.performance?.now?.() ?? Date.now();

export const isEditableDOMSelectionPartial = ({
  viewportRuntime,
  editor,
  selection,
}: {
  viewportRuntime: EditableViewportRuntime | null;
  editor: ReactRuntimeEditor;
  selection: Range | null;
}) => {
  const viewportSelection =
    viewportRuntime?.type === 'virtualized'
      ? isSelectionViewportBacked(
          selection,
          viewportRuntime.mountedTopLevelNodeKeys,
          viewportRuntime.mountedTopLevelRanges ?? null
        )
      : false;

  return viewportSelection || isRangeAcrossContentRootOwners(editor, selection);
};

/** Resolve the mounted root runtime that owns a DOM interaction target. */
export const findMountedEditableDOMRuntime = (
  node: Node
): EditableDOMRuntime | null => {
  const adapter = findDOMRootRuntime(node)?.adapter;

  return adapter instanceof EditableDOMRuntime ? adapter : null;
};

export const focusPressedView = (target: EventTarget | null | undefined) => {
  const runtime = isDOMNode(target) ? findDOMRootRuntime(target) : null;
  const root = runtime?.rootRef.current;

  if (root && !runtime.holdsFocus()) root.focus({ preventScroll: true });

  return root ?? null;
};

export const isDOMTargetInAnotherSelectionView = (
  editor: ReactRuntimeEditor,
  element: HTMLElement,
  target: Node | null
): boolean => {
  const runtime = target ? findMountedEditableDOMRuntime(target) : null;

  return (
    !!runtime &&
    runtime.rootRef.current !== element &&
    getEditorRuntimeOwner(runtime.editor) === getEditorRuntimeOwner(editor) &&
    runtime.editor.read.view.root() === editor.read.view.root()
  );
};

export const findFocusedExternalTextRuntime = (
  replay: Pick<EditableHistoryReplay, 'focusedView' | 'runtime'>
): EditableDOMRuntime | null => {
  const owner = getEditorRuntimeOwner(
    replay.runtime.editor
  ) as ReactRuntimeEditor;
  const { presentation } = replay.runtime;
  const matchesScope = (runtime: EditableDOMRuntime) =>
    runtime.connected &&
    getEditorRuntimeOwner(runtime.editor) === owner &&
    (!presentation ||
      !runtime.presentation ||
      runtime.presentation === presentation);

  if (
    matchesScope(replay.focusedView) &&
    replay.focusedView.externalText.holdsFocus()
  ) {
    return replay.focusedView;
  }
  if (
    matchesScope(replay.runtime) &&
    replay.runtime.externalText.holdsFocus()
  ) {
    return replay.runtime;
  }

  for (const runtime of getMountedEditableDOMRuntimes(owner)) {
    if (matchesScope(runtime) && runtime.externalText.holdsFocus()) {
      return runtime;
    }
  }

  return null;
};

/** Resolve the connected runtime for a mounted React editor view. */
export const getMountedEditableDOMRuntimes = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: ReactRuntimeEditor<V, TPlugins>
): readonly EditableDOMRuntime[] =>
  [
    ...(EDITABLE_RUNTIMES_BY_EDITOR_OWNER.get(getEditorRuntimeOwner(editor)) ??
      []),
  ].filter((runtime) => runtime.connected && runtime.rootRef.current !== null);

export const getMountedEditableDOMRuntime = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: ReactRuntimeEditor<V, TPlugins>,
  root?: Node
): EditableDOMRuntime | null => {
  const owner = root
    ? findDOMRootRuntime(root)
    : findEditorDOMRootRuntime(editor);
  if (
    owner?.adapter instanceof EditableDOMRuntime &&
    Object.is(owner.editor, editor)
  ) {
    return owner.adapter;
  }

  const view = root
    ? resolveDOMTargetView(editor, root)
    : resolveDOMReach(editor);
  const reached = getMountedEditableDOMRuntimes(editor).filter((runtime) =>
    Object.is(runtime.editor, view)
  );

  if (reached.length <= 1) return reached[0] ?? null;

  return reached.find((runtime) => runtime.lastActive) ?? null;
};

export const hasMountedEditableCompositionOwner = (
  editor: ReactRuntimeEditor,
  excludedInputController: EditableInputController
) =>
  [
    ...(EDITABLE_RUNTIMES_BY_EDITOR_OWNER.get(getEditorRuntimeOwner(editor)) ??
      []),
  ].some(
    (runtime) =>
      runtime.connected &&
      runtime.editor === editor &&
      runtime.inputController !== excludedInputController &&
      runtime.inputController.state.isComposing
  );

export const isRuntimeShown = (element: HTMLElement) =>
  !closestShadowAware(element, '[hidden], [inert]') &&
  (typeof element.checkVisibility !== 'function' ||
    element.checkVisibility()) &&
  isElementDrawn(element);

const watchReplay = (editor: ReactRuntimeEditor, targetDocument: Document) => {
  const stopPlacements = watchFirstPlacement(editor);
  const snapshotCommits = new Map<number, EditorCommit>();
  let interacted = false;
  const interact = () => {
    interacted = true;
  };
  const stopCommits = editor.subscribeCommit((commit) => {
    if (commit.changed.hasAny('snapshot')) {
      snapshotCommits.set(commit.version, commit);
    }
  });

  targetDocument.addEventListener('focusin', interact, true);
  targetDocument.addEventListener('pointerdown', interact, true);

  return () => {
    const placedAt = stopPlacements();

    stopCommits();
    targetDocument.removeEventListener('focusin', interact, true);
    targetDocument.removeEventListener('pointerdown', interact, true);

    return {
      changes: (receipt: EditorHistoryReplayReceipt) =>
        snapshotCommits.get(receipt.version)?.changes ?? null,
      commit: (receipt: EditorHistoryReplayReceipt) =>
        snapshotCommits.get(receipt.version) ?? null,
      interrupted: (receipt: EditorHistoryReplayReceipt) =>
        interacted ||
        [...snapshotCommits.keys()].some(
          (version) =>
            version !== receipt.version &&
            (receipt.kind !== 'session' || version !== receipt.claimVersion)
        ),
      placedAt,
    };
  };
};

type EditableDOMRuntimeUpdate = {
  historyScope?: HistoryGateScope | null;
  nodeSelectionFocus: NodeSelectionFocus | undefined;
  onComposingChange: (nextValue: boolean) => void;
  onDropResult: (result: EditableDropResult) => void;
  onHistoryReplay: (event: EditableHistoryReplayEvent) => void;
  onPasteResult: (result: EditablePasteResult) => void;
  onPointerSelectionEnd: EditablePointerSelectionEndHandler | undefined;
  onViewportBackedSelectionChange: (nextValue: boolean) => void;
  providerHistoryFocus?: ((replay: EditableHistoryReplay) => void) | null;
  readOnly: boolean;
  viewportRuntime: EditableViewportRuntime | null;
};

type EditableAndroidEngineBridge = Readonly<{
  forceRender?: () => void;
  onDOMSelectionChange: RuntimeSelectionChangeHandler;
  rebuildLine: (lineKey: NodeKey) => void;
  scheduleOnDOMSelectionChange: RuntimeSelectionChangeHandler;
}>;

/** Private imperative owner for one mounted editable root. */
const releaseActiveHistoryReplay = (owner: object) => {
  const remaining = (ACTIVE_HISTORY_REPLAYS.get(owner) ?? 1) - 1;

  if (remaining > 0) ACTIVE_HISTORY_REPLAYS.set(owner, remaining);
  else ACTIVE_HISTORY_REPLAYS.delete(owner);
};

const enterActiveHistoryReplay = (owner: object) => {
  ACTIVE_HISTORY_REPLAYS.set(
    owner,
    (ACTIVE_HISTORY_REPLAYS.get(owner) ?? 0) + 1
  );
};

const NOOP = () => {};

const getFocusedViewRuntime = (
  runtime: EditableDOMRuntime,
  root: HTMLDivElement
): EditableDOMRuntime => {
  const active = focusedElementOnPage(root);

  return (
    (active &&
      containsShadowAware(root, active) &&
      findMountedEditableDOMRuntime(active)) ||
    runtime
  );
};

const resolveCoordinatorHistoryRuntime = (
  editor: ReactRuntimeEditor
): EditableDOMRuntime | null => {
  const exact = getHistoryRuntime(editor);
  if (exact && exact.connected && !exact.readOnly) return exact;

  if (Object.is(editor, getEditorRuntimeOwner(editor))) {
    const mounted = getMountedEditableDOMRuntimes(editor);
    const writable =
      mounted.find((runtime) => !runtime.readOnly && runtime.lastActive) ??
      mounted.find((runtime) => !runtime.readOnly);
    if (writable) return writable;
    if (exact && exact.connected) return exact;
    return mounted[0] ?? null;
  }

  return exact && exact.connected ? exact : null;
};

let mountedEditorHistoryBridgeRegistered = false;

const ensureMountedEditorHistoryBridgeRegistered = () => {
  if (mountedEditorHistoryBridgeRegistered) return;
  mountedEditorHistoryBridgeRegistered = true;
  registerMountedEditorHistoryBridge({
    dispatch: (editor, direction, opts) => {
      const runtime = resolveCoordinatorHistoryRuntime(
        editor as ReactRuntimeEditor
      );

      if (!runtime || !runtime.connected) return null;

      return runtime.dispatchHistoryForCoordinator(
        direction,
        opts.focusPolicy,
        opts.origin,
        opts.replayOptions,
        opts.onStarted,
        opts.singleStep ?? true,
        opts.startOnHiddenRoot ?? false
      );
    },
    settleInput: (editor) => {
      const runtime = resolveCoordinatorHistoryRuntime(
        editor as ReactRuntimeEditor
      );

      return Boolean(runtime && runtime.connected && runtime.settleInput());
    },
  });
};

const checkHistoryPreflight = (
  runtime: EditableDOMRuntime,
  checkReadOnly = false
):
  | { ok: true; root: HTMLDivElement }
  | {
      ok: false;
      reason: 'composing' | 'not-installed' | 'read-only' | 'unmounted';
    } => {
  const root = runtime.rootElement;

  if (!runtime.connected || !root) return { ok: false, reason: 'unmounted' };
  if (!getInstalledPlugin(runtime.editor, 'history')) {
    return { ok: false, reason: 'not-installed' };
  }
  if (checkReadOnly && runtime.editor.read.view.isReadOnly()) {
    return { ok: false, reason: 'read-only' };
  }
  runtime.finishAndroidComposition('settle');
  if (
    runtime.state.isComposing ||
    runtime.hasForeignComposing() ||
    !runtime.settleInput()
  ) {
    return {
      ok: false,
      reason:
        runtime.connected && runtime.rootElement === root
          ? 'composing'
          : 'unmounted',
    };
  }

  return { ok: true, root };
};

const isPendingNativeSingleCharTextMutation = (
  editor: ReactRuntimeEditor,
  path: readonly number[],
  nextNodeValue: string | null
): boolean => {
  if (nextNodeValue === null) return false;
  const selection = readRuntimeSelectionRange(editor);

  if (
    !selection ||
    !RangeApi.isCollapsed(selection) ||
    selection.anchor.path.length !== path.length
  ) {
    return false;
  }

  for (let i = 0; i < path.length; i += 1) {
    if (selection.anchor.path[i] !== path[i]) return false;
  }

  const modelText = readRuntimeText(editor, selection.anchor.path)?.text;

  if (modelText == null) return false;
  const { offset } = selection.anchor;

  return (
    nextNodeValue.length === modelText.length + 1 &&
    nextNodeValue.startsWith(modelText.slice(0, offset)) &&
    nextNodeValue.endsWith(modelText.slice(offset))
  );
};

const claimNonMouseLongPressSelection = (runtime: EditableDOMRuntime) => {
  const press = runtime.inputController.state.nonMousePress;
  const points = readChangedNonMouseLongPressSelection(
    runtime.inputController,
    runtime.rootElement
  );

  if (!press || !points) return false;

  press.claimed = true;
  press.startSelection = points;
  setEditableModelSelectionPreference({
    inputController: runtime.inputController,
    preferModelSelection: false,
    selectionSource: 'dom-current',
  });
  beginEditableNativeSelectionImport(runtime.inputController);
  markPendingDOMSelectionImport(runtime.inputController.state, runtime.editor, {
    fromUserGesture: true,
  });
  return true;
};

const reportHistoryReplayError = (
  editor: ReactRuntimeEditor,
  direction: 'redo' | 'undo',
  phase: 'observer' | 'replay',
  cause: unknown
) => {
  reportEditorLifecycleError({
    cause,
    direction,
    editor,
    phase,
    source: 'history',
  });
};

const observeHistoryReplay = (
  editor: ReactRuntimeEditor,
  direction: 'redo' | 'undo',
  step: () => void
) => {
  try {
    step();
  } catch (error) {
    reportHistoryReplayError(editor, direction, 'observer', error);
  }
};

const hasSiblingCompositionOwner = (self: EditableDOMRuntime) =>
  [
    ...(EDITABLE_RUNTIMES_BY_EDITOR_OWNER.get(
      getEditorRuntimeOwner(self.editor)
    ) ?? []),
  ].some(
    (runtime) =>
      runtime !== self &&
      runtime.connected &&
      runtime.editor === self.editor &&
      runtime.inputController.state.isComposing
  );

const teardownInteractiveRegistrations = (
  registrations: Map<() => (() => void) | void, (() => void) | null>,
  clear = false
) => {
  const cleanups: Array<() => void> = [];

  for (const [setup, cleanup] of registrations) {
    if (cleanup) {
      cleanups.push(cleanup);
      if (!clear) registrations.set(setup, null);
    }
  }
  if (clear) registrations.clear();
  if (cleanups.length > 0) runAllRuntimeSteps(cleanups.reverse());
};

export class EditableDOMRuntime {
  readonly externalText = new ExternalTextRuntime(this);
  readonly historyStepPage = Symbol('history step page');
  private renderContractValue: RenderContractMonitor | null = null;
  readonly androidInputManagerRef: MutableCell<
    AndroidInputManager | null | undefined
  > = { current: null };

  private androidBridge: EditableAndroidEngineBridge | null = null;
  private androidEngineActive = false;
  private disposeAndroidHostFacts: (() => void) | null = null;
  private stopAndroidCommits: (() => void) | null = null;

  readonly browserHandleNextId: MutableCell<number> = { current: 0 };

  readonly browserHandleRangeAnchors: MutableCell<Map<string, Anchor<Range>>> =
    { current: new Map() };

  readonly deferredMutations: MutableCell<DeferredMutation[]> = { current: [] };

  readonly domPhaseScheduler: DOMPhaseScheduler;

  readonly domInputRuntime: DOMRootRuntime<HTMLDivElement>['domInputRuntime'];

  readonly domRepairQueueRef: MutableCell<DOMRepairQueue | null> = {
    current: null,
  };

  readonly handledDOMBeforeInputRef: MutableCell<boolean> = { current: false };

  readonly inputController: ReturnType<typeof createEditableInputController>;

  readonly webKitProbeActive: MutableCell<boolean> = { current: false };

  private readonly pendingDeferredCompositionWrites = new Map<
    globalThis.Node,
    () => void
  >();

  private readonly compositionEndListeners = new Set<() => void>();

  readonly receivedUserInput: MutableCell<boolean> = { current: false };

  readonly rootRef: MutableCell<HTMLDivElement | null>;

  private viewportRuntimeValue: EditableViewportRuntime | null;

  private decorationStoreValue: PliteDecorationStore | null = null;

  private nodeSelectionFocus: NodeSelectionFocus | undefined;

  private readonly editorValue: ReactRuntimeEditor;

  private unreadPressValue: UnreadPress | null = null;

  private pressFenceValue: PressFence | null = null;

  private integrityRepairHandler: (
    evidence: DOMIntegrityRepairEvidence
  ) => void = () => {};

  private selectionExportAfterDOMCommitHandler: () =>
    | 'exported'
    | 'retry'
    | boolean
    | void = () => false;
  private selectionExportHandler:
    | ((options?: DOMRootSelectionExportOptions) => boolean)
    | null = null;
  private scrollSelectionIntoViewHandler:
    | ((editor: ReactRuntimeEditor, domRange: DOMRange) => void)
    | null = null;
  readonly compositionLease = new CompositionLease();

  private providerHistoryFocus:
    | ((replay: EditableHistoryReplay) => void)
    | null = null;

  private historySettleHandler: () => void = NOOP;

  historyScope: HistoryGateScope | null = null;

  private historyReplayHandler: (event: EditableHistoryReplayEvent) => void =
    NOOP;

  private pasteResultHandler: (result: EditablePasteResult) => void = NOOP;
  private dropResultHandler: (result: EditableDropResult) => void = NOOP;
  private pointerSelectionEndHandler:
    | EditablePointerSelectionEndHandler
    | undefined;

  private externalMouseGesture = false;
  private ownedPressClick = false;
  private ownedPressMouseDown = false;
  private cancelPressTask: (() => void) | null = null;
  private inEditableMouseUp = false;

  private readonly nativeInputHandlers: {
    beforeInput: ((event: InputEvent) => void) | null;
    input: ((event: Event) => void) | null;
    reenterCompositionLine: (() => void) | null;
  } = {
    beforeInput: null,
    input: null,
    reenterCompositionLine: null,
  };

  private nativeInputListenersCleanup: (() => void) | null = null;

  private selectionClaimsValue: SelectionClaims | null = null;

  private modelSelectionDOMPreference: ModelSelectionDOMPreference | null =
    null;

  private didAutoFocus = false;

  private onComposingChange: (nextValue: boolean) => void;

  private onDOMSelectionChange: CancelableCallback | null = null;

  private onViewportBackedSelectionChange: (nextValue: boolean) => void;

  private readOnlyValue: boolean;

  private scheduleOnDOMSelectionChange:
    | (CancelableCallback & (() => void))
    | null = null;

  private readonly rootRuntime: DOMRootRuntime<HTMLDivElement>;

  private cancelUserInputFrameTask: (() => void) | null = null;

  private cancelSelectionExportFrameTask: (() => void) | null = null;

  private isSchedulerConnected = false;
  private imperativeRootCommitHandler:
    | ((commit: EditorCommit) => boolean)
    | null = null;
  private readonly islandCommitFenceListeners = new Set<
    (commit: EditorCommit) => void
  >();

  subscribeIslandCommitFence(
    listener: (commit: EditorCommit) => void
  ): () => void {
    this.islandCommitFenceListeners.add(listener);

    return () => {
      this.islandCommitFenceListeners.delete(listener);
    };
  }

  notifyIslandCommitFence(commit: EditorCommit) {
    for (const listener of this.islandCommitFenceListeners) {
      listener(commit);
    }
  }

  private cancelSelectionExportMicrotask: (() => void) | null = null;

  private selectionExportAfterDOMCommitReceipt = 0;

  private verticalGoalFocus: Point | null = null;

  private interactive = false;

  private readonly interactiveRegistrations = new Map<
    () => (() => void) | void,
    (() => void) | null
  >();

  private pendingWakeEvent: Event | undefined = undefined;

  private coldWakeCleanup: (() => void) | null = null;

  private verticalGoalOwner: object | null = null;

  private verticalGoalX: number | null = null;

  constructor({
    viewportRuntime = null,
    nodeSelectionFocus,
    editor,
    onComposingChange = NOOP,
    onHistoryReplay = NOOP,
    onDropResult = NOOP,
    onPasteResult = NOOP,
    onPointerSelectionEnd,
    onViewportBackedSelectionChange = NOOP,
    readOnly = false,
    testRootFacts,
  }: Partial<EditableDOMRuntimeUpdate> & {
    editor: ReactRuntimeEditor;
    testRootFacts?: DOMRootRuntimeOptions<HTMLDivElement>['testRootFacts'];
  }) {
    ensureMountedEditorHistoryBridgeRegistered();
    this.viewportRuntimeValue = viewportRuntime;
    this.nodeSelectionFocus = nodeSelectionFocus;
    this.editorValue = editor;
    this.onComposingChange = onComposingChange;
    this.historyReplayHandler = onHistoryReplay;
    this.pasteResultHandler = onPasteResult;
    this.dropResultHandler = onDropResult;
    this.pointerSelectionEndHandler = onPointerSelectionEnd;
    this.onViewportBackedSelectionChange = onViewportBackedSelectionChange;
    this.readOnlyValue = readOnly;
    this.rootRuntime = new DOMRootRuntime({
      adapter: this,
      isReadOnly: () => this.readOnly,
      onWake: () => {
        this.ensureInteractive();
      },
      afterRootMount: () => {
        const root = this.rootRef.current;
        const doc = root?.ownerDocument;
        const activeEl = root && doc ? focusedElementOnPage(root) : null;
        const isFocusedNow = !!(
          root &&
          activeEl &&
          (activeEl === root || containsShadowAware(root, activeEl))
        );
        const hasSelectionNow = this.editorValue.read.selection() !== null;

        if (
          root &&
          doc &&
          !isFocusedNow &&
          !hasSelectionNow &&
          !this.interactive
        ) {
          this.coldWakeCleanup?.();
          this.coldWakeCleanup = registerColdEditableRoot(root, (wakeEvent) => {
            this.coldWakeCleanup = null;
            this.ensureInteractive(wakeEvent);
          });
        } else {
          this.ensureInteractive();
        }
        this.renderContractValue?.afterRootMount();
      },
      beforeRootTeardown: () => {
        runAllRuntimeSteps([
          () => {
            this.coldWakeCleanup?.();
            this.coldWakeCleanup = null;
            this.interactive = false;
            this.pendingWakeEvent = undefined;
            teardownInteractiveRegistrations(this.interactiveRegistrations);
          },
          () => this.teardownAndroidEngine(),
          () => this.resetSchedulerBackedInputState(),
          () => {
            const cleanup = this.nativeInputListenersCleanup;

            this.nativeInputListenersCleanup = null;
            cleanup?.();
          },
          () => this.clearModelSelectionDOMPreference(),
        ]);
      },
      editor,
      getAndroidMutationHandler: () =>
        this.androidInputManagerRef.current?.handleDomMutations ?? null,
      isAndroidMutationOwned: () => {
        const manager = this.androidInputManagerRef.current;

        return !!(
          manager &&
          (manager.hasPendingChanges() || manager.isFlushing())
        );
      },
      compositionLine: {
        holds: (node) => this.compositionLease.holdsLine(editor, node),
        restored: () => this.compositionLease.markLineRestored(),
      },
      isCompositionLeasedMutation: (mutation) =>
        this.compositionLease.protectsMutation(mutation),
      isCanonicalTextMutation: (mutation) => {
        const targetElement =
          mutation.target.nodeType === ELEMENT_NODE
            ? (mutation.target as Element)
            : mutation.target.parentElement;
        const textHost = targetElement
          ? (closestShadowAware(
              targetElement,
              '[data-editor-node="text"]'
            ) as HTMLElement | null)
          : null;
        const zeroWidth = targetElement
          ? (closestShadowAware(
              targetElement,
              '[data-editor-zero-width]'
            ) as HTMLElement | null)
          : null;
        const flowEntry = resolveDOMTextFlowEntry(mutation.target, 0);
        const path = flowEntry
          ? editorGetPathByNodeKey(
              this.editorValue,
              flowEntry.nodeKey as NodeKey
            )
          : textHost
            ? getPliteNodePathFromDOMElement(textHost)
            : null;

        if (
          this.receivedUserInput.current &&
          this.inputController.state.activeIntent === 'text-insert' &&
          (textHost?.hasAttribute('data-editor-text-flow-host') ||
            flowEntry?.host.hasAttribute('data-editor-text-flow-host') ||
            (this.inputController.state.textInputOwnership === 'native' &&
              textHost?.getAttribute('data-editor-dom-sync') === 'true' &&
              textHost.getAttribute('data-editor-dom-sync-reason') !==
                'decoration' &&
              path !== null &&
              isPendingNativeSingleCharTextMutation(
                this.editorValue,
                path,
                mutation.target.nodeValue
              )))
        ) {
          return true;
        }

        const modelText = path
          ? readRuntimeText(this.editorValue, path)?.text
          : null;

        if (zeroWidth) {
          return modelText != null && mutation.target.nodeValue === '\uFEFF';
        }

        if (flowEntry && modelText != null) {
          return (
            resolveDOMTextFlowRecordDOMText(
              flowEntry.host,
              flowEntry.nodeKey
            ) === modelText
          );
        }

        return (
          modelText != null &&
          !!textHost &&
          isCanonicalDOMTextHostDisplay(textHost, mutation.target, modelText)
        );
      },
      nodeSelectionFocus: () => this.nodeSelectionFocus?.current ?? null,
      expandAtomicCutRange: (range) => this.expandAtomicCutRange(range),
      exportSelection: (options) => this.selectionExportHandler?.(options),
      focusSelection: (root) => focusSelectionTarget(this.editorValue, root),
      isOwnedInputTarget: (target) =>
        !!this.rootElement &&
        findExternalTextSurface(target)?.ownerRoot === this.rootElement,
      hasReplacedRange: (range) => this.hasReplacedRange(range),
      isComposing: () => this.state.isComposing,
      isSelectionHeld: () =>
        hasExpandedViewSelection(this.editorValue) ||
        isSelectionHeldForPendingImport(
          this.inputController,
          this.editorValue,
          this.rootRef.current
        ),
      onRegisterBoundary: (boundary) =>
        clampCaretAtRegistration(this.editorValue, boundary),
      onDestroy: () => {
        const rangeAnchors = [
          ...this.browserHandleRangeAnchors.current.values(),
        ];

        this.browserHandleRangeAnchors.current.clear();
        this.pendingDeferredCompositionWrites.clear();
        this.compositionEndListeners.clear();
        this.domSelectionChangeListeners.clear();
        this.rootChangeListeners.clear();
        teardownInteractiveRegistrations(this.interactiveRegistrations, true);
        this.onComposingChange = NOOP;
        this.historyReplayHandler = NOOP;
        this.pasteResultHandler = NOOP;
        this.dropResultHandler = NOOP;
        this.pointerSelectionEndHandler = undefined;
        this.onViewportBackedSelectionChange = NOOP;
        this.onDOMSelectionChange = null;
        this.scheduleOnDOMSelectionChange = null;
        runAllRuntimeSteps([
          () => this.externalText.destroy(),
          () => {
            runAllRuntimeSteps(
              rangeAnchors.map((rangeAnchor) => () => rangeAnchor.release())
            );
          },
          () => {
            this.clearVerticalGoal();
          },
          () => {
            this.disconnectVerticalGoalOwner();
          },
          () => this.unreadPressValue?.reset(),
          () => endSelectionImport(this.inputController),
          () => {
            this.inputController.state.activeSelectionExport = null;
            this.inputController.state.clearedNodeSelectionState = null;
            this.inputController.state.syncSelectionRepairId += 1;
          },
          () => this.pressFenceValue?.cancel(),
        ]);
      },
      onRepair: (evidence) => {
        this.integrityRepairHandler(evidence);
      },
      resolvePath: (mutation) => {
        const targetElement =
          mutation.target.nodeType === ELEMENT_NODE
            ? (mutation.target as Element)
            : mutation.target.parentElement;
        const pliteElement = targetElement
          ? (closestShadowAware(
              targetElement,
              '[data-editor-node]'
            ) as HTMLElement | null)
          : null;
        const flowEntry = resolveDOMTextFlowEntry(mutation.target, 0);
        const path = flowEntry
          ? editorGetPathByNodeKey(
              this.editorValue,
              flowEntry.nodeKey as NodeKey
            )
          : pliteElement
            ? (getPliteNodePathFromDOMElement(pliteElement) ??
              (mutation.type === 'attributes' &&
              mutation.attributeName === 'data-editor-node-key' &&
              mutation.oldValue
                ? editorGetPathByNodeKey(
                    this.editorValue,
                    mutation.oldValue as NodeKey
                  )
                : null))
            : null;

        return path ? path.join(',') : null;
      },
      testRootFacts,
    });
    this.rootRef = this.rootRuntime.rootRef;
    this.domInputRuntime = this.rootRuntime.domInputRuntime;
    this.domPhaseScheduler = this.rootRuntime.domPhaseScheduler;
    this.inputController = createEditableInputController({
      domInputRuntime: this.domInputRuntime,
      scheduleTask: this.domPhaseScheduler.schedule,
      state: createEditableInputControllerState(this.domInputRuntime),
    });
  }

  get renderContract(): RenderContractMonitor {
    return (this.renderContractValue ??= new RenderContractMonitor(this));
  }

  noteRenderContractBind(nodeKey: NodeKey) {
    this.renderContractValue?.noteBind(nodeKey);
  }

  get unreadPress(): UnreadPress {
    return (this.unreadPressValue ??= new UnreadPress(
      this.editorValue,
      () => this.rootRef.current,
      this.domPhaseScheduler.schedule
    ));
  }

  get pressFence(): PressFence {
    return (this.pressFenceValue ??= new PressFence(
      this.domPhaseScheduler.schedule,
      () => readRuntimeSelection(this.editorValue),
      () => {
        const editor = this.editorValue;
        const selection = readRuntimeSelection(editor);

        if (
          !this.connected ||
          !this.pointerSelectionEndHandler ||
          selection?.kind !== 'text' ||
          readPliteViewSelection(editor)
        ) {
          return;
        }
        this.pointerSelectionEndHandler(
          Object.freeze({ anchor: selection.anchor, focus: selection.focus }),
          { editor }
        );
      }
    ));
  }

  get selectionClaims() {
    return this.selectionClaimsValue;
  }

  get viewportRuntime() {
    return this.viewportRuntimeValue;
  }

  get domCoverage() {
    return this.rootRuntime.domCoverage;
  }

  get connected() {
    return this.rootRuntime.connected;
  }

  get lastActive() {
    return this.rootRuntime.lastActive;
  }

  get editor() {
    return this.editorValue;
  }

  get readOnly() {
    return this.readOnlyValue;
  }

  get rootElement() {
    return this.rootRef.current;
  }

  private disposeDecorationMutationBatcher: (() => void) | null = null;

  setDecorationStore(store: PliteDecorationStore | null) {
    if (this.decorationStoreValue === store) return;
    this.disposeDecorationMutationBatcher?.();
    this.disposeDecorationMutationBatcher = null;
    this.decorationStoreValue = store;
    if (store?.registerMutationBatcher) {
      this.disposeDecorationMutationBatcher = store.registerMutationBatcher(
        (run) => {
          if (!this.connected || !this.rootElement) {
            run();
            return;
          }
          this.runOwnedDOMMutation('scheduler', run);
        }
      );
    }
  }

  getAtomicIntervals(): readonly ResolvedAtomicInterval[] {
    return this.decorationStoreValue?.getAtomicIntervals() ?? [];
  }

  getBlockFolds(): readonly ResolvedBlockFold[] {
    return this.decorationStoreValue?.getBlockFolds() ?? [];
  }

  hasReplacedRange(range: Range): boolean {
    return this.decorationStoreValue?.hasReplacedRange(range) ?? false;
  }

  expandAtomicCutRange(range: Range): Range {
    return expandAtomicRangeForEdit(range, this.getAtomicIntervals());
  }

  focusNodeSelectionElement() {
    const element = this.nodeSelectionFocus?.current;
    const editor = this.editorValue;

    if (!element?.isConnected || !readNodeSelectionFocus(editor)) return false;

    const before = focusedElementOnPage(element);
    const superseded = watchFocusSuperseded(editor, element);
    const receipt = getPlacementGeneration(editor);
    let receivedFocus = false;
    const onFocus = () => {
      receivedFocus = true;
    };

    element.addEventListener('focus', onFocus, true);
    try {
      element.focus({ preventScroll: true });
    } finally {
      element.removeEventListener('focus', onFocus, true);
    }

    const after = focusedElementOnPage(element);

    if (superseded() || placedSince(editor, receipt)) return true;
    if (!isElementFocused(element)) return receivedFocus || after !== before;

    const target = readNodeSelectionFocus(editor);

    if (!target) return true;

    const root = this.rootElement;

    // Chrome and Firefox keep the editable's caret after focus leaves it.
    if (root) {
      const { state } = this.inputController;

      exportEditableDOMSelection(state, root, null, {
        editor,
        onExport: (version) =>
          this.domPhaseScheduler.schedule(
            'selection-repair',
            'clear-node-selection-focus-update',
            () => {
              endEditableSelectionUpdate(state, version);
            },
            { timing: 'timeout' }
          ),
      });
    }
    if (target.parked) setShownSelectionAsView(editor, target.parked);

    return true;
  }

  get state() {
    return this.inputController.state;
  }

  get isAndroidHost() {
    return this.rootRuntime.isAndroidHost;
  }

  get isAppleHost() {
    return this.rootRuntime.isAppleHost;
  }

  get isGeckoHost() {
    return this.rootRuntime.isGeckoHost;
  }

  get isWebKitHost() {
    return this.rootRuntime.isWebKitHost;
  }

  get supportsBeforeInput() {
    return this.rootRuntime.supportsBeforeInput;
  }

  claimAutoFocus() {
    if (this.didAutoFocus) return false;

    this.didAutoFocus = true;

    return true;
  }

  hasHostQuirk(quirk: Parameters<DOMRootRuntime['hasHostQuirk']>[0]) {
    return this.rootRuntime.hasHostQuirk(quirk);
  }

  readonly subscribeHostFacts = (listener: () => void) =>
    this.rootRuntime.subscribeHostFacts(listener);

  domIntegrityDiagnostics() {
    return this.rootRuntime.diagnostics();
  }

  readonly isViewportBackedSelection = (selection: Range | null) =>
    isEditableDOMSelectionPartial({
      viewportRuntime: this.viewportRuntimeValue,
      editor: this.editorValue,
      selection,
    });

  readonly onUserInput = () => {
    this.clearVerticalGoal();
    if (this.receivedUserInput.current) return;

    const targetWindow =
      this.rootRef.current?.ownerDocument.defaultView ?? null;

    this.cancelUserInputFrame();
    this.receivedUserInput.current = true;
    if (!targetWindow) {
      this.receivedUserInput.current = false;
      return;
    }

    this.cancelUserInputFrameTask = this.domPhaseScheduler.schedule(
      'model',
      'clear-user-input-frame',
      () => {
        this.receivedUserInput.current = false;
        this.cancelUserInputFrameTask = null;
      },
      { timing: 'animation-frame' }
    );
  };

  clearModelSelectionDOMPreference() {
    const preference = this.modelSelectionDOMPreference;

    this.modelSelectionDOMPreference = null;
    preference?.cancelDelete?.();
  }

  readModelSelectionDOMPreference({
    editorElement,
    selection,
  }: {
    editorElement: HTMLElement;
    selection: Range;
  }): DOMRange | null {
    const preference = this.modelSelectionDOMPreference;

    if (!preference) return null;

    if (
      preference.expiresAt < getTimestamp() ||
      !RangeApi.equals(preference.selection, selection)
    ) {
      this.clearModelSelectionDOMPreference();
      return null;
    }

    if (
      !preference.anchor.node.isConnected ||
      !containsShadowAware(editorElement, preference.anchor.node) ||
      !preference.focus.node.isConnected ||
      !containsShadowAware(editorElement, preference.focus.node)
    ) {
      this.clearModelSelectionDOMPreference();
      return null;
    }

    try {
      const domRange = editorElement.ownerDocument.createRange();
      const [start, end] = RangeApi.isBackward(selection)
        ? [preference.focus, preference.anchor]
        : [preference.anchor, preference.focus];

      domRange.setStart(start.node, start.offset);
      domRange.setEnd(end.node, end.offset);
      this.scheduleModelSelectionDOMPreferenceDelete(preference, 0);

      return domRange;
    } catch {
      this.clearModelSelectionDOMPreference();
      return null;
    }
  }

  writeCollapsedModelSelectionDOMPreference(
    selection: Range,
    point: ModelSelectionDOMPoint | null
  ) {
    if (!point || !RangeApi.isCollapsed(selection)) {
      this.clearModelSelectionDOMPreference();
      return;
    }
    this.writeModelSelectionDOMPreference(selection, point, point);
  }

  writeModelSelectionDOMPreference(
    selection: Range,
    anchor: ModelSelectionDOMPoint,
    focus: ModelSelectionDOMPoint
  ) {
    this.clearModelSelectionDOMPreference();

    const preference: ModelSelectionDOMPreference = {
      anchor,
      cancelDelete: null,
      expiresAt: getTimestamp() + MODEL_SELECTION_DOM_PREFERENCE_TTL_MS,
      focus,
      selection,
    };

    this.modelSelectionDOMPreference = preference;
    this.scheduleModelSelectionDOMPreferenceDelete(
      preference,
      MODEL_SELECTION_DOM_PREFERENCE_TTL_MS
    );
  }

  subscribeCompositionEnd(listener: () => void) {
    this.compositionEndListeners.add(listener);

    return () => {
      this.compositionEndListeners.delete(listener);
    };
  }

  readonly setComposing = (nextValue: boolean) => {
    setEditableComposingState({
      editor: this.editorValue,
      inputController: this.inputController,
      nextValue,
      preserveEditorComposing: !nextValue && hasSiblingCompositionOwner(this),
      setIsComposing: this.onComposingChange,
    });
    if (!nextValue && this.compositionEndListeners.size > 0) {
      for (const listener of [...this.compositionEndListeners]) {
        listener();
      }
    }
  };

  releaseDeferredCompositionLease() {
    const writes = this.compositionLease.releaseDeferredHosts();

    if (writes.length === 0) return;

    for (const [node, write] of writes) {
      this.pendingDeferredCompositionWrites.set(node, write);
    }

    this.domPhaseScheduler.schedule(
      'dom-write',
      'composition-deferred-dom-write',
      () => {
        if (this.pendingDeferredCompositionWrites.size === 0) return;
        const ready: Array<() => void> = [];

        for (const [node, write] of this.pendingDeferredCompositionWrites) {
          this.pendingDeferredCompositionWrites.delete(node);
          if (
            !this.compositionLease.queue(node, write, {
              preserveExisting: true,
            })
          ) {
            ready.push(write);
          }
        }
        if (ready.length > 0) {
          this.claimReactCommit();
          runAllRuntimeSteps(ready);
        }
      },
      { key: 'composition-deferred-dom-write' }
    );
  }

  finishAndroidComposition(reason: AndroidCompositionEndReason) {
    finishAndroidComposition({
      editor: this.editorValue,
      inputController: this.inputController,
      reason,
      setComposing: this.setComposing,
    });
  }

  shouldDeferCompositionSelectionExport() {
    const epoch = this.inputController.domInputRuntime.compositionEpoch;
    const anchors = Array.isArray(epoch?.anchor)
      ? epoch.anchor
      : [epoch?.anchor];

    return !!(
      this.state.isComposing &&
      anchors.some(
        (anchor) =>
          isDOMNode(anchor) &&
          !!this.rootElement &&
          containsShadowAware(this.rootElement, anchor)
      ) &&
      epoch?.phase !== 'committing'
    );
  }

  isCompositionDOMNodeProtected(node: globalThis.Node) {
    return this.compositionLease.defersWrite(node);
  }

  hasPendingInputWork() {
    const { pendingCompositionEnd } = this.state;

    return (
      this.state.isComposing ||
      (pendingCompositionEnd !== null &&
        pendingCompositionEnd.ownership !== 'settled') ||
      this.compositionLease.held ||
      this.compositionLease.hasPendingWrites ||
      this.pendingDeferredCompositionWrites.size > 0 ||
      !!this.androidInputManagerRef.current?.hasPendingAction()
    );
  }

  deferCompositionDOMWrite(node: globalThis.Node, write: () => void) {
    return this.compositionLease.queue(node, write);
  }

  readonly setExplicitViewportBackedSelection = (nextValue: boolean) => {
    this.onViewportBackedSelectionChange(nextValue);
  };

  readonly clearVerticalGoal = () => {
    this.writeVerticalGoal(null, null);
  };

  readonly readVerticalGoalX = (focus: Point) => {
    if (
      this.verticalGoalX === null ||
      !this.verticalGoalFocus ||
      !PointApi.equals(this.verticalGoalFocus, focus)
    ) {
      this.clearVerticalGoal();

      return null;
    }

    return this.verticalGoalX;
  };

  readonly setVerticalGoalX = (x: number, focus: Point) => {
    this.writeVerticalGoal(x, {
      ...focus,
      path: [...focus.path],
    });
  };

  connect() {
    if (this.androidBridge) {
      this.onDOMSelectionChange = this.androidBridge.onDOMSelectionChange;
      this.scheduleOnDOMSelectionChange =
        this.androidBridge.scheduleOnDOMSelectionChange;
    }
    this.connectVerticalGoalOwner();
    try {
      this.rootRuntime.connect();
    } catch (error) {
      this.disconnectVerticalGoalOwner();
      throw error;
    }
    this.isSchedulerConnected = true;
    this.disposeAndroidHostFacts = this.subscribeHostFacts(() => {
      this.syncAndroidEngine();
    });
    this.syncAndroidEngine();

    return () => {
      this.destroy();
    };
  }

  destroy() {
    this.isSchedulerConnected = false;
    this.disposeAndroidHostFacts?.();
    this.disposeAndroidHostFacts = null;
    this.imperativeRootCommitHandler = null;
    this.disposeDecorationMutationBatcher?.();
    this.disposeDecorationMutationBatcher = null;
    supersedeEditableFocusRequests(this.editorValue);
    try {
      this.teardownAndroidEngine();
    } finally {
      this.rootRuntime.destroy();
    }
  }

  private syncAndroidEngine() {
    if (
      !this.isSchedulerConnected ||
      !this.isAndroidHost ||
      !this.androidBridge
    ) {
      this.teardownAndroidEngine();
      return;
    }

    if (this.androidEngineActive) {
      return;
    }

    const bridge = this.androidBridge;
    const manager = createAndroidInputManager({
      dispatchUndo: () => {
        const coordinated = dispatchEditableCoordinatedHistory({
          direction: 'undo',
          editor: this.editorValue,
          readOnly: this.readOnly,
          runtime: this,
        });

        if (coordinated !== 'unmanaged') {
          return;
        }

        this.dispatchHistory('undo');
      },
      editor: this.editorValue,
      forceRender: () => this.androidBridge?.forceRender?.(),
      inputController: this.inputController,
      onDOMSelectionChange: bridge.onDOMSelectionChange,
      rebuildLine: (lineKey) => this.androidBridge?.rebuildLine(lineKey),
      receivedUserInput: this.receivedUserInput,
      runPaste: this.runPaste,
      scheduleOnDOMSelectionChange: bridge.scheduleOnDOMSelectionChange,
      scheduleTask: this.domPhaseScheduler.schedule,
    });

    this.androidEngineActive = true;
    this.androidInputManagerRef.current = manager;
    this.stopAndroidCommits = this.editorValue.subscribeCommit(
      manager.handleCommit
    );
    setAndroidCompositionLineRebuild(
      this.inputController,
      (lineKey) => this.androidBridge?.rebuildLine(lineKey),
      (callback) => this.runOwnedDOMMutation('composition', callback)
    );
    queueMicrotask(() => {
      if (this.androidInputManagerRef.current === manager) {
        manager.flush();
      }
    });
  }

  private teardownAndroidEngine() {
    if (!this.androidEngineActive) return;

    const manager = this.androidInputManagerRef.current ?? null;
    const stopCommits = this.stopAndroidCommits;

    this.androidEngineActive = false;
    this.stopAndroidCommits = null;

    try {
      this.finishAndroidComposition('teardown');
    } finally {
      setAndroidCompositionLineRebuild(this.inputController, null);
      try {
        manager?.prepareDOMTeardown();
      } finally {
        stopCommits?.();
        if (this.androidInputManagerRef.current === manager) {
          this.androidInputManagerRef.current = null;
        }
      }
    }
  }

  hasMountedUnretainedDecorationNodeKey(nodeKeys: readonly NodeKey[]) {
    return hasMountedUnretainedPliteNodeKey(
      this.editorValue,
      nodeKeys,
      this.rootElement,
      (nodeKey) => this.externalText.retains(nodeKey)
    );
  }

  registerImperativeRootCommitHandler(
    handler: (commit: EditorCommit) => boolean
  ) {
    this.imperativeRootCommitHandler = handler;

    return () => {
      if (this.imperativeRootCommitHandler === handler) {
        this.imperativeRootCommitHandler = null;
      }
    };
  }

  tryImperativeRootCommit(commit: EditorCommit): boolean {
    if (!this.interactive) {
      this.ensureInteractive();
    }
    const handler = this.imperativeRootCommitHandler;

    return handler ? handler(commit) : false;
  }

  requiresReactCommit(commit: EditorCommit) {
    const textNodeKeys = commit.changed.nodeKeysAll('text');

    return !(
      textNodeKeys.length > 0 &&
      textNodeKeys.every(
        (nodeKey) =>
          this.externalText.retains(nodeKey) ||
          isPliteNodeFlowRootBound(this.editorValue, nodeKey, this.rootElement)
      ) &&
      !commit.changed.hasAny('structure') &&
      !commit.changed.hasAny('properties') &&
      !commit.changed.hasAny('root-order') &&
      !commit.changed.hasAny('replace') &&
      !commit.changed.hasAny('marks') &&
      !commit.changed.hasAny('state') &&
      !commit.changed.hasAny('configuration')
    );
  }

  installDisposable(key: string, dispose: () => void) {
    return this.rootRuntime.installDisposable(key, dispose);
  }

  prepareReactCommit(activeOnly = false): boolean {
    this.restorePrunedLineBeforeUnbind();
    this.importUnreadPressCaret();

    return this.rootRuntime.prepareHostCommit(activeOnly);
  }

  // React must not remove a line WebKit already removed, so the integrity
  // observer puts it back before the line's binding goes.
  readonly restorePrunedLineBeforeUnbind = () => {
    if (this.compositionLease.held) {
      this.rootRuntime.domIntegrityObserver.restorePrunedCompositionLine();
    }
  };

  readonly importUnreadPressBeforeUnmount = (node: Node | null) => {
    if (!node && this.importUnreadPressCaret()) {
      this.requestSelectionExportAfterDOMCommit();
    }
  };

  importUnreadPressCaret() {
    if (!this.unreadPressValue) return false;

    return importUnreadPressCaret({
      editor: this.editorValue,
      inputController: this.inputController,
      unreadPress: this.unreadPressValue,
    });
  }

  completeReactCommit(surfaceOnly = false) {
    if (!surfaceOnly) this.compositionLease.completeRender();
    this.rootRuntime.completeHostCommit();
    if (!surfaceOnly) clearDOMNodeMapDirty(this.editorValue);
  }

  prepareImperativeRootCommit() {
    this.importUnreadPressCaret();
    this.rootRuntime.prepareHostCommit();
  }

  completeImperativeRootCommit(handledWithoutReact = true) {
    this.rootRuntime.completeHostCommit();
    if (handledWithoutReact) {
      this.compositionLease.completeRender();
      clearDOMNodeMapDirty(this.editorValue);
    }
  }

  claimReactCommit() {
    this.restorePrunedLineBeforeUnbind();
    this.rootRuntime.claimHostCommit();
  }

  get externalMouseGestureActive() {
    return this.externalMouseGesture;
  }

  setExternalMouseGesture(active: boolean) {
    this.externalMouseGesture = active;
  }

  markOwnedPressGesture() {
    this.ownedPressClick = true;
    this.ownedPressMouseDown = true;
  }

  clearOwnedPressGesture() {
    this.ownedPressClick = false;
    this.ownedPressMouseDown = false;
  }

  takeOwnedPressClick() {
    const owned = this.ownedPressClick;

    this.ownedPressClick = false;
    return owned;
  }

  takeOwnedPressMouseDown() {
    const owned = this.ownedPressMouseDown;

    this.ownedPressMouseDown = false;
    return owned;
  }

  /**
   * Whether a focus belongs to a press in this Editable, whose own placement
   * wins over the view's activation.
   */
  get mousePressActive() {
    return this.cancelPressTask !== null || this.inEditableMouseUp;
  }

  /**
   * Chrome on Android focuses the editor at the long-press timeout, while the
   * touch is still down, with the word already selected and no mousedown, so
   * that focus belongs to the press.
   */
  get longPressSelected() {
    const root = this.rootElement;

    if (!this.inputController.state.nonMousePress || !root) return false;
    const selection = getSelection(root.getRootNode() as Document | ShadowRoot);
    const { anchorNode, focusNode, isCollapsed } =
      readEditableDOMSelectionEndpoints(root, selection);

    return (
      !!selection &&
      !isCollapsed &&
      containsShadowAware(root, anchorNode) &&
      containsShadowAware(root, focusNode)
    );
  }

  /**
   * The browser's focus and selection for a press land within one task of its
   * mousedown, so the press window closes at the next zero-delay timeout.
   */
  beginMousePress() {
    supersedeEditableFocusRequests(this.editorValue);
    this.cancelPressTask?.();

    const cancel = this.domPhaseScheduler.schedule(
      'model',
      'mouse-press-window',
      () => {
        this.cancelPressTask = null;
      },
      { timing: 'timeout' }
    );

    this.cancelPressTask = () => {
      cancel();
      this.cancelPressTask = null;
    };
  }

  beginCaretKey() {
    supersedeEditableFocusRequests(this.editorValue);
    this.selectionClaimsValue?.openKeyGesture();
  }

  duringEditableMouseUp(handler: () => void) {
    this.inEditableMouseUp = true;
    try {
      handler();
    } finally {
      this.inEditableMouseUp = false;
    }
  }

  requestSelectionExportAfterDOMCommit() {
    clearEditableUserGesture(this.inputController);
    this.selectionExportAfterDOMCommitReceipt = getPlacementGeneration(
      this.editorValue
    );
    if (!this.isSchedulerConnected) {
      return;
    }
    const isDeferredWriteReady = () =>
      getDeferredSelectionWriteStatus({
        editable: this.rootElement,
        editor: this.editorValue,
        holdOn: 'gesture',
        inputController: this.inputController,
        receipt: this.selectionExportAfterDOMCommitReceipt,
      }) === 'ready';
    if (!this.cancelSelectionExportMicrotask) {
      this.cancelSelectionExportMicrotask = this.domPhaseScheduler.schedule(
        'selection-repair',
        'node-bind-selection-export-microtask',
        () => {
          this.cancelSelectionExportMicrotask = null;
          if (!isDeferredWriteReady()) return;
          this.cancelSelectionExportFrameTask?.();
          this.cancelSelectionExportFrameTask = null;
          const outcome = this.selectionExportAfterDOMCommitHandler();

          if (outcome === false) return;

          const rootTree = this.rootElement?.getRootNode() as
            | Document
            | ShadowRoot
            | undefined;
          const needsFrameFollowUp =
            outcome !== 'exported' ||
            this.isAndroidHost ||
            (rootTree !== undefined &&
              hasDOMHostQuirk(rootTree, 'unrendered-caret-needs-rewrite'));

          if (!needsFrameFollowUp) return;

          this.cancelSelectionExportFrameTask = this.domPhaseScheduler.schedule(
            'selection-repair',
            'node-bind-selection-export-frame',
            () => {
              this.cancelSelectionExportFrameTask = null;
              if (!isDeferredWriteReady()) return;
              this.selectionExportAfterDOMCommitHandler();
            },
            {
              key: 'node-bind-selection-export-frame',
              timing: 'animation-frame',
            }
          );
        },
        {
          key: 'node-bind-selection-export-microtask',
          timing: 'microtask',
        }
      );
    }
  }

  runOwnedDOMMutation<T>(
    owner: DOMIntegrityMutationOwner,
    callback: () => T
  ): T {
    if (this.rootRuntime.isRunningOwnedDOMMutation(owner)) {
      return callback();
    }
    const imported = this.importUnreadPressCaret();
    const result = this.rootRuntime.runOwnedDOMMutation(owner, callback);

    if (imported) this.requestSelectionExportAfterDOMCommit();

    return result;
  }

  runUnobservedDOMMutation<T>(callback: () => T): T {
    return this.rootRuntime.runUnobservedDOMMutation(callback);
  }

  hasForeignComposing(): boolean {
    return hasComposingForeignSurfaceForRoot(this.rootRef.current);
  }

  private readonly domSelectionChangeListeners = new Set<() => void>();

  subscribeDOMSelectionChange(listener: () => void) {
    this.domSelectionChangeListeners.add(listener);

    return () => {
      this.domSelectionChangeListeners.delete(listener);
    };
  }

  private readonly rootChangeListeners = new Set<
    (node: HTMLDivElement | null) => void
  >();

  subscribeRootChange(listener: (node: HTMLDivElement | null) => void) {
    this.rootChangeListeners.add(listener);

    return () => {
      this.rootChangeListeners.delete(listener);
    };
  }

  clearLatestElementIfMatches(element: HTMLElement | null) {
    if (element && this.inputController.state.latestElement === element) {
      this.inputController.state.latestElement = null;
    }
  }

  setRoot(node: HTMLDivElement | null) {
    const previous = this.rootRef.current;
    const preserveInteractive = Boolean(previous && node && this.interactive);

    this.rootRuntime.setRoot(node);
    if (
      preserveInteractive &&
      !this.interactive &&
      this.rootRef.current === node
    ) {
      this.ensureInteractive();
    }
    if (this.rootRef.current !== previous) {
      this.externalText.onRootChange();
      for (const listener of this.rootChangeListeners) {
        listener(this.rootRef.current);
      }
    }
  }

  publishDOMRepairQueue(queue: DOMRepairQueue) {
    this.domRepairQueueRef.current = queue;
  }

  updateDOMIntegrityRepairHandler(
    handler: (evidence: DOMIntegrityRepairEvidence) => void
  ) {
    this.integrityRepairHandler = handler;
  }

  bindHostHandlers(
    handlers: Partial<{
      androidBridge: EditableAndroidEngineBridge;
      historySettle: () => void;
      onDOMBeforeInput: (event: InputEvent) => void;
      onDOMInput: (event: Event) => void;
      providerHistoryFocus: ((replay: EditableHistoryReplay) => void) | null;
      reenterCompositionLine: () => void;
      scrollSelectionIntoView: (
        editor: ReactRuntimeEditor,
        domRange: DOMRange
      ) => void;
      selectionExport: (options?: DOMRootSelectionExportOptions) => boolean;
      selectionExportAfterDOMCommit: () =>
        | 'exported'
        | 'retry'
        | boolean
        | void;
    }>
  ) {
    if (handlers.androidBridge) {
      this.androidBridge = handlers.androidBridge;
      this.onDOMSelectionChange = handlers.androidBridge.onDOMSelectionChange;
      this.scheduleOnDOMSelectionChange =
        handlers.androidBridge.scheduleOnDOMSelectionChange;
      if (this.isSchedulerConnected && !this.androidEngineActive) {
        this.syncAndroidEngine();
      }
    }
    if (handlers.historySettle) {
      this.historySettleHandler = handlers.historySettle;
    }
    if (handlers.onDOMBeforeInput) {
      this.nativeInputHandlers.beforeInput = handlers.onDOMBeforeInput;
    }
    if (handlers.onDOMInput) {
      this.nativeInputHandlers.input = handlers.onDOMInput;
    }
    if (handlers.providerHistoryFocus !== undefined) {
      this.providerHistoryFocus = handlers.providerHistoryFocus;
    }
    if (handlers.reenterCompositionLine) {
      this.nativeInputHandlers.reenterCompositionLine =
        handlers.reenterCompositionLine;
    }
    if (handlers.scrollSelectionIntoView) {
      this.scrollSelectionIntoViewHandler = handlers.scrollSelectionIntoView;
    }
    if (handlers.selectionExport) {
      this.selectionExportHandler = handlers.selectionExport;
    }
    if (handlers.selectionExportAfterDOMCommit) {
      this.selectionExportAfterDOMCommitHandler =
        handlers.selectionExportAfterDOMCommit;
    }
  }

  scrollSelectionIntoView(domRange: DOMRange): boolean {
    if (!this.connected || !this.scrollSelectionIntoViewHandler) return false;

    this.scrollSelectionIntoViewHandler(this.editorValue, domRange);
    return true;
  }

  get isHistoryReplayInFlight() {
    return isHistoryReplayInFlight(this.editorValue);
  }

  get presentation() {
    return this.historyScope?.presentation ?? null;
  }

  resolveRootRuntime(targetRoot: RootKey): EditableDOMRuntime | null {
    if (!this.connected) return null;

    const currentRoot = toInternalRoot(
      this.editorValue.read((state) => state.view.root())
    );

    if (
      currentRoot === targetRoot &&
      !this.readOnly &&
      !this.editorValue.read.view.isReadOnly() &&
      !!this.rootElement &&
      isRuntimeShown(this.rootElement) &&
      focusedElementOnPage(this.rootElement) === this.rootElement
    ) {
      return this;
    }

    const scope = this.historyScope;

    if (scope) {
      const pickShownRuntime = (
        view: ReactRuntimeEditor | null | undefined
      ) => {
        if (!view || view.read.view.isReadOnly()) return null;

        return (
          getMountedEditableDOMRuntimes(view).find(
            (item) =>
              Object.is(item.editor, view) &&
              item.connected &&
              !item.readOnly &&
              !!item.rootElement &&
              isRuntimeShown(item.rootElement)
          ) ?? null
        );
      };
      const candidate = readRootContentTarget(
        scope.owner,
        scope.presentation,
        targetRoot
      )?.view as ReactRuntimeEditor | undefined;
      const latest = readLatestShownWritableRootView(
        scope.owner,
        scope.presentation,
        targetRoot
      ) as ReactRuntimeEditor | null;
      const shown =
        pickShownRuntime(candidate) ??
        pickShownRuntime(latest) ??
        getMountedEditableDOMRuntimes(scope.owner as ReactRuntimeEditor).find(
          (item) =>
            item.connected &&
            !item.readOnly &&
            !item.editor.read.view.isReadOnly() &&
            (!item.presentation || item.presentation === scope.presentation) &&
            toInternalRoot(item.editor.read((state) => state.view.root())) ===
              targetRoot &&
            !!item.rootElement &&
            isRuntimeShown(item.rootElement)
        ) ??
        null;

      if (shown) return shown;

      const fallbackView =
        (candidate && !candidate.read.view.isReadOnly() ? candidate : null) ??
        latest;
      const fallback = fallbackView
        ? (getMountedEditableDOMRuntimes(fallbackView).find(
            (item) =>
              Object.is(item.editor, fallbackView) &&
              item.connected &&
              !item.readOnly
          ) ?? null)
        : null;

      if (fallback) return fallback;
    }

    return !this.readOnly &&
      !this.editorValue.read.view.isReadOnly() &&
      !!this.rootElement &&
      isRuntimeShown(this.rootElement)
      ? this
      : null;
  }

  focusTarget(): boolean {
    if (!this.connected) return false;

    const root = this.rootElement;

    if (!root) return false;

    const before = focusedElementOnPage(root);
    const owner = getEditorRuntimeOwner(this.editorValue);
    const version = getMutationVersion(owner);

    if (this.focusNodeSelectionElement()) {
      const nodeElement = this.nodeSelectionFocus?.current;

      if (nodeElement && isElementFocused(nodeElement)) {
        markRootViewUsed(this.editorValue);
      }
      return true;
    }

    const preserveExpandedViewSelection =
      hasExpandedViewSelection(this.editorValue) &&
      !shouldForceRenderAfterModelOwnedHistory(this.editorValue);

    if (!preserveExpandedViewSelection) {
      if (this.externalText.focusSelection({ force: true })) {
        markRootViewUsed(this.editorValue);
        return true;
      }
      if (focusedElementOnPage(root) !== before) {
        return true;
      }
    }

    let receivedFocus = false;

    if (before !== root) {
      const onFocus = () => {
        receivedFocus = true;
      };

      root.addEventListener('focus', onFocus, true);
      try {
        focusEditableElement(this.editorValue, root);
      } finally {
        root.removeEventListener('focus', onFocus, true);
      }
    }

    const focused = focusedElementOnPage(root);

    if (focused !== root) {
      return receivedFocus || focused !== before;
    }

    markRootViewUsed(this.editorValue);

    if (getMutationVersion(owner) !== version) {
      return true;
    }
    if (
      !preserveExpandedViewSelection &&
      this.externalText.focusSelection({ force: true })
    ) {
      return true;
    }
    if (!preserveExpandedViewSelection && focusedElementOnPage(root) !== root) {
      return true;
    }

    if (!preserveExpandedViewSelection) {
      this.requestSelectionExportAfterDOMCommit();
    }

    return true;
  }

  settleInput(): boolean {
    const root = this.rootElement;

    const { pendingCompositionEnd } = this.state;

    if (!this.connected || !root) return false;
    // Unlike a desktop IME, an Android run can be ended from script: it
    // commits the composed text and settles like the manager's pending input.
    this.finishAndroidComposition('settle');
    if (this.state.isComposing && !pendingCompositionEnd) return false;

    if (pendingCompositionEnd?.ownership === 'editor') {
      pendingCompositionEnd.flush();
    } else {
      pendingCompositionEnd?.cancel();
    }
    this.state.pendingCompositionEnd?.cancel();
    this.state.pendingCompositionEnd = null;
    this.androidInputManagerRef.current?.flush();
    this.historySettleHandler();

    return (
      this.connected && this.rootElement === root && !this.state.isComposing
    );
  }

  private async replayHistory(
    direction: 'redo' | 'undo',
    focusPolicy: EditorHistoryFocusPolicy,
    rootCheck: HistoryRootCheck,
    origin: HistoryReplayOrigin,
    replayOptions?: HistoryReplayOptions,
    onStarted?: (handled: boolean) => void,
    singleStep = false,
    startOnHiddenRoot = false
  ): Promise<EditableHistoryReplayResult> {
    if (singleStep && this.readOnlyValue) {
      onStarted?.(false);

      return Object.freeze({ reason: 'read-only', status: 'blocked' });
    }

    const preflight = checkHistoryPreflight(this, singleStep);

    if (!preflight.ok) {
      onStarted?.(false);

      if (preflight.reason === 'read-only') {
        return Object.freeze({ reason: 'read-only', status: 'blocked' });
      }

      return {
        reason: preflight.reason,
        status: 'unavailable',
      };
    }
    const { root } = preflight;
    const focusedView = getFocusedViewRuntime(this, root);
    const replaysFocusedView =
      origin === 'view' &&
      focusPolicy === 'restore-root' &&
      getEditorRuntimeOwner(focusedView.editorValue) ===
        getEditorRuntimeOwner(this.editorValue);
    const replayEditor = replaysFocusedView
      ? focusedView.editorValue
      : this.editorValue;
    const { history } = replayEditor.api as { history?: HistoryApi };

    if (!history) {
      onStarted?.(false);

      return { reason: 'not-installed', status: 'unavailable' };
    }

    const owner = getEditorRuntimeOwner(this.editorValue);
    const runReplay = () => {
      const gate =
        rootCheck === 'check' && this.historyScope
          ? readHistoryGate(
              this.historyScope,
              direction,
              this.editorValue,
              replayOptions
            )
          : null;

      if (gate?.status === 'refused') {
        return {
          kind: 'unavailable' as const,
          outcome: {
            reason: gate.reason,
            root: toPublicRootOption(gate.root),
            status: 'unavailable' as const,
          },
        };
      }

      const run = () => {
        const invoke = () =>
          replayOptions
            ? history[direction](replayOptions)
            : history[direction]();

        return singleStep
          ? withSingleStepHistoryReplay(replayEditor, invoke)
          : invoke();
      };
      const replayed =
        focusPolicy === 'preserve'
          ? withUpdateTagContext(
              owner,
              PLITE_REACT_PRESERVE_SELECTION_TAGS,
              run
            )
          : run();

      return { kind: 'replayed' as const, replayed };
    };

    const finishWatch = watchReplay(this.editorValue, root.ownerDocument);
    let watched: ReturnType<typeof finishWatch>;
    let result: HistoryOutcome;

    enterActiveHistoryReplay(owner);

    try {
      const step =
        rootCheck === 'check' && this.historyScope
          ? withPreFlushedEditorHistorySession(
              replayEditor,
              direction,
              runReplay
            )
          : runReplay();

      if (step.kind === 'unavailable') {
        onStarted?.(
          Boolean(startOnHiddenRoot && step.outcome.reason === 'hidden')
        );
        finishWatch();
        return step.outcome;
      }

      const { replayed } = step;

      onStarted?.(
        replayed.status === 'applied' ||
          replayed.status === 'pending' ||
          replayed.status === 'busy' ||
          (replayed as { status: string }).status === 'skipped'
      );

      // A settled result also waits one microtask, so focus repair has one timing for every replay.
      result = await (replayed.status === 'pending'
        ? replayed.settled
        : Promise.resolve(replayed));
    } finally {
      releaseActiveHistoryReplay(owner);
      watched = finishWatch();
    }

    if (result.status !== 'applied') return result;

    this.finishAppliedHistoryReplay(
      direction,
      focusPolicy,
      origin,
      root,
      replayEditor,
      focusedView,
      watched,
      result
    );
    return result;
  }

  private finishAppliedHistoryReplay(
    direction: 'redo' | 'undo',
    focusPolicy: EditorHistoryFocusPolicy,
    origin: HistoryReplayOrigin,
    root: HTMLDivElement,
    replayEditor: ReactRuntimeEditor,
    focusedView: EditableDOMRuntime,
    watched: ReturnType<ReturnType<typeof watchReplay>>,
    result: HistoryOutcome | HistoryResult
  ) {
    const receipt = readEditorHistoryReplayReceipt(result);

    if (!receipt || watched.interrupted(receipt)) return;

    const shown = this.connected && this.rootElement === root;

    if (shown) {
      observeHistoryReplay(this.editorValue, direction, () => {
        const candidateUndoRange =
          direction === 'undo' && replayEditor === this.editorValue
            ? readHistoryStepUndoRange(receipt.group, replayEditor)
            : null;
        const undoRange =
          candidateUndoRange &&
          doesUndoRangeReachView(candidateUndoRange, replayEditor, root)
            ? candidateUndoRange
            : null;

        writePliteViewSelection(this.editorValue, undoRange, {
          placedAt: watched.placedAt,
        });
      });
    }

    const viewport = this.viewportRuntime;
    const restored = readRuntimeSelectionRange(this.editorValue);
    const restoredOutsideMountedBlocks =
      shown &&
      viewport &&
      restored &&
      RangeApi.isExpanded(restored) &&
      isSelectionViewportBacked(
        restored,
        viewport.mountedTopLevelNodeKeys,
        viewport.mountedTopLevelRanges ?? null
      );

    if (restoredOutsideMountedBlocks) {
      observeHistoryReplay(this.editorValue, direction, () =>
        viewport.scrollToPath?.(RangeApi.start(restored).path, 'auto')
      );
    }

    const replay: EditableHistoryReplay = {
      changes: watched.changes(receipt),
      commit: watched.commit(receipt),
      direction,
      focusPolicy,
      focusedView,
      origin,
      receipt,
      runtime: this,
    };

    observeHistoryReplay(this.editorValue, direction, () => {
      if (this.providerHistoryFocus) {
        this.providerHistoryFocus(replay);
      } else if (focusPolicy === 'restore-root') {
        const externalHolder =
          origin === 'control' ? findFocusedExternalTextRuntime(replay) : null;

        if (externalHolder) {
          externalHolder.externalText.focusSelection({ allowFocus: false });
        } else {
          this.focusTarget();
        }
      }
    });
  }

  dispatchHistory(
    direction: 'redo' | 'undo',
    focusPolicy: EditorHistoryFocusPolicy = 'restore-root',
    onOutcome?: (result: EditableHistoryReplayResult) => void,
    rootCheck: HistoryRootCheck = 'check',
    origin: HistoryReplayOrigin = 'view',
    replayOptions?: HistoryReplayOptions
  ): boolean {
    const deliver = (result: EditableHistoryReplayResult) => {
      observeHistoryReplay(this.editorValue, direction, () =>
        this.historyReplayHandler({ direction, result })
      );
      observeHistoryReplay(this.editorValue, direction, () =>
        onOutcome?.(result)
      );
    };
    let handled = false;

    void this.replayHistory(
      direction,
      focusPolicy,
      rootCheck,
      origin,
      replayOptions,
      (started) => {
        handled = started;
      }
    ).then(deliver, (error: unknown) => {
      reportHistoryReplayError(this.editorValue, direction, 'replay', error);
      deliver({ status: 'failed' });
    });

    return handled;
  }

  dispatchHistoryForCoordinator(
    direction: 'redo' | 'undo',
    focusPolicy: EditorHistoryFocusPolicy = 'restore-root',
    origin: HistoryReplayOrigin = 'control',
    replayOptions?: HistoryReplayOptions,
    onStarted?: (handled: boolean) => void,
    singleStep = true,
    startOnHiddenRoot = false
  ): Promise<MountedEditorHistoryOutcome> {
    const deliver = (result: EditableHistoryReplayResult) => {
      if ((result as { status: string }).status !== 'skipped') {
        observeHistoryReplay(this.editorValue, direction, () =>
          this.historyReplayHandler({ direction, result })
        );
      }

      return result as MountedEditorHistoryOutcome;
    };

    return this.replayHistory(
      direction,
      focusPolicy,
      'check',
      origin,
      replayOptions,
      onStarted,
      singleStep,
      startOnHiddenRoot
    ).then(deliver, (error: unknown) => {
      reportHistoryReplayError(this.editorValue, direction, 'replay', error);
      const failed: EditableHistoryReplayResult = { status: 'failed' };

      observeHistoryReplay(this.editorValue, direction, () =>
        this.historyReplayHandler({ direction, result: failed })
      );

      return failed;
    });
  }

  dispatchRevert(
    target: HistoryRevertTarget,
    revertOptions?: HistoryRevertOptions,
    focusPolicy: EditorHistoryFocusPolicy = 'restore-root',
    origin: HistoryReplayOrigin = 'control'
  ): HistoryResult {
    const preflight = checkHistoryPreflight(this, true);

    if (!preflight.ok) {
      return Object.freeze({ reason: preflight.reason, status: 'blocked' });
    }
    const { root } = preflight;
    const { history } = this.editorValue.api as { history?: HistoryApi };

    if (!history) {
      return Object.freeze({ reason: 'not-installed', status: 'blocked' });
    }

    const owner = getEditorRuntimeOwner(this.editorValue);
    const focusedView = getFocusedViewRuntime(this, root);
    const run = () => history.revert(target, revertOptions);
    const finishWatch = watchReplay(this.editorValue, root.ownerDocument);
    let watched: ReturnType<typeof finishWatch>;
    let result: HistoryResult;

    enterActiveHistoryReplay(owner);

    try {
      result =
        focusPolicy === 'preserve'
          ? withUpdateTagContext(
              owner,
              PLITE_REACT_PRESERVE_SELECTION_TAGS,
              run
            )
          : run();
    } finally {
      releaseActiveHistoryReplay(owner);
      watched = finishWatch();
    }

    if (result.status === 'applied') {
      this.finishAppliedHistoryReplay(
        'undo',
        focusPolicy,
        origin,
        root,
        this.editorValue,
        focusedView,
        watched,
        result
      );
    }
    if (result.status !== 'pending') {
      observeHistoryReplay(this.editorValue, 'undo', () =>
        this.historyReplayHandler({ direction: 'undo', result })
      );
    }

    return result;
  }

  /**
   * Run one user paste in this view. Its built-in insertion outcome reaches
   * this view's current `onPasteResult` once, and only while it is mounted.
   */
  readonly runPaste = <T>(paste: () => T): T =>
    observeDataTransferInsertion(
      this.editorValue,
      (inserted, diagnostics) => {
        if (!this.connected) return;

        this.pasteResultHandler(Object.freeze({ diagnostics, inserted }));
      },
      paste
    );

  readonly reportDrop = (outcome: TransferOutcome) => {
    if (this.connected) {
      this.dropResultHandler(Object.freeze({ kind: 'transfer', outcome }));
    }
  };

  readonly runDrop = <T>(drop: () => T): T =>
    observeDataTransferInsertion(
      this.editorValue,
      (inserted, diagnostics) => {
        if (!this.connected) return;

        this.dropResultHandler(
          Object.freeze({ diagnostics, inserted, kind: 'data' })
        );
      },
      drop
    );

  update(update: EditableDOMRuntimeUpdate) {
    const readOnlyChanged = this.readOnlyValue !== update.readOnly;
    this.viewportRuntimeValue = update.viewportRuntime;
    this.nodeSelectionFocus = update.nodeSelectionFocus;
    this.onComposingChange = update.onComposingChange;
    this.historyReplayHandler = update.onHistoryReplay;
    this.pasteResultHandler = update.onPasteResult;
    this.dropResultHandler = update.onDropResult;
    this.pointerSelectionEndHandler = update.onPointerSelectionEnd;
    if (!update.onPointerSelectionEnd) this.pressFenceValue?.cancel();
    this.onViewportBackedSelectionChange =
      update.onViewportBackedSelectionChange;
    if (update.providerHistoryFocus !== undefined) {
      this.providerHistoryFocus = update.providerHistoryFocus;
    }
    if (update.historyScope !== undefined) {
      this.historyScope = update.historyScope;
    }
    this.readOnlyValue = update.readOnly;
    if (readOnlyChanged) this.externalText.refreshAll();
  }

  cancelSelectionChangeHandlers() {
    this.onDOMSelectionChange?.cancel();
    this.scheduleOnDOMSelectionChange?.cancel();
    endSelectionImport(this.inputController);
  }

  prepareNativeShiftSelection(holdExport: boolean) {
    const { inputController } = this;

    this.cancelSelectionChangeHandlers();
    inputController.state.outsideFocusBoundarySettleUntil = 0;
    if (
      inputController.state.activeIntent === 'model-selection-move' ||
      inputController.state.activeIntent === 'native-selection-move'
    ) {
      inputController.state.activeIntent = null;
    }
    clearModelOwnedTextInputGuard(inputController);
    if (!holdExport) {
      return;
    }
    setEditableModelSelectionPreference({
      inputController,
      preferModelSelection: false,
      selectionSource: 'dom-current',
    });
    beginEditableNativeSelectionImport(inputController);
    transitionToNativeMove(inputController, this.editorValue);
    endHiddenAnchorPress(inputController);
    this.scheduleOnDOMSelectionChange?.();
  }

  get isInteractive() {
    return this.interactive;
  }

  onInteractive(setup: () => (() => void) | void): () => void {
    this.interactiveRegistrations.set(
      setup,
      this.interactive ? (setup() ?? null) : null
    );

    return () => {
      const cleanup = this.interactiveRegistrations.get(setup);

      if (!this.interactiveRegistrations.delete(setup)) return;
      cleanup?.();
    };
  }

  ensureInteractive(wakeEvent?: Event) {
    const wasInteractive = this.interactive;

    this.interactive = true;
    if (wakeEvent) this.pendingWakeEvent = wakeEvent;
    this.coldWakeCleanup?.();
    this.coldWakeCleanup = null;

    if (this.connected && this.rootRef.current) {
      this.rootRuntime.activateInteractive();
    }
    if (!wasInteractive) {
      for (const setup of [...this.interactiveRegistrations.keys()]) {
        if (
          this.interactiveRegistrations.has(setup) &&
          !this.interactiveRegistrations.get(setup)
        ) {
          this.interactiveRegistrations.set(setup, setup() ?? null);
        }
      }
    }

    if (
      this.connected &&
      this.rootRef.current &&
      !this.nativeInputListenersCleanup
    ) {
      const pending = this.pendingWakeEvent;

      this.pendingWakeEvent = undefined;
      this.attachNativeInputListeners(pending);
    }
  }

  private attachNativeInputListeners(wakeEvent?: Event) {
    const node = this.rootRef.current;

    if (!this.connected || !node || this.nativeInputListenersCleanup) return;

    const takesViewCaret = (kind: EditableTarget['kind']) =>
      (kind === 'editor' || kind === 'chrome') &&
      !this.webKitProbeActive.current &&
      activateViewCaret(this.editorValue);
    let compositionTookViewCaret = false;
    // A composition takes the view's caret before the input method writes,
    // because moving the caret after it writes reverts its text.
    const handleCompositionStart = (event: CompositionEvent) => {
      const { kind } = classifyEditableTarget(
        node,
        getEventTargetInRoot(node, event)
      );

      this.pressFenceValue?.cancel();
      compositionTookViewCaret = takesViewCaret(kind);
    };
    const classifyOwnNativeInput = (event: Event) => {
      const classified = classifyEditableTarget(
        node,
        getEventTargetInRoot(node, event)
      );

      if (classified.kind === 'external-text') return null;
      if (
        classified.kind === 'foreign-surface' &&
        (classified.surface.shouldCaptureEvent
          ? classified.surface.shouldCaptureEvent(event)
          : true)
      ) {
        return null;
      }
      return classified;
    };
    const handleBeforeInput = (event: InputEvent) => {
      const classified = classifyOwnNativeInput(event);

      if (!classified) return;
      if (
        this.state.isComposing
          ? compositionTookViewCaret
          : takesViewCaret(classified.kind)
      ) {
        setEditableModelSelectionPreference({
          inputController: this.inputController,
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        });
      }
      compositionTookViewCaret = false;
      this.nativeInputHandlers.beforeInput?.(event);
    };
    const handleInput = (event: Event) => {
      if (!classifyOwnNativeInput(event)) return;
      if (
        this.compositionLease.held &&
        (event as InputEvent).inputType === 'deleteCompositionText'
      ) {
        this.rootRuntime.domIntegrityObserver.flushRecords();
        this.nativeInputHandlers.reenterCompositionLine?.();
      }
      this.nativeInputHandlers.input?.(event);
    };

    const ownerWindow = node.ownerDocument.defaultView;
    let detachWindowPressListeners: (() => void) | null = null;
    const ensureWindowPressListeners = () => {
      if (detachWindowPressListeners) return;
      const detachWindowPointerUp = subscribeSharedTargetEvent(
        ownerWindow,
        'pointerup',
        endPress,
        true
      );
      const detachWindowPointerCancel = subscribeSharedTargetEvent(
        ownerWindow,
        'pointercancel',
        endPress,
        true
      );
      const detachWindowMouseUp = subscribeSharedTargetEvent(
        ownerWindow,
        'mouseup',
        releasePress,
        true
      );
      const detachWindowBlur = subscribeSharedTargetEvent(
        ownerWindow,
        'blur',
        cancelPress,
        false
      );

      detachWindowPressListeners = () => {
        detachWindowPointerUp();
        detachWindowPointerCancel();
        detachWindowMouseUp();
        detachWindowBlur();
      };
    };

    // Capture on window (or the enclosing closed shadow root) so the press
    // opens before document bubble or editable listeners can prevent mousedown.
    const notePointerPress = (
      event: PointerEvent,
      { inRoot, target }: { inRoot: boolean; target: EventTarget | null }
    ) => {
      if (
        !inRoot &&
        !this.unreadPressValue &&
        !this.pressFenceValue &&
        !this.inputController.state.nonMousePress &&
        this.inputController.state.lastTouchPointerDownTimestamp === null
      ) {
        return;
      }

      const { kind } = classifyEditableTarget(node, target);
      const isInteractiveTarget =
        kind === 'external-text' ||
        kind === 'foreign-surface' ||
        kind === 'nested-editor' ||
        kind === 'control' ||
        kind === 'chrome-ignore';

      const readOnlyEditorPress =
        inRoot && this.readOnlyValue && kind === 'editor';

      if (readOnlyEditorPress || this.unreadPressValue) {
        this.unreadPress.pointerDown(readOnlyEditorPress);
      }
      if (inRoot) {
        if (!isInteractiveTarget) {
          recordEditableUserGesture(this.inputController, this.editorValue);
        }
        this.beginMousePress();
      }
      const isPrimaryPointerPress =
        event.button === 0 &&
        isPrimaryPointer(event) &&
        (event.pointerType === 'mouse' ||
          event.pointerType === 'touch' ||
          event.pointerType === 'pen');

      if (
        this.pointerSelectionEndHandler &&
        isPrimaryPointerPress &&
        kind === 'editor'
      ) {
        ensureWindowPressListeners();
        this.pressFence.open();
      } else {
        this.pressFenceValue?.cancel();
      }
      const nonMousePressHeld =
        event.pointerType !== 'mouse' &&
        isPrimaryPointer(event) &&
        inRoot &&
        !isInteractiveTarget;

      if (nonMousePressHeld) {
        ensureWindowPressListeners();
      }
      this.inputController.state.lastTouchPointerDownTimestamp =
        event.pointerType === 'touch' ? event.timeStamp : null;
      this.inputController.state.nonMousePress = nonMousePressHeld
        ? {
            claimed: false,
            startSelection: readEditableDOMSelectionPoints(
              node,
              getSelection(node.getRootNode() as Document | ShadowRoot)
            ),
          }
        : null;
    };
    const endPress = (event: PointerEvent) => {
      if (!isPrimaryPointer(event)) return;

      const claimedNow = claimNonMouseLongPressSelection(this);
      const wasLongPress =
        claimedNow ||
        Boolean(this.inputController.state.nonMousePress?.claimed);

      this.inputController.state.nonMousePress = null;
      if (claimedNow) {
        this.scheduleOnDOMSelectionChange?.();
      }
      if (wasLongPress) {
        this.scheduleOnDOMSelectionChange?.flush?.();
        this.onDOMSelectionChange?.flush?.();
        this.pressFenceValue?.release();
      } else if (event.type === 'pointercancel') {
        this.pressFenceValue?.cancel();
      }
    };
    const releasePress = (event: MouseEvent) => {
      if (event.button !== 0) return;
      this.pressFenceValue?.release();
    };
    const cancelPress = () => this.pressFenceValue?.cancel();
    const cancelPressOnKey = (event: KeyboardEvent) => {
      if (!MODIFIER_KEYS.has(event.key)) cancelPress();
    };
    // Chromium plants a collapsed DOM caret at the editable start before keyup
    // whenever rangeCount is 0 on a focused contenteditable under a node pick.
    const clearNodeSelectionDOMRangeOnKeyUp = (event: KeyboardEvent) => {
      if (
        !isElementFocused(node) ||
        classifyEditableTarget(node, getEventTargetInRoot(node, event)).kind !==
          'editor' ||
        !isModelOnlySelection(readRuntimeSelection(this.editorValue))
      ) {
        return;
      }

      const domSelection = getSelection(
        node.getRootNode() as Document | ShadowRoot
      );

      if (!isSelectionOwnedByEditable(node, domSelection)) return;

      this.rootRuntime.exportSelection({
        forceModelExport: true,
        requireFocused: true,
        skipScroll: true,
      });
    };
    const claims = new SelectionClaims(
      this.editorValue,
      node,
      this.domPhaseScheduler.schedule,
      () => {
        if (!this.state.isComposing) {
          this.selectionExportAfterDOMCommitHandler();
        }
      }
    );

    this.selectionClaimsValue = claims;
    const onSelectionChangeWake = () => {
      claimNonMouseLongPressSelection(this);
      claims.observeSelection();
      this.scheduleOnDOMSelectionChange?.();
      for (const listener of this.domSelectionChangeListeners) {
        listener();
      }
    };
    const detachSelectionChangeListener = attachEditableSelectionChangeListener(
      {
        editor: this.editorValue,
        root: node,
        scheduleOnDOMSelectionChange: onSelectionChangeWake,
        state: this.inputController.state,
      }
    );
    const detachPointerPress = observeRootBoundaryEvent(
      node,
      'pointerdown',
      notePointerPress,
      { capture: true, scope: 'window' }
    );

    if (wakeEvent?.type === 'pointerdown') {
      notePointerPress(wakeEvent as PointerEvent, {
        inRoot: true,
        target: getEventTargetInRoot(node, wakeEvent),
      });
    } else if (wakeEvent?.type === 'selectionchange') {
      markPendingDOMSelectionImport(
        this.inputController.state,
        this.editorValue
      );
      onSelectionChangeWake();
    }

    const nodeListeners: Array<
      readonly [string, EventListener, boolean | undefined]
    > = [
      ['compositionstart', handleCompositionStart as EventListener, undefined],
      ['beforeinput', handleBeforeInput as EventListener, undefined],
      ['input', handleInput, undefined],
      ['keydown', cancelPressOnKey as EventListener, true],
      ['keyup', clearNodeSelectionDOMRangeOnKeyUp as EventListener, true],
      ['dragstart', cancelPress, true],
      ['blur', cancelPress, undefined],
    ];

    for (const [type, fn, capture] of nodeListeners) {
      node.addEventListener(type, fn, capture);
    }
    this.nativeInputListenersCleanup = () => {
      detachPointerPress();
      for (const [type, fn, capture] of nodeListeners) {
        node.removeEventListener(type, fn, capture);
      }
      claims.destroy();
      this.selectionClaimsValue = null;
      detachSelectionChangeListener();
      detachWindowPressListeners?.();
      detachWindowPressListeners = null;
      this.unreadPressValue?.reset();
      endSelectionImport(this.inputController);
      this.pressFenceValue?.cancel();
      this.inputController.state.nonMousePress = null;
      this.inputController.state.lastTouchPointerDownTimestamp = null;
    };
  }

  private connectVerticalGoalOwner() {
    const owner = getEditorRuntimeOwner(this.editorValue);

    if (this.verticalGoalOwner === owner) return;

    this.disconnectVerticalGoalOwner();
    const runtimes = EDITABLE_RUNTIMES_BY_EDITOR_OWNER.get(owner) ?? new Set();

    runtimes.add(this);
    EDITABLE_RUNTIMES_BY_EDITOR_OWNER.set(owner, runtimes);
    this.verticalGoalOwner = owner;
    const sibling = [...runtimes].find(
      (runtime) => runtime !== this && runtime.verticalGoalX !== null
    );

    if (sibling) {
      this.verticalGoalFocus = sibling.verticalGoalFocus;
      this.verticalGoalX = sibling.verticalGoalX;
    } else {
      this.verticalGoalFocus = null;
      this.verticalGoalX = null;
    }
  }

  private cancelUserInputFrame() {
    const cancel = this.cancelUserInputFrameTask;

    this.cancelUserInputFrameTask = null;
    this.receivedUserInput.current = false;
    cancel?.();
  }

  private resetSchedulerBackedInputState() {
    const { pendingCompositionEnd } = this.inputController.state;
    const ownedComposition =
      this.inputController.state.isComposing ||
      this.inputController.state.compositionSession !== null ||
      (pendingCompositionEnd !== null &&
        pendingCompositionEnd.ownership !== 'settled');

    const siblingOwnsComposition = hasSiblingCompositionOwner(this);
    const runtimeMarks = captureEditableCompositionRuntimeMarks(
      this.editorValue
    );

    runAllRuntimeSteps([
      () => {
        this.cancelUserInputFrame();
        this.externalMouseGesture = false;
        this.cancelPressTask?.();
        this.pressFenceValue?.cancel();
        this.unreadPressValue?.reset();
        endSelectionImport(this.inputController);
        this.inputController.state.activeSelectionExport = null;
        this.inputController.state.clearedNodeSelectionState = null;
        this.inputController.state.nonMousePress = null;
        this.inputController.state.lastTouchPointerDownTimestamp = null;
        this.inputController.state.syncSelectionRepairId += 1;
        this.pendingDeferredCompositionWrites.clear();
        this.compositionLease.release({ flushDeferred: false });
      },
      () => this.renderContractValue?.beforeRootTeardown(),
      () => {
        const cancelMicrotask = this.cancelSelectionExportMicrotask;
        const cancelFrame = this.cancelSelectionExportFrameTask;

        this.cancelSelectionExportMicrotask = null;
        this.cancelSelectionExportFrameTask = null;
        cancelMicrotask?.();
        cancelFrame?.();
      },
      () => {
        if (pendingCompositionEnd?.ownership === 'editor') {
          pendingCompositionEnd.flush({ publish: false });
        } else {
          pendingCompositionEnd?.cancel();
        }
      },
      () => this.finishAndroidComposition('teardown'),
      () => this.inputController.state.pendingCompositionEnd?.cancel(),
      () => cancelCompositionReceipt(this.inputController),
      () => {
        this.inputController.state.pendingCompositionEnd = null;
        this.inputController.domInputRuntime.endComposition();
        this.inputController.state.isComposing = false;
        if (this.inputController.state.activeIntent === 'composition') {
          this.inputController.state.activeIntent = null;
        }
        setEditableCompositionSelectionSource(
          this.inputController.state,
          false
        );
        clearModelOwnedTextInputGuard(this.inputController);
      },
      ...(siblingOwnsComposition
        ? [
            () => {
              restoreEditableCompositionRuntimeMarks(
                this.editorValue,
                runtimeMarks
              );
            },
          ]
        : !ownedComposition
          ? []
          : [
              () => {
                clearEditableCompositionRuntimeState(this.editorValue);
              },
              () => {
                setEditorComposing(this.editorValue, false);
              },
            ]),
    ]);
  }

  private scheduleModelSelectionDOMPreferenceDelete(
    preference: ModelSelectionDOMPreference,
    delay: number
  ) {
    preference.cancelDelete?.();
    preference.cancelDelete = this.domPhaseScheduler.schedule(
      'model',
      'delete-model-selection-dom-preference',
      () => {
        preference.cancelDelete = null;
        if (this.modelSelectionDOMPreference === preference) {
          this.modelSelectionDOMPreference = null;
        }
      },
      { delay, timing: 'timeout' }
    );
  }

  private disconnectVerticalGoalOwner() {
    const owner = this.verticalGoalOwner;

    if (!owner) return;

    const runtimes = EDITABLE_RUNTIMES_BY_EDITOR_OWNER.get(owner);

    runtimes?.delete(this);
    if (runtimes?.size === 0) {
      EDITABLE_RUNTIMES_BY_EDITOR_OWNER.delete(owner);
    }
    this.verticalGoalOwner = null;
  }

  private writeVerticalGoal(x: number | null, focus: Point | null) {
    const runtimes = this.verticalGoalOwner
      ? EDITABLE_RUNTIMES_BY_EDITOR_OWNER.get(this.verticalGoalOwner)
      : null;

    for (const runtime of runtimes ?? [this]) {
      runtime.verticalGoalFocus = focus;
      runtime.verticalGoalX = x;
    }
  }
}
