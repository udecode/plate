import {
  childrenGet,
  type Descendant,
  domLeafSpecFacet,
  type Editor,
  EditorHtmlApiPort,
  type ElementNode,
  extractSlice,
  facet,
  getNodeAtDoc,
  hasPlugin,
  inputRuleFacet,
  insertClipboardData,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  marksGet,
  nodeGet,
  nodeKey,
  nodesInsert,
  nodesRemove,
  nodesReplaceChildren,
  nodesSplit,
  type Path,
  type Point,
  pointsBefore,
  pointsStart,
  runReadHooks,
  schemaFacet,
  type Selection,
  selectionGet,
  sliceDelete,
  sliceExportFacet,
  sliceReplace,
  textDeleteAt,
  textInsertAt,
  type TextSelection,
  type Transaction,
  valueGet,
} from '../core';
import {
  getSurfaceClipboard,
  resolvePlainTextNodeEncoder,
} from '../core/clipboard';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { isObj as isRecord } from '../core/plugin-utils';
import {
  CLIPBOARD_FRAGMENT_MIME,
  CLIPBOARD_SLICE_MIME,
  embeddedFragment,
  encodePluginTransferFormats,
  getTransferFormats,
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
  parseClipboardHtmlDoc,
  renderClipboardElement,
} from '../dom/html-clipboard';
import {
  findFirstLeafPath,
  findLastLeafPoint,
  isCollapsedSelection,
  isInlineTypeName,
  isInsideNestedEditorRoot,
  isInteractiveExternalTarget,
  nextSiblingPath,
  orderedSelectionPoints,
  selectionRoot,
  stripReviewMarks,
} from '../dom/input-helpers';
import type {
  InputClipboardContext,
  InputClipboardController,
} from '../dom/input/clipboard-types';
import { inputFeatures } from '../dom/input/features';
import { getDeco, isExcludedCopyBlock } from '../dom/input/points';
import {
  FORM_CONTROL_TAGS,
  isOwnedBlockVoidContentNode,
} from '../dom/selection-writes';
import { serializeEditorNodesToHtml } from './browser-codec';
import { applyRichHtmlPasteInPlace } from './html-insert';
import { listKind } from './list-shared';

const isSafeVal = (v: unknown, depth: number, node = false): boolean => {
  if (depth > 64) return false;
  if (Array.isArray(v)) return !node && v.every((x) => isSafeVal(x, depth + 1));
  if (!isRecord(v)) return !node;
  const text = node && Object.hasOwn(v, 'text');
  if (
    node &&
    (text
      ? typeof v.text !== 'string'
      : typeof v.type !== 'string' ||
        !v.type ||
        !isClipContent(v.children, depth + 1))
  ) {
    return false;
  }
  return Object.keys(v).every(
    (k) =>
      isSafeObjectKey(k) &&
      ((node && (text ? k === 'text' : k === 'type' || k === 'children')) ||
        isSafeVal(v[k], depth + 1))
  );
};
const isClipContent = (v: unknown, depth = 0): v is readonly Descendant[] =>
  Array.isArray(v) && v.length > 0 && v.every((c) => isSafeVal(c, depth, true));

