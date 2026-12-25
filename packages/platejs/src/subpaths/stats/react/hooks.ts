import { useMemo } from 'react';

import {
  type Descendant,
  isTextNode,
  isElementNode,
  pathEquals,
  sameValue,
  blockCount,
  childrenGet,
  fragmentGet,
  selectionGet,
} from '../../../core';
import { useOptionalEditor } from '../../../react/controller';
import { useEditorSelector } from '../../../react/selectors';
import type { Editor } from '../../../react/types';

type TextCounts = {
  characters: number;
  charactersExcludingSpaces: number;
  words: number;
};

const wordPattern =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+(?:(?:['’\-‐‑](?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+)|(?:[.,]\p{N}+))*/gu;

function countDocumentText(
  nodes: readonly Descendant[],
  editor: Editor,
  cache: WeakMap<Descendant, TextCounts>
): TextCounts {
  const total = { characters: 0, charactersExcludingSpaces: 0, words: 0 };
  const string = (node: Descendant): string =>
    isTextNode(node) ? node.text : node.children.map(string).join('');
  for (const node of nodes) {
    let count = cache.get(node);
    if (!count) {
      if (
        isElementNode(node) &&
        node.children.some(
          (child) =>
            isElementNode(child) && !editor.state.schema.isInline(child.type)
        )
      ) {
        count = countDocumentText(node.children, editor, cache);
      } else {
        const text = string(node);
        count = {
          characters: Array.from(text.replace(/[\r\n]/gu, '')).length,
          charactersExcludingSpaces: Array.from(text.replace(/\s/gu, ''))
            .length,
          words: text.match(wordPattern)?.length ?? 0,
        };
      }
      cache.set(node, count);
    }
    total.characters += count.characters;
    total.charactersExcludingSpaces += count.charactersExcludingSpaces;
    total.words += count.words;
  }
  return total;
}

/** Counts words and Unicode characters across blocks in the current view. */
export function useDocumentStats(options?: {
  readonly includeSelection?: boolean;
  readonly wordsPerMinute?: number;
}) {
  const editor = useOptionalEditor();
  const cache = useMemo(() => new WeakMap<Descendant, TextCounts>(), []);
  if (!editor) {
    throw new Error('useDocumentStats() requires an active Plate editor.');
  }
  return useEditorSelector(
    editor,
    (ed) => {
      const counts = countDocumentText(childrenGet(ed), ed, cache);
      const rate = options?.wordsPerMinute;
      const selection = options?.includeSelection ? selectionGet(ed) : null;
      return {
        ...counts,
        blocks: blockCount(ed),
        readingMinutes: Math.ceil(
          counts.words /
            (rate && rate > 0 && Number.isFinite(rate) ? rate : 200)
        ),
        selection:
          selection?.kind === 'text' &&
          (selection.anchor.offset !== selection.focus.offset ||
            !pathEquals(selection.anchor.path, selection.focus.path))
            ? countDocumentText(fragmentGet(ed, selection), ed, cache)
            : null,
      };
    },
    sameValue
  );
}
