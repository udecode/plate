import {
  type Descendant,
  type Element as EditorElement,
  ElementApi,
  type Location,
  type Node,
  NodeApi,
  type EditorSelection,
  type Path,
  PathApi,
  PointApi,
  type Point,
  type Range,
  RangeApi,
  revealEditorTarget,
  type RootKey,
  type NodeKey,
  type SelectionAssociation,
  TextApi,
  type Value,
} from '../..';
import { ensureCoreEditorHydrated } from '../../core/create-core-editor';
import {
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  hasEditorRuntime,
} from '../../core/editor-runtime';
import {
  getNodeKey as editorGetNodeKey,
  hasPath as editorHasPath,
  isVoid as editorIsVoid,
  point as editorPoint,
  range as editorRange,
  unhangRange as editorUnhangRange,
  void as editorVoid,
} from '../../core/editor-static-api';
import {
  getViewLensSession,
  hasSameViewCoordinateSpace,
  translatePathBetweenViews,
  translatePointBetweenViews,
  translateRangeBetweenViews,
  translateSelectionBetweenViews,
} from '../../core/lens-host';
import {
  getPublicExplicitLocationRoot,
  toInternalRoot,
  toPublicRoot,
} from '../../core/public-root';
import { readRootEntries } from '../../core/root-entries';
import { getSelectionDOMRange } from '../../core/selection-protocol';
import { getNodeTargetRoot } from '../../core/state-target-routing';
import { withUpdateTagContext } from '../../core/transaction-draft';
import { getActiveEditorTransaction } from '../../core/transaction-view';
import {
  getPlacementGeneration,
  holdsCaret,
  holdsCaretAt,
  placedSince,
} from '../../core/view-carets';
import { getOwnViewPresentation } from '../../core/view-presentation';
import { getEditorViewState, setEditorFocused } from '../../core/view-state';
import { countCoreWork } from '../../core/work';
import type { AnyEditor as EditorType } from '../../interfaces/editor';
import { failInvariant } from '../../internal/fail-invariant';
import {
  asShadowElement,
  isNonEditableAttribute,
} from '../../internal/shadow-dom';
import { getEditorKernel } from '../../kernel/editor-kernel';
import { resolveForeignSurfaceScrollTarget } from '../foreign-surface';
import {
  closestShadowAware,
  containsShadowAware,
  type DOMElement,
  NATIVE_INTERACTIVE_CONTROL_SELECTOR,
  type DOMNode,
  type DOMPoint,
  type DOMRange,
  type DOMSelection,
  type DOMStaticRange,
  getFlatTreeParentElement,
  getSelection,
  isAfter,
  isBefore,
  isDOMElement,
  isDOMHTMLElement,
  isDOMNode,
  isDOMSelection,
  isDOMTableRowElement,
  isDOMText,
  isPointBefore,
  normalizeDOMPoint,
  pageOf,
} from '../utils/dom';
import { isAndroidDOMHost, isGeckoDOMHost } from '../utils/environment';
import {
  type DOMSelectionPoints,
  getDOMRangeSelectionPoints,
  readDOMSelectionRange,
  readDOMSelectionRecord,
  sameDOMSelectionPoints,
} from '../utils/selection-writes';
import {
  EDITOR_TO_ELEMENT,
  EDITOR_TO_DOM_EDITABLE,
  EDITOR_TO_DOM_FALLBACK_SCROLL,
  EDITOR_TO_DOM_ROOT,
  EDITOR_TO_DOM_SCROLL,
  EDITOR_TO_WINDOW,
  ELEMENT_TO_NODE,
  IS_NODE_MAP_DIRTY,
  resolveLastEditorWindow,
} from '../utils/weak-maps';
import {
  type ClipboardSliceRead,
  type ClipboardSliceWrite,
  cutDOMClipboard,
  insertDOMData,
  readDOMClipboardSlice,
  writeDOMClipboardSlice,
  writeDOMRangeData,
  writeDOMSelectionData,
} from './dom-clipboard-runtime';
import type { DOMCoverageRevealOptions } from './dom-coverage';
import {
  type DOMDragStart,
  type DOMDropTarget,
  type DOMDropTargetInput,
  type DOMDropTargetOptions,
  indicateDOMDropTarget,
  resolveDOMDropTarget,
  startDOMDrag,
} from './dom-drag';
import { getDragAutoScrollTarget, getVisibleRect } from './dom-drag-scroll';
import {
  eventCarriesBlockFragment,
  resolveBlockFragmentDropRange,
  resolveVoidEventRange,
} from './dom-event-range-targets';
import {
  createDOMGeometryKernel,
  type ViewportRect,
  getPliteTextHostBounds,
  getPliteTextHostSegments,
} from './dom-geometry';
import {
  findMountedDOMNodeByPath,
  findRegisteredDOMNode,
  resolveMountedDOMPath,
  resolvePliteNodePath,
  toMountedDOMNodeByPath,
} from './dom-node-path';
import {
  destroyEditorDOMPhaseSchedulerFallbackForRoot,
  scheduleEditorDOMPhase,
} from './dom-phase-scheduler';
import {
  clearEditableDOMSelection,
  documentOf,
  findDOMRootRuntime,
  findEditorDOMRootRuntime,
  findFocusedDOMBlurTarget,
  findFocusedNodeSelectionTarget,
  focusedElementOnPage,
  hasMountedDOMRoot,
  hasMountedDocumentView,
  isElementFocused,
  isInactivePageFocus,
  listenEditorDOMScope,
  movedFocusElsewhere,
  notifyEditorDOMScopeListeners,
  onDOMNodeMapClean,
  readEditableDOMSelectionEndpoints,
  readEditableDOMSelectionNodes,
  readEditableDOMSelectionPoints,
  readSelectionDirection,
  resolveDOMReach,
  resolveDOMTargetView,
  resolveInnermostElementAtPoint,
  resolveMountedEditorDOMRoot,
  resolveMountedViewForRoot,
  subscribeDOMReach,
  withSuppressedSelectionProbe,
  writeEditableDOMSelection,
} from './dom-root-runtime';
import {
  isDefaultScrollRevealOptions,
  isUsableScrollRect,
  readScrollMarginTop,
  resolveCollapsedRangeRect,
  resolveScrollMargin,
  type ScrollIntoViewOptions,
  type ScrollMargin,
  scrollDOMRangeFocusIntoViewIfNeeded,
  scrollRectIntoView,
  toScrollRect,
} from './dom-scroll-into-view';
import {
  resolveDOMTextFlowEntry,
  resolveDOMTextFlowOffset,
  resolveDOMTextFlowPoint,
} from './dom-text-flow-index';
import { getTextHost, getTextRoot } from './dom-text-freshness';
import { isDOMRangePainted, isDOMTextPainted } from './dom-text-proofs';
import { ensureFocusCaret, resolveNextKeyCaret } from './dom-view-caret';
import {
  isRectOnSameVisualLine,
  readWritingAxes,
  rectInlineStart,
} from './writing-mode';

const EDITOR_TO_CANCEL_FOCUS_RETRY = new WeakMap<EditorType, () => void>();
const EDITOR_TO_FOCUS_REQUEST_GENERATION = new WeakMap<EditorType, number>();
// A page focuses one element across its shadow roots and frames.
const PAGE_TO_FOCUS_REQUEST_OWNER = new WeakMap<
  Document,
  { editor: WeakRef<EditorType> | null }
>();

export type PendingDirtyFocusRequest = Readonly<{
  activeBefore: Element | null;
  editor: EditorType;
  element: HTMLElement;
  generation: number;
  options: Readonly<{ preventScroll?: boolean; retries?: number }>;
  pageOwner: { editor: WeakRef<EditorType> | null } | undefined;
}>;

const PENDING_DIRTY_FOCUS_BY_TARGET = new WeakMap<
  EditorType,
  PendingDirtyFocusRequest
>();

const FOCUS_SETTLE_TIMEOUT = 50;

export const registerFocusRetryCancel = (
  editor: EditorType,
  cancel: () => void
) => {
  const prior = EDITOR_TO_CANCEL_FOCUS_RETRY.get(editor);

  if (prior) {
    EDITOR_TO_CANCEL_FOCUS_RETRY.delete(editor);
    prior();
  }

  let active = true;
  const wrapped = () => {
    if (!active) return;
    active = false;
    if (EDITOR_TO_CANCEL_FOCUS_RETRY.get(editor) === wrapped) {
      EDITOR_TO_CANCEL_FOCUS_RETRY.delete(editor);
    }
    cancel();
  };

  EDITOR_TO_CANCEL_FOCUS_RETRY.set(editor, wrapped);

  return wrapped;
};

export const supersedeFocusRequest = (editor: EditorType) => {
  EDITOR_TO_FOCUS_REQUEST_GENERATION.set(
    editor,
    (EDITOR_TO_FOCUS_REQUEST_GENERATION.get(editor) ?? 0) + 1
  );
  const cancel = EDITOR_TO_CANCEL_FOCUS_RETRY.get(editor);

  if (cancel) {
    EDITOR_TO_CANCEL_FOCUS_RETRY.delete(editor);
    cancel();
  }
};

const clearPageFocusRequestOwner = (
  editor: EditorType,
  node?: DOMNode | null
) => {
  const pageNode = node ?? resolveLastEditorWindow(editor)?.document;

  if (!pageNode) return;
  const page = pageOf(pageNode.ownerDocument ?? (pageNode as Document));
  const holder = PAGE_TO_FOCUS_REQUEST_OWNER.get(page)?.editor?.deref();

  if (holder === editor || holder === reachView(editor)) {
    // Store a fresh cleared token instead of deleting so watchers captured
    // before an intervening claim+blur still see a distinct page token (no ABA).
    PAGE_TO_FOCUS_REQUEST_OWNER.set(page, { editor: null });
  }
};

const readFocusRequest = (node: DOMNode | undefined) =>
  node &&
  PAGE_TO_FOCUS_REQUEST_OWNER.get(
    pageOf(node.ownerDocument ?? (node as Document))
  );

export const watchFocusSuperseded = (
  editor: EditorType,
  node?: DOMNode | null
) => {
  const page = node ?? resolveLastEditorWindow(editor)?.document;
  const generation = EDITOR_TO_FOCUS_REQUEST_GENERATION.get(editor);
  const owner = readFocusRequest(page);

  return () =>
    EDITOR_TO_FOCUS_REQUEST_GENERATION.get(editor) !== generation ||
    readFocusRequest(page) !== owner;
};

export const isFocusRequestedElsewhere = (
  editor: EditorType,
  node: DOMNode
) => {
  const holder = readFocusRequest(node)?.editor?.deref();

  return !!holder && holder !== editor && holder !== reachView(editor);
};

export const claimFocusRequest = (editor: EditorType, element: Element) => {
  supersedeFocusRequest(editor);
  PAGE_TO_FOCUS_REQUEST_OWNER.set(pageOf(element.ownerDocument), {
    editor: new WeakRef(editor),
  });
};

export const takePendingDirtyFocusRequest = (
  target: EditorType
): PendingDirtyFocusRequest | null => {
  const pending = PENDING_DIRTY_FOCUS_BY_TARGET.get(target);

  if (!pending) return null;
  PENDING_DIRTY_FOCUS_BY_TARGET.delete(target);
  // Cancel the in-flight retry listener/timer so an actual unmount leaks nothing.
  supersedeFocusRequest(pending.editor);

  return pending;
};

export const resumePendingDirtyFocusRequest = (
  pending: PendingDirtyFocusRequest,
  currentRoot: HTMLElement | null
) => {
  if (
    !currentRoot ||
    pending.element !== currentRoot ||
    !currentRoot.isConnected ||
    readFocusRequest(currentRoot) !== pending.pageOwner ||
    placedSince(pending.editor, pending.generation) ||
    movedFocusElsewhere(
      currentRoot,
      pending.activeBefore,
      focusedElementOnPage(currentRoot)
    )
  ) {
    return;
  }

  DOMEditorImpl.focus(pending.editor, pending.options);
};

const isAncestorChainActive = (node: Element) => {
  let current: Element | null = node;

  while (current) {
    const tree = current.getRootNode() as Document | ShadowRoot;

    if (tree.activeElement !== current) return false;
    current =
      'host' in tree ? tree.host : (tree.defaultView?.frameElement ?? null);
  }

  return true;
};

const focusEnclosingFrames = (el: Element) => {
  const frames: HTMLElement[] = [];

  for (
    let frame = el.ownerDocument.defaultView?.frameElement;
    frame;
    frame = frame.ownerDocument.defaultView?.frameElement
  ) {
    if ('focus' in frame && typeof frame.focus === 'function') {
      frames.push(frame as HTMLElement);
    }
  }

  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const frame = frames[i];
    const frameDoc =
      'contentDocument' in frame
        ? (frame as HTMLIFrameElement).contentDocument
        : null;
    const expectedChild = i > 0 ? frames[i - 1] : el;
    const childBefore = frameDoc?.activeElement ?? null;

    if (isAncestorChainActive(frame)) continue;
    frame.focus({ preventScroll: true });
    if (!isAncestorChainActive(frame)) return false;

    const childAfter = frameDoc?.activeElement ?? null;

    if (
      childAfter &&
      childAfter !== childBefore &&
      childAfter !== expectedChild &&
      childAfter !== frameDoc?.body &&
      childAfter !== frameDoc?.documentElement
    ) {
      return false;
    }
  }

  return true;
};

export const focusEditableElement = (editor: EditorType, el: HTMLElement) => {
  if (!focusEnclosingFrames(el)) return false;
  findDOMRootRuntime(el)?.wake();
  setEditorFocused(editor, true, { sync: false });
  el.focus({ preventScroll: true });
  if (isElementFocused(el)) {
    setEditorFocused(editor, true);
    return true;
  }
  setEditorFocused(editor, false, { sync: false });
  return false;
};

const getLastChildren = (element: HTMLElement): HTMLElement => {
  if (element.childElementCount > 0) {
    return getLastChildren(element.children[0] as HTMLElement);
  }

  return element;
};

/** Core editor accepted by the DOM bridge before its API is installed. */
export type DOMEditor<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = any,
> = EditorType<V, TPlugins>;

export interface DOMApi {
  /**
   * Blur the editor, and take focus from the root's `nodeSelectionFocus`
   * element while it holds it.
   */
  blur: () => void;
  drag: DOMDragApi;
  deselect: () => void;
  /**
   * The Editable of the view this editor's calls run in, or of a view at
   * `root` when given. Null when no view is picked, or when a view's own
   * editor is given another root.
   */
  editable: (root?: RootKey) => HTMLElement | null;
  /**
   * The DOM document or shadow root holding the Editable of the view this
   * editor's calls run in. A view's own editor runs in its own view. A
   * `useRootEditor` editor runs in a view of its root from its `EditorRoot`,
   * and gets null while that `EditorRoot` shows no editing area for its root.
   * The editor `createEditor` returns runs in a view of the selection's
   * root, else of main. When the caret was placed in that root from an
   * `EditorRoot`, only that `EditorRoot`'s views of the root count, even
   * after this editor moves the caret within it. Of the views that count, it
   * takes the only one, else the one that holds focus, through iframes and
   * shadow roots. Null when no view is picked, or when that view has several
   * Editables and none holds focus.
   */
  resolveDocumentOrShadowRoot: () => Document | ShadowRoot | null;
  /**
   * Focus the editor's view. The root's `nodeSelectionFocus` element takes
   * focus while no range is shown into the root and the root's own selection
   * is none or a node selection of its top-level blocks, including one the
   * root kept while the caret was in another root. A range shown into the root
   * stays shown. Inside an open update or read, such a root's editable takes
   * focus instead.
   */
  focus: (options?: { preventScroll?: boolean; retries?: number }) => void;
  /**
   * The host window of the mounted Editable of the view this editor's calls run
   * in, or null when no view is mounted.
   */
  resolveWindow: () => Window | null;
  hasDOMNode: (target: DOMNode, options?: { editable?: boolean }) => boolean;
  hasEditableTarget: (target: EventTarget | null) => target is DOMNode;
  hasSelectableTarget: (target: EventTarget | null) => boolean;
  hasTarget: (target: EventTarget | null) => target is DOMNode;
  isComposing: () => boolean;
  isFocused: () => boolean;
  isTargetInsideNonReadonlyVoid: (target: EventTarget | null) => boolean;
  resolveDOMNode: (nodeOrKey: Node | NodeKey) => HTMLElement | null;
  resolveDOMPoint: (point: Point) => DOMPoint | null;
  resolveDOMRange: (range: Range) => DOMRange | null;
  resolveEventRange: (event: any) => Range | null;
  resolveRangeRect: (range: Range) => DOMRect | null;
  /** Resolve one mounted caret step in rendered visual order. */
  resolveVisualPoint: (
    point: Point,
    options: DOMVisualPointOptions
  ) => DOMVisualPoint | null;
  /** The root element of the view this editor's calls run in. */
  root: () => HTMLElement | null;
  /**
   * The DOM text from `from` to this editor root's caret, including IME
   * preedit the model has not received, without non-editable, retained or
   * nested-editor DOM. Returns null when the root or `from` is not mounted,
   * when `from.root` is not this view's root, or when the caret is outside
   * this editor or before `from`.
   */
  textToCaret: (from: Point) => string | null;
  /** Register a presentation-scoped reveal handler for this view; returns cleanup. */
  registerRevealHandler: (handler: DOMRevealHandler) => () => void;
  /** Unfold collapsed plugins and `DOMCoverage` boundaries hiding `target` in this presentation. */
  reveal: (
    target: DOMRevealTarget,
    options?: DOMCoverageRevealOptions
  ) => boolean;
  scroll: () => HTMLElement | null;
  /** Scroll a mounted target; return cleanup that cancels pending scrolling. */
  scrollIntoView: (
    target: ScrollIntoViewTarget,
    options?: ScrollIntoViewOptions
  ) => () => void;
  /**
   * The part of `element` the user can see, in client coordinates: inside the
   * viewport and every box that clips it. Null when none of it is visible.
   */
  visibleRect: (element: Element) => ViewportRect | null;
  resolveNode: (domNode: DOMNode) => Node | null;
  resolvePoint: (
    domPoint: DOMPoint,
    options: {
      exactMatch: boolean;
      searchDirection?: 'backward' | 'forward';
    }
  ) => Point | null;
  resolveRange: (
    domRange: DOMRange | DOMSelection | DOMStaticRange,
    options: {
      exactMatch: boolean;
    }
  ) => Range | null;
}

export interface DOMEditorCapability<V extends Value = Value> extends DOMApi {
  clipboard: DOMClipboardApi<V>;
}

