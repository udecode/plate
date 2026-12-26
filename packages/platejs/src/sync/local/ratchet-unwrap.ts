import { deriveX25519KeyPairFromSecret, encodeInjectiveKey } from './crypto';
import {
  ancestorsUpTo,
  collectAncestorEpochIds,
  commitNodeSecret,
  deriveEpochCryptoKey,
  deriveParentSecret,
  isDescendantOrEqual,
  type RatchetEpochLike,
  type RatchetPathEntry,
  type ReconstructedRatchetTree,
  unwrapSecretWithPrivateKey,
} from './ratchet-geometry';

export const scopedSecretKey = (
  spaceId: string,
  docId: string,
  idx: number,
  epochId: string
): string => encodeInjectiveKey([spaceId, docId, String(idx), epochId]);

/**
 * Unwraps the epoch CryptoKey for an active member device.
 * Enforces acyclic ancestry, scope, depth monotonicity, pubkey/commit checks,
 * and staged non-poisoning outNodeSecrets writes.
 */
export async function unwrapRatchetEpochKey(params: {
  readonly agreementPrivateKey: CryptoKey;
  readonly deviceId: string;
  readonly epoch: RatchetEpochLike;
  readonly epochsById?: ReadonlyMap<string, RatchetEpochLike>;
  readonly outNodeSecrets?: Map<string, Uint8Array>;
  readonly priorNodeSecrets?: ReadonlyMap<string, Uint8Array>;
  readonly tree: ReconstructedRatchetTree;
  readonly treesByEpochId?: ReadonlyMap<string, ReconstructedRatchetTree>;
}): Promise<CryptoKey> {
  const {
    agreementPrivateKey,
    deviceId,
    epoch,
    epochsById,
    outNodeSecrets,
    priorNodeSecrets,
    tree,
    treesByEpochId,
  } = params;
  if (!tree.leavesByDeviceId.has(deviceId)) {
    throw new Error('Device not in epoch');
  }

  const visited = new Set<string>();
  const staged = new Map<string, Uint8Array>();

  const verifyAndStage = async (
    ep: RatchetEpochLike,
    entry: RatchetPathEntry,
    secret: Uint8Array<ArrayBuffer>
  ) => {
    const [kp, commit] = await Promise.all([
      deriveX25519KeyPairFromSecret(secret),
      commitNodeSecret(entry.nodeIndex, secret),
    ]);
    if (kp.publicKeyRaw !== entry.publicKey || commit !== entry.secretCommit) {
      throw new Error('Node verification failed');
    }
    staged.set(
      scopedSecretKey(ep.spaceId, ep.docId, entry.nodeIndex, ep.epochId),
      secret
    );
    return kp;
  };

  const unwrapInEpoch = async (
    ep: RatchetEpochLike,
    curTree: ReconstructedRatchetTree,
    stopIdx: number
  ): Promise<Uint8Array<ArrayBuffer>> => {
    const vk = encodeInjectiveKey([ep.epochId, String(stopIdx)]);
    if (visited.has(vk)) {
      throw new Error(`Cyclic ratchet epoch "${ep.epochId}"`);
    }
    visited.add(vk);

    const member = curTree.leavesByDeviceId.get(deviceId);
    if (!member) throw new Error('Device not in epoch');
    const u = ep.tree;
    const leafNode = member.leafIndex * 2;
    if (
      stopIdx !== leafNode &&
      !isDescendantOrEqual(leafNode, stopIdx, u.capacity)
    ) {
      throw new Error('Invalid stop node');
    }

    if (!u.path.length) {
      if (
        stopIdx !== u.activeRootIndex ||
        member.leafIndex !== u.senderLeafIndex ||
        !u.senderWrap
      ) {
        throw new Error('Invalid singleton unwrap');
      }
      const rootSec = await unwrapSecretWithPrivateKey(
        u.senderWrap,
        agreementPrivateKey,
        member.agreementPublicKey,
        ep,
        u.activeRootIndex
      );
      staged.set(
        scopedSecretKey(ep.spaceId, ep.docId, u.activeRootIndex, ep.epochId),
        rootSec
      );
      return rootSec;
    }

    const byNode = new Map(u.path.map((e) => [e.nodeIndex, e]));
    const pathNodes = [
      leafNode,
      ...ancestorsUpTo(leafNode, stopIdx, u.capacity),
    ];
    const lowPos = pathNodes.findIndex((idx, i) => i > 0 && byNode.has(idx));
    const lowEntry = lowPos > 0 ? byNode.get(pathNodes[lowPos]) : undefined;
    const below = lowEntry ? new Set(pathNodes.slice(0, lowPos)) : undefined;
    const entryCt = lowEntry?.ciphertexts.find((ct) =>
      below?.has(ct.targetNodeIndex)
    );
    if (!lowEntry || !entryCt) throw new Error('No wrap for device');

    let priv: CryptoKey;
    let pub: string;
    if (entryCt.targetNodeEpochId === 'leaf') {
      if (entryCt.targetNodeIndex !== leafNode) {
        throw new Error('Invalid leaf target');
      }
      priv = agreementPrivateKey;
      pub = member.agreementPublicKey;
    } else {
      const sk = scopedSecretKey(
        ep.spaceId,
        ep.docId,
        entryCt.targetNodeIndex,
        entryCt.targetNodeEpochId
      );
      let prior =
        staged.get(sk) ??
        outNodeSecrets?.get(sk) ??
        priorNodeSecrets?.get(sk) ??
        priorNodeSecrets?.get(
          `${entryCt.targetNodeIndex}:${entryCt.targetNodeEpochId}`
        );
      if (!prior && epochsById) {
        const ancEp = epochsById.get(entryCt.targetNodeEpochId);
        const ancTree = treesByEpochId?.get(entryCt.targetNodeEpochId);
        if (ancEp && ancTree) {
          if (
            ancEp.spaceId !== ep.spaceId ||
            ancEp.docId !== ep.docId ||
            ancEp.depth >= ep.depth ||
            !collectAncestorEpochIds(ep.parentEpochIds, epochsById).has(
              ancEp.epochId
            )
          ) {
            throw new Error(`Invalid ancestor epoch "${ancEp.epochId}"`);
          }
          prior = await unwrapInEpoch(ancEp, ancTree, entryCt.targetNodeIndex);
          const ancNode = ancTree.internalNodes.get(entryCt.targetNodeIndex);
          const chk = await deriveX25519KeyPairFromSecret(prior);
          if (
            !ancNode ||
            ancNode.epochId !== ancEp.epochId ||
            ancNode.publicKey !== chk.publicKeyRaw
          ) {
            throw new Error('Ancestor pubkey mismatch');
          }
        }
      }
      if (!prior) throw new Error('No wrap for device');
      const kp = await deriveX25519KeyPairFromSecret(prior);
      priv = kp.privateKey;
      pub = kp.publicKeyRaw;
    }

    let sec = await unwrapSecretWithPrivateKey(
      entryCt,
      priv,
      pub,
      ep,
      lowEntry.nodeIndex
    );
    let kp = await verifyAndStage(ep, lowEntry, sec);
    let curIdx = lowEntry.nodeIndex;

    for (let i = lowPos + 1; i < pathNodes.length; i += 1) {
      const idx = pathNodes[i];
      const entry = byNode.get(idx);
      if (!entry) continue;
      if (entry.derivedFromChild === curIdx) {
        sec = await deriveParentSecret(sec, idx, ep.spaceId, ep.docId);
      } else {
        const selfCt = entry.ciphertexts.find(
          (ct) =>
            ct.targetNodeIndex === curIdx && ct.targetNodeEpochId === 'self'
        );
        if (!selfCt) throw new Error('Missing self wrap');
        sec = await unwrapSecretWithPrivateKey(
          selfCt,
          kp.privateKey,
          kp.publicKeyRaw,
          ep,
          idx
        );
      }
      kp = await verifyAndStage(ep, entry, sec);
      curIdx = idx;
    }
    return sec;
  };

  const rootSec = await unwrapInEpoch(epoch, tree, epoch.tree.activeRootIndex);
  if (outNodeSecrets) for (const [k, v] of staged) outNodeSecrets.set(k, v);
  return deriveEpochCryptoKey(
    rootSec,
    epoch.spaceId,
    epoch.docId,
    epoch.depth,
    epoch.signerDeviceId,
    epoch.tree.treeHash,
    epoch.parentEpochIds
  );
}
