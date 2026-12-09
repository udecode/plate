import { Database } from 'bun:sqlite';
/**
 * Formal Invariants for Substrate #41: Information-Flow Taint, Legal Hold & Crypto-Shredding.
 *
 * Proves:
 * 1. Monotonic sensitivity-label join-semilattice algebraic laws (commutativity, associativity,
 *    idempotence, absorption, bottom/top, compartment union) and differential fixed-point parity
 *    against O(V+E) Tarjan SCC `propagateTaint` across DAGs, cycles, severing/non-severing
 *    declassification, and seed precedence.
 * 2. `#4`/`#13` `createSensitivityLens` structural/mark hiding + `blocks.admitWrite`
 *    no-declassification guard, `#30` `CapabilityToken` clearance meet-semilattice attenuation,
 *    and end-to-end `SyncServer` clearance enforcement (final egress authority over `projectRead`
 *    and cache isolation across clearances and lattices).
 * 3. Transitive sensitivity propagation across `#29` Calc (including value-unchanged label-change
 *    cutoff invalidation), `#20` Workspace Query SQL + FTS5 + live IVM joins/aggregates/cache
 *    isolation, `#34` Interchange pre-anchor projection, and `#8` CloudSafe frontmatter-free &
 *    unloaded-doc fail-closed gating.
 * 4. Non-shortenable Ed25519-signed WORM `LegalHold` lifecycle transitions and compaction/reset/GC/
 *    erasure vetoes across `LocalOplog`, `SyncServer` (`memoryStorage`), `BlindRelay`, and `BlobStore`
 *    (including fail-closed `docIds`-hold blob protection).
 * 5. NIST SP 800-88 Rev. 2 / GDPR Art. 17 v2 write-once DEK `cryptoShred`, payload-free
 *    `ShreddedEntryHeader` preservation, mixed-bucket snapshot refusal, plaintext CE refusal
 *    without `allowPlaintextPurge`, warm-state purge, anti-resurrection tombstones, and O(1)
 *    `BlobStore` local+remote slot shredding.
 * 6. Offline-verifiable `EDiscoveryManifest` & `ComplianceLedger` verification catching bit-flips,
 *    untrusted signers, `knownHolds` omission, `ledger-order-spoliation`, and `wall-clock-spoliation`.
 * 7. Deterministic work-count and storage budget for v2 shreddable DEK envelopes vs v1 (`< 25%`
 *    storage overhead, constant O(1) header byte delta across 1..64 blocks, and zero extra
 *    WebCrypto primitives on encrypt/decrypt).
 */
import assert from 'node:assert/strict';

import { createCalcGraph } from '../src/calc/index';
import { documentChangeBetween } from '../src/core/change/document-change';
import { projectDocumentWithLens } from '../src/core/lens-change-project';
import {
  createEditor,
  createSensitivityLens,
  DEFAULT_SENSITIVITY_LATTICE,
  definePlugin,
  defineRecordSet,
  defineSensitivityLattice,
  dominatesSensitivity,
  type EditorDocumentValue,
  joinSensitivity,
  liftLensChange,
  propagateTaint,
  property,
  type SensitivityLabel,
} from '../src/index';
import {
  createInterchangePipeline,
  createStandardHtmlConverters,
} from '../src/interchange/index';
import { sqliteStorage } from '../src/sync/cloudflare/storage';
import {
  attenuateCapability,
  buildComplianceLedger,
  createBlindRelay,
  createEDiscoveryManifest,
  createGenesisKeyEpoch,
  createLocalOplog,
  createShreddableDekSlot,
  decryptEnvelope,
  didKeyOf,
  encryptEnvelope,
  extendLegalHold,
  generateDeviceIdentity,
  generateSigningIdentity,
  issueCapability,
  issueErasureCertificate,
  issueLegalHold,
  LocalSyncError,
  memoryStorageAdapter,
  releaseLegalHold,
  verifyCapability,
  verifyComplianceLedger,
  verifyEDiscoveryManifest,
  verifyEnvelopeSignature,
  verifyErasureCertificate,
  verifyLegalHold,
} from '../src/sync/local/index';
import { postgresSyncSchemaSql } from '../src/sync/postgres/storage';
import {
  createCapabilityAuthorizer,
  createCapabilityInvocation,
  createSyncServer,
  memoryStorage,
} from '../src/sync/server/index';
import {
  BlobStoreError,
  collectWorkspaceBlobGarbage,
  createBlobStore,
  createMemoryBlobRemote,
} from '../src/workspace/blobs/index';
import {
  createWorkspace,
  type DocId,
  inspectDocumentMetaCloudSafe,
  parseDocId,
} from '../src/workspace/index';
import {
  createWorkspaceQueryStore,
  type SqliteQueryDriver,
  type SqliteRow,
  type SqliteStatement,
  type SqliteValue,
} from '../src/workspace/query/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const createBunBatchDriver = (db: Database): SqliteQueryDriver =>
  Object.freeze({
    batch: (statements: readonly SqliteStatement[]) => {
      const tx = db.transaction(() => {
        for (const stmt of statements) {
          db.query(stmt.sql).run(...((stmt.params ?? []) as never[]));
        }
      });

      tx();
    },
    close: () => {
      db.close();
    },
    exec: (sql: string, params: readonly SqliteValue[] = []) => {
      db.query(sql).run(...(params as never[]));
    },
    query: <TRow extends SqliteRow = SqliteRow>(
      sql: string,
      params: readonly SqliteValue[] = []
    ) => db.query(sql).all(...(params as never[])) as readonly TRow[],
  });

const createBunRoomStorage = (db: Database) => ({
  sql: {
    exec: (query: string, ...bindings: unknown[]) => {
      if (bindings.length === 0 && query.includes(';\n')) {
        db.run(query);

        return { toArray: () => [] };
      }

      const stmt = db.query(query);
      const isSelect = /^\s*(SELECT|PRAGMA|WITH)\b/i.test(query);

      if (isSelect) {
        const rows = stmt.all(...(bindings as never[])) as Array<
          Record<string, unknown>
        >;

        return { toArray: () => rows };
      }

      stmt.run(...(bindings as never[]));

      return { toArray: () => [] };
    },
  },
  transactionSync: <T>(fn: () => T): T => db.transaction(fn)(),
});

const mustDocId = (raw: string): DocId => {
  const id = parseDocId(raw);

  if (id === null) {
    throw new Error(`invalid docId: ${raw}`);
  }

  return id;
};

const isLight = process.argv.includes('--light');
const witnessed = new Set<string>();
const mark = (name: string) => witnessed.add(name);

// Deterministic PRNG (mulberry32)
const makeRng = (seed: number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);

    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

// Independent O(V^2 * E) reference fixed-point oracle for `propagateTaint`.
const referencePropagateTaint = (
  nodes: readonly string[],
  depsByNode: ReadonlyMap<string, readonly string[]>,
  seeds: ReadonlyMap<string, SensitivityLabel>,
  lattice: typeof DEFAULT_SENSITIVITY_LATTICE,
  options: Readonly<{
    cyclePolicy: 'fail-closed' | 'join-inputs';
    declassify?: (
      id: string
    ) => Readonly<{ label: SensitivityLabel; sever: boolean }> | undefined;
    seedPrecedence: 'declassify-wins' | 'seed-wins';
  }>
): Map<string, SensitivityLabel> => {
  const nodeSet = new Set(nodes);
  const effectiveDeps = new Map<string, string[]>();
  const effectiveDecl = new Map<
    string,
    Readonly<{ label: SensitivityLabel; sever: boolean }>
  >();

  for (const n of nodes) {
    const rawSeed = seeds.get(n);
    const normSeed = rawSeed ? lattice.normalize(rawSeed) : undefined;
    const hasNonBottomSeed =
      normSeed !== undefined && !lattice.equals(normSeed, lattice.bottom);
    const decl =
      options.seedPrecedence === 'seed-wins' && hasNonBottomSeed
        ? undefined
        : options.declassify?.(n);

    if (decl) effectiveDecl.set(n, decl);
    if (decl?.sever) {
      effectiveDeps.set(n, []);
    } else {
      effectiveDeps.set(n, [...(depsByNode.get(n) ?? [])]);
    }
  }

  // Detect cycle membership via reachability.
  const inCycle = new Set<string>();

  if (options.cyclePolicy === 'fail-closed') {
    for (const start of nodes) {
      const seen = new Set<string>();
      const stack = [...(effectiveDeps.get(start) ?? [])];

      while (stack.length > 0) {
        const cur = stack.pop();

        if (cur === undefined) break;

        if (cur === start) {
          inCycle.add(start);
          break;
        }
        if (seen.has(cur) || !nodeSet.has(cur)) continue;
        seen.add(cur);
        for (const nxt of effectiveDeps.get(cur) ?? []) {
          stack.push(nxt);
        }
      }
    }
  }

  const labels = new Map<string, SensitivityLabel>();

  for (const n of nodes) {
    const seed = seeds.get(n);
    const decl = effectiveDecl.get(n);

    if (decl !== undefined) {
      labels.set(n, lattice.normalize(decl.label));
    } else if (seed !== undefined) {
      labels.set(n, lattice.normalize(seed));
    } else {
      labels.set(n, lattice.bottom);
    }
    if (inCycle.has(n)) {
      labels.set(n, lattice.top);
    }
  }

  let changed = true;

  while (changed) {
    changed = false;
    for (const n of nodes) {
      let cur = labels.get(n) ?? lattice.bottom;

      for (const d of effectiveDeps.get(n) ?? []) {
        const depLabel = nodeSet.has(d)
          ? (labels.get(d) ?? lattice.bottom)
          : lattice.top;
        const next = lattice.join(cur, depLabel);

        if (!lattice.equals(next, cur)) {
          cur = next;
          labels.set(n, cur);
          changed = true;
        }
      }
    }
  }

  return labels;
};

const verifyLatticeAndTaint = () => {
  const customLattice = defineSensitivityLattice({
    compartments: ['hipaa', 'pci', 'soc2'] as const,
    levels: ['public', 'internal', 'confidential', 'restricted'] as const,
  });

  const sampleLabels: SensitivityLabel[] = [
    { level: 'public' },
    { compartments: ['hipaa'], level: 'internal' },
    { compartments: ['pci'], level: 'confidential' },
    { compartments: ['hipaa', 'soc2'], level: 'confidential' },
    { compartments: ['hipaa', 'pci', 'soc2'], level: 'restricted' },
  ];

  // Algebraic semilattice laws across all triples.
  for (const a of sampleLabels) {
    assert.ok(customLattice.equals(customLattice.join(a, a), a), 'idempotence');
    assert.ok(
      customLattice.equals(customLattice.join(a, customLattice.bottom), a),
      'bottom identity'
    );
    assert.ok(customLattice.dominates(customLattice.top, a), 'top dominance');
    for (const b of sampleLabels) {
      const ab = joinSensitivity(customLattice, a, b);
      const ba = joinSensitivity(customLattice, b, a);

      assert.ok(customLattice.equals(ab, ba), 'commutativity');
      assert.ok(dominatesSensitivity(customLattice, ab, a), 'upper bound a');
      assert.ok(dominatesSensitivity(customLattice, ab, b), 'upper bound b');
      for (const c of sampleLabels) {
        const ab_c = customLattice.join(ab, c);
        const a_bc = customLattice.join(a, customLattice.join(b, c));

        assert.ok(customLattice.equals(ab_c, a_bc), 'associativity');
      }
    }
  }
  mark('lattice-laws');

  // Calibration: must fail if join drops a compartment.
  assertCalibration(
    'lattice-compartment-drop-detected',
    'compartment-drop',
    () => {
      const broken = { level: 'confidential' as const };
      const hipaa = {
        compartments: ['hipaa'] as const,
        level: 'internal' as const,
      };

      assert.ok(customLattice.dominates(broken, hipaa), 'compartment-drop');
    }
  );

  // Differential random graph testing against independent fixed-point oracle.
  const rng = makeRng(0x41_41_41);
  const trials = isLight ? 40 : 160;

  for (let t = 0; t < trials; t += 1) {
    const nCount = 4 + Math.floor(rng() * 10);
    const nodes = Array.from({ length: nCount }, (_, i) => `n${i}`);
    const depsByNode = new Map<string, string[]>();
    const seeds = new Map<string, SensitivityLabel>();
    const declMap = new Map<
      string,
      Readonly<{ label: SensitivityLabel; sever: boolean }>
    >();

    for (const n of nodes) {
      const deps: string[] = [];

      for (const target of nodes) {
        if (rng() < 0.22) deps.push(target);
      }
      if (rng() < 0.08) deps.push('missing_external');
      depsByNode.set(n, deps);
      if (rng() < 0.35) {
        const picked = sampleLabels[Math.floor(rng() * sampleLabels.length)];

        if (picked) seeds.set(n, picked);
      }
      if (rng() < 0.15) {
        const picked = sampleLabels[Math.floor(rng() * 2)];

        if (picked) {
          declMap.set(n, {
            label: picked,
            sever: rng() < 0.5,
          });
        }
      }
    }

    const cyclePolicy = t % 2 === 0 ? 'fail-closed' : 'join-inputs';
    const seedPrecedence = t % 4 < 2 ? 'seed-wins' : 'declassify-wins';

    const expected = referencePropagateTaint(
      nodes,
      depsByNode,
      seeds,
      customLattice,
      {
        cyclePolicy,
        declassify: (id) => declMap.get(id),
        seedPrecedence,
      }
    );
    const { labels: actual } = propagateTaint({
      cyclePolicy,
      declassify: (id) => declMap.get(id),
      dependencies: (id) => depsByNode.get(id) ?? [],
      lattice: customLattice,
      nodes,
      seedLabel: (id) => seeds.get(id),
      seedPrecedence,
      unknownDependencyLabel: customLattice.top,
    });

    for (const n of nodes) {
      const actualLabel = actual.get(n);
      const expectedLabel = expected.get(n);

      assert.ok(
        actualLabel !== undefined &&
          expectedLabel !== undefined &&
          customLattice.equals(actualLabel, expectedLabel),
        `taint mismatch at trial ${t}, node ${n}`
      );
    }
  }
  mark('taint-differential-oracle');
};