/** Native block drag, used by drag handles and custom drivers. */
export interface DOMDragApi {
  /**
   * Scroll one step for a drag whose pointer is at `point`, in client
   * coordinates of the window of the view this editor picks, where its last
   * rendered Editable sits. It hit-tests the point for the editor's view
   * there, else takes the picked view, and scrolls the innermost element from
   * that view's root up whose visible edge holds the point and that can still
   * scroll that way, else the window. The editor an Editable renders with
   * always scrolls from its own view. For a `useRootEditor` editor, the hit
   * test finds only its `EditorRoot`'s views of its root. The hit test enters
   * shadow roots but not iframes. Returns the pixels scrolled, 0 when nothing
   * moved or no view is picked. Call it once per animation frame while the
   * drag lasts.
   */
  autoScroll: (point: Readonly<{ x: number; y: number }>) => number;
  /** Publish this view's drop indicator for a target, or clear it. */
  indicate: (target: DOMDropTarget | null) => void;
  /**
   * Resolve where a drop under a pointer lands: the innermost block edge or
   * side the transfer dry pass admits, or a text point for a text drag. A
   * files drop resolves only to an edge. With no `target`, a text drag
   * resolves nothing, and a block or files drop hit-tests the pointer, read as
   * client coordinates of the window of the view this editor picks, where its
   * last rendered Editable sits, and resolves in the editor's view found
   * there, else in the picked view. The editor an Editable renders with always
   * resolves in its own view. For a `useRootEditor` editor, the hit test finds
   * only its `EditorRoot`'s views of its root. The hit test enters shadow
   * roots but not iframes. A read-only editor resolves nothing unless an
   * Editable renders with it.
   */
  resolveTarget: (
    input: DOMDropTargetInput,
    options?: DOMDropTargetOptions
  ) => DOMDropTarget | null;
  /**
   * Start a block drag: block-select what a transfer of `node` carries, open
   * the drag session and return inert previews for the drag image. A read-only
   * view starts a copy-only drag.
   */
  start: (
    event: Pick<DragEvent, 'clientX' | 'clientY' | 'dataTransfer'>,
    options: { node: EditorElement }
  ) => DOMDragStart | null;
}

/** Clipboard methods installed by the editor DOM bridge. */
export interface DOMClipboardApi<V extends Value = Value> {
  /**
   * Write the current selection (or `options.at`) to the system clipboard with
   * a cut marker, then remove the target in one transaction and arm moved
   * anchors so a subsequent paste preserves tracked anchors. Returns `false`
   * without mutating when the view is read-only, the target is non-writable,
   * the clipboard write fails, or the document changes while waiting.
   */
  cut: (
    options?: Readonly<{ at?: EditorSelection | Range | readonly NodeKey[] }>
  ) => Promise<boolean>;

  /**
   * Insert data from a `DataTransfer` into the editor.
   */
  insertData: (data: DataTransfer) => boolean | undefined;

  /** Read an exact editor slice and distinguish absence from invalid data. */
  readSlice: (
    data: Pick<DataTransfer, 'getData' | 'types'>
  ) => ClipboardSliceRead<V>;

  /**
   * Write the current selection to a `DataTransfer`.
   */
  writeSelection: (data: Pick<DataTransfer, 'getData' | 'setData'>) => void;

  /** Write one exact editor slice plus optional DataTransfer formats. */
  writeSlice: (
    data: Pick<DataTransfer, 'getData' | 'setData'>,
    payload: ClipboardSliceWrite<V>
  ) => void;
}

export type { ScrollIntoViewOptions, ScrollMargin };

export type ScrollIntoViewTarget = DOMRange | Path | Point | Range;

export type DOMVisualPoint = Readonly<{
  affinity: SelectionAssociation;
  point: Point;
}>;

export type DOMVisualPointOptions = Readonly<{
  affinity?: SelectionAssociation;
  direction: 'left' | 'right';
  unit: 'character' | 'word';
}>;

interface DOMEditorClipboardInterface {
  /**
   * Insert data from a `DataTransfer` into the editor.
   */
  insertData: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    data: DataTransfer
  ) => boolean | undefined;

  /**
   * Write the currently selected fragment to a `DataTransfer`.
   */
  writeSelection: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    data: Pick<DataTransfer, 'getData' | 'setData'>
  ) => void;
}

export interface DOMEditorInterface {
  /**
   * Blur the editor.
   */
  blur: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>
  ) => void;

  /**
   * Deselect the editor.
   */
  deselect: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>
  ) => void;

  /**
   * Resolve the Editable of the view an editor's calls run in, or of a view at
   * `root` when given. Null when no view is picked.
   */
  editable: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    root?: RootKey
  ) => HTMLElement | null;

  /**
   * Resolve the DOM document or shadow root holding the Editable of the view
   * an editor's calls run in. See `editor.api.dom.resolveDocumentOrShadowRoot`
   * for which view that is and when the result is null.
   */
  resolveDocumentOrShadowRoot: <
    V extends Value,
    TPlugins extends readonly unknown[],
  >(
    editor: DOMEditor<V, TPlugins>
  ) => Document | ShadowRoot | null;

  /**
   * Focus the view an editor's calls run in. Does nothing when no view is
   * picked.
   */
  focus: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    options?: { preventScroll?: boolean; retries?: number }
  ) => void;

  /**
   * Resolve the host window of the mounted Editable of the view an editor's
   * calls run in, or null when no view is mounted.
   */
  resolveWindow: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>
  ) => Window | null;

  /**
   * Check if a DOM node is within the editor.
   */
  hasDOMNode: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    target: DOMNode,
    options?: { editable?: boolean }
  ) => boolean;

  /**
   * Check if the target is editable and in the editor.
   */
  hasEditableTarget: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    target: EventTarget | null
  ) => target is DOMNode;

  /**
   * Check if the target can be selected.
   */
  hasSelectableTarget: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    target: EventTarget | null
  ) => boolean;

  /**
   * Check if the target is in the editor.
   */
  hasTarget: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    target: EventTarget | null
  ) => target is DOMNode;

  clipboard: DOMEditorClipboardInterface;

  /**
   * Check if the user is currently composing inside the editor.
   */
  isComposing: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>
  ) => boolean;

  /**
   * Check if the editor is focused.
   */
  isFocused: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>
  ) => boolean;

  /**
   * Check if the editor is in read-only mode.
   */
  isReadOnly: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>
  ) => boolean;

  /**
   * Check if the target is inside a void in a writable editor.
   */
  isTargetInsideNonReadonlyVoid: <
    V extends Value,
    TPlugins extends readonly unknown[],
  >(
    editor: DOMEditor<V, TPlugins>,
    target: EventTarget | null
  ) => boolean;

  /**
   * Resolve the native DOM element for an editor node or live node key.
   *
   * Returns `null` when the node is not currently mounted or the node maps are
   * stale.
   */
  resolveDOMNode: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    nodeOrKey: Node | NodeKey
  ) => HTMLElement | null;

  /**
   * Resolve a native DOM point from an editor point without checking whether
   * painted page text still matches model text. Internal input and layout
   * callers use this while reconciling active browser edits.
   *
   * Returns `null` when the point cannot be projected into mounted DOM.
   */
  resolveRawDOMPoint: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    point: Point
  ) => DOMPoint | null;

  /**
   * Resolve a native DOM range from an editor range without checking whether
   * painted page text still matches model text. Internal input, scroll, and
   * geometry callers use this while reconciling active browser edits.
   *
   * Returns `null` when either endpoint cannot be projected into mounted DOM.
   */
  resolveRawDOMRange: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    range: Range
  ) => DOMRange | null;

  /**
   * Resolve the target range from a DOM event.
   *
   * Returns `null` when the browser cannot provide a usable caret range or the
   * target is outside this editor.
   */
  resolveEventRange: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    event: any
  ) => Range | null;

  /**
   * Resolve an editor node path.
   *
   * Returns `null` for detached nodes or stale path metadata.
   */
  resolvePath: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    node: Node
  ) => Path | null;

  /**
   * Resolve an editor range to its DOM bounding rectangle.
   */
  resolveRangeRect: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    range: Range
  ) => DOMRect | null;

  /**
   * Resolve the root element of the view an editor's calls run in.
   */
  root: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>
  ) => HTMLElement | null;

  /** Register a presentation-scoped reveal handler on `editor`'s view presentation. */
  registerRevealHandler: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    handler: DOMRevealHandler
  ) => () => void;

  /** Unfold collapsed plugins and `DOMCoverage` boundaries hiding `target` in `editor`'s presentation. */
  reveal: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    target: DOMRevealTarget,
    options?: DOMCoverageRevealOptions
  ) => boolean;

  /**
   * Resolve the scroll element used for editor viewport work.
   */
  scroll: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>
  ) => HTMLElement | null;

  /** Scroll an editor path, point, range, or DOM range; return pending-work cleanup. */
  scrollIntoView: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    target: ScrollIntoViewTarget,
    options?: ScrollIntoViewOptions
  ) => () => void;

  /**
   * Resolve an editor node from a native DOM node.
   *
   * Returns `null` when the DOM node is foreign to this editor or no mounted
   * editor node can be recovered.
   */
  resolveNode: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    domNode: DOMNode
  ) => Node | null;

  /**
   * Resolve an editor point from a DOM selection point.
   */
  resolvePoint: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    domPoint: DOMPoint,
    options: {
      exactMatch: boolean;
      /**
       * The direction to search for editor leaf nodes if `domPoint` is
       * non-editable and non-void.
       */
      searchDirection?: 'forward' | 'backward';
    }
  ) => Point | null;

  /**
   * Resolve an editor range from a DOM range or selection.
   */
  resolveRange: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: DOMEditor<V, TPlugins>,
    domRange: DOMRange | DOMStaticRange | DOMSelection,
    options: {
      exactMatch: boolean;
    }
  ) => Range | null;
}

export const hasPointPath = (editor: EditorType, point: Point) =>
  point.root === undefined
    ? editorHasPath(editor, point.path)
    : editor.read((state) => state.nodes.get(point) !== undefined);

const isMountedEditorDOMNode = (
  editor: DOMEditor<any>,
  domNode: HTMLElement
) => {
  const editorElement = DOMEditorImpl.editable(editor);

  return (
    editorElement?.isConnected === true &&
    domNode.isConnected &&
    containsShadowAware(editorElement, domNode)
  );
};

const resolvePlitePointFromDOMCoverageBoundary = (
  editor: DOMEditor<any>,
  domPoint: DOMPoint
): Point | null => {
  const runtime = findDOMRootRuntime(domPoint[0]);
  const boundaryPoint =
    runtime?.editor === editor
      ? runtime.domCoverage.resolvePointFromBoundary(domPoint)
      : null;

  if (boundaryPoint?.type !== 'boundary-point') {
    return null;
  }

  const [coveredRange] = boundaryPoint.boundary.coveredPathRanges;
  let targetPath: Path | undefined;

  if (boundaryPoint.edge === 'owner') {
    targetPath = boundaryPoint.boundary.ownerPath;
  } else if (boundaryPoint.edge === 'focus') {
    targetPath = coveredRange?.focus;
  } else {
    targetPath = coveredRange?.anchor;
  }

  if (!targetPath || !editorHasPath(editor, targetPath)) {
    return null;
  }

  return editorPoint(editor, targetPath, {
    edge: boundaryPoint.edge === 'focus' ? 'end' : 'start',
  });
};

const resolvePliteTextPoint = ({
  editor,
  exactMatch,
  offset,
  path,
  editorNode,
}: {
  editor: DOMEditor<any>;
  exactMatch: boolean;
  offset: number;
  path: Path;
  editorNode: Node;
}): Point | null => {
  if (!TextApi.isText(editorNode)) {
    if (!editorHasPath(editor, path)) {
      return null;
    }

    return editorPoint(editor, path, {
      edge: offset <= 0 ? 'start' : 'end',
    });
  }

  const textLength = editorNode.text.length;

  if (Number.isFinite(offset) && offset >= 0 && offset <= textLength) {
    return { path, offset };
  }

  if (!exactMatch) {
    const finiteOffset = Number.isFinite(offset) ? offset : 0;

    return {
      path,
      offset: Math.max(0, Math.min(textLength, finiteOffset)),
    };
  }

  return null;
};

const resolvePointNearCoordinates = (
  editor: DOMEditor<any>,
  target: EventTarget | null,
  x: number,
  y: number
): Point | null => {
  const targetElement = asShadowElement(target);
  const targetRuntime = isDOMNode(target) ? findDOMRootRuntime(target) : null;
  const root =
    (targetRuntime?.editor === editor ? targetRuntime.rootRef.current : null) ??
    DOMEditorImpl.editable(editor);

  if (!root) return null;

  const targetTextHost = closestShadowAware(
    targetElement,
    '[data-editor-node="text"]'
  ) as HTMLElement | null;
  const targetResult = targetTextHost
    ? createDOMGeometryKernel({
        root,
        target: targetTextHost,
      }).pointAtCoordinates({
        // Retained text flow renders undecorated runs as bare text nodes that
        // the string fallback cannot see, so only the browser's hit test
        // finds a point inside them.
        useNative:
          targetTextHost.hasAttribute('data-editor-text-flow-host') ||
          Boolean(
            closestShadowAware(
              targetTextHost,
              '[data-editor-text-flow-host="true"]'
            )
          ),
        x,
        y,
      })
    : null;
  const result =
    targetResult ??
    createDOMGeometryKernel({ root }).pointAtCoordinates({ x, y });

  return result
    ? DOMEditorImpl.resolvePoint(editor, [result.point[0], result.point[1]], {
        exactMatch: false,
      })
    : null;
};

const getEditorDOMViewRoot = (editor: EditorType, root?: RootKey) =>
  toInternalRoot(root ?? editor.read.view.root());

const setWeakElement = <TEditor extends object>(
  map: WeakMap<TEditor, HTMLElement>,
  editor: TEditor,
  element: HTMLElement | null
) => {
  if (element) {
    if (map.get(editor) === element) return false;
    map.set(editor, element);

    return true;
  }

  if (!map.has(editor)) return false;
  map.delete(editor);

  return true;
};

export const clearEditorDOMElement = (
  editor: EditorType,
  expectedElement?: HTMLElement | null
) => {
  if (
    expectedElement !== undefined &&
    EDITOR_TO_ELEMENT.get(editor) !== expectedElement
  ) {
    return;
  }

  EDITOR_TO_ELEMENT.delete(editor);
};

export const setEditorDOMRootElement = (
  editor: EditorType,
  element: HTMLElement | null,
  expectedElement?: HTMLElement | null
) => {
  const previousRoot = EDITOR_TO_DOM_ROOT.get(editor) ?? null;

  if (
    element === null &&
    expectedElement !== undefined &&
    previousRoot !== expectedElement
  ) {
    return;
  }

  if (setWeakElement(EDITOR_TO_DOM_ROOT, editor, element)) {
    destroyEditorDOMPhaseSchedulerFallbackForRoot(editor, previousRoot);
    notifyEditorDOMScopeListeners(editor);
  }
};

export const attachFullDOMToKernel = (editor: EditorType): void => {
  const owner = getEditorRuntimeOwner(editor);
  const kernel = getEditorKernel(owner);

  if (kernel && !kernel.coreHydrated) {
    ensureCoreEditorHydrated(owner);
  }
  if (kernel?.dom && !kernel.dom.fullDom) {
    kernel.dom.fullDom = Object.freeze(createDOMEditorCapability(owner));
  }
};

export const setEditorDOMEditableElement = (
  editor: EditorType,
  element: HTMLElement | null,
  root?: RootKey,
  expectedElement?: HTMLElement | null
) => {
  if (element) {
    attachFullDOMToKernel(editor);
  }
  const rootKey = getEditorDOMViewRoot(editor, root);
  const currentMap = EDITOR_TO_DOM_EDITABLE.get(editor);

  if (element) {
    const editableMap = currentMap ?? new Map<RootKey, HTMLElement>();

    if (editableMap.get(rootKey) === element) return;

    editableMap.set(rootKey, element);
    EDITOR_TO_DOM_EDITABLE.set(editor, editableMap);
    notifyEditorDOMScopeListeners(editor);

    return;
  }

  if (!currentMap?.has(rootKey)) return;
  if (
    expectedElement !== undefined &&
    currentMap.get(rootKey) !== expectedElement
  ) {
    return;
  }

  currentMap.delete(rootKey);

  if (currentMap.size === 0) {
    EDITOR_TO_DOM_EDITABLE.delete(editor);
  }

  notifyEditorDOMScopeListeners(editor);
};

export const setEditorDOMScrollElement = (
  editor: object,
  element: HTMLElement | null,
  { fallback = false }: { fallback?: boolean } = {}
) => {
  const owner = fallback ? editor : documentOf(editor);

  if (
    setWeakElement(
      fallback ? EDITOR_TO_DOM_FALLBACK_SCROLL : EDITOR_TO_DOM_SCROLL,
      owner,
      element
    )
  ) {
    notifyEditorDOMScopeListeners(owner);
  }
};

type EditableRootReveal = (path: Path, align: 'auto') => boolean | void;

type EditableRootRevealRegistration = Readonly<{
  revealCulled: EditableRootReveal;
  revealMounted?: EditableRootReveal;
}>;

const ELEMENT_TO_ROOT_REVEAL = new WeakMap<
  Element,
  EditableRootRevealRegistration
>();

/** Presentation-scoped reveal callback invoked by `editor.api.dom.reveal`. */
export type DOMRevealHandler = (
  range: Range,
  options?: DOMCoverageRevealOptions
) => boolean;

/** Target accepted by `DOMEditor.reveal` / `editor.api.dom.reveal`. */
export type DOMRevealTarget = Location | NodeKey;

const PRESENTATION_TO_REVEAL_HANDLERS = new WeakMap<
  object,
  Set<DOMRevealHandler>
>();

const VIEW_TO_SCROLL_TOKEN = new WeakMap<object, number>();

const nextScrollIntoViewToken = (scope: object) => {
  const token = (VIEW_TO_SCROLL_TOKEN.get(scope) ?? 0) + 1;

  VIEW_TO_SCROLL_TOKEN.set(scope, token);

  return token;
};

const getScrollIntoViewScope = (
  editor: EditorType,
  fallback: object
): object =>
  hasEditorRuntime(editor)
    ? (getOwnViewPresentation(editor) ?? documentOf(editor))
    : fallback;

const findMountedAncestorRevealStep = (
  editor: EditorType,
  targetRoot: RootKey
): Readonly<{
  ownerPath: Path;
  ownerRoot: RootKey;
  ownerView: EditorType;
}> | null => {
  if (!hasEditorRuntime(editor)) return null;

  const owner = getEditorRuntimeOwner(editor);
  const entryByRoot = new Map(
    readRootEntries(owner).map((entry) => [entry.root, entry] as const)
  );
  const visited = new Set<string>([targetRoot]);
  const queue: string[] = [targetRoot];

  for (const currentRoot of queue) {
    const entry = entryByRoot.get(currentRoot);

    if (!entry) continue;

    for (const edge of entry.owners) {
      const parentRoot = toInternalRoot(edge.root);
      const mountedParent = resolveMountedViewForRoot(editor, parentRoot);

      if (mountedParent) {
        return {
          ownerPath: edge.path,
          ownerRoot: parentRoot,
          ownerView: mountedParent,
        };
      }
      if (!visited.has(parentRoot)) {
        visited.add(parentRoot);
        queue.push(parentRoot);
      }
    }
  }

  return null;
};

