import type {
  SyncAccess,
  SyncDelegatedActor,
  SyncGrantScope,
} from '../../core/authored-runtime';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
import { isValidPeerId, type VersionVector } from './coordinates';
import {
  isValidActor,
  isValidDelegatedPrefix,
  resolveDelegatedActorAccess,
  SYNC_MAX_DELEGATED_ACTORS,
} from './delegated';
import type { DidKey } from './did-key';
import { hasLoneSurrogate, isPlainObject } from './json';
import {
  isValidProvenanceActorKind,
  type ProvenanceActorKind,
} from './provenance';

const MAX_SCOPE_LIST_LENGTH = 256;
const MAX_SCOPE_ID_LENGTH = 256;
const MAX_RESOURCE_LENGTH = 256;
export const MAX_NONCE_LENGTH = 128;
export const MAX_REASON_LENGTH = 256;

const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);
const SYNC_GRANT_SCOPE_KEYS = new Set([
  'blocks',
  'clearance',
  'lens',
  'recordFields',
  'roots',
]);
const CAPABILITY_SCOPE_KEYS = new Set([
  'access',
  'allowedActorKinds',
  'blocks',
  'clearance',
  'decide',
  'delegatedActors',
  'lens',
  'recordFields',
  'resource',
  'roots',
]);
const ACCESS_RANK: Readonly<Record<SyncAccess, number>> = {
  edit: 2,
  read: 0,
  suggest: 1,
};

/** Hard ceiling on capability delegation hops (matches `SYNC_MAX_TOKEN_LENGTH` wire budget). */
export const MAX_CAPABILITY_CHAIN_DEPTH = 8;

/** Wire prefix for compact encoded `CapabilityToken` strings. */
export const CAPABILITY_TOKEN_PREFIX = 'pcap1.';

/** Wire prefix for audience-signed `CapabilityInvocation` strings accepted by `SyncServer`. */
export const CAPABILITY_INVOCATION_PREFIX = 'pcapi1.';

/** Declarative capability scope forming a monotonic meet-semilattice. */
export type CapabilityScope = SyncGrantScope &
  Readonly<{
    access: SyncAccess;
    allowedActorKinds?: readonly ProvenanceActorKind[];
    decide?: boolean;
    delegatedActors?: readonly SyncDelegatedActor[];
    resource: string;
  }>;

export const isSafeScopeIdentifier = (
  value: unknown,
  maxLength = MAX_SCOPE_ID_LENGTH
): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maxLength &&
  !value.includes('\0') &&
  !hasLoneSurrogate(value);

export const isValidVersionVector = (
  value: unknown
): value is VersionVector => {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return false;
  }
  for (const [peer, counter] of Object.entries(value)) {
    if (
      !isValidPeerId(peer) ||
      typeof counter !== 'number' ||
      !Number.isSafeInteger(counter) ||
      counter < 0
    ) {
      return false;
    }
  }

  return true;
};

export const isPositiveSafeTimestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/**
 * Validates and canonicalizes a `SyncGrantScope` (rejecting empty arrays,
 * prototype keys, and malformed entries; sorting and deduplicating all lists).
 */
const normalizeClearanceStructural = (
  value: unknown,
  sensitivityLattice?: SensitivityLattice
): SensitivityLabel | null => {
  if (sensitivityLattice) {
    try {
      return sensitivityLattice.normalize(value);
    } catch {
      return null;
    }
  }
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return null;
  }
  for (const key of Object.keys(value)) {
    if (key !== 'level' && key !== 'compartments') return null;
  }
  if (
    !isSafeScopeIdentifier(value.level, 128) ||
    FORBIDDEN_OBJECT_KEYS.has(value.level)
  ) {
    return null;
  }
  if (value.compartments === undefined) {
    return Object.freeze({ level: value.level });
  }
  if (
    !Array.isArray(value.compartments) ||
    value.compartments.length > MAX_SCOPE_LIST_LENGTH
  ) {
    return null;
  }
  const set = new Set<string>();

  for (const comp of value.compartments) {
    if (!isSafeScopeIdentifier(comp, 128) || FORBIDDEN_OBJECT_KEYS.has(comp)) {
      return null;
    }
    set.add(comp);
  }
  if (set.size === 0) {
    return Object.freeze({ level: value.level });
  }

  return Object.freeze({
    compartments: Object.freeze([...set].sort()),
    level: value.level,
  });
};

