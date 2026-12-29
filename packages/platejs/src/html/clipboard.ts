import * as C from '../core';
import {
  getSurfaceClipboard,
  resolvePlainTextNodeEncoder,
} from '../core/clipboard';
import { isObj } from '../core/plugin-utils';
import * as TF from '../core/transfer-formats';
import { readTransferSlice } from '../core/transfer-slice';
import { dedupeNodeSelectionPaths } from '../core/tx-utils';
import * as HC from '../dom/html-clipboard';
import * as IH from '../dom/input-helpers';
import type * as CT from '../dom/input/clipboard-types';
import { inputFeatures } from '../dom/input/features';
import { getDeco, isExcludedCopyBlock } from '../dom/input/points';
import {
  FORM_CONTROL_TAGS,
  isOwnedBlockVoidContentNode,
} from '../dom/selection-writes';
import { listKind } from './engine/list';
import { parseLightHtml } from './engine/read';
import { resolveCodecs } from './registry';
import { writeHtml } from './write';

const WORD_FRAG = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i;
type CbApi = {
  insertData?: (d?: DataTransfer) => unknown;
  writeSelection?: (d?: Pick<DataTransfer, 'setData'>) => unknown;
};
type RootsMap = Readonly<Record<string, readonly C.Descendant[]>> | undefined;

const readBuiltIn = (
  ed: C.Editor,
  d: Partial<Pick<DataTransfer, 'getData'>> | null | undefined,
  html?: string
) =>
  readTransferSlice(
    ed,
    (t) => (t === 'text/html' ? html : undefined) ?? d?.getData?.(t) ?? ''
  );

const parseLightSlice = (html: string) => {
  const m = WORD_FRAG.exec(html);
  const content: C.ElementNode[] = parseLightHtml(m ? m[1] : html).map((n) =>
    C.isElementNode(n) ? n : { children: [n], type: 'paragraph' }
  );
  const open = content.length === 1 && content[0].type === 'paragraph' ? 1 : 0;
  return content.length ? { content, openEnd: open, openStart: open } : null;
};

const collectRoots = (nodes: readonly C.Descendant[], all: RootsMap) => {
  if (!all) return undefined;
  const out: Record<string, readonly C.Descendant[]> = {};
  const visit = (list: readonly C.Descendant[]) => {
    for (const n of list) {
      if (!C.isElementNode(n)) continue;
      for (const m of [n.childRoots, n.contentRoots]) {
        for (const k of isObj(m) ? Object.values(m) : []) {
          if (
            typeof k === 'string' &&
            !Object.hasOwn(out, k) &&
            Object.hasOwn(all, k)
          ) {
            out[k] = all[k];
            visit(all[k]);
          }
        }
      }
      visit(n.children);
    }
  };
  visit(nodes);
  return Object.keys(out).length ? out : undefined;
};

const isPlainP = (
  n: C.Descendant | null | undefined,
  allowP = false
): n is C.ElementNode =>
  Boolean(
    n &&
    C.isElementNode(n) &&
    (n.type === 'paragraph' || (allowP && n.type === 'p')) &&
    !n.listType &&
    !n.listStyleType
  );

const isSinglePlainPara = (
  c: readonly C.Descendant[],
  isInl: CT.InputClipboardContext['isSchemaInline'],
  allowP = false
) =>
  c.length === 1 &&
  isPlainP(c[0], allowP) &&
  !c[0].align &&
  c[0].indent === undefined &&
  c[0].children.length > 0 &&
  c[0].children.every(
    (x) =>
      C.isTextNode(x) ||
      (C.isElementNode(x) && IH.isInlineTypeName(x.type, isInl))
  );

