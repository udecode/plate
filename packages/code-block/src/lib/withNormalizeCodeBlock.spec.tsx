/** @jsx jsxt */

import { jsxt } from '@platejs/test-utils';
import {
  type SlateEditor,
  createEditor,
  createSlatePlugin,
  createSlateEditor,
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
});
