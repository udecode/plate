import type {
  Descendant,
  Element,
  Node,
  Path,
  Point,
  Text,
} from '../interfaces';

export type TextSpliceStep = Readonly<{
  inserted: string;
  kind: 'text-splice';
  offset: number;
  path: Path;
  removed: string;
}>;

type ChildSpliceStep = Readonly<{
  index: number;
  inserted: readonly Descendant[];
  kind: 'child-splice';
  path: Path;
  removed: readonly Descendant[];
}>;

type NodePropsStep = Readonly<{
  kind: 'node-props';
  next: Readonly<Record<string, unknown>>;
  path: Path;
  prev: Readonly<Record<string, unknown>>;
}>;

type ReplaceDocStep = Readonly<{
  kind: 'replace-doc';
  next: readonly Descendant[];
  nextMeta?: Record<string, unknown>;
  nextRoots?: Record<string, Descendant[]>;
  prev: readonly Descendant[];
  prevMeta?: Record<string, unknown>;
  prevRoots?: Record<string, Descendant[]>;
}>;

type ReplaceStep = Readonly<{
  endBlock: number;
  inserted: readonly Descendant[];
  kind: 'replace-blocks';
  parentPath: Path;
  removed: readonly Descendant[];
  startBlock: number;
}>;

type BatchSpliceEntry = Readonly<{
  index: number;
  inserted: readonly Descendant[];
  path: Path;
  removed: readonly Descendant[];
}>;

type BatchSpliceStep = Readonly<{
  kind: 'batch-splice';
  splices: readonly BatchSpliceEntry[];
}>;

type RootWriteStep = Readonly<{
  kind: 'root-write';
  next: readonly Descendant[] | undefined;
  prev: readonly Descendant[] | undefined;
  root: string;
}>;

export type KernelStep =
  | BatchSpliceStep
  | ChildSpliceStep
  | NodePropsStep
  | ReplaceDocStep
  | ReplaceStep
  | RootWriteStep
  | TextSpliceStep;

export interface KernelChangeSet {
  apply<T>(doc: T): T;
  readonly empty: boolean;
  readonly steps: readonly KernelStep[];
  invert(): KernelChangeSet;
  iterChangedRanges(
    f: (
      root: string | undefined,
      fromA: number,
      toA: number,
      fromB: number,
      toB: number
    ) => void
  ): void;
}

const isEl = (n: unknown): n is Element =>
  typeof n === 'object' && n !== null && Array.isArray((n as Element).children);

const isTx = (n: unknown): n is Text =>
  typeof n === 'object' && n !== null && typeof (n as Text).text === 'string';

export const invertStep = (s: KernelStep): KernelStep => {
  switch (s.kind) {
    case 'text-splice': {
      return { ...s, inserted: s.removed, removed: s.inserted };
    }
    case 'child-splice': {
      return { ...s, inserted: s.removed, removed: s.inserted };
    }
    case 'replace-blocks': {
      return {
        ...s,
        endBlock: s.startBlock + s.inserted.length,
        inserted: s.removed,
        removed: s.inserted,
      };
    }
    case 'node-props': {
      return { kind: 'node-props', next: s.prev, path: s.path, prev: s.next };
    }
    case 'batch-splice': {
      return {
        kind: 'batch-splice',
        splices: s.splices
          .slice()
          .reverse()
          .map((e) => ({ ...e, inserted: e.removed, removed: e.inserted })),
      };
    }
    case 'replace-doc': {
      return {
        kind: 'replace-doc',
        next: s.prev,
        prev: s.next,
        ...(Object.hasOwn(s, 'prevMeta') || Object.hasOwn(s, 'nextMeta')
          ? { nextMeta: s.prevMeta, prevMeta: s.nextMeta }
          : {}),
        ...(Object.hasOwn(s, 'prevRoots') || Object.hasOwn(s, 'nextRoots')
          ? { nextRoots: s.prevRoots, prevRoots: s.nextRoots }
          : {}),
      };
    }
    case 'root-write': {
      return { kind: 'root-write', next: s.prev, prev: s.next, root: s.root };
    }
    default: {
      throw new Error(`Unsupported kernel step kind`);
    }
  }
};

