import React, {
  type ComponentType,
  createElement,
  Fragment,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { jsx } from 'react/jsx-runtime';

import {
  childrenGet,
  type CompiledPlugins,
  type CompiledSchema,
  componentFacet,
  defineFacet,
  type Descendant,
  domElementSpecFacet,
  type DOMElementSpecHint,
  editingRuleFacet,
  type Editor,
  editOnlyFacet,
  type ElementNode,
  facet,
  type Facet,
  injectFacet,
  isEditorFocused,
  isElementNode,
  isTextNode,
  NODE_VIEW_FACET_NAME,
  type NodeKey,
  nodeKey as plateNodeKey,
  type Path,
  pathEquals,
  type Plugin,
  pluginElementType,
  type Precedence,
  provide,
  renderStaticFacet,
  selectionGet,
  subscribeEditorViewState,
} from '../core';
import { editOnly } from '../core/edit-only';
import { VOID_TAGS } from '../core/render-spec';
import { getTextBlockDirection } from '../core/text-direction';
import type { DOMSpec } from '../dom';
import { isEditableFocusedElement } from '../dom/editing-host';
import { isIOSBrowser, keepsIOSWidgetContents } from '../dom/platform';
import type { WidgetHoleHooks, WidgetHoleInfo } from '../dom/types';
import {
  ContentDOMSliceHost,
  ContentHole,
  detachHiddenTableWrapper,
  invertWidgetChromeEditable,
  nativeWidgetHostHooks,
  syncContentDOMEditable,
  syncStaticPortalEditable,
} from './content-hole';
import { editableChromeAdapter } from './editable-chrome';
import { EditorElement, type EditorElementProps } from './element';
import {
  applyInjectNodeProps,
  createContentRootSlot,
  createExternalTextSlot,
  hasMatchingNodeWrapper,
  isPathCoveredBySelectionInRoot,
  mergeNodeAttrs,
  NodeWrapperApplier,
  stableContentBoundarySlot,
  subscribeEmptyBlockInjects,
  voidWidgetBody,
  wrapElementContext,
} from './node-slots';
import {
  defaultRenderPlaceholder,
  PlaceholderPortalWrapper,
} from './plate-view-overlay-primitives';
import {
  ADAPTED_REGISTRY_WIDGETS,
  clearAttrs,
  collectNodeWrapperDescriptors,
  componentDomSpec,
  ContentBoundaryOwnerContext,
  hasDOMSelectionInEl,
  type HydrationBridgeLike,
  isBlockElementNode,
  isNativeTextControlElement,
  isUnknownPreservedElement,
  isValidReactComponent,
  linkWidgetContentDOM,
  type NativeHydrationControllerLike,
  type NativeViewFacetCtx,
  type NodeWrapperDescriptor,
  normalizeRoot,
  notifySetSafe,
  type PlaceholderSlotConfig,
  PlateViewRenderersContext,
  type PlateViewRenderersContextValue,
  PortalContainerContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  PortalViewDispatcherContext,
  resolveNodePath,
  restoreDOMSelectionIfDisturbed,
  revealStaticHiddenContentDOM,
  setElementDisplay,
  snapshotDOMSelectionInSubtree,
  subscribeSet,
  syncAttr,
  syncAttrs,
  type TableViewHostLike,
  toLeafSpecHint,
  VIEW_FACET_KIND,
  ViewAttributesContext,
} from './plate-view-shared';
import {
  matchesInjectTargetPlugin,
  type ReactRenderEntry,
  reactRenderFacet,
} from './react-facets';
import { adaptUnknownWidget } from './unknown-widget';
import { isReactOwnedDomNode, syncHostNodeKey } from './widget-host';
import {
  createPortalViewDispatcher,
  getPluginInstance,
  useLiveNodePath,
} from './widget-subscriptions';
import type { BoundWidgetConfig, WidgetComponentProps } from './widgets';

/** HTML attributes spread onto the root element of a React `nodeView` component. */
export type ElementAttributes = Readonly<Record<string, unknown>>;

/** Props received by a React component registered via `nodeView(...)`, aligned with `EditorElementProps`. */
export interface NodeViewProps<T extends ElementNode = ElementNode> {
  readonly attributes: ElementAttributes;
  readonly children: ReactNode;
  readonly editor: Editor;
  readonly element: T;
  readonly node?: T;
  readonly nodeKey?: NodeKey;
  readonly nodeProps?: ElementAttributes;
  readonly path?: Path;
  readonly plugin?: any;
  readonly slots: EditorElementProps['slots'];
}

/** Progressive hydration strategy for a React `nodeView` component. */
export type NodeViewHydrateMode = 'eager' | 'interact' | 'viewport';

/** Viewport hydration and off-screen parking options for `hydrate: 'viewport'`. */
export interface NodeViewViewportOptions {
  /** Park (unmount) off-screen idle portals when not focused, selected, composing, or dirty. */
  readonly parkOffscreen?: boolean;
  /** `IntersectionObserver` rootMargin (defaults to `'200px 0px'`). */
  readonly rootMargin?: string;
}

/** Declarative 3-tier node view contract (`spec`-only, progressive `hydrate: 'viewport' | 'interact'`, or `hydrate: 'eager'`). */
type NodeViewComponent<T extends ElementNode = ElementNode> =
  | ComponentType<NodeViewProps<T>>
  | ComponentType<
      Omit<NodeViewProps<T>, 'children'> & { readonly children?: ReactNode }
    >;

/** Declarative 3-tier node view contract (`spec`-only, progressive `hydrate: 'viewport' | 'interact'`, or `hydrate: 'eager'`). */
export interface NodeViewSpec<T extends ElementNode = ElementNode> {
  readonly component?: NodeViewComponent<T>;
  /** Thin shorthand for `hydrate: 'eager'`. Prefer `hydrate: 'eager'` for new code. */
  readonly eager?: boolean;
  /**
   * Canonical hydration tier when `component` is provided (`'viewport' | 'interact' | 'eager'`).
   * Defaults to `'viewport'` when omitted and `eager` is not `true`.
   */
  readonly hydrate?: NodeViewHydrateMode;
  /** Optional predicate preventing off-screen parking while the node holds unsaved local state. */
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly spec?: (
    node: T,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly type: string;
  readonly viewport?: NodeViewViewportOptions;
}

/** Resolved hydration tier for a compiled node view entry. */
export type ResolvedNodeViewTier = 'dom' | 'eager' | 'interact' | 'viewport';

/** Runtime controller coordinating progressive viewport/interaction hydration for `nodeView` portals. */
export interface ProgressiveHydrationController extends NativeHydrationControllerLike {
  readonly hydrateKey: (key: NodeKey) => void;
  readonly isHydratedEntry: (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>
  ) => boolean;
}

interface NodeViewRuntime {
  readonly applyStaticFallback: NonNullable<
    WidgetHoleHooks['applyStaticFallback']
  >;
  readonly compileFacetEntries: (
    entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
    dom: Record<string, (n: any, p: Path) => any>,
    widgetConfigs: Map<
      string,
      {
        readonly component: ComponentType<any>;
        readonly eager?: boolean;
        readonly renderStatic?: (node: any, html: string) => string;
      }
    >,
    editor?: Editor
  ) => void;
  readonly createHydrationController: (ctx: {
    readonly editable: HTMLElement;
    readonly editor: Editor;
    readonly entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>;
    readonly isComposing: () => boolean;
    readonly root?: string;
    readonly scrollContainer?: HTMLElement | null;
  }) => ProgressiveHydrationController | null;
  readonly hostHooks: Partial<WidgetHoleHooks>;
  readonly isHoleHydrated: (
    ctrl: NativeHydrationControllerLike | null,
    entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
    hole: WidgetHoleInfo
  ) => boolean;
}

/** Compiled node view entry stored inside `nodeViewFacet`. */
export interface CompiledNodeViewEntry<T extends ElementNode = ElementNode> {
  readonly component?: NodeViewComponent<T>;
  readonly eager: boolean;
  readonly hydrate?: NodeViewHydrateMode;
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly parkOffscreen: boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly rootMargin: string;
  readonly runtime: NodeViewRuntime;
  readonly spec?: (
    node: T,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly tier: ResolvedNodeViewTier;
  readonly type: string;
  readonly widgetComponent?: ComponentType<WidgetComponentProps<T>>;
}

const baseNodeViewFacet =
  /*#__PURE__*/
  defineFacet<
    CompiledNodeViewEntry<any>,
    ReadonlyMap<string, CompiledNodeViewEntry<any>>
  >(NODE_VIEW_FACET_NAME, (entries) => {
    const map = new Map<string, CompiledNodeViewEntry<any>>();
    for (const entry of entries) {
      map.set(entry.type, entry);
    }
    return map;
  });

function clearStaticFallbackNodes(c: HTMLElement): void {
  const host = c.parentElement;
  if (c.getAttribute('data-widget-static') === 'true') {
    for (const ch of [...c.childNodes]) {
      if (isReactOwnedDomNode(ch)) continue;
      if (host && ch.nodeType === 1) {
        const emb = (ch as HTMLElement).querySelector<HTMLElement>(
          '[data-widget-content="true"]'
        );
        if (emb && emb.closest('[data-widget-key]') === host) {
          const sel = snapshotDOMSelectionInSubtree(emb);
          const p = emb.parentElement;
          host.appendChild(
            emb.tagName === 'TBODY' &&
              p?.tagName === 'TABLE' &&
              (ch as HTMLElement).contains(p)
              ? p
              : emb
          );
          restoreDOMSelectionIfDisturbed(emb.ownerDocument, sel);
        }
      }
      ch.remove();
    }
    c.removeAttribute('data-widget-static');
    if (c.getAttribute('data-widget-static-ce') === 'true') {
      clearAttrs(c, ['contenteditable', 'data-widget-static-ce']);
    }
  }
  if (!host) return;
  for (const el of host.querySelectorAll<HTMLElement>(
    '[data-widget-static-hidden="true"]'
  )) {
    if (el.closest('[data-widget-key]') === host) {
      revealStaticHiddenContentDOM(el, true);
    }
  }
}

/** AX-W3 facet collecting `nodeView(...)` declarations keyed by element type. */
export const nodeViewFacet: Facet<
  CompiledNodeViewEntry<any>,
  ReadonlyMap<string, CompiledNodeViewEntry<any>>
> =
  /*#__PURE__*/
  Object.freeze({
    ...baseNodeViewFacet,
    [VIEW_FACET_KIND]: (
      entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
      ctx: NativeViewFacetCtx,
      editor?: Editor
    ) => {
      const rt = entries.values().next().value?.runtime;
      if (!rt) return;
      let resolvedEntries = entries;
      if (editor) {
        const next = new Map(entries);
        let changed = false;
        for (const [t, entry] of entries) {
          const elType = pluginElementType(editor, t);
          if (elType && elType !== t && !next.has(elType)) {
            next.set(elType, entry);
            changed = true;
          }
        }
        if (changed) resolvedEntries = next;
      }
      rt.compileFacetEntries(resolvedEntries, ctx.dom, ctx.widgets, editor);
      ctx.applyStatic = rt.applyStaticFallback;
      ctx.clearStatic = clearStaticFallbackNodes;
      ctx.features.push({
        mount: () => () => {},
        mountOptions: {
          editableChrome: editableChromeAdapter,
          registry: nativeNodeViewHost,
        },
        name: 'nodeViewHost',
        optionsKey: 'default',
      });
      ctx.hooks = rt.hostHooks;
      ctx.registry = nativeNodeViewHost;
      ctx.hydration = {
        Sync: NativeHydrationSync,
        entries: resolvedEntries,
        isHoleHydrated: rt.isHoleHydrated,
      };
    },
  });

const AUTHORED_HOST_ATTRS =
  'data-editor-authored-change data-editor-authored-kind data-editor-authored-groups data-editor-authored-author data-editor-authored-color'.split(
    ' '
  );
const PORTAL_BOUNDARY_ATTRS =
  'data-widget-key data-widget-content data-editor data-editor-content-host data-editor-content-slice data-editor-dom-coverage-boundary data-editor-root data-foreign-surface'.split(
    ' '
  );
const PROPAGATED_ATTRS =
  'data-probe-read-only data-node-selection-highlight data-editor-selected data-editor-selection-mode'.split(
    ' '
  );
const PRIMARY_PORTAL_ELS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, { readonly el: Element; readonly key: string }>();

const getPluginRender = (
  plugins: CompiledPlugins,
  typeOrKey: string
): ReactRenderEntry | undefined =>
  plugins
    .getFacet(reactRenderFacet)
    .find((r) => r.type === typeOrKey || r.pluginKey === typeOrKey);

function findNodeViewEntry(
  plugins: CompiledPlugins,
  type: string,
  editor?: Editor
): CompiledNodeViewEntry<any> | undefined {
  const map = plugins.getFacet(nodeViewFacet);
  const direct = map.get(type);
  if (direct || !editor) return direct;
  let found: CompiledNodeViewEntry<any> | undefined;
  for (const entry of map.values()) {
    if (pluginElementType(editor, entry.type) === type) found = entry;
  }
  return found;
}

const findNodeViewComp = (
  plugins: CompiledPlugins,
  type: string,
  editor?: Editor,
  withoutSpec = false
): ComponentType<any> | undefined => {
  const e = findNodeViewEntry(plugins, type, editor);
  return e && isValidReactComponent(e.component) && !(withoutSpec && e.spec)
    ? e.component
    : undefined;
};

interface NodeViewMeta {
  readonly isInline: boolean;
  readonly isTableWidget: boolean;
  readonly isVoid: boolean;
  readonly watchEmptyInjects: boolean;
}

function getNodeViewMeta(
  editor: Editor,
  node: ElementNode,
  contentDOM: HTMLElement | null,
  nativeTableHole = false
): NodeViewMeta {
  const isVoid = editor.state.schema.isVoid(node.type);
  const isInline = editor.state.schema.isInline(node.type);
  return {
    isInline,
    isTableWidget:
      !nativeTableHole &&
      node.type === 'table' &&
      contentDOM !== null &&
      Array.isArray(node.children) &&
      node.children.length > 0,
    isVoid,
    watchEmptyInjects: Boolean(
      facet(editor, injectFacet).length &&
      !isVoid &&
      !isInline &&
      node.children.length === 1 &&
      isTextNode(node.children[0]) &&
      !node.children[0].text.length
    ),
  };
}

const DefaultPromotedElement: ComponentType<any> = ({
  attributes,
  children,
  editor,
  element,
  node,
  nodeKey,
  path,
}) => {
  const renderers = useContext(PlateViewRenderersContext);
  const el = element ?? node;
  const nodeType = el?.type as string | undefined;
  const spec =
    el && nodeType
      ? (renderers.domSpec?.element?.(el, path ?? []) ??
        (editor
          ? facet(editor, domElementSpecFacet).get(nodeType)?.(el, path ?? [])
          : undefined))
      : undefined;
  const attrStyle =
    attributes?.style && typeof attributes.style === 'object'
      ? attributes.style
      : undefined;
  if (spec?.tag && !VOID_TAGS.has(spec.tag)) {
    const specAttrs = spec.attrs
      ? Object.fromEntries(
          Object.entries(spec.attrs).filter(
            ([k, v]) => k !== 'class' && v !== undefined
          )
        )
      : undefined;
    const cls = [
      nodeType === 'paragraph' || nodeType === 'p'
        ? 'editor-paragraph'
        : undefined,
      typeof spec.attrs?.class === 'string' ? spec.attrs.class : undefined,
      spec.className,
      attributes?.className,
    ]
      .filter(Boolean)
      .join(' ');
    const specStyle =
      spec.style && typeof spec.style === 'object' ? spec.style : undefined;
    const style =
      specStyle || attrStyle ? { ...specStyle, ...attrStyle } : undefined;
    if (nodeType && editor?.state?.schema?.isVoid(nodeType)) {
      return createElement(
        EditorElement,
        {
          ...specAttrs,
          as: spec.tag,
          attributes,
          ...(cls && { className: cls }),
          editor,
          element: el,
          nodeKey,
          path,
          ...(style && { style }),
        },
        children
      );
    }
    return createElement(
      spec.tag,
      {
        ...specAttrs,
        ...attributes,
        ...(cls && { className: cls }),
        'data-editor-node': 'element',
        ...(nodeKey != null && { 'data-editor-node-key': String(nodeKey) }),
        ...(style && { style }),
      },
      children
    );
  }
  const useBlock =
    !(nodeType !== undefined && editor?.state?.schema?.isInline(nodeType)) &&
    !keepsIOSWidgetContents(nodeType, 'portal') &&
    isIOSBrowser();
  return createElement(
    'div',
    {
      ...attributes,
      'data-editor-node': 'element',
      ...(nodeKey != null && { 'data-editor-node-key': String(nodeKey) }),
      style: { ...(!useBlock && { display: 'contents' }), ...attrStyle },
    },
    children
  );
};

function renderNodeViewBody(
  TargetComponent: ComponentType<any>,
  sliceBlockChildren: boolean,
  props: WidgetComponentProps<any>,
  meta: NodeViewMeta,
  path: Path,
  readPath: () => Path,
  effectiveContentDOM: HTMLElement | null,
  readOnly: boolean,
  _injectVersion: number,
  viewAttributes: Record<string, unknown> | undefined,
  inheritedRenderers: PlateViewRenderersContextValue,
  placeholderConfig: PlaceholderSlotConfig | undefined,
  nodeViewComps?: ReadonlyMap<string, ComponentType<any>>
): React.ReactElement {
  const { contentDOM, editor, node, nodeKey } = props;
  const { isInline, isTableWidget, isVoid } = meta;
  const { root } = inheritedRenderers;
  const rawContentSlot =
    isVoid && isInline
      ? null
      : createElement(ContentHole, {
          contentDOM: effectiveContentDOM,
          nodeType: node.type,
          path,
          readOnly,
          root,
        });
  const contentSlot =
    !isVoid && placeholderConfig
      ? createElement(
          PlaceholderPortalWrapper,
          {
            ...placeholderConfig,
            renderPlaceholder:
              placeholderConfig.renderPlaceholder ?? defaultRenderPlaceholder,
          },
          rawContentSlot
        )
      : rawContentSlot;
  const dir =
    !isInline && !isVoid
      ? getTextBlockDirection(node, editor.state.schema)
      : undefined;
  const baseAttrs: Record<string, unknown> = {
    ...(isInline && { 'data-editor-inline': true }),
    ...(isVoid && {
      contentEditable: false,
      suppressContentEditableWarning: true,
    }),
    ...(dir ? { dir } : {}),
    'data-editor-node': 'element',
    'data-editor-node-key': String(nodeKey),
  };
  const renderEntry = getPluginRender(editor.state.plugins, node.type);
  const renderAttrs = renderEntry?.render?.attributes;
  if (renderAttrs) {
    mergeNodeAttrs(
      baseAttrs,
      typeof renderAttrs === 'function'
        ? renderAttrs({
            attributes: baseAttrs,
            editor,
            element: node,
            node,
            nodeKey,
            path,
          })
        : renderAttrs
    );
  }
  mergeNodeAttrs(baseAttrs, viewAttributes);
  applyInjectNodeProps(editor, node, path, baseAttrs, readOnly);
  const plugin = getPluginInstance(editor, node.type);
  const applyWrappers = <T extends React.ReactElement | null>(
    wrappers: readonly NodeWrapperDescriptor[],
    prefix: string,
    slotsObj: Readonly<Record<string, unknown>>,
    inner: T
  ): T => {
    let out: React.ReactElement | null = inner;
    for (let i = wrappers.length - 1; i >= 0 && out; i -= 1) {
      out = createElement(
        NodeWrapperApplier,
        {
          attributes: baseAttrs,
          descriptor: wrappers[i],
          editor,
          key: `${prefix}-${wrappers[i].pluginKey}-${i}`,
          node,
          nodeKey,
          path,
          root,
          slots: slotsObj,
        },
        out
      );
    }
    return out as T;
  };
  const makeContentRoot = (fallback: ReactNode) =>
    createContentRootSlot(
      editor,
      node,
      inheritedRenderers,
      fallback,
      path,
      root
    );
  const childWrappers = isVoid
    ? []
    : collectNodeWrapperDescriptors(editor, 'wrapNodeChildren', readOnly);
  const wrappedContentSlot = applyWrappers(
    childWrappers,
    'wnc',
    {
      contentBoundary: stableContentBoundarySlot,
      contentRoot: makeContentRoot(contentSlot),
    },
    contentSlot
  );
  const childCount = Array.isArray(node.children) ? node.children.length : 0;
  const renderChildrenRange = (range?: {
    readonly from?: number;
    readonly to?: number;
  }): ReactNode => {
    if (
      !isTableWidget &&
      (!range || (range.from === undefined && range.to === undefined))
    ) {
      return wrappedContentSlot;
    }
    const from = range?.from ?? 0;
    const to = range?.to ?? Math.max(0, childCount - 1);
    if (to < from || !childCount) return null;
    return isTableWidget && inheritedRenderers.tableView
      ? inheritedRenderers.tableView.renderTableRowsRange(
          editor,
          node,
          path,
          root,
          readOnly,
          contentDOM,
          inheritedRenderers,
          from,
          to,
          nodeViewComps,
          (ed: Editor, type: string) =>
            findNodeViewComp(ed.state.plugins, type, ed)
        )
      : createElement(ContentDOMSliceHost, {
          childCount,
          contentDOM,
          from,
          key: `slice-${from}`,
          to,
        });
  };
  const slots = {
    children: renderChildrenRange,
    contentBoundary: stableContentBoundarySlot,
    contentRoot: makeContentRoot(wrappedContentSlot),
    externalText: createExternalTextSlot(
      editor,
      node,
      nodeKey,
      path,
      root,
      effectiveContentDOM,
      () => wrappedContentSlot
    ),
  };
  const shouldSlice =
    sliceBlockChildren &&
    !isVoid &&
    !isTableWidget &&
    contentDOM !== null &&
    !childWrappers.length &&
    childCount > 1 &&
    node.children.every((ch: Descendant) => isBlockElementNode(editor, ch));
  const renderedChildren = isTableWidget
    ? renderChildrenRange()
    : shouldSlice
      ? node.children.map((ch: Descendant, idx: number) => {
          const chKey = plateNodeKey(editor, ch, root);
          return createElement(ContentDOMSliceHost, {
            childCount,
            ...(chKey !== null && { childKey: String(chKey) }),
            contentDOM,
            from: idx,
            key: `ch-${String(chKey ?? idx)}`,
            to: idx,
          });
        })
      : wrappedContentSlot;
  const fallback =
    readOnly &&
    editOnly(
      facet(editor, editOnlyFacet),
      renderEntry?.pluginKey ?? node.type,
      'render'
    );
  const rendered = applyWrappers(
    collectNodeWrapperDescriptors(editor, 'wrapNode', readOnly),
    'wn',
    slots,
    jsx(fallback ? DefaultPromotedElement : TargetComponent, {
      attributes: baseAttrs,
      children: fallback
        ? createElement(
            Fragment,
            null,
            renderedChildren,
            ...Object.keys(node.childRoots ?? node.contentRoots ?? {}).map(
              (name) => slots.contentRoot(name)
            )
          )
        : renderedChildren,
      editor,
      element: node,
      node,
      nodeKey,
      nodeProps: baseAttrs,
      get path() {
        return readPath();
      },
      plugin,
      slots,
    })
  );
  return createElement(
    ContentBoundaryOwnerContext.Provider,
    {
      value: {
        childCount,
        contentDOM: effectiveContentDOM,
        ownerPath: path,
        renderChildrenRange,
        wrappedContentSlot,
      },
    },
    wrapElementContext(node, nodeKey, path, root, rendered)
  );
}

function syncNodeViewHost(
  hole: WidgetHoleInfo,
  hostEl: HTMLElement,
  keyStr: string,
  isInlineHost: boolean,
  isVoidHost: boolean
): void {
  let found: Element | null = null;
  let fallback: Element | null = null;
  let dataNodeKeyEl: Element | null = null;
  const visited: Element[] = [];
  const stack = Array.from(hole.container.children).reverse();
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || PORTAL_BOUNDARY_ATTRS.some((a) => cur.hasAttribute(a))) {
      continue;
    }
    visited.push(cur);
    const t = cur.getAttribute('data-editor-node');
    const k = cur.getAttribute('data-editor-node-key');
    if (!found && t !== 'text' && k === keyStr) found = cur;
    else if (!fallback && t === 'element' && (k === null || k === keyStr)) {
      fallback = cur;
    }
    if (!dataNodeKeyEl && cur.getAttribute('data-node-key') === keyStr) {
      dataNodeKeyEl = cur;
    }
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stack.push(cur.children[i]);
    }
  }
  let portalInner = found ?? fallback;
  if (portalInner) {
    PRIMARY_PORTAL_ELS.set(hole.container, { el: portalInner, key: keyStr });
  } else {
    const cached = PRIMARY_PORTAL_ELS.get(hole.container);
    if (cached && cached.key === keyStr && hole.container.contains(cached.el)) {
      portalInner = cached.el;
    }
  }
  const preserveEl =
    !hostEl.dataset.virtualSlot && !(isInlineHost && isVoidHost) && portalInner;
  for (const cur of visited) {
    if (cur === preserveEl) continue;
    const t = cur.getAttribute('data-editor-node');
    const k = cur.getAttribute('data-editor-node-key');
    if (t === 'element' && (k === null || k === keyStr)) {
      cur.removeAttribute('data-editor-node');
    }
    if (t !== 'text' && k === keyStr) {
      cur.removeAttribute('data-editor-node-key');
    }
  }
  if (preserveEl) {
    syncAttrs(preserveEl, [
      ['data-editor-node', 'element'],
      ['data-editor-node-key', keyStr],
      ['data-editor-inline', isInlineHost ? 'true' : null],
      ['data-editor-void', isVoidHost ? 'true' : null],
    ]);
    clearAttrs(hostEl, [
      'data-editor-node',
      'data-editor-node-key',
      'data-node-key',
      ...AUTHORED_HOST_ATTRS,
    ]);
  } else {
    syncHostNodeKey(hostEl, keyStr);
  }

  const inner =
    portalInner ?? dataNodeKeyEl ?? hole.container.firstElementChild;
  if (!inner) return;
  for (const attr of PROPAGATED_ATTRS) {
    syncAttr(hostEl, attr, inner.getAttribute(attr));
  }
  if (
    !portalInner &&
    (inner.hasAttribute('data-editor-authored-change') ||
      inner.hasAttribute('data-editor-authored-kind'))
  ) {
    clearAttrs(hostEl, AUTHORED_HOST_ATTRS);
  }
}

