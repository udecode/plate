import type { SyncGrant } from '../../core/authored-runtime';
import { canonicalJsonString } from '../../core/canonical-digest';
import type { SensitivityLattice } from '../../core/sensitivity';
import {
  type CapabilityRevocation,
  type CapabilityToken,
  syncGrantScopeFromCapability,
  type VerifiedCapability,
  verifyCapability,
} from '../wire/capability';
import { verifyCapabilityInvocation } from '../wire/capability-invocation';
import type { DidKey, SigningInput } from '../wire/did-key';
import {
  createHashChain,
  type HashChainBuilder,
  type HashChainDigest,
} from '../wire/hash-chain';
import { sha256HexSync } from '../wire/sha256';
import type { SyncRequest, SyncSettledEvent } from './server';
import type { SyncStorage } from './storage';

const SYNC_AUDIT_CHAIN_DOMAIN = 'sync-audit';

/** Options for `createCapabilityAuthorizer`. */
export type CreateCapabilityAuthorizerOptions = Readonly<{
  /** Optional clock override (ms, defaults to `Date.now()`). */
  now?: () => number;
  /** Optional actor identity resolver (defaults to `verified.audience` `did:key`). */
  resolveActor?: (
    verified: VerifiedCapability,
    context: Readonly<{ room: string }>
  ) => string;
  /** Maps a sync room name to the resource identifier verified against `CapabilityScope.resource` (defaults to `room`). */
  resourceForRoom?: (room: string) => string;
  /** Static collection or live getter returning signed convergent `CapabilityRevocation` records. */
  revocations?:
    | (() =>
        | Iterable<CapabilityRevocation>
        | Promise<Iterable<CapabilityRevocation>>)
    | Iterable<CapabilityRevocation>;
  /** Optional invocation nonce replay guard returning `true` when already seen. */
  seenNonce?: (
    nonce: string,
    context: Readonly<{ audience: DidKey; expiresAt: number; room: string }>
  ) => Promise<boolean> | boolean;
  /** Optional sensitivity lattice for verifying capability `clearance` attenuation. */
  sensitivityLattice?: SensitivityLattice;
  /** Trusted root authority `did:key`s permitted to originate capability chains. */
  trustRoots: Iterable<DidKey>;
}>;

/** Return value of `createCapabilityAuthorizer`, wired directly to `createSyncServer`. */
export type CapabilityAuthorizer = Readonly<{
  authorize: (request: SyncRequest) => Promise<SyncGrant | null>;
  /** Returns the verified `CapabilityToken` cached for `cid`, if previously authorized. */
  getToken: (cid: string) => CapabilityToken | undefined;
  isGrantRevoked: (
    grant: SyncGrant,
    context: Readonly<{ room: string }>
  ) => Promise<boolean>;
}>;

const readRevocations = async (
  source: CreateCapabilityAuthorizerOptions['revocations']
): Promise<readonly CapabilityRevocation[]> => {
  if (!source) return [];
  const raw = typeof source === 'function' ? await source() : source;

  return [...raw];
};

/**
 * Creates a zero-trust capability authorizer for `createSyncServer`.
 *
 * - Requires an audience-signed `pcapi1.*` invocation (`createCapabilityInvocation`),
 *   proving live possession of `capability.audience`'s Ed25519 private key and
 *   refusing bare `pcap1.*` bearer tokens.
 * - Compiles the verified capability's structural scope (`roots`, `blocks`,
 *   `recordFields`, `lens`) onto `SyncGrant.scope` for automatic monotonic `#4`/`#13`
 *   `EditorLens` enforcement.
 * - Isolates arbitrary token `meta` from `SyncGrant.meta`, surfacing only verified
 *   `{ audience, capabilityCid, issuer }`.
 * - Supplies `isGrantRevoked` to tear down live sessions immediately when any hop
 *   in the capability chain is revoked.
 */
