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
  escapeHtmlAttr,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
  type Step,
  subscribeEditorViewState,
  type TextNode,
} from '../core';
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
  element: ElementNode;
  path: Path;
  readOnly: boolean;
  text: TextNode;
  textKey: NodeKey;
  textPath: Path;
}>;

type Entry = {
  active: boolean;
  adapter: ExternalTextAdapter<unknown>;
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

const getSelectionRoot = (
  sel: Selection | null | undefined
): string | undefined =>
  sel && 'root' in sel ? normalizeRoot(sel.root) : undefined;

const comparePoints = (a: Point, b: Point): number => {
  const c = pathCompare(a.path, b.path);
  return c !== 0 ? c : a.offset - b.offset;
};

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

const containsShadowAware = (
  container: Node | null | undefined,
  target: Node | null | undefined
): boolean => {
  if (!container || !target) return false;
  if (container === target) return true;
  if (container.contains(target)) return true;
  let cur: Node | null = target;
  while (cur) {
    if (cur === container) return true;
    if (cur.parentNode) {
      cur = cur.parentNode;
    } else if (cur instanceof ShadowRoot) {
      cur = cur.host;
    } else {
      break;
    }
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
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.hasOwn(b, key)) return false;
    const av = a[key];
    const bv = b[key];
    if (av === bv) continue;
    if (
      av &&
      bv &&
      typeof av === 'object' &&
      typeof bv === 'object' &&
      !Array.isArray(av) &&
      !Array.isArray(bv)
    ) {
      if (
        !sameDecorationAttributes(
          av as Readonly<Record<string, unknown>>,
          bv as Readonly<Record<string, unknown>>
        )
      ) {
        return false;
      }
      continue;
    }
    return false;
  }
  return true;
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
  const rec = node as Record<string, unknown>;
  if (Array.isArray(rec.authored) && rec.authored.length > 0) return true;
  if (
    rec.authored &&
    typeof rec.authored === 'object' &&
    !Array.isArray(rec.authored)
  ) {
    return true;
  }
  if (rec.suggestion === true) return true;
  for (const k of Object.keys(rec)) {
    if (k.startsWith('suggestion_') && rec[k]) return true;
  }
  return false;
};

const hasAuthoredChangesAtElement = (
  editor: Editor,
  element: ElementNode,
  path: Path,
  normRoot: string | undefined
): boolean => {
  if (nodeHasAuthoredMarks(element)) return true;
  for (const child of element.children) {
    if (nodeHasAuthoredMarks(child)) return true;
  }
  const port = getAuthoredPort(editor);
  const suggestions = port?.getSuggestions?.();
  if (Array.isArray(suggestions) && suggestions.length > 0) {
    for (const s of suggestions) {
      const suggestionPath = s?.path;
      if (!suggestionPath) continue;
      if (normalizeRoot(s.root) !== normRoot) continue;
      if (
        suggestionPath.length >= path.length &&
        path.every((seg, idx) => suggestionPath[idx] === seg)
      ) {
        return true;
      }
    }
  }
  return false;
};

const isElementEligibleForExternalText = (
  editor: Editor,
  element: ElementNode,
  path: Path,
  normRoot: string | undefined
): boolean => {
  if (element.children.length !== 1 || !isTextNode(element.children[0])) {
    return false;
  }
  const port = getAuthoredPort(editor);
  if (port) {
    const viewMode = port.getViewMode?.() ?? 'raw';
    if (viewMode === 'raw') {
      if (port.getMode?.() === 'suggesting') return false;
      if (hasAuthoredChangesAtElement(editor, element, path, normRoot)) {
        return false;
      }
    }
  }
  return true;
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
  for (let i = 0; i < nodes.length; i += 1) {
    const ch = nodes[i];
    const p = [...prefix, i];
    if (isTextNode(ch)) return { offset: 0, path: p };
    if (isElementNode(ch)) {
      const nested = findFirstLeafPoint(ch.children, p);
      if (nested) return nested;
    }
  }
  return null;
};

const findLastLeafPoint = (
  nodes: readonly Descendant[],
  prefix: Path = []
): Point | null => {
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const ch = nodes[i];
    const p = [...prefix, i];
    if (isTextNode(ch)) return { offset: ch.text.length, path: p };
    if (isElementNode(ch)) {
      const nested = findLastLeafPoint(ch.children, p);
      if (nested) return nested;
    }
  }
  return null;
};

const findAdjacentEdgePoint = (
  editor: Editor,
  elementPath: Path,
  direction: 'backward' | 'forward',
  normRoot: string | undefined
): Point | null => {
  const blockIdx = elementPath[0];
  if (blockIdx === undefined) return null;
  if (direction === 'backward') {
    for (let idx = blockIdx - 1; idx >= 0; idx -= 1) {
      const blk = editor.read.blockAt(idx, normRoot);
      if (!blk) continue;
      if (isTextNode(blk)) return { offset: blk.text.length, path: [idx] };
      if (isElementNode(blk)) {
        const pt = findLastLeafPoint(blk.children, [idx]);
        if (pt) return pt;
      }
    }
    return null;
  }
  const total = editor.read.blockCount(normRoot);
  for (let idx = blockIdx + 1; idx < total; idx += 1) {
    const blk = editor.read.blockAt(idx, normRoot);
    if (!blk) continue;
    if (isTextNode(blk)) return { offset: 0, path: [idx] };
    if (isElementNode(blk)) {
      const pt = findFirstLeafPoint(blk.children, [idx]);
      if (pt) return pt;
    }
  }
  return null;
};

const moveLineOffsetInText = (
  text: string,
  offset: number,
  direction: 'down' | 'up'
): number | null => {
  const clamped = Math.max(0, Math.min(text.length, offset));
  if (direction === 'up') {
    const curLineStart = text.lastIndexOf('\n', clamped - 1) + 1;
    if (curLineStart === 0) return null;
    const prevLineEnd = curLineStart - 1;
    const prevLineStart = text.lastIndexOf('\n', prevLineEnd - 1) + 1;
    const col = clamped - curLineStart;
    return Math.min(prevLineEnd, prevLineStart + col);
  }
  const curLineStart = text.lastIndexOf('\n', clamped - 1) + 1;
  const curLineEnd = text.indexOf('\n', clamped);
  if (curLineEnd === -1) return null;
  const nextLineStart = curLineEnd + 1;
  const nextLineEndIdx = text.indexOf('\n', nextLineStart);
  const nextLineEnd = nextLineEndIdx === -1 ? text.length : nextLineEndIdx;
  const col = clamped - curLineStart;
  return Math.min(nextLineEnd, nextLineStart + col);
};

