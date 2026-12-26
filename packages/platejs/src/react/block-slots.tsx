import React, {
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  childrenGet,
  type CompiledSchema,
  defineFacet,
  type Descendant,
  domElementSpecFacet,
  type DOMElementSpecHint,
  DOMHostPort,
  domLeafSpecFacet,
  type Editor,
  type ElementNode,
  type Facet,
  getEditableElement,
  isElementNode,
  isTextNode,
  type NodeKey,
  nodeKey as plateNodeKey,
  type Path,
  pathStartsWith,
  type Plugin,
  pluginElementType,
  type Precedence,
  provide,
  selectionGet,
} from '../core';
import type { BlockProps, TileAttrValue, TileSpec } from '../core/contracts';
import { getOrInit, isFunction, isObj, isString } from '../core/plugin-utils';
import { reviveEditorView } from '../core/view-local-ports';
import type { DOMSlot } from '../dom/contracts';
import {
  ATTR_CE,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  elOf,
  getAttr,
  hasAttr,
  isIdleEl,
  isTextDOM,
  isWidgetHost,
} from '../dom/dom-tree';
import { getMountedViewsForEditor } from '../dom/drag-registry';
import {
  isEditableFocusedElement,
  syncContentDOMEditable,
} from '../dom/editing-host';
import {
  createMinimalHoleTracker,
  extractWidgetParts,
  findWidgetChild,
} from '../dom/hole-tracker.internal';
import { inputFeatures } from '../dom/input/features';
import { hasScrollY, SCROLL_Y, scrollable } from '../dom/mount-scroll';
import { observePrintMedia } from '../dom/observer';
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
import {
  isEventOwnedByEditable,
  notifyRootFocusListeners,
  registerMountedRootEditable,
} from '../dom/roots/state';
import { setRuntimeStyle } from '../dom/runtime-styles';
import { isVirtualHideSuppressed } from '../dom/selection-writes';
import type {
  EditorDomElement,
  WidgetHoleHooks,
  WidgetHoleTracker,
} from '../dom/types';
import {
  collectPluginSlotComponents,
  EditorContext,
  EditorPresentationContext,
  subscribeCaretView,
  useEditor,
} from './context';
import type {
  BlockControlSlotSpec,
  BlockViewSpec,
  DefineBlockViewFn,
  DefineMarkViewFn,
  MarkViewSpec as ContractMarkViewSpec,
} from './contracts';
import { findScrollContainer, NOOP } from './dom-state';
import {
  clearAttrs,
  ContentBoundaryOwnerContext,
  type EditableChromeAdapter,
  ElementContext,
  EXPLICIT_CONTENT_BOUNDARY_DOMS,
  getDocumentSelection,
  getPathSelectionKind,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  type HiddenBoundaryEntry,
  HiddenBoundaryRegistryContext,
  isTargetInEl,
  linkWidgetContentDOM,
  MOUNTED_HANDLE_BY_EDITABLE,
  notifySetSafe,
  PortalReadOnlyContext,
  restoreDOMSelectionIfDisturbed,
  revealStaticHiddenContentDOM,
  snapshotDOMSelectionInSubtree,
  subscribeSet,
  syncAttr,
  syncAttrs,
} from './plate-view-shared';
import {
  canCrossStaticWidget,
  isStaticWidgetNodeHidden,
  resolveStaticWidgetTextPoint,
  resolveVisibleStaticPoint,
  syncReactWidgetContentReadOnly,
  syncStaticWidgetNav,
} from './static-widget';
import { withViewFacetKind } from './view-facet-kind';
import { isReactOwnedDomNode } from './widget-host';
import { getPortalContainerId, WidgetErrorBoundary } from './widget-portals';
import { isSelectionInTargetRoot } from './widget-subscriptions';

type AnySpec = BlockViewSpec<any>;
type MountedBlock = {
  readonly element: HTMLElement;
  readonly key: NodeKey;
  readonly node: ElementNode;
  readonly path: Path;
  readonly spec: AnySpec;
};
type ActiveSlot = {
  readonly entry: MountedBlock;
  readonly id: string;
  readonly selected: boolean;
  readonly slotSpec: BlockControlSlotSpec<any>;
};
type LogicalEl = HTMLElement & { __edLogicalParent?: HTMLElement | null };
type RestoreInfo = {
  readonly nextSibling: ChildNode | null;
  readonly parent: ParentNode;
  readonly target?: HTMLElement;
};
type SlicedEntry = {
  childKey?: string;
  from: number;
  readonly host: HTMLElement;
  logicalParent?: HTMLElement | null;
  stripNodeKey?: boolean;
  to: number;
};
type SlicedState = {
  ordered: HTMLElement[];
  readonly reslice: () => void;
  readonly restore: () => void;
  readonly slices: Set<SlicedEntry>;
};

const SLOT_ATTR = 'data-editor-slot';
const ANCHORS =
  /*#__PURE__*/
  new WeakMap<
    HTMLElement,
    { readonly byName: Map<string, HTMLSpanElement>; readonly slot: DOMSlot }
  >();
const HIDDEN_RESTORE =
  /*#__PURE__*/
  new WeakMap<HTMLElement, RestoreInfo>();
const MEDIA_HOSTS =
  /*#__PURE__*/
  new Set(['image', 'video', 'audio', 'file', 'mediaEmbed']);
