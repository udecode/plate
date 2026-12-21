import { cloneValue, pathEquals, sameValue, type Step } from '../core';

/**
 * Wordgard-style disjoint `{ rem, add }` mark modification.
 *
 * For set-valued marks (`set: true`), `rem` and `add` are disjoint arrays of
 * removed and added elements. For scalar marks, `hasRem`/`hasAdd` distinguish
 * cleared marks from explicit values so `undefined`/`null`/`false` stay unambiguous.
 */
export interface MarkModification {
  readonly add: unknown;
  readonly hasAdd: boolean;
  readonly hasRem: boolean;
  readonly key: string;
  readonly rem: unknown;
  readonly set?: boolean;
}

const SET_VALUED_MARK_KEYS = new Set(['authored']);

function isSetValuedMarkKey(
  key: string,
  prevVal: unknown,
  nextVal: unknown
): boolean {
  if (SET_VALUED_MARK_KEYS.has(key)) {
    return (
      (prevVal === undefined || prevVal === null || Array.isArray(prevVal)) &&
      (nextVal === undefined || nextVal === null || Array.isArray(nextVal))
    );
  }
  return false;
}

export function setValuedMarkElementKey(item: unknown): string {
  return setElementKey(item);
}

function setElementKey(item: unknown): string {
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const rec = item as Record<string, unknown>;
    if (typeof rec.change === 'string' && rec.change.length > 0) {
      return `change:${rec.change}`;
    }
    if (typeof rec.id === 'string' && rec.id.length > 0) {
      return `id:${rec.id}`;
    }
  }
  return `val:${JSON.stringify(item)}`;
}

function unionSetElements(
  a: readonly unknown[],
  b: readonly unknown[]
): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  for (const item of a) {
    const k = setElementKey(item);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(item);
    }
  }
  for (const item of b) {
    const k = setElementKey(item);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(item);
    }
  }
  return out;
}

function subtractSetElements(
  base: readonly unknown[],
  toRemove: readonly unknown[]
): unknown[] {
  if (base.length === 0 || toRemove.length === 0) return base.slice();
  const removeKeys = new Set(toRemove.map(setElementKey));
  return base.filter((item) => !removeKeys.has(setElementKey(item)));
}

/**
 * Computes minimal disjoint `{ rem, add }` mark modifications from a leaf mark
 * `prev` -> `next` transition.
 */
export function diffMarkRecords(
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): readonly MarkModification[] {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  const mods: MarkModification[] = [];

  for (const key of keys) {
    const prevVal = Object.hasOwn(prev, key) ? prev[key] : undefined;
    const nextVal = Object.hasOwn(next, key) ? next[key] : undefined;
    if (sameValue(prevVal, nextVal)) continue;

    if (isSetValuedMarkKey(key, prevVal, nextVal)) {
      const prevArr = Array.isArray(prevVal) ? prevVal : [];
      const nextArr = Array.isArray(nextVal) ? nextVal : [];
      const prevByKey = new Map(
        prevArr.map((item) => [setElementKey(item), item])
      );
      const nextByKey = new Map(
        nextArr.map((item) => [setElementKey(item), item])
      );

      const rem: unknown[] = [];
      const add: unknown[] = [];
      for (const [k, item] of prevByKey) {
        const nextItem = nextByKey.get(k);
        if (nextItem === undefined || !sameValue(item, nextItem)) {
          rem.push(item);
        }
      }
      for (const [k, item] of nextByKey) {
        const prevItem = prevByKey.get(k);
        if (prevItem === undefined || !sameValue(prevItem, item)) {
          add.push(item);
        }
      }
      // Always emit a set-valued mod when `null` clears an empty/existing list
      // so transform/patch canonicalizes `null` -> `undefined` cleanly.
      if (
        rem.length > 0 ||
        add.length > 0 ||
        prevVal === null ||
        nextVal === null
      ) {
        mods.push({
          add,
          hasAdd: add.length > 0,
          hasRem: rem.length > 0,
          key,
          rem,
          set: true,
        });
      }
      continue;
    }

    const hasRem = prevVal !== undefined;
    const hasAdd = nextVal !== undefined;
    if (!hasRem && !hasAdd) continue;
    mods.push({
      add: nextVal,
      hasAdd,
      hasRem,
      key,
      rem: prevVal,
    });
  }

  return mods;
}

