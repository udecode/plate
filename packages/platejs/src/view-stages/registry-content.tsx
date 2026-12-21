import React, {
  createElement,
  Fragment,
  useContext,
  useLayoutEffect,
  useRef,
} from 'react';

import { DOMHostPort, type Editor, type Path, pathStartsWith } from '../core';
import type { MountedBlockSlotView } from '../dom';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import { toDOMPoint } from '../dom/reconciler';
import {
  writeDOMSelectionPoints,
  writeEditableDOMSelection,
} from '../dom/selection-writes';
import { useEditor } from '../react/context';
import {
  clearAttrs,
  clearWidgetContentDOMLogicalParent,
  comparePoints,
  ContentBoundaryOwnerContext,
  ElementContext,
  EXPLICIT_CONTENT_BOUNDARY_DOMS,
  getDocumentSelection,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  HIDDEN_BOUNDARY_RESTORE_INFO,
  type HiddenBoundaryEntry,
  HiddenBoundaryRegistryContext,
  isInsideNonEditableDescendant,
  isNativeTextControlElement,
  isOwnEditableActive,
  linkWidgetContentDOM,
  MOUNTED_HANDLE_BY_EDITABLE,
  PortalReadOnlyContext,
  restoreDOMSelectionIfDisturbed,
  setElementDisplay,
  snapshotDOMSelectionInSubtree,
  syncAttrs,
} from '../react/plate-view-shared';
import { invertNonEditableAncestor } from '../react/widget-host';
import { isSelectionInTargetRoot } from '../react/widget-subscriptions';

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

export function isEditableFocusedElement(
  editable: HTMLElement | null
): boolean {
  if (!editable) return false;
  const activeEl = editable.ownerDocument.activeElement;
  if (activeEl === editable) return true;
  if (
    !isOwnEditableActive(editable, activeEl) ||
    !activeEl ||
    isInsideNonEditableDescendant(editable, activeEl) ||
    activeEl.closest('[data-foreign-surface]')
  ) {
    return false;
  }
  return !(
    activeEl instanceof HTMLElement && isNativeTextControlElement(activeEl)
  );
}

/**
 * Chrome inversion for single-editing-host invariant (SAT-06, WG-05):
 * keeps the editable content hole naturally editable by inheritance from the single host,
 * strips any `contenteditable="false"` between portal container and hole, and marks
 * sibling chrome elements non-editable individually.
 */
export function invertWidgetChromeEditable(
  portalContainer: HTMLElement | null,
  contentDOM: HTMLElement | null,
  readOnly: boolean
): void {
  if (
    !portalContainer ||
    !contentDOM ||
    readOnly ||
    !portalContainer.contains(contentDOM)
  ) {
    return;
  }
  for (
    let cur = contentDOM.parentElement;
    cur && cur !== portalContainer.parentElement;
    cur = cur.parentElement
  ) {
    if (
      cur.hasAttribute('data-editor-root') ||
      cur.hasAttribute('data-editor-content-root-key') ||
      cur.getAttribute('data-editor-void') === 'true'
    ) {
      break;
    }
    if (cur.getAttribute('contenteditable') === 'false') {
      invertNonEditableAncestor(cur, contentDOM);
    }
    if (cur === portalContainer) break;
  }
  if (contentDOM.getAttribute('contenteditable') === 'true') {
    contentDOM.removeAttribute('contenteditable');
  }
}

function syncContentDOMEditable(
  host: HTMLElement | null,
  contentDOM: HTMLElement,
  readOnly: boolean
): void {
  if (readOnly) {
    if (contentDOM.getAttribute('contenteditable') === 'true') {
      contentDOM.removeAttribute('contenteditable');
    }
    return;
  }
  invertWidgetChromeEditable(host, contentDOM, readOnly);
}

export function detachHiddenTableWrapper(contentDOM: HTMLElement): void {
  const tableWrapper = getHiddenTableWrapper(contentDOM);
  if (!tableWrapper?.parentElement) return;
  recordHiddenRestore(contentDOM, tableWrapper.parentElement, tableWrapper);
  tableWrapper.remove();
}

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