const EMPTY: readonly ActiveSlot[] = [];
const EMPTY_PATH: Path = [];
const EMPTY_SLOTS = [[], [], [], []] as const;

const isAnchor = (n: Node | null) =>
  Boolean(n?.nodeType === 1 && hasAttr(n as Element, SLOT_ATTR));
const slotId = (k: NodeKey, n: string) => `${String(k)}::${n}`;
const findBound = (el: HTMLElement, pos: string, last = false) =>
  [...el.children][last ? 'findLast' : 'find'](
    (c) => getAttr(c, SLOT_ATTR) === pos
  ) ?? null;
const reinsert = (p: ParentNode, t: Node, n: ChildNode | null) =>
  n?.parentNode === p && 'before' in n ? n.before(t) : p.appendChild(t);
const isHiddenTbl = (el: HTMLElement) =>
  el.tagName === 'TABLE' && el.parentElement?.hasAttribute(ATTR_WIDGET_KEY);
const setElDisplay = (el: HTMLElement, v: string) => {
  el.style.display = v;
};

const toDomAttrs = (attrs?: Readonly<Record<string, TileAttrValue>>) => {
  if (!attrs) return undefined;
  const out = Object.entries(attrs).flatMap(([k, v]) =>
    v !== undefined && v !== false ? [[k, v === true ? '' : String(v)]] : []
  );
  return out.length ? Object.fromEntries(out) : undefined;
};
const pickTile = (s: {
  readonly attrs?: Readonly<Record<string, TileAttrValue>>;
  readonly className?: string;
  readonly style?: TileSpec['style'];
  readonly tag: string;
}) => {
  const attrs = toDomAttrs(s.attrs);
  return {
    ...(attrs && { attrs }),
    ...(s.className && { className: s.className }),
    ...(s.style && { style: s.style }),
    tag: s.tag,
  };
};
const tileToHint = (spec: TileSpec, foreign?: boolean): DOMElementSpecHint => ({
  ...pickTile(spec),
  ...(foreign && { foreignSurface: 'foreign-widget' as const }),
  ...(Boolean(spec.void || foreign) && { void: true }),
  ...(spec.wrappers?.length && { wrappers: spec.wrappers.map(pickTile) }),
});

function createDOMSlot(
  element: HTMLElement,
  after: ChildNode | null = null,
  before: ChildNode | null = null
): DOMSlot {
  const lead = () =>
    ANCHORS.has(element) ? findBound(element, 'before', true) : after;
  const trail = () =>
    ANCHORS.has(element) ? findBound(element, 'after') : before;
  return {
    get after() {
      return lead();
    },
    get before() {
      return trail();
    },
    element,
    getFirstChild() {
      const t = trail();
      let c = lead()?.nextSibling ?? element.firstChild;
      while (c && c !== t && isAnchor(c)) c = c.nextSibling;
      return c === t ? null : c;
    },
    insertChild(node, ref) {
      const t = trail();
      const target =
        ref?.parentNode === element
          ? ref
          : t?.parentNode === element
            ? t
            : null;
      if (target) target.before(node);
      else element.append(node);
    },
    removeChild(node) {
      if (node.parentNode === element && !isAnchor(node) && 'remove' in node) {
        node.remove();
      }
    },
  };
}

function ensureAnchor(el: HTMLElement, spec: BlockControlSlotSpec<any>) {
  const g = getOrInit(ANCHORS, el, () => ({
    byName: new Map(),
    slot: createDOMSlot(el),
  }));
  const cur = g.byName.get(spec.name);
  if (cur?.parentNode === el) return [cur, g.slot] as const;
  const span = el.ownerDocument.createElement('span');
  span.contentEditable = 'false';
  syncAttrs(span, [
    [SLOT_ATTR, spec.position],
    ['data-foreign-surface', 'block-slot'],
    ['data-block-slot-name', spec.name],
  ]);
  if (spec.position === 'before') {
    const prev = findBound(el, 'before', true);
    if (prev) prev.after(span);
    else el.prepend(span);
  } else if (spec.position === 'after') {
    const ov = findBound(el, 'overlay');
    if (ov) ov.before(span);
    else el.append(span);
  } else {
    span.style.cssText = 'position:relative;user-select:none';
    el.append(span);
  }
  g.byName.set(spec.name, span);
  return [span, g.slot] as const;
}

function releaseAnchor(el: HTMLElement, name: string) {
  const g = ANCHORS.get(el);
  const span = g?.byName.get(name);
  if (!g || !span) return;
  const hadFocus = Boolean(
    el.ownerDocument.activeElement &&
    span.contains(el.ownerDocument.activeElement)
  );
  g.byName.delete(name);
  span.remove();
  if (!g.byName.size) ANCHORS.delete(el);
  if (hadFocus) {
    el.closest<HTMLElement>('[data-editor="true"]')?.focus({
      preventScroll: true,
    });
  }
}

/** Defines a frozen zero-fiber block view with shell and island slots. */
export const defineBlockView: DefineBlockViewFn = <
  TProps extends BlockProps = BlockProps,
