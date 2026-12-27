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
  type CompiledSchema,
  componentFacet,
  defineFacet,
  type Descendant,
  domElementSpecFacet,
  type DOMElementSpecHint,
  DOMHostPort,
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
  pathStartsWith,
  type Plugin,
  pluginElementType,
  type Precedence,
  provide,
  renderStaticFacet,
  selectionGet,
  subscribeEditorViewState,
} from '../core';
import { editOnly } from '../core/edit-only';
import { getPluginStore, getPluginViewStore } from '../core/plugin-stores';
import { getOrInit, isFunction, isObj, isString } from '../core/plugin-utils';
import { VOID_TAGS } from '../core/render-spec';
import { getTextBlockDirection } from '../core/text-direction';
import {
  ATTR_CE,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  elOf,
  getAttr,
  hasAttr,
  isTextDOM,
  isWidgetHost,
} from '../dom/dom-tree';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import {
  invertWidgetChromeEditable,
  isEditableFocusedElement,
  syncContentDOMEditable,
  syncWidgetContentReadOnly,
} from '../dom/editing-host';
import {
  createMinimalHoleTracker,
  extractWidgetParts,
  findWidgetChild,
} from '../dom/hole-tracker.internal';
import { ignoreEditableDomMutations } from '../dom/observer';
import { isIOSBrowser, keepsIOSWidgetContents } from '../dom/platform';
import {
  collectContentDOMChildren,
  collectOwnLeafTextNodes,
  createEmptyTextSpan,
  ensureMixedEmptyTextSpacers,
  findDescendantEl,
  isEditorChrome,
  safeRemoveNode,
  type SlicedContentDOM,
  wrapTrailingSoftBreak,
} from '../dom/reconciler';
import { isVirtualHideSuppressed } from '../dom/selection-writes';
import type {
  EditorDomElement,
  WidgetHoleHooks,
  WidgetHoleInfo,
  WidgetHoleTracker,
} from '../dom/types';
import { useEditor } from './context';
import { useLatestRef } from './dom-state';
import { EditorElement, type EditorElementProps } from './element';
import {
  CHROME_RUNTIME,
  defaultRenderPlaceholder,
  PlaceholderPortalWrapper,
} from './plate-view-chrome';
import { attachHostRuntime } from './plate-view-interactions';
import {
  ADAPTED_REGISTRY_WIDGETS,
  applyInjectNodeProps,
  clearAttrs,
  collectNodeWrapperDescriptors,
  componentDomSpec,
  ContentBoundaryOwnerContext,
  type ContentRootSlotOptions,
  createHiddenBoundaryRegistry,
  ElementContext,
  ElementProvider,
  EXPLICIT_CONTENT_BOUNDARY_DOMS,
  getDocumentSelection,
  getPathSelectionKind,
  hasAnyNodeWrappers,
  hasMatchingNodeWrapper,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  type HiddenBoundaryEntry,
  HiddenBoundaryRegistryContext,
  isBlockElementNode,
  isNativeTextControlElement,
  LazyExternalTextBridgeContext,
  linkWidgetContentDOM,
  matchesWrapperDesc,
  mergeNodeAttrs,
  MOUNTED_HANDLE_BY_EDITABLE,
  type NodeWrapperDescriptor,
  NOOP,
  PlateViewRenderersContext,
  type PlateViewRenderersContextValue,
  PortalContainerContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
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
  ViewAttributesContext,
  withViewFacetKind,
} from './plate-view-shared';
import { reactRenderFacet } from './react-facets';
import type { Editor } from './types';
import type { ViewFeature } from './view-features';
import {
  isReactOwnedDomNode,
  markReactOwnedDomNode,
  markReactOwnedSubtree,
  syncHostNodeKey,
} from './widget-host';
import {
  addNodeViewWidgetTypes,
  buildElementSpecFn,
  findNodeViewComp,
  getPluginRender,
  hasDynamicNodeViewPreds,
  hasRegistryComponent,
  isNodeViewWidgetElement,
} from './widget-map';
import {
  createPortalViewDispatcher,
  getPluginInstance,
  isSelectionInTargetRoot,
  useLiveNodePath,
} from './widget-subscriptions';
import type { WidgetComponentProps } from './widgets';

/** Readonly DOM attributes map passed to React node view components. */
export type ElementAttributes = Readonly<Record<string, unknown>>;
/** Hydration timing mode for a React node view component (eager portals only). */
export type NodeViewHydrateMode = 'eager';
/** Resolved rendering tier for a compiled node view entry. */
export type ResolvedNodeViewTier = 'dom' | 'eager';

/** Props passed to a React node view component mounted by `nodeView()` or `nodeViews()`. */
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

/** Viewport margin and parking options for a React node view entry. */
export interface NodeViewViewportOptions {
  readonly parkOffscreen?: boolean;
  readonly rootMargin?: string;
}

type NodeViewComponent<T extends ElementNode = ElementNode> =
  | ComponentType<NodeViewProps<T>>
  | ComponentType<
      Omit<NodeViewProps<T>, 'children'> & { readonly children?: ReactNode }
    >;

/** Declaration accepted by `nodeView()` for an eager React portal or DOM element spec. */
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

/** Normalized node view registration stored in `nodeViewFacet`. */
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

