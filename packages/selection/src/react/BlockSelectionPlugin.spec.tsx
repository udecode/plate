import React from 'react';

import { act, fireEvent, render } from '@testing-library/react';
import { createPlateEditor, Plate, PlateContent } from 'platejs/react';

import { BlockSelectionPlugin } from './BlockSelectionPlugin';

const renderBlockSelectionEditor = ({
  selection = {
    anchor: { offset: 2, path: [0, 0] },
    focus: { offset: 2, path: [0, 0] },
  },
  value = [
    { children: [{ text: 'hello' }], id: 'a', type: 'p' },
    { children: [{ text: 'world' }], id: 'b', type: 'p' },
  ],
} = {}) => {
  const editor = createPlateEditor({
    plugins: [BlockSelectionPlugin],
    selection,
    value,
  });

  const view = render(
    <Plate editor={editor} suppressInstanceWarning>
      <PlateContent />
    </Plate>
  );

  const editable = view.container.querySelector(
    '[data-slate-editor="true"]'
  ) as HTMLDivElement;
  const textNode = editable.querySelector('[data-slate-string="true"]')
    ?.firstChild as Text;

  const domRange = document.createRange();
  domRange.setStart(textNode, selection.anchor.offset);
  domRange.setEnd(textNode, selection.focus.offset);

  const domSelection = window.getSelection()!;

  act(() => {
    domSelection.removeAllRanges();
    domSelection.addRange(domRange);
    editable.focus();
    fireEvent.focus(editable);
  });

  return { editable, editor, view };
};

describe('BlockSelectionPlugin', () => {
  it('selects the current block first and keeps all blocks selected on the second selectAll when focus moves to the shadow input', () => {
    const { editor } = renderBlockSelectionEditor();

    act(() => {
      editor.tf.selectAll();
    });

    expect(editor.selection).toEqual({
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 5, path: [0, 0] },
    });
    expect(editor.getOption(BlockSelectionPlugin, 'selectedIds')).toEqual(
      new Set()
    );

    act(() => {
      editor.tf.selectAll();
    });

    expect(editor.getOption(BlockSelectionPlugin, 'selectedIds')).toEqual(
      new Set(['a', 'b'])
    );
    expect(document.activeElement).toBe(
      editor.getOption(BlockSelectionPlugin, 'shadowInputRef')?.current ?? null
    );
  });

  it('selects all blocks immediately on selectAll in an empty block', () => {
    const { editor } = renderBlockSelectionEditor({
      selection: {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 0, path: [0, 0] },
      },
      value: [
        { children: [{ text: '' }], id: 'a', type: 'p' },
        { children: [{ text: 'world' }], id: 'b', type: 'p' },
      ],
    });

    act(() => {
      editor.tf.selectAll();
    });

    expect(editor.getOption(BlockSelectionPlugin, 'selectedIds')).toEqual(
      new Set(['a', 'b'])
    );
  });

  it('keeps the block selected on escape when focus moves to the shadow input', () => {
    const { editor } = renderBlockSelectionEditor();

    act(() => {
      editor.tf.escape();
    });

    expect(editor.getOption(BlockSelectionPlugin, 'selectedIds')).toEqual(
      new Set(['a'])
    );
  });

  it('still clears block selection on an explicit select after focus has moved to the shadow input', () => {
    const { editor } = renderBlockSelectionEditor();

    act(() => {
      editor.getApi(BlockSelectionPlugin).blockSelection.selectAll();
    });

    expect(editor.getOption(BlockSelectionPlugin, 'selectedIds')).toEqual(
      new Set(['a', 'b'])
    );

    act(() => {
      editor.tf.select(editor.selection!);
    });

    expect(editor.getOption(BlockSelectionPlugin, 'selectedIds')).toEqual(
      new Set()
    );
  });
});
