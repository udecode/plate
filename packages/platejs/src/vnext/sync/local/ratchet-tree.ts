import {
  deriveX25519KeyPairFromSecret,
  fromBase64Url,
  isAllZero,
} from './crypto';
import {
  commitNodeSecret,
  computeActiveCounts,
  computeActiveRootIndex,
  computeChangedLeavesAndSetters,
  computeMembersHash,
  computeMerkleTreeHash,
  deriveEpochCryptoKey,
  deriveParentSecret,
  isDescendantOrEqual,
  isLeafNodeIndex,
  isPowerOfTwo,
  leafToNodeIndex,
  leftChild,
  mergeBaseInternalNodes,
  mergeBoundedCache,
  nextPowerOfTwo,
  nodeLevel,
  nodeToLeafIndex,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetInternalNode,
  type RatchetPathEntry,
  type RatchetTreeUpdatePayload,
  type ReconstructedRatchetTree,
  resolveSingleNode,
  rightChild,
  verifyRatchetEpochSignature,
  wrapSecretToPublicKey,
} from './ratchet-geometry';
import { scopedSecretKey } from './ratchet-unwrap';

export * from './ratchet-geometry';
export { unwrapRatchetEpochKey } from './ratchet-unwrap';

const HEX64_RE = /^[0-9a-f]{64}$/;

function isValidX25519PubKey(encoded: string): boolean {
  try {
    const raw = fromBase64Url(encoded);
    return raw.byteLength === 32 && !isAllZero(raw);
  } catch {
    return false;
  }
}

function normalizeParentTrees(
  parentTrees: readonly ReconstructedRatchetTree[],
  parentEpochIds: readonly string[]
): ReconstructedRatchetTree[] {
  return parentTrees.map((tree, idx) => {
    const parentEpochId = parentEpochIds[idx];
    if (!parentEpochId) return tree;
    let needsFix = false;
    for (const node of tree.internalNodes.values()) {
      if (node.epochId === 'self') {
        needsFix = true;
        break;
      }
    }
    if (!needsFix) return tree;
    const internalNodes = new Map<number, RatchetInternalNode>();
    for (const [k, node] of tree.internalNodes) {
      internalNodes.set(
        k,
        node.epochId === 'self' ? { ...node, epochId: parentEpochId } : node
      );
    }
    return { ...tree, internalNodes };
  });
}

