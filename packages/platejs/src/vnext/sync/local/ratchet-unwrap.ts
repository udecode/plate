import { deriveX25519KeyPairFromSecret, encodeInjectiveKey } from './crypto';
import {
  ancestorsUpTo,
  commitNodeSecret,
  deriveEpochCryptoKey,
  deriveParentSecret,
  isDescendantOrEqual,
  leafToNodeIndex,
  type RatchetEpochLike,
  type RatchetPathEntry,
  type ReconstructedRatchetTree,
  unwrapSecretWithPrivateKey,
} from './ratchet-geometry';

export function scopedSecretKey(
  spaceId: string,
  docId: string,
  nodeIndex: number,
  epochId: string
): string {
  return encodeInjectiveKey([spaceId, docId, String(nodeIndex), epochId]);
}

function isCausalAncestor(
  candidateAncestorId: string,
  startEpoch: RatchetEpochLike,
  epochsById: ReadonlyMap<string, RatchetEpochLike>
): boolean {
  const visited = new Set<string>();
  const stack = [...startEpoch.parentEpochIds];
  while (stack.length > 0) {
    const id = stack.pop();
    if (!id || visited.has(id)) continue;
    if (id === candidateAncestorId) return true;
    visited.add(id);
    const ep = epochsById.get(id);
    if (ep) {
      for (const p of ep.parentEpochIds) stack.push(p);
    }
  }
  return false;
}

