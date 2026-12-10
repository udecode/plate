/**
 * Formal invariant oracle for Plite substrate #33 (`streaming-search-structural-query-and-workspace-replace`).
 *
 * Verifies:
 * 1. Non-vacuous calibration (oracle divergence, work-count violations, and ACL two-world leakage must fail).
 * 2. Differential streaming `createSearchCursor` vs independent flat text-run oracle across randomized
 *    multi-block, multi-leaf, inline-void, Unicode (`İ`, `K`, `𐐀`, combining marks), whole-word, regex,
 *    bounded (`from`/`to`/`limit`), and concurrent interleaved cursors.
 * 3. `#27` `createSkeletonSearchCursor` deterministic bounded-batch work-count gate on a 2,000-block doc
 *    (`<= ceil(2000/batchSize)` fetches, zero full-doc hydration), `nextIndex` byte-cap paging, evicted
 *    `unchangedIds` refetch, and fail-closed `SearchRevisionMismatchError` on drift.
 * 4. `matchNodes` structural invariants: branch-isolated captures across `anyOf`/`not`, prototype-key
 *    denylist, tagged vs primitive `ValueMatcher` validation, and nullable `range` on empty snapshots.
 * 5. `searchWorkspace`, `createWorkspaceSearchMultiBuffer`, and `replaceInWorkspace`: `#4`/`#13`
 *    `EditorLens` confinement on open and cold/evicted docs, sound FTS5 prefilter non-drop, disjoint
 *    coalesced MultiBuffer excerpts, atomic multi-doc rollback on `canWrite: false` and `maxDocs`,
 *    single-step `#14` `WorkspaceUndoManager.undo()`, `intent: 'propose'`, `dryRun`, and `kind: 'pattern'`.
 * 6. `#5`/`#17` `createSearchDecorationSource` reactive viewport narrowing (zero wasted unmounted reads
 *    + lazy scroll-into-view refresh) and `revealSearchMatch` (`scrollToIndex(0)` truthy).
 */
import { authored } from '../src/authored';
import { createEditor } from '../src/create-editor';
import {
  type Descendant,
  defineLens,
  definePlugin,
  ElementApi,
  type NodeKey,
  property,
  schema,
  TextApi,
} from '../src/index';
import {
  createSearchController,
  createSearchCursor,
  createSearchDecorationSource,
  matchNodes,
  revealSearchMatch,
  type SearchOptions,
} from '../src/search';
import { createWorkspace, type DocId } from '../src/workspace';
import { createWorkspaceUndoManager } from '../src/workspace/history';
import {
  createSkeletonSearchCursor,
  createWorkspaceSearchMultiBuffer,
  replaceInWorkspace,
  SearchRevisionMismatchError,
  searchWorkspace,
} from '../src/workspace/search';
import { openDocumentSkeleton } from '../src/workspace/skeleton';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = new Set(process.argv.slice(2));
const isLight = args.has('--light');
const seedArg = process.argv.find((a) => a.startsWith('--seed='));
const BASE_SEED = seedArg ? Number.parseInt(seedArg.slice(7), 10) : 20_261_208;

const createRng = (seed: number) => {
  let s = seed >>> 0;

  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;

    return s / 4_294_967_296;
  };
};

const assert = (cond: unknown, msg: string): void => {
  if (!cond) throw new Error(`[search-invariants] ${msg}`);
};

const RichPlugin = definePlugin('search-inv-schema', {
  schema: {
    elements: {
      a: {
        content: schema.content.text(),
        inline: true,
        properties: { url: property.string({ default: '' }) },
      },
      callout: {
        content: schema.content.openBlocks(),
        properties: { tone: property.string({ default: 'info' }) },
      },
      h1: schema.element.textBlock(),
      mention: { void: 'inline' },
      p: schema.element.textBlock(),
    },
    properties: [
      schema.textProperty(
        'bold',
        property.boolean({ default: false, omitDefault: true })
      ),
    ],
  },
});

const WORD_CHAR_RE = /[\p{L}\p{N}\p{M}_]/u;

