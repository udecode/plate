import {
  type DocumentChange,
  hasInternalDocumentChangeRoot,
} from '../../core/change/document-change';
import { isDocumentView } from '../../core/document-view-read';
import { getBaseCallRoot } from '../../core/draft-selection';
import {
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  hasEditorRuntime,
  type ViewPolicyTarget,
} from '../../core/editor-runtime';
import { notifyObservers } from '../../core/lifecycle-error';
import { toInternalRoot, toPublicRoot } from '../../core/public-root';
import { getCaretOwner } from '../../core/view-carets';
import { projectLiveEditorViewCommit } from '../../core/view-commit';
import type { ViewPresentation } from '../../core/view-presentation';
import { getOwnViewPresentation } from '../../core/view-presentation';
import { getViewFollowTarget } from '../../core/view-scope';
import { setEditorFocused, subscribeCaretTarget } from '../../core/view-state';
import type {
  AnyEditor,
  Editor,
  EditorCommit,
  EditorTransactionChanged,
  RootKey,
} from '../../interfaces/editor';
import type { Range } from '../../interfaces/range';
import {
  asShadowElement,
  getShadowRootOf,
  hasDirectOwnedEditorNode,
  isNonEditableAttribute,
  observeClosedShadowRoot,
  parentAcrossShadow,
  readComposedSelectionRange,
  shadowRootsAbove,
} from '../../internal/shadow-dom';
import {
  containsShadowAware,
  getSelection,
  isDOMNode,
  pageOf,
} from '../utils/dom';
import {
  type DOMRootFactOverrides,
  type DOMRootQuirk,
  type ResolvedDOMRootFacts,
  resolveDOMRootFacts,
} from '../utils/environment';
import {
  changeDOMSelection,
  type DOMSelectionPoints,
  forgetDOMSelectionRecord,
  readDOMSelectionRange,
  readDOMSelectionRecord,
  readSelectionDirection,
  readShadowAwareDOMSelectionPoints,
  readShadowAwareDOMSelectionRange,
  readsSelectionAsHost,
  sameDOMSelectionPoints,
} from '../utils/selection-writes';
import {
  EDITOR_TO_DOM_SCOPE_LISTENERS,
  IS_NODE_MAP_DIRTY,
} from '../utils/weak-maps';
import {
  createDOMCoverageSession,
  type DOMCoverageBoundary,
  type DOMCoverageSession,
} from './dom-coverage';
import {
  classifyDOMBeforeInputIntent,
  DOMInputRuntime,
  isDOMInputDestructiveEditingCommand,
  isDOMInputEditingEpochCommand,
  resolveDOMInputKernelState,
  resolveDOMInputRepairPolicy,
  resolveDOMInputSelectionChangeOwnership,
  resolveDOMInputSelectionPolicy,
  resolveDOMInputTransition,
} from './dom-input-runtime';
import {
  DOMIntegrityObserver,
  type DOMIntegrityDiagnostics,
  type DOMIntegrityMutationOwner,
  type DOMIntegrityObserverOptions,
} from './dom-integrity-observer';
import {
  createDOMPhaseScheduler,
  type DOMPhase,
  type DOMPhaseScheduleOptions,
  type DOMPhaseScheduler,
  installEditorDOMPhaseScheduler,
} from './dom-phase-scheduler';
import { DOMSyncMutationOwnership } from './dom-sync-mutation-ownership';

type MutableCell<T> = { current: T };

type DOMRootRuntimeLifecycle<TRoot extends HTMLElement> = {
  afterRootMount?: (root: TRoot | null) => void;
  beforeRootTeardown?: (root: TRoot | null) => void;
  onDestroy?: () => void;
};

export type DOMRootSelectionExportOptions = Readonly<{
  coverageMode?: 'all' | 'model-only';
  forceModelExport?: boolean;
  preserveScroll?: boolean;
  requireFocused?: boolean;
  skipScroll?: boolean;
}>;

export type DOMRootRuntimeOptions<TRoot extends HTMLElement> = Omit<
  DOMIntegrityObserverOptions,
  'consumeOwnedMutation' | 'onDOMChange' | 'schedule' | 'writeSelection'
> &
  DOMRootRuntimeLifecycle<TRoot> & {
    adapter: object;
    editor: AnyEditor;
    /**
     * Exports the editor's current selection to this mounted editable through
     * the React runtime's canonical exporter. Returns `undefined` when no
     * exporter is registered, `true` when exported or intentionally held, and
     * `false` when no selection or DOM range could be resolved yet.
     */
    exportSelection?: (
      options?: DOMRootSelectionExportOptions
    ) => boolean | undefined;
    /**
     * Whether the page's selection belongs to a native move the model has not
     * read yet, so a focus call must not write over it.
     */
    isSelectionHeld?: () => boolean;
    /**
     * Expands an edit/cut range so it never splits an active atomic decoration
     * interval.
     */
    expandAtomicCutRange?: (range: Range) => Range;
    /**
     * Whether any active inline replace decoration overlaps `range`, requiring
     * model-backed clipboard serialization.
     */
    hasReplacedRange?: (range: Range) => boolean;
    focusSelection?: (root: HTMLElement) => boolean;
    isOwnedInputTarget?: (target: Node) => boolean;
    /** Whether this mounted surface itself is logically read-only. */
    isReadOnly?: () => boolean;
    nodeSelectionFocus?: () => HTMLElement | null;
    onRegisterBoundary?: (boundary: DOMCoverageBoundary) => void;
    onWake?: () => void;
    testRootFacts?: DOMRootFactOverrides;
  };

type MountedViews = {
  readonly topDocuments: Map<Document, Set<DOMRootRuntime>>;
  readonly views: Set<AnyEditor>;
};

const NOOP_CANCEL = () => {};
const EMPTY_SCHEDULER_DIAGNOSTICS = Object.freeze({
  flushes: 0,
  lastFlushPhases: Object.freeze([]),
  loopLimitHits: 0,
  loopRestarts: 0,
  maxObservedPasses: 0,
});

const DOM_ROOT_RUNTIME_BY_ROOT = new WeakMap<HTMLElement, DOMRootRuntime>();
const DOM_ROOT_RUNTIMES_BY_EDITOR = new WeakMap<object, Set<DOMRootRuntime>>();
const LAST_ACTIVE_DOM_ROOT_RUNTIME_BY_EDITOR = new WeakMap<
  object,
  DOMRootRuntime
>();
const MOUNTED_VIEWS_BY_DOCUMENT = new WeakMap<object, MountedViews>();
const DOCUMENT_DOM_SCOPE_LISTENERS = new WeakMap<object, Set<() => void>>();
const DETACHED_DOM_INPUT_RUNTIME_BY_EDITOR = new WeakMap<
  AnyEditor,
  DOMInputRuntime
>();

export const documentOf = (editor: object): object =>
  hasEditorRuntime(editor) ? getEditorRuntimeOwner(editor) : editor;

const notifyScopeListenerSet = (
  editor: object,
  listeners: ReadonlySet<() => void> | undefined
) => {
  if (!listeners || listeners.size === 0) return;

  if (hasEditorRuntime(editor)) {
    notifyObservers(editor, listeners, 'commit-listener', (listener) => {
      listener();
    });
    return;
  }

  for (const listener of [...listeners]) {
    if (!listeners.has(listener)) continue;
    try {
      listener();
    } catch {
      // Isolate throwing listeners on uninitialized/mock targets.
    }
  }
};

export const notifyEditorDOMScopeListeners = (editor: object) => {
  notifyScopeListenerSet(editor, EDITOR_TO_DOM_SCOPE_LISTENERS.get(editor));
  notifyScopeListenerSet(
    documentOf(editor),
    DOCUMENT_DOM_SCOPE_LISTENERS.get(documentOf(editor))
  );
};

export const listenEditorDOMScope = (editor: object, listener: () => void) => {
  const listeners = EDITOR_TO_DOM_SCOPE_LISTENERS.get(editor) ?? new Set();

  listeners.add(listener);
  EDITOR_TO_DOM_SCOPE_LISTENERS.set(editor, listeners);

  return () => {
    listeners.delete(listener);

    if (
      listeners.size === 0 &&
      EDITOR_TO_DOM_SCOPE_LISTENERS.get(editor) === listeners
    ) {
      EDITOR_TO_DOM_SCOPE_LISTENERS.delete(editor);
    }
  };
};

const subscribeFollowedReach = (
  root: RootKey,
  target: ViewPolicyTarget,
  listener: () => void
) => {
  let view: Editor | undefined;
  let stopView = () => {};
  let stopTarget = () => {};
  const resubscribeAtCurrentAnswer = () => {
    const stopPreviousTarget = stopTarget;

    stopTarget = target.subscribe(moved);
    stopPreviousTarget();
  };
  const followCurrentView = () => {
    stopView();
    view = target.current();
    stopView =
      view && getEditorRuntimeRoot(view) === root
        ? listenEditorDOMScope(view, viewChanged)
        : () => {};
    resubscribeAtCurrentAnswer();
  };
  const moved = () => {
    followCurrentView();
    listener();
  };
  const viewChanged = () => {
    if (target.current() !== view) followCurrentView();
    listener();
  };

  followCurrentView();

  return () => {
    stopView();
    stopTarget();
  };
};

export const subscribeDOMReach = (handle: object, listener: () => void) => {
  if (hasEditorRuntime(handle)) {
    const follows = getViewFollowTarget(handle);

    if (follows) {
      return subscribeFollowedReach(
        getEditorRuntimeRoot(handle),
        follows,
        listener
      );
    }
  }

  const documentEditor = documentOf(handle);
  const reached = () => {
    if (!hasMountedDOMRoot(handle)) listener();
  };
  const listeners =
    DOCUMENT_DOM_SCOPE_LISTENERS.get(documentEditor) ?? new Set();

  listeners.add(reached);
  DOCUMENT_DOM_SCOPE_LISTENERS.set(documentEditor, listeners);

  const cleanupListener = () => {
    listeners.delete(reached);
    if (
      listeners.size === 0 &&
      DOCUMENT_DOM_SCOPE_LISTENERS.get(documentEditor) === listeners
    ) {
      DOCUMENT_DOM_SCOPE_LISTENERS.delete(documentEditor);
    }
  };

  if (handle !== documentEditor || !hasEditorRuntime(handle)) {
    return cleanupListener;
  }

  const stopTarget = subscribeCaretTarget(handle, reached);

  return () => {
    cleanupListener();
    stopTarget();
  };
};

const runAllDOMRootRuntimeSteps = (steps: ReadonlyArray<() => void>) => {
  let firstError: unknown;

  for (const step of steps) {
    try {
      step();
    } catch (error) {
      firstError ??= error;
    }
  }

  // oxlint-disable-next-line typescript/only-throw-error -- Teardown must rethrow the first host-owned failure without changing its identity.
  if (firstError) throw firstError;
};

