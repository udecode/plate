import { cloneValue, pathEquals, sameValue, type Step } from '../core';

/**
 * Wordgard-style disjoint `{ rem, add }` mark modification.
 */
export interface MarkModification {
  readonly add: unknown;
  readonly hasAdd: boolean;
  readonly hasRem: boolean;
  readonly key: string;
  readonly rem: unknown;
  readonly set?: boolean;
}

const asList = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const isSetOrEmpty = (v: unknown): boolean =>
  v === undefined || v === null || Array.isArray(v);

export function setValuedMarkElementKey(item: unknown): string {
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const r = item as Record<string, unknown>;
    if (typeof r.change === 'string' && r.change) return `change:${r.change}`;
    if (typeof r.id === 'string' && r.id) return `id:${r.id}`;
  }
  return `val:${JSON.stringify(item)}`;
}

const toKeyMap = (items: readonly unknown[]) => {
  const m = new Map<string, unknown>();
  for (const x of items) m.set(setValuedMarkElementKey(x), x);
  return m;
};

function unionSet(a: readonly unknown[], b: readonly unknown[]): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  for (const list of [a, b]) {
    for (const x of list) {
      const k = setValuedMarkElementKey(x);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(x);
      }
    }
  }
  return out;
}

function subSet(base: readonly unknown[], rem: readonly unknown[]): unknown[] {
  if (!base.length || !rem.length) return base.slice();
  const drop = new Set(rem.map(setValuedMarkElementKey));
  return base.filter((x) => !drop.has(setValuedMarkElementKey(x)));
}

const makeSetMod = (
  key: string,
  rem: unknown[],
  add: unknown[]
): MarkModification => ({
  add,
  hasAdd: add.length > 0,
  hasRem: rem.length > 0,
  key,
  rem,
  set: true,
});

/** Computes minimal disjoint `{ rem, add }` mark modifications from `prev` -> `next`. */
export function diffMarkRecords(
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): readonly MarkModification[] {
  const mods: MarkModification[] = [];
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const pv = Object.hasOwn(prev, key) ? prev[key] : undefined;
    const nv = Object.hasOwn(next, key) ? next[key] : undefined;
    if (sameValue(pv, nv)) continue;
    if (key === 'authored' && isSetOrEmpty(pv) && isSetOrEmpty(nv)) {
      const pm = toKeyMap(asList(pv));
      const nm = toKeyMap(asList(nv));
      const rem: unknown[] = [];
      const add: unknown[] = [];
      for (const [k, v] of pm) {
        if (!nm.has(k) || !sameValue(v, nm.get(k))) rem.push(v);
      }
      for (const [k, v] of nm) {
        if (!pm.has(k) || !sameValue(pm.get(k), v)) add.push(v);
      }
      if (rem.length || add.length || pv === null || nv === null) {
        mods.push(makeSetMod(key, rem, add));
      }
      continue;
    }
    if (pv !== undefined || nv !== undefined) {
      mods.push({
        add: nv,
        hasAdd: nv !== undefined,
        hasRem: pv !== undefined,
        key,
        rem: pv,
      });
    }
  }
  return mods;
}

/** Inverts a list of mark modifications by swapping `rem` and `add`. */
export function invertMarkModifications(
  mods: readonly MarkModification[]
): readonly MarkModification[] {
  return mods.map((m) => ({
    add: m.rem,
    hasAdd: m.hasRem,
    hasRem: m.hasAdd,
    key: m.key,
    rem: m.add,
    ...(m.set ? { set: true } : {}),
  }));
}

/** Composes two sequential mark modification lists into one minimal disjoint list. */
export function composeMarkModifications(
  a: readonly MarkModification[],
  b: readonly MarkModification[]
): readonly MarkModification[] {
  if (!a.length) return b;
  if (!b.length) return a;
  const out = a.slice();
  for (const mod of b) {
    const idx = out.findIndex((m) => m.key === mod.key);
    if (idx === -1) {
      out.push(mod);
      continue;
    }
    const prev = out[idx];
    if (mod.set && prev.set) {
      let plus = unionSet(
        subSet(asList(prev.add), asList(mod.rem)),
        asList(mod.add)
      );
      let minus = unionSet(
        subSet(asList(prev.rem), asList(mod.add)),
        asList(mod.rem)
      );
      const pm = toKeyMap(plus);
      const shared = new Set(
        minus
          .map((x) => [setValuedMarkElementKey(x), x] as const)
          .filter(([k, x]) => pm.has(k) && sameValue(pm.get(k), x))
          .map(([k]) => k)
      );
      if (shared.size) {
        plus = plus.filter((x) => !shared.has(setValuedMarkElementKey(x)));
        minus = minus.filter((x) => !shared.has(setValuedMarkElementKey(x)));
      }
      if (plus.length || minus.length) {
        out[idx] = makeSetMod(mod.key, minus, plus);
      } else out.splice(idx, 1);
    } else if (
      (!prev.hasRem && !mod.hasAdd) ||
      (prev.hasRem && mod.hasAdd && sameValue(prev.rem, mod.add))
    ) {
      out.splice(idx, 1);
    } else {
      out[idx] = { ...mod, hasRem: prev.hasRem, rem: prev.rem };
    }
  }
  return out;
}

