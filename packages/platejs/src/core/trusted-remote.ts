// Package-internal trusted-remote gate (NOT re-exported from core/index.ts).
// Binds each capability SessionHost to its owning DocumentSession so ONLY the
// built-in Sync capability can mark a synchronous `sync:remote` apply as trusted.

const hostToSession = new WeakMap<object, object>();
const activeSessionDepth = new WeakMap<object, number>();

export function bindHostToSession(host: object, session: object): void {
  hostToSession.set(host, session);
}

export function runWithTrustedRemote<T>(host: object, fn: () => T): T {
  const sessionKey = hostToSession.get(host) ?? host;
  activeSessionDepth.set(
    sessionKey,
    (activeSessionDepth.get(sessionKey) ?? 0) + 1
  );
  try {
    return fn();
  } finally {
    const next = (activeSessionDepth.get(sessionKey) ?? 1) - 1;
    if (next <= 0) activeSessionDepth.delete(sessionKey);
    else activeSessionDepth.set(sessionKey, next);
  }
}

export function isTrustedRemoteActive(host: object): boolean {
  const sessionKey = hostToSession.get(host) ?? host;
  return (activeSessionDepth.get(sessionKey) ?? 0) > 0;
}
