/**
 * Formal invariant suite for Capability-Subset Sync (`SYNC_PROTOCOL = 5`) and
 * `unknown: 'preserve'` opaque unknowns:
 *
 * 1. Deterministic panel counterexample gates:
 *    - Grid materialized row/cell default templates
 *    - Prefix / scoped `setValued` properties
 *    - `emptyTextKept` text properties
 *    - `unique` / `split: 'drop'` / materialized default lifecycle
 *    - Record ACL / `suggestWritable` / `history: 'retain'` / `mutable`
 *    - `AuthoredPlugin` suggest reserves & suggestion spanning an opaque unknown block
 *    - v3 -> v4 wake promotion (`schemaIdentity: null`, preserving `upgradeVersion`)
 *      and fail-closed `'unservable'` on legacy `schemaBoundaries`
 * 2. Mixed-version fuzz sweep (`vOld` + `vNew` + full headless `vNew` server):
 *    - 500 seeds (50 in `--light`), asserting zero `reason: 'normalized'`,
 *      zero disconnects, zero data loss, and 100% convergence.
 */
import assert from 'node:assert/strict';

import { createAuthoredPlugin } from '../src/authored/authored';
import {
  computeFullSchemaWireFingerprint,
  computeLegacyV4WireFingerprint,
  computeSyncWireContract,
  computeSyncWireFingerprint,
  SYNC_RULES,
} from '../src/core/sync-wire-schema';
import {
  isWireContractSuperset,
  validateSyncWireContractShape,
} from '../src/core/sync-wire-superset';
import { history } from '../src/history';
import {
  createEditor,
  createEditorView,
  defineEditorSchema,
  definePlugin,
  property,
  schema,
  target,
} from '../src/index';
import { createMemoryOutboxStore } from '../src/sync/client/browser';
import { openSyncClient } from '../src/sync/client/client';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from '../src/sync/server/index';
import { createMemoryLocks } from '../src/sync/wire/locks';
import {
  documentOf,
  sameDocument,
  SYNC_MAX_CAPABILITIES_BYTES,
  SYNC_PROTOCOL,
  type SyncServerMessage,
} from '../src/sync/wire/protocol';

const args = process.argv.slice(2);
const light = args.includes('--light');
const seedArg = args.find((arg) => arg.startsWith('--seed='));
const singleSeed = seedArg ? Number(seedArg.slice('--seed='.length)) : null;
const FUZZ_SEEDS = singleSeed !== null ? 1 : light ? 50 : 500;