export const createChangeSet = (
  steps: readonly KernelStep[]
): KernelChangeSet => ({
  apply: <T>(doc: T): T => {
    if (steps.length === 0) return doc;
    const isArr = Array.isArray(doc);
    let children: readonly Descendant[] = isArr
      ? doc
      : ((doc as unknown as { children?: readonly Descendant[] })?.children ??
        []);

    for (const step of steps) {
      children = applyKernelStep(children, step);
    }

    return (isArr
      ? Object.freeze(children.slice())
      : Object.freeze({
          ...(doc as unknown as Record<string, unknown>),
          children: Object.freeze(children.slice()),
        })) as unknown as T;
  },
  empty: steps.length === 0,
  invert: () => createChangeSet(steps.slice().reverse().map(invertStep)),
  iterChangedRanges: (f) => {
    for (const s of steps) {
      if (s.kind === 'text-splice') {
        f(
          undefined,
          s.offset,
          s.offset + s.removed.length,
          s.offset,
          s.offset + s.inserted.length
        );
      } else if (s.kind === 'child-splice') {
        f(
          undefined,
          s.index,
          s.index + s.removed.length,
          s.index,
          s.index + s.inserted.length
        );
      } else if (s.kind === 'replace-blocks') {
        f(
          undefined,
          s.startBlock,
          s.endBlock,
          s.startBlock,
          s.startBlock + s.inserted.length
        );
      }
    }
  },
  steps,
});

export const EMPTY_CHANGE_SET: KernelChangeSet = createChangeSet([]);

export const getNodeAtPath = (
  children: readonly Descendant[],
  path: Path
): Node | null => {
  if (!path.length) return { children } as unknown as Node;
  let cur: unknown = children[path[0]];

  for (let i = 1; i < path.length; i += 1) {
    if (!isEl(cur)) return null;
    cur = cur.children[path[i]];
  }

  return (cur as Node | undefined) ?? null;
};

const replaceAtPath = (
  children: readonly Descendant[],
  path: Path,
  updater: (target: Descendant) => Descendant,
  mutateRootInPlace = false
): Descendant[] => {
  const depth = path.length;

  if (!depth) throw new Error('Invalid root path');
  const stack = new Array<readonly Descendant[]>(depth);

  stack[0] = children;
  for (let i = 0; i < depth - 1; i += 1) {
    const p = stack[i][path[i]];

    if (!isEl(p)) throw new Error('Expected element');
    stack[i + 1] = p.children;
  }
  const target = stack[depth - 1][path[depth - 1]];

  if (!target) throw new Error('Missing node');
  let u = updater(target);

  for (let i = depth - 1; i >= 1; i -= 1) {
    const nxt = stack[i].slice();

    nxt[path[i]] = u;
    u = { ...(stack[i - 1][path[i - 1]] as Element), children: nxt };
  }
  const root = mutateRootInPlace
    ? (children as Descendant[])
    : children.slice();

  root[path[0]] = u;

  return root;
};

const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== typeof b ||
    a === null ||
    b === null ||
    typeof a !== 'object'
  ) {
    return false;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!sameValue(a[i], b[i])) return false;
    }

    return true;
  }
  if (Array.isArray(b)) return false;
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);

  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(bRec, k) || !sameValue(aRec[k], bRec[k])) return false;
  }

  return true;
};

const spliceList = (
  list: readonly Descendant[],
  idx: number,
  rm: number,
  ins: readonly Descendant[],
  expectedRemoved?: readonly Descendant[],
  mutateInPlace = false
): Descendant[] => {
  if (idx < 0 || rm < 0 || idx + rm > list.length) {
    throw new Error('Stale splice range');
  }
  if (expectedRemoved) {
    if (expectedRemoved.length !== rm) {
      throw new Error('Stale splice removed count');
    }
    for (let i = 0; i < rm; i += 1) {
      if (
        list[idx + i] !== expectedRemoved[i] &&
        !sameValue(list[idx + i], expectedRemoved[i])
      ) {
        throw new Error('Stale splice removed node');
      }
    }
  }
  if (mutateInPlace) {
    const mut = list as Descendant[];

    mut.splice(idx, rm, ...ins);

    return mut;
  }
  const next = new Array<Descendant>(list.length - rm + ins.length);
  let w = 0;

  for (let i = 0; i < idx; i += 1) {
    next[w] = list[i];
    w += 1;
  }
  for (const item of ins) {
    next[w] = item;
    w += 1;
  }
  for (let i = idx + rm; i < list.length; i += 1) {
    next[w] = list[i];
    w += 1;
  }

  return next;
};

const spliceAt = (
  ch: readonly Descendant[],
  p: Path,
  idx: number,
  rm: number,
  ins: readonly Descendant[],
  expectedRemoved?: readonly Descendant[],
  mutateRootInPlace = false
): Descendant[] =>
  !p.length
    ? spliceList(ch, idx, rm, ins, expectedRemoved, mutateRootInPlace)
    : replaceAtPath(
        ch,
        p,
        (n) => {
          if (!isEl(n)) throw new Error('Expected element');

          return {
            ...n,
            children: spliceList(n.children, idx, rm, ins, expectedRemoved),
          };
        },
        mutateRootInPlace
      );