/** Inverts a list of mark modifications by swapping `rem` and `add`. */
export function invertMarkModifications(
  mods: readonly MarkModification[]
): readonly MarkModification[] {
  return mods.map((mod) => ({
    add: mod.rem,
    hasAdd: mod.hasRem,
    hasRem: mod.hasAdd,
    key: mod.key,
    rem: mod.add,
    ...(mod.set ? { set: true } : {}),
  }));
}

/**
 * Composes two sequential mark modification lists into one minimal disjoint list
 * (Wordgard `combineModifications`). Opposite edits cancel cleanly.
 */
export function composeMarkModifications(
  a: readonly MarkModification[],
  b: readonly MarkModification[]
): readonly MarkModification[] {
  if (a.length === 0) return b;
  if (b.length === 0) return a;

  const result = a.slice();
  for (const mod of b) {
    const matchIdx = result.findIndex((m) => m.key === mod.key);
    if (matchIdx === -1) {
      result.push(mod);
      continue;
    }
    const prev = result[matchIdx];
    if (mod.set && prev.set) {
      const prevAdd = Array.isArray(prev.add) ? prev.add : [];
      const prevRem = Array.isArray(prev.rem) ? prev.rem : [];
      const modAdd = Array.isArray(mod.add) ? mod.add : [];
      const modRem = Array.isArray(mod.rem) ? mod.rem : [];

      let plus = unionSetElements(subtractSetElements(prevAdd, modRem), modAdd);
      let minus = unionSetElements(
        subtractSetElements(prevRem, modAdd),
        modRem
      );
      const sharedKeys = new Set(
        plus.map(setElementKey).filter((k) =>
          minus.some(
            (m) =>
              setElementKey(m) === k &&
              sameValue(
                plus.find((p) => setElementKey(p) === k),
                m
              )
          )
        )
      );
      if (sharedKeys.size > 0) {
        plus = plus.filter((item) => !sharedKeys.has(setElementKey(item)));
        minus = minus.filter((item) => !sharedKeys.has(setElementKey(item)));
      }
      if (plus.length > 0 || minus.length > 0) {
        result[matchIdx] = {
          add: plus,
          hasAdd: plus.length > 0,
          hasRem: minus.length > 0,
          key: mod.key,
          rem: minus,
          set: true,
        };
      } else {
        result.splice(matchIdx, 1);
      }
      continue;
    }

    if (!prev.hasRem && !mod.hasAdd) {
      result.splice(matchIdx, 1);
    } else if (prev.hasRem && mod.hasAdd && sameValue(prev.rem, mod.add)) {
      result.splice(matchIdx, 1);
    } else {
      result[matchIdx] = {
        add: mod.add,
        hasAdd: mod.hasAdd,
        hasRem: prev.hasRem,
        key: mod.key,
        rem: prev.rem,
      };
    }
  }
  return result;
}

/**
 * Transforms `mods` across concurrent `over` starting from the same leaf
 * (Wordgard `transformModifications`), ensuring TP1 convergence for scalar
 * and set-valued marks without shifting text offsets.
 */