const captureDOMRootRuntimeSteps = (steps: ReadonlyArray<() => void>) => {
  try {
    runAllDOMRootRuntimeSteps(steps);
  } catch (error) {
    return error;
  }

  return null;
};

const activateDOMRootRuntimeSteps = (steps: ReadonlyArray<() => void>) => {
  for (const step of steps) {
    try {
      step();
    } catch (error) {
      return error;
    }
  }

  return null;
};

/** Resolve the private root runtime that owns a DOM interaction target. */
export const findDOMRootRuntime = (node: Node): DOMRootRuntime | null => {
  let element = asShadowElement(node);

  while (element) {
    const runtime = DOM_ROOT_RUNTIME_BY_ROOT.get(element as HTMLElement);

    if (runtime) return runtime;

    element = parentAcrossShadow(element);
  }

  return null;
};

const collectDocumentNodeSelectionFocusTargets = (
  root: Element
): HTMLElement[] => {
  const ownerRuntime = findDOMRootRuntime(root);

  if (!ownerRuntime) return [];

  const targets: HTMLElement[] = [];
  const ownFocus = ownerRuntime.nodeSelectionFocus();

  if (ownFocus) targets.push(ownFocus);

  const mounted = MOUNTED_VIEWS_BY_DOCUMENT.get(
    documentOf(ownerRuntime.editor)
  );

  if (!mounted) return targets;

  for (const runtimes of mounted.topDocuments.values()) {
    for (const runtime of runtimes) {
      if (runtime === ownerRuntime) continue;

      const nodeFocus = runtime.nodeSelectionFocus();

      if (
        nodeFocus &&
        containsShadowAware(root, nodeFocus) &&
        !targets.includes(nodeFocus)
      ) {
        targets.push(nodeFocus);
      }
    }
  }

  return targets;
};

export const findFocusedNodeSelectionTarget = (
  root: Element
): HTMLElement | null => {
  for (const nodeFocus of collectDocumentNodeSelectionFocusTargets(root)) {
    if (isElementFocused(nodeFocus)) return nodeFocus;
  }

  return null;
};

export const findFocusedDOMBlurTarget = (
  editor: object,
  resolvedEditable?: HTMLElement | null
): Readonly<{
  blurTarget: HTMLElement;
  editable: HTMLElement | null;
  view: AnyEditor;
}> | null => {
  const checked = new Set<DOMRootRuntime>();
  const inspect = (runtime: DOMRootRuntime | null | undefined) => {
    if (!runtime || !runtime.connected || checked.has(runtime)) return null;
    checked.add(runtime);

    const rootEl = runtime.rootRef.current;
    const focusEl =
      (rootEl ? findFocusedNodeSelectionTarget(rootEl) : null) ??
      runtime.nodeSelectionFocus();

    if (focusEl && isElementFocused(focusEl)) {
      return { blurTarget: focusEl, editable: rootEl, view: runtime.editor };
    }
    if (rootEl && isElementFocused(rootEl)) {
      return { blurTarget: rootEl, editable: rootEl, view: runtime.editor };
    }

    return null;
  };

  if (resolvedEditable) {
    const resolved = inspect(findDOMRootRuntime(resolvedEditable));

    if (resolved) return resolved;
  }

  for (const runtime of DOM_ROOT_RUNTIMES_BY_EDITOR.get(editor) ?? []) {
    const found = inspect(runtime);

    if (found) return found;
  }

  if (editor === documentOf(editor) && !hasMountedDOMRoot(editor)) {
    const mounted = MOUNTED_VIEWS_BY_DOCUMENT.get(editor);

    if (mounted) {
      for (const runtimes of mounted.topDocuments.values()) {
        for (const runtime of runtimes) {
          const found = inspect(runtime);

          if (found) return found;
        }
      }
    }
  }

  return null;
};

const hasDOMNodeMapChangeInRoot = (
  changed: EditorTransactionChanged,
  root: RootKey
) => {
  const publicRoot = toPublicRoot(root);

  return (
    changed.has('structure', publicRoot) || changed.has('text', publicRoot)
  );
};

export const markDOMNodeMapDirty = (
  editor: AnyEditor,
  change?: DocumentChange,
  changed?: EditorTransactionChanged
) => {
  const mounted = MOUNTED_VIEWS_BY_DOCUMENT.get(documentOf(editor));
  let markedAnyView = false;

  if (mounted) {
    for (const view of mounted.views) {
      if (view === editor || isDocumentView(view)) continue;
      const viewRoot = getEditorRuntimeRoot(view);
      const viewChanged = changed
        ? hasDOMNodeMapChangeInRoot(changed, viewRoot)
        : !change ||
          hasInternalDocumentChangeRoot(change, viewRoot) ||
          change.createRoots.has(viewRoot) ||
          change.deleteRoots.has(viewRoot);

      if (viewChanged) {
        IS_NODE_MAP_DIRTY.set(view, true);
        markedAnyView = true;
      }
    }
  }

  if (
    markedAnyView ||
    !changed ||
    hasDOMNodeMapChangeInRoot(changed, getEditorRuntimeRoot(editor)) ||
    Boolean(
      change && (change.createRoots.size > 0 || change.deleteRoots.size > 0)
    )
  ) {
    IS_NODE_MAP_DIRTY.set(editor, true);
  }
};

const NODE_MAP_CLEAN_LISTENERS = new WeakMap<object, Set<() => void>>();

export const onDOMNodeMapClean = (
  editor: object,
  listener: () => void
): (() => void) => {
  let listeners = NODE_MAP_CLEAN_LISTENERS.get(editor);

  if (!listeners) {
    listeners = new Set();
    NODE_MAP_CLEAN_LISTENERS.set(editor, listeners);
  }
  listeners.add(listener);

  return () => {
    const current = NODE_MAP_CLEAN_LISTENERS.get(editor);

    current?.delete(listener);
    if (current?.size === 0) NODE_MAP_CLEAN_LISTENERS.delete(editor);
  };
};

const flushDOMNodeMapCleanListeners = (editor: object) => {
  const listeners = NODE_MAP_CLEAN_LISTENERS.get(editor);

  if (!listeners || listeners.size === 0) return;
  NODE_MAP_CLEAN_LISTENERS.delete(editor);
  for (const listener of [...listeners]) {
    listener();
  }
};

export const clearDOMNodeMapDirty = (
  editor: AnyEditor,
  options?: Readonly<{ notifyEditor?: boolean }>
) => {
  IS_NODE_MAP_DIRTY.set(editor, false);

  const owner = documentOf(editor);
  let clearedOwner = false;

  if (owner !== editor && IS_NODE_MAP_DIRTY.get(owner as AnyEditor)) {
    const mounted = MOUNTED_VIEWS_BY_DOCUMENT.get(owner);
    let anyDirty = false;

    if (mounted) {
      for (const view of mounted.views) {
        if (!isDocumentView(view) && IS_NODE_MAP_DIRTY.get(view)) {
          anyDirty = true;
          break;
        }
      }
    }

    if (!anyDirty) {
      IS_NODE_MAP_DIRTY.set(owner as AnyEditor, false);
      clearedOwner = true;
    }
  }

  if (options?.notifyEditor !== false) {
    flushDOMNodeMapCleanListeners(editor);
  }
  if (
    clearedOwner &&
    (options?.notifyEditor !== false || MOUNTED_VIEWS_BY_DOCUMENT.has(owner))
  ) {
    flushDOMNodeMapCleanListeners(owner);
  }
};

export const clearUnprojectedDirtyNodeMaps = (
  editor: AnyEditor,
  commit: EditorCommit
) => {
  const mounted = MOUNTED_VIEWS_BY_DOCUMENT.get(documentOf(editor));

  if (!mounted) return;

  for (const view of mounted.views) {
    if (!IS_NODE_MAP_DIRTY.get(view)) continue;
    if (
      isDocumentView(view) ||
      projectLiveEditorViewCommit(view, commit) === null
    ) {
      clearDOMNodeMapDirty(view);
    }
  }
};

export const isNodeSelectionFocusTarget = (
  root: Element,
  target: Element
): boolean =>
  collectDocumentNodeSelectionFocusTargets(root).some(
    (nodeFocus) =>
      target === nodeFocus || containsShadowAware(nodeFocus, target)
  );

export const isNestedEditableOrInput = (root: Element, node: Node | null) => {
  let current = asShadowElement(node);
  let sawOwnedEditorNode = false;

  while (current && current !== root) {
    const tag = current.tagName;
    const ceLower = current.getAttribute('contenteditable')?.toLowerCase();

    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      current.hasAttribute('data-editor')
    ) {
      return true;
    }

    if (current.hasAttribute('data-editor-node')) {
      sawOwnedEditorNode = true;
    }

    if (
      ceLower !== undefined &&
      ceLower !== 'false' &&
      ceLower !== 'inherit' &&
      !sawOwnedEditorNode &&
      !hasDirectOwnedEditorNode(current)
    ) {
      return true;
    }

    current = parentAcrossShadow(current);
  }

  return false;
};

const isNodeOwnedByEditable = (editable: Element, node: Node | null) =>
  !!node &&
  containsShadowAware(editable, node) &&
  !isNestedEditableOrInput(editable, node);

const isRuntimeRootActive = (runtime: DOMRootRuntime) => {
  const root = runtime.rootRef.current;

  if (!root) return false;

  const active = focusedElementOnPage(root);

  return (
    !!active &&
    (active === root ||
      (containsShadowAware(root, active) &&
        (!isNestedEditableOrInput(root, active) ||
          runtime.isOwnedInputTarget(active))))
  );
};

export const hasMountedDOMRoot = (editor: object): editor is AnyEditor =>
  DOM_ROOT_RUNTIMES_BY_EDITOR.has(editor);

export const hasMountedDocumentView = (editor: object) =>
  MOUNTED_VIEWS_BY_DOCUMENT.has(documentOf(editor));

const onlyView = (
  views: ReadonlySet<AnyEditor>,
  matches: (view: AnyEditor) => boolean
) => {
  let found: AnyEditor | null = null;

  for (const view of views) {
    if (!matches(view)) continue;
    if (found) return null;
    found = view;
  }

  return found;
};

const registerTreesAbove = (element: Element) => {
  let node = element;

  for (;;) {
    const tree = node.getRootNode();

    if ('host' in tree) {
      const shadowRoot = tree as ShadowRoot;

      observeClosedShadowRoot(shadowRoot.host, shadowRoot);
      node = shadowRoot.host;
    } else {
      const frame = node.ownerDocument.defaultView?.frameElement;

      if (!frame) return node.ownerDocument;
      node = frame;
    }
  }
};

const shadowRootOf = (host: Element) => getShadowRootOf(host);

/**
 * Whether the element itself holds focus. It walks up from the element, so a
 * closed shadow root nobody registered counts, and a host whose own shadow
 * tree holds focus does not.
 */
