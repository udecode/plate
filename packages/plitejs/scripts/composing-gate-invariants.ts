/**
 * Zero-baseline formal invariant checker for `#26 composition-safe-crdt-and-mobile-input`:
 *   1. Independent reference oracle for `doesChangeIntersectComposition` across all V4
 *      step ops, sibling-before-scope index shifts, multi-step disjoint inserts,
 *      child-root host detaches, non-authored vs authored record sets, and fail-closed scopes.
 *   2. Real `SyncClient` composition admission: disjoint remote edits apply immediately
 *      during composition; intersecting edits hold until composition settles; concurrent
 *      local composition commits converge to identical `canonicalDocumentDigest`; remote
 *      deletion of the composing block survives cleanly; >256 held frames trigger bounded
 *      overflow catch-up via post-composition rejoin without mid-composition drain.
 *   3. Real `localSync` pre-`importBatch` composition admission over multi-tab delta
 *      broadcast: disjoint deltas apply immediately, intersecting deltas hold without
 *      advancing `LocalOplog` frontiers, and concurrent local composition commits converge
 *      to identical `canonicalDocumentDigest` without echoing remote ops as local.
 *   4. Calibration must-fail tests against independent oracles and reach witnesses.
 *
 * Run:
 *   pnpm check:composing-gate-invariants
 *   pnpm check:composing-gate-invariants --light
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import {
  canonicalDocumentDigest,
  createEditor,
  createEditorView,
  defineEditorSchema,
  definePlugin,
  type EditorDocumentValue,
  schema,
} from '../src';
import {
  getOwnerCompositionScope,
  setEditorComposing,
} from '../src/core/view-state';
import { sync } from '../src/sync';
import { localSync, memoryStorageAdapter } from '../src/sync/local';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from '../src/sync/server/index';
import {
  doesChangeIntersectComposition,
  type OwnerCompositionScope,
} from '../src/sync/wire/composing-scope';
import { createMemoryLocks } from '../src/sync/wire/locks';
import { createMultiTabCoordinator } from '../src/sync/wire/multi-tab-coordinator';
import type { MultiTabChannel } from '../src/sync/wire/multi-tab-types';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_206;

const reached = new Set<string>();
const markReached = (label: string): void => {
  reached.add(label);
};

const ComposingGateSchema = defineEditorSchema('test:composing-gate', {
  elements: {
    p: schema.element.textBlock(),
  },
  id: 'test:composing-gate',
  root: schema.content.type('p', {
    default: { type: 'p' },
    min: 1,
  }),
  unknown: 'reject',
  version: 1,
});

const waitFor = async (
  predicate: () => boolean,
  timeoutMs = 5000,
  label: string | (() => string) = 'condition'
): Promise<void> => {
  const start = Date.now();

  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      const msg = typeof label === 'function' ? label() : label;

      throw new Error(`Timed out waiting for ${msg}`);
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
};

const paragraphText = (
  value: EditorDocumentValue,
  id: string
): string | undefined => {
  const children = value.children as ReadonlyArray<Record<string, unknown>>;
  const found = children.find((node) => node.id === id);

  if (!found || !Array.isArray(found.children)) return undefined;

  return (found.children as ReadonlyArray<{ text?: string }>)
    .map((leaf) => leaf.text ?? '')
    .join('');
};

// 1. Independent reference oracle for `doesChangeIntersectComposition`

const checkIntersectionInvariants = (): void => {
  const baseDoc = {
    children: [
      { children: [{ text: 'before' }], id: 'p0', type: 'p' },
      {
        children: [
          { children: [{ text: 'prev-nested' }], id: 'p1a', type: 'p' },
          { children: [{ text: 'nested' }], id: 'p1', type: 'p' },
          { children: [{ text: 'sibling' }], id: 'p1b', type: 'p' },
          { children: [{ text: 'blank-id' }], id: '', type: 'p' },
        ],
        id: 'box1',
        type: 'callout',
      },
      { children: [{ text: 'after' }], id: 'p2', type: 'p' },
      {
        childRoot: 'sidebar',
        children: [{ text: '' }],
        id: 'host1',
        type: 'child_host',
      },
    ],
    sidebar: [{ children: [{ text: 'side' }], id: 's1', type: 'p' }],
  } as unknown as EditorDocumentValue;

  const scopeP1: OwnerCompositionScope = Object.freeze({
    blockIds: new Set(['p1']),
    root: 'main',
  });

  // Disjoint text edits on p0, p2, s1 must return false.
  for (const target of ['p0', 'p2', 's1']) {
    const disjoint = doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ offset: 0, op: 'insert_text', target, text: 'X' }],
        version: 4,
      },
      scopeP1
    );

    assert.equal(disjoint, false, `insert_text on ${target} must be disjoint`);
  }
  markReached('intersection-disjoint-text');

  // Text edit on composing block p1 or ancestor box1 must intersect.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ offset: 0, op: 'insert_text', target: 'p1', text: 'X' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  // Sibling text edits inside shared container box1 stay disjoint, while structural ops on
  // preceding nested sibling p1a shift p1's index and hold.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ offset: 0, op: 'insert_text', target: 'p1a', text: 'ok' }],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ offset: 0, op: 'insert_text', target: 'p1b', text: 'ok' }],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ id: 'p1a', op: 'remove_node' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ at: 2, id: 'p1a', newId: 'p1a2', op: 'split_node' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ id: 'p1b', op: 'remove_node' }],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ id: 'box1', op: 'set_props', set: { tone: 'warn' } }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  markReached('intersection-self-and-ancestor');

  // Sibling removal, split, or join BEFORE box1 (p0) shifts top-level index -> must intersect;
  // removal AFTER box1 (p2) preserves index -> must be disjoint.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ id: 'p0', op: 'remove_node' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ at: 2, id: 'p0', newId: 'p0b', op: 'split_node' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ op: 'join_nodes', source: 'p2', target: 'p0' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  // Multi-block scope tracks max top index so inserting between scoped blocks holds.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [
          {
            node: { children: [{ text: 'mid' }], id: 'pMid', type: 'p' },
            op: 'insert_node',
            to: { index: 2, root: 'main' },
          },
        ],
        version: 4,
      },
      Object.freeze({ blockIds: new Set(['p1', 'p2']), root: 'main' })
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ id: 'p2', op: 'remove_node' }],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  markReached('intersection-sibling-index-shift');

  // Insert before topScopeIndex (index 1 = box1) intersects; insert after (index 2+) is disjoint.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [
          {
            node: { children: [{ text: 'new' }], id: 'pNew', type: 'p' },
            op: 'insert_node',
            to: { index: 1, root: 'main' },
          },
        ],
        version: 4,
      },
      scopeP1
    ),
    true
  );

  // Multi-step disjoint insert after box1 + text insert inside new node must be disjoint.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [
          {
            node: { children: [{ text: '' }], id: 'pNew', type: 'p' },
            op: 'insert_node',
            to: { index: 3, root: 'main' },
          },
          { offset: 0, op: 'insert_text', target: 'pNew', text: 'hello' },
        ],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  markReached('intersection-multi-step-disjoint');

  // Child-root host removal/move on parent root must intersect sidebar composition.
  const scopeSidebar: OwnerCompositionScope = Object.freeze({
    blockIds: new Set(['s1']),
    root: 'sidebar',
  });

  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ id: 'host1', op: 'remove_node' }],
        version: 4,
      },
      scopeSidebar
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ offset: 0, op: 'insert_text', target: 'p0', text: 'ok' }],
        version: 4,
      },
      scopeSidebar
    ),
    false
  );
  markReached('intersection-child-root-host');

  // Non-authored records are disjoint; authored record sets intersect.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [
          {
            action: 'put',
            id: 'n1',
            op: 'patch_record',
            record: { body: 'hi', id: 'n1' },
            recordSet: 'notes',
            writeId: 'w1',
          },
        ],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [
          {
            action: 'put',
            id: 'a1',
            op: 'patch_record',
            record: { id: 'a1' },
            recordSet: 'authored-events',
            writeId: 'w2',
          },
        ],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  markReached('intersection-record-sets');

  // Null or empty blockIds scope fails closed on document steps.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ offset: 0, op: 'insert_text', target: 'p2', text: 'X' }],
        version: 4,
      },
      null
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ offset: 0, op: 'insert_text', target: 'p2', text: 'X' }],
        version: 4,
      },
      Object.freeze({ blockIds: new Set<string>(), root: 'main' })
    ),
    true
  );
  // Unknown target IDs fail closed; wrap_inline / unwrap_inline / split_node / join_nodes / move_node / create_root / delete_root.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [
          { offset: 0, op: 'insert_text', target: 'unknown-id', text: 'X' },
        ],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [
          {
            length: 2,
            node: { children: [{ text: '' }], id: 'lnk1', type: 'link' },
            offset: 0,
            op: 'wrap_inline',
            target: 'p2',
          },
        ],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ id: 'unknown-inline', op: 'unwrap_inline', parent: 'p2' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ at: 2, id: 'p2', newId: 'p2b', op: 'split_node' }],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ id: 'p2', op: 'move_node', to: { index: 3, root: 'main' } }],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ id: 'p1', op: 'move_node', to: { index: 3, root: 'main' } }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [
          {
            id: 'unknown-node',
            op: 'move_node',
            to: { index: 3, root: 'main' },
          },
        ],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ op: 'join_nodes', source: 'unknown-src', target: 'p2' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ op: 'create_root', root: 'sidebar' }],
        version: 4,
      },
      scopeP1
    ),
    false
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ op: 'delete_root', root: 'main' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ op: 'delete_root', root: 'sidebar' }],
        version: 4,
      },
      Object.freeze({ blockIds: new Set<string>(), root: 'main' })
    ),
    false
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ op: 'delete_root', root: 'main' }],
        version: 4,
      },
      Object.freeze({ blockIds: new Set<string>(), root: 'main' })
    ),
    true
  );
  // Top-level records map with authored record set must intersect even with zero steps.
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        records: { 'authored-events': {} },
        version: 4,
      },
      scopeP1
    ),
    true
  );
  // Nested child-root host ancestor removal must intersect sidebar composition.
  const nestedHostDoc = {
    children: [
      {
        children: [
          {
            childRoot: 'sidebar',
            children: [{ text: '' }],
            id: 'hostNested',
            type: 'child_host',
          },
        ],
        id: 'outerBox',
        type: 'callout',
      },
    ],
    sidebar: [{ children: [{ text: 'side' }], id: 's1', type: 'p' }],
  } as unknown as EditorDocumentValue;

  assert.equal(
    doesChangeIntersectComposition(
      nestedHostDoc,
      {
        steps: [{ id: 'outerBox', op: 'remove_node' }],
        version: 4,
      },
      scopeSidebar
    ),
    true
  );
  assert.equal(
    doesChangeIntersectComposition(
      baseDoc,
      {
        steps: [{ offset: 0, op: 'insert_text', target: '', text: 'X' }],
        version: 4,
      },
      scopeP1
    ),
    true
  );

  // Capture scope on grid and node selections collects their cell/node IDs.
  {
    const GridSchemaPlugin = definePlugin('composing-gate-grid-schema', {
      schema: {
        elements: {
          p: schema.element.textBlock(),
          table: {
            content: schema.content.type('tr', {
              default: { type: 'tr' },
              min: 1,
            }),
            structure: { kind: 'grid', role: 'grid' },
          },
          td: {
            content: schema.content.type('p', {
              default: { type: 'p' },
              min: 1,
            }),
            structure: { kind: 'grid', role: 'cell' },
          },
          tr: {
            content: schema.content.type('td', {
              default: { type: 'td' },
              min: 1,
            }),
            structure: { kind: 'grid', role: 'row' },
          },
        },
      },
    });
    const gridEditor = createEditor({
      initialValue: {
        children: [
          {
            children: [
              {
                children: [
                  {
                    children: [
                      { children: [{ text: 'c1' }], id: 'cp1', type: 'p' },
                    ],
                    id: 'c1',
                    type: 'td',
                  },
                  {
                    children: [
                      { children: [{ text: 'c2' }], id: 'cp2', type: 'p' },
                    ],
                    id: 'c2',
                    type: 'td',
                  },
                ],
                id: 'r1',
                type: 'tr',
              },
            ],
            id: 'tbl1',
            type: 'table',
          },
        ],
      } as never,
      plugins: [GridSchemaPlugin],
    });

    try {
      gridEditor.update((tx) => {
        tx.selection.set({
          anchorCellPath: [0, 0, 0],
          focusCellPath: [0, 0, 1],
          kind: 'grid',
        } as never);
      });
      setEditorComposing(gridEditor, true);
      const gridScope = getOwnerCompositionScope(gridEditor);

      assert.ok(gridScope, 'expected grid composition scope');
      assert.equal(gridScope.blockIds.has('cp1'), true);
      assert.equal(gridScope.blockIds.has('cp2'), true);
      assert.equal(gridScope.blockIds.has('tbl1'), false);
    } finally {
      setEditorComposing(gridEditor, false);
      gridEditor.destroy();
    }
  }

  // Overlapping views keep independent per-view composition scopes when one view ends.
  {
    const owner = createEditor({
      initialValue: {
        children: [
          { children: [{ text: 'first' }], id: 'va', type: 'p' },
          { children: [{ text: 'second' }], id: 'vb', type: 'p' },
        ],
      } as never,
    });
    const viewA = createEditorView(owner);
    const viewB = createEditorView(owner);

    try {
      viewA.update((tx) => {
        tx.selection.set({
          anchor: { offset: 1, path: [0, 0] },
          focus: { offset: 1, path: [0, 0] },
        });
      });
      setEditorComposing(viewA, true);
      viewB.update((tx) => {
        tx.selection.set({
          anchor: { offset: 1, path: [1, 0] },
          focus: { offset: 1, path: [1, 0] },
        });
      });
      setEditorComposing(viewB, true);
      setEditorComposing(viewB, false);
      const remaining = getOwnerCompositionScope(owner);

      assert.equal(remaining?.blockIds.has('va'), true);
      assert.equal(remaining?.blockIds.has('vb'), false);
      setEditorComposing(viewA, false);
      assert.equal(getOwnerCompositionScope(owner), null);
    } finally {
      viewA.destroy();
      viewB.destroy();
      owner.destroy();
    }
  }
  markReached('intersection-fail-closed');

  // Property check: random single-block text edits agree with exact ID membership.
  fc.assert(
    fc.property(
      fc.constantFrom('p0', 'p1', 'p2', 's1'),
      fc.constantFrom('p0', 'p1', 'p2'),
      fc.string({ maxLength: 8, minLength: 1 }),
      (targetId, composingId, text) => {
        const scope: OwnerCompositionScope = Object.freeze({
          blockIds: new Set([composingId]),
          root: 'main',
        });
        const actual = doesChangeIntersectComposition(
          baseDoc,
          {
            steps: [{ offset: 0, op: 'insert_text', target: targetId, text }],
            version: 4,
          },
          scope
        );

        assert.equal(actual, targetId === composingId);
      }
    ),
    { numRuns: isLight ? 30 : 120, seed }
  );

  // Calibration: corrupted oracle claiming p1 does not intersect p1 must fail.
  assertCalibration(
    'doesChangeIntersectComposition-rejects-false-disjoint',
    'LAW-INTERSECT-SELF',
    () => {
      const result = doesChangeIntersectComposition(
        baseDoc,
        {
          steps: [{ offset: 0, op: 'insert_text', target: 'p1', text: 'boom' }],
          version: 4,
        },
        scopeP1
      );

      assert.equal(result, false, 'LAW-INTERSECT-SELF');
    }
  );
};

// 2. SyncClient composition admission & CRDT convergence

const checkSyncClientAdmissionAndConvergence = async (): Promise<void> => {
  const initial = {
    children: [
      { children: [{ text: 'ab' }], id: 'p1', type: 'p' },
      { children: [{ text: 'other' }], id: 'p2', type: 'p' },
    ],
  };

  const makeRoom = (
    room: string,
    options?: Readonly<{ onBobRejoin?: () => void }>
  ) => {
    const server = createSyncServer({
      authorize: ({ token }) => ({
        access: 'edit',
        actor: token,
        decide: false,
      }),
      editor: () =>
        createEditor({
          initialValue: initial as never,
          plugins: [ComposingGateSchema],
        }),
      storage: memoryStorage(),
    });
    const bobLoopback = loopbackTransport(server, {
      room,
      token: 'bob',
    });
    const bobTransport = options?.onBobRejoin
      ? {
          connect: (peer: Parameters<typeof bobLoopback.connect>[0]) => {
            const link = bobLoopback.connect(peer);

            return {
              ...link,
              rejoin: () => {
                options.onBobRejoin?.();
                link.rejoin();
              },
            };
          },
        }
      : bobLoopback;
    const edA = createEditor({
      initialValue: initial as never,
      plugins: [
        ComposingGateSchema,
        sync({
          persistence: 'memory',
          room,
          transport: loopbackTransport(server, {
            room,
            token: 'alice',
          }),
        }),
      ],
    });
    const edB = createEditor({
      initialValue: initial as never,
      plugins: [
        ComposingGateSchema,
        sync({
          persistence: 'memory',
          room,
          transport: bobTransport,
        }),
      ],
    });

    return { edA, edB, server };
  };

  // Case 2a: Disjoint edit passes immediately while composing; intersecting edit
  // holds and converges on identical canonicalDocumentDigest with local IME commit.
  {
    const { edA, edB } = makeRoom('gate-room-converge');

    try {
      await Promise.all([edA.api.sync.whenSynced(), edB.api.sync.whenSynced()]);

      // Bob puts selection in p1 and starts IME composition.
      edB.update((tx) => {
        tx.selection.set({
          anchor: { offset: 1, path: [0, 0] },
          focus: { offset: 1, path: [0, 0] },
        });
      });
      setEditorComposing(edB, true);
      assert.equal(getOwnerCompositionScope(edB)?.blockIds.has('p1'), true);

      // Alice edits disjoint block p2 -> MUST arrive on Bob while Bob is STILL composing!
      edA.update((tx) => {
        tx.text.insert('!', { at: { offset: 5, path: [1, 0] } });
      });
      await edA.api.sync.whenSynced();
      await waitFor(
        () => paragraphText(edB.read.value(), 'p2') === 'other!',
        5000,
        'disjoint p2 immediate apply during composition'
      );
      assert.equal(paragraphText(edB.read.value(), 'p1'), 'ab');
      markReached('sync-disjoint-immediate');

      // Alice now edits composing block p1 at offset 0 ('X') -> MUST be held!
      edA.update((tx) => {
        tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
      });
      await edA.api.sync.whenSynced();
      await new Promise((resolve) => {
        setTimeout(resolve, 40);
      });
      assert.equal(
        paragraphText(edB.read.value(), 'p1'),
        'ab',
        'intersecting remote edit must stay quarantined during composition'
      );
      markReached('sync-intersecting-held');

      // Bob commits local IME text 'I' at offset 1 in p1 (visible base 'ab'),
      // then ends composition -> held 'X' drains via crossChain & rebases both sides!
      edB.update((tx) => {
        tx.text.insert('I', { at: { offset: 1, path: [0, 0] } });
      });
      setEditorComposing(edB, false);
      await edB.api.sync.whenSynced();

      await waitFor(
        () =>
          edA.api.sync.status().unsent === 0 &&
          edB.api.sync.status().unsent === 0 &&
          paragraphText(edA.read.value(), 'p1') ===
            paragraphText(edB.read.value(), 'p1') &&
          paragraphText(edB.read.value(), 'p1') === 'XaIb',
        5000,
        'concurrent composition convergence to XaIb'
      );

      assert.equal(
        canonicalDocumentDigest(edA.read.value()),
        canonicalDocumentDigest(edB.read.value())
      );
      markReached('sync-concurrent-rebase-converge');
    } finally {
      edA.destroy();
      edB.destroy();
    }
  }

  // Case 2b: Remote peer deletes composing block p1 while Bob composes in p1.
  {
    const { edA, edB } = makeRoom('gate-room-delete');

    try {
      await Promise.all([edA.api.sync.whenSynced(), edB.api.sync.whenSynced()]);

      edB.update((tx) => {
        tx.selection.set({
          anchor: { offset: 1, path: [0, 0] },
          focus: { offset: 1, path: [0, 0] },
        });
      });
      setEditorComposing(edB, true);

      edA.update((tx) => {
        tx.nodes.remove({ at: [0] });
      });
      await edA.api.sync.whenSynced();
      await new Promise((resolve) => {
        setTimeout(resolve, 40);
      });
      assert.equal(
        paragraphText(edB.read.value(), 'p1'),
        'ab',
        'composing block must stay mounted while composing'
      );

      edB.update((tx) => {
        tx.text.insert('Z', { at: { offset: 1, path: [0, 0] } });
      });
      setEditorComposing(edB, false);
      await edB.api.sync.whenSynced();

      await waitFor(
        () =>
          edB.api.sync.status().unsent === 0 &&
          canonicalDocumentDigest(edA.read.value()) ===
            canonicalDocumentDigest(edB.read.value()),
        5000,
        'remote delete conflict convergence'
      );
      assert.equal(paragraphText(edB.read.value(), 'p1'), undefined);
      assert.equal(edB.api.sync.kept().length >= 1, true);
      markReached('sync-remote-delete-kept');
    } finally {
      edA.destroy();
      edB.destroy();
    }
  }

  // Case 2c: Bounded heldEvents overflow (>256 intersecting remote entries) recovers
  // via clean post-composition rejoin without mutating composing block mid-composition.
  {
    let bobRejoinCount = 0;
    const { edA, edB } = makeRoom('gate-room-overflow', {
      onBobRejoin: () => {
        bobRejoinCount += 1;
      },
    });

    try {
      await Promise.all([edA.api.sync.whenSynced(), edB.api.sync.whenSynced()]);

      edB.update((tx) => {
        tx.selection.set({
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 0, path: [0, 0] },
        });
      });
      setEditorComposing(edB, true);

      // Push 265 sequential edits on p1 to exceed MAX_HELD_COMPOSITION_EVENTS (256).
      for (let i = 0; i < 265; i += 1) {
        edA.update((tx) => {
          tx.text.insert('a', { at: { offset: 0, path: [0, 0] } });
        });
        await edA.api.sync.whenSynced();
      }

      // Bob's composing block MUST still be untouched during composition!
      assert.equal(paragraphText(edB.read.value(), 'p1'), 'ab');
      assert.equal(
        bobRejoinCount,
        0,
        'overflow must not trigger mid-composition rejoin'
      );

      // Ending composition triggers clean rejoin catch-up!
      setEditorComposing(edB, false);
      await waitFor(
        () =>
          canonicalDocumentDigest(edA.read.value()) ===
          canonicalDocumentDigest(edB.read.value()),
        5000,
        'overflow post-composition rejoin convergence'
      );
      assert.equal(paragraphText(edB.read.value(), 'p1')?.length, 267);
      assert.equal(
        bobRejoinCount >= 1,
        true,
        'overflow must trigger post-composition rejoin'
      );
      markReached('sync-overflow-rejoin');
    } finally {
      edA.destroy();
      edB.destroy();
    }
  }
};

// 3. localSync pre-importBatch composition admission & convergence

const createMemoryMultiTabChannel = () => {
  const peers = new Set<(event: { data: unknown }) => void>();

  return (): MultiTabChannel => {
    const localListeners = new Set<(event: { data: unknown }) => void>();
    let closed = false;

    return {
      close: () => {
        closed = true;
        for (const fn of localListeners) peers.delete(fn);
        localListeners.clear();
      },
      postMessage: (data: unknown) => {
        if (closed) return;
        for (const fn of [...peers]) {
          if (localListeners.has(fn)) continue;
          const cloned = structuredClone(data);

          queueMicrotask(() => {
            fn({ data: cloned });
          });
        }
      },
      subscribe: (listener) => {
        const wrapped = (event: { data: unknown }) => {
          if (!closed) listener(event);
        };

        localListeners.add(wrapped);
        peers.add(wrapped);

        return () => {
          localListeners.delete(wrapped);
          peers.delete(wrapped);
        };
      },
    };
  };
};

const checkLocalSyncCompositionAdmission = async (): Promise<void> => {
  const initial = {
    children: [
      { children: [{ text: 'ab' }], id: 'p1', type: 'p' },
      { children: [{ text: 'other' }], id: 'p2', type: 'p' },
    ],
  };

  const makeChannel = createMemoryMultiTabChannel();
  const sharedLocks = createMemoryLocks();
  const coordA = createMultiTabCoordinator({
    channel: makeChannel(),
    locks: sharedLocks,
    scope: 'composing-gate-local-test',
  });
  const coordB = createMultiTabCoordinator({
    channel: makeChannel(),
    locks: sharedLocks,
    scope: 'composing-gate-local-test',
  });

  const edA = createEditor({
    initialValue: initial as never,
    plugins: [
      ComposingGateSchema,
      localSync({
        coordinator: coordA,
        docId: 'doc-ime',
        peerId: 'peer-a',
        storage: memoryStorageAdapter(),
      }),
    ],
  });
  const edB = createEditor({
    initialValue: initial as never,
    plugins: [
      ComposingGateSchema,
      localSync({
        coordinator: coordB,
        docId: 'doc-ime',
        peerId: 'peer-b',
        storage: memoryStorageAdapter(),
      }),
    ],
  });

  try {
    await Promise.all([
      edA.api.localSync.whenReady(),
      edB.api.localSync.whenReady(),
    ]);

    // Bob selects p1 and starts composition.
    edB.update((tx) => {
      tx.selection.set({
        anchor: { offset: 1, path: [0, 0] },
        focus: { offset: 1, path: [0, 0] },
      });
    });
    setEditorComposing(edB, true);

    // Peer A edits disjoint p2 -> arrives on Bob immediately during composition!
    edA.update((tx) => {
      tx.text.insert('!', { at: { offset: 5, path: [1, 0] } });
    });
    await waitFor(
      () => paragraphText(edB.read.value(), 'p2') === 'other!',
      5000,
      'localSync disjoint p2 immediate apply'
    );
    assert.equal(paragraphText(edB.read.value(), 'p1'), 'ab');
    markReached('local-sync-disjoint-immediate');

    // Record Bob's frontiers before Alice's intersecting edit.
    const frontiersBeforeIntersecting = edB.api.localSync.status().frontiers;

    // Peer A edits composing block p1 at offset 0 ('X') -> MUST hold before importBatch!
    edA.update((tx) => {
      tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });

    assert.equal(
      paragraphText(edB.read.value(), 'p1'),
      'ab',
      'localSync intersecting edit must stay held during composition'
    );
    assert.deepEqual(
      edB.api.localSync.status().frontiers,
      frontiersBeforeIntersecting,
      'localSync frontiers must not advance before held payload imports'
    );
    markReached('local-sync-intersecting-held-pre-oplog');

    // Bob commits local composition 'I' at offset 1 on base 'ab', then ends composition.
    edB.update((tx) => {
      tx.text.insert('I', { at: { offset: 1, path: [0, 0] } });
    });
    setEditorComposing(edB, false);

    await waitFor(
      () =>
        canonicalDocumentDigest(edA.read.value()) ===
          canonicalDocumentDigest(edB.read.value()) &&
        paragraphText(edB.read.value(), 'p1')?.includes('X') === true &&
        paragraphText(edB.read.value(), 'p1')?.includes('I') === true,
      5000,
      'localSync concurrent composition convergence'
    );

    // Ensure draining did not echo Peer A's remote change as a new peer-b op.
    const vvB = edB.api.localSync.versionVector();

    assert.equal(
      vvB['peer-b'],
      1,
      'draining held remote payload must add zero local ops'
    );
    markReached('local-sync-converge-no-echo');

    // Overflow (>256 distinct coordinator deltas) with separate tab storage
    // must genuinely overflow heldCompositionItems, emit resync-request, and converge.
    const beforeOverflowLen =
      paragraphText(edB.read.value(), 'p1')?.length ?? 0;
    const overflowCount = 260;

    setEditorComposing(edB, true);
    for (let i = 0; i < overflowCount; i += 1) {
      edA.update((tx) => {
        tx.text.insert('k', { at: { offset: 0, path: [0, 0] } });
      });
      await edA.api.localSync.flush();
    }
    assert.equal(
      paragraphText(edB.read.value(), 'p1')?.length,
      beforeOverflowLen,
      'localSync overflow must not mutate composing block during composition'
    );
    setEditorComposing(edB, false);
    await waitFor(
      () =>
        canonicalDocumentDigest(edA.read.value()) ===
          canonicalDocumentDigest(edB.read.value()) &&
        paragraphText(edB.read.value(), 'p1')?.length ===
          beforeOverflowLen + overflowCount,
      10_000,
      'localSync separate-storage overflow resync convergence'
    );
    markReached('local-sync-overflow-resync');

    // Calibration: verify canonicalDocumentDigest distinguishes diverging docs.
    assertCalibration(
      'canonicalDocumentDigest-detects-divergence',
      'LAW-CONVERGE-DIGEST',
      () => {
        const d1 = canonicalDocumentDigest(edA.read.value());
        const mutated = structuredClone(edB.read.value()) as Record<
          string,
          unknown
        >;
        const first = (
          mutated.children as Array<{ children: Array<{ text: string }> }>
        )[0];

        first.children[0].text += 'DIVERGED';
        const d2 = canonicalDocumentDigest(mutated as never);

        assert.equal(d1, d2, 'LAW-CONVERGE-DIGEST');
      }
    );
  } finally {
    setEditorComposing(edB, false);
    edA.destroy();
    edB.destroy();
    await Promise.all([coordA.close(), coordB.close()]);
  }
};

// Runner

const main = async (): Promise<void> => {
  checkIntersectionInvariants();
  await checkSyncClientAdmissionAndConvergence();
  await checkLocalSyncCompositionAdmission();

  for (const label of [
    'intersection-disjoint-text',
    'intersection-self-and-ancestor',
    'intersection-sibling-index-shift',
    'intersection-multi-step-disjoint',
    'intersection-child-root-host',
    'intersection-record-sets',
    'intersection-fail-closed',
    'sync-disjoint-immediate',
    'sync-intersecting-held',
    'sync-concurrent-rebase-converge',
    'sync-remote-delete-kept',
    'sync-overflow-rejoin',
    'local-sync-disjoint-immediate',
    'local-sync-intersecting-held-pre-oplog',
    'local-sync-converge-no-echo',
    'local-sync-overflow-resync',
  ]) {
    assertReached(label, reached.has(label));
  }

  console.log(
    `[composing-gate-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${seed}, witnesses=${reached.size})`
  );
};

await main();