export const normalizeSyncGrantScope = (
  value: unknown,
  sensitivityLattice?: SensitivityLattice
): SyncGrantScope | null => {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return null;
  }

  for (const key of Object.keys(value)) {
    if (!SYNC_GRANT_SCOPE_KEYS.has(key)) return null;
  }

  let roots: readonly string[] | undefined;

  if (value.roots !== undefined) {
    if (
      !Array.isArray(value.roots) ||
      value.roots.length === 0 ||
      value.roots.length > MAX_SCOPE_LIST_LENGTH
    ) {
      return null;
    }
    const set = new Set<string>();

    for (const root of value.roots) {
      if (!isSafeScopeIdentifier(root)) return null;
      set.add(root);
    }
    roots = Object.freeze([...set].sort());
  }

  let blocks: readonly string[] | undefined;

  if (value.blocks !== undefined) {
    if (
      !Array.isArray(value.blocks) ||
      value.blocks.length === 0 ||
      value.blocks.length > MAX_SCOPE_LIST_LENGTH
    ) {
      return null;
    }
    const set = new Set<string>();

    for (const blockId of value.blocks) {
      if (!isSafeScopeIdentifier(blockId)) return null;
      set.add(blockId);
    }
    blocks = Object.freeze([...set].sort());
  }

  let lens: string | undefined;

  if (value.lens !== undefined) {
    if (!isSafeScopeIdentifier(value.lens, 128)) return null;
    ({ lens } = value);
  }

  let recordFields: Readonly<Record<string, readonly string[]>> | undefined;

  if (value.recordFields !== undefined) {
    if (
      !isPlainObject(value.recordFields) ||
      Object.getOwnPropertySymbols(value.recordFields).length > 0
    ) {
      return null;
    }
    const setNames = Object.keys(value.recordFields).sort();

    if (setNames.length === 0 || setNames.length > MAX_SCOPE_LIST_LENGTH) {
      return null;
    }
    const out: Record<string, readonly string[]> = {};

    for (const setName of setNames) {
      if (
        !isSafeScopeIdentifier(setName, 128) ||
        FORBIDDEN_OBJECT_KEYS.has(setName)
      ) {
        return null;
      }
      const rawFields = value.recordFields[setName];

      if (
        !Array.isArray(rawFields) ||
        rawFields.length === 0 ||
        rawFields.length > MAX_SCOPE_LIST_LENGTH
      ) {
        return null;
      }
      const fieldSet = new Set<string>();

      for (const field of rawFields) {
        if (
          !isSafeScopeIdentifier(field, 128) ||
          FORBIDDEN_OBJECT_KEYS.has(field)
        ) {
          return null;
        }
        fieldSet.add(field);
      }
      out[setName] = Object.freeze([...fieldSet].sort());
    }
    recordFields = Object.freeze(out);
  }

  let clearance: SensitivityLabel | undefined;

  if (value.clearance !== undefined) {
    const normalizedClearance = normalizeClearanceStructural(
      value.clearance,
      sensitivityLattice
    );

    if (!normalizedClearance) return null;
    clearance = normalizedClearance;
  }

  if (
    roots === undefined &&
    blocks === undefined &&
    clearance === undefined &&
    lens === undefined &&
    recordFields === undefined
  ) {
    return null;
  }

  return Object.freeze({
    ...(blocks !== undefined ? { blocks } : {}),
    ...(clearance !== undefined ? { clearance } : {}),
    ...(lens !== undefined ? { lens } : {}),
    ...(recordFields !== undefined ? { recordFields } : {}),
    ...(roots !== undefined ? { roots } : {}),
  });
};

/**
 * Validates a capability resource identifier.
 * Allows exact identifiers or strict segment-boundary trailing wildcards
 * (`'*'`, `'room:*'`, `'workspace:ws1/*'`). Rejects traversal segments,
 * whitespace, control characters, empty segments, and mid-string wildcards.
 */
const isValidCapabilityResource = (value: unknown): value is string => {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_RESOURCE_LENGTH ||
    hasLoneSurrogate(value)
  ) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code <= 0x20 || code === 0x7f) return false;
  }
  if (value === '*') return true;

  const starIndex = value.indexOf('*');

  if (starIndex !== -1) {
    if (starIndex !== value.length - 1 || starIndex < 2) return false;
    const prev = value[starIndex - 1];

    if (prev !== ':' && prev !== '/') return false;
  }

  const body = starIndex === -1 ? value : value.slice(0, -2);

  if (body.length === 0) return false;

  const segments = body.split(/[:/]/);

  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return false;
    }
  }

  return true;
};

