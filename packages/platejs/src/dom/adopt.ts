import {
  type CompiledPlugins,
  type CompiledSchema,
  type Descendant,
  type Editor,
  injectFacet,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
} from '../core';
import { hydrateNewBlockElement, resolveTile, TileFlag } from './create-dom';
import {
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  ATTR_WIDGET_KEY,
  getAttr,
  hasAttr,
  isEditorElementHost,
  isOutsideContent,
  syncAttr,
} from './dom-tree';
import { collectDirectChildElements, getContentContainer } from './reconciler';
import type { DOMSpec, EditorDomElement, WidgetHoleHooks } from './types';

export interface AdoptLinearDomOptions {
  readonly domSpec?: DOMSpec;
  readonly editor?: Editor;
  readonly getPlugins?: () => CompiledPlugins | undefined;
  readonly getSchema?: () => CompiledSchema | undefined;
  readonly hasActiveWidgets: () => boolean;
  readonly isReadOnly?: () => boolean;
  readonly widgetHooks?: WidgetHoleHooks;
}

/** Hydrates pre-rendered DOM children in place when their tags and types match the model. */
export function adoptLinearDom(
  editable: HTMLElement,
  children: readonly Descendant[],
  resolveKey: ((node: Descendant) => NodeKey) | undefined,
  opts: AdoptLinearDomOptions
): boolean {
  const kids = editable.children;
  if (kids.length !== children.length) return false;
  const { domSpec, editor, widgetHooks } = opts;
  const widgets = opts.hasActiveWidgets() && resolveKey;
  const curKit = opts.getPlugins?.();
  const curSchema = opts.getSchema?.();
  const curRo = opts.isReadOnly?.() ?? false;
  const needsTile = Boolean(
    curKit?.getFacet(injectFacet).length || domSpec?.element || widgets
  );
  const adopt = (
    el: EditorDomElement | undefined,
    node: Descendant,
    path: Path,
    insideInline = false
  ): boolean => {
    if (!el) return false;
    if (!isElementNode(node)) return true;
    if (!isEditorElementHost(el) || getAttr(el, ATTR_TYPE) !== node.type) {
      return false;
    }
    const tileFlags = needsTile
      ? resolveTile(
          node,
          path,
          domSpec,
          curKit,
          curSchema,
          widgetHooks,
          insideInline,
          curRo,
          editor
        )[0]
      : 0;
    const widget = Boolean(tileFlags & TileFlag.Widget);
    if (widgets && widget !== hasAttr(el, ATTR_WIDGET_KEY)) return false;
    hydrateNewBlockElement(
      el,
      node,
      path.length === 1 ? path[0] : undefined,
      resolveKey
    );
    if (el.__edKey != null) {
      const k = String(el.__edKey);
      if (widget) syncAttr(el, ATTR_WIDGET_KEY, k);
      syncAttr(el, ATTR_NODE_KEY, k);
    }
    widgetHooks?.adoptElement?.({ el, node, path, resolveKey, widget });
    const container = getContentContainer(el);
    if (resolveKey && node.children.some(isTextNode)) {
      const textHosts: EditorDomElement[] = [];
      const scanText = (parent: HTMLElement): void => {
        for (const ch of parent.children) {
          const ce = ch as EditorDomElement;
          if (isOutsideContent(ce) || isEditorElementHost(ce)) continue;
          if (getAttr(ce, ATTR_NODE) === 'text') textHosts.push(ce);
          else scanText(ce);
        }
      };
      scanText(container);
      let ti = 0;
      for (const ch of node.children) {
        if (!isTextNode(ch)) continue;
        const th = textHosts[ti];
        if (!th) break;
        ti += 1;
        const tk = resolveKey(ch);
        th.__edKey = tk;
        th.__edNode = ch;
        if (hasAttr(th, ATTR_NODE_KEY)) syncAttr(th, ATTR_NODE_KEY, String(tk));
      }
    }
    if (!node.children.some(isElementNode)) return true;
    const elements = collectDirectChildElements(container, el);
    let idx = 0;
    const inline = Boolean(tileFlags & (TileFlag.Inline | TileFlag.Phrasing));
    for (let i = 0; i < node.children.length; i += 1) {
      const k = node.children[i];
      if (isElementNode(k)) {
        if (!adopt(elements[idx], k, [...path, i], inline)) return false;
        idx += 1;
      }
    }
    return idx === elements.length;
  };
  return children.every((n, i) => adopt(kids[i] as EditorDomElement, n, [i]));
}
