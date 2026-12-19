import {
  ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  extractSlice,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type Selection,
  type TextSelection,
  type Transaction,
} from '../core';
import {
  attachFragmentMetadataToHtml,
  encodeEditorFragment,
  serializeClipboardSliceHtml,
} from './html-clipboard';
import { isOwnedBlockVoidContentNode } from './selection-writes';
import type {
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountEditorOptions,
} from './types';

const FORM_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
const UNSAFE_CLIPBOARD_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const LEGACY_SLICE_MIME = [
  'application/x',
  'platejs'.slice(0, 5),
  'slice',
].join('-');
export const LEGACY_FRAGMENT_MIME = [
  'application/x',
  'platejs'.slice(0, 5),
  'fragment',
].join('-');

function isSafeClipboardKey(key: string): boolean {
  return !UNSAFE_CLIPBOARD_KEYS.has(key);
}

function isSafeClipboardValue(value: unknown, depth: number): boolean {
  if (depth > 64) return false;
  if (value === null || value === undefined) return true;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return true;
  if (t !== 'object') return false;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isSafeClipboardValue(item, depth + 1)) return false;
    }
    return true;
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!isSafeClipboardKey(key)) return false;
    if (!isSafeClipboardValue(obj[key], depth + 1)) return false;
  }
  return true;
}

function isValidClipboardNode(value: unknown, depth: number): boolean {
  if (
    depth > 64 ||
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  for (const key of keys) {
    if (!isSafeClipboardKey(key)) return false;
  }
  if (Object.hasOwn(obj, 'text')) {
    if (typeof obj.text !== 'string') return false;
    for (const key of keys) {
      if (key === 'text') continue;
      if (!isSafeClipboardValue(obj[key], depth + 1)) return false;
    }
    return true;
  }
  if (typeof obj.type !== 'string' || obj.type.length === 0) return false;
  if (!Array.isArray(obj.children) || obj.children.length === 0) return false;
  for (const child of obj.children) {
    if (!isValidClipboardNode(child, depth + 1)) return false;
  }
  for (const key of keys) {
    if (key === 'type' || key === 'children') continue;
    if (!isSafeClipboardValue(obj[key], depth + 1)) return false;
  }
  return true;
}

export function decodeBuiltInClipboardSlicePayload(raw: string): {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: Readonly<Record<string, unknown>>;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
} | null {
  const normalize = (
    parsed: unknown
  ): {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly records?: Readonly<Record<string, unknown>>;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const outer = parsed as Record<string, unknown>;
    for (const k of Object.keys(outer)) {
      if (!isSafeClipboardKey(k)) return null;
    }
    const rec =
      outer.slice &&
      typeof outer.slice === 'object' &&
      !Array.isArray(outer.slice)
        ? (outer.slice as Record<string, unknown>)
        : outer;
    for (const k of Object.keys(rec)) {
      if (!isSafeClipboardKey(k)) return null;
    }
    const rawContent = Array.isArray(rec.content)
      ? rec.content
      : Array.isArray(rec.fragment)
        ? rec.fragment
        : null;
    if (!rawContent || rawContent.length === 0) return null;
    for (const node of rawContent) {
      if (!isValidClipboardNode(node, 0)) return null;
    }
    const openStart =
      typeof rec.openStart === 'number' &&
      Number.isSafeInteger(rec.openStart) &&
      rec.openStart >= 0
        ? rec.openStart
        : 0;
    const openEnd =
      typeof rec.openEnd === 'number' &&
      Number.isSafeInteger(rec.openEnd) &&
      rec.openEnd >= 0
        ? rec.openEnd
        : 0;
    let roots: Readonly<Record<string, readonly Descendant[]>> | undefined;
    if (rec.roots !== undefined) {
      if (
        !rec.roots ||
        typeof rec.roots !== 'object' ||
        Array.isArray(rec.roots)
      ) {
        return null;
      }
      const rootsObj = rec.roots as Record<string, unknown>;
      for (const rk of Object.keys(rootsObj)) {
        if (!isSafeClipboardKey(rk)) return null;
        const rv = rootsObj[rk];
        if (!Array.isArray(rv) || rv.length === 0) return null;
        for (const node of rv) {
          if (!isValidClipboardNode(node, 0)) return null;
        }
      }
      roots = rootsObj as Readonly<Record<string, readonly Descendant[]>>;
    }
    let records: Readonly<Record<string, unknown>> | undefined;
    if (rec.records !== undefined) {
      if (
        !rec.records ||
        typeof rec.records !== 'object' ||
        Array.isArray(rec.records) ||
        !isSafeClipboardValue(rec.records, 0)
      ) {
        return null;
      }
      records = rec.records as Readonly<Record<string, unknown>>;
    }
    return {
      content: rawContent as readonly Descendant[],
      openEnd,
      openStart,
      ...(records ? { records } : {}),
      ...(roots ? { roots } : {}),
    };
  };
  const tryParse = (text: string) => {
    try {
      return normalize(JSON.parse(text));
    } catch {
      return null;
    }
  };
  const direct = tryParse(raw);
  if (direct) return direct;
  try {
    const bytes =
      typeof globalThis.atob === 'function' ? globalThis.atob(raw) : '';
    if (!bytes) return null;
    return tryParse(bytes) ?? tryParse(decodeURIComponent(bytes));
  } catch {
    return null;
  }
}

function parseClipboardHtmlDoc(doc: Document, html: string): Document | null {
  const docCtor =
    doc.defaultView?.Document ??
    (typeof Document === 'function' ? Document : undefined);
  if (typeof docCtor?.parseHTMLUnsafe === 'function') {
    return docCtor.parseHTMLUnsafe(html);
  }
  const inertDoc = doc.implementation?.createHTMLDocument?.('');
  if (!inertDoc) return null;
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  inertDoc.body.innerHTML = bodyMatch
    ? bodyMatch[1]
    : html.replace(/<meta\b[^>]*>/gi, '');
  return inertDoc;
}

export function decodeBuiltInClipboardSlice(
  clipboardData: DataTransfer | null | undefined,
  html?: string
) {
  if (clipboardData && typeof clipboardData.getData === 'function') {
    const rawSlice =
      clipboardData.getData(LEGACY_SLICE_MIME) ||
      clipboardData.getData(LEGACY_FRAGMENT_MIME) ||
      clipboardData.getData('application/x-editor-fragment');
    if (rawSlice) {
      const parsed = decodeBuiltInClipboardSlicePayload(rawSlice);
      if (parsed) return parsed;
    }
  }
  const effectiveHtml =
    html !== undefined
      ? html
      : clipboardData && typeof clipboardData.getData === 'function'
        ? clipboardData.getData('text/html')
        : '';
  if (effectiveHtml) {
    const attrMatch =
      /data-(?:plate-slice|plate-fragment|editor-fragment)=(?:"([^"]*)"|'([^']*)')/i.exec(
        effectiveHtml
      );
    const rawAttr = attrMatch?.[1] ?? attrMatch?.[2];
    if (rawAttr) {
      const decoded = rawAttr
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', "'")
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&');
      const parsed = decodeBuiltInClipboardSlicePayload(decoded);
      if (parsed) return parsed;
    }
  }
  return null;
}

export function snapshotClipboardData(
  dt: DataTransfer | null | undefined
): DataTransfer | null {
  if (!dt) return null;
  const dataMap = new Map<string, string>();
  const types = Array.from(dt.types ?? []);
  for (const type of types) {
    try {
      dataMap.set(type, dt.getData(type));
    } catch {
      // Ignore unreadable MIME types
    }
  }
  for (const common of [
    'text/html',
    'text/plain',
    'text/rtf',
    'application/x-editor-fragment',
    LEGACY_SLICE_MIME,
    LEGACY_FRAGMENT_MIME,
    'application/x-slate-fragment',
  ]) {
    if (!dataMap.has(common)) {
      try {
        const val = dt.getData(common);
        if (val) dataMap.set(common, val);
      } catch {
        // Ignore unreadable MIME types
      }
    }
  }
  const files = dt.files ? Array.from(dt.files) : [];
  return {
    files: files as unknown as FileList,
    getData: (format: string) => dataMap.get(format) ?? '',
    types,
  } as unknown as DataTransfer;
}

type DomClipboardApi = {
  insertData?: (dataTransfer?: DataTransfer) => unknown;
  readSlice?: (dataTransfer?: Pick<DataTransfer, 'getData'> | null) => unknown;
  writeSelection?: (dataTransfer?: Pick<DataTransfer, 'setData'>) => unknown;
};

interface DomClipboardViewRegistration {
  readonly editable: HTMLElement;
  readonly getLastInteractedEditable: () => HTMLElement | null;
  readonly insertData: (
    dataTransfer: DataTransfer | undefined,
    fallback: DomClipboardApi['insertData']
  ) => unknown;
  readonly isDestroyed: () => boolean;
  readonly readSlice: (
    dataTransfer: Pick<DataTransfer, 'getData'> | null | undefined,
    fallback: DomClipboardApi['readSlice']
  ) => unknown;
  readonly token: symbol;
  readonly writeSelection: (
    dataTransfer: Pick<DataTransfer, 'setData'> | undefined,
    fallback: DomClipboardApi['writeSelection']
  ) => unknown;
}

interface DomClipboardDispatcher {
  readonly entries: DomClipboardViewRegistration[];
  readonly origInsertData: DomClipboardApi['insertData'];
  readonly origReadSlice: DomClipboardApi['readSlice'];
  readonly origWriteSelection: DomClipboardApi['writeSelection'];
  readonly wrappedInsertData: NonNullable<DomClipboardApi['insertData']>;
  readonly wrappedReadSlice: NonNullable<DomClipboardApi['readSlice']>;
  readonly wrappedWriteSelection: NonNullable<
    DomClipboardApi['writeSelection']
  >;
}

const DOM_CLIPBOARD_DISPATCHERS = new WeakMap<
  DomClipboardApi,
  DomClipboardDispatcher
>();

function registerDomClipboardView(
  clipboard: DomClipboardApi,
  entry: DomClipboardViewRegistration
): () => void {
  let dispatcher = DOM_CLIPBOARD_DISPATCHERS.get(clipboard);
  if (!dispatcher) {
    const origWriteSelection = clipboard.writeSelection;
    const origInsertData = clipboard.insertData;
    const origReadSlice = clipboard.readSlice;
    const entries: DomClipboardViewRegistration[] = [];

    const pickActiveEntry = (): DomClipboardViewRegistration | null => {
      let connectedFallback: DomClipboardViewRegistration | null = null;
      let anyFallback: DomClipboardViewRegistration | null = null;
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const candidate = entries[i];
        if (candidate.isDestroyed()) continue;
        if (candidate.getLastInteractedEditable() === candidate.editable) {
          return candidate;
        }
        if (!connectedFallback && candidate.editable.isConnected) {
          connectedFallback = candidate;
        }
        if (!anyFallback) anyFallback = candidate;
      }
      return connectedFallback ?? anyFallback;
    };

    const wrappedReadSlice: NonNullable<DomClipboardApi['readSlice']> = (
      dataTransfer
    ) => {
      const active = pickActiveEntry();
      if (!active) {
        return typeof origReadSlice === 'function'
          ? origReadSlice(dataTransfer)
          : { kind: 'empty' as const };
      }
      return active.readSlice(dataTransfer, origReadSlice);
    };
    const wrappedInsertData: NonNullable<DomClipboardApi['insertData']> = (
      dataTransfer
    ) => {
      const active = pickActiveEntry();
      if (!active) return origInsertData?.(dataTransfer);
      return active.insertData(dataTransfer, origInsertData);
    };
    const wrappedWriteSelection: NonNullable<
      DomClipboardApi['writeSelection']
    > = (dataTransfer) => {
      const active = pickActiveEntry();
      if (!active) return origWriteSelection?.(dataTransfer);
      return active.writeSelection(dataTransfer, origWriteSelection);
    };

    dispatcher = {
      entries,
      origInsertData,
      origReadSlice,
      origWriteSelection,
      wrappedInsertData,
      wrappedReadSlice,
      wrappedWriteSelection,
    };
    DOM_CLIPBOARD_DISPATCHERS.set(clipboard, dispatcher);
    if (typeof origWriteSelection === 'function') {
      clipboard.writeSelection = wrappedWriteSelection;
    }
    if (typeof origInsertData === 'function') {
      clipboard.insertData = wrappedInsertData;
    }
    clipboard.readSlice = wrappedReadSlice;
  }

  dispatcher.entries.push(entry);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const cur = DOM_CLIPBOARD_DISPATCHERS.get(clipboard);
    if (!cur) return;
    const idx = cur.entries.findIndex((e) => e.token === entry.token);
    if (idx !== -1) cur.entries.splice(idx, 1);
    if (cur.entries.length === 0) {
      if (clipboard.writeSelection === cur.wrappedWriteSelection) {
        clipboard.writeSelection = cur.origWriteSelection;
      }
      if (clipboard.insertData === cur.wrappedInsertData) {
        clipboard.insertData = cur.origInsertData;
      }
      if (clipboard.readSlice === cur.wrappedReadSlice) {
        clipboard.readSlice = cur.origReadSlice;
      }
      DOM_CLIPBOARD_DISPATCHERS.delete(clipboard);
    }
  };
}