const getScrollTargetRoot = (
  editor: EditorType,
  target: DOMRange | Path | Point | Range
): RootKey | null => {
  if (
    !PathApi.isPath(target) &&
    !PointApi.isPoint(target) &&
    !RangeApi.isRange(target)
  ) {
    return null;
  }

  const explicitRoot = getPublicExplicitLocationRoot(target);

  if (explicitRoot !== undefined) return toInternalRoot(explicitRoot);
  if (hasEditorRuntime(editor)) return getEditorRuntimeRoot(editor);

  return null;
};

export const setEditableRootReveal = (
  element: Element,
  reveal: EditableRootReveal | EditableRootRevealRegistration
) => {
  const registration: EditableRootRevealRegistration =
    typeof reveal === 'function'
      ? { revealCulled: reveal, revealMounted: reveal }
      : reveal;

  ELEMENT_TO_ROOT_REVEAL.set(element, registration);

  return () => {
    if (ELEMENT_TO_ROOT_REVEAL.get(element) === registration) {
      ELEMENT_TO_ROOT_REVEAL.delete(element);
    }
  };
};

const revealInEditableRoot = (element: Element, path: Path) => {
  const root = element.closest('[data-editor-root]');

  if (root) ELEMENT_TO_ROOT_REVEAL.get(root)?.revealMounted?.(path, 'auto');
};

export const getEditorDOMHostScrollElement = (editor: object) =>
  EDITOR_TO_DOM_SCROLL.get(documentOf(editor)) ?? null;

const getRegisteredScrollElement = (editor: object) =>
  getEditorDOMHostScrollElement(editor) ??
  EDITOR_TO_DOM_FALLBACK_SCROLL.get(editor) ??
  EDITOR_TO_DOM_FALLBACK_SCROLL.get(documentOf(editor));

export const subscribeEditorDOMScope = (
  editor: object,
  listener: () => void
) => {
  const owner = documentOf(editor);
  const stopOwn = listenEditorDOMScope(editor, listener);
  const stopOwner =
    owner === editor ? () => {} : listenEditorDOMScope(owner, listener);
  const stopReach = subscribeDOMReach(editor, listener);

  return () => {
    stopOwn();
    stopOwner();
    stopReach();
  };
};

const findUncachedDOMNode = (editor: DOMEditor<any>, node: Descendant) => {
  const domNode = toMountedDOMNodeByPath(editor, node);

  return domNode && isMountedEditorDOMNode(editor, domNode) ? domNode : null;
};

/**
 * Find the element rendering `point` within exactly `root`, connected or not,
 * or the mounted root when `root` is omitted, without writing the node cache.
 * @internal
 */
export const findDOMPointElementInRoot = (
  editor: DOMEditor<any>,
  point: Point,
  root?: HTMLElement | null,
  affinity?: 'backward' | 'forward'
) => {
  if (root === null) return null;
  countCoreWork('domPointLookups');
  const entry = editor.read((state) => state.nodes.get(point.path));

  if (!entry || !NodeApi.isDescendant(entry[0])) return null;

  const resolvedPoint = editorVoid(editor, { at: point })
    ? { path: point.path, offset: 0 }
    : point;
  const [node] = entry;
  const editorElement = root ?? DOMEditorImpl.editable(editor);
  const nodeKey = editorElement?.isConnected
    ? editorGetNodeKey(editor, point.path)
    : null;
  const nodeElement =
    editorElement?.isConnected === true
      ? ((nodeKey
          ? findRegisteredDOMNode(editor, nodeKey, editorElement)
          : null) ?? findUncachedDOMNode(editor, node))
      : null;
  const bounds = nodeElement ? getPliteTextHostBounds(nodeElement) : null;
  const partialText =
    bounds &&
    NodeApi.isText(node) &&
    (bounds.start > 0 || bounds.end < node.text.length);
  const element =
    nodeElement &&
    !partialText &&
    (!root || closestShadowAware(nodeElement, '[data-editor="true"]') === root)
      ? nodeElement
      : findMountedDOMNodeByPath(editor, resolvedPoint.path, root, {
          offset: resolvedPoint.offset,
          affinity,
        });

  return element ? { element, node, point: resolvedPoint } : null;
};

export const resolveDOMPointInRoot = (
  editor: DOMEditor<any>,
  point: Point,
  root?: HTMLElement | null,
  affinity?: 'backward' | 'forward',
  {
    checkPageText = false,
  }: {
    checkPageText?: boolean;
  } = {}
): DOMPoint | null => {
  if (root?.isConnected === false) return null;
  const found = findDOMPointElementInRoot(editor, point, root, affinity);

  if (!found) {
    return null;
  }

  const { node, point: resolvedPoint } = found;
  const nodeKey = editorGetNodeKey(editor, resolvedPoint.path) ?? undefined;
  const el = found.element;
  ELEMENT_TO_NODE.set(el, node);

  if (
    checkPageText &&
    NodeApi.isText(node) &&
    nodeKey !== undefined &&
    !isDOMTextPainted(editor, el, nodeKey, node)
  ) {
    return null;
  }

  const textFlowPoint = resolveDOMTextFlowPoint(
    el,
    resolvedPoint.offset,
    nodeKey,
    affinity
  );

  if (textFlowPoint) {
    return [textFlowPoint.node, textFlowPoint.offset];
  }

  let domPoint: DOMPoint | undefined;

  const segments = getPliteTextHostSegments(el);
  let mayHaveDecorationAnchor = false;
  for (
    let child = el.firstElementChild;
    child !== null;
    child = child.nextElementSibling
  ) {
    if (
      child.hasAttribute('data-editor-decoration-anchor') ||
      child.getAttribute('data-editor-leaf') !== 'true' ||
      child.firstElementChild?.nextElementSibling !== null
    ) {
      mayHaveDecorationAnchor = true;
      break;
    }
  }
  const oppositeSideAnchor = mayHaveDecorationAnchor
    ? (el.querySelector(
        `[data-editor-decoration-anchor="${resolvedPoint.offset}"] [data-editor-zero-width]`
      ) as HTMLElement | null)
    : null;

  if (oppositeSideAnchor) {
    const anchorText = oppositeSideAnchor.childNodes[0];
    const anchorOffset = oppositeSideAnchor.textContent?.startsWith('\uFEFF')
      ? 1
      : 0;

    return [
      isDOMText(anchorText) ? anchorText : oppositeSideAnchor,
      anchorOffset,
    ];
  }

  let { start } = getPliteTextHostBounds(el);
  let lastEditable: DOMPoint | null = null;
  let snapToNextEditable = false;

  const getWidgetBoundaryAffinity = (
    leftSegment: HTMLElement,
    rightSegment: HTMLElement | undefined
  ): 'after' | 'before' | null => {
    if (!rightSegment) return null;
    const leftLeaf = leftSegment.closest('[data-editor-leaf]');
    const rightLeaf = rightSegment.closest('[data-editor-leaf]');

    if (!leftLeaf || !rightLeaf || leftLeaf === rightLeaf) return null;
    let cursor: Element | null = leftLeaf.nextElementSibling;
    let sawBefore = false;
    let sawAfter = false;

    while (cursor && cursor !== rightLeaf) {
      if (cursor.hasAttribute('data-editor-decoration-widget')) {
        const side = Number(
          cursor.getAttribute('data-editor-decoration-side') ?? 1
        );

        if (side < 0) sawBefore = true;
        else sawAfter = true;
      }
      cursor = cursor.nextElementSibling;
    }
    if (sawBefore && !sawAfter) return 'after';
    if (sawAfter && !sawBefore) return 'before';

    return null;
  };

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];

    if (segment.hasAttribute('data-editor-decoration-replace')) {
      const attr = segment.getAttribute('data-editor-length');
      const trueLength = attr == null ? 0 : Number.parseInt(attr, 10);
      const end = start + (Number.isFinite(trueLength) ? trueLength : 0);

      if (resolvedPoint.offset > start && resolvedPoint.offset < end) {
        if (affinity !== 'forward' && lastEditable) {
          domPoint = lastEditable;
          break;
        }
        snapToNextEditable = true;
      } else if (resolvedPoint.offset === start && lastEditable) {
        if (affinity !== 'forward') {
          domPoint = lastEditable;
          break;
        }
        snapToNextEditable = true;
      }
      start = end;
      continue;
    }

    const domNode = segment.childNodes[0] as HTMLElement;

    if (domNode == null || domNode.textContent == null) {
      continue;
    }

    const isZeroWidth = segment.hasAttribute('data-editor-zero-width');
    const isMarkPlaceholder = segment.hasAttribute(
      'data-editor-mark-placeholder'
    );
    const { length } = domNode.textContent;
    const attr = segment.getAttribute('data-editor-length');
    const trueLength = attr == null ? length : Number.parseInt(attr, 10);
    const end = start + trueLength;
    const editableStartOffset =
      isMarkPlaceholder && segment.textContent?.startsWith('\uFEFF') ? 1 : 0;
    const editableEndOffset = isMarkPlaceholder ? editableStartOffset : length;

    if (snapToNextEditable) {
      domPoint = [
        isZeroWidth && !isDOMText(domNode) ? segment : domNode,
        editableStartOffset,
      ];
      break;
    }

    // Prefer putting the selection inside the mark placeholder to ensure
    // composed text is displayed with the correct marks.
    const nextSegment = segments[i + 1];
    if (
      resolvedPoint.offset === end &&
      nextSegment?.hasAttribute('data-editor-mark-placeholder')
    ) {
      const domText = nextSegment.childNodes[0];

      domPoint = [
        // COMPAT: If we don't explicity set the dom point to be on the
        // actual dom text element, chrome will put the selection behind
        // the actual dom text element, causing
        // domRange.getBoundingClientRect() calls on a collapsed selection
        // to return incorrect zero values
        // (https://bugs.chromium.org/p/chromium/issues/detail?id=435438)
        // which will cause issues when scrolling to it.
        isDOMText(domText) ? domText : nextSegment,
        nextSegment.textContent?.startsWith('\uFEFF') ? 1 : 0,
      ];
      break;
    }

    const nextIsReplace = Boolean(
      nextSegment?.hasAttribute('data-editor-decoration-replace')
    );
    const widgetAffinity =
      resolvedPoint.offset === end && !nextIsReplace
        ? getWidgetBoundaryAffinity(segment, nextSegment)
        : null;
    const shouldMoveToNext =
      resolvedPoint.offset === end &&
      Boolean(nextSegment) &&
      !nextIsReplace &&
      (widgetAffinity === 'after'
        ? affinity !== 'backward'
        : widgetAffinity === 'before'
          ? false
          : affinity === 'forward');

    if (
      resolvedPoint.offset < end ||
      (resolvedPoint.offset === end && !shouldMoveToNext)
    ) {
      const offset = isMarkPlaceholder
        ? editableStartOffset
        : Math.min(length, Math.max(0, resolvedPoint.offset - start));
      domPoint = [domNode, offset];
      break;
    }

    lastEditable = [domNode, editableEndOffset];
    start = end;
  }

  if (!domPoint) {
    if (lastEditable) return lastEditable;
    return null;
  }

  return domPoint;
};

const readTextToCaret = (editor: DOMEditor<any>, from: Point) => {
  if (
    getEditorDOMViewRoot(editor, from.root) !== getEditorDOMViewRoot(editor)
  ) {
    return null;
  }

  const root = DOMEditorImpl.root(editor);
  const start = root ? resolveDOMPointInRoot(editor, from, root) : null;

  if (!root || !start) return null;

  const selectionScope = isDOMElement(start[0])
    ? start[0]
    : (start[0].parentElement ?? root);
  const selection = getSelection(
    selectionScope.getRootNode() as Document | ShadowRoot
  );
  const points = readEditableDOMSelectionPoints(selectionScope, selection);
  const focus = points?.focus[0];
  const focusOffset = points?.focus[1];
  const focusElement = isDOMElement(focus) ? focus : focus?.parentElement;
  const focusEditor = focusElement
    ? closestShadowAware(focusElement, '[data-editor="true"]')
    : null;

  if (
    !focus ||
    focusOffset === undefined ||
    focusEditor !== root ||
    start[0].getRootNode() !== focus.getRootNode()
  ) {
    return null;
  }

  const range = root.ownerDocument.createRange();

  range.setStart(start[0], start[1]);
  if (range.comparePoint(focus, focusOffset) < 0) return null;
  range.setEnd(focus, focusOffset);

  const contents = range.cloneContents();

  for (const hidden of contents.querySelectorAll(
    '[contenteditable="false" i], [data-editor="true"]'
  )) {
    hidden.remove();
  }

  return (contents.textContent ?? '').replaceAll('\uFEFF', '');
};

const getDOMPointTextHost = ([node]: DOMPoint) => {
  const element = isDOMElement(node) ? node : node.parentElement;

  return element && getTextHost(element);
};

const resolvePaintedDOMPoint = (editor: DOMEditor<any>, point: Point) =>
  resolveDOMPointInRoot(editor, point, undefined, undefined, {
    checkPageText: true,
  });

const resolvePaintedDOMRange = (editor: DOMEditor<any>, range: Range) =>
  resolveDOMRangeInRoot(editor, range, undefined, { checkPageText: true });

/** Resolve native coordinates within an exact mounted DOM root. @internal */
export const resolveDOMRangeInRoot = (
  editor: DOMEditor<any>,
  range: Range,
  root?: HTMLElement | null,
  {
    checkPageText = false,
  }: {
    checkPageText?: boolean;
  } = {}
): DOMRange | null => {
  const { anchor, focus } = range;
  const isBackward = RangeApi.isBackward(range);
  const collapsed = RangeApi.isCollapsed(range);
  const domAnchor = resolveDOMPointInRoot(
    editor,
    anchor,
    root,
    collapsed ? undefined : isBackward ? 'backward' : 'forward',
    { checkPageText }
  );

  if (!domAnchor) {
    return null;
  }

  const domFocus = collapsed
    ? domAnchor
    : resolveDOMPointInRoot(
        editor,
        focus,
        root,
        isBackward ? 'forward' : 'backward',
        { checkPageText }
      );

  if (!domFocus) {
    return null;
  }

  const window =
    root?.ownerDocument.defaultView ??
    EDITOR_TO_WINDOW.get(editor) ??
    domAnchor[0].ownerDocument?.defaultView ??
    null;

  if (!window) {
    return null;
  }

  if (checkPageText && !collapsed) {
    const [start, end] = isBackward
      ? [[focus, domFocus] as const, [anchor, domAnchor] as const]
      : [[anchor, domAnchor] as const, [focus, domFocus] as const];
    const startHost = getDOMPointTextHost(start[1]);
    const endHost = getDOMPointTextHost(end[1]);
    const startKey = editorGetNodeKey(editor, start[0].path);
    const endKey = editorGetNodeKey(editor, end[0].path);
    const textRoot = startHost && getTextRoot(startHost);

    if (
      startHost &&
      endHost &&
      startKey &&
      endKey &&
      (!textRoot ||
        !isDOMRangePainted(
          editor,
          textRoot,
          [startHost, startKey],
          [endHost, endKey]
        ))
    ) {
      return null;
    }
  }

  const domRange = window.document.createRange();
  const [startNode, startOffset] = isBackward ? domFocus : domAnchor;
  const [endNode, endOffset] = isBackward ? domAnchor : domFocus;

  // A Plite Point at zero-width Leaf always has an offset of 0 but a native DOM selection at
  // zero-width node has an offset of 1 so we have to check if we are in a zero-width node and
  // adjust the offset accordingly.
  const startEl = isDOMElement(startNode) ? startNode : startNode.parentElement;
  const isStartAtZeroWidth = !!startEl?.getAttribute('data-editor-zero-width');
  const endEl = isDOMElement(endNode) ? endNode : endNode.parentElement;
  const isEndAtZeroWidth = !!endEl?.getAttribute('data-editor-zero-width');

  try {
    domRange.setStart(startNode, isStartAtZeroWidth ? 1 : startOffset);
    domRange.setEnd(endNode, isEndAtZeroWidth ? 1 : endOffset);
  } catch {
    return null;
  }

  return domRange;
};

const isTargetInsideVoid = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: DOMEditor<V, TPlugins>,
  target: EventTarget | null
): boolean => {
  if (!DOMEditorImpl.hasTarget(editor, target)) return false;

  const editorNode = DOMEditorImpl.resolveNode(editor, target);

  return (
    !!editorNode &&
    NodeApi.isElement(editorNode) &&
    editorIsVoid(editor, editorNode)
  );
};

