'use client';

import { cn } from 'cn';
import {
  ArchiveIcon,
  BanIcon,
  CheckIcon,
  DownloadIcon,
  Loader2Icon,
  LockIcon,
  RefreshCwIcon,
  ScanIcon,
  ShieldCheckIcon,
  UsersIcon,
} from 'lucide-react';
import { type Descendant, NodeApi } from 'platejs';
import {
  createEscrowKeyBundle,
  createPairingCommitment,
  createPairingOffer,
  createPairingReveal,
  deriveEphemeralSharedSecret,
  derivePairingSas,
  deriveRecoveryWrappingKeyPair,
  type E2eePublicDeviceDescriptor,
  type EscrowKeyBundle,
  generateEphemeralPairingKeyPair,
  generateRecoveryPhrase,
  inspectVaultArchiveOpacity,
  openVaultArchive,
  type PairingOffer,
  type PairingSasResult,
  parseAndVerifyPairingOffer,
  type PlateVaultArchive,
  sealVaultArchive,
} from 'platejs/e2ee-vault';
import {
  type BlindRelay,
  type BlindRelayEnvelopePage,
  type BlindRelayTransport,
  type ColdMergeStrategy,
  createBlindRelay,
  createGenesisKeyEpoch,
  createLocalOplog,
  type CreateLocalOplogOptions,
  decryptEnvelope,
  type DeviceIdentity,
  type E2eeEpochMember,
  type E2eeMemberInput,
  encryptEnvelope,
  generateDeviceIdentity,
  type KeyEpochId,
  type KeyEpochRecord,
  type LocalSyncApi,
  LocalSyncPlugin,
  loopbackBlindRelayTransport,
  memoryStorageAdapter,
  rotateKeyEpoch,
  unwrapEpochKey,
  verifyKeyEpochGraph,
  type VersionVector,
} from 'platejs/sync/local';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { LocalSyncStatusBar } from '@/registry/components/editor/local-sync-status';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { QrCode } from '@/registry/components/editor/recovery-kit-sheet';

export type RoomRotationStatus = 'failed' | 'pending' | 'rotated';

export type RoomRotationEntry = Readonly<{
  docId: string;
  epoch?: KeyEpochRecord;
  error?: string;
  fromEpochId?: KeyEpochId;
  revokedCutoff?: VersionVector;
  status: RoomRotationStatus;
}>;

/**
 * One linked doc in a room rotation. Docs open on the admin device rotate
 * through their live `localSync` API; the rest rebuild a headless oplog from
 * the relay and re-seal a snapshot under the new epoch.
 */
export type RoomRotationTarget = Readonly<{
  docId: string;
  headless?: Readonly<{
    createEditor: NonNullable<CreateLocalOplogOptions['createEditor']>;
    initialValue: CreateLocalOplogOptions['initialValue'];
    trustedGenesisEpochId: KeyEpochId;
  }>;
  localSync?: LocalSyncApi;
}>;

export type RoomRotationIntent = Readonly<{
  addMembers?: readonly E2eeMemberInput[];
  revokeDeviceIds?: readonly string[];
}>;

export type RoomRotationJournal = ReturnType<typeof createRoomRotationJournal>;

/**
 * Rotates every linked doc in a room to a new key epoch and records per-doc
 * progress, so a partial failure retries only the docs that did not rotate.
 */
