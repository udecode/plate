import {
  type EditorCommit,
  type NodeKey,
  type Path,
  PathApi,
  type Point,
  PointApi,
  RangeApi,
  type Range,
  SelectionApi,
} from '../..';
import {
  isAuthoredPreview,
  readAuthoredView,
} from '../../core/authored-runtime';
import { createInternalDocumentChange } from '../../core/change/document-change';
import { DocumentIndex } from '../../core/change/document-index';
import { RootChange } from '../../core/change/root-change';
import { projectEditorTextSplices } from '../../core/change/text-splices';
import { PreparedTokenSlice } from '../../core/change/tokens';
import { reportEditorLifecycleError } from '../../core/lifecycle-error';
import { nativeGroupingInput } from '../../core/native-grouping-input';
import {
  hasNonWritableContributors,
  schemaHasReadOnlyElement,
} from '../../core/non-writable';
import { setShownSelectionAsView } from '../../core/view-carets';
import { containsShadowAware, isDOMElement, isDOMNode } from '../../dom';
import {
  findExternalTextSurface,
  registerExternalTextSurface,
} from '../../dom/internal';
import { focusedElementOnPage } from '../../dom/plugin/dom-root-runtime';
import {
  closestShadowAware,
  shadowRootsAbove,
} from '../../internal/shadow-dom';
import type { PliteDecorationStore } from '../decoration-context';
import type {
  ExternalTextActions,
  ExternalTextAdapter,
  ExternalTextChange,
  ExternalTextSelection,
  ExternalTextSelectionState,
  ExternalTextState,
  ExternalTextView,
} from '../external-text';
import { resolveVerticalNavigationPoint } from './content-root-vertical-geometry';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import {
  failTextProjectionConflict,
  readExternalTextBinding,
} from './external-text-binding';
import {
  EMPTY,
  externalDecorations,
  isNativeTextKey,
  normalizeChanges,
  sameChanges,
  sameSelection,
  validSelection,
} from './external-text-protocol';
import {
  createNativeGroupingId,
  getNativeTextInputUpdateTags,
} from './input-history';
import { openInputTarget } from './input-target';
import { classifyEditableTarget } from './interaction-owner';
import {
  dispatchCommand,
  editorCommands,
  getEditorRuntimeOwner,
  getEditorSelectionRoot,
  getSnapshot,
  setEditorFocused,
  toInternalRoot,
} from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';
import { subscribeSharedTargetEvent } from './shared-window-hub.internal';

type Binding = NonNullable<ReturnType<typeof readExternalTextBinding>>;
type Entry = {
  active: boolean;
  adapter: ExternalTextAdapter<unknown>;
  authoredView: ReturnType<typeof readAuthoredView>;
  ariaLabel: string | null;
  disposeCoverage: (() => void) | null;
  disposeHost: (() => void) | null;
  composing: boolean;
  compositionStarted: boolean;
  historyBoundary: boolean;
  nativeHistoryComposition: number | undefined;
  nativeHistoryOrigin: number;
  config: unknown;
  elementKey: NodeKey;
  host: HTMLElement;
  invalid: boolean;
  callbackFailureRevision: number;
  inCallback: boolean;
  recoveringCallbackFailure: boolean;
  origin: {
    changes: readonly ExternalTextChange[];
    selection: ExternalTextSelection;
  } | null;
  state: ExternalTextState<unknown>;
  sourceVersion: number;
  textKey: NodeKey;
  view: ExternalTextView<unknown> | null;
};

const holdsFocusIn = (host: HTMLElement) =>
  containsShadowAware(host, focusedElementOnPage(host));

const isInactiveShadowHost = (root: HTMLElement, settled: Element) =>
  shadowRootsAbove(root).some(
    (shadowRoot) =>
      shadowRoot.host === settled && shadowRoot.activeElement === null
  );

const isInactiveFocus = (
  document: Document,
  root: HTMLElement,
  settled: Element | null
) =>
  !settled ||
  settled === document.body ||
  settled === document.documentElement ||
  isInactiveShadowHost(root, settled);

const OWNERS_IN_OFFSET_AT = new WeakSet<object>();
const YIELDED_KEYS = new WeakMap<KeyboardEvent, Entry>();
const addClaim = (map: Map<NodeKey, Set<symbol>>, key: NodeKey) => {
  const token = Symbol('external-text-claim');
  const set = map.get(key);
  if (set) set.add(token);
  else map.set(key, new Set([token]));

  return () => {
    const current = map.get(key);
    if (!current) return;
    current.delete(token);
    if (current.size === 0) map.delete(key);
  };
};

/** One registry per Editable. Its caller owns the existing commit/decorations listeners. */
export class ExternalTextRuntime {
  private readonly entries = new Map<NodeKey, Entry>();
  private readonly byText = new Map<NodeKey, Entry>();
  private readonly detachedVersions = new Map<NodeKey, number>();
  private readonly externalElementClaims = new Map<NodeKey, Set<symbol>>();
  private readonly externalFallbackClaims = new Map<NodeKey, Set<symbol>>();
  private readonly externalTextClaims = new Map<NodeKey, Set<symbol>>();
  private readonly nativeClaims = new Map<NodeKey, number>();
  private hasExternalProjectionValue = false;

  get hasAnyExternalProjection() {
    return this.hasExternalProjectionValue;
  }

  markHasExternalProjection() {
    this.hasExternalProjectionValue = true;
  }
  private decorations: PliteDecorationStore | null = null;
  private blurEpoch = 0;
  private focused: Entry | null = null;
  private rootFocusHold: Entry | null = null;
  private pendingTabEvent: KeyboardEvent | null = null;
  private tabFocusTimer: ReturnType<typeof setTimeout> | null = null;
  private tabFocusDocument: Document | null = null;
  private disposeTabFocusListeners: (() => void) | null = null;
  private readonly counters = {
    validationVisits: 0,
    callbackFailures: 0,
    canonicalCodeUnits: 0,
    decorationUpdates: 0,
    destroyedViews: 0,
    mountedViews: 0,
    patches: 0,
    resets: 0,
    staleWrites: 0,
    updates: 0,
    visitedChangeSections: 0,
    visitedEntries: 0,
    visitedNodeKeys: 0,
    projectedInsertedCodeUnits: 0,
  };