export function transformMarkModifications(
  mods: readonly MarkModification[],
  over: readonly MarkModification[],
  before: boolean
): readonly MarkModification[] {
  if (mods.length === 0 || over.length === 0) return mods;

  const overByKey = new Map(over.map((m) => [m.key, m]));
  const result: MarkModification[] = [];
  for (const mod of mods) {
    const other = overByKey.get(mod.key);
    if (!other) {
      result.push(mod);
      continue;
    }

    if (mod.set && other.set) {
      const modAdd = Array.isArray(mod.add) ? mod.add : [];
      const modRem = Array.isArray(mod.rem) ? mod.rem : [];
      const otherAdd = Array.isArray(other.add) ? other.add : [];
      const otherRem = Array.isArray(other.rem) ? other.rem : [];

      const modAddByKey = new Map(modAdd.map((it) => [setElementKey(it), it]));
      const modRemByKey = new Map(modRem.map((it) => [setElementKey(it), it]));
      const otherAddByKey = new Map(
        otherAdd.map((it) => [setElementKey(it), it])
      );
      const otherRemByKey = new Map(
        otherRem.map((it) => [setElementKey(it), it])
      );

      const touchedKeys = new Set([
        ...modAddByKey.keys(),
        ...modRemByKey.keys(),
      ]);
      const plus: unknown[] = [];
      const minus: unknown[] = [];

      for (const k of touchedKeys) {
        const modHasAdd = modAddByKey.has(k);
        const modHasRem = modRemByKey.has(k);
        const otherHasAdd = otherAddByKey.has(k);
        const otherHasRem = otherRemByKey.has(k);
        const modAddVal = modAddByKey.get(k);
        const modRemVal = modRemByKey.get(k);
        const otherAddVal = otherAddByKey.get(k);

        if (!otherHasAdd && !otherHasRem) {
          if (modHasRem) minus.push(modRemVal);
          if (modHasAdd) plus.push(modAddVal);
          continue;
        }

        // Remove-wins semantics matching authored mark lists: if `other`
        // purely removed `k`, any concurrent update or removal of `k` yields.
        if (otherHasRem && !otherHasAdd) {
          continue;
        }

        // If `mod` purely removed `k` while `other` added/updated `k`, remove
        // `other`'s added value so both orders converge to removed.
        if (modHasRem && !modHasAdd) {
          if (otherHasAdd) minus.push(otherAddVal);
          continue;
        }

        // Both `mod` and `other` added or updated `k`.
        if (modHasAdd && otherHasAdd) {
          if (sameValue(modAddVal, otherAddVal)) {
            continue;
          }
          if (!before) {
            minus.push(otherAddVal);
            plus.push(modAddVal);
          }
        }
      }

      if (plus.length > 0 || minus.length > 0) {
        result.push({
          add: plus,
          hasAdd: plus.length > 0,
          hasRem: minus.length > 0,
          key: mod.key,
          rem: minus,
          set: true,
        });
      } else {
        // Emit an empty set-mod so markModificationsToPatch canonicalizes `null` -> `undefined`
        // (and emits nothing when baseVal is already `undefined` or an array).
        result.push({
          add: [],
          hasAdd: false,
          hasRem: false,
          key: mod.key,
          rem: [],
          set: true,
        });
      }
      continue;
    }

    if (
      mod.hasAdd === other.hasAdd &&
      (!mod.hasAdd || sameValue(mod.add, other.add))
    ) {
      continue;
    }

    if (!before) {
      if ((mod.hasAdd || !other.hasAdd) && (mod.hasAdd || other.hasAdd)) {
        result.push({
          add: mod.add,
          hasAdd: mod.hasAdd,
          hasRem: other.hasAdd,
          key: mod.key,
          rem: other.add,
        });
      }
    } else if (mod.hasAdd && !other.hasAdd) {
      result.push({
        add: mod.add,
        hasAdd: true,
        hasRem: false,
        key: mod.key,
        rem: undefined,
      });
    }
  }

  return result;
}

/**
 * Projects disjoint mark modifications back onto a `setLeafMarks` `{ prev, next }`
 * pair relative to the leaf's pre-step record values.
 */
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
    const baseVal = Object.hasOwn(baseValues, mod.key)
      ? baseValues[mod.key]
      : undefined;
    if (mod.set) {
      const baseArr = Array.isArray(baseVal) ? baseVal : [];
      const remArr = Array.isArray(mod.rem) ? mod.rem : [];
      const addArr = Array.isArray(mod.add) ? mod.add : [];
      const afterRem = subtractSetElements(baseArr, remArr);
      const baseOrder = options?.baseOrderByKey?.get(mod.key);
      const combined = unionSetElements(afterRem, addArr);
      const finalArr = combined.sort((x, y) => {
        const kx = setElementKey(x);
        const ky = setElementKey(y);
        if (baseOrder) {
          const ox = baseOrder.get(kx);
          const oy = baseOrder.get(ky);
          if (ox !== undefined && oy !== undefined) return ox - oy;
          if (ox !== undefined) return -1;
          if (oy !== undefined) return 1;
        }
        return kx < ky ? -1 : kx > ky ? 1 : 0;
      });
      const nextVal = finalArr.length > 0 ? finalArr : undefined;
      if (!sameValue(baseVal, nextVal)) {
        prev[mod.key] = baseVal;
        next[mod.key] = nextVal;
        hasChanges = true;
      }
      continue;
    }

    const nextVal = mod.hasAdd ? mod.add : undefined;
    if (!sameValue(baseVal, nextVal)) {
      prev[mod.key] = baseVal;
      next[mod.key] = nextVal;
      hasChanges = true;
    }
  }

  return { hasChanges, next, prev };
}

