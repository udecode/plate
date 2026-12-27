/** Supported side-by-side artifact types edited inside the agent workspace. */
export type AgentArtifactKind = 'code' | 'doc' | 'plan';

/** Workspace autonomy ceiling controlling whether agent edits propose, pause, or apply automatically. */
export type AgentPermissionTier = 'auto' | 'propose-only' | 'supervised';

/** Effective editor access mode derived from the resolved permission tier. */
export type AgentWorkspaceAccess = 'edit' | 'suggest';

/** Delivery mode determining whether agent writes commit directly or as tracked suggestions. */
export type AgentWorkspaceDelivery = 'direct' | 'suggest';

/** Resolved effective permission tier paired with escalation and invalid-input diagnostics. */
export type PermissionResolution = Readonly<{
  cap: AgentPermissionTier;
  effective: AgentPermissionTier;
  escalated: boolean;
  invalidRequested: boolean;
  requested: AgentPermissionTier;
}>;

/** Summary metadata describing one artifact tab inside an agent workspace. */
export type AgentArtifactDescriptor = Readonly<{
  id: string;
  kind: AgentArtifactKind;
  language?: string;
  title: string;
  updatedAt: number;
  version: number;
}>;

const PERMISSION_RANKS: Readonly<Record<AgentPermissionTier, 0 | 1 | 2>> = {
  auto: 2,
  'propose-only': 0,
  supervised: 1,
};

const VALID_ARTIFACT_KINDS = new Set<string>(['code', 'doc', 'plan']);

/** Type guard verifying a value is a supported agent artifact kind. */
export function isAgentArtifactKind(
  value: unknown
): value is AgentArtifactKind {
  return typeof value === 'string' && VALID_ARTIFACT_KINDS.has(value);
}

/** Parses an untrusted permission tier value or returns null when unrecognized. */
export function parsePermissionTier(
  value: unknown
): AgentPermissionTier | null {
  if (value === 'propose-only' || value === 'supervised' || value === 'auto') {
    return value;
  }

  return null;
}

/** Maps a permission tier to its numeric rank for monotonic clamping. */
export function permissionTierRank(tier: AgentPermissionTier): 0 | 1 | 2 {
  return PERMISSION_RANKS[tier];
}

/** Returns the most restrictive tier across the provided permission values. */
export function minPermissionTier(
  ...tiers: ReadonlyArray<AgentPermissionTier | null | undefined>
): AgentPermissionTier {
  let lowest: AgentPermissionTier = 'auto';
  let sawValid = false;

  for (const tier of tiers) {
    if (tier === null || tier === undefined) continue;
    const parsed = parsePermissionTier(tier);
    if (!parsed) return 'propose-only';
    sawValid = true;
    if (PERMISSION_RANKS[parsed] < PERMISSION_RANKS[lowest]) {
      lowest = parsed;
    }
  }

  return sawValid ? lowest : 'propose-only';
}

/** Clamps a requested permission tier against the managed cap and flags escalation attempts. */
export function resolvePermissionTier(
  requested: unknown,
  managedCap: AgentPermissionTier
): PermissionResolution {
  const safeCap = parsePermissionTier(managedCap) ?? 'propose-only';
  const parsedRequested = parsePermissionTier(requested);

  if (!parsedRequested) {
    return {
      cap: safeCap,
      effective: 'propose-only',
      escalated: true,
      invalidRequested: true,
      requested: 'propose-only',
    };
  }

  const escalated =
    PERMISSION_RANKS[parsedRequested] > PERMISSION_RANKS[safeCap];

  return {
    cap: safeCap,
    effective: escalated ? safeCap : parsedRequested,
    escalated,
    invalidRequested: false,
    requested: parsedRequested,
  };
}

/** Maps a workspace permission tier to Plate's `EditorAgentAccess` (`'edit' | 'suggest'`). */
export function permissionTierToAgentAccess(
  tier: AgentPermissionTier
): AgentWorkspaceAccess {
  return tier === 'auto' ? 'edit' : 'suggest';
}

/** Maps a workspace permission tier to per-call `editor_edit` delivery (`'direct' | 'suggest'`). */
export function permissionTierToDelivery(
  tier: AgentPermissionTier
): AgentWorkspaceDelivery {
  return tier === 'auto' ? 'direct' : 'suggest';
}