type LogicalEl = HTMLElement & { __edLogicalParent?: HTMLElement | null };
type SlicedEntry = {
  childKey?: string;
  from: number;
  host: HTMLElement;
  logicalParent?: HTMLElement | null;
  stripNodeKey?: boolean;
  to: number;
};
type SlicedState = {
  ordered: HTMLElement[];
  reslice: () => void;
  restore: () => void;
  slices: Set<SlicedEntry>;
};

const EMPTY_PATH: Path = Object.freeze([]);
const NOOP_SUB = () => NOOP;
const RET_FALSE = () => false;
const SLOT_ATTR = 'data-editor-slot';
const MEDIA_HOSTS = new Set(
  'audio file image img mediaEmbed media_embed video'.split(' ')
);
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

const HIDDEN_RESTORE = new WeakMap<
  HTMLElement,
  {
    readonly nextSibling: ChildNode | null;
    readonly parent: ParentNode;
    readonly target?: HTMLElement;
  }
>();
const PRIMARY_PORTAL_ELS = new WeakMap<
  HTMLElement,
  { readonly el: Element; readonly key: string }
>();
const NODE_VIEW_CACHES = [
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
] as const;

const isHiddenTbl = (el: HTMLElement) =>
  el.tagName === 'TABLE' &&
  !el.hasAttribute('data-editor-node') &&
  (el.style.display === 'none' || el.style.display === 'contents');
const setElDisplay = (el: HTMLElement, v: string) => {
  el.style.display = v;
};

const reinsert = (p: ParentNode, t: Node, n: ChildNode | null) =>
  ignoreEditableDomMutations(p, () => {
    if (n?.parentNode === p && 'before' in n) n.before(t);
    else p.appendChild(t);
  });

const recordRestore = (
  contentDOM: HTMLElement,
  parent: ParentNode,
  target: HTMLElement
) => {
  if (!HIDDEN_RESTORE.has(contentDOM)) {
    HIDDEN_RESTORE.set(contentDOM, {
      nextSibling: target.nextSibling,
      parent,
      target,
    });
  }
};

export function detachHiddenTableWrapper(contentDOM: HTMLElement): void {
  const p = contentDOM.parentElement;
  if (contentDOM.tagName !== 'TBODY' || !p?.parentElement || !isHiddenTbl(p)) {
    return;
  }
  recordRestore(contentDOM, p.parentElement, p);
  ignoreEditableDomMutations(p.parentElement, () => p.remove());
}

/** Detaches a hidden widget content DOM while retained and restores it on release. */
export function retainHiddenContentDOMDetach(
  contentDOM: HTMLElement
): () => void {
  HIDDEN_BOUNDARY_DETACH_COUNTS.set(
    contentDOM,
    (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 0) + 1
  );
  EXPLICIT_CONTENT_BOUNDARY_DOMS.add(contentDOM);
  const rawParent = contentDOM.parentNode;
  const prev = HIDDEN_RESTORE.get(contentDOM);
  if (
    rawParent &&
    !(prev?.target && prev.target === rawParent && !prev.target.parentNode)
  ) {
    const tbl =
      rawParent instanceof HTMLElement && isHiddenTbl(rawParent)
        ? rawParent
        : null;
    const target = tbl ?? contentDOM;
    const host = tbl
      ? tbl.parentElement
      : rawParent instanceof HTMLElement && hasAttr(rawParent, ATTR_WIDGET_KEY)
        ? rawParent
        : null;
    if (host) recordRestore(contentDOM, host, target);
    ignoreEditableDomMutations(host ?? rawParent, () => target.remove());
  }
  return () => {
    const rem = (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 1) - 1;
    if (rem > 0) {
      HIDDEN_BOUNDARY_DETACH_COUNTS.set(contentDOM, rem);
      return;
    }
    HIDDEN_BOUNDARY_DETACH_COUNTS.delete(contentDOM);
    EXPLICIT_CONTENT_BOUNDARY_DOMS.delete(contentDOM);
    const info = HIDDEN_RESTORE.get(contentDOM);
    HIDDEN_RESTORE.delete(contentDOM);
    const restore = info?.target ?? contentDOM;
    if (
      !restore.parentNode &&
      !(contentDOM as SlicedContentDOM).__edSliceState?.slices.size &&
      info?.parent instanceof HTMLElement &&
      info.parent.isConnected
    ) {
      reinsert(info.parent, restore, info.nextSibling);
    }
  };
}

export const getTableChildContainer = (
  el: HTMLElement | null
): HTMLElement | null =>
  !el
    ? null
    : ((el as EditorDomElement).__edWidgetContent ??
      findWidgetChild(el, ATTR_WIDGET_CONTENT) ??
      el.querySelector<HTMLElement>(
        `:scope > table > tbody[${ATTR_WIDGET_CONTENT}="true"]`
      ) ??
      el);

export interface SlotContentProps {
  readonly contentDOM: HTMLElement | null;
  readonly nodeType?: string;
  readonly path?: Path;
  readonly readOnly?: boolean;
  readonly root?: string;
}