>(
  spec: BlockViewSpec<TProps>
): BlockViewSpec<TProps> => {
  if (!spec.type || typeof spec.shell !== 'function') {
    throw new Error('defineBlockView() requires `type` and `shell`.');
  }
  return Object.freeze({
    ...spec,
    ...(spec.slots && {
      slots: Object.freeze(spec.slots.map((s) => Object.freeze({ ...s }))),
    }),
  });
};

/** Defines a frozen declarative mark view rendered directly in DOM. */
export const defineMarkView: DefineMarkViewFn = (spec) => {
  if (!spec.mark || !spec.tag) {
    throw new Error('defineMarkView() requires `mark` and `tag`.');
  }
  return Object.freeze({ ...spec });
};

export const isBlockViewSpec = (v: unknown): v is AnySpec =>
  isObj(v) && isFunction((v as { readonly shell?: unknown }).shell);
export const isContractMarkViewSpec = (v: unknown): v is ContractMarkViewSpec =>
  isObj(v) && isString((v as { readonly tag?: unknown }).tag);

const SlotIslandBody = ({
  entry,
  readOnly,
  selected,
  slot,
  slotSpec,
}: Readonly<{
  entry: MountedBlock;
  readOnly: boolean;
  selected: boolean;
  slot: DOMSlot;
  slotSpec: BlockControlSlotSpec<any>;
}>): ReactNode =>
  slotSpec.render({
    key: entry.key,
    props: entry.node,
    readOnly,
    selected,
    slot,
  }) as ReactNode;

function SlotIslandPortal({
  editable,
  entry,
  readOnly,
  selected,
  slotSpec,
}: ActiveSlot & {
  readonly editable: HTMLElement;
  readonly readOnly: boolean;
}): ReactNode {
  const [anchor, slot] = ensureAnchor(entry.element, slotSpec);
  useLayoutEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !ev.defaultPrevented) {
        // native-override: Escape inside a block island returns focus to the editor shell instead of blurring
        ev.preventDefault();
        editable.focus({ preventScroll: true });
      }
    };
    anchor.addEventListener('keydown', onKey);
    return () => {
      anchor.removeEventListener('keydown', onKey);
      releaseAnchor(entry.element, slotSpec.name);
    };
  }, [anchor, editable, entry.element, slotSpec.name]);
  return createPortal(
    createElement(
      WidgetErrorBoundary,
      null,
      createElement(SlotIslandBody, {
        entry,
        readOnly,
        selected,
        slot,
        slotSpec,
      })
    ),
    anchor,
    `${String(entry.key)}:${slotSpec.name}:${getPortalContainerId(anchor)}`
  );
}

