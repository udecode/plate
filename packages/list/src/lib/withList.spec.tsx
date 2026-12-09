/** @jsx jsxt */

import { type SlateEditor, createSlateEditor } from 'platejs';

import { BaseIndentPlugin } from '@platejs/indent';
import { jsxt } from '@platejs/test-utils';

import { BaseListPlugin } from './BaseListPlugin';

jsxt;

describe('normalizeList', () => {
  describe('when listStyleType without indent', () => {
    it('remove listStyleType and listStart props', async () => {
      const input = (
        <editor>
          <hp indent={1} listStyleType="decimal">
            1
          </hp>
          <hp indent={1} listStart={2} listStyleType="decimal">
            <cursor />
          </hp>
          <hp indent={1} listStart={3} listStyleType="decimal">
            1
          </hp>
        </editor>
      ) as any as SlateEditor;

      const output = (
        <editor>
          <hp indent={1} listStyleType="decimal">
            1
          </hp>
          <hp>
            <cursor />
          </hp>
          <hp indent={1} listStyleType="decimal">
            1
          </hp>
        </editor>
      ) as any as SlateEditor;

      const editor = createSlateEditor({
        plugins: [BaseListPlugin, BaseIndentPlugin],
        selection: input.selection,
        shouldNormalizeEditor: true,
        value: input.children,
      });

      editor.tf.deleteBackward();

      expect(editor.children).toEqual(output.children);
    });
  });

  describe('when deleting backward on empty paragraph between two lists', () => {
    it('merge and renumber the lists', () => {
      const input = (
        <editor>
          <hp indent={1} listStyleType="decimal">
            1
          </hp>
          <hp indent={1} listStart={2} listStyleType="decimal">
            2
          </hp>
          <hp>
            <htext />
            <cursor />
          </hp>
          <hp indent={1} listStyleType="decimal">
            3
          </hp>
          <hp indent={1} listStart={2} listStyleType="decimal">
            4
          </hp>
        </editor>
      ) as any as SlateEditor;

      const output = (
        <editor>
          <hp indent={1} listStyleType="decimal">
            1
          </hp>
          <hp indent={1} listStart={2} listStyleType="decimal">
            2
          </hp>
          <hp indent={1} listStart={3} listStyleType="decimal">
            3
          </hp>
          <hp indent={1} listStart={4} listStyleType="decimal">
            4
          </hp>
        </editor>
      ) as any as SlateEditor;

      const editor = createSlateEditor({
        plugins: [BaseListPlugin, BaseIndentPlugin],
        selection: input.selection,
        shouldNormalizeEditor: true,
        value: input.children,
      });

      editor.tf.deleteBackward();

      expect(editor.children).toEqual(output.children);
    });
  });

  describe('when deleting forward on empty paragraph between two lists', () => {
    it('merge and renumber the lists', () => {
      const input = (
        <editor>
          <hp indent={1} listStyleType="decimal">
            1
          </hp>
          <hp indent={1} listStart={2} listStyleType="decimal">
            2
          </hp>
          <hp>
            <htext />
            <cursor />
          </hp>
          <hp indent={1} listStyleType="decimal">
            3
          </hp>
          <hp indent={1} listStart={2} listStyleType="decimal">
            4
          </hp>
        </editor>
      ) as any as SlateEditor;

      const output = (
        <editor>
          <hp indent={1} listStyleType="decimal">
            1
          </hp>
          <hp indent={1} listStart={2} listStyleType="decimal">
            2
          </hp>
          <hp indent={1} listStart={3} listStyleType="decimal">
            3
          </hp>
          <hp indent={1} listStart={4} listStyleType="decimal">
            4
          </hp>
        </editor>
      ) as any as SlateEditor;

      const editor = createSlateEditor({
        plugins: [BaseListPlugin, BaseIndentPlugin],
        selection: input.selection,
        shouldNormalizeEditor: true,
        value: input.children,
      });

      editor.tf.deleteForward();

      expect(editor.children).toEqual(output.children);
    });
  });
});

