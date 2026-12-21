// Package-internal trusted-remote gate (NOT re-exported from core/index.ts).
// Binds each capability SessionHost to its owning DocumentSession so ONLY the
// built-in Sync capability can mark a synchronous `sync:remote` apply as trusted.

const hostToSession =
  /*#__PURE__*/
  new WeakMap<object, object>();
const activeOriginDepth =
  /*#__PURE__*/
  new WeakMap<object, Map<string, number>>();
const keyOf = (host: object) => hostToSession.get(host) ?? host;

export const bindHostToSession = (host: object, session: object): void => {
  hostToSession.set(host, session);
};

export function runWithTrustedInternalOrigin<T>(
  host: object,
  origin: string,
  fn: () => T
): T {
  const key = keyOf(host);
  let counts = activeOriginDepth.get(key);
  if (!counts) activeOriginDepth.set(key, (counts = new Map()));
  counts.set(origin, (counts.get(origin) ?? 0) + 1);
  try {
    return fn();
  } finally {
    const next = (counts.get(origin) ?? 1) - 1;
    if (next <= 0) counts.delete(origin);
    else counts.set(origin, next);
    if (!counts.size) activeOriginDepth.delete(key);
  }
}

export const isTrustedInternalOriginActive = (
  host: object,
  origin: string | undefined
): boolean =>
  Boolean(origin && (activeOriginDepth.get(keyOf(host))?.get(origin) ?? 0) > 0);

export const runWithTrustedRemote = <T>(host: object, fn: () => T): T =>
  runWithTrustedInternalOrigin(host, 'sync:remote', fn);

export const isTrustedRemoteActive = (host: object): boolean =>
  isTrustedInternalOriginActive(host, 'sync:remote');
