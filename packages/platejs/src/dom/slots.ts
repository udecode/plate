import {
  type ChunkedList,
  chunkedGet,
  type Descendant,
  type Editor,
  isElementNode,
  type NodeKey,
} from '../core';
import { createBlockElement, hydrateNewBlockElement } from './create-dom';
import {
  ATTR_NODE_KEY,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_PORTAL,
} from './dom-tree';
import { estimateBlockHeight } from './height-map';
import { adoptLeaf, bindLeaf } from './input/leaf-points';
import { createSlotPinRegistry } from './reconciler';
import type {
  DOMSpec,
  EditorDomElement,
  MountOptions,
  MountedBlockSlotView,
  WidgetHoleInfo,
} from './types';

function keyOf(node: Node | null) {
  if (node?.nodeType !== 1) return null;
  const el = node as Element;
  return el.hasAttribute(ATTR_WIDGET_PORTAL)
    ? ATTR_WIDGET_PORTAL
    : el.getAttribute(ATTR_NODE_KEY);
}

/** Match model children by identity. Unkeyed leaf wrappers may share a tag with a widget. */
function patch(current: Node, next: Node): Node {
  if (current.nodeName !== next.nodeName || keyOf(current) !== keyOf(next)) {
    current.parentNode?.replaceChild(next, current);
    return next;
  }
  adoptLeaf(current, next);
  if (next.nodeType !== 1) {
    if (current.nodeValue !== next.nodeValue) {
      current.nodeValue = next.nodeValue;
    }
    return current;
  }
  const el = current as EditorDomElement;
  const fresh = next as EditorDomElement;
  if (
    el.hasAttribute(ATTR_WIDGET_PORTAL) &&
    !el.hasAttribute('data-widget-static') &&
    !fresh.hasAttribute('data-widget-static')
  ) {
    return el;
  }
  if (el.hasAttribute(ATTR_WIDGET_KEY)) {
    // Widget hosts can move content into their portal. Keep editing that exact subtree.
    const selector = `[${ATTR_WIDGET_CONTENT}]`;
    const content = el.firstElementChild?.querySelector(selector);
    const replacement = content && fresh.querySelector(selector);
    if (content && replacement) {
      patch(content, replacement);
      replacement.remove();
    }
  }
  for (const name of el.getAttributeNames()) {
    if (!fresh.hasAttribute(name)) el.removeAttribute(name);
  }
  for (const { name, value } of Array.from(fresh.attributes)) {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
  let child = el.firstChild;
  let keyed: Map<string, ChildNode> | undefined;
  for (const part of Array.from(next.childNodes)) {
    const key = keyOf(part);
    if (!child) {
      el.append(part);
    } else if (key !== keyOf(child)) {
      if (key && !keyed) {
        keyed = new Map();
        for (
          let node: ChildNode | null = child;
          node;
          node = node.nextSibling
        ) {
          const id = keyOf(node);
          if (id) keyed.set(id, node);
        }
      }
      const match = key && keyed?.get(key);
      if (match) {
        child.before(match);
        patch(match, part);
      } else {
        child.before(part);
      }
    } else {
      child = patch(child, part).nextSibling;
    }
  }
  while (child) {
    const sibling = child.nextSibling;
    child.remove();
    child = sibling;
  }
  el.__edKey = fresh.__edKey;
  el.__edTextNode = undefined;
  if (fresh.__edNode) {
    hydrateNewBlockElement(el, fresh.__edNode, fresh.__edBlockIdx);
  }
  return el;
}

/** Window estimated rows in document order. The toroidal driver also measures and recycles rows. */
export function createSlots(
  editable: HTMLElement,
  editor: Editor,
  options: MountOptions,
  domSpec: DOMSpec | undefined,
  isReadOnly: () => boolean,
  key: (node: Descendant) => NodeKey
): MountedBlockSlotView {
  const { widgetHooks: hooks, virtualize = false } = options;
  const doc = editable.ownerDocument;
  const pins = createSlotPinRegistry();
  const holes = new Map<NodeKey, WidgetHoleInfo>();
  const mounted = new Map<number, EditorDomElement>();
  const offsets = [0];
  const overscan = Math.max(0, options.overscan ?? 8);
  const spacer = virtualize ? doc.createElement('div') : null;
  spacer?.setAttribute('data-virtual-spacer', 'true');
  let scroller: HTMLElement | null = null;
  let changed: (() => void) | undefined;
  let children: readonly Descendant[] = [];
  let chunks: ChunkedList<Descendant> | null = null;
  const count = () => chunks?.length ?? children.length;
  const snapshot: NonNullable<MountedBlockSlotView['setPrevSnapshot']> = (
    nodes,
    list
  ) => {
    children = nodes ?? [];
    chunks = list ?? null;
    if (spacer) {
      for (let i = 0; i < count(); i++) {
        const node = chunks ? chunkedGet(chunks, i) : children[i];
        offsets[i + 1] =
          offsets[i] +
          Math.max(
            1,
            options.estimatedBlockSize ??
              (node ? estimateBlockHeight(node) : 32)
          );
      }
      spacer.style.height = `${offsets[count()]}px`;
    }
  };
  const publish = () => {
    if (!hooks) return;
    const live = new Set<NodeKey>();
    const visit = (el: EditorDomElement) => {
      const node = el.__edNode;
      if (!node || !isElementNode(node)) return;
      const k = key(node);
      const container = el.querySelector<HTMLElement>(
        `[${ATTR_WIDGET_PORTAL}]`
      );
      if (!container) return;
      live.add(k);
      const contentDOM = el.querySelector<HTMLElement>(
        `[${ATTR_WIDGET_CONTENT}]`
      );
      const prev = holes.get(k);
      if (
        prev?.container === container &&
        prev.node === node &&
        prev.contentDOM === contentDOM
      ) {
        return;
      }
      const hole = { container, contentDOM, key: k, node };
      holes.set(k, hole);
      (prev ? hooks.onHoleUpdated : hooks.onHoleAdded)?.(hole);
    };
    for (const el of mounted.values()) {
      if (el.hasAttribute(ATTR_WIDGET_KEY)) visit(el);
      el.querySelectorAll<EditorDomElement>(`[${ATTR_WIDGET_KEY}]`).forEach(
        visit
      );
    }
    for (const k of holes.keys()) {
      if (!live.has(k)) {
        holes.delete(k);
        hooks.onHoleRemoved?.(k);
      }
    }
    hooks.onSyncHoles?.(holes);
  };
  const render = (i: number, node: Descendant, old?: EditorDomElement) => {
    const fresh = createBlockElement(
      doc,
      node,
      i,
      domSpec,
      hooks,
      key,
      editor.kit.schema,
      editor.kit,
      [i],
      isReadOnly(),
      false,
      editor,
      bindLeaf
    );
    const el = old ? (patch(old, fresh) as EditorDomElement) : fresh;
    if (spacer) {
      el.style.position = 'absolute';
      el.style.insetInline = '0';
      el.setAttribute('data-virtual-slot', 'true');
      el.style.top = '0';
      el.style.transform = `translateY(${offsets[i]}px)`;
    }
    mounted.set(i, el);
    return el;
  };
  const draw = (adopt = false, refresh = false) => {
    const size = count();
    let start = 0;
    let end = size;
    if (spacer) {
      const offset = scroller?.scrollTop ?? 0;
      const bottom =
        offset + (options.viewportHeightPx || scroller?.clientHeight || 600);
      while (start < size && offsets[start + 1] <= offset) start += 1;
      end = start;
      while (end < size && offsets[end] < bottom) end += 1;
      start = Math.max(0, start - overscan);
      end = Math.min(size, end + overscan);
    }
    const previous = new Map<NodeKey, EditorDomElement>();
    for (const el of mounted.values()) {
      if (el.__edKey != null) previous.set(el.__edKey, el);
    }
    mounted.clear();
    let cursor = spacer ? spacer.nextSibling : editable.firstChild;
    const drawOne = (i: number) => {
      const node = chunks ? chunkedGet(chunks, i) : children[i];
      if (!node) return;
      const old =
        previous.get(key(node)) ??
        (adopt ? (editable.children[i] as EditorDomElement) : undefined);
      let el: EditorDomElement;
      if (
        old &&
        (pins.isPinned(i, 'composition') ||
          (!refresh && old.__edNode === node && old.__edBlockIdx === i))
      ) {
        el = old;
        mounted.set(i, el);
      } else {
        const atCursor = old === cursor;
        el = render(i, node, old);
        if (atCursor) cursor = el;
      }
      if (!cursor) editable.append(el);
      else if (el !== cursor) cursor.before(el);
      cursor = el.nextSibling;
    };
    for (const i of pins.masks.keys()) if (i < start) drawOne(i);
    for (let i = start; i < end; i++) drawOne(i);
    for (const i of pins.masks.keys()) if (i >= end && i < size) drawOne(i);
    while (cursor) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
    publish();
  };
  const scroll = () => {
    draw();
    changed?.();
  };
  const patchBlock = (i: number, node: Descendant) => {
    const old = mounted.get(i);
    if (old && !pins.isPinned(i, 'composition')) {
      render(i, node, old);
      if (spacer) {
        for (const [index, el] of mounted) {
          el.style.transform = `translateY(${offsets[index]}px)`;
        }
      }
      publish();
    }
  };
  const { position } = editable.style;
  return {
    ...pins,
    adoptAll(nodes, _, list) {
      snapshot(nodes, list ?? null);
      draw(true);
    },
    attach(_, target) {
      if (!spacer) return;
      scroller = target ?? editable;
      editable.style.position = 'relative';
      scroller.addEventListener('scroll', scroll, { passive: true });
    },
    destroy() {
      scroller?.removeEventListener('scroll', scroll);
      if (spacer) editable.style.position = position;
      mounted.clear();
      publish();
    },
    getActiveHoles: () => holes,
    getBlockElement: (i) => mounted.get(i) ?? null,
    getMountedBlockIndices: () => mounted.keys(),
    getMountedCount: () => mounted.size,
    getPrevChildren: () => children,
    getPrevChunks: () => chunks,
    getTotalCount: count,
    isVirtualized: virtualize,
    mountAll(nodes, _, list) {
      snapshot(nodes, list ?? null);
      if (spacer) editable.replaceChildren(spacer);
      draw(false, true);
    },
    onViewportChange(fn) {
      changed = fn;
      return () => {
        changed = undefined;
      };
    },
    patchBlock,
    reconcileRange(start, prevEnd, nextEnd, nodes, list, _, track) {
      snapshot(nodes, list ?? null);
      if (prevEnd === nextEnd && nextEnd === start + 1) {
        const node = list ? chunkedGet(list, start) : nodes?.[start];
        if (node) patchBlock(start, node);
      } else {
        if (track) track.structural = true;
        draw();
      }
      return true;
    },
    scrollTo: spacer
      ? (top) => {
          if (scroller) scroller.scrollTop = top;
          scroll();
        }
      : undefined,
    setPrevSnapshot: snapshot,
  };
}