function createBlockSlotStore() {
  const activated = new Set<string>();
  const visible = new Set<NodeKey>();
  const ls = new Set<() => void>();
  let byEl = new Map<HTMLElement, MountedBlock>();
  let snap: readonly ActiveSlot[] = EMPTY;
  return {
    attach(
      elRoot: HTMLElement,
      ed: Editor,
      r: string | undefined,
      raw: ReadonlyMap<string, AnySpec>
    ) {
      const ac = new AbortController();
      const obs = new Set<HTMLElement>();
      const byType = new Map(raw);
      for (const [k, s] of raw) {
        const t = pluginElementType(ed, k);
        if (t && !byType.has(t)) byType.set(t, s);
      }
      const emit = () => {
        const sel = selectionGet(ed);
        const next: ActiveSlot[] = [];
        for (const entry of byEl.values()) {
          const selected = Boolean(getPathSelectionKind(sel, entry.path, r));
          for (const slotSpec of entry.spec.slots ?? []) {
            const id = slotId(entry.key, slotSpec.name);
            const m = slotSpec.activation;
            if (
              m === 'eager' ||
              (m === 'visible' && (visible.has(entry.key) || selected)) ||
              (m === 'interact' && (activated.has(id) || selected))
            ) {
              next.push({ entry, id, selected, slotSpec });
            }
          }
        }
        snap = next.length ? next : EMPTY;
        notifySetSafe(ls);
      };
      const IO =
        elRoot.ownerDocument.defaultView?.IntersectionObserver ??
        (typeof IntersectionObserver !== 'undefined'
          ? IntersectionObserver
          : undefined);
      const io = IO
        ? new IO(
            (es) => {
              let dirty = false;
              for (const e of es) {
                const k = byEl.get(e.target as HTMLElement)?.key;
                if (
                  k !== undefined &&
                  (e.isIntersecting ? !visible.has(k) : visible.delete(k))
                ) {
                  if (e.isIntersecting) visible.add(k);
                  dirty = true;
                }
              }
              if (dirty) emit();
            },
            { rootMargin: '200px 0px' }
          )
        : null;
      const sync = () => {
        byEl = new Map();
        const byKey = new Map<string, HTMLElement>();
        const byNode = new Map<ElementNode, HTMLElement>();
        for (const el of elRoot.querySelectorAll<HTMLElement>(
          `[${ATTR_NODE}="element"]`
        )) {
          if (el.closest('[data-editor="true"]') !== elRoot) continue;
          const t = getAttr(el, ATTR_TYPE);
          if (t && !byType.has(t)) continue;
          const k = getAttr(el, ATTR_NODE_KEY);
          if (k) byKey.set(k, el);
          const n = (el as { readonly __edNode?: ElementNode }).__edNode;
          if (n) byNode.set(n, el);
        }
        const sel = selectionGet(ed);
        const keep = new Set<HTMLElement>();
        const live = new Set<NodeKey>();
        const walk = (nodes: readonly Descendant[], pre: Path) => {
          nodes.forEach((n, i) => {
            if (!isElementNode(n)) return;
            const path = [...pre, i];
            const spec = byType.get(n.type);
            if (spec?.slots?.length) {
              const key = plateNodeKey(ed, n, r);
              const el =
                byNode.get(n) ??
                (key !== null ? byKey.get(String(key)) : undefined);
              if (key !== null && el) {
                live.add(key);
                byEl.set(el, { element: el, key, node: n, path, spec });
                const isSel = Boolean(getPathSelectionKind(sel, path, r));
                for (const s of spec.slots) {
                  if (s.activation === 'visible') {
                    if (!io) visible.add(key);
                    else {
                      keep.add(el);
                      if (!obs.has(el)) {
                        io.observe(el);
                        obs.add(el);
                      }
                    }
                  }
                  if (isSel && s.activation === 'interact') {
                    activated.add(slotId(key, s.name));
                  }
                }
              }
            }
            if (!spec?.foreign && n.children.length) walk(n.children, path);
          });
        };
        walk(childrenGet(ed, r), []);
        for (const el of [...obs]) {
          if (!keep.has(el)) {
            io?.unobserve(el);
            obs.delete(el);
          }
        }
        for (const k of [...visible]) if (!live.has(k)) visible.delete(k);
        emit();
      };
      sync();
      const onInteract = (e: Event) => {
        let dirty = false;
        for (
          let cur = elOf(e.target);
          cur && cur !== elRoot;
          cur = cur.parentElement
        ) {
          const entry = byEl.get(cur);
          for (const s of entry?.spec.slots ?? []) {
            if (entry && s.activation === 'interact') {
              const id = slotId(entry.key, s.name);
              if (!activated.has(id)) {
                activated.add(id);
                dirty = true;
              }
            }
          }
        }
        if (dirty) emit();
      };
      for (const ev of ['pointerover', 'focusin', 'pointerdown', 'keydown']) {
        elRoot.addEventListener(ev, onInteract, {
          capture: true,
          signal: ac.signal,
        });
      }
      const unsub = ed.subscribeCommit(
        (c) =>
          (c.docChanged ||
            c.selectionChanged ||
            c.sessionSwapped ||
            c.kitChanged) &&
          sync()
      );
      return () => {
        ac.abort();
        unsub();
        io?.disconnect();
        obs.clear();
        byEl.forEach((e) =>
          e.spec.slots?.forEach((s) => releaseAnchor(e.element, s.name))
        );
        byEl.clear();
      };
    },
    getServerSnapshot: () => EMPTY,
    getSnapshot: () => snap,
    subscribe: (fn: () => void) => subscribeSet(ls, fn),
  };
}

function BlockSlotPortals({
  editable,
  editor,
  readOnly,
  root,
  specs,
}: Readonly<{
  editable: HTMLElement;
  editor: Editor;
  readOnly: boolean;
  root?: string;
  specs: ReadonlyMap<string, AnySpec>;
}>): ReactNode {
  const [store] = useState(createBlockSlotStore);
  const slots = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot
  );
  useLayoutEffect(
    () => store.attach(editable, editor, root, specs),
    [editable, editor, root, specs, store]
  );
  return slots.length
    ? createElement(
        Fragment,
        null,
        ...slots.map((s) =>
          createElement(SlotIslandPortal, {
            ...s,
            editable,
            key: s.id,
            readOnly,
          })
        )
      )
    : null;
}

const blockViewFacet: Facet<AnySpec, ReadonlyMap<string, AnySpec>> =
  /*#__PURE__*/
  withViewFacetKind(
    /*#__PURE__*/
    defineFacet<AnySpec, ReadonlyMap<string, AnySpec>>(
      'platejs/react:blockView',
      (entries) => new Map(entries.map((e) => [e.type, e]))
    ),
    (entries: ReadonlyMap<string, AnySpec>, ctx, editor) => {
      let hasSlots = false;
      const resolved = new Map<string, AnySpec>();
      for (const [t, spec] of entries) {
        const elType = editor ? pluginElementType(editor, t) || t : t;
        resolved.set(elType, spec);
        ctx.dom[elType] = (n: BlockProps) =>
          tileToHint(spec.shell(n), spec.foreign);
        if (spec.slots?.length) hasSlots = true;
      }
      if (hasSlots) {
        ctx.portals.push((p) =>
          createElement(BlockSlotPortals, {
            ...p,
            key: 'block-slots',
            specs: resolved,
          })
        );
      }
    }
  );

export function blockViewPlugin<TProps extends BlockProps = BlockProps>(
  raw: BlockViewSpec<TProps>,
  options?: { readonly precedence?: Precedence }
): Plugin {
  const spec = defineBlockView(raw);
  const domSpec = provide(
    domElementSpecFacet,
    {
      renderer: (n) =>
        tileToHint(spec.shell(n as unknown as TProps), spec.foreign),
      type: spec.type,
    },
    options
  );
  return !spec.slots?.length && !spec.foreign
    ? domSpec
    : [domSpec, provide(blockViewFacet, spec, options)];
}

