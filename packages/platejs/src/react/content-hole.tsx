import React, {
  createElement,
  Fragment,
  useContext,
  useLayoutEffect,
  useRef,
} from 'react';

import {
  type CompiledSchema,
  type Descendant,
  DOMHostPort,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathStartsWith,
  selectionGet,
} from '../core';
import { getOrInit } from '../core/plugin-utils';
import {
  ATTR_CE,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  getAttr,
  hasAttr,
  isTextDOM,
  isWidgetHost,
} from '../dom/dom-tree';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import {
  invertNonEditableAncestor,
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
import type {
  EditorDomElement,
  WidgetHoleHooks,
  WidgetHoleTracker,
} from '../dom/types';
import { useEditor } from './context';
import {
  clearAttrs,
  clearWidgetContentDOMLogicalParent,
  ContentBoundaryOwnerContext,
  ElementContext,
  EXPLICIT_CONTENT_BOUNDARY_DOMS,
  getDocumentSelection,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  HIDDEN_BOUNDARY_RESTORE_INFO,
  type HiddenBoundaryEntry,
  HiddenBoundaryRegistryContext,
  linkWidgetContentDOM,
  MOUNTED_HANDLE_BY_EDITABLE,
  PortalReadOnlyContext,
  restoreDOMSelectionIfDisturbed,
  revealStaticHiddenContentDOM,
  setElementDisplay,
  snapshotDOMSelectionInSubtree,
  syncAttr,
  syncAttrs,
} from './plate-view-shared';
import {
  canCrossStaticWidget,
  isStaticWidgetNodeHidden,
  resolveStaticWidgetTextPoint,
  resolveVisibleStaticPoint,
  syncReactWidgetContentReadOnly,
  syncStaticPortalEditable,
  syncStaticWidgetNav,
} from './static-widget';
import { isReactOwnedDomNode } from './widget-host';
import { isSelectionInTargetRoot } from './widget-subscriptions';

export {
  invertNonEditableAncestor,
  invertWidgetChromeEditable,
  isEditableFocusedElement,
  syncContentDOMEditable,
  syncStaticPortalEditable,
  syncWidgetContentReadOnly,
};

type LogicalEl = HTMLElement & { __edLogicalParent?: HTMLElement | null };

const MEDIA_CAPTION_HOST_TYPES =
  /*#__PURE__*/
  new Set(['image', 'video', 'audio', 'file', 'mediaEmbed']);

function reinsertBeforeSibling(
  parent: ParentNode,
  target: Node,
  nextSibling: ChildNode | null
): void {
  if (nextSibling?.parentNode === parent && 'before' in nextSibling) {
    nextSibling.before(target);
  } else {
    parent.appendChild(target);
  }
}

function getHiddenTableWrapper(contentDOM: HTMLElement): HTMLElement | null {
  const rawParent = contentDOM.parentNode;
  return rawParent instanceof HTMLElement &&
    rawParent.tagName === 'TABLE' &&
    rawParent.parentElement?.hasAttribute('data-widget-key')
    ? rawParent
    : null;
}

function recordHiddenRestore(
  contentDOM: HTMLElement,
  widgetHost: HTMLElement,
  target: HTMLElement
): void {
  if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
    HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
      nextSibling: target.nextSibling,
      parent: widgetHost,
      target,
    });
  }
  linkWidgetContentDOM(contentDOM, widgetHost);
}

/** Detaches a widget host's temporary table wrapper while recording restore metadata. */
export function detachHiddenTableWrapper(contentDOM: HTMLElement): void {
  const tableWrapper = getHiddenTableWrapper(contentDOM);
  if (!tableWrapper?.parentElement) return;
  recordHiddenRestore(contentDOM, tableWrapper.parentElement, tableWrapper);
  tableWrapper.remove();
}

/**
 * Ref-counted hidden-boundary detach for `contentDOM` (or its table wrapper).
 * Returns a cleanup callback that restores `contentDOM` at its original sibling position
 * once the last hidden boundary releases it.
 */
