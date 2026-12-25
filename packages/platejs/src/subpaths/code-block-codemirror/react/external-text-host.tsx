import React, {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {
  AuthoredPolicyPort,
  type Commit,
  type Descendant,
  DOMHostPort,
  type Editor,
  type ElementNode,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathEquals,
  type Point,
  type Step,
  subscribeEditorViewState,
  type TextNode,
  breakInsert,
  nodeGet,
  nodesPath,
  textDelete,
  textDeleteAt,
  textInsertAt,
  blockAt,
  blockCount,
  nodeKey,
  selectionGet,
  nodesInsert,
  nodesReplaceChildren,
  textDeleteBackward,
  textDeleteForward,
} from '../../../core';
import { asObject, asString, isObj } from '../../../core/plugin-utils';
import { isComposingKeyEvent, type MountedEditorHandle } from '../../../dom';
import {
  comparePoints,
  isCollapsedSelection,
  orderedSelectionPoints,
} from '../../../dom/input-helpers';
import { fromDOMPoint } from '../../../dom/input/controller';
import { getActiveElement, usesAppleDOMHotkeys } from '../../../dom/platform';
import { caretPointFromCoords } from '../../../dom/pointer';
import {
  computeTextDiff,
  getContentContainer,
  resolveLeafTextNode,
} from '../../../dom/reconciler';
import {
  getBlockFirstPoint,
  getBlockLastPoint,
  getRootFirstPoint,
  getRootLastPoint,
} from '../../../dom/roots/normalize';
import {
  readDOMSelectionRange,
  writeDOMSelectionPoints,
} from '../../../dom/selection-writes';
import type { ForeignSurfaceRegistry } from '../../../dom/types';
import {
  LazyExternalTextBridgeContext,
  linkWidgetContentDOM,
  normalizeRoot,
} from '../../../react/plate-view-shared';

export type ExternalTextChange = Readonly<{
  from: number;
  insert: string;
  to: number;
}>;
export type ExternalTextSelection = Readonly<{ anchor: number; focus: number }>;
export type ExternalTextSelectionState = ExternalTextSelection &
  Readonly<{ mode: 'model' | 'native' }>;
export type ExternalTextDecoration = Readonly<{
  attributes?: Readonly<Record<string, unknown>>;
  end: number;
  key?: string;
  start: number;
  [key: string]: unknown;
}>;
export type ExternalTextState<TConfig = undefined> = Readonly<{
  config: TConfig;
  decorations: readonly ExternalTextDecoration[];
  readOnly: boolean;
  selection: ExternalTextSelectionState | null;
  text: string;
  version: number;
}>;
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
type ExternalTextView<TConfig = undefined> = Readonly<{
  destroy: () => void;
  focus: () => void;
  offsetAt?: (input: { edge: 'end' | 'start'; x: number }) => number | null;
  scrollIntoView?: (selection: ExternalTextSelection) => DOMRect | null | void;
  update: (input: {
    changes: readonly ExternalTextChange[] | null;
    state: ExternalTextState<TConfig>;
  }) => void;
}>;
export type ExternalTextAdapter<TConfig = undefined> = Readonly<{
  mount: (context: {
    actions: ExternalTextActions;
    host: HTMLElement;
    state: ExternalTextState<TConfig>;
  }) => ExternalTextView<TConfig>;
}>;

interface ExternalTextMetrics {
  readonly callbackFailures: number;
  readonly canonicalCodeUnits: number;
  readonly decorationUpdates: number;
  readonly destroyedViews: number;
  readonly mountedViews: number;
  readonly patches: number;
  readonly projectedInsertedCodeUnits: number;
  readonly resets: number;
  readonly staleWrites: number;
  readonly updates: number;
  readonly validationVisits: number;
  readonly viewCount: number;
  readonly visitedChangeSections: number;
  readonly visitedEntries: number;
  readonly visitedNodeKeys: number;
}

type AuthoredPortExtended = {
  readonly getMode?: () => 'editing' | 'suggesting';
  readonly getSuggestions?: () => ReadonlyArray<{
    readonly path?: Path;
    readonly root?: string;
  }>;
  readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
};
type ExternalTextBinding = Readonly<{
  path: Path;
  readOnly: boolean;
  text: TextNode;
  textKey: NodeKey;
  textPath: Path;
}>;
type ExternalTextRegistration<TConfig> = {
  destroy: (expectFocusHandOff?: boolean) => void;
  update: (nextConfig: TConfig, nextAriaLabel?: string) => void;
};
type Entry = {
  active: boolean;
  ariaLabel: string | null;
  authoredSig: string;
  callbackFailureRevision: number;
  comp: {
    baseSel: ExternalTextSelection;
    baseText: string;
    dirty: boolean;
  } | null;
  config: unknown;
  disposeForeign: (() => void) | null;
  disposeHostListeners: (() => void) | null;
  elementKey: NodeKey;
  historyBoundary: boolean;
  host: HTMLElement;
  inCallback: boolean;
  invalid: boolean;
  origin: {
    changes: readonly ExternalTextChange[];
    selection: ExternalTextSelection;
  } | null;
  recoveringCallbackFailure: boolean;
  state: ExternalTextState<unknown>;
  suppressCoalesce: boolean;
  textKey: NodeKey;
  view: ExternalTextView<unknown> | null;
};
type HeldHiddenSelection = {
  exportedDomNode: Node;
  exportedDomOffset: number;
  hiddenEnd: 'anchor' | 'focus';
  modelSelection: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly kind: 'text';
    readonly root?: string;
  };
};

const EMPTY_DECORATIONS: readonly ExternalTextDecoration[] =
  /*#__PURE__*/
  Object.freeze([]);
const EMPTY_CHANGES: readonly ExternalTextChange[] =
  /*#__PURE__*/
  Object.freeze([]);
const NATIVE_KEYS =
  /*#__PURE__*/
  new Set(
    'ArrowDown ArrowLeft ArrowRight ArrowUp Backspace Copy Cut Dead Delete End Home Insert PageDown PageUp Paste Process Redo Tab Undo Unidentified'.split(
      ' '
    )
  );
const MODIFIER_KEYS =
  /*#__PURE__*/
  new Set(
    'Alt AltGraph CapsLock Control Fn FnLock Hyper Meta NumLock OS ScrollLock Shift Super Symbol SymbolLock'.split(
      ' '
    )
  );
const COMMAND_KEYS =
  /*#__PURE__*/
  new Set(['a', 'c', 'v', 'x', 'y', 'z']);
const COMMAND_CODES =
  /*#__PURE__*/
  new Set(['KeyA', 'KeyC', 'KeyV', 'KeyX', 'KeyY', 'KeyZ']);
const HOST_STOP_EVENTS =
  /*#__PURE__*/
  'beforeinput input dragover dragstart dragend compositionstart compositionupdate compositionend'.split(
    ' '
  );
const DISPATCH_INTENTS =
  /*#__PURE__*/
  new Set(['composition', 'cut', 'drop', 'input', 'paste']);
const NAMED_KEY = /^[A-Z][\dA-Za-z]+$/;
const YIELDED_KEYS =
  /*#__PURE__*/
  new WeakMap<KeyboardEvent, Entry>();
const EDITORS_IN_OFFSET_AT =
  /*#__PURE__*/
  new WeakSet<object>();

const consume = (ev: Event, immediate = true) => {
  // native-override: external-text runtime owns cross-boundary keyboard, input, and yielded key events
  ev.preventDefault();
  if (immediate) ev.stopImmediatePropagation();
};

const isExternalTarget = (t: EventTarget | null) =>
  t instanceof Element &&
  Boolean(t.closest('[data-foreign-surface="external-text"]'));

const atExportedCaret = (s: Selection, h: HeldHiddenSelection) =>
  s.anchorNode === h.exportedDomNode &&
  s.anchorOffset === h.exportedDomOffset &&
  s.focusNode === h.exportedDomNode &&
  s.focusOffset === h.exportedDomOffset;

const focusedElementOnPage = (node: Node | null) =>
  getActiveElement(
    node?.ownerDocument ?? (typeof document !== 'undefined' ? document : null)
  );

const containsShadowAware = (container: Node, node: Node | null): boolean => {
  for (let t = node; t;) {
    if (container.contains(t)) return true;
    const rn = t.getRootNode();
    if (!(rn instanceof ShadowRoot)) break;
    t = rn.host;
  }
  return false;
};

const holdsFocusIn = (host: HTMLElement) =>
  containsShadowAware(host, focusedElementOnPage(host));

const isInactiveFocus = (doc: Document, el: Element | null) =>
  !el || el === doc.body || el === doc.documentElement;

const isNativeTextKey = (ev: KeyboardEvent, appleHost: boolean): boolean => {
  const { code, ctrlKey, key, metaKey } = ev;
  if (isComposingKeyEvent(ev)) return true;
  if (typeof key !== 'string') return false;
  if (MODIFIER_KEYS.has(key) || NATIVE_KEYS.has(key)) return true;
  if (
    appleHost &&
    ctrlKey &&
    !metaKey &&
    (/^Key[A-Z]$/.test(code) || code === 'Quote' || key === 'Enter')
  ) {
    return true;
  }
  const cmd = ctrlKey || metaKey;
  if (key === 'Enter') return !cmd;
  if (NAMED_KEY.test(key)) return false;
  if (!cmd || (!metaKey && ev.getModifierState?.('AltGraph'))) return true;
  return /^[a-z]$/i.test(key)
    ? COMMAND_KEYS.has(key.toLowerCase())
    : COMMAND_CODES.has(code);
};

const sameRec = (
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (k) =>
        Object.hasOwn(b, k) &&
        (a[k] === b[k] ||
          (isObj(a[k]) &&
            isObj(b[k]) &&
            !Array.isArray(a[k]) &&
            !Array.isArray(b[k]) &&
            sameRec(a[k], b[k])))
    )
  );
};

const sameDecorations = (
  a: readonly ExternalTextDecoration[],
  b: readonly ExternalTextDecoration[]
) =>
  a === b ||
  (a.length === b.length &&
    a.every(
      (x, i) =>
        x === b[i] ||
        (x.key === b[i].key &&
          x.start === b[i].start &&
          x.end === b[i].end &&
          sameRec(x.attributes, b[i].attributes))
    ));

const sameSelection = (
  a: ExternalTextSelectionState | null,
  b: ExternalTextSelectionState | null
) =>
  a === b ||
  Boolean(
    a && b && a.anchor === b.anchor && a.focus === b.focus && a.mode === b.mode
  );

const validSelection = (sel: ExternalTextSelection, len: number) =>
  Boolean(
    sel &&
    Number.isSafeInteger(sel.anchor) &&
    Number.isSafeInteger(sel.focus) &&
    sel.anchor >= 0 &&
    sel.anchor <= len &&
    sel.focus >= 0 &&
    sel.focus <= len
  );