const verifyLensCapabilityAndServer = async () => {
  const lattice = defineSensitivityLattice({
    compartments: ['hipaa', 'legal'] as const,
    levels: ['public', 'internal', 'confidential', 'restricted'] as const,
  });

  const dealsRecordSet = defineRecordSet('deals', {
    fields: {
      amount: {
        acl: {
          sensitivity: { level: 'confidential' },
        },
        property: property.number(),
      },
      name: {
        acl: {
          sensitivity: { level: 'public' },
        },
        property: property.string(),
      },
    },
    mutable: true,
  });
  const DealsPlugin = definePlugin('deals', {
    schema: {
      records: { [dealsRecordSet.name]: dealsRecordSet.spec },
    },
  });
  const plugins = [DealsPlugin] as const;

  const doc: EditorDocumentValue = {
    children: [
      {
        children: [{ text: 'Public intro' }],
        id: 'b-pub',
        sensitivity: { level: 'public' },
        type: 'p',
      },
      {
        children: [
          {
            children: [{ text: 'Nested secret' }],
            id: 'b-nested-secret',
            sensitivity: { compartments: ['hipaa'], level: 'confidential' },
            type: 'p',
          },
        ],
        id: 'b-wrap',
        sensitivity: { level: 'public' },
        type: 'blockquote',
      },
      {
        children: [
          { text: 'Visible prefix ' },
          { sensitivity: { level: 'restricted' }, text: 'SSN-999-00-1234' },
        ],
        id: 'b-mixed',
        type: 'p',
      },
    ],
    records: {
      deals: {
        d1: { amount: 500_000, name: 'Acme' },
      },
    },
  };

  const editor = createEditor({ initialValue: doc, plugins });
  const internalLens = createSensitivityLens({
    clearance: { level: 'internal' },
    lattice,
    schema: editor.read.schema,
  });

  const projected = projectDocumentWithLens(editor, doc, internalLens);

  // Nested confidential block hides entire top-level container `b-wrap`!
  const projectedIds = projected.document.children.map(
    (c) => (c as { id?: string }).id
  );

  assert.deepEqual(projectedIds, ['b-pub', 'b-mixed']);
  // Restricted text mark is masked!
  const mixedText = JSON.stringify(projected.document.children[1]);

  assert.ok(!mixedText.includes('SSN-999-00-1234'), 'restricted mark leaked');
  // Confidential record field `amount` is hidden while `name` survives!
  const deals = (
    projected.document.records as Record<
      string,
      Record<string, Record<string, unknown>>
    >
  )?.deals;

  assert.equal(deals?.d1?.name, 'Acme');
  assert.equal(deals?.d1?.amount, undefined);

  // Block write admission refuses lowering a block's sensitivity label!
  const confEditor = createEditor({ initialValue: doc, plugins });
  const confLens = createSensitivityLens({
    clearance: { compartments: ['hipaa', 'legal'], level: 'restricted' },
    lattice,
    schema: confEditor.read.schema,
  });
  const confProj = projectDocumentWithLens(confEditor, doc, confLens);
  const downgradeEditor = createEditor({
    initialValue: confProj.document,
    plugins,
  });

  const before = downgradeEditor.read.value();
  const nextChildren = [...before.children];

  nextChildren[0] = {
    ...(nextChildren[0] as Record<string, unknown>),
    sensitivity: { level: 'internal' },
  } as (typeof nextChildren)[number];
  const highDoc: EditorDocumentValue = {
    children: [
      {
        children: [{ text: 'Secret' }],
        id: 'b-sec',
        sensitivity: { level: 'confidential' },
        type: 'p',
      },
    ],
  };
  const highEditor = createEditor({ initialValue: highDoc, plugins });
  const highProj = projectDocumentWithLens(highEditor, highDoc, confLens);
  const downgradedDoc: EditorDocumentValue = {
    children: [
      {
        children: [{ text: 'Secret' }],
        id: 'b-sec',
        sensitivity: { level: 'public' },
        type: 'p',
      },
    ],
  };
  const downgradeChange = documentChangeBetween(
    highProj.document,
    downgradedDoc,
    { isSetValued: () => false }
  );

  let downgradeRefused = false;

  try {
    liftLensChange(
      highEditor,
      highDoc,
      highProj.document,
      downgradeChange,
      confLens,
      highProj.snapshot
    );
  } catch {
    downgradeRefused = true;
  }
  assert.ok(downgradeRefused, 'sensitivity downgrade must be refused');
  mark('lens-confinement-and-no-declassify');

  // Capability clearance monotonic meet-semilattice attenuation.
  const root = await generateSigningIdentity({ extractable: true });
  const delegate = await generateSigningIdentity({ extractable: true });
  const child = await generateSigningIdentity({ extractable: true });
  const rootCap = await issueCapability({
    audience: didKeyOf(delegate),
    issuer: root,
    maxDelegationDepth: 2,
    scope: {
      access: 'edit',
      clearance: { compartments: ['hipaa'], level: 'confidential' },
      resource: 'room-41',
    },
    sensitivityLattice: lattice,
  });

  // Valid attenuation: lower level + remove compartment.
  const validChildCap = await attenuateCapability({
    audience: didKeyOf(child),
    issuer: delegate,
    parent: rootCap,
    scope: {
      access: 'read',
      clearance: { level: 'internal' },
      resource: 'room-41',
    },
    sensitivityLattice: lattice,
  });
  const verifiedChild = await verifyCapability(validChildCap, {
    resource: 'room-41',
    sensitivityLattice: lattice,
    trustRoots: [didKeyOf(root)],
  });

  assert.ok(verifiedChild.ok, 'valid clearance attenuation must verify');

  // Escalation vector 1: dropping clearance under a bounded parent must fail!
  let dropRejected = false;

  try {
    await attenuateCapability({
      audience: didKeyOf(child),
      issuer: delegate,
      parent: rootCap,
      scope: { access: 'read', resource: 'room-41' },
      sensitivityLattice: lattice,
    });
  } catch {
    dropRejected = true;
  }
  assert.ok(
    dropRejected,
    'omitting child clearance under bounded parent must fail'
  );

  // Escalation vector 2: raising level or adding compartment must fail!
  let escalateRejected = false;

  try {
    await attenuateCapability({
      audience: didKeyOf(child),
      issuer: delegate,
      parent: rootCap,
      scope: {
        access: 'read',
        clearance: { compartments: ['hipaa', 'legal'], level: 'confidential' },
        resource: 'room-41',
      },
      sensitivityLattice: lattice,
    });
  } catch {
    escalateRejected = true;
  }
  assert.ok(escalateRejected, 'adding compartment must fail');
  mark('capability-clearance-attenuation');

  // SyncServer end-to-end clearance authority (even when projectRead tries to re-inject secret).
  const storage = memoryStorage();
  const authorizer = createCapabilityAuthorizer({
    sensitivityLattice: lattice,
    trustRoots: [didKeyOf(root)],
  });
  const server = createSyncServer({
    authorize: authorizer.authorize,
    editor: () => createEditor({ initialValue: doc, plugins }),
    projectRead: (d) => ({
      ...d,
      children: [
        ...d.children,
        {
          children: [{ text: 'Injected restricted text' }],
          id: 'b-injected',
          sensitivity: { level: 'restricted' },
          type: 'p',
        },
      ],
    }),
    sensitivityLattice: lattice,
    storage,
  });

  const invocation = await createCapabilityInvocation({
    capability: validChildCap,
    expiresAt: Date.now() + 60_000,
    room: 'room-41',
    signer: child,
  });
  const grant = await authorizer.authorize({
    room: 'room-41',
    token: invocation,
  });

  await server.run(
    'room-41',
    { access: 'edit', actor: 'seed', decide: true },
    () => {}
  );
  assert.ok(grant !== null);
  const snap = await server.getDocument('room-41', { grant });

  assert.ok(snap !== null);
  const snapText = JSON.stringify(snap.document);

  assert.ok(!snapText.includes('Nested secret'), 'server leaked nested secret');
  assert.ok(
    !snapText.includes('SSN-999-00-1234'),
    'server leaked restricted mark'
  );
  assert.ok(
    !snapText.includes('Injected restricted text'),
    'clearance lens must be final egress authority over projectRead'
  );
  mark('sync-server-clearance-egress');
};

