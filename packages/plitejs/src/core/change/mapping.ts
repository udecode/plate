import { jsonEqual, type JsonRecord } from './json';
import { type JsonNode, pathKey } from './tokens';

export type RelocationCandidate = Readonly<{
  node: JsonNode;
  path: readonly number[];
}>;

type RelocationCandidateGroup = {
  candidates: RelocationCandidate[];
  node: JsonNode;
};

export type StructuralFingerprint = Readonly<{
  hash: number;
  size: number;
}>;

const mixStructuralFingerprint = (hash: number, value: number) =>
  Math.imul(hash ^ value, 0x01_00_01_93) >>> 0;

const mixStructuralFingerprintString = (hash: number, value: string) => {
  let next = mixStructuralFingerprint(hash, value.length);

  for (let index = 0; index < value.length; index++) {
    next = mixStructuralFingerprint(next, value.charCodeAt(index));
  }

  return next;
};

const getStructuralFingerprint = (
  value: unknown,
  cache: WeakMap<object, StructuralFingerprint>
): StructuralFingerprint => {
  if (value !== null && typeof value === 'object') {
    const cached = cache.get(value);

    if (cached) return cached;

    let hash = mixStructuralFingerprint(0x81_1c_9d_c5, 5);
    let size = 1;

    if (Array.isArray(value)) {
      hash = mixStructuralFingerprint(hash, 6);
      hash = mixStructuralFingerprint(hash, value.length);

      for (const item of value) {
        const child = getStructuralFingerprint(item, cache);

        hash = mixStructuralFingerprint(hash, child.hash);
        hash = mixStructuralFingerprint(hash, child.size);
        size += child.size;
      }
    } else {
      const record = value as JsonRecord;
      const keys = Object.keys(record).sort();

      hash = mixStructuralFingerprint(hash, 7);
      hash = mixStructuralFingerprint(hash, keys.length);

      for (const key of keys) {
        hash = mixStructuralFingerprintString(hash, key);

        const child = getStructuralFingerprint(record[key], cache);

        hash = mixStructuralFingerprint(hash, child.hash);
        hash = mixStructuralFingerprint(hash, child.size);
        size += child.size;
      }
    }

    const fingerprint = Object.freeze({ hash, size });

    cache.set(value, fingerprint);

    return fingerprint;
  }

  const type = typeof value;
  let hash = mixStructuralFingerprint(0x81_1c_9d_c5, 1);

  hash = mixStructuralFingerprintString(hash, type);
  hash = mixStructuralFingerprintString(
    hash,
    typeof value === 'number' && Object.is(value, -0) ? '-0' : String(value)
  );

  return Object.freeze({ hash, size: 1 });
};

export const groupRelocationCandidates = (
  candidates: readonly RelocationCandidate[],
  fingerprintCache: WeakMap<object, StructuralFingerprint>
) => {
  const buckets = new Map<string, RelocationCandidateGroup[]>();

  for (const candidate of candidates) {
    const fingerprint = getStructuralFingerprint(
      candidate.node,
      fingerprintCache
    );
    const key = `${fingerprint.hash}:${fingerprint.size}`;
    const groups = buckets.get(key) ?? [];
    const group = groups.find((entry) => jsonEqual(entry.node, candidate.node));

    if (group) {
      group.candidates.push(candidate);
    } else {
      groups.push({ candidates: [candidate], node: candidate.node });
      buckets.set(key, groups);
    }
  }

  return buckets;
};

export const compareRelocationPaths = (
  left: readonly number[],
  right: readonly number[]
) => {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = left[index] - right[index];

    if (difference !== 0) return difference;
  }

  return left.length - right.length;
};

export const hasIndexedPathAncestor = (
  paths: ReadonlySet<string>,
  path: readonly number[]
) => {
  for (let depth = 1; depth < path.length; depth++) {
    if (paths.has(pathKey(path.slice(0, depth)))) return true;
  }

  return false;
};
