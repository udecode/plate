/**
 * Zero-baseline formal invariant checker for the `reads` scope:
 *   1. Speculative `promoteInheritedSnapshotIndex` key-rebind completeness
 *      (`meta.reboundKeys` not already reported through `meta.boundNodes` are
 *      still delivered to `onKeyRebind`, matching direct live publication).
 *   2. `MAPPED` transition cache isolation across `(binding, lane)` variants
 *      without thrashing or dropping `reboundKeys`.
 *   3. `TopologyBuilder` bulk-mode and incremental-mode `admitNode` exception
 *      unwind atomicity (zero dangling keys in `keys`/`spareKeys`/`inFlightKeys`,
 *      valid re-admission and `finish()`).
 *   4. `TopologyBuilder.rekey` atomicity on duplicate-key and invalid-key throws,
 *      plus same-ordinal cross-scope live rekey preservation.
 *   5. Re-entrant key-slot resolution and interleaved `createTopologyKeyReader`
 *      isolation (no module-global side channels) plus rest-arg `keyOf` path
 *      delivery.
 *   6. Seeded multi-root mutation oracle verifying zero duplicate `NodeKey`
 *      within or across roots, exact `SnapshotIndex` bijection against an
 *      independent tree walk, and `RootDirectory` / unique-map parity.
 *   7. `createEditorSelectorStore` `EMPTY_SELECTOR_DEPENDENCIES` zero-wake law,
 *      `isolateReadValue` shallow-frozen mutable built-in isolation, and
 *      `sameResult` `DOCUMENT_NODES` identity vs value comparison.
 *
 * Run:
 *   pnpm check:reads-invariants
 *   pnpm check:reads-invariants --light
 *   pnpm check:reads-invariants --case='<id>' --seed=<n>
 */
import assert from 'node:assert/strict';

import { DocumentIndex } from '../src/core/change/document-index';
import { RootChange } from '../src/core/change/root-change';
import { isolateReadValue } from '../src/core/clone';
import { getCommitReboundNodeKeys } from '../src/core/commit';
import { getEditorRuntimeOwner } from '../src/core/editor-runtime';
import {
  admitRoot,
  createTopologyKeyReader,
  ROOT_LIST,
  TopologyBuilder,
  topologyEntries,
  topologyHolding,
  topologyKeyAt,
  topologyPathOf,
  topologyRetained,
} from '../src/core/identity-owner';
import { getOwnerStore } from '../src/core/owner-store';
import { sameResult } from '../src/core/same-result';
import {
  EMPTY_SELECTOR_DEPENDENCIES,
  normalizeSelectorDependencies,
} from '../src/core/selector-dependencies';
import { createEditorSelectorStore } from '../src/core/selector-store';
import {
  assertBuiltUniqueMaps,
  assertRootDirectory,
  canPromoteInheritedSnapshotIndex,
  mapSnapshotIndexThroughChange,
  promoteInheritedSnapshotIndex,
  snapshotIndexOf,
} from '../src/core/snapshot-index';
import { readCoreWork } from '../src/core/work';
import { history } from '../src/history/history-plugin';
import {
  createEditor,
  defineCommand,
  defineEditorSchema,
  type Descendant,
  type Element,
  type NodeKey,
  type Path,
  property,
  schema,
  target,
} from '../src/index';
import { getDefined } from '../src/internal/get-defined';
import {
  allocateNodeKey,
  createSpecNodeKeyOverlay,
  getNodeKeyForNode,
  promoteSpecNodeKeyOverlay,
  setNodeKey,
  withSpecNodeKeyOverlay,
} from '../src/utils/node-keys';
import { assertCalibration, assertReached } from './oracle-assertions';

const cliArgs = process.argv.slice(2);
const isLight = cliArgs.includes('--light');
const caseArg = cliArgs.find((arg) => arg.startsWith('--case='));
const selectedCase = caseArg ? caseArg.slice('--case='.length) : null;
const seedArg = cliArgs.find((arg) => arg.startsWith('--seed='));
const baseSeed = seedArg ? Number(seedArg.slice('--seed='.length)) : 20_261_215;

if (!Number.isInteger(baseSeed)) {
  throw new Error(`Invalid --seed value: ${seedArg}`);
}

const p = (text: string, extra: Record<string, unknown> = {}) =>
  ({
    children: [{ text }],
    type: 'paragraph',
    ...extra,
  }) as Element;

const EMPTY_CONTENT_ROOT_SLOTS = {
  byType: new Map<string, readonly string[]>(),
  signature: '',
};

const createPrng = (seed: number) => {
  let state = seed >>> 0 || 1;

  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;

    return (state >>> 0) / 4_294_967_296;
  };
};

type WalkedEntry = Readonly<{
  key: NodeKey | null;
  node: Descendant;
  path: Path;
}>;

const walkTree = (
  editor: ReturnType<typeof createEditor>,
  nodes: readonly Descendant[],
  prefix: Path = [],
  out: WalkedEntry[] = []
): WalkedEntry[] => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const path = [...prefix, i] as Path;

    out.push({
      key: getNodeKeyForNode(node, editor, 'stored'),
      node,
      path,
    });
    if ('children' in node && Array.isArray(node.children)) {
      walkTree(editor, node.children as readonly Descendant[], path, out);
    }
  }

  return out;
};

const assertPromoteDeliveredRebounds = (
  expected: ReadonlySet<NodeKey>,
  delivered: ReadonlySet<NodeKey>
) => {
  for (const key of expected) {
    if (!delivered.has(key)) {
      throw new Error(
        `LAW[READS-PROMOTE-001]: promoteInheritedSnapshotIndex dropped rebound key ${key}.`
      );
    }
  }
};

const assertRekeyAtomicOnThrow = (
  pathBefore: Path | null,
  pathAfter: Path | null,
  keyBefore: NodeKey | null,
  keyAfter: NodeKey | null
) => {
  if (
    JSON.stringify(pathBefore) !== JSON.stringify(pathAfter) ||
    keyBefore !== keyAfter
  ) {
    throw new Error(
      `LAW[READS-REKEY-001]: failed rekey mutated builder state (before=${keyBefore}@${JSON.stringify(pathBefore)}, after=${keyAfter}@${JSON.stringify(pathAfter)}).`
    );
  }
};