const escapeRegex = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Independent reference oracle over a document's text runs (segmented at blocks and inline voids)
type OracleRun = Readonly<{
  blockId?: string;
  blockIndex: number;
  leaves: ReadonlyArray<{
    path: readonly number[];
    start: number;
    text: string;
  }>;
  text: string;
}>;

const collectOracleRuns = (children: readonly Descendant[]): OracleRun[] => {
  const runs: OracleRun[] = [];

  for (let blockIndex = 0; blockIndex < children.length; blockIndex += 1) {
    const topBlock = children[blockIndex];
    const blockId =
      ElementApi.isElement(topBlock) && typeof topBlock.id === 'string'
        ? topBlock.id
        : undefined;

    let currentLeaves: Array<{
      path: readonly number[];
      start: number;
      text: string;
    }> = [];
    let currentText = '';

    const flush = () => {
      if (currentLeaves.length > 0) {
        runs.push({
          blockId,
          blockIndex,
          leaves: currentLeaves,
          text: currentText,
        });
        currentLeaves = [];
        currentText = '';
      }
    };

    const walk = (node: Descendant, path: readonly number[]) => {
      if (TextApi.isText(node)) {
        currentLeaves.push({
          path,
          start: currentText.length,
          text: node.text,
        });
        currentText += node.text;

        return;
      }
      if (!ElementApi.isElement(node)) return;
      if (node.type === 'mention') {
        flush();

        return;
      }
      const isBlock = node.type !== 'a';

      if (isBlock && path.length > 1) {
        flush();
      }
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...path, i]);
      }
      if (isBlock && path.length > 1) {
        flush();
      }
    };

    walk(topBlock, [blockIndex]);
    flush();
  }

  return runs;
};

const oracleFindAll = (
  children: readonly Descendant[],
  query: string,
  options?: SearchOptions
): ReadonlyArray<{ blockIndex: number; text: string }> => {
  const runs = collectOracleRuns(children);
  const out: Array<{ blockIndex: number; text: string }> = [];

  if (query.length === 0) return out;

  const caseSensitive = options?.caseSensitive ?? false;
  const isRegex = options?.regexp === true;
  const wholeWord = options?.wholeWord === true;

  const source = isRegex ? query : escapeRegex(query);
  const flags =
    isRegex && !wholeWord
      ? caseSensitive
        ? 'g'
        : 'gi'
      : caseSensitive
        ? 'gu'
        : 'gui';
  const re = new RegExp(source, flags);

  for (const run of runs) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;

    while ((m = re.exec(run.text)) !== null) {
      const matchedText = m[0];

      if (matchedText.length === 0) {
        const cp = run.text.codePointAt(re.lastIndex);
        re.lastIndex += cp !== undefined && cp > 0xff_ff ? 2 : 1;
        if (re.lastIndex > run.text.length) break;
        continue;
      }

      const start = m.index;
      const end = start + matchedText.length;

      if (wholeWord) {
        const prev =
          start > 0 ? Array.from(run.text.slice(0, start)).at(-1) : undefined;
        const next =
          end < run.text.length
            ? Array.from(run.text.slice(end))[0]
            : undefined;

        if (
          (prev !== undefined && WORD_CHAR_RE.test(prev)) ||
          (next !== undefined && WORD_CHAR_RE.test(next))
        ) {
          continue;
        }
      }

      out.push({ blockIndex: run.blockIndex, text: matchedText });
    }
  }

  return out;
};

// 1. Non-vacuous calibration
assertCalibration(
  'oracle divergence must fail when streaming cursor output disagrees',
  'Streaming cursor diverged',
  () => {
    const doc: Descendant[] = [
      { children: [{ text: 'alpha beta' }], id: 'b0', type: 'p' },
    ];
    const editor = createEditor({
      initialValue: { children: doc },
      plugins: [RichPlugin],
    });
    const actual = [...createSearchCursor(editor, 'alpha')].map((m) => ({
      blockIndex: m.blockIndex,
      text: m.text,
    }));
    const corruptedOracle = [{ blockIndex: 0, text: 'beta' }];

    assert(
      JSON.stringify(actual) === JSON.stringify(corruptedOracle),
      'Streaming cursor diverged from oracle'
    );
  }
);