export function retainHiddenContentDOMDetach(
  contentDOM: HTMLElement
): () => void {
  HIDDEN_BOUNDARY_DETACH_COUNTS.set(
    contentDOM,
    (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 0) + 1
  );
  EXPLICIT_CONTENT_BOUNDARY_DOMS.add(contentDOM);
  const rawParent = contentDOM.parentNode;
  const existingRestore = HIDDEN_BOUNDARY_RESTORE_INFO.get(contentDOM);
  if (
    rawParent &&
    !(
      existingRestore?.target !== undefined &&
      existingRestore.target === rawParent &&
      !existingRestore.target.parentNode
    )
  ) {
    const tableWrapper = getHiddenTableWrapper(contentDOM);
    const detachTarget = tableWrapper ?? contentDOM;
    const widgetHost = tableWrapper
      ? tableWrapper.parentElement
      : rawParent instanceof HTMLElement &&
          rawParent.hasAttribute('data-widget-key')
        ? rawParent
        : null;
    if (widgetHost) recordHiddenRestore(contentDOM, widgetHost, detachTarget);
    detachTarget.remove();
  }
  return () => {
    const next = (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 1) - 1;
    if (next > 0) {
      HIDDEN_BOUNDARY_DETACH_COUNTS.set(contentDOM, next);
      return;
    }
    HIDDEN_BOUNDARY_DETACH_COUNTS.delete(contentDOM);
    EXPLICIT_CONTENT_BOUNDARY_DOMS.delete(contentDOM);
    const info = HIDDEN_BOUNDARY_RESTORE_INFO.get(contentDOM);
    HIDDEN_BOUNDARY_RESTORE_INFO.delete(contentDOM);
    const sliceState = (
      contentDOM as {
        readonly __edSliceState?: { readonly slices: ReadonlySet<unknown> };
      }
    ).__edSliceState;
    const restoreTarget = info?.target ?? contentDOM;
    if (
      !restoreTarget.parentNode &&
      !(sliceState && sliceState.slices.size > 0) &&
      info &&
      info.parent instanceof HTMLElement &&
      info.parent.isConnected
    ) {
      reinsertBeforeSibling(info.parent, restoreTarget, info.nextSibling);
    }
  };
}

function mountContentDOMHost(
  host: HTMLElement | null,
  contentDOM: HTMLElement | null,
  editor: Editor,
  isCodeHost: boolean,
  stateRef: React.RefObject<{
    readonly path?: Path;
    readonly readOnly: boolean;
    readonly root?: string;
  }>
): (() => void) | undefined {
  if (!host || !contentDOM) return undefined;
  const prevParent = contentDOM.parentNode;
  const prevNextSibling = contentDOM.nextSibling;
  const isWidgetContent =
    contentDOM.getAttribute('data-widget-content') === 'true';
  const widgetHost = isWidgetContent
    ? ((contentDOM as LogicalEl).__edLogicalParent ??
      contentDOM.closest?.<HTMLElement>('[data-widget-key]') ??
      host.closest?.<HTMLElement>('[data-widget-key]'))
    : null;
  const inStaticPortal =
    isWidgetContent &&
    prevParent instanceof HTMLElement &&
    Boolean(prevParent.closest('[data-widget-static="true"]'));
  const restoreParent =
    inStaticPortal && widgetHost
      ? widgetHost
      : prevParent && prevParent !== host
        ? prevParent
        : widgetHost;
  const restoreNextSibling = inStaticPortal ? null : prevNextSibling;
  const editable = host.isConnected
    ? host.closest<HTMLElement>('[data-editor="true"]')
    : null;
  const wasEditableFocused = isEditableFocusedElement(editable);
  const savedSel =
    host.isConnected && prevParent !== host
      ? snapshotDOMSelectionInSubtree(contentDOM)
      : null;
  if (
    restoreParent instanceof HTMLElement &&
    restoreParent.hasAttribute('data-widget-key')
  ) {
    linkWidgetContentDOM(contentDOM, restoreParent);
  }
  if (prevParent !== host) host.appendChild(contentDOM);
  revealStaticHiddenContentDOM(contentDOM, true);
  const prevDisplay = contentDOM.style.display;
  const changedDisplay =
    (isCodeHost || host.parentElement?.tagName === 'CODE') &&
    prevDisplay === 'contents';
  if (changedDisplay) setElementDisplay(contentDOM, 'inline');
  const portalContainer =
    host.closest<HTMLElement>('[data-widget-portal="true"]') ?? host;
  syncContentDOMEditable(
    portalContainer,
    contentDOM,
    stateRef.current.readOnly
  );
  const restored = host.isConnected
    ? restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel)
    : false;
  if (
    host.isConnected &&
    (wasEditableFocused || isEditableFocusedElement(editable)) &&
    !stateRef.current.readOnly &&
    editable
  ) {
    const sel = selectionGet(editor);
    const { path: widgetPath, root: curRoot } = stateRef.current;
    if (
      sel?.kind === 'text' &&
      isSelectionInTargetRoot(sel, curRoot) &&
      widgetPath
    ) {
      const aIn = pathStartsWith(sel.anchor.path, widgetPath);
      const fIn = pathStartsWith(sel.focus.path, widgetPath);
      if (aIn || fIn) {
        const domSel = getDocumentSelection(contentDOM.ownerDocument);
        const domMatches = Boolean(
          domSel?.rangeCount &&
          domSel.anchorNode &&
          domSel.focusNode &&
          (!aIn || contentDOM.contains(domSel.anchorNode)) &&
          (!fIn || contentDOM.contains(domSel.focusNode))
        );
        const preservedLiveDomSel = Boolean(
          savedSel &&
          domMatches &&
          domSel?.anchorNode === savedSel.anchorNode &&
          domSel.anchorOffset === savedSel.anchorOffset &&
          domSel.focusNode === savedSel.focusNode &&
          domSel.focusOffset === savedSel.focusOffset
        );
        if (
          !preservedLiveDomSel &&
          (prevParent !== host || restored || changedDisplay || !domMatches)
        ) {
          const domHost = editor.getPort(DOMHostPort);
          if (domHost?.editable() === editable) {
            domHost.focus({ preventScroll: true });
          }
          if (editable.isConnected) {
            const handle = MOUNTED_HANDLE_BY_EDITABLE.get(editable);
            const suppressed = Boolean(
              (editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
                .__edVirtualHideSuppress
            );
            const syncFn = !suppressed
              ? (handle?.syncSelectionToDOM ??
                getMountedViewsForEditor(editor).find(
                  (entry) => entry.editable === editable
                )?.syncSelectionToDOM)
              : undefined;
            if (typeof syncFn === 'function') {
              (
                syncFn as (
                  track?: undefined,
                  forceResetRanges?: boolean
                ) => void
              )(undefined, true);
            }
          }
        }
      }
    }
  }
  return () => {
    if (changedDisplay) setElementDisplay(contentDOM, prevDisplay);
    if (
      contentDOM.parentNode === host &&
      restoreParent &&
      restoreParent !== host
    ) {
      const cleanupSavedSel = snapshotDOMSelectionInSubtree(contentDOM);
      clearWidgetContentDOMLogicalParent(contentDOM, restoreParent);
      reinsertBeforeSibling(restoreParent, contentDOM, restoreNextSibling);
      if (restoreParent.isConnected) {
        restoreDOMSelectionIfDisturbed(
          contentDOM.ownerDocument,
          cleanupSavedSel
        );
      }
    }
  };
}