export const createCapabilityAuthorizer = (
  options: CreateCapabilityAuthorizerOptions
): CapabilityAuthorizer => {
  const trustRoots = [...options.trustRoots];
  const resourceForRoom = options.resourceForRoom ?? ((room: string) => room);
  const activeTokensByCid = new Map<string, CapabilityToken>();

  const authorize = async (request: SyncRequest): Promise<SyncGrant | null> => {
    const revocations = await readRevocations(options.revocations);
    const now = options.now?.() ?? Date.now();
    const resource = resourceForRoom(request.room);
    const res = await verifyCapabilityInvocation(request.token, {
      now,
      resource,
      revocations,
      room: request.room,
      seenNonce: options.seenNonce,
      ...(options.sensitivityLattice
        ? { sensitivityLattice: options.sensitivityLattice }
        : {}),
      trustRoots,
    });

    if (!res.ok) return null;

    const { invocation, verified } = res;
    const actor = options.resolveActor
      ? options.resolveActor(verified, { room: request.room })
      : verified.audience;
    const scope = syncGrantScopeFromCapability(verified.scope);
    const effectiveExpiresAt =
      verified.effectiveExpiresAt !== undefined
        ? Math.min(verified.effectiveExpiresAt, invocation.expiresAt)
        : invocation.expiresAt;
    const meta = Object.freeze({
      audience: verified.audience,
      capabilityCid: verified.cid,
      issuer: verified.rootIssuer,
    });

    activeTokensByCid.set(verified.cid, invocation.capability);

    if (verified.scope.access === 'read') {
      return Object.freeze({
        access: 'read' as const,
        actor,
        decide: false as const,
        expiresAt: effectiveExpiresAt,
        meta,
        ...(scope ? { scope } : {}),
      });
    }

    return Object.freeze({
      access: verified.scope.access,
      actor,
      decide: verified.scope.decide === true,
      ...(verified.scope.delegatedActors !== undefined
        ? { delegatedActors: verified.scope.delegatedActors }
        : {}),
      expiresAt: effectiveExpiresAt,
      meta,
      ...(scope ? { scope } : {}),
    });
  };

  const isGrantRevoked = async (
    grant: SyncGrant,
    context: Readonly<{ room: string }>
  ): Promise<boolean> => {
    const cid =
      grant.meta && typeof grant.meta.capabilityCid === 'string'
        ? grant.meta.capabilityCid
        : undefined;

    if (!cid) return false;
    const token = activeTokensByCid.get(cid);

    if (!token) return false;
    const revocations = await readRevocations(options.revocations);

    if (revocations.length === 0) return false;

    const res = await verifyCapability(token, {
      checkExpiration: false,
      resource: resourceForRoom(context.room),
      revocations,
      ...(options.sensitivityLattice
        ? { sensitivityLattice: options.sensitivityLattice }
        : {}),
      trustRoots,
    });

    if (
      (!res.ok && res.code === 'revoked') ||
      (res.ok && res.verified.revocationCutoffs.length > 0)
    ) {
      activeTokensByCid.delete(cid);

      return true;
    }

    return false;
  };

  const getToken = (cid: string): CapabilityToken | undefined =>
    activeTokensByCid.get(cid);

  return Object.freeze({ authorize, getToken, isGrantRevoked });
};

/** Canonical settlement record stored in each link of a per-room sync audit chain. */
export type SyncAuditSettlement = Readonly<{
  actor: string;
  at: number;
  capabilityCid?: string;
  changeHash?: string;
  epoch: string;
  origin?: string;
  principal: string;
  room: string;
  seq: number;
  status: 'accepted' | 'satisfied';
  version: number;
  writer: string;
}>;

/** Options for `createSyncAuditChain`. */
export type CreateSyncAuditChainOptions = Readonly<{
  /** When `true`, also appends idempotent `'satisfied'` no-op settlements (defaults to `false`). */
  includeSatisfied?: boolean;
  /** Optional per-link Ed25519 signer. */
  linkSigner?: SigningInput;
}>;