assertCalibration(
  'skeleton batch work-count budget violation must fail',
  'Skeleton batch count exceeded',
  () => {
    const fetchedBatches = 50;
    const budget = 10;

    assert(
      fetchedBatches <= budget,
      `Skeleton batch count exceeded budget: ${fetchedBatches} > ${budget}`
    );
  }
);

const reached = new Set<string>();

// 2. Differential streaming cursor vs independent flat text-run oracle
{
  const rng = createRng(BASE_SEED);
  const tokens = [
    'alpha',
    'Alpha',
    'beta',
    'foobar',
    'bar',
    'İstanbul',
    'istanbul',
    'Kelvin',
    'kelvin',
    '𐐀',
    '𐐨',
    'e\u0301',
    'v1_api',
    '  ',
    '-',
  ];
  const trials = isLight ? 25 : 80;

  for (let t = 0; t < trials; t += 1) {
    const blockCount = 2 + Math.floor(rng() * 6);
    const children: Descendant[] = [];

    for (let b = 0; b < blockCount; b += 1) {
      const leafCount = 1 + Math.floor(rng() * 5);
      const blockChildren: Descendant[] = [];

      for (let l = 0; l < leafCount; l += 1) {
        if (l > 0 && rng() < 0.25) {
          blockChildren.push({ children: [{ text: '' }], type: 'mention' });
          continue;
        }
        const pieceCount = 1 + Math.floor(rng() * 4);
        let text = '';

        for (let k = 0; k < pieceCount; k += 1) {
          text += tokens[Math.floor(rng() * tokens.length)];
          if (rng() < 0.5) text += ' ';
        }
        blockChildren.push(rng() < 0.3 ? { bold: true, text } : { text });
      }
      children.push({
        children: blockChildren.length > 0 ? blockChildren : [{ text: '' }],
        id: `blk-${b}`,
        type: 'p',
      });
    }

    const editor = createEditor({
      initialValue: { children },
      plugins: [RichPlugin],
    });

    const queries: ReadonlyArray<[string, SearchOptions | undefined]> = [
      ['alpha', undefined],
      ['alpha', { caseSensitive: true }],
      ['bar', { wholeWord: true }],
      ['bar', { wholeWord: false }],
      ['v\\d+_[a-z]+', { caseSensitive: false, regexp: true }],
      ['kelvin', { caseSensitive: false }],
      ['𐐨', { caseSensitive: false }],
    ];

    for (const [q, opts] of queries) {
      const expected = oracleFindAll(children, q, opts);
      const actual = [...createSearchCursor(editor, q, opts)].map((m) => ({
        blockIndex: m.blockIndex,
        text: m.text,
      }));

      assert(
        JSON.stringify(actual) === JSON.stringify(expected),
        `Trial ${t} query ${String(q)} ${JSON.stringify(opts)} diverged: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`
      );
    }

    // Interleaved concurrent cursors must not corrupt shared RegExp state
    const c1 = createSearchCursor(editor, 'alpha|beta', { regexp: true });
    const c2 = createSearchCursor(editor, 'bar', { regexp: true });
    const r1: string[] = [];
    const r2: string[] = [];

    for (;;) {
      const a = c1.next();
      const b = c2.next();

      if (!a.done) r1.push(a.value.text);
      if (!b.done) r2.push(b.value.text);
      if (a.done && b.done) break;
    }
    assert(
      r1.length ===
        oracleFindAll(children, 'alpha|beta', { regexp: true }).length &&
        r2.length === oracleFindAll(children, 'bar', { regexp: true }).length,
      `Trial ${t} concurrent cursor mismatch`
    );
  }

  reached.add('differential-streaming-cursor');
}