describe('keyboard handling', () => {
  describe('when Enter on root list and empty', () => {
    it('exits the list to a plain paragraph', () => {
      const input = (
        <editor>
          <hp indent={1} listStyleType="disc">
            <cursor />
          </hp>
        </editor>
      ) as any;

      const output = (
        <editor>
          <hp>
            <cursor />
          </hp>
        </editor>
      ) as any;

      const editor = createSlateEditor({
        plugins: [BaseListPlugin, BaseIndentPlugin],
        selection: input.selection,
        value: input.children,
      });

      editor.tf.insertBreak();

      expect(editor.children).toEqual(output.children);
      expect(editor.selection).toEqual(output.selection);
    });
  });

  describe('when Enter on indented list and empty', () => {
    it('outdent', () => {
      const input = (
        <editor>
          <hp indent={2} listStyleType="disc">
            <cursor />
          </hp>
        </editor>
      ) as any;

      const output = (
        <editor>
          <hp indent={1} listStyleType="disc">
            <htext />
          </hp>
        </editor>
      ) as any;

      const editor = createSlateEditor({
        plugins: [BaseListPlugin, BaseIndentPlugin],
        selection: input.selection,
        value: input.children,
      });

      editor.tf.insertBreak();

      expect(editor.children).toEqual(output.children);
    });
  });

  describe('when Enter on indented and empty but not list', () => {
    it('does not outdent', () => {
      const input = (
        <editor>
          <hp indent={2}>
            <cursor />
          </hp>
        </editor>
      ) as any;

      const output = (
        <editor>
          <hp indent={2}>
            <htext />
          </hp>
          <hp indent={2}>
            <cursor />
          </hp>
        </editor>
      ) as any;

      const editor = createSlateEditor({
        plugins: [BaseListPlugin, BaseIndentPlugin],
        selection: input.selection,
        value: input.children,
      });

      editor.tf.insertBreak();

      expect(editor.children).toEqual(output.children);
    });
  });

  describe('when Backspace at start of a root list item', () => {
    it('removes the list layer before touching content', () => {
      const input = (
        <editor>
          <hp indent={1} listStyleType="disc">
            <cursor />
            One
          </hp>
        </editor>
      ) as any;

      const output = (
        <editor>
          <hp>
            <cursor />
            One
          </hp>
        </editor>
      ) as any;

      const editor = createSlateEditor({
        plugins: [BaseListPlugin, BaseIndentPlugin],
        selection: input.selection,
        value: input.children,
      });

      editor.tf.deleteBackward();

      expect(editor.children).toEqual(output.children);
      expect(editor.selection).toEqual(output.selection);
    });
  });

  describe('when tabbing list items', () => {
    it('indents a list item one level on Tab', () => {
      const input = (
        <editor>
          <hp indent={1} listStyleType="disc">
            <cursor />
            One
          </hp>
        </editor>
      ) as any;

      const output = (
        <editor>
          <hp indent={2} listStyleType="disc">
            <cursor />
            One
          </hp>
        </editor>
      ) as any;

      const editor = createSlateEditor({
        plugins: [BaseListPlugin, BaseIndentPlugin],
        selection: input.selection,
        value: input.children,
      });

      expect(editor.tf.tab({ reverse: false })).toBe(true);
      expect(editor.children).toEqual(output.children);
      expect(editor.selection).toEqual(output.selection);
    });

    it('outdents a nested list item one level on Shift+Tab', () => {
      const input = (
        <editor>
          <hp indent={2} listStyleType="disc">
            <cursor />
            One
          </hp>
        </editor>
      ) as any;

      const output = (
        <editor>
          <hp indent={1} listStyleType="disc">
            <cursor />
            One
          </hp>
        </editor>
      ) as any;

      const editor = createSlateEditor({
        plugins: [BaseListPlugin, BaseIndentPlugin],
        selection: input.selection,
        value: input.children,
      });

      expect(editor.tf.tab({ reverse: true })).toBe(true);
      expect(editor.children).toEqual(output.children);
      expect(editor.selection).toEqual(output.selection);
    });
  });
});

describe('apply override', () => {
  it('coerces lower-roman inserts to lower-alpha when the previous sibling is alpha', () => {
    const editor = createSlateEditor({
      plugins: [BaseListPlugin, BaseIndentPlugin],
      value: [
        {
          children: [{ text: 'a' }],
          indent: 1,
          listStyleType: 'lower-alpha',
          type: 'p',
        },
      ],
    } as any);

    editor.tf.insertNodes({
      children: [{ text: 'i' }],
      indent: 1,
      listStyleType: 'lower-roman',
      type: 'p',
    } as any);

    expect((editor.children[1] as any).listStyleType).toBe('lower-alpha');
  });

  it('drops list restart props from split list items', () => {
    const editor = createSlateEditor({
      plugins: [BaseListPlugin, BaseIndentPlugin],
      selection: {
        anchor: { path: [0, 0], offset: 1 },
        focus: { path: [0, 0], offset: 1 },
      },
      value: [
        {
          children: [{ text: '12' }],
          indent: 1,
          listRestart: 5,
          listRestartPolite: true,
          listStyleType: 'decimal',
          type: 'p',
        },
      ],
    } as any);

    editor.tf.splitNodes({ always: true });

    expect(editor.children).toEqual([
      {
        children: [{ text: '1' }],
        indent: 1,
        listRestart: 5,
        listRestartPolite: true,
        listStart: 5,
        listStyleType: 'decimal',
        type: 'p',
      },
      {
        children: [{ text: '2' }],
        indent: 1,
        listStart: 6,
        listStyleType: 'decimal',
        type: 'p',
      },
    ]);
  });

  it('does not serialize the editor when the affected node has no next sibling', () => {
    const editor = createSlateEditor({
      plugins: [BaseIndentPlugin, BaseListPlugin],
      value: [{ children: [{ text: 'one' }], type: 'p' }],
    } as any);
    const stringify = spyOn(JSON, 'stringify');

    try {
      editor.tf.insertNodes(
        [
          { children: [{ text: 'two' }], type: 'p' },
          { children: [{ text: 'three' }], type: 'p' },
        ],
        { at: [1] }
      );
      editor.tf.setNodes({ id: 'last' }, { at: [2] });
      editor.tf.removeNodes({ at: [2] });

      expect(
        stringify.mock.calls.filter(([value]) => value === editor)
      ).toHaveLength(0);
    } finally {
      stringify.mockRestore();
    }

    expect(editor.children).toHaveLength(2);
  });
});
