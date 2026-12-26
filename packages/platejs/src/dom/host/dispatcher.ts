import { getOrInit } from '../../core/plugin-utils';
import type { DocumentHostDispatcher, InputTarget } from '../contracts';
import { isIdleEl, isNode } from '../dom-tree';
import { getComposedEventTarget } from '../observer';
import { getActiveElement } from '../platform';

/** Internal hooks used by HostDispatcher to route shared document events to an InputHost. */
export interface DispatcherTarget extends InputTarget {
  _doc?(event: Event): void;
  _ptr?(event: Event, hit: boolean): void;
  wake?(): void;
}

export interface HostDispatcher extends DocumentHostDispatcher {
  add(t: DispatcherTarget, always?: boolean): void;
  del(t: DispatcherTarget): void;
  on(ev: string, fn: EventListener): () => void;
  wp(t?: DispatcherTarget): boolean;
}

export const listen = (
  t: EventTarget,
  ev: string,
  fn: EventListenerOrEventListenerObject,
  on: boolean,
  cap = false
) => t[on ? 'addEventListener' : 'removeEventListener'](ev, fn, cap);

const DISPATCHERS =
  /*#__PURE__*/
  new WeakMap<Document | ShadowRoot, HostDispatcher>();
const BASE = ['selectionchange', 'keydown', 'copy'] as const;
const BASE_SET =
  /*#__PURE__*/
  new Set<string>(BASE);
const PTR = ['pointerdown', 'pointerup', 'pointercancel'] as const;

function createHostDispatcher(root: Document | ShadowRoot): HostDispatcher {
  const od =
    root.nodeType === 9 ? (root as Document) : (root.ownerDocument as Document);
  const winTarget: EventTarget = od.defaultView ?? root;
  const m = new Map<HTMLElement, DispatcherTarget>();
  const st = new Set<DispatcherTarget>();
  const subs = new Map<string, Set<EventListener>>();
  // 1=doc BASE, 2=win PTR
  let flags = 0;
  let ls: DispatcherTarget | null = null;
  let ptr: DispatcherTarget | null = null;

  const find = (node: EventTarget | null) => {
    for (let c: Node | null = isNode(node) ? node : null; c; c = c.parentNode) {
      const h = c.nodeType === 1 ? m.get(c as HTMLElement) : undefined;
      if (h) return h;
    }
    return null;
  };
  const bind = (
    bit: number,
    target: EventTarget,
    evs: readonly string[],
    on: boolean,
    cap = false
  ) => {
    if (Boolean(flags & bit) === on) return false;
    flags = on ? flags | bit : flags & ~bit;
    for (const ev of evs) {
      if (bit === 1 && !on && subs.has(ev)) continue;
      listen(target, ev, l, on, cap);
    }
    return true;
  };
  const notify = (
    targets: Iterable<DispatcherTarget | null | undefined>,
    ev: Event
  ) => {
    for (const x of targets) x?._doc?.(ev);
  };
  const notifySubs = (t: string, ev: Event) => {
    const f = subs.get(t);
    if (f) for (const fn of [...f]) fn(ev);
  };

  const l: EventListenerObject = {
    handleEvent(ev: Event) {
      const t = ev.type;
      if (t === 'selectionchange') {
        if (m.size <= 4) {
          notify(m.values(), ev);
        } else {
          const sel = od.getSelection?.();
          const t1 = find(sel?.anchorNode ?? null);
          const t2 = find(sel?.focusNode ?? null);
          const t3 = find(getActiveElement(od));
          const prev = ls;
          ls = t1 ?? t2 ?? t3;
          notify(new Set([...st, prev, t1, t2, t3]), ev);
        }
        notifySubs(t, ev);
        return;
      }
      if (t === 'keydown') {
        ptr?._ptr?.(ev, false);
        ptr = null;
        if (ev.target === od || isIdleEl(ev.target, od)) {
          notify(
            m.size <= 4
              ? m.values()
              : [find(od.getSelection?.()?.anchorNode ?? null) ?? ls],
            ev
          );
        }
        notifySubs(t, ev);
        return;
      }
      if (
        (t === 'pointerdown' || t === 'pointercancel' || t === 'pointerup') &&
        (ev.currentTarget === winTarget || ev.eventPhase === 1)
      ) {
        const hit = find(getComposedEventTarget(ev));
        const prev = ptr;
        ptr =
          t === 'pointerdown' ||
          (t === 'pointerup' && (ev as PointerEvent).pointerType === 'touch')
            ? hit
            : null;
        if (prev && prev !== hit) prev._ptr?.(ev, false);
        hit?._ptr?.(ev, true);
        return;
      }
      if (t === 'copy') {
        (
          find(od.getSelection?.()?.anchorNode ?? null) ??
          find(getActiveElement(od))
        )?.wake?.();
      }
      notifySubs(t, ev);
    },
  };

  const on = (ev: string, fn: EventListener) => {
    const f = getOrInit(subs, ev, () => {
      if (!(BASE_SET.has(ev) && flags & 1)) listen(root, ev, l, true);
      return new Set();
    });
    f.add(fn);
    return () => {
      if (f.delete(fn) && !f.size) {
        subs.delete(ev);
        if (!(BASE_SET.has(ev) && flags & 1)) listen(root, ev, l, false);
      }
    };
  };

  const destroy = () => {
    for (const ev of subs.keys()) {
      if (!(BASE_SET.has(ev) && flags & 1)) listen(root, ev, l, false);
    }
    subs.clear();
    bind(1, root, BASE, false);
    bind(2, winTarget, PTR, false, true);
    m.clear();
    st.clear();
    ls = null;
    ptr = null;
    if (DISPATCHERS.get(root) === api) DISPATCHERS.delete(root);
  };

  const add = (t: DispatcherTarget, always?: boolean) => {
    if (m.get(t.editable) === t) return;
    m.set(t.editable, t);
    if (always || t.editable.getRootNode?.() !== root) st.add(t);
    bind(1, root, BASE, true);
  };

  const del = (t: DispatcherTarget) => {
    if (m.get(t.editable) !== t) return;
    m.delete(t.editable);
    st.delete(t);
    if (ls === t) ls = null;
    if (ptr === t) ptr = null;
    if (!m.size) destroy();
  };

  const api: HostDispatcher = {
    add,
    del,
    destroy,
    document: root,
    on,
    register: (t) => {
      add(t);
      return () => del(t);
    },
    targetCount: () => m.size,
    wp: (t) => {
      const first = bind(2, winTarget, PTR, true, true);
      if (first && t) ptr = t;
      return first;
    },
  };
  return api;
}

/** Returns the singleton ref-counted HostDispatcher for a Document or ShadowRoot. */
export const getDocumentHostDispatcher = (
  root: Document | ShadowRoot
): HostDispatcher =>
  getOrInit(DISPATCHERS, root, () => createHostDispatcher(root));