/** Builds an O(log N) BeeKEM ratchet tree update for a new group epoch. */
export async function buildRatchetTreeUpdate(params: {
  readonly depth: number;
  readonly docId: string;
  readonly epochId?: string;
  readonly hashCache?: Map<string, string>;
  readonly members: readonly RatchetEpochMember[];
  readonly outNodeSecrets?: Map<string, Uint8Array>;
  readonly parentEpochIds: readonly string[];
  readonly parentTrees: readonly ReconstructedRatchetTree[];
  readonly revokedOrExcludedDeviceIds: readonly string[];
  readonly signerDeviceId: string;
  readonly spaceId: string;
}): Promise<{
  readonly epochKey: CryptoKey;
  readonly pathNodeSecrets: ReadonlyMap<number, Uint8Array>;
  readonly tree: ReconstructedRatchetTree;
  readonly update: RatchetTreeUpdatePayload;
}> {
  const {
    depth,
    docId,
    epochId,
    hashCache,
    members,
    outNodeSecrets,
    parentEpochIds,
    parentTrees: rawParentTrees,
    revokedOrExcludedDeviceIds,
    signerDeviceId,
    spaceId,
  } = params;
  const parentTrees = normalizeParentTrees(rawParentTrees, parentEpochIds);
  if (members.length === 0) {
    throw new Error('Cannot build ratchet tree update with zero members');
  }

  const leavesByIndex = new Map<number, RatchetEpochMember>();
  const leavesByDeviceId = new Map<string, RatchetEpochMember>();
  let maxLeaf = 0;
  for (const m of members) {
    if (!Number.isSafeInteger(m.leafIndex) || m.leafIndex < 0) {
      throw new RangeError(`Invalid leafIndex ${String(m.leafIndex)}`);
    }
    if (leavesByIndex.has(m.leafIndex) || leavesByDeviceId.has(m.deviceId)) {
      throw new Error(`Duplicate leafIndex or deviceId for "${m.deviceId}"`);
    }
    leavesByIndex.set(m.leafIndex, m);
    leavesByDeviceId.set(m.deviceId, m);
    if (m.leafIndex > maxLeaf) maxLeaf = m.leafIndex;
  }

  let capacity = nextPowerOfTwo(Math.max(1, maxLeaf + 1));
  for (const { capacity: parentCap } of parentTrees) {
    if (parentCap > capacity) capacity = parentCap;
  }

  const signer = leavesByDeviceId.get(signerDeviceId);
  if (!signer) {
    throw new Error(
      `Signer "${signerDeviceId}" is not in the epoch member set`
    );
  }

  const activeLeafIndices = [...leavesByIndex.keys()].sort((a, b) => a - b);
  const activeRootIndex = computeActiveRootIndex(activeLeafIndices, capacity);
  const activeCounts = computeActiveCounts(leavesByIndex, capacity);
  const stagedCache = new Map<string, string>();
  const scope = { docId, spaceId };

  if (activeLeafIndices.length === 1) {
    const rootSecret = new Uint8Array(new ArrayBuffer(32));
    globalThis.crypto.getRandomValues(rootSecret);
    const emptyInternal = new Map<number, RatchetInternalNode>();
    const [senderWrap, treeHash] = await Promise.all([
      wrapSecretToPublicKey(rootSecret, signer.agreementPublicKey, {
        depth,
        docId,
        parentEpochIds,
        sourceNodeIndex: activeRootIndex,
        spaceId,
        targetNodeEpochId: 'leaf',
        targetNodeIndex: leafToNodeIndex(signer.leafIndex),
      }),
      computeMerkleTreeHash(
        capacity,
        leavesByIndex,
        emptyInternal,
        activeCounts,
        scope,
        hashCache,
        stagedCache
      ),
    ]);
    mergeBoundedCache(hashCache, stagedCache);
    const epochKey = await deriveEpochCryptoKey(rootSecret, {
      depth,
      docId,
      parentEpochIds,
      signerDeviceId,
      spaceId,
      treeHash,
    });
    if (epochId && outNodeSecrets) {
      outNodeSecrets.set(
        scopedSecretKey(spaceId, docId, activeRootIndex, epochId),
        rootSecret
      );
    }
    return {
      epochKey,
      pathNodeSecrets: new Map<number, Uint8Array>([
        [activeRootIndex, rootSecret],
      ]),
      tree: {
        activeRootIndex,
        capacity,
        internalNodes: emptyInternal,
        leavesByDeviceId,
        leavesByIndex,
        treeHash,
      },
      update: {
        activeRootIndex,
        capacity,
        path: [],
        senderLeafIndex: signer.leafIndex,
        senderWrap,
        treeHash,
      },
    };
  }

  const { dirtyLeaves, invalidatedSetters } = computeChangedLeavesAndSetters(
    parentTrees,
    leavesByIndex,
    leavesByDeviceId,
    signer.leafIndex
  );
  for (const rev of revokedOrExcludedDeviceIds) invalidatedSetters.add(rev);

  const { baseNodes, dirtyInternalNodes } = mergeBaseInternalNodes(
    parentTrees,
    capacity,
    invalidatedSetters,
    dirtyLeaves,
    activeRootIndex,
    activeCounts
  );

  const nodesToUpdate = [...dirtyInternalNodes]
    .filter(
      (idx) =>
        isDescendantOrEqual(idx, activeRootIndex, capacity) &&
        (activeCounts.get(leftChild(idx)) ?? 0) > 0 &&
        (activeCounts.get(rightChild(idx)) ?? 0) > 0
    )
    .sort((a, b) => {
      const la = nodeLevel(a);
      const lb = nodeLevel(b);
      return la !== lb ? la - lb : a - b;
    });

  const workingNodes = new Map<number, RatchetInternalNode>(baseNodes);
  const pathNodeSecrets = new Map<number, Uint8Array>();
  const createdInThisEpoch = new Set<number>();
  const pathEntries: RatchetPathEntry[] = [];

  for (const u of nodesToUpdate) {
    const tL = resolveSingleNode(leftChild(u), activeCounts, workingNodes);
    const tR = resolveSingleNode(rightChild(u), activeCounts, workingNodes);

    let secret: Uint8Array;
    let derivedFromChild: number | undefined;
    const wrapTargets: number[] = [];

    const secretL = createdInThisEpoch.has(tL)
      ? pathNodeSecrets.get(tL)
      : undefined;
    const secretR = createdInThisEpoch.has(tR)
      ? pathNodeSecrets.get(tR)
      : undefined;

    if (secretL) {
      derivedFromChild = tL;
      secret = await deriveParentSecret(secretL, u, spaceId, docId);
      wrapTargets.push(tR);
    } else if (secretR) {
      derivedFromChild = tR;
      secret = await deriveParentSecret(secretR, u, spaceId, docId);
      wrapTargets.push(tL);
    } else {
      const rand = new Uint8Array(new ArrayBuffer(32));
      globalThis.crypto.getRandomValues(rand);
      secret = rand;
      wrapTargets.push(tL, tR);
    }

    const [kp, secretCommit] = await Promise.all([
      deriveX25519KeyPairFromSecret(secret),
      commitNodeSecret(u, secret),
    ]);

    const ciphertexts = await Promise.all(
      wrapTargets.map((targetIdx) => {
        let targetPubKey: string;
        let targetEpochId: string;
        if (isLeafNodeIndex(targetIdx)) {
          const leafMember = leavesByIndex.get(nodeToLeafIndex(targetIdx));
          if (!leafMember) {
            throw new Error(`Missing leaf member at ${targetIdx}`);
          }
          targetPubKey = leafMember.agreementPublicKey;
          targetEpochId = 'leaf';
        } else {
          const intNode = workingNodes.get(targetIdx);
          if (!intNode) {
            throw new Error(`Missing internal node at ${targetIdx}`);
          }
          targetPubKey = intNode.publicKey;
          targetEpochId = createdInThisEpoch.has(targetIdx)
            ? 'self'
            : intNode.epochId;
        }
        return wrapSecretToPublicKey(secret, targetPubKey, {
          depth,
          docId,
          parentEpochIds,
          sourceNodeIndex: u,
          spaceId,
          targetNodeEpochId: targetEpochId,
          targetNodeIndex: targetIdx,
        });
      })
    );
    ciphertexts.sort((a, b) => a.targetNodeIndex - b.targetNodeIndex);

    pathNodeSecrets.set(u, secret);
    createdInThisEpoch.add(u);
    workingNodes.set(u, {
      epochId: 'self',
      publicKey: kp.publicKeyRaw,
      setterDeviceId: signerDeviceId,
    });
    pathEntries.push({
      ciphertexts,
      ...(derivedFromChild !== undefined ? { derivedFromChild } : {}),
      nodeIndex: u,
      publicKey: kp.publicKeyRaw,
      secretCommit,
    });
  }

  const rootSecret = pathNodeSecrets.get(activeRootIndex);
  if (!rootSecret) {
    throw new Error(
      'Active root secret was not produced during ratchet update'
    );
  }

  const treeHash = await computeMerkleTreeHash(
    capacity,
    leavesByIndex,
    workingNodes,
    activeCounts,
    scope,
    hashCache,
    stagedCache
  );
  mergeBoundedCache(hashCache, stagedCache);
  const epochKey = await deriveEpochCryptoKey(rootSecret, {
    depth,
    docId,
    parentEpochIds,
    signerDeviceId,
    spaceId,
    treeHash,
  });

  if (epochId) {
    for (const entry of pathEntries) {
      workingNodes.set(entry.nodeIndex, {
        epochId,
        publicKey: entry.publicKey,
        setterDeviceId: signerDeviceId,
      });
      const sec = pathNodeSecrets.get(entry.nodeIndex);
      if (outNodeSecrets && sec) {
        outNodeSecrets.set(
          scopedSecretKey(spaceId, docId, entry.nodeIndex, epochId),
          sec
        );
      }
    }
  }

  return {
    epochKey,
    pathNodeSecrets,
    tree: {
      activeRootIndex,
      capacity,
      internalNodes: workingNodes,
      leavesByDeviceId,
      leavesByIndex,
      treeHash,
    },
    update: {
      activeRootIndex,
      capacity,
      path: pathEntries,
      senderLeafIndex: signer.leafIndex,
      treeHash,
    },
  };
}