export const applyKernelStep = (
  children: readonly Descendant[],
  step: KernelStep,
  mutateRootInPlace = false
): Descendant[] => {
  switch (step.kind) {
    case 'text-splice': {
      return replaceAtPath(
        children,
        step.path,
        (n) => {
          if (!isTx(n)) throw new Error('Expected text');
          const rl = step.removed.length;

          if (
            step.offset < 0 ||
            step.offset + rl > n.text.length ||
            (rl > 0 &&
              n.text.slice(step.offset, step.offset + rl) !== step.removed)
          ) {
            throw new Error('Stale text-splice');
          }

          return {
            ...n,
            text:
              n.text.slice(0, step.offset) +
              step.inserted +
              n.text.slice(step.offset + rl),
          };
        },
        mutateRootInPlace
      );
    }
    case 'child-splice': {
      return spliceAt(
        children,
        step.path,
        step.index,
        step.removed.length,
        step.inserted,
        step.removed,
        mutateRootInPlace
      );
    }
    case 'replace-blocks': {
      return spliceAt(
        children,
        step.parentPath,
        step.startBlock,
        Math.max(0, step.endBlock - step.startBlock),
        step.inserted,
        step.removed,
        mutateRootInPlace
      );
    }
    case 'batch-splice': {
      let cur = mutateRootInPlace
        ? (children as Descendant[])
        : children.slice();

      for (const e of step.splices) {
        cur = spliceAt(
          cur,
          e.path,
          e.index,
          e.removed.length,
          e.inserted,
          e.removed,
          true
        );
      }

      return cur;
    }
    case 'node-props': {
      return replaceAtPath(
        children,
        step.path,
        (n) => {
          const next: Record<string, unknown> = {
            ...(n as unknown as Record<string, unknown>),
          };

          for (const k in step.next) {
            if (!Object.hasOwn(step.next, k)) continue;
            if (step.next[k] === undefined) delete next[k];
            else next[k] = step.next[k];
          }

          return next as unknown as Descendant;
        },
        mutateRootInPlace
      );
    }
    case 'replace-doc': {
      return step.next.slice();
    }
    case 'root-write': {
      return mutateRootInPlace ? (children as Descendant[]) : children.slice();
    }
    default: {
      throw new Error(`Unsupported kernel step kind`);
    }
  }
};

const eqPath = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const hasPrefix = (p: Path, pre: Path): boolean =>
  p.length > pre.length && pre.every((v, i) => p[i] === v);

const mapSplice = (
  p: Path,
  pp: Path,
  idx: number,
  rm: number,
  ins: number
): Path | null => {
  if (!hasPrefix(p, pp)) return p;
  const d = pp.length;
  const seg = p[d];

  if (seg < idx) return p;
  if (seg < idx + rm) return null;
  if (ins === rm) return p;
  const n = p.slice();

  n[d] = seg + ins - rm;

  return n;
};

const spanOf = (
  s: ChildSpliceStep | ReplaceStep
): [Path, number, number, number] =>
  s.kind === 'child-splice'
    ? [s.path, s.index, s.removed.length, s.inserted.length]
    : [
        s.parentPath,
        s.startBlock,
        Math.max(0, s.endBlock - s.startBlock),
        s.inserted.length,
      ];

export const mapPathThroughStep = (
  path: Path,
  step: KernelStep
): Path | null => {
  if (step.kind === 'child-splice' || step.kind === 'replace-blocks') {
    return mapSplice(path, ...spanOf(step));
  }
  if (step.kind === 'batch-splice') {
    let cur: Path | null = path;

    for (const s of step.splices) {
      if (!cur) return null;
      cur = mapSplice(
        cur,
        s.path,
        s.index,
        s.removed.length,
        s.inserted.length
      );
    }

    return cur;
  }

  return step.kind === 'replace-doc' ? null : path;
};

