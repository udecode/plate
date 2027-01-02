const TIERS = ['propose-only', 'supervised', 'auto'] as const;
const KINDS = ['code', 'doc', 'plan'] as const;

/** Kinds of artifact that open next to the chat. */
export type AgentArtifactKind = (typeof KINDS)[number];

/** How far agent edits go on their own: they propose, wait for approval, or apply. */
export type AgentPermissionTier = (typeof TIERS)[number];

/** Summary metadata describing one artifact tab inside an agent workspace. */
export type AgentArtifactDescriptor = Readonly<{
  id: string;
  kind: AgentArtifactKind;
  language?: string;
  title: string;
  updatedAt: number;
  version: number;
}>;

type PermissionResolution = Readonly<{
  cap: AgentPermissionTier;
  effective: AgentPermissionTier;
  escalated: boolean;
  invalidRequested: boolean;
  requested: AgentPermissionTier;
}>;

/** Whether a value is a supported artifact kind. */
export const isAgentArtifactKind = (
  value: unknown
): value is AgentArtifactKind => KINDS.includes(value as AgentArtifactKind);

/** Parses an untrusted permission tier value or returns null when unrecognized. */
export const parsePermissionTier = (
  value: unknown
): AgentPermissionTier | null => TIERS.find((tier) => tier === value) ?? null;

/** Maps a permission tier to its numeric rank for monotonic clamping. */
export const permissionTierRank = (tier: AgentPermissionTier): 0 | 1 | 2 =>
  TIERS.indexOf(tier) as 0 | 1 | 2;

/** Returns the strictest tier. No tier at all, or an unknown one, means `propose-only`. */
export function minPermissionTier(
  ...tiers: ReadonlyArray<AgentPermissionTier | null | undefined>
): AgentPermissionTier {
  const ranks = tiers
    .filter((tier) => tier !== null && tier !== undefined)
    .map(permissionTierRank);
  return TIERS[ranks.length > 0 ? Math.max(0, Math.min(...ranks)) : 0];
}

/** Holds a requested tier under the managed cap and flags an attempt to go over it. */
export function resolvePermissionTier(
  requested: unknown,
  managedCap: AgentPermissionTier
): PermissionResolution {
  const cap = parsePermissionTier(managedCap) ?? 'propose-only';
  const tier = parsePermissionTier(requested);
  const valid = tier ?? 'propose-only';
  return {
    cap,
    effective: minPermissionTier(valid, cap),
    escalated: !tier || permissionTierRank(tier) > permissionTierRank(cap),
    invalidRequested: !tier,
    requested: valid,
  };
}

/** Maps a permission tier to the access of the editor AI. */
export const permissionTierToAgentAccess = (
  tier: AgentPermissionTier
): 'edit' | 'suggest' => (tier === 'auto' ? 'edit' : 'suggest');
