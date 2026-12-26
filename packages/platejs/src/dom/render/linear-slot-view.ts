import * as C from '../../core';
import * as CL from '../create-leaf';
import * as DT from '../dom-tree';
import type * as T from '../types';
import { getChildAt, isRootChrome, keyOf } from './dom-queries';
import * as RCore from './reconciler-core';
import * as TL from './tiles';

export function createLinearSlotView(
  editable: HTMLElement,
  domSpec?: T.DOMSpec,
  widgetHooks?: T.WidgetHoleHooks,
  isReadOnly?: () => boolean,
  editor?: C.Editor,
  options?: Pick<
    T.MountOptions,
    | 'adoptDom'
    | 'estimatedBlockSize'
    | 'overscan'
    | 'viewportHeightPx'
    | 'virtualize'
  >,
  rtlHost?: HTMLElement
): T.MountedBlockSlotView {
  const getSchema = () => editor?.state.schema;
  const getPlugins = () => editor?.state.plugins;
  const {
    activeHoles,
    buildBlock,
    clearHoles,
    cursor,
    detach,
    emitHolesSynced,
    hasActiveWidgets,
    isInsideRtl,
    patchElementInPlace,
    syncHolesInSubtree,
  } = RCore.createDomReconcilerCore(
    editable,
    domSpec,
    widgetHooks,
    getSchema,
    getPlugins,
    isReadOnly,
    editor,
    rtlHost
  );
  const doc = editable.ownerDocument;
  const pins = RCore.createSlotPinRegistry();
  const { clearPins, isPinned, masks, pinBlock, shiftPins } = pins;
  const kids = editable.children;
  let blocks: T.EditorDomElement[] = [];
  let mountedCount = 0;
  let prevChildren: readonly C.Descendant[] = [];
  let prevChunks: C.ChunkedList<C.Descendant> | null = null;
  let lastResolveKey: ((node: C.Descendant) => C.NodeKey) | undefined;
  const spacer = options?.virtualize ? doc.createElement('div') : null;
  spacer?.setAttribute('data-virtual-spacer', 'true');
  const step = Math.max(1, options?.estimatedBlockSize ?? 32);
  const mounted = spacer ? new Map<number, T.EditorDomElement>() : null;
  let scroller: HTMLElement | null = null;

  const setSnapshot = (
    children: readonly C.Descendant[] | null | undefined,
    chunks: C.ChunkedList<C.Descendant> | null | undefined
  ) => {
    prevChunks = chunks ?? null;
    prevChildren = prevChunks ? [] : (children ?? prevChildren);
    mountedCount = prevChunks
      ? prevChunks.length
      : (children?.length ?? mountedCount);
    if (spacer) spacer.style.height = `${mountedCount * step}px`;
  };
  const at = (i: number) => getChildAt(prevChunks, prevChildren, i);
  const getBlockElement = (i: number): T.EditorDomElement | null => {
    if (i < 0 || i >= mountedCount) return null;
    if (mounted) return mounted.get(i) ?? null;
    const cached = blocks[i];
    if (cached?.parentNode === editable) return cached;
    const el = (Array.from(kids).filter(
      (c) =>
        !isRootChrome(c) &&
        ((c as T.EditorDomElement).__edKey != null || DT.isEditorElementHost(c))
    )[i] ?? kids[i]) as T.EditorDomElement | undefined;
    return el ? ((el.__edBlockIdx = i), (blocks[i] = el)) : null;
  };
  const draw = (
    start = 0,
    nextEnd = mountedCount,
    track?: T.DOMSyncTrack,
    firstNode: ChildNode | null = editable.firstChild,
    endNode: ChildNode | null = null,
    pool?: Map<C.NodeKey, T.EditorDomElement>,
    syncHoles = true
  ) => {
    let rangeStart = start;
    let rangeEnd = nextEnd;
    if (mounted) {
      const top = scroller?.scrollTop ?? 0;
      const vh = options?.viewportHeightPx || scroller?.clientHeight || 600;
      const os = Math.max(0, options?.overscan ?? 8);
      rangeStart = Math.max(0, Math.floor(top / step) - os);
      rangeEnd = Math.min(mountedCount, Math.ceil((top + vh) / step) + os);
      mounted.clear();
    }
    const range = cursor(
      editable,
      track,
      spacer ? spacer.nextSibling : firstNode,
      spacer ? null : endNode,
      pool
        ? (c) => pool.get((c as T.EditorDomElement).__edKey as C.NodeKey) === c
        : undefined,
      lastResolveKey
    );
    let y = rangeStart * step;
    let mutated = false;
    for (let i = rangeStart; i < rangeEnd; i++) {
      const node = at(i);
      if (!node) continue;
      const key = lastResolveKey?.(node);
      const old =
        key !== undefined ? (range.take(key) ?? pool?.get(key)) : undefined;
      if (old && key !== undefined) pool?.delete(key);
      const pinned = old && isPinned(i, 'composition') ? old : null;
      if (pinned) pinned.__edBlockIdx = i;
      else mutated = true;
      const el =
        pinned ??
        (old && lastResolveKey
          ? patchElementInPlace(
              old,
              old.__edNode,
              node,
              [i],
              lastResolveKey,
              track,
              false,
              true
            )
          : buildBlock(node, [i], lastResolveKey, true));
      el.__edBlockIdx = i;
      range.place(el, Boolean(pinned));
      if (!old && lastResolveKey) syncHolesInSubtree(el, node, lastResolveKey);
      if (mounted) {
        DT.setRuntimeStyle(el, 'virtual', {
          'inset-inline': '0',
          position: 'absolute',
          top: '0',
          transform: `translateY(${y}px)`,
        });
        y += step * (el.textContent ?? '').split('\n').length;
        el.setAttribute('data-virtual-slot', 'true');
        mounted.set(i, el);
      } else blocks[i] = el;
    }
    range.finish();
    if (syncHoles && mutated) emitHolesSynced();
    return mutated;
  };
  const reset = (
    children: readonly C.Descendant[],
    resolveKey?: (node: C.Descendant) => C.NodeKey,
    chunks?: C.ChunkedList<C.Descendant> | null
  ) => {
    const hadHoles = clearHoles();
    lastResolveKey = resolveKey;
    setSnapshot(children, chunks);
    return hadHoles;
  };
  const mountAll: T.MountedBlockSlotView['mountAll'] = (
    children,
    resolveKey,
    chunks
  ) => {
    const hadHoles = reset(children, resolveKey, chunks);
    if (spacer) {
      editable.replaceChildren(spacer);
      draw();
    } else {
      blocks.length = mountedCount;
      if (!mountedCount) editable.replaceChildren();
      else {
        const plugins = getPlugins();
        const schema = getSchema();
        const protos: Record<string, HTMLElement | null> | null =
          !domSpec?.element &&
          !(
            CL.kitInjectFlags(plugins) &
            (CL.KIT_INJECT_PATH |
              CL.KIT_INJECT_SIBLINGS |
              CL.KIT_INJECT_UNKEYED_NODE)
          ) &&
          CL.canRenderPlainText(
            domSpec,
            plugins,
            schema,
            editor,
            isReadOnly?.()
          )
            ? Object.create(null)
            : null;
        const tileTable =
          protos &&
          plugins
            ?.getFacet(C.contributionFacet)
            .some((e) => e.id === 'view.block-spec')
            ? TL.createCompiledTileTable(
                doc,
                domSpec,
                plugins,
                schema,
                widgetHooks,
                isReadOnly?.(),
                editor
              )
            : null;
        const insideRtl = isInsideRtl();
        const hasWidgets = hasActiveWidgets();
        const frag = doc.createDocumentFragment();
        let i = 0;
        for (const list of prevChunks ? prevChunks.chunks : [prevChildren]) {
          for (const node of list) {
            const idx = i;
            i += 1;
            if (!node) continue;
            const elNode =
              protos && C.isElementNode(node) && node.children.length === 1
                ? node
                : null;
            const leaf = elNode ? elNode.children[0] : null;
            const tk =
              elNode &&
              leaf &&
              C.isTextNode(leaf) &&
              leaf.text &&
              !leaf.text.endsWith('\n') &&
              CL.isPlainTextLeaf(leaf) &&
              TL.isPlainBlockProps(elNode)
                ? typeof elNode.level === 'number' ||
                  typeof elNode.level === 'string'
                  ? `${elNode.type}${elNode.level}`
                  : elNode.type
                : '';
            const proto =
              tk && elNode
                ? (protos?.[tk] ??
                  tileTable?.resolvePlain(elNode)?.proto ??
                  null)
                : null;
            let el: T.EditorDomElement;
            if (proto) {
              el = proto.cloneNode(false) as T.EditorDomElement;
              const d = TL.resolveBlockDirAttr(
                node as C.ElementNode,
                insideRtl,
                schema
              );
              if (d) el.setAttribute('dir', d);
              el.__edTextNode = el.appendChild(
                doc.createTextNode((leaf as C.TextNode).text)
              );
              if (hasWidgets && resolveKey) {
                el.setAttribute(
                  DT.ATTR_NODE_KEY,
                  String((el.__edKey = resolveKey(node)))
                );
              }
              el.__edBlockIdx = idx;
              el.__edNode = node;
            } else {
              el = buildBlock(node, [idx], resolveKey, true);
              if (hasWidgets && resolveKey) {
                syncHolesInSubtree(el, node, resolveKey);
              }
              if (tk && protos && !(tk in protos)) {
                const p =
                  el.__edTextNode && !DT.hasAttr(el, DT.ATTR_FOREIGN)
                    ? (el.cloneNode(false) as HTMLElement)
                    : null;
                p?.removeAttribute('dir');
                p?.removeAttribute(DT.ATTR_NODE_KEY);
                protos[tk] = p;
              }
            }
            blocks[idx] = el;
            frag.appendChild(el);
          }
        }
        editable.replaceChildren(frag);
        if (activeHoles.size) emitHolesSynced();
      }
    }
    if (hadHoles && !activeHoles.size) emitHolesSynced(true);
  };
  const adoptDom = options?.adoptDom;
  const adoptAll: T.MountedBlockSlotView['adoptAll'] = adoptDom
    ? (children, resolveKey, chunks) => {
        if (
          !adoptDom(editable, children, resolveKey, {
            domSpec,
            editor,
            getPlugins,
            getSchema,
            hasActiveWidgets,
            isReadOnly,
            widgetHooks,
          })
        ) {
          mountAll(children, resolveKey, chunks);
          return;
        }
        const hadHoles = reset(children, resolveKey, chunks);
        blocks.length = mountedCount;
        const sync = hasActiveWidgets() && resolveKey;
        for (let i = 0; i < mountedCount; i += 1) {
          const el = kids[i] as T.EditorDomElement;
          blocks[i] = el;
          if (sync && children[i]) syncHolesInSubtree(el, children[i], sync);
        }
        emitHolesSynced(hadHoles || activeHoles.size > 0);
      }
    : undefined;
  const onScroll = () => draw();
  const reconcileSpans: NonNullable<
    T.MountedBlockSlotView['reconcileSpans']
  > = (spans, nodes, list, resolveKey, track, deferComposingBlock) => {
    lastResolveKey = resolveKey;
    const oldCount = mountedCount;
    const spanDelta = (s: C.ChunkDiffSpan) =>
      s.nextEnd - s.nextStart - (s.prevEnd - s.prevStart);
    if (masks.size) {
      const compResolved = RCore.resolvePinnedKeys(
        pins,
        spans,
        (i) => {
          const n = at(i);
          return (
            keyOf(getBlockElement(i), resolveKey) ??
            (n ? resolveKey(n) : undefined)
          );
        },
        (i) => getChildAt(list, nodes, i),
        resolveKey
      );
      for (const s of spans) {
        if (spanDelta(s)) {
          shiftPins(
            s.nextStart,
            s.prevEnd - s.prevStart,
            s.nextEnd - s.nextStart
          );
        }
      }
      if (compResolved) {
        clearPins('composition');
        for (const { nextIdx } of compResolved.values()) {
          pinBlock(nextIdx, 'composition');
          deferComposingBlock?.(nextIdx);
        }
      }
    }
    setSnapshot(nodes, list);
    const hasStructural = spans.some(spanDelta);
    const bulkStart =
      !spacer && oldCount > 0 && blocks[0]?.parentNode !== editable
        ? 0
        : hasStructural &&
            CL.kitInjectFlags(getPlugins?.()) & CL.KIT_INJECT_PATH
          ? spans[0].prevStart
          : -1;
    if (spacer || bulkStart >= 0) {
      const from = Math.max(bulkStart, 0);
      if (!spacer) blocks.length = mountedCount;
      draw(
        from,
        mountedCount,
        track,
        from ? (blocks[from] ?? kids[from] ?? null) : editable.firstChild
      );
      return true;
    }
    const pool =
      spans.length > 1 ? new Map<C.NodeKey, T.EditorDomElement>() : undefined;
    if (pool) {
      for (const s of spans) {
        for (let i = s.prevStart; i < s.prevEnd; i += 1) {
          const el = blocks[i];
          const k = keyOf(el, resolveKey);
          if (el && k !== undefined) pool.set(k, el);
        }
      }
    }
    if (hasStructural) {
      const next = new Array<T.EditorDomElement>(mountedCount);
      let p = 0;
      let n = 0;
      for (const s of spans) {
        while (p < s.prevStart) {
          const el = blocks[p];
          p += 1;
          if (el) el.__edBlockIdx = n;
          next[n] = el;
          n += 1;
        }
        p = s.prevEnd;
        n = s.nextEnd;
      }
      while (p < oldCount) {
        const el = blocks[p];
        p += 1;
        if (el) el.__edBlockIdx = n;
        next[n] = el;
        n += 1;
      }
      blocks = next;
    }
    let changed = false;
    for (const s of spans) {
      const before = blocks[s.nextStart - 1];
      const after = blocks[s.nextEnd];
      if (
        draw(
          s.nextStart,
          s.nextEnd,
          track,
          before?.parentNode === editable
            ? before.nextSibling
            : editable.firstChild,
          after?.parentNode === editable ? after : null,
          pool,
          false
        ) ||
        spanDelta(s)
      ) {
        changed = true;
      }
    }
    pool?.forEach((el) => detach(el, track));
    if (changed) emitHolesSynced();
    return changed;
  };
  return {
    ...pins,
    adoptAll,
    attach: spacer
      ? (_, target) => {
          scroller = target ?? editable;
          editable.style.position = 'relative';
          scroller.addEventListener('scroll', onScroll, { passive: true });
        }
      : undefined,
    destroy: () => {
      scroller?.removeEventListener('scroll', onScroll);
      mounted?.clear();
      blocks.length = 0;
      clearHoles();
      masks.clear();
      prevChildren = [];
      prevChunks = null;
    },
    getActiveHoles: () => activeHoles,
    getBlockElement,
    getMountedCount: () => mounted?.size ?? mountedCount,
    getPrevChildren: () =>
      prevChunks ? C.chunkedToArray(prevChunks) : prevChildren,
    getPrevChunks: () => prevChunks,
    getTotalCount: () => mountedCount,
    isVirtualized: Boolean(spacer),
    mountAll,
    patchBlock: (index, node, dirtyFlags, resolveKey) => {
      const el = getBlockElement(index);
      if (!el || isPinned(index, 'composition')) return;
      const rk = resolveKey ?? lastResolveKey;
      if (!rk) return;
      keyOf(el, rk);
      const nextEl = patchElementInPlace(
        el,
        el.__edNode ?? at(index),
        node,
        [index],
        rk,
        undefined,
        dirtyFlags !== 0,
        true
      );
      if (!mounted) blocks[index] = nextEl;
      if (spacer) draw();
      else emitHolesSynced();
    },
    reconcileSpans,
    scrollTo: spacer
      ? (top) => {
          if (scroller) scroller.scrollTop = top;
          draw();
        }
      : undefined,
  };
}