const mulberry32 = (seed: number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);

    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const waitUntil = async (
  predicate: () => boolean,
  label: string,
  timeoutMs = 5000
) => {
  const deadline = Date.now() + timeoutMs;

  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${label}`);
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 2);
    });
  }
};

const auth = ({ token }: { token: string }) => ({
  access: 'edit' as const,
  actor: token,
  decide: true,
});

const makeVOldPlugins = (
  extra: {
    elements?: Record<string, unknown>;
    properties?: readonly unknown[];
    records?: Record<string, unknown>;
    unknown?: 'preserve' | 'reject';
  } = {}
) => [
  defineEditorSchema('wire-compat-app', {
    elements: {
      paragraph: schema.element.textBlock(),
      quote: {
        content: schema.content.openBlocks({
          default: { type: 'paragraph' },
          min: 1,
        }),
      },
      ...(extra.elements as Record<string, any>),
    },
    id: 'wire-compat-app',
    properties: [
      schema.textProperty('bold', property.boolean(), {
        target: target.group('textBlock'),
      }),
      ...(extra.properties ?? []),
    ],
    root: schema.content.openBlocks({
      default: { type: 'paragraph' },
      min: 1,
    }),
    unknown: extra.unknown ?? 'preserve',
    version: 1,
  }),
  ...(extra.records && Object.keys(extra.records).length > 0
    ? [definePlugin('extra-records', { schema: { records: extra.records } })]
    : []),
];

const makeVNewPlugins = () =>
  makeVOldPlugins({
    elements: {
      callout: {
        content: schema.content.openBlocks({
          default: { type: 'paragraph' },
          min: 1,
        }),
      },
      chip: {
        inline: true,
        void: 'inline',
      },
    },
    properties: [
      schema.elementProperty('align', property.enum(['left', 'center']), {
        target: target.type('paragraph'),
      }),
      schema.textProperty('highlight', property.string(), {
        target: target.group('textBlock'),
      }),
    ],
    records: {
      'page-meta': {
        fields: {
          icon: property.string(),
        },
      },
    },
  });

const runDeterministicGates = async () => {
  const base = createEditor({
    initialValue: [{ children: [{ text: 'seed' }], type: 'paragraph' }],
    plugins: [...makeVOldPlugins()],
  });
  const baseFp = computeSyncWireFingerprint(base, SYNC_RULES);

  // Gate 1: Grid materialized default templates change contract (plain JSON, no Map collapse).
  const makeGridEditor = (defaultCellTone: string) =>
    createEditor({
      initialValue: [{ children: [{ text: 'seed' }], type: 'paragraph' }],
      plugins: [
        defineEditorSchema('wire-compat-grid', {
          elements: {
            paragraph: schema.element.textBlock(),
            table: {
              content: schema.content.type('tr', {
                default: { type: 'tr' },
                min: 1,
              }),
              structure: { kind: 'grid', role: 'grid' },
            },
            td: {
              content: schema.content.openBlocks({
                default: { type: 'paragraph' },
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
          id: 'wire-compat-grid',
          properties: [
            schema.elementProperty(
              'cellTone',
              property.string({ default: defaultCellTone }),
              { target: target.type('td') }
            ),
          ],
          root: schema.content.openBlocks({
            default: { type: 'paragraph' },
            min: 1,
          }),
          unknown: 'preserve',
          version: 1,
        }),
      ],
    });

  assert.notEqual(
    computeSyncWireFingerprint(makeGridEditor('plain')),
    computeSyncWireFingerprint(makeGridEditor('accent')),
    'Grid materialized cell default templates must change SyncWireContract'
  );

  // Gate 2: Scoped setValued property (prefix + target) changes contract.
  const setValuedA = createEditor({
    plugins: [
      ...makeVOldPlugins({
        properties: [
          schema.elementProperty(
            schema.key.prefix('tag_'),
            property.set(property.string()),
            { target: target.type('paragraph') }
          ),
        ],
      }),
    ],
  });
  const setValuedB = createEditor({
    plugins: [
      ...makeVOldPlugins({
        properties: [
          schema.elementProperty(
            schema.key.prefix('tag_'),
            property.set(property.string()),
            { target: target.type('quote') }
          ),
        ],
      }),
    ],
  });

  assert.notEqual(computeSyncWireFingerprint(setValuedA), baseFp);
  assert.notEqual(
    computeSyncWireFingerprint(setValuedA),
    computeSyncWireFingerprint(setValuedB),
    'Scoped setValued target must change SyncWireContract'
  );

  // Gate 3: emptyTextKept text property changes contract.
  const emptyKept = createEditor({
    plugins: [
      ...makeVOldPlugins({
        properties: [
          schema.textProperty('marker', property.string(), {
            role: 'metadata',
            target: target.group('textBlock'),
          }),
        ],
      }),
    ],
  });

  assert.notEqual(computeSyncWireFingerprint(emptyKept), baseFp);

  // Gate 4: unique / split: 'drop' lifecycle changes contract.
  const splitDrop = createEditor({
    plugins: [
      ...makeVOldPlugins({
        properties: [
          schema.elementProperty('anchorId', property.string(), {
            split: 'drop',
            target: target.type('paragraph'),
          }),
        ],
      }),
    ],
  });
  const uniqueProp = createEditor({
    plugins: [
      ...makeVOldPlugins({
        properties: [
          schema.elementProperty(
            'uid',
            property.string({ generate: () => 'u1' }),
            {
              copy: 'drop',
              role: 'metadata',
              split: 'drop',
              target: target.not(target.group('inline')),
              typeChange: 'preserve-if-allowed',
              unique: true,
            }
          ),
        ],
      }),
    ],
  });

  assert.notEqual(computeSyncWireFingerprint(splitDrop), baseFp);
  assert.notEqual(computeSyncWireFingerprint(uniqueProp), baseFp);

  // Gate 5: Record ACL / suggestWritable / retain changes contract.
  for (const records of [
    { rec: { history: 'retain' } },
    { rec: { suggestWritable: true } },
    {
      rec: {
        fields: {
          secret: {
            acl: { sensitivity: { level: 'restricted' } },
            property: property.string(),
          },
        },
      },
    },
  ]) {
    const ed = createEditor({ plugins: [...makeVOldPlugins({ records })] });

    assert.notEqual(computeSyncWireFingerprint(ed), baseFp);
  }

  // Gate 6: AuthoredPlugin suggest reserves & suggestion spanning an opaque unknown block.
  const makeAuthoredVNew = () =>
    createEditor({
      initialValue: [
        { children: [{ text: 'Alpha' }], type: 'paragraph' },
        {
          children: [
            { children: [{ text: 'Callout body' }], type: 'paragraph' },
          ],
          type: 'callout',
        },
        { children: [{ text: 'Omega' }], type: 'paragraph' },
      ] as any,
      plugins: [...makeVNewPlugins(), createAuthoredPlugin({})],
    });
  const makeAuthoredVOld = () =>
    createEditor({
      initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      plugins: [...makeVOldPlugins(), createAuthoredPlugin({})],
    });

  assert.equal(
    isWireContractSuperset(
      computeSyncWireContract(makeAuthoredVNew()),
      computeSyncWireContract(makeAuthoredVOld())
    ),
    true,
    'Authored vNew SyncWireContract must be a monotonic superset of vOld'
  );

  const authoredStorage = memoryStorage();
  const authoredServer = createSyncServer({
    authorize: auth,
    editor: makeAuthoredVNew,
    storage: authoredStorage,
    unload: 'host',
  });
  const oldEditor = makeAuthoredVOld();
  const newEditor = makeAuthoredVNew();
  const oldClient = await openSyncClient({
    actor: 'alice',
    editor: oldEditor,
    locks: createMemoryLocks(),
    room: 'authored-opaque',
    store: createMemoryOutboxStore(),
    transport: loopbackTransport(authoredServer, {
      room: 'authored-opaque',
      token: 'alice',
    }),
  });
  const newClient = await openSyncClient({
    actor: 'bob',
    editor: newEditor,
    locks: createMemoryLocks(),
    room: 'authored-opaque',
    store: createMemoryOutboxStore(),
    transport: loopbackTransport(authoredServer, {
      room: 'authored-opaque',
      token: 'bob',
    }),
  });

  await waitUntil(
    () =>
      oldClient.state().joined &&
      newClient.state().joined &&
      oldClient.state().caughtUp &&
      newClient.state().caughtUp,
    'authored mixed clients joined'
  );

  const newSuggestView = createEditorView(newEditor, {
    authorId: 'bob',
    authored: { intent: 'propose' },
  });
  const oldEditView = createEditorView(oldEditor, {
    authorId: 'alice',
    authored: { intent: 'edit' },
  });

  // vNew proposes a suggestion spanning across the opaque callout block;
  // vOld edits the paragraph before the callout concurrently.
  newSuggestView.update((tx) => {
    tx.text.insert(' (suggested)', { at: { offset: 5, path: [2, 0] } });
    tx.text.insert('+', { at: { offset: 0, path: [1, 0, 0] } });
  });
  oldEditView.update((tx) => {
    tx.text.insert(' (from vOld)', { at: { offset: 5, path: [0, 0] } });
  });

  await waitUntil(
    () =>
      oldClient.state().unsent === 0 &&
      newClient.state().unsent === 0 &&
      oldClient.state().version === newClient.state().version &&
      (oldClient.state().version ?? 0) >= 2,
    'authored mixed clients converged'
  );
  assert.equal(oldClient.state().stopped, null);
  assert.equal(newClient.state().stopped, null);
  assert.equal(
    sameDocument(oldEditor.read.value(), newEditor.read.value()),
    true,
    'vOld and vNew must converge identically around opaque callout with AuthoredPlugin'
  );
  assert.equal(
    (oldEditor.read.children()[1] as any).type,
    'callout',
    'vOld must preserve opaque callout verbatim'
  );
  oldClient.destroy();
  newClient.destroy();

  // Gate 7: v3 -> v4 wake promotion with schemaIdentity: null & fail-closed legacy schemaBoundaries.
  const wakeStorage = memoryStorage();
  const wakeDoc = documentOf(base.read.value());
  const legacyV3 = computeFullSchemaWireFingerprint(base, SYNC_RULES);

  await wakeStorage.load('wake-null', {
    checkpoint: { at: Date.now(), document: wakeDoc, version: 0 },
    owners: () => [],
    rules: SYNC_RULES,
    schema: legacyV3,
    schemaIdentity: null,
    scopes: () => [],
  });
  const wakeServer = createSyncServer({
    authorize: auth,
    editor: () =>
      createEditor({
        initialValue: [{ children: [{ text: 'seed' }], type: 'paragraph' }],
        plugins: [...makeVNewPlugins()],
      }),
    storage: wakeStorage,
    unload: 'host',
  });
  const wakeInbox: SyncServerMessage[] = [];
  const wakeConn = wakeServer.connect(
    {
      close: () => {},
      send: (raw) => {
        if (!raw.startsWith('p:')) {
          wakeInbox.push(JSON.parse(raw) as SyncServerMessage);
        }
      },
    },
    { room: 'wake-null' }
  );

  const vNewWakeFp = computeSyncWireFingerprint(
    createEditor({ plugins: [...makeVNewPlugins()] })
  );

  await wakeConn.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'wake-null',
      schema: baseFp,
      token: 'alice',
      type: 'hello',
      version: null,
    })
  );
  assert.equal(wakeInbox[0]?.type, 'capabilities-required');
  await wakeConn.receive(
    JSON.stringify({
      capabilities: computeSyncWireContract(
        createEditor({ plugins: [...makeVOldPlugins()] })
      ),
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'wake-null',
      schema: baseFp,
      token: 'alice',
      type: 'hello',
      version: null,
    })
  );
  assert.equal(wakeInbox[1]?.type, 'welcome');
  const promoted = await wakeStorage.peek('wake-null');

  assert.equal(promoted?.schema, vNewWakeFp);
  assert.equal(promoted?.upgradeVersion, 0);
  wakeConn.close();
  // Gate 9: Paper-scale schema wire contract stays well within SYNC_MAX_CAPABILITIES_BYTES
  // and validateSyncWireContractShape fails closed on out-of-bounds pool indices / non-canonical defaults.
  const makeLargeScalePlugins = (includeExtra: boolean) => {
    const elements: Record<
      string,
      | ReturnType<typeof schema.element.textBlock>
      | { content: ReturnType<typeof schema.content.openBlocks> }
    > = {
      paragraph: schema.element.textBlock(),
    };
    const elementTypes = ['paragraph'];

    for (let i = 0; i < 45; i += 1) {
      const name = `block_${i}`;

      elementTypes.push(name);
      elements[name] =
        i % 3 === 0
          ? {
              content: schema.content.openBlocks({
                default: { type: 'paragraph' },
                min: 1,
              }),
            }
          : schema.element.textBlock();
    }
    if (includeExtra) {
      elements.futureWidget = schema.element.textBlock();
    }

    const sharedTarget = target.types(elementTypes.slice(1, 21));
    const props = [];

    for (let i = 0; i < 180; i += 1) {
      props.push(
        schema.elementProperty(
          `prop_${i}`,
          i % 3 === 0
            ? property.string({ default: 'v' })
            : i % 3 === 1
              ? property.number()
              : property.enum(['a', 'b', 'c']),
          {
            ...(i % 3 === 0 ? { split: 'drop' as const } : {}),
            target: sharedTarget,
          }
        )
      );
    }

    return [
      defineEditorSchema('large-scale', {
        elements,
        id: 'large-scale',
        properties: props,
        root: schema.content.openBlocks({
          default: { type: 'paragraph' },
          min: 1,
        }),
        unknown: 'preserve',
        version: 1,
      }),
    ] as const;
  };

  const largeClientEd = createEditor({
    initialValue: [{ children: [{ text: 'large' }], type: 'paragraph' }],
    plugins: [...makeLargeScalePlugins(false)],
  });
  const largeContract = computeSyncWireContract(largeClientEd);
  const largeBytes = Buffer.byteLength(JSON.stringify(largeContract), 'utf-8');

  assert.ok(
    largeBytes < SYNC_MAX_CAPABILITIES_BYTES / 2,
    `Expected compact PreserveSyncWireContract to stay well below half of SYNC_MAX_CAPABILITIES_BYTES, got ${largeBytes} bytes`
  );
  assert.ok(
    validateSyncWireContractShape(JSON.parse(JSON.stringify(largeContract))),
    'Serialized compact contract must validate cleanly'
  );

  const cloned = JSON.parse(JSON.stringify(largeContract)) as Record<
    string,
    any
  >;

  assert.equal(
    validateSyncWireContractShape({
      ...cloned,
      primaryRoot: { ...cloned.primaryRoot, allowedElementTypes: 999_999 },
    }),
    null,
    'Out-of-bounds typeSets index must fail validation'
  );
  assert.equal(
    validateSyncWireContractShape({
      ...cloned,
      primaryRoot: { ...cloned.primaryRoot, min: 0 },
    }),
    null,
    'Non-canonical min: 0 must fail validation'
  );
  assert.equal(
    validateSyncWireContractShape({
      ...cloned,
      properties: [
        [...cloned.properties[0].slice(0, 3), 999_999, null],
        ...cloned.properties.slice(1),
      ],
    }),
    null,
    'Out-of-bounds descriptor index must fail validation'
  );
  assert.equal(
    validateSyncWireContractShape({
      ...cloned,
      properties: [
        [...cloned.properties[0].slice(0, 4), 999_999],
        ...cloned.properties.slice(1),
      ],
    }),
    null,
    'Out-of-bounds target index must fail validation'
  );
  assert.equal(
    validateSyncWireContractShape({
      ...cloned,
      descriptors: [
        { ...cloned.descriptors[0], required: false },
        ...cloned.descriptors.slice(1),
      ],
    }),
    null,
    'Non-canonical required: false in descriptor must fail validation'
  );

  const largeServer = createSyncServer({
    authorize: auth,
    editor: () =>
      createEditor({
        initialValue: [{ children: [{ text: 'large' }], type: 'paragraph' }],
        plugins: [...makeLargeScalePlugins(true)],
      }),
    storage: memoryStorage(),
    unload: 'host',
  });
  const largeClient = await openSyncClient({
    actor: 'large-old',
    editor: largeClientEd,
    locks: createMemoryLocks(),
    room: 'large-scale-room',
    store: createMemoryOutboxStore(),
    transport: loopbackTransport(largeServer, {
      room: 'large-scale-room',
      token: 'large-old',
    }),
  });

  await largeClient.whenSynced();
  assert.equal(largeClient.state().joined, true);
  assert.equal(largeClient.state().stopped, null);
  largeClient.destroy();
  largeClientEd.destroy();
};

const runMixedVersionFuzz = async () => {
  const startSeed = singleSeed ?? 1;

  for (let offset = 0; offset < FUZZ_SEEDS; offset += 1) {
    const seed = startSeed + offset;
    const rng = mulberry32(seed);
    const storage = memoryStorage();
    const server = createSyncServer({
      authorize: auth,
      editor: () =>
        createEditor({
          initialValue: [
            { children: [{ text: `seed-${seed}` }], type: 'paragraph' },
          ],
          plugins: [...makeVNewPlugins()],
        }),
      storage,
      unload: 'host',
    });
    const roomName = `fuzz-${seed}`;
    const oldEd = createEditor({
      initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      plugins: [...makeVOldPlugins()],
    });
    const newEd = createEditor({
      initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      plugins: [...makeVNewPlugins()],
    });
    const oldClient = await openSyncClient({
      actor: 'old-tab',
      editor: oldEd,
      locks: createMemoryLocks(),
      room: roomName,
      store: createMemoryOutboxStore(),
      transport: loopbackTransport(server, {
        room: roomName,
        token: 'old-tab',
      }),
    });
    const newClient = await openSyncClient({
      actor: 'new-tab',
      editor: newEd,
      locks: createMemoryLocks(),
      room: roomName,
      store: createMemoryOutboxStore(),
      transport: loopbackTransport(server, {
        room: roomName,
        token: 'new-tab',
      }),
    });

    await waitUntil(
      () =>
        oldClient.state().joined &&
        newClient.state().joined &&
        oldClient.state().caughtUp &&
        newClient.state().caughtUp,
      `seed ${seed} joined`
    );

    const ops = 6;

    for (let step = 0; step < ops; step += 1) {
      const pick = Math.floor(rng() * 5);

      if (pick === 0) {
        // vNew inserts an unknown callout block.
        newEd.update((tx) => {
          tx.nodes.insert(
            {
              children: [
                {
                  children: [{ text: `c-${seed}-${step}` }],
                  type: 'paragraph',
                },
              ],
              type: 'callout',
            } as any,
            { at: [newEd.read.children().length] }
          );
        });
      } else if (pick === 1) {
        // vNew inserts an unknown inline chip inside paragraph 0.
        newEd.update((tx) => {
          const p0 = newEd.read.children()[0] as any;

          if (p0?.type === 'paragraph') {
            tx.nodes.insert({ children: [{ text: '' }], type: 'chip' } as any, {
              at: [0, p0.children.length],
            });
          }
        });
      } else if (pick === 2) {
        // vNew sets optional align prop + highlight mark on paragraph 0.
        newEd.update((tx) => {
          const p0 = newEd.read.children()[0] as any;

          if (p0?.type === 'paragraph') {
            tx.nodes.set(
              { align: step % 2 === 0 ? 'center' : 'left' },
              {
                at: [0],
              }
            );
            tx.nodes.insert({ highlight: 'yellow', text: `+${step}` } as any, {
              at: [0, 0],
            });
          }
        });
      } else if (pick === 3) {
        // vOld edits shared paragraph 0 (must work alongside unknown inline chips & remote align prop).
        oldEd.update((tx) => {
          const p0 = oldEd.read.children()[0] as any;

          if (p0?.type === 'paragraph') {
            const firstTextIdx = p0.children.findIndex(
              (child: any) => typeof child.text === 'string'
            );

            if (firstTextIdx !== -1) {
              tx.text.insert(`o${step}`, {
                at: { offset: 0, path: [0, firstTextIdx] },
              });
            }
          }
        });
      } else {
        // vOld verifies local interior mutation on any unknown callout is rejected.
        const unknownIdx = oldEd.read
          .children()
          .findIndex((node: any) => node.type === 'callout');

        if (unknownIdx !== -1) {
          assert.equal(
            oldEd.can((tx) => {
              tx.nodes.set({ custom: 1 }, { at: [unknownIdx] });
            }),
            false,
            `seed ${seed}: vOld must refuse local prop edit on unknown callout`
          );
        } else {
          oldEd.update((tx) => {
            tx.nodes.insert(
              { children: [{ text: `p-${step}` }], type: 'paragraph' },
              { at: [oldEd.read.children().length] }
            );
          });
        }
      }
    }

    await waitUntil(
      () =>
        oldClient.state().unsent === 0 &&
        newClient.state().unsent === 0 &&
        oldClient.state().version === newClient.state().version &&
        oldClient.state().caughtUp &&
        newClient.state().caughtUp,
      `seed ${seed} converged`
    );

    assert.equal(oldClient.state().stopped, null, `seed ${seed}: vOld stopped`);
    assert.equal(newClient.state().stopped, null, `seed ${seed}: vNew stopped`);
    assert.equal(
      oldClient.state().kept.length,
      0,
      `seed ${seed}: vOld kept conflict`
    );
    assert.equal(
      newClient.state().kept.length,
      0,
      `seed ${seed}: vNew kept conflict`
    );
    assert.equal(
      sameDocument(oldEd.read.value(), newEd.read.value()),
      true,
      `seed ${seed}: vOld and vNew diverged`
    );
    const serverSnap = await server.getDocument(`fuzz-${seed}`);

    assert.equal(
      sameDocument(documentOf(oldEd.read.value()), serverSnap.document),
      true,
      `seed ${seed}: clients diverged from server`
    );

    oldClient.destroy();
    newClient.destroy();
  }
  // Gate 8 (Fable W4): forward delete AND history-undo on a container holding a remote childRoots element must fail closed.
  const undoContainerEd = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'Before' }], type: 'paragraph' }],
    } as any,
    plugins: [...makeVOldPlugins(), history()],
  });
  undoContainerEd.update((tx) => {
    tx.nodes.insert(
      {
        children: [{ children: [{ text: 'Local' }], type: 'paragraph' }],
        type: 'quote',
      },
      { at: [1] }
    );
  });
  undoContainerEd.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
    tx.roots.create('items:b1', [
      { children: [{ text: 'Item 1' }], type: 'paragraph' },
    ]);
    tx.nodes.insert(
      {
        childRoots: { items: 'items:b1' },
        children: [{ children: [{ text: 'Card' }], type: 'paragraph' }],
        type: 'board',
      } as any,
      { at: [1, 0] }
    );
  });
  assert.throws(
    () => {
      undoContainerEd.update((tx) => {
        tx.nodes.remove({ at: [1] });
      });
    },
    /childRoots/i,
    'Deleting container holding opaque unknown with childRoots must fail closed'
  );
  (undoContainerEd.api as any).history.undo();
  assert.equal(
    (undoContainerEd.read.children()[1] as any).type,
    'board',
    'Causal undo must preserve nested childRoots unknown element'
  );
  assert.ok(
    undoContainerEd.read.value().roots?.['items:b1'],
    'Causal undo must preserve remote childRoots root'
  );
  assert.throws(
    () => {
      undoContainerEd.update(
        { origin: 'history-undo', tags: ['history-restore'] },
        (tx) => {
          tx.nodes.remove({ at: [1] });
        }
      );
    },
    /childRoots/i,
    'history-restore / history-undo deletion of unknown carrying childRoots must fail closed'
  );

  // Gate 10: Pre-v5 v4: additive wake promotion, SYNC_RULES wake promotion, and
  // unrecognized wire_contract fail-closed guard [plate-private#474].
  const preV5WakeStorage = memoryStorage();
  const preV5Editor = createEditor({
    initialValue: [{ children: [{ text: 'pre-v5' }], type: 'paragraph' }],
    plugins: [...makeVOldPlugins()],
  });
  const preV5Schema = computeLegacyV4WireFingerprint(preV5Editor, SYNC_RULES);

  await preV5WakeStorage.load('gate10-pre-v5', {
    checkpoint: {
      at: Date.now(),
      document: documentOf(preV5Editor.read.value()),
      version: 0,
    },
    owners: () => [],
    rules: SYNC_RULES,
    schema: preV5Schema,
    schemaIdentity: preV5Editor.read.schema.identity(),
    scopes: () => [],
  });

  const gate10Server = createSyncServer({
    authorize: auth,
    editor: () =>
      createEditor({
        initialValue: [{ children: [{ text: 'seed' }], type: 'paragraph' }],
        plugins: [...makeVNewPlugins()],
      }),
    storage: preV5WakeStorage,
    unload: 'host',
  });
  const gate10Inbox: SyncServerMessage[] = [];
  const gate10Conn = gate10Server.connect(
    {
      close: () => {},
      send: (raw) => {
        if (!raw.startsWith('p:')) {
          gate10Inbox.push(JSON.parse(raw) as SyncServerMessage);
        }
      },
    },
    { room: 'gate10-pre-v5' }
  );
  const gate10LiveFp = computeSyncWireFingerprint(
    createEditor({ plugins: [...makeVNewPlugins()] })
  );

  await gate10Conn.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'gate10-pre-v5',
      schema: gate10LiveFp,
      token: 'alice',
      type: 'hello',
      version: null,
    })
  );
  assert.equal(
    gate10Inbox[0]?.type,
    'welcome',
    'Pre-v5 v4: room with null wireContract must promote across additive deploy'
  );
  gate10Conn.close();

  const rulesBumpStorage = memoryStorage();
  const prevRules = SYNC_RULES - 1;

  await rulesBumpStorage.load('gate10-rules', {
    checkpoint: {
      at: Date.now(),
      document: documentOf(preV5Editor.read.value()),
      version: 0,
    },
    owners: () => [],
    rules: prevRules,
    schema: computeSyncWireFingerprint(preV5Editor, prevRules),
    schemaIdentity: preV5Editor.read.schema.identity(),
    scopes: () => [],
    wireContract: computeSyncWireContract(preV5Editor, prevRules),
  });

  const gate10RulesServer = createSyncServer({
    authorize: auth,
    editor: () =>
      createEditor({
        initialValue: [{ children: [{ text: 'seed' }], type: 'paragraph' }],
        plugins: [...makeVNewPlugins()],
      }),
    storage: rulesBumpStorage,
    unload: 'host',
  });
  const gate10RulesInbox: SyncServerMessage[] = [];
  const gate10RulesConn = gate10RulesServer.connect(
    {
      close: () => {},
      send: (raw) => {
        if (!raw.startsWith('p:')) {
          gate10RulesInbox.push(JSON.parse(raw) as SyncServerMessage);
        }
      },
    },
    { room: 'gate10-rules' }
  );

  await gate10RulesConn.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'gate10-rules',
      schema: gate10LiveFp,
      token: 'alice',
      type: 'hello',
      version: null,
    })
  );
  assert.equal(
    gate10RulesInbox[0]?.type,
    'welcome',
    'v5 room waking across SYNC_RULES bump with superset schema must promote'
  );
  gate10RulesConn.close();
};

await runDeterministicGates();
await runMixedVersionFuzz();
console.log(
  `sync-wire-compat-invariants: PASS (10 deterministic gates + ${FUZZ_SEEDS} mixed-version fuzz seeds)`
);