export const isElementFocused = (element: Element) => {
  const frameDocument =
    'contentDocument' in element
      ? (element as HTMLIFrameElement).contentDocument
      : null;
  const inner = shadowRootOf(element) ?? frameDocument;

  if (inner?.activeElement && inner.activeElement !== frameDocument?.body) {
    return false;
  }

  let node = element;

  for (;;) {
    const tree = node.getRootNode() as Document | ShadowRoot;

    if (tree.activeElement !== node) return false;
    if ('host' in tree) {
      node = tree.host;
      continue;
    }

    const frame = tree.defaultView?.frameElement;

    if (!frame) return true;
    node = frame;
  }
};

const isReadOnlyRoot = (editable: Element, editor?: object) => {
  const runtime = findDOMRootRuntime(editable);

  if (runtime?.isReadOnly) {
    return runtime.isReadOnly();
  }

  const owner = editor ?? runtime?.editor;

  if (owner && hasEditorRuntime(owner)) {
    return owner.read.view.isReadOnly();
  }

  return isNonEditableAttribute(editable);
};

export const isInactivePageFocus = (
  node: Node,
  active: Element | null
): boolean => {
  if (!active) return true;

  for (
    let doc: Document | null = node.ownerDocument ?? (node as Document);
    doc;
    doc = doc.defaultView?.frameElement?.ownerDocument ?? null
  ) {
    if (active === doc.body || active === doc.documentElement) return true;
  }

  return false;
};

export const canWriteDOMSelection = (editable: Element, editor?: object) => {
  if (isElementFocused(editable)) return true;
  if (!isReadOnlyRoot(editable, editor)) return false;

  const active = focusedElementOnPage(editable);

  return (
    !active ||
    isInactivePageFocus(editable, active) ||
    (containsShadowAware(editable, active) &&
      !isNestedEditableOrInput(editable, active))
  );
};

export type EditableDOMSelectionEndpoints = Readonly<{
  anchorNode: Node | null;
  anchorOffset: number;
  focusNode: Node | null;
  focusOffset: number;
  isCollapsed: boolean;
}>;

export const readEditableDOMSelectionEndpoints = (
  scope: Document | Element | ShadowRoot | null | undefined,
  selection: Selection | null
): EditableDOMSelectionEndpoints => {
  if (!selection) {
    return {
      anchorNode: null,
      anchorOffset: 0,
      focusNode: null,
      focusOffset: 0,
      isCollapsed: true,
    };
  }

  if (scope) {
    const tree = scope.getRootNode() as Document | ShadowRoot;

    if (tree.nodeType === tree.DOCUMENT_FRAGMENT_NODE) {
      const shadowPoints = readShadowAwareDOMSelectionPoints(scope, selection);

      if (shadowPoints) {
        return {
          anchorNode: shadowPoints.anchor[0],
          anchorOffset: shadowPoints.anchor[1],
          focusNode: shadowPoints.focus[0],
          focusOffset: shadowPoints.focus[1],
          isCollapsed:
            shadowPoints.anchor[0] === shadowPoints.focus[0] &&
            shadowPoints.anchor[1] === shadowPoints.focus[1],
        };
      }
      if (readsSelectionAsHost(tree)) {
        return {
          anchorNode: null,
          anchorOffset: 0,
          focusNode: null,
          focusOffset: 0,
          isCollapsed: true,
        };
      }
    }
  }

  return {
    anchorNode: selection.anchorNode,
    anchorOffset: selection.anchorOffset,
    focusNode: selection.focusNode,
    focusOffset: selection.focusOffset,
    isCollapsed: selection.isCollapsed,
  };
};

const ACTIVE_SELECTION_PROBES = new WeakMap<
  Element,
  {
    activeDepth: number;
    generation: number;
    restoredPoints: DOMSelectionPoints | null;
    suppressPostProbeEcho: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  }
>();

export const isSelectionProbeActive = (root: Element | null | undefined) => {
  if (!root) return false;
  const entry = ACTIVE_SELECTION_PROBES.get(root);

  return !!entry && (entry.activeDepth > 0 || entry.timer !== null);
};

export const shouldSuppressSelectionProbeEvent = (
  root: Element | null | undefined,
  selection: Selection | null
) => {
  if (!root) return false;
  const entry = ACTIVE_SELECTION_PROBES.get(root);

  if (!entry) return false;
  if (entry.activeDepth > 0) return true;
  if (entry.timer === null || !entry.suppressPostProbeEcho) return false;

  return sameDOMSelectionPoints(
    readEditableDOMSelectionPoints(root, selection),
    entry.restoredPoints
  );
};

export const withSuppressedSelectionProbe = <T>(
  root: Element,
  callback: () => T,
  options?: Readonly<{
    restoredPoints: DOMSelectionPoints | null;
    suppressPostProbeEcho: boolean;
  }>
): T => {
  const existing = ACTIVE_SELECTION_PROBES.get(root);

  if (existing?.timer !== null && existing?.timer !== undefined) {
    clearTimeout(existing.timer);
    existing.timer = null;
  }

  const entry = existing ?? {
    activeDepth: 0,
    generation: 0,
    restoredPoints: null,
    suppressPostProbeEcho: true,
    timer: null,
  };

  if (entry.activeDepth === 0) {
    if (options) {
      entry.restoredPoints = options.restoredPoints;
      entry.suppressPostProbeEcho = options.suppressPostProbeEcho;
    } else {
      const tree = root.getRootNode() as Document | ShadowRoot;
      const livePoints = readShadowAwareDOMSelectionPoints(
        root,
        getSelection(tree)
      );
      const recorded = readDOMSelectionRecord(tree);
      const hasUnreadNativeMove =
        recorded !== null &&
        !sameDOMSelectionPoints(livePoints, recorded.points);

      entry.restoredPoints = livePoints;
      entry.suppressPostProbeEcho = !hasUnreadNativeMove;
    }
  }

  entry.activeDepth += 1;
  entry.generation += 1;
  ACTIVE_SELECTION_PROBES.set(root, entry);
  const { generation } = entry;

  try {
    return callback();
  } finally {
    entry.activeDepth = Math.max(0, entry.activeDepth - 1);
    if (entry.activeDepth === 0) {
      // Clear on a macrotask so the Selection API's queued `selectionchange`
      // task from the probe/restore observes `isSelectionProbeActive(root)`.
      entry.timer = setTimeout(() => {
        const live = ACTIVE_SELECTION_PROBES.get(root);

        if (live && live.activeDepth === 0 && live.generation === generation) {
          live.timer = null;
          ACTIVE_SELECTION_PROBES.delete(root);
        }
      }, 0);
    }
  }
};

export { readSelectionDirection };

export const readEditableDOMSelectionNodes = (
  editable: Element,
  selection: Selection | null
): Readonly<{ anchorNode: Node | null; focusNode: Node | null }> => {
  const { anchorNode, focusNode } = readEditableDOMSelectionEndpoints(
    editable,
    selection
  );

  return { anchorNode, focusNode };
};

export const readEditableDOMSelectionPoints = (
  editable: Element,
  selection: Selection | null
): DOMSelectionPoints | null =>
  readShadowAwareDOMSelectionPoints(editable, selection);

export const readEditableDOMSelectionRange = (
  editable: Element,
  selection: Selection | null,
  options?: Readonly<{ contained?: boolean }>
): globalThis.Range | null => {
  const range = readShadowAwareDOMSelectionRange(editable, selection);

  if (!range) return null;
  if (
    options?.contained !== false &&
    (!containsShadowAware(editable, range.startContainer) ||
      !containsShadowAware(editable, range.endContainer))
  ) {
    return null;
  }

  return range;
};

export const isSelectionOwnedByEditable = (
  editable: Element,
  selection: Selection | null,
  exclude?: Element | null
) => {
  if (!selection) return false;

  const owns = (node: Node | null) =>
    !!node &&
    containsShadowAware(editable, node) &&
    !(exclude && exclude !== editable && containsShadowAware(exclude, node)) &&
    !isNestedEditableOrInput(editable, node);

  if (owns(selection.anchorNode) || owns(selection.focusNode)) {
    return true;
  }

  const tree = editable.getRootNode() as Document | ShadowRoot;

  if (tree.nodeType !== tree.DOCUMENT_FRAGMENT_NODE) {
    return false;
  }

  const shadowRoots = shadowRootsAbove(editable);
  const composedSelection = selection as Selection & {
    getComposedRanges?: (
      ...args: ReadonlyArray<
        ShadowRoot | { shadowRoots?: readonly ShadowRoot[] }
      >
    ) => readonly AbstractRange[];
  };

  if (typeof composedSelection.getComposedRanges === 'function') {
    const composed = readComposedSelectionRange(
      editable,
      selection,
      shadowRoots
    );

    return (
      !!composed &&
      (owns(composed.startContainer) || owns(composed.endContainer))
    );
  }

  if (!readsSelectionAsHost(tree)) {
    return false;
  }

  const isRetargetedToHost = shadowRoots.some(
    (shadowRoot) =>
      selection.anchorNode === shadowRoot.host ||
      selection.focusNode === shadowRoot.host
  );

  if (!isRetargetedToHost) {
    return false;
  }

  if (selection.rangeCount > 0) {
    try {
      const range = readDOMSelectionRange(selection);
      const isHostRange = shadowRoots.some(
        (shadowRoot) =>
          range.startContainer === shadowRoot.host &&
          range.endContainer === shadowRoot.host
      );

      if (!isHostRange) {
        return owns(range.startContainer) || owns(range.endContainer);
      }
    } catch {
      return false;
    }
  }

  const recorded = readDOMSelectionRecord(tree)?.points;

  return !!recorded && (owns(recorded.anchor[0]) || owns(recorded.focus[0]));
};

export const shouldClearEditableDOMSelection = (
  editable: Element,
  editor?: object
) => {
  const focusElement =
    findFocusedNodeSelectionTarget(editable) ??
    findDOMRootRuntime(editable)?.nodeSelectionFocus() ??
    null;

  if (
    !canWriteDOMSelection(editable, editor) &&
    !(focusElement && isElementFocused(focusElement))
  ) {
    return false;
  }

  return isSelectionOwnedByEditable(
    editable,
    getSelection(editable.getRootNode() as Document | ShadowRoot),
    focusElement
  );
};

declare const DOM_SELECTION_SNAPSHOT_BRAND: unique symbol;

/**
 * Opaque snapshot of a live browser selection captured by `captureDOMSelection`,
 * redeemable once when clearing a temporary editable bridge.
 */
export type DOMSelectionSnapshot = Readonly<{
  readonly [DOM_SELECTION_SNAPSHOT_BRAND]: true;
}>;

const CAPTURED_DOM_SELECTIONS = new WeakMap<
  DOMSelectionSnapshot,
  Readonly<{ points: DOMSelectionPoints; tree: Document | ShadowRoot }>
>();

