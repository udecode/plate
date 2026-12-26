import {
  type Commit,
  type Descendant,
  type Editor,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection as EditorSelection,
  textDeleteAt,
  type TextSelection,
  type Transaction,
} from '../../core';
import { isObj, isString } from '../../core/plugin-utils';
import { invertSteps } from '../../core/step-invert';
import {
  isPlainTextPaste,
  markPlainTextPaste,
} from '../../core/transfer-formats';
import { optRoot, parentAndIndex } from '../../core/tx-utils';
import {
  collectNodeText,
  domBlockCount as blockCount,
  domChildren as childrenGet,
} from '../doc-read';
import { clampOffset, elOf, isIdleEl, isNode } from '../dom-tree';
import { DEFER_COMPOSITION_MERGE_TAG } from '../ime-runtime';
import {
  codePointStep,
  comparePoints,
  findFirstLeafPath,
  findLastLeafPoint,
  firstLeafPoint as firstLeaf,
  isCollapsedSelection as isCol,
  isInlineTypeName,
  lineBounds,
  nextSiblingPath,
  nodeFocusTarget,
  orderedSelectionPoints,
  removeInlineAndMergeSiblings,
  sameTextLeafMarks,
  selectionRoot,
} from '../input-helpers';
import type { InputHost } from '../input-host';
import {
  deletionTarget,
  lineEdge,
  navigationPoint,
  resolveBounceFreeMotion,
  wordDeleteOffset,
} from '../motion';
import { getActiveElement } from '../platform';
import { posAtCoords } from '../pointer';
import {
  getSelectionForEditable,
  modifyDOMSelection,
} from '../selection-writes';
import type { WidgetHoleHooks } from '../types';
import { watchKeyboard } from './android';
import { inputFeatures } from './features';
import { isExcludedCopyBlock } from './points';
import type { TransferMount } from './transfer';

const IME_STYLE = 'position:fixed;pointer-events:none;';

export interface ExtendedHostOps {
  readonly activeSel: (h: InputHost) => TextSelection | null;
  readonly adj: (h: InputHost, p: Point, fwd: boolean) => Point | null;
  readonly applyInputRules: (
    h: InputHost,
    point: Point,
    trigger?: 'beforeInsert' | 'break' | 'insert' | 'paste',
    text?: string
  ) => boolean;
  readonly at: (h: InputHost, p: Path) => Descendant | null;
  readonly bel: (h: InputHost, i: number) => HTMLElement | null;
  readonly blk: (h: InputHost, i: number) => Descendant | null;
  readonly bp: (h: InputHost, p: Path, tx?: Transaction) => Path;
  readonly canJoin: (
    h: InputHost,
    a: Path,
    b: Path,
    tx: Transaction
  ) => boolean;
  readonly clearEditableSel: (h: InputHost) => void;
  readonly clearPtrOp: (h: InputHost) => void;
  readonly commitSel: (
    h: InputHost,
    next: EditorSelection | null,
    syncForce?: boolean,
    origin?: string
  ) => void;
  readonly domSel: (h: InputHost) => globalThis.Selection | null;
  readonly dropAt: (h: InputHost, tx: Transaction, p: Path) => void;
  readonly eraseRange: (
    h: InputHost,
    tx: Transaction,
    sel: TextSelection,
    mode: 'delete' | 'replace'
  ) => Point;
  readonly expandAtomic: (
    h: InputHost,
    s: TextSelection | null
  ) => TextSelection | null;
  readonly firstBlockLeaf: (
    n: Descendant | null | undefined,
    p: Path
  ) => Point | null;
  readonly focused: (h: InputHost) => boolean;
  readonly getCtx: (h: InputHost) => TransferMount & Record<string, unknown>;
  readonly hasAnc: (h: InputHost, p: Point, checkRo: boolean) => boolean;
  readonly hitCoords: (h: InputHost, e: MouseEvent) => Point | null;
  readonly importSel: (h: InputHost, force?: boolean | Event) => void;
  readonly inEditable: (h: InputHost, node: Node | null) => boolean;
  readonly insertParaAt: (
    h: InputHost,
    tx: Transaction,
    path: Path,
    text?: string
  ) => void;
  readonly isForeign: (h: InputHost, target: EventTarget | null) => boolean;
  readonly isSetRoot: (h: InputHost) => boolean;
  readonly leafMarks: (
    n: Descendant | null | undefined
  ) => Record<string, unknown> | null;
  readonly makePara: (h: InputHost, text?: string, id?: string) => Descendant;
  readonly noteRejected: (h: InputHost, event?: InputEvent) => void;
  readonly paraType: (h: InputHost) => string;
  readonly prevent: (ev: Event) => void;
  readonly projectedSel: (h: InputHost) => boolean;
  readonly ptrPressed: (h: InputHost) => boolean;
  readonly readSelection: (h: InputHost) => TextSelection | null;
  readonly rng: (h: InputHost, anchor: Point, focus?: Point) => TextSelection;
  readonly runCommand: (
    h: InputHost,
    name: string,
    input: unknown,
    origin: string,
    next: (value: unknown, tx?: Transaction, cmd?: any) => unknown
  ) => unknown;
  readonly runEdit: (
    h: InputHost,
    rawSel: TextSelection,
    text: string,
    origin: string,
    provisional?: boolean
  ) => boolean;
  readonly runRemove: (
    h: InputHost,
    sel: TextSelection,
    type: string
  ) => unknown;
  readonly scrollVv: (h: InputHost) => void;
  readonly selOf: (h: InputHost) => TextSelection | null;
  readonly setLease: (
    h: InputHost,
    active: boolean,
    point?: Point | null,
    mode?: 'node' | 'text'
  ) => void;
  readonly setPt: (h: InputHost, tx: Transaction, p: Point, f?: Point) => void;
  readonly splitBlockAt: (
    h: InputHost,
    tx: Transaction,
    pt: Point,
    resetSplit?: boolean
  ) => Point;
  readonly syncSel: (
    h: InputHost,
    force?: boolean | 'repaint',
    override?: TextSelection | null
  ) => void;
  readonly toDom: (h: InputHost, p: Point) => readonly [Node, number] | null;
  readonly txSync: (
    h: InputHost,
    fn: (tx: Transaction) => void,
    origin: string,
    force?: boolean
  ) => boolean;
  readonly wakeFor: (h: InputHost, ev: Event) => void;
  readonly writeDomSel: (
    h: InputHost,
    aN: Node,
    aO: number,
    fN: Node,
    fO: number,
    opts?: Record<string, unknown>
  ) => boolean;
}