function tryComposeAdjacentSteps(a: Step, b: Step): readonly Step[] | null {
  if (
    a.kind === 'spliceText' &&
    b.kind === 'spliceText' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    // Contiguous forward insert: insert 'a' at 0, then insert 'b' at 1 -> insert 'ab' at 0.
    if (
      a.removed.length === 0 &&
      b.removed.length === 0 &&
      b.offset === a.offset + a.insert.length
    ) {
      return [
        {
          ...a,
          insert: a.insert + b.insert,
        },
      ];
    }
    // Contiguous backspace: delete at k, then delete immediately before k.
    if (
      a.insert.length === 0 &&
      b.insert.length === 0 &&
      b.offset + b.removed.length === a.offset
    ) {
      return [
        {
          ...b,
          removed: b.removed + a.removed,
        },
      ];
    }
    // Contiguous forward delete at same offset.
    if (
      a.insert.length === 0 &&
      b.insert.length === 0 &&
      b.offset === a.offset
    ) {
      return [
        {
          ...a,
          removed: a.removed + b.removed,
        },
      ];
    }
    // Backspace immediately erasing tail of prior insert.
    if (
      a.removed.length === 0 &&
      b.insert.length === 0 &&
      b.offset >= a.offset &&
      b.offset + b.removed.length <= a.offset + a.insert.length
    ) {
      const rel = b.offset - a.offset;
      const sliced =
        a.insert.slice(0, rel) + a.insert.slice(rel + b.removed.length);
      if (sliced.length === 0) return [];
      return [{ ...a, insert: sliced }];
    }
    return null;
  }

  if (
    a.kind === 'setLeafMarks' &&
    b.kind === 'setLeafMarks' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    const composed = composeMarkModifications(
      diffMarkRecords(a.prev, a.next),
      diffMarkRecords(b.prev, b.next)
    );
    if (composed.length === 0) return [];
    const baseValues: Record<string, unknown> = { ...b.prev };
    for (const key of Object.keys(a.next)) {
      if (!Object.hasOwn(a.prev, key)) baseValues[key] = undefined;
    }
    for (const key of Object.keys(a.prev)) {
      baseValues[key] = a.prev[key];
    }
    const patch = markModificationsToPatch(baseValues, composed);
    if (!patch.hasChanges) return [];
    return [{ ...a, next: patch.next, prev: patch.prev }];
  }

  if (
    a.kind === 'setProps' &&
    b.kind === 'setProps' &&
    a.root === b.root &&
    pathEquals(a.path, b.path) &&
    !Object.hasOwn(a.prev, 'authored') &&
    !Object.hasOwn(a.next, 'authored') &&
    !Object.hasOwn(b.prev, 'authored') &&
    !Object.hasOwn(b.next, 'authored')
  ) {
    const keys = new Set([
      ...Object.keys(a.prev),
      ...Object.keys(a.next),
      ...Object.keys(b.prev),
      ...Object.keys(b.next),
    ]);
    const prev: Record<string, unknown> = {};
    const next: Record<string, unknown> = {};
    let hasChanges = false;
    for (const key of keys) {
      const initialVal = Object.hasOwn(a.prev, key)
        ? a.prev[key]
        : Object.hasOwn(a.next, key)
          ? undefined
          : b.prev[key];
      const finalVal = Object.hasOwn(b.next, key)
        ? b.next[key]
        : Object.hasOwn(b.prev, key)
          ? undefined
          : Object.hasOwn(a.next, key)
            ? a.next[key]
            : undefined;
      if (!sameValue(initialVal, finalVal)) {
        prev[key] = initialVal;
        next[key] = finalVal;
        hasChanges = true;
      }
    }
    if (!hasChanges) return [];
    return [{ ...a, next, prev }];
  }

  return null;
}

/**
 * Losslessly composes two sequential step lists for dual-bucket `openUpdate`
 * accumulation and run-length Eg-walker event span coalescing.
 */
export function composeStepLists(
  first: readonly Step[],
  second: readonly Step[]
): Step[] {
  if (first.length === 0) return cloneValue([...second]);
  if (second.length === 0) return cloneValue([...first]);

  const out: Step[] = cloneValue([...first]);
  for (const rawNext of second) {
    const step = cloneValue(rawNext);
    const prev = out.at(-1);
    if (!prev) {
      out.push(step);
      continue;
    }
    const merged = tryComposeAdjacentSteps(prev, step);
    if (merged !== null) {
      out.pop();
      for (const item of merged) out.push(item);
    } else {
      out.push(step);
    }
  }
  return out;
}