function toPlainText(
  ctx: Pick<
    CT.InputClipboardContext,
    'editor' | 'isSchemaInline' | 'isTableGridNode' | 'isTableRowNode' | 'root'
  >,
  nodes: readonly C.Descendant[],
  all: RootsMap,
  activeRoot = ctx.root ?? 'main'
): string {
  const enc = resolvePlainTextNodeEncoder(ctx.editor, nodes, activeRoot, all);
  const ser = (
    n: C.Descendant,
    parent: C.ElementNode | null,
    path: readonly number[]
  ): string => {
    if (C.isTextNode(n)) return n.text;
    const custom = enc?.(n, parent, path);
    if (custom !== undefined) return custom;
    const cr = (n as { childRoots?: unknown }).childRoots;
    if (isObj(cr) && all) {
      const parts = Object.values(cr).flatMap((r) =>
        typeof r === 'string' && Object.hasOwn(all, r) && all[r].length
          ? [toPlainText(ctx, all[r], all, r)]
          : []
      );
      if (parts.length) return parts.join('\n');
    }
    if (ctx.isTableRowNode(n)) {
      return n.children.map((c, i) => ser(c, n, [...path, i])).join('\t');
    }
    if (ctx.isTableGridNode(n)) {
      return n.children.length
        ? `${n.children.map((c, i) => ser(c, n, [...path, i])).join('\n')}\n`
        : '';
    }
    return n.children.some(
      (c) =>
        C.isElementNode(c) && !IH.isInlineTypeName(c.type, ctx.isSchemaInline)
    )
      ? serList(n.children, n, path)
      : n.children.map((c, i) => ser(c, n, [...path, i])).join('');
  };
  const serList = (
    ns: readonly C.Descendant[],
    parent: C.ElementNode | null,
    pPath: readonly number[]
  ): string => {
    const counts = new Map<number, number>();
    return ns
      .map((n, i) => {
        const body = ser(n, parent, [...pPath, i]);
        const kind = C.isElementNode(n) ? listKind(n) : null;
        if (!kind || !C.isElementNode(n)) {
          counts.clear();
          return body;
        }
        const depth = Math.max(
          0,
          (typeof n.indent === 'number' && n.indent >= 1
            ? Math.floor(n.indent)
            : 1) - 1
        );
        let mark =
          kind === 'task' ? `- [${n.checked === true ? 'x' : ' '}]` : '-';
        if (kind === 'numbered') {
          const ord =
            typeof n.listRestart === 'number'
              ? n.listRestart
              : (counts.get(depth) ??
                  (typeof n.listStart === 'number' ? n.listStart - 1 : 0)) + 1;
          counts.set(depth, ord);
          mark = `${ord}.`;
        }
        return `${'  '.repeat(depth)}${mark} ${body}`;
      })
      .join('\n');
  };
  return serList(nodes, null, []);
}

/** Applies rich HTML paste/drop in place when `HtmlPlugin` is not installed. */
export function applyRichHtmlPasteInPlace(p: {
  readonly boundDocVersion: number;
  readonly boundEpoch: number;
  readonly boundSelection: C.TextSelection | null;
  readonly boundSession: object;
  readonly deleteRange: (
    tx: C.Transaction,
    sel: C.TextSelection,
    root?: string
  ) => C.Point;
  readonly editor: C.Editor;
  readonly fallbackPoint: C.Point;
  readonly html: string;
  readonly isCancelled: () => boolean;
  readonly root?: string;
}) {
  const cur = p.editor.getSession();
  if (
    p.isCancelled() ||
    cur !== p.boundSession ||
    cur.epoch !== p.boundEpoch ||
    p.editor.state.docVersion !== p.boundDocVersion
  ) {
    return { applied: false, cancelled: true, vetoed: false };
  }
  const slice = parseLightSlice(p.html);
  if (!slice) return { applied: false, cancelled: false, vetoed: false };
  let steps = 0;
  const ok = p.editor.tx(
    (tx) => {
      const before = tx.steps.length;
      const sel = p.boundSelection?.root === p.root ? p.boundSelection : null;
      const pt =
        sel && !IH.isCollapsedSelection(sel)
          ? p.deleteRange(tx, sel, p.root)
          : (sel?.anchor ?? p.fallbackPoint);
      tx.setSelection({
        anchor: pt,
        focus: pt,
        kind: 'text',
        ...(p.root !== undefined && { root: p.root }),
      });
      C.sliceReplace(
        tx,
        slice,
        p.root !== undefined ? { root: p.root } : undefined
      );
      steps = tx.steps.length - before;
    },
    { merge: false, origin: 'dom:paste-html' }
  );
  const applied = ok !== null || steps > 0;
  return { applied, cancelled: false, vetoed: !applied };
}