function normalizeChanges(
  changes: readonly ExternalTextChange[],
  length: number
) {
  const result: ExternalTextChange[] = [];
  let prevTo = 0;
  let afterLen = length;
  for (const ch of changes) {
    if (
      !ch ||
      !Number.isSafeInteger(ch.from) ||
      !Number.isSafeInteger(ch.to) ||
      ch.from < prevTo ||
      ch.to < ch.from ||
      ch.to > length ||
      typeof ch.insert !== 'string'
    ) {
      return null;
    }
    prevTo = ch.to;
    afterLen += ch.insert.length - (ch.to - ch.from);
    if (ch.from === ch.to && !ch.insert.length) continue;
    const prev = result.at(-1);
    if (prev?.to === ch.from) {
      result[result.length - 1] = {
        from: prev.from,
        insert: prev.insert + ch.insert,
        to: ch.to,
      };
    } else {
      result.push({ from: ch.from, insert: ch.insert, to: ch.to });
    }
  }
  return { changes: result, length: afterLen };
}

function applyChangesToString(
  text: string,
  changes: readonly ExternalTextChange[]
) {
  if (!changes.length) return text;
  let out = '';
  let cursor = 0;
  for (const ch of changes) {
    out += text.slice(cursor, ch.from) + ch.insert;
    cursor = ch.to;
  }
  return out + text.slice(cursor);
}

const computeMinimalPatch = (
  before: string,
  after: string
): readonly ExternalTextChange[] => {
  if (before === after) return EMPTY_CHANGES;
  const { insert, prefix, remLen } = computeTextDiff(before, after);
  return [{ from: prefix, insert, to: prefix + remLen }];
};

function reportExternalTextError(cause: unknown): void {
  try {
    const rf = (globalThis as { reportError?: (e: unknown) => void })
      .reportError;
    if (typeof rf === 'function') {
      rf(cause);
      return;
    }
  } catch {
    // fall through
  }
  globalThis.console?.error(cause);
}

const getAuthoredPort = (editor: Editor): AuthoredPortExtended | undefined =>
  editor.getPort(AuthoredPolicyPort);

const getAuthoredSig = (editor: Editor) => {
  const port = getAuthoredPort(editor);
  return port
    ? `${port.getViewMode?.() ?? 'raw'}:${port.getMode?.() ?? 'editing'}`
    : '';
};

const isAuthoredPreview = (editor: Editor) => {
  const vm = getAuthoredPort(editor)?.getViewMode?.();
  return vm === 'accepted' || vm === 'proposed';
};

const nodeHasAuthoredMarks = (n: Descendant) =>
  (Array.isArray(n.authored) ? n.authored.length > 0 : isObj(n.authored)) ||
  n.suggestion === true ||
  Object.keys(n).some((k) => k.startsWith('suggestion_') && n[k]);

function isElementEligibleForExternalText(
  editor: Editor,
  element: ElementNode,
  path: Path,
  normRoot: string | undefined
) {
  const [leaf] = element.children;
  if (element.children.length !== 1 || !isTextNode(leaf)) return false;
  const port = getAuthoredPort(editor);
  if (!port || (port.getViewMode?.() ?? 'raw') !== 'raw') return true;
  if (
    port.getMode?.() === 'suggesting' ||
    nodeHasAuthoredMarks(element) ||
    nodeHasAuthoredMarks(leaf)
  ) {
    return false;
  }
  const suggestions = port.getSuggestions?.();
  return (
    !Array.isArray(suggestions) ||
    !suggestions.some(
      (s) =>
        s?.path &&
        normalizeRoot(s.root) === normRoot &&
        s.path.length >= path.length &&
        path.every((seg, i) => s.path[i] === seg)
    )
  );
}

const moveLineOffsetInText = (text: string, offset: number, up: boolean) => {
  const clamped = Math.max(0, Math.min(text.length, offset));
  const curStart = text.lastIndexOf('\n', clamped - 1) + 1;
  const col = clamped - curStart;
  if (up) {
    if (!curStart) return null;
    const prevEnd = curStart - 1;
    return Math.min(prevEnd, text.lastIndexOf('\n', prevEnd - 1) + 1 + col);
  }
  const curEnd = text.indexOf('\n', clamped);
  if (curEnd === -1) return null;
  const nextStart = curEnd + 1;
  const nextEnd = text.indexOf('\n', nextStart);
  return Math.min(nextEnd === -1 ? text.length : nextEnd, nextStart + col);
};

function patchesFromSteps(
  steps: readonly Step[],
  before: string,
  after: string,
  path: Path,
  root?: string
): readonly ExternalTextChange[] {
  let patch: ExternalTextChange | undefined;
  for (const s of steps) {
    if (
      s.kind !== 'spliceText' ||
      normalizeRoot(s.root) !== root ||
      !pathEquals(s.path, path)
    ) {
      continue;
    }
    if (patch) return computeMinimalPatch(before, after);
    patch = {
      from: s.offset,
      insert: s.insert,
      to: s.offset + s.removed.length,
    };
  }
  return patch &&
    patch.from >= 0 &&
    patch.to <= before.length &&
    applyChangesToString(before, [patch]) === after
    ? [patch]
    : computeMinimalPatch(before, after);
}

class ExternalTextRuntime {
  private readonly editor: Editor;
  private readonly normRoot: string | undefined;
  private readonly entries = new Map<NodeKey, Entry>();
  private readonly byText = new Map<NodeKey, Entry>();
  private readonly detachedVersions = new Map<NodeKey, number>();
  private readonly appleHost = usesAppleDOMHotkeys();

  private rootElement: HTMLElement | null = null;
  private foreignSurfaces: ForeignSurfaceRegistry | null = null;
  private mountedHandle: MountedEditorHandle | null = null;
  private readOnly = false;
  private decorationsByLeafPath: ReadonlyMap<
    string,
    readonly ExternalTextDecoration[]
  > = new Map();
  private runtimeDecorationReader:
    | ((leaf: TextNode, path: Path) => readonly ExternalTextDecoration[])
    | null = null;

  private focused: Entry | null = null;
  private lastDetachedFocusedHost: HTMLElement | null = null;
  private lastHandedOffFocusedHost: HTMLElement | null = null;
  private lastHandedOffBlurEpoch = -1;
  private blurEpoch = 0;
  private focusRestoreRafId: number | null = null;
  private focusRestoreWin: Window | null = null;
  private rootFocusHold: Entry | null = null;
  private pendingTabEvent: KeyboardEvent | null = null;
  private tabFocusTimer: ReturnType<typeof setTimeout> | null = null;
  private disposeRootListeners: (() => void) | null = null;

  private heldHiddenSelection: HeldHiddenSelection | null = null;
  private pendingShiftTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingImeHeldSelection:
    | HeldHiddenSelection['modelSelection']
    | null = null;
  private suppressLocalSelectionChange = false;
  private pointerDownOutsideExternal = false;

  private readonly counters = {
    callbackFailures: 0,
    canonicalCodeUnits: 0,
    decorationUpdates: 0,
    destroyedViews: 0,
    mountedViews: 0,
    patches: 0,
    resets: 0,
    staleWrites: 0,
    updates: 0,
    visitedEntries: 0,
  };

  constructor(editor: Editor, root: string | undefined) {
    this.editor = editor;
    this.normRoot = normalizeRoot(root);
  }

