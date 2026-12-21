import { createSlateEditor } from '../editor';
import { HistoryPlugin } from './HistoryPlugin';

const typeInsideInsertedBlock = (keepRemoteContent?: boolean) => {
  const editor: any = createSlateEditor({
    plugins:
      keepRemoteContent === undefined
        ? []
        : [HistoryPlugin.configure({ options: { keepRemoteContent } })],
    value: [{ children: [{ text: 'one' }], type: 'p' }] as any,
  });

  editor.tf.insertNodes(
    { children: [{ text: 'AAA' }], type: 'p' },
    { at: [1] }
  );
  editor.tf.withoutSaving(() =>
    editor.tf.insertText('BBB', { at: { offset: 3, path: [1, 0] } })
  );
  editor.undo();

  return editor.children.map((node: any) => node.children[0].text);
};

describe('HistoryPlugin', () => {
  it('removes remote text inside an undone insert by default', () => {
    expect(typeInsideInsertedBlock()).toEqual(['one']);
  });

  it('keeps remote text inside an undone insert with keepRemoteContent', () => {
    expect(typeInsideInsertedBlock(true)).toEqual(['one', 'BBB']);
  });
});
