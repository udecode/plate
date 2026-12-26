import {
  cloneValue,
  type DocumentValue,
  isSafeObjectKey,
  sameValue,
} from '../../core';
import type {
  EncryptedEnvelope,
  StorageChunk,
  VersionVector,
} from '../e2ee/types';
import type {
  Frontiers,
  LocalSyncConflict,
  OplogExportMode,
  OplogState,
  StoredFrame,
} from './types';

const ENV_STR = [
  'ciphertext',
  'docId',
  'epochId',
  'iv',
  'sig',
  'spaceId',
] as const;

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

export const isInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

export const isEnvLike = (v: unknown): v is EncryptedEnvelope =>
  isRec(v) &&
  v.algorithm === 'aes-256-gcm+hkdf+ed25519' &&
  ENV_STR.every((k) => typeof v[k] === 'string');

export const isDocLike = (v: unknown): v is DocumentValue =>
  isRec(v) && Array.isArray(v.children);

export const isFrame = (v: unknown): v is StoredFrame =>
  isRec(v) &&
  (v.kind === 'snapshot' || v.kind === 'update') &&
  isDocLike(v.doc);

export const vvSeq = (v: VersionVector | undefined, k: string): number =>
  v && isSafeObjectKey(k) && Object.hasOwn(v, k) && isInt(v[k]) ? v[k] : 0;

export const frontiersOf = (v: VersionVector): Frontiers =>
  Object.entries(v)
    .filter(([, c]) => c > 0)
    .map(([p, c]) => ({ counter: c, peer: p }));

export const concWinner = (
  l: VersionVector,
  inc: VersionVector
): 'local' | 'remote' | undefined => {
  let first: 'local' | 'remote' | undefined;
  for (const id of [
    ...new Set([...Object.keys(l), ...Object.keys(inc)]),
  ].sort()) {
    const d = vvSeq(l, id) - vvSeq(inc, id);
    if (!d) continue;
    const w = d > 0 ? 'local' : 'remote';
    if (first && w !== first) return first;
    first = w;
  }
  return undefined;
};

export function isValidRevokedFrame(
  obj: StoredFrame,
  writer: string,
  cutoff: VersionVector,
  activeVv: Readonly<Record<string, number>>
): boolean {
  const lim = Object.hasOwn(cutoff, writer) ? cutoff[writer] : 0;
  const badCtr = (p: string, c: number, chkCut: boolean) =>
    p === writer
      ? c > lim
      : c > vvSeq(activeVv, p) ||
        (chkCut && Object.hasOwn(cutoff, p) && c > cutoff[p]);
  return !(
    lim <= 0 ||
    obj.peer !== writer ||
    !isInt(obj.seq) ||
    obj.seq < 1 ||
    obj.seq > lim ||
    obj.seq <= vvSeq(activeVv, writer) ||
    (obj.versionVector !== undefined &&
      (!isRec(obj.versionVector) ||
        Array.isArray(obj.versionVector) ||
        Object.entries(obj.versionVector).some(
          ([p, c]) => !isSafeObjectKey(p) || !isInt(c) || badCtr(p, c, true)
        ))) ||
    (obj.frontiers !== undefined &&
      (!Array.isArray(obj.frontiers) ||
        obj.frontiers.some(
          (f) =>
            !isRec(f) ||
            typeof f.peer !== 'string' ||
            !isSafeObjectKey(f.peer) ||
            !isInt(f.counter) ||
            badCtr(f.peer, f.counter, false)
        )))
  );
}

export function mergeVv(target: Record<string, number>, inc?: VersionVector) {
  if (!inc) return;
  for (const [p, c] of Object.entries(inc)) {
    if (isSafeObjectKey(p) && isInt(c) && c > vvSeq(target, p)) target[p] = c;
  }
}

export function vvDominates(
  inc: VersionVector | undefined,
  loc: Readonly<Record<string, number>>,
  strict: boolean
): boolean {
  if (!inc) return false;
  let hasIn = false;
  for (const [p, c] of Object.entries(inc)) {
    if (!isSafeObjectKey(p)) continue;
    if (typeof c !== 'number' || !Number.isFinite(c) || c < 0) return false;
    if (c > 0) hasIn = true;
    if (c > vvSeq(loc, p)) return false;
  }
  return strict
    ? Object.entries(loc).some(
        ([p, c]) =>
          isSafeObjectKey(p) &&
          typeof c === 'number' &&
          c > 0 &&
          c > vvSeq(inc, p)
      )
    : hasIn ||
        Object.entries(loc).some(
          ([p, c]) => isSafeObjectKey(p) && typeof c === 'number' && c > 0
        );
}

export const resolveExportState = (
  mode: OplogExportMode,
  flushed: OplogState,
  vv: VersionVector,
  liveState: () => OplogState
): OplogState => {
  if (mode.mode === 'update' && mode.flushedOnly) return flushed;
  const req =
    mode.mode === 'shallow-snapshot'
      ? mode.frontiers
      : mode.mode === 'updates-in-range'
        ? mode.spans.map(({ end, peer: w, start }) => {
            if (start !== 1) {
              throw new RangeError('Partial spans unavailable');
            }
            return { counter: end, peer: w };
          })
        : undefined;
  if (!req) return liveState();
  const eq = (v: VersionVector) =>
    req.length === Object.keys(v).length &&
    new Set(req.map((i) => i.peer)).size === req.length &&
    req.every((i) => i.counter > 0 && vvSeq(v, i.peer) === i.counter);
  if (eq(flushed.vv)) return flushed;
  if (eq(vv)) return liveState();
  throw new RangeError('History unavailable');
};

