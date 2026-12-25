import { PointerPlugin } from 'platejs/dnd';
import { history } from 'platejs/history';
import { PlateView, EditorRoot, useCreateEditor } from 'platejs/react';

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
      <PlateView placeholder="Enter some plain text..." />
    </EditorRoot>
  );
};

export default PlainTextExample;