/** Props for `ContentHole` / `NodeContent`, mounting a reconciler-owned content DOM subtree inside React chrome. */
export interface ContentHoleProps {
  readonly contentDOM: HTMLElement | null;
  readonly nodeType?: string;
  readonly path?: Path;
  readonly readOnly?: boolean;
  readonly root?: string;
}

/**
 * Mounts reconciler-owned `contentDOM` inside a React node view portal while preserving
 * live DOM selection across moves, code-block display modes, and SAT-06 chrome inversion.
 */
export function ContentHole({
  contentDOM,
  nodeType,
  path,
  readOnly: readOnlyProp,
  root: rootProp,
}: ContentHoleProps): React.ReactElement | null {
  const hostRef = useRef<HTMLElement | null>(null);
  const ctxReadOnly = useContext(PortalReadOnlyContext);
  const readOnly = readOnlyProp ?? ctxReadOnly;
  const editor = useEditor();
  const elementCtx = useContext(ElementContext);
  const effectivePath = path ?? elementCtx?.path;
  const root = rootProp ?? elementCtx?.root;
  const stateRef = useRef({ path: effectivePath, readOnly, root });
  const isCodeHost = nodeType === 'codeBlock' || nodeType === 'code_block';

  useLayoutEffect(() => {
    stateRef.current = { path: effectivePath, readOnly, root };
    if (contentDOM) {
      const portalEl =
        hostRef.current?.closest<HTMLElement>('[data-widget-portal="true"]') ??
        hostRef.current;
      syncContentDOMEditable(portalEl, contentDOM, readOnly);
    }
  });
  useLayoutEffect(
    () =>
      mountContentDOMHost(
        hostRef.current,
        contentDOM,
        editor,
        isCodeHost,
        stateRef
      ),
    [contentDOM, editor, isCodeHost]
  );

  if (!contentDOM) return null;
  const isInline =
    nodeType !== undefined && editor.state.schema.isInline(nodeType);
  const isTableBody = contentDOM.tagName === 'TBODY';
  const useBlockHost =
    !isTableBody &&
    !isInline &&
    !keepsIOSWidgetContents(nodeType, 'content') &&
    isIOSBrowser(contentDOM.ownerDocument);
  return React.createElement(
    isTableBody
      ? 'table'
      : nodeType === 'ul' || nodeType === 'ol'
        ? 'li'
        : 'span',
    {
      contentEditable: readOnly ? 'false' : undefined,
      'data-editor-content-host': 'true',
      ref: hostRef,
      style: isTableBody
        ? { display: 'contents' }
        : isCodeHost ||
            (nodeType !== undefined && MEDIA_CAPTION_HOST_TYPES.has(nodeType))
          ? undefined
          : useBlockHost
            ? { display: 'block' }
            : { display: 'contents' },
      suppressContentEditableWarning: true,
    }
  );
}

