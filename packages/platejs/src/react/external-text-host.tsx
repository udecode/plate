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
} from '../core';
import { isObj } from '../core/plugin-utils';
import {
  type ForeignSurfaceRegistry,
  fromDOMPoint,
  getContentContainer,
  isComposingKeyEvent,
  type MountedEditorHandle,
  readDOMSelectionRange,
  resolveLeafTextNode,
  writeDOMSelectionPoints,
} from '../dom';
import { comparePoints, orderedSelectionPoints } from '../dom/input-helpers';
import {
  findFirstLeafPath,
  findLastLeafPoint,
  getBlockFirstPoint,
  getBlockLastPoint,
} from '../dom/input/root-helpers';
import { readCaretAt } from '../view-stages/view-interactions';

export type ExternalTextChange = Readonly<{
  from: number;
  insert: string;
  to: number;
}>;

export type ExternalTextSelection = Readonly<{
  anchor: number;
  focus: number;
}>;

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

export type ExternalTextOptions<TConfig = undefined> = Readonly<{
  adapter: ExternalTextAdapter<TConfig>;
  ariaLabel: string;
  fallback?: (children: ReactNode) => ReactNode;
}> &
  (undefined extends TConfig
    ? Readonly<{ config?: TConfig }>
    : Readonly<{ config: TConfig }>);

export interface ExternalTextMetrics {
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
  composing: boolean;
  compositionBaseSelection: ExternalTextSelection | null;
  compositionBaseText: string | null;
  compositionDirty: boolean;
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

const EMPTY_DECORATIONS: readonly ExternalTextDecoration[] = Object.freeze([]);
const EMPTY_CHANGES: readonly ExternalTextChange[] = Object.freeze([]);

const NATIVE_KEYS = new Set([
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'Backspace',
  'Copy',
  'Cut',
  'Dead',
  'Delete',
  'End',
  'Home',
  'Insert',
  'PageDown',
  'PageUp',
  'Paste',
  'Process',
  'Redo',
  'Tab',
  'Undo',
  'Unidentified',
]);
const MODIFIER_KEYS = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Fn',
  'FnLock',
  'Hyper',
  'Meta',
  'NumLock',
  'OS',
  'ScrollLock',
  'Shift',
  'Super',
  'Symbol',
  'SymbolLock',
]);
const COMMAND_KEYS = new Set(['a', 'c', 'v', 'x', 'y', 'z']);
const COMMAND_CODES = new Set(['KeyA', 'KeyC', 'KeyV', 'KeyX', 'KeyY', 'KeyZ']);
const NAMED_KEY = /^[A-Z][\dA-Za-z]+$/;
const YIELDED_KEYS = new WeakMap<KeyboardEvent, Entry>();
const EDITORS_IN_OFFSET_AT = new WeakSet<object>();

const isApplePlatform = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  const plat =
    (navigator as { readonly userAgentData?: { readonly platform?: string } })
      .userAgentData?.platform ??
    navigator.platform ??
    navigator.userAgent ??
    '';
  return /mac|iphone|ipad|ipod/i.test(plat);
};

const normalizeRoot = (root: string | null | undefined): string | undefined =>
  !root || root === 'main' ? undefined : root;

const isExternalTarget = (target: EventTarget | null) =>
  target instanceof Element &&
  Boolean(target.closest('[data-foreign-surface="external-text"]'));

const atExportedCaret = (selection: Selection, held: HeldHiddenSelection) =>
  selection.anchorNode === held.exportedDomNode &&
  selection.anchorOffset === held.exportedDomOffset &&
  selection.focusNode === held.exportedDomNode &&
  selection.focusOffset === held.exportedDomOffset;

const focusedElementOnPage = (node: Node | null): Element | null => {
  const doc =
    node?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  if (!doc) return null;
  let active: Element | null = doc.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
};

const containsShadowAware = (container: Node, node: Node | null): boolean => {
  let target = node;
  while (target) {
    if (container.contains(target)) return true;
    const root = target.getRootNode();
    if (!(root instanceof ShadowRoot)) break;
    target = root.host;
  }
  return false;
};

const holdsFocusIn = (host: HTMLElement): boolean =>
  containsShadowAware(host, focusedElementOnPage(host));

const isInactiveFocus = (doc: Document, settled: Element | null): boolean =>
  !settled || settled === doc.body || settled === doc.documentElement;

const isNativeTextKey = (event: KeyboardEvent, appleHost: boolean): boolean => {
  const { code, ctrlKey, key, metaKey } = event;
  if (isComposingKeyEvent(event)) return true;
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
  const command = ctrlKey || metaKey;
  if (key === 'Enter') return !command;
  if (NAMED_KEY.test(key)) return false;
  if (!command || (!metaKey && event.getModifierState?.('AltGraph'))) {
    return true;
  }
  if (/^[a-z]$/i.test(key)) return COMMAND_KEYS.has(key.toLowerCase());
  return COMMAND_CODES.has(code);
};

const sameSelection = (
  a: ExternalTextSelectionState | null,
  b: ExternalTextSelectionState | null
): boolean =>
  a === b ||
  Boolean(
    a && b && a.anchor === b.anchor && a.focus === b.focus && a.mode === b.mode
  );

const sameDecorationAttributes = (
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => {
      if (!Object.hasOwn(b, key)) return false;
      const left = a[key];
      const right = b[key];
      return (
        left === right ||
        (isObj(left) &&
          isObj(right) &&
          !Array.isArray(left) &&
          !Array.isArray(right) &&
          sameDecorationAttributes(left, right))
      );
    })
  );
};

const sameDecorations = (
  a: readonly ExternalTextDecoration[],
  b: readonly ExternalTextDecoration[]
): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      x.key !== y.key ||
      x.start !== y.start ||
      x.end !== y.end ||
      !sameDecorationAttributes(x.attributes, y.attributes)
    ) {
      return false;
    }
  }
  return true;
};

const validSelection = (
  selection: ExternalTextSelection,
  length: number
): boolean =>
  Boolean(
    selection &&
    Number.isSafeInteger(selection.anchor) &&
    Number.isSafeInteger(selection.focus) &&
    selection.anchor >= 0 &&
    selection.anchor <= length &&
    selection.focus >= 0 &&
    selection.focus <= length
  );

const normalizeChanges = (
  changes: readonly ExternalTextChange[],
  length: number
): { changes: ExternalTextChange[]; length: number } | null => {
  const result: ExternalTextChange[] = [];
  let previousTo = 0;
  let afterLength = length;
  for (const change of changes) {
    if (
      !change ||
      !Number.isSafeInteger(change.from) ||
      !Number.isSafeInteger(change.to) ||
      change.from < previousTo ||
      change.to < change.from ||
      change.to > length ||
      typeof change.insert !== 'string'
    ) {
      return null;
    }
    previousTo = change.to;
    afterLength += change.insert.length - (change.to - change.from);
    if (change.from === change.to && change.insert.length === 0) continue;
    const previous = result.at(-1);
    if (previous?.to === change.from) {
      result[result.length - 1] = {
        from: previous.from,
        insert: previous.insert + change.insert,
        to: change.to,
      };
    } else {
      result.push({ from: change.from, insert: change.insert, to: change.to });
    }
  }
  return { changes: result, length: afterLength };
};

const applyChangesToString = (
  text: string,
  changes: readonly ExternalTextChange[]
): string => {
  if (changes.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const ch of changes) {
    out += text.slice(cursor, ch.from) + ch.insert;
    cursor = ch.to;
  }
  out += text.slice(cursor);
  return out;
};

const computeMinimalPatch = (
  before: string,
  after: string
): readonly ExternalTextChange[] => {
  if (before === after) return EMPTY_CHANGES;
  let from = 0;
  let to = before.length;
  let end = after.length;
  while (from < to && from < end && before[from] === after[from]) from += 1;
  while (to > from && end > from && before[to - 1] === after[end - 1]) {
    to -= 1;
    end -= 1;
  }
  return [{ from, insert: after.slice(from, end), to }];
};

