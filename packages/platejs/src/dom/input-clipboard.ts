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
import { getTransferFormats } from '../core/editor-plugins';
import {
  CLIPBOARD_SLICE_MIME,
  CLIPBOARD_FRAGMENT_MIME,
  readFragmentData,
  reportTransferError,
  parseFragment,
  embeddedFragment,
} from '../core/transfer-formats';
import {
  attachFragmentMetadataToHtml,
  encodeEditorFragment,
  serializeClipboardSliceHtml,
} from './html-clipboard';
import {
  selectionRoot,
  nextSiblingPath,
  stripReviewMarks,
  orderedSelectionPoints,
  isCollapsedSelection,
  isInlineTypeName,
  isInsideNestedEditorRoot,
  isInteractiveExternalTarget,
} from './input-helpers';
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

function isClipboardRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Values come from JSON.parse. Node children count as one level, including their array.
function isSafeClipboardValue(
  value: unknown,
  depth: number,
  node = false
): boolean {
  if (depth > 64) return false;
  if (Array.isArray(value)) {
    return (
      !node && value.every((item) => isSafeClipboardValue(item, depth + 1))
    );
  }
  if (!isClipboardRecord(value)) return !node;
  const text = node && Object.hasOwn(value, 'text');
  if (
    node &&
    (text
      ? typeof value.text !== 'string'
      : typeof value.type !== 'string' ||
        !value.type ||
        !isClipboardContent(value.children, depth + 1))
  ) {
    return false;
  }
  return Object.keys(value).every(
    (key) =>
      isSafeObjectKey(key) &&
      ((node &&
        (text ? key === 'text' : key === 'type' || key === 'children')) ||
        isSafeClipboardValue(value[key], depth + 1))
  );
}

function isClipboardContent(
  value: unknown,
  depth = 0
): value is readonly Descendant[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((child) => isSafeClipboardValue(child, depth, true))
  );
}

function decodeBuiltInClipboardSlicePayload(raw: string): {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: Readonly<Record<string, unknown>>;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
} | null {
  const normalize = (parsed: unknown) => {
    if (
      !isClipboardRecord(parsed) ||
      !Object.keys(parsed).every(isSafeObjectKey)
    ) {
      return null;
    }
    const rec = isClipboardRecord(parsed.slice) ? parsed.slice : parsed;
    if (rec !== parsed && !Object.keys(rec).every(isSafeObjectKey)) return null;
    const content = Array.isArray(rec.content) ? rec.content : rec.fragment;
    if (!isClipboardContent(content)) return null;
    const open = (v: unknown) =>
      typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
    const { roots, records } = rec;
    if (
      roots !== undefined &&
      (!isClipboardRecord(roots) ||
        !Object.entries(roots).every(
          ([key, nodes]) => isSafeObjectKey(key) && isClipboardContent(nodes)
        ))
    ) {
      return null;
    }
    if (
      records !== undefined &&
      (!isClipboardRecord(records) || !isSafeClipboardValue(records, 0))
    ) {
      return null;
    }
    return {
      content,
      openEnd: open(rec.openEnd),
      openStart: open(rec.openStart),
      ...(records ? { records } : {}),
      ...(roots
        ? { roots: roots as Readonly<Record<string, readonly Descendant[]>> }
        : {}),
    };
  };
  return parseFragment(raw, normalize);
}

function decodeBuiltInClipboardSlice(
  clipboardData: Pick<DataTransfer, 'getData'> | null | undefined,
  html?: string
) {
  const data =
    typeof clipboardData?.getData === 'function' ? clipboardData : null;
  const raw = data && readFragmentData((type) => data.getData(type));
  const parsed = raw && decodeBuiltInClipboardSlicePayload(raw);
  if (parsed) return parsed;
  const effectiveHtml = html === undefined ? data?.getData('text/html') : html;
  const embedded = effectiveHtml && embeddedFragment(effectiveHtml);
  return embedded ? decodeBuiltInClipboardSlicePayload(embedded) : null;
}

type ClipboardData = {
  insertData: DataTransfer;
  readSlice: Pick<DataTransfer, 'getData'> | null;
  writeSelection: Pick<DataTransfer, 'setData'>;
};

type DomClipboardApi<K extends keyof ClipboardData = keyof ClipboardData> = {
  [P in K]?: (data?: ClipboardData[P]) => unknown;
};