const DOMEditorImpl: DOMEditorInterface = {
  blur: (editor) => {
    supersedeFocusRequest(editor);
    setEditorFocused(editor, false, { sync: false });

    const el = DOMEditorImpl.editable(editor);
    const focused = findFocusedDOMBlurTarget(editor, el);
    const pageTarget = focused?.editable ?? el;

    clearPageFocusRequestOwner(editor, pageTarget);

    if (focused && focused.view !== editor) {
      supersedeFocusRequest(focused.view);
      setEditorFocused(focused.view, false, { sync: false });
      clearPageFocusRequestOwner(focused.view, pageTarget);
    }

    if (focused) {
      focused.blurTarget.blur();
    } else {
      const root = DOMEditorImpl.resolveDocumentOrShadowRoot(editor);

      if (el && root) {
        const focusElement =
          findFocusedNodeSelectionTarget(el) ??
          findDOMRootRuntime(el)?.nodeSelectionFocus() ??
          null;

        if (focusElement && isElementFocused(focusElement)) {
          focusElement.blur();
        } else if (isElementFocused(el)) {
          el.blur();
        }
      }
    }

    if (
      focused &&
      focused.view !== editor &&
      !focused.view.read.view.isFocused()
    ) {
      setEditorFocused(focused.view, false);
    }

    if (!editor.read.view.isFocused()) {
      setEditorFocused(editor, false);
    }
  },

  deselect: (editor) => {
    const selection = editor.read((state) => state.selection());
    const el = DOMEditor.editable(editor);

    if (el) {
      clearEditableDOMSelection(el, { editor, policy: 'owned' });
    }

    if (selection) {
      editor.update((tx) => {
        tx.selection.set(null);
      });
    }
  },

  editable: (editor, root) => {
    const rootKey = getEditorDOMViewRoot(editor, root);
    if (rootKey === getEditorDOMViewRoot(editor)) {
      const mountedRoot = resolveMountedEditorDOMRoot(editor);
      if (mountedRoot !== undefined) return mountedRoot;
    }
    const editable = EDITOR_TO_DOM_EDITABLE.get(editor)?.get(rootKey);

    if (editable) return editable;

    if (root === undefined || rootKey === editor.read.view.root()) {
      return EDITOR_TO_ELEMENT.get(editor) ?? null;
    }

    return null;
  },

  resolveDocumentOrShadowRoot: (editor) => {
    const el = DOMEditorImpl.editable(editor);

    if (!el) return null;
    const root = el.getRootNode() as Document | ShadowRoot;
    const view = el.ownerDocument.defaultView;

    if (
      root === el.ownerDocument ||
      (view?.ShadowRoot && root instanceof view.ShadowRoot) ||
      'host' in root
    ) {
      return root;
    }

    return el.ownerDocument;
  },

  resolveEventRange: (editor, event) => {
    const resolvedEvent = 'nativeEvent' in event ? event.nativeEvent : event;

    const { clientX: x, clientY: y, target } = resolvedEvent;

    if (x == null || y == null) {
      return null;
    }

    const targetBoundaryPoint = isDOMNode(target)
      ? resolvePlitePointFromDOMCoverageBoundary(editor, [target, 0])
      : null;

    if (targetBoundaryPoint) {
      return editorRange(editor, targetBoundaryPoint);
    }

    const targetIsOwned =
      isDOMNode(target) &&
      (() => {
        try {
          return DOMEditorImpl.hasDOMNode(editor, target);
        } catch {
          return false;
        }
      })();
    const node = isDOMNode(target)
      ? DOMEditorImpl.resolveNode(editor, target)
      : null;
    const path = node ? DOMEditorImpl.resolvePath(editor, node) : null;

    if (!targetIsOwned && (!node || !path)) {
      return null;
    }

    const voidRange = resolveVoidEventRange(editor, {
      node,
      path,
      resolveDOMNode: (targetNode) =>
        DOMEditorImpl.resolveDOMNode(editor, targetNode),
      target,
      x,
      y,
    });

    if (voidRange) {
      return voidRange;
    }

    if (
      eventCarriesBlockFragment(
        editor,
        resolvedEvent as DragEvent | ClipboardEvent
      ) &&
      isDOMNode(target)
    ) {
      const blockFragmentRange = resolveBlockFragmentDropRange(editor, {
        path,
        resolveDOMNode: (targetNode) =>
          DOMEditorImpl.resolveDOMNode(editor, targetNode),
        y,
      });

      if (blockFragmentRange) {
        return blockFragmentRange;
      }
    }

    const point = resolvePointNearCoordinates(editor, target, x, y);

    return point ? editorRange(editor, point) : null;
  },

  resolvePath: (editor, node) => resolvePliteNodePath(editor, node),

  focus: (editor, options = {}) => {
    const retries = options.retries ?? 50;

    supersedeFocusRequest(editor);

    // Return if no dom node is associated with the editor, which means the editor is not yet mounted
    // or has been unmounted. This can happen especially, while retrying to focus the editor.
    const el = DOMEditorImpl.editable(editor);
    const root = DOMEditorImpl.resolveDocumentOrShadowRoot(editor);

    if (!el || !root) {
      return;
    }

    if (retries <= 0) {
      return;
    }

    claimFocusRequest(editor, el);
    const superseded = watchFocusSuperseded(editor, el);
    const dirtyTarget = findDOMRootRuntime(el)?.editor;

    if (
      IS_NODE_MAP_DIRTY.get(editor) ||
      (dirtyTarget &&
        dirtyTarget !== editor &&
        IS_NODE_MAP_DIRTY.get(dirtyTarget))
    ) {
      const generation = getPlacementGeneration(editor);
      const pendingKey = dirtyTarget ?? editor;
      const pendingRequest: PendingDirtyFocusRequest = {
        activeBefore: focusedElementOnPage(el),
        editor,
        element: el,
        generation,
        options,
        pageOwner: readFocusRequest(el),
      };
      const clearPendingRequest = () => {
        if (PENDING_DIRTY_FOCUS_BY_TARGET.get(pendingKey) === pendingRequest) {
          PENDING_DIRTY_FOCUS_BY_TARGET.delete(pendingKey);
        }
      };

      PENDING_DIRTY_FOCUS_BY_TARGET.set(pendingKey, pendingRequest);

      let cancelRetry = () => {};
      let unsubscribeClean = () => {};
      let cancelSchedule = () => {};
      let settled = false;
      const runRetry = () => {
        if (settled) return;
        settled = true;
        clearPendingRequest();
        unsubscribeClean();
        cancelSchedule();
        cancelRetry();
        if (superseded() || placedSince(editor, generation)) return;
        DOMEditorImpl.focus(editor, { ...options, retries: retries - 1 });
      };
      const cleanTarget =
        dirtyTarget && IS_NODE_MAP_DIRTY.get(dirtyTarget)
          ? dirtyTarget
          : editor;

      unsubscribeClean = onDOMNodeMapClean(cleanTarget, runRetry);
      cancelSchedule = scheduleEditorDOMPhase(
        editor,
        'dom-write',
        'dom-editor-focus-retry',
        runRetry,
        {
          delay: 10,
          key: 'dom-editor-focus-retry',
          timing: 'timeout',
        }
      );

      cancelRetry = registerFocusRetryCancel(editor, () => {
        settled = true;
        clearPendingRequest();
        unsubscribeClean();
        cancelSchedule();
      });
      return;
    }

    if (findDOMRootRuntime(el)?.focusSelection(el)) return;

    const activeBeforeCaret = focusedElementOnPage(el);
    const selection = ensureFocusCaret(editor, el);

    if (
      superseded() ||
      movedFocusElsewhere(el, activeBeforeCaret, focusedElementOnPage(el))
    ) {
      return;
    }

    const focusPlacement = getPlacementGeneration(editor);
    const selectionAtFocus = selection
      ? getSelectionDOMRange(editor, selection)
      : null;

    const syncDomSelection = () => {
      const rootRuntime = findDOMRootRuntime(el);

      if (rootRuntime?.isSelectionHeld()) return;
      const innerSelection = resolveNextKeyCaret(editor, el);

      if (!innerSelection) return;

      const projectedSelection = getSelectionDOMRange(editor, innerSelection);
      const view = projectedSelection
        ? reachAt(editor, projectedSelection)
        : null;
      const targetEditable =
        (view && view !== editor ? DOMEditorImpl.editable(view) : null) ?? el;
      const targetRuntime = findDOMRootRuntime(targetEditable);

      if (targetRuntime?.isSelectionHeld()) return;
      if (
        targetRuntime?.exportSelection({
          coverageMode: 'model-only',
          forceModelExport: true,
          requireFocused: true,
          skipScroll: true,
        }) !== undefined
      ) {
        return;
      }

      if (!projectedSelection) {
        clearEditableDOMSelection(el, { editor });
        return;
      }
      const domRange =
        view && resolveDOMRangeInRoot(view, projectedSelection, undefined);

      if (domRange) {
        writeEditableDOMSelection(
          targetEditable,
          getDOMRangeSelectionPoints(
            domRange,
            RangeApi.isBackward(projectedSelection)
          ),
          { editor: view ?? editor, policy: 'focused' }
        );
      }
    };
    const trySyncDomSelection = () => {
      try {
        syncDomSelection();
        return true;
      } catch {
        return false;
      }
    };
    let ownedActiveElement: Element | null =
      root.activeElement === el ||
      (root.activeElement && containsShadowAware(el, root.activeElement))
        ? root.activeElement
        : null;
    const settleFocus = () => {
      if (superseded()) return;

      const liveElement = DOMEditorImpl.editable(editor);

      if (liveElement !== el || !el.isConnected || el.getRootNode() !== root) {
        return;
      }

      const rootActiveElement = root.activeElement;
      const shadowHost = 'host' in root ? root.host : null;
      const activeElement =
        rootActiveElement ??
        (root === el.ownerDocument ? null : el.ownerDocument.activeElement);

      if (isElementFocused(el)) {
        if (placedSince(editor, focusPlacement)) return;
        trySyncDomSelection();
        return;
      }
      if (
        activeElement &&
        activeElement !== el &&
        activeElement.isConnected &&
        containsShadowAware(el, activeElement)
      ) {
        ownedActiveElement = activeElement;
        return;
      }

      const pageActive = focusedElementOnPage(el);
      const lostToInactiveHost =
        isInactivePageFocus(el, pageActive) ||
        (rootActiveElement === null && activeElement === shadowHost) ||
        (activeElement !== null &&
          activeElement === ownedActiveElement &&
          !activeElement.isConnected);

      if (!lostToInactiveHost) {
        supersedeFocusRequest(editor);
        return;
      }

      const focused = focusEditableElement(editor, el);
      if (superseded()) return;
      if (focused) {
        trySyncDomSelection();
      }
    };
    const scheduleFocusSettle = () => {
      scheduleEditorDOMPhase(
        editor,
        'dom-write',
        'dom-editor-focus-settle-microtask',
        settleFocus,
        {
          key: 'dom-editor-focus-settle-microtask',
          timing: 'microtask',
        }
      );
      scheduleEditorDOMPhase(
        editor,
        'dom-write',
        'dom-editor-focus-settle-frame',
        settleFocus,
        {
          key: 'dom-editor-focus-settle-frame',
          timing: 'animation-frame',
        }
      );
      scheduleEditorDOMPhase(
        editor,
        'dom-write',
        'dom-editor-focus-settle-timeout',
        settleFocus,
        {
          delay: FOCUS_SETTLE_TIMEOUT,
          key: 'dom-editor-focus-settle-timeout',
          timing: 'timeout',
        }
      );
    };

    if (!isElementFocused(el)) {
      const { activeElement } = root;

      if (
        isDOMElement(activeElement) &&
        activeElement !== el &&
        containsShadowAware(el, activeElement) &&
        'blur' in activeElement &&
        typeof activeElement.blur === 'function'
      ) {
        const activeBeforeBlur = focusedElementOnPage(el);

        activeElement.blur();
        if (
          superseded() ||
          movedFocusElsewhere(el, activeBeforeBlur, focusedElementOnPage(el))
        ) {
          return;
        }
      }

      const focused = focusEditableElement(editor, el);
      if (superseded()) return;
      if (focused) {
        trySyncDomSelection();
      }
      if (selectionAtFocus) {
        scheduleEditorDOMPhase(
          editor,
          'selection-repair',
          'dom-editor-focus-selection-sync',
          () => {
            if (superseded() || !isElementFocused(el)) {
              return;
            }

            const currentSelection = getSelectionDOMRange(
              editor,
              resolveNextKeyCaret(editor, el)
            );

            if (
              !currentSelection ||
              !RangeApi.equals(currentSelection, selectionAtFocus)
            ) {
              return;
            }

            trySyncDomSelection();
          },
          {
            key: 'dom-editor-focus-selection-sync',
            timing: 'microtask',
          }
        );
      }
      scheduleFocusSettle();
      return;
    }

    setEditorFocused(editor, true);
    trySyncDomSelection();
    scheduleFocusSettle();
  },

  resolveWindow: (editor) =>
    DOMEditorImpl.editable(editor)?.ownerDocument?.defaultView ?? null,

  hasDOMNode: (editor, target, options = {}) => {
    const { editable = false } = options;
    const editorEl = DOMEditorImpl.editable(editor);
    if (!editorEl) return false;
    let targetEl: HTMLElement | null | undefined;

    // COMPAT: In Firefox, reading `target.nodeType` will throw an error if
    // target is originating from an internal "restricted" element (e.g. a
    // stepper arrow on a number input). (2018/05/04)
    // https://github.com/ianstormtaylor/slate/issues/1819
    try {
      targetEl = asShadowElement(target) as HTMLElement | null;
    } catch (error) {
      if (
        error instanceof Error &&
        !error.message.includes(
          'Permission denied to access property "nodeType"'
        )
      ) {
        throw error;
      }
    }

    if (!targetEl) {
      return false;
    }

    const interactiveControl = closestShadowAware(
      targetEl,
      NATIVE_INTERACTIVE_CONTROL_SELECTOR
    );
    const isInternalControl =
      !!interactiveControl &&
      interactiveControl !== editorEl &&
      containsShadowAware(editorEl, interactiveControl);
    const isContentEditable =
      targetEl.isContentEditable ||
      (typeof targetEl.isContentEditable === 'boolean'
        ? closestShadowAware(targetEl, '[contenteditable="false" i]') ===
          editorEl
        : closestShadowAware(targetEl, '[contenteditable]') === editorEl);

    return (
      closestShadowAware(targetEl, '[data-editor]') === editorEl &&
      (!editable ||
        (!isInternalControl &&
          (isContentEditable ||
            !!targetEl.getAttribute('data-editor-zero-width'))))
    );
  },

  hasEditableTarget: (editor, target): target is DOMNode =>
    isDOMNode(target) &&
    DOMEditorImpl.hasDOMNode(editor, target, { editable: true }),

  hasSelectableTarget: (editor, target) =>
    DOMEditor.hasEditableTarget(editor, target) ||
    isTargetInsideVoid(editor, target),

  hasTarget: (editor, target): target is DOMNode =>
    isDOMNode(target) && DOMEditorImpl.hasDOMNode(editor, target),

  clipboard: {
    insertData: (editor, data) => insertDOMData(editor, data),

    writeSelection: (editor, data) => {
      writeDOMSelectionData(editor, data);
    },
  },

  isComposing: (editor) => getEditorViewState(editor, 'composing'),

  isFocused: (editor) => getEditorViewState(editor, 'focused'),

  isReadOnly: (editor) => getEditorViewState(editor, 'readOnly'),

  isTargetInsideNonReadonlyVoid: (editor, target) =>
    !getEditorViewState(editor, 'readOnly') &&
    !(
      isDOMNode(target) &&
      isNonEditableAttribute(
        closestShadowAware(asShadowElement(target), '[data-editor="true"]')
      )
    ) &&
    isTargetInsideVoid(editor, target),

  resolveDOMNode: (editor, nodeOrKey) => {
    const editorElement = DOMEditorImpl.editable(editor);
    if (nodeOrKey === editor) return editorElement;
    if (editorElement?.isConnected !== true) return null;
    let node: Node;

    if (typeof nodeOrKey === 'string') {
      const nodeKey = nodeOrKey;
      const entry = editor.read((state) => {
        const found = state.nodes.get(nodeKey);

        if (!found) return null;
        const inRoot = state.nodes.get(found[1]);

        return inRoot && inRoot[0] === found[0] ? found : null;
      });

      if (!entry) return null;
      const registered = findRegisteredDOMNode(editor, nodeKey, editorElement);
      if (registered) return registered;
      node = entry[0];
      if (NodeApi.isEditor(node)) return null;

      const mounted = findMountedDOMNodeByPath(editor, entry[1]);

      if (!mounted || !isMountedEditorDOMNode(editor, mounted)) return null;
      ELEMENT_TO_NODE.set(mounted, node);
      return mounted;
    }
    node = nodeOrKey;
    if (NodeApi.isEditor(node)) return null;
    const resolved = editor.read((state) => {
      const path = state.nodes.path(node);

      if (path === undefined) return null;
      const key = state.key(path);

      return key ? { key, path } : null;
    });

    if (!resolved) return null;

    const registered = findRegisteredDOMNode(
      editor,
      resolved.key,
      editorElement
    );
    if (registered) return registered;

    const mounted = findMountedDOMNodeByPath(editor, resolved.path);

    if (!mounted || !isMountedEditorDOMNode(editor, mounted)) return null;
    ELEMENT_TO_NODE.set(mounted, node);
    return mounted;
  },

  resolveRawDOMPoint: (editor, point) => resolveDOMPointInRoot(editor, point),

  resolveRawDOMRange: (editor, range) => resolveDOMRangeInRoot(editor, range),

  resolveRangeRect: (editor, range) => {
    const root = DOMEditorImpl.editable(editor);

    if (!root) return null;

    const { affinity } = range as Range & { affinity?: 'backward' | 'forward' };

    return createDOMGeometryKernel({ root }).rangeRect(
      DOMEditor.resolveRawDOMRange(editor, range),
      {
        association: affinity === 'forward' ? 'forward' : 'backward',
        fallbackPoint: DOMEditorImpl.resolveRawDOMPoint(editor, range.anchor),
      }
    );
  },

  root: (editor) => {
    const mountedRoot = resolveMountedEditorDOMRoot(editor);
    return mountedRoot === undefined
      ? (EDITOR_TO_DOM_ROOT.get(editor) ??
          DOMEditorImpl.editable(editor) ??
          null)
      : mountedRoot;
  },

  scroll: (editor) =>
    getRegisteredScrollElement(editor) ??
    DOMEditorImpl.root(editor) ??
    DOMEditorImpl.editable(editor) ??
    null,

  registerRevealHandler: (editor, handler) => {
    const scope =
      getOwnViewPresentation(editor) ?? getScrollIntoViewScope(editor, editor);
    let handlers = PRESENTATION_TO_REVEAL_HANDLERS.get(scope);

    if (!handlers) {
      handlers = new Set();
      PRESENTATION_TO_REVEAL_HANDLERS.set(scope, handlers);
    }
    handlers.add(handler);

    return () => {
      handlers.delete(handler);
      if (handlers.size === 0) {
        PRESENTATION_TO_REVEAL_HANDLERS.delete(scope);
      }
    };
  },

  reveal: (editor, target, options) => {
    if (typeof editor.read === 'function' && editor.read.view.isComposing()) {
      return false;
    }

    const viewRoot =
      typeof editor.read === 'function' ? editor.read.view.root() : undefined;

    const stampRangeRoot = (range: Range, targetRoot: string): Range => {
      if (targetRoot === 'main') {
        const aHas = range.anchor.root !== undefined;
        const fHas = range.focus.root !== undefined;

        if (!aHas && !fHas) return range;

        return {
          anchor: { offset: range.anchor.offset, path: range.anchor.path },
          focus: { offset: range.focus.offset, path: range.focus.path },
        };
      }
      if (range.anchor.root === targetRoot && range.focus.root === targetRoot) {
        return range;
      }

      return {
        anchor: {
          offset: range.anchor.offset,
          path: range.anchor.path,
          root: targetRoot,
        },
        focus: {
          offset: range.focus.offset,
          path: range.focus.path,
          root: targetRoot,
        },
      };
    };

    const resolveTargetRange = (): Readonly<{
      range: Range;
      root: string;
    }> | null => {
      if (RangeApi.isRange(target)) {
        const targetRoot = toInternalRoot(
          target.anchor.root ?? target.focus.root ?? viewRoot
        );

        return {
          range: stampRangeRoot(target, targetRoot),
          root: targetRoot,
        };
      }
      if (PointApi.isPoint(target)) {
        const targetRoot = toInternalRoot(target.root ?? viewRoot);

        return {
          range: stampRangeRoot({ anchor: target, focus: target }, targetRoot),
          root: targetRoot,
        };
      }
      if (PathApi.isPath(target)) {
        const pt: Point =
          viewRoot === undefined
            ? { offset: 0, path: target }
            : { offset: 0, path: target, root: viewRoot };

        return {
          range: { anchor: pt, focus: pt },
          root: toInternalRoot(viewRoot),
        };
      }
      if (typeof target === 'string' && typeof editor.read === 'function') {
        const start = editor.read.points.start(target);

        if (start) {
          const targetRoot = toInternalRoot(start.root ?? viewRoot);

          return {
            range: stampRangeRoot({ anchor: start, focus: start }, targetRoot),
            root: targetRoot,
          };
        }
        const path = editor.read.nodes.path(target);

        if (path) {
          const pt: Point =
            viewRoot === undefined
              ? { offset: 0, path }
              : { offset: 0, path, root: viewRoot };

          return {
            range: { anchor: pt, focus: pt },
            root: toInternalRoot(viewRoot),
          };
        }
      }

      return null;
    };

    const resolved = resolveTargetRange();
    let revealed = false;

    // 1. Headless plugin reveal contributions (`BaseDetailsPlugin`, `BaseInlineTabGroupPlugin`, etc.).
    if (revealEditorTarget(editor, target)) {
      revealed = true;
    }

    // 2. Presentation-scoped reveal handlers (`FoldController`, custom view collapse owners).
    if (resolved) {
      const callerScope =
        getOwnViewPresentation(editor) ??
        getScrollIntoViewScope(editor, editor);
      const runPresentationHandlersForScope = (scope: object, range: Range) => {
        const handlers = PRESENTATION_TO_REVEAL_HANDLERS.get(scope);

        if (!handlers || handlers.size === 0) return;
        for (const handler of [...handlers]) {
          if (handler(range, options)) {
            revealed = true;
          }
        }
      };

      runPresentationHandlersForScope(callerScope, resolved.range);

      // 3. Mounted DOMCoverage boundaries & mounted presentation handlers on the target root and every ancestor owner root.
      const revealOnMountedRoot = (
        sourceView: typeof editor,
        rootName: string,
        rootRange: Range,
        skipCallerScopeHandlers: boolean
      ) => {
        const mounted = resolveMountedViewForRoot(editor, rootName);

        if (!mounted) return;
        const translated = translateRangeBetweenViews(
          sourceView,
          mounted,
          rootRange
        );

        if (!translated) return;
        const stampedTranslated = stampRangeRoot(translated, rootName);
        const mountedScope =
          getOwnViewPresentation(mounted) ??
          getScrollIntoViewScope(mounted, mounted);

        if (!skipCallerScopeHandlers || mountedScope !== callerScope) {
          runPresentationHandlersForScope(mountedScope, stampedTranslated);
        }
        const runtime = findEditorDOMRootRuntime(mounted);

        if (runtime?.domCoverage.revealRange(stampedTranslated, options)) {
          revealed = true;
        }
        if (
          mounted !== editor &&
          revealEditorTarget(mounted, stampedTranslated)
        ) {
          revealed = true;
        }
      };

      revealOnMountedRoot(editor, resolved.root, resolved.range, true);

      if (resolved.root !== 'main' && hasEditorRuntime(editor)) {
        const owner = getEditorRuntimeOwner(editor);
        const entryByRoot = new Map(
          readRootEntries(owner).map((entry) => [entry.root, entry] as const)
        );
        const visited = new Set<string>([resolved.root]);
        const queue: string[] = [resolved.root];

        for (const currentRoot of queue) {
          const entry = entryByRoot.get(currentRoot);

          if (!entry) continue;
          for (const edge of entry.owners) {
            const parentRoot = toInternalRoot(edge.root);
            const ownerPoint: Point =
              parentRoot === 'main'
                ? { offset: 0, path: edge.path }
                : { offset: 0, path: edge.path, root: parentRoot };
            const ownerRange: Range = {
              anchor: ownerPoint,
              focus: ownerPoint,
            };

            revealOnMountedRoot(owner, parentRoot, ownerRange, false);
            if (!visited.has(parentRoot)) {
              visited.add(parentRoot);
              queue.push(parentRoot);
            }
          }
        }
      }
    }

    return revealed;
  },

  scrollIntoView: (editor, target, options = { scrollMode: 'if-needed' }) => {
    const usesDefaultReveal = isDefaultScrollRevealOptions(options);
    const canReadEditor = typeof editor.read === 'function';
    const isLocationTarget =
      PathApi.isPath(target) ||
      PointApi.isPoint(target) ||
      RangeApi.isRange(target);
    const targetRoot = canReadEditor
      ? getScrollTargetRoot(editor, target)
      : null;
    const resolveTargetView = (): EditorType | null => {
      if (!canReadEditor) return editor;
      if (isLocationTarget) {
        return (
          reachAt(editor, target) ??
          (targetRoot ? resolveMountedViewForRoot(editor, targetRoot) : null)
        );
      }

      return hasMountedDocumentView(editor) ? resolveDOMReach(editor) : editor;
    };
    const initialView = resolveTargetView();
    const initialAncestorStep =
      !initialView && targetRoot
        ? findMountedAncestorRevealStep(editor, targetRoot)
        : null;
    const initialSchedulerView =
      initialView ?? initialAncestorStep?.ownerView ?? null;

    if (!initialSchedulerView) return () => {};

    const scrollScope = getScrollIntoViewScope(editor, initialSchedulerView);
    const scrollToken = nextScrollIntoViewToken(scrollScope);
    const isStale = () =>
      cancelled || VIEW_TO_SCROLL_TOKEN.get(scrollScope) !== scrollToken;
    const translateScrollTarget = (
      view: EditorType
    ): ScrollIntoViewTarget | null => {
      if (PathApi.isPath(target)) {
        return translatePathBetweenViews(
          editor,
          view,
          target,
          targetRoot ?? undefined
        );
      }
      if (PointApi.isPoint(target)) {
        return translatePointBetweenViews(editor, view, target);
      }
      if (RangeApi.isRange(target)) {
        return translateRangeBetweenViews(editor, view, target);
      }

      return target;
    };
    const initialPathTarget =
      initialView && PathApi.isPath(target)
        ? translatePathBetweenViews(
            editor,
            initialView,
            target,
            targetRoot ?? undefined
          )
        : null;
    const initialPathElement =
      initialView && initialPathTarget && typeof initialView.read === 'function'
        ? (() => {
            const node = initialView.read(
              (state) => state.nodes.get(initialPathTarget)?.[0]
            );

            return node ? DOMEditor.resolveDOMNode(initialView, node) : null;
          })()
        : null;
    const initialScrollMarginTop = initialPathElement
      ? readScrollMarginTop(initialPathElement)
      : 0;
    const resolveCulledPaths = (
      view: EditorType,
      viewTarget: ScrollIntoViewTarget
    ): Path[] => {
      if (PathApi.isPath(viewTarget)) return [viewTarget];
      if (PointApi.isPoint(viewTarget)) return [viewTarget.path];
      if (!RangeApi.isRange(viewTarget)) return [];

      const startPath = RangeApi.start(viewTarget).path;
      const endPath = RangeApi.end(viewTarget).path;

      if (
        PathApi.equals(startPath, endPath) ||
        typeof view.read !== 'function'
      ) {
        return [startPath];
      }

      const missing: Path[] = [];
      const startNode = view.read((state) => state.nodes.get(startPath)?.[0]);
      const endNode = view.read((state) => state.nodes.get(endPath)?.[0]);

      if (!startNode || !DOMEditor.resolveDOMNode(view, startNode)) {
        missing.push(startPath);
      }
      if (!endNode || !DOMEditor.resolveDOMNode(view, endNode)) {
        missing.push(endPath);
      }

      return missing.length > 0 ? missing : [startPath];
    };

    const alwaysMode =
      typeof options === 'object' && options?.scrollMode === 'always';
    const schedulePhase = (
      schedulerView: EditorType,
      label: string,
      callback: () => void
    ) =>
      scheduleEditorDOMPhase(
        schedulerView,
        alwaysMode ? 'post-selection' : 'dom-write',
        label,
        callback,
        {
          key: 'dom-editor-scroll-into-view',
          timing: 'animation-frame',
        }
      );

    let cancelled = false;
    let retriedTarget = false;
    const revealedAncestors = new Set<string>();
    let cancelRetry: (() => void) | undefined;

    const revealCulledOnView = (view: EditorType, paths: readonly Path[]) => {
      if (paths.length === 0) return false;
      const editable =
        EDITOR_TO_ELEMENT.get(view) ??
        (typeof view.read === 'function' ? DOMEditorImpl.editable(view) : null);
      const reveal = editable
        ? ELEMENT_TO_ROOT_REVEAL.get(editable)?.revealCulled
        : undefined;

      if (!reveal) return false;

      let revealed = false;

      for (const path of paths) {
        if (reveal(path, 'auto') === true) revealed = true;
        if (isStale()) return false;
      }

      return revealed;
    };

    const retryAfterTargetReveal = (
      view: EditorType,
      viewTarget: ScrollIntoViewTarget
    ) => {
      if (isStale() || retriedTarget) return false;
      const paths = resolveCulledPaths(view, viewTarget);

      if (!revealCulledOnView(view, paths) || isStale()) return false;
      retriedTarget = true;
      cancelRetry = schedulePhase(
        view,
        'dom-editor-scroll-into-view-retry',
        run
      );

      return true;
    };

    const collectCandidateNodeKeys = (
      view: EditorType,
      scrollTarget: Path | Point | Range
    ): NodeKey[] | undefined => {
      const targetPath = PathApi.isPath(scrollTarget)
        ? scrollTarget
        : PointApi.isPoint(scrollTarget)
          ? scrollTarget.path
          : RangeApi.isRange(scrollTarget)
            ? scrollTarget.focus.path
            : null;

      if (!targetPath || targetPath.length === 0) return undefined;

      const keys: NodeKey[] = [];
      let current: Path = targetPath;

      while (current.length > 0) {
        if (editorHasPath(view, current)) {
          const key = editorGetNodeKey(view, current);

          if (key) keys.push(key);
        }
        current = current.slice(0, -1);
      }

      return keys.length > 0 ? keys : undefined;
    };

    const scrollExternalTextTarget = (
      view: EditorType,
      scrollTarget: Path | Point | Range
    ) => {
      const editable =
        EDITOR_TO_ELEMENT.get(view) ??
        (typeof view.read === 'function' ? DOMEditorImpl.editable(view) : null);
      const resolved = editable
        ? resolveForeignSurfaceScrollTarget(
            editable,
            scrollTarget,
            collectCandidateNodeKeys(view, scrollTarget)
          )
        : null;

      if (!resolved) return false;

      if (resolved.path) {
        revealInEditableRoot(resolved.host, resolved.path);
      }
      const revealedRect = resolved.scroll();

      if (isStale()) return true;

      const baseRect =
        revealedRect && isUsableScrollRect(revealedRect)
          ? revealedRect
          : resolved.host.getBoundingClientRect();

      if (!isUsableScrollRect(baseRect)) return true;

      const optionMargin =
        typeof options === 'object' && options !== null
          ? resolveScrollMargin(options.scrollMargin)
          : null;

      scrollRectIntoView({
        options,
        primaryScrollElement: getRegisteredScrollElement(view),
        rect: toScrollRect(baseRect),
        scrollMarginTop: PathApi.isPath(scrollTarget)
          ? Math.max(
              initialPathElement
                ? initialScrollMarginTop
                : readScrollMarginTop(resolved.host),
              optionMargin?.top ?? 0
            )
          : undefined,
        startElement: resolved.host,
      });

      return true;
    };

    const run = () => {
      if (isStale()) return;

      const activeView = resolveTargetView();

      if (!activeView) {
        if (!targetRoot) return;
        const step = findMountedAncestorRevealStep(editor, targetRoot);

        if (!step) return;
        const stepKey = `${step.ownerRoot}:${step.ownerPath.join('.')}`;

        if (revealedAncestors.has(stepKey)) return;
        revealedAncestors.add(stepKey);
        if (
          !revealCulledOnView(step.ownerView, [step.ownerPath]) ||
          isStale()
        ) {
          return;
        }
        cancelRetry = schedulePhase(
          step.ownerView,
          'dom-editor-scroll-into-view-ancestor-retry',
          run
        );

        return;
      }

      const viewTarget = translateScrollTarget(activeView);

      if (!viewTarget) return;

      const canReadActiveView = typeof activeView.read === 'function';

      if (PathApi.isPath(viewTarget)) {
        const node = canReadActiveView
          ? activeView.read((state) => state.nodes.get(viewTarget)?.[0])
          : undefined;
        const element = node
          ? DOMEditor.resolveDOMNode(activeView, node)
          : null;

        if (!element) {
          if (scrollExternalTextTarget(activeView, viewTarget)) return;
          retryAfterTargetReveal(activeView, viewTarget);

          return;
        }

        revealInEditableRoot(element, viewTarget);
        const rect = element.getBoundingClientRect();

        if (isUsableScrollRect(rect)) {
          scrollRectIntoView({
            options,
            primaryScrollElement: getRegisteredScrollElement(activeView),
            rect: toScrollRect(rect),
            scrollMarginTop: initialPathElement
              ? Math.max(initialScrollMarginTop, readScrollMarginTop(element))
              : undefined,
            startElement: element,
          });
        }

        return;
      }

      const domRange = PointApi.isPoint(viewTarget)
        ? DOMEditor.resolveRawDOMRange(activeView, {
            anchor: viewTarget,
            focus: viewTarget,
          })
        : RangeApi.isRange(viewTarget)
          ? DOMEditor.resolveRawDOMRange(activeView, viewTarget)
          : viewTarget;

      if (!domRange) {
        if (
          (PointApi.isPoint(viewTarget) || RangeApi.isRange(viewTarget)) &&
          scrollExternalTextTarget(activeView, viewTarget)
        ) {
          return;
        }
        retryAfterTargetReveal(activeView, viewTarget);

        return;
      }

      const leafElement = (
        isDOMElement(domRange.startContainer)
          ? domRange.startContainer
          : domRange.startContainer.parentElement
      ) as HTMLElement | null;

      if (!leafElement) return;

      if (PointApi.isPoint(viewTarget)) {
        revealInEditableRoot(leafElement, viewTarget.path);
      } else if (RangeApi.isRange(viewTarget)) {
        revealInEditableRoot(leafElement, RangeApi.start(viewTarget).path);
      }

      if (usesDefaultReveal) {
        const range = RangeApi.isRange(viewTarget)
          ? viewTarget
          : PointApi.isPoint(viewTarget)
            ? null
            : editor.read((state) => state.selection());

        scrollDOMRangeFocusIntoViewIfNeeded(
          domRange,
          Boolean(range && RangeApi.isBackward(range))
        );

        return;
      }

      const rangeRect = domRange.collapsed
        ? resolveCollapsedRangeRect(
            domRange,
            getRegisteredScrollElement(activeView)
          )
        : typeof domRange.getBoundingClientRect === 'function'
          ? domRange.getBoundingClientRect()
          : null;
      const baseRect =
        rangeRect && isUsableScrollRect(rangeRect)
          ? rangeRect
          : leafElement.getBoundingClientRect();

      if (!isUsableScrollRect(baseRect)) return;

      scrollRectIntoView({
        options,
        primaryScrollElement: getRegisteredScrollElement(activeView),
        rect: toScrollRect(baseRect),
        startElement: leafElement,
      });
    };

    if (!alwaysMode) {
      const cancelInitial = schedulePhase(
        initialSchedulerView,
        'dom-editor-scroll-into-view',
        run
      );

      return () => {
        cancelled = true;
        cancelInitial();
        cancelRetry?.();
      };
    }

    let cancelScroll: (() => void) | undefined;
    const cancelSettle = schedulePhase(
      initialSchedulerView,
      'dom-editor-scroll-into-view-settle',
      () => {
        if (cancelled) return;
        cancelScroll = schedulePhase(
          initialSchedulerView,
          'dom-editor-scroll-into-view',
          run
        );
      }
    );

    return () => {
      cancelled = true;
      cancelSettle();
      cancelScroll?.();
      cancelRetry?.();
    };
  },

  resolveNode: (editor, domNode) => {
    const editorEl = DOMEditorImpl.editable(editor);
    const domTargetEl = isDOMElement(domNode)
      ? domNode
      : (domNode.parentElement ??
        (domNode.parentNode?.nodeType === 11 && 'host' in domNode.parentNode
          ? (domNode.parentNode as ShadowRoot).host
          : null));

    if (
      !editorEl ||
      !domTargetEl ||
      closestShadowAware(domTargetEl, '[data-editor]') !== editorEl
    ) {
      return null;
    }

    const textFlowEntry = resolveDOMTextFlowEntry(domNode, 0);

    if (textFlowEntry) {
      const flowNode = editor.read((state) => {
        const path = state.nodes.path(textFlowEntry.nodeKey as NodeKey);

        return path ? state.nodes.get(path)?.[0] : undefined;
      });

      if (flowNode && NodeApi.isDescendant(flowNode)) return flowNode;
    }

    let domEl: DOMElement | null = domTargetEl;

    if (!domEl.hasAttribute('data-editor-node')) {
      domEl = closestShadowAware(domEl, '[data-editor-node]');
    }

    const belongsToEditor =
      domEl && closestShadowAware(domEl, '[data-editor]') === editorEl;
    const node = belongsToEditor
      ? ELEMENT_TO_NODE.get(domEl as HTMLElement)
      : null;
    const mountedPath =
      domEl && belongsToEditor
        ? resolveMountedDOMPath(editor, domEl as HTMLElement)
        : null;

    if (mountedPath) {
      const mountedNode = editor.read((state) => {
        const candidate = state.nodes.get(mountedPath)?.[0];

        return candidate && NodeApi.isDescendant(candidate)
          ? candidate
          : undefined;
      });

      if (!mountedNode) return null;
      if (mountedNode === node) return node;

      ELEMENT_TO_NODE.set(domEl as HTMLElement, mountedNode);

      return mountedNode;
    }

    if (node && resolvePliteNodePath(editor, node)) return node;

    return null;
  },

  resolvePoint: (
    editor: DOMEditor<any>,
    domPoint: DOMPoint,
    options: {
      exactMatch: boolean;
      searchDirection?: 'forward' | 'backward';
    }
  ): Point | null => {
    const { exactMatch } = options;
    const boundaryPlitePoint = resolvePlitePointFromDOMCoverageBoundary(
      editor,
      domPoint
    );

    if (boundaryPlitePoint) {
      return boundaryPlitePoint;
    }

    const [nearestNode, nearestOffset] = exactMatch
      ? domPoint
      : normalizeDOMPoint(domPoint);
    const editorEl = DOMEditorImpl.editable(editor);
    const nearestEl = isDOMElement(nearestNode)
      ? nearestNode
      : nearestNode.parentElement;

    if (
      !editorEl ||
      !nearestEl ||
      closestShadowAware(nearestEl, '[data-editor]') !== editorEl
    ) {
      return null;
    }

    const textFlowEntry = resolveDOMTextFlowEntry(nearestNode, nearestOffset);

    if (textFlowEntry) {
      const flowMatch = editor.read((state) => {
        const path = state.nodes.path(textFlowEntry.nodeKey as NodeKey);

        return path ? state.nodes.get(path) : undefined;
      });

      if (flowMatch && NodeApi.isText(flowMatch[0])) {
        return {
          path: [...flowMatch[1]] as Path,
          offset: Math.max(
            0,
            Math.min(flowMatch[0].text.length, textFlowEntry.offset)
          ),
        };
      }
    }
    const parentNode = isDOMElement(nearestNode.parentNode)
      ? nearestNode.parentNode
      : null;
    let { searchDirection } = options;
    let textNode: DOMElement | null = null;
    let offset = 0;

    if (parentNode) {
      const potentialVoidNode = closestShadowAware(
        parentNode,
        '[data-editor-void="true"]'
      );
      // Need to ensure that the closest void node is actually a void node
      // within this editor, and not a void node within some parent editor. This can happen
      // if this editor is within a void node of another editor ("nested editors", like in
      // the "Editable Voids" example on the docs site).
      const voidNode =
        potentialVoidNode && containsShadowAware(editorEl, potentialVoidNode)
          ? potentialVoidNode
          : null;
      const potentialNonEditableNode = closestShadowAware(
        parentNode,
        '[contenteditable="false" i]'
      );
      const nonEditableNode =
        potentialNonEditableNode &&
        containsShadowAware(editorEl, potentialNonEditableNode)
          ? potentialNonEditableNode
          : null;
      const potentialLeafNode = closestShadowAware(
        parentNode,
        '[data-editor-leaf]'
      );
      let leafNode =
        potentialLeafNode &&
        closestShadowAware(potentialLeafNode, '[data-editor]') === editorEl
          ? potentialLeafNode
          : null;
      let domNode: DOMElement | null = null;

      // Calculate how far into the text node the `nearestNode` is, so that we
      // can determine what the offset relative to the text node is.
      if (leafNode) {
        textNode = closestShadowAware(leafNode, '[data-editor-node="text"]');

        if (textNode) {
          const textFlowOffset = resolveDOMTextFlowOffset(
            textNode as HTMLElement,
            nearestNode,
            nearestOffset
          );

          if (textFlowOffset != null) {
            offset = textFlowOffset;
          } else {
            const ownerDoc = textNode.ownerDocument;
            const readSegmentTextLength = (
              container: DOMNode,
              endNode: DOMNode,
              endOffset: number
            ) => {
              const range = (container.ownerDocument ?? ownerDoc).createRange();
              range.setStart(container, 0);
              range.setEnd(endNode, endOffset);

              const contents = range.cloneContents();
              let replacedLength = 0;
              const replaceNodes = Array.from(
                contents.querySelectorAll('[data-editor-decoration-replace]')
              );

              for (const el of replaceNodes) {
                const nestedInOther = el.parentElement?.closest(
                  '[data-editor-decoration-replace], [data-editor-decoration-widget], [data-editor]'
                );

                if (nestedInOther) continue;
                const lengthAttr = el.getAttribute('data-editor-length');
                const parsed =
                  lengthAttr === null ? 0 : Number.parseInt(lengthAttr, 10);

                if (Number.isFinite(parsed) && parsed > 0) {
                  replacedLength += parsed;
                }
              }

              const removals: Element[] = Array.from(
                contents.querySelectorAll(
                  '[data-editor-zero-width], [contenteditable="false" i]'
                )
              );

              removals.forEach((el) => {
                // COMPAT: While composing at the start of a text node, some keyboards put
                // the text content inside the zero width space.
                const textContent = el.textContent ?? '';
                if (
                  isAndroidDOMHost(el) &&
                  !exactMatch &&
                  el.hasAttribute('data-editor-zero-width') &&
                  textContent.length > 0 &&
                  textContent !== '\uFEFF'
                ) {
                  el.textContent = textContent.replaceAll('\uFEFF', '');

                  return;
                }

                if (!el.parentNode) return;

                el.remove();
              });

              // COMPAT: Edge has a bug where Range.prototype.toString() will
              // convert \n into \r\n. The bug causes a loop when plite-dom
              // attempts to reposition its cursor to match the native position. Use
              // textContent.length instead.
              // https://developer.microsoft.com/en-us/microsoft-edge/platform/issues/10291116/
              return contents.textContent.length + replacedLength;
            };

            const textRoot = textNode.getRootNode();
            let measuredOffset = 0;
            let currentEndNode: DOMNode = nearestNode;
            let currentEndOffset = nearestOffset;

            while (currentEndNode.getRootNode() !== textRoot) {
              const currentRoot = currentEndNode.getRootNode();
              if (currentRoot.nodeType !== 11 || !('host' in currentRoot)) {
                measuredOffset = -1;
                break;
              }
              measuredOffset += readSegmentTextLength(
                currentRoot,
                currentEndNode,
                currentEndOffset
              );
              const { host } = currentRoot as ShadowRoot;
              const hostParent = host.parentNode;
              if (!hostParent) {
                measuredOffset = -1;
                break;
              }
              currentEndNode = hostParent;
              currentEndOffset = Array.prototype.indexOf.call(
                hostParent.childNodes,
                host
              );
            }

            offset =
              (measuredOffset >= 0
                ? measuredOffset +
                  readSegmentTextLength(
                    textNode,
                    currentEndNode,
                    currentEndOffset
                  )
                : 0) + getPliteTextHostBounds(textNode).start;
          }
          domNode = textNode;
        }
      } else if (voidNode) {
        // For void nodes, the element with the offset key will be a cousin, not an
        // ancestor, so find it by going down from the nearest void parent and taking the
        // first one that isn't inside a nested editor.
        const leafNodes = voidNode.querySelectorAll('[data-editor-leaf]');
        for (const current of leafNodes) {
          if (DOMEditorImpl.hasDOMNode(editor, current)) {
            leafNode = current;
            break;
          }
        }

        // COMPAT: In read-only editors the leaf is not rendered.
        if (leafNode) {
          textNode =
            closestShadowAware(leafNode, '[data-editor-node="text"]') ??
            failInvariant('Expected value to be defined');
          domNode = leafNode;
          offset = domNode.textContent.length;
          domNode.querySelectorAll('[data-editor-zero-width]').forEach((el) => {
            offset -= el.textContent.length;
          });
        } else {
          offset = 1;
        }
      } else if (nonEditableNode) {
        const innerBoundaryPlitePoint =
          resolvePlitePointFromDOMCoverageBoundary(editor, [
            nonEditableNode,
            0,
          ]);

        if (innerBoundaryPlitePoint) {
          return innerBoundaryPlitePoint;
        }

        const inlineReplaceHost = closestShadowAware(
          nonEditableNode,
          '[data-editor-decoration-replace]'
        );
        const inlineReplaceTextHost = inlineReplaceHost
          ? closestShadowAware(inlineReplaceHost, '[data-editor-node="text"]')
          : null;

        if (
          inlineReplaceHost &&
          inlineReplaceTextHost &&
          !inlineReplaceHost.hasAttribute('data-editor-decoration-block')
        ) {
          const startAttr = inlineReplaceHost.getAttribute(
            'data-editor-replace-start'
          );
          const endAttr = inlineReplaceHost.getAttribute(
            'data-editor-replace-end'
          );
          const startOffset =
            startAttr === null ? Number.NaN : Number.parseInt(startAttr, 10);
          const endOffset =
            endAttr === null ? Number.NaN : Number.parseInt(endAttr, 10);

          if (Number.isFinite(startOffset) && Number.isFinite(endOffset)) {
            textNode = inlineReplaceTextHost;
            domNode = inlineReplaceTextHost;
            offset = searchDirection === 'forward' ? endOffset : startOffset;
          }
        }

        if (!domNode) {
          const inlineWidgetHost = closestShadowAware(
            nonEditableNode,
            '[data-editor-decoration-widget]'
          );
          const inlineWidgetTextHost = inlineWidgetHost
            ? closestShadowAware(inlineWidgetHost, '[data-editor-node="text"]')
            : null;

          if (
            inlineWidgetHost &&
            inlineWidgetTextHost &&
            !inlineWidgetHost.hasAttribute('data-editor-decoration-block')
          ) {
            const offsetAttr = inlineWidgetHost.getAttribute(
              'data-editor-decoration-offset'
            );
            const widgetOffset =
              offsetAttr === null
                ? Number.NaN
                : Number.parseInt(offsetAttr, 10);

            if (Number.isFinite(widgetOffset)) {
              textNode = inlineWidgetTextHost;
              domNode = inlineWidgetTextHost;
              offset = widgetOffset;
            }
          }
        }

        if (!domNode) {
          // Find the edge of the nearest leaf in `searchDirection`
          const getLeafNodes = (node: DOMElement | null | undefined) =>
            node
              ? node.querySelectorAll(
                  // Exclude leaf nodes in nested editors
                  '[data-editor-leaf]:not(:scope [data-editor] [data-editor-leaf])'
                )
              : [];
          const elementNode = closestShadowAware(
            nonEditableNode,
            '[data-editor-node="element"]'
          );

          if (searchDirection === 'backward' || !searchDirection) {
            const leafNodes = [
              ...getLeafNodes(elementNode?.previousElementSibling),
              ...getLeafNodes(elementNode),
            ];

            leafNode =
              leafNodes.findLast((leaf) => isBefore(nonEditableNode, leaf)) ??
              null;

            if (leafNode) {
              searchDirection = 'backward';
            }
          }

          if (searchDirection === 'forward' || !searchDirection) {
            const leafNodes = [
              ...getLeafNodes(elementNode),
              ...getLeafNodes(elementNode?.nextElementSibling),
            ];

            leafNode =
              leafNodes.find((leaf) => isAfter(nonEditableNode, leaf)) ?? null;

            if (leafNode) {
              searchDirection = 'forward';
            }
          }

          if (leafNode) {
            textNode =
              closestShadowAware(leafNode, '[data-editor-node="text"]') ??
              failInvariant('Expected value to be defined');
            domNode = leafNode;
            const leafStartAttr = leafNode.getAttribute(
              'data-editor-leaf-start'
            );
            const leafStart =
              leafStartAttr === null
                ? 0
                : Number.parseInt(leafStartAttr, 10) || 0;

            if (searchDirection === 'forward') {
              offset = leafStart;
            } else {
              offset = leafStart + domNode.textContent.length;
              domNode
                .querySelectorAll('[data-editor-zero-width]')
                .forEach((el) => {
                  offset -= el.textContent.length;
                });
            }
          }
        }
      }

      if (
        domNode &&
        offset === domNode.textContent.length &&
        // COMPAT: Android IMEs might remove the zero width space while composing,
        // and we don't add it for line-breaks.
        isAndroidDOMHost(parentNode) &&
        domNode.getAttribute('data-editor-zero-width') === 'z' &&
        domNode.textContent?.startsWith('\uFEFF') &&
        // COMPAT: If the parent node is a Plite zero-width space, editor is
        // because the text node should have no characters. However, during IME
        // composition the ASCII characters will be prepended to the zero-width
        // space, so subtract 1 from the offset to account for the zero-width
        // space character.
        (parentNode.hasAttribute('data-editor-zero-width') ||
          // COMPAT: In Firefox, `range.cloneContents()` returns an extra trailing '\n'
          // when the document ends with a new-line character. This results in the offset
          // length being off by one, so we need to subtract one to account for this.
          (isGeckoDOMHost(domNode) && domNode.textContent?.endsWith('\n\n')))
      ) {
        offset -= 1;
      }
    }

    if (
      parentNode &&
      isAndroidDOMHost(parentNode) &&
      !textNode &&
      !exactMatch
    ) {
      const node = parentNode.hasAttribute('data-editor-node')
        ? parentNode
        : closestShadowAware(parentNode, '[data-editor-node]');

      if (node && DOMEditorImpl.hasDOMNode(editor, node, { editable: true })) {
        const editorNode = DOMEditorImpl.resolveNode(editor, node);
        const nodePath = editorNode
          ? DOMEditorImpl.resolvePath(editor, editorNode)
          : null;

        if (!nodePath) {
          return null;
        }

        const { offset: initialOffset, path } = editorPoint(editor, nodePath, {
          edge: 'start',
        });
        let innerOffset = initialOffset;

        if (!node.querySelector('[data-editor-leaf]')) {
          innerOffset = nearestOffset;
        }

        return { path, offset: innerOffset };
      }
    }

    if (
      !textNode ||
      closestShadowAware(textNode, '[data-editor]') !== editorEl
    ) {
      return null;
    }

    // COMPAT: If someone is clicking from one Plite editor into another,
    // the select event fires twice, once for the old editor's `element`
    // first, and then afterwards for the correct `element`. (2017/03/03)
    const mountedPath = resolveMountedDOMPath(editor, textNode as HTMLElement);
    const editorNode = DOMEditorImpl.resolveNode(editor, textNode);
    const resolvedPath = editorNode
      ? DOMEditorImpl.resolvePath(editor, editorNode)
      : null;
    const path = mountedPath ?? resolvedPath;
    const pointNode = path
      ? editor.read((state) => state.nodes.get(path)?.[0])
      : editorNode;

    if (!pointNode || !path) {
      return null;
    }

    const point = resolvePliteTextPoint({
      editor,
      exactMatch,
      offset,
      path,
      editorNode: pointNode,
    });

    return point;
  },

  resolveRange: (
    editor: DOMEditor<any>,
    domRange: DOMRange | DOMStaticRange | DOMSelection,
    options: {
      exactMatch: boolean;
    }
  ): Range | null => {
    const endpoints = extractDOMRangeEndpoints(
      domRange,
      DOMEditorImpl.editable(editor) ?? DOMEditorImpl.root(editor)
    );

    if (!endpoints) return null;

    return resolveDOMRangeEndpointsInView(editor, endpoints, options);
  },
};