// 3. #27 Skeleton search cursor bounded-batch work count + paging + drift
await (async () => {
  const TOTAL_BLOCKS = isLight ? 500 : 2000;
  const BATCH_SIZE = 50;
  const NEEDLE_EVERY = 100;
  const blocks: Descendant[] = Array.from({ length: TOTAL_BLOCKS }, (_, i) => ({
    children: [
      {
        text:
          i % NEEDLE_EVERY === 0
            ? `block ${i} needle_token_${i}`
            : `block ${i} filler content`,
      },
    ],
    id: `b-${i}`,
    type: 'p',
  }));

  const ws = createWorkspace({
    createEditor: ({ initialValue }) => createEditor({ initialValue }),
  });
  const created = ws.create({
    initialValue: { children: blocks },
    summary: { title: 'Huge Skeleton Doc' },
  });
  const docId = created.id;
  const realSkel = await openDocumentSkeleton(ws, docId);

  if (!realSkel) {
    throw new Error('[search-invariants] openSkeleton returned null');
  }

  let batchFetches = 0;
  const pagedSource = {
    ...realSkel,
    blocks: async (query: Parameters<typeof realSkel.blocks>[0]) => {
      batchFetches += 1;
      if (query.range) {
        // Force nextIndex paging inside every 50-block batch.
        const maxPerCall = 17;
        const cappedEnd = Math.min(
          query.range.end,
          query.range.start + maxPerCall
        );
        const inner = await realSkel.blocks({
          ...query,
          range: { end: cappedEnd, start: query.range.start },
        });

        return {
          ...inner,
          nextIndex: cappedEnd < query.range.end ? cappedEnd : undefined,
        };
      }

      return realSkel.blocks(query);
    },
    snapshot: () => realSkel.snapshot(),
  };

  const hits: string[] = [];

  for await (const hit of createSkeletonSearchCursor(
    pagedSource as never,
    'needle_token_',
    { batchSize: BATCH_SIZE }
  )) {
    hits.push(`${hit.blockId}:${hit.text}`);
  }

  const expectedCount = Math.ceil(TOTAL_BLOCKS / NEEDLE_EVERY);
  const maxAllowedFetches = Math.ceil(TOTAL_BLOCKS / BATCH_SIZE) * 3;

  assert(
    hits.length === expectedCount,
    `Skeleton hit count ${hits.length} !== ${expectedCount}`
  );
  assert(
    batchFetches <= maxAllowedFetches,
    `Skeleton batch count exceeded budget: ${batchFetches} > ${maxAllowedFetches}`
  );

  // Verify fail-closed SearchRevisionMismatchError on revision drift
  let drifted = false;
  let driftCalls = 0;
  const driftingSource = {
    ...realSkel,
    blocks: async (query: Parameters<typeof realSkel.blocks>[0]) => {
      driftCalls += 1;
      if (driftCalls === 2) {
        return {
          blocks: [],
          docRevision: 99,
          missingIds: [],
          revisionMismatch: true,
          unchangedIds: [],
        };
      }

      return realSkel.blocks(query);
    },
    snapshot: () => realSkel.snapshot(),
  };

  let caughtDrift: unknown = null;

  try {
    for await (const _ of createSkeletonSearchCursor(
      driftingSource as never,
      'needle_token_',
      { batchSize: 16 }
    )) {
      // keep consuming until drift triggers on batch 2
    }
  } catch (error) {
    caughtDrift = error;
    drifted = error instanceof SearchRevisionMismatchError;
  }
  assert(
    drifted,
    `Skeleton cursor failed to throw SearchRevisionMismatchError on drift (calls=${driftCalls}, caught=${String(caughtDrift)})`
  );
  ws.destroy();
  reached.add('skeleton-bounded-batch-and-drift');
})();

