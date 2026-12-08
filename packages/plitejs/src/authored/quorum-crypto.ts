import { canonicalJsonString } from '../core/canonical-digest';
import { sha256HexSync } from '../core/sha256';
import {
  type Frontiers,
  formatOpId,
  frontiersEqualWire,
  isValidOpId,
  normalizeFrontiersWire,
} from '../sync/wire/coordinates';
import {
  type DidKey,
  didKeyOf,
  encodeInjectiveFields,
  isValidDidKey,
  type SigningInput,
  signEd25519Bytes,
  toCryptoBytes,
  verifyEd25519ByDid,
} from '../sync/wire/did-key';
import {
  APPROVAL_ATTESTATION_DOMAIN,
  type ApprovalAttestation,
  type ApprovalGate,
  type ApprovalPolicy,
  type ApprovalSignatureStatus,
  type ApprovalVerdict,
  type QuorumThreshold,
  type UnsignedApprovalAttestation,
} from './quorum-types';

export const normalizePrincipal = (value: string): string => {
  const trimmed = value.trim();

  // Preserve exact case for `did:key:...` identifiers; normalize handles case-insensitively.
  return trimmed.startsWith('did:key:') ? trimmed : trimmed.toLowerCase();
};

const safeNormalizeFrontiers = (frontiers: unknown): Frontiers | null => {
  if (!Array.isArray(frontiers)) return null;
  for (const item of frontiers) {
    if (!isValidOpId(item)) return null;
  }

  try {
    return normalizeFrontiersWire(frontiers);
  } catch {
    return null;
  }
};

const canonicalFrontiersString = (frontiers: unknown): string => {
  if (frontiers === undefined) return '';
  const normalized = safeNormalizeFrontiers(frontiers);
  if (!normalized) return 'INVALID_FRONTIERS';

  return normalized.map(formatOpId).join(',');
};

export const safeFrontiersMatch = (
  attestationFrontiers: unknown,
  targetFrontiers: Frontiers
): boolean => {
  const normalizedTarget = safeNormalizeFrontiers(targetFrontiers);
  const normalizedAtt = safeNormalizeFrontiers(attestationFrontiers);

  if (!normalizedTarget || !normalizedAtt) return false;

  try {
    return frontiersEqualWire(normalizedAtt, normalizedTarget);
  } catch {
    return false;
  }
};

/** Computes the canonical SHA-256 hex digest of an `ApprovalPolicy`. */
export const computeApprovalPolicyDigest = (policy: ApprovalPolicy): string =>
  sha256HexSync(canonicalJsonString(policy));

/** Computes the deterministic sequential-stage satisfaction digest from the sorted IDs of active approvals. */
export const computeStageSatisfactionDigest = (
  attestationIds: readonly string[]
): string => {
  const sorted = [...new Set(attestationIds)].sort();

  return sha256HexSync(
    canonicalJsonString({
      domain: `${APPROVAL_ATTESTATION_DOMAIN}:stage`,
      ids: sorted,
    })
  );
};

/** Encodes the canonical injective byte payload signed by a `#30` `did:key` Ed25519 key. */
export const approvalAttestationPayloadBytes = (
  attestation: UnsignedApprovalAttestation
): Uint8Array => {
  if (!attestation.approverDid || !isValidDidKey(attestation.approverDid)) {
    throw new RangeError(
      'Approval attestation requires a valid did:key approverDid before signing.'
    );
  }

  return encodeInjectiveFields([
    APPROVAL_ATTESTATION_DOMAIN,
    attestation.id,
    attestation.documentId,
    attestation.targetId,
    attestation.stageId ?? '',
    attestation.gateId ?? '',
    attestation.verdict,
    attestation.meaning ?? '',
    attestation.approverId,
    attestation.approverDid,
    attestation.contentDigest,
    attestation.policyDigest,
    canonicalFrontiersString(attestation.frontiers),
    attestation.epoch === undefined ? '' : String(attestation.epoch),
    String(attestation.signedAt),
    attestation.expiresAt === undefined ? '' : String(attestation.expiresAt),
    attestation.priorStageDigest ?? '',
  ]);
};