  private readonly runtime: EditableDOMRuntime;

  constructor(runtime: EditableDOMRuntime) {
    this.runtime = runtime;
  }

  private syncHostRegistration(entry: Entry) {
    entry.disposeHost?.();
    entry.disposeHost = null;
    const ownerRoot = this.runtime.rootElement;

    if (!entry.active || !ownerRoot) return;
    entry.disposeHost = registerExternalTextSurface({
      callbacks: {
        blur: (relatedTarget) => this.focusChanged(entry, false, relatedTarget),
        focus: () => this.focusChanged(entry, true),
        keyDown: (event, deliver) => {
          const native = event.nativeEvent;
          if (YIELDED_KEYS.get(native) !== entry) return;
          YIELDED_KEYS.delete(native);
          if (this.yieldable(entry, native)) {
            this.deliverKey(entry, deliver);
          }
        },
      },
      host: entry.host,
      nodeKey: entry.elementKey,
      ownerRoot,
      resolveScrollTarget: (target) => {
        const resolved = this.resolveScrollTarget(target);

        return resolved && resolved.host === entry.host
          ? { path: resolved.path, scroll: resolved.scroll }
          : null;
      },
    });
  }

  onRootChange() {
    for (const entry of this.entries.values()) {
      this.syncHostRegistration(entry);
    }
  }

  metrics() {
    return { ...this.counters, viewCount: this.entries.size };
  }

  detachedVersion(elementKey: NodeKey) {
    return this.detachedVersions.get(elementKey) ?? 0;
  }

  claimExternalProjection(elementKey: NodeKey, textKey: NodeKey) {
    const releaseElement = addClaim(this.externalElementClaims, elementKey);
    const releaseText = addClaim(this.externalTextClaims, textKey);

    return () => {
      releaseElement();
      releaseText();
    };
  }

  claimExternalFallback(nodeKeys: readonly NodeKey[]) {
    const releases = nodeKeys.map((nodeKey) =>
      addClaim(this.externalFallbackClaims, nodeKey)
    );

    return () => {
      releases.forEach((release) => release());
    };
  }

  acquireNativeProjection(nodeKey: NodeKey) {
    this.nativeClaims.set(nodeKey, (this.nativeClaims.get(nodeKey) ?? 0) + 1);
  }

  releaseNativeProjection(nodeKey: NodeKey) {
    const count = this.nativeClaims.get(nodeKey);

    if (count === undefined) return;
    if (count <= 1) {
      this.nativeClaims.delete(nodeKey);
    } else {
      this.nativeClaims.set(nodeKey, count - 1);
    }
  }

  claimNativeProjection(nodeKey: NodeKey) {
    this.acquireNativeProjection(nodeKey);
    let released = false;

    return () => {
      if (released) return;
      released = true;
      this.releaseNativeProjection(nodeKey);
    };
  }

  assertNativeProjection(nodeKey: NodeKey) {
    if (
      this.byText.size === 0 &&
      this.externalTextClaims.size === 0 &&
      this.externalFallbackClaims.size === 0
    ) {
      return;
    }
    if (
      this.retains(nodeKey) ||
      (this.externalTextClaims.get(nodeKey)?.size ?? 0) > 0 ||
      ((this.externalFallbackClaims.get(nodeKey)?.size ?? 0) > 0 &&
        (this.nativeClaims.get(nodeKey) ?? 0) > 1)
    ) {
      failTextProjectionConflict();
    }
  }

  register<TConfig>({
    adapter,
    config,
    elementKey,
    host,
  }: {
    adapter: ExternalTextAdapter<TConfig>;
    config: TConfig;
    elementKey: NodeKey;
    host: HTMLElement;
  }) {
    const binding = readExternalTextBinding(this.runtime.editor, elementKey);
    if (!binding) {
      throw new Error('externalText cannot mount a detached element.');
    }
    if (this.entries.has(elementKey)) {
      throw new Error(
        'Each Editable permits only one external text projection per element.'
      );
    }
    const root = closestShadowAware(host, '[data-editor="true"]');
    if (!root) failTextProjectionConflict();
    const externalCount = this.externalElementClaims.get(elementKey)?.size ?? 0;
    const nativeCount = this.nativeClaims.get(binding.textKey) ?? 0;
    if (externalCount > 1 || nativeCount > 0) {
      failTextProjectionConflict();
    }
    const entry: Entry = {
      active: true,
      adapter: adapter as ExternalTextAdapter<unknown>,
      authoredView: readAuthoredView(this.runtime.editor),
      ariaLabel: host.getAttribute('aria-label'),
      disposeCoverage: null,
      disposeHost: null,
      composing: false,
      compositionStarted: false,
      historyBoundary: false,
      nativeHistoryComposition: undefined,
      nativeHistoryOrigin: createNativeGroupingId(),
      config,
      elementKey,
      host,
      invalid: false,
      callbackFailureRevision: 0,
      inCallback: false,
      recoveringCallbackFailure: false,
      origin: null,
      state: null as unknown as ExternalTextState<unknown>,
      sourceVersion: binding.snapshot.version,
      textKey: binding.textKey,
      view: null,
    };
    entry.state = this.readState(entry, binding);
    this.entries.set(elementKey, entry);
    this.byText.set(entry.textKey, entry);
    this.ensureTabFocusListeners(host.ownerDocument);
    this.counters.mountedViews += 1;
    this.counters.canonicalCodeUnits += entry.state.text.length;
    this.syncHostRegistration(entry);
    this.registerCoverage(entry, binding);
    this.call(entry, 'mount', () => {
      entry.view = entry.adapter.mount({
        actions: this.actions(entry),
        host,
        state: entry.state,
      });
      if (
        !entry.view ||
        !['destroy', 'focus', 'update'].every(
          (key) =>
            typeof entry.view?.[key as keyof ExternalTextView<unknown>] ===
            'function'
        )
      ) {
        throw new Error(
          'An external text adapter must return destroy, focus, and update.'
        );
      }
      if (
        entry.view.offsetAt !== undefined &&
        typeof entry.view.offsetAt !== 'function'
      ) {
        throw new Error('An external text view offsetAt must be a function.');
      }
      if (
        entry.view.scrollIntoView !== undefined &&
        typeof entry.view.scrollIntoView !== 'function'
      ) {
        throw new Error(
          'An external text view scrollIntoView must be a function.'
        );
      }
    });
    if (entry.view && !entry.invalid) {
      this.focusSelection();
    }
    return {
      destroy: (expectFocusHandOff = false) =>
        this.remove(entry, { expectFocusHandOff }),
      update: (nextConfig: TConfig) => {
        const ariaLabel = host.getAttribute('aria-label');
        const labelChanged = ariaLabel !== entry.ariaLabel;
        if (entry.config === nextConfig && !labelChanged) return;
        entry.ariaLabel = ariaLabel;
        entry.config = nextConfig;
        this.refresh(entry, false, labelChanged);
      },
    };
  }