  attach(el: HTMLElement, foreignSurfaces: ForeignSurfaceRegistry): () => void {
    this.disposeRootListeners?.();
    this.disposeRootListeners = null;
    this.rootElement = el;
    this.foreignSurfaces = foreignSurfaces;
    EXTERNAL_TEXT_RUNTIMES.set(el, this);
    const doc = el.ownerDocument;
    const ac = new AbortController();
    const cap = { capture: true, signal: ac.signal };
    const clearTab = () => this.clearTabPending();
    const on = (
      target: EventTarget,
      type: string,
      fn: (ev: any) => void,
      capture = true
    ) =>
      target.addEventListener(type, fn, capture ? cap : { signal: ac.signal });

    on(doc, 'keydown', (ev: KeyboardEvent) => {
      if (ev.key !== 'Tab' || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      clearTab();
      this.pendingTabEvent = ev;
      this.tabFocusTimer = setTimeout(clearTab, 0);
    });
    for (const t of ['keyup', 'pointerdown']) on(doc, t, clearTab);
    for (const entry of this.entries.values()) {
      this.syncEntryForeignSurface(entry);
    }

    on(el, 'focus', () => this.updateTabFocusHold(), false);
    on(
      el,
      'blur',
      () => {
        this.rootFocusHold = null;
      },
      false
    );
    on(el, 'pointerdown', ({ target }: PointerEvent) => {
      if (isExternalTarget(target)) {
        this.pointerDownOutsideExternal = false;
        return;
      }
      this.pointerDownOutsideExternal = true;
      this.lastDetachedFocusedHost = null;
      this.lastHandedOffFocusedHost = null;
      if (!this.focused) return;
      const active = focusedElementOnPage(el);
      if (
        active instanceof HTMLElement &&
        active !== el &&
        containsShadowAware(this.focused.host, active)
      ) {
        active.blur();
        if (
          !(
            target instanceof Element &&
            target.closest('[data-foreign-surface]')
          )
        ) {
          el.focus({ preventScroll: true });
        }
      }
      this.focused = null;
      this.rootFocusHold = null;
    });

    const onPointerEnd = () => {
      this.pointerDownOutsideExternal = false;
    };
    on(el, 'keydown', (ev: KeyboardEvent) => this.handleEditableKeyDown(ev));
    on(el, 'beforeinput', (ev: InputEvent) =>
      this.handleEditableBeforeInput(ev)
    );
    on(el, 'compositionstart', (ev: CompositionEvent) =>
      this.handleEditableComposition(ev, true)
    );
    on(el, 'compositionend', (ev: CompositionEvent) =>
      this.handleEditableComposition(ev, false)
    );
    on(doc, 'selectionchange', (ev: Event) =>
      this.handleDocumentSelectionChange(ev)
    );
    for (const t of ['pointerup', 'pointercancel']) on(doc, t, onPointerEnd);

    const sym = Symbol.for('platejs.vnext.getExternalTextMetrics');
    const host = el as unknown as Record<symbol, unknown>;
    const prev = host[sym];
    host[sym] = () => this.metrics();
    this.disposeRootListeners = () => {
      if (prev === undefined) delete host[sym];
      else host[sym] = prev;
      if (EXTERNAL_TEXT_RUNTIMES.get(el) === this) {
        EXTERNAL_TEXT_RUNTIMES.delete(el);
      }
      this.pointerDownOutsideExternal = false;
      ac.abort();
      clearTab();
    };
    return () => this.destroy();
  }

  setHandle(handle: MountedEditorHandle | null): void {
    this.mountedHandle = handle;
  }

  hasEntryAtLeafPath(path: Path): boolean {
    return this.entryAtTextPath(path) !== null;
  }

  scrollIntoView(path: Path, selection: ExternalTextSelection): DOMRect | null {
    let entry = this.entryAtTextPath(path);
    if (!entry && path.length) {
      const k = this.keyAt(nodeGet(this.editor, path, this.normRoot), path);
      entry =
        this.activeEntry(k !== null ? this.entries.get(k) : undefined) ??
        this.findEntryAtBlockIndex(path[0]);
    }
    if (!entry?.view) return null;
    const { view } = entry;
    if (!view.scrollIntoView) {
      entry.host.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      return entry.host.getBoundingClientRect?.() ?? null;
    }
    let result: DOMRect | null = null;
    this.call(entry, () => {
      const raw = view.scrollIntoView?.(selection);
      if (raw) result = raw;
    });
    return result;
  }

  flush(): void {
    this.mountedHandle?.flush?.();
  }

  hasEntry(elementKey: NodeKey): boolean {
    return Boolean(this.entries.get(elementKey)?.active);
  }

  detachedVersion(elementKey: NodeKey): number {
    return this.detachedVersions.get(elementKey) ?? 0;
  }

  metrics(): ExternalTextMetrics {
    return {
      ...this.counters,
      projectedInsertedCodeUnits: 0,
      validationVisits: 0,
      viewCount: this.entries.size,
      visitedChangeSections: 0,
      visitedNodeKeys: 0,
    };
  }

  setReadOnly(nextReadOnly: boolean): void {
    if (this.readOnly === nextReadOnly) return;
    this.readOnly = nextReadOnly;
    this.refreshAll();
  }

  setRuntimeDecorationReader(
    reader:
      | ((leaf: TextNode, path: Path) => readonly ExternalTextDecoration[])
      | null
  ): void {
    this.runtimeDecorationReader = reader;
    this.refreshDecorations();
  }

  refreshDecorations(): void {
    for (const entry of this.entries.values()) {
      const binding = this.readBinding(entry.elementKey);
      if (!binding) continue;
      const decorations = this.readEntryDecorations(
        binding.text,
        binding.textPath
      );
      if (sameDecorations(decorations, entry.state.decorations)) continue;
      this.counters.decorationUpdates += 1;
      const state = this.readState(entry, binding, decorations);
      this.deliver(
        entry,
        state,
        entry.invalid || state.text !== entry.state.text ? null : EMPTY_CHANGES
      );
    }
  }

  setDecorations(
    nextMap: ReadonlyMap<string, readonly ExternalTextDecoration[]>
  ): void {
    this.decorationsByLeafPath = nextMap;
    this.refreshDecorations();
  }

  refreshAll(): void {
    for (const entry of [...this.entries.values()]) this.refresh(entry);
  }

  register<TConfig>({
    adapter,
    ariaLabel,
    config,
    elementKey,
    host,
  }: {
    adapter: ExternalTextAdapter<TConfig>;
    ariaLabel: string;
    config: TConfig;
    elementKey: NodeKey;
    host: HTMLElement;
  }): ExternalTextRegistration<TConfig> {
    const binding = this.readBinding(elementKey);
    if (!binding) {
      throw new Error('externalText cannot mount a detached element.');
    }
    if (this.entries.has(elementKey)) {
      throw new Error(
        'Each Editable permits only one external text projection per element.'
      );
    }
    const entry: Entry = {
      active: true,
      ariaLabel,
      authoredSig: getAuthoredSig(this.editor),
      callbackFailureRevision: 0,
      comp: null,
      config,
      disposeForeign: null,
      disposeHostListeners: null,
      elementKey,
      historyBoundary: false,
      host,
      inCallback: false,
      invalid: false,
      origin: null,
      recoveringCallbackFailure: false,
      state: null as unknown as ExternalTextState<unknown>,
      suppressCoalesce: false,
      textKey: binding.textKey,
      view: null,
    };
    entry.state = this.readState(entry, binding);
    this.entries.set(elementKey, entry);
    this.byText.set(entry.textKey, entry);
    this.counters.mountedViews += 1;
    this.counters.canonicalCodeUnits += entry.state.text.length;
    this.syncEntryForeignSurface(entry);
    this.attachHostListeners(entry);

    this.call(entry, () => {
      const view = (adapter as ExternalTextAdapter<unknown>).mount({
        actions: this.createActions(entry),
        host,
        state: entry.state,
      });
      entry.view = view;
      if (
        !view ||
        (['destroy', 'focus', 'update'] as const).some(
          (k) => typeof view[k] !== 'function'
        )
      ) {
        throw new Error(
          'An external text adapter must return destroy, focus, and update.'
        );
      }
      for (const k of ['offsetAt', 'scrollIntoView'] as const) {
        if (view[k] !== undefined && typeof view[k] !== 'function') {
          throw new Error(`An external text view ${k} must be a function.`);
        }
      }
    });

    return {
      destroy: () => this.remove(entry),
      update: (nextConfig: TConfig, nextAriaLabel?: string) => {
        const label = nextAriaLabel ?? host.getAttribute('aria-label');
        const labelChanged = label !== entry.ariaLabel;
        if (entry.config === nextConfig && !labelChanged) return;
        entry.ariaLabel = label;
        entry.config = nextConfig;
        this.refresh(entry, false, labelChanged);
      },
    };
  }

  isFocusedHost(host: HTMLElement): boolean {
    return this.focused?.host === host || this.lastDetachedFocusedHost === host;
  }

  handOffFocusAfterUnmount(host: HTMLElement): void {
    const epoch = this.blurEpoch;
    this.lastHandedOffFocusedHost = host;
    this.lastHandedOffBlurEpoch = epoch;
    const doc = host.ownerDocument;
    const restore = () => {
      const root = this.rootElement;
      if (root?.isConnected && this.blurEpoch === epoch) {
        this.restoreFocus(host, root);
      }
    };
    restore();
    queueMicrotask(() => queueMicrotask(restore));
    const win = doc.defaultView;
    if (!win?.requestAnimationFrame) return;
    this.cancelFocusRaf();
    this.focusRestoreWin = win;
    this.focusRestoreRafId = win.requestAnimationFrame(() => {
      this.focusRestoreRafId = null;
      this.focusRestoreWin = null;
      const root = this.rootElement;
      if (
        this.blurEpoch === epoch &&
        root?.isConnected &&
        isInactiveFocus(doc, focusedElementOnPage(root))
      ) {
        restore();
      }
    });
  }

  commit(commit: Commit): void {
    if (!this.entries.size) return;
    if (commit.selectionChanged && !commit.tags.includes('remote')) {
      this.updateTabFocusHold();
    }
    for (const entry of [...this.entries.values()]) {
      if (!entry.active || entry.suppressCoalesce) continue;
      this.counters.visitedEntries += 1;
      const binding = this.readBinding(entry.elementKey);
      if (!binding || !entry.host.isConnected) {
        this.detach(entry);
        continue;
      }
      if (binding.textKey !== entry.textKey) {
        this.byText.delete(entry.textKey);
        entry.textKey = binding.textKey;
        this.byText.set(entry.textKey, entry);
      }
      const prevText = entry.state.text;
      const nextState = this.readState(entry, binding);
      const { origin } = entry;
      let changes: readonly ExternalTextChange[] | null = entry.invalid
        ? null
        : EMPTY_CHANGES;
      if (origin) {
        if (
          nextState.text !== applyChangesToString(prevText, origin.changes) ||
          nextState.selection?.anchor !== origin.selection.anchor ||
          nextState.selection?.focus !== origin.selection.focus
        ) {
          changes = null;
        }
      } else if (nextState.text !== prevText) {
        changes =
          entry.comp || entry.invalid
            ? null
            : patchesFromSteps(
                commit.steps,
                prevText,
                nextState.text,
                binding.textPath,
                this.normRoot
              );
      }
      this.deliver(entry, nextState, changes, Boolean(origin));
    }
    this.reconcilePostCommitSelection(commit);
  }

  destroy(): void {
    this.cancelFocusRaf();
    this.rootFocusHold = null;
    this.lastDetachedFocusedHost = null;
    this.lastHandedOffFocusedHost = null;
    this.assignHeldHiddenSelection(null);
    this.pendingImeHeldSelection = null;
    this.clearShiftExtendTimer();
    this.disposeRootListeners?.();
    this.disposeRootListeners = null;
    for (const entry of [...this.entries.values()]) this.remove(entry);
    this.mountedHandle = null;
    this.foreignSurfaces = null;
    this.rootElement = null;
  }

  private cancelFocusRaf() {
    if (this.focusRestoreRafId !== null) {
      this.focusRestoreWin?.cancelAnimationFrame?.(this.focusRestoreRafId);
      this.focusRestoreRafId = null;
      this.focusRestoreWin = null;
    }
  }

  private keyAt(node: Descendant | null, path: Path) {
    return (
      (node ? nodeKey(this.editor, node, this.normRoot) : null) ??
      nodeKey(this.editor, path, this.normRoot)
    );
  }

  private activeEntry(entry: Entry | undefined) {
    return entry?.active && entry.view && !entry.invalid ? entry : null;
  }

  private domPointAt(node: Node, offset: number) {
    const root = this.rootElement;
    return root
      ? fromDOMPoint(
          root,
          (i) => blockAt(this.editor, i, this.normRoot),
          node,
          offset
        )
      : null;
  }

  private readEntryDecorations(leaf: TextNode, textPath: Path) {
    const m =
      this.decorationsByLeafPath.get(textPath.join(',')) ?? EMPTY_DECORATIONS;
    const r = this.runtimeDecorationReader
      ? this.runtimeDecorationReader(leaf, textPath)
      : EMPTY_DECORATIONS;
    return !r.length ? m : !m.length ? r : [...m, ...r];
  }

  private readSelection() {
    const sel = selectionGet(this.editor);
    return sel?.kind === 'text' && normalizeRoot(sel.root) === this.normRoot
      ? sel
      : null;
  }

  private selectionAt(
    anchor: Point,
    focus = anchor
  ): HeldHiddenSelection['modelSelection'] {
    return {
      anchor,
      focus,
      kind: 'text',
      ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
    };
  }

  private select(
    anchor: Point,
    focus: Point,
    origin: string,
    hiddenEnd?: HeldHiddenSelection['hiddenEnd']
  ) {
    const next = this.selectionAt(anchor, focus);
    this.editor.tx((tx) => tx.setSelection(next), { origin, save: false });
    if (hiddenEnd) this.setHeldHiddenSelection(next, hiddenEnd);
  }

  private writeDOMSelection(anchor: Point, focus = anchor) {
    const root = this.rootElement;
    const domSel = root?.ownerDocument.getSelection();
    if (!root || !domSel) return null;
    const dir = comparePoints(anchor, focus);
    const start = this.resolveNativeDOMPoint(anchor);
    const end = dir === 0 ? start : this.resolveNativeDOMPoint(focus);
    if (!start || !end) return null;
    this.suppressLocalSelectionChange = true;
    try {
      writeDOMSelectionPoints(domSel, start[0], start[1], end[0], end[1], {
        backward: dir > 0,
        collapseWhenEqual: true,
        doc: root.ownerDocument,
      });
    } finally {
      this.suppressLocalSelectionChange = false;
    }
    return start;
  }

  private focusRootWithSel(root: HTMLElement, collapsedOnly = false) {
    if (focusedElementOnPage(root) !== root) {
      root.focus({ preventScroll: true });
    }
    const sel = root.isConnected && this.readSelection();
    if (sel) {
      this.writeDOMSelection(collapsedOnly ? sel.focus : sel.anchor, sel.focus);
    }
  }

  private restoreFocus(
    host: HTMLElement,
    root: HTMLElement,
    preserveTabHold = false
  ) {
    const settled = focusedElementOnPage(host.isConnected ? host : root);
    if (
      !isInactiveFocus(host.ownerDocument, settled) &&
      settled !== root &&
      !containsShadowAware(host, settled)
    ) {
      return;
    }
    const selected = this.selectedEntry();
    if (selected) {
      if (!preserveTabHold || selected !== this.rootFocusHold) {
        this.focusEntry(selected);
      }
      return;
    }
    this.flush();
    this.focusRootWithSel(root);
  }

  private clearTabPending() {
    this.pendingTabEvent = null;
    if (this.tabFocusTimer !== null) {
      clearTimeout(this.tabFocusTimer);
      this.tabFocusTimer = null;
    }
  }

  private updateTabFocusHold() {
    const pending = this.pendingTabEvent;
    this.rootFocusHold =
      pending &&
      !pending.defaultPrevented &&
      this.rootElement &&
      focusedElementOnPage(this.rootElement) === this.rootElement
        ? this.selectedEntry()
        : null;
  }

  private clearShiftExtendTimer() {
    if (this.pendingShiftTimer !== null) {
      clearTimeout(this.pendingShiftTimer);
      this.pendingShiftTimer = null;
    }
  }

  private syncEntryForeignSurface(entry: Entry) {
    entry.disposeForeign?.();
    entry.disposeForeign = null;
    if (!entry.active) return;
    entry.host.setAttribute('data-foreign-surface', 'external-text');
    entry.disposeForeign =
      this.foreignSurfaces?.register({
        element: entry.host,
        kind: 'external-text',
        onFocusRequest: () => this.focusEntry(entry),
      }) ?? null;
  }

  private attachHostListeners(entry: Entry) {
    const { host } = entry;
    const ac = new AbortController();
    const opts = { signal: ac.signal };
    host.addEventListener(
      'focusin',
      () => this.focusChanged(entry, true, null),
      opts
    );
    host.addEventListener(
      'focusout',
      (ev) => this.focusChanged(entry, false, ev.relatedTarget),
      opts
    );
    host.addEventListener(
      'keydown',
      (ev) => {
        ev.stopPropagation();
        if (YIELDED_KEYS.get(ev) !== entry) return;
        YIELDED_KEYS.delete(ev);
        if (this.yieldable(entry, ev)) this.deliverYieldedKey(entry, ev);
      },
      opts
    );
    const stop = (ev: Event) => ev.stopPropagation();
    for (const name of HOST_STOP_EVENTS) {
      host.addEventListener(name, stop, opts);
    }
    entry.disposeHostListeners = () => ac.abort();
  }

  private readBinding(elementKey: NodeKey): ExternalTextBinding | null {
    const path = nodesPath(this.editor, elementKey, this.normRoot);
    const node = path ? nodeGet(this.editor, path, this.normRoot) : null;
    const child =
      path && node && isElementNode(node) && node.children.length === 1
        ? node.children[0]
        : null;
    if (
      !path ||
      !node ||
      !isElementNode(node) ||
      !child ||
      !isTextNode(child)
    ) {
      return null;
    }
    const textPath: Path = [...path, 0];
    const textKey = this.keyAt(child, textPath);
    return textKey === null
      ? null
      : {
          path,
          readOnly: Boolean(
            this.editor.state.schema.getElementBehavior(node.type).readOnly
          ),
          text: child,
          textKey,
          textPath,
        };
  }

  private isReadOnly(binding: ExternalTextBinding) {
    return (
      this.readOnly ||
      this.editor.state.readOnly ||
      binding.readOnly ||
      isAuthoredPreview(this.editor)
    );
  }

  private readState(
    entry: Entry,
    binding: ExternalTextBinding,
    decorations = this.readEntryDecorations(binding.text, binding.textPath)
  ): ExternalTextState<unknown> {
    const { text, textPath } = binding;
    let selection: ExternalTextSelectionState | null = null;
    const sel = this.readSelection();
    if (sel) {
      const localStart: Point = { offset: 0, path: textPath };
      const localEnd: Point = { offset: text.text.length, path: textPath };
      const backward = comparePoints(sel.anchor, sel.focus) > 0;
      const [selStart, selEnd] = orderedSelectionPoints(sel);
      const interStart =
        comparePoints(selStart, localStart) >= 0 ? selStart : localStart;
      const interEnd = comparePoints(selEnd, localEnd) <= 0 ? selEnd : localEnd;
      if (comparePoints(interStart, interEnd) <= 0) {
        const whollyInside =
          pathEquals(sel.anchor.path, textPath) &&
          pathEquals(sel.focus.path, textPath);
        selection = Object.freeze({
          anchor: backward ? interEnd.offset : interStart.offset,
          focus: backward ? interStart.offset : interEnd.offset,
          mode:
            whollyInside && this.focused === entry && holdsFocusIn(entry.host)
              ? 'native'
              : 'model',
        });
      }
    }
    return Object.freeze({
      config: entry.config,
      decorations,
      readOnly: this.isReadOnly(binding),
      selection,
      text: text.text,
      version: entry.state?.version ?? 0,
    });
  }

  private refresh(entry: Entry, reset = false, force = false) {
    if (!entry.active) return;
    const binding = this.readBinding(entry.elementKey);
    if (!binding) {
      this.detach(entry);
      return;
    }
    const state = this.readState(entry, binding);
    this.deliver(
      entry,
      state,
      reset || entry.invalid || state.text !== entry.state.text
        ? null
        : EMPTY_CHANGES,
      force
    );
  }

  private deliver(
    entry: Entry,
    state: ExternalTextState<unknown>,
    changes: readonly ExternalTextChange[] | null,
    force = false
  ): boolean {
    if (!entry.active || !entry.view) return false;
    const { view } = entry;
    const delivered = state.readOnly && entry.comp ? null : changes;
    if (delivered === null || state.readOnly) this.endComposition(entry, false);

    const prev = entry.state;
    const authoredSig = getAuthoredSig(this.editor);
    if (
      !force &&
      authoredSig === entry.authoredSig &&
      delivered !== null &&
      !delivered.length &&
      state.text === prev.text &&
      state.config === prev.config &&
      state.readOnly === prev.readOnly &&
      sameDecorations(state.decorations, prev.decorations) &&
      sameSelection(state.selection, prev.selection)
    ) {
      return true;
    }

    if (delivered === null) this.counters.resets += 1;
    else this.counters.patches += delivered.length;
    this.counters.updates += 1;

    const next = Object.freeze({ ...state, version: prev.version + 1 });
    const { callbackFailureRevision } = entry;
    const ok = this.call(entry, () =>
      view.update({ changes: delivered, state: next })
    );
    if (!ok || !entry.active || entry.view !== view) return false;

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

    if (entry.state !== prev) return true;
    this.counters.canonicalCodeUnits += state.text.length - prev.text.length;
    entry.state = next;
    entry.authoredSig = authoredSig;
    entry.invalid = false;
    return true;
  }

  private call(entry: Entry, fn: () => void): boolean {
    const prev = entry.inCallback;
    entry.inCallback = true;
    try {
      fn();
      return true;
    } catch (error) {
      entry.invalid = true;
      entry.callbackFailureRevision += 1;
      this.counters.callbackFailures += 1;
      reportExternalTextError(error);
      return false;
    } finally {
      entry.inCallback = prev;
    }
  }

  private detach(entry: Entry) {
    const { host } = entry;
    const hadFocus =
      entry.active &&
      (holdsFocusIn(host) ||
        this.focused === entry ||
        this.lastDetachedFocusedHost === host);
    if (hadFocus) this.lastDetachedFocusedHost = host;
    this.detachedVersions.set(
      entry.elementKey,
      (this.detachedVersions.get(entry.elementKey) ?? 0) + 1
    );
    this.remove(entry);
    if (hadFocus) this.handOffFocusAfterUnmount(host);
  }

  private remove(entry: Entry) {
    if (!entry.active) return;
    entry.active = false;
    this.entries.delete(entry.elementKey);
    if (this.byText.get(entry.textKey) === entry) {
      this.byText.delete(entry.textKey);
    }
    this.counters.canonicalCodeUnits -= entry.state.text.length;
    this.counters.destroyedViews += 1;
    if (this.focused === entry) this.focused = null;
    if (this.rootFocusHold === entry) this.rootFocusHold = null;
    this.endComposition(entry, false);
    for (const fn of [entry.disposeHostListeners, entry.disposeForeign]) {
      if (fn) this.call(entry, fn);
    }
    entry.disposeHostListeners = null;
    entry.disposeForeign = null;
    const { view } = entry;
    if (view) this.call(entry, () => view.destroy());
    entry.view = null;
  }

  private focusChanged(
    entry: Entry,
    focused: boolean,
    relatedTarget: EventTarget | null
  ) {
    if (!entry.active) return;
    if (focused) {
      this.lastDetachedFocusedHost = null;
      this.lastHandedOffFocusedHost = null;
      this.rootFocusHold = null;
      this.clearTabPending();
      this.assignHeldHiddenSelection(null);
    } else if (
      relatedTarget instanceof Node &&
      relatedTarget.isConnected &&
      containsShadowAware(entry.host, relatedTarget)
    ) {
      return;
    } else {
      if (
        !entry.host.isConnected &&
        relatedTarget === null &&
        this.focused === entry
      ) {
        this.lastDetachedFocusedHost = entry.host;
      }
      this.blurEpoch += 1;
    }
    const prev = this.focused;
    this.focused = focused ? entry : prev === entry ? null : prev;
    if (prev && prev !== this.focused) this.refresh(prev);
    this.refresh(entry);
  }

  private applyChanges(
    path: Path,
    changes: readonly ExternalTextChange[],
    selection: ExternalTextSelection,
    options: Parameters<Editor['tx']>[1]
  ) {
    return this.editor.tx((tx) => {
      for (let i = changes.length - 1; i >= 0; i -= 1) {
        const { from, insert, to } = changes[i];
        if (to > from) {
          textDeleteAt(tx, { offset: from, path }, to - from, this.normRoot);
        }
        if (insert) {
          textInsertAt(tx, { offset: from, path }, insert, this.normRoot);
        }
      }
      tx.setSelection(
        this.selectionAt(
          { offset: selection.anchor, path },
          { offset: selection.focus, path }
        )
      );
    }, options);
  }

  private endComposition(entry: Entry, coalesceHistory: boolean) {
    const { comp } = entry;
    if (!comp) return;
    entry.comp = null;
    entry.historyBoundary = true;
    if (
      !coalesceHistory ||
      !comp.dirty ||
      !entry.active ||
      comp.baseText === entry.state.text
    ) {
      return;
    }
    const binding = this.readBinding(entry.elementKey);
    if (!binding) return;
    const {
      text: { text },
      textPath,
    } = binding;
    const finalSel = entry.state.selection ?? {
      anchor: text.length,
      focus: text.length,
    };
    entry.suppressCoalesce = true;
    try {
      this.applyChanges(
        textPath,
        [{ from: 0, insert: comp.baseText, to: text.length }],
        comp.baseSel,
        { origin: 'external-text:composition-coalesce', save: false }
      );
      this.applyChanges(
        textPath,
        computeMinimalPatch(comp.baseText, text),
        finalSel,
        {
          merge: false,
          origin: 'external-text:composition',
          save: true,
          tags: ['composition'],
        }
      );
    } finally {
      entry.suppressCoalesce = false;
    }
  }

  private stale(entry: Entry) {
    this.counters.staleWrites += 1;
    if (entry.active && !entry.inCallback) this.refresh(entry, true);
  }

  private check(
    entry: Entry,
    version: number,
    readOnlyPolicy: 'allow' | 'refresh' | 'reset'
  ): ExternalTextBinding | null {
    if (EDITORS_IN_OFFSET_AT.has(this.editor)) {
      this.counters.staleWrites += 1;
      return null;
    }
    const binding =
      entry.active &&
      !entry.inCallback &&
      entry.view &&
      entry.host.isConnected &&
      (!this.rootElement || containsShadowAware(this.rootElement, entry.host))
        ? this.readBinding(entry.elementKey)
        : null;
    if (
      !binding ||
      binding.textKey !== entry.textKey ||
      binding.text.text !== entry.state.text ||
      getAuthoredSig(this.editor) !== entry.authoredSig ||
      entry.invalid ||
      version !== entry.state.version
    ) {
      this.stale(entry);
      return null;
    }
    if (readOnlyPolicy !== 'allow' && this.isReadOnly(binding)) {
      if (readOnlyPolicy === 'reset') this.refresh(entry, true);
      else if (!entry.state.readOnly) this.refresh(entry);
      return null;
    }
    return binding;
  }

  private selectedEntry() {
    const sel = this.readSelection();
    return sel && pathEquals(sel.anchor.path, sel.focus.path)
      ? this.entryAtTextPath(sel.focus.path)
      : null;
  }

  private entryAtTextPath(path: Path) {
    const node = nodeGet(this.editor, path, this.normRoot);
    const key = node ? this.keyAt(node, path) : null;
    return key !== null ? this.activeEntry(this.byText.get(key)) : null;
  }

  private findEntryAtBlockIndex(blockIdx: number) {
    const block = blockAt(this.editor, blockIdx, this.normRoot);
    const key =
      block && isElementNode(block) ? this.keyAt(block, [blockIdx]) : null;
    return key !== null ? this.activeEntry(this.entries.get(key)) : null;
  }

  private focusEntry(entry: Entry): boolean {
    if (!this.activeEntry(entry)) return false;
    const { view } = entry;
    if (
      (!holdsFocusIn(entry.host) && !this.call(entry, () => view?.focus())) ||
      !holdsFocusIn(entry.host)
    ) {
      return false;
    }
    this.focusChanged(entry, true, null);
    return !entry.invalid;
  }

  private yieldable(entry: Entry, ev: KeyboardEvent) {
    if (
      ev.defaultPrevented ||
      isNativeTextKey(ev, this.appleHost) ||
      entry.comp ||
      entry.inCallback ||
      !this.activeEntry(entry) ||
      !entry.host.isConnected
    ) {
      return false;
    }
    const binding = this.readBinding(entry.elementKey);
    const sel =
      binding && binding.textKey === entry.textKey && !this.isReadOnly(binding)
        ? this.readSelection()
        : null;
    return Boolean(
      sel &&
      binding &&
      pathEquals(sel.anchor.path, binding.textPath) &&
      pathEquals(sel.focus.path, binding.textPath)
    );
  }

  private deliverYieldedKey(entry: Entry, ev: KeyboardEvent) {
    const root = this.rootElement;
    if (!root) return;
    const { host } = entry;
    const wasFocused = holdsFocusIn(host);
    const blurBefore = this.blurEpoch;
    const synthetic = new KeyboardEvent('keydown', {
      altKey: ev.altKey,
      bubbles: true,
      cancelable: true,
      code: ev.code,
      ctrlKey: ev.ctrlKey,
      key: ev.key,
      location: ev.location,
      metaKey: ev.metaKey,
      repeat: ev.repeat,
      shiftKey: ev.shiftKey,
    });
    root.dispatchEvent(synthetic);
    if (synthetic.defaultPrevented) consume(ev, false);
    if (!wasFocused) return;
    if (!host.isConnected) this.lastDetachedFocusedHost = host;
    const lostFocus = () =>
      this.blurEpoch !== blurBefore &&
      !holdsFocusIn(host) &&
      host.isConnected &&
      this.lastDetachedFocusedHost !== host &&
      !(
        this.lastHandedOffFocusedHost === host &&
        this.lastHandedOffBlurEpoch === this.blurEpoch
      );
    if (
      lostFocus() ||
      (!holdsFocusIn(host) && entry.active && host.isConnected)
    ) {
      return;
    }
    queueMicrotask(() =>
      queueMicrotask(() => {
        if (!lostFocus() && root.isConnected) {
          this.restoreFocus(host, root, true);
        }
      })
    );
  }

  private resolveNativeDOMPoint(pt: Point): readonly [Node, number] | null {
    const blockEl =
      pt.path.length && this.mountedHandle
        ? this.mountedHandle.getBlockElement(pt.path[0])
        : null;
    if (!blockEl) return null;
    const textNode = resolveLeafTextNode(
      blockEl,
      pt.path.slice(1),
      blockAt(this.editor, pt.path[0], this.normRoot) ?? undefined
    );
    return textNode
      ? [textNode, Math.min(pt.offset, textNode.data.length)]
      : [getContentContainer(blockEl), 0];
  }

  private assignHeldHiddenSelection(next: HeldHiddenSelection | null) {
    this.heldHiddenSelection = next;
    (
      this.editor as { __externalTextHeldSelection?: boolean }
    ).__externalTextHeldSelection = Boolean(next);
  }

  private setHeldHiddenSelection(
    modelSelection: HeldHiddenSelection['modelSelection'],
    hiddenEnd: 'anchor' | 'focus'
  ) {
    const exported = this.writeDOMSelection(
      hiddenEnd === 'anchor' ? modelSelection.focus : modelSelection.anchor
    );
    this.assignHeldHiddenSelection(
      exported
        ? {
            exportedDomNode: exported[0],
            exportedDomOffset: exported[1],
            hiddenEnd,
            modelSelection,
          }
        : null
    );
  }

  private syncModelSelectionFromDOMIfDiverged() {
    const held = this.heldHiddenSelection;
    const root = this.rootElement;
    const domSel = held && root ? root.ownerDocument.getSelection() : null;
    if (!held || !root || !domSel?.anchorNode || !domSel.focusNode) {
      return false;
    }
    if (atExportedCaret(domSel, held)) return false;
    this.assignHeldHiddenSelection(null);
    if (root.contains(domSel.anchorNode) && root.contains(domSel.focusNode)) {
      const a = this.domPointAt(domSel.anchorNode, domSel.anchorOffset);
      const f = this.domPointAt(domSel.focusNode, domSel.focusOffset);
      if (a && f) this.select(a, f, 'dom:selection');
    }
    return true;
  }

  private reconcilePostCommitSelection(commit: Commit) {
    const root = this.rootElement;
    const sel = root ? this.readSelection() : null;
    if (!root || !sel) {
      this.assignHeldHiddenSelection(null);
      return;
    }
    const anchorEntry = this.entryAtTextPath(sel.anchor.path);
    const focusEntry = this.entryAtTextPath(sel.focus.path);
    if (anchorEntry && anchorEntry === focusEntry) {
      this.assignHeldHiddenSelection(null);
      if (
        (commit.selectionChanged || commit.docChanged) &&
        focusedElementOnPage(root) === root &&
        !this.rootFocusHold &&
        !this.pointerDownOutsideExternal &&
        commit.meta.origin !== 'history:undo' &&
        commit.meta.origin !== 'history:redo' &&
        !commit.tags.includes('remote')
      ) {
        this.focusEntry(anchorEntry);
      }
      return;
    }
    if (Boolean(anchorEntry) !== Boolean(focusEntry) && holdsFocusIn(root)) {
      this.setHeldHiddenSelection(
        this.selectionAt(sel.anchor, sel.focus),
        anchorEntry ? 'anchor' : 'focus'
      );
    } else {
      const hadHeld = Boolean(this.heldHiddenSelection);
      this.assignHeldHiddenSelection(null);
      if (hadHeld && holdsFocusIn(root)) {
        this.mountedHandle?.syncSelectionToDOM?.(undefined, true);
      }
    }
  }

  private handleDocumentSelectionChange(ev: Event) {
    if (this.suppressLocalSelectionChange) {
      ev.stopImmediatePropagation();
      return;
    }
    const held = this.heldHiddenSelection;
    const root = this.rootElement;
    if (!held || !root || focusedElementOnPage(root) !== root) return;
    const domSel = root.ownerDocument.getSelection();
    if (!domSel?.anchorNode || !domSel.focusNode) return;
    if (this.pendingShiftTimer !== null) {
      this.clearShiftExtendTimer();
      const nextFocus = root.contains(domSel.focusNode)
        ? this.domPointAt(domSel.focusNode, domSel.focusOffset)
        : null;
      if (nextFocus) {
        ev.stopImmediatePropagation();
        this.select(
          held.modelSelection.anchor,
          nextFocus,
          'external-text:extend',
          'anchor'
        );
        return;
      }
    }
    if (atExportedCaret(domSel, held)) ev.stopImmediatePropagation();
    else this.assignHeldHiddenSelection(null);
  }

  private adjacentEdge(path: Path, forward: boolean) {
    const idx = path[0];
    if (idx === undefined) return null;
    const step = forward ? 1 : -1;
    const edge = forward ? getBlockFirstPoint : getBlockLastPoint;
    const limit = forward ? blockCount(this.editor, this.normRoot) : -1;
    for (let i = idx + step; forward ? i < limit : i >= 0; i += step) {
      const pt = edge(this.editor, i, this.normRoot);
      if (pt) return pt;
    }
    return null;
  }

  private extendHeld(ev: KeyboardEvent, held: HeldHiddenSelection) {
    const { anchor, focus } = held.modelSelection;
    const { key } = ev;
    let edge =
      key === 'PageUp'
        ? getRootFirstPoint(this.editor, this.normRoot)
        : key === 'PageDown'
          ? getRootLastPoint(this.editor, this.normRoot)
          : null;
    if (!edge && held.hiddenEnd === 'focus') {
      const entry = this.entryAtTextPath(focus.path);
      const binding = entry && this.readBinding(entry.elementKey);
      if (!binding) return;
      consume(ev);
      const { text } = binding.text;
      const up = key === 'ArrowUp';
      const down = key === 'ArrowDown';
      const fwd = down || key === 'ArrowRight';
      if (up || down) {
        const moved = moveLineOffsetInText(text, focus.offset, up);
        if (moved !== null) edge = { offset: moved, path: binding.textPath };
      } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
        if (fwd ? focus.offset < text.length : focus.offset > 0) {
          edge = {
            offset: focus.offset + (fwd ? 1 : -1),
            path: binding.textPath,
          };
        }
      } else return;
      if (!edge) {
        const prev = (binding.path[0] ?? 0) - 1;
        edge = up
          ? prev >= 0
            ? getBlockFirstPoint(this.editor, prev, this.normRoot)
            : null
          : this.adjacentEdge(binding.path, fwd);
      }
      if (edge) this.select(anchor, edge, 'external-text:extend');
      return;
    }
    const block = focus.path[0] ?? -1;
    const anchorBlock = anchor.path[0] ?? -1;
    if (
      key === 'ArrowUp' &&
      block === anchorBlock + 1 &&
      focus.offset === 0 &&
      anchorBlock > 0
    ) {
      edge = getBlockFirstPoint(this.editor, anchorBlock - 1, this.normRoot);
    } else if (key === 'Home' || (ev.metaKey && key === 'ArrowLeft')) {
      edge = getBlockFirstPoint(this.editor, block, this.normRoot);
    } else if (key === 'End' || (ev.metaKey && key === 'ArrowRight')) {
      edge = getBlockLastPoint(this.editor, block, this.normRoot);
    }
    if (edge) {
      consume(ev);
      this.select(anchor, edge, 'external-text:extend', 'anchor');
      return;
    }
    this.clearShiftExtendTimer();
    this.pendingShiftTimer = setTimeout(() => {
      this.pendingShiftTimer = null;
    }, 100);
  }

