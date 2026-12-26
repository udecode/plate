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
import { isVirtualHideSuppressed } from '../dom/selection-writes';
import type {
  EditorDomElement,
  WidgetHoleHooks,
  WidgetHoleTracker,
} from '../dom/types';
import { useEditor } from './context';
import {
  clearAttrs,
  ContentBoundaryOwnerContext,
  ElementContext,
  EXPLICIT_CONTENT_BOUNDARY_DOMS,
  getDocumentSelection,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  type HiddenBoundaryEntry,
  HiddenBoundaryRegistryContext,
  linkWidgetContentDOM,
  MOUNTED_HANDLE_BY_EDITABLE,
  PortalReadOnlyContext,
  restoreDOMSelectionIfDisturbed,
  revealStaticHiddenContentDOM,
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
const MEDIA_CAPTION_HOSTS =
  /*#__PURE__*/
  new Set(['image', 'video', 'audio', 'file', 'mediaEmbed']);
const EMPTY_OWNER_PATH: Path = [];
const HIDDEN_BOUNDARY_RESTORE_INFO =
  /*#__PURE__*/
  new WeakMap<
    HTMLElement,
    {
      readonly nextSibling: ChildNode | null;
      readonly parent: ParentNode;
      readonly target?: HTMLElement;
    }
  >();

const reinsertBefore = (p: ParentNode, t: Node, n: ChildNode | null) =>
  n?.parentNode === p && 'before' in n ? n.before(t) : p.appendChild(t);

const setDisp = (el: HTMLElement, v: string) => {
  el.style.display = v;
};
const isHiddenDetach = (el: HTMLElement) =>
  el.tagName === 'TABLE' && el.parentElement?.hasAttribute(ATTR_WIDGET_KEY);

const recordHiddenRestore = (
  c: HTMLElement,
  host: HTMLElement,
  target: HTMLElement
) => {
  if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(c)) {
    HIDDEN_BOUNDARY_RESTORE_INFO.set(c, {
      nextSibling: target.nextSibling,
      parent: host,
      target,
    });
  }
  linkWidgetContentDOM(c, host);
};

/** Detaches a widget-owned table wrapper while recording restore info. */
export function detachHiddenTableWrapper(contentDOM: HTMLElement): void {
  const p = contentDOM.parentNode;
  if (!(p instanceof HTMLElement && isHiddenDetach(p) && p.parentElement)) {
    return;
  }
  recordHiddenRestore(contentDOM, p.parentElement, p);
  p.remove();
}

/** Detaches a contentDOM for hidden boundaries and restores on release. */
export function retainHiddenContentDOMDetach(
  contentDOM: HTMLElement
): () => void {
  HIDDEN_BOUNDARY_DETACH_COUNTS.set(
    contentDOM,
    (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 0) + 1
  );
  EXPLICIT_CONTENT_BOUNDARY_DOMS.add(contentDOM);
  const rawParent = contentDOM.parentNode;
  const prev = HIDDEN_BOUNDARY_RESTORE_INFO.get(contentDOM);
  if (
    rawParent &&
    !(prev?.target && prev.target === rawParent && !prev.target.parentNode)
  ) {
    const tbl =
      rawParent instanceof HTMLElement && isHiddenDetach(rawParent)
        ? rawParent
        : null;
    const target = tbl ?? contentDOM;
    const host = tbl
      ? tbl.parentElement
      : rawParent instanceof HTMLElement &&
          rawParent.hasAttribute(ATTR_WIDGET_KEY)
        ? rawParent
        : null;
    if (host) recordHiddenRestore(contentDOM, host, target);
    target.remove();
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
    const restore = info?.target ?? contentDOM;
    if (
      !restore.parentNode &&
      !(contentDOM as SlicedContentDOM).__edSliceState?.slices.size &&
      info?.parent instanceof HTMLElement &&
      info.parent.isConnected
    ) {
      reinsertBefore(info.parent, restore, info.nextSibling);
    }
  };
}

/** Props for mounting a native editable contentDOM inside a React widget. */
export interface ContentHoleProps {
  readonly contentDOM: HTMLElement | null;
  readonly nodeType?: string;
  readonly path?: Path;
  readonly readOnly?: boolean;
  readonly root?: string;
}