  setDecorationStore(store: PliteDecorationStore | null) {
    if (this.decorations === store) return;
    this.decorations = store;
    for (const entry of this.entries.values()) {
      if (
        externalDecorations(store?.getNodeSnapshot(entry.textKey) ?? EMPTY) !==
        entry.state.decorations
      ) {
        this.refresh(entry);
      }
    }
  }

  refreshAll() {
    for (const entry of this.entries.values()) this.refresh(entry);
  }

  retains(textKey: NodeKey) {
    const entry = this.byText.get(textKey);
    return !!entry?.active && !entry.invalid && !!entry.view;
  }

  commit(commit: EditorCommit) {
    if (this.entries.size === 0) return;
    if (
      this.rootFocusHold &&
      commit.changed.hasAny('selection') &&
      !commit.tags.includes('remote')
    ) {
      this.rootFocusHold = null;
    }
    const { editor } = this.runtime;
    const root = editor.read((state) => state.view.root());
    const affected = new Set<Entry>();
    for (const kind of [
      'text',
      'node',
      'selection',
      'path',
      'presence',
    ] as const) {
      for (const key of commit.changed.nodeKeys(kind, root)) {
        this.counters.visitedNodeKeys += 1;
        const entry = this.byText.get(key) ?? this.entries.get(key);
        if (entry) affected.add(entry);
      }
    }
    if (
      commit.changed.hasAny('state') ||
      commit.changed.hasAny('configuration') ||
      ((hasNonWritableContributors(editor) ||
        schemaHasReadOnlyElement(editor)) &&
        (commit.changed.hasAny('properties') ||
          commit.changed.hasAny('structure') ||
          commit.changed.hasAny('root-order') ||
          commit.changed.hasAny('replace')))
    ) {
      for (const entry of this.entries.values()) affected.add(entry);
    }
    if (affected.size === 0) return;
    const projection = projectEditorTextSplices(commit, toInternalRoot(root));
    this.counters.visitedChangeSections += projection.visitedSections;
    this.counters.projectedInsertedCodeUnits += projection.insertedCodeUnits;
    for (const entry of affected) {
      this.counters.visitedEntries += 1;
      let binding: Binding | null;
      try {
        binding = readExternalTextBinding(editor, entry.elementKey);
      } catch {
        this.detach(entry);
        continue;
      }
      if (!binding) {
        this.detach(entry);
        continue;
      }
      const alreadySynced =
        !entry.origin && entry.sourceVersion === binding.snapshot.version;
      const snapshotAhead =
        !entry.origin && binding.snapshot.version !== commit.version;
      let changes = alreadySynced
        ? EMPTY
        : (projection.changes.get(binding.textKey) ?? EMPTY);
      const structural =
        (!alreadySynced &&
          (snapshotAhead ||
            projection.changes.get(binding.textKey) === null)) ||
        binding.textKey !== entry.textKey;
      if (binding.textKey !== entry.textKey) {
        this.byText.delete(entry.textKey);
        entry.textKey = binding.textKey;
        this.byText.set(entry.textKey, entry);
        this.registerCoverage(entry, binding);
      }
      let reset = structural || entry.invalid;
      if (entry.composing && !entry.origin && (changes.length > 0 || reset)) {
        this.endComposition(entry);
        reset = true;
      }
      const state = this.readState(entry, binding);
      if (entry.origin) {
        reset ||=
          !sameChanges(changes, entry.origin.changes) ||
          !state.selection ||
          state.selection.anchor !== entry.origin.selection.anchor ||
          state.selection.focus !== entry.origin.selection.focus;
        if (!reset) changes = EMPTY;
      } else if (
        !reset &&
        changes.length === 0 &&
        state.text !== entry.state.text
      ) {
        reset = true;
      }
      this.deliver(entry, state, reset ? null : changes, !!entry.origin);
    }
  }

  decorationsChanged(keys: readonly NodeKey[]) {
    for (const key of keys) {
      const entry = this.byText.get(key);
      if (entry) {
        this.counters.decorationUpdates += 1;
        let binding: Binding | null;
        try {
          binding = readExternalTextBinding(
            this.runtime.editor,
            entry.elementKey
          );
        } catch {
          this.detach(entry);
          continue;
        }
        // A source can publish its mapped bucket before the commit fence delivers text.
        if (
          binding?.textKey === entry.textKey &&
          binding.text.text === entry.state.text
        ) {
          this.refresh(entry);
        }
      }
    }
  }

  private activeEntryAt(point: Point) {
    const viewRoot = toInternalRoot(this.runtime.editor.read.view.root());
    if (toInternalRoot(point.root) !== viewRoot) return null;
    const snapshot = getSnapshot(this.runtime.editor);
    const key = snapshot.index.keyAt(point.path);
    const entry = key ? this.byText.get(key) : undefined;

    return entry?.active ? { entry, snapshot } : null;
  }

  externalEntryPoint(point: Point) {
    return this.activeEntryAt(point) ? point : null;
  }

  verticalEntryPoint(point: Point, edge: 'end' | 'start', x: number) {
    const found = this.activeEntryAt(point);
    if (!found) return null;
    const { entry, snapshot } = found;
    if (entry.sourceVersion !== snapshot.version) this.refresh(entry);
    const { state, textKey, view } = entry;
    if (!view?.offsetAt || entry.invalid) return point;
    const owner = getEditorRuntimeOwner(this.runtime.editor);
    let offset: number | null;
    OWNERS_IN_OFFSET_AT.add(owner);
    try {
      offset = view.offsetAt({ edge, x });
    } catch (error) {
      this.reportQueryError(error);
      return point;
    } finally {
      OWNERS_IN_OFFSET_AT.delete(owner);
    }
    if (
      offset !== null &&
      (!Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > state.text.length)
    ) {
      this.reportQueryError(
        new RangeError(`offsetAt returned ${String(offset)}.`)
      );
      return point;
    }
    if (
      entry.state !== state ||
      entry.textKey !== textKey ||
      getSnapshot(this.runtime.editor).version !== snapshot.version
    ) {
      return point;
    }
    return offset === null ? point : { ...point, offset };
  }