/** Resolves the table content container (`tbody[data-widget-content]` or widget host) for a table element. */
export function getTableChildContainer(
  el: HTMLElement | null
): HTMLElement | null {
  if (!el) return null;
  const tracked = (el as { readonly __edWidgetContent?: HTMLElement | null })
    .__edWidgetContent;
  if (tracked) return tracked;
  for (const ch of el.children as unknown as Iterable<HTMLElement>) {
    if (ch.getAttribute('data-widget-content') === 'true') return ch;
  }
  const tableBody = el.querySelector<HTMLElement>(
    ':scope > table > tbody[data-widget-content="true"]'
  );
  if (tableBody) return tableBody;
  return el;
}

/** Props for `ContentBoundaryHost`, hiding and restoring reconciler-owned contentDOM slices. */
export interface ContentBoundaryProps {
  readonly boundaryId?: string;
  readonly children?: React.ReactNode;
  readonly copyPolicy?: 'exclude' | 'model' | (string & {});
  readonly mounted?: boolean;
  readonly onMaterialize?: HiddenBoundaryEntry['onMaterialize'];
  readonly renderPlaceholder?: () => React.ReactNode;
  readonly scope?: {
    readonly from?: number;
    readonly to?: number;
    readonly type?: 'children' | 'self';
  };
  readonly selectionPolicy?: 'materialize' | 'model' | 'skip' | (string & {});
}

const EMPTY_OWNER_PATH: Path = [];

/** React boundary component that detaches and restores hidden contentDOM subtrees cleanly. */
export function ContentBoundaryHost(
  props: ContentBoundaryProps
): React.ReactElement | null {
  'use no memo';

  const registry = useContext(HiddenBoundaryRegistryContext);
  const ownerCtx = useContext(ContentBoundaryOwnerContext);
  const onMaterializeRef = useRef(props.onMaterialize);
  useLayoutEffect(() => {
    onMaterializeRef.current = props.onMaterialize;
  });
  const hidden = props.mounted === false;
  const hiddenContentDOM = hidden ? (ownerCtx?.contentDOM ?? null) : null;
  useLayoutEffect(
    () =>
      hiddenContentDOM
        ? retainHiddenContentDOMDetach(hiddenContentDOM)
        : undefined,
    [hiddenContentDOM]
  );
  const ownerPath = ownerCtx?.ownerPath ?? EMPTY_OWNER_PATH;
  const isChildScope = (props.scope?.type ?? 'self') === 'children';
  const maxIdx = Math.max(0, (ownerCtx?.childCount ?? 0) - 1);
  const fromIdx = isChildScope
    ? Math.max(0, props.scope?.from ?? 0)
    : undefined;
  const toIdx = isChildScope
    ? Math.max(
        fromIdx ?? 0,
        Math.min(maxIdx, props.scope?.to ?? props.scope?.from ?? maxIdx)
      )
    : undefined;
  const id =
    props.boundaryId ??
    `boundary:${ownerPath.join('.')}:${isChildScope ? `${fromIdx}-${toIdx}` : 'self'}`;
  const copyPolicy = props.copyPolicy === 'exclude' ? 'exclude' : 'model';
  const selectionPolicy =
    props.selectionPolicy === 'materialize'
      ? 'materialize'
      : props.selectionPolicy === 'model'
        ? 'model'
        : 'skip';
  useLayoutEffect(() => {
    if (!hidden || !registry) return undefined;
    return registry.register(
      `${id}:${ownerPath.join(',')}:${fromIdx ?? ''}:${toIdx ?? ''}`,
      {
        boundaryId: id,
        copyPolicy,
        fromPath: fromIdx === undefined ? ownerPath : [...ownerPath, fromIdx],
        onMaterialize: (payload) => onMaterializeRef.current?.(payload),
        ownerPath,
        selectionPolicy,
        toPath: toIdx === undefined ? ownerPath : [...ownerPath, toIdx],
      }
    );
  }, [
    copyPolicy,
    fromIdx,
    hidden,
    id,
    ownerPath,
    registry,
    selectionPolicy,
    toIdx,
  ]);

  if (hidden) {
    const slotCount =
      isChildScope && fromIdx !== undefined && toIdx !== undefined
        ? Math.max(0, toIdx - fromIdx + 1)
        : 0;
    const explicitCp =
      props.copyPolicy === 'exclude' || props.copyPolicy === 'model'
        ? props.copyPolicy
        : undefined;
    return createElement(
      'span',
      {
        contentEditable: false,
        'data-editor-dom-coverage-boundary': id,
        ...(explicitCp
          ? { 'data-editor-dom-coverage-copy-policy': explicitCp }
          : {}),
        'data-editor-dom-coverage-edge': isChildScope ? 'anchor' : 'owner',
        suppressContentEditableWarning: true,
      },
      ...Array.from({ length: slotCount }, (_, i) =>
        createElement('span', {
          'data-editor-hidden-slot': 'true',
          key: `hs-${(fromIdx ?? 0) + i}`,
          style: { display: 'none' },
        })
      ),
      typeof props.renderPlaceholder === 'function'
        ? props.renderPlaceholder()
        : null
    );
  }
  if (props.children !== undefined) {
    return createElement(Fragment, null, props.children);
  }
  return isChildScope
    ? createElement(
        Fragment,
        null,
        ownerCtx?.renderChildrenRange({
          from: props.scope?.from,
          to: props.scope?.to,
        }) ?? null
      )
    : (ownerCtx?.wrappedContentSlot ?? null);
}

