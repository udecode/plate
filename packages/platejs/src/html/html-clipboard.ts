import {
  ContentSlice,
  type Descendant,
  type Editor,
  extractSlice,
  isElementNode,
  isSafeObjectKey,
  type Point,
  type Selection,
  type TextSelection,
  childrenGet,
  insertClipboardData,
  marksGet,
  nodeGet,
  nodesRemove,
  pointsBefore,
  pointsStart,
  selectionGet,
  sliceDelete,
  sliceReplace,
  textDeleteAt,
  valueGet,
  nodesReplaceChildren,
} from '../core';
import { getSurfaceClipboard } from '../core/clipboard';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import {
  getTransferFormats,
  runEditorCommandHook,
} from '../core/editor-plugins';
import {
  CLIPBOARD_FRAGMENT_MIME,
  CLIPBOARD_SLICE_MIME,
  embeddedFragment,
  isPlainTextPaste,
  markPlainTextPaste,
  parseFragment,
  readFragmentData,
  reportTransferError,
} from '../core/transfer-formats';
import { dedupeNodeSelectionPaths } from '../core/tx-utils';
import {
  attachFragmentMetadataToHtml,
  encodeEditorFragment,
  isClipboardNode,
} from '../dom/html-clipboard';
import {
  isCollapsedSelection,
  isInsideNestedEditorRoot,
  isInteractiveExternalTarget,
  orderedSelectionPoints,
  selectionRoot,
  stripReviewMarks,
} from '../dom/input-helpers';
import type {
  InputClipboardContext,
  InputClipboardController,
} from '../dom/input/clipboard-types';
import { inputFeatures } from '../dom/input/features';
import { getDeco } from '../dom/input/points';
import { isOwnedBlockVoidContentNode } from '../dom/selection-writes';
import {
  collectIncludedCutRanges,
  collectReferencedRootsRich,
  commitMultilinePlainTextPasteRich,
  createPasteTaggedEditor,
  encodePluginTransferFormats,
  enrichVoidNodesForClipboardDisplay,
  extractCollapsedVoidCopySliceRich,
  extractCoverageFilteredCopySlice,
  handleRichHtmlPaste,
  hasFormControlAncestor,
  isBlockExcludedFromCopy,
  isForeignWidgetClipboardTargetRich,
  isPlainHtmlPayload,
  normalizeBuiltInPasteSliceRich,
  replaceClipboardSlice,
  serializeCopyPlainText,
  serializeRichNodesList,
} from './html-input';
import { isRecord } from './htmlMatcher.internal';

function isSafeClipboardValue(
  value: unknown,
  depth: number,
  node = false
): boolean {
  if (depth > 64) return false;
  if (Array.isArray(value)) {
    return !node && value.every((v) => isSafeClipboardValue(v, depth + 1));
  }
  if (!isRecord(value)) return !node;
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
    (k) =>
      isSafeObjectKey(k) &&
      ((node && (text ? k === 'text' : k === 'type' || k === 'children')) ||
        isSafeClipboardValue(value[k], depth + 1))
  );
}

