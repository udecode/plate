import { cloneValue } from '../../core';
import type { WireEnvelopeV4 } from '../wire';
import type { SyncAccess, SyncGrant } from './types';

function isValidDelimiterPrefix(prefix: string): boolean {
  if (prefix.length < 2 || prefix.length > 128) return false;
  if (prefix.includes('\0')) return false;
  const last = prefix.at(-1);
  if (last !== ':' && last !== '/' && last !== '-' && last !== '.') {
    return false;
  }
  return prefix.slice(0, -1).trim().length > 0;
}

/** Resolves whether an actor is allowed directly or via grant delegation. */
export function resolveDelegatedActorGrant(
  grant: SyncGrant,
  actorId: string
): {
  readonly access: SyncAccess;
  readonly allowed: boolean;
  readonly delegated: boolean;
} {
  if (grant.actor === actorId) {
    return { access: grant.access, allowed: true, delegated: false };
  }
  if (
    grant.access === 'read' ||
    !Array.isArray(grant.delegatedActors) ||
    actorId.length === 0
  ) {
    return { access: grant.access, allowed: false, delegated: false };
  }
  const resolveAccess = (requested?: SyncAccess): SyncAccess =>
    requested === 'edit' && grant.access === 'edit' ? 'edit' : 'suggest';

  let matchedPrefixLen = -1;
  let matchedPrefixAccess: SyncAccess | null = null;

  for (const entry of grant.delegatedActors) {
    if (typeof entry === 'string') {
      if (entry === actorId) {
        return { access: 'suggest', allowed: true, delegated: true };
      }
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const exact =
      typeof entry.actor === 'string'
        ? entry.actor
        : typeof entry.actorId === 'string'
          ? entry.actorId
          : null;
    if (exact !== null) {
      if (exact === actorId) {
        return {
          access: resolveAccess(entry.access),
          allowed: true,
          delegated: true,
        };
      }
      continue;
    }
    if (
      typeof entry.prefix === 'string' &&
      isValidDelimiterPrefix(entry.prefix) &&
      actorId.startsWith(entry.prefix) &&
      actorId.length > entry.prefix.length &&
      entry.prefix.length > matchedPrefixLen
    ) {
      matchedPrefixLen = entry.prefix.length;
      matchedPrefixAccess = resolveAccess(entry.access);
    }
  }
  if (matchedPrefixAccess !== null) {
    return { access: matchedPrefixAccess, allowed: true, delegated: true };
  }
  return { access: grant.access, allowed: false, delegated: false };
}

/** Normalizes a wire envelope into a cloned canonical v4 audit record. */
export function canonicalAuditChange(env: WireEnvelopeV4): WireEnvelopeV4 {
  return {
    actorId: env.actorId,
    baseRevision: env.baseRevision,
    clientSeq: env.clientSeq,
    ...(env.encryptedPayload !== undefined
      ? { encryptedPayload: env.encryptedPayload }
      : {}),
    steps: cloneValue(env.steps),
    timestamp: env.timestamp,
    version: 4,
  };
}
