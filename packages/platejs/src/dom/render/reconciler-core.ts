import * as C from '../../core';
import * as CD from '../create-dom';
import * as CL from '../create-leaf';
import * as DT from '../dom-tree';
import { createBaseHoleTracker } from '../hole-tracker.internal';
import type * as T from '../types';
import * as Q from './dom-queries';
import * as LP from './leaf-patcher';
import { patchAttrs, resolveBlockDirAttr } from './tiles';

function sameBlockProps(a: C.ElementNode, b: C.ElementNode): boolean {
  if (a.type !== b.type) return false;
  let n = 0;
  for (const k in a) {
    if (k === 'children') continue;
    n += 1;
    if (!Object.hasOwn(b, k) || a[k] !== b[k]) return false;
  }
  for (const k in b) if (k !== 'children') n -= 1;
  return !n;
}

export const subtreeContainsAnyType = (
  node: C.Descendant,
  types: ReadonlySet<string>
): boolean =>
  C.isElementNode(node) &&
  (types.has(node.type) ||
    node.children.some((c) => subtreeContainsAnyType(c, types)));

export interface DomReconcilerCore extends T.WidgetHoleTracker {
  readonly buildBlock: (
    node: C.Descendant,
    path: C.Path,
    resolveKey: ((n: C.Descendant) => C.NodeKey) | undefined,
    top?: boolean,
    insideInline?: boolean,
    patch?: CD.BlockPatch
  ) => T.EditorDomElement;
  readonly cursor: (
    parent: HTMLElement,
    track?: T.DOMSyncTrack,
    first?: ChildNode | null,
    end?: ChildNode | null,
    keep?: (child: ChildNode) => boolean,
    resolveKey?: (node: C.Descendant) => C.NodeKey
  ) => CD.ChildPatch;
  readonly detach: (child: ChildNode, track?: T.DOMSyncTrack) => void;
  readonly hasActiveWidgets: () => boolean;
  readonly isInsideRtl: () => boolean;
  readonly patchElementInPlace: (
    domEl: T.EditorDomElement,
    oldNode: C.Descendant | undefined,
    newNode: C.Descendant,
    path: C.Path,
    resolveKey: (n: C.Descendant) => C.NodeKey,
    track?: T.DOMSyncTrack,
    forceSpecRefresh?: boolean,
    isTopLevel?: boolean,
    insideInline?: boolean,
    onReplace?: (nextEl: T.EditorDomElement) => void
  ) => T.EditorDomElement;
}