  private handleEditableKeyDown(ev: KeyboardEvent) {
    const root = this.rootElement;
    const { key } = ev;
    if (
      !root ||
      ev.defaultPrevented ||
      !this.entries.size ||
      isExternalTarget(ev.target) ||
      MODIFIER_KEYS.has(key)
    ) {
      return;
    }
    const backward = key === 'ArrowUp' || key === 'ArrowLeft';
    const arrow = backward || key === 'ArrowDown' || key === 'ArrowRight';
    const modified = ev.metaKey || ev.ctrlKey || ev.altKey;
    if (this.heldHiddenSelection) {
      if (this.syncModelSelectionFromDOMIfDiverged()) return;
      const held = this.heldHiddenSelection;
      if (
        arrow ||
        key === 'Home' ||
        key === 'End' ||
        key === 'PageUp' ||
        key === 'PageDown'
      ) {
        if (ev.shiftKey) {
          this.extendHeld(ev, held);
          return;
        }
        const shownPt =
          held.hiddenEnd === 'anchor'
            ? held.modelSelection.focus
            : held.modelSelection.anchor;
        if (
          (ev.altKey || ev.ctrlKey) &&
          !ev.metaKey &&
          (key === 'ArrowLeft' || key === 'ArrowRight')
        ) {
          const leaf = nodeGet(this.editor, shownPt.path, this.normRoot);
          if (leaf && isTextNode(leaf)) {
            let nextOff = shownPt.offset;
            if (key === 'ArrowLeft') {
              const m = /(\w+[^\w\s]*\s*|[^\w\s]+\s*|\s+)$/u.exec(
                leaf.text.slice(0, shownPt.offset)
              );
              nextOff = m ? Math.max(0, shownPt.offset - m[0].length) : 0;
            } else {
              const m = /^(\s*\w+|\s*[^\w\s]+|\s+)/u.exec(
                leaf.text.slice(shownPt.offset)
              );
              nextOff = m
                ? Math.min(leaf.text.length, shownPt.offset + m[0].length)
                : leaf.text.length;
            }
            const nextPt: Point = { offset: nextOff, path: shownPt.path };
            consume(ev);
            this.assignHeldHiddenSelection(null);
            this.clearShiftExtendTimer();
            this.select(nextPt, nextPt, 'external-text:word-move');
            this.writeDOMSelection(nextPt);
            return;
          }
        }
        this.assignHeldHiddenSelection(null);
        this.clearShiftExtendTimer();
        setTimeout(() => {
          if (
            !root.isConnected ||
            this.heldHiddenSelection ||
            focusedElementOnPage(root) !== root
          ) {
            return;
          }
          const domSel = root.ownerDocument.getSelection();
          const targetPt =
            (domSel?.focusNode &&
              root.contains(domSel.focusNode) &&
              this.domPointAt(domSel.focusNode, domSel.focusOffset)) ||
            shownPt;
          const curSel = this.readSelection();
          if (
            curSel &&
            (this.entryAtTextPath(curSel.anchor.path) ||
              this.entryAtTextPath(curSel.focus.path))
          ) {
            this.select(targetPt, targetPt, 'external-text:collapse-held');
          }
        }, 0);
        return;
      }
      if (
        !modified &&
        (key === 'Enter' || key === 'Backspace' || key === 'Delete') &&
        !this.readOnly &&
        !this.editor.state.readOnly
      ) {
        consume(ev);
        this.replaceHeldSelection(
          held.modelSelection,
          key === 'Enter' ? null : ''
        );
      }
      return;
    }

    if (modified || !arrow) return;
    const sel = this.readSelection();
    const idx = sel?.focus.path[0];
    if (!sel || idx === undefined || (backward && idx === 0)) return;
    const entry = this.findEntryAtBlockIndex(idx + (backward ? -1 : 1));
    const edge = entry
      ? (backward ? getBlockFirstPoint : getBlockLastPoint)(
          this.editor,
          idx,
          this.normRoot
        )
      : null;
    if (!entry || !edge) return;
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    const caret = vertical ? this.getFocusCaretRect() : null;
    if (comparePoints(sel.focus, edge) !== 0) {
      if (!vertical) return;
      const rect = this.caretRect(this.resolveNativeDOMPoint(edge));
      if (
        caret &&
        rect &&
        (caret.height > 0 || caret.width > 0) &&
        (rect.height > 0 || rect.width > 0)
      ) {
        if (
          !(backward
            ? Math.abs(caret.top - rect.top) <= 4 || caret.top <= rect.bottom
            : Math.abs(rect.bottom - caret.bottom) <= 4 ||
              caret.bottom >= rect.top)
        ) {
          return;
        }
      } else {
        const leaf = nodeGet(this.editor, sel.focus.path, this.normRoot);
        if (
          !leaf ||
          !isTextNode(leaf) ||
          (backward
            ? leaf.text.slice(0, sel.focus.offset)
            : leaf.text.slice(sel.focus.offset)
          ).includes('\n')
        ) {
          return;
        }
      }
    }
    const binding = this.readBinding(entry.elementKey);
    if (!binding) return;
    consume(ev);
    const x =
      vertical && entry.view?.offsetAt
        ? caret && Number.isFinite(caret.left)
          ? caret.left
          : this.getFocusCaretRect()?.left
        : undefined;
    const offset =
      (x != null && Number.isFinite(x)
        ? this.queryOffsetAt(entry, backward ? 'end' : 'start', x)
        : null) ?? (backward ? binding.text.text.length : 0);
    const point = { offset, path: binding.textPath };
    this.select(
      ev.shiftKey ? sel.anchor : point,
      point,
      'external-text:enter',
      ev.shiftKey ? 'focus' : undefined
    );
    if (!ev.shiftKey) this.focusEntry(entry);
  }