/**
 * Captures the live browser selection in `tree` as an unforgeable snapshot that
 * `clearEditableDOMSelection` can restore when tearing down a temporary bridge.
 */
export const captureDOMSelection = (
  tree: Document | ShadowRoot
): DOMSelectionSnapshot | null => {
  const points = readShadowAwareDOMSelectionPoints(tree, getSelection(tree));

  if (!points) return null;

  const snapshot = Object.freeze({}) as DOMSelectionSnapshot;

  CAPTURED_DOM_SELECTIONS.set(snapshot, Object.freeze({ points, tree }));

  return snapshot;
};

export type EditableDOMSelectionWritePolicy = 'editable' | 'focused';

export type EditableDOMSelectionClearPolicy = 'editable' | 'focused' | 'owned';

export type PublicWriteEditableDOMSelectionOptions = Readonly<{
  policy?: EditableDOMSelectionWritePolicy;
}>;

export type PublicClearEditableDOMSelectionOptions = Readonly<{
  policy?: EditableDOMSelectionClearPolicy;
  restore?: DOMSelectionSnapshot | null;
}>;

export type WriteEditableDOMSelectionOptions = Readonly<{
  beforeChange?: () => void;
  editor?: object;
  policy?: EditableDOMSelectionWritePolicy;
  record?: 'user' | 'write';
}>;

export type ClearEditableDOMSelectionOptions = Readonly<{
  beforeChange?: () => void;
  editor?: object;
  policy?: EditableDOMSelectionClearPolicy;
  restore?: DOMSelectionSnapshot | null;
}>;

export const canWriteEditableDOMSelection = (
  editable: Element,
  {
    editor,
    policy = 'editable',
  }: Readonly<{
    editor?: object;
    policy?: EditableDOMSelectionWritePolicy;
  }> = {}
): boolean =>
  policy === 'focused'
    ? isElementFocused(editable)
    : canWriteDOMSelection(editable, editor);

const isLiveSelectionTree = (node: Node): node is Document | ShadowRoot =>
  node.nodeType === 9 || node.nodeType === 11;

const isValidDOMPointOffset = ([node, offset]: readonly [Node, number]) => {
  if (!Number.isInteger(offset) || offset < 0) return false;

  const maxOffset =
    node.nodeType === 3 ||
    node.nodeType === 4 ||
    node.nodeType === 7 ||
    node.nodeType === 8
      ? (node as CharacterData).length
      : node.childNodes.length;

  return offset <= maxOffset;
};

export const writeEditableDOMSelection = (
  editable: Element,
  points: DOMSelectionPoints,
  {
    beforeChange,
    editor,
    policy = 'editable',
    record = 'write',
  }: WriteEditableDOMSelectionOptions = {}
): boolean => {
  const rootNode = editable.getRootNode();

  if (!editable.isConnected || !isLiveSelectionTree(rootNode)) return false;

  const tree = rootNode;
  const isAllowed = () =>
    editable.isConnected &&
    editable.getRootNode() === tree &&
    canWriteEditableDOMSelection(editable, { editor, policy }) &&
    points.anchor[0].getRootNode() === tree &&
    points.focus[0].getRootNode() === tree &&
    isValidDOMPointOffset(points.anchor) &&
    isValidDOMPointOffset(points.focus) &&
    isNodeOwnedByEditable(editable, points.anchor[0]) &&
    isNodeOwnedByEditable(editable, points.focus[0]);

  if (!isAllowed()) return false;

  const changed = changeDOMSelection(tree, points, beforeChange, isAllowed);

  if (!changed) return false;
  if (record === 'user') forgetDOMSelectionRecord(tree);

  return true;
};

export const clearEditableDOMSelection = (
  editable: Element,
  {
    beforeChange,
    editor,
    policy = 'editable',
    restore = null,
  }: ClearEditableDOMSelectionOptions = {}
): boolean => {
  const rootNode = editable.getRootNode();

  if (!editable.isConnected || !isLiveSelectionTree(rootNode)) return false;

  const tree = rootNode;
  const isAllowed = () => {
    if (!editable.isConnected || editable.getRootNode() !== tree) return false;

    const focusElement =
      findFocusedNodeSelectionTarget(editable) ??
      findDOMRootRuntime(editable)?.nodeSelectionFocus() ??
      null;
    const selection = getSelection(tree);

    return policy === 'owned'
      ? isSelectionOwnedByEditable(editable, selection, focusElement)
      : policy === 'focused'
        ? isElementFocused(editable) &&
          isSelectionOwnedByEditable(editable, selection, focusElement)
        : shouldClearEditableDOMSelection(editable, editor);
  };
  const captured = restore ? CAPTURED_DOM_SELECTIONS.get(restore) : undefined;
  const canRestore = () =>
    !!captured &&
    captured.tree === tree &&
    isElementFocused(editable) &&
    captured.points.anchor[0].isConnected &&
    captured.points.focus[0].isConnected &&
    captured.points.anchor[0].getRootNode() === tree &&
    captured.points.focus[0].getRootNode() === tree &&
    isValidDOMPointOffset(captured.points.anchor) &&
    isValidDOMPointOffset(captured.points.focus);
  const nextPoints = captured && canRestore() ? captured.points : null;
  const canCommit = () => isAllowed() && (nextPoints === null || canRestore());

  if (!canCommit()) return false;

  const changed = changeDOMSelection(tree, nextPoints, beforeChange, canCommit);

  if (changed && restore) {
    CAPTURED_DOM_SELECTIONS.delete(restore);
  }

  return changed;
};

export const writePublicEditableDOMSelection = (
  editable: Element,
  points: DOMSelectionPoints,
  options?: PublicWriteEditableDOMSelectionOptions
): boolean =>
  writeEditableDOMSelection(editable, points, {
    policy: options?.policy,
  });

export const clearPublicEditableDOMSelection = (
  editable: Element,
  options?: PublicClearEditableDOMSelectionOptions
): boolean =>
  clearEditableDOMSelection(editable, {
    policy: options?.policy,
    restore: options?.restore,
  });

export const resolveInnermostElementAtPoint = (
  root: Document | ShadowRoot,
  x: number,
  y: number
) => {
  if (typeof root.elementFromPoint !== 'function') return null;

  let element = root.elementFromPoint(x, y);

  for (
    let inner = element && shadowRootOf(element)?.elementFromPoint?.(x, y);
    inner && inner !== element;
    inner = shadowRootOf(element)?.elementFromPoint?.(x, y)
  ) {
    element = inner;
  }

  return element;
};

// A shadow host or a frame is its tree's focused element while focus sits
// inside it, so only the chain down from the top document reaches the element
// that holds focus.
const focusedElementOf = (
  top: Document,
  extraShadowRoots?: ReadonlyMap<Element, ShadowRoot>
) => {
  let element = top.activeElement;

  while (element) {
    const inner =
      (shadowRootOf(element) ?? extraShadowRoots?.get(element))
        ?.activeElement ??
      (element as Partial<HTMLIFrameElement>).contentDocument?.activeElement;

    if (!inner) return element;
    element = inner;
  }

  return null;
};

export const focusedElementOnPage = (node: Node) => {
  let extraShadowRoots: Map<Element, ShadowRoot> | undefined;
  const addShadow = (shadowRoot: ShadowRoot) => {
    if (!shadowRootOf(shadowRoot.host)) {
      extraShadowRoots ??= new Map();
      extraShadowRoots.set(shadowRoot.host, shadowRoot);
    }
  };
  if (
    node.parentNode &&
    'host' in node.parentNode &&
    node.parentNode.nodeType === node.DOCUMENT_FRAGMENT_NODE
  ) {
    addShadow(node.parentNode as ShadowRoot);
  }
  const element =
    'host' in node && node.nodeType === node.DOCUMENT_FRAGMENT_NODE
      ? (addShadow(node as ShadowRoot), (node as ShadowRoot).host)
      : asShadowElement(node);

  if (element) {
    for (const shadowRoot of shadowRootsAbove(element)) {
      addShadow(shadowRoot);
    }
  }

  return focusedElementOf(
    pageOf(node.ownerDocument ?? (node as Document)),
    extraShadowRoots
  );
};

export const isFocusInsideElement = (container: Element): boolean => {
  let current: Element | null = focusedElementOnPage(container);

  while (current) {
    if (current === container || containsShadowAware(container, current)) {
      return true;
    }

    const frame = current.ownerDocument.defaultView?.frameElement ?? null;

    current = frame;
  }

  return false;
};

export type RootBoundaryEventInfo = Readonly<{
  inRoot: boolean;
  target: EventTarget | null;
}>;

export type ObserveRootBoundaryEventOptions = Readonly<{
  capture?: boolean;
  filter?: 'all' | 'inside' | 'outside';
  scope?: 'document' | 'window';
}>;

const isEventInsideRoot = (
  root: Element,
  event: Event,
  seen?: WeakSet<Event>
): boolean => {
  if (seen?.has(event)) return true;

  const path =
    typeof event.composedPath === 'function' ? event.composedPath() : [];

  return (
    path.includes(root) ||
    (isDOMNode(event.target) && containsShadowAware(root, event.target))
  );
};

export const getEventTargetInRoot = (
  root: Element,
  event: Event
): EventTarget | null => {
  const path =
    typeof event.composedPath === 'function' ? event.composedPath() : [];

  return path.includes(root) ? (path[0] ?? event.target) : event.target;
};

const isSlottedIntoShadowRoot = (
  shadowRoot: ShadowRoot,
  target: EventTarget | null
): boolean => {
  if (!isDOMNode(target)) return false;

  const slots = shadowRoot.querySelectorAll('slot');

  if (slots.length === 0) return false;

  for (const slot of slots) {
    for (const assigned of slot.assignedNodes({ flatten: true })) {
      if (assigned === target || containsShadowAware(assigned, target)) {
        return true;
      }
    }
  }

  return false;
};

type BoundarySubscriber = {
  active: boolean;
  filter: 'all' | 'inside' | 'outside';
  listener: (event: Event, info: RootBoundaryEventInfo) => void;
  order: number;
  root: HTMLElement;
};

type SharedBoundaryHub = {
  dispatch: (event: Event) => void;
  insideByRoot: Map<HTMLElement, Set<BoundarySubscriber>>;
  ordered: Set<BoundarySubscriber>;
  outsideOrAll: Set<BoundarySubscriber>;
};

let nextBoundarySubscriberOrder = 0;

const SHARED_BOUNDARY_HUBS = new WeakMap<
  EventTarget,
  Map<string, SharedBoundaryHub>
>();

const findInheritedDescriptor = (
  target: object,
  key: PropertyKey
): PropertyDescriptor | undefined => {
  for (
    let cursor = Object.getPrototypeOf(target) as object | null;
    cursor !== null;
    cursor = Object.getPrototypeOf(cursor) as object | null
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(cursor, key);

    if (descriptor) return descriptor;
  }

  return undefined;
};

