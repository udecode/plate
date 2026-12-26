import type { DocumentValue, EditorLensPort, Step } from '../../core';
import type { WireEnvelopeV4 } from '../wire';
import type { SymmetricCorrectionFn } from './rebase';

/** Access level granted to a sync peer. */
export type SyncAccess = 'edit' | 'read' | 'suggest';

/** Inbound connection/request metadata passed to `SyncServerOptions.authorize`. */
export interface SyncRequest {
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly room: string;
  readonly token?: string;
  readonly [key: string]: unknown;
}

/** Authenticated grant binding an actor, access level, expiry, and metadata. */
export interface SyncGrant {
  readonly access: SyncAccess;
  readonly actor: string;
  readonly decide?: boolean;
  readonly delegatedActors?: ReadonlyArray<
    | string
    | Readonly<{
        readonly access?: SyncAccess;
        readonly actor?: string;
        readonly actorId?: string;
        readonly prefix?: string;
        readonly [key: string]: unknown;
      }>
  >;
  readonly expiresAt?: number;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly room?: string;
  readonly scope?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

/** Context passed when resolving a scoped EditorLens for a sync grant. */
export interface SyncLensContext {
  readonly room?: string;
}

/** Change payload exposed to SyncServerRoom admission hooks. */
type SyncAdmitChange =
  | WireEnvelopeV4
  | Readonly<{
      readonly actorId?: string;
      readonly baseRevision?: number;
      readonly clientSeq?: number;
      readonly encryptedPayload?: string;
      readonly entryMeta?: Readonly<Record<string, unknown>>;
      readonly revision?: number;
      readonly steps?: ReadonlyArray<Step | Readonly<Record<string, unknown>>>;
      readonly timestamp?: number;
      readonly version: 4;
      readonly [key: string]: unknown;
    }>;

/** Context passed to SyncServerRoom admission hooks before committing steps. */
export interface SyncAdmitContext {
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly change: SyncAdmitChange;
  readonly envelope?: WireEnvelopeV4;
  readonly epoch: string;
  readonly grant: SyncGrant;
  readonly hopDepth?: number;
  readonly lens?: EditorLensPort | null;
  readonly origin?: string;
  readonly principal: string;
  readonly revision?: number;
  readonly room: string;
  readonly source: 'peer' | 'server';
  readonly steps?: readonly Step[];
  readonly version: number;
  readonly writer: string;
}

/** Decision returned by SyncServerRoom admission hooks. */
export type SyncAdmitDecision =
  | {
      readonly allow: true;
      readonly entryMeta?: Readonly<Record<string, unknown>>;
    }
  | {
      readonly allow: false;
      readonly code?: string;
      readonly reason: string;
      readonly retryAfterMs?: number;
    };

/** Per-call grant and lens confinement context passed to SyncServerRoom.admit / getSnapshot. */
export interface SyncAdmitCallOptions {
  readonly actorId?: string;
  readonly epoch?: string;
  readonly grant?: SyncGrant;
  readonly lens?: EditorLensPort | null;
  readonly now?: number;
  readonly principal?: string;
  readonly room?: string;
  readonly source?: 'peer' | 'server';
}

/** Outcome returned after admitting or refusing an envelope in a room. */
export interface ServerAdmissionResult {
  readonly accepted: boolean;
  readonly code?: string;
  readonly committed?: WireEnvelopeV4;
  readonly reason?: string;
  readonly retryAfterMs?: number;
  readonly revision: number;
  readonly status?: 'accepted' | 'refused' | 'satisfied';
}

/** Room admission result extended with whether the envelope was deduplicated. */
export type SyncAdmitResult = ServerAdmissionResult & {
  readonly deduplicated?: boolean;
};

/** Serializable snapshot of a server sync room value, revision, and log. */
export interface PersistedSyncRoomState {
  readonly log: readonly WireEnvelopeV4[];
  readonly revision: number;
  readonly value: DocumentValue;
}

/** Hook invoked before admitting steps into a server sync room. */
export type SyncAdmitHook = (
  ctx: SyncAdmitContext
) => Promise<SyncAdmitDecision> | SyncAdmitDecision;

/** Configuration options for constructing a `SyncServerRoom` instance. */
export interface SyncServerRoomOptions {
  readonly admit?: SyncAdmitHook;
  readonly correct?: SymmetricCorrectionFn;
  readonly epoch?: string;
  readonly initialLog?: readonly WireEnvelopeV4[];
  readonly initialRevision?: number;
  readonly lens?: (
    grant: SyncGrant,
    ctx: SyncLensContext
  ) => EditorLensPort | null;
  readonly maxLogSize?: number;
  readonly mode?: 'auto' | 'e2ee' | 'plaintext';
  readonly room?: string;
}

export const isValidAccess = (value: unknown): value is SyncAccess =>
  value === 'edit' || value === 'read' || value === 'suggest';

export const isPosInt = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}