/** Checks whether `child` resource is equal to or strictly narrower than `parent`. */
const isResourceAttenuated = (parent: string, child: string): boolean => {
  if (!isValidCapabilityResource(parent) || !isValidCapabilityResource(child)) {
    return false;
  }
  if (parent === '*') return true;
  if (parent.endsWith('*')) {
    const parentPrefix = parent.slice(0, -1);

    if (child.endsWith('*')) {
      return child.slice(0, -1).startsWith(parentPrefix);
    }

    return child.length > parentPrefix.length && child.startsWith(parentPrefix);
  }

  return child === parent;
};

/** Checks whether a concrete target resource is covered by a capability's `resource` pattern. */
export const capabilityCoversResource = (
  capabilityResource: string,
  targetResource: string
): boolean => {
  if (
    !isValidCapabilityResource(capabilityResource) ||
    !isValidCapabilityResource(targetResource) ||
    targetResource.includes('*')
  ) {
    return false;
  }

  return isResourceAttenuated(capabilityResource, targetResource);
};

const normalizeDelegatedActorsList = (
  raw: unknown,
  access: SyncAccess,
  audience: DidKey
): readonly SyncDelegatedActor[] | null | undefined => {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return null;
  if (access === 'read') {
    return raw.length === 0 ? undefined : null;
  }
  if (raw.length === 0) return undefined;
  if (raw.length > SYNC_MAX_DELEGATED_ACTORS) return null;

  const seenActors = new Set<string>();
  const seenPrefixes = new Set<string>();
  const out: SyncDelegatedActor[] = [];

  for (const entry of raw) {
    if (typeof entry === 'string') {
      if (!isValidActor(entry) || entry === audience || seenActors.has(entry)) {
        return null;
      }
      seenActors.add(entry);
      out.push(entry);
      continue;
    }
    if (
      !isPlainObject(entry) ||
      Object.getOwnPropertySymbols(entry).length > 0
    ) {
      return null;
    }
    for (const key of Object.keys(entry)) {
      if (key !== 'actor' && key !== 'prefix' && key !== 'access') return null;
    }
    const hasActor = Object.hasOwn(entry, 'actor');
    const hasPrefix = Object.hasOwn(entry, 'prefix');

    if (hasActor === hasPrefix) return null;

    const entryAccess = entry.access;

    if (
      entryAccess !== undefined &&
      entryAccess !== 'edit' &&
      entryAccess !== 'suggest'
    ) {
      return null;
    }
    if (entryAccess === 'edit' && access !== 'edit') return null;

    if (hasActor) {
      if (
        !isValidActor(entry.actor) ||
        entry.actor === audience ||
        seenActors.has(entry.actor)
      ) {
        return null;
      }
      seenActors.add(entry.actor);
      out.push(
        Object.freeze({
          access: entryAccess ?? 'suggest',
          actor: entry.actor,
        })
      );
      continue;
    }

    if (
      !isValidDelegatedPrefix(entry.prefix) ||
      seenPrefixes.has(entry.prefix)
    ) {
      return null;
    }
    seenPrefixes.add(entry.prefix);
    out.push(
      Object.freeze({
        access: entryAccess ?? 'suggest',
        prefix: entry.prefix,
      })
    );
  }

  return Object.freeze(out);
};