const isClipboardContent = (
  value: unknown,
  depth = 0
): value is readonly Descendant[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((c) => isSafeClipboardValue(c, depth, true));

function decodeBuiltInClipboardSlicePayload(raw: string) {
  return parseFragment(raw, (parsed) => {
    if (!isRecord(parsed) || !Object.keys(parsed).every(isSafeObjectKey)) {
      return null;
    }
    const rec = isRecord(parsed.slice) ? parsed.slice : parsed;
    if (rec !== parsed && !Object.keys(rec).every(isSafeObjectKey)) return null;
    const content = Array.isArray(rec.content) ? rec.content : rec.fragment;
    if (!isClipboardContent(content)) return null;
    const open = (v: unknown) =>
      typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
    const { records, roots } = rec;
    if (
      (roots !== undefined &&
        (!isRecord(roots) ||
          !Object.entries(roots).every(
            ([k, nodes]) => isSafeObjectKey(k) && isClipboardContent(nodes)
          ))) ||
      (records !== undefined &&
        (!isRecord(records) || !isSafeClipboardValue(records, 0)))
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
  });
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
  const eff = html === undefined ? data?.getData('text/html') : html;
  const embedded = eff && embeddedFragment(eff);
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
type ClipboardHandlers<K extends keyof ClipboardData> = {
  readonly [P in K]: (
    data: ClipboardData[P] | undefined,
    fallback: ((data?: ClipboardData[P]) => unknown) | undefined
  ) => unknown;
};
type DomClipboardViewRegistration = Pick<
  InputClipboardContext,
  'editable' | 'getLastInteractedEditable' | 'isDestroyed'
> &
  ClipboardHandlers<keyof ClipboardData>;

const DOM_CLIPBOARD_DISPATCHERS = new WeakMap<
  DomClipboardApi,
  {
    readonly entries: DomClipboardViewRegistration[];
    readonly restore: () => void;
  }
>();

function registerDomClipboardView(
  clipboard: DomClipboardApi,
  entry: DomClipboardViewRegistration
): () => void {
  let d = DOM_CLIPBOARD_DISPATCHERS.get(clipboard);
  if (!d) {
    const restore: Array<() => void> = [];
    const entries: DomClipboardViewRegistration[] = [];
    const pickActive = () => {
      let connected: DomClipboardViewRegistration | null = null;
      let any: DomClipboardViewRegistration | null = null;
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const c = entries[i];
        if (c.isDestroyed()) continue;
        if (c.getLastInteractedEditable() === c.editable) return c;
        if (!connected && c.editable.isConnected) connected = c;
        any ??= c;
      }
      return connected ?? any;
    };
    const wrapKey = <K extends keyof ClipboardData>(key: K) => {
      const api: DomClipboardApi<K> = clipboard;
      const original = api[key];
      if (key !== 'readSlice' && typeof original !== 'function') return;
      const wrapped = (data?: ClipboardData[K]) => {
        const active = pickActive();
        if (active) {
          return (active as ClipboardHandlers<K>)[key](data, original);
        }
        return typeof original === 'function'
          ? original(data)
          : key === 'readSlice'
            ? { kind: 'empty' }
            : undefined;
      };
      api[key] = wrapped;
      restore.push(() => {
        if (api[key] === wrapped) api[key] = original;
      });
    };
    wrapKey('writeSelection');
    wrapKey('insertData');
    wrapKey('readSlice');
    d = { entries, restore: () => restore.forEach((fn) => fn()) };
    DOM_CLIPBOARD_DISPATCHERS.set(clipboard, d);
  }
  d.entries.push(entry);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const cur = DOM_CLIPBOARD_DISPATCHERS.get(clipboard);
    const idx = cur?.entries.indexOf(entry) ?? -1;
    if (cur && idx !== -1) cur.entries.splice(idx, 1);
    if (cur && !cur.entries.length) {
      cur.restore();
      DOM_CLIPBOARD_DISPATCHERS.delete(clipboard);
    }
  };
}

function registerEditorDomClipboards(
  editor: Editor,
  root: string | undefined,
  view: DomClipboardViewRegistration
): (() => void) | null {
  if (root !== undefined) return null;
  const read = (t: Editor) =>
    getSurfaceClipboard(t) as DomClipboardApi | undefined;
  const domCb = read(editor);
  let cur: Editor = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const next = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!next || next === cur) break;
    cur = next;
  }
  const rootCb = cur !== editor ? read(cur) : undefined;
  if (!domCb && !rootCb) return null;
  const u1 = domCb && registerDomClipboardView(domCb, view);
  const u2 =
    rootCb && rootCb !== domCb ? registerDomClipboardView(rootCb, view) : null;
  return () => {
    u1?.();
    u2?.();
  };
}

