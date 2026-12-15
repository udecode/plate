import { GlobalRegistrator } from '@happy-dom/global-registrator';

import {
  AUTHORED_CAPABILITY_ID,
  type AuthoredApi,
  createAuthoredCapability,
  projectAuthoredDocument,
} from '../../../packages/platejs/src/vnext/authored/index';
import {
  createEditor,
  createKit,
  definePlugin,
  type DocumentValue,
} from '../../../packages/platejs/src/vnext/core/index';
import { mountEditor } from '../../../packages/platejs/src/vnext/dom/index';
import { ParagraphPlugin } from '../../../packages/platejs/src/vnext/features/basic/index';
import { assert, p, type SuiteCases, textOf } from './helpers';

let domRegistered = false;
function ensureDom(): void {
  if (domRegistered || globalThis.document !== undefined) return;
  GlobalRegistrator.register();
  domRegistered = true;
}

export const authoredReviewDomTests: SuiteCases = [
  [
    'projectAuthoredDocument resolves accepted vs proposed across multiple offsets and named roots without mutating input',
    () => {
      const doc: DocumentValue = {
        children: [p('Hello world')],
        records: {
          comments: { c1: { text: 'keep me' } },
          suggestions: {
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
        accepted.ok && accepted.pending === 3,
        'Unexpected accepted metadata'
      );
      assert(
        proposed.ok && proposed.pending === 3,
        'Unexpected proposed metadata'
      );
      assert(
        textOf(accepted.document) === 'Hello world',
        `Accepted projection wrong: "${textOf(accepted.document)}"`
      );
      assert(
        textOf(proposed.document) === 'Hello brave world!',
        `Proposed projection wrong: "${textOf(proposed.document)}"`
      );
      assert(
        textOf({ children: accepted.document.roots?.notes ?? [] }) ===
          'Old note' &&
          textOf({ children: proposed.document.roots?.notes ?? [] }) === 'note',
        'Named root suggestion projection failed'
      );
      assert(
        accepted.document.records?.suggestions === undefined &&
          accepted.document.records?.comments !== undefined,
        'Projected doc should strip resolved suggestions while preserving other records'
      );
      assert(
        textOf(doc) === 'Hello world' && doc.records?.suggestions !== undefined,
        'projectAuthoredDocument mutated input document'
      );
    },
  ],
  [
    'suggesting mode remaps anchors across block prepend, text prepend, and block removal before accept',
    () => {
      const cap = createAuthoredCapability({
        mode: 'suggesting',
        viewMode: 'proposed',
      });
      const ed = createEditor(
        createKit([
          ParagraphPlugin,
          definePlugin({ capabilities: [cap], key: 'auth-remap' }),
        ]),
        { children: [p('Hello world')] }
      );
      const api = ed
        .getSession()
        .capabilityInstances.get(AUTHORED_CAPABILITY_ID)?.api as AuthoredApi;
      assert(api, 'Missing AuthoredApi');

      ed.tx((tx) => tx.insertText([0, 0], 5, ' brave'));
      assert(api.getSuggestions().length === 1, 'Expected 1 suggestion');

      // Prepend a block AND prepend text inside the target paragraph
      api.setMode('editing');
      ed.tx((tx) => tx.insertNodes([], 0, [p('Intro 1'), p('Intro 2')]));
      ed.tx((tx) => tx.insertText([2, 0], 0, 'Say: '));
      ed.tx((tx) => tx.removeNodes([], 0, 1));

      const sugs = api.getSuggestions();
      assert(sugs.length === 1, 'Suggestion lost during structural edits');
      assert(
        sugs[0].path[0] === 1 && sugs[0].offset === 10,
        `Suggestion failed to remap to [1,0]@10: ${JSON.stringify(sugs[0])}`
      );
      assert(
        textOf(ed.read.value()) === 'Intro 2\nSay: Hello brave world',
        `Projected text wrong after remap: "${textOf(ed.read.value())}"`
      );

      assert(
        api.acceptSuggestion(sugs[0].id),
        'acceptSuggestion returned false'
      );
      assert(
        api.getSuggestions().length === 0,
        'Suggestion not cleared after accept'
      );
      api.setViewMode('raw');
      assert(
        textOf(ed.read.value()) === 'Intro 2\nSay: Hello brave world',
        `Raw text wrong after accept: "${textOf(ed.read.value())}"`
      );
    },
  ],
  [
    'deleting a block containing a pending suggestion drops the orphaned suggestion cleanly',
    () => {
      const cap = createAuthoredCapability({
        mode: 'suggesting',
        viewMode: 'proposed',
      });
      const ed = createEditor(
        createKit([
          ParagraphPlugin,
          definePlugin({ capabilities: [cap], key: 'auth-orphan' }),
        ]),
        { children: [p('First'), p('Second')] }
      );
      const api = ed
        .getSession()
        .capabilityInstances.get(AUTHORED_CAPABILITY_ID)?.api as AuthoredApi;
      ed.tx((tx) => tx.insertText([0, 0], 5, ' edited'));
      assert(api.getSuggestions().length === 1, 'Suggestion not recorded');

      api.setMode('editing');
      ed.tx((tx) => tx.removeNodes([], 0, 1));
      assert(
        api.getSuggestions().length === 0,
        `Orphaned suggestion was not pruned: ${JSON.stringify(api.getSuggestions())}`
      );
    },
  ],
  [
    'DOM reconciler stays in sync across suggesting, viewMode switches (proposed <-> accepted), prepend, and accept/reject',
    () => {
      ensureDom();
      const cap = createAuthoredCapability({
        mode: 'suggesting',
        viewMode: 'proposed',
      });
      const ed = createEditor(
        createKit([
          ParagraphPlugin,
          definePlugin({ capabilities: [cap], key: 'auth-dom' }),
        ]),
        { children: [p('Z')] }
      );
      const api = ed
        .getSession()
        .capabilityInstances.get(AUTHORED_CAPABILITY_ID)?.api as AuthoredApi;

      const host = document.createElement('div');
      document.body.appendChild(host);
      const mounted = mountEditor(host, ed);

      const readDomText = (): string => host.textContent ?? '';
      try {
        assert(readDomText() === 'Z', `Initial DOM wrong: "${readDomText()}"`);

        // Propose inserting "X" before "Z" -> DOM must reflect "XZ"
        ed.tx((tx) => tx.insertText([0, 0], 0, 'X'));
        assert(
          readDomText() === 'XZ',
          `DOM stayed stale after suggestion in proposed mode: "${readDomText()}"`
        );

        // Switch to accepted -> DOM must immediately drop "X" back to "Z"
        api.setViewMode('accepted');
        assert(
          readDomText() === 'Z',
          `DOM stayed stale after switching to accepted mode: "${readDomText()}"`
        );

        // Switch back to proposed -> DOM restores "XZ"
        api.setViewMode('proposed');
        assert(
          readDomText() === 'XZ',
          `DOM stayed stale after switching back to proposed mode: "${readDomText()}"`
        );

        // Prepend a block in editing mode, then accept -> block 1 must be "XZ"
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

        // Test rejectSuggestion updates DOM too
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
    },
  ],
];