const assertOracleBijection = (
  label: string,
  rootEntries: ReadonlyArray<
    Readonly<{
      entries: ReadonlyArray<readonly [NodeKey, Path]>;
      keyAt: (path: Path) => NodeKey | null;
      pathOf: (key: NodeKey) => Path | null;
      root: string;
      walked: readonly WalkedEntry[];
    }>
  >
) => {
  const seenKeysAcrossRoots = new Map<NodeKey, string>();

  for (const { entries, keyAt, pathOf, root, walked } of rootEntries) {
    if (entries.length !== walked.length) {
      throw new Error(
        `LAW[READS-ORACLE-001]: ${label} root ${root} entry count ${entries.length} !== walked ${walked.length}.`
      );
    }

    const seenInRoot = new Set<NodeKey>();

    for (const { key: nodeMapKey, path } of walked) {
      const idxKey = keyAt(path);

      if (!idxKey) {
        throw new Error(
          `LAW[READS-ORACLE-001]: ${label} root ${root} missing keyAt([${path}]).`
        );
      }
      if (nodeMapKey !== idxKey) {
        throw new Error(
          `LAW[READS-ORACLE-001]: ${label} root ${root} node key ${nodeMapKey} !== index keyAt([${path}]) ${idxKey}.`
        );
      }
      if (seenInRoot.has(idxKey)) {
        throw new Error(
          `LAW[READS-ORACLE-001]: ${label} root ${root} duplicate key ${idxKey} at [${path}].`
        );
      }
      seenInRoot.add(idxKey);

      const priorRoot = seenKeysAcrossRoots.get(idxKey);

      if (priorRoot !== undefined) {
        throw new Error(
          `LAW[READS-ORACLE-001]: ${label} key ${idxKey} duplicated across roots ${priorRoot} and ${root}.`
        );
      }
      seenKeysAcrossRoots.set(idxKey, root);

      const resolvedPath = pathOf(idxKey);

      if (JSON.stringify(resolvedPath) !== JSON.stringify(path)) {
        throw new Error(
          `LAW[READS-ORACLE-001]: ${label} root ${root} pathOf(${idxKey})=${JSON.stringify(resolvedPath)} !== [${path}].`
        );
      }
    }
  }
};

type CaseDef = Readonly<{
  id: string;
  light: boolean;
  run: () => void;
}>;