const extractDOMRangeEndpoints = (
  domRange: DOMRange | DOMStaticRange | DOMSelection,
  root?: Element | null
): {
  anchorNode: globalThis.Node;
  anchorOffset: number;
  direction?: 'backward' | 'forward';
  focusNode: globalThis.Node;
  focusOffset: number;
  isCollapsed: boolean;
} | null => {
  const selectionDirection = isDOMSelection(domRange)
    ? readSelectionDirection(domRange)
    : undefined;
  const shadowPoints =
    isDOMSelection(domRange) && root && root.getRootNode().nodeType === 11
      ? readEditableDOMSelectionPoints(root, domRange)
      : null;

  if (shadowPoints) {
    const [anchorNode, anchorOffset] = shadowPoints.anchor;
    const [focusNode, focusOffset] = shadowPoints.focus;
    let resolvedFocusOffset = focusOffset;

    if (
      isDOMText(focusNode) &&
      isGeckoDOMHost(focusNode) &&
      focusNode.textContent?.endsWith('\n\n') &&
      resolvedFocusOffset === focusNode.textContent.length
    ) {
      resolvedFocusOffset -= 1;
    }

    const isCollapsed =
      anchorNode === focusNode && anchorOffset === focusOffset;

    return {
      anchorNode,
      anchorOffset,
      ...(isCollapsed || !selectionDirection
        ? {}
        : { direction: selectionDirection }),
      focusNode,
      focusOffset: resolvedFocusOffset,
      isCollapsed,
    };
  }

  const el = isDOMSelection(domRange)
    ? domRange.anchorNode
    : domRange.startContainer;
  let anchorNode: globalThis.Node | null = null;
  let anchorOffset = 0;
  let focusNode: globalThis.Node | null = null;
  let focusOffset = 0;
  let isCollapsed = false;

  if (el) {
    if (isDOMSelection(domRange)) {
      // COMPAT: In firefox the normal seletion way does not work
      // (https://github.com/ianstormtaylor/slate/pull/5486#issue-1820720223)
      if (
        isGeckoDOMHost(domRange.anchorNode ?? domRange.focusNode ?? el) &&
        domRange.rangeCount > 1
      ) {
        ({ focusNode } = domRange);
        const isIgnoredChromeNode = (node: globalThis.Node | null) =>
          Boolean(
            node &&
            (isDOMTableRowElement(node)
              ? node.hasAttribute('data-editor-root-chrome-ignore')
              : isDOMElement(node) &&
                closestShadowAware(node, '[data-editor-root-chrome-ignore]'))
          );
        let firstRange: DOMRange | null = null;
        let lastRange: DOMRange | null = null;

        for (let i = 0; i < domRange.rangeCount; i += 1) {
          const candidate = readDOMSelectionRange(domRange, i);

          if (
            isIgnoredChromeNode(candidate.startContainer) ||
            isIgnoredChromeNode(candidate.endContainer)
          ) {
            continue;
          }
          firstRange ??= candidate;
          lastRange = candidate;
        }

        const effectiveFirstRange =
          firstRange ?? readDOMSelectionRange(domRange);
        const effectiveLastRange =
          lastRange ?? readDOMSelectionRange(domRange, domRange.rangeCount - 1);

        if (isIgnoredChromeNode(focusNode) && lastRange) {
          focusNode = effectiveLastRange.startContainer;
        }

        if (
          isDOMTableRowElement(focusNode) &&
          !isIgnoredChromeNode(focusNode) &&
          isDOMTableRowElement(effectiveFirstRange.startContainer) &&
          isDOMTableRowElement(effectiveLastRange.startContainer) &&
          !isIgnoredChromeNode(effectiveFirstRange.startContainer) &&
          !isIgnoredChromeNode(effectiveLastRange.startContainer)
        ) {
          const firstNodeRow = effectiveFirstRange.startContainer;
          const lastNodeRow = effectiveLastRange.startContainer;

          // This should never fail as "The HTMLElement interface represents any HTML element."
          const firstNode = getLastChildren(
            firstNodeRow.children[
              effectiveFirstRange.startOffset
            ] as HTMLElement
          );
          const lastNode = getLastChildren(
            lastNodeRow.children[effectiveLastRange.startOffset] as HTMLElement
          );

          // Zero, as we allways take the right one as the anchor point
          focusOffset = 0;

          if (lastNode.childNodes.length > 0) {
            anchorNode = lastNode.childNodes[0];
          } else {
            anchorNode = lastNode;
          }

          if (firstNode.childNodes.length > 0) {
            focusNode = firstNode.childNodes[0];
          } else {
            focusNode = firstNode;
          }

          if (isDOMHTMLElement(lastNode)) {
            anchorOffset = lastNode.innerHTML.length;
          } else {
            // Fallback option
            anchorOffset = 0;
          }
        } else if (effectiveFirstRange.startContainer === focusNode) {
          // This is the read only mode of a firefox table
          // Right to left
          anchorNode = effectiveLastRange.endContainer;
          anchorOffset = effectiveLastRange.endOffset;
          focusNode = effectiveFirstRange.startContainer;
          focusOffset = effectiveFirstRange.startOffset;
        } else {
          // Left to right
          anchorNode = effectiveFirstRange.startContainer;
          anchorOffset = effectiveFirstRange.endOffset;
          focusNode = effectiveLastRange.startContainer;
          focusOffset = effectiveLastRange.startOffset;
        }
      } else {
        ({ anchorNode, anchorOffset, focusNode, focusOffset } = domRange);
      }

      // Endpoint equality is the only collapsed signal Plite can trust across
      // browser timing windows. Some engines expose stale `isCollapsed` while
      // anchor/focus already describe an expanded selection.
      isCollapsed =
        domRange.anchorNode === domRange.focusNode &&
        domRange.anchorOffset === domRange.focusOffset;
    } else {
      anchorNode = domRange.startContainer;
      anchorOffset = domRange.startOffset;
      focusNode = domRange.endContainer;
      focusOffset = domRange.endOffset;
      isCollapsed = domRange.collapsed;
    }
  }

  if (
    anchorNode == null ||
    focusNode == null ||
    anchorOffset == null ||
    focusOffset == null
  ) {
    return null;
  }

  // COMPAT: Firefox sometimes includes an extra \n (rendered by TextString
  // when isTrailing is true) in the focusOffset, resulting in an invalid
  // Plite point. (2023/11/01)
  if (
    isDOMText(focusNode) &&
    isGeckoDOMHost(focusNode) &&
    focusNode.textContent?.endsWith('\n\n') &&
    focusOffset === focusNode.textContent.length
  ) {
    focusOffset -= 1;
  }

  const isFirefoxMultiRange =
    isDOMSelection(domRange) &&
    isGeckoDOMHost(domRange.anchorNode ?? domRange.focusNode ?? el) &&
    domRange.rangeCount > 1;
  const authoritativeDirection =
    !isCollapsed && selectionDirection && !isFirefoxMultiRange
      ? selectionDirection
      : undefined;

  return {
    anchorNode,
    anchorOffset,
    ...(authoritativeDirection ? { direction: authoritativeDirection } : {}),
    focusNode,
    focusOffset,
    isCollapsed,
  };
};