const runWithImmediateStopTracking = (
  event: Event,
  trackStop: boolean,
  invoke: (isStopped: () => boolean) => void
) => {
  if (!trackStop) {
    invoke(() => false);

    return;
  }

  let immediateStopped = false;
  const ownDescriptor = Object.getOwnPropertyDescriptor(
    event,
    'stopImmediatePropagation'
  );
  const canRedefine = ownDescriptor
    ? ownDescriptor.configurable === true
    : Object.isExtensible(event);
  const canOverwriteData =
    !canRedefine &&
    ownDescriptor !== undefined &&
    Object.hasOwn(ownDescriptor, 'value') &&
    ownDescriptor.writable === true;

  if (!canRedefine && !canOverwriteData) {
    invoke(() => false);

    return;
  }

  const resolvedDescriptor =
    ownDescriptor ?? findInheritedDescriptor(event, 'stopImmediatePropagation');
  const resolvedGetter = resolvedDescriptor
    ? (Reflect.get(resolvedDescriptor, 'get') as (() => unknown) | undefined)
    : undefined;
  const original =
    resolvedGetter || !resolvedDescriptor
      ? undefined
      : Object.hasOwn(resolvedDescriptor, 'value')
        ? resolvedDescriptor.value
        : undefined;

  if (!resolvedGetter && typeof original !== 'function') {
    invoke(() => false);

    return;
  }

  const wrapper = function wrapper(this: Event) {
    const targetFn = resolvedGetter
      ? Reflect.apply(resolvedGetter, this, [])
      : original;

    if (typeof targetFn !== 'function') {
      throw new TypeError('stopImmediatePropagation is not a function');
    }
    Reflect.apply(targetFn, this, []);
    if (this === event) {
      immediateStopped = true;
    }
  };
  const patched = canRedefine
    ? Reflect.defineProperty(event, 'stopImmediatePropagation', {
        configurable: true,
        value: wrapper,
        writable: true,
      })
    : Reflect.defineProperty(event, 'stopImmediatePropagation', {
        value: wrapper,
      });

  if (!patched) {
    invoke(() => false);

    return;
  }

  try {
    invoke(() => immediateStopped);
  } finally {
    if (ownDescriptor) {
      if (canRedefine) {
        Reflect.defineProperty(
          event,
          'stopImmediatePropagation',
          ownDescriptor
        );
      } else {
        Reflect.defineProperty(event, 'stopImmediatePropagation', {
          value: ownDescriptor.value,
        });
      }
    } else {
      Reflect.deleteProperty(event, 'stopImmediatePropagation');
    }
  }
};

const reportHubError = (error: unknown) => {
  queueMicrotask(() => {
    throw error;
  });
};

const isShadowRootLike = (node: Node): node is ShadowRoot =>
  node.nodeType === 11 && 'host' in node;

const subscribeSharedBoundaryEvent = (
  target: EventTarget,
  type: string,
  capture: boolean,
  subscriber: BoundarySubscriber
): (() => void) => {
  let byKey = SHARED_BOUNDARY_HUBS.get(target);

  if (!byKey) {
    byKey = new Map();
    SHARED_BOUNDARY_HUBS.set(target, byKey);
  }

  const key = `${type}:${capture ? '1' : '0'}`;
  let hub = byKey.get(key);

  if (!hub) {
    const insideByRoot = new Map<HTMLElement, Set<BoundarySubscriber>>();
    const ordered = new Set<BoundarySubscriber>();
    const outsideOrAll = new Set<BoundarySubscriber>();

    const dispatch = (event: Event) => {
      if (ordered.size === 0) return;

      const path =
        typeof event.composedPath === 'function' ? event.composedPath() : [];

      if (outsideOrAll.size === 0) {
        const matched: BoundarySubscriber[] = [];
        const seen = new Set<BoundarySubscriber>();
        const eventTarget = path[0] ?? event.target;

        if (path.length > 0) {
          for (const node of path) {
            const set = insideByRoot.get(node as HTMLElement);

            if (set) {
              for (const sub of set) {
                if (!seen.has(sub)) {
                  seen.add(sub);
                  matched.push(sub);
                }
              }
            }
          }
        }
        if (
          isDOMNode(event.target) &&
          (path.length === 0 || !path.includes(event.target))
        ) {
          let cursor: Node | null = event.target;

          while (cursor) {
            const set = insideByRoot.get(cursor as HTMLElement);

            if (set) {
              for (const sub of set) {
                if (!seen.has(sub)) {
                  seen.add(sub);
                  matched.push(sub);
                }
              }
            }
            const nextParent: Node | null = cursor.parentNode;

            cursor =
              nextParent ?? (isShadowRootLike(cursor) ? cursor.host : null);
          }
        }

        if (matched.length === 0) return;
        if (matched.length > 1) {
          matched.sort((a, b) => a.order - b.order);
        }

        runWithImmediateStopTracking(event, matched.length > 1, (isStopped) => {
          for (const sub of matched) {
            if (isStopped()) break;

            if (!sub.active) continue;
            try {
              sub.listener(event, { inRoot: true, target: eventTarget });
            } catch (error) {
              if (matched.length === 1) throw error;
              reportHubError(error);
            }
          }
        });

        return;
      }

      const pathSet =
        path.length > 0 && ordered.size > 1 ? new Set(path) : null;
      const domTarget = isDOMNode(event.target) ? event.target : null;
      const targetRootNode = domTarget ? domTarget.getRootNode() : null;
      const snapshot = [...ordered];

      runWithImmediateStopTracking(event, snapshot.length > 1, (isStopped) => {
        for (const sub of snapshot) {
          if (isStopped()) break;

          if (!sub.active) continue;
          const inPath = pathSet
            ? pathSet.has(sub.root)
            : path.length > 0 && path.includes(sub.root);
          const inRoot =
            inPath ||
            (domTarget !== null &&
              (targetRootNode === sub.root.getRootNode()
                ? sub.root.contains(domTarget)
                : containsShadowAware(sub.root, domTarget)));

          if (sub.filter === 'inside' && !inRoot) continue;
          if (sub.filter === 'outside' && inRoot) continue;

          const resolvedTarget = inRoot
            ? (path[0] ?? event.target)
            : event.target;

          try {
            sub.listener(event, { inRoot, target: resolvedTarget });
          } catch (error) {
            if (snapshot.length === 1) throw error;
            reportHubError(error);
          }
        }
      });
    };

    hub = { dispatch, insideByRoot, ordered, outsideOrAll };
    target.addEventListener(type, dispatch, capture);
    byKey.set(key, hub);
  }

  hub.ordered.add(subscriber);
  if (subscriber.filter === 'inside') {
    let byRoot = hub.insideByRoot.get(subscriber.root);

    if (!byRoot) {
      byRoot = new Set();
      hub.insideByRoot.set(subscriber.root, byRoot);
    }
    byRoot.add(subscriber);
  } else {
    hub.outsideOrAll.add(subscriber);
  }

  return () => {
    if (!subscriber.active) return;
    subscriber.active = false;
    hub.ordered.delete(subscriber);
    if (subscriber.filter === 'inside') {
      const byRoot = hub.insideByRoot.get(subscriber.root);

      if (byRoot) {
        byRoot.delete(subscriber);
        if (byRoot.size === 0) {
          hub.insideByRoot.delete(subscriber.root);
        }
      }
    } else {
      hub.outsideOrAll.delete(subscriber);
    }
    if (hub.ordered.size === 0 && byKey.get(key) === hub) {
      target.removeEventListener(type, hub.dispatch, capture);
      byKey.delete(key);
    }
  };
};

export const observeRootBoundaryEvent = <K extends keyof DocumentEventMap>(
  root: HTMLElement,
  type: K,
  listener: (event: DocumentEventMap[K], info: RootBoundaryEventInfo) => void,
  {
    capture = true,
    filter = 'all',
    scope = 'document',
  }: ObserveRootBoundaryEventOptions = {}
): (() => void) => {
  const { ownerDocument } = root;
  const outerTarget: EventTarget | null =
    scope === 'window' ? ownerDocument.defaultView : ownerDocument;

  if (!outerTarget) return () => {};

  const allShadowRoots = shadowRootsAbove(root);
  const closedRoots = allShadowRoots.filter(
    (shadowRoot) => shadowRoot.mode === 'closed'
  );

  if (filter === 'inside') {
    const insideTarget: EventTarget = allShadowRoots[0] ?? outerTarget;

    return subscribeSharedBoundaryEvent(insideTarget, type, capture, {
      active: true,
      filter: 'inside',
      listener: listener as (event: Event, info: RootBoundaryEventInfo) => void,
      order: (nextBoundarySubscriberOrder += 1),
      root,
    });
  }

  if (closedRoots.length === 0) {
    return subscribeSharedBoundaryEvent(outerTarget, type, capture, {
      active: true,
      filter,
      listener: listener as (event: Event, info: RootBoundaryEventInfo) => void,
      order: (nextBoundarySubscriberOrder += 1),
      root,
    });
  }

  const emit = (event: Event, inRoot: boolean, target: EventTarget | null) => {
    if (filter === 'outside' && inRoot) return;
    listener(event as DocumentEventMap[K], { inRoot, target });
  };

  const innermostRoot = allShadowRoots[0];

  if (!capture) {
    const insideTargets = new WeakMap<Event, EventTarget | null>();
    const resetOnOuterCapture = (event: Event) => {
      insideTargets.delete(event);
    };
    const markInside = (event: Event) => {
      if (isEventInsideRoot(root, event)) {
        const path =
          typeof event.composedPath === 'function' ? event.composedPath() : [];

        insideTargets.set(event, path[0] ?? event.target);
      }
    };
    const handleBubble = (event: Event) => {
      const hasInside = insideTargets.has(event);
      const insideTarget = insideTargets.get(event) ?? null;

      insideTargets.delete(event);
      const inRoot = hasInside || isEventInsideRoot(root, event);
      const target = hasInside
        ? (insideTarget ?? event.target)
        : getEventTargetInRoot(root, event);

      emit(event, inRoot, target);
    };

    outerTarget.addEventListener(type, resetOnOuterCapture, true);
    innermostRoot.addEventListener(type, markInside, true);
    outerTarget.addEventListener(type, handleBubble, false);

    return () => {
      outerTarget.removeEventListener(type, resetOnOuterCapture, true);
      innermostRoot.removeEventListener(type, markInside, true);
      outerTarget.removeEventListener(type, handleBubble, false);
    };
  }

  const outerToInnerClosed = [...closedRoots].reverse();
  const levels: EventTarget[] = [outerTarget, ...outerToInnerClosed];
  const handled = new WeakSet<Event>();
  const cleanups: Array<() => void> = [];

  for (let index = 0; index < levels.length; index += 1) {
    const levelTarget = levels[index];
    const nextClosed = outerToInnerClosed[index] ?? null;

    if (nextClosed) {
      const nextHost = nextClosed.host;
      const handleLevelCapture = (event: Event) => {
        if (index === 0) {
          handled.delete(event);
        }
        if (handled.has(event)) return;

        const path =
          typeof event.composedPath === 'function' ? event.composedPath() : [];
        const deepestTarget = path[0] ?? event.target;

        if (
          deepestTarget === nextHost ||
          (path.includes(nextHost) &&
            isSlottedIntoShadowRoot(nextClosed, deepestTarget))
        ) {
          return;
        }

        if (event.composed) {
          handled.add(event);
        }
        emit(event, false, deepestTarget);
      };
      const handleHostFallback = (event: Event) => {
        if (handled.has(event)) return;

        const path =
          typeof event.composedPath === 'function' ? event.composedPath() : [];

        if ((path[0] ?? event.target) !== nextHost) return;

        if (event.composed) {
          handled.add(event);
        }
        emit(event, false, event.target);
      };

      levelTarget.addEventListener(type, handleLevelCapture, true);
      nextHost.addEventListener(type, handleHostFallback, false);
      cleanups.push(() => {
        levelTarget.removeEventListener(type, handleLevelCapture, true);
        nextHost.removeEventListener(type, handleHostFallback, false);
      });
    } else {
      const handleInnermostCapture = (event: Event) => {
        if (handled.has(event)) return;
        if (event.composed) {
          handled.add(event);
        }

        const path =
          typeof event.composedPath === 'function' ? event.composedPath() : [];
        const inRoot =
          path.includes(root) ||
          (isDOMNode(event.target) && containsShadowAware(root, event.target));

        emit(event, inRoot, inRoot ? (path[0] ?? event.target) : event.target);
      };

      levelTarget.addEventListener(type, handleInnermostCapture, true);
      cleanups.push(() => {
        levelTarget.removeEventListener(type, handleInnermostCapture, true);
      });
    }
  }

  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
};