export function createDomReconcilerCore(
  editable: HTMLElement,
  domSpec?: T.DOMSpec,
  widgetHooks?: T.WidgetHoleHooks,
  getSchema: () => C.CompiledSchema | undefined = () => undefined,
  getPlugins: () => C.CompiledPlugins | undefined = () => undefined,
  isReadOnly: () => boolean = () => false,
  editor?: C.Editor,
  rtlHost?: HTMLElement
): DomReconcilerCore {
  const doc = editable.ownerDocument;
  const isInsideRtl = () => {
    const h = editable.isConnected ? editable : (rtlHost ?? editable);
    return Boolean(
      h.closest ? h.closest('[dir="rtl"]') : DT.getAttr(h, 'dir') === 'rtl'
    );
  };
  const tracker = widgetHooks?.createHoleTracker
    ? widgetHooks.createHoleTracker({
        getSchema,
        hooks: widgetHooks,
        isReadOnly,
      })
    : createBaseHoleTracker(widgetHooks, Q.holeChildren);
  const hasActiveWidgets = () =>
    Boolean(widgetHooks) && widgetHooks?.widgetTypes?.()?.size !== 0;
  const removeHoles = (c: ChildNode) => {
    if (c.nodeType === 1) tracker.removeHolesInSubtree(c as HTMLElement, true);
  };
  const detach = (child: ChildNode, track?: T.DOMSyncTrack) => {
    removeHoles(child);
    LP.markTrack(track, child);
    Q.safeRemoveNode(child);
  };
  const markHosts = (
    domSpec as { readonly __edMarkHosts?: Set<HTMLElement> } | undefined
  )?.__edMarkHosts;
  const cursor: DomReconcilerCore['cursor'] = (
    parent,
    track,
    first,
    end,
    keep,
    resolveKey
  ) =>
    LP.createChildPatcher(
      parent,
      track,
      markHosts,
      first === undefined ? parent.firstChild : first,
      end ?? null,
      (c) =>
        !(c as T.EditorDomElement).__edNode &&
        Q.isNonLeafChromeNode(c, widgetHooks?.isFrameworkNode),
      removeHoles,
      keep,
      resolveKey
    );
  const buildBlock: DomReconcilerCore['buildBlock'] = (
    node,
    path,
    resolveKey,
    top,
    insideInline,
    patch
  ) =>
    CD.createBlockElement(
      doc,
      node,
      top ? path[0] : undefined,
      domSpec,
      widgetHooks,
      resolveKey,
      getSchema(),
      getPlugins(),
      path,
      isReadOnly(),
      insideInline ?? false,
      editor,
      patch,
      (isInsideRtl() ? 1 : 0) | (top && !widgetHooks ? 2 : 0)
    );
  const patchElementInPlace: DomReconcilerCore['patchElementInPlace'] = (
    domEl,
    oldNode,
    node,
    path,
    resolveKey,
    track,
    force,
    top,
    insideInline,
    onReplace
  ) => {
    const plugins = getPlugins();
    const schema = getSchema();
    const insideRtl = isInsideRtl();
    const refresh = Boolean(
      force || CL.kitInjectFlags(plugins) & CL.KIT_INJECT_PATH
    );
    if (top) domEl.__edBlockIdx = path[0];
    if (node === oldNode && !refresh) return domEl;
    const oldKey = Q.keyOf(domEl, resolveKey);
    const first = C.isElementNode(node) ? node.children[0] : null;
    if (
      !refresh &&
      domEl.__edTextNode &&
      C.isElementNode(node) &&
      C.isElementNode(oldNode) &&
      node.children.length === 1 &&
      C.isTextNode(first) &&
      first.text &&
      CL.isPlainTextLeaf(first) &&
      domEl.childNodes.length === 1 &&
      domEl.firstChild === domEl.__edTextNode &&
      CL.canRenderPlainText(domSpec, plugins, schema, editor, isReadOnly()) &&
      sameBlockProps(node, oldNode) &&
      oldKey === resolveKey(node)
    ) {
      const tn = domEl.__edTextNode;
      const raw = first.text;
      const extra = raw.endsWith('\n');
      LP.patchTextNodeMinimal(tn, extra ? `${raw}\n` : raw, track);
      if (extra) LP.wrapTrailingSoftBreak(tn, raw);
      DT.syncAttr(domEl, 'dir', resolveBlockDirAttr(node, insideRtl, schema));
      domEl.__edNode = node;
      return domEl;
    }
    const result = buildBlock(node, path, resolveKey, top, insideInline, {
      current: domEl,
      open(el, shell, content, model) {
        const target = Q.getContentContainer(el);
        const sole = model.children.length === 1 ? model.children[0] : null;
        if (
          refresh &&
          C.isTextNode(sole) &&
          !sole.text &&
          (target.querySelector(':scope > br') ||
            (!target.isConnected &&
              el.querySelector(`[${DT.ATTR_NODE}="element"] > br`)))
        ) {
          if (!target.isConnected) tracker.removeHolesInSubtree(el);
          return undefined;
        }
        const openTarget = () =>
          widgetHooks?.openSliceCursor?.(target, (old) => detach(old, track)) ??
          cursor(target, track, undefined, undefined, undefined, resolveKey);
        if (shell === el) return target === el ? openTarget() : undefined;
        const widget = DT.hasAttr(el, DT.ATTR_WIDGET_KEY);
        const wrapped = DT.hasAttr(el, DT.ATTR_WRAPPERS);
        if (
          el.nodeName !== shell.nodeName ||
          el.__edKey !== resolveKey(model) ||
          DT.getAttr(el, DT.ATTR_WIDGET_KEY) !==
            DT.getAttr(shell, DT.ATTR_WIDGET_KEY) ||
          DT.hasAttr(el, 'data-editor-void') !==
            DT.hasAttr(shell, 'data-editor-void') ||
          wrapped !== DT.hasAttr(shell, DT.ATTR_WRAPPERS) ||
          el.tagName === 'FIGURE' ||
          (widget &&
            ((el.firstElementChild &&
              DT.hasAttr(el.firstElementChild, 'data-widget-static')) ||
              (target === el && content !== shell && shell.contains(content))))
        ) {
          return undefined;
        }
        if (wrapped) {
          for (
            let f: HTMLElement | null = content, t: HTMLElement | null = target;
            f !== shell || t !== el;
            f = f.parentElement, t = t.parentElement
          ) {
            if (
              !f ||
              !t ||
              f === shell ||
              t === el ||
              f.tagName !== t.tagName
            ) {
              return undefined;
            }
            for (const { name, value } of f.attributes) {
              DT.syncAttr(t, name, value);
            }
          }
        }
        patchAttrs(el, shell);
        return widget && !shell.contains(content)
          ? { finish() {}, place() {}, take: () => undefined }
          : openTarget();
      },
      refresh,
    });
    if (result !== domEl) {
      domEl.before(result);
      onReplace?.(result);
      detach(domEl, track);
    }
    tracker.syncHolesInSubtree(result, node, resolveKey);
    return result;
  };
  return {
    activeHoles: tracker.activeHoles,
    buildBlock,
    clearHoles: () => tracker.clearHoles(),
    cursor,
    detach,
    emitHolesSynced: (f) => tracker.emitHolesSynced(f),
    hasActiveWidgets,
    isInsideRtl,
    patchElementInPlace,
    removeHolesInSubtree: (el, p) => tracker.removeHolesInSubtree(el, p),
    syncHolesInSubtree: (el, n, rk) => tracker.syncHolesInSubtree(el, n, rk),
  };
}