type DomClipboardViewRegistration = {
  readonly editable: HTMLElement;
  readonly getLastInteractedEditable?: () => HTMLElement | null;
  readonly isDestroyed: () => boolean;
} & (ClipboardHandlers<keyof ClipboardData> | LazyClipboardView);

type LazyClipboardView = { readonly wake: () => void };

type ClipboardHandlers<K extends keyof ClipboardData> = {
  readonly [P in K]: (
    data: ClipboardData[P] | undefined,
    fallback: ((data?: ClipboardData[P]) => unknown) | undefined
  ) => unknown;
};

interface DomClipboardDispatcher {
  readonly entries: DomClipboardViewRegistration[];
  readonly restore: () => void;
}

const DOM_CLIPBOARD_DISPATCHERS = new WeakMap<
  DomClipboardApi,
  DomClipboardDispatcher
>();

function registerEditorDomClipboards(
  editor: Editor,
  root: string | undefined,
  view: DomClipboardViewRegistration
): (() => void) | null {
  if (root !== undefined) return null;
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
  if (!domClipboard && !rootDomClipboard) return null;
  const unregister =
    domClipboard && registerDomClipboardView(domClipboard, view);
  const unregisterRoot =
    rootDomClipboard && rootDomClipboard !== domClipboard
      ? registerDomClipboardView(rootDomClipboard, view)
      : null;
  return () => {
    unregister?.();
    unregisterRoot?.();
  };
}

export function registerLazyDomClipboardViews(
  editor: Editor,
  root: string | undefined,
  editable: HTMLElement,
  isDestroyed: () => boolean,
  wake: () => void
): (() => void) | null {
  return registerEditorDomClipboards(editor, root, {
    editable,
    isDestroyed,
    wake,
  });
}

function registerDomClipboardView(
  clipboard: DomClipboardApi,
  entry: DomClipboardViewRegistration
): () => void {
  let dispatcher = DOM_CLIPBOARD_DISPATCHERS.get(clipboard);
  if (!dispatcher) {
    const restore: Array<() => void> = [];
    const entries: DomClipboardViewRegistration[] = [];

    const pickActiveEntry = (): DomClipboardViewRegistration | null => {
      let connectedFallback: DomClipboardViewRegistration | null = null;
      let anyFallback: DomClipboardViewRegistration | null = null;
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const candidate = entries[i];
        if (candidate.isDestroyed()) continue;
        if (candidate.getLastInteractedEditable?.() === candidate.editable) {
          return candidate;
        }
        if (!connectedFallback && candidate.editable.isConnected) {
          connectedFallback = candidate;
        }
        if (!anyFallback) anyFallback = candidate;
      }
      return connectedFallback ?? anyFallback;
    };

    const install = <K extends keyof DomClipboardApi>(key: K) => {
      const api: DomClipboardApi<K> = clipboard;
      const original = api[key];
      if (key !== 'readSlice' && typeof original !== 'function') return;
      const wrapped = (data?: ClipboardData[K]) => {
        const active = pickActiveEntry();
        if (active && !('wake' in active)) {
          const handlers: ClipboardHandlers<K> = active;
          return handlers[key](data, original);
        }
        if (active && !active.isDestroyed()) {
          active.wake();
          const ready = api[key];
          if (typeof ready === 'function') return ready(data);
        }
        if (typeof original === 'function') return original(data);
        return key === 'readSlice' ? { kind: 'empty' } : undefined;
      };
      api[key] = wrapped;
      restore.push(() => {
        if (api[key] === wrapped) api[key] = original;
      });
    };
    dispatcher = {
      entries,
      restore: () => {
        for (const undo of restore) undo();
      },
    };
    DOM_CLIPBOARD_DISPATCHERS.set(clipboard, dispatcher);
    install('writeSelection');
    install('insertData');
    install('readSlice');
  }

  dispatcher.entries.push(entry);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const cur = DOM_CLIPBOARD_DISPATCHERS.get(clipboard);
    if (!cur) return;
    const idx = cur.entries.indexOf(entry);
    if (idx !== -1) cur.entries.splice(idx, 1);
    if (cur.entries.length === 0) {
      cur.restore();
      DOM_CLIPBOARD_DISPATCHERS.delete(clipboard);
    }
  };
}

