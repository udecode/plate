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
import { acceptSuggestion } from './acceptSuggestion';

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

describe('acceptSuggestion', () => {
  it('accept insert suggestion', () => {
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
        <hp>testinsertedtext</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    acceptSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('accept remove suggestion', () => {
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
        <hp>testtext</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    acceptSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('accept update suggestion', () => {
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
        <hp>
          test
          <htext bold>updated</htext>
          text
        </hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    acceptSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('accept line break suggestion', () => {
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
        <hp>test1</hp>
        <hp>test2</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    acceptSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('merge nodes when accepting line break remove suggestion', () => {
    const lineBreakData = {
      id: '1',
      createdAt: Date.now(),
      isLineBreak: true,
      type: 'remove',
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

    acceptSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('merges paragraphs after deleteBackward creates a remove line break suggestion', () => {
    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      selection: {
        anchor: { offset: 0, path: [1, 0] },
        focus: { offset: 0, path: [1, 0] },
      },
      value: [
        { type: 'p', children: [{ text: 'test1' }] },
        { type: 'p', children: [{ text: 'test2' }] },
      ],
    });

    editor.setOption(BaseSuggestionPlugin, 'isSuggesting', true);

    editor.tf.deleteBackward('character');

    const lineBreakData = (editor.children[0] as any).suggestion;

    acceptSuggestion(editor, {
      keyId: getSuggestionKey(lineBreakData.id),
      suggestionId: lineBreakData.id,
    } as any);

    expect(editor.children).toEqual(
      (
        <editor>
          <hp>test1test2</hp>
        </editor>
      ).children
    );
  });

  it('removes only the block void after deleteForward marks it for removal', () => {
    const editor = createSlateEditor({
      plugins: [suggestionPlugin, TocPlugin],
      selection: {
        anchor: { offset: 5, path: [0, 0] },
        focus: { offset: 5, path: [0, 0] },
      },
      value: [
        { type: 'p', children: [{ text: 'test1' }] },
        { type: 'toc', children: [{ text: '' }] },
        { type: 'p', children: [{ text: 'test2' }] },
      ],
    });

    editor.setOption(BaseSuggestionPlugin, 'isSuggesting', true);

    editor.tf.deleteForward('character');

    const voidSuggestion = getBlockSuggestionData(editor, [1]);

    if (!voidSuggestion) throw new Error('expected a block suggestion');

    editor.setOption(BaseSuggestionPlugin, 'isSuggesting', false);

    acceptSuggestion(editor, {
      createdAt: new Date(voidSuggestion.createdAt),
      keyId: getSuggestionKey(voidSuggestion.id),
      suggestionId: voidSuggestion.id,
      type: 'remove',
      userId: voidSuggestion.userId,
    });

    expect(editor.children).toEqual([
      { type: 'p', children: [{ text: 'test1' }] },
      { type: 'p', children: [{ text: 'test2' }] },
    ]);
  });

  it('accept node with both remove and insert suggestions', () => {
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
        <hp>testinsertedtext</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    // Accept should replace the remove suggestion with the insert suggestion
    acceptSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('accept remove nodes', () => {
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
        <hp>test2</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    acceptSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });

  it('accept insert nodes', () => {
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
        <hp>test2</hp>
      </editor>
    ) as any as SlateEditor;

    const editor = createSlateEditor({
      plugins: [suggestionPlugin],
      value: input.children,
    });

    acceptSuggestion(editor, {
      keyId: 'suggestion_1',
      suggestionId: '1',
    } as any);

    expect(editor.children).toEqual(output.children);
  });
});