export const movedFocusElsewhere = (
  element: Element,
  before: Element | null,
  after: Element | null
) => {
  if (
    !after ||
    after === before ||
    after === element ||
    (containsShadowAware(element, after) &&
      !isNestedEditableOrInput(element, after))
  ) {
    return false;
  }

  return !isInactivePageFocus(element, after);
};

const outerElementOf = (element: Element) => {
  if (element.parentElement) return element.parentElement;

  const parent = element.parentNode;

  return parent && 'host' in parent
    ? (parent as ShadowRoot).host
    : (element.ownerDocument.defaultView?.frameElement ?? null);
};

const focusedView = (
  mounted: MountedViews,
  matches: (view: AnyEditor) => boolean
) => {
  let found: AnyEditor | null = null;

  for (const [top, runtimes] of mounted.topDocuments) {
    let extraShadowRoots: Map<Element, ShadowRoot> | undefined;

    for (const runtime of runtimes) {
      const root = runtime.rootRef.current;

      if (!root) continue;
      for (const shadowRoot of shadowRootsAbove(root)) {
        if (!shadowRootOf(shadowRoot.host)) {
          extraShadowRoots ??= new Map();
          extraShadowRoots.set(shadowRoot.host, shadowRoot);
        }
      }
    }

    for (
      let element = focusedElementOf(top, extraShadowRoots);
      element;
      element = outerElementOf(element)
    ) {
      const view = DOM_ROOT_RUNTIME_BY_ROOT.get(element as HTMLElement)?.editor;

      if (!view || !mounted.views.has(view) || !matches(view)) continue;
      if (found && found !== view) return null;
      found = view;
      break;
    }
  }

  return found;
};

const pickView = (
  mounted: MountedViews,
  matches: (view: AnyEditor) => boolean
) => onlyView(mounted.views, matches) ?? focusedView(mounted, matches);

export type DOMReachRequest = Readonly<{
  root?: RootKey;
}>;

const reachOwnView = (
  mounted: MountedViews,
  handle: Editor,
  presentation: ViewPresentation,
  request: DOMReachRequest
) => {
  const root = getEditorRuntimeRoot(handle);

  if (request.root !== undefined && request.root !== root) return null;

  return pickView(
    mounted,
    (view) =>
      getOwnViewPresentation(view) === presentation &&
      getEditorRuntimeRoot(view) === root
  );
};

const reachFollowedView = (
  handle: Editor,
  target: ViewPolicyTarget,
  request: DOMReachRequest
) => {
  const root = getEditorRuntimeRoot(handle);

  if (request.root !== undefined && request.root !== root) return null;

  const view = target.current();

  return view && hasMountedDOMRoot(view) && getEditorRuntimeRoot(view) === root
    ? view
    : null;
};

const reachDocumentView = (
  mounted: MountedViews,
  handle: Editor,
  request: DOMReachRequest
) => {
  const root = request.root ?? getBaseCallRoot(handle);
  const caret = getCaretOwner(handle);
  const atRoot = (view: AnyEditor) => getEditorRuntimeRoot(view) === root;

  return caret && toInternalRoot(caret.root) === root
    ? pickView(
        mounted,
        (view) =>
          atRoot(view) && getOwnViewPresentation(view) === caret.presentation
      )
    : pickView(mounted, atRoot);
};

export const resolveDOMReach = (
  handle: object,
  request: DOMReachRequest = {}
): AnyEditor | null => {
  if (hasMountedDOMRoot(handle)) {
    return request.root === undefined ||
      request.root === getEditorRuntimeRoot(handle)
      ? handle
      : null;
  }

  if (!hasEditorRuntime(handle)) return null;

  const follows = getViewFollowTarget(handle);

  if (follows) return reachFollowedView(handle, follows, request);

  const owner = documentOf(handle);
  const mounted = MOUNTED_VIEWS_BY_DOCUMENT.get(owner);

  if (!mounted) return null;

  const presentation = getOwnViewPresentation(handle);

  if (presentation) return reachOwnView(mounted, handle, presentation, request);

  return handle === owner ? reachDocumentView(mounted, handle, request) : null;
};

export const resolveMountedViewForRoot = (
  handle: object,
  root: RootKey
): AnyEditor | null => {
  if (!hasEditorRuntime(handle)) return null;
  if (hasMountedDOMRoot(handle) && getEditorRuntimeRoot(handle) === root) {
    return handle;
  }

  const owner = documentOf(handle);
  const mounted = MOUNTED_VIEWS_BY_DOCUMENT.get(owner);

  if (!mounted) return null;

  const presentation = getOwnViewPresentation(handle);

  if (presentation) {
    return pickView(
      mounted,
      (view) =>
        getOwnViewPresentation(view) === presentation &&
        getEditorRuntimeRoot(view) === root
    );
  }

  return handle === owner ? reachDocumentView(mounted, handle, { root }) : null;
};

export const resolveDOMTargetView = (
  handle: object,
  node: Node | null
): AnyEditor | null => {
  if (hasMountedDOMRoot(handle)) return handle;

  const view = node ? findDOMRootRuntime(node)?.editor : null;

  if (!view || !hasEditorRuntime(handle)) return null;

  const presentation = getOwnViewPresentation(handle);

  if (
    presentation &&
    getOwnViewPresentation(view) === presentation &&
    getEditorRuntimeRoot(view) === getEditorRuntimeRoot(handle)
  ) {
    return view;
  }

  const follows = getViewFollowTarget(handle);

  if (follows) {
    const followed = reachFollowedView(handle, follows, {});

    return followed === view ? view : null;
  }

  if (presentation) return null;

  return handle === documentOf(handle) &&
    MOUNTED_VIEWS_BY_DOCUMENT.get(handle)?.views.has(view)
    ? view
    : null;
};

export const findEditorDOMRootRuntime = (
  editor: object
): DOMRootRuntime | null => {
  const activeRuntime = LAST_ACTIVE_DOM_ROOT_RUNTIME_BY_EDITOR.get(editor);

  if (
    activeRuntime?.connected &&
    activeRuntime.rootRef.current &&
    isRuntimeRootActive(activeRuntime)
  ) {
    return activeRuntime;
  }

  const runtimes = DOM_ROOT_RUNTIMES_BY_EDITOR.get(editor);

  if (runtimes?.size !== 1) return null;

  const runtime = runtimes.values().next().value;

  return runtime?.connected && runtime.rootRef.current ? runtime : null;
};

const findEditorDOMRootRuntimeOrLastActive = (
  editor: object
): DOMRootRuntime | null => {
  const runtime = findEditorDOMRootRuntime(editor);

  if (runtime) return runtime;

  const lastRuntime = LAST_ACTIVE_DOM_ROOT_RUNTIME_BY_EDITOR.get(editor);

  return lastRuntime?.connected && lastRuntime.rootRef.current
    ? lastRuntime
    : null;
};

/** Resolve the mounted DOM root that currently represents an editor. */
const getEditorDOMRoot = (editor: object): HTMLElement | null =>
  findEditorDOMRootRuntimeOrLastActive(editor)?.rootRef.current ?? null;

/** Undefined permits direct DOM setup; null means mounted roots are ambiguous. */
export const resolveMountedEditorDOMRoot = (
  editor: object
): HTMLElement | null | undefined =>
  DOM_ROOT_RUNTIMES_BY_EDITOR.has(editor)
    ? getEditorDOMRoot(editor)
    : undefined;

/**
 * Renderer-neutral lifecycle owner for one mounted DOM root.
 *
 * This type is available only through the package's internal entrypoint.
 */
export class DOMRootRuntime<TRoot extends HTMLElement = HTMLElement> {
  static readonly classifyBeforeInputIntent = classifyDOMBeforeInputIntent;

  static readonly isDestructiveInputCommand =
    isDOMInputDestructiveEditingCommand;

  static readonly isInputEditingEpochCommand = isDOMInputEditingEpochCommand;

  static readonly createDetachedInputRuntime = () =>
    new DOMInputRuntime({
      getGeneration: () => 0,
      getRoot: () => 'main',
    });

  static readonly resolveInputRuntime = (editor: AnyEditor) => {
    const mountedRuntime = findEditorDOMRootRuntime(editor);

    if (mountedRuntime) return mountedRuntime.domInputRuntime;

    const detachedRuntime =
      DETACHED_DOM_INPUT_RUNTIME_BY_EDITOR.get(editor) ??
      DOMRootRuntime.createDetachedInputRuntime();

    DETACHED_DOM_INPUT_RUNTIME_BY_EDITOR.set(editor, detachedRuntime);

    return detachedRuntime;
  };

  static readonly resolveInputRepairPolicy = resolveDOMInputRepairPolicy;

  static readonly resolveInputKernelState = resolveDOMInputKernelState;

  static readonly resolveInputSelectionChangeOwnership =
    resolveDOMInputSelectionChangeOwnership;

  static readonly resolveInputSelectionPolicy = resolveDOMInputSelectionPolicy;

  static readonly resolveInputTransition = resolveDOMInputTransition;

  readonly adapter: object;

  readonly domCoverage: DOMCoverageSession;