const reportExternalTextError = (cause: unknown): void => {
  const reportFn = (
    globalThis as { readonly reportError?: (error: unknown) => void }
  ).reportError;
  if (typeof reportFn === 'function') {
    try {
      reportFn(cause);
      return;
    } catch {
      // Fall through to console.error
    }
  }
  globalThis.console?.error(cause);
};

const getAuthoredPort = (editor: Editor): AuthoredPortExtended | undefined =>
  editor.getPort(AuthoredPolicyPort);

const getAuthoredViewSignature = (editor: Editor): string => {
  const port = getAuthoredPort(editor);
  if (!port) return '';
  const vm = port.getViewMode?.() ?? 'raw';
  const mode = port.getMode?.() ?? 'editing';
  return `${vm}:${mode}`;
};

const isAuthoredPreviewMode = (editor: Editor): boolean => {
  const vm = getAuthoredPort(editor)?.getViewMode?.();
  return vm === 'accepted' || vm === 'proposed';
};

const nodeHasAuthoredMarks = (node: Descendant): boolean => {
  const { authored, suggestion } = node;
  return (
    (Array.isArray(authored) ? authored.length > 0 : isObj(authored)) ||
    suggestion === true ||
    Object.keys(node).some((key) => key.startsWith('suggestion_') && node[key])
  );
};

const isElementEligibleForExternalText = (
  editor: Editor,
  element: ElementNode,
  path: Path,
  normRoot: string | undefined
): boolean => {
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
};

const assertExternalTextSchema = (
  editor: Editor,
  element: ElementNode
): void => {
  const behavior = editor.kit.schema.getElementBehavior(element.type);
  if (behavior.void || behavior.inline) {
    throw new Error(
      'externalText requires a nonvoid text-only block with min 1 holding exactly one Text. Render rich or partially marked children natively.'
    );
  }
};

const findFirstLeafPoint = (
  nodes: readonly Descendant[],
  prefix: Path = []
): Point | null => {
  const path = findFirstLeafPath(nodes, prefix);
  return path ? { offset: 0, path } : null;
};

const moveLineOffsetInText = (
  text: string,
  offset: number,
  direction: 'down' | 'up'
): number | null => {
  const clamped = Math.max(0, Math.min(text.length, offset));
  const curLineStart = text.lastIndexOf('\n', clamped - 1) + 1;
  const col = clamped - curLineStart;
  if (direction === 'up') {
    if (curLineStart === 0) return null;
    const prevLineEnd = curLineStart - 1;
    const prevLineStart = text.lastIndexOf('\n', prevLineEnd - 1) + 1;
    return Math.min(prevLineEnd, prevLineStart + col);
  }
  const curLineEnd = text.indexOf('\n', clamped);
  if (curLineEnd === -1) return null;
  const nextLineStart = curLineEnd + 1;
  const nextLineEndIdx = text.indexOf('\n', nextLineStart);
  const nextLineEnd = nextLineEndIdx === -1 ? text.length : nextLineEndIdx;
  return Math.min(nextLineEnd, nextLineStart + col);
};

function patchesFromSteps(
  steps: readonly Step[],
  before: string,
  after: string,
  path: Path,
  root?: string
): readonly ExternalTextChange[] {
  let patch: ExternalTextChange | undefined;
  for (const step of steps) {
    if (
      step.kind !== 'spliceText' ||
      normalizeRoot(step.root) !== root ||
      !pathEquals(step.path, path)
    ) {
      continue;
    }
    if (patch) return computeMinimalPatch(before, after);
    patch = {
      from: step.offset,
      insert: step.insert,
      to: step.offset + step.removed.length,
    };
  }
  if (
    patch &&
    patch.from >= 0 &&
    patch.to <= before.length &&
    applyChangesToString(before, [patch]) === after
  ) {
    return [patch];
  }
  return computeMinimalPatch(before, after);
}