  resolveScrollTarget(target: Path | Point | Range) {
    if (this.entries.size === 0) return null;
    const isScrollRange = (value: unknown): value is Range =>
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      'anchor' in value &&
      'focus' in value &&
      PointApi.isPoint(value.anchor) &&
      PointApi.isPoint(value.focus);
    const rangeTarget = isScrollRange(target) ? target : null;
    if (!PathApi.isPath(target) && !PointApi.isPoint(target) && !rangeTarget) {
      return null;
    }
    const viewRoot = toInternalRoot(this.runtime.editor.read.view.root());
    if (
      (PointApi.isPoint(target) &&
        target.root !== undefined &&
        toInternalRoot(target.root) !== viewRoot) ||
      (rangeTarget &&
        ((rangeTarget.anchor.root !== undefined &&
          toInternalRoot(rangeTarget.anchor.root) !== viewRoot) ||
          (rangeTarget.focus.root !== undefined &&
            toInternalRoot(rangeTarget.focus.root) !== viewRoot)))
    ) {
      return null;
    }
    const snapshot = getSnapshot(this.runtime.editor);
    const findEntry = (path: Path) => {
      const key = snapshot.index.keyAt(path);

      return key ? (this.byText.get(key) ?? this.entries.get(key)) : undefined;
    };
    const entry = PathApi.isPath(target)
      ? findEntry(target)
      : PointApi.isPoint(target)
        ? findEntry(target.path)
        : (findEntry(target.focus.path) ?? findEntry(target.anchor.path));
    if (!entry?.active || entry.invalid || !entry.view) return null;
    if (entry.sourceVersion !== snapshot.version) this.refresh(entry);
    if (!entry.active || entry.invalid || !entry.view) return null;

    let binding: Binding | null;
    try {
      binding = readExternalTextBinding(this.runtime.editor, entry.elementKey);
    } catch {
      return null;
    }
    if (!binding) return null;

    const max = entry.state.text.length;
    const clamp = (offset: number) =>
      Math.max(0, Math.min(max, Math.trunc(offset)));
    let selection: ExternalTextSelection;

    if (PathApi.isPath(target)) {
      selection = { anchor: 0, focus: 0 };
    } else if (PointApi.isPoint(target)) {
      const offset = clamp(target.offset);
      selection = { anchor: offset, focus: offset };
    } else {
      const normalizedTarget: Range = {
        anchor: { offset: target.anchor.offset, path: target.anchor.path },
        focus: { offset: target.focus.offset, path: target.focus.path },
      };
      const local: Range = {
        anchor: { path: binding.textPath, offset: 0 },
        focus: { path: binding.textPath, offset: max },
      };
      const clipped = RangeApi.intersection(normalizedTarget, local);
      if (!clipped) return null;
      const [start, end] = RangeApi.edges(clipped);
      const backward = RangeApi.isBackward(normalizedTarget);
      selection = {
        anchor: clamp(backward ? end.offset : start.offset),
        focus: clamp(backward ? start.offset : end.offset),
      };
    }

    const { view } = entry;

    return {
      host: entry.host,
      path: binding.path,
      scroll: () => {
        if (!view.scrollIntoView || !entry.active || entry.invalid) {
          return null;
        }
        let rect: DOMRect | null = null;
        this.call(entry, 'scrollIntoView', () => {
          rect = view.scrollIntoView?.(selection) ?? null;
        });

        return rect;
      },
    };
  }

  holdsFocus() {
    return [...this.entries.values()].some((entry) => holdsFocusIn(entry.host));
  }

  private selectedEntry() {
    const snapshot = getSnapshot(this.runtime.editor);
    if (
      !RangeApi.isRange(snapshot.selection) ||
      toInternalRoot(SelectionApi.root(snapshot.selection)) !==
        toInternalRoot(this.runtime.editor.read.view.root())
    ) {
      return null;
    }
    const { anchor, focus } = snapshot.selection;
    if (!PathApi.equals(anchor.path, focus.path)) return null;
    const key = snapshot.index.keyAt(focus.path);
    const entry = key ? this.byText.get(key) : undefined;
    return entry?.view && !entry.invalid ? entry : null;
  }

  holdRootFocus() {
    const pending = this.pendingTabEvent;
    this.clearTabFocusPending();
    if (!pending || pending.defaultPrevented) {
      this.rootFocusHold = null;
      return;
    }
    this.rootFocusHold = this.selectedEntry();
  }

  clearRootFocusHold() {
    this.rootFocusHold = null;
  }

  private clearTabFocusPending() {
    this.pendingTabEvent = null;
    if (this.tabFocusTimer !== null) {
      clearTimeout(this.tabFocusTimer);
      this.tabFocusTimer = null;
    }
  }

  private ensureTabFocusListeners(doc: Document) {
    if (this.tabFocusDocument === doc && this.disposeTabFocusListeners) return;
    this.releaseTabFocusListeners();
    this.tabFocusDocument = doc;
    const onKeyDown = (event: Event) => {
      const keyEvent = event as KeyboardEvent;
      if (
        keyEvent.key !== 'Tab' ||
        keyEvent.altKey ||
        keyEvent.ctrlKey ||
        keyEvent.metaKey
      ) {
        return;
      }
      this.clearTabFocusPending();
      this.pendingTabEvent = keyEvent;
      this.tabFocusTimer = setTimeout(() => {
        this.pendingTabEvent = null;
        this.tabFocusTimer = null;
      }, 0);
    };
    const clear = () => this.clearTabFocusPending();
    const stopKeyDown = subscribeSharedTargetEvent(
      doc,
      'keydown',
      onKeyDown,
      true
    );
    const stopKeyUp = subscribeSharedTargetEvent(doc, 'keyup', clear, true);
    const stopPointerDown = subscribeSharedTargetEvent(
      doc,
      'pointerdown',
      clear,
      true
    );
    this.disposeTabFocusListeners = () => {
      stopKeyDown();
      stopKeyUp();
      stopPointerDown();
    };
  }

