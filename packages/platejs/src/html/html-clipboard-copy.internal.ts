import {
  childrenGet,
  type Descendant,
  extractSlice,
  isElementNode,
  nodeGet,
  nodesRemove,
  nodesReplaceChildren,
  type Path,
  type Point,
  pointsBefore,
  pointsStart,
  selectionGet,
  sliceDelete,
  textDeleteAt,
  type TextSelection,
  valueGet,
} from '../core';
import {
  CLIPBOARD_FRAGMENT_MIME,
  CLIPBOARD_SLICE_MIME,
  encodePluginTransferFormats,
  startTransfer,
  writeTransfer,
} from '../core/transfer-formats';
import { dedupeNodeSelectionPaths } from '../core/tx-utils';
import {
  attachFragmentMetadataToHtml,
  clipboardElementSpec,
  encodeEditorFragment,
  isClipboardNode,
} from '../dom/html-clipboard';
import {
  findFirstLeafPath,
  findLastLeafPoint,
  isCollapsedSelection,
  isInsideNestedEditorRoot,
  isInteractiveExternalTarget,
  orderedSelectionPoints,
  selectionRoot,
  stripReviewMarks,
} from '../dom/input-helpers';
import type {
  InputClipboardContext,
  OutgoingData,
} from '../dom/input/clipboard-types';
import { inputFeatures } from '../dom/input/features';
import { getDeco, isExcludedCopyBlock } from '../dom/input/points';
import { isOwnedBlockVoidContentNode } from '../dom/selection-writes';
import {
  collectReferencedRoots,
  enrichVoidForClipboard,
  hasFormControlAncestor,
  serializePlainTextForClipboard,
} from './html-clipboard-codec.internal';
import { resolveCodecs } from './registry';
import { writeHtml } from './write';

const CP_ATTR = 'data-editor-dom-coverage-copy-policy';
const EDGE_ATTR = 'data-editor-dom-coverage-edge';