function pastePlain(
  ctx: CT.InputClipboardContext,
  raw: string,
  ovSel?: C.TextSelection | null,
  ovPt?: C.Point | null,
  skipRules = false
) {
  const text = raw.replace(/\r\n?/g, '\n');
  const sel = ovSel !== undefined ? ovSel : ctx.getActiveSelection();
  const isRange = sel !== null && !IH.isCollapsedSelection(sel);
  const basePt =
    ovSel !== undefined
      ? (ovSel?.anchor ?? ovPt ?? ctx.getActiveTextPoint())
      : ctx.getActiveTextPoint();
  if (!text || (!isRange && !basePt)) return;
  const lines = text.split('\n');
  const pt0 = isRange ? sel.anchor : (basePt as C.Point);
  const blk = ctx.readNode(ctx.resolveBlockPathForPoint(pt0));
  const marks = C.marksGet(ctx.editor);
  if (lines.length > 1) {
    if (
      blk &&
      C.isElementNode(blk) &&
      ctx.isTableCellNode(blk) &&
      ctx.isTextOnlyCellNode(blk)
    ) {
      return;
    }
    const type = blk && C.isElementNode(blk) ? blk.type : 'paragraph';
    ctx.runTx(
      (tx) => {
        if (sel) tx.setSelection(sel);
        else if (basePt) ctx.commitCollapsedSelection(tx, basePt);
        C.sliceReplace(
          tx,
          {
            content: lines.map((line) => ({
              children: [{ ...marks, text: line }],
              type,
            })),
            openEnd: 1,
            openStart: 1,
          },
          ctx.root !== undefined ? { root: ctx.root } : undefined
        );
      },
      ctx.ORIGIN_PASTE,
      false
    );
    return;
  }
  if (!skipRules && ctx.runInputRules(pt0, 'paste', text)) {
    ctx.maybeScrollForSoftKeyboard();
    return;
  }
  if (marks !== null) {
    ctx.runTx(
      (tx) =>
        ctx.insertTextWithStoredMarks(
          tx,
          isRange
            ? ctx.deleteSelectionInTx(tx, sel, 'replace')
            : (basePt as C.Point),
          text,
          marks
        ),
      ctx.ORIGIN_PASTE,
      false
    );
  } else ctx.commitInsertText(text, ctx.ORIGIN_PASTE, false, sel, basePt);
}