export function markViewContractPlugin(
  raw: ContractMarkViewSpec,
  options?: { readonly precedence?: Precedence }
): Plugin {
  const spec = defineMarkView(raw);
  const attrs = toDomAttrs(spec.attrs);
  const tagSpec =
    attrs || spec.className
      ? {
          ...(attrs && { attrs }),
          ...(spec.className && { className: spec.className }),
          tag: spec.tag,
        }
      : spec.tag;
  return provide(
    domLeafSpecFacet,
    (marks) =>
      marks[spec.mark] == null || marks[spec.mark] === false
        ? {}
        : { tags: [tagSpec] },
    options
  );
}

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
  linkWidgetContentDOM(contentDOM, parent as HTMLElement);
};

export function detachHiddenTableWrapper(contentDOM: HTMLElement): void {
  const p = contentDOM.parentElement;
  if (contentDOM.tagName !== 'TBODY' || !p?.parentElement || !isHiddenTbl(p)) {
    return;
  }
  recordRestore(contentDOM, p.parentElement, p);
  p.remove();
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
    target.remove();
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
      hasAttr(restoreParent, ATTR_WIDGET_KEY)
    ) {
      linkWidgetContentDOM(contentDOM, restoreParent);
    }
    if (prevParent !== host) createDOMSlot(host).insertChild(contentDOM, null);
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
        reinsert(restoreParent, contentDOM, restoreNext);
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

export interface SlotBoundaryProps {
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

export function SlotBoundary(props: SlotBoundaryProps): ReactElement | null {
  'use no memo';
  const registry = useContext(HiddenBoundaryRegistryContext);
  const owner = useContext(ContentBoundaryOwnerContext);
  const onMatRef = useRef(props.onMaterialize);
  useLayoutEffect(() => {
    onMatRef.current = props.onMaterialize;
  });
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
      : (owner?.wrappedContentSlot ?? null);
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
    for (const ch of [...contentDOM.children]) {
      if (isSlicePh(ch) && !expected.includes(ch as HTMLElement)) ch.remove();
    }
    for (const ch of expected) {
      if (ch !== contentDOM && !ch.contains(contentDOM)) {
        contentDOM.appendChild(ch);
      }
    }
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
  return contentDOM ? (
    <span
      data-editor-content-slice="true"
      ref={hostRef}
      style={{ display: direct ? 'none' : 'contents' }}
    />
  ) : null;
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

export const nativeWidgetHostHooks: Partial<WidgetHoleHooks> = {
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
  canCrossStaticWidget,
  isStaticNodeHidden: isStaticWidgetNodeHidden,
  resolveStaticTextPoint: resolveStaticWidgetTextPoint,
  resolveVisibleStaticPoint,
  stripHostChildren,
  stripPortalText,
  syncContentReadOnly: syncReactWidgetContentReadOnly,
  syncStaticWidgetNav,
};

const PH_STYLE: React.CSSProperties = {
  display: 'block',
  left: 0,
  maxWidth: '100%',
  overflowWrap: 'break-word',
  pointerEvents: 'none',
  position: 'absolute',
  right: 0,
  textDecoration: 'none',
  top: 0,
  userSelect: 'none',
  width: '100%',
};
const BLOCK_STYLE: React.CSSProperties = {
  display: 'block',
  inlineSize: '100%',
  maxInlineSize: '100%',
  verticalAlign: 'top',
};
const findPh = (r: HTMLElement | null) =>
  r?.querySelector<HTMLElement>('[data-editor-placeholder="true"]') ?? null;
const renderPh = (
  render: (props: any) => ReactNode,
  ref: (el: HTMLElement | null) => void,
  children: string
) =>
  render({
    attributes: {
      'aria-hidden': true,
      contentEditable: false,
      'data-editor-placeholder': true,
      ref,
      style: PH_STYLE,
      suppressContentEditableWarning: true,
    },
    children,
  });

export const defaultRenderPlaceholder = ({
  attributes,
  children,
}: Readonly<{
  attributes?: Record<string, unknown>;
  children?: ReactNode;
}>): ReactElement =>
  createElement(
    'span',
    { ...attributes, style: { ...(attributes?.style as any), opacity: 0.333 } },
    children
  );

function attachPhMeasure(
  host: HTMLElement | null,
  el: HTMLElement | null,
  disabled?: boolean
) {
  if (!host || !el || disabled) return null;
  const { minHeight } = host.style;
  const measure = () => {
    const { height } = el.getBoundingClientRect();
    const css = host.ownerDocument.defaultView?.getComputedStyle(host);
    const pad =
      css?.boxSizing === 'border-box'
        ? (Number.parseFloat(css.paddingTop) || 0) +
          (Number.parseFloat(css.paddingBottom) || 0)
        : 0;
    host.style.minHeight = height > 0 ? `${height + pad}px` : minHeight;
  };
  measure();
  const RO = el.ownerDocument?.defaultView?.ResizeObserver ?? ResizeObserver;
  const ro = typeof RO === 'function' ? new RO(measure) : null;
  ro?.observe(el);
  return () => {
    ro?.disconnect();
    host.style.minHeight = minHeight;
  };
}

function usePhMeasure(
  hostRef: React.RefObject<HTMLElement | null>,
  disabled?: boolean
) {
  const stopRef = useRef<(() => void) | null>(null);
  const detach = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
  }, []);
  const attach = useCallback(
    (el: HTMLElement | null) => {
      detach();
      stopRef.current = attachPhMeasure(hostRef.current, el, disabled);
    },
    [detach, disabled, hostRef]
  );
  return [attach, detach, stopRef] as const;
}