  readonly domInputRuntime: DOMInputRuntime;

  private readonly pendingReconnectSchedules: Array<{
    active: boolean;
    callback: (frameTime?: number) => void;
    cancelReal: (() => void) | null;
    label: string;
    phase: DOMPhase;
    scheduleOptions: DOMPhaseScheduleOptions | undefined;
  }> = [];

  private reconnectClearQueued = false;

  readonly domPhaseScheduler: DOMPhaseScheduler;

  readonly rootRef: MutableCell<TRoot | null> = { current: null };

  connected = false;

  readonly isComposing: () => boolean;

  readonly isReadOnly?: () => boolean;

  readonly isSelectionHeld: () => boolean;

  readonly exportSelection: (
    options?: DOMRootSelectionExportOptions
  ) => boolean | undefined;

  readonly expandAtomicCutRange: (range: Range) => Range;

  readonly hasReplacedRange: (range: Range) => boolean;

  readonly focusSelection: (root: HTMLElement) => boolean;

  readonly isOwnedInputTarget: (target: Node) => boolean;

  readonly nodeSelectionFocus: () => HTMLElement | null;

  generation = 0;

  private facts: ResolvedDOMRootFacts | null = null;

  private readonly factListeners = new Set<() => void>();

  private readonly layoutListeners = new Set<() => void>();

  private readonly disposables = new Map<string, () => void>();

  readonly editor: AnyEditor;

  private readonly _opts: DOMRootRuntimeOptions<TRoot>;

  private _obs: DOMIntegrityObserver | null = null;

  private _own: DOMSyncMutationOwnership | null = null;

  private _active = false;

  private destroyed = false;

  private schedulerImplementation: DOMPhaseScheduler | null = null;

  private registeredTopDocument: Document | null = null;

  private rootInputActivationCleanup: (() => void) | null = null;

  private uninstallDOMPhaseScheduler: (() => void) | null = null;

  constructor(options: DOMRootRuntimeOptions<TRoot>) {
    this.isComposing = options.isComposing;
    this.isReadOnly = options.isReadOnly;
    this.isSelectionHeld = options.isSelectionHeld ?? (() => false);
    this.exportSelection = options.exportSelection ?? (() => undefined);
    this.expandAtomicCutRange =
      options.expandAtomicCutRange ?? ((range) => range);
    this.hasReplacedRange = options.hasReplacedRange ?? (() => false);
    this.focusSelection = options.focusSelection ?? (() => false);
    this.isOwnedInputTarget = options.isOwnedInputTarget ?? (() => false);
    this.nodeSelectionFocus = options.nodeSelectionFocus ?? (() => null);
    this.adapter = options.adapter;
    this.editor = options.editor;
    this._opts = options;
    this.domCoverage = createDOMCoverageSession(
      options.editor,
      () => this.rootRef.current,
      options.onRegisterBoundary
    );
    this.domInputRuntime = new DOMInputRuntime({
      getGeneration: () => this.generation,
      getRoot: () =>
        this.rootRef.current?.getAttribute('data-editor-root') ?? 'main',
    });
    this.ensureObserverInstances();
    this.domPhaseScheduler = {
      destroy: () => {
        this.destroyScheduler();
      },
      diagnostics: () =>
        this.schedulerImplementation?.diagnostics() ??
        (this.destroyed
          ? EMPTY_SCHEDULER_DIAGNOSTICS
          : this.ensureScheduler().diagnostics()),
      flush: () => this.schedulerImplementation?.flush(),
      pending: () => this.schedulerImplementation?.pending() ?? 0,
      schedule: (phase, label, callback, scheduleOptions) => {
        if (this.destroyed) {
          const entry: (typeof this.pendingReconnectSchedules)[number] = {
            active: true,
            callback,
            cancelReal: null,
            label,
            phase,
            scheduleOptions,
          };

          this.pendingReconnectSchedules.push(entry);
          if (!this.reconnectClearQueued) {
            this.reconnectClearQueued = true;
            queueMicrotask(() => {
              this.reconnectClearQueued = false;
              if (this.destroyed) this.pendingReconnectSchedules.length = 0;
            });
          }

          return () => {
            entry.active = false;
            entry.cancelReal?.();
            entry.cancelReal = null;
          };
        }
        const scheduler = this.ensureScheduler();
        const { generation } = this;
        const scheduledCallback = (frameTime?: number) => {
          if (generation !== this.generation) return;

          if (phase === 'dom-write' && this._obs) {
            this._obs.runOwned('scheduler', () => {
              callback(frameTime);
            });
          } else {
            callback(frameTime);
          }
        };

        return scheduler.schedule(
          phase,
          label,
          scheduledCallback,
          scheduleOptions
        );
      },
    };
  }

  private ensureScheduler(): DOMPhaseScheduler {
    if (!this.schedulerImplementation) {
      this.schedulerImplementation = this.createScheduler();
      if (
        this.connected &&
        this.rootRef.current &&
        !this.uninstallDOMPhaseScheduler
      ) {
        this.installDOMPhaseScheduler();
        notifyEditorDOMScopeListeners(this.editor);
      }
    }

    return this.schedulerImplementation;
  }

  private ensureObserverInstances(): DOMIntegrityObserver {
    const own = this.domSyncMutationOwnership;
    if (!this._obs) {
      const o = this._opts;

      this._obs = new DOMIntegrityObserver({
        readSelection: (root) =>
          readEditableDOMSelectionPoints(
            root,
            getSelection(root.getRootNode() as Document | ShadowRoot)
          ),
        writeSelection: (root, points) =>
          writeEditableDOMSelection(root, points, { editor: this.editor }),
        getAndroidMutationHandler: o.getAndroidMutationHandler,
        isAndroidMutationOwned: o.isAndroidMutationOwned,
        isCanonicalTextMutation: o.isCanonicalTextMutation,
        isComposing: o.isComposing,
        ...(o.compositionLine ? { compositionLine: o.compositionLine } : {}),
        ...(o.isCompositionLeasedMutation
          ? { isCompositionLeasedMutation: o.isCompositionLeasedMutation }
          : {}),
        ...(o.maxRepairPassesPerFrame === undefined
          ? {}
          : { maxRepairPassesPerFrame: o.maxRepairPassesPerFrame }),
        consumeOwnedMutation: (mutation) => own.consume(mutation),
        onDOMChange: this.publishLayout,
        onRepair: o.onRepair,
        resolvePath: o.resolvePath,
        schedule: (callback, scheduleOptions) =>
          this.destroyed
            ? NOOP_CANCEL
            : this.ensureScheduler().schedule(
                'dom-write',
                'dom-integrity-repair',
                callback,
                scheduleOptions
              ),
      });
    }

    return this._obs;
  }

  get domIntegrityObserver(): DOMIntegrityObserver {
    if (this.connected && this.rootRef.current && !this._active) {
      this.activateInteractive();
    }

    return this.ensureObserverInstances();
  }

  get domSyncMutationOwnership(): DOMSyncMutationOwnership {
    return (this._own ??= new DOMSyncMutationOwnership(
      (phase, label, callback, scheduleOptions) =>
        this.destroyed
          ? NOOP_CANCEL
          : this.ensureScheduler().schedule(
              phase,
              label,
              callback,
              scheduleOptions
            )
    ));
  }

  activateInteractive() {
    if (!this.connected || this._active) return;

    this._active = true;
    this.ensureScheduler();
    if (!this.uninstallDOMPhaseScheduler) {
      this.installDOMPhaseScheduler();
      notifyEditorDOMScopeListeners(this.editor);
    }
    const observer = this.ensureObserverInstances();

    this._own?.connect(this.rootRef.current);
    observer.connect(this.rootRef.current);
  }

  wake() {
    if (this._opts.onWake) {
      this._opts.onWake();
      return;
    }
    this.activateInteractive();
  }

  connect() {
    if (this.connected) return;

    this.destroyed = false;
    this.connected = true;
    const activationError = activateDOMRootRuntimeSteps([
      () => this.installDOMPhaseScheduler(),
      () => this.registerRootOwner(),
      () => {
        const observer = this.ensureObserverInstances();

        this._own?.connect(this.rootRef.current);
        observer.connect(this.rootRef.current);
      },
      () => this._opts.afterRootMount?.(this.rootRef.current),
    ]);

    if (!activationError) {
      if (this.pendingReconnectSchedules.length > 0) {
        const queued = this.pendingReconnectSchedules.splice(0);

        for (const entry of queued) {
          if (!entry.active) continue;
          const cancelReal = this.domPhaseScheduler.schedule(
            entry.phase,
            entry.label,
            (frameTime) => {
              if (!entry.active) return;
              entry.cancelReal = null;
              entry.callback(frameTime);
            },
            entry.scheduleOptions
          );

          if (entry.active) {
            entry.cancelReal = cancelReal;
          } else {
            cancelReal();
          }
        }
      }
      return;
    }

    this.connected = false;
    this._active = false;
    this.generation += 1;
    captureDOMRootRuntimeSteps([
      () => this._opts.beforeRootTeardown?.(this.rootRef.current),
      () => this.unregisterRootOwner(),
      () => this.domInputRuntime.reset(),
      () => this._obs?.destroy(),
      () => this._own?.destroy(),
      () => this.destroyScheduler(),
    ]);
    // oxlint-disable-next-line typescript/only-throw-error -- Activation rollback must preserve the host-owned failure value unchanged.
    throw activationError;
  }

  destroy() {
    if (this.destroyed) return;

    const disposables = [...this.disposables.values()];

    this.destroyed = true;
    this.connected = false;
    this._active = false;
    this.generation += 1;
    this.pendingReconnectSchedules.length = 0;
    this.disposables.clear();
    runAllDOMRootRuntimeSteps([
      () => this._opts.beforeRootTeardown?.(this.rootRef.current),
      () => this.unregisterRootOwner(),
      () => {
        this.rootRef.current = null;
        this.facts = null;
      },
      () => this.domInputRuntime.reset(),
      () => this._obs?.destroy(),
      () => this._own?.destroy(),
      () => runAllDOMRootRuntimeSteps(disposables),
      () => this.domCoverage.destroy(),
      () => this._opts.onDestroy?.(),
      () => this.destroyScheduler(),
    ]);
  }

  diagnostics(): DOMIntegrityDiagnostics {
    return this.ensureObserverInstances().diagnostics();
  }

  get isAndroidHost() {
    return this.facts?.platform === 'android';
  }

  get isAppleHost() {
    return this.facts?.platform === 'apple';
  }

  get isGeckoHost() {
    return this.facts?.engine === 'gecko';
  }

  get isWebKitHost() {
    return this.facts?.engine === 'webkit';
  }

  get supportsBeforeInput() {
    return this.facts?.beforeInput ?? true;
  }

  hasHostQuirk(quirk: DOMRootQuirk) {
    return this.facts?.quirks.has(quirk) ?? false;
  }

