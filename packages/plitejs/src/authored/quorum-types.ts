import type { Frontiers } from '../sync/wire/coordinates';
import type { DidKey } from '../sync/wire/did-key';

/** Domain separation tag for `#30` Ed25519-signed approval attestations. */
export const APPROVAL_ATTESTATION_DOMAIN = 'authored:approval-attestation:v1';

/** Supported quorum threshold shapes (`'all'`, `'any'`, or an explicit positive integer `M`). */
export type QuorumThreshold = 'all' | 'any' | number;

/** Reviewer decision recorded on an `ApprovalAttestation`. */
export type ApprovalVerdict = 'abstain' | 'approve' | 'request-changes';

/** Signature verification result for one `ApprovalAttestation`. */
export type ApprovalSignatureStatus =
  | 'did-mismatch'
  | 'invalid'
  | 'untrusted-did'
  | 'unsigned'
  | 'valid';

/** Target pinned by an approval policy and its attestations. */
export type ApprovalTarget = Readonly<{
  /** Authors/editors who modified the target (used by `forbidSelfApproval`). */
  authorDids?: readonly DidKey[];
  authors?: readonly string[];
  /** Canonical SHA-256 hex digest of the reviewed content projection (excluding review bookkeeping). */
  contentDigest: string;
  /** Document identifier bound into every signed attestation to prevent cross-document replay. */
  documentId: string;
  /** Optional monotonic room/policy epoch pin. */
  epoch?: number;
  /** Optional `#7`/`#30` causal frontier pin. */
  frontiers?: Frontiers;
  /** Target identifier (change request ID, section ID, or action ID). */
  id: string;
  /** Author/DID of the most recent push/revision (used by `requireLastPushApproval`). */
  lastPusherDid?: DidKey;
  lastPusherId?: string;
  /** Optional subtree paths or block IDs touched by this target for codeowner matching. */
  touchedPaths?: readonly string[];
}>;

/** Single approval gate inside a stage. */
export type ApprovalGate = Readonly<{
  /** Allow an unowned gate (`owners.length === 0`) to pass instead of failing closed. Defaults to `false`. */
  allowUnowned?: boolean;
  /** When `true`, one actor holding multiple owner principals may satisfy multiple slots. Defaults to `false`. */
  allowSingleActorMultiRole?: boolean;
  /** Whether an active `'request-changes'` from an eligible owner blocks this gate. Defaults to `true`. */
  blockOnRequestChanges?: boolean;
  /** Separation of duties: reject approvals from any actor/DID in `target.authors`/`target.authorDids`. */
  forbidSelfApproval?: boolean;
  id: string;
  label?: string;
  /** Optional maximum age in milliseconds from `signedAt` to `nowMs`. */
  maxAgeMs?: number;
  /** Optional allowed 21 CFR Part 11 signature meanings (e.g. `['approved', 'reviewed']`). */
  meanings?: readonly string[];
  /** Eligible owners: actor IDs, `DidKey`s, or role/team principals (e.g. `'@legal'`). */
  owners: readonly string[];
  /** Optional single subtree/path pattern (e.g. `'/security/**'`, `'clauses/*'`). */
  pattern?: string;
  /** Optional list of subtree/path patterns; gate activates if any matches a touched path. */
  patterns?: readonly string[];
  /** GitHub Rulesets: reject approvals from `target.lastPusherId`/`target.lastPusherDid` (fails closed if missing). */
  requireLastPushApproval?: boolean;
  /** Require a valid `#30` `did:key` Ed25519 signature verified via `evaluateSignedQuorum`. */
  requireSignatures?: boolean;
  threshold: QuorumThreshold;
}>;

/** Ordered or parallel stage grouping one or more gates. */
export type ApprovalStage = Readonly<{
  gates: readonly ApprovalGate[];
  id: string;
  label?: string;
}>;

/** Declarative multi-stage approval quorum policy. */
export type ApprovalPolicy = Readonly<{
  /** How subtree patterns assign gates across touched paths (`'all-matching'` default, or `'last-match-wins'`). */
  codeownersMode?: 'all-matching' | 'last-match-wins';
  /** Automatically mark `'approve'` attestations stale when content/frontiers/epoch change. Defaults to `true`. */
  dismissStaleOnChange?: boolean;
  /** Whether content changes also stale active `'request-changes'` vetoes. Defaults to `false`. */
  dismissStaleRequestChanges?: boolean;
  /** Optional window in ms before `expiresAt` that flags an attestation as expiring soon. */
  expiringSoonMs?: number;
  id?: string;
  /** `'parallel'` (default) activates all stages concurrently; `'sequential'` chains stage `k` after `k-1`. */
  mode?: 'parallel' | 'sequential';
  /** Fail closed if zero gates match `target.touchedPaths`. Defaults to `false`. */
  requireMatchedGate?: boolean;
  /** Under `'sequential'` mode, require stage `k > 0` attestations to pin `priorStageDigest`. Defaults to `true`. */
  requirePriorStagePin?: boolean;
  stages: readonly ApprovalStage[];
  version?: number;
}>;