export const normalizeCapabilityScope = (
  value: unknown,
  audience: DidKey,
  sensitivityLattice?: SensitivityLattice
): CapabilityScope | null => {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return null;
  }
  for (const key of Object.keys(value)) {
    if (!CAPABILITY_SCOPE_KEYS.has(key)) return null;
  }
  const { access, resource } = value;

  if (
    (access !== 'read' && access !== 'suggest' && access !== 'edit') ||
    !isValidCapabilityResource(resource)
  ) {
    return null;
  }

  const decide = value.decide ?? false;

  if (typeof decide !== 'boolean') return null;
  if (access === 'read' && decide) return null;

  let allowedActorKinds: readonly ProvenanceActorKind[] | undefined;

  if (value.allowedActorKinds !== undefined) {
    if (
      !Array.isArray(value.allowedActorKinds) ||
      value.allowedActorKinds.length === 0
    ) {
      return null;
    }
    const set = new Set<ProvenanceActorKind>();

    for (const kind of value.allowedActorKinds) {
      if (!isValidProvenanceActorKind(kind)) return null;
      set.add(kind);
    }
    allowedActorKinds = Object.freeze([...set].sort());
  }

  const delegatedActors = normalizeDelegatedActorsList(
    value.delegatedActors,
    access,
    audience
  );

  if (delegatedActors === null) return null;

  const hasStructural =
    value.roots !== undefined ||
    value.blocks !== undefined ||
    value.clearance !== undefined ||
    value.lens !== undefined ||
    value.recordFields !== undefined;
  let structural: SyncGrantScope | undefined;

  if (hasStructural) {
    const normalized = normalizeSyncGrantScope(
      {
        ...(value.blocks !== undefined ? { blocks: value.blocks } : {}),
        ...(value.clearance !== undefined
          ? { clearance: value.clearance }
          : {}),
        ...(value.lens !== undefined ? { lens: value.lens } : {}),
        ...(value.recordFields !== undefined
          ? { recordFields: value.recordFields }
          : {}),
        ...(value.roots !== undefined ? { roots: value.roots } : {}),
      },
      sensitivityLattice
    );

    if (!normalized) return null;
    structural = normalized;
  }

  return Object.freeze({
    access,
    ...(allowedActorKinds !== undefined ? { allowedActorKinds } : {}),
    ...(structural?.blocks !== undefined ? { blocks: structural.blocks } : {}),
    ...(structural?.clearance !== undefined
      ? { clearance: structural.clearance }
      : {}),
    ...(decide ? { decide: true } : {}),
    ...(delegatedActors !== undefined ? { delegatedActors } : {}),
    ...(structural?.lens !== undefined ? { lens: structural.lens } : {}),
    ...(structural?.recordFields !== undefined
      ? { recordFields: structural.recordFields }
      : {}),
    resource,
    ...(structural?.roots !== undefined ? { roots: structural.roots } : {}),
  });
};

type ParsedDelegatedRule = Readonly<
  | { access: 'edit' | 'suggest'; kind: 'actor'; value: string }
  | { access: 'edit' | 'suggest'; kind: 'prefix'; value: string }
>;

const parseDelegatedRules = (
  entries: readonly SyncDelegatedActor[] | undefined
): readonly ParsedDelegatedRule[] => {
  if (!entries || entries.length === 0) return [];
  const rules: ParsedDelegatedRule[] = [];

  for (const entry of entries) {
    if (typeof entry === 'string') {
      rules.push({ access: 'suggest', kind: 'actor', value: entry });
    } else if ('actor' in entry) {
      rules.push({
        access: entry.access ?? 'suggest',
        kind: 'actor',
        value: entry.actor,
      });
    } else {
      rules.push({
        access: entry.access ?? 'suggest',
        kind: 'prefix',
        value: entry.prefix,
      });
    }
  }

  return rules;
};

/**
 * Semantic subset check for `delegatedActors` under exact-match > longest-prefix
 * precedence. Guarantees that for EVERY actor string `x`, child effective access
 * is `<=` parent effective access (preventing prefix-override drop escalation).
 */
const isDelegatedActorsAttenuated = (
  parent: CapabilityScope,
  parentAudience: DidKey,
  child: CapabilityScope,
  childAudience: DidKey
): boolean => {
  const childRules = parseDelegatedRules(child.delegatedActors);

  if (childRules.length === 0) return true;
  if (child.access === 'read') return false;

  const parentRules = parseDelegatedRules(parent.delegatedActors);

  if (parentRules.length === 0) return false;

  const parentEffective = (candidate: string): 'edit' | 'suggest' | null =>
    resolveDelegatedActorAccess(
      parent.delegatedActors,
      parent.access,
      parentAudience,
      candidate
    );
  const childEffective = (candidate: string): 'edit' | 'suggest' | null =>
    resolveDelegatedActorAccess(
      child.delegatedActors,
      child.access,
      childAudience,
      candidate
    );

  // 1. Every child rule's representative candidate(s) must be authorized by parent at >= child access.
  for (const rule of childRules) {
    if (rule.kind === 'actor') {
      const pAccess = parentEffective(rule.value);

      if (!pAccess || ACCESS_RANK[rule.access] > ACCESS_RANK[pAccess]) {
        return false;
      }
    } else {
      // Probe a fresh synthetic proper extension under this prefix that matches no more-specific parent rule.
      const probe = `${rule.value}\uFFFF_cap_probe_`;
      const pAccess = parentEffective(probe);

      if (!pAccess || ACCESS_RANK[rule.access] > ACCESS_RANK[pAccess]) {
        return false;
      }
      // Also check that if parent has a strictly narrower override (exact actor or longer prefix)
      // inside this child prefix with LOWER access, child's effective access on that narrower target
      // stays <= parent's access!
      for (const pRule of parentRules) {
        if (
          pRule.kind === 'actor' &&
          pRule.value.length > rule.value.length &&
          pRule.value.startsWith(rule.value)
        ) {
          const cAccess = childEffective(pRule.value);

          if (cAccess && ACCESS_RANK[cAccess] > ACCESS_RANK[pRule.access]) {
            return false;
          }
        } else if (
          pRule.kind === 'prefix' &&
          pRule.value.length > rule.value.length &&
          pRule.value.startsWith(rule.value)
        ) {
          const nestedProbe = `${pRule.value}\uFFFF_cap_probe_`;
          const cAccess = childEffective(nestedProbe);

          if (cAccess && ACCESS_RANK[cAccess] > ACCESS_RANK[pRule.access]) {
            return false;
          }
        }
      }
    }
  }

  return true;
};