/**
 * Verifies a RatchetTreeUpdatePayload (including strict leafIndex/duplicate checks,
 * path ordering, wrap coverage, ciphertext IV/key lengths, membersHash, Ed25519
 * signature, and staged non-poisoning Merkle treeHash).
 */
export async function verifyAndApplyRatchetTreeUpdate(params: {
  readonly epoch: RatchetEpochLike;
  readonly hashCache?: Map<string, string>;
  readonly members: readonly RatchetEpochMember[];
  readonly parentTrees: readonly ReconstructedRatchetTree[];
  readonly requireSignature?: boolean;
  readonly revokedOrExcludedDeviceIds: readonly string[];
}): Promise<
  | { readonly ok: true; readonly tree: ReconstructedRatchetTree }
  | { readonly message: string; readonly ok: false }
> {
  const {
    epoch,
    hashCache,
    members,
    parentTrees: rawParentTrees,
    requireSignature = true,
    revokedOrExcludedDeviceIds,
  } = params;
  const parentTrees = normalizeParentTrees(
    rawParentTrees,
    epoch.parentEpochIds
  );
  const { tree: update } = epoch;

  if (!isPowerOfTwo(update.capacity)) {
    return {
      message: `Capacity ${update.capacity} is not a valid power of two`,
      ok: false,
    };
  }
  if (epoch.parentEpochIds.length !== parentTrees.length) {
    return {
      message: `parentTrees count ${parentTrees.length} does not match parentEpochIds count ${epoch.parentEpochIds.length}`,
      ok: false,
    };
  }

  const leavesByIndex = new Map<number, RatchetEpochMember>();
  const leavesByDeviceId = new Map<string, RatchetEpochMember>();
  let maxLeaf = 0;
  for (const m of members) {
    if (
      !Number.isSafeInteger(m.leafIndex) ||
      m.leafIndex < 0 ||
      m.leafIndex >= update.capacity
    ) {
      return {
        message: `Member "${m.deviceId}" leafIndex ${String(m.leafIndex)} is invalid`,
        ok: false,
      };
    }
    if (leavesByIndex.has(m.leafIndex)) {
      return { message: `Duplicate leafIndex ${m.leafIndex}`, ok: false };
    }
    if (leavesByDeviceId.has(m.deviceId)) {
      return { message: `Duplicate deviceId "${m.deviceId}"`, ok: false };
    }
    leavesByIndex.set(m.leafIndex, m);
    leavesByDeviceId.set(m.deviceId, m);
    if (m.leafIndex > maxLeaf) maxLeaf = m.leafIndex;
  }

  const expectedMembersHash = await computeMembersHash(members);
  if (epoch.membersHash !== expectedMembersHash) {
    return { message: 'Epoch membersHash mismatch', ok: false };
  }

  let expectedCapacity = nextPowerOfTwo(Math.max(1, maxLeaf + 1));
  for (const { capacity: parentCap } of parentTrees) {
    if (parentCap > expectedCapacity) expectedCapacity = parentCap;
  }
  if (update.capacity !== expectedCapacity) {
    return {
      message: `Capacity ${update.capacity} does not match expected ${expectedCapacity}`,
      ok: false,
    };
  }

  const senderMember = leavesByDeviceId.get(epoch.signerDeviceId);
  if (!senderMember) {
    return {
      message: `Epoch signer "${epoch.signerDeviceId}" is not an active member`,
      ok: false,
    };
  }
  if (update.senderLeafIndex !== senderMember.leafIndex) {
    return {
      message: `senderLeafIndex ${update.senderLeafIndex} does not match signer leaf ${senderMember.leafIndex}`,
      ok: false,
    };
  }

  if (requireSignature || epoch.signature !== undefined) {
    const validSig = await verifyRatchetEpochSignature(
      epoch,
      senderMember.signingPublicKey
    );
    if (!validSig) {
      return {
        message: `Invalid or missing Ed25519 signature for epoch ${epoch.epochId}`,
        ok: false,
      };
    }
  }

  const activeLeafIndices = [...leavesByIndex.keys()].sort((a, b) => a - b);
  const expectedActiveRoot = computeActiveRootIndex(
    activeLeafIndices,
    expectedCapacity
  );
  if (update.activeRootIndex !== expectedActiveRoot) {
    return {
      message: `activeRootIndex ${update.activeRootIndex} does not match expected ${expectedActiveRoot}`,
      ok: false,
    };
  }

  const activeCounts = computeActiveCounts(leavesByIndex, expectedCapacity);
  const stagedCache = new Map<string, string>();
  const scope = { docId: epoch.docId, spaceId: epoch.spaceId };

  if (activeLeafIndices.length === 1) {
    if (update.path.length !== 0 || !update.senderWrap) {
      return {
        message: 'Singleton ratchet tree must have empty path and senderWrap',
        ok: false,
      };
    }
    const emptyInternal = new Map<number, RatchetInternalNode>();
    const computedHash = await computeMerkleTreeHash(
      expectedCapacity,
      leavesByIndex,
      emptyInternal,
      activeCounts,
      scope,
      hashCache,
      stagedCache
    );
    if (computedHash !== update.treeHash) {
      return { message: 'Ratchet treeHash mismatch', ok: false };
    }
    mergeBoundedCache(hashCache, stagedCache);
    return {
      ok: true,
      tree: {
        activeRootIndex: expectedActiveRoot,
        capacity: expectedCapacity,
        internalNodes: emptyInternal,
        leavesByDeviceId,
        leavesByIndex,
        treeHash: computedHash,
      },
    };
  }

  const { dirtyLeaves, invalidatedSetters } = computeChangedLeavesAndSetters(
    parentTrees,
    leavesByIndex,
    leavesByDeviceId,
    senderMember.leafIndex
  );
  for (const rev of revokedOrExcludedDeviceIds) invalidatedSetters.add(rev);

  const { baseNodes, dirtyInternalNodes } = mergeBaseInternalNodes(
    parentTrees,
    expectedCapacity,
    invalidatedSetters,
    dirtyLeaves,
    expectedActiveRoot,
    activeCounts
  );

  const requiredNodes = new Set<number>(
    [...dirtyInternalNodes].filter(
      (idx) =>
        isDescendantOrEqual(idx, expectedActiveRoot, expectedCapacity) &&
        (activeCounts.get(leftChild(idx)) ?? 0) > 0 &&
        (activeCounts.get(rightChild(idx)) ?? 0) > 0
    )
  );

  const workingNodes = new Map<number, RatchetInternalNode>(baseNodes);
  const seenNodes = new Set<number>();
  let prevLevel = -1;
  let prevNode = -1;

  for (const entry of update.path) {
    if (
      !Number.isSafeInteger(entry.nodeIndex) ||
      entry.nodeIndex < 0 ||
      entry.nodeIndex >= 2 * expectedCapacity - 1 ||
      isLeafNodeIndex(entry.nodeIndex)
    ) {
      return {
        message: `Invalid internal nodeIndex ${entry.nodeIndex}`,
        ok: false,
      };
    }
    const lvl = nodeLevel(entry.nodeIndex);
    if (lvl < prevLevel || (lvl === prevLevel && entry.nodeIndex <= prevNode)) {
      return {
        message: `Out-of-order path entry at node ${entry.nodeIndex}`,
        ok: false,
      };
    }
    prevLevel = lvl;
    prevNode = entry.nodeIndex;

    if (!requiredNodes.has(entry.nodeIndex) || seenNodes.has(entry.nodeIndex)) {
      return {
        message: `Unexpected or duplicate path node ${entry.nodeIndex}`,
        ok: false,
      };
    }
    if (!isValidX25519PubKey(entry.publicKey)) {
      return {
        message: `Invalid publicKey at path node ${entry.nodeIndex}`,
        ok: false,
      };
    }
    if (!HEX64_RE.test(entry.secretCommit)) {
      return {
        message: `Invalid secretCommit at path node ${entry.nodeIndex}`,
        ok: false,
      };
    }

    const expectedWrapCount = entry.derivedFromChild !== undefined ? 1 : 2;
    if (entry.ciphertexts.length !== expectedWrapCount) {
      return {
        message: `Path node ${entry.nodeIndex} has ${entry.ciphertexts.length} wraps, expected ${expectedWrapCount}`,
        ok: false,
      };
    }
    const tL = resolveSingleNode(
      leftChild(entry.nodeIndex),
      activeCounts,
      workingNodes
    );
    const tR = resolveSingleNode(
      rightChild(entry.nodeIndex),
      activeCounts,
      workingNodes
    );
    const expectedTargets =
      entry.derivedFromChild === tL
        ? new Set([tR])
        : entry.derivedFromChild === tR
          ? new Set([tL])
          : entry.derivedFromChild === undefined
            ? new Set([tL, tR])
            : null;
    if (!expectedTargets) {
      return {
        message: `Invalid derivedFromChild on node ${entry.nodeIndex}`,
        ok: false,
      };
    }
    if (
      entry.derivedFromChild !== undefined &&
      !seenNodes.has(entry.derivedFromChild)
    ) {
      return {
        message: `derivedFromChild ${entry.derivedFromChild} was not created in this epoch`,
        ok: false,
      };
    }
    for (const ct of entry.ciphertexts) {
      if (!expectedTargets.has(ct.targetNodeIndex)) {
        return {
          message: `Unexpected wrap target ${ct.targetNodeIndex}`,
          ok: false,
        };
      }
      const expectedTargetEpochId = isLeafNodeIndex(ct.targetNodeIndex)
        ? 'leaf'
        : seenNodes.has(ct.targetNodeIndex)
          ? 'self'
          : workingNodes.get(ct.targetNodeIndex)?.epochId;
      if (
        expectedTargetEpochId === undefined ||
        ct.targetNodeEpochId !== expectedTargetEpochId
      ) {
        return {
          message: `Invalid targetNodeEpochId "${ct.targetNodeEpochId}" for target ${ct.targetNodeIndex} on node ${entry.nodeIndex}`,
          ok: false,
        };
      }
      try {
        if (
          fromBase64Url(ct.iv).byteLength !== 12 ||
          !isValidX25519PubKey(ct.ephemeralPublicKey)
        ) {
          return {
            message: `Malformed ciphertext on node ${entry.nodeIndex}`,
            ok: false,
          };
        }
      } catch {
        return {
          message: `Malformed ciphertext encoding on node ${entry.nodeIndex}`,
          ok: false,
        };
      }
      expectedTargets.delete(ct.targetNodeIndex);
    }
    if (expectedTargets.size > 0) {
      return {
        message: `Omitted required wrap target on node ${entry.nodeIndex}`,
        ok: false,
      };
    }

    seenNodes.add(entry.nodeIndex);
    workingNodes.set(entry.nodeIndex, {
      epochId: 'self',
      publicKey: entry.publicKey,
      setterDeviceId: epoch.signerDeviceId,
    });
  }

  if (seenNodes.size !== requiredNodes.size) {
    return {
      message: `Path updated ${seenNodes.size} nodes, expected ${requiredNodes.size}`,
      ok: false,
    };
  }

  const computedHash = await computeMerkleTreeHash(
    expectedCapacity,
    leavesByIndex,
    workingNodes,
    activeCounts,
    scope,
    hashCache,
    stagedCache
  );
  if (computedHash !== update.treeHash) {
    return { message: 'Ratchet treeHash mismatch', ok: false };
  }
  mergeBoundedCache(hashCache, stagedCache);

  for (const entry of update.path) {
    workingNodes.set(entry.nodeIndex, {
      epochId: epoch.epochId,
      publicKey: entry.publicKey,
      setterDeviceId: epoch.signerDeviceId,
    });
  }

  return {
    ok: true,
    tree: {
      activeRootIndex: expectedActiveRoot,
      capacity: expectedCapacity,
      internalNodes: workingNodes,
      leavesByDeviceId,
      leavesByIndex,
      treeHash: computedHash,
    },
  };
}
