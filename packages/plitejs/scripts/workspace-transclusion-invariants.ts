/**
 * Zero-baseline formal invariant checker for `plitejs/workspace` neutral
 * shared-subtree transclusion.
 *
 * Run:
 *   pnpm check:workspace-transclusion-invariants
 *   pnpm check:workspace-transclusion-invariants --light
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import {
  createEditor,
  definePlugin,
  type EditorDocumentValue,
  property,
  schema,
  target,
} from '../src';
import { authored } from '../src/authored';
import { history } from '../src/history';
import {
  attachTransclusionPortal,
  createWorkspace,
  createWorkspaceTransclusion,
  detachTransclusionPortal,
  type DocId,
  extractTransclusionIds,
  extractTransclusionIdsFromSlice,
  flattenTransclusions,
  hasTransclusionRoots,
  injectTransclusionRoots,
  isTransclusionRootKey,
  isValidTransclusionId,
  mergeTransclusionHosts,
  normalizeTransclusionPasteSlice,
  parseDocId,
  parseTransclusionRootKey,
  readTransclusionPortal,
  replaceTransclusionSliceRoots,
  stampTransclusionSliceOrigin,
  stripTransclusionRoots,
  toTransclusionRootKey,
  unwrapTransclusionsInSlice,
  validateTransclusionGraph,
  WORKSPACE_TRANSCLUSION_ORIGIN,
} from '../src/workspace';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_205;

const mustDefined = <T>(value: T | null | undefined, label: string): T => {
  assert.ok(value !== null && value !== undefined, `Expected ${label}`);

  return value;
};

const mustDocId = (raw: string): DocId =>
  mustDefined(parseDocId(raw), `valid docId: ${raw}`);

const createTransclusionTestPlugin = (elementType = 'synced_block') =>
  definePlugin('testTransclusion', {
    schema: {
      elements: {
        blockquote: {
          content: schema.content.not(schema.content.text(), {
            default: { type: 'paragraph' },
            min: 1,
          }),
        },
        heading: {
          content: schema.content.text({ default: 'text', min: 1 }),
        },
        paragraph: {
          content: schema.content.text({ default: 'text', min: 1 }),
        },
        [elementType]: {
          content: schema.content.text({ default: 'text', min: 1 }),
          contentRoots: {
            body: {
              content: schema.content.all(
                [
                  schema.content.not(schema.content.text()),
                  schema.content.not(schema.content.types([elementType])),
                ],
                { default: { type: 'paragraph' }, min: 1 }
              ),
              ownership: 'shared',
            },
          },
        },
      },
      properties: [
        schema.elementProperty('docUrl', property.string(), {
          copy: 'preserve',
          role: 'metadata',
          target: target.types([elementType]),
          typeChange: 'drop',
        }),
        schema.elementProperty('sourceTitle', property.string(), {
          copy: 'preserve',
          role: 'metadata',
          target: target.types([elementType]),
          typeChange: 'drop',
        }),
        schema.elementProperty(
          'transclusionRole',
          property.enum(['source', 'embed']),
          {
            copy: 'preserve',
            role: 'metadata',
            target: target.types([elementType]),
            typeChange: 'drop',
          }
        ),
        schema.elementProperty(
          'transclusionScope',
          property.enum(['block', 'section', 'document']),
          {
            copy: 'preserve',
            role: 'metadata',
            target: target.types([elementType]),
            typeChange: 'drop',
          }
        ),
      ],
    },
  });

const checkIdAndCodecRoundTrips = (): void => {
  const validIdArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,20}$/);

  fc.assert(
    fc.property(
      fc.uniqueArray(validIdArb, { maxLength: 6, minLength: 1 }),
      (ids) => {
        for (const id of ids) {
          assert.equal(isValidTransclusionId(id), true);
          const key = toTransclusionRootKey(id);

          assert.equal(isTransclusionRootKey(key), true);
          assert.equal(parseTransclusionRootKey(key), id);
        }

        const doc: EditorDocumentValue = {
          children: ids.map((id) => ({
            childRoots: { body: toTransclusionRootKey(id) },
            children: [{ text: '' }],
            type: 'synced_block',
          })),
          roots: Object.fromEntries([
            [
              'other:keep',
              [{ children: [{ text: 'keep' }], type: 'paragraph' }],
            ],
            ...ids.map((id) => [
              toTransclusionRootKey(id),
              [{ children: [{ text: `body-${id}` }], type: 'paragraph' }],
            ]),
          ]),
        };

        assert.deepEqual(extractTransclusionIds(doc), ids);
        assert.equal(hasTransclusionRoots(doc), true);

        const stripped = stripTransclusionRoots(doc);

        assert.equal(hasTransclusionRoots(stripped), false);
        assert.deepEqual(Object.keys(stripped.roots ?? {}), ['other:keep']);

        const reinjected = injectTransclusionRoots(
          stripped,
          new Map(
            ids.map((id) => [
              id,
              [{ children: [{ text: `fresh-${id}` }], type: 'paragraph' }],
            ])
          )
        );

        assert.equal(hasTransclusionRoots(reinjected), true);
        for (const id of ids) {
          assert.deepEqual(reinjected.roots?.[toTransclusionRootKey(id)], [
            { children: [{ text: `fresh-${id}` }], type: 'paragraph' },
          ]);
        }

        // Slice codec round-trip & selective unwrap
        const slice = {
          content: doc.children,
          openEnd: 0,
          openStart: 0,
          roots: doc.roots,
        };

        assert.deepEqual(extractTransclusionIdsFromSlice(slice), ids);
        const firstId = mustDefined(ids[0], 'first id');
        const updatedSlice = replaceTransclusionSliceRoots(
          slice,
          new Map([
            [firstId, [{ children: [{ text: 'updated' }], type: 'paragraph' }]],
          ])
        );

        assert.deepEqual(updatedSlice.roots?.[toTransclusionRootKey(firstId)], [
          { children: [{ text: 'updated' }], type: 'paragraph' },
        ]);

        const unwrapped = unwrapTransclusionsInSlice(
          updatedSlice,
          new Set([firstId])
        );

        assert.equal(
          extractTransclusionIdsFromSlice(unwrapped).includes(firstId),
          false
        );
        assert.equal(
          unwrapped.roots?.[toTransclusionRootKey(firstId)],
          undefined
        );
      }
    ),
    { numRuns: isLight ? 40 : 160, seed }
  );

  // Reject hostile IDs
  for (const bad of [
    '',
    '__proto__',
    'constructor',
    'a:b',
    'x:copy:1',
    '-bad',
  ]) {
    assert.equal(isValidTransclusionId(bad), false);
    assert.equal(parseTransclusionRootKey(`synced:${bad}`), null);
  }
};

/** Independent reference DFS oracle for cycle + longest-path depth validation. */
const referenceValidateGraph = (
  edges: Readonly<Record<string, readonly string[]>>,
  maxDepth: number
): { hasCycle: boolean; maxObservedDepth: number } => {
  const nodes = new Set<string>();

  for (const [u, vs] of Object.entries(edges)) {
    nodes.add(u);
    for (const v of vs) nodes.add(v);
  }

  let hasCycle = false;
  let maxObservedDepth = 0;

  const visit = (node: string, stack: Set<string>, depth: number): void => {
    if (stack.has(node)) {
      hasCycle = true;

      return;
    }
    if (depth > maxObservedDepth) maxObservedDepth = depth;
    if (depth > maxDepth + 1) return;
    stack.add(node);
    for (const next of edges[node] ?? []) {
      visit(next, stack, depth + 1);
      if (hasCycle) return;
    }
    stack.delete(node);
  };

  for (const node of nodes) {
    visit(node, new Set(), 0);
    if (hasCycle) break;
  }

  return { hasCycle, maxObservedDepth };
};