const isObjectBlock = (
  editor: Editor,
  node: Descendant | null | undefined
): boolean => {
  const { plugins, schema } = editor.state;
  if (!isElementNode(node) || schema.isInline(node)) return false;
  const isV = schema.isVoid(node) || node.type === 'hr';
  if (node.childRoots && Object.keys(node.childRoots).length) {
    return (
      isV &&
      (plugins.pluginKeys.has('blockSelection') ||
        plugins.pluginKeys.has('dnd')) &&
      Object.values(schema.getElementContentRoots(node.type)).some(
        (s) =>
          (isObj(s) && isObj(s.structure) ? s.structure.kind : undefined) ===
          'set'
      )
    );
  }
  return (
    schema.isObject(node) &&
    (isV || !node.children.some((c) => isElementNode(c) && !schema.isInline(c)))
  );
};

const objSel = (h: InputHost, path: Path) => ({
  anchorPath: path,
  focusPath: path,
  kind: 'node' as const,
  mode: 'object' as const,
  paths: [path],
  ...optRoot(h.r),
});

const clearNodeIme = (h: InputHost) => {
  const host = h.ih;
  if (!host) return;
  if (h.hd) {
    for (const el of h.hd) el.style.opacity = '';
    h.hd = undefined;
  }
  h.ih = null;
  host.remove();
};

const inNodeIme = (h: InputHost) => {
  const dom = h.ih?.isConnected ? getSelectionForEditable(h.e) : null;
  return Boolean(dom?.isCollapsed && h.ih?.contains(dom.anchorNode));
};

const canReplaceNode = (
  h: InputHost,
  sel: Extract<EditorSelection, { kind: 'node' }>,
  ops: ExtendedHostOps
) =>
  Boolean(
    sel.paths.length &&
    selectionRoot(sel) === h.r &&
    !h.ro &&
    !ops.isSetRoot(h) &&
    !h.o.nodeSelectionFocus &&
    !sel.paths.some((p) => ops.hasAnc(h, { offset: 0, path: p }, true))
  );

const removeNodeSelInTx = (
  h: InputHost,
  tx: Transaction,
  paths: readonly Path[],
  ops: ExtendedHostOps,
  text?: string
) => {
  const sorted = paths
    .filter((p) => p.length)
    .sort((a, b) => pathCompare(b, a));
  const first = sorted.at(-1);
  if (!first) return;
  for (const p of sorted) ops.dropAt(h, tx, p);
  if (text !== undefined) {
    ops.insertParaAt(h, tx, first, text);
    return;
  }
  const rem = tx.children(h.r);
  if (rem.length) {
    const idx = Math.min(first[0], rem.length - 1);
    const pt = ops.firstBlockLeaf(rem[idx], [idx]);
    if (pt) ops.setPt(h, tx, pt);
  } else if (h.u.state.schema.rootMin !== 0) {
    ops.insertParaAt(h, tx, [0]);
  }
};