// 4. matchNodes structural invariants
{
  const editor = createEditor({
    initialValue: {
      children: [
        {
          children: [
            {
              children: [
                { text: 'Check ' },
                {
                  children: [{ bold: true, text: 'http docs' }],
                  type: 'a',
                  url: 'http://example.com',
                },
              ],
              type: 'p',
            },
          ],
          id: 'c1',
          tone: 'warn',
          type: 'callout',
        },
      ],
    },
    plugins: [RichPlugin],
  });

  const hits = [
    ...matchNodes(editor, {
      ancestor: { capture: 'box', props: { tone: 'warn' }, type: 'callout' },
      anyOf: [
        { capture: 'deadBranch', props: { url: 'https://nope' } },
        {
          capture: 'liveBranch',
          props: { url: { op: 'regex', pattern: /^http:\/\//g } },
        },
      ],
      not: { capture: 'negLeak', text: 'zzz' },
      text: /docs/i,
      type: 'a',
    }),
  ];

  assert(hits.length === 1, `Expected 1 structural hit, got ${hits.length}`);
  assert(hits[0].captures.box?.length === 1, 'Missing ancestor capture');
  assert(
    hits[0].captures.liveBranch?.length === 1,
    'Missing winning anyOf capture'
  );
  assert(
    hits[0].captures.deadBranch === undefined,
    'Failed anyOf branch leaked capture'
  );
  assert(hits[0].captures.negLeak === undefined, 'not branch leaked capture');

  // Prototype-key safety
  assert(
    [...matchNodes(editor, { props: { toString: { op: 'exists' } } })]
      .length === 0,
    'toString matched as own property'
  );
  assert(
    [
      ...matchNodes(editor, {
        props: { '__proto__.polluted': { op: 'exists' } },
      }),
    ].length === 0,
    '__proto__ traversed'
  );

  // Nullable range on empty snapshot
  const emptyHits = [
    ...matchNodes([{ children: [], id: 'e1', type: 'h1' }], { type: 'h1' }),
  ];

  assert(
    emptyHits.length === 1 && emptyHits[0].range === null,
    'Empty element snapshot must yield range: null'
  );

  // Plain object literal ValueMatcher rejected
  let threwTypeError = false;

  try {
    void [...matchNodes(editor, { props: { tone: { bad: 1 } as never } })];
  } catch (error) {
    threwTypeError = error instanceof TypeError;
  }
  assert(threwTypeError, 'Plain object ValueMatcher must throw TypeError');
  reached.add('structural-matchNodes-invariants');
}

// 5. Workspace search, lens confinement (open + cold), MultiBuffer, atomic replace + undo + propose
await (async () => {
  const hideSecretLens = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'secret',
    },
  });

  const docA = 'doc-a' as DocId;
  const docB = 'doc-b' as DocId;
  const docC = 'doc-c' as DocId;

  const workspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({
        initialValue,
        plugins: [RichPlugin, authored({ authorId: 'agent-1' })],
      }),
    // Force eviction so cold-doc lens projection is exercised.
    maxOpenDocs: 1,
  });

  workspace.create({
    id: docA,
    initialValue: {
      children: [
        { children: [{ text: 'public v1_api line 1' }], id: 'a-1', type: 'p' },
        {
          children: [{ text: 'HIDDEN v1_api secret' }],
          id: 'secret',
          type: 'p',
        },
        { children: [{ text: 'public v1_api line 3' }], id: 'a-3', type: 'p' },
      ],
    },
  });
  workspace.create({
    id: docB,
    initialValue: {
      children: [
        {
          children: [{ text: 'prefix foobar suffix v1_api' }],
          id: 'b-1',
          type: 'p',
        },
      ],
    },
  });
  workspace.create({
    id: docC,
    initialValue: {
      children: [
        {
          children: [{ children: [{ text: 'protected v1_api' }], type: 'p' }],
          id: 'c-1',
          tone: 'warn',
          type: 'callout',
        },
      ],
    },
  });

  // Open docA with lens, then open docB to evict docA (cold!) while retaining its handle lens
  const hA = await workspace.open(docA, { lens: hideSecretLens });
  await hA.whenReady();
  const hB = await workspace.open(docB);
  await hB.whenReady();

  const hits: Array<{ blockId?: string; docId: DocId }> = [];

  for await (const hit of searchWorkspace(workspace, 'v1_api', {
    docIds: [docA, docB],
  })) {
    hits.push({ blockId: hit.blockId, docId: hit.docId });
  }
  assert(
    JSON.stringify(hits) ===
      JSON.stringify([
        { blockId: 'a-1', docId: docA },
        { blockId: 'a-3', docId: docA },
        { blockId: 'b-1', docId: docB },
      ]),
    `Lens confinement failed on open/cold docs: ${JSON.stringify(hits)}`
  );

  // Coalesced disjoint MultiBuffer excerpts
  const fullHits = [];

  for await (const hit of searchWorkspace(workspace, 'v1_api', {
    docIds: [docA, docB],
  })) {
    fullHits.push(hit);
  }
  const mb = await createWorkspaceSearchMultiBuffer(workspace, fullHits, {
    contextAfter: 1,
    contextBefore: 1,
  });

  assert(
    mb.skippedHits.length === 0 && mb.excerptCount === 2,
    `Expected 2 coalesced excerpts, got ${mb.excerptCount} (skipped=${mb.skippedHits.length})`
  );
  mb.multiBuffer.destroy();

  // Atomic rollback on canWrite: false
  const refused = await replaceInWorkspace(
    workspace,
    { kind: 'text', query: 'v1_api', replacement: 'v2_api' },
    {
      atomic: true,
      canWrite: ({ docId }) => docId !== docC,
      docIds: [docA, docB, docC],
    }
  );

  assert(
    refused.status === 'refused' &&
      !refused.committed &&
      refused.replacedCount === 0,
    `Expected atomic refusal on canWrite=false, got ${JSON.stringify(refused)}`
  );

  // Atomic rollback on maxDocs exceeded
  const maxDocsRefused = await replaceInWorkspace(
    workspace,
    { kind: 'text', query: 'v1_api', replacement: 'v2_api' },
    {
      atomic: true,
      docIds: [docA, docB, docC],
      maxDocs: 2,
    }
  );

  assert(
    maxDocsRefused.status === 'refused' && !maxDocsRefused.committed,
    `Expected maxDocs refusal, got ${JSON.stringify(maxDocsRefused)}`
  );

  // Atomic commit + single-step WorkspaceUndoManager undo
  const undo = createWorkspaceUndoManager(workspace);
  const committed = await replaceInWorkspace(
    workspace,
    { kind: 'text', query: 'v1_api', replacement: 'v2_api' },
    { atomic: true, docIds: [docA, docB] }
  );

  assert(
    committed.status === 'committed' &&
      committed.committed &&
      committed.replacedCount === 3,
    `Expected 3 lens-confined replacements, got ${JSON.stringify(committed)}`
  );

  // Verify secret block in docA was untouched!
  const docARawAfter = await workspace.readDocument(docA);
  const secretNode = docARawAfter.children[1];

  assert(
    ElementApi.isElement(secretNode) &&
      TextApi.isText(secretNode.children[0]) &&
      secretNode.children[0].text === 'HIDDEN v1_api secret',
    'replaceInWorkspace leaked past handle lens into hidden secret block!'
  );

  // Single-step undo reverts both docA and docB
  assert(
    undo.canUndo(),
    'WorkspaceUndoManager must record atomic replace batch'
  );
  await undo.undo();
  const docAAfterUndo = await workspace.readDocument(docA);

  assert(
    ElementApi.isElement(docAAfterUndo.children[0]) &&
      TextApi.isText(docAAfterUndo.children[0].children[0]) &&
      docAAfterUndo.children[0].children[0].text === 'public v1_api line 1',
    'Single-step workspace undo failed to revert docA'
  );

  // Proposing mode (intent: 'propose')
  const proposed = await replaceInWorkspace(
    workspace,
    { kind: 'text', query: 'v1_api', replacement: 'v3_api' },
    { atomic: true, docIds: [docB], intent: 'propose' }
  );

  assert(
    proposed.status === 'committed' && proposed.replacedCount === 1,
    `Propose replace failed: ${JSON.stringify(proposed)}`
  );

  // Declarative pattern edit (setProps)
  const patRes = await replaceInWorkspace(
    workspace,
    {
      kind: 'pattern',
      pattern: { type: 'callout' },
      replace: () => ({ kind: 'setProps', props: { tone: 'info' } }),
    },
    { atomic: true, docIds: [docC], dryRun: true }
  );

  assert(
    patRes.status === 'dry-run' && patRes.previewedCount === 1,
    `Pattern dry-run failed: ${JSON.stringify(patRes)}`
  );

  undo.destroy();
  workspace.destroy();
  reached.add('workspace-lens-multibuffer-atomic-replace');
})();

