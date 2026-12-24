import { defineEditorSchema, schema, textString } from 'platejs';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  type RenderElementProps,
  EditorRoot,
  useCreateEditor,
  useEditorComposing,
  useEditorSelector,
  useElementSelected,
} from 'platejs/react';

import type { TitleElement } from './custom-types.d';
import { paragraphDOM } from './rich-text-dom';

const ForcedLayoutSchema = defineEditorSchema('forcedLayoutExampleSchema', {
  elements: {
    paragraph: {
      content: schema.content.text({ default: 'text', min: 1 }),
    },
    title: {
      content: schema.content.text({ default: 'text', min: 1 }),
    },
  },
  root: schema.content.prefix(
    [{ element: 'title' }, { element: 'paragraph' }],
    schema.content.group('block')
  ),
  unknown: 'reject',
});

const ForcedLayoutExample = () => {
  const editor = useCreateEditor({
    plugins: [history(), ForcedLayoutSchema],
    initialValue: [
      {
        type: 'title',
        children: [{ text: 'Enforce Your Layout!' }],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'This example shows how to enforce your layout with domain-specific constraints. This document will always have a title block at the top and at least one paragraph in the body. Try deleting them and see what happens!',
          },
        ],
      },
    ],
  });
  return (
    <EditorRoot editor={editor}>
      <EditorContent
        autoFocus
        domSpec={paragraphDOM}
        stages={FORCED_LAYOUT_STAGES}
        spellCheck
      />
    </EditorRoot>
  );
};

const Title = ({ attributes, children }: RenderElementProps<TitleElement>) => {
  const composing = useEditorComposing();
  const selected = useElementSelected();
  const empty = useEditorSelector((editor) => textString(editor, [0]) === '', {
    dependsOn: ['text', 'structure'],
  });

  return (
    <h2
      {...attributes}
      className="relative before:pointer-events-none before:absolute before:text-muted-foreground data-[placeholder]:before:content-[attr(data-placeholder)]"
      data-placeholder={
        empty && !(composing && selected) ? 'Enter a title…' : undefined
      }
    >
      {children}
    </h2>
  );
};

const FORCED_LAYOUT_STAGES = [
  registryWidgetAdapter({ components: { title: Title } }),
];

export default ForcedLayoutExample;
