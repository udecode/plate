import {
  type ComponentType,
  createElement,
  type ReactNode,
  useMemo,
} from 'react';

import {
  type CompiledPlugins,
  type CompiledSchema,
  componentFacet,
  domElementSpecFacet,
  editingRuleFacet,
  type Editor,
  editOnlyFacet,
  type ElementNode,
  facet,
  injectFacet,
  type Path,
  pathEquals,
  renderStaticFacet,
  selectionGet,
} from '../core';
import { editOnly } from '../core/edit-only';
import { VOID_TAGS } from '../core/render-spec';
import type { DOMSpec } from '../dom';
import { isEditableFocusedElement } from '../dom/editing-host';
import {
  detachHiddenTableWrapper,
  nativeWidgetHostHooks,
} from './content-hole';
import { hasMatchingNodeWrapper } from './legacy-configured';
import {
  clearStaticFallbackNodes,
  syncNodeViewHost,
} from './node-view-host-sync';
import {
  DefaultPromotedWidget,
  findNodeViewComp,
  findNodeViewEntry,
  getNodeViewFacetMap,
  getPluginRender,
  mountNodeViewComponent,
} from './node-view-render';
import {
  ADAPTED_REGISTRY_WIDGETS,
  componentDomSpec,
  hasDOMSelectionInEl,
  isUnknownPreservedElement,
  isValidReactComponent,
  normalizeRoot,
  PortalViewDispatcherContext,
  type TableViewHostLike,
  toLeafSpecHint,
} from './plate-view-shared';
import { matchesInjectTargetPlugin } from './react-facets';
import { adaptUnknownWidget } from './unknown-widget';
import { createPortalViewDispatcher } from './widget-subscriptions';
import type { BoundWidgetConfig } from './widgets';

const buildElementSpecFn =
  (editor: Editor): NonNullable<DOMSpec['element']> =>
  (elNode, path) => {
    const nv = findNodeViewEntry(editor.state.plugins, elNode.type, editor);
    const nvSpec =
      nv?.component && !nv.spec
        ? (componentDomSpec(nv.component)?.({
            editor,
            element: elNode,
            path,
          }) ?? undefined)
        : undefined;
    const spec = nvSpec ??
      facet(editor, domElementSpecFacet).get(elNode.type)?.(elNode, path) ?? {
        tag: editor.state.schema.isInline(elNode.type) ? 'span' : 'div',
      };
    const rawAttrs =
      typeof facet(editor, componentFacet).get(elNode.type) === 'string'
        ? getPluginRender(editor.state.plugins, elNode.type)?.render?.attributes
        : undefined;
    const sa =
      rawAttrs && typeof rawAttrs === 'object'
        ? toLeafSpecHint(rawAttrs as Record<string, unknown>)
        : undefined;
    const cls = `editor-${elNode.type.replaceAll('_', '-')}`;
    const style =
      spec.style || sa?.style ? { ...spec.style, ...sa?.style } : undefined;
    return {
      ...spec,
      attrs:
        spec.attrs || sa?.attrs ? { ...spec.attrs, ...sa?.attrs } : undefined,
      className: [
        spec.className?.split(' ').includes(cls) ? undefined : cls,
        spec.className,
        sa?.className,
      ]
        .filter(Boolean)
        .join(' '),
      style: editor.state.schema.isInline(elNode.type)
        ? style
        : { position: 'relative', ...style },
      wrappers: spec.wrappers,
    };
  };

function isNodeViewWidgetElement(
  editor: Editor,
  nodeEl: ElementNode,
  resolvedPath: Path
): boolean {
  const regComp = facet(editor, componentFacet).get(nodeEl.type);
  const domSpec = componentDomSpec(regComp);
  const needsFb = (spec: ReturnType<typeof componentDomSpec>) => {
    try {
      return spec?.({ editor, element: nodeEl, path: resolvedPath }) === null;
    } catch {
      return true;
    }
  };
  if (needsFb(domSpec)) return true;
  const nv = findNodeViewEntry(editor.state.plugins, nodeEl.type, editor);
  if (nv?.component && !nv.spec) {
    const nvSpec = componentDomSpec(nv.component);
    if (!nvSpec || needsFb(nvSpec)) return true;
  }
  const ra = getPluginRender(editor.state.plugins, nodeEl.type)?.render
    ?.attributes;
  if (
    nodeEl.childRoots ||
    nodeEl.contentRoots ||
    (isValidReactComponent(regComp) && !domSpec) ||
    editOnly(facet(editor, editOnlyFacet), nodeEl.type, 'render') ||
    Boolean(ra && (typeof regComp !== 'string' || typeof ra === 'function')) ||
    facet(editor, editingRuleFacet).some(
      (r) => r.type === nodeEl.type && Boolean(r.selection)
    ) ||
    facet(editor, injectFacet).some(
      ({ inject, pluginKey, targetPlugins }) =>
        inject.isElement === true &&
        matchesInjectTargetPlugin(targetPlugins, nodeEl.type) &&
        editOnly(editor, pluginKey, 'inject')
    )
  ) {
    return true;
  }
  const hint = facet(editor, domElementSpecFacet).get(nodeEl.type)?.(
    nodeEl,
    resolvedPath
  );
  return Boolean(
    hint && VOID_TAGS.has(hint.tag) && !editor.state.schema.isVoid(nodeEl.type)
  );
}

