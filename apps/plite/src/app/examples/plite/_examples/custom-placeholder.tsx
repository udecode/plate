import { history } from 'platejs/history';
import {
  PlateView,
  EditorRoot,
  useCreateEditor,
  type PlateViewProps,
} from 'platejs/react';

const PlainTextExample = () => {
  const editor = useCreateEditor({
    plugins: [history()],
    initialValue: [
      {
        type: 'paragraph',
        children: [{ text: '' }],
      },
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <PlateView
        placeholder="Type something"
        renderPlaceholder={({
          children,
          attributes,
        }: Parameters<NonNullable<PlateViewProps['renderPlaceholder']>>[0]) => (
          <div {...attributes}>
            <p>{children}</p>
            <pre>
              Use the renderPlaceholder prop to customize rendering of the
              placeholder
            </pre>
          </div>
        )}
      />
    </EditorRoot>
  );
};

export default PlainTextExample;
