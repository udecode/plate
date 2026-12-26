import {
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  isDocumentSession,
} from '../../core';
import { getOrInit } from '../../core/plugin-utils';

const forwarded =
  /*#__PURE__*/
  new WeakMap<object, () => boolean>();
const hostStacks =
  /*#__PURE__*/
  new WeakMap<object, Set<DOMHostPortApi>>();
const isRo = (p: DOMHostPortApi) => forwarded.get(p)?.() ?? p.isReadOnly();

/** Bind or release a mounted view's `DOMHostPort` on a session, restoring surviving views on unmount. */
export function bindSessionHostPort(
  s: unknown,
  port: DOMHostPortApi,
  attach: boolean,
  isMain?: boolean,
  ro?: boolean,
  skipUntaken?: boolean
): boolean {
  if (!isDocumentSession(s)) return false;
  const st = getOrInit(hostStacks, s, () => new Set());
  st.delete(port);
  const cur = s.getPort(DOMHostPort);
  if (!attach) {
    if (cur === port) {
      let next: DOMHostPortApi | undefined;
      for (const p of st) if (!next || !isRo(p) || isRo(next)) next = p;
      if (next) s.replacePort(DOMHostPort, next);
      else s.unregisterPort(DOMHostPort, port);
    }
    return false;
  }
  if (cur && cur !== port) st.add(cur);
  const take =
    !cur || cur === port || (isMain ? !ro || isRo(cur) : isRo(cur) && !ro);
  if (take) {
    st.add(port);
    s.replacePort(DOMHostPort, port);
  } else if (!skipUntaken) st.add(port);
  return take;
}

/** Forward a mounted main view to its model without making that model read-only. */
export function forwardParentPort(
  parent: Editor,
  port: DOMHostPortApi,
  readOnly: () => boolean
) {
  const s = parent.getSession();
  const proxy: DOMHostPortApi = Object.create(port, {
    isReadOnly: { value: () => false },
  });
  forwarded.set(proxy, readOnly);
  return bindSessionHostPort(s, proxy, true, false, readOnly(), true)
    ? () => bindSessionHostPort(s, proxy, false)
    : undefined;
}
