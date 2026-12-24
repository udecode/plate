// Package-internal trusted-origin gate (NOT re-exported from core/index.ts).
// Binds each capability SessionHost to its owning DocumentSession so only
// package-internal producers (Sync remote apply, History replay, createEditor
// init) can mark synchronous transactions or commits as trusted.

const hostToSession =
  /*#__PURE__*/
  new WeakMap<object, object>();
const activeOriginDepth =
  /*#__PURE__*/
  new WeakMap<object, Map<string, number>>();
const trustedEditorInitCommits =
  /*#__PURE__*/
  new WeakSet<object>();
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
    const current = activeOriginDepth.get(key);
    const prev = current?.get(origin) ?? 0;
    if (prev <= 1) current?.delete(origin);
    else current?.set(origin, prev - 1);
    if (current && !current.size) activeOriginDepth.delete(key);
  }
}

export const isTrustedInternalOriginActive = (
  host: object,
  origin: string | undefined
): boolean =>
  Boolean(origin && (activeOriginDepth.get(keyOf(host))?.get(origin) ?? 0) > 0);

export const consumeTrustedEditorInitForCommit = (
  host: object,
  commit: object
): void => {
  const key = keyOf(host);
  const counts = activeOriginDepth.get(key);
  if (!counts?.delete('editor:init')) return;
  if (!counts.size) activeOriginDepth.delete(key);
  trustedEditorInitCommits.add(commit);
};

export const isTrustedEditorInit = (hostOrCommit: object): boolean =>
  trustedEditorInitCommits.has(hostOrCommit) ||
  isTrustedInternalOriginActive(hostOrCommit, 'editor:init');

export const runWithTrustedRemote = <T>(host: object, fn: () => T): T =>
  runWithTrustedInternalOrigin(host, 'sync:remote', fn);

export const isTrustedRemoteActive = (host: object): boolean =>
  isTrustedInternalOriginActive(host, 'sync:remote');

export const runWithTrustedEditorInit = <T>(host: object, fn: () => T): T =>
  runWithTrustedInternalOrigin(host, 'editor:init', fn);