export interface SlotPinRegistry {
  readonly clearPins: (reason: T.SlotPinReason) => void;
  readonly firstPin: (reason: T.SlotPinReason) => number;
  readonly isPinned: (index: number, reason: T.SlotPinReason) => boolean;
  readonly masks: Map<number, number>;
  readonly pinBlock: (index: number, reason: T.SlotPinReason) => void;
  readonly shiftPins: (
    index: number,
    deleteCount: number,
    insertCount: number
  ) => void;
  readonly unpinBlock: (index: number, reason: T.SlotPinReason) => void;
}

export function createSlotPinRegistry(): SlotPinRegistry {
  const masks = new Map<number, number>();
  const bit = (r: T.SlotPinReason) =>
    r === 'composition' ? 1 : r === 'selection' ? 2 : 4;
  const set = (i: number, m: number) => (m ? masks.set(i, m) : masks.delete(i));
  const get = (i: number) => masks.get(i) ?? 0;
  return {
    clearPins: (r) => {
      const keep = ~bit(r);
      masks.forEach((m, i) => set(i, m & keep));
    },
    firstPin: (r) => {
      const b = bit(r);
      for (const [i, m] of masks) if (m & b) return i;
      return -1;
    },
    isPinned: (i, r) => Boolean(get(i) & bit(r)),
    masks,
    pinBlock: (i, r) => set(i, get(i) | bit(r)),
    shiftPins: (index, del, ins) => {
      const prev = [...masks];
      masks.clear();
      const d = ins - del;
      for (const [i, m] of prev) {
        if (i < index || i >= index + del) masks.set(i < index ? i : i + d, m);
      }
    },
    unpinBlock: (i, r) => set(i, get(i) & ~bit(r)),
  };
}

export function resolvePinnedKeys(
  pins: SlotPinRegistry,
  spans: readonly C.ChunkDiffSpan[],
  getOldKey: (oldIndex: number) => C.NodeKey | undefined,
  getNextNode: (nextIndex: number) => C.Descendant | undefined,
  resolveKey: (node: C.Descendant) => C.NodeKey
): Map<
  C.NodeKey,
  { readonly nextIdx: number; readonly oldIdx: number }
> | null {
  let out: Map<
    C.NodeKey,
    { readonly nextIdx: number; readonly oldIdx: number }
  > | null = null;
  for (const [oldIdx, mask] of pins.masks) {
    const key = mask & 1 ? getOldKey(oldIdx) : undefined;
    if (key === undefined) continue;
    if (!out) out = new Map();
    const map = out;
    let cand = oldIdx;
    for (const s of spans) {
      if (oldIdx < s.prevStart) break;
      if (oldIdx < s.prevEnd) {
        cand = -1;
        break;
      }
      cand += s.nextEnd - s.nextStart - (s.prevEnd - s.prevStart);
    }
    const match = (j: number) => {
      const n = getNextNode(j);
      return Boolean(
        n && resolveKey(n) === key && map.set(key, { nextIdx: j, oldIdx })
      );
    };
    if (cand < 0 || !match(cand)) {
      spans.some((s) => {
        for (let j = s.nextStart; j < s.nextEnd; j += 1) {
          if (match(j)) return true;
        }
        return false;
      });
    }
  }
  return out;
}