export function createClipboardCopyCutHandlers(
  ctx: InputClipboardContext,
  tableCtx: () => InputClipboardContext & {
    readonly collectReferencedRoots: typeof collectReferencedRoots;
  }
) {
  const {
    doc,
    editable,
    editor,
    foreignSurfaces,
    getActiveSelection,
    getActiveTextPoint,
    getDomSel,
    handledClipboardEvents,
    inEditable,
    isPointOrSelectionReadOnly,
    root,
    runTx,
    syncSelectionToDOM,
  } = ctx;

  const expandDeco = (
    rootChildren: readonly Descendant[],
    sel: TextSelection
  ) =>
    getDeco()?.del(
      (i) => ctx.slotView.getBlockElement(i),
      (i) => rootChildren[i] ?? null,
      sel,
      true,
      false
    );

  const isBlockExcluded = (blockIdx: number): boolean => {
    if (isExcludedCopyBlock(editor, root, blockIdx)) return true;
    const el = ctx.slotView.getBlockElement(blockIdx);
    if (!el) return false;
    if (
      el.getAttribute(CP_ATTR) === 'exclude' ||
      el.querySelector(`[${EDGE_ATTR}="owner"][${CP_ATTR}="exclude"]`)
    ) {
      return true;
    }
    const owner =
      el.getAttribute(EDGE_ATTR) === 'owner'
        ? el
        : el.querySelector(`[${EDGE_ATTR}="owner"]`);
    return Boolean(owner && owner.getAttribute(CP_ATTR) !== 'model');
  };

  const collectCutRanges = (
    rootChildren: readonly Descendant[],
    from: Point,
    to: Point
  ) => {
    const start = from.path[0] ?? 0;
    const end = to.path[0] ?? start;
    const excluded: boolean[] = [];
    let any = false;
    for (let i = start; i <= end; i += 1) {
      const ex = isBlockExcluded(i);
      excluded.push(ex);
      if (ex) any = true;
    }
    if (!any) return null;
    const ranges: Array<readonly [Point, Point]> = [];
    let runStart = -1;
    const flush = (runEnd: number) => {
      if (runStart < 0) return;
      const a = rootChildren[runStart];
      const b = rootChildren[runEnd];
      if (a && b) {
        ranges.push([
          runStart === start
            ? from
            : isElementNode(a)
              ? { offset: 0, path: findFirstLeafPath(a.children, [runStart]) }
              : { offset: 0, path: [runStart] },
          runEnd === end ? to : findLastLeafPoint(b, [runEnd]),
        ]);
      }
      runStart = -1;
    };
    for (let i = start; i <= end; i += 1) {
      if (excluded[i - start]) flush(i - 1);
      else if (runStart < 0) runStart = i;
    }
    flush(end);
    return ranges;
  };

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
      if (
        surface.kind !== 'foreign-widget' ||
        isInsideNestedEditorRoot(editable, target) ||
        ctx.getEditableActiveElement() !== editable ||
        hasFormControlAncestor(doc, editable, target, 'widget')
      ) {
        return true;
      }
      const rawSel = selectionGet(editor);
      return !(
        rawSel &&
        (rawSel.kind !== 'text' || !isCollapsedSelection(rawSel))
      );
    }
    return Boolean(
      isInsideNestedEditorRoot(editable, target) ||
      (hasFormControlAncestor(doc, editable, target, 'foreign') ??
        ctx.isForeign(target))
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

  const copySlice = (
    content: readonly Descendant[],
    openStart = 0,
    openEnd = 0
  ) => {
    if (!content.length) return null;
    const roots = collectReferencedRoots(content, valueGet(editor).roots);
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
              !(targetRoot === root && p.length === 1 && isBlockExcluded(p[0]))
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
      let voidPath: Path | null = null;
      for (let len = 1; len <= rawTextSel.anchor.path.length; len += 1) {
        const prefix = rawTextSel.anchor.path.slice(0, len);
        const n = nodeGet(editor, prefix, targetRoot);
        if (n && isElementNode(n) && ctx.isVoidBlock(n)) {
          voidPath = prefix;
          break;
        }
      }
      const voidNode = voidPath ? nodeGet(editor, voidPath, targetRoot) : null;
      if (!voidPath || !voidNode) return null;
      let wrapped: Descendant = voidNode;
      const depth = Math.max(0, voidPath.length - 1);
      for (let d = depth; d >= 1; d -= 1) {
        const anc = nodeGet(editor, voidPath.slice(0, d), targetRoot);
        if (anc && isElementNode(anc)) {
          wrapped = { ...anc, children: [wrapped] };
        }
      }
      return copySlice([stripReviewMarks(wrapped)], depth, depth);
    }
    const rootChildren = childrenGet(editor, targetRoot);
    const sel =
      targetRoot === root
        ? (expandDeco(rootChildren, rawTextSel) ?? rawTextSel)
        : rawTextSel;
    const [from, to] = orderedSelectionPoints(sel);
    if (targetRoot === root && (to.path[0] ?? 0) >= (from.path[0] ?? 0)) {
      const ranges = collectCutRanges(rootChildren, from, to);
      if (ranges) {
        const kept: Descendant[] = [];
        for (const [a, b] of ranges) {
          kept.push(
            ...extractSlice(
              rootChildren,
              a,
              b,
              editor.state.schema
            ).fragment.map(stripReviewMarks)
          );
        }
        return copySlice(kept);
      }
    }
    const slice = extractSlice(
      rootChildren,
      sel.anchor,
      sel.focus,
      editor.state.schema
    );
    return copySlice(
      slice.fragment.map(stripReviewMarks),
      slice.openStart,
      slice.openEnd
    );
  };

  const writeSliceToClipboardData = (
    clipboardData: OutgoingData | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    },
    operation: 'copy' | 'cut' | 'drag'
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
    const display = slice.content.map((n) => enrichVoidForClipboard(ctx, n));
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
    const data = new Map([
      ['application/x-editor-fragment', encoded],
      [CLIPBOARD_SLICE_MIME, sliceJson],
      [CLIPBOARD_FRAGMENT_MIME, sliceJson],
    ]);
    data.set(
      'text/html',
      attachFragmentMetadataToHtml(
        writeHtml(
          { children: inlinePara?.children ?? display, roots: slice.roots },
          {
            basePath: inlinePara ? [0] : [],
            codecs: resolveCodecs({ editor }),
            editor,
            isClipboard: true,
            lossPolicy: 'allow',
            report: () => {},
            specOf: (el, path) =>
              clipboardElementSpec(
                el,
                path,
                editor.state.plugins,
                editor.state.schema,
                editor.state.schema.isInline(el.type)
              ),
          }
        ),
        encoded,
        'x-editor-fragment',
        !!inlinePara
      )
    );
    data.set(
      'text/plain',
      serializePlainTextForClipboard(
        ctx,
        display,
        slice.roots ?? valueGet(editor).roots,
        root ?? 'main'
      ).replaceAll('\uFEFF', '')
    );
    encodePluginTransferFormats(
      editor,
      { setData: (type, value) => data.set(type, value) },
      slicePayload
    );
    writeTransfer(clipboardData, startTransfer(editor, data, operation));
    return true;
  };

  const writeCopyPayloadToClipboard = (
    dt: DataTransfer | null,
    operation: 'copy' | 'cut' | 'drag'
  ) => {
    const slice = dt ? extractCopySlice() : null;
    return Boolean(
      slice?.content.length && writeSliceToClipboardData(dt, slice, operation)
    );
  };

  const getIncludedCutRanges = (
    sel: ReturnType<typeof selectionGet> | undefined = getActiveSelection()
  ) => {
    if (!sel || sel.kind !== 'text' || isCollapsedSelection(sel)) return null;
    const [from, to] = orderedSelectionPoints(sel);
    return collectCutRanges(childrenGet(editor, root), from, to);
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

  const handleCopy = (event: ClipboardEvent) => {
    const ranges = getIncludedCutRanges();
    if (
      writeCopyPayloadToClipboard(event.clipboardData, 'copy') ||
      (ranges !== null && !ranges.length)
    ) {
      // native-override: editor wrote canonical fragment, HTML, and plain text clipboard payloads
      event.preventDefault();
    }
  };

  const handleCut = (event: ClipboardEvent) => {
    if (blockReadOnly(event)) return;
    const rawSel = selectionGet(editor);
    const baseSel = rawSel?.kind === 'node' ? rawSel : getActiveSelection();
    const sel =
      baseSel?.kind === 'text' && !isCollapsedSelection(baseSel)
        ? (expandDeco(childrenGet(editor, root), baseSel) ?? baseSel)
        : baseSel;
    const keptNodePaths =
      sel?.kind === 'node'
        ? dedupeNodeSelectionPaths(sel.paths).filter(
            (p) => !(p.length === 1 && isBlockExcluded(p[0]))
          )
        : null;
    const includedRanges = getIncludedCutRanges(sel);
    if (
      (keptNodePaths !== null && !keptNodePaths.length) ||
      (includedRanges !== null && !includedRanges.length)
    ) {
      // native-override: entirely excluded selection leaves excluded content untouched
      event.preventDefault();
      return;
    }
    if (!writeCopyPayloadToClipboard(event.clipboardData, 'cut')) return;
    // native-override: editor wrote canonical cut clipboard payload and owns model deletion transaction
    event.preventDefault();
    if (!sel) return;
    if (keptNodePaths !== null) {
      runTx((tx) => {
        const first = keptNodePaths[0];
        const before = first ? pointsBefore(tx, first, root) : null;
        nodesRemove(tx, { at: { ...sel, paths: keptNodePaths }, root });
        const caret = before ?? (first ? pointsStart(tx, first, root) : null);
        if (caret) ctx.commitCollapsedSelection(tx, caret);
      }, 'clipboard:cut');
    } else if (includedRanges !== null) {
      runTx((tx) => {
        for (let i = includedRanges.length - 1; i >= 0; i -= 1) {
          sliceDelete(tx, {
            at: {
              anchor: includedRanges[i][0],
              focus: includedRanges[i][1],
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            },
          });
        }
      }, 'clipboard:cut');
    } else {
      runTx((tx) => {
        if (sel.kind === 'text' && !isCollapsedSelection(sel)) {
          const [from, to] = orderedSelectionPoints(sel);
          const parent = from.path.slice(0, -1);
          const node = nodeGet(editor, parent, root);
          if (
            node &&
            isElementNode(node) &&
            editor.state.schema.isInline(node) &&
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
            !editor.state.schema.rootConstraint?.prefix.length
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
          } else sliceDelete(tx, { at: sel });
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
    }
    syncSelectionToDOM();
  };

  return {
    blockReadOnly,
    canHandleDocumentClipboard,
    expandDeco,
    extractCopySlice,
    handleCopy,
    handleCut,
    isForeignClipboardTarget,
    writeCopyPayloadToClipboard,
    writeSliceToClipboardData,
  };
}
