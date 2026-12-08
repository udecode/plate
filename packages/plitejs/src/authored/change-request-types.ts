import type { Frontiers } from '../sync/wire/coordinates';
import type { QuorumEvaluation } from './quorum';
import type { AuthoredConflictKind, AuthoredResult } from './types';

/** Mutable `#1` CRDT record set holding Patchwork-style PR Change Request metadata. */
export const CHANGE_REQUEST_RECORDS = 'change-requests';

/** Mutable `#1` CRDT record set holding Change Request approval attestations. */
export const CHANGE_REQUEST_APPROVAL_RECORDS = 'change-request-approvals';

/** Stored mutable intent of a Change Request (`'merged'` is derived canonically from `authored-verdicts`). */
export type ChangeRequestIntent = 'closed' | 'draft' | 'open';

/** Effective lifecycle state of a Change Request. */
export type ChangeRequestStatus = ChangeRequestIntent | 'merged';

/** Patchwork-style PR Change Request over grouped pending authored changes. */
export type ChangeRequest = Readonly<{
  authorId: string;
  /** Record-stripped canonical digest of the accepted base document (all pending changes rejected). */
  baseDigest: string;
  baseFrontiers?: Frontiers;
  changeIds: readonly string[];
  createdAt: number;
  description?: string;
  documentId: string;
  /** Record-stripped canonical digest of the document with only this CR's changes applied. */
  headDigest: string;
  id: string;
  intent: ChangeRequestIntent;
  mergedAt?: number;
  mergedBy?: string;
  status: ChangeRequestStatus;
  title: string;
  /** Record-stripped canonical digest of only this CR's touched blocks in the CR-scoped projection. */
  touchedDigest: string;
  /** Top-level block IDs (or root:index paths) touched by this CR's pending changes. */
  touchedPaths: readonly string[];
  updatedAt: number;
}>;

/** Conflict reported on a later Change Request against an earlier open Change Request. */
export type ChangeRequestConflict = Readonly<{
  conflictKinds: ReadonlyArray<AuthoredConflictKind | 'duplicate-claim'>;
  conflictingChangeIds: readonly string[];
  conflictsWithRequestId: string;
  /** Author of the later CR responsible for resolving the conflict (Law 5). */
  ownerToResolve: string;
  partnerChangeIds: readonly string[];
  requestId: string;
}>;

/** Input to open a new Change Request on an editor with `authoredChangeRequestRecords`. */
export type OpenChangeRequestInput = Readonly<{
  authorId?: string;
  baseFrontiers?: Frontiers;
  changeIds: readonly string[];
  createdAt?: number;
  description?: string;
  documentId?: string;
  id?: string;
  intent?: 'draft' | 'open';
  title: string;
}>;

/** Patch input for updating an existing Change Request. */
export type UpdateChangeRequestInput = Readonly<{
  baseFrontiers?: Frontiers;
  changeIds?: readonly string[];
  description?: string;
  intent?: ChangeRequestIntent;
  title?: string;
  updatedAt?: number;
}>;

/** Result of merging a Change Request atomically after conflict and quorum checks. */
export type MergeChangeRequestResult =
  | Readonly<{
      decision: Extract<AuthoredResult, { status: 'applied' }>;
      request: ChangeRequest;
      status: 'merged';
    }>
  | Readonly<{
      conflicts: readonly ChangeRequestConflict[];
      status: 'conflicted';
    }>
  | Readonly<{
      evaluation: QuorumEvaluation;
      status: 'quorum-unmet';
    }>
  | Readonly<{
      decision: Exclude<AuthoredResult, { status: 'applied' }>;
      status: 'decision-failed';
    }>
  | Readonly<{
      reason:
        | 'already-closed'
        | 'already-merged'
        | 'empty-changes'
        | 'not-found'
        | 'not-open'
        | 'revision-changed';
      status: 'invalid';
    }>;
