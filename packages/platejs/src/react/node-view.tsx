import React, {
  type ComponentType,
  createElement,
  Fragment,
  type ReactElement,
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
import type { BlockProps } from '../core/contracts';
import { editOnly } from '../core/edit-only';
import { getPluginStore, getPluginViewStore } from '../core/plugin-stores';
import { isObj, isString } from '../core/plugin-utils';
import { SAFE_HTML_TAGS, VOID_TAGS } from '../core/render-spec';
import { getTextBlockDirection } from '../core/text-direction';
import type { DOMSpec } from '../dom';
import { applyAttrs } from '../dom/create-leaf';
import {
  invertWidgetChromeEditable,
  isEditableFocusedElement,
  syncContentDOMEditable,
} from '../dom/editing-host';
import { isIOSBrowser, keepsIOSWidgetContents } from '../dom/platform';
import { toTrustedHtml } from '../dom/trusted-html';
import type { WidgetHoleInfo } from '../dom/types';
import {
  blockViewPlugin,
  defaultRenderPlaceholder,
  detachHiddenTableWrapper,
  editableChromeAdapter,
  isBlockViewSpec,
  nativeWidgetHostHooks,
  PlaceholderPortalWrapper,
  SlotBoundary,
  type SlotBoundaryProps,
  SlotContent,
  SlotSlice,
} from './block-slots';
import type { BlockViewSpec } from './contracts';
import { EditorElement, type EditorElementProps } from './element';
import {
  buildNativeLeafSpecFn,
  hasReactMarks,
  ReactMarkPortals,
  readRenderAttrs,
} from './marks';
import { NativeHydrationSync } from './node-view-hydration';
import {
  ADAPTED_REGISTRY_WIDGETS,
  applyInjectNodeProps,
  clearAttrs,
  collectNodeWrapperDescriptors,
  componentDomSpec,
  ContentBoundaryOwnerContext,
  type ContentRootSlotOptions,
  createHiddenBoundaryRegistry,
  ElementProvider,
  getPathSelectionKind,
  hasAnyNodeWrappers,
  hasDOMSelectionInEl,
  hasMatchingNodeWrapper,
  isBlockElementNode,
  isNativeTextControlElement,
  isUnknownPreservedElement,
  isValidReactComponent,
  LazyExternalTextBridgeContext,
  linkWidgetContentDOM,
  matchesWrapperDesc,
  mergeNodeAttrs,
  type NativeHydrationControllerLike,
  NOOP,
  type NodeWrapperDescriptor,
  normalizeRoot,
  PlateViewRenderersContext,
  type PlateViewRenderersContextValue,
  PortalContainerContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  type PortalViewDispatcher,
  PortalViewDispatcherContext,
  type RegistryWidgetAdapterOptions,
  resolveNodePath,
  restoreDOMSelectionIfDisturbed,
  revealStaticHiddenContentDOM,
  snapshotDOMSelectionInSubtree,
  StableNodeWrapperProxy,
  subscribeRootFocus,
  syncAttr,
  syncAttrs,
  type TableViewHostLike,
  toLeafSpecHint,
  ViewAttributesContext,
} from './plate-view-shared';
import { type ReactRenderEntry, reactRenderFacet } from './react-facets';
import { syncStaticPortalEditable } from './static-widget';
import { adaptUnknownWidget } from './unknown-widget';
import { registerFullPlateView, withViewFacetKind } from './view-facet-kind';
import type { ViewFeature } from './view-features';
import { attachViewInteractions } from './view-interactions';
import { isReactOwnedDomNode, syncHostNodeKey } from './widget-host';
import {
  createPortalViewDispatcher,
  getPluginInstance,
  useLiveNodePath,
} from './widget-subscriptions';
import type { BoundWidgetConfig, WidgetComponentProps } from './widgets';

/** Readonly DOM attributes map passed to React node view components. */
export type ElementAttributes = Readonly<Record<string, unknown>>;
/** Hydration timing mode for a React node view component. */
export type NodeViewHydrateMode = 'eager' | 'interact' | 'viewport';
/** Resolved rendering tier for a compiled node view entry. */
export type ResolvedNodeViewTier = 'dom' | 'eager' | 'interact' | 'viewport';

/** Props passed to a custom React node view component. */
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

/** Viewport hydration and offscreen parking options for a node view. */
export interface NodeViewViewportOptions {
  readonly parkOffscreen?: boolean;
  readonly rootMargin?: string;
}

type NodeViewComponent<T extends ElementNode = ElementNode> =
  | ComponentType<NodeViewProps<T>>
  | ComponentType<
      Omit<NodeViewProps<T>, 'children'> & { readonly children?: ReactNode }
    >;

/** Configuration for a DOM, static, or progressive React node view. */
export interface NodeViewSpec<T extends ElementNode = ElementNode> {
  readonly component?: NodeViewComponent<T>;
  readonly eager?: boolean;
  readonly hydrate?: NodeViewHydrateMode;
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly spec?: (
    node: T,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly type: string;
  readonly viewport?: NodeViewViewportOptions;
}

/** Controller managing viewport and interaction hydration for node views. */
export interface ProgressiveHydrationController extends NativeHydrationControllerLike {
  readonly hydrateKey: (key: NodeKey) => void;
  readonly isHydratedEntry: (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>
  ) => boolean;
}

/** Compiled node view entry stored in nodeViewFacet. */
export interface CompiledNodeViewEntry<T extends ElementNode = ElementNode> {
  readonly component?: NodeViewComponent<T>;
  readonly eager: boolean;
  readonly hydrate?: NodeViewHydrateMode;
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly parkOffscreen: boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly rootMargin: string;
  readonly spec?: (
    node: T,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly tier: ResolvedNodeViewTier;
  readonly type: string;
  readonly widgetComponent?: ComponentType<WidgetComponentProps<T>>;
}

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
const STATIC_SLOT_MARKER = '<span data-static-content-slot="true"></span>';
const NOOP_UNSUB = () => NOOP;
const RET_FALSE = () => false;
const NOOP_MOUNT = () => NOOP;
const NODE_VIEW_CACHES = [
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
] as const;

export const wrapElementContext = (
  element: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  children: ReactNode,
  key?: string
): ReactElement =>
  createElement(
    ElementProvider,
    { ...(key && { key }), value: { element, nodeKey, path, root } },
    children
  );

const stableContentBoundarySlot = (
  props: SlotBoundaryProps
): ReactElement | null => createElement(SlotBoundary, props);

function NodeViewExternalText(props: any): ReactNode {
  const bridge = useContext(LazyExternalTextBridgeContext);
  const mod = bridge?.host ?? null;
  const realRuntime = bridge?.real ?? null;
  if (!mod || (bridge && !realRuntime)) {
    const fb = props.renderFallbackChildren();
    return props.fallback ? props.fallback(fb) : fb;
  }
  const node = createElement(
    mod.EditableExternalText as ComponentType<any>,
    props
  );
  return realRuntime
    ? createElement(
        mod.ExternalTextRuntimeContext.Provider,
        { value: realRuntime },
        node
      )
    : node;
}

export const createExternalTextSlot = (
  editor: Editor,
  element: ElementNode,
  elementKey: NodeKey,
  path: Path,
  root: string | undefined,
  contentDOM: HTMLElement | null,
  renderFallbackChildren: () => ReactNode
) =>
  function renderExternalTextSlot(opts: any) {
    return createElement(NodeViewExternalText, {
      ...opts,
      contentDOM,
      editor,
      element,
      elementKey,
      path,
      renderFallbackChildren,
      root,
    });
  };

function createContentRootSlot(
  editor: Editor,
  node: ElementNode,
  inherited: PlateViewRenderersContextValue,
  fallbackSlot: ReactNode,
  ownerPath?: Path,
  ownerRoot?: string
) {
  return (slotName?: string, rootOpts?: ContentRootSlotOptions) => {
    if (!slotName) return fallbackSlot;
    const rec = node as Record<string, unknown>;
    const readMap = (f: 'childRoots' | 'contentRoots') => {
      const m = rec[f] as Record<string, unknown> | undefined;
      return isObj(m) && Object.hasOwn(m, slotName) && isString(m[slotName])
        ? m[slotName]
        : undefined;
    };
    const rootKey =
      readMap('childRoots') ??
      readMap('contentRoots') ??
      (slotName === 'default' && isString(rec.childRoot)
        ? rec.childRoot
        : undefined) ??
      slotName;
    const slot = editor.state.schema.getElementContentRoots(node.type)[
      slotName
    ];
    const attrs: Record<string, string | undefined> = {
      'data-editor-owner-root': ownerRoot ?? 'main',
      'data-editor-owner-slot': slotName,
      ...(rootOpts?.ariaLabel && { 'aria-label': rootOpts.ariaLabel }),
      ...(rootOpts?.id && { id: rootOpts.id }),
      ...(isObj(slot) && isObj(slot.structure) && slot.structure.kind === 'set'
        ? { 'data-editor-root-structure': 'set' }
        : {}),
      ...(ownerPath && { 'data-editor-owner-path': ownerPath.join(',') }),
    };
    const RootSlot = rootOpts?.rootComponent ?? inherited.rootComponent;
    return inherited.PlateViewComponent && RootSlot
      ? createElement(RootSlot, {
          PlateViewComponent: inherited.PlateViewComponent,
          attrs,
          editor,
          inheritedRenderers: inherited,
          key: `slot-${slotName}`,
          ownerPath,
          ownerRoot,
          rootKey,
          rootOpts,
          slotName,
        })
      : null;
  };
}

function NodeWrapperApplier(props: {
  readonly attributes: Record<string, unknown>;
  readonly children?: ReactElement;
  readonly descriptor: NodeWrapperDescriptor;
  readonly editor: Editor;
  readonly node: ElementNode;
  readonly nodeKey: NodeKey;
  readonly path: Path;
  readonly root?: string;
  readonly slots?: Readonly<Record<string, unknown>>;
}): ReactElement {
  'use no memo';
  const { children, descriptor, editor, node, nodeKey, path, root, slots } =
    props;
  const dispatcher = useContext(PortalViewDispatcherContext);
  const livePath = useLiveNodePath(
    editor,
    dispatcher,
    node,
    nodeKey,
    root,
    path
  );
  if (!children || !matchesWrapperDesc(descriptor, editor, node, livePath)) {
    return children ?? createElement(Fragment);
  }
  const wp = Object.defineProperty(
    {
      attributes: props.attributes,
      children,
      editor,
      element: node,
      node,
      nodeKey,
      renderPath: livePath,
      ...(slots && { slots }),
    },
    'path',
    {
      configurable: true,
      enumerable: true,
      get: () =>
        plateNodeKey(editor, livePath, root) === nodeKey
          ? livePath
          : (resolveNodePath(editor, node, nodeKey, root) ?? livePath),
    }
  ) as unknown as Record<string, unknown> & { path: Path };
  let out: ReactElement = children;
  if (descriptor.isFactory && typeof descriptor.component === 'function') {
    const res = (descriptor.component as (p: typeof wp) => unknown)(wp);
    if (typeof res === 'function') {
      const lt = (node as Record<string, unknown>).listType;
      const ltKey =
        isString(lt) || typeof lt === 'number' || typeof lt === 'boolean'
          ? String(lt)
          : '';
      out = jsx(
        StableNodeWrapperProxy,
        { children, impl: res as (p: any) => ReactNode, wrapperProps: wp },
        `factory:${res.name || 'anon'}:${ltKey}`
      );
    } else if (React.isValidElement(res)) out = res;
  } else out = jsx(descriptor.component, wp);
  return wrapElementContext(node, nodeKey, livePath, root, out);
}

const getPluginRender = (
  plugins: CompiledPlugins,
  typeOrKey: string
): ReactRenderEntry | undefined =>
  plugins
    .getFacet(reactRenderFacet)
    .find((r) => r.type === typeOrKey || r.pluginKey === typeOrKey);

const getNodeViewFacetMap = (plugins: CompiledPlugins) => {
  for (const tok of plugins.facetValues.keys()) {
    if (tok.name === NODE_VIEW_FACET_NAME) return plugins.getFacet(tok);
  }
  return undefined;
};

const findNodeViewEntry = (
  plugins: CompiledPlugins,
  type: string,
  editor?: Editor
): CompiledNodeViewEntry<any> | undefined => {
  const map = getNodeViewFacetMap(plugins);
  if (!map) return undefined;
  return (
    map.get(type) ??
    (editor
      ? [...map.values()].findLast(
          (e) => pluginElementType(editor, e.type) === type
        )
      : undefined)
  );
};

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

function clearStaticFallbackNodes(c: HTMLElement): void {
  const host = c.parentElement;
  if (c.getAttribute('data-widget-static') === 'true') {
    for (const ch of [...c.childNodes]) {
      if (isReactOwnedDomNode(ch)) continue;
      if (host && ch.nodeType === 1) {
        const emb = (ch as HTMLElement).querySelector<HTMLElement>(
          '[data-widget-content="true"]'
        );
        if (emb?.closest('[data-widget-key]') === host) {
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
    clearAttrs(
      c,
      c.getAttribute('data-widget-static-ce') === 'true'
        ? ['data-widget-static', 'contenteditable', 'data-widget-static-ce']
        : ['data-widget-static']
    );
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
  const stack = [...hole.container.children].reverse();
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
    if (cached?.key === keyStr && hole.container.contains(cached.el)) {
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
  } else syncHostNodeKey(hostEl, keyStr);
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
  portal: HTMLElement | null,
  contentDOM: HTMLElement | null,
  mode: 'nodeView' | 'void',
  inline: boolean,
  readOnly: boolean,
  isVoid: boolean
): () => void {
  const hostEl =
    portal?.parentElement ??
    (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
    null;
  const prevHostDisp = hostEl?.style.display ?? '';
  const prevPortalDisp = portal?.style.display ?? '';
  let detachDrag: (() => void) | null = null;
  if (hostEl) {
    syncAttr(
      hostEl,
      'data-editor-void',
      mode !== 'nodeView' || isVoid ? 'true' : null
    );
    if (mode !== 'nodeView') {
      syncAttr(hostEl, 'contenteditable', inline || readOnly ? 'false' : null);
      if (inline) hostEl.style.display = 'inline';
    }
    const draggable = (mode === 'void' || isVoid) && !inline && !readOnly;
    syncAttr(hostEl, 'draggable', draggable ? 'true' : null);
    if (draggable) {
      const suspended: HTMLElement[] = [];
      const restore = () => {
        for (const el of suspended.splice(0)) {
          if (el.isConnected && el.getAttribute('draggable') === 'false') {
            el.setAttribute('draggable', 'true');
          }
        }
      };
      const onDown = (ev: PointerEvent) => {
        restore();
        const t =
          ev.target instanceof HTMLElement
            ? ev.target
            : ev.target instanceof Node
              ? ev.target.parentElement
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
          for (const ty of ['pointerup', 'pointercancel'] as const) {
            hostEl.ownerDocument.addEventListener(ty, restore, {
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
  if (mode !== 'nodeView' && portal && inline) portal.style.display = 'inline';
  if (mode === 'nodeView' && isVoid && !inline && contentDOM) {
    const hasEd = Boolean(
      portal?.querySelector(
        '[data-editor="true"],[contenteditable="true"],input,textarea'
      )
    );
    syncAttr(contentDOM, 'contenteditable', readOnly || hasEd ? 'false' : null);
  }
  return () => {
    detachDrag?.();
    if (mode !== 'nodeView' && inline) {
      if (hostEl) hostEl.style.display = prevHostDisp;
      if (portal) portal.style.display = prevPortalDisp;
    }
  };
}

function sanitizeStaticFragment(root: ParentNode): void {
  for (const ch of [...root.childNodes]) {
    if (ch.nodeType === 8) ch.remove();
    else if (ch.nodeType === 1) {
      const el = ch as HTMLElement;
      if (!SAFE_HTML_TAGS.has(el.tagName.toLowerCase())) {
        el.remove();
        continue;
      }
      const attrs: Record<string, string> = {};
      for (const a of [...el.attributes]) {
        attrs[a.name] = a.value;
        el.removeAttribute(a.name);
      }
      applyAttrs(el, { attrs });
      sanitizeStaticFragment(el);
    }
  }
}

function replaceStaticPortalHtml(portal: HTMLElement, html: string): void {
  for (const ch of [...portal.childNodes]) {
    if (!isReactOwnedDomNode(ch)) ch.remove();
  }
  const tpl = portal.ownerDocument.createElement('template');
  tpl.innerHTML = toTrustedHtml(html, portal.ownerDocument.defaultView);
  sanitizeStaticFragment(tpl.content);
  portal.append(tpl.content);
}

export function applyStaticFallback(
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
  const canEmbed = Boolean(!isVoid && contentDOM);
  const raw = renderStatic(
    node,
    canEmbed ? STATIC_SLOT_MARKER : isVoid ? '' : (contentDOM?.innerHTML ?? '')
  );
  if (!raw) return;
  portal.setAttribute('data-widget-static', 'true');
  replaceStaticPortalHtml(portal, raw);
  if (canEmbed && contentDOM) {
    const slotEls = [
      ...portal.querySelectorAll<HTMLElement>(
        '[data-static-content-slot="true"]'
      ),
    ];
    if (slotEls.length) {
      revealStaticHiddenContentDOM(contentDOM);
      const moveTarget =
        contentDOM.tagName === 'TBODY' &&
        contentDOM.parentElement?.tagName === 'TABLE' &&
        contentDOM.parentElement.parentElement === host
          ? contentDOM.parentElement
          : contentDOM;
      slotEls[0].replaceWith(moveTarget);
      for (let i = 1; i < slotEls.length; i += 1) {
        const frag = portal.ownerDocument.createDocumentFragment();
        for (const child of [...contentDOM.childNodes]) {
          frag.appendChild(child.cloneNode(true));
        }
        slotEls[i].replaceWith(frag);
      }
      linkWidgetContentDOM(contentDOM, host);
      syncContentDOMEditable(portal, contentDOM, readOnly);
      syncStaticPortalEditable(portal, contentDOM, readOnly);
      restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
      return;
    }
    const fb = renderStatic(node, contentDOM.innerHTML);
    if (fb) replaceStaticPortalHtml(portal, fb);
  }
  if (contentDOM) {
    if (contentDOM.getAttribute('data-widget-static-hidden') !== 'true') {
      syncAttrs(contentDOM, [
        ['data-widget-static-prev-display', contentDOM.style.display],
        ['data-widget-static-hidden', 'true'],
      ]);
    }
    contentDOM.hidden = true;
    contentDOM.style.display = 'none';
    syncStaticPortalEditable(portal, contentDOM, readOnly);
  }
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
    const merged = { ...(cls && { className: cls }), ...(style && { style }) };
    return nodeType && editor?.state?.schema?.isVoid(nodeType)
      ? createElement(
          EditorElement,
          {
            ...specAttrs,
            as: spec.tag,
            attributes,
            editor,
            element: el,
            nodeKey,
            path,
            ...merged,
          },
          children
        )
      : createElement(
          spec.tag,
          {
            ...specAttrs,
            ...attributes,
            ...merged,
            'data-editor-node': 'element',
            ...(nodeKey != null && { 'data-editor-node-key': String(nodeKey) }),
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
      'data-editor-node-key': nodeKey != null ? String(nodeKey) : undefined,
      style: { ...(!useBlock && { display: 'contents' }), ...attrStyle },
    },
    children
  );
};

/** Adapts a React node view component into a keyed widget portal host component. */
const subscribeEmptyInjects = (
  editor: Editor,
  dispatcher: PortalViewDispatcher | null,
  nodeKey: NodeKey,
  onTick: () => void
) => {
  const u1 = dispatcher
    ? dispatcher.subscribeKey(nodeKey, onTick)
    : editor.subscribe((c) => (c.selectionChanged || c.docChanged) && onTick());
  const u2 = dispatcher
    ? dispatcher.subscribeFocus(onTick)
    : subscribeEditorViewState(editor, onTick);
  const u3 = subscribeRootFocus(editor, onTick);
  return () => {
    u1();
    u2();
    u3();
  };
};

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
    const inherited = useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const placeholderConfig = useContext(PortalPlaceholderContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const dispatcher = useContext(PortalViewDispatcherContext);
    const { root } = inherited;
    const [access] = useState(() => {
      let obs = false;
      return [
        () => obs,
        () => {
          obs = true;
        },
      ] as const;
    });
    const isVoid = editor.state.schema.isVoid(node.type);
    const isInline = editor.state.schema.isInline(node.type);
    const trackPath =
      !voidOnly &&
      node.children.every(isTextNode) &&
      !isVoid &&
      node.type !== 'codeBlock';
    const path = useLiveNodePath(
      editor,
      dispatcher,
      node,
      nodeKey,
      root,
      undefined,
      trackPath ? access[0] : undefined
    );
    const focused = useSyncExternalStore(
      voidOnly
        ? (onChange) => {
            if (dispatcher) return dispatcher.subscribeFocus(onChange);
            const u1 = subscribeEditorViewState(editor, onChange);
            const u2 = editor.subscribe(onChange);
            return () => {
              u1();
              u2();
            };
          }
        : NOOP_UNSUB,
      () => (voidOnly ? Boolean(isEditorFocused(editor)) : false),
      RET_FALSE
    );
    const selected = useSyncExternalStore(
      voidOnly
        ? (onChange) =>
            dispatcher
              ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
              : editor.subscribe(onChange)
        : NOOP_UNSUB,
      () => {
        if (!voidOnly) return false;
        const sel = selectionGet(editor);
        return (
          sel?.kind !== 'grid' && Boolean(getPathSelectionKind(sel, path, root))
        );
      },
      RET_FALSE
    );
    const [preservedDOM, setPreservedDOM] = useState<HTMLElement | null>(
      contentDOM
    );
    if (!voidOnly && contentDOM && contentDOM !== preservedDOM) {
      setPreservedDOM(contentDOM);
    }
    const isTableWidget =
      !nativeTableHole &&
      node.type === 'table' &&
      contentDOM !== null &&
      Array.isArray(node.children) &&
      node.children.length > 0;
    const watchEmptyInjects = Boolean(
      facet(editor, injectFacet).length &&
      !isVoid &&
      !isInline &&
      node.children.length === 1 &&
      isTextNode(node.children[0]) &&
      !node.children[0].text.length
    );
    const [, bumpInjectTick] = useReducer((t: number) => t + 1, 0);
    useLayoutEffect(
      () =>
        !voidOnly && watchEmptyInjects
          ? subscribeEmptyInjects(editor, dispatcher, nodeKey, bumpInjectTick)
          : undefined,
      [dispatcher, editor, nodeKey, watchEmptyInjects]
    );
    useLayoutEffect(() => {
      if (!voidOnly && !isVoid && contentDOM) {
        invertWidgetChromeEditable(portalContainer, contentDOM, readOnly);
      }
      return syncWidgetVoidHostEffect(
        portalContainer,
        contentDOM,
        voidOnly ? 'void' : 'nodeView',
        isInline,
        readOnly,
        isVoid
      );
    }, [contentDOM, isInline, isVoid, portalContainer, readOnly]);
    const tableRef = useRef({ path, readOnly });
    useLayoutEffect(() => {
      tableRef.current = { path, readOnly };
    });
    useLayoutEffect(
      () =>
        inherited.tableView?.attachTableWidgetDetachEffect(
          editor,
          contentDOM,
          !voidOnly && isTableWidget,
          tableRef
        ),
      [contentDOM, editor, inherited.tableView, isTableWidget]
    );

    if (voidOnly) {
      const attributes: Record<string, unknown> = {
        contentEditable: false,
        ...(isInline
          ? { 'data-editor-inline': true }
          : {
              draggable: !readOnly,
              onPointerDownCapture: (ev: React.PointerEvent<HTMLElement>) => {
                if (readOnly || isInline) return;
                const { target } = ev;
                const pressInEd =
                  target instanceof HTMLElement &&
                  (isNativeTextControlElement(target) ||
                    target.isContentEditable);
                ev.currentTarget.style.setProperty(
                  '-webkit-user-drag',
                  pressInEd ? 'none' : ''
                );
              },
            }),
        'data-node-key': String(nodeKey),
        'data-node-type': node.type,
        suppressContentEditableWarning: true,
      };
      return wrapElementContext(
        node,
        nodeKey,
        path,
        root,
        jsx(TargetComponent, {
          attributes,
          editor,
          element: node,
          focused,
          get path() {
            return plateNodeKey(editor, path, root) === nodeKey
              ? path
              : (resolveNodePath(editor, node, nodeKey, root) ?? path);
          },
          selected,
          slots: {
            contentRoot: createContentRootSlot(
              editor,
              node,
              inherited,
              null,
              path,
              root
            ),
          },
        })
      );
    }

    const effectiveContentDOM = contentDOM ?? preservedDOM;
    const rawContentSlot =
      isVoid && isInline
        ? null
        : createElement(SlotContent, {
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
    readRenderAttrs(
      editor.state.plugins,
      node.type,
      { attributes: baseAttrs, editor, element: node, node, nodeKey, path },
      baseAttrs
    );
    mergeNodeAttrs(baseAttrs, attrs?.get(nodeKey));
    applyInjectNodeProps(editor, node, path, baseAttrs, readOnly);

    const applyWrappers = <E extends ReactElement | null>(
      wrappers: readonly NodeWrapperDescriptor[],
      prefix: string,
      slotsObj: Readonly<Record<string, unknown>>,
      inner: E
    ): E =>
      wrappers.reduceRight<ReactElement | null>(
        (out, descriptor, i) =>
          out
            ? createElement(
                NodeWrapperApplier,
                {
                  attributes: baseAttrs,
                  descriptor,
                  editor,
                  key: `${prefix}-${descriptor.pluginKey}-${i}`,
                  node,
                  nodeKey,
                  path,
                  root,
                  slots: slotsObj,
                },
                out
              )
            : out,
        inner
      ) as E;
    const makeContentRoot = (fb: ReactNode) =>
      createContentRootSlot(editor, node, inherited, fb, path, root);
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
      return isTableWidget && inherited.tableView
        ? inherited.tableView.renderTableRowsRange(
            editor,
            node,
            path,
            root,
            readOnly,
            contentDOM,
            inherited,
            from,
            to,
            nodeViewComps,
            (ed: Editor, type: string) =>
              findNodeViewComp(ed.state.plugins, type, ed)
          )
        : createElement(SlotSlice, {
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
            return createElement(SlotSlice, {
              childCount,
              ...(chKey !== null && { childKey: String(chKey) }),
              contentDOM,
              from: idx,
              key: `ch-${String(chKey ?? idx)}`,
              to: idx,
            });
          })
        : wrappedContentSlot;
    const renderEntry = getPluginRender(editor.state.plugins, node.type);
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
          access[1]();
          return plateNodeKey(editor, path, root) === nodeKey
            ? path
            : (resolveNodePath(editor, node, nodeKey, root) ?? path);
        },
        plugin: getPluginInstance(editor, node.type),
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
  };
  MountedNodeView.displayName = `NodeView(${TargetComponent.displayName ?? TargetComponent.name ?? 'Component'})`;
  ADAPTED_REGISTRY_WIDGETS.add(MountedNodeView);
  if (isCacheable) cache.set(TargetComponent as object, MountedNodeView);
  return MountedNodeView as ComponentType<WidgetComponentProps<T>>;
}

const DefaultPromotedWidget =
  /*#__PURE__*/
  mountNodeViewComponent(DefaultPromotedElement);

const isNodeViewWidgetElement = (
  editor: Editor,
  nodeEl: ElementNode,
  resolvedPath: Path
): boolean => {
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
        (!targetPlugins?.length ||
          targetPlugins.some(
            (t: any) =>
              t === nodeEl.type ||
              (isObj(t) &&
                ((t.node as { type?: unknown } | undefined)?.type ===
                  nodeEl.type ||
                  t.key === nodeEl.type))
          )) &&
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
};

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
  buildElementSpecFn:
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
          ? getPluginRender(editor.state.plugins, elNode.type)?.render
              ?.attributes
          : undefined;
      const sa = isObj(rawAttrs) ? toLeafSpecHint(rawAttrs) : undefined;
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
    },
  clearStatic: clearStaticFallbackNodes,
  createPortalViewDispatcher,
  detachHiddenTableWrapper,
  hasAnyNodeWrappers,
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
  mergeComponentsIntoWidgetMap(
    plugins: CompiledPlugins,
    schema: CompiledSchema,
    merged: Map<string, BoundWidgetConfig<any>>,
    components: Readonly<Record<string, ComponentType<any>>> | undefined
  ) {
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
  },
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
  subscribeWrappers: (
    editor: Editor,
    onCleanup: (fn: () => void) => void,
    flush: () => void
  ) => {
    const seen = new Set<string>();
    let busy = 0;
    const run = () => {
      if (busy) return;
      busy = 1;
      try {
        flush();
      } finally {
        busy = 0;
      }
    };
    for (const slot of ['wrapNode', 'wrapNodeChildren'] as const) {
      for (const { pluginKey: k } of collectNodeWrapperDescriptors(
        editor,
        slot
      )) {
        if (seen.has(k)) continue;
        seen.add(k);
        onCleanup(getPluginStore(editor, k).subscribe(run));
        onCleanup(getPluginViewStore(editor, k).subscribe(run));
      }
    }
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

const isHoleHydrated = (
  ctrl: NativeHydrationControllerLike | null,
  entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
  hole: WidgetHoleInfo
) => {
  const entry = entries.get(hole.node.type);
  if (!entry || entry.tier === 'eager' || entry.tier === 'dom') return true;
  return ctrl ? ctrl.isHydrated(hole) : false;
};

/** Facet collecting compiled node view entries contributed by plugins. */
export const nodeViewFacet: Facet<
  CompiledNodeViewEntry<any>,
  ReadonlyMap<string, CompiledNodeViewEntry<any>>
> =
  /*#__PURE__*/
  withViewFacetKind(
    /*#__PURE__*/
    defineFacet<
      CompiledNodeViewEntry<any>,
      ReadonlyMap<string, CompiledNodeViewEntry<any>>
    >(
      NODE_VIEW_FACET_NAME,
      (entries) => new Map(entries.map((e) => [e.type, e]))
    ),
    (entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>, ctx, editor) => {
      if (!entries.size) return;
      let resolved = entries;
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
        if (changed) resolved = next;
      }
      const compMap = new Map<string, ComponentType<any>>();
      for (const [t, e] of resolved) {
        if (e.component) compMap.set(t, e.component);
      }
      const hasTableParts = ['tr', 'td', 'th', 'table-row', 'table-cell'].some(
        (k) => compMap.has(k)
      );
      for (const [t, e] of resolved) {
        const cfg = editor?.state.plugins.getFacet(componentFacet).get(t);
        const cfgSpec = cfg ? componentDomSpec(cfg) : null;
        if (cfgSpec && editor) {
          ctx.dom[t] = (n, p) => cfgSpec({ editor, element: n, path: p });
          continue;
        }
        if (e.spec) ctx.dom[t] = e.spec;
        else if (e.component && editor) {
          const dyn = componentDomSpec(e.component);
          if (dyn) {
            ctx.dom[t] = (n, p) => dyn({ editor, element: n, path: p });
            continue;
          }
        }
        if (e.component) {
          ctx.widgets.set(t, {
            component:
              t === 'table'
                ? mountNodeViewComponent(
                    e.component,
                    false,
                    false,
                    compMap,
                    Boolean(e.spec && !hasTableParts)
                  )
                : (e.widgetComponent ?? mountNodeViewComponent(e.component)),
            eager: e.tier === 'eager' || !e.spec,
            ...(e.renderStatic && { renderStatic: e.renderStatic }),
          });
        }
      }
      ctx.applyStatic = applyStaticFallback;
      ctx.clearStatic = clearStaticFallbackNodes;
      ctx.features.push({
        mount: NOOP_MOUNT,
        mountOptions: {
          editableChrome: editableChromeAdapter,
        },
        name: 'nodeViewHost',
        optionsKey: 'default',
      });
      ctx.hooks = nativeWidgetHostHooks;
      ctx.registry ??= nativeNodeViewHost;
      ctx.hydration = {
        Sync: NativeHydrationSync,
        entries: resolved,
        isHoleHydrated,
      };
    }
  );

const isDevEnv = () => {
  try {
    return (
      typeof process === 'undefined' || process.env?.NODE_ENV !== 'production'
    );
  } catch {
    return true;
  }
};

/** Declares a unified Shell + DOMSlot Island (`BlockViewSpec`) or 3-tier native `NodeViewSpec` plugin. */
export function nodeView<TProps extends BlockProps = BlockProps>(
  view: BlockViewSpec<TProps>,
  options?: { readonly precedence?: Precedence }
): Plugin;
export function nodeView<T extends ElementNode = ElementNode>(
  view: NodeViewSpec<T>,
  options?: { readonly precedence?: Precedence }
): Plugin;
export function nodeView(
  view: BlockViewSpec<any> | NodeViewSpec<any>,
  options?: { readonly precedence?: Precedence }
): Plugin {
  if (isBlockViewSpec(view)) return blockViewPlugin(view, options);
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
    isDevEnv()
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
  const out: Plugin[] = [
    provide(
      nodeViewFacet,
      Object.freeze({
        ...(component && {
          component,
          widgetComponent: mountNodeViewComponent<any>(component),
        }),
        eager: tier === 'eager',
        ...(hydrate !== undefined && { hydrate }),
        ...(isDirty && { isDirty }),
        parkOffscreen: viewport?.parkOffscreen === true,
        ...(renderStatic && { renderStatic }),
        rootMargin: viewport?.rootMargin ?? '200px 0px',
        ...(spec && { spec }),
        tier,
        type,
      }),
      options
    ),
  ];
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

/** View feature binding ad-hoc React node view components, wrappers, and injects onto `nativeNodeViewHost`. */
export function nodeViews(options?: RegistryWidgetAdapterOptions): ViewFeature {
  registerFullPlateView();
  return {
    configure(ctx, editor) {
      ctx.registry ??= nativeNodeViewHost;
      if (ctx.portals.length || !hasReactMarks(editor.state.plugins)) return;
      const prev = ctx.leaf;
      ctx.leaf = buildNativeLeafSpecFn(editor, () => prev);
      ctx.portals.push(
        ({ editable, editor: ed, markHostStore, readOnly, root }) =>
          createElement(ReactMarkPortals, {
            editable,
            editor: ed,
            key: 'reg-marks',
            markHostStore,
            readOnly,
            root,
          })
      );
    },
    createHiddenBoundaryRegistry,
    mount: NOOP_MOUNT,
    mountOptions: {
      ...(options?.components && { components: options.components }),
      ...(options?.externalTextLabels && {
        externalTextLabels: options.externalTextLabels,
      }),
      editableChrome: editableChromeAdapter,
      interactions: attachViewInteractions,
    },
    name: 'nodeViews',
    optionsKey: 'default',
  };
}