export function SlotContent({
  contentDOM,
  nodeType,
  path,
  readOnly: roProp,
  root: rootProp,
}: SlotContentProps): ReactElement | null {
  const hostRef = useRef<HTMLElement | null>(null);
  const portalRo = useContext(PortalReadOnlyContext);
  const readOnly = roProp ?? portalRo;
  const editor = useEditor();
  const elCtx = useContext(ElementContext);
  const stRef = useRef({
    path: path ?? elCtx?.path,
    readOnly,
    root: rootProp ?? elCtx?.root,
  });
  const isCode = nodeType === 'codeBlock' || nodeType === 'code_block';

  useLayoutEffect(() => {
    stRef.current = {
      path: path ?? elCtx?.path,
      readOnly,
      root: rootProp ?? elCtx?.root,
    };
    if (contentDOM) {
      syncContentDOMEditable(
        hostRef.current?.closest<HTMLElement>('[data-widget-portal="true"]') ??
          hostRef.current,
        contentDOM,
        readOnly
      );
    }
  });
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !contentDOM) return undefined;
    markReactOwnedDomNode(host);
    markReactOwnedSubtree(
      host.closest<HTMLElement>('[data-widget-portal="true"]')
    );
    const prevParent = contentDOM.parentNode;
    const prevNext = contentDOM.nextSibling;
    const wHost =
      getAttr(contentDOM, ATTR_WIDGET_CONTENT) === 'true'
        ? ((contentDOM as LogicalEl).__edLogicalParent ??
          contentDOM.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`) ??
          host.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`))
        : null;
    const restoreParent =
      prevParent && prevParent !== host ? prevParent : wHost;
    const editable = host.isConnected
      ? host.closest<HTMLElement>('[data-editor="true"]')
      : null;
    const wasFocused = isEditableFocusedElement(editable);
    const saved =
      host.isConnected && prevParent !== host
        ? snapshotDOMSelectionInSubtree(contentDOM)
        : null;
    if (
      restoreParent instanceof HTMLElement &&
      hasAttr(restoreParent, ATTR_WIDGET_KEY)
    ) {
      linkWidgetContentDOM(contentDOM, restoreParent);
    }
    if (prevParent !== host) {
      ignoreEditableDomMutations(editable ?? host, () =>
        host.appendChild(contentDOM)
      );
    }
    revealStaticHiddenContentDOM(contentDOM, true);
    const prevDisp = contentDOM.style.display;
    const changedDisp =
      (isCode || host.parentElement?.tagName === 'CODE') &&
      prevDisp === 'contents';
    if (changedDisp) setElDisplay(contentDOM, 'inline');
    syncContentDOMEditable(
      host.closest<HTMLElement>('[data-widget-portal="true"]') ?? host,
      contentDOM,
      stRef.current.readOnly
    );
    const restored =
      host.isConnected &&
      restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, saved);
    if (
      host.isConnected &&
      editable &&
      !stRef.current.readOnly &&
      (wasFocused || isEditableFocusedElement(editable))
    ) {
      const sel = selectionGet(editor);
      const { path: wp, root: curRoot } = stRef.current;
      if (
        sel?.kind === 'text' &&
        wp &&
        isSelectionInTargetRoot(sel, curRoot) &&
        (pathStartsWith(sel.anchor.path, wp) ||
          pathStartsWith(sel.focus.path, wp))
      ) {
        const ds = getDocumentSelection(contentDOM.ownerDocument);
        const ok = Boolean(
          ds?.rangeCount &&
          ds.anchorNode &&
          ds.focusNode &&
          (!pathStartsWith(sel.anchor.path, wp) ||
            contentDOM.contains(ds.anchorNode)) &&
          (!pathStartsWith(sel.focus.path, wp) ||
            contentDOM.contains(ds.focusNode))
        );
        const same = Boolean(
          saved &&
          ok &&
          ds?.anchorNode === saved.anchorNode &&
          ds.anchorOffset === saved.anchorOffset &&
          ds.focusNode === saved.focusNode &&
          ds.focusOffset === saved.focusOffset
        );
        if (!same && (prevParent !== host || restored || changedDisp || !ok)) {
          const dh = editor.getPort(DOMHostPort);
          if (dh?.editable() === editable) dh.focus({ preventScroll: true });
          if (editable.isConnected && !isVirtualHideSuppressed(editable)) {
            (
              MOUNTED_HANDLE_BY_EDITABLE.get(editable)?.syncSelectionToDOM ??
              getMountedViewsForEditor(editor).find(
                (v) => v.editable === editable
              )?.syncSelectionToDOM
            )?.(undefined, true);
          }
        }
      }
    }
    return () => {
      if (changedDisp) setElDisplay(contentDOM, prevDisp);
      if (
        contentDOM.parentNode === host &&
        restoreParent &&
        restoreParent !== host
      ) {
        const snap = snapshotDOMSelectionInSubtree(contentDOM);
        const rec = contentDOM as LogicalEl;
        if (rec.__edLogicalParent === restoreParent) {
          rec.__edLogicalParent = null;
        }
        reinsert(restoreParent, contentDOM, prevNext);
        if (restoreParent.isConnected) {
          restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, snap);
        }
      }
    };
  }, [contentDOM, editor, isCode]);

  if (!contentDOM) return null;
  const isTbody = contentDOM.tagName === 'TBODY';
  const useBlock =
    !isTbody &&
    !(nodeType !== undefined && editor.state.schema.isInline(nodeType)) &&
    !keepsIOSWidgetContents(nodeType, 'content') &&
    isIOSBrowser(contentDOM.ownerDocument);
  const style = isTbody
    ? { display: 'contents' }
    : isCode || (nodeType !== undefined && MEDIA_HOSTS.has(nodeType))
      ? undefined
      : { display: useBlock ? 'block' : 'contents' };
  const Tag = isTbody
    ? 'table'
    : nodeType === 'ul' || nodeType === 'ol'
      ? 'li'
      : 'span';
  return (
    <Tag
      contentEditable={readOnly ? 'false' : undefined}
      data-editor-content-host="true"
      ref={hostRef as any}
      style={style}
      suppressContentEditableWarning
    />
  );
}

