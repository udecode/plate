import {
  childrenGet,
  type Descendant,
  domLeafSpecFacet,
  type Editor,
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
  nodeKey,
  nodesRemove,
  nodesReplaceChildren,
  type Path,
  type Point,
  ReplaceSlice,
  runReadHooks,
  schemaFacet,
  type Selection,
  selectionGet,
  sliceDelete,
  sliceExportFacet,
  textDeleteAt,
  type TextSelection,
  type Transaction,
  valueGet,
  writeClipboardSlice,
} from '../core';
import {
  getSurfaceClipboard,
  readClipboardSlice,
  resolvePlainTextNodeEncoder,
} from '../core/clipboard';
import { hasCommandOverrides } from '../core/command';
import { insertPlainPasteText } from '../core/commands';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { isObj } from '../core/plugin-utils';
import {
  CLIPBOARD_SLICE_MIME,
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
  ClipboardSlice,
  InputClipboardContext,
  InputClipboardController,
} from '../dom/input/clipboard-types';
import { inputFeatures } from '../dom/input/features';
import { getDeco, isExcludedCopyBlock } from '../dom/input/points';
import {
  FORM_CONTROL_TAGS,
  isOwnedBlockVoidContentNode,
} from '../dom/selection-writes';
import { serializeClipboardHtml } from './browser-codec';

const CP = 'data-editor-dom-coverage-copy-policy';
const EDGE = 'data-editor-dom-coverage-edge';
const toSlice = (raw: unknown): ClipboardSlice | null => {
  if (!isObj(raw)) return null;
  const r = isObj(raw.slice) ? raw.slice : raw;
  const c = Array.isArray(r.content) ? r.content : r.fragment;
  if (!Array.isArray(c) || !c.length) return null;
  const o = (v: unknown) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
  return {
    content: c as readonly Descendant[],
    openEnd: o(r.openEnd),
    openStart: o(r.openStart),
    ...(isObj(r.records) && { records: r.records }),
    ...(isObj(r.roots) && {
      roots: r.roots as Readonly<Record<string, readonly Descendant[]>>,
    }),
  };
};
const decodePayload = (raw: string) =>
  parseFragment(raw, (p) => toSlice(p), true);

const collectRoots = (
  nodes: readonly Descendant[],
  all?: Readonly<Record<string, readonly Descendant[]>>
) => {
  if (!all) return undefined;
  const out: Record<string, readonly Descendant[]> = {};
  const walk = (list: readonly Descendant[]) => {
    for (const n of list) {
      if (!isElementNode(n)) continue;
      const cr = (n as { childRoots?: unknown }).childRoots;
      if (isObj(cr)) {
        for (const k of Object.values(cr)) {
          if (
            typeof k === 'string' &&
            isSafeObjectKey(k) &&
            Object.hasOwn(all, k) &&
            !Object.hasOwn(out, k)
          ) {
            walk((out[k] = all[k]));
          }
        }
      }
      if (n.children.length) walk(n.children);
    }
  };
  walk(nodes);
  return Object.keys(out).length ? out : undefined;
};

const ptBefore = (tx: Transaction, p: Path, r?: string): Point | null => {
  for (let d = p.length - 1; d >= 0; d -= 1) {
    if (p[d] > 0) {
      const pr = [...p.slice(0, d), p[d] - 1];
      const n = getNodeAtDoc(tx.getValue(), pr, r);
      if (n) return findLastLeafPoint(n, pr);
    }
  }
  return null;
};

const formCtrl = (
  doc: Document,
  edEl: Element,
  t: EventTarget,
  w: boolean
): boolean | null => {
  for (
    let c: Node | null = isClipboardNode(doc, t) ? t : null;
    c && c !== edEl;
    c = c.parentNode
  ) {
    if (c.nodeType !== 1) continue;
    const e = c as Element;
    if (
      FORM_CONTROL_TAGS.has(e.tagName) ||
      (w
        ? e.getAttribute('data-editor') === 'true'
        : e.hasAttribute('data-foreign-surface'))
    ) {
      return true;
    }
    if (!w && e.getAttribute('data-editor-void') === 'true') return false;
  }
  return null;
};

