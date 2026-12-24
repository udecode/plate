import {
  type Descendant,
  type Editor,
  EditorHtmlApiPort,
  type ElementNode,
  extractSlice,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  type TextSelection,
  type Transaction,
  marksGet,
  sliceReplace,
  textInsertAt,
  valueGet,
  childrenGet,
  nodeGet,
  nodeKey,
  selectionGet,
  nodesInsert,
  nodesSplit,
} from '../core';
import { getTransferFormats } from '../core/editor-plugins';
import { reportTransferError } from '../core/transfer-formats';
import {
  isClipboardNode,
  parseClipboardHtmlDoc,
  renderClipboardElement,
} from '../dom/html-clipboard';
import {
  findFirstLeafPath,
  findLastLeafPoint,
  isCollapsedSelection,
  isInlineTypeName,
  isInsideNestedEditorRoot,
  nextSiblingPath,
  stripReviewMarks,
} from '../dom/input-helpers';
import type { InputClipboardContext } from '../dom/input/clipboard-types';
import { inputFeatures } from '../dom/input/features';
import type { InputHandlers } from '../dom/input/handler-types';
import { getDeco, isExcludedCopyBlock } from '../dom/input/points';
import { FORM_CONTROL_TAGS } from '../dom/selection-writes';
import {
  listKind,
  resolvePluginFormats,
  serializeEditorNodesToHtml,
} from './clipboard-codec';
import { applyRichHtmlPasteInPlace } from './html-insert';

export function encodePluginTransferFormats(
  editor: Editor,
  clipboardData: Pick<DataTransfer, 'setData'>,
  slicePayload: {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  }
): void {
  const written = new Set<string>();
  for (const { context, format: fmt } of getTransferFormats(editor)) {
    if (
      typeof fmt.encode !== 'function' ||
      !fmt.mimeType ||
      written.has(fmt.mimeType)
    ) {
      continue;
    }
    try {
      const result = fmt.encode({ ...context, slice: slicePayload });
      if (typeof result === 'string' && result) {
        clipboardData.setData(fmt.mimeType, result);
        written.add(fmt.mimeType);
      }
    } catch (error) {
      reportTransferError(error);
    }
  }
}

const isInlineOrText = (
  n: Descendant,
  isSchemaInline: InputClipboardContext['isSchemaInline']
): boolean =>
  isTextNode(n) ||
  (isElementNode(n) && isInlineTypeName(n.type, isSchemaInline));

const isSinglePlainPara = (
  content: readonly Descendant[],
  isSchemaInline: InputClipboardContext['isSchemaInline'],
  allowP = false
): boolean => {
  const first = content.length === 1 ? content[0] : null;
  return Boolean(
    first &&
    isElementNode(first) &&
    (first.type === 'paragraph' || (allowP && first.type === 'p')) &&
    !first.listType &&
    !first.listStyleType &&
    !first.align &&
    first.indent === undefined &&
    first.children.length > 0 &&
    first.children.every((c) => isInlineOrText(c, isSchemaInline))
  );
};

function findLiveVoidDomText(
  ctx: InputClipboardContext,
  voidNode: ElementNode
): string {
  const existing = voidNode.children
    .map((c) => (isTextNode(c) ? c.text : ''))
    .join('')
    .replaceAll('\uFEFF', '')
    .trim();
  if (existing) return existing;
  const readDom = (live: ElementNode): string => {
    const key = nodeKey(ctx.editor, live, ctx.root);
    if (key === null) return '';
    const k = String(key);
    const el = ctx.editable.querySelector(
      `[data-widget-key="${k}"], [data-editor-node-key="${k}"], [data-node-key="${k}"]`
    );
    return (el?.textContent ?? '').replaceAll('\uFEFF', '').trim();
  };
  const matches = (cand: ElementNode): boolean =>
    cand.type === voidNode.type &&
    Object.entries(voidNode).every(
      ([k, v]) =>
        k === 'children' || k === 'id' || k === 'type' || cand[k] === v
    );
  const sel = ctx.getActiveSelection();
  const vp = sel ? ctx.findEnclosingVoidPath(sel.anchor.path) : null;
  const cur = vp ? ctx.readNode(vp) : null;
  if (cur && isElementNode(cur) && matches(cur)) {
    const t = readDom(cur);
    if (t) return t;
  }
  const walk = (nodes: readonly Descendant[]): string => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      const hit =
        (ctx.isVoidBlock(n) && matches(n) && readDom(n)) || walk(n.children);
      if (hit) return hit;
    }
    return '';
  };
  return walk(childrenGet(ctx.editor, ctx.root));
}