const MEDIA_CAPTION_HOST_TYPES =
  /*#__PURE__*/
  new Set('image video audio file mediaEmbed'.split(' '));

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
  const restoreParent =
    prevParent && prevParent !== host
      ? prevParent
      : contentDOM.closest?.('[data-widget-key]');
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
  const prevDisplay = contentDOM.style.display;
  const changedDisplay =
    (isCodeHost || host.parentElement?.tagName === 'CODE') &&
    prevDisplay === 'contents';
  if (changedDisplay) setElementDisplay(contentDOM, 'inline');
  syncContentDOMEditable(host, contentDOM, stateRef.current.readOnly);
  const restored = host.isConnected
    ? restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel)
    : false;
  if (
    host.isConnected &&
    (wasEditableFocused || isEditableFocusedElement(editable)) &&
    !stateRef.current.readOnly &&
    editable
  ) {
    const sel = editor.read.selection();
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
        if (prevParent !== host || restored || changedDisplay || !domMatches) {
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
            } else if (domSel) {
              const normRoot = curRoot === 'main' ? undefined : curRoot;
              const slotView = {
                getBlockElement: (idx: number) =>
                  handle
                    ? handle.getBlockElement(idx)
                    : ((editable.children[idx] as HTMLElement | undefined) ??
                      null),
              } as unknown as MountedBlockSlotView;
              const getBlock = (idx: number) =>
                editor.read.blockAt(idx, normRoot);
              const aDom = toDOMPoint(slotView, sel.anchor, null, getBlock);
              const fDom = toDOMPoint(slotView, sel.focus, null, getBlock);
              if (
                aDom &&
                fDom &&
                aDom[0].isConnected &&
                fDom[0].isConnected &&
                editable.contains(aDom[0]) &&
                editable.contains(fDom[0])
              ) {
                const backward = comparePoints(sel.anchor, sel.focus) > 0;
                try {
                  if (
                    !writeEditableDOMSelection(
                      editable,
                      aDom[0],
                      aDom[1],
                      fDom[0],
                      fDom[1],
                      {
                        backward,
                        foreignSurfaces: handle?.foreignSurfaces,
                        resetRanges: true,
                      }
                    )
                  ) {
                    writeDOMSelectionPoints(
                      domSel,
                      aDom[0],
                      aDom[1],
                      fDom[0],
                      fDom[1],
                      { backward, doc: editable.ownerDocument }
                    );
                  }
                } catch {
                  // ignore detached DOM selection write errors
                }
              }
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
      reinsertBeforeSibling(restoreParent, contentDOM, prevNextSibling);
      if (restoreParent.isConnected) {
        restoreDOMSelectionIfDisturbed(
          contentDOM.ownerDocument,
          cleanupSavedSel
        );
      }
    }
  };
}