interface SlotBoundaryProps {
  readonly boundaryId?: string;
  readonly children?: ReactNode;
  readonly copyPolicy?: 'exclude' | 'model' | (string & {});
  readonly mounted?: boolean;
  readonly onMaterialize?: HiddenBoundaryEntry['onMaterialize'];
  readonly renderPlaceholder?: () => ReactNode;
  readonly scope?: {
    readonly from?: number;
    readonly to?: number;
    readonly type?: 'children' | 'self';
  };
  readonly selectionPolicy?: 'materialize' | 'model' | 'skip' | (string & {});
}

function SlotBoundary(props: SlotBoundaryProps): ReactElement | null {
  'use no memo';
  const registry = useContext(HiddenBoundaryRegistryContext);
  const owner = useContext(ContentBoundaryOwnerContext);
  const onMatRef = useLatestRef(props.onMaterialize);
  const hidden = props.mounted === false;
  const hiddenDom = hidden ? (owner?.contentDOM ?? null) : null;
  useLayoutEffect(
    () => (hiddenDom ? retainHiddenContentDOMDetach(hiddenDom) : undefined),
    [hiddenDom]
  );
  const ownerPath = owner?.ownerPath ?? EMPTY_PATH;
  const isChild = (props.scope?.type ?? 'self') === 'children';
  const maxIdx = Math.max(0, (owner?.childCount ?? 0) - 1);
  const fromIdx = isChild ? Math.max(0, props.scope?.from ?? 0) : undefined;
  const toIdx = isChild
    ? Math.max(
        fromIdx ?? 0,
        Math.min(maxIdx, props.scope?.to ?? props.scope?.from ?? maxIdx)
      )
    : undefined;
  const id =
    props.boundaryId ??
    `boundary:${ownerPath.join('.')}:${isChild ? `${fromIdx}-${toIdx}` : 'self'}`;
  const copyPolicy = props.copyPolicy === 'exclude' ? 'exclude' : 'model';
  const selectionPolicy: 'materialize' | 'model' | 'skip' =
    props.selectionPolicy === 'materialize'
      ? 'materialize'
      : props.selectionPolicy === 'model'
        ? 'model'
        : 'skip';
  useLayoutEffect(
    () =>
      hidden && registry
        ? registry.register(
            `${id}:${ownerPath.join(',')}:${fromIdx ?? ''}:${toIdx ?? ''}`,
            {
              boundaryId: id,
              copyPolicy,
              fromPath:
                fromIdx === undefined ? ownerPath : [...ownerPath, fromIdx],
              onMaterialize: (p) => onMatRef.current?.(p),
              ownerPath,
              selectionPolicy,
              toPath: toIdx === undefined ? ownerPath : [...ownerPath, toIdx],
            }
          )
        : undefined,
    [
      copyPolicy,
      fromIdx,
      hidden,
      id,
      onMatRef,
      ownerPath,
      registry,
      selectionPolicy,
      toIdx,
    ]
  );
  if (!hidden) {
    if (props.children !== undefined) {
      return createElement(Fragment, null, props.children);
    }
    return isChild
      ? createElement(
          Fragment,
          null,
          owner?.renderChildrenRange({
            from: props.scope?.from,
            to: props.scope?.to,
          }) ?? null
        )
      : ((owner?.wrappedContentSlot as ReactElement | null | undefined) ??
          null);
  }
  const slots =
    isChild && fromIdx !== undefined && toIdx !== undefined
      ? Math.max(0, toIdx - fromIdx + 1)
      : 0;
  const cp =
    props.copyPolicy === 'exclude' || props.copyPolicy === 'model'
      ? props.copyPolicy
      : undefined;
  return createElement(
    'span',
    {
      contentEditable: false,
      'data-editor-dom-coverage-boundary': id,
      ...(cp && { 'data-editor-dom-coverage-copy-policy': cp }),
      'data-editor-dom-coverage-edge': isChild ? 'anchor' : 'owner',
      suppressContentEditableWarning: true,
    },
    ...Array.from({ length: slots }, (_, i) =>
      createElement('span', {
        'data-editor-hidden-slot': 'true',
        key: `hs-${(fromIdx ?? 0) + i}`,
        style: { display: 'none' },
      })
    ),
    isFunction(props.renderPlaceholder) ? props.renderPlaceholder() : null
  );
}

const isSlicePh = (ch: Element) =>
  getAttr(ch, 'data-foreign-surface') === 'sliced-slot';
const isSliceable = (ch: Element, withW: boolean) =>
  !isSlicePh(ch) &&
  (getAttr(ch, ATTR_NODE) === 'element' ||
    (withW && getAttr(ch, 'data-editor-widget') === 'element') ||
    hasAttr(ch, ATTR_WIDGET_KEY));

