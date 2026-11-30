import type { SyncGrant } from '../../core/authored-runtime';

export type {
  ChangeClaim,
  SyncAccess,
  SyncAtHead,
  SyncAuthored,
  SyncClaimsReader,
  SyncCover,
  SyncGrant,
  SyncHead,
  SyncJudgeView,
  SyncStep,
  SyncTakeBack,
  SyncWriteCheck,
} from '../../core/authored-runtime';

const MAX_ACTOR_LENGTH = 256;
const MAX_DELEGATED_ACTORS = 32;
const MAX_META_DEPTH = 32;
export const SYNC_MAX_GRANT_BYTES = 1024;
/** Maximum serialized UTF-8 byte size allowed for entry metadata on a sync submission. */
export const SYNC_MAX_ENTRY_META_BYTES = 4096;

const ENCODER = new TextEncoder();
const POLICY_CODE_PATTERN = /^[\u0021-\u007E]{1,64}$/;
const DANGEROUS_META_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const hasLoneSurrogate = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;

      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }

  return false;
};

const isValidActor = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_ACTOR_LENGTH &&
  !value.includes('\0') &&
  !hasLoneSurrogate(value);

export const isValidPolicyCode = (value: unknown): value is string =>
  typeof value === 'string' && POLICY_CODE_PATTERN.test(value);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const cloneJsonValue = (
  value: unknown,
  seen: Set<object>,
  depth: number
): { ok: true; value: unknown } | { ok: false } => {
  if (depth > MAX_META_DEPTH) return { ok: false };
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return { ok: true, value };
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return { ok: false };
    seen.add(value);
    const out: unknown[] = [];

    for (let index = 0; index < value.length; index += 1) {
      if (!(index in value)) {
        seen.delete(value);

        return { ok: false };
      }
      const cloned = cloneJsonValue(value[index], seen, depth + 1);

      if (!cloned.ok) {
        seen.delete(value);

        return { ok: false };
      }
      out.push(cloned.value);
    }
    seen.delete(value);

    return { ok: true, value: Object.freeze(out) };
  }
  if (!isPlainObject(value)) return { ok: false };
  if (seen.has(value)) return { ok: false };
  seen.add(value);

  const out: Record<string, unknown> = {};

  for (const key of Object.keys(value)) {
    if (DANGEROUS_META_KEYS.has(key)) {
      seen.delete(value);

      return { ok: false };
    }
    const cloned = cloneJsonValue(value[key], seen, depth + 1);

    if (!cloned.ok) {
      seen.delete(value);

      return { ok: false };
    }
    out[key] = cloned.value;
  }
  seen.delete(value);

  return { ok: true, value: Object.freeze(out) };
};

export const readJsonMeta = (
  value: unknown,
  maxBytes: number
): Readonly<Record<string, unknown>> | null => {
  if (!isPlainObject(value)) return null;
  const cloned = cloneJsonValue(value, new Set<object>(), 0);

  if (!cloned.ok) return null;
  const normalized = cloned.value as Readonly<Record<string, unknown>>;

  if (ENCODER.encode(JSON.stringify(normalized)).length > maxBytes) {
    return null;
  }

  return normalized;
};

export const readEntryMeta = (
  value: unknown
): Readonly<Record<string, unknown>> | null =>
  readJsonMeta(value, SYNC_MAX_ENTRY_META_BYTES);

export const isGrantExpired = (grant: SyncGrant, now = Date.now()): boolean =>
  grant.expiresAt !== undefined && grant.expiresAt <= now;

export const readSyncGrant = (
  value: unknown,
  now?: number
): SyncGrant | null => {
  if (typeof value !== 'object' || value === null) return null;

  const { access, actor, decide, delegatedActors, expiresAt, meta } =
    value as Record<string, unknown>;

  if (
    (access !== 'read' && access !== 'edit' && access !== 'suggest') ||
    !isValidActor(actor) ||
    typeof decide !== 'boolean'
  ) {
    return null;
  }

  if (expiresAt !== undefined) {
    if (
      typeof expiresAt !== 'number' ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= 0
    ) {
      return null;
    }
    if (now !== undefined && expiresAt <= now) {
      return null;
    }
  }

  let normalizedMeta: Readonly<Record<string, unknown>> | undefined;

  if (meta !== undefined) {
    const parsedMeta = readJsonMeta(meta, SYNC_MAX_GRANT_BYTES);

    if (parsedMeta === null) return null;
    normalizedMeta = parsedMeta;
  }

  let normalized: SyncGrant;

  if (access === 'read') {
    if (decide) return null;
    if (
      delegatedActors !== undefined &&
      (!Array.isArray(delegatedActors) || delegatedActors.length > 0)
    ) {
      return null;
    }
    normalized = Object.freeze({
      access: 'read' as const,
      actor,
      decide: false as const,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(normalizedMeta !== undefined ? { meta: normalizedMeta } : {}),
    });
  } else {
    let delegates: readonly string[] | undefined;

    if (delegatedActors !== undefined) {
      if (
        !Array.isArray(delegatedActors) ||
        delegatedActors.length > MAX_DELEGATED_ACTORS
      ) {
        return null;
      }

      const seen = new Set<string>();
      const list: string[] = [];

      for (const entry of delegatedActors) {
        if (!isValidActor(entry) || entry === actor) return null;
        if (!seen.has(entry)) {
          seen.add(entry);
          list.push(entry);
        }
      }
      if (list.length > 0) delegates = Object.freeze(list);
    }

    normalized = Object.freeze({
      access,
      actor,
      decide,
      ...(delegates ? { delegatedActors: delegates } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(normalizedMeta !== undefined ? { meta: normalizedMeta } : {}),
    });
  }

  if (
    ENCODER.encode(JSON.stringify(normalized)).length > SYNC_MAX_GRANT_BYTES
  ) {
    return null;
  }

  return normalized;
};