  private releaseTabFocusListeners() {
    this.clearTabFocusPending();
    this.disposeTabFocusListeners?.();
    this.disposeTabFocusListeners = null;
    this.tabFocusDocument = null;
  }

  focusSelection({
    allowFocus = true,
    force = false,
  }: { allowFocus?: boolean; force?: boolean } = {}) {
    if (force) this.rootFocusHold = null;
    const snapshot = getSnapshot(this.runtime.editor);
    const entry = this.selectedEntry();
    if (!entry) return false;
    // Focus can run from a commit listener before this view's source fence.
    if (entry.sourceVersion !== snapshot.version) this.refresh(entry);
    if (!entry.view || entry.invalid) return false;
    const { view } = entry;
    const active = focusedElementOnPage(entry.host);
    if (!containsShadowAware(this.runtime.rootElement, active)) return false;
    if (!containsShadowAware(entry.host, active)) {
      if (
        !allowFocus ||
        (this.rootFocusHold === entry && active === this.runtime.rootElement)
      ) {
        return true;
      }
      if (!this.call(entry, 'focus', () => view.focus())) {
        return false;
      }
    }
    if (!holdsFocusIn(entry.host)) {
      return false;
    }
    this.focusChanged(entry, true);
    return !entry.invalid;
  }

  destroy() {
    this.rootFocusHold = null;
    this.releaseTabFocusListeners();
    for (const entry of [...this.entries.values()]) {
      this.remove(entry, { expectFocusHandOff: false });
    }
  }

  handOffFocusAfterUnmount(host: HTMLElement) {
    const document = host.ownerDocument;
    this.afterReactCommit('external-text-unmount-focus', () => {
      if (!this.runtime.connected) {
        this.reconcileBlurIfUnfocused();
        return;
      }
      const root = this.runtime.rootElement;
      if (!root?.isConnected) {
        this.reconcileBlurIfUnfocused();
        return;
      }
      const settled = focusedElementOnPage(root);
      if (
        !isInactiveFocus(document, root, settled) &&
        settled !== root &&
        !containsShadowAware(host, settled)
      ) {
        this.reconcileBlurIfUnfocused();
        return;
      }
      const owner = getEditorRuntimeOwner(this.runtime.editor);
      const targetRoot = readRuntimeSelection(owner)
        ? getEditorSelectionRoot(this.runtime.editor)
        : toInternalRoot(this.runtime.editor.read.view.root());
      const restored =
        this.runtime.resolveRootRuntime(targetRoot)?.focusTarget() ?? false;
      if (!restored) {
        this.reconcileBlurIfUnfocused();
      }
    });
  }

  private reportQueryError(cause: unknown) {
    reportEditorLifecycleError({
      cause,
      editor: this.runtime.editor,
      source: 'external-text',
      phase: 'offsetAt',
    });
  }

  private placeOutside(
    entry: Entry,
    binding: Binding,
    {
      direction,
      extend,
      x,
    }: Readonly<{
      direction: 'backward' | 'forward';
      extend?: boolean;
      x?: number;
    }>
  ) {
    const edge = this.runtime.editor.read((state) =>
      direction === 'backward'
        ? state.points.before(binding.path)
        : state.points.after(binding.path)
    );
    if (!edge) return false;
    const viewRoot = toInternalRoot(this.runtime.editor.read.view.root());
    const point =
      x === undefined
        ? edge
        : (resolveVerticalNavigationPoint({
            direction,
            fallbackPoint: edge,
            preferredX: x,
            targetEditor: this.runtime.editor,
            targetRoot: viewRoot,
            targetRuntime: this.runtime,
          }) ?? edge);
    const previous = this.runtime.editor.read.selection();
    const sameRootPrevious =
      previous && toInternalRoot(SelectionApi.root(previous)) === viewRoot
        ? previous
        : null;
    setShownSelectionAsView(this.runtime.editor, {
      anchor: extend && sameRootPrevious ? sameRootPrevious.anchor : point,
      focus: point,
    });
    if (x === undefined) this.runtime.clearVerticalGoal();
    else this.runtime.setVerticalGoalX(x, point);
    this.endComposition(entry);
    return true;
  }

  private focusModelSelection() {
    this.rootFocusHold = null;
    this.runtime.rootElement?.focus({ preventScroll: true });
    if (!this.focusSelection({ force: true })) {
      this.runtime.requestSelectionExportAfterDOMCommit();
    }
  }