  private handleEditableBeforeInput(ev: InputEvent) {
    if (
      ev.defaultPrevented ||
      !this.entries.size ||
      this.readOnly ||
      this.editor.state.readOnly ||
      isExternalTarget(ev.target)
    ) {
      return;
    }
    const { inputType } = ev;
    const insert =
      inputType === 'insertText' || inputType === 'insertReplacementText';
    const held = this.heldHiddenSelection;
    if (!held) {
      const sel = insert ? this.readSelection() : null;
      if (!sel) return;
      const [start, end] = orderedSelectionPoints(sel);
      const from = start.path[0] ?? 0;
      const to = end.path[0] ?? 0;
      if (start.offset || end.offset) return;
      for (let i = from + 1; i < to; i += 1) {
        if (!this.findEntryAtBlockIndex(i)) continue;
        consume(ev);
        const text = ev.data ?? '';
        this.editor.tx(
          (tx) => {
            nodesReplaceChildren(tx, [], {
              at: [],
              count: to - from,
              index: from,
              root: this.normRoot,
            });
            nodesInsert(tx, [{ children: [{ text }], type: 'paragraph' }], {
              at: [from],
              root: this.normRoot,
            });
            tx.setSelection(
              this.selectionAt({ offset: text.length, path: [from, 0] })
            );
          },
          { origin: 'external-text:replace-spanning' }
        );
        return;
      }
      return;
    }
    if (this.syncModelSelectionFromDOMIfDiverged()) return;
    const split =
      inputType === 'insertParagraph' || inputType === 'insertLineBreak';
    if (
      !insert &&
      !split &&
      inputType !== 'deleteContentBackward' &&
      inputType !== 'deleteContentForward'
    ) {
      return;
    }
    consume(ev);
    if (insert) this.pendingImeHeldSelection = null;
    this.replaceHeldSelection(
      held.modelSelection,
      split ? null : insert ? (ev.data ?? '') : ''
    );
  }