function syncWidgetVoidHostEffect(
  portalContainer: HTMLElement | null,
  contentDOM: HTMLElement | null,
  mode: 'nodeView' | 'void',
  inline: boolean,
  readOnly: boolean,
  isVoid: boolean
): () => void {
  const hostEl =
    portalContainer?.parentElement ??
    (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
    null;
  const prevHostDisplay = hostEl?.style.display ?? '';
  const prevPortalDisplay = portalContainer?.style.display ?? '';
  let detachDrag: (() => void) | null = null;
  if (hostEl) {
    syncAttr(
      hostEl,
      'data-editor-void',
      mode !== 'nodeView' || isVoid ? 'true' : null
    );
    if (mode !== 'nodeView') {
      syncAttr(hostEl, 'contenteditable', inline || readOnly ? 'false' : null);
      if (inline) setElementDisplay(hostEl, 'inline');
    }
    const draggable = (mode === 'void' || isVoid) && !inline && !readOnly;
    syncAttr(hostEl, 'draggable', draggable ? 'true' : null);
    if (draggable) {
      const suspended: HTMLElement[] = [];
      const restore = () => {
        for (const el of suspended) {
          if (el.isConnected && el.getAttribute('draggable') === 'false') {
            el.setAttribute('draggable', 'true');
          }
        }
        suspended.length = 0;
      };
      const onDown = (ev: PointerEvent) => {
        restore();
        const raw = ev.target;
        const t =
          raw instanceof HTMLElement
            ? raw
            : raw instanceof Node
              ? raw.parentElement
              : null;
        const near = t?.closest<HTMLElement>('[data-editor="true"]') ?? null;
        const inEd = Boolean(
          t &&
          (isNativeTextControlElement(t) ||
            t.closest('input, textarea, select') ||
            (t.isContentEditable &&
              near &&
              near !== hostEl &&
              hostEl.contains(near)))
        );
        hostEl.style.setProperty('-webkit-user-drag', inEd ? 'none' : '');
        if (!inEd || !t) return;
        for (
          let cur: HTMLElement | null = near ?? t;
          cur;
          cur = cur === hostEl ? null : cur.parentElement
        ) {
          if (cur.getAttribute('draggable') === 'true') {
            cur.setAttribute('draggable', 'false');
            suspended.push(cur);
          }
        }
        if (suspended.length) {
          for (const type of ['pointerup', 'pointercancel'] as const) {
            hostEl.ownerDocument.addEventListener(type, restore, {
              capture: true,
              once: true,
            });
          }
        }
      };
      hostEl.addEventListener('pointerdown', onDown, true);
      detachDrag = () => {
        restore();
        hostEl.removeEventListener('pointerdown', onDown, true);
        hostEl.style.removeProperty('-webkit-user-drag');
      };
    }
  }
  if (mode !== 'nodeView' && portalContainer && inline) {
    setElementDisplay(portalContainer, 'inline');
  }
  if (mode === 'nodeView' && isVoid && !inline && contentDOM) {
    const hasEditable = Boolean(
      portalContainer?.querySelector(
        '[data-editor="true"],[contenteditable="true"],input,textarea'
      )
    );
    syncAttr(
      contentDOM,
      'contenteditable',
      readOnly || hasEditable ? 'false' : null
    );
  }
  return () => {
    detachDrag?.();
    if (hostEl && mode !== 'nodeView' && inline) {
      hostEl.style.display = prevHostDisplay;
    }
    if (portalContainer && mode !== 'nodeView' && inline) {
      portalContainer.style.display = prevPortalDisplay;
    }
  };
}

function buildElementSpecFn(editor: Editor): NonNullable<DOMSpec['element']> {
  return (elNode, path) => {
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
}

function isNodeViewWidgetElement(
  editor: Editor,
  nodeEl: ElementNode,
  resolvedPath: Path
): boolean {
  const regComp = facet(editor, componentFacet).get(nodeEl.type);
  const domSpec = componentDomSpec(regComp);
  const needsFallback = (spec: ReturnType<typeof componentDomSpec>) => {
    try {
      return spec?.({ editor, element: nodeEl, path: resolvedPath }) === null;
    } catch {
      return true;
    }
  };
  if (needsFallback(domSpec)) return true;
  const nvEntry = findNodeViewEntry(editor.state.plugins, nodeEl.type, editor);
  if (nvEntry?.component && !nvEntry.spec) {
    const nvSpec = componentDomSpec(nvEntry.component);
    if (!nvSpec || needsFallback(nvSpec)) return true;
  }
  const renderAttrs = getPluginRender(editor.state.plugins, nodeEl.type)?.render
    ?.attributes;
  if (
    nodeEl.childRoots ||
    nodeEl.contentRoots ||
    (isValidReactComponent(regComp) && !domSpec) ||
    editOnly(facet(editor, editOnlyFacet), nodeEl.type, 'render') ||
    Boolean(
      renderAttrs &&
      (typeof regComp !== 'string' || typeof renderAttrs === 'function')
    ) ||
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

const hasDynamicDomSpecComponent = (plugins: CompiledPlugins): boolean =>
  [...plugins.getFacet(componentFacet).values()].some((c) =>
    Boolean(componentDomSpec(c))
  ) ||
  [...plugins.getFacet(nodeViewFacet).values()].some((e) =>
    Boolean(e.component && !e.spec && componentDomSpec(e.component))
  );

const NODE_VIEW_CACHES = [
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
] as const;

function mountNodeViewComponent<T extends ElementNode = ElementNode>(
  TargetComponent: ComponentType<any>,
  sliceBlockChildren = false,
  voidOnly = false,
  nodeViewComps?: ReadonlyMap<string, ComponentType<any>>,
  nativeTableHole = false
): ComponentType<WidgetComponentProps<T>> {
  const cache = NODE_VIEW_CACHES[voidOnly ? 2 : sliceBlockChildren ? 1 : 0];
  const isCacheable =
    !nodeViewComps &&
    !nativeTableHole &&
    (typeof TargetComponent === 'function' ||
      (typeof TargetComponent === 'object' && TargetComponent !== null));
  const cached = isCacheable ? cache.get(TargetComponent as object) : undefined;
  if (cached) return cached as ComponentType<WidgetComponentProps<T>>;

  const MountedNodeView: ComponentType<WidgetComponentProps<any>> = (props) => {
    const { contentDOM, editor, node, nodeKey } = props;
    const attrs = useContext(ViewAttributesContext);
    const inheritedRenderers = useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const placeholderConfig = useContext(PortalPlaceholderContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const dispatcher = useContext(PortalViewDispatcherContext);
    const { root } = inheritedRenderers;
    const [access] = useState(() => {
      let observed = false;
      return {
        isObserved: () => observed,
        observe: () => {
          observed = true;
        },
      };
    });
    const trackPath =
      !voidOnly &&
      node.children.every(isTextNode) &&
      !editor.state.schema.isVoid(node.type) &&
      node.type !== 'codeBlock';
    const path = useLiveNodePath(
      editor,
      dispatcher,
      node,
      nodeKey,
      root,
      undefined,
      trackPath ? access.isObserved : undefined
    );
    const focused = useSyncExternalStore(
      (onChange) => {
        if (!voidOnly) return () => {};
        if (dispatcher) return dispatcher.subscribeFocus(onChange);
        const u1 = subscribeEditorViewState(editor, onChange);
        const u2 = editor.subscribe(onChange);
        return () => {
          u1();
          u2();
        };
      },
      () => (voidOnly ? Boolean(isEditorFocused(editor)) : false),
      () => false
    );
    const selected = useSyncExternalStore(
      (onChange) =>
        !voidOnly
          ? () => {}
          : dispatcher
            ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
            : editor.subscribe(onChange),
      () =>
        voidOnly
          ? isPathCoveredBySelectionInRoot(path, root, selectionGet(editor))
          : false,
      () => false
    );
    const [preservedContentDOM, setPreservedContentDOM] =
      useState<HTMLElement | null>(contentDOM);
    if (!voidOnly && contentDOM && contentDOM !== preservedContentDOM) {
      setPreservedContentDOM(contentDOM);
    }
    const meta = getNodeViewMeta(editor, node, contentDOM, nativeTableHole);
    const [injectVersion, bumpInjectTick] = useReducer((t: number) => t + 1, 0);
    useLayoutEffect(
      () =>
        !voidOnly && meta.watchEmptyInjects
          ? subscribeEmptyBlockInjects(
              editor,
              dispatcher,
              nodeKey,
              bumpInjectTick
            )
          : undefined,
      [dispatcher, editor, meta.watchEmptyInjects, nodeKey]
    );
    useLayoutEffect(() => {
      if (!voidOnly && !meta.isVoid && contentDOM) {
        invertWidgetChromeEditable(portalContainer, contentDOM, readOnly);
      }
      return syncWidgetVoidHostEffect(
        portalContainer,
        contentDOM,
        voidOnly ? 'void' : 'nodeView',
        meta.isInline,
        readOnly,
        meta.isVoid
      );
    }, [contentDOM, meta.isInline, meta.isVoid, portalContainer, readOnly]);
    const tableRef = useRef({ path, readOnly });
    useLayoutEffect(() => {
      tableRef.current = { path, readOnly };
    });
    useLayoutEffect(
      () =>
        inheritedRenderers.tableView?.attachTableWidgetDetachEffect(
          editor,
          contentDOM,
          !voidOnly && meta.isTableWidget,
          tableRef
        ),
      [contentDOM, editor, inheritedRenderers.tableView, meta.isTableWidget]
    );
    const readPath = () => {
      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- Lazy path-read subscription marker owned by PortalViewDispatcher.
      access.observe();
      return plateNodeKey(editor, path, root) === nodeKey
        ? path
        : (resolveNodePath(editor, node, nodeKey, root) ?? path);
    };
    if (voidOnly) {
      return voidWidgetBody(
        TargetComponent,
        editor,
        node,
        nodeKey,
        path,
        root,
        meta.isInline,
        readOnly,
        focused,
        selected,
        inheritedRenderers
      );
    }
    return renderNodeViewBody(
      TargetComponent,
      sliceBlockChildren,
      props,
      meta,
      path,
      readPath,
      contentDOM ?? preservedContentDOM,
      readOnly,
      injectVersion,
      attrs?.get(nodeKey),
      inheritedRenderers,
      placeholderConfig,
      nodeViewComps
    );
  };
  MountedNodeView.displayName = `NodeView(${TargetComponent.displayName ?? TargetComponent.name ?? 'Component'})`;
  ADAPTED_REGISTRY_WIDGETS.add(MountedNodeView);
  if (isCacheable) cache.set(TargetComponent as object, MountedNodeView);
  return MountedNodeView as ComponentType<WidgetComponentProps<T>>;
}

const DefaultPromotedWidget =
  /*#__PURE__*/
  mountNodeViewComponent(DefaultPromotedElement);

function mergeComponentsIntoWidgetMap(
  plugins: CompiledPlugins,
  schema: CompiledSchema,
  merged: Map<string, BoundWidgetConfig<any>>,
  components: Readonly<Record<string, ComponentType<any>>> | undefined
): void {
  const comps = plugins.getFacet(componentFacet);
  const staticRenders = plugins.getFacet(renderStaticFacet);
  for (const [type, rawComp] of comps) {
    if (!isValidReactComponent(rawComp)) continue;
    if (componentDomSpec(rawComp)) {
      merged.delete(type);
      continue;
    }
    const prev = merged.get(type);
    const staticEntry = staticRenders.get(type);
    const renderStatic = staticEntry?.render
      ? (node: any, html: string) =>
          staticEntry.render(node, html, staticEntry.options)
      : prev?.renderStatic;
    merged.set(type, {
      component: mountNodeViewComponent(rawComp),
      eager: true,
      ...(renderStatic ? { renderStatic } : {}),
    });
  }
  if (!components) return;
  for (const [type, comp] of Object.entries(components)) {
    merged.set(type, {
      component: schema.isVoid(type)
        ? mountNodeViewComponent(comp, false, true)
        : mountNodeViewComponent(comp, true),
      eager: true,
    });
  }
}

function WrapDispatcher({
  children,
  editor,
  root,
}: {
  readonly children?: ReactNode;
  readonly editor: Editor;
  readonly root?: string;
}) {
  const dispatcher = useMemo(
    () => createPortalViewDispatcher(editor, root),
    [editor, root]
  );
  return createElement(
    PortalViewDispatcherContext.Provider,
    { value: dispatcher },
    children
  );
}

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
  hasDynamicDomSpecRegistryComponent: hasDynamicDomSpecComponent,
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
  ): boolean | 'skip' => {
    if (
      tableView?.shouldSkipTableChildWidgetHole(
        editor,
        el,
        path,
        root,
        hasTable
      )
    ) {
      return 'skip';
    }
    return Boolean(
      (hasUnknown && isUnknownPreservedElement(editor, el)) ||
      (hasWrapNode && hasMatchingNodeWrapper(editor, el, path)) ||
      isNodeViewWidgetElement(editor, el, path)
    );
  },
  isRegistryWidgetElement: isNodeViewWidgetElement,
  mergeComponentsIntoWidgetMap,
  ownsPlaceholder: (component: object) =>
    ADAPTED_REGISTRY_WIDGETS.has(component),
  resolveFallbackWidget: (
    activePlugins: CompiledPlugins,
    type: string,
    needsRegistry: boolean,
    hasRenderPlaceholder: boolean,
    editor?: Editor
  ) => {
    const raw = activePlugins.getFacet(componentFacet).get(type);
    if (isValidReactComponent(raw)) return mountNodeViewComponent(raw);
    const nv = findNodeViewComp(activePlugins, type, editor);
    if (nv) return mountNodeViewComponent(nv);
    return needsRegistry || hasRenderPlaceholder ? DefaultPromotedWidget : null;
  },
  syncPortalMountSelection: (
    el: HTMLElement,
    editor: Editor,
    root: string | undefined,
    pointerDownInEditable: boolean,
    syncSelectionToDOM: (() => void) | undefined
  ) => {
    if (pointerDownInEditable || !isEditableFocusedElement(el)) {
      return;
    }
    const sel = selectionGet(editor);
    if (
      sel?.kind !== 'text' ||
      normalizeRoot(sel.root) !== normalizeRoot(root) ||
      (sel.anchor.offset === sel.focus.offset &&
        pathEquals(sel.anchor.path, sel.focus.path))
    ) {
      return;
    }
    if (!hasDOMSelectionInEl(el, true)) syncSelectionToDOM?.();
  },
  syncRegistryHost: syncNodeViewHost,
  widgetHost: nativeWidgetHostHooks,
};

interface SelectionPinSnapshot {
  readonly keys: Set<NodeKey>;
  readonly topBlockRanges: ReadonlyArray<readonly [number, number]>;
}

function collectSelectionPins(
  editor: Editor,
  root: string | undefined
): SelectionPinSnapshot {
  const keys = new Set<NodeKey>();
  const topBlockRanges: Array<readonly [number, number]> = [];
  const sel = selectionGet(editor);
  if (
    !sel ||
    sel.kind === 'record' ||
    normalizeRoot(sel.root) !== normalizeRoot(root)
  ) {
    return { keys, topBlockRanges };
  }
  const add = (p?: Path) => {
    if (!p) return;
    for (let len = 1; len <= p.length; len += 1) {
      const k = plateNodeKey(
        editor,
        len === p.length ? p : p.slice(0, len),
        root
      );
      if (k !== null) keys.add(k);
    }
  };
  const addDesc = (node: Descendant, path: Path) => {
    if (!isElementNode(node)) return;
    const k = plateNodeKey(editor, path, root);
    if (k !== null) keys.add(k);
    node.children.forEach((c, i) => addDesc(c, [...path, i]));
  };
  const addRange = (a: Path, f: Path) => {
    add(a);
    add(f);
    if (a[0] === undefined || f[0] === undefined) return;
    const lo = Math.min(a[0], f[0]);
    const hi = Math.max(a[0], f[0]);
    topBlockRanges.push([lo, hi]);
    const children = lo === hi ? [] : childrenGet(editor, root);
    const end = Math.min(hi, children.length - 1);
    if (lo === hi || end - lo > 1024) return;
    for (let i = lo; i <= end; i += 1) {
      if (i === lo || i === hi) add([i]);
      else if (children[i]) addDesc(children[i], [i]);
    }
  };
  if (sel.kind === 'node') sel.paths.forEach(add);
  else if (sel.kind === 'grid') {
    add(sel.tablePath);
    add(sel.anchorCellPath);
    add(sel.focusCellPath);
  } else if (sel.kind === 'multi-range') {
    sel.ranges.forEach((r) => addRange(r.anchor.path, r.focus.path));
  } else addRange(sel.anchor.path, sel.focus.path);
  return { keys, topBlockRanges };
}

const STATIC_SLOT_MARKER = '<span data-static-content-slot="true"></span>';

const UNSAFE_STATIC_TAGS =
  /*#__PURE__*/
  new Set(
    'BASE EMBED FORM IFRAME LINK MATH META NOSCRIPT OBJECT SCRIPT STYLE SVG TEMPLATE TEXTAREA TITLE XMP'.split(
      ' '
    )
  );
const URL_ATTRS =
  /*#__PURE__*/
  new Set('action formaction href src xlink:href'.split(' '));
const UNSAFE_URL_RE = /^(?:javascript|vbscript|data\s*:\s*text\/html)/iu;
const UNSAFE_STYLE_RE = /expression\s*\(|javascript\s*:|url\s*\(/iu;

function sanitizeStaticFragment(root: ParentNode): void {
  for (const child of [...root.childNodes]) {
    if (child.nodeType === 8) child.remove();
    else if (child.nodeType === 1) {
      const el = child as Element;
      if (UNSAFE_STATIC_TAGS.has(el.tagName.toUpperCase())) {
        el.remove();
        continue;
      }
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim();
        if (
          name.startsWith('on') ||
          name === 'srcdoc' ||
          (URL_ATTRS.has(name) && UNSAFE_URL_RE.test(val)) ||
          (name === 'style' && UNSAFE_STYLE_RE.test(val))
        ) {
          el.removeAttribute(attr.name);
        }
      }
      sanitizeStaticFragment(el);
    }
  }
}

function replaceStaticPortalHtml(portal: HTMLElement, html: string): void {
  for (const ch of [...portal.childNodes]) {
    if (!isReactOwnedDomNode(ch)) ch.remove();
  }
  const tpl = portal.ownerDocument.createElement('template');
  tpl.innerHTML = html;
  sanitizeStaticFragment(tpl.content);
  portal.append(tpl.content);
}

function hideStaticContentDOM(contentDOM: HTMLElement): void {
  if (contentDOM.getAttribute('data-widget-static-hidden') !== 'true') {
    syncAttrs(contentDOM, [
      ['data-widget-static-prev-display', contentDOM.style.display],
      ['data-widget-static-hidden', 'true'],
    ]);
  }
  contentDOM.hidden = true;
  contentDOM.style.display = 'none';
}

function applyStaticFallback(
  portal: HTMLElement,
  host: HTMLElement,
  contentDOM: HTMLElement | null,
  node: ElementNode,
  isVoid: boolean,
  readOnly: boolean,
  renderStatic: (node: ElementNode, childrenHtml: string) => string | undefined
): void {
  const savedSel = contentDOM
    ? snapshotDOMSelectionInSubtree(contentDOM)
    : null;
  if (contentDOM && portal.contains(contentDOM) && host !== portal) {
    host.appendChild(contentDOM);
  }
  const canEmbedLiveContent = Boolean(!isVoid && contentDOM);
  const raw = renderStatic(
    node,
    canEmbedLiveContent
      ? STATIC_SLOT_MARKER
      : isVoid
        ? ''
        : (contentDOM?.innerHTML ?? '')
  );
  if (!raw) return;
  portal.setAttribute('data-widget-static', 'true');
  replaceStaticPortalHtml(portal, raw);

  if (canEmbedLiveContent && contentDOM) {
    const slotEls = Array.from(
      portal.querySelectorAll<HTMLElement>('[data-static-content-slot="true"]')
    );
    if (slotEls.length > 0) {
      revealStaticHiddenContentDOM(contentDOM);
      const moveTarget =
        contentDOM.tagName === 'TBODY' &&
        contentDOM.parentElement?.tagName === 'TABLE' &&
        contentDOM.parentElement.parentElement === host
          ? contentDOM.parentElement
          : contentDOM;
      slotEls[0].replaceWith(moveTarget);
      if (slotEls.length > 1) {
        for (let i = 1; i < slotEls.length; i += 1) {
          const frag = portal.ownerDocument.createDocumentFragment();
          for (const child of [...contentDOM.childNodes]) {
            frag.appendChild(child.cloneNode(true));
          }
          slotEls[i].replaceWith(frag);
        }
      }
      linkWidgetContentDOM(contentDOM, host);
      syncContentDOMEditable(portal, contentDOM, readOnly);
      syncStaticPortalEditable(portal, contentDOM, readOnly);
      restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
      return;
    }
    const fallbackRaw = renderStatic(node, contentDOM.innerHTML);
    if (fallbackRaw) replaceStaticPortalHtml(portal, fallbackRaw);
  }
  if (contentDOM) {
    hideStaticContentDOM(contentDOM);
    syncStaticPortalEditable(portal, contentDOM, readOnly);
  }
}

const EMPTY_HYDRATION_SNAP: Readonly<{
  ctrl: NativeHydrationControllerLike | null;
  version: number;
}> =
  /*#__PURE__*/
  Object.freeze({ ctrl: null, version: 0 });

function NativeHydrationSync({
  onBump,
  session,
}: Readonly<{
  onBump: () => void;
  session: any;
}>): null {
  const store = useMemo(() => createNativeHydrationStore(), []);
  const hyd = session.native?.hydration;
  const {
    editor,
    handleRef,
    hydBox,
    internalEditableRef,
    isComposingRef,
    mountedEditable,
    props,
    resolvedScrollRef,
    stRef,
  } = session;
  const { root, scrollContainer } = props;
  hydBox.set(
    store.setBridge({
      isHydrated: (hole: WidgetHoleInfo) =>
        !hyd || hyd.isHoleHydrated(store.getCtrl(), hyd.entries, hole),
      onHoles: (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) =>
        store.setHoles(holes),
      onMount: (c: HTMLElement, mounted: boolean) => {
        if (mounted) store.getCtrl()?.onPortalMount(c);
        else if (c.isConnected) store.getCtrl()?.onPortalUnmount(c);
      },
      sync: store.syncNow,
    })
  );
  useLayoutEffect(() => store.subscribe(onBump), [onBump, store]);
  useLayoutEffect(() => {
    hydBox.set(store.getBridge());
    return () => {
      hydBox.set(null);
    };
  }, [hydBox, store]);
  useLayoutEffect(() => {
    const run = () => {
      if (!hyd) {
        store.destroy();
        return;
      }
      const h = stRef.current?.h;
      store.sync({
        editable: internalEditableRef.current ?? mountedEditable,
        editor,
        entries: hyd.entries,
        hasHandle: Boolean(handleRef.current),
        holes: h?.[0] === editor ? h[1] : null,
        isComposing: () => isComposingRef.current,
        root,
        scrollContainer: scrollContainer ?? resolvedScrollRef.current,
      });
    };
    store.setSync(run);
    run();
  }, [
    editor,
    handleRef,
    hyd,
    internalEditableRef,
    isComposingRef,
    mountedEditable,
    resolvedScrollRef,
    root,
    scrollContainer,
    stRef,
    store,
  ]);
  useLayoutEffect(() => () => store.destroy(), [store]);
  return null;
}

function createNativeHydrationStore() {
  let bridge: HydrationBridgeLike | null = null;
  let ctrl: NativeHydrationControllerLike | null = null;
  let onSync: (() => void) | null = null;
  let unsub: (() => void) | null = null;
  let snap = EMPTY_HYDRATION_SNAP;
  let owner: readonly [unknown, unknown, unknown, unknown] | null = null;
  const ls = new Set<() => void>();
  const read = () => {
    const version = ctrl?.getSnapshot() ?? 0;
    return snap.ctrl === ctrl && snap.version === version
      ? snap
      : (snap = { ctrl, version });
  };
  const emit = () => {
    read();
    notifySetSafe(ls);
  };
  const teardown = () => {
    unsub?.();
    ctrl?.destroy();
    unsub = null;
    ctrl = null;
    owner = null;
    snap = EMPTY_HYDRATION_SNAP;
  };
  return {
    destroy: () => {
      onSync = null;
      teardown();
    },
    getBridge: () => bridge,
    getCtrl: () => ctrl,
    getSnapshot: read,
    setBridge(next: HydrationBridgeLike) {
      bridge = next;
      return next;
    },
    setHoles(holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) {
      ctrl?.syncHoles(holes);
    },
    setSync(fn: (() => void) | null) {
      onSync = fn;
    },
    subscribe: (l: () => void) => subscribeSet(ls, l),
    sync(ctx: any) {
      if (!ctx.editable || !ctx.hasHandle) {
        teardown();
        return;
      }
      const nextOwner = [
        ctx.editor,
        ctx.editable,
        ctx.root,
        ctx.scrollContainer,
      ] as const;
      if (ctrl && owner?.some((v, i) => v !== nextOwner[i])) {
        teardown();
      }
      if (ctrl) ctrl.updateEntries(ctx.entries);
      else {
        ctrl = NATIVE_NODE_VIEW_RUNTIME.createHydrationController(ctx);
        if (!ctrl) return;
        owner = nextOwner;
        unsub = ctrl.subscribe(emit);
        read();
      }
      if (ctx.holes?.size) ctrl.syncHoles(ctx.holes);
    },
    syncNow: () => {
      onSync?.();
    },
  };
}

function createProgressiveHydrationController(ctx: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>;
  readonly isComposing: () => boolean;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
}): ProgressiveHydrationController {
  const { editable, editor, isComposing, root, scrollContainer } = ctx;
  let currentEntries = ctx.entries;
  const hydratedKeys = new Set<NodeKey>();
  const parkableHydratedKeys = new Set<NodeKey>();
  const intersectingKeys = new Set<NodeKey>();
  const holesByKey = new Map<NodeKey, WidgetHoleInfo>();
  const hostByKey = new Map<NodeKey, HTMLElement>();
  const keyByHost = new Map<HTMLElement, NodeKey>();
  const keyByContainer = new Map<HTMLElement, NodeKey>();
  const parkedHeights = new Map<NodeKey, number>();
  const savedMinHeights = new Map<HTMLElement, string>();
  const observedHostMargin = new Map<HTMLElement, string>();
  const observersByMargin = new Map<string, IntersectionObserver>();
  const listeners = new Set<() => void>();
  const oscillationByKey = new Map<
    NodeKey,
    { count: number; scrollTop: number }
  >();
  const restoredMinHeightAt = new Map<NodeKey, number>();
  const heightLockedKeys = new Set<NodeKey>();
  const ac = new AbortController();
  const win = editable.ownerDocument.defaultView;
  const printMql = win?.matchMedia?.('print') ?? null;
  let isPrinting = Boolean(printMql?.matches);
  let version = 0;
  let draggingActive = false;
  let destroyed = false;

  const getScrollTop = () =>
    scrollContainer?.scrollTop ??
    editable.ownerDocument.defaultView?.scrollY ??
    0;

  const notify = () => {
    if (destroyed) return;
    version += 1;
    for (const fn of [...listeners]) fn();
  };

  const getHostEl = (hole: WidgetHoleInfo): HTMLElement =>
    hole.container.parentElement?.hasAttribute('data-widget-key')
      ? hole.container.parentElement
      : hole.container;

  const markHydrated = (
    key: NodeKey,
    entry?: CompiledNodeViewEntry<any>
  ): boolean => {
    if (hydratedKeys.has(key)) return false;
    hydratedKeys.add(key);
    if (entry?.tier === 'viewport' && entry.parkOffscreen) {
      parkableHydratedKeys.add(key);
    }
    return true;
  };

  const applyParkedMinHeight = (key: NodeKey, host: HTMLElement) => {
    const h = parkedHeights.get(key);
    if (!h || h <= 0) return;
    if (!savedMinHeights.has(host)) {
      savedMinHeights.set(host, host.style.minHeight);
    }
    host.style.minHeight = `${h}px`;
  };

  const restoreSavedMinHeight = (host: HTMLElement): boolean => {
    const prev = savedMinHeights.get(host);
    if (prev === undefined) return false;
    host.style.minHeight = prev;
    savedMinHeights.delete(host);
    return true;
  };

  const canPark = (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>,
    hole: WidgetHoleInfo,
    selPins?: SelectionPinSnapshot
  ): boolean => {
    if (
      !entry.parkOffscreen ||
      entry.tier !== 'viewport' ||
      isPrinting ||
      isComposing() ||
      draggingActive ||
      heightLockedKeys.has(key)
    ) {
      return false;
    }
    const host = getHostEl(hole);
    const active = editable.ownerDocument.activeElement;
    const pins = selPins ?? collectSelectionPins(editor, root);
    const topIdx =
      !pins.keys.has(key) && pins.topBlockRanges.length
        ? resolveNodePath(editor, hole.node, key, root)?.[0]
        : undefined;
    const inSel =
      pins.keys.has(key) ||
      (topIdx !== undefined &&
        pins.topBlockRanges.some(([lo, hi]) => topIdx >= lo && topIdx <= hi));
    return !(
      editable.hasAttribute('data-editor-dragging') ||
      host.hasAttribute('data-editor-dragging') ||
      host.closest('[data-editor-dragging]') ||
      (active && (active === host || host.contains(active))) ||
      inSel ||
      entry.isDirty?.(hole.node, key)
    );
  };

  const tryParkKey = (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>,
    hole: WidgetHoleInfo,
    selPins?: SelectionPinSnapshot
  ): boolean => {
    if (!canPark(key, entry, hole, selPins)) return false;
    const lastRestore = restoredMinHeightAt.get(key);
    if (lastRestore !== undefined && Date.now() - lastRestore < 250) {
      const scrollTop = getScrollTop();
      const prev = oscillationByKey.get(key);
      if (prev && prev.scrollTop === scrollTop) {
        if ((prev.count += 1) >= 2) {
          heightLockedKeys.add(key);
          return false;
        }
      } else {
        oscillationByKey.set(key, { count: 1, scrollTop });
      }
    }
    const h = getHostEl(hole).getBoundingClientRect().height;
    if (h > 0) parkedHeights.set(key, h);
    const was = hydratedKeys.delete(key);
    parkableHydratedKeys.delete(key);
    return was;
  };

  const tryParkIdle = (selPins?: SelectionPinSnapshot): boolean => {
    let changed = false;
    for (const key of [...parkableHydratedKeys]) {
      if (intersectingKeys.has(key)) continue;
      const hole = holesByKey.get(key);
      const entry = hole ? currentEntries.get(hole.node.type) : undefined;
      if (!hole || entry?.tier !== 'viewport' || !entry.parkOffscreen) {
        parkableHydratedKeys.delete(key);
        continue;
      }
      if (tryParkKey(key, entry, hole, selPins)) changed = true;
    }
    return changed;
  };

  const hydrateKey = (key: NodeKey): void => {
    if (destroyed) return;
    const hole = holesByKey.get(key);
    if (
      markHydrated(key, hole ? currentEntries.get(hole.node.type) : undefined)
    ) {
      notify();
    }
  };

  const getObserver = (margin: string): IntersectionObserver | null => {
    const IO =
      win?.IntersectionObserver ??
      (typeof IntersectionObserver !== 'undefined'
        ? IntersectionObserver
        : undefined);
    if (!IO) return null;
    let observer = observersByMargin.get(margin);
    if (!observer) {
      observer = new IO(
        (ioEntries) => {
          if (destroyed) return;
          let changed = false;
          let selPins: SelectionPinSnapshot | undefined;
          for (const ioEntry of ioEntries) {
            const key = keyByHost.get(ioEntry.target as HTMLElement);
            const hole = key !== undefined ? holesByKey.get(key) : undefined;
            const entry = hole ? currentEntries.get(hole.node.type) : undefined;
            if (key === undefined || !hole || entry?.tier !== 'viewport') {
              continue;
            }
            if (ioEntry.isIntersecting) {
              intersectingKeys.add(key);
              if (markHydrated(key, entry)) changed = true;
            } else {
              intersectingKeys.delete(key);
              if (hydratedKeys.has(key)) {
                selPins ??= collectSelectionPins(editor, root);
                if (tryParkKey(key, entry, hole, selPins)) changed = true;
              }
            }
          }
          if (changed) notify();
        },
        { root: scrollContainer ?? null, rootMargin: margin }
      );
      observersByMargin.set(margin, observer);
    }
    return observer;
  };

  const unobserveHost = (host: HTMLElement) => {
    const margin = observedHostMargin.get(host);
    if (margin !== undefined) {
      observersByMargin.get(margin)?.unobserve(host);
      observedHostMargin.delete(host);
    }
    restoreSavedMinHeight(host);
    keyByHost.delete(host);
  };

  const isProgressiveEntry = (
    entry: CompiledNodeViewEntry<any> | undefined
  ): entry is CompiledNodeViewEntry<any> =>
    Boolean(entry && (entry.tier === 'viewport' || entry.tier === 'interact'));

  const hydrateProgressiveKey = (key: NodeKey): boolean => {
    if (hydratedKeys.has(key)) return false;
    const hole = holesByKey.get(key);
    const entry = hole ? currentEntries.get(hole.node.type) : undefined;
    return isProgressiveEntry(entry) && markHydrated(key, entry);
  };

  const applyStaticForHole = (
    container: HTMLElement,
    host: HTMLElement,
    hole: WidgetHoleInfo,
    entry: CompiledNodeViewEntry<any>
  ) => {
    if (!entry.renderStatic) return;
    applyStaticFallback(
      container,
      host,
      hole.contentDOM,
      hole.node,
      editor.state.schema.isVoid(hole.node.type),
      Boolean(editor.state.readOnly),
      entry.renderStatic
    );
  };

  const setPrinting = (next: boolean) => {
    isPrinting = next;
    let changed = false;
    if (next) {
      for (const [key, hole] of holesByKey) {
        const entry = currentEntries.get(hole.node.type);
        if (isProgressiveEntry(entry) && markHydrated(key, entry)) {
          changed = true;
        }
      }
    } else {
      changed = tryParkIdle();
    }
    if (changed) notify();
  };

  const onInteractEvent = (event: Event) => {
    const t = event.target;
    if (!t || typeof t !== 'object' || !('nodeType' in t)) return;
    let changed = false;
    const node = t as Node;
    for (
      let cur: HTMLElement | null =
        node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
      cur && cur !== editable;
      cur = cur.parentElement
    ) {
      const hit = keyByHost.get(cur);
      if (hit !== undefined && hydrateProgressiveKey(hit)) changed = true;
    }
    if (changed) notify();
  };

  printMql?.addEventListener?.('change', () => setPrinting(printMql.matches), {
    signal: ac.signal,
  });
  const on = (
    target: EventTarget | null | undefined,
    names: readonly string[],
    fn: EventListener,
    passive = false,
    capture = true
  ) => {
    if (!target) return;
    for (const n of names) {
      target.addEventListener(n, fn, {
        capture,
        ...(passive && { passive: true }),
        signal: ac.signal,
      });
    }
  };
  on(win, ['beforeprint'], () => setPrinting(true), false, false);
  on(win, ['afterprint'], () => setPrinting(false), false, false);
  on(
    editable,
    ['pointerover', 'pointerenter', 'pointerdown', 'focusin', 'focus'],
    onInteractEvent
  );
  on(editable, ['focusout'], () => tryParkIdle() && notify());
  on(editable, ['dragstart'], () => (draggingActive = true));
  on(win ?? editable.ownerDocument, ['dragend', 'drop'], () => {
    if (!draggingActive) return;
    draggingActive = false;
    if (tryParkIdle()) notify();
  });
  on(
    scrollContainer ?? editable.ownerDocument,
    ['scroll'],
    () => {
      heightLockedKeys.clear();
      oscillationByKey.clear();
    },
    true
  );

  const unsubCommit = editor.subscribe((commit) => {
    if (
      destroyed ||
      !(commit.selectionChanged || commit.docChanged || commit.sessionSwapped)
    ) {
      return;
    }
    const selPins = collectSelectionPins(editor, root);
    let changed = false;
    for (const key of selPins.keys) {
      if (hydrateProgressiveKey(key)) changed = true;
    }
    if (tryParkIdle(selPins) || changed) notify();
  });

  const keyStores: ReadonlyArray<{
    delete(k: NodeKey): unknown;
    clear(): void;
  }> = [
    hydratedKeys,
    parkableHydratedKeys,
    intersectingKeys,
    parkedHeights,
    oscillationByKey,
    restoredMinHeightAt,
    heightLockedKeys,
  ];

  const syncHolesImpl = (holes: ReadonlyMap<NodeKey, WidgetHoleInfo>) => {
    if (destroyed) return;
    for (const [key, prevHost] of [...hostByKey]) {
      const nextHole = holes.get(key);
      const stillProgressive = Boolean(
        nextHole && isProgressiveEntry(currentEntries.get(nextHole.node.type))
      );
      if (!nextHole || !stillProgressive || getHostEl(nextHole) !== prevHost) {
        const prevHole = holesByKey.get(key);
        if (prevHole) keyByContainer.delete(prevHole.container);
        unobserveHost(prevHost);
        hostByKey.delete(key);
        holesByKey.delete(key);
        if (!nextHole || !stillProgressive) {
          for (const store of keyStores) store.delete(key);
        }
      }
    }

    const selPins = collectSelectionPins(editor, root);
    let changed = false;
    for (const [key, hole] of holes) {
      const entry = currentEntries.get(hole.node.type);
      if (!isProgressiveEntry(entry)) continue;
      const prevHole = holesByKey.get(key);
      if (prevHole && prevHole.container !== hole.container) {
        keyByContainer.delete(prevHole.container);
      }
      holesByKey.set(key, hole);
      keyByContainer.set(hole.container, key);
      const host = getHostEl(hole);
      const prevHost = hostByKey.get(key);
      if (prevHost !== host) {
        if (prevHost) unobserveHost(prevHost);
        hostByKey.set(key, host);
        keyByHost.set(host, key);
      }
      if (!hydratedKeys.has(key)) {
        if (
          hole.container.getAttribute('data-widget-static') !== 'true' &&
          !hole.container.childNodes.length
        ) {
          applyStaticForHole(hole.container, host, hole, entry);
        }
        applyParkedMinHeight(key, host);
      }
      if (entry.tier === 'viewport') {
        const observer = getObserver(entry.rootMargin);
        if (!observer) {
          if (markHydrated(key, entry)) changed = true;
        } else if (observedHostMargin.get(host) !== entry.rootMargin) {
          const prevMargin = observedHostMargin.get(host);
          if (prevMargin !== undefined) {
            observersByMargin.get(prevMargin)?.unobserve(host);
          }
          observer.observe(host);
          observedHostMargin.set(host, entry.rootMargin);
        }
      }
      if (
        !hydratedKeys.has(key) &&
        (isPrinting || selPins.keys.has(key)) &&
        markHydrated(key, entry)
      ) {
        changed = true;
      }
    }
    if (changed) notify();
  };

  const isHydratedEntry = (key: NodeKey, entry?: CompiledNodeViewEntry<any>) =>
    !entry || entry.tier === 'eager'
      ? true
      : entry.tier === 'dom'
        ? false
        : isPrinting || hydratedKeys.has(key);

  return {
    destroy() {
      destroyed = true;
      ac.abort();
      unsubCommit();
      for (const observer of observersByMargin.values()) observer.disconnect();
      for (const [host, prev] of savedMinHeights) host.style.minHeight = prev;
      for (const store of [
        savedMinHeights,
        observersByMargin,
        observedHostMargin,
        keyByHost,
        keyByContainer,
        hostByKey,
        holesByKey,
        listeners,
        ...keyStores,
      ]) {
        store.clear();
      }
    },
    getSnapshot: () => version,
    hydrateKey,
    isHydrated: (hole) =>
      isHydratedEntry(hole.key, currentEntries.get(hole.node.type)),
    isHydratedEntry,
    onPortalMount(container) {
      const key = keyByContainer.get(container);
      if (key === undefined) return;
      parkedHeights.delete(key);
      const hole = holesByKey.get(key);
      if (hole && restoreSavedMinHeight(getHostEl(hole))) {
        restoredMinHeightAt.set(key, Date.now());
      }
    },
    onPortalUnmount(container) {
      if (destroyed || !container.isConnected) return;
      const key = keyByContainer.get(container);
      const hole = key !== undefined ? holesByKey.get(key) : undefined;
      const entry = hole ? currentEntries.get(hole.node.type) : undefined;
      if (
        key === undefined ||
        !hole ||
        !entry ||
        entry.tier === 'eager' ||
        hydratedKeys.has(key)
      ) {
        return;
      }
      const host = getHostEl(hole);
      applyStaticForHole(container, host, hole, entry);
      applyParkedMinHeight(key, host);
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
    syncHoles: syncHolesImpl,
    updateEntries(nextEntries) {
      if (destroyed) return;
      currentEntries = nextEntries as ReadonlyMap<
        string,
        CompiledNodeViewEntry<any>
      >;
      if (holesByKey.size) syncHolesImpl(new Map(holesByKey));
    },
  };
}

const NATIVE_NODE_VIEW_RUNTIME: NodeViewRuntime = {
  applyStaticFallback,
  compileFacetEntries: (entries, dom, widgetConfigs, editor) => {
    const compMap = new Map<string, ComponentType<any>>();
    for (const [t, entry] of entries) {
      if (entry.component) compMap.set(t, entry.component);
    }
    const hasTablePartComps =
      compMap.has('tr') ||
      compMap.has('td') ||
      compMap.has('th') ||
      compMap.has('table-row') ||
      compMap.has('table-cell');
    for (const [t, entry] of entries) {
      const cfgComp = editor?.state.plugins.getFacet(componentFacet).get(t);
      const cfgDomSpec = cfgComp ? componentDomSpec(cfgComp) : null;
      if (cfgDomSpec && editor) {
        dom[t] = (n, p) => cfgDomSpec({ editor, element: n, path: p });
        continue;
      }
      if (entry.spec) {
        dom[t] = entry.spec;
      } else if (entry.component) {
        const dynSpec = componentDomSpec(entry.component);
        if (dynSpec && editor) {
          dom[t] = (n, p) => dynSpec({ editor, element: n, path: p });
          continue;
        }
      }
      if (entry.component) {
        widgetConfigs.set(t, {
          component:
            t === 'table'
              ? mountNodeViewComponent(
                  entry.component,
                  false,
                  false,
                  compMap,
                  Boolean(entry.spec && !hasTablePartComps)
                )
              : (entry.widgetComponent ??
                mountNodeViewComponent(entry.component)),
          eager: entry.tier === 'eager' || !entry.spec,
          ...(entry.renderStatic ? { renderStatic: entry.renderStatic } : {}),
        });
      }
    }
  },
  createHydrationController: (ctx) => {
    for (const entry of ctx.entries.values()) {
      if (entry.tier === 'viewport' || entry.tier === 'interact') {
        return createProgressiveHydrationController(ctx);
      }
    }
    return null;
  },
  hostHooks: nativeWidgetHostHooks,
  isHoleHydrated: (ctrl, entries, hole) => {
    const entry = entries.get(hole.node.type);
    if (!entry || entry.tier === 'eager' || entry.tier === 'dom') return true;
    return ctrl ? ctrl.isHydrated(hole) : false;
  },
};

function isDevEnvironment(): boolean {
  try {
    return (
      typeof process === 'undefined' || process.env?.NODE_ENV !== 'production'
    );
  } catch {
    return true;
  }
}

/**
 * Declares a 3-tier native node view extension via `nodeViewFacet`:
 * - Tier 1 (`spec` only): pure DOM via reconciler, 0 React fibers.
 * - Tier 2 (`spec` + `component` + `hydrate: 'viewport' | 'interact'`): pure DOM at boot,
 *   progressively hydrates keyed React portal on viewport intersection or interaction while preserving selection.
 * - Tier 3 (`eager: true` or `hydrate: 'eager'`): mounts the React portal immediately whenever in DOM.
 *
 * When `component` is provided without `hydrate` or `eager`, defaults to `'viewport'`.
 * Throws in development if `component` has neither `spec`, `renderStatic`, nor `eager: true`.
 */
export function nodeView<T extends ElementNode = ElementNode>(
  view: NodeViewSpec<T>,
  options?: { readonly precedence?: Precedence }
): Plugin {
  const {
    component,
    eager,
    hydrate,
    isDirty,
    renderStatic,
    spec,
    type,
    viewport,
  } = view;
  if (!type) throw new Error('nodeView() requires a non-empty element `type`.');
  if (!component && !spec) {
    throw new Error(
      `nodeView("${type}") requires at least a \`spec\` or a \`component\`.`
    );
  }
  if (eager === true && hydrate !== undefined && hydrate !== 'eager') {
    throw new Error(
      `nodeView("${type}") cannot combine \`eager: true\` with \`hydrate: "${hydrate}"\`.`
    );
  }
  if (
    component &&
    !spec &&
    !renderStatic &&
    eager !== true &&
    hydrate !== 'eager' &&
    isDevEnvironment()
  ) {
    throw new Error(
      `nodeView("${type}") with \`component\` requires \`spec\`, \`renderStatic\`, or \`eager: true\` so SSR never silently drops markup.`
    );
  }
  const tier: ResolvedNodeViewTier = !component
    ? 'dom'
    : eager === true || hydrate === 'eager'
      ? 'eager'
      : hydrate === 'interact'
        ? 'interact'
        : 'viewport';
  const compiled: CompiledNodeViewEntry<T> = Object.freeze({
    ...(component && {
      component,
      widgetComponent: mountNodeViewComponent<T>(component),
    }),
    eager: tier === 'eager',
    ...(hydrate !== undefined && { hydrate }),
    ...(isDirty && { isDirty }),
    parkOffscreen: viewport?.parkOffscreen === true,
    ...(renderStatic && { renderStatic }),
    rootMargin: viewport?.rootMargin ?? '200px 0px',
    runtime: NATIVE_NODE_VIEW_RUNTIME,
    ...(spec && { spec }),
    tier,
    type,
  });
  const out: Plugin[] = [provide(nodeViewFacet, compiled, options)];
  if (spec) {
    out.push(
      provide(domElementSpecFacet, { renderer: spec as any, type }, options)
    );
  }
  if (renderStatic) {
    out.push(
      provide(
        renderStaticFacet,
        { options: {}, render: renderStatic as any, type },
        options
      )
    );
  }
  return out.length === 1 ? out[0] : out;
}