export function createInputClipboardController(
  ctx: InputClipboardContext
): InputClipboardController & { readonly onBeforePaste: () => void } {
  const {
    ORIGIN_PASTE,
    deleteSelectionInTx,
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
      isClipboardNode(doc, target) &&
      isOwnedBlockVoidContentNode(editable, target, foreignSurfaces)
    ) {
      return false;
    }
    const surface = foreignSurfaces.contains(target);
    if (surface) {
      return isForeignWidgetClipboardTargetRich(ctx, target, surface) ?? true;
    }
    if (isInsideNestedEditorRoot(editable, target)) return true;
    return (
      hasFormControlAncestor(doc, editable, target, 'foreign') ??
      ctx.isForeign(target)
    );
  };

  const canHandleDocumentClipboard = (
    rawEvent: Event,
    copy = false
  ): boolean => {
    const t = rawEvent.target;
    if (
      rawEvent.defaultPrevented ||
      handledClipboardEvents.has(rawEvent) ||
      (isClipboardNode(doc, t) && inEditable(t))
    ) {
      return false;
    }
    const nsf = ctx.resolveNodeSelectionFocusTarget(
      ctx.getNodeSelectionFocus()
    );
    const inNsf = (n: EventTarget | null) =>
      Boolean(nsf && isClipboardNode(doc, n) && (n === nsf || nsf.contains(n)));
    if (!inNsf(t) && isInteractiveExternalTarget(t)) return false;
    const domSel = getDomSel();
    if (
      copy &&
      domSel?.anchorNode &&
      inEditable(domSel.anchorNode) &&
      !isForeignClipboardTarget(domSel.anchorNode)
    ) {
      return true;
    }
    const rawSel = selectionGet(editor);
    const ownNonText =
      (rawSel?.kind === 'grid' || rawSel?.kind === 'node') &&
      selectionRoot(rawSel) === root;
    if (!copy && !ownNonText) return false;
    const activeEl = ctx.getEditableActiveElement();
    const nsfFocused = inNsf(activeEl);
    if (copy && nsfFocused && ownNonText) return true;
    if (
      (copy || (activeEl !== editable && !nsfFocused)) &&
      ctx.getLastInteractedEditable() !== editable
    ) {
      return false;
    }
    const anchor = domSel?.anchorNode;
    const anchorEl =
      doc.defaultView && anchor instanceof doc.defaultView.Element
        ? anchor
        : anchor?.parentElement;
    const otherEditor = anchorEl?.closest?.('[data-editor="true"]');
    return !otherEditor || otherEditor === editable;
  };

  const tableCtx = () => ({
    ...ctx,
    collectReferencedRoots: collectReferencedRootsRich,
  });

  const tryDecodePluginTransferFormats = (
    clipboardData: DataTransfer
  ): boolean => {
    for (const { context, format: fmt } of getTransferFormats(editor)) {
      if (!fmt.decode) continue;
      let data = '';
      try {
        data = clipboardData.getData(fmt.mimeType);
      } catch {
        continue;
      }
      if (!data) continue;
      const diagnostics: unknown[] = [];
      const formatCtx = {
        ...context,
        data,
        report: (diagnostic: unknown) => diagnostics.push(diagnostic),
        snapshot: clipboardData,
        state: editor.read,
      };
      let decoded: unknown;
      try {
        if (typeof fmt.accept === 'function' && !fmt.accept(formatCtx)) {
          continue;
        }
        decoded = fmt.decode(formatCtx);
      } catch (error) {
        reportTransferError(error);
        continue;
      }
      if (decoded && typeof decoded === 'object') {
        const normalized =
          typeof (decoded as { toJSON?: () => unknown }).toJSON === 'function'
            ? (decoded as { toJSON: () => unknown }).toJSON()
            : decoded;
        const content = (normalized as { content?: readonly unknown[] })
          ?.content;
        const inserted = Array.isArray(content) && content.length > 0;
        if (inserted) {
          replaceClipboardSlice(ctx, normalized);
          syncSelectionToDOM();
        }
        ctx.getOnPasteResult()?.({ diagnostics, inserted });
        return true;
      }
    }
    return false;
  };

  const copySlice = (
    content: readonly Descendant[],
    openStart = 0,
    openEnd = 0
  ) => {
    if (!content.length) return null;
    const roots = collectReferencedRootsRich(content, valueGet(editor).roots);
    return { content, openEnd, openStart, ...(roots ? { roots } : {}) };
  };

  const extractCopySlice = (targetRoot: string | undefined = root) => {
    const rawSel = selectionGet(editor);
    if (!rawSel) return null;
    const tableSlice = inputFeatures(editor).table?.extractTableCopySlice(
      tableCtx(),
      rawSel,
      targetRoot
    );
    if (tableSlice) return tableSlice;
    if (selectionRoot(rawSel) !== targetRoot) return null;
    if (rawSel.kind === 'node') {
      return copySlice(
        dedupeNodeSelectionPaths(rawSel.paths)
          .filter(
            (p) =>
              !(
                targetRoot === root &&
                p.length === 1 &&
                isBlockExcludedFromCopy(ctx, p[0])
              )
          )
          .flatMap((p) => {
            const n = nodeGet(editor, p, targetRoot);
            return n ? [stripReviewMarks(n)] : [];
          })
      );
    }
    if (rawSel.kind !== 'text') return null;
    const rawTextSel = targetRoot === root ? getActiveSelection() : rawSel;
    if (!rawTextSel) return null;
    if (isCollapsedSelection(rawTextSel)) {
      return (
        extractCollapsedVoidCopySliceRich(ctx, rawTextSel, targetRoot) ?? null
      );
    }
    const rootChildren = childrenGet(editor, targetRoot);
    const sel =
      targetRoot === root
        ? (getDeco()?.del(
            (i) => ctx.slotView.getBlockElement(i),
            (i) => rootChildren[i] ?? null,
            rawTextSel,
            true,
            false
          ) ?? rawTextSel)
        : rawTextSel;
    const [from, to] = orderedSelectionPoints(sel);
    if (targetRoot === root && (to.path[0] ?? 0) >= (from.path[0] ?? 0)) {
      const cov = extractCoverageFilteredCopySlice(
        ctx,
        rootChildren,
        from,
        to,
        collectReferencedRootsRich
      );
      if (cov !== undefined) return cov;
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

  const writeSliceToClipboardData = (
    clipboardData: Pick<DataTransfer, 'setData'> | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ): boolean => {
    if (typeof clipboardData?.setData !== 'function' || !slice.content.length) {
      return false;
    }
    const slicePayload = {
      content: slice.content,
      openEnd: slice.openEnd,
      openStart: slice.openStart,
      ...(slice.roots ? { roots: slice.roots } : {}),
    };
    const encoded = encodeEditorFragment({ slice: slicePayload, version: 1 });
    const sliceJson = JSON.stringify(slicePayload);
    const display = slice.content.map((n) =>
      enrichVoidNodesForClipboardDisplay(ctx, n)
    );
    const first = display[0];
    const inlinePara =
      display.length === 1 &&
      slice.openStart >= 1 &&
      slice.openEnd >= 1 &&
      isElementNode(first) &&
      (first.type === 'paragraph' || first.type === 'p') &&
      typeof first.listType !== 'string' &&
      typeof first.listStyleType !== 'string'
        ? first
        : null;
    try {
      clipboardData.setData('application/x-editor-fragment', encoded);
      clipboardData.setData(CLIPBOARD_SLICE_MIME, sliceJson);
      clipboardData.setData(CLIPBOARD_FRAGMENT_MIME, sliceJson);
    } catch {
      // Ignore environments disallowing custom MIME types
    }
    clipboardData.setData(
      'text/html',
      attachFragmentMetadataToHtml(
        serializeRichNodesList(
          editor,
          inlinePara?.children ?? display,
          inlinePara ? [0] : []
        ),
        encoded,
        'x-editor-fragment',
        !!inlinePara
      )
    );
    clipboardData.setData(
      'text/plain',
      serializeCopyPlainText(
        ctx,
        display,
        slice.roots ?? valueGet(editor).roots,
        root ?? 'main'
      ).replaceAll('\uFEFF', '')
    );
    encodePluginTransferFormats(editor, clipboardData, slicePayload);
    return true;
  };

  const writeCopyPayloadToClipboard = (clipboardData: DataTransfer | null) => {
    const slice = clipboardData ? extractCopySlice() : null;
    return Boolean(
      slice?.content.length && writeSliceToClipboardData(clipboardData, slice)
    );
  };

  const getIncludedCutRanges = (
    sel: ReturnType<typeof selectionGet> | undefined = getActiveSelection()
  ) => {
    if (!sel || sel.kind !== 'text' || isCollapsedSelection(sel)) return null;
    const [from, to] = orderedSelectionPoints(sel);
    return collectIncludedCutRanges(ctx, childrenGet(editor, root), from, to);
  };

  const handleCopy = (event: ClipboardEvent) => {
    const ranges = getIncludedCutRanges();
    if (
      writeCopyPayloadToClipboard(event.clipboardData) ||
      (ranges !== null && !ranges.length)
    ) {
      // native-override: editor wrote canonical fragment, HTML, and plain text clipboard payloads
      event.preventDefault();
    }
  };

  const onEditable = (fn: (e: ClipboardEvent) => void) => (e: Event) => {
    if (e.defaultPrevented || isForeignClipboardTarget(e.target)) return;
    handledClipboardEvents.add(e);
    fn(e as ClipboardEvent);
  };

  const onDocument =
    (fn: (e: ClipboardEvent) => void, copy = false) =>
    (e: Event) => {
      if (canHandleDocumentClipboard(e, copy)) fn(e as ClipboardEvent);
    };

  const blockReadOnly = (event: ClipboardEvent) => {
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
    if (blockReadOnly(event)) return;
    const rawSel = selectionGet(editor);
    const baseSel = rawSel?.kind === 'node' ? rawSel : getActiveSelection();
    const sel =
      baseSel?.kind === 'text' && !isCollapsedSelection(baseSel)
        ? (getDeco()?.del(
            (i) => ctx.slotView.getBlockElement(i),
            (i) => childrenGet(editor, root)[i] ?? null,
            baseSel,
            true,
            false
          ) ?? baseSel)
        : baseSel;
    const keptNodePaths =
      sel?.kind === 'node'
        ? dedupeNodeSelectionPaths(sel.paths).filter(
            (p) => !(p.length === 1 && isBlockExcludedFromCopy(ctx, p[0]))
          )
        : null;
    if (keptNodePaths !== null && !keptNodePaths.length) {
      // native-override: entirely excluded node selection leaves excluded content untouched
      event.preventDefault();
      return;
    }
    const includedRanges = getIncludedCutRanges(sel);
    if (includedRanges !== null && !includedRanges.length) {
      // native-override: entirely excluded selection leaves excluded content untouched and prevents fallback cut
      event.preventDefault();
      return;
    }
    if (!writeCopyPayloadToClipboard(event.clipboardData)) return;
    // native-override: editor wrote canonical cut clipboard payload and owns model deletion transaction
    event.preventDefault();
    if (!sel) return;
    if (keptNodePaths !== null) {
      runTx((tx) => {
        const first = keptNodePaths[0];
        const before = first ? pointsBefore(tx, first, root) : null;
        nodesRemove(tx, {
          at: {
            ...sel,
            paths: keptNodePaths,
          },
          root,
        });
        const caret = before ?? (first ? pointsStart(tx, first, root) : null);
        if (caret) ctx.commitCollapsedSelection(tx, caret);
      }, 'clipboard:cut');
      syncSelectionToDOM();
      return;
    }
    if (includedRanges !== null) {
      runTx((tx) => {
        for (let i = includedRanges.length - 1; i >= 0; i -= 1) {
          const [a, b] = includedRanges[i];
          sliceDelete(tx, {
            at: {
              anchor: a,
              focus: b,
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            },
          });
        }
      }, 'clipboard:cut');
      syncSelectionToDOM();
      return;
    }
    runTx((tx) => {
      if (sel.kind === 'text' && !isCollapsedSelection(sel)) {
        const [from, to] = orderedSelectionPoints(sel);
        const parent = from.path.slice(0, -1);
        const node = nodeGet(editor, parent, root);
        if (
          node &&
          isElementNode(node) &&
          editor.kit.schema.isInline(node) &&
          !from.offset &&
          to.offset === ctx.findLastLeafPoint(node, parent).offset &&
          from.path.every((part, i) => part === to.path[i]) &&
          node.children.length === 1
        ) {
          const before = pointsBefore(tx, parent, root);
          nodesRemove(tx, { at: parent, root });
          if (before) ctx.commitCollapsedSelection(tx, before);
        } else if (
          from.path[0] !== to.path[0] &&
          !from.offset &&
          from.path.slice(1).every((i) => !i) &&
          to.path.length === 2 &&
          !to.path[1] &&
          to.offset &&
          !editor.kit.schema.rootConstraint?.prefix.length
        ) {
          textDeleteAt(tx, { offset: 0, path: to.path }, to.offset, root);
          nodesReplaceChildren(tx, [], {
            at: [],
            count: to.path[0] - from.path[0],
            index: from.path[0],
            root,
          });
          ctx.commitCollapsedSelection(tx, {
            offset: 0,
            path: [from.path[0], 0],
          });
        } else {
          sliceDelete(tx, { at: sel });
        }
        return;
      }
      const path =
        sel.kind === 'node'
          ? dedupeNodeSelectionPaths(sel.paths)[0]
          : ctx.findEnclosingVoidPath(sel.anchor.path);
      if (!path) return;
      const before = pointsBefore(tx, path, root);
      nodesRemove(tx, { at: sel.kind === 'node' ? sel : path, root });
      const caret = before ?? pointsStart(tx, path, root);
      if (caret) ctx.commitCollapsedSelection(tx, caret);
    }, 'clipboard:cut');
    syncSelectionToDOM();
  };

  const registerDomClipboardViews = () =>
    registerEditorDomClipboards(editor, root, {
      editable,
      getLastInteractedEditable: ctx.getLastInteractedEditable,
      insertData: (dt, fallback) => {
        if (
          !ctx.isDestroyed() &&
          typeof dt?.getData === 'function' &&
          !isPlainTextPaste(dt)
        ) {
          const builtIn = decodeBuiltInClipboardSlice(
            dt,
            dt.getData('text/html') ?? ''
          );
          if (builtIn) {
            if (
              inputFeatures(editor).table?.tryPasteTableRectangle(
                tableCtx(),
                builtIn
              )
            ) {
              return true;
            }
            editor.tx(
              (tx) => {
                sliceReplace(tx, builtIn);
              },
              { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
            );
            return true;
          }
          if (
            !editor.kit.inputRules.some((r) => r.target === 'insertData') &&
            tryDecodePluginTransferFormats(dt)
          ) {
            return true;
          }
        }
        return fallback?.(dt);
      },
      isDestroyed: () => ctx.isDestroyed(),
      readSlice: (dt, fallback) => {
        if (ctx.isDestroyed() || typeof dt?.getData !== 'function') {
          return typeof fallback === 'function'
            ? fallback(dt)
            : { kind: 'empty' as const };
        }
        const html = dt.getData('text/html') ?? '';
        const builtIn = decodeBuiltInClipboardSlice(dt, html);
        if (builtIn) return { kind: 'slice' as const, slice: builtIn };
        if (html) return { html, kind: 'html' as const };
        const markdown = dt.getData('text/markdown');
        if (markdown) return { kind: 'markdown' as const, markdown };
        const text = dt.getData('text/plain');
        return text
          ? { kind: 'text' as const, text }
          : { kind: 'empty' as const };
      },
      writeSelection: (dt, fallback) => {
        if (ctx.isDestroyed()) return fallback?.(dt);
        const rawSel = selectionGet(editor);
        const base = extractCopySlice(selectionRoot(rawSel));
        if (!base?.content.length && !pluginRuntime) return fallback?.(dt);
        const fb = base ?? ContentSlice.closed([]);
        const exported = pluginRuntime
          ? pluginRuntime.runWithReadMiddleware(
              'slice.export',
              { selection: rawSel },
              () => fb,
              editor
            )
          : fb;
        const resolved =
          exported &&
          typeof exported === 'object' &&
          Array.isArray((exported as { content?: unknown }).content)
            ? exported
            : fb;
        if (!resolved.content.length) return fallback?.(dt);
        writeSliceToClipboardData(dt, resolved);
        return exported;
      },
    });

  const editorSupportsRichHtml = (): boolean =>
    editor.kit.schema.nodes.size > 0 ||
    editor.kit.domLeafSpecs.length > 0 ||
    editor.kit.pluginsOrdered.some((e) => {
      const s = e.handle.spec.schema as
        | { elements?: unknown; properties?: unknown }
        | undefined;
      return Boolean(s?.elements || s?.properties);
    });

  const commitPlainTextPaste = (
    rawText: string,
    overrideSel?: TextSelection | null,
    overridePt?: Point | null,
    skipInputRules = false
  ) => {
    const normalized = rawText.replace(/\r\n?/g, '\n');
    if (!normalized) return;
    const activeSel =
      overrideSel !== undefined ? overrideSel : getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
    const basePt =
      overrideSel !== undefined
        ? (overrideSel?.anchor ?? overridePt ?? getActiveTextPoint())
        : getActiveTextPoint();
    if (!isRange && !basePt) return;

    const lines = normalized.split('\n');
    const targetPt = isRange ? activeSel.anchor : (basePt as Point);
    const targetBlock = ctx.readNode(ctx.resolveBlockPathForPoint(targetPt));
    if (
      lines.length > 1 &&
      targetBlock &&
      isElementNode(targetBlock) &&
      ctx.isTableCellNode(targetBlock) &&
      ctx.isTextOnlyCellNode(targetBlock)
    ) {
      return;
    }
    if (lines.length > 1) {
      commitMultilinePlainTextPasteRich(ctx, lines, activeSel, isRange, basePt);
      return;
    }
    if (!skipInputRules && ctx.runInputRules(targetPt, 'paste', normalized)) {
      ctx.maybeScrollForSoftKeyboard();
      return;
    }
    const storedMarks = marksGet(editor);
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
      ctx.commitInsertText(normalized, ORIGIN_PASTE, false, activeSel, basePt);
    }
  };

  const getUploadSubmitFn = () =>
    inputFeatures(editor).getUploadSubmitFn?.(editor) ?? null;

  const runDefaultPaste = (
    event: ClipboardEvent,
    data: DataTransfer,
    html: string,
    text: string,
    alreadyPrevented: boolean
  ) => {
    const prevent = () => {
      // native-override: editor handles clipboard paste through its model pipeline instead of native DOM paste
      if (!alreadyPrevented) event.preventDefault();
    };
    if (isPlainTextPaste(data)) {
      prevent();
      if (!text) return;
      commitPlainTextPaste(text, undefined, undefined, true);
      ctx.getOnPasteResult()?.({ diagnostics: [], inserted: true });
      return;
    }
    const activeSel = getActiveSelection();
    const targetPt = activeSel ? activeSel.anchor : getActiveTextPoint();
    const builtIn = decodeBuiltInClipboardSlice(data, html);
    if (builtIn) {
      prevent();
      if (
        inputFeatures(editor).table?.tryPasteTableRectangle(tableCtx(), builtIn)
      ) {
        return;
      }
      const norm = normalizeBuiltInPasteSliceRich(
        ctx,
        builtIn,
        targetPt,
        text,
        commitPlainTextPaste
      );
      if (!norm?.handled) replaceClipboardSlice(ctx, norm?.slice ?? builtIn);
      return;
    }
    if (text) {
      const focusPt = activeSel ? activeSel.focus : targetPt;
      if (
        targetPt &&
        focusPt &&
        isInsidePlainTextBlock(targetPt.path) &&
        isInsidePlainTextBlock(focusPt.path)
      ) {
        prevent();
        commitPlainTextPaste(text);
        return;
      }
    }
    if (tryDecodePluginTransferFormats(data)) {
      prevent();
      return;
    }
    if (!html && data.files?.length) {
      const submit = getUploadSubmitFn();
      if (submit) {
        prevent();
        submit(data.files, { replaceEmpty: true });
        return;
      }
    }
    if (!html && !text) return;
    if (
      inputFeatures(editor).tryPasteSingleUrl?.(
        ctx,
        event,
        html,
        text,
        alreadyPrevented,
        activeSel,
        targetPt
      )
    ) {
      return;
    }
    const supportsRich = editorSupportsRichHtml();
    if (
      html &&
      supportsRich &&
      !isPlainHtmlPayload(doc, html, text, supportsRich)
    ) {
      prevent();
      handleRichHtmlPaste(ctx, html, text, commitPlainTextPaste);
      return;
    }
    prevent();
    if (!text) return;
    commitPlainTextPaste(text);
    ctx.getOnPasteResult()?.({ diagnostics: [], inserted: true });
  };

  const dispatchPaste = (
    event: ClipboardEvent,
    data: DataTransfer,
    native: boolean
  ) => {
    const html = data.getData('text/html') ?? '';
    const text = data.getData('text/plain') ?? '';
    if (
      !isPlainTextPaste(data) &&
      ((editor.kit.inputRules.some((r) => r.target === 'insertData') &&
        inputFeatures(editor).extractSingleUrlMatchingHtml?.(doc, html, text) &&
        !readFragmentData((t) => data.getData(t))) ||
        (editor.kit.pluginsByKey.has('upload') &&
          /<img\b[^>]*\bsrc\s*=\s*["']?(?:data:image\/|blob:)/i.test(html)))
    ) {
      // native-override: run transfer rules and local image uploads in the paste transaction
      if (!native) event.preventDefault();
      insertClipboardData(editor, data);
      return;
    }
    if (hasCmdMw('insertData')) {
      // native-override: delegate clipboard paste to plugin/extension insertData command hook instead of native paste
      if (!native) event.preventDefault();
      const pasteEd = createPasteTaggedEditor(editor, ORIGIN_PASTE) ?? editor;
      runEditorCommandHook(
        editor,
        pluginRuntime,
        'insertData',
        data,
        (resolved) => {
          const nextData = resolved as DataTransfer;
          const nextHtml =
            nextData === data ? html : (nextData.getData?.('text/html') ?? '');
          const nextText =
            nextData === data ? text : (nextData.getData?.('text/plain') ?? '');
          runDefaultPaste(event, nextData, nextHtml, nextText, true);
          return true;
        },
        pasteEd,
        {
          merge: false,
          origin: ORIGIN_PASTE,
          tags: ['semantic-command', 'paste'],
        }
      );
      return;
    }
    runDefaultPaste(event, data, html, text, native);
  };

  let pendingPaste: (() => void) | undefined;
  const handlePaste = (event: ClipboardEvent) => {
    if (blockReadOnly(event)) return;
    const data = event.clipboardData;
    if (!data) return;
    const plainOnly = ctx.takePlainPasteShortcut() || isPlainTextPaste(data);
    if (plainOnly) markPlainTextPaste(data);
    const anchor = getDomSel()?.anchorNode;
    if (
      !event.isTrusted ||
      event.currentTarget !== editable ||
      selectionGet(editor)?.kind !== 'text' ||
      !anchor ||
      !inEditable(anchor) ||
      !doc.defaultView?.InputEvent?.prototype.getTargetRanges ||
      !doc.defaultView.DataTransfer
    ) {
      dispatchPaste(event, data, false);
      return;
    }
    const snapshot = new doc.defaultView.DataTransfer();
    if (plainOnly) markPlainTextPaste(snapshot);
    for (const type of data.types) {
      if (type !== 'Files') snapshot.setData(type, data.getData(type));
    }
    for (const file of data.files) snapshot.items.add(file);
    const session = editor.getSession();
    const { epoch } = session;
    const commit = () => {
      if (pendingPaste !== commit) return;
      pendingPaste = undefined;
      if (
        !event.defaultPrevented &&
        !ctx.isDestroyed() &&
        ctx.isSessionBound(session, epoch) &&
        !blockReadOnly(event)
      ) {
        dispatchPaste(event, snapshot, true);
      }
    };
    pendingPaste = commit;
    setTimeout(commit, 0);
  };

  return {
    collectReferencedRoots: collectReferencedRootsRich,
    decodeBuiltInClipboardSlice,
    decodeBuiltInClipboardSlicePayload,
    editorSupportsRichHtml,
    extractCopySlice,
    getUploadSubmitFn,
    handleDocumentPaste: onDocument(handlePaste),
    isForeignClipboardTarget,
    onBeforePaste: () => pendingPaste?.(),
    onCopy: onEditable(handleCopy),
    onCut: onEditable(handleCut),
    onDocumentCopy: onDocument(handleCopy, true),
    onDocumentCut: onDocument(handleCut),
    onPaste: onEditable(handlePaste),
    registerDomClipboardViews,
    tryToggleTableMultiCellMark: (markKey: string, rawSel: Selection | null) =>
      inputFeatures(editor).table?.tryToggleTableMultiCellMark(
        tableCtx(),
        markKey,
        rawSel
      ) ?? false,
    writeCopyPayloadToClipboard,
    writeSliceToClipboardData,
  };
}