  private yieldable(entry: Entry, event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      isNativeTextKey(event, this.runtime.isAppleHost) ||
      !entry.active ||
      entry.composing ||
      entry.inCallback ||
      entry.invalid ||
      !entry.view ||
      !entry.host.isConnected
    ) {
      return false;
    }
    let binding: Binding | null;
    try {
      binding = readExternalTextBinding(this.runtime.editor, entry.elementKey);
    } catch {
      return false;
    }
    if (
      !binding ||
      binding.textKey !== entry.textKey ||
      this.isReadOnly(binding) ||
      this.runtime.editor.read.view.isReadOnly()
    ) {
      return false;
    }
    const { selection } = binding.snapshot;
    return (
      RangeApi.isRange(selection) &&
      toInternalRoot(SelectionApi.root(selection)) ===
        toInternalRoot(this.runtime.editor.read.view.root()) &&
      PathApi.equals(selection.anchor.path, binding.textPath) &&
      PathApi.equals(selection.focus.path, binding.textPath)
    );
  }

  private deliverKey(entry: Entry, deliver: () => void) {
    const { host } = entry;
    const document = host.ownerDocument;
    const focused = holdsFocusIn(host);
    const blurEpochBefore = this.blurEpoch;
    deliver();
    if (!focused) return;
    if (this.blurEpoch !== blurEpochBefore && !holdsFocusIn(host)) return;
    const handlerMovedFocus = !holdsFocusIn(host);
    if (handlerMovedFocus && entry.active) return;
    const settle = () => {
      if (this.blurEpoch !== blurEpochBefore && !holdsFocusIn(host)) {
        this.reconcileBlurIfUnfocused();
        return;
      }
      if (!this.runtime.connected) return;
      const root = this.runtime.rootElement;
      if (!root?.isConnected) return;
      const settled = focusedElementOnPage(host.isConnected ? host : root);
      if (
        !isInactiveFocus(document, root, settled) &&
        !containsShadowAware(host, settled)
      ) {
        return;
      }
      try {
        const owner = getEditorRuntimeOwner(this.runtime.editor);
        const targetRoot = readRuntimeSelection(owner)
          ? getEditorSelectionRoot(this.runtime.editor)
          : toInternalRoot(this.runtime.editor.read.view.root());

        this.runtime.resolveRootRuntime(targetRoot)?.focusTarget();
      } catch (error) {
        reportEditorLifecycleError({
          cause: error,
          editor: this.runtime.editor,
          source: 'external-text',
          phase: 'focus',
        });
      }
    };
    this.afterReactCommit('external-text-yielded-key-focus', settle);
  }

  private afterReactCommit(label: string, task: () => void) {
    const { domPhaseScheduler } = this.runtime;
    domPhaseScheduler.schedule(
      'dom-write',
      `${label}-wait`,
      () => {
        domPhaseScheduler.schedule('dom-write', label, task, {
          timing: 'microtask',
        });
      },
      { timing: 'microtask' }
    );
  }

  private registerCoverage(entry: Entry, binding: Binding) {
    entry.disposeCoverage?.();
    entry.disposeCoverage = this.runtime.domCoverage.registerBoundary({
      anchor: { type: 'owner' },
      boundaryId: `external-text:${entry.elementKey}`,
      copyPolicy: 'model',
      coveredPathRanges: [
        { anchor: binding.textPath, focus: binding.textPath },
      ],
      coveredRuntimeRanges: [{ anchor: entry.textKey, focus: entry.textKey }],
      ownerNodeKey: entry.elementKey,
      ownerPath: binding.path,
      reason: 'external-text',
      selectionPolicy: 'model',
      state: 'intentionally-hidden',
      version: binding.snapshot.version,
    });
  }

  private readState(
    entry: Entry,
    binding: Binding
  ): ExternalTextState<unknown> {
    const { snapshot, text, textPath } = binding;
    entry.sourceVersion = snapshot.version;
    let selection: ExternalTextSelectionState | null = null;
    if (
      RangeApi.isRange(snapshot.selection) &&
      toInternalRoot(SelectionApi.root(snapshot.selection)) ===
        toInternalRoot(this.runtime.editor.read.view.root())
    ) {
      const range = snapshot.selection;
      const local: Range = {
        anchor: { path: textPath, offset: 0 },
        focus: { path: textPath, offset: text.text.length },
      };
      const intersection = RangeApi.intersection(range, local);
      if (intersection) {
        const [start, end] = RangeApi.edges(intersection);
        const backward = RangeApi.isBackward(range);
        const whollyInside =
          PathApi.equals(range.anchor.path, textPath) &&
          PathApi.equals(range.focus.path, textPath);
        selection = Object.freeze({
          anchor: backward ? end.offset : start.offset,
          focus: backward ? start.offset : end.offset,
          mode:
            whollyInside && this.focused === entry && holdsFocusIn(entry.host)
              ? 'native'
              : 'model',
        });
      }
    }
    const bucket = this.decorations?.getNodeSnapshot(binding.textKey) ?? EMPTY;
    return Object.freeze({
      config: entry.config,
      decorations: externalDecorations(bucket),
      readOnly: this.isReadOnly(binding),
      selection,
      text: text.text,
      version: entry.state?.version ?? 0,
    });
  }

  private refresh(entry: Entry, reset = false, force = false) {
    if (!entry.active) return;
    let binding: Binding | null;
    try {
      binding = readExternalTextBinding(this.runtime.editor, entry.elementKey);
    } catch {
      this.detach(entry);
      return;
    }
    if (!binding) {
      this.detach(entry);
      return;
    }
    const state = this.readState(entry, binding);
    this.deliver(
      entry,
      state,
      reset || entry.invalid || state.text !== entry.state.text ? null : EMPTY,
      force
    );
  }

  private deliver(
    entry: Entry,
    state: ExternalTextState<unknown>,
    changes: readonly ExternalTextChange[] | null,
    force = false
  ) {
    if (!entry.active || !entry.view) return false;
    const { view } = entry;
    const endedComposition = state.readOnly && entry.composing;
    const deliveredChanges = endedComposition ? null : changes;
    if (deliveredChanges === null || state.readOnly) this.endComposition(entry);
    const previous = entry.state;
    const authoredView = readAuthoredView(this.runtime.editor);
    if (
      !force &&
      authoredView === entry.authoredView &&
      deliveredChanges?.length === 0 &&
      state.text === previous.text &&
      state.config === previous.config &&
      state.readOnly === previous.readOnly &&
      state.decorations === previous.decorations &&
      sameSelection(state.selection, previous.selection)
    ) {
      return true;
    }
    if (deliveredChanges === null) this.counters.resets += 1;
    else this.counters.patches += deliveredChanges.length;
    this.counters.updates += 1;
    const next = Object.freeze({ ...state, version: previous.version + 1 });
    const { callbackFailureRevision } = entry;
    const accepted = this.call(entry, 'update', () =>
      view.update({ changes: deliveredChanges, state: next })
    );
    if (!accepted || !entry.active || entry.view !== view) return false;
    if (entry.callbackFailureRevision !== callbackFailureRevision) {
      if (entry.recoveringCallbackFailure) return false;
      entry.recoveringCallbackFailure = true;
      try {
        this.refresh(entry, true);
      } finally {
        entry.recoveringCallbackFailure = false;
      }
      return !entry.invalid;
    }
    if (entry.state !== previous) return true;
    this.counters.canonicalCodeUnits +=
      state.text.length - previous.text.length;
    entry.state = next;
    entry.authoredView = authoredView;
    entry.invalid = false;
    return true;
  }

  private call(
    entry: Entry,
    phase: 'mount' | 'update' | 'focus' | 'scrollIntoView' | 'destroy',
    fn: () => void
  ) {
    const previous = entry.inCallback;
    entry.inCallback = true;
    try {
      fn();
      return true;
    } catch (error) {
      entry.invalid = true;
      entry.callbackFailureRevision += 1;
      this.counters.callbackFailures += 1;
      reportEditorLifecycleError({
        cause: error,
        editor: this.runtime.editor,
        source: 'external-text',
        phase,
      });
      return false;
    } finally {
      entry.inCallback = previous;
    }
  }

  private detach(entry: Entry) {
    const { host } = entry;
    const hadFocus = entry.active && holdsFocusIn(host);
    this.detachedVersions.set(
      entry.elementKey,
      (this.detachedVersions.get(entry.elementKey) ?? 0) + 1
    );
    this.remove(entry, { expectFocusHandOff: hadFocus });
    if (hadFocus) {
      this.handOffFocusAfterUnmount(host);
    }
  }

  private remove(
    entry: Entry,
    {
      expectFocusHandOff = false,
    }: Readonly<{ expectFocusHandOff?: boolean }> = {}
  ) {
    if (!entry.active) return;
    const wasFocused = this.focused === entry;
    entry.active = false;
    this.entries.delete(entry.elementKey);
    if (this.byText.get(entry.textKey) === entry) {
      this.byText.delete(entry.textKey);
    }
    this.counters.canonicalCodeUnits -= entry.state.text.length;
    this.counters.destroyedViews += 1;
    if (wasFocused) this.focused = null;
    if (this.rootFocusHold === entry) this.rootFocusHold = null;
    this.endComposition(entry);
    if (entry.disposeHost) this.call(entry, 'destroy', entry.disposeHost);
    if (entry.disposeCoverage) {
      this.call(entry, 'destroy', entry.disposeCoverage);
    }
    entry.disposeHost = null;
    entry.disposeCoverage = null;
    const { view } = entry;
    if (view) this.call(entry, 'destroy', () => view.destroy());
    entry.view = null;
    if (this.entries.size === 0) {
      this.releaseTabFocusListeners();
    }
    if (wasFocused && !expectFocusHandOff) {
      this.reconcileBlurIfUnfocused();
    }
  }

  private isOwnEditingTarget(target: EventTarget | null) {
    const root = this.runtime.rootElement;
    if (!root || !isDOMNode(target) || !target.isConnected) return false;
    if (target === root) return true;
    const external = findExternalTextSurface(target);
    if (external) {
      return external.ownerRoot === root;
    }
    if (isDOMElement(target) && target.shadowRoot !== null) {
      return false;
    }
    return classifyEditableTarget(root, target).kind === 'editor';
  }

  private reconcileBlurIfUnfocused() {
    if (this.focused !== null) return;
    const root = this.runtime.rootElement;
    const active = root ? focusedElementOnPage(root) : null;
    if (!this.isOwnEditingTarget(active)) {
      setEditorFocused(this.runtime.editor, false);
    }
  }

  private focusChanged(
    entry: Entry,
    focused: boolean,
    relatedTarget: EventTarget | null = null
  ) {
    if (!entry.active) return;
    if (focused) {
      this.rootFocusHold = null;
    } else if (
      isDOMNode(relatedTarget) &&
      relatedTarget.isConnected &&
      containsShadowAware(entry.host, relatedTarget)
    ) {
      return;
    } else {
      this.blurEpoch += 1;
    }
    const previous = this.focused;
    this.focused = focused
      ? entry
      : this.focused === entry
        ? null
        : this.focused;
    if (previous === this.focused) {
      this.refresh(entry);
      return;
    }
    this.runtime.cancelSelectionChangeHandlers();
    if (focused || !this.isOwnEditingTarget(relatedTarget)) {
      setEditorFocused(this.runtime.editor, this.focused !== null);
    }
    if (previous && previous !== this.focused) this.refresh(previous);
    this.refresh(entry);
  }

  private endComposition(entry: Entry) {
    if (!entry.composing) return;
    entry.composing = false;
    entry.compositionStarted = false;
    entry.nativeHistoryComposition = undefined;
    entry.historyBoundary = true;
    this.runtime.setComposing(false);
  }

  private stale(entry: Entry) {
    this.counters.staleWrites += 1;
    if (entry.active && !entry.inCallback) this.refresh(entry, true);
  }

  private check(
    entry: Entry,
    version: number,
    readOnlyPolicy: 'allow' | 'refresh' | 'reset'
  ) {
    if (OWNERS_IN_OFFSET_AT.has(getEditorRuntimeOwner(this.runtime.editor))) {
      this.counters.staleWrites += 1;
      return false;
    }
    if (
      !entry.active ||
      entry.inCallback ||
      !entry.view ||
      !entry.host.isConnected ||
      !containsShadowAware(this.runtime.rootElement, entry.host)
    ) {
      this.stale(entry);
      return false;
    }
    let binding: Binding | null;
    try {
      binding = readExternalTextBinding(this.runtime.editor, entry.elementKey);
    } catch {
      this.detach(entry);
      this.stale(entry);
      return false;
    }
    if (
      !binding ||
      binding.textKey !== entry.textKey ||
      binding.text.text !== entry.state.text ||
      readAuthoredView(this.runtime.editor) !== entry.authoredView ||
      entry.invalid ||
      version !== entry.state.version
    ) {
      this.stale(entry);
      return false;
    }
    if (readOnlyPolicy !== 'allow' && this.isReadOnly(binding)) {
      if (readOnlyPolicy === 'reset') {
        this.refresh(entry, true);
      } else if (!entry.state.readOnly) {
        this.refresh(entry);
      }
      return false;
    }
    if (
      readOnlyPolicy !== 'allow' &&
      openInputTarget(this.runtime.editor) === 'sealed'
    ) {
      this.stale(entry);
      return false;
    }
    return true;
  }

  private isReadOnly(binding: Binding) {
    return (
      this.runtime.readOnly ||
      binding.readOnly ||
      isAuthoredPreview(this.runtime.editor)
    );
  }

  private actions(entry: Entry): ExternalTextActions {
    return {
      composition: (phase) => {
        if (
          OWNERS_IN_OFFSET_AT.has(getEditorRuntimeOwner(this.runtime.editor))
        ) {
          return;
        }
        if (phase === 'end') {
          this.endComposition(entry);
          return;
        }
        if (
          phase !== 'start' ||
          !this.check(entry, entry.state.version, 'reset')
        ) {
          return;
        }
        entry.composing = true;
        entry.compositionStarted = true;
        entry.nativeHistoryComposition = createNativeGroupingId();
        this.runtime.setComposing(true);
      },
      dispatch: (input) => {
        if (!this.check(entry, input.baseVersion, 'reset')) return;
        if (input.intent === 'composition' && !entry.composing) {
          this.stale(entry);
          return;
        }
        const normalized = Array.isArray(input.changes)
          ? normalizeChanges(input.changes, entry.state.text.length)
          : null;
        if (
          !normalized ||
          !validSelection(input.selection, normalized.length) ||
          !['composition', 'cut', 'drop', 'input', 'paste'].includes(
            input.intent
          )
        ) {
          this.stale(entry);
          return;
        }
        const binding = readExternalTextBinding(
          this.runtime.editor,
          entry.elementKey
        );
        if (!binding) {
          this.stale(entry);
          return;
        }
        const document = DocumentIndex.fromValue(binding.snapshot.children);
        const start = document.positionAt({
          path: binding.textPath,
          offset: 0,
        });
        const root = toInternalRoot(
          this.runtime.editor.read((state) => state.view.root())
        );
        const change = createInternalDocumentChange(
          new Map([
            [
              root,
              RootChange.create(
                document,
                normalized.changes.map((patch) => ({
                  from: start + patch.from,
                  to: start + patch.to,
                  insert: PreparedTokenSlice.text(patch.insert),
                }))
              ),
            ],
          ])
        );
        const origin = {
          changes: normalized.changes,
          selection: { ...input.selection },
        };
        const { composing } = entry;
        entry.origin = origin;
        let landed: true | undefined;
        try {
          landed = this.runtime.editor.update(
            {
              tags: [
                input.intent,
                ...(['composition', 'input'].includes(input.intent)
                  ? getNativeTextInputUpdateTags()
                  : []),
                ...(entry.compositionStarted ? ['composition-start'] : []),
                ...(['paste', 'cut', 'drop'].includes(input.intent)
                  ? ['history-isolate']
                  : entry.historyBoundary
                    ? ['history-push']
                    : []),
              ],
            },
            (tx) => {
              if (['composition', 'input'].includes(input.intent)) {
                tx.annotations.set(nativeGroupingInput, {
                  origin: entry.nativeHistoryOrigin,
                  ...(input.intent === 'composition' &&
                  entry.nativeHistoryComposition !== undefined
                    ? { composition: entry.nativeHistoryComposition }
                    : {}),
                });
              }
              if (normalized.changes.length > 0) tx.changes.apply(change);
              tx.selection.set({
                anchor: {
                  path: binding.textPath,
                  offset: input.selection.anchor,
                },
                focus: {
                  path: binding.textPath,
                  offset: input.selection.focus,
                },
              });
              return true;
            }
          );
          if (landed) {
            entry.compositionStarted = false;
            if (!composing || entry.composing) entry.historyBoundary = false;
          }
        } catch (error) {
          this.refresh(entry, true);
          throw error;
        } finally {
          entry.origin = null;
        }
        if (!landed) this.stale(entry);
      },
      select: ({ baseVersion, selection }) => {
        if (!this.check(entry, baseVersion, 'allow')) return;
        if (!validSelection(selection, entry.state.text.length)) {
          this.stale(entry);
          return;
        }
        const binding = readExternalTextBinding(
          this.runtime.editor,
          entry.elementKey
        );
        if (!binding) {
          this.stale(entry);
          return;
        }
        setShownSelectionAsView(this.runtime.editor, {
          anchor: { path: binding.textPath, offset: selection.anchor },
          focus: { path: binding.textPath, offset: selection.focus },
        });
      },
      history: (direction) => {
        if (
          !['redo', 'undo'].includes(direction) ||
          !this.check(entry, entry.state.version, 'refresh')
        ) {
          return false;
        }
        const focused = holdsFocusIn(entry.host);
        this.endComposition(entry);
        this.runtime.dispatchHistory(
          direction,
          focused ? 'restore-root' : 'none',
          undefined,
          'check',
          'control'
        );

        return true;
      },
      navigateOut: ({ baseVersion, direction, extend, x }) => {
        if (!this.check(entry, baseVersion, 'allow')) return;
        if (
          !['backward', 'forward'].includes(direction) ||
          (x !== undefined && !Number.isFinite(x))
        ) {
          this.stale(entry);
          return;
        }
        const binding = readExternalTextBinding(
          this.runtime.editor,
          entry.elementKey
        );
        if (!binding) {
          this.stale(entry);
          return;
        }
        if (this.placeOutside(entry, binding, { direction, extend, x })) {
          this.focusModelSelection();
        }
      },
      deleteOut: ({ baseVersion, direction }) => {
        if (!this.check(entry, baseVersion, 'reset')) return;
        if (!['backward', 'forward'].includes(direction)) {
          this.stale(entry);
          return;
        }
        const binding = readExternalTextBinding(
          this.runtime.editor,
          entry.elementKey
        );
        if (!binding) {
          this.stale(entry);
          return;
        }
        const viewRoot = toInternalRoot(this.runtime.editor.read.view.root());
        const expectedOffset =
          direction === 'backward' ? 0 : binding.text.text.length;
        const selection = this.runtime.editor.read.selection();
        if (
          !selection ||
          !RangeApi.isRange(selection) ||
          !RangeApi.isCollapsed(selection) ||
          toInternalRoot(SelectionApi.root(selection)) !== viewRoot ||
          !PathApi.equals(selection.focus.path, binding.textPath) ||
          selection.focus.offset !== expectedOffset
        ) {
          this.stale(entry);
          return;
        }
        const focused = holdsFocusIn(entry.host);
        this.endComposition(entry);
        const handled = dispatchCommand(
          this.runtime.editor,
          editorCommands.delete,
          {
            direction,
            unit: 'character',
          }
        );
        if (!handled) {
          this.stale(entry);
          return;
        }
        if (focused) this.focusModelSelection();
      },
      yieldKey: (event) => {
        if (event && typeof event === 'object') YIELDED_KEYS.set(event, entry);
      },
    };
  }
}