export function PlaceholderPortalWrapper({
  children,
  disableDefaultStyles,
  placeholder,
  renderPlaceholder,
  showPlaceholder,
}: Readonly<{
  children?: ReactNode;
  disableDefaultStyles?: boolean;
  placeholder?: string;
  renderPlaceholder: (props: any) => ReactNode;
  showPlaceholder: boolean;
}>) {
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const ancRef = useRef<HTMLSpanElement | null>(null);
  const [attach, detach, stopRef] = usePhMeasure(boxRef, disableDefaultStyles);
  useLayoutEffect(() => {
    if (!showPlaceholder) {
      detach();
      return undefined;
    }
    const found = !stopRef.current && findPh(ancRef.current);
    if (found) attach(found);
    return detach;
  }, [
    attach,
    detach,
    disableDefaultStyles,
    placeholder,
    showPlaceholder,
    stopRef,
  ]);
  const flag = showPlaceholder ? 'true' : undefined;
  return (
    <span
      data-editor-placeholder-container={flag}
      ref={boxRef}
      style={BLOCK_STYLE}
    >
      <span
        data-editor-placeholder-anchor={flag}
        ref={ancRef}
        style={{ ...BLOCK_STYLE, position: 'relative' }}
      >
        {children}
        {showPlaceholder && placeholder ? (
          <span
            contentEditable={false}
            data-foreign-surface="placeholder"
            style={{
              display: 'contents',
              pointerEvents: 'none',
              userSelect: 'none',
            }}
            suppressContentEditableWarning
          >
            {renderPh(renderPlaceholder, attach, placeholder)}
          </span>
        ) : null}
      </span>
    </span>
  );
}

function NativeBlockPlaceholderPortal({
  attachKey,
  disableDefaultStyles,
  editable,
  placeholder,
  renderPlaceholder,
}: Readonly<{
  attachKey?: string | number;
  disableDefaultStyles?: boolean;
  editable: HTMLElement;
  placeholder: string;
  renderPlaceholder: (props: any) => ReactNode;
}>) {
  const host = useMemo(() => {
    const el = editable.ownerDocument.createElement('span');
    el.contentEditable = 'false';
    syncAttrs(el, [
      ['data-editor-placeholder-anchor', 'true'],
      ['data-foreign-surface', 'placeholder'],
    ]);
    el.style.cssText =
      'display:block;pointer-events:none;position:absolute;user-select:none';
    return el;
  }, [editable]);
  const blockRef = useRef<HTMLElement | null>(null);
  const [attach, detach] = usePhMeasure(blockRef, disableDefaultStyles);
  useLayoutEffect(() => {
    const first =
      editable.querySelector<HTMLElement>(
        ':scope > [data-editor-node="element"],:scope > [data-editor-widget="element"]'
      ) ??
      (editable.firstElementChild instanceof HTMLElement
        ? editable.firstElementChild
        : null);
    if (!first?.isConnected) {
      blockRef.current = null;
      host.remove();
      return undefined;
    }
    blockRef.current = first;
    const cs = first.ownerDocument.defaultView?.getComputedStyle?.(first);
    const rel = cs?.position === 'static';
    if (rel) setRuntimeStyle(first, 'chrome', { position: 'relative' });
    Object.assign(host.style, {
      left: cs?.paddingLeft || '0px',
      right: cs?.paddingRight || '0px',
      top: cs?.paddingTop || '0px',
    });
    first.appendChild(host);
    const found =
      findPh(host) ??
      (host.firstElementChild instanceof HTMLElement
        ? host.firstElementChild
        : null);
    if (found) attach(found);
    return () => {
      detach();
      host.remove();
      if (rel) setRuntimeStyle(first, 'chrome', { position: null });
      blockRef.current = null;
    };
  }, [
    attach,
    attachKey,
    detach,
    disableDefaultStyles,
    editable,
    host,
    placeholder,
  ]);
  return createPortal(renderPh(renderPlaceholder, attach, placeholder), host);
}

const normSlot = (out: ReactNode): ReactNode =>
  Array.isArray(out)
    ? createElement(Fragment, null, ...out.map(normSlot))
    : out;
type SlotProps = {
  readonly Comp: React.ComponentType<any>;
  readonly editableRef: React.RefObject<HTMLDivElement | null>;
  readonly editor: Editor;
};
const SlotHost = ({ Comp, editableRef, editor }: SlotProps) =>
  isFunction(Comp) && !Comp.prototype?.isReactComponent
    ? normSlot((Comp as any)({ editableRef, editor }))
    : createElement(Comp, { editableRef, editor });