const resolveDOMRangeEndpointsInView = (
  editor: DOMEditor<any>,
  endpoints: {
    anchorNode: globalThis.Node;
    anchorOffset: number;
    direction?: 'backward' | 'forward';
    focusNode: globalThis.Node;
    focusOffset: number;
    isCollapsed: boolean;
  },
  options: {
    exactMatch: boolean;
  }
): Range | null => {
  const { exactMatch } = options;
  const {
    anchorNode,
    anchorOffset,
    direction,
    focusNode,
    focusOffset,
    isCollapsed,
  } = endpoints;
  const focusBeforeAnchor =
    !isCollapsed && direction !== undefined
      ? direction === 'backward'
      : isPointBefore([focusNode, focusOffset], [anchorNode, anchorOffset]);
  // An end inside non-editable markup maps to the nearest text toward the
  // other end, so a range that starts in an inline's leading spacer starts
  // in the inline's text, not in the text before the inline.
  const anchor = DOMEditorImpl.resolvePoint(
    editor,
    [anchorNode, anchorOffset],
    isCollapsed
      ? { exactMatch }
      : {
          exactMatch,
          searchDirection: focusBeforeAnchor ? 'backward' : 'forward',
        }
  );
  if (!anchor) {
    return null;
  }

  const focus = isCollapsed
    ? anchor
    : DOMEditorImpl.resolvePoint(editor, [focusNode, focusOffset], {
        exactMatch,
        searchDirection: focusBeforeAnchor ? 'forward' : 'backward',
      });
  if (!focus) {
    return null;
  }

  let range: Range = { anchor, focus };

  // Ends inside non-editable markup map toward each other. With no text
  // between them they pass each other, and the selection holds nothing this
  // editor can select.
  if (
    RangeApi.isExpanded(range) &&
    RangeApi.isBackward(range) !== focusBeforeAnchor
  ) {
    return null;
  }

  // if the selection is a hanging range that ends in a void
  // and the DOM focus is an Element
  // (meaning that the selection ends before the element)
  // unhang the range to avoid mistakenly including the void
  if (
    RangeApi.isExpanded(range) &&
    RangeApi.isForward(range) &&
    isDOMElement(focusNode) &&
    editorVoid(editor, { at: range.focus, mode: 'highest' })
  ) {
    range = editorUnhangRange(editor, range, { voids: true });
  }

  return range;
};