function ensureSlicedState(contentDOM: HTMLElement): SlicedState {
  const host = contentDOM as HTMLElement & { __edSliceState?: SlicedState };
  if (host.__edSliceState) return host.__edSliceState;
  const slices = new Set<SlicedEntry>();
  const initDisp = contentDOM.style.display;
  const phs = new WeakMap<HTMLElement, HTMLSpanElement>();
  const getPh = (ch: HTMLElement) =>
    getOrInit(phs, ch, () => {
      const s = contentDOM.ownerDocument.createElement('span');
      syncAttrs(s, [
        [ATTR_NODE, 'element'],
        ['data-foreign-surface', 'sliced-slot'],
      ]);
      s.style.display = 'none';
      return s;
    });
  const syncOrder = (expected: readonly HTMLElement[]) => {
    if (
      contentDOM.children.length === expected.length &&
      expected.every((el, i) => contentDOM.children[i] === el)
    ) {
      return;
    }
    ignoreEditableDomMutations(contentDOM, () => {
      for (const ch of [...contentDOM.children]) {
        if (isSlicePh(ch) && !expected.includes(ch as HTMLElement)) ch.remove();
      }
      for (const ch of expected) {
        if (ch !== contentDOM && !ch.contains(contentDOM)) {
          contentDOM.appendChild(ch);
        }
      }
    });
  };
  const keepSel = (fn: () => void) => {
    const sv = snapshotDOMSelectionInSubtree(contentDOM, state.ordered);
    fn();
    restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, sv);
  };
  const state: SlicedState = {
    ordered: [...contentDOM.children].filter(
      (ch): ch is HTMLElement =>
        ch instanceof HTMLElement && isSliceable(ch, false)
    ),
    reslice: () =>
      keepSel(() => {
        if (slices.size) {
          const p = contentDOM.parentNode;
          const isW = p instanceof HTMLElement && hasAttr(p, ATTR_WIDGET_KEY);
          if (p && (isW || hasAttr(contentDOM, ATTR_WIDGET_CONTENT))) {
            if (isW) recordRestore(contentDOM, p, contentDOM);
            else if (!HIDDEN_RESTORE.has(contentDOM)) {
              HIDDEN_RESTORE.set(contentDOM, {
                nextSibling: contentDOM.nextSibling,
                parent: p,
              });
            }
            ignoreEditableDomMutations(p, () => contentDOM.remove());
          }
          contentDOM.style.display = 'none';
        } else contentDOM.style.display = initDisp;
        const claimed = new Set<HTMLElement>();
        for (const s of slices) {
          const a = Math.max(0, s.from);
          const b = Math.min(state.ordered.length - 1, s.to);
          const match =
            s.childKey !== undefined && a === b
              ? state.ordered.find(
                  (c) =>
                    getAttr(c, ATTR_WIDGET_KEY) === s.childKey ||
                    getAttr(c, ATTR_NODE_KEY) === s.childKey ||
                    String((c as EditorDomElement).__edKey) === s.childKey
                )
              : undefined;
          const desired = match ? [match] : state.ordered.slice(a, b + 1);
          for (const c of desired) {
            claimed.add(c);
            if (s.logicalParent) {
              (c as LogicalEl).__edLogicalParent = s.logicalParent;
            }
            if (s.stripNodeKey) clearAttrs(c, [ATTR_NODE_KEY, 'data-node-key']);
          }
          let i = 0;
          let ok = true;
          for (const ch of s.host.children as Iterable<HTMLElement>) {
            if (desired[i] === ch) i += 1;
            else if (claimed.has(ch)) {
              ok = false;
              break;
            }
          }
          if (!ok || i !== desired.length) {
            ignoreEditableDomMutations(s.host, () => {
              for (const c of desired) {
                if (c !== s.host && !c.contains(s.host)) s.host.appendChild(c);
              }
            });
          }
        }
        syncOrder(
          state.ordered.flatMap((c) =>
            claimed.has(c) ? (slices.size ? [getPh(c)] : []) : [c]
          )
        );
      }),
    restore: () =>
      keepSel(() => {
        state.ordered = state.ordered.filter((c) => isSliceable(c, true));
        syncOrder(state.ordered);
      }),
    slices,
  };
  return (host.__edSliceState = state);
}

export function SlotSlice({
  childCount,
  childKey,
  contentDOM,
  direct,
  from = 0,
  logicalParent,
  stripNodeKey,
  to = Number.MAX_SAFE_INTEGER,
}: Readonly<{
  childCount: number;
  childKey?: string;
  contentDOM: HTMLElement | null;
  direct?: boolean;
  from?: number;
  logicalParent?: HTMLElement | null;
  stripNodeKey?: boolean;
  to?: number;
}>): ReactElement | null {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const entryRef = useRef<{
    contentDOM: HTMLElement;
    entry: SlicedEntry;
    state: SlicedState;
  } | null>(null);
  useLayoutEffect(() => {
    const host = direct
      ? (hostRef.current?.parentElement ?? null)
      : hostRef.current;
    if (!host || !contentDOM) return undefined;
    const state = ensureSlicedState(contentDOM);
    const entry: SlicedEntry = {
      childKey,
      from,
      host,
      logicalParent,
      stripNodeKey,
      to,
    };
    state.slices.add(entry);
    detachHiddenTableWrapper(contentDOM);
    entryRef.current = { contentDOM, entry, state };
    return () => {
      if (entryRef.current?.entry === entry) entryRef.current = null;
      state.slices.delete(entry);
      state.reslice();
      if (
        !state.slices.size &&
        !HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM)
      ) {
        const info = HIDDEN_RESTORE.get(contentDOM);
        if (
          info?.target &&
          !info.target.parentNode &&
          info.parent.isConnected
        ) {
          HIDDEN_RESTORE.delete(contentDOM);
          reinsert(info.parent, info.target, info.nextSibling);
        }
      }
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Register once per contentDOM; range updates sync below.
  }, [contentDOM]);
  useLayoutEffect(() => {
    const active = entryRef.current;
    if (!active || active.contentDOM !== contentDOM || !contentDOM) return;
    const { entry, state } = active;
    if (state.ordered.length !== childCount) {
      const seen = new Set(state.ordered);
      for (const ch of contentDOM.children as Iterable<HTMLElement>) {
        if (isSliceable(ch, true) && !seen.has(ch)) {
          state.ordered.push(ch);
          seen.add(ch);
        }
      }
    }
    const expanded = from < entry.from || to > entry.to;
    Object.assign(entry, { childKey, from, logicalParent, stripNodeKey, to });
    state.reslice();
    if (expanded) {
      const ed = entry.host.closest<HTMLElement>('[data-editor="true"]');
      if (ed && isEditableFocusedElement(ed)) {
        MOUNTED_HANDLE_BY_EDITABLE.get(ed)?.syncSelectionToDOM?.();
      }
    }
  }, [childCount, childKey, contentDOM, from, logicalParent, stripNodeKey, to]);
  return contentDOM
    ? createElement('span', {
        'data-editor-content-slice': 'true',
        ref: hostRef,
        style: { display: direct ? 'none' : 'contents' },
      })
    : null;
}