const checkGraphOracleEquivalence = (): void => {
  let sawCycle = false;
  let sawDepthExceeded = false;
  let sawValidDiamond = false;

  // Explicit diamond DAG witness
  const diamond = validateTransclusionGraph(
    { a: ['b', 'c'], b: ['d'], c: ['d'], d: [] },
    { maxDepth: 2 }
  );

  assert.equal(diamond.ok, true);
  if (diamond.ok) {
    assert.equal(diamond.maxObservedDepth, 2);
    sawValidDiamond = true;
  }

  const nodeNames = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5'] as const;
  const graphArb = fc.record({
    n0: fc.subarray([...nodeNames], { maxLength: 3 }),
    n1: fc.subarray([...nodeNames], { maxLength: 3 }),
    n2: fc.subarray([...nodeNames], { maxLength: 3 }),
    n3: fc.subarray([...nodeNames], { maxLength: 3 }),
    n4: fc.subarray([...nodeNames], { maxLength: 3 }),
    n5: fc.subarray([...nodeNames], { maxLength: 3 }),
  });

  const assertGraphOracleParity = (
    sut: ReturnType<typeof validateTransclusionGraph>,
    ref: ReturnType<typeof referenceValidateGraph>,
    maxDepth: number
  ): void => {
    if (ref.hasCycle) {
      if (
        sut.ok ||
        (sut.reason !== 'cycle' && sut.reason !== 'max-depth-exceeded')
      ) {
        throw new Error(
          `graph-oracle-parity: cyclic graph accepted or wrong reason (${JSON.stringify(sut)})`
        );
      }
    } else if (ref.maxObservedDepth > maxDepth) {
      if (sut.ok || sut.reason !== 'max-depth-exceeded') {
        throw new Error(
          `graph-oracle-parity: depth-exceeded graph accepted or wrong reason (${JSON.stringify(sut)})`
        );
      }
    } else if (!sut.ok || sut.maxObservedDepth !== ref.maxObservedDepth) {
      throw new Error(
        `graph-oracle-parity: valid graph mismatch (sut=${JSON.stringify(sut)}, refDepth=${ref.maxObservedDepth})`
      );
    }
  };

  fc.assert(
    fc.property(graphArb, fc.integer({ max: 4, min: 1 }), (edges, maxDepth) => {
      const sut = validateTransclusionGraph(edges, { maxDepth });
      const ref = referenceValidateGraph(edges, maxDepth);

      if (ref.hasCycle) {
        sawCycle = true;
      } else if (ref.maxObservedDepth > maxDepth) {
        sawDepthExceeded = true;
      }
      assertGraphOracleParity(sut, ref, maxDepth);
    }),
    { numRuns: isLight ? 80 : 300, seed: seed + 1 }
  );

  assertReached('graph-oracle:diamond', sawValidDiamond);
  assertReached('graph-oracle:cycle', sawCycle);
  assertReached('graph-oracle:depth-exceeded', sawDepthExceeded);

  assertCalibration(
    'graph-oracle:corrupted-cycle',
    'graph-oracle-parity',
    () => {
      const cyclicEdges = { a: ['b'], b: ['a'] };
      const sut = validateTransclusionGraph(cyclicEdges, { maxDepth: 2 });
      const ref = referenceValidateGraph(cyclicEdges, 2);

      assert.equal(sut.ok, false);
      assertGraphOracleParity({ maxObservedDepth: 1, ok: true }, ref, 2);
    }
  );
};