interface SlicedContentEntry {
  childKey?: string;
  from: number;
  readonly host: HTMLElement;
  logicalParent?: HTMLElement | null;
  stripNodeKey?: boolean;
  to: number;
}

const isSlicePlaceholder = (ch: Element): boolean =>
  ch.getAttribute('data-foreign-surface') === 'sliced-slot';

const isSliceableElement = (ch: Element, includeWidgetAttr: boolean): boolean =>
  !isSlicePlaceholder(ch) &&
  (ch.getAttribute('data-editor-node') === 'element' ||
    (includeWidgetAttr &&
      ch.getAttribute('data-editor-widget') === 'element') ||
    ch.hasAttribute('data-widget-key'));

function syncChildrenOrder(
  parent: HTMLElement,
  expected: readonly HTMLElement[]
): void {
  if (
    parent.children.length === expected.length &&
    expected.every((el, i) => parent.children[i] === el)
  ) {
    return;
  }
  for (const ch of Array.from(parent.children)) {
    if (
      isSlicePlaceholder(ch) &&
      !expected.includes(ch as HTMLElement) &&
      ch.parentNode === parent
    ) {
      ch.remove();
    }
  }
  for (const child of expected) {
    if (child !== parent && !child.contains(parent)) {
      parent.appendChild(child);
    }
  }
}

interface SlicedContentState {
  ordered: HTMLElement[];
  readonly reslice: () => void;
  readonly restore: () => void;
  readonly slices: Set<SlicedContentEntry>;
}

function ensureSlicedContentState(contentDOM: HTMLElement): SlicedContentState {
  const host = contentDOM as HTMLElement & {
    __edSliceState?: SlicedContentState;
  };
  if (host.__edSliceState) return host.__edSliceState;
  const slices = new Set<SlicedContentEntry>();
  const initialDisplay = contentDOM.style.display;
  const placeholdersByChild = new WeakMap<HTMLElement, HTMLSpanElement>();
  const getPlaceholder = (child: HTMLElement): HTMLSpanElement =>
    getOrInit(placeholdersByChild, child, () => {
      const ph = contentDOM.ownerDocument.createElement('span');
      syncAttrs(ph, [
        ['data-editor-node', 'element'],
        ['data-foreign-surface', 'sliced-slot'],
      ]);
      ph.style.display = 'none';
      return ph;
    });
  const withPreservedSelection = (fn: () => void) => {
    const saved = snapshotDOMSelectionInSubtree(contentDOM, state.ordered);
    fn();
    restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, saved);
  };
  const state: SlicedContentState = {
    ordered: Array.from(contentDOM.children).filter(
      (ch): ch is HTMLElement =>
        ch instanceof HTMLElement && isSliceableElement(ch, false)
    ),
    reslice: () =>
      withPreservedSelection(() => {
        if (slices.size > 0) {
          const parent = contentDOM.parentNode;
          const isWidgetParent =
            parent instanceof HTMLElement &&
            parent.hasAttribute('data-widget-key');
          if (
            parent &&
            (isWidgetParent || contentDOM.hasAttribute('data-widget-content'))
          ) {
            if (isWidgetParent) {
              recordHiddenRestore(contentDOM, parent, contentDOM);
            } else if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
              HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
                nextSibling: contentDOM.nextSibling,
                parent,
              });
            }
            contentDOM.remove();
          }
          contentDOM.style.display = 'none';
        } else {
          contentDOM.style.display = initialDisplay;
        }
        const claimed = new Set<HTMLElement>();
        for (const slice of slices) {
          const start = Math.max(0, slice.from);
          const end = Math.min(state.ordered.length - 1, slice.to);
          const matched =
            slice.childKey !== undefined && start === end
              ? state.ordered.find(
                  (ch) =>
                    ch.getAttribute('data-widget-key') === slice.childKey ||
                    ch.getAttribute('data-editor-node-key') ===
                      slice.childKey ||
                    String((ch as { readonly __edKey?: unknown }).__edKey) ===
                      slice.childKey
                )
              : undefined;
          const desired = matched
            ? [matched]
            : state.ordered.slice(start, end + 1).filter(Boolean);
          for (const child of desired) {
            claimed.add(child);
            if (slice.logicalParent) {
              (child as LogicalEl).__edLogicalParent = slice.logicalParent;
            }
            if (slice.stripNodeKey) {
              clearAttrs(child, ['data-editor-node-key', 'data-node-key']);
            }
          }
          let idx = 0;
          let ok = true;
          for (const ch of slice.host
            .children as unknown as Iterable<HTMLElement>) {
            if (desired[idx] === ch) idx += 1;
            else if (claimed.has(ch)) {
              ok = false;
              break;
            }
          }
          if (!ok || idx !== desired.length) {
            for (const child of desired) {
              if (child !== slice.host && !child.contains(slice.host)) {
                slice.host.appendChild(child);
              }
            }
          }
        }
        syncChildrenOrder(
          contentDOM,
          state.ordered.flatMap((child) =>
            claimed.has(child)
              ? slices.size > 0
                ? [getPlaceholder(child)]
                : []
              : [child]
          )
        );
      }),
    restore: () =>
      withPreservedSelection(() => {
        state.ordered = state.ordered.filter((ch) =>
          isSliceableElement(ch, true)
        );
        syncChildrenOrder(contentDOM, state.ordered);
      }),
    slices,
  };
  host.__edSliceState = state;
  return state;
}