/** Reparents a native editable contentDOM into a React widget slot. */
export function ContentHole({
  contentDOM,
  nodeType,
  path,
  readOnly: roProp,
  root: rootProp,
}: ContentHoleProps): React.ReactElement | null {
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
    const prevParent = contentDOM.parentNode;
    const prevNext = contentDOM.nextSibling;
    const wHost =
      getAttr(contentDOM, ATTR_WIDGET_CONTENT) === 'true'
        ? ((contentDOM as LogicalEl).__edLogicalParent ??
          contentDOM.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`) ??
          host.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`))
        : null;
    const inStatic = Boolean(
      wHost &&
      prevParent instanceof HTMLElement &&
      prevParent.closest('[data-widget-static="true"]')
    );
    const restoreParent = inStatic
      ? wHost
      : prevParent && prevParent !== host
        ? prevParent
        : wHost;
    const restoreNext = inStatic ? null : prevNext;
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
      restoreParent.hasAttribute(ATTR_WIDGET_KEY)
    ) {
      linkWidgetContentDOM(contentDOM, restoreParent);
    }
    if (prevParent !== host) host.appendChild(contentDOM);
    revealStaticHiddenContentDOM(contentDOM, true);
    const prevDisp = contentDOM.style.display;
    const changedDisp =
      (isCode || host.parentElement?.tagName === 'CODE') &&
      prevDisp === 'contents';
    if (changedDisp) setDisp(contentDOM, 'inline');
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
      if (changedDisp) setDisp(contentDOM, prevDisp);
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
        reinsertBefore(restoreParent, contentDOM, restoreNext);
        if (restoreParent.isConnected) {
          restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, snap);
        }
      }
    };
  }, [contentDOM, editor, isCode]);

  if (!contentDOM) return null;
  const isTbody = contentDOM.tagName === 'TBODY';
  const isInline =
    nodeType !== undefined && editor.state.schema.isInline(nodeType);
  const useBlock =
    !isTbody &&
    !isInline &&
    !keepsIOSWidgetContents(nodeType, 'content') &&
    isIOSBrowser(contentDOM.ownerDocument);
  const style = isTbody
    ? { display: 'contents' }
    : isCode || (nodeType !== undefined && MEDIA_CAPTION_HOSTS.has(nodeType))
      ? undefined
      : { display: useBlock ? 'block' : 'contents' };
  const Tag = isTbody
    ? 'table'
    : nodeType === 'ul' || nodeType === 'ol'
      ? 'li'
      : 'span';
  return (
    <Tag
      ref={hostRef as React.Ref<never>}
      style={style}
      contentEditable={readOnly ? 'false' : undefined}
      data-editor-content-host="true"
      suppressContentEditableWarning
    />
  );
}

/** Resolves the tbody or content container inside a table host element. */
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

/** Props for declaring an explicit mount or hidden coverage boundary. */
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

/** Renders a mountable or hidden content coverage boundary for a node. */
export function ContentBoundaryHost(
  props: ContentBoundaryProps
): React.ReactElement | null {
  'use no memo';
  const registry = useContext(HiddenBoundaryRegistryContext);
  const ownerCtx = useContext(ContentBoundaryOwnerContext);
  const onMatRef = useRef(props.onMaterialize);
  useLayoutEffect(() => {
    onMatRef.current = props.onMaterialize;
  });
  const hidden = props.mounted === false;
  const hiddenDom = hidden ? (ownerCtx?.contentDOM ?? null) : null;
  useLayoutEffect(
    () => (hiddenDom ? retainHiddenContentDOMDetach(hiddenDom) : undefined),
    [hiddenDom]
  );
  const ownerPath = ownerCtx?.ownerPath ?? EMPTY_OWNER_PATH;
  const isChild = (props.scope?.type ?? 'self') === 'children';
  const maxIdx = Math.max(0, (ownerCtx?.childCount ?? 0) - 1);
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
      ownerPath,
      registry,
      selectionPolicy,
      toIdx,
    ]
  );

  if (hidden) {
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
      typeof props.renderPlaceholder === 'function'
        ? props.renderPlaceholder()
        : null
    );
  }
  if (props.children !== undefined) {
    return createElement(Fragment, null, props.children);
  }
  return isChild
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

interface SlicedEntry {
  childKey?: string;
  from: number;
  readonly host: HTMLElement;
  logicalParent?: HTMLElement | null;
  stripNodeKey?: boolean;
  to: number;
}
interface SlicedState {
  ordered: HTMLElement[];
  readonly reslice: () => void;
  readonly restore: () => void;
  readonly slices: Set<SlicedEntry>;
}

const isSlicePh = (ch: Element) =>
  getAttr(ch, 'data-foreign-surface') === 'sliced-slot';
