import { extractPromptSlots } from '../../agent/prompt';
import {
  decorationFacet,
  type DecorationEntry,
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
} from '../../core';
import type { PromptEditorPluginState } from './runtime';

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

/** Builds the `decorationFacet` highlighting declared `{{slot}}` tokens outside code contexts. */
export const createPromptSlotDecoration = () =>
  provide(decorationFacet, {
    decorate: ({ editor, state, visible }) => {
      const store = getPluginStore(
        editor,
        'prompt_editor'
      ) as unknown as StateStore<PromptEditorPluginState>;
      const { isCodeContext, slots } = store.get();
      if (!slots || slots.length === 0) return [];

      const ranges = visible.length > 0 ? visible : [span(0, state.doc.size())];
      const decorations: Decoration[] = [];
      for (const range of ranges) {
        for (const [, at, node] of state.doc.nodes(range)) {
          if (!isTextNode(node) || node.text.length === 0) continue;
          const foundSlots = extractPromptSlots(node.text, slots);
          for (const slot of foundSlots) {
            const startPt = point(at.pos + slot.start, at.root);
            if (isCodeContext(editor, startPt)) continue;
            decorations.push({
              kind: 'mark',
              range: span(at.pos + slot.start, at.pos + slot.end, at.root),
              spec: {
                attrs: {
                  'data-slot-name': slot.name,
                  'data-slot-token': 'true',
                },
                tag: 'span',
              },
            });
          }
        }
      }
      return decorations;
    },
    observe: ({ editor, refresh }) => {
      const store = getPluginStore(
        editor,
        'prompt_editor'
      ) as unknown as StateStore<PromptEditorPluginState>;
      const stopStore = store.subscribe(refresh);
      return () => {
        stopStore();
      };
    },
    pluginKey: 'prompt_editor',
  });

/**
 * Selects the next or previous declared `{{slot}}` placeholder outside code
 * contexts, returning the matched slot or `null` when none lies in that direction.
 */
export function promptEditorJumpSlot(
  editor: Editor,
  options?: Readonly<{ direction?: 'next' | 'prev' }>
): Readonly<{ name: string; range: Span }> | null {
  const store = getPluginStore(
    editor,
    'prompt_editor'
  ) as unknown as StateStore<PromptEditorPluginState>;
  const { isCodeContext, slots } = store.get();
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
