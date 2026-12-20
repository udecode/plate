import { HtmlPlugin } from 'platejs';
import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';

const ReadOnlyExample = () => {
  const editor = useCreateEditor({
    plugins: [HtmlPlugin],
    initialValue: [
      {
        type: 'paragraph',
        children: [
          {
            text: 'This example shows what happens when the Editor is set to readOnly, it is not editable',
          },
        ],
      },
    ],
  });
  return (
    <EditorRoot editor={editor}>
      <EditorContent
        aria-label="Read-only editor"
        placeholder="Enter some plain text..."
        readOnly
      />
    </EditorRoot>
  );
};

export default ReadOnlyExample;