const parkNodeIme = (h: InputHost, ops: ExtendedHostOps) => {
  const dom = ops.domSel(h);
  if (
    dom?.rangeCount &&
    dom.anchorNode?.isConnected &&
    !ops.inEditable(h, dom.anchorNode)
  ) {
    return;
  }
  let host = h.ih;
  if (host?.parentNode !== h.e || host.textContent) {
    host?.remove();
    host = h.d.createElement('span');
    host.setAttribute('data-editor-root-chrome-ignore', 'true');
    host.setAttribute('data-editor-node-selection-ime', 'true');
    host.appendChild(h.d.createElement('br'));
    h.e.appendChild(host);
    h.ih = host;
  }
  host.style.cssText = `${IME_STYLE}top:0;opacity:0`;
  if (!inNodeIme(h) && !ops.writeDomSel(h, host, 0, host, 0, { force: true })) {
    clearNodeIme(h);
  }
};

const onDocMouseUp = (h: InputHost, ev: Event, ops: ExtendedHostOps) => {
  const pt = h.tc;
  if (pt) ops.clearPtrOp(h);
  const me = ev as MouseEvent;
  const dom = ops.domSel(h);
  if (
    !pt ||
    ev.defaultPrevented ||
    h.ls?.active ||
    me.button ||
    me.detail < 3 ||
    (!h.ro && !ops.focused(h)) ||
    (dom && !dom.isCollapsed)
  ) {
    return;
  }
  const leaf = ops.at(h, pt.path);
  let sel: TextSelection | null = null;
  if (isTextNode(leaf) && leaf.text.includes('\n')) {
    const [s, e] = lineBounds(
      leaf.text,
      clampOffset(pt.offset, leaf.text.length)
    );
    sel = ops.rng(
      h,
      { offset: s, path: pt.path },
      { offset: e, path: pt.path }
    );
  } else {
    const p = ops.bp(h, pt.path);
    const block = ops.at(h, p);
    const { schema } = h.u.state;
    if (isElementNode(block) && !schema.isVoid(block)) {
      const nbp = nextSiblingPath(p);
      const nb = ops.at(h, nbp);
      const ns =
        isElementNode(nb) &&
        !schema.isVoid(nb) &&
        !schema.element(nb.type)?.isolating
          ? firstLeaf(nb.children, nbp)
          : null;
      sel = ops.rng(
        h,
        firstLeaf(block.children, p),
        ns && pathEquals(ops.bp(h, ns.path), nbp)
          ? ns
          : findLastLeafPoint(block, p)
      );
    }
  }
  if (sel && !isCol(sel)) ops.commitSel(h, sel, true);
};

const onDocPtrMove = (h: InputHost, ev: Event, ops: ExtendedHostOps) => {
  if (!h.da) return;
  const pe = ev as PointerEvent;
  if (ops.projectedSel(h) || !(pe.buttons & 1)) {
    ops.clearPtrOp(h);
    return;
  }
  const t = ev.composedPath?.()[0] ?? ev.target;
  if (
    (isNode(t) && !ops.inEditable(h, t)) ||
    Math.max(
      Math.abs(pe.clientX - (h.dx ?? 0)),
      Math.abs(pe.clientY - (h.dy ?? 0))
    ) < 3
  ) {
    return;
  }
  const f = ops.hitCoords(h, pe);
  if (f) ops.commitSel(h, ops.rng(h, h.da, f), true);
};