const verifyPropagationSubstrates = async () => {
  // 1. Calc (#29): transitive taint + value-unchanged label-change invalidation + cycles.
  const calc = createCalcGraph({
    sensitivity: {
      cyclePolicy: 'fail-closed',
      lattice: DEFAULT_SENSITIVITY_LATTICE,
    },
  });

  let useSecret = false;
  const refA1 = { docId: 'doc1', id: 'a1', kind: 'custom' as const };
  const refB1 = { docId: 'doc1', id: 'b1', kind: 'custom' as const };
  const refC1 = { docId: 'doc1', id: 'c1', kind: 'custom' as const };
  const refD1 = { docId: 'doc1', id: 'd1', kind: 'custom' as const };

  calc.setInput(refA1, 10);
  calc.setInputSensitivity(refA1, { level: 'public' });
  calc.setInput(refB1, 10);
  calc.setInputSensitivity(refB1, { level: 'confidential' });
  calc.setFormula(refC1, {
    compute: (ctx) => (useSecret ? ctx.read(refB1) : ctx.read(refA1)),
  });
  calc.setFormula(refD1, {
    compute: (ctx) => Number(ctx.read(refC1)) * 2,
  });
  calc.flush();
  assert.equal(calc.getSensitivity(refD1)?.level, 'public');

  // Switch dependency to `b1` (same numeric value `10` -> value cutoff must NOT suppress label propagation!).
  useSecret = true;
  calc.invalidate(refC1);
  let notifiedD1 = false;

  calc.subscribe((res) => {
    if (res.changed.some((ref) => ref.kind === 'custom' && ref.id === 'd1')) {
      notifiedD1 = true;
    }
  });
  calc.flush();
  assert.equal(calc.get(refD1), 20);
  assert.equal(calc.getSensitivity(refD1)?.level, 'confidential');
  assert.ok(
    notifiedD1,
    'label change with unchanged value must notify dependents'
  );
  mark('calc-sensitivity-propagation');

  // 2. Interchange (#34): pre-anchor projection prevents confidential leak in downcast/HTML.
  const secretDoc: EditorDocumentValue = {
    children: [
      {
        children: [{ text: 'Public summary' }],
        id: 'i-pub',
        sensitivity: { level: 'public' },
        type: 'p',
      },
      {
        children: [{ text: 'TOP-SECRET-CANARY-41' }],
        id: 'i-sec',
        sensitivity: { level: 'restricted' },
        type: 'p',
      },
    ],
  };

  const interchange = createInterchangePipeline({
    converters: createStandardHtmlConverters(),
  });
  const rejected = interchange.downcast({
    document: secretDoc,
    kind: 'document',
    sensitivity: {
      clearance: { level: 'internal' },
      mode: 'reject',
    },
  });

  assert.ok(
    rejected.diagnostics.some(
      (d) => d.code === 'interchange-sensitivity-denied'
    )
  );
  assert.equal(rejected.ok, false);

  const redactedHtml = interchange.downcastHtml({
    document: secretDoc,
    kind: 'document',
    sensitivity: {
      clearance: { level: 'internal' },
      mode: 'redact',
      redactionText: '[REDACTED]',
    },
  });

  assert.ok(!redactedHtml.html.includes('TOP-SECRET-CANARY-41'));
  assert.ok(redactedHtml.html.includes('[REDACTED]'));
  assert.equal(redactedHtml.maxSensitivity?.level, 'public');
  mark('interchange-sensitivity-projection');

  // 3. CloudSafe (#8): frontmatter-free restricted doc blocked by sensitivity-exceeded.
  const cs = inspectDocumentMetaCloudSafe(secretDoc, {
    maxSensitivity: { level: 'internal' },
  });

  assert.equal(cs.ok, false);
  if (!cs.ok) {
    assert.equal(cs.reason, 'sensitivity-exceeded');
  }
  const csOk = inspectDocumentMetaCloudSafe(
    { children: [{ children: [{ text: 'ok' }], id: 'p', type: 'p' }] },
    { maxSensitivity: { level: 'internal' } }
  );

  assert.equal(csOk.ok, true);
  mark('cloud-safe-sensitivity-gate');

  // 4. Workspace Query (#20): SQL + FTS5 + live IVM cache isolation & label propagation.
  const store = await createWorkspaceQueryStore({
    driver: createBunBatchDriver(new Database(':memory:')),
  });
  const docPubId = mustDocId('doc-pub');
  const docSecId = mustDocId('doc-sec');

  await store.ingest({
    upserts: [
      {
        bodyText: 'Public roadmap notes',
        records: {
          items: {
            r1: {
              amount: 100,
              group: 'eng',
              sensitivity: { level: 'public' },
            },
            r2: {
              amount: 900,
              group: 'eng',
              sensitivity: { level: 'restricted' },
            },
          },
        },
        summary: {
          aliases: [],
          id: docPubId,
          links: [],
          properties: {},
          sensitivity: { level: 'public' },
          summaryRevision: 1,
          tags: [],
          title: 'Public Doc',
        },
      },
      {
        bodyText: 'TOP-SECRET-CANARY-41 hidden content',
        summary: {
          aliases: [],
          id: docSecId,
          links: [],
          properties: {},
          sensitivity: { level: 'restricted' },
          summaryRevision: 1,
          tags: [],
          title: 'Secret Doc',
        },
      },
    ],
  });

  // FTS5 search under internal clearance MUST NOT return or leak snippet from restricted doc!
  const hits = await store.searchDocs({
    clearance: { level: 'internal' },
    query: 'CANARY',
  });

  assert.equal(hits.items.length, 0, 'FTS5 search leaked restricted doc');

  // SQL aggregate under internal clearance sees only public record (`sum = 100`), while restricted clearance sees `1000`!
  const aggInternal = await store.aggregateRecords({
    aggregates: [{ as: 'total', field: 'data.amount', fn: 'sum' }],
    clearance: { level: 'internal' },
    groupBy: ['data.group'],
    recordSet: 'items',
  });
  const aggRestricted = await store.aggregateRecords({
    aggregates: [{ as: 'total', field: 'data.amount', fn: 'sum' }],
    clearance: { level: 'restricted' },
    groupBy: ['data.group'],
    recordSet: 'items',
  });

  assert.equal(aggInternal.groups[0]?.metrics.total, 100);
  assert.equal(aggRestricted.groups[0]?.metrics.total, 1000);
  assert.equal(aggRestricted.groups[0]?.sensitivity?.level, 'restricted');

  // Live IVM watch cache isolation between two simultaneous clearances on the same query!
  const ivmInternal = store.watch({
    clearance: { level: 'internal' },
    from: { kind: 'records', recordSet: 'items' },
  });
  const ivmRestricted = store.watch({
    clearance: { level: 'restricted' },
    from: { kind: 'records', recordSet: 'items' },
  });

  await ivmInternal.ready();
  await ivmRestricted.ready();
  assert.equal(ivmInternal.snapshot().data?.length, 1);
  assert.equal(ivmRestricted.snapshot().data?.length, 2);
  ivmInternal.close();
  ivmRestricted.close();
  await store.close();
  mark('workspace-query-ivm-clearance');

  // Block-level skeleton & hydration reads must enforce store default clearance with zero existence oracle.
  const blockStore = await createWorkspaceQueryStore({
    clearance: { level: 'internal' },
    driver: createBunBatchDriver(new Database(':memory:')),
    storeBlocks: true,
  });

  await blockStore.ingest({
    upserts: [
      {
        bodyText: 'Public block text',
        document: {
          children: [
            {
              children: [{ text: 'Public block text' }],
              id: 'b-pub-1',
              type: 'p',
            },
          ],
        },
        summary: {
          aliases: [],
          id: docPubId,
          links: [],
          properties: {},
          sensitivity: { level: 'public' },
          summaryRevision: 1,
          tags: [],
          title: 'Public Doc',
        },
      },
      {
        bodyText: 'Restricted block secret',
        document: {
          children: [
            {
              children: [{ text: 'Restricted block secret' }],
              id: 'b-sec-1',
              type: 'p',
            },
          ],
        },
        summary: {
          aliases: [],
          id: docSecId,
          links: [],
          properties: {},
          sensitivity: { level: 'restricted' },
          summaryRevision: 1,
          tags: [],
          title: 'Secret Doc',
        },
      },
    ],
  });

  assert.equal(
    await blockStore.getDocumentSkeleton(docSecId),
    null,
    'getDocumentSkeleton must fail closed to null for docs exceeding store clearance'
  );
  assert.equal(
    await blockStore.hydrateBlocks(docSecId, { range: { end: 10, start: 0 } }),
    null,
    'hydrateBlocks(range) must fail closed to null for docs exceeding store clearance'
  );
  assert.equal(
    await blockStore.hydrateBlocks(docSecId, { blockIds: ['b-sec-1'] }),
    null,
    'hydrateBlocks(blockIds) must fail closed to null for docs exceeding store clearance'
  );
  assert.equal(
    await blockStore.updateBlockHeightHints(docSecId, 'desktop', {
      'b-sec-1': 42,
    }),
    0,
    'updateBlockHeightHints must refuse hidden docs without existence oracle'
  );
  const pubSkeleton = await blockStore.getDocumentSkeleton(docPubId);
  const pubBatch = await blockStore.hydrateBlocks(docPubId, {
    range: { end: 10, start: 0 },
  });

  assert.equal(pubSkeleton?.blockCount, 1);
  assert.equal(pubBatch?.blocks.length, 1);
  assert.equal(pubBatch?.blocks[0]?.id, 'b-pub-1');

  // Summary-only upsert omitting sensitivity must preserve existing restricted sensitivity
  // rather than clobbering sensitivity_json to NULL and exposing cached restricted blocks.
  await blockStore.ingest({
    upserts: [
      {
        summary: {
          aliases: [],
          id: docSecId,
          links: [],
          properties: {},
          summaryRevision: 2,
          tags: ['updated-summary'],
          title: 'Secret Doc Renamed',
        },
      },
    ],
  });
  assert.equal(
    await blockStore.getDocumentSkeleton(docSecId),
    null,
    'Summary-only upsert omitting sensitivity must not reopen restricted cached skeleton'
  );
  assert.equal(
    await blockStore.hydrateBlocks(docSecId, { range: { end: 10, start: 0 } }),
    null,
    'Summary-only upsert omitting sensitivity must not reopen restricted cached blocks'
  );

  await blockStore.close();
  mark('workspace-query-block-clearance');
};