/** Per-room serialized `HashChainDigest` recorder over observed `SyncServer.onSettled` events or durable `SyncStorage`. */
export type SyncAuditChainRecorder = Readonly<{
  /** Builds a fresh audit chain directly from durable `SyncStorage` entries for one room. */
  fromStorage: (
    storage: SyncStorage,
    room: string,
    options?: Readonly<{ signer?: SigningInput }>
  ) => Promise<HashChainDigest<SyncAuditSettlement> | null>;
  /** `SyncServerOptions.onSettled` observer recording each room into its own isolated chain. */
  onSettled: (event: SyncSettledEvent) => Promise<void>;
  /** Seals one room's observed audit chain with an Ed25519 `HashChainSeal`. */
  sealRoom: (
    room: string,
    signer: SigningInput
  ) => Promise<HashChainDigest<SyncAuditSettlement>>;
  /** Returns the current observed `HashChainDigest` snapshot for one room (or `null` if unseen). */
  snapshotRoom: (room: string) => HashChainDigest<SyncAuditSettlement> | null;
}>;

/**
 * Creates a per-room serialized audit hash-chain recorder for `SyncServer`.
 *
 * Note: `onSettled` records an integrity chain over observed live settlements
 * (partitioned per room with contiguous `version` tracking). For crash-resilient
 * complete room exports, use `recorder.fromStorage(storage, room)`.
 */
export const createSyncAuditChain = (
  options: CreateSyncAuditChainOptions = {}
): SyncAuditChainRecorder => {
  const includeSatisfied = options.includeSatisfied === true;
  const chainsByRoom = new Map<string, HashChainBuilder<SyncAuditSettlement>>();

  const getOrCreateChain = (
    room: string
  ): HashChainBuilder<SyncAuditSettlement> => {
    let builder = chainsByRoom.get(room);

    if (!builder) {
      builder = createHashChain<SyncAuditSettlement>({
        domain: SYNC_AUDIT_CHAIN_DOMAIN,
        subjectId: room,
      });
      chainsByRoom.set(room, builder);
    }

    return builder;
  };

  return Object.freeze({
    fromStorage: async (storage, room, storageOptions) => {
      const snap = await storage.readSnapshot(room);

      if (!snap) return null;
      const builder = createHashChain<SyncAuditSettlement>({
        domain: SYNC_AUDIT_CHAIN_DOMAIN,
        subjectId: room,
      });

      const writerActors = new Map<string, string>();

      for (const entry of snap.entries) {
        const capCid =
          entry.entryMeta && typeof entry.entryMeta.capabilityCid === 'string'
            ? entry.entryMeta.capabilityCid
            : undefined;
        let resolvedActor = writerActors.get(entry.writer);

        if (resolvedActor === undefined) {
          const mark = await storage.mark(room, entry.writer);

          resolvedActor = mark?.actor ?? entry.principal ?? entry.writer;
          writerActors.set(entry.writer, resolvedActor);
        }
        const payload: SyncAuditSettlement = Object.freeze({
          actor: resolvedActor,
          at: entry.at,
          ...(capCid !== undefined ? { capabilityCid: capCid } : {}),
          changeHash: sha256HexSync(canonicalJsonString(entry.change)),
          epoch: snap.room.epoch,
          ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
          principal: entry.principal ?? resolvedActor,
          room,
          seq: entry.seq,
          status: 'accepted' as const,
          version: entry.version,
          writer: entry.writer,
        });

        await builder.append(payload, { signer: options.linkSigner });
      }

      return storageOptions?.signer
        ? builder.seal(storageOptions.signer)
        : builder.snapshot();
    },
    onSettled: async (event) => {
      if (!includeSatisfied && event.status !== 'accepted') return;
      const capCid =
        event.entryMeta && typeof event.entryMeta.capabilityCid === 'string'
          ? event.entryMeta.capabilityCid
          : undefined;
      const payload: SyncAuditSettlement = Object.freeze({
        actor: event.actor,
        at: event.at,
        ...(capCid !== undefined ? { capabilityCid: capCid } : {}),
        ...(event.change !== undefined
          ? { changeHash: sha256HexSync(canonicalJsonString(event.change)) }
          : {}),
        epoch: event.epoch,
        ...(event.origin !== undefined ? { origin: event.origin } : {}),
        principal: event.principal,
        room: event.room,
        seq: event.seq,
        status: event.status,
        version: event.version,
        writer: event.writer,
      });

      await getOrCreateChain(event.room).append(payload, {
        signer: options.linkSigner,
      });
    },
    sealRoom: (room, signer) => getOrCreateChain(room).seal(signer),
    snapshotRoom: (room) => chainsByRoom.get(room)?.snapshot() ?? null,
  });
};