/** Projects a child index slice of a reconciler `contentDOM` into a React layout container. */
export function ContentDOMSliceHost(props: {
  readonly childCount: number;
  readonly childKey?: string;
  readonly contentDOM: HTMLElement | null;
  readonly direct?: boolean;
  readonly from?: number;
  readonly logicalParent?: HTMLElement | null;
  readonly stripNodeKey?: boolean;
  readonly to?: number;
}): React.ReactElement | null {
  const {
    childCount,
    childKey,
    contentDOM,
    direct,
    from = 0,
    logicalParent,
    stripNodeKey,
    to = Number.MAX_SAFE_INTEGER,
  } = props;
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const entryRef = useRef<{
    readonly contentDOM: HTMLElement;
    readonly entry: SlicedContentEntry;
    readonly state: SlicedContentState;
  } | null>(null);

  useLayoutEffect(() => {
    const host = direct
      ? (hostRef.current?.parentElement ?? null)
      : hostRef.current;
    if (!host || !contentDOM) return undefined;
    const state = ensureSlicedContentState(contentDOM);
    const entry: SlicedContentEntry = {
      ...(childKey !== undefined ? { childKey } : {}),
      from,
      host,
      ...(logicalParent !== undefined ? { logicalParent } : {}),
      ...(stripNodeKey ? { stripNodeKey: true } : {}),
      to,
    };
    state.slices.add(entry);
    entryRef.current = { contentDOM, entry, state };
    return () => {
      if (entryRef.current?.entry === entry) entryRef.current = null;
      state.slices.delete(entry);
      state.reslice();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Register slice entry once per contentDOM; the next effect syncs range updates in place.
  }, [contentDOM]);

  useLayoutEffect(() => {
    const active = entryRef.current;
    if (!active || active.contentDOM !== contentDOM || !contentDOM) return;
    const { entry, state } = active;
    if (state.ordered.length !== childCount) {
      const seen = new Set(state.ordered);
      for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
        if (isSliceableElement(ch, true) && !seen.has(ch)) {
          state.ordered.push(ch);
          seen.add(ch);
        }
      }
    }
    const expanded = from < entry.from || to > entry.to;
    entry.from = from;
    entry.to = to;
    entry.childKey = childKey;
    entry.logicalParent = logicalParent;
    entry.stripNodeKey = stripNodeKey;
    state.reslice();
    if (expanded) {
      const editable = entry.host.closest<HTMLElement>('[data-editor="true"]');
      if (editable && isEditableFocusedElement(editable)) {
        MOUNTED_HANDLE_BY_EDITABLE.get(editable)?.syncSelectionToDOM?.();
      }
    }
  }, [childCount, childKey, contentDOM, from, logicalParent, stripNodeKey, to]);

  if (!contentDOM) return null;
  return createElement('span', {
    'data-editor-content-slice': 'true',
    ref: hostRef,
    style: direct ? { display: 'none' } : { display: 'contents' },
  });
}

function findReparentedContent(
  parent: HTMLElement,
  owner?: HTMLElement
): HTMLElement | null {
  const ownerKey = owner && getAttr(owner, ATTR_WIDGET_KEY);
  return findDescendantEl(
    parent,
    (sub) =>
      isWidgetHost(sub) ||
      hasAttr(sub, 'data-editor-root') ||
      getAttr(sub, 'data-editor') === 'true',
    (sub) => {
      if (getAttr(sub, ATTR_WIDGET_CONTENT) !== 'true') return false;
      const lp = (sub as LogicalEl).__edLogicalParent;
      return (
        !owner ||
        !lp ||
        lp === owner ||
        (Boolean(ownerKey) && getAttr(lp, ATTR_WIDGET_KEY) === ownerKey)
      );
    }
  );
}

const isLogicallyConnected = (el: HTMLElement) => {
  for (
    let cur: HTMLElement | null | undefined = el, d = 0;
    cur && d < 64;
    d += 1
  ) {
    if (cur.isConnected) return true;
    cur = cur.parentElement ?? (cur as LogicalEl).__edLogicalParent;
  }
  return false;
};