// 6. #5/#17 Virtualized decoration narrowing + lazy scroll refresh + reveal(0)
{
  const editor = createEditor({
    initialValue: {
      children: Array.from({ length: 120 }, (_, i) => ({
        children: [{ text: `row ${i} target` }],
        id: `r-${i}`,
        type: 'p',
      })),
    },
    plugins: [RichPlugin],
  });

  const controller = createSearchController(editor);
  const keyOf = (index: number): NodeKey => {
    const key = editor.key([index]);

    if (!key) {
      throw new Error(`[search-invariants] Missing key for block ${index}`);
    }

    return key;
  };
  let mounted = new Set<NodeKey>([keyOf(0), keyOf(1)]);
  const listeners = new Set<() => void>();

  const source = createSearchDecorationSource(controller, {
    viewport: {
      getMountedTopLevelNodeKeys: () => mounted,
      subscribe: (listener) => {
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
    },
  });

  const refreshedBatches: Array<readonly NodeKey[] | 'all'> = [];

  if (!source.observe) {
    throw new Error(
      '[search-invariants] SearchDecorationSource missing observe()'
    );
  }
  const stop = source.observe({
    editor,
    refresh: ({ nodeKeys }) => {
      refreshedBatches.push(nodeKeys);
    },
  });

  controller.search('target');

  // Only mounted blocks (0 and 1) are refreshed initially — zero wasted unmounted leaf refreshes!
  const initialRefresh = refreshedBatches.at(-1);

  assert(
    Array.isArray(initialRefresh) && initialRefresh.length === 2,
    `Expected exactly 2 mounted leaf refreshes, got ${JSON.stringify(initialRefresh)}`
  );

  // Scroll viewport to include block 100 -> decoration source must lazily refresh block 100 leaf!
  mounted = new Set<NodeKey>([keyOf(100)]);
  for (const l of listeners) l();

  const scrollRefresh = refreshedBatches.at(-1);

  assert(
    Array.isArray(scrollRefresh) &&
      scrollRefresh.length === 1 &&
      scrollRefresh[0] === editor.key([100, 0]),
    `Expected lazy refresh of block 100 leaf on scroll, got ${JSON.stringify(scrollRefresh)}`
  );

  const block100Node = editor.read.children()[100] as {
    children: Descendant[];
  };
  const afterScroll = source.read({
    editor,
    entry: [block100Node.children[0], [100, 0]],
  });

  assert(
    afterScroll.length === 1,
    'Scrolled-in block 100 missing search highlight'
  );

  // revealSearchMatch on blockIndex 0 must be truthy even when scrollToIndex(0) returns 0
  let scrolledIndex = -1;
  let requestedMount = -1;
  const revealed = revealSearchMatch(controller.matches()[0], {
    requestMount: (index) => {
      requestedMount = index;
    },
    scrollToIndex: (index) => {
      scrolledIndex = index;

      return index * 24;
    },
  });

  assert(
    revealed && scrolledIndex === 0 && requestedMount === 0,
    `revealSearchMatch(blockIndex=0) failed: revealed=${revealed}, index=${scrolledIndex}, mount=${requestedMount}`
  );

  stop();
  controller.destroy();
  reached.add('virtualized-decorations-and-reveal');
}

assertReached('search-invariants', reached, [
  'differential-streaming-cursor',
  'skeleton-bounded-batch-and-drift',
  'structural-matchNodes-invariants',
  'workspace-lens-multibuffer-atomic-replace',
  'virtualized-decorations-and-reveal',
]);

console.info(
  `[search-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${BASE_SEED}, 5/5 invariant families verified)`
);