export function ContentDOMHost({
  contentDOM,
  nodeType,
  path,
}: {
  readonly contentDOM: HTMLElement | null;
  readonly nodeType?: string;
  readonly path?: Path;
}): React.ReactElement | null {
  const hostRef = useRef<HTMLElement | null>(null);
  const readOnly = useContext(PortalReadOnlyContext);
  const editor = useEditor();
  const elementCtx = useContext(ElementContext);
  const effectivePath = path ?? elementCtx?.path;
  const root = elementCtx?.root;
  const stateRef = useRef({ path: effectivePath, readOnly, root });
  const isCodeHost = nodeType === 'codeBlock' || nodeType === 'code_block';

  useLayoutEffect(() => {
    stateRef.current = { path: effectivePath, readOnly, root };
    if (contentDOM) {
      syncContentDOMEditable(hostRef.current, contentDOM, readOnly);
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
  return React.createElement(
    nodeType === 'ul' || nodeType === 'ol' ? 'li' : 'span',
    {
      contentEditable: readOnly ? 'false' : undefined,
      'data-editor-content-host': 'true',
      ref: hostRef,
      style:
        isCodeHost ||
        (nodeType !== undefined && MEDIA_CAPTION_HOST_TYPES.has(nodeType))
          ? undefined
          : { display: 'contents' },
      suppressContentEditableWarning: true,
    }
  );
}

interface ContentBoundarySlotProps {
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

function ContentBoundaryHost(
  props: ContentBoundarySlotProps
): React.ReactElement | null {
  // Registration follows the path and policies. Slot callbacks can read live DOM state.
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

export function StableNodeWrapperProxy({
  __wrapperImpl: Impl,
  ...innerProps
}: any): React.ReactNode {
  return Impl ? Impl(innerProps) : innerProps.children;
}

export const stableContentBoundarySlot = (opts?: ContentBoundarySlotProps) =>
  React.createElement(ContentBoundaryHost, { ...opts });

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

export const isSliceableElement = (
  ch: Element,
  includeWidgetAttr: boolean
): boolean =>
  !isSlicePlaceholder(ch) &&
  (ch.getAttribute('data-editor-node') === 'element' ||
    (includeWidgetAttr &&
      ch.getAttribute('data-editor-widget') === 'element') ||
    ch.hasAttribute('data-widget-key'));

function syncChildrenOrder(
  parent: HTMLElement,
  expected: readonly HTMLElement[],
  removeStalePlaceholders: boolean
): void {
  if (
    parent.children.length === expected.length &&
    expected.every((el, i) => parent.children[i] === el)
  ) {
    return;
  }
  if (removeStalePlaceholders) {
    for (const ch of Array.from(parent.children)) {
      if (
        isSlicePlaceholder(ch) &&
        !expected.includes(ch as HTMLElement) &&
        ch.parentNode === parent
      ) {
        ch.remove();
      }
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
  const getSlicePlaceholder = (child: HTMLElement): HTMLSpanElement => {
    let ph = placeholdersByChild.get(child);
    if (!ph) {
      ph = contentDOM.ownerDocument.createElement('span');
      syncAttrs(ph, [
        ['data-editor-node', 'element'],
        ['data-foreign-surface', 'sliced-slot'],
      ]);
      ph.style.display = 'none';
      placeholdersByChild.set(child, ph);
    }
    return ph;
  };
  const withPreservedSelection = (fn: () => void) => {
    const savedSel = snapshotDOMSelectionInSubtree(contentDOM, state.ordered);
    fn();
    restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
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
              (
                child as { __edLogicalParent?: HTMLElement | null }
              ).__edLogicalParent = slice.logicalParent;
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
                ? [getSlicePlaceholder(child)]
                : []
              : [child]
          ),
          true
        );
      }),
    restore: () =>
      withPreservedSelection(() => {
        state.ordered = state.ordered.filter((ch) =>
          isSliceableElement(ch, true)
        );
        syncChildrenOrder(contentDOM, state.ordered, true);
      }),
    slices,
  };
  host.__edSliceState = state;
  return state;
}

interface ContentDOMSliceHostProps {
  readonly childCount: number;
  readonly childKey?: string;
  readonly contentDOM: HTMLElement | null;
  readonly direct?: boolean;
  readonly from?: number;
  readonly logicalParent?: HTMLElement | null;
  readonly stripNodeKey?: boolean;
  readonly to?: number;
}

export function ContentDOMSliceHost(
  props: ContentDOMSliceHostProps
): React.ReactElement | null {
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
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Only register/unregister slice entry on mount/contentDOM change; next effect updates range fields in place.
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
    entry.stripNodeKey = stripNodeKey ? true : undefined;
    state.reslice();
    // The commit can target a child that was detached until this slice grew.
    if (expanded) {
      const editable = entry.host.closest<HTMLElement>('[data-editor="true"]');
      if (editable && isEditableFocusedElement(editable)) {
        MOUNTED_HANDLE_BY_EDITABLE.get(editable)?.syncSelectionToDOM?.();
      }
    }
  }, [childCount, childKey, contentDOM, from, logicalParent, stripNodeKey, to]);

  if (!contentDOM) return null;
  return createElement('span', {
    ...(direct
      ? { 'data-editor-cell-slice-marker': 'true', style: { display: 'none' } }
      : {
          'data-editor-content-slice': `${from}-${to}`,
          style: { display: 'contents' },
        }),
    ref: hostRef,
  });
}
