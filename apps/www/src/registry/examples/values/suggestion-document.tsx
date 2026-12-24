import { createEditor } from 'platejs/react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { textDelete, textInsert, valueGet } from 'platejs';
import { authoredPropose } from 'platejs/authored';

export function createSuggestionDocument() {
  const editor = createEditor({
    plugins: [...BasicBlocksKit, ...SuggestionKit],
    userId: 'alice',
    initialValue: [
      {
        type: 'heading',
        level: 2,
        children: [{ text: 'Q3 Launch Brief' }],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'We will open early general availability on Tuesday, October 13.',
          },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'New teams now start with a manual checklist that imports existing templates in under a minute.',
          },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'Support and billing leads have signed off on the rollout schedule and status page alerts.',
          },
        ],
      },
    ],
  });

  // Fixed IDs render the same on the server and the client. Each insertion
  // lands before the deletion in its block so the offsets stay in one leaf.
  editor.update((tx) => {
    authoredPropose(tx, { changeId: 'added-words' });
    textInsert(tx, 'for all workspace plans ', {
      at: { path: [1, 0], offset: 40 },
    });
  });
  editor.update((tx) => {
    authoredPropose(tx, { changeId: 'removed-word' });
    textDelete(tx, {
      at: {
        anchor: { path: [1, 0], offset: 13 },
        focus: { path: [1, 0], offset: 19 },
      },
    });
  });
  editor.update((tx) => {
    authoredPropose(tx, { changeId: 'added-rollout' });
    textInsert(tx, 'guided two-step setup ', {
      at: { path: [2, 0], offset: 44 },
    });
  });
  editor.update((tx) => {
    authoredPropose(tx, { changeId: 'removed-caveat' });
    textDelete(tx, {
      at: {
        anchor: { path: [2, 0], offset: 27 },
        focus: { path: [2, 0], offset: 44 },
      },
    });
  });

  return valueGet(editor);
}
