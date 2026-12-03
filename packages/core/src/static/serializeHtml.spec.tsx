import type { TElement } from '@platejs/slate';

import { createSlatePlugin } from '../lib/plugin';
import { BaseParagraphPlugin } from '../lib/plugins';
import {
  createStaticEditor,
  getEditorDOMFromHtmlString,
  serializeHtml,
} from './index';

const ParagraphWithTitlePlugin = BaseParagraphPlugin.extend({
  node: {
    props: ({ element }) => ({
      title: (element as TElement & { title: string }).title,
    }),
  },
});

describe('serializeHtml', () => {
  it('preserves escaped editor text', async () => {
    const editor = createStaticEditor({
      plugins: [BaseParagraphPlugin],
      value: [
        {
          children: [{ text: '<strong>safe text</strong> & more' }],
          type: 'p',
        },
      ],
    });

    const html = await serializeHtml(editor);

    expect(html).toContain('&lt;strong&gt;safe text&lt;/strong&gt; &amp; more');
  });

  it('preserves escaped editor attributes', async () => {
    const editor = createStaticEditor({
      plugins: [ParagraphWithTitlePlugin],
      value: [
        {
          children: [{ text: '' }],
          title: 'quoted " value',
          type: 'p',
        },
      ],
    });

    const html = await serializeHtml(editor);

    expect(html).toContain('title="quoted &quot; value"');
  });

  describe('when a block ends with a line break', () => {
    const value = [
      { children: [{ text: 'one\n' }], type: 'p' },
      { children: [{ text: 'two' }], type: 'p' },
    ];

    it('adds one display-only line break after the last leaf', async () => {
      // Splits the last text into the leaves 'two\n' and 'three\n'.
      const SplitPlugin = createSlatePlugin({
        key: 'split',
        decorate: ({ entry: [, path] }) =>
          path.join() === '0,1'
            ? [{ anchor: { offset: 0, path }, focus: { offset: 4, path } }]
            : [],
      });
      const editor = createStaticEditor({
        plugins: [BaseParagraphPlugin, SplitPlugin],
        value: [
          {
            children: [{ bold: true, text: 'one\n' }, { text: 'two\nthree\n' }],
            type: 'p',
          },
        ],
      });

      const html = await serializeHtml(editor);
      const block = getEditorDOMFromHtmlString(html).firstElementChild!;

      // Browsers do not render a line break that ends a block, so the empty
      // line only shows with a second one.
      expect(block.textContent).toBe('one\ntwo\nthree\n\n');
    });

    it('round-trips through white-space-aware html deserialization', async () => {
      const editor = createStaticEditor({
        plugins: [BaseParagraphPlugin],
        value,
      });

      const html = await serializeHtml(editor, {
        props: { style: { whiteSpace: 'pre-wrap' } },
      });

      expect(editor.api.html.deserialize({ element: html })).toEqual(value);
    });

    it('round-trips through verbatim html deserialization', async () => {
      const editor = createStaticEditor({
        plugins: [BaseParagraphPlugin],
        value,
      });

      const html = await serializeHtml(editor);

      expect(
        editor.api.html.deserialize({
          collapseWhiteSpace: false,
          element: html,
        })
      ).toEqual(value);
    });
  });
});