/** Signs an `UnsignedApprovalAttestation` with a `#30` `did:key` Ed25519 signing identity. */
export const signApprovalAttestation = async (
  attestation: UnsignedApprovalAttestation,
  signer: SigningInput
): Promise<ApprovalAttestation> => {
  const signerDid = didKeyOf(signer);

  if (attestation.approverDid && attestation.approverDid !== signerDid) {
    throw new RangeError(
      `Attestation approverDid (${attestation.approverDid}) does not match signer DID (${signerDid}).`
    );
  }

  const normalizedFrontiers =
    attestation.frontiers === undefined
      ? undefined
      : safeNormalizeFrontiers(attestation.frontiers);

  if (attestation.frontiers !== undefined && !normalizedFrontiers) {
    throw new RangeError(
      'Attestation contains invalid OpId entries in frontiers.'
    );
  }

  const normalized: UnsignedApprovalAttestation = Object.freeze({
    ...attestation,
    approverDid: signerDid,
    ...(normalizedFrontiers ? { frontiers: normalizedFrontiers } : {}),
  });
  const payload = toCryptoBytes(approvalAttestationPayloadBytes(normalized));
  const signature = await signEd25519Bytes(signer, payload);

  return Object.freeze({
    ...normalized,
    signature,
  });
};

/** Verifies the `#30` `did:key` Ed25519 signature of one `ApprovalAttestation`. */
export const verifyApprovalAttestation = async (
  attestation: ApprovalAttestation,
  options?: Readonly<{
    expectedDid?: DidKey;
    trustedDids?: readonly DidKey[];
  }>
): Promise<ApprovalSignatureStatus> => {
  if (!attestation.signature || !attestation.approverDid) {
    return 'unsigned';
  }
  if (!isValidDidKey(attestation.approverDid)) {
    return 'invalid';
  }
  if (
    options?.expectedDid !== undefined &&
    attestation.approverDid !== options.expectedDid
  ) {
    return 'did-mismatch';
  }
  if (
    options?.trustedDids !== undefined &&
    !options.trustedDids.includes(attestation.approverDid)
  ) {
    return 'untrusted-did';
  }

  try {
    const payload = toCryptoBytes(approvalAttestationPayloadBytes(attestation));
    const valid = await verifyEd25519ByDid(
      attestation.approverDid,
      attestation.signature,
      payload
    );

    return valid ? 'valid' : 'invalid';
  } catch {
    return 'invalid';
  }
};