/** Unsigned approval attestation before optional `#30` Ed25519 signing. */
export type UnsignedApprovalAttestation = Readonly<{
  approverDid?: DidKey;
  approverId: string;
  approverPrincipals?: readonly string[];
  contentDigest: string;
  documentId: string;
  epoch?: number;
  expiresAt?: number;
  frontiers?: Frontiers;
  gateId?: string;
  id: string;
  meaning?: string;
  policyDigest: string;
  /** SHA-256 digest of the sorted active attestation IDs satisfying the previous sequential stage. */
  priorStageDigest?: string;
  reason?: string;
  signedAt: number;
  stageId?: string;
  status?: 'active' | 'dismissed';
  targetId: string;
  verdict: ApprovalVerdict;
}>;

/** Signed or unsigned approval attestation evaluated by `evaluateQuorum` / `evaluateSignedQuorum`. */
export type ApprovalAttestation = UnsignedApprovalAttestation &
  Readonly<{
    signature?: string;
  }>;

/** Reason an approval attestation was excluded as ineligible for a gate. */
export type IneligibleApprovalReason =
  | 'last-pusher'
  | 'meaning-mismatch'
  | 'not-owner'
  | 'self-approval';

/** Ineligible approval attestation paired with its rejection reason. */
export type IneligibleApprovalEntry = Readonly<{
  attestation: ApprovalAttestation;
  reason: IneligibleApprovalReason;
}>;

/** Approval attestation that failed cryptographic signature verification. */
export type InvalidSignatureApprovalEntry = Readonly<{
  attestation: ApprovalAttestation;
  status: Exclude<ApprovalSignatureStatus, 'valid'>;
}>;

/** Outcome status for one approval gate within a quorum stage. */
export type GateEvaluationStatus =
  | 'approved'
  | 'changes-requested'
  | 'expired'
  | 'invalid-signature'
  | 'missing-last-pusher'
  | 'pending'
  | 'skipped'
  | 'stale'
  | 'unowned'
  | 'unsatisfiable'
  | 'waiting-stage';

/** Detailed evaluation result for a single approval gate. */
export type GateEvaluation = Readonly<{
  activeApprovals: readonly ApprovalAttestation[];
  activeChangeRequests: readonly ApprovalAttestation[];
  dismissedAttestations: readonly ApprovalAttestation[];
  effectiveApprovals: number;
  expiredAttestations: readonly ApprovalAttestation[];
  gateId: string;
  ineligibleAttestations: readonly IneligibleApprovalEntry[];
  invalidSignatureAttestations: readonly InvalidSignatureApprovalEntry[];
  matchedPaths: readonly string[];
  missingOwners: readonly string[];
  outOfOrderAttestations: readonly ApprovalAttestation[];
  remainingApprovals: number;
  requiredApprovals: number;
  satisfied: boolean;
  staleAttestations: readonly ApprovalAttestation[];
  status: GateEvaluationStatus;
}>;

/** Outcome status for one approval stage. */
export type StageEvaluationStatus =
  | 'approved'
  | 'changes-requested'
  | 'pending'
  | 'skipped'
  | 'stale'
  | 'unsatisfiable'
  | 'waiting-stage';

/** Detailed evaluation result for one approval stage and its gates. */
export type StageEvaluation = Readonly<{
  gates: readonly GateEvaluation[];
  /** Sorted IDs of active approvals that satisfied this stage (hashed into `satisfactionDigest`). */
  satisfactionDigest: string | null;
  satisfied: boolean;
  satisfiedAt: number | null;
  stageId: string;
  status: StageEvaluationStatus;
}>;

/** Aggregate outcome status for an evaluated approval policy. */
export type QuorumEvaluationStatus =
  | 'approved'
  | 'changes-requested'
  | 'expired'
  | 'invalid-signature'
  | 'pending'
  | 'stale'
  | 'unsatisfiable';

/** Deterministic aggregate evaluation result across all policy stages and gates. */
export type QuorumEvaluation = Readonly<{
  activeApprovals: readonly ApprovalAttestation[];
  activeChangeRequests: readonly ApprovalAttestation[];
  currentStageId: string | null;
  dismissedAttestations: readonly ApprovalAttestation[];
  expiredAttestations: readonly ApprovalAttestation[];
  ineligibleAttestations: readonly IneligibleApprovalEntry[];
  invalidSignatureAttestations: readonly InvalidSignatureApprovalEntry[];
  missingOwners: readonly string[];
  outOfOrderAttestations: readonly ApprovalAttestation[];
  policyDigest: string;
  remainingApprovals: number;
  satisfied: boolean;
  stages: readonly StageEvaluation[];
  staleAttestations: readonly ApprovalAttestation[];
  status: QuorumEvaluationStatus;
}>;

/** Common input shared by `evaluateQuorum` (sync, unsigned gates only) and `evaluateSignedQuorum` (async, verifies Ed25519). */
export type EvaluateQuorumInput = Readonly<{
  attestations: readonly ApprovalAttestation[];
  dismissedIds?: ReadonlySet<string> | readonly string[];
  nowMs?: number;
  policy: ApprovalPolicy;
  resolveActorPrincipals?: (actorId: string) => readonly string[];
  target: ApprovalTarget;
}>;

/** Input for `evaluateSignedQuorum` adding trusted DID-to-actor binding. */
export type EvaluateSignedQuorumInput = EvaluateQuorumInput &
  Readonly<{
    /**
     * Resolves the trusted `#30` `DidKey`s authorized for an `actorId`.
     * Required whenever a signed gate lists non-DID actor/team owners so an
     * arbitrary keypair cannot impersonate an actor ID.
     */
    resolveActorDids?: (actorId: string) => readonly DidKey[];
  }>;
