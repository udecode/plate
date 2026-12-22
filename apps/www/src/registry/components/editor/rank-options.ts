export type RankedOption = {
  label: string;
  group?: string;
  keywords?: readonly string[];
};

type Word = {
  folded: string;
  nonAscii: boolean;
  raw: string;
};

const COMBINING_MARKS = /\p{M}+/gu;
const NON_ASCII = /[^\p{ASCII}]/u;
const EXTRA_LATIN_FOLDS = /[ÆŒĲØŁĐ]/g;
const EXTRA_LATIN_FOLD_MAP: Record<string, string> = {
  Æ: 'AE',
  Đ: 'D',
  Ĳ: 'IJ',
  Ł: 'L',
  Ø: 'O',
  Œ: 'OE',
};

const collator = new Intl.Collator(undefined, {
  sensitivity: 'base',
  usage: 'search',
});

/**
 * Folds text for accent- and case-insensitive prefix search using NFD
 * combining-mark stripping, Unicode full uppercasing (`ß -> SS`, `ﬁ -> FI`,
 * `İ -> I`), and non-decomposing Latin ligature/stroke folds (`Æ -> AE`,
 * `Œ -> OE`, `Ĳ -> IJ`, `Ø -> O`, `Ł -> L`, `Đ -> D`).
 */
export const foldSearchText = (text: string) =>
  NON_ASCII.test(text)
    ? text
        .normalize('NFD')
        .replace(COMBINING_MARKS, '')
        .toUpperCase()
        .replace(EXTRA_LATIN_FOLDS, (ch) => EXTRA_LATIN_FOLD_MAP[ch] ?? ch)
    : text.toUpperCase();

const toWords = (text: string): Word[] =>
  text
    .trim()
    .split(/\s+/)
    .map((raw) => {
      const nonAscii = NON_ASCII.test(raw);

      return {
        folded: nonAscii ? foldSearchText(raw) : raw.toUpperCase(),
        nonAscii,
        raw,
      };
    });

const sameWord = (a: Word, b: Word) =>
  (a.folded.length > 0 && a.folded === b.folded) ||
  ((a.nonAscii || b.nonAscii) && collator.compare(a.raw, b.raw) === 0);

const startsWithWord = (candidate: Word, query: Word) =>
  (query.folded.length > 0 && candidate.folded.startsWith(query.folded)) ||
  ((candidate.nonAscii || query.nonAscii) &&
    collator.compare(candidate.raw.slice(0, query.raw.length), query.raw) ===
      0);

const sameWords = (textWords: readonly Word[], queryWords: readonly Word[]) =>
  textWords.length === queryWords.length &&
  queryWords.every((word, i) => sameWord(textWords[i], word));

const startsWithWords = (
  textWords: readonly Word[],
  queryWords: readonly Word[]
) => {
  const last = queryWords.length - 1;

  return queryWords.every((word, i) => {
    const textWord = textWords[i];

    return (
      textWord !== undefined &&
      (i === last ? startsWithWord(textWord, word) : sameWord(textWord, word))
    );
  });
};

const matchesWords = (
  textWords: readonly Word[],
  queryWords: readonly Word[]
) => {
  const last = queryWords.length - 1;

  return queryWords.every((word, i) =>
    textWords.some((textWord) =>
      i === last ? startsWithWord(textWord, word) : sameWord(textWord, word)
    )
  );
};

const matchBand = (
  { group, keywords = [], label }: RankedOption,
  queryWords: readonly Word[]
) => {
  const labelWords = toWords(label);

  if (sameWords(labelWords, queryWords)) return 0;

  const keywordWords = keywords.map(toWords);

  if (keywordWords.some((words) => sameWords(words, queryWords))) return 0;
  if (matchesWords(labelWords, queryWords)) {
    return startsWithWords(labelWords, queryWords) ? 1 : 2;
  }
  if (keywordWords.some((words) => matchesWords(words, queryWords))) return 3;

  const groupWords = group !== undefined ? toWords(group) : [];

  if (groupWords.length > 0 && matchesWords(groupWords, queryWords)) return 3;
  if (queryWords.length > 1) {
    const combinedWords = [
      ...labelWords,
      ...keywordWords.flat(),
      ...groupWords,
    ];

    if (matchesWords(combinedWords, queryWords)) return 4;
  }

  return null;
};

/**
 * The options `query` keeps, best match first: the label or a keyword equals
 * the query, then the label starts with it, then a later word of the label
 * does, then a keyword or the group does, then words combined across the label,
 * keywords, and group. Equal matches keep the given order, and a blank query
 * keeps every option.
 */
export const rankOptions = <T extends RankedOption>(
  options: readonly T[],
  query: string
): T[] => {
  const search = query.trim();

  if (!search) return [...options];

  const words = toWords(search);

  return options
    .flatMap((option) => {
      const band = matchBand(option, words);

      return band === null ? [] : [{ band, option }];
    })
    .sort((a, b) => a.band - b.band)
    .map(({ option }) => option);
};