const isSliceable = (ch: Element, withW: boolean) =>
  !isSlicePh(ch) &&
  (getAttr(ch, ATTR_NODE) === 'element' ||
    (withW && getAttr(ch, 'data-editor-widget') === 'element') ||
    hasAttr(ch, ATTR_WIDGET_KEY));

function syncOrder(p: HTMLElement, expected: readonly HTMLElement[]) {
  if (
    p.children.length === expected.length &&
    expected.every((el, i) => p.children[i] === el)
  ) {
    return;
  }
  for (const ch of [...p.children]) {
    if (isSlicePh(ch) && !expected.includes(ch as HTMLElement)) ch.remove();
  }
  for (const ch of expected) {
    if (ch !== p && !ch.contains(p)) p.appendChild(ch);
  }
}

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
          const isW =
            p instanceof HTMLElement && p.hasAttribute(ATTR_WIDGET_KEY);
          if (p && (isW || hasAttr(contentDOM, ATTR_WIDGET_CONTENT))) {
            if (isW) recordHiddenRestore(contentDOM, p, contentDOM);
            else if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
              HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
                nextSibling: contentDOM.nextSibling,
                parent: p,
              });
            }
            contentDOM.remove();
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
            for (const c of desired) {
              if (c !== s.host && !c.contains(s.host)) s.host.appendChild(c);
            }
          }
        }
        syncOrder(
          contentDOM,
          state.ordered.flatMap((c) =>
            claimed.has(c) ? (slices.size ? [getPh(c)] : []) : [c]
          )
        );
      }),
    restore: () =>
      keepSel(() => {
        state.ordered = state.ordered.filter((c) => isSliceable(c, true));
        syncOrder(contentDOM, state.ordered);
      }),
    slices,
  };
  return (host.__edSliceState = state);
}

/** Projects a slice of native block children into a React container. */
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
    entryRef.current = { contentDOM, entry, state };
    return () => {
      if (entryRef.current?.entry === entry) entryRef.current = null;
      state.slices.delete(entry);
      state.reslice();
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

const isLogicallyConnected = (el: HTMLElement) => {
  for (let c: HTMLElement | null | undefined = el, d = 0; c && d < 64; d += 1) {
    if (c.isConnected) return true;
    c = c.parentElement ?? (c as LogicalEl).__edLogicalParent;
  }
  return false;
};

function extractContainers(w: EditorDomElement) {
  const parts = extractWidgetParts(w);
  let { contentDOM } = parts;
  const { portalEl } = parts;
  if (!contentDOM) {
    const t = w.__edWidgetContent;
    if (
      t &&
      (w.contains(t) ||
        ((t as LogicalEl).__edLogicalParent === w &&
          (t.isConnected ||
            (isLogicallyConnected(w) &&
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

function ensureNativeVoidSpacer(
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
      !(ch.nodeType === 1 && hasAttr(ch as Element, 'data-editor-slot'))
    ) {
      safeRemoveNode(ch);
    }
  }
  if (!host) el.prepend((host = createEmptyTextSpan(doc, { text: '' })));
  if (!isInline && !el.lastElementChild?.hasAttribute('data-editor-slot')) {
    const end = doc.createElement('span');
    syncAttrs(end, [
      ['data-editor-slot', 'end'],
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
  if (!c || !p.contains(c) || hasAttr(p, 'data-widget-static')) return;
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

/** Native widget hole hooks shared by React node views and table views. */
export const nativeWidgetHostHooks: Partial<WidgetHoleHooks> = {
  adoptElement({ el, node, resolveKey, widget }) {
    if (widget && el.__edKey != null) {
      const key = String(el.__edKey);
      if (
        extractContainers(el).portalEl.querySelector(
          `[${ATTR_NODE_KEY}="${key}"]:not([data-editor-node="text"])`
        )
      ) {
        clearAttrs(el, [ATTR_NODE_KEY, ATTR_NODE, 'data-node-key']);
      }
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
  canCrossStaticWidget,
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
          if (swap && !hasAttr(cached, 'data-widget-static')) {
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
  ensureVoidSpacer: ensureNativeVoidSpacer,
  isStaticNodeHidden: isStaticWidgetNodeHidden,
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
  resolveStaticTextPoint: resolveStaticWidgetTextPoint,
  resolveVisibleStaticPoint,
  stripHostChildren,
  stripPortalText,
  syncContentReadOnly: syncReactWidgetContentReadOnly,
  syncStaticWidgetNav,
};