export function createRoomRotationJournal({
  adminIdentity,
  relay,
  spaceId,
}: Readonly<{
  adminIdentity: DeviceIdentity;
  relay: BlindRelay;
  spaceId: string;
}>) {
  let entries: readonly RoomRotationEntry[] = [];
  let intent: RoomRotationIntent = {};
  let targets: readonly RoomRotationTarget[] = [];
  const listeners = new Set<() => void>();

  const set = (docId: string, patch: Partial<RoomRotationEntry>) => {
    entries = entries.map((entry) =>
      entry.docId === docId ? { ...entry, ...patch } : entry
    );
    for (const listener of listeners) listener();
  };

  const applied = (
    head: KeyEpochRecord,
    headMembers: readonly E2eeEpochMember[]
  ) =>
    head.signerDeviceId === adminIdentity.deviceId &&
    (intent.revokeDeviceIds ?? []).every((id) =>
      head.revokedDeviceIds.includes(id)
    ) &&
    (intent.addMembers ?? []).every((added) =>
      headMembers.some((member) => member.deviceId === added.deviceId)
    );

  const rebuildHeadless = async (
    target: RoomRotationTarget,
    epochs: readonly KeyEpochRecord[]
  ) => {
    if (!target.headless) {
      throw new Error(`${target.docId} has no live editor or headless seed.`);
    }
    const verified = await verifyKeyEpochGraph(epochs, {
      docId: target.docId,
      spaceId,
      trustedGenesisEpochId: target.headless.trustedGenesisEpochId,
    });

    if (!verified.ok) {
      throw new Error(verified.message);
    }
    const oplog = createLocalOplog({
      createEditor: target.headless.createEditor,
      docId: target.docId,
      initialValue: target.headless.initialValue,
    });
    const payloads: Uint8Array[] = [];
    let cursor: string | undefined;

    do {
      const page = await relay.listEnvelopes(spaceId, target.docId, {
        cursor,
      });

      for (const { envelope } of page.envelopes) {
        const opened = await decryptEnvelope({
          allowRevokedWithCutoff: true,
          envelope,
          expectedDocId: target.docId,
          expectedSpaceId: spaceId,
          identity: adminIdentity,
          verifiedGraph: verified,
        });

        if (opened.ok) payloads.push(opened.plaintext);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    if (payloads.length > 0) {
      await oplog.importBatch(payloads, { strategy: 'auto' });
    }

    return oplog;
  };

  const rotateOne = async (target: RoomRotationTarget) => {
    const entry = entries.find(({ docId }) => docId === target.docId);
    // Always rotate from the live relay heads, never from a cached record.
    const epochs = await relay.listEpochs(spaceId, target.docId);
    const genesis = epochs.find((epoch) => epoch.depth === 0);

    if (!genesis) {
      throw new Error(`No key epoch on the relay for ${target.docId}.`);
    }
    const verified = await verifyKeyEpochGraph(epochs, {
      docId: target.docId,
      spaceId,
      trustedGenesisEpochId:
        target.headless?.trustedGenesisEpochId ?? genesis.epochId,
    });

    if (!verified.ok) {
      throw new Error(verified.message);
    }
    const head = verified.latestEpoch;
    const headMembers = verified.membersByEpochId.get(head.epochId) ?? [];
    // A retry finds the epoch an earlier attempt already published.
    if (
      entry?.fromEpochId &&
      head.parentEpochIds.includes(entry.fromEpochId) &&
      applied(head, headMembers)
    ) {
      if (!target.localSync) {
        let hasSnap = false;
        let cursor: string | undefined;

        do {
          const page = await relay.listEnvelopes(spaceId, target.docId, {
            cursor,
          });

          if (
            page.envelopes.some(
              ({ envelope }) =>
                envelope.epochId === head.epochId && envelope.kind === 'snap'
            )
          ) {
            hasSnap = true;
            break;
          }
          cursor = page.nextCursor ?? undefined;
        } while (cursor);

        if (!hasSnap) {
          const headless = await rebuildHeadless(target, epochs);

          try {
            const unwrapped = await unwrapEpochKey(head, adminIdentity, {
              epochs,
            });

            if (!unwrapped.ok) {
              throw new Error(
                `Could not unwrap epoch key for ${target.docId}: ${unwrapped.reason}.`
              );
            }
            const sent = await relay.publishEnvelope(
              await encryptEnvelope({
                docId: target.docId,
                epochKey: unwrapped.epochKey,
                epochRecord: head,
                identity: adminIdentity,
                kind: 'snap',
                plaintext: await headless.export({ mode: 'snapshot' }),
                spaceId,
              })
            );

            if (!sent.ok) throw new Error(sent.message);
          } finally {
            headless.destroy();
          }
        }
      }
      set(target.docId, { epoch: head, status: 'rotated' });

      return;
    }
    set(target.docId, { fromEpochId: head.epochId });

    const headless = target.localSync
      ? null
      : await rebuildHeadless(target, epochs);

    try {
      const revokedCutoff = intent.revokeDeviceIds?.length
        ? (target.localSync ?? headless)?.versionVector()
        : undefined;
      const { epochKey, epochRecord } = await rotateKeyEpoch({
        addMembers: intent.addMembers,
        adminIdentity,
        previousEpochs: epochs,
        revokeDeviceIds: intent.revokeDeviceIds,
        ...(revokedCutoff && { revokedCutoff }),
      });

      if (target.localSync) {
        await target.localSync.rotateEpoch(epochRecord);
      } else if (headless) {
        const published = await relay.publishEpoch(epochRecord);

        if (!published.ok) throw new Error(published.message);
        const sent = await relay.publishEnvelope(
          await encryptEnvelope({
            docId: target.docId,
            epochKey,
            epochRecord,
            identity: adminIdentity,
            kind: 'snap',
            plaintext: await headless.export({ mode: 'snapshot' }),
            spaceId,
          })
        );

        if (!sent.ok) throw new Error(sent.message);
      }
      set(target.docId, {
        epoch: epochRecord,
        revokedCutoff,
        status: 'rotated',
      });
    } finally {
      headless?.destroy();
    }
  };

  const run = async () => {
    for (const target of targets) {
      const entry = entries.find(({ docId }) => docId === target.docId);

      if (entry?.status === 'rotated') continue;
      set(target.docId, { error: undefined, status: 'pending' });
      try {
        await rotateOne(target);
      } catch (error) {
        set(target.docId, {
          error: error instanceof Error ? error.message : String(error),
          status: 'failed',
        });
      }
    }

    return entries;
  };

  return {
    entries: () => entries,
    retry: run,
    rotate: (
      nextTargets: readonly RoomRotationTarget[],
      nextIntent: RoomRotationIntent = {}
    ) => {
      targets = nextTargets;
      intent = nextIntent;
      entries = nextTargets.map(({ docId }) => ({ docId, status: 'pending' }));
      for (const listener of listeners) listener();

      return run();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

type RoomDeviceSpec = Readonly<{
  deviceId: string;
  id: string;
  name: string;
  role: string;
}>;

type RoomDocSpec = Readonly<{ docId: string; label: string; title: string }>;

type RoomSyncPlugin = ReturnType<typeof LocalSyncPlugin.create>;

type RoomEditor = Readonly<{
  api: Readonly<{ localSync: LocalSyncApi }>;
  destroy: () => void;
  read: Readonly<{
    value: () => Readonly<{ children: readonly Descendant[] }>;
  }>;
}>;

/**
 * Boots an E2EE room: one blind relay, one signed genesis epoch per linked
 * doc, and one `LocalSyncPlugin` editor per device and doc. The first device
 * is the room admin.
 */
export async function createE2eeRoom<
  D extends RoomDeviceSpec,
  T extends RoomDocSpec,
  E extends RoomEditor,
>({
  devices,
  docs,
  mount,
  spaceId,
}: Readonly<{
  devices: readonly D[];
  docs: readonly T[];
  mount: (doc: T, sync: RoomSyncPlugin) => E;
  spaceId: string;
}>) {
  const relay = createBlindRelay();
  const identities = await Promise.all(
    devices.map(({ deviceId }) => generateDeviceIdentity({ deviceId }))
  );
  const admin = identities[0];
  const members = identities.map((id, i) => ({
    ...id.publicIdentity,
    role: i ? ('edit' as const) : ('admin' as const),
  }));
  const links = new Map(
    devices.map((d) => [
      d.id,
      { held: [] as Array<() => void>, offline: false },
    ])
  );

  // Calls fail while a device is unplugged, and live relay events wait for reconnect.
  const guarded = (
    deviceKey: string,
    inner: BlindRelayTransport
  ): BlindRelayTransport => {
    const link = links.get(deviceKey);

    if (!link) return inner;
    const guard = <R,>(call: () => Promise<R>) =>
      link.offline ? Promise.reject(new Error('Device offline')) : call();

    return {
      listEnvelopes: (o) => guard(() => inner.listEnvelopes(o)),
      listEpochs: () => guard(inner.listEpochs),
      publishEnvelope: (e) => guard(() => inner.publishEnvelope(e)),
      publishEpoch: (r) => guard(() => inner.publishEpoch(r)),
      subscribe: (listener) =>
        inner.subscribe((event) => {
          if (link.offline) link.held.push(() => listener(event));
          else listener(event);
        }),
    };
  };

  const connect = (
    identity: DeviceIdentity,
    doc: T,
    chain: readonly [KeyEpochRecord, ...KeyEpochRecord[]],
    relayTransport: BlindRelayTransport,
    mergeStrategy: ColdMergeStrategy
  ) =>
    mount(
      doc,
      LocalSyncPlugin.create({
        docId: doc.docId,
        e2ee: {
          identity,
          initialEpochs: chain,
          relay: relayTransport,
          spaceId,
          trustedGenesisEpochId: chain[0].epochId,
        },
        mergeStrategy,
        storage: memoryStorageAdapter(),
      })
    );

  const roomDocs = await Promise.all(
    docs.map(async (doc) => {
      const { epochRecord } = await createGenesisKeyEpoch({
        adminIdentity: admin,
        docId: doc.docId,
        members,
        spaceId,
      });

      await relay.publishEpoch(epochRecord);

      return {
        ...doc,
        devices: devices.map((device, i) => ({
          ...device,
          // The admin keeps conflicts for review; other devices merge on their own.
          editor: connect(
            identities[i],
            doc,
            [epochRecord],
            guarded(
              device.id,
              loopbackBlindRelayTransport(relay, { docId: doc.docId, spaceId })
            ),
            i ? 'auto' : 'keep-conflicts'
          ),
        })),
        genesisEpochId: epochRecord.epochId,
      };
    })
  );

  await Promise.all(
    roomDocs.flatMap((doc) =>
      doc.devices.map(({ editor }) => editor.api.localSync.whenReady())
    )
  );

  const paired: E[] = [];

  return {
    admin,
    /** Opens every linked doc on a newly admitted device. */
    admit: (identity: DeviceIdentity) =>
      Promise.all(
        roomDocs.map(async (doc) => {
          const epochs = await relay.listEpochs(spaceId, doc.docId);
          const [genesis, ...rest] = epochs;

          if (!genesis) throw new Error(`No genesis epoch for ${doc.docId}.`);
          const verified = await verifyKeyEpochGraph(epochs, {
            docId: doc.docId,
            spaceId,
            trustedGenesisEpochId: doc.genesisEpochId,
          });

          if (!verified.ok) {
            throw new Error(
              `Invalid epoch graph for ${doc.docId}: ${verified.message}`
            );
          }
          // Envelopes sealed before this device joined carry no key for it, so
          // the transport skips them instead of reporting them unreadable.
          const preJoin = new Set(
            epochs
              .filter(
                (epoch) =>
                  !verified.membersByEpochId
                    .get(epoch.epochId)
                    ?.some((member) => member.deviceId === identity.deviceId)
              )
              .map((epoch) => epoch.epochId)
          );
          const inner = loopbackBlindRelayTransport(relay, {
            docId: doc.docId,
            spaceId,
          });
          const editor = connect(
            identity,
            doc,
            [genesis, ...rest],
            {
              ...inner,
              listEnvelopes: async (o) => {
                const page = await inner.listEnvelopes(o);

                return {
                  ...page,
                  envelopes: page.envelopes.filter(
                    ({ envelope }) => !preJoin.has(envelope.epochId)
                  ),
                };
              },
              subscribe: (listener) =>
                inner.subscribe((event) => {
                  if (
                    event.type !== 'envelope' ||
                    !preJoin.has(event.envelope.epochId)
                  ) {
                    listener(event);
                  }
                }),
            },
            'auto'
          );

          paired.push(editor);

          return { docId: doc.docId, editor };
        })
      ),
    destroy: () => {
      for (const doc of roomDocs) {
        for (const { editor } of doc.devices) editor.destroy();
      }
      for (const editor of paired.splice(0)) editor.destroy();
    },
    devices: devices.map((device, i) => ({
      ...device,
      identity: identities[i],
    })),
    docs: roomDocs,
    journal: createRoomRotationJournal({
      adminIdentity: admin,
      relay,
      spaceId,
    }),
    recovery: await generateRecoveryPhrase(),
    relay,
    setOffline: (deviceKey: string, offline: boolean) => {
      const link = links.get(deviceKey);

      if (!link) return;
      link.offline = offline;
      if (!offline) for (const replay of link.held.splice(0)) replay();
    },
    spaceId,
  };
}

export type E2eeRoom = Awaited<
  ReturnType<typeof createE2eeRoom<RoomDeviceSpec, RoomDocSpec, RoomEditor>>
>;

type RevocationProof = Readonly<{
  docId: string;
  relay: string;
  unwrap: string;
}>;

// A revoked device still holds the previous epoch key. It seals a write under
// that key and tries to unwrap the new one; both must fail.
const probeRevokedDevice = async (
  room: E2eeRoom,
  identity: DeviceIdentity,
  docId: string
): Promise<RevocationProof> => {
  const epochs = await room.relay.listEpochs(room.spaceId, docId);
  const head = epochs.at(-1);
  const prior = epochs.find((epoch) =>
    head?.parentEpochIds.includes(epoch.epochId)
  );

  if (!head || !prior) return { docId, relay: 'missing-epoch', unwrap: '' };
  const trustedGenesisEpochId =
    room.docs.find((d) => d.docId === docId)?.genesisEpochId ??
    epochs[0]?.epochId;
  const [oldKey, read] = await Promise.all([
    unwrapEpochKey(prior, identity, { epochs, trustedGenesisEpochId }),
    unwrapEpochKey(head, identity, { epochs, trustedGenesisEpochId }),
  ]);
  const unwrap = read.ok ? 'unwrapped' : read.reason;

  if (!oldKey.ok) return { docId, relay: oldKey.reason, unwrap };
  const write = await room.relay.publishEnvelope(
    await encryptEnvelope({
      docId,
      epochKey: oldKey.epochKey,
      epochRecord: prior,
      identity,
      kind: 'inc',
      plaintext: new TextEncoder().encode('Crew note after revocation'),
      spaceId: room.spaceId,
    })
  );

  return { docId, relay: write.ok ? 'accepted' : write.reason, unwrap };
};

const describeDevice = (
  identity: DeviceIdentity,
  label: string
): E2eePublicDeviceDescriptor => ({
  agreementPublicKey: identity.publicIdentity.agreementPublicKey,
  deviceId: identity.deviceId,
  label,
  signingPublicKey: identity.publicIdentity.signingPublicKey,
});

// Runs both sides of the commit-then-reveal handshake: the new device scans
// the offer and commits to its ephemeral key before either side reveals one.
const runPairingHandshake = async (
  room: E2eeRoom,
  device: DeviceIdentity,
  deviceName: string
) => {
  const { admin, spaceId } = room;
  const [{ offer }, deviceEphemeral, adminEphemeral] = await Promise.all([
    createPairingOffer({
      docIds: room.docs.map(({ docId }) => docId),
      initiator: describeDevice(admin, room.devices[0].name),
      initiatorSigningPrivateKey: admin.signingKeyPair.privateKey,
      spaceId,
    }),
    generateEphemeralPairingKeyPair(),
    generateEphemeralPairingKeyPair(),
  ]);
  const scanned = await parseAndVerifyPairingOffer(offer.qrUri);

  if (!scanned.ok) throw new Error(`Pairing offer rejected: ${scanned.reason}`);
  const { commitment, reveals } = await createPairingCommitment({
    offer: scanned.offer,
    responder: describeDevice(device, deviceName),
    responderEphemeralPublicKey: deviceEphemeral.publicKey,
    responderSigningPrivateKey: device.signingKeyPair.privateKey,
  }).then(async (committed) => ({
    commitment: committed,
    reveals: await Promise.all([
      createPairingReveal({
        ephemeralPublicKey: adminEphemeral.publicKey,
        nonce: offer.nonce,
        role: 'initiator',
        senderDeviceId: admin.deviceId,
        signingPrivateKey: admin.signingKeyPair.privateKey,
        spaceId,
      }),
      createPairingReveal({
        ephemeralPublicKey: deviceEphemeral.publicKey,
        nonce: offer.nonce,
        role: 'responder',
        senderDeviceId: device.deviceId,
        signingPrivateKey: device.signingKeyPair.privateKey,
        spaceId,
      }),
    ]),
  }));
  const [initiatorReveal, responderReveal] = reveals;
  const transcript = { commitment, initiatorReveal, responderReveal };
  const [onAdmin, onDevice] = await Promise.all([
    deriveEphemeralSharedSecret(
      adminEphemeral.privateKey,
      deviceEphemeral.publicKey
    ).then((sharedSecret) =>
      derivePairingSas({ ...transcript, offer, sharedSecret })
    ),
    deriveEphemeralSharedSecret(
      deviceEphemeral.privateKey,
      adminEphemeral.publicKey
    ).then((sharedSecret) =>
      derivePairingSas({ ...transcript, offer: scanned.offer, sharedSecret })
    ),
  ]);

  if (!onAdmin.ok) throw new Error(`Pairing failed: ${onAdmin.reason}`);
  if (!onDevice.ok) throw new Error(`Pairing failed: ${onDevice.reason}`);

  return {
    matches: onAdmin.sas.transcriptSha256 === onDevice.sas.transcriptSha256,
    offer,
    sas: onAdmin.sas,
  };
};

const toMarkdown = (nodes: readonly Descendant[]) =>
  nodes
    .map((node) => {
      const text = NodeApi.string(node);

      if ('type' in node && node.type === 'heading') {
        return `${'#'.repeat(Number(node.level ?? 1))} ${text}`;
      }

      return 'listType' in node ? `- ${text}` : text;
    })
    .join('\n\n');

const phrasesOf = (room: E2eeRoom) =>
  room.docs.flatMap((doc) =>
    doc.devices.flatMap(({ editor }) =>
      editor.read
        .value()
        .children.map((node) => NodeApi.string(node).trim())
        .filter((text) => text.length >= 8)
    )
  );

type Envelopes = BlindRelayEnvelopePage['envelopes'];

const isRelayOpaque = (envelopes: Envelopes, room: E2eeRoom) => {
  const phrases = phrasesOf(room);

  return envelopes.every(({ envelope: { ciphertext } }) =>
    phrases.every((text) => !ciphertext.includes(text))
  );
};

type PairingState = Readonly<{
  device: DeviceIdentity;
  matches: boolean;
  offer: PairingOffer;
  sas: PairingSasResult;
}>;

type ArchiveState = Readonly<{
  archive: PlateVaultArchive;
  byteLength: number;
  escrow: EscrowKeyBundle;
  opaque: boolean;
  restored?:
    | Readonly<{ docs: number; via: string }>
    | Readonly<{ error: string }>;
}>;

// The SAS is a fixed 7-emoji sequence, so each position is its own identity.
const SAS_SLOTS = [0, 1, 2, 3, 4, 5, 6] as const;

const STATUS_STYLE: Record<RoomRotationStatus, string> = {
  failed: 'text-destructive',
  pending: 'text-muted-foreground',
  rotated: 'text-emerald-700 dark:text-emerald-300',
};

/**
 * Toolbar for a multi-doc E2EE room: linked-doc switcher, blind relay
 * inspector, device pairing and revocation, encrypted archive export, and
 * room-wide key rotation.
 */
export function E2eeRoomConsole({
  activeDocId,
  adminOnline,
  children,
  newDevice,
  onActiveDocChange,
  onSync,
  room,
  syncing,
}: {
  activeDocId: string;
  adminOnline: boolean;
  children?: React.ReactNode;
  newDevice: Readonly<{ deviceId: string; name: string }>;
  onActiveDocChange: (docId: string) => void;
  onSync: () => void;
  room: E2eeRoom;
  syncing: boolean;
}) {
  const [envelopes, setEnvelopes] = React.useState<Envelopes>([]);
  const [zeroPlaintext, setZeroPlaintext] = React.useState(true);
  const [headSeq, setHeadSeq] = React.useState(0);
  const [working, setWorking] = React.useState<string | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [pairing, setPairing] = React.useState<PairingState | null>(null);
  const [paired, setPaired] = React.useState<ReadonlyArray<
    Readonly<{ docId: string; editor: RoomEditor }>
  > | null>(null);
  const [revoked, setRevoked] = React.useState<
    ReadonlyArray<
      Readonly<{ deviceKey: string; proofs: readonly RevocationProof[] }>
    >
  >([]);
  const [archive, setArchive] = React.useState<ArchiveState | null>(null);
  const backupSeq = React.useRef(0);
  const entries = React.useSyncExternalStore(
    room.journal.subscribe,
    room.journal.entries,
    room.journal.entries
  );

  React.useEffect(() => {
    let live = true;
    const load = () =>
      void Promise.all([
        room.relay.listEnvelopes(room.spaceId, activeDocId),
        room.relay.listEpochs(room.spaceId, activeDocId),
      ]).then(([page, chain]) => {
        if (!live) return;
        setEnvelopes(page.envelopes);
        setZeroPlaintext(isRelayOpaque(page.envelopes, room));
        setHeadSeq(chain.at(-1)?.depth ?? 0);
      });

    load();
    const stop = room.relay.subscribe(room.spaceId, activeDocId, load);

    return () => {
      live = false;
      stop();
    };
  }, [room, activeDocId]);

  const run = (action: string, task: () => Promise<void>) => {
    setWorking(action);
    setFailure(null);
    void task()
      .catch((error: unknown) =>
        setFailure(error instanceof Error ? error.message : String(error))
      )
      .finally(() => setWorking(null));
  };
  const rotateRoom = (intent?: RoomRotationIntent) =>
    room.journal
      .rotate(
        room.docs.map((doc) => ({
          docId: doc.docId,
          localSync: doc.devices[0].editor.api.localSync,
        })),
        intent
      )
      .then((result) => result.every(({ status }) => status === 'rotated'));

  const activeDoc =
    room.docs.find(({ docId }) => docId === activeDocId) ?? room.docs[0];
  const busy = syncing || working !== null;
  const revokedKeys = new Set(revoked.map(({ deviceKey }) => deviceKey));
  const pairedEditor = paired?.find(({ docId }) => docId === activeDocId);

  const revoke = (device: E2eeRoom['devices'][number]) =>
    run(`revoke-${device.id}`, async () => {
      if (!(await rotateRoom({ revokeDeviceIds: [device.deviceId] }))) return;
      const proofs = await Promise.all(
        room.docs.map(({ docId }) =>
          probeRevokedDevice(room, device.identity, docId)
        )
      );

      setRevoked((prev) => [...prev, { deviceKey: device.id, proofs }]);
    });

  const openPair = () =>
    run('pair', async () => {
      const device = await generateDeviceIdentity({
        deviceId: newDevice.deviceId,
      });

      setPairing({
        device,
        ...(await runPairingHandshake(room, device, newDevice.name)),
      });
    });

  const confirmPair = (state: PairingState) =>
    run('pair', async () => {
      const admitted = await rotateRoom({
        addMembers: [{ ...state.device.publicIdentity, role: 'edit' }],
      });

      if (!admitted) return;
      setPaired(await room.admit(state.device));
      setPairing(null);
    });

  const exportArchive = () =>
    run('archive', async () => {
      const [escrow, recovery, heads] = await Promise.all([
        archive?.escrow ??
          createEscrowKeyBundle({
            escrowId: `${room.spaceId}-escrow`,
            threshold: 2,
            totalShares: 3,
            trusteeIds: ['ops-lead', 'security-officer', 'counsel'],
          }),
        deriveRecoveryWrappingKeyPair(room.recovery.phrase),
        Promise.all(
          room.docs.map(({ docId }) =>
            room.relay.listEpochs(room.spaceId, docId)
          )
        ),
      ]);
      const exportedAt = Date.now();

      backupSeq.current += 1;
      const sealed = await sealVaultArchive({
        backupSeq: backupSeq.current,
        escrow: {
          commitmentSha256: escrow.commitmentSha256,
          escrowId: escrow.escrowId,
          publicKey: escrow.escrowPublicKey,
          threshold: escrow.threshold,
          totalShares: escrow.totalShares,
        },
        payload: {
          docs: room.docs.map((doc) => {
            const nodes = doc.devices[0].editor.read.value().children;

            return {
              docId: doc.docId,
              markdown: toMarkdown(nodes),
              title: doc.title,
              updatedAt: exportedAt,
              valueJson: JSON.stringify(nodes),
            };
          }),
          exportedAt,
          headEpochIds: Object.fromEntries(
            room.docs.flatMap(({ docId }, i) => {
              const head = heads[i]?.at(-1);

              return head
                ? [[docId, { epochId: head.epochId, seq: head.depth }]]
                : [];
            })
          ),
          linkedDocIds: room.docs.map(({ docId }) => docId),
          spaceId: room.spaceId,
          version: 1,
        },
        recovery: {
          iterations: recovery.iterations,
          kdfSalt: recovery.salt,
          publicKey: recovery.publicKey,
        },
        signer: {
          deviceId: room.admin.deviceId,
          signingPrivateKey: room.admin.signingKeyPair.privateKey,
        },
      });
      const opacity = await inspectVaultArchiveOpacity(sealed, {
        forbiddenSubstrings: phrasesOf(room),
        requireSigned: true,
      });

      setArchive({
        archive: sealed,
        byteLength: opacity.ok ? opacity.byteLength : 0,
        escrow,
        opaque: opacity.ok,
      });
    });

  const restoreArchive = (state: ArchiveState, via: 'escrow' | 'phrase') =>
    run('restore', async () => {
      const opened = await openVaultArchive(
        state.archive,
        via === 'phrase'
          ? {
              expectedSpaceId: room.spaceId,
              kind: 'recovery-phrase',
              phrase: room.recovery.phrase,
            }
          : {
              expectedCommitmentSha256: state.escrow.commitmentSha256,
              expectedSpaceId: room.spaceId,
              kind: 'org-escrow',
              shares: state.escrow.shares.slice(0, 2),
            }
      );

      setArchive({
        ...state,
        restored: opened.ok
          ? { docs: opened.payload.docs.length, via }
          : { error: opened.reason },
      });
    });

  const downloadArchive = (state: ArchiveState) => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(state.archive)], {
        type: 'application/octet-stream',
      })
    );
    const link = document.createElement('a');

    link.href = url;
    link.download = `${room.spaceId}.platevault.enc`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const failed = entries.some(({ status }) => status === 'failed');

  return (
    <div
      className="flex min-h-11 flex-wrap items-center gap-1.5 border-b border-border px-3 py-2"
      data-slot="e2ee-room-console"
    >
      <div className="flex min-w-0 basis-full items-center gap-1 sm:flex-1 sm:basis-auto">
        <ShieldCheckIcon className="me-1 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        {room.docs.map((doc) => (
          <button
            aria-pressed={doc.docId === activeDoc.docId}
            className="rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-pressed:bg-muted aria-pressed:font-medium aria-pressed:text-foreground"
            data-e2ee-doc-tab={doc.docId}
            key={doc.docId}
            onClick={() => onActiveDocChange(doc.docId)}
            title={doc.title}
            type="button"
          >
            {doc.label}
          </button>
        ))}
        <span className="ms-1 hidden shrink-0 font-mono text-xs text-muted-foreground xl:inline">
          Epoch {headSeq}
        </span>
      </div>

      <Popover
        onOpenChange={(open) => {
          if (open) setZeroPlaintext(isRelayOpaque(envelopes, room));
        }}
      >
        <PopoverTrigger asChild>
          <Button
            className="px-2"
            data-local-sync-relay-trigger
            size="sm"
            variant="ghost"
          >
            Relay ({envelopes.length})
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 p-0">
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm font-medium">
            Blind relay
            <span
              className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-xs text-emerald-700 dark:text-emerald-300"
              data-local-sync-zero-plaintext={zeroPlaintext}
            >
              <ShieldCheckIcon className="size-3" />
              {zeroPlaintext ? 'Zero plaintext on relay' : 'Leak found'}
            </span>
          </div>
          <ul className="max-h-72 divide-y divide-border overflow-y-auto font-mono text-xs text-muted-foreground">
            {envelopes.length === 0 && (
              <li className="px-3 py-3 font-sans text-xs">
                Nothing relayed for {activeDoc.label} yet. Sync to send
                encrypted updates.
              </li>
            )}
            {envelopes.map(({ envelope: env, id }) => (
              <li className="grid gap-0.5 px-3 py-2" key={id}>
                <span className="font-sans text-xs text-foreground">{`${room.devices.find((d) => d.deviceId === env.writerDeviceId)?.name ?? env.writerDeviceId} · ${env.kind} · ${Math.floor((env.ciphertext.length * 3) / 4)} B · Ed25519 verified`}</span>
                <span className="truncate">{`${env.ciphertext.slice(0, 32)}… epoch ${env.epochId.slice(0, 8)} iv ${env.iv.slice(0, 12)}`}</span>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>

      <Dialog>
        <DialogTrigger asChild>
          <Button
            aria-label="Devices"
            className="px-2"
            size="sm"
            variant="ghost"
          >
            <UsersIcon data-icon="inline-start" />
            <span className="hidden sm:inline">Devices</span>
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Room devices</DialogTitle>
            <DialogDescription>
              Each device holds its own keys. Pairing or revoking a device
              rotates the key on every linked doc.
            </DialogDescription>
          </DialogHeader>
          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {room.devices.map((device, i) => (
              <li className="flex items-center gap-2 px-3 py-2" key={device.id}>
                <span className="font-medium">{device.name}</span>
                <span className="text-xs text-muted-foreground">
                  {device.role}
                </span>
                {revokedKeys.has(device.id) ? (
                  <Badge
                    className="ms-auto"
                    data-e2ee-revoked-device={device.id}
                    variant="destructive"
                  >
                    <BanIcon />
                    Revoked
                  </Badge>
                ) : i === 0 ? (
                  <Badge className="ms-auto" variant="outline">
                    This device
                  </Badge>
                ) : (
                  <Button
                    className="ms-auto"
                    data-e2ee-action={`revoke-${device.id}`}
                    disabled={busy || !adminOnline}
                    onClick={() => revoke(device)}
                    size="xs"
                    variant="outline"
                  >
                    {working === `revoke-${device.id}` && (
                      <Loader2Icon
                        className="animate-spin"
                        data-icon="inline-start"
                      />
                    )}
                    Revoke
                  </Button>
                )}
              </li>
            ))}
            {paired && (
              <li className="grid gap-2 px-3 py-2" data-e2ee-paired-device="">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{newDevice.name}</span>
                  <span className="text-xs text-muted-foreground">
                    Paired · Editor
                  </span>
                </div>
                {pairedEditor && (
                  <PairedDeviceStatus editor={pairedEditor.editor} />
                )}
              </li>
            )}
          </ul>

          {revoked.map(({ deviceKey, proofs }) => {
            const verified = proofs.every(
              (proof) =>
                proof.relay === 'stale-epoch' &&
                proof.unwrap === 'key-unavailable'
            );

            return (
              <section
                className="grid gap-1.5 rounded-lg border border-border bg-muted/30 p-3 text-xs"
                data-e2ee-revocation-proof={verified ? 'verified' : 'failed'}
                key={deviceKey}
              >
                <p className="font-medium text-foreground">
                  {verified
                    ? `${room.devices.find((d) => d.id === deviceKey)?.name} is locked out`
                    : 'Revocation check failed'}
                </p>
                {proofs.map((proof) => (
                  <p
                    className="text-muted-foreground"
                    key={proof.docId}
                  >{`${room.docs.find((d) => d.docId === proof.docId)?.label}: old-key write ${proof.relay} · new key ${proof.unwrap}`}</p>
                ))}
              </section>
            );
          })}

          {!paired && !pairing && (
            <Button
              data-e2ee-action="open-pair"
              disabled={busy || !adminOnline}
              onClick={openPair}
              variant="outline"
            >
              {working === 'pair' ? (
                <Loader2Icon
                  className="animate-spin"
                  data-icon="inline-start"
                />
              ) : (
                <ScanIcon data-icon="inline-start" />
              )}
              Pair {newDevice.name}
            </Button>
          )}

          {pairing && (
            <section className="grid gap-3 rounded-lg border border-border p-3">
              <div className="flex gap-3">
                <QrCode
                  className="size-28 shrink-0 rounded-md border border-border"
                  label={`Pairing code for ${newDevice.name}`}
                  value={pairing.offer.qrUri}
                />
                <p className="text-xs text-muted-foreground">
                  {newDevice.name} scanned this code and committed to its key.
                  Check that both screens show the same emoji and number before
                  you admit it.
                </p>
              </div>
              <ol className="grid grid-cols-7 gap-1 text-center">
                {SAS_SLOTS.map((slot) => (
                  <li className="grid gap-0.5" key={slot}>
                    <span aria-hidden className="text-2xl leading-none">
                      {pairing.sas.emojis[slot]?.emoji}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {pairing.sas.emojis[slot]?.label}
                    </span>
                  </li>
                ))}
              </ol>
              <p className="text-center font-mono text-lg tracking-widest">
                <span data-e2ee-sas-digits={pairing.sas.digits}>
                  {pairing.sas.digits}
                </span>
              </p>
              <Button
                data-e2ee-action="confirm-pair"
                disabled={busy || !adminOnline || !pairing.matches}
                onClick={() => confirmPair(pairing)}
              >
                {working === 'pair' && (
                  <Loader2Icon
                    className="animate-spin"
                    data-icon="inline-start"
                  />
                )}
                Confirm SAS &amp; admit device
              </Button>
            </section>
          )}

          {entries.length > 0 && (
            <ul className="grid gap-1 text-xs" data-e2ee-rotation-journal="">
              {entries.map((entry) => (
                <li
                  className="flex items-center gap-2"
                  data-e2ee-rotation-status={entry.status}
                  key={entry.docId}
                >
                  <LockIcon className="size-3 text-muted-foreground" />
                  {room.docs.find((d) => d.docId === entry.docId)?.label}
                  <span className={cn('ms-auto', STATUS_STYLE[entry.status])}>
                    {entry.status === 'rotated' && entry.epoch
                      ? `Epoch ${entry.epoch.depth}`
                      : entry.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {failed && (
            <Button
              disabled={busy || !adminOnline}
              onClick={() =>
                run('retry', () => room.journal.retry().then(() => {}))
              }
              size="sm"
              variant="outline"
            >
              Retry failed docs
            </Button>
          )}
          {!adminOnline && (
            <p className="text-xs text-muted-foreground">
              Reconnect {room.devices[0].name} to change devices.
            </p>
          )}
          {failure && <p className="text-xs text-destructive">{failure}</p>}
        </DialogContent>
      </Dialog>

      {children}

      <Popover>
        <PopoverTrigger asChild>
          <Button
            aria-label="Archive"
            className="px-2"
            size="sm"
            variant="ghost"
          >
            <ArchiveIcon data-icon="inline-start" />
            <span className="hidden sm:inline">Archive</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="grid w-80 gap-3 text-sm">
          <div className="grid gap-1">
            <p className="font-medium">Encrypted archive</p>
            <p className="text-xs text-muted-foreground">
              Seals every linked doc for the recovery phrase and a 2-of-3 org
              escrow. Only public keys are used to seal.
            </p>
          </div>
          <Button
            data-e2ee-action="export-archive"
            disabled={busy}
            onClick={exportArchive}
            size="sm"
            variant="outline"
          >
            {working === 'archive' ? (
              <Loader2Icon className="animate-spin" data-icon="inline-start" />
            ) : (
              <LockIcon data-icon="inline-start" />
            )}
            {archive ? 'Seal again' : 'Seal archive'}
          </Button>
          {archive && (
            <div className="grid gap-2 rounded-lg border border-border p-2.5 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <MiddleTruncate className="font-mono">
                  {`${room.spaceId}.platevault.enc`}
                </MiddleTruncate>
                <span className="ms-auto shrink-0 text-muted-foreground">
                  {(archive.byteLength / 1024).toFixed(1)} KB
                </span>
              </div>
              <span
                className={cn(
                  'inline-flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5',
                  archive.opaque
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'bg-destructive/10 text-destructive'
                )}
                data-e2ee-archive-opaque={archive.opaque}
              >
                <ShieldCheckIcon className="size-3" />
                {archive.opaque
                  ? 'Zero plaintext in archive'
                  : 'Plaintext found in archive'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  onClick={() => downloadArchive(archive)}
                  size="xs"
                  variant="outline"
                >
                  <DownloadIcon data-icon="inline-start" />
                  Download
                </Button>
                <Button
                  data-e2ee-action="verify-archive"
                  disabled={busy}
                  onClick={() => restoreArchive(archive, 'phrase')}
                  size="xs"
                  variant="outline"
                >
                  <LockIcon data-icon="inline-start" />
                  Restore with phrase
                </Button>
                <Button
                  data-e2ee-action="verify-archive-escrow"
                  disabled={busy}
                  onClick={() => restoreArchive(archive, 'escrow')}
                  size="xs"
                  variant="outline"
                >
                  <UsersIcon data-icon="inline-start" />2 of 3 shares
                </Button>
              </div>
              {working === 'restore' && (
                <span className="text-muted-foreground">Restoring…</span>
              )}
              {archive.restored &&
                ('error' in archive.restored ? (
                  <span
                    className="text-destructive"
                    data-e2ee-archive-restored="false"
                  >
                    Restore failed: {archive.restored.error}
                  </span>
                ) : (
                  <span
                    className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300"
                    data-e2ee-archive-restored="true"
                  >
                    <CheckIcon className="size-3" />
                    Restored {archive.restored.docs} docs offline with the{' '}
                    {archive.restored.via === 'phrase'
                      ? 'phrase'
                      : 'escrow shares'}
                  </span>
                ))}
            </div>
          )}
          {failure && working === null && (
            <p className="text-xs text-destructive">{failure}</p>
          )}
        </PopoverContent>
      </Popover>

      <Button
        aria-label="Rotate key"
        className="px-2.5"
        data-local-sync-action="rotate-epoch"
        disabled={busy || !adminOnline}
        onClick={() =>
          run('rotate', async () => {
            await rotateRoom();
          })
        }
        size="sm"
        variant="outline"
      >
        {working === 'rotate' ? (
          <Loader2Icon className="animate-spin" data-icon="inline-start" />
        ) : (
          <LockIcon data-icon="inline-start" />
        )}
        <span className="hidden sm:inline">Rotate key</span>
      </Button>
      <Button
        data-local-sync-action="sync-relay"
        disabled={busy}
        onClick={onSync}
        size="sm"
      >
        <RefreshCwIcon data-icon="inline-start" />
        Sync via E2EE relay
      </Button>
    </div>
  );
}

function PairedDeviceStatus({ editor }: { editor: RoomEditor }) {
  const api = editor.api.localSync;
  const status = React.useSyncExternalStore(
    api.subscribe,
    api.status,
    api.status
  );

  return (
    <div className="grid gap-1.5">
      <LocalSyncStatusBar
        editor={editor}
        showActions={false}
        showConflicts={false}
      />
      <span
        className="text-xs text-muted-foreground"
        data-e2ee-paired-unreadable={status.unreadableCount}
      >
        {status.unreadableCount} unreadable · reads only epochs it joined
      </span>
    </div>
  );
}
