import { createSlateEditor, getEditorPlugin } from 'platejs';

import { FindReplacePlugin } from './FindReplacePlugin';
import { decorateFindReplace } from './decorateFindReplace';

const decorate = ({
  children,
  search,
}: {
  children: Record<string, unknown>[];
  search: string;
}) =>
  decorateFindReplace({
    entry: [{ children, type: 'p' }, [0]],
    getOptions: () => ({ search }),
    type: FindReplacePlugin.key,
  } as any);

describe('decorateFindReplace', () => {
  it('returns no ranges when the search term is empty', () => {
    expect(decorate({ children: [{ text: '' }], search: '' })).toEqual([]);
  });

  it('matches text case-insensitively in a single text node', () => {
    const expected = [
      {
        [FindReplacePlugin.key]: true,
        anchor: {
          offset: 0,
          path: [0, 0],
        },
        focus: {
          offset: 4,
          path: [0, 0],
        },
        search: 'Test',
      },
    ];

    expect(decorate({ children: [{ text: 'test' }], search: 'Test' })).toEqual(
      expected
    );
  });

  it('splits one match across adjacent text nodes', () => {
    const expected = [
      {
        [FindReplacePlugin.key]: true,
        anchor: {
          offset: 0,
          path: [0, 0],
        },
        focus: {
          offset: 3,
          path: [0, 0],
        },
        search: 'tes',
      },
      {
        [FindReplacePlugin.key]: true,
        anchor: {
          offset: 0,
          path: [0, 1],
        },
        focus: {
          offset: 1,
          path: [0, 1],
        },
        search: 't',
      },
    ];

    expect(
      decorate({
        children: [{ text: 'tes' }, { bold: true, text: 't' }],
        search: 'test',
      })
    ).toEqual(expected);
  });

  it('returns ranges for multiple matches across text nodes', () => {
    const expected = [
      {
        [FindReplacePlugin.key]: true,
        anchor: {
          offset: 0,
          path: [0, 0],
        },
        focus: {
          offset: 3,
          path: [0, 0],
        },
        search: 'tes',
      },
      {
        [FindReplacePlugin.key]: true,
        anchor: {
          offset: 0,
          path: [0, 1],
        },
        focus: {
          offset: 1,
          path: [0, 1],
        },
        search: 't',
      },
      {
        [FindReplacePlugin.key]: true,
        anchor: {
          offset: 7,
          path: [0, 1],
        },
        focus: {
          offset: 11,
          path: [0, 1],
        },
        search: 'test',
      },
      {
        [FindReplacePlugin.key]: true,
        anchor: {
          offset: 17,
          path: [0, 1],
        },
        focus: {
          offset: 18,
          path: [0, 1],
        },
        search: 't',
      },
      {
        [FindReplacePlugin.key]: true,
        anchor: {
          offset: 0,
          path: [0, 2],
        },
        focus: {
          offset: 3,
          path: [0, 2],
        },
        search: 'est',
      },
    ];

    expect(
      decorate({
        children: [
          { text: 'tes' },
          { bold: true, text: 'ts and tests and t' },
          { text: 'ests' },
        ],
        search: 'test',
      })
    ).toEqual(expected);
  });

  it('keeps offsets aligned when lowercasing expands a character such as İ', () => {
    const match = (
      path: number[],
      anchor: number,
      focus: number,
      search: string
    ) => ({
      [FindReplacePlugin.key]: true,
      anchor: { offset: anchor, path },
      focus: { offset: focus, path },
      search,
    });

    expect(
      decorate({
        children: [{ text: 'İİ ' }, { text: 'test' }],
        search: 'test',
      })
    ).toEqual([match([0, 1], 0, 4, 'test')]);

    expect(
      decorate({
        children: [{ text: 'İstanbul test' }],
        search: 'test',
      })
    ).toEqual([match([0, 0], 9, 13, 'test')]);

    expect(
      decorate({
        children: [{ text: 'İstanbul test' }],
        search: 'istanbul',
      })
    ).toEqual([match([0, 0], 0, 8, 'istanbul')]);

    expect(
      decorate({
        children: [{ text: 'İstanbul test' }],
        search: 'İ',
      })
    ).toEqual([match([0, 0], 0, 1, 'İ')]);
  });

  it('preserves Greek final-sigma case-insensitive matching', () => {
    const match = (
      path: number[],
      anchor: number,
      focus: number,
      search: string
    ) => ({
      [FindReplacePlugin.key]: true,
      anchor: { offset: anchor, path },
      focus: { offset: focus, path },
      search,
    });

    expect(decorate({ children: [{ text: 'ΟΣ' }], search: 'ος' })).toEqual([
      match([0, 0], 0, 2, 'ος'),
    ]);

    expect(decorate({ children: [{ text: 'ος' }], search: 'ΟΣ' })).toEqual([
      match([0, 0], 0, 2, 'ΟΣ'),
    ]);

    expect(
      decorate({ children: [{ text: 'İstanbul ΛΌΓΟΣ' }], search: 'λόγος' })
    ).toEqual([match([0, 0], 9, 14, 'λόγος')]);
  });

  it('is wired into FindReplacePlugin.decorate', () => {
    const editor = createSlateEditor({
      plugins: [FindReplacePlugin],
    } as any);

    const plugin = editor.getPlugin(FindReplacePlugin);

    editor.setOption(FindReplacePlugin, 'search', 'test');

    const expected = [
      {
        [FindReplacePlugin.key]: true,
        anchor: {
          offset: 0,
          path: [0, 0],
        },
        focus: {
          offset: 4,
          path: [0, 0],
        },
        search: 'test',
      },
    ];

    expect(
      plugin.decorate?.({
        ...getEditorPlugin(editor, plugin),
        entry: [{ children: [{ text: 'test' }], type: 'p' }, [0]],
      })
    ).toEqual(expected);
  });
});