const findReparented = (parent: HTMLElement, owner?: HTMLElement) => {
  const ok = owner && getAttr(owner, ATTR_WIDGET_KEY);
  return findDescendantEl(
    parent,
    (s) =>
      isWidgetHost(s) ||
      hasAttr(s, 'data-editor-root') ||
      getAttr(s, 'data-editor') === 'true',
    (s) => {
      if (getAttr(s, ATTR_WIDGET_CONTENT) !== 'true') return false;
      const lp = (s as LogicalEl).__edLogicalParent;
      return (
        !owner ||
        !lp ||
        lp === owner ||
        (Boolean(ok) && getAttr(lp, ATTR_WIDGET_KEY) === ok)
      );
    }
  );
};

function extractContainers(w: EditorDomElement) {
  const parts = extractWidgetParts(w);
  let { contentDOM } = parts;
  const { portalEl } = parts;
  if (!contentDOM) {
    const t = w.__edWidgetContent;
    let conn = false;
    for (
      let c: HTMLElement | null | undefined = w, d = 0;
      c && d < 64 && !conn;
      d += 1
    ) {
      conn = c.isConnected;
      c = c.parentElement ?? (c as LogicalEl).__edLogicalParent;
    }
    if (
      t &&
      (w.contains(t) ||
        ((t as LogicalEl).__edLogicalParent === w &&
          (t.isConnected ||
            (conn &&
              (Boolean((t as SlicedContentDOM).__edSliceState) ||
                (hasAttr(t, ATTR_WIDGET_CONTENT) &&
                  !hasAttr(w, 'data-editor-void')))))))
    ) {
      contentDOM = t;
    } else if (portalEl !== w) contentDOM = findReparented(portalEl, w);
  }
  if (contentDOM) {
    w.__edWidgetContent = contentDOM;
    (contentDOM as LogicalEl).__edLogicalParent = w;
  }
  return { contentDOM, portalEl };
}

function ensureVoidSpacer(
  isInline: boolean,
  readOnly: boolean,
  w: HTMLElement,
  portal: HTMLElement,
  existing: HTMLElement | null,
  node: ElementNode,
  resolveKey: (n: Descendant) => NodeKey
): HTMLElement | null {
  const doc = w.ownerDocument;
  if (isInline) syncAttr(w, ATTR_CE, 'false');
  if (portal !== w) {
    syncAttr(portal, ATTR_CE, 'false');
    if (!isInline) {
      if (portal.style.display === 'contents') portal.style.display = '';
      if (!readOnly && getAttr(w, ATTR_CE) === 'false') {
        w.removeAttribute(ATTR_CE);
      }
    }
  }
  const el = existing ?? doc.createElement(isInline ? 'span' : 'div');
  if (!existing) {
    el.setAttribute(ATTR_WIDGET_CONTENT, 'true');
    w.appendChild(el);
  }
  el.style.cssText = `${isInline ? 'display:inline' : 'display:block;height:0px;overflow:hidden;line-height:0;font-size:0;caret-color:transparent'};color:transparent;outline:none;pointer-events:none`;
  syncAttrs(el, [
    [ATTR_CE, isInline || readOnly ? 'false' : null],
    ['data-editor-spacer', isInline ? null : 'true'],
    ['aria-hidden', null],
  ]);
  let host = el.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (host && (host.textContent !== '\uFEFF' || host.childNodes.length !== 1)) {
    host.remove();
    host = null;
  }
  for (const ch of [...el.childNodes]) {
    if (
      ch !== host &&
      !(ch.nodeType === 1 && hasAttr(ch as Element, SLOT_ATTR))
    ) {
      safeRemoveNode(ch);
    }
  }
  if (!host) el.prepend((host = createEmptyTextSpan(doc, { text: '' })));
  if (!isInline && !el.lastElementChild?.hasAttribute(SLOT_ATTR)) {
    const end = doc.createElement('span');
    syncAttrs(end, [
      [SLOT_ATTR, 'end'],
      ['aria-hidden', 'true'],
      [ATTR_CE, 'false'],
    ]);
    end.style.cssText =
      'display:inline-block;position:absolute;width:0;height:0;pointer-events:none';
    el.append(end);
  }
  const leaf = node.children[0];
  if (node.children.length === 1 && isTextNode(leaf)) {
    syncAttr(host, ATTR_NODE_KEY, String(resolveKey(leaf)));
  }
  const zw = host.querySelector<HTMLElement>('[data-editor-zero-width]');
  if (zw) {
    zw.style.caretColor = 'transparent';
    if (zw.style.userSelect !== 'text') {
      zw.style.userSelect = 'text';
      zw.style.setProperty('-webkit-user-select', 'text');
    }
  }
  return isInline ? null : el;
}

