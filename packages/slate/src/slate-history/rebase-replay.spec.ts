import { createEditor } from '../create-editor';
import { rebaseHistory } from '../internal/history/rebaseHistory';
import { withHistory } from './with-history';

const p = (text: string, extra: Record<string, unknown> = {}) => ({
  children: [{ text, ...extra }],
  type: 'p',
});

const strings = (editor: any) =>
  editor.children.map((node: any) =>
    node.children.map((child: any) => child.text).join('')
  );

const setup = (children: any[]) => {
  const editor: any = withHistory(createEditor());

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

  it('does not throw when redo restores selection on a leaf removed by replay normalization', () => {
    const editor = setup([
      { children: [{ text: 'a' }, { bold: true, text: 'bcx' }], type: 'p' },
    ]);

    editor.tf.select({
      anchor: { offset: 0, path: [0, 1] },
      focus: { offset: 2, path: [0, 1] },
    });
    editor.tf.delete();
    expect(editor.selection).toEqual({
      anchor: { offset: 0, path: [0, 1] },
      focus: { offset: 0, path: [0, 1] },
    });

    editor.undo();
    editor.tf.withoutSaving(() =>
      editor.tf.delete({
        at: {
          anchor: { offset: 2, path: [0, 1] },
          focus: { offset: 3, path: [0, 1] },
        },
      })
    );

    expect(() => editor.redo()).not.toThrow();
    expect(editor.children).toEqual([p('a')]);
    expect(editor.selection).toEqual({
      anchor: { offset: 1, path: [0, 0] },
      focus: { offset: 1, path: [0, 0] },
    });
  });

  it('transforms the restored redo selection when replay normalization prepends a block', () => {
    const editor = setup([p('one')]);
    const { normalizeNode } = editor;
    let shouldPrepend = false;

    editor.normalizeNode = (entry: any, options: any) => {
      const [node, path] = entry;

      if (shouldPrepend && path.length === 0 && node.children.length === 1) {
        shouldPrepend = false;
        editor.tf.insertNodes(p('header'), { at: [0] });

        return;
      }

      normalizeNode(entry, options);
    };

    editor.tf.select({ offset: 3, path: [0, 0] });
    editor.tf.insertText('!');
    editor.undo();

    shouldPrepend = true;
    editor.redo();

    expect(strings(editor)).toEqual(['header', 'one!']);
    expect(editor.selection).toEqual({
      anchor: { offset: 4, path: [1, 0] },
      focus: { offset: 4, path: [1, 0] },
    });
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

describe('undo of a move into another column', () => {
  const column = (...texts: string[]) => ({
    children: texts.map((text) => p(text)),
    type: 'column',
  });
  const texts = (editor: any) =>
    editor.children.map((node: any) =>
      node.type === 'column' ? strings(node) : strings({ children: [node] })[0]
    );

  it('keeps the moved block when its old column is removed', () => {
    const editor = setup([column('a', 'b'), p('c')]);

    editor.tf.insertText('!', { at: { offset: 1, path: [1, 0] } });
    editor.tf.withNewBatch(() =>
      editor.tf.withoutNormalizing(() => {
        editor.tf.insertNodes({ children: [], type: 'column' }, { at: [2] });
        editor.tf.moveNodes({ at: [0, 0], to: [2, 0] });
      })
    );
    editor.tf.withoutSaving(() => editor.tf.removeNodes({ at: [0] }));
    expect(texts(editor)).toEqual(['c!', ['a']]);

    editor.undo();
    expect(texts(editor)).toEqual(['c', ['a']]);
    expect(editor.history.undos).toHaveLength(0);
    editor.redo();
    expect(texts(editor)).toEqual(['c!', ['a']]);
  });

  it('removes the new column after the moved block is removed', () => {
    const editor = setup([column('a', 'b'), p('c')]);

    editor.tf.withoutNormalizing(() => {
      editor.tf.insertNodes({ children: [], type: 'column' }, { at: [2] });
      editor.tf.moveNodes({ at: [0, 0], to: [2, 0] });
    });
    editor.tf.withoutSaving(() => editor.tf.removeNodes({ at: [2, 0] }));

    editor.undo();
    expect(texts(editor)).toEqual([['b'], 'c']);
  });

  it('removes another inserted block after the old column is removed', () => {
    const editor = setup([column('a', 'b'), p('c')]);

    editor.tf.insertNodes(p('new'), { at: [1] });
    editor.tf.moveNodes({ at: [0, 0], to: [3] });
    editor.tf.withoutSaving(() => editor.tf.removeNodes({ at: [0] }));
    expect(texts(editor)).toEqual(['new', 'c', 'a']);

    editor.undo();
    expect(texts(editor)).toEqual(['c', 'a']);
  });

  it('restores the properties of the new column after the old one is removed', () => {
    const editor = setup([column('a', 'b'), column('c')]);

    editor.tf.setNodes({ wide: true }, { at: [1] });
    editor.tf.moveNodes({ at: [0, 0], to: [1, 0] });
    editor.tf.withoutSaving(() => editor.tf.removeNodes({ at: [0] }));

    editor.undo();
    expect(editor.children).toEqual([column('a', 'c')]);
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

  it('rebases selectionAfter on empty redo batches', () => {
    const history = {
      redos: [
        {
          operations: [],
          selectionAfter: {
            anchor: { offset: 2, path: [0, 0] },
            focus: { offset: 2, path: [0, 0] },
          },
          selectionBefore: {
            anchor: { offset: 1, path: [0, 0] },
            focus: { offset: 1, path: [0, 0] },
          },
        },
      ],
      undos: [],
    };

    rebaseHistory(history, {
      node: p('zero'),
      path: [0],
      type: 'insert_node',
    });

    expect(history.redos[0].selectionBefore).toEqual({
      anchor: { offset: 1, path: [1, 0] },
      focus: { offset: 1, path: [1, 0] },
    });
    expect(history.redos[0].selectionAfter).toEqual({
      anchor: { offset: 2, path: [1, 0] },
      focus: { offset: 2, path: [1, 0] },
    });
  });
});
