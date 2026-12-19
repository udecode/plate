import {
  ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  extractSlice,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  type TextSelection,
  type Transaction,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import {
  attachFragmentMetadataToHtml,
  encodeEditorFragment,
  serializeClipboardSliceHtml,
} from './html-clipboard';
import { ensureDomRichModule, getDomRichModule } from './input-rich-registry';
import {
  ensureDomTableModule,
  getDomTableModule,
} from './input-table-registry';
import {
  FORM_CONTROL_TAGS,
  isOwnedBlockVoidContentNode,
} from './selection-writes';
import type {
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountEditorOptions,
} from './types';

const FORM_TAGS = FORM_CONTROL_TAGS;

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
const LEGACY_SLICE_MIME = 'application/x-plate-slice';
// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
const LEGACY_FRAGMENT_MIME = 'application/x-plate-fragment';

function isSafeClipboardValue(value: unknown, depth: number): boolean {
  if (depth > 64) return false;
  if (value == null) return true;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return true;
  if (t !== 'object') return false;
  if (Array.isArray(value)) {
    return value.every((item) => isSafeClipboardValue(item, depth + 1));
  }
  const obj = value as Record<string, unknown>;
  return Object.keys(obj).every(
    (k) => isSafeObjectKey(k) && isSafeClipboardValue(obj[k], depth + 1)
  );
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
  if (keys.some((k) => !isSafeObjectKey(k))) return false;
  if (Object.hasOwn(obj, 'text')) {
    return (
      typeof obj.text === 'string' &&
      keys.every((k) => k === 'text' || isSafeClipboardValue(obj[k], depth + 1))
    );
  }
  return (
    typeof obj.type === 'string' &&
    obj.type.length > 0 &&
    Array.isArray(obj.children) &&
    obj.children.length > 0 &&
    obj.children.every((c) => isValidClipboardNode(c, depth + 1)) &&
    keys.every(
      (k) =>
        k === 'type' ||
        k === 'children' ||
        isSafeClipboardValue(obj[k], depth + 1)
    )
  );
}

function decodeBuiltInClipboardSlicePayload(raw: string): {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: Readonly<Record<string, unknown>>;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
} | null {
  const isPlainObj = (v: unknown): v is Record<string, unknown> =>
    Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const normalize = (parsed: unknown) => {
    if (
      !isPlainObj(parsed) ||
      Object.keys(parsed).some((k) => !isSafeObjectKey(k))
    ) {
      return null;
    }
    const rec = isPlainObj(parsed.slice) ? parsed.slice : parsed;
    if (Object.keys(rec).some((k) => !isSafeObjectKey(k))) return null;
    const rawContent = Array.isArray(rec.content)
      ? rec.content
      : Array.isArray(rec.fragment)
        ? rec.fragment
        : null;
    if (
      !rawContent?.length ||
      rawContent.some((n) => !isValidClipboardNode(n, 0))
    ) {
      return null;
    }
    const open = (v: unknown) =>
      typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
    let roots: Readonly<Record<string, readonly Descendant[]>> | undefined;
    if (rec.roots !== undefined) {
      if (!isPlainObj(rec.roots)) return null;
      for (const [rk, rv] of Object.entries(rec.roots)) {
        if (
          !isSafeObjectKey(rk) ||
          !Array.isArray(rv) ||
          !rv.length ||
          rv.some((n) => !isValidClipboardNode(n, 0))
        ) {
          return null;
        }
      }
      roots = rec.roots as Readonly<Record<string, readonly Descendant[]>>;
    }
    let records: Readonly<Record<string, unknown>> | undefined;
    const { records: rawRecords } = rec;
    if (rawRecords !== undefined) {
      if (!isPlainObj(rawRecords) || !isSafeClipboardValue(rawRecords, 0)) {
        return null;
      }
      records = rawRecords;
    }
    return {
      content: rawContent as readonly Descendant[],
      openEnd: open(rec.openEnd),
      openStart: open(rec.openStart),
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
    return bytes
      ? (tryParse(bytes) ?? tryParse(decodeURIComponent(bytes)))
      : null;
  } catch {
    return null;
  }
}

function decodeBuiltInClipboardSlice(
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

function resolveEditorDomClipboards(
  editor: Editor,
  root: string | undefined
): readonly [DomClipboardApi | undefined, DomClipboardApi | undefined] {
  if (root !== undefined) return [undefined, undefined];
  const read = (target: Editor): DomClipboardApi | undefined =>
    (
      target as unknown as {
        readonly api?: {
          readonly dom?: { readonly clipboard?: DomClipboardApi };
        };
      }
    )?.api?.dom?.clipboard;
  const domClipboard = read(editor);
  let cur: Editor = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const next = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!next || next === cur) break;
    cur = next;
  }
  const rootDomClipboard = cur !== editor ? read(cur) : undefined;
  return [
    domClipboard,
    rootDomClipboard && rootDomClipboard !== domClipboard
      ? rootDomClipboard
      : undefined,
  ];
}

export function registerLazyDomClipboardViews(
  editor: Editor,
  root: string | undefined,
  editable: HTMLElement,
  isDestroyed: () => boolean,
  wake: () => void
): (() => void) | null {
  const [domClipboard, extraDomClipboard] = resolveEditorDomClipboards(
    editor,
    root
  );
  if (!domClipboard && !extraDomClipboard) return null;
  const reg = (cb: DomClipboardApi) => {
    const run = <T>(
      m: 'insertData' | 'readSlice' | 'writeSelection',
      dt: T,
      fb: ((arg: T) => unknown) | undefined,
      empty?: unknown
    ) => {
      if (!isDestroyed()) {
        wake();
        const fn = cb[m] as ((arg: T) => unknown) | undefined;
        if (typeof fn === 'function') return fn(dt);
      }
      return typeof fb === 'function' ? fb(dt) : empty;
    };
    return registerDomClipboardView(cb, {
      editable,
      getLastInteractedEditable: () => null,
      insertData: (dt, fb) => run('insertData', dt, fb),
      isDestroyed,
      readSlice: (dt, fb) =>
        run('readSlice', dt, fb, { kind: 'empty' as const }),
      token: Symbol('cb'),
      writeSelection: (dt, fb) => run('writeSelection', dt, fb),
    });
  };
  const u1 = domClipboard ? reg(domClipboard) : null;
  const u2 = extraDomClipboard ? reg(extraDomClipboard) : null;
  return () => {
    u1?.();
    u2?.();
  };
}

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
  readonly handleDocumentPaste: (rawEvent: Event) => void;
  readonly handlePaste: (rawEvent: Event, isFromEditable: boolean) => void;
  readonly isForeignClipboardTarget: (target: EventTarget | null) => boolean;
  readonly onCopy: (rawEvent: Event) => void;
  readonly onCut: (rawEvent: Event) => void;
  readonly onDocumentCopy: (rawEvent: Event) => void;
  readonly onDocumentCut: (rawEvent: Event) => void;
  readonly registerDomClipboardViews: () => (() => void) | null;
  readonly tryToggleTableMultiCellMark: (
    markKey: string,
    rawSel: Selection | null
  ) => boolean;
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
    commitCollapsedSelection,
    commitInsertText,
    comparePoints,
    deleteRangeTx,
    deleteSelectionInTx,
    deleteVoidPaths,
    doc,
    editable,
    editor,
    findEnclosingVoidPath,
    foreignSurfaces,
    getActiveSelection,
    getActiveTextPoint,
    getDomSel,
    getEditableActiveElement,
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
    isTableCellNode,
    isTableGridNode,
    isTextOnlyCellNode,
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
      return (
        getDomRichModule()?.isForeignWidgetClipboardTargetRich(
          ctx,
          target,
          surfaceEntry
        ) ?? true
      );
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

  const getTableClipboardCtx = () =>
    Object.assign(
      { collectReferencedRoots },
      ctx
    ) as unknown as import('./input-table-registry').TableClipboardCtx;

  const getRichClipboardCtx = () =>
    ctx as unknown as import('./input-rich-registry').RichClipboardCtx;

  const tryDecodePluginTransferFormats = (
    clipboardData: DataTransfer
  ): boolean => {
    const richMod = getDomRichModule();
    if (!richMod) return false;
    return richMod.tryDecodePluginTransferFormats(
      getRichClipboardCtx(),
      clipboardData
    );
  };

  const tryToggleTableMultiCellMark = (
    markKey: string,
    rawSel: Selection | null
  ): boolean => {
    const mod = getDomTableModule();
    if (!mod) {
      if (rawSel && (rawSel.kind === 'grid' || rawSel.kind === 'node')) {
        void ensureDomTableModule();
      }
      return false;
    }
    return mod.tryToggleTableMultiCellMark(
      getTableClipboardCtx(),
      markKey,
      rawSel
    );
  };

  const tryPasteTableRectangle = (slice: {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
  }): boolean => {
    const mod = getDomTableModule();
    if (!mod) {
      if (
        slice.content.length === 1 &&
        isElementNode(slice.content[0]) &&
        isTableGridNode(slice.content[0])
      ) {
        void ensureDomTableModule();
      }
      return false;
    }
    return mod.tryPasteTableRectangle(getTableClipboardCtx(), slice);
  };

  const serializeMinimalPlainText = (nodes: readonly Descendant[]): string =>
    nodes
      .map((n) =>
        isTextNode(n)
          ? n.text
          : n.children.some(
                (c) =>
                  isElementNode(c) && !isInlineTypeName(c.type, isSchemaInline)
              )
            ? serializeMinimalPlainText(n.children)
            : n.children
                .map((c) =>
                  isTextNode(c) ? c.text : serializeMinimalPlainText([c])
                )
                .join('')
      )
      .join('\n');

  const serializeCopyPlainText = (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
    activeRootName: string = root ?? 'main'
  ): string => {
    const rich = getDomRichModule();
    return rich
      ? rich.serializeCopyPlainText(ctx, nodes, allRoots, activeRootName)
      : serializeMinimalPlainText(nodes);
  };

  const collectReferencedRoots = (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ): Record<string, readonly Descendant[]> | undefined =>
    getDomRichModule()?.collectReferencedRootsRich(nodes, allRoots);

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
    const tableSlice = getDomTableModule()?.extractTableCopySlice(
      getTableClipboardCtx(),
      rawSel,
      targetRoot
    );
    if (tableSlice) return tableSlice;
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
      return (
        getDomRichModule()?.extractCollapsedVoidCopySliceRich(
          ctx,
          sel,
          targetRoot
        ) ?? null
      );
    }
    const rootChildren = editor.read.children(targetRoot);
    const [from, to] =
      comparePoints(sel.anchor, sel.focus) <= 0
        ? [sel.anchor, sel.focus]
        : [sel.focus, sel.anchor];
    const startTopIdx = from.path[0] ?? 0;
    const endTopIdx = to.path[0] ?? startTopIdx;
    if (targetRoot === root && endTopIdx > startTopIdx) {
      const covSlice = getDomRichModule()?.extractCoverageFilteredCopySlice(
        ctx,
        rootChildren,
        from,
        to,
        collectReferencedRoots
      );
      if (covSlice !== undefined) return covSlice;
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

  const enrichVoidNodesForClipboardDisplay = (node: Descendant): Descendant => {
    const richMod = getDomRichModule();
    return richMod
      ? richMod.enrichVoidNodesForClipboardDisplay(getRichClipboardCtx(), node)
      : node;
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

    getDomRichModule()?.encodePluginTransferFormats(
      editor,
      clipboardData,
      slicePayload
    );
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
  const registerDomClipboardViews = (): (() => void) | null => {
    const [domClipboard, extraDomClipboard] = resolveEditorDomClipboards(
      editor,
      root
    );
    if (!domClipboard && !extraDomClipboard) return null;
    const reg: DomClipboardViewRegistration = {
      editable,
      getLastInteractedEditable: ctx.getLastInteractedEditable,
      insertData: handleClipboardInsertData,
      isDestroyed: () => ctx.isDestroyed(),
      readSlice: handleClipboardReadSlice,
      token: Symbol('cb'),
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

    const rich = getDomRichModule();
    if (rich) {
      rich.commitMultilinePlainTextPasteRich(
        ctx,
        lines,
        activeSel,
        isRange,
        basePt
      );
      return;
    }
    runTx(
      (tx) => {
        let curPt = isRange
          ? deleteSelectionInTx(tx, activeSel, 'replace')
          : (basePt as Point);
        for (let i = 0; i < lines.length; i += 1) {
          if (i > 0) {
            const parentPath = curPt.path.slice(0, -1);
            tx.splitNode(curPt.path, curPt.offset, undefined, root);
            curPt = { offset: 0, path: [...nextSiblingPath(parentPath), 0] };
          }
          if (lines[i].length > 0) {
            tx.insertText(curPt.path, curPt.offset, lines[i], root);
            curPt = {
              offset: curPt.offset + lines[i].length,
              path: curPt.path,
            };
          }
        }
        commitCollapsedSelection(tx, curPt);
      },
      ORIGIN_PASTE,
      false
    );
  };

  const getUploadSubmitFn = () => {
    const mod = getDomRichModule();
    if (!mod) {
      if (editor.kit.pluginsByKey.has('upload')) void ensureDomRichModule();
      return null;
    }
    return mod.getUploadSubmitFn(editor);
  };

  const extractSingleUrlMatchingHtml = (
    html: string,
    text: string
  ): string | null => {
    const rich = getDomRichModule();
    if (rich) return rich.extractSingleUrlMatchingHtml(doc, html, text);
    const trimmed = text.trim();
    if (!trimmed || !/^https?:\/\/\S+$/i.test(trimmed)) return null;
    return !html || !/<[a-z!/]/i.test(html) ? trimmed : null;
  };

  const runDefaultPaste = (
    event: ClipboardEvent,
    html: string,
    text: string,
    alreadyPrevented: boolean
  ) => {
    const activeSelForPaste = getActiveSelection();
    const targetPtForPaste = activeSelForPaste
      ? activeSelForPaste.anchor
      : getActiveTextPoint();
    const builtInSlice = decodeBuiltInClipboardSlice(event.clipboardData, html);
    if (builtInSlice) {
      // native-override: paste built-in editor slice through model transaction instead of browser DOM paste
      if (!alreadyPrevented) event.preventDefault();
      if (tryPasteTableRectangle(builtInSlice)) {
        return;
      }
      const normRes = getDomRichModule()?.normalizeBuiltInPasteSliceRich(
        ctx,
        builtInSlice,
        targetPtForPaste,
        text,
        commitPlainTextPaste
      );
      if (normRes?.handled) return;
      const normalizedBuiltInSlice = normRes?.slice ?? builtInSlice;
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
        commitPlainTextPaste(text);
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

    if (
      getDomRichModule()?.tryPasteSingleUrl(
        ctx,
        event,
        html,
        text,
        alreadyPrevented,
        activeSelForPaste,
        targetPtForPaste
      )
    ) {
      return;
    }

    const supportsRichHtml = editorSupportsRichHtml();
    const isPlainHtmlPayload =
      getDomRichModule()?.isPlainHtmlPayload(
        doc,
        html,
        text,
        supportsRichHtml
      ) ??
      Boolean(
        text &&
        (html.length > 5 * 1024 * 1024 ||
          !supportsRichHtml ||
          !/<[a-z!/]/i.test(html))
      );

    if (html && !isPlainHtmlPayload && supportsRichHtml) {
      // native-override: parse and insert rich HTML clipboard payload through editor model pipeline
      if (!alreadyPrevented) event.preventDefault();
      const richNow = getDomRichModule();
      if (richNow) {
        richNow.handleRichHtmlPasteAsync(ctx, html, text, commitPlainTextPaste);
        return;
      }
      const boundSession = editor.getSession();
      const captured = {
        boundDocVersion: editor.read.docVersion(),
        boundEpoch: (boundSession as { readonly epoch: number }).epoch,
        boundSelection: getActiveSelection(),
        boundSession,
        fallbackPoint: getActiveTextPoint() ?? { offset: 0, path: [0, 0] },
      };
      void ensureDomRichModule().then((richMod) => {
        richMod?.handleRichHtmlPasteAsync(
          ctx,
          html,
          text,
          commitPlainTextPaste,
          captured
        );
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
    commitPlainTextPaste(text);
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
    const rich = getDomRichModule();
    if (
      rich &&
      isFromEditable &&
      event.isTrusted &&
      !ctx.isReadOnly() &&
      editor.read.selection()?.kind === 'text' &&
      domSelForPaste &&
      domSelForPaste.rangeCount > 0 &&
      domSelForPaste.anchorNode &&
      inEditable(domSelForPaste.anchorNode)
    ) {
      rich.deferTrustedPasteToBeforeInputRich(
        ctx,
        event,
        html,
        text,
        runDefaultPaste
      );
      return;
    }

    if (event.clipboardData && pluginRuntime && hasCmdMw('insertData')) {
      // native-override: delegate clipboard paste to plugin insertData command middleware instead of native paste
      event.preventDefault();
      const pasteEditor =
        getDomRichModule()?.createPasteTaggedEditor(editor, ORIGIN_PASTE) ??
        editor;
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

  return {
    collectReferencedRoots,
    decodeBuiltInClipboardSlice,
    decodeBuiltInClipboardSlicePayload,
    editorSupportsRichHtml,
    extractSingleUrlMatchingHtml,
    getUploadSubmitFn,
    handleDocumentPaste,
    handlePaste,
    isForeignClipboardTarget,
    registerDomClipboardViews,
    tryToggleTableMultiCellMark,
    extractCopySlice,
    onCopy,
    onCut,
    onDocumentCopy,
    onDocumentCut,
    writeCopyPayloadToClipboard,
    writeSliceToClipboardData,
  };
}
