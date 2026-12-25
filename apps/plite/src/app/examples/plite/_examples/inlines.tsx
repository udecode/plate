import {
  HtmlPlugin,
  MoveSelection,
  rangeIsCollapsed,
  selectionGet,
} from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { isHotkey } from 'platejs/dom';
import { history } from 'platejs/history';
import * as PliteReact from 'platejs/react';
import {
  EditorContent,
  registryWidgetAdapter,
  useCreateEditor,
} from 'platejs/react';
import type React from 'react';

import { Toolbar } from './components';
import {
  AddLinkButton,
  BadgeComponent,
  EditableButtonComponent,
  LinkComponent,
  RemoveLinkButton,
  ToggleEditableButtonButton,
} from './inlines/components';
import { inline } from './inlines/plugin';
import { paragraphDOM } from './rich-text-dom';

const InlinesExample = () => {
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, history(), PointerPlugin, inline()],
    initialValue: [
      {
        type: 'paragraph',
        children: [
          {
            text: 'In addition to block nodes, you can create inline nodes. Here is a ',
          },
          {
            type: 'link',
            url: 'https://en.wikipedia.org/wiki/Hypertext',
            children: [{ text: 'hyperlink' }],
          },
          {
            text: ', and here is a more unusual inline: an ',
          },
          {
            type: 'button',
            children: [{ text: 'editable button' }],
          },
          {
            text: '! Here is a read-only inline: ',
          },
          {
            type: 'badge',
            children: [{ text: 'Approved' }],
          },
          {
            text: '.',
          },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'There are two ways to add links. You can either add a link via the toolbar icon above, or if you want in on a little secret, copy a URL to your clipboard and paste it while a range of text is selected. ',
          },
          // The following is an example of an inline at the end of a block.
          // This is an edge case that can cause issues.
          {
            type: 'link',
            url: 'https://twitter.com/JustMissEmma/status/1448679899531726852',
            children: [{ text: 'Finally, here is our favorite dog video.' }],
          },
          { text: '' },
        ],
      },
    ],
  });
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const selection = selectionGet(editor);

    // Default left/right behavior is unit:'character'.
    // This fails to distinguish between two cursor positions, such as
    // <inline>foo<cursor/></inline> vs <inline>foo</inline><cursor/>.
    // Here we modify the behavior to unit:'offset'.
    // This lets the user step into and out of the inline without stepping over characters.
    // You may wish to customize this further to only use unit:'offset' in specific cases.
    if (selection && rangeIsCollapsed(selection)) {
      if (isHotkey('left', event)) {
        editor.update((tx) => {
          tx.run(MoveSelection, { unit: 'offset', reverse: true });
        });
        return true;
      }
      if (isHotkey('right', event)) {
        editor.update((tx) => {
          tx.run(MoveSelection, { unit: 'offset' });
        });
        return true;
      }
    }

    return undefined;
  };

  return (
    <PliteReact.EditorRoot editor={editor}>
      <Toolbar>
        <AddLinkButton />
        <RemoveLinkButton />
        <ToggleEditableButtonButton />
      </Toolbar>
      <EditorContent
        onKeyDown={onKeyDown}
        placeholder="Enter some text..."
        domSpec={{
          ...paragraphDOM,
          // Keeps end-of-block clicks outside the trailing inline in Chromium.
          leaf: (_, text) => ({
            className:
              text.text === '' ? 'editor-inlines-empty-text' : undefined,
          }),
        }}
        stages={[
          registryWidgetAdapter({
            components: {
              badge: BadgeComponent,
              button: EditableButtonComponent,
              link: LinkComponent,
            },
          }),
        ]}
      />
    </PliteReact.EditorRoot>
  );
};

export default InlinesExample;