const cases: readonly CaseDef[] = [
  {
    id: 'promote-inherited-rebound-keys',
    light: true,
    run: () => {
      const editor = createEditor({
        initialValue: [p('alpha'), p('beta')],
      });
      const owner = getEditorRuntimeOwner(editor);
      const beforeNodes = editor.read.children();
      const beforeDoc = DocumentIndex.fromValue(beforeNodes);
      const beforeIndex = snapshotIndexOf(owner, beforeDoc, 'stored');
      const alphaKey = getDefined(beforeIndex.keyAt([0]));
      const betaKey = getDefined(beforeIndex.keyAt([1]));

      assert.ok(alphaKey && betaKey);

      // Edit block [1] while providing a runtimeCandidate at unchanged block [0]
      // carrying a fresh unused key: mapSnapshotIndexThroughChange rekeys [0]
      // (recording meta.reboundKeys without needing needsPublishRemap or a
      // conflicting boundNodes entry), so promoteInheritedSnapshotIndex MUST
      // still deliver alphaKey and freshKey to onKeyRebind.
      const freshKey = allocateNodeKey(owner);
      const afterNodes = [p('alpha'), p('beta-edited')];
      const afterDoc = DocumentIndex.fromValue(afterNodes);
      const candidateNode = afterDoc.node([0]);
      setNodeKey(candidateNode, owner, freshKey, 'stored', true);
      const change = RootChange.betweenWhole(beforeDoc, afterDoc);

      const specRebounds = new Set<NodeKey>();
      const inherited = mapSnapshotIndexThroughChange(
        beforeDoc,
        afterDoc,
        change,
        beforeIndex,
        owner,
        new Set(),
        [{ node: candidateNode, path: [0] }],
        'inherited',
        'stored',
        undefined,
        false,
        (prev, next) => {
          if (prev) specRebounds.add(prev);
          specRebounds.add(next);
        }
      );

      assert.equal(
        canPromoteInheritedSnapshotIndex(inherited, afterDoc, 'stored'),
        true,
        'LAW[READS-PROMOTE-001]: speculative index must be promotable'
      );
      assertReached(
        'spec-recorded-rebound-keys',
        specRebounds.has(alphaKey) && specRebounds.has(freshKey),
        `expected rebind [${alphaKey}, ${freshKey}], got [${[...specRebounds]}]`
      );

      const deliveredOnPromote = new Set<NodeKey>();
      const promoted = promoteInheritedSnapshotIndex(
        owner,
        inherited,
        afterDoc,
        'stored',
        (prev, next) => {
          if (prev) deliveredOnPromote.add(prev);
          deliveredOnPromote.add(next);
        }
      );

      assert.equal(promoted, inherited);
      assertPromoteDeliveredRebounds(specRebounds, deliveredOnPromote);

      // Verify real transaction-runner -> transaction-step order where
      // promoteSpecNodeKeyOverlay runs BEFORE promoteInheritedSnapshotIndex.
      const overlay = createSpecNodeKeyOverlay();
      const overlayRebounds = new Set<NodeKey>();
      const overlayInherited = withSpecNodeKeyOverlay(owner, overlay, () => {
        const mapped = mapSnapshotIndexThroughChange(
          beforeDoc,
          afterDoc,
          change,
          beforeIndex,
          owner,
          new Set(),
          [{ node: candidateNode, path: [0] }],
          'inherited',
          'stored',
          undefined,
          false,
          (prev, next) => {
            if (prev) overlayRebounds.add(prev);
            overlayRebounds.add(next);
          }
        );

        return mapped;
      });
      promoteSpecNodeKeyOverlay(owner, overlay);
      const deliveredAfterOverlayPromote = new Set<NodeKey>();
      promoteInheritedSnapshotIndex(
        owner,
        overlayInherited,
        afterDoc,
        'stored',
        (prev, next) => {
          if (prev) deliveredAfterOverlayPromote.add(prev);
          deliveredAfterOverlayPromote.add(next);
        }
      );
      assertPromoteDeliveredRebounds(
        overlayRebounds,
        deliveredAfterOverlayPromote
      );

      // End-to-end prepared spec adoption: colliding pre-bound insert must keep
      // the existing live node's key, preserve the distinct key observed inside
      // read.transaction, and report no live-node rebinds.
      const e2eEditor = createEditor({
        initialValue: [p('first'), p('second')],
      });
      const e2eOwner = getEditorRuntimeOwner(e2eEditor);
      const secondKey = getDefined(e2eEditor.read.key([1]));
      const injected = p('injected');
      setNodeKey(injected, e2eOwner, secondKey, 'stored', true);

      let specInsertedKey: NodeKey | null = null;
      const spec = e2eEditor.read.transaction((tx) => {
        tx.nodes.insert(injected, { at: [0] });
        specInsertedKey = tx.key([0]);
      });
      const applySpecCmd = defineCommand('reads-invariants-apply-spec', {
        build: () => spec,
      });

      let lastCommit: ReturnType<typeof e2eEditor.read.lastCommit> = null;
      const off = e2eEditor.subscribeCommit((commit) => {
        lastCommit = commit;
      });
      e2eEditor.update.command(applySpecCmd);
      off();

      assert.ok(lastCommit, 'expected commit on prepared spec adoption');
      const insertedKey = getDefined(e2eEditor.read.key([0]));
      assert.equal(
        e2eEditor.read.key([2]),
        secondKey,
        'LAW[READS-PROMOTE-001]: existing live node must keep its key after colliding spec insert'
      );
      assert.notEqual(
        insertedKey,
        secondKey,
        'LAW[READS-PROMOTE-001]: inserted colliding node must receive a distinct key on spec adoption'
      );
      assert.equal(
        insertedKey,
        specInsertedKey,
        'LAW[READS-PROMOTE-001]: accepted spec must preserve the key observed inside read.transaction'
      );
      assert.equal(
        getCommitReboundNodeKeys(lastCommit),
        null,
        'LAW[READS-PROMOTE-001]: freshly cloned spec insert has no live-node rebinds'
      );
      assertReached('e2e-spec-collision-isolated', true);
    },
  },
  {
    id: 'mapped-variant-isolation',
    light: true,
    run: () => {
      const editor = createEditor({
        initialValue: [p('one'), p('two')],
      });
      const owner = getEditorRuntimeOwner(editor);
      const beforeDoc = DocumentIndex.fromValue(editor.read.children());
      const beforeIndex = snapshotIndexOf(owner, beforeDoc, 'stored');
      const replacement = p('one-edited');
      const afterDoc = DocumentIndex.fromValue([
        replacement,
        editor.read.children()[1],
      ]);
      const change = RootChange.betweenWhole(beforeDoc, afterDoc);

      const inheritedStored = mapSnapshotIndexThroughChange(
        beforeDoc,
        afterDoc,
        change,
        beforeIndex,
        owner,
        new Set(),
        undefined,
        'inherited',
        'stored'
      );
      const publishStored = mapSnapshotIndexThroughChange(
        beforeDoc,
        afterDoc,
        change,
        beforeIndex,
        owner,
        new Set(),
        undefined,
        'publish',
        'stored'
      );
      const publishProposed = mapSnapshotIndexThroughChange(
        beforeDoc,
        afterDoc,
        change,
        beforeIndex,
        owner,
        new Set(),
        undefined,
        'publish',
        'proposed'
      );

      const transitionsBefore = readCoreWork().identityTransitions;
      const hitInherited = mapSnapshotIndexThroughChange(
        beforeDoc,
        afterDoc,
        change,
        beforeIndex,
        owner,
        new Set(),
        undefined,
        'inherited',
        'stored'
      );
      const hitPublishStored = mapSnapshotIndexThroughChange(
        beforeDoc,
        afterDoc,
        change,
        beforeIndex,
        owner,
        new Set(),
        undefined,
        'publish',
        'stored'
      );
      const hitPublishProposed = mapSnapshotIndexThroughChange(
        beforeDoc,
        afterDoc,
        change,
        beforeIndex,
        owner,
        new Set(),
        undefined,
        'publish',
        'proposed'
      );
      const transitionsAfter = readCoreWork().identityTransitions;

      assert.equal(
        transitionsAfter - transitionsBefore,
        0,
        'LAW[READS-MAPPED-001]: MAPPED must not thrash across (binding, lane) variants'
      );
      assert.equal(hitInherited, inheritedStored);
      assert.equal(hitPublishStored, publishStored);
      assert.equal(hitPublishProposed, publishProposed);

      // Verify MAPPED replays reboundKeys on cache hit.
      const rebindEditor = createEditor({
        initialValue: [p('r-a'), p('r-b')],
      });
      const rebindOwner = getEditorRuntimeOwner(rebindEditor);
      const rebindBeforeDoc = DocumentIndex.fromValue(
        rebindEditor.read.children()
      );
      const rebindBeforeIndex = snapshotIndexOf(
        rebindOwner,
        rebindBeforeDoc,
        'stored'
      );
      const rebindReplacement = p('r-a-edited');
      const rebindAfterDoc = DocumentIndex.fromValue([
        rebindReplacement,
        rebindEditor.read.children()[1],
      ]);
      const rebindAfterNode = rebindAfterDoc.node([0]);
      const staleKey = allocateNodeKey(rebindOwner);
      setNodeKey(rebindAfterNode, rebindOwner, staleKey, 'stored', true);
      const rebindChange = RootChange.betweenWhole(
        rebindBeforeDoc,
        rebindAfterDoc
      );
      const missRebounds = new Set<NodeKey>();
      mapSnapshotIndexThroughChange(
        rebindBeforeDoc,
        rebindAfterDoc,
        rebindChange,
        rebindBeforeIndex,
        rebindOwner,
        new Set(),
        undefined,
        'publish',
        'stored',
        undefined,
        false,
        (prev, next) => {
          if (prev) missRebounds.add(prev);
          missRebounds.add(next);
        }
      );
      const hitRebounds = new Set<NodeKey>();
      mapSnapshotIndexThroughChange(
        rebindBeforeDoc,
        rebindAfterDoc,
        rebindChange,
        rebindBeforeIndex,
        rebindOwner,
        new Set(),
        undefined,
        'publish',
        'stored',
        undefined,
        false,
        (prev, next) => {
          if (prev) hitRebounds.add(prev);
          hitRebounds.add(next);
        }
      );
      assert.equal(
        missRebounds.size > 0,
        true,
        'LAW[READS-MAPPED-001]: expected rebound keys on conflicting publish'
      );
      for (const k of missRebounds) {
        assert.equal(
          hitRebounds.has(k),
          true,
          `LAW[READS-MAPPED-001]: MAPPED hit dropped rebound key ${k}`
        );
      }

      // Verify SpecNodeKeyOverlay runs never poison MAPPED for subsequent live publish.
      const ovEditor = createEditor({ initialValue: [p('ov-a'), p('ov-b')] });
      const ovOwner = getEditorRuntimeOwner(ovEditor);
      const ovBeforeDoc = DocumentIndex.fromValue(ovEditor.read.children());
      const ovBeforeIndex = snapshotIndexOf(ovOwner, ovBeforeDoc, 'stored');
      const ovAfterDoc = DocumentIndex.fromValue([
        p('ov-a-next'),
        ovEditor.read.children()[1],
      ]);
      const ovChange = RootChange.betweenWhole(ovBeforeDoc, ovAfterDoc);
      const discardedOverlay = createSpecNodeKeyOverlay();

      withSpecNodeKeyOverlay(ovOwner, discardedOverlay, () =>
        mapSnapshotIndexThroughChange(
          ovBeforeDoc,
          ovAfterDoc,
          ovChange,
          ovBeforeIndex,
          ovOwner,
          new Set(),
          undefined,
          'publish',
          'stored'
        )
      );
      assert.equal(
        getNodeKeyForNode(ovAfterDoc.node([0]), ovOwner, 'stored'),
        null,
        'LAW[READS-MAPPED-001]: discarded spec overlay must not leak live node keys'
      );
      const liveAfterOverlay = mapSnapshotIndexThroughChange(
        ovBeforeDoc,
        ovAfterDoc,
        ovChange,
        ovBeforeIndex,
        ovOwner,
        new Set(),
        undefined,
        'publish',
        'stored'
      );
      assert.equal(
        getNodeKeyForNode(ovAfterDoc.node([0]), ovOwner, 'stored'),
        liveAfterOverlay.keyAt([0]),
        'LAW[READS-MAPPED-001]: live publish after discarded overlay must bind EDITOR_NODE_KEYS'
      );

      // Verify setNodeKey writes stay confined to SpecNodeKeyOverlay across all 4 lanes.
      const lanes = ['stored', 'accepted', 'proposed', 'document'] as const;
      const laneOverlay = createSpecNodeKeyOverlay();
      const probeNodes = lanes.map((lane) => ({
        lane,
        node: p(`lane-${lane}`),
      }));

      withSpecNodeKeyOverlay(ovOwner, laneOverlay, () => {
        for (const { lane, node } of probeNodes) {
          const tempKey = allocateNodeKey(ovOwner);
          setNodeKey(node, ovOwner, tempKey, lane, false);
          assert.equal(getNodeKeyForNode(node, ovOwner, lane), tempKey);
        }
      });
      for (const { lane, node } of probeNodes) {
        assert.equal(
          getNodeKeyForNode(node, ovOwner, lane),
          null,
          `LAW[READS-MAPPED-001]: discarded spec overlay must not leak ${lane} lane key`
        );
      }
      assertReached('mapped-variant-cache-hits', true);
    },
  },
  {
    id: 'topology-builder-bulk-unwind',
    light: true,
    run: () => {
      // Bulk mode: parent admitted with live key, child throws on duplicate ancestor key.
      const bulkBuilder = new TopologyBuilder(
        null,
        [],
        EMPTY_CONTENT_ROOT_SLOTS,
        true
      );
      const dupKey = 'r0:n10' as NodeKey;
      const parentNode = p('bad');
      let threwDuplicate = false;

      try {
        bulkBuilder.admit(parentNode, [0], () => dupKey);
      } catch {
        threwDuplicate = true;
      }
      assert.equal(
        threwDuplicate,
        true,
        'LAW[READS-BULK-UNWIND-001]: duplicate ancestor/child key must throw'
      );

      // Re-admitting the same key after caught unwind must succeed cleanly.
      const goodNode = p('good');
      const goodKeys = ['r0:n10', 'r0:n11'] as NodeKey[];
      let ki = 0;
      bulkBuilder.top = bulkBuilder.admitList([goodNode], ROOT_LIST, [], () => {
        const next = goodKeys[ki];
        ki += 1;
        return next;
      });
      const bulkTopology = bulkBuilder.finish();

      assert.equal(
        topologyRetained(bulkTopology).cells,
        2,
        'LAW[READS-BULK-UNWIND-001]: unwound bulk cells must be compacted out of finish()'
      );
      assert.deepEqual(topologyPathOf(bulkTopology, 'r0:n10' as NodeKey), [0]);
      assert.deepEqual(
        topologyPathOf(bulkTopology, 'r0:n11' as NodeKey),
        [0, 0]
      );

      // Bulk pre-try / setKey throw ('bad-key') must compact cells cleanly with 0 undefined holes.
      const bulkBadKeyBuilder = new TopologyBuilder(
        null,
        [],
        EMPTY_CONTENT_ROOT_SLOTS,
        true
      );
      assert.throws(() => {
        bulkBadKeyBuilder.admit(p('bad-key'), [0], () => 'bad-key' as NodeKey);
      });
      let okOrd = 300;
      bulkBadKeyBuilder.top = bulkBadKeyBuilder.admitList(
        [p('ok-after-bad')],
        ROOT_LIST,
        [],
        () => {
          const k = `r0:n${okOrd}` as NodeKey;
          okOrd += 1;
          return k;
        }
      );
      const bulkAfterBadKey = bulkBadKeyBuilder.finish();
      assert.equal(
        topologyRetained(bulkAfterBadKey).cells,
        2,
        'LAW[READS-BULK-UNWIND-001]: pre-try bulk throw must not embed undefined cells'
      );
      assert.deepEqual(
        topologyPathOf(bulkAfterBadKey, 'r0:n300' as NodeKey),
        [0]
      );

      // Multi-leaf (>32 siblings) packLeaves unwind must drop earlier completed leaf pages and holders.
      const multiLeafNodes = Array.from({ length: 40 }, (_, i) =>
        p(`leaf-${i}`, { slug: `u-leaf-${i}` })
      );
      const bulkMultiLeaf = new TopologyBuilder(
        null,
        ['slug'],
        EMPTY_CONTENT_ROOT_SLOTS,
        true
      );
      let multiLeafThrew = false;
      try {
        let mlOrd = 400;
        bulkMultiLeaf.admitList(multiLeafNodes, ROOT_LIST, [], (node) => {
          if ('text' in node && node.text === 'leaf-35') {
            throw new Error('multi-leaf-throw');
          }
          const k = `r0:n${mlOrd}` as NodeKey;
          mlOrd += 1;
          return k;
        });
      } catch {
        multiLeafThrew = true;
      }
      assert.equal(multiLeafThrew, true);
      let mlRecOrd = 400;
      bulkMultiLeaf.top = bulkMultiLeaf.admitList(
        [p('ml-ok', { slug: 'u-ml-ok' })],
        ROOT_LIST,
        [],
        () => {
          const k = `r0:n${mlRecOrd}` as NodeKey;
          mlRecOrd += 1;
          return k;
        }
      );
      const bulkMultiLeafDone = bulkMultiLeaf.finish();
      assert.equal(
        topologyRetained(bulkMultiLeafDone).cells,
        2,
        'LAW[READS-BULK-UNWIND-001]: multi-leaf unwind must drop earlier completed leaves'
      );
      assert.equal(
        topologyHolding(bulkMultiLeafDone, 'slug', 'u-leaf-0'),
        undefined,
        'LAW[READS-BULK-UNWIND-001]: multi-leaf unwind must unhold earlier leaf unique values'
      );

      // Bulk mode multi-child partial unwind: [c0, c1] where c0 commits and c1 throws
      // must unwind c0's keys, cells, pages, and unique holders completely.
      const bulkPartialBuilder = new TopologyBuilder(
        null,
        ['slug'],
        EMPTY_CONTENT_ROOT_SLOTS,
        true
      );
      const c0 = p('c0', { slug: 'u-c0' });
      const c1 = p('c1', { slug: 'u-c1' });
      let partialThrew = false;

      try {
        let ord = 20;
        bulkPartialBuilder.admitList([c0, c1], ROOT_LIST, [], (node) => {
          if ('text' in node && node.text === 'c1') {
            throw new Error('injected-second-sibling-throw');
          }
          const k = `r0:n${ord}` as NodeKey;
          ord += 1;
          return k;
        });
      } catch {
        partialThrew = true;
      }
      assert.equal(partialThrew, true);

      // Re-admitting c0's exact key ('r0:n20') must succeed cleanly and finish() must
      // produce a valid hole-free topology with zero leaked holders from c0.
      let recOrd = 20;
      bulkPartialBuilder.top = bulkPartialBuilder.admitList(
        [p('recovered', { slug: 'u-rec' })],
        ROOT_LIST,
        [],
        () => {
          const k = `r0:n${recOrd}` as NodeKey;
          recOrd += 1;
          return k;
        }
      );
      const bulkRecovered = bulkPartialBuilder.finish();
      assert.equal(
        topologyRetained(bulkRecovered).cells,
        2,
        'LAW[READS-BULK-UNWIND-001]: bulk partial unwind must leave zero orphan cells'
      );
      assert.deepEqual(topologyPathOf(bulkRecovered, 'r0:n20' as NodeKey), [0]);
      assert.equal(
        topologyHolding(bulkRecovered, 'slug', 'u-c0'),
        undefined,
        'LAW[READS-BULK-UNWIND-001]: bulk partial unwind must unhold aborted sibling unique values'
      );

      // Incremental mode multi-child partial unwind: [c0, c1] throwing on c1 must
      // leave base topology keys, cells, pages, and unique holders intact.
      const incBase = admitRoot(
        [p('base', { slug: 'u-base' })],
        (_node, path) => (path.length === 1 ? 'r0:n0' : 'r0:n1') as NodeKey,
        ['slug'],
        EMPTY_CONTENT_ROOT_SLOTS
      );
      const incBuilder = new TopologyBuilder(incBase);
      let incThrew = false;
      try {
        let incOrd = 90;
        incBuilder.admitList([c0, c1], ROOT_LIST, [], (node) => {
          if ('text' in node && node.text === 'c1') {
            throw new Error('inc-second-sibling-throw');
          }
          const k = `r0:n${incOrd}` as NodeKey;
          incOrd += 1;
          return k;
        });
      } catch {
        incThrew = true;
      }
      assert.equal(incThrew, true);
      const incTopology = incBuilder.finish();
      assert.equal(
        topologyRetained(incTopology).cells,
        2,
        'LAW[READS-BULK-UNWIND-001]: incremental partial unwind must leak zero cells'
      );
      assert.equal(
        topologyPathOf(incTopology, 'r0:n90' as NodeKey),
        null,
        'LAW[READS-BULK-UNWIND-001]: incremental unwound sibling key must not leak'
      );
      assert.equal(
        topologyHolding(incTopology, 'slug', 'u-c0'),
        undefined,
        'LAW[READS-BULK-UNWIND-001]: incremental partial unwind must unhold aborted sibling unique values'
      );
      assert.deepEqual(topologyPathOf(incTopology, 'r0:n0' as NodeKey), [0]);
      assertReached('bulk-and-incremental-unwind', true);
    },
  },
  {
    id: 'topology-builder-atomic-rekey',
    light: true,
    run: () => {
      let nextOrd = 0;
      const base = admitRoot(
        [p('a'), p('b')],
        () => {
          const k = `r0:n${nextOrd}` as NodeKey;
          nextOrd += 1;
          return k;
        },
        [],
        EMPTY_CONTENT_ROOT_SLOTS
      );
      const cell0 = getDefined(new TopologyBuilder(base).cellAt([0]));
      const key0 = getDefined(topologyKeyAt(base, [0]));
      const key1 = getDefined(topologyKeyAt(base, [1]));

      // 1. Duplicate target key must throw WITHOUT corrupting cell0 or key0.
      const dupBuilder = new TopologyBuilder(base);
      const pathBefore = topologyPathOf(base, key0);
      assert.throws(() => {
        dupBuilder.rekey(cell0, key1);
      });
      const afterDup = dupBuilder.finish();
      assertRekeyAtomicOnThrow(
        pathBefore,
        topologyPathOf(afterDup, key0),
        key0,
        topologyKeyAt(afterDup, [0])
      );
      assert.deepEqual(topologyPathOf(afterDup, key1), [1]);

      // 2. Invalid key formats (including negative 'p-1') must throw WITHOUT corrupting cell0.
      const invalidBuilder = new TopologyBuilder(base);
      assert.throws(() => {
        invalidBuilder.rekey(cell0, 'bad-key' as NodeKey);
      });
      assert.throws(() => {
        invalidBuilder.rekey(cell0, 'p-1' as NodeKey);
      });
      assert.equal(
        topologyPathOf(base, 'p-1' as NodeKey),
        null,
        'LAW[READS-REKEY-001]: negative p-1 must never alias live slot 0'
      );
      const afterInvalid = invalidBuilder.finish();
      assertRekeyAtomicOnThrow(
        pathBefore,
        topologyPathOf(afterInvalid, key0),
        key0,
        topologyKeyAt(afterInvalid, [0])
      );

      // 3. Different-scope live key sharing numeric ordinal 0 must NOT delete itself.
      const sameOrdBuilder = new TopologyBuilder(base);
      const sameOrdKey = 'r99:n0' as NodeKey;
      sameOrdBuilder.rekey(cell0, sameOrdKey);
      const afterSameOrd = sameOrdBuilder.finish();
      assert.deepEqual(
        topologyPathOf(afterSameOrd, sameOrdKey),
        [0],
        'LAW[READS-REKEY-001]: cross-scope same-ordinal rekey must remain addressable'
      );
      assert.equal(topologyPathOf(afterSameOrd, key0), null);

      // 4. Spare key rekey (p... and d...) releases live key and resolves spare key.
      const spareBuilder = new TopologyBuilder(base);
      const spareKey = 'd7' as NodeKey;
      spareBuilder.rekey(cell0, spareKey);
      const afterSpare = spareBuilder.finish();
      assert.deepEqual(topologyPathOf(afterSpare, spareKey), [0]);
      assert.equal(topologyPathOf(afterSpare, key0), null);
      assertReached('atomic-rekey-all-arms', true);
    },
  },
  {
    id: 'identity-reentrancy-and-keyof-arity',
    light: true,
    run: () => {
      // Interleave two createTopologyKeyReader cursors across wide topologies (>32 blocks).
      const wideA = Array.from({ length: 48 }, (_, i) => p(`a-${i}`));
      const wideB = Array.from({ length: 48 }, (_, i) => p(`b-${i}`));
      let ka = 0;
      let kb = 1000;
      const topA = admitRoot(
        wideA,
        () => {
          const k = `r1:n${ka}` as NodeKey;
          ka += 1;
          return k;
        },
        [],
        EMPTY_CONTENT_ROOT_SLOTS
      );
      const topB = admitRoot(
        wideB,
        () => {
          const k = `r2:n${kb}` as NodeKey;
          kb += 1;
          return k;
        },
        [],
        EMPTY_CONTENT_ROOT_SLOTS
      );
      const readerA = createTopologyKeyReader(topA);
      const readerB = createTopologyKeyReader(topB);

      for (let i = 0; i < 48; i += 1) {
        const keyA = readerA([i, 0]);
        const keyB = readerB([47 - i, 0]);
        assert.equal(keyA, topologyKeyAt(topA, [i, 0]));
        assert.equal(keyB, topologyKeyAt(topB, [47 - i, 0]));
      }

      // Rest-arg keyOf (...rest) must receive full per-node paths (not parent path).
      const seenPaths: Path[] = [];
      let kc = 0;
      const restKeyOf = (...rest: [Descendant, Path]): NodeKey => {
        seenPaths.push([...rest[1]]);
        const k = `p${kc}` as NodeKey;
        kc += 1;
        return k;
      };
      const restTop = admitRoot(
        [p('x'), p('y')],
        restKeyOf,
        [],
        EMPTY_CONTENT_ROOT_SLOTS
      );
      assert.deepEqual(seenPaths, [[0], [0, 0], [1], [1, 0]]);
      assert.equal(topologyEntries(restTop).length, 4);
      assertReached('reentrant-readers-and-rest-arity', true);
    },
  },
  {
    id: 'multi-root-key-uniqueness-oracle',
    light: true,
    run: () => {
      const blocks = schema.content.types(['paragraph'], {
        default: { type: 'paragraph' },
        min: 1,
      });
      let genId = 0;
      const idSchema = defineEditorSchema('reads-invariants-unique-id', {
        elements: {
          paragraph: schema.element.textBlock(),
        },
        id: 'reads-invariants-unique-id',
        properties: [
          schema.elementProperty(
            'slug',
            property.string({ generate: () => `gen-${(genId += 1)}` }),
            {
              role: 'metadata',
              target: target.group('element'),
              typeChange: 'preserve-if-allowed',
              unique: true,
            }
          ),
        ],
        root: blocks,
        roots: {
          aside: blocks,
          notes: blocks,
        },
        unknown: 'reject',
        version: 1,
      });
      const editor = createEditor({
        initialValue: {
          children: [
            p('m0', { slug: 'slug-m0' }),
            p('m1', { slug: 'slug-m1' }),
            p('m2', { slug: 'slug-m2' }),
          ],
          roots: {
            aside: [p('a0', { slug: 'slug-a0' })],
            notes: [p('n0', { slug: 'slug-n0' }), p('n1', { slug: 'slug-n1' })],
          },
        },
        plugins: [idSchema, history()],
      });
      const owner = getEditorRuntimeOwner(editor);
      const rand = createPrng(baseSeed);
      const steps = isLight ? 35 : 140;
      const rootNames = ['main', 'notes', 'aside'] as const;
      let idSeq = 100;

      const checkAllRoots = (stepLabel: string) => {
        const value = editor.read.value();
        const namedRoots: Array<readonly [string, readonly Descendant[]]> = [];
        const rootChecks = rootNames.map((root) => {
          const children =
            root === 'main'
              ? value.children
              : ((value.roots?.[root] ?? []) as readonly Descendant[]);

          if (root !== 'main') namedRoots.push([root, children]);
          const index = snapshotIndexOf(owner, children, 'stored');
          assertBuiltUniqueMaps(owner, root, children, index);

          return {
            entries: index.entries(),
            keyAt: (path: Path) => index.keyAt(path),
            pathOf: (key: NodeKey) => index.pathOf(key),
            root,
            walked: walkTree(owner, children),
          };
        });

        assertOracleBijection(stepLabel, rootChecks);
        assertRootDirectory(
          owner,
          namedRoots,
          getOwnerStore(owner).rootDirectory
        );
      };

      checkAllRoots('initial');

      for (let step = 0; step < steps; step += 1) {
        const op = Math.floor(rand() * 7);
        const root = rootNames[Math.floor(rand() * rootNames.length)];
        const currentValue = editor.read.value();
        const list =
          root === 'main'
            ? currentValue.children
            : ((currentValue.roots?.[root] ?? []) as readonly Descendant[]);

        if (op === 0) {
          // Insert new block with unique slug into chosen root.
          const at = Math.floor(rand() * (list.length + 1));
          const slugId = `slug-${idSeq}`;
          idSeq += 1;
          const block = p(`ins-${step}`, { slug: slugId });
          editor.update((tx) => {
            tx.nodes.insert(block, {
              at: [at],
              ...(root === 'main' ? {} : { root }),
            });
          });
        } else if (op === 1 && list.length > 1) {
          // Remove block from chosen root.
          const at = Math.floor(rand() * list.length);
          editor.update((tx) => {
            tx.nodes.remove({
              at: [at],
              ...(root === 'main' ? {} : { root }),
            });
          });
        } else if (op === 2 && list.length > 1) {
          // Move block within chosen root.
          const from = Math.floor(rand() * list.length);
          const to = Math.floor(rand() * list.length);
          if (from !== to) {
            editor.update((tx) => {
              tx.nodes.move({
                at: [from],
                to: [to],
                ...(root === 'main' ? {} : { root }),
              });
            });
          }
        } else if (op === 3) {
          // Update text inside a block (path-stable path).
          const at = Math.floor(rand() * list.length);
          editor.update((tx) => {
            tx.text.insert(`+${step}`, {
              at: { offset: 0, path: [at, 0] },
              ...(root === 'main' ? {} : { root }),
            });
          });
        } else if (op === 4) {
          // Speculative transaction that either applies or is discarded.
          const specSlug = `slug-${idSeq}`;
          idSeq += 1;
          const spec = editor.read.transaction((tx) => {
            tx.nodes.insert(p(`spec-${step}`, { slug: specSlug }), {
              at: [0],
              ...(root === 'main' ? {} : { root }),
            });
          });
          if (rand() > 0.5) {
            const cmd = defineCommand(`reads-inv-spec-${step}`, {
              build: () => spec,
            });
            editor.update.command(cmd);
          }
        } else if (op === 5) {
          // Cross-root clone with colliding pre-bound key from another root.
          const otherRoot = root === 'main' ? 'notes' : 'main';
          const otherList =
            otherRoot === 'main'
              ? currentValue.children
              : ((currentValue.roots?.[otherRoot] ??
                  []) as readonly Descendant[]);
          const existingKey =
            otherList.length > 0
              ? getNodeKeyForNode(otherList[0], owner, 'stored')
              : null;
          const cloneSlug = `slug-${idSeq}`;
          idSeq += 1;
          const clone = p(`cross-${step}`, { slug: cloneSlug });
          if (existingKey) {
            setNodeKey(clone, owner, existingKey, 'stored', true);
          }
          editor.update((tx) => {
            tx.nodes.insert(clone, {
              at: [0],
              ...(root === 'main' ? {} : { root }),
            });
          });
        } else {
          // Undo / redo cycle.
          if (rand() > 0.4) {
            editor.api.history.undo();
          } else {
            editor.api.history.redo();
          }
        }

        checkAllRoots(`step-${step}-op-${op}-${root}`);
      }

      assertReached('multi-root-oracle-steps', steps >= 35);
    },
  },
  {
    id: 'selector-isolation-and-read-value-safety',
    light: true,
    run: () => {
      const editor = createEditor({
        initialValue: [p('alpha'), p('beta')],
      });
      const key0 = getDefined(editor.read.key([0]));
      const key1 = getDefined(editor.read.key([1]));

      // 1. EMPTY_SELECTOR_DEPENDENCIES (unattached useElementSelected) gets 0 wakes.
      const emptyStore = createEditorSelectorStore<boolean>(
        EMPTY_SELECTOR_DEPENDENCIES
      );
      let emptyNotifications = 0;
      const stopEmpty = emptyStore.subscribe(
        () => {
          emptyNotifications += 1;
        },
        EMPTY_SELECTOR_DEPENDENCIES,
        {
          hasExplicitEditor: true,
          resolve: () => editor,
        }
      );
      const readFalse = () => false;
      const eqBool = (a: boolean, b: boolean) => a === b;
      const v0 = emptyStore.read(
        editor,
        readFalse,
        eqBool,
        EMPTY_SELECTOR_DEPENDENCIES,
        'missing'
      );
      emptyStore.commit(
        editor,
        readFalse,
        eqBool,
        v0,
        emptyStore.getRevision(),
        EMPTY_SELECTOR_DEPENDENCIES
      );

      // 2. NodeKey-scoped selector wakes ONLY for its own nodeKey.
      const key0Deps = normalizeSelectorDependencies([
        { kind: 'node', nodeKey: key0 },
      ]);
      const key0Store = createEditorSelectorStore<string>(key0Deps);
      let key0Notifications = 0;
      const stopKey0 = key0Store.subscribe(
        () => {
          key0Notifications += 1;
        },
        key0Deps,
        {
          hasExplicitEditor: true,
          resolve: () => editor,
        }
      );
      const select0 = (ed: typeof editor) => {
        const first = ed.read.children()[0] as {
          children: Array<{ text: string }>;
        };

        return first.children[0].text;
      };
      const s0 = key0Store.read(
        editor,
        select0 as never,
        sameResult,
        key0Deps,
        'missing'
      );
      key0Store.commit(
        editor,
        select0 as never,
        sameResult,
        s0,
        key0Store.getRevision(),
        key0Deps
      );

      // Mutate block 1 only -> neither emptyStore nor key0Store should wake.
      editor.update((tx) => {
        tx.text.insert('!', { at: { offset: 0, path: [1, 0] } });
      });
      assert.equal(
        emptyNotifications,
        0,
        'LAW[READS-SELECTOR-001]: EMPTY_SELECTOR_DEPENDENCIES must never wake on edits'
      );
      assert.equal(
        key0Notifications,
        0,
        `LAW[READS-SELECTOR-001]: selector scoped to ${key0} must not wake on ${key1} edit`
      );

      // Mutate block 0 -> key0Store wakes, emptyStore still 0.
      editor.update((tx) => {
        tx.text.insert('?', { at: { offset: 0, path: [0, 0] } });
      });
      assert.equal(emptyNotifications, 0);
      assert.equal(key0Notifications, 1);

      stopEmpty();
      stopKey0();

      // 3. isolateReadValue isolates shallow-frozen containers wrapping Date/Map/Set.
      const sourceDate = new Date(1_700_000_000_000);
      const sourceMap = new Map([['k', 1]]);
      const sourceSet = new Set(['s']);
      const shallowFrozen = Object.freeze({
        date: sourceDate,
        map: sourceMap,
        set: sourceSet,
      });
      const isolated = isolateReadValue(shallowFrozen);
      isolated.date.setTime(0);
      isolated.map.set('k', 999);
      isolated.set.add('mutated');

      assert.equal(
        sourceDate.getTime(),
        1_700_000_000_000,
        'LAW[READS-SELECTOR-001]: isolateReadValue must clone Date inside shallow-frozen object'
      );
      assert.equal(sourceMap.get('k'), 1);
      assert.equal(sourceSet.has('mutated'), false);

      // 4. sameResult compares DOCUMENT_NODES by reference and plain structs by value.
      const docNode0 = editor.read.children()[0];
      const docClone = structuredClone(docNode0);
      assert.equal(sameResult(docNode0, docNode0), true);
      assert.equal(sameResult(docNode0, docClone), false);
      assert.equal(sameResult({ a: 1, b: [2, 3] }, { a: 1, b: [2, 3] }), true);
      assertReached('selector-and-read-value-safety', true);
    },
  },
  {
    id: 'calibration',
    light: true,
    run: () => {
      assertCalibration(
        'reads-promote-rebound-drop',
        'READS-PROMOTE-001',
        () => {
          assertPromoteDeliveredRebounds(
            new Set(['r0:n1' as NodeKey, 'r0:n2' as NodeKey]),
            new Set(['r0:n1' as NodeKey])
          );
        }
      );
      assertCalibration(
        'reads-rekey-mutation-on-throw',
        'READS-REKEY-001',
        () => {
          assertRekeyAtomicOnThrow(
            [0],
            null,
            'r0:n0' as NodeKey,
            'r0:n1' as NodeKey
          );
        }
      );
      assertCalibration('reads-cross-root-dup-key', 'READS-ORACLE-001', () => {
        const dup = 'r0:n5' as NodeKey;
        const dummy = p('x');
        assertOracleBijection('calibration', [
          {
            entries: [[dup, [0]]],
            keyAt: () => dup,
            pathOf: () => [0],
            root: 'main',
            walked: [{ key: dup, node: dummy, path: [0] }],
          },
          {
            entries: [[dup, [0]]],
            keyAt: () => dup,
            pathOf: () => [0],
            root: 'notes',
            walked: [{ key: dup, node: dummy, path: [0] }],
          },
        ]);
      });
    },
  },
];

const selected = cases.filter(
  (entry) =>
    (selectedCase ? entry.id === selectedCase : true) &&
    (!isLight || entry.light)
);

if (selected.length === 0) {
  throw new Error(
    `No reads-invariants cases matched${selectedCase ? ` --case=${selectedCase}` : ''}.`
  );
}

let passed = 0;

for (const entry of selected) {
  entry.run();
  passed += 1;
}

console.log(
  `reads-invariants: ${passed}/${selected.length} passed (${isLight ? 'light' : 'full'}, seed=${baseSeed})`
);