  holdsFocus() {
    const root = this.rootRef.current;
    const top = this.registeredTopDocument;

    if (!root || !top) return false;

    for (
      let element = focusedElementOnPage(root);
      element;
      element = outerElementOf(element)
    ) {
      if (DOM_ROOT_RUNTIME_BY_ROOT.has(element as HTMLElement)) {
        return element === root;
      }
    }

    return false;
  }

  get lastActive(): boolean {
    return Object.is(
      LAST_ACTIVE_DOM_ROOT_RUNTIME_BY_EDITOR.get(this.editor),
      this
    );
  }

  readonly subscribeHostFacts = (listener: () => void) => {
    this.factListeners.add(listener);

    return () => {
      this.factListeners.delete(listener);
    };
  };

  readonly subscribeLayout = (listener: () => void) => {
    this.layoutListeners.add(listener);

    return () => {
      this.layoutListeners.delete(listener);
    };
  };

  installDisposable(key: string, dispose: () => void) {
    this.releaseDisposable(key);
    this.disposables.set(key, dispose);

    return () => {
      if (this.disposables.get(key) !== dispose) return;

      this.disposables.delete(key);
      dispose();
    };
  }

  prepareHostCommit(activeOnly = false): boolean {
    if (activeOnly && !this._obs && !this._own) return false;
    this._obs?.pauseForHostCommit();
    this._own?.pauseForHostCommit();

    return true;
  }

  completeHostCommit() {
    this._own?.resumeAfterHostCommit();
    this._obs?.resumeAfterHostCommit();
  }

  claimHostCommit() {
    this._obs?.discardPending('host');
  }

  releaseDisposable(key: string) {
    const dispose = this.disposables.get(key);

    if (!dispose) return;

    this.disposables.delete(key);
    dispose();
  }

  isRunningOwnedDOMMutation(owner: DOMIntegrityMutationOwner): boolean {
    return this._obs?.isRunningOwned(owner) ?? false;
  }

  runOwnedDOMMutation<T>(
    owner: DOMIntegrityMutationOwner,
    callback: () => T
  ): T {
    return this._obs ? this._obs.runOwned(owner, callback) : callback();
  }

  runUnobservedDOMMutation<T>(callback: () => T): T {
    const own = this._own;
    const obs = this._obs;

    return own && obs
      ? own.runUnmarked(() => obs.runUnobserved(callback))
      : callback();
  }

  private syncObservers(root: TRoot | null) {
    this._own?.setRoot(root);
    this._obs?.setRoot(root);
  }

  setRoot(root: TRoot | null) {
    if (this.rootRef.current === root) return;

    const previousRoot = this.rootRef.current;
    const previousFacts = this.facts;
    const previousDestroyed = this.destroyed;

    if (previousRoot !== null) {
      this.generation += 1;
    }
    const teardownError = captureDOMRootRuntimeSteps([
      () => this._opts.beforeRootTeardown?.(this.rootRef.current),
      () => this.domInputRuntime.reset(),
      () => this.unregisterRootOwner(),
      () => this.syncObservers(null),
      () => {
        if (previousRoot !== null) this.destroyScheduler();
      },
      () => {
        if (root !== null && this.connected) this.destroyed = false;
        this.rootRef.current = root;
        this.facts = root
          ? resolveDOMRootFacts(
              root.getRootNode() as Document | ShadowRoot,
              this._opts.testRootFacts
            )
          : null;
      },
    ]);
    const activationError = activateDOMRootRuntimeSteps([
      () => this.installDOMPhaseScheduler(),
      () => this.registerRootOwner(),
      () => this.syncObservers(root),
      () => {
        if (this.connected) this._opts.afterRootMount?.(root);
      },
      () => this.publishHostFacts(),
    ]);

    if (activationError) {
      captureDOMRootRuntimeSteps([
        () => this._opts.beforeRootTeardown?.(root),
        () => this.unregisterRootOwner(),
        () => this.syncObservers(null),
        () => this.destroyScheduler(),
        () => {
          this.destroyed = previousDestroyed;
          this.rootRef.current = previousRoot;
          this.facts = previousFacts;
        },
        () => this.installDOMPhaseScheduler(),
        () => this.registerRootOwner(),
        () => this.syncObservers(previousRoot),
        () => {
          if (this.connected) this._opts.afterRootMount?.(previousRoot);
        },
        () => this.publishHostFacts(),
      ]);
    }

    // oxlint-disable-next-line typescript/only-throw-error -- Root replacement must preserve the captured teardown failure unchanged.
    if (teardownError) throw teardownError;
    // oxlint-disable-next-line typescript/only-throw-error -- Root replacement must preserve the captured activation failure unchanged.
    if (activationError) throw activationError;
  }

  private createScheduler() {
    return createDOMPhaseScheduler({
      getWindow: () => this.rootRef.current?.ownerDocument.defaultView,
    });
  }

  private destroyScheduler() {
    const uninstall = this.uninstallDOMPhaseScheduler;
    const scheduler = this.schedulerImplementation;

    this.uninstallDOMPhaseScheduler = null;
    this.schedulerImplementation = null;
    runAllDOMRootRuntimeSteps([
      () => uninstall?.(),
      () => scheduler?.destroy(),
    ]);
  }

  private installDOMPhaseScheduler() {
    const root = this.rootRef.current;

    if (!this.connected || !root) return;

    this.uninstallDOMPhaseScheduler?.();
    this.uninstallDOMPhaseScheduler = installEditorDOMPhaseScheduler(
      this.editor,
      root,
      this.domPhaseScheduler
    );
  }

  private registerRootOwner() {
    const root = this.rootRef.current;

    if (this.connected && root) {
      const runtime = this as unknown as DOMRootRuntime;
      const currentOwner = DOM_ROOT_RUNTIME_BY_ROOT.get(root);

      if (currentOwner && currentOwner !== runtime) {
        throw new Error('A DOM root cannot have more than one active runtime.');
      }

      DOM_ROOT_RUNTIME_BY_ROOT.set(root, runtime);
      const editorRuntimes =
        DOM_ROOT_RUNTIMES_BY_EDITOR.get(this.editor) ?? new Set();

      editorRuntimes.add(runtime);
      DOM_ROOT_RUNTIMES_BY_EDITOR.set(this.editor, editorRuntimes);
      const documentEditor = documentOf(this.editor);
      const mounted = MOUNTED_VIEWS_BY_DOCUMENT.get(documentEditor) ?? {
        topDocuments: new Map(),
        views: new Set(),
      };
      const top = registerTreesAbove(root);
      const topRuntimes = mounted.topDocuments.get(top) ?? new Set();

      mounted.views.add(this.editor);
      topRuntimes.add(runtime);
      mounted.topDocuments.set(top, topRuntimes);
      MOUNTED_VIEWS_BY_DOCUMENT.set(documentEditor, mounted);
      this.registeredTopDocument = top;
      DETACHED_DOM_INPUT_RUNTIME_BY_EDITOR.delete(this.editor);
      const markInputRuntimeActive = (event?: Event) => {
        if (event) {
          const target = getEventTargetInRoot(root, event);

          if (
            isDOMNode(target) &&
            isNestedEditableOrInput(root, target) &&
            !runtime.isOwnedInputTarget(target)
          ) {
            return;
          }
        }
        LAST_ACTIVE_DOM_ROOT_RUNTIME_BY_EDITOR.set(this.editor, runtime);
        notifyEditorDOMScopeListeners(this.editor);
      };
      const publishRootFocus = () => notifyEditorDOMScopeListeners(this.editor);

      root.addEventListener('focusin', markInputRuntimeActive, true);
      root.addEventListener('focusout', publishRootFocus, true);
      root.addEventListener('pointerdown', markInputRuntimeActive, true);
      this.rootInputActivationCleanup = () => {
        root.removeEventListener('focusin', markInputRuntimeActive, true);
        root.removeEventListener('focusout', publishRootFocus, true);
        root.removeEventListener('pointerdown', markInputRuntimeActive, true);
      };
      if (isRuntimeRootActive(runtime)) {
        setEditorFocused(this.editor, true);
        markInputRuntimeActive();
      } else notifyEditorDOMScopeListeners(this.editor);
    }
  }

  private unregisterRootOwner() {
    this.rootInputActivationCleanup?.();
    this.rootInputActivationCleanup = null;
    const runtime = this as unknown as DOMRootRuntime;
    const root = this.rootRef.current;
    const activeElement = root ? focusedElementOnPage(root) : null;
    const focusedRuntime = activeElement
      ? findDOMRootRuntime(activeElement)
      : null;
    const otherFocusedView =
      focusedRuntime &&
      focusedRuntime.editor === this.editor &&
      focusedRuntime !== runtime;

    if (root && DOM_ROOT_RUNTIME_BY_ROOT.get(root) === runtime) {
      DOM_ROOT_RUNTIME_BY_ROOT.delete(root);
    }

    const editorRuntimes = DOM_ROOT_RUNTIMES_BY_EDITOR.get(this.editor);

    editorRuntimes?.delete(runtime);
    const wasActive =
      LAST_ACTIVE_DOM_ROOT_RUNTIME_BY_EDITOR.get(this.editor) === runtime;
    if (wasActive) {
      if (otherFocusedView) {
        LAST_ACTIVE_DOM_ROOT_RUNTIME_BY_EDITOR.set(this.editor, focusedRuntime);
      } else {
        LAST_ACTIVE_DOM_ROOT_RUNTIME_BY_EDITOR.delete(this.editor);
      }
    }
    const documentEditor = documentOf(this.editor);
    const mounted = MOUNTED_VIEWS_BY_DOCUMENT.get(documentEditor);
    const top = this.registeredTopDocument;
    const topRuntimes = top ? mounted?.topDocuments.get(top) : undefined;

    this.registeredTopDocument = null;
    topRuntimes?.delete(runtime);
    if (top && topRuntimes?.size === 0) mounted?.topDocuments.delete(top);
    if (editorRuntimes?.size === 0) {
      DOM_ROOT_RUNTIMES_BY_EDITOR.delete(this.editor);
      mounted?.views.delete(this.editor);
      if (mounted?.views.size === 0) {
        MOUNTED_VIEWS_BY_DOCUMENT.delete(documentEditor);
      }
      clearDOMNodeMapDirty(this.editor, { notifyEditor: false });
    }
    if (!otherFocusedView && (wasActive || editorRuntimes?.size === 0)) {
      setEditorFocused(this.editor, false);
    }
    notifyEditorDOMScopeListeners(this.editor);
  }

  private publishHostFacts() {
    notifyObservers(
      this.editor,
      this.factListeners,
      'commit-listener',
      (listener) => {
        listener();
      }
    );
  }

  private readonly publishLayout = () => {
    if (!this.connected) return;

    notifyObservers(
      this.editor,
      this.layoutListeners,
      'commit-listener',
      (listener) => {
        listener();
      }
    );
  };
}
