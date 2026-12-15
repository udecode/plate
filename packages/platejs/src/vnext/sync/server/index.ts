import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  type EditorLensPort,
  type Step,
} from '../../core';
import { transformStepLists } from '../ot';
import {
  isEncryptedEnvelope,
  validateWireSteps,
  type WireEnvelopeV4,
} from '../wire';

/** Access level granted to a sync peer. */
export type SyncAccess = 'edit' | 'read' | 'suggest';

/** Authenticated grant binding an actor, access level, expiry, and metadata. */
export interface SyncGrant {
  readonly access: SyncAccess;
  readonly actor: string;
  readonly decide?: boolean;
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
  readonly after?: DocumentValue;
  readonly before: DocumentValue;
  readonly envelope: WireEnvelopeV4;
  readonly grant?: SyncGrant;
  readonly lens?: EditorLensPort | null;
  readonly revision: number;
  readonly room?: string;
  readonly steps: readonly Step[];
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
  readonly grant?: SyncGrant;
  readonly lens?: EditorLensPort | null;
  readonly now?: number;
  readonly room?: string;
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

export interface SyncServerRoomOptions {
  readonly admit?: (ctx: SyncAdmitContext) => SyncAdmitDecision;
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

const DEFAULT_MAX_LOG_SIZE = 10_000;

/**
 * Authoritative room state machine enforcing monotonic revisions, actor/clientSeq
 * deduplication, compacted-log floor, explicit field allowlist, explicit plaintext
 * vs E2EE mode, and log-derived pipelined OT rebase across crash/hibernation restarts.
 */
export class SyncServerRoom {
  private readonly admitHook?: (ctx: SyncAdmitContext) => SyncAdmitDecision;
  private encryptedMode: boolean | null;
  private readonly lensResolver?: (
    grant: SyncGrant,
    ctx: SyncLensContext
  ) => EditorLensPort | null;
  private readonly log: WireEnvelopeV4[] = [];
  private readonly maxLogSize: number;
  private minLogRevision: number;
  private revision: number;
  private readonly roomName?: string;
  private readonly seenByActor = new Map<string, Map<number, WireEnvelopeV4>>();
  private value: DocumentValue;

  constructor(initialValue: DocumentValue, options?: SyncServerRoomOptions) {
    this.value = cloneValue(initialValue);
    this.admitHook = options?.admit;
    this.lensResolver = options?.lens;
    this.roomName = options?.room;
    this.revision = options?.initialRevision ?? 0;
    this.maxLogSize = Math.max(1, options?.maxLogSize ?? DEFAULT_MAX_LOG_SIZE);
    this.minLogRevision = this.revision + 1;
    this.encryptedMode =
      options?.mode === 'e2ee'
        ? true
        : options?.mode === 'plaintext'
          ? false
          : null;

    if (options?.initialLog) {
      for (const env of options.initialLog) {
        const cloned = cloneValue(env);
        const envRev = cloned.revision ?? 0;
        const encrypted = isEncryptedEnvelope(cloned);
        if (this.encryptedMode === null) this.encryptedMode = encrypted;
        if (envRev > 0 && envRev < this.minLogRevision) {
          this.minLogRevision = envRev;
        }
        this.recordCommitted(cloned);
        if (envRev > this.revision) {
          if (!encrypted && cloned.steps.length > 0) {
            this.value = applyStepsToValue(this.value, cloned.steps);
          }
          this.revision = envRev;
        }
      }
    }
  }

  private recordCommitted(committed: WireEnvelopeV4): void {
    this.log.push(committed);
    let actorMap = this.seenByActor.get(committed.actorId);
    if (!actorMap) {
      actorMap = new Map<number, WireEnvelopeV4>();
      this.seenByActor.set(committed.actorId, actorMap);
    }
    actorMap.set(committed.clientSeq, committed);

    while (this.log.length > this.maxLogSize) {
      const evicted = this.log.shift();
      if (evicted) {
        const map = this.seenByActor.get(evicted.actorId);
        if (map && map.size > 1) map.delete(evicted.clientSeq);
      }
    }
    if (this.log.length > 0) {
      const firstRev = this.log[0].revision ?? 1;
      if (firstRev > this.minLogRevision) this.minLogRevision = firstRev;
    }
  }