function extractNativeWidgetContainers(widgetEl: EditorDomElement) {
  const { contentDOM: raw, portalEl } = extractWidgetParts(widgetEl);
  let contentDOM = raw;
  if (!contentDOM) {
    const t = widgetEl.__edWidgetContent;
    if (
      t &&
      (widgetEl.contains(t) ||
        ((t as LogicalEl).__edLogicalParent === widgetEl &&
          (t.isConnected ||
            (isLogicallyConnected(widgetEl) &&
              (Boolean((t as SlicedContentDOM).__edSliceState) ||
                (hasAttr(t, ATTR_WIDGET_CONTENT) &&
                  !hasAttr(widgetEl, 'data-editor-void')))))))
    ) {
      contentDOM = t;
    } else if (portalEl !== widgetEl) {
      contentDOM = findReparentedContent(portalEl, widgetEl);
    }
  }
  if (contentDOM) {
    widgetEl.__edWidgetContent = contentDOM;
    (contentDOM as LogicalEl).__edLogicalParent = widgetEl;
  }
  return { contentDOM, portalEl };
}

function stripStrayHostChildren(
  widgetEl: HTMLElement,
  portalEl: HTMLElement
): void {
  if (portalEl === widgetEl) return;
  for (const child of [...widgetEl.childNodes]) {
    const el = child.nodeType === 1 ? (child as HTMLElement) : null;
    if (
      el &&
      (el === portalEl ||
        getAttr(el, ATTR_WIDGET_CONTENT) === 'true' ||
        isEditorChrome(el) ||
        (el.tagName === 'TABLE' &&
          Boolean(findWidgetChild(el, ATTR_WIDGET_CONTENT))))
    ) {
      continue;
    }
    safeRemoveNode(child);
  }
}

function stripStrayPortalText(
  portalEl: HTMLElement,
  contentDOM: HTMLElement | null
): void {
  if (
    !contentDOM ||
    !portalEl.contains(contentDOM) ||
    hasAttr(portalEl, 'data-widget-static')
  ) {
    return;
  }
  for (
    let p = contentDOM === portalEl ? portalEl : contentDOM.parentElement;
    p;
    p = p.parentElement
  ) {
    const host =
      p !== portalEl && getAttr(p, 'data-editor-content-host') === 'true';
    for (const ch of [...p.childNodes]) {
      if (
        ch !== contentDOM &&
        (host || isTextDOM(ch)) &&
        !isReactOwnedDomNode(ch) &&
        !(ch.nodeType === 1 && isEditorChrome(ch as Element))
      ) {
        safeRemoveNode(ch);
      }
    }
    if (p === portalEl) break;
  }
}