const checkFlattenBudgetAndBounds = (): void => {
  // Unified budget counts leaf nodes, not just top-level containers
  const threeLeaves = flattenTransclusions(
    {
      children: [
        {
          children: [{ text: 'a' }, { text: 'b' }, { text: 'c' }],
          type: 'paragraph',
        },
      ],
    },
    () => undefined,
    { maxTotalNodes: 1 }
  );

  assert.equal(threeLeaves.nodeLimitReached, true);

  // Cycle, depth, unavailable bounds
  const cyclic = flattenTransclusions(
    {
      children: [
        {
          childRoots: { body: 'synced:a' },
          children: [{ text: '' }],
          type: 'synced_block',
        },
      ],
      roots: {
        'synced:a': [
          {
            childRoots: { body: 'synced:b' },
            children: [{ text: '' }],
            type: 'synced_block',
          },
        ],
        'synced:b': [
          {
            childRoots: { body: 'synced:a' },
            children: [{ text: '' }],
            type: 'synced_block',
          },
        ],
      },
    },
    () => undefined,
    { maxDepth: 4 }
  );

  assert.deepEqual(cyclic.cyclesDetected, ['a']);
};

const checkLiveWorkspaceTransclusionInvariants = async (): Promise<void> => {
  const docA = mustDocId('doc-a');
  const docB = mustDocId('doc-b');
  const docC = mustDocId('doc-c');
  const plugin = createTransclusionTestPlugin();
  const historyPlugin = history();
  const authoredPlugin = authored({ authorId: 'alice' });

  const workspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({
        initialValue,
        plugins: [historyPlugin, authoredPlugin, plugin],
      }),
    maxOpenDocs: 4,
  });

  const sharedKey = toTransclusionRootKey('shared-1');
  const initialShared = [
    { children: [{ text: 'initial shared text' }], type: 'paragraph' },
  ];

  workspace.create({
    id: docA,
    initialValue: {
      children: [
        {
          children: [{ text: 'Source block A' }],
          id: 'same',
          type: 'paragraph',
        },
        {
          childRoots: { body: sharedKey },
          children: [{ text: '' }],
          transclusionRole: 'source',
          transclusionScope: 'section',
          type: 'synced_block',
        },
      ],
      roots: { [sharedKey]: initialShared },
    },
    summary: { title: 'Doc A' },
  });

  workspace.create({
    id: docB,
    initialValue: {
      children: [
        {
          children: [{ text: 'Source block B' }],
          id: 'same',
          type: 'paragraph',
        },
        {
          children: [
            {
              childRoots: { body: sharedKey },
              children: [{ text: '' }],
              transclusionRole: 'embed',
              transclusionScope: 'section',
              type: 'synced_block',
            },
          ],
          type: 'blockquote',
        },
      ],
      roots: { [sharedKey]: initialShared },
    },
    summary: { title: 'Doc B' },
  });

  workspace.create({
    id: docC,
    initialValue: {
      children: [{ children: [{ text: 'Doc C' }], type: 'paragraph' }],
    },
    summary: { title: 'Doc C' },
  });

  const controller = createWorkspaceTransclusion(workspace);
  const observedOrigins: Array<string | undefined> = [];
  const unsubDeltas = workspace.subscribeDeltas((delta) => {
    observedOrigins.push(delta.origin);
  });

  const editorA = mustDefined(workspace.doc(docA).editor(), 'editorA');
  const editorB = mustDefined(workspace.doc(docB).editor(), 'editorB');
  const editorC = mustDefined(workspace.doc(docC).editor(), 'editorC');

  // 1. Body-only edit inside shared root propagates automatically without manual syncDoc,
  //    stamps WORKSPACE_TRANSCLUSION_ORIGIN, and does not pollute peer undo stack.
  editorA.update((tx) => {
    tx.roots.replace(sharedKey, [
      { children: [{ text: 'edited in A' }], type: 'paragraph' },
    ]);
  });

  assert.equal(
    (
      editorB.read.value().roots?.[sharedKey]?.[0] as {
        children?: Array<{ text?: string }>;
      }
    )?.children?.[0]?.text,
    'edited in A'
  );
  assert.equal(
    observedOrigins.includes(WORKSPACE_TRANSCLUSION_ORIGIN),
    true,
    'Replica write must forward WORKSPACE_TRANSCLUSION_ORIGIN into WorkspaceDelta'
  );
  // Undo in B must NOT revert A's propagated edit (history-skip kept B's undo clean)
  assert.equal(editorB.api.history.undo().status, 'empty');

  // Undo in A propagates back to B cleanly
  assert.equal(editorA.api.history.undo().status, 'applied');
  assert.equal(
    (
      editorB.read.value().roots?.[sharedKey]?.[0] as {
        children?: Array<{ text?: string }>;
      }
    )?.children?.[0]?.text,
    'initial shared text'
  );

  // 2. Source-bound ID derivation prevents doc://a#same and doc://b#same collision
  let sawSourceBoundAndUnavailable = false;
  const attA = controller.attach({
    blockId: 'same',
    scope: 'block',
    sourceDocId: docA,
    targetDocId: docC,
  });
  const attB = controller.attach({
    blockId: 'same',
    scope: 'block',
    sourceDocId: docB,
    targetDocId: docC,
  });

  assert.equal(attA.ok, true);
  assert.equal(attB.ok, true);
  if (attA.ok && attB.ok) {
    assert.notEqual(attA.id, attB.id);
    assert.equal(
      (
        editorC.read.value().roots?.[toTransclusionRootKey(attA.id)]?.[0] as {
          children?: Array<{ text?: string }>;
        }
      )?.children?.[0]?.text,
      'Source block A'
    );
    assert.equal(
      (
        editorC.read.value().roots?.[toTransclusionRootKey(attB.id)]?.[0] as {
          children?: Array<{ text?: string }>;
        }
      )?.children?.[0]?.text,
      'Source block B'
    );

    // Explicit reused ID pointing at a different source URL must be rejected
    const conflict = controller.attach({
      blockId: 'same',
      id: attA.id,
      scope: 'block',
      sourceDocId: docB,
      targetDocId: docC,
    });

    assert.deepEqual(conflict, { ok: false, reason: 'source-conflict' });

    // Edit embedded block in C (including block type change) -> writes back to docA#same
    editorC.update((tx) => {
      tx.roots.replace(toTransclusionRootKey(attA.id), [
        { children: [{ text: 'Heading from C' }], type: 'heading' },
      ]);
    });

    assert.deepEqual(editorA.read.value().children[0], {
      children: [{ text: 'Heading from C' }],
      id: 'same',
      type: 'heading',
    });

    // Deleting source block in docA marks entry unavailable
    editorA.update((tx) => {
      tx.nodes.remove({ at: [0] });
    });
    assert.equal(controller.entries().get(attA.id)?.status, 'unavailable');
    sawSourceBoundAndUnavailable =
      !conflict.ok &&
      conflict.reason === 'source-conflict' &&
      controller.entries().get(attA.id)?.status === 'unavailable';
  }

  // 3. LRU eviction + edit in A + reopen B reconciles B from canonical state (no stale overwrite!)
  // Re-edit sharedKey in A while B is evicted
  await workspace.importCold(docB, editorB.read.value());
  const evicted = workspace.evict(docB);

  assert.equal(evicted, true);
  assert.equal(workspace.doc(docB).status(), 'idle');

  editorA.update((tx) => {
    tx.roots.replace(sharedKey, [
      { children: [{ text: 'updated while B evicted' }], type: 'paragraph' },
    ]);
  });

  await workspace.open(docB);
  const reopenedB = mustDefined(workspace.doc(docB).editor(), 'reopenedB');

  const reopenedBText = (
    reopenedB.read.value().roots?.[sharedKey]?.[0] as {
      children?: Array<{ text?: string }>;
    }
  )?.children?.[0]?.text;

  assert.equal(reopenedBText, 'updated while B evicted');
  assert.equal(
    (
      editorA.read.value().roots?.[sharedKey]?.[0] as {
        children?: Array<{ text?: string }>;
      }
    )?.children?.[0]?.text,
    'updated while B evicted'
  );

  // 4. Write-authority safety: proposing peer neither throws nor leaks draft into writable peer
  editorA.api.authored.setView({ intent: 'propose' });
  reopenedB.update((tx) => {
    tx.roots.replace(sharedKey, [
      { children: [{ text: 'from B while A proposing' }], type: 'paragraph' },
    ]);
  });
  // A did not throw and kept its pre-propose root intact
  const editorATextDuringPropose = (
    editorA.read.value().roots?.[sharedKey]?.[0] as {
      children?: Array<{ text?: string }>;
    }
  )?.children?.[0]?.text;

  assert.equal(editorATextDuringPropose, 'updated while B evicted');
  editorA.api.authored.setView({ intent: 'edit' });

  // 5. Recursive detachAll detaches nested portal inside blockquote in docB
  assert.equal(
    controller.getHosts('shared-1').some((h) => h.documentId === docB),
    true
  );
  controller.detachAll('shared-1');
  const detachedAllClean =
    !extractTransclusionIds(editorA.read.value()).includes('shared-1') &&
    !extractTransclusionIds(reopenedB.read.value()).includes('shared-1');

  assert.equal(detachedAllClean, true);

  // 6. Single-editor attach self-cycle refusal + detach in named root
  const okAttach = attachTransclusionPortal(editorC, {
    content: [{ children: [{ text: 'portal content' }], type: 'paragraph' }],
    id: 'local-portal',
  });

  assert.equal(okAttach, true);
  // Put selection inside synced:local-portal and verify self-cycle attach refuses
  editorC.update((tx) => {
    tx.selection.set({
      anchor: {
        offset: 0,
        path: [0, 0],
        root: toTransclusionRootKey('local-portal'),
      },
      focus: {
        offset: 0,
        path: [0, 0],
        root: toTransclusionRootKey('local-portal'),
      },
    });
  });
  const selfCycleRefused = !attachTransclusionPortal(editorC, {
    id: 'local-portal',
  });

  assert.equal(selfCycleRefused, true);

  // Detach primary portal
  const portalIndex = editorC.read
    .value()
    .children.findIndex(
      (n) =>
        typeof n === 'object' &&
        n !== null &&
        'type' in n &&
        (n as Record<string, unknown>).type === 'synced_block' &&
        (n as { childRoots?: { body?: string } }).childRoots?.body ===
          toTransclusionRootKey('local-portal')
    );

  assert.ok(portalIndex !== -1);
  const localPortalDetached = detachTransclusionPortal(editorC, [portalIndex]);

  assert.equal(localPortalDetached, true);

  // 7. Fail-closed 18-hop cycle guard with custom elementType
  const customType = 'custom_embed';
  const customPlugin = createTransclusionTestPlugin(customType);
  const chainWorkspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue, plugins: [customPlugin] }),
    maxOpenDocs: 32,
  });
  const chainController = createWorkspaceTransclusion(chainWorkspace, {
    config: { elementType: customType },
  });

  const chainDocs: DocId[] = [];

  for (let i = 0; i < 19; i += 1) {
    const id = mustDocId(`chain-${i}`);

    chainDocs.push(id);
    chainWorkspace.create({
      id,
      initialValue: {
        children: [
          { children: [{ text: `doc ${i}` }], id: `b${i}`, type: 'paragraph' },
        ],
      },
      summary: { title: `Chain ${i}` },
    });
  }

  let chainAttachedCount = 0;

  for (let i = 0; i < 18; i += 1) {
    const res = chainController.attach({
      blockId: `b${i + 1}`,
      scope: 'block',
      sourceDocId: mustDefined(chainDocs[i + 1], `chainDocs[${i + 1}]`),
      targetDocId: mustDefined(chainDocs[i], `chainDocs[${i}]`),
    });

    assert.equal(res.ok, true);
    if (res.ok) chainAttachedCount += 1;
  }

  // Closing the 19-node cycle (chain-18 -> chain-0) MUST fail closed as 'cycle'
  const closing = chainController.attach({
    blockId: 'b0',
    scope: 'block',
    sourceDocId: mustDefined(chainDocs[0], 'chainDocs[0]'),
    targetDocId: mustDefined(chainDocs[18], 'chainDocs[18]'),
  });

  assert.deepEqual(closing, { ok: false, reason: 'cycle' });

  unsubDeltas();
  controller.dispose();
  workspace.destroy();
  chainController.dispose();
  chainWorkspace.destroy();

  assertReached(
    'live-transclusion:all-7-invariants',
    observedOrigins.includes(WORKSPACE_TRANSCLUSION_ORIGIN) &&
      sawSourceBoundAndUnavailable &&
      evicted &&
      reopenedBText === 'updated while B evicted' &&
      editorATextDuringPropose === 'updated while B evicted' &&
      detachedAllClean &&
      selfCycleRefused &&
      localPortalDetached &&
      chainAttachedCount === 18 &&
      !closing.ok &&
      closing.reason === 'cycle',
    `origin=${observedOrigins.includes(WORKSPACE_TRANSCLUSION_ORIGIN)}, sourceBound=${sawSourceBoundAndUnavailable}, evicted=${evicted}, detachAll=${detachedAllClean}, selfCycle=${selfCycleRefused}, chain=${chainAttachedCount}`
  );
};