  private handleEditableComposition(ev: CompositionEvent, start: boolean) {
    if (isExternalTarget(ev.target)) return;
    if (start) {
      if (
        !this.heldHiddenSelection ||
        this.syncModelSelectionFromDOMIfDiverged()
      ) {
        return;
      }
      this.pendingImeHeldSelection = this.heldHiddenSelection.modelSelection;
      ev.stopImmediatePropagation();
      return;
    }
    const pending = this.pendingImeHeldSelection;
    this.pendingImeHeldSelection = null;
    if (!pending) return;
    ev.stopImmediatePropagation();
    this.replaceHeldSelection(pending, ev.data ?? '');
    this.flush();
  }

  private replaceHeldSelection(
    sel: HeldHiddenSelection['modelSelection'],
    text: string | null
  ) {
    this.assignHeldHiddenSelection(null);
    const [start, end] = orderedSelectionPoints(sel);
    const { editor, normRoot: root } = this;
    const origin =
      text === null ? 'external-text:break-held' : 'external-text:replace-held';
    const startEntry = this.entryAtTextPath(start.path);
    const endEntry = this.entryAtTextPath(end.path);
    const first = start.path[0] ?? 0;
    const last = end.path[0] ?? 0;
    if (first < last && Boolean(startEntry) !== Boolean(endEntry)) {
      const readLeaf = (entry: Entry | null, path: Path) =>
        entry
          ? this.readBinding(entry.elementKey)?.text
          : nodeGet(editor, path, root);
      const from = readLeaf(startEntry, start.path);
      const to = readLeaf(endEntry, end.path);
      const tail = to && isTextNode(to) ? to.text.slice(end.offset) : null;
      const nl = tail?.indexOf('\n') ?? -1;
      if (
        from &&
        isTextNode(from) &&
        (endEntry ? nl >= 0 : text === null || tail !== null)
      ) {
        editor.tx(
          (tx) => {
            const remove = from.text.length - start.offset;
            if (remove > 0) {
              textDeleteAt(
                tx,
                { offset: start.offset, path: start.path },
                remove,
                root
              );
            }
            const suffix = endEntry ? tail?.slice(0, nl) : tail;
            if (text !== null && text + (suffix ?? '')) {
              textInsertAt(
                tx,
                { offset: start.offset, path: start.path },
                text + (suffix ?? ''),
                root
              );
            }
            const keepEnd = endEntry || text === null;
            const count = last - first - (keepEnd ? 1 : 0);
            if (count > 0) {
              nodesReplaceChildren(tx, [], {
                at: [],
                count,
                index: first + 1,
                root,
              });
            }
            const shifted = [first + 1, ...end.path.slice(1)];
            if (keepEnd) {
              const prefix = end.offset + (endEntry ? nl + 1 : 0);
              if (prefix > 0) {
                textDeleteAt(tx, { offset: 0, path: shifted }, prefix, root);
              }
            }
            if (text === null && endEntry) {
              nodesInsert(
                tx,
                [{ children: [{ text: suffix ?? '' }], type: 'paragraph' }],
                { at: [first + 1], root }
              );
            }
            tx.setSelection(
              this.selectionAt(
                text === null
                  ? { offset: 0, path: endEntry ? [first + 1, 0] : shifted }
                  : { offset: start.offset + text.length, path: start.path }
              )
            );
          },
          { origin }
        );
        return;
      }
    }
    editor.tx(
      (tx) => {
        textDelete(tx, { at: { anchor: sel.anchor, focus: sel.focus }, root });
        const after = tx.selection();
        if (text === null) {
          if (after?.kind !== 'text') tx.setSelection(this.selectionAt(start));
          breakInsert(tx, { root });
        } else {
          const { offset, path } =
            after?.kind === 'text' ? after.anchor : start;
          if (text) {
            textInsertAt(tx, { offset, path }, text, root);
          }
          tx.setSelection(
            this.selectionAt({ offset: offset + text.length, path })
          );
        }
      },
      { origin }
    );
  }