const verifyLegalHoldCryptoShredAndEDiscovery = async () => {
  const legalAuthority = await generateSigningIdentity({ extractable: true });
  const rogue = await generateSigningIdentity({ extractable: true });
  const device = await generateDeviceIdentity({ deviceId: 'dev-41' });
  const spaceId = 'space-41';
  const docId = 'doc-41';
  const genesis = await createGenesisKeyEpoch({
    adminIdentity: device,
    docId,
    members: [{ ...device.publicIdentity, role: 'admin' }],
    spaceId,
  });

  // 1. WORM LegalHold lifecycle invariants.
  const now = Date.now();
  const complianceHold = await issueLegalHold({
    holdId: 'hold-comp-1',
    issuedAt: now,
    issuer: legalAuthority,
    matterId: 'matter-2026-01',
    mode: 'compliance',
    retainUntil: now + 86_400_000,
    scope: { docIds: [docId], rooms: [docId] },
  });
  const verifyRes = await verifyLegalHold(complianceHold, {
    trustRoots: [didKeyOf(legalAuthority)],
  });

  assert.ok(verifyRes.ok);

  // Compliance hold cannot be shortened, downgraded, or released early!
  await assert.rejects(
    () =>
      extendLegalHold({
        extendedAt: now + 1000,
        hold: complianceHold,
        retainUntil: now + 1000,
        signer: legalAuthority,
      }),
    /shorten/i
  );
  await assert.rejects(
    () =>
      extendLegalHold({
        extendedAt: now + 1000,
        hold: complianceHold,
        mode: 'governance',
        retainUntil: now + 100_000_000,
        signer: legalAuthority,
      }),
    /downgrade/i
  );
  await assert.rejects(
    () =>
      releaseLegalHold({
        hold: complianceHold,
        reason: 'attempt early release',
        releasedAt: now + 1000,
        signer: legalAuthority,
      }),
    /compliance/i
  );

  // Governance hold can extend monotonically and release via authorized signer.
  const govHold = await issueLegalHold({
    holdId: 'hold-gov-1',
    issuedAt: now,
    issuer: legalAuthority,
    matterId: 'matter-2026-01',
    mode: 'governance',
    releaseAuthorities: [didKeyOf(legalAuthority)],
    retainUntil: 'indefinite',
    scope: { docIds: [docId], rooms: [docId] },
  });
  const extendedGov = await extendLegalHold({
    extendedAt: now + 2000,
    hold: govHold,
    retainUntil: 'indefinite',
    scope: { docIds: [docId, 'doc-42'] },
    signer: legalAuthority,
  });

  // Rogue release refused!
  await assert.rejects(
    () =>
      releaseLegalHold({
        hold: extendedGov,
        reason: 'rogue',
        releasedAt: now + 3000,
        signer: rogue,
      }),
    /not an authorized/i
  );
  const govRelease = await releaseLegalHold({
    hold: extendedGov,
    reason: 'matter closed',
    releasedAt: now + 5000,
    signer: legalAuthority,
  });

  mark('worm-hold-lifecycle');

  // 2. LocalOplog E2EE v2 shreddable DEK + WORM hold veto + cryptoShred + reload + anti-resurrection.
  const oplogStorage = memoryStorageAdapter();
  const oplog = createLocalOplog({
    docId,
    e2ee: {
      identity: device,
      initialEpochs: [genesis.epochRecord],
      retentionBucket: 'pii-user-1',
      spaceId,
      trustedGenesisEpochId: genesis.epochRecord.epochId,
      useShreddableDek: true,
    },
    holdTrustRoots: [didKeyOf(legalAuthority)],
    storage: oplogStorage,
  });

  const baseDoc = oplog.document();
  const nextDoc: EditorDocumentValue = {
    children: [
      { children: [{ text: 'Sensitive PII data' }], id: 'p1', type: 'p' },
    ],
  };
  const diffChange = documentChangeBetween(baseDoc, nextDoc, {
    isSetValued: () => false,
  });

  oplog.commit(diffChange);
  await oplog.flush();

  // Place governance hold -> compact & cryptoShred MUST veto with 'legal-hold-active'!
  await oplog.applyHoldRecord(govHold, { now });
  await oplog.applyHoldRecord(extendedGov, { now: now + 2000 });

  await assert.rejects(
    () => oplog.compact(),
    (err: unknown) =>
      err instanceof LocalSyncError && err.code === 'legal-hold-active'
  );
  await assert.rejects(
    () => oplog.cryptoShred({ now: now + 3000, signer: legalAuthority }),
    (err: unknown) =>
      err instanceof LocalSyncError && err.code === 'legal-hold-active'
  );

  // Release governance hold -> cryptoShred succeeds, emits signed cert with ShreddedEntryHeaders!
  await oplog.applyHoldRecord(govRelease, { now: now + 5000 });
  const cert = await oplog.cryptoShred({
    now: now + 6000,
    reason: 'GDPR Art. 17 erasure request',
    signer: legalAuthority,
  });

  assert.equal(cert.method, 'cryptographic-erasure');
  assert.equal(cert.standard, 'NIST-SP-800-88-Rev2');
  assert.ok(cert.shreddedDekIds.length >= 1);
  assert.ok((cert.shreddedEntryHeaders?.length ?? 0) >= 1);
  const certCheck = await verifyErasureCertificate(cert, {
    trustRoots: [didKeyOf(legalAuthority)],
  });

  assert.ok(certCheck.ok);

  // Warm state is purged immediately!
  assert.ok(
    !JSON.stringify(oplog.document()).includes('Sensitive PII data'),
    'warm oplog state leaked erased PII'
  );

  // Reloading from storage reports shredded envelopes as 'crypto-shredded' without decrypting PII!
  const reloaded = createLocalOplog({
    docId,
    e2ee: {
      identity: device,
      initialEpochs: [genesis.epochRecord],
      retentionBucket: 'pii-user-1',
      spaceId,
      trustedGenesisEpochId: genesis.epochRecord.epochId,
      useShreddableDek: true,
    },
    holdTrustRoots: [didKeyOf(legalAuthority)],
    storage: oplogStorage,
  });
  const loadRes = await reloaded.load();

  assert.ok(
    loadRes.unreadable.some((u) => u.reason === 'crypto-shredded'),
    'reloaded shredded envelope must report crypto-shredded'
  );
  assert.ok(
    !JSON.stringify(reloaded.document()).includes('Sensitive PII data')
  );

  // Anti-resurrection: writing to the shredded bucket must throw 'crypto-shredded'!
  reloaded.commit(
    documentChangeBetween(reloaded.document(), nextDoc, {
      isSetValued: () => false,
    })
  );
  await assert.rejects(
    () => reloaded.flush(),
    (err: unknown) =>
      err instanceof LocalSyncError && err.code === 'crypto-shredded'
  );

  // Export and offline-verify EDiscoveryManifest!
  const manifest = await reloaded.exportEDiscoveryManifest({
    matterId: 'matter-2026-01',
    now: now + 7000,
    signer: legalAuthority,
  });
  const manifestCheck = await verifyEDiscoveryManifest(manifest, {
    erasureTrustRoots: [didKeyOf(legalAuthority)],
    expectedSealSigner: didKeyOf(legalAuthority),
    holdTrustRoots: [didKeyOf(legalAuthority)],
    knownHolds: [extendedGov],
  });

  assert.ok(manifestCheck.ok, 'clean e-discovery manifest must verify');
  assert.equal(manifestCheck.erasureCount, 1);

  // Spoliation detection: ledger where erasure happens BEFORE release must fail verification!
  const spoliatedLedger = await buildComplianceLedger(
    docId,
    [govHold, cert],
    legalAuthority
  );
  const spoliationCheck = await verifyComplianceLedger(spoliatedLedger, {
    erasureTrustRoots: [didKeyOf(legalAuthority)],
    holdTrustRoots: [didKeyOf(legalAuthority)],
  });

  assert.equal(spoliationCheck.ok, false);
  if (!spoliationCheck.ok) {
    assert.equal(spoliationCheck.code, 'spoliation-conflict');
  }

  // Omission detection: omitting `knownHolds` must fail verification!
  const omittedManifest = await createEDiscoveryManifest({
    complianceLedger: await buildComplianceLedger(docId, [], legalAuthority),
    documents: [{ docId }],
    matterId: 'matter-2026-01',
    signer: legalAuthority,
  });
  const omissionCheck = await verifyEDiscoveryManifest(omittedManifest, {
    knownHolds: [govHold],
  });

  assert.equal(omissionCheck.ok, false);
  if (!omissionCheck.ok) {
    assert.equal(omissionCheck.code, 'missing-known-hold');
  }
  oplog.destroy();
  reloaded.destroy();

  // Mixed-bucket snapshot refusal: bucket-scoped shred refuses when a compacted snapshot mixes buckets!
  const mixedStorage = memoryStorageAdapter();
  const mixedGenesis = await createGenesisKeyEpoch({
    adminIdentity: device,
    docId: 'doc-mixed',
    members: [{ ...device.publicIdentity, role: 'admin' }],
    spaceId,
  });
  const mixedLog = createLocalOplog({
    docId: 'doc-mixed',
    e2ee: {
      identity: device,
      initialEpochs: [mixedGenesis.epochRecord],
      retentionBucket: 'bucket-a',
      spaceId,
      trustedGenesisEpochId: mixedGenesis.epochRecord.epochId,
      useShreddableDek: true,
    },
    storage: mixedStorage,
  });

  mixedLog.commit(
    documentChangeBetween(mixedLog.document(), nextDoc, {
      isSetValued: () => false,
    })
  );
  await mixedLog.flush();
  mixedLog.destroy();

  const mixedLogB = createLocalOplog({
    docId: 'doc-mixed',
    e2ee: {
      identity: device,
      initialEpochs: [mixedGenesis.epochRecord],
      retentionBucket: 'bucket-b',
      spaceId,
      trustedGenesisEpochId: mixedGenesis.epochRecord.epochId,
      useShreddableDek: true,
    },
    storage: mixedStorage,
  });

  await mixedLogB.load();
  mixedLogB.commit(
    documentChangeBetween(
      mixedLogB.document(),
      {
        children: [
          { children: [{ text: 'Sensitive PII data' }], id: 'p1', type: 'p' },
          { children: [{ text: 'Bucket B edit' }], id: 'p2', type: 'p' },
        ],
      },
      { isSetValued: () => false }
    )
  );
  await mixedLogB.flush();
  await mixedLogB.compact();
  await assert.rejects(
    () =>
      mixedLogB.cryptoShred({
        bucketIds: ['bucket-a'],
        signer: legalAuthority,
      }),
    (err: unknown) =>
      err instanceof LocalSyncError && err.code === 'mixed-bucket-snapshot'
  );
  mixedLogB.destroy();
  mark('oplog-crypto-shred-and-ediscovery');

  // 3. SyncServer WORM legal hold: writes commit normally while compaction is skipped, reset refused!
  const srvStorage = memoryStorage();
  const srv = createSyncServer({
    authorize: () => ({ access: 'edit', actor: 'u1', decide: true }),
    editor: () =>
      createEditor({
        initialValue: [{ children: [{ text: '' }], id: 'b0', type: 'p' }],
      }),
    holdTrustRoots: [didKeyOf(legalAuthority)],
    retentionMs: 0,
    storage: srvStorage,
  });
  const editGrant = { access: 'edit' as const, actor: 'u1', decide: true };

  await srv.update(docId, editGrant, (tx) => {
    tx.text.insert('v1 ', { at: { offset: 0, path: [0, 0] } });
  });
  await srv.applyHoldRecord(docId, complianceHold, { now });

  // Writes STILL succeed while held, and floor MUST NOT advance!
  await srv.update(docId, editGrant, (tx) => {
    tx.text.insert('v2 ', { at: { offset: 0, path: [0, 0] } });
  });
  const peeked = await srvStorage.peek(docId);

  assert.equal(peeked?.floor, 0, 'held room must not advance compaction floor');
  assert.equal(peeked?.head, 2, 'held room must still accept writes');

  // Reset and plaintext purge are vetoed while held!
  await assert.rejects(() => srv.resetEpoch(docId), /legal hold/i);
  await assert.rejects(
    () =>
      srv.cryptoShred(docId, {
        allowPlaintextPurge: true,
        now: now + 1000,
        signer: legalAuthority,
      }),
    /legal hold/i
  );
  // Plaintext SyncServer refuses cryptoShred without explicit allowPlaintextPurge!
  await assert.rejects(
    () => srv.cryptoShred('unheld-room', { signer: legalAuthority }),
    /allowPlaintextPurge/i
  );

  // Cloudflare DO SQLite storage WORM hold enforcement + Postgres DDL parity!
  const cfDb = new Database(':memory:');
  const cfStorage = sqliteStorage(docId, createBunRoomStorage(cfDb) as never);
  const cfSrv = createSyncServer({
    authorize: () => ({ access: 'edit', actor: 'u1', decide: true }),
    editor: () =>
      createEditor({
        initialValue: [{ children: [{ text: '' }], id: 'b0', type: 'p' }],
      }),
    holdTrustRoots: [didKeyOf(legalAuthority)],
    retentionMs: 0,
    storage: cfStorage,
  });

  await cfSrv.update(docId, editGrant, (tx) => {
    tx.text.insert('cf-v1 ', { at: { offset: 0, path: [0, 0] } });
  });
  await cfSrv.applyHoldRecord(docId, complianceHold, { now });
  await cfSrv.update(docId, editGrant, (tx) => {
    tx.text.insert('cf-v2 ', { at: { offset: 0, path: [0, 0] } });
  });
  const cfPeek = await cfStorage.peek(docId);

  assert.equal(
    cfPeek?.floor,
    0,
    'Cloudflare SQLite held room must not compact'
  );
  assert.equal(
    cfPeek?.head,
    2,
    'Cloudflare SQLite held room must still commit writes'
  );
  await assert.rejects(() => cfSrv.resetEpoch(docId), /legal hold/i);

  // Epoch-scoped holds must block compaction, resetEpoch, and cryptoShred on both memory and SQLite,
  // and concurrent conflicting extensions must serialize without corrupting the WORM compliance ledger.
  for (const [label, makeStorage] of [
    ['memory', () => ({ cleanup: () => {}, storage: memoryStorage() })],
    [
      'sqlite',
      () => {
        const db = new Database(':memory:');
        return {
          cleanup: () => db.close(),
          storage: sqliteStorage(
            'epoch-hold-doc',
            createBunRoomStorage(db) as never
          ),
        };
      },
    ],
  ] as const) {
    const { cleanup, storage } = makeStorage();

    try {
      const epochDocId = 'epoch-hold-doc';
      const epochSrv = createSyncServer({
        authorize: () => editGrant,
        checkpointEvery: 1,
        editor: () =>
          createEditor({
            initialValue: [{ children: [{ text: '' }], id: 'b0', type: 'p' }],
          }),
        holdTrustRoots: [didKeyOf(legalAuthority)],
        retentionMs: 0,
        storage,
      });

      await epochSrv.update(epochDocId, editGrant, (tx) => {
        tx.text.insert('e1 ', { at: { offset: 0, path: [0, 0] } });
      });
      const beforeHold = await storage.peek(epochDocId);

      assert.ok(beforeHold?.epoch, `${label}: room must have an epoch`);
      const epochHold = await issueLegalHold({
        holdId: `hold-epoch-${label}`,
        issuedAt: now,
        issuer: legalAuthority,
        matterId: 'matter-epoch-hold',
        mode: 'compliance',
        retainUntil: now + 3_600_000,
        scope: { epochIds: [beforeHold.epoch] },
      });

      await epochSrv.applyHoldRecord(epochDocId, epochHold, { now });
      for (let i = 0; i < 4; i += 1) {
        await epochSrv.update(epochDocId, editGrant, (tx) => {
          tx.text.insert(`e${i + 2} `, { at: { offset: 0, path: [0, 0] } });
        });
      }
      const afterWrite = await storage.peek(epochDocId);

      assert.equal(
        afterWrite?.floor,
        0,
        `${label}: epoch-scoped hold must block compaction even with checkpointEvery=1`
      );
      await assert.rejects(
        () => epochSrv.resetEpoch(epochDocId),
        /legal hold/i,
        `${label}: epoch-scoped hold must block resetEpoch`
      );
      await assert.rejects(
        () =>
          epochSrv.cryptoShred(epochDocId, {
            allowPlaintextPurge: true,
            now: now + 1000,
            signer: legalAuthority,
          }),
        /legal hold/i,
        `${label}: epoch-scoped hold must block cryptoShred`
      );

      const [extA, extB] = await Promise.all([
        extendLegalHold({
          extendedAt: now + 2000,
          hold: epochHold,
          retainUntil: now + 7_200_000,
          signer: legalAuthority,
        }),
        extendLegalHold({
          extendedAt: now + 2001,
          hold: epochHold,
          retainUntil: now + 7_300_000,
          signer: legalAuthority,
        }),
      ]);
      const { appendComplianceEntry, listComplianceEntries } = storage;

      assert.ok(
        appendComplianceEntry && listComplianceEntries,
        `${label}: storage must expose compliance ledger methods`
      );
      const [resA, resB] = await Promise.all([
        appendComplianceEntry(epochDocId, extA, {
          trustRoots: [didKeyOf(legalAuthority)],
        }),
        appendComplianceEntry(epochDocId, extB, {
          trustRoots: [didKeyOf(legalAuthority)],
        }),
      ]);
      const okCount = [resA, resB].filter((r) => r.ok).length;
      const failCount = [resA, resB].filter(
        (r) => !r.ok && r.reason === 'worm-violation'
      ).length;

      assert.equal(
        okCount,
        1,
        `${label}: exactly one concurrent hold extension must commit`
      );
      assert.equal(
        failCount,
        1,
        `${label}: second concurrent hold extension must fail with worm-violation`
      );
      const ledger = await buildComplianceLedger(
        epochDocId,
        await listComplianceEntries(epochDocId)
      );
      const verified = await verifyComplianceLedger(ledger, {
        holdTrustRoots: [didKeyOf(legalAuthority)],
      });

      assert.equal(
        verified.ok,
        true,
        `${label}: compliance ledger must remain valid after concurrent extensions`
      );

      // Governance hold release + idempotent retry of original hold must stay released (not reactivated).
      const govRetryHold = await issueLegalHold({
        holdId: `hold-gov-retry-${label}`,
        issuedAt: now + 3000,
        issuer: legalAuthority,
        matterId: 'matter-gov-retry',
        mode: 'governance',
        releaseAuthorities: [didKeyOf(legalAuthority)],
        retainUntil: now + 10_000,
        scope: { rooms: [epochDocId] },
      });
      const govRetryRelease = await releaseLegalHold({
        hold: govRetryHold,
        reason: 'matter closed',
        releasedAt: now + 4000,
        signer: legalAuthority,
      });

      await epochSrv.applyHoldRecord(epochDocId, govRetryHold, {
        now: now + 3000,
      });
      await epochSrv.applyHoldRecord(epochDocId, govRetryRelease, {
        now: now + 4000,
      });
      // Re-applying identical hold after release must not reactivate it or allow extensions.
      await epochSrv.applyHoldRecord(epochDocId, govRetryHold, {
        now: now + 4500,
      });
      const postReleaseExt = await extendLegalHold({
        extendedAt: now + 5000,
        hold: govRetryHold,
        retainUntil: now + 50_000,
        signer: legalAuthority,
      });
      const extAfterRetry = await appendComplianceEntry(
        epochDocId,
        postReleaseExt,
        { trustRoots: [didKeyOf(legalAuthority)] }
      );

      assert.equal(
        extAfterRetry.ok,
        false,
        `${label}: retried hold after release must remain released and reject extensions`
      );
    } finally {
      cleanup();
    }
  }

  // SyncServer cryptoShred atomicity, backdated clock high-water, shreddedEpochIds, and concurrency.
  {
    const shredStorage = memoryStorage();
    const shredRoom = 'shred-contract-room';
    const shredSrv = createSyncServer({
      authorize: () => editGrant,
      checkpointEvery: 1,
      editor: () =>
        createEditor({
          initialValue: [{ children: [{ text: '' }], id: 'b0', type: 'p' }],
        }),
      holdTrustRoots: [didKeyOf(legalAuthority)],
      retentionMs: 0,
      storage: shredStorage,
    });

    await shredSrv.update(shredRoom, editGrant, (tx) => {
      tx.text.insert('keep-me', { at: { offset: 0, path: [0, 0] } });
    });
    const beforeInvalid = await shredStorage.peek(shredRoom);

    await assert.rejects(
      () =>
        shredSrv.cryptoShred(shredRoom, {
          allowPlaintextPurge: true,
          now: now + 100,
          reason: '',
          signer: legalAuthority,
        }),
      /Invalid erasure reason/
    );
    const afterInvalid = await shredStorage.peek(shredRoom);

    assert.equal(
      afterInvalid?.epoch,
      beforeInvalid?.epoch,
      'invalid cryptoShred reason must not reset room epoch'
    );
    assert.equal(
      afterInvalid?.head,
      beforeInvalid?.head,
      'invalid cryptoShred reason must not delete history'
    );

    // Expired hold + later release + backdated now override must produce a verifier-clean certificate.
    const shortHold = await issueLegalHold({
      holdId: 'hold-short-expired',
      issuedAt: now,
      issuer: legalAuthority,
      matterId: 'matter-short',
      mode: 'compliance',
      retainUntil: now + 500,
      scope: { rooms: [shredRoom] },
    });
    const laterGov = await issueLegalHold({
      holdId: 'hold-later-gov',
      issuedAt: now + 2000,
      issuer: legalAuthority,
      matterId: 'matter-later',
      mode: 'governance',
      releaseAuthorities: [didKeyOf(legalAuthority)],
      retainUntil: now + 10_000,
      scope: { rooms: [shredRoom] },
    });
    const laterGovRelease = await releaseLegalHold({
      hold: laterGov,
      reason: 'done',
      releasedAt: now + 3000,
      signer: legalAuthority,
    });

    await shredSrv.applyHoldRecord(shredRoom, shortHold, { now });
    await shredSrv.applyHoldRecord(shredRoom, laterGov, { now: now + 2000 });
    await shredSrv.applyHoldRecord(shredRoom, laterGovRelease, {
      now: now + 3000,
    });

    const peekedBeforeConcurrent = await shredStorage.peek(shredRoom);

    assert.ok(peekedBeforeConcurrent?.epoch, 'room must exist before purge');
    const epochBeforeConcurrent = peekedBeforeConcurrent.epoch;
    // Backdated now inside expired hold window must still fail closed at caller clock.
    await assert.rejects(
      () =>
        shredSrv.cryptoShred(shredRoom, {
          allowPlaintextPurge: true,
          now: now + 200,
          signer: legalAuthority,
        }),
      /legal hold/i,
      'backdated cryptoShred now inside hold window must be blocked'
    );
    // A future-dated unrelated ledger record must NOT prematurely expire an active compliance hold.
    {
      const futureStorage = memoryStorage();
      const futureRoom = 'future-record-room';
      const futureSrv = createSyncServer({
        authorize: () => editGrant,
        editor: () =>
          createEditor({
            initialValue: [{ children: [{ text: '' }], id: 'b0', type: 'p' }],
          }),
        holdTrustRoots: [didKeyOf(legalAuthority)],
        retentionMs: 0,
        storage: futureStorage,
      });

      await futureSrv.update(futureRoom, editGrant, (tx) => {
        tx.text.insert('still-held', { at: { offset: 0, path: [0, 0] } });
      });
      const activeCompHold = await issueLegalHold({
        holdId: 'hold-active-comp',
        issuedAt: now,
        issuer: legalAuthority,
        matterId: 'matter-active-comp',
        mode: 'compliance',
        retainUntil: now + 86_400_000,
        scope: { rooms: [futureRoom] },
      });
      const futureUnrelatedHold = await issueLegalHold({
        holdId: 'hold-future-other',
        issuedAt: now + 2 * 86_400_000,
        issuer: legalAuthority,
        matterId: 'matter-future-other',
        mode: 'governance',
        releaseAuthorities: [didKeyOf(legalAuthority)],
        retainUntil: now + 3 * 86_400_000,
        scope: { rooms: ['other-room'] },
      });

      await futureSrv.applyHoldRecord(futureRoom, activeCompHold, { now });
      await futureSrv.applyHoldRecord(futureRoom, futureUnrelatedHold, { now });
      await assert.rejects(
        () =>
          futureSrv.cryptoShred(futureRoom, {
            allowPlaintextPurge: true,
            now: now + 1000,
            signer: legalAuthority,
          }),
        /legal hold/i,
        'future-dated unrelated ledger entry must not expire an active compliance hold'
      );
    }

    // After shortHold expired (now + 600 >= now + 500), concurrent purges serialize cleanly and
    // stamp erasedAt >= highWater (now + 3000) so offline verification passes.
    const [cert1, cert2] = await Promise.all([
      shredSrv.cryptoShred(shredRoom, {
        allowPlaintextPurge: true,
        now: now + 600,
        signer: legalAuthority,
      }),
      shredSrv.cryptoShred(shredRoom, {
        allowPlaintextPurge: true,
        now: now + 650,
        signer: legalAuthority,
      }),
    ]);

    assert.deepEqual(
      cert1.shreddedEpochIds,
      [epochBeforeConcurrent],
      'cryptoShred certificate must record shreddedEpochIds for offline epoch-hold verification'
    );
    assert.notEqual(
      cert1.shreddedEpochIds[0],
      cert2.shreddedEpochIds[0],
      'concurrent cryptoShred calls must serialize and certify distinct epochs'
    );
    assert.ok(
      cert1.erasedAt >= now + 3000,
      'cryptoShred erasedAt must respect compliance ledger high-water timestamp'
    );
    const { listComplianceEntries: listShredEntries } = shredStorage;

    assert.ok(
      listShredEntries,
      'memoryStorage must expose listComplianceEntries'
    );
    const shredLedger = await buildComplianceLedger(
      shredRoom,
      await listShredEntries(shredRoom)
    );
    const shredVerified = await verifyComplianceLedger(shredLedger, {
      erasureTrustRoots: [didKeyOf(legalAuthority)],
      holdTrustRoots: [didKeyOf(legalAuthority)],
    });

    assert.equal(
      shredVerified.ok,
      true,
      'concurrent cryptoShred + backdated now ledger must pass offline verification'
    );
  }

  // BlindRelay + LocalOplog epoch-only legal holds must block compact and cryptoShred.
  {
    const epochLocalStorage = memoryStorageAdapter();
    const epochOplog = createLocalOplog({
      docId,
      e2ee: {
        identity: device,
        initialEpochs: [genesis.epochRecord],
        retentionBucket: 'default',
        spaceId,
        trustedGenesisEpochId: genesis.epochRecord.epochId,
        useShreddableDek: true,
      },
      holdTrustRoots: [didKeyOf(legalAuthority)],
      storage: epochLocalStorage,
    });

    const epochDiff = documentChangeBetween(
      epochOplog.document(),
      {
        children: [{ children: [{ text: 'secret' }], id: 'p1', type: 'p' }],
      },
      { isSetValued: () => false }
    );

    epochOplog.commit(epochDiff);
    await epochOplog.flush();
    // Invalid erasure reason on E2EE LocalOplog must fail BEFORE deleting any DEK slot or warm state.
    await assert.rejects(
      () =>
        epochOplog.cryptoShred({
          now: now + 100,
          reason: '',
          signer: legalAuthority,
        }),
      /Invalid erasure reason/
    );
    const deksAfterInvalid = await epochLocalStorage.loadRange([
      'oplog',
      docId,
      'compliance',
      'deks',
    ]);

    assert.ok(
      deksAfterInvalid.length > 0,
      'E2EE LocalOplog.cryptoShred with invalid reason must not delete DEK slots'
    );
    assert.equal(
      JSON.stringify(epochOplog.document()).includes('secret'),
      true,
      'E2EE LocalOplog.cryptoShred with invalid reason must not purge warm state'
    );
    const localEpochHold = await issueLegalHold({
      holdId: 'hold-local-epoch-only',
      issuedAt: now,
      issuer: legalAuthority,
      matterId: 'matter-local-epoch',
      mode: 'compliance',
      retainUntil: now + 3_600_000,
      scope: { epochIds: [genesis.epochRecord.epochId] },
    });

    await epochOplog.applyHoldRecord(localEpochHold, { now });
    await assert.rejects(
      () => epochOplog.compact(),
      (e: unknown) =>
        e instanceof LocalSyncError && e.code === 'legal-hold-active',
      'LocalOplog.compact must block under epoch-only hold'
    );
    await assert.rejects(
      () =>
        epochOplog.cryptoShred({
          epochIds: [genesis.epochRecord.epochId],
          now: now + 500,
          signer: legalAuthority,
        }),
      (e: unknown) =>
        e instanceof LocalSyncError && e.code === 'legal-hold-active',
      'LocalOplog.cryptoShred must block under epoch-only hold'
    );

    const epochRelay = createBlindRelay({
      holdTrustRoots: [didKeyOf(legalAuthority)],
    });

    await epochRelay.publishEpoch(genesis.epochRecord);
    const { slot: dekSlot } = await createShreddableDekSlot({
      docId,
      epochKey: genesis.epochKey,
      epochRecord: genesis.epochRecord,
      identity: device,
      retentionBucket: 'default',
      spaceId,
    });

    await epochRelay.publishDekSlot(dekSlot);
    await epochRelay.applyHoldRecord(spaceId, docId, localEpochHold);
    await assert.rejects(
      () =>
        epochRelay.cryptoShred(spaceId, docId, {
          epochIds: [genesis.epochRecord.epochId],
          now: now + 500,
          signer: legalAuthority,
        }),
      (e: unknown) =>
        e instanceof LocalSyncError && e.code === 'legal-hold-active',
      'BlindRelay.cryptoShred must block under epoch-only hold'
    );
  }
  cfDb.close();

  const pgSql = postgresSyncSchemaSql('custom_schema');

  assert.ok(
    pgSql.includes('sync_compliance_ledger'),
    'Postgres DDL must define sync_compliance_ledger table'
  );
  mark('sync-server-worm-hold');

  // 4. BlobStore E2EE O(1) cryptoShred + remote delete + anti-resurrection + docIds hold fail-closed!
  const remote = createMemoryBlobRemote();
  const blobStorage = memoryStorageAdapter();
  const blobStore = createBlobStore({
    e2ee: {
      activeEpoch: () => genesis.epochRecord,
      domainId: docId,
      epochs: () => [genesis.epochRecord],
      identity: device,
      spaceId,
      trustedGenesisEpochId: genesis.epochRecord.epochId,
    },
    holdTrustRoots: [didKeyOf(legalAuthority)],
    remote,
    storage: blobStorage,
  });

  const payloadBytes = new TextEncoder().encode('Confidential PDF attachment');
  const uploaded = await blobStore.put(payloadBytes);

  await blobStore.push(uploaded.uri);
  assert.equal(remote.manifestCount(), 1);

  // Place doc-scoped hold -> blobStore.cryptoShred fails closed without docHoldBlobUris!
  await blobStore.applyHoldRecord(govHold, { now });
  await assert.rejects(
    () =>
      blobStore.cryptoShred(uploaded.uri, {
        now: now + 1000,
        signer: legalAuthority,
      }),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'legal-hold-active'
  );
  // GC also fails closed under doc-scoped hold when docHoldBlobUris is omitted!
  const gcHeld = await blobStore.collectGarbage({
    gracePeriodMs: 0,
    liveRefs: [],
    now: () => now + 10_000,
  });

  assert.equal(gcHeld.deletedObjects, 0);
  assert.equal(gcHeld.skippedLegalHold, 1);

  // Release hold -> O(1) cryptoShred destroys local + remote slot and tombstones resurrection!
  await blobStore.applyHoldRecord(extendedGov, { now: now + 2000 });
  await blobStore.applyHoldRecord(govRelease, { now: now + 5000 });
  const blobCert = await blobStore.cryptoShred(uploaded.uri, {
    now: now + 6000,
    signer: legalAuthority,
  });

  assert.equal(blobCert.method, 'cryptographic-erasure');
  assert.equal(blobCert.replicaScope, 'local-and-remote');
  assert.equal(remote.manifestCount(), 0, 'remote slot must be deleted');
  await assert.rejects(
    () => blobStore.read(uploaded.uri),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'crypto-shredded'
  );
  await assert.rejects(
    () => blobStore.put(payloadBytes),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'crypto-shredded'
  );

  // Also prove workspace GC expansion works cleanly on a fresh workspace!
  const ws2 = createWorkspace({
    createEditor: ({ docId: id, initialValue }) =>
      createEditor({ id, initialValue }),
  });

  const gcWs = await collectWorkspaceBlobGarbage({
    blobs: blobStore,
    gracePeriodMs: 0,
    workspace: ws2,
  });

  assert.ok(gcWs.keptObjects >= 0);
  ws2.destroy();
  blobStore.destroy();
  mark('blob-store-hold-and-shred');

  // 5. BlindRelay v2 DEK publish, shred & anti-resurrection!
  const relay = createBlindRelay({
    holdTrustRoots: [didKeyOf(legalAuthority)],
  });

  await relay.publishEpoch(genesis.epochRecord);
  const { dek, slot } = await createShreddableDekSlot({
    docId,
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: device,
    retentionBucket: 'relay-bucket',
    spaceId,
  });
  const pubSlot = await relay.publishDekSlot(slot);

  assert.ok(pubSlot.ok);
  const envV2 = await encryptEnvelope({
    dek,
    docId,
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: device,
    kind: 'inc',
    plaintext: new TextEncoder().encode('hello relay v2'),
    spaceId,
  });
  const pubEnv = await relay.publishEnvelope(envV2);

  assert.ok(pubEnv.ok);
  const relayCert = await relay.cryptoShred(spaceId, docId, {
    bucketIds: ['relay-bucket'],
    now: now + 6000,
    signer: legalAuthority,
  });

  assert.equal(relayCert.method, 'cryptographic-erasure');
  const resurrectedSlot = await relay.publishDekSlot(slot);

  assert.equal(resurrectedSlot.ok, false);
  if (!resurrectedSlot.ok) {
    assert.equal(resurrectedSlot.reason, 'crypto-shredded');
  }
  const resurrectedEnv = await relay.publishEnvelope(envV2);

  assert.equal(resurrectedEnv.ok, false);
  if (!resurrectedEnv.ok) {
    assert.equal(resurrectedEnv.reason, 'crypto-shredded');
  }
  mark('blind-relay-v2-shred');

  // 6. Crash-atomicity (persist WORM certificate before deleting slots/DEKs/chunks),
  //    serialized LocalOplog compliance appends, epoch-scoped inbound erasure holds,
  //    SyncServer.applyFederatedErasure scope guard, and SQLite recorded_at high-water parity.
  const wrapFailOnComplianceSave = (
    inner: ReturnType<typeof memoryStorageAdapter>,
    shouldFail: () => boolean
  ) => ({
    load: inner.load.bind(inner),
    loadRange: inner.loadRange.bind(inner),
    remove: inner.remove.bind(inner),
    removeRange: inner.removeRange.bind(inner),
    save: async (key: readonly string[], data: Uint8Array) => {
      if (
        shouldFail() &&
        key.includes('compliance') &&
        key.includes('ledger')
      ) {
        throw new Error('simulated compliance ledger write failure');
      }

      return inner.save(key, data);
    },
  });

  // 6a. BlobStore.cryptoShred must not record a false local-and-remote certificate when
  //     remote.deleteManifest fails, must not delete local slots when compliance save fails,
  //     and must not cross-contaminate expired vs active doc holds in GC or cryptoShred.
  let failBlobLedger = false;
  let failRemoteDelete = false;
  const rawBlobRemote = createMemoryBlobRemote();
  const atomicBlobRemote = {
    ...rawBlobRemote,
    deleteManifest: async (
      slotId: Parameters<NonNullable<typeof rawBlobRemote.deleteManifest>>[0],
      opts?: Parameters<NonNullable<typeof rawBlobRemote.deleteManifest>>[1]
    ) => {
      if (failRemoteDelete) {
        throw new Error('simulated remote manifest delete failure');
      }

      return rawBlobRemote.deleteManifest(slotId, opts);
    },
  };
  const atomicBlobInner = memoryStorageAdapter();
  const atomicBlobStore = createBlobStore({
    e2ee: {
      activeEpoch: () => genesis.epochRecord,
      domainId: docId,
      epochs: () => [genesis.epochRecord],
      identity: device,
      spaceId,
      trustedGenesisEpochId: genesis.epochRecord.epochId,
    },
    holdTrustRoots: [didKeyOf(legalAuthority)],
    remote: atomicBlobRemote,
    storage: wrapFailOnComplianceSave(atomicBlobInner, () => failBlobLedger),
  });
  const atomicBlob = await atomicBlobStore.put(payloadBytes);

  await atomicBlobStore.push(atomicBlob.uri);
  failRemoteDelete = true;
  await assert.rejects(
    () =>
      atomicBlobStore.cryptoShred(atomicBlob.uri, {
        now: now + 7000,
        signer: legalAuthority,
      }),
    /simulated remote manifest delete failure/
  );
  failRemoteDelete = false;
  const ledgerAfterRemoteFail = await atomicBlobStore.listComplianceLedger();

  assert.equal(
    ledgerAfterRemoteFail.links.length,
    0,
    'Failed remote.deleteManifest must not persist a false local-and-remote WORM certificate'
  );
  assert.equal(rawBlobRemote.manifestCount(), 1);
  assert.deepEqual(
    await atomicBlobStore.read(atomicBlob.uri),
    payloadBytes,
    'Blob must remain readable after failed remote.deleteManifest'
  );

  // Local-only compliance save failure must leave local slot intact.
  failBlobLedger = true;
  await assert.rejects(
    () =>
      atomicBlobStore.cryptoShred(atomicBlob.uri, {
        localOnly: true,
        now: now + 7100,
        signer: legalAuthority,
      }),
    /simulated compliance ledger write failure/
  );
  failBlobLedger = false;
  assert.deepEqual(
    await atomicBlobStore.read(atomicBlob.uri),
    payloadBytes,
    'BlobStore local payload must survive failed compliance certificate persistence'
  );

  // Expired doc hold (doc-expired) must not be cross-contaminated by an active doc hold (doc-active).
  const blobExpiredDoc = await atomicBlobStore.put(
    new TextEncoder().encode('Expired doc blob')
  );
  const blobActiveDoc = await atomicBlobStore.put(
    new TextEncoder().encode('Active doc blob')
  );
  const expiredDocHold = await issueLegalHold({
    holdId: 'hold-doc-expired',
    issuedAt: now,
    issuer: legalAuthority,
    matterId: 'matter-exp',
    mode: 'governance',
    releaseAuthorities: [didKeyOf(legalAuthority)],
    retainUntil: now + 1000,
    scope: { docIds: ['doc-expired'] },
  });
  const activeDocHold = await issueLegalHold({
    holdId: 'hold-doc-active',
    issuedAt: now,
    issuer: legalAuthority,
    matterId: 'matter-act',
    mode: 'compliance',
    retainUntil: 'indefinite',
    scope: { docIds: ['doc-active'] },
  });

  await atomicBlobStore.applyHoldRecord(expiredDocHold, { now });
  await atomicBlobStore.applyHoldRecord(activeDocHold, { now });
  const docHoldMap = new Map<string, ReadonlySet<string>>([
    ['doc-active', new Set([blobActiveDoc.uri])],
    ['doc-expired', new Set([blobExpiredDoc.uri])],
  ]);
  const expiredDocCert = await atomicBlobStore.cryptoShred(blobExpiredDoc.uri, {
    docHoldBlobUris: docHoldMap,
    localOnly: true,
    now: now + 8000,
    signer: legalAuthority,
  });

  assert.equal(expiredDocCert.method, 'cryptographic-erasure');
  await assert.rejects(
    () =>
      atomicBlobStore.cryptoShred(blobActiveDoc.uri, {
        docHoldBlobUris: docHoldMap,
        localOnly: true,
        now: now + 8100,
        signer: legalAuthority,
      }),
    (err: unknown) =>
      err instanceof BlobStoreError && err.code === 'legal-hold-active'
  );
  atomicBlobStore.destroy();

  // 6b. LocalOplog concurrent applyHoldRecord serialization, rollback on save failure,
  //     cert-before-delete on cryptoShred, and epoch-scoped hold veto on applyErasureCertificate.
  let failOplogLedger = false;
  const atomicOplogInner = memoryStorageAdapter();
  const atomicOplog = createLocalOplog({
    docId,
    e2ee: {
      identity: device,
      initialEpochs: [genesis.epochRecord],
      retentionBucket: 'atomic-bucket',
      spaceId,
      trustedGenesisEpochId: genesis.epochRecord.epochId,
      useShreddableDek: true,
    },
    holdTrustRoots: [didKeyOf(legalAuthority)],
    storage: wrapFailOnComplianceSave(atomicOplogInner, () => failOplogLedger),
  });
  const holdConcurrentA = await issueLegalHold({
    holdId: 'hold-conc-a',
    issuedAt: now,
    issuer: legalAuthority,
    matterId: 'matter-conc',
    mode: 'governance',
    releaseAuthorities: [didKeyOf(legalAuthority)],
    retainUntil: 'indefinite',
    scope: { docIds: ['other-doc'] },
  });
  const holdConcurrentB = await issueLegalHold({
    holdId: 'hold-conc-b',
    issuedAt: now + 10,
    issuer: legalAuthority,
    matterId: 'matter-conc',
    mode: 'governance',
    releaseAuthorities: [didKeyOf(legalAuthority)],
    retainUntil: 'indefinite',
    scope: { docIds: ['other-doc-2'] },
  });

  await Promise.all([
    atomicOplog.applyHoldRecord(holdConcurrentA, { now }),
    atomicOplog.applyHoldRecord(holdConcurrentB, { now: now + 10 }),
  ]);
  const concLedger = await atomicOplog.listComplianceLedger();

  assert.equal(
    concLedger.links.length,
    2,
    'Concurrent LocalOplog.applyHoldRecord calls must serialize to distinct sequences'
  );

  // Failed compliance save must not poison in-memory ledger.
  const holdFailWrite = await issueLegalHold({
    holdId: 'hold-fail-write',
    issuedAt: now + 20,
    issuer: legalAuthority,
    matterId: 'matter-conc',
    mode: 'governance',
    releaseAuthorities: [didKeyOf(legalAuthority)],
    retainUntil: 'indefinite',
    scope: { docIds: [docId] },
  });

  failOplogLedger = true;
  await assert.rejects(
    () => atomicOplog.applyHoldRecord(holdFailWrite, { now: now + 20 }),
    /simulated compliance ledger write failure/
  );
  failOplogLedger = false;
  const ledgerAfterFailedHold = await atomicOplog.listComplianceLedger();

  assert.equal(
    ledgerAfterFailedHold.links.length,
    2,
    'Failed storage.save must not mutate in-memory LocalOplog complianceLedgerEntries'
  );

  // Commit + flush so a DEK slot exists, then fail compliance save during cryptoShred.
  atomicOplog.commit(
    documentChangeBetween(
      atomicOplog.document(),
      {
        children: [
          { children: [{ text: 'Atomic E2EE' }], id: 'p-a1', type: 'p' },
        ],
      },
      { isSetValued: () => false }
    )
  );
  await atomicOplog.flush();
  const dekChunksBeforeFail = await atomicOplogInner.loadRange([
    'oplog',
    docId,
    'compliance',
    'deks',
  ]);

  assert.ok(dekChunksBeforeFail.length >= 1);
  failOplogLedger = true;
  await assert.rejects(
    () =>
      atomicOplog.cryptoShred({
        now: now + 100,
        signer: legalAuthority,
      }),
    /simulated compliance ledger write failure/
  );
  failOplogLedger = false;
  const dekChunksAfterFail = await atomicOplogInner.loadRange([
    'oplog',
    docId,
    'compliance',
    'deks',
  ]);

  assert.equal(
    dekChunksAfterFail.length,
    dekChunksBeforeFail.length,
    'LocalOplog.cryptoShred must not remove DEKs before persisting ErasureCertificate'
  );

  // Epoch-scoped WORM legal hold must block LocalOplog.applyErasureCertificate!
  const epochOnlyHold = await issueLegalHold({
    holdId: 'hold-epoch-inbound',
    issuedAt: now + 150,
    issuer: legalAuthority,
    matterId: 'matter-epoch-inbound',
    mode: 'compliance',
    retainUntil: 'indefinite',
    scope: { epochIds: [genesis.epochRecord.epochId] },
  });

  await atomicOplog.applyHoldRecord(epochOnlyHold, { now: now + 150 });
  const inboundEpochCert = await issueErasureCertificate({
    basis: 'gdpr-art-17',
    destroyedKeyDigests: ['0'.repeat(64)],
    erasedAt: now + 200,
    ledgerHeadHash: concLedger.headHash,
    method: 'cryptographic-erasure',
    replicaScope: 'local-and-remote',
    shreddedEpochIds: [genesis.epochRecord.epochId],
    signer: legalAuthority,
    target: {
      docId,
      epochIds: [genesis.epochRecord.epochId],
      scope: 'document',
    },
  });
  const inboundEpochRes = await atomicOplog.applyErasureCertificate(
    inboundEpochCert,
    { erasureTrustRoots: [didKeyOf(legalAuthority)], now: now + 200 }
  );

  assert.equal(
    inboundEpochRes.status,
    'spoliation-conflict',
    'LocalOplog.applyErasureCertificate must enforce epoch-scoped WORM legal holds'
  );

  // Even when a certificate names only shreddedDekIds (omitting epochIds), applyErasureCertificate
  // must inspect the matched DEK slot's epochId and block on an active epoch-scoped hold.
  const firstDekChunk = dekChunksAfterFail[0];

  assert.ok(firstDekChunk, 'expected remaining DEK chunk');
  const firstDekPayload = JSON.parse(
    new TextDecoder().decode(firstDekChunk.data)
  ) as { dekId: string };
  const dekOnlyCert = await issueErasureCertificate({
    basis: 'gdpr-art-17',
    destroyedKeyDigests: ['3'.repeat(64)],
    erasedAt: now + 210,
    ledgerHeadHash: concLedger.headHash,
    method: 'cryptographic-erasure',
    replicaScope: 'local-and-remote',
    shreddedDekIds: [firstDekPayload.dekId],
    signer: legalAuthority,
    target: {
      docId,
      scope: 'document',
    },
  });
  const dekOnlyRes = await atomicOplog.applyErasureCertificate(dekOnlyCert, {
    erasureTrustRoots: [didKeyOf(legalAuthority)],
    now: now + 210,
  });

  assert.equal(
    dekOnlyRes.status,
    'spoliation-conflict',
    'LocalOplog.applyErasureCertificate must enforce epoch holds for DEKs matched only by dekId'
  );
  atomicOplog.destroy();

  // Interrupted plaintext purge after cert save must finish cleanup on retry and on fresh load().
  let failPlainRemove = false;
  const plainInner = memoryStorageAdapter();
  const plainFaultStorage = {
    load: plainInner.load.bind(plainInner),
    loadRange: plainInner.loadRange.bind(plainInner),
    remove: async (key: readonly string[]) => {
      if (failPlainRemove) {
        throw new Error('simulated chunk delete crash');
      }

      return plainInner.remove(key);
    },
    removeRange: plainInner.removeRange.bind(plainInner),
    save: plainInner.save.bind(plainInner),
  };
  const plainOplog = createLocalOplog({
    docId: 'doc-plain-crash',
    storage: plainFaultStorage,
  });

  plainOplog.commit(
    documentChangeBetween(
      plainOplog.document(),
      {
        children: [
          {
            children: [{ text: 'Must not resurrect' }],
            id: 'p-pc1',
            type: 'p',
          },
        ],
      },
      { isSetValued: () => false }
    )
  );
  await plainOplog.flush();
  const plainPurgeCert = await issueErasureCertificate({
    basis: 'gdpr-art-17',
    destroyedKeyDigests: ['4'.repeat(64)],
    erasedAt: now + 220,
    ledgerHeadHash: '0'.repeat(64),
    method: 'storage-purge',
    replicaScope: 'local-replica',
    signer: legalAuthority,
    target: { docId: 'doc-plain-crash', scope: 'document' },
  });

  failPlainRemove = true;
  await assert.rejects(
    () =>
      plainOplog.applyErasureCertificate(plainPurgeCert, {
        erasureTrustRoots: [didKeyOf(legalAuthority)],
        now: now + 220,
      }),
    /simulated chunk delete crash/
  );
  failPlainRemove = false;
  plainOplog.destroy();

  // Reopen fresh oplog: load() must sweep residual plaintext chunks and never restore purged text.
  const reopenedPlain = createLocalOplog({
    docId: 'doc-plain-crash',
    storage: plainInner,
  });
  const loadedPlain = await reopenedPlain.load();

  assert.equal(loadedPlain.status, 'empty');
  assert.ok(
    !JSON.stringify(loadedPlain.document).includes('Must not resurrect'),
    'Fresh load() after interrupted plaintext purge must not restore purged content'
  );
  reopenedPlain.destroy();

  // 6c. BlindRelay.cryptoShred must persist ErasureCertificate before removing DEK slots.
  let failRelayLedger = false;
  const atomicRelayInner = memoryStorageAdapter();
  const atomicRelay = createBlindRelay({
    holdTrustRoots: [didKeyOf(legalAuthority)],
    storage: wrapFailOnComplianceSave(atomicRelayInner, () => failRelayLedger),
  });

  await atomicRelay.publishEpoch(genesis.epochRecord);
  await atomicRelay.publishDekSlot(slot);
  failRelayLedger = true;
  await assert.rejects(
    () =>
      atomicRelay.cryptoShred(spaceId, docId, {
        bucketIds: ['relay-bucket'],
        now: now + 6000,
        signer: legalAuthority,
      }),
    /simulated compliance ledger write failure/
  );
  failRelayLedger = false;
  const relaySlotsAfterFail = await atomicRelay.listDekSlots(spaceId, docId);

  assert.equal(
    relaySlotsAfterFail.length,
    1,
    'BlindRelay.cryptoShred must not remove DEK slots before persisting ErasureCertificate'
  );

  // 6d. SyncServer.applyFederatedErasure must reject non-room/document scopes (e.g. scope: 'blob').
  const scopeGuardSrv = createSyncServer({
    editor: () =>
      createEditor({
        initialValue: [{ children: [{ text: '' }], type: 'p' }],
      }),
    storage: memoryStorage(),
  });

  await scopeGuardSrv.update('scope-room', editGrant, (tx) => {
    tx.text.insert('Keep me intact', { at: { offset: 0, path: [0, 0] } });
  });
  const blobScopedCert = await issueErasureCertificate({
    basis: 'gdpr-art-17',
    destroyedKeyDigests: ['1'.repeat(64)],
    erasedAt: now + 300,
    ledgerHeadHash: concLedger.headHash,
    method: 'storage-purge',
    replicaScope: 'local-and-remote',
    shreddedBlobUris: [`blob:sha256:${'a'.repeat(64)}`],
    signer: legalAuthority,
    target: {
      blobUri: `blob:sha256:${'a'.repeat(64)}`,
      docId: 'scope-room',
      room: 'scope-room',
      scope: 'blob',
    },
  });
  const scopeGuardRes = await scopeGuardSrv.applyFederatedErasure(
    'scope-room',
    blobScopedCert,
    { erasureTrustRoots: [didKeyOf(legalAuthority)], now: now + 300 }
  );

  assert.equal(
    scopeGuardRes.status,
    'invalid',
    'applyFederatedErasure must reject blob-scoped certificates from wiping a room'
  );
  const scopeGuardDoc = await scopeGuardSrv.getDocument('scope-room');

  assert.ok(
    JSON.stringify(scopeGuardDoc?.document).includes('Keep me intact'),
    'Room document must remain intact after rejected blob-scoped erasure certificate'
  );
  mark('compliance-crash-atomicity-and-epoch-parity');
};