export const mapPointThroughStep = (
  point: Point,
  step: KernelStep
): Point | null => {
  const stepRoot = step.kind === 'root-write' ? step.root : undefined;
  const pointRoot = point.root;

  if ((pointRoot ?? 'main') !== (stepRoot ?? 'main')) {
    return point;
  }
  if (step.kind === 'root-write') {
    return point;
  }
  if (step.kind === 'text-splice') {
    if (!eqPath(point.path, step.path) || point.offset <= step.offset) {
      return point;
    }

    return {
      offset:
        point.offset <= step.offset + step.removed.length
          ? step.offset + step.inserted.length
          : Math.max(
              0,
              point.offset + step.inserted.length - step.removed.length
            ),
      path: point.path,
      ...(pointRoot !== undefined ? { root: pointRoot } : {}),
    };
  }
  const np = mapPathThroughStep(point.path, step);

  return !np
    ? null
    : np === point.path
      ? point
      : {
          offset: point.offset,
          path: np,
          ...(pointRoot !== undefined ? { root: pointRoot } : {}),
        };
};

const mapInt = (
  s: number,
  len: number,
  ts: number,
  tr: number,
  ti: number
): number | null => (ts + tr <= s ? ti - tr : s + len <= ts ? 0 : null);

const pathTouchesSpan = (
  target: Path,
  pp: Path,
  st: number,
  len: number
): boolean =>
  len > 0 &&
  hasPrefix(target, pp) &&
  target[pp.length] >= st &&
  target[pp.length] < st + len;

export const mapStepThroughStep = (
  step: KernelStep,
  through: KernelStep,
  footprint: 'after' | 'before' = 'before'
): KernelStep | null => {
  if (step.kind === 'replace-doc' || through.kind === 'replace-doc') {
    return null;
  }
  if (step.kind === 'root-write' || through.kind === 'root-write') {
    if (
      step.kind === 'root-write' &&
      through.kind === 'root-write' &&
      step.root === through.root
    ) {
      return null;
    }

    return step;
  }
  if (step.kind === 'batch-splice') {
    const mapped: BatchSpliceEntry[] = [];

    for (const entry of step.splices) {
      const m = mapStepThroughStep(
        {
          index: entry.index,
          inserted: entry.inserted,
          kind: 'child-splice',
          path: entry.path,
          removed: entry.removed,
        },
        through,
        footprint
      );

      if (m?.kind !== 'child-splice') return null;
      mapped.push({
        index: m.index,
        inserted: m.inserted,
        path: m.path,
        removed: m.removed,
      });
    }

    return { kind: 'batch-splice', splices: mapped };
  }
  if (through.kind === 'batch-splice') {
    let cur: KernelStep | null = step;

    for (const entry of through.splices) {
      if (!cur) return null;
      cur = mapStepThroughStep(
        cur,
        {
          index: entry.index,
          inserted: entry.inserted,
          kind: 'child-splice',
          path: entry.path,
          removed: entry.removed,
        },
        footprint
      );
    }

    return cur;
  }
  if (step.kind === 'text-splice') {
    if (through.kind === 'text-splice') {
      if (!eqPath(step.path, through.path)) return step;
      const stepLen =
        footprint === 'after' ? step.inserted.length : step.removed.length;
      const d = mapInt(
        step.offset,
        stepLen,
        through.offset,
        through.removed.length,
        through.inserted.length
      );

      return d === null ? null : { ...step, offset: step.offset + d };
    }
    if (through.kind === 'node-props') {
      return eqPath(step.path, through.path) ? null : step;
    }
    const np = mapPathThroughStep(step.path, through);

    return np ? (np === step.path ? step : { ...step, path: np }) : null;
  }
  if (step.kind === 'node-props') {
    if (through.kind === 'text-splice') return step;
    if (through.kind === 'node-props') {
      return eqPath(step.path, through.path) ? null : step;
    }
    const np = mapPathThroughStep(step.path, through);

    return np ? (np === step.path ? step : { ...step, path: np }) : null;
  }

  const [pp, st, rm, ins] = spanOf(step);
  const stepLen = footprint === 'after' ? ins : rm;

  if (through.kind === 'text-splice' || through.kind === 'node-props') {
    return pathTouchesSpan(through.path, pp, st, stepLen) ? null : step;
  }

  const [tpp, tst, trm, tins] = spanOf(through);

  if (eqPath(pp, tpp)) {
    const d = mapInt(st, stepLen, tst, trm, tins);

    if (d === null) return null;
    if (d === 0) return step;

    return step.kind === 'child-splice'
      ? { ...step, index: st + d }
      : {
          ...step,
          endBlock: step.endBlock + d,
          startBlock: step.startBlock + d,
        };
  }
  if (pathTouchesSpan(tpp, pp, st, stepLen)) return null;
  const np = mapPathThroughStep(pp, through);

  if (!np) return null;

  return np === pp
    ? step
    : step.kind === 'child-splice'
      ? { ...step, path: np }
      : { ...step, parentPath: np };
};
