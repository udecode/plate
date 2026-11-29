import type { SyncGrant } from '../../core/authored-runtime';

export type {
  ChangeClaim,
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

const isValidActor = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_ACTOR_LENGTH &&
  !value.includes('\0');

export const readSyncGrant = (value: unknown): SyncGrant | null => {
  if (typeof value !== 'object' || value === null) return null;

  const { access, actor, decide, delegatedActors } = value as Record<
    string,
    unknown
  >;

  if (
    (access !== 'edit' && access !== 'suggest') ||
    !isValidActor(actor) ||
    typeof decide !== 'boolean'
  ) {
    return null;
  }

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

  return Object.freeze({
    access,
    actor,
    decide,
    ...(delegates ? { delegatedActors: delegates } : {}),
  });
};