export function createInputClipboardController(
  ctx: CT.InputClipboardContext
): CT.InputClipboardController & { readonly onBeforePaste: () => void } {
  const {
    ORIGIN_PASTE,
    doc,
    editable,
    editor,
    foreignSurfaces,
    root,
    runTx,
    syncSelectionToDOM,
  } = ctx;
  const tableCtx = () => ({ ...ctx, collectReferencedRoots: collectRoots });
  const expandDeco = (kids: readonly C.Descendant[], sel: C.TextSelection) =>
    getDeco()?.del(
      (i) => ctx.slotView.getBlockElement(i),
      (i) => kids[i] ?? null,
      sel,
      true,
      false
    );
  const isExcluded = (idx: number) => {
    const el = ctx.slotView.getBlockElement(idx);
    const owner =
      el?.getAttribute('data-editor-dom-coverage-edge') === 'owner'
        ? el
        : el?.querySelector('[data-editor-dom-coverage-edge="owner"]');
    return (
      isExcludedCopyBlock(editor, root, idx) ||
      Boolean(
        el &&
        (el.getAttribute('data-editor-dom-coverage-copy-policy') ===
          'exclude' ||
          (owner &&
            owner.getAttribute('data-editor-dom-coverage-copy-policy') !==
              'model'))
      )
    );
  };
  const isForeign = (t: EventTarget | null): boolean => {
    if (
      !t ||
      (HC.isClipboardNode(doc, t) &&
        isOwnedBlockVoidContentNode(editable, t, foreignSurfaces))
    ) {
      return false;
    }
    let formCtrl: boolean | null = null;
    if (HC.isClipboardNode(doc, t)) {
      for (
        let cur: Node | null = t;
        cur && cur !== editable;
        cur = cur.parentNode
      ) {
        if (cur.nodeType !== 1) continue;
        if (FORM_CONTROL_TAGS.has((cur as Element).tagName)) {
          formCtrl = true;
          break;
        }
        if ((cur as Element).hasAttribute('data-widget-portal')) {
          formCtrl = false;
          break;
        }
      }
    }
    const sf = foreignSurfaces.contains(t);
    if (sf) {
      const s = C.selectionGet(editor);
      return Boolean(
        sf.kind !== 'foreign-widget' ||
        IH.isInsideNestedEditorRoot(editable, t) ||
        ctx.getEditableActiveElement() !== editable ||
        formCtrl === true ||
        !(s && (s.kind !== 'text' || !IH.isCollapsedSelection(s)))
      );
    }
    return Boolean(
      IH.isInsideNestedEditorRoot(editable, t) || (formCtrl ?? ctx.isForeign(t))
    );
  };
  const canDocCb = (ev: Event, copy = false) => {
    const t = ev.target;
    if (
      ev.defaultPrevented ||
      ctx.handledClipboardEvents.has(ev) ||
      (HC.isClipboardNode(doc, t) && ctx.inEditable(t))
    ) {
      return false;
    }
    const nsf = ctx.resolveNodeSelectionFocusTarget(
      ctx.getNodeSelectionFocus()
    );
    const inNsf = (n: EventTarget | null) =>
      Boolean(
        nsf && HC.isClipboardNode(doc, n) && (n === nsf || nsf.contains(n))
      );
    if (!inNsf(t) && IH.isInteractiveExternalTarget(t)) return false;
    const domSel = ctx.getDomSel();
    if (
      copy &&
      domSel?.anchorNode &&
      ctx.inEditable(domSel.anchorNode) &&
      !isForeign(domSel.anchorNode)
    ) {
      return true;
    }
    const raw = C.selectionGet(editor);
    const nonText =
      (raw?.kind === 'grid' || raw?.kind === 'node') &&
      IH.selectionRoot(raw) === root;
    const act = ctx.getEditableActiveElement();
    if (
      (!copy && !nonText) ||
      (!(copy && inNsf(act) && nonText) &&
        (copy || (act !== editable && !inNsf(act))) &&
        ctx.getLastInteractedEditable() !== editable)
    ) {
      return false;
    }
    const a = domSel?.anchorNode;
    const other = (
      doc.defaultView && a instanceof doc.defaultView.Element
        ? a
        : a?.parentElement
    )?.closest?.('[data-editor="true"]');
    return !other || other === editable;
  };
  const mkSlice = (
    content: readonly C.Descendant[],
    openStart = 0,
    openEnd = 0
  ): CT.ClipboardSlice | null => {
    if (!content.length) return null;
    const roots = collectRoots(content, C.valueGet(editor).roots);
    return { content, openEnd, openStart, ...(roots && { roots }) };
  };
  const extractCopySlice = (
    targetRoot: string | undefined = root
  ): CT.ClipboardSlice | null => {
    const raw = C.selectionGet(editor);
    if (!raw) return null;
    const tbl = inputFeatures(editor).table?.extractTableCopySlice(
      tableCtx(),
      raw,
      targetRoot
    );
    if (tbl) return tbl;
    if (IH.selectionRoot(raw) !== targetRoot) return null;
    if (raw.kind === 'node') {
      return mkSlice(
        dedupeNodeSelectionPaths(raw.paths)
          .filter(
            (p) => !(targetRoot === root && p.length === 1 && isExcluded(p[0]))
          )
          .flatMap((p) => {
            const n = C.nodeGet(editor, p, targetRoot);
            return n ? [IH.stripReviewMarks(n)] : [];
          })
      );
    }
    const tSel =
      raw.kind === 'text'
        ? targetRoot === root
          ? ctx.getActiveSelection()
          : raw
        : null;
    if (!tSel) return null;
    if (IH.isCollapsedSelection(tSel)) {
      const vp = tSel.anchor.path
        .map((_, i) => tSel.anchor.path.slice(0, i + 1))
        .find((p) => {
          const n = C.nodeGet(editor, p, targetRoot);
          return Boolean(n && C.isElementNode(n) && ctx.isVoidBlock(n));
        });
      const vn = vp ? C.nodeGet(editor, vp, targetRoot) : null;
      return vp && vn ? mkSlice([IH.stripReviewMarks(vn)]) : null;
    }
    const kids = C.childrenGet(editor, targetRoot);
    const sel = targetRoot === root ? (expandDeco(kids, tSel) ?? tSel) : tSel;
    const sl = C.extractSlice(kids, sel.anchor, sel.focus, editor.state.schema);
    return mkSlice(
      sl.fragment.map(IH.stripReviewMarks),
      sl.openStart,
      sl.openEnd
    );
  };
  const writeSlice = (
    dt: CT.OutgoingData | null | undefined,
    slice: CT.ClipboardSlice,
    op: 'copy' | 'cut' | 'drag'
  ): boolean => {
    if (typeof dt?.setData !== 'function' || !slice.content.length) {
      return false;
    }
    const payload = {
      content: slice.content,
      openEnd: slice.openEnd,
      openStart: slice.openStart,
      ...(slice.roots && { roots: slice.roots }),
    };
    const [enc, json] = [
      HC.encodeEditorFragment({ slice: payload, version: 1 }),
      JSON.stringify(payload),
    ];
    const inlP =
      slice.content.length === 1 &&
      slice.openStart >= 1 &&
      slice.openEnd >= 1 &&
      isPlainP(slice.content[0], true)
        ? slice.content[0]
        : null;
    const html = writeHtml(
      { children: inlP?.children ?? slice.content, roots: slice.roots },
      {
        basePath: inlP ? [0] : [],
        codecs: resolveCodecs({ editor }),
        editor,
        isClipboard: true,
        lossPolicy: 'allow',
        report: () => {},
        specOf: (el, path) =>
          HC.clipboardElementSpec(
            el,
            path,
            editor.state.plugins,
            editor.state.schema,
            editor.state.schema.isInline(el.type)
          ),
      }
    );
    const data = new Map([
      ['application/x-editor-fragment', enc],
      [TF.CLIPBOARD_SLICE_MIME, json],
      [TF.CLIPBOARD_FRAGMENT_MIME, json],
      [
        'text/html',
        HC.attachFragmentMetadataToHtml(
          html,
          enc,
          'x-editor-fragment',
          Boolean(inlP)
        ),
      ],
      [
        'text/plain',
        toPlainText(
          ctx,
          slice.content,
          slice.roots ?? C.valueGet(editor).roots,
          root ?? 'main'
        ).replaceAll('\uFEFF', ''),
      ],
    ]);
    TF.encodePluginTransferFormats(
      editor,
      { setData: (t, v) => data.set(t, v) },
      payload
    );
    TF.writeTransfer(dt, TF.startTransfer(editor, data, op));
    return true;
  };
  const writeCopy = (dt: DataTransfer | null, op: 'copy' | 'cut' | 'drag') => {
    const s = dt ? extractCopySlice() : null;
    return Boolean(s?.content.length && writeSlice(dt, s, op));
  };
  const blockRO = (ev: ClipboardEvent) => {
    if (
      !ctx.isReadOnly() &&
      !ctx.isPointOrSelectionReadOnly(
        ctx.getActiveSelection(),
        ctx.getActiveTextPoint()
      )
    ) {
      return false;
    }
    // native-override: prevent native paste or cut from mutating a read-only selection
    ev.preventDefault();
    return true;
  };
  const handleCopy = (ev: ClipboardEvent) => {
    // native-override: editor wrote canonical fragment, HTML, and plain text clipboard payloads
    if (writeCopy(ev.clipboardData, 'copy')) ev.preventDefault();
  };
  const handleCut = (ev: ClipboardEvent) => {
    if (blockRO(ev) || !writeCopy(ev.clipboardData, 'cut')) return;
    // native-override: editor wrote canonical cut clipboard payload and owns model deletion transaction
    ev.preventDefault();
    const raw = C.selectionGet(editor);
    const base = raw?.kind === 'node' ? raw : ctx.getActiveSelection();
    const sel =
      base?.kind === 'text' && !IH.isCollapsedSelection(base)
        ? (expandDeco(C.childrenGet(editor, root), base) ?? base)
        : base;
    if (!sel) return;
    runTx((tx) => {
      if (sel.kind === 'text' && !IH.isCollapsedSelection(sel)) {
        C.sliceDelete(tx, { at: sel });
        return;
      }
      const path =
        sel.kind === 'node'
          ? dedupeNodeSelectionPaths(sel.paths)[0]
          : ctx.findEnclosingVoidPath(sel.anchor.path);
      if (path) {
        const bef = C.pointsBefore(tx, path, root);
        C.nodesRemove(tx, { at: sel.kind === 'node' ? sel : path, root });
        const c = bef ?? C.pointsStart(tx, path, root);
        if (c) ctx.commitCollapsedSelection(tx, c);
      }
    }, 'clipboard:cut');
    syncSelectionToDOM();
  };
  const replaceSliceNow = (slice: unknown, targetSel?: C.Selection | null) => {
    const opts = { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] };
    editor.tx(() => {
      ctx.runCmdMw('replaceSlice', { slice }, (res) =>
        editor.tx((tx) => {
          const cur = targetSel ?? C.selectionGet(editor);
          const exp =
            cur?.kind === 'text' && !IH.isCollapsedSelection(cur)
              ? expandDeco(C.childrenGet(editor, root), cur)
              : null;
          if (exp) {
            tx.setSelection({ ...exp, ...(root !== undefined && { root }) });
          } else if (targetSel) tx.setSelection(targetSel);
          C.sliceReplace(
            tx,
            isObj(res) && 'slice' in res ? res.slice : slice,
            root !== undefined ? { root } : undefined
          );
        }, opts)
      );
    }, opts);
  };
  const tryPluginFormats = (dt: DataTransfer) => {
    for (const { context, format: fmt } of TF.getTransferFormats(editor)) {
      if (!fmt.decode) continue;
      try {
        const data = dt.getData(fmt.mimeType);
        if (!data) continue;
        const diagnostics: unknown[] = [];
        const fCtx = {
          ...context,
          data,
          report: (d: unknown) => diagnostics.push(d),
          snapshot: dt,
          state: editor.state,
        };
        if (typeof fmt.accept === 'function' && !fmt.accept(fCtx)) continue;
        const dec = fmt.decode(fCtx);
        if (!isObj(dec)) continue;
        const norm =
          typeof dec.toJSON === 'function'
            ? (dec.toJSON as () => unknown)()
            : dec;
        const inserted =
          isObj(norm) && Array.isArray(norm.content) && norm.content.length > 0;
        if (inserted) {
          replaceSliceNow(norm);
          syncSelectionToDOM();
        }
        ctx.getOnPasteResult()?.({ diagnostics, inserted });
        return true;
      } catch (error) {
        TF.reportTransferError(error);
      }
    }
    return false;
  };
  const editorSupportsRichHtml = () =>
    editor.state.schema.nodes.size > 0 ||
    C.facet(editor, C.domLeafSpecFacet).length > 0 ||
    C.facet(editor, C.schemaFacet).length > 0;
  const getUploadSubmitFn = () =>
    inputFeatures(editor).getUploadSubmitFn?.(editor) ?? null;
  const runPaste = (
    ev: ClipboardEvent,
    data: DataTransfer,
    html: string,
    text: string,
    prevented: boolean
  ) => {
    const prevent = () => {
      // native-override: editor owns rich/plain paste parsing and model insertion
      if (!prevented) ev.preventDefault();
    };
    const reportPlain = (
      t: string,
      s?: C.TextSelection | null,
      pt?: C.Point | null,
      skip = false
    ) => {
      if (!t) return;
      pastePlain(ctx, t, s, pt, skip);
      ctx.getOnPasteResult()?.({ diagnostics: [], inserted: true });
    };
    if (TF.isPlainTextPaste(data)) {
      prevent();
      reportPlain(text, undefined, undefined, true);
      return;
    }
    const sel = ctx.getActiveSelection();
    const pt = sel ? sel.anchor : ctx.getActiveTextPoint();
    const v0 = editor.state.docVersion;
    const rec = readBuiltIn(editor, data, html);
    if (rec) {
      prevent();
      if (
        !inputFeatures(editor).table?.tryPasteTableRectangle(
          tableCtx(),
          rec.slice
        )
      ) {
        const blk = pt ? ctx.readNode(ctx.resolveBlockPathForPoint(pt)) : null;
        const openInl =
          isSinglePlainPara(rec.slice.content, ctx.isSchemaInline, true) &&
          isPlainP(blk, true) &&
          C.nodeText(blk).length > 0 &&
          !rec.slice.openStart &&
          !rec.slice.openEnd;
        replaceSliceNow(
          openInl ? { ...rec.slice, openEnd: 1, openStart: 1 } : rec.slice
        );
      }
      ctx.getOnPasteResult()?.({
        diagnostics: rec.diagnostics,
        inserted: editor.state.docVersion !== v0,
      });
      return;
    }
    const fPt = sel ? sel.focus : pt;
    if (
      text &&
      pt &&
      fPt &&
      ctx.isInsidePlainTextBlock(pt.path) &&
      ctx.isInsidePlainTextBlock(fPt.path)
    ) {
      prevent();
      pastePlain(ctx, text);
      return;
    }
    if (tryPluginFormats(data)) {
      prevent();
      return;
    }
    if (!html && data.files?.length) {
      const sub = getUploadSubmitFn();
      if (sub) {
        prevent();
        sub(data.files, { replaceEmpty: true });
        return;
      }
    }
    if (
      (!html && !text) ||
      inputFeatures(editor).tryPasteSingleUrl?.(
        ctx,
        ev,
        html,
        text,
        prevented,
        sel,
        pt
      )
    ) {
      return;
    }
    if (
      html &&
      editorSupportsRichHtml() &&
      /<[a-z!/]/i.test(html) &&
      html.length <= 5 * 1024 * 1024
    ) {
      prevent();
      const parseSliceFn = editor.getPort(C.EditorHtmlApiPort)?.parseSlice as
        | ((
            s: string,
            o?: { lossPolicy?: 'allow' | 'reject' }
          ) => {
            diagnostics?: readonly unknown[];
            ok?: boolean;
            slice?: CT.ClipboardSlice;
          })
        | undefined;
      if (typeof parseSliceFn === 'function') {
        try {
          const parsed = parseSliceFn(html, { lossPolicy: 'allow' });
          if (parsed?.ok && parsed.slice?.content?.length) {
            const sl = parsed.slice;
            replaceSliceNow(
              isSinglePlainPara(sl.content, ctx.isSchemaInline) &&
                !sl.openStart &&
                !sl.openEnd
                ? { ...sl, openEnd: 1, openStart: 1 }
                : sl,
              sel
            );
            syncSelectionToDOM();
            ctx.getOnPasteResult()?.({
              diagnostics: parsed.diagnostics ?? [],
              inserted: true,
            });
            return;
          }
        } catch {
          /* fall through */
        }
      }
      const light = parseLightSlice(html);
      if (light) {
        replaceSliceNow(light, sel);
        syncSelectionToDOM();
        ctx.getOnPasteResult()?.({ diagnostics: [], inserted: true });
        return;
      }
      if (text && !ctx.isDestroyed() && !ctx.isReadOnly()) {
        reportPlain(
          text,
          sel,
          ctx.getActiveTextPoint() ?? { offset: 0, path: [0, 0] }
        );
      }
      return;
    }
    prevent();
    reportPlain(text);
  };
  const handlePaste = (ev: ClipboardEvent) => {
    if (blockRO(ev) || !ev.clipboardData) return;
    const dt = ev.clipboardData;
    if (ctx.takePlainPasteShortcut()) TF.markPlainTextPaste(dt);
    const [html, text] = [
      dt.getData('text/html') ?? '',
      dt.getData('text/plain') ?? '',
    ];
    const useRules =
      !TF.isPlainTextPaste(dt) &&
      ((C.facet(editor, C.inputRuleFacet).some(
        (r) => r.target === 'insertData'
      ) &&
        inputFeatures(editor).extractSingleUrlMatchingHtml?.(doc, html, text) &&
        !TF.readFragmentData((t) => dt.getData(t))) ||
        (C.hasPlugin(editor, 'upload') &&
          /<img\b[^>]*\bsrc\s*=\s*["']?(?:data:image\/|blob:)/i.test(html)));
    if (useRules) {
      // native-override: input rule or upload plugin handles single-URL or embedded-image paste
      ev.preventDefault();
      C.insertClipboardData(editor, dt);
      return;
    }
    if (ctx.hasCmdMw('insertData')) {
      // native-override: plugin insertData command middleware owns this clipboard paste
      ev.preventDefault();
      ctx.runCmdMw('insertData', dt, (res) => {
        const next = res as DataTransfer;
        runPaste(
          ev,
          next,
          next === dt ? html : (next.getData?.('text/html') ?? ''),
          next === dt ? text : (next.getData?.('text/plain') ?? ''),
          true
        );
        return true;
      });
      syncSelectionToDOM();
      return;
    }
    runPaste(ev, dt, html, text, false);
  };
  const registerDomClipboardViews = () => {
    const domCb =
      root === undefined
        ? (getSurfaceClipboard(editor) as CbApi | undefined)
        : undefined;
    if (!domCb) return null;
    const [origW, origI] = [domCb.writeSelection, domCb.insertData];
    if (typeof origI === 'function') {
      domCb.insertData = (dt) => {
        if (
          !ctx.isDestroyed() &&
          typeof dt?.getData === 'function' &&
          !TF.isPlainTextPaste(dt)
        ) {
          const builtIn = readBuiltIn(editor, dt)?.slice;
          if (builtIn) {
            if (
              !inputFeatures(editor).table?.tryPasteTableRectangle(
                tableCtx(),
                builtIn
              )
            ) {
              editor.tx((tx) => C.sliceReplace(tx, builtIn), {
                merge: false,
                origin: ORIGIN_PASTE,
                tags: ['paste'],
              });
            }
            return true;
          }
          if (
            !C.facet(editor, C.inputRuleFacet).some(
              (r) => r.target === 'insertData'
            ) &&
            tryPluginFormats(dt)
          ) {
            return true;
          }
        }
        return origI(dt);
      };
    }
    if (typeof origW === 'function') {
      domCb.writeSelection = (dt) => {
        if (ctx.isDestroyed()) return origW(dt);
        const raw = C.selectionGet(editor);
        const base = extractCopySlice(IH.selectionRoot(raw));
        const hooks = C.facet(editor, C.sliceExportFacet);
        if (!base?.content.length && !hooks.length) return origW(dt);
        const fb = base ?? { content: [], openEnd: 0, openStart: 0 };
        const exp = hooks.length
          ? C.runReadHooks(hooks, editor, { selection: raw }, () => fb)
          : fb;
        const resolved =
          isObj(exp) && Array.isArray(exp.content)
            ? (exp as unknown as CT.ClipboardSlice)
            : fb;
        if (!resolved.content.length) return origW(dt);
        writeSlice(dt, resolved, 'copy');
        return undefined;
      };
    }
    return () => {
      domCb.writeSelection = origW;
      domCb.insertData = origI;
    };
  };
  const onEd = (fn: (e: ClipboardEvent) => void) => (e: Event) => {
    if (!e.defaultPrevented && !isForeign(e.target)) {
      ctx.handledClipboardEvents.add(e);
      fn(e as ClipboardEvent);
    }
  };
  const onDoc =
    (fn: (e: ClipboardEvent) => void, copy = false) =>
    (e: Event) => {
      if (canDocCb(e, copy)) fn(e as ClipboardEvent);
    };
  return {
    collectReferencedRoots: collectRoots,
    decodeBuiltInClipboardSlice: (dt, html) =>
      readBuiltIn(editor, dt, html)?.slice ?? null,
    editorSupportsRichHtml,
    extractCopySlice,
    getUploadSubmitFn,
    handleDocumentPaste: onDoc(handlePaste),
    isForeignClipboardTarget: isForeign,
    onBeforePaste: () => {},
    onCopy: onEd(handleCopy),
    onCut: onEd(handleCut),
    onDocumentCopy: onDoc(handleCopy, true),
    onDocumentCut: onDoc(handleCut),
    onPaste: onEd(handlePaste),
    registerDomClipboardViews,
    tryToggleTableMultiCellMark: (markKey, rawSel) =>
      Boolean(
        inputFeatures(editor).table?.tryToggleTableMultiCellMark?.(
          tableCtx(),
          markKey,
          rawSel
        )
      ),
    writeCopyPayloadToClipboard: writeCopy,
    writeSliceToClipboardData: writeSlice,
  };
}
