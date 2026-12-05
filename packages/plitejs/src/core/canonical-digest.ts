import type { EditorDocumentValue } from '../interfaces/editor';
import { readNamedRootChildren } from '../internal/root-location';
import { visitRootNames } from './change/lazy-root';
import type { JsonEditorValue } from './change/tokens';
import { getValueRecords, recordStoreToJson } from './record-store';
import { sha256HexSync } from './sha256';

const setOwnProperty = (
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void => {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
};

const isPlainJsonObject = (
  value: object
): value is Readonly<Record<string, unknown>> => {
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const encodeCanonicalValue = (
  value: unknown,
  ancestors: Set<object>
): string => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Canonical JSON cannot encode non-finite numbers.');
    }

    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) {
      throw new TypeError('Canonical JSON cannot encode circular structures.');
    }
    ancestors.add(value);
    try {
      const parts: string[] = [];

      for (let i = 0; i < value.length; i += 1) {
        if (!Object.hasOwn(value, i)) {
          throw new TypeError(
            'Canonical JSON cannot encode sparse array holes.'
          );
        }
        parts.push(encodeCanonicalValue(value[i], ancestors));
      }

      return `[${parts.join(',')}]`;
    } finally {
      ancestors.delete(value);
    }
  }
  if (typeof value === 'object') {
    if (!isPlainJsonObject(value)) {
      throw new TypeError(
        `Canonical JSON only encodes plain objects, arrays, and JSON primitives.`
      );
    }
    if (ancestors.has(value)) {
      throw new TypeError('Canonical JSON cannot encode circular structures.');
    }
    ancestors.add(value);
    try {
      const keys = Object.keys(value).sort();
      const parts: string[] = [];

      for (const key of keys) {
        const entry = value[key];

        if (entry === undefined) continue;
        parts.push(
          `${JSON.stringify(key)}:${encodeCanonicalValue(entry, ancestors)}`
        );
      }

      return `{${parts.join(',')}}`;
    } finally {
      ancestors.delete(value);
    }
  }

  throw new TypeError(`Unsupported canonical JSON value type: ${typeof value}`);
};

/**
 * Deterministic UTF-16 key-sorted canonical JSON serialization.
 *
 * Rejects non-finite numbers, sparse array holes, `undefined` array elements,
 * top-level `undefined`, non-plain objects (such as `Date` or `Map`), and
 * circular references (while allowing DAG-shared immutable subtrees).
 */
export const canonicalJsonString = (value: unknown): string =>
  encodeCanonicalValue(value, new Set());

const projectPlainValue = (value: unknown, ancestors: Set<object>): unknown => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Canonical JSON cannot encode non-finite numbers.');
    }

    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) {
      throw new TypeError('Canonical JSON cannot encode circular structures.');
    }
    ancestors.add(value);
    try {
      const out: unknown[] = [];

      for (let i = 0; i < value.length; i += 1) {
        if (!Object.hasOwn(value, i)) {
          throw new TypeError(
            'Canonical JSON cannot encode sparse array holes.'
          );
        }
        out.push(projectPlainValue(value[i], ancestors));
      }

      return out;
    } finally {
      ancestors.delete(value);
    }
  }
  if (typeof value === 'object') {
    if (!isPlainJsonObject(value)) {
      throw new TypeError(
        'Canonical JSON only encodes plain objects, arrays, and JSON primitives.'
      );
    }
    if (ancestors.has(value)) {
      throw new TypeError('Canonical JSON cannot encode circular structures.');
    }
    ancestors.add(value);
    try {
      const out: Record<string, unknown> = Object.create(null);

      for (const key of Object.keys(value)) {
        const entry = value[key];

        if (entry === undefined) continue;
        setOwnProperty(out, key, projectPlainValue(entry, ancestors));
      }

      return out;
    } finally {
      ancestors.delete(value);
    }
  }

  throw new TypeError(`Unsupported canonical JSON value type: ${typeof value}`);
};

/**
 * Projects a live `EditorDocumentValue` or plain `JsonEditorValue` into its
 * canonical stored JSON shape (`children`, non-empty `roots`, non-empty
 * `records` including unshown `VALUE_RECORDS`, and non-empty `meta`),
 * stripping runtime-only WeakMap identity.
 */
const canonicalDocumentProjection = (
  document: EditorDocumentValue | JsonEditorValue
): Record<string, unknown> => {
  const raw = document as JsonEditorValue & {
    meta?: Readonly<Record<string, unknown>>;
    records?: Readonly<Record<string, unknown>>;
  };

  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.children)) {
    throw new TypeError('canonicalDocumentDigest requires a document value.');
  }

  const ancestors = new Set<object>();
  const projected: Record<string, unknown> = {
    children: projectPlainValue(raw.children, ancestors),
  };

  if (raw.roots && typeof raw.roots === 'object') {
    const rootsOut: Record<string, unknown> = Object.create(null);
    let hasRoots = false;

    for (const rootName of visitRootNames(raw.roots)) {
      const children = readNamedRootChildren(raw.roots, rootName);

      if (children !== undefined) {
        setOwnProperty(
          rootsOut,
          rootName,
          projectPlainValue(children, ancestors)
        );
        hasRoots = true;
      }
    }
    if (hasRoots) {
      projected.roots = rootsOut;
    }
  }

  const recordStore = getValueRecords(raw);
  const recordJson = recordStoreToJson(recordStore);
  const nonEmptyRecords: Record<string, unknown> = Object.create(null);
  let hasRecords = false;

  for (const [setName, entries] of Object.entries(recordJson)) {
    if (
      entries &&
      typeof entries === 'object' &&
      Object.keys(entries).length > 0
    ) {
      setOwnProperty(
        nonEmptyRecords,
        setName,
        projectPlainValue(entries, ancestors)
      );
      hasRecords = true;
    }
  }
  if (hasRecords) {
    projected.records = nonEmptyRecords;
  }

  if (raw.meta !== undefined && raw.meta !== null) {
    if (typeof raw.meta !== 'object' || !isPlainJsonObject(raw.meta)) {
      throw new TypeError(
        'Canonical JSON only encodes plain objects, arrays, and JSON primitives.'
      );
    }
    const metaOut: Record<string, unknown> = Object.create(null);
    let hasMeta = false;

    for (const key of Object.keys(raw.meta)) {
      const entry = raw.meta[key];

      if (entry === undefined) continue;
      setOwnProperty(metaOut, key, projectPlainValue(entry, ancestors));
      hasMeta = true;
    }
    if (hasMeta) {
      projected.meta = metaOut;
    }
  }

  return projected;
};

/**
 * Computes the deterministic synchronous lowercase 64-char hex FIPS 180-4
 * SHA-256 digest of a document (`EditorDocumentValue` or `JsonEditorValue`).
 *
 * Includes `children`, non-empty named `roots`, non-empty `records` (including
 * live `VALUE_RECORDS`), and non-empty persisted `meta`, while stripping
 * runtime `NodeKey` and lazy-root internals so live snapshots and plain JSON
 * clones hash identically.
 */
export const canonicalDocumentDigest = (
  document: EditorDocumentValue | JsonEditorValue
): string =>
  sha256HexSync(canonicalJsonString(canonicalDocumentProjection(document)));
