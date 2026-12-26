import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
} from '../core';
import {
  ATTR_FOREIGN,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  getAttr,
  hasAttr,
} from './dom-tree';
import type {
  EditorDomElement,
  WidgetHoleHooks,
  WidgetHoleInfo,
  WidgetHoleTracker,
} from './types';

const isTrue = (el: Element, attr: string) => getAttr(el, attr) === 'true';

export const findWidgetChild = (
  el: HTMLElement,
  attr: string
): HTMLElement | null => {
  for (const c of el.children) {
    if (isTrue(c, attr)) return c as HTMLElement;
  }
  return null;
};

const logicalParentOf = (node: HTMLElement) =>
  (node as { readonly __edLogicalParent?: HTMLElement | null })
    .__edLogicalParent;

export const extractWidgetParts = (el: EditorDomElement) => {
  let portalEl: HTMLElement | null = null;
  let contentDOM: HTMLElement | null = null;
  for (const c of el.children as Iterable<HTMLElement>) {
    if (!portalEl && isTrue(c, ATTR_WIDGET_PORTAL)) portalEl = c;
    contentDOM ??= isTrue(c, ATTR_WIDGET_CONTENT)
      ? c
      : c.tagName === 'TABLE'
        ? findWidgetChild(c, ATTR_WIDGET_CONTENT)
        : null;
  }
  if (!contentDOM && portalEl) {
    const linked = el.__edWidgetContent;
    if (linked && el.contains(linked)) contentDOM = linked;
    else if (!linked || logicalParentOf(linked) !== el) {
      const ok = getAttr(el, ATTR_WIDGET_KEY);
      for (const c of portalEl.querySelectorAll<HTMLElement>(
        `[${ATTR_WIDGET_CONTENT}="true"]`
      )) {
        const lp = logicalParentOf(c);
        const ek = getAttr(
          c.closest(`[${ATTR_NODE}="element"]`) ?? c,
          ATTR_NODE_KEY
        );
        if (
          c.closest(`[${ATTR_WIDGET_KEY}]`) === el &&
          !(lp && lp !== el && (!ok || getAttr(lp, ATTR_WIDGET_KEY) !== ok)) &&
          !(ek && ok && ek !== ok)
        ) {
          contentDOM = c;
          break;
        }
      }
    }
  }
  return { contentDOM, portalEl: portalEl ?? el };
};

export interface HoleTrackerAdapter {
  readonly extract: (el: EditorDomElement) => {
    readonly contentDOM: HTMLElement | null;
    readonly portalEl: HTMLElement;
  };
  readonly resolve: (
    el: EditorDomElement,
    matched: ElementNode,
    key: NodeKey,
    prevHole: WidgetHoleInfo | undefined,
    portalCache: Map<NodeKey, HTMLElement>,
    resolveKey: (n: Descendant) => NodeKey
  ) => {
    readonly container: HTMLElement;
    readonly contentDOM: HTMLElement | null;
    readonly recurse: HTMLElement | null;
  };
}

type HoleResolver = (
  el: EditorDomElement,
  matched: ElementNode,
  key: NodeKey,
  prev: WidgetHoleInfo | undefined,
  cache: Map<NodeKey, HTMLElement>,
  resolveKey: (n: Descendant) => NodeKey
) => readonly [HTMLElement, HTMLElement | null, HTMLElement | null];

const defaultResolveHole: HoleResolver = (el, matched) => {
  const { contentDOM, portalEl } = extractWidgetParts(el);
  return [
    portalEl,
    contentDOM,
    contentDOM && matched.children.some(isElementNode) ? contentDOM : null,
  ];
};

export function createBaseHoleTracker(
  hooks: WidgetHoleHooks | undefined,
  collectChildren: (el: HTMLElement) => Iterable<Element>,
  resolveHole: HoleResolver = defaultResolveHole,
  extract: (el: EditorDomElement) => {
    readonly contentDOM: HTMLElement | null;
    readonly portalEl: HTMLElement;
  } = extractWidgetParts
): WidgetHoleTracker {
  const activeHoles = new Map<NodeKey, WidgetHoleInfo>();
  const cache = new Map<NodeKey, HTMLElement>();
  let dirty = false;
  const walk = (
    el: EditorDomElement,
    fn: (h: EditorDomElement, k: NodeKey) => HTMLElement | null
  ) => {
    const key = getAttr(el, ATTR_WIDGET_KEY);
    const next = key ? fn(el, key) : el;
    if (!next || hasAttr(el, ATTR_FOREIGN) || hasAttr(el, ATTR_WIDGET_PORTAL)) {
      return;
    }
    for (const c of collectChildren(next)) walk(c as EditorDomElement, fn);
  };
  const drop = (k: NodeKey) =>
    activeHoles.delete(k) ? (hooks?.onHoleRemoved?.(k), (dirty = true)) : false;
  const dropAll = (m: Map<NodeKey, unknown>) => {
    for (const k of m.keys()) drop(k);
  };
  return {
    activeHoles,
    clearHoles() {
      const had = activeHoles.size > 0;
      dropAll(activeHoles);
      cache.clear();
      return had;
    },
    emitHolesSynced(force = false) {
      dropAll(cache);
      cache.clear();
      if (force || dirty) {
        dirty = false;
        hooks?.onSyncHoles?.(activeHoles);
      }
    },
    removeHolesInSubtree(rootEl, preserve = false) {
      if (!activeHoles.size) return false;
      let changed = false;
      walk(rootEl, (el, key) => {
        const hole = activeHoles.get(key);
        if (hole && rootEl.contains(hole.container)) {
          if (preserve) cache.set(key, hole.container);
          else {
            cache.delete(key);
            changed = drop(key) || changed;
          }
        }
        return hole?.contentDOM ?? extract(el).contentDOM;
      });
      return changed;
    },
    syncHolesInSubtree(rootEl, modelNode, resolveKey) {
      if (
        !hooks ||
        hooks.widgetTypes?.()?.size === 0 ||
        (isElementNode(modelNode) &&
          !hasAttr(rootEl, ATTR_WIDGET_KEY) &&
          modelNode.children.every(isTextNode))
      ) {
        return false;
      }
      let changed = false;
      walk(rootEl, (el, key) => {
        const matched = el.__edNode;
        if (!matched || !isElementNode(matched)) return el;
        const prev = activeHoles.get(key);
        const [container, contentDOM, recurse] = resolveHole(
          el,
          matched,
          key,
          prev,
          cache,
          resolveKey
        );
        cache.delete(key);
        if (
          !prev ||
          prev.container !== container ||
          prev.contentDOM !== contentDOM ||
          prev.node !== matched
        ) {
          const hole: WidgetHoleInfo = {
            container,
            contentDOM,
            key,
            node: matched,
          };
          activeHoles.set(key, hole);
          (prev ? hooks.onHoleUpdated : hooks.onHoleAdded)?.(hole);
          changed = true;
          dirty = true;
        }
        return recurse;
      });
      return changed;
    },
  };
}

export function createMinimalHoleTracker(
  hooks: WidgetHoleHooks | undefined,
  collectChildren: (el: HTMLElement) => Iterable<Element>,
  adapter?: HoleTrackerAdapter
): WidgetHoleTracker {
  return createBaseHoleTracker(
    hooks,
    collectChildren,
    adapter
      ? (el, matched, key, prev, cache, rk) => {
          const r = adapter.resolve(el, matched, key, prev, cache, rk);
          return [r.container, r.contentDOM, r.recurse];
        }
      : undefined,
    adapter?.extract
  );
}
