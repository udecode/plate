import { PointerPlugin } from 'platejs/dnd';
import { history } from 'platejs/history';
import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';

const PlainTextExample = () => {
  const editor = useCreateEditor({
    plugins: [history(), PointerPlugin],
    initialValue: [
      {
        type: 'paragraph',
        children: [
          { text: 'This is editable plain text, just like a <textarea>!' },
        ],
      },
    ],
  });
  return (
    <EditorRoot editor={editor}>
      <EditorContent placeholder="Enter some plain text..." />
    </EditorRoot>
  );
};

export default PlainTextExample;
