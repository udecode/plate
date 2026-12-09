import type {
  SyncDelegatedActor,
  SyncGrant,
  SyncGrantScope,
} from '../../core/authored-runtime';
import type { SensitivityLattice } from '../../core/sensitivity';
import { normalizeSyncGrantScope } from '../wire/capability';
import {
  isValidActor,
  isValidDelegatedPrefix,
  resolveDelegatedActorAccess,
  SYNC_MAX_DELEGATED_ACTORS,
  SYNC_MAX_GRANT_BYTES,
  SYNC_MAX_GRANT_META_BYTES,
} from '../wire/delegated';
import { readJsonMeta, utf8ByteLength } from '../wire/json';

export type {
  ChangeClaim,
  SyncAccess,
  SyncAtHead,
  SyncAuthored,
  SyncCover,
  SyncDelegatedActor,
  SyncGrant,
  SyncGrantScope,
  SyncHead,
  SyncJudgeView,
  SyncStep,
  SyncTakeBack,
  SyncWriteCheck,
} from '../../core/authored-runtime';

export {
  SYNC_MAX_DELEGATED_ACTORS,
  SYNC_MAX_GRANT_BYTES,
  SYNC_MAX_GRANT_META_BYTES,
} from '../wire/delegated';

/** Maximum serialized UTF-8 byte size allowed for entry metadata on a sync submission. */
export const SYNC_MAX_ENTRY_META_BYTES = 4096;

const POLICY_CODE_PATTERN = /^[\u0021-\u007E]{1,64}$/;

export const isValidPolicyCode = (value: unknown): value is string =>
  typeof value === 'string' && POLICY_CODE_PATTERN.test(value);

export const readEntryMeta = (
  value: unknown
): Readonly<Record<string, unknown>> | null =>
  readJsonMeta(value, SYNC_MAX_ENTRY_META_BYTES);

export const delegatedAccessOf = (
  grant: SyncGrant,
  actor: string
): 'edit' | 'suggest' | null =>
  resolveDelegatedActorAccess(
    grant.delegatedActors,
    grant.access,
    grant.actor,
    actor
  );

export const isGrantExpired = (grant: SyncGrant, now = Date.now()): boolean =>
  grant.expiresAt !== undefined && grant.expiresAt <= now;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value) as unknown;

  return proto === Object.prototype || proto === null;
};

export const readSyncGrant = (
  value: unknown,
  now?: number,
  options?: Readonly<{ sensitivityLattice?: SensitivityLattice }>
): SyncGrant | null => {
  if (typeof value !== 'object' || value === null) return null;

  const { access, actor, decide, delegatedActors, expiresAt, meta, scope } =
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
    const parsedMeta = readJsonMeta(meta, SYNC_MAX_GRANT_META_BYTES);

    if (parsedMeta === null) return null;
    normalizedMeta = parsedMeta;
  }

  let normalizedScope: SyncGrantScope | undefined;

  if (scope !== undefined) {
    const parsedScope = normalizeSyncGrantScope(
      scope,
      options?.sensitivityLattice
    );

    if (parsedScope === null) return null;
    normalizedScope = parsedScope;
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
      ...(normalizedScope !== undefined ? { scope: normalizedScope } : {}),
    });
  } else {
    let delegates: readonly SyncDelegatedActor[] | undefined;

    if (delegatedActors !== undefined) {
      if (
        !Array.isArray(delegatedActors) ||
        delegatedActors.length > SYNC_MAX_DELEGATED_ACTORS
      ) {
        return null;
      }

      const seenActors = new Set<string>();
      const seenPrefixes = new Set<string>();
      const list: SyncDelegatedActor[] = [];

      for (const entry of delegatedActors) {
        if (typeof entry === 'string') {
          if (
            !isValidActor(entry) ||
            entry === actor ||
            seenActors.has(entry)
          ) {
            return null;
          }
          seenActors.add(entry);
          list.push(entry);
          continue;
        }
        if (
          !isPlainObject(entry) ||
          Object.getOwnPropertySymbols(entry).length > 0
        ) {
          return null;
        }

        for (const key of Object.keys(entry)) {
          if (key !== 'actor' && key !== 'prefix' && key !== 'access') {
            return null;
          }
        }

        const hasActor = Object.hasOwn(entry, 'actor');
        const hasPrefix = Object.hasOwn(entry, 'prefix');

        if (hasActor === hasPrefix) return null;

        const entryAccess = entry.access;

        if (
          entryAccess !== undefined &&
          entryAccess !== 'suggest' &&
          entryAccess !== 'edit'
        ) {
          return null;
        }
        if (entryAccess === 'edit' && access !== 'edit') {
          return null;
        }

        if (hasActor) {
          const entryActor = entry.actor;

          if (
            !isValidActor(entryActor) ||
            entryActor === actor ||
            seenActors.has(entryActor)
          ) {
            return null;
          }
          seenActors.add(entryActor);
          list.push(
            Object.freeze({
              access: entryAccess ?? 'suggest',
              actor: entryActor,
            })
          );
          continue;
        }

        const entryPrefix = entry.prefix;

        if (
          !isValidDelegatedPrefix(entryPrefix) ||
          seenPrefixes.has(entryPrefix)
        ) {
          return null;
        }
        seenPrefixes.add(entryPrefix);
        list.push(
          Object.freeze({
            access: entryAccess ?? 'suggest',
            prefix: entryPrefix,
          })
        );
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
      ...(normalizedScope !== undefined ? { scope: normalizedScope } : {}),
    });
  }

  if (utf8ByteLength(JSON.stringify(normalized)) > SYNC_MAX_GRANT_BYTES) {
    return null;
  }

  return normalized;
};
