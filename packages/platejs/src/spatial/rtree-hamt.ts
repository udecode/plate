import type { AABB } from './geometry';

const HAMT_BITS = 5;
const HAMT_MASK = (1 << HAMT_BITS) - 1;

const objectHashes = new WeakMap<object, number>();
let nextObjectHash = 1;
const f64View = new Float64Array(1);
const u32View = new Uint32Array(f64View.buffer);

const mix32 = (value: number): number => {
  let h = value | 0;

  h = Math.imul(h ^ (h >>> 16), 0x85_eb_ca_6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2_b2_ae_35);

  return (h ^ (h >>> 16)) >>> 0;
};

export const hashKey = (key: unknown): number => {
  switch (typeof key) {
    case 'string': {
      let h = 2_166_136_261;

      for (let i = 0; i < key.length; i += 1) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 16_777_619);
      }

      return h >>> 0;
    }
    case 'number': {
      if (key === 0) return 0;
      if (Number.isNaN(key)) return 0x7f_c0_00_00;

      f64View[0] = key;

      return mix32(u32View[0] ^ Math.imul(u32View[1], 0x9e_37_79_b1));
    }
    case 'boolean': {
      return key ? 1 : 0;
    }
    case 'undefined': {
      return 2;
    }
    case 'bigint':
    case 'symbol': {
      return hashKey(key.toString());
    }
    default: {
      if (key === null) return 3;

      const obj = key as object;
      let id = objectHashes.get(obj);

      if (id === undefined) {
        id = mix32(nextObjectHash);
        nextObjectHash += 1;
        objectHashes.set(obj, id);
      }

      return id;
    }
  }
};

export const sameValueZero = (a: unknown, b: unknown): boolean =>
  a === b || (Number.isNaN(a) && Number.isNaN(b));

const popcount32 = (value: number): number => {
  let v = value - ((value >>> 1) & 0x55_55_55_55);

  v = (v & 0x33_33_33_33) + ((v >>> 2) & 0x33_33_33_33);

  return Math.imul((v + (v >>> 4)) & 0x0f_0f_0f_0f, 0x01_01_01_01) >>> 24;
};

type HamtLeaf<TId> = {
  bounds: AABB;
  hash: number;
  id: TId;
  kind: 0;
  owner: object;
};

type HamtCollision<TId> = {
  entries: Array<{ bounds: AABB; id: TId }>;
  hash: number;
  kind: 1;
  owner: object;
};

type HamtBranch<TId> = {
  bitmap: number;
  children: Array<HamtNode<TId>>;
  kind: 2;
  owner: object;
};

export type HamtNode<TId> =
  | HamtBranch<TId>
  | HamtCollision<TId>
  | HamtLeaf<TId>;

export const hamtGet = <TId>(
  root: HamtNode<TId> | null,
  id: TId,
  hash = hashKey(id)
): AABB | undefined => {
  let node = root;
  let shift = 0;

  while (node !== null) {
    if (node.kind === 0) {
      return node.hash === hash && sameValueZero(node.id, id)
        ? node.bounds
        : undefined;
    }
    if (node.kind === 1) {
      if (node.hash !== hash) return undefined;

      for (const entry of node.entries) {
        if (sameValueZero(entry.id, id)) return entry.bounds;
      }

      return undefined;
    }

    const bit = 1 << ((hash >>> shift) & HAMT_MASK);

    if ((node.bitmap & bit) === 0) return undefined;

    node = node.children[popcount32(node.bitmap & (bit - 1))];
    shift += HAMT_BITS;
  }

  return undefined;
};

const mergeLeaves = <TId>(
  a: HamtLeaf<TId>,
  b: HamtLeaf<TId>,
  shift: number,
  owner: object
): HamtNode<TId> => {
  if (a.hash === b.hash) {
    return {
      entries: [
        { bounds: a.bounds, id: a.id },
        { bounds: b.bounds, id: b.id },
      ],
      hash: a.hash,
      kind: 1,
      owner,
    };
  }

  const aFrag = (a.hash >>> shift) & HAMT_MASK;
  const bFrag = (b.hash >>> shift) & HAMT_MASK;

  if (aFrag === bFrag) {
    return {
      bitmap: 1 << aFrag,
      children: [mergeLeaves(a, b, shift + HAMT_BITS, owner)],
      kind: 2,
      owner,
    };
  }

  const bitmap = (1 << aFrag) | (1 << bFrag);
  const children: Array<HamtNode<TId>> = aFrag < bFrag ? [a, b] : [b, a];

  return { bitmap, children, kind: 2, owner };
};