const SUBTLE_OPS = [
  'decrypt',
  'deriveBits',
  'deriveKey',
  'digest',
  'encrypt',
  'exportKey',
  'generateKey',
  'importKey',
  'sign',
  'unwrapKey',
  'verify',
  'wrapKey',
] as const;

type SubtleOp = (typeof SUBTLE_OPS)[number];

type CryptoWorkCounts = Readonly<{
  getRandomValues: number;
  ops: Readonly<Record<SubtleOp, number>>;
  randomBytes: number;
  totalSubtleOps: number;
}>;

const measureCryptoWork = async <T>(
  fn: () => Promise<T>
): Promise<Readonly<{ result: T; work: CryptoWorkCounts }>> => {
  const counts = Object.fromEntries(SUBTLE_OPS.map((op) => [op, 0])) as Record<
    SubtleOp,
    number
  >;
  let getRandomValuesCalls = 0;
  let randomBytes = 0;

  const cryptoProto = Object.getPrototypeOf(globalThis.crypto) as Record<
    string,
    unknown
  >;
  const subtleProto = Object.getPrototypeOf(globalThis.crypto.subtle) as Record<
    string,
    unknown
  >;
  const originalRng = cryptoProto.getRandomValues as (
    array: ArrayBufferView
  ) => ArrayBufferView;
  const originalSubtle = new Map<SubtleOp, (...args: unknown[]) => unknown>();

  cryptoProto.getRandomValues = function getRandomValues(
    this: Crypto,
    array: ArrayBufferView
  ) {
    getRandomValuesCalls += 1;
    randomBytes += array.byteLength;

    return originalRng.call(this, array);
  };

  for (const op of SUBTLE_OPS) {
    const original = subtleProto[op] as (...args: unknown[]) => unknown;

    originalSubtle.set(op, original);
    subtleProto[op] = function countedSubtleOp(
      this: SubtleCrypto,
      ...args: unknown[]
    ) {
      counts[op] += 1;

      return original.apply(this, args);
    };
  }

  try {
    const result = await fn();
    let totalSubtleOps = 0;

    for (const op of SUBTLE_OPS) {
      totalSubtleOps += counts[op];
    }

    return {
      result,
      work: {
        getRandomValues: getRandomValuesCalls,
        ops: { ...counts },
        randomBytes,
        totalSubtleOps,
      },
    };
  } finally {
    cryptoProto.getRandomValues = originalRng;
    for (const [op, original] of originalSubtle) {
      subtleProto[op] = original;
    }
  }
};