/** Checks whether `child` scope is a monotonic attenuation of `parent` scope. */
export const isAttenuatedScope = (
  parent: CapabilityScope,
  child: CapabilityScope,
  parentAudience: DidKey,
  childAudience: DidKey,
  sensitivityLattice: SensitivityLattice = DEFAULT_SENSITIVITY_LATTICE
): boolean => {
  if (!isResourceAttenuated(parent.resource, child.resource)) return false;
  if (ACCESS_RANK[child.access] > ACCESS_RANK[parent.access]) return false;
  if (child.decide && (!parent.decide || child.access === 'read')) return false;

  if (parent.lens !== undefined && child.lens !== parent.lens) return false;

  if (parent.clearance !== undefined) {
    if (child.clearance === undefined) return false;
    try {
      if (!sensitivityLattice.dominates(parent.clearance, child.clearance)) {
        return false;
      }
    } catch {
      return false;
    }
  } else if (
    child.clearance !== undefined &&
    !sensitivityLattice.isValid(child.clearance)
  ) {
    return false;
  }

  if (parent.roots !== undefined) {
    if (child.roots === undefined) return false;
    const allowed = new Set(parent.roots);

    for (const root of child.roots) {
      if (!allowed.has(root)) return false;
    }
  }

  if (parent.blocks !== undefined) {
    if (child.blocks === undefined) return false;
    const allowed = new Set(parent.blocks);

    for (const block of child.blocks) {
      if (!allowed.has(block)) return false;
    }
  }

  if (parent.recordFields !== undefined) {
    if (child.recordFields === undefined) return false;
    for (const [setName, childFields] of Object.entries(child.recordFields)) {
      const parentFields = parent.recordFields[setName];

      if (!parentFields) return false;
      const allowed = new Set(parentFields);

      for (const field of childFields) {
        if (!allowed.has(field)) return false;
      }
    }
  }

  if (parent.allowedActorKinds !== undefined) {
    if (child.allowedActorKinds === undefined) return false;
    const allowed = new Set(parent.allowedActorKinds);

    for (const kind of child.allowedActorKinds) {
      if (!allowed.has(kind)) return false;
    }
  }

  return isDelegatedActorsAttenuated(
    parent,
    parentAudience,
    child,
    childAudience
  );
};

/** Extracts structural `SyncGrantScope` from a `CapabilityScope`, or `undefined` if unconstrained. */
export const syncGrantScopeFromCapability = (
  scope: CapabilityScope
): SyncGrantScope | undefined => {
  if (
    scope.roots === undefined &&
    scope.blocks === undefined &&
    scope.clearance === undefined &&
    scope.lens === undefined &&
    scope.recordFields === undefined
  ) {
    return undefined;
  }

  return Object.freeze({
    ...(scope.blocks !== undefined ? { blocks: scope.blocks } : {}),
    ...(scope.clearance !== undefined ? { clearance: scope.clearance } : {}),
    ...(scope.lens !== undefined ? { lens: scope.lens } : {}),
    ...(scope.recordFields !== undefined
      ? { recordFields: scope.recordFields }
      : {}),
    ...(scope.roots !== undefined ? { roots: scope.roots } : {}),
  });
};