  private rebasePipelinedPlaintext(
    envelope: WireEnvelopeV4,
    incomingSteps: readonly Step[]
  ): readonly Step[] {
    const baseRev = envelope.baseRevision;
    const intervening = this.log.filter((e) => (e.revision ?? 0) > baseRev);
    if (intervening.length === 0) return incomingSteps;

    let minOrigBase = baseRev;
    for (const entry of intervening) {
      if (
        entry.actorId === envelope.actorId &&
        entry.clientSeq < envelope.clientSeq
      ) {
        const origBase = entry.clientBaseRevision ?? baseRev;
        if (origBase < minOrigBase) minOrigBase = origBase;
      }
    }

    // Reconstruct the sender's pendingOutbound state at `baseRev` by replaying
    // server history across (minOrigBase, baseRev] in exact revision order,
    // threading each foreign op sequentially through all active own entries
    // authored before that revision.
    const activeOwn: Array<{
      readonly clientSeq: number;
      readonly origBase: number;
      readonly revision: number;
      steps: readonly Step[];
    }> = [];

    for (const entry of this.log) {
      const rev = entry.revision ?? 0;
      if (
        entry.actorId === envelope.actorId &&
        entry.clientSeq < envelope.clientSeq &&
        rev > minOrigBase
      ) {
        activeOwn.push({
          clientSeq: entry.clientSeq,
          origBase: entry.clientBaseRevision ?? baseRev,
          revision: rev,
          steps: entry.originalSteps ?? entry.steps,
        });
      }
    }
    activeOwn.sort((a, b) => a.clientSeq - b.clientSeq);

    if (minOrigBase < baseRev && activeOwn.length > 0) {
      for (const prev of this.log) {
        const pr = prev.revision ?? 0;
        if (pr <= minOrigBase || pr > baseRev) continue;
        if (prev.actorId === envelope.actorId) {
          const ackIdx = activeOwn.findIndex(
            (o) => o.clientSeq === prev.clientSeq
          );
          if (ackIdx !== -1) activeOwn.splice(ackIdx, 1);
          continue;
        }
        let remoteDelta: readonly Step[] = prev.steps;
        for (const own of activeOwn) {
          if (own.origBase >= pr) continue;
          const pair = transformStepLists(own.steps, remoteDelta, false);
          own.steps = pair.aPrime;
          remoteDelta = pair.bPrime;
        }
      }
    }

    // Keep only own ops still pending at `baseRev` (committed after `baseRev`).
    const ownQueue = activeOwn.filter((o) => o.revision > baseRev);

    let curSteps = incomingSteps;
    for (const entry of intervening) {
      if (
        entry.actorId === envelope.actorId &&
        entry.clientSeq < envelope.clientSeq
      ) {
        const idx = ownQueue.findIndex((o) => o.clientSeq === entry.clientSeq);
        if (idx !== -1) ownQueue.splice(idx, 1);
        continue;
      }
      let remoteDelta: readonly Step[] = entry.steps;
      for (const own of ownQueue) {
        const pair = transformStepLists(own.steps, remoteDelta, false);
        own.steps = pair.aPrime;
        remoteDelta = pair.bPrime;
      }
      if (remoteDelta.length > 0) {
        curSteps = transformStepLists(curSteps, remoteDelta, false).aPrime;
      }
    }
    return curSteps;
  }

  getPersistedState(): PersistedSyncRoomState {
    return {
      log: cloneValue(this.log),
      revision: this.revision,
      value: cloneValue(this.value),
    };
  }

  getRevision(): number {
    return this.revision;
  }

  private resolveLens(options?: SyncAdmitCallOptions): EditorLensPort | null {
    if (options?.lens !== undefined) return options.lens;
    if (options?.grant && this.lensResolver) {
      return this.lensResolver(options.grant, {
        room: options.room ?? this.roomName,
      });
    }
    return null;
  }