const stripHostChildren = (w: HTMLElement, p: HTMLElement) => {
  if (p === w) return;
  for (const ch of [...w.childNodes]) {
    const el = ch.nodeType === 1 ? (ch as HTMLElement) : null;
    if (
      el &&
      (el === p ||
        getAttr(el, ATTR_WIDGET_CONTENT) === 'true' ||
        isEditorChrome(el) ||
        (el.tagName === 'TABLE' &&
          Boolean(findWidgetChild(el, ATTR_WIDGET_CONTENT))))
    ) {
      continue;
    }
    safeRemoveNode(ch);
  }
};

const stripPortalText = (p: HTMLElement, c: HTMLElement | null) => {
  if (!c || !p.contains(c)) return;
  for (let cur = c === p ? p : c.parentElement; cur; cur = cur.parentElement) {
    const host =
      cur !== p && getAttr(cur, 'data-editor-content-host') === 'true';
    for (const ch of [...cur.childNodes]) {
      if (
        ch !== c &&
        (host || isTextDOM(ch)) &&
        !isReactOwnedDomNode(ch) &&
        !(ch.nodeType === 1 && isEditorChrome(ch as Element))
      ) {
        safeRemoveNode(ch);
      }
    }
    if (cur === p) break;
  }
};

const nativeWidgetHostHooks: Partial<WidgetHoleHooks> = {
  adoptElement({ el, node, resolveKey, widget }) {
    if (
      widget &&
      el.__edKey != null &&
      extractContainers(el).portalEl.querySelector(
        `[${ATTR_NODE_KEY}="${String(el.__edKey)}"]:not([data-editor-node="text"])`
      )
    ) {
      clearAttrs(el, [ATTR_NODE_KEY, ATTR_NODE, 'data-node-key']);
    }
    const last = node.children.findLast((k) => !isTextNode(k) || k.text);
    if (last && isTextNode(last) && last.text.endsWith('\n')) {
      const tn = collectOwnLeafTextNodes(el).at(-1);
      if (tn) {
        if (tn.data === last.text) tn.appendData('\n');
        wrapTrailingSoftBreak(tn, last.text);
      }
    }
    if (
      node.children.some(isElementNode) &&
      node.children.some((k) => isTextNode(k) && !k.text)
    ) {
      ensureMixedEmptyTextSpacers(el, node, resolveKey, isReactOwnedDomNode);
    }
  },
  createHoleTracker: ({
    getSchema,
    hooks,
    isReadOnly,
  }: {
    getSchema: () => CompiledSchema | undefined;
    hooks: WidgetHoleHooks;
    isReadOnly: () => boolean;
  }): WidgetHoleTracker =>
    createMinimalHoleTracker(
      hooks,
      (el) =>
        (el as SlicedContentDOM).__edSliceState
          ? collectContentDOMChildren(el)
          : el.children,
      {
        extract: extractContainers,
        resolve: (el, matched, key, prev, cache, resolveKey) => {
          const { contentDOM: raw, portalEl } = extractContainers(el);
          stripHostChildren(el, portalEl);
          const cached =
            cache.get(key) ??
            (prev && prev.container !== portalEl && !el.contains(prev.container)
              ? prev.container
              : undefined);
          const swap = cached && cached !== portalEl;
          const rep = swap ? findReparented(cached, el) : null;
          let contentDOM = raw ?? rep;
          const ro = isReadOnly();
          if (hasAttr(el, 'data-editor-void')) {
            contentDOM =
              hooks.ensureVoidSpacer?.(
                getSchema()?.isInline(matched.type) ?? false,
                ro,
                el,
                portalEl,
                contentDOM,
                matched,
                resolveKey
              ) ?? contentDOM;
          } else if (contentDOM) {
            if (ro) syncAttr(contentDOM, ATTR_CE, 'false');
            else if (
              getAttr(contentDOM, ATTR_CE) === 'false' ||
              hasAttr(contentDOM, 'data-editor-spacer')
            ) {
              contentDOM.removeAttribute(ATTR_CE);
            }
            if (contentDOM === rep) {
              (contentDOM as LogicalEl).__edLogicalParent = el;
              el.__edWidgetContent = contentDOM;
            }
          }
          let container = portalEl;
          if (swap) {
            if (contentDOM && rep && rep !== contentDOM) {
              rep.replaceWith(contentDOM);
            }
            portalEl.replaceWith(cached);
            container = cached;
          }
          if (container !== el) {
            hooks.stripPortalText?.(container, contentDOM);
            (container as LogicalEl).__edLogicalParent = el;
          }
          return {
            container,
            contentDOM,
            recurse:
              contentDOM && matched.children.some(isElementNode)
                ? contentDOM
                : null,
          };
        },
      }
    ),
  ensureVoidSpacer,
  openSliceCursor(target, detach) {
    const slices = (target as SlicedContentDOM).__edSliceState;
    if (!slices) return undefined;
    const order: HTMLElement[] = [];
    const prev = new Map(
      slices.ordered.map((it: EditorDomElement) => [it.__edKey, it])
    );
    return {
      finish() {
        for (const old of prev.values()) detach(old);
        slices.ordered = order;
        slices.reslice();
      },
      place(child: Node) {
        order.push(child as HTMLElement);
        prev.delete((child as EditorDomElement).__edKey);
      },
      take: (key: NodeKey) => prev.get(key),
    };
  },
  stripHostChildren,
  stripPortalText,
  syncContentReadOnly: syncWidgetContentReadOnly,
};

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
        const t = elOf(ev.target);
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
  const attrStyle = isObj(attributes?.style) ? attributes.style : undefined;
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
      isString(spec.attrs?.class) ? spec.attrs.class : undefined,
      spec.className,
      attributes?.className,
    ]
      .filter(Boolean)
      .join(' ');
    const specStyle = isObj(spec.style) ? spec.style : undefined;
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

