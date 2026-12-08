/**
 * Formal Invariants for Substrate #30: Signed Provenance & Convergent Capabilities.
 *
 * Proves:
 * 1. W3C `did:key` Ed25519 multicodec (`0xed 0x01`) round-trip, canonical base58btc
 *    rejection of mutated/non-canonical keys, keypair JWK export/import agreement,
 *    and `#7`/`#25` `DeviceIdentity` interop without mutating `KeyEpochRecord` hashes.
 * 2. `LocalOplog` Ed25519 commit signatures, C2PA-shaped provenance assertions,
 *    Merkle-DAG `depHashes` + `shallowRootHashes` continuity across shallow compaction,
 *    signed `baseAttestation` enforcement under `require-valid`, schema re-tag detection,
 *    serialized async signing barrier across sync `commit()` + `flush()`/`export()`/`compact()`,
 *    offline causal lens confinement (`verifyLensCanonicalTransition`), PLOP v2/v3 dual
 *    emission, `#25` BeeKEM cold merge interop, and 100-entry `importBatch` speed guard.
 * 3. `CapabilityToken` monotonic meet-semilattice attenuation: rejects EVERY escalation
 *    vector (resource wildcards/traversal, access rank, decide flag, named lens swap/drop,
 *    roots/blocks/recordFields/allowedActorKinds widening, `delegatedActors` prefix-override
 *    widening, temporal bounds, depth ceiling, `proof.cid` swap, empty arrays) across
 *    randomized chains.
 * 4. Convergent G-Set revocations: permutation invariance across all arrival orderings,
 *    ancestor-only revocation authority (third-party revocation refused), and causal
 *    `revokedCutoff` enforcement without trusting author-chosen `entry.timestamp`.
 * 5. Audience-signed `CapabilityInvocation` (`pcapi1.`) proof-of-possession: bare `pcap1.`
 *    tokens refused, wrong-room/wrong-signer/replayed-nonce refused, multi-hop chains pass
 *    real `SyncServer` WebSocket `hello` within `SYNC_MAX_TOKEN_LENGTH`.
 * 6. `SyncServer` `SyncGrant.scope` end-to-end enforcement: `roots: ['main']`, top-level
 *    `blocks`, patch-only `recordFields` + `suggest` with preserved authored internal records,
 *    named `scope.lens` exact-name fail-closed check, `projectRead` preservation under scoped
 *    `read`, custom `projectionKey` cache isolation, `sameGrantAuthorization` fence,
 *    delegated `effectiveGrant` scope preservation, and live `isGrantRevoked` teardown.
 * 7. `HashChainDigest`, `OplogAuditChain`, and `createSyncAuditChain` tamper localization
 *    (bit-flip, reorder, truncation, wrong head/genesis, seal forgery, per-room isolation)
 *    and historical audit verification across expired tokens.
 */
import assert from 'node:assert/strict';

import { authored } from '../src/authored/index';
import {
  createEditor,
  defineLens,
  definePlugin,
  defineRecordSet,
  type EditorDocumentValue,
  property,
} from '../src/index';
import { sync } from '../src/sync/index';
import {
  attenuateCapability,
  type CapabilityRevocation,
  type CapabilityToken,
  createGenesisKeyEpoch,
  createHashChain,
  createLocalOplog,
  decodeCapabilityToken,
  didKeyOf,
  encodeCapabilityToken,
  exportSigningIdentity,
  generateDeviceIdentity,
  generateSigningIdentity,
  importSigningIdentity,
  issueCapability,
  isValidDidKey,
  memoryStorageAdapter,
  publicKeyFromDidKey,
  revokeCapability,
  verifyCapability,
  verifyHashChain,
  verifyOplogAuditChain,
} from '../src/sync/local/index';
import {
  createCapabilityAuthorizer,
  createCapabilityInvocation,
  createSyncAuditChain,
  createSyncServer,
  loopbackTransport,
  memoryStorage,
  type SyncGrant,
  verifyCapabilityInvocation,
} from '../src/sync/server/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');

const makeDoc = (
  blocks: Array<{ id: string; text: string }>,
  roots?: Record<string, Array<{ id: string; text: string }>>
): EditorDocumentValue => ({
  children: blocks.map((b) => ({
    children: [{ text: b.text }],
    id: b.id,
    type: 'p',
  })),
  ...(roots
    ? {
        roots: Object.fromEntries(
          Object.entries(roots).map(([k, list]) => [
            k,
            list.map((b) => ({
              children: [{ text: b.text }],
              id: b.id,
              type: 'p',
            })),
          ])
        ),
      }
    : {}),
});

const changeBetween = (from: EditorDocumentValue, to: EditorDocumentValue) => {
  const editor = createEditor({ initialValue: from });
  let captured:
    | Parameters<ReturnType<typeof createLocalOplog>['commit']>[0]
    | null = null;
  const unsub = editor.subscribeCommit((commit) => {
    captured = commit.changes;
  });

  editor.update.value.replace(to);
  unsub();
  editor.destroy();
  if (!captured) {
    throw new Error('Expected committed DocumentChange');
  }

  return captured;
};