/** Transforms `mods` across concurrent `over` starting from the same leaf. */
export function transformMarkModifications(
  mods: readonly MarkModification[],
  over: readonly MarkModification[],
  before: boolean
): readonly MarkModification[] {
  if (!mods.length || !over.length) return mods;
  const overByKey = new Map(over.map((m) => [m.key, m]));
  const out: MarkModification[] = [];
  for (const mod of mods) {
    const other = overByKey.get(mod.key);
    if (!other) {
      out.push(mod);
      continue;
    }
    if (mod.set && other.set) {
      const mAdd = toKeyMap(asList(mod.add));
      const mRem = toKeyMap(asList(mod.rem));
      const oAdd = toKeyMap(asList(other.add));
      const oRem = toKeyMap(asList(other.rem));
      const plus: unknown[] = [];
      const minus: unknown[] = [];
      for (const k of new Set([...mAdd.keys(), ...mRem.keys()])) {
        const ha = mAdd.has(k);
        const hr = mRem.has(k);
        const oa = oAdd.has(k);
        const or = oRem.has(k);
        if (!oa && !or) {
          if (hr) minus.push(mRem.get(k));
          if (ha) plus.push(mAdd.get(k));
        } else if (or && !oa) {
          continue;
        } else if (hr && !ha) {
          if (oa) minus.push(oAdd.get(k));
        } else if (
          ha &&
          oa &&
          !sameValue(mAdd.get(k), oAdd.get(k)) &&
          !before
        ) {
          minus.push(oAdd.get(k));
          plus.push(mAdd.get(k));
        }
      }
      out.push(makeSetMod(mod.key, minus, plus));
      continue;
    }
    if (
      mod.hasAdd === other.hasAdd &&
      (!mod.hasAdd || sameValue(mod.add, other.add))
    ) {
      continue;
    }
    if (!before && (mod.hasAdd || other.hasAdd)) {
      out.push({
        add: mod.add,
        hasAdd: mod.hasAdd,
        hasRem: other.hasAdd,
        key: mod.key,
        rem: other.add,
      });
    } else if (before && mod.hasAdd && !other.hasAdd) {
      out.push({
        add: mod.add,
        hasAdd: true,
        hasRem: false,
        key: mod.key,
        rem: undefined,
      });
    }
  }
  return out;
}

/** Projects disjoint mark modifications back onto a `setLeafMarks` `{ prev, next }` pair. */
export function markModificationsToPatch(
  baseValues: Readonly<Record<string, unknown>>,
  mods: readonly MarkModification[],
  options?: Readonly<{
    readonly baseOrderByKey?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  }>
): {
  readonly hasChanges: boolean;
  readonly next: Record<string, unknown>;
  readonly prev: Record<string, unknown>;
} {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let hasChanges = false;
  for (const mod of mods) {
    const bv = Object.hasOwn(baseValues, mod.key)
      ? baseValues[mod.key]
      : undefined;
    let nv: unknown;
    if (mod.set) {
      const ord = options?.baseOrderByKey?.get(mod.key);
      const arr = unionSet(
        subSet(asList(bv), asList(mod.rem)),
        asList(mod.add)
      ).sort((x, y) => {
        const kx = setValuedMarkElementKey(x);
        const ky = setValuedMarkElementKey(y);
        if (ord) {
          const ox = ord.get(kx);
          const oy = ord.get(ky);
          if (ox !== undefined || oy !== undefined) {
            return ox === undefined ? 1 : oy === undefined ? -1 : ox - oy;
          }
        }
        return kx < ky ? -1 : kx > ky ? 1 : 0;
      });
      nv = arr.length ? arr : undefined;
    } else {
      nv = mod.hasAdd ? mod.add : undefined;
    }
    if (!sameValue(bv, nv)) {
      prev[mod.key] = bv;
      next[mod.key] = nv;
      hasChanges = true;
    }
  }
  return { hasChanges, next, prev };
}