export interface ExtendedInputHost {
  readonly armProvisionalCancel: (h: InputHost, committed: Commit) => void;
  readonly clearNodeIme: (h: InputHost) => void;
  readonly deletionTarget: typeof deletionTarget;
  readonly eraseRange: (
    h: InputHost,
    tx: Transaction,
    sel: TextSelection,
    mode: 'delete' | 'replace',
    ops: ExtendedHostOps
  ) => Point;
  readonly handleNodeSpecialEdit: (
    h: InputHost,
    tx: Transaction,
    ev: Event,
    current: Extract<EditorSelection, { kind: 'node' }>,
    type: string,
    text: string,
    fromKey: boolean,
    ops: ExtendedHostOps
  ) => void;
  readonly inNodeIme: (h: InputHost) => boolean;
  readonly insertMidLines: (
    h: InputHost,
    tx: Transaction,
    pt: Point,
    lines: readonly string[],
    ops: ExtendedHostOps
  ) => Point | null;
  readonly isObjectBlock: (
    editor: Editor,
    node: Descendant | null | undefined
  ) => boolean;
  readonly objSel: (h: InputHost, path: Path) => ReturnType<typeof objSel>;
  readonly onInsertTranspose: (
    h: InputHost,
    sel: TextSelection,
    ops: ExtendedHostOps
  ) => void;
  readonly onKeyDownMotion: (
    h: InputHost,
    ev: KeyboardEvent,
    sel: TextSelection,
    lineKey: boolean,
    isNavKey: boolean,
    horiz: boolean,
    collapsed: boolean,
    del: boolean,
    back: boolean,
    ops: ExtendedHostOps
  ) => boolean;
  readonly onMouseDown: (h: InputHost, ev: Event, ops: ExtendedHostOps) => void;
  readonly onPointerMove: (
    h: InputHost,
    ev: Event,
    ops: ExtendedHostOps
  ) => void;
  readonly onRichCopyCut: (
    h: InputHost,
    ev: Event,
    data: DataTransfer,
    current: EditorSelection | null,
    rawSel: TextSelection | null,
    ops: ExtendedHostOps
  ) => boolean;
  readonly onRichPaste: (
    h: InputHost,
    ev: Event,
    data: DataTransfer,
    rawSel: TextSelection | null,
    ops: ExtendedHostOps
  ) => boolean;
  readonly postApplyTextInTx: (
    h: InputHost,
    tx: Transaction,
    sel: TextSelection,
    pt: Point,
    text: string,
    initialMarks: Record<string, unknown> | null,
    ops: ExtendedHostOps
  ) => void;
  readonly recoverDetachedInput: (
    h: InputHost,
    ev: InputEvent,
    sel: TextSelection | null,
    ops: ExtendedHostOps
  ) => boolean;
  readonly startNodeComp: (
    h: InputHost,
    ev: Event,
    curSel: Extract<EditorSelection, { kind: 'node' }>,
    ops: ExtendedHostOps
  ) => void;
  readonly syncObjSel: (
    h: InputHost,
    current: EditorSelection,
    ops: ExtendedHostOps
  ) => void;
  readonly watchKeyboard: typeof watchKeyboard;
  readonly wordDeleteOffset: typeof wordDeleteOffset;
}

