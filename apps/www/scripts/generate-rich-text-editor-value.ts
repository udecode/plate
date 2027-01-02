import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  createEditor,
  deleteRange,
  insertSlice,
  insertText,
  isElementNode,
  sliceOf,
  valueOf,
} from 'platejs';
import {
  AuthoredPlugin,
  projectAuthoredDocument,
  authoredPropose,
} from 'platejs/authored';
import { encodeCommentAnchor, type SavedComments } from 'platejs/comments';

import {
  richTextEditorComments,
  richTextEditorValue,
} from '../src/registry/blocks/editor-ai/components/editor/rich-text-editor-value';
import { BaseEditorKit } from '../src/registry/components/editor/plugins-static';

const plugins = [...BaseEditorKit, AuthoredPlugin];

// Build from the accepted projection with a clean Rollout & Review paragraph
// so re-running this script is idempotent and every suggestion reads cleanly
// whether accepted or rejected.
const seedEditor = createEditor({
  plugins,
  initialValue: richTextEditorValue,
});
const base = projectAuthoredDocument(seedEditor, 'accepted').children.map(
  (node, index) =>
    index === 3
      ? {
          id: 'fill.5',
          type: 'paragraph',
          children: [
            {
              text: 'Ship webhooks to staging first. Deprecate legacy polling endpoints and flag breaking changes in ',
            },
            {
              id: 'fill.6',
              type: 'link',
              url: '/docs/comment',
              children: [{ text: 'release notes' }],
            },
            {
              text: ' and migration guides before GA. Keep payloads enabled by default.',
            },
          ],
        }
      : node
);

const withFixedNow = <T>(at: number, run: () => T): T => {
  const realNow = Date.now;
  Date.now = () => at;

  try {
    return run();
  } finally {
    Date.now = realNow;
  }
};

// Keep existing-text edits independent of the later suggested link insertion.
const bob = withFixedNow(1_789_665_010_637, () => {
  const current = createEditor({
    plugins,
    initialValue: { children: base },
    userId: 'ai',
  });
  authoredPropose(current, (tx) => {
    const offset = 'Ship webhooks to staging first. Deprecate '.length;
    const anchor = tx.state.doc.point([3, 0], offset);
    const focus = tx.state.doc.point([3, 0], offset + 'legacy '.length);
    if (anchor && focus) deleteRange(tx, { anchor, focus });
  });
  return current;
});
let overlapChangeId = '';
const charlie = withFixedNow(1_789_665_010_644, () => {
  const current = createEditor({
    plugins,
    initialValue: valueOf(bob),
    userId: 'user',
  });
  const proposed = authoredPropose(current, (tx) => {
    const at = tx.state.doc.point(
      [3, 4],
      ' and migration guides before GA. Keep '.length
    );
    if (at) insertText(tx, 'HMAC-signed ', { anchor: at, focus: at });
  });
  overlapChangeId = proposed.id ?? '';
  return current;
});
const editor = withFixedNow(1_789_665_010_655, () => {
  const current = createEditor({
    plugins,
    initialValue: valueOf(charlie),
    userId: 'user',
  });
  authoredPropose(current, (tx) => {
    const at1 = tx.state.doc.point(
      [3, 0],
      'Ship webhooks to staging first'.length
    );
    if (at1) insertText(tx, ' with ', { anchor: at1, focus: at1 });
    const at2 = tx.state.doc.point([3, 1], ' with '.length);
    if (at2) {
      insertSlice(
        tx,
        sliceOf([
          {
            type: 'link',
            url: '/docs/suggestion',
            children: [{ text: 'batch retries' }],
          },
        ]),
        { anchor: at2, focus: at2 }
      );
    }
    const at3 = tx.state.doc.point([3, 3], 0);
    if (at3) {
      insertText(tx, ' and exponential backoff', { anchor: at3, focus: at3 });
    }
  });
  return current;
});

const rolloutNode = valueOf(editor).children[3];
if (!rolloutNode || !isElementNode(rolloutNode)) {
  throw new Error('Failed to locate Rollout & Review paragraph [3]');
}
const releaseNotesIndex = rolloutNode.children.findIndex(
  (child) => 'id' in child && child.id === 'fill.6'
);
if (releaseNotesIndex === -1) {
  throw new Error('Failed to locate release notes link in paragraph [3]');
}

const d1Anchor = editor.doc.point([3, releaseNotesIndex, 0], 0);
const d1Focus = editor.doc.point(
  [3, releaseNotesIndex + 1],
  ' and migration guides'.length
);
const discussion1 =
  d1Anchor && d1Focus
    ? encodeCommentAnchor(editor, {
        anchor: d1Anchor,
        focus: d1Focus,
      })
    : null;
if (!discussion1) {
  throw new Error('Failed to encode rich text editor discussion1 anchor');
}

const threads = richTextEditorComments.threads.map((thread) => {
  const { status: _status, ...rest } = thread as typeof thread & {
    status?: string;
  };
  return thread.id === 'discussion2'
    ? { ...rest, target: { id: overlapChangeId, type: 'change' as const } }
    : {
        ...rest,
        excerpt:
          thread.id === 'discussion1' ? discussion1.quote.exact : rest.excerpt,
        target: { type: 'range' as const },
      };
});
const comments: SavedComments = {
  threads,
  anchors: {
    discussion1,
  },
};

const output = fileURLToPath(
  new URL(
    '../src/registry/blocks/editor-ai/components/editor/rich-text-editor-value.ts',
    import.meta.url
  )
);
writeFileSync(
  output,
  `import type { EditorDocumentValue } from 'platejs';\nimport type { SavedComments } from 'platejs/comments';\n\n// Saved native document. Regenerate with apps/www/scripts/generate-rich-text-editor-value.ts.\nexport const richTextEditorValue: EditorDocumentValue = ${JSON.stringify(valueOf(editor), null, 2)};\n\nexport const richTextEditorComments: SavedComments = ${JSON.stringify(comments, null, 2)};\n`
);
for (const args of [
  ['exec', 'bun', 'lint', '--no-script', '--fix', output],
  ['exec', 'bun', 'fmt', '--no-script', '--write', output],
]) {
  execFileSync('pnpm', args, {
    cwd: new URL('../../../', import.meta.url),
    stdio: 'inherit',
  });
}