const isMountedRoot = (editor: EditorType): boolean =>
  hasMountedDOMRoot(editor);

const reachView = (editor: EditorType) =>
  isMountedRoot(editor) ? editor : (resolveDOMReach(editor) ?? editor);

const exportCrossViewSlice = (
  fromEditor: EditorType,
  toView: EditorType,
  source: EditorSelection | Range,
  translated: EditorSelection | Range
) =>
  getViewLensSession(toView)
    ? toView.read.slice.export({ at: translated })
    : fromEditor.read.slice.export({ at: source });

export const writeViewSelectionPart = (
  editor: EditorType,
  data: Pick<DataTransfer, 'getData' | 'setData'>,
  part: (
    view: EditorType,
    selection: EditorSelection
  ) => EditorSelection | Range | null
) => {
  const view = reachView(editor);

  if (hasSameViewCoordinateSpace(editor, view)) {
    writeDOMSelectionData(view, data, part);
    return;
  }

  const sel = editor.read.selection.value();

  if (!sel) return;

  const picked = part(editor, sel);
  const source = picked ?? sel;
  const translated = translateSelectionBetweenViews(editor, view, source);

  if (translated) {
    writeDOMRangeData(view, data, translated, {
      slice: exportCrossViewSlice(editor, view, source, translated),
    });
  }
};

const reachTarget = (
  editor: EditorType,
  target: EventTarget | null | undefined
) => resolveDOMTargetView(editor, isDOMNode(target) ? target : null) ?? editor;

const reachPointer = (editor: EditorType, x: number, y: number) => {
  const view = reachView(editor);

  if (view === editor) return view;

  const document = resolveLastEditorWindow(view)?.document;
  const element = document && resolveInnermostElementAtPoint(document, x, y);

  return (element && resolveDOMTargetView(editor, element)) ?? view;
};

const resolveEffectiveDOMPointNode = (
  domPoint: DOMPoint,
  exactMatch: boolean
): DOMNode => {
  if (
    findDOMRootRuntime(domPoint[0])?.domCoverage.resolvePointFromBoundary(
      domPoint
    )?.type === 'boundary-point'
  ) {
    return domPoint[0];
  }

  return exactMatch ? domPoint[0] : normalizeDOMPoint(domPoint)[0];
};

const reachNode = (editor: EditorType, node: DOMNode | null) =>
  resolveDOMTargetView(editor, node) ??
  (node && findDOMRootRuntime(node) ? null : reachView(editor));

const reachRange = (
  editor: EditorType,
  anchorNode: DOMNode,
  focusNode: DOMNode
): EditorType | null => {
  const anchorView = resolveDOMTargetView(editor, anchorNode);
  const focusView = resolveDOMTargetView(editor, focusNode);

  if (
    (!anchorView && findDOMRootRuntime(anchorNode)) ||
    (!focusView && findDOMRootRuntime(focusNode))
  ) {
    return null;
  }

  if (anchorView && focusView) {
    return anchorView === focusView ? anchorView : null;
  }

  return anchorView ?? focusView ?? reachView(editor);
};

const reachAt = (
  editor: EditorType,
  at: Node | NodeKey | Path | Point | Range
) => {
  if (!hasMountedDocumentView(editor)) return editor;
  if (typeof at === 'string' || NodeApi.isDescendant(at)) {
    return hasMountedDOMRoot(editor)
      ? editor
      : resolveDOMReach(editor, { root: getNodeTargetRoot(editor, at) });
  }

  return resolveDOMReach(editor, {
    root:
      PathApi.isPath(at) || PointApi.isPoint(at) || RangeApi.isRange(at)
        ? (getPublicExplicitLocationRoot(at) ?? getEditorRuntimeRoot(editor))
        : undefined,
  });
};

/** @internal */
export const resolveWrittenDOMRange = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: DOMEditor<V, TPlugins>,
  range: Range,
  { checkPageText = false }: { checkPageText?: boolean } = {}
) => {
  const view = reachAt(editor, range);
  const viewRange = view && translateRangeBetweenViews(editor, view, range);

  return (
    view &&
    viewRange &&
    resolveDOMRangeInRoot(view, viewRange, undefined, {
      checkPageText,
    })
  );
};

const outermostNonEditableMarkup = (
  editor: DOMEditor<any>,
  root: DOMElement | null,
  node: DOMNode
) => {
  let markup: DOMElement | null = null;

  for (
    let element = isDOMElement(node) ? node : node.parentElement;
    element && element !== root;
    element = getFlatTreeParentElement(element)
  ) {
    if (!DOMEditor.hasEditableTarget(editor, element)) {
      markup = element;
    }
  }

  return markup;
};

/**
 * Whether the DOM selection is one this editor imports. Both ends must be in
 * this editor. An end may sit in non-editable markup inside the editor, where
 * Firefox ends a double-clicked word, because `resolveRange` maps it to text
 * toward the other end in the markup's nearest element, block or inline, or in
 * that element's sibling on that side, and resolves no range when it finds no
 * text there or the two ends cross. A selection with both ends in one piece of
 * that markup stays the markup's own.
 */
export const isSelectableDOMSelection = (
  editor: DOMEditor<any>,
  selection: DOMSelection | null
): selection is DOMSelection => {
  const root = DOMEditor.editable(editor) ?? DOMEditor.root(editor);
  const { anchorNode, focusNode } = root
    ? readEditableDOMSelectionNodes(root, selection)
    : {
        anchorNode: selection?.anchorNode ?? null,
        focusNode: selection?.focusNode ?? null,
      };

  if (
    DOMEditor.hasSelectableTarget(editor, anchorNode) &&
    DOMEditor.hasSelectableTarget(editor, focusNode)
  ) {
    return true;
  }
  if (
    !DOMEditor.hasTarget(editor, anchorNode) ||
    !DOMEditor.hasTarget(editor, focusNode)
  ) {
    return false;
  }

  const markup = outermostNonEditableMarkup(editor, root, anchorNode);

  return (
    !markup || markup !== outermostNonEditableMarkup(editor, root, focusNode)
  );
};

const otherRoot = (editor: EditorType, view: EditorType) =>
  view === editor || getEditorRuntimeRoot(view) === getEditorRuntimeRoot(editor)
    ? undefined
    : toPublicRoot(getEditorRuntimeRoot(view));

const inRoot = (point: Point, root: string | undefined): Point =>
  root === undefined ? point : { ...point, root };

const pointFor = (
  editor: EditorType,
  view: EditorType,
  point: Point | null
) => {
  if (!point) return null;

  const translated = translatePointBetweenViews(view, editor, point);

  return translated && inRoot(translated, otherRoot(editor, view));
};

const rangeFor = (
  editor: EditorType,
  view: EditorType,
  range: Range | null
) => {
  if (!range) return null;

  const translated = translateRangeBetweenViews(view, editor, range);

  if (!translated) return null;

  const root = otherRoot(editor, view);

  return root !== undefined
    ? {
        ...translated,
        anchor: inRoot(translated.anchor, root),
        focus: inRoot(translated.focus, root),
      }
    : translated;
};

/** DOM translation, selection, focus, and clipboard operations for an editor. */
export const DOMEditor: DOMEditorInterface = {
  blur: (editor) => {
    DOMEditorImpl.blur(reachView(editor));
  },
  deselect: DOMEditorImpl.deselect,
  editable: (editor, root) => {
    if (root === undefined && isMountedRoot(editor)) {
      return DOMEditorImpl.editable(editor);
    }

    const view =
      root === undefined
        ? reachView(editor)
        : resolveDOMReach(editor, { root: toInternalRoot(root) });

    return view && DOMEditorImpl.editable(view, root);
  },
  resolveDocumentOrShadowRoot: (editor) =>
    DOMEditorImpl.resolveDocumentOrShadowRoot(reachView(editor)),
  resolveEventRange: (editor, event) => {
    if (isMountedRoot(editor)) {
      return DOMEditorImpl.resolveEventRange(editor, event);
    }

    const view = reachNode(
      editor,
      isDOMNode(event.target) ? event.target : null
    );

    return (
      view &&
      rangeFor(editor, view, DOMEditorImpl.resolveEventRange(view, event))
    );
  },
  focus: (editor, options) => {
    DOMEditorImpl.focus(reachView(editor), options);
  },
  resolveWindow: (editor) => DOMEditorImpl.resolveWindow(reachView(editor)),
  hasDOMNode: (editor, target, options) =>
    DOMEditorImpl.hasDOMNode(
      isMountedRoot(editor) ? editor : reachTarget(editor, target),
      target,
      options
    ),
  hasEditableTarget: (editor, target): target is DOMNode =>
    DOMEditorImpl.hasEditableTarget(
      isMountedRoot(editor) ? editor : reachTarget(editor, target),
      target
    ),
  hasSelectableTarget: (editor, target) =>
    DOMEditorImpl.hasSelectableTarget(
      isMountedRoot(editor) ? editor : reachTarget(editor, target),
      target
    ),
  hasTarget: (editor, target): target is DOMNode =>
    DOMEditorImpl.hasTarget(
      isMountedRoot(editor) ? editor : reachTarget(editor, target),
      target
    ),
  clipboard: {
    ...DOMEditorImpl.clipboard,
    writeSelection: (editor, data) => {
      const view = reachView(editor);

      if (view === editor || hasSameViewCoordinateSpace(editor, view)) {
        DOMEditorImpl.clipboard.writeSelection(view, data);
        return;
      }

      const sel = editor.read.selection.value();

      if (!sel) return;

      const translated = translateSelectionBetweenViews(editor, view, sel);

      if (translated) {
        writeDOMRangeData(view, data, translated, {
          slice: exportCrossViewSlice(editor, view, sel, translated),
        });
      }
    },
  },
  isComposing: (editor) => DOMEditorImpl.isComposing(reachView(editor)),
  isFocused: (editor) => DOMEditorImpl.isFocused(reachView(editor)),
  isReadOnly: (editor) => {
    if (DOMEditorImpl.isReadOnly(editor)) return true;
    const view = reachView(editor);
    return view !== editor && DOMEditorImpl.isReadOnly(view);
  },
  isTargetInsideNonReadonlyVoid: (editor, target) =>
    !DOMEditorImpl.isReadOnly(editor) &&
    DOMEditorImpl.isTargetInsideNonReadonlyVoid(
      isMountedRoot(editor) ? editor : reachTarget(editor, target),
      target
    ),
  resolveDOMNode: (editor, nodeOrKey) => {
    if (isMountedRoot(editor)) {
      return DOMEditorImpl.resolveDOMNode(editor, nodeOrKey);
    }
    if (nodeOrKey === editor) {
      const view = reachView(editor);

      return DOMEditorImpl.resolveDOMNode(view, view);
    }

    const view = reachAt(editor, nodeOrKey);

    if (!view) return null;
    if (view !== editor && !hasSameViewCoordinateSpace(editor, view)) {
      if (typeof nodeOrKey === 'string') {
        const visible =
          typeof editor.read === 'function' &&
          Boolean(editor.read((state) => state.nodes.get(nodeOrKey)));

        return visible ? DOMEditorImpl.resolveDOMNode(view, nodeOrKey) : null;
      }
      if (!NodeApi.isDescendant(nodeOrKey)) return null;

      const key =
        typeof editor.read === 'function'
          ? editor.read((state) => {
              const entry = state.nodes.get(nodeOrKey);

              return entry ? state.key(entry[0]) : null;
            })
          : null;

      return key ? DOMEditorImpl.resolveDOMNode(view, key) : null;
    }

    return DOMEditorImpl.resolveDOMNode(view, nodeOrKey);
  },
  resolveRawDOMPoint: (editor, point) => {
    if (isMountedRoot(editor) && point.root === undefined) {
      return DOMEditorImpl.resolveRawDOMPoint(editor, point);
    }

    const view = reachAt(editor, point);
    const viewPoint = view && translatePointBetweenViews(editor, view, point);

    return (
      view && viewPoint && DOMEditorImpl.resolveRawDOMPoint(view, viewPoint)
    );
  },
  resolveRawDOMRange: (editor, range) => {
    if (
      isMountedRoot(editor) &&
      range.anchor.root === undefined &&
      range.focus.root === undefined
    ) {
      return DOMEditorImpl.resolveRawDOMRange(editor, range);
    }

    const view = reachAt(editor, range);
    const viewRange = view && translateRangeBetweenViews(editor, view, range);

    return (
      view && viewRange && DOMEditorImpl.resolveRawDOMRange(view, viewRange)
    );
  },
  resolvePath: DOMEditorImpl.resolvePath,
  resolveRangeRect: (editor, range) => {
    if (
      isMountedRoot(editor) &&
      range.anchor.root === undefined &&
      range.focus.root === undefined
    ) {
      return DOMEditorImpl.resolveRangeRect(editor, range);
    }

    const view = reachAt(editor, range);
    const viewRange = view && translateRangeBetweenViews(editor, view, range);

    return view && viewRange && DOMEditorImpl.resolveRangeRect(view, viewRange);
  },
  registerRevealHandler: DOMEditorImpl.registerRevealHandler,
  reveal: DOMEditorImpl.reveal,
  root: (editor) => DOMEditorImpl.root(reachView(editor)),
  scroll: (editor) => {
    if (isMountedRoot(editor)) {
      return DOMEditorImpl.scroll(editor);
    }

    return (
      getRegisteredScrollElement(editor) ??
      DOMEditorImpl.scroll(reachView(editor))
    );
  },
  scrollIntoView: DOMEditorImpl.scrollIntoView,
  resolveNode: (editor, domNode) => {
    if (isMountedRoot(editor)) {
      return DOMEditorImpl.resolveNode(editor, domNode);
    }

    const view = reachNode(editor, domNode);
    const node = view && DOMEditorImpl.resolveNode(view, domNode);

    if (
      !node ||
      !view ||
      view === editor ||
      hasSameViewCoordinateSpace(editor, view)
    ) {
      return node;
    }
    if (!NodeApi.isDescendant(node)) return null;

    const key =
      typeof view.read === 'function'
        ? view.read((state) => {
            const entry = state.nodes.get(node);

            return entry ? state.key(entry[0]) : null;
          })
        : null;

    return key && typeof editor.read === 'function'
      ? (editor.read((state) => state.nodes.get(key)?.[0]) ?? null)
      : null;
  },
  resolvePoint: (editor, domPoint, options) => {
    if (isMountedRoot(editor)) {
      return DOMEditorImpl.resolvePoint(editor, domPoint, options);
    }

    const view = reachNode(
      editor,
      resolveEffectiveDOMPointNode(domPoint, options.exactMatch)
    );

    return (
      view &&
      pointFor(
        editor,
        view,
        DOMEditorImpl.resolvePoint(view, domPoint, options)
      )
    );
  },
  resolveRange: (editor, domRange, options) => {
    if (isMountedRoot(editor)) {
      return DOMEditorImpl.resolveRange(editor, domRange, options);
    }

    const endpoints = extractDOMRangeEndpoints(
      domRange,
      DOMEditor.editable(editor) ?? DOMEditor.root(editor)
    );

    if (!endpoints) return null;

    const anchorNode = resolveEffectiveDOMPointNode(
      [endpoints.anchorNode, endpoints.anchorOffset],
      options.exactMatch
    );
    const focusNode = resolveEffectiveDOMPointNode(
      [endpoints.focusNode, endpoints.focusOffset],
      options.exactMatch
    );
    const view = reachRange(editor, anchorNode, focusNode);

    return (
      view &&
      rangeFor(
        editor,
        view,
        resolveDOMRangeEndpointsInView(view, endpoints, options)
      )
    );
  },
};

