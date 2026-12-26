import {
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  isDocumentSession,
} from '../../core';

const forwarded = new WeakMap<object, () => boolean>();

/** Forward a mounted main view to its model without making that model read-only. */
export function forwardParentPort(
  parent: Editor,
  port: DOMHostPortApi,
  readOnly: () => boolean
) {
  const session = parent.getSession();
  if (!isDocumentSession(session)) return undefined;
  const previous = session.getPort(DOMHostPort);
  if (
    previous &&
    (readOnly() || !(forwarded.get(previous)?.() ?? previous.isReadOnly()))
  ) {
    return undefined;
  }
  // Keep view-local method overrides live as stages attach and detach.
  const proxy: DOMHostPortApi = Object.create(port, {
    isReadOnly: { value: () => false },
  });
  forwarded.set(proxy, readOnly);
  session.replacePort(DOMHostPort, proxy);
  return () => session.unregisterPort(DOMHostPort, proxy);
}
