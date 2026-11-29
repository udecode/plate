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
export const SYNC_MAX_GRANT_BYTES = 1024;

const ENCODER = new TextEncoder();

const isValidActor = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_ACTOR_LENGTH &&
  !value.includes('\0');

export const isGrantExpired = (grant: SyncGrant, now = Date.now()): boolean =>
  grant.expiresAt !== undefined && grant.expiresAt <= now;

export const readSyncGrant = (
  value: unknown,
  now?: number
): SyncGrant | null => {
  if (typeof value !== 'object' || value === null) return null;

  const { access, actor, decide, delegatedActors, expiresAt } = value as Record<
    string,
    unknown
  >;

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
    });
  }

  if (
    ENCODER.encode(JSON.stringify(normalized)).length > SYNC_MAX_GRANT_BYTES
  ) {
    return null;
  }

  return normalized;
};