const subscribeEmptyInjects = (
  editor: Editor,
  dispatcher: ReturnType<typeof createPortalViewDispatcher> | null,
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
        : NOOP_SUB,
      () => (voidOnly ? Boolean(isEditorFocused(editor)) : false),
      RET_FALSE
    );
    const selected = useSyncExternalStore(
      voidOnly
        ? (onChange) =>
            dispatcher
              ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
              : editor.subscribe(onChange)
        : NOOP_SUB,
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
    for (const re of editor.state.plugins.getFacet(reactRenderFacet)) {
      if (re.type === node.type || re.pluginKey === node.type) {
        const raw = re.render?.attributes;
        mergeNodeAttrs(
          baseAttrs,
          isFunction(raw)
            ? raw({
                attributes: baseAttrs,
                editor,
                element: node,
                node,
                nodeKey,
                path,
              })
            : raw
        );
      }
    }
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

const subscribeWrapperStores = (
  editor: Editor,
  onCleanup: (fn: () => void) => void,
  onFlush: () => void
) => {
  const seen = new Set<string>();
  let busy = 0;
  const run = () => {
    if (busy) return;
    busy = 1;
    try {
      onFlush();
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
};

export const NODE_VIEW_HOST_RUNTIME = {
  DefaultPromotedWidget,
  WrapDispatcher,
  addNodeViewWidgetTypes,
  buildElementSpecFn,
  findNodeViewComp,
  hasAnyNodeWrappers,
  hasDynamicNodeViewPreds,
  hasMatchingNodeWrapper,
  hasRegistryComponent,
  isNodeViewWidgetElement,
  mountNodeViewComponent,
  nativeWidgetHostHooks,
  subscribeWrapperStores,
  syncNodeViewHost,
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
            eager: true,
            ...(e.renderStatic && { renderStatic: e.renderStatic }),
          });
        }
      }
      ctx.hasNodeViewHost = true;
      ctx.nodeViewHost = NODE_VIEW_HOST_RUNTIME;
      ctx.attachHostRuntime = attachHostRuntime;
      ctx.chromeRuntime = CHROME_RUNTIME;
      ctx.features.push({
        mount: () => NOOP,
        mountOptions: { hasNodeViewHost: true, useChrome: true },
        name: 'nodeViewHost',
        optionsKey: 'default',
      });
    }
  );

/** Declares an eager React portal or DOM-spec `NodeViewSpec` plugin. */
export function nodeView<T extends ElementNode = ElementNode>(
  view: NodeViewSpec<T>,
  options?: { readonly precedence?: Precedence }
): Plugin {
  const { component, isDirty, renderStatic, spec, type } = view;
  if (!type) throw new Error('nodeView() requires a non-empty element `type`.');
  if (!component && !spec) {
    throw new Error(
      `nodeView("${type}") requires at least a \`spec\` or a \`component\`.`
    );
  }
  const tier: ResolvedNodeViewTier = component ? 'eager' : 'dom';
  const out: Plugin[] = [
    provide(
      nodeViewFacet,
      Object.freeze({
        ...(component && {
          component,
          widgetComponent: mountNodeViewComponent<any>(component),
        }),
        eager: true,
        ...(isDirty && { isDirty }),
        parkOffscreen: false,
        ...(renderStatic && { renderStatic }),
        rootMargin: '0px',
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

/** View feature binding ad-hoc React node view components, wrappers, and injects. */
export function nodeViews(options?: RegistryWidgetAdapterOptions): ViewFeature {
  return {
    configure(ctx) {
      ctx.hasNodeViewHost = true;
    },
    createHiddenBoundaryRegistry,
    mount: () => NOOP,
    mountOptions: {
      ...(options?.components && { components: options.components }),
      ...(options?.externalTextLabels && {
        externalTextLabels: options.externalTextLabels,
      }),
      attachHostRuntime,
      chromeRuntime: CHROME_RUNTIME,
      hasNodeViewHost: true,
      nodeViewHost: NODE_VIEW_HOST_RUNTIME,
      useChrome: true,
      useInteractions: true,
    },
    name: 'nodeViews',
    optionsKey: 'default',
  };
}
