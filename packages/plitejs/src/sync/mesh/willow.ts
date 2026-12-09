import { verifyCapabilityInvocation } from '../wire/capability-invocation';
import {
  type DidKey,
  didKeyOf,
  encodeInjectiveFields,
  signEd25519Bytes,
  verifyEd25519ByDid,
} from '../wire/did-key';
import type { SpoliationConflict } from '../wire/ediscovery';
import { sha256HexSync } from '../wire/sha256';
import {
  createNegentropySession,
  createNegentropyStore,
  NEGENTROPY_MIN_FRAME_SIZE_LIMIT,
} from './negentropy';
import {
  createFramedMeshChannel,
  MESH_FRAME_LIMITS,
  type MeshTransport,
  MeshWireMsgType,
  PMESH_HEADER_BYTES,
} from './transport';
import {
  type AuthPayload,
  bytesToHex,
  computeMeshRbsrId,
  controlSortOrder,
  decodeChunkMessage,
  decodeJson,
  encodeChunkMessage,
  encodeJson,
  entryMapKey,
  expectMsg,
  type HelloPayload,
  isControlKind,
  isValidEntryMeta,
  type LengthyAuthorisedEntry,
  MESH_PROTOCOL_VERSION,
  type MeshRemotePeerContext,
  type MeshSource,
  MeshSyncError,
  type MeshSyncOptions,
  type MeshSyncStats,
  type PayloadRequestPayload,
  purgeAllStagedForDoc,
  purgeStagedEntry,
  randomChallengeNonce,
  readStagedPrefix,
  writeStagedPrefix,
} from './willow-wire';

const DEFAULT_MAX_CONTROL_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 100_000;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Runs one complete bidirectional Negentropy V1 RBSR + Willow `LengthyAuthorisedEntry`
 * metadata-before-payload sync session over `transport`.
 */