  private getFocusCaretRect() {
    const sel = this.rootElement?.ownerDocument.getSelection();
    return sel?.focusNode
      ? (this.caretRect([sel.focusNode, sel.focusOffset]) ??
          readDOMSelectionRange(sel)?.getBoundingClientRect() ??
          null)
      : null;
  }

  private caretRect(point: readonly [Node, number] | null): DOMRect | null {
    if (!point || !this.rootElement) return null;
    try {
      const r = this.rootElement.ownerDocument.createRange();
      r.setStart(point[0], point[1]);
      r.collapse(true);
      const first = r.getClientRects()[0];
      if (first && (first.height > 0 || first.width > 0)) return first;
      const b = r.getBoundingClientRect();
      return b.height || b.width || b.left || b.top ? b : null;
    } catch {
      return null;
    }
  }

  private queryOffsetAt(
    entry: Entry,
    edge: 'end' | 'start',
    x: number
  ): number | null {
    const fn = entry.view?.offsetAt;
    if (!fn) return null;
    EDITORS_IN_OFFSET_AT.add(this.editor);
    try {
      const offset = fn({ edge, x });
      if (offset === null) return null;
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > entry.state.text.length
      ) {
        reportExternalTextError(
          new RangeError(`offsetAt returned ${String(offset)}.`)
        );
        return null;
      }
      return offset;
    } catch (error) {
      reportExternalTextError(error);
      return null;
    } finally {
      EDITORS_IN_OFFSET_AT.delete(this.editor);
    }
  }

  private resolveAdjacentPointAtX(
    edge: Point,
    direction: 'backward' | 'forward',
    x: number
  ): Point {
    const root = this.rootElement;
    const targetIdx = edge.path[0];
    const blockEl =
      root && targetIdx !== undefined
        ? this.mountedHandle?.getBlockElement(targetIdx)
        : null;
    if (!root || !blockEl?.isConnected || targetIdx === undefined) return edge;
    const doc = root.ownerDocument;
    const caret = this.caretRect(this.resolveNativeDOMPoint(edge));
    const br = blockEl.getBoundingClientRect();
    const backward = direction === 'backward';
    const modelPt = (node: Node, off: number) => {
      const pt = this.domPointAt(node, off);
      return pt?.path[0] === targetIdx ? pt : null;
    };
    let candidate: Point | null = null;
    if ((caret || br.height > 0) && br.width > 0) {
      const hit = caretPointFromCoords(
        doc,
        Math.max(br.left + 1, Math.min(br.right - 1, x)),
        caret
          ? caret.top + Math.max(caret.height, 4) / 2
          : backward
            ? br.bottom - 4
            : br.top + 4,
        blockEl
      );
      if (hit && blockEl.contains(hit.node)) {
        candidate = modelPt(hit.node, hit.offset);
      }
    }
    if (typeof doc.createTreeWalker === 'function') {
      const walker = doc.createTreeWalker(blockEl, 4);
      const probe = doc.createRange();
      let lineTop = caret?.top ?? null;
      let bestNode: Text | null = null;
      let bestOff = 0;
      let bestDist = Infinity;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const tn = n as Text;
        for (let off = 0; tn.length && off <= tn.length; off += 1) {
          try {
            probe.setStart(tn, off);
            probe.setEnd(tn, off);
            const r = probe.getClientRects()[0];
            if (!r || (!r.height && !r.top && !r.left)) continue;
            if (
              lineTop === null ||
              (backward ? r.top > lineTop + 2 : r.top < lineTop - 2)
            ) {
              lineTop = r.top;
              bestDist = Infinity;
            }
            if (Math.abs(r.top - lineTop) < 2) {
              const d = Math.abs(r.left - x);
              if (d < bestDist) {
                bestDist = d;
                bestNode = tn;
                bestOff = off;
              }
            }
          } catch {
            // ignore unmeasurable offset
          }
        }
      }
      const exact = bestNode && modelPt(bestNode, bestOff);
      if (exact) return exact;
    }
    return candidate ?? edge;
  }

  private createActions(entry: Entry): ExternalTextActions {
    return {
      composition: (phase) => {
        if (EDITORS_IN_OFFSET_AT.has(this.editor)) return;
        if (phase === 'end') {
          this.endComposition(entry, true);
          return;
        }
        if (
          phase === 'start' &&
          this.check(entry, entry.state.version, 'reset')
        ) {
          entry.comp = {
            baseSel: entry.state.selection ?? { anchor: 0, focus: 0 },
            baseText: entry.state.text,
            dirty: false,
          };
        }
      },

      deleteOut: ({ baseVersion, direction }) => {
        const binding = this.check(entry, baseVersion, 'reset');
        if (!binding) return;
        const back = direction === 'backward';
        const sel =
          back || direction === 'forward' ? this.readSelection() : null;
        if (
          !sel ||
          !isCollapsedSelection(sel) ||
          !pathEquals(sel.focus.path, binding.textPath) ||
          sel.focus.offset !== (back ? 0 : binding.text.text.length)
        ) {
          this.stale(entry);
          return;
        }
        const wasFocused = holdsFocusIn(entry.host);
        this.endComposition(entry, true);
        const hostIdx = binding.path[0] ?? 0;
        const nlIdx = back ? binding.text.text.indexOf('\n') : -1;
        const prevEnd =
          nlIdx >= 0 && hostIdx > 0
            ? getBlockLastPoint(this.editor, hostIdx - 1, this.normRoot)
            : null;
        const res = this.editor.tx(
          (tx) => {
            if (prevEnd) {
              const line = binding.text.text.slice(0, nlIdx);
              if (line) {
                textInsertAt(
                  tx,
                  { offset: prevEnd.offset, path: prevEnd.path },
                  line,
                  this.normRoot
                );
              }
              textDeleteAt(
                tx,
                { offset: 0, path: binding.textPath },
                nlIdx + 1,
                this.normRoot
              );
              tx.setSelection(this.selectionAt(prevEnd));
            } else {
              (back ? textDeleteBackward : textDeleteForward)(tx, {
                root: this.normRoot,
                unit: 'character',
              });
            }
          },
          { merge: false, origin: 'external-text:deleteOut' }
        );
        if (!res) {
          this.stale(entry);
          return;
        }
        if (wasFocused) {
          const selected = this.selectedEntry();
          if (selected) this.focusEntry(selected);
          else if (this.rootElement) {
            this.focusRootWithSel(this.rootElement, true);
          }
        }
      },

      dispatch: (input) => {
        const binding = this.check(entry, input.baseVersion, 'reset');
        if (!binding) return;
        const normalized =
          Array.isArray(input.changes) &&
          (input.intent !== 'composition' || entry.comp) &&
          DISPATCH_INTENTS.has(input.intent)
            ? normalizeChanges(input.changes, entry.state.text.length)
            : null;
        if (
          !normalized ||
          !validSelection(input.selection, normalized.length)
        ) {
          this.stale(entry);
          return;
        }
        const isComp = input.intent === 'composition';
        const isolate =
          input.intent === 'paste' ||
          input.intent === 'cut' ||
          input.intent === 'drop' ||
          entry.historyBoundary;
        entry.origin = {
          changes: normalized.changes,
          selection: { ...input.selection },
        };
        let landed: Commit | boolean | null = null;
        try {
          landed = this.applyChanges(
            binding.textPath,
            normalized.changes,
            input.selection,
            {
              merge: isolate ? false : undefined,
              origin: `external-text:${input.intent}`,
              save: !isComp,
              tags: [input.intent],
            }
          );
          if (landed) {
            if (isComp && entry.comp) entry.comp.dirty = true;
            else entry.historyBoundary = false;
          }
        } catch (error) {
          this.refresh(entry, true);
          throw error;
        } finally {
          entry.origin = null;
        }
        if (!landed) this.stale(entry);
      },

      history: (direction) => {
        if (
          (direction !== 'undo' && direction !== 'redo') ||
          !this.check(entry, entry.state.version, 'refresh')
        ) {
          return false;
        }
        this.endComposition(entry, true);
        const port = this.editor.getPort(HistoryReplayPort);
        return Boolean(port?.[direction]());
      },

      navigateOut: ({ baseVersion, direction, extend, x }) => {
        const binding = this.check(entry, baseVersion, 'allow');
        if (!binding) return;
        if (direction !== 'backward' && direction !== 'forward') {
          this.stale(entry);
          return;
        }
        const rawEdge = this.adjacentEdge(
          binding.path,
          direction === 'forward'
        );
        if (!rawEdge) return;
        const edge =
          typeof x === 'number' && Number.isFinite(x)
            ? this.resolveAdjacentPointAtX(rawEdge, direction, x)
            : rawEdge;
        const anchor = (extend && this.readSelection()?.anchor) || edge;
        this.endComposition(entry, true);
        this.rootFocusHold = null;
        this.rootElement?.focus({ preventScroll: true });
        this.select(
          anchor,
          edge,
          'external-text:navigateOut',
          extend ? 'anchor' : undefined
        );
        if (!extend) {
          this.assignHeldHiddenSelection(null);
          this.writeDOMSelection(edge);
        }
      },

      select: ({ baseVersion, selection }) => {
        const binding = this.check(entry, baseVersion, 'allow');
        if (!binding) return;
        if (!validSelection(selection, entry.state.text.length)) {
          this.stale(entry);
          return;
        }
        this.assignHeldHiddenSelection(null);
        this.select(
          { offset: selection.anchor, path: binding.textPath },
          { offset: selection.focus, path: binding.textPath },
          'external-text:select'
        );
      },

      yieldKey: (event) => {
        if (event && typeof event === 'object') YIELDED_KEYS.set(event, entry);
      },
    };
  }
}

const ExternalTextRuntimeContext = createContext<ExternalTextRuntime | null>(
  null
);

