import {
  createElement,
  Fragment,
  type ReactNode,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  childrenGet,
  defineFacet,
  type Descendant,
  domElementSpecFacet,
  type DOMElementSpecHint,
  domLeafSpecFacet,
  type Editor,
  type ElementNode,
  type Facet,
  isElementNode,
  type NodeKey,
  nodeKey as plateNodeKey,
  type Path,
  type Plugin,
  pluginElementType,
  type Precedence,
  provide,
  selectionGet,
} from '../core';
import type { BlockProps, TileAttrValue, TileSpec } from '../core/contracts';
import { getOrInit } from '../core/plugin-utils';
import type { DOMSlot } from '../dom/contracts';
import {
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  getAttr,
  hasAttr,
} from '../dom/dom-tree';
import type {
  BlockControlSlotProps,
  BlockControlSlotSpec,
  BlockViewSpec,
  DefineBlockViewFn,
  DefineMarkViewFn,
  MarkViewSpec as ContractMarkViewSpec,
} from './contracts';
import {
  getPathSelectionKind,
  notifySetSafe,
  subscribeSet,
  withViewFacetKind,
} from './plate-view-shared';
import { getPortalContainerId, WidgetErrorBoundary } from './widget-portals';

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

const SLOT_ATTR = 'data-editor-slot';
const ANCHORS =
  /*#__PURE__*/
  new WeakMap<
    HTMLElement,
    { readonly byName: Map<string, HTMLSpanElement>; readonly slot: DOMSlot }
  >();
const EMPTY: readonly ActiveSlot[] = [];
const isAnchor = (n: Node | null) =>
  Boolean(n?.nodeType === 1 && hasAttr(n as Element, SLOT_ATTR));
const slotId = (k: NodeKey, n: string) => `${String(k)}::${n}`;
const findBound = (el: HTMLElement, pos: string, last = false) =>
  [...el.children][last ? 'findLast' : 'find'](
    (c) => getAttr(c, SLOT_ATTR) === pos
  ) ?? null;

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

const tileSpecToDomHint = (
  spec: TileSpec,
  foreign?: boolean
): DOMElementSpecHint => ({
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
  span.setAttribute(SLOT_ATTR, spec.position);
  span.setAttribute('data-foreign-surface', 'block-slot');
  span.setAttribute('data-block-slot-name', spec.name);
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
export const defineMarkView: DefineMarkViewFn = (
  spec: ContractMarkViewSpec
): ContractMarkViewSpec => {
  if (!spec.mark || !spec.tag) {
    throw new Error('defineMarkView() requires `mark` and `tag`.');
  }
  return Object.freeze({ ...spec });
};

export const isBlockViewSpec = (v: unknown): v is AnySpec =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as { readonly shell?: unknown }).shell === 'function';

export const isContractMarkViewSpec = (v: unknown): v is ContractMarkViewSpec =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as { readonly tag?: unknown }).tag === 'string';

const SlotBody = ({
  props,
  render,
}: {
  readonly props: BlockControlSlotProps<any>;
  readonly render: BlockControlSlotSpec<any>['render'];
}): ReactNode => render(props) as ReactNode;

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
      createElement(SlotBody, {
        props: { key: entry.key, props: entry.node, readOnly, selected, slot },
        render: slotSpec.render,
      })
    ),
    anchor,
    `${String(entry.key)}:${slotSpec.name}:${getPortalContainerId(anchor)}`
  );
}

function createSlotStore() {
  const activated = new Set<string>();
  const visible = new Set<NodeKey>();
  const ls = new Set<() => void>();
  let byEl = new Map<HTMLElement, MountedBlock>();
  let snap: readonly ActiveSlot[] = EMPTY;
  return {
    attach(
      editable: HTMLElement,
      editor: Editor,
      root: string | undefined,
      specs: ReadonlyMap<string, AnySpec>
    ) {
      const ac = new AbortController();
      const obs = new Set<HTMLElement>();
      const byType = new Map(specs);
      for (const [k, s] of specs) {
        const elType = pluginElementType(editor, k);
        if (elType && !byType.has(elType)) byType.set(elType, s);
      }
      const emit = () => {
        const sel = selectionGet(editor);
        const next: ActiveSlot[] = [];
        for (const entry of byEl.values()) {
          const selected = Boolean(getPathSelectionKind(sel, entry.path, root));
          for (const slotSpec of entry.spec.slots ?? []) {
            const m = slotSpec.activation;
            const id = slotId(entry.key, slotSpec.name);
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
        editable.ownerDocument.defaultView?.IntersectionObserver ??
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
        for (const el of editable.querySelectorAll<HTMLElement>(
          `[${ATTR_NODE}="element"]`
        )) {
          if (el.closest('[data-editor="true"]') !== editable) continue;
          const t = getAttr(el, ATTR_TYPE);
          if (t && !byType.has(t)) continue;
          const k = getAttr(el, ATTR_NODE_KEY);
          if (k) byKey.set(k, el);
          const n = (el as { readonly __edNode?: ElementNode }).__edNode;
          if (n) byNode.set(n, el);
        }
        const sel = selectionGet(editor);
        const keep = new Set<HTMLElement>();
        const live = new Set<NodeKey>();
        const walk = (nodes: readonly Descendant[], pre: Path) => {
          nodes.forEach((n, i) => {
            if (!isElementNode(n)) return;
            const path = [...pre, i];
            const spec = byType.get(n.type);
            if (spec?.slots?.length) {
              const key = plateNodeKey(editor, n, root);
              const el =
                byNode.get(n) ??
                (key !== null ? byKey.get(String(key)) : undefined);
              if (key !== null && el) {
                live.add(key);
                byEl.set(el, { element: el, key, node: n, path, spec });
                const isSel = Boolean(getPathSelectionKind(sel, path, root));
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
        walk(childrenGet(editor, root), []);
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
        let cur: HTMLElement | null =
          e.target instanceof Node
            ? e.target.nodeType === 1
              ? (e.target as HTMLElement)
              : e.target.parentElement
            : null;
        let dirty = false;
        for (; cur && cur !== editable; cur = cur.parentElement) {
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
        editable.addEventListener(ev, onInteract, {
          capture: true,
          signal: ac.signal,
        });
      }
      const unsub = editor.subscribeCommit((c) => {
        if (
          c.docChanged ||
          c.selectionChanged ||
          c.sessionSwapped ||
          c.kitChanged
        ) {
          sync();
        }
      });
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
}: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly readOnly: boolean;
  readonly root?: string;
  readonly specs: ReadonlyMap<string, AnySpec>;
}): ReactNode {
  const [store] = useState(createSlotStore);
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
          tileSpecToDomHint(spec.shell(n), spec.foreign);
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
        tileSpecToDomHint(spec.shell(n as unknown as TProps), spec.foreign),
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