export class ExternalTextRuntime {
  private readonly editor: Editor;
  private readonly normRoot: string | undefined;
  private readonly entries = new Map<NodeKey, Entry>();
  private readonly byText = new Map<NodeKey, Entry>();
  private readonly detachedVersions = new Map<NodeKey, number>();
  private readonly appleHost = isApplePlatform();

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
    projectedInsertedCodeUnits: 0,
    resets: 0,
    staleWrites: 0,
    updates: 0,
    validationVisits: 0,
    visitedChangeSections: 0,
    visitedEntries: 0,
    visitedNodeKeys: 0,
  };

  constructor(editor: Editor, root: string | undefined) {
    this.editor = editor;
    this.normRoot = normalizeRoot(root);
  }

  attach(el: HTMLElement, foreignSurfaces: ForeignSurfaceRegistry): () => void {
    this.detachRootListeners();
    this.rootElement = el;
    this.foreignSurfaces = foreignSurfaces;
    const doc = el.ownerDocument;
    const controller = new AbortController();
    const { signal } = controller;
    const capture = { capture: true, signal };
    const clearTab = () => this.clearTabPending();
    doc.addEventListener(
      'keydown',
      (event) => {
        if (
          event.key !== 'Tab' ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        ) {
          return;
        }
        clearTab();
        this.pendingTabEvent = event;
        this.tabFocusTimer = setTimeout(clearTab, 0);
      },
      capture
    );
    doc.addEventListener('keyup', clearTab, capture);
    doc.addEventListener('pointerdown', clearTab, capture);

    for (const entry of this.entries.values()) {
      this.syncEntryForeignSurface(entry);
    }

    el.addEventListener('focus', () => this.updateTabFocusHold(), { signal });
    el.addEventListener(
      'blur',
      () => {
        this.rootFocusHold = null;
      },
      { signal }
    );
    el.addEventListener(
      'pointerdown',
      ({ target }) => {
        if (isExternalTarget(target)) {
          this.pointerDownOutsideExternal = false;
          return;
        }
        this.pointerDownOutsideExternal = true;
        this.lastDetachedFocusedHost = null;
        this.lastHandedOffFocusedHost = null;
        if (!this.focused) return;
        const active = focusedElementOnPage(el);
        const isOtherForeign =
          target instanceof Element &&
          Boolean(target.closest('[data-foreign-surface]'));
        if (
          active instanceof HTMLElement &&
          active !== el &&
          containsShadowAware(this.focused.host, active)
        ) {
          active.blur();
          if (!isOtherForeign) {
            el.focus({ preventScroll: true });
          }
        }
        this.focused = null;
        this.rootFocusHold = null;
      },
      capture
    );
    const onPointerEnd = () => {
      this.pointerDownOutsideExternal = false;
    };
    el.addEventListener(
      'keydown',
      (ev) => this.handleEditableKeyDown(ev),
      capture
    );
    el.addEventListener(
      'beforeinput',
      (ev) => this.handleEditableBeforeInput(ev),
      capture
    );
    el.addEventListener(
      'compositionstart',
      (ev) => this.handleEditableCompositionStart(ev),
      capture
    );
    el.addEventListener(
      'compositionend',
      (ev) => this.handleEditableCompositionEnd(ev),
      capture
    );
    doc.addEventListener(
      'selectionchange',
      (ev) => this.handleDocumentSelectionChange(ev),
      capture
    );
    doc.addEventListener('pointerup', onPointerEnd, capture);
    doc.addEventListener('pointercancel', onPointerEnd, capture);

    const extMetricsSym = Symbol.for('platejs.vnext.getExternalTextMetrics');
    const elMetricsHost = el as unknown as Record<symbol, unknown>;
    const prevElExtMetrics = elMetricsHost[extMetricsSym];
    elMetricsHost[extMetricsSym] = () => this.metrics();
    this.disposeRootListeners = () => {
      if (prevElExtMetrics === undefined) {
        delete elMetricsHost[extMetricsSym];
      } else {
        elMetricsHost[extMetricsSym] = prevElExtMetrics;
      }

      this.pointerDownOutsideExternal = false;
      controller.abort();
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
    if (!entry && path.length > 0) {
      const node = this.editor.read.node(path, this.normRoot);
      const key =
        (node ? this.editor.read.key(node, this.normRoot) : null) ??
        this.editor.read.key(path, this.normRoot);
      const direct = key !== null ? this.entries.get(key) : undefined;
      if (direct?.active && direct.view && !direct.invalid) {
        entry = direct;
      } else {
        entry = this.findEntryAtBlockIndex(path[0]);
      }
    }
    if (!entry || !entry.active || !entry.view || entry.invalid) {
      return null;
    }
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
    const entry = this.entries.get(elementKey);
    return Boolean(entry?.active);
  }

  detachedVersion(elementKey: NodeKey): number {
    return this.detachedVersions.get(elementKey) ?? 0;
  }

  metrics(): ExternalTextMetrics {
    return {
      ...this.counters,
      viewCount: this.entries.size,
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

  private readEntryDecorations(
    leaf: TextNode,
    textPath: Path
  ): readonly ExternalTextDecoration[] {
    const mapDecos =
      this.decorationsByLeafPath.get(textPath.join(',')) ?? EMPTY_DECORATIONS;
    const runtimeDecos = this.runtimeDecorationReader
      ? this.runtimeDecorationReader(leaf, textPath)
      : EMPTY_DECORATIONS;
    if (runtimeDecos.length === 0) return mapDecos;
    if (mapDecos.length === 0) return runtimeDecos;
    return [...mapDecos, ...runtimeDecos];
  }

  refreshAll(): void {
    for (const entry of [...this.entries.values()]) {
      this.refresh(entry);
    }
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
      authoredSig: getAuthoredViewSignature(this.editor),
      callbackFailureRevision: 0,
      composing: false,
      compositionBaseSelection: null,
      compositionBaseText: null,
      compositionDirty: false,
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
      entry.view = (adapter as ExternalTextAdapter<unknown>).mount({
        actions: this.createActions(entry),
        host,
        state: entry.state,
      });
      if (
        !entry.view ||
        typeof entry.view.destroy !== 'function' ||
        typeof entry.view.focus !== 'function' ||
        typeof entry.view.update !== 'function'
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

  private readSelection() {
    const sel = this.editor.read.selection();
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
    if (!root) return null;
    const domSel = root.ownerDocument.getSelection();
    if (!domSel) return null;
    const direction = comparePoints(anchor, focus);
    const start = this.resolveNativeDOMPoint(anchor);
    const end = direction === 0 ? start : this.resolveNativeDOMPoint(focus);
    if (!start || !end) return null;
    this.suppressLocalSelectionChange = true;
    try {
      writeDOMSelectionPoints(domSel, start[0], start[1], end[0], end[1], {
        backward: direction > 0,
        collapseWhenEqual: true,
        doc: root.ownerDocument,
      });
    } finally {
      this.suppressLocalSelectionChange = false;
    }
    return start;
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
    if (focusedElementOnPage(root) !== root) {
      root.focus({ preventScroll: true });
    }
    const selection = root.isConnected && this.readSelection();
    if (selection) this.writeDOMSelection(selection.anchor, selection.focus);
  }

  handOffFocusAfterUnmount(host: HTMLElement): void {
    const blurEpochAtHandoff = this.blurEpoch;
    this.lastHandedOffFocusedHost = host;
    this.lastHandedOffBlurEpoch = blurEpochAtHandoff;
    const doc = host.ownerDocument;
    const restore = () => {
      const root = this.rootElement;
      if (!root?.isConnected) return;
      if (this.blurEpoch !== blurEpochAtHandoff) return;
      this.restoreFocus(host, root);
    };
    restore();
    queueMicrotask(() => {
      queueMicrotask(restore);
    });
    const win = doc.defaultView;
    if (win && typeof win.requestAnimationFrame === 'function') {
      if (this.focusRestoreRafId !== null) {
        this.focusRestoreWin?.cancelAnimationFrame?.(this.focusRestoreRafId);
      }
      this.focusRestoreWin = win;
      this.focusRestoreRafId = win.requestAnimationFrame(() => {
        this.focusRestoreRafId = null;
        this.focusRestoreWin = null;
        if (this.blurEpoch !== blurEpochAtHandoff) return;
        const root = this.rootElement;
        if (!root?.isConnected) return;
        if (!isInactiveFocus(doc, focusedElementOnPage(root))) return;
        restore();
      });
    }
  }

  commit(commit: Commit): void {
    if (this.entries.size === 0) return;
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
          entry.composing || entry.invalid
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

    // Reconcile focus & held hidden-end selection after commit
    this.reconcilePostCommitSelection(commit);
  }

  destroy(): void {
    if (this.focusRestoreRafId !== null) {
      this.focusRestoreWin?.cancelAnimationFrame?.(this.focusRestoreRafId);
      this.focusRestoreRafId = null;
      this.focusRestoreWin = null;
    }
    this.rootFocusHold = null;
    this.lastDetachedFocusedHost = null;
    this.lastHandedOffFocusedHost = null;
    this.assignHeldHiddenSelection(null);
    this.pendingImeHeldSelection = null;
    this.clearShiftExtendTimer();
    this.detachRootListeners();
    for (const entry of [...this.entries.values()]) {
      this.remove(entry);
    }
    this.mountedHandle = null;
    this.foreignSurfaces = null;
    this.rootElement = null;
  }

  private detachRootListeners(): void {
    this.disposeRootListeners?.();
    this.disposeRootListeners = null;
  }

  private clearTabPending(): void {
    this.pendingTabEvent = null;
    if (this.tabFocusTimer !== null) {
      clearTimeout(this.tabFocusTimer);
      this.tabFocusTimer = null;
    }
  }

  private updateTabFocusHold(): void {
    // A view can restore its caret during either focus or focusin.
    const pending = this.pendingTabEvent;
    this.rootFocusHold =
      pending &&
      !pending.defaultPrevented &&
      this.rootElement &&
      focusedElementOnPage(this.rootElement) === this.rootElement
        ? this.selectedEntry()
        : null;
  }

  private clearShiftExtendTimer(): void {
    if (this.pendingShiftTimer !== null) {
      clearTimeout(this.pendingShiftTimer);
      this.pendingShiftTimer = null;
    }
  }

  private syncEntryForeignSurface(entry: Entry): void {
    entry.disposeForeign?.();
    entry.disposeForeign = null;
    if (!entry.active) return;
    entry.host.setAttribute('data-foreign-surface', 'external-text');
    if (this.foreignSurfaces) {
      entry.disposeForeign = this.foreignSurfaces.register({
        element: entry.host,
        kind: 'external-text',
        onFocusRequest: () => {
          this.focusEntry(entry);
        },
      });
    }
  }

  private attachHostListeners(entry: Entry): void {
    const { host } = entry;
    const controller = new AbortController();
    const { signal } = controller;
    host.addEventListener(
      'focusin',
      () => this.focusChanged(entry, true, null),
      { signal }
    );
    host.addEventListener(
      'focusout',
      (ev) => this.focusChanged(entry, false, ev.relatedTarget),
      { signal }
    );
    host.addEventListener(
      'keydown',
      (ev) => {
        ev.stopPropagation();
        if (YIELDED_KEYS.get(ev) !== entry) return;
        YIELDED_KEYS.delete(ev);
        if (this.yieldable(entry, ev)) this.deliverYieldedKey(entry, ev);
      },
      { signal }
    );
    const stop = (ev: Event) => ev.stopPropagation();
    for (const name of [
      'beforeinput',
      'input',
      'dragover',
      'dragstart',
      'dragend',
      'compositionstart',
      'compositionupdate',
      'compositionend',
    ]) {
      host.addEventListener(name, stop, { signal });
    }
    entry.disposeHostListeners = () => controller.abort();
  }

  private readBinding(elementKey: NodeKey): ExternalTextBinding | null {
    const path = this.editor.read.nodes.path(elementKey, this.normRoot);
    if (!path) return null;
    const node = this.editor.read.node(path, this.normRoot);
    if (!node || !isElementNode(node)) return null;
    if (node.children.length !== 1) return null;
    const child = node.children[0];
    if (!isTextNode(child)) return null;
    const textPath: Path = [...path, 0];
    const textKey =
      this.editor.read.key(child, this.normRoot) ??
      this.editor.read.key(textPath, this.normRoot);
    if (textKey === null) return null;
    const behavior = this.editor.kit.schema.getElementBehavior(node.type);
    return {
      path,
      readOnly: Boolean(behavior.readOnly),
      text: child,
      textKey,
      textPath,
    };
  }

  private isReadOnly(binding: ExternalTextBinding): boolean {
    return (
      this.readOnly ||
      this.editor.read.readOnly() ||
      binding.readOnly ||
      isAuthoredPreviewMode(this.editor)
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
      const len = text.text.length;
      const localStart: Point = { offset: 0, path: textPath };
      const localEnd: Point = { offset: len, path: textPath };
      const backward = comparePoints(sel.anchor, sel.focus) > 0;
      const [selStart, selEnd] = backward
        ? [sel.focus, sel.anchor]
        : [sel.anchor, sel.focus];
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

  private refresh(entry: Entry, reset = false, force = false): void {
    if (!entry.active) return;
    const binding = this.readBinding(entry.elementKey);
    if (!binding) {
      this.detach(entry);
      return;
    }
    const state = this.readState(entry, binding);
    const needReset = reset || entry.invalid || state.text !== entry.state.text;
    this.deliver(entry, state, needReset ? null : EMPTY_CHANGES, force);
  }

  private deliver(
    entry: Entry,
    state: ExternalTextState<unknown>,
    changes: readonly ExternalTextChange[] | null,
    force = false
  ): boolean {
    if (!entry.active || !entry.view) return false;
    const { view } = entry;
    const endedComposition = state.readOnly && entry.composing;
    const deliveredChanges = endedComposition ? null : changes;
    if (deliveredChanges === null || state.readOnly) {
      this.endComposition(entry, false);
    }

    const previous = entry.state;
    const authoredSig = getAuthoredViewSignature(this.editor);
    if (
      !force &&
      authoredSig === entry.authoredSig &&
      deliveredChanges !== null &&
      deliveredChanges.length === 0 &&
      state.text === previous.text &&
      state.config === previous.config &&
      state.readOnly === previous.readOnly &&
      sameDecorations(state.decorations, previous.decorations) &&
      sameSelection(state.selection, previous.selection)
    ) {
      return true;
    }

    if (deliveredChanges === null) {
      this.counters.resets += 1;
    } else {
      this.counters.patches += deliveredChanges.length;
    }
    this.counters.updates += 1;

    const next = Object.freeze({ ...state, version: previous.version + 1 });
    const { callbackFailureRevision } = entry;
    const accepted = this.call(entry, () =>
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
    entry.authoredSig = authoredSig;
    entry.invalid = false;
    return true;
  }

  private call(entry: Entry, fn: () => void): boolean {
    const previous = entry.inCallback;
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
      entry.inCallback = previous;
    }
  }

  private detach(entry: Entry): void {
    const { host } = entry;
    const hadFocus =
      entry.active &&
      (holdsFocusIn(host) ||
        this.focused === entry ||
        this.lastDetachedFocusedHost === host);
    if (hadFocus) {
      this.lastDetachedFocusedHost = host;
    }
    this.detachedVersions.set(
      entry.elementKey,
      (this.detachedVersions.get(entry.elementKey) ?? 0) + 1
    );
    this.remove(entry);
    if (hadFocus) {
      this.handOffFocusAfterUnmount(host);
    }
  }

  private remove(entry: Entry): void {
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
    this.endComposition(entry, false);
    if (entry.disposeHostListeners) {
      this.call(entry, entry.disposeHostListeners);
      entry.disposeHostListeners = null;
    }
    if (entry.disposeForeign) {
      this.call(entry, entry.disposeForeign);
      entry.disposeForeign = null;
    }
    const { view } = entry;
    if (view) {
      this.call(entry, () => view.destroy());
    }
    entry.view = null;
  }

  private focusChanged(
    entry: Entry,
    focused: boolean,
    relatedTarget: EventTarget | null
  ): void {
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

    const previous = this.focused;
    this.focused = focused
      ? entry
      : this.focused === entry
        ? null
        : this.focused;
    if (previous && previous !== this.focused) {
      this.refresh(previous);
    }
    this.refresh(entry);
  }

  private applyChanges(
    path: Path,
    changes: readonly ExternalTextChange[],
    selection: ExternalTextSelection,
    options: Parameters<Editor['tx']>[1]
  ) {
    return this.editor.tx((tx) => {
      for (let i = changes.length - 1; i >= 0; i--) {
        const { from, to, insert } = changes[i];
        if (to > from) tx.deleteText(path, from, to - from, this.normRoot);
        if (insert) tx.insertText(path, from, insert, this.normRoot);
      }
      tx.setSelection(
        this.selectionAt(
          { offset: selection.anchor, path },
          { offset: selection.focus, path }
        )
      );
    }, options);
  }

  private endComposition(entry: Entry, coalesceHistory: boolean): void {
    if (!entry.composing) return;
    const baseText = entry.compositionBaseText;
    const baseSel = entry.compositionBaseSelection;
    const dirty = entry.compositionDirty;

    entry.composing = false;
    entry.compositionBaseText = null;
    entry.compositionBaseSelection = null;
    entry.compositionDirty = false;
    entry.historyBoundary = true;
    if (
      !coalesceHistory ||
      !dirty ||
      baseText === null ||
      !entry.active ||
      baseText === entry.state.text
    ) {
      return;
    }
    const binding = this.readBinding(entry.elementKey);
    if (!binding) return;
    const {
      textPath,
      text: { text },
    } = binding;
    const finalSelection = entry.state.selection ?? {
      anchor: text.length,
      focus: text.length,
    };
    entry.suppressCoalesce = true;
    try {
      // Restore the composition base without recording it, so undo sees one edit.
      this.applyChanges(
        textPath,
        [{ from: 0, to: text.length, insert: baseText }],
        baseSel ?? { anchor: 0, focus: 0 },
        { origin: 'external-text:composition-coalesce', save: false }
      );
      this.applyChanges(
        textPath,
        computeMinimalPatch(baseText, text),
        finalSelection,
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

  private stale(entry: Entry): void {
    this.counters.staleWrites += 1;
    if (entry.active && !entry.inCallback) {
      this.refresh(entry, true);
    }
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
    if (
      !entry.active ||
      entry.inCallback ||
      !entry.view ||
      !entry.host.isConnected ||
      (this.rootElement && !containsShadowAware(this.rootElement, entry.host))
    ) {
      this.stale(entry);
      return null;
    }
    const binding = this.readBinding(entry.elementKey);
    if (
      !binding ||
      binding.textKey !== entry.textKey ||
      binding.text.text !== entry.state.text ||
      getAuthoredViewSignature(this.editor) !== entry.authoredSig ||
      entry.invalid ||
      version !== entry.state.version
    ) {
      this.stale(entry);
      return null;
    }
    if (readOnlyPolicy !== 'allow' && this.isReadOnly(binding)) {
      if (readOnlyPolicy === 'reset') {
        this.refresh(entry, true);
      } else if (!entry.state.readOnly) {
        this.refresh(entry);
      }
      return null;
    }
    return binding;
  }

  private selectedEntry(): Entry | null {
    const sel = this.readSelection();
    return sel && pathEquals(sel.anchor.path, sel.focus.path)
      ? this.entryAtTextPath(sel.focus.path)
      : null;
  }

  private entryAtTextPath(path: Path): Entry | null {
    const node = this.editor.read.node(path, this.normRoot);
    if (!node) return null;
    const key =
      this.editor.read.key(node, this.normRoot) ??
      this.editor.read.key(path, this.normRoot);
    const entry = key !== null ? this.byText.get(key) : undefined;
    return entry?.active && entry.view && !entry.invalid ? entry : null;
  }

  private focusEntry(entry: Entry): boolean {
    if (!entry.active || !entry.view || entry.invalid) return false;
    const { view } = entry;
    if (!holdsFocusIn(entry.host) && !this.call(entry, () => view.focus())) {
      return false;
    }
    if (!holdsFocusIn(entry.host)) return false;
    this.focusChanged(entry, true, null);
    return !entry.invalid;
  }

  private yieldable(entry: Entry, event: KeyboardEvent): boolean {
    if (
      event.defaultPrevented ||
      isNativeTextKey(event, this.appleHost) ||
      !entry.active ||
      entry.composing ||
      entry.inCallback ||
      entry.invalid ||
      !entry.view ||
      !entry.host.isConnected
    ) {
      return false;
    }
    const binding = this.readBinding(entry.elementKey);
    if (
      !binding ||
      binding.textKey !== entry.textKey ||
      this.isReadOnly(binding)
    ) {
      return false;
    }
    const sel = this.readSelection();
    return Boolean(
      sel &&
      pathEquals(sel.anchor.path, binding.textPath) &&
      pathEquals(sel.focus.path, binding.textPath)
    );
  }

  private deliverYieldedKey(entry: Entry, event: KeyboardEvent): void {
    const root = this.rootElement;
    if (!root) return;
    const { host } = entry;
    const wasFocused = holdsFocusIn(host);
    const blurEpochBefore = this.blurEpoch;

    const synthetic = new KeyboardEvent('keydown', {
      altKey: event.altKey,
      bubbles: true,
      cancelable: true,
      code: event.code,
      ctrlKey: event.ctrlKey,
      key: event.key,
      location: event.location,
      metaKey: event.metaKey,
      repeat: event.repeat,
      shiftKey: event.shiftKey,
    });
    root.dispatchEvent(synthetic);
    if (synthetic.defaultPrevented) {
      // native-override: propagate cancellation from yielded keydown back to external host event
      event.preventDefault();
    }

    if (!wasFocused) return;
    if (!host.isConnected) {
      this.lastDetachedFocusedHost = host;
    }
    const hostUnmountedOnYield = () =>
      !host.isConnected ||
      this.lastDetachedFocusedHost === host ||
      (this.lastHandedOffFocusedHost === host &&
        this.lastHandedOffBlurEpoch === this.blurEpoch);
    const lostFocus = () =>
      this.blurEpoch !== blurEpochBefore &&
      !holdsFocusIn(host) &&
      !hostUnmountedOnYield();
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
    const handle = this.mountedHandle;
    if (!handle || pt.path.length === 0) return null;
    const blockEl = handle.getBlockElement(pt.path[0]);
    if (!blockEl) return null;
    const blockModel = this.editor.read.blockAt(pt.path[0], this.normRoot);
    const textNode = resolveLeafTextNode(
      blockEl,
      pt.path.slice(1),
      blockModel ?? undefined
    );
    if (textNode) {
      return [textNode, Math.min(pt.offset, textNode.data.length)];
    }
    const container = getContentContainer(blockEl);
    return [container, 0];
  }

  private assignHeldHiddenSelection(next: HeldHiddenSelection | null): void {
    this.heldHiddenSelection = next;
    (
      this.editor as { __externalTextHeldSelection?: boolean }
    ).__externalTextHeldSelection = Boolean(next);
  }

  private setHeldHiddenSelection(
    modelSelection: HeldHiddenSelection['modelSelection'],
    hiddenEnd: 'anchor' | 'focus'
  ): void {
    const shownPt =
      hiddenEnd === 'anchor' ? modelSelection.focus : modelSelection.anchor;
    const exported = this.writeDOMSelection(shownPt);
    if (!exported) {
      this.assignHeldHiddenSelection(null);
      return;
    }
    this.assignHeldHiddenSelection({
      exportedDomNode: exported[0],
      exportedDomOffset: exported[1],
      hiddenEnd,
      modelSelection,
    });
  }

  private syncModelSelectionFromDOMIfDiverged(): boolean {
    const held = this.heldHiddenSelection;
    const root = this.rootElement;
    if (!held || !root) return false;
    const domSel = root.ownerDocument.getSelection();
    if (!domSel?.anchorNode || !domSel.focusNode) return false;
    if (atExportedCaret(domSel, held)) return false;

    this.assignHeldHiddenSelection(null);
    if (!root.contains(domSel.anchorNode) || !root.contains(domSel.focusNode)) {
      return true;
    }
    const anchor = fromDOMPoint(
      root,
      (idx) => this.editor.read.blockAt(idx, this.normRoot),
      domSel.anchorNode,
      domSel.anchorOffset
    );
    const focus = fromDOMPoint(
      root,
      (idx) => this.editor.read.blockAt(idx, this.normRoot),
      domSel.focusNode,
      domSel.focusOffset
    );
    if (anchor && focus) this.select(anchor, focus, 'dom:selection');
    return true;
  }

  private reconcilePostCommitSelection(commit: Commit): void {
    const root = this.rootElement;
    if (!root) return;
    const sel = this.readSelection();
    if (!sel) {
      this.assignHeldHiddenSelection(null);
      return;
    }

    const anchorEntry = this.entryAtTextPath(sel.anchor.path);
    const focusEntry = this.entryAtTextPath(sel.focus.path);

    if (anchorEntry && focusEntry && anchorEntry === focusEntry) {
      this.assignHeldHiddenSelection(null);
      const active = focusedElementOnPage(root);
      const isHistoryReplay =
        commit.meta.origin === 'history:undo' ||
        commit.meta.origin === 'history:redo';
      if (
        (commit.selectionChanged || commit.docChanged) &&
        active === root &&
        !this.rootFocusHold &&
        !this.pointerDownOutsideExternal &&
        !isHistoryReplay &&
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
      this.assignHeldHiddenSelection(null);
    }
  }

  private handleDocumentSelectionChange(ev: Event): void {
    if (this.suppressLocalSelectionChange) {
      ev.stopImmediatePropagation();
      return;
    }
    const held = this.heldHiddenSelection;
    const root = this.rootElement;
    if (!held || !root) return;
    const active = focusedElementOnPage(root);
    if (active !== root) return;

    const domSel = root.ownerDocument.getSelection();
    if (!domSel?.anchorNode || !domSel.focusNode) return;

    if (this.pendingShiftTimer !== null) {
      this.clearShiftExtendTimer();
      if (root.contains(domSel.focusNode)) {
        const nextFocus = fromDOMPoint(
          root,
          (idx) => this.editor.read.blockAt(idx, this.normRoot),
          domSel.focusNode,
          domSel.focusOffset
        );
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
    }

    if (atExportedCaret(domSel, held)) {
      // Keep the held hidden-end model selection intact against stray selectionchange events
      ev.stopImmediatePropagation();
      return;
    }

    // Browser or page JS moved the DOM selection elsewhere; release held selection
    this.assignHeldHiddenSelection(null);
  }

  private adjacentEdge(path: Path, forward: boolean) {
    const index = path[0];
    if (index === undefined) return null;
    const step = forward ? 1 : -1;
    const edge = forward ? getBlockFirstPoint : getBlockLastPoint;
    const limit = forward ? this.editor.read.blockCount(this.normRoot) : -1;
    for (let i = index + step; forward ? i < limit : i >= 0; i += step) {
      const point = edge(this.editor, i, this.normRoot);
      if (point) return point;
    }
    return null;
  }

  private extendHeld(ev: KeyboardEvent, held: HeldHiddenSelection) {
    const { anchor, focus } = held.modelSelection;
    const { key } = ev;
    const { editor, normRoot } = this;
    let edge: Point | null = null;
    if (key === 'PageUp' || key === 'PageDown') {
      const children = editor.read.children(normRoot);
      edge =
        key === 'PageUp'
          ? findFirstLeafPoint(children)
          : findLastLeafPoint(children);
    }
    if (!edge && held.hiddenEnd === 'focus') {
      const entry = this.entryAtTextPath(focus.path);
      const binding = entry && this.readBinding(entry.elementKey);
      if (!binding) return;
      // native-override: the browser cannot move a focus inside the external host
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const { text } = binding.text;
      const { offset } = focus;
      const up = key === 'ArrowUp';
      const down = key === 'ArrowDown';
      const forward = down || key === 'ArrowRight';
      if (up || down) {
        const moved = moveLineOffsetInText(text, offset, up ? 'up' : 'down');
        if (moved !== null) edge = { offset: moved, path: binding.textPath };
      } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
        if (forward ? offset < text.length : offset > 0) {
          edge = {
            offset: offset + (forward ? 1 : -1),
            path: binding.textPath,
          };
        }
      } else return;
      if (!edge) {
        const previous = (binding.path[0] ?? 0) - 1;
        edge = up
          ? previous >= 0
            ? getBlockFirstPoint(editor, previous, normRoot)
            : null
          : this.adjacentEdge(binding.path, forward);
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
      edge = getBlockFirstPoint(editor, anchorBlock - 1, normRoot);
    } else if (key === 'Home' || (ev.metaKey && key === 'ArrowLeft')) {
      edge = getBlockFirstPoint(editor, block, normRoot);
    } else if (key === 'End' || (ev.metaKey && key === 'ArrowRight')) {
      edge = getBlockLastPoint(editor, block, normRoot);
    }
    if (edge) {
      // native-override: preserve the hidden anchor when extending to a block or document edge
      ev.preventDefault();
      ev.stopImmediatePropagation();
      this.select(anchor, edge, 'external-text:extend', 'anchor');
      return;
    }
    // Let the browser move the visible focus, then restore the anchor on selectionchange.
    this.clearShiftExtendTimer();
    this.pendingShiftTimer = setTimeout(() => {
      this.pendingShiftTimer = null;
    }, 100);
  }

  private handleEditableKeyDown(ev: KeyboardEvent): void {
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
      const isNavKey =
        arrow ||
        key === 'Home' ||
        key === 'End' ||
        key === 'PageUp' ||
        key === 'PageDown';
      if (isNavKey) {
        if (ev.shiftKey) {
          this.extendHeld(ev, held);
          return;
        }
        // Drop the hidden anchor and let browser move caret natively from exportedDomPoint
        const shownPt =
          held.hiddenEnd === 'anchor'
            ? held.modelSelection.focus
            : held.modelSelection.anchor;
        if (
          (ev.altKey || ev.ctrlKey) &&
          !ev.metaKey &&
          (key === 'ArrowLeft' || key === 'ArrowRight')
        ) {
          const leafNode = this.editor.read.node(shownPt.path, this.normRoot);
          if (leafNode && isTextNode(leafNode)) {
            let nextOff = shownPt.offset;
            if (key === 'ArrowLeft') {
              const before = leafNode.text.slice(0, shownPt.offset);
              const m = /(\w+[^\w\s]*\s*|[^\w\s]+\s*|\s+)$/u.exec(before);
              nextOff = m ? Math.max(0, shownPt.offset - m[0].length) : 0;
            } else {
              const after = leafNode.text.slice(shownPt.offset);
              const m = /^(\s*\w+|\s*[^\w\s]+|\s+)/u.exec(after);
              nextOff = m
                ? Math.min(leafNode.text.length, shownPt.offset + m[0].length)
                : leafNode.text.length;
            }
            const nextPt: Point = { offset: nextOff, path: shownPt.path };
            // native-override: collapse held selection by word step from exported DOM point
            ev.preventDefault();
            ev.stopImmediatePropagation();
            this.assignHeldHiddenSelection(null);
            this.clearShiftExtendTimer();
            this.select(nextPt, nextPt, 'external-text:word-move');
            this.writeDOMSelection(nextPt);
            return;
          }
        }
        this.assignHeldHiddenSelection(null);
        this.clearShiftExtendTimer();
        // If browser doesn't move caret (e.g. Meta+ArrowRight when already at end of line), collapse model selection to current DOM caret
        const scheduledRoot = root;
        setTimeout(() => {
          if (!scheduledRoot.isConnected || this.heldHiddenSelection) return;
          if (focusedElementOnPage(scheduledRoot) !== scheduledRoot) return;
          const domSel = scheduledRoot.ownerDocument.getSelection();
          let targetPt: Point = shownPt;
          if (domSel?.focusNode && scheduledRoot.contains(domSel.focusNode)) {
            const resolved = fromDOMPoint(
              scheduledRoot,
              (idx) => this.editor.read.blockAt(idx, this.normRoot),
              domSel.focusNode,
              domSel.focusOffset
            );
            if (resolved) targetPt = resolved;
          }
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
        !this.editor.read.readOnly()
      ) {
        // native-override: delete or split a held range through the model
        ev.preventDefault();
        ev.stopImmediatePropagation();
        this.replaceHeldSelection(
          held.modelSelection,
          key === 'Enter' ? null : ''
        );
      }
      return;
    }
    if (modified || !arrow) return;
    const sel = this.readSelection();
    if (!sel) return;
    const { focus } = sel;
    const index = focus.path[0];
    if (index === undefined || (backward && index === 0)) return;
    const entry = this.findEntryAtBlockIndex(index + (backward ? -1 : 1));
    if (!entry) return;
    const block = this.editor.read.blockAt(index, this.normRoot);
    if (!block || !isElementNode(block)) return;
    const edge = backward
      ? findFirstLeafPoint(block.children, [index])
      : findLastLeafPoint(block.children, [index]);
    if (!edge) return;
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    const caret = vertical ? this.getFocusCaretRect() : null;
    if (comparePoints(focus, edge) !== 0) {
      if (!vertical) return;
      const rect = this.caretRect(this.resolveNativeDOMPoint(edge));
      if (
        caret &&
        rect &&
        (caret.height > 0 || caret.width > 0) &&
        (rect.height > 0 || rect.width > 0)
      ) {
        const onEdge = backward
          ? Math.abs(caret.top - rect.top) <= 4 || caret.top <= rect.bottom
          : Math.abs(rect.bottom - caret.bottom) <= 4 ||
            caret.bottom >= rect.top;
        if (!onEdge) return;
      } else {
        const leaf = this.editor.read.node(focus.path, this.normRoot);
        if (!leaf || !isTextNode(leaf)) return;
        const rest = backward
          ? leaf.text.slice(0, focus.offset)
          : leaf.text.slice(focus.offset);
        if (rest.includes('\n')) return;
      }
    }
    const binding = this.readBinding(entry.elementKey);
    if (!binding) return;
    // native-override: enter the adjacent host at the current visual column
    ev.preventDefault();
    ev.stopImmediatePropagation();
    let offset = backward ? binding.text.text.length : 0;
    if (vertical && entry.view?.offsetAt) {
      const x =
        caret && Number.isFinite(caret.left)
          ? caret.left
          : this.getFocusCaretRect()?.left;
      if (x != null && Number.isFinite(x)) {
        offset =
          this.queryOffsetAt(entry, backward ? 'end' : 'start', x) ?? offset;
      }
    }
    const point = { offset, path: binding.textPath };
    this.select(
      ev.shiftKey ? sel.anchor : point,
      point,
      'external-text:enter',
      ev.shiftKey ? 'focus' : undefined
    );
    if (!ev.shiftKey) this.focusEntry(entry);
  }

  private handleEditableBeforeInput(ev: InputEvent): void {
    if (
      ev.defaultPrevented ||
      !this.entries.size ||
      this.readOnly ||
      this.editor.read.readOnly() ||
      isExternalTarget(ev.target)
    ) {
      return;
    }
    const { inputType } = ev;
    const insert =
      inputType === 'insertText' || inputType === 'insertReplacementText';
    const held = this.heldHiddenSelection;
    if (!held) {
      if (!insert) return;
      const sel = this.readSelection();
      if (!sel) return;
      const [start, end] = orderedSelectionPoints(sel);
      if (start.offset !== 0 || end.offset !== 0) return;
      const from = start.path[0] ?? 0;
      const to = end.path[0] ?? 0;
      for (let i = from + 1; i < to; i++) {
        if (!this.findEntryAtBlockIndex(i)) continue;
        // native-override: replace whole blocks including an external host
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const text = ev.data ?? '';
        this.editor.tx(
          (tx) => {
            tx.removeNodes([], from, to - from, this.normRoot);
            tx.insertNodes(
              [],
              from,
              [{ children: [{ text }], type: 'paragraph' }],
              this.normRoot
            );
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
    // native-override: the exported DOM caret represents only one end of the range
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (insert) this.pendingImeHeldSelection = null;
    this.replaceHeldSelection(
      held.modelSelection,
      split ? null : insert ? (ev.data ?? '') : ''
    );
  }

  private handleEditableCompositionStart(ev: CompositionEvent): void {
    if (isExternalTarget(ev.target)) return;
    if (!this.heldHiddenSelection) return;
    if (this.syncModelSelectionFromDOMIfDiverged()) return;
    this.pendingImeHeldSelection = this.heldHiddenSelection.modelSelection;
    ev.stopImmediatePropagation();
  }

  private handleEditableCompositionEnd(ev: CompositionEvent): void {
    if (isExternalTarget(ev.target)) return;
    const pendingSel = this.pendingImeHeldSelection;
    this.pendingImeHeldSelection = null;
    if (!pendingSel) return;
    ev.stopImmediatePropagation();
    const text = ev.data ?? '';
    this.replaceHeldSelection(pendingSel, text);
    this.flush();
  }

  private replaceHeldSelection(
    sel: HeldHiddenSelection['modelSelection'],
    text: string | null
  ): void {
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
      const from = startEntry
        ? this.readBinding(startEntry.elementKey)?.text
        : editor.read.node(start.path, root);
      const to = endEntry
        ? this.readBinding(endEntry.elementKey)?.text
        : editor.read.node(end.path, root);
      const tail = to && isTextNode(to) ? to.text.slice(end.offset) : null;
      const newline = tail?.indexOf('\n') ?? -1;
      // Joining into an external block consumes just its first line. Keep the remaining lines in the host.
      if (
        from &&
        isTextNode(from) &&
        (endEntry ? newline >= 0 : text === null || tail !== null)
      ) {
        editor.tx(
          (tx) => {
            const remove = from.text.length - start.offset;
            if (remove > 0) {
              tx.deleteText(start.path, start.offset, remove, root);
            }
            const suffix = endEntry ? tail?.slice(0, newline) : tail;
            if (text !== null) {
              const payload = text + (suffix ?? '');
              if (payload) {
                tx.insertText(start.path, start.offset, payload, root);
              }
            }
            const keepEnd = endEntry || text === null;
            const count = last - first - (keepEnd ? 1 : 0);
            if (count > 0) tx.removeNodes([], first + 1, count, root);
            const shifted = [first + 1, ...end.path.slice(1)];
            if (keepEnd) {
              const prefix = end.offset + (endEntry ? newline + 1 : 0);
              if (prefix > 0) tx.deleteText(shifted, 0, prefix, root);
            }
            if (text === null && endEntry) {
              tx.insertNodes(
                [],
                first + 1,
                [{ children: [{ text: suffix ?? '' }], type: 'paragraph' }],
                root
              );
            }
            const caret =
              text === null
                ? { offset: 0, path: endEntry ? [first + 1, 0] : shifted }
                : { offset: start.offset + text.length, path: start.path };
            tx.setSelection(this.selectionAt(caret));
          },
          { origin }
        );
        return;
      }
    }
    editor.tx(
      (tx) => {
        tx.text.delete({ at: { anchor: sel.anchor, focus: sel.focus }, root });
        const after = tx.selection();
        if (text === null) {
          if (after?.kind !== 'text') tx.setSelection(this.selectionAt(start));
          tx.break.insert({ root });
        } else {
          const { path, offset } =
            after?.kind === 'text' ? after.anchor : start;
          if (text) tx.insertText(path, offset, text, root);
          tx.setSelection(
            this.selectionAt({ path, offset: offset + text.length })
          );
        }
      },
      { origin }
    );
  }

  private findEntryAtBlockIndex(blockIdx: number): Entry | null {
    const block = this.editor.read.blockAt(blockIdx, this.normRoot);
    if (!block || !isElementNode(block)) return null;
    const key =
      this.editor.read.key(block, this.normRoot) ??
      this.editor.read.key([blockIdx], this.normRoot);
    const entry = key !== null ? this.entries.get(key) : undefined;
    return entry?.active && entry.view && !entry.invalid ? entry : null;
  }

  private getFocusCaretRect() {
    const selection = this.rootElement?.ownerDocument.getSelection();
    if (!selection?.focusNode) return null;
    return (
      this.caretRect([selection.focusNode, selection.focusOffset]) ??
      readDOMSelectionRange(selection)?.getBoundingClientRect() ??
      null
    );
  }

  private caretRect(point: readonly [Node, number] | null): DOMRect | null {
    if (!point || !this.rootElement) return null;
    try {
      const range = this.rootElement.ownerDocument.createRange();
      range.setStart(...point);
      range.collapse(true);
      const first = range.getClientRects()[0];
      if (first && (first.height > 0 || first.width > 0)) return first;
      const rect = range.getBoundingClientRect();
      if (
        rect.height > 0 ||
        rect.width > 0 ||
        rect.left !== 0 ||
        rect.top !== 0
      ) {
        return rect;
      }
    } catch {
      return null;
    }
    return null;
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
    const handle = this.mountedHandle;
    const targetBlockIdx = edge.path[0];
    if (!root || !handle || targetBlockIdx === undefined) return edge;
    const blockEl = handle.getBlockElement(targetBlockIdx);
    if (!blockEl || !blockEl.isConnected) return edge;
    const doc = root.ownerDocument;
    const getBlock = (idx: number) =>
      this.editor.read.blockAt(idx, this.normRoot);

    const caret = this.caretRect(this.resolveNativeDOMPoint(edge));
    const blockRect = blockEl.getBoundingClientRect();
    const backward = direction === 'backward';
    const targetY = caret
      ? caret.top + Math.max(caret.height, 4) / 2
      : backward
        ? blockRect.bottom - 4
        : blockRect.top + 4;
    const modelPoint = (node: Node, offset: number) => {
      const point = fromDOMPoint(root, getBlock, node, offset);
      return point?.path[0] === targetBlockIdx ? point : null;
    };
    let caretCandidate: Point | null = null;
    if ((caret || blockRect.height > 0) && blockRect.width > 0) {
      const clampedX = Math.max(
        blockRect.left + 1,
        Math.min(blockRect.right - 1, x)
      );
      const hit = readCaretAt(doc, clampedX, targetY);
      if (hit && blockEl.contains(hit.node)) {
        caretCandidate = modelPoint(hit.node, hit.offset);
      }
    }

    // Refine against exact visual line character offsets so wrapped lines and
    // padding edges always pick the nearest character column to `x`.
    if (typeof doc.createTreeWalker === 'function') {
      const SHOW_TEXT = 4;
      const walker = doc.createTreeWalker(blockEl, SHOW_TEXT);
      const probe = doc.createRange();
      let targetLineTop = caret?.top ?? null;
      const samples: Array<{
        readonly left: number;
        readonly node: Text;
        readonly offset: number;
        readonly top: number;
      }> = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const textNode = n as Text;
        if (textNode.length === 0) continue;
        for (let off = 0; off <= textNode.length; off += 1) {
          try {
            probe.setStart(textNode, off);
            probe.setEnd(textNode, off);
            const rect = probe.getClientRects()[0];
            if (
              !rect ||
              (rect.height === 0 && rect.top === 0 && rect.left === 0)
            ) {
              continue;
            }
            samples.push({
              left: rect.left,
              node: textNode,
              offset: off,
              top: rect.top,
            });
            if (
              targetLineTop === null ||
              (backward
                ? rect.top > targetLineTop + 2
                : rect.top < targetLineTop - 2)
            ) {
              targetLineTop = rect.top;
            }
          } catch {
            // ignore unmeasurable offset
          }
        }
      }
      if (targetLineTop !== null && samples.length > 0) {
        let bestSample: (typeof samples)[number] | null = null;
        let bestDist = Number.POSITIVE_INFINITY;
        for (const s of samples) {
          if (Math.abs(s.top - targetLineTop) >= 2) continue;
          const dist = Math.abs(s.left - x);
          if (dist < bestDist) {
            bestDist = dist;
            bestSample = s;
          }
        }
        if (bestSample) {
          const exact = modelPoint(bestSample.node, bestSample.offset);
          if (exact) return exact;
        }
      }
    }

    return caretCandidate ?? edge;
  }

  private createActions(entry: Entry): ExternalTextActions {
    return {
      composition: (phase) => {
        if (EDITORS_IN_OFFSET_AT.has(this.editor)) return;
        if (phase === 'end') {
          this.endComposition(entry, true);
          return;
        }
        if (phase !== 'start') return;
        const binding = this.check(entry, entry.state.version, 'reset');
        if (!binding) return;
        entry.composing = true;
        entry.compositionBaseText = entry.state.text;
        entry.compositionBaseSelection = entry.state.selection ?? {
          anchor: 0,
          focus: 0,
        };
        entry.compositionDirty = false;
      },

      deleteOut: ({ baseVersion, direction }) => {
        const binding = this.check(entry, baseVersion, 'reset');
        if (!binding) return;
        if (direction !== 'backward' && direction !== 'forward') {
          this.stale(entry);
          return;
        }
        const expectedOffset =
          direction === 'backward' ? 0 : binding.text.text.length;
        const sel = this.readSelection();
        if (
          !sel ||
          !pathEquals(sel.anchor.path, sel.focus.path) ||
          sel.anchor.offset !== sel.focus.offset ||
          !pathEquals(sel.focus.path, binding.textPath) ||
          sel.focus.offset !== expectedOffset
        ) {
          this.stale(entry);
          return;
        }
        const wasFocused = holdsFocusIn(entry.host);
        this.endComposition(entry, true);
        const hostBlockIdx = binding.path[0] ?? 0;
        const nlIdx =
          direction === 'backward' ? binding.text.text.indexOf('\n') : -1;
        const prevEnd =
          nlIdx >= 0 && hostBlockIdx > 0
            ? getBlockLastPoint(this.editor, hostBlockIdx - 1, this.normRoot)
            : null;
        const res = this.editor.tx(
          (tx) => {
            if (prevEnd) {
              const line = binding.text.text.slice(0, nlIdx);
              if (line) {
                tx.insertText(
                  prevEnd.path,
                  prevEnd.offset,
                  line,
                  this.normRoot
                );
              }
              tx.deleteText(binding.textPath, 0, nlIdx + 1, this.normRoot);
              tx.setSelection(this.selectionAt(prevEnd));
            } else if (direction === 'backward') {
              tx.text.deleteBackward({
                root: this.normRoot,
                unit: 'character',
              });
            } else {
              tx.text.deleteForward({ root: this.normRoot, unit: 'character' });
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
          if (selected) {
            this.focusEntry(selected);
          } else if (this.rootElement) {
            this.rootElement.focus({ preventScroll: true });
            const nextSel = this.readSelection();
            if (nextSel) this.writeDOMSelection(nextSel.focus);
          }
        }
      },

      dispatch: (input) => {
        const binding = this.check(entry, input.baseVersion, 'reset');
        if (!binding) return;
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

        const isComposition = input.intent === 'composition';
        const isolateHistory =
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
              merge: isolateHistory ? false : undefined,
              origin: `external-text:${input.intent}`,
              save: !isComposition,
              tags: [input.intent],
            }
          );
          if (landed) {
            if (isComposition) {
              entry.compositionDirty = true;
            } else {
              entry.historyBoundary = false;
            }
          }
        } catch (error) {
          this.refresh(entry, true);
          throw error;
        } finally {
          entry.origin = null;
        }

        if (!landed) {
          this.stale(entry);
        }
      },

      history: (direction) => {
        if (direction !== 'undo' && direction !== 'redo') return false;
        const binding = this.check(entry, entry.state.version, 'refresh');
        if (!binding) return false;
        this.endComposition(entry, true);
        const port = this.editor.getPort(HistoryReplayPort);
        if (!port) return false;
        const ok = direction === 'undo' ? port.undo() : port.redo();
        return Boolean(ok);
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

        // Focus the outer editable BEFORE setting selection so syncSelectionToDOM sees activeElement === rootElement
        if (this.rootElement) {
          this.rootElement.focus({ preventScroll: true });
        }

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
        if (event && typeof event === 'object') {
          YIELDED_KEYS.set(event, entry);
        }
      },
    };
  }
}

export const ExternalTextRuntimeContext =
  createContext<ExternalTextRuntime | null>(null);

const linkExternalWidgetContentDOM = (
  contentDOM: HTMLElement,
  restoreParent: HTMLElement
): void => {
  (contentDOM as { __edLogicalParent?: HTMLElement | null }).__edLogicalParent =
    restoreParent;
  (
    restoreParent as { __edWidgetContent?: HTMLElement | null }
  ).__edWidgetContent = contentDOM;
};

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

  // Only the adapter may project this content while it owns the host.
  useLayoutEffect(() => {
    const prevNextSibling = contentDOM.nextSibling;
    const restoreParent =
      contentDOM.parentNode ??
      (contentDOM as { readonly __edLogicalParent?: HTMLElement | null })
        .__edLogicalParent ??
      null;
    if (restoreParent instanceof HTMLElement) {
      linkExternalWidgetContentDOM(contentDOM, restoreParent);
    }
    contentDOM.remove();
    return () => {
      if (!restoreParent?.isConnected || contentDOM.parentNode) return;
      if (prevNextSibling?.parentNode === restoreParent) {
        prevNextSibling.before(contentDOM);
      } else {
        restoreParent.append(contentDOM);
      }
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

export function EditableExternalText<TConfig = undefined>({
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
  if (typeof ariaLabel !== 'string' || ariaLabel.trim().length === 0) {
    throw new Error('externalText requires a nonempty ariaLabel.');
  }
  assertExternalTextSchema(editor, element);

  const runtime = useContext(ExternalTextRuntimeContext);
  const normRoot = normalizeRoot(root);

  const [, bumpTick] = useState(0);
  useLayoutEffect(() => {
    const bump = () => bumpTick((t) => t + 1);
    const unsubCommit = editor.subscribeCommit((commit) => {
      if (commit.docChanged || commit.sessionSwapped) bump();
    });
    const unsubView = subscribeEditorViewState(editor, bump);
    return () => {
      unsubCommit();
      unsubView();
    };
  }, [editor]);

  const livePath =
    editor.read.nodes.path(elementKey, normRoot) ??
    editor.read.nodes.path(element, normRoot) ??
    path;
  const liveNode = editor.read.node(livePath, normRoot);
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
