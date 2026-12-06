import {
  type Descendant,
  type Element,
  NodeApi,
  type Path,
  PathApi,
  type Range,
} from '../../../core';

/** Target text case for `BaseFormattingPlugin.update.capitalize`. */
export type TextCapitalization = 'lowercase' | 'title' | 'uppercase';

/** Options for `BaseFormattingPlugin.update.capitalize`. */
export type CapitalizeOptions = Readonly<{
  at?: Range;
  locales?: Intl.LocalesArgument;
}>;

type WordState = 'apostrophe-after-word' | 'other' | 'word';

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

const stepWordState = (char: string, state: WordState): WordState =>
  WORD_CHAR_RE.test(char)
    ? 'word'
    : char === "'" || char === '\u2019'
      ? state === 'word'
        ? 'apostrophe-after-word'
        : 'other'
      : 'other';

const transformCapitalizationSlice = (
  text: string,
  mode: TextCapitalization,
  locales: Intl.LocalesArgument | undefined,
  initial: WordState
): Readonly<{ next: string; wordState: WordState }> => {
  if (mode === 'lowercase') {
    return { next: text.toLocaleLowerCase(locales), wordState: initial };
  }
  if (mode === 'uppercase') {
    return { next: text.toLocaleUpperCase(locales), wordState: initial };
  }

  let state = initial;
  let next = '';

  for (const char of text) {
    next += WORD_CHAR_RE.test(char)
      ? state === 'other'
        ? char.toLocaleUpperCase(locales)
        : char.toLocaleLowerCase(locales)
      : char;
    state = stepWordState(char, state);
  }

  return { next, wordState: state };
};

/** Transform a plain string to `lowercase`, `uppercase`, or `title` case. */
export const transformTextCapitalization = (
  text: string,
  mode: TextCapitalization,
  options?: Readonly<{ locales?: Intl.LocalesArgument }>
): string =>
  transformCapitalizationSlice(text, mode, options?.locales, 'other').next;

export type CapitalizeEdit = Readonly<{
  end: number;
  next: string;
  path: Path;
  start: number;
}>;

export const collectBlockCapitalizeEdits = (
  block: Element,
  blockPath: Path,
  params: Readonly<{
    blockSelection: boolean;
    isVoid: (element: Element) => boolean;
    isWritable: (path: Path) => boolean;
    locales: Intl.LocalesArgument | undefined;
    mode: TextCapitalization;
    rangeEnd: Range['focus'];
    rangeStart: Range['anchor'];
  }>
): CapitalizeEdit[] => {
  const {
    blockSelection,
    isVoid,
    isWritable,
    locales,
    mode,
    rangeEnd,
    rangeStart,
  } = params;
  const edits: CapitalizeEdit[] = [];
  let wordState: WordState = 'other';
  const advance = (slice: string) => {
    for (const char of slice) wordState = stepWordState(char, wordState);
  };
  const visit = (children: readonly Descendant[], parentPath: Path) => {
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      const path = [...parentPath, index];

      if (NodeApi.isElement(child)) {
        if (isVoid(child)) wordState = 'other';
        else visit(child.children, path);
        continue;
      }
      if (!NodeApi.isText(child)) continue;
      if (!blockSelection) {
        if (PathApi.isBefore(path, rangeStart.path)) {
          if (mode === 'title') advance(child.text);
          continue;
        }
        if (PathApi.isAfter(path, rangeEnd.path)) continue;
      }

      const start =
        !blockSelection && PathApi.equals(path, rangeStart.path)
          ? rangeStart.offset
          : 0;
      const end =
        !blockSelection && PathApi.equals(path, rangeEnd.path)
          ? rangeEnd.offset
          : child.text.length;

      if (!blockSelection && mode === 'title' && start > 0) {
        advance(child.text.slice(0, start));
      }
      if (start >= end) continue;

      const current = child.text.slice(start, end);
      const { next, wordState: nextState } = transformCapitalizationSlice(
        current,
        mode,
        locales,
        wordState
      );

      wordState = nextState;
      if (next !== current && isWritable(path)) {
        edits.push({ end, next, path, start });
      }
    }
  };

  visit(block.children, blockPath);

  return edits;
};