function mergeComponentsIntoWidgetMap(
  plugins: CompiledPlugins,
  schema: CompiledSchema,
  merged: Map<string, BoundWidgetConfig<any>>,
  components: Readonly<Record<string, ComponentType<any>>> | undefined
): void {
  const statics = plugins.getFacet(renderStaticFacet);
  for (const [type, raw] of plugins.getFacet(componentFacet)) {
    if (!isValidReactComponent(raw)) continue;
    if (componentDomSpec(raw)) {
      merged.delete(type);
      continue;
    }
    const st = statics.get(type);
    const renderStatic = st?.render
      ? (node: any, html: string) => st.render(node, html, st.options)
      : merged.get(type)?.renderStatic;
    merged.set(type, {
      component: mountNodeViewComponent(raw),
      eager: true,
      ...(renderStatic && { renderStatic }),
    });
  }
  for (const [type, comp] of Object.entries(components ?? {})) {
    merged.set(type, {
      component: schema.isVoid(type)
        ? mountNodeViewComponent(comp, false, true)
        : mountNodeViewComponent(comp, true),
      eager: true,
    });
  }
}

const WrapDispatcher = ({
  children,
  editor,
  root,
}: {
  readonly children?: ReactNode;
  readonly editor: Editor;
  readonly root?: string;
}) =>
  createElement(
    PortalViewDispatcherContext.Provider,
    {
      value: useMemo(
        () => createPortalViewDispatcher(editor, root),
        [editor, root]
      ),
    },
    children
  );

export const nativeNodeViewHost = {
  DefaultPromotedWidget,
  WrapDispatcher,
  adaptUnknownWidget,
  adaptVoidComponent: (comp: ComponentType<any>) =>
    mountNodeViewComponent(comp, false, true),
  buildElementSpecFn,
  clearStatic: clearStaticFallbackNodes,
  createPortalViewDispatcher,
  detachHiddenTableWrapper,
  hasDynamicDomSpecRegistryComponent: (plugins: CompiledPlugins): boolean =>
    [...plugins.getFacet(componentFacet).values()].some(componentDomSpec) ||
    [...(getNodeViewFacetMap(plugins)?.values() ?? [])].some(
      (e) => e.component && !e.spec && componentDomSpec(e.component)
    ),
  hasRegistryComponent: (
    editor: Editor,
    el: ElementNode,
    hasUnknown: boolean
  ) =>
    Boolean(
      (hasUnknown && isUnknownPreservedElement(editor, el)) ||
      isValidReactComponent(facet(editor, componentFacet).get(el.type)) ||
      findNodeViewComp(editor.state.plugins, el.type, editor, true)
    ),
  isRegistryHole: (
    editor: Editor,
    el: ElementNode,
    path: Path,
    root: string | undefined,
    hasTable: boolean,
    hasUnknown: boolean,
    hasWrapNode: boolean,
    tableView?: TableViewHostLike
  ): boolean | 'skip' =>
    tableView?.shouldSkipTableChildWidgetHole(editor, el, path, root, hasTable)
      ? 'skip'
      : Boolean(
          (hasUnknown && isUnknownPreservedElement(editor, el)) ||
          (hasWrapNode && hasMatchingNodeWrapper(editor, el, path)) ||
          isNodeViewWidgetElement(editor, el, path)
        ),
  isRegistryWidgetElement: isNodeViewWidgetElement,
  mergeComponentsIntoWidgetMap,
  ownsPlaceholder: (c: object) => ADAPTED_REGISTRY_WIDGETS.has(c),
  resolveFallbackWidget: (
    plugins: CompiledPlugins,
    type: string,
    needsRegistry: boolean,
    hasRenderPlaceholder: boolean,
    editor?: Editor
  ) => {
    const raw = plugins.getFacet(componentFacet).get(type);
    const comp = isValidReactComponent(raw)
      ? raw
      : findNodeViewComp(plugins, type, editor);
    return comp
      ? mountNodeViewComponent(comp)
      : needsRegistry || hasRenderPlaceholder
        ? DefaultPromotedWidget
        : null;
  },
  syncPortalMountSelection: (
    el: HTMLElement,
    editor: Editor,
    root: string | undefined,
    pointerDown: boolean,
    syncSel: (() => void) | undefined
  ) => {
    const sel =
      !pointerDown && isEditableFocusedElement(el)
        ? selectionGet(editor)
        : null;
    if (
      sel?.kind === 'text' &&
      normalizeRoot(sel.root) === normalizeRoot(root) &&
      (sel.anchor.offset !== sel.focus.offset ||
        !pathEquals(sel.anchor.path, sel.focus.path)) &&
      !hasDOMSelectionInEl(el, true)
    ) {
      syncSel?.();
    }
  },
  syncRegistryHost: syncNodeViewHost,
  widgetHost: nativeWidgetHostHooks,
};