const extractPatchesFromCommitSteps = (
  steps: readonly Step[],
  prevText: string,
  nextText: string,
  elementPath: Path,
  textPath: Path,
  normRoot: string | undefined
): readonly ExternalTextChange[] | null => {
  if (prevText === nextText) return EMPTY_CHANGES;
  const spliceSteps: Array<Extract<Step, { kind: 'spliceText' }>> = [];
  let sawSingleTextReplace = false;
  for (const step of steps) {
    if (step.kind === 'spliceText') {
      if (
        normalizeRoot(step.root) === normRoot &&
        pathEquals(step.path, textPath)
      ) {
        spliceSteps.push(step);
      }
    } else if (
      step.kind === 'spliceChildren' &&
      normalizeRoot(step.root) === normRoot &&
      pathEquals(step.path, elementPath) &&
      step.index === 0 &&
      step.insert.length === 1 &&
      isTextNode(step.insert[0])
    ) {
      sawSingleTextReplace = true;
    }
  }
  if (spliceSteps.length === 1) {
    const s = spliceSteps[0];
    const candidate: ExternalTextChange[] = [
      { from: s.offset, insert: s.insert, to: s.offset + s.removed.length },
    ];
    if (
      s.offset >= 0 &&
      s.offset + s.removed.length <= prevText.length &&
      applyChangesToString(prevText, candidate) === nextText
    ) {
      return candidate;
    }
  }
  if (spliceSteps.length > 0 || sawSingleTextReplace) {
    return computeMinimalPatch(prevText, nextText);
  }
  return computeMinimalPatch(prevText, nextText);
};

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
  private disposeTabListeners: (() => void) | null = null;
  private disposeRootListeners: (() => void) | null = null;

  private heldHiddenSelection: HeldHiddenSelection | null = null;
  private pendingShiftExtend = false;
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
    this.ensureTabListeners(el.ownerDocument);

    for (const entry of this.entries.values()) {
      this.syncEntryForeignSurface(entry);
    }

    const onRootFocus = (ev: Event) => {
      if (ev.target !== el) return;
      this.updateTabFocusHold();
    };
    const onRootBlur = (ev: FocusEvent) => {
      if (ev.target !== el) return;
      this.rootFocusHold = null;
    };
    const onSelectionChange = (ev: Event) => {
      this.handleDocumentSelectionChange(ev);
    };
    const onPointerDownCapture = (ev: Event) => {
      const { target } = ev;
      if (
        target instanceof Element &&
        target.closest('[data-foreign-surface="external-text"]')
      ) {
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
    };
    const onPointerEndOutside = () => {
      this.pointerDownOutsideExternal = false;
    };
    const onKeyDown = (ev: Event) => {
      this.handleEditableKeyDown(ev as KeyboardEvent);
    };
    const onBeforeInput = (ev: Event) => {
      this.handleEditableBeforeInput(ev as InputEvent);
    };
    const onCompositionStart = (ev: Event) => {
      this.handleEditableCompositionStart(ev as CompositionEvent);
    };
    const onCompositionEnd = (ev: Event) => {
      this.handleEditableCompositionEnd(ev as CompositionEvent);
    };

    const doc = el.ownerDocument;
    el.addEventListener('focus', onRootFocus);
    el.addEventListener('blur', onRootBlur);
    el.addEventListener('pointerdown', onPointerDownCapture, true);
    el.addEventListener('keydown', onKeyDown, true);
    el.addEventListener('beforeinput', onBeforeInput, true);
    el.addEventListener('compositionstart', onCompositionStart, true);
    el.addEventListener('compositionend', onCompositionEnd, true);
    doc.addEventListener('selectionchange', onSelectionChange, true);
    doc.addEventListener('pointerup', onPointerEndOutside, true);
    doc.addEventListener('pointercancel', onPointerEndOutside, true);

    this.disposeRootListeners = () => {
      this.pointerDownOutsideExternal = false;
      el.removeEventListener('focus', onRootFocus);
      el.removeEventListener('blur', onRootBlur);
      el.removeEventListener('pointerdown', onPointerDownCapture, true);
      el.removeEventListener('keydown', onKeyDown, true);
      el.removeEventListener('beforeinput', onBeforeInput, true);
      el.removeEventListener('compositionstart', onCompositionStart, true);
      el.removeEventListener('compositionend', onCompositionEnd, true);
      doc.removeEventListener('selectionchange', onSelectionChange, true);
      doc.removeEventListener('pointerup', onPointerEndOutside, true);
      doc.removeEventListener('pointercancel', onPointerEndOutside, true);
    };

    return () => {
      this.detachRootListeners();
      this.destroy();
    };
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
      const nextDecos = this.readEntryDecorations(
        binding.text,
        binding.textPath
      );
      if (!sameDecorations(nextDecos, entry.state.decorations)) {
        this.counters.decorationUpdates += 1;
        this.refresh(entry, false, false);
      }
    }
  }

  setDecorations(
    nextMap: ReadonlyMap<string, readonly ExternalTextDecoration[]>
  ): void {
    if (this.decorationsByLeafPath === nextMap) return;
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
      this.refresh(entry, false, false);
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
  }): {
    destroy: (expectFocusHandOff?: boolean) => void;
    update: (nextConfig: TConfig, nextAriaLabel?: string) => void;
  } {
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
      adapter: adapter as ExternalTextAdapter<unknown>,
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
      entry.view = entry.adapter.mount({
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
      destroy: (expectFocusHandOff = false) =>
        this.remove(entry, { expectFocusHandOff }),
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

  private syncCurrentSelectionToDOM(): void {
    const root = this.rootElement;
    if (!root?.isConnected) return;
    const sel = this.editor.read.selection();
    if (
      !sel ||
      sel.kind !== 'text' ||
      getSelectionRoot(sel) !== this.normRoot
    ) {
      return;
    }
    const domSel = root.ownerDocument.getSelection();
    if (!domSel) return;
    const aDom = this.resolveNativeDOMPoint(sel.anchor);
    const fDom =
      comparePoints(sel.anchor, sel.focus) === 0
        ? aDom
        : this.resolveNativeDOMPoint(sel.focus);
    if (!aDom || !fDom) return;
    this.suppressLocalSelectionChange = true;
    try {
      writeDOMSelectionPoints(domSel, aDom[0], aDom[1], fDom[0], fDom[1], {
        backward: comparePoints(sel.anchor, sel.focus) > 0,
        collapseWhenEqual: true,
        doc: root.ownerDocument,
      });
    } finally {
      this.suppressLocalSelectionChange = false;
    }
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
      const settled = focusedElementOnPage(root);
      if (
        !isInactiveFocus(doc, settled) &&
        settled !== root &&
        !containsShadowAware(host, settled)
      ) {
        return;
      }
      const selected = this.selectedEntry();
      if (selected) {
        this.focusEntry(selected);
      } else {
        this.mountedHandle?.flush?.();
        if (focusedElementOnPage(root) !== root) {
          root.focus({ preventScroll: true });
        }
        this.syncCurrentSelectionToDOM();
      }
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
      let changes: readonly ExternalTextChange[] | null = EMPTY_CHANGES;
      let reset = entry.invalid;

      if (entry.origin) {
        const expectedText = applyChangesToString(
          prevText,
          entry.origin.changes
        );
        const selMatches = Boolean(
          nextState.selection &&
          nextState.selection.anchor === entry.origin.selection.anchor &&
          nextState.selection.focus === entry.origin.selection.focus
        );
        if (nextState.text !== expectedText || !selMatches) {
          reset = true;
        } else {
          changes = EMPTY_CHANGES;
        }
      } else if (entry.composing && nextState.text !== prevText) {
        this.endComposition(entry, false);
        reset = true;
      } else if (!reset && nextState.text !== prevText) {
        const extracted = extractPatchesFromCommitSteps(
          commit.steps,
          prevText,
          nextState.text,
          binding.path,
          binding.textPath,
          this.normRoot
        );
        if (extracted === null) {
          reset = true;
        } else {
          changes = extracted;
        }
      }

      this.deliver(
        entry,
        nextState,
        reset ? null : changes,
        Boolean(entry.origin)
      );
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
    this.releaseTabListeners();
    for (const entry of [...this.entries.values()]) {
      this.remove(entry, { expectFocusHandOff: false });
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

  private ensureTabListeners(doc: Document): void {
    this.releaseTabListeners();
    const onKeyDown = (event: Event) => {
      const ke = event as KeyboardEvent;
      if (ke.key !== 'Tab' || ke.altKey || ke.ctrlKey || ke.metaKey) return;
      this.clearTabPending();
      this.pendingTabEvent = ke;
      this.tabFocusTimer = setTimeout(() => {
        this.pendingTabEvent = null;
        this.tabFocusTimer = null;
      }, 0);
    };
    const clear = () => this.clearTabPending();
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('keyup', clear, true);
    doc.addEventListener('pointerdown', clear, true);
    this.disposeTabListeners = () => {
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('keyup', clear, true);
      doc.removeEventListener('pointerdown', clear, true);
    };
  }

  private releaseTabListeners(): void {
    this.clearTabPending();
    this.disposeTabListeners?.();
    this.disposeTabListeners = null;
  }

  private clearShiftExtendTimer(): void {
    this.pendingShiftExtend = false;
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
    entry.disposeHostListeners?.();
    const { host } = entry;

    const onFocusIn = () => {
      this.focusChanged(entry, true, null);
    };
    const onFocusOut = (ev: FocusEvent) => {
      this.focusChanged(entry, false, ev.relatedTarget);
    };
    const stopBubble = (ev: Event) => {
      ev.stopPropagation();
    };
    const onKeyDownBubble = (ev: KeyboardEvent) => {
      ev.stopPropagation();
      if (YIELDED_KEYS.get(ev) !== entry) return;
      YIELDED_KEYS.delete(ev);
      if (!this.yieldable(entry, ev)) return;
      this.deliverYieldedKey(entry, ev);
    };

    const bubbleEvents = [
      'beforeinput',
      'input',
      'dragover',
      'dragstart',
      'dragend',
      'compositionstart',
      'compositionupdate',
      'compositionend',
    ] as const;

    host.addEventListener('focusin', onFocusIn);
    host.addEventListener('focusout', onFocusOut);
    host.addEventListener('keydown', onKeyDownBubble);
    for (const name of bubbleEvents) {
      host.addEventListener(name, stopBubble);
    }

    entry.disposeHostListeners = () => {
      host.removeEventListener('focusin', onFocusIn);
      host.removeEventListener('focusout', onFocusOut);
      host.removeEventListener('keydown', onKeyDownBubble);
      for (const name of bubbleEvents) {
        host.removeEventListener(name, stopBubble);
      }
    };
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
      element: node,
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
    binding: ExternalTextBinding
  ): ExternalTextState<unknown> {
    const { text, textPath } = binding;
    let selection: ExternalTextSelectionState | null = null;
    const sel = this.editor.read.selection();
    if (sel?.kind === 'text' && getSelectionRoot(sel) === this.normRoot) {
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

    const rawDecos = this.readEntryDecorations(text, textPath);

    return Object.freeze({
      config: entry.config,
      decorations: rawDecos,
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
  ): void {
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
    if (wasFocused && !expectFocusHandOff) {
      // Focus already left or element removed cleanly
    }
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
    if (previous === this.focused) {
      this.refresh(entry);
      return;
    }
    if (previous && previous !== this.focused) {
      this.refresh(previous);
    }
    this.refresh(entry);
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
      coalesceHistory &&
      dirty &&
      baseText !== null &&
      entry.active &&
      baseText !== entry.state.text
    ) {
      const binding = this.readBinding(entry.elementKey);
      if (binding) {
        const finalText = binding.text.text;
        const finalSel = entry.state.selection ?? {
          anchor: finalText.length,
          focus: finalText.length,
        };
        const beforeSel = baseSel ?? { anchor: 0, focus: 0 };
        entry.suppressCoalesce = true;
        try {
          // Step 1: restore baseText without saving to history so the recorded undo step captures baseText -> finalText in one entry
          this.editor.tx(
            (tx) => {
              if (finalText.length > 0) {
                tx.deleteText(
                  binding.textPath,
                  0,
                  finalText.length,
                  this.normRoot
                );
              }
              if (baseText.length > 0) {
                tx.insertText(binding.textPath, 0, baseText, this.normRoot);
              }
              tx.setSelection({
                anchor: { offset: beforeSel.anchor, path: binding.textPath },
                focus: { offset: beforeSel.focus, path: binding.textPath },
                kind: 'text',
                ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
              });
            },
            { origin: 'external-text:composition-coalesce', save: false }
          );
          // Step 2: apply baseText -> finalText as a single history entry
          const diff = computeMinimalPatch(baseText, finalText);
          this.editor.tx(
            (tx) => {
              for (let i = diff.length - 1; i >= 0; i -= 1) {
                const p = diff[i];
                if (p.to > p.from) {
                  tx.deleteText(
                    binding.textPath,
                    p.from,
                    p.to - p.from,
                    this.normRoot
                  );
                }
                if (p.insert.length > 0) {
                  tx.insertText(
                    binding.textPath,
                    p.from,
                    p.insert,
                    this.normRoot
                  );
                }
              }
              tx.setSelection({
                anchor: { offset: finalSel.anchor, path: binding.textPath },
                focus: { offset: finalSel.focus, path: binding.textPath },
                kind: 'text',
                ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
              });
            },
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
    const sel = this.editor.read.selection();
    if (
      !sel ||
      sel.kind !== 'text' ||
      getSelectionRoot(sel) !== this.normRoot
    ) {
      return null;
    }
    if (!pathEquals(sel.anchor.path, sel.focus.path)) return null;
    const node = this.editor.read.node(sel.focus.path, this.normRoot);
    if (!node) return null;
    const key =
      this.editor.read.key(node, this.normRoot) ??
      this.editor.read.key(sel.focus.path, this.normRoot);
    const entry = key !== null ? this.byText.get(key) : undefined;
    return entry?.active && entry.view && !entry.invalid ? entry : null;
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
    const sel = this.editor.read.selection();
    return Boolean(
      sel?.kind === 'text' &&
      getSelectionRoot(sel) === this.normRoot &&
      pathEquals(sel.anchor.path, binding.textPath) &&
      pathEquals(sel.focus.path, binding.textPath)
    );
  }

  private deliverYieldedKey(entry: Entry, event: KeyboardEvent): void {
    const root = this.rootElement;
    if (!root) return;
    const { host } = entry;
    const doc = host.ownerDocument;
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
    if (
      this.blurEpoch !== blurEpochBefore &&
      !holdsFocusIn(host) &&
      !hostUnmountedOnYield()
    ) {
      return;
    }
    if (!holdsFocusIn(host) && entry.active && host.isConnected) return;

    queueMicrotask(() => {
      queueMicrotask(() => {
        if (
          this.blurEpoch !== blurEpochBefore &&
          !holdsFocusIn(host) &&
          !hostUnmountedOnYield()
        ) {
          return;
        }
        if (!root.isConnected) return;
        const settled = focusedElementOnPage(host.isConnected ? host : root);
        if (
          !isInactiveFocus(doc, settled) &&
          settled !== root &&
          !containsShadowAware(host, settled)
        ) {
          return;
        }
        const selected = this.selectedEntry();
        if (selected && selected !== this.rootFocusHold) {
          this.focusEntry(selected);
        } else if (!selected) {
          this.mountedHandle?.flush?.();
          if (focusedElementOnPage(root) !== root) {
            root.focus({ preventScroll: true });
          }
          this.syncCurrentSelectionToDOM();
        }
      });
    });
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

  private writeCollapsedDOMPoint(pt: Point): readonly [Node, number] | null {
    const root = this.rootElement;
    if (!root) return null;
    const resolved = this.resolveNativeDOMPoint(pt);
    if (!resolved) return null;
    const domSel = root.ownerDocument.getSelection();
    if (!domSel) return null;
    this.suppressLocalSelectionChange = true;
    try {
      writeDOMSelectionPoints(
        domSel,
        resolved[0],
        resolved[1],
        resolved[0],
        resolved[1],
        { collapseWhenEqual: true, doc: root.ownerDocument }
      );
    } finally {
      this.suppressLocalSelectionChange = false;
    }
    return resolved;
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
    const exported = this.writeCollapsedDOMPoint(shownPt);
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
    const sameAsExported =
      domSel.anchorNode === held.exportedDomNode &&
      domSel.anchorOffset === held.exportedDomOffset &&
      domSel.focusNode === held.exportedDomNode &&
      domSel.focusOffset === held.exportedDomOffset;
    if (sameAsExported) return false;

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
    if (anchor && focus) {
      this.editor.tx(
        (tx) => {
          tx.setSelection({
            anchor,
            focus,
            kind: 'text',
            ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
          });
        },
        { origin: 'dom:selection', save: false }
      );
    }
    return true;
  }

  private reconcilePostCommitSelection(commit: Commit): void {
    const root = this.rootElement;
    if (!root) return;
    const sel = this.editor.read.selection();
    if (
      !sel ||
      sel.kind !== 'text' ||
      getSelectionRoot(sel) !== this.normRoot
    ) {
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

    if (anchorEntry && !focusEntry) {
      const active = focusedElementOnPage(root);
      if (active === root || containsShadowAware(root, active)) {
        this.setHeldHiddenSelection(
          {
            anchor: sel.anchor,
            focus: sel.focus,
            kind: 'text',
            ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
          },
          'anchor'
        );
      } else {
        this.assignHeldHiddenSelection(null);
      }
      return;
    }

    if (!anchorEntry && focusEntry) {
      const active = focusedElementOnPage(root);
      if (active === root || containsShadowAware(root, active)) {
        this.setHeldHiddenSelection(
          {
            anchor: sel.anchor,
            focus: sel.focus,
            kind: 'text',
            ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
          },
          'focus'
        );
      } else {
        this.assignHeldHiddenSelection(null);
      }
      return;
    }

    this.assignHeldHiddenSelection(null);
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

    if (this.pendingShiftExtend) {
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
          const nextSel = {
            anchor: held.modelSelection.anchor,
            focus: nextFocus,
            kind: 'text' as const,
            ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
          };
          this.editor.tx(
            (tx) => {
              tx.setSelection(nextSel);
            },
            { origin: 'external-text:extend', save: false }
          );
          this.setHeldHiddenSelection(nextSel, 'anchor');
          return;
        }
      }
    }

    const sameAsExported =
      domSel.anchorNode === held.exportedDomNode &&
      domSel.anchorOffset === held.exportedDomOffset &&
      domSel.focusNode === held.exportedDomNode &&
      domSel.focusOffset === held.exportedDomOffset;

    if (sameAsExported) {
      // Keep the held hidden-end model selection intact against stray selectionchange events
      ev.stopImmediatePropagation();
      return;
    }

    // Browser or page JS moved the DOM selection elsewhere; release held selection
    this.assignHeldHiddenSelection(null);
  }

  private handleEditableKeyDown(ev: KeyboardEvent): void {
    if (ev.defaultPrevented || this.entries.size === 0) return;
    const root = this.rootElement;
    if (!root) return;
    const { target } = ev;
    if (
      target instanceof Element &&
      target.closest('[data-foreign-surface="external-text"]')
    ) {
      return;
    }
    if (MODIFIER_KEYS.has(ev.key)) return;

    if (this.heldHiddenSelection) {
      if (this.syncModelSelectionFromDOMIfDiverged()) {
        return;
      }
      const held = this.heldHiddenSelection;
      const { key } = ev;
      const isNavKey =
        key === 'ArrowLeft' ||
        key === 'ArrowRight' ||
        key === 'ArrowUp' ||
        key === 'ArrowDown' ||
        key === 'Home' ||
        key === 'End' ||
        key === 'PageUp' ||
        key === 'PageDown';

      if (isNavKey && ev.shiftKey) {
        if (key === 'PageUp' || key === 'PageDown') {
          const children = this.editor.read.children(this.normRoot);
          const edge =
            key === 'PageUp'
              ? findFirstLeafPoint(children)
              : findLastLeafPoint(children);
          if (edge) {
            // native-override: extend held cross-boundary selection to document edge in model
            ev.preventDefault();
            ev.stopImmediatePropagation();
            const nextSel = {
              anchor: held.modelSelection.anchor,
              focus: edge,
              kind: 'text' as const,
              ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
            };
            this.editor.tx(
              (tx) => {
                tx.setSelection(nextSel);
              },
              { origin: 'external-text:extend', save: false }
            );
            this.setHeldHiddenSelection(nextSel, 'anchor');
            return;
          }
        }

        // Case: focus itself is currently hidden inside an external text entry (e.g. Shift+ArrowUp entering host)
        if (held.hiddenEnd === 'focus') {
          const focusEntry = this.entryAtTextPath(
            held.modelSelection.focus.path
          );
          if (focusEntry) {
            const binding = this.readBinding(focusEntry.elementKey);
            if (binding) {
              // native-override: move hidden selection focus inside external text entry via model
              ev.preventDefault();
              ev.stopImmediatePropagation();
              const curOff = held.modelSelection.focus.offset;
              const { text } = binding.text;
              let nextFocus: Point | null = null;
              if (key === 'ArrowUp') {
                const moved = moveLineOffsetInText(text, curOff, 'up');
                if (moved !== null) {
                  nextFocus = { offset: moved, path: binding.textPath };
                } else {
                  const prevIdx = (binding.path[0] ?? 0) - 1;
                  const prevBlock =
                    prevIdx >= 0
                      ? this.editor.read.blockAt(prevIdx, this.normRoot)
                      : null;
                  if (prevBlock && isElementNode(prevBlock)) {
                    nextFocus = findFirstLeafPoint(prevBlock.children, [
                      prevIdx,
                    ]);
                  } else if (prevBlock && isTextNode(prevBlock)) {
                    nextFocus = { offset: 0, path: [prevIdx] };
                  }
                }
              } else if (key === 'ArrowDown') {
                const moved = moveLineOffsetInText(text, curOff, 'down');
                if (moved !== null) {
                  nextFocus = { offset: moved, path: binding.textPath };
                } else {
                  nextFocus = findAdjacentEdgePoint(
                    this.editor,
                    binding.path,
                    'forward',
                    this.normRoot
                  );
                }
              } else if (key === 'ArrowLeft') {
                nextFocus =
                  curOff > 0
                    ? { offset: curOff - 1, path: binding.textPath }
                    : findAdjacentEdgePoint(
                        this.editor,
                        binding.path,
                        'backward',
                        this.normRoot
                      );
              } else if (key === 'ArrowRight') {
                nextFocus =
                  curOff < text.length
                    ? { offset: curOff + 1, path: binding.textPath }
                    : findAdjacentEdgePoint(
                        this.editor,
                        binding.path,
                        'forward',
                        this.normRoot
                      );
              }

              if (nextFocus) {
                const nextSel = {
                  anchor: held.modelSelection.anchor,
                  focus: nextFocus,
                  kind: 'text' as const,
                  ...(this.normRoot !== undefined
                    ? { root: this.normRoot }
                    : {}),
                };
                this.editor.tx(
                  (tx) => {
                    tx.setSelection(nextSel);
                  },
                  { origin: 'external-text:extend', save: false }
                );
              }
              return;
            }
          }
        }

        // Case: anchor is hidden in external text entry, focus is in native DOM
        if (held.hiddenEnd === 'anchor') {
          const anchorBlockIdx = held.modelSelection.anchor.path[0] ?? -1;
          const focusBlockIdx = held.modelSelection.focus.path[0] ?? -1;
          if (
            key === 'ArrowUp' &&
            focusBlockIdx === anchorBlockIdx + 1 &&
            held.modelSelection.focus.offset === 0
          ) {
            const aboveIdx = anchorBlockIdx - 1;
            if (aboveIdx >= 0) {
              const aboveBlock = this.editor.read.blockAt(
                aboveIdx,
                this.normRoot
              );
              const aboveTarget =
                aboveBlock && isElementNode(aboveBlock)
                  ? findFirstLeafPoint(aboveBlock.children, [aboveIdx])
                  : aboveBlock && isTextNode(aboveBlock)
                    ? { offset: 0, path: [aboveIdx] }
                    : null;
              if (aboveTarget) {
                // native-override: extend selection above external text anchor without browser jumping across host
                ev.preventDefault();
                ev.stopImmediatePropagation();
                const nextSel = {
                  anchor: held.modelSelection.anchor,
                  focus: aboveTarget,
                  kind: 'text' as const,
                  ...(this.normRoot !== undefined
                    ? { root: this.normRoot }
                    : {}),
                };
                this.editor.tx(
                  (tx) => {
                    tx.setSelection(nextSel);
                  },
                  { origin: 'external-text:extend', save: false }
                );
                this.setHeldHiddenSelection(nextSel, 'anchor');
                return;
              }
            }
          }

          if (
            key === 'Home' ||
            key === 'End' ||
            (ev.metaKey && (key === 'ArrowLeft' || key === 'ArrowRight'))
          ) {
            const focusBlock = this.editor.read.blockAt(
              focusBlockIdx,
              this.normRoot
            );
            const toStart = key === 'Home' || key === 'ArrowLeft';
            const edge =
              focusBlock && isElementNode(focusBlock)
                ? toStart
                  ? findFirstLeafPoint(focusBlock.children, [focusBlockIdx])
                  : findLastLeafPoint(focusBlock.children, [focusBlockIdx])
                : focusBlock && isTextNode(focusBlock)
                  ? {
                      offset: toStart ? 0 : focusBlock.text.length,
                      path: [focusBlockIdx],
                    }
                  : null;
            if (edge) {
              // native-override: extend held selection to focus block boundary in model directly
              ev.preventDefault();
              ev.stopImmediatePropagation();
              const nextSel = {
                anchor: held.modelSelection.anchor,
                focus: edge,
                kind: 'text' as const,
                ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
              };
              this.editor.tx(
                (tx) => {
                  tx.setSelection(nextSel);
                },
                { origin: 'external-text:extend', save: false }
              );
              this.setHeldHiddenSelection(nextSel, 'anchor');
              return;
            }
          }

          // Let the browser extend natively from exportedDomPoint, then preserve hidden anchor on selectionchange
          this.clearShiftExtendTimer();
          this.pendingShiftExtend = true;
          this.pendingShiftTimer = setTimeout(() => {
            this.pendingShiftExtend = false;
            this.pendingShiftTimer = null;
          }, 100);
          return;
        }
      }

      if (isNavKey && !ev.shiftKey) {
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
            this.editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: nextPt,
                  focus: nextPt,
                  kind: 'text',
                  ...(this.normRoot !== undefined
                    ? { root: this.normRoot }
                    : {}),
                });
              },
              { origin: 'external-text:word-move', save: false }
            );
            this.writeCollapsedDOMPoint(nextPt);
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
          const curSel = this.editor.read.selection();
          if (
            curSel?.kind === 'text' &&
            getSelectionRoot(curSel) === this.normRoot &&
            (this.entryAtTextPath(curSel.anchor.path) ||
              this.entryAtTextPath(curSel.focus.path))
          ) {
            this.editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: targetPt,
                  focus: targetPt,
                  kind: 'text',
                  ...(this.normRoot !== undefined
                    ? { root: this.normRoot }
                    : {}),
                });
              },
              { origin: 'external-text:collapse-held', save: false }
            );
          }
        }, 0);
        return;
      }

      if (
        key === 'Enter' &&
        !ev.metaKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !this.readOnly &&
        !this.editor.read.readOnly()
      ) {
        // native-override: replace held cross-boundary selection with line break through model transaction
        ev.preventDefault();
        ev.stopImmediatePropagation();
        this.replaceHeldSelectionWithBreak(held.modelSelection);
        return;
      }

      if (
        (key === 'Backspace' || key === 'Delete') &&
        !ev.metaKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !this.readOnly &&
        !this.editor.read.readOnly()
      ) {
        // native-override: delete held cross-boundary selection across external text through model transaction
        ev.preventDefault();
        ev.stopImmediatePropagation();
        this.replaceHeldSelectionWithText(held.modelSelection, '');
        return;
      }

      return;
    }

    // No held hidden selection: check entering an adjacent external text block via Arrow / Shift+Arrow
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (
      ev.key !== 'ArrowUp' &&
      ev.key !== 'ArrowDown' &&
      ev.key !== 'ArrowLeft' &&
      ev.key !== 'ArrowRight'
    ) {
      return;
    }

    const sel = this.editor.read.selection();
    if (
      !sel ||
      sel.kind !== 'text' ||
      getSelectionRoot(sel) !== this.normRoot
    ) {
      return;
    }
    const focusIdx = sel.focus.path[0];
    if (focusIdx === undefined) return;
    const focusBlock = this.editor.read.blockAt(focusIdx, this.normRoot);
    if (!focusBlock || !isElementNode(focusBlock)) return;
    const firstPt = findFirstLeafPoint(focusBlock.children, [focusIdx]);
    const lastPt = findLastLeafPoint(focusBlock.children, [focusIdx]);
    const atBlockStart = Boolean(
      firstPt &&
      pathEquals(sel.focus.path, firstPt.path) &&
      sel.focus.offset === 0
    );
    const atBlockEnd = Boolean(
      lastPt &&
      pathEquals(sel.focus.path, lastPt.path) &&
      sel.focus.offset === lastPt.offset
    );
    const focusRect =
      ev.key === 'ArrowUp' || ev.key === 'ArrowDown'
        ? this.getFocusCaretRect()
        : null;
    const onFirstLine =
      atBlockStart ||
      (ev.key === 'ArrowUp' &&
        Boolean(
          firstPt &&
          (() => {
            const firstRect = this.getDOMPointRect(firstPt);
            if (
              focusRect &&
              firstRect &&
              (focusRect.height > 0 || focusRect.width > 0) &&
              (firstRect.height > 0 || firstRect.width > 0)
            ) {
              return (
                Math.abs(focusRect.top - firstRect.top) <= 4 ||
                focusRect.top <= firstRect.bottom
              );
            }
            const leaf = this.editor.read.node(sel.focus.path, this.normRoot);
            return (
              leaf &&
              isTextNode(leaf) &&
              !leaf.text.slice(0, sel.focus.offset).includes('\n')
            );
          })()
        ));
    const onLastLine =
      atBlockEnd ||
      (ev.key === 'ArrowDown' &&
        Boolean(
          lastPt &&
          (() => {
            const lastRect = this.getDOMPointRect(lastPt);
            if (
              focusRect &&
              lastRect &&
              (focusRect.height > 0 || focusRect.width > 0) &&
              (lastRect.height > 0 || lastRect.width > 0)
            ) {
              return (
                Math.abs(lastRect.bottom - focusRect.bottom) <= 4 ||
                focusRect.bottom >= lastRect.top
              );
            }
            const leaf = this.editor.read.node(sel.focus.path, this.normRoot);
            return (
              leaf &&
              isTextNode(leaf) &&
              !leaf.text.slice(sel.focus.offset).includes('\n')
            );
          })()
        ));

    if (
      ((ev.key === 'ArrowUp' && onFirstLine) ||
        (ev.key === 'ArrowLeft' && atBlockStart)) &&
      focusIdx > 0
    ) {
      const prevEntry = this.findEntryAtBlockIndex(focusIdx - 1);
      if (prevEntry) {
        const binding = this.readBinding(prevEntry.elementKey);
        if (binding) {
          // native-override: enter preceding external text block at matching caret column from native DOM
          ev.preventDefault();
          ev.stopImmediatePropagation();
          let offset = binding.text.text.length;
          if (ev.key === 'ArrowUp' && prevEntry.view?.offsetAt) {
            const caretX =
              focusRect && Number.isFinite(focusRect.left)
                ? focusRect.left
                : this.getCaretClientX();
            if (caretX !== null) {
              const queried = this.queryOffsetAt(prevEntry, 'end', caretX);
              if (queried !== null) offset = queried;
            }
          }
          const targetPt: Point = { offset, path: binding.textPath };
          const nextSel = {
            anchor: ev.shiftKey ? sel.anchor : targetPt,
            focus: targetPt,
            kind: 'text' as const,
            ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
          };
          this.editor.tx(
            (tx) => {
              tx.setSelection(nextSel);
            },
            { origin: 'external-text:enter', save: false }
          );
          if (!ev.shiftKey) {
            this.focusEntry(prevEntry);
          } else {
            this.setHeldHiddenSelection(nextSel, 'focus');
          }
          return;
        }
      }
    }

    if (
      (ev.key === 'ArrowDown' && onLastLine) ||
      (ev.key === 'ArrowRight' && atBlockEnd)
    ) {
      const nextEntry = this.findEntryAtBlockIndex(focusIdx + 1);
      if (nextEntry) {
        const binding = this.readBinding(nextEntry.elementKey);
        if (binding) {
          // native-override: enter following external text block at matching caret column from native DOM
          ev.preventDefault();
          ev.stopImmediatePropagation();
          let offset = 0;
          if (ev.key === 'ArrowDown' && nextEntry.view?.offsetAt) {
            const caretX =
              focusRect && Number.isFinite(focusRect.left)
                ? focusRect.left
                : this.getCaretClientX();
            if (caretX !== null) {
              const queried = this.queryOffsetAt(nextEntry, 'start', caretX);
              if (queried !== null) offset = queried;
            }
          }
          const targetPt: Point = { offset, path: binding.textPath };
          const nextSel = {
            anchor: ev.shiftKey ? sel.anchor : targetPt,
            focus: targetPt,
            kind: 'text' as const,
            ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
          };
          this.editor.tx(
            (tx) => {
              tx.setSelection(nextSel);
            },
            { origin: 'external-text:enter', save: false }
          );
          if (!ev.shiftKey) {
            this.focusEntry(nextEntry);
          } else {
            this.setHeldHiddenSelection(nextSel, 'focus');
          }
        }
      }
    }
  }

  private handleEditableBeforeInput(ev: InputEvent): void {
    if (ev.defaultPrevented || this.entries.size === 0) return;
    if (this.readOnly || this.editor.read.readOnly()) return;
    const { target } = ev;
    if (
      target instanceof Element &&
      target.closest('[data-foreign-surface="external-text"]')
    ) {
      return;
    }
    if (!this.heldHiddenSelection) {
      if (
        ev.inputType === 'insertText' ||
        ev.inputType === 'insertReplacementText'
      ) {
        const curSel = this.editor.read.selection();
        if (
          curSel?.kind === 'text' &&
          getSelectionRoot(curSel) === this.normRoot
        ) {
          const [startPt, endPt] =
            comparePoints(curSel.anchor, curSel.focus) <= 0
              ? [curSel.anchor, curSel.focus]
              : [curSel.focus, curSel.anchor];
          const startBlock = startPt.path[0] ?? 0;
          const endBlock = endPt.path[0] ?? 0;
          if (
            startBlock < endBlock &&
            startPt.offset === 0 &&
            endPt.offset === 0
          ) {
            let spansExternal = false;
            for (let b = startBlock + 1; b < endBlock; b += 1) {
              if (this.findEntryAtBlockIndex(b)) {
                spansExternal = true;
                break;
              }
            }
            if (spansExternal) {
              // native-override: replace selection spanning external text blocks with typed text in model
              ev.preventDefault();
              ev.stopImmediatePropagation();
              const text = ev.data ?? '';
              this.editor.tx(
                (tx) => {
                  const removeCount = endBlock - startBlock;
                  if (removeCount > 0) {
                    tx.removeNodes([], startBlock, removeCount, this.normRoot);
                  }
                  tx.insertNodes(
                    [],
                    startBlock,
                    [{ children: [{ text }], type: 'paragraph' }],
                    this.normRoot
                  );
                  const nextPt: Point = {
                    offset: text.length,
                    path: [startBlock, 0],
                  };
                  tx.setSelection({
                    anchor: nextPt,
                    focus: nextPt,
                    kind: 'text',
                    ...(this.normRoot !== undefined
                      ? { root: this.normRoot }
                      : {}),
                  });
                },
                { origin: 'external-text:replace-spanning' }
              );
              return;
            }
          }
        }
      }
      return;
    }
    if (this.syncModelSelectionFromDOMIfDiverged()) return;

    const held = this.heldHiddenSelection;
    if (
      ev.inputType === 'insertText' ||
      ev.inputType === 'insertReplacementText'
    ) {
      // native-override: replace held cross-boundary selection with inserted text through model transaction
      ev.preventDefault();
      ev.stopImmediatePropagation();
      this.pendingImeHeldSelection = null;
      this.replaceHeldSelectionWithText(held.modelSelection, ev.data ?? '');
      return;
    }
    if (
      ev.inputType === 'insertParagraph' ||
      ev.inputType === 'insertLineBreak'
    ) {
      // native-override: replace held cross-boundary selection with paragraph break through model transaction
      ev.preventDefault();
      ev.stopImmediatePropagation();
      this.replaceHeldSelectionWithBreak(held.modelSelection);
      return;
    }
    if (
      ev.inputType === 'deleteContentBackward' ||
      ev.inputType === 'deleteContentForward'
    ) {
      // native-override: delete held cross-boundary selection on beforeinput through model transaction
      ev.preventDefault();
      ev.stopImmediatePropagation();
      this.replaceHeldSelectionWithText(held.modelSelection, '');
    }
  }

  private handleEditableCompositionStart(ev: CompositionEvent): void {
    const { target } = ev;
    if (
      target instanceof Element &&
      target.closest('[data-foreign-surface="external-text"]')
    ) {
      return;
    }
    if (!this.heldHiddenSelection) return;
    if (this.syncModelSelectionFromDOMIfDiverged()) return;
    this.pendingImeHeldSelection = this.heldHiddenSelection.modelSelection;
    ev.stopImmediatePropagation();
  }

  private handleEditableCompositionEnd(ev: CompositionEvent): void {
    const { target } = ev;
    if (
      target instanceof Element &&
      target.closest('[data-foreign-surface="external-text"]')
    ) {
      return;
    }
    const pendingSel = this.pendingImeHeldSelection;
    this.pendingImeHeldSelection = null;
    if (!pendingSel) return;
    ev.stopImmediatePropagation();
    const text = ev.data ?? '';
    this.replaceHeldSelectionWithText(pendingSel, text);
    this.flush();
  }

  private replaceHeldSelectionWithText(
    sel: HeldHiddenSelection['modelSelection'],
    text: string
  ): void {
    this.assignHeldHiddenSelection(null);
    const [startPt, endPt] =
      comparePoints(sel.anchor, sel.focus) <= 0
        ? [sel.anchor, sel.focus]
        : [sel.focus, sel.anchor];
    const startEntry = this.entryAtTextPath(startPt.path);
    const endEntry = this.entryAtTextPath(endPt.path);
    const startBlockIdx = startPt.path[0] ?? 0;
    const endBlockIdx = endPt.path[0] ?? 0;

    if (!startEntry && endEntry && startBlockIdx < endBlockIdx) {
      const endBinding = this.readBinding(endEntry.elementKey);
      const startLeaf = this.editor.read.node(startPt.path, this.normRoot);
      if (endBinding && startLeaf && isTextNode(startLeaf)) {
        const tail = endBinding.text.text.slice(endPt.offset);
        const nlIdx = tail.indexOf('\n');
        if (nlIdx !== -1) {
          const joinChunk = tail.slice(0, nlIdx);
          const deleteFromEndHost = endPt.offset + nlIdx + 1;
          this.editor.tx(
            (tx) => {
              const startTailLen = startLeaf.text.length - startPt.offset;
              if (startTailLen > 0) {
                tx.deleteText(
                  startPt.path,
                  startPt.offset,
                  startTailLen,
                  this.normRoot
                );
              }
              const insertPayload = text + joinChunk;
              if (insertPayload.length > 0) {
                tx.insertText(
                  startPt.path,
                  startPt.offset,
                  insertPayload,
                  this.normRoot
                );
              }
              const midCount = endBlockIdx - startBlockIdx - 1;
              if (midCount > 0) {
                tx.removeNodes([], startBlockIdx + 1, midCount, this.normRoot);
              }
              const shiftedEndPath: Path = [
                startBlockIdx + 1,
                ...endBinding.textPath.slice(1),
              ];
              if (deleteFromEndHost > 0) {
                tx.deleteText(
                  shiftedEndPath,
                  0,
                  deleteFromEndHost,
                  this.normRoot
                );
              }
              const nextPt: Point = {
                offset: startPt.offset + text.length,
                path: startPt.path,
              };
              tx.setSelection({
                anchor: nextPt,
                focus: nextPt,
                kind: 'text',
                ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
              });
            },
            { origin: 'external-text:replace-held' }
          );
          return;
        }
      }
    }

    if (startEntry && !endEntry && startBlockIdx < endBlockIdx) {
      const startBinding = this.readBinding(startEntry.elementKey);
      const endLeaf = this.editor.read.node(endPt.path, this.normRoot);
      if (startBinding && endLeaf && isTextNode(endLeaf)) {
        const endTail = endLeaf.text.slice(endPt.offset);
        const startRemoveLen = startBinding.text.text.length - startPt.offset;
        this.editor.tx(
          (tx) => {
            if (startRemoveLen > 0) {
              tx.deleteText(
                startBinding.textPath,
                startPt.offset,
                startRemoveLen,
                this.normRoot
              );
            }
            const combined = text + endTail;
            if (combined.length > 0) {
              tx.insertText(
                startBinding.textPath,
                startPt.offset,
                combined,
                this.normRoot
              );
            }
            tx.removeNodes(
              [],
              startBlockIdx + 1,
              endBlockIdx - startBlockIdx,
              this.normRoot
            );
            const nextPt: Point = {
              offset: startPt.offset + text.length,
              path: startBinding.textPath,
            };
            tx.setSelection({
              anchor: nextPt,
              focus: nextPt,
              kind: 'text',
              ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
            });
          },
          { origin: 'external-text:replace-held' }
        );
        return;
      }
    }

    this.editor.tx(
      (tx) => {
        tx.text.delete({
          at: { anchor: sel.anchor, focus: sel.focus },
          root: this.normRoot,
        });
        const after = tx.selection();
        const insertPt = after?.kind === 'text' ? after.anchor : startPt;
        if (text.length > 0) {
          tx.insertText(insertPt.path, insertPt.offset, text, this.normRoot);
        }
        const nextPt: Point = {
          offset: insertPt.offset + text.length,
          path: insertPt.path,
        };
        tx.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
        });
      },
      { origin: 'external-text:replace-held' }
    );
  }

  private replaceHeldSelectionWithBreak(
    sel: HeldHiddenSelection['modelSelection']
  ): void {
    this.assignHeldHiddenSelection(null);
    const [startPt, endPt] =
      comparePoints(sel.anchor, sel.focus) <= 0
        ? [sel.anchor, sel.focus]
        : [sel.focus, sel.anchor];
    const startEntry = this.entryAtTextPath(startPt.path);
    const endEntry = this.entryAtTextPath(endPt.path);
    const startBlockIdx = startPt.path[0] ?? 0;
    const endBlockIdx = endPt.path[0] ?? 0;

    if (!startEntry && endEntry && startBlockIdx < endBlockIdx) {
      const endBinding = this.readBinding(endEntry.elementKey);
      const startLeaf = this.editor.read.node(startPt.path, this.normRoot);
      if (endBinding && startLeaf && isTextNode(startLeaf)) {
        const tail = endBinding.text.text.slice(endPt.offset);
        const nlIdx = tail.indexOf('\n');
        if (nlIdx !== -1) {
          const joinChunk = tail.slice(0, nlIdx);
          const deleteFromEndHost = endPt.offset + nlIdx + 1;
          this.editor.tx(
            (tx) => {
              const startTailLen = startLeaf.text.length - startPt.offset;
              if (startTailLen > 0) {
                tx.deleteText(
                  startPt.path,
                  startPt.offset,
                  startTailLen,
                  this.normRoot
                );
              }
              const midCount = endBlockIdx - startBlockIdx - 1;
              if (midCount > 0) {
                tx.removeNodes([], startBlockIdx + 1, midCount, this.normRoot);
              }
              const shiftedEndPath: Path = [
                startBlockIdx + 1,
                ...endBinding.textPath.slice(1),
              ];
              if (deleteFromEndHost > 0) {
                tx.deleteText(
                  shiftedEndPath,
                  0,
                  deleteFromEndHost,
                  this.normRoot
                );
              }
              tx.insertNodes(
                [],
                startBlockIdx + 1,
                [{ children: [{ text: joinChunk }], type: 'paragraph' }],
                this.normRoot
              );
              const nextPt: Point = {
                offset: 0,
                path: [startBlockIdx + 1, 0],
              };
              tx.setSelection({
                anchor: nextPt,
                focus: nextPt,
                kind: 'text',
                ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
              });
            },
            { origin: 'external-text:break-held' }
          );
          return;
        }
      }
    }

    if (startEntry && !endEntry && startBlockIdx < endBlockIdx) {
      const startBinding = this.readBinding(startEntry.elementKey);
      if (startBinding) {
        const startRemoveLen = startBinding.text.text.length - startPt.offset;
        this.editor.tx(
          (tx) => {
            if (startRemoveLen > 0) {
              tx.deleteText(
                startBinding.textPath,
                startPt.offset,
                startRemoveLen,
                this.normRoot
              );
            }
            const midCount = endBlockIdx - startBlockIdx - 1;
            if (midCount > 0) {
              tx.removeNodes([], startBlockIdx + 1, midCount, this.normRoot);
            }
            const nextEndPath: Path = [
              startBlockIdx + 1,
              ...endPt.path.slice(1),
            ];
            if (endPt.offset > 0) {
              tx.deleteText(nextEndPath, 0, endPt.offset, this.normRoot);
            }
            const nextPt: Point = { offset: 0, path: nextEndPath };
            tx.setSelection({
              anchor: nextPt,
              focus: nextPt,
              kind: 'text',
              ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
            });
          },
          { origin: 'external-text:break-held' }
        );
        return;
      }
    }

    this.editor.tx(
      (tx) => {
        tx.text.delete({
          at: { anchor: sel.anchor, focus: sel.focus },
          root: this.normRoot,
        });
        const after = tx.selection();
        if (!after || after.kind !== 'text') {
          tx.setSelection({
            anchor: startPt,
            focus: startPt,
            kind: 'text',
            ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
          });
        }
        tx.break.insert({ root: this.normRoot });
      },
      { origin: 'external-text:break-held' }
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

  private getFocusCaretRect(): DOMRect | null {
    const root = this.rootElement;
    if (!root) return null;
    const domSel = root.ownerDocument.getSelection();
    if (!domSel || !domSel.focusNode) return null;
    try {
      const range = root.ownerDocument.createRange();
      range.setStart(domSel.focusNode, domSel.focusOffset);
      range.collapse(true);
      const rects = range.getClientRects();
      if (rects.length > 0 && (rects[0].height > 0 || rects[0].width > 0)) {
        return rects[0];
      }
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
      // fall through to getRangeAt(0)
    }
    const range = readDOMSelectionRange(domSel);
    return range ? range.getBoundingClientRect() : null;
  }

  private getDOMPointRect(pt: Point): DOMRect | null {
    const root = this.rootElement;
    if (!root) return null;
    const resolved = this.resolveNativeDOMPoint(pt);
    if (!resolved) return null;
    try {
      const range = root.ownerDocument.createRange();
      range.setStart(resolved[0], resolved[1]);
      range.collapse(true);
      const rects = range.getClientRects();
      if (rects.length > 0 && (rects[0].height > 0 || rects[0].width > 0)) {
        return rects[0];
      }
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
      // ignore invalid DOM range
    }
    return null;
  }

  private getCaretClientX(): number | null {
    const rect = this.getFocusCaretRect();
    return rect && Number.isFinite(rect.left) ? rect.left : null;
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
    const doc = root.ownerDocument as Document & {
      caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
      caretRangeFromPoint?: (cx: number, cy: number) => Range | null;
    };
    const getBlock = (idx: number) =>
      this.editor.read.blockAt(idx, this.normRoot);

    let lineTop: number | null = null;
    let targetY: number | null = null;
    const edgeDom = this.resolveNativeDOMPoint(edge);
    if (edgeDom) {
      try {
        const edgeRange = doc.createRange();
        edgeRange.setStart(edgeDom[0], edgeDom[1]);
        edgeRange.collapse(true);
        const r =
          edgeRange.getClientRects()[0] ?? edgeRange.getBoundingClientRect();
        if (r && (r.height > 0 || r.top !== 0 || r.left !== 0)) {
          lineTop = r.top;
          targetY = r.top + Math.max(r.height, 4) / 2;
        }
      } catch {
        // fall through to block bounding box
      }
    }

    const blockRect = blockEl.getBoundingClientRect();
    if (targetY === null && blockRect.height > 0) {
      targetY =
        direction === 'backward' ? blockRect.bottom - 4 : blockRect.top + 4;
    }

    let caretCandidate: Point | null = null;
    if (targetY !== null && blockRect.width > 0) {
      const clampedX = Math.max(
        blockRect.left + 1,
        Math.min(blockRect.right - 1, x)
      );
      let domNode: Node | null = null;
      let domOff = 0;
      const caretRangeFromPointFn: unknown = Reflect.get(
        doc,
        'caretRangeFromPoint'
      );
      if (typeof caretRangeFromPointFn === 'function') {
        const r = (
          caretRangeFromPointFn as (x: number, y: number) => Range | null
        ).call(doc, clampedX, targetY);
        if (r) {
          domNode = r.startContainer;
          domOff = r.startOffset;
        }
      } else if (typeof doc.caretPositionFromPoint === 'function') {
        const pos = doc.caretPositionFromPoint(clampedX, targetY);
        if (pos) {
          domNode = pos.offsetNode;
          domOff = pos.offset;
        }
      }
      if (domNode && blockEl.contains(domNode)) {
        const pt = fromDOMPoint(root, getBlock, domNode, domOff);
        if (pt && pt.path[0] === targetBlockIdx) {
          caretCandidate = pt;
        }
      }
    }

    // Refine against exact visual line character offsets so wrapped lines and
    // padding edges always pick the nearest character column to `x`.
    if (typeof doc.createTreeWalker === 'function') {
      const SHOW_TEXT = 4;
      const walker = doc.createTreeWalker(blockEl, SHOW_TEXT);
      const probe = doc.createRange();
      let targetLineTop = lineTop;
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
            if (targetLineTop === null) {
              targetLineTop = rect.top;
            } else if (
              direction === 'backward' &&
              rect.top > targetLineTop + 2
            ) {
              targetLineTop = rect.top;
            } else if (
              direction === 'forward' &&
              rect.top < targetLineTop - 2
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
          const exactPt = fromDOMPoint(
            root,
            getBlock,
            bestSample.node,
            bestSample.offset
          );
          if (exactPt && exactPt.path[0] === targetBlockIdx) {
            return exactPt;
          }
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
        entry.compositionBaseSelection = entry.state.selection
          ? {
              anchor: entry.state.selection.anchor,
              focus: entry.state.selection.focus,
            }
          : { anchor: 0, focus: 0 };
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
        const sel = this.editor.read.selection();
        if (
          !sel ||
          sel.kind !== 'text' ||
          getSelectionRoot(sel) !== this.normRoot ||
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
        const prevBlock =
          direction === 'backward' && hostBlockIdx > 0
            ? this.editor.read.blockAt(hostBlockIdx - 1, this.normRoot)
            : null;
        const prevEndPt =
          prevBlock && isElementNode(prevBlock)
            ? findLastLeafPoint(prevBlock.children, [hostBlockIdx - 1])
            : prevBlock && isTextNode(prevBlock)
              ? { offset: prevBlock.text.length, path: [hostBlockIdx - 1] }
              : null;
        const res =
          direction === 'backward' && nlIdx >= 0 && prevEndPt
            ? this.editor.tx(
                (tx) => {
                  const joinChunk = binding.text.text.slice(0, nlIdx);
                  if (joinChunk.length > 0) {
                    tx.insertText(
                      prevEndPt.path,
                      prevEndPt.offset,
                      joinChunk,
                      this.normRoot
                    );
                  }
                  tx.deleteText(binding.textPath, 0, nlIdx + 1, this.normRoot);
                  tx.setSelection({
                    anchor: prevEndPt,
                    focus: prevEndPt,
                    kind: 'text',
                    ...(this.normRoot !== undefined
                      ? { root: this.normRoot }
                      : {}),
                  });
                },
                { merge: false, origin: 'external-text:deleteOut' }
              )
            : this.editor.tx(
                (tx) => {
                  if (direction === 'backward') {
                    tx.text.deleteBackward({
                      root: this.normRoot,
                      unit: 'character',
                    });
                  } else {
                    tx.text.deleteForward({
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
          if (selected) {
            this.focusEntry(selected);
          } else if (this.rootElement) {
            this.rootElement.focus({ preventScroll: true });
            const nextSel = this.editor.read.selection();
            if (
              nextSel?.kind === 'text' &&
              getSelectionRoot(nextSel) === this.normRoot
            ) {
              this.writeCollapsedDOMPoint(nextSel.focus);
            }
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
          landed = this.editor.tx(
            (tx) => {
              for (let i = normalized.changes.length - 1; i >= 0; i -= 1) {
                const patch = normalized.changes[i];
                if (patch.to > patch.from) {
                  tx.deleteText(
                    binding.textPath,
                    patch.from,
                    patch.to - patch.from,
                    this.normRoot
                  );
                }
                if (patch.insert.length > 0) {
                  tx.insertText(
                    binding.textPath,
                    patch.from,
                    patch.insert,
                    this.normRoot
                  );
                }
              }
              tx.setSelection({
                anchor: {
                  offset: input.selection.anchor,
                  path: binding.textPath,
                },
                focus: {
                  offset: input.selection.focus,
                  path: binding.textPath,
                },
                kind: 'text',
                ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
              });
            },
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
        const rawEdge = findAdjacentEdgePoint(
          this.editor,
          binding.path,
          direction,
          this.normRoot
        );
        if (!rawEdge) return;
        const edge =
          typeof x === 'number' && Number.isFinite(x)
            ? this.resolveAdjacentPointAtX(rawEdge, direction, x)
            : rawEdge;

        const prevSel = this.editor.read.selection();
        const sameRootPrev =
          prevSel?.kind === 'text' &&
          getSelectionRoot(prevSel) === this.normRoot
            ? prevSel
            : null;
        const anchorPt = extend && sameRootPrev ? sameRootPrev.anchor : edge;
        const nextSel = {
          anchor: anchorPt,
          focus: edge,
          kind: 'text' as const,
          ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
        };

        this.endComposition(entry, true);
        this.rootFocusHold = null;

        // Focus the outer editable BEFORE setting selection so syncSelectionToDOM sees activeElement === rootElement
        if (this.rootElement) {
          this.rootElement.focus({ preventScroll: true });
        }

        this.editor.tx(
          (tx) => {
            tx.setSelection(nextSel);
          },
          { origin: 'external-text:navigateOut', save: false }
        );

        if (extend) {
          this.setHeldHiddenSelection(nextSel, 'anchor');
        } else {
          this.assignHeldHiddenSelection(null);
          this.writeCollapsedDOMPoint(edge);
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
        this.editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: { offset: selection.anchor, path: binding.textPath },
              focus: { offset: selection.focus, path: binding.textPath },
              kind: 'text',
              ...(this.normRoot !== undefined ? { root: this.normRoot } : {}),
            });
          },
          { origin: 'external-text:select', save: false }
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
  readonly contentDOM: HTMLElement | null;
  readonly elementKey: NodeKey;
  readonly elementPath: Path;
  readonly remountVersion: number;
  readonly runtime: ExternalTextRuntime;
}): React.ReactElement {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const registrationRef = useRef<{
    destroy: (expectFocusHandOff?: boolean) => void;
    update: (nextConfig: TConfig, nextAriaLabel?: string) => void;
  } | null>(null);
  const latestPropsRef = useRef({ ariaLabel, config });

  useLayoutEffect(() => {
    latestPropsRef.current = { ariaLabel, config };
  }, [ariaLabel, config]);

  // Detach canonical contentDOM while the external host owns projection so there is zero duplicate canonical DOM
  useLayoutEffect(() => {
    if (!contentDOM) return undefined;
    const prevParent = contentDOM.parentNode;
    const prevNextSibling = contentDOM.nextSibling;
    const restoreParent =
      prevParent ??
      (contentDOM as { readonly __edLogicalParent?: HTMLElement | null })
        .__edLogicalParent ??
      null;
    if (restoreParent instanceof HTMLElement) {
      linkExternalWidgetContentDOM(contentDOM, restoreParent);
    }
    if (contentDOM.parentNode) {
      contentDOM.remove();
    }
    return () => {
      if (
        restoreParent &&
        restoreParent.isConnected &&
        !contentDOM.parentNode
      ) {
        if (
          prevNextSibling?.parentNode === restoreParent &&
          'before' in prevNextSibling
        ) {
          prevNextSibling.before(contentDOM);
        } else {
          restoreParent.appendChild(contentDOM);
        }
        runtime.flush();
      }
    };
  }, [contentDOM, runtime]);

  useLayoutEffect(() => {
    const hostEl = hostRef.current;
    if (!hostEl) {
      throw new Error('externalText must mount inside EditorContent.');
    }
    const mounted = runtime.register({
      adapter,
      ariaLabel: latestPropsRef.current.ariaLabel,
      config: latestPropsRef.current.config,
      elementKey,
      host: hostEl,
    });
    registrationRef.current = mounted;
    return () => {
      const hadFocus = holdsFocusIn(hostEl) || runtime.isFocusedHost(hostEl);
      if (registrationRef.current === mounted) {
        registrationRef.current = null;
      }
      mounted.destroy(hadFocus);
      if (hadFocus) {
        runtime.handOffFocusAfterUnmount(hostEl);
      }
    };
  }, [adapter, elementKey, remountVersion, runtime]);

  useLayoutEffect(() => {
    registrationRef.current?.update(config, ariaLabel);
  }, [ariaLabel, config]);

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

  const [tick, bumpTick] = useState(0);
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

  const eligible =
    tick >= 0 &&
    Boolean(
      runtime &&
      isElementEligibleForExternalText(editor, liveElement, livePath, normRoot)
    );

  if (eligible && runtime && contentDOM !== null) {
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

/**
 * Pure SSR probe: detects whether `renderElement` invokes `slots.externalText(...)`
 * for `el` so initial server HTML emits an empty `data-editor-external-text` host
 * without mounting any adapter DOM (`<textarea>` etc.).
 */
export function probeExternalTextSlot(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => ReactNode) | undefined,
  editor: Editor
): { readonly ariaLabel: string } | null {
  if (typeof renderElement !== 'function') return null;
  if (el.children.length !== 1 || !isTextNode(el.children[0])) return null;
  const behavior = editor.kit.schema.getElementBehavior(el.type);
  if (behavior.void || behavior.inline) return null;

  let captured: { readonly ariaLabel: string } | null = null;
  const probeSlots = {
    children: () => null,
    contentBoundary: () => null,
    contentRoot: () => null,
    externalText: (opts: { readonly ariaLabel?: unknown }) => {
      if (
        typeof opts?.ariaLabel === 'string' &&
        opts.ariaLabel.trim().length > 0
      ) {
        captured = { ariaLabel: opts.ariaLabel };
      }
      return null;
    },
  };
  try {
    void renderElement({
      attributes: { 'data-editor-node': 'element' },
      children: null,
      editor,
      element: el,
      node: el,
      path,
      slots: probeSlots,
    });
  } catch {
    return captured;
  }
  return captured;
}

export function renderExternalTextStaticPlaceholder(
  ariaLabel: string,
  path?: Path
): string {
  const pathAttr = path
    ? ` data-editor-external-text-path="${escapeHtmlAttr(path.join(','))}"`
    : '';
  return `<span aria-label="${escapeHtmlAttr(ariaLabel)}" contenteditable="false" data-editor-external-text=""${pathAttr} data-foreign-surface="external-text" role="group" style="display:block"></span>`;
}