function CaretSlot(props: SlotProps) {
  const store = useContext(EditorPresentationContext);
  const { editableRef, editor } = props;
  const sub = useCallback(
    (fn: () => void) => subscribeCaretView(editor, store, fn),
    [editor, store]
  );
  const view = useSyncExternalStore(
    sub,
    () => store?.resolveView(editor, undefined, editableRef.current) ?? editor,
    () => editor
  );
  if (!store) return createElement(SlotHost, props);
  return createElement(
    EditorContext.Provider,
    { value: view },
    createElement(
      SlotHost,
      view === editor
        ? props
        : {
            Comp: props.Comp,
            editableRef: {
              current: getEditableElement(view) as HTMLDivElement | null,
            },
            editor: view,
          }
    )
  );
}

function isSingleEmptyDefaultBlock(editor: Editor, root?: string): boolean {
  const kids = childrenGet(editor, root);
  if (kids.length !== 1) return false;
  for (
    let cur = kids[0];
    isElementNode(cur) && !editor.state.schema.isVoid(cur.type);
    cur = cur.children[0]
  ) {
    if (
      cur.childRoot ||
      [cur.childRoots, cur.contentRoots].some(
        (m) => isObj(m) && Object.values(m).some((k) => isString(k) && k)
      )
    ) {
      return false;
    }
    if (cur.children.length !== 1 || !isElementNode(cur.children[0])) {
      return (
        cur.children.length > 0 &&
        cur.children.every((c) => isTextNode(c) && !c.text)
      );
    }
  }
  return false;
}

const stripStaticFallback = (c: HTMLElement) => {
  for (const ch of [...c.childNodes]) {
    if (
      ch instanceof HTMLElement &&
      (getAttr(ch, 'data-widget-static') === 'true' ||
        hasAttr(ch, 'data-ext-ssr') ||
        (ch.tagName === 'SPAN' &&
          hasAttr(ch, 'data-editor-external-text') &&
          getAttr(ch, 'data-foreign-surface') === 'external-text' &&
          !ch.childNodes.length &&
          !isReactOwnedDomNode(ch)))
    ) {
      ch.remove();
    }
  }
};

const resolveScrollContainer = (
  el: HTMLElement,
  explicit: HTMLElement | null | undefined,
  virtualize: boolean
) => {
  if (explicit !== undefined) return explicit;
  if (!virtualize) return SCROLL_Y.test(el.style.overflowY) ? el : undefined;
  const f = findScrollContainer(el);
  if (f && f !== el && !isIdleEl(f, el.ownerDocument)) {
    return scrollable(el) ? el : f;
  }
  return scrollable(el) || hasScrollY(el) ? el : undefined;
};

const attachEmptyDocInsert = (
  el: HTMLElement,
  editor: Editor,
  root: string | undefined,
  normRoot: string | undefined,
  isBlocked: () => boolean,
  compRef: { readonly current: boolean },
  addListener: (
    target: HTMLElement,
    type: string,
    listener: (ev: Event) => void
  ) => void
) => {
  const handle = (ev: Event, text: string, origin: string, imm: boolean) => {
    if (
      !text ||
      ev.defaultPrevented ||
      isBlocked() ||
      !isEventOwnedByEditable(el, ev.target) ||
      elOf(ev.target)?.closest('[data-foreign-surface],[role="application"]') ||
      !childrenGet(editor, root).every(
        (b) =>
          (isElementNode(b) && editor.state.schema.isVoid(b.type)) ||
          (isObj(b) &&
            Array.isArray(b.authored) &&
            b.authored.some((m) => isObj(m) && m.kind === 'delete'))
      )
    ) {
      return;
    }
    // native-override: void-only or deleted root intercepts text insert to create an editable paragraph
    ev.preventDefault();
    if (imm) ev.stopImmediatePropagation();
    editor.tx(
      (tx) => {
        if (
          inputFeatures(editor).applyModelEdit?.(
            editor,
            tx,
            tx.selection(),
            text,
            origin,
            normRoot
          ) ||
          tx.children(normRoot).length
        ) {
          return;
        }
        tx.insertNodes(
          [],
          0,
          [{ children: [{ text }], type: 'paragraph' }],
          normRoot
        );
        const pt = { offset: text.length, path: [0, 0] };
        tx.setSelection({
          anchor: pt,
          focus: pt,
          kind: 'text',
          ...(normRoot && { root: normRoot }),
        });
      },
      { origin }
    );
  };
  addListener(el, 'beforeinput', (raw) => {
    const ie = raw as InputEvent;
    if (
      !compRef.current &&
      ie.inputType === 'insertText' &&
      isString(ie.data)
    ) {
      handle(ie, ie.data, 'input:insertText', true);
    }
  });
  addListener(el, 'paste', (raw) => {
    const cd = (raw as ClipboardEvent).clipboardData;
    if (!(cd?.getData('text/html') ?? '').includes('data-editor-fragment=')) {
      handle(raw, cd?.getData('text/plain') ?? '', 'clipboard:paste', false);
    }
  });
};

