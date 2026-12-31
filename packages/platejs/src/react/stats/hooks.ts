import { useMemo } from 'react';

import {
  isCollapsed,
  rangeOf,
  selectionOf,
  textOf,
  type EditorState,
  type NodeKey,
  isTextblock,
} from '../../core';
import { elementsIn } from '../../lib/splices';
import { useScope } from '../context';
import { useEditorSelector } from '../selectors';

/** Word, character, and paragraph counts derived from document text. */
export interface TextCounts {
  readonly characters: number;
  readonly charactersExcludingSpaces: number;
  readonly words: number;
}

/** Document statistics combining text counts with estimated reading time. */
export interface DocumentStats extends TextCounts {
  readonly blocks: number;
  readonly readingMinutes: number;
  readonly selection: TextCounts | null;
}

const WORD_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+(?:(?:['\u2019\-‐‑](?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+)|(?:[.,]\p{N}+))*/gu;

function countText(text: string): TextCounts {
  return {
    characters: Array.from(text.replace(/[\r\n]/gu, '')).length,
    charactersExcludingSpaces: Array.from(text.replace(/\s/gu, '')).length,
    words: text.match(WORD_PATTERN)?.length ?? 0,
  };
}

function sameCounts(a: TextCounts | null, b: TextCounts | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.characters === b.characters &&
    a.charactersExcludingSpaces === b.charactersExcludingSpaces &&
    a.words === b.words
  );
}

function sameStats(a: DocumentStats, b: DocumentStats): boolean {
  return (
    a.blocks === b.blocks &&
    a.readingMinutes === b.readingMinutes &&
    sameCounts(a, b) &&
    sameCounts(a.selection, b.selection)
  );
}

function counter(root?: string) {
  const counts = new Map<NodeKey, TextCounts>();
  let before: EditorState | undefined;
  let characters = 0;
  let charactersExcludingSpaces = 0;
  let words = 0;
  function add(key: NodeKey, c: TextCounts, sign: number) {
    characters += sign * c.characters;
    charactersExcludingSpaces += sign * c.charactersExcludingSpaces;
    words += sign * c.words;
    if (sign === 1) counts.set(key, c);
    else counts.delete(key);
  }
  return (state: EditorState) => {
    const { doc } = state;
    const update = (start?: number, end?: number, other?: EditorState) => {
      for (const [key, node] of elementsIn(doc, root, other?.doc, start, end)) {
        if (isTextblock(state, node.type)) {
          add(key, countText(textOf(state, key)), 1);
        }
      }
    };
    if (!before || state.schema !== before.schema) {
      counts.clear();
      characters = 0;
      charactersExcludingSpaces = 0;
      words = 0;
      update();
    } else if (before.doc !== doc) {
      const runs = doc.splices(before.doc, root);
      for (const [from, to] of runs) {
        for (const [key] of elementsIn(before.doc, root, doc, from, to)) {
          const old = counts.get(key);
          if (old) add(key, old, -1);
        }
      }
      for (const { 2: start, 3: end } of runs) update(start, end, before);
    }
    before = state;
    return {
      blocks: counts.size,
      characters,
      charactersExcludingSpaces,
      words,
    };
  };
}

/** Counts words and Unicode characters across blocks in the current view. */
export function useDocumentStats(options?: {
  readonly includeSelection?: boolean;
  readonly wordsPerMinute?: number;
}): DocumentStats {
  const scope = useScope();
  const read = useMemo(() => counter(scope.root), [scope]);
  const includeSelection = Boolean(options?.includeSelection);
  const rate = options?.wordsPerMinute;
  const wpm = rate && rate > 0 && Number.isFinite(rate) ? rate : 200;

  return useEditorSelector(
    (ed): DocumentStats => {
      const totals = read(ed.state);
      const range = includeSelection ? rangeOf(selectionOf(ed)) : null;
      const selectionCounts =
        range && !isCollapsed(range) ? countText(textOf(ed, range)) : null;

      return {
        ...totals,
        readingMinutes: Math.ceil(totals.words / wpm),
        selection: selectionCounts,
      };
    },
    {
      dependsOn: includeSelection ? ['document', 'selection'] : ['document'],
      editor: scope.editor,
      equalityFn: sameStats,
    }
  );
}
