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

export const findWidgetChild = (
  el: HTMLElement,
  attr: string
): HTMLElement | null => {
  for (const c of el.children) {
    if (getAttr(c, attr) === 'true') return c as HTMLElement;
  }
  return null;
};

const logicalParentOf = (node: HTMLElement): HTMLElement | null | undefined =>
  (node as { readonly __edLogicalParent?: HTMLElement | null })
    .__edLogicalParent;

export const extractWidgetParts = (el: EditorDomElement) => {
  let portalEl: HTMLElement | null = null;
  let contentDOM: HTMLElement | null = null;
  for (const c of el.children as Iterable<HTMLElement>) {
    if (!portalEl && getAttr(c, ATTR_WIDGET_PORTAL) === 'true') portalEl = c;
    if (!contentDOM) {
      contentDOM =
        getAttr(c, ATTR_WIDGET_CONTENT) === 'true'
          ? c
          : c.tagName === 'TABLE'
            ? findWidgetChild(c, ATTR_WIDGET_CONTENT)
            : null;
    }
  }
  if (!contentDOM && portalEl) {
    const linked = el.__edWidgetContent;
    if (linked && el.contains(linked)) {
      contentDOM = linked;
    } else if (!linked || logicalParentOf(linked) !== el) {
      const ownerKey = getAttr(el, ATTR_WIDGET_KEY);
      for (const c of portalEl.querySelectorAll<HTMLElement>(
        `[${ATTR_WIDGET_CONTENT}="true"]`
      )) {
        if (c.closest(`[${ATTR_WIDGET_KEY}]`) !== el) continue;
        const lp = logicalParentOf(c);
        if (
          lp &&
          lp !== el &&
          (!ownerKey || getAttr(lp, ATTR_WIDGET_KEY) !== ownerKey)
        ) {
          continue;
        }
        const elemEl = c.closest(`[${ATTR_NODE}="element"]`);
        const elemKey = elemEl ? getAttr(elemEl, ATTR_NODE_KEY) : null;
        if (elemKey && ownerKey && elemKey !== ownerKey) continue;
        contentDOM = c;
        break;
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

export function createMinimalHoleTracker(
  hooks: WidgetHoleHooks | undefined,
  collectChildren: (el: HTMLElement) => Iterable<Element>,
  adapter?: HoleTrackerAdapter
): WidgetHoleTracker {
  const activeHoles = new Map<NodeKey, WidgetHoleInfo>();
  const cache = new Map<NodeKey, HTMLElement>();
  let dirty = false;
  const extract = adapter?.extract ?? extractWidgetParts;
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
  return {
    activeHoles,
    clearHoles: () => {
      const had = activeHoles.size > 0;
      for (const k of activeHoles.keys()) drop(k);
      cache.clear();
      return had;
    },
    emitHolesSynced: (force = false) => {
      for (const k of cache.keys()) drop(k);
      cache.clear();
      if (force || dirty) {
        dirty = false;
        hooks?.onSyncHoles?.(activeHoles);
      }
    },
    removeHolesInSubtree: (rootEl, preserve = false) => {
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
    syncHolesInSubtree: (rootEl, modelNode, resolveKey) => {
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
        let container: HTMLElement;
        let contentDOM: HTMLElement | null;
        let recurse: HTMLElement | null;
        if (adapter) {
          ({ container, contentDOM, recurse } = adapter.resolve(
            el,
            matched,
            key,
            prev,
            cache,
            resolveKey
          ));
        } else {
          ({ contentDOM, portalEl: container } = extract(el));
          recurse =
            contentDOM && matched.children.some(isElementNode)
              ? contentDOM
              : null;
        }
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