function ensureNativeVoidSpacer(
  isInline: boolean,
  readOnly: boolean,
  widgetEl: HTMLElement,
  portalEl: HTMLElement,
  existing: HTMLElement | null,
  modelNode: ElementNode,
  resolveKey: (node: Descendant) => NodeKey
): HTMLElement | null {
  const doc = widgetEl.ownerDocument;
  if (isInline) syncAttr(widgetEl, ATTR_CE, 'false');
  if (portalEl !== widgetEl) {
    syncAttr(portalEl, ATTR_CE, 'false');
    if (!isInline) {
      if (portalEl.style.display === 'contents') portalEl.style.display = '';
      if (!readOnly && getAttr(widgetEl, ATTR_CE) === 'false') {
        widgetEl.removeAttribute(ATTR_CE);
      }
    }
  }
  const contentEl = existing ?? doc.createElement(isInline ? 'span' : 'div');
  if (!existing) {
    contentEl.setAttribute(ATTR_WIDGET_CONTENT, 'true');
    widgetEl.appendChild(contentEl);
  }
  contentEl.style.cssText = `${isInline ? 'display:inline' : 'display:block;height:0px;overflow:hidden;line-height:0;font-size:0;caret-color:transparent'};color:transparent;outline:none;pointer-events:none`;
  syncAttrs(contentEl, [
    [ATTR_CE, isInline || readOnly ? 'false' : null],
    ['data-editor-spacer', isInline ? null : 'true'],
    ['aria-hidden', null],
  ]);
  let host = contentEl.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (host && (host.textContent !== '\uFEFF' || host.childNodes.length !== 1)) {
    host.remove();
    host = null;
  }
  for (const ch of [...contentEl.childNodes]) {
    if (
      ch !== host &&
      !(ch.nodeType === 1 && (ch as Element).hasAttribute('data-editor-slot'))
    ) {
      safeRemoveNode(ch);
    }
  }
  if (!host) contentEl.prepend((host = createEmptyTextSpan(doc, { text: '' })));
  if (
    !isInline &&
    !contentEl.lastElementChild?.hasAttribute('data-editor-slot')
  ) {
    const end = doc.createElement('span');
    syncAttrs(end, [
      ['data-editor-slot', 'end'],
      ['aria-hidden', 'true'],
      [ATTR_CE, 'false'],
    ]);
    end.style.cssText =
      'display:inline-block;position:absolute;width:0;height:0;pointer-events:none';
    contentEl.append(end);
  }
  const leaf = modelNode.children[0];
  if (modelNode.children.length === 1 && isTextNode(leaf)) {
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
  return isInline ? null : contentEl;
}

const nativeHoleChildren = (el: HTMLElement): Iterable<Element> =>
  (el as SlicedContentDOM).__edSliceState
    ? collectContentDOMChildren(el)
    : el.children;

function createNativeHoleTracker(ctx: {
  readonly getSchema: () => CompiledSchema | undefined;
  readonly hooks: WidgetHoleHooks;
  readonly isReadOnly: () => boolean;
}): WidgetHoleTracker {
  const { getSchema, hooks, isReadOnly } = ctx;
  return createMinimalHoleTracker(hooks, nativeHoleChildren, {
    extract: extractNativeWidgetContainers,
    resolve: (el, matched, key, prev, cache, resolveKey) => {
      const { contentDOM: rawContent, portalEl } =
        extractNativeWidgetContainers(el);
      stripStrayHostChildren(el, portalEl);
      const cachedPortal =
        cache.get(key) ??
        (prev && prev.container !== portalEl && !el.contains(prev.container)
          ? prev.container
          : undefined);
      const swapPortal = cachedPortal && cachedPortal !== portalEl;
      const reparented = swapPortal
        ? findReparentedContent(cachedPortal, el)
        : null;
      let contentDOM = rawContent ?? reparented;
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
        if (contentDOM === reparented) {
          (contentDOM as LogicalEl).__edLogicalParent = el;
          el.__edWidgetContent = contentDOM;
        }
      }
      let container = portalEl;
      if (swapPortal && !hasAttr(cachedPortal, 'data-widget-static')) {
        if (contentDOM && reparented && reparented !== contentDOM) {
          reparented.replaceWith(contentDOM);
        }
        portalEl.replaceWith(cachedPortal);
        container = cachedPortal;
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
  });
}

function openNativeSliceCursor(
  target: HTMLElement,
  detach: (child: ChildNode) => void
) {
  const slices = (target as SlicedContentDOM).__edSliceState;
  if (!slices) return undefined;
  const order: HTMLElement[] = [];
  const previous = new Map(
    slices.ordered.map((item: EditorDomElement) => [item.__edKey, item])
  );
  return {
    finish() {
      for (const old of previous.values()) detach(old);
      slices.ordered = order;
      slices.reslice();
    },
    place(child: Node) {
      order.push(child as HTMLElement);
      previous.delete((child as EditorDomElement).__edKey);
    },
    take: (key: NodeKey) => previous.get(key),
  };
}

function adoptNativeElement({
  el,
  node,
  resolveKey,
  widget,
}: Parameters<NonNullable<WidgetHoleHooks['adoptElement']>>[0]): void {
  if (widget && el.__edKey != null) {
    const key = String(el.__edKey);
    if (
      extractNativeWidgetContainers(el).portalEl.querySelector(
        `[${ATTR_NODE_KEY}="${key}"]:not([data-editor-node="text"])`
      )
    ) {
      for (const a of [ATTR_NODE_KEY, ATTR_NODE, 'data-node-key']) {
        el.removeAttribute(a);
      }
    }
  }
  const kids = node.children;
  const last = kids.findLast((k) => !isTextNode(k) || k.text);
  if (last && isTextNode(last) && last.text.endsWith('\n')) {
    const tn = collectOwnLeafTextNodes(el).at(-1);
    if (tn) {
      if (tn.data === last.text) tn.appendData('\n');
      wrapTrailingSoftBreak(tn, last.text);
    }
  }
  if (kids.some(isElementNode) && kids.some((k) => isTextNode(k) && !k.text)) {
    ensureMixedEmptyTextSpacers(el, node, resolveKey, isReactOwnedDomNode);
  }
}

/** Native Layer-2 widget host hooks wired into the DOM reconciler when `nodeView` facets are active. */
export const nativeWidgetHostHooks: Partial<WidgetHoleHooks> = {
  adoptElement: adoptNativeElement,
  canCrossStaticWidget,
  createHoleTracker: createNativeHoleTracker,
  ensureVoidSpacer: ensureNativeVoidSpacer,
  isStaticNodeHidden: isStaticWidgetNodeHidden,
  openSliceCursor: openNativeSliceCursor,
  resolveStaticTextPoint: resolveStaticWidgetTextPoint,
  resolveVisibleStaticPoint,
  stripHostChildren: stripStrayHostChildren,
  stripPortalText: stripStrayPortalText,
  syncContentReadOnly: syncReactWidgetContentReadOnly,
  syncStaticWidgetNav,
};