  getSnapshot(options?: SyncAdmitCallOptions): {
    readonly revision: number;
    readonly value: DocumentValue;
  } {
    const cloned = cloneValue(this.value);
    const lens = this.resolveLens(options);
    return {
      revision: this.revision,
      value: lens ? lens.projectValue(cloned) : cloned,
    };
  }

  getEnvelopesSince(sinceRevision: number): readonly WireEnvelopeV4[] {
    if (!Number.isSafeInteger(sinceRevision)) return [];
    return cloneValue(
      this.log.filter((e) => (e.revision ?? 0) > sinceRevision)
    );
  }

  admit(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): ServerAdmissionResult {
    if (!envelope || typeof envelope !== 'object') {
      return {
        accepted: false,
        reason: 'invalid-envelope',
        revision: this.revision,
      };
    }
    if (envelope.version !== 4) {
      return {
        accepted: false,
        reason: 'unsupported-wire-version',
        revision: this.revision,
      };
    }
    if (typeof envelope.actorId !== 'string' || envelope.actorId.length === 0) {
      return {
        accepted: false,
        reason: 'invalid-actor-id',
        revision: this.revision,
      };
    }
    if (
      typeof envelope.clientSeq !== 'number' ||
      !Number.isSafeInteger(envelope.clientSeq) ||
      envelope.clientSeq <= 0
    ) {
      return {
        accepted: false,
        reason: 'invalid-client-seq',
        revision: this.revision,
      };
    }
    if (
      typeof envelope.baseRevision !== 'number' ||
      !Number.isSafeInteger(envelope.baseRevision) ||
      envelope.baseRevision < 0 ||
      envelope.baseRevision > this.revision
    ) {
      return {
        accepted: false,
        reason: 'invalid-base-revision',
        revision: this.revision,
      };
    }

    const grant = options?.grant;
    const resolvedRoom = options?.room ?? grant?.room ?? this.roomName;
    if (grant?.expiresAt !== undefined) {
      const now = options?.now ?? Date.now();
      if (!Number.isFinite(grant.expiresAt) || now >= grant.expiresAt) {
        return {
          accepted: false,
          reason: 'grant-expired',
          revision: this.revision,
        };
      }
    }

    const lens = this.resolveLens(options);

    const hasEncProp =
      Object.hasOwn(envelope, 'encryptedPayload') &&
      envelope.encryptedPayload !== undefined;
    if (
      hasEncProp &&
      (typeof envelope.encryptedPayload !== 'string' ||
        envelope.encryptedPayload.length === 0)
    ) {
      return {
        accepted: false,
        reason: 'invalid-encrypted-payload',
        revision: this.revision,
      };
    }

    const existing = this.seenByActor
      .get(envelope.actorId)
      ?.get(envelope.clientSeq);
    if (existing) {
      return {
        accepted: true,
        committed: cloneValue(existing),
        revision: existing.revision ?? this.revision,
      };
    }

    const encrypted = hasEncProp;
    if (this.encryptedMode === null) {
      this.encryptedMode = encrypted;
    } else if (this.encryptedMode !== encrypted) {
      return {
        accepted: false,
        reason: this.encryptedMode
          ? 'plaintext-rejected-in-e2ee-room'
          : 'e2ee-rejected-in-plaintext-room',
        revision: this.revision,
      };
    }

    if (encrypted) {
      if (this.admitHook) {
        const decision = this.admitHook({
          before: this.value,
          envelope,
          grant,
          lens,
          revision: this.revision,
          room: resolvedRoom,
          steps: [],
        });
        if (!decision.allow) {
          return {
            accepted: false,
            ...(decision.code ? { code: decision.code } : {}),
            reason: decision.reason,
            ...(decision.retryAfterMs !== undefined
              ? { retryAfterMs: decision.retryAfterMs }
              : {}),
            revision: this.revision,
          };
        }
      } else if (grant?.access === 'read') {
        return {
          accepted: false,
          reason: 'read-only-grant',
          revision: this.revision,
        };
      }
      if (lens?.readOnly) {
        return {
          accepted: false,
          reason: `lens-read-only:${lens.name}`,
          revision: this.revision,
        };
      }
      if (envelope.baseRevision !== this.revision) {
        return {
          accepted: false,
          reason: 'e2ee-cas-conflict',
          revision: this.revision,
        };
      }
      const nextRev = this.revision + 1;
      const committed: WireEnvelopeV4 = {
        actorId: envelope.actorId,
        baseRevision: envelope.baseRevision,
        clientSeq: envelope.clientSeq,
        encryptedPayload: envelope.encryptedPayload,
        revision: nextRev,
        steps: [],
        timestamp: envelope.timestamp,
        version: 4,
      };
      this.revision = nextRev;
      this.recordCommitted(committed);
      return {
        accepted: true,
        committed: cloneValue(committed),
        revision: nextRev,
      };
    }

    // Enforce compacted-log floor so stale envelopes never apply un-rebased onto a compacted room.
    if (envelope.baseRevision < this.revision) {
      const logFloor =
        this.log.length > 0 ? this.minLogRevision - 1 : this.revision;
      if (envelope.baseRevision < logFloor) {
        return {
          accepted: false,
          reason: 'base-revision-compacted',
          revision: this.revision,
        };
      }
    }

    let validatedSteps: readonly Step[];
    try {
      validatedSteps = cloneValue(validateWireSteps(envelope.steps));
    } catch (error) {
      return {
        accepted: false,
        reason: error instanceof Error ? error.message : 'invalid-wire-steps',
        revision: this.revision,
      };
    }

    const rebasedSteps = this.rebasePipelinedPlaintext(
      envelope,
      validatedSteps
    );

    let nextValue: DocumentValue;
    try {
      nextValue = applyStepsToValue(this.value, rebasedSteps);
    } catch (error) {
      return {
        accepted: false,
        reason: error instanceof Error ? error.message : 'apply-failed',
        revision: this.revision,
      };
    }

    if (this.admitHook) {
      const decision = this.admitHook({
        after: nextValue,
        before: this.value,
        envelope,
        grant,
        lens,
        revision: this.revision,
        room: resolvedRoom,
        steps: rebasedSteps,
      });
      if (!decision.allow) {
        return {
          accepted: false,
          ...(decision.code ? { code: decision.code } : {}),
          reason: decision.reason,
          ...(decision.retryAfterMs !== undefined
            ? { retryAfterMs: decision.retryAfterMs }
            : {}),
          revision: this.revision,
        };
      }
    } else if (grant?.access === 'read') {
      return {
        accepted: false,
        reason: 'read-only-grant',
        revision: this.revision,
      };
    }

    if (lens) {
      if (lens.readOnly) {
        return {
          accepted: false,
          reason: `lens-read-only:${lens.name}`,
          revision: this.revision,
        };
      }
      if (lens.definition?.allowWrite) {
        const writeCheck = lens.definition.allowWrite({
          after: nextValue,
          before: this.value,
          meta: {
            origin: 'sync:server',
            userId: grant?.actor ?? envelope.actorId,
          },
          selectionAfter: null,
          selectionBefore: null,
          steps: rebasedSteps,
        });
        if (!writeCheck.allow) {
          return {
            accepted: false,
            reason: writeCheck.reason,
            revision: this.revision,
          };
        }
      }
    }

    const nextRev = this.revision + 1;
    const committed: WireEnvelopeV4 = {
      actorId: envelope.actorId,
      baseRevision: this.revision,
      clientBaseRevision: envelope.baseRevision,
      clientSeq: envelope.clientSeq,
      originalSteps: validatedSteps,
      revision: nextRev,
      steps: cloneValue(rebasedSteps),
      timestamp: envelope.timestamp,
      version: 4,
    };

    this.value = nextValue;
    this.revision = nextRev;
    this.recordCommitted(committed);

    return {
      accepted: true,
      committed: cloneValue(committed),
      revision: nextRev,
    };
  }
}
