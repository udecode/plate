/** @jsx jsxt */

import { jsxt } from '@platejs/test-utils';
import {
  type SlateEditor,
  createEditor,
  createSlateEditor,
  createSlatePlugin,
  NodeApi,
  TextApi,
} from 'platejs';

import { CodeBlockPlugin } from '../react/CodeBlockPlugin';

jsxt;

describe('clean up code block', () => {
  it('turn children of code block to code lines', () => {
    const input = createEditor(
      (
        <editor>
          <hcodeblock>
            <hp>line 1</hp>
            <hcodeline>line 2</hcodeline>
          </hcodeblock>
        </editor>
      ) as any
    );

    const output = (
      <editor>
        <hcodeblock>
          <hcodeline>line 1</hcodeline>
          <hcodeline>line 2</hcodeline>
        </hcodeblock>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [CodeBlockPlugin],
      selection: input.selection,
      value: input.children,
    });

    const path = [0];
    const node = NodeApi.get(editor, path);

    editor.tf.normalizeNode([node!, path]);

    expect(editor.children).toEqual(output.children);
  });

  it('wraps a bare text child in a code line', () => {
    const editor = createSlateEditor({
      plugins: [CodeBlockPlugin],
      value: [{ children: [{ text: '' }], type: 'code_block' }] as any,
    });

    editor.tf.normalize({ force: true });

    expect(editor.children).toEqual([
      {
        children: [{ children: [{ text: '' }], type: 'code_line' }],
        type: 'code_block',
      },
    ]);
  });

  it('does not loop with a normalizer that strips type from text', () => {
    const StripTextTypePlugin = createSlatePlugin({
      key: 'stripTextType',
    }).overrideEditor(({ editor, tf: { normalizeNode } }) => ({
      transforms: {
        normalizeNode(entry) {
          const [node, path] = entry;

          if (TextApi.isText(node) && 'type' in node) {
            editor.tf.unsetNodes('type', { at: path });

            return;
          }

          normalizeNode(entry);
        },
      },
    }));

    const editor = createSlateEditor({
      plugins: [CodeBlockPlugin, StripTextTypePlugin],
      value: [{ children: [{ text: '' }], type: 'code_block' }] as any,
    });

    expect(() => editor.tf.normalize({ force: true })).not.toThrow();
    expect(editor.children).toEqual([
      {
        children: [{ children: [{ text: '' }], type: 'code_line' }],
        type: 'code_block',
      },
    ]);
  });

  it('wraps multiple bare text leaves atomically without dropping siblings', () => {
    const editor = createSlateEditor({
      plugins: [CodeBlockPlugin],
      value: [
        {
          children: [
            { bold: true, text: 'foo' },
            { text: 'bar' },
            { italic: true, text: 'baz' },
          ],
          type: 'code_block',
        },
      ] as any,
    });

    editor.tf.normalize({ force: true });

    expect(editor.children).toEqual([
      {
        children: [
          {
            children: [
              { bold: true, text: 'foo' },
              { text: 'bar' },
              { italic: true, text: 'baz' },
            ],
            type: 'code_line',
          },
        ],
        type: 'code_block',
      },
    ]);
  });

  it('wraps inline elements and surrounding text leaves together', () => {
    const InlineLinkPlugin = createSlatePlugin({
      key: 'a',
      node: { isElement: true, isInline: true },
    });

    const editor = createSlateEditor({
      plugins: [CodeBlockPlugin, InlineLinkPlugin],
      value: [
        {
          children: [
            { text: 'see ' },
            {
              children: [{ text: 'docs' }],
              type: 'a',
              url: 'https://platejs.org',
            },
            { text: ' here' },
          ],
          type: 'code_block',
        },
      ] as any,
    });

    editor.tf.normalize({ force: true });

    expect(editor.children).toEqual([
      {
        children: [
          {
            children: [
              { text: 'see ' },
              {
                children: [{ text: 'docs' }],
                type: 'a',
                url: 'https://platejs.org',
              },
              { text: ' here' },
            ],
            type: 'code_line',
          },
        ],
        type: 'code_block',
      },
    ]);
  });

  it('repairs a legacy bare text leaf carrying type code_line', () => {
    const editor = createSlateEditor({
      plugins: [CodeBlockPlugin],
      value: [
        {
          children: [{ text: 'legacy', type: 'code_line' }],
          type: 'code_block',
        },
      ] as any,
    });

    editor.tf.normalize({ force: true });

    expect(editor.children).toEqual([
      {
        children: [{ children: [{ text: 'legacy' }], type: 'code_line' }],
        type: 'code_block',
      },
    ]);
  });

  it('wraps orphan text children beside existing code lines', () => {
    const editor = createSlateEditor({
      plugins: [CodeBlockPlugin],
      value: [
        {
          children: [
            { children: [{ text: 'line 1' }], type: 'code_line' },
            { bold: true, text: 'orphan ' },
            { text: 'tail' },
          ],
          type: 'code_block',
        },
      ] as any,
    });

    editor.tf.normalize({ force: true });

    expect(editor.children).toEqual([
      {
        children: [
          { children: [{ text: 'line 1' }], type: 'code_line' },
          {
            children: [{ bold: true, text: 'orphan ' }, { text: 'tail' }],
            type: 'code_line',
          },
        ],
        type: 'code_block',
      },
    ]);
  });
});