/** Attaches keyboard, pointer, clipboard, and selection input listeners to an editable element. */

export interface InputClipboardContext {
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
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
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly editor: Editor;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingTablePath: (path: Path) => Path | null;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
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
  readonly isDestroyed: () => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isInsideNestedEditorRoot: (
    editable: HTMLElement,
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly isInsidePlainTextBlock: (path: Path) => boolean;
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
    deleteSelectionInTx,
    deleteVoidPaths,
    doc,
    editable,
    editor,
    foreignSurfaces,
    getActiveSelection,
    getActiveTextPoint,
    getDomSel,
    handledClipboardEvents,
    hasCmdMw,
    inEditable,
    isInsidePlainTextBlock,
    isPointOrSelectionReadOnly,
    pluginRuntime,
    root,
    runTx,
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
    return ctx.isForeign(target);
  };

  const canHandleDocumentClipboard = (
    rawEvent: Event,
    copy = false
  ): boolean => {
    if (rawEvent.defaultPrevented) return false;
    if (handledClipboardEvents.has(rawEvent)) return false;
    if (rawEvent.target instanceof Node && inEditable(rawEvent.target)) {
      return false;
    }
    const nsf = ctx.resolveNodeSelectionFocusTarget(
      ctx.getNodeSelectionFocus()
    );
    const isNsfTarget = Boolean(
      nsf &&
      rawEvent.target instanceof Node &&
      (rawEvent.target === nsf || nsf.contains(rawEvent.target))
    );
    if (!isNsfTarget && isInteractiveExternalTarget(rawEvent.target)) {
      return false;
    }
    const domSel = getDomSel();
    if (
      copy &&
      domSel?.anchorNode &&
      inEditable(domSel.anchorNode) &&
      !isForeignClipboardTarget(domSel.anchorNode)
    ) {
      return true;
    }
    const rawSel = editor.read.selection();
    const ownNonText =
      (rawSel?.kind === 'grid' || rawSel?.kind === 'node') &&
      selectionRoot(rawSel) === root;
    if (!copy && !ownNonText) return false;
    const activeEl = ctx.getEditableActiveElement();
    const isNsfFocused = Boolean(
      nsf && (activeEl === nsf || (activeEl !== null && nsf.contains(activeEl)))
    );
    if (copy && isNsfFocused && ownNonText) return true;
    if (
      (copy || (activeEl !== editable && !isNsfFocused)) &&
      ctx.getLastInteractedEditable() !== editable
    ) {
      return false;
    }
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

  const commitPasteSlice = (slice: unknown) => {
    editor.tx(
      () => {
        ctx.runCmdMw('replaceSlice', { slice }, (resolved) => {
          const rec = resolved as { readonly slice?: any } & Record<
            string,
            unknown
          >;
          const nextSlice = rec && 'slice' in rec ? rec.slice : slice;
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
  };

  const tryDecodePluginTransferFormats = (
    clipboardData: DataTransfer
  ): boolean => {
    for (const { format: fmt, context } of getTransferFormats(ctx.editor)) {
      if (!fmt.decode) continue;
      const mime = fmt.mimeType;
      let data = '';
      try {
        data = clipboardData.getData(mime);
      } catch {
        continue;
      }
      if (!data) continue;
      const diagnostics: unknown[] = [];
      const formatCtx = {
        ...context,
        data,
        state: ctx.editor.read,
        report: (diagnostic: unknown) => {
          diagnostics.push(diagnostic);
        },
        snapshot: clipboardData,
      };
      const canAccept = typeof fmt.accept === 'function';
      let decoded: unknown;
      try {
        if (canAccept && !fmt.accept(formatCtx)) continue;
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
        if (hasContent) {
          commitPasteSlice(normalizedSlice);
          ctx.syncSelectionToDOM();
        }
        ctx.getOnPasteResult()?.({ diagnostics, inserted: hasContent });
        return true;
      }
    }
    return false;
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
        ctx.isTableGridNode(slice.content[0])
      ) {
        void ensureDomTableModule();
      }
      return false;
    }
    return mod.tryPasteTableRectangle(getTableClipboardCtx(), slice);
  };

  const serializeMinimalPlainText = (node: Descendant): string => {
    if (isTextNode(node)) return node.text;
    const block = node.children.some(
      (child) =>
        isElementNode(child) &&
        !isInlineTypeName(child.type, ctx.isSchemaInline)
    );
    return node.children.map(serializeMinimalPlainText).join(block ? '\n' : '');
  };

  const collectReferencedRoots = (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ): Record<string, readonly Descendant[]> | undefined =>
    getDomRichModule()?.collectReferencedRootsRich(nodes, allRoots);

  const copySlice = (
    content: readonly Descendant[],
    openStart = 0,
    openEnd = 0
  ) => {
    if (!content.length) return null;
    const roots = collectReferencedRoots(content, editor.read.value().roots);
    return { content, openEnd, openStart, ...(roots ? { roots } : {}) };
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
    const rawSelRoot = selectionRoot(rawSel);
    const tableSlice = getDomTableModule()?.extractTableCopySlice(
      getTableClipboardCtx(),
      rawSel,
      targetRoot
    );
    if (tableSlice) return tableSlice;
    if (rawSelRoot !== targetRoot) return null;
    if (rawSel.kind === 'node') {
      const nodes: Descendant[] = [];
      for (const p of rawSel.paths) {
        const node = editor.read.node(p, targetRoot);
        if (node) nodes.push(stripReviewMarks(node));
      }
      return copySlice(nodes);
    }
    if (rawSel.kind !== 'text') return null;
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
    const [from, to] = orderedSelectionPoints(sel);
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
    return copySlice(
      slice.fragment.map(stripReviewMarks),
      slice.openStart,
      slice.openEnd
    );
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
    const inlineParagraph =
      displayContent.length === 1 &&
      slice.openStart >= 1 &&
      slice.openEnd >= 1 &&
      isElementNode(displayContent[0]) &&
      (displayContent[0].type === 'paragraph' ||
        displayContent[0].type === 'p') &&
      typeof displayContent[0].listType !== 'string' &&
      typeof displayContent[0].listStyleType !== 'string'
        ? displayContent[0]
        : null;
    const htmlBody = serializeClipboardSliceHtml(
      editor,
      inlineParagraph?.children ?? displayContent,
      inlineParagraph ? [0] : []
    );
    const markedHtml = attachFragmentMetadataToHtml(
      htmlBody,
      encoded,
      'x-editor-fragment',
      !!inlineParagraph
    );
    const allRoots = slice.roots ?? editor.read.value().roots;
    const rich = getDomRichModule();
    const plainText = (
      rich
        ? rich.serializeCopyPlainText(
            ctx,
            displayContent,
            allRoots,
            root ?? 'main'
          )
        : displayContent.map(serializeMinimalPlainText).join('\n')
    ).replaceAll('\uFEFF', '');
    try {
      clipboardData.setData('application/x-editor-fragment', encoded);
      clipboardData.setData(CLIPBOARD_SLICE_MIME, sliceJson);
      clipboardData.setData(CLIPBOARD_FRAGMENT_MIME, sliceJson);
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

  const handleCopy = (event: ClipboardEvent) => {
    if (writeCopyPayloadToClipboard(event.clipboardData)) {
      // native-override: editor wrote canonical fragment, HTML, and plain text clipboard representations
      event.preventDefault();
    }
  };

  const onEditableClipboard =
    (handler: (event: ClipboardEvent) => void) => (event: Event) => {
      if (event.defaultPrevented || isForeignClipboardTarget(event.target)) {
        return;
      }
      handledClipboardEvents.add(event);
      handler(event as ClipboardEvent);
    };

  const onDocumentClipboard =
    (handler: (event: ClipboardEvent, editable: false) => void, copy = false) =>
    (event: Event) => {
      if (canHandleDocumentClipboard(event, copy)) {
        handler(event as ClipboardEvent, false);
      }
    };

  const blockReadOnlyMutation = (event: ClipboardEvent) => {
    if (
      !ctx.isReadOnly() &&
      !isPointOrSelectionReadOnly(getActiveSelection(), getActiveTextPoint())
    ) {
      return false;
    }
    // native-override: prevent native paste or cut from mutating a read-only selection
    event.preventDefault();
    return true;
  };

  const handleCut = (event: ClipboardEvent) => {
    if (blockReadOnlyMutation(event)) return;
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
      const voidPath = ctx.findEnclosingVoidPath(sel.anchor.path);
      if (voidPath) {
        deleteVoidPaths([voidPath], false, 'clipboard:cut');
        syncSelectionToDOM();
      }
      return;
    }
    ctx.deleteRangeTx(sel, 'clipboard:cut');
    syncSelectionToDOM();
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
    const builtInSlice = decodeBuiltInClipboardSlice(dataTransfer, html);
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
    const baseSlice = extractCopySlice(selectionRoot(rawSel));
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
    const reg: DomClipboardViewRegistration = {
      editable,
      getLastInteractedEditable: ctx.getLastInteractedEditable,
      insertData: handleClipboardInsertData,
      isDestroyed: () => ctx.isDestroyed(),
      readSlice: handleClipboardReadSlice,
      writeSelection: handleClipboardWriteSelection,
    };
    return registerEditorDomClipboards(editor, root, reg);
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
    const targetBlockPath = ctx.resolveBlockPathForPoint(targetPt);
    const targetBlock = ctx.readNode(targetBlockPath);

    // Refuse multi-line plain text paste into a text-only table cell so grid structure stays intact.
    if (
      lines.length > 1 &&
      targetBlock &&
      isElementNode(targetBlock) &&
      ctx.isTableCellNode(targetBlock) &&
      ctx.isTextOnlyCellNode(targetBlock)
    ) {
      return;
    }

    const storedMarks = editor.read.marks();
    if (lines.length === 1) {
      if (ctx.runInputRules(targetPt, 'paste', normalized)) {
        ctx.maybeScrollForSoftKeyboard();
        return;
      }
      if (storedMarks !== null) {
        runTx(
          (tx) => {
            const pt = isRange
              ? deleteSelectionInTx(tx, activeSel, 'replace')
              : (basePt as Point);
            ctx.insertTextWithStoredMarks(tx, pt, normalized, storedMarks);
          },
          ORIGIN_PASTE,
          false
        );
      } else {
        ctx.commitInsertText(
          normalized,
          ORIGIN_PASTE,
          false,
          activeSel,
          basePt
        );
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
        ctx.commitCollapsedSelection(tx, curPt);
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
      commitPasteSlice(normalizedBuiltInSlice);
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
    if (!html && pastedFiles && pastedFiles.length > 0) {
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

    // native-override: keep the DOM unchanged for empty payloads and commit plain text through the model
    if (!alreadyPrevented) event.preventDefault();
    if (!text) return;
    commitPlainTextPaste(text);
    ctx.getOnPasteResult()?.({ diagnostics: [], inserted: true });
  };

  const handlePaste = (rawEvent: Event, isFromEditable: boolean) => {
    const event = rawEvent as ClipboardEvent;
    if (blockReadOnlyMutation(event)) return;
    const html = event.clipboardData?.getData('text/html') ?? '';
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!html && !text && !event.clipboardData) return;

    if (
      event.clipboardData &&
      editor.kit.pluginsByKey.has('upload') &&
      /<img\b[^>]*\bsrc\s*=\s*["']?(?:data:image\/|blob:)/i.test(html)
    ) {
      // native-override: upload drafts must replace local image URLs in the paste transaction
      event.preventDefault();
      editor.api.dom.clipboard.insertData(event.clipboardData);
      return;
    }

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
      !event.clipboardData?.getData(CLIPBOARD_SLICE_MIME) &&
      !event.clipboardData?.getData(CLIPBOARD_FRAGMENT_MIME) &&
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

  return {
    collectReferencedRoots,
    decodeBuiltInClipboardSlice,
    decodeBuiltInClipboardSlicePayload,
    editorSupportsRichHtml,
    getUploadSubmitFn,
    handleDocumentPaste: onDocumentClipboard(handlePaste),
    handlePaste,
    isForeignClipboardTarget,
    registerDomClipboardViews,
    tryToggleTableMultiCellMark,
    extractCopySlice,
    onCopy: onEditableClipboard(handleCopy),
    onCut: onEditableClipboard(handleCut),
    onDocumentCopy: onDocumentClipboard(handleCopy, true),
    onDocumentCut: onDocumentClipboard(handleCut),
    writeCopyPayloadToClipboard,
    writeSliceToClipboardData,
  };
}