/**
 * Unwraps the epoch CryptoKey for an active member device.
 * Enforces acyclic causal ancestry, matching spaceId/docId, strict depth monotonicity,
 * full publicKey + secretCommit verification, and staged outNodeSecrets writes.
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

  if (!tree.leavesByDeviceId.get(deviceId)) {
    throw new Error(
      `Device "${deviceId}" is not an active member of epoch ${epoch.epochId}`
    );
  }

  const visitedEpochs = new Set<string>();
  const stagedSecrets = new Map<string, Uint8Array>();

  const lookupPrior = (
    spaceId: string,
    docId: string,
    nodeIndex: number,
    epochId: string
  ): Uint8Array | undefined => {
    const scoped = scopedSecretKey(spaceId, docId, nodeIndex, epochId);
    return (
      stagedSecrets.get(scoped) ??
      outNodeSecrets?.get(scoped) ??
      priorNodeSecrets?.get(scoped) ??
      priorNodeSecrets?.get(`${nodeIndex}:${epochId}`)
    );
  };

  const unwrapNodeSecretInEpoch = async (
    curEpoch: RatchetEpochLike,
    curTree: ReconstructedRatchetTree,
    stopAtNodeIndex: number
  ): Promise<Uint8Array<ArrayBuffer>> => {
    const visitKey = encodeInjectiveKey([
      curEpoch.epochId,
      String(stopAtNodeIndex),
    ]);
    if (visitedEpochs.has(visitKey)) {
      throw new Error(
        `Cyclic ratchet epoch reference at "${curEpoch.epochId}"`
      );
    }
    visitedEpochs.add(visitKey);

    const member = curTree.leavesByDeviceId.get(deviceId);
    if (!member) {
      throw new Error(
        `Device "${deviceId}" is not an active member of epoch ${curEpoch.epochId}`
      );
    }
    const { tree: update } = curEpoch;
    const myLeafNode = leafToNodeIndex(member.leafIndex);

    if (
      stopAtNodeIndex !== myLeafNode &&
      !isDescendantOrEqual(myLeafNode, stopAtNodeIndex, update.capacity)
    ) {
      throw new Error(
        `stopAtNodeIndex ${stopAtNodeIndex} is not an ancestor of leaf ${myLeafNode}`
      );
    }

    if (update.path.length === 0) {
      if (
        stopAtNodeIndex !== update.activeRootIndex ||
        member.leafIndex !== update.senderLeafIndex ||
        !update.senderWrap
      ) {
        throw new Error(`Invalid singleton unwrap for device "${deviceId}"`);
      }
      const rootSec = await unwrapSecretWithPrivateKey(
        update.senderWrap,
        agreementPrivateKey,
        member.agreementPublicKey,
        {
          depth: curEpoch.depth,
          docId: curEpoch.docId,
          parentEpochIds: curEpoch.parentEpochIds,
          sourceNodeIndex: update.activeRootIndex,
          spaceId: curEpoch.spaceId,
        }
      );
      stagedSecrets.set(
        scopedSecretKey(
          curEpoch.spaceId,
          curEpoch.docId,
          update.activeRootIndex,
          curEpoch.epochId
        ),
        rootSec
      );
      return rootSec;
    }

    const entryByNode = new Map<number, RatchetPathEntry>();
    for (const entry of update.path) entryByNode.set(entry.nodeIndex, entry);

    const pathNodes = [
      myLeafNode,
      ...ancestorsUpTo(myLeafNode, stopAtNodeIndex, update.capacity),
    ];
    let lowestPos = -1;
    for (let i = 1; i < pathNodes.length; i += 1) {
      if (entryByNode.has(pathNodes[i])) {
        lowestPos = i;
        break;
      }
    }
    const lowestEntry =
      lowestPos > 0 ? entryByNode.get(pathNodes[lowestPos]) : undefined;
    if (!lowestEntry) {
      throw new Error(
        `No valid ratchet wrap found for "${deviceId}" in epoch ${curEpoch.epochId}`
      );
    }

    const belowSet = new Set(pathNodes.slice(0, lowestPos));
    const entryCt = lowestEntry.ciphertexts.find((ct) =>
      belowSet.has(ct.targetNodeIndex)
    );
    if (!entryCt) {
      throw new Error(
        `No valid ratchet wrap found for "${deviceId}" in epoch ${curEpoch.epochId}`
      );
    }

    let recipientPrivKey: CryptoKey;
    let recipientPubKey: string;
    if (entryCt.targetNodeEpochId === 'leaf') {
      if (entryCt.targetNodeIndex !== myLeafNode) {
        throw new Error(
          `Invalid leaf wrap target in epoch ${curEpoch.epochId}`
        );
      }
      recipientPrivKey = agreementPrivateKey;
      recipientPubKey = member.agreementPublicKey;
    } else {
      let priorKey = lookupPrior(
        curEpoch.spaceId,
        curEpoch.docId,
        entryCt.targetNodeIndex,
        entryCt.targetNodeEpochId
      );
      if (!priorKey && epochsById) {
        const ancEpoch = epochsById.get(entryCt.targetNodeEpochId);
        const ancTree = treesByEpochId?.get(entryCt.targetNodeEpochId);
        if (ancEpoch && ancTree) {
          if (
            ancEpoch.spaceId !== curEpoch.spaceId ||
            ancEpoch.docId !== curEpoch.docId ||
            ancEpoch.depth >= curEpoch.depth ||
            !isCausalAncestor(ancEpoch.epochId, curEpoch, epochsById)
          ) {
            throw new Error(
              `Invalid ancestor epoch "${ancEpoch.epochId}" referenced from "${curEpoch.epochId}"`
            );
          }
          priorKey = await unwrapNodeSecretInEpoch(
            ancEpoch,
            ancTree,
            entryCt.targetNodeIndex
          );
          const expectedAncNode = ancTree.internalNodes.get(
            entryCt.targetNodeIndex
          );
          const checkKp = await deriveX25519KeyPairFromSecret(priorKey);
          if (
            !expectedAncNode ||
            expectedAncNode.epochId !== ancEpoch.epochId ||
            expectedAncNode.publicKey !== checkKp.publicKeyRaw
          ) {
            throw new Error('Ancestor internal node publicKey mismatch');
          }
        }
      }
      if (!priorKey) {
        throw new Error(
          `No valid ratchet wrap found for "${deviceId}" in epoch ${curEpoch.epochId}`
        );
      }
      const kp = await deriveX25519KeyPairFromSecret(priorKey);
      recipientPrivKey = kp.privateKey;
      recipientPubKey = kp.publicKeyRaw;
    }

    let curSecret = await unwrapSecretWithPrivateKey(
      entryCt,
      recipientPrivKey,
      recipientPubKey,
      {
        depth: curEpoch.depth,
        docId: curEpoch.docId,
        parentEpochIds: curEpoch.parentEpochIds,
        sourceNodeIndex: lowestEntry.nodeIndex,
        spaceId: curEpoch.spaceId,
      }
    );
    const [lowestKp, lowestCommit] = await Promise.all([
      deriveX25519KeyPairFromSecret(curSecret),
      commitNodeSecret(lowestEntry.nodeIndex, curSecret),
    ]);
    if (
      lowestKp.publicKeyRaw !== lowestEntry.publicKey ||
      lowestCommit !== lowestEntry.secretCommit
    ) {
      throw new Error(
        'Ratchet node publicKey or secretCommit verification failed'
      );
    }
    stagedSecrets.set(
      scopedSecretKey(
        curEpoch.spaceId,
        curEpoch.docId,
        lowestEntry.nodeIndex,
        curEpoch.epochId
      ),
      curSecret
    );

    let curNodeIdx = lowestEntry.nodeIndex;
    let curKp = lowestKp;
    for (let i = lowestPos + 1; i < pathNodes.length; i += 1) {
      const nodeIdx = pathNodes[i];
      const entry = entryByNode.get(nodeIdx);
      if (!entry) continue;

      if (entry.derivedFromChild === curNodeIdx) {
        curSecret = await deriveParentSecret(
          curSecret,
          nodeIdx,
          curEpoch.spaceId,
          curEpoch.docId
        );
      } else {
        const selfCt = entry.ciphertexts.find(
          (ct) =>
            ct.targetNodeIndex === curNodeIdx && ct.targetNodeEpochId === 'self'
        );
        if (!selfCt) {
          throw new Error(
            `Missing self ratchet wrap for ${curNodeIdx} -> ${nodeIdx}`
          );
        }
        curSecret = await unwrapSecretWithPrivateKey(
          selfCt,
          curKp.privateKey,
          curKp.publicKeyRaw,
          {
            depth: curEpoch.depth,
            docId: curEpoch.docId,
            parentEpochIds: curEpoch.parentEpochIds,
            sourceNodeIndex: nodeIdx,
            spaceId: curEpoch.spaceId,
          }
        );
      }

      const [nextKp, commit] = await Promise.all([
        deriveX25519KeyPairFromSecret(curSecret),
        commitNodeSecret(nodeIdx, curSecret),
      ]);
      if (
        nextKp.publicKeyRaw !== entry.publicKey ||
        commit !== entry.secretCommit
      ) {
        throw new Error(
          'Derived ratchet parent publicKey or secretCommit verification failed'
        );
      }
      stagedSecrets.set(
        scopedSecretKey(
          curEpoch.spaceId,
          curEpoch.docId,
          nodeIdx,
          curEpoch.epochId
        ),
        curSecret
      );
      curNodeIdx = nodeIdx;
      curKp = nextKp;
    }

    return curSecret;
  };

  const rootSecret = await unwrapNodeSecretInEpoch(
    epoch,
    tree,
    epoch.tree.activeRootIndex
  );
  // Commit staged node secrets ONLY after the entire path up to activeRootIndex verifies!
  if (outNodeSecrets) {
    for (const [k, v] of stagedSecrets) outNodeSecrets.set(k, v);
  }
  return deriveEpochCryptoKey(rootSecret, {
    depth: epoch.depth,
    docId: epoch.docId,
    parentEpochIds: epoch.parentEpochIds,
    signerDeviceId: epoch.signerDeviceId,
    spaceId: epoch.spaceId,
    treeHash: epoch.tree.treeHash,
  });
}
