import { cloneValue, sameValue } from '../clone';

/** Computes minimal `{ prev, next }` record diff, optionally skipping one key. */
export function diffRecord(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
  skipKey?: string
): {
  readonly next: Record<string, unknown>;
  readonly prev: Record<string, unknown>;
} | null {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let diff = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === skipKey || sameValue(a[k], b[k])) continue;
    prev[k] = Object.hasOwn(a, k) ? cloneValue(a[k]) : undefined;
    next[k] = Object.hasOwn(b, k) ? cloneValue(b[k]) : undefined;
    diff = true;
  }
  return diff ? { next, prev } : null;
}

const isPrimArr = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) &&
  v.every(
    (x) =>
      x === null ||
      x === undefined ||
      typeof x === 'number' ||
      typeof x === 'string' ||
      typeof x === 'boolean'
  );

const primArrEq = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

export function toAuthoredEntries(value: unknown) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const out: Array<{
    readonly id: string;
    readonly mark: Readonly<Record<string, unknown>>;
  }> = [];
  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      typeof (item as Record<string, unknown>).kind !== 'string'
    ) {
      return null;
    }
    const r = item as Readonly<Record<string, unknown>>;
    const id =
      typeof r.change === 'string' && r.change
        ? r.change
        : typeof r.id === 'string' && r.id
          ? r.id
          : null;
    if (!id) return null;
    out.push({ id, mark: r });
  }
  return out;
}

function mergeAuthoredPropLists(
  aBaseRaw: unknown,
  aValRaw: unknown,
  bBaseRaw: unknown,
  bValRaw: unknown,
  aWins: boolean
) {
  const aB = toAuthoredEntries(aBaseRaw);
  const aV = toAuthoredEntries(aValRaw);
  const bB = toAuthoredEntries(bBaseRaw);
  const bV = toAuthoredEntries(bValRaw);
  if (!aB || !aV || !bB || !bV) return null;
  const aBIds = new Set(aB.map((e) => e.id));
  const bBIds = new Set(bB.map((e) => e.id));
  const aById = new Map(aV.map((e) => [e.id, e.mark]));
  const bById = new Map(bV.map((e) => [e.id, e.mark]));
  const remA = aB.filter((e) => !aById.has(e.id));
  const remB = bB.filter((e) => !bById.has(e.id));
  const remIds = new Set([...remA, ...remB].map((e) => e.id));
  const addA = aV.filter((e) => !aBIds.has(e.id));
  const addB = bV.filter((e) => !bBIds.has(e.id));
  const merged: Array<Readonly<Record<string, unknown>>> = [];
  const seen = new Set<string>();
  const push = (id: string, m: Readonly<Record<string, unknown>>) => {
    if (!seen.has(id) && !remIds.has(id)) {
      seen.add(id);
      merged.push(m);
    }
  };
  for (const list of aWins ? [aB, bB] : [bB, aB]) {
    for (const e of list) {
      push(
        e.id,
        aWins
          ? (aById.get(e.id) ?? bById.get(e.id) ?? e.mark)
          : (bById.get(e.id) ?? aById.get(e.id) ?? e.mark)
      );
    }
  }
  for (const list of aWins ? [addA, addB] : [addB, addA]) {
    for (const e of list) push(e.id, e.mark);
  }
  return {
    addA: addA.map((e) => e.mark),
    addB: addB.map((e) => e.mark),
    merged: merged.length ? merged : undefined,
    remA: remA.map((e) => e.mark),
    remB: remB.map((e) => e.mark),
  };
}

