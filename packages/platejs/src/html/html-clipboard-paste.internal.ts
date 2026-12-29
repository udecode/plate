import {
  childrenGet,
  type Descendant,
  domLeafSpecFacet,
  type Editor,
  EditorHtmlApiPort,
  facet,
  hasPlugin,
  inputRuleFacet,
  insertClipboardData,
  isElementNode,
  isTextNode,
  type Point,
  schemaFacet,
  type Selection,
  selectionGet,
  sliceReplace,
  type TextSelection,
  type Transaction,
} from '../core';
import {
  getTransferFormats,
  isPlainTextPaste,
  markPlainTextPaste,
  readFragmentData,
  reportTransferError,
} from '../core/transfer-formats';
import { isCollapsedSelection, isInlineTypeName } from '../dom/input-helpers';
import type { InputClipboardContext } from '../dom/input/clipboard-types';
import { inputFeatures } from '../dom/input/features';
import {
  type collectReferencedRoots,
  isInlineOrText,
  isPlainHtmlClipboard,
  isSinglePlainPara,
  readBuiltInSlice,
} from './html-clipboard-codec.internal';
import { commitPlainTextClipboardPaste } from './html-clipboard-text-paste.internal';
import { applyRichHtmlPasteInPlace } from './html-insert';

export function createClipboardPasteHandlers(
  ctx: InputClipboardContext,
  deps: {
    readonly blockReadOnly: (event: ClipboardEvent) => boolean;
    readonly expandDeco: (
      rootChildren: readonly Descendant[],
      sel: TextSelection
    ) =>
      | { readonly anchor: Point; readonly focus: Point; readonly kind: 'text' }
      | null
      | undefined;
    readonly tableCtx: () => InputClipboardContext & {
      readonly collectReferencedRoots: typeof collectReferencedRoots;
    };
  }
) {
  const {
    ORIGIN_PASTE,
    deleteSelectionInTx,
    doc,
    editable,
    editor,
    getActiveSelection,
    getActiveTextPoint,
    getDomSel,
    hasCmdMw,
    inEditable,
    isInsidePlainTextBlock,
    isSchemaInline,
    root,
    syncSelectionToDOM,
  } = ctx;
  const { blockReadOnly, expandDeco, tableCtx } = deps;

  const replaceSliceNow = (
    slice: unknown,
    targetSelection?: Selection | null
  ) => {
    const opts = { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] };
    editor.tx(() => {
      ctx.runCmdMw('replaceSlice', { slice }, (resolved) => {
        const rec = resolved as { readonly slice?: any } & Record<
          string,
          unknown
        >;
        const nextSlice = rec && 'slice' in rec ? rec.slice : slice;
        return editor.tx((tx) => {
          const curSel = targetSelection ?? selectionGet(editor);
          const expanded =
            curSel?.kind === 'text' && !isCollapsedSelection(curSel)
              ? expandDeco(childrenGet(editor, root), curSel)
              : null;
          if (expanded) {
            tx.setSelection({
              ...expanded,
              ...(root !== undefined ? { root } : {}),
            });
          } else if (targetSelection) tx.setSelection(targetSelection);
          sliceReplace(
            tx,
            nextSlice,
            root !== undefined ? { root } : undefined
          );
        }, opts);
      });
    }, opts);
  };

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
        report: (d: unknown) => diagnostics.push(d),
        snapshot: clipboardData,
        state: editor.state,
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
        const norm =
          typeof (decoded as { toJSON?: () => unknown }).toJSON === 'function'
            ? (decoded as { toJSON: () => unknown }).toJSON()
            : decoded;
        const content = (norm as { content?: readonly unknown[] })?.content;
        const inserted = Array.isArray(content) && content.length > 0;
        if (inserted) {
          replaceSliceNow(norm);
          syncSelectionToDOM();
        }
        ctx.getOnPasteResult()?.({ diagnostics, inserted });
        return true;
      }
    }
    return false;
  };

  const editorSupportsRichHtml = () =>
    editor.state.schema.nodes.size > 0 ||
    facet(editor, domLeafSpecFacet).length > 0 ||
    facet(editor, schemaFacet).length > 0;

  const commitPlainTextPaste = (
    rawText: string,
    overrideSel?: TextSelection | null,
    overridePt?: Point | null,
    skipInputRules = false
  ) =>
    commitPlainTextClipboardPaste(
      ctx,
      rawText,
      overrideSel,
      overridePt,
      skipInputRules
    );

  const applyParsedHtmlSlice = (
    html: string,
    targetSelection?: Selection | null
  ): boolean => {
    const parseSliceFn = editor.getPort(EditorHtmlApiPort)?.parseSlice as
      | ((
          s: string,
          o?: { readonly lossPolicy?: 'allow' | 'reject' }
        ) => {
          readonly diagnostics?: readonly unknown[];
          readonly ok?: boolean;
          readonly slice?: {
            readonly content?: readonly Descendant[];
            readonly openEnd?: number;
            readonly openStart?: number;
          };
        })
      | undefined;
    if (typeof parseSliceFn !== 'function') return false;
    try {
      const blobMap = new Map<string, string>();
      const prepared = /src\s*=\s*["']?blob:/i.test(html)
        ? html.replace(
            /\bsrc\s*=\s*(?:"(blob:[^"]+)"|'(blob:[^']+)'|(blob:[^\s>]+))/gi,
            (_m, d?: string, s?: string, u?: string) => {
              const token = `https://editor-blob-image.invalid/${blobMap.size}`;
              blobMap.set(token, d ?? s ?? u ?? '');
              return `src="${token}"`;
            }
          )
        : html;
      const parsed = parseSliceFn(prepared, { lossPolicy: 'allow' });
      if (!parsed?.ok || !parsed.slice?.content?.length) return false;
      const restore = (list: readonly Descendant[]): Descendant[] =>
        list.map((n) =>
          !isElementNode(n)
            ? n
            : {
                ...n,
                ...(typeof n.url === 'string' && blobMap.get(n.url)
                  ? { url: blobMap.get(n.url) }
                  : {}),
                children: restore(n.children),
              }
        );
      const rawSlice = blobMap.size
        ? { ...parsed.slice, content: restore(parsed.slice.content) }
        : parsed.slice;
      replaceSliceNow(
        isSinglePlainPara(rawSlice.content ?? [], isSchemaInline) &&
          !rawSlice.openStart &&
          !rawSlice.openEnd
          ? { ...rawSlice, openEnd: 1, openStart: 1 }
          : rawSlice,
        targetSelection
      );
      syncSelectionToDOM();
      ctx.getOnPasteResult()?.({
        diagnostics: parsed.diagnostics ?? [],
        inserted: true,
      });
      return true;
    } catch {
      return false;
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
    const received = readBuiltInSlice(editor, data, html);
    if (received) {
      const { diagnostics, slice: builtIn } = received;
      const { docVersion } = editor.state;
      const reportResult = () =>
        ctx.getOnPasteResult()?.({
          diagnostics,
          inserted: editor.state.docVersion !== docVersion,
        });
      prevent();
      if (
        inputFeatures(editor).table?.tryPasteTableRectangle(tableCtx(), builtIn)
      ) {
        reportResult();
        return;
      }
      const targetBlock = targetPt
        ? ctx.readNode(ctx.resolveBlockPathForPoint(targetPt))
        : null;
      if (
        !hasCmdMw('replaceSlice') &&
        targetBlock &&
        isElementNode(targetBlock) &&
        ctx.isTableCellNode(targetBlock) &&
        ctx.isTextOnlyCellNode(targetBlock)
      ) {
        const inlineOrText = (n: Descendant) =>
          isInlineOrText(n, isSchemaInline);
        const canLandInline =
          builtIn.content.every(inlineOrText) ||
          (builtIn.content.length === 1 &&
            builtIn.openStart > 0 &&
            builtIn.openEnd > 0 &&
            isElementNode(builtIn.content[0]) &&
            !ctx.isVoidBlock(builtIn.content[0]) &&
            !isInlineTypeName(builtIn.content[0].type, isSchemaInline) &&
            builtIn.content[0].children.every(inlineOrText));
        if (!canLandInline) {
          if (text) commitPlainTextPaste(text);
          reportResult();
          return;
        }
      }
      const isNonEmptyPara = Boolean(
        targetBlock &&
        isElementNode(targetBlock) &&
        (targetBlock.type === 'paragraph' || targetBlock.type === 'p') &&
        !targetBlock.listType &&
        !targetBlock.listStyleType &&
        !(
          targetBlock.children.length === 1 &&
          isTextNode(targetBlock.children[0]) &&
          !targetBlock.children[0].text
        )
      );
      replaceSliceNow(
        isSinglePlainPara(builtIn.content, isSchemaInline, true) &&
          isNonEmptyPara &&
          !builtIn.openStart &&
          !builtIn.openEnd
          ? { ...builtIn, openEnd: 1, openStart: 1 }
          : builtIn
      );
      reportResult();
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
      !isPlainHtmlClipboard(doc, html, text, supportsRich)
    ) {
      prevent();
      if (
        (/src\s*=\s*["']?blob:/i.test(html) ||
          /(?:data-(?:editor-html|schema)-|class="editor-(?:image|media-embed)")/.test(
            html
          )) &&
        applyParsedHtmlSlice(html)
      ) {
        return;
      }
      const boundSession = editor.getSession();
      const boundEpoch = (boundSession as { readonly epoch: number }).epoch;
      const boundDocVersion = editor.state.docVersion;
      const boundSelection = getActiveSelection();
      const fallbackPoint = getActiveTextPoint() ?? { offset: 0, path: [0, 0] };
      const canCommit = () =>
        !ctx.isDestroyed() &&
        !ctx.isReadOnly() &&
        ctx.isSessionBound(boundSession, boundEpoch) &&
        editor.state.docVersion === boundDocVersion;
      if (!canCommit() || applyParsedHtmlSlice(html, boundSelection)) return;
      const taggedEditor = Object.create(editor, {
        tx: {
          value: (
            fn: (tx: Transaction) => void,
            opts?: Parameters<Editor['tx']>[1]
          ) => {
            const prev = opts?.tags;
            const arr =
              typeof prev === 'string' ? [prev] : prev ? [...prev] : [];
            if (!arr.includes('paste')) arr.push('paste');
            return editor.tx(fn, {
              ...opts,
              origin:
                opts?.origin && opts.origin !== 'dom:paste-html'
                  ? opts.origin
                  : ORIGIN_PASTE,
              tags: arr,
            });
          },
        },
      }) as Editor;
      const res = applyRichHtmlPasteInPlace({
        boundDocVersion,
        boundEpoch,
        boundSelection,
        boundSession,
        deleteRange: (tx, sel) => deleteSelectionInTx(tx, sel, 'replace'),
        editor: taggedEditor,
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
        canCommit()
      ) {
        commitPlainTextPaste(text, boundSelection, fallbackPoint);
      }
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
      ((facet(editor, inputRuleFacet).some((r) => r.target === 'insertData') &&
        inputFeatures(editor).extractSingleUrlMatchingHtml?.(doc, html, text) &&
        !readFragmentData((t) => data.getData(t))) ||
        (hasPlugin(editor, 'upload') &&
          /<img\b[^>]*\bsrc\s*=\s*["']?(?:data:image\/|blob:)/i.test(html)))
    ) {
      // native-override: run transfer rules and local image uploads in the paste transaction
      if (!native) event.preventDefault();
      insertClipboardData(editor, data);
      return;
    }
    if (hasCmdMw('insertData')) {
      // native-override: delegate clipboard paste to plugin insertData command hook instead of native paste
      if (!native) event.preventDefault();
      ctx.runCmdMw('insertData', data, (resolved) => {
        const next = resolved as DataTransfer;
        runDefaultPaste(
          event,
          next,
          next === data ? html : (next.getData?.('text/html') ?? ''),
          next === data ? text : (next.getData?.('text/plain') ?? ''),
          true
        );
        return true;
      });
      syncSelectionToDOM();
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
    editorSupportsRichHtml,
    getUploadSubmitFn,
    handlePaste,
    onBeforePaste: () => pendingPaste?.(),
    tryDecodePluginTransferFormats,
  };
}