const decodeBuiltInClipboardSlicePayload = (raw: string) =>
  parseFragment(raw, (parsed) => {
    if (!isRecord(parsed) || !Object.keys(parsed).every(isSafeObjectKey)) {
      return null;
    }
    const rec = isRecord(parsed.slice) ? parsed.slice : parsed;
    if (rec !== parsed && !Object.keys(rec).every(isSafeObjectKey)) return null;
    const content = Array.isArray(rec.content) ? rec.content : rec.fragment;
    if (!isClipContent(content)) return null;
    const open = (v: unknown) =>
      typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
    const { records, roots } = rec;
    if (
      (roots !== undefined &&
        (!isRecord(roots) ||
          !Object.entries(roots).every(
            ([k, ns]) => isSafeObjectKey(k) && isClipContent(ns)
          ))) ||
      (records !== undefined && (!isRecord(records) || !isSafeVal(records, 0)))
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

const decodeBuiltInClipboardSlice = (
  dt: Pick<DataTransfer, 'getData'> | null | undefined,
  html?: string
) => {
  const data = typeof dt?.getData === 'function' ? dt : null;
  const raw = data && readFragmentData((t) => data.getData(t));
  const parsed = raw && decodeBuiltInClipboardSlicePayload(raw);
  if (parsed) return parsed;
  const embedded = (html === undefined ? data?.getData('text/html') : html)
    ? embeddedFragment(
        (html === undefined ? data?.getData('text/html') : html) ?? ''
      )
    : null;
  return embedded ? decodeBuiltInClipboardSlicePayload(embedded) : null;
};

const isInlineOrText = (
  n: Descendant,
  isSchemaInline: InputClipboardContext['isSchemaInline']
) =>
  isTextNode(n) ||
  (isElementNode(n) && isInlineTypeName(n.type, isSchemaInline));

const isSinglePlainPara = (
  content: readonly Descendant[],
  isSchemaInline: InputClipboardContext['isSchemaInline'],
  allowP = false
) => {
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

const collectReferencedRoots = (
  nodes: readonly Descendant[],
  allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
) => {
  if (!allRoots) return undefined;
  const out: Record<string, readonly Descendant[]> = {};
  const visit = (list: readonly Descendant[]) => {
    for (const n of list) {
      if (!isElementNode(n)) continue;
      const cr = (n as { readonly childRoots?: unknown }).childRoots;
      if (isRecord(cr)) {
        for (const k of Object.values(cr)) {
          if (
            typeof k === 'string' &&
            Object.hasOwn(allRoots, k) &&
            !Object.hasOwn(out, k)
          ) {
            out[k] = allRoots[k];
            visit(allRoots[k]);
          }
        }
      }
      if (n.children.length) visit(n.children);
    }
  };
  visit(nodes);
  return Object.keys(out).length ? out : undefined;
};

const hasFormControlAncestor = (
  doc: Document,
  editable: Element,
  target: EventTarget,
  mode: 'foreign' | 'widget'
): boolean | null => {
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
};

const CP_ATTR = 'data-editor-dom-coverage-copy-policy';
const EDGE_ATTR = 'data-editor-dom-coverage-edge';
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
type DomClipboardViewReg = Pick<
  InputClipboardContext,
  'editable' | 'getLastInteractedEditable' | 'isDestroyed'
> &
  ClipboardHandlers<keyof ClipboardData>;

const DISPATCHERS = new WeakMap<
  DomClipboardApi,
  { readonly entries: DomClipboardViewReg[]; readonly restore: () => void }
>();
function registerDomClipboardView(
  clipboard: DomClipboardApi,
  entry: DomClipboardViewReg
): () => void {
  let d = DISPATCHERS.get(clipboard);
  if (!d) {
    const restore: Array<() => void> = [];
    const entries: DomClipboardViewReg[] = [];
    const pick = () => {
      let connected: DomClipboardViewReg | null = null;
      let any: DomClipboardViewReg | null = null;
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const c = entries[i];
        if (c.isDestroyed()) continue;
        if (c.getLastInteractedEditable() === c.editable) return c;
        if (!connected && c.editable.isConnected) connected = c;
        any ??= c;
      }
      return connected ?? any;
    };
    const wrap = <K extends keyof ClipboardData>(key: K) => {
      const api = clipboard as DomClipboardApi<K>;
      const orig = api[key];
      if (key !== 'readSlice' && typeof orig !== 'function') return;
      const wrapped = (data?: ClipboardData[K]) => {
        const active = pick();
        if (active) {
          const handler = active[key] as (
            d?: ClipboardData[K],
            fb?: (d?: ClipboardData[K]) => unknown
          ) => unknown;
          return handler(data, orig);
        }
        return typeof orig === 'function'
          ? orig(data)
          : key === 'readSlice'
            ? { kind: 'empty' }
            : undefined;
      };
      api[key] = wrapped;
      restore.push(() => {
        if (api[key] === wrapped) api[key] = orig;
      });
    };
    wrap('writeSelection');
    wrap('insertData');
    wrap('readSlice');
    d = { entries, restore: () => restore.forEach((fn) => fn()) };
    DISPATCHERS.set(clipboard, d);
  }
  d.entries.push(entry);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const cur = DISPATCHERS.get(clipboard);
    const idx = cur?.entries.indexOf(entry) ?? -1;
    if (cur && idx !== -1) cur.entries.splice(idx, 1);
    if (cur && !cur.entries.length) {
      cur.restore();
      DISPATCHERS.delete(clipboard);
    }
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
    isSchemaInline,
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

  const enrichVoid = (node: Descendant): Descendant => {
    if (isTextNode(node)) return node;
    if (ctx.isVoidBlock(node)) {
      if (
        node.children
          .map((c) => (isTextNode(c) ? c.text : ''))
          .join('')
          .replaceAll('\uFEFF', '')
          .trim()
      ) {
        return node;
      }
      const readDom = (live: ElementNode) => {
        const k = nodeKey(editor, live, root);
        return k === null
          ? ''
          : (
              editable.querySelector(
                `[data-widget-key="${k}"], [data-editor-node-key="${k}"], [data-node-key="${k}"]`
              )?.textContent ?? ''
            )
              .replaceAll('\uFEFF', '')
              .trim();
      };
      const matches = (cand: ElementNode) =>
        cand.type === node.type &&
        Object.entries(node).every(
          ([k, v]) =>
            k === 'children' || k === 'id' || k === 'type' || cand[k] === v
        );
      const sel = getActiveSelection();
      const vp = sel ? ctx.findEnclosingVoidPath(sel.anchor.path) : null;
      const cur = vp ? ctx.readNode(vp) : null;
      const walk = (list: readonly Descendant[]): string => {
        for (const n of list) {
          if (!isElementNode(n)) continue;
          const hit =
            (ctx.isVoidBlock(n) && matches(n) && readDom(n)) ||
            walk(n.children);
          if (hit) return hit;
        }
        return '';
      };
      const live =
        (cur && isElementNode(cur) && matches(cur) && readDom(cur)) ||
        walk(childrenGet(editor, root));
      return live ? { ...node, children: [{ text: live }] } : node;
    }
    let changed = false;
    const children = node.children.map((ch) => {
      const next = enrichVoid(ch);
      if (next !== ch) changed = true;
      return next;
    });
    return changed ? { ...node, children } : node;
  };

  const serializePlainText = (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
    activeRoot = root ?? 'main'
  ): string => {
    const encodeNode = resolvePlainTextNodeEncoder(
      editor,
      nodes,
      activeRoot,
      allRoots
    );
    const posInt = (v: unknown) =>
      typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : null;
    const serNode = (
      n: Descendant,
      parent: ElementNode | null,
      path: readonly number[]
    ): string => {
      if (isTextNode(n)) return n.text;
      const enc = encodeNode?.(n, parent, path);
      if (enc !== undefined) return enc;
      const cr = (n as { readonly childRoots?: unknown }).childRoots;
      if (isRecord(cr) && allRoots) {
        const parts = Object.values(cr).flatMap((r) =>
          typeof r === 'string' &&
          Object.hasOwn(allRoots, r) &&
          allRoots[r].length
            ? [serializePlainText(allRoots[r], allRoots, r)]
            : []
        );
        if (parts.length) return parts.join('\n');
      }
      if (ctx.isTableRowNode(n)) {
        return n.children.map((c, i) => serNode(c, n, [...path, i])).join('\t');
      }
      if (ctx.isTableGridNode(n)) {
        const rows = n.children.map((c, i) => serNode(c, n, [...path, i]));
        return rows.length ? `${rows.join('\n')}\n` : '';
      }
      return n.children.some(
        (c) => isElementNode(c) && !isInlineTypeName(c.type, isSchemaInline)
      )
        ? serList(n.children, n, path)
        : n.children.map((c, i) => serNode(c, n, [...path, i])).join('');
    };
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

  const tableCtx = () => ({ ...ctx, collectReferencedRoots });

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
    const display = slice.content.map(enrichVoid);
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
      // ignore restricted custom MIME types
    }
    clipboardData.setData(
      'text/html',
      attachFragmentMetadataToHtml(
        serializeEditorNodesToHtml(
          editor,
          inlinePara?.children ?? display,
          inlinePara ? [0] : [],
          {
            renderFallback: (el, path) =>
              renderClipboardElement(editor, el, path),
            serializeTable: (el, path, renderKids) =>
              inputFeatures(editor).table?.serializeTableClipboardHtml(
                el,
                path,
                renderKids
              ),
          }
        ),
        encoded,
        'x-editor-fragment',
        !!inlinePara
      )
    );
    clipboardData.setData(
      'text/plain',
      serializePlainText(
        display,
        slice.roots ?? valueGet(editor).roots,
        root ?? 'main'
      ).replaceAll('\uFEFF', '')
    );
    encodePluginTransferFormats(editor, clipboardData, slicePayload);
    return true;
  };

  const writeCopyPayloadToClipboard = (dt: DataTransfer | null) => {
    const slice = dt ? extractCopySlice() : null;
    return Boolean(
      slice?.content.length && writeSliceToClipboardData(dt, slice)
    );
  };
  const getIncludedCutRanges = (
    sel: ReturnType<typeof selectionGet> | undefined = getActiveSelection()
  ) => {
    if (!sel || sel.kind !== 'text' || isCollapsedSelection(sel)) return null;
    const [from, to] = orderedSelectionPoints(sel);
    return collectCutRanges(childrenGet(editor, root), from, to);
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
    if (!writeCopyPayloadToClipboard(event.clipboardData)) return;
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
            tryDecodePluginTransferFormats(dt)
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
        const base = extractCopySlice(selectionRoot(rawSel));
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
        writeSliceToClipboardData(dt, resolved);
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

  const editorSupportsRichHtml = () =>
    editor.state.schema.nodes.size > 0 ||
    facet(editor, domLeafSpecFacet).length > 0 ||
    facet(editor, schemaFacet).length > 0;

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
    const storedMarks = marksGet(editor);
    if (lines.length > 1) {
      runTx(
        (tx) => {
          let curPt = isRange
            ? deleteSelectionInTx(tx, activeSel, 'replace')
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
              nodesSplit(
                tx,
                splitInline
                  ? {
                      at: blockPath,
                      position: (parentPath.at(-1) ?? 0) + 1,
                      root,
                    }
                  : { at: curPt.path, position: curPt.offset, root }
              );
              const nextBlockPath = nextSiblingPath(blockPath);
              const nextBlock = getNodeAtDoc(
                tx.getValue(),
                nextBlockPath,
                root
              );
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
                curPt = ctx.insertTextWithStoredMarks(
                  tx,
                  curPt,
                  line,
                  storedMarks
                );
              } else {
                textInsertAt(tx, curPt, line, root);
                curPt = {
                  offset: curPt.offset + line.length,
                  path: curPt.path,
                };
              }
            }
          }
          ctx.commitCollapsedSelection(tx, curPt);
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
      return;
    }
    if (!skipInputRules && ctx.runInputRules(targetPt, 'paste', normalized)) {
      ctx.maybeScrollForSoftKeyboard();
      return;
    }
    if (storedMarks !== null) {
      runTx(
        (tx) => {
          ctx.insertTextWithStoredMarks(
            tx,
            isRange
              ? deleteSelectionInTx(tx, activeSel, 'replace')
              : (basePt as Point),
            normalized,
            storedMarks
          );
        },
        ORIGIN_PASTE,
        false
      );
    } else {
      ctx.commitInsertText(normalized, ORIGIN_PASTE, false, activeSel, basePt);
    }
  };

  const applyParsedHtmlSlice = (
    html: string,
    targetSelection?: Selection | null
  ): boolean => {
    const parseSliceFn = editor.getPort(EditorHtmlApiPort)?.parseSlice as
      | ((s: string) => {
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
      const parsed = parseSliceFn(prepared);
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
      return true;
    } catch {
      return false;
    }
  };

  const isPlainHtml = (
    html: string,
    text: string,
    supportsRich: boolean
  ): boolean => {
    if (!text) return false;
    if (
      html.length > 5 * 1024 * 1024 ||
      !supportsRich ||
      !/<[a-z!/]/i.test(html)
    ) {
      return true;
    }
    try {
      const body = parseClipboardHtmlDoc(doc, html)?.body;
      if (body) {
        const bt = body.textContent ?? '';
        if (
          (body.children.length === 0 && bt === text) ||
          (!bt.trim() &&
            !body.querySelector('img, hr, table, iframe, video, audio, svg'))
        ) {
          return true;
        }
      }
    } catch {
      // ignore DOM parse failures on plain HTML check
    }
    return false;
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
    if (html && supportsRich && !isPlainHtml(html, text, supportsRich)) {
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
    collectReferencedRoots,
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
    tryToggleTableMultiCellMark: (markKey, rawSel) =>
      inputFeatures(editor).table?.tryToggleTableMultiCellMark(
        tableCtx(),
        markKey,
        rawSel
      ) ?? false,
    writeCopyPayloadToClipboard,
    writeSliceToClipboardData,
  };
}
