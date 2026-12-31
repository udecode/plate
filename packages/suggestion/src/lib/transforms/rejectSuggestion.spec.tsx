/** @jsx jsxt */

import type { Path, SlateEditor } from 'platejs';

import { jsxt } from '@platejs/test-utils';
import {
  createSlateEditor,
  createSlatePlugin,
  ElementApi,
  KEYS,
} from 'platejs';

import { BaseSuggestionPlugin } from '../BaseSuggestionPlugin';
import { getSuggestionKey } from '../utils';
import { rejectSuggestion } from './rejectSuggestion';

jsxt;

const suggestionPlugin = BaseSuggestionPlugin.configure({
  options: {
    currentUserId: 'testId',
  },
});

const TocPlugin = createSlatePlugin({
  key: KEYS.toc,
  node: { isElement: true, isVoid: true },
});

const getBlockSuggestionData = (editor: SlateEditor, at: Path) => {
  const entry = editor.api.node(at);

  if (!entry) return;

  const [node] = entry;

  if (!ElementApi.isElement(node)) return;

  return editor.getApi(BaseSuggestionPlugin).suggestion.suggestionData(node);
};

describe('rejectSuggestion', () => {
  it('reject insert suggestion', () => {
    const insertData = {
      id: '1',
      createdAt: Date.now(),
      type: 'insert',
      userId: 'testId',
    };

    const input = (
      <editor>
        <hp>
          test
          <htext suggestion_1={insertData} suggestion>
            inserted
          </htext>
          text
        </hp>
      </editor>
    ) as any as SlateEditor;

    const output = (
      <editor>
        <hp>testtext</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('reject remove suggestion', () => {
    const removeData = {
      id: '1',
      createdAt: Date.now(),
      type: 'remove',
      userId: 'testId',
    };

    const input = (
      <editor>
        <hp>
          test
          <htext suggestion_1={removeData} suggestion>
            removed
          </htext>
          text
        </hp>
      </editor>
    ) as any as SlateEditor;

    const output = (
      <editor>
        <hp>testremovedtext</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('reject update suggestion', () => {
    const updateData = {
      id: '1',
      createdAt: Date.now(),
      newProperties: {
        bold: true,
      },
      type: 'update',
      userId: 'testId',
    };

    const input = (
      <editor>
        <hp>
          test
          <htext suggestion_1={updateData} bold suggestion>
            updated
          </htext>
          text
        </hp>
      </editor>
    ) as any as SlateEditor;

    const output = (
      <editor>
        <hp>testupdatedtext</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('restores falsy removed properties from update suggestions', () => {
    const updateData = {
      createdAt: Date.now(),
      id: '1',
      properties: {
        italic: false,
      },
      type: 'update',
      userId: 'testId',
    };

    const input = (
      <editor>
        <hp>
          test
          <htext suggestion_1={updateData} suggestion>
            updated
          </htext>
          text
        </hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual([
      {
        children: [
          { text: 'test' },
          { italic: true, text: 'updated' },
          { text: 'text' },
        ],
        type: 'p',
      },
    ]);
  });

  it('reject line break suggestion', () => {
    const lineBreakData = {
      id: '1',
      createdAt: Date.now(),
      isLineBreak: true,
      type: 'insert',
      userId: 'testId',
    };

    const input = (
      <editor>
        <hp suggestion={lineBreakData}>test1</hp>
        <hp>test2</hp>
      </editor>
    ) as any as SlateEditor;

    const output = (
      <editor>
        <hp>test1test2</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('merge nodes when rejecting line break insert suggestion', () => {
    const lineBreakData = {
      id: '1',
      createdAt: Date.now(),
      isLineBreak: true,
      type: 'insert',
      userId: 'testId',
    };

    const input = (
      <editor>
        <hp suggestion={lineBreakData}>test1</hp>
        <hp>test2</hp>
      </editor>
    ) as any as SlateEditor;

    const output = (
      <editor>
        <hp>test1test2</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('reject node with both remove and insert suggestions', () => {
    const time = Date.now();

    const removeData = {
      id: '1',
      createdAt: time,
      type: 'remove',
      userId: 'testId',
    };

    const insertData = {
      id: '1',
      createdAt: time,
      type: 'insert',
      userId: 'testId',
    };

    const input = (
      <editor>
        <hp>
          test
          <htext suggestion_1={removeData} suggestion>
            removed
          </htext>
          <htext suggestion_1={insertData} suggestion>
            inserted
          </htext>
          text
        </hp>
      </editor>
    ) as any as SlateEditor;

    const output = (
      <editor>
        <hp>testremovedtext</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    // Reject should keep the remove suggestion and remove the insert suggestion
    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('reject remove nodes', () => {
    const removeData = {
      id: '1',
      createdAt: Date.now(),
      type: 'remove',
      userId: 'testId',
    };

    const input = (
      <editor>
        <hp suggestion={removeData}>test1</hp>
        <hp>test2</hp>
      </editor>
    ) as any as SlateEditor;

    const output = (
      <editor>
        <hp>test1</hp>
        <hp>test2</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('reject insert nodes', () => {
    const insertData = {
      id: '1',
      createdAt: Date.now(),
      type: 'insert',
      userId: 'testId',
    };

    const input = (
      <editor>
        <hp>test1</hp>
        <hp suggestion={insertData}>test2</hp>
      </editor>
    ) as any as SlateEditor;

    const output = (
      <editor>
        <hp>test1</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('reject insert suggestion with an inline void element after inserted text', () => {
    const insertData = {
      createdAt: 1,
      id: '1',
      type: 'insert',
      userId: 'testId',
    };
    const TagPlugin = createSlatePlugin({
      key: 'tag',
      node: { isElement: true, isInline: true, isVoid: true },
    });

    const editor = createSlateEditor({
      plugins: [suggestionPlugin, TagPlugin],
      value: [
        {
          children: [
            { text: 'See ' },
            { suggestion: true, suggestion_1: insertData, text: 'again ' },
            {
              children: [{ text: '' }],
              suggestion: true,
              suggestion_1: insertData,
              type: 'tag',
            },
            { text: '.' },
          ],
          type: 'p',
        },
      ],
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual([
      {
        children: [{ text: 'See .' }],
        type: 'p',
      },
    ]);
  });

  it('reject insert suggestion with a line break merge before an inline void element', () => {
    const insertData = {
      createdAt: 1,
      id: '1',
      type: 'insert',
      userId: 'testId',
    };
    const TagPlugin = createSlatePlugin({
      key: 'tag',
      node: { isElement: true, isInline: true, isVoid: true },
    });

    const editor = createSlateEditor({
      plugins: [suggestionPlugin, TagPlugin],
      value: [
        {
          children: [{ text: 'first ' }],
          suggestion: {
            createdAt: 1,
            id: '1',
            isLineBreak: true,
            type: 'insert',
            userId: 'testId',
          },
          type: 'p',
        },
        {
          children: [
            { suggestion: true, suggestion_1: insertData, text: 'ins ' },
            {
              children: [{ text: '' }],
              suggestion: true,
              suggestion_1: insertData,
              type: 'tag',
            },
            { text: 'second' },
          ],
          type: 'p',
        },
      ],
    });

    rejectSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual([
      {
        children: [{ text: 'first second' }],
        type: 'p',
      },
    ]);
  });

  it('reject the block void marked by a forward delete', () => {
    const editor = createSlateEditor({
      plugins: [suggestionPlugin, TocPlugin],
      selection: {
        anchor: { offset: 2, path: [0, 0] },
        focus: { offset: 2, path: [0, 0] },
      },
      value: [
        { type: 'p', children: [{ text: 'ab' }] },
        { type: 'toc', children: [{ text: '' }] },
        { type: 'p', children: [{ text: 'cd' }] },
      ],
    });
    editor.setOption(BaseSuggestionPlugin, 'isSuggesting', true);

    editor.tf.deleteForward('character');

    const voidSuggestion = getBlockSuggestionData(editor, [1]);

    if (!voidSuggestion) throw new Error('expected a block suggestion');

    editor.setOption(BaseSuggestionPlugin, 'isSuggesting', false);

    rejectSuggestion(editor, {
      createdAt: new Date(voidSuggestion.createdAt),
      keyId: getSuggestionKey(voidSuggestion.id),
      suggestionId: voidSuggestion.id,
      type: 'remove',
      userId: voidSuggestion.userId,
    });

    expect(editor.children).toEqual([
      { type: 'p', children: [{ text: 'ab' }] },
      { type: 'toc', children: [{ text: '' }] },
      { type: 'p', children: [{ text: 'cd' }] },
    ]);
  });
});
