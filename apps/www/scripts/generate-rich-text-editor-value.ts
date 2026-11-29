import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createEditor } from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import { BaseCommentsPlugin, type SavedComments } from 'platejs/comments';

import {
  richTextEditorComments,
  richTextEditorValue,
} from '../src/registry/blocks/editor-ai/components/editor/rich-text-editor-value';
import { BaseEditorKit } from '../src/registry/components/editor/plugins-static';

const plugins = [...BaseEditorKit, AuthoredPlugin, BaseCommentsPlugin];

// The saved document holds its suggestions, so the authors start from what
// rejecting all of them leaves.
const base = projectAuthoredDocument(richTextEditorValue, {
  projection: 'accepted',
}).document.children;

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
    userId: 'bob',
  });
  current.update((tx) => {
    const offset = 'Review and refine content seamlessly. Use  or to '.length;

    tx.authored.propose();
    tx.text.delete({
      at: {
        anchor: { offset, path: [3, 0] },
        focus: {
          offset: offset + 'mark text for removal'.length,
          path: [3, 0],
        },
      },
    });
  });
  return current;
});
let overlapChangeId = '';
const charlie = withFixedNow(1_789_665_010_644, () => {
  const current = createEditor({
    plugins,
    initialValue: bob.read.value(),
    userId: 'charlie',
  });
  current.update((tx) => {
    overlapChangeId = tx.authored.propose();
    tx.text.insert('overlapping ', {
      at: {
        offset: ' on many text segments. You can even have '.length,
        // Bob's deleted text stays in the document as its own node.
        path: [3, 4],
      },
    });
  });
  return current;
});
const editor = withFixedNow(1_789_665_010_655, () => {
  const current = createEditor({
    plugins,
    initialValue: charlie.read.value(),
    userId: 'alice',
  });
  current.update((tx) => {
    tx.authored.propose();
    tx.nodes.insert(
      {
        type: 'link',
        url: '/docs/suggestion',
        children: [{ text: 'suggestions' }],
      },
      {
        at: {
          offset: 'Review and refine content seamlessly. Use '.length,
          path: [3, 0],
        },
      }
    );
    tx.text.insert(' like this added text', {
      at: { offset: 0, path: [3, 2] },
    });
  });
  return current;
});

const threads = richTextEditorComments.threads.map((thread) => {
  const { status: _status, ...rest } = thread as typeof thread & {
    status?: string;
  };
  return thread.id === 'discussion2'
    ? { ...rest, target: { id: overlapChangeId, type: 'change' as const } }
    : {
        ...rest,
        target: { type: 'range' as const },
      };
});

const encode = editor.plugin(BaseCommentsPlugin).api.encodeAnchor;
const discussion1 = encode({
  anchor: { path: [3, 6, 0], offset: 0 },
  focus: { path: [3, 7], offset: ' on many text segments'.length },
});
if (!discussion1) {
  throw new Error('Failed to encode rich text editor discussion1 anchor');
}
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
  `import type { EditorDocumentValue } from 'platejs';\nimport type { SavedComments } from 'platejs/comments';\n\n// Saved native document. Regenerate with apps/www/scripts/generate-rich-text-editor-value.ts.\nexport const richTextEditorValue: EditorDocumentValue = ${JSON.stringify(editor.read.value(), null, 2)};\n\nexport const richTextEditorComments: SavedComments = ${JSON.stringify(comments, null, 2)};\n`
);
for (const args of [
  ['exec', 'oxlint', '--fix', output],
  ['exec', 'oxfmt', output],
]) {
  execFileSync('pnpm', args, {
    cwd: new URL('../../../', import.meta.url),
    stdio: 'inherit',
  });
}
