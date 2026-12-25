import { extractPromptSlots } from '../../ai/prompt';
import {
  childrenGet,
  decorationFacet,
  type Descendant,
  type Editor,
  getPluginStore,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  provide,
  type Range,
  rangeEnd,
  rangeStart,
  selectionGet,
  selectionSet,
  type StateStore,
} from '../../core';
import type { PromptEditorPluginState } from './runtime';

const comparePoints = (a: Point, b: Point): number => {
  const blockDiff = (a.path[0] ?? 0) - (b.path[0] ?? 0);

  if (blockDiff !== 0) return blockDiff;

  const childDiff = (a.path[1] ?? 0) - (b.path[1] ?? 0);

  if (childDiff !== 0) return childDiff;

  return a.offset - b.offset;
};

/** Builds the `decorationFacet` highlighting declared `{{slot}}` tokens outside code contexts. */
export const createPromptSlotDecoration = () =>
  provide(decorationFacet, {
    pluginKey: 'prompt_editor',
    decorate: {
      observe: ({
        editor,
        refresh,
        store,
      }: {
        readonly editor: Editor;
        readonly refresh: (opts?: {
          readonly nodeKeys?: readonly string[] | 'all';
        }) => void;
        readonly store: StateStore<Record<string, unknown>>;
      }) => {
        const stopStore = store.subscribe(() => {
          refresh({ nodeKeys: 'all' });
        });
        const stopCommit = editor.subscribe((commit) => {
          if (!commit.docChanged) return;
          const currentSlots = store.get('slots') as
            | readonly unknown[]
            | undefined;
          if (currentSlots && currentSlots.length > 0) {
            refresh({ nodeKeys: 'all' });
          }
        });

        return () => {
          stopStore();
          stopCommit();
        };
      },
      read: ({
        editor,
        entry: [node, path],
      }: {
        readonly editor: Editor;
        readonly entry: readonly [Descendant, Path];
      }) => {
        if (!isTextNode(node) || node.text.length === 0) return [];

        const { isCodeContext, slots } =
          getPluginStore<PromptEditorPluginState>(
            editor,
            'prompt_editor'
          ).get();

        if (slots.length === 0) return [];

        const foundSlots = extractPromptSlots(node.text, slots);

        if (foundSlots.length === 0) return [];

        const ranges: Array<{
          attributes: Record<string, string>;
          key: string;
          range: Range;
        }> = [];
        const pathKey = path.join(',');

        for (let i = 0; i < foundSlots.length; i += 1) {
          const slot = foundSlots[i];

          if (isCodeContext(editor, { offset: slot.start, path })) {
            continue;
          }

          ranges.push({
            attributes: {
              'data-slot-name': slot.name,
              'data-slot-token': 'true',
            },
            key: `slot:${pathKey}:${i}:${slot.start}`,
            range: {
              anchor: { offset: slot.start, path },
              focus: { offset: slot.end, path },
            },
          });
        }

        return ranges;
      },
    },
  });

/**
 * Selects the next or previous declared `{{slot}}` placeholder outside code
 * contexts, returning the matched slot or `null` when none lies in that direction.
 */
export function promptEditorJumpSlot(
  editor: Editor,
  options?: Readonly<{ direction?: 'next' | 'prev' }>
): Readonly<{ name: string; range: Range }> | null {
  const { isCodeContext, slots } = getPluginStore<PromptEditorPluginState>(
    editor,
    'prompt_editor'
  ).get();

  if (slots.length === 0) return null;

  const sel = selectionGet(editor);

  if (!sel) return null;

  const children = childrenGet(editor);
  const slotRanges: Array<{ name: string; range: Range }> = [];

  for (let b = 0; b < children.length; b += 1) {
    const block = children[b];

    if (!block || !isElementNode(block)) continue;
    for (let c = 0; c < block.children.length; c += 1) {
      const child = block.children[c];

      if (!child || !isTextNode(child)) continue;

      for (const slot of extractPromptSlots(child.text, slots)) {
        if (isCodeContext(editor, { offset: slot.start, path: [b, c] })) {
          continue;
        }
        slotRanges.push({
          name: slot.name,
          range: {
            anchor: { offset: slot.start, path: [b, c] },
            focus: { offset: slot.end, path: [b, c] },
          },
        });
      }
    }
  }

  if (slotRanges.length === 0) return null;

  const reverse = options?.direction === 'prev';
  const caret = reverse ? rangeStart(sel) : rangeEnd(sel);
  const target = reverse
    ? [...slotRanges]
        .reverse()
        .find((s) => comparePoints(s.range.focus, caret) <= 0)
    : slotRanges.find(
        (s) =>
          comparePoints(s.range.anchor, caret) >= 0 &&
          !(
            comparePoints(s.range.anchor, rangeStart(sel)) === 0 &&
            comparePoints(s.range.focus, rangeEnd(sel)) === 0
          )
      );

  if (!target) return null;

  if (!editor.state.readOnly) {
    editor.update({ history: 'skip' }, (tx) => {
      selectionSet(tx, target.range);
    });
  }

  return target;
}
