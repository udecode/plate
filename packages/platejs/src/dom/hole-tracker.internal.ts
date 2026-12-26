import * as C from '../core';
import * as DT from './dom-tree';
import type * as T from './types';

const isTrue = (el: Element, attr: string) => DT.getAttr(el, attr) === 'true';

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

export const extractWidgetParts = (el: T.EditorDomElement) => {
  let portalEl: HTMLElement | null = null;
  let contentDOM: HTMLElement | null = null;
  for (const c of el.children as Iterable<HTMLElement>) {
    if (!portalEl && isTrue(c, DT.ATTR_WIDGET_PORTAL)) portalEl = c;
    contentDOM ??= isTrue(c, DT.ATTR_WIDGET_CONTENT)
      ? c
      : c.tagName === 'TABLE'
        ? findWidgetChild(c, DT.ATTR_WIDGET_CONTENT)
        : null;
  }
  if (!contentDOM && portalEl) {
    const linked = el.__edWidgetContent;
    if (linked && el.contains(linked)) contentDOM = linked;
    else if (!linked || logicalParentOf(linked) !== el) {
      const ok = DT.getAttr(el, DT.ATTR_WIDGET_KEY);
      for (const c of portalEl.querySelectorAll<HTMLElement>(
        `[${DT.ATTR_WIDGET_CONTENT}="true"]`
      )) {
        const lp = logicalParentOf(c);
        const ek = DT.getAttr(
          c.closest(`[${DT.ATTR_NODE}="element"]`) ?? c,
          DT.ATTR_NODE_KEY
        );
        if (
          c.closest(`[${DT.ATTR_WIDGET_KEY}]`) === el &&
          !(
            lp &&
            lp !== el &&
            (!ok || DT.getAttr(lp, DT.ATTR_WIDGET_KEY) !== ok)
          ) &&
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
  readonly extract: (el: T.EditorDomElement) => {
    readonly contentDOM: HTMLElement | null;
    readonly portalEl: HTMLElement;
  };
  readonly resolve: (
    el: T.EditorDomElement,
    matched: C.ElementNode,
    key: C.NodeKey,
    prevHole: T.WidgetHoleInfo | undefined,
    portalCache: Map<C.NodeKey, HTMLElement>,
    resolveKey: (n: C.Descendant) => C.NodeKey
  ) => {
    readonly container: HTMLElement;
    readonly contentDOM: HTMLElement | null;
    readonly recurse: HTMLElement | null;
  };
}

type HoleResolver = (
  el: T.EditorDomElement,
  matched: C.ElementNode,
  key: C.NodeKey,
  prev: T.WidgetHoleInfo | undefined,
  cache: Map<C.NodeKey, HTMLElement>,
  resolveKey: (n: C.Descendant) => C.NodeKey
) => readonly [HTMLElement, HTMLElement | null, HTMLElement | null];

const defaultResolveHole: HoleResolver = (el, matched) => {
  const { contentDOM, portalEl } = extractWidgetParts(el);
  return [
    portalEl,
    contentDOM,
    contentDOM && matched.children.some(C.isElementNode) ? contentDOM : null,
  ];
};

export function createBaseHoleTracker(
  hooks: T.WidgetHoleHooks | undefined,
  collectChildren: (el: HTMLElement) => Iterable<Element>,
  resolveHole: HoleResolver = defaultResolveHole,
  extract: (el: T.EditorDomElement) => {
    readonly contentDOM: HTMLElement | null;
    readonly portalEl: HTMLElement;
  } = extractWidgetParts
): T.WidgetHoleTracker {
  const activeHoles = new Map<C.NodeKey, T.WidgetHoleInfo>();
  const cache = new Map<C.NodeKey, HTMLElement>();
  let dirty = false;
  const walk = (
    el: T.EditorDomElement,
    fn: (h: T.EditorDomElement, k: C.NodeKey) => HTMLElement | null
  ) => {
    const key = DT.getAttr(el, DT.ATTR_WIDGET_KEY);
    const next = key ? fn(el, key) : el;
    if (
      !next ||
      DT.hasAttr(el, DT.ATTR_FOREIGN) ||
      DT.hasAttr(el, DT.ATTR_WIDGET_PORTAL)
    ) {
      return;
    }
    for (const c of collectChildren(next)) walk(c as T.EditorDomElement, fn);
  };
  const drop = (k: C.NodeKey) =>
    activeHoles.delete(k) ? (hooks?.onHoleRemoved?.(k), (dirty = true)) : false;
  const dropAll = (m: Map<C.NodeKey, unknown>) => {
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
        (C.isElementNode(modelNode) &&
          !DT.hasAttr(rootEl, DT.ATTR_WIDGET_KEY) &&
          modelNode.children.every(C.isTextNode))
      ) {
        return false;
      }
      let changed = false;
      walk(rootEl, (el, key) => {
        const matched = el.__edNode;
        if (!matched || !C.isElementNode(matched)) return el;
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
          const hole: T.WidgetHoleInfo = {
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
  hooks: T.WidgetHoleHooks | undefined,
  collectChildren: (el: HTMLElement) => Iterable<Element>,
  adapter?: HoleTrackerAdapter
): T.WidgetHoleTracker {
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