/** Attaches keyboard, pointer, clipboard, and selection input listeners to an editable element. */

export interface InputClipboardContext {
  readonly ORIGIN_PASTE: string;
  readonly clearPendingNativePaste: () => void;
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly commitInsertText: (
    text: string,
    origin: string,
    merge: boolean,
    activeSel: TextSelection | null,
    basePt: Point | null
  ) => Point | null;
  readonly comparePoints: (a: Point, b: Point) => -1 | 0 | 1;
  readonly deleteRangeTx: (sel: TextSelection, origin: string) => void;
  readonly deleteSelectedRange: (
    tx: Transaction,
    sel: TextSelection,
    root: string | undefined,
    isTableCellNode: (node: Descendant | null) => boolean,
    isTableGridNode: (node: Descendant | null) => boolean,
    isSchemaInline: (type: string) => boolean,
    isVoidType: (type: string) => boolean,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly deleteSelectionInTx: (
    tx: Transaction,
    sel: TextSelection,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly deleteVoidPaths: (
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ) => boolean;
  readonly doc: Document;
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingTablePath: (path: Path) => Path | null;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly getActiveSelection: () => TextSelection | null;
  readonly getActiveTextPoint: () => Point | null;
  readonly getDefaultParagraphType: () => string;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly getEditableActiveElement: () => Element | null;
  readonly getLastInteractedEditable: () => HTMLElement | null;
  readonly getNodeSelectionFocus: () => unknown;
  readonly getOnPasteResult: () => MountEditorOptions['onPasteResult'];
  readonly getPendingNativePaste: () => (() => void) | null;
  readonly handledClipboardEvents: WeakSet<Event>;
  readonly hasCmdMw: (name: string) => boolean;
  readonly inEditable: (node: Node) => boolean;
  readonly insertTextWithStoredMarks: (
    tx: Transaction,
    pt: Point,
    text: string,
    marks: Record<string, unknown>
  ) => Point;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isDestroyed: () => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isInlineTypeName: (
    type: string,
    isSchemaInline: (t: string) => boolean
  ) => boolean;
  readonly isInsideNestedEditorRoot: (
    editable: HTMLElement,
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly isInsidePlainTextBlock: (path: Path) => boolean;
  readonly isInteractiveExternalTarget: (target: EventTarget | null) => boolean;
  readonly isPointOrSelectionReadOnly: (
    sel: TextSelection | null,
    pt?: Point | null
  ) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isSchemaInline: (type: string) => boolean;
  readonly isSessionBound: (session: object | null, epoch: number) => boolean;
  readonly isTableCellNode: (node: Descendant | null) => boolean;
  readonly isTableGridNode: (node: Descendant | null) => boolean;
  readonly isTableRowNode: (node: Descendant | null) => boolean;
  readonly isTextOnlyCellNode: (node: ElementNode) => boolean;
  readonly isVoidBlock: (el: ElementNode) => boolean;
  readonly isVoidType: (type: string) => boolean;
  readonly maybeScrollForSoftKeyboard: () => void;
  readonly nextSiblingPath: (p: Path) => Path;
  readonly pluginRuntime: any;
  readonly readNode: (path: Path) => Descendant | null;
  readonly resolveBlockPathForPoint: (pt: Point) => Path;
  readonly resolveNodeSelectionFocusTarget: (
    target: unknown
  ) => HTMLElement | null;
  readonly root: string | undefined;
  readonly runCmdMw: (
    name: string,
    input: unknown,
    baseFn: (resolvedInput: unknown) => unknown
  ) => unknown;
  readonly runInputRules: (
    caretAfter: Point,
    trigger?: 'beforeInsert' | 'break' | 'insert' | 'paste',
    overrideText?: string
  ) => boolean;
  readonly runTx: (
    fn: (tx: Transaction) => void,
    origin: string,
    merge?: boolean
  ) => unknown;
  readonly setPendingNativePaste: (
    fn: (() => void) | null,
    timer: ReturnType<typeof setTimeout> | null
  ) => void;
  readonly slotView: MountedBlockSlotView;
  readonly stripReviewMarks: (node: Descendant) => Descendant;
  readonly syncSelectionToDOM: (
    track?: any,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly tryArmNativeInsertText: (
    event: Event,
    text: string,
    origin?: string,
    merge?: boolean
  ) => boolean;
}

export interface InputClipboardController {
  readonly collectReferencedRoots: (
    nodes: readonly Descendant[],
    docRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Record<string, readonly Descendant[]> | undefined;
  readonly decodeBuiltInClipboardSlice: typeof decodeBuiltInClipboardSlice;
  readonly decodeBuiltInClipboardSlicePayload: typeof decodeBuiltInClipboardSlicePayload;
  readonly editorSupportsRichHtml: () => boolean;
  readonly extractCopySlice: (overrideRoot?: string) => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly extractSingleUrlMatchingHtml: (
    html: string,
    text: string
  ) => string | null;
  readonly getUploadSubmitFn: () =>
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => boolean)
    | null;
  readonly handleDeferredPaste: (params: {
    readonly boundDocVersion: number;
    readonly boundEpoch: number;
    readonly boundSelection: TextSelection | null;
    readonly boundSession: object | null;
    readonly fallbackPoint: Point | null;
    readonly html: string;
    readonly snapshotDt: DataTransfer | null;
    readonly text: string;
  }) => void;
  readonly handleDocumentPaste: (rawEvent: Event) => void;
  readonly handlePaste: (rawEvent: Event, isFromEditable: boolean) => void;
  readonly isForeignClipboardTarget: (target: EventTarget | null) => boolean;
  readonly onCopy: (rawEvent: Event) => void;
  readonly onCut: (rawEvent: Event) => void;
  readonly onDocumentCopy: (rawEvent: Event) => void;
  readonly onDocumentCut: (rawEvent: Event) => void;
  readonly registerDomClipboardViews: (
    domClipboard: unknown,
    extraDomClipboard: unknown
  ) => () => void;
  readonly tryDecodePluginTransferFormats: (
    clipboardData: DataTransfer
  ) => boolean;
  readonly tryToggleTableMultiCellMark: (
    markKey: string,
    rawSel: Selection | null
  ) => boolean;
  readonly tryPasteTableRectangle: (slice: {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
  }) => boolean;
  readonly writeCopyPayloadToClipboard: (
    clipboardData: DataTransfer | null
  ) => boolean;
  readonly writeSliceToClipboardData: (
    clipboardData: Pick<DataTransfer, 'setData'> | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ) => boolean;
}

export function createInputClipboardController(
  ctx: InputClipboardContext
): InputClipboardController {
  const {
    ORIGIN_PASTE,
    clearPendingNativePaste,
    commitCollapsedSelection,
    commitInsertText,
    comparePoints,
    deleteRangeTx,
    deleteSelectedRange,
    deleteSelectionInTx,
    deleteVoidPaths,
    doc,
    editable,
    editor,
    findEnclosingTableCellPath,
    findEnclosingTablePath,
    findEnclosingVoidPath,
    findFirstLeafPath,
    findLastLeafPoint,
    foreignSurfaces,
    getActiveSelection,
    getActiveTextPoint,
    getDefaultParagraphType,
    getDomSel,
    getEditableActiveElement,
    getPendingNativePaste,
    handledClipboardEvents,
    hasCmdMw,
    inEditable,
    insertTextWithStoredMarks,
    isCollapsedSelection,
    isForeign,
    isInlineTypeName,
    isInsideNestedEditorRoot,
    isInsidePlainTextBlock,
    isInteractiveExternalTarget,
    isPointOrSelectionReadOnly,
    isSchemaInline,
    isSessionBound,
    isTableCellNode,
    isTableGridNode,
    isTableRowNode,
    isTextOnlyCellNode,
    isVoidBlock,
    isVoidType,
    maybeScrollForSoftKeyboard,
    nextSiblingPath,
    pluginRuntime,
    readNode,
    resolveBlockPathForPoint,
    resolveNodeSelectionFocusTarget,
    root,
    runCmdMw,
    runInputRules,
    runTx,
    setPendingNativePaste,
    slotView,
    stripReviewMarks,
    syncSelectionToDOM,
  } = ctx;

  const isForeignClipboardTarget = (target: EventTarget | null): boolean => {
    if (!target) return false;
    if (
      target instanceof Node &&
      isOwnedBlockVoidContentNode(editable, target, foreignSurfaces)
    ) {
      return false;
    }
    const surfaceEntry = foreignSurfaces.contains(target);
    if (surfaceEntry) {
      if (
        surfaceEntry.kind === 'foreign-widget' &&
        !isInsideNestedEditorRoot(editable, target) &&
        getEditableActiveElement() === editable
      ) {
        let isBlockedEl = false;
        let cur: Node | null = target instanceof Node ? target : null;
        while (cur && cur !== editable) {
          if (cur.nodeType === 1) {
            const el = cur as HTMLElement;
            if (
              FORM_TAGS.has(el.tagName) ||
              el.getAttribute('data-editor') === 'true'
            ) {
              isBlockedEl = true;
              break;
            }
          }
          cur = cur.parentNode;
        }
        if (!isBlockedEl) {
          const rawSel = editor.read.selection();
          const hasOuterSelection =
            rawSel !== null &&
            (rawSel.kind === 'node' ||
              rawSel.kind === 'grid' ||
              (rawSel.kind === 'text' && !isCollapsedSelection(rawSel)));
          if (hasOuterSelection) {
            return false;
          }
        }
      }
      return true;
    }
    if (isInsideNestedEditorRoot(editable, target)) return true;
    let cur: Node | null = target instanceof Node ? target : null;
    while (cur && cur !== editable) {
      if (cur.nodeType === 1) {
        const el = cur as HTMLElement;
        if (
          FORM_TAGS.has(el.tagName) ||
          el.hasAttribute('data-foreign-surface')
        ) {
          return true;
        }
        if (el.getAttribute('data-editor-void') === 'true') {
          return false;
        }
      }
      cur = cur.parentNode;
    }
    return isForeign(target);
  };

  const canHandleDocumentNonTextClipboard = (rawEvent: Event): boolean => {
    if (rawEvent.defaultPrevented) return false;
    if (handledClipboardEvents.has(rawEvent)) return false;
    if (rawEvent.target instanceof Node && inEditable(rawEvent.target)) {
      return false;
    }
    const nsf = resolveNodeSelectionFocusTarget(ctx.getNodeSelectionFocus());
    const isNsfTarget = Boolean(
      nsf &&
      rawEvent.target instanceof Node &&
      (rawEvent.target === nsf || nsf.contains(rawEvent.target))
    );
    if (!isNsfTarget && isInteractiveExternalTarget(rawEvent.target)) {
      return false;
    }
    const rawSel = editor.read.selection();
    if (!rawSel || (rawSel.kind !== 'grid' && rawSel.kind !== 'node')) {
      return false;
    }
    const rawSelRoot = rawSel.root === 'main' ? undefined : rawSel.root;
    if (rawSelRoot !== root) return false;
    const activeEl = getEditableActiveElement();
    const isNsfFocused = Boolean(
      nsf && (activeEl === nsf || (activeEl !== null && nsf.contains(activeEl)))
    );
    if (
      activeEl !== editable &&
      !isNsfFocused &&
      ctx.getLastInteractedEditable() !== editable
    ) {
      return false;
    }
    const domSel = getDomSel();
    const anchorEl =
      domSel?.anchorNode instanceof Element
        ? domSel.anchorNode
        : domSel?.anchorNode?.parentElement;
    const otherEditor = anchorEl?.closest?.('[data-editor="true"]');
    if (otherEditor && otherEditor !== editable) return false;
    return true;
  };

  const resolveSelectedTableCells = (
    rawSel: Selection | null,
    targetRoot: string | undefined = root
  ): {
    readonly cellPaths: readonly Path[];
    readonly maxCol: number;
    readonly maxRow: number;
    readonly minCol: number;
    readonly minRow: number;
    readonly tableNode: ElementNode;
    readonly tablePath: Path;
  } | null => {
    if (!rawSel) return null;
    const rawSelRoot =
      'root' in rawSel && typeof rawSel.root === 'string'
        ? rawSel.root === 'main'
          ? undefined
          : rawSel.root
        : undefined;
    if (rawSelRoot !== targetRoot) return null;
    const readNodeAt = (p: Path) => editor.read.node(p, targetRoot);

    let tablePath: Path | null = null;
    let candidatePaths: readonly Path[] = [];

    if (rawSel.kind === 'grid') {
      ({ tablePath } = rawSel);
      const explicitPaths =
        'paths' in rawSel &&
        Array.isArray((rawSel as { readonly paths?: unknown }).paths)
          ? ((rawSel as { readonly paths: readonly Path[] }).paths ?? [])
          : [];
      if (explicitPaths.length > 0) {
        candidatePaths = explicitPaths;
      } else {
        const minR = Math.min(rawSel.anchorCell[0], rawSel.focusCell[0]);
        const maxR = Math.max(rawSel.anchorCell[0], rawSel.focusCell[0]);
        const minC = Math.min(rawSel.anchorCell[1], rawSel.focusCell[1]);
        const maxC = Math.max(rawSel.anchorCell[1], rawSel.focusCell[1]);
        const derived: Path[] = [];
        for (let r = minR; r <= maxR; r += 1) {
          for (let c = minC; c <= maxC; c += 1) {
            derived.push([...tablePath, r, c]);
          }
        }
        candidatePaths = derived;
      }
    } else if (rawSel.kind === 'node' && rawSel.paths.length > 0) {
      const first = rawSel.paths[0];
      if (first.length < 3) return null;
      const firstNode = readNodeAt(first);
      if (!isTableCellNode(firstNode)) return null;
      const commonTablePath = first.slice(0, -2);
      const tbl = readNodeAt(commonTablePath);
      if (!tbl || !isElementNode(tbl) || !isTableGridNode(tbl)) return null;
      for (const p of rawSel.paths) {
        if (p.length !== commonTablePath.length + 2) return null;
        for (let d = 0; d < commonTablePath.length; d += 1) {
          if (p[d] !== commonTablePath[d]) return null;
        }
        if (!isTableCellNode(readNodeAt(p))) return null;
      }
      tablePath = commonTablePath;
      candidatePaths = rawSel.paths;
    } else {
      return null;
    }

    if (!tablePath || candidatePaths.length === 0) return null;
    const tableNode = readNodeAt(tablePath);
    if (
      !tableNode ||
      !isElementNode(tableNode) ||
      !isTableGridNode(tableNode)
    ) {
      return null;
    }

    const depth = tablePath.length;
    let minRow = Number.POSITIVE_INFINITY;
    let maxRow = Number.NEGATIVE_INFINITY;
    let minCol = Number.POSITIVE_INFINITY;
    let maxCol = Number.NEGATIVE_INFINITY;
    const validPaths: Path[] = [];
    for (const p of candidatePaths) {
      if (p.length !== depth + 2) continue;
      const r = p[depth];
      const c = p[depth + 1];
      if (typeof r !== 'number' || typeof c !== 'number') continue;
      if (r < minRow) minRow = r;
      if (r > maxRow) maxRow = r;
      if (c < minCol) minCol = c;
      if (c > maxCol) maxCol = c;
      validPaths.push(p);
    }
    if (validPaths.length === 0 || !Number.isFinite(minRow)) return null;
    return {
      cellPaths: validPaths,
      maxCol,
      maxRow,
      minCol,
      minRow,
      tableNode,
      tablePath,
    };
  };

  const buildTransferRegistry = () => ({
    type: (pluginRef: unknown): string | undefined => {
      if (!pluginRef) return undefined;
      if (typeof pluginRef === 'string') return pluginRef;
      try {
        const inst = editor.plugin(pluginRef as any);
        if (inst?.schema?.type) return inst.schema.type;
      } catch {
        // Fallback to spec inspection below.
      }
      const rec = pluginRef as Record<string, unknown>;
      const spec = (rec.spec ?? rec) as Record<string, unknown>;
      const node = spec.node as { readonly type?: string } | undefined;
      const schemaEl = (
        spec.schema as
          | { readonly element?: { readonly type?: string } }
          | undefined
      )?.element;
      return (
        node?.type ??
        schemaEl?.type ??
        (typeof rec.key === 'string' ? rec.key : undefined)
      );
    },
  });

  const readPluginStateForEntry = (entry: {
    readonly handle: { readonly spec: unknown };
  }): unknown => {
    try {
      const inst = editor.plugin(entry.handle as any);
      if (inst?.store && typeof inst.store.get === 'function') {
        return inst.store.get();
      }
    } catch {
      // Fallback to initialState below.
    }
    return (entry.handle.spec as { readonly initialState?: unknown })
      .initialState;
  };

  interface CollectedTransferFormat {
    readonly entry: { readonly handle: { readonly spec: unknown } };
    readonly fmt: {
      readonly accept?: (ctx: Record<string, unknown>) => boolean;
      readonly decode?: (ctx: Record<string, unknown>) => unknown;
      readonly encode?: (ctx: Record<string, unknown>) => unknown;
      readonly mimeType?: string;
      readonly priority?: number;
    };
    readonly order: number;
  }

  const collectPluginTransferFormatEntries = (): CollectedTransferFormat[] => {
    const out: CollectedTransferFormat[] = [];
    let order = 0;
    const addList = (
      entry: { readonly handle: { readonly spec: unknown } },
      raw: unknown
    ) => {
      if (!Array.isArray(raw)) return;
      for (const item of raw) {
        if (item && typeof item === 'object') {
          const currentOrder = order;
          order += 1;
          out.push({
            entry,
            fmt: item as CollectedTransferFormat['fmt'],
            order: currentOrder,
          });
        }
      }
    };
    for (const entry of editor.kit.pluginsOrdered) {
      const spec = entry.handle.spec as unknown as Record<string, unknown>;
      const entryOpts = (
        entry as unknown as {
          readonly options?: Record<string, unknown>;
        }
      ).options;
      const specOpts =
        spec.options && typeof spec.options === 'object'
          ? (spec.options as Record<string, unknown>)
          : undefined;
      addList(entry, spec.dataTransferFormats);
      addList(entry, spec.formats);
      if (
        entryOpts?.dataTransferFormats !== undefined &&
        entryOpts.dataTransferFormats !== spec.dataTransferFormats
      ) {
        addList(entry, entryOpts.dataTransferFormats);
      }
      if (
        specOpts?.dataTransferFormats !== undefined &&
        specOpts.dataTransferFormats !== spec.dataTransferFormats &&
        specOpts.dataTransferFormats !== entryOpts?.dataTransferFormats
      ) {
        addList(entry, specOpts.dataTransferFormats);
      }
      if (Array.isArray(spec.dependencies)) {
        for (const dep of spec.dependencies) {
          if (dep && typeof dep === 'object' && 'formats' in dep) {
            addList(entry, (dep as { readonly formats?: unknown }).formats);
          }
        }
      }
    }
    out.sort((a, b) => {
      const pa = typeof a.fmt.priority === 'number' ? a.fmt.priority : 0;
      const pb = typeof b.fmt.priority === 'number' ? b.fmt.priority : 0;
      if (pb !== pa) return pb - pa;
      return a.order - b.order;
    });
    return out;
  };

  const reportTransferError = (err: unknown): void => {
    if (typeof globalThis.reportError === 'function') {
      globalThis.reportError(err);
    } else {
      console.error(err);
    }
  };

  const tryDecodePluginTransferFormats = (
    clipboardData: DataTransfer
  ): boolean => {
    const specs = collectPluginTransferFormatEntries().filter(
      (item) => typeof item.fmt.decode === 'function'
    );
    if (specs.length === 0) return false;
    const registry = buildTransferRegistry();
    for (const { entry, fmt } of specs) {
      const mime = fmt.mimeType;
      if (!mime) continue;
      let data = '';
      try {
        data = clipboardData.getData(mime);
      } catch {
        continue;
      }
      if (!data) continue;
      const pluginState = readPluginStateForEntry(entry);
      const diagnostics: unknown[] = [];
      const formatCtx = {
        data,
        editor,
        pluginState,
        registry,
        report: (diagnostic: unknown) => {
          diagnostics.push(diagnostic);
        },
        snapshot: clipboardData,
      };
      if (typeof fmt.accept === 'function') {
        try {
          if (!fmt.accept(formatCtx)) continue;
        } catch (error) {
          reportTransferError(error);
          continue;
        }
      }
      let decoded: unknown = null;
      try {
        decoded = fmt.decode?.(formatCtx);
      } catch (error) {
        reportTransferError(error);
        continue;
      }
      if (decoded && typeof decoded === 'object') {
        const normalizedSlice =
          typeof (decoded as { readonly toJSON?: () => unknown }).toJSON ===
          'function'
            ? (decoded as { readonly toJSON: () => unknown }).toJSON()
            : decoded;
        const sliceContent = (
          normalizedSlice as { readonly content?: readonly unknown[] }
        )?.content;
        const hasContent =
          Array.isArray(sliceContent) && sliceContent.length > 0;
        if (!hasContent) {
          ctx.getOnPasteResult()?.({ diagnostics, inserted: false });
          return true;
        }
        editor.tx(
          () => {
            runCmdMw('replaceSlice', { slice: normalizedSlice }, (resolved) => {
              const rec = resolved as { readonly slice?: any } & Record<
                string,
                unknown
              >;
              const nextSlice =
                rec && 'slice' in rec ? rec.slice : normalizedSlice;
              return editor.tx(
                (tx) => {
                  tx.slice.replace(
                    nextSlice,
                    root !== undefined ? { root } : undefined
                  );
                },
                { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
              );
            });
          },
          { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
        );
        ctx.getOnPasteResult()?.({ diagnostics, inserted: true });
        return true;
      }
    }
    return false;
  };

  const tryToggleTableMultiCellMark = (
    markKey: string,
    rawSel: Selection | null
  ): boolean => {
    const tableSel = resolveSelectedTableCells(rawSel, root);
    if (!tableSel || !rawSel || ctx.isReadOnly()) return false;
    const leafEntries: Array<{
      readonly leaf: import('../core').TextNode;
      readonly path: Path;
    }> = [];
    const collectCellLeaves = (node: Descendant, path: Path) => {
      if (isTextNode(node)) {
        leafEntries.push({ leaf: node, path });
        return;
      }
      if (!isElementNode(node) || isVoidBlock(node)) return;
      for (let i = 0; i < node.children.length; i += 1) {
        collectCellLeaves(node.children[i], [...path, i]);
      }
    };
    for (const cellPath of tableSel.cellPaths) {
      const cellNode = readNode(cellPath);
      if (cellNode) collectCellLeaves(cellNode, cellPath);
    }
    if (leafEntries.length === 0) return false;
    const nonEmptyLeaves = leafEntries.filter(
      (item) => item.leaf.text.length > 0
    );
    const checkLeaves =
      nonEmptyLeaves.length > 0 ? nonEmptyLeaves : leafEntries;
    const allActive = checkLeaves.every((item) => Boolean(item.leaf[markKey]));
    const nextVal = allActive ? undefined : true;
    editor.tx(
      (tx) => {
        for (const item of leafEntries) {
          tx.setLeafMarks(item.path, { [markKey]: nextVal }, root);
        }
        tx.setSelection(rawSel);
      },
      { merge: false, origin: 'input:mark' }
    );
    syncSelectionToDOM();
    return true;
  };

  const tryPasteTableRectangle = (slice: {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
  }): boolean => {
    if (slice.content.length !== 1) return false;
    const pastedTable = slice.content[0];
    if (!isElementNode(pastedTable) || !isTableGridNode(pastedTable)) {
      return false;
    }
    const pastedRows: ElementNode[] = [];
    for (const child of pastedTable.children) {
      if (!isElementNode(child)) continue;
      if (isTableRowNode(child)) {
        pastedRows.push(child);
      } else if (
        child.type === 'tbody' ||
        child.type === 'thead' ||
        child.type === 'tfoot'
      ) {
        for (const sub of child.children) {
          if (isElementNode(sub) && isTableRowNode(sub)) {
            pastedRows.push(sub);
          }
        }
      }
    }
    if (pastedRows.length === 0) return false;
    const pasteColCount = pastedRows.reduce(
      (max, row) => Math.max(max, row.children.length),
      0
    );
    if (pasteColCount === 0) return false;

    const rawSel = editor.read.selection();
    let targetTablePath: Path | null = null;
    let anchorRow = 0;
    let anchorCol = 0;

    const tableSel = resolveSelectedTableCells(rawSel, root);
    if (tableSel) {
      targetTablePath = tableSel.tablePath;
      anchorRow = tableSel.minRow;
      anchorCol = tableSel.minCol;
    } else if (rawSel?.kind === 'text') {
      const activeSel = getActiveSelection();
      if (!activeSel) return false;
      const anchorCellPath = findEnclosingTableCellPath(activeSel.anchor.path);
      if (!anchorCellPath) return false;
      const anchorTablePath = findEnclosingTablePath(anchorCellPath);
      if (
        !anchorTablePath ||
        anchorCellPath.length !== anchorTablePath.length + 2
      ) {
        return false;
      }
      if (!isCollapsedSelection(activeSel)) {
        const focusCellPath = findEnclosingTableCellPath(activeSel.focus.path);
        const focusTablePath = focusCellPath
          ? findEnclosingTablePath(focusCellPath)
          : null;
        if (
          !focusCellPath ||
          !focusTablePath ||
          !pathEquals(anchorTablePath, focusTablePath) ||
          focusCellPath.length !== anchorTablePath.length + 2
        ) {
          return false;
        }
        anchorRow = Math.min(
          anchorCellPath[anchorTablePath.length],
          focusCellPath[anchorTablePath.length]
        );
        anchorCol = Math.min(
          anchorCellPath[anchorTablePath.length + 1],
          focusCellPath[anchorTablePath.length + 1]
        );
      } else {
        anchorRow = anchorCellPath[anchorTablePath.length];
        anchorCol = anchorCellPath[anchorTablePath.length + 1];
      }
      targetTablePath = anchorTablePath;
    } else {
      return false;
    }

    const targetTable = readNode(targetTablePath);
    if (
      !targetTable ||
      !isElementNode(targetTable) ||
      !isTableGridNode(targetTable)
    ) {
      return false;
    }

    const anchorRowNode = targetTable.children[anchorRow];
    const targetCell =
      anchorRowNode && isElementNode(anchorRowNode)
        ? anchorRowNode.children[anchorCol]
        : null;
    if (
      targetCell &&
      isElementNode(targetCell) &&
      isTextOnlyCellNode(targetCell) &&
      (pastedRows.length === 1 || !editor.kit.pluginsByKey.has('table'))
    ) {
      return false;
    }

    const existingRows = targetTable.children;
    const existingRowCount = existingRows.length;
    const existingColCount = existingRows.reduce(
      (max, row) =>
        isElementNode(row) && isTableRowNode(row)
          ? Math.max(max, row.children.length)
          : max,
      0
    );
    const firstRow = existingRows.find(
      (row): row is ElementNode => isElementNode(row) && isTableRowNode(row)
    );
    const lastRow = [...existingRows]
      .reverse()
      .find(
        (row): row is ElementNode => isElementNode(row) && isTableRowNode(row)
      );
    const rowType = firstRow?.type ?? 'tr';
    const sampleCell = lastRow?.children.find(
      (c): c is ElementNode => isElementNode(c) && isTableCellNode(c)
    );
    const defaultCellType =
      sampleCell?.type === 'th'
        ? 'td'
        : sampleCell?.type === 'tableHeader' ||
            sampleCell?.type === 'tableHeaderCell'
          ? 'tableCell'
          : (sampleCell?.type ?? (rowType === 'tableRow' ? 'tableCell' : 'td'));
    const defaultParagraphType = getDefaultParagraphType();
    const makeEmptyCell = (
      cellType: string,
      isHeader = false
    ): ElementNode => ({
      children: [{ children: [{ text: '' }], type: defaultParagraphType }],
      ...(isHeader ? { header: true } : {}),
      type: cellType,
    });
    const clonePastedNode = (node: Descendant): Descendant => {
      const stripped = stripReviewMarks(node);
      if (isTextNode(stripped)) return { ...stripped };
      const next: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(stripped)) {
        if (k === 'id' || k === 'children') continue;
        next[k] = v;
      }
      next.children = stripped.children.map(clonePastedNode);
      return next as unknown as ElementNode;
    };

    const neededRows = anchorRow + pastedRows.length;
    const neededCols = anchorCol + pasteColCount;
    const finalColCount = Math.max(existingColCount, neededCols);
    const tablePathFinal = targetTablePath;

    const committed = editor.tx(
      (tx) => {
        if (finalColCount > existingColCount) {
          for (let r = 0; r < existingRowCount; r += 1) {
            const row = existingRows[r];
            if (!isElementNode(row) || !isTableRowNode(row)) continue;
            const missing = finalColCount - row.children.length;
            if (missing <= 0) continue;
            const lastCell = row.children.at(-1);
            const rowCellType =
              lastCell && isElementNode(lastCell) && isTableCellNode(lastCell)
                ? lastCell.type
                : defaultCellType;
            const allHeaders =
              row.children.length > 0 &&
              row.children.every(
                (c) =>
                  isElementNode(c) &&
                  Boolean((c as Record<string, unknown>).header)
              );
            tx.insertNodes(
              [...tablePathFinal, r],
              row.children.length,
              Array.from({ length: missing }, () =>
                makeEmptyCell(rowCellType, allHeaders)
              ),
              root
            );
          }
          const tableRec = targetTable as Record<string, unknown>;
          const extendWidths = (arr: readonly unknown[]): unknown[] => {
            const copy = [...arr];
            let fallback = 120;
            for (let i = arr.length - 1; i >= 0; i -= 1) {
              const w = arr[i];
              if (typeof w === 'number' && Number.isFinite(w) && w >= 48) {
                fallback = w;
                break;
              }
            }
            while (copy.length < finalColCount) copy.push(fallback);
            return copy;
          };
          const widthPatch: Record<string, unknown> = {};
          if (Array.isArray(tableRec.columnWidths)) {
            widthPatch.columnWidths = extendWidths(tableRec.columnWidths);
          }
          if (Array.isArray(tableRec.colSizes)) {
            widthPatch.colSizes = extendWidths(tableRec.colSizes);
          }
          if (Object.keys(widthPatch).length > 0) {
            tx.setNodeProps(tablePathFinal, widthPatch, root);
          }
        }
        if (neededRows > existingRowCount) {
          const missingRows = neededRows - existingRowCount;
          const newRows: ElementNode[] = Array.from(
            { length: missingRows },
            () => ({
              children: Array.from({ length: finalColCount }, () =>
                makeEmptyCell(defaultCellType)
              ),
              type: rowType,
            })
          );
          tx.insertNodes(tablePathFinal, existingRowCount, newRows, root);
        }
        const pastedPaths: Path[] = [];
        for (let dr = 0; dr < pastedRows.length; dr += 1) {
          const srcRow = pastedRows[dr];
          for (let dc = 0; dc < srcRow.children.length; dc += 1) {
            const srcCell = srcRow.children[dc];
            const targetCellPath: Path = [
              ...tablePathFinal,
              anchorRow + dr,
              anchorCol + dc,
            ];
            const liveCell = getNodeAtDoc(tx.getValue(), targetCellPath, root);
            if (!liveCell || !isElementNode(liveCell)) continue;
            const nextChildren: Descendant[] =
              isElementNode(srcCell) && srcCell.children.length > 0
                ? srcCell.children.map(clonePastedNode)
                : [
                    {
                      children: [{ text: '' }],
                      type: defaultParagraphType,
                    },
                  ];
            if (liveCell.children.length > 0) {
              tx.removeNodes(targetCellPath, 0, liveCell.children.length, root);
            }
            tx.insertNodes(targetCellPath, 0, nextChildren, root);
            pastedPaths.push(targetCellPath);
          }
        }
        if (pastedPaths.length > 0) {
          const endRow = anchorRow + pastedRows.length - 1;
          const endCol = anchorCol + pasteColCount - 1;
          tx.setSelection({
            anchorCell: [anchorRow, anchorCol],
            anchorPath: [...tablePathFinal, anchorRow, anchorCol],
            focusCell: [endRow, endCol],
            focusPath: [...tablePathFinal, endRow, endCol],
            kind: 'grid',
            paths: pastedPaths,
            tablePath: tablePathFinal,
            ...(root !== undefined ? { root } : {}),
          } as unknown as Selection);
        }
      },
      {
        merge: false,
        origin: ORIGIN_PASTE,
        tags: ['paste', 'semantic-command'],
      }
    );
    if (committed !== null) {
      syncSelectionToDOM();
      return true;
    }
    return false;
  };

  const serializeCopyPlainText = (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
    activeRootName: string = root ?? 'main'
  ): string => {
    type PlainTextEncodeCtx = {
      readonly document: {
        readonly children: readonly Descendant[];
        readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
      };
      readonly editor: Editor;
      readonly node: ElementNode;
      readonly parent: ElementNode | null;
      readonly path: readonly number[];
      readonly root: string;
    };
    type PlainTextFormatsObj = {
      readonly plainText?: {
        readonly encode?: (
          ctx: PlainTextEncodeCtx
        ) => string | null | undefined;
      };
    };
    const plainTextEncoders = new Map<
      string,
      (ctx: PlainTextEncodeCtx) => string | null | undefined
    >();
    const defineFormatsIdentity = <T>(formats: T): T => formats;
    for (const entry of editor.kit.pluginsOrdered) {
      const def = entry.handle.spec as {
        readonly formats?:
          | PlainTextFormatsObj
          | ((ctx: {
              readonly defineFormats: typeof defineFormatsIdentity;
              readonly editor: Editor;
              readonly name: string;
              readonly schema: { readonly type: string };
            }) => PlainTextFormatsObj | null | undefined);
        readonly node?: { readonly type?: string };
      };
      const nodeType = def.node?.type ?? entry.key;
      let resolvedFormats: PlainTextFormatsObj | null | undefined;
      if (typeof def.formats === 'function') {
        try {
          resolvedFormats = def.formats({
            defineFormats: defineFormatsIdentity,
            editor,
            name: entry.key,
            schema: { type: nodeType },
          });
        } catch {
          resolvedFormats = undefined;
        }
      } else {
        resolvedFormats = def.formats;
      }
      const encode = resolvedFormats?.plainText?.encode;
      if (
        typeof encode === 'function' &&
        nodeType &&
        !plainTextEncoders.has(nodeType)
      ) {
        plainTextEncoders.set(nodeType, encode);
      }
    }
    const copyDoc = {
      children: nodes,
      ...(allRoots ? { roots: allRoots } : {}),
    };
    const serializeNode = (
      n: Descendant,
      parent: ElementNode | null,
      path: readonly number[]
    ): string => {
      if (isTextNode(n)) return n.text;
      const encoder = plainTextEncoders.get(n.type);
      if (encoder) {
        try {
          const encoded = encoder({
            document: copyDoc,
            editor,
            node: n,
            parent,
            path,
            root: activeRootName,
          });
          if (typeof encoded === 'string') return encoded;
        } catch {
          // Fall through to default child serialization.
        }
      }
      const { childRoots } = n as { readonly childRoots?: unknown };
      if (
        childRoots &&
        typeof childRoots === 'object' &&
        !Array.isArray(childRoots) &&
        allRoots
      ) {
        const rootParts: string[] = [];
        for (const rootName of Object.values(
          childRoots as Record<string, unknown>
        )) {
          if (
            typeof rootName === 'string' &&
            Object.hasOwn(allRoots, rootName)
          ) {
            const rootNodes = allRoots[rootName];
            if (Array.isArray(rootNodes) && rootNodes.length > 0) {
              rootParts.push(
                serializeCopyPlainText(rootNodes, allRoots, rootName)
              );
            }
          }
        }
        if (rootParts.length > 0) return rootParts.join('\n');
      }
      if (isTableRowNode(n)) {
        return n.children
          .map((c, idx) => serializeNode(c, n, [...path, idx]))
          .join('\t');
      }
      if (isTableGridNode(n)) {
        const rowLines = n.children.map((c, idx) =>
          serializeNode(c, n, [...path, idx])
        );
        return rowLines.length > 0 ? `${rowLines.join('\n')}\n` : '';
      }
      const hasBlockChildren = n.children.some(
        (c) => isElementNode(c) && !isInlineTypeName(c.type, isSchemaInline)
      );
      return hasBlockChildren
        ? serializeNodeList(n.children, n, path)
        : n.children
            .map((c, idx) => serializeNode(c, n, [...path, idx]))
            .join('');
    };
    const getCopyListKind = (
      el: ElementNode
    ): 'bulleted' | 'numbered' | 'task' | null => {
      if (
        el.listType === 'bulleted' ||
        el.listType === 'numbered' ||
        el.listType === 'task'
      ) {
        return el.listType;
      }
      if (typeof el.listStyleType === 'string' && el.listStyleType.length > 0) {
        const t = el.listStyleType.toLowerCase();
        if (t === 'todo' || t === 'task') return 'task';
        if (
          t === 'disc' ||
          t === 'circle' ||
          t === 'square' ||
          t === 'bulleted'
        ) {
          return 'bulleted';
        }
        return 'numbered';
      }
      return null;
    };
    const serializeNodeList = (
      listNodes: readonly Descendant[],
      parent: ElementNode | null,
      parentPath: readonly number[]
    ): string => {
      const counters = new Map<
        number,
        { listId: string | null; ordinal: number }
      >();
      const clearDeeper = (maxDepth: number) => {
        for (const key of [...counters.keys()]) {
          if (key > maxDepth) counters.delete(key);
        }
      };
      const lines: string[] = [];
      for (let idx = 0; idx < listNodes.length; idx += 1) {
        const n = listNodes[idx];
        const body = serializeNode(n, parent, [...parentPath, idx]);
        if (!isElementNode(n)) {
          counters.clear();
          lines.push(body);
          continue;
        }
        const kind = getCopyListKind(n);
        if (!kind) {
          counters.clear();
          lines.push(body);
          continue;
        }
        const indent =
          typeof n.indent === 'number' && n.indent >= 1
            ? Math.floor(n.indent)
            : 1;
        const depth = Math.max(0, indent - 1);
        clearDeeper(depth);
        let marker: string;
        if (kind === 'task') {
          marker = `- [${n.checked === true ? 'x' : ' '}]`;
        } else if (kind === 'bulleted') {
          marker = '-';
        } else {
          const listId =
            typeof n.listId === 'string' && n.listId.length > 0
              ? n.listId
              : null;
          const prev = counters.get(depth);
          const restart =
            typeof n.listRestart === 'number' &&
            Number.isSafeInteger(n.listRestart) &&
            n.listRestart >= 1
              ? n.listRestart
              : null;
          const start =
            typeof n.listStart === 'number' &&
            Number.isSafeInteger(n.listStart) &&
            n.listStart >= 1
              ? n.listStart
              : 1;
          const ordinal =
            restart !== null
              ? restart
              : prev && prev.listId === listId
                ? prev.ordinal + 1
                : start;
          counters.set(depth, { listId, ordinal });
          marker = `${ordinal}.`;
        }
        lines.push(`${'  '.repeat(depth)}${marker} ${body}`);
      }
      return lines.join('\n');
    };
    return serializeNodeList(nodes, null, []);
  };

  const isExcludedCoverageBlock = (blockIdx: number): boolean => {
    const blockEl = slotView.getBlockElement(blockIdx);
    if (!blockEl) return false;
    if (
      blockEl.getAttribute('data-editor-dom-coverage-copy-policy') ===
        'exclude' ||
      blockEl.querySelector(
        '[data-editor-dom-coverage-edge="owner"][data-editor-dom-coverage-copy-policy="exclude"]'
      ) !== null
    ) {
      return true;
    }
    const ownerEl =
      blockEl.getAttribute('data-editor-dom-coverage-edge') === 'owner'
        ? blockEl
        : blockEl.querySelector<HTMLElement>(
            '[data-editor-dom-coverage-edge="owner"]'
          );
    if (!ownerEl) return false;
    return (
      ownerEl.getAttribute('data-editor-dom-coverage-copy-policy') !== 'model'
    );
  };

  const collectReferencedRoots = (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ): Record<string, readonly Descendant[]> | undefined => {
    if (!allRoots) return undefined;
    const collected: Record<string, readonly Descendant[]> = {};
    const visit = (list: readonly Descendant[]): void => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        const { childRoots } = n as { readonly childRoots?: unknown };
        if (
          childRoots &&
          typeof childRoots === 'object' &&
          !Array.isArray(childRoots)
        ) {
          for (const rKey of Object.values(
            childRoots as Record<string, unknown>
          )) {
            if (
              typeof rKey === 'string' &&
              Object.hasOwn(allRoots, rKey) &&
              !Object.hasOwn(collected, rKey)
            ) {
              collected[rKey] = allRoots[rKey];
              visit(allRoots[rKey]);
            }
          }
        }
        if (n.children.length > 0) visit(n.children);
      }
    };
    visit(nodes);
    return Object.keys(collected).length > 0 ? collected : undefined;
  };

  const extractCopySlice = (
    targetRoot: string | undefined = root
  ): {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null => {
    const rawSel = editor.read.selection();
    if (!rawSel) return null;
    const rawSelRoot =
      'root' in rawSel && typeof rawSel.root === 'string'
        ? rawSel.root === 'main'
          ? undefined
          : rawSel.root
        : undefined;
    const readNodeInRoot = (p: Path) => editor.read.node(p, targetRoot);
    const tableSel = resolveSelectedTableCells(rawSel, targetRoot);
    if (tableSel) {
      const depth = tableSel.tablePath.length;
      const colsByRow = new Map<number, Set<number>>();
      for (const p of tableSel.cellPaths) {
        const r = p[depth];
        const c = p[depth + 1];
        if (typeof r !== 'number' || typeof c !== 'number') continue;
        let colSet = colsByRow.get(r);
        if (!colSet) {
          colSet = new Set<number>();
          colsByRow.set(r, colSet);
        }
        colSet.add(c);
      }
      const sortedRowIndices = Array.from(colsByRow.keys()).sort(
        (a, b) => a - b
      );
      const slicedRows: ElementNode[] = [];
      for (const r of sortedRowIndices) {
        const rowNode = tableSel.tableNode.children[r];
        if (!rowNode || !isElementNode(rowNode)) continue;
        const sortedColIndices = Array.from(colsByRow.get(r) ?? []).sort(
          (a, b) => a - b
        );
        const slicedCells: Descendant[] = [];
        for (const c of sortedColIndices) {
          const cellNode = rowNode.children[c];
          if (cellNode) slicedCells.push(stripReviewMarks(cellNode));
        }
        if (slicedCells.length > 0) {
          slicedRows.push({ ...rowNode, children: slicedCells });
        }
      }
      if (slicedRows.length === 0) return null;
      const slicedTable: ElementNode = {
        ...tableSel.tableNode,
        children: slicedRows,
      };
      const roots = collectReferencedRoots(
        [slicedTable],
        editor.read.value().roots
      );
      return {
        content: [slicedTable],
        openEnd: 0,
        openStart: 0,
        ...(roots ? { roots } : {}),
      };
    }
    if (rawSel.kind === 'node') {
      if (rawSelRoot !== targetRoot || rawSel.paths.length === 0) return null;
      const nodes: Descendant[] = [];
      for (const p of rawSel.paths) {
        const node = readNodeInRoot(p);
        if (node) nodes.push(stripReviewMarks(node));
      }
      if (nodes.length === 0) return null;
      const roots = collectReferencedRoots(nodes, editor.read.value().roots);
      return {
        content: nodes,
        openEnd: 0,
        openStart: 0,
        ...(roots ? { roots } : {}),
      };
    }
    if (rawSel.kind !== 'text') return null;
    if (rawSelRoot !== targetRoot) return null;
    const sel = targetRoot === root ? getActiveSelection() : rawSel;
    if (!sel) return null;
    if (isCollapsedSelection(sel)) {
      let voidPath: Path | null = null;
      for (let len = 1; len <= sel.anchor.path.length; len += 1) {
        const prefix = sel.anchor.path.slice(0, len);
        const n = readNodeInRoot(prefix);
        if (n && isElementNode(n) && isVoidBlock(n)) {
          voidPath = prefix;
          break;
        }
      }
      if (!voidPath) return null;
      const voidNode = readNodeInRoot(voidPath);
      if (!voidNode) return null;
      let wrapped: Descendant = voidNode;
      const depth = voidPath.length > 1 ? voidPath.length - 1 : 0;
      for (let d = depth; d >= 1; d -= 1) {
        const ancestor = readNodeInRoot(voidPath.slice(0, d));
        if (ancestor && isElementNode(ancestor)) {
          wrapped = { ...ancestor, children: [wrapped] };
        }
      }
      const content = [stripReviewMarks(wrapped)];
      const roots = collectReferencedRoots(content, editor.read.value().roots);
      return {
        content,
        openEnd: depth,
        openStart: depth,
        ...(roots ? { roots } : {}),
      };
    }
    const rootChildren = editor.read.children(targetRoot);
    const [from, to] =
      comparePoints(sel.anchor, sel.focus) <= 0
        ? [sel.anchor, sel.focus]
        : [sel.focus, sel.anchor];
    const startTopIdx = from.path[0] ?? 0;
    const endTopIdx = to.path[0] ?? startTopIdx;
    if (targetRoot === root && endTopIdx > startTopIdx) {
      let hasExcluded = false;
      for (let i = startTopIdx; i <= endTopIdx; i += 1) {
        if (isExcludedCoverageBlock(i)) {
          hasExcluded = true;
          break;
        }
      }
      if (hasExcluded) {
        const kept: Descendant[] = [];
        for (let i = startTopIdx; i <= endTopIdx; i += 1) {
          if (isExcludedCoverageBlock(i)) continue;
          const block = rootChildren[i];
          if (!block) continue;
          if (i === startTopIdx) {
            const part = extractSlice(
              rootChildren,
              from,
              findLastLeafPoint(block, [i]),
              editor.kit.schema
            );
            kept.push(...part.fragment.map(stripReviewMarks));
          } else if (i === endTopIdx) {
            const startPt: Point = isElementNode(block)
              ? { offset: 0, path: findFirstLeafPath(block.children, [i]) }
              : { offset: 0, path: [i] };
            const part = extractSlice(
              rootChildren,
              startPt,
              to,
              editor.kit.schema
            );
            kept.push(...part.fragment.map(stripReviewMarks));
          } else {
            kept.push(stripReviewMarks(block));
          }
        }
        if (kept.length === 0) return null;
        const roots = collectReferencedRoots(kept, editor.read.value().roots);
        return {
          content: kept,
          openEnd: 0,
          openStart: 0,
          ...(roots ? { roots } : {}),
        };
      }
    }
    const slice = extractSlice(
      rootChildren,
      sel.anchor,
      sel.focus,
      editor.kit.schema
    );
    if (slice.fragment.length === 0) return null;
    const content = slice.fragment.map(stripReviewMarks);
    const roots = collectReferencedRoots(content, editor.read.value().roots);
    return {
      content,
      openEnd: slice.openEnd,
      openStart: slice.openStart,
      ...(roots ? { roots } : {}),
    };
  };

  const findLiveVoidDomText = (target: ElementNode): string => {
    const readDomTextForNode = (liveNode: ElementNode): string => {
      const key = editor.read.key(liveNode, root);
      if (key === null) return '';
      const keyStr = String(key);
      const domEl = editable.querySelector<HTMLElement>(
        `[data-widget-key="${keyStr}"], [data-editor-node-key="${keyStr}"]`
      );
      if (!domEl) return '';
      return (domEl.textContent ?? '').replaceAll('\uFEFF', '');
    };
    const direct = readDomTextForNode(target);
    if (direct) return direct;
    const matchesVoidShape = (candidate: ElementNode): boolean => {
      if (candidate.type !== target.type) return false;
      for (const [k, v] of Object.entries(target)) {
        if (k === 'children' || k === 'id') continue;
        if (typeof v !== 'object' && candidate[k] !== v) return false;
      }
      return true;
    };
    const activeSel = getActiveSelection();
    if (activeSel) {
      const vp = findEnclosingVoidPath(activeSel.anchor.path);
      if (vp) {
        const cur = readNode(vp);
        if (cur && isElementNode(cur) && matchesVoidShape(cur)) {
          const t = readDomTextForNode(cur);
          if (t) return t;
        }
      }
    }
    const walk = (nodes: readonly Descendant[]): string => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (isVoidBlock(n) && matchesVoidShape(n)) {
          const t = readDomTextForNode(n);
          if (t) return t;
        }
        const nested = walk(n.children);
        if (nested) return nested;
      }
      return '';
    };
    return walk(editor.read.children(root));
  };

  const enrichVoidNodesForClipboardDisplay = (node: Descendant): Descendant => {
    if (isTextNode(node)) return node;
    if (isVoidBlock(node)) {
      const liveText = findLiveVoidDomText(node);
      if (liveText) {
        return { ...node, children: [{ text: liveText }] };
      }
      return node;
    }
    let changed = false;
    const nextChildren = node.children.map((ch) => {
      const enriched = enrichVoidNodesForClipboardDisplay(ch);
      if (enriched !== ch) changed = true;
      return enriched;
    });
    return changed ? { ...node, children: nextChildren } : node;
  };

  const writeSliceToClipboardData = (
    clipboardData: Pick<DataTransfer, 'setData'> | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ): boolean => {
    if (!clipboardData || typeof clipboardData.setData !== 'function') {
      return false;
    }
    if (slice.content.length === 0) return false;
    const slicePayload = {
      content: slice.content,
      openEnd: slice.openEnd,
      openStart: slice.openStart,
      ...(slice.roots ? { roots: slice.roots } : {}),
    };
    const encoded = encodeEditorFragment({
      slice: slicePayload,
      version: 1,
    });
    const sliceJson = JSON.stringify(slicePayload);
    const displayContent = slice.content.map(
      enrichVoidNodesForClipboardDisplay
    );
    const isSingleInlineOpenParagraph =
      displayContent.length === 1 &&
      slice.openStart >= 1 &&
      slice.openEnd >= 1 &&
      isElementNode(displayContent[0]) &&
      (displayContent[0].type === 'paragraph' ||
        displayContent[0].type === 'p') &&
      typeof displayContent[0].listType !== 'string' &&
      typeof displayContent[0].listStyleType !== 'string';
    const htmlBody = serializeClipboardSliceHtml(editor, displayContent, {
      inlineOnly: isSingleInlineOpenParagraph,
    });
    const markedHtml = attachFragmentMetadataToHtml(
      htmlBody,
      encoded,
      'x-editor-fragment',
      isSingleInlineOpenParagraph
    );
    const plainText = serializeCopyPlainText(
      displayContent,
      slice.roots ?? editor.read.value().roots
    ).replaceAll('\uFEFF', '');
    try {
      clipboardData.setData('application/x-editor-fragment', encoded);
      clipboardData.setData(LEGACY_SLICE_MIME, sliceJson);
      clipboardData.setData(LEGACY_FRAGMENT_MIME, sliceJson);
    } catch {
      // Ignore environments disallowing custom clipboard MIME types.
    }
    clipboardData.setData('text/html', markedHtml);
    clipboardData.setData('text/plain', plainText);

    // Run registered plugin `dataTransferFormats` encode hooks (highest priority wins per MIME type).
    const writtenMimes = new Set<string>();
    const registry = buildTransferRegistry();
    for (const { entry, fmt } of collectPluginTransferFormatEntries()) {
      if (typeof fmt.encode !== 'function' || !fmt.mimeType) continue;
      if (writtenMimes.has(fmt.mimeType)) continue;
      try {
        const pluginState = readPluginStateForEntry(entry);
        const result = fmt.encode({
          editor,
          pluginState,
          registry,
          slice: slicePayload,
        });
        if (typeof result === 'string' && result.length > 0) {
          clipboardData.setData(fmt.mimeType, result);
          writtenMimes.add(fmt.mimeType);
        }
      } catch (error) {
        reportTransferError(error);
      }
    }
    return true;
  };

  const writeCopyPayloadToClipboard = (
    clipboardData: DataTransfer | null
  ): boolean => {
    if (!clipboardData) return false;
    const slice = extractCopySlice();
    if (!slice || slice.content.length === 0) return false;
    return writeSliceToClipboardData(clipboardData, slice);
  };

  const onCopy = (rawEvent: Event) => {
    if (rawEvent.defaultPrevented) return;
    if (isForeignClipboardTarget(rawEvent.target)) return;
    handledClipboardEvents.add(rawEvent);
    const event = rawEvent as ClipboardEvent;
    if (writeCopyPayloadToClipboard(event.clipboardData)) {
      // native-override: editor wrote canonical fragment, HTML, and plain text clipboard representations
      event.preventDefault();
    }
  };

  const onDocumentCopy = (rawEvent: Event) => {
    if (rawEvent.defaultPrevented) return;
    if (handledClipboardEvents.has(rawEvent)) return;
    if (rawEvent.target instanceof Node && inEditable(rawEvent.target)) return;
    const nsf = resolveNodeSelectionFocusTarget(ctx.getNodeSelectionFocus());
    const isNsfTarget = Boolean(
      nsf &&
      rawEvent.target instanceof Node &&
      (rawEvent.target === nsf || nsf.contains(rawEvent.target))
    );
    if (!isNsfTarget && isInteractiveExternalTarget(rawEvent.target)) return;
    const domSel = getDomSel();
    const domInThis = Boolean(
      domSel?.anchorNode &&
      inEditable(domSel.anchorNode) &&
      !isForeignClipboardTarget(domSel.anchorNode)
    );
    if (!domInThis) {
      const activeEl = getEditableActiveElement();
      const isNsfFocused = Boolean(
        nsf &&
        (activeEl === nsf || (activeEl !== null && nsf.contains(activeEl)))
      );
      const rawSel = editor.read.selection();
      const rawSelRoot =
        rawSel && 'root' in rawSel && typeof rawSel.root === 'string'
          ? rawSel.root === 'main'
            ? undefined
            : rawSel.root
          : undefined;
      const hasOwnNonTextSel = Boolean(
        rawSel &&
        (rawSel.kind === 'node' || rawSel.kind === 'grid') &&
        rawSelRoot === root
      );
      if (!(isNsfFocused && hasOwnNonTextSel)) {
        const anchorEl =
          domSel?.anchorNode instanceof Element
            ? domSel.anchorNode
            : domSel?.anchorNode?.parentElement;
        const otherEditor = anchorEl?.closest?.('[data-editor="true"]');
        if (otherEditor && otherEditor !== editable) return;
        if (ctx.getLastInteractedEditable() !== editable) return;
      }
    }
    const event = rawEvent as ClipboardEvent;
    if (writeCopyPayloadToClipboard(event.clipboardData)) {
      // native-override: document copy listener wrote canonical editor clipboard payload for non-DOM node or grid selection
      event.preventDefault();
    }
  };

  const handleCut = (rawEvent: Event) => {
    const event = rawEvent as ClipboardEvent;
    if (
      ctx.isReadOnly() ||
      isPointOrSelectionReadOnly(getActiveSelection(), getActiveTextPoint())
    ) {
      // native-override: block native cut mutation inside read-only editor or read-only element selection
      event.preventDefault();
      return;
    }
    if (!writeCopyPayloadToClipboard(event.clipboardData)) return;
    // native-override: editor wrote canonical cut clipboard payload and owns model deletion transaction
    event.preventDefault();
    const rawSel = editor.read.selection();
    if (rawSel?.kind === 'node' && rawSel.paths.length > 0) {
      deleteVoidPaths(rawSel.paths, false, 'clipboard:cut');
      syncSelectionToDOM();
      return;
    }
    const sel = getActiveSelection();
    if (!sel) return;
    if (isCollapsedSelection(sel)) {
      const voidPath = findEnclosingVoidPath(sel.anchor.path);
      if (voidPath) {
        deleteVoidPaths([voidPath], false, 'clipboard:cut');
        syncSelectionToDOM();
      }
      return;
    }
    deleteRangeTx(sel, 'clipboard:cut');
    syncSelectionToDOM();
  };

  const onCut = (rawEvent: Event) => {
    if (rawEvent.defaultPrevented) return;
    if (isForeignClipboardTarget(rawEvent.target)) return;
    handledClipboardEvents.add(rawEvent);
    handleCut(rawEvent);
  };

  const onDocumentCut = (rawEvent: Event) => {
    if (!canHandleDocumentNonTextClipboard(rawEvent)) return;
    handleCut(rawEvent);
  };

  const handleClipboardReadSlice = (
    dataTransfer: Pick<DataTransfer, 'getData'> | null | undefined,
    fallback: DomClipboardApi['readSlice']
  ) => {
    if (
      ctx.isDestroyed() ||
      !dataTransfer ||
      typeof dataTransfer.getData !== 'function'
    ) {
      return typeof fallback === 'function'
        ? fallback(dataTransfer)
        : { kind: 'empty' as const };
    }
    const html = dataTransfer.getData('text/html') ?? '';
    const builtInSlice = decodeBuiltInClipboardSlice(
      dataTransfer as DataTransfer,
      html
    );
    if (builtInSlice) {
      return { kind: 'slice' as const, slice: builtInSlice };
    }
    if (html) {
      return { html, kind: 'html' as const };
    }
    const markdown = dataTransfer.getData('text/markdown');
    if (markdown) {
      return { kind: 'markdown' as const, markdown };
    }
    const text = dataTransfer.getData('text/plain');
    if (text) {
      return { kind: 'text' as const, text };
    }
    return { kind: 'empty' as const };
  };
  const handleClipboardInsertData = (
    dataTransfer: DataTransfer | undefined,
    fallback: DomClipboardApi['insertData']
  ): unknown => {
    if (
      !ctx.isDestroyed() &&
      dataTransfer &&
      typeof dataTransfer.getData === 'function'
    ) {
      const html = dataTransfer.getData('text/html') ?? '';
      const builtInSlice = decodeBuiltInClipboardSlice(dataTransfer, html);
      if (builtInSlice) {
        if (tryPasteTableRectangle(builtInSlice)) {
          return true;
        }
        editor.tx(
          (tx) => {
            tx.slice.replace(builtInSlice);
          },
          { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
        );
        return true;
      }
      if (tryDecodePluginTransferFormats(dataTransfer)) {
        return true;
      }
    }
    return fallback?.(dataTransfer);
  };
  const handleClipboardWriteSelection = (
    dataTransfer: Pick<DataTransfer, 'setData'> | undefined,
    fallback: DomClipboardApi['writeSelection']
  ): unknown => {
    if (ctx.isDestroyed()) return fallback?.(dataTransfer);
    const rawSel = editor.read.selection();
    const selRoot =
      rawSel && 'root' in rawSel && typeof rawSel.root === 'string'
        ? rawSel.root === 'main'
          ? undefined
          : rawSel.root
        : undefined;
    const baseSlice = extractCopySlice(selRoot);
    if ((!baseSlice || baseSlice.content.length === 0) && !pluginRuntime) {
      return fallback?.(dataTransfer);
    }
    const fallbackSlice = baseSlice ?? ContentSlice.closed([]);
    const exportedSlice = pluginRuntime
      ? pluginRuntime.runWithReadMiddleware(
          'slice.export',
          { selection: rawSel },
          () => fallbackSlice,
          editor
        )
      : fallbackSlice;
    const resolvedSlice =
      exportedSlice &&
      typeof exportedSlice === 'object' &&
      Array.isArray((exportedSlice as { readonly content?: unknown }).content)
        ? exportedSlice
        : fallbackSlice;
    if (resolvedSlice.content.length === 0) {
      return fallback?.(dataTransfer);
    }
    writeSliceToClipboardData(dataTransfer, resolvedSlice);
    return exportedSlice;
  };
  const registerDomClipboardViews = (
    domClipboard: DomClipboardApi | undefined,
    extraDomClipboard: DomClipboardApi | undefined
  ): (() => void) => {
    const reg: DomClipboardViewRegistration = {
      editable,
      getLastInteractedEditable: ctx.getLastInteractedEditable,
      insertData: handleClipboardInsertData,
      isDestroyed: () => ctx.isDestroyed(),
      readSlice: handleClipboardReadSlice,
      token: Symbol('dom-clipboard-view'),
      writeSelection: handleClipboardWriteSelection,
    };
    const u1 = domClipboard
      ? registerDomClipboardView(domClipboard, reg)
      : null;
    const u2 = extraDomClipboard
      ? registerDomClipboardView(extraDomClipboard, reg)
      : null;
    return () => {
      u1?.();
      u2?.();
    };
  };

  const editorSupportsRichHtml = (): boolean => {
    if (editor.kit.schema.nodes.size > 0) return true;
    if (editor.kit.domLeafSpecs.length > 0) return true;
    for (const entry of editor.kit.pluginsOrdered) {
      const rawSchema = entry.handle.spec.schema as
        | { readonly elements?: unknown; readonly properties?: unknown }
        | undefined;
      if (rawSchema?.elements || rawSchema?.properties) return true;
    }
    return false;
  };

  const createPasteTaggedEditor = (): Editor =>
    Object.create(editor, {
      tx: {
        value: (
          fn: (tx: Transaction) => void,
          opts?: Parameters<Editor['tx']>[1]
        ) => {
          const prevTags = opts?.tags;
          const nextTags =
            typeof prevTags === 'string'
              ? prevTags === 'paste'
                ? [prevTags]
                : [prevTags, 'paste']
              : prevTags
                ? prevTags.includes('paste')
                  ? prevTags
                  : [...prevTags, 'paste']
                : ['paste'];
          return editor.tx(fn, {
            ...opts,
            origin:
              opts?.origin && opts.origin !== 'dom:paste-html'
                ? opts.origin
                : ORIGIN_PASTE,
            tags: nextTags,
          });
        },
      },
    }) as Editor;

  const commitPlainTextPaste = (
    rawText: string,
    overrideSelection?: TextSelection | null,
    overrideFallbackPt?: Point | null
  ) => {
    const normalized = rawText.replace(/\r\n?/g, '\n');
    if (normalized.length === 0) return;
    const activeSel =
      overrideSelection !== undefined
        ? overrideSelection
        : getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
    const basePt =
      overrideSelection !== undefined
        ? (overrideSelection?.anchor ??
          overrideFallbackPt ??
          getActiveTextPoint())
        : getActiveTextPoint();
    if (!isRange && !basePt) return;

    const lines = normalized.split('\n');
    const targetPt = isRange ? activeSel.anchor : (basePt as Point);
    const targetBlockPath = resolveBlockPathForPoint(targetPt);
    const targetBlock = readNode(targetBlockPath);

    // Refuse multi-line plain text paste into a text-only table cell so grid structure stays intact.
    if (
      lines.length > 1 &&
      targetBlock &&
      isElementNode(targetBlock) &&
      isTableCellNode(targetBlock) &&
      isTextOnlyCellNode(targetBlock)
    ) {
      return;
    }

    const storedMarks = editor.read.marks();
    if (lines.length === 1) {
      if (runInputRules(targetPt, 'paste', normalized)) {
        maybeScrollForSoftKeyboard();
        return;
      }
      if (storedMarks !== null) {
        runTx(
          (tx) => {
            const pt = isRange
              ? deleteSelectionInTx(tx, activeSel, 'replace')
              : (basePt as Point);
            insertTextWithStoredMarks(tx, pt, normalized, storedMarks);
          },
          ORIGIN_PASTE,
          false
        );
      } else {
        commitInsertText(normalized, ORIGIN_PASTE, false, activeSel, basePt);
      }
      return;
    }

    runTx(
      (tx) => {
        let curPt = isRange
          ? deleteSelectionInTx(tx, activeSel, 'replace')
          : (basePt as Point);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (i > 0) {
            const parentPath = curPt.path.slice(0, -1);
            const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
            const splitInline =
              parentNode &&
              isElementNode(parentNode) &&
              isInlineTypeName(parentNode.type, isSchemaInline) &&
              parentPath.length >= 2;
            const blockPath = splitInline
              ? parentPath.slice(0, -1)
              : parentPath;
            if (splitInline) {
              tx.splitNode(
                blockPath,
                (parentPath.at(-1) ?? 0) + 1,
                undefined,
                root
              );
            } else {
              tx.splitNode(curPt.path, curPt.offset, undefined, root);
            }
            const nextBlockPath = nextSiblingPath(blockPath);
            const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
            if (
              nextBlock &&
              isElementNode(nextBlock) &&
              nextBlock.children.length === 0
            ) {
              tx.insertNodes(nextBlockPath, 0, [{ text: '' }], root);
            }
            curPt = { offset: 0, path: [...nextBlockPath, 0] };
          }
          if (line.length > 0) {
            if (storedMarks !== null) {
              curPt = insertTextWithStoredMarks(tx, curPt, line, storedMarks);
            } else {
              tx.insertText(curPt.path, curPt.offset, line, root);
              curPt = { offset: curPt.offset + line.length, path: curPt.path };
            }
          }
        }
        commitCollapsedSelection(tx, curPt);
        if (storedMarks !== null) {
          const finalLeaf = getNodeAtDoc(tx.getValue(), curPt.path, root);
          if (
            !finalLeaf ||
            !isTextNode(finalLeaf) ||
            finalLeaf.text.length === 0
          ) {
            tx.setStoredMarks(storedMarks);
          }
        }
      },
      ORIGIN_PASTE,
      false
    );
  };

  const getUploadSubmitFn = ():
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => boolean)
    | null => {
    if (!editor.kit.pluginsByKey.has('upload')) return null;
    type UploadSubmitFn = (
      files: FileList | readonly File[],
      opts?: Record<string, unknown>
    ) => boolean;
    const edAny = editor as unknown as {
      readonly api?: {
        readonly upload?: {
          readonly submit?: UploadSubmitFn;
        };
      };
      readonly plugin?: (key: string) => {
        readonly api?: {
          readonly submit?: UploadSubmitFn;
        };
        readonly commands?: {
          readonly submit?: UploadSubmitFn;
        };
        readonly update?: {
          readonly submit?: UploadSubmitFn;
        };
      };
    };
    const uploadPlugin = edAny.plugin?.('upload');
    const fn =
      uploadPlugin?.update?.submit ??
      uploadPlugin?.commands?.submit ??
      uploadPlugin?.api?.submit ??
      edAny.api?.upload?.submit;
    return typeof fn === 'function' ? fn : null;
  };

  const extractSingleUrlMatchingHtml = (
    html: string,
    text: string
  ): string | null => {
    const trimmed = text.trim();
    if (!trimmed || !/^https?:\/\/\S+$/i.test(trimmed)) return null;
    if (!html || !/<[a-z!/]/i.test(html)) return trimmed;
    try {
      const parsed = parseClipboardHtmlDoc(doc, html);
      const body = parsed?.body;
      if (!body || body.textContent?.trim() !== trimmed) return null;
      if (body.children.length === 0) return trimmed;
      if (body.children.length === 1) {
        const only = body.children[0];
        if (only.tagName === 'A') return trimmed;
        if (
          only.tagName === 'P' ||
          only.tagName === 'DIV' ||
          only.tagName === 'SPAN'
        ) {
          if (only.children.length === 0) return trimmed;
          if (only.children.length === 1 && only.children[0].tagName === 'A') {
            return trimmed;
          }
        }
      }
    } catch {
      // Ignore DOMParser errors.
    }
    return null;
  };

  const runDefaultPaste = (
    event: ClipboardEvent,
    html: string,
    text: string,
    alreadyPrevented: boolean,
    deferredCtx?: {
      readonly boundDocVersion: number;
      readonly boundEpoch: number;
      readonly boundSelection: TextSelection | null;
      readonly boundSession: object | null;
      readonly fallbackPoint: Point | null;
    }
  ) => {
    const activeSelForPaste =
      deferredCtx !== undefined
        ? deferredCtx.boundSelection
        : getActiveSelection();
    const targetPtForPaste = activeSelForPaste
      ? activeSelForPaste.anchor
      : (deferredCtx?.fallbackPoint ?? getActiveTextPoint());
    const builtInSlice = decodeBuiltInClipboardSlice(event.clipboardData, html);
    if (builtInSlice) {
      // native-override: paste built-in editor slice through model transaction instead of browser DOM paste
      if (!alreadyPrevented) event.preventDefault();
      if (tryPasteTableRectangle(builtInSlice)) {
        return;
      }
      const isInlineOrText = (n: Descendant): boolean =>
        isTextNode(n) ||
        (isElementNode(n) && isInlineTypeName(n.type, isSchemaInline));
      const targetBlock = targetPtForPaste
        ? readNode(resolveBlockPathForPoint(targetPtForPaste))
        : null;
      if (
        !hasCmdMw('replaceSlice') &&
        targetBlock &&
        isElementNode(targetBlock) &&
        isTableCellNode(targetBlock) &&
        isTextOnlyCellNode(targetBlock)
      ) {
        const canLandInline =
          builtInSlice.content.every(isInlineOrText) ||
          (builtInSlice.content.length === 1 &&
            builtInSlice.openStart > 0 &&
            builtInSlice.openEnd > 0 &&
            isElementNode(builtInSlice.content[0]) &&
            !isVoidBlock(builtInSlice.content[0]) &&
            !isInlineTypeName(builtInSlice.content[0].type, isSchemaInline) &&
            builtInSlice.content[0].children.every(isInlineOrText));
        if (!canLandInline) {
          if (text) {
            commitPlainTextPaste(
              text,
              deferredCtx?.boundSelection,
              deferredCtx?.fallbackPoint
            );
          }
          return;
        }
      }
      const firstBuiltIn =
        builtInSlice.content.length === 1 ? builtInSlice.content[0] : null;
      const isSinglePlainParaSlice = Boolean(
        firstBuiltIn &&
        isElementNode(firstBuiltIn) &&
        (firstBuiltIn.type === 'paragraph' || firstBuiltIn.type === 'p') &&
        !firstBuiltIn.listType &&
        !firstBuiltIn.listStyleType &&
        !firstBuiltIn.align &&
        firstBuiltIn.indent === undefined &&
        firstBuiltIn.children.length > 0 &&
        firstBuiltIn.children.every(isInlineOrText)
      );
      const isTargetNonEmptyPara = Boolean(
        targetBlock &&
        isElementNode(targetBlock) &&
        (targetBlock.type === 'paragraph' || targetBlock.type === 'p') &&
        !targetBlock.listType &&
        !targetBlock.listStyleType &&
        !(
          targetBlock.children.length === 1 &&
          isTextNode(targetBlock.children[0]) &&
          targetBlock.children[0].text.length === 0
        )
      );
      const normalizedBuiltInSlice =
        isSinglePlainParaSlice &&
        isTargetNonEmptyPara &&
        !builtInSlice.openStart &&
        !builtInSlice.openEnd
          ? { ...builtInSlice, openEnd: 1, openStart: 1 }
          : builtInSlice;
      editor.tx(
        () => {
          runCmdMw(
            'replaceSlice',
            { slice: normalizedBuiltInSlice },
            (resolved) => {
              const rec = resolved as { readonly slice?: any } & Record<
                string,
                unknown
              >;
              const nextSlice =
                rec && 'slice' in rec ? rec.slice : normalizedBuiltInSlice;
              return editor.tx(
                (tx) => {
                  if (deferredCtx?.boundSelection) {
                    tx.setSelection(deferredCtx.boundSelection);
                  }
                  tx.slice.replace(
                    nextSlice,
                    root !== undefined ? { root } : undefined
                  );
                },
                { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
              );
            }
          );
        },
        { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
      );
      return;
    }
    if (text) {
      const focusPt = activeSelForPaste
        ? activeSelForPaste.focus
        : targetPtForPaste;
      if (
        targetPtForPaste &&
        focusPt &&
        isInsidePlainTextBlock(targetPtForPaste.path) &&
        isInsidePlainTextBlock(focusPt.path)
      ) {
        // native-override: paste plain text directly inside code or plain-text block via model transaction
        if (!alreadyPrevented) event.preventDefault();
        commitPlainTextPaste(
          text,
          deferredCtx?.boundSelection,
          deferredCtx?.fallbackPoint
        );
        return;
      }
    }
    if (
      event.clipboardData &&
      tryDecodePluginTransferFormats(event.clipboardData)
    ) {
      // native-override: plugin transfer format decoded and committed paste so suppress native browser paste
      if (!alreadyPrevented) event.preventDefault();
      return;
    }
    const pastedFiles = event.clipboardData?.files;
    if (pastedFiles && pastedFiles.length > 0) {
      const submitFn = getUploadSubmitFn();
      if (submitFn) {
        // native-override: route pasted files to upload handler instead of native contenteditable paste
        if (!alreadyPrevented) event.preventDefault();
        submitFn(pastedFiles, { replaceEmpty: true });
        return;
      }
    }
    if (!html && !text) return;

    const singleUrlFromHtml = extractSingleUrlMatchingHtml(html, text);
    if (singleUrlFromHtml && targetPtForPaste) {
      const textBeforeCaret = (() => {
        const leaf = readNode(targetPtForPaste.path);
        const ownBefore =
          leaf && isTextNode(leaf)
            ? leaf.text.slice(0, targetPtForPaste.offset)
            : '';
        const parentPath = targetPtForPaste.path.slice(0, -1);
        const leafIdx = targetPtForPaste.path.at(-1) ?? 0;
        const parentNode = readNode(parentPath);
        if (!parentNode || !isElementNode(parentNode) || leafIdx <= 0) {
          return ownBefore;
        }
        let prefix = '';
        for (let i = 0; i < leafIdx; i += 1) {
          const sib = parentNode.children[i];
          if (isTextNode(sib)) prefix += sib.text;
        }
        return prefix + ownBefore;
      })();
      if (/\[[^\]\n]+\]\($/.test(textBeforeCaret)) {
        // native-override: insert pasted URL into markdown link syntax through model transaction
        if (!alreadyPrevented) event.preventDefault();
        commitInsertText(
          singleUrlFromHtml,
          ORIGIN_PASTE,
          false,
          activeSelForPaste,
          targetPtForPaste
        );
        syncSelectionToDOM();
        maybeScrollForSoftKeyboard();
        return;
      }
      if (runInputRules(targetPtForPaste, 'paste', singleUrlFromHtml)) {
        // native-override: paste input rule transformed pasted URL so suppress native browser paste
        if (!alreadyPrevented) event.preventDefault();
        maybeScrollForSoftKeyboard();
        return;
      }
    }

    const isPlainHtmlPayload = (() => {
      if (!text) return false;
      if (html.length > 5 * 1024 * 1024) return true;
      if (!editorSupportsRichHtml() || !/<[a-z!/]/i.test(html)) return true;
      try {
        const parsed = parseClipboardHtmlDoc(doc, html);
        if (parsed?.body) {
          const bodyText = parsed.body.textContent ?? '';
          if (parsed.body.children.length === 0 && bodyText === text) {
            return true;
          }
          if (
            bodyText.trim().length === 0 &&
            !parsed.body.querySelector(
              'img, hr, table, iframe, video, audio, svg'
            )
          ) {
            return true;
          }
        }
      } catch {
        // Fall through to rich HTML path.
      }
      return false;
    })();

    if (html && !isPlainHtmlPayload && editorSupportsRichHtml()) {
      // native-override: parse and insert rich HTML clipboard payload through editor model pipeline
      if (!alreadyPrevented) event.preventDefault();
      const parseSliceFn = (
        editor as unknown as {
          readonly api?: {
            readonly html?: {
              readonly parseSlice?: (source: string) => {
                readonly ok?: boolean;
                readonly slice?: {
                  readonly content?: readonly Descendant[];
                  readonly openEnd?: number;
                  readonly openStart?: number;
                };
              };
            };
          };
        }
      ).api?.html?.parseSlice;
      const containsBlobImageNode = (nodes: readonly Descendant[]): boolean => {
        for (const n of nodes) {
          if (!isElementNode(n)) continue;
          if (
            (n.type === 'img' || n.type === 'image') &&
            typeof n.url === 'string' &&
            /^blob:/i.test(n.url.trim())
          ) {
            return true;
          }
          if (n.children.length > 0 && containsBlobImageNode(n.children)) {
            return true;
          }
        }
        return false;
      };
      const parseBlobHtmlNodes = (sourceHtml: string): Descendant[] | null => {
        try {
          const parsedDoc = parseClipboardHtmlDoc(doc, sourceHtml);
          const body = parsedDoc?.body;
          if (!body) return null;
          const imageNodeType =
            editor.kit.schema.nodes.has('image') ||
            editor.kit.pluginsByKey.has('image')
              ? 'image'
              : 'img';
          const buildImgElement = (
            imgEl: Element,
            captionEl?: Element | null
          ): ElementNode | null => {
            const src = (imgEl.getAttribute('src') ?? '').trim();
            if (!src) return null;
            if (
              !/^blob:/i.test(src) &&
              !/^data:image\//i.test(src) &&
              !/^https?:\/\//i.test(src)
            ) {
              return null;
            }
            const alt = imgEl.getAttribute('alt') ?? '';
            const widthNum = Number(imgEl.getAttribute('width'));
            const heightNum = Number(imgEl.getAttribute('height'));
            const captionText = captionEl?.textContent ?? '';
            return {
              ...(alt ? { alt } : {}),
              children: [{ text: captionText }],
              ...(Number.isFinite(heightNum) && heightNum > 0
                ? { naturalHeight: heightNum }
                : {}),
              ...(Number.isFinite(widthNum) && widthNum > 0
                ? { naturalWidth: widthNum }
                : {}),
              type: imageNodeType,
              url: src,
            };
          };
          const out: Descendant[] = [];
          const walk = (container: Node) => {
            for (const child of Array.from(container.childNodes)) {
              if (child.nodeType === 3) {
                const txt = child.textContent ?? '';
                if (txt.trim().length > 0) {
                  out.push({
                    children: [{ text: txt }],
                    type: getDefaultParagraphType(),
                  });
                }
                continue;
              }
              if (child.nodeType !== 1) continue;
              const el = child as Element;
              const tag = el.tagName.toLowerCase();
              if (tag === 'figure') {
                const imgEl = el.querySelector('img');
                if (imgEl) {
                  const built = buildImgElement(
                    imgEl,
                    el.querySelector('figcaption')
                  );
                  if (built) {
                    out.push(built);
                    continue;
                  }
                }
              }
              if (tag === 'img') {
                const built = buildImgElement(el);
                if (built) {
                  out.push(built);
                  continue;
                }
              }
              const nestedBlobImg = el.querySelector('img[src^="blob:"]');
              if (nestedBlobImg) {
                walk(el);
                continue;
              }
              if (typeof parseSliceFn === 'function') {
                const sub = parseSliceFn(el.outerHTML);
                if (
                  sub?.ok &&
                  Array.isArray(sub.slice?.content) &&
                  sub.slice.content.length > 0
                ) {
                  out.push(...sub.slice.content);
                  continue;
                }
              }
              const fallbackText = el.textContent ?? '';
              if (fallbackText.length > 0) {
                out.push({
                  children: [{ text: fallbackText }],
                  type: getDefaultParagraphType(),
                });
              }
            }
          };
          walk(body);
          return out.length > 0 ? out : null;
        } catch {
          return null;
        }
      };
      const hasBlobImgSrc = /src\s*=\s*["']?blob:/i.test(html);
      const hasPlateDescriptorHtml =
        hasBlobImgSrc ||
        html.includes('data-editor-html-') ||
        html.includes('data-schema-') ||
        html.includes('class="editor-image"') ||
        html.includes('class="editor-media-embed"');
      const applyParsedHtmlSlice = (
        targetSelection?: Selection | null
      ): boolean => {
        try {
          const parsed =
            typeof parseSliceFn === 'function' ? parseSliceFn(html) : undefined;
          let rawSlice =
            parsed?.ok &&
            parsed.slice &&
            Array.isArray(parsed.slice.content) &&
            parsed.slice.content.length > 0
              ? parsed.slice
              : null;
          if (
            hasBlobImgSrc &&
            (!rawSlice || !containsBlobImageNode(rawSlice.content ?? []))
          ) {
            const blobNodes = parseBlobHtmlNodes(html);
            if (blobNodes && blobNodes.length > 0) {
              rawSlice = { content: blobNodes, openEnd: 0, openStart: 0 };
            }
          }
          const sliceContent = rawSlice?.content;
          if (
            rawSlice &&
            Array.isArray(sliceContent) &&
            sliceContent.length > 0
          ) {
            const firstNode =
              sliceContent.length === 1 ? sliceContent[0] : null;
            const isSinglePlainPara = Boolean(
              firstNode &&
              isElementNode(firstNode) &&
              firstNode.type === 'paragraph' &&
              !firstNode.listStyleType &&
              !firstNode.align &&
              firstNode.indent === undefined &&
              firstNode.children.length > 0 &&
              firstNode.children.every(
                (c) =>
                  isTextNode(c) ||
                  (isElementNode(c) && isInlineTypeName(c.type, isSchemaInline))
              )
            );
            const finalSlice =
              isSinglePlainPara && !rawSlice.openStart && !rawSlice.openEnd
                ? { ...rawSlice, openEnd: 1, openStart: 1 }
                : rawSlice;
            editor.tx(
              () => {
                runCmdMw('replaceSlice', { slice: finalSlice }, (resolved) => {
                  const rec = resolved as { readonly slice?: any } & Record<
                    string,
                    unknown
                  >;
                  const nextSlice =
                    rec && 'slice' in rec ? rec.slice : finalSlice;
                  return editor.tx(
                    (tx) => {
                      if (targetSelection) {
                        tx.setSelection(targetSelection);
                      }
                      tx.slice.replace(
                        nextSlice,
                        root !== undefined ? { root } : undefined
                      );
                    },
                    { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
                  );
                });
              },
              { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
            );
            syncSelectionToDOM();
            return true;
          }
        } catch {
          // Fall through to clipboard-rich parser.
        }
        return false;
      };
      if (
        hasPlateDescriptorHtml &&
        applyParsedHtmlSlice(deferredCtx?.boundSelection)
      ) {
        return;
      }
      const boundSession = deferredCtx?.boundSession ?? editor.getSession();
      const boundEpoch =
        deferredCtx?.boundEpoch ??
        (boundSession as { readonly epoch: number }).epoch;
      const boundDocVersion =
        deferredCtx?.boundDocVersion ?? editor.read.docVersion();
      const boundSelection =
        deferredCtx !== undefined
          ? deferredCtx.boundSelection
          : getActiveSelection();
      const fallbackPoint = deferredCtx?.fallbackPoint ??
        getActiveTextPoint() ?? { offset: 0, path: [0, 0] };
      const pasteEditor = createPasteTaggedEditor();
      void import('./clipboard-rich').then((mod) => {
        if (
          ctx.isDestroyed() ||
          ctx.isReadOnly() ||
          !isSessionBound(boundSession, boundEpoch) ||
          editor.read.docVersion() !== boundDocVersion
        ) {
          return;
        }
        if (applyParsedHtmlSlice(boundSelection)) {
          return;
        }
        const res = mod.applyRichHtmlPasteInPlace({
          boundDocVersion,
          boundEpoch,
          boundSelection,
          boundSession,
          deleteRange: (tx, sel, r) =>
            deleteSelectedRange(
              tx,
              sel,
              r,
              isTableCellNode,
              isTableGridNode,
              isSchemaInline,
              isVoidType,
              'replace'
            ),
          editor: pasteEditor,
          fallbackPoint,
          html,
          isCancelled: () => ctx.isDestroyed() || ctx.isReadOnly(),
          root,
        });
        if (
          !res.applied &&
          !res.cancelled &&
          !res.vetoed &&
          text &&
          !ctx.isDestroyed() &&
          !ctx.isReadOnly() &&
          isSessionBound(boundSession, boundEpoch) &&
          editor.read.docVersion() === boundDocVersion
        ) {
          commitPlainTextPaste(text, boundSelection, fallbackPoint);
        }
      });
      return;
    }

    if (!text) {
      // native-override: consume empty non-text paste payload so browser does not mutate DOM
      if (!alreadyPrevented) event.preventDefault();
      return;
    }
    // native-override: commit plain text paste through editor model transaction instead of browser DOM paste
    if (!alreadyPrevented) event.preventDefault();
    commitPlainTextPaste(
      text,
      deferredCtx?.boundSelection,
      deferredCtx?.fallbackPoint
    );
    ctx.getOnPasteResult()?.({ diagnostics: [], inserted: true });
  };

  const handlePaste = (rawEvent: Event, isFromEditable: boolean) => {
    const event = rawEvent as ClipboardEvent;
    if (
      ctx.isReadOnly() ||
      isPointOrSelectionReadOnly(getActiveSelection(), getActiveTextPoint())
    ) {
      // native-override: block native clipboard paste mutation while editor or target selection is read-only
      event.preventDefault();
      return;
    }
    const html = event.clipboardData?.getData('text/html') ?? '';
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!html && !text && !event.clipboardData) return;

    if (
      isFromEditable &&
      event.isTrusted &&
      !html &&
      text.length > 0 &&
      text.length <= 65_536 &&
      !text.includes('\n') &&
      !text.includes('\r') &&
      !text.includes('\t') &&
      !hasCmdMw('insertData') &&
      !event.clipboardData?.getData('application/x-editor-fragment') &&
      !event.clipboardData?.getData(LEGACY_SLICE_MIME) &&
      !event.clipboardData?.getData(LEGACY_FRAGMENT_MIME) &&
      !(event.clipboardData?.files && event.clipboardData.files.length > 0) &&
      !editor.kit.inputRules.some(
        (rule) => (rule as { readonly on?: string } | null)?.on === 'paste'
      ) &&
      ctx.tryArmNativeInsertText(event, text, ORIGIN_PASTE, false)
    ) {
      return;
    }

    const domSelForPaste = getDomSel();
    const canDeferToBeforeInput = Boolean(
      isFromEditable &&
      event.isTrusted &&
      !ctx.isReadOnly() &&
      editor.read.selection()?.kind === 'text' &&
      domSelForPaste &&
      domSelForPaste.rangeCount > 0 &&
      domSelForPaste.anchorNode &&
      inEditable(domSelForPaste.anchorNode)
    );
    if (canDeferToBeforeInput) {
      const pasteBoundSession = editor.getSession();
      const pasteBoundEpoch = pasteBoundSession.epoch;
      const snapshotDt = snapshotClipboardData(event.clipboardData);
      const syntheticEv = {
        clipboardData: snapshotDt,
        preventDefault: () => {},
      } as unknown as ClipboardEvent;
      const commitStashedPaste = () => {
        if (!isSessionBound(pasteBoundSession, pasteBoundEpoch)) return;
        if (snapshotDt && pluginRuntime && hasCmdMw('insertData')) {
          const pasteEditor = createPasteTaggedEditor();
          pluginRuntime.runWithCommandMiddleware(
            'insertData',
            snapshotDt,
            () => runDefaultPaste(syntheticEv, html, text, true),
            pasteEditor
          );
          return;
        }
        runDefaultPaste(syntheticEv, html, text, true);
      };
      clearPendingNativePaste();
      const timer = setTimeout(() => {
        if (
          getPendingNativePaste() === commitStashedPaste &&
          !ctx.isDestroyed() &&
          !ctx.isReadOnly() &&
          isSessionBound(pasteBoundSession, pasteBoundEpoch)
        ) {
          clearPendingNativePaste();
          commitStashedPaste();
        }
      }, 0);
      setPendingNativePaste(commitStashedPaste, timer);
      return;
    }

    if (event.clipboardData && pluginRuntime && hasCmdMw('insertData')) {
      // native-override: delegate clipboard paste to plugin insertData command middleware instead of native paste
      event.preventDefault();
      const pasteEditor = createPasteTaggedEditor();
      pluginRuntime.runWithCommandMiddleware(
        'insertData',
        event.clipboardData,
        () => runDefaultPaste(event, html, text, true),
        pasteEditor
      );
      return;
    }
    runDefaultPaste(event, html, text, false);
  };

  const handleDocumentPaste = (rawEvent: Event) => {
    if (!canHandleDocumentNonTextClipboard(rawEvent)) return;
    handlePaste(rawEvent, false);
  };

  const handleDeferredPaste = (params: {
    readonly boundDocVersion: number;
    readonly boundEpoch: number;
    readonly boundSelection: TextSelection | null;
    readonly boundSession: object | null;
    readonly fallbackPoint: Point | null;
    readonly html: string;
    readonly snapshotDt: DataTransfer | null;
    readonly text: string;
  }) => {
    if (
      ctx.isDestroyed() ||
      ctx.isReadOnly() ||
      !isSessionBound(params.boundSession, params.boundEpoch) ||
      editor.read.docVersion() !== params.boundDocVersion
    ) {
      return;
    }
    const syntheticEv = {
      clipboardData: params.snapshotDt,
      preventDefault: () => {},
    } as unknown as ClipboardEvent;
    if (params.snapshotDt && pluginRuntime && hasCmdMw('insertData')) {
      const pasteEditor = createPasteTaggedEditor();
      pluginRuntime.runWithCommandMiddleware(
        'insertData',
        params.snapshotDt,
        () =>
          runDefaultPaste(syntheticEv, params.html, params.text, true, params),
        pasteEditor
      );
      return;
    }
    runDefaultPaste(syntheticEv, params.html, params.text, true, params);
  };

  return {
    collectReferencedRoots,
    decodeBuiltInClipboardSlice,
    decodeBuiltInClipboardSlicePayload,
    editorSupportsRichHtml,
    extractSingleUrlMatchingHtml,
    getUploadSubmitFn,
    handleDeferredPaste,
    handleDocumentPaste,
    handlePaste,
    isForeignClipboardTarget,
    registerDomClipboardViews: (a, b) =>
      registerDomClipboardViews(
        a as DomClipboardApi | undefined,
        b as DomClipboardApi | undefined
      ),
    tryDecodePluginTransferFormats,
    tryToggleTableMultiCellMark,
    extractCopySlice,
    onCopy,
    onCut,
    onDocumentCopy,
    onDocumentCut,
    tryPasteTableRectangle,
    writeCopyPayloadToClipboard,
    writeSliceToClipboardData,
  };
}
