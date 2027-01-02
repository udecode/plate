import { extractPromptSlots } from '../../agent/prompt';
import {
  blocksIn,
  decorationFacet,
  type Editor,
  ends,
  getPluginStore,
  isTextNode,
  point,
  provide,
  rangeOf,
  select,
  selectionOf,
  span,
  type Span,
  type StateStore,
  textsIn,
} from '../../core';
import type { PromptEditorPluginState } from './runtime';

const storeOf = (editor: Editor) =>
  getPluginStore(
    editor,
    'prompt_editor'
  ) as unknown as StateStore<PromptEditorPluginState>;

/** Builds the `decorationFacet` highlighting declared `{{slot}}` tokens outside code contexts. */
export const createPromptSlotDecoration = () =>
  provide(decorationFacet, {
    pluginKey: 'prompt_editor',
    *nodes(state, { editor, visible }) {
      const { isCodeContext, slots } = storeOf(editor).get();
      if (!slots?.length) return;
      for (const { key, node, root, start } of visible.flatMap((range) =>
        blocksIn(state, range)
      )) {
        for (const [at, { text }] of textsIn(state, node)) {
          for (const slot of extractPromptSlots(text, slots)) {
            const from = at + slot.start;
            if (isCodeContext(editor, point(start + from, root))) continue;
            const attrs = {
              'data-slot-name': slot.name,
              'data-slot-token': 'true',
            };
            const spec = { tag: 'span', attrs };
            yield [key, { kind: 'mark', from, to: at + slot.end, spec }];
          }
        }
      }
    },
    observe: ({ editor, refresh }) =>
      storeOf(editor).subscribe(() => refresh([])),
  });

/**
 * Selects the next or previous declared `{{slot}}` placeholder outside code
 * contexts, returning the matched slot or `null` when none lies in that direction.
 */
export function promptEditorJumpSlot(
  editor: Editor,
  options?: Readonly<{ direction?: 'next' | 'prev' }>
): Readonly<{ name: string; range: Span }> | null {
  const { isCodeContext, slots } = storeOf(editor).get();
  if (!slots || slots.length === 0) return null;

  const sel = rangeOf(selectionOf(editor));
  if (!sel) return null;

  const slotRanges: Array<{ name: string; range: Span }> = [];
  for (const [, at, node] of editor.doc.nodes(span(0, editor.doc.size()))) {
    if (!isTextNode(node) || node.text.length === 0) continue;
    for (const slot of extractPromptSlots(node.text, slots)) {
      const startPt = point(at.pos + slot.start, at.root);
      if (isCodeContext(editor, startPt)) continue;
      slotRanges.push({
        name: slot.name,
        range: span(at.pos + slot.start, at.pos + slot.end, at.root),
      });
    }
  }

  if (slotRanges.length === 0) return null;

  const { from, to } = ends(sel);
  const reverse = options?.direction === 'prev';
  const target = reverse
    ? [...slotRanges].reverse().find((s) => ends(s.range).to <= from)
    : slotRanges.find((s) => {
        const se = ends(s.range);
        return se.from >= to && !(se.from === from && se.to === to);
      });

  if (!target) return null;

  if (!editor.readOnly) {
    editor.update(
      (tx) => {
        select(tx, target.range);
      },
      { save: false }
    );
  }

  return target;
}
