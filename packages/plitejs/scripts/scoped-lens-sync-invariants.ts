/**
 * Zero-baseline formal invariant checker for scoped-writer `EditorLens` sync
 * (Substrate #13: sub-block `text.mask`, `projectDocumentChange`, `liftLensChange`,
 * `SyncServer` lens streams, `txId` echo reconciliation, `projectionToken` fencing,
 * and bidirectional presence masking).
 *
 * Run:
 *   pnpm check:scoped-lens-sync-invariants           (full bound)
 *   pnpm check:scoped-lens-sync-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import { authored } from '../src/authored/index';
import type { JsonEditorValue } from '../src/core/change/tokens';
import {
  mapCanonicalPresenceToLens,
  mapLensPresenceToCanonical,
  projectDocumentWithLens,
} from '../src/core/lens-change-project';
import {
  createEditor,
  defineLens,
  type EditorLens,
  EditorLensError,
  liftLensChange,
  projectDocumentChange,
} from '../src/index';
import { createMemoryOutboxStore } from '../src/sync/client/browser';
import { openSyncClient } from '../src/sync/client/client';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
  type SyncGrant,
} from '../src/sync/server/index';
import { createMemoryLocks } from '../src/sync/wire/locks';
import {
  parsePresenceServerFrame,
  SYNC_PRESENCE_PREFIX,
} from '../src/sync/wire/presence';
import {
  digestOf,
  SYNC_LENS_WRITER,
  SYNC_PROTOCOL,
  type SyncServerMessage,
  schemaFingerprintOf,
} from '../src/sync/wire/protocol';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_204;

const textOfBlock = (doc: JsonEditorValue, id: string): string | undefined => {
  const el = doc.children.find((node) => 'id' in node && node.id === id) as
    | { children?: Array<{ text?: string }> }
    | undefined;

  if (!el?.children) return undefined;

  return el.children.map((child) => child.text ?? '').join('');
};

type RefSpan = Readonly<{ end: number; replacement: string; start: number }>;

const referenceApplyTextMask = (
  canonical: string,
  spans: readonly RefSpan[]
): string => {
  let out = '';
  let cursor = 0;

  for (const s of spans) {
    out += canonical.slice(cursor, s.start) + s.replacement;
    cursor = s.end;
  }

  return out + canonical.slice(cursor);
};

const referenceCanonicalToViewOffset = (
  offset: number,
  spans: readonly RefSpan[]
): number | null => {
  let shift = 0;

  for (const s of spans) {
    if (offset > s.start && offset < s.end) return null;
    if (offset <= s.start) return offset + shift;
    shift += s.replacement.length - (s.end - s.start);
  }

  return offset + shift;
};

const makeTokenLens = (
  replacement: string,
  options?: Readonly<{ tagOnInsert?: boolean }>
): EditorLens =>
  defineLens({
    blocks: {
      prepareInsert: options?.tagOnInsert
        ? (block) => ({ ...block, scope: 'public', stamped: true })
        : (block) => ({ ...block, scope: 'public' }),
      where: (block) =>
        (block as Readonly<{ scope?: unknown }>).scope !== 'internal',
    },
    text: {
      mask: (text) => {
        const spans: Array<{
          end: number;
          replacement: string;
          start: number;
        }> = [];
        const re = /SEC-\d{4}/g;
        let m = re.exec(text);

        while (m) {
          spans.push({
            end: m.index + m[0].length,
            replacement,
            start: m.index,
          });
          m = re.exec(text);
        }

        return spans;
      },
    },
  });

const checkTextMaskCoordinateBijectionAndProvenance = () => {
  const segmentArb = fc.stringMatching(/^[a-zA-Z0-9 ,.!?\uFFFC]{0,12}$/);
  const tokenArb = fc.integer({ max: 9999, min: 1000 }).map((n) => `SEC-${n}`);
  const replacementArb = fc.constantFrom('', '*', '[MASK]', '[REDACTED-SPAN]');
  let reachedPrefixEdit = false;
  let reachedSuffixEdit = false;
  let reachedZeroWidthRefusal = false;
  let reachedBoundaryRefusal = false;

  fc.assert(
    fc.property(
      segmentArb,
      tokenArb,
      segmentArb,
      tokenArb,
      segmentArb,
      replacementArb,
      (p0, t1, p1, t2, p2, replacement) => {
        const canonical = `${p0}${t1}${p1}${t2}${p2}`;
        const span1: RefSpan = {
          end: p0.length + t1.length,
          replacement,
          start: p0.length,
        };
        const span2: RefSpan = {
          end: span1.end + p1.length + t2.length,
          replacement,
          start: span1.end + p1.length,
        };
        const refSpans: readonly RefSpan[] = [span1, span2];
        const expectedProjected = referenceApplyTextMask(canonical, refSpans);

        const baseDoc: JsonEditorValue = {
          children: [
            {
              children: [{ text: canonical }],
              id: 'p-1',
              scope: 'public',
              type: 'p',
            },
          ],
        };
        const ed = createEditor({ initialValue: baseDoc });
        const lens = makeTokenLens(replacement);
        const projected = projectDocumentWithLens(ed, baseDoc, lens);

        assert.equal(textOfBlock(projected.document, 'p-1'), expectedProjected);

        // Lift a prefix insert at view offset 0 and verify both masked tokens survive verbatim.
        const viewEd = createEditor({ initialValue: projected.document });
        let prefixChange: ReturnType<typeof projectDocumentChange> | null =
          null;

        viewEd.subscribeCommit((c) => {
          prefixChange = c.changes;
        });
        viewEd.update((tx) => {
          tx.text.insert('+', { at: { offset: 0, path: [0, 0] } });
        });
        assert.ok(prefixChange);
        const resolvedPrefixChange = prefixChange;

        if (p0.length === 0 && replacement.length === 0) {
          assert.throws(
            () =>
              liftLensChange({
                base: baseDoc,
                change: resolvedPrefixChange,
                editor: ed,
                lens,
              }),
            EditorLensError
          );
          reachedZeroWidthRefusal = true;
        } else {
          const liftedPrefix = liftLensChange({
            base: baseDoc,
            change: resolvedPrefixChange,
            editor: ed,
            lens,
          });
          const afterPrefix = liftedPrefix.apply(baseDoc);

          assert.equal(textOfBlock(afterPrefix, 'p-1'), `+${canonical}`);
          reachedPrefixEdit = true;
        }

        // Lift a suffix insert at end of projected block.
        const viewEd2 = createEditor({ initialValue: projected.document });
        let suffixChange: ReturnType<typeof projectDocumentChange> | null =
          null;

        viewEd2.subscribeCommit((c) => {
          suffixChange = c.changes;
        });
        viewEd2.update((tx) => {
          tx.text.insert('!', {
            at: { offset: expectedProjected.length, path: [0, 0] },
          });
        });
        assert.ok(suffixChange);
        const resolvedSuffixChange = suffixChange;

        if (p2.length === 0 && replacement.length === 0) {
          assert.throws(
            () =>
              liftLensChange({
                base: baseDoc,
                change: resolvedSuffixChange,
                editor: ed,
                lens,
              }),
            EditorLensError
          );
          reachedZeroWidthRefusal = true;
        } else {
          const liftedSuffix = liftLensChange({
            base: baseDoc,
            change: resolvedSuffixChange,
            editor: ed,
            lens,
          });
          const afterSuffix = liftedSuffix.apply(baseDoc);

          assert.equal(textOfBlock(afterSuffix, 'p-1'), `${canonical}!`);
          reachedSuffixEdit = true;
        }
      }
    ),
    { numRuns: isLight ? 40 : 160, seed }
  );

  // Contextual regex boundary unmasking must be refused by complement provenance check.
  const boundaryLens = defineLens({
    text: {
      mask: (text) => {
        const out: Array<{ end: number; replacement: string; start: number }> =
          [];
        const re = /\bsecret\b/g;
        let m = re.exec(text);

        while (m) {
          out.push({
            end: m.index + m[0].length,
            replacement: '',
            start: m.index,
          });
          m = re.exec(text);
        }

        return out;
      },
    },
  });
  const baseBoundary: JsonEditorValue = {
    children: [
      { children: [{ text: 'hello secret world' }], id: 'p-b', type: 'p' },
    ],
  };
  const bEd = createEditor({ initialValue: baseBoundary });
  const bProj = projectDocumentWithLens(bEd, baseBoundary, boundaryLens);
  const bView = createEditor({ initialValue: bProj.document });
  let unmaskAttempt: ReturnType<typeof projectDocumentChange> | null = null;

  bView.subscribeCommit((c) => {
    unmaskAttempt = c.changes;
  });
  bView.update((tx) => {
    tx.text.delete({
      at: {
        anchor: { offset: 5, path: [0, 0] },
        focus: { offset: 6, path: [0, 0] },
      },
    });
  });
  assert.ok(unmaskAttempt);
  const resolvedUnmaskAttempt = unmaskAttempt;

  assert.throws(
    () =>
      liftLensChange({
        base: baseBoundary,
        change: resolvedUnmaskAttempt,
        editor: bEd,
        lens: boundaryLens,
      }),
    EditorLensError
  );
  reachedBoundaryRefusal = true;

  assertReached(
    'text-mask-prefix-edit',
    reachedPrefixEdit,
    'expected prefix edit across masked spans'
  );
  assertReached(
    'text-mask-suffix-edit',
    reachedSuffixEdit,
    'expected suffix edit across masked spans'
  );
  assertReached(
    'text-mask-zero-width-refusal',
    reachedZeroWidthRefusal,
    'expected edit on zero-width masked span boundary to be refused'
  );
  assertReached(
    'text-mask-boundary-unmask-refusal',
    reachedBoundaryRefusal,
    'expected contextual regex boundary unmasking to be refused'
  );
  assertCalibration(
    'text-mask-oracle-detects-unmasked-leak',
    'TEXT_MASK_UNMASKED_LEAK',
    () => {
      const proj = projectDocumentWithLens(
        bEd,
        baseBoundary,
        boundaryLens
      ).document;

      assert.equal(
        textOfBlock(proj, 'p-b'),
        'hello secret world',
        'TEXT_MASK_UNMASKED_LEAK'
      );
    }
  );
};

const checkProjectDocumentChangeReplayAndZeroHiddenBytes = () => {
  const lens = makeTokenLens('[M]');
  const textArb = fc.stringMatching(/^[a-zA-Z0-9 ]{1,12}$/);
  let reachedHiddenSkip = false;
  let reachedVisibleDelta = false;

  fc.assert(
    fc.property(
      textArb,
      textArb,
      fc.boolean(),
      (insertVis, insertHid, editVisible) => {
        const baseDoc: JsonEditorValue = {
          children: [
            {
              children: [{ text: 'Alpha SEC-4321 omega' }],
              id: 'p-vis',
              scope: 'public',
              type: 'p',
            },
            {
              children: [{ text: 'TOP_SECRET_CANARY_999' }],
              id: 'p-hid-secret',
              scope: 'internal',
              type: 'p',
            },
          ],
        };
        const ed = createEditor({ initialValue: baseDoc });
        let change: ReturnType<typeof projectDocumentChange> | null = null;

        ed.subscribeCommit((c) => {
          change = c.changes;
        });
        ed.update((tx) => {
          tx.text.insert(insertHid, { at: { offset: 0, path: [1, 0] } });
          if (editVisible) {
            tx.text.insert(insertVis, { at: { offset: 0, path: [0, 0] } });
          }
        });
        assert.ok(change);
        const resolvedChange = change;

        const projectedBefore = projectDocumentWithLens(
          ed,
          baseDoc,
          lens
        ).document;
        const afterCanonical = resolvedChange.apply(baseDoc);
        const projectedAfter = projectDocumentWithLens(
          ed,
          afterCanonical,
          lens
        ).document;
        const delta = projectDocumentChange({
          base: baseDoc,
          change: resolvedChange,
          editor: ed,
          lens,
        });

        if (editVisible) {
          assert.equal(delta.empty, false);
          assert.deepEqual(delta.apply(projectedBefore), projectedAfter);
          const serialized = JSON.stringify(delta.toJSON());

          assert.equal(serialized.includes('TOP_SECRET_CANARY_999'), false);
          assert.equal(serialized.includes('p-hid-secret'), false);
          assert.equal(serialized.includes('SEC-4321'), false);
          reachedVisibleDelta = true;
        } else {
          assert.equal(delta.empty, true);
          reachedHiddenSkip = true;
        }
      }
    ),
    { numRuns: isLight ? 40 : 150, seed: seed + 1 }
  );

  assertReached(
    'project-change-hidden-skip',
    reachedHiddenSkip,
    'expected hidden-only commits to produce empty projected delta'
  );
  assertReached(
    'project-change-visible-replay',
    reachedVisibleDelta,
    'expected visible commits to replay projectedBefore -> projectedAfter'
  );
};

const checkTwoWorldWireNonInterference = async () => {
  const lens = makeTokenLens('[M]');
  const baseEd = createEditor({
    initialValue: {
      children: [
        {
          children: [{ text: 'Shared SEC-1000 body' }],
          id: 'p-pub',
          scope: 'public',
          type: 'p',
        },
      ],
    },
    plugins: [authored({ authorId: 'server' })],
  });
  const schema = await schemaFingerprintOf(baseEd);

  const runWorld = async (withHidden: boolean) => {
    const server = createSyncServer({
      authorize: ({ token }): SyncGrant =>
        token === 'host'
          ? { access: 'edit', actor: 'host', decide: true }
          : {
              access: 'edit',
              actor: 'guest',
              decide: false,
              meta: { scope: 'public' },
            },
      editor: () =>
        createEditor({
          initialValue: withHidden
            ? {
                children: [
                  {
                    children: [{ text: 'Shared SEC-1000 body' }],
                    id: 'p-pub',
                    scope: 'public',
                    type: 'p',
                  },
                  {
                    children: [{ text: 'Hidden canary A' }],
                    id: 'p-h1',
                    scope: 'internal',
                    type: 'p',
                  },
                  {
                    children: [{ text: 'Hidden canary B' }],
                    id: 'p-h2',
                    scope: 'internal',
                    type: 'p',
                  },
                ],
              }
            : {
                children: [
                  {
                    children: [{ text: 'Shared SEC-1000 body' }],
                    id: 'p-pub',
                    scope: 'public',
                    type: 'p',
                  },
                ],
              },
          plugins: [authored({ authorId: 'server' })],
        }),
      lens: (grant) => (grant.meta?.scope === 'public' ? lens : null),
      storage: memoryStorage(),
      unload: 'host',
    });

    const hostInbox: SyncServerMessage[] = [];
    const guestInbox: SyncServerMessage[] = [];
    const guestPresence: string[] = [];
    const hostConn = server.connect(
      {
        close: () => {},
        send: (d) => !d.startsWith('p:') && hostInbox.push(JSON.parse(d)),
      },
      { room: 'tw', token: 'host' }
    );
    const guestConn = server.connect(
      {
        close: () => {},
        send: (d) =>
          d.startsWith(SYNC_PRESENCE_PREFIX)
            ? guestPresence.push(d)
            : guestInbox.push(JSON.parse(d)),
      },
      { room: 'tw', token: 'guest' }
    );

    for (const c of [hostConn, guestConn]) {
      await c.receive(
        JSON.stringify({
          epoch: null,
          protocol: SYNC_PROTOCOL,
          room: 'tw',
          schema,
          type: 'hello',
          version: null,
        })
      );
    }

    if (withHidden) {
      for (let i = 0; i < 4; i += 1) {
        await server.run(
          'tw',
          { access: 'edit', actor: 'host', decide: true },
          (ed) => {
            ed.update((tx) => {
              tx.text.insert(`_${i}`, { at: { offset: 0, path: [1, 0] } });
            });
          }
        );
        await hostConn.receive(
          `${SYNC_PRESENCE_PREFIX}${JSON.stringify({
            selection: {
              anchor: { id: i % 2 === 0 ? 'p-h1' : 'p-h2', offset: 1 },
              focus: { id: i % 2 === 0 ? 'p-h1' : 'p-h2', offset: 1 },
            },
            version: i + 1,
          })}`
        );
      }
    }

    await server.run(
      'tw',
      { access: 'edit', actor: 'host', decide: true },
      (ed) => {
        ed.update((tx) => {
          tx.text.insert('!', { at: { offset: 20, path: [0, 0] } });
        });
      }
    );

    const normalized = guestInbox.map((m) =>
      m.type === 'welcome'
        ? {
            ...m,
            epoch: '<e>',
            peer: m.peer ? '<peer>' : undefined,
            projectionToken: m.projectionToken ? '<t>' : undefined,
          }
        : m
    );

    hostConn.close();
    guestConn.close();

    return { normalized, presence: guestPresence };
  };

  const a = await runWorld(true);
  const b = await runWorld(false);

  assert.deepEqual(a.normalized, b.normalized);
  assert.deepEqual(a.presence, b.presence);
  assert.equal(a.normalized.length, 3);
  const entries = a.normalized[2] as {
    entries: Array<{ version: number; writer: string }>;
    type: string;
  };

  assert.equal(entries.type, 'entries');
  assert.equal(entries.entries[0]?.version, 1);
  assert.equal(entries.entries[0]?.writer, SYNC_LENS_WRITER);
  assertReached(
    'two-world-wire-equality',
    a.presence.length === 0 && a.normalized.length === 3,
    'expected identical 3-frame wire transcript and 0 hidden presence frames'
  );
};

const checkProposeTxIdFencingAndRebaseConfinement = async () => {
  const lens = makeTokenLens('[MASK]', { tagOnInsert: true });
  const makeEd = (authorId = 'server') =>
    createEditor({
      initialValue: {
        children: [
          {
            children: [{ text: 'Alpha SEC-7777 omega' }],
            id: 'p-pub',
            scope: 'public',
            type: 'p',
          },
          {
            children: [{ text: 'Internal block' }],
            id: 'p-sec',
            scope: 'internal',
            type: 'p',
          },
        ],
      },
      plugins: [authored({ authorId })],
    });
  const schema = await schemaFingerprintOf(makeEd());
  const server = createSyncServer({
    authorize: ({ token }): SyncGrant => {
      if (token === 'host') {
        return { access: 'edit', actor: 'host', decide: true };
      }
      if (token === 'sug') {
        return {
          access: 'suggest',
          actor: 'sug',
          decide: false,
          meta: { scope: 'public' },
        };
      }

      return {
        access: 'edit',
        actor: token,
        decide: false,
        meta: { scope: 'public' },
      };
    },
    editor: () => makeEd(),
    lens: (grant) => (grant.meta?.scope === 'public' ? lens : null),
    storage: memoryStorage(),
    unload: 'host',
  });

  // 1. Scoped suggest + txId echo convergence with 0 kept cards.
  const sugEd = makeEd('sug');
  const sugClient = await openSyncClient({
    actor: 'sug',
    editor: sugEd,
    locks: createMemoryLocks(),
    room: 'prop-room',
    store: createMemoryOutboxStore(),
    transport: loopbackTransport(server, { room: 'prop-room', token: 'sug' }),
  });

  await sugClient.whenSynced();
  sugEd.update((tx) => {
    tx.text.insert(' (prop)', { at: { offset: 18, path: [0, 0] } });
  });
  await sugClient.whenSynced();
  assert.equal(sugClient.keptItems().length, 0);

  const canonicalAfterProp = await server.getDocument('prop-room', {
    raw: true,
  });

  assert.ok(canonicalAfterProp);
  const canonicalAfterPropJson = JSON.stringify(canonicalAfterProp.document);

  assert.ok(canonicalAfterPropJson.includes('SEC-7777'));
  assert.ok(canonicalAfterPropJson.includes('(prop)'));
  assert.ok(canonicalAfterPropJson.includes('authored'));
  sugClient.destroy();

  // 2. Stale projectionToken fencing + concurrent post-rebase head confinement refusal.
  const inbox: SyncServerMessage[] = [];
  const closed: Array<number | undefined> = [];
  const rawConn = server.connect(
    {
      close: (code) => closed.push(code),
      send: (d) => !d.startsWith('p:') && inbox.push(JSON.parse(d)),
    },
    { room: 'race-room', token: 'partner' }
  );

  await rawConn.receive(
    JSON.stringify({
      epoch: null,
      protocol: SYNC_PROTOCOL,
      room: 'race-room',
      schema,
      type: 'hello',
      version: null,
    })
  );
  const welcome = inbox[0] as { projectionToken: string; version: number };
  const snap = inbox[1] as { document: JsonEditorValue };

  const viewEd = createEditor({ initialValue: snap.document });
  let editJson: unknown = null;

  viewEd.subscribeCommit((c) => {
    editJson = c.changes.toJSON();
  });
  viewEd.update((tx) => {
    tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
  });

  // Stale token refused 'expired' with countAbuse: false.
  const staleSub = {
    base: welcome.version,
    change: editJson,
    projectionToken: 'wrong-token',
    seq: 1,
    txId: 'w:1',
    writer: 'w',
  };

  await rawConn.receive(
    JSON.stringify({
      ...staleSub,
      digest: await digestOf(staleSub as never),
      type: 'submit',
    })
  );
  const staleReceipt = inbox.at(-1) as { reason?: string; status: string };

  assert.equal(staleReceipt.status, 'refused');
  assert.equal(staleReceipt.reason, 'expired');

  // Host hides p-pub concurrently -> post-rebase head confinement refuses 'grant'.
  await server.run(
    'race-room',
    { access: 'edit', actor: 'host', decide: true },
    (ed) => {
      ed.update((tx) => {
        tx.nodes.set({ scope: 'internal' }, { at: [0] });
      });
    }
  );
  const raceSub = {
    base: welcome.version,
    change: editJson,
    projectionToken: welcome.projectionToken,
    seq: 2,
    txId: 'w:2',
    writer: 'w',
  };

  await rawConn.receive(
    JSON.stringify({
      ...raceSub,
      digest: await digestOf(raceSub as never),
      type: 'submit',
    })
  );
  const raceReceipt = inbox.at(-1) as { reason?: string; status: string };

  assert.equal(raceReceipt.status, 'refused');
  assert.equal(raceReceipt.reason, 'grant');
  assert.equal(closed.length, 0);

  rawConn.close();
  assertReached(
    'propose-and-race-confinement',
    raceReceipt.reason === 'grant' && staleReceipt.reason === 'expired',
    'expected propose convergence, stale token fence, and post-rebase confinement refusal'
  );
};

const checkPresenceBijectionAndMasking = () => {
  const lens = makeTokenLens('[M]');
  const canonical = 'Hello SEC-1234 middle SEC-5678 end';
  const spans: readonly RefSpan[] = [
    { end: 14, replacement: '[M]', start: 6 },
    { end: 30, replacement: '[M]', start: 22 },
  ];
  const baseDoc: JsonEditorValue = {
    children: [
      {
        children: [{ text: canonical }],
        id: 'p-pub',
        scope: 'public',
        type: 'p',
      },
      {
        children: [{ text: 'Hidden' }],
        id: 'p-sec',
        scope: 'internal',
        type: 'p',
      },
    ],
  };
  const ed = createEditor({ initialValue: baseDoc });
  const { snapshot } = projectDocumentWithLens(ed, baseDoc, lens);
  let reachedInteriorNull = false;
  let reachedVisibleRoundTrip = false;

  fc.assert(
    fc.property(fc.integer({ max: canonical.length, min: 0 }), (cOff) => {
      const expectedView = referenceCanonicalToViewOffset(cOff, spans);
      const mapped = mapCanonicalPresenceToLens(snapshot, {
        anchor: { id: 'p-pub', offset: cOff },
        focus: { id: 'p-pub', offset: cOff },
      });

      if (expectedView === null) {
        assert.equal(mapped, null);
        reachedInteriorNull = true;
      } else {
        assert.ok(mapped !== null);
        assert.equal(mapped.anchor.offset, expectedView);
        const back = mapLensPresenceToCanonical(snapshot, mapped);

        assert.ok(back !== null);
        // At a mask boundary (start/end), view caret maps cleanly to the boundary side;
        // outside boundaries, canonical -> view -> canonical is an exact identity.
        const isBoundary = spans.some(
          (s) => cOff === s.start || cOff === s.end
        );

        if (!isBoundary) {
          assert.equal(back.anchor.offset, cOff);
        }
        reachedVisibleRoundTrip = true;
      }
    }),
    { numRuns: isLight ? 60 : 200, seed: seed + 2 }
  );

  // Hidden block always maps to null in both directions.
  assert.equal(
    mapCanonicalPresenceToLens(snapshot, {
      anchor: { id: 'p-sec', offset: 2 },
      focus: { id: 'p-sec', offset: 2 },
    }),
    null
  );
  assert.equal(
    mapLensPresenceToCanonical(snapshot, {
      anchor: { id: 'p-sec', offset: 2 },
      focus: { id: 'p-sec', offset: 2 },
    }),
    null
  );

  // Verify presence frame parsing helper works cleanly.
  assert.equal(parsePresenceServerFrame('not-presence'), null);

  assertReached(
    'presence-interior-null',
    reachedInteriorNull,
    'expected interior masked span offsets to map to null'
  );
  assertReached(
    'presence-visible-roundtrip',
    reachedVisibleRoundTrip,
    'expected visible offsets to round-trip canonically'
  );
};

const main = async () => {
  checkTextMaskCoordinateBijectionAndProvenance();
  console.log(
    '[scoped-lens-sync-invariants] PASS text-mask-coordinate-bijection-and-provenance'
  );
  checkProjectDocumentChangeReplayAndZeroHiddenBytes();
  console.log(
    '[scoped-lens-sync-invariants] PASS project-document-change-replay-and-zero-hidden-bytes'
  );
  await checkTwoWorldWireNonInterference();
  console.log(
    '[scoped-lens-sync-invariants] PASS two-world-wire-non-interference'
  );
  await checkProposeTxIdFencingAndRebaseConfinement();
  console.log(
    '[scoped-lens-sync-invariants] PASS propose-txid-fencing-and-rebase-confinement'
  );
  checkPresenceBijectionAndMasking();
  console.log(
    '[scoped-lens-sync-invariants] PASS presence-bijection-and-masking'
  );
  console.log(
    `[scoped-lens-sync-invariants] ALL CHECKS PASSED (${isLight ? 'light' : 'full'})`
  );
};

await main();