const checkPortalIdentityHostsAndClipboard = (): void => {
  const docIdArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,12}$/);
  const syncedIdArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,12}$/);
  const titleArb = fc.stringMatching(/^[A-Za-z0-9 ]{1,18}$/);
  let sawExternalOverride = false;
  let sawPasteBackRestore = false;
  let sawLegacyEmbedPreserved = false;
  let sawSingleOriginalCollapse = false;

  fc.assert(
    fc.property(
      docIdArb,
      docIdArb,
      docIdArb,
      syncedIdArb,
      titleArb,
      (rawA, rawB, rawC, syncedId, rawTitle) => {
        const docA = mustDocId(rawA);
        const docB = mustDocId(rawB === rawA ? `${rawB}-b` : rawB);
        const docC = mustDocId(
          rawC === docA || rawC === docB ? `${rawC}-c` : rawC
        );
        const titleA = rawTitle.trim() || 'Origin Page';
        const rootKey = toTransclusionRootKey(syncedId);

        const sourcePortal = {
          childRoots: { body: rootKey },
          children: [{ text: '' }],
          transclusionRole: 'source' as const,
          type: 'synced_block',
        };
        const baseSlice = {
          content: [sourcePortal],
          openEnd: 0,
          openStart: 0,
          roots: {
            [rootKey]: [{ children: [{ text: 'hello' }], type: 'paragraph' }],
          },
        };

        // 1. Copy on A stamps origin docUrl + sourceTitle without mutating source.
        const copiedFromA = stampTransclusionSliceOrigin(baseSlice, {
          documentId: docA,
          title: titleA,
        });
        assert.equal('docUrl' in sourcePortal, false);

        const stampedInfoOnB = mustDefined(
          readTransclusionPortal(copiedFromA.content[0], docB),
          'stamped info on B'
        );
        assert.equal(stampedInfoOnB.originDocId, docA);
        assert.equal(stampedInfoOnB.role, 'embed');
        assert.equal(stampedInfoOnB.sourceTitle, titleA);
        sawExternalOverride = true;

        // Even with activeDocId undefined (e.g. static render), external docUrl reads as embed.
        const stampedInfoStatic = mustDefined(
          readTransclusionPortal(copiedFromA.content[0]),
          'stamped info static'
        );
        assert.equal(stampedInfoStatic.role, 'embed');

        // 2. Paste A -> B normalizes source -> embed even when root already exists.
        const pastedOnB = normalizeTransclusionPasteSlice(copiedFromA, {
          activeDocId: docB,
        });
        const pastedBNode = pastedOnB.content[0] as Record<string, unknown>;
        assert.equal(pastedBNode.transclusionRole, 'embed');
        assert.equal(
          readTransclusionPortal(pastedBNode, docB)?.originDocId,
          docA
        );

        // 3. Copy B -> C preserves A as origin (never rewrites to B).
        const copiedFromB = stampTransclusionSliceOrigin(pastedOnB, {
          documentId: docB,
          title: 'Page B',
        });
        const pastedOnC = normalizeTransclusionPasteSlice(copiedFromB, {
          activeDocId: docC,
          missingIds: new Set([syncedId]),
        });
        const infoOnC = mustDefined(
          readTransclusionPortal(pastedOnC.content[0], docC),
          'info on C'
        );
        assert.equal(infoOnC.originDocId, docA);
        assert.equal(infoOnC.role, 'embed');

        // 4. Paste B -> A strips self docUrl + stale sourceTitle and restores 'source'.
        const pastedBackOnA = normalizeTransclusionPasteSlice(copiedFromB, {
          activeDocId: docA,
        });
        const backNode = pastedBackOnA.content[0] as Record<string, unknown>;
        assert.equal('docUrl' in backNode, false);
        assert.equal('sourceTitle' in backNode, false);
        assert.equal(backNode.transclusionRole, 'source');
        sawPasteBackRestore = true;

        // 5. Same-page paste A -> A of an un-roled portal strips self docUrl without forcing 'source'.
        const unroledSlice = stampTransclusionSliceOrigin(
          {
            content: [
              {
                childRoots: { body: rootKey },
                children: [{ text: '' }],
                type: 'synced_block',
              },
            ],
            openEnd: 0,
            openStart: 0,
          },
          { documentId: docA, title: titleA }
        );
        const samePageUnroled = normalizeTransclusionPasteSlice(unroledSlice, {
          activeDocId: docA,
        });
        const samePageNode = samePageUnroled.content[0] as Record<
          string,
          unknown
        >;
        assert.equal('docUrl' in samePageNode, false);
        assert.equal('sourceTitle' in samePageNode, false);
        assert.equal(samePageNode.transclusionRole, undefined);

        // 6. Legacy embed without docUrl is never falsely stamped with copying page.
        const legacyEmbedSlice = {
          content: [
            {
              childRoots: { body: rootKey },
              children: [{ text: '' }],
              transclusionRole: 'embed' as const,
              type: 'synced_block',
            },
          ],
          openEnd: 0,
          openStart: 0,
        };
        const stampedLegacy = stampTransclusionSliceOrigin(legacyEmbedSlice, {
          documentId: docB,
          title: 'Page B',
        });
        assert.equal(stampedLegacy, legacyEmbedSlice);
        sawLegacyEmbedPreserved = true;

        // 7. mergeTransclusionHosts guarantees single isOriginal, deduplication, and origin-first order.
        const merged = mergeTransclusionHosts<string>(
          [
            { documentId: docB, isOriginal: true, title: 'Page B' },
            { documentId: docC, isOriginal: true, title: 'Page C' },
          ],
          {
            active: { documentId: docB, title: 'Page B' },
            origin: { documentId: docA, title: titleA },
          }
        );
        assert.equal(merged[0]?.documentId, docA);
        assert.equal(merged[0]?.isOriginal, true);
        assert.equal(merged.filter((h) => h.isOriginal).length, 1);
        assert.equal(
          new Set(merged.map((h) => h.documentId)).size,
          merged.length
        );

        const mergedNoOrigin = mergeTransclusionHosts([
          { documentId: docA, isOriginal: true, title: titleA },
          { documentId: docB, isOriginal: true, title: 'Page B' },
        ]);
        assert.equal(mergedNoOrigin.filter((h) => h.isOriginal).length, 1);
        assert.equal(mergedNoOrigin[0]?.documentId, docA);
        sawSingleOriginalCollapse = true;
      }
    ),
    { numRuns: isLight ? 25 : 80, seed }
  );

  // Verify stale transclusionRole:'source' + external docUrl in rebuildSnapshot never marks embed doc as original.
  const plugin = createTransclusionTestPlugin();
  const ws = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue, plugins: [plugin] }),
    maxOpenDocs: 4,
  });
  const docA = mustDocId('orig-a');
  const docB = mustDocId('embed-b');
  const sharedKey = toTransclusionRootKey('stale-role-1');
  const body = [{ children: [{ text: 'shared' }], type: 'paragraph' }];

  ws.create({
    id: docA,
    initialValue: {
      children: [
        {
          childRoots: { body: sharedKey },
          children: [{ text: '' }],
          transclusionRole: 'source',
          type: 'synced_block',
        },
      ],
      roots: { [sharedKey]: body },
    },
    summary: { title: 'Origin A' },
  });
  ws.create({
    id: docB,
    initialValue: {
      children: [
        {
          childRoots: { body: sharedKey },
          children: [{ text: '' }],
          docUrl: `doc://${docA}#stale-role-1`,
          transclusionRole: 'source',
          type: 'synced_block',
        },
      ],
      roots: { [sharedKey]: body },
    },
    summary: { title: 'Embed B' },
  });

  const ctrl = createWorkspaceTransclusion(ws);
  const hosts = ctrl.getHosts('stale-role-1');
  assert.equal(hosts.filter((h) => h.isOriginal).length, 1);
  assert.equal(hosts.find((h) => h.isOriginal)?.documentId, docA);
  assert.equal(hosts.find((h) => h.documentId === docB)?.isOriginal, undefined);
  ctrl.dispose();
  ws.destroy();

  assertReached(
    'portal-identity-hosts-clipboard:all-invariants',
    sawExternalOverride &&
      sawPasteBackRestore &&
      sawLegacyEmbedPreserved &&
      sawSingleOriginalCollapse,
    `external=${sawExternalOverride}, pasteBack=${sawPasteBackRestore}, legacy=${sawLegacyEmbedPreserved}, singleOrig=${sawSingleOriginalCollapse}`
  );
};

const main = async (): Promise<void> => {
  checkIdAndCodecRoundTrips();
  checkPortalIdentityHostsAndClipboard();
  checkGraphOracleEquivalence();
  checkFlattenBudgetAndBounds();
  await checkLiveWorkspaceTransclusionInvariants();
  console.log(
    `[workspace-transclusion-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${seed})`
  );
};

await main();
