import type { ElementNode } from 'platejs';
import { history } from 'platejs/history';
import { EditorRoot, useCreateEditor } from 'platejs/react';

import { HiddenContentBlocksContent } from './hidden-content-blocks/content';
import { hiddenContentBlocks } from './hidden-content-blocks/state';

const HiddenContentBlocksExample = () => {
  const editor = useCreateEditor({
    plugins: [history(), hiddenContentBlocks()],
    initialValue: [
      {
        type: 'paragraph',
        children: [{ text: 'Intro visible before hidden blocks.' }],
      },
      {
        type: 'accordion-block',
        children: [
          {
            type: 'paragraph',
            children: [{ text: 'Accordion secret alpha' }],
          },
          {
            type: 'paragraph',
            children: [{ text: 'Accordion secret beta' }],
          },
        ],
      },
      {
        type: 'tabs-block',
        children: [
          {
            tab: 'overview',
            type: 'tab-panel',
            children: [{ text: 'Overview tab visible text' }],
          },
          {
            tab: 'details',
            type: 'tab-panel',
            children: [{ text: 'Details tab hidden text' }],
          },
        ],
      },
      {
        type: 'collapsible-block',
        children: [
          {
            type: 'paragraph',
            children: [{ text: 'Collapsible hidden note' }],
          },
        ],
      },
      {
        type: 'paragraph',
        children: [{ text: 'Outro visible after hidden blocks.' }],
      },
    ] as ElementNode[],
  });

  return (
    <EditorRoot editor={editor}>
      <HiddenContentBlocksContent />
    </EditorRoot>
  );
};

export default HiddenContentBlocksExample;