const buildBudgetPayload = (docId: string, blockCount: number) =>
  new TextEncoder().encode(
    JSON.stringify({
      docId,
      ops: Array.from({ length: blockCount }, (_, i) => ({
        id: `b${i}`,
        text: `Paragraph content payload number ${i} for realistic envelope sizing.`,
      })),
    })
  );

const verifyKillCriterionBudget = async () => {
  const device = await generateDeviceIdentity({ deviceId: 'bench-dev' });
  const spaceId = 'bench-space';
  const docId = 'bench-doc';
  const genesis = await createGenesisKeyEpoch({
    adminIdentity: device,
    docId,
    members: [{ ...device.publicIdentity, role: 'admin' }],
    spaceId,
  });
  const { dek } = await createShreddableDekSlot({
    docId,
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: device,
    retentionBucket: 'default',
    spaceId,
  });

  // Prime epoch-graph and role caches before counting hot-path per-envelope crypto work.
  const warmupPayload = buildBudgetPayload(docId, 8);
  const warmupV1 = await encryptEnvelope({
    docId,
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: device,
    kind: 'inc',
    plaintext: warmupPayload,
    spaceId,
  });
  const warmupV2 = await encryptEnvelope({
    dek,
    docId,
    epochKey: genesis.epochKey,
    epochRecord: genesis.epochRecord,
    identity: device,
    kind: 'inc',
    plaintext: warmupPayload,
    spaceId,
  });

  const warmupOpenV1 = await decryptEnvelope({
    envelope: warmupV1,
    epochs: [genesis.epochRecord],
    expectedDocId: docId,
    expectedSpaceId: spaceId,
    identity: device,
  });
  const warmupOpenV2 = await decryptEnvelope({
    envelope: warmupV2,
    epochs: [genesis.epochRecord],
    expectedDocId: docId,
    expectedSpaceId: spaceId,
    identity: device,
    resolveDek: () => dek.dekKey,
  });

  assert.equal(warmupOpenV1.ok, true);
  assert.equal(warmupOpenV2.ok, true);

  // Sweep block counts to prove zero per-block DEK wrapping (O(1) crypto ops and O(1) header delta).
  const blockCounts = [1, 8, 64] as const;
  let baselineByteDelta: number | null = null;
  let storageOverheadPct = 0;
  let encryptSubtleOps = 0;
  let decryptSubtleOps = 0;

  for (const blockCount of blockCounts) {
    const payload = buildBudgetPayload(docId, blockCount);
    const v1Enc = await measureCryptoWork(() =>
      encryptEnvelope({
        docId,
        epochKey: genesis.epochKey,
        epochRecord: genesis.epochRecord,
        identity: device,
        kind: 'inc',
        plaintext: payload,
        spaceId,
      })
    );
    const v2Enc = await measureCryptoWork(() =>
      encryptEnvelope({
        dek,
        docId,
        epochKey: genesis.epochKey,
        epochRecord: genesis.epochRecord,
        identity: device,
        kind: 'inc',
        plaintext: payload,
        spaceId,
      })
    );

    assert.equal(
      v1Enc.work.ops.deriveKey,
      1,
      `v1 encrypt(${blockCount} blocks) expected 1 HKDF deriveKey`
    );
    assert.equal(
      v1Enc.work.ops.encrypt,
      1,
      `v1 encrypt(${blockCount} blocks) expected 1 AES-GCM encrypt`
    );
    assert.equal(
      v1Enc.work.ops.sign,
      1,
      `v1 encrypt(${blockCount} blocks) expected 1 Ed25519 sign`
    );
    assert.equal(
      v1Enc.work.totalSubtleOps,
      3,
      `v1 encrypt(${blockCount} blocks) expected 3 total SubtleCrypto ops`
    );
    assert.equal(
      v1Enc.work.getRandomValues,
      2,
      `v1 encrypt(${blockCount} blocks) expected 2 RNG calls (salt + IV)`
    );
    assert.equal(
      v1Enc.work.randomBytes,
      28,
      `v1 encrypt(${blockCount} blocks) expected 28 random bytes (16B salt + 12B IV)`
    );
    assert.deepEqual(
      v2Enc.work,
      v1Enc.work,
      `v2 encrypt(${blockCount} blocks) must execute zero extra WebCrypto ops vs v1`
    );

    const v1Bytes = JSON.stringify(v1Enc.result).length;
    const v2Bytes = JSON.stringify(v2Enc.result).length;
    const byteDelta = v2Bytes - v1Bytes;

    assert.ok(
      byteDelta > 0,
      `v2 envelope(${blockCount} blocks) must carry DEK header metadata`
    );
    if (baselineByteDelta === null) {
      baselineByteDelta = byteDelta;
    } else {
      assert.equal(
        byteDelta,
        baselineByteDelta,
        `v2 header byte delta must stay O(1) across block counts (1 block=${baselineByteDelta}B, ${blockCount} blocks=${byteDelta}B)`
      );
    }

    if (blockCount === 8) {
      storageOverheadPct = (byteDelta / v1Bytes) * 100;
    }

    const sigCheck = await verifyEnvelopeSignature(
      v2Enc.result,
      genesis.epochRecord
    );

    assert.ok(sigCheck.ok);

    const v1Dec = await measureCryptoWork(() =>
      decryptEnvelope({
        envelope: v1Enc.result,
        epochs: [genesis.epochRecord],
        expectedDocId: docId,
        expectedSpaceId: spaceId,
        identity: device,
      })
    );
    let resolveDekCalls = 0;
    const v2Dec = await measureCryptoWork(() =>
      decryptEnvelope({
        envelope: v2Enc.result,
        epochs: [genesis.epochRecord],
        expectedDocId: docId,
        expectedSpaceId: spaceId,
        identity: device,
        resolveDek: () => {
          resolveDekCalls += 1;

          return dek.dekKey;
        },
      })
    );

    assert.ok(v1Dec.result.ok);
    assert.ok(v2Dec.result.ok);
    assert.deepEqual(v2Dec.result.plaintext, payload);
    assert.equal(
      resolveDekCalls,
      1,
      `v2 decrypt(${blockCount} blocks) expected exactly 1 resolveDek lookup`
    );
    assert.deepEqual(
      v2Dec.work,
      v1Dec.work,
      `v2 decrypt(${blockCount} blocks) must execute zero extra WebCrypto ops vs v1`
    );

    encryptSubtleOps = v2Enc.work.totalSubtleOps;
    decryptSubtleOps = v2Dec.work.totalSubtleOps;
  }

  assert.ok(
    storageOverheadPct < 25,
    `v2 storage overhead ${storageOverheadPct.toFixed(2)}% exceeded 25% kill criterion`
  );

  // Informational wall-clock telemetry only; deterministic work counts and byte deltas gate CI.
  const telemetrySamples = isLight ? 20 : 40;
  const v1Times: number[] = [];
  const v2Times: number[] = [];

  for (let i = 0; i < telemetrySamples; i += 1) {
    const t0 = performance.now();

    await encryptEnvelope({
      docId,
      epochKey: genesis.epochKey,
      epochRecord: genesis.epochRecord,
      identity: device,
      kind: 'inc',
      plaintext: warmupPayload,
      spaceId,
    });
    v1Times.push(performance.now() - t0);

    const t1 = performance.now();

    await encryptEnvelope({
      dek,
      docId,
      epochKey: genesis.epochKey,
      epochRecord: genesis.epochRecord,
      identity: device,
      kind: 'inc',
      plaintext: warmupPayload,
      spaceId,
    });
    v2Times.push(performance.now() - t1);
  }

  v1Times.sort((a, b) => a - b);
  v2Times.sort((a, b) => a - b);
  const medianIdx = Math.floor(telemetrySamples / 2);
  const v1Median = v1Times[medianIdx] ?? 0;
  const v2Median = v2Times[medianIdx] ?? 0;
  const medianDeltaMs = Math.max(0, v2Median - v1Median);

  console.log(
    `[budget] v2 DEK envelope overhead: storage=+${storageOverheadPct.toFixed(2)}% (limit <25%, constant delta=+${baselineByteDelta}B across 1..64 blocks), crypto_ops_delta=+0 (encrypt=${encryptSubtleOps}, decrypt=${decryptSubtleOps}), telemetry_median_delta=+${medianDeltaMs.toFixed(3)}ms (v1=${v1Median.toFixed(3)}ms, v2=${v2Median.toFixed(3)}ms)`
  );
  mark('v2-dek-budget-gate');
};

const main = async () => {
  verifyLatticeAndTaint();
  await verifyLensCapabilityAndServer();
  await verifyPropagationSubstrates();
  await verifyLegalHoldCryptoShredAndEDiscovery();
  await verifyKillCriterionBudget();

  assertReached(
    [
      'lattice-laws',
      'taint-differential-oracle',
      'lens-confinement-and-no-declassify',
      'capability-clearance-attenuation',
      'sync-server-clearance-egress',
      'calc-sensitivity-propagation',
      'interchange-sensitivity-projection',
      'cloud-safe-sensitivity-gate',
      'workspace-query-ivm-clearance',
      'workspace-query-block-clearance',
      'worm-hold-lifecycle',
      'oplog-crypto-shred-and-ediscovery',
      'sync-server-worm-hold',
      'blob-store-hold-and-shred',
      'blind-relay-v2-shred',
      'compliance-crash-atomicity-and-epoch-parity',
      'v2-dek-budget-gate',
    ],
    witnessed
  );

  console.log(
    `taint-legal-hold-crypto-shred-invariants: ok (${witnessed.size} witnesses, mode=${isLight ? 'light' : 'full'})`
  );
};

await main();