export const chunkSeq = (c: StorageChunk): number => {
  const last = c.key.at(-1) ?? '';
  const i = last.lastIndexOf(':');
  const n = i === -1 ? 0 : Number.parseInt(last.slice(i + 1), 10);
  return Number.isSafeInteger(n) ? n : 0;
};

export function mergeColdFields(
  base: DocumentValue,
  local: DocumentValue,
  remote: DocumentValue,
  conflicts: LocalSyncConflict[]
): DocumentValue {
  const mergeMap = <T>(
    kind: LocalSyncConflict['kind'],
    b: Readonly<Record<string, T>> = {},
    l: Readonly<Record<string, T>> = {},
    r: Readonly<Record<string, T>> = {},
    col?: string
  ) => {
    const res = new Map(Object.entries(l));
    for (const k of new Set([...Object.keys(b), ...Object.keys(r)])) {
      const o = Object.hasOwn(b, k) ? b[k] : undefined;
      const v = Object.hasOwn(r, k) ? r[k] : undefined;
      const c = res.get(k);
      if (sameValue(v, o) || sameValue(v, c)) continue;
      if (!sameValue(c, o)) {
        conflicts.push({
          base: o,
          id: JSON.stringify([kind, col, k]),
          kind,
          local: c,
          path: [],
          remote: v,
        });
      } else if (v === undefined) res.delete(k);
      else res.set(k, v);
    }
    return Object.fromEntries(res);
  };
  const meta = mergeMap('property', base.meta, local.meta, remote.meta);
  const roots = mergeMap('root', base.roots, local.roots, remote.roots);
  const recs = new Map(Object.entries(local.records ?? {}));
  for (const name of new Set([
    ...Object.keys(base.records ?? {}),
    ...Object.keys(remote.records ?? {}),
  ])) {
    if (!isSafeObjectKey(name)) continue;
    const e = mergeMap(
      'record',
      base.records?.[name],
      local.records?.[name],
      remote.records?.[name],
      name
    );
    if (Object.keys(e).length) recs.set(name, e);
    else recs.delete(name);
  }
  return {
    children: local.children,
    ...(Object.keys(meta).length ? { meta } : {}),
    ...(recs.size ? { records: Object.fromEntries(recs) } : {}),
    ...(Object.keys(roots).length ? { roots } : {}),
  };
}

export function mergeBlocks(
  base: DocumentValue,
  localDoc: DocumentValue,
  remoteDoc: DocumentValue
): readonly [LocalSyncConflict[], DocumentValue] {
  type Block = DocumentValue['children'][number];
  type BKey = string | number;
  const idx = (doc: DocumentValue) => {
    const m = new Map<BKey, Block>();
    doc.children.forEach((b, i) => {
      const id = 'id' in b ? b.id : undefined;
      m.set(typeof id === 'string' && id && !m.has(id) ? id : i, b);
    });
    return m;
  };
  const orig = idx(base);
  const loc = idx(localDoc);
  const rem = idx(remoteDoc);
  const lOrd = [...loc.keys()];
  const rOrd = [...rem.keys()];
  const ord = sameValue(lOrd, [...orig.keys()]) ? rOrd : lOrd;
  const prim = new Set(ord);
  const before = new Map<BKey, BKey[]>();
  let pend: BKey[] = [];
  for (const k of ord === lOrd ? rOrd : lOrd) {
    if (!prim.has(k)) pend.push(k);
    else if (pend.length) {
      before.set(k, pend);
      pend = [];
    }
  }
  const conflicts: LocalSyncConflict[] = [];
  const children: Block[] = [];
  for (const k of [
    ...ord.flatMap((ok) => [...(before.get(ok) ?? []), ok]),
    ...pend,
  ]) {
    const ln = loc.get(k);
    const rn = rem.get(k);
    const bn = orig.get(k);
    if (sameValue(ln, rn)) {
      if (ln !== undefined) children.push(cloneValue(ln));
      continue;
    }
    const lc = !sameValue(ln, bn);
    const rc = !sameValue(rn, bn);
    if (lc && rc) {
      const i = children.length;
      conflicts.push({
        base: cloneValue(bn),
        branchValue: cloneValue(rn),
        id: `conflict:${i}:${k}`,
        kind: 'text-overlap',
        local: cloneValue(ln),
        parentValue: cloneValue(ln),
        path: [i],
        reason: 'Concurrent edits to the same block',
        remote: cloneValue(rn),
      });
      if (ln !== undefined) children.push(cloneValue(ln));
    } else if (rc) {
      if (rn !== undefined) children.push(cloneValue(rn));
    } else if (ln !== undefined) {
      children.push(cloneValue(ln));
    }
  }
  return [
    conflicts,
    { ...localDoc, children: children.length ? children : localDoc.children },
  ];
}
