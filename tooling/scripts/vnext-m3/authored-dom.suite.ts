import { GlobalRegistrator } from '@happy-dom/global-registrator';

import {
  AuthoredPlugin,
  projectAuthoredDocument,
} from '../../../packages/platejs/src/vnext/authored/index';
import {
  createEditor,
  createKit,
  type DocumentValue,
} from '../../../packages/platejs/src/vnext/core/index';
import { mountEditor } from '../../../packages/platejs/src/vnext/dom/index';
import { ParagraphPlugin } from '../../../packages/platejs/src/vnext/features/basic/index';
import { HistoryPlugin } from '../../../packages/platejs/src/vnext/history/index';
import { createSensitivityLens } from '../../../packages/platejs/src/vnext/lens/index';
import {
  SYNC_CAPABILITY_ID,
  type SyncControllerApi,
  SyncPlugin,
} from '../../../packages/platejs/src/vnext/sync/index';
import { assert, p, type SuiteCases, textOf } from './helpers';

export const authoredReviewDomTests: SuiteCases = [
  [
    'projectAuthoredDocument resolves records.suggestions, inline authored/suggestion_* marks, overlapping deletes, and strips authored-* records',
    () => {
      const doc: DocumentValue = {
        children: [
          p('Hello world'),
          {
            children: [
              { text: 'Keep ' },
              {
                authored: [{ id: 'a1', kind: 'insert' }],
                text: 'PENDING_INSERT',
              },
              { text: ' ' },
              {
                suggestion: true,
                suggestion_s1: { type: 'insert' },
                text: 'LEGACY_SUG',
              },
              {
                authored: [{ id: 'a2', kind: 'delete' }],
                text: ' OLD_DEL',
              },
            ],
            type: 'paragraph',
          },
          p('abcdef'),
        ],
        records: {
          'authored-contexts': { ctx1: { summary: 'strip me' } },
          comments: { c1: { text: 'keep me' } },
          suggestions: {
            d1: {
              authorId: 'alice',
              createdAt: 4,
              id: 'd1',
              kind: 'delete',
              offset: 0,
              path: [2, 0],
              text: 'abc',
            },
            d2: {
              authorId: 'bob',
              createdAt: 5,
              id: 'd2',
              kind: 'delete',
              offset: 2,
              path: [2, 0],
              text: 'cde',
            },
            s1: {
              authorId: 'alice',
              createdAt: 1,
              id: 's1',
              kind: 'insert',
              offset: 5,
              path: [0, 0],
              text: ' brave',
            },
            s2: {
              authorId: 'bob',
              createdAt: 2,
              id: 's2',
              kind: 'insert',
              offset: 11,
              path: [0, 0],
              text: '!',
            },
            s3: {
              authorId: 'alice',
              createdAt: 3,
              id: 's3',
              kind: 'delete',
              offset: 0,
              path: [0, 0],
              root: 'notes',
              text: 'Old ',
            },
          },
        },
        roots: {
          notes: [p('Old note')],
        },
      };

      const accepted = projectAuthoredDocument(doc, { projection: 'accepted' });
      const proposed = projectAuthoredDocument(doc, { projection: 'proposed' });

      assert(
        accepted.ok && accepted.pending === 8,
        `Unexpected accepted pending count: ${accepted.pending}`
      );
      assert(
        proposed.ok && proposed.pending === 8,
        `Unexpected proposed pending count: ${proposed.pending}`
      );
      const acceptedText = textOf(accepted.document);
      const proposedText = textOf(proposed.document);
      assert(
        !acceptedText.includes('PENDING_INSERT') &&
          !acceptedText.includes('LEGACY_SUG') &&
          acceptedText.includes('OLD_DEL') &&
          acceptedText.startsWith('Hello world\n') &&
          acceptedText.endsWith('\nabcdef'),
        `Accepted projection leaked inline pending inserts: "${acceptedText}"`
      );
      assert(
        proposedText.includes('PENDING_INSERT') &&
          proposedText.includes('LEGACY_SUG') &&
          !proposedText.includes('OLD_DEL') &&
          proposedText.startsWith('Hello brave world!\n') &&
          proposedText.endsWith('\nf'),
        `Proposed projection or overlapping deletes wrong: "${proposedText}"`
      );
      assert(
        textOf({ children: accepted.document.roots?.notes ?? [] }) ===
          'Old note' &&
          textOf({ children: proposed.document.roots?.notes ?? [] }) === 'note',
        'Named root suggestion projection failed'
      );
      assert(
        accepted.document.records?.suggestions === undefined &&
          accepted.document.records?.['authored-contexts'] === undefined &&
          accepted.document.records?.comments !== undefined,
        'Projected doc should strip suggestions and authored-* while preserving comments'
      );
      assert(
        textOf(doc).startsWith('Hello world\n') &&
          doc.records?.suggestions !== undefined,
        'projectAuthoredDocument mutated input document'
      );
    },
  ],
  [
    'suggesting mode confines non-text ops, avoids hydrated ID collision, respects LensPlugin in api.project, and remaps sequential inserts & overlapping deletes',
    () => {
      const sensLens = createSensitivityLens({
        name: 'redact-secret',
        pattern: /TOPSECRET/,
        replacement: '[MASKED]',
      });
      const ed = createEditor(
        createKit([
          ParagraphPlugin,
          AuthoredPlugin.configure({
            mode: 'suggesting',
            viewMode: 'proposed',
          }),
          sensLens.plugin,
        ]),
        {
          children: [p('Hello TOPSECRET')],
          records: {
            suggestions: {
              sug_alice_1: {
                authorId: 'alice',
                createdAt: 1,
                id: 'sug_alice_1',
                kind: 'insert',
                offset: 5,
                path: [0, 0],
                text: ' EXISTING',
              },
            },
          },
        },
        { userId: 'alice' }
      );
      const { api } = AuthoredPlugin.of(ed);

      // Confine createRoot, splitLeaf, setMeta, setRecord in suggesting mode
      ed.tx((tx) => {
        tx.createRoot('hacked', [p('evil')]);
        tx.splitLeaf([0, 0], 2);
        tx.setMeta({ pwned: true });
        tx.setRecord('comments', 'c1', { hacked: true });
      });
      assert(
        ed.read.value().roots?.hacked === undefined &&
          ed.read.value().meta?.pwned === undefined &&
          ed.read.value().records?.comments === undefined &&
          (ed.read.value().children[0] as { children: unknown[] }).children
            .length === 1,
        'Suggesting mode failed to confine createRoot/splitLeaf/setMeta/setRecord'
      );

      // Hydrated sug_alice_1 MUST NOT be overwritten on next insert by alice
      ed.tx((tx) => tx.insertText([0, 0], 0, 'A'));
      ed.tx((tx) => tx.insertText([0, 0], 1, 'B'));
      const sugs = api.getSuggestions();
      assert(
        sugs.some((s) => s.id === 'sug_alice_1' && s.text === ' EXISTING') &&
          sugs.length === 3,
        `Hydrated sug_alice_1 collided: ${JSON.stringify(sugs)}`
      );

      // AuthoredPlugin.api.project MUST respect LensPlugin redaction
      const projected = api.project('proposed');
      assert(
        !textOf(projected).includes('TOPSECRET') &&
          textOf(projected).includes('[MASKED]'),
        `AuthoredPlugin.api.project leaked secret past LensPlugin: "${textOf(projected)}"`
      );

      // Overlapping deletes: accepting d1 ('lo ') must shrink d2 ('lo wo') to 'wo'
      const ed2 = createEditor(
        createKit([
          ParagraphPlugin,
          AuthoredPlugin.configure({ mode: 'editing', viewMode: 'raw' }),
        ]),
        {
          children: [p('Hello world')],
          records: {
            suggestions: {
              d1: {
                authorId: 'a',
                createdAt: 1,
                id: 'd1',
                kind: 'delete',
                offset: 3,
                path: [0, 0],
                text: 'lo ',
              },
              d2: {
                authorId: 'b',
                createdAt: 2,
                id: 'd2',
                kind: 'delete',
                offset: 3,
                path: [0, 0],
                text: 'lo wo',
              },
            },
          },
        }
      );
      const api2 = AuthoredPlugin.of(ed2).api;
      assert(api2.acceptSuggestion('d1'), 'Accepting d1 failed');
      const rem = api2.getSuggestions();
      assert(
        rem.length === 1 && rem[0].id === 'd2' && rem[0].text === 'wo',
        `Overlapping delete d2 did not remap text: ${JSON.stringify(rem)}`
      );
      assert(api2.acceptSuggestion('d2'), 'Accepting remapped d2 failed');
      assert(
        textOf(ed2.read.value()) === 'Helrld',
        `Unexpected text after overlapping deletes: "${textOf(ed2.read.value())}"`
      );
    },
  ],
  [
    'suggesting mode remaps anchors across edits, undo restores deleted block WITH its suggestion, and sync:remote emits zero spurious outbound envelopes',
    () => {
      const ed = createEditor(
        createKit([
          ParagraphPlugin,
          HistoryPlugin,
          SyncPlugin.configure({ actorId: 'peer-b' }),
          AuthoredPlugin.configure({
            mode: 'suggesting',
            viewMode: 'proposed',
          }),
        ]),
        { children: [p('First'), p('Second')] }
      );
      const { api } = AuthoredPlugin.of(ed);
      const syncApi = ed
        .getSession()
        .capabilityInstances.get(SYNC_CAPABILITY_ID)?.api as SyncControllerApi;

      ed.tx((tx) => tx.insertText([0, 0], 5, ' edited'));
      assert(api.getSuggestions().length === 1, 'Expected 1 suggestion');

      api.setMode('editing');
      ed.tx((tx) => tx.removeNodes([], 0, 1));
      assert(
        api.getSuggestions().length === 0,
        'Orphaned suggestion was not pruned'
      );

      assert(HistoryPlugin.of(ed).do.undo(), 'History undo failed');
      assert(
        ed.read.value().children.length === 2 &&
          api.getSuggestions().length === 1,
        `Undo failed to restore block+suggestion: blocks=${ed.read.value().children.length}, sugs=${api.getSuggestions().length}`
      );

      const beforePending = syncApi.getPendingOutbound().length;
      syncApi.applyRemoteEnvelope({
        actorId: 'peer-a',
        baseRevision: 0,
        clientSeq: 1,
        revision: 1,
        steps: [
          {
            index: 0,
            insert: [p('Remote Intro')],
            kind: 'spliceChildren',
            path: [],
            removed: [],
          },
        ],
        timestamp: 10,
        version: 4,
      });
      const afterPending = syncApi.getPendingOutbound().length;
      assert(
        afterPending === beforePending,
        `sync:remote prepend queued ${afterPending - beforePending} spurious outbound sync envelope(s)`
      );
    },
  ],
  [
    'DOM reconciler stays in sync across suggesting, viewMode switches, prepend, and accept/reject without leaking Happy DOM globals',
    async () => {
      const registeredHere = globalThis.document === undefined;
      if (registeredHere) GlobalRegistrator.register();
      try {
        const ed = createEditor(
          createKit([
            ParagraphPlugin,
            AuthoredPlugin.configure({
              mode: 'suggesting',
              viewMode: 'proposed',
            }),
          ]),
          { children: [p('Z')] }
        );
        const { api } = AuthoredPlugin.of(ed);

        const host = document.createElement('div');
        document.body.appendChild(host);
        const mounted = mountEditor(host, ed);

        const readDomText = (): string => host.textContent ?? '';
        try {
          assert(
            readDomText() === 'Z',
            `Initial DOM wrong: "${readDomText()}"`
          );

          ed.tx((tx) => tx.insertText([0, 0], 0, 'X'));
          assert(
            readDomText() === 'XZ',
            `DOM stayed stale after suggestion in proposed mode: "${readDomText()}"`
          );

          api.setViewMode('accepted');
          assert(
            readDomText() === 'Z',
            `DOM stayed stale after switching to accepted mode: "${readDomText()}"`
          );

          api.setViewMode('proposed');
          assert(
            readDomText() === 'XZ',
            `DOM stayed stale after switching back to proposed mode: "${readDomText()}"`
          );

          api.setMode('editing');
          ed.tx((tx) => tx.insertNodes([], 0, [p('Top')]));
          const sugId = api.getSuggestions()[0]?.id;
          assert(sugId, 'Missing remapped suggestion');
          assert(api.acceptSuggestion(sugId), 'Accept failed');

          const blockTexts = [...mounted.dom.children].map(
            (el) => el.textContent
          );
          assert(
            blockTexts.length === 2 &&
              blockTexts[0] === 'Top' &&
              blockTexts[1] === 'XZ',
            `DOM blocks wrong after prepend + accept: ${JSON.stringify(blockTexts)}`
          );

          api.setMode('suggesting');
          ed.tx((tx) => tx.insertText([1, 0], 2, 'Y'));
          assert(
            mounted.dom.children[1]?.textContent === 'XZY',
            `DOM did not render new suggestion: "${mounted.dom.children[1]?.textContent}"`
          );
          const rejId = api.getSuggestions()[0]?.id;
          assert(rejId && api.rejectSuggestion(rejId), 'Reject failed');
          assert(
            mounted.dom.children[1]?.textContent === 'XZ',
            `DOM did not revert after reject: "${mounted.dom.children[1]?.textContent}"`
          );
        } finally {
          mounted.destroy();
          host.remove();
        }
      } finally {
        if (registeredHere) {
          await GlobalRegistrator.unregister();
        }
      }
      assert(
        globalThis.document === undefined,
        'GlobalRegistrator.unregister() leaked document global'
      );
    },
  ],
];