export const syncMeshPeer = async (
  source: MeshSource,
  transport: MeshTransport,
  options: MeshSyncOptions
): Promise<MeshSyncStats> => {
  const requireRemoteAuth =
    options.trustRoots !== undefined && options.trustRoots.length > 0;

  if (!requireRemoteAuth && options.allowUnauthenticated !== true) {
    throw new MeshSyncError(
      'auth-failed',
      'syncMeshPeer requires non-empty trustRoots or explicit allowUnauthenticated: true.'
    );
  }

  const maxControlBytes = options.maxControlBytes ?? DEFAULT_MAX_CONTROL_BYTES;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const channel = createFramedMeshChannel(transport, {
    maxLogicalMessageBytes: Math.max(maxControlBytes, maxEntryBytes) + 65_536,
    signal: options.signal,
  });

  let controlCommitted = 0;
  let dataCommitted = 0;
  let erasedSkipped = 0;
  let revokedSkipped = 0;
  let unauthorizedSkipped = 0;
  let partialResumedBytes = 0;
  let rbsrRounds = 0;
  let totalPayloadReceived = 0;
  const spoliationConflicts: SpoliationConflict[] = [];

  try {
    // Phase 0: Mutual Handshake & Challenge-Bound #30 Capability Auth
    const localChallenge = randomChallengeNonce();
    const localHello: HelloPayload = {
      challengeNonce: localChallenge,
      docId: source.docId,
      frameSizeLimit: transport.frameSizeLimit,
      peerId: source.peerId,
      requireAuth: requireRemoteAuth,
      version: MESH_PROTOCOL_VERSION,
    };

    const [, remoteHelloBytes] = await Promise.all([
      channel.send(MeshWireMsgType.Hello, encodeJson(localHello)),
      expectMsg(channel, MeshWireMsgType.Hello, timeoutMs),
    ]);
    const remoteHello = decodeJson<HelloPayload>(remoteHelloBytes);

    if (remoteHello.version !== MESH_PROTOCOL_VERSION) {
      throw new MeshSyncError(
        'protocol-error',
        `Unsupported mesh protocol version: ${String(remoteHello.version)}.`
      );
    }
    if (remoteHello.docId !== source.docId) {
      throw new MeshSyncError(
        'doc-mismatch',
        `Mesh docId mismatch: local "${source.docId}" vs remote "${remoteHello.docId}".`
      );
    }
    if (
      typeof remoteHello.frameSizeLimit !== 'number' ||
      !Number.isSafeInteger(remoteHello.frameSizeLimit) ||
      remoteHello.frameSizeLimit < MESH_FRAME_LIMITS.min
    ) {
      throw new MeshSyncError(
        'protocol-error',
        'Remote peer advertised invalid frameSizeLimit.'
      );
    }
    const negotiatedFrameSizeLimit = Math.min(
      transport.frameSizeLimit,
      remoteHello.frameSizeLimit
    );

    channel.setNegotiatedLimit(negotiatedFrameSizeLimit);

    let localChallengeProof: string | undefined;
    let localSignerDid: DidKey | undefined;

    if (options.signer && options.capabilityInvocation) {
      localSignerDid = didKeyOf(options.signer);
      const proofBytes = encodeInjectiveFields([
        'pmesh-auth-v1',
        source.docId,
        source.peerId,
        remoteHello.peerId,
        remoteHello.challengeNonce,
        options.capabilityInvocation,
      ]);

      localChallengeProof = await signEd25519Bytes(options.signer, proofBytes);
    }

    const localAuth: AuthPayload = {
      ...(options.capabilityInvocation !== undefined
        ? { capabilityInvocation: options.capabilityInvocation }
        : {}),
      ...(localChallengeProof !== undefined
        ? { challengeProof: localChallengeProof }
        : {}),
      ...(localSignerDid !== undefined ? { signerDid: localSignerDid } : {}),
    };

    const [, remoteAuthBytes] = await Promise.all([
      channel.send(MeshWireMsgType.Auth, encodeJson(localAuth)),
      expectMsg(channel, MeshWireMsgType.Auth, timeoutMs),
    ]);
    const remoteAuth = decodeJson<AuthPayload>(remoteAuthBytes);

    let remotePeer: MeshRemotePeerContext = Object.freeze({
      authenticated: false,
      peerId: remoteHello.peerId,
    });

    if (requireRemoteAuth || remoteAuth.capabilityInvocation !== undefined) {
      if (!remoteAuth.capabilityInvocation) {
        throw new MeshSyncError(
          'auth-failed',
          'Remote peer omitted required #30 CapabilityInvocation.'
        );
      }
      if (!options.trustRoots || options.trustRoots.length === 0) {
        if (requireRemoteAuth) {
          throw new MeshSyncError('auth-failed', 'Missing trustRoots.');
        }
      } else {
        const revocations = options.revocations
          ? [...(await options.revocations())]
          : [];
        const verified = await verifyCapabilityInvocation(
          remoteAuth.capabilityInvocation,
          {
            resource: options.resource ?? source.docId,
            revocations,
            room: source.docId,
            ...(options.sensitivityLattice
              ? { sensitivityLattice: options.sensitivityLattice }
              : {}),
            trustRoots: options.trustRoots,
          }
        );

        if (!verified.ok) {
          throw new MeshSyncError(
            'auth-failed',
            `Remote capability invocation rejected (${verified.code}): ${verified.reason}`
          );
        }
        // Require challenge-bound Ed25519 proof to prevent invocation replay to a third peer.
        if (!remoteAuth.challengeProof) {
          throw new MeshSyncError(
            'auth-failed',
            'Remote peer omitted challenge-bound handshake proof.'
          );
        }
        const expectedProofInput = encodeInjectiveFields([
          'pmesh-auth-v1',
          source.docId,
          remoteHello.peerId,
          source.peerId,
          localChallenge,
          remoteAuth.capabilityInvocation,
        ]);
        const proofOk = await verifyEd25519ByDid(
          verified.verified.audience,
          remoteAuth.challengeProof,
          expectedProofInput
        );

        if (!proofOk) {
          throw new MeshSyncError(
            'auth-failed',
            'Remote handshake challenge signature failed verification.'
          );
        }
        remotePeer = Object.freeze({
          authenticated: true,
          capabilityCid: verified.verified.cid,
          ...(verified.verified.scope.clearance !== undefined
            ? { clearance: verified.verified.scope.clearance }
            : {}),
          didKey: verified.verified.audience,
          peerId: remoteHello.peerId,
          scope: verified.verified.scope,
        });
      }
    }

    // Helper: Run one RBSR + Metadata + Resumable Payload Phase
    const runPhase = async (
      phase: 'control' | 'data'
    ): Promise<Readonly<{ controlMutated: boolean }>> => {
      const rawLocalEntries = await source.listEntries(phase, remotePeer);
      const localEntries: LengthyAuthorisedEntry[] = [];
      const byRbsrHex = new Map<string, LengthyAuthorisedEntry>();
      const byKey = new Map<string, LengthyAuthorisedEntry>();

      for (const entry of rawLocalEntries) {
        // Advertise ONLY complete, verified entries in RBSR (prevents prefix poisoning).
        if (entry.available !== entry.payloadLength) continue;
        if (phase === 'control' && !isControlKind(entry.kind)) continue;
        if (phase === 'data' && isControlKind(entry.kind)) continue;
        const gate = await source.authorizeEntry(entry, 'outbound', remotePeer);

        if (!gate.allow) continue;
        const rbsrId = computeMeshRbsrId(entry);
        const hex = bytesToHex(rbsrId);

        if (byRbsrHex.has(hex)) continue;
        localEntries.push(entry);
        byRbsrHex.set(hex, entry);
        byKey.set(entryMapKey(entry), entry);
        if (localEntries.length > maxEntries) {
          throw new MeshSyncError(
            'limit-exceeded',
            `Local ${phase} entry count exceeds maxEntries (${maxEntries}).`
          );
        }
      }

      const store = createNegentropyStore(
        localEntries.map((entry) => ({
          id: computeMeshRbsrId(entry),
          timestamp: BigInt(entry.timestamp),
        }))
      );

      // Keep Negentropy frames bounded cleanly within our outer framing budget.
      const negFrameLimit = Math.max(
        NEGENTROPY_MIN_FRAME_SIZE_LIMIT,
        Math.min(negotiatedFrameSizeLimit - PMESH_HEADER_BYTES, 65_536)
      );
      const session = createNegentropySession(store, {
        frameSizeLimit:
          negotiatedFrameSizeLimit >=
          NEGENTROPY_MIN_FRAME_SIZE_LIMIT + PMESH_HEADER_BYTES
            ? negFrameLimit
            : NEGENTROPY_MIN_FRAME_SIZE_LIMIT,
      });
      const roundLimit =
        options.maxRbsrRounds ??
        Math.max(64, Math.ceil(Math.log2(localEntries.length + 2)) * 16);

      const initiatorHaveHex = new Set<string>();
      const initiatorNeedHex = new Set<string>();

      if (options.role === 'initiator') {
        let nextMsg: Uint8Array | null = session.initiate();
        let rounds = 0;

        while (nextMsg !== null) {
          rounds += 1;
          rbsrRounds += 1;
          if (rounds > roundLimit) {
            throw new MeshSyncError(
              'limit-exceeded',
              `Negentropy V1 RBSR exceeded maxRbsrRounds (${roundLimit}).`
            );
          }
          await channel.send(MeshWireMsgType.Rbsr, nextMsg);
          const reply = await expectMsg(
            channel,
            MeshWireMsgType.Rbsr,
            timeoutMs
          );
          const res = session.reconcile(reply);

          for (const id of res.haveIds) initiatorHaveHex.add(bytesToHex(id));
          for (const id of res.needIds) initiatorNeedHex.add(bytesToHex(id));
          nextMsg = res.nextMessage;
        }
        // Tell responder RBSR phase finished via empty Rbsr frame.
        await channel.send(MeshWireMsgType.Rbsr, new Uint8Array(0));
      } else {
        let rounds = 0;

        while (true) {
          const incoming = await expectMsg(
            channel,
            MeshWireMsgType.Rbsr,
            timeoutMs
          );

          if (incoming.byteLength === 0) break;
          rounds += 1;
          rbsrRounds += 1;
          if (rounds > roundLimit) {
            throw new MeshSyncError(
              'limit-exceeded',
              `Negentropy V1 RBSR exceeded maxRbsrRounds (${roundLimit}).`
            );
          }
          const res = session.reconcile(incoming);

          await channel.send(
            MeshWireMsgType.Rbsr,
            res.nextMessage ?? new Uint8Array(0)
          );
        }
      }

      // Exchange LengthyAuthorisedEntry metadata BEFORE any payload bytes move!
      let outboundMetaEntries: LengthyAuthorisedEntry[];
      let inboundMetaEntries: LengthyAuthorisedEntry[];

      if (options.role === 'initiator') {
        outboundMetaEntries = [];
        for (const hex of initiatorHaveHex) {
          const entry = byRbsrHex.get(hex);

          if (entry) outboundMetaEntries.push(entry);
        }
        // Send our metadata offers + the exact list of RBSR hex IDs we need from responder.
        await channel.send(
          MeshWireMsgType.Meta,
          encodeJson({
            needRbsrIds: [...initiatorNeedHex],
            offers: outboundMetaEntries,
          })
        );
        const remoteMetaRaw = await expectMsg(
          channel,
          MeshWireMsgType.Meta,
          timeoutMs
        );
        const parsed = decodeJson<{ offers?: unknown[] }>(remoteMetaRaw);

        inboundMetaEntries = [];
        if (Array.isArray(parsed.offers)) {
          if (parsed.offers.length > maxEntries) {
            throw new MeshSyncError(
              'limit-exceeded',
              'Remote metadata offer count exceeded maxEntries.'
            );
          }
          for (const item of parsed.offers) {
            if (!isValidEntryMeta(item)) {
              throw new MeshSyncError(
                'protocol-error',
                'Malformed LengthyAuthorisedEntry metadata from peer.'
              );
            }
            inboundMetaEntries.push(item);
          }
        }
      } else {
        const remoteMetaRaw = await expectMsg(
          channel,
          MeshWireMsgType.Meta,
          timeoutMs
        );
        const parsed = decodeJson<{
          needRbsrIds?: unknown[];
          offers?: unknown[];
        }>(remoteMetaRaw);

        inboundMetaEntries = [];
        if (Array.isArray(parsed.offers)) {
          if (parsed.offers.length > maxEntries) {
            throw new MeshSyncError(
              'limit-exceeded',
              'Remote metadata offer count exceeded maxEntries.'
            );
          }
          for (const item of parsed.offers) {
            if (!isValidEntryMeta(item)) {
              throw new MeshSyncError(
                'protocol-error',
                'Malformed LengthyAuthorisedEntry metadata from peer.'
              );
            }
            inboundMetaEntries.push(item);
          }
        }
        outboundMetaEntries = [];
        if (Array.isArray(parsed.needRbsrIds)) {
          for (const hex of parsed.needRbsrIds) {
            if (typeof hex !== 'string') continue;
            const entry = byRbsrHex.get(hex);

            if (entry) outboundMetaEntries.push(entry);
          }
        }
        await channel.send(
          MeshWireMsgType.Meta,
          encodeJson({ offers: outboundMetaEntries })
        );
      }

      // Gate every inbound offer BEFORE requesting a single payload byte!
      const policyGen = (await source.policyGeneration?.()) ?? 'default';
      const approvedToRequest: Array<
        Readonly<{ entry: LengthyAuthorisedEntry; offset: number }>
      > = [];
      let phasePlannedBytes = 0;

      for (const offered of inboundMetaEntries) {
        if (offered.docId !== source.docId) {
          unauthorizedSkipped += 1;
          continue;
        }
        if (phase === 'control' && !isControlKind(offered.kind)) {
          unauthorizedSkipped += 1;
          continue;
        }
        if (phase === 'data' && isControlKind(offered.kind)) {
          unauthorizedSkipped += 1;
          continue;
        }
        if (byKey.has(entryMapKey(offered))) {
          continue;
        }
        if (
          offered.payloadLength > maxEntryBytes ||
          (phase === 'control' &&
            phasePlannedBytes + offered.payloadLength > maxControlBytes) ||
          totalPayloadReceived + phasePlannedBytes + offered.payloadLength >
            maxPayloadBytes
        ) {
          unauthorizedSkipped += 1;
          continue;
        }

        const decision = await source.authorizeEntry(
          offered,
          'inbound',
          remotePeer
        );

        if (!decision.allow) {
          if (decision.reason === 'erased') {
            erasedSkipped += 1;
          } else if (decision.reason === 'revoked') {
            revokedSkipped += 1;
          } else {
            unauthorizedSkipped += 1;
          }
          continue;
        }

        const staged = await readStagedPrefix(
          options.staging,
          source.docId,
          remotePeer.peerId,
          policyGen,
          offered
        );
        const offset = Math.min(staged.byteLength, offered.available);

        if (offset > 0) {
          partialResumedBytes += offset;
        }
        phasePlannedBytes += offered.payloadLength - offset;
        approvedToRequest.push({ entry: offered, offset });
      }

      const outboundOfferByKey = new Map<string, LengthyAuthorisedEntry>();

      for (const entry of outboundMetaEntries) {
        outboundOfferByKey.set(entryMapKey(entry), entry);
      }

      // Deterministic half-duplex payload transfer per direction (prevents deadlock on tiny buffers):
      // 1. Initiator requests & receives its needed entries from Responder.
      // 2. Responder requests & receives its needed entries from Initiator.
      const receiveDirection = async (): Promise<
        Array<Readonly<{ entry: LengthyAuthorisedEntry; payload: Uint8Array }>>
      > => {
        const requests: PayloadRequestPayload[] = approvedToRequest.map(
          ({ entry, offset }) => ({
            entryId: entry.entryId,
            kind: entry.kind,
            offset,
            payloadDigest: entry.payloadDigest,
          })
        );

        await channel.send(
          MeshWireMsgType.PayloadReq,
          encodeJson({ requests })
        );

        const received: Array<
          Readonly<{ entry: LengthyAuthorisedEntry; payload: Uint8Array }>
        > = [];

        for (const { entry, offset: startOffset } of approvedToRequest) {
          const priorPrefix =
            startOffset > 0
              ? await readStagedPrefix(
                  options.staging,
                  source.docId,
                  remotePeer.peerId,
                  policyGen,
                  entry
                )
              : new Uint8Array(0);
          const buffer = new Uint8Array(entry.payloadLength);

          if (priorPrefix.byteLength > 0) {
            buffer.set(priorPrefix.subarray(0, startOffset), 0);
          }
          let cursor = startOffset;

          while (true) {
            const rawChunk = await expectMsg(
              channel,
              MeshWireMsgType.PayloadChunk,
              timeoutMs
            );
            const { data, header } = decodeChunkMessage(rawChunk);

            if (
              header.entryId !== entry.entryId ||
              header.kind !== entry.kind ||
              header.payloadDigest !== entry.payloadDigest ||
              header.offset !== cursor
            ) {
              throw new MeshSyncError(
                'protocol-error',
                `Out-of-order or mismatched payload chunk for ${entry.kind}:${entry.entryId}.`
              );
            }
            if (cursor + data.byteLength > entry.payloadLength) {
              throw new MeshSyncError(
                'limit-exceeded',
                `Payload chunk overflows declared payloadLength for ${entry.kind}:${entry.entryId}.`
              );
            }
            buffer.set(data, cursor);
            cursor += data.byteLength;
            totalPayloadReceived += data.byteLength;
            if (totalPayloadReceived > maxPayloadBytes) {
              throw new MeshSyncError(
                'limit-exceeded',
                `Session exceeded maxPayloadBytes (${maxPayloadBytes}).`
              );
            }
            if (options.staging && cursor < entry.payloadLength) {
              await writeStagedPrefix(
                options.staging,
                source.docId,
                remotePeer.peerId,
                policyGen,
                entry,
                buffer.subarray(0, cursor)
              );
            }
            if (header.done) break;
          }

          if (cursor !== entry.payloadLength) {
            throw new MeshSyncError(
              'protocol-error',
              `Truncated payload for ${entry.kind}:${entry.entryId} (${cursor}/${entry.payloadLength} bytes).`
            );
          }

          const actualDigest = sha256HexSync(buffer);

          if (actualDigest !== entry.payloadDigest) {
            // Immediately purge poisoned staging prefix so reconnect restarts cleanly at offset 0.
            await purgeStagedEntry(
              options.staging,
              source.docId,
              remotePeer.peerId,
              policyGen,
              entry
            );
            throw new MeshSyncError(
              'payload-digest-mismatch',
              `SHA-256 digest mismatch for ${entry.kind}:${entry.entryId}.`
            );
          }

          await purgeStagedEntry(
            options.staging,
            source.docId,
            remotePeer.peerId,
            policyGen,
            entry
          );
          received.push({ entry, payload: buffer });
        }

        return received;
      };

      const sendDirection = async (): Promise<void> => {
        const reqBytes = await expectMsg(
          channel,
          MeshWireMsgType.PayloadReq,
          timeoutMs
        );
        const parsed = decodeJson<{ requests?: PayloadRequestPayload[] }>(
          reqBytes
        );
        const reqs = Array.isArray(parsed.requests) ? parsed.requests : [];
        // Keep each chunk payload comfortably below frame budget so PMESH1 framing never splits unnecessarily.
        const maxSliceBytes = Math.max(
          32,
          Math.min(negotiatedFrameSizeLimit - PMESH_HEADER_BYTES - 160, 65_536)
        );

        for (const req of reqs) {
          const entry = outboundOfferByKey.get(entryMapKey(req));

          if (!entry) {
            throw new MeshSyncError(
              'protocol-error',
              `Peer requested unoffered entry ${req.kind}:${req.entryId}.`
            );
          }
          // Re-check outbound policy before reading bytes.
          const gate = await source.authorizeEntry(
            entry,
            'outbound',
            remotePeer
          );

          if (!gate.allow) {
            throw new MeshSyncError(
              'auth-failed',
              `Outbound authorization revoked before streaming ${entry.kind}:${entry.entryId}.`
            );
          }
          if (
            !Number.isSafeInteger(req.offset) ||
            req.offset < 0 ||
            req.offset > entry.payloadLength
          ) {
            throw new MeshSyncError(
              'protocol-error',
              `Invalid payload offset ${String(req.offset)} for ${entry.kind}:${entry.entryId}.`
            );
          }

          let cursor = req.offset;

          if (cursor === entry.payloadLength) {
            await channel.send(
              MeshWireMsgType.PayloadChunk,
              encodeChunkMessage(
                {
                  done: true,
                  entryId: entry.entryId,
                  kind: entry.kind,
                  offset: cursor,
                  payloadDigest: entry.payloadDigest,
                },
                new Uint8Array(0)
              )
            );
            continue;
          }

          while (cursor < entry.payloadLength) {
            const want = Math.min(maxSliceBytes, entry.payloadLength - cursor);
            const slice = await source.readPayloadSlice(entry, cursor, want);

            if (!slice || slice.byteLength === 0) {
              throw new MeshSyncError(
                'protocol-error',
                `Source could not read payload slice for ${entry.kind}:${entry.entryId} at offset ${cursor}.`
              );
            }
            const nextCursor = cursor + slice.byteLength;
            const done = nextCursor >= entry.payloadLength;

            await channel.send(
              MeshWireMsgType.PayloadChunk,
              encodeChunkMessage(
                {
                  done,
                  entryId: entry.entryId,
                  kind: entry.kind,
                  offset: cursor,
                  payloadDigest: entry.payloadDigest,
                },
                slice
              )
            );
            cursor = nextCursor;
          }
        }
      };

      let receivedItems: Array<
        Readonly<{ entry: LengthyAuthorisedEntry; payload: Uint8Array }>
      >;

      if (options.role === 'initiator') {
        receivedItems = await receiveDirection();
        await sendDirection();
      } else {
        await sendDirection();
        receivedItems = await receiveDirection();
      }

      let controlMutated = false;

      if (phase === 'control') {
        // Apply control records in strict deterministic dependency order:
        // legal-hold (by holdId, sequence, kind) -> capability -> revocation -> key-epoch -> dek-slot -> erasure.
        receivedItems.sort(controlSortOrder);
        for (const item of receivedItems) {
          const outcome = await source.commitEntry(item.entry, item.payload);

          if (outcome.status === 'committed') {
            controlCommitted += 1;
            if (
              item.entry.kind === 'erasure' ||
              item.entry.kind === 'revocation'
            ) {
              controlMutated = true;
            }
          } else if (outcome.status === 'spoliation-conflict') {
            spoliationConflicts.push(outcome.conflict);
          }
        }
        if (controlMutated) {
          await purgeAllStagedForDoc(options.staging, source.docId);
        }
      } else {
        // Apply data entries in deterministic (timestamp, entryId) order so causal deps settle cleanly.
        receivedItems.sort((a, b) =>
          a.entry.timestamp !== b.entry.timestamp
            ? a.entry.timestamp - b.entry.timestamp
            : a.entry.entryId.localeCompare(b.entry.entryId)
        );
        for (const item of receivedItems) {
          const outcome = await source.commitEntry(item.entry, item.payload);

          if (outcome.status === 'committed') {
            dataCommitted += 1;
          } else if (outcome.status === 'spoliation-conflict') {
            spoliationConflicts.push(outcome.conflict);
          }
        }
      }

      return { controlMutated };
    };

    // Phase 1: Control Set RBSR & Ordered Apply
    await runPhase('control');

    // Synchronize barrier between Phase 1 and Phase 2 so both peers filter Phase 2
    // against all newly applied holds, revocations, epochs, and erasure tombstones.
    await Promise.all([
      channel.send(MeshWireMsgType.ControlApplyDone, new Uint8Array(0)),
      expectMsg(channel, MeshWireMsgType.ControlApplyDone, timeoutMs),
    ]);

    // Phase 2 + 3: Data Metadata RBSR, Gating & Resumable Payload Streaming
    await runPhase('data');

    // Clean bidirectional completion barrier.
    await Promise.all([
      channel.send(MeshWireMsgType.Done, new Uint8Array(0)),
      expectMsg(channel, MeshWireMsgType.Done, timeoutMs),
    ]);

    const cStats = channel.stats();

    return Object.freeze({
      bytesReceived: cStats.bytesReceived,
      bytesSent: cStats.bytesSent,
      controlCommitted,
      dataCommitted,
      erasedSkipped,
      framesReceived: cStats.framesReceived,
      framesSent: cStats.framesSent,
      negotiatedFrameSizeLimit,
      partialResumedBytes,
      rbsrRounds,
      revokedSkipped,
      spoliationConflicts: Object.freeze(spoliationConflicts),
      unauthorizedSkipped,
    });
  } catch (error) {
    try {
      const msg = error instanceof Error ? error.message : String(error);

      await channel.send(MeshWireMsgType.Error, encodeJson({ message: msg }));
    } catch {
      // Ignore send errors on already-closed transports.
    }
    throw error;
  } finally {
    channel.close('session-ended');
  }
};