export function enrichVoidNodesForClipboardDisplay(
  ctx: InputClipboardContext,
  node: Descendant
): Descendant {
  if (isTextNode(node)) return node;
  if (ctx.isVoidBlock(node)) {
    const live = findLiveVoidDomText(ctx, node);
    return live ? { ...node, children: [{ text: live }] } : node;
  }
  let changed = false;
  const children = node.children.map((ch) => {
    const next = enrichVoidNodesForClipboardDisplay(ctx, ch);
    if (next !== ch) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

export const serializeRichNodesList = (
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path
): string =>
  serializeEditorNodesToHtml(editor, nodes, basePath, {
    renderFallback: (el, path) => renderClipboardElement(editor, el, path),
    serializeTable: (el, path, renderKids) =>
      inputFeatures(editor).table?.serializeTableClipboardHtml(
        el,
        path,
        renderKids
      ),
  });

export function replaceClipboardSlice(
  ctx: InputClipboardContext,
  slice: unknown,
  targetSelection?: Selection | null
) {
  const { ORIGIN_PASTE, editor, root, runCmdMw } = ctx;
  const opts = { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] };
  editor.tx(() => {
    runCmdMw('replaceSlice', { slice }, (resolved) => {
      const rec = resolved as { readonly slice?: any } & Record<
        string,
        unknown
      >;
      const nextSlice = rec && 'slice' in rec ? rec.slice : slice;
      return editor.tx((tx) => {
        const curSel = targetSelection ?? selectionGet(editor);
        const expanded =
          curSel?.kind === 'text' &&
          !(
            curSel.anchor.offset === curSel.focus.offset &&
            curSel.anchor.path.length === curSel.focus.path.length &&
            curSel.anchor.path.every((v, i) => v === curSel.focus.path[i])
          )
            ? getDeco()?.del(
                (i) => ctx.slotView.getBlockElement(i),
                (i) => childrenGet(editor, root)[i] ?? null,
                curSel,
                true,
                false
              )
            : null;
        if (expanded) {
          tx.setSelection({
            ...expanded,
            ...(root !== undefined ? { root } : {}),
          });
        } else if (targetSelection) {
          tx.setSelection(targetSelection);
        }
        sliceReplace(tx, nextSlice, root !== undefined ? { root } : undefined);
      }, opts);
    });
  }, opts);
}

export function serializeCopyPlainText(
  ctx: InputClipboardContext,
  nodes: readonly Descendant[],
  allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  activeRootName: string = ctx.root ?? 'main'
): string {
  const { editor, isSchemaInline, isTableGridNode, isTableRowNode } = ctx;
  const encoders = new Map<
    string,
    (c: Record<string, unknown>) => string | null | undefined
  >();
  for (const entry of editor.kit.pluginsOrdered) {
    const nodeType =
      (entry.handle.spec as { node?: { type?: string } }).node?.type ??
      entry.key;
    const encode = (
      resolvePluginFormats(entry, {
        editor,
        name: entry.key,
        schema: { type: nodeType },
      })?.plainText as
        | { encode?: (c: Record<string, unknown>) => string | null | undefined }
        | undefined
    )?.encode;
    if (typeof encode === 'function' && nodeType && !encoders.has(nodeType)) {
      encoders.set(nodeType, encode);
    }
  }
  const copyDoc = { children: nodes, ...(allRoots ? { roots: allRoots } : {}) };
  const serNode = (
    n: Descendant,
    parent: ElementNode | null,
    path: readonly number[]
  ): string => {
    if (isTextNode(n)) return n.text;
    const encoder = encoders.get(n.type);
    if (encoder) {
      try {
        const out = encoder({
          document: copyDoc,
          editor,
          node: n,
          parent,
          path,
          root: activeRootName,
        });
        if (typeof out === 'string') return out;
      } catch {
        // Fall through
      }
    }
    const { childRoots } = n as { readonly childRoots?: unknown };
    if (
      childRoots &&
      typeof childRoots === 'object' &&
      !Array.isArray(childRoots) &&
      allRoots
    ) {
      const parts = Object.values(
        childRoots as Record<string, unknown>
      ).flatMap((r) =>
        typeof r === 'string' &&
        Object.hasOwn(allRoots, r) &&
        allRoots[r].length
          ? [serializeCopyPlainText(ctx, allRoots[r], allRoots, r)]
          : []
      );
      if (parts.length) return parts.join('\n');
    }
    if (isTableRowNode(n)) {
      return n.children.map((c, i) => serNode(c, n, [...path, i])).join('\t');
    }
    if (isTableGridNode(n)) {
      const rows = n.children.map((c, i) => serNode(c, n, [...path, i]));
      return rows.length ? `${rows.join('\n')}\n` : '';
    }
    return n.children.some(
      (c) => isElementNode(c) && !isInlineTypeName(c.type, isSchemaInline)
    )
      ? serList(n.children, n, path)
      : n.children.map((c, i) => serNode(c, n, [...path, i])).join('');
  };
  const posInt = (v: unknown) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : null;
  const serList = (
    listNodes: readonly Descendant[],
    parent: ElementNode | null,
    parentPath: readonly number[]
  ): string => {
    const counters = new Map<
      number,
      { listId: string | null; ordinal: number }
    >();
    return listNodes
      .map((n, idx) => {
        const body = serNode(n, parent, [...parentPath, idx]);
        const kind = isElementNode(n) ? listKind(n) : null;
        if (!kind || !isElementNode(n)) {
          counters.clear();
          return body;
        }
        const depth = Math.max(
          0,
          (typeof n.indent === 'number' && n.indent >= 1
            ? Math.floor(n.indent)
            : 1) - 1
        );
        for (const k of counters.keys()) if (k > depth) counters.delete(k);
        let marker =
          kind === 'task' ? `- [${n.checked === true ? 'x' : ' '}]` : '-';
        if (kind === 'numbered') {
          const listId =
            typeof n.listId === 'string' && n.listId ? n.listId : null;
          const prev = counters.get(depth);
          const ordinal =
            posInt(n.listRestart) ??
            (prev?.listId === listId
              ? prev.ordinal + 1
              : (posInt(n.listStart) ?? 1));
          counters.set(depth, { listId, ordinal });
          marker = `${ordinal}.`;
        }
        return `${'  '.repeat(depth)}${marker} ${body}`;
      })
      .join('\n');
  };
  return serList(nodes, null, []);
}

const CP_ATTR = 'data-editor-dom-coverage-copy-policy';
const EDGE_ATTR = 'data-editor-dom-coverage-edge';

export function isBlockExcludedFromCopy(
  ctx: InputClipboardContext,
  blockIdx: number
): boolean {
  if (isExcludedCopyBlock(ctx.editor, ctx.root, blockIdx)) {
    return true;
  }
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
}

export function collectIncludedCutRanges(
  ctx: InputClipboardContext,
  rootChildren: readonly Descendant[],
  from: Point,
  to: Point
): ReadonlyArray<readonly [Point, Point]> | null {
  const start = from.path[0] ?? 0;
  const end = to.path[0] ?? start;
  let anyExcluded = false;
  const excluded: boolean[] = [];
  for (let i = start; i <= end; i += 1) {
    const ex = isBlockExcludedFromCopy(ctx, i);
    excluded.push(ex);
    if (ex) anyExcluded = true;
  }
  if (!anyExcluded) return null;
  const ranges: Array<readonly [Point, Point]> = [];
  let runStart = -1;
  const flushRun = (runEnd: number) => {
    if (runStart < 0) return;
    const firstBlock = rootChildren[runStart];
    const lastBlock = rootChildren[runEnd];
    if (firstBlock && lastBlock) {
      const a: Point =
        runStart === start
          ? from
          : isElementNode(firstBlock)
            ? {
                offset: 0,
                path: findFirstLeafPath(firstBlock.children, [runStart]),
              }
            : { offset: 0, path: [runStart] };
      const b: Point =
        runEnd === end ? to : findLastLeafPoint(lastBlock, [runEnd]);
      ranges.push([a, b]);
    }
    runStart = -1;
  };
  for (let i = start; i <= end; i += 1) {
    if (excluded[i - start]) flushRun(i - 1);
    else if (runStart < 0) runStart = i;
  }
  flushRun(end);
  return ranges;
}

export function extractCoverageFilteredCopySlice(
  ctx: InputClipboardContext,
  rootChildren: readonly Descendant[],
  from: Point,
  to: Point,
  collectReferencedRoots: (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Record<string, readonly Descendant[]> | undefined
) {
  const ranges = collectIncludedCutRanges(ctx, rootChildren, from, to);
  if (!ranges) return undefined;
  const kept: Descendant[] = [];
  for (const [a, b] of ranges) {
    kept.push(
      ...extractSlice(rootChildren, a, b, ctx.editor.kit.schema).fragment.map(
        stripReviewMarks
      )
    );
  }
  if (!kept.length) return null;
  const roots = collectReferencedRoots(kept, valueGet(ctx.editor).roots);
  return {
    content: kept,
    openEnd: 0,
    openStart: 0,
    ...(roots ? { roots } : {}),
  };
}

export function isPlainHtmlPayload(
  doc: Document,
  html: string,
  text: string,
  supportsRichHtml: boolean
): boolean {
  if (!text) return false;
  if (
    html.length > 5 * 1024 * 1024 ||
    !supportsRichHtml ||
    !/<[a-z!/]/i.test(html)
  ) {
    return true;
  }
  try {
    const body = parseClipboardHtmlDoc(doc, html)?.body;
    if (body) {
      const bodyText = body.textContent ?? '';
      if (
        (body.children.length === 0 && bodyText === text) ||
        (!bodyText.trim() &&
          !body.querySelector('img, hr, table, iframe, video, audio, svg'))
      ) {
        return true;
      }
    }
  } catch {
    // Fall through
  }
  return false;
}

function applyParsedHtmlSlice(
  ctx: InputClipboardContext,
  html: string,
  targetSelection?: Selection | null
): boolean {
  const { editor, isSchemaInline, syncSelectionToDOM } = ctx;
  const parseSliceFn = editor.getPort(EditorHtmlApiPort)?.parseSlice as
    | ((source: string) => {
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
    const preparedHtml = /src\s*=\s*["']?blob:/i.test(html)
      ? html.replace(
          /\bsrc\s*=\s*(?:"(blob:[^"]+)"|'(blob:[^']+)'|(blob:[^\s>]+))/gi,
          (_m, d?: string, s?: string, u?: string) => {
            const token = `https://editor-blob-image.invalid/${blobMap.size}`;
            blobMap.set(token, d ?? s ?? u ?? '');
            return `src="${token}"`;
          }
        )
      : html;
    const parsed = parseSliceFn(preparedHtml);
    if (!parsed?.ok || !parsed.slice?.content?.length) return false;
    const restoreBlobs = (list: readonly Descendant[]): Descendant[] =>
      list.map((n) => {
        if (!isElementNode(n)) return n;
        const restored =
          typeof n.url === 'string' ? blobMap.get(n.url) : undefined;
        return {
          ...n,
          ...(restored ? { url: restored } : {}),
          children: restoreBlobs(n.children),
        };
      });
    const rawSlice = blobMap.size
      ? { ...parsed.slice, content: restoreBlobs(parsed.slice.content) }
      : parsed.slice;
    const finalSlice =
      isSinglePlainPara(rawSlice.content ?? [], isSchemaInline) &&
      !rawSlice.openStart &&
      !rawSlice.openEnd
        ? { ...rawSlice, openEnd: 1, openStart: 1 }
        : rawSlice;
    replaceClipboardSlice(ctx, finalSlice, targetSelection);
    syncSelectionToDOM();
    return true;
  } catch {
    return false;
  }
}

export const createPasteTaggedEditor: InputHandlers['createPasteTaggedEditor'] =
  (editor, origin) =>
    Object.create(editor, {
      tx: {
        value: (
          fn: (tx: Transaction) => void,
          opts?: Parameters<Editor['tx']>[1]
        ) => {
          const prev = opts?.tags;
          const arr = typeof prev === 'string' ? [prev] : prev ? [...prev] : [];
          if (!arr.includes('paste')) arr.push('paste');
          return editor.tx(fn, {
            ...opts,
            origin:
              opts?.origin && opts.origin !== 'dom:paste-html'
                ? opts.origin
                : origin,
            tags: arr,
          });
        },
      },
    }) as Editor;

export const handleRichHtmlPaste: InputHandlers['handleRichHtmlPaste'] = (
  ctx,
  html,
  text,
  commitPlainTextPaste,
  captured
) => {
  if (
    !captured &&
    (/src\s*=\s*["']?blob:/i.test(html) ||
      /(?:data-(?:editor-html|schema)-|class="editor-(?:image|media-embed)")/.test(
        html
      )) &&
    applyParsedHtmlSlice(ctx, html)
  ) {
    return;
  }
  const boundSession = captured?.boundSession ?? ctx.editor.getSession();
  const boundEpoch =
    captured?.boundEpoch ?? (boundSession as { readonly epoch: number }).epoch;
  const boundDocVersion =
    captured?.boundDocVersion ?? ctx.editor.state.docVersion;
  const boundSelection =
    captured !== undefined ? captured.boundSelection : ctx.getActiveSelection();
  const fallbackPoint = captured?.fallbackPoint ??
    ctx.getActiveTextPoint() ?? { offset: 0, path: [0, 0] };
  const canCommit = () =>
    !ctx.isDestroyed() &&
    !ctx.isReadOnly() &&
    ctx.isSessionBound(boundSession, boundEpoch) &&
    ctx.editor.state.docVersion === boundDocVersion;
  if (!canCommit() || applyParsedHtmlSlice(ctx, html, boundSelection)) return;
  const res = applyRichHtmlPasteInPlace({
    boundDocVersion,
    boundEpoch,
    boundSelection,
    boundSession,
    deleteRange: (tx, sel) => ctx.deleteSelectionInTx(tx, sel, 'replace'),
    editor: createPasteTaggedEditor(ctx.editor, ctx.ORIGIN_PASTE),
    fallbackPoint,
    html,
    isCancelled: () => ctx.isDestroyed() || ctx.isReadOnly(),
    root: ctx.root,
  });
  if (!res.applied && !res.cancelled && !res.vetoed && text && canCommit()) {
    commitPlainTextPaste(text, boundSelection, fallbackPoint);
  }
};

export const commitMultilinePlainTextPasteRich: InputHandlers['commitMultilinePlainTextPasteRich'] =
  (ctx, lines, activeSel, isRange, basePt) => {
    const {
      ORIGIN_PASTE,
      commitCollapsedSelection,
      deleteSelectionInTx,
      editor,
      insertTextWithStoredMarks,
      isSchemaInline,
      root,
      runTx,
    } = ctx;
    const storedMarks = marksGet(editor);
    runTx(
      (tx) => {
        let curPt = isRange
          ? deleteSelectionInTx(tx, activeSel as TextSelection, 'replace')
          : (basePt as Point);
        for (let i = 0; i < lines.length; i += 1) {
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
              nodesSplit(tx, {
                at: blockPath,
                position: (parentPath.at(-1) ?? 0) + 1,
                root,
              });
            } else {
              nodesSplit(tx, { at: curPt.path, position: curPt.offset, root });
            }
            const nextBlockPath = nextSiblingPath(blockPath);
            const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
            if (
              nextBlock &&
              isElementNode(nextBlock) &&
              !nextBlock.children.length
            ) {
              nodesInsert(tx, [{ text: '' }], {
                at: [...nextBlockPath, 0],
                root,
              });
            }
            curPt = { offset: 0, path: [...nextBlockPath, 0] };
          }
          const line = lines[i];
          if (line) {
            if (storedMarks !== null) {
              curPt = insertTextWithStoredMarks(tx, curPt, line, storedMarks);
            } else {
              textInsertAt(
                tx,
                { offset: curPt.offset, path: curPt.path },
                line,
                root
              );
              curPt = { offset: curPt.offset + line.length, path: curPt.path };
            }
          }
        }
        commitCollapsedSelection(tx, curPt);
        if (storedMarks !== null) {
          const finalLeaf = getNodeAtDoc(tx.getValue(), curPt.path, root);
          if (!finalLeaf || !isTextNode(finalLeaf) || !finalLeaf.text) {
            tx.setStoredMarks(storedMarks);
          }
        }
      },
      ORIGIN_PASTE,
      false
    );
  };

export const normalizeBuiltInPasteSliceRich: InputHandlers['normalizeBuiltInPasteSliceRich'] =
  (ctx, builtInSlice, targetPtForPaste, text, commitPlainTextPaste) => {
    const {
      hasCmdMw,
      isSchemaInline,
      isTableCellNode,
      isTextOnlyCellNode,
      isVoidBlock,
      readNode,
      resolveBlockPathForPoint,
    } = ctx;
    const inlineOrText = (n: Descendant) => isInlineOrText(n, isSchemaInline);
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
        builtInSlice.content.every(inlineOrText) ||
        (builtInSlice.content.length === 1 &&
          builtInSlice.openStart > 0 &&
          builtInSlice.openEnd > 0 &&
          isElementNode(builtInSlice.content[0]) &&
          !isVoidBlock(builtInSlice.content[0]) &&
          !isInlineTypeName(builtInSlice.content[0].type, isSchemaInline) &&
          builtInSlice.content[0].children.every(inlineOrText));
      if (!canLandInline) {
        if (text) commitPlainTextPaste(text);
        return { handled: true, slice: builtInSlice };
      }
    }
    const isTargetNonEmptyPara = Boolean(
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
    return {
      handled: false,
      slice:
        isSinglePlainPara(builtInSlice.content, isSchemaInline, true) &&
        isTargetNonEmptyPara &&
        !builtInSlice.openStart &&
        !builtInSlice.openEnd
          ? { ...builtInSlice, openEnd: 1, openStart: 1 }
          : builtInSlice,
    };
  };

export const collectReferencedRootsRich: InputHandlers['collectReferencedRootsRich'] =
  (nodes, allRoots) => {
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
        if (n.children.length) visit(n.children);
      }
    };
    visit(nodes);
    return Object.keys(collected).length ? collected : undefined;
  };

export function hasFormControlAncestor(
  doc: Document,
  editable: Element,
  target: EventTarget,
  mode: 'foreign' | 'widget'
): boolean | null {
  for (
    let cur: Node | null = isClipboardNode(doc, target) ? target : null;
    cur && cur !== editable;
    cur = cur.parentNode
  ) {
    if (cur.nodeType !== 1) continue;
    const el = cur as Element;
    if (FORM_CONTROL_TAGS.has(el.tagName)) return true;
    if (mode === 'widget') {
      if (el.getAttribute('data-editor') === 'true') return true;
    } else {
      if (el.hasAttribute('data-foreign-surface')) return true;
      if (el.getAttribute('data-editor-void') === 'true') return false;
    }
  }
  return null;
}

export const isForeignWidgetClipboardTargetRich: InputHandlers['isForeignWidgetClipboardTargetRich'] =
  (ctx, target, surfaceEntry) => {
    if (
      surfaceEntry.kind !== 'foreign-widget' ||
      isInsideNestedEditorRoot(ctx.editable, target) ||
      ctx.getEditableActiveElement() !== ctx.editable ||
      !target ||
      hasFormControlAncestor(ctx.doc, ctx.editable, target, 'widget')
    ) {
      return true;
    }
    const rawSel = selectionGet(ctx.editor);
    return !(
      rawSel &&
      (rawSel.kind !== 'text' || !isCollapsedSelection(rawSel))
    );
  };

export const extractCollapsedVoidCopySliceRich: InputHandlers['extractCollapsedVoidCopySliceRich'] =
  (ctx, sel, targetRoot) => {
    const read = (p: Path) => nodeGet(ctx.editor, p, targetRoot);
    let voidPath: Path | null = null;
    for (let len = 1; len <= sel.anchor.path.length; len += 1) {
      const prefix = sel.anchor.path.slice(0, len);
      const n = read(prefix);
      if (n && isElementNode(n) && ctx.isVoidBlock(n)) {
        voidPath = prefix;
        break;
      }
    }
    const voidNode = voidPath ? read(voidPath) : null;
    if (!voidPath || !voidNode) return null;
    let wrapped: Descendant = voidNode;
    const depth = Math.max(0, voidPath.length - 1);
    for (let d = depth; d >= 1; d -= 1) {
      const ancestor = read(voidPath.slice(0, d));
      if (ancestor && isElementNode(ancestor)) {
        wrapped = { ...ancestor, children: [wrapped] };
      }
    }
    const content = [stripReviewMarks(wrapped)];
    const roots = collectReferencedRootsRich(
      content,
      valueGet(ctx.editor).roots
    );
    return {
      content,
      openEnd: depth,
      openStart: depth,
      ...(roots ? { roots } : {}),
    };
  };