function tryComposeAdjacentSteps(a: Step, b: Step): readonly Step[] | null {
  if (
    a.kind !== b.kind ||
    !('path' in a) ||
    !('path' in b) ||
    a.root !== b.root ||
    !pathEquals(a.path, b.path)
  ) {
    return null;
  }
  if (a.kind === 'spliceText' && b.kind === 'spliceText') {
    if (!a.removed && !b.removed && b.offset === a.offset + a.insert.length) {
      return [{ ...a, insert: a.insert + b.insert }];
    }
    if (!a.insert && !b.insert) {
      if (b.offset + b.removed.length === a.offset) {
        return [{ ...b, removed: b.removed + a.removed }];
      }
      if (b.offset === a.offset) {
        return [{ ...a, removed: a.removed + b.removed }];
      }
    }
    if (
      !a.removed &&
      !b.insert &&
      b.offset >= a.offset &&
      b.offset + b.removed.length <= a.offset + a.insert.length
    ) {
      const rel = b.offset - a.offset;
      const sliced =
        a.insert.slice(0, rel) + a.insert.slice(rel + b.removed.length);
      return sliced ? [{ ...a, insert: sliced }] : [];
    }
    return null;
  }
  if (a.kind === 'setLeafMarks' && b.kind === 'setLeafMarks') {
    const composed = composeMarkModifications(
      diffMarkRecords(a.prev, a.next),
      diffMarkRecords(b.prev, b.next)
    );
    if (!composed.length) return [];
    const base: Record<string, unknown> = { ...b.prev };
    for (const k of Object.keys(a.next)) {
      if (!Object.hasOwn(a.prev, k)) base[k] = undefined;
    }
    Object.assign(base, a.prev);
    const patch = markModificationsToPatch(base, composed);
    return patch.hasChanges
      ? [{ ...a, next: patch.next, prev: patch.prev }]
      : [];
  }
  if (
    a.kind === 'setProps' &&
    b.kind === 'setProps' &&
    !Object.hasOwn(a.prev, 'authored') &&
    !Object.hasOwn(a.next, 'authored') &&
    !Object.hasOwn(b.prev, 'authored') &&
    !Object.hasOwn(b.next, 'authored')
  ) {
    const prev: Record<string, unknown> = {};
    const next: Record<string, unknown> = {};
    let hasChanges = false;
    for (const k of new Set([
      ...Object.keys(a.prev),
      ...Object.keys(a.next),
      ...Object.keys(b.prev),
      ...Object.keys(b.next),
    ])) {
      const iv = Object.hasOwn(a.prev, k)
        ? a.prev[k]
        : Object.hasOwn(a.next, k)
          ? undefined
          : b.prev[k];
      const fv = Object.hasOwn(b.next, k)
        ? b.next[k]
        : Object.hasOwn(b.prev, k)
          ? undefined
          : Object.hasOwn(a.next, k)
            ? a.next[k]
            : undefined;
      if (!sameValue(iv, fv)) {
        prev[k] = iv;
        next[k] = fv;
        hasChanges = true;
      }
    }
    return hasChanges ? [{ ...a, next, prev }] : [];
  }
  return null;
}

/** Appends and composes `steps` onto mutable `out` in O(steps) without re-cloning `out`. */
export function appendComposedSteps(
  out: Step[],
  steps: readonly Step[],
  cloneIncoming = true
): Step[] {
  for (const raw of steps) {
    const step = cloneIncoming ? cloneValue(raw) : raw;
    const prev = out.at(-1);
    const merged = prev ? tryComposeAdjacentSteps(prev, step) : null;
    if (merged !== null) {
      out.pop();
      out.push(...merged);
    } else {
      out.push(step);
    }
  }
  return out;
}

/** Losslessly composes two sequential step lists. */
export function composeStepLists(
  first: readonly Step[],
  second: readonly Step[]
): Step[] {
  if (!first.length) return cloneValue([...second]);
  if (!second.length) return cloneValue([...first]);
  return appendComposedSteps(cloneValue([...first]), second, true);
}
