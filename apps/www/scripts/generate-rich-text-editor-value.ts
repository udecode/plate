import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  createEditor,
  nodesInsert,
  textDelete,
  textInsert,
  valueGet,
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
const base = projectAuthoredDocument(richTextEditorValue, {
  projection: 'accepted',
}).document.children.map((node, index) =>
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
  current.update((tx) => {
    const offset = 'Ship webhooks to staging first. Deprecate '.length;

    authoredPropose(tx);
    textDelete(tx, {
      at: {
        anchor: { offset, path: [3, 0] },
        focus: {
          offset: offset + 'legacy '.length,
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
    initialValue: valueGet(bob),
    userId: 'user',
  });
  current.update((tx) => {
    overlapChangeId = authoredPropose(tx);
    textInsert(tx, 'HMAC-signed ', {
      at: {
        offset: ' and migration guides before GA. Keep '.length,
        // AI's deleted text stays in the document as its own node.
        path: [3, 4],
      },
    });
  });
  return current;
});
const editor = withFixedNow(1_789_665_010_655, () => {
  const current = createEditor({
    plugins,
    initialValue: valueGet(charlie),
    userId: 'user',
  });
  current.update((tx) => {
    authoredPropose(tx);
    textInsert(tx, ' with ', {
      at: {
        offset: 'Ship webhooks to staging first'.length,
        path: [3, 0],
      },
    });
    nodesInsert(
      tx,
      {
        type: 'link',
        url: '/docs/suggestion',
        children: [{ text: 'batch retries' }],
      },
      {
        at: {
          offset: ' with '.length,
          path: [3, 1],
        },
      }
    );
    textInsert(tx, ' and exponential backoff', {
      at: { offset: 0, path: [3, 3] },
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

const rolloutNode = valueGet(editor).children[3];
if (!rolloutNode || !('children' in rolloutNode)) {
  throw new Error('Failed to locate Rollout & Review paragraph [3]');
}
const releaseNotesIndex = rolloutNode.children.findIndex(
  (child) => 'id' in child && child.id === 'fill.6'
);
if (releaseNotesIndex === -1) {
  throw new Error('Failed to locate release notes link in paragraph [3]');
}

const discussion1 = encodeCommentAnchor(editor, {
  anchor: { path: [3, releaseNotesIndex, 0], offset: 0 },
  focus: {
    path: [3, releaseNotesIndex + 1],
    offset: ' and migration guides'.length,
  },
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
  `import type { EditorDocumentValue } from 'platejs';\nimport type { SavedComments } from 'platejs/comments';\n\n// Saved native document. Regenerate with apps/www/scripts/generate-rich-text-editor-value.ts.\nexport const richTextEditorValue: EditorDocumentValue = ${JSON.stringify(valueGet(editor), null, 2)};\n\nexport const richTextEditorComments: SavedComments = ${JSON.stringify(comments, null, 2)};\n`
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
