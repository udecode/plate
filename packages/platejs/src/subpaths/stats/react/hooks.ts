import {
  isCollapsed,
  rangeOf,
  selectionOf,
  textOf,
  visitBlocks,
} from '../../../core';
import { useEditor } from '../../../react/context';
import { useEditorSelector } from '../../../react/selectors';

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
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+(?:(?:['’\-‐‑](?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+)|(?:[.,]\p{N}+))*/gu;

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

/** Counts words and Unicode characters across blocks in the current view. */
export function useDocumentStats(options?: {
  readonly includeSelection?: boolean;
  readonly wordsPerMinute?: number;
}): DocumentStats {
  const editor = useEditor();
  const includeSelection = Boolean(options?.includeSelection);
  const rate = options?.wordsPerMinute;
  const wpm = rate && rate > 0 && Number.isFinite(rate) ? rate : 200;

  return useEditorSelector(
    (ed): DocumentStats => {
      let blocks = 0;
      let characters = 0;
      let charactersExcludingSpaces = 0;
      let words = 0;
      visitBlocks(ed, undefined, ({ key }) => {
        const c = countText(textOf(ed, key));
        blocks += 1;
        characters += c.characters;
        charactersExcludingSpaces += c.charactersExcludingSpaces;
        words += c.words;
      });

      const range = includeSelection ? rangeOf(selectionOf(ed)) : null;
      const selectionCounts =
        range && !isCollapsed(range) ? countText(textOf(ed, range)) : null;

      return {
        blocks,
        characters,
        charactersExcludingSpaces,
        readingMinutes: Math.ceil(words / wpm),
        selection: selectionCounts,
        words,
      };
    },
    {
      dependsOn: includeSelection ? ['document', 'selection'] : ['document'],
      editor,
      equalityFn: sameStats,
    }
  );
}