const cleanupActivity: EditableChromeAdapter[1] = (
  editor,
  el,
  root,
  finalize,
  getHoles,
  isCurrentGen,
  resetPortals,
  setAct
) => {
  const keep = el.isConnected;
  if (keep) setAct([editor, new Map(getHoles()), root]);
  const doc = el.ownerDocument;
  const focused = isTargetInEl(el, doc.activeElement);
  let evRoot: Node | null = null;
  for (let c = focused ? el.parentNode : null; c && !evRoot; c = c.parentNode) {
    if (
      Object.keys(c).some((k) =>
        /^(_reactListening|__reactContainer\$)/.test(k)
      )
    ) {
      evRoot = c;
    }
  }
  finalize();
  if (!keep) {
    el.replaceChildren();
    resetPortals(true);
    return;
  }
  queueMicrotask(() => {
    if (el.isConnected) return;
    el.replaceChildren();
    if (
      focused &&
      evRoot?.isConnected &&
      typeof FocusEvent === 'function' &&
      isIdleEl(doc.activeElement, doc)
    ) {
      evRoot.dispatchEvent(new FocusEvent('focusout', { bubbles: false }));
    }
    if (isCurrentGen()) {
      setAct([null, new Map(), undefined]);
      resetPortals(false);
    }
  });
};

function ChromeSync({
  onBump,
  session,
}: Readonly<{ onBump: () => void; session: any }>): null {
  const {
    chromeBox,
    editor,
    internalEditableRef,
    isPrinting,
    mountedEditable,
    props,
    renderTick,
    setIsPrinting,
  } = session;
  const {
    disableDefaultStyles,
    editableChrome,
    isNestedContentRoot = false,
    placeholder,
    renderPlaceholder,
    root,
    virtualize,
  } = props;
  const hasPh =
    isFunction(renderPlaceholder) ||
    (isString(placeholder) && placeholder.length > 0);
  const [composingPh, setComposingPh] = useState(false);
  useEffect(
    () =>
      virtualize ? editableChrome?.[10]?.(window, setIsPrinting) : undefined,
    [editableChrome, setIsPrinting, virtualize]
  );
  const emptySnap = () => hasPh && isSingleEmptyDefaultBlock(editor, root);
  const subEmpty = useCallback(
    (fn: () => void) =>
      hasPh
        ? editor.subscribe((c: any) => {
            if (c.docChanged || c.sessionSwapped) {
              fn();
              onBump();
            }
          })
        : NOOP,
    [editor, hasPh, onBump]
  );
  const isEmpty = useSyncExternalStore(subEmpty, emptySnap, emptySnap);
  const kit = editor.state.plugins;
  const [before, after, caret, wrap] = useMemo(() => {
    if (isNestedContentRoot) return EMPTY_SLOTS;
    const [b, a, c] = (
      ['beforeEditable', 'afterEditable', 'caret'] as const
    ).map((name) =>
      collectPluginSlotComponents(editor, name).map(
        ({ component: Comp, key }) =>
          createElement(
            WidgetErrorBoundary,
            { key },
            createElement(name === 'caret' ? CaretSlot : SlotHost, {
              Comp,
              editableRef: internalEditableRef,
              editor,
              key: `${key}:${getPortalContainerId(Comp)}`,
            })
          )
      )
    );
    return [
      b,
      a,
      c,
      collectPluginSlotComponents(editor, 'wrapContent'),
    ] as const;
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- kit and renderTick invalidate cached slot render output.
  }, [editor, internalEditableRef, isNestedContentRoot, kit, renderTick]);
  const showPh = Boolean(placeholder && isEmpty && !composingPh);
  const firstBlock = hasPh ? childrenGet(editor, root)[0] : undefined;
  const firstKey = firstBlock ? plateNodeKey(editor, firstBlock, root) : null;
  const resolvedRenderPh = isFunction(renderPlaceholder)
    ? renderPlaceholder
    : defaultRenderPlaceholder;
  chromeBox.v = [
    before,
    after,
    caret,
    wrap,
    showPh,
    isPrinting,
    (next: boolean) => {
      setComposingPh(next);
      onBump();
    },
    () =>
      showPh && mountedEditable && placeholder
        ? createElement(NativeBlockPlaceholderPortal, {
            attachKey: `${root ?? 'main'}:${renderTick}`,
            disableDefaultStyles,
            editable: mountedEditable,
            key: `__native-block-placeholder__:${root ?? 'main'}`,
            placeholder,
            renderPlaceholder: resolvedRenderPh,
          })
        : null,
    (key: NodeKey, node: unknown, ownsPh: boolean) =>
      hasPh &&
      (ownsPh || Boolean(editableChrome?.[8])) &&
      firstBlock &&
      ((firstKey !== null && key === firstKey) || node === firstBlock)
        ? {
            disableDefaultStyles,
            placeholder,
            renderPlaceholder: resolvedRenderPh,
            showPlaceholder: showPh,
          }
        : undefined,
  ];
  useLayoutEffect(
    () => () => {
      chromeBox.v = null;
    },
    [chromeBox]
  );
  return null;
}

export const contentChromeAdapter = [
  attachEmptyDocInsert,
  cleanupActivity,
  defaultRenderPlaceholder,
  isSingleEmptyDefaultBlock,
  registerMountedRootEditable,
  resolveScrollContainer,
  reviveEditorView,
  ChromeSync,
] as const satisfies EditableChromeAdapter;

export const editableChromeAdapter: EditableChromeAdapter = [
  attachEmptyDocInsert,
  cleanupActivity,
  defaultRenderPlaceholder,
  isSingleEmptyDefaultBlock,
  registerMountedRootEditable,
  resolveScrollContainer,
  reviveEditorView,
  ChromeSync,
  PlaceholderPortalWrapper,
  notifyRootFocusListeners,
  observePrintMedia,
  stripStaticFallback,
];
