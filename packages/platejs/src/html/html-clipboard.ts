import {
  type Editor,
  facet,
  inputRuleFacet,
  runReadHooks,
  selectionGet,
  sliceExportFacet,
  sliceReplace,
} from '../core';
import { getSurfaceClipboard } from '../core/clipboard';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { isPlainTextPaste } from '../core/transfer-formats';
import { selectionRoot } from '../dom/input-helpers';
import type {
  InputClipboardContext,
  InputClipboardController,
} from '../dom/input/clipboard-types';
import { inputFeatures } from '../dom/input/features';
import {
  collectReferencedRoots,
  decodeBuiltInClipboardSlice,
  decodeBuiltInClipboardSlicePayload,
  type DomClipboardApi,
  type DomClipboardViewReg,
  registerDomClipboardView,
} from './html-clipboard-codec.internal';
import { createClipboardCopyCutHandlers } from './html-clipboard-copy.internal';
import { createClipboardPasteHandlers } from './html-clipboard-paste.internal';

export function createInputClipboardController(
  ctx: InputClipboardContext
): InputClipboardController & { readonly onBeforePaste: () => void } {
  const { ORIGIN_PASTE, editable, editor, handledClipboardEvents, root } = ctx;
  const tableCtx = () => ({ ...ctx, collectReferencedRoots });

  const copyCut = createClipboardCopyCutHandlers(ctx, tableCtx);
  const paste = createClipboardPasteHandlers(ctx, {
    blockReadOnly: copyCut.blockReadOnly,
    expandDeco: copyCut.expandDeco,
    tableCtx,
  });

  const onEditable = (fn: (e: ClipboardEvent) => void) => (e: Event) => {
    if (e.defaultPrevented || copyCut.isForeignClipboardTarget(e.target)) {
      return;
    }
    handledClipboardEvents.add(e);
    fn(e as ClipboardEvent);
  };
  const onDocument =
    (fn: (e: ClipboardEvent) => void, copy = false) =>
    (e: Event) => {
      if (copyCut.canHandleDocumentClipboard(e, copy)) {
        fn(e as ClipboardEvent);
      }
    };

  const registerDomClipboardViews = () => {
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
    const view: DomClipboardViewReg = {
      editable,
      getLastInteractedEditable: ctx.getLastInteractedEditable,
      insertData: (dt, fb) => {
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
            !facet(editor, inputRuleFacet).some(
              (r) => r.target === 'insertData'
            ) &&
            paste.tryDecodePluginTransferFormats(dt)
          ) {
            return true;
          }
        }
        return fb?.(dt);
      },
      isDestroyed: () => ctx.isDestroyed(),
      readSlice: (dt, fb) => {
        if (ctx.isDestroyed() || typeof dt?.getData !== 'function') {
          return typeof fb === 'function' ? fb(dt) : { kind: 'empty' as const };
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
      writeSelection: (dt, fb) => {
        if (ctx.isDestroyed()) return fb?.(dt);
        const rawSel = selectionGet(editor);
        const base = copyCut.extractCopySlice(selectionRoot(rawSel));
        const exportHooks = facet(editor, sliceExportFacet);
        if (!base?.content.length && !exportHooks.length) return fb?.(dt);
        const fallback = base ?? { content: [], openEnd: 0, openStart: 0 };
        const exported = exportHooks.length
          ? runReadHooks(
              exportHooks,
              editor,
              { selection: rawSel },
              () => fallback
            )
          : fallback;
        const resolved =
          exported &&
          typeof exported === 'object' &&
          Array.isArray((exported as { content?: unknown }).content)
            ? exported
            : fallback;
        if (!resolved.content.length) return fb?.(dt);
        copyCut.writeSliceToClipboardData(dt, resolved);
        return exported;
      },
    };
    const u1 = domCb && registerDomClipboardView(domCb, view);
    const u2 =
      rootCb && rootCb !== domCb
        ? registerDomClipboardView(rootCb, view)
        : null;
    return () => {
      u1?.();
      u2?.();
    };
  };

  return {
    collectReferencedRoots,
    decodeBuiltInClipboardSlice,
    decodeBuiltInClipboardSlicePayload,
    editorSupportsRichHtml: paste.editorSupportsRichHtml,
    extractCopySlice: copyCut.extractCopySlice,
    getUploadSubmitFn: paste.getUploadSubmitFn,
    handleDocumentPaste: onDocument(paste.handlePaste),
    isForeignClipboardTarget: copyCut.isForeignClipboardTarget,
    onBeforePaste: paste.onBeforePaste,
    onCopy: onEditable(copyCut.handleCopy),
    onCut: onEditable(copyCut.handleCut),
    onDocumentCopy: onDocument(copyCut.handleCopy, true),
    onDocumentCut: onDocument(copyCut.handleCut),
    onPaste: onEditable(paste.handlePaste),
    registerDomClipboardViews,
    tryToggleTableMultiCellMark: (markKey, rawSel) =>
      inputFeatures(editor).table?.tryToggleTableMultiCellMark(
        tableCtx(),
        markKey,
        rawSel
      ) ?? false,
    writeCopyPayloadToClipboard: copyCut.writeCopyPayloadToClipboard,
    writeSliceToClipboardData: copyCut.writeSliceToClipboardData,
  };
}
