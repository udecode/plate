import type { DocumentValue, EditorLensPort, Step } from '../../core';
import type { WireEnvelopeV4 } from '../wire';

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
      }>
  >;
  readonly expiresAt?: number;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly room?: string;
  readonly scope?: Readonly<Record<string, unknown>>;
}

/** Context passed when resolving a scoped EditorLens for a sync grant. */
export interface SyncLensContext {
  readonly room?: string;
}

/** Context passed to SyncServerRoom admission hooks before committing steps. */
export interface SyncAdmitContext {
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly change: WireEnvelopeV4;
  readonly envelope: WireEnvelopeV4;
  readonly epoch: string;
  readonly grant: SyncGrant;
  readonly hopDepth?: number;
  readonly lens?: EditorLensPort | null;
  readonly origin?: string;
  readonly principal: string;
  readonly revision: number;
  readonly room: string;
  readonly source: 'peer' | 'server';
  readonly steps: readonly Step[];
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
  readonly room?: string;
  readonly source?: 'peer' | 'server';
}

export interface ServerAdmissionResult {
  readonly accepted: boolean;
  readonly code?: string;
  readonly committed?: WireEnvelopeV4;
  readonly reason?: string;
  readonly retryAfterMs?: number;
  readonly revision: number;
}

export interface PersistedSyncRoomState {
  readonly log: readonly WireEnvelopeV4[];
  readonly revision: number;
  readonly value: DocumentValue;
}

export type SyncAdmitHook = (
  ctx: SyncAdmitContext
) => Promise<SyncAdmitDecision> | SyncAdmitDecision;

export interface SyncServerRoomOptions {
  readonly admit?: SyncAdmitHook;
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