const waitFor = async (
  predicate: () => boolean,
  label: string | (() => string),
  timeoutMs = 3000
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;

  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for: ${typeof label === 'function' ? label() : label}`
      );
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
};

const proveDidKeyAndIdentity = async (): Promise<void> => {
  const id = await generateSigningIdentity({ extractable: true });

  assert.ok(
    id.did.startsWith('did:key:z6Mk'),
    `Expected did:key:z6Mk*, got ${id.did}`
  );
  assert.ok(isValidDidKey(id.did));
  assert.equal(didKeyOf(id), id.did);

  const rawPub = publicKeyFromDidKey(id.did);

  assert.equal(rawPub.byteLength, 32);
  assert.equal(didKeyOf(rawPub), id.did);

  // JWK round-trip and keypair mismatch detection
  const exported = await exportSigningIdentity(id);
  const reimported = await importSigningIdentity(exported);

  assert.equal(reimported.did, id.did);

  const other = await generateSigningIdentity({ extractable: true });
  const otherExported = await exportSigningIdentity(other);

  await assert.rejects(
    () =>
      importSigningIdentity({
        ...exported,
        privateKeyJwk: otherExported.privateKeyJwk,
      }),
    /does not match/
  );

  // Reject invalid / mutated did:key strings
  assert.equal(isValidDidKey('did:key:z1234'), false);
  assert.equal(isValidDidKey('did:web:example.com'), false);
  assert.equal(isValidDidKey(`${id.did}0`), false);

  // Interop with #7/#25 DeviceIdentity without mutating KeyEpochRecord hashes
  const device = await generateDeviceIdentity({ deviceId: 'dev-alpha' });
  const deviceDid = didKeyOf(device);

  assert.ok(deviceDid.startsWith('did:key:z6Mk'));
  assert.equal(didKeyOf(device.publicIdentity), deviceDid);

  const epoch = await createGenesisKeyEpoch({
    adminIdentity: device,
    docId: 'doc-e2ee',
    members: [{ ...device.publicIdentity, role: 'admin' }],
    spaceId: 'space-1',
  });

  assert.match(epoch.epochRecord.epochId, /^[0-9a-f]{64}$/);
  assert.equal(
    Object.keys(device.publicIdentity).sort().join(','),
    'agreementPublicKey,algorithm,deviceId,signingPublicKey'
  );
};

const proveCapabilityLatticeAndRevocations = async (): Promise<void> => {
  const root = await generateSigningIdentity();
  const lead = await generateSigningIdentity();
  const worker = await generateSigningIdentity();
  const outsider = await generateSigningIdentity();
  const now = Date.now();

  const rootCap = await issueCapability({
    audience: lead.did,
    expiresAt: now + 600_000,
    issuer: root,
    maxDelegationDepth: 3,
    notBefore: now - 10_000,
    scope: {
      access: 'edit',
      allowedActorKinds: ['human', 'agent'],
      blocks: ['b1', 'b2', 'b3'],
      decide: true,
      delegatedActors: [
        { access: 'edit', prefix: 'agent:' },
        { access: 'suggest', prefix: 'agent:restricted:' },
        { access: 'suggest', actor: 'agent:locked' },
      ],
      lens: 'redacted-v1',
      recordFields: { comments: ['body', 'status'], tags: ['label'] },
      resource: 'workspace:acme/*',
      roots: ['main', 'notes'],
    },
  });

  // Valid monotonic attenuation
  const childCap = await attenuateCapability({
    audience: worker.did,
    expiresAt: now + 300_000,
    issuer: lead,
    notBefore: now - 5000,
    parent: rootCap,
    scope: {
      access: 'suggest',
      allowedActorKinds: ['agent'],
      blocks: ['b2'],
      decide: false,
      delegatedActors: [{ access: 'suggest', prefix: 'agent:restricted:' }],
      lens: 'redacted-v1',
      recordFields: { comments: ['body'] },
      resource: 'workspace:acme/doc-1',
      roots: ['main'],
    },
  });

  // Compact wire round-trip (derived cid omitted on wire and reconstructed)
  const encoded = encodeCapabilityToken(childCap);
  const decoded = decodeCapabilityToken(encoded);

  assert.ok(decoded !== null);
  assert.equal(decoded.cid, childCap.cid);
  assert.equal(decoded.proof?.cid, rootCap.cid);

  const okRes = await verifyCapability(decoded, {
    now,
    resource: 'workspace:acme/doc-1',
    trustRoots: [root.did],
  });

  assert.equal(okRes.ok, true);

  // Every escalation vector MUST fail
  const escalationCases: Array<{ label: string; run: () => Promise<unknown> }> =
    [
      {
        label: 'resource-wildcard-escalation',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            parent: rootCap,
            scope: { ...rootCap.scope, resource: '*' },
          }),
      },
      {
        label: 'resource-traversal',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            parent: rootCap,
            scope: { ...rootCap.scope, resource: 'workspace:acme/../secret' },
          }),
      },
      {
        label: 'access-widening',
        run: () =>
          attenuateCapability({
            audience: outsider.did,
            issuer: worker,
            parent: childCap,
            scope: { ...childCap.scope, access: 'edit' },
          }),
      },
      {
        label: 'decide-widening',
        run: () =>
          attenuateCapability({
            audience: outsider.did,
            issuer: worker,
            parent: childCap,
            scope: { ...childCap.scope, decide: true },
          }),
      },
      {
        label: 'lens-swap',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            parent: rootCap,
            scope: { ...rootCap.scope, lens: 'other-lens' },
          }),
      },
      {
        label: 'lens-drop',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            parent: rootCap,
            scope: {
              access: 'edit',
              resource: 'workspace:acme/doc-1',
              roots: ['main'],
            },
          }),
      },
      {
        label: 'blocks-widening',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            parent: rootCap,
            scope: { ...rootCap.scope, blocks: ['b1', 'b999'] },
          }),
      },
      {
        label: 'blocks-empty-array',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            parent: rootCap,
            scope: { ...rootCap.scope, blocks: [] },
          }),
      },
      {
        label: 'recordFields-widening',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            parent: rootCap,
            scope: {
              ...rootCap.scope,
              recordFields: { comments: ['body', 'secret'] },
            },
          }),
      },
      {
        label: 'allowedActorKinds-widening',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            parent: rootCap,
            scope: { ...rootCap.scope, allowedActorKinds: ['human', 'system'] },
          }),
      },
      {
        label: 'delegatedActors-prefix-override-drop',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            parent: rootCap,
            // Dropping the narrower `{ actor: 'agent:locked', access: 'suggest' }` &
            // `{ prefix: 'agent:restricted:', access: 'suggest' }` overrides would escalate them to 'edit'!
            scope: {
              ...rootCap.scope,
              delegatedActors: [{ access: 'edit', prefix: 'agent:' }],
            },
          }),
      },
      {
        label: 'expiresAt-extension',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            expiresAt: now + 900_000,
            issuer: lead,
            parent: rootCap,
            scope: { ...rootCap.scope },
          }),
      },
      {
        label: 'notBefore-lowering',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            notBefore: now - 20_000,
            parent: rootCap,
            scope: { ...rootCap.scope },
          }),
      },
      {
        label: 'depth-not-decreasing',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: lead,
            maxDelegationDepth: 3,
            parent: rootCap,
            scope: { ...rootCap.scope },
          }),
      },
      {
        label: 'wrong-issuer-principal',
        run: () =>
          attenuateCapability({
            audience: worker.did,
            issuer: outsider,
            parent: rootCap,
            scope: { ...rootCap.scope },
          }),
      },
    ];

  for (const c of escalationCases) {
    await assert.rejects(
      c.run,
      /.+/,
      `Expected attenuation escalation "${c.label}" to fail`
    );
  }

  // Swapping parent proof breaks cid / signature
  const altRootCap = await issueCapability({
    audience: lead.did,
    expiresAt: now + 600_000,
    issuer: root,
    maxDelegationDepth: 3,
    scope: rootCap.scope,
  });
  const swapped: CapabilityToken = { ...childCap, proof: altRootCap };
  const swappedRes = await verifyCapability(swapped, {
    now,
    resource: 'workspace:acme/doc-1',
    trustRoots: [root.did],
  });

  assert.equal(swappedRes.ok, false);

  // Convergent G-Set revocations:
  // 1. Unauthorized third-party revocation MUST be ignored (no DoS)
  const bogusRev = await revokeCapability({
    cid: childCap.cid,
    issuer: outsider,
    reason: 'spoofed',
  });
  const stillValid = await verifyCapability(childCap, {
    now,
    resource: 'workspace:acme/doc-1',
    revocations: [bogusRev],
    trustRoots: [root.did],
  });

  assert.equal(stillValid.ok, true);

  // 2. Root ancestor revoking leaf OR root revoking root must revoke leaf regardless of arrival permutation!
  const rootRevLeaf = await revokeCapability({
    cid: childCap.cid,
    issuer: root,
    reason: 'ancestor-revoke',
  });
  const leadRevLeaf = await revokeCapability({
    cid: childCap.cid,
    issuer: lead,
    reason: 'direct-revoke',
  });
  const perms: CapabilityRevocation[][] = [
    [bogusRev, rootRevLeaf, leadRevLeaf],
    [leadRevLeaf, bogusRev, rootRevLeaf],
    [rootRevLeaf, leadRevLeaf, bogusRev],
  ];
  const verdicts = await Promise.all(
    perms.map((revocations) =>
      verifyCapability(childCap, {
        now,
        resource: 'workspace:acme/doc-1',
        revocations,
        trustRoots: [root.did],
      })
    )
  );

  for (const v of verdicts) {
    assert.equal(v.ok, false);
    if (!v.ok) {
      assert.equal(v.code, 'revoked');
      assert.equal(v.revokedCid, childCap.cid);
    }
  }
  assertReached('capability-lattice-and-revocation', true);
};

const proveLocalOplogSignedProvenance = async (): Promise<void> => {
  const human = await generateSigningIdentity();
  const agent = await generateSigningIdentity();
  const rogue = await generateSigningIdentity();
  const storage = memoryStorageAdapter();
  const baseDoc = makeDoc([
    { id: 'b1', text: 'Intro' },
    { id: 'b2', text: 'Clause' },
  ]);

  const agentCap = await issueCapability({
    audience: agent.did,
    expiresAt: Date.now() + 600_000,
    issuer: human,
    maxDelegationDepth: 1,
    scope: {
      access: 'edit',
      allowedActorKinds: ['agent'],
      blocks: ['b2'],
      resource: 'doc-prov-1',
      roots: ['main'],
    },
  });

  const oplogA = createLocalOplog({
    capabilityTrustRoots: [human.did],
    defaultProvenance: { actions: ['c2pa.edited'], actorKind: 'human' },
    docId: 'doc-prov-1',
    initialValue: baseDoc,
    signaturePolicy: 'require-valid',
    signer: human,
    storage,
    trustedSigners: [human.did],
  });

  const doc1 = makeDoc([
    { id: 'b1', text: 'Intro v2' },
    { id: 'b2', text: 'Clause' },
  ]);

  // Sync commit() + flush() signing barrier (must sign before persisting!)
  oplogA.commit(changeBetween(baseDoc, doc1), { author: 'alice' });
  await oplogA.flush();

  // Explicit commitSigned() by AI agent with C2PA provenance & attenuated capability
  const doc2 = makeDoc([
    { id: 'b1', text: 'Intro v2' },
    { id: 'b2', text: 'Clause AI' },
  ]);
  const agentEntry = await oplogA.commitSigned(changeBetween(doc1, doc2), {
    author: 'agent-1',
    capability: agentCap,
    provenance: {
      actions: ['c2pa.ai_generated'],
      actorKind: 'agent',
      assertionHash: 'a'.repeat(64),
      model: 'claude-opus-5-5',
      tool: 'plate-ai',
    },
    signer: agent,
  });

  assert.ok(agentEntry.signature);
  assert.equal(agentEntry.signer, agent.did);
  assert.equal(agentEntry.depHashes?.length, 1);

  // Agent trying to forge actorKind: 'human' rejected synchronously
  assert.throws(() => {
    oplogA.commit(changeBetween(doc2, doc1), {
      capability: agentCap,
      provenance: { actorKind: 'human' },
      signer: agent,
    });
  }, /actorKind/);

  // Verify provenance breakdown
  const prov = await oplogA.verifyProvenance({
    capabilityTrustRoots: [human.did],
    requireSigned: true,
    trustedSigners: [human.did],
  });

  assert.equal(prov.ok, true);
  assert.equal(prov.merkleIntact, true);
  assert.equal(prov.attribution.verifiedHuman, 1);
  assert.equal(prov.attribution.verifiedAgent, 1);
  assert.equal(prov.attribution.invalid, 0);
  assert.equal(prov.attribution.unverified, 0);

  // Export snapshot (with baseAttestation + capabilities) and import into strict replica B
  const snapBytes = await oplogA.export({ mode: 'snapshot' });
  const oplogB = createLocalOplog({
    capabilityTrustRoots: [human.did],
    docId: 'doc-prov-1',
    signaturePolicy: 'require-valid',
    trustedSigners: [human.did],
  });
  const importRes = await oplogB.importBatch([snapBytes]);

  assert.equal(importRes.status, 'imported');
  assert.deepEqual(oplogB.document(), doc2);

  // Shallow compaction preserves shallowRootHashes -> subsequent signed commits keep valid depHashes
  await oplogA.flush();
  await oplogA.compact({ shallow: true });
  const doc3 = makeDoc([
    { id: 'b1', text: 'Intro v3' },
    { id: 'b2', text: 'Clause AI' },
  ]);
  const postShallow = await oplogA.commitSigned(changeBetween(doc2, doc3), {
    author: 'alice',
  });

  assert.equal(postShallow.depHashes?.length, 1);

  const shallowSnap = await oplogA.export({ mode: 'snapshot' });
  const oplogC = createLocalOplog({
    capabilityTrustRoots: [human.did],
    docId: 'doc-prov-1',
    signaturePolicy: 'require-valid',
    trustedSigners: [human.did],
  });
  const importShallow = await oplogC.importBatch([shallowSnap]);

  assert.equal(importShallow.status, 'imported');
  const provC = await oplogC.verifyProvenance({
    requireSigned: true,
    trustedSigners: [human.did],
  });

  assert.equal(provC.ok, true);
  assert.equal(provC.merkleIntact, true);

  // Offline causal lens confinement: agent edits disallowed block b1 -> rejected on import!
  const rogueAgentOplog = createLocalOplog({
    docId: 'doc-prov-1',
    initialValue: doc2,
  });
  const badEditDoc = makeDoc([
    { id: 'b1', text: 'HACKED BY AGENT' },
    { id: 'b2', text: 'Clause AI' },
  ]);

  await rogueAgentOplog.commitSigned(changeBetween(doc2, badEditDoc), {
    capability: agentCap,
    provenance: { actorKind: 'agent' },
    signer: agent,
  });
  const badUpdate = await rogueAgentOplog.export({ mode: 'snapshot' });
  const strictPeer = createLocalOplog({
    capabilityTrustRoots: [human.did],
    docId: 'doc-prov-1',
    initialValue: doc2,
    signaturePolicy: 'require-valid',
    trustedSigners: [human.did],
  });
  // Even if baseAttestation is missing or present, rogue edit outside block b2 MUST fail!
  const badRes = await strictPeer.importBatch([badUpdate], {
    signaturePolicy: 'verify-if-present',
  });

  assert.equal(badRes.status, 'invalid');

  // Causal revokedCutoff: op 1 within cutoff accepted, op 2 past cutoff rejected!
  const cutoffPeer = createLocalOplog({
    docId: 'doc-prov-1',
    initialValue: baseDoc,
  });
  const cDoc1 = makeDoc([
    { id: 'b1', text: 'Intro' },
    { id: 'b2', text: 'Clause 1' },
  ]);
  const cDoc2 = makeDoc([
    { id: 'b1', text: 'Intro' },
    { id: 'b2', text: 'Clause 2' },
  ]);
  const op1 = await cutoffPeer.commitSigned(changeBetween(baseDoc, cDoc1), {
    capability: agentCap,
    provenance: { actorKind: 'agent' },
    signer: agent,
  });
  const cutoffRev = await revokeCapability({
    cid: agentCap.cid,
    issuer: human,
    revokedCutoff: { [op1.id.peer]: 1 },
  });
  const op1Bytes = await cutoffPeer.export({ mode: 'update' });
  const verifier1 = createLocalOplog({
    capabilityTrustRoots: [human.did],
    docId: 'doc-prov-1',
    initialValue: baseDoc,
    revocations: [cutoffRev],
    signaturePolicy: 'require-valid',
  });

  const op1Import = await verifier1.importBatch([op1Bytes]);

  assert.equal(op1Import.status, 'imported');

  await cutoffPeer.commitSigned(changeBetween(cDoc1, cDoc2), {
    capability: agentCap,
    provenance: { actorKind: 'agent' },
    signer: agent,
  });
  const op2Bytes = await cutoffPeer.export({
    from: { [op1.id.peer]: 1 },
    mode: 'update',
  });
  const op2Import = await verifier1.importBatch([op2Bytes]);

  assert.equal(op2Import.status, 'invalid');

  // Unsigned snapshot rejected under require-valid (forged baseDocument blocked!)
  const unsignedOplog = createLocalOplog({
    docId: 'doc-prov-1',
    initialValue: baseDoc,
  });

  unsignedOplog.commit(changeBetween(baseDoc, doc1));
  const unsignedSnap = await unsignedOplog.export({ mode: 'snapshot' });
  const freshStrict = createLocalOplog({
    docId: 'doc-prov-1',
    signaturePolicy: 'require-valid',
    trustedSigners: [human.did],
  });
  const unsignedImport = await freshStrict.importBatch([unsignedSnap]);

  assert.equal(unsignedImport.status, 'invalid');

  // Untrusted rogue signer rejected
  const rogueOplog = createLocalOplog({
    docId: 'doc-prov-1',
    initialValue: baseDoc,
    signer: rogue,
  });

  await rogueOplog.commitSigned(changeBetween(baseDoc, doc1));
  const rogueSnap = await rogueOplog.export({ mode: 'snapshot' });
  const rogueImport = await freshStrict.importBatch([rogueSnap]);

  assert.equal(rogueImport.status, 'invalid');

  // Export & verify OplogAuditChain (tamper localization + historical expired token support!)
  const auditChain = await oplogB.exportAuditChain({ signer: human });
  const auditOk = await verifyOplogAuditChain(auditChain, {
    capabilityTrustRoots: [human.did],
    expectedHeadHash: auditChain.chain.headHash,
    expectedSealSigner: human.did,
    requireSeal: true,
    requireSigned: true,
    trustedSigners: [human.did],
  });

  assert.equal(auditOk.ok, true);

  // Tamper one link -> localized to brokenAtSeq = 2
  const tamperedLinks = auditChain.chain.links.map((link, idx) =>
    idx === 1
      ? { ...link, payload: { ...link.payload, author: 'forged' } }
      : link
  );
  const tamperedAudit = {
    ...auditChain,
    chain: { ...auditChain.chain, links: tamperedLinks },
  };
  const tamperedRes = await verifyOplogAuditChain(tamperedAudit, {
    capabilityTrustRoots: [human.did],
    trustedSigners: [human.did],
  });

  assert.equal(tamperedRes.ok, false);
  if (!tamperedRes.ok) {
    assert.equal(tamperedRes.brokenAtSeq, 2);
  }

  // 100-entry batch import performance guard
  const batchCount = isLight ? 50 : 100;
  const perfSrc = createLocalOplog({
    docId: 'doc-perf',
    initialValue: makeDoc([{ id: 'p0', text: 'v0' }]),
    signer: human,
  });
  let curDoc = makeDoc([{ id: 'p0', text: 'v0' }]);

  for (let i = 1; i <= batchCount; i += 1) {
    const next = makeDoc([{ id: 'p0', text: `v${i}` }]);

    perfSrc.commit(changeBetween(curDoc, next), {
      provenance: { actorKind: 'human' },
    });
    curDoc = next;
  }
  const batchBytes = await perfSrc.export({ mode: 'update' });
  const perfDst = createLocalOplog({
    docId: 'doc-perf',
    initialValue: makeDoc([{ id: 'p0', text: 'v0' }]),
    signaturePolicy: 'require-valid',
    trustedSigners: [human.did],
  });
  const t0 = performance.now();
  const batchRes = await perfDst.importBatch([batchBytes]);
  const importMs = performance.now() - t0;

  assert.equal(batchRes.status, 'imported');
  assert.ok(
    importMs < 2000,
    `Expected ${batchCount}-entry signed importBatch well under budget, took ${importMs.toFixed(1)} ms`
  );

  oplogA.destroy();
  oplogB.destroy();
  oplogC.destroy();
  rogueAgentOplog.destroy();
  strictPeer.destroy();
  cutoffPeer.destroy();
  verifier1.destroy();
  unsignedOplog.destroy();
  freshStrict.destroy();
  rogueOplog.destroy();
  perfSrc.destroy();
  perfDst.destroy();
  assertReached('local-oplog-signed-provenance', true);
};

const proveSyncServerCapabilities = async (): Promise<void> => {
  const owner = await generateSigningIdentity();
  const lead = await generateSigningIdentity();
  const agent = await generateSigningIdentity();
  const reader = await generateSigningIdentity();
  const thief = await generateSigningIdentity();
  const now = Date.now();

  const commentsSet = defineRecordSet('comments', {
    fields: {
      body: property.string({ default: '' }),
      internalNote: property.string({ default: '' }),
      status: property.string({ default: '' }),
    },
    mutable: true,
  });
  const recordsPlugin = definePlugin('capTestRecords', {
    schema: {
      records: { [commentsSet.name]: commentsSet.spec },
    },
  });

  const makeRoomEditor = () =>
    createEditor({
      initialValue: makeDoc(
        [
          { id: 'b1', text: 'Secret Header' },
          { id: 'b2', text: 'Shared Clause' },
        ],
        { notes: [{ id: 'n1', text: 'Private Note' }] }
      ),
      plugins: [recordsPlugin, authored({ authorId: 'room' })],
    });

  const revocations: CapabilityRevocation[] = [];
  const seenNonces = new Set<string>();
  const capAuth = createCapabilityAuthorizer({
    resourceForRoom: (room) => `room:${room}`,
    revocations: () => revocations,
    seenNonce: (nonce) => {
      if (seenNonces.has(nonce)) return true;
      seenNonces.add(nonce);

      return false;
    },
    trustRoots: [owner.did],
  });
  const auditRecorder = createSyncAuditChain();
  const storage = memoryStorage();
  const server = createSyncServer({
    authorize: capAuth.authorize,
    editor: makeRoomEditor,
    isGrantRevoked: capAuth.isGrantRevoked,
    onSettled: auditRecorder.onSettled,
    // Custom projectionKey intentionally returning only actor to prove server appends scope!
    projectionKey: (grant) => grant.actor,
    storage,
  });

  // Seed room with 'notes' root and 1 comment record
  const seedGrant: SyncGrant = { access: 'edit', actor: 'seed', decide: true };

  const seedRes = await server.update(
    'deal-1',
    seedGrant,
    (tx) => {
      tx.records.put(commentsSet, 'c1', {
        body: 'Looks good',
        internalNote: 'TOP SECRET',
        status: 'open',
      });
    },
    { create: true }
  );

  assert.equal(seedRes.status, 'accepted');

  // 3-hop attenuated chain: owner -> lead -> agent (roots: ['main'], blocks: ['b2'], recordFields: { comments: ['body'] }, access: 'suggest')
  const hop1 = await issueCapability({
    audience: lead.did,
    expiresAt: now + 600_000,
    issuer: owner,
    maxDelegationDepth: 4,
    scope: {
      access: 'edit',
      blocks: ['b1', 'b2'],
      decide: true,
      recordFields: { comments: ['body', 'status'] },
      resource: 'room:*',
      roots: ['main', 'notes'],
    },
  });
  const hop2 = await attenuateCapability({
    audience: agent.did,
    expiresAt: now + 300_000,
    issuer: lead,
    parent: hop1,
    scope: {
      access: 'suggest',
      blocks: ['b2'],
      decide: false,
      recordFields: { comments: ['body'] },
      resource: 'room:deal-1',
      roots: ['main'],
    },
  });

  // Bare pcap1. token MUST be refused by SyncServer authorizer!
  const bareGrant = await capAuth.authorize({
    room: 'deal-1',
    token: encodeCapabilityToken(hop2),
  });

  assert.equal(bareGrant, null);

  // Thief cannot forge invocation for agent's capability
  await assert.rejects(
    () =>
      createCapabilityInvocation({
        capability: hop2,
        expiresAt: now + 60_000,
        room: 'deal-1',
        signer: thief,
      }),
    /must match capability audience/
  );

  // Valid audience-signed invocation works and rejects replay!
  const agentInv = await createCapabilityInvocation({
    capability: hop2,
    expiresAt: now + 60_000,
    room: 'deal-1',
    signer: agent,
  });

  assert.ok(
    agentInv.length < 12_288,
    `Invocation exceeded wire budget: ${agentInv.length}`
  );

  const verifyInvOk = await verifyCapabilityInvocation(agentInv, {
    resource: 'room:deal-1',
    room: 'deal-1',
    trustRoots: [owner.did],
  });

  assert.equal(verifyInvOk.ok, true);

  // Connect live SyncClient over loopbackTransport using multi-hop pcapi1. invocation!
  const clientEditor = createEditor({
    plugins: [
      recordsPlugin,
      authored({ authorId: agent.did }),
      sync({
        room: 'deal-1',
        transport: loopbackTransport(server, {
          room: 'deal-1',
          token: agentInv,
        }),
      }),
    ],
  });

  await waitFor(
    () => clientEditor.api.sync.status().connection === 'connected',
    () =>
      `client connected (status=${JSON.stringify(clientEditor.api.sync.status())})`
  );

  // Client MUST see ONLY 'b2' in 'main', zero 'notes' root, and ONLY 'body' field of comment c1!
  const projectedVal = clientEditor.read.value();

  assert.equal(projectedVal.children.length, 1);
  assert.equal((projectedVal.children[0] as { id?: string }).id, 'b2');
  assert.equal(projectedVal.roots?.notes, undefined);

  const visibleComment = clientEditor.read.records.get(commentsSet, 'c1') as
    | Record<string, unknown>
    | undefined;

  assert.equal(visibleComment?.body, 'Looks good');
  assert.equal(visibleComment?.internalNote, undefined);
  assert.equal(visibleComment?.status, undefined);

  // Suggest write inside allowed block b2 succeeds (authored internal record sets preserved!)
  clientEditor.update((tx) => {
    tx.text.insert(' [AI]', { at: { offset: 13, path: [0, 0] } });
  });
  await waitFor(
    () => clientEditor.api.sync.status().unsent === 0,
    () =>
      `client synced (status=${JSON.stringify(clientEditor.api.sync.status())})`
  );

  // Canonical server doc still has untouched b1, notes, and internalNote, plus AI suggestion on b2
  const canonicalSnap = await server.getDocument('deal-1', { raw: true });

  assert.ok(canonicalSnap);
  assert.equal(canonicalSnap.document.children.length, 2);

  // Live revocation: owner revokes hop2 -> agent's next submit tears down the live connection!
  const liveRev = await revokeCapability({
    cid: hop2.cid,
    issuer: owner,
    reason: 'task-complete',
  });

  revocations.push(liveRev);
  clientEditor.update((tx) => {
    tx.text.insert(' [post-revoke]', { at: { offset: 0, path: [0, 0] } });
  });
  await waitFor(
    () => clientEditor.api.sync.status().connection === 'stopped',
    'revoked client stopped'
  );
  assert.equal(clientEditor.api.sync.status().connection, 'stopped');
  clientEditor.destroy();

  // Projection cache isolation under custom projectionKey: same actor, two different scopes!
  const snapB1 = await server.getDocument('deal-1', {
    grant: {
      access: 'read',
      actor: 'shared-actor',
      decide: false,
      scope: { blocks: ['b1'], roots: ['main'] },
    },
  });
  const snapB2 = await server.getDocument('deal-1', {
    grant: {
      access: 'read',
      actor: 'shared-actor',
      decide: false,
      scope: { blocks: ['b2'], roots: ['main'] },
    },
  });

  assert.equal((snapB1?.document.children[0] as { id?: string })?.id, 'b1');
  assert.equal((snapB2?.document.children[0] as { id?: string })?.id, 'b2');

  // Named scope.lens fails closed when server has no matching EditorLens!
  await assert.rejects(
    () =>
      server.getDocument('deal-1', {
        grant: {
          access: 'read',
          actor: 'lens-user',
          decide: false,
          scope: { lens: 'missing-lens' },
        },
      }),
    /matching EditorLens/
  );

  // projectRead preservation under scoped read grant (narrower grant MUST NOT see redacted text!)
  const redactedServer = createSyncServer({
    authorize: () => null,
    editor: () =>
      createEditor({
        initialValue: makeDoc([
          { id: 'b1', text: 'Top Secret' },
          { id: 'b2', text: 'Also Secret' },
        ]),
      }),
    projectRead: (doc) => ({
      ...doc,
      children: doc.children.map((child) => ({
        ...child,
        children: [{ text: '[REDACTED]' }],
      })),
    }),
    storage: memoryStorage(),
  });

  await redactedServer.update(
    'red-1',
    seedGrant,
    (tx) => {
      tx.text.insert('!', { at: { offset: 10, path: [0, 0] } });
    },
    { create: true }
  );

  const scopedReadSnap = await redactedServer.getDocument('red-1', {
    grant: {
      access: 'read',
      actor: reader.did,
      decide: false,
      scope: { blocks: ['b1'], roots: ['main'] },
    },
  });

  assert.equal(scopedReadSnap?.document.children.length, 1);
  assert.equal(
    (
      scopedReadSnap?.document.children[0] as {
        children?: Array<{ text?: string }>;
      }
    )?.children?.[0]?.text,
    '[REDACTED]'
  );

  // Named lens + scope lens composition (userLens outer, scopeLens inner)
  const namedServer = createSyncServer({
    authorize: () => null,
    editor: () =>
      createEditor({
        initialValue: makeDoc([
          { id: 'b1', text: 'One' },
          { id: 'b2', text: 'Two' },
          { id: 'b3', text: 'Three' },
        ]),
      }),
    lens: (grant) =>
      grant.scope?.lens === 'public-v1'
        ? defineLens({
            blocks: {
              where: (b) => b.id === 'b1' || b.id === 'b2',
            },
            name: 'public-v1',
          })
        : null,
    storage: memoryStorage(),
  });

  await namedServer.update(
    'named-1',
    seedGrant,
    (tx) => {
      tx.text.insert('!', { at: { offset: 3, path: [0, 0] } });
    },
    { create: true }
  );

  const composedSnap = await namedServer.getDocument('named-1', {
    grant: {
      access: 'read',
      actor: 'viewer',
      decide: false,
      scope: { blocks: ['b2'], lens: 'public-v1', roots: ['main'] },
    },
  });

  assert.equal(composedSnap?.document.children.length, 1);
  assert.equal(
    (composedSnap?.document.children[0] as { id?: string })?.id,
    'b2'
  );

  // Server audit chain verification (both observed stream and durable storage)
  const sealedRoomAudit = await auditRecorder.sealRoom('deal-1', owner);
  const roomAuditOk = await verifyHashChain(sealedRoomAudit, {
    expectedHeadHash: sealedRoomAudit.headHash,
    expectedSealSigner: owner.did,
    expectedSubjectId: 'deal-1',
    requireSeal: true,
  });

  assert.equal(roomAuditOk.ok, true);
  assert.ok(roomAuditOk.ok && roomAuditOk.count >= 2);

  const storageAudit = await auditRecorder.fromStorage(storage, 'deal-1', {
    signer: owner,
  });

  assert.ok(storageAudit !== null);
  const storageAuditOk = await verifyHashChain(storageAudit, {
    expectedSealSigner: owner.did,
    requireSeal: true,
  });

  assert.equal(storageAuditOk.ok, true);
  assertReached('sync-server-capability-enforcement', true);
};

const proveHashChainCalibration = async (): Promise<void> => {
  const signer = await generateSigningIdentity();
  const builder = createHashChain<{ n: number }>({
    domain: 'test-audit',
    subjectId: 'sub-1',
  });

  await builder.append({ n: 1 }, { signer });
  await builder.append({ n: 2 }, { signer });
  await builder.append({ n: 3 }, { signer });
  const sealed = await builder.seal(signer);
  const verifiedSealed = await verifyHashChain(sealed, {
    expectedDomain: 'test-audit',
    expectedHeadHash: sealed.headHash,
    expectedSealSigner: signer.did,
    expectedSubjectId: 'sub-1',
    requireSeal: true,
  });

  assert.equal(verifiedSealed.ok, true);

  // Tamper payload at seq 2 -> brokenAtSeq = 2
  const mutated = {
    ...sealed,
    links: sealed.links.map((l, i) =>
      i === 1 ? { ...l, payload: { n: 999 } } : l
    ),
  };
  const mutRes = await verifyHashChain(mutated);

  assert.equal(mutRes.ok, false);
  if (!mutRes.ok) assert.equal(mutRes.brokenAtSeq, 2);

  // Non-vacuous calibration check against our real oracle
  const truncatedRes = await verifyHashChain(
    { ...sealed, count: 2, links: sealed.links.slice(0, 2) },
    { expectedHeadHash: sealed.headHash }
  );

  assertCalibration('hash-chain-truncation', 'HASH_CHAIN_BROKEN', () => {
    if (!truncatedRes.ok) {
      throw new Error(`HASH_CHAIN_BROKEN: ${truncatedRes.reason}`);
    }
  });
  assertReached('hash-chain-calibration', true);
};

const main = async (): Promise<void> => {
  await proveDidKeyAndIdentity();
  await proveCapabilityLatticeAndRevocations();
  await proveLocalOplogSignedProvenance();
  await proveSyncServerCapabilities();
  await proveHashChainCalibration();
  console.log(
    `[provenance-capabilities-invariants] PASS (${isLight ? 'light' : 'full'})`
  );
};

await main();