function EditableExternalTextHost<TConfig>({
  adapter,
  ariaLabel,
  config,
  contentDOM,
  elementKey,
  elementPath,
  remountVersion,
  runtime,
}: {
  readonly adapter: ExternalTextAdapter<TConfig>;
  readonly ariaLabel: string;
  readonly config: TConfig;
  readonly contentDOM: HTMLElement;
  readonly elementKey: NodeKey;
  readonly elementPath: Path;
  readonly remountVersion: number;
  readonly runtime: ExternalTextRuntime;
}): React.ReactElement {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const registrationRef = useRef<ExternalTextRegistration<TConfig> | null>(
    null
  );
  const latestPropsRef = useRef({ ariaLabel, config });

  useLayoutEffect(() => {
    const prevNext = contentDOM.nextSibling;
    const restoreParent =
      contentDOM.parentNode ??
      (contentDOM as { readonly __edLogicalParent?: HTMLElement | null })
        .__edLogicalParent ??
      null;
    if (restoreParent instanceof HTMLElement) {
      linkWidgetContentDOM(contentDOM, restoreParent);
    }
    contentDOM.remove();
    return () => {
      if (!restoreParent?.isConnected || contentDOM.parentNode) return;
      if (prevNext?.parentNode === restoreParent) prevNext.before(contentDOM);
      else restoreParent.append(contentDOM);
      runtime.flush();
    };
  }, [contentDOM, runtime]);

  useLayoutEffect(() => {
    latestPropsRef.current = { ariaLabel, config };
    registrationRef.current?.update(config, ariaLabel);
  }, [ariaLabel, config]);

  useLayoutEffect(() => {
    const hostEl = hostRef.current;
    if (!hostEl) {
      throw new Error('externalText must mount inside EditorContent.');
    }
    const mounted = runtime.register({
      adapter,
      ...latestPropsRef.current,
      elementKey,
      host: hostEl,
    });
    registrationRef.current = mounted;
    return () => {
      const hadFocus = holdsFocusIn(hostEl) || runtime.isFocusedHost(hostEl);
      registrationRef.current = null;
      mounted.destroy();
      if (hadFocus) runtime.handOffFocusAfterUnmount(hostEl);
    };
  }, [adapter, elementKey, remountVersion, runtime]);

  return (
    <span
      ref={hostRef}
      style={{ display: 'block' }}
      aria-label={ariaLabel}
      contentEditable={false}
      data-editor-external-text=""
      data-editor-external-text-path={elementPath.join(',')}
      data-foreign-surface="external-text"
      role="group"
      suppressContentEditableWarning
    />
  );
}

function EditableExternalText<TConfig = undefined>({
  adapter,
  ariaLabel,
  config,
  contentDOM,
  editor,
  element,
  elementKey,
  fallback,
  path,
  renderFallbackChildren,
  root,
}: {
  readonly adapter: ExternalTextAdapter<TConfig>;
  readonly ariaLabel: string;
  readonly config: TConfig;
  readonly contentDOM: HTMLElement | null;
  readonly editor: Editor;
  readonly element: ElementNode;
  readonly elementKey: NodeKey;
  readonly fallback?: (children: ReactNode) => ReactNode;
  readonly path: Path;
  readonly renderFallbackChildren: () => ReactNode;
  readonly root?: string;
}): ReactNode {
  if (typeof ariaLabel !== 'string' || !ariaLabel.trim()) {
    throw new Error('externalText requires a nonempty ariaLabel.');
  }
  const behavior = editor.state.schema.getElementBehavior(element.type);
  if (behavior.void || behavior.inline) {
    throw new Error(
      'externalText requires a nonvoid text-only block with min 1 holding exactly one Text. Render rich or partially marked children natively.'
    );
  }

  const runtime = useContext(ExternalTextRuntimeContext);
  const normRoot = normalizeRoot(root);
  const [, bumpTick] = useState(0);
  useLayoutEffect(() => {
    const bump = () => bumpTick((t) => t + 1);
    const u1 = editor.subscribeCommit((c) => {
      if (c.docChanged || c.sessionSwapped) bump();
    });
    const u2 = subscribeEditorViewState(editor, bump);
    return () => {
      u1();
      u2();
    };
  }, [editor]);

  const livePath =
    nodesPath(editor, elementKey, normRoot) ??
    nodesPath(editor, element, normRoot) ??
    path;
  const liveNode = nodeGet(editor, livePath, normRoot);
  const liveElement = liveNode && isElementNode(liveNode) ? liveNode : element;

  if (
    runtime &&
    contentDOM !== null &&
    isElementEligibleForExternalText(editor, liveElement, livePath, normRoot)
  ) {
    return createElement(EditableExternalTextHost<TConfig>, {
      adapter,
      ariaLabel,
      config,
      contentDOM,
      elementKey,
      elementPath: livePath,
      remountVersion: runtime.detachedVersion(elementKey),
      runtime,
    });
  }
  const fallbackChildren = renderFallbackChildren();
  return fallback ? fallback(fallbackChildren) : fallbackChildren;
}

const EXTERNAL_TEXT_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<HTMLElement, ExternalTextRuntime>();

const EXT_SCROLL_OV = /^(auto|scroll|overlay)$/;

function revealExternalText(ctx: {
  readonly el: HTMLElement;
  readonly marginTop: number;
  readonly normViewRoot: string | undefined;
  readonly origPortReveal?: (target: unknown, options?: unknown) => boolean;
  readonly resolvedScrollContainer?: HTMLElement | null;
  readonly runtime: ExternalTextRuntime;
  readonly target: unknown;
  readonly targetRoot: string | undefined;
}): boolean {
  const {
    el,
    marginTop,
    normViewRoot,
    origPortReveal,
    resolvedScrollContainer,
    runtime,
    target: revealTarget,
    targetRoot,
  } = ctx;
  let targetPath: Path | null = null;
  let extSel: ExternalTextSelection | null = null;
  if (Array.isArray(revealTarget) && typeof revealTarget[0] === 'number') {
    targetPath = revealTarget as Path;
    extSel = { anchor: 0, focus: 0 };
  } else if (isObj(revealTarget)) {
    const a = asObject(revealTarget.anchor) as
      | (Point & { root?: string })
      | undefined;
    const f = asObject(revealTarget.focus) as
      | (Point & { root?: string })
      | undefined;
    if (a && f && targetRoot === normViewRoot && Array.isArray(a.path)) {
      if (Array.isArray(f.path) && pathEquals(a.path, f.path)) {
        targetPath = a.path;
        extSel = { anchor: a.offset, focus: f.offset };
      } else if (runtime.hasEntryAtLeafPath(a.path)) {
        targetPath = a.path;
        extSel = { anchor: a.offset, focus: a.offset };
      }
    } else if (
      Array.isArray(revealTarget.path) &&
      typeof revealTarget.offset === 'number'
    ) {
      targetPath = revealTarget.path as Path;
      extSel = { anchor: revealTarget.offset, focus: revealTarget.offset };
    }
  }
  if (
    !targetPath?.length ||
    !extSel ||
    (!runtime.hasEntryAtLeafPath(targetPath) &&
      !(
        targetPath.length === 1 &&
        runtime.hasEntryAtLeafPath([targetPath[0], 0])
      ))
  ) {
    return false;
  }
  origPortReveal?.([targetPath[0]]);
  const rect = runtime.scrollIntoView(targetPath, extSel);
  if (!rect) return true;

  const win = el.ownerDocument.defaultView;
  let curTop = rect.top;
  let curBot = rect.bottom;
  const scrollers = new Set<HTMLElement>();
  if (
    resolvedScrollContainer &&
    resolvedScrollContainer !== el.ownerDocument.documentElement
  ) {
    scrollers.add(resolvedScrollContainer);
  }
  if (win?.getComputedStyle) {
    for (
      let cur: HTMLElement | null = el;
      cur &&
      cur !== el.ownerDocument.body &&
      cur !== el.ownerDocument.documentElement;
      cur = cur.parentElement
    ) {
      if (
        EXT_SCROLL_OV.test(win.getComputedStyle(cur).overflowY) &&
        cur.scrollHeight > cur.clientHeight + 1
      ) {
        scrollers.add(cur);
      }
    }
  }
  for (const s of scrollers) {
    const sr = s.getBoundingClientRect();
    const vTop = sr.top + s.clientTop + marginTop;
    const vBot = sr.top + s.clientTop + s.clientHeight;
    const delta =
      curTop < vTop
        ? -(vTop - curTop + 8)
        : curBot > vBot
          ? curBot - vBot + 8
          : 0;
    if (delta) {
      const prev = s.scrollTop;
      s.scrollTop = Math.max(0, prev + delta);
      const moved = s.scrollTop - prev;
      curTop -= moved;
      curBot -= moved;
    }
  }
  if (win) {
    if (curTop < marginTop) win.scrollBy(0, -(marginTop - curTop + 8));
    else if (curBot > win.innerHeight) {
      win.scrollBy(0, curBot - win.innerHeight + 8);
    }
  }
  return true;
}

function attachExternalTextReveal(view: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
}): () => void {
  const runtime = EXTERNAL_TEXT_RUNTIMES.get(view.editable);
  const domPortObj = view.editor.getPort(DOMHostPort);
  if (
    !runtime ||
    !domPortObj ||
    (domPortObj.root?.() !== view.editable &&
      domPortObj.editable?.() !== view.editable)
  ) {
    return () => {};
  }
  const normViewRoot = normalizeRoot(view.root);
  const resolveTargetRoot = (target: unknown) => {
    const rec = asObject(target);
    const anchor = asObject(rec?.anchor);
    return normalizeRoot(
      asString(rec?.root) ??
        asString(anchor?.root) ??
        asString(asObject(rec?.focus)?.root)
    );
  };
  const origReveal = domPortObj.reveal;
  const origScroll = domPortObj.scrollIntoView;
  const wrappedReveal = origReveal
    ? (target: unknown, opts?: unknown) =>
        revealExternalText({
          el: view.editable,
          marginTop: 0,
          normViewRoot,
          origPortReveal: origReveal,
          resolvedScrollContainer: view.scrollContainer,
          runtime,
          target,
          targetRoot: resolveTargetRoot(target),
        }) || origReveal(target, opts)
    : undefined;
  const wrappedScroll = origScroll
    ? (target?: unknown, opts?: unknown) => {
        const scrollMargin = asObject(asObject(opts)?.scrollMargin);
        const marginTop =
          typeof scrollMargin?.top === 'number' ? scrollMargin.top : 0;
        if (
          revealExternalText({
            el: view.editable,
            marginTop,
            normViewRoot,
            origPortReveal: origReveal,
            resolvedScrollContainer: view.scrollContainer,
            runtime,
            target,
            targetRoot: resolveTargetRoot(target),
          })
        ) {
          return () => {};
        }
        return origScroll(target, opts as any);
      }
    : undefined;
  if (wrappedReveal) Object.assign(domPortObj, { reveal: wrappedReveal });
  if (wrappedScroll) {
    Object.assign(domPortObj, { scrollIntoView: wrappedScroll });
  }
  return () => {
    if (wrappedReveal && domPortObj.reveal === wrappedReveal) {
      Object.assign(domPortObj, { reveal: origReveal });
    }
    if (wrappedScroll && domPortObj.scrollIntoView === wrappedScroll) {
      Object.assign(domPortObj, { scrollIntoView: origScroll });
    }
  };
}

export const externalTextHost = {
  EditableExternalText,
  ExternalTextRuntime,
  ExternalTextRuntimeContext,
  attachReveal: attachExternalTextReveal,
  createBridge: (editor: Editor, root?: string) => {
    const real = new ExternalTextRuntime(editor, root);
    const bridge = {
      bindMount(
        el: HTMLElement,
        foreignSurfaces: ForeignSurfaceRegistry,
        handle: MountedEditorHandle,
        ro: boolean,
        onCleanup: (fn: () => void) => void
      ) {
        onCleanup(real.attach(el, foreignSurfaces));
        real.setReadOnly(ro);
        real.setHandle(handle);
        onCleanup(editor.subscribeCommit((commit) => real.commit(commit)));
        onCleanup(subscribeEditorViewState(editor, () => real.refreshAll()));
      },
      host: externalTextHost,
      real,
      skipLeaf: (path: Path) => real.hasEntryAtLeafPath(path),
      wrap: (node: React.ReactElement) =>
        createElement(
          LazyExternalTextBridgeContext.Provider,
          { value: bridge },
          node
        ),
    };
    return bridge;
  },
};