export const hamtSet = <TId>(
  node: HamtNode<TId> | null,
  id: TId,
  bounds: AABB,
  hash: number,
  shift: number,
  owner: object
): HamtNode<TId> => {
  if (node === null) {
    return { bounds, hash, id, kind: 0, owner };
  }

  if (node.kind === 0) {
    if (node.hash === hash && sameValueZero(node.id, id)) {
      if (node.owner === owner) {
        node.bounds = bounds;

        return node;
      }

      return { bounds, hash, id, kind: 0, owner };
    }

    return mergeLeaves(
      node,
      { bounds, hash, id, kind: 0, owner },
      shift,
      owner
    );
  }

  if (node.kind === 1) {
    if (node.hash === hash) {
      const entries =
        node.owner === owner ? node.entries : node.entries.slice();

      for (let i = 0; i < entries.length; i += 1) {
        if (sameValueZero(entries[i].id, id)) {
          entries[i] = { bounds, id };

          return node.owner === owner
            ? node
            : { entries, hash, kind: 1, owner };
        }
      }

      entries.push({ bounds, id });

      return node.owner === owner ? node : { entries, hash, kind: 1, owner };
    }

    const frag = (node.hash >>> shift) & HAMT_MASK;
    const branch: HamtBranch<TId> = {
      bitmap: 1 << frag,
      children: [node],
      kind: 2,
      owner,
    };

    return hamtSet(branch, id, bounds, hash, shift, owner);
  }

  const frag = (hash >>> shift) & HAMT_MASK;
  const bit = 1 << frag;
  const idx = popcount32(node.bitmap & (bit - 1));

  if ((node.bitmap & bit) === 0) {
    const leaf: HamtLeaf<TId> = { bounds, hash, id, kind: 0, owner };

    if (node.owner === owner) {
      node.bitmap |= bit;
      node.children.splice(idx, 0, leaf);

      return node;
    }

    const nextChildren = node.children.slice();

    nextChildren.splice(idx, 0, leaf);

    return {
      bitmap: node.bitmap | bit,
      children: nextChildren,
      kind: 2,
      owner,
    };
  }

  const prevChild = node.children[idx];
  const nextChild = hamtSet(
    prevChild,
    id,
    bounds,
    hash,
    shift + HAMT_BITS,
    owner
  );

  if (nextChild === prevChild) return node;

  if (node.owner === owner) {
    node.children[idx] = nextChild;

    return node;
  }

  const nextChildren = node.children.slice();

  nextChildren[idx] = nextChild;

  return {
    bitmap: node.bitmap,
    children: nextChildren,
    kind: 2,
    owner,
  };
};

export const hamtDelete = <TId>(
  node: HamtNode<TId> | null,
  id: TId,
  hash: number,
  shift: number,
  owner: object
): HamtNode<TId> | null => {
  if (node === null) return null;

  if (node.kind === 0) {
    return node.hash === hash && sameValueZero(node.id, id) ? null : node;
  }

  if (node.kind === 1) {
    if (node.hash !== hash) return node;

    const idx = node.entries.findIndex((entry) => sameValueZero(entry.id, id));

    if (idx === -1) return node;

    if (node.entries.length === 2) {
      const remaining = node.entries[1 - idx];

      return {
        bounds: remaining.bounds,
        hash: node.hash,
        id: remaining.id,
        kind: 0,
        owner,
      };
    }

    const entries = node.owner === owner ? node.entries : node.entries.slice();

    entries.splice(idx, 1);

    return node.owner === owner ? node : { entries, hash, kind: 1, owner };
  }

  const frag = (hash >>> shift) & HAMT_MASK;
  const bit = 1 << frag;

  if ((node.bitmap & bit) === 0) return node;

  const idx = popcount32(node.bitmap & (bit - 1));
  const prevChild = node.children[idx];
  const nextChild = hamtDelete(prevChild, id, hash, shift + HAMT_BITS, owner);

  if (nextChild === prevChild) return node;

  if (nextChild === null) {
    if (node.children.length === 1) return null;

    if (node.children.length === 2) {
      const survivor = node.children[1 - idx];

      if (survivor.kind !== 2) return survivor;
    }

    if (node.owner === owner) {
      node.bitmap &= ~bit;
      node.children.splice(idx, 1);

      return node;
    }

    const nextChildren = node.children.slice();

    nextChildren.splice(idx, 1);

    return {
      bitmap: node.bitmap & ~bit,
      children: nextChildren,
      kind: 2,
      owner,
    };
  }

  if (node.owner === owner) {
    node.children[idx] = nextChild;

    return node;
  }

  const nextChildren = node.children.slice();

  nextChildren[idx] = nextChild;

  return {
    bitmap: node.bitmap,
    children: nextChildren,
    kind: 2,
    owner,
  };
};
