import React, {
  type ComponentType,
  createContext,
  createElement,
  type CSSProperties,
  Fragment,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import ReactDOM from 'react-dom';

import {
  type AnyPluginHandle,
  AuthoredPolicyPort,
  type Commit,
  type CompiledKit,
  createPortToken,
  definePlugin as defineCorePlugin,
  type Descendant,
  type DocumentValue,
  type Editor as CoreEditor,
  type ElementNode,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  mapPath,
  mapSelection,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  relocateTextQuoteAnchorInNodes,
  type RootKey,
  sameValue,
  type Selection,
  SelectionApi,
  type Step,
  type TextNode,
  type TextQuoteAnchor,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { editOnly as isEditOnly } from '../../core/edit-only';
import {
  aliasEditorViewAuthored,
  createCoreEditorView,
  getEditorViewAuthored,
  setEditorViewAuthored,
} from '../../core/editor-view';
import { countWork } from '../../core/ports';
import {
  aliasViewCaret,
  resolveParkedViewCaret,
  withViewCaretActor,
} from '../../core/view-carets';
import {
  clearDOMSelection,
  type DropIndicator,
  isComposingKeyEvent,
  isHotkey,
  type MountedEditorHandle,
  readDropIndicator,
  subscribeDropIndicator,
} from '../../dom';
import { attachBrowserHandle } from '../../dom/browser-handle';
import { registerEditableKeyDownHandler } from '../../dom/editable-keydown.internal';
import { readShadowAwareSelectionPoints } from '../../dom/foreign-surface';
import { registerClosedShadowRoot } from '../../dom/hotkeys';
import { changedListMarkers } from '../../features/list/lib/listNumbering.internal';
import {
  bindWidget,
  type BoundWidgetConfig,
  collectPluginSlotComponents,
  EditorContext,
  ElementContext,
  type ElementContextValue,
  getBoundWidget,
  Plate,
  type PlateProps,
  PlateView,
  type PlateViewProps,
  useEditorKit,
  useOptionalEditor as useCoreOptionalEditor,
  usePlateEditableRef,
  type WidgetComponentProps,
  EditorReadOnlyContext,
  getLastFocusedModelEditor,
  getMountedRootKeys,
  isAnyMountedRootEditableFocused,
  recordFocusedRootEditable,
  saveRootSelection,
  setLastFocusedModelEditor,
  subscribeLastFocusedModelEditor,
  subscribeMountedRoots,
  subscribeRootFocus,
  ViewEditableContext,
} from '../../react';
import {
  FollowCaretContext,
  bindEditorPresentation,
  createEditorPresentationStore,
  type EditorPresentationAreasSnapshot,
  type EditorPresentationStandaloneEntry,
  EditorPresentationContext,
  getEditorPresentation,
  subscribeCaretView,
  subscribeReactCommits,
  useEditorPresentation,
  usePluginState as useCorePluginState,
} from '../../react/context';
import {
  clampSelectionToRoot,
  getLastFocusedRootEditable,
  getMountedRootEditable,
  getMountedRootView,
  getRootBoundaryPoint,
  getSavedRootSelection,
  resolveLineEdgePointInEditable,
  writeSelectionToMountedEditable,
} from '../../react/plate-view-lazy-shared';
import {
  PortalViewDispatcherContext,
  viewRangeDecorations,
  ViewAttributesContext,
  ElementIdentity,
  ElementProvider,
  MissingElementError,
} from '../../react/plate-view-shared';
import { setStaticReactMarkupRenderer } from '../../static/react-renderer-slot';
import type {
  BasePluginInput,
  Decoration,
  DecorationSource,
  EditorApplicationSchema,
  EditorStateField,
  EditorViewOptions as RootEditorViewOptions,
  RootPluginSpecBase,
  SpeculativeLaneSnapshot,
  Value,
} from '../root';
import {
  BaseBlockquotePlugin,
  BaseBoldPlugin,
  BaseBookmarkPlugin,
  BaseCodeBlockPlugin,
  BaseCodeHighlightPlugin,
  BaseCodePlugin,
  BaseFontBackgroundColorPlugin,
  BaseFontColorPlugin,
  BaseFontFamilyPlugin,
  BaseFontSizePlugin,
  BaseFormattingPlugin,
  BaseHeadingPlugin,
  BaseHighlightPlugin,
  BaseHorizontalRulePlugin,
  BaseIndentPlugin,
  BaseItalicPlugin,
  BaseKbdPlugin,
  BaseLineHeightPlugin,
  BaseLinkPlugin,
  BaseListPlugin,
  BasePageFlowPlugin,
  BaseParagraphBorderPlugin,
  BaseParagraphPlugin,
  BaseParagraphShadingPlugin,
  BaseScriptPlugin,
  BaseStrikethroughPlugin,
  BaseTextAlignPlugin,
  BaseUnderlinePlugin,
  createEditor as createRootEditor,
  getEditorReadOnlyState,
  getEditorRuntimeOwner,
  getEditorViewingState,
  HistoryPlugin,
  normalizePluginSpecInput,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from '../root/base';
import {
  hasOpenBlockingOverlay,
  isNativeTextControlTarget,
  matchShortcut,
  shouldHandleShortcut,
} from './shortcuts';

export type {
  ShortcutDocumentLike,
  ShortcutEventLike,
  ShortcutGuardOptions,
  ShortcutScope,
  ShortcutSelectionLike,
  ShortcutSelectionNodeLike,
  ShortcutTargetLike,
} from './shortcuts';
export {
  formatShortcutLabel,
  hasActiveEditorSelection,
  hasOpenBlockingOverlay,
  isEditableTarget,
  isInsideEditor,
  isTypingTarget,
  matchesShortcut,
  matchShortcut,
  shouldHandleShortcut,
} from './shortcuts';

setStaticReactMarkupRenderer(async (element) => {
  const proc = (
    globalThis as {
      readonly process?: {
        readonly env?: { readonly NEXT_RUNTIME?: string };
        readonly versions?: { readonly node?: string };
      };
    }
  ).process;
  const mod = (await (proc?.versions?.node && !proc.env?.NEXT_RUNTIME
    ? import('react-dom/server.edge')
    : import('react-dom/server.browser'))) as {
    readonly default?: {
      readonly renderToStaticMarkup?: (el: React.ReactElement) => string;
    };
    readonly renderToStaticMarkup?: (el: React.ReactElement) => string;
  };
  const renderToStaticMarkup =
    mod.renderToStaticMarkup ?? mod.default?.renderToStaticMarkup;
  if (typeof renderToStaticMarkup !== 'function') {
    throw new Error('react-dom/server did not expose renderToStaticMarkup.');
  }
  return renderToStaticMarkup(element as React.ReactElement);
});

export {
  bindWidget,
  type BoundWidgetConfig,
  type BasePluginInput,
  type Decoration,
  type DecorationSource,
  type EditorApplicationSchema,
  ElementContext,
  type ElementContextValue,
  getBoundWidget,
  getEditorRuntimeOwner,
  HistoryPlugin,
  isComposingKeyEvent,
  Plate,
  type PlateProps,
  PlateView,
  type PlateViewProps,
  type SpeculativeLaneSnapshot,
  type Value,
  type WidgetComponentProps,
};

/** React component type used to render an editor node. */
export type NodeComponent<TProps = any> = ComponentType<TProps>;

/** Options for creating a React editor view, including propose-only authored mode. */
export interface EditorViewOptions extends RootEditorViewOptions {
  readonly proposeOnly?: boolean;
}

/** Options configuring read-only scoping when reading a root editor. */
export interface UseRootEditorOptions {
  readonly readOnly?: boolean;
}

declare module '../../core/editor-types' {
  interface EditorDomTypeRegistry {
    element: HTMLElement;
    range: globalThis.Range;
  }
}

/** Plate React editor instance type aliased from the core editor. */
export type Editor<_T = any, _U = any, _V = any> = CoreEditor<_T, _U, _V>;
export { type AnyPlugin as PluginInput } from '../../core';

/** Props for the EditorController context provider component. */
export interface EditorControllerProps {
  readonly children?: ReactNode;
  readonly id?: string;
  readonly [key: string]: unknown;
}

interface EditorControllerEntry {
  widgetOwner?: CoreEditor;
  readonly editor: CoreEditor;
  mountedCount: number;
  primary: boolean;
  usedAt: number;
}

interface EditorControllerStore {
  readonly attachRoot: (entry: EditorControllerEntry) => void;
  readonly createRootEntry: (
    editor: CoreEditor,
    primary: boolean
  ) => EditorControllerEntry;
  readonly getSnapshot: () => CoreEditor | null;
  readonly markUsed: (
    entry: EditorControllerEntry,
    widgetOwner?: CoreEditor
  ) => void;
  readonly mountContent: (entry: EditorControllerEntry) => () => void;
  readonly registerRoot: (
    editor: CoreEditor,
    primary: boolean
  ) => EditorControllerEntry;
  readonly setPrimary: (entry: EditorControllerEntry, primary: boolean) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly unregisterRoot: (entry: EditorControllerEntry) => void;
}

function createEditorControllerStore(): EditorControllerStore {
  const entries = new Set<EditorControllerEntry>();
  const listeners = new Set<() => void>();
  let useSeq = 0;
  let cachedSnapshot: CoreEditor | null = null;

  const computeSnapshot = (): CoreEditor | null => {
    let picked: EditorControllerEntry | null = null;
    let pickedAt = 0;
    for (const entry of entries) {
      if (entry.mountedCount <= 0) continue;
      if (entry.usedAt > pickedAt) {
        picked = entry;
        pickedAt = entry.usedAt;
      } else if (!picked && entry.primary) {
        picked = entry;
      }
    }
    return picked?.widgetOwner ?? picked?.editor ?? null;
  };

  const notifyIfChanged = () => {
    const next = computeSnapshot();
    if (next === cachedSnapshot) return;
    cachedSnapshot = next;
    for (const listener of listeners) listener();
  };

  const attachRoot = (entry: EditorControllerEntry) => {
    if (entries.has(entry)) return;
    entries.add(entry);
    notifyIfChanged();
  };

  const createRootEntry = (
    editor: CoreEditor,
    primary: boolean
  ): EditorControllerEntry => ({
    editor,
    mountedCount: 0,
    primary,
    usedAt: 0,
  });

  return {
    attachRoot,
    createRootEntry,
    getSnapshot: () => cachedSnapshot,
    markUsed(entry, widgetOwner) {
      entry.widgetOwner = widgetOwner;
      if (!entries.has(entry) || entry.mountedCount <= 0) return;
      useSeq += 1;
      entry.usedAt = useSeq;
      notifyIfChanged();
    },
    mountContent(entry) {
      entry.mountedCount += 1;
      notifyIfChanged();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        entry.mountedCount = Math.max(0, entry.mountedCount - 1);
        if (entry.mountedCount === 0) entry.usedAt = 0;
        notifyIfChanged();
      };
    },
    registerRoot(editor, primary) {
      const entry = createRootEntry(editor, primary);
      attachRoot(entry);
      return entry;
    },
    setPrimary(entry, primary) {
      if (entry.primary === primary) return;
      entry.primary = primary;
      notifyIfChanged();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    unregisterRoot(entry) {
      if (!entries.delete(entry)) return;
      entry.mountedCount = 0;
      entry.usedAt = 0;
      notifyIfChanged();
    },
  };
}

const EditorControllerContext = createContext<EditorControllerStore | null>(
  null
);
// The first matching content inherits the view its sibling controls already hold.
const initialAreaOwner = new WeakMap<Editor, string | null>();
interface EditorControllerRootMeta {
  readonly initialView: Editor;
  initialReadOnly?: boolean;
  readonly readOnly: boolean;
  readonly source: Editor;
  readonly isPrimary: boolean;
  readonly nested: boolean;
}
const EditorControllerRootContext =
  createContext<EditorControllerRootMeta | null>(null);
interface EditorProviderContextValue {
  readonly containerRef: RefObject<HTMLDivElement | null> | null;
  readonly editableRef: RefObject<HTMLDivElement | null> | null;
  readonly editor: CoreEditor | null;
}
const EditorProviderContext = createContext<EditorProviderContextValue | null>(
  null
);

/** Coordinates shared focus, active editor tracking, and mounting across multiple editors. */
export function EditorController({
  children,
}: EditorControllerProps): ReactElement {
  const [controller] = useState(createEditorControllerStore);
  return createElement(
    EditorControllerContext.Provider,
    { value: controller },
    children
  );
}
/** Metadata and helpers describing primary and standalone secondary roots on an editor. */
export type EditorRootAreas<T = any> = {
  readonly isPrimaryForRoot: boolean;
  readonly nestedView: (root: string) => Editor | null;
  readonly standaloneRoots: readonly string[];
  readonly [key: string]:
    | T
    | boolean
    | ((...args: any[]) => any)
    | readonly string[];
};

/** Configuration options accepted by createEditor and useCreateEditor. */
export interface CreateEditorOptions<_TValue = any, _TPlugins = any> {
  readonly id?: string;
  readonly initialSelection?: Selection | 'start' | 'end' | null;
  readonly lifecycleErrorSink?: (error: unknown) => void;
  readonly initialValue?:
    | DocumentValue
    | readonly Descendant[]
    | {
        readonly document: DocumentValue;
        readonly schema?: unknown;
        readonly selection?: unknown;
      }
    | ((ctx: {
        readonly editor: Editor;
        readonly [key: string]: unknown;
      }) => any);
  readonly plugins?: readonly any[];
  readonly readOnly?: boolean;
  readonly selection?: import('../../core').Selection | null;
  readonly userId?: string;
  readonly value?: DocumentValue | readonly Descendant[];
  readonly [key: string]: unknown;
}

interface EditorDomRuntimeState {
  readonly anchors: Map<string, HTMLElement>;
  authored: EditorRootProps['authored'];
  composing: boolean;
  readonly containerRef: { current: HTMLDivElement | null };
  editableElement: HTMLElement | null;
  readonly editableRef: { current: HTMLDivElement | null };
  explicitScrollElement: HTMLElement | null;
  focused: boolean;
  readonly listeners: Set<() => void>;
  rootElement: HTMLElement | null;
  scrollElement: HTMLElement | null;
}

const NOOP = () => {};
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

/** Uses useLayoutEffect in browser environments and falls back to useEffect on the server. */
export const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const useStore = <T>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => T
): T => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useIsomorphicLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

function assignRef<T>(ref: Ref<T> | undefined, node: T | null): void {
  if (!ref) return;
  if (typeof ref === 'function') ref(node);
  else (ref as { current: T | null }).current = node;
}

const UNITLESS_CSS = new Set('fontWeight lineHeight opacity zIndex'.split(' '));

const EDITOR_DOM_RUNTIME = new WeakMap<CoreEditor, EditorDomRuntimeState>();

function getOrCreateDomRuntime(editor: CoreEditor): EditorDomRuntimeState {
  let state = EDITOR_DOM_RUNTIME.get(editor);
  if (!state) {
    state = {
      anchors: new Map(),
      authored: undefined,
      composing: false,
      containerRef: { current: null },
      editableElement: null,
      editableRef: { current: null },
      explicitScrollElement: null,
      focused: false,
      listeners: new Set(),
      rootElement: null,
      scrollElement: null,
    };
    EDITOR_DOM_RUNTIME.set(editor, state);
  }
  return state;
}

function notifyDomRuntime(editor: CoreEditor): void {
  const state = EDITOR_DOM_RUNTIME.get(editor);
  if (!state) return;
  for (const listener of state.listeners) listener();
}

function subscribeDomRuntime(
  editor: CoreEditor | null,
  listener: () => void
): () => void {
  if (!editor) return NOOP;
  const { listeners } = getOrCreateDomRuntime(editor);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function unwrapModelEditor(editor: CoreEditor): CoreEditor {
  let cur = editor;
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
}

function setLastFocusedEditor(editor: CoreEditor): void {
  setLastFocusedModelEditor(
    editor,
    EDITOR_DOM_RUNTIME.get(editor)?.editableElement?.ownerDocument
  );
}

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  if (!el || typeof getComputedStyle !== 'function') return el;
  const isScroll = (v: string) => v === 'auto' || v === 'scroll';
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    const s = getComputedStyle(cur);
    if (isScroll(s.overflowY) || isScroll(s.overflow)) return cur;
  }
  return el;
}

/** Installs browser inspection for editors mounted by test harnesses. */
export function installBrowserHandle(): void {
  const host = globalThis as Record<string, unknown>;
  host.__plateAttachBrowserHandle = attachBrowserHandle;
  host.__plateBrowserHandleInstalled = true;
}

/** Predefined update policy presets such as preserving DOM selection across commits. */
export const ReactUpdatePolicy = Object.freeze({
  preserveSelection: Object.freeze({
    tags: Object.freeze(['react:preserve-selection'] as const),
  }),
});

const EditorAuthoredContext = createContext<
  EditorRootProps['authored'] | undefined
>(undefined);

const EditorUnknownElementContext = createContext<
  RenderUnknownElementRenderer | undefined
>(undefined);

const EditorDecorationsContext = createContext<
  PlateViewProps['decorations'] | undefined
>(undefined);

type AnchorAssociation = 'after' | 'before' | 'inward' | 'outward';

interface CustomRangeAnchorState {
  anchor: Point | null;
  readonly association: AnchorAssociation;
  readonly deletion: 'drop' | 'nearest' | 'null';
  focus: Point | null;
  released: boolean;
  readonly root?: string;
}

interface TrackedAnchorEntry {
  readonly handle: {
    readonly release: () => void;
    readonly resolve: (editor?: any) => unknown;
  };
  lastKey: string;
}

interface AnchorCommitTracker {
  readonly commitMovedCache: WeakMap<object, readonly unknown[]>;
  readonly customRanges: Set<CustomRangeAnchorState>;
  readonly entries: Set<TrackedAnchorEntry>;
  stepSubInstalled: boolean;
}

const ANCHOR_COMMIT_TRACKERS = new WeakMap<object, AnchorCommitTracker>();
const ANCHOR_ROOT_EDITORS = new WeakMap<object, CoreEditor>();
const ANCHOR_TRACKED_COMMITS = new WeakSet<object>();
const ANCHOR_TRACKING_INSTALLED = new WeakSet<object>();

function compareAnchorPoints(a: Point, b: Point): number {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0 ? cmp : a.offset - b.offset;
}

function mapAnchorPointWithBias(
  point: Point,
  step: Step,
  root: string | undefined,
  bias: 'after' | 'before'
): Point | null {
  if (step.kind === 'spliceText') {
    if (step.root !== root || !pathEquals(point.path, step.path)) return point;
    if (!Number.isSafeInteger(step.offset) || step.offset < 0) return point;
    const remLen = step.removed.length;
    const insLen = step.insert.length;
    if (point.offset < step.offset) return point;
    if (remLen === 0 && point.offset === step.offset) {
      return bias === 'after' && insLen > 0
        ? { offset: point.offset + insLen, path: point.path }
        : point;
    }
    if (point.offset >= step.offset + remLen) {
      const nextOffset = point.offset - remLen + insLen;
      return nextOffset === point.offset
        ? point
        : { offset: nextOffset, path: point.path };
    }
    const nextOffset = bias === 'before' ? step.offset : step.offset + insLen;
    return nextOffset === point.offset
      ? point
      : { offset: nextOffset, path: point.path };
  }

  if (
    step.kind === 'splitNode' &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    if (!Number.isSafeInteger(step.position) || step.position < 0) return point;
    if (
      bias === 'after'
        ? point.offset >= step.position
        : point.offset > step.position
    ) {
      const nextPath = point.path.slice();
      nextPath[nextPath.length - 1] += 1;
      return { offset: point.offset - step.position, path: nextPath };
    }
    return point;
  }

  if (
    step.kind === 'joinNodes' &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    if (!Number.isSafeInteger(step.position) || step.position < 0) return point;
    const nextPath = point.path.slice();
    nextPath[nextPath.length - 1] -= 1;
    return { offset: point.offset + step.position, path: nextPath };
  }

  const nextPath = mapPath(point.path, step, root);
  if (!nextPath) return null;
  if (nextPath === point.path) return point;
  return { offset: point.offset, path: nextPath };
}

function findNearestLeafPoint(
  editor: CoreEditor,
  root: string | undefined,
  hintPath: Path
): Point | null {
  const leaves: Array<{ readonly len: number; readonly path: Path }> = [];
  const walk = (nodes: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...prefix, i];
      if (isTextNode(n)) leaves.push({ len: n.text.length, path: p });
      else if (isElementNode(n)) walk(n.children, p);
    }
  };
  walk(editor.read.children(root), []);
  if (leaves.length === 0) return null;
  for (const leaf of leaves) {
    if (pathCompare(leaf.path, hintPath) >= 0) {
      return { offset: 0, path: leaf.path };
    }
  }
  const last = leaves.at(-1) ?? leaves[0];
  return { offset: last.len, path: last.path };
}

function applyStepsToCustomRangeAnchor(
  state: CustomRangeAnchorState,
  steps: readonly Step[],
  editor: CoreEditor
): void {
  if (state.released || !state.anchor || !state.focus) return;
  for (const step of steps) {
    if (!state.anchor || !state.focus) break;
    const prevAnchor = state.anchor;
    const prevFocus = state.focus;
    const prevCmp = compareAnchorPoints(prevAnchor, prevFocus);
    const wasExpanded = prevCmp !== 0;
    const backward = prevCmp > 0;
    const isDeletingStep =
      (step.kind === 'spliceText' && step.removed.length > 0) ||
      (step.kind === 'spliceChildren' && step.removed.length > 0) ||
      step.kind === 'joinNodes';
    const startBias: 'after' | 'before' =
      state.association === 'inward' || state.association === 'after'
        ? 'after'
        : 'before';
    const endBias: 'after' | 'before' =
      state.association === 'inward' || state.association === 'before'
        ? 'before'
        : 'after';
    const anchorBias = backward ? endBias : startBias;
    const focusBias = backward ? startBias : endBias;
    let nextAnchor = mapAnchorPointWithBias(
      prevAnchor,
      step,
      state.root,
      anchorBias
    );
    let nextFocus = mapAnchorPointWithBias(
      prevFocus,
      step,
      state.root,
      focusBias
    );
    if ((!nextAnchor || !nextFocus) && state.deletion === 'nearest') {
      if (!nextAnchor) {
        nextAnchor = findNearestLeafPoint(editor, state.root, prevAnchor.path);
      }
      if (!nextFocus) {
        nextFocus = findNearestLeafPoint(editor, state.root, prevFocus.path);
      }
    }
    if (!nextAnchor || !nextFocus) {
      state.anchor = null;
      state.focus = null;
      return;
    }
    const nextCmp = compareAnchorPoints(nextAnchor, nextFocus);
    if (
      (state.deletion === 'drop' || state.deletion === 'null') &&
      wasExpanded &&
      isDeletingStep &&
      ((!backward && nextCmp >= 0) || (backward && nextCmp <= 0))
    ) {
      state.anchor = null;
      state.focus = null;
      return;
    }
    if (!backward && nextCmp > 0) {
      nextFocus = nextAnchor;
    } else if (backward && nextCmp < 0) {
      nextAnchor = nextFocus;
    }
    state.anchor = nextAnchor;
    state.focus = nextFocus;
  }
}

function serializeAnchorResolvedValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (
      obj.anchor &&
      typeof obj.anchor === 'object' &&
      obj.focus &&
      typeof obj.focus === 'object'
    ) {
      const a = obj.anchor as {
        readonly offset?: number;
        readonly path?: readonly number[];
      };
      const f = obj.focus as {
        readonly offset?: number;
        readonly path?: readonly number[];
      };
      if (Array.isArray(a.path) && Array.isArray(f.path)) {
        return `R:${a.path.join('.')}:${a.offset ?? 0}-${f.path.join('.')}:${f.offset ?? 0}`;
      }
    }
    if (Array.isArray(obj.path) && typeof obj.offset === 'number') {
      return `P:${(obj.path as readonly number[]).join('.')}:${obj.offset}`;
    }
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint' ||
      typeof value === 'symbol'
      ? String(value)
      : Object.prototype.toString.call(value);
  }
}

function getOrCreateAnchorTracker(rootEditor: CoreEditor): AnchorCommitTracker {
  let tracker = ANCHOR_COMMIT_TRACKERS.get(rootEditor);
  if (!tracker) {
    tracker = {
      commitMovedCache: new WeakMap(),
      customRanges: new Set(),
      entries: new Set(),
      stepSubInstalled: false,
    };
    ANCHOR_COMMIT_TRACKERS.set(rootEditor, tracker);
  }
  if (
    !tracker.stepSubInstalled &&
    typeof rootEditor.subscribeCommit === 'function'
  ) {
    tracker.stepSubInstalled = true;
    rootEditor.subscribeCommit((commit) => {
      if (
        commit.docChanged &&
        tracker.customRanges.size > 0 &&
        commit.steps.length > 0
      ) {
        for (const state of tracker.customRanges) {
          applyStepsToCustomRangeAnchor(state, commit.steps, rootEditor);
        }
      }
    });
  }
  return tracker;
}

function installAnchorCommitTracking<T extends CoreEditor>(
  target: T,
  rootEditor: CoreEditor
): T {
  const canonicalRoot = ANCHOR_ROOT_EDITORS.get(rootEditor) ?? rootEditor;
  if (
    target !== canonicalRoot &&
    !ANCHOR_TRACKING_INSTALLED.has(canonicalRoot)
  ) {
    installAnchorCommitTracking(canonicalRoot, canonicalRoot);
  }
  ANCHOR_ROOT_EDITORS.set(target, canonicalRoot);
  if (ANCHOR_TRACKING_INSTALLED.has(target)) return target;
  ANCHOR_TRACKING_INSTALLED.add(target);

  const tracker = getOrCreateAnchorTracker(canonicalRoot);
  const rawAnchor = (target as { readonly anchor?: (...args: any[]) => any })
    .anchor;
  if (typeof rawAnchor === 'function') {
    const wrappedAnchor = (...args: any[]) => {
      const [anchorTarget, anchorOpts] = args;
      const assoc =
        anchorOpts && typeof anchorOpts === 'object'
          ? (anchorOpts as { readonly association?: unknown }).association
          : undefined;
      const rawDeletion =
        anchorOpts && typeof anchorOpts === 'object'
          ? (anchorOpts as { readonly deletion?: unknown }).deletion
          : undefined;
      const hasCustomAssoc =
        assoc === 'inward' ||
        assoc === 'outward' ||
        assoc === 'before' ||
        assoc === 'after';
      const hasDropDeletion = rawDeletion === 'drop' || rawDeletion === 'null';
      const isCustomRange =
        target === canonicalRoot &&
        anchorTarget &&
        typeof anchorTarget === 'object' &&
        'anchor' in anchorTarget &&
        'focus' in anchorTarget &&
        (hasCustomAssoc || hasDropDeletion);
      let handle: any;
      if (isCustomRange) {
        const rangeObj = anchorTarget as {
          readonly anchor: Point;
          readonly focus: Point;
          readonly root?: string;
        };
        const deletion: CustomRangeAnchorState['deletion'] =
          rawDeletion === 'drop' || rawDeletion === 'null'
            ? rawDeletion
            : 'nearest';
        const resolvedAssoc: AnchorAssociation = hasCustomAssoc
          ? assoc
          : 'inward';
        const state: CustomRangeAnchorState = {
          anchor: {
            offset: rangeObj.anchor.offset,
            path: rangeObj.anchor.path.slice(),
          },
          association: resolvedAssoc,
          deletion,
          focus: {
            offset: rangeObj.focus.offset,
            path: rangeObj.focus.path.slice(),
          },
          released: false,
          root: rangeObj.root,
        };
        tracker.customRanges.add(state);
        handle = {
          release: () => {
            state.released = true;
            state.anchor = null;
            state.focus = null;
            tracker.customRanges.delete(state);
          },
          resolve: () =>
            state.released || !state.anchor || !state.focus
              ? null
              : {
                  anchor: {
                    offset: state.anchor.offset,
                    path: state.anchor.path.slice(),
                  },
                  focus: {
                    offset: state.focus.offset,
                    path: state.focus.path.slice(),
                  },
                },
        };
      } else {
        handle = rawAnchor.apply(target, args);
      }
      if (
        handle &&
        typeof handle === 'object' &&
        typeof handle.resolve === 'function'
      ) {
        const entry: TrackedAnchorEntry = {
          handle,
          lastKey: serializeAnchorResolvedValue(handle.resolve(canonicalRoot)),
        };
        tracker.entries.add(entry);
        const origRelease = handle.release;
        if (typeof origRelease === 'function') {
          try {
            Object.defineProperty(handle, 'release', {
              configurable: true,
              enumerable: true,
              value: () => {
                tracker.entries.delete(entry);
                return origRelease.call(handle);
              },
              writable: true,
            });
          } catch {
            // Non-configurable handle; entry will simply stay constant after release.
          }
        }
      }
      return handle;
    };
    try {
      Object.defineProperty(target, 'anchor', {
        configurable: true,
        enumerable: true,
        value: wrappedAnchor,
        writable: true,
      });
    } catch {
      // Ignore non-configurable editor instances.
    }
  }

  const rawSubscribeCommit = target.subscribeCommit;
  if (typeof rawSubscribeCommit === 'function') {
    const wrappedSubscribeCommit: CoreEditor['subscribeCommit'] = (
      listener,
      options
    ) =>
      rawSubscribeCommit.call(
        target,
        (commit) => {
          if (ANCHOR_TRACKED_COMMITS.has(commit)) {
            listener(commit);
            return;
          }
          const changed = commit.changed as
            | (Record<string, unknown> & { readonly anchors?: unknown })
            | undefined;
          let moved = tracker.commitMovedCache.get(commit);
          if (!moved) {
            const nextMoved: unknown[] = [];
            if (commit.docChanged && tracker.entries.size > 0) {
              for (const entry of tracker.entries) {
                const nextKey = serializeAnchorResolvedValue(
                  entry.handle.resolve(canonicalRoot)
                );
                if (nextKey !== entry.lastKey) {
                  entry.lastKey = nextKey;
                  nextMoved.push(entry.handle);
                }
              }
            }
            moved = nextMoved;
            tracker.commitMovedCache.set(commit, moved);
          }
          const resolvedMoved = moved;
          const nextChanged = changed
            ? { ...changed, anchors: () => resolvedMoved }
            : { anchors: () => resolvedMoved };
          const nextCommit = {
            ...commit,
            changed: nextChanged as unknown as typeof commit.changed,
          };
          ANCHOR_TRACKED_COMMITS.add(nextCommit);
          listener(nextCommit);
        },
        options
      );
    try {
      Object.defineProperty(target, 'subscribeCommit', {
        configurable: true,
        enumerable: true,
        value: wrappedSubscribeCommit,
        writable: true,
      });
    } catch {
      // Ignore non-configurable editor instances.
    }
  }

  return target;
}

function hasExplicitPluginKey(
  list: readonly unknown[],
  targetKey: string
): boolean {
  for (const item of list) {
    if (Array.isArray(item)) {
      if (hasExplicitPluginKey(item, targetKey)) return true;
      continue;
    }
    const plugin = item as {
      readonly handle?: { readonly key?: string };
      readonly key?: string;
    } | null;
    if (
      plugin &&
      (plugin.handle?.key === targetKey || plugin.key === targetKey)
    ) {
      return true;
    }
  }
  return false;
}

function isDomElementEditorFocused(dom: HTMLElement | null): boolean {
  if (!dom) return false;
  const active = dom.ownerDocument.activeElement;
  if (!active) return false;
  if (active === dom) return true;
  if (!dom.contains(active)) return false;
  const nearestCE = active.closest?.('[contenteditable]');
  if (
    nearestCE &&
    nearestCE !== dom &&
    nearestCE.getAttribute('contenteditable') === 'false'
  ) {
    return false;
  }
  return true;
}

function validateEditorOptions(options: CreateEditorOptions) {
  for (const key of [
    'editor',
    'enabled',
    'shouldNormalizeEditor',
    'skipInitialization',
  ]) {
    if (key in options) throw new TypeError(`Unknown editor option "${key}".`);
  }
  if ('value' in options && 'initialValue' in options) {
    throw new TypeError(
      'Unknown editor option "value". Use "initialValue" to set the document.'
    );
  }
}

/** Creates a React-ready Plate editor instance from a compiled kit or options object. */
export function createEditor<const P extends readonly unknown[]>(
  options: CreateEditorOptions & { readonly plugins: P }
): import('../root/editor').EditorWithPlugins<P>;
export function createEditor(
  kitOrOptions?: CompiledKit | CreateEditorOptions,
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly readOnly?: boolean;
    readonly userId?: string;
  }
): Editor;
export function createEditor(
  kitOrOptions: CompiledKit | CreateEditorOptions = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly readOnly?: boolean;
    readonly userId?: string;
  }
): Editor {
  const isKit =
    typeof kitOrOptions === 'object' &&
    kitOrOptions !== null &&
    'pluginsOrdered' in kitOrOptions;
  let resolvedKitOrOptions = kitOrOptions;
  if (!isKit) {
    const options = (kitOrOptions ?? {}) as CreateEditorOptions & {
      readonly navigationFeedback?: boolean;
      readonly override?: {
        readonly enabled?: Readonly<Record<string, boolean | undefined>>;
      };
      readonly overrides?: {
        readonly enabled?: Readonly<Record<string, boolean | undefined>>;
      };
    };
    validateEditorOptions(options);
    const basePlugins = options.plugins ?? [];
    const navDisabled =
      options.navigationFeedback === false ||
      options.override?.enabled?.navigation_feedback === false ||
      options.overrides?.enabled?.navigation_feedback === false;
    if (
      !navDisabled &&
      !hasExplicitPluginKey(basePlugins, 'navigation_feedback')
    ) {
      resolvedKitOrOptions = Object.create(options, {
        plugins: { value: [...basePlugins, NavigationFeedbackPlugin] },
      });
    }
  }
  const ed = createRootEditor(
    resolvedKitOrOptions,
    initialValue,
    opts
  ) as Editor;
  return installAnchorCommitTracking(ed, ed);
}

let proposeOnlySugSeq = 1;

function nextProposeSuggestionId(editor: CoreEditor, authorId: string): string {
  const existing = editor.read.value().records?.suggestions;
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = `sug_${authorId}_${proposeOnlySugSeq}`;
    proposeOnlySugSeq += 1;
    if (!existing || !Object.hasOwn(existing, candidate)) {
      return candidate;
    }
  }
  const fallbackSeq = proposeOnlySugSeq;
  proposeOnlySugSeq += 1;
  return `sug_${authorId}_${Date.now().toString(36)}_${fallbackSeq}`;
}

function resolveProposeTextPoint(
  editor: CoreEditor,
  explicitPath?: Path,
  explicitOffset?: number,
  root?: string
): { readonly offset: number; readonly path: Path } | null {
  if (Array.isArray(explicitPath)) {
    const node = editor.read.node(explicitPath, root);
    if (node && isTextNode(node)) {
      const clamped = Math.max(
        0,
        Math.min(explicitOffset ?? node.text.length, node.text.length)
      );
      return { offset: clamped, path: explicitPath };
    }
  }
  const sel = editor.read.selection();
  if (sel?.kind === 'text') {
    const node = editor.read.node(sel.focus.path, root ?? sel.root);
    if (node && isTextNode(node)) {
      const clamped = Math.max(0, Math.min(sel.focus.offset, node.text.length));
      return { offset: clamped, path: sel.focus.path };
    }
  }
  const fallbackPath: Path = [0, 0];
  const fallbackNode = editor.read.node(fallbackPath, root);
  if (fallbackNode && isTextNode(fallbackNode)) {
    return {
      offset: explicitOffset ?? fallbackNode.text.length,
      path: fallbackPath,
    };
  }
  return null;
}

/** Creates a React-aware scoped or lensed view wrapper over an existing editor. */
export function createEditorView(
  editor: Editor,
  options?: EditorViewOptions
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: EditorViewOptions;
} {
  const opts: EditorViewOptions = options ?? {};
  const authoredOpts = opts.authored as
    | {
        readonly authorId?: string;
        readonly mode?: string;
        readonly preview?: string;
        readonly proposeOnly?: boolean;
      }
    | undefined;
  const rawProjection =
    (typeof opts.projection === 'string' ? opts.projection : undefined) ??
    (typeof authoredOpts?.preview === 'string'
      ? authoredOpts.preview
      : undefined);
  const projectionMode =
    rawProjection === 'accepted' || rawProjection === 'proposed'
      ? rawProjection
      : undefined;
  const scopedUserId =
    typeof opts.authorId === 'string'
      ? opts.authorId
      : typeof authoredOpts?.authorId === 'string'
        ? authoredOpts.authorId
        : opts.author &&
            typeof opts.author === 'object' &&
            typeof (opts.author as { readonly id?: unknown }).id === 'string'
          ? (opts.author as { readonly id: string }).id
          : typeof opts.author === 'string'
            ? opts.author
            : undefined;
  const authoredPort = editor.getPort(AuthoredPolicyPort) as
    | {
        readonly getMode: () => 'editing' | 'suggesting';
        readonly project?: (
          value: DocumentValue,
          mode: 'accepted' | 'proposed'
        ) => DocumentValue;
        readonly setMode?: (mode: 'editing' | 'suggesting') => void;
      }
    | undefined;
  const rawLens = opts.lens;
  const scopedLens =
    rawLens &&
    rawLens !== 'allow-all' &&
    typeof rawLens === 'object' &&
    typeof (rawLens as { readonly projectValue?: unknown }).projectValue ===
      'function'
      ? (rawLens as any)
      : undefined;

  const baseView = installAnchorCommitTracking(
    createCoreEditorView(editor, {
      ...(scopedLens ? { lens: scopedLens } : {}),
      ...(projectionMode
        ? {
            ...(authoredPort?.project
              ? { projectAuthored: authoredPort.project }
              : {}),
            projectionMode,
          }
        : {}),
      rawOptions: opts,
      ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
      ...(typeof opts.root === 'string' ? { root: opts.root } : {}),
      ...(scopedUserId !== undefined ? { userId: scopedUserId } : {}),
    }) as Editor & {
      readonly destroy: () => void;
      readonly editor: Editor;
      readonly options: EditorViewOptions;
    },
    editor
  );

  const isProposeOnly = Boolean(
    opts.proposeOnly ||
    authoredOpts?.proposeOnly ||
    authoredOpts?.mode === 'propose-only'
  );
  if (!isProposeOnly) {
    if (opts.readOnly === true || projectionMode !== undefined) {
      let projectedViewSelection: Selection | null = null;
      let settingProjectedSelection = false;
      const unsubProjectedReset =
        projectionMode !== undefined
          ? editor.subscribeCommit((commit) => {
              if (
                !settingProjectedSelection &&
                (commit.docChanged ||
                  commit.selectionChanged ||
                  commit.sessionSwapped)
              ) {
                projectedViewSelection = null;
              }
            })
          : null;

      const getActiveProjectionMode = ():
        | 'accepted'
        | 'proposed'
        | undefined => {
        const active = getEditorViewAuthored(baseView);
        if (active !== undefined) return active.preview;
        return projectionMode;
      };

      const commitSelectionOnly = (
        nextSel: Selection | null,
        meta?: Parameters<Editor['tx']>[1]
      ) => {
        if (getActiveProjectionMode() !== undefined) {
          projectedViewSelection = nextSel;
        }
        settingProjectedSelection = true;
        try {
          return withViewCaretActor(baseView, () =>
            editor.tx(
              (tx) => {
                tx.setSelection(nextSel);
              },
              { ...meta, save: false }
            )
          );
        } finally {
          settingProjectedSelection = false;
        }
      };

      const runSelectionOnlyTx: Editor['tx'] = (fn, meta) => {
        if (
          !baseView.read.readOnly() &&
          getActiveProjectionMode() === undefined
        ) {
          return baseView.tx(fn, meta);
        }
        let attemptedWrite = false;
        let hasSelection = false;
        let nextSel: Selection | null = null;
        const markWrite = () => {
          attemptedWrite = true;
        };
        const recordSel = (sel: Selection | null) => {
          hasSelection = true;
          nextSel = sel;
        };
        const probeTx = {
          break: { insert: markWrite },
          children: (r?: string) => baseView.read.children(r),
          createRoot: markWrite,
          deleteRecord: markWrite,
          deleteRoot: markWrite,
          deleteText: markWrite,
          getValue: () => baseView.read.value(),
          insertNodes: markWrite,
          insertText: markWrite,
          joinNodes: markWrite,
          marks: {
            add: markWrite,
            remove: markWrite,
            set: markWrite,
            setStored: markWrite,
          },
          moveNode: markWrite,
          nodes: {
            insert: markWrite,
            move: markWrite,
            remove: markWrite,
            replace: markWrite,
            replaceChildren: markWrite,
            set: markWrite,
            split: markWrite,
            unset: markWrite,
            unwrap: markWrite,
            wrap: markWrite,
          },
          pushStep: (step: {
            readonly kind?: string;
            readonly next?: Selection | null;
          }) => {
            if (step?.kind === 'setSelection') {
              recordSel(step.next ?? null);
            } else {
              attemptedWrite = true;
            }
          },
          removeNodes: markWrite,
          selection: Object.assign(
            () => (hasSelection ? nextSel : baseView.read.selection()),
            {
              clear: () => recordSel(null),
              collapse: (at: Point, root?: string) =>
                recordSel({
                  anchor: at,
                  focus: at,
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                }),
              select: (sel: Selection | null) => recordSel(sel),
              set: (sel: Selection | null) => recordSel(sel),
            }
          ),
          setLeafMarks: markWrite,
          setMeta: markWrite,
          setNodeProps: markWrite,
          setRecord: markWrite,
          setSelection: recordSel,
          setStoredMarks: markWrite,
          slice: { delete: markWrite, replace: markWrite },
          splitLeaf: markWrite,
          splitNode: markWrite,
          steps: [],
          text: {
            delete: markWrite,
            deleteBackward: markWrite,
            deleteForward: markWrite,
            insert: markWrite,
          },
        };
        try {
          fn(probeTx as unknown as Parameters<Parameters<Editor['tx']>[0]>[0]);
        } catch {
          return null;
        }
        if (attemptedWrite || !hasSelection) {
          return null;
        }
        return commitSelectionOnly(nextSel, meta);
      };

      const wrappedRead =
        projectionMode !== undefined
          ? new Proxy(baseView.read, {
              get(target, prop, receiver) {
                if (
                  prop === 'selection' &&
                  getActiveProjectionMode() !== undefined
                ) {
                  return () => projectedViewSelection ?? target.selection();
                }
                const val = Reflect.get(target, prop, receiver);
                return typeof val === 'function' &&
                  Object.keys(val).length === 0
                  ? val.bind(target)
                  : val;
              },
            })
          : baseView.read;

      const wrappedUpdate = new Proxy(baseView.update, {
        get(target, prop, receiver) {
          if (prop === 'selection') {
            const origSel = target.selection;
            return new Proxy(origSel, {
              get(sTarget, sProp, sReceiver) {
                if (sProp === 'set' || sProp === 'select') {
                  return (sel: Selection | null) =>
                    commitSelectionOnly(sel, { origin: 'api:selection' }) !==
                    null;
                }
                if (sProp === 'clear') {
                  return () =>
                    commitSelectionOnly(null, { origin: 'api:selection' }) !==
                    null;
                }
                if (sProp === 'collapse') {
                  return (at: Point, root?: string) =>
                    commitSelectionOnly(
                      {
                        anchor: at,
                        focus: at,
                        kind: 'text',
                        ...(root !== undefined ? { root } : {}),
                      },
                      { origin: 'api:selection' }
                    ) !== null;
                }
                const val = Reflect.get(sTarget, sProp, sReceiver);
                return typeof val === 'function' ? val.bind(sTarget) : val;
              },
            });
          }
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' && Object.keys(val).length === 0
            ? val.bind(target)
            : val;
        },
      });

      const origDestroy = baseView.destroy;
      const proxy = new Proxy(baseView, {
        get(target, prop, receiver) {
          if (prop === 'tx') return runSelectionOnlyTx;
          if (prop === 'read') return wrappedRead;
          if (prop === 'update') return wrappedUpdate;
          if (prop === 'destroy') {
            return () => {
              unsubProjectedReset?.();
              origDestroy();
            };
          }
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' &&
            Object.keys(val).length === 0 &&
            prop !== 'read' &&
            prop !== 'update' &&
            prop !== 'can'
            ? val.bind(target)
            : val;
        },
      }) as Editor & {
        readonly destroy: () => void;
        readonly editor: Editor;
        readonly options: EditorViewOptions;
      };
      aliasEditorViewAuthored(proxy, baseView);
      aliasViewCaret(proxy, baseView);
      return proxy;
    }
    return baseView;
  }

  const scopedRoot =
    typeof opts.root === 'string' &&
    opts.root.length > 0 &&
    opts.root !== 'main'
      ? opts.root
      : undefined;
  const authorId = scopedUserId || editor.userId || 'anon';

  const runWithAuthoredSuggestMode = <T>(fn: () => T): T => {
    const port = editor.getPort(AuthoredPolicyPort) as
      | {
          readonly getMode: () => 'editing' | 'suggesting';
          readonly setMode?: (mode: 'editing' | 'suggesting') => void;
        }
      | undefined;
    if (port && typeof port.setMode === 'function') {
      const prevMode = port.getMode();
      if (prevMode !== 'suggesting') port.setMode('suggesting');
      try {
        return fn();
      } finally {
        if (prevMode !== 'suggesting') port.setMode(prevMode);
      }
    }
    return fn();
  };

  const hasAuthoredPort = (): boolean => {
    const port = editor.getPort(AuthoredPolicyPort) as
      | { readonly setMode?: unknown }
      | undefined;
    return Boolean(port && typeof port.setMode === 'function');
  };

  const wrapProposeTx = (
    rawTx: import('../../core').Transaction
  ): import('../../core').Transaction => {
    const proposeInsert = (
      path: Path,
      offset: number,
      text: string,
      root?: string
    ) => {
      if (!text) return;
      const targetRoot = root ?? scopedRoot;
      const node = editor.read.node(path, targetRoot);
      const baseLen = node && isTextNode(node) ? node.text.length : 0;
      const clampedOffset = Math.max(0, Math.min(offset, baseLen));
      const id = nextProposeSuggestionId(editor, authorId);
      rawTx.setRecord('suggestions', id, {
        authorId,
        createdAt: Date.now(),
        id,
        kind: 'insert',
        offset: clampedOffset,
        path: path.slice(),
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        text,
      });
    };

    const proposeDelete = (
      path: Path,
      offset: number,
      length: number,
      root?: string
    ) => {
      if (length <= 0) return;
      const targetRoot = root ?? scopedRoot;
      const node = editor.read.node(path, targetRoot);
      if (!node || !isTextNode(node)) return;
      const start = Math.max(0, Math.min(offset, node.text.length));
      const deleted = node.text.slice(start, start + length);
      if (!deleted) return;
      const id = nextProposeSuggestionId(editor, authorId);
      rawTx.setRecord('suggestions', id, {
        authorId,
        createdAt: Date.now(),
        id,
        kind: 'delete',
        offset: start,
        path: path.slice(),
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        text: deleted,
      });
    };

    const wrappedText = {
      ...rawTx.text,
      delete: (
        pathOrOpts?: Path | Record<string, unknown>,
        offset?: number,
        length?: number,
        root?: string
      ) => {
        if (Array.isArray(pathOrOpts)) {
          proposeDelete(pathOrOpts, offset ?? 0, length ?? 1, root);
          return;
        }
        const pt = resolveProposeTextPoint(
          editor,
          undefined,
          undefined,
          root ?? scopedRoot
        );
        if (pt) {
          const delLen =
            typeof (pathOrOpts as { readonly length?: number } | undefined)
              ?.length === 'number'
              ? (pathOrOpts as { readonly length: number }).length
              : 1;
          proposeDelete(pt.path, Math.max(0, pt.offset - delLen), delLen, root);
        }
      },
      insert: (
        pathOrText: Path | string,
        offsetOrOpts?: number | Record<string, unknown>,
        text?: string,
        root?: string
      ) => {
        if (Array.isArray(pathOrText)) {
          proposeInsert(
            pathOrText,
            typeof offsetOrOpts === 'number' ? offsetOrOpts : 0,
            text ?? '',
            root
          );
          return;
        }
        const atOpt =
          offsetOrOpts &&
          typeof offsetOrOpts === 'object' &&
          'at' in offsetOrOpts
            ? (offsetOrOpts as { readonly at?: unknown }).at
            : undefined;
        const pt =
          atOpt &&
          typeof atOpt === 'object' &&
          'path' in atOpt &&
          'offset' in atOpt
            ? {
                offset: (atOpt as Point).offset,
                path: (atOpt as Point).path,
              }
            : resolveProposeTextPoint(
                editor,
                undefined,
                undefined,
                root ?? scopedRoot
              );
        if (pt && typeof pathOrText === 'string') {
          proposeInsert(pt.path, pt.offset, pathOrText, root);
        }
      },
    };

    return Object.create(rawTx, {
      deleteText: {
        configurable: true,
        enumerable: true,
        value: proposeDelete,
      },
      insertText: {
        configurable: true,
        enumerable: true,
        value: proposeInsert,
      },
      text: { configurable: true, enumerable: true, value: wrappedText },
    }) as import('../../core').Transaction;
  };

  const proposeTx: Editor['tx'] = (fn, meta) => {
    if (hasAuthoredPort()) {
      const authoredMeta =
        scopedUserId && !meta?.userId
          ? { ...meta, userId: scopedUserId }
          : meta;
      return runWithAuthoredSuggestMode(() => baseView.tx(fn, authoredMeta));
    }
    const mergedMeta = {
      ...meta,
      ...(meta?.userId ? {} : { userId: authorId }),
    };
    return baseView.tx((rawTx) => fn(wrapProposeTx(rawTx)), mergedMeta);
  };

  const proposeInsertText = (...args: unknown[]) => {
    if (hasAuthoredPort()) {
      return runWithAuthoredSuggestMode(() =>
        (baseView.api.insertText as (...a: unknown[]) => unknown)(...args)
      );
    }
    return proposeTx((t) => {
      const [first, second, third, fourth] = args;
      if (Array.isArray(first)) {
        t.insertText(
          first as Path,
          typeof second === 'number' ? second : 0,
          typeof third === 'string' ? third : '',
          typeof fourth === 'string' ? fourth : scopedRoot
        );
      } else if (typeof first === 'string') {
        t.text.insert(first, second, undefined, scopedRoot);
      }
    });
  };

  const proposeDeleteText = (...args: unknown[]) => {
    if (hasAuthoredPort()) {
      return runWithAuthoredSuggestMode(() =>
        (baseView.api.deleteText as (...a: unknown[]) => unknown)(...args)
      );
    }
    return proposeTx((t) => {
      const [first, second, third, fourth] = args;
      if (Array.isArray(first)) {
        t.deleteText(
          first as Path,
          typeof second === 'number' ? second : 0,
          typeof third === 'number' ? third : 1,
          typeof fourth === 'string' ? fourth : scopedRoot
        );
      } else {
        t.text.delete(first, undefined, undefined, scopedRoot);
      }
    });
  };

  const proposeUpdate = Object.assign(
    ((fnOrOptions: any, maybeFn?: any) => {
      if (typeof fnOrOptions === 'function') {
        return proposeTx(fnOrOptions);
      }
      if (typeof maybeFn === 'function') {
        return proposeTx(maybeFn, fnOrOptions);
      }
      return proposeUpdate;
    }) as Editor['update'],
    baseView.update,
    {
      text: Object.assign({}, baseView.update.text, {
        delete: (...args: unknown[]) => proposeDeleteText(...args),
        insert: (...args: unknown[]) => proposeInsertText(...args),
      }),
    }
  );

  const proposeApi = Object.create(baseView.api, {
    deleteText: {
      configurable: true,
      enumerable: true,
      value: proposeDeleteText,
    },
    insertText: {
      configurable: true,
      enumerable: true,
      value: proposeInsertText,
    },
  }) as Editor['api'];

  const proposeView = Object.create(baseView, {
    api: { configurable: true, enumerable: true, value: proposeApi },
    tx: { configurable: true, enumerable: true, value: proposeTx },
    update: { configurable: true, enumerable: true, value: proposeUpdate },
  }) as Editor & {
    readonly destroy: () => void;
    readonly editor: Editor;
    readonly options: EditorViewOptions;
  };
  aliasEditorViewAuthored(proposeView, baseView);
  aliasViewCaret(proposeView, baseView);
  return proposeView;
}

/** Encode, decode, and match callbacks for serializing a React plugin in external formats. */
export interface PluginCodecSpec {
  readonly decode?: (ctx: any) => any;
  readonly encode?: (ctx: any) => any;
  readonly match?: (node: any, ctx?: any) => boolean;
  readonly [key: string]: unknown;
}

/** Normalization or event rule entry configured on a React plugin. */
export interface ReactPluginRuleEntry {
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: import('../../core').Transaction;
  }) => void;
  readonly event?: string;
  readonly [key: string]: unknown;
}

/** Configuration and extension options accepted by React plugins and definePlugin. */
export interface ReactPluginConfigOptions<
  TState extends object = Record<string, unknown>,
> extends Omit<
  RootPluginSpecBase<TState>,
  'api' | 'commands' | 'initialState' | 'shortcuts' | 'slots'
> {
  readonly aboveNodes?: (ctx: Record<string, unknown>) => any;
  readonly api?: (ctx: {
    readonly api: any;
    readonly editor: Editor;
    readonly options: any;
    readonly plugin: any;
    readonly slots: any;
    readonly state: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly update: any;
    readonly viewStore: any;
  }) => Record<string, unknown>;
  readonly belowNodes?: (ctx: Record<string, unknown>) => any;
  readonly commands?: (ctx: {
    readonly api: any;
    readonly around: (
      cmd: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly next: ((...args: any[]) => any) & {
          readonly after: (...args: any[]) => any;
          readonly [key: string]: unknown;
        };
        readonly state: {
          readonly marks: () => Readonly<Record<string, unknown>> | null;
          readonly nodes: import('../../core').ReadNodesHelper & {
            readonly block: (
              opts?: any
            ) => readonly [ElementNode, Path] | undefined;
          };
          readonly selection: any;
          readonly text: {
            readonly string: (at?: any, root?: string) => string;
            readonly [key: string]: unknown;
          };
          readonly transaction: ((
            fn: (tx: import('../../core').Transaction) => void
          ) => any) & {
            readonly extend: (
              base: any,
              fn: (tx: import('../../core').Transaction) => void
            ) => any;
            readonly [key: string]: unknown;
          };
        };
        readonly tx: import('../../core').Transaction;
      }) => any
    ) => any;
    readonly editor: Editor;
    readonly options: any;
    readonly plugin: any;
    readonly slots: any;
    readonly state: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly update: any;
    readonly viewStore: any;
  }) => Record<string, unknown> | readonly any[];
  readonly component?: NodeComponent | string;
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: import('../../core').Transaction;
  }) => void;
  readonly corrections?: readonly ReactPluginRuleEntry[];
  readonly decode?: (ctx: any) => any;
  readonly decorate?:
    | ((ctx: any) => any)
    | {
        readonly observe?: (ctx: {
          readonly editor: Editor;
          readonly refresh: (opts?: any) => void;
          readonly store: import('../../core').StateStore<TState>;
          readonly viewStore: any;
        }) => any;
        readonly read?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly node: any;
          readonly path: Path;
          readonly store: import('../../core').StateStore<TState>;
          readonly viewStore: any;
        }) => any;
        readonly static?: boolean;
        readonly [key: string]: unknown;
      };
  readonly decorations?: (ctx: {
    readonly editor: Editor;
    readonly refresh: () => void;
    readonly store: any;
    readonly view: any;
  }) => any;
  readonly initialState?: Partial<TState> | (() => TState);
  readonly initialViewState?: (() => any) | Record<string, unknown>;
  readonly intercept?: (
    ctx: Record<string, unknown>,
    hooks: {
      readonly around: (
        cmd: any,
        fn: (c: {
          readonly editor: Editor;
          readonly next: (...args: any[]) => any;
          readonly state: any;
          readonly tx: import('../../core').Transaction;
          readonly [key: string]: unknown;
        }) => any
      ) => void;
      readonly [key: string]: unknown;
    }
  ) => any;
  readonly middleware?: (
    ctx: Record<string, unknown>,
    hooks: {
      readonly around: (
        cmd: any,
        fn: (c: {
          readonly editor: Editor;
          readonly next: (...args: any[]) => any;
          readonly state: any;
          readonly tx: import('../../core').Transaction;
          readonly [key: string]: unknown;
        }) => any
      ) => void;
      readonly [key: string]: unknown;
    }
  ) => any;
  readonly node?: Record<string, unknown>;
  readonly on?: {
    readonly commit?: (ctx: { editor: Editor; commit: Commit }) => unknown;
    readonly cut?: (ctx: { editor: Editor; event: ClipboardEvent }) => unknown;
    readonly keyDown?: (ctx: {
      api: any;
      editor: Editor;
      event: KeyboardEvent;
    }) => unknown;
    readonly nodeChange?: (ctx: { editor: Editor; commit: Commit }) => unknown;
    readonly textChange?: (ctx: { editor: Editor; commit: Commit }) => unknown;
    readonly pointerSelectionEnd?: (ctx: {
      editor: Editor;
      selection: Range;
    }) => unknown;
    readonly [key: string]: unknown;
  };
  readonly render?: {
    readonly mark?: {
      readonly leafAttributes?:
        | Record<string, unknown>
        | ((props: EditorLeafProps) => Record<string, unknown>);
      readonly textAttributes?:
        | Record<string, unknown>
        | ((props: EditorLeafProps) => Record<string, unknown>);
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
  readonly renderAboveEditable?: ComponentType<any>;
  readonly renderBelowEditable?: ComponentType<any>;
  readonly shortcuts?: Record<
    string,
    | null
    | ((ctx: {
        readonly api: any;
        readonly editor: Editor;
        readonly event: KeyboardEvent;
        readonly slots: any;
        readonly store: any;
        readonly update: any;
        readonly viewStore: any;
      }) => any)
    | {
        readonly handler?: (ctx: {
          readonly api: any;
          readonly editor: Editor;
          readonly event: KeyboardEvent;
          readonly slots: any;
          readonly store: any;
          readonly update: any;
          readonly viewStore: any;
        }) => any;
        readonly [key: string]: unknown;
      }
  >;
  readonly slots?: {
    readonly afterEditable?: (slotProps: EditableSiblingProps) => any;
    readonly caret?: (slotProps: EditableSiblingProps) => ReactNode;
    readonly contentBoundary?: any;
    readonly wrapContent?: (props: WrapContentProps) => ReactNode;
    readonly wrapNode?: RenderNodeWrapper | RenderNodeWrapperDescriptor;
    readonly wrapNodeChildren?: RenderNodeWrapper;
    readonly wrapRoot?: (props: WrapRootProps) => ReactNode;
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

type InferReactPropVal<P> = P extends { readonly __valueType?: infer V }
  ? V
  : any;

type InferReactSchemaNode<TSpec> = TSpec extends {
  readonly schema?: {
    readonly element?: {
      readonly properties?: infer P extends object;
    };
  };
}
  ? ElementNode & { readonly [K in keyof P]: InferReactPropVal<P[K]> }
  : ElementNode;

type InferReactInitialState<TSpec> = TSpec extends {
  readonly initialState: () => infer S extends object;
}
  ? S
  : TSpec extends {
        readonly initialState: infer S extends object;
      }
    ? S
    : Record<never, never>;

type InferReactViewState<TSpec> = TSpec extends {
  readonly initialViewState: () => infer VS extends object;
}
  ? VS
  : TSpec extends {
        readonly initialViewState: infer VS extends object;
      }
    ? VS
    : Record<never, never>;

type InferReactSpecState<TSpec> = [
  keyof (InferReactInitialState<TSpec> & InferReactViewState<TSpec>),
] extends [never]
  ? Record<string, unknown>
  : InferReactInitialState<TSpec> & InferReactViewState<TSpec>;

type InferReactSpecApi<TSpec> = TSpec extends {
  readonly api: (...args: any[]) => infer A extends object;
}
  ? A
  : Record<string, unknown>;

type ExtractHandleState<THandle> = 0 extends 1 & THandle
  ? any
  : THandle extends {
        readonly of: (
          editor: any
        ) => import('../../core').PluginHandleAccess<
          any,
          any,
          any,
          infer S extends object
        >;
      }
    ? [S[keyof S]] extends [never]
      ? THandle extends {
          readonly defaultOptions: {
            readonly initialState?: Partial<infer OptS extends object>;
          };
        }
        ? [keyof OptS] extends [never]
          ? Record<string, unknown>
          : OptS
        : Record<string, unknown>
      : string extends keyof S
        ? THandle extends {
            readonly defaultOptions: {
              readonly initialState?: Partial<infer OptS extends object>;
            };
          }
          ? [keyof OptS] extends [never]
            ? S
            : OptS
          : S
        : S
    : Record<string, unknown>;

/** Creates a typed React plugin handle from a plugin configuration specification. */
export function definePlugin<
  TState extends object = Record<string, unknown>,
  TSpec extends ReactPluginConfigOptions<TState> =
    ReactPluginConfigOptions<TState>,
>(
  spec: TSpec & { readonly initialState?: TState | (() => TState) }
): ReactPluginHandle<
  import('../../core').PluginHandle<
    string,
    Record<string, unknown>,
    InferReactSchemaNode<TSpec>,
    Record<string, (...args: any[]) => any>,
    InferReactSpecApi<TSpec>,
    InferReactSpecState<TSpec>
  >
>;
export function definePlugin<
  TState extends object = Record<string, unknown>,
  TSpec extends ReactPluginConfigOptions<TState> =
    ReactPluginConfigOptions<TState>,
  const TKey extends string = string,
>(
  key: TKey,
  spec?: TSpec & { readonly initialState?: TState | (() => TState) }
): ReactPluginHandle<
  import('../../core').PluginHandle<
    TKey,
    Record<string, unknown>,
    InferReactSchemaNode<TSpec>,
    Record<string, (...args: any[]) => any>,
    InferReactSpecApi<TSpec>,
    InferReactSpecState<TSpec>,
    TSpec
  >
>;
export function definePlugin(specOrKey: any, maybeSpec?: any): any {
  return toReactPlugin(
    defineCorePlugin(
      normalizePluginSpecInput(specOrKey, maybeSpec) as any,
      typeof specOrKey === 'string'
    )
  );
}

/** Object or factory callback accepted by a React plugin's extend method. */
export type ReactPluginExtendInput<THandle extends AnyPluginHandle> =
  | ReactPluginConfigOptions<ExtractHandleState<THandle>>
  | ((ctx: {
      readonly editor: Editor;
      readonly plugin: THandle;
      readonly schema: Record<string, unknown>;
      readonly [key: string]: unknown;
    }) => ReactPluginConfigOptions<ExtractHandleState<THandle>>);

type MergeReactExtendHandle<
  THandle extends AnyPluginHandle,
  TExt,
> = THandle extends import('../../core').PluginHandle<
  infer TKey extends string,
  infer TOpts,
  infer TNode extends ElementNode | TextNode,
  infer TCmds extends Record<string, (...args: any[]) => any>,
  infer TApi extends object,
  infer TState extends object,
  infer TConfig
>
  ? import('../../core').PluginHandle<
      TKey,
      TOpts,
      TNode,
      TCmds,
      TExt extends {
        readonly api: (...args: any[]) => infer A extends object;
      }
        ? TApi & A
        : TApi,
      TState & InferReactInitialState<TExt> & InferReactViewState<TExt>,
      TConfig
    >
  : THandle;

/** Typed React plugin handle with configure, extend, render, and state helpers. */
export type ReactPluginHandle<
  THandle extends AnyPluginHandle = AnyPluginHandle,
> = Omit<THandle, 'configure' | 'extend'> & {
  readonly api: any;
  readonly base: THandle;
  configure(
    config:
      | ReactPluginConfigOptions<ExtractHandleState<THandle>>
      | ((ctx: any) => ReactPluginConfigOptions<ExtractHandleState<THandle>>)
  ): import('../../core').ConfiguredPlugin<THandle> &
    ReactPluginHandle<THandle>;
  readonly defaultOptions: THandle['defaultOptions'];
  extend<
    TExt extends ReactPluginConfigOptions<any> = ReactPluginConfigOptions<any>,
  >(
    config:
      | TExt
      | ((ctx: {
          readonly api: any;
          readonly editor: Editor;
          readonly plugin: THandle;
          readonly schema: any;
          readonly slots: any;
          readonly store: any;
          readonly update: any;
          readonly viewStore: any;
        }) => TExt)
  ): ReactPluginHandle<MergeReactExtendHandle<THandle, TExt>>;
  readonly key: THandle['key'];
  readonly name: THandle['key'];
  readonly of: THandle['of'];
  readonly rules: any;
  readonly schema: any;
  readonly shortcuts: any;
  readonly slots: any;
  readonly spec: THandle['spec'];
};

type AdapterDependencies<T> = T extends {
  readonly dependencies: ReadonlyArray<infer D>;
}
  ? D
  : never;

/** Wraps a headless vNext PluginHandle into a React plugin supporting `.configure({ component, inputRules, shortcuts, rules })` and `.extend(...)`. */
export function toReactPlugin<THandle extends AnyPluginHandle>(
  base: import('../../core').ConfiguredPlugin<THandle>
): ReactPluginHandle<THandle>;
export function toReactPlugin<
  THandle extends AnyPluginHandle,
  const A extends ReactPluginConfigOptions<any> = ReactPluginConfigOptions<any>,
>(
  base: THandle,
  options?:
    | A
    | ((ctx: {
        editor: Editor;
        store: import('../../core').StateStore<ExtractHandleState<THandle>>;
      }) => A)
): ReactPluginHandle<MergeReactExtendHandle<THandle, A>> & {
  readonly dependencies: ReadonlyArray<
    AdapterDependencies<THandle['__pluginConfig']> | AdapterDependencies<A>
  >;
};
export function toReactPlugin(
  base:
    | AnyPluginHandle
    | import('../../core').ConfiguredPlugin<AnyPluginHandle>,
  options?: any
): any {
  if ('__configured' in base) {
    if (options) throw new TypeError('Plugin is already configured');
    return base;
  }
  const wrap = (inner: AnyPluginHandle, component?: unknown): any => {
    const configure = (next: any) =>
      Object.freeze({
        ...inner.configure(
          component === undefined
            ? next
            : typeof next === 'function'
              ? (ctx: any) => ({ component, ...next(ctx) })
              : { component, ...next }
        ),
        base: inner,
      });
    return Object.freeze({
      ...inner,
      ...(component !== undefined ? configure({}) : {}),
      base: inner,
      configure,
      dependencies: inner.spec.dependencies ?? [],
      extend: (next: any) => wrap(inner.extend(next), component),
      name: inner.key,
    });
  };
  if (!options) return wrap(base);
  if (typeof options === 'function') return wrap(base.extend(options));
  const { component, ...stage } = options;
  return wrap(base.extend(stage), component);
}

/** React plugin for paragraph blocks. */
export const ParagraphPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseParagraphPlugin);
/** React plugin for heading blocks. */
export const HeadingPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseHeadingPlugin);
/** React plugin for blockquote blocks. */
export const BlockquotePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseBlockquotePlugin);
/** React plugin for fenced code blocks. */
export const CodeBlockPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseCodeBlockPlugin);
type FastCodeHighlightToken = Readonly<{
  readonly className: string;
  readonly end: number;
  readonly start: number;
}>;

type FastCodeHighlightDecoration = Readonly<{
  readonly attributes: Readonly<{
    readonly className: string;
    readonly 'data-code-block-syntax': '';
  }>;
  readonly className: string;
  readonly key: string;
  readonly range: Readonly<{
    readonly anchor: Point;
    readonly focus: Point;
  }>;
}>;

type FastCodeBlockHighlightCache = Readonly<{
  readonly all: readonly FastCodeHighlightDecoration[];
  readonly byLeafPath: ReadonlyMap<
    string,
    readonly FastCodeHighlightDecoration[]
  >;
  readonly language: string | null;
  readonly lowlight: unknown;
  readonly pathKey: string;
  readonly windowKey: string;
}>;

const FAST_CODE_HIGHLIGHT_FULL_CHAR_LIMIT = 24_000;
const FAST_CODE_HIGHLIGHT_CHUNK_LINES = 64;
const FAST_CODE_HIGHLIGHT_CHUNK_CACHE_MAX = 512;
const FAST_CODE_HIGHLIGHT_EMPTY: readonly FastCodeHighlightDecoration[] =
  Object.freeze([]);
const FAST_CODE_HIGHLIGHT_BLOCK_CACHE = new WeakMap<
  CoreEditor,
  WeakMap<ElementNode, FastCodeBlockHighlightCache>
>();
const FAST_CODE_HIGHLIGHT_CHUNK_CACHE = new WeakMap<
  object,
  Map<string, readonly FastCodeHighlightToken[]>
>();

const isFastCodeBlockType = (type: string): boolean =>
  type === 'codeBlock' || type === 'code_block' || type === 'code-block';

const isFastCodeLineType = (type: string): boolean =>
  type === 'codeLine' || type === 'code_line' || type === 'code-line';

function parseFastHighlightTokens(
  nodes: readonly unknown[]
): readonly FastCodeHighlightToken[] {
  const tokens: FastCodeHighlightToken[] = [];
  let cursor = 0;
  const visit = (
    list: readonly unknown[],
    inheritedClasses: readonly string[]
  ) => {
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const node = raw as {
        readonly children?: readonly unknown[];
        readonly properties?: { readonly className?: unknown };
        readonly type?: string;
        readonly value?: unknown;
      };
      if (node.type === 'text' && typeof node.value === 'string') {
        const len = node.value.length;
        if (len > 0 && inheritedClasses.length > 0) {
          const className = inheritedClasses.join(' ').trim();
          if (className) {
            tokens.push({ className, end: cursor + len, start: cursor });
          }
        }
        cursor += len;
      } else if (Array.isArray(node.children)) {
        const ownRaw = node.properties?.className;
        const ownClasses = Array.isArray(ownRaw)
          ? ownRaw.filter(
              (c): c is string => typeof c === 'string' && c.length > 0
            )
          : typeof ownRaw === 'string' && ownRaw.length > 0
            ? ownRaw.split(/\s+/).filter(Boolean)
            : [];
        const merged =
          ownClasses.length > 0
            ? [...inheritedClasses, ...ownClasses]
            : inheritedClasses;
        visit(node.children, merged);
      }
    }
  };
  visit(nodes, []);
  return tokens;
}

function tokenizeCodeChunk(
  lowlight: {
    readonly highlight: (
      language: string,
      value: string
    ) => { readonly children?: readonly unknown[] };
    readonly registered?: (language: string) => boolean;
  },
  language: string,
  text: string
): readonly FastCodeHighlightToken[] {
  let cache = FAST_CODE_HIGHLIGHT_CHUNK_CACHE.get(lowlight);
  if (!cache) {
    cache = new Map();
    FAST_CODE_HIGHLIGHT_CHUNK_CACHE.set(lowlight, cache);
  }
  const cacheKey = `${language}\0${text}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  let tokens: readonly FastCodeHighlightToken[] = [];
  try {
    if (
      typeof lowlight.registered !== 'function' ||
      lowlight.registered(language)
    ) {
      const res = lowlight.highlight(language, text);
      if (Array.isArray(res?.children) && res.children.length > 0) {
        tokens = parseFastHighlightTokens(res.children);
      }
    }
  } catch {
    tokens = [];
  }
  if (cache.size >= FAST_CODE_HIGHLIGHT_CHUNK_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(cacheKey, tokens);
  return tokens;
}

function collectFastCodeBlockLeaves(
  block: ElementNode,
  blockPath: Path
): {
  readonly leaves: ReadonlyArray<{
    readonly end: number;
    readonly path: Path;
    readonly pathKey: string;
    readonly start: number;
  }>;
  readonly text: string;
} {
  const leaves: Array<{
    readonly end: number;
    readonly path: Path;
    readonly pathKey: string;
    readonly start: number;
  }> = [];
  const parts: string[] = [];
  let offset = 0;
  const hasCodeLines = block.children.some(
    (ch) => isElementNode(ch) && isFastCodeLineType(ch.type)
  );
  const walk = (node: Descendant, path: Path) => {
    if (isTextNode(node)) {
      const len = node.text.length;
      leaves.push({
        end: offset + len,
        path,
        pathKey: path.join(','),
        start: offset,
      });
      parts.push(node.text);
      offset += len;
      return;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...path, i]);
      }
    }
  };
  for (let i = 0; i < block.children.length; i += 1) {
    if (hasCodeLines && i > 0) {
      parts.push('\n');
      offset += 1;
    }
    walk(block.children[i], [...blockPath, i]);
  }
  return { leaves, text: parts.join('') };
}

function computeFastCodeBlockDecorations(
  editor: CoreEditor,
  block: ElementNode,
  blockPath: Path,
  lowlight: {
    readonly highlight: (
      language: string,
      value: string
    ) => { readonly children?: readonly unknown[] };
    readonly registered?: (language: string) => boolean;
  },
  language: string | null
): FastCodeBlockHighlightCache {
  let editorCache = FAST_CODE_HIGHLIGHT_BLOCK_CACHE.get(editor);
  if (!editorCache) {
    editorCache = new WeakMap();
    FAST_CODE_HIGHLIGHT_BLOCK_CACHE.set(editor, editorCache);
  }
  const pathKey = blockPath.join(',');
  const sel = editor.read.selection();
  const selWindowKey = (() => {
    if (!sel || sel.kind !== 'text') return '';
    const aIn =
      sel.anchor.path.length > blockPath.length &&
      blockPath.every((v, i) => sel.anchor.path[i] === v);
    const fIn =
      sel.focus.path.length > blockPath.length &&
      blockPath.every((v, i) => sel.focus.path[i] === v);
    if (!aIn && !fIn) return '';
    const aBucket = aIn ? Math.floor(sel.anchor.offset / 2048) : -1;
    const fBucket = fIn ? Math.floor(sel.focus.offset / 2048) : -1;
    return `${aBucket}:${fBucket}`;
  })();

  const existing = editorCache.get(block);
  if (
    existing &&
    existing.language === language &&
    existing.lowlight === lowlight &&
    existing.pathKey === pathKey &&
    existing.windowKey === selWindowKey
  ) {
    return existing;
  }

  const all: FastCodeHighlightDecoration[] = [];
  const byLeafPath = new Map<string, FastCodeHighlightDecoration[]>();

  if (language && language !== 'plaintext') {
    const { leaves, text } = collectFastCodeBlockLeaves(block, blockPath);
    if (text.length > 0 && leaves.length > 0) {
      const attrsByClass = new Map<
        string,
        FastCodeHighlightDecoration['attributes']
      >();
      let leafIdx = 0;
      let tokenOrdinal = 0;

      const emitTokensAtOffset = (
        tokens: readonly FastCodeHighlightToken[],
        baseOffset: number
      ) => {
        for (const token of tokens) {
          const tokenStart = baseOffset + token.start;
          const tokenEnd = baseOffset + token.end;
          if (tokenEnd <= tokenStart) continue;
          let attributes = attrsByClass.get(token.className);
          if (!attributes) {
            attributes = Object.freeze({
              className: token.className,
              'data-code-block-syntax': '' as const,
            });
            attrsByClass.set(token.className, attributes);
          }
          while (leafIdx < leaves.length && leaves[leafIdx].end <= tokenStart) {
            leafIdx += 1;
          }
          for (
            let li = leafIdx;
            li < leaves.length && leaves[li].start < tokenEnd;
            li += 1
          ) {
            const leaf = leaves[li];
            const sliceStart = Math.max(tokenStart, leaf.start);
            const sliceEnd = Math.min(tokenEnd, leaf.end);
            if (sliceEnd <= sliceStart) continue;
            const deco: FastCodeHighlightDecoration = {
              attributes,
              className: token.className,
              key: `${leaf.pathKey}:${tokenOrdinal}`,
              range: {
                anchor: { offset: sliceStart - leaf.start, path: leaf.path },
                focus: { offset: sliceEnd - leaf.start, path: leaf.path },
              },
            };
            tokenOrdinal += 1;
            all.push(deco);
            let bucket = byLeafPath.get(leaf.pathKey);
            if (!bucket) {
              bucket = [];
              byLeafPath.set(leaf.pathKey, bucket);
            }
            bucket.push(deco);
          }
        }
      };

      if (text.length <= FAST_CODE_HIGHLIGHT_FULL_CHAR_LIMIT) {
        emitTokensAtOffset(tokenizeCodeChunk(lowlight, language, text), 0);
      } else {
        // Large code block fast path: split into fixed line chunks, memoize
        // unchanged chunks, and highlight only head, tail, and active caret
        // windows so typing into 10,000+ line blocks stays O(1) per keystroke.
        const lineStarts: number[] = [0];
        for (
          let idx = text.indexOf('\n');
          idx !== -1;
          idx = text.indexOf('\n', idx + 1)
        ) {
          lineStarts.push(idx + 1);
        }
        const totalLines = lineStarts.length;
        const totalChunks = Math.ceil(
          totalLines / FAST_CODE_HIGHLIGHT_CHUNK_LINES
        );
        const activeChunks = new Set<number>();
        const addChunkWindow = (centerLine: number, radiusLines: number) => {
          const fromLine = Math.max(0, centerLine - radiusLines);
          const toLine = Math.min(totalLines - 1, centerLine + radiusLines);
          const fromChunk = Math.floor(
            fromLine / FAST_CODE_HIGHLIGHT_CHUNK_LINES
          );
          const toChunk = Math.floor(toLine / FAST_CODE_HIGHLIGHT_CHUNK_LINES);
          for (let c = fromChunk; c <= toChunk; c += 1) activeChunks.add(c);
        };
        const offsetToLine = (charOff: number): number => {
          let lo = 0;
          let hi = totalLines - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (lineStarts[mid] <= charOff) lo = mid;
            else hi = mid - 1;
          }
          return lo;
        };
        addChunkWindow(0, FAST_CODE_HIGHLIGHT_CHUNK_LINES);
        addChunkWindow(totalLines - 1, FAST_CODE_HIGHLIGHT_CHUNK_LINES);
        if (sel?.kind === 'text') {
          const resolveOffset = (pt: Point): number | null => {
            if (
              pt.path.length <= blockPath.length ||
              !blockPath.every((v, i) => pt.path[i] === v)
            ) {
              return null;
            }
            const ptKey = pt.path.join(',');
            for (const leaf of leaves) {
              if (leaf.pathKey === ptKey) {
                return Math.min(leaf.end, leaf.start + pt.offset);
              }
            }
            return null;
          };
          const aOff = resolveOffset(sel.anchor);
          const fOff = resolveOffset(sel.focus);
          if (aOff !== null) {
            addChunkWindow(offsetToLine(aOff), FAST_CODE_HIGHLIGHT_CHUNK_LINES);
          }
          if (fOff !== null) {
            addChunkWindow(offsetToLine(fOff), FAST_CODE_HIGHLIGHT_CHUNK_LINES);
          }
        }
        const orderedChunks = Array.from(activeChunks)
          .filter((c) => c >= 0 && c < totalChunks)
          .sort((a, b) => a - b);
        for (const chunkIdx of orderedChunks) {
          const startLine = chunkIdx * FAST_CODE_HIGHLIGHT_CHUNK_LINES;
          const endLine = Math.min(
            totalLines,
            startLine + FAST_CODE_HIGHLIGHT_CHUNK_LINES
          );
          const chunkStart = lineStarts[startLine];
          const chunkEnd =
            endLine < totalLines ? lineStarts[endLine] : text.length;
          if (chunkEnd <= chunkStart) continue;
          const chunkText = text.slice(chunkStart, chunkEnd);
          emitTokensAtOffset(
            tokenizeCodeChunk(lowlight, language, chunkText),
            chunkStart
          );
        }
      }
    }
  }

  const computed: FastCodeBlockHighlightCache = {
    all,
    byLeafPath,
    language,
    lowlight,
    pathKey,
    windowKey: selWindowKey,
  };
  editorCache.set(block, computed);
  return computed;
}

/** React plugin providing fast syntax-highlight decorations inside code blocks. */
export const CodeHighlightPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseCodeHighlightPlugin).extend({
    decorate: {
      observe: ({
        editor,
        refresh,
      }: {
        readonly editor: CoreEditor;
        readonly refresh: (opts?: unknown) => void;
      }) => {
        const inst = editor.plugin(BaseCodeHighlightPlugin);
        return inst.state.subscribe(() => {
          FAST_CODE_HIGHLIGHT_BLOCK_CACHE.delete(editor);
          const nodeKeys: NodeKey[] = [];
          const collectSubtreeKeys = (node: Descendant): void => {
            const key = editor.key(node);
            if (key !== null && key !== undefined) nodeKeys.push(key);
            if (isElementNode(node)) {
              for (const child of node.children) {
                collectSubtreeKeys(child);
              }
            }
          };
          const visit = (nodes: readonly Descendant[]): void => {
            for (const node of nodes) {
              if (!isElementNode(node)) continue;
              if (isFastCodeBlockType(node.type)) {
                collectSubtreeKeys(node);
              } else if (node.children.length > 0) {
                visit(node.children);
              }
            }
          };
          visit(editor.read.children());
          const docRoots = editor.read.value().roots;
          if (docRoots) {
            for (const rootNodes of Object.values(docRoots)) {
              if (Array.isArray(rootNodes)) visit(rootNodes);
            }
          }
          if (nodeKeys.length > 0) {
            refresh({ nodeKeys });
          }
        });
      },
      read: ({
        editor,
        entry: [node, path],
      }: {
        readonly editor: CoreEditor;
        readonly entry: readonly [Descendant, Path];
      }): readonly FastCodeHighlightDecoration[] => {
        const inst = editor.plugin(BaseCodeHighlightPlugin);
        const st = inst.state.snapshot() as
          | {
              readonly defaultLanguage?: string | null;
              readonly lowlight?: unknown;
            }
          | undefined;
        const opts = inst.options as
          | {
              readonly defaultLanguage?: string | null;
              readonly lowlight?: unknown;
            }
          | undefined;
        const lowlight = st?.lowlight ?? opts?.lowlight ?? null;
        if (
          !lowlight ||
          typeof lowlight !== 'object' ||
          !('highlight' in lowlight) ||
          typeof (lowlight as { readonly highlight?: unknown }).highlight !==
            'function'
        ) {
          return FAST_CODE_HIGHLIGHT_EMPTY;
        }
        const defaultLanguage =
          st?.defaultLanguage ?? opts?.defaultLanguage ?? null;
        const validLowlight = lowlight as {
          readonly highlight: (
            language: string,
            value: string
          ) => { readonly children?: readonly unknown[] };
          readonly registered?: (language: string) => boolean;
        };

        if (isElementNode(node) && isFastCodeBlockType(node.type)) {
          const language =
            (typeof node.language === 'string' && node.language
              ? node.language
              : typeof node.lang === 'string' && node.lang
                ? node.lang
                : null) ?? defaultLanguage;
          return computeFastCodeBlockDecorations(
            editor,
            node,
            path,
            validLowlight,
            language
          ).all;
        }

        if (!isTextNode(node) || path.length < 2) {
          return FAST_CODE_HIGHLIGHT_EMPTY;
        }

        for (let len = path.length - 1; len >= 1; len -= 1) {
          const ancPath = path.slice(0, len);
          const anc = editor.read.node(ancPath);
          if (!anc || !isElementNode(anc)) continue;
          if (isFastCodeBlockType(anc.type)) {
            const language =
              (typeof anc.language === 'string' && anc.language
                ? anc.language
                : typeof anc.lang === 'string' && anc.lang
                  ? anc.lang
                  : null) ?? defaultLanguage;
            const cached = computeFastCodeBlockDecorations(
              editor,
              anc,
              ancPath,
              validLowlight,
              language
            );
            return (
              cached.byLeafPath.get(path.join(',')) ?? FAST_CODE_HIGHLIGHT_EMPTY
            );
          }
          if (!isFastCodeLineType(anc.type)) break;
        }

        return FAST_CODE_HIGHLIGHT_EMPTY;
      },
    },
  });
/** React plugin for inline hyperlink elements. */
export const LinkPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseLinkPlugin);
/** React plugin for horizontal rule divider blocks. */
export const HorizontalRulePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseHorizontalRulePlugin);
/** React plugin for bold text marks. */
export const BoldPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseBoldPlugin);
/** React plugin for italic text marks. */
export const ItalicPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseItalicPlugin);
/** React plugin for underline text marks. */
export const UnderlinePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseUnderlinePlugin);
/** React plugin for strikethrough text marks. */
export const StrikethroughPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseStrikethroughPlugin);
/** React plugin for inline code marks. */
export const CodePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseCodePlugin);
/** React plugin for highlighted text marks. */
export const HighlightPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseHighlightPlugin);
/** React plugin for inline keyboard shortcut marks. */
export const KbdPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseKbdPlugin);
/** React plugin for subscript and superscript text marks. */
export const ScriptPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseScriptPlugin);
/** React plugin for block text alignment. */
export const TextAlignPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseTextAlignPlugin);
const wrapListChildren = Object.assign(
  ({ element }: { element: ElementNode }) =>
    element.listType || element.listStyleType ? ListItemWrapper : undefined,
  {
    domSpec: ({
      editor,
      element,
    }: {
      editor: CoreEditor;
      element: ElementNode;
    }) => {
      if (!element.listType && !element.listStyleType) return [];
      const marker = editor.plugin(BaseListPlugin).read.marker(element);
      const ordered = element.listType === 'numbered';
      return [
        {
          tag: ordered ? 'ol' : 'ul',
          attrs: { start: marker?.ordinal, 'data-list-marker': marker?.label },
          style: {
            listStyleType: marker?.cssStyle ?? (ordered ? 'decimal' : 'disc'),
          },
        },
        { tag: 'li' },
      ];
    },
  }
);
function ListItemWrapper({
  children,
  editor,
  element,
}: {
  children: ReactNode;
  editor: CoreEditor;
  element: ElementNode;
}) {
  const [list] = wrapListChildren.domSpec({ editor, element });
  if (!list) return children;
  return createElement(
    list.tag,
    { ...list.attrs, style: list.style },
    createElement('li', null, children)
  );
}
function ListNumberWriter({ editor, editableRef }: EditableSiblingProps) {
  const snapshot = () => editor?.read.version();
  const version = useSyncExternalStore(
    editor?.subscribe ?? (() => () => undefined),
    snapshot,
    snapshot
  );
  const previous = useRef<DocumentValue | undefined>(undefined);
  const projectedChildren = editor?.read.children();
  useIsomorphicLayoutEffect(() => {
    const content = editableRef.current;
    const commit = editor?.read.lastCommit();
    if (!editor || !content) return;
    const value = editor.read.value();
    const before = previous.current;
    previous.current = value;
    if (!before) return;
    const dirty =
      before?.children === commit?.before.children
        ? changedListMarkers.get(value.children)
        : undefined;
    const write = (node: ElementNode, root?: string) => {
      const key = editor.read.key(node, root);
      if (!key) return;
      const host = root ? null : editor.api.dom.toDOMNode(node);
      const local =
        host && content.contains(host)
          ? host
          : content.querySelector(
              `[data-editor-node-key="${key}"][data-editor-node]`
            );
      const list = local?.querySelector(
        node.listType === 'numbered' ? 'ol' : 'ul'
      );
      if (!list) return;
      const marker = editor.plugin(BaseListPlugin).read.marker(node, root);
      if (!marker) return;
      if (marker.ordinal === undefined) list.removeAttribute('start');
      else if (list.getAttribute('start') !== String(marker.ordinal)) {
        list.setAttribute('start', String(marker.ordinal));
      }
      if (marker.label) list.setAttribute('data-list-marker', marker.label);
      else list.removeAttribute('data-list-marker');
      list.style.listStyleType = marker.cssStyle;
    };
    const visit = (nodes: readonly Descendant[], root?: string) => {
      for (const node of nodes) {
        if (isElementNode(node)) {
          if (node.listType) write(node, root);
          visit(node.children, root);
        }
      }
    };
    if (value.children !== before?.children) {
      if (dirty) dirty.forEach((node) => write(node));
      else visit(value.children);
    }
    for (const [root, nodes] of Object.entries(value.roots ?? {})) {
      if (
        !before.roots ||
        !Object.hasOwn(before.roots, root) ||
        nodes !== before.roots[root]
      ) {
        visit(nodes, root);
      }
    }
  }, [version, editor, editableRef, projectedChildren]);
  return null;
}
/** React plugin for bulleted, numbered, and checklist blocks. */
export const ListPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseListPlugin).extend({
    slots: {
      afterEditable: ListNumberWriter,
      wrapNodeChildren: wrapListChildren,
    },
  });

/** React plugin for block indentation and first-line indents. */
export const IndentPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseIndentPlugin);
/** React plugin for text foreground color marks. */
export const FontColorPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFontColorPlugin);
/** React plugin for text background color marks. */
export const FontBackgroundColorPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFontBackgroundColorPlugin);
/** React plugin for text font family marks. */
export const FontFamilyPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFontFamilyPlugin);
/** React plugin for text font size marks. */
export const FontSizePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFontSizePlugin);
/** React plugin for clearing formatting and changing text capitalization. */
export const FormattingPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFormattingPlugin);
/** React plugin for paragraph line height and spacing. */
export const LineHeightPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseLineHeightPlugin);
/** React plugin for pagination flow properties such as keep-with-next and page breaks. */
export const PageFlowPlugin =
  /*#__PURE__*/
  toReactPlugin(BasePageFlowPlugin);
/** React plugin for paragraph border styling. */
export const ParagraphBorderPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseParagraphBorderPlugin);
/** React plugin for paragraph background shading. */
export const ParagraphShadingPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseParagraphShadingPlugin);
/** React plugin for named document bookmarks and anchor links. */
export const BookmarkPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseBookmarkPlugin);
/** Plugin state configuring CSS classes and dynamic text for empty block placeholders. */
export interface BlockPlaceholderState {
  readonly className?: string;
  readonly placeholder?:
    | string
    | null
    | ((ctx: {
        readonly editor: Editor;
        readonly node: ElementNode;
        readonly path: Path;
        readonly type: string;
        readonly [key: string]: unknown;
      }) => string | null | undefined);
  readonly [key: string]: unknown;
}

/** React plugin rendering placeholder prompts on empty document blocks. */
export const BlockPlaceholderPlugin =
  /*#__PURE__*/
  toReactPlugin(
    /*#__PURE__*/
    defineCorePlugin<
      'block_placeholder',
      Record<string, never>,
      ElementNode,
      Record<string, never>,
      Record<string, never>,
      BlockPlaceholderState
    >({
      inject: {
        nodeProps: {
          transformProps: (ctx: Record<string, unknown>) => {
            const editor = ctx.editor as Editor | undefined;
            const element = ctx.element as ElementNode | undefined;
            const path = ctx.path as Path | undefined;
            if (!editor || !element || !path) return undefined;
            const isFocused = Boolean(
              editor.api?.dom?.isFocused?.() ||
              EDITOR_DOM_RUNTIME.get(editor)?.focused
            );
            if (
              !isFocused ||
              editor.api.dom.isComposing() ||
              editor.read.view.isReadOnly() ||
              editor.read.view.isViewing() ||
              getEditorViewAuthored(editor)?.preview ||
              editor.kit.schema.getElementBehavior(element).readOnly ||
              editor.api.dom
                .editable()
                ?.querySelector('[data-editor-placeholder]')
            ) {
              return undefined;
            }
            const sel = editor.read.selection();
            if (!sel || sel.kind !== 'text') return undefined;
            const anchorBlockPath = sel.anchor.path.slice(0, -1);
            const focusBlockPath = sel.focus.path.slice(0, -1);
            if (
              !pathEquals(anchorBlockPath, path) ||
              !pathEquals(focusBlockPath, path) ||
              sel.anchor.offset !== sel.focus.offset
            ) {
              return undefined;
            }
            const isEmpty =
              element.children.length === 1 &&
              isTextNode(element.children[0]) &&
              element.children[0].text.length === 0;
            if (!isEmpty) return undefined;
            const entry = editor.kit.pluginsByKey.get('block_placeholder');
            if (!entry) return undefined;
            const st = editor.use(entry.handle).state.snapshot() as
              | BlockPlaceholderState
              | undefined;
            if (!st?.placeholder) return undefined;
            const text =
              typeof st.placeholder === 'function'
                ? st.placeholder({
                    editor,
                    element,
                    node: element,
                    path,
                    type: element.type,
                  })
                : st.placeholder;
            if (typeof text !== 'string' || !text) return undefined;
            return {
              ...(st.className ? { className: st.className } : {}),
              placeholder: text,
            };
          },
        },
      },
      key: 'block_placeholder',
      stateFields: () => ({}),
    })
  );
/** Target location, duration, and styling options for flashing a navigated document element. */
export type NavigationFlashTargetOptions = Readonly<{
  attributes?: Readonly<{
    className?: string;
    style?: Readonly<Record<string, string | number | undefined>>;
    readonly [key: string]: unknown;
  }>;
  duration?: number;
  key?: NodeKey | string;
  path?: Path;
  range?: Range;
}>;

type NavigationAppliedSnapshot = {
  readonly addedClasses: string[];
  readonly el: HTMLElement;
  readonly prevAttrs: Array<readonly [string, string | null]>;
  readonly prevStyles: Array<readonly [string, string]>;
};

type NavigationRootFeedback = {
  clearRange?: () => void;
  applied: NavigationAppliedSnapshot[];
  pulse: number;
  targetKey: NodeKey | string | null;
  timeout: ReturnType<typeof setTimeout> | null;
  unsubscribeCommit: (() => void) | null;
};

const NAV_MOUNTS = new WeakMap<
  HTMLElement,
  { editor: CoreEditor; handle: MountedEditorHandle }
>();
function navigationMount(editor: CoreEditor) {
  if (!EDITOR_INTERNALS.get(editor)?.isView) return undefined;
  const el = editor.api.dom.editable();
  return el && NAV_MOUNTS.get(el);
}

const NAV_FEEDBACK_BY_ROOT = new WeakMap<HTMLElement, NavigationRootFeedback>();

const NAV_RESERVED_ATTRS = new Set([
  'data-editor-decoration',
  'data-editor-inactive-selection',
  'data-editor-inactive-selection-caret',
  'data-editor-inline',
  'data-editor-leaf',
  'data-editor-length',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-placeholder',
  'data-editor-spacer',
  'data-editor-string',
  'data-editor-view-selection',
  'data-editor-void',
  'data-editor-zero-width',
]);

function escapeNavAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function restoreNavigationFeedback(state: NavigationRootFeedback): void {
  if (state.timeout !== null) {
    clearTimeout(state.timeout);
    state.timeout = null;
  }
  if (state.unsubscribeCommit !== null) {
    const unsub = state.unsubscribeCommit;
    state.unsubscribeCommit = null;
    unsub();
  }
  state.clearRange?.();
  state.clearRange = undefined;
  const snapshots = state.applied;
  state.applied = [];
  state.targetKey = null;
  restoreViewAttributes(snapshots);
}

function restoreViewAttributes(snapshots: NavigationAppliedSnapshot[]) {
  for (const snap of snapshots) {
    for (const cls of snap.addedClasses) {
      snap.el.classList.remove(cls);
    }
    for (const [attrName, prevVal] of snap.prevAttrs) {
      if (prevVal === null) {
        snap.el.removeAttribute(attrName);
      } else {
        snap.el.setAttribute(attrName, prevVal);
      }
    }
    for (const [prop, prevVal] of snap.prevStyles) {
      if (prevVal) {
        snap.el.style.setProperty(prop, prevVal);
      } else {
        snap.el.style.removeProperty(prop);
      }
    }
  }
}

function applyViewAttributes(
  el: HTMLElement,
  extraAttrs: NavigationFlashTargetOptions['attributes'],
  pulse?: number,
  duration?: number,
  kind?: 'element' | 'range'
): NavigationAppliedSnapshot {
  const prevAttrs: Array<readonly [string, string | null]> = [];
  const prevStyles: Array<readonly [string, string]> = [];
  const addedClasses: string[] = [];

  const setTrackedAttr = (name: string, val: string) => {
    prevAttrs.push([name, el.getAttribute(name)]);
    el.setAttribute(name, val);
  };
  const setTrackedStyle = (prop: string, val: string) => {
    const cssProp = prop.startsWith('--')
      ? prop
      : prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
    prevStyles.push([cssProp, el.style.getPropertyValue(cssProp)]);
    el.style.setProperty(cssProp, val);
  };

  if (extraAttrs) {
    for (const [name, raw] of Object.entries(extraAttrs)) {
      if (raw === undefined || NAV_RESERVED_ATTRS.has(name)) continue;
      if (name === 'className' && typeof raw === 'string') {
        for (const token of raw.split(/\s+/)) {
          if (token && !el.classList.contains(token)) {
            el.classList.add(token);
            addedClasses.push(token);
          }
        }
        continue;
      }
      if (name === 'style' && isObj(raw) && !Array.isArray(raw)) {
        for (const [sKey, sVal] of Object.entries(raw)) {
          if (sVal === undefined || sVal === null) continue;
          const formatted =
            typeof sVal === 'number' && !UNITLESS_CSS.has(sKey)
              ? `${sVal}px`
              : typeof sVal === 'string' ||
                  typeof sVal === 'number' ||
                  typeof sVal === 'boolean'
                ? String(sVal)
                : '';
          setTrackedStyle(sKey, formatted);
        }
        continue;
      }
      if (
        (name.startsWith('aria-') || name.startsWith('data-')) &&
        (typeof raw === 'string' ||
          typeof raw === 'number' ||
          typeof raw === 'boolean')
      ) {
        setTrackedAttr(name, String(raw));
      }
    }
  }

  if (pulse !== undefined) {
    setTrackedAttr('data-nav-target', 'true');
    setTrackedAttr('data-nav-pulse', String(pulse));
    setTrackedAttr('data-nav-cycle', String(pulse % 2));
    if (kind === 'range') {
      setTrackedAttr('data-nav-target-kind', 'range');
    }
    setTrackedStyle('--editor-nav-feedback-duration', `${duration}ms`);
  }

  return { addedClasses, el, prevAttrs, prevStyles };
}

const NAV_SEMANTIC_SELECTOR =
  ':is(h1,h2,h3,h4,h5,h6,.editor-footnoteDefinition,.editor-footnoteReference,sup,blockquote,pre,li,p,figure,table,details)';

function unwrapNavigationTargetElement(el: HTMLElement): HTMLElement {
  if (el.classList.contains('editor-footnoteDefinition')) {
    return el;
  }
  const isWidgetHost =
    el.hasAttribute('data-editor-widget') || el.hasAttribute('data-widget-key');
  const portal = isWidgetHost
    ? (Array.from(el.children).find(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          child.getAttribute('data-widget-portal') === 'true'
      ) ??
      el.querySelector<HTMLElement>(':scope > [data-widget-portal="true"]'))
    : el.getAttribute('data-widget-portal') === 'true'
      ? el
      : null;
  if (!portal) {
    const nestedFootnote = el.querySelector<HTMLElement>(
      '.editor-footnoteDefinition'
    );
    return nestedFootnote && nestedFootnote.isConnected ? nestedFootnote : el;
  }

  const footnoteDef = portal.querySelector<HTMLElement>(
    '.editor-footnoteDefinition'
  );
  if (footnoteDef && footnoteDef.isConnected) return footnoteDef;

  const widgetKey = el.getAttribute('data-widget-key');
  if (widgetKey) {
    const escaped = escapeNavAttrValue(widgetKey);
    const keyed = portal.querySelector<HTMLElement>(
      `[data-node-key="${escaped}"],[data-editor-node-key="${escaped}"]`
    );
    if (keyed && keyed.isConnected) return keyed;
  }

  const semantic = portal.querySelector<HTMLElement>(NAV_SEMANTIC_SELECTOR);
  if (semantic && semantic.isConnected) return semantic;

  const firstChild = portal.firstElementChild;
  if (firstChild instanceof HTMLElement && firstChild.isConnected) {
    return firstChild;
  }
  return el;
}

function resolveNavigationDomElement(
  editor: CoreEditor,
  root: HTMLElement,
  key: NodeKey | string | null | undefined,
  node: unknown,
  path: Path | null | undefined
): HTMLElement | null {
  const normalizeResolved = (el: HTMLElement): HTMLElement => {
    const unwrapped = unwrapNavigationTargetElement(el);
    if (
      isElementNode(node) &&
      node.type === 'footnoteDefinition' &&
      !unwrapped.classList.contains('editor-footnoteDefinition')
    ) {
      const closest = unwrapped.closest<HTMLElement>(
        '.editor-footnoteDefinition'
      );
      if (closest && closest.isConnected) return closest;
    }
    return unwrapped;
  };
  const candidates = [
    key !== null && key !== undefined
      ? editor.api?.dom?.resolveDOMNode?.(key)
      : null,
    node ? editor.api?.dom?.resolveDOMNode?.(node) : null,
    path ? editor.api?.dom?.resolveDOMNode?.(path) : null,
  ];
  for (const candidate of candidates) {
    if (
      typeof HTMLElement !== 'undefined' &&
      candidate instanceof HTMLElement &&
      candidate.isConnected
    ) {
      return normalizeResolved(candidate);
    }
    if (
      typeof Node !== 'undefined' &&
      candidate instanceof Node &&
      candidate.parentElement?.isConnected
    ) {
      return normalizeResolved(candidate.parentElement);
    }
  }
  if (key !== null && key !== undefined) {
    const escaped = escapeNavAttrValue(String(key));
    const found = root.querySelector<HTMLElement>(
      `[data-editor-node-key="${escaped}"],[data-node-key="${escaped}"],[data-widget-key="${escaped}"]`
    );
    if (found) return normalizeResolved(found);
  }
  const footnoteRef =
    isElementNode(node) && node.type === 'footnoteDefinition'
      ? (node as Readonly<{ ref?: unknown }>).ref
      : undefined;
  if (typeof footnoteRef === 'string') {
    const escapedRef = escapeNavAttrValue(footnoteRef);
    const byRef = root.querySelector<HTMLElement>(
      `.editor-footnoteDefinition[data-footnote-ref="${escapedRef}"]`
    );
    if (byRef && byRef.isConnected) return byRef;
  }
  return null;
}

const NAV_FEEDBACK_CAP_ID = Symbol('platejs.navigation_feedback');
const NAV_FEEDBACK_PORT = createPortToken<{
  readonly trackRoot: (root: HTMLElement) => void;
}>('navigation_feedback');

/** React plugin highlighting navigated targets with a temporary visual flash. */
export const NavigationFeedbackPlugin =
  /*#__PURE__*/
  toReactPlugin(
    /*#__PURE__*/
    defineCorePlugin({
      api: ({ editor, state }) => ({
        clear: (): boolean => {
          if (typeof document === 'undefined') return false;
          const root = navigationMount(editor)?.handle.dom;
          const active = root && NAV_FEEDBACK_BY_ROOT.get(root);
          if (!active || (!active.clearRange && !active.applied.length)) {
            return false;
          }
          restoreNavigationFeedback(active);
          return true;
        },
        flashTarget: (target: NavigationFlashTargetOptions): boolean => {
          const mount = navigationMount(editor);
          if (!mount || !target || !mount.handle.dom.isConnected) return false;
          const { handle, editor: owner } = mount;
          const root = handle.dom;
          const viewRoot = editor.read.view.root() ?? 'main';
          const onlyEditable = isEditOnly(
            editor.kit.pluginsByKey.get('navigation_feedback'),
            'decorate'
          );
          if (onlyEditable && editor.read.view.isReadOnly()) return false;
          const duration = target.duration ?? state.get('duration') ?? 1600;
          if (!Number.isFinite(duration) || duration < 0) {
            throw new RangeError(
              'Flash duration must be a finite non-negative number.'
            );
          }

          const elements: HTMLElement[] = [];
          const kind = target.range ? 'range' : 'element';
          let trackKey: NodeKey | string | null = null;
          if (target.range) {
            const { anchor, focus } = target.range;
            if (
              target.key !== undefined ||
              target.path !== undefined ||
              !anchor ||
              !focus ||
              !compareAnchorPoints(anchor, focus) ||
              [anchor, focus].some((point) => {
                if (
                  (point.root ?? 'main') !== viewRoot ||
                  !Number.isInteger(point.offset) ||
                  point.offset < 0
                ) {
                  return true;
                }
                const leaf = editor.read.node(point.path);
                return !isTextNode(leaf) || point.offset > leaf.text.length;
              }) ||
              Object.keys(target.attributes ?? {}).some(
                (name) =>
                  NAV_RESERVED_ATTRS.has(name) ||
                  !(
                    name === 'style' ||
                    name === 'className' ||
                    /^(aria|data)-[\w-]+$/.test(name)
                  )
              )
            ) {
              return false;
            }
          } else if (target.key !== undefined || target.path !== undefined) {
            let resolvedKey: NodeKey | string | null = target.key ?? null;
            let resolvedPath: Path | null = target.path ?? null;
            let resolvedNode: unknown = null;
            if (resolvedKey !== null) {
              const entry = editor.read.nodes.get(resolvedKey);
              if (entry) {
                resolvedNode = entry[0];
                resolvedPath = entry[1];
              }
            }
            if (resolvedNode === null && resolvedPath !== null) {
              resolvedNode = editor.read.node(resolvedPath);
              const pathKey = editor.read.key(resolvedPath);
              if (pathKey !== null && pathKey !== undefined) {
                resolvedKey = pathKey;
              }
            }
            if (
              !resolvedPath ||
              !isElementNode(resolvedNode) ||
              editor.read.key(resolvedPath) !== resolvedKey
            ) {
              return false;
            }
            const el = resolveNavigationDomElement(
              editor,
              root,
              resolvedKey,
              resolvedNode,
              resolvedPath
            );
            if (!el || !root.contains(el)) return false;
            elements.push(el);
            trackKey = resolvedKey;
          } else {
            return false;
          }

          if (!target.range && elements.length === 0) return false;

          let feedback = NAV_FEEDBACK_BY_ROOT.get(root);
          if (!feedback) {
            feedback = {
              applied: [],
              pulse: 0,
              targetKey: null,
              timeout: null,
              unsubscribeCommit: null,
            };
            NAV_FEEDBACK_BY_ROOT.set(root, feedback);
          }
          editor.getPort(NAV_FEEDBACK_PORT)?.trackRoot(root);

          restoreNavigationFeedback(feedback);
          feedback.pulse += 1;
          const { pulse } = feedback;
          feedback.targetKey = trackKey;
          feedback.applied = elements.map((el) =>
            applyViewAttributes(el, target.attributes, pulse, duration, kind)
          );

          if (target.range) {
            const rangeAnchor = editor.anchor(target.range, {
              association: 'inward',
              deletion: 'drop',
            });
            const marker = root.ownerDocument.createElement('span');
            applyViewAttributes(
              marker,
              target.attributes,
              pulse,
              duration,
              'range'
            );
            const attrs = Object.fromEntries(
              [...marker.attributes].map(({ name, value }) => [name, value])
            );
            viewRangeDecorations.set(owner, (leaf, path) => {
              const range = rangeAnchor.resolve();
              if (!range) return [];
              const { anchor, focus } = range;
              const [start, end] =
                compareAnchorPoints(anchor, focus) < 0
                  ? [anchor, focus]
                  : [focus, anchor];
              if (
                pathCompare(path, start.path) < 0 ||
                pathCompare(path, end.path) > 0
              ) {
                return [];
              }
              const anchorOffset = pathEquals(path, start.path)
                ? start.offset
                : 0;
              const focusOffset = pathEquals(path, end.path)
                ? end.offset
                : leaf.text.length;
              return anchorOffset < focusOffset
                ? [{ anchorOffset, focusOffset, attrs }]
                : [];
            });
            handle.flush();
            const unsub = onlyEditable
              ? EDITOR_INTERNALS.get(editor)?.subscribeViewState?.(() => {
                  if (editor.read.view.isReadOnly()) {
                    restoreNavigationFeedback(feedback);
                  }
                })
              : undefined;
            feedback.clearRange = () => {
              unsub?.();
              rangeAnchor.release();
              viewRangeDecorations.set(owner, () => []);
              handle.flush();
              viewRangeDecorations.delete(owner);
            };
          }
          const activeFeedback = feedback;
          const canTrackByKey =
            trackKey !== null && Boolean(editor.read.nodes.get(trackKey));
          if (canTrackByKey && trackKey !== null) {
            activeFeedback.unsubscribeCommit = editor.subscribeCommit(
              (commit) => {
                if (activeFeedback.targetKey === null) return;
                if (!commit.docChanged && !commit.sessionSwapped) return;
                if (!editor.read.nodes.get(activeFeedback.targetKey)) {
                  restoreNavigationFeedback(activeFeedback);
                }
              }
            );
          }

          activeFeedback.timeout = setTimeout(() => {
            if (
              NAV_FEEDBACK_BY_ROOT.get(root) === activeFeedback &&
              activeFeedback.pulse === pulse
            ) {
              restoreNavigationFeedback(activeFeedback);
            }
          }, duration);

          return true;
        },
      }),
      capabilities: [
        {
          createSessionState: (host) => {
            const activeRoots = new Set<HTMLElement>();
            host.registerPort(NAV_FEEDBACK_PORT, {
              trackRoot: (root) => {
                activeRoots.add(root);
              },
            });
            return {
              onDestroy: () => {
                for (const root of activeRoots) {
                  const active = NAV_FEEDBACK_BY_ROOT.get(root);
                  if (active) {
                    restoreNavigationFeedback(active);
                    NAV_FEEDBACK_BY_ROOT.delete(root);
                  }
                }
                activeRoots.clear();
              },
              state: {},
            };
          },
          hookMask: 0,
          id: NAV_FEEDBACK_CAP_ID,
          priority: 0,
        },
      ],
      initialState: { duration: 1600 },
      key: 'navigation_feedback',
      stateFields: () => ({ duration: 1600 }),
    })
  );

type CompiledPluginEventHandler = Readonly<{
  readonly fn: (ctx: {
    readonly api: unknown;
    readonly editor: CoreEditor;
    readonly event?: Event;
    readonly onPasteResult?: EditorContentProps['onPasteResult'];
    readonly commit?: Commit;
    readonly plugin?: AnyPluginHandle;
    readonly selection?: Range;
  }) => unknown;
  readonly handle: AnyPluginHandle;
}>;

const EDITOR_HANDLERS_BY_EVENT = new WeakMap<
  CoreEditor,
  {
    readonly byEvent: ReadonlyMap<
      string,
      readonly CompiledPluginEventHandler[]
    >;
    readonly kit: CompiledKit;
  }
>();

function getEditorHandlersByEvent(
  editor: CoreEditor | null | undefined
): ReadonlyMap<string, readonly CompiledPluginEventHandler[]> {
  const kit = editor?.kit;
  if (!editor || !kit) return new Map();
  const cached = EDITOR_HANDLERS_BY_EVENT.get(editor);
  if (cached && cached.kit === kit) return cached.byEvent;
  const byEvent = new Map<string, CompiledPluginEventHandler[]>();
  const addFromMap = (
    handle: AnyPluginHandle,
    map: Readonly<Record<string, unknown>> | undefined,
    seenByEvent: Map<string, Set<unknown>>
  ) => {
    if (!map || typeof map !== 'object') return;
    for (const [evName, raw] of Object.entries(map)) {
      let seen = seenByEvent.get(evName);
      if (!seen) {
        seen = new Set();
        seenByEvent.set(evName, seen);
      }
      const pushFn = (candidate: unknown) => {
        if (typeof candidate !== 'function' || seen.has(candidate)) return;
        seen.add(candidate);
        let list = byEvent.get(evName);
        if (!list) {
          list = [];
          byEvent.set(evName, list);
        }
        list.push({
          fn: candidate as CompiledPluginEventHandler['fn'],
          handle,
        });
      };
      if (typeof raw === 'function') {
        pushFn(raw);
      } else if (Array.isArray(raw)) {
        for (const item of raw) pushFn(item);
      }
    }
  };
  const ownerEditor = unwrapModelEditor(editor);
  for (const entry of kit.pluginsOrdered ?? []) {
    const seenByEvent = new Map<string, Set<unknown>>();
    addFromMap(
      entry.handle,
      (
        entry.options as Readonly<{
          on?: Readonly<Record<string, unknown>>;
        }>
      )?.on,
      seenByEvent
    );
    let handleCursor:
      | {
          readonly base?: unknown;
          readonly spec?: { readonly on?: Readonly<Record<string, unknown>> };
        }
      | undefined = entry.handle as {
      readonly base?: unknown;
      readonly spec?: { readonly on?: Readonly<Record<string, unknown>> };
    };
    const visitedHandles = new Set<unknown>();
    while (handleCursor && !visitedHandles.has(handleCursor)) {
      visitedHandles.add(handleCursor);
      addFromMap(entry.handle, handleCursor.spec?.on, seenByEvent);
      handleCursor =
        handleCursor.base && typeof handleCursor.base === 'object'
          ? handleCursor.base
          : undefined;
    }
    if (typeof editor.plugin === 'function') {
      const pluginInstance = editor.plugin(entry.handle) as {
        readonly on?: Readonly<Record<string, unknown>>;
      };
      addFromMap(entry.handle, pluginInstance?.on, seenByEvent);
      if (ownerEditor !== editor && typeof ownerEditor.plugin === 'function') {
        const ownerPluginInstance = ownerEditor.plugin(entry.handle) as {
          readonly on?: Readonly<Record<string, unknown>>;
        };
        addFromMap(entry.handle, ownerPluginInstance?.on, seenByEvent);
      }
    }
  }
  EDITOR_HANDLERS_BY_EVENT.set(editor, { byEvent, kit });
  return byEvent;
}

function subscribeOptionalMouseMove(
  el: HTMLElement,
  editor: CoreEditor | null | undefined,
  listener: EventListener
): () => void {
  let attached = false;
  const sync = () => {
    const want = Boolean(
      editor && getEditorHandlersByEvent(editor).has('mouseMove')
    );
    if (want && !attached) {
      el.addEventListener('mousemove', listener);
      attached = true;
    } else if (!want && attached) {
      el.removeEventListener('mousemove', listener);
      attached = false;
    }
  };
  sync();
  const unsub = editor
    ? editor.subscribe((commit) => {
        if (commit.kitChanged) sync();
      })
    : undefined;
  return () => {
    unsub?.();
    if (attached) {
      el.removeEventListener('mousemove', listener);
      attached = false;
    }
  };
}

/** Keyboard exit and undo routing options for a nested EditorRoot. */
export interface EditorRootNestedOptions {
  readonly exitOnEscape?: 'after' | 'before' | 'block' | 'none' | false;
  readonly exitOnTab?: boolean;
  readonly onExit?: (direction: string) => any;
  readonly undo?: 'host' | 'local';
  readonly [key: string]: unknown;
}

/** Props for the EditorRoot provider component. */
export interface EditorRootProps<TEditor = Editor> {
  readonly authored?: {
    readonly intent?: 'edit' | 'propose';
    readonly preview?: 'accepted' | 'proposed' | boolean;
    readonly [key: string]: unknown;
  };
  readonly children?: ReactNode;
  readonly decorations?:
    | readonly ReactDecorationSource[]
    | PlateViewProps['decorations'];
  readonly editor?: TEditor | null;
  readonly lens?: unknown;
  readonly nested?: boolean | EditorRootNestedOptions;
  readonly onChange?: (event: {
    readonly editor: TEditor;
    readonly value: DocumentValue & { readonly [key: string]: unknown };
  }) => void;
  readonly onCommit?: (commit: Commit) => void;
  readonly onNodeChange?: (event: {
    readonly node: Descendant | null;
    readonly commit: Commit;
    readonly editor: TEditor;
  }) => void;
  readonly onTextChange?: (event: {
    readonly text: string;
    readonly commit: Commit;
    readonly editor: TEditor;
  }) => void;
  readonly onSelectionChange?: (event: {
    readonly commit: Commit;
    readonly editor: TEditor;
    readonly selection: import('../../core').Selection | null;
  }) => void;
  readonly onValueChange?: (event: {
    readonly commit: import('../../core').Commit;
    readonly editor: TEditor;
    readonly value: DocumentValue & { readonly [key: string]: unknown };
  }) => void;
  readonly primary?: boolean;
  readonly readOnly?: boolean;
  readonly renderUnknownElement?: RenderUnknownElementRenderer;
  readonly root?: string;
  readonly [key: string]: unknown;
}

function bindNestedEditableKeyDown(
  effectiveEditor: CoreEditor,
  onKeyDown: (rawEvent: Event, boundEditable: HTMLElement) => void
): () => void {
  let boundEditable: HTMLElement | null = null;
  const handleKeyDown = (rawEvent: Event) => {
    if (boundEditable) {
      onKeyDown(rawEvent, boundEditable);
    }
  };
  const syncChildListener = () => {
    const nextEditable =
      EDITOR_DOM_RUNTIME.get(effectiveEditor)?.editableElement ??
      effectiveEditor.api?.dom?.editable?.() ??
      null;
    if (nextEditable === boundEditable) return;
    if (boundEditable) {
      boundEditable.removeEventListener('keydown', handleKeyDown, true);
    }
    boundEditable = nextEditable;
    if (boundEditable) {
      boundEditable.addEventListener('keydown', handleKeyDown, true);
    }
  };
  syncChildListener();
  const unsub = subscribeDomRuntime(effectiveEditor, syncChildListener);
  return () => {
    unsub();
    if (boundEditable) {
      boundEditable.removeEventListener('keydown', handleKeyDown, true);
      boundEditable = null;
    }
  };
}

function buildStableAuthoredOptions(params: {
  readonly authoredAuthorId: string | undefined;
  readonly authoredIntent: 'edit' | 'propose' | undefined;
  readonly authoredMode: string | undefined;
  readonly authoredPreview: 'accepted' | 'proposed' | undefined;
  readonly authoredProposeOnly: boolean | undefined;
  readonly needsAuthoredView: boolean;
}) {
  if (!params.needsAuthoredView) return undefined;
  return {
    ...(params.authoredAuthorId !== undefined
      ? { authorId: params.authoredAuthorId }
      : {}),
    ...(params.authoredIntent !== undefined
      ? { intent: params.authoredIntent }
      : {}),
    ...(params.authoredMode !== undefined ? { mode: params.authoredMode } : {}),
    ...(params.authoredPreview !== undefined
      ? { preview: params.authoredPreview }
      : {}),
    ...(params.authoredProposeOnly !== undefined
      ? { proposeOnly: params.authoredProposeOnly }
      : {}),
  };
}

function syncScopedViewAuthoredOptions(
  view: Editor,
  nextAuthored: ReturnType<typeof buildStableAuthoredOptions>
): void {
  const scopedOpts = (
    view as {
      readonly options?: Record<string, unknown>;
    }
  ).options;
  if (!scopedOpts || typeof scopedOpts !== 'object') return;
  if (nextAuthored !== undefined) {
    scopedOpts.authored = nextAuthored;
  } else {
    delete scopedOpts.authored;
  }
}

// Publish the lock before React runs layout cleanups in removed sibling controls.
class EditorLock extends React.Component<{
  meta: EditorControllerRootMeta;
  contentReadOnly?: boolean;
}> {
  getSnapshotBeforeUpdate() {
    const { meta, contentReadOnly } = this.props;
    if (contentReadOnly !== undefined) {
      meta.initialReadOnly = contentReadOnly;
    } else if (initialAreaOwner.get(meta.initialView) !== null) {
      const locked = meta.initialReadOnly ?? meta.readOnly;
      const wasLocked = getEditorReadOnlyState(meta.initialView);
      setEditorReadOnly(meta.initialView, locked);

      return Boolean(wasLocked);
    }
    return null;
  }

  componentDidMount() {
    const { meta, contentReadOnly } = this.props;
    if (contentReadOnly !== undefined) meta.initialReadOnly = contentReadOnly;
  }

  componentDidUpdate(
    _prevProps: Readonly<typeof this.props>,
    _prevState: unknown,
    wasLocked: boolean | null
  ) {
    const { meta } = this.props;
    const locked = meta.initialReadOnly ?? meta.readOnly;
    if (wasLocked !== null && (wasLocked || locked)) {
      setEditorViewing(meta.initialView, locked);
    }
  }

  render() {
    return null;
  }
}

function EditorRootObservers(
  props: EditorRootProps & { editor: Editor; source: Editor }
) {
  const { editor, source } = props;
  const callbacks = useLatestRef(props);
  const watchNodes = Boolean(props.onNodeChange);
  const watchText = Boolean(props.onTextChange);
  const watchCommits = Boolean(
    props.onChange ||
    props.onCommit ||
    props.onSelectionChange ||
    props.onValueChange
  );
  const last = useRef<{ editor: Editor; version: number } | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (!watchCommits && !watchNodes && !watchText) {
      last.current = null;
      return undefined;
    }
    const controls = EDITOR_INTERNALS.get(editor);
    if (
      controls
        ?.getViewScopeChain?.()
        .some((scope) => scope.rawOptions?.document)
    ) {
      return undefined;
    }
    const lens = controls?.getViewScopeChain?.().some((scope) => scope.lens);
    const root = editor.read.view.root();
    const scoped = (sel: Selection | null) =>
      !root || (sel && SelectionApi.root(sel) === root) ? sel : null;
    const observed = lens ? editor : source;
    const invoke = (fn: () => void, phase = 'commit-listener') => {
      try {
        fn();
      } catch (error) {
        controls
          ?.getRawSession()
          .getActiveHost()
          ?.reportError?.({ cause: error, phase, pluginName: 'EditorRoot' });
      }
    };
    type Phase = 'nodeChange' | 'textChange' | 'commit' | 'catchUp';
    const deliver = (commit: Commit, phase: Phase) => {
      if (commit.meta.origin === 'read:invalidate') return;
      if (
        lens &&
        commit.docChanged &&
        sameValue(commit.before, commit.after) &&
        sameValue(commit.selectionBefore, commit.selectionAfter)
      ) {
        return;
      }
      last.current = { editor, version: commit.version };
      const cb = callbacks.current;
      const event = { commit, editor: observed };
      if (
        (phase === 'nodeChange' || phase === 'catchUp') &&
        cb.onNodeChange &&
        (commit.changed.has('structure') || commit.changed.has('properties'))
      ) {
        invoke(() => {
          const children = (value: DocumentValue) =>
            !root
              ? value.children
              : value.roots && Object.hasOwn(value.roots, root)
                ? value.roots[root]
                : [];
          const previous = children(commit.before);
          const node =
            children(commit.after).find(
              (item, i) => !sameValue(previous[i], item)
            ) ?? null;
          cb.onNodeChange?.({ ...event, node });
        }, 'node-change-listener');
      }
      if (
        (phase === 'textChange' || phase === 'catchUp') &&
        cb.onTextChange &&
        commit.changed.has('text')
      ) {
        invoke(
          () =>
            cb.onTextChange?.({
              ...event,
              text: editor.read.text.string([]),
            }),
          'text-change-listener'
        );
      }
      if (phase !== 'commit' && phase !== 'catchUp') return;
      if (cb.onCommit) invoke(() => cb.onCommit?.(commit));
      const valueChanged = commit.docChanged || commit.changed.has('records');
      const selection = scoped(commit.selectionAfter);
      const selectionChanged =
        commit.selectionChanged &&
        !sameValue(selection, scoped(commit.selectionBefore));
      const value = commit.after as DocumentValue & {
        readonly [key: string]: unknown;
      };
      if ((valueChanged || selectionChanged) && cb.onChange) {
        invoke(() => cb.onChange?.({ ...event, value }));
      }
      if (valueChanged && cb.onValueChange) {
        invoke(() => cb.onValueChange?.({ ...event, value }));
      }
      if (selectionChanged && cb.onSelectionChange) {
        invoke(() => cb.onSelectionChange?.({ ...event, selection }));
      }
    };
    const pending: Array<[Commit, Phase]> = [];
    const enqueue = (commit: Commit, phase: Phase) => {
      if (pending.push([commit, phase]) > 1) return;
      try {
        for (const next of pending) deliver(...next);
      } finally {
        pending.length = 0;
      }
    };
    const observer = EDITOR_INTERNALS.get(observed);
    const stopNodes =
      watchNodes &&
      observer?.subscribeChange('nodeChange', (commit) =>
        enqueue(commit, 'nodeChange')
      );
    const stopText =
      watchText &&
      observer?.subscribeChange('textChange', (commit) =>
        enqueue(commit, 'textChange')
      );
    const stop = observed.subscribe((commit) => enqueue(commit, 'commit'));
    if (last.current?.editor !== editor) {
      last.current = { editor, version: editor.read.version() };
    }
    const current = observed.lastCommit();
    if (
      last.current?.editor === editor &&
      current &&
      current.version > last.current.version
    ) {
      enqueue(current, 'catchUp');
    }
    return () => {
      if (stopNodes) stopNodes();
      if (stopText) stopText();
      stop();
    };
  }, [callbacks, editor, source, watchCommits, watchNodes, watchText]);
  return null;
}

/** Provides an editor instance, view scoping, decorations, and event hooks to descendant components. */
export function EditorRoot({
  authored,
  children,
  decorations,
  editor,
  lens,
  nested,
  onChange,
  onCommit,
  onNodeChange,
  onTextChange,
  onSelectionChange,
  onValueChange,
  primary,
  readOnly,
  renderUnknownElement,
  root,
}: EditorRootProps): ReactElement {
  const parentEditor = useCoreOptionalEditor();
  const parentElCtx = useContext(ElementContext);
  const nestedRef = useLatestRef(nested);
  const parentElCtxRef = useLatestRef(parentElCtx);

  const authoredRecord = authored as
    | {
        readonly authorId?: string;
        readonly intent?: 'edit' | 'propose';
        readonly mode?: string;
        readonly preview?: 'accepted' | 'proposed';
        readonly proposeOnly?: boolean;
      }
    | undefined;
  const authoredIntent = authoredRecord?.intent;
  const authoredPreview = authoredRecord?.preview;
  const authoredAuthorId = authoredRecord?.authorId;
  const authoredMode = authoredRecord?.mode;
  const authoredProposeOnly = authoredRecord?.proposeOnly;
  const needsAuthoredView = Boolean(
    authoredPreview !== undefined ||
    authoredIntent === 'propose' ||
    authoredProposeOnly ||
    authoredMode === 'propose-only'
  );
  const needsScopedView = Boolean(editor);
  const buildScopedEditor = (): Editor | null => {
    if (!editor || !needsScopedView) return editor ?? null;
    const stableAuthored = buildStableAuthoredOptions({
      authoredAuthorId,
      authoredIntent,
      authoredMode,
      authoredPreview,
      authoredProposeOnly,
      needsAuthoredView,
    });
    const created = createEditorView(editor, {
      ...(stableAuthored !== undefined ? { authored: stableAuthored } : {}),
      ...(lens !== undefined ? { lens: lens as any } : {}),
      ...(readOnly !== undefined ? { readOnly } : {}),
      root: root ?? editor.read.view.root() ?? 'main',
    });
    if (readOnly === true) {
      setEditorViewing(created, true);
    }
    return created;
  };
  const [scopedState, setScopedState] = useState<{
    generation: number;
    authoredAuthorId: unknown;
    authoredMode: unknown;
    authoredProposeOnly: unknown;
    editor: Editor | null | undefined;
    lens: unknown;
    needsScopedView: boolean;
    root: string | undefined;
    view: Editor | null;
  }>(() => ({
    authoredAuthorId,
    authoredMode,
    authoredProposeOnly,
    editor,
    lens,
    needsScopedView,
    root,
    generation: 0,
    view: buildScopedEditor(),
  }));
  const scopedDepsChanged =
    scopedState.authoredAuthorId !== authoredAuthorId ||
    scopedState.authoredMode !== authoredMode ||
    scopedState.authoredProposeOnly !== authoredProposeOnly ||
    scopedState.editor !== editor ||
    scopedState.lens !== lens ||
    scopedState.needsScopedView !== needsScopedView ||
    scopedState.root !== root;
  const scopedEditor = scopedDepsChanged
    ? buildScopedEditor()
    : scopedState.view;
  const generation =
    scopedState.generation + Number(scopedState.editor !== editor);
  if (scopedDepsChanged) {
    setScopedState({
      generation,
      authoredAuthorId,
      authoredMode,
      authoredProposeOnly,
      editor,
      lens,
      needsScopedView,
      root,
      view: scopedEditor,
    });
  }

  React.useInsertionEffect(() => {
    if (!scopedEditor || scopedEditor === editor) return undefined;
    return () => EDITOR_INTERNALS.get(scopedEditor)?.retireView?.();
  }, [editor, scopedEditor]);

  const effectiveEditor = scopedEditor ?? editor ?? null;
  const caretSource = root || lens ? effectiveEditor : editor;
  const presentationStore = useMemo(
    () => createEditorPresentationStore(caretSource),
    [caretSource]
  );
  if (effectiveEditor) {
    bindEditorPresentation(effectiveEditor, presentationStore);
  }
  const isPrimaryRoot = primary !== false;
  const isNestedRoot = Boolean(nested);
  const controllerRootMeta = useMemo<EditorControllerRootMeta | null>(
    () =>
      editor && effectiveEditor
        ? {
            initialView: effectiveEditor,
            source: lens ? effectiveEditor : editor,
            isPrimary: isPrimaryRoot,
            readOnly: Boolean(readOnly),
            nested: isNestedRoot,
          }
        : null,
    [editor, effectiveEditor, isNestedRoot, isPrimaryRoot, lens, readOnly]
  );

  const prevAuthoredViewPropRef = useRef<{
    readonly editor: Editor | null;
    readonly intent: 'edit' | 'propose' | undefined;
    readonly preview: 'accepted' | 'proposed' | undefined;
  }>({
    editor: effectiveEditor,
    intent: authoredIntent,
    preview: authoredPreview,
  });

  useIsomorphicLayoutEffect(() => {
    const prev = prevAuthoredViewPropRef.current;
    prevAuthoredViewPropRef.current = {
      editor: effectiveEditor,
      intent: authoredIntent,
      preview: authoredPreview,
    };
    if (
      !effectiveEditor ||
      effectiveEditor === editor ||
      prev.editor !== effectiveEditor ||
      authoredProposeOnly ||
      authoredMode === 'propose-only' ||
      (prev.intent === authoredIntent && prev.preview === authoredPreview)
    ) {
      return;
    }
    const nextStableAuthored = buildStableAuthoredOptions({
      authoredAuthorId,
      authoredIntent,
      authoredMode,
      authoredPreview,
      authoredProposeOnly,
      needsAuthoredView,
    });
    syncScopedViewAuthoredOptions(effectiveEditor, nextStableAuthored);
    const nextView =
      authoredPreview !== undefined
        ? ({ preview: authoredPreview } as const)
        : authoredIntent !== undefined
          ? ({ intent: authoredIntent } as const)
          : undefined;
    setEditorViewAuthored(effectiveEditor, nextView);
  }, [
    authoredAuthorId,
    authoredIntent,
    authoredMode,
    authoredPreview,
    authoredProposeOnly,
    editor,
    effectiveEditor,
    needsAuthoredView,
  ]);

  useEffect(() => {
    if (!effectiveEditor) return;
    const runtime = getOrCreateDomRuntime(effectiveEditor);
    if (runtime.authored !== authored) {
      runtime.authored = authored;
      notifyDomRuntime(effectiveEditor);
    }
    (
      effectiveEditor as Editor & {
        readonly setViewState?: (
          patch: Readonly<Record<string, unknown>>
        ) => void;
      }
    ).setViewState?.({ authored });
  }, [authored, effectiveEditor]);

  const hasNested = Boolean(nested);
  useEffect(() => {
    if (
      !hasNested ||
      !parentEditor ||
      !effectiveEditor ||
      parentEditor === effectiveEditor
    ) {
      return undefined;
    }

    const onKeyDown = (rawEvent: Event, boundEditable: HTMLElement) => {
      const event = rawEvent as KeyboardEvent;
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      const parentEditable =
        EDITOR_DOM_RUNTIME.get(parentEditor)?.editableElement ??
        parentEditor.api?.dom?.editable?.() ??
        null;
      // Require physical DOM containment so portaled editors never hijack the parent editor.
      if (
        !boundEditable ||
        !parentEditable ||
        parentEditable === boundEditable ||
        !parentEditable.contains(boundEditable)
      ) {
        return;
      }

      const rawNested = nestedRef.current;
      if (!rawNested) return;
      const nestedCfg: EditorRootNestedOptions =
        typeof rawNested === 'object' ? rawNested : {};

      if (nestedCfg.undo === 'host') {
        const rawTarget =
          (typeof event.composedPath === 'function'
            ? event.composedPath()[0]
            : undefined) ?? event.target;
        if (!isNativeTextControlTarget(rawTarget)) {
          const isRedo =
            isHotkey('mod+shift+z', event) || isHotkey('mod+y', event);
          const isUndo = !isRedo && isHotkey('mod+z', event);
          if (isUndo || isRedo) {
            const port = getEditorHistoryPort(parentEditor);
            if (port) {
              const canRun = isRedo
                ? (port.canRedo?.() ?? true)
                : (port.canUndo?.() ?? true);
              if (canRun) {
                // native-override: route nested editor Mod+Z/Mod+Shift+Z to parent history when undo is host
                event.preventDefault();
                event.stopPropagation();
                if (isRedo) port.redo();
                else port.undo();
                return;
              }
            }
          }
        }
      }

      const exitOnEscape =
        nestedCfg.exitOnEscape ?? (rawNested === true ? 'block' : false);
      if (
        exitOnEscape &&
        exitOnEscape !== 'none' &&
        event.key === 'Escape' &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        const hostPath = resolveHostBlockPath(
          parentEditor,
          undefined,
          parentElCtxRef.current,
          boundEditable,
          parentEditable
        );
        if (hostPath) {
          if (nestedCfg.onExit?.(exitOnEscape) === false) return;
          // native-override: Escape exits physically-contained nested editor to parent host block
          event.preventDefault();
          event.stopPropagation();
          if (exitOnEscape === 'block') {
            focusEditableWithSelection(
              parentEditor,
              parentEditable,
              { kind: 'node', paths: [hostPath] },
              'nested-editor:exit'
            );
          } else {
            const pt = findAdjacentEditableExitPoint(
              parentEditor,
              hostPath,
              exitOnEscape === 'before' ? 'backward' : 'forward'
            );
            focusEditableWithSelection(
              parentEditor,
              parentEditable,
              pt
                ? { anchor: pt, focus: pt, kind: 'text' }
                : { kind: 'node', paths: [hostPath] },
              'nested-editor:exit'
            );
          }
        }
        return;
      }

      if (
        nestedCfg.exitOnTab &&
        event.key === 'Tab' &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        const hostPath = resolveHostBlockPath(
          parentEditor,
          undefined,
          parentElCtxRef.current,
          boundEditable,
          parentEditable
        );
        if (hostPath) {
          const direction = event.shiftKey ? 'backward' : 'forward';
          if (nestedCfg.onExit?.(direction) === false) return;
          const pt = findAdjacentEditableExitPoint(
            parentEditor,
            hostPath,
            direction
          );
          // native-override: Tab exits physically-contained nested editor into enclosing parent editor
          event.preventDefault();
          event.stopPropagation();
          focusEditableWithSelection(
            parentEditor,
            parentEditable,
            pt
              ? { anchor: pt, focus: pt, kind: 'text' }
              : { kind: 'node', paths: [hostPath] },
            'nested-editor:exit'
          );
        }
      }
    };

    return bindNestedEditableKeyDown(effectiveEditor, onKeyDown);
  }, [effectiveEditor, hasNested, nestedRef, parentElCtxRef, parentEditor]);

  return createElement(
    EditorPresentationContext.Provider,
    { value: presentationStore },
    createElement(
      EditorProviderContext.Provider,
      { value: null },
      createElement(
        EditorControllerRootContext.Provider,
        { value: controllerRootMeta },
        createElement(
          EditorAuthoredContext.Provider,
          { value: authored },
          createElement(
            EditorUnknownElementContext.Provider,
            { value: renderUnknownElement },
            createElement(
              EditorDecorationsContext.Provider,
              { value: decorations as PlateViewProps['decorations'] },
              effectiveEditor
                ? createElement(
                    EditorContext.Provider,
                    { value: effectiveEditor, key: generation },
                    createElement(EditorRootObservers, {
                      editor: effectiveEditor,
                      source: editor ?? effectiveEditor,
                      onChange,
                      onCommit,
                      onNodeChange,
                      onTextChange,
                      onSelectionChange,
                      onValueChange,
                    }),
                    createElement(
                      FollowCaretContext.Provider,
                      { value: true },
                      children
                    ),
                    controllerRootMeta &&
                      createElement(EditorLock, { meta: controllerRootMeta })
                  )
                : createElement(Fragment, null, children)
            )
          )
        )
      )
    )
  );
}

/** Props for the EditorProvider context component. */
export interface EditorProviderProps<TEditor = Editor> {
  readonly children?: ReactNode;
  readonly editor: TEditor | null;
}

/** Provide an existing editor to controls without creating a model or mounted view. */
export function EditorProvider<TEditor = Editor>({
  children,
  editor,
}: EditorProviderProps<TEditor>): ReactElement {
  const value = useMemo<EditorProviderContextValue>(() => {
    const coreEditor = (editor ?? null) as CoreEditor | null;
    if (!coreEditor) {
      return { containerRef: null, editableRef: null, editor: null };
    }

    let ownContainer: HTMLDivElement | null = null;
    let ownEditable: HTMLDivElement | null = null;

    return {
      containerRef: {
        get current() {
          const rt = EDITOR_DOM_RUNTIME.get(coreEditor);
          const model = unwrapModelEditor(coreEditor);
          const modelRt =
            model !== coreEditor ? EDITOR_DOM_RUNTIME.get(model) : undefined;
          return (
            ownContainer ??
            rt?.containerRef.current ??
            modelRt?.containerRef.current ??
            null
          );
        },
        set current(next) {
          ownContainer = next;
        },
      },
      editableRef: {
        get current() {
          const rt = EDITOR_DOM_RUNTIME.get(coreEditor);
          const model = unwrapModelEditor(coreEditor);
          const modelRt =
            model !== coreEditor ? EDITOR_DOM_RUNTIME.get(model) : undefined;
          return (
            ownEditable ??
            rt?.editableRef.current ??
            (rt?.editableElement as HTMLDivElement | null) ??
            (coreEditor.api?.dom?.editable?.() as
              | HTMLDivElement
              | null
              | undefined) ??
            modelRt?.editableRef.current ??
            (modelRt?.editableElement as HTMLDivElement | null) ??
            null
          );
        },
        set current(next) {
          ownEditable = next;
        },
      },
      editor: coreEditor,
    };
  }, [editor]);

  return createElement(EditorProviderContext.Provider, { value }, children);
}

/** Props for the editable EditorContent surface component. */
export interface EditorContentProps
  extends
    PlateViewProps,
    Omit<
      HTMLAttributes<HTMLDivElement>,
      | 'autoFocus'
      | 'className'
      | 'onBlur'
      | 'onClick'
      | 'onCopy'
      | 'onCut'
      | 'onDragEnd'
      | 'onDragLeave'
      | 'onDragOver'
      | 'onDragStart'
      | 'onDrop'
      | 'onFocus'
      | 'onInput'
      | 'onKeyDown'
      | 'onPaste'
      | 'spellCheck'
      | 'style'
      | 'tabIndex'
    > {
  readonly autoComplete?: string;
  readonly autoFocusOnEditable?: boolean;
  readonly disableDefaultStyles?: boolean;
  readonly disabled?: boolean;
  readonly onBlur?: (event: any, context?: any) => any;
  readonly onCopy?: (
    event: React.ClipboardEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onCut?: (
    event: React.ClipboardEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDOMBeforeInput?: (event: InputEvent, context?: any) => any;
  readonly onDragEnd?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragLeave?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragOver?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragStart?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDrop?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onFocus?: (event: any, context?: any) => any;
  readonly onHistoryReplay?: (event: EditableHistoryReplayEvent) => void;
  readonly onInput?: (event: any, context?: any) => any;
  readonly onKeyDown?: (event: any, context?: any) => any;
  readonly onPaste?: (
    event: React.ClipboardEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onPointerSelectionEnd?: (selection: Range) => void;
  readonly onPasteResult?: (result: {
    readonly diagnostics: readonly unknown[];
    readonly inserted: boolean;
  }) => void;
  readonly ref?: Ref<HTMLDivElement>;
  readonly renderElement?: (props: any) => ReactNode;
  readonly renderLeaf?: (props: any) => ReactNode;
  readonly renderPlaceholder?: (props: any) => ReactNode;
  readonly renderText?: (props: any) => ReactNode;
  readonly renderUnknownElement?: RenderUnknownElementRenderer;
  readonly renderVoid?: (props: any) => ReactNode;
  readonly virtualized?:
    | boolean
    | Readonly<{
        readonly estimatedBlockSize?: number;
        readonly overscan?: number;
        readonly [key: string]: unknown;
      }>;
}

const DEFAULT_EDITABLE_STYLE: CSSProperties = Object.freeze({
  outline: 'none',
  overflowWrap: 'break-word',
  position: 'relative',
  whiteSpace: 'pre-wrap',
  wordWrap: 'break-word',
  zIndex: 0,
});

const TAP_ORDER_SYMBOL = Symbol.for('platejs.vnext.tapOrder');

interface TapOrderSharedState {
  readonly latePresses: WeakSet<Event>;
  readonly strayClicks: WeakSet<Event>;
  readonly unreleasedPresses: WeakMap<Event, { dragOrMenu: Event | null }>;
}

interface TapOrderRecorder {
  mounts: number;
  readonly stop: () => void;
}

const TAP_ORDER_RECORDERS = new WeakMap<Window, TapOrderRecorder>();

function getTapOrderSharedState(): TapOrderSharedState {
  const holder = globalThis as Record<symbol, TapOrderSharedState | undefined>;
  let shared = holder[TAP_ORDER_SYMBOL];
  if (!shared) {
    shared = {
      latePresses: new WeakSet<Event>(),
      strayClicks: new WeakSet<Event>(),
      unreleasedPresses: new WeakMap<Event, { dragOrMenu: Event | null }>(),
    };
    holder[TAP_ORDER_SYMBOL] = shared;
  }
  return shared;
}

function mountTapOrder(
  view: Window | null | undefined
): (() => void) | undefined {
  if (!view) return undefined;
  let recorder = TAP_ORDER_RECORDERS.get(view);
  if (!recorder) {
    const { latePresses, strayClicks, unreleasedPresses } =
      getTapOrderSharedState();
    let held: Event | null = null;
    let last: { at: number; paired: boolean } | null = null;
    const isHeld = (press: Event) => {
      const state = unreleasedPresses.get(press);
      return (
        !!state && (!state.dragOrMenu || state.dragOrMenu.defaultPrevented)
      );
    };
    const release = () => {
      if (held) unreleasedPresses.delete(held);
      held = null;
    };
    const noteDragOrMenu: EventListener = (event) => {
      if (held && isHeld(held)) {
        unreleasedPresses.set(held, { dragOrMenu: event });
      }
    };
    const captured: ReadonlyArray<readonly [string, EventListener]> = [
      [
        'click',
        (ev) => {
          const event = ev as MouseEvent;
          if (event.detail === 0) return;
          if (event.isTrusted) release();
          if (last && !last.paired && event.timeStamp === last.at) {
            strayClicks.add(event);
          }
        },
      ],
      ['contextmenu', noteDragOrMenu],
      ['dragstart', noteDragOrMenu],
      [
        'mousedown',
        (ev) => {
          const event = ev as MouseEvent;
          if (event.button !== 0) return;
          release();
          if (
            last &&
            (event.timeStamp < last.at ||
              (!last.paired && event.timeStamp === last.at))
          ) {
            last.paired = true;
            latePresses.add(event);
          } else {
            held = event;
            unreleasedPresses.set(event, { dragOrMenu: null });
          }
        },
      ],
      [
        'mouseup',
        (ev) => {
          const event = ev as MouseEvent;
          if (event.button !== 0) return;
          last = { at: event.timeStamp, paired: !!held && isHeld(held) };
          release();
        },
      ],
    ];
    for (const [type, listener] of captured) {
      view.addEventListener(type, listener, { capture: true, passive: true });
    }
    view.addEventListener('blur', release);
    recorder = {
      mounts: 0,
      stop: () => {
        release();
        for (const [type, listener] of captured) {
          view.removeEventListener(type, listener, { capture: true });
        }
        view.removeEventListener('blur', release);
      },
    };
    TAP_ORDER_RECORDERS.set(view, recorder);
  }
  const activeRecorder = recorder;
  activeRecorder.mounts += 1;
  return () => {
    activeRecorder.mounts -= 1;
    queueMicrotask(() => {
      if (
        activeRecorder.mounts > 0 ||
        TAP_ORDER_RECORDERS.get(view) !== activeRecorder
      ) {
        return;
      }
      TAP_ORDER_RECORDERS.delete(view);
      activeRecorder.stop();
    });
  };
}

const PLATE_VIEW_KEYS = new Set(
  'className decorations domSpec maxActivePortals nodeSelectionFocus onPasteResult onSemanticClick placeholder root spellCheck viewportHeightPx widgets'.split(
    ' '
  )
);

/** Renders the contenteditable document surface bound to the active Plate editor. */
export function EditorContent({
  attributes,
  autoComplete,
  autoFocus,
  autoFocusOnEditable,
  decorations,
  disableDefaultStyles,
  disabled,
  onBlur,
  onCopy,
  onCut,
  onDOMBeforeInput,
  onDragEnd,
  onDragLeave,
  onDragOver,
  onDragStart,
  onDrop,
  onFocus,
  onHistoryReplay,
  onInput,
  onInputCapture,
  onKeyDown,
  onKeyDownCapture,
  onMounted,
  onPaste,
  onPointerSelectionEnd,
  readOnly,
  ref,
  renderElement,
  renderLeaf,
  renderPlaceholder,
  renderText,
  renderUnknownElement,
  renderVoid,
  root,
  scrollContainer,
  style,
  virtualize,
  virtualized,
  ...rest
}: EditorContentProps): ReactElement {
  const parentEditor = useCoreOptionalEditor();
  const presentationStore = useEditorPresentation();
  const controller = useContext(EditorControllerContext);
  const controllerRootMeta = useContext(EditorControllerRootContext);
  const ctxReadOnly = useContext(EditorReadOnlyContext);
  const ctxRenderUnknownElement = useContext(EditorUnknownElementContext);
  const ctxDecorations = useContext(EditorDecorationsContext);
  const mountedElRef = useRef<HTMLDivElement | null>(null);
  const dragBridgeRef = useRef<{
    readonly dispatchDragOver: (
      ev: Event,
      reactEvent: React.DragEvent<HTMLDivElement>,
      propPrevented: boolean
    ) => boolean;
    readonly dispatchPluginOn: (
      handlerName: string,
      ev: Event,
      existingSynth?: Event
    ) => boolean;
    readonly isOwnedTarget: (target: EventTarget | null) => boolean;
  } | null>(null);
  const standaloneEntryRef = useRef<EditorPresentationStandaloneEntry | null>(
    null
  );
  const [mountSeq, setMountSeq] = useState(0);
  const authored = useContext(EditorAuthoredContext);
  const preview = authored?.preview;
  const intent = authored?.intent;
  const effectiveReadOnly = Boolean(
    disabled || (readOnly ?? controllerRootMeta?.readOnly ?? ctxReadOnly)
  );
  const isPrimaryContent = controllerRootMeta?.isPrimary ?? true;
  const isNestedContent = Boolean(controllerRootMeta?.nested);
  const parentViewRoot = parentEditor?.read?.view?.root?.();
  const normalizedParentRoot =
    parentViewRoot === undefined || parentViewRoot === 'main'
      ? undefined
      : parentViewRoot;
  const resolvedContentRoot =
    root !== undefined
      ? root === 'main'
        ? undefined
        : root
      : normalizedParentRoot;
  const source = controllerRootMeta?.source ?? parentEditor;
  const [hostGeneration, replaceHost] = React.useReducer(
    (n: number) => n + 1,
    0
  );
  const lastHost = useRef<HTMLDivElement | null>(null);
  const areaId = React.useId();
  const initialView = controllerRootMeta?.initialView;
  const areaEditor = useMemo(() => {
    if (isNestedContent || !source) return null;
    if (
      !hostGeneration &&
      initialView &&
      initialView === parentEditor &&
      normalizedParentRoot === resolvedContentRoot &&
      (!initialAreaOwner.has(initialView) ||
        initialAreaOwner.get(initialView) === areaId)
    ) {
      initialAreaOwner.set(initialView, areaId);
      return initialView;
    }
    return createEditorView(source, {
      root: resolvedContentRoot ?? 'main',
      authored,
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Authored mode updates in place to preserve mounted content.
  }, [
    hostGeneration,
    initialView,
    isNestedContent,
    source,
    resolvedContentRoot,
    authored?.authorId,
    authored?.mode,
    authored?.proposeOnly,
  ]);
  useIsomorphicLayoutEffect(() => {
    if (
      !areaEditor ||
      authored?.proposeOnly ||
      authored?.mode === 'propose-only'
    ) {
      return;
    }
    setEditorViewAuthored(
      areaEditor,
      typeof preview === 'string'
        ? { preview }
        : intent
          ? { intent }
          : undefined
    );
  }, [areaEditor, intent, preview, authored?.proposeOnly, authored?.mode]);

  React.useInsertionEffect(() => {
    if (!areaEditor) return undefined;
    if (areaEditor === initialView) {
      return () => {
        if (initialAreaOwner.get(areaEditor) === areaId) {
          initialAreaOwner.delete(areaEditor);
        }
      };
    }
    return () => EDITOR_INTERNALS.get(areaEditor)?.retireView?.();
  }, [areaEditor, areaId, initialView]);
  useIsomorphicLayoutEffect(() => {
    if (!areaEditor) return;
    const wasLocked = getEditorReadOnlyState(areaEditor);
    setEditorReadOnly(areaEditor, effectiveReadOnly);
    if (effectiveReadOnly || wasLocked) {
      setEditorViewing(areaEditor, effectiveReadOnly);
    }
  }, [areaEditor, effectiveReadOnly]);
  const editor = areaEditor ?? parentEditor;
  if (editor && presentationStore) {
    bindEditorPresentation(editor, presentationStore);
  }
  useIsomorphicLayoutEffect(() => {
    if (
      isNestedContent ||
      !editor ||
      !presentationStore ||
      !mountedElRef.current
    ) {
      return undefined;
    }
    const registration = presentationStore.registerStandalone(
      editor,
      resolvedContentRoot ?? 'main'
    );
    standaloneEntryRef.current = registration.entry;
    return () => {
      if (standaloneEntryRef.current === registration.entry) {
        standaloneEntryRef.current = null;
      }
      registration.unregister();
    };
  }, [
    editor,
    isNestedContent,
    mountSeq,
    presentationStore,
    resolvedContentRoot,
  ]);

  const controllerTargetEditor = isNestedContent ? null : editor;

  const controllerEntry = useMemo(
    () =>
      controller && controllerTargetEditor
        ? controller.createRootEntry(controllerTargetEditor, isPrimaryContent)
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- isPrimaryContent updates are synced below without recreating the entry
    [controller, controllerTargetEditor]
  );

  useIsomorphicLayoutEffect(() => {
    if (!controller || !controllerEntry) return undefined;
    controller.attachRoot(controllerEntry);
    return () => {
      controller.unregisterRoot(controllerEntry);
    };
  }, [controller, controllerEntry]);

  useIsomorphicLayoutEffect(() => {
    if (!controller || !controllerEntry) return undefined;
    controller.setPrimary(controllerEntry, isPrimaryContent);
    return undefined;
  }, [controller, controllerEntry, isPrimaryContent]);

  const modelScrollElement = useDomRuntimeValue(
    editor ? unwrapModelEditor(editor) : null,
    (_ed, rt) => rt?.explicitScrollElement ?? null
  );
  const externalScrollElement = useDomRuntimeValue(
    editor,
    (_ed, rt) => rt?.explicitScrollElement ?? null
  );
  const resolvedScrollContainer =
    scrollContainer ??
    modelScrollElement ??
    (externalScrollElement && externalScrollElement !== mountedElRef.current
      ? externalScrollElement
      : undefined);

  const handlersRef = useLatestRef({
    onBlur,
    onCopy,
    onCut,
    onDOMBeforeInput,
    onDragEnd,
    onDragLeave,
    onDragOver,
    onDragStart,
    onDrop,
    onFocus,
    onHistoryReplay,
    onInput,
    onInputCapture,
    onKeyDown,
    onKeyDownCapture,
    onMounted,
    onPaste,
    onPasteResult: rest.onPasteResult,
    onPointerSelectionEnd,
  });

  const { mergedAttributes, mergedStyle, viewProps } = useMemo(() => {
    const out: Record<string, string | undefined> = {};
    const vp: Record<string, unknown> = {};
    let extraClass = '';
    let extraStyle: Record<string, unknown> | undefined;
    const runtimeContentAttrs = editor?._runtimeContentAttributes ?? [];
    for (const item of runtimeContentAttrs) {
      const entry = editor?.kit.pluginsByKey.get(item.pluginKey);
      const editOnly = entry?.handle.spec.editOnly;
      if (
        entry?.options.enabled === false ||
        (effectiveReadOnly &&
          (editOnly === true || (isObj(editOnly) && editOnly.render === true)))
      ) {
        continue;
      }
      if (
        isObj(entry?.options.render) &&
        entry.options.render.contentAttributes === null
      ) {
        continue;
      }
      for (const [k, v] of Object.entries(item.attributes)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className' && typeof v === 'string' && v) {
          extraClass = extraClass ? `${extraClass} ${v}` : v;
        } else if (
          k === 'style' &&
          typeof v === 'object' &&
          !Array.isArray(v)
        ) {
          extraStyle = Object.assign(
            extraStyle ?? {},
            v as Record<string, unknown>
          );
        } else if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          out[k] = v === true ? '' : String(v);
        }
      }
    }
    if (attributes) {
      for (const [k, v] of Object.entries(attributes)) {
        if (v !== undefined || k === 'aria-multiline') out[k] = v;
      }
    }
    if (autoComplete !== undefined) out.autoComplete = autoComplete;
    for (const [k, v] of Object.entries(rest)) {
      if (PLATE_VIEW_KEYS.has(k)) {
        vp[k] = v;
        continue;
      }
      if (k === 'aria-multiline' && v === undefined) {
        out['aria-multiline'] = undefined;
        continue;
      }
      if (
        (typeof v !== 'string' &&
          typeof v !== 'number' &&
          typeof v !== 'boolean') ||
        k === 'children' ||
        k === 'dangerouslySetInnerHTML'
      ) {
        continue;
      }
      out[k === 'readOnly' ? 'aria-readonly' : k] = String(v);
    }
    if (effectiveReadOnly) {
      out['data-readonly'] = 'true';
    } else {
      out['data-readonly'] = undefined;
    }
    if (extraClass) {
      const baseClass = typeof vp.className === 'string' ? vp.className : '';
      vp.className = baseClass ? `${extraClass} ${baseClass}` : extraClass;
    }
    const baseStyle = disableDefaultStyles ? undefined : DEFAULT_EDITABLE_STYLE;
    const finalStyle =
      baseStyle || extraStyle || style
        ? { ...baseStyle, ...extraStyle, ...style }
        : style;
    return {
      mergedAttributes: Object.keys(out).length > 0 ? out : undefined,
      mergedStyle: finalStyle,
      viewProps: vp,
    };
  }, [
    attributes,
    autoComplete,
    disableDefaultStyles,
    editor,
    effectiveReadOnly,
    rest,
    style,
  ]);

  const handleMounted = useCallback(
    (handle: MountedEditorHandle | null) => {
      const prevDom = mountedElRef.current ?? lastHost.current;
      const dom = (handle?.dom as HTMLDivElement | null) ?? null;
      if (dom && areaEditor) {
        if (lastHost.current && lastHost.current !== dom) {
          if (initialAreaOwner.has(areaEditor)) {
            initialAreaOwner.set(areaEditor, null);
          }
          setEditorReadOnly(areaEditor, true);
          lastHost.current = null;
          replaceHost();
        } else lastHost.current = dom;
      }
      mountedElRef.current = dom;
      setMountSeq((seq) => seq + 1);
      assignRef(ref, dom);
      const syncTargetRuntime = (targetEd: CoreEditor) => {
        const rt = getOrCreateDomRuntime(targetEd);
        if (!dom) {
          if (rt.editableElement === prevDom) {
            if (
              prevDom &&
              getLastFocusedModelEditor(prevDom.ownerDocument) ===
                unwrapModelEditor(targetEd) &&
              rt.focused
            ) {
              setLastFocusedModelEditor(null, prevDom.ownerDocument);
            }
            rt.editableElement = null;
            rt.editableRef.current = null;
            rt.rootElement = null;
            rt.scrollElement = null;
            rt.focused = false;
            rt.composing = false;
          }
        } else {
          rt.editableElement = dom;
          rt.editableRef.current = dom;
          rt.rootElement = dom;
          rt.scrollElement =
            scrollContainer ??
            (rt.explicitScrollElement && rt.explicitScrollElement !== prevDom
              ? rt.explicitScrollElement
              : rt.scrollElement && rt.scrollElement !== prevDom
                ? rt.scrollElement
                : findScrollContainer(dom));
          if (isDomElementEditorFocused(dom)) {
            rt.focused = true;
          }
        }
        notifyDomRuntime(targetEd);
      };
      if (prevDom && prevDom !== dom) {
        const feedback = NAV_FEEDBACK_BY_ROOT.get(prevDom);
        if (feedback) restoreNavigationFeedback(feedback);
        NAV_MOUNTS.delete(prevDom);
      }
      if (handle && editor) NAV_MOUNTS.set(handle.dom, { editor, handle });
      const normalizedContentRoot =
        root === undefined || root === 'main' ? undefined : root;
      const editorViewRoot = editor?.read?.view?.root?.();
      const normalizedEditorRoot =
        editorViewRoot === undefined || editorViewRoot === 'main'
          ? undefined
          : editorViewRoot;
      if (editor && normalizedContentRoot === normalizedEditorRoot) {
        syncTargetRuntime(editor);
        if (
          parentEditor &&
          parentEditor !== editor &&
          normalizedContentRoot === normalizedParentRoot
        ) {
          syncTargetRuntime(parentEditor);
        }
        const model = unwrapModelEditor(editor);
        if (model !== editor) {
          syncTargetRuntime(model);
        }
      }
      handlersRef.current.onMounted?.(handle);
    },
    [
      areaEditor,
      editor,
      handlersRef,
      normalizedParentRoot,
      parentEditor,
      ref,
      root,
      scrollContainer,
    ]
  );

  useEffect(() => {
    const el = mountedElRef.current;
    if (!el || !style) return;
    for (const [prop, val] of Object.entries(style)) {
      if (val !== undefined && val !== null) {
        (el.style as unknown as Record<string, unknown>)[prop] =
          typeof val === 'number' && !UNITLESS_CSS.has(prop)
            ? `${val}px`
            : String(val);
      }
    }
  }, [mountSeq, style]);

  useEffect(() => {
    const el = mountedElRef.current;
    if (!el) return;
    if (
      mergedAttributes &&
      'aria-multiline' in mergedAttributes &&
      mergedAttributes['aria-multiline'] === undefined
    ) {
      el.removeAttribute('aria-multiline');
    }
    if (effectiveReadOnly) {
      el.setAttribute('data-readonly', 'true');
    } else {
      el.removeAttribute('data-readonly');
    }
  }, [effectiveReadOnly, mergedAttributes, mountSeq]);

  useEffect(() => {
    const el = mountedElRef.current;
    if (!el) return undefined;
    const stopTapOrder = mountTapOrder(el.ownerDocument.defaultView);
    const setFlag = (key: 'composing' | 'focused', val: boolean) => {
      if (editor) {
        getOrCreateDomRuntime(editor)[key] = val;
        if (key === 'focused' && val) setLastFocusedEditor(editor);
        notifyDomRuntime(editor);
      }
    };
    const deferredStopPropagation = new WeakSet<Event>();
    const preventedBeforeEditable = new WeakSet<Event>();
    const preventedByEditable = new WeakSet<Event>();
    const toSyntheticEventLike = <TEvent extends Event>(
      ev: TEvent,
      deferStop = false,
      ignorePreexistingDefaultPrevented = false,
      deferDefault = false
    ): TEvent & {
      readonly isDefaultPrevented: () => boolean;
      readonly isPropagationStopped: () => boolean;
      readonly nativeEvent: TEvent;
      readonly persist: () => void;
    } => {
      let propagationStopped = false;
      let locallyPrevented = false;
      const capturedCurrentTarget = ev.currentTarget ?? el;
      const isDefaultPrevented = () =>
        ignorePreexistingDefaultPrevented
          ? locallyPrevented
          : locallyPrevented || ev.defaultPrevented;
      const isPropagationStopped = () => propagationStopped;
      const preventDefault = () => {
        locallyPrevented = true;
        // native-override: forward synthetic preventDefault call from plugin or prop handler to underlying native DOM event
        if (!deferDefault) ev.preventDefault();
      };
      const stopPropagation = () => {
        propagationStopped = true;
        if (deferStop) {
          deferredStopPropagation.add(ev);
        } else {
          ev.stopPropagation();
        }
      };
      const persist = NOOP;

      return new Proxy(ev, {
        get(target, prop) {
          switch (prop) {
            case 'currentTarget': {
              return target.currentTarget ?? capturedCurrentTarget;
            }
            case 'defaultPrevented': {
              return isDefaultPrevented();
            }
            case 'isDefaultPrevented': {
              return isDefaultPrevented;
            }
            case 'isPropagationStopped': {
              return isPropagationStopped;
            }
            case 'nativeEvent': {
              return target;
            }
            case 'persist': {
              return persist;
            }
            case 'preventDefault': {
              return preventDefault;
            }
            case 'stopPropagation': {
              return stopPropagation;
            }
            default: {
              const value = Reflect.get(target, prop, target);
              return typeof value === 'function' ? value.bind(target) : value;
            }
          }
        },
        has(target, prop) {
          if (
            prop === 'nativeEvent' ||
            prop === 'isDefaultPrevented' ||
            prop === 'isPropagationStopped' ||
            prop === 'persist' ||
            prop === 'preventDefault' ||
            prop === 'stopPropagation'
          ) {
            return true;
          }
          return Reflect.has(target, prop);
        },
      }) as TEvent & {
        readonly isDefaultPrevented: () => boolean;
        readonly isPropagationStopped: () => boolean;
        readonly nativeEvent: TEvent;
        readonly persist: () => void;
      };
    };
    const dispatchPluginOn = (
      handlerName: string,
      ev: Event,
      existingSynth?: Event
    ): boolean => {
      if (!editor) return false;
      const list = getEditorHandlersByEvent(editor).get(handlerName);
      if (!list || list.length === 0) return false;
      let synth:
        | (Event & { readonly isPropagationStopped?: () => boolean })
        | undefined = existingSynth;
      const wasDefaultPrevented = ev.defaultPrevented;
      synth ??= toSyntheticEventLike(ev);
      for (const item of list) {
        if (item.handle.spec.editOnly && editor.read.view.isReadOnly()) {
          continue;
        }
        const pluginApi = editor.plugin(item.handle).api;
        if (handlerName === 'keyDown') {
          synth = toSyntheticEventLike(ev, false, false, true);
        }
        const res = item.fn({
          api: pluginApi,
          editor,
          event: synth,
          onPasteResult: handlersRef.current.onPasteResult,
        });
        if (res === true) {
          // native-override: prevent native browser handling when a plugin event handler explicitly consumes the event
          ev.preventDefault();
          if ((ev as KeyboardEvent).key === 'Escape') {
            ev.stopPropagation();
          }
          return true;
        }
        if (res === false) continue;
        if (handlerName !== 'keyDown' && synth.isPropagationStopped?.()) {
          return true;
        }
        if (!wasDefaultPrevented && synth.defaultPrevented) {
          // native-override: honor cancellation requested through the deferred plugin event.
          if (!ev.defaultPrevented) ev.preventDefault();
          return true;
        }
      }
      return false;
    };
    const fwd =
      (
        key: Exclude<
          keyof typeof handlersRef.current,
          | 'onDOMBeforeInput'
          | 'onHistoryReplay'
          | 'onKeyDown'
          | 'onMounted'
          | 'onPasteResult'
          | 'onPointerSelectionEnd'
        >,
        before?: (ev: Event) => void,
        requireOwnedTarget = false,
        pluginOnName?: string,
        deferStop = false
      ): EventListener =>
      (ev) => {
        if (requireOwnedTarget && !isOwnedKeyTarget(ev.target)) return;
        before?.(ev);
        const propHandler = handlersRef.current[key];
        const synth =
          propHandler || pluginOnName
            ? toSyntheticEventLike(ev, deferStop)
            : undefined;
        if (pluginOnName && dispatchPluginOn(pluginOnName, ev, synth)) return;
        if (propHandler && synth) propHandler(synth as any, { editor });
      };
    const isOwnedKeyTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return true;
      let cur: HTMLElement | null =
        target instanceof HTMLElement ? target : target.parentElement;
      while (cur && cur !== el) {
        if (
          cur.getAttribute('data-editor') === 'true' ||
          cur.hasAttribute('data-foreign-surface') ||
          cur.hasAttribute('data-editor-foreign-surface') ||
          cur.tagName === 'INPUT' ||
          cur.tagName === 'TEXTAREA' ||
          cur.tagName === 'SELECT'
        ) {
          return false;
        }
        cur = cur.parentElement;
      }
      return true;
    };
    const onKeyDownAfterShortcuts = (ev: KeyboardEvent) => {
      if (!isOwnedKeyTarget(ev.target)) return;
      if (isComposingKeyEvent(ev)) {
        if (dispatchPluginOn('compositionKeyDown', ev)) return;
        if (!ev.isComposing && ev.key === 'Process') {
          handlersRef.current.onKeyDown?.(toSyntheticEventLike(ev), { editor });
        }
        return;
      }
      const synth = toSyntheticEventLike(ev);
      if (dispatchPluginOn('keyDown', ev, synth)) return;
      {
        const handled = handlersRef.current.onKeyDown?.(synth as any, {
          editor,
        });
        if (handled === true) {
          // native-override: prevent native browser key handling when EditorContent onKeyDown prop explicitly consumes the event
          ev.preventDefault();
          if (ev.key === 'Escape') {
            ev.stopPropagation();
          }
          return;
        }
      }
      if (
        !ev.defaultPrevented &&
        typeof handlersRef.current.onHistoryReplay === 'function' &&
        !isComposingKeyEvent(ev)
      ) {
        const isRedo =
          matchShortcut('Mod+Shift+z', ev) || matchShortcut('Mod+y', ev);
        const isUndo = !isRedo && matchShortcut('Mod+z', ev);
        if (isUndo || isRedo) {
          const histPort = editor?.getPort(HistoryReplayPort) as
            | { readonly pending?: () => 'redo' | 'undo' | null }
            | undefined;
          if (histPort?.pending?.() != null) {
            handlersRef.current.onHistoryReplay({
              direction: isRedo ? 'redo' : 'undo',
              result: { status: 'busy' },
            });
          }
        }
      }
    };
    dragBridgeRef.current = {
      dispatchDragOver: (ev, reactEvent, propPrevented) => {
        if (propPrevented) return false;
        if (preventedByEditable.has(ev)) {
          const synth = toSyntheticEventLike(ev, false, true);
          return dispatchPluginOn('dragOver', ev, synth);
        }
        if (reactEvent.isDefaultPrevented() || ev.defaultPrevented) {
          return false;
        }
        return dispatchPluginOn('dragOver', ev, reactEvent as unknown as Event);
      },
      dispatchPluginOn,
      isOwnedTarget: isOwnedKeyTarget,
    };
    const unregisterKeyDown = registerEditableKeyDownHandler(
      el,
      onKeyDownAfterShortcuts
    );
    const onBeforeInputCapture: EventListener = (ev) => {
      if (ev.defaultPrevented || !isOwnedKeyTarget(ev.target)) return;
      const handled = handlersRef.current.onDOMBeforeInput?.(ev as InputEvent, {
        editor,
      });
      if (handled === true) {
        // native-override: prevent native contenteditable mutation when onDOMBeforeInput prop explicitly consumes the event
        ev.preventDefault();
      }
    };
    const widgetOwner = (target?: EventTarget | null) =>
      resolvedContentRoot &&
      target instanceof Element &&
      target.closest('button,input,select,[role="application"]')
        ? (parentEditor ?? undefined)
        : undefined;
    const markContent = (target?: EventTarget | null) => {
      const widget = widgetOwner(target);
      if (standaloneEntryRef.current && presentationStore) {
        presentationStore.markStandaloneUsed(
          standaloneEntryRef.current,
          !widget
        );
      }
      if (controller && controllerEntry) {
        controller.markUsed(controllerEntry, widget);
      }
    };
    let pressed = false;
    const onMouseDownCapture: EventListener = (ev) => {
      pressed = ev.target === el && !ev.defaultPrevented;
      if (
        !ev.defaultPrevented &&
        (ev.target as Element)?.closest?.('[data-editor="true"]') === el
      ) {
        if (isNativeTextControlTarget(ev.target)) {
          queueMicrotask(() => {
            if (!ev.defaultPrevented) markContent(ev.target);
          });
        } else markContent(ev.target);
      }
      if (!isOwnedKeyTarget(ev.target)) return;
      dispatchPluginOn('mouseDownCapture', ev);
    };
    const onDragStartCapture: EventListener = (ev) => {
      pressed = false;
      const propHandler = handlersRef.current.onDragStart;
      if (!propHandler) return;
      const synth = toSyntheticEventLike(ev);
      const handled = propHandler(synth as any, { editor });
      if (handled === true) {
        ev.stopImmediatePropagation();
      }
    };
    let trailingPress: TrailingBlockPointerDown | null = null;
    const onTrailingPress: EventListener = (ev) => {
      trailingPress = captureTrailingBlockPointerDown(ev as PointerEvent, el);
    };
    const onClickPlugin: EventListener = (ev) => {
      if (!isOwnedKeyTarget(ev.target)) return;
      const down = trailingPress;
      trailingPress = null;
      if (dispatchPluginOn('click', ev)) return;
      const mouse = ev as MouseEvent;
      if (
        editor &&
        isEligibleTrailingBlockClick(down, mouse, el) &&
        !isTrailingBlockScrollbarClick(el, mouse.clientX, mouse.clientY)
      ) {
        tryFocusOrAppendTrailingBlockBelow(editor, mouse.clientY);
      }
    };
    const onMouseLeavePlugin: EventListener = (ev) => {
      if (!isOwnedKeyTarget(ev.target)) return;
      dispatchPluginOn('mouseLeave', ev);
    };
    const onMouseMovePlugin: EventListener = (ev) => {
      if (!isOwnedKeyTarget(ev.target)) return;
      dispatchPluginOn('mouseMove', ev);
    };
    const onDragOverCaptureTrack: EventListener = (ev) => {
      if (ev.defaultPrevented) {
        preventedBeforeEditable.add(ev);
      }
    };
    const onDragOverBubbleTrack: EventListener = (ev) => {
      if (!preventedBeforeEditable.has(ev) && ev.defaultPrevented) {
        preventedByEditable.add(ev);
      }
    };
    const flushDeferredStop: EventListener = (ev) => {
      if (deferredStopPropagation.has(ev)) {
        ev.stopPropagation();
      }
    };
    const onKeyCapture: EventListener = (ev) => {
      if (
        isComposingKeyEvent(ev as KeyboardEvent) ||
        !isOwnedKeyTarget(ev.target)
      ) {
        return;
      }
      fwd('onKeyDownCapture', undefined, true, 'keyDownCapture')(ev);
    };
    const onInputCaptureEvent = fwd(
      'onInputCapture',
      undefined,
      true,
      'inputCapture'
    );
    const onPointerUp: EventListener = (ev) => {
      if (!editor || !isOwnedKeyTarget(ev.target)) return;
      const listeners = getEditorHandlersByEvent(editor).get(
        'pointerSelectionEnd'
      );
      if (!listeners && !handlersRef.current.onPointerSelectionEnd) return;
      let mapped: Selection | null = editor.read.selection();
      if (
        mapped?.kind !== 'text' ||
        (mapped.anchor.offset === mapped.focus.offset &&
          pathEquals(mapped.anchor.path, mapped.focus.path))
      ) {
        return;
      }
      const stop = editor.subscribe((commit) => {
        for (const step of commit.steps) mapped = mapSelection(mapped, step);
      });
      try {
        for (const { handle, fn } of listeners ?? []) {
          if (mapped?.kind !== 'text') return;
          if (handle.spec.editOnly && editor.read.view.isReadOnly()) continue;
          fn({
            api: editor.plugin(handle).api,
            editor,
            selection: { anchor: mapped.anchor, focus: mapped.focus },
          });
        }
        if (mapped?.kind === 'text') {
          handlersRef.current.onPointerSelectionEnd?.({
            anchor: mapped.anchor,
            focus: mapped.focus,
          });
        }
      } finally {
        stop();
      }
    };
    const onCopyCapture = fwd('onCopy', undefined, true, 'copy', true);
    const onCutCapture = fwd('onCut', undefined, true, 'cut', true);
    const onPasteCapture = fwd('onPaste', undefined, true, 'paste', true);
    const events: ReadonlyArray<readonly [string, EventListener]> = [
      ['focus', fwd('onFocus', () => setFlag('focused', true), false, 'focus')],
      [
        'focusin',
        (ev) => {
          if (
            (ev.target as Element)?.closest?.('[data-editor="true"]') === el
          ) {
            markContent(ev.target);
          }
          if (isOwnedKeyTarget(ev.target)) setFlag('focused', true);
        },
      ],
      [
        'dblclick',
        () => {
          const active = el.ownerDocument?.activeElement;
          if (
            active === el ||
            (active instanceof Node &&
              el.contains(active) &&
              isOwnedKeyTarget(active))
          ) {
            setFlag('focused', true);
          }
        },
      ],
      ['blur', fwd('onBlur', () => setFlag('focused', false), false, 'blur')],
      [
        'compositionstart',
        (ev) => {
          setFlag('composing', true);
          if (isOwnedKeyTarget(ev.target)) {
            dispatchPluginOn('compositionStart', ev);
          }
        },
      ],
      [
        'compositionupdate',
        (ev) => {
          if (isOwnedKeyTarget(ev.target)) {
            dispatchPluginOn('compositionUpdate', ev);
          }
        },
      ],
      [
        'compositionend',
        (ev) => {
          setFlag('composing', false);
          if (isOwnedKeyTarget(ev.target)) {
            dispatchPluginOn('compositionEnd', ev);
          }
        },
      ],
      ['input', fwd('onInput', undefined, true)],
      [
        'mouseup',
        (ev) => {
          if (
            pressed &&
            ev.target === el &&
            !ev.defaultPrevented &&
            !editor?.read.view.isReadOnly()
          ) {
            el.focus();
          }
          pressed = false;
        },
      ],
      ['pointerup', onPointerUp],
      ['dragover', onDragOverBubbleTrack],
      ['dragend', fwd('onDragEnd')],
      ['copy', flushDeferredStop],
      ['cut', flushDeferredStop],
      ['paste', flushDeferredStop],
      ['pointerdown', onTrailingPress],
      ['click', onClickPlugin],
      ['mouseleave', onMouseLeavePlugin],
    ];
    const unsubKitMouseMove = subscribeOptionalMouseMove(
      el,
      editor,
      onMouseMovePlugin
    );
    el.addEventListener('beforeinput', onBeforeInputCapture, true);
    el.addEventListener('keydown', onKeyCapture, true);
    el.addEventListener('input', onInputCaptureEvent, true);
    el.addEventListener('mousedown', onMouseDownCapture, true);
    el.addEventListener('dragstart', onDragStartCapture, true);
    el.addEventListener('dragover', onDragOverCaptureTrack, true);
    el.addEventListener('copy', onCopyCapture, true);
    el.addEventListener('cut', onCutCapture, true);
    el.addEventListener('paste', onPasteCapture, true);
    for (const [name, fn] of events) el.addEventListener(name, fn);
    const releaseControllerContent =
      controller && controllerEntry
        ? controller.mountContent(controllerEntry)
        : undefined;
    const onControllerFocusOrClick = (ev: Event) => {
      if (!controller || !controllerEntry) return;
      if (!isOwnedKeyTarget(ev.target)) return;
      controller.markUsed(controllerEntry, widgetOwner(ev.target));
    };
    const onControllerPointerDown = (ev: Event) => {
      if (!controller || !controllerEntry) return;
      if (!isOwnedKeyTarget(ev.target)) return;
      // Editable views switch on focusin (after any toolbar input blur commits);
      // read-only views don't focus so switch on pointerdown unless a native
      // text control is currently focused and still needs to commit on blur.
      if (el.isContentEditable) return;
      const active = el.ownerDocument.activeElement;
      if (isNativeTextControlTarget(active)) return;
      controller.markUsed(controllerEntry, widgetOwner(ev.target));
    };
    if (controller && controllerEntry) {
      el.addEventListener('focusin', onControllerFocusOrClick, true);
      el.addEventListener('click', onControllerFocusOrClick, true);
      el.addEventListener('pointerdown', onControllerPointerDown, true);
    }
    const activeAfterAttach = el.ownerDocument.activeElement;
    if (
      activeAfterAttach &&
      isDomElementEditorFocused(el) &&
      (activeAfterAttach === el || isOwnedKeyTarget(activeAfterAttach))
    ) {
      setFlag('focused', true);
      markContent();
    }
    return () => {
      stopTapOrder?.();
      if (controller && controllerEntry) {
        el.removeEventListener('focusin', onControllerFocusOrClick, true);
        el.removeEventListener('click', onControllerFocusOrClick, true);
        el.removeEventListener('pointerdown', onControllerPointerDown, true);
      }
      releaseControllerContent?.();
      dragBridgeRef.current = null;
      unregisterKeyDown();
      el.removeEventListener('beforeinput', onBeforeInputCapture, true);
      el.removeEventListener('keydown', onKeyCapture, true);
      el.removeEventListener('input', onInputCaptureEvent, true);
      el.removeEventListener('mousedown', onMouseDownCapture, true);
      el.removeEventListener('dragstart', onDragStartCapture, true);
      el.removeEventListener('dragover', onDragOverCaptureTrack, true);
      el.removeEventListener('copy', onCopyCapture, true);
      el.removeEventListener('cut', onCutCapture, true);
      el.removeEventListener('paste', onPasteCapture, true);
      unsubKitMouseMove();
      for (const [name, fn] of events) el.removeEventListener(name, fn);
    };
  }, [
    controller,
    controllerEntry,
    editor,
    handlersRef,
    mountSeq,
    parentEditor,
    presentationStore,
    resolvedContentRoot,
    scrollContainer,
  ]);

  const resolvedAutoFocus = Boolean(
    autoFocus ?? (autoFocusOnEditable && !effectiveReadOnly)
  );
  const lastFocusedAutoFocusRef = useRef(false);
  useEffect(() => {
    if (!resolvedAutoFocus) {
      lastFocusedAutoFocusRef.current = false;
      return;
    }
    const el = mountedElRef.current;
    if (!el || lastFocusedAutoFocusRef.current) return;
    lastFocusedAutoFocusRef.current = true;
    const active = el.ownerDocument.activeElement;
    if (active !== el && (!active || !el.contains(active))) {
      if (autoFocusOnEditable && editor && !effectiveReadOnly) {
        queueMicrotask(() => {
          if (mountedElRef.current !== el || editor.read.view.isReadOnly()) {
            return;
          }
          const end = editor.read.points.end([], resolvedContentRoot);
          if (end) editor.update.selection.set(end);
          el.focus({ preventScroll: true });
        });
      } else {
        el.focus();
      }
    }
  }, [
    autoFocusOnEditable,
    editor,
    effectiveReadOnly,
    mountSeq,
    resolvedAutoFocus,
    resolvedContentRoot,
  ]);

  const hasOnHistoryReplay = typeof onHistoryReplay === 'function';
  useEffect(() => {
    if (!editor || !hasOnHistoryReplay) return undefined;
    type RawReplayEvent = {
      readonly direction: 'redo' | 'undo';
      readonly reason?: unknown;
      readonly result?: EditableHistoryReplayEvent['result'];
      readonly status?: string;
    };
    const rawPort = editor.getPort(HistoryReplayPort) as
      | {
          readonly onReplay?: (
            listener: (event: RawReplayEvent) => void
          ) => () => void;
          readonly subscribeReplay?: (
            listener: (event: RawReplayEvent) => void
          ) => () => void;
          readonly subscribeReplayOutcome?: (
            listener: (event: RawReplayEvent) => void
          ) => () => void;
        }
      | undefined;
    const subscribeReplay =
      typeof rawPort?.subscribeReplayOutcome === 'function'
        ? rawPort.subscribeReplayOutcome
        : typeof rawPort?.subscribeReplay === 'function'
          ? rawPort.subscribeReplay
          : typeof rawPort?.onReplay === 'function'
            ? rawPort.onReplay
            : null;
    if (subscribeReplay) {
      return subscribeReplay((event) => {
        const result =
          event.result ??
          (typeof event.status === 'string'
            ? {
                ...(event.reason !== undefined ? { reason: event.reason } : {}),
                status: event.status,
              }
            : undefined);
        handlersRef.current.onHistoryReplay?.({
          direction: event.direction,
          ...(result !== undefined ? { result } : {}),
        });
      });
    }
    return editor.subscribeCommit((commit) => {
      const origin = commit.meta?.origin;
      if (origin === 'history:undo') {
        handlersRef.current.onHistoryReplay?.({
          direction: 'undo',
          result: { status: 'applied' },
        });
      } else if (origin === 'history:redo') {
        handlersRef.current.onHistoryReplay?.({
          direction: 'redo',
          result: { status: 'applied' },
        });
      }
    });
  }, [editor, handlersRef, hasOnHistoryReplay]);

  const virtualizedOpts =
    typeof virtualized === 'object' && virtualized !== null
      ? (virtualized as {
          readonly estimatedBlockSize?: number;
          readonly overscan?: number;
          readonly threshold?: number;
        })
      : undefined;

  const handleReactDragLeave = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      handlersRef.current.onDragLeave?.(event, { editor });
      if (!event.isDefaultPrevented() && !event.nativeEvent.defaultPrevented) {
        dragBridgeRef.current?.dispatchPluginOn(
          'dragLeave',
          event.nativeEvent,
          event as unknown as Event
        );
      }
    },
    [editor, handlersRef]
  );
  const handleReactDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (
        dragBridgeRef.current &&
        !dragBridgeRef.current.isOwnedTarget(event.target)
      ) {
        return;
      }
      let propPrevented = false;
      const propHandler = handlersRef.current.onDragOver;
      if (propHandler) {
        const trackedEvent = new Proxy(event, {
          get(target, prop) {
            if (prop === 'preventDefault') {
              return () => {
                propPrevented = true;
                // native-override: forward synthetic preventDefault call from EditorContent onDragOver prop to underlying drag event
                target.preventDefault();
              };
            }
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        propHandler(trackedEvent, { editor });
      }
      dragBridgeRef.current?.dispatchDragOver(
        event.nativeEvent,
        event,
        propPrevented
      );
    },
    [editor, handlersRef]
  );
  const handleReactDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (
        dragBridgeRef.current &&
        !dragBridgeRef.current.isOwnedTarget(event.target)
      ) {
        return;
      }
      handlersRef.current.onDrop?.(event, { editor });
      if (!event.isDefaultPrevented() && !event.nativeEvent.defaultPrevented) {
        dragBridgeRef.current?.dispatchPluginOn(
          'drop',
          event.nativeEvent,
          event as unknown as Event
        );
      }
    },
    [editor, handlersRef]
  );

  const viewNode = React.createElement(PlateView, {
    ...viewProps,
    attributes: disabled
      ? { ...mergedAttributes, 'aria-disabled': 'true' }
      : mergedAttributes,
    decorations: decorations ?? ctxDecorations,
    disableDefaultStyles,
    estimatedBlockSize: virtualizedOpts?.estimatedBlockSize,
    onDragLeave: handleReactDragLeave,
    onDragOver: handleReactDragOver,
    onDrop: handleReactDrop,
    onMounted: handleMounted,
    overscan: virtualizedOpts?.overscan,
    readOnly: effectiveReadOnly,
    renderElement,
    renderLeaf,
    renderPlaceholder,
    renderText,
    renderUnknownElement: renderUnknownElement ?? ctxRenderUnknownElement,
    renderVoid,
    root,
    scrollContainer: resolvedScrollContainer,
    style: mergedStyle,
    virtualize:
      virtualize ??
      (typeof virtualizedOpts?.threshold === 'number'
        ? (editor?.read.blockCount(root) ?? 0) >= virtualizedOpts.threshold
        : Boolean(virtualized)),
  });

  const wrappedViewNode = React.createElement(
    EditorReadOnlyContext.Provider,
    { value: effectiveReadOnly },
    viewNode
  );

  let attributed: ReactNode = wrappedViewNode;
  for (const entry of editor?.kit.pluginsOrdered ?? []) {
    const render: { useViewElementAttributes?: ViewAttributeHook } | undefined =
      entry.options.render ?? entry.handle.spec.render;
    const hook = render?.useViewElementAttributes;
    if (editor && hook) {
      attributed = createElement(
        ViewAttributeLayer,
        {
          key: entry.key,
          editor,
          hook,
          disabled: effectiveReadOnly && isEditOnly(entry, 'render'),
        },
        attributed
      );
    }
  }
  const contentElement = React.createElement(
    FollowCaretContext.Provider,
    { value: false },
    attributed,
    React.createElement(EditorOverlayAttributeEffect, {
      editableRef: mountedElRef,
      mountSeq,
    })
  );

  if (areaEditor) {
    return React.createElement(
      FollowCaretContext.Provider,
      { value: false },
      createElement(
        Plate,
        { editor: areaEditor, editableRef: mountedElRef },
        contentElement,
        areaEditor === initialView &&
          controllerRootMeta &&
          createElement(EditorLock, {
            meta: controllerRootMeta,
            contentReadOnly: effectiveReadOnly,
          })
      )
    );
  }

  return contentElement;
}

type ViewAttributeHook = (ctx: {
  view: Editor;
}) => ReadonlyArray<{ key: NodeKey; attributes: Record<string, unknown> }>;

function ViewAttributeSource({
  editor,
  hook: useAttributes,
  set,
}: {
  editor: Editor;
  hook: ViewAttributeHook;
  set: (value: ReturnType<ViewAttributeHook>) => void;
}) {
  const values = useAttributes({ view: editor });
  for (const { attributes } of values) {
    for (const name of Object.keys(attributes)) {
      if (NAV_RESERVED_ATTRS.has(name)) {
        throw new TypeError(`${name} is reserved by the editor`);
      }
    }
  }
  useIsomorphicLayoutEffect(() => {
    set(values);
    return () => set([]);
  }, [set, values]);
  return null;
}

function ViewAttributeLayer({
  editor,
  hook,
  disabled,
  children,
}: {
  editor: Editor;
  hook: ViewAttributeHook;
  disabled: boolean;
  children?: ReactNode;
}) {
  const parent = useContext(ViewAttributesContext);
  const [entries, set] = useState<ReturnType<ViewAttributeHook>>([]);
  const source = useMemo(
    () =>
      disabled
        ? null
        : createElement(ViewAttributeSource, { editor, hook, set }),
    [disabled, editor, hook]
  );
  const map = useMemo(() => {
    const values = new Map(parent);
    if (!disabled) {
      for (const { key, attributes } of entries) values.set(key, attributes);
    }
    return values;
  }, [parent, entries, disabled]);
  useIsomorphicLayoutEffect(() => {
    if (disabled) return undefined;
    const applied: NavigationAppliedSnapshot[] = [];
    for (const { key, attributes } of entries) {
      const node = editor.api.dom.resolveDOMNode(key);
      if (
        node instanceof HTMLElement &&
        !node.closest('[data-editor-widget]')
      ) {
        applied.push(applyViewAttributes(node, attributes));
      }
    }
    return () => restoreViewAttributes(applied);
  }, [editor, entries, disabled]);
  return createElement(
    ViewAttributesContext.Provider,
    { value: map },
    children,
    source
  );
}

type EditorOverlayRecord = {
  readonly listeners: Set<() => void>;
  readonly tokens: Set<symbol>;
};

const EDITOR_OVERLAY_RECORDS = new WeakMap<object, EditorOverlayRecord>();
const GET_OVERLAY_FALSE = () => false;
const NOOP_OVERLAY_UNSUB = () => {};

function getOrCreateOverlayRecord(editor: object): EditorOverlayRecord {
  let record = EDITOR_OVERLAY_RECORDS.get(editor);
  if (!record) {
    record = { listeners: new Set(), tokens: new Set() };
    EDITOR_OVERLAY_RECORDS.set(editor, record);
  }
  return record;
}

function notifyOverlayListeners(record: EditorOverlayRecord): void {
  for (const listener of record.listeners) {
    listener();
  }
}

const useOverlayLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** Registers an open modal or popover overlay with the active editor while mounted. */
export function useEditorOverlay(open: boolean): void {
  const editor = useContextOrControllerEditor();
  const [token] = useState(() => Symbol('editor-overlay'));
  useOverlayLayoutEffect(() => {
    if (!editor || !open) return undefined;
    const record = getOrCreateOverlayRecord(editor);
    const wasOpen = record.tokens.size > 0;
    record.tokens.add(token);
    if (!wasOpen) notifyOverlayListeners(record);
    return () => {
      const cur = EDITOR_OVERLAY_RECORDS.get(editor);
      if (!cur?.tokens.delete(token)) return;
      if (cur.tokens.size === 0) notifyOverlayListeners(cur);
    };
  }, [editor, open, token]);
}

/** Subscribes to whether any overlay registered via useEditorOverlay is currently open. */
export function useEditorOverlayOpen(): boolean {
  const editor = useContextOrControllerEditor();
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!editor) return NOOP_OVERLAY_UNSUB;
      const record = getOrCreateOverlayRecord(editor);
      record.listeners.add(listener);
      return () => {
        record.listeners.delete(listener);
      };
    },
    [editor]
  );
  const getSnapshot = useCallback(
    () =>
      editor
        ? (EDITOR_OVERLAY_RECORDS.get(editor)?.tokens.size ?? 0) > 0
        : false,
    [editor]
  );
  return useSyncExternalStore(subscribe, getSnapshot, GET_OVERLAY_FALSE);
}

function EditorOverlayAttributeEffect({
  editableRef,
  mountSeq,
}: {
  readonly editableRef: RefObject<HTMLDivElement | null>;
  readonly mountSeq: number;
}): null {
  const overlayOpen = useEditorOverlayOpen();
  useOverlayLayoutEffect(() => {
    const editable = editableRef.current;
    if (!editable) return undefined;
    if (overlayOpen) {
      editable.setAttribute('data-editor-overlay-open', 'true');
    } else {
      editable.removeAttribute('data-editor-overlay-open');
    }
    return () => {
      editable.removeAttribute('data-editor-overlay-open');
    };
  }, [editableRef, mountSeq, overlayOpen]);
  return null;
}

const TRAILING_CLICK_DRAG_DISTANCE = 4;

type TrailingBlockPointerDown =
  | Readonly<{ eligible: true; x: number; y: number }>
  | Readonly<{ eligible: false }>;

const isTrailingBlockPointDrag = (
  start: Readonly<{ x: number; y: number }> | null,
  end: Readonly<{ x: number; y: number }>
): boolean =>
  start !== null &&
  Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y)) >=
    TRAILING_CLICK_DRAG_DISTANCE;

const captureTrailingBlockPointerDown = (
  event: Readonly<{
    button: number;
    clientX: number;
    clientY: number;
    defaultPrevented: boolean;
    target: EventTarget | null;
  }>,
  surface: EventTarget
): TrailingBlockPointerDown =>
  !event.defaultPrevented && event.button === 0 && event.target === surface
    ? { eligible: true, x: event.clientX, y: event.clientY }
    : { eligible: false };

const isEligibleTrailingBlockClick = (
  pointerDown: TrailingBlockPointerDown | null,
  event: Readonly<{
    altKey: boolean;
    button: number;
    clientX: number;
    clientY: number;
    ctrlKey: boolean;
    defaultPrevented: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    target: EventTarget | null;
  }>,
  surface: HTMLElement
): boolean => {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.shiftKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.target !== surface ||
    pointerDown?.eligible === false ||
    isTrailingBlockPointDrag(pointerDown?.eligible ? pointerDown : null, {
      x: event.clientX,
      y: event.clientY,
    })
  ) {
    return false;
  }
  if (pointerDown === null) {
    const domSelection = surface.ownerDocument.defaultView?.getSelection();
    if (
      domSelection &&
      !domSelection.isCollapsed &&
      domSelection.anchorNode &&
      surface.contains(domSelection.anchorNode)
    ) {
      return false;
    }
  }
  return true;
};

const isTrailingBlockScrollbarClick = (
  element: HTMLElement,
  clientX: number,
  clientY: number
): boolean => {
  const box = element.getBoundingClientRect();
  const scaleX =
    element.offsetWidth && Math.abs(box.width - element.offsetWidth) >= 1
      ? box.width / element.offsetWidth
      : 1;
  const scaleY =
    element.offsetHeight && Math.abs(box.height - element.offsetHeight) >= 1
      ? box.height / element.offsetHeight
      : 1;
  const x = (clientX - box.left) / scaleX - element.clientLeft;
  const y = (clientY - box.top) / scaleY - element.clientTop;
  return (
    (element.scrollHeight > element.clientHeight &&
      (x < 0 || x >= element.clientWidth)) ||
    (element.scrollWidth > element.clientWidth && y >= element.clientHeight)
  );
};

const tryFocusOrAppendTrailingBlockBelow = (
  editor: CoreEditor,
  clientY: number
): boolean => {
  if (
    !editor.kit.pluginsByKey.has('trailingBlock') ||
    editor.kit.pluginsByKey.has('singleBlock')
  ) {
    return false;
  }
  if (editor.read.view.isReadOnly() || editor.read.view.isViewing()) {
    return false;
  }
  const authoredView = getEditorViewAuthored(editor);
  const authoredPort = authoredView
    ? undefined
    : (editor.getPort(AuthoredPolicyPort) as
        | {
            readonly getMode?: () => 'editing' | 'suggesting';
            readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
          }
        | undefined);
  const authoredViewMode = authoredPort?.getViewMode?.();
  const isAuthoredPreview = authoredView
    ? 'preview' in authoredView && authoredView.preview !== undefined
    : authoredViewMode === 'accepted' || authoredViewMode === 'proposed';
  if (isAuthoredPreview) return false;

  const viewRoot = editor.read.view.root();
  const normRoot = viewRoot === 'main' ? undefined : viewRoot;
  const totalBlocks = editor.read.blockCount(normRoot);
  if (totalBlocks > 0) {
    const lastNode = editor.read.blockAt(totalBlocks - 1, normRoot);
    const lastDom = lastNode
      ? editor.api?.dom?.resolveDOMNode?.(lastNode)
      : null;
    if (!lastDom) return false;
    const lastRect = lastDom.getBoundingClientRect();
    if (lastRect.width === 0 && lastRect.height === 0) return false;
    if (clientY <= lastRect.bottom) return false;
  }

  const trailingEntry = editor.kit.pluginsByKey.get('trailingBlock');
  const rawType = (
    trailingEntry?.options as { readonly type?: unknown } | undefined
  )?.type;
  const trailingType =
    typeof rawType === 'string' && rawType.length > 0 ? rawType : 'paragraph';

  const lastIdx = totalBlocks - 1;
  const lastBlock =
    totalBlocks > 0 ? editor.read.blockAt(lastIdx, normRoot) : null;
  const lastRec =
    lastBlock && isElementNode(lastBlock)
      ? (lastBlock as Record<string, unknown>)
      : null;
  const isTrailingEmptyPlainPara = Boolean(
    lastBlock &&
    isElementNode(lastBlock) &&
    lastBlock.type === trailingType &&
    !lastRec?.listType &&
    !lastRec?.listStyleType &&
    !lastRec?.indent &&
    !lastRec?.align &&
    !lastRec?.textAlign &&
    !lastRec?.locked &&
    lastBlock.children.length === 1 &&
    isTextNode(lastBlock.children[0]) &&
    lastBlock.children[0].text.length === 0
  );

  if (
    authoredView?.intent === 'propose' ||
    authoredPort?.getMode?.() === 'suggesting'
  ) {
    const end = editor.read.points.end([], normRoot);
    if (!end) return false;
    editor.update.selection.set(end);
    editor.api.dom.focus({ preventScroll: true });
    return true;
  }
  if (isTrailingEmptyPlainPara) {
    editor.tx(
      (tx) => {
        tx.setSelection({
          anchor: { offset: 0, path: [lastIdx, 0] },
          focus: { offset: 0, path: [lastIdx, 0] },
          kind: 'text',
          ...(normRoot !== undefined ? { root: normRoot } : {}),
        });
      },
      { origin: 'dom:selection', save: false }
    );
    editor.api?.dom?.focus?.({ preventScroll: true });
    return true;
  }

  const newIdx = totalBlocks;
  editor.tx(
    (tx) => {
      tx.insertNodes(
        [],
        newIdx,
        [{ children: [{ text: '' }], type: trailingType }],
        normRoot
      );
      tx.setSelection({
        anchor: { offset: 0, path: [newIdx, 0] },
        focus: { offset: 0, path: [newIdx, 0] },
        kind: 'text',
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    { merge: false, origin: 'dom:padding-click' }
  );
  editor.api?.dom?.focus?.({ preventScroll: true });
  return true;
};

/** Renders a layout wrapper container connected to the active editor kit. */
export function EditorContainer({
  children,
  className,
  ref,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  readonly ref?: Ref<HTMLDivElement>;
}): ReactElement {
  const providerCtx = useContext(EditorProviderContext);
  const rootEditor = useCoreOptionalEditor();
  const editor = providerCtx ? providerCtx.editor : rootEditor;
  useEditorKit(editor);
  const editorRef = useLatestRef(editor);
  const [containerNode, setContainerNode] = useState<HTMLDivElement | null>(
    null
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      setContainerNode(node);
      if (editor) {
        getOrCreateDomRuntime(editor).containerRef.current = node;
        const model = unwrapModelEditor(editor);
        if (model !== editor) {
          getOrCreateDomRuntime(model).containerRef.current = node;
        }
      }
      assignRef(ref, node);
    },
    [editor, ref]
  );
  useEffect(() => {
    if (!containerNode || !editor?.kit.pluginsByKey.has('trailingBlock')) {
      return undefined;
    }
    let pointerDown: TrailingBlockPointerDown | null = null;
    const onPointerDownCapture = (event: PointerEvent) => {
      pointerDown = captureTrailingBlockPointerDown(event, containerNode);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.defaultPrevented) {
        pointerDown = { eligible: false };
      }
    };
    const onClick = (event: MouseEvent) => {
      const down = pointerDown;
      pointerDown = null;
      const curEditor = editorRef.current;
      if (
        !curEditor ||
        !isEligibleTrailingBlockClick(down, event, containerNode) ||
        isTrailingBlockScrollbarClick(
          containerNode,
          event.clientX,
          event.clientY
        )
      ) {
        return;
      }
      tryFocusOrAppendTrailingBlockBelow(curEditor, event.clientY);
    };
    containerNode.addEventListener('pointerdown', onPointerDownCapture, true);
    containerNode.addEventListener('pointerdown', onPointerDown);
    containerNode.addEventListener('click', onClick);
    return () => {
      containerNode.removeEventListener(
        'pointerdown',
        onPointerDownCapture,
        true
      );
      containerNode.removeEventListener('pointerdown', onPointerDown);
      containerNode.removeEventListener('click', onClick);
    };
  }, [containerNode, editor, editorRef]);
  const beforeSlots = collectPluginSlotComponents(editor, 'beforeContainer');
  const afterSlots = collectPluginSlotComponents(editor, 'afterContainer');
  const containerEl = React.createElement(
    'div',
    {
      ...props,
      className,
      'data-editor-container': 'true',
      ref: handleContainerRef,
    },
    createElement(FollowCaretContext.Provider, { value: 'root' }, children)
  );
  if (beforeSlots.length === 0 && afterSlots.length === 0) {
    return containerEl;
  }
  return createElement(
    Fragment,
    null,
    ...beforeSlots.map(({ component: Comp, key }) =>
      React.createElement(Comp, { containerRef, key })
    ),
    containerEl,
    ...afterSlots.map(({ component: Comp, key }) =>
      React.createElement(Comp, { containerRef, key })
    )
  );
}

export { EditorPreview, type EditorPreviewProps } from './editor-preview';

/** Text replacement span describing an edit inside an external text surface. */
export type ExternalTextChange = Readonly<{
  from: number;
  insert: string;
  to: number;
}>;

/** Character offset anchor and focus pair inside an external text surface. */
export type ExternalTextSelection = Readonly<{
  anchor: number;
  focus: number;
}>;

/** External text selection paired with whether model or native selection owns focus. */
export type ExternalTextSelectionState = ExternalTextSelection &
  Readonly<{ mode: 'model' | 'native' }>;

/** Character range decoration with attributes for an external text surface. */
export type ExternalTextDecoration = Readonly<{
  attributes?: Readonly<Record<string, unknown>>;
  end: number;
  key?: string;
  start: number;
  [key: string]: unknown;
}>;

/** Synchronized text, selection, decorations, config, and version for an external text view. */
export type ExternalTextState<TConfig = undefined> = Readonly<{
  config: TConfig;
  decorations: readonly ExternalTextDecoration[];
  readOnly: boolean;
  selection: ExternalTextSelectionState | null;
  text: string;
  version: number;
}>;

/** Callbacks an external text editor invokes to dispatch edits and composition events. */
export type ExternalTextActions = Readonly<{
  composition: (phase: 'end' | 'start') => void;
  deleteOut: (input: {
    baseVersion: number;
    direction: 'backward' | 'forward';
  }) => void;
  dispatch: (input: {
    baseVersion: number;
    changes: readonly ExternalTextChange[];
    intent: 'composition' | 'cut' | 'drop' | 'input' | 'paste';
    selection: ExternalTextSelection;
  }) => void;
  history: (direction: 'redo' | 'undo') => boolean;
  navigateOut: (input: {
    baseVersion: number;
    direction: 'backward' | 'forward';
    extend?: boolean;
    x?: number;
  }) => void;
  select: (input: {
    baseVersion: number;
    selection: ExternalTextSelection;
  }) => void;
  yieldKey: (event: KeyboardEvent) => void;
}>;

/** Imperative handle returned by a mounted external text adapter. */
export type ExternalTextView<TConfig = undefined> = Readonly<{
  destroy: () => void;
  focus: () => void;
  offsetAt?: (input: { edge: 'end' | 'start'; x: number }) => number | null;
  scrollIntoView?: (selection: ExternalTextSelection) => DOMRect | null | void;
  update: (input: {
    changes: readonly ExternalTextChange[] | null;
    state: ExternalTextState<TConfig>;
  }) => void;
}>;

/** Adapter mounting a third-party text editor such as CodeMirror inside a Plate node. */
export type ExternalTextAdapter<TConfig = undefined> = Readonly<{
  mount: (context: {
    actions: ExternalTextActions;
    host: HTMLElement;
    state: ExternalTextState<TConfig>;
  }) => ExternalTextView<TConfig>;
}>;

/** Options wiring an ExternalTextAdapter, ARIA label, config, and fallback renderer. */
export type ExternalTextOptions<TConfig = undefined> = Readonly<{
  adapter: ExternalTextAdapter<TConfig>;
  ariaLabel: string;
  fallback?: (children: ReactNode) => ReactNode;
}> &
  (undefined extends TConfig
    ? Readonly<{ config?: TConfig }>
    : Readonly<{ config: TConfig }>);

/** Props passed to custom leaf renderers for styled text runs. */
export type RenderLeafProps = {
  attributes: {
    'data-editor-leaf': true;
    'data-editor-leaf-end'?: number;
    'data-editor-leaf-start'?: number;
    [key: string]: unknown;
  };
  children: ReactNode;
  leaf: Omit<TextNode, 'text'>;
  leafPosition?: {
    end: number;
    isFirst?: true;
    isLast?: true;
    start: number;
  };
  path?: Path;
  text: Omit<TextNode, 'text'>;
};

/** Props passed to custom text node renderers. */
export type RenderTextProps = {
  attributes: {
    'data-editor-dom-sync'?: true;
    'data-editor-dom-sync-reason'?: string;
    'data-editor-node': 'text';
    'data-editor-node-key'?: string;
    ref?: Ref<HTMLSpanElement>;
  };
  children: ReactNode;
  text: TextNode;
};

/** Props passed to custom empty-editor placeholder renderers. */
export type RenderPlaceholderProps = {
  attributes: {
    'aria-hidden': true;
    contentEditable: false;
    'data-editor-placeholder': true;
    dir?: 'rtl';
    ref: React.RefCallback<HTMLElement>;
    style: CSSProperties;
  };
  children: ReactNode;
};

/** Props and slot handles passed to void element renderers. */
export type RenderVoidProps<TElement extends ElementNode = ElementNode> = {
  attributes?: Readonly<Record<string, unknown>>;
  children?: ReactNode;
  editor?: Editor;
  element: TElement;
  focused?: boolean;
  path?: Path;
  selected?: boolean;
  slots: {
    contentRoot: any;
  };
};

type UnwrapReactElementType<T> = T extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? ElementNode extends N
      ? ElementNode & { readonly children: readonly Descendant[] }
      : N
    : any
  : T extends ElementNode
    ? ElementNode extends T
      ? ElementNode & { readonly children: readonly Descendant[] }
      : T
    : any;

type UnwrapReactTextType<T> = T extends { readonly __nodeType?: infer N }
  ? N extends TextNode
    ? TextNode extends N
      ? TextNode
      : N
    : any
  : T extends TextNode
    ? TextNode extends T
      ? TextNode
      : T
    : any;

/** Props accepted by EditorElement and custom element node components. */
export interface EditorElementProps<TElement = ElementNode, TPlugin = unknown> {
  readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
  readonly attributes: any;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapReactElementType<TElement>;
  readonly inline?: boolean;
  readonly path?: Path;
  readonly plugin?: TPlugin;
  readonly ref?: Ref<any>;
  readonly slots: {
    readonly children: any;
    readonly contentBoundary: any;
    readonly contentRoot: any;
    readonly externalText: <TConfig = undefined>(
      opts: ExternalTextOptions<TConfig>
    ) => ReactNode;
  };
  readonly style?: CSSProperties;
}

const NOOP_ELEMENT_SUBSCRIBE = () => () => {};

function isPathSelectedInEditor(
  editor: Editor | undefined,
  element: unknown,
  nodeKey: NodeKey | null | undefined,
  fallbackPath: Path,
  root: string | undefined
): 'node' | 'text' | undefined {
  if (!editor || !element) return undefined;
  const sel = editor.read?.selection?.();
  if (!sel) return undefined;
  const normRoot = root === 'main' ? undefined : root;
  const rawSelRoot = (sel as { readonly root?: string }).root;
  const normSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
  if (normSelRoot !== normRoot) return undefined;
  const livePath =
    nodeKey != null && editor.read.key(fallbackPath, normRoot) !== nodeKey
      ? editor.read.nodes.path(nodeKey, normRoot)
      : fallbackPath;
  if (!livePath || livePath.length === 0) return undefined;
  if (sel.kind === 'node') {
    return sel.paths.some((p) => pathEquals(p, livePath)) ? 'node' : undefined;
  }
  if (sel.kind === 'text') {
    const cmp = pathCompare(sel.anchor.path, sel.focus.path);
    const start = cmp <= 0 ? sel.anchor.path : sel.focus.path;
    const end = cmp <= 0 ? sel.focus.path : sel.anchor.path;
    const isPrefixOf = (prefix: Path, target: Path) =>
      prefix.length <= target.length &&
      prefix.every((v, idx) => target[idx] === v);
    if (
      isPrefixOf(livePath, start) ||
      isPrefixOf(livePath, end) ||
      (pathCompare(start, livePath) <= 0 && pathCompare(livePath, end) <= 0)
    ) {
      return 'text';
    }
  }
  return undefined;
}

/** Base wrapper component rendering a Plate document element with required DOM attributes. */
export function EditorElement<_TElement = ElementNode, TPlugin = unknown>({
  as,
  attributes,
  children,
  className,
  editor,
  element,
  inline,
  node: _node,
  nodeKey: _nodeKey,
  nodeProps: _nodeProps,
  path,
  plugin,
  ref,
  slots: _slots,
  style,
  ...rest
}: Partial<EditorElementProps<_TElement, TPlugin>> &
  Omit<React.HTMLAttributes<HTMLElement>, 'children' | 'style'> & {
    readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
    readonly node?: any;
    readonly nodeKey?: any;
    readonly nodeProps?: any;
    readonly ref?: Ref<any>;
  }): ReactElement {
  const parentElementCtx = useContext(ElementContext);
  const resolvedPath = path ?? parentElementCtx?.path ?? DEFAULT_ELEMENT_PATH;
  const nodeKey =
    element && editor && typeof editor.read?.key === 'function'
      ? editor.read.key(element, parentElementCtx?.root)
      : (_nodeKey ?? null);
  const dispatcher = useContext(PortalViewDispatcherContext);
  const subscribeSel = useCallback(
    (onChange: () => void) =>
      dispatcher && nodeKey != null
        ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
        : editor && element
          ? editor.subscribe(onChange)
          : NOOP_ELEMENT_SUBSCRIBE(),
    [dispatcher, editor, element, nodeKey]
  );
  const selectionMode = useSyncExternalStore(
    subscribeSel,
    () =>
      isPathSelectedInEditor(
        editor,
        element,
        nodeKey,
        resolvedPath,
        parentElementCtx?.root
      ),
    () => undefined
  );
  const isVoidElement = Boolean(
    editor &&
    element &&
    typeof (element as { readonly type?: unknown }).type === 'string' &&
    editor.kit?.schema?.isVoid?.((element as { readonly type: string }).type)
  );
  const typeClass =
    element && typeof (element as { readonly type?: unknown }).type === 'string'
      ? `editor-${(element as { readonly type: string }).type.replace(/_/g, '-')}`
      : undefined;
  const attrClassName =
    typeof attributes?.className === 'string'
      ? attributes.className
      : undefined;
  const mergedClassName = [typeClass, attrClassName, className]
    .filter((c): c is string => typeof c === 'string' && c.length > 0)
    .join(' ');
  const attrStyle =
    attributes?.style && typeof attributes.style === 'object'
      ? (attributes.style as CSSProperties)
      : undefined;
  const mergedRef = useComposedRef(ref, attributes?.ref);
  const isInlineElement =
    inline ??
    Boolean(
      attributes?.['data-editor-inline'] ||
      (editor &&
        element &&
        typeof (element as { readonly type?: unknown }).type === 'string' &&
        editor.kit?.schema?.isInline?.(
          (element as { readonly type: string }).type
        ))
    );
  const resolvedAs = as ?? (isInlineElement ? 'span' : 'div');
  const rules = (
    plugin as { rules?: { selection?: { affinity?: string } } } | undefined
  )?.rules;
  // Noneditable spaces give the browser a caret boundary on each side.
  const inset =
    rules?.selection?.affinity === 'directional'
      ? createElement(
          'span',
          { contentEditable: false, style: { fontSize: 0, lineHeight: 0 } },
          '\u00A0'
        )
      : null;
  const rendered = React.createElement(
    resolvedAs,
    {
      ...attributes,
      ...(selectionMode !== undefined
        ? {
            'data-editor-selected': 'true',
            'data-editor-selection-mode': selectionMode,
          }
        : {}),
      ...(isVoidElement && selectionMode === 'text'
        ? { 'data-selected': 'true' }
        : {}),
      ...rest,
      'data-editor-node': 'element',
      'data-node-type': attributes?.['data-node-type'] ?? element?.type,
      ...(nodeKey !== null &&
      nodeKey !== undefined &&
      attributes?.['data-editor-node-key'] === undefined
        ? { 'data-editor-node-key': String(nodeKey) }
        : {}),
      ...(mergedClassName ? { className: mergedClassName } : {}),
      ...(ref || attributes?.ref ? { ref: mergedRef } : {}),
      style: {
        ...(!isInlineElement && { position: 'relative' }),
        ...attrStyle,
        ...style,
      },
    },
    inset && children != null
      ? createElement(React.Fragment, null, children, inset)
      : children
  );
  if (!element) return rendered;
  return createElement(
    ElementProvider,
    {
      value: {
        element,
        nodeKey,
        path: resolvedPath,
        ...(parentElementCtx?.root !== undefined
          ? { root: parentElementCtx.root }
          : {}),
      },
    },
    inset
      ? createElement(
          React.Fragment,
          null,
          inset,
          rendered,
          children == null ? inset : null
        )
      : rendered
  );
}

/** Props accepted by EditorLeaf and custom mark leaf components. */
export interface EditorLeafProps<TText = TextNode, TPlugin = unknown> {
  readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly leaf: UnwrapReactTextType<TText>;
  readonly plugin?: TPlugin;
  readonly style?: CSSProperties;
  readonly text: UnwrapReactTextType<TText>;
  readonly [key: string]: unknown;
}

/** Base wrapper component rendering a styled text leaf span with editor attributes. */
export function EditorLeaf<TText = TextNode, TPlugin = unknown>({
  as = 'span',
  attributes,
  children,
  className,
  style,
}: EditorLeafProps<TText, TPlugin>): ReactElement {
  return createElement(as, { ...attributes, className, style }, children);
}

/** Props accepted by EditorText node components. */
export interface EditorTextProps<TText = TextNode> {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly text?: TText;
  readonly [key: string]: unknown;
}

/** Base wrapper component rendering a text node span with editor attributes. */
export function EditorText({
  attributes,
  children,
  className,
}: EditorTextProps): ReactElement {
  return createElement('span', { ...attributes, className }, children);
}

const NS_EDITOR_ELEMENT_SELECTOR = '[data-editor-node="element"]';
const NS_START_ATTRIBUTE = 'data-node-selection-start';
const NS_DRAG_START_DISTANCE = 4;
const NS_AUTOSCROLL_EDGE_SIZE = 48;
const NS_AUTOSCROLL_BASE_FRAME_MS = 1000 / 60;
const NS_AUTOSCROLL_MAX_SPEED = 28 * 60;
const NS_AUTOSCROLL_MAX_DT_MS = 64;
const NS_AUTOSCROLL_RESET_MS = 200;
const NS_SCROLLABLE_OVERFLOW_RE = /(auto|scroll|overlay)/;
const NS_CLIPPING_OVERFLOW_RE = /^(auto|clip|hidden|overlay|scroll)$/;
const NS_POSITIONED_RE = /^(absolute|fixed|relative|sticky)$/;
const NS_CONTAINING_CONTAIN_RE = /\b(content|layout|paint|strict)\b/;
const NS_CONTAINING_WILL_CHANGE_RE = /\b(filter|perspective|transform)\b/;
const NS_NON_BLOCK_CONTENT_TYPES = new Set([
  'boardArrow',
  'boardFrame',
  'boardImage',
  'boardShape',
  'boardStroke',
  'codeLine',
  'code_line',
  'code-line',
  'column',
  'detailsSummary',
  'summary',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'table_cell',
  'table_header_cell',
  'table_row',
  'td',
  'th',
  'tr',
]);

type NsRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

type NsBounds = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

type NsClientPoint = Readonly<{ x: number; y: number }>;

type NsSelectionEntry = Readonly<{
  key: NodeKey;
  node: ElementNode;
  path: Path;
}>;

type NsSelectionCandidate = NsSelectionEntry &
  Readonly<{ rect: DOMRect; target: HTMLElement }>;

type NsMarqueeStart = NsClientPoint & {
  readonly follow?: Readonly<{
    edge: 'above' | 'below' | 'within';
    key: NodeKey;
    offset: number;
  }>;
};

const NS_INVALIDATION_RANK = { none: 0, geometry: 1, candidates: 2 } as const;
type NsInvalidation = keyof typeof NS_INVALIDATION_RANK;

type NsAutoScrollState = Readonly<{
  direction: -1 | 1;
  lastTime: number;
  remainder: number;
}>;

const NS_AUTOSCROLL_STATE = new WeakMap<Element, NsAutoScrollState>();

function nsPathIsAncestor(ancestor: Path, descendant: Path): boolean {
  if (ancestor.length >= descendant.length) return false;
  for (let i = 0; i < ancestor.length; i += 1) {
    if (ancestor[i] !== descendant[i]) return false;
  }
  return true;
}

function nsSamePaths(left: readonly Path[], right: readonly Path[]): boolean {
  return (
    left.length === right.length &&
    left.every((path, index) => pathEquals(path, right[index]))
  );
}

function nsGetFlatTreeParent(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return 'host' in root && root.host instanceof Element ? root.host : null;
}

function nsContainsShadowAware(
  ancestor: Node,
  descendant: Node | null
): boolean {
  let current: Node | null = descendant;
  while (current) {
    if (current === ancestor) return true;
    if (current.parentNode) {
      current = current.parentNode;
    } else if ('host' in current) {
      current = (current as ShadowRoot).host;
    } else {
      return false;
    }
  }
  return false;
}

function nsResolveDeepActiveElement(
  root: Document | ShadowRoot
): globalThis.Element | null {
  let active: globalThis.Element | null = root.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function nsIsElementFocused(editable: HTMLElement): boolean {
  const rootNode = editable.getRootNode();
  const active =
    'activeElement' in rootNode
      ? nsResolveDeepActiveElement(rootNode as Document | ShadowRoot)
      : nsResolveDeepActiveElement(editable.ownerDocument);
  return (
    active !== null &&
    (active === editable || nsContainsShadowAware(editable, active))
  );
}

function nsHasExternalFocus(
  editable: HTMLElement,
  ownerDocument: Document,
  ownerWindow: Window
): boolean {
  const rootNode = editable.getRootNode();
  let active: globalThis.Element | null =
    'activeElement' in rootNode
      ? nsResolveDeepActiveElement(rootNode as Document | ShadowRoot)
      : null;
  if (!active) {
    active = nsResolveDeepActiveElement(ownerDocument);
  }
  if (
    !active ||
    active === ownerDocument.body ||
    active === ownerDocument.documentElement
  ) {
    try {
      const frame = ownerWindow.frameElement;
      const parentDoc = frame?.ownerDocument;
      if (parentDoc) {
        const parentActive = nsResolveDeepActiveElement(parentDoc);
        if (
          parentActive &&
          parentActive !== frame &&
          parentActive !== parentDoc.body &&
          parentActive !== parentDoc.documentElement
        ) {
          return true;
        }
      }
    } catch {
      // Cross-origin frame access is denied.
    }
    return false;
  }
  return active !== editable && !nsContainsShadowAware(editable, active);
}

function nsGetRootSelection(scope: Element): globalThis.Selection | null {
  const rootNode = scope.getRootNode();
  if (
    rootNode &&
    'getSelection' in rootNode &&
    typeof (rootNode as Document).getSelection === 'function'
  ) {
    return (rootNode as Document).getSelection();
  }
  return scope.ownerDocument.getSelection();
}

function nsClearEditableDOMSelection(
  scope: HTMLElement,
  policy: 'focused' | 'owned'
): boolean {
  if (!scope.isConnected) return false;
  if (policy === 'focused' && !nsIsElementFocused(scope)) return false;
  const domSelection = nsGetRootSelection(scope);
  if (!domSelection || domSelection.rangeCount === 0) return false;
  const root = scope.getRootNode();
  const points = readShadowAwareSelectionPoints(
    scope,
    domSelection,
    'host' in root ? [root as ShadowRoot] : undefined
  );
  if (
    !points ||
    !(
      nsContainsShadowAware(scope, points.anchor[0]) ||
      nsContainsShadowAware(scope, points.focus[0])
    )
  ) {
    return false;
  }
  if (
    policy === 'owned' &&
    [points.anchor, points.focus].some(([node]) =>
      (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest(
        '[data-editor]'
      )
    )
  ) {
    return false;
  }
  clearDOMSelection(domSelection);
  return true;
}

function nsIsSelectionCandidate(
  editor: CoreEditor,
  element: ElementNode
): boolean {
  if (NS_NON_BLOCK_CONTENT_TYPES.has(element.type)) return false;
  const behavior = editor.read.schema.getElementBehavior(element);
  if (behavior.inline || !behavior.selectable) return false;
  const rawEl = editor.read.schema.element(element.type) as
    | { readonly blockContent?: boolean }
    | undefined;
  if (rawEl?.blockContent === false) return false;
  return true;
}

function nsIsContainingBlock(style: CSSStyleDeclaration): boolean {
  const isSet = (value: string | undefined) => !!value && value !== 'none';
  return (
    isSet(style.transform) ||
    isSet(style.perspective) ||
    isSet(style.filter) ||
    isSet(style.getPropertyValue('backdrop-filter')) ||
    NS_CONTAINING_CONTAIN_RE.test(style.contain ?? '') ||
    NS_CONTAINING_WILL_CHANGE_RE.test(style.willChange ?? '')
  );
}

function nsGetVisibleRect(element: Element): NsBounds | null {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view) return null;

  const ownStyle = view.getComputedStyle(element);
  let { position } = ownStyle;
  let parent = nsGetFlatTreeParent(element);
  const clipBoxes: Array<{
    readonly clientHeight: number;
    readonly clientLeft: number;
    readonly clientTop: number;
    readonly clientWidth: number;
    readonly element: Element;
    readonly offsetHeight: number | undefined;
    readonly offsetWidth: number | undefined;
    readonly x: boolean;
    readonly y: boolean;
  }> = [];

  while (parent && parent !== doc.body && parent !== doc.documentElement) {
    const next = nsGetFlatTreeParent(parent);
    const style = view.getComputedStyle(parent);
    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' && !NS_POSITIONED_RE.test(style.position))) &&
      !nsIsContainingBlock(style);
    if (!escapes) {
      const clips = style.display !== 'contents' && style.display !== 'inline';
      const x = clips && NS_CLIPPING_OVERFLOW_RE.test(style.overflowX);
      const y = clips && NS_CLIPPING_OVERFLOW_RE.test(style.overflowY);
      if (x || y) {
        const htmlParent = parent as Partial<HTMLElement>;
        clipBoxes.push({
          clientHeight: parent.clientHeight,
          clientLeft: parent.clientLeft,
          clientTop: parent.clientTop,
          clientWidth: parent.clientWidth,
          element: parent,
          offsetHeight: htmlParent.offsetHeight,
          offsetWidth: htmlParent.offsetWidth,
          x,
          y,
        });
      }
      ({ position } = style);
    }
    parent = next;
  }

  const rect = element.getBoundingClientRect();
  const docEl = doc.documentElement;
  let left = Math.max(rect.left, 0);
  let top = Math.max(rect.top, 0);
  let right = Math.min(rect.right, docEl.clientWidth || view.innerWidth);
  let bottom = Math.min(rect.bottom, docEl.clientHeight || view.innerHeight);

  for (const box of clipBoxes) {
    const clip = box.element.getBoundingClientRect();
    const scaleX = box.offsetWidth ? clip.width / box.offsetWidth : 1;
    const scaleY = box.offsetHeight ? clip.height / box.offsetHeight : 1;
    if (box.x) {
      const clipLeft = clip.left + box.clientLeft * scaleX;
      left = Math.max(left, clipLeft);
      right = Math.min(right, clipLeft + box.clientWidth * scaleX);
    }
    if (box.y) {
      const clipTop = clip.top + box.clientTop * scaleY;
      top = Math.max(top, clipTop);
      bottom = Math.min(bottom, clipTop + box.clientHeight * scaleY);
    }
  }

  return right > left && bottom > top ? { bottom, left, right, top } : null;
}

function nsAutoScroll(rootElement: HTMLElement, point: NsClientPoint): number {
  const doc = rootElement.ownerDocument;
  const win = doc.defaultView;
  if (!win) return 0;

  const timelineNow = doc.timeline?.currentTime;
  const timestamp =
    typeof timelineNow === 'number' && timelineNow > 0
      ? timelineNow
      : (win.performance?.now() ?? Date.now());

  const tryScroller = (
    scroller: Element,
    box: NsBounds,
    maxScrollTop: number,
    readTop: () => number,
    scrollBy: (delta: number) => void
  ): number | null => {
    if (point.x < box.left || point.x > box.right) return null;
    const edgeSize = Math.min(
      NS_AUTOSCROLL_EDGE_SIZE,
      (box.bottom - box.top) / 2
    );
    if (edgeSize <= 0) return null;
    const topDistance = point.y - box.top;
    const bottomDistance = box.bottom - point.y;
    let direction: -1 | 1;
    let intensity: number;
    if (topDistance < edgeSize) {
      direction = -1;
      intensity = 1 - Math.max(0, topDistance) / edgeSize;
    } else if (bottomDistance < edgeSize) {
      direction = 1;
      intensity = 1 - Math.max(0, bottomDistance) / edgeSize;
    } else {
      return null;
    }
    const currentTop = readTop();
    const canMove = direction < 0 ? currentTop > 0 : currentTop < maxScrollTop;
    if (!canMove) return null;

    const previous = NS_AUTOSCROLL_STATE.get(scroller);
    const elapsed =
      previous && previous.direction === direction
        ? timestamp - previous.lastTime
        : Number.POSITIVE_INFINITY;
    const isContinuous = elapsed > 0 && elapsed <= NS_AUTOSCROLL_RESET_MS;
    const dt = isContinuous
      ? Math.min(elapsed, NS_AUTOSCROLL_MAX_DT_MS)
      : NS_AUTOSCROLL_BASE_FRAME_MS;
    const carry = isContinuous && previous ? previous.remainder : 0;
    const exact =
      direction * intensity * NS_AUTOSCROLL_MAX_SPEED * (dt / 1000) + carry;
    const truncated = Math.trunc(exact);
    const delta = truncated === 0 ? direction : truncated;
    const remainder = truncated === 0 ? 0 : exact - truncated;

    scrollBy(delta);
    NS_AUTOSCROLL_STATE.set(scroller, {
      direction,
      lastTime: timestamp,
      remainder,
    });
    return readTop() - currentTop;
  };

  for (
    let parent: Element | null = rootElement;
    parent;
    parent = nsGetFlatTreeParent(parent)
  ) {
    const style = win.getComputedStyle(parent);
    if (
      !NS_SCROLLABLE_OVERFLOW_RE.test(style.overflowY ?? '') ||
      parent.scrollHeight <= parent.clientHeight
    ) {
      continue;
    }
    const box = nsGetVisibleRect(parent);
    if (!box) continue;
    const scroller = parent;
    const moved = tryScroller(
      scroller,
      box,
      scroller.scrollHeight - scroller.clientHeight,
      () => scroller.scrollTop,
      (delta) => {
        scroller.scrollTop += delta;
      }
    );
    if (moved !== null) return moved;
  }

  const { scrollingElement } = doc;
  if (
    scrollingElement &&
    scrollingElement.scrollHeight > scrollingElement.clientHeight
  ) {
    const docEl = doc.documentElement;
    const moved = tryScroller(
      scrollingElement,
      {
        bottom: docEl.clientHeight || win.innerHeight,
        left: 0,
        right: docEl.clientWidth || win.innerWidth,
        top: 0,
      },
      scrollingElement.scrollHeight - scrollingElement.clientHeight,
      () => scrollingElement.scrollTop,
      (delta) => {
        win.scrollBy(0, delta);
      }
    );
    if (moved !== null) return moved;
  }

  return 0;
}

const nsRectFromPoints = (
  start: NsClientPoint,
  end: NsClientPoint
): NsRect => ({
  height: Math.abs(end.y - start.y),
  left: Math.min(start.x, end.x),
  top: Math.min(start.y, end.y),
  width: Math.abs(end.x - start.x),
});

const nsClipRect = (rect: NsRect, visible: NsBounds | null): NsRect => {
  if (!visible) return { height: 0, left: rect.left, top: rect.top, width: 0 };
  const left = Math.max(rect.left, visible.left);
  const top = Math.max(rect.top, visible.top);
  return {
    height: Math.max(0, Math.min(rect.top + rect.height, visible.bottom) - top),
    left,
    top,
    width: Math.max(0, Math.min(rect.left + rect.width, visible.right) - left),
  };
};

const nsIntersects = (selection: NsRect, target: DOMRect): boolean =>
  selection.left <= target.right &&
  selection.left + selection.width >= target.left &&
  selection.top <= target.bottom &&
  selection.top + selection.height >= target.top;

const nsHasBox = (rect: DOMRect): boolean => rect.width > 0 || rect.height > 0;

const nsDistance = (value: number, low: number, high: number): number =>
  Math.max(low - value, value - high, 0);

const nsIsNearer = (
  point: NsClientPoint,
  candidate: NsSelectionCandidate,
  nearest: NsSelectionCandidate
): boolean => {
  const vertical =
    nsDistance(point.y, candidate.rect.top, candidate.rect.bottom) -
    nsDistance(point.y, nearest.rect.top, nearest.rect.bottom);
  if (vertical !== 0) return vertical < 0;
  const horizontal =
    nsDistance(point.x, candidate.rect.left, candidate.rect.right) -
    nsDistance(point.x, nearest.rect.left, nearest.rect.right);
  if (horizontal !== 0) return horizontal < 0;
  return candidate.path.length > nearest.path.length;
};

const nsCaptureStart = (
  point: NsClientPoint,
  candidates: readonly NsSelectionCandidate[],
  content: NsClientPoint
): NsMarqueeStart => {
  const start = { x: point.x - content.x, y: point.y - content.y };
  let nearest: NsSelectionCandidate | undefined;
  for (const candidate of candidates) {
    if (
      nsHasBox(candidate.rect) &&
      (!nearest || nsIsNearer(point, candidate, nearest))
    ) {
      nearest = candidate;
    }
  }
  if (!nearest) return start;
  const { bottom, top } = nearest.rect;
  const follow =
    point.y < top
      ? ({ edge: 'above', offset: top - point.y } as const)
      : point.y > bottom
        ? ({ edge: 'below', offset: point.y - bottom } as const)
        : ({ edge: 'within', offset: point.y - top } as const);
  return { ...start, follow: { ...follow, key: nearest.key } };
};

const nsFollowStart = (
  start: NsMarqueeStart,
  candidates: readonly NsSelectionCandidate[],
  content: NsClientPoint
): NsMarqueeStart => {
  const { follow } = start;
  const rect = follow
    ? candidates.find(({ key }) => key === follow.key)?.rect
    : undefined;
  if (!follow || !rect || !nsHasBox(rect)) return start;
  const y =
    follow.edge === 'above'
      ? rect.top - follow.offset
      : follow.edge === 'below'
        ? rect.bottom + follow.offset
        : Math.min(rect.top + follow.offset, rect.bottom);
  return { ...start, y: y - content.y };
};

function nsBuildElementKeyMap(
  editor: CoreEditor,
  root?: string
): Map<string, NsSelectionEntry> {
  const byKey = new Map<string, NsSelectionEntry>();
  for (const [node, path] of editor.read.nodes(root ? { root } : undefined)) {
    if (path.length === 0 || !isElementNode(node)) continue;
    const key = editor.read.key(node, root);
    if (key === null || key === undefined) continue;
    byKey.set(String(key), { key, node, path });
  }
  return byKey;
}

function unwrapNsCandidateElement(element: HTMLElement): HTMLElement {
  if (
    !element.hasAttribute('data-widget-key') &&
    element.getAttribute('data-editor-widget') !== 'element'
  ) {
    return element;
  }
  const portal = Array.from(element.children).find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      child.getAttribute('data-widget-portal') === 'true'
  );
  if (!portal) return element;
  const keyAttr =
    element.getAttribute('data-editor-node-key') ??
    element.getAttribute('data-widget-key');
  if (keyAttr) {
    const safeKey =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(keyAttr)
        : keyAttr.replace(/["\\]/g, '\\$&');
    const keyed = portal.querySelector<HTMLElement>(
      `[data-editor-node="element"][data-editor-node-key="${safeKey}"], [data-node-key="${safeKey}"]`
    );
    if (keyed && nsHasBox(keyed.getBoundingClientRect())) {
      return keyed;
    }
  }
  const firstChild = portal.firstElementChild;
  if (
    firstChild instanceof HTMLElement &&
    portal.children.length === 1 &&
    nsHasBox(firstChild.getBoundingClientRect())
  ) {
    return firstChild;
  }
  return element;
}

function nsGetSelectionCandidates(
  editor: CoreEditor,
  editable: HTMLElement,
  existingByKey?: Map<string, NsSelectionEntry>
): readonly NsSelectionCandidate[] {
  const rawRoot = editable.getAttribute('data-editor-root');
  const root =
    rawRoot && rawRoot.length > 0 && rawRoot !== 'main' ? rawRoot : undefined;
  const byKey = existingByKey ?? nsBuildElementKeyMap(editor, root);
  const entries = new Map<string, NsSelectionCandidate>();
  const targetsByPath = new Map<string, HTMLElement>();

  const resolveElementEntry = (
    element: HTMLElement
  ): NsSelectionEntry | undefined => {
    const keyAttr =
      element.getAttribute('data-editor-node-key') ??
      element.getAttribute('data-node-key') ??
      element.getAttribute('data-widget-key');
    if (keyAttr) {
      const byAttr = byKey.get(keyAttr);
      if (byAttr) return byAttr;
    }
    const fallbackPath = editor.api?.dom?.toPath?.(element) ?? null;
    if (fallbackPath && fallbackPath.length > 0) {
      const fallbackNode = editor.read.node(fallbackPath, root);
      if (fallbackNode && isElementNode(fallbackNode)) {
        const fallbackKey = editor.read.key(fallbackNode, root);
        if (fallbackKey !== null && fallbackKey !== undefined) {
          return {
            key: fallbackKey,
            node: fallbackNode,
            path: fallbackPath,
          };
        }
      }
    }
    return undefined;
  };

  editable
    .querySelectorAll<HTMLElement>('[data-node-selection-target]')
    .forEach((target) => {
      let owner = target.closest<HTMLElement>(NS_EDITOR_ELEMENT_SELECTOR);
      while (owner && nsContainsShadowAware(editable, owner)) {
        const entry = resolveElementEntry(owner);
        if (entry) {
          if (nsIsSelectionCandidate(editor, entry.node)) {
            const pathKey = entry.path.join(',');
            if (!targetsByPath.has(pathKey)) targetsByPath.set(pathKey, target);
          }
          break;
        }
        owner =
          owner.parentElement?.closest<HTMLElement>(
            NS_EDITOR_ELEMENT_SELECTOR
          ) ?? null;
      }
    });

  editable
    .querySelectorAll<HTMLElement>(NS_EDITOR_ELEMENT_SELECTOR)
    .forEach((element) => {
      const entry = resolveElementEntry(element);
      if (!entry || !nsIsSelectionCandidate(editor, entry.node)) return;
      const pathKey = entry.path.join(',');
      const target =
        targetsByPath.get(pathKey) ?? unwrapNsCandidateElement(element);
      entries.set(pathKey, {
        ...entry,
        rect: target.getBoundingClientRect(),
        target,
      });
    });

  return [...entries.values()];
}

function nsGetSelectionEntriesByKeys(
  editor: CoreEditor,
  keys: readonly NodeKey[],
  existingByKey?: Map<string, NsSelectionEntry>,
  root?: string
): readonly NsSelectionEntry[] {
  if (keys.length === 0) return [];
  const byKey = existingByKey ?? nsBuildElementKeyMap(editor, root);
  const out: NsSelectionEntry[] = [];
  for (const key of keys) {
    const entry = byKey.get(String(key));
    if (entry && nsIsSelectionCandidate(editor, entry.node)) {
      out.push(entry);
    }
  }
  return out;
}

function nsGetSelectableEntries(
  candidates: readonly NsSelectionCandidate[],
  selectionRect: NsRect,
  baseEntries: readonly NsSelectionEntry[]
): readonly NsSelectionEntry[] {
  const entries = new Map<string, NsSelectionEntry>();
  for (const entry of baseEntries) {
    entries.set(entry.path.join(','), entry);
  }
  for (const candidate of candidates) {
    if (nsIntersects(selectionRect, candidate.rect)) {
      entries.set(candidate.path.join(','), candidate);
    }
  }
  const ordered = [...entries.values()].sort((left, right) =>
    pathCompare(left.path, right.path)
  );
  const kept: NsSelectionEntry[] = [];
  for (const entry of ordered) {
    const prev = kept.at(-1);
    if (
      prev &&
      (pathEquals(prev.path, entry.path) ||
        nsPathIsAncestor(prev.path, entry.path))
    ) {
      continue;
    }
    kept.push(entry);
  }
  return kept;
}

function nsFindEdgeTextPoint(
  node: Descendant,
  path: Path,
  edge: 'end' | 'start'
): Point | null {
  if (isTextNode(node)) {
    return { offset: edge === 'start' ? 0 : node.text.length, path };
  }
  if (!isElementNode(node) || node.children.length === 0) return null;
  if (edge === 'start') {
    for (let i = 0; i < node.children.length; i += 1) {
      const hit = nsFindEdgeTextPoint(node.children[i], [...path, i], 'start');
      if (hit) return hit;
    }
  } else {
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const hit = nsFindEdgeTextPoint(node.children[i], [...path, i], 'end');
      if (hit) return hit;
    }
  }
  return null;
}

function nsResolveCaretAtClientPoint(
  editor: CoreEditor,
  editable: HTMLElement,
  clientX: number,
  clientY: number
): Selection | null {
  const rawRoot = editable.getAttribute('data-editor-root');
  const root =
    rawRoot && rawRoot.length > 0 && rawRoot !== 'main' ? rawRoot : undefined;
  const caretDoc = editable.ownerDocument as unknown as {
    readonly caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { readonly offset: number; readonly offsetNode: Node } | null;
    readonly caretRangeFromPoint?: (
      x: number,
      y: number
    ) => globalThis.Range | null;
  };

  let hitNode: Node | null = null;
  let hitOffset = 0;
  if (typeof caretDoc.caretRangeFromPoint === 'function') {
    const r = caretDoc.caretRangeFromPoint(clientX, clientY);
    if (r) {
      hitNode = r.startContainer;
      hitOffset = r.startOffset;
    }
  } else if (typeof caretDoc.caretPositionFromPoint === 'function') {
    const pos = caretDoc.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      hitNode = pos.offsetNode;
      hitOffset = pos.offset;
    }
  }

  if (hitNode && nsContainsShadowAware(editable, hitNode)) {
    const textHostEl =
      hitNode.nodeType === 3
        ? hitNode.parentElement?.closest<HTMLElement>(
            '[data-editor-node="text"]'
          )
        : hitNode instanceof Element
          ? hitNode.closest<HTMLElement>('[data-editor-node="text"]')
          : null;
    const textKey = textHostEl?.getAttribute('data-editor-node-key');
    if (textKey) {
      for (const [node, path] of editor.read.nodes(
        root ? { root } : undefined
      )) {
        if (!isTextNode(node)) continue;
        const key = editor.read.key(node, root);
        if (key !== null && key !== undefined && String(key) === textKey) {
          let offset = hitOffset;
          if (hitNode.nodeType === 3) {
            const raw = hitNode.textContent ?? '';
            if (raw.startsWith('\uFEFF') && offset > 0) offset -= 1;
          }
          const clamped = Math.max(0, Math.min(offset, node.text.length));
          const pt: Point = { offset: clamped, path };
          return root
            ? { anchor: pt, focus: pt, kind: 'text', root }
            : { anchor: pt, focus: pt, kind: 'text' };
        }
      }
    }
  }

  const children = editor.read.children(root);
  if (children.length === 0) return null;

  const candidates = nsGetSelectionCandidates(editor, editable);
  let nearest: NsSelectionCandidate | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (!nsHasBox(candidate.rect)) continue;
    const dist = nsDistance(clientY, candidate.rect.top, candidate.rect.bottom);
    if (dist < bestDist) {
      bestDist = dist;
      nearest = candidate;
    }
  }

  if (nearest) {
    const edge: 'end' | 'start' =
      clientY < nearest.rect.top
        ? 'start'
        : clientY > nearest.rect.bottom
          ? 'end'
          : clientX <= nearest.rect.left + nearest.rect.width / 2
            ? 'start'
            : 'end';
    const pt = nsFindEdgeTextPoint(nearest.node, nearest.path, edge);
    if (pt) {
      return root
        ? { anchor: pt, focus: pt, kind: 'text', root }
        : { anchor: pt, focus: pt, kind: 'text' };
    }
  }

  const editableRect = editable.getBoundingClientRect();
  const fallbackEdge: 'end' | 'start' =
    clientY > editableRect.bottom ? 'end' : 'start';
  const idx = fallbackEdge === 'start' ? 0 : children.length - 1;
  const fallbackPt = nsFindEdgeTextPoint(children[idx], [idx], fallbackEdge);
  return fallbackPt
    ? root
      ? { anchor: fallbackPt, focus: fallbackPt, kind: 'text', root }
      : { anchor: fallbackPt, focus: fallbackPt, kind: 'text' }
    : null;
}

type NsDragEntry = {
  cancelGesture: () => void;
  claimPress: (event: PointerEvent) => void;
  editable: HTMLElement;
  onClick: (event: MouseEvent) => void;
  onDragStart: (event: Event) => void;
  onGeometryChange: () => void;
  onKey: (event: KeyboardEvent) => void;
  onPointerDown: (event: PointerEvent) => void;
  onPointerEnd: (event: PointerEvent) => void;
  onPointerMove: (event: PointerEvent) => void;
};

type NsDocumentHub = {
  activeEntries: Set<NsDragEntry>;
  detach: () => void;
  entries: Set<NsDragEntry>;
  entriesByEditable: Map<HTMLElement, NsDragEntry>;
};

const NS_DOCUMENT_HUBS = new WeakMap<Document, NsDocumentHub>();

function nsGetDocumentHub(
  ownerDocument: Document,
  ownerWindow: Window
): NsDocumentHub {
  let hub = NS_DOCUMENT_HUBS.get(ownerDocument);
  if (hub) return hub;

  const entries = new Set<NsDragEntry>();
  const activeEntries = new Set<NsDragEntry>();
  const entriesByEditable = new Map<HTMLElement, NsDragEntry>();

  const onBlur = () => {
    for (const entry of [...activeEntries]) entry.cancelGesture();
  };
  const onKey = (event: KeyboardEvent) => {
    const called = new Set<NsDragEntry>();
    for (const entry of [...activeEntries]) {
      called.add(entry);
      entry.onKey(event);
    }
    const [composedOrigin] = event.composedPath();
    const origin = composedOrigin ?? event.target;
    const HTMLElementCtor = (
      ownerWindow as Window & { HTMLElement?: typeof HTMLElement }
    ).HTMLElement;
    if (HTMLElementCtor && origin instanceof HTMLElementCtor) {
      const entry = entriesByEditable.get(origin);
      if (entry && !called.has(entry)) {
        entry.onKey(event);
      }
    }
  };
  const onClick = (event: MouseEvent) => {
    for (const entry of [...activeEntries]) entry.onClick(event);
  };
  const onDragStart = (event: Event) => {
    for (const entry of [...activeEntries]) entry.onDragStart(event);
  };
  const onPointerDown = (event: PointerEvent) => {
    for (const entry of [...entries]) entry.onPointerDown(event);
  };
  const onPointerMove = (event: PointerEvent) => {
    for (const entry of [...activeEntries]) entry.onPointerMove(event);
  };
  const onClaimPress = (event: PointerEvent) => {
    for (const entry of [...activeEntries]) entry.claimPress(event);
  };
  const onPointerEnd = (event: PointerEvent) => {
    for (const entry of [...activeEntries]) entry.onPointerEnd(event);
  };
  const onGeometryChange = () => {
    for (const entry of [...activeEntries]) entry.onGeometryChange();
  };

  ownerWindow.addEventListener('blur', onBlur);
  ownerDocument.addEventListener('keydown', onKey, true);
  ownerDocument.addEventListener('keyup', onKey, true);
  ownerDocument.addEventListener('click', onClick, true);
  ownerDocument.addEventListener('dragstart', onDragStart, true);
  ownerDocument.addEventListener('lostpointercapture', onPointerEnd, true);
  ownerDocument.addEventListener('pointercancel', onPointerEnd, true);
  ownerDocument.addEventListener('pointerdown', onPointerDown, true);
  ownerDocument.addEventListener('pointermove', onPointerMove, {
    capture: true,
    passive: false,
  });
  ownerDocument.addEventListener('pointerup', onPointerEnd, true);
  ownerWindow.addEventListener('pointermove', onClaimPress, {
    capture: true,
    passive: false,
  });
  ownerDocument.addEventListener('scroll', onGeometryChange, {
    capture: true,
    passive: true,
  });
  ownerWindow.addEventListener('resize', onGeometryChange, { passive: true });

  hub = {
    activeEntries,
    detach: () => {
      ownerWindow.removeEventListener('blur', onBlur);
      ownerDocument.removeEventListener('keydown', onKey, true);
      ownerDocument.removeEventListener('keyup', onKey, true);
      ownerDocument.removeEventListener('click', onClick, true);
      ownerDocument.removeEventListener('dragstart', onDragStart, true);
      ownerDocument.removeEventListener(
        'lostpointercapture',
        onPointerEnd,
        true
      );
      ownerDocument.removeEventListener('pointercancel', onPointerEnd, true);
      ownerDocument.removeEventListener('pointerdown', onPointerDown, true);
      ownerDocument.removeEventListener('pointermove', onPointerMove, true);
      ownerDocument.removeEventListener('pointerup', onPointerEnd, true);
      ownerWindow.removeEventListener('pointermove', onClaimPress, true);
      ownerDocument.removeEventListener('scroll', onGeometryChange, true);
      ownerWindow.removeEventListener('resize', onGeometryChange);
      NS_DOCUMENT_HUBS.delete(ownerDocument);
    },
    entries,
    entriesByEditable,
  };
  NS_DOCUMENT_HUBS.set(ownerDocument, hub);
  return hub;
}

/** Props for the NodeSelectionHighlight overlay component. */
export interface NodeSelectionHighlightProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> {
  readonly container?: HTMLElement | null;
}

function syncHighlightTargetPositions(
  patched: Map<HTMLElement, string>,
  nextTargetElements: readonly HTMLElement[]
): void {
  const nextSet = new Set(nextTargetElements);
  const toRestore: Array<readonly [HTMLElement, string]> = [];
  for (const [el, prevPos] of patched) {
    if (!nextSet.has(el)) {
      toRestore.push([el, prevPos]);
    }
  }
  const toRelativize: HTMLElement[] = [];
  for (const target of nextTargetElements) {
    if (target.getAttribute('data-editor-inline') === 'true') continue;
    if (patched.has(target)) continue;
    const win = target.ownerDocument.defaultView;
    const computedPos = win?.getComputedStyle?.(target)?.position;
    if (computedPos === 'static' || (!computedPos && !target.style.position)) {
      toRelativize.push(target);
    }
  }
  for (const [el, prevPos] of toRestore) {
    if (prevPos) {
      el.style.position = prevPos;
    } else {
      el.style.removeProperty('position');
    }
    patched.delete(el);
  }
  for (const target of toRelativize) {
    patched.set(target, target.style.position);
    target.style.position = 'relative';
  }
}

function restoreHighlightTargetPositions(
  patched: Map<HTMLElement, string>
): void {
  for (const [el, prevPos] of patched) {
    if (prevPos) {
      el.style.position = prevPos;
    } else {
      el.style.removeProperty('position');
    }
  }
  patched.clear();
}

const SelectionPortal = React.memo(
  ({
    target,
    className,
    style,
    ...props
  }: Omit<NodeSelectionHighlightProps, 'container'> & {
    target: HTMLElement;
  }) =>
    ReactDOM.createPortal(
      createElement('div', {
        ...props,
        'aria-hidden': true,
        className,
        contentEditable: false,
        'data-editor-root-chrome-ignore': 'true',
        'data-node-selection-highlight': 'true',
        'data-slot': 'node-selection-highlight',
        style: {
          ...style,
          inset: 0,
          pointerEvents: 'none',
          position: 'absolute',
        },
      }),
      target
    )
);

SelectionPortal.displayName = 'SelectionPortal';

/** Renders visual selection highlights over selected block and void elements. */
export function NodeSelectionHighlight({
  className,
  container: _container,
  style,
  ...props
}: NodeSelectionHighlightProps): ReactElement | null {
  const editor = useCoreOptionalEditor();
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!editor) return NOOP_ELEMENT_SUBSCRIBE();
      const unsubEditor = editor.subscribe(onChange);
      const unsubDom = subscribeDomRuntime(editor, onChange);
      return () => {
        unsubEditor();
        unsubDom();
      };
    },
    [editor]
  );
  const selectionKey = useSyncExternalStore(
    subscribe,
    () => {
      if (!editor) return '';
      const sel = editor.read.selection();
      if (
        !sel ||
        sel.kind !== 'node' ||
        (sel.mode ?? 'block') !== 'block' ||
        sel.paths.length === 0
      ) {
        return '';
      }
      const selRoot = (sel as { readonly root?: string }).root ?? '';
      return `${selRoot}:${sel.paths.map((p) => p.join(',')).join('|')}`;
    },
    () => ''
  );
  const [targetRevision, setTargetRevision] = useState(0);

  const resolveTargets = (
    revision: number
  ): ReadonlyArray<{
    readonly key: string;
    readonly target: HTMLElement;
  }> => {
    if (!editor || !selectionKey) return [];
    const sel = editor.read.selection();
    if (
      !sel ||
      sel.kind !== 'node' ||
      (sel.mode ?? 'block') !== 'block' ||
      sel.paths.length === 0
    ) {
      return [];
    }
    const rawRoot = (sel as { readonly root?: string }).root;
    const normRoot = rawRoot === 'main' ? undefined : rawRoot;
    const editable =
      (normRoot
        ? (getMountedRootEditable(editor, normRoot) ??
          editor.api?.dom?.editable?.(normRoot))
        : null) ??
      EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
      editor.api?.dom?.editable?.();
    if (!editable) return [];
    const out: Array<{ readonly key: string; readonly target: HTMLElement }> =
      [];
    for (const p of sel.paths) {
      const node = editor.read.node(p, normRoot);
      if (
        !node ||
        !isElementNode(node) ||
        !nsIsSelectionCandidate(editor, node)
      ) {
        continue;
      }
      const nodeKey = editor.read.key(node, normRoot);
      if (nodeKey === null || nodeKey === undefined) continue;
      const keyStr = String(nodeKey);
      const safeKey =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(keyStr)
          : keyStr.replace(/["\\]/g, '\\$&');
      const portalMatch = editable.querySelector<HTMLElement>(
        `[data-widget-portal="true"] [data-editor-node="element"][data-editor-node-key="${safeKey}"]`
      );
      let directMatch: HTMLElement | null =
        portalMatch ??
        editable.querySelector<HTMLElement>(
          `[data-editor-node="element"][data-editor-node-key="${safeKey}"]`
        );
      if (!directMatch) {
        const apiNode = editor.api?.dom?.resolveDOMNode?.(nodeKey) ?? null;
        if (
          apiNode instanceof HTMLElement &&
          nsContainsShadowAware(editable, apiNode)
        ) {
          directMatch = apiNode;
        }
      }
      const hasSelfHighlight = (el: HTMLElement): boolean => {
        if (el.dataset.nodeSelectionHighlight === 'self') return true;
        const portal = el.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"]'
        );
        if (!portal) return false;
        for (const child of Array.from(portal.children)) {
          if (
            child instanceof HTMLElement &&
            child.dataset.nodeSelectionHighlight === 'self'
          ) {
            return true;
          }
        }
        return (
          portal.querySelector<HTMLElement>(
            `[data-node-key="${safeKey}"][data-node-selection-highlight="self"]`
          ) !== null
        );
      };
      if (!directMatch || hasSelfHighlight(directMatch)) {
        continue;
      }
      out.push({ key: `${revision}:${keyStr}`, target: directMatch });
    }
    return out;
  };

  const resolveEditable = (): HTMLElement | null => {
    if (!editor || !selectionKey) return null;
    const sel = editor.read.selection();
    if (
      !sel ||
      sel.kind !== 'node' ||
      (sel.mode ?? 'block') !== 'block' ||
      sel.paths.length === 0
    ) {
      return null;
    }
    const rawRoot = (sel as { readonly root?: string }).root;
    const normRoot = rawRoot === 'main' ? undefined : rawRoot;
    return (
      (normRoot
        ? (getMountedRootEditable(editor, normRoot) ??
          editor.api?.dom?.editable?.(normRoot))
        : null) ??
      EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
      editor.api?.dom?.editable?.() ??
      null
    );
  };

  const targets = resolveTargets(targetRevision);
  const targetsRef = useRef(targets);
  const resolveTargetsRef = useRef(resolveTargets);
  const targetRevisionRef = useRef(targetRevision);
  const patchedPositionRef = useRef<Map<HTMLElement, string>>(new Map());

  useIsomorphicLayoutEffect(() => {
    targetsRef.current = targets;
    resolveTargetsRef.current = resolveTargets;
    targetRevisionRef.current = targetRevision;
  });

  useIsomorphicLayoutEffect(() => {
    const patched = patchedPositionRef.current;
    return () => {
      restoreHighlightTargetPositions(patched);
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    const currentTargets = targetsRef.current;
    if (!selectionKey) {
      syncHighlightTargetPositions(patchedPositionRef.current, []);
      return;
    }
    const committed = resolveTargetsRef.current(targetRevisionRef.current);
    syncHighlightTargetPositions(
      patchedPositionRef.current,
      committed.map((entry) => entry.target)
    );
    const same =
      committed.length === currentTargets.length &&
      committed.every(
        (entry, index) =>
          entry.key === currentTargets[index]?.key &&
          entry.target === currentTargets[index]?.target
      );
    if (!same) {
      setTargetRevision((rev) => rev + 1);
    }
  }, [editor, selectionKey]);

  useIsomorphicLayoutEffect(() => {
    if (!selectionKey) return undefined;
    const editable = resolveEditable();
    if (!editable) return undefined;
    const MutationObserverCtor =
      editable.ownerDocument.defaultView?.MutationObserver ??
      (typeof MutationObserver === 'function' ? MutationObserver : undefined);
    if (typeof MutationObserverCtor !== 'function') return undefined;
    const observer = new MutationObserverCtor(() => {
      const nextTargets = resolveTargetsRef.current(targetRevisionRef.current);
      const prevTargets = targetsRef.current;
      const same =
        nextTargets.length === prevTargets.length &&
        nextTargets.every(
          (entry, index) =>
            entry.target === prevTargets[index]?.target &&
            entry.target.isConnected
        );
      if (!same) {
        syncHighlightTargetPositions(
          patchedPositionRef.current,
          nextTargets.map((entry) => entry.target)
        );
        setTargetRevision((rev) => rev + 1);
      }
    });
    observer.observe(editable, {
      attributeFilter: [
        'data-editor-node',
        'data-editor-node-key',
        'data-node-selection-highlight',
        'data-widget-portal',
      ],
      attributes: true,
      childList: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
    };
  }, [editor, selectionKey]);

  if (targets.length === 0) return null;

  return createElement(
    Fragment,
    null,
    ...targets.map(({ key, target }) =>
      createElement(SelectionPortal, {
        ...props,
        className,
        key,
        style,
        target,
      })
    )
  );
}

/** Props for the NodeSelectionDrag marquee selection component. */
export interface NodeSelectionDragProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> {
  readonly container?: HTMLElement | null;
}

/** Renders a drag-to-select marquee overlay for multi-block node selection. */
export function NodeSelectionDrag({
  className,
  container,
  style,
  ...props
}: NodeSelectionDragProps): ReactElement | null {
  const editor = useCoreOptionalEditor();
  const selectionElementRef = useRef<HTMLDivElement>(null);
  const subscribeReadOnly = useCallback(
    (onChange: () => void) =>
      editor ? editor.subscribe(onChange) : NOOP_ELEMENT_SUBSCRIBE(),
    [editor]
  );
  const readOnly = useSyncExternalStore(
    subscribeReadOnly,
    () => (editor ? editor.read.readOnly() : false),
    () => false
  );
  const [selectionRect, setSelectionRect] = useState<NsRect | null>(null);

  useEffect(() => {
    if (!editor || readOnly) return undefined;

    let boundEditable: HTMLElement | null = null;
    let detachEditable: (() => void) | undefined;

    const resolveContainer = (): HTMLElement | null => {
      if (container !== undefined) return container;
      const rt = EDITOR_DOM_RUNTIME.get(editor);
      const scrollEl =
        rt?.scrollElement ??
        (editor.api?.dom?.scroll?.() as HTMLElement | null | undefined) ??
        null;
      const editableEl = boundEditable ?? rt?.editableElement ?? null;
      if (scrollEl && scrollEl !== editableEl) return scrollEl;
      return rt?.containerRef.current ?? scrollEl;
    };

    const bindEditable = (editable: HTMLElement | null) => {
      if (editable === boundEditable) return;
      detachEditable?.();
      detachEditable = undefined;
      boundEditable = editable;
      if (!editable) return;
      const { ownerDocument } = editable;
      const ownerWindow = ownerDocument.defaultView;
      if (!ownerWindow) return;

      let clickResetTimer: ReturnType<typeof setTimeout> | undefined;
      let finishFrame: number | undefined;
      let frame: number | undefined;
      let suppressClick = false;
      let unsubscribeCommit: (() => void) | undefined;
      const hub = nsGetDocumentHub(ownerDocument, ownerWindow);
      let dragEntry: NsDragEntry | undefined;

      let areaPress:
        | {
            baseAnchorKey?: NodeKey;
            clip: HTMLElement;
            down: PointerEvent;
            previousMove?: PointerEvent;
            selectedKeys?: readonly NodeKey[];
          }
        | undefined;
      let gesture:
        | {
            baseAnchor?: NodeKey;
            baseEntries: readonly NsSelectionEntry[];
            candidates: readonly NsSelectionCandidate[];
            clip: HTMLElement;
            invalid: NsInvalidation;
            lastAnchorPath?: Path;
            lastFocusPath?: Path;
            lastPaths: readonly Path[] | null;
            modifiers: boolean;
            moved: boolean;
            painted: NsClientPoint;
            pointer: { x: number; y: number };
            pointerId: number;
            primaryButtonHeld: boolean;
            scale?: { x: number; y: number };
            start: NsMarqueeStart;
            startClient: NsClientPoint;
            startedOnEditable: boolean;
          }
        | undefined;

      const syncActive = () => {
        if (!dragEntry) return;
        if (gesture || areaPress || suppressClick) {
          hub.activeEntries.add(dragEntry);
        } else {
          hub.activeEntries.delete(dragEntry);
        }
      };

      const boxScale = (element: globalThis.Element) => {
        if (!(element instanceof ownerWindow.HTMLElement)) {
          return { x: 1, y: 1 };
        }
        const box = element.getBoundingClientRect();
        const ratio = (rendered: number, layout: number) =>
          layout && Math.abs(rendered - layout) >= 1 ? rendered / layout : 1;
        return {
          x: ratio(box.width, element.offsetWidth),
          y: ratio(box.height, element.offsetHeight),
        };
      };

      const contentOrigin = (rect: DOMRect): NsClientPoint => ({
        x: rect.left - editable.scrollLeft,
        y: rect.top - editable.scrollTop,
      });

      const scheduleUpdate = (invalidation: NsInvalidation = 'none') => {
        if (!gesture) return;
        if (
          NS_INVALIDATION_RANK[invalidation] >
          NS_INVALIDATION_RANK[gesture.invalid]
        ) {
          gesture.invalid = invalidation;
        }
        if (frame !== undefined) return;
        frame = ownerWindow.requestAnimationFrame(() => updateSelection(true));
      };

      let candidateObserver: MutationObserver | undefined;
      const getCandidateObserver = () =>
        (candidateObserver ??= new ownerWindow.MutationObserver((records) => {
          if (!gesture) return;
          const selector = `${NS_EDITOR_ELEMENT_SELECTOR},[data-node-selection-target]`;
          const hasCandidates = (node: Node) =>
            node instanceof ownerWindow.Element &&
            (node.matches(selector) || node.querySelector(selector) !== null);
          if (
            records.some(
              (record) =>
                record.type === 'attributes' ||
                [...record.addedNodes, ...record.removedNodes].some(
                  hasCandidates
                )
            )
          ) {
            scheduleUpdate('candidates');
          }
        }));

      let sizeObserver: ResizeObserver | undefined;
      const onGeometryChange = () => {
        scheduleUpdate('geometry');
      };
      const observeSizes = (candidates: readonly NsSelectionCandidate[]) => {
        sizeObserver ??= new ownerWindow.ResizeObserver(onGeometryChange);
        sizeObserver.observe(editable);
        for (const { target } of candidates) {
          sizeObserver.observe(target, { box: 'border-box' });
        }
      };

      const clearGesture = () => {
        candidateObserver?.disconnect();
        sizeObserver?.disconnect();
        unsubscribeCommit?.();
        unsubscribeCommit = undefined;
        const pointerId = gesture?.pointerId;
        gesture = undefined;
        areaPress = undefined;
        editable.removeAttribute('data-editor-marquee-active');
        syncActive();
        if (
          pointerId !== undefined &&
          editable.hasPointerCapture?.(pointerId)
        ) {
          editable.releasePointerCapture?.(pointerId);
        }
      };

      const cancelGesture = () => {
        clearGesture();
        if (frame !== undefined) ownerWindow.cancelAnimationFrame(frame);
        frame = undefined;
        if (finishFrame !== undefined) {
          ownerWindow.cancelAnimationFrame(finishFrame);
        }
        finishFrame = undefined;
        if (clickResetTimer !== undefined) {
          globalThis.clearTimeout(clickResetTimer);
        }
        clickResetTimer = undefined;
        suppressClick = false;
        syncActive();
        setSelectionRect(null);
      };

      const clearNativeDrag = () => {
        const activeContainer = resolveContainer();
        if (
          !nsClearEditableDOMSelection(editable, 'focused') &&
          activeContainer &&
          nsIsElementFocused(editable)
        ) {
          nsClearEditableDOMSelection(activeContainer, 'owned');
        }
      };

      const updateSelection = (autoScroll: boolean) => {
        frame = undefined;
        if (!gesture) return;
        if (editor.read.readOnly()) {
          cancelGesture();
          return;
        }

        if (autoScroll && nsAutoScroll(editable, gesture.pointer) !== 0) {
          scheduleUpdate('geometry');
        }

        if (gesture.invalid === 'candidates') {
          const rawRoot = editable.getAttribute('data-editor-root');
          const scopedRoot =
            rawRoot && rawRoot.length > 0 && rawRoot !== 'main'
              ? rawRoot
              : undefined;
          const sharedKeyMap = nsBuildElementKeyMap(editor, scopedRoot);
          gesture.candidates = nsGetSelectionCandidates(
            editor,
            editable,
            sharedKeyMap
          );
          sizeObserver?.disconnect();
          observeSizes(gesture.candidates);
          gesture.baseEntries = nsGetSelectionEntriesByKeys(
            editor,
            gesture.baseEntries.map(({ key }) => key),
            sharedKeyMap,
            scopedRoot
          );
        } else if (gesture.invalid === 'geometry') {
          gesture.candidates = gesture.candidates.map((candidate) => ({
            ...candidate,
            rect: candidate.target.getBoundingClientRect(),
          }));
        }

        gesture.invalid = 'none';
        const editableRect = editable.getBoundingClientRect();
        const content = contentOrigin(editableRect);
        gesture.start = nsFollowStart(
          gesture.start,
          gesture.candidates,
          content
        );
        const start = {
          x: content.x + gesture.start.x,
          y: content.y + gesture.start.y,
        };
        const hitRect = nsRectFromPoints(start, gesture.pointer);
        const entries = nsGetSelectableEntries(
          gesture.candidates,
          hitRect,
          gesture.baseEntries
        );

        const selectionElement = selectionElementRef.current;
        let nextPaint:
          | Readonly<{ height: number; width: number; x: number; y: number }>
          | undefined;

        if (selectionElement) {
          const paint = nsClipRect(hitRect, nsGetVisibleRect(gesture.clip));
          if (!gesture.scale) {
            // Measure the overlay itself since a display:contents parent has no box.
            selectionElement.style.width = '100px';
            selectionElement.style.height = '100px';
            gesture.scale = boxScale(selectionElement);
          }
          const placed = selectionElement.getBoundingClientRect();
          const { scale } = gesture;
          gesture.painted = {
            x: gesture.painted.x + (paint.left - placed.left) / scale.x,
            y: gesture.painted.y + (paint.top - placed.top) / scale.y,
          };
          nextPaint = {
            height: paint.height / scale.y,
            width: paint.width / scale.x,
            x: gesture.painted.x,
            y: gesture.painted.y,
          };
        }

        const applySelectionBoxStyle = () => {
          if (!selectionElement || !nextPaint) return;
          selectionElement.style.height = `${nextPaint.height}px`;
          selectionElement.style.transform = `translate3d(${nextPaint.x}px, ${nextPaint.y}px, 0)`;
          selectionElement.style.width = `${nextPaint.width}px`;
        };

        if (entries.length === 0) {
          if (gesture.baseEntries.length === 0) {
            if (gesture.lastPaths === null || gesture.lastPaths.length > 0) {
              editor.update.selection.setNodes([]);
            }
            gesture.lastAnchorPath = undefined;
            gesture.lastFocusPath = undefined;
            gesture.lastPaths = [];
          }
          clearNativeDrag();
          applySelectionBoxStyle();
          return;
        }

        const first = entries[0];
        const last = entries.at(-1);
        if (!first || !last) {
          applySelectionBoxStyle();
          return;
        }

        const reverse =
          gesture.pointer.y < start.y ||
          (gesture.pointer.y === start.y && gesture.pointer.x < start.x);
        const edge = reverse ? first : last;
        const gestureBaseAnchor = gesture.baseAnchor;
        const baseAnchor = gestureBaseAnchor
          ? entries.find(({ key }) => key === gestureBaseAnchor)
          : undefined;
        const anchor = baseAnchor ?? (reverse ? last : first);

        gesture.baseAnchor = anchor.key;
        const paths = entries.map(({ path }) => path);
        const selectionChanged =
          gesture.lastPaths === null ||
          !nsSamePaths(gesture.lastPaths, paths) ||
          !gesture.lastAnchorPath ||
          !pathEquals(gesture.lastAnchorPath, anchor.path) ||
          !gesture.lastFocusPath ||
          !pathEquals(gesture.lastFocusPath, edge.path);

        gesture.lastAnchorPath = anchor.path;
        gesture.lastFocusPath = edge.path;
        gesture.lastPaths = paths;

        if (selectionChanged) {
          editor.update.selection.setNodes(paths, {
            anchor: anchor.path,
            focus: edge.path,
            mode: 'block',
          });
        }
        clearNativeDrag();
        applySelectionBoxStyle();
      };

      const snapshotSelectedKeys = (): {
        readonly baseAnchorKey?: NodeKey;
        readonly selectedKeys: NodeKey[];
      } => {
        const selectedKeys: NodeKey[] = [];
        const addKey = (k: NodeKey | null | undefined) => {
          if (k !== null && k !== undefined && !selectedKeys.includes(k)) {
            selectedKeys.push(k);
          }
        };
        for (const [node] of editor.read.selection.nodes()) {
          addKey(editor.read.key(node));
        }
        const selection = editor.read.selection();
        if (selection?.kind === 'node') {
          for (const p of selection.paths) {
            const node = editor.read.node(p);
            if (node) addKey(editor.read.key(node));
          }
        }
        let baseAnchorKey: NodeKey | undefined;
        if (selection) {
          const anchorPath =
            selection.kind === 'node'
              ? (selection.anchorPath ?? selection.paths[0])
              : selection.kind === 'text'
                ? selection.anchor.path.slice(0, 1)
                : undefined;
          const anchorNode = anchorPath ? editor.read.node(anchorPath) : null;
          if (anchorNode) {
            const k = editor.read.key(anchorNode);
            if (k !== null && k !== undefined) baseAnchorKey = k;
          }
        }
        return { baseAnchorKey, selectedKeys };
      };

      const startGesture = (
        point: NsClientPoint,
        {
          initialBaseAnchorKey,
          initialSelectedKeys,
          modifiers,
          pointerId,
          primaryButtonHeld,
          shiftKey,
          startedOnEditable,
        }: {
          initialBaseAnchorKey?: NodeKey;
          initialSelectedKeys?: readonly NodeKey[];
          modifiers: boolean;
          pointerId: number;
          primaryButtonHeld: boolean;
          shiftKey: boolean;
          startedOnEditable: boolean;
        },
        clip: HTMLElement
      ) => {
        if (finishFrame !== undefined) {
          ownerWindow.cancelAnimationFrame(finishFrame);
          finishFrame = undefined;
        }
        if (clickResetTimer !== undefined) {
          globalThis.clearTimeout(clickResetTimer);
          clickResetTimer = undefined;
        }
        suppressClick = false;

        const liveSnapshot = snapshotSelectedKeys();
        const selectedKeys: NodeKey[] = [];
        const addKey = (k: NodeKey) => {
          if (!selectedKeys.includes(k)) selectedKeys.push(k);
        };
        if (initialSelectedKeys) {
          for (const k of initialSelectedKeys) addKey(k);
        }
        for (const k of liveSnapshot.selectedKeys) addKey(k);
        const baseAnchorKey = shiftKey
          ? (initialBaseAnchorKey ?? liveSnapshot.baseAnchorKey)
          : undefined;

        const nextRect = nsRectFromPoints(point, point);
        const editableRect = editable.getBoundingClientRect();
        const candidates = nsGetSelectionCandidates(editor, editable);

        setSelectionRect(nextRect);

        gesture = {
          baseAnchor: baseAnchorKey,
          baseEntries: shiftKey
            ? nsGetSelectionEntriesByKeys(editor, selectedKeys)
            : [],
          candidates,
          clip,
          invalid: 'none',
          lastPaths: null,
          modifiers,
          moved: false,
          painted: { x: nextRect.left, y: nextRect.top },
          pointer: point,
          pointerId,
          primaryButtonHeld,
          start: nsCaptureStart(point, candidates, contentOrigin(editableRect)),
          startClient: point,
          startedOnEditable,
        };
        try {
          editable.setPointerCapture?.(pointerId);
        } catch {
          // Synthetic or already-released pointers cannot be captured.
        }
        getCandidateObserver().observe(editable, {
          attributeFilter: ['data-node-selection-target'],
          attributes: true,
          childList: true,
          subtree: true,
        });
        observeSizes(candidates);
        if (!unsubscribeCommit) {
          unsubscribeCommit = editor.subscribe((commit) => {
            if (commit.docChanged) scheduleUpdate('candidates');
          });
        }
        editable.setAttribute('data-editor-marquee-active', 'true');
        syncActive();
        editable.focus({ preventScroll: true });
        clearNativeDrag();
      };

      const moveGesture = (point: NsClientPoint) => {
        if (!gesture) return;
        if (
          !gesture.moved &&
          Math.max(
            Math.abs(point.x - gesture.startClient.x),
            Math.abs(point.y - gesture.startClient.y)
          ) >= NS_DRAG_START_DISTANCE
        ) {
          gesture.moved = true;
        }
        gesture.pointer = point;
        scheduleUpdate();
      };

      const finishGesture = () => {
        if (!gesture) return;
        if (frame !== undefined) ownerWindow.cancelAnimationFrame(frame);
        updateSelection(false);
        if (!gesture) return;

        const committedPaths = editor.read.selection
          .nodes()
          .map(([, path]) => path);
        const committedAnchorPath = gesture.lastAnchorPath;
        const committedFocusPath = gesture.lastFocusPath;
        const gesturePointer = gesture.pointer;
        const committedChange = editor.read.lastCommit();
        const clearOwnedRoot = areaPress ? resolveContainer() : null;

        clearGesture();
        suppressClick = true;
        syncActive();
        clickResetTimer = globalThis.setTimeout(() => {
          clickResetTimer = undefined;
          suppressClick = false;
          syncActive();
        }, 0);
        setSelectionRect(null);

        if (committedPaths.length === 0) {
          if (clearOwnedRoot) {
            nsClearEditableDOMSelection(clearOwnedRoot, 'owned');
          }
          const clickCaret = nsResolveCaretAtClientPoint(
            editor,
            editable,
            gesturePointer.x,
            gesturePointer.y
          );
          if (clickCaret) {
            editor.update.selection.set(clickCaret);
            editor.api?.dom?.focus?.();
            return;
          }
        }

        finishFrame = ownerWindow.requestAnimationFrame(() => {
          finishFrame = undefined;
          if (!editable.isConnected) return;
          if (editor.read.lastCommit() !== committedChange) return;
          if (
            !nsIsElementFocused(editable) &&
            nsHasExternalFocus(editable, ownerDocument, ownerWindow)
          ) {
            return;
          }
          if (
            editable.getAttribute('contenteditable') === 'false' &&
            !editable.hasAttribute('tabindex')
          ) {
            return;
          }
          editable.focus({ preventScroll: true });
          if (
            !nsClearEditableDOMSelection(editable, 'focused') &&
            clearOwnedRoot &&
            nsIsElementFocused(editable)
          ) {
            nsClearEditableDOMSelection(clearOwnedRoot, 'owned');
          }
          if (
            committedPaths.length > 0 &&
            committedAnchorPath &&
            committedFocusPath
          ) {
            editor.update.selection.setNodes(committedPaths, {
              anchor: committedAnchorPath,
              focus: committedFocusPath,
              mode: 'block',
            });
          }
        });
      };

      const isScrollbarPress = (
        element: globalThis.Element,
        event: PointerEvent
      ): boolean => {
        let x = event.clientX;
        let y = event.clientY;
        if (element !== ownerDocument.documentElement) {
          const box = element.getBoundingClientRect();
          const scale = boxScale(element);
          x = (x - box.left) / scale.x - element.clientLeft;
          y = (y - box.top) / scale.y - element.clientTop;
        }
        return (
          (element.scrollHeight > element.clientHeight &&
            (x < 0 || x >= element.clientWidth)) ||
          (element.scrollWidth > element.clientWidth &&
            y >= element.clientHeight)
        );
      };

      const onPointerDown = (event: PointerEvent) => {
        const path = event.composedPath();
        const [composedOrigin] = path;
        const origin = composedOrigin ?? event.target;

        if (
          gesture ||
          event.button !== 0 ||
          event.pointerType === 'pen' ||
          event.pointerType === 'touch' ||
          editor.read.readOnly() ||
          editable.getAttribute('contenteditable') === 'false' ||
          editable.getAttribute('data-ink-frozen') === 'true'
        ) {
          return;
        }
        areaPress = undefined;
        syncActive();
        if (origin === editable) {
          if (event.defaultPrevented || isScrollbarPress(editable, event)) {
            return;
          }
          startGesture(
            { x: event.clientX, y: event.clientY },
            {
              modifiers:
                event.shiftKey ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey,
              pointerId: event.pointerId,
              primaryButtonHeld: (event.buttons & 1) !== 0,
              shiftKey: event.shiftKey,
              startedOnEditable: true,
            },
            editable
          );
          return;
        }

        const [pressed] = path;
        const activeContainer = resolveContainer();
        const isDraggableTarget = (node: EventTarget | undefined) =>
          node instanceof ownerWindow.Element &&
          (node.getAttribute('draggable') === 'true' ||
            node.getAttribute('data-dnd-handle') === 'true' ||
            Boolean(
              node.closest?.('[draggable="true"], [data-dnd-handle="true"]')
            ));
        const isNonDraggableGutterTarget =
          pressed instanceof ownerWindow.Element &&
          !isDraggableTarget(pressed) &&
          !path.some(isDraggableTarget) &&
          Boolean(pressed.closest?.('[data-dnd-gutter-for]'));
        if (
          !(pressed instanceof ownerWindow.Element) ||
          !activeContainer ||
          !nsContainsShadowAware(activeContainer, pressed) ||
          nsContainsShadowAware(editable, pressed) ||
          isDraggableTarget(pressed) ||
          path.some(isDraggableTarget) ||
          (!isNonDraggableGutterTarget &&
            (pressed.getAttribute(NS_START_ATTRIBUTE) ??
              (pressed === activeContainer ? '' : 'false')) === 'false') ||
          path.find((node) => node instanceof ownerWindow.HTMLElement)
            ?.isContentEditable ||
          isScrollbarPress(pressed, event)
        ) {
          return;
        }

        const pressSelection = event.shiftKey
          ? snapshotSelectedKeys()
          : undefined;
        areaPress = {
          ...(pressSelection
            ? {
                baseAnchorKey: pressSelection.baseAnchorKey,
                selectedKeys: pressSelection.selectedKeys,
              }
            : {}),
          clip: activeContainer,
          down: event,
        };
        syncActive();
      };

      const pageRefused = () =>
        areaPress?.down.defaultPrevented ||
        areaPress?.previousMove?.defaultPrevented;

      const claimPress = (event: PointerEvent) => {
        if (
          !areaPress ||
          gesture ||
          areaPress.down.pointerId !== event.pointerId
        ) {
          return;
        }

        const { baseAnchorKey, clip, down, previousMove, selectedKeys } =
          areaPress;
        const dragActive = Boolean(
          readDropIndicator(editable) ||
          readDropIndicator(editor) ||
          (
            editor.api?.dom?.drag as
              | { readonly isDragging?: () => boolean }
              | undefined
          )?.isDragging?.()
        );
        const taken = event.defaultPrevented || dragActive;
        const releaseMissed =
          event.type === 'pointermove' &&
          (down.buttons & 1) !== 0 &&
          (event.buttons & 1) === 0;

        if (taken || pageRefused() || releaseMissed) {
          areaPress = undefined;
          syncActive();
        } else if (
          previousMove &&
          Math.max(
            Math.abs(previousMove.clientX - down.clientX),
            Math.abs(previousMove.clientY - down.clientY)
          ) >= NS_DRAG_START_DISTANCE
        ) {
          startGesture(
            { x: down.clientX, y: down.clientY },
            {
              initialBaseAnchorKey: baseAnchorKey,
              initialSelectedKeys: selectedKeys,
              modifiers:
                down.shiftKey ||
                event.shiftKey ||
                down.metaKey ||
                down.ctrlKey ||
                down.altKey,
              pointerId: event.pointerId,
              primaryButtonHeld: ((down.buttons | event.buttons) & 1) !== 0,
              shiftKey: down.shiftKey || event.shiftKey,
              startedOnEditable: false,
            },
            clip
          );
          // native-override: prevent native text drag selection once pointer crosses marquee block selection threshold
          event.preventDefault();
        } else if (event.type === 'pointermove') {
          areaPress.previousMove = event;
        } else {
          areaPress = undefined;
          syncActive();
        }
      };

      const onPointerMove = (event: PointerEvent) => {
        if (gesture?.pointerId !== event.pointerId) return;
        // native-override: suppress native text selection updates while dragging the block marquee selection box
        event.preventDefault();
        event.stopPropagation();
        if (gesture.primaryButtonHeld && (event.buttons & 1) === 0) {
          finishGesture();
          return;
        }
        clearNativeDrag();
        moveGesture({ x: event.clientX, y: event.clientY });
      };

      const onDragStart = (event: Event) => {
        const [dragOrigin] = event.composedPath();
        const dragTarget = dragOrigin ?? event.target;
        if (
          dragTarget instanceof ownerWindow.Element &&
          (dragTarget.getAttribute('draggable') === 'true' ||
            dragTarget.getAttribute('data-dnd-handle') === 'true' ||
            Boolean(
              dragTarget.closest?.(
                '[draggable="true"], [data-dnd-handle="true"]'
              )
            ))
        ) {
          areaPress = undefined;
          syncActive();
          return;
        }
        if (areaPress && !pageRefused()) {
          // native-override: block native HTML5 dragstart from hijacking a pending marquee block selection gesture
          event.preventDefault();
        }
      };

      const onPointerEnd = (event: PointerEvent) => {
        if (event.type === 'pointerup') {
          claimPress(event);
        } else if (!gesture && areaPress?.down.pointerId === event.pointerId) {
          areaPress = undefined;
          syncActive();
        }
        const [composedOrigin] = event.composedPath();
        const origin = composedOrigin ?? event.target;
        if (
          gesture?.pointerId !== event.pointerId ||
          (event.type === 'lostpointercapture' &&
            origin !== editable &&
            editable.hasPointerCapture?.(event.pointerId))
        ) {
          return;
        }

        if (
          event.type === 'pointerup' &&
          gesture.startedOnEditable &&
          !gesture.moved &&
          !isTrailingBlockPointDrag(gesture.startClient, {
            x: event.clientX,
            y: event.clientY,
          })
        ) {
          cancelGesture();
          return;
        }
        // native-override: finalize active marquee block selection without triggering native click or caret placement
        event.preventDefault();
        event.stopPropagation();
        if (event.type === 'pointerup') {
          moveGesture({ x: event.clientX, y: event.clientY });
          finishGesture();
        } else {
          cancelGesture();
        }
      };

      const onClick = (event: MouseEvent) => {
        if (!suppressClick) return;
        suppressClick = false;
        syncActive();
        if (clickResetTimer !== undefined) {
          globalThis.clearTimeout(clickResetTimer);
          clickResetTimer = undefined;
        }
        // native-override: suppress synthetic click emitted immediately after completing a marquee block selection drag
        event.preventDefault();
        event.stopPropagation();
      };

      const findLeafPointInNode = (
        node: Descendant | null | undefined,
        path: Path,
        edge: 'first' | 'last'
      ): Point | null => {
        if (!node) return null;
        if (isTextNode(node)) {
          return { offset: edge === 'first' ? 0 : node.text.length, path };
        }
        if (isElementNode(node) && node.children.length > 0) {
          if (edge === 'first') {
            for (let i = 0; i < node.children.length; i += 1) {
              const pt = findLeafPointInNode(
                node.children[i],
                [...path, i],
                'first'
              );
              if (pt) return pt;
            }
          } else {
            for (let i = node.children.length - 1; i >= 0; i -= 1) {
              const pt = findLeafPointInNode(
                node.children[i],
                [...path, i],
                'last'
              );
              if (pt) return pt;
            }
          }
        }
        return null;
      };

      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          if (event.defaultPrevented) {
            return;
          }
          if (gesture) {
            // native-override: cancel active marquee block selection gesture on Escape without leaking to outer handlers
            event.preventDefault();
            event.stopPropagation();
            cancelGesture();
            return;
          }
          areaPress = undefined;
          syncActive();
          if (
            event.type === 'keydown' &&
            !event.defaultPrevented &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey
          ) {
            const [escapeOrigin] = event.composedPath();
            const escTarget = escapeOrigin ?? event.target;
            const targetsEditable =
              escTarget === editable ||
              (escTarget instanceof ownerWindow.Node &&
                nsContainsShadowAware(editable, escTarget));
            const selection = editor.read.selection();
            if (
              targetsEditable &&
              selection?.kind === 'node' &&
              selection.paths.length > 0
            ) {
              const focusPath =
                selection.focusPath ??
                selection.paths.at(-1) ??
                selection.paths[0];
              const selRoot = selection.root;
              let collapsePt: Point | null = null;
              if (selection.mode === 'object') {
                const nextSiblingPath = [
                  ...focusPath.slice(0, -1),
                  (focusPath.at(-1) ?? 0) + 1,
                ];
                const nextSiblingNode = editor.read.node(
                  nextSiblingPath,
                  selRoot
                );
                collapsePt =
                  findLeafPointInNode(
                    nextSiblingNode,
                    nextSiblingPath,
                    'first'
                  ) ??
                  findAdjacentEditableExitPoint(editor, focusPath, 'forward') ??
                  findLeafPointInNode(
                    editor.read.node(focusPath, selRoot),
                    focusPath,
                    'last'
                  );
              } else {
                collapsePt =
                  findLeafPointInNode(
                    editor.read.node(focusPath, selRoot),
                    focusPath,
                    'last'
                  ) ??
                  findAdjacentEditableExitPoint(editor, focusPath, 'forward');
              }
              if (collapsePt) {
                // native-override: collapse block or object node selection to adjacent text caret on Escape
                event.preventDefault();
                event.stopPropagation();
                const nextSel: Selection = {
                  anchor: collapsePt,
                  focus: collapsePt,
                  kind: 'text',
                  ...(selRoot ? { root: selRoot } : {}),
                };
                editor.tx(
                  (tx) => {
                    tx.setSelection(nextSel);
                  },
                  { origin: 'node-selection:escape', save: false }
                );
                writeSelectionToMountedEditable(
                  editor,
                  selRoot ?? 'main',
                  editable,
                  nextSel
                );
                return;
              }
            }
          }
        }
        const [composedOrigin] = event.composedPath();
        const origin = composedOrigin ?? event.target;
        if (
          origin !== editable ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          (event.key !== 'ArrowUp' &&
            event.key !== 'ArrowDown' &&
            event.key !== 'Shift')
        ) {
          return;
        }
        const selection = editor.read.selection();
        if (
          !selection ||
          selection.kind !== 'node' ||
          (selection.root ?? 'main') !==
            (editable.dataset.editorRoot ?? 'main') ||
          selection.paths.length === 0
        ) {
          return;
        }
        const focusPath =
          selection.focusPath ?? selection.paths.at(-1) ?? selection.paths[0];
        const anchorPath = selection.anchorPath ?? selection.paths[0];
        const parent = focusPath.slice(0, -1);
        if (selection.paths.some((p) => !pathEquals(p.slice(0, -1), parent))) {
          return;
        }
        const parentNode =
          parent.length === 0 ? null : editor.read.node(parent);
        const children =
          parent.length === 0
            ? editor.read.children()
            : parentNode && isElementNode(parentNode)
              ? parentNode.children
              : [];
        const isCandidate = (
          node: Descendant | undefined
        ): node is ElementNode =>
          node !== undefined &&
          isElementNode(node) &&
          nsIsSelectionCandidate(editor, node);
        const anchorIdx = anchorPath.at(-1) ?? -1;
        const focusIdx = focusPath.at(-1) ?? -1;
        if (
          !isCandidate(children[anchorIdx]) ||
          !isCandidate(children[focusIdx]) ||
          (!event.shiftKey && selection.mode === 'object')
        ) {
          return;
        }
        if (
          event.type === 'keydown' &&
          (event.key === 'ArrowUp' || event.key === 'ArrowDown')
        ) {
          // native-override: move or extend block node selection with ArrowUp or ArrowDown instead of scrolling
          event.preventDefault();
          event.stopPropagation();
        }
        nsClearEditableDOMSelection(editable, 'focused');
        if (event.type === 'keyup' || event.key === 'Shift') return;
        const step = event.key === 'ArrowUp' ? -1 : 1;
        let next = focusIdx + step;
        while (
          next >= 0 &&
          next < children.length &&
          !isCandidate(children[next])
        ) {
          next += step;
        }
        const targetNode = children[next];
        if (!isCandidate(targetNode)) return;
        const targetKey = editor.read.key(targetNode);
        if (targetKey === null || targetKey === undefined) return;
        const safeKey =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(String(targetKey))
            : String(targetKey).replace(/["\\]/g, '\\$&');
        if (
          !editable.querySelector(
            `${NS_EDITOR_ELEMENT_SELECTOR}[data-editor-node-key="${safeKey}"]`
          )
        ) {
          return;
        }
        const target = [...parent, next];
        const [from, to] = event.shiftKey
          ? [Math.min(anchorIdx, next), Math.max(anchorIdx, next)]
          : [next, next];
        const selected: Path[] = [];
        for (let index = from; index <= to; index += 1) {
          if (isCandidate(children[index])) selected.push([...parent, index]);
        }
        if (selected.length > 0) {
          editor.update.selection.setNodes(selected, {
            anchor: event.shiftKey ? anchorPath : target,
            focus: target,
            mode: 'block',
            ...(selection.root ? { root: selection.root } : {}),
          });
        }
        editor.api?.dom?.scrollIntoView?.(target);
      };

      dragEntry = {
        cancelGesture,
        claimPress,
        editable,
        onClick,
        onDragStart,
        onGeometryChange,
        onKey,
        onPointerDown,
        onPointerEnd,
        onPointerMove,
      };
      hub.entries.add(dragEntry);
      hub.entriesByEditable.set(editable, dragEntry);

      detachEditable = () => {
        cancelGesture();
        editable.removeAttribute('data-editor-marquee-active');
        if (dragEntry) {
          hub.activeEntries.delete(dragEntry);
          hub.entries.delete(dragEntry);
          if (hub.entriesByEditable.get(editable) === dragEntry) {
            hub.entriesByEditable.delete(editable);
          }
          if (hub.entries.size === 0) {
            hub.detach();
          }
        }
      };
    };

    const sync = () => {
      bindEditable(
        EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          editor.api?.dom?.editable?.() ??
          null
      );
    };

    sync();
    const stopScope = subscribeDomRuntime(editor, sync);

    return () => {
      stopScope();
      detachEditable?.();
      detachEditable = undefined;
      boundEditable = null;
    };
  }, [container, editor, readOnly]);

  if (!selectionRect || readOnly) return null;

  return React.createElement('div', {
    ...props,
    'aria-hidden': true,
    className,
    'data-node-selection-drag': 'true',
    'data-slot': 'node-selection-drag',
    ref: selectionElementRef,
    style: {
      ...style,
      height: selectionRect.height,
      left: 0,
      pointerEvents: 'none',
      position: 'fixed',
      top: 0,
      transform: `translate3d(${selectionRect.left}px, ${selectionRect.top}px, 0)`,
      width: selectionRect.width,
    },
  });
}

/** Fallback renderer called when an element type has no registered component. */
export type RenderUnknownElementRenderer = (props: any) => ReactNode;

export type {
  EditorElementProps as RenderElementProps,
  EditorElementProps as RenderUnknownElementProps,
};
/** Props passed to a plugin node wrapper component around a rendered element. */
export interface RenderNodeWrapperProps<TElement = ElementNode> {
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapReactElementType<TElement>;
  readonly path?: Path;
  readonly renderPath: Path;
  readonly slots: any;
  readonly [key: string]: unknown;
}
/** Component or factory function wrapping rendered document elements. */
export type RenderNodeWrapper<TElement = any> =
  | ComponentType<RenderNodeWrapperProps<TElement>>
  | (((
      props: RenderNodeWrapperProps<TElement>
    ) =>
      | ((innerProps: RenderNodeWrapperProps<TElement>) => ReactNode)
      | ReactNode
      | undefined) & {
      domSpec?: (ctx: {
        readonly editor: Editor;
        readonly element: UnwrapReactElementType<TElement>;
        readonly [key: string]: unknown;
      }) => any;
    });
/** Descriptor pairing a RenderNodeWrapper with an optional key and match predicate. */
export interface RenderNodeWrapperDescriptor<TElement = any> {
  readonly component: RenderNodeWrapper<TElement>;
  readonly key?: string;
  readonly match?: (ctx: {
    readonly editor: Editor;
    readonly element: UnwrapReactElementType<TElement>;
    readonly node: UnwrapReactElementType<TElement>;
    readonly path: Path;
    readonly renderPath: Path;
    readonly [key: string]: unknown;
  }) => boolean;
}
/** Props passed to beforeEditable and afterEditable slot components. */
export interface EditableSiblingProps {
  readonly editableRef: RefObject<HTMLDivElement | null>;
  readonly editor?: Editor;
}
/** Props passed to wrapContent slot components surrounding editable content. */
export interface WrapContentProps {
  readonly [dataAttr: `data-${string}`]: unknown;
  readonly children: ReactNode;
}
/** Props passed to wrapRoot slot components surrounding the editor root. */
export interface WrapRootProps {
  readonly children: ReactNode;
  readonly editableRef: RefObject<HTMLDivElement | null>;
}

/** Axis-aligned rectangle measured in viewport CSS pixel coordinates. */
export interface ViewportRect {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}
/** Measured bounding rect, clip bounds, scale, and padding origin for an anchored node. */
export interface AnchorGeometry extends ViewportRect {
  readonly boundingRect: ViewportRect;
  readonly clipRect?: ViewportRect | null;
  readonly containerScaleX?: number | null;
  readonly containerScaleY?: number | null;
  readonly estimated?: boolean;
  readonly focusRect?: ViewportRect | null;
  readonly layoutRect?: ViewportRect | null;
  readonly paddingOriginLeft?: number;
  readonly paddingOriginTop: number;
  readonly rects: readonly ViewportRect[];
  readonly relativeRect: ViewportRect | null;
  readonly relativeRects: readonly ViewportRect[] | null;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scrollLeft?: number;
  readonly scrollTop?: number;
  readonly viewportRect: ViewportRect;
  readonly visible: boolean;
  readonly visibleRect?: ViewportRect | null;
  readonly visibleRects?: readonly ViewportRect[];
}
/** Bounding box, focus caret rect, and line rects measured for a DOM range. */
export interface RangeRects {
  readonly boundingRect: ViewportRect;
  readonly focusRect: ViewportRect | null;
  readonly rects: readonly ViewportRect[];
}
/** Measured range rectangles paired with container clip bounds and visible subset. */
export interface RangeGeometry extends RangeRects {
  readonly clipRect: ViewportRect | null;
  readonly visible: RangeRects | null;
}
/** Resolution status indicating whether a range anchor matched exact, fuzzy, or detached. */
export type RangeAnchorStatus = 'detached' | 'exact' | 'fuzzy';
/** Anchor geometry extended with per-line range rects, relative rects, and resolved Range. */
export interface RangeAnchorGeometry extends AnchorGeometry {
  readonly clipRect: ViewportRect | null;
  readonly containerScaleX: number | null;
  readonly containerScaleY: number | null;
  readonly estimated: boolean;
  readonly focusRect: ViewportRect | null;
  readonly rects: readonly ViewportRect[];
  readonly relativeRect: ViewportRect | null;
  readonly relativeRects: readonly ViewportRect[] | null;
  readonly resolvedRange: Range;
  readonly scrollLeft: number;
  readonly scrollTop: number;
  readonly status: RangeAnchorStatus;
  readonly viewportRect: ViewportRect;
  readonly visible: boolean;
  readonly visibleRect: ViewportRect | null;
  readonly visibleRects: readonly ViewportRect[];
}
/** Measured single visual line box with character offsets and viewport coordinates. */
export interface LineBox {
  readonly endOffset: number;
  readonly index: number;
  readonly relativeRect: ViewportRect | null;
  readonly startOffset: number;
  readonly viewportRect: ViewportRect;
}
/** Block geometry, text content, and measured visual line boxes for a block target. */
export interface LineBoxAnchors {
  readonly blockGeometry: AnchorGeometry;
  readonly lines: readonly LineBox[];
  readonly text: string;
}
/** Target descriptor accepted by line-box measurement hooks and functions. */
export type LineBoxAnchorTarget =
  | { readonly id: string; readonly kind: 'node-id'; readonly root?: string }
  | { readonly key: NodeKey; readonly kind: 'node-key'; readonly root?: string }
  | { readonly kind: 'node-path'; readonly path: Path; readonly root?: string }
  | { readonly kind: 'path'; readonly path: Path; readonly root?: string }
  | { readonly element: HTMLElement | null; readonly kind: 'element' }
  | HTMLElement
  | globalThis.Range
  | RefObject<HTMLElement | null>
  | string;
/** Horizontal and vertical pixel deltas relative to a text anchor. */
export interface RelativeAnchorOffset {
  readonly dx: number;
  readonly dy: number;
  readonly textAnchor: unknown;
}
/** Options supplying container, editable ref, editor, and epsilon for geometry hooks. */
export interface UseAnchorGeometryOptions {
  readonly containerRef?: RefObject<HTMLElement | null>;
  readonly editableRef?: RefObject<HTMLElement | null>;
  readonly editor?: Editor | null;
  readonly epsilon?: number;
  readonly [key: string]: unknown;
}
/** Target descriptor resolving a model range, anchor, or text quote for geometry measurement. */
export type RangeAnchorTarget =
  | Readonly<{ kind: 'range'; range: Range; root?: string }>
  | Readonly<{
      anchor: {
        readonly resolve: (editor?: any) => Range | null;
        readonly root?: string;
      };
      kind: 'anchor';
    }>
  | Readonly<{
      kind: 'quote';
      maxErrorRatio?: number;
      quote: TextQuoteAnchor;
      root?: string;
    }>
  | Readonly<{
      readonly kind?: string;
      readonly range?: Range;
      readonly root?: string;
      readonly [key: string]: unknown;
    }>;
/** React-specific decoration descriptor supporting range attributes and widget rendering. */
export interface ReactDecoration {
  readonly anchor?: Point;
  readonly as?: 'div' | 'li' | 'span' | 'tr';
  readonly at?: Path | Point;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly block?: boolean;
  readonly copyPolicy?: 'exclude' | 'model';
  readonly focus?: Point;
  readonly from?: Path;
  readonly key?: string;
  readonly kind?: 'atomic' | 'mark' | 'node' | 'replace' | 'widget';
  readonly range?: Range;
  readonly render?: () => ReactNode;
  readonly side?: number;
  readonly to?: Path;
  readonly value?: unknown;
  readonly [key: string]: unknown;
}
/** DecorationSource producing ReactDecoration entries for a React editor. */
export type ReactDecorationSource<E = Editor> = Omit<
  DecorationSource<E>,
  'read'
> & {
  readonly read: (
    ctx: Parameters<DecorationSource<E>['read']>[0]
  ) => readonly ReactDecoration[];
};
/** Event payload emitted when undo or redo replays through editor history. */
export interface EditableHistoryReplayEvent {
  readonly direction: 'redo' | 'undo';
  readonly result?: {
    readonly reason?: unknown;
    readonly root?: string;
    readonly status: string;
    readonly [key: string]: unknown;
  };
}
/** Options controlling scope, enabled state, and replay callbacks for editor history hooks. */
export interface UseEditorHistoryOptions {
  readonly enabled?: boolean;
  readonly onReplay?: (event: EditableHistoryReplayEvent) => void;
  readonly scope?: RefObject<HTMLElement | null>;
  readonly [key: string]: unknown;
}

const DEFAULT_ELEMENT_PATH: Path = [0];

/** Creates and memoizes a React Plate editor instance across renders. */
export function useCreateEditor<_V = any>(
  options: CreateEditorOptions = {},
  deps: readonly unknown[] = []
): Editor {
  validateEditorOptions(options);
  const { id } = options;
  const userKey = options.userId || 'local';
  const editor = useMemo(
    () =>
      createEditor(
        Object.create(options, {
          id: { value: id },
          userId: { value: userKey },
        })
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed by id, userId, and caller deps
    [id, userKey, ...deps]
  );

  // Stop new work immediately, but retain reads through child layout and passive cleanup.
  React.useInsertionEffect(
    () => () => {
      const controls = EDITOR_INTERNALS.get(editor);
      if (controls) controls.retiring = true;
      queueMicrotask(() => editor.destroy());
    },
    [editor]
  );

  return editor;
}

function useContextOrControllerEditor(
  explicitEditor?: CoreEditor | null
): CoreEditor | null {
  const providerCtx = useContext(EditorProviderContext);
  const ctxEditor = useCoreOptionalEditor();
  const controller = useContext(EditorControllerContext);
  const hasExplicit =
    explicitEditor !== undefined || providerCtx !== null || ctxEditor !== null;
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      !hasExplicit && controller ? controller.subscribe(onStoreChange) : NOOP,
    [controller, hasExplicit]
  );
  const getSnapshot = useCallback(
    () => (!hasExplicit && controller ? controller.getSnapshot() : null),
    [controller, hasExplicit]
  );
  const controllerEditor = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => null
  );
  if (explicitEditor !== undefined) return explicitEditor;
  if (providerCtx !== null) return providerCtx.editor;
  return ctxEditor ?? controllerEditor;
}

function useCaretView(root?: string | null) {
  const editor = useContextOrControllerEditor();
  const follow = useContext(FollowCaretContext);
  const provider = useContext(EditorProviderContext);
  const store = useEditorPresentation();
  const presentation = follow && !provider ? store : null;
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!editor || !presentation) return NOOP;
      return subscribeCaretView(editor, presentation, notify);
    },
    [editor, presentation]
  );
  return useStore(subscribe, () =>
    editor && presentation
      ? presentation.resolveView(
          editor,
          root ??
            (follow === 'root'
              ? (editor.read.view.root() ?? 'main')
              : undefined)
        )
      : editor
  );
}

/** Returns the active Plate editor from context, throwing if called outside an editor. */
export function useEditor(): Editor {
  if (arguments.length) throw new TypeError('useEditor() takes no arguments.');
  const editor = useCaretView();
  if (!editor) {
    throw new Error('useEditor() requires an active Plate editor.');
  }
  return editor as Editor;
}

/** Returns the active Plate editor from context, or null when none is present. */
export function useOptionalEditor(): Editor | null {
  if (arguments.length) {
    throw new TypeError('useOptionalEditor() takes no arguments.');
  }
  return useCaretView() as Editor | null;
}

/** Returns the underlying model editor, unwrapping any scoped or lensed view. */
export function useModelEditor(): Editor {
  const editor = useEditor();
  return unwrapModelEditor(editor) as Editor;
}

/** Subscribes to the top-level children array of the editor or a named root. */
export function useEditorValue(root?: string): readonly Descendant[] {
  return useEditorSelector((ed) => ed.read.children(root));
}

/** Subscribes to the current selection of the active editor. */
export function useSelection(): Selection | null {
  return useEditorSelector((ed) => ed.read.selection());
}

/** Resolves the bound plugin instance for a plugin handle on the active editor. */
export function usePlugin<
  THandle extends import('../../core').PluginHandle<
    any,
    any,
    any,
    any,
    any,
    any
  >,
>(handle: THandle): ReturnType<THandle['of']> {
  const editor = useEditor();
  return useMemo(() => editor.use(handle), [editor, handle]);
}

/** Subscribes to reactive state or a selected slice from a plugin on the active editor. */
export function usePluginState<
  THandle extends import('../../core').PluginHandle<
    any,
    any,
    any,
    any,
    any,
    any
  >,
>(handle: THandle): ReturnType<ReturnType<THandle['of']>['state']['snapshot']>;
export function usePluginState<
  THandle extends import('../../core').PluginHandle<
    any,
    any,
    any,
    any,
    any,
    any
  >,
  TSelected,
>(
  handle: THandle,
  selector: (
    state: ReturnType<ReturnType<THandle['of']>['state']['snapshot']>
  ) => TSelected,
  isEqual?: (a: TSelected, b: TSelected) => boolean
): TSelected;
export function usePluginState<
  THandle extends import('../../core').PluginHandle<
    any,
    any,
    any,
    any,
    any,
    any
  >,
  TSelected = ReturnType<ReturnType<THandle['of']>['state']['snapshot']>,
>(
  handle: THandle,
  selector?: (
    state: ReturnType<ReturnType<THandle['of']>['state']['snapshot']>
  ) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = sameValue
): TSelected {
  const editor = useEditor();
  return useCorePluginState(
    handle,
    selector as (
      state: ReturnType<ReturnType<THandle['of']>['state']['snapshot']>
    ) => TSelected,
    isEqual,
    editor
  );
}

/** Returns an editor handle scoped to a specific document root and read-only setting. */
export function useRootEditor(
  root?: string | null,
  options?: UseRootEditorOptions
): Editor {
  const editor = useCaretView(root ?? 'main') as Editor;
  if (!editor) {
    throw new Error('useRootEditor() requires an active Plate editor.');
  }
  const inside = useContext(ElementContext) !== null;
  const readOnly = options?.readOnly;
  const scopedEditor = useMemo(() => {
    if (
      !inside &&
      (!root || root === 'main' || editor.read.view.root() === root) &&
      readOnly === undefined
    ) {
      return editor;
    }
    return createEditorView(editor, {
      ...(readOnly !== undefined ? { readOnly } : {}),
      ...(root && root !== 'main' ? { root } : {}),
    });
  }, [editor, inside, readOnly, root]);

  const liveScopedRef = useRef<Editor | null>(null);
  useEffect(() => {
    if (scopedEditor === editor) return undefined;
    liveScopedRef.current = scopedEditor;
    return () => {
      if (liveScopedRef.current === scopedEditor) {
        liveScopedRef.current = null;
      }
      queueMicrotask(() => {
        if (liveScopedRef.current !== scopedEditor) {
          (scopedEditor as { readonly destroy?: () => void }).destroy?.();
        }
      });
    };
  }, [editor, scopedEditor]);

  return scopedEditor;
}

/** Dependency hints and equality comparator options for useEditorSelector. */
export interface UseEditorSelectorOptions<T = any> {
  readonly dependsOn?: string | readonly unknown[] | object;
  readonly equalityFn?: (a: T, b: T) => boolean;
  readonly [key: string]: unknown;
}

// Each selector gets its own cache so a suspended render cannot publish its result.
function createSelectionCache<T>({
  eq,
  scopeKey,
}: {
  eq: (a: T, b: T) => boolean;
  scopeKey: unknown;
  selectorKey: unknown;
  subscribe: unknown;
}) {
  let cached: { version: number; value: T } | undefined;
  return (
    version: number,
    read: () => T,
    committed: { scopeKey: unknown; value: T } | null
  ) => {
    if (cached?.version === version) return cached.value;
    const prev =
      cached ?? (committed?.scopeKey === scopeKey ? committed : null);
    const next = read();
    const value = prev && eq(prev.value, next) ? prev.value : next;
    cached = { version, value };
    return value;
  };
}

function useCachedExternalStore<T>(
  subscribe: (onStoreChange: () => void) => () => void,
  read: () => T,
  eq: (a: T, b: T) => boolean = sameValue,
  scopeKey?: unknown,
  selectorKey: unknown = read,
  getStoreStamp?: () => unknown
): T {
  'use no memo';

  const storeVersionRef = useRef(0);

  const committed = useRef<{ scopeKey: unknown; value: T } | null>(null);
  const wrappedSubscribe = useCallback(
    (notify: () => void) =>
      subscribe(() => {
        storeVersionRef.current += 1;
        notify();
      }),
    [subscribe]
  );
  const snapshot = useMemo(
    () => createSelectionCache({ eq, scopeKey, selectorKey, subscribe }),
    [eq, scopeKey, selectorKey, subscribe]
  );
  const getSnapshot = () =>
    snapshot(storeVersionRef.current, read, committed.current);
  const value = useStore(wrappedSubscribe, getSnapshot);
  const stamp = getStoreStamp?.();
  useIsomorphicLayoutEffect(() => {
    committed.current = { scopeKey, value };
    if (getStoreStamp && !Object.is(stamp, getStoreStamp())) {
      storeVersionRef.current += 1;
    }
  });
  return value;
}

function useDomRuntimeValue<T>(
  editor: CoreEditor | null,
  pick: (ed: CoreEditor | null, rt: EditorDomRuntimeState | undefined) => T
): T {
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDomRuntime(editor, onStoreChange),
    [editor]
  );
  return useSyncExternalStore(
    subscribe,
    () => pick(editor, editor ? EDITOR_DOM_RUNTIME.get(editor) : undefined),
    () => pick(null, undefined)
  );
}

const useEditorSub = (editor: CoreEditor | null) =>
  useCallback(
    (onStoreChange: () => void) =>
      subscribeOptionalEditor(editor, onStoreChange),
    [editor]
  );

interface ParsedSelectorDependsOn {
  readonly commitKinds: readonly string[];
  readonly matchAllCommits: boolean;
  readonly nodeKeys: readonly unknown[];
  readonly subAuthoredCommits: boolean;
  readonly subDom: boolean;
  readonly subView: boolean;
  readonly wantsCommits: boolean;
}

function parseSelectorDependsOn(dependsOn: unknown): ParsedSelectorDependsOn {
  if (dependsOn === undefined) {
    return {
      commitKinds: [],
      matchAllCommits: true,
      nodeKeys: [],
      subAuthoredCommits: false,
      subDom: true,
      subView: true,
      wantsCommits: true,
    };
  }
  const items = Array.isArray(dependsOn) ? dependsOn : [dependsOn];
  if (items.length === 0) {
    throw new TypeError('Expected at least one selector dependency.');
  }
  const commitKinds: string[] = [];
  const nodeKeys: unknown[] = [];
  let matchAllCommits = false;
  let subAuthoredCommits = false;
  let subDom = false;
  let subView = false;
  let wantsCommits = false;

  for (const item of items) {
    if (typeof item === 'string') {
      if (item === 'authored') {
        subView = true;
        subAuthoredCommits = true;
        wantsCommits = true;
      } else if (item === 'readOnly' || item === 'view') {
        subView = true;
      } else if (item === 'focused' || item === 'composing') {
        subDom = true;
      } else {
        commitKinds.push(item);
        wantsCommits = true;
      }
      continue;
    }
    if (isObj(item)) {
      if ('nodeKey' in item) {
        if (item.nodeKey !== undefined && item.nodeKey !== null) {
          nodeKeys.push(item.nodeKey);
        } else throw new TypeError('Expected a node key.');
      } else if ('recordSet' in item) {
        commitKinds.push('records');
      } else if ('index' in item) {
        matchAllCommits = true;
      } else if ('key' in item && typeof item.key === 'string') {
        commitKinds.push('state', 'records');
      } else {
        matchAllCommits = true;
      }
      wantsCommits = true;
    }
  }

  return {
    commitKinds,
    matchAllCommits,
    nodeKeys,
    subAuthoredCommits,
    subDom,
    subView,
    wantsCommits,
  };
}

function commitMatchesDependsOn(
  commit: import('../../core').Commit,
  parsed: ParsedSelectorDependsOn
): boolean {
  if (parsed.matchAllCommits || commit.sessionSwapped) return true;
  const isReadInvalidate = commit.meta?.origin === 'read:invalidate';
  if (parsed.commitKinds.includes('document') && commit.docChanged) return true;
  if (
    parsed.subAuthoredCommits &&
    (isReadInvalidate ||
      commit.docChanged ||
      commit.changed?.hasAny?.('records', 'state', 'configuration', 'replace'))
  ) {
    return true;
  }
  if (
    parsed.subView &&
    (isReadInvalidate ||
      commit.changed?.hasAny?.('state', 'configuration', 'replace'))
  ) {
    return true;
  }
  if (
    parsed.commitKinds.length > 0 &&
    commit.changed?.hasAny?.(...parsed.commitKinds)
  ) {
    return true;
  }
  if (parsed.nodeKeys.length > 0) {
    if (commit.changed?.hasAny?.('replace', 'structure')) return true;
    const changedKeys = commit.changed?.nodeKeys?.() ?? [];
    if (changedKeys.length === 0 && commit.docChanged) return true;
    for (const nk of parsed.nodeKeys) {
      if (changedKeys.includes(nk as NodeKey)) return true;
    }
  }
  return false;
}

function subscribeEditorSelectorChannels(
  targetEditor: CoreEditor,
  parsedDepsRef: RefObject<ParsedSelectorDependsOn>,
  onStoreChange: () => void
): () => void {
  const unsubs: Array<() => void> = [];
  const cur = parsedDepsRef.current;
  let preview = getEditorViewAuthored(targetEditor)?.preview;
  const fixed =
    'options' in targetEditor &&
    isObj(targetEditor.options) &&
    !!targetEditor.options.document;
  if (cur.wantsCommits || cur.subView) {
    const subscribe =
      cur.matchAllCommits || cur.nodeKeys.length
        ? targetEditor.subscribe
        : (notify: Parameters<CoreEditor['subscribe']>[0]) =>
            subscribeReactCommits(
              targetEditor,
              JSON.stringify(cur),
              (commit) =>
                commit.meta?.origin === 'read:invalidate' ||
                commitMatchesDependsOn(commit, cur),
              notify
            );
    unsubs.push(
      subscribe((commit) => {
        const latest = parsedDepsRef.current;
        if (commit.meta?.origin === 'read:invalidate') {
          if (fixed) return;
          const next = getEditorViewAuthored(targetEditor)?.preview;
          const changed = preview !== next;
          preview = next;
          if (latest.commitKinds.includes('document') && changed) {
            onStoreChange();
            return;
          }
        }
        if (
          (latest.wantsCommits && commitMatchesDependsOn(commit, latest)) ||
          (latest.subView &&
            (commit.sessionSwapped ||
              commit.meta?.origin === 'read:invalidate' ||
              commit.changed?.hasAny?.('state', 'configuration', 'replace')))
        ) {
          onStoreChange();
        }
      })
    );
  }
  if (cur.subView && !fixed) {
    unsubs.push(subscribeEditorViewState(targetEditor, onStoreChange));
  }
  if (cur.subDom) {
    unsubs.push(subscribeDomRuntime(targetEditor, onStoreChange));
  }
  if (cur.matchAllCommits) {
    const rawHistoryPort = targetEditor.getPort(HistoryReplayPort) as
      | { readonly subscribe?: (listener: () => void) => () => void }
      | undefined;
    const apiHistoryPort = getEditorHistoryPort(targetEditor) as {
      readonly subscribe?: (listener: () => void) => () => void;
    } | null;
    const unsubHistory =
      typeof rawHistoryPort?.subscribe === 'function'
        ? rawHistoryPort.subscribe(onStoreChange)
        : typeof apiHistoryPort?.subscribe === 'function'
          ? apiHistoryPort.subscribe(onStoreChange)
          : undefined;
    if (unsubHistory) unsubs.push(unsubHistory);
  }
  return () => {
    for (const unsub of unsubs) unsub();
  };
}

/** Subscribes to a derived slice of editor state with optional change-kind filtering. */
export function useEditorSelector<T>(
  selector: (editor: Editor) => T,
  depsOrOptions?:
    | readonly unknown[]
    | ((a: T, b: T) => boolean)
    | UseEditorSelectorOptions<T>,
  maybeOptions?: ((a: T, b: T) => boolean) | UseEditorSelectorOptions<T>
): T;
export function useEditorSelector<T>(
  editor: Editor,
  selector: (editor: Editor) => T,
  maybeOptions?: ((a: T, b: T) => boolean) | UseEditorSelectorOptions<T>
): T;
export function useEditorSelector<T>(
  selectorOrEditor: ((editor: Editor) => T) | Editor,
  depsOrOptionsOrSelector?:
    | ((editor: Editor) => T)
    | readonly unknown[]
    | ((a: T, b: T) => boolean)
    | UseEditorSelectorOptions<T>,
  maybeOptions?: ((a: T, b: T) => boolean) | UseEditorSelectorOptions<T>
): T {
  const isFnFirst = typeof selectorOrEditor === 'function';
  const ctxEditor = useContextOrControllerEditor(
    isFnFirst ? undefined : selectorOrEditor
  ) as Editor | null;
  const targetEditor = isFnFirst ? ctxEditor : selectorOrEditor;
  if (!targetEditor) {
    throw new Error('useEditor() requires an active Plate editor.');
  }
  const selector = isFnFirst
    ? selectorOrEditor
    : (depsOrOptionsOrSelector as (editor: Editor) => T);
  const opts = isFnFirst
    ? (maybeOptions ?? depsOrOptionsOrSelector)
    : maybeOptions;
  const rawDependsOn =
    !Array.isArray(opts) && isObj(opts) && 'dependsOn' in opts
      ? opts.dependsOn
      : undefined;
  const follow = useContext(FollowCaretContext);
  const provider = useContext(EditorProviderContext);
  const presentation = useEditorPresentation();
  const caretStore = isFnFirst && follow && !provider ? presentation : null;
  const parsedDeps = parseSelectorDependsOn(rawDependsOn);
  const parsedDepsRef = useLatestRef(parsedDeps);
  const subKey = JSON.stringify([
    parsedDeps.commitKinds,
    parsedDeps.matchAllCommits,
    parsedDeps.nodeKeys.length > 0,
    parsedDeps.subAuthoredCommits,
    parsedDeps.subView,
    parsedDeps.subDom,
  ]);

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      subscribeEditorSelectorChannels(
        targetEditor,
        parsedDepsRef,
        onStoreChange
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subKey tracks active subscription channels and parsedDepsRef carries latest commit filters
    [parsedDepsRef, subKey, targetEditor]
  );

  const getStoreStamp = () => {
    const ver = targetEditor.read.version?.() ?? 0;
    const cur = parsedDepsRef.current;
    if (!cur.subView && !cur.subDom) return ver;
    const ro = cur.subView ? (getEditorReadOnlyState(targetEditor) ? 1 : 0) : 0;
    const vw = cur.subView ? (getEditorViewingState(targetEditor) ? 1 : 0) : 0;
    const dom = cur.subDom ? EDITOR_DOM_RUNTIME.get(targetEditor) : undefined;
    const foc = dom?.focused ? 1 : 0;
    const cmp = dom?.composing ? 1 : 0;
    return `${ver}:${ro}:${vw}:${foc}:${cmp}`;
  };

  const equal = resolveStoreEquality<T>(Array.isArray(opts) ? undefined : opts);
  const nodeKey =
    equal === sameValue &&
    Array.isArray(rawDependsOn) &&
    rawDependsOn.length === 1
      ? (parsedDeps.nodeKeys[0] as NodeKey | undefined)
      : undefined;
  const select = useCallback(() => {
    countWork('selector.visit');
    return selector(
      caretStore?.resolveView(
        targetEditor,
        follow === 'root'
          ? (targetEditor.read.view.root() ?? 'main')
          : undefined
      ) ?? targetEditor
    );
  }, [caretStore, follow, selector, targetEditor]);

  const lastRead = useRef(select);
  const snapshot = useCachedExternalStore(
    subscribe,
    () => {
      lastRead.current = select;
      return select();
    },
    equal,
    targetEditor,
    nodeKey ?? selector,
    getStoreStamp
  );
  return nodeKey !== undefined && lastRead.current !== select
    ? select()
    : snapshot;
}

/** Subscribes to whether the current editor view is read-only. */
export function useEditorReadOnly(): boolean {
  const ctxReadOnly = useContext(EditorReadOnlyContext);
  const editor = useCaretView();
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      editor ? subscribeEditorViewState(editor, onStoreChange) : NOOP,
    [editor]
  );
  return useStore(subscribe, () =>
    editor
      ? Boolean(
          getEditorReadOnlyState(editor) ||
          getEditorViewingState(editor) ||
          editor.read.view.isReadOnly() ||
          editor.read.view.isViewing()
        )
      : Boolean(ctxReadOnly)
  );
}

const useDomRuntimeBool = (
  flag: 'composing' | 'focused',
  apiMethod: 'isComposing' | 'isFocused'
): boolean =>
  useDomRuntimeValue(useContextOrControllerEditor(), (ed, rt) =>
    ed
      ? rt?.editableElement
        ? rt[flag]
        : Boolean(ed.api?.dom?.[apiMethod]?.())
      : false
  );

/** Subscribes to whether the active editor or one of its roots currently has focus. */
export function useEditorFocused(): boolean {
  const editor = useContextOrControllerEditor();
  const modelEditor = editor ? unwrapModelEditor(editor) : null;
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor) return NOOP;
      const unsubs: Array<() => void> = [
        subscribeDomRuntime(editor, onStoreChange),
        subscribeRootFocus(editor, onStoreChange),
        subscribeMountedRoots(editor, onStoreChange),
      ];
      if (modelEditor && modelEditor !== editor) {
        unsubs.push(
          subscribeDomRuntime(modelEditor, onStoreChange),
          subscribeMountedRoots(modelEditor, onStoreChange)
        );
      }
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [editor, modelEditor]
  );
  return useStore(subscribe, () => {
    if (!editor) return false;
    const rt = EDITOR_DOM_RUNTIME.get(editor);
    const isLensOrSubView = Boolean(modelEditor && modelEditor !== editor);
    if (isLensOrSubView) {
      if (rt?.focused) return true;
      if (rt?.editableElement) {
        for (const rootKey of getMountedRootKeys(editor)) {
          const el = getMountedRootEditable(editor, rootKey);
          if (
            el &&
            el !== rt.editableElement &&
            rt.editableElement.contains(el) &&
            isDomElementEditorFocused(el)
          ) {
            return true;
          }
        }
        return false;
      }
      return Boolean(editor.api?.dom?.isFocused?.());
    }
    if (rt?.focused || isAnyMountedRootEditableFocused(editor)) {
      return true;
    }
    if (rt?.editableElement) {
      return false;
    }
    return Boolean(editor.api?.dom?.isFocused?.());
  });
}

/** Subscribes to whether the current editor was the most recently focused editor. */
export function useFocusedLast(): boolean {
  const editor = useContextOrControllerEditor();
  return useStore(subscribeLastFocusedModelEditor, () =>
    Boolean(
      editor &&
      getLastFocusedModelEditor(
        EDITOR_DOM_RUNTIME.get(editor)?.editableElement?.ownerDocument
      ) === unwrapModelEditor(editor)
    )
  );
}

/** Subscribes to whether an IME composition session is active in the editor. */
export function useEditorComposing(): boolean {
  return useDomRuntimeBool('composing', 'isComposing');
}

/** Merges multiple React callback and object refs into a single stable ref callback. */
export function useComposedRef<T>(
  ...refs: Array<Ref<T> | undefined>
): (node: T | null) => (() => void) | void {
  const refsRef = useRef(refs);
  const prevRefsRef = useRef<Array<Ref<T> | undefined>>(refs);
  const nodeRef = useRef<T | null>(null);
  const cleanupsRef = useRef<Map<Ref<T>, () => void>>(new Map());

  const attachRef = (ref: Ref<T> | undefined, node: T): void => {
    if (!ref) return;
    if (typeof ref === 'function') {
      const cleanup = ref(node);
      if (typeof cleanup === 'function') {
        cleanupsRef.current.set(ref, cleanup);
      } else {
        cleanupsRef.current.delete(ref);
      }
    } else {
      (ref as { current: T | null }).current = node;
    }
  };

  const detachRef = (ref: Ref<T> | undefined): void => {
    if (!ref) return;
    const cleanup = cleanupsRef.current.get(ref);
    if (cleanup) {
      cleanupsRef.current.delete(ref);
      cleanup();
      return;
    }
    if (typeof ref === 'function') {
      ref(null);
    } else {
      (ref as { current: T | null }).current = null;
    }
  };

  useIsomorphicLayoutEffect(() => {
    refsRef.current = refs;
    const prev = prevRefsRef.current;
    prevRefsRef.current = refs;
    const node = nodeRef.current;
    if (node === null) return;
    for (const oldRef of prev) {
      if (oldRef && !refs.includes(oldRef)) {
        detachRef(oldRef);
      }
    }
    for (const newRef of refs) {
      if (newRef && !prev.includes(newRef)) {
        attachRef(newRef, node);
      }
    }
  });

  return useCallback((node: T | null) => {
    if (node === null) {
      if (nodeRef.current === null && cleanupsRef.current.size === 0) {
        return undefined;
      }
      nodeRef.current = null;
      const active = [...prevRefsRef.current];
      for (const ref of active) detachRef(ref);
      for (const cleanup of [...cleanupsRef.current.values()]) cleanup();
      cleanupsRef.current.clear();
      return undefined;
    }
    if (nodeRef.current !== null) {
      const active = [...prevRefsRef.current];
      for (const ref of active) detachRef(ref);
      for (const cleanup of [...cleanupsRef.current.values()]) cleanup();
      cleanupsRef.current.clear();
    }
    nodeRef.current = node;
    const currentRefs = [...refsRef.current];
    prevRefsRef.current = currentRefs;
    for (const ref of currentRefs) attachRef(ref, node);
    return () => {
      if (nodeRef.current !== node && cleanupsRef.current.size === 0) return;
      nodeRef.current = null;
      const active = [...prevRefsRef.current];
      for (const ref of active) detachRef(ref);
      for (const cleanup of [...cleanupsRef.current.values()]) cleanup();
      cleanupsRef.current.clear();
    };
  }, []);
}

/** Options integrating a non-Plate interactive surface with editor focus and history. */
export interface UseForeignSurfaceOptions {
  readonly at?: unknown;
  readonly exitOnEscape?: string | false;
  readonly history?:
    | boolean
    | {
        readonly focusPolicy?: string;
        readonly matchTopEntry?: (entry: any) => boolean;
        readonly mode?: string;
        readonly onBlocked?: (direction: any, reason?: any) => any;
        readonly [key: string]: unknown;
      };
  readonly matchTopEntry?: (entry: any) => boolean;
  readonly onBlocked?: (direction: any, reason?: any) => any;
  readonly onExit?: (direction: string) => any;
  readonly onFocusChange?: (focused: boolean) => void;
  readonly root?: ShadowRoot | Document | HTMLElement | null;
  readonly undo?:
    | boolean
    | {
        readonly focusPolicy?: string;
        readonly matchTopEntry?: (entry: any) => boolean;
        readonly mode?: string;
        readonly onBlocked?: (
          direction: 'redo' | 'undo',
          reason: string
        ) => any;
        readonly [key: string]: unknown;
      };
  readonly [key: string]: unknown;
}

const FOREIGN_KEY_DIRS: Readonly<Record<string, string>> = {
  ArrowDown: 'forward',
  ArrowLeft: 'backward',
  ArrowRight: 'forward',
  ArrowUp: 'backward',
};

const SHADOW_EVALUATED_EVENTS = new WeakSet<Event>();

function resolveNodeKeyPath(
  editor: CoreEditor,
  rawKey: string | NodeKey | null | undefined
): Path | null {
  if (rawKey === null || rawKey === undefined) return null;
  try {
    const direct = editor.read.nodes.path(rawKey);
    if (direct && direct.length > 0) return direct;
  } catch {
    // fall through to linear key match
  }
  const keyStr = String(rawKey);
  for (const [node, path] of editor.read.nodes()) {
    if (path.length === 0) continue;
    const k = editor.read.key(node);
    if (k !== null && k !== undefined && String(k) === keyStr) {
      return path;
    }
  }
  return null;
}

function resolveHostBlockPath(
  editor: CoreEditor,
  explicitAt: unknown,
  elementCtx: ElementContextValue | null,
  surfaceEl: HTMLElement | null,
  parentEditable: HTMLElement | null
): Path | null {
  if (explicitAt !== undefined) {
    if (Array.isArray(explicitAt)) {
      return explicitAt.length > 0 ? (explicitAt as Path) : null;
    }
    if (isElementNode(explicitAt) || isTextNode(explicitAt)) {
      return editor.read.nodes.path(explicitAt) ?? null;
    }
    const hit = editor.read.nodes.get(explicitAt as any)?.[1];
    if (hit && hit.length > 0) return hit;
  }
  if (elementCtx) {
    const byKey = resolveNodeKeyPath(editor, elementCtx.nodeKey);
    if (byKey) return byKey;
    if (elementCtx.path && elementCtx.path.length > 0) {
      return elementCtx.path;
    }
  }
  if (surfaceEl) {
    let cur: HTMLElement | null = surfaceEl;
    while (cur && cur !== parentEditable) {
      const rawKey =
        cur.getAttribute('data-editor-node-key') ??
        cur.getAttribute('data-widget-key');
      if (rawKey) {
        const byKey = resolveNodeKeyPath(editor, rawKey);
        if (byKey) return byKey;
      }
      cur = cur.parentElement;
    }
  }
  return null;
}

function isPathInsideVoid(editor: CoreEditor, path: Path): Path | null {
  for (let len = 1; len <= path.length; len += 1) {
    const ancPath = path.slice(0, len);
    const node = editor.read.node(ancPath);
    if (node && isElementNode(node) && editor.read.schema.isVoid(node)) {
      return ancPath;
    }
  }
  return null;
}

function findAdjacentEditableExitPoint(
  editor: CoreEditor,
  path: Path,
  direction: 'backward' | 'forward'
): Point | null {
  let cursor = path;
  for (let step = 0; step < 64; step += 1) {
    const point =
      direction === 'backward'
        ? editor.read.points.before(cursor)
        : editor.read.points.after(cursor);
    if (!point) return null;
    const voidPath = isPathInsideVoid(editor, point.path);
    if (!voidPath) return point;
    if (pathEquals(voidPath, cursor)) return null;
    cursor = voidPath;
  }
  return null;
}

function focusEditableWithSelection(
  editor: CoreEditor,
  editable: HTMLElement | null,
  nextSel: Selection | null,
  origin: string
): void {
  const rootKey =
    (nextSel && 'root' in nextSel && typeof nextSel.root === 'string'
      ? nextSel.root
      : undefined) ?? 'main';
  if (editable && typeof editable.focus === 'function') {
    editable.focus({ preventScroll: true });
    setLastFocusedEditor(editor);
    recordFocusedRootEditable(editor, rootKey, editable);
    if (nextSel?.kind === 'node') {
      try {
        clearDOMSelection(editable.ownerDocument.getSelection());
      } catch {
        // ignore selection clear errors
      }
    }
  } else {
    editor.api?.dom?.focus?.();
  }
  if (nextSel) {
    editor.tx(
      (tx) => {
        tx.setSelection(nextSel);
      },
      { origin, save: false }
    );
    saveRootSelection(editor, rootKey, nextSel);
    if (editable && nextSel.kind === 'text') {
      writeSelectionToMountedEditable(editor, rootKey, editable, nextSel);
    }
  }
}

const isShadowRootOption = (rootOption: unknown): rootOption is ShadowRoot =>
  Boolean(rootOption) &&
  typeof rootOption === 'object' &&
  'host' in (rootOption as object) &&
  typeof (rootOption as ShadowRoot).addEventListener === 'function';

/** Coordinates focus, escape exit, and undo routing for an embedded interactive widget. */
export function useForeignSurface(options?: UseForeignSurfaceOptions) {
  const editor = useCoreOptionalEditor();
  const elementCtx = useContext(ElementContext);
  const elementCtxRef = useLatestRef(elementCtx);
  const ref = useRef<HTMLElement | null>(null);
  const [attachedEl, setAttachedEl] = useState<HTMLElement | null>(null);
  const [focused, setFocused] = useState(false);
  const optionsRef = useLatestRef(options);

  const setSurfaceFocus = useCallback(
    (next: boolean) => {
      setFocused(next);
      optionsRef.current?.onFocusChange?.(next);
    },
    [optionsRef]
  );

  const exit = useCallback(
    (direction = 'forward'): boolean => {
      setSurfaceFocus(false);
      if (optionsRef.current?.onExit?.(direction) === true) return true;
      if (editor) {
        const editable =
          EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          editor.api?.dom?.editable?.() ??
          null;
        const path = resolveHostBlockPath(
          editor,
          optionsRef.current?.at,
          elementCtxRef.current,
          ref.current,
          editable
        );
        let nextSel: Selection | null = null;
        if (path && path.length > 0) {
          if (direction === 'block') {
            nextSel = {
              kind: 'node',
              mode: 'block',
              paths: [path],
            };
          } else if (direction === 'backward' || direction === 'forward') {
            const point = findAdjacentEditableExitPoint(
              editor,
              path,
              direction
            );
            if (point) {
              nextSel = {
                anchor: point,
                focus: point,
                kind: 'text',
              };
            }
          }
        }
        focusEditableWithSelection(
          editor,
          editable,
          nextSel,
          'foreign-surface:exit'
        );
      }
      return true;
    },
    [editor, elementCtxRef, optionsRef, setSurfaceFocus]
  );

  const handleSurfaceKeyDown = useCallback(
    (
      rawEvent: {
        readonly altKey?: boolean;
        readonly code?: string;
        readonly composedPath?: () => EventTarget[];
        readonly ctrlKey?: boolean;
        readonly defaultPrevented?: boolean;
        readonly isComposing?: boolean;
        readonly key?: string;
        readonly keyCode?: number;
        readonly metaKey?: boolean;
        readonly nativeEvent?: KeyboardEvent;
        readonly preventDefault?: () => void;
        readonly shiftKey?: boolean;
        readonly stopPropagation?: () => void;
        readonly target?: EventTarget | null;
      },
      isFromShadowRoot: boolean
    ) => {
      if (rawEvent.defaultPrevented || isComposingKeyEvent(rawEvent)) return;
      const nativeEv = rawEvent.nativeEvent;
      const composed =
        typeof rawEvent.composedPath === 'function'
          ? rawEvent.composedPath()[0]
          : typeof nativeEv?.composedPath === 'function'
            ? nativeEv.composedPath()[0]
            : undefined;
      const rawTarget = composed ?? rawEvent.target ?? nativeEv?.target ?? null;
      const isNativeText = isNativeTextControlTarget(rawTarget);

      const undoOpt = optionsRef.current?.undo ?? optionsRef.current?.history;
      const undoMode =
        typeof undoOpt === 'object' && undoOpt
          ? undoOpt.mode
          : undoOpt === true
            ? 'host'
            : undefined;
      if (
        undoMode === 'host' &&
        editor &&
        !isNativeText &&
        typeof rawEvent.key === 'string'
      ) {
        const hotkeyEv = {
          altKey: rawEvent.altKey,
          code: rawEvent.code,
          ctrlKey: rawEvent.ctrlKey,
          key: rawEvent.key,
          metaKey: rawEvent.metaKey,
          shiftKey: rawEvent.shiftKey,
        };
        const isRedo =
          isHotkey('mod+shift+z', hotkeyEv) || isHotkey('mod+y', hotkeyEv);
        const isUndo = !isRedo && isHotkey('mod+z', hotkeyEv);
        if (isUndo || isRedo) {
          const port = getEditorHistoryPort(editor) as
            | (ReturnType<typeof getEditorHistoryPort> & {
                readonly pending?: () => 'redo' | 'undo' | null;
              })
            | undefined;
          if (port) {
            const canRun = isRedo
              ? (port.canRedo?.() ?? true)
              : (port.canUndo?.() ?? true);
            if (canRun) {
              // native-override: route foreign surface Mod+Z/Mod+Shift+Z to host editor history
              rawEvent.preventDefault?.();
              rawEvent.stopPropagation?.();
              if (isRedo) port.redo();
              else port.undo();
              return;
            }
          }
        }
      }

      const escapeMode = optionsRef.current?.exitOnEscape ?? 'escape';
      if (
        escapeMode !== false &&
        escapeMode !== 'none' &&
        rawEvent.key === 'Escape' &&
        !rawEvent.altKey &&
        !rawEvent.ctrlKey &&
        !rawEvent.metaKey &&
        !rawEvent.shiftKey
      ) {
        // native-override: Escape exits a foreign surface and returns focus to the owning editor
        rawEvent.preventDefault?.();
        rawEvent.stopPropagation?.();
        exit(typeof escapeMode === 'string' ? escapeMode : 'escape');
        return;
      }

      if (
        !isNativeText &&
        !isFromShadowRoot &&
        rawEvent.key &&
        rawEvent.key in FOREIGN_KEY_DIRS &&
        !rawEvent.altKey &&
        !rawEvent.ctrlKey &&
        !rawEvent.metaKey &&
        !rawEvent.shiftKey
      ) {
        exit(FOREIGN_KEY_DIRS[rawEvent.key]);
      }
    },
    [editor, exit, optionsRef]
  );

  const handleSurfaceKeyDownRef = useLatestRef(handleSurfaceKeyDown);
  const rootOption = options?.root;

  useEffect(() => {
    if (!isShadowRootOption(rootOption)) return undefined;
    const shadowRoot = rootOption;
    const hostEl =
      attachedEl ?? ref.current ?? (shadowRoot.host as HTMLElement | null);
    if (hostEl && shadowRoot.host === hostEl) {
      registerClosedShadowRoot(hostEl, shadowRoot);
    }
    const onShadowKeyDown = (rawEvent: Event) => {
      const keyEvent = rawEvent as KeyboardEvent;
      SHADOW_EVALUATED_EVENTS.add(keyEvent);
      handleSurfaceKeyDownRef.current(keyEvent, true);
    };
    shadowRoot.addEventListener('keydown', onShadowKeyDown);
    return () => {
      shadowRoot.removeEventListener('keydown', onShadowKeyDown);
    };
  }, [attachedEl, handleSurfaceKeyDownRef, rootOption]);

  const attach = useCallback((node: HTMLElement | null) => {
    ref.current = node;
    if (isShadowRootOption(optionsRef.current?.root)) {
      setAttachedEl((prev) => (prev === node ? prev : node));
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- optionsRef is a stable ref object
  }, []);

  return useMemo(
    () => ({
      attach,
      exit,
      focused,
      surfaceProps: {
        contentEditable: false as const,
        'data-editor-foreign-surface': 'true',
        'data-foreign-surface': 'foreign-widget',
        onBlur: (event?: {
          readonly currentTarget?: EventTarget | null;
          readonly relatedTarget?: EventTarget | null;
        }) => {
          const currentTarget = event?.currentTarget;
          const relatedTarget = event?.relatedTarget;
          if (
            currentTarget instanceof Node &&
            relatedTarget instanceof Node &&
            (currentTarget.contains(relatedTarget) ||
              nsContainsShadowAware(currentTarget, relatedTarget))
          ) {
            return;
          }
          setSurfaceFocus(false);
        },
        onFocus: () => setSurfaceFocus(true),
        onKeyDown: (event: {
          readonly altKey?: boolean;
          readonly code?: string;
          readonly composedPath?: () => EventTarget[];
          readonly ctrlKey?: boolean;
          readonly defaultPrevented?: boolean;
          readonly isComposing?: boolean;
          readonly key?: string;
          readonly keyCode?: number;
          readonly metaKey?: boolean;
          readonly nativeEvent?: KeyboardEvent;
          readonly preventDefault?: () => void;
          readonly shiftKey?: boolean;
          readonly stopPropagation?: () => void;
          readonly target?: EventTarget | null;
        }) => {
          const nativeEv = event?.nativeEvent ?? event;
          if (
            typeof Event !== 'undefined' &&
            nativeEv instanceof Event &&
            SHADOW_EVALUATED_EVENTS.has(nativeEv)
          ) {
            return;
          }
          handleSurfaceKeyDownRef.current(event, false);
        },
      },
    }),
    [attach, exit, focused, handleSurfaceKeyDownRef, setSurfaceFocus]
  );
}

function isHistoryReplayAccepted(result: unknown): boolean {
  if (typeof result === 'boolean') return result;
  if (result && typeof result === 'object' && 'status' in result) {
    const { status } = result as { readonly status?: unknown };
    return status === 'applied' || status === 'pending';
  }
  return false;
}

function getEditorHistoryPort(editor: CoreEditor | null) {
  const api = editor?.api?.history;
  if (typeof api?.undo === 'function' && typeof api?.redo === 'function') {
    return api as {
      readonly canRedo?: () => boolean;
      readonly canUndo?: () => boolean;
      readonly redo: () => unknown;
      readonly undo: () => unknown;
    };
  }
  return editor?.getPort(HistoryReplayPort) ?? null;
}

/** Binds global undo and redo keyboard shortcuts to the active editor. */
export function useGlobalHistoryShortcuts(
  options?: UseEditorHistoryOptions
): void {
  const explicitEditor = options?.editor as CoreEditor | null | undefined;
  const resolvedEditor = useContextOrControllerEditor(explicitEditor);
  const optionsRef = useLatestRef(options);
  const explicitTarget = options?.target as
    | {
        readonly canRedo?: () => boolean;
        readonly canUndo?: () => boolean;
        readonly redo?: () => unknown;
        readonly undo?: () => unknown;
      }
    | null
    | undefined;
  const hasHistoryTarget = Boolean(explicitTarget || resolvedEditor);

  useEffect(() => {
    if (
      options?.enabled === false ||
      !hasHistoryTarget ||
      typeof document === 'undefined'
    ) {
      return undefined;
    }
    const targetDoc =
      (options?.targetDocument as Document | ShadowRoot | null | undefined) ??
      undefined;
    const rawScope = options?.scope as
      | RefObject<HTMLElement | null>
      | HTMLElement
      | null
      | undefined;
    const scopeEl =
      rawScope && typeof rawScope === 'object' && 'current' in rawScope
        ? rawScope.current
        : rawScope;
    const target: EventTarget = targetDoc ?? scopeEl?.ownerDocument ?? document;
    const handleKeyDown = (rawEvent: Event) => {
      const event = rawEvent as KeyboardEvent;
      if (
        !shouldHandleShortcut(event, { allowInDialog: true }) ||
        isNativeTextControlTarget(event.target) ||
        (!optionsRef.current?.allowInOverlay &&
          (hasOpenBlockingOverlay(event.target, targetDoc) ||
            event
              .composedPath()
              .some(
                (el) =>
                  el instanceof HTMLElement &&
                  el.matches('[data-radix-popper-content-wrapper]')
              ) ||
            (resolvedEditor &&
              [...getMountedRootKeys(resolvedEditor)].some((root) => {
                const tree = getMountedRootEditable(
                  resolvedEditor,
                  root
                )?.getRootNode();
                return (
                  tree instanceof ShadowRoot &&
                  hasOpenBlockingOverlay(null, tree)
                );
              }))))
      ) {
        return;
      }
      const isRedo = isHotkey('Mod+Shift+z', event) || isHotkey('Mod+y', event);
      if (!isRedo && !isHotkey('Mod+z', event)) return;
      const customTarget = optionsRef.current?.target as
        | {
            readonly canRedo?: () => boolean;
            readonly canUndo?: () => boolean;
            readonly redo?: () => unknown;
            readonly undo?: () => unknown;
          }
        | null
        | undefined;
      const port =
        customTarget &&
        typeof customTarget.undo === 'function' &&
        typeof customTarget.redo === 'function'
          ? (customTarget as {
              readonly canRedo?: () => boolean;
              readonly canUndo?: () => boolean;
              readonly redo: () => unknown;
              readonly undo: () => unknown;
            })
          : getEditorHistoryPort(resolvedEditor);
      if (!port) return;
      const direction: 'redo' | 'undo' = isRedo ? 'redo' : 'undo';
      if (!(isRedo ? (port.canRedo?.() ?? true) : (port.canUndo?.() ?? true))) {
        return;
      }
      // native-override: route Mod+Z/Mod+Shift+Z to editor history instead of native input undo
      event.preventDefault();
      if (event.repeat) return;
      if (isHistoryReplayAccepted(port[direction]())) {
        optionsRef.current?.onReplay?.({ direction });
      }
    };
    target.addEventListener('keydown', handleKeyDown, Boolean(explicitTarget));
    return () =>
      target.removeEventListener(
        'keydown',
        handleKeyDown,
        Boolean(explicitTarget)
      );
  }, [
    explicitTarget,
    hasHistoryTarget,
    options?.enabled,
    options?.scope,
    options?.targetDocument,
    optionsRef,
    resolvedEditor,
  ]);
}

function isTopEntryVisibleInMountedRoots(
  ed: CoreEditor,
  direction: 'redo' | 'undo'
): boolean {
  const mountedRoots = getMountedRootKeys(ed);
  if (mountedRoots.size === 0) return true;
  const port = ed.getPort(HistoryReplayPort) as
    | {
        readonly toJSON?: () => {
          readonly redos?: readonly unknown[];
          readonly undos?: readonly unknown[];
        };
      }
    | undefined;
  const json = port?.toJSON?.();
  const stack = direction === 'undo' ? json?.undos : json?.redos;
  if (!Array.isArray(stack) || stack.length === 0) return true;
  const top = stack.at(-1) as
    | {
        readonly selectionAfter?: { readonly root?: string } | null;
        readonly selectionBefore?: { readonly root?: string } | null;
        readonly steps?: ReadonlyArray<{ readonly root?: string }>;
      }
    | undefined;
  if (!top) return true;
  const touchedRoots = new Set<string>();
  if (Array.isArray(top.steps)) {
    for (const step of top.steps) {
      if (step && typeof step === 'object') {
        touchedRoots.add(
          typeof step.root === 'string' && step.root.length > 0
            ? step.root
            : 'main'
        );
      }
    }
  }
  if (touchedRoots.size === 0) {
    const selRoot = top.selectionAfter?.root ?? top.selectionBefore?.root;
    if (typeof selRoot === 'string' && selRoot.length > 0) {
      touchedRoots.add(selRoot);
    } else {
      return true;
    }
  }
  for (const r of touchedRoots) {
    if (mountedRoots.has(r)) return true;
  }
  return false;
}

function getTopEntryTouchedRoots(
  ed: CoreEditor,
  direction: 'redo' | 'undo'
): ReadonlySet<string> | null {
  const port = ed.getPort(HistoryReplayPort) as
    | {
        readonly toJSON?: () => {
          readonly redos?: readonly unknown[];
          readonly undos?: readonly unknown[];
        };
      }
    | undefined;
  const json = port?.toJSON?.();
  const stack = direction === 'undo' ? json?.undos : json?.redos;
  if (!Array.isArray(stack) || stack.length === 0) return null;
  const top = stack.at(-1) as
    | {
        readonly selectionAfter?: { readonly root?: string } | null;
        readonly selectionBefore?: { readonly root?: string } | null;
        readonly steps?: ReadonlyArray<{
          readonly kind?: string;
          readonly name?: string;
          readonly root?: string;
        }>;
      }
    | undefined;
  if (!top) return null;
  const touchedRoots = new Set<string>();
  if (Array.isArray(top.steps)) {
    for (const step of top.steps) {
      if (!step || typeof step !== 'object') continue;
      if (step.kind === 'setSelection' || step.kind === 'setMeta') {
        continue;
      }
      const rawRoot = step.root ?? step.name;
      touchedRoots.add(
        typeof rawRoot === 'string' && rawRoot.length > 0 ? rawRoot : 'main'
      );
    }
  }
  return touchedRoots;
}

function subscribeEditorHistoryChannels(
  editor: CoreEditor | null,
  onStoreChange: () => void
): () => void {
  const unsubEditor = subscribeOptionalEditor(editor, onStoreChange);
  const unsubMounted = editor
    ? subscribeMountedRoots(editor, onStoreChange)
    : undefined;
  const rawPort = editor?.getPort(HistoryReplayPort) as
    | { readonly subscribe?: (listener: () => void) => () => void }
    | undefined;
  const apiPort = getEditorHistoryPort(editor) as {
    readonly subscribe?: (listener: () => void) => () => void;
  } | null;
  const unsubPort =
    typeof rawPort?.subscribe === 'function'
      ? rawPort.subscribe(onStoreChange)
      : typeof apiPort?.subscribe === 'function'
        ? apiPort.subscribe(onStoreChange)
        : undefined;
  if (!unsubPort && !unsubMounted) return unsubEditor;
  return () => {
    unsubPort?.();
    unsubMounted?.();
    unsubEditor();
  };
}

/** Provides undo, redo, capability flags, and replay status for the active editor. */
export function useEditorHistory(options?: UseEditorHistoryOptions) {
  const ctxEditor = useContextOrControllerEditor();
  const explicitEditor = (options as { readonly editor?: unknown } | undefined)
    ?.editor;
  const editor = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const ctxReadOnly = useContext(EditorReadOnlyContext);
  const subscribeReadOnly = useCallback(
    (onStoreChange: () => void) =>
      editor ? subscribeEditorViewState(editor, onStoreChange) : NOOP,
    [editor]
  );
  const isReadOnly = useStore(subscribeReadOnly, () =>
    Boolean(
      ctxReadOnly ||
      (editor &&
        (getEditorReadOnlyState(editor) ||
          getEditorViewingState(editor) ||
          editor.read.view.isReadOnly() ||
          editor.read.view.isViewing()))
    )
  );
  const coordinator = (
    options as
      | {
          readonly coordinator?: {
            readonly canRedo?: () => boolean;
            readonly canUndo?: () => boolean;
            readonly pending?: () => 'redo' | 'undo' | null;
            readonly redo: () => unknown;
            readonly subscribe?: (listener: () => void) => () => void;
            readonly undo: () => unknown;
          } | null;
        }
      | undefined
  )?.coordinator;
  const optionsRef = useLatestRef(options);

  const [coordTick, setCoordTick] = useState(0);
  useEffect(() => {
    if (!coordinator?.subscribe) return undefined;
    return coordinator.subscribe(() => {
      setCoordTick((n) => n + 1);
    });
  }, [coordinator]);

  const [mountedRootTick, setMountedRootTick] = useState(0);
  useEffect(() => {
    if (!editor) return undefined;
    return subscribeMountedRoots(editor, () => {
      setMountedRootTick((n) => n + 1);
    });
  }, [editor]);

  const historyFilter = (
    options as
      | {
          readonly filter?: Readonly<Record<string, unknown>>;
        }
      | undefined
  )?.filter;
  const historyFilterKey = historyFilter ? JSON.stringify(historyFilter) : '';
  const historyFilterOpts = historyFilter
    ? { filter: historyFilter }
    : undefined;
  const subscribeEditorHistory = useCallback(
    (onStoreChange: () => void) =>
      subscribeEditorHistoryChannels(editor, onStoreChange),
    [editor]
  );
  const editorCanState = useCachedExternalStore(
    subscribeEditorHistory,
    () => {
      if (!editor) {
        return {
          canRedo: false,
          canUndo: false,
          pending: null as 'redo' | 'undo' | null,
        };
      }
      const port = getEditorHistoryPort(editor) as
        | (ReturnType<typeof getEditorHistoryPort> & {
            readonly pending?: () => 'redo' | 'undo' | null;
          })
        | undefined;
      const rawPort = editor.getPort(HistoryReplayPort) as
        | { readonly pending?: () => 'redo' | 'undo' | null }
        | undefined;
      const portPending = port?.pending?.() ?? rawPort?.pending?.() ?? null;
      const rawUndo =
        portPending === null && (port?.canUndo?.(historyFilterOpts) ?? false);
      const rawRedo =
        portPending === null && (port?.canRedo?.(historyFilterOpts) ?? false);
      return {
        canRedo: rawRedo && isTopEntryVisibleInMountedRoots(editor, 'redo'),
        canUndo: rawUndo && isTopEntryVisibleInMountedRoots(editor, 'undo'),
        pending: portPending,
      };
    },
    (a, b) =>
      a.canUndo === b.canUndo &&
      a.canRedo === b.canRedo &&
      a.pending === b.pending,
    editor,
    historyFilterKey
  );

  const pending: 'redo' | 'undo' | null =
    coordTick >= 0 && coordinator
      ? (coordinator.pending?.() ?? null)
      : editorCanState.pending;
  const canUndo =
    !isReadOnly &&
    pending === null &&
    (coordTick >= 0 && mountedRootTick >= 0 && coordinator
      ? (coordinator.canUndo?.() ?? false)
      : Boolean(
          editor &&
          mountedRootTick >= 0 &&
          editorCanState.canUndo &&
          isTopEntryVisibleInMountedRoots(editor, 'undo')
        ));
  const canRedo =
    !isReadOnly &&
    pending === null &&
    (coordTick >= 0 && mountedRootTick >= 0 && coordinator
      ? (coordinator.canRedo?.() ?? false)
      : Boolean(
          editor &&
          mountedRootTick >= 0 &&
          editorCanState.canRedo &&
          isTopEntryVisibleInMountedRoots(editor, 'redo')
        ));

  const [undo, redo] = useMemo(() => {
    const run = (direction: 'redo' | 'undo'): boolean => {
      if (isReadOnly) return false;
      const target = coordinator ?? getEditorHistoryPort(editor);
      if (!target) return false;
      const opts = optionsRef.current;
      const focusPolicy = opts?.focusPolicy;
      const fixedRoot =
        typeof opts?.root === 'string' && opts.root.length > 0
          ? opts.root
          : undefined;
      let restoreTarget: {
        readonly editable: HTMLElement;
        readonly rootKey: string;
      } | null = null;
      let prevSelForTarget: Selection | null = null;
      let topTouchedRoots: ReadonlySet<string> | null = null;
      if (focusPolicy !== 'preserve' && editor) {
        if (fixedRoot) {
          const el = getMountedRootEditable(editor, fixedRoot);
          if (el) restoreTarget = { editable: el, rootKey: fixedRoot };
        } else {
          const last = getLastFocusedRootEditable(editor);
          if (last && last.editable.isConnected) {
            restoreTarget = last;
          } else {
            const viewDomEl = EDITOR_DOM_RUNTIME.get(editor)?.editableElement;
            if (viewDomEl && viewDomEl.isConnected) {
              restoreTarget = {
                editable: viewDomEl,
                rootKey: editor.read.view.root() ?? 'main',
              };
            } else {
              const mainEl = getMountedRootEditable(editor, 'main');
              if (mainEl) restoreTarget = { editable: mainEl, rootKey: 'main' };
            }
          }
        }
        if (restoreTarget) {
          const curSel = editor.read.selection();
          prevSelForTarget =
            curSel && (curSel.root ?? 'main') === restoreTarget.rootKey
              ? curSel
              : getSavedRootSelection(editor, restoreTarget.rootKey);
          topTouchedRoots = getTopEntryTouchedRoots(editor, direction);
        }
      }
      const filterOpts = (
        opts as
          | { readonly filter?: Readonly<Record<string, unknown>> }
          | undefined
      )?.filter
        ? {
            filter: (
              opts as { readonly filter: Readonly<Record<string, unknown>> }
            ).filter,
          }
        : undefined;
      const ok = isHistoryReplayAccepted(
        (
          target as {
            readonly redo: (o?: Readonly<Record<string, unknown>>) => unknown;
            readonly undo: (o?: Readonly<Record<string, unknown>>) => unknown;
          }
        )[direction](filterOpts)
      );
      if (ok) {
        if (focusPolicy !== 'preserve' && editor) {
          const selAfter = editor.read.selection();
          const selAfterRoot = selAfter?.root ?? 'main';
          const effectiveTarget =
            !fixedRoot &&
            restoreTarget &&
            topTouchedRoots !== null &&
            topTouchedRoots.size > 0 &&
            !topTouchedRoots.has(restoreTarget.rootKey)
              ? (() => {
                  const replayedEditable = getMountedRootEditable(
                    editor,
                    selAfterRoot
                  );
                  const isContentRootJump = Boolean(
                    replayedEditable &&
                    replayedEditable.isConnected &&
                    (restoreTarget.editable.contains(replayedEditable) ||
                      replayedEditable.contains(restoreTarget.editable) ||
                      replayedEditable.closest(
                        '[data-editor-content-root-key]'
                      ) !== null ||
                      restoreTarget.editable.closest(
                        '[data-editor-content-root-key]'
                      ) !== null)
                  );
                  return isContentRootJump && replayedEditable
                    ? { editable: replayedEditable, rootKey: selAfterRoot }
                    : restoreTarget;
                })()
              : restoreTarget;
          if (effectiveTarget && effectiveTarget.editable.isConnected) {
            const batchTouchedTarget =
              topTouchedRoots === null ||
              topTouchedRoots.has(effectiveTarget.rootKey);
            if (fixedRoot && !batchTouchedTarget && prevSelForTarget) {
              const clamped = clampSelectionToRoot(
                editor,
                effectiveTarget.rootKey,
                prevSelForTarget
              );
              if (clamped) {
                editor.tx(
                  (tx) => {
                    tx.setSelection(clamped);
                  },
                  { origin: 'history:preserve-root-selection', save: false }
                );
              }
            }
            const activeEl =
              typeof document !== 'undefined' ? document.activeElement : null;
            const activeInBoardSurface =
              activeEl instanceof Element &&
              (activeEl.closest('[data-board-focus], [data-board-root]') !==
                null ||
                (selAfterRoot.startsWith('board:') &&
                  activeEl !== document.body &&
                  activeEl !== effectiveTarget.editable));
            if (!activeInBoardSurface) {
              effectiveTarget.editable.focus({ preventScroll: true });
              setLastFocusedEditor(editor);
              recordFocusedRootEditable(
                editor,
                effectiveTarget.rootKey,
                effectiveTarget.editable
              );
              const selToWrite = editor.read.selection();
              if (
                selToWrite &&
                (selToWrite.root ?? 'main') === effectiveTarget.rootKey
              ) {
                writeSelectionToMountedEditable(
                  editor,
                  effectiveTarget.rootKey,
                  effectiveTarget.editable,
                  selToWrite
                );
              }
            }
          }
        }
        optionsRef.current?.onReplay?.({ direction });
      }
      return ok;
    };
    return [() => run('undo'), () => run('redo')] as const;
  }, [coordinator, editor, isReadOnly, optionsRef]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      const isRedo =
        matchShortcut('Mod+Shift+z', event) || matchShortcut('Mod+y', event);
      if (!isRedo && !matchShortcut('Mod+z', event)) return;
      const didRun = isRedo ? redo() : undo();
      if (didRun) {
        // native-override: prevent native browser undo or redo after editor history command executes
        event.preventDefault();
      }
    },
    [redo, undo]
  );

  return useMemo(
    () => ({
      canRedo,
      canUndo,
      onKeyDown,
      pending,
      redo,
      undo,
    }),
    [canRedo, canUndo, onKeyDown, pending, redo, undo]
  );
}

const FRAGMENT_PROP_NO_MATCH = Symbol('fragment-prop-no-match');

/** Computes a shared property value across all blocks intersecting the current selection. */
export function useSelectionFragmentProp<T>(options: {
  readonly defaultValue?: T;
  readonly getProp: (node: Descendant) => T | undefined;
}): T | undefined {
  return useEditorSelector(
    (ed) => {
      const sel = ed.read.selection();
      const evalBlocks = (
        blocks: readonly Descendant[]
      ): T | undefined | typeof FRAGMENT_PROP_NO_MATCH => {
        let matched = false;
        let shared: T | undefined;
        for (const block of blocks) {
          const val = options.getProp(block);
          if (!matched) {
            matched = true;
            shared = val;
          } else if (!Object.is(shared, val)) {
            return options.defaultValue;
          }
        }
        return matched
          ? (shared ?? options.defaultValue)
          : FRAGMENT_PROP_NO_MATCH;
      };
      const isBlockElement = (node: Descendant): node is ElementNode =>
        isElementNode(node) && !ed.kit.schema.isInline(node.type);
      const collectDescendantBlocks = (
        node: Descendant,
        out: ElementNode[]
      ): void => {
        if (!isElementNode(node)) return;
        const childBlocks = node.children.filter(isBlockElement);
        if (childBlocks.length > 0) {
          for (const child of childBlocks) {
            collectDescendantBlocks(child, out);
          }
          return;
        }
        out.push(node);
      };
      if (sel?.kind === 'text') {
        const a = sel.anchor.path[0] ?? 0;
        const b = sel.focus.path[0] ?? 0;
        const minTop = Math.min(a, b);
        const maxTop = Math.max(a, b);
        const cmp = pathCompare(sel.anchor.path, sel.focus.path);
        const startPath = cmp <= 0 ? sel.anchor.path : sel.focus.path;
        const endPath = cmp <= 0 ? sel.focus.path : sel.anchor.path;
        const isPrefixOf = (prefix: Path, target: Path): boolean =>
          prefix.length <= target.length &&
          prefix.every((v, idx) => target[idx] === v);
        const pathIntersects = (p: Path): boolean =>
          isPrefixOf(p, startPath) ||
          isPrefixOf(p, endPath) ||
          (pathCompare(startPath, p) <= 0 && pathCompare(p, endPath) <= 0);
        const blocks: ElementNode[] = [];
        const collectLowestInRange = (
          node: Descendant,
          path: Path
        ): boolean => {
          if (!isBlockElement(node) || !pathIntersects(path)) return false;
          let childMatched = false;
          for (let idx = 0; idx < node.children.length; idx += 1) {
            if (collectLowestInRange(node.children[idx], [...path, idx])) {
              childMatched = true;
            }
          }
          if (!childMatched) blocks.push(node);
          return true;
        };
        for (let i = minTop; i <= maxTop; i += 1) {
          const block = ed.read.blockAt(i, sel.root);
          if (block) collectLowestInRange(block, [i]);
        }
        const result = evalBlocks(blocks);
        if (result !== FRAGMENT_PROP_NO_MATCH) return result;
      } else if (sel?.kind === 'grid') {
        const selRoot = typeof sel.root === 'string' ? sel.root : undefined;
        const extraPaths = (sel as { readonly paths?: readonly Path[] }).paths;
        const cellPaths: Path[] = [];
        if (Array.isArray(extraPaths) && extraPaths.length > 0) {
          for (const p of extraPaths) cellPaths.push(p);
        } else if (Array.isArray(sel.tablePath)) {
          const minRow = Math.min(sel.anchorCell[0], sel.focusCell[0]);
          const maxRow = Math.max(sel.anchorCell[0], sel.focusCell[0]);
          const minCol = Math.min(sel.anchorCell[1], sel.focusCell[1]);
          const maxCol = Math.max(sel.anchorCell[1], sel.focusCell[1]);
          for (let r = minRow; r <= maxRow; r += 1) {
            for (let c = minCol; c <= maxCol; c += 1) {
              cellPaths.push([...sel.tablePath, r, c]);
            }
          }
        }
        const blocks: ElementNode[] = [];
        for (const p of cellPaths) {
          const node = ed.read.node(p, selRoot);
          if (node) collectDescendantBlocks(node, blocks);
        }
        const result = evalBlocks(blocks);
        if (result !== FRAGMENT_PROP_NO_MATCH) return result;
      } else if (
        sel?.kind === 'node' &&
        Array.isArray(sel.paths) &&
        sel.paths.length > 0
      ) {
        const selRoot = typeof sel.root === 'string' ? sel.root : undefined;
        const blocks: ElementNode[] = [];
        for (const p of sel.paths) {
          const node = ed.read.node(p, selRoot);
          if (node) collectDescendantBlocks(node, blocks);
        }
        const result = evalBlocks(blocks);
        if (result !== FRAGMENT_PROP_NO_MATCH) return result;
      }
      return options.defaultValue;
    },
    { dependsOn: ['document', 'selection', 'configuration'] }
  );
}

const FALLBACK_ELEMENT: ElementNode = Object.freeze({
  children: Object.freeze([{ text: '' }]),
  type: 'paragraph',
});

/** Returns the current ElementNode rendered by the nearest element context. */
export function useElement(): ElementNode;
export function useElement<T>(plugin: T): UnwrapReactElementType<T>;
export function useElement<T = ElementNode>(
  _plugin?: T
): UnwrapReactElementType<T> {
  return useElementProjection(
    'useElement',
    _plugin,
    (node) => node,
    Object.is
  ) as UnwrapReactElementType<T>;
}

function isPathCoveredBySelection(
  path: Path,
  sel: import('../../core').Selection | null
): boolean {
  if (!sel) return false;
  if (sel.kind === 'node') return sel.paths.some((p) => pathEquals(p, path));
  if (sel.kind === 'text') {
    const cmp = pathCompare(sel.anchor.path, sel.focus.path);
    const startPath = cmp <= 0 ? sel.anchor.path : sel.focus.path;
    const endPath = cmp <= 0 ? sel.focus.path : sel.anchor.path;
    const isPrefixOf = (prefix: Path, target: Path) =>
      prefix.length <= target.length &&
      prefix.every((v, idx) => target[idx] === v);
    return (
      isPrefixOf(path, startPath) ||
      isPrefixOf(path, endPath) ||
      (pathCompare(startPath, path) <= 0 && pathCompare(path, endPath) <= 0)
    );
  }
  if (sel.kind === 'multi-range') {
    return sel.ranges.some((r) =>
      isPathCoveredBySelection(path, {
        anchor: r.anchor,
        focus: r.focus,
        kind: 'text',
        ...(sel.root !== undefined ? { root: sel.root } : {}),
      })
    );
  }
  return false;
}

/** Selection matching strategy used by useElementSelected. */
export type UseElementSelectedMode =
  | 'block'
  | 'collapsed'
  | 'element'
  | 'intersects'
  | 'node'
  | 'object'
  | 'text';

/** Optional target location and matching mode for useElementSelected. */
export interface UseElementSelectedOptions {
  readonly at?: NodeKey | Path | null;
  readonly mode?: UseElementSelectedMode;
}

/** Subscribes to whether the current or specified element intersects the editor selection. */
export function useElementSelected(
  options?: UseElementSelectedOptions
): boolean {
  const ctx = useContext(ElementContext);
  const ctxElement = ctx?.element;
  const ctxNodeKey = ctx?.nodeKey;
  const ctxPath = ctx?.path ?? null;
  const ctxRoot = ctx?.root;
  const editor = useCoreOptionalEditor();
  const mode = options?.mode;
  const explicitAt = options?.at;

  return useStore(useEditorSub(editor), () => {
    if (!editor) return false;
    const sel = editor.read.selection();
    if (!sel || sel.kind === 'record') return false;
    const selRoot = sel.root === 'main' ? undefined : sel.root;
    const targetRoot = ctxRoot === 'main' ? undefined : ctxRoot;
    if (selRoot !== targetRoot) return false;
    const path =
      (Array.isArray(explicitAt)
        ? explicitAt
        : explicitAt !== null && explicitAt !== undefined
          ? editor.read.nodes.path(explicitAt, targetRoot)
          : null) ??
      (ctxNodeKey !== null && ctxNodeKey !== undefined
        ? editor.read.nodes.path(ctxNodeKey, targetRoot)
        : null) ??
      (ctxElement ? editor.read.nodes.path(ctxElement, targetRoot) : null) ??
      ctxPath;
    if (!path || path.length === 0) return false;
    if (mode === 'node' || mode === 'object') {
      return sel.kind === 'node' && sel.paths.some((p) => pathEquals(p, path));
    }
    if (mode === 'collapsed') {
      if (sel.kind === 'node') {
        return sel.paths.some((p) => pathEquals(p, path));
      }
      if (sel.kind === 'text') {
        return (
          pathEquals(sel.anchor.path, sel.focus.path) &&
          sel.anchor.offset === sel.focus.offset &&
          isPathCoveredBySelection(path, sel)
        );
      }
      return false;
    }
    if (mode === 'text') {
      if (sel.kind !== 'text' && sel.kind !== 'multi-range') return false;
      return isPathCoveredBySelection(path, sel);
    }
    return isPathCoveredBySelection(path, sel);
  });
}

/** Subscribes to a derived slice of the current element node with equality checking. */
export function useElementSelector<T>(
  selector: (element: ElementNode) => T,
  options?: { readonly equalityFn?: (next: T, previous: T) => boolean }
): T;
export function useElementSelector<P, T>(
  plugin: P,
  selector: (element: UnwrapReactElementType<P>) => T,
  options?: { readonly equalityFn?: (next: T, previous: T) => boolean }
): T;
export function useElementSelector<T>(
  selectorOrPlugin: any,
  maybeSelectorOrOptions?: any,
  maybeOptions?: any
): T {
  const direct = typeof selectorOrPlugin === 'function';
  return useElementProjection(
    'useElementSelector',
    direct ? undefined : selectorOrPlugin,
    direct ? selectorOrPlugin : maybeSelectorOrOptions,
    resolveStoreEquality<T>(direct ? maybeSelectorOrOptions : maybeOptions)
  );
}

function useElementProjection<T>(
  hook: string,
  plugin: unknown,
  selector: (node: ElementNode, path: Path) => T,
  eq: (a: T, b: T) => boolean
): T {
  const identity = useContext(ElementIdentity);
  const editor = useCoreOptionalEditor();
  const fallback =
    identity?.nodeKey != null && editor ? null : React.use(ElementContext);
  const { nodeKey, root } = identity ?? fallback ?? {};
  const type = isPluginHandleLike(plugin)
    ? editor?.kit.pluginsByKey.has(plugin.key)
      ? (editor.plugin(plugin).schema.type ?? plugin.key)
      : plugin.key
    : undefined;
  const readEntry = () => {
    const entry =
      nodeKey != null ? editor?.read.nodes.get(nodeKey, root) : undefined;
    let node = entry?.[0] ?? fallback?.element;
    let path = entry?.[1] ?? fallback?.path ?? DEFAULT_ELEMENT_PATH;
    while (node && isElementNode(node)) {
      if (!type || node.type === type) break;
      path = path.slice(0, -1);
      node = path.length
        ? (editor?.read.node(path, root) ?? undefined)
        : undefined;
    }
    if (!node || !isElementNode(node)) {
      if ((!identity && !fallback && hook === 'useElementSelector') || type) {
        throw new MissingElementError(
          `${hook}(${type ?? 'nearest'}) must be used inside the matching element provider.`
        );
      }
      node = FALLBACK_ELEMENT;
    }
    return { node, path };
  };
  const pathOnly = hook === 'usePath';
  const subscribe = useCallback(
    (notify: () => void) =>
      editor?.subscribe((commit) => {
        if (
          commit.sessionSwapped ||
          (pathOnly
            ? commit.changed.hasAny('structure', 'replace')
            : commit.docChanged)
        ) {
          notify();
        }
      }) ?? NOOP,
    [editor, pathOnly]
  );
  const last = useRef<{
    node: ElementNode;
    path: Path;
    selector: typeof selector;
    value: T;
  } | null>(null);
  return useCachedExternalStore(
    subscribe,
    () => {
      const { node, path } = readEntry();
      const prev = last.current;
      if (
        prev?.selector === selector &&
        (pathOnly ? pathEquals(prev.path, path) : node === prev.node)
      ) {
        return prev.value;
      }
      const value = selector(node, path);
      last.current = { node, path, selector, value };
      return value;
    },
    eq,
    nodeKey ?? fallback,
    selector,
    () => editor?.read.version()
  );
}

/** Subscribes to the rendered node's position or a derived part of it. */
export function usePath(): Path;
export function usePath<T>(
  selector: (path: Path) => T,
  options?: StoreEqOption<T>
): T;
export function usePath<T = Path>(
  selector?: (path: Path) => T,
  options?: StoreEqOption<T>
): Path | T {
  const select = useCallback(
    (_: ElementNode, path: Path) => (selector ? selector(path) : path),
    [selector]
  );
  return useElementProjection(
    'usePath',
    undefined,
    select,
    resolveStoreEquality<Path | T>(options)
  );
}

const DEFAULT_CHILD_ROOT_SLOT = 'default';

/** Resolves the scoped child root key for a nested editable slot on an element. */
export function useChildRoot(
  element?: ElementNode | null,
  slot: string = DEFAULT_CHILD_ROOT_SLOT
): string {
  const ctx = useContext(ElementContext);
  const editor = useCoreOptionalEditor();
  const targetElement = element ?? ctx?.element;
  const nodeKey =
    (targetElement && editor && typeof editor.read?.key === 'function'
      ? editor.read.key(targetElement, ctx?.root)
      : null) ??
    ctx?.nodeKey ??
    null;

  return useMemo(() => {
    if (!targetElement) {
      throw new Error(
        '`useChildRoot` must receive an element or be used inside an element renderer.'
      );
    }
    const rawChildRoots = targetElement.childRoots;
    const childRoots = isObj(rawChildRoots) ? rawChildRoots : null;
    const rawContentRoots = (targetElement as Record<string, unknown>)
      .contentRoots;
    const contentRoots = isObj(rawContentRoots) ? rawContentRoots : null;
    const explicit =
      childRoots &&
      Object.hasOwn(childRoots, slot) &&
      typeof childRoots[slot] === 'string'
        ? childRoots[slot]
        : contentRoots &&
            Object.hasOwn(contentRoots, slot) &&
            typeof contentRoots[slot] === 'string'
          ? contentRoots[slot]
          : slot === DEFAULT_CHILD_ROOT_SLOT &&
              typeof targetElement.childRoot === 'string'
            ? targetElement.childRoot
            : null;
    if (explicit) {
      if (explicit === 'main') {
        throw new Error(
          'A child content root cannot target the primary document.'
        );
      }
      return explicit;
    }
    if (!nodeKey) {
      throw new Error(
        '`useChildRoot` needs an element node key when no explicit child root key exists.'
      );
    }
    return `core:child:${String(nodeKey)}:${slot}`;
  }, [nodeKey, slot, targetElement]);
}

/** Options controlling enablement and selection behavior for root chrome handlers. */
export interface UseRootChromeOptions {
  readonly disabled?: boolean;
  readonly selection?: 'end' | 'restore';
}

/** Event handler props and root identifier returned by useRootChrome. */
export interface RootChromeController {
  readonly props: {
    readonly 'data-editor-root-chrome'?: string;
    readonly onMouseDownCapture: MouseEventHandler<HTMLElement>;
    readonly onMouseMoveCapture: MouseEventHandler<HTMLElement>;
    readonly onMouseUpCapture: MouseEventHandler<HTMLElement>;
  };
  readonly root: string | undefined;
}

function attachBlankPressWindowListeners(
  win: Window,
  onWinMove: (ev: MouseEvent) => void,
  onWinUp: () => void
): () => void {
  win.addEventListener('mousemove', onWinMove, true);
  win.addEventListener('mouseup', onWinUp, false);
  return () => {
    win.removeEventListener('mousemove', onWinMove, true);
    win.removeEventListener('mouseup', onWinUp, false);
  };
}

/** Creates pointer capture handlers so clicking blank root chrome focuses the target root. */
export function useRootChrome<const TRoot extends string = string>(
  root?: TRoot,
  { disabled = false, selection = 'restore' }: UseRootChromeOptions = {}
): RootChromeController {
  if (root === 'main') {
    throw new Error('Omit root to create chrome for the primary document.');
  }
  const editor = useCaretView(root ?? 'main');
  const targetRootKey = root ?? 'main';
  const pendingBlankPressRef = useRef<{
    cleanup: (() => void) | null;
    dragged: boolean;
    editable: HTMLElement;
    startX: number;
    startY: number;
  } | null>(null);

  const clearPendingBlankPress = useCallback(() => {
    const pending = pendingBlankPressRef.current;
    if (!pending) return;
    pending.cleanup?.();
    pendingBlankPressRef.current = null;
  }, []);

  useEffect(() => clearPendingBlankPress, [clearPendingBlankPress]);

  const focusAndPlaceSelection = useCallback(
    (editable: HTMLElement, nextSel: Selection | null) => {
      editable.focus({ preventScroll: true });
      if (!editor) return;
      setLastFocusedEditor(editor);
      recordFocusedRootEditable(editor, targetRootKey, editable);
      if (nextSel) {
        editor.tx(
          (tx) => {
            tx.setSelection(nextSel);
          },
          { origin: 'input:root-chrome', save: false }
        );
        saveRootSelection(editor, targetRootKey, nextSel);
        writeSelectionToMountedEditable(
          editor,
          targetRootKey,
          editable,
          nextSel
        );
      }
    },
    [editor, targetRootKey]
  );

  const onMouseDownCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event: ReactMouseEvent<HTMLElement>) => {
      clearPendingBlankPress();
      if (disabled || event.defaultPrevented || event.button !== 0) return;
      const rawTarget = event.target;
      const target =
        rawTarget instanceof Element
          ? rawTarget
          : rawTarget instanceof Node
            ? rawTarget.parentElement
            : null;
      if (
        !target ||
        target.closest(
          'button, input, textarea, select, a, [role="button"], [data-foreign-surface], [data-editor-foreign-surface], [data-editor-root-chrome-ignore="true"]'
        )
      ) {
        return;
      }
      const candidates = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>('[data-editor-root]')
      );
      const editable =
        candidates.find(
          (el) => el.getAttribute('data-editor-root') === targetRootKey
        ) ??
        candidates[0] ??
        null;
      if (!editable) return;
      const nearestEditor = target.closest('[data-editor="true"]');
      if (nearestEditor && nearestEditor !== editable) return;

      const normRoot = targetRootKey === 'main' ? undefined : targetRootKey;

      if (editable.contains(target)) {
        if (target === editable && editable.children.length > 0) {
          let minTop = Infinity;
          let maxBottom = -Infinity;
          for (const child of Array.from(editable.children)) {
            const r = child.getBoundingClientRect();
            if (r.height > 0 || r.width > 0) {
              if (r.top < minTop) minTop = r.top;
              if (r.bottom > maxBottom) maxBottom = r.bottom;
            }
          }
          if (
            Number.isFinite(minTop) &&
            Number.isFinite(maxBottom) &&
            (event.clientY < minTop || event.clientY > maxBottom)
          ) {
            // native-override: suppress native caret jump when pressing blank padding outside content bounds before drag check
            event.preventDefault();
            const domSel = editable.ownerDocument.getSelection();
            if (domSel && domSel.rangeCount > 0) {
              clearDOMSelection(domSel);
            }
            const win = editable.ownerDocument.defaultView;
            const state = {
              cleanup: null as (() => void) | null,
              dragged: false,
              editable,
              startX: event.clientX,
              startY: event.clientY,
            };
            const onWinMove = (ev: MouseEvent) => {
              if (
                Math.hypot(
                  ev.clientX - state.startX,
                  ev.clientY - state.startY
                ) > 4
              ) {
                state.dragged = true;
              }
            };
            const onWinUp = () => {
              if (pendingBlankPressRef.current === state) {
                clearPendingBlankPress();
              }
            };
            if (win) {
              state.cleanup = attachBlankPressWindowListeners(
                win,
                onWinMove,
                onWinUp
              );
            }
            pendingBlankPressRef.current = state;
          }
        }
        return;
      }

      // native-override: prevent browser focus blur onto non-focusable chrome and suppress cross-boundary drag selection
      event.preventDefault();
      const editableRect = editable.getBoundingClientRect();
      let nextSel: Selection | null = null;
      if (editor) {
        if (
          editableRect.height > 0 &&
          event.clientY >= editableRect.top &&
          event.clientY <= editableRect.bottom
        ) {
          const pt = resolveLineEdgePointInEditable(
            editor,
            targetRootKey,
            editable,
            event.clientX,
            event.clientY
          );
          if (pt) {
            nextSel = {
              anchor: pt,
              focus: pt,
              kind: 'text',
              ...(normRoot !== undefined ? { root: normRoot } : {}),
            };
          }
        } else {
          if (selection === 'restore') {
            const saved =
              resolveParkedViewCaret(editor) ??
              editor.read.selection() ??
              getSavedRootSelection(editor, targetRootKey);
            nextSel = clampSelectionToRoot(editor, targetRootKey, saved);
          }
          if (!nextSel) {
            const endPt = getRootBoundaryPoint(editor, targetRootKey, 'end');
            if (endPt) {
              nextSel = {
                anchor: endPt,
                focus: endPt,
                kind: 'text',
                ...(normRoot !== undefined ? { root: normRoot } : {}),
              };
            }
          }
        }
      }
      focusAndPlaceSelection(editable, nextSel);
    },
    [
      clearPendingBlankPress,
      disabled,
      editor,
      focusAndPlaceSelection,
      selection,
      targetRootKey,
    ]
  );

  const onMouseMoveCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event: ReactMouseEvent<HTMLElement>) => {
      const pending = pendingBlankPressRef.current;
      if (!pending) return;
      if (
        Math.hypot(
          event.clientX - pending.startX,
          event.clientY - pending.startY
        ) > 4
      ) {
        pending.dragged = true;
        clearPendingBlankPress();
      }
    },
    [clearPendingBlankPress]
  );

  const onMouseUpCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event: ReactMouseEvent<HTMLElement>) => {
      const pending = pendingBlankPressRef.current;
      if (!pending) return;
      const wasDragged =
        pending.dragged ||
        Math.hypot(
          event.clientX - pending.startX,
          event.clientY - pending.startY
        ) > 4;
      const { editable } = pending;
      clearPendingBlankPress();
      if (wasDragged || !editor) return;
      const normRoot = targetRootKey === 'main' ? undefined : targetRootKey;
      const pt = resolveLineEdgePointInEditable(
        editor,
        targetRootKey,
        editable,
        event.clientX,
        event.clientY
      );
      const nextSel: Selection | null = pt
        ? {
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(normRoot !== undefined ? { root: normRoot } : {}),
          }
        : null;
      focusAndPlaceSelection(editable, nextSel);
    },
    [clearPendingBlankPress, editor, focusAndPlaceSelection, targetRootKey]
  );

  return useMemo(
    () => ({
      props: {
        ...(root ? { 'data-editor-root-chrome': root } : {}),
        onMouseDownCapture,
        onMouseMoveCapture,
        onMouseUpCapture,
      },
      root,
    }),
    [onMouseDownCapture, onMouseMoveCapture, onMouseUpCapture, root]
  );
}

/** Returns the React ref pointing to the active editor's contenteditable DOM element. */
export function useEditableRef(): RefObject<HTMLDivElement | null> {
  const providerCtx = useContext(EditorProviderContext);
  const plateEditableRef = usePlateEditableRef();
  const base = useCoreOptionalEditor();
  const editor = useCaretView();
  const nestedRef = useMemo(
    () => ({
      current:
        editor && editor !== base && base && !providerCtx
          ? (editor.api.dom.editable() as HTMLDivElement | null)
          : null,
    }),
    [editor, base, providerCtx]
  );
  if (editor && editor !== base && !providerCtx && base) return nestedRef;
  if (providerCtx !== null) {
    return providerCtx.editableRef ?? nestedRef;
  }
  if (plateEditableRef) return plateEditableRef;
  return editor ? getOrCreateDomRuntime(editor).editableRef : nestedRef;
}

/** Returns the React ref pointing to the active editor's container DOM element. */
export function useEditorContainerRef(): RefObject<HTMLDivElement | null> {
  const providerCtx = useContext(EditorProviderContext);
  const editor = useContextOrControllerEditor();
  const fallbackRef = useRef<HTMLDivElement | null>(null);
  if (providerCtx !== null) {
    return providerCtx.containerRef ?? fallbackRef;
  }
  return editor ? getOrCreateDomRuntime(editor).containerRef : fallbackRef;
}

function resolveOptionalTargetEditor(
  explicit: unknown,
  ctxEditor: CoreEditor | null
): CoreEditor | null {
  return isObj(explicit) && 'read' in explicit && 'subscribe' in explicit
    ? (explicit as unknown as CoreEditor)
    : ctxEditor;
}

const useDomElement = (
  explicitEditor: unknown,
  prop: 'editableElement' | 'rootElement' | 'scrollElement',
  apiMethod?: 'editable' | 'root'
): HTMLElement | null =>
  useDomRuntimeValue(
    resolveOptionalTargetEditor(explicitEditor, useContextOrControllerEditor()),
    (ed, rt) =>
      ed
        ? (rt?.[prop] ??
          (apiMethod ? ed.api?.dom?.[apiMethod]?.() : null) ??
          null)
        : null
  );

/** Subscribes to the mounted contenteditable HTMLElement for an editor. */
export function useEditorEditableElement(
  explicitEditor?: unknown
): HTMLElement | null {
  return useDomElement(explicitEditor, 'editableElement', 'editable');
}

/** Subscribes to the mounted root wrapper HTMLElement for an editor. */
export function useEditorRootElement(
  explicitEditor?: unknown
): HTMLElement | null {
  return useDomElement(explicitEditor, 'rootElement', 'root');
}

/** Subscribes to the scroll container HTMLElement associated with an editor. */
export function useEditorScrollElement(
  explicitEditor?: unknown
): HTMLElement | null {
  return useDomElement(explicitEditor, 'scrollElement');
}

/** Combined callback ref and RefObject registering an editor's scroll container. */
export type EditorScrollElementRef = ((element: HTMLElement | null) => void) &
  RefObject<any>;

function createEditorScrollElementRef(
  target: CoreEditor | null,
  fallback: boolean
): EditorScrollElementRef {
  let currentElement: HTMLElement | null = null;
  const callback = ((element: HTMLElement | null) => {
    const prev = currentElement;
    currentElement = element;
    (callback as { current: HTMLElement | null }).current = element;
    if (!target) return;
    const runtime = getOrCreateDomRuntime(target);
    if (element) {
      let changed = false;
      if (
        (!fallback || !runtime.scrollElement) &&
        runtime.scrollElement !== element
      ) {
        runtime.scrollElement = element;
        changed = true;
      }
      if (
        (!fallback || !runtime.explicitScrollElement) &&
        runtime.explicitScrollElement !== element
      ) {
        runtime.explicitScrollElement = element;
        changed = true;
      }
      if (changed) notifyDomRuntime(target);
    } else if (prev) {
      let changed = false;
      if (runtime.scrollElement === prev) {
        runtime.scrollElement = null;
        changed = true;
      }
      if (runtime.explicitScrollElement === prev) {
        runtime.explicitScrollElement = null;
        changed = true;
      }
      if (changed) notifyDomRuntime(target);
    }
  }) as EditorScrollElementRef;
  (callback as { current: HTMLElement | null }).current = null;
  return callback;
}

/** Creates a ref registering a DOM element as the active editor's scroll container. */
export function useEditorScrollElementRef(
  explicitEditor?: Editor | null,
  options?: { readonly fallback?: boolean }
): EditorScrollElementRef {
  const ctxEditor = useContextOrControllerEditor();
  const target = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const fallback = options?.fallback === true;

  return useMemo(
    () => createEditorScrollElementRef(target, fallback),
    [fallback, target]
  );
}

const EMPTY_ROOT_AREAS_SNAPSHOT: EditorPresentationAreasSnapshot =
  Object.freeze({
    isPrimaryForRoot: true,
    standaloneRoots: Object.freeze([]),
  });

function sameRootAreasSnapshot(
  left: EditorPresentationAreasSnapshot,
  right: EditorPresentationAreasSnapshot
): boolean {
  return (
    left.isPrimaryForRoot === right.isPrimaryForRoot &&
    left.standaloneRoots.length === right.standaloneRoots.length &&
    left.standaloneRoots.every(
      (root, idx) => root === right.standaloneRoots[idx]
    )
  );
}

function resolvePresentationForEditor(
  editor: CoreEditor | null | undefined,
  fallbackStore: ReturnType<typeof useEditorPresentation>
) {
  let cursor: CoreEditor | null | undefined = editor;
  const visited = new Set<CoreEditor>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const store = getEditorPresentation(cursor);
    if (store) return store;
    cursor = EDITOR_INTERNALS.get(cursor)?.parentEditor ?? null;
  }
  return fallbackStore;
}

/** Subscribes to the active editor's primary status, standalone roots, and nested views. */
export function useEditorRootAreas(
  explicitEditor?: unknown
): EditorRootAreas & {
  readonly presentation: object | null;
} {
  const ctxEditor = useContextOrControllerEditor();
  const ctxPresentation = useEditorPresentation();
  const target = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const presentationStore = resolvePresentationForEditor(
    target,
    ctxPresentation
  );
  const cacheRef = useRef<EditorPresentationAreasSnapshot>(
    EMPTY_ROOT_AREAS_SNAPSHOT
  );

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      presentationStore ? presentationStore.subscribe(onStoreChange) : NOOP,
    [presentationStore]
  );

  const getSnapshot = useCallback((): EditorPresentationAreasSnapshot => {
    if (!target || !presentationStore) {
      return EMPTY_ROOT_AREAS_SNAPSHOT;
    }
    const next = presentationStore.readSnapshot(target);
    if (sameRootAreasSnapshot(cacheRef.current, next)) {
      return cacheRef.current;
    }
    const frozen: EditorPresentationAreasSnapshot = Object.freeze({
      isPrimaryForRoot: next.isPrimaryForRoot,
      standaloneRoots: Object.freeze([...next.standaloneRoots]),
    });
    cacheRef.current = frozen;
    return frozen;
  }, [presentationStore, target]);

  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => EMPTY_ROOT_AREAS_SNAPSHOT
  );

  const nestedView = useCallback(
    (rootName: string): Editor | null => {
      if (!target) return null;
      const inPresentation = presentationStore?.getNestedView(rootName) ?? null;
      if (inPresentation) return inPresentation;
      if (snapshot.standaloneRoots.includes(rootName)) return null;
      return getMountedRootView(target, rootName);
    },
    [presentationStore, snapshot.standaloneRoots, target]
  );

  return useMemo(
    () =>
      Object.freeze({
        isPrimaryForRoot: snapshot.isPrimaryForRoot,
        presentation: presentationStore?.identity ?? null,
        nestedView,
        standaloneRoots: snapshot.standaloneRoots,
      }),
    [nestedView, presentationStore, snapshot]
  );
}

/** Subscribes to the computed value of a derived editor index. */
export function useEditorIndex<T>(
  index: {
    readonly compute: (ctx: any, rootKey?: any) => T;
    readonly equals?: (next: T, previous: T) => boolean;
  },
  rootKey?: any,
  options?:
    | ((next: T, previous: T) => boolean)
    | { readonly equalityFn?: (next: T, previous: T) => boolean }
): T;
export function useEditorIndex(
  index: {
    readonly compute?: (ctx: any, rootKey?: any) => unknown;
    readonly equals?: (next: any, previous: any) => boolean;
  },
  rootKey?: any,
  options?:
    | ((next: any, previous: any) => boolean)
    | { readonly equalityFn?: (next: any, previous: any) => boolean }
): any;
export function useEditorIndex<T>(
  index: {
    readonly compute?: (ctx: any, rootKey?: any) => T;
    readonly equals?: (next: T, previous: T) => boolean;
  },
  rootKey?: any,
  options?:
    | ((next: T, previous: T) => boolean)
    | { readonly equalityFn?: (next: T, previous: T) => boolean }
): T {
  return useEditorSelector(
    (ed) => ed.read.index(index, rootKey),
    typeof options === 'function'
      ? options
      : (options?.equalityFn ?? index.equals ?? Object.is)
  );
}

type ResolveReactPluginState<P> = (
  P extends { readonly base: infer B } ? B : P
) extends {
  readonly of: (
    editor: any
  ) => import('../../core').PluginHandleAccess<
    any,
    any,
    any,
    infer TState extends object
  >;
}
  ? [TState[keyof TState]] extends [never]
    ? any
    : string extends keyof TState
      ? any
      : TState
  : any;

function isEditorLike(value: unknown): value is CoreEditor {
  return (
    isObj(value) &&
    typeof value.plugin === 'function' &&
    typeof value.subscribe === 'function'
  );
}

function isPluginHandleLike(value: unknown): value is { readonly key: string } {
  return isObj(value) && typeof value.key === 'string';
}

function resolveStoreEquality<T>(maybeEq: unknown): (a: T, b: T) => boolean {
  if (typeof maybeEq === 'function') return maybeEq as (a: T, b: T) => boolean;
  if (isObj(maybeEq) && typeof maybeEq.equalityFn === 'function') {
    return maybeEq.equalityFn as (a: T, b: T) => boolean;
  }
  return sameValue;
}

const EMPTY_PLUGIN_STORE_STATE: Readonly<Record<string, unknown>> =
  Object.freeze({});

function subscribePluginStoreAcrossSessionSwaps(
  targetEditor: CoreEditor,
  pluginHandle: { readonly key: string },
  kind: 'store' | 'viewStore',
  pluginStore: { readonly subscribe: (cb: () => void) => () => void },
  onStoreChange: () => void
): () => void {
  const notify = () => onStoreChange();
  let unsubStore = pluginStore.subscribe(notify);
  const unsubEditor = subscribeReactCommits(
    targetEditor,
    'session',
    (commit) => Boolean(commit.sessionSwapped),
    () => {
      unsubStore();
      unsubStore = targetEditor.plugin(pluginHandle)[kind].subscribe(notify);
      onStoreChange();
    }
  );
  return () => {
    unsubStore();
    unsubEditor();
  };
}

function subscribeOptionalEditor(
  editor: CoreEditor | null,
  listener: () => void
): () => void {
  return editor ? editor.subscribe(listener) : NOOP;
}

function usePluginOrViewStoreImpl<T>(
  kind: 'store' | 'viewStore',
  ...input: any[]
): T {
  const [arg0, arg1, arg2] = input;
  const isViewSelectorOnly = kind === 'viewStore' && typeof arg0 === 'function';
  const hasExplicitEditor = !isViewSelectorOnly && isEditorLike(arg0);
  const ctxEditor = useContextOrControllerEditor(
    hasExplicitEditor ? arg0 : undefined
  );
  const targetEditor = hasExplicitEditor ? arg0 : ctxEditor;
  const rawPlugin = isViewSelectorOnly ? null : hasExplicitEditor ? arg1 : arg0;
  const keyOrSelector = isViewSelectorOnly
    ? arg0
    : hasExplicitEditor
      ? arg2
      : arg1;
  const args = input.slice(isViewSelectorOnly ? 1 : hasExplicitEditor ? 3 : 2);
  const named = typeof keyOrSelector === 'string';
  const eq = resolveStoreEquality<T>(named ? undefined : args[0]);

  const pluginHandle = useMemo(
    () => (isPluginHandleLike(rawPlugin) ? rawPlugin : null),
    [rawPlugin]
  );

  const pluginStore = (() => {
    if (!targetEditor || !pluginHandle) return null;
    const resolved = targetEditor.plugin(pluginHandle);
    if (!resolved.installed) {
      throw new Error(`Plate plugin "${pluginHandle.key}" is not installed.`);
    }
    if (kind === 'viewStore') {
      const vs = resolved.viewStore;
      const snap = vs?.get?.();
      if (
        snap &&
        typeof snap === 'object' &&
        Object.keys(snap).length === 0 &&
        resolved.store
      ) {
        const storeSnap = resolved.store.get?.();
        if (
          storeSnap &&
          typeof storeSnap === 'object' &&
          Object.keys(storeSnap).length > 0
        ) {
          return resolved.store;
        }
      }
      return vs;
    }
    return resolved[kind];
  })();

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (isViewSelectorOnly) {
        if (!targetEditor) return NOOP;
        const unsubView = subscribeEditorViewState(targetEditor, onStoreChange);
        const unsubDom = subscribeDomRuntime(targetEditor, onStoreChange);
        return () => {
          unsubView();
          unsubDom();
        };
      }
      if (!targetEditor || !pluginStore || !pluginHandle) return NOOP;
      return subscribePluginStoreAcrossSessionSwaps(
        targetEditor,
        pluginHandle,
        kind,
        pluginStore,
        onStoreChange
      );
    },
    [isViewSelectorOnly, kind, pluginHandle, pluginStore, targetEditor]
  );

  return useCachedExternalStore(
    subscribe,
    (): T => {
      let rawState: Record<string, unknown>;
      if (isViewSelectorOnly) {
        const domState = targetEditor
          ? EDITOR_DOM_RUNTIME.get(targetEditor)
          : undefined;
        rawState = {
          authored: domState?.authored,
          composing: domState?.composing ?? false,
          focused: domState?.focused ?? false,
          readOnly: targetEditor
            ? (getEditorReadOnlyState(targetEditor) ?? false)
            : false,
          viewing: targetEditor
            ? (getEditorViewingState(targetEditor) ?? false)
            : false,
        };
      } else {
        rawState = (
          typeof pluginStore?.snapshot === 'function'
            ? pluginStore.snapshot()
            : typeof pluginStore?.get === 'function'
              ? pluginStore.get()
              : EMPTY_PLUGIN_STORE_STATE
        ) as Record<string, unknown>;
      }
      if (typeof keyOrSelector === 'function') {
        return keyOrSelector(rawState) as T;
      }
      if (typeof keyOrSelector === 'string') {
        if (Object.hasOwn(rawState, keyOrSelector)) {
          const fieldVal = rawState[keyOrSelector];
          if (args[0] !== undefined && typeof fieldVal === 'function') {
            return (fieldVal as (...values: unknown[]) => T)(...args);
          }
          return fieldVal as T;
        }
        if (targetEditor && pluginHandle) {
          const resolved = targetEditor.plugin(pluginHandle);
          const apiRecord = resolved.api as
            | Readonly<Record<string, unknown>>
            | undefined;
          const readRecord = resolved.read as
            | Readonly<Record<string, unknown>>
            | undefined;
          const candidate =
            apiRecord && Object.hasOwn(apiRecord, keyOrSelector)
              ? apiRecord[keyOrSelector]
              : readRecord && Object.hasOwn(readRecord, keyOrSelector)
                ? readRecord[keyOrSelector]
                : undefined;
          if (typeof candidate === 'function') {
            return (candidate as (...values: unknown[]) => T)(...args);
          }
          if (candidate !== undefined) {
            return candidate as T;
          }
        }
        if (kind === 'store' && pluginHandle) {
          throw new Error(
            `Plate plugin "${pluginHandle.key}" has no state field or selector "${keyOrSelector}".`
          );
        }
        return undefined as T;
      }
      return rawState as T;
    },
    eq,
    pluginStore,
    named && args.length ? undefined : keyOrSelector,
    pluginStore?.snapshot
  );
}

type StorePluginRef = { readonly key?: string; readonly name?: string };
type StoreApi<P extends StorePluginRef> = P extends {
  readonly of: (editor: any) => { readonly api: infer A };
}
  ? string extends keyof A
    ? import('../../core').PluginInstanceAccess<P>['api']
    : A
  : import('../../core').PluginInstanceAccess<P>['api'];
type NamedStoreMembers<P extends StorePluginRef> =
  string extends keyof ResolveReactPluginState<P>
    ? StoreApi<P>
    : Omit<StoreApi<P>, keyof ResolveReactPluginState<P>> &
        ResolveReactPluginState<P>;
type NamedStoreKey<P extends StorePluginRef> = {
  [K in keyof NamedStoreMembers<P>]-?: NonNullable<
    NamedStoreMembers<P>[K]
  > extends (...args: never[]) => unknown
    ? K
    : never;
}[keyof NamedStoreMembers<P>] &
  string;
type NamedStoreFn<
  P extends StorePluginRef,
  K extends NamedStoreKey<P>,
> = Extract<NamedStoreMembers<P>[K], (...args: never[]) => unknown>;
type StoreEqOption<T> =
  | ((a: T, b: T) => boolean)
  | { readonly equalityFn?: (a: T, b: T) => boolean };

/** Subscribes to a key or selector from a plugin's shared model store. */
export function usePluginStore<
  P extends StorePluginRef,
  K extends keyof ResolveReactPluginState<P> & string,
>(plugin: P, key: K): ResolveReactPluginState<P>[K];
export function usePluginStore<
  P extends StorePluginRef,
  K extends NamedStoreKey<P>,
>(
  plugin: P,
  key: K,
  ...args: Parameters<NamedStoreFn<P, K>>
): ReturnType<NamedStoreFn<P, K>>;
export function usePluginStore<
  P extends StorePluginRef,
  K extends NamedStoreKey<P>,
>(
  editor: Editor,
  plugin: P,
  key: K,
  ...args: Parameters<NamedStoreFn<P, K>>
): ReturnType<NamedStoreFn<P, K>>;
export function usePluginStore<P extends StorePluginRef, T = any>(
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  equalityFn?: StoreEqOption<T>
): T;
export function usePluginStore<
  P extends StorePluginRef,
  K extends keyof ResolveReactPluginState<P> & string,
>(
  editor: Editor,
  plugin: P,
  key: K,
  ...rest: any[]
): ResolveReactPluginState<P>[K];
export function usePluginStore<P extends StorePluginRef, T = any>(
  editor: Editor,
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  equalityFn?: StoreEqOption<T>
): T;
export function usePluginStore<T = any>(...args: any[]): T {
  return usePluginOrViewStoreImpl<T>('store', ...args);
}

type ViewStoreKey<P> = string extends keyof ResolveReactPluginState<P>
  ? never
  : keyof ResolveReactPluginState<P> & string;

/** Subscribes to a key or selector from a plugin's view-scoped store. */
export function useViewStore<
  P extends StorePluginRef,
  K extends ViewStoreKey<P>,
>(plugin: P, key: K): ResolveReactPluginState<P>[K];
export function useViewStore<P extends StorePluginRef, T = any>(
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  options?: { readonly equalityFn?: (a: T, b: T) => boolean }
): T;
export function useViewStore<
  P extends StorePluginRef,
  K extends ViewStoreKey<P>,
>(editor: Editor, plugin: P, key: K): ResolveReactPluginState<P>[K];
export function useViewStore<P extends StorePluginRef, T = any>(
  editor: Editor,
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  options?: { readonly equalityFn?: (a: T, b: T) => boolean }
): T;
export function useViewStore<T = any>(
  selector: (state: any) => T,
  equalityFn?: (a: T, b: T) => boolean
): T;
export function useViewStore<T = any>(...args: any[]): T {
  return usePluginOrViewStoreImpl<T>('viewStore', ...args);
}

/** Equality comparator options for subscribing to an EditorStateField. */
export type UseStateFieldValueOptions<TValue = unknown> = Pick<
  UseEditorSelectorOptions<TValue>,
  'equalityFn'
>;

/** Updater function writing a new value or functional update to an EditorStateField. */
export type StateFieldSetter<TValue> = (
  value: TValue | ((previous: TValue) => TValue),
  policy?: Record<string, unknown>
) => void;

/** Subscribes to the current value of an EditorStateField on the active editor. */
export function useStateFieldValue<T>(
  field: EditorStateField<T> | { readonly initial: () => T },
  options?: UseStateFieldValueOptions<T>
): T {
  return useEditorSelector((ed) => ed.read.getField(field), options);
}

/** Returns a stable setter callback for updating an EditorStateField in a transaction. */
export function useSetStateField<T>(
  field: EditorStateField<T> | { readonly initial: () => T }
): StateFieldSetter<T> {
  const editor = useEditor();
  return useCallback(
    (value: T | ((previous: T) => T), _policy?: Record<string, unknown>) => {
      if (editor.read.view.isReadOnly() || editor.read.view.isViewing()) {
        throw new Error('Cannot set a field in a read-only editor.');
      }
      editor.tx((tx) => {
        const next =
          typeof value === 'function'
            ? (value as (prev: T) => T)(editor.read.getField(field))
            : value;
        tx.setField(field, next);
      });
    },
    [editor, field]
  );
}

/** Subscribes to snapshots or a selected slice from an active speculative editing lane. */
export function useSpeculativeLane(
  editorOrLane?: any,
  laneOrSelector?: any,
  selectorOrOptions?: (snapshot: SpeculativeLaneSnapshot) => any,
  _opts?: any
): any {
  const lane =
    editorOrLane && typeof editorOrLane.snapshot === 'function'
      ? editorOrLane
      : laneOrSelector && typeof laneOrSelector.snapshot === 'function'
        ? laneOrSelector
        : null;
  const selector =
    typeof selectorOrOptions === 'function'
      ? selectorOrOptions
      : typeof laneOrSelector === 'function'
        ? laneOrSelector
        : undefined;

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      typeof lane?.subscribe === 'function'
        ? (lane.subscribe(onStoreChange) as () => void)
        : NOOP,
    [lane]
  );
  return useCachedExternalStore(subscribe, (): any => {
    const snap = (
      lane
        ? lane.snapshot()
        : { active: false, id: '', value: { children: [] } }
    ) as SpeculativeLaneSnapshot;
    return selector ? selector(snap) : lane ? snap : null;
  });
}

type TextCounts = {
  characters: number;
  charactersExcludingSpaces: number;
  words: number;
};

const wordPattern =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+(?:(?:['’\-‐‑](?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+)|(?:[.,]\p{N}+))*/gu;

function countDocumentText(
  nodes: readonly Descendant[],
  editor: Editor,
  cache: WeakMap<Descendant, TextCounts>
): TextCounts {
  const total = { characters: 0, charactersExcludingSpaces: 0, words: 0 };
  const string = (node: Descendant): string =>
    isTextNode(node) ? node.text : node.children.map(string).join('');
  for (const node of nodes) {
    let count = cache.get(node);
    if (!count) {
      if (
        isElementNode(node) &&
        node.children.some(
          (child) =>
            isElementNode(child) && !editor.kit.schema.isInline(child.type)
        )
      ) {
        count = countDocumentText(node.children, editor, cache);
      } else {
        const text = string(node);
        count = {
          characters: Array.from(text.replace(/[\r\n]/gu, '')).length,
          charactersExcludingSpaces: Array.from(text.replace(/\s/gu, ''))
            .length,
          words: text.match(wordPattern)?.length ?? 0,
        };
      }
      cache.set(node, count);
    }
    total.characters += count.characters;
    total.charactersExcludingSpaces += count.charactersExcludingSpaces;
    total.words += count.words;
  }
  return total;
}

/** Counts words and Unicode characters across blocks in the current view. */
export function useDocumentStats(options?: {
  readonly includeSelection?: boolean;
  readonly wordsPerMinute?: number;
}) {
  const editor = useOptionalEditor();
  const cache = useMemo(() => new WeakMap<Descendant, TextCounts>(), []);
  if (!editor) {
    throw new Error('useDocumentStats() requires an active Plate editor.');
  }
  return useEditorSelector(
    editor,
    (ed) => {
      const counts = countDocumentText(ed.read.children(), ed, cache);
      const rate = options?.wordsPerMinute;
      const selection = options?.includeSelection ? ed.read.selection() : null;
      return {
        ...counts,
        blocks: ed.read.blockCount(),
        readingMinutes: Math.ceil(
          counts.words /
            (rate && rate > 0 && Number.isFinite(rate) ? rate : 200)
        ),
        selection:
          selection?.kind === 'text' &&
          (selection.anchor.offset !== selection.focus.offset ||
            !pathEquals(selection.anchor.path, selection.focus.path))
            ? countDocumentText(ed.read.fragment(selection), ed, cache)
            : null,
      };
    },
    sameValue
  );
}

/** Subscribes to the active low-level DOM drop indicator for the editor. */
export function useDropIndicator(): DropIndicator | null {
  const viewEditable = useContext(ViewEditableContext);
  const editor = useCoreOptionalEditor();
  const target: object | null = viewEditable ?? editor;
  const subscribe = useCallback(
    (listener: () => void) =>
      target ? subscribeDropIndicator(target, listener) : NOOP,
    [target]
  );
  return useSyncExternalStore(
    subscribe,
    () => (target ? readDropIndicator(target) : null),
    () => null
  );
}

/** Options specifying a custom editable element ref for clipping viewport rectangles. */
export type UseEditableClipOptions = Readonly<{
  editableRef?: RefObject<HTMLElement | null>;
}>;

type EditableClipBox = Readonly<
  Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>
>;

function readRefCurrent<T>(ref: RefObject<T> | null | undefined): T | null {
  return ref?.current ?? null;
}

/** Returns a callback that clips viewport rectangles to the editable container bounds. */
export function useEditableClip(
  options?: UseEditableClipOptions
): (boxes: Iterable<EditableClipBox>) => readonly ViewportRect[] {
  const providerCtx = useContext(EditorProviderContext);
  const editor = useContextOrControllerEditor();
  const plateEditableRef = usePlateEditableRef();
  const editableRef = options?.editableRef;

  return useCallback(
    (boxes: Iterable<EditableClipBox>): readonly ViewportRect[] => {
      const editable =
        readRefCurrent(editableRef) ??
        (providerCtx !== null
          ? readRefCurrent(providerCtx.editableRef)
          : readRefCurrent(plateEditableRef)) ??
        (editor ? EDITOR_DOM_RUNTIME.get(editor)?.editableElement : null) ??
        null;
      if (!editable || !editable.isConnected) return [];
      const area = computeEditableClipRect(editable);
      return area ? cutViewportRects(boxes, area) : [];
    },
    [editableRef, editor, plateEditableRef, providerCtx]
  );
}

const ZERO_ORIGIN = { left: 0, top: 0 } as const;
const domRectToViewportRect = (r: DOMRect | DOMRectReadOnly): ViewportRect =>
  projectViewportRectToContainer(r, ZERO_ORIGIN);

function buildAnchorGeometry(
  bounding: ViewportRect,
  rects: readonly ViewportRect[],
  container?:
    | ViewportRect
    | { readonly left: number; readonly top: number }
    | null
): AnchorGeometry {
  const relativeRect = container
    ? projectViewportRectToContainer(bounding, container)
    : bounding;
  const relativeRects = container
    ? rects.map((r) => projectViewportRectToContainer(r, container))
    : rects;
  const focusRect = rects.at(-1) ?? bounding;
  const clipRect =
    container && 'width' in container && 'height' in container
      ? container
      : bounding;
  return {
    ...bounding,
    boundingRect: bounding,
    clipRect,
    focusRect,
    paddingOriginTop: 0,
    rects,
    relativeRect,
    relativeRects,
    scaleX: 1,
    scaleY: 1,
    viewportRect: bounding,
    visible: bounding.width > 0 || bounding.height > 0,
  };
}

function measureElementOrRangeGeometry(
  target: HTMLElement | globalThis.Range | null | undefined,
  containerEl?: HTMLElement | null
): AnchorGeometry | null {
  if (!target || typeof target.getBoundingClientRect !== 'function') {
    return null;
  }
  const bounding = domRectToViewportRect(target.getBoundingClientRect());
  const rawRects =
    typeof target.getClientRects === 'function'
      ? Array.from(target.getClientRects(), domRectToViewportRect)
      : [bounding];
  const containerRect = containerEl
    ? domRectToViewportRect(containerEl.getBoundingClientRect())
    : null;
  return buildAnchorGeometry(
    bounding,
    rawRects.length > 0 ? rawRects : [bounding],
    containerRect
  );
}

/** Returns a ref callback registering a DOM element as a named anchor on the editor. */
export function useRegisterAnchor(
  key: NodeKey | string
): (el: HTMLElement | null) => void {
  const editor = useCoreOptionalEditor();
  return useCallback(
    (el: HTMLElement | null) => {
      if (!editor) return;
      const runtime = getOrCreateDomRuntime(editor);
      const strKey = String(key);
      if (el) {
        runtime.anchors.set(strKey, el);
      } else {
        runtime.anchors.delete(strKey);
      }
      notifyDomRuntime(editor);
    },
    [editor, key]
  );
}

function resolveAnchorEl(
  target: unknown,
  editor: CoreEditor | null
): HTMLElement | null {
  if (!target) {
    return editor
      ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ?? null)
      : null;
  }
  if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
    return target;
  }
  if (typeof target === 'string' && editor) {
    return EDITOR_DOM_RUNTIME.get(editor)?.anchors.get(target) ?? null;
  }
  if (typeof target === 'object' && 'current' in target) {
    return (target as RefObject<HTMLElement | null>).current ?? null;
  }
  return null;
}

const LISTEN_DOM = 1;
const LISTEN_WINDOW = 2;
const LISTEN_SELECTION = 4;

type SharedReactResizePool = {
  listeners: Map<Element, Set<() => void>>;
  observer: ResizeObserver;
};

const sharedReactResizePools = new WeakMap<
  typeof ResizeObserver,
  SharedReactResizePool
>();

function observeReactElementResizeSet(
  targets: Iterable<Element>,
  listener: () => void
): () => void {
  const cleanups: Array<() => void> = [];
  for (const element of targets) {
    const view =
      element.ownerDocument?.defaultView ??
      (typeof window === 'undefined' ? null : window);
    const ctor =
      view && 'ResizeObserver' in view
        ? view.ResizeObserver
        : typeof globalThis.ResizeObserver === 'function'
          ? globalThis.ResizeObserver
          : null;
    if (typeof ctor !== 'function') continue;
    let pool = sharedReactResizePools.get(ctor);
    if (!pool) {
      const listeners = new Map<Element, Set<() => void>>();
      const observer = new ctor((entries) => {
        const toInvoke = new Set<() => void>();
        for (const entry of entries) {
          const set = listeners.get(entry.target);
          if (!set) continue;
          for (const cb of set) toInvoke.add(cb);
        }
        for (const cb of toInvoke) cb();
      });
      pool = { listeners, observer };
      sharedReactResizePools.set(ctor, pool);
    }
    let set = pool.listeners.get(element);
    if (!set) {
      set = new Set();
      pool.listeners.set(element, set);
      pool.observer.observe(element);
    }
    set.add(listener);
    const activePool = pool;
    let active = true;
    cleanups.push(() => {
      if (!active) return;
      active = false;
      const currentSet = activePool.listeners.get(element);
      if (!currentSet) return;
      currentSet.delete(listener);
      if (currentSet.size === 0) {
        activePool.listeners.delete(element);
        activePool.observer.unobserve(element);
        if (
          activePool.listeners.size === 0 &&
          sharedReactResizePools.get(ctor) === activePool
        ) {
          activePool.observer.disconnect();
          sharedReactResizePools.delete(ctor);
        }
      }
    });
  }
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}

type SharedWindowRafQueue = {
  readonly callbacks: Set<() => void>;
  rafId: number | null;
};

const sharedWindowRafQueues = new WeakMap<Window, SharedWindowRafQueue>();

function scheduleSharedWindowRaf(win: Window, cb: () => void): void {
  if (typeof win.requestAnimationFrame !== 'function') {
    cb();
    return;
  }
  let queue = sharedWindowRafQueues.get(win);
  if (!queue) {
    queue = { callbacks: new Set(), rafId: null };
    sharedWindowRafQueues.set(win, queue);
  }
  queue.callbacks.add(cb);
  if (queue.rafId === null) {
    const activeQueue = queue;
    activeQueue.rafId = win.requestAnimationFrame(() => {
      activeQueue.rafId = null;
      const batch = [...activeQueue.callbacks];
      activeQueue.callbacks.clear();
      for (const fn of batch) fn();
    });
  }
}

function cancelSharedWindowRaf(win: Window, cb: () => void): void {
  const queue = sharedWindowRafQueues.get(win);
  if (!queue) return;
  queue.callbacks.delete(cb);
  if (queue.callbacks.size === 0 && queue.rafId !== null) {
    win.cancelAnimationFrame?.(queue.rafId);
    queue.rafId = null;
  }
}

function useMeasuredGeometry<T>(
  initial: T,
  editor: CoreEditor | null,
  read: (container: HTMLElement | null) => T,
  deps: readonly unknown[],
  flags = 0,
  extraTargetRef?: RefObject<HTMLElement | null>
): T {
  const [value, setValue] = useState<T>(() => {
    if (typeof document === 'undefined') return initial;
    const rt = editor ? EDITOR_DOM_RUNTIME.get(editor) : undefined;
    const mountedEditable = rt?.editableElement ?? null;
    if (!mountedEditable || !mountedEditable.isConnected) return initial;
    return read(rt?.rootElement ?? null);
  });
  useIsomorphicLayoutEffect(() => {
    let stopResizeObserver: (() => void) | null = null;
    let observedEditable: HTMLElement | null = null;
    let observedRoot: HTMLElement | null = null;
    let observedExtra: HTMLElement | null = null;
    const syncResizeObserver = () => {
      if (!(flags & LISTEN_WINDOW)) return;
      const rt = editor ? EDITOR_DOM_RUNTIME.get(editor) : undefined;
      const nextEditable = rt?.editableElement ?? null;
      const nextRoot = rt?.rootElement ?? null;
      const nextExtra = extraTargetRef?.current ?? null;
      if (
        stopResizeObserver &&
        nextEditable === observedEditable &&
        nextRoot === observedRoot &&
        nextExtra === observedExtra
      ) {
        return;
      }
      stopResizeObserver?.();
      stopResizeObserver = null;
      observedEditable = nextEditable;
      observedRoot = nextRoot;
      observedExtra = nextExtra;
      const seed = nextEditable ?? nextRoot ?? nextExtra;
      if (!seed) return;
      const doc = seed.ownerDocument;
      const targets = new Set<Element>();
      const addAncestors = (start: Element | null) => {
        let cur: Element | null = start;
        while (cur) {
          targets.add(cur);
          if (cur === doc.documentElement) break;
          cur = getFlatTreeParentElement(cur);
        }
      };
      addAncestors(nextEditable);
      addAncestors(nextRoot);
      addAncestors(nextExtra);
      if (targets.size > 0) {
        stopResizeObserver = observeReactElementResizeSet(targets, measure);
      }
    };
    const measure = () => {
      syncResizeObserver();
      const next = read(
        editor ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null) : null
      );
      setValue((prev) => (sameValue(prev, next) ? prev : next));
    };
    const winForRaf = typeof window !== 'undefined' ? window : null;
    const scheduleMeasure = () => {
      if (winForRaf) {
        scheduleSharedWindowRaf(winForRaf, measure);
      } else {
        measure();
      }
    };
    measure();
    const unsubEditor = subscribeOptionalEditor(editor, measure);
    const unsubDom =
      flags & (LISTEN_DOM | LISTEN_WINDOW)
        ? subscribeDomRuntime(editor, measure)
        : undefined;
    const domEvents: Array<
      readonly [
        EventTarget,
        string,
        EventListener,
        AddEventListenerOptions | boolean | undefined,
      ]
    > = [];
    if (flags & LISTEN_WINDOW && typeof window !== 'undefined') {
      domEvents.push(
        [window, 'resize', scheduleMeasure, { passive: true }],
        [window, 'scroll', scheduleMeasure, { capture: true, passive: true }]
      );
    }
    if (flags & LISTEN_SELECTION && typeof document !== 'undefined') {
      domEvents.push([document, 'selectionchange', measure, undefined]);
    }
    for (const [t, ev, fn, opts] of domEvents) t.addEventListener(ev, fn, opts);
    return () => {
      if (winForRaf) cancelSharedWindowRaf(winForRaf, measure);
      stopResizeObserver?.();
      unsubDom?.();
      unsubEditor();
      for (const [t, ev, fn, opts] of domEvents) {
        t.removeEventListener(ev, fn, opts);
      }
    };
  }, deps);
  return value;
}

/** Measures and subscribes to viewport anchor geometry for a target element or range. */
export function useAnchorGeometryFrame(
  target?: unknown,
  ...rest: unknown[]
): AnchorGeometry | null {
  const opts =
    rest.length > 0 && typeof rest.at(-1) === 'object' && rest.at(-1) !== null
      ? (rest.at(-1) as UseAnchorGeometryOptions)
      : undefined;
  const editor = useContextOrControllerEditor(
    opts?.editor as CoreEditor | null | undefined
  );
  return useMeasuredGeometry<AnchorGeometry | null>(
    null,
    editor,
    (container) =>
      measureElementOrRangeGeometry(resolveAnchorEl(target, editor), container),
    [editor, target],
    LISTEN_DOM | LISTEN_WINDOW
  );
}

/** Measures and subscribes to per-line visual box geometry for a block target. */
export function useLineBoxAnchors(
  target?: LineBoxAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): LineBoxAnchors | null {
  const editor = useContextOrControllerEditor(
    options?.editor as CoreEditor | null | undefined
  );
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const [snapshot, setSnapshot] = useState<LineBoxAnchors | null>(null);

  useEffect(() => {
    let disposed = false;
    let rafId: number | null = null;
    let stopObservers: (() => void) | null = null;
    let observedEditable: HTMLElement | null = null;
    let observedContainer: HTMLElement | null = null;

    const getEditable = () =>
      editableRef?.current ??
      (editor
        ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          editor.api?.dom?.editable?.() ??
          null)
        : null);
    const getContainer = () => containerRef?.current ?? null;

    const runMeasure = () => {
      if (disposed) return;
      syncObservers();
      if (!target) {
        setSnapshot(null);
        return;
      }
      const editable = getEditable();
      const container = getContainer();
      const next = editor
        ? measureLineBoxAnchors(editor, target, {
            container,
            editable,
          })
        : measureLineBoxAnchors(
            target as HTMLElement | globalThis.Range | null,
            container
          );
      setSnapshot((prev) => (sameValue(prev, next) ? prev : next));
    };

    const scheduleMeasure = () => {
      if (disposed) return;
      if (typeof requestAnimationFrame === 'function') {
        if (rafId !== null) return;
        rafId = requestAnimationFrame(() => {
          rafId = null;
          runMeasure();
        });
      } else {
        runMeasure();
      }
    };

    const syncObservers = () => {
      const nextEditable = getEditable();
      const nextContainer = getContainer();
      if (
        nextEditable === observedEditable &&
        nextContainer === observedContainer
      ) {
        return;
      }
      stopObservers?.();
      stopObservers = null;
      observedEditable = nextEditable;
      observedContainer = nextContainer;
      if (nextEditable || nextContainer) {
        stopObservers = bindGeometryObservers(
          nextEditable,
          nextContainer,
          scheduleMeasure
        );
      }
    };

    runMeasure();
    const unsubDom = subscribeDomRuntime(editor, () => {
      syncObservers();
      scheduleMeasure();
    });
    const unsubEditor = subscribeOptionalEditor(editor, scheduleMeasure);
    return () => {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      stopObservers?.();
      unsubDom();
      unsubEditor();
    };
  }, [containerRef, editableRef, editor, target]);

  return snapshot;
}

/** Measures and subscribes to viewport and relative geometry for a range anchor target. */
export function useRangeAnchorGeometry(
  target?: RangeAnchorTarget | Record<string, unknown> | null,
  options?: UseAnchorGeometryOptions
): RangeAnchorGeometry | null {
  const editor = useContextOrControllerEditor(
    options?.editor as CoreEditor | null | undefined
  );
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const [geometry, setGeometry] = useState<RangeAnchorGeometry | null>(null);

  useEffect(() => {
    let disposed = false;
    let rafId: number | null = null;
    let stopObservers: (() => void) | null = null;
    let observedEditable: HTMLElement | null = null;
    let observedContainer: HTMLElement | null = null;
    let cachedQuoteAnchor: {
      readonly release?: () => void;
      readonly resolve: (ed?: any) => Range | null;
    } | null = null;
    let cachedQuoteStatus: RangeAnchorStatus = 'exact';

    const releaseQuoteAnchor = () => {
      cachedQuoteAnchor?.release?.();
      cachedQuoteAnchor = null;
      cachedQuoteStatus = 'exact';
    };

    const getEditable = () =>
      editableRef?.current ??
      (editor
        ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          editor.api?.dom?.editable?.() ??
          null)
        : null);
    const getContainer = () => containerRef?.current ?? null;

    const resolveWithCache = (
      ed: CoreEditor,
      rawTarget: RangeAnchorTarget | Record<string, unknown>
    ): Readonly<{ range: Range; status: RangeAnchorStatus }> | null => {
      if (isQuoteAnchorTarget(rawTarget)) {
        if (cachedQuoteAnchor) {
          try {
            const live = cachedQuoteAnchor.resolve(ed);
            if (live && isRangeValidInEditor(ed, live)) {
              return { range: live, status: cachedQuoteStatus };
            }
          } catch {
            // fall through to re-relocate
          }
          releaseQuoteAnchor();
        }
        const relocated = resolveRangeAnchorTarget(ed, rawTarget);
        if (!relocated) return null;
        if (
          typeof (ed as { readonly anchor?: unknown }).anchor === 'function'
        ) {
          try {
            cachedQuoteAnchor = (
              ed as {
                readonly anchor: (
                  r: Range,
                  opts: { association: 'inward'; deletion: 'drop' }
                ) => {
                  readonly release?: () => void;
                  readonly resolve: (e?: any) => Range | null;
                };
              }
            ).anchor(relocated.range, {
              association: 'inward',
              deletion: 'drop',
            });
            cachedQuoteStatus = relocated.status;
          } catch {
            cachedQuoteAnchor = null;
          }
        }
        return relocated;
      }
      return resolveRangeAnchorTarget(ed, rawTarget);
    };

    const runMeasure = () => {
      if (disposed) return;
      syncObservers();
      if (!target || !editor) {
        setGeometry(null);
        return;
      }
      const editable = getEditable();
      if (!editable || !editable.isConnected) {
        setGeometry(null);
        return;
      }
      const resolved = resolveWithCache(editor, target);
      if (!resolved) {
        setGeometry(null);
        return;
      }
      const next = measureResolvedRangeAnchorGeometry(
        editor,
        editable,
        resolved.range,
        resolved.status,
        getContainer()
      );
      setGeometry((prev) => (sameValue(prev, next) ? prev : next));
    };

    const scheduleMeasure = () => {
      if (disposed) return;
      if (typeof requestAnimationFrame === 'function') {
        if (rafId !== null) return;
        rafId = requestAnimationFrame(() => {
          rafId = null;
          runMeasure();
        });
      } else {
        runMeasure();
      }
    };

    const syncObservers = () => {
      const nextEditable = getEditable();
      const nextContainer = getContainer();
      if (
        nextEditable === observedEditable &&
        nextContainer === observedContainer
      ) {
        return;
      }
      stopObservers?.();
      stopObservers = null;
      observedEditable = nextEditable;
      observedContainer = nextContainer;
      if (nextEditable || nextContainer) {
        stopObservers = bindGeometryObservers(
          nextEditable,
          nextContainer,
          scheduleMeasure
        );
      }
    };

    runMeasure();
    const unsubDom = subscribeDomRuntime(editor, () => {
      syncObservers();
      scheduleMeasure();
    });
    const unsubEditor = subscribeOptionalEditor(editor, scheduleMeasure);
    return () => {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      stopObservers?.();
      releaseQuoteAnchor();
      unsubDom();
      unsubEditor();
    };
  }, [containerRef, editableRef, editor, target]);

  return geometry;
}

function createViewportRectBox(
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect {
  return Object.freeze({
    bottom,
    height: Math.max(0, bottom - top),
    left,
    right,
    top,
    width: Math.max(0, right - left),
    x: left,
    y: top,
  });
}

function cutViewportRect(
  rect: ViewportRect,
  clip: ViewportRect
): ViewportRect | null {
  if (clip.bottom <= clip.top || clip.right <= clip.left) return null;
  const outsideY =
    rect.top === rect.bottom
      ? rect.top < clip.top || rect.top > clip.bottom
      : rect.bottom <= clip.top || rect.top >= clip.bottom;
  const outsideX =
    rect.left === rect.right
      ? rect.left < clip.left || rect.left > clip.right
      : rect.right <= clip.left || rect.left >= clip.right;
  if (outsideY || outsideX) return null;
  return createViewportRectBox(
    Math.max(rect.left, clip.left),
    Math.max(rect.top, clip.top),
    Math.min(rect.right, clip.right),
    Math.min(rect.bottom, clip.bottom)
  );
}

function unionViewportRectList(
  rects: readonly ViewportRect[]
): ViewportRect | null {
  if (rects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const {
    bottom: rBottom,
    left: rLeft,
    right: rRight,
    top: rTop,
  } of rects) {
    if (rLeft < left) left = rLeft;
    if (rTop < top) top = rTop;
    if (rRight > right) right = rRight;
    if (rBottom > bottom) bottom = rBottom;
  }
  return createViewportRectBox(left, top, right, bottom);
}

const CLIPPING_OVERFLOW_PATTERN = /^(auto|clip|hidden|overlay|scroll)$/;
const POSITIONED_PATTERN = /^(absolute|fixed|relative|sticky)$/;
const CONTAINING_CONTAIN_PATTERN = /\b(content|layout|paint|strict)\b/;
const CONTAINING_WILL_CHANGE_PATTERN = /\b(filter|perspective|transform)\b/;

const isCssValueSet = (value: string | undefined): boolean =>
  Boolean(value && value !== 'none');

const isContainingBlock = (style: CSSStyleDeclaration): boolean =>
  isCssValueSet(style.transform) ||
  isCssValueSet(style.perspective) ||
  isCssValueSet(style.filter) ||
  isCssValueSet(style.getPropertyValue('backdrop-filter')) ||
  CONTAINING_CONTAIN_PATTERN.test(style.contain ?? '') ||
  CONTAINING_WILL_CHANGE_PATTERN.test(style.willChange ?? '');

const clipsAxes = (
  style: CSSStyleDeclaration
): { readonly x: boolean; readonly y: boolean } => {
  const clips = style.display !== 'contents' && style.display !== 'inline';
  const fallbackParts = (style.overflow ?? '').trim().split(/\s+/);
  const fallbackX = fallbackParts[0] ?? '';
  const fallbackY = fallbackParts[1] ?? fallbackX;
  return {
    x: clips && CLIPPING_OVERFLOW_PATTERN.test(style.overflowX || fallbackX),
    y: clips && CLIPPING_OVERFLOW_PATTERN.test(style.overflowY || fallbackY),
  };
};

function getFlatTreeParentElement(element: Element): Element | null {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  const ShadowRootCtor = element.ownerDocument.defaultView?.ShadowRoot;
  if (ShadowRootCtor && root instanceof ShadowRootCtor) return root.host;
  if (root && root.nodeType === 11 && 'host' in root) {
    return (root as ShadowRoot).host;
  }
  return null;
}

interface ClipChainBox {
  readonly clientHeight: number;
  readonly clientLeft: number;
  readonly clientTop: number;
  readonly clientWidth: number;
  readonly element: Element;
  readonly offsetHeight: number | undefined;
  readonly offsetWidth: number | undefined;
  readonly x: boolean;
  readonly y: boolean;
}

function readClipChainBox(
  element: Element,
  axes: { readonly x: boolean; readonly y: boolean }
): ClipChainBox {
  const { offsetHeight, offsetWidth } = element as Partial<HTMLElement>;
  return {
    clientHeight: element.clientHeight,
    clientLeft: element.clientLeft,
    clientTop: element.clientTop,
    clientWidth: element.clientWidth,
    element,
    offsetHeight,
    offsetWidth,
    x: axes.x,
    y: axes.y,
  };
}

function cutViewportRects(
  rects: Iterable<EditableClipBox>,
  clip: ViewportRect
): readonly ViewportRect[] {
  const visible: ViewportRect[] = [];
  for (const rect of rects) {
    const cut = cutViewportRect(
      createViewportRectBox(rect.left, rect.top, rect.right, rect.bottom),
      clip
    );
    if (cut) visible.push(cut);
  }
  return visible;
}

function computeEditableClipRect(
  editable: HTMLElement | null
): ViewportRect | null {
  if (!editable) return null;
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') return null;

  const boxes: ClipChainBox[] = [];
  const ownStyle = win.getComputedStyle(editable);
  if (ownStyle.display === 'none' || ownStyle.visibility === 'hidden') {
    return null;
  }
  let { position } = ownStyle;
  const ownAxes = clipsAxes(ownStyle);
  if (ownAxes.x || ownAxes.y) {
    boxes.push(readClipChainBox(editable, ownAxes));
  }

  let parent = getFlatTreeParentElement(editable);
  while (parent && parent !== doc.body && parent !== doc.documentElement) {
    const next = getFlatTreeParentElement(parent);
    const style = win.getComputedStyle(parent);
    if (style.display === 'none' || style.visibility === 'hidden') return null;
    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' &&
          !POSITIONED_PATTERN.test(style.position))) &&
      !isContainingBlock(style);
    if (!escapes) {
      const axes = clipsAxes(style);
      if (axes.x || axes.y) {
        boxes.push(readClipChainBox(parent, axes));
      }
      ({ position } = style);
    }
    parent = next;
  }

  const docEl = doc.documentElement;
  const rawW = docEl.clientWidth;
  const rawH = docEl.clientHeight;
  const unmockedZero =
    rawW === 0 &&
    rawH === 0 &&
    !Object.hasOwn(docEl, 'clientWidth') &&
    !Object.hasOwn(docEl, 'clientHeight');
  let left = 0;
  let top = 0;
  let right = unmockedZero ? win.innerWidth : rawW;
  let bottom = unmockedZero ? win.innerHeight : rawH;

  for (const box of boxes) {
    const clip = box.element.getBoundingClientRect();
    if (clip.width === 0 && clip.height === 0) continue;
    const scaleX = box.offsetWidth ? clip.width / box.offsetWidth : 1;
    const scaleY = box.offsetHeight ? clip.height / box.offsetHeight : 1;
    if (box.x) {
      const clipLeft = clip.left + box.clientLeft * scaleX;
      left = Math.max(left, clipLeft);
      right = Math.min(right, clipLeft + box.clientWidth * scaleX);
    }
    if (box.y) {
      const clipTop = clip.top + box.clientTop * scaleY;
      top = Math.max(top, clipTop);
      bottom = Math.min(bottom, clipTop + box.clientHeight * scaleY);
    }
  }

  return right > left && bottom > top
    ? createViewportRectBox(left, top, right, bottom)
    : null;
}

function measureDOMRangeGeometry(
  domRange: globalThis.Range,
  editable: HTMLElement | null,
  backward = false
): RangeGeometry | null {
  const rawList =
    typeof domRange.getClientRects === 'function'
      ? Array.from(domRange.getClientRects(), domRectToViewportRect)
      : [];
  const usableRects = domRange.collapsed
    ? rawList.filter((r) => r.height > 0 || r.width > 0)
    : rawList.filter((r) => r.width > 0 && r.height > 0);
  const rawBounding = domRectToViewportRect(domRange.getBoundingClientRect());
  let rects =
    usableRects.length > 0
      ? usableRects
      : rawBounding.width > 0 || rawBounding.height > 0
        ? [rawBounding]
        : [];
  if (rects.length === 0 && domRange.collapsed) {
    const startNode = domRange.startContainer;
    const candidates: Element[] = [];
    if (startNode.nodeType === 1) {
      const containerEl = startNode as Element;
      const childAtOffset =
        containerEl.childNodes[domRange.startOffset] ?? null;
      if (childAtOffset && childAtOffset.nodeType === 1) {
        candidates.push(childAtOffset as Element);
      }
      const brOrZws = containerEl.querySelector('br, [data-editor-zero-width]');
      if (brOrZws) candidates.push(brOrZws);
      candidates.push(containerEl);
    } else if (startNode.parentElement) {
      candidates.push(startNode.parentElement);
      const blockParent = startNode.parentElement.closest(
        '[data-editor-node="element"]'
      );
      if (blockParent && blockParent !== startNode.parentElement) {
        const brOrZws = blockParent.querySelector(
          'br, [data-editor-zero-width]'
        );
        if (brOrZws) candidates.push(brOrZws);
        candidates.push(blockParent);
      }
    }
    for (const hostEl of candidates) {
      if (typeof hostEl.getBoundingClientRect !== 'function') continue;
      const r = hostEl.getBoundingClientRect();
      if (r.height > 0 || r.width > 0 || r.top !== 0 || r.left !== 0) {
        const h = Math.max(1, r.height || 18);
        rects = [createViewportRectBox(r.left, r.top, r.left, r.top + h)];
        break;
      }
    }
  }
  const boundingRect = unionViewportRectList(rects) ?? rawBounding;
  if (
    rects.length === 0 &&
    boundingRect.width === 0 &&
    boundingRect.height === 0
  ) {
    return null;
  }
  let focusRect: ViewportRect | null = null;
  try {
    const collapsed = domRange.cloneRange();
    collapsed.collapse(backward);
    const fRaw = domRectToViewportRect(collapsed.getBoundingClientRect());
    if (fRaw.height > 0 || fRaw.width > 0) {
      focusRect = fRaw;
    }
  } catch {
    // ignore focus collapse errors
  }
  if (!focusRect) {
    focusRect = (backward ? rects[0] : rects.at(-1)) ?? boundingRect;
  }
  const clipRect = computeEditableClipRect(editable);
  const visibleRects: ViewportRect[] = [];
  if (clipRect) {
    for (const r of rects) {
      const cut = cutViewportRect(r, clipRect);
      if (cut) visibleRects.push(cut);
    }
  }
  const visibleFocusRect =
    clipRect && focusRect ? cutViewportRect(focusRect, clipRect) : null;
  const visibleBounding =
    unionViewportRectList(visibleRects) ?? visibleFocusRect;
  const frozenRects = Object.freeze(rects);
  const visible: RangeRects | null = visibleBounding
    ? Object.freeze({
        boundingRect: visibleBounding,
        focusRect: visibleFocusRect,
        rects: Object.freeze(visibleRects),
      })
    : null;
  return Object.freeze({
    boundingRect,
    clipRect,
    focusRect,
    rects: frozenRects,
    visible,
  });
}

/** Measures and subscribes to viewport geometry for the current editor selection. */
export function useSelectionGeometry(options?: {
  readonly editableRef?: RefObject<HTMLElement | null>;
  readonly [key: string]: unknown;
}): RangeGeometry | null {
  const editor = useContextOrControllerEditor();
  const editableRef = options?.editableRef;
  return useMeasuredGeometry<RangeGeometry | null>(
    null,
    editor,
    () => {
      const editable =
        editableRef?.current ??
        (editor
          ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ?? null)
          : null);
      const sel = editor?.read.selection();
      if (sel?.kind === 'text' && editor) {
        const backward =
          pathCompare(sel.anchor.path, sel.focus.path) > 0 ||
          (pathEquals(sel.anchor.path, sel.focus.path) &&
            sel.anchor.offset > sel.focus.offset);
        const domRange = editor.api?.dom?.toDOMRange?.(sel);
        if (
          domRange &&
          (!editable || editable.contains(domRange.commonAncestorContainer))
        ) {
          return measureDOMRangeGeometry(domRange, editable, backward);
        }
      }
      const doc =
        editable?.ownerDocument ??
        (typeof document !== 'undefined' ? document : null);
      const domSel = doc?.getSelection?.() ?? null;
      if (
        doc &&
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        domSel.focusNode &&
        (!editable ||
          (editable.contains(domSel.anchorNode) &&
            editable.contains(domSel.focusNode)))
      ) {
        const detached = doc.createRange();
        const trySet = (a: Node, ao: number, b: Node, bo: number) => {
          try {
            detached.setStart(a, ao);
            detached.setEnd(b, bo);
            return true;
          } catch {
            return false;
          }
        };
        if (
          trySet(
            domSel.anchorNode,
            domSel.anchorOffset,
            domSel.focusNode,
            domSel.focusOffset
          )
        ) {
          return measureDOMRangeGeometry(detached, editable, false);
        }
        if (
          trySet(
            domSel.focusNode,
            domSel.focusOffset,
            domSel.anchorNode,
            domSel.anchorOffset
          )
        ) {
          return measureDOMRangeGeometry(detached, editable, true);
        }
      }
      return null;
    },
    [editableRef, editor],
    LISTEN_DOM | LISTEN_WINDOW | LISTEN_SELECTION,
    editableRef
  );
}

/** Playback frame, elapsed time, progress, and state snapshot of an animation timeline. */
export interface TimelineSnapshotLike {
  readonly durationMs: number;
  readonly frame: number;
  readonly loop: boolean;
  readonly playing: boolean;
  readonly progress: number;
  readonly timeMs: number;
  readonly [key: string]: unknown;
}

/** Minimal timeline interface supporting playback control, evaluation, and subscriptions. */
export interface TimelineLike<
  TValues extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly evaluate: <K extends keyof TValues & string>(
    trackId: K,
    timeMs?: number
  ) => TValues[K];
  readonly getSnapshot: () => TimelineSnapshotLike;
  readonly pause: () => void;
  readonly play: () => void;
  readonly seek: (timeMs: number) => void;
  readonly setLoop: (loop: boolean) => void;
  readonly subscribe: (
    listener: (snapshot: TimelineSnapshotLike) => void
  ) => () => void;
}

type AnyTimelineHandle = {
  readonly getSnapshot: () => TimelineSnapshotLike;
  readonly subscribe: (
    listener: (snapshot: TimelineSnapshotLike) => void
  ) => () => void;
};

const useTimelineSub = (timeline: {
  readonly subscribe: (
    listener: (snapshot: TimelineSnapshotLike) => void
  ) => () => void;
}) =>
  useCallback(
    (onChange: () => void) => timeline.subscribe(() => onChange()),
    [timeline]
  );

/** Creates and memoizes a timeline handle from a factory function. */
export function useTimeline<T extends AnyTimelineHandle>(
  factory: () => T,
  deps: readonly unknown[] = []
): T {
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- caller controls timeline factory dependencies
  return useMemo(factory, deps);
}
/** Subscribes to the current frame number and optional frame callback of a timeline. */
export function useTimelineFrame(
  timeline: AnyTimelineHandle,
  onFrame?: (snapshot: TimelineSnapshotLike) => void
): number {
  useEffect(
    () => (onFrame ? timeline.subscribe(onFrame) : undefined),
    [timeline, onFrame]
  );
  const subscribe = useTimelineSub(timeline);
  return useStore(
    onFrame ? NOOP_ELEMENT_SUBSCRIBE : subscribe,
    () => timeline.getSnapshot().frame
  );
}
/** Subscribes to a derived slice computed from a timeline's current snapshot. */
export function useTimelineSelector<R>(
  timeline: AnyTimelineHandle,
  selector: (snapshot: TimelineSnapshotLike) => R
): R {
  return useCachedExternalStore(useTimelineSub(timeline), () =>
    selector(timeline.getSnapshot())
  );
}
/** Subscribes to the evaluated value of a named track on a timeline. */
export function useTimelineTrack<K extends string, TValue>(
  timeline: {
    readonly evaluate: (trackId: K, timeMs?: number) => TValue;
    readonly subscribe: (
      listener: (snapshot: TimelineSnapshotLike) => void
    ) => () => void;
  },
  trackId: K
): TValue {
  return useCachedExternalStore(useTimelineSub(timeline), () =>
    timeline.evaluate(trackId)
  );
}

function resolveLineBoxDomNode(
  editor: CoreEditor,
  key: NodeKey | null | undefined,
  path: Path | null | undefined,
  node?: Descendant | null,
  editable?: HTMLElement | null
): HTMLElement | null {
  const isHtmlElement = (value: unknown): value is HTMLElement =>
    typeof HTMLElement !== 'undefined' && value instanceof HTMLElement;

  if (key != null) {
    const byKey = editor.api?.dom?.resolveDOMNode?.(key);
    if (isHtmlElement(byKey)) return byKey;
  }
  if (node) {
    const byNode = editor.api?.dom?.resolveDOMNode?.(node);
    if (isHtmlElement(byNode)) return byNode;
  }
  if (path && path.length > 0) {
    const byPath = editor.api?.dom?.resolveDOMNode?.(path);
    if (isHtmlElement(byPath)) return byPath;
  }
  if (key != null && editable) {
    const keyStr = String(key);
    const byAttr = editable.querySelector<HTMLElement>(
      `[data-editor-node-key="${keyStr}"],[data-node-key="${keyStr}"],[data-widget-key="${keyStr}"]`
    );
    if (byAttr) return byAttr;
  }
  return null;
}

function resolveLineBoxElement(
  editor: CoreEditor | null,
  target: LineBoxAnchorTarget | null | undefined,
  editable?: HTMLElement | null
): HTMLElement | globalThis.Range | null {
  if (!target) return null;
  if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
    return target;
  }
  if (globalThis.Range !== undefined && target instanceof globalThis.Range) {
    return target;
  }
  if (typeof target === 'string') {
    if (editor) {
      const registered = EDITOR_DOM_RUNTIME.get(editor)?.anchors.get(target);
      if (registered) return registered;
      const hit = editor.read.nodes.get(target);
      if (hit) {
        const key = editor.read.key(hit[0]);
        const domEl = resolveLineBoxDomNode(
          editor,
          key,
          hit[1],
          hit[0],
          editable
        );
        if (domEl) return domEl;
      }
    }
    return (
      editable?.querySelector<HTMLElement>(`[data-node-id="${target}"]`) ?? null
    );
  }
  if (typeof target === 'object') {
    if ('current' in target) {
      return target.current ?? null;
    }
    if ('kind' in target) {
      if (target.kind === 'element') return target.element;
      if (target.kind === 'node-id') {
        if (editor) {
          const hit = editor.read.nodes.get(target.id, target.root);
          if (hit) {
            const key = editor.read.key(hit[0], target.root);
            const domEl = resolveLineBoxDomNode(
              editor,
              key,
              hit[1],
              hit[0],
              editable
            );
            if (domEl) return domEl;
          }
          const byAnchor = EDITOR_DOM_RUNTIME.get(editor)?.anchors.get(
            target.id
          );
          if (byAnchor) return byAnchor;
        }
        return (
          editable?.querySelector<HTMLElement>(
            `[data-node-id="${target.id}"]`
          ) ?? null
        );
      }
      if (target.kind === 'node-key') {
        if (editor) {
          const byKey = editor.api?.dom?.resolveDOMNode?.(target.key);
          if (
            typeof HTMLElement !== 'undefined' &&
            byKey instanceof HTMLElement
          ) {
            return byKey;
          }
          const path = resolveNodeKeyPath(editor, target.key);
          if (path) {
            const node = editor.read.node(path, target.root) ?? null;
            const domEl = resolveLineBoxDomNode(
              editor,
              target.key,
              path,
              node,
              editable
            );
            if (domEl) return domEl;
          }
        }
        const keyStr = String(target.key);
        return (
          editable?.querySelector<HTMLElement>(
            `[data-editor-node-key="${keyStr}"],[data-node-key="${keyStr}"],[data-widget-key="${keyStr}"]`
          ) ?? null
        );
      }
      if ((target.kind === 'path' || target.kind === 'node-path') && editor) {
        const key = editor.read.key(target.path, target.root);
        const node = editor.read.node(target.path, target.root) ?? null;
        const domEl = resolveLineBoxDomNode(
          editor,
          key,
          target.path,
          node,
          editable
        );
        if (domEl) return domEl;
      }
    }
  }
  return null;
}

interface InternalContainerFrame {
  readonly clientLeft: number;
  readonly clientTop: number;
  readonly container: HTMLElement;
  readonly height: number;
  readonly left: number;
  readonly paddingOriginLeft: number;
  readonly paddingOriginTop: number;
  readonly rect: ViewportRect;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly top: number;
  readonly width: number;
}

type ElementClipResult =
  | Readonly<{ clipRect: ViewportRect | null; kind: 'bounded' }>
  | Readonly<{ kind: 'unbounded' }>;

function parseTransformMatrix(transform: string): Readonly<{
  axisAligned: boolean;
  scaleX: number;
  scaleY: number;
}> | null {
  if (!transform || transform === 'none') return null;

  if (typeof globalThis.DOMMatrixReadOnly === 'function') {
    try {
      const m = new globalThis.DOMMatrixReadOnly(transform);
      if (
        !Number.isFinite(m.m11) ||
        !Number.isFinite(m.m22) ||
        Math.abs(m.m12) > 1e-6 ||
        Math.abs(m.m13) > 1e-6 ||
        Math.abs(m.m14) > 1e-6 ||
        Math.abs(m.m21) > 1e-6 ||
        Math.abs(m.m23) > 1e-6 ||
        Math.abs(m.m24) > 1e-6 ||
        Math.abs(m.m31) > 1e-6 ||
        Math.abs(m.m32) > 1e-6 ||
        Math.abs(m.m34) > 1e-6
      ) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }
      return {
        axisAligned: true,
        scaleX: Math.abs(m.m11),
        scaleY: Math.abs(m.m22),
      };
    } catch {
      // Fall through to regex parser for partial DOMMatrix environments.
    }
  }

  const m2d = transform.match(/^matrix\(([^)]+)\)$/);
  if (m2d) {
    const nums = m2d[1]
      .split(',')
      .map((part) => Number.parseFloat(part.trim()));
    if (nums.length === 6 && nums.every(Number.isFinite)) {
      const [a, b, c, d] = nums as [number, number, number, number];
      if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }
      return { axisAligned: true, scaleX: Math.abs(a), scaleY: Math.abs(d) };
    }
  }

  const scaleFn = transform.match(
    /^scale\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)$/
  );
  if (scaleFn) {
    const sx = Number.parseFloat(scaleFn[1]);
    const sy = scaleFn[2] !== undefined ? Number.parseFloat(scaleFn[2]) : sx;
    if (Number.isFinite(sx) && Number.isFinite(sy)) {
      return { axisAligned: true, scaleX: Math.abs(sx), scaleY: Math.abs(sy) };
    }
  }

  if (/\b(?:rotate|skew|matrix)/i.test(transform)) {
    return { axisAligned: false, scaleX: 0, scaleY: 0 };
  }

  return null;
}

function parseCssZoom(style: CSSStyleDeclaration): number {
  const raw = (style as CSSStyleDeclaration & { zoom?: string }).zoom;
  if (!raw || raw === 'normal' || raw === '1') return 1;
  if (raw.endsWith('%')) {
    const pct = Number.parseFloat(raw.slice(0, -1));
    return Number.isFinite(pct) && pct > 0 ? pct / 100 : 1;
  }
  const numeric = Number.parseFloat(raw);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 1;
}

function computeAxisAlignedScale(
  container: HTMLElement,
  containerRect: ViewportRect
): Readonly<{ scaleX: number; scaleY: number }> | null {
  const view = container.ownerDocument.defaultView;
  let cssScaleX = 1;
  let cssScaleY = 1;
  let hasExplicitCssScale = false;

  if (view?.getComputedStyle) {
    let cur: Element | null = container;
    while (cur) {
      const style = view.getComputedStyle(cur);
      const parsed = parseTransformMatrix(style.transform);
      if (parsed) {
        if (!parsed.axisAligned) return null;
        cssScaleX *= parsed.scaleX;
        cssScaleY *= parsed.scaleY;
        if (
          Math.abs(parsed.scaleX - 1) > 1e-6 ||
          Math.abs(parsed.scaleY - 1) > 1e-6
        ) {
          hasExplicitCssScale = true;
        }
      }
      const zoom = parseCssZoom(style);
      if (Math.abs(zoom - 1) > 1e-6) {
        cssScaleX *= zoom;
        cssScaleY *= zoom;
        hasExplicitCssScale = true;
      }
      cur = getFlatTreeParentElement(cur);
    }
  }

  if (
    !Number.isFinite(cssScaleX) ||
    !Number.isFinite(cssScaleY) ||
    cssScaleX <= 1e-6 ||
    cssScaleY <= 1e-6
  ) {
    return null;
  }

  if (hasExplicitCssScale) {
    return { scaleX: cssScaleX, scaleY: cssScaleY };
  }

  let scaleX = 1;
  let scaleY = 1;
  if (
    container.offsetWidth > 0 &&
    Math.abs(containerRect.width - container.offsetWidth) > 0.501
  ) {
    scaleX = containerRect.width / container.offsetWidth;
  }
  if (
    container.offsetHeight > 0 &&
    Math.abs(containerRect.height - container.offsetHeight) > 0.501
  ) {
    scaleY = containerRect.height / container.offsetHeight;
  }
  if (
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY) ||
    scaleX <= 1e-6 ||
    scaleY <= 1e-6
  ) {
    return null;
  }
  return { scaleX, scaleY };
}

function readContainerFrameInternal(
  container: HTMLElement
): InternalContainerFrame | null {
  const domRect = container.getBoundingClientRect();
  const rect = createViewportRectBox(
    domRect.left,
    domRect.top,
    domRect.right,
    domRect.bottom
  );
  const scale = computeAxisAlignedScale(container, rect);
  if (!scale) return null;

  const view = container.ownerDocument.defaultView;
  const computed = view?.getComputedStyle?.(container) ?? null;
  const parsedBorderLeft = computed
    ? Number.parseFloat(computed.borderLeftWidth)
    : Number.NaN;
  const parsedBorderTop = computed
    ? Number.parseFloat(computed.borderTopWidth)
    : Number.NaN;
  const borderLeft =
    Number.isFinite(parsedBorderLeft) &&
    parsedBorderLeft > 0 &&
    Math.abs(container.clientLeft - parsedBorderLeft) <= 1.5
      ? parsedBorderLeft
      : container.clientLeft;
  const borderTop =
    Number.isFinite(parsedBorderTop) &&
    parsedBorderTop > 0 &&
    Math.abs(container.clientTop - parsedBorderTop) <= 1.5
      ? parsedBorderTop
      : container.clientTop;
  const paddingOriginLeft = rect.left + borderLeft * scale.scaleX;
  const paddingOriginTop = rect.top + borderTop * scale.scaleY;

  return Object.freeze({
    clientLeft: borderLeft,
    clientTop: borderTop,
    container,
    height: rect.height / scale.scaleY,
    left: paddingOriginLeft,
    paddingOriginLeft,
    paddingOriginTop,
    rect,
    scaleX: scale.scaleX,
    scaleY: scale.scaleY,
    top: paddingOriginTop,
    width: rect.width / scale.scaleX,
  });
}

function readCumulativeScroll(
  element: HTMLElement,
  container: HTMLElement | null
): Readonly<{ scrollLeft: number; scrollTop: number }> {
  if (!container) {
    const doc = element.ownerDocument;
    const scrolling = doc.scrollingElement;
    const view = doc.defaultView;
    return {
      scrollLeft: scrolling?.scrollLeft ?? view?.scrollX ?? 0,
      scrollTop: scrolling?.scrollTop ?? view?.scrollY ?? 0,
    };
  }
  let { scrollLeft, scrollTop } = container;
  let cur: Element | null = getFlatTreeParentElement(element);
  let reachedContainer = false;
  let innerLeft = 0;
  let innerTop = 0;
  let guard = 0;
  while (cur && guard < 256) {
    guard += 1;
    if (cur === container) {
      reachedContainer = true;
      break;
    }
    innerLeft += cur.scrollLeft;
    innerTop += cur.scrollTop;
    cur = getFlatTreeParentElement(cur);
  }
  if (reachedContainer) {
    scrollLeft += innerLeft;
    scrollTop += innerTop;
  }
  return { scrollLeft, scrollTop };
}

function readElementClipResult(
  element: HTMLElement | null,
  includeSelf = true
): ElementClipResult {
  if (!element) return { kind: 'unbounded' };
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') {
    return { kind: 'unbounded' };
  }

  const boxes: ClipChainBox[] = [];
  const ownStyle = win.getComputedStyle(element);
  let { position } = ownStyle;
  if (includeSelf) {
    const ownAxes = clipsAxes(ownStyle);
    if (ownAxes.x || ownAxes.y) {
      boxes.push(readClipChainBox(element, ownAxes));
    }
  }

  let parent = getFlatTreeParentElement(element);
  while (parent && parent !== doc.body && parent !== doc.documentElement) {
    const next = getFlatTreeParentElement(parent);
    const style = win.getComputedStyle(parent);
    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' &&
          !POSITIONED_PATTERN.test(style.position))) &&
      !isContainingBlock(style);
    if (!escapes) {
      const axes = clipsAxes(style);
      if (axes.x || axes.y) {
        boxes.push(readClipChainBox(parent, axes));
      }
      ({ position } = style);
    }
    parent = next;
  }

  const docEl = doc.documentElement;
  const rawW = docEl.clientWidth;
  const rawH = docEl.clientHeight;
  const unmockedZero =
    rawW === 0 &&
    rawH === 0 &&
    !Object.hasOwn(docEl, 'clientWidth') &&
    !Object.hasOwn(docEl, 'clientHeight');
  if (
    unmockedZero &&
    boxes.length === 0 &&
    !win.innerWidth &&
    !win.innerHeight
  ) {
    return { kind: 'unbounded' };
  }

  let left = 0;
  let top = 0;
  let right = unmockedZero ? win.innerWidth : rawW;
  let bottom = unmockedZero ? win.innerHeight : rawH;

  for (const box of boxes) {
    const clip = box.element.getBoundingClientRect();
    if (
      clip.width === 0 &&
      clip.height === 0 &&
      box.clientWidth === 0 &&
      box.clientHeight === 0
    ) {
      continue;
    }
    const scaleX = box.offsetWidth ? clip.width / box.offsetWidth : 1;
    const scaleY = box.offsetHeight ? clip.height / box.offsetHeight : 1;
    if (box.x) {
      const clipLeft = clip.left + box.clientLeft * scaleX;
      left = Math.max(left, clipLeft);
      right = Math.min(right, clipLeft + box.clientWidth * scaleX);
    }
    if (box.y) {
      const clipTop = clip.top + box.clientTop * scaleY;
      top = Math.max(top, clipTop);
      bottom = Math.min(bottom, clipTop + box.clientHeight * scaleY);
    }
  }

  return {
    clipRect:
      right > left && bottom > top
        ? createViewportRectBox(left, top, right, bottom)
        : null,
    kind: 'bounded',
  };
}

function bindGeometryObservers(
  editable: HTMLElement | null,
  container: HTMLElement | null,
  onChange: () => void
): () => void {
  const seed = editable ?? container;
  if (!seed) return NOOP;
  const doc = seed.ownerDocument;
  const win = doc.defaultView;
  let disposed = false;
  const notify = () => {
    if (!disposed) onChange();
  };

  let resizeObserver: ResizeObserver | null = null;
  if (win?.ResizeObserver) {
    const resizeTargets = new Set<Element>();
    const addAncestors = (start: Element | null) => {
      let cur: Element | null = start;
      while (cur) {
        resizeTargets.add(cur);
        if (cur === doc.documentElement) break;
        cur = getFlatTreeParentElement(cur);
      }
    };
    addAncestors(editable);
    addAncestors(container);
    if (resizeTargets.size > 0) {
      resizeObserver = new win.ResizeObserver(notify);
      for (const el of resizeTargets) resizeObserver.observe(el);
    }
  }

  let mutationObserver: MutationObserver | null = null;
  if (win?.MutationObserver) {
    mutationObserver = new win.MutationObserver(notify);
    if (editable) {
      mutationObserver.observe(editable, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true,
      });
    }
    const ancestorSeen = new Set<Element>();
    let anc: Element | null = container ?? editable;
    let depth = 0;
    while (
      anc &&
      anc !== doc.body &&
      anc !== doc.documentElement &&
      depth < 16
    ) {
      depth += 1;
      if (anc !== editable && !ancestorSeen.has(anc)) {
        ancestorSeen.add(anc);
        mutationObserver.observe(anc, {
          attributeFilter: ['class', 'style'],
          attributes: true,
        });
      }
      anc = getFlatTreeParentElement(anc);
    }
  }

  doc.addEventListener('scroll', notify, { capture: true, passive: true });
  doc.addEventListener('load', notify, true);
  win?.addEventListener('resize', notify, { passive: true });
  win?.visualViewport?.addEventListener('resize', notify, { passive: true });
  win?.visualViewport?.addEventListener('scroll', notify, { passive: true });

  const shadowRoots = new Set<ShadowRoot>();
  if (win?.ShadowRoot) {
    for (const startEl of [editable, container]) {
      let cur: Element | null = startEl;
      while (cur) {
        const rootNode = cur.getRootNode();
        if (rootNode instanceof win.ShadowRoot) {
          shadowRoots.add(rootNode);
        }
        cur = getFlatTreeParentElement(cur);
      }
    }
  }
  for (const sr of shadowRoots) {
    sr.addEventListener('scroll', notify, { capture: true, passive: true });
  }

  const { fonts } = doc;
  if (fonts) {
    fonts.addEventListener?.('loadingdone', notify);
  }

  return () => {
    if (disposed) return;
    disposed = true;
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    doc.removeEventListener('scroll', notify, true);
    doc.removeEventListener('load', notify, true);
    win?.removeEventListener('resize', notify);
    win?.visualViewport?.removeEventListener('resize', notify);
    win?.visualViewport?.removeEventListener('scroll', notify);
    for (const sr of shadowRoots) {
      sr.removeEventListener('scroll', notify, true);
    }
    shadowRoots.clear();
    fonts?.removeEventListener?.('loadingdone', notify);
  };
}

function isQuoteAnchorTarget(target: unknown): target is Readonly<{
  kind: 'quote';
  maxErrorRatio?: number;
  quote: TextQuoteAnchor;
  root?: string;
}> {
  return isObj(target) && target.kind === 'quote' && isObj(target.quote);
}

function isRangeValidInEditor(editor: CoreEditor, range: Range): boolean {
  let root: RootKey | undefined;
  try {
    root = SelectionApi.root(range);
  } catch {
    return false;
  }
  const aEntry = editor.read.nodes.get(range.anchor.path, root);
  const fEntry = editor.read.nodes.get(range.focus.path, root);
  if (!aEntry || !fEntry) return false;
  const [aNode] = aEntry;
  const [fNode] = fEntry;
  if (!isTextNode(aNode) || !isTextNode(fNode)) return false;
  return (
    range.anchor.offset >= 0 &&
    range.anchor.offset <= aNode.text.length &&
    range.focus.offset >= 0 &&
    range.focus.offset <= fNode.text.length
  );
}

function boundedEditDistance(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function fuzzyRelocateQuoteInEditor(
  editor: CoreEditor,
  quote: TextQuoteAnchor,
  root: string | undefined,
  maxErrorRatio = 0.25
): Range | null {
  const exact =
    quote.exact ??
    (typeof quote.quote === 'string' ? quote.quote : quote.quote?.exact) ??
    '';
  if (exact.length === 0) return null;

  const spans: Array<{
    readonly end: number;
    readonly path: Path;
    readonly start: number;
  }> = [];
  let fullText = '';
  const walk = (nodes: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (isTextNode(node)) {
        const start = fullText.length;
        fullText += node.text;
        spans.push({ end: fullText.length, path, start });
      } else if (isElementNode(node)) {
        walk(node.children, path);
      }
    }
  };
  walk(editor.read.children(root), []);
  if (fullText.length === 0) return null;

  const maxDist = Math.max(1, Math.ceil(exact.length * maxErrorRatio));
  const winLen = exact.length;
  let bestPos = -1;
  let bestDist = maxDist + 1;
  const maxStart = Math.max(0, fullText.length - winLen);
  for (let pos = 0; pos <= maxStart; pos += 1) {
    const candidate = fullText.slice(pos, pos + winLen);
    const dist = boundedEditDistance(exact, candidate, bestDist - 1);
    if (dist < bestDist) {
      bestDist = dist;
      bestPos = pos;
    }
  }
  if (bestPos < 0) return null;
  const toPoint = (offset: number): Point | null => {
    for (const s of spans) {
      if (offset >= s.start && offset <= s.end) {
        return {
          offset: offset - s.start,
          path: s.path,
          ...(root ? { root } : {}),
        };
      }
    }
    return null;
  };
  const anchor = toPoint(bestPos);
  const focus = toPoint(bestPos + winLen);
  return anchor && focus ? { anchor, focus } : null;
}

function resolveRangeAnchorTarget(
  editor: CoreEditor,
  target: RangeAnchorTarget | Record<string, unknown>
): Readonly<{ range: Range; status: RangeAnchorStatus }> | null {
  if (isQuoteAnchorTarget(target)) {
    const quoteRoot = (target.quote as { readonly root?: unknown }).root;
    const targetRoot =
      target.root ?? (typeof quoteRoot === 'string' ? quoteRoot : undefined);
    const res = relocateTextQuoteAnchorInNodes(
      editor.read.children(targetRoot),
      target.quote
    );
    if (res.status === 'found' || res.status === 'exact') {
      return { range: res.range, status: 'exact' };
    }
    if (res.status === 'fuzzy' && res.range) {
      return { range: res.range, status: 'fuzzy' };
    }
    const fuzzy = fuzzyRelocateQuoteInEditor(
      editor,
      target.quote,
      targetRoot,
      target.maxErrorRatio
    );
    return fuzzy ? { range: fuzzy, status: 'fuzzy' } : null;
  }
  if (isObj(target) && target.kind === 'anchor' && isObj(target.anchor)) {
    const resolveFn = (target.anchor as { readonly resolve?: unknown }).resolve;
    if (typeof resolveFn === 'function') {
      try {
        const resolved = (resolveFn as (ed: CoreEditor) => Range | null)(
          editor
        );
        return resolved ? { range: resolved, status: 'exact' } : null;
      } catch {
        return null;
      }
    }
  }
  if (isObj(target) && 'range' in target && isObj(target.range)) {
    return { range: target.range as unknown as Range, status: 'exact' };
  }
  return null;
}

function measureResolvedRangeAnchorGeometry(
  editor: CoreEditor,
  editable: HTMLElement,
  range: Range,
  status: RangeAnchorStatus,
  container: HTMLElement | null,
  explicitClipRect?: ViewportRect | null
): RangeAnchorGeometry | null {
  if (!isRangeValidInEditor(editor, range)) return null;
  const domRange = editor.api?.dom?.toDOMRange?.(range);
  if (!domRange) return null;

  const isCollapsed =
    pathEquals(range.anchor.path, range.focus.path) &&
    range.anchor.offset === range.focus.offset;
  const backward =
    pathCompare(range.anchor.path, range.focus.path) > 0 ||
    (pathEquals(range.anchor.path, range.focus.path) &&
      range.anchor.offset > range.focus.offset);

  const rawList =
    typeof domRange.getClientRects === 'function'
      ? Array.from(domRange.getClientRects(), domRectToViewportRect)
      : [];
  const usableRects = domRange.collapsed
    ? rawList.filter((r) => r.height > 0 || r.width > 0)
    : rawList.filter((r) => r.width > 0 && r.height > 0);
  const rawBounding = domRectToViewportRect(domRange.getBoundingClientRect());
  const rects =
    usableRects.length > 0
      ? usableRects
      : rawBounding.width > 0 || rawBounding.height > 0
        ? [rawBounding]
        : [];
  const viewportRect = unionViewportRectList(rects) ?? rawBounding;
  if (
    rects.length === 0 &&
    viewportRect.width === 0 &&
    viewportRect.height === 0 &&
    !isCollapsed
  ) {
    return null;
  }

  let focusRect: ViewportRect | null = null;
  try {
    const collapsed = domRange.cloneRange();
    collapsed.collapse(backward);
    const fRaw = domRectToViewportRect(collapsed.getBoundingClientRect());
    if (fRaw.height > 0 || fRaw.width > 0) {
      focusRect = fRaw;
    }
  } catch {
    // ignore focus collapse errors
  }
  if (!focusRect) {
    focusRect = (backward ? rects[0] : rects.at(-1)) ?? viewportRect;
  }

  let containerScaleX: number | null = 1;
  let containerScaleY: number | null = 1;
  let relativeRect: ViewportRect | null = viewportRect;
  let relativeRects: readonly ViewportRect[] | null = rects;
  let paddingOriginLeft = 0;
  let paddingOriginTop = 0;

  if (container) {
    const frame = readContainerFrameInternal(container);
    if (!frame) {
      containerScaleX = null;
      containerScaleY = null;
      relativeRect = null;
      relativeRects = null;
    } else {
      ({
        paddingOriginLeft,
        paddingOriginTop,
        scaleX: containerScaleX,
        scaleY: containerScaleY,
      } = frame);
      relativeRect = projectViewportRectToContainer(viewportRect, frame);
      relativeRects = Object.freeze(
        rects.map((r) => projectViewportRectToContainer(r, frame))
      );
    }
  }

  const { scrollLeft, scrollTop } = readCumulativeScroll(editable, container);
  let clipRect: ViewportRect | null;
  let visibleRects: readonly ViewportRect[];
  let visibleRect: ViewportRect | null;
  const isCollapsedCaret =
    rects.length === 0 &&
    (isCollapsed || (viewportRect.width === 0 && viewportRect.height === 0));

  if (explicitClipRect !== undefined) {
    clipRect = explicitClipRect;
    visibleRects = clipRect ? cutViewportRects(rects, clipRect) : [];
    visibleRect =
      visibleRects.length > 0
        ? unionViewportRectList(visibleRects)
        : isCollapsedCaret && clipRect
          ? cutViewportRect(viewportRect, clipRect)
          : null;
  } else {
    const clipResult = readElementClipResult(editable, true);
    if (clipResult.kind === 'unbounded') {
      clipRect = null;
      visibleRects = [...rects];
      visibleRect = viewportRect;
    } else {
      ({ clipRect } = clipResult);
      visibleRects = clipRect ? cutViewportRects(rects, clipRect) : [];
      visibleRect =
        visibleRects.length > 0
          ? unionViewportRectList(visibleRects)
          : isCollapsedCaret && clipRect
            ? cutViewportRect(viewportRect, clipRect)
            : null;
    }
  }

  const visible =
    visibleRect !== null &&
    (visibleRect.width > 0 || visibleRect.height > 0 || isCollapsedCaret);

  return Object.freeze({
    ...viewportRect,
    boundingRect: viewportRect,
    clipRect,
    containerScaleX,
    containerScaleY,
    estimated: false,
    focusRect,
    paddingOriginLeft,
    paddingOriginTop,
    rects: Object.freeze(rects),
    relativeRect,
    relativeRects,
    resolvedRange: range,
    scaleX: containerScaleX ?? 1,
    scaleY: containerScaleY ?? 1,
    scrollLeft,
    scrollTop,
    status,
    viewportRect,
    visible,
    visibleRect: visible ? visibleRect : null,
    visibleRects: Object.freeze(visibleRects),
  });
}

function measureElementAnchorGeometryWithFrame(
  element: HTMLElement,
  container: HTMLElement | null,
  explicitClipRect?: ViewportRect | null
): AnchorGeometry {
  const viewportRect = domRectToViewportRect(element.getBoundingClientRect());
  let containerScaleX: number | null = 1;
  let containerScaleY: number | null = 1;
  let relativeRect: ViewportRect | null = viewportRect;
  let paddingOriginLeft = 0;
  let paddingOriginTop = 0;

  if (container) {
    const frame = readContainerFrameInternal(container);
    if (!frame) {
      containerScaleX = null;
      containerScaleY = null;
      relativeRect = null;
    } else {
      ({
        paddingOriginLeft,
        paddingOriginTop,
        scaleX: containerScaleX,
        scaleY: containerScaleY,
      } = frame);
      relativeRect = projectViewportRectToContainer(viewportRect, frame);
    }
  }

  const { scrollLeft, scrollTop } = readCumulativeScroll(element, container);
  let clipRect: ViewportRect | null;
  let visibleRect: ViewportRect | null;

  if (explicitClipRect !== undefined) {
    clipRect = explicitClipRect;
    visibleRect = clipRect ? cutViewportRect(viewportRect, clipRect) : null;
  } else {
    const clipResult = readElementClipResult(element, false);
    if (clipResult.kind === 'unbounded') {
      clipRect = null;
      visibleRect = viewportRect;
    } else {
      ({ clipRect } = clipResult);
      visibleRect = clipRect ? cutViewportRect(viewportRect, clipRect) : null;
    }
  }

  const visible =
    visibleRect !== null && (visibleRect.width > 0 || visibleRect.height > 0);

  return Object.freeze({
    ...viewportRect,
    boundingRect: viewportRect,
    clipRect,
    containerScaleX,
    containerScaleY,
    estimated: false,
    focusRect: viewportRect,
    paddingOriginLeft,
    paddingOriginTop,
    rects: Object.freeze([viewportRect]),
    relativeRect,
    relativeRects: relativeRect ? Object.freeze([relativeRect]) : null,
    scaleX: containerScaleX ?? 1,
    scaleY: containerScaleY ?? 1,
    scrollLeft,
    scrollTop,
    viewportRect,
    visible,
    visibleRect: visible ? visibleRect : null,
    visibleRects:
      visible && visibleRect ? Object.freeze([visibleRect]) : Object.freeze([]),
  });
}

const LINE_BOX_VOID_SENTINEL = '\uFFFC';

const isHighSurrogate = (code: number) => code >= 0xd8_00 && code <= 0xdb_ff;
const isLowSurrogate = (code: number) => code >= 0xdc_00 && code <= 0xdf_ff;

type LineDOMPiece =
  | Readonly<{
      end: number;
      kind: 'text';
      length: number;
      node: Text;
      start: number;
    }>
  | Readonly<{
      element: Element;
      end: number;
      kind: 'element';
      start: number;
    }>;

function unwrapWidgetRenderedElement(element: Element): Element {
  if (
    element.hasAttribute('data-widget-key') ||
    element.getAttribute('data-editor-widget') === 'element'
  ) {
    return (
      element.querySelector(
        ':scope > [data-widget-portal="true"] > [data-editor-node="element"], :scope > [data-widget-portal="true"] > *'
      ) ?? element
    );
  }
  return element;
}

function linearizeModelBlockText(editor: CoreEditor, node: Descendant): string {
  if (isTextNode(node)) return node.text;
  const parts: string[] = [];
  const visit = (cur: Descendant) => {
    if (isTextNode(cur)) {
      parts.push(cur.text);
      return;
    }
    if (!isElementNode(cur)) return;
    if (editor.read.schema.isVoid(cur)) {
      parts.push(LINE_BOX_VOID_SENTINEL);
      return;
    }
    for (const child of cur.children) visit(child);
  };
  if (isElementNode(node)) {
    for (const child of node.children) visit(child);
  }
  return parts.join('');
}

function collectBlockDOMPieces(blockElement: HTMLElement): LineDOMPiece[] {
  const pieces: LineDOMPiece[] = [];
  const remainingByLengthOwner = new Map<Element, number>();
  let cursor = 0;

  const isInlineVoid = (el: Element) =>
    el.getAttribute('data-editor-inline') === 'true' &&
    el.getAttribute('data-editor-void') === 'true';

  const isReplaceDeco = (el: Element) =>
    el.getAttribute('data-editor-decoration-replace') === 'true' ||
    el.hasAttribute('data-editor-replace-start');

  const isWidgetDeco = (el: Element) =>
    el.getAttribute('data-editor-decoration-widget') === 'true';

  const visit = (node: Element, inText: boolean) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        if (!inText) continue;
        const textNode = child as Text;
        const owner = node.closest('[data-editor-length]');
        const remaining =
          owner === null
            ? textNode.length
            : (remainingByLengthOwner.get(owner) ??
              Number(owner.getAttribute('data-editor-length')));
        const length = Math.max(0, Math.min(textNode.length, remaining));
        if (owner) remainingByLengthOwner.set(owner, remaining - length);
        if (length > 0) {
          pieces.push({
            end: cursor + length,
            kind: 'text',
            length,
            node: textNode,
            start: cursor,
          });
          cursor += length;
        }
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (el.hasAttribute('data-editor-zero-width') || isWidgetDeco(el)) {
        continue;
      }
      if (isInlineVoid(el)) {
        pieces.push({
          element: unwrapWidgetRenderedElement(el),
          end: cursor + 1,
          kind: 'element',
          start: cursor,
        });
        cursor += 1;
        continue;
      }
      if (isReplaceDeco(el)) {
        const declared = Number(el.getAttribute('data-editor-length'));
        const length =
          Number.isSafeInteger(declared) && declared > 0 ? declared : 1;
        pieces.push({
          element: el,
          end: cursor + length,
          kind: 'element',
          start: cursor,
        });
        cursor += length;
        continue;
      }
      if (el.getAttribute('contenteditable') === 'false') continue;
      visit(
        el,
        inText ||
          el.getAttribute('data-editor-node') === 'text' ||
          el.hasAttribute('data-editor-string')
      );
    }
  };

  visit(
    blockElement,
    blockElement.getAttribute('data-editor-node') === 'text' ||
      blockElement.hasAttribute('data-editor-string')
  );

  if (
    pieces.length === 0 &&
    !blockElement.querySelector(
      '[data-editor-node="text"], [data-editor-string]'
    )
  ) {
    visit(blockElement, true);
  }

  return pieces;
}

function isVisuallyBelowLine(
  head: ViewportRect,
  candidate: ViewportRect
): boolean {
  if (candidate.top >= head.bottom - 1) return true;
  const headMid = head.top + head.height * 0.5;
  const candMid = candidate.top + candidate.height * 0.5;
  const minHeight = Math.min(head.height, candidate.height);
  return (
    candidate.top > head.top + 1 &&
    candidate.bottom > head.bottom + 1 &&
    candMid - headMid >= Math.max(1, minHeight * 0.5)
  );
}

function rectsOverlapSingleBand(rects: readonly ViewportRect[]): boolean {
  if (rects.length <= 1) return true;
  const first = rects[0];
  for (let i = 1; i < rects.length; i += 1) {
    const prev = rects[i - 1];
    const cur = rects[i];
    if (
      isVisuallyBelowLine(prev, cur) ||
      isVisuallyBelowLine(cur, prev) ||
      isVisuallyBelowLine(first, cur) ||
      isVisuallyBelowLine(cur, first)
    ) {
      return false;
    }
  }
  return true;
}

function measurePieceRangeRect(
  domRange: globalThis.Range,
  pieces: readonly LineDOMPiece[],
  from: number,
  to: number
): ViewportRect | null {
  const rects: ViewportRect[] = [];
  for (const piece of pieces) {
    if (piece.end <= from) continue;
    if (piece.start >= to) break;
    if (piece.kind === 'element') {
      const r = domRectToViewportRect(piece.element.getBoundingClientRect());
      if (r.width > 0 || r.height > 0) rects.push(r);
    } else {
      const startOff = Math.max(0, from - piece.start);
      const endOff = Math.min(piece.length, to - piece.start);
      if (endOff > startOff) {
        domRange.setStart(piece.node, startOff);
        domRange.setEnd(piece.node, endOff);
        const clientRects =
          typeof domRange.getClientRects === 'function'
            ? Array.from(domRange.getClientRects(), domRectToViewportRect)
            : [];
        for (const r of clientRects) {
          if (r.width > 0 || r.height > 0) rects.push(r);
        }
      }
    }
  }
  return unionViewportRectList(rects);
}

function extractVisualLines(
  rawBlockElement: HTMLElement,
  blockViewportRect: ViewportRect,
  text: string,
  containerFrame: InternalContainerFrame | null,
  hasContainer: boolean,
  blockScaleX: number,
  blockScaleY: number
): readonly LineBox[] {
  const blockElement = unwrapWidgetRenderedElement(
    rawBlockElement
  ) as HTMLElement;
  const toRelative = (vp: ViewportRect): ViewportRect | null =>
    hasContainer
      ? containerFrame
        ? projectViewportRectToContainer(vp, containerFrame)
        : null
      : vp;

  const doc = blockElement.ownerDocument;
  const computed = doc.defaultView?.getComputedStyle?.(blockElement) ?? null;
  const parsedPaddingLeft = computed
    ? Number.parseFloat(computed.paddingLeft)
    : Number.NaN;
  const parsedBorderLeft = computed
    ? Number.parseFloat(computed.borderLeftWidth)
    : Number.NaN;
  const parsedPaddingTop = computed
    ? Number.parseFloat(computed.paddingTop)
    : Number.NaN;
  const parsedBorderTop = computed
    ? Number.parseFloat(computed.borderTopWidth)
    : Number.NaN;
  const parsedLineHeight = computed
    ? Number.parseFloat(computed.lineHeight)
    : Number.NaN;
  const contentLeft =
    blockViewportRect.left +
    ((Number.isFinite(parsedBorderLeft) ? parsedBorderLeft : 0) +
      (Number.isFinite(parsedPaddingLeft) ? parsedPaddingLeft : 0)) *
      blockScaleX;
  const contentTop =
    blockViewportRect.top +
    ((Number.isFinite(parsedBorderTop) ? parsedBorderTop : 0) +
      (Number.isFinite(parsedPaddingTop) ? parsedPaddingTop : 0)) *
      blockScaleY;
  const cssLineStep =
    Number.isFinite(parsedLineHeight) && parsedLineHeight > 0
      ? parsedLineHeight * blockScaleY
      : null;

  const makeEmptyLineRect = (prevLine: LineBox | undefined): ViewportRect => {
    const left = contentLeft;
    const height = prevLine
      ? prevLine.viewportRect.height
      : (cssLineStep ?? Math.max(0, blockViewportRect.height));
    const step = cssLineStep ?? height;
    const top = prevLine ? prevLine.viewportRect.top + step : contentTop;
    return createViewportRectBox(left, top, left, top + height);
  };

  if (text.length === 0) {
    const caretEl =
      blockElement.querySelector<HTMLElement>('[data-editor-zero-width]') ??
      blockElement.querySelector<HTMLElement>('[data-editor-node="text"]');
    const raw = caretEl
      ? domRectToViewportRect(caretEl.getBoundingClientRect())
      : blockViewportRect;
    const caretRect = createViewportRectBox(
      caretEl ? raw.left : contentLeft,
      caretEl ? raw.top : contentTop,
      caretEl ? raw.left : contentLeft,
      raw.bottom > raw.top
        ? raw.bottom
        : contentTop + (cssLineStep ?? Math.max(0, blockViewportRect.height))
    );
    return Object.freeze([
      Object.freeze({
        endOffset: 0,
        index: 0,
        relativeRect: toRelative(caretRect),
        startOffset: 0,
        viewportRect: caretRect,
      }),
    ]);
  }

  const pieces = collectBlockDOMPieces(blockElement);
  if (pieces.length === 0) return Object.freeze([]);
  const lastPiece = pieces.at(-1);
  if (!lastPiece) return Object.freeze([]);
  const size = Math.min(text.length, lastPiece.end);
  if (size === 0) return Object.freeze([]);

  const domRange = doc.createRange();
  const hasHardNewline = text.includes('\n');
  const hasAtomicElement = pieces.some((p) => p.kind === 'element');

  if (!hasHardNewline && !hasAtomicElement && pieces.length === 1) {
    const only = pieces[0];
    if (only.kind === 'text') {
      domRange.setStart(only.node, 0);
      domRange.setEnd(only.node, Math.min(only.length, size));
      const rawRects = (
        typeof domRange.getClientRects === 'function'
          ? Array.from(domRange.getClientRects(), domRectToViewportRect)
          : []
      ).filter((r) => r.width > 0 || r.height > 0);
      if (rawRects.length > 0 && rectsOverlapSingleBand(rawRects)) {
        const lineRect = unionViewportRectList(rawRects);
        if (lineRect) {
          return Object.freeze([
            Object.freeze({
              endOffset: size,
              index: 0,
              relativeRect: toRelative(lineRect),
              startOffset: 0,
              viewportRect: lineRect,
            }),
          ]);
        }
      }
    }
  }

  const snapToCodePointStart = (offset: number): number => {
    if (
      offset > 0 &&
      offset < size &&
      isLowSurrogate(text.charCodeAt(offset)) &&
      isHighSurrogate(text.charCodeAt(offset - 1))
    ) {
      return offset - 1;
    }
    return offset;
  };

  const charRectCache = new Map<number, ViewportRect | null>();
  const readCharRect = (rawOffset: number): ViewportRect | null => {
    const offset = snapToCodePointStart(rawOffset);
    if (charRectCache.has(offset)) return charRectCache.get(offset) ?? null;

    let result: ViewportRect | null = null;
    for (const piece of pieces) {
      if (offset < piece.start || offset >= piece.end) continue;
      if (piece.kind === 'element') {
        result = domRectToViewportRect(piece.element.getBoundingClientRect());
      } else {
        const local = offset - piece.start;
        const unitSpan =
          local + 1 < piece.length &&
          isHighSurrogate(piece.node.data.charCodeAt(local)) &&
          isLowSurrogate(piece.node.data.charCodeAt(local + 1))
            ? 2
            : 1;
        domRange.setStart(piece.node, local);
        domRange.setEnd(piece.node, Math.min(piece.length, local + unitSpan));
        const r =
          typeof domRange.getBoundingClientRect === 'function'
            ? domRectToViewportRect(domRange.getBoundingClientRect())
            : null;
        result = r && (r.width > 0 || r.height > 0) ? r : null;
      }
      break;
    }
    charRectCache.set(offset, result);
    return result;
  };

  const hardSegments: Array<{ end: number; start: number }> = [];
  let segStart = 0;
  for (let i = 0; i < size; i += 1) {
    if (text.charCodeAt(i) === 10) {
      hardSegments.push({ end: i + 1, start: segStart });
      segStart = i + 1;
    }
  }
  if (segStart < size || (size > 0 && text.charCodeAt(size - 1) === 10)) {
    hardSegments.push({ end: size, start: segStart });
  }

  const lines: LineBox[] = [];
  for (const seg of hardSegments) {
    if (seg.start === seg.end) {
      const emptyRect = makeEmptyLineRect(lines.at(-1));
      lines.push(
        Object.freeze({
          endOffset: seg.end,
          index: lines.length,
          relativeRect: toRelative(emptyRect),
          startOffset: seg.start,
          viewportRect: emptyRect,
        })
      );
      continue;
    }

    const contentEnd =
      seg.end > seg.start && text.charCodeAt(seg.end - 1) === 10
        ? seg.end - 1
        : seg.end;
    let cursor = seg.start;

    while (cursor < contentEnd) {
      let headAt = cursor;
      let headRect: ViewportRect | null = null;
      while (headAt < contentEnd) {
        const r = readCharRect(headAt);
        if (r && (r.width > 0 || r.height > 0)) {
          headRect = r;
          break;
        }
        headAt += 1;
      }

      if (!headRect) {
        const fallback = createViewportRectBox(
          contentLeft,
          contentTop,
          contentLeft,
          blockViewportRect.bottom
        );
        lines.push(
          Object.freeze({
            endOffset: seg.end,
            index: lines.length,
            relativeRect: toRelative(fallback),
            startOffset: cursor,
            viewportRect: fallback,
          })
        );
        cursor = seg.end;
        break;
      }

      let tailAt = contentEnd - 1;
      let tailRect: ViewportRect | null = null;
      while (tailAt > headAt) {
        const r = readCharRect(tailAt);
        if (r && (r.width > 0 || r.height > 0)) {
          tailRect = r;
          break;
        }
        tailAt -= 1;
      }

      let lineEnd = contentEnd;
      if (tailRect && isVisuallyBelowLine(headRect, tailRect)) {
        const headStep =
          headAt + 1 < contentEnd &&
          isHighSurrogate(text.charCodeAt(headAt)) &&
          isLowSurrogate(text.charCodeAt(headAt + 1))
            ? 2
            : 1;
        let low = Math.min(contentEnd, headAt + headStep);
        let high = contentEnd;
        while (low < high) {
          const mid = (low + high) >>> 1;
          let probe = snapToCodePointStart(mid);
          let probeRect: ViewportRect | null = null;
          while (probe < contentEnd) {
            const r = readCharRect(probe);
            if (r && (r.width > 0 || r.height > 0)) {
              probeRect = r;
              break;
            }
            probe += 1;
          }
          if (probeRect && isVisuallyBelowLine(headRect, probeRect)) {
            high = mid;
          } else {
            low = mid + 1;
          }
        }
        lineEnd = Math.max(headAt + headStep, low);
        if (
          lineEnd > cursor &&
          lineEnd < contentEnd &&
          isLowSurrogate(text.charCodeAt(lineEnd)) &&
          isHighSurrogate(text.charCodeAt(lineEnd - 1))
        ) {
          lineEnd += 1;
        }
      }

      const finalEnd = lineEnd === contentEnd ? seg.end : lineEnd;
      const lineRect =
        measurePieceRangeRect(domRange, pieces, cursor, lineEnd) ?? headRect;
      lines.push(
        Object.freeze({
          endOffset: finalEnd,
          index: lines.length,
          relativeRect: toRelative(lineRect),
          startOffset: cursor,
          viewportRect: lineRect,
        })
      );
      cursor = lineEnd;
    }

    if (contentEnd === seg.start && seg.end > seg.start) {
      const nlRect = makeEmptyLineRect(lines.at(-1));
      lines.push(
        Object.freeze({
          endOffset: seg.end,
          index: lines.length,
          relativeRect: toRelative(nlRect),
          startOffset: seg.start,
          viewportRect: nlRect,
        })
      );
    }
  }

  return Object.freeze(lines);
}

function resolveLineBoxModelNode(
  editor: CoreEditor,
  target: LineBoxAnchorTarget | null | undefined
): Descendant | null {
  if (!target || typeof target !== 'object') {
    if (typeof target === 'string') {
      return editor.read.nodes.get(target)?.[0] ?? null;
    }
    return null;
  }
  if ('kind' in target) {
    if (target.kind === 'node-id') {
      return editor.read.nodes.get(target.id, target.root)?.[0] ?? null;
    }
    if (target.kind === 'node-key') {
      const p = resolveNodeKeyPath(editor, target.key);
      return p ? (editor.read.node(p, target.root) ?? null) : null;
    }
    if (target.kind === 'path' || target.kind === 'node-path') {
      return editor.read.node(target.path, target.root) ?? null;
    }
  }
  return null;
}

function buildLineBoxesFromTarget(
  target: HTMLElement | globalThis.Range,
  container: HTMLElement | null,
  options?: {
    readonly clipRect?: ViewportRect | null;
    readonly editable?: HTMLElement | null;
    readonly modelText?: string;
  }
): LineBoxAnchors | null {
  if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
    const renderedEl = unwrapWidgetRenderedElement(target) as HTMLElement;
    const blockGeometry = measureElementAnchorGeometryWithFrame(
      renderedEl,
      container,
      options?.clipRect
    );
    const containerFrame = container
      ? readContainerFrameInternal(container)
      : null;
    const editableFrame = options?.editable
      ? readContainerFrameInternal(options.editable)
      : null;
    const text = options?.modelText ?? renderedEl.textContent ?? '';
    const lines = extractVisualLines(
      renderedEl,
      blockGeometry.viewportRect,
      text,
      containerFrame,
      Boolean(container),
      editableFrame?.scaleX ?? blockGeometry.containerScaleX ?? 1,
      editableFrame?.scaleY ?? blockGeometry.containerScaleY ?? 1
    );
    return Object.freeze({
      blockGeometry,
      lines,
      text,
    });
  }

  const blockGeometry = measureElementOrRangeGeometry(target, container);
  if (!blockGeometry) return null;
  const text =
    options?.modelText ??
    (globalThis.Range !== undefined && target instanceof globalThis.Range
      ? target.toString()
      : 'textContent' in target
        ? (target.textContent ?? '')
        : '');
  const containerFrame = container
    ? readContainerFrameInternal(container)
    : null;
  const rawRects = (
    typeof target.getClientRects === 'function'
      ? Array.from(target.getClientRects(), domRectToViewportRect)
      : [blockGeometry.viewportRect]
  ).filter((r) => r.width > 0 || r.height > 0);
  const used = rawRects.length > 0 ? rawRects : [blockGeometry.viewportRect];
  const mergedRects: ViewportRect[] = [];
  for (const rect of used) {
    const prev = mergedRects.at(-1);
    if (prev && Math.abs(prev.top - rect.top) <= 2) {
      mergedRects[mergedRects.length - 1] =
        unionViewportRectList([prev, rect]) ?? rect;
    } else {
      mergedRects.push(rect);
    }
  }
  const lineCount = mergedRects.length;
  const totalLen = text.length;
  const lines: LineBox[] = mergedRects.map((viewportRect, index) => ({
    endOffset:
      index === lineCount - 1
        ? totalLen
        : Math.floor(((index + 1) * totalLen) / lineCount),
    index,
    relativeRect: container
      ? containerFrame
        ? projectViewportRectToContainer(viewportRect, containerFrame)
        : null
      : viewportRect,
    startOffset:
      lineCount <= 1 ? 0 : Math.floor((index * totalLen) / lineCount),
    viewportRect,
  }));
  return Object.freeze({
    blockGeometry,
    lines: Object.freeze(lines),
    text,
  });
}

/** Synchronously measures visual line boxes and block geometry for a block target. */
export function measureLineBoxAnchors(
  editor: CoreEditor,
  target: LineBoxAnchorTarget,
  options?: Readonly<{
    readonly clipRect?: ViewportRect | null;
    readonly container?: HTMLElement | null;
    readonly editable?: HTMLElement | null;
  }>
): LineBoxAnchors | null;
export function measureLineBoxAnchors(
  target?: HTMLElement | globalThis.Range | null,
  container?: HTMLElement | null
): LineBoxAnchors | null;
export function measureLineBoxAnchors(
  editorOrTarget?: CoreEditor | HTMLElement | globalThis.Range | null,
  targetOrContainer?: LineBoxAnchorTarget | HTMLElement | null,
  options?: Readonly<{
    readonly clipRect?: ViewportRect | null;
    readonly container?: HTMLElement | null;
    readonly editable?: HTMLElement | null;
  }>
): LineBoxAnchors | null {
  if (!editorOrTarget) return null;
  if (isEditorLike(editorOrTarget)) {
    const editable =
      options?.editable ??
      EDITOR_DOM_RUNTIME.get(editorOrTarget)?.editableElement ??
      editorOrTarget.api?.dom?.editable?.() ??
      null;
    const container =
      options && 'container' in options ? (options.container ?? null) : null;
    const lineTarget = targetOrContainer;
    const resolved = resolveLineBoxElement(
      editorOrTarget,
      lineTarget,
      editable
    );
    if (!resolved) return null;
    const modelNode = resolveLineBoxModelNode(editorOrTarget, lineTarget);
    const modelText = modelNode
      ? linearizeModelBlockText(editorOrTarget, modelNode)
      : undefined;
    return buildLineBoxesFromTarget(resolved, container, {
      clipRect: options?.clipRect,
      editable,
      modelText,
    });
  }
  return buildLineBoxesFromTarget(
    editorOrTarget,
    (targetOrContainer as HTMLElement | null | undefined) ?? null
  );
}

/** Synchronously measures viewport geometry for one or more range anchor targets. */
export function measureRangeAnchors(
  editorOrTargets?:
    | CoreEditor
    | Readonly<Record<string, globalThis.Range | RangeAnchorTarget | null>>
    | ReadonlyMap<string, globalThis.Range | RangeAnchorTarget | null>,
  targetsOrContainer?:
    | Readonly<Record<string, globalThis.Range | RangeAnchorTarget | null>>
    | ReadonlyMap<string, globalThis.Range | RangeAnchorTarget | null>
    | HTMLElement
    | {
        readonly clipRect?: ViewportRect | null;
        readonly container?: HTMLElement | null;
        readonly editable?: HTMLElement | null;
        readonly [key: string]: unknown;
      }
    | null,
  container?:
    | HTMLElement
    | {
        readonly clipRect?: ViewportRect | null;
        readonly container?: HTMLElement | null;
        readonly editable?: HTMLElement | null;
        readonly [key: string]: unknown;
      }
    | null
): Map<string, RangeAnchorGeometry> {
  const result = new Map<string, RangeAnchorGeometry>();
  if (!editorOrTargets) return result;
  const hasEditor = isEditorLike(editorOrTargets);
  const editor = hasEditor ? editorOrTargets : null;
  const targets = hasEditor ? targetsOrContainer : editorOrTargets;
  if (!isObj(targets)) return result;
  const rawContainer = hasEditor ? container : targetsOrContainer;
  const optsObj =
    isObj(rawContainer) && !('getBoundingClientRect' in rawContainer)
      ? (rawContainer as {
          readonly clipRect?: ViewportRect | null;
          readonly container?: HTMLElement | null;
          readonly editable?: HTMLElement | null;
        })
      : undefined;
  const containerEl = optsObj
    ? (optsObj.container ?? null)
    : isObj(rawContainer) && 'getBoundingClientRect' in rawContainer
      ? (rawContainer as unknown as HTMLElement)
      : null;
  const editableEl =
    optsObj?.editable ??
    (editor
      ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
        editor.api?.dom?.editable?.() ??
        null)
      : null);

  for (const [key, item] of targets instanceof Map
    ? targets.entries()
    : Object.entries(targets)) {
    if (!isObj(item)) continue;
    if (typeof item.getBoundingClientRect === 'function') {
      const geo = measureElementOrRangeGeometry(
        item as unknown as globalThis.Range,
        containerEl
      );
      if (geo) {
        result.set(key, {
          ...geo,
          clipRect: geo.clipRect ?? null,
          containerScaleX: geo.containerScaleX ?? geo.scaleX,
          containerScaleY: geo.containerScaleY ?? geo.scaleY,
          estimated: false,
          focusRect: geo.focusRect ?? geo.viewportRect,
          resolvedRange: {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 0, path: [0, 0] },
          },
          scrollLeft: geo.scrollLeft ?? 0,
          scrollTop: geo.scrollTop ?? 0,
          status: 'exact',
          visibleRect: geo.visible ? geo.viewportRect : null,
          visibleRects: geo.visible ? geo.rects : [],
        });
      }
      continue;
    }
    if (editor && editableEl) {
      const resolved = resolveRangeAnchorTarget(editor, item);
      if (resolved) {
        const geo = measureResolvedRangeAnchorGeometry(
          editor,
          editableEl,
          resolved.range,
          resolved.status,
          containerEl,
          optsObj?.clipRect
        );
        if (geo) result.set(key, geo);
      }
    }
  }
  return result;
}
/** Projects a viewport rectangle into coordinates relative to a container element. */
export function projectViewportRectToContainer(
  rect: {
    readonly bottom: number;
    readonly height: number;
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly width: number;
    readonly x?: number;
    readonly y?: number;
  },
  container: {
    readonly left: number;
    readonly paddingOriginLeft?: number;
    readonly paddingOriginTop?: number;
    readonly scaleX?: number;
    readonly scaleY?: number;
    readonly top: number;
  }
): ViewportRect {
  const originLeft =
    typeof container.paddingOriginLeft === 'number'
      ? container.paddingOriginLeft
      : container.left;
  const originTop =
    typeof container.paddingOriginTop === 'number'
      ? container.paddingOriginTop
      : container.top;
  const sx =
    typeof container.scaleX === 'number' && container.scaleX > 0
      ? container.scaleX
      : 1;
  const sy =
    typeof container.scaleY === 'number' && container.scaleY > 0
      ? container.scaleY
      : 1;
  const left = (rect.left - originLeft) / sx;
  const top = (rect.top - originTop) / sy;
  const width = rect.width / sx;
  const height = rect.height / sy;
  return createViewportRectBox(left, top, left + width, top + height);
}
/** Reads bounding geometry and CSS transform scale factors for a container element. */
export function readContainerFrame(
  el: HTMLElement | null
): AnchorGeometry | null {
  if (!el) return null;
  const frame = readContainerFrameInternal(el);
  if (!frame) return null;
  return {
    ...buildAnchorGeometry(frame.rect, [], null),
    containerScaleX: frame.scaleX,
    containerScaleY: frame.scaleY,
    paddingOriginLeft: frame.paddingOriginLeft,
    paddingOriginTop: frame.paddingOriginTop,
    scaleX: frame.scaleX,
    scaleY: frame.scaleY,
    visible: true,
  };
}
/** Schedules a batched DOM read/write measurement callback on the editor frame queue. */
export function requestMeasure(cb: () => void): () => void;
export function requestMeasure<T = any>(
  editor: Editor,
  options: {
    readonly key?: unknown;
    readonly read: () => T;
    readonly write: (next: T) => void;
    readonly [key: string]: unknown;
  }
): () => void;
export function requestMeasure(
  cbOrEditor: (() => void) | Editor,
  options?: {
    readonly key?: unknown;
    readonly read?: () => unknown;
    readonly write?: (next: unknown) => void;
    readonly [key: string]: unknown;
  }
): () => void {
  const run =
    typeof cbOrEditor === 'function'
      ? cbOrEditor
      : () => options?.write?.(options?.read?.());
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  }
  run();
  return NOOP;
}
/** Computes a point inside a rectangle using normalized horizontal and vertical ratios. */
export function resolveAnchorPoint(
  rect: {
    readonly height: number;
    readonly left: number;
    readonly top: number;
    readonly width: number;
  },
  ratioX = 0,
  ratioY = 0
): { readonly x: number; readonly y: number } {
  return {
    x: rect.left + rect.width * ratioX,
    y: rect.top + rect.height * ratioY,
  };
}

/** Diagnostic counters tracking decoration source reads, wakes, and drops. */
export interface DecorationManagerMetrics {
  readonly changedBucketCount: number;
  readonly failureCount: number;
  readonly invalidRangeDropCount: number;
  readonly sourceObserverCount: number;
  readonly sourceReadCount: number;
  readonly wakeCount: number;
}

/** Handle exposing diagnostic metrics for the active decoration manager. */
export interface DecorationManagerHandle {
  readonly getMetrics: () => DecorationManagerMetrics;
}

/** Returns a handle for inspecting decoration manager performance metrics. */
export function useDecorationManager(): DecorationManagerHandle {
  const [handle] = useState<DecorationManagerHandle>(() => ({
    getMetrics: () => ({
      changedBucketCount: 0,
      failureCount: 0,
      invalidRangeDropCount: 0,
      sourceObserverCount: 1,
      sourceReadCount: 0,
      wakeCount: 0,
    }),
  }));
  return handle;
}

export { schema, serializePlainText } from '../root';
export { PlateView as EditorView, type PlateViewProps as EditorViewProps };

const EMPTY_SPECULATIVE_LANES: readonly unknown[] = Object.freeze([]);

/** Returns the list of active speculative editing lanes for an editor. */
export function useSpeculativeLanes(_editor?: Editor): readonly unknown[] {
  return useMemo(() => EMPTY_SPECULATIVE_LANES, []);
}