export const extendedInputHost: ExtendedInputHost =
  /*#__PURE__*/
  Object.freeze<ExtendedInputHost>({
    armProvisionalCancel(h, committed) {
      const s = h.u.getSession();
      const v = h.u.state.docVersion;
      const cancel = () => {
        if (s === h.u.getSession() && h.u.state.docVersion === v) {
          h.u.applySteps(invertSteps(committed.steps), {
            origin: 'clipboard:cancel',
            save: false,
          });
        }
      };
      h.rc = cancel;
      queueMicrotask(() => {
        if (h.rc === cancel) h.rc = undefined;
      });
    },
    clearNodeIme,
    deletionTarget,
    eraseRange(h, tx, sel, mode, ops) {
      const { schema } = h.u.state;
      const [a, b] = orderedSelectionPoints(sel);
      const samePath = pathEquals(a.path, b.path);
      const read = (p: Path) => getNodeAtDoc(tx.getValue(), p, h.r);
      const rem = (p: Path, i: number, n: number) =>
        tx.removeNodes(p, i, n, h.r);
      const del = (p: Point, n: number) => textDeleteAt(tx, p, n, h.r);
      const zeroRest = (p: Path) => p.slice(1).every((i) => !i);
      const isVoid = (n: unknown) => isElementNode(n) && schema.isVoid(n);
      if (!samePath) {
        const tablePt = inputFeatures(h.u).table?.deleteSelectedTableRange(
          tx,
          a,
          b,
          mode,
          {
            comparePoints,
            editor: h.u,
            erase: (t, s, m = 'delete') => ops.eraseRange(h, t, s, m),
            findFirstLeafPath,
            findLastLeafPoint,
            getBlockElement: h.v.getBlockElement,
            isInlineTypeName,
            root: h.r,
          }
        );
        if (tablePt) {
          ops.clearEditableSel(h);
          return tablePt;
        }
      }
      const kids = tx.children(h.r);
      const last = kids.length - 1;
      const atStart =
        !schema.rootConstraint?.prefix.length && !a.offset && zeroRest(a.path);
      if (atStart) {
        const first = kids[0];
        if (
          !a.path[0] &&
          (mode === 'delete' || !samePath) &&
          first &&
          kids[last] &&
          (last > 0 ||
            !samePath ||
            !isElementNode(first) ||
            !/^p(?:aragraph)?$/.test(first.type)) &&
          !comparePoints(b, findLastLeafPoint(kids[last], [last]))
        ) {
          rem([], 0, kids.length);
          const id =
            isElementNode(first) &&
            first.type === ops.paraType(h) &&
            isString(first.id)
              ? first.id
              : undefined;
          tx.insertNodes([], 0, [ops.makePara(h, '', id)], h.r);
          return { offset: 0, path: [0, 0] };
        }
        if (
          mode === 'delete' &&
          a.path[0] === b.path[0] &&
          a.path[1] !== b.path[1] &&
          kids.length > 1 &&
          !comparePoints(b, findLastLeafPoint(kids[a.path[0]], [a.path[0]]))
        ) {
          ops.dropAt(h, tx, [a.path[0]]);
          const idx = Math.min(a.path[0], last - 1);
          const pt = ops.firstBlockLeaf(tx.children(h.r)[idx], [idx]);
          if (pt) return pt;
        }
      }
      if (samePath) {
        const [parent, i] = parentAndIndex(a.path);
        const leaf = read(a.path);
        if (!isTextNode(leaf)) return a;
        const container = read(parent);
        const full = !a.offset && b.offset === leaf.text.length;
        if (
          mode === 'delete' &&
          full &&
          isElementNode(container) &&
          (isTextNode(container.children[i - 1]) ||
            isTextNode(container.children[i + 1]))
        ) {
          return removeInlineAndMergeSiblings(
            { root: h.r },
            tx,
            parent,
            i,
            a,
            true
          );
        }
        if (b.offset > a.offset) del(a, b.offset - a.offset);
        if (
          mode === 'delete' &&
          !full &&
          isElementNode(container) &&
          isInlineTypeName(container.type, schema.isInline) &&
          !isCol(ops.selOf(h) ?? ops.rng(h, a))
        ) {
          if (!a.offset && !i) return ops.adj(h, a, false) ?? a;
          if (
            b.offset === leaf.text.length &&
            i === container.children.length - 1
          ) {
            return ops.adj(h, b, true) ?? a;
          }
        }
        return a;
      }
      const start = read(a.path);
      const startBlock = a.path.length === 2 ? read([a.path[0]]) : null;
      if (
        atStart &&
        b.path[0] > a.path[0] &&
        !b.offset &&
        zeroRest(b.path) &&
        !a.path[1] &&
        isTextNode(start) &&
        isElementNode(startBlock)
      ) {
        if (start.text.length) del(a, start.text.length);
        if (startBlock.children.length > 1) {
          rem([a.path[0]], 1, startBlock.children.length - 1);
        }
        if (b.path[0] > a.path[0] + 1) {
          rem([], a.path[0] + 1, b.path[0] - a.path[0] - 1);
        }
        return a;
      }
      if (!isTextNode(start)) return a;
      if (b.offset) del({ offset: 0, path: b.path }, b.offset);
      if (start.text.length > a.offset) del(a, start.text.length - a.offset);
      let common = 0;
      while (
        common < a.path.length &&
        common < b.path.length &&
        a.path[common] === b.path[common]
      ) {
        common += 1;
      }
      for (let i = b.path.length - 1; i > common; i -= 1) {
        if (b.path[i]) rem(b.path.slice(0, i), 0, b.path[i]);
      }
      for (let i = a.path.length - 1; i > common; i -= 1) {
        const p = a.path.slice(0, i);
        const n = read(p);
        const cnt = isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
        if (cnt > 0) rem(p, a.path[i] + 1, cnt);
      }
      const gap = b.path[common] - a.path[common] - 1;
      if (gap > 0) rem(a.path.slice(0, common), a.path[common] + 1, gap);
      const left = ops.bp(h, a.path, tx);
      const nextRight = nextSiblingPath(left);
      if (left.length === common + 1) {
        if (ops.canJoin(h, left, nextRight, tx)) tx.joinNodes(nextRight, h.r);
        else if (isVoid(read(nextRight))) ops.dropAt(h, tx, nextRight);
        else if (isVoid(read(left))) {
          ops.dropAt(h, tx, left);
          return ops.firstBlockLeaf(read(left), left) ?? a;
        }
      }
      const sib = nextSiblingPath(a.path);
      const before = read(a.path);
      const after = read(sib);
      if (
        isTextNode(before) &&
        isTextNode(after) &&
        sameTextLeafMarks(before, after) &&
        !tx.tags.has?.(DEFER_COMPOSITION_MERGE_TAG)
      ) {
        tx.joinNodes(sib, h.r);
      }
      return a;
    },
    handleNodeSpecialEdit(h, tx, ev, current, type, text, fromKey, ops) {
      const rep =
        text &&
        canReplaceNode(h, current, ops) &&
        !(ev as InputEvent).isComposing &&
        (type === 'insertText' ||
          type === 'insertReplacementText' ||
          type === 'compositionEnd');
      if (!rep && (text || !fromKey)) return;
      const cmd = h.u.state.plugins.builtinCommands?.get(
        rep ? 'replaceSlice' : 'removeNodes'
      );
      if (cmd) {
        (tx.run as (c: unknown, i: unknown) => unknown)(
          cmd,
          rep
            ? { root: h.r, slice: { content: [ops.makePara(h, text)] } }
            : { options: { at: current } }
        );
      } else {
        removeNodeSelInTx(h, tx, current.paths, ops, rep ? text : undefined);
      }
    },
    inNodeIme,
    insertMidLines(h, tx, pt, lines, ops) {
      const bPath = pt.path.slice(0, -1);
      const block = getNodeAtDoc(tx.getValue(), bPath, h.r);
      const nextLeaf = getNodeAtDoc(tx.getValue(), pt.path, h.r);
      const pType = ops.paraType(h);
      if (
        !pt.offset &&
        !pt.path.at(-1) &&
        isElementNode(block) &&
        block.type === pType &&
        Object.keys(block).every(
          (k) => k === 'type' || k === 'children' || k === 'id'
        ) &&
        isTextNode(nextLeaf) &&
        Object.keys(nextLeaf).length === 1
      ) {
        const [par, idx] = parentAndIndex(bPath);
        const mid = lines.slice(1, -1);
        tx.insertNodes(
          par,
          idx,
          mid.map((t) => ({ children: [{ text: t }], type: pType })),
          h.r
        );
        return { offset: 0, path: [...par, idx + mid.length, 0] };
      }
      return null;
    },
    isObjectBlock,
    objSel,
    onInsertTranspose(h, sel, ops) {
      const { offset, path } = sel.focus;
      const leaf = ops.at(h, path);
      if (!isTextNode(leaf) || offset < 1 || leaf.text.length < 2) return;
      const step = (o: number, f: boolean) => codePointStep(leaf.text, o, f);
      const end = Math.min(offset + step(offset, true), leaf.text.length);
      const mid = end - step(end, false);
      const start = mid - step(mid, false);
      ops.runEdit(
        h,
        ops.rng(h, { offset: start, path }, { offset: end, path }),
        leaf.text.slice(mid, end) + leaf.text.slice(start, mid),
        'input:insertTranspose'
      );
    },
    onKeyDownMotion(
      h,
      ev,
      sel,
      lineKey,
      isNavKey,
      horiz,
      collapsed,
      del,
      back,
      ops
    ) {
      const { altKey, ctrlKey, key, metaKey, shiftKey } = ev;
      const keyLower = key?.toLowerCase() ?? '';
      const plain = !altKey && !metaKey && !ctrlKey;
      const setRoot = ops.isSetRoot(h);
      const navCommit = (pt: Point) =>
        ops.commitSel(
          h,
          ops.rng(h, shiftKey ? sel.anchor : pt, pt),
          true,
          'input:navigation'
        );
      if (!h.ro && !metaKey && !altKey && ctrlKey && key === 'o') {
        ops.prevent(ev);
        h.u.tx(
          (tx) => {
            ops.runEdit(h, sel, '\n', 'input:insertParagraph');
            tx.setSelection(sel);
          },
          { origin: 'input:insertParagraph' }
        );
        return true;
      }
      const navDir =
        plain && horiz ? (key as 'ArrowLeft' | 'ArrowRight') : null;
      if (navDir !== h.nv) {
        h.nv = navDir;
        h.n1 = null;
        h.n2 = null;
      }
      if (isNavKey && !setRoot && (shiftKey || collapsed)) {
        if (
          !h.ls?.active &&
          !ev.isComposing &&
          ops.focused(h) &&
          !ops.domSel(h)?.rangeCount &&
          !ops.projectedSel(h)
        ) {
          ops.syncSel(h, true);
        }
        let next = navigationPoint(
          h.u,
          ev,
          sel.focus,
          (p, fwd) => ops.adj(h, p, fwd),
          h.r,
          h.v.navigateVertical,
          (x, y) => posAtCoords(h.e, (i) => ops.blk(h, i), x, y),
          h.v.getBlockElement,
          (p) => ops.toDom(h, p)
        );
        if (next && navDir) {
          next = resolveBounceFreeMotion(sel.focus, next, h.n2 ?? null, () =>
            ops.adj(h, sel.focus, navDir === 'ArrowRight')
          );
          h.n2 = h.n1;
          h.n1 = sel.focus;
        }
        if (next) {
          ops.prevent(ev);
          const win = h.d.defaultView;
          if (
            shiftKey &&
            collapsed &&
            win &&
            !h.e.dispatchEvent(
              new win.Event('selectstart', { bubbles: true, cancelable: true })
            )
          ) {
            return true;
          }
          navCommit(next);
          return true;
        }
      } else if (
        !setRoot &&
        plain &&
        (key === 'ArrowDown' || key === 'ArrowUp')
      ) {
        const [s0, s1] = orderedSelectionPoints(sel);
        const down = key === 'ArrowDown';
        (
          h.e as HTMLElement & { readonly __edWidgetHooks?: WidgetHoleHooks }
        ).__edWidgetHooks?.syncStaticWidgetNav?.(
          h.e,
          h.v.getBlockElement,
          (down ? s1 : s0).path[0],
          down ? 1 : -1
        );
      }
      if (metaKey && !h.ro && (del || back)) {
        ops.prevent(ev);
        const dom = ops.domSel(h);
        if (dom && collapsed) {
          modifyDOMSelection(
            dom,
            'extend',
            del ? 'forward' : 'backward',
            'lineboundary'
          );
        }
        ops.runRemove(
          h,
          ops.readSelection(h) ?? sel,
          del ? 'deleteSoftLineForward' : 'deleteSoftLineBackward'
        );
        return true;
      }
      if (lineKey || key === 'Home' || key === 'End') {
        h.pn = null;
        ops.prevent(ev);
        const edge = lineEdge(
          h.u,
          ops.domSel(h),
          sel.focus,
          ops.bel(h, sel.focus.path[0]),
          key === 'End' || keyLower === 'e',
          (p, fwd) => ops.adj(h, p, fwd),
          (p) => ops.bp(h, p),
          h.r
        );
        if (edge) navCommit(edge);
        else ops.importSel(h);
        return true;
      }
      return false;
    },
    onMouseDown(h, ev, ops) {
      const f = inputFeatures(h.u);
      if (!f.mountPointer) h.p?.onMouseDown();
      f.handleCodeBlockPointerDown?.(ops.getCtx(h), ev, ev as MouseEvent);
      const me = ev as MouseEvent;
      const tEl = elOf(ev.composedPath?.()[0] ?? ev.target);
      if (
        !ev.defaultPrevented &&
        !me.button &&
        me.detail >= 3 &&
        !(me.shiftKey || me.ctrlKey || me.metaKey || me.altKey) &&
        tEl?.isContentEditable &&
        ops.inEditable(h, tEl)
      ) {
        const pt = ops.hitCoords(h, me);
        if (pt) {
          ops.clearPtrOp(h);
          h.tc = pt;
          h.mo = h.w.on('mouseup', (e) => onDocMouseUp(h, e, ops));
        }
      }
    },
    onPointerMove: onDocPtrMove,
    onRichCopyCut(h, ev, data, current, rawSel, ops) {
      const nodeSel =
        current?.kind === 'node' && current.paths.length ? current : null;
      const writeCb = inputFeatures(h.u).writeClipboardSelection;
      if (!nodeSel && !writeCb) return false;
      ops.prevent(ev);
      const kept = nodeSel
        ? nodeSel.paths.filter(
            (p) => !(p.length === 1 && isExcludedCopyBlock(h.u, h.r, p[0]))
          )
        : null;
      if (kept && !kept.length) return true;
      const sel = nodeSel ? rawSel : ops.expandAtomic(h, rawSel);
      if (writeCb) {
        const filtered =
          nodeSel && kept && kept.length !== nodeSel.paths.length
            ? { ...nodeSel, paths: kept }
            : null;
        const nextSel = filtered ?? (sel && sel !== rawSel ? sel : null);
        if (nextSel) {
          ops.commitSel(h, nextSel, undefined, 'input:clipboard-scope');
        }
        writeCb(h.u, data);
        if (filtered && nodeSel && ev.type !== 'cut') {
          ops.commitSel(h, nodeSel, undefined, 'input:clipboard-scope');
        }
      } else if (kept) {
        data.setData(
          'text/plain',
          kept.map((p) => collectNodeText(ops.at(h, p))).join('\n')
        );
      }
      if (ev.type === 'cut' && !h.ro) {
        if (kept) {
          ops.txSync(
            h,
            (tx) => removeNodeSelInTx(h, tx, kept, ops),
            'clipboard:cut'
          );
        } else if (sel) ops.runEdit(h, sel, '', 'clipboard:cut');
      }
      return true;
    },
    onRichPaste(h, ev, data, rawSel, ops) {
      if (h.pp) {
        h.pp = false;
        markPlainTextPaste(data);
      }
      ops.prevent(ev);
      if (h.ro) return true;
      const sel = ops.expandAtomic(h, rawSel);
      const f = inputFeatures(h.u);
      if (f.writeClipboardSelection && sel && sel !== rawSel) {
        ops.commitSel(h, sel, undefined, 'input:atomic-expand');
      }
      const upload =
        !isPlainTextPaste(data) &&
        data.files?.length &&
        f.getUploadSubmitFn?.(h.u);
      const inserted = !!(upload
        ? upload(data.files, { replaceEmpty: true })
        : ops.runCommand(
            h,
            'insertData',
            data,
            'clipboard:paste',
            (dt: any) => {
              const txt = dt?.getData
                ? String(dt.getData('text/plain') ?? '')
                : isString(dt?.text)
                  ? dt.text
                  : '';
              if (!txt) return false;
              if (!sel && !blockCount(h.u, h.r)) {
                return h.u.tx(
                  (tx) => {
                    tx.tags.add('paste');
                    ops.insertParaAt(h, tx, [0], txt);
                  },
                  { merge: false, origin: 'clipboard:paste' }
                );
              }
              if (
                sel &&
                !isPlainTextPaste(dt) &&
                ops.applyInputRules(h, sel.focus, 'paste', txt)
              ) {
                return true;
              }
              return (
                sel &&
                ops.runEdit(
                  h,
                  sel,
                  txt,
                  'clipboard:paste',
                  !isCol(sel) && !dt?.types && !!dt?.getData?.('text/html')
                )
              );
            }
          ));
      h.o.onPasteResult?.({ diagnostics: [], inserted });
      ops.syncSel(h);
      return true;
    },
    postApplyTextInTx(h, tx, sel, pt, text, initialMarks, ops) {
      ops.setPt(h, tx, pt);
      const active = getNodeAtDoc(tx.getValue(), pt.path, h.r);
      const carry = ops.leafMarks(ops.at(h, sel.anchor.path));
      if (carry) {
        if (!text && h.z & 4 && !pathEquals(sel.anchor.path, pt.path)) {
          tx.setStoredMarks(carry);
        } else if (isTextNode(active) && !active.text) {
          tx.setLeafMarks(
            pt.path,
            Object.fromEntries(Object.keys(carry).map((k) => [k, undefined])),
            h.r
          );
          tx.setStoredMarks(carry);
        }
      }
      if (initialMarks && text === '\n') tx.setStoredMarks(initialMarks);
    },
    recoverDetachedInput(h, ev, sel, ops) {
      const det = (el: HTMLElement | null | false) =>
        Boolean(el && !h.e.contains(el));
      if (
        blockCount(h.u, h.r) > 0 &&
        (det(sel && ops.bel(h, sel.focus.path[0])) ||
          det(ops.bel(h, 0)) ||
          (h.v.getMountedCount() > 0 && !h.e.childElementCount))
      ) {
        h.v.mountAll(
          childrenGet(h.u, h.r),
          (n) => h.u['~state']?.getNodeKey?.(n) ?? (0 as any),
          h.u['~state']?.getChunks?.(h.r) ?? null
        );
        const { data, inputType, isComposing } = ev;
        if (!h.ro && sel && !isComposing) {
          if (inputType.startsWith('delete')) ops.runRemove(h, sel, inputType);
          else if (inputType === 'insertText' && data) {
            ops.runEdit(h, sel, data, 'input:insertText');
          }
        }
        ops.syncSel(h, true);
        return true;
      }
      return false;
    },
    startNodeComp(h, ev, curSel, ops) {
      if (!canReplaceNode(h, curSel, ops)) {
        ops.noteRejected(h, ev as InputEvent);
        return;
      }
      const idx = curSel.paths[0]?.[0] ?? 0;
      if (h.z & 8) ops.scrollVv(h);
      ops.setLease(h, true, { offset: 0, path: [idx, 0] }, 'node');
      if (inNodeIme(h) && h.ih) {
        const r = ops.bel(h, idx)?.getBoundingClientRect();
        h.ih.style.cssText = `${IME_STYLE}left:${r?.left ?? 0}px;top:${r?.top ?? 0}px`;
        for (const p of curSel.paths) {
          const b = p.length === 1 ? ops.bel(h, p[0]) : null;
          if (b) {
            b.style.opacity = '0';
            (h.hd ??= []).push(b);
          }
        }
      }
    },
    syncObjSel(h, current, ops) {
      h.ss = null;
      if (selectionRoot(current) !== h.r) return;
      if (!(h.z & 2)) h.wake();
      const node = current.kind === 'node';
      const focus = node ? nodeFocusTarget(h.e, h.o.nodeSelectionFocus) : null;
      const active = getActiveElement(h.d);
      if (
        focus?.isConnected &&
        focus !== active &&
        !ops.ptrPressed(h) &&
        isIdleEl(active, h.d)
      ) {
        focus.focus({ preventScroll: true });
      }
      if (
        node &&
        canReplaceNode(h, current, ops) &&
        ops.focused(h) &&
        !ops.ptrPressed(h)
      ) {
        parkNodeIme(h, ops);
      } else ops.clearEditableSel(h);
    },
    watchKeyboard,
    wordDeleteOffset,
  });
