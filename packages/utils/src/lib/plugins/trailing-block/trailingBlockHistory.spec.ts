import { createSlateEditor } from 'platejs';

import { TrailingBlockPlugin } from './TrailingBlockPlugin';

const random = (initial: number) => {
  let seed = initial;

  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

    return seed / 2_147_483_648;
  };
};

const texts = (children: any[], base: number[] = []): [any, number[]][] =>
  children.flatMap((node, index) =>
    'text' in node
      ? [[node, [...base, index]] as [any, number[]]]
      : texts(node.children, [...base, index])
  );

const run = (seed: number) => {
  const next = random(seed);
  const pick = (n: number) => Math.floor(next() * n);
  const editor: any = createSlateEditor({
    plugins: [TrailingBlockPlugin],
    value: [
      { children: [{ text: 'ab' }], type: 'h1' },
      { children: [{ text: 'cd' }], type: 'p' },
    ] as any,
  });

  editor.tf.normalize({ force: true });
  editor.history.undos = [];
  editor.history.redos = [];

  const point = () => {
    const all = texts(editor.children);
    const [node, path] = all[pick(all.length)];

    return { offset: pick(node.text.length + 1), path };
  };
  const top = () => pick(editor.children.length);
  const changes = [
    () => editor.tf.insertText('x', { at: point() }),
    () => editor.tf.splitNodes({ always: true, at: point() }),
    () =>
      editor.tf.insertNodes(
        { children: [{ text: next() < 0.5 ? '' : 'q' }], type: 'p' },
        { at: [pick(editor.children.length + 1)] }
      ),
    () => {
      if (editor.children.length > 1) editor.tf.removeNodes({ at: [top()] });
    },
    () => {
      if (editor.children.length > 1) {
        editor.tf.moveNodes({ at: [top()], to: [top()] });
      }
    },
    () => {
      if (editor.children.length > 1) {
        editor.tf.mergeNodes({ at: [1 + pick(editor.children.length - 1)] });
      }
    },
    () =>
      editor.tf.setNodes({ type: next() < 0.5 ? 'h1' : 'p' }, { at: [top()] }),
  ];

  for (let step = 0; step < 30; step++) {
    const kind = next();
    const change = changes[pick(changes.length)];

    try {
      if (kind < 0.35) editor.tf.withNewBatch(change);
      else if (kind < 0.6) editor.tf.withoutSaving(change);
    } catch {
      return false;
    }

    try {
      if (kind >= 0.6 && kind < 0.8) editor.undo();
      else if (kind >= 0.8) editor.redo();
    } catch {
      return true;
    }
  }

  return false;
};

describe('TrailingBlockPlugin with undo and redo after unsaved changes', () => {
  it('never throws on undo or redo', () => {
    const crashes: number[] = [];

    for (let seed = 1; seed <= 400; seed++) {
      if (run(seed)) crashes.push(seed);
    }

    expect(crashes).toEqual([]);
  });
});