export function mergePropMaps(
  aPrev: Readonly<Record<string, unknown>>,
  aNext: Readonly<Record<string, unknown>>,
  bPrev: Readonly<Record<string, unknown>>,
  bNext: Readonly<Record<string, unknown>>,
  aWins: boolean,
  pendingProps: boolean
) {
  const aNextOut: Record<string, unknown> = {};
  const aPrevOut: Record<string, unknown> = {};
  const bNextOut: Record<string, unknown> = {};
  const bPrevOut: Record<string, unknown> = {};
  let aChg = false;
  let bChg = false;
  const keys = new Set([
    ...Object.keys(aPrev),
    ...Object.keys(aNext),
    ...Object.keys(bPrev),
    ...Object.keys(bNext),
  ]);
  const auth =
    keys.has('authored') &&
    (Object.hasOwn(aNext, 'authored') || Object.hasOwn(aPrev, 'authored')) &&
    (Object.hasOwn(bNext, 'authored') || Object.hasOwn(bPrev, 'authored'))
      ? mergeAuthoredPropLists(
          aPrev.authored,
          aNext.authored,
          bPrev.authored,
          bNext.authored,
          aWins
        )
      : null;

  const setOut = (k: string, bVal: unknown, aVal: unknown, merged: unknown) => {
    if (!sameValue(merged, bVal)) {
      aPrevOut[k] = bVal;
      aNextOut[k] = merged;
      aChg = true;
    }
    if (!sameValue(merged, aVal)) {
      bPrevOut[k] = aVal;
      bNextOut[k] = merged;
      bChg = true;
    }
  };

  for (const k of keys) {
    const inA = Object.hasOwn(aNext, k) || Object.hasOwn(aPrev, k);
    const inB = Object.hasOwn(bNext, k) || Object.hasOwn(bPrev, k);
    const aVal = Object.hasOwn(aNext, k) ? aNext[k] : undefined;
    const bVal = Object.hasOwn(bNext, k) ? bNext[k] : undefined;
    if (inA && inB) {
      if (k === 'authored' && auth) {
        setOut(k, bVal, aVal, auth.merged);
        continue;
      }
      if (Object.is(aVal, bVal)) continue;
      if (auth) {
        const isFmt = (m: Readonly<Record<string, unknown>>) =>
          (m.kind === 'format' || m.kind === 'update') && m.key === k;
        const aa = auth.addA.filter(isFmt);
        const ba = auth.addB.filter(isFmt);
        const win =
          aa.length && !ba.length && auth.remB.some(isFmt)
            ? aa.at(-1)
            : ba.length && !aa.length && auth.remA.some(isFmt)
              ? ba.at(-1)
              : undefined;
        if (win && typeof win.write === 'object' && win.write !== null) {
          const w = win.write as Readonly<Record<string, unknown>>;
          setOut(k, bVal, aVal, w.kind === 'unset' ? undefined : w.value);
          continue;
        }
      }
      const later = pendingProps && k === 'value' && !keys.has('authored');
      if (
        !later &&
        isPrimArr(aVal) &&
        isPrimArr(bVal) &&
        aVal.length === bVal.length
      ) {
        if (primArrEq(aVal, bVal)) continue;
        const aBase = Object.hasOwn(aPrev, k) ? aPrev[k] : undefined;
        const bBase = Object.hasOwn(bPrev, k) ? bPrev[k] : undefined;
        if (
          isPrimArr(aBase) &&
          isPrimArr(bBase) &&
          aBase.length === aVal.length &&
          primArrEq(aBase, bBase)
        ) {
          const merged = aVal.map((av, i) => {
            const ac = !Object.is(av, aBase[i]);
            const bc = !Object.is(bVal[i], aBase[i]);
            return ac && !bc
              ? av
              : !ac && bc
                ? bVal[i]
                : ac && bc
                  ? Object.is(av, bVal[i]) || aWins
                    ? av
                    : bVal[i]
                  : aBase[i];
          });
          setOut(k, bVal, aVal, merged);
          continue;
        }
      }
      setOut(k, bVal, aVal, aWins || later ? aVal : bVal);
    } else if (inA) {
      aPrevOut[k] = aPrev[k];
      aNextOut[k] = aVal;
      aChg = true;
    } else if (inB) {
      bPrevOut[k] = bPrev[k];
      bNextOut[k] = bVal;
      bChg = true;
    }
  }
  return { aChg, aNextOut, aPrevOut, bChg, bNextOut, bPrevOut };
}

export function patchPrevProps(
  base: Readonly<Record<string, unknown>> | undefined,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const k of Object.keys(prev)) {
    if (!Object.hasOwn(next, k) || next[k] === undefined) delete out[k];
  }
  for (const k of Object.keys(next)) {
    if (next[k] === undefined) delete out[k];
    else out[k] = next[k];
  }
  return out;
}