/** ReDoS-safe deterministic subtree/path glob matcher (`**`, `*`, `?`, prefix, or trailing segment). */
export const matchSubtreePattern = (path: string, pattern: string): boolean => {
  const normPath = path
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
  const rawPattern = pattern.trim().toLowerCase();

  if (!rawPattern) return false;
  if (rawPattern === '*' || rawPattern === '**' || rawPattern === '/**') {
    return true;
  }

  const rooted = rawPattern.startsWith('/');
  const normPattern = rawPattern.replace(/^\/+|\/+$/g, '');

  if (normPattern.endsWith('/**')) {
    const prefix = normPattern.slice(0, -3);

    return normPath === prefix || normPath.startsWith(`${prefix}/`);
  }

  if (normPattern.endsWith('/*')) {
    const prefix = normPattern.slice(0, -2);

    if (!normPath.startsWith(`${prefix}/`)) return false;

    return !normPath.slice(prefix.length + 1).includes('/');
  }

  if (!normPattern.includes('*') && !normPattern.includes('?')) {
    if (rooted) return normPath === normPattern;

    return normPath === normPattern || normPath.endsWith(`/${normPattern}`);
  }

  // Iterative DP wildcard match (O(|path| * |pattern|), guaranteed ReDoS-free).
  const pLen = normPattern.length;
  const sLen = normPath.length;
  let prev = new Uint8Array(sLen + 1);
  let curr = new Uint8Array(sLen + 1);

  prev[0] = 1;

  for (let i = 1; i <= pLen; i += 1) {
    const ch = normPattern[i - 1];
    curr.fill(0);
    if (ch === '*') {
      let seen = false;
      for (let j = 0; j <= sLen; j += 1) {
        if (prev[j] === 1) seen = true;
        if (seen) curr[j] = 1;
      }
    } else {
      for (let j = 1; j <= sLen; j += 1) {
        if (prev[j - 1] === 1 && (ch === '?' || ch === normPath[j - 1])) {
          curr[j] = 1;
        }
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[sLen] === 1;
};

export const gatePatternsOf = (gate: ApprovalGate): readonly string[] => {
  if (gate.patterns && gate.patterns.length > 0) return gate.patterns;
  if (gate.pattern !== undefined) return [gate.pattern];

  return [];
};

export const resolveThreshold = (
  ownersCount: number,
  threshold: QuorumThreshold
): { required: number; unsatisfiable: boolean } => {
  if (ownersCount <= 0) {
    return { required: 0, unsatisfiable: false };
  }
  if (threshold === 'any') {
    return { required: 1, unsatisfiable: false };
  }
  if (threshold === 'all') {
    return { required: ownersCount, unsatisfiable: false };
  }
  if (
    typeof threshold !== 'number' ||
    !Number.isInteger(threshold) ||
    threshold < 1 ||
    threshold > ownersCount
  ) {
    return {
      required:
        typeof threshold === 'number' && Number.isFinite(threshold)
          ? Math.max(1, Math.floor(threshold))
          : ownersCount,
      unsatisfiable: true,
    };
  }

  return { required: threshold, unsatisfiable: false };
};

/** Exact maximum bipartite matching (Kuhn augmenting-path DFS) for distinct actor -> owner slot assignment. */
export const maxBipartiteMatching = (
  actorSlots: ReadonlyMap<string, readonly number[]>,
  slotCount: number
): number => {
  if (actorSlots.size === 0 || slotCount === 0) return 0;

  const matchedActorBySlot = new Array<string | null>(slotCount).fill(null);

  const tryAugment = (actor: string, visitedSlots: Uint8Array): boolean => {
    const slots = actorSlots.get(actor);
    if (!slots) return false;
    for (const slot of slots) {
      if (visitedSlots[slot] === 1) continue;
      visitedSlots[slot] = 1;
      const occupant = matchedActorBySlot[slot];
      if (occupant === null || tryAugment(occupant, visitedSlots)) {
        matchedActorBySlot[slot] = actor;
        return true;
      }
    }

    return false;
  };

  let matched = 0;

  for (const actor of actorSlots.keys()) {
    const visited = new Uint8Array(slotCount);
    if (tryAugment(actor, visited)) matched += 1;
  }

  return matched;
};

const verdictPriority = (verdict: ApprovalVerdict): number => {
  if (verdict === 'request-changes') return 2;
  if (verdict === 'approve') return 1;

  return 0;
};

export const compareAttestationsDesc = (
  left: ApprovalAttestation,
  right: ApprovalAttestation
): number => {
  if (left.signedAt !== right.signedAt) return right.signedAt - left.signedAt;
  const vp = verdictPriority(right.verdict) - verdictPriority(left.verdict);
  if (vp !== 0) return vp;

  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
};

export type SignedVerificationContext = Readonly<{
  hasActorDidResolver: boolean;
  statuses: ReadonlyMap<ApprovalAttestation, ApprovalSignatureStatus>;
}>;

export const computeMatchedPathsByGate = (
  policy: ApprovalPolicy,
  touchedPaths: readonly string[] | undefined
): ReadonlyMap<string, readonly string[]> => {
  const result = new Map<string, string[]>();
  const allGates = policy.stages.flatMap((stage) => stage.gates);

  if (!touchedPaths) {
    for (const gate of allGates) {
      result.set(gate.id, []);
    }

    return result;
  }

  for (const gate of allGates) {
    result.set(gate.id, []);
  }

  if (policy.codeownersMode === 'last-match-wins') {
    const patternGates = allGates.filter(
      (gate) => gatePatternsOf(gate).length > 0
    );
    const globalGates = allGates.filter(
      (gate) => gatePatternsOf(gate).length === 0
    );

    for (const gate of globalGates) {
      result.set(gate.id, [...touchedPaths]);
    }

    for (const path of touchedPaths) {
      let winner: ApprovalGate | null = null;
      for (const gate of patternGates) {
        if (
          gatePatternsOf(gate).some((pattern) =>
            matchSubtreePattern(path, pattern)
          )
        ) {
          winner = gate;
        }
      }
      if (winner) {
        result.get(winner.id)?.push(path);
      }
    }

    return result;
  }

  for (const gate of allGates) {
    const patterns = gatePatternsOf(gate);
    if (patterns.length === 0) {
      result.set(gate.id, [...touchedPaths]);
      continue;
    }
    const matched = touchedPaths.filter((path) =>
      patterns.some((pattern) => matchSubtreePattern(path, pattern))
    );
    result.set(gate.id, matched);
  }

  return result;
};