/** Check whether a mutation originates from an editable editor element. */
export const isTrackedMutation = (
  editor: DOMEditor,
  mutation: MutationRecord,
  batch: MutationRecord[]
): boolean => {
  const { target } = mutation;
  if (isDOMElement(target) && isNonEditableAttribute(target)) {
    return false;
  }

  const window = DOMEditor.resolveWindow(editor);
  if (!window) {
    return false;
  }
  const { document } = window;
  if (containsShadowAware(document, target)) {
    return DOMEditor.hasDOMNode(editor, target, { editable: true });
  }

  const parentMutation = batch.find(({ addedNodes, removedNodes }) => {
    for (const node of addedNodes) {
      if (node === target || containsShadowAware(node, target)) {
        return true;
      }
    }

    for (const node of removedNodes) {
      if (node === target || containsShadowAware(node, target)) {
        return true;
      }
    }

    return false;
  });

  if (!parentMutation || parentMutation === mutation) {
    return false;
  }

  return isTrackedMutation(editor, parentMutation, batch);
};

const isSavedSelectionSettledBeforeProbe = (
  view: EditorType,
  root: Element,
  tree: Document | ShadowRoot,
  savedPoints: DOMSelectionPoints | null
) => {
  const record = readDOMSelectionRecord(tree);

  if (record && sameDOMSelectionPoints(savedPoints, record.points)) {
    return true;
  }

  if (!savedPoints) {
    return !holdsCaret(view) || !view.read.selection();
  }

  if (
    !holdsCaret(view) ||
    !containsShadowAware(root, savedPoints.anchor[0]) ||
    !containsShadowAware(root, savedPoints.focus[0])
  ) {
    return false;
  }

  const anchor = DOMEditorImpl.resolvePoint(view, savedPoints.anchor, {
    exactMatch: false,
  });
  const focus =
    savedPoints.anchor[0] === savedPoints.focus[0] &&
    savedPoints.anchor[1] === savedPoints.focus[1]
      ? anchor
      : DOMEditorImpl.resolvePoint(view, savedPoints.focus, {
          exactMatch: false,
        });

  return !!anchor && !!focus && holdsCaretAt(view, { anchor, focus });
};

const probeSelectionModify = (
  view: EditorType,
  root: Element,
  domPoint: DOMPoint,
  alter: 'extend' | 'move',
  direction: 'left' | 'right',
  granularity: 'character' | 'lineboundary' | 'word'
): DOMPoint | null => {
  const rootNode = root.getRootNode();
  const tree =
    rootNode.nodeType === 9 || rootNode.nodeType === 11
      ? (rootNode as Document | ShadowRoot)
      : root.ownerDocument;
  const selection = getSelection(tree);
  const modify = selection
    ? (
        selection as globalThis.Selection & {
          modify?: (
            alter: 'extend' | 'move',
            direction: 'left' | 'right',
            granularity: 'character' | 'lineboundary' | 'word'
          ) => void;
        }
      ).modify
    : undefined;

  if (!selection || !modify || selection.rangeCount > 1) return null;

  const savedEndpoints = readEditableDOMSelectionEndpoints(root, selection);
  const savedPoints: DOMSelectionPoints | null =
    savedEndpoints.anchorNode && savedEndpoints.focusNode
      ? {
          anchor: [savedEndpoints.anchorNode, savedEndpoints.anchorOffset],
          focus: [savedEndpoints.focusNode, savedEndpoints.focusOffset],
        }
      : null;
  const suppressPostProbeEcho = isSavedSelectionSettledBeforeProbe(
    view,
    root,
    tree,
    savedPoints
  );

  return withSuppressedSelectionProbe(
    root,
    () => {
      try {
        selection.collapse(domPoint[0], domPoint[1]);
        Reflect.apply(modify, selection, [alter, direction, granularity]);

        const movedEndpoints = readEditableDOMSelectionEndpoints(
          root,
          selection
        );

        return movedEndpoints.focusNode
          ? ([movedEndpoints.focusNode, movedEndpoints.focusOffset] as DOMPoint)
          : null;
      } finally {
        if (savedPoints) {
          selection.setBaseAndExtent(
            savedPoints.anchor[0],
            savedPoints.anchor[1],
            savedPoints.focus[0],
            savedPoints.focus[1]
          );
        } else {
          selection.removeAllRanges();
        }
      }
    },
    { restoredPoints: savedPoints, suppressPostProbeEcho }
  );
};

export const createDOMEditorCapability = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: DOMEditor<V, TPlugins>
): DOMEditorCapability<V> => {
  const resolveVisualPoint = (
    point: Point,
    options: DOMVisualPointOptions
  ): DOMVisualPoint | null => {
    const view = reachAt(editor, point);

    if (!view) return null;
    const viewPoint = translatePointBetweenViews(editor, view, point);

    if (!viewPoint) return null;
    const root = DOMEditorImpl.editable(view);
    const domPoint = DOMEditorImpl.resolveRawDOMPoint(view, viewPoint);

    if (!root || !domPoint) return null;

    const nextDOMPoint = probeSelectionModify(
      view,
      root,
      domPoint,
      'move',
      options.direction,
      options.unit
    );

    if (!nextDOMPoint) return null;

    const rawNext = DOMEditorImpl.resolvePoint(view, nextDOMPoint, {
      exactMatch: false,
    });

    if (!rawNext) return null;
    const next = pointFor(editor, view, rawNext);

    if (!next) return null;
    const geometry = createDOMGeometryKernel({ root });
    const hostEl = isDOMElement(nextDOMPoint[0])
      ? nextDOMPoint[0]
      : nextDOMPoint[0].parentElement;
    const axes = readWritingAxes(hostEl ?? root);
    const rect = geometry.pointRect(nextDOMPoint, {
      association: options.affinity === 'forward' ? 'forward' : 'backward',
    });
    const affinity = rect
      ? geometry.associationForPoint(
          nextDOMPoint,
          rectInlineStart(rect, axes),
          axes
        )
      : (options.affinity ??
        (options.direction === 'left' ? 'backward' : 'forward'));

    if (
      PathApi.equals(viewPoint.path, rawNext.path) &&
      viewPoint.offset === rawNext.offset &&
      affinity === (options.affinity ?? 'backward')
    ) {
      return null;
    }

    return Object.freeze({ affinity, point: next });
  };
  const paintedPoint = (point: Point) => {
    const view = reachAt(editor, point);
    const viewPoint = view && translatePointBetweenViews(editor, view, point);

    return view && viewPoint && resolvePaintedDOMPoint(view, viewPoint);
  };
  const paintedRange = (range: Range) => {
    const view = reachAt(editor, range);
    const viewRange = view && translateRangeBetweenViews(editor, view, range);

    return view && viewRange && resolvePaintedDOMRange(view, viewRange);
  };
  let indicatorView: EditorType | null = null;
  const dropView = (view: EditorType | null) =>
    view === editor || !editor.read.view.isReadOnly() ? view : null;
  const runClipboardInsert = (
    data: DataTransfer,
    fallback: (data: DataTransfer) => boolean | undefined
  ) => {
    const transaction = getActiveEditorTransaction(editor);

    if (transaction) {
      transaction.tags.add('paste');

      return fallback(data);
    }

    return withUpdateTagContext(editor, ['paste'], () => fallback(data));
  };
  const capability: DOMEditorCapability<V> = {
    blur: () => {
      DOMEditor.blur(editor);
    },
    deselect: () => {
      DOMEditor.deselect(editor);
    },
    editable: (root) => DOMEditor.editable(editor, root),
    resolveDocumentOrShadowRoot: () =>
      DOMEditor.resolveDocumentOrShadowRoot(editor),
    focus: (options) => {
      DOMEditor.focus(editor, options);
    },
    resolveWindow: () => DOMEditor.resolveWindow(editor),
    hasDOMNode: (target, options) =>
      DOMEditor.hasDOMNode(editor, target, options),
    hasEditableTarget: (target) => DOMEditor.hasEditableTarget(editor, target),
    hasSelectableTarget: (target) =>
      DOMEditor.hasSelectableTarget(editor, target),
    hasTarget: (target) => DOMEditor.hasTarget(editor, target),
    clipboard: Object.freeze({
      cut: (
        options?: Readonly<{
          at?: EditorSelection | Range | readonly NodeKey[];
        }>
      ) => {
        const view = reachView(editor);

        if (hasSameViewCoordinateSpace(editor, view)) {
          return cutDOMClipboard(view, options);
        }

        if (!options?.at) {
          const sel = editor.read.selection.value();

          if (!sel) return Promise.resolve(false);

          const translated = translateSelectionBetweenViews(editor, view, sel);

          return translated
            ? cutDOMClipboard(view, { ...options, at: translated })
            : Promise.resolve(false);
        }

        const { at } = options;

        if (!Array.isArray(at)) {
          const translated = translateSelectionBetweenViews(
            editor,
            view,
            at as EditorSelection | Range
          );

          return translated
            ? cutDOMClipboard(view, { ...options, at: translated })
            : Promise.resolve(false);
        }

        for (const key of at) {
          if (
            !editor.read((state) => state.nodes.get(key)) ||
            !view.read((state) => state.nodes.get(key))
          ) {
            return Promise.resolve(false);
          }
        }

        return cutDOMClipboard(view, options);
      },
      insertData: (data: DataTransfer) =>
        runClipboardInsert(data, (nextData) =>
          DOMEditor.clipboard.insertData(editor, nextData)
        ),
      readSlice: (data: Pick<DataTransfer, 'getData' | 'types'>) =>
        readDOMClipboardSlice(editor, data),
      writeSelection: (data: Pick<DataTransfer, 'getData' | 'setData'>) => {
        DOMEditor.clipboard.writeSelection(editor, data);
      },
      writeSlice: (
        data: Pick<DataTransfer, 'getData' | 'setData'>,
        payload: ClipboardSliceWrite<V>
      ) => {
        writeDOMClipboardSlice(editor, data, payload);
      },
    }),
    drag: Object.freeze({
      autoScroll: ({ x, y }: Readonly<{ x: number; y: number }>) => {
        const rootElement = DOMEditor.root(reachPointer(editor, x, y));

        return rootElement
          ? (getDragAutoScrollTarget({
              clientX: x,
              clientY: y,
              rootElement,
            })?.scroll() ?? 0)
          : 0;
      },
      indicate: (target: DOMDropTarget | null) => {
        const view = dropView(
          target && 'key' in target ? reachAt(editor, target.key) : null
        );
        const visibleTarget =
          target &&
          'key' in target &&
          view &&
          !hasSameViewCoordinateSpace(editor, view)
            ? typeof editor.read === 'function' &&
              editor.read((state) => state.nodes.get(target.key))
              ? target
              : null
            : target;
        const effectiveView = visibleTarget ? view : null;
        const painted = indicatorView ?? reachView(editor);

        if (painted !== effectiveView) indicateDOMDropTarget(painted, null);
        indicatorView = effectiveView;
        if (effectiveView && visibleTarget) {
          indicateDOMDropTarget(effectiveView, visibleTarget);
        }
      },
      resolveTarget: (
        input: DOMDropTargetInput,
        options?: DOMDropTargetOptions
      ) => {
        const view = dropView(
          input.target
            ? reachTarget(editor, input.target)
            : reachPointer(editor, input.clientX, input.clientY)
        );

        if (!view) return null;
        const target = resolveDOMDropTarget(view, input, options);

        if (!target) return null;
        if ('point' in target) {
          const point = pointFor(editor, view, target.point);

          return point ? { point } : null;
        }
        if (
          'key' in target &&
          !hasSameViewCoordinateSpace(editor, view) &&
          (typeof editor.read !== 'function' ||
            !editor.read((state) => state.nodes.get(target.key)))
        ) {
          return null;
        }

        return target;
      },
      start: (
        event: Pick<DragEvent, 'clientX' | 'clientY' | 'dataTransfer'>,
        options: { node: EditorElement }
      ) => {
        const view = reachAt(editor, options.node);

        if (!view) return null;
        if (!hasSameViewCoordinateSpace(editor, view)) {
          const entry =
            typeof editor.read === 'function'
              ? editor.read((state) => state.nodes.get(options.node))
              : undefined;

          if (!entry) return null;

          const key = editor.read((state) => state.key(entry[0]));
          const viewEntry =
            typeof view.read === 'function'
              ? view.read((state) => state.nodes.get(key))
              : undefined;

          if (!viewEntry || !ElementApi.isElement(viewEntry[0])) return null;

          return startDOMDrag(
            view,
            event,
            { ...options, node: viewEntry[0] },
            editor.read.view.isReadOnly() || view.read.view.isReadOnly()
          );
        }

        return startDOMDrag(
          view,
          event,
          options,
          editor.read.view.isReadOnly() || view.read.view.isReadOnly()
        );
      },
    }),
    isComposing: () => DOMEditor.isComposing(editor),
    isFocused: () => DOMEditor.isFocused(editor),
    isTargetInsideNonReadonlyVoid: (target) =>
      DOMEditor.isTargetInsideNonReadonlyVoid(editor, target),
    resolveDOMNode: (node) => DOMEditor.resolveDOMNode(editor, node),
    resolveDOMPoint: paintedPoint,
    resolveDOMRange: paintedRange,
    resolveEventRange: (event) => DOMEditor.resolveEventRange(editor, event),
    resolveRangeRect: (range) => {
      const view = reachAt(editor, range);

      if (!view) return null;
      const viewRange = translateRangeBetweenViews(editor, view, range);

      if (!viewRange) return null;

      const root = DOMEditorImpl.editable(view);

      if (!root) return null;

      const domRange = resolvePaintedDOMRange(view, viewRange);

      if (!domRange) return null;

      const { affinity } = range as Range & {
        affinity?: 'backward' | 'forward';
      };

      return createDOMGeometryKernel({ root }).rangeRect(domRange, {
        association: affinity === 'forward' ? 'forward' : 'backward',
        fallbackPoint: resolvePaintedDOMPoint(view, viewRange.anchor),
      });
    },
    resolveVisualPoint,
    root: () => DOMEditor.root(editor),
    textToCaret: (from) => {
      const view = reachAt(editor, from);
      const viewFrom = view && translatePointBetweenViews(editor, view, from);

      return view && viewFrom && readTextToCaret(view, viewFrom);
    },
    registerRevealHandler: (handler) =>
      DOMEditor.registerRevealHandler(editor, handler),
    reveal: (target, options) => DOMEditor.reveal(editor, target, options),
    scroll: () => DOMEditor.scroll(editor),
    scrollIntoView: (target, options) =>
      DOMEditor.scrollIntoView(editor, target, options),
    visibleRect: getVisibleRect,
    resolveNode: (domNode) => DOMEditor.resolveNode(editor, domNode),
    resolvePoint: (domPoint, options) =>
      DOMEditor.resolvePoint(editor, domPoint, options),
    resolveRange: (domRange, options) =>
      DOMEditor.resolveRange(editor, domRange, options),
  };

  return Object.freeze(capability);
};

export type VisualLineBoundaryResult =
  | Readonly<{
      affinity: 'backward' | 'forward';
      point: Point;
      status: 'moved';
    }>
  | Readonly<{
      point: Point;
      status: 'at-boundary';
    }>
  | Readonly<{ status: 'unsupported' }>;

export const resolveVisualLineBoundaryPoint = (
  editor: DOMEditor<any>,
  point: Point,
  options: Readonly<{
    alter: 'extend' | 'move';
    blockPath: Path;
    direction: 'left' | 'right';
  }>
): VisualLineBoundaryResult => {
  const view = reachAt(editor, point);

  if (!view) return { status: 'unsupported' };
  const pointRoot =
    point.root === undefined
      ? toInternalRoot(editor.read.view.root())
      : toInternalRoot(point.root);
  const viewPoint = translatePointBetweenViews(editor, view, point);
  const viewBlockPath = translatePathBetweenViews(
    editor,
    view,
    options.blockPath,
    pointRoot
  );

  if (!viewPoint || !viewBlockPath) return { status: 'unsupported' };
  const root = DOMEditor.resolveDOMNode(view, view);
  const domPoint = DOMEditor.resolveRawDOMPoint(view, viewPoint);

  if (!root || !domPoint) return { status: 'unsupported' };

  const geometry = createDOMGeometryKernel({ root });
  const hostEl = isDOMElement(domPoint[0])
    ? domPoint[0]
    : domPoint[0].parentElement;
  const axes = readWritingAxes(hostEl ?? root);
  const beforeRect = geometry.pointRect(domPoint, { mode: 'probe' });

  const nextDOMPoint = probeSelectionModify(
    view,
    root,
    domPoint,
    options.alter,
    options.direction,
    'lineboundary'
  );

  if (!nextDOMPoint || !containsShadowAware(root, nextDOMPoint[0])) {
    return { status: 'unsupported' };
  }

  const rawNext = DOMEditorImpl.resolvePoint(view, nextDOMPoint, {
    exactMatch: false,
  });

  if (!rawNext || !PathApi.isAncestor(viewBlockPath, rawNext.path)) {
    return { status: 'unsupported' };
  }
  if (editorVoid(view, { at: rawNext, mode: 'highest' })) {
    return { status: 'unsupported' };
  }

  const afterRect = geometry.pointRect(nextDOMPoint, { mode: 'probe' });

  if (
    beforeRect &&
    afterRect &&
    !isRectOnSameVisualLine(afterRect, beforeRect, axes)
  ) {
    return { status: 'unsupported' };
  }

  const next = pointFor(editor, view, rawNext);

  if (!next) return { status: 'unsupported' };

  if (
    PathApi.equals(viewPoint.path, rawNext.path) &&
    viewPoint.offset === rawNext.offset
  ) {
    return Object.freeze({ point: next, status: 'at-boundary' as const });
  }

  const rect = geometry.pointRect(nextDOMPoint, {
    association: options.direction === 'left' ? 'backward' : 'forward',
  });
  const affinity = rect
    ? geometry.associationForPoint(
        nextDOMPoint,
        rectInlineStart(rect, axes),
        axes
      )
    : options.direction === 'left'
      ? 'backward'
      : 'forward';

  return Object.freeze({
    affinity,
    point: next,
    status: 'moved' as const,
  });
};