type PasteDiag = Readonly<{ impact: 'lossless' | 'lossy'; message: string }>;
type CbApi = Record<string, ((d?: unknown) => unknown) | undefined>;
type CbReg = {
  editable: InputClipboardContext['editable'];
  getLast: () => InputClipboardContext['editable'] | null;
  insertData: (d: unknown, fb?: (x: unknown) => unknown) => unknown;
  isDead: () => boolean;
  writeSelection: (d: unknown, fb?: (x: unknown) => unknown) => unknown;
};
const DISP =
  /*#__PURE__*/
  new WeakMap<CbApi, { e: CbReg[]; r: () => void }>();

export function createInputClipboardController(
  ctx: InputClipboardContext
): InputClipboardController & { readonly onBeforePaste: () => void } {
  const { doc, editable, editor, root, slotView } = ctx;
  const rOpt = root !== undefined ? { root } : undefined;
  const readAt = (p: Path, r = root) => getNodeAtDoc(valueGet(editor), p, r);
  const expDeco = (kids: readonly Descendant[], s: TextSelection) =>
    getDeco()?.del(
      (i) => slotView.getBlockElement(i),
      (i) => kids[i] ?? null,
      s,
      true,
      false
    );
  const isExcl = (i: number) => {
    if (isExcludedCopyBlock(editor, root, i)) return true;
    const el = slotView.getBlockElement(i);
    if (!el) return false;
    const o =
      el.getAttribute(EDGE) === 'owner'
        ? el
        : el.querySelector(`[${EDGE}="owner"]`);
    return (
      el.getAttribute(CP) === 'exclude' ||
      Boolean(o && o.getAttribute(CP) !== 'model')
    );
  };
  const decodeSlice = (
    dt: Pick<DataTransfer, 'getData'> | null | undefined,
    html?: string
  ): ClipboardSlice | null => {
    const src =
      !dt || typeof dt.getData !== 'function'
        ? html
          ? { getData: (t: string) => (t === 'text/html' ? html : '') }
          : null
        : html === undefined
          ? dt
          : {
              getData: (t: string) =>
                t === 'text/html' ? html : dt.getData(t),
            };
    const r = src ? readClipboardSlice(editor, src) : null;
    return r?.kind === 'slice' ? toSlice(r.slice) : null;
  };
  const cutRangesOf = (kids: readonly Descendant[], from: Point, to: Point) => {
    const s = from.path[0] ?? 0;
    const e = to.path[0] ?? s;
    const ex: boolean[] = [];
    let any = false;
    for (let i = s; i <= e; i += 1) {
      const x = isExcl(i);
      ex.push(x);
      any ||= x;
    }
    if (!any) return null;
    const out: Array<readonly [Point, Point]> = [];
    for (let i = s, rs = -1; i <= e + 1; i += 1) {
      if (i > e || ex[i - s]) {
        if (rs >= 0 && kids[rs] && kids[i - 1]) {
          const a = kids[rs];
          out.push([
            rs === s
              ? from
              : isElementNode(a)
                ? { offset: 0, path: findFirstLeafPath(a.children, [rs]) }
                : { offset: 0, path: [rs] },
            i - 1 === e ? to : findLastLeafPoint(kids[i - 1], [i - 1]),
          ]);
          rs = -1;
        }
      } else if (rs < 0) rs = i;
    }
    return out;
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
      const eq = (c: ElementNode) =>
        c.type === node.type &&
        Object.entries(node).every(
          ([k, v]) =>
            k === 'children' || k === 'id' || k === 'type' || c[k] === v
        );
      const readDom = (l: ElementNode) => {
        const k = nodeKey(editor, l, root);
        return k === null
          ? ''
          : (
              editable.querySelector(
                `[data-widget-key="${k}"],[data-editor-node-key="${k}"],[data-node-key="${k}"]`
              )?.textContent ?? ''
            )
              .replaceAll('\uFEFF', '')
              .trim();
      };
      const walk = (l: readonly Descendant[]): string => {
        for (const n of l) {
          if (isElementNode(n)) {
            const h =
              (ctx.isVoidBlock(n) && eq(n) && readDom(n)) || walk(n.children);
            if (h) return h;
          }
        }
        return '';
      };
      const sel = ctx.getActiveSelection();
      const vp = sel && ctx.findEnclosingVoidPath(sel.anchor.path);
      const cur = vp && ctx.readNode(vp);
      const live =
        (cur && isElementNode(cur) && eq(cur) && readDom(cur)) ||
        walk(childrenGet(editor, root));
      return live ? { ...node, children: [{ text: live }] } : node;
    }
    const kids = node.children.map(enrichVoid);
    return kids.some((c, i) => c !== node.children[i])
      ? { ...node, children: kids }
      : node;
  };
  const tablePlain = (nodes: readonly Descendant[]): string | undefined => {
    if (
      !nodes.some(
        (n) =>
          isElementNode(n) && (ctx.isTableGridNode(n) || ctx.isTableRowNode(n))
      )
    ) {
      return undefined;
    }
    const enc = resolvePlainTextNodeEncoder(editor, nodes, root ?? 'main');
    const flat = (
      n: Descendant,
      parent: ElementNode | null = null,
      path: Path = []
    ): string => {
      if (isTextNode(n)) return n.text;
      const custom = enc?.(n, parent, path);
      if (typeof custom === 'string') return custom;
      const sep = ctx.isTableRowNode(n)
        ? '\t'
        : ctx.isTableGridNode(n)
          ? '\n'
          : '';
      const out = n.children.map((c, i) => flat(c, n, [...path, i])).join(sep);
      return ctx.isTableGridNode(n) ? `${out}\n` : out;
    };
    return nodes
      .map((n, i) => flat(n, null, [i]))
      .join('\n')
      .replaceAll('\uFEFF', '');
  };
  const isForeignTarget = (t: EventTarget | null): boolean => {
    if (
      !t ||
      (isClipboardNode(doc, t) &&
        isOwnedBlockVoidContentNode(editable, t, ctx.foreignSurfaces))
    ) {
      return false;
    }
    const s = ctx.foreignSurfaces.contains(t);
    if (s) {
      if (
        s.kind !== 'foreign-widget' ||
        isInsideNestedEditorRoot(editable, t) ||
        ctx.getEditableActiveElement() !== editable ||
        formCtrl(doc, editable, t, true)
      ) {
        return true;
      }
      const rs = selectionGet(editor);
      return !(rs && (rs.kind !== 'text' || !isCollapsedSelection(rs)));
    }
    return Boolean(
      isInsideNestedEditorRoot(editable, t) ||
      (formCtrl(doc, editable, t, false) ?? ctx.isForeign(t))
    );
  };
  const canDocCb = (ev: Event, copy = false) => {
    const t = ev.target;
    if (
      ev.defaultPrevented ||
      ctx.handledClipboardEvents.has(ev) ||
      (isClipboardNode(doc, t) && ctx.inEditable(t))
    ) {
      return false;
    }
    const nsf = ctx.resolveNodeSelectionFocusTarget(
      ctx.getNodeSelectionFocus()
    );
    const inNsf = (n: EventTarget | null) =>
      Boolean(nsf && isClipboardNode(doc, n) && (n === nsf || nsf.contains(n)));
    if (!inNsf(t) && isInteractiveExternalTarget(t)) return false;
    const ds = ctx.getDomSel();
    if (
      copy &&
      ds?.anchorNode &&
      ctx.inEditable(ds.anchorNode) &&
      !isForeignTarget(ds.anchorNode)
    ) {
      return true;
    }
    const rs = selectionGet(editor);
    const own =
      (rs?.kind === 'grid' || rs?.kind === 'node') &&
      selectionRoot(rs) === root;
    if (!copy && !own) return false;
    const act = ctx.getEditableActiveElement();
    const nf = inNsf(act);
    if (copy && nf && own) return true;
    if (
      (copy || (act !== editable && !nf)) &&
      ctx.getLastInteractedEditable() !== editable
    ) {
      return false;
    }
    const anc = ds?.anchorNode;
    const other = (
      doc.defaultView && anc instanceof doc.defaultView.Element
        ? anc
        : anc?.parentElement
    )?.closest?.('[data-editor="true"]');
    return !other || other === editable;
  };
  const tableCtx = () => ({ ...ctx, collectReferencedRoots: collectRoots });
  const copySlice = (
    content: readonly Descendant[],
    openStart = 0,
    openEnd = 0
  ): ClipboardSlice | null => {
    if (!content.length) return null;
    const roots = collectRoots(content, valueGet(editor).roots);
    return { content, openEnd, openStart, ...(roots && { roots }) };
  };
  const extractCopySlice = (
    tr: string | undefined = root
  ): ClipboardSlice | null => {
    const rs = selectionGet(editor);
    if (!rs) return null;
    const ts = inputFeatures(editor).table?.extractTableCopySlice(
      tableCtx(),
      rs,
      tr
    );
    if (ts) return ts;
    if (selectionRoot(rs) !== tr) return null;
    if (rs.kind === 'node') {
      return copySlice(
        dedupeNodeSelectionPaths(rs.paths)
          .filter((p) => !(tr === root && p.length === 1 && isExcl(p[0])))
          .flatMap((p) => {
            const n = readAt(p, tr);
            return n ? [stripReviewMarks(n)] : [];
          })
      );
    }
    if (rs.kind !== 'text') return null;
    const rts = tr === root ? ctx.getActiveSelection() : rs;
    if (!rts) return null;
    if (isCollapsedSelection(rts)) {
      const vp = rts.anchor.path
        .map((_, i) => rts.anchor.path.slice(0, i + 1))
        .find((p) => {
          const n = readAt(p, tr);
          return n && isElementNode(n) && ctx.isVoidBlock(n);
        });
      const vn = vp ? readAt(vp, tr) : null;
      if (!vp || !vn) return null;
      let w: Descendant = vn;
      const d = Math.max(0, vp.length - 1);
      for (let i = d; i >= 1; i -= 1) {
        const a = readAt(vp.slice(0, i), tr);
        if (a && isElementNode(a)) w = { ...a, children: [w] };
      }
      return copySlice([stripReviewMarks(w)], d, d);
    }
    const kids = childrenGet(editor, tr);
    const sel = tr === root ? (expDeco(kids, rts) ?? rts) : rts;
    const [from, to] = orderedSelectionPoints(sel);
    const rng =
      tr === root && (to.path[0] ?? 0) >= (from.path[0] ?? 0)
        ? cutRangesOf(kids, from, to)
        : null;
    if (rng) {
      return copySlice(
        rng.flatMap(([a, b]) =>
          extractSlice(kids, a, b, editor.state.schema).fragment.map(
            stripReviewMarks
          )
        )
      );
    }
    const sl = extractSlice(kids, sel.anchor, sel.focus, editor.state.schema);
    return copySlice(
      sl.fragment.map(stripReviewMarks),
      sl.openStart,
      sl.openEnd
    );
  };
  const writeSlice = (
    dt: Pick<DataTransfer, 'setData'> | null | undefined,
    sl: ClipboardSlice
  ): boolean => {
    if (typeof dt?.setData !== 'function' || !sl.content.length) return false;
    const disp = sl.content.map(enrichVoid);
    const f = disp[0];
    const inP =
      disp.length === 1 &&
      sl.openStart >= 1 &&
      sl.openEnd >= 1 &&
      isElementNode(f) &&
      (f.type === 'paragraph' || f.type === 'p') &&
      typeof f.listType !== 'string' &&
      typeof f.listStyleType !== 'string'
        ? f
        : null;
    const html = serializeClipboardHtml(
      editor,
      inP?.children ?? disp,
      (el, p, rk) =>
        inputFeatures(editor).table?.serializeTableClipboardHtml(el, p, rk)
    );
    const plain = tablePlain(disp);
    writeClipboardSlice(editor, dt, {
      formats: {
        ...(plain !== undefined && { 'text/plain': plain }),
        'text/html': attachFragmentMetadataToHtml(
          html,
          encodeEditorFragment({ slice: sl, version: 1 }),
          'x-editor-fragment',
          !!inP
        ),
      },
      slice: sl as unknown as Record<string, unknown>,
    });
    return true;
  };
  const writeCopy = (dt: DataTransfer | null) => {
    const sl = dt ? extractCopySlice() : null;
    return Boolean(sl?.content.length && writeSlice(dt, sl));
  };
  const cutRanges = (
    sel: Selection | null | undefined = ctx.getActiveSelection()
  ) =>
    !sel || sel.kind !== 'text' || isCollapsedSelection(sel)
      ? null
      : cutRangesOf(childrenGet(editor, root), ...orderedSelectionPoints(sel));
  const handleCopy = (ev: ClipboardEvent) => {
    const r = cutRanges();
    if (writeCopy(ev.clipboardData) || (r !== null && !r.length)) {
      // native-override: editor writes structured Plate slice and HTML payload to clipboard
      ev.preventDefault();
    }
  };
  const onEd = (fn: (e: ClipboardEvent) => void) => (e: Event) => {
    if (!e.defaultPrevented && !isForeignTarget(e.target)) {
      ctx.handledClipboardEvents.add(e);
      fn(e as ClipboardEvent);
    }
  };
  const onDoc =
    (fn: (e: ClipboardEvent) => void, cp = false) =>
    (e: Event) => {
      if (canDocCb(e, cp)) fn(e as ClipboardEvent);
    };
  const blockRo = (ev: ClipboardEvent) => {
    if (
      !ctx.isReadOnly() &&
      !ctx.isPointOrSelectionReadOnly(
        ctx.getActiveSelection(),
        ctx.getActiveTextPoint()
      )
    ) {
      return false;
    }
    // native-override: block clipboard cut/paste mutation while editor or target selection is read-only
    ev.preventDefault();
    return true;
  };
  const rmCaret = (
    tx: Transaction,
    at: Selection | Path,
    first: Path | undefined
  ) => {
    const before = first ? ptBefore(tx, first, root) : null;
    nodesRemove(tx, { at, root });
    const n =
      !before && first ? getNodeAtDoc(tx.getValue(), first, root) : null;
    const c =
      before ??
      (n && first
        ? isTextNode(n)
          ? { offset: 0, path: first }
          : { offset: 0, path: findFirstLeafPath(n.children, first) }
        : null);
    if (c) ctx.commitCollapsedSelection(tx, c);
  };
  const handleCut = (ev: ClipboardEvent) => {
    if (blockRo(ev)) return;
    const rs = selectionGet(editor);
    const base = rs?.kind === 'node' ? rs : ctx.getActiveSelection();
    const sel =
      base?.kind === 'text' && !isCollapsedSelection(base)
        ? (expDeco(childrenGet(editor, root), base) ?? base)
        : base;
    const kept =
      sel?.kind === 'node'
        ? dedupeNodeSelectionPaths(sel.paths).filter(
            (p) => !(p.length === 1 && isExcl(p[0]))
          )
        : null;
    const ranges = cutRanges(sel);
    if (
      (kept !== null && !kept.length) ||
      (ranges !== null && !ranges.length)
    ) {
      // native-override: prevent native DOM cut when selection only spans copy-excluded blocks
      ev.preventDefault();
      return;
    }
    if (!writeCopy(ev.clipboardData)) return;
    // native-override: editor commits structured clipboard cut through model transaction
    ev.preventDefault();
    if (!sel) return;
    ctx.runTx((tx) => {
      if (kept !== null && sel.kind === 'node') {
        rmCaret(tx, { ...sel, paths: kept }, kept[0]);
      } else if (ranges !== null) {
        for (let i = ranges.length - 1; i >= 0; i -= 1) {
          sliceDelete(tx, {
            at: {
              anchor: ranges[i][0],
              focus: ranges[i][1],
              kind: 'text',
              ...rOpt,
            },
          });
        }
      } else if (sel.kind === 'text' && !isCollapsedSelection(sel)) {
        const [from, to] = orderedSelectionPoints(sel);
        const parent = from.path.slice(0, -1);
        const n = readAt(parent);
        if (
          n &&
          isElementNode(n) &&
          editor.state.schema.isInline(n) &&
          !from.offset &&
          to.offset === findLastLeafPoint(n, parent).offset &&
          from.path.every((p, i) => p === to.path[i]) &&
          n.children.length === 1
        ) {
          rmCaret(tx, parent, parent);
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
      } else {
        const path =
          sel.kind === 'node'
            ? dedupeNodeSelectionPaths(sel.paths)[0]
            : ctx.findEnclosingVoidPath(sel.anchor.path);
        if (path) rmCaret(tx, sel.kind === 'node' ? sel : path, path);
      }
    }, 'clipboard:cut');
    ctx.syncSelectionToDOM();
  };
  const registerDomClipboardViews = () => {
    if (root !== undefined) return null;
    const apis = new Set<CbApi>();
    const add = (e: Editor) => {
      const a = getSurfaceClipboard(e) as unknown as CbApi | undefined;
      if (a) apis.add(a);
    };
    add(editor);
    for (let cur = editor, seen = new Set<Editor>(); !seen.has(cur);) {
      seen.add(cur);
      const nx = EDITOR_INTERNALS.get(cur)?.parentEditor;
      if (!nx || nx === cur) {
        add(cur);
        break;
      }
      cur = nx;
    }
    if (!apis.size) return null;
    const view: CbReg = {
      editable,
      getLast: ctx.getLastInteractedEditable,
      isDead: ctx.isDestroyed,
      insertData: (dt, fb) => {
        if (
          !ctx.isDestroyed() &&
          dt &&
          typeof (dt as DataTransfer).getData === 'function' &&
          !isPlainTextPaste(dt)
        ) {
          const b = decodeSlice(dt as DataTransfer);
          if (
            b &&
            inputFeatures(editor).table?.tryPasteTableRectangle(tableCtx(), b)
          ) {
            return true;
          }
        }
        return fb?.(dt);
      },
      writeSelection: (dt, fb) => {
        if (ctx.isDestroyed()) return fb?.(dt);
        const rs = selectionGet(editor);
        const base = extractCopySlice(selectionRoot(rs));
        const hooks = facet(editor, sliceExportFacet);
        if (!base?.content.length && !hooks.length) return fb?.(dt);
        const fall: ClipboardSlice = base ?? {
          content: [],
          openEnd: 0,
          openStart: 0,
        };
        const exp = hooks.length
          ? runReadHooks(hooks, editor, { selection: rs }, () => fall)
          : fall;
        const res =
          isObj(exp) && Array.isArray(exp.content)
            ? (exp as unknown as ClipboardSlice)
            : fall;
        if (!res.content.length) return fb?.(dt);
        writeSlice(dt as DataTransfer, res);
        return exp;
      },
    };
    const offs = [...apis].map((api) => {
      let d = DISP.get(api);
      if (!d) {
        const e: CbReg[] = [];
        const rs: Array<() => void> = [];
        const pick = () => {
          let conn: CbReg | null = null;
          let any: CbReg | null = null;
          for (let i = e.length - 1; i >= 0; i -= 1) {
            const c = e[i];
            if (c.isDead()) continue;
            if (c.getLast() === c.editable) return c;
            if (!conn && c.editable.isConnected) conn = c;
            any ??= c;
          }
          return conn ?? any;
        };
        for (const k of ['writeSelection', 'insertData'] as const) {
          const orig = api[k];
          if (typeof orig !== 'function') continue;
          const fn = (x?: unknown) => {
            const a = pick();
            return a ? a[k](x, orig) : orig(x);
          };
          api[k] = fn;
          rs.push(() => {
            if (api[k] === fn) api[k] = orig;
          });
        }
        DISP.set(api, (d = { e, r: () => rs.forEach((f) => f()) }));
      }
      d.e.push(view);
      return () => {
        const curD = DISP.get(api);
        const i = curD?.e.indexOf(view) ?? -1;
        if (curD && i >= 0) curD.e.splice(i, 1);
        if (curD && !curD.e.length) {
          curD.r();
          DISP.delete(api);
        }
      };
    });
    return () => offs.forEach((f) => f());
  };
  const editorSupportsRichHtml = () =>
    editor.state.schema.nodes.size > 0 ||
    facet(editor, domLeafSpecFacet).length > 0 ||
    facet(editor, schemaFacet).length > 0;
  const getUploadSubmitFn = () =>
    inputFeatures(editor).getUploadSubmitFn?.(editor) ?? null;
  const pasteTx = (fn: (tx: Transaction) => void) =>
    editor.tx(fn, { merge: false, origin: ctx.ORIGIN_PASTE, tags: ['paste'] });
  const tryPluginFormats = (data: DataTransfer, prev: () => void): boolean => {
    for (const { context, format: fmt } of getTransferFormats(editor)) {
      if (!fmt.decode) continue;
      let raw = '';
      try {
        raw = data.getData(fmt.mimeType);
      } catch {
        continue;
      }
      if (!raw) continue;
      const diagnostics: PasteDiag[] = [];
      const fctx = {
        ...context,
        data: raw,
        report: (d: PasteDiag) => {
          diagnostics.push(d);
        },
        snapshot: data,
      };
      let decoded: unknown;
      try {
        if (fmt.accept && !fmt.accept(fctx)) continue;
        decoded = fmt.decode(fctx);
      } catch (error) {
        reportTransferError(error);
        continue;
      }
      if (decoded && typeof decoded === 'object') {
        prev();
        const norm =
          typeof (decoded as { toJSON?: () => unknown }).toJSON === 'function'
            ? (decoded as { toJSON: () => unknown }).toJSON()
            : decoded;
        const sl = toSlice(norm);
        const inserted = Boolean(sl?.content.length);
        if (inserted) {
          const json = JSON.stringify(sl);
          pasteTx(() => {
            insertClipboardData(editor, {
              getData: (t) => (t === CLIPBOARD_SLICE_MIME ? json : ''),
              types: [CLIPBOARD_SLICE_MIME],
            });
          });
          ctx.syncSelectionToDOM();
        }
        ctx.getOnPasteResult()?.({ diagnostics, inserted });
        return true;
      }
    }
    return false;
  };
  const dispatchPaste = (
    ev: ClipboardEvent,
    data: DataTransfer,
    native: boolean
  ) => {
    const html = data.getData('text/html') ?? '';
    const text = data.getData('text/plain') ?? '';
    const prev = () => {
      if (!native) {
        // native-override: editor decodes clipboard payload through model pipeline instead of native DOM paste
        ev.preventDefault();
      }
    };
    const sel = ctx.getActiveSelection();
    const pt = sel ? sel.anchor : ctx.getActiveTextPoint();
    if (!isPlainTextPaste(data)) {
      if (
        (facet(editor, inputRuleFacet).some((r) => r.target === 'insertData') &&
          inputFeatures(editor).extractSingleUrlMatchingHtml?.(
            doc,
            html,
            text
          ) &&
          !readFragmentData((t) => data.getData(t))) ||
        (hasPlugin(editor, 'upload') &&
          /<img\b[^>]*\bsrc\s*=\s*["']?(?:data:image\/|blob:)/i.test(html))
      ) {
        prev();
        pasteTx(() => {
          insertClipboardData(editor, data);
        });
        ctx.syncSelectionToDOM();
        return;
      }
      const b = decodeSlice(data, html);
      if (
        b &&
        inputFeatures(editor).table?.tryPasteTableRectangle(tableCtx(), b)
      ) {
        prev();
        ctx.syncSelectionToDOM();
        return;
      }
      if (
        text &&
        pt &&
        ctx.isInsidePlainTextBlock(pt.path) &&
        ctx.isInsidePlainTextBlock((sel ? sel.focus : pt).path)
      ) {
        prev();
        pasteTx((tx) => {
          insertPlainPasteText(tx, text, root, marksGet(editor));
        });
        ctx.syncSelectionToDOM();
        return;
      }
      if (
        inputFeatures(editor).tryPasteSingleUrl?.(
          ctx,
          ev,
          html,
          text,
          native,
          sel,
          pt
        )
      ) {
        return;
      }
      if (tryPluginFormats(data, prev)) return;
    }
    const tb = pt ? ctx.readNode(ctx.resolveBlockPathForPoint(pt)) : null;
    if (
      isPlainTextPaste(data) &&
      text.includes('\n') &&
      tb &&
      isElementNode(tb) &&
      ctx.isTableCellNode(tb) &&
      ctx.isTextOnlyCellNode(tb)
    ) {
      prev();
      return;
    }
    if (sel && !isCollapsedSelection(sel)) {
      const exp = expDeco(childrenGet(editor, root), sel);
      if (exp) {
        editor.tx(
          (tx) => {
            tx.setSelection({ ...exp, ...rOpt });
          },
          { merge: false, origin: 'input:atomic-expand' }
        );
      }
    }
    if (!html && !text && data.files?.length) {
      const sub = getUploadSubmitFn();
      if (sub) {
        prev();
        sub(data.files, { replaceEmpty: true });
        return;
      }
    }
    if (!html && !text && !data.files?.length) return;
    prev();
    const pasteData =
      !isPlainTextPaste(data) &&
      html &&
      hasCommandOverrides(editor.state.plugins.commandOverrides, ReplaceSlice)
        ? ({
            files: data.files,
            getData: (t: string) => (t === 'text/plain' ? '' : data.getData(t)),
            types: data.types,
          } as unknown as DataTransfer)
        : data;
    let inserted = false;
    pasteTx(() => {
      inserted = insertClipboardData(editor, pasteData);
    });
    ctx.getOnPasteResult()?.({ diagnostics: [], inserted });
    ctx.syncSelectionToDOM();
  };
  let pendingPaste: (() => void) | undefined;
  const handlePaste = (ev: ClipboardEvent) => {
    if (blockRo(ev) || !ev.clipboardData) return;
    const data = ev.clipboardData;
    const plain = ctx.takePlainPasteShortcut() || isPlainTextPaste(data);
    if (plain) markPlainTextPaste(data);
    const anc = ctx.getDomSel()?.anchorNode;
    if (
      !ev.isTrusted ||
      ev.currentTarget !== editable ||
      selectionGet(editor)?.kind !== 'text' ||
      !anc ||
      !ctx.inEditable(anc) ||
      !doc.defaultView?.InputEvent?.prototype.getTargetRanges ||
      !doc.defaultView.DataTransfer
    ) {
      dispatchPaste(ev, data, false);
      return;
    }
    const snap = new doc.defaultView.DataTransfer();
    if (plain) markPlainTextPaste(snap);
    for (const t of data.types) {
      if (t !== 'Files') snap.setData(t, data.getData(t));
    }
    for (const f of data.files) snap.items.add(f);
    const sess = editor.getSession();
    const { epoch } = sess;
    const commit = () => {
      if (pendingPaste !== commit) return;
      pendingPaste = undefined;
      if (
        !ev.defaultPrevented &&
        !ctx.isDestroyed() &&
        ctx.isSessionBound(sess, epoch) &&
        !blockRo(ev)
      ) {
        dispatchPaste(ev, snap, true);
      }
    };
    pendingPaste = commit;
    setTimeout(commit, 0);
  };

  return {
    collectReferencedRoots: collectRoots,
    decodeBuiltInClipboardSlice: decodeSlice,
    decodeBuiltInClipboardSlicePayload: decodePayload,
    editorSupportsRichHtml,
    extractCopySlice,
    getUploadSubmitFn,
    handleDocumentPaste: onDoc(handlePaste),
    isForeignClipboardTarget: isForeignTarget,
    onBeforePaste: () => pendingPaste?.(),
    onCopy: onEd(handleCopy),
    onCut: onEd(handleCut),
    onDocumentCopy: onDoc(handleCopy, true),
    onDocumentCut: onDoc(handleCut),
    onPaste: onEd(handlePaste),
    registerDomClipboardViews,
    tryToggleTableMultiCellMark: (k, rs) =>
      inputFeatures(editor).table?.tryToggleTableMultiCellMark(
        tableCtx(),
        k,
        rs
      ) ?? false,
    writeCopyPayloadToClipboard: writeCopy,
    writeSliceToClipboardData: writeSlice,
  };
}
