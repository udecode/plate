import { createEditor } from '../create-editor';
import { withHistory } from './with-history';

const p = (text: string, extra: Record<string, unknown> = {}) => ({
  children: [{ text, ...extra }],
  type: 'p',
});

const strings = (editor: any) =>
  editor.children.map((node: any) =>
    node.children.map((child: any) => child.text).join('')
  );

const setup = (children: any[], options?: { keepRemoteContent?: boolean }) => {
  const editor: any = withHistory(createEditor(), options);

  editor.children = children;

  return editor;
};

describe('history after normalization runs on an undo or redo', () => {
  it('redoes after normalization removes a node the undo restored', () => {
    const editor = setup([
      { children: [{ text: 'abc' }, { text: '' }], type: 'p' },
    ]);

    editor.tf.mergeNodes({ at: [0, 1] });
    editor.undo();

    expect(() => editor.redo()).not.toThrow();
    expect(editor.children).toEqual([
      { children: [{ text: 'abc' }], type: 'p' },
    ]);
  });

  it('drops redo steps that depend on a node normalization removed', () => {
    const editor = setup([
      { children: [{ text: 'abc' }, { text: '' }], type: 'p' },
    ]);

    editor.tf.mergeNodes({ at: [0, 1] });
    editor.tf.withNewBatch(() =>
      editor.tf.insertText('x', { at: { offset: 3, path: [0, 0] } })
    );
    editor.undo();
    editor.undo();

    expect(() => {
      editor.redo();
      editor.redo();
    }).not.toThrow();
    expect(strings(editor)).toEqual(['abc']);
    expect(editor.history.redos).toHaveLength(0);
  });

  it('undoes after normalization removes a node the redo emptied', () => {
    const editor = setup([p('abcx', { bold: true })]);

    editor.tf.delete({
      at: {
        anchor: { offset: 1, path: [0, 0] },
        focus: { offset: 4, path: [0, 0] },
      },
    });
    editor.undo();
    editor.tf.withoutSaving(() =>
      editor.tf.setNodes(
        { bold: undefined },
        {
          at: {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 1, path: [0, 0] },
          },
          match: (node: any) => 'text' in node,
          split: true,
        }
      )
    );
    editor.redo();

    expect(() => editor.undo()).not.toThrow();
    expect(strings(editor)).toEqual(['a']);
  });
});

describe('normalizers that add nodes after an undo or redo', () => {
  it('keeps history ahead of a node a trailing-paragraph normalizer appends', () => {
    const editor = setup([p('a'), p('')]);
    const { normalizeNode } = editor;

    editor.normalizeNode = (entry: any, options: any) => {
      const [node, path] = entry;

      if (path.length === 0) {
        const last = node.children.at(-1);

        if (!last || last.children.map((c: any) => c.text).join('') !== '') {
          editor.tf.insertNodes(p(''), { at: [node.children.length] });

          return;
        }
      }

      normalizeNode(entry, options);
    };

    editor.apply({ newPath: [1], path: [1], type: 'move_node' });
    editor.tf.withoutSaving(() => editor.tf.moveNodes({ at: [1], to: [0] }));
    editor.tf.removeNodes({ at: [1] });
    editor.tf.withoutSaving(() => editor.tf.removeNodes({ at: [1] }));
    editor.undo();

    expect(() => editor.undo()).not.toThrow();
    expect(strings(editor)).toEqual(['', 'a', '']);
  });
});

describe('selection after a redo', () => {
  it('moves the restored selection with an unsaved insert above it', () => {
    const editor = setup([p('one'), p('two')]);

    editor.tf.select({ offset: 3, path: [1, 0] });
    editor.tf.insertText('!');
    editor.undo();
    editor.tf.withoutSaving(() =>
      editor.tf.insertNodes(p('zero'), { at: [0] })
    );
    editor.redo();

    expect(strings(editor)).toEqual(['zero', 'one', 'two!']);
    expect(editor.selection).toEqual({
      anchor: { offset: 4, path: [2, 0] },
      focus: { offset: 4, path: [2, 0] },
    });
  });
});

describe('keepRemoteContent', () => {
  const typeInsideInsertedBlock = (keepRemoteContent?: boolean) => {
    const editor = setup([p('one')], { keepRemoteContent });

    editor.tf.insertNodes(p('AAA'), { at: [1] });
    editor.tf.withoutSaving(() =>
      editor.tf.insertText('BBB', { at: { offset: 3, path: [1, 0] } })
    );
    editor.undo();

    return editor;
  };

  it('removes the inserted block with the remote text by default', () => {
    expect(strings(typeInsideInsertedBlock())).toEqual(['one']);
  });

  it('keeps the remote text when undoing an inserted block', () => {
    const editor = typeInsideInsertedBlock(true);

    expect(strings(editor)).toEqual(['one', 'BBB']);

    editor.redo();

    expect(strings(editor)).toEqual(['one', 'AAABBB']);
  });
});
