import { segmentsOf } from '../lib/inkText.internal';

export type Offsets = Readonly<{ end: number; start: number }>;

/** The kinds of characters that decide the direction of text, after Unicode Annex 9. All others are neutral. */
const KINDS = [
  ['M', /\p{M}/u],
  ['E', /[\d\u06F0-\u06F9]/],
  ['D', /[\u0660-\u0669\u066B\u066C]/],
  ['S', /[+\-\u2212]/],
  ['C', /[,./:\u00A0\u060C]/],
  ['T', /[#%\u00B0\u066A\u2030\p{Sc}]/u],
  ['A', /[\u0600-\u07BF\u0860-\u08FF\uFB50-\uFDFF\uFE70-\uFEFE]/],
  [
    'R',
    /[\u0590-\u05FF\u07C0-\u085F\u200F\uFB1D-\uFB4F\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u,
  ],
  ['L', /[\p{L}\p{N}\u200E]/u],
  ['(', /[([{]/],
  [')', /[)\]}]/],
] as const;

/** Which way each character reads: 0 or 2 to the right, 1 to the left. It leaves out what sets the direction by hand. */
const levelsOf = (text: string, isRtl: boolean): readonly number[] => {
  const base = isRtl ? 'R' : 'L';
  const kinds = Array.from(text, (character) =>
    (KINDS.find(([, kind]) => kind.test(character))?.[0] ?? 'N').repeat(
      character.length
    )
  );
  let read = kinds
    .join('')
    .replaceAll(/(.)M+/g, (all, kind: string) => kind.repeat(all.length))
    .replaceAll(/A[^ALR]*/g, (all) => all.replaceAll('E', 'D'))
    .replaceAll('A', 'R')
    .replaceAll(/E[CS](?=E)/g, 'EE')
    .replaceAll(/DC(?=D)/g, 'DD')
    .replaceAll(/T+(?=E)|(?<=E)T+/g, (all) => 'E'.repeat(all.length))
    .replaceAll(/[^DELR()]/g, 'N')
    .replaceAll(isRtl ? /L[^R]*/g : /(?:^|L)[^R]*/g, (all) =>
      all.replaceAll('E', 'L')
    );
  const sideOf = (kind = base) => (kind === 'L' ? 'L' : 'R');
  // Brackets go with what they hold, unless it reads the other way than all around it.
  for (let last = ''; last !== read;) {
    last = read;
    read = read.replaceAll(
      /\(([^()]*)\)/g,
      (_, inside: string, at: number, line: string) => {
        const sides = Array.from(inside.replaceAll('N', ''), sideOf);
        const before = sideOf(/[DELR](?=[()N]*$)/.exec(line.slice(0, at))?.[0]);
        const side = sides.includes(base) ? base : before;
        const own = sides.length === 0 ? 'N' : side;
        return own + inside + own;
      }
    );
  }
  read = read
    .replaceAll(/[()]/g, 'N')
    .replaceAll(/N+/g, (all, at: number, line: string) => {
      const before = sideOf(line[at - 1]);
      const after = sideOf(line[at + all.length]);
      return (before === after ? before : base).repeat(all.length);
    });
  return Array.from(read, (kind) =>
    kind === 'R' ? 1 : kind === 'L' && !isRtl ? 0 : 2
  );
};

/** The characters of a text as people see them: an emoji or a letter with its accents is one. */
export const lettersOf = (text: string) => segmentsOf(text, 'grapheme');
/** About how wide characters are when most letters are 4 wide. */
const WIDTHS = [
  [
    7,
    /[\p{Extended_Pictographic}\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  ],
  [2, /[\s.,:;'|!()[\]ijlftrI-]/],
  [6, /[mwMW@%]/],
  [5, /[A-Z&]/],
] as const;

/** Characters that are seen side by side and read the same way, with where they are on their line. */
type Run = Offsets & Readonly<{ isRtl: boolean; left: number; right: number }>;

/** Says where the characters of a line of some width are seen. What reads in two directions is in more than one place. */
export const readRuns = (text: string, isRtl: boolean, width: number) => {
  const levels = levelsOf(text, isRtl);
  const seen = [...levels.keys()];
  for (const low of [2, 1]) {
    for (let at = 0; at < seen.length; at += 1) {
      const from = at;
      while (levels[seen[at]] >= low) at += 1;
      const turned = seen.slice(from, at).reverse();
      for (const [i, index] of turned.entries()) seen[from + i] = index;
    }
  }
  const widths = new Map<number, number>();
  for (const { index, segment } of lettersOf(text)) {
    const [wide] = WIDTHS.find(([, kind]) => kind.test(segment)) ?? [4];
    widths.set(index, wide);
  }
  const total = [...widths.values()].reduce((sum, wide) => sum + wide, 0);
  const unit = width / (total || 1);
  return ({ end, start }: Offsets): readonly Run[] => {
    const runs: Run[] = [];
    let right = 0;
    for (const index of seen) {
      const left = right;
      right += widths.get(index) ?? 0;
      if (index < start || index >= end) continue;
      const last = runs.at(-1);
      const isLeft = levels[index] === 1;
      // A number after Hebrew is seen beside the Latin before it, but what is between them in the text is not.
      const isNext = isLeft ? last?.start === index + 1 : last?.end === index;
      if (last && isNext && last.right === left && last.isRtl === isLeft) {
        runs[runs.length - 1] = {
          ...last,
          ...(isLeft ? { start: index } : { end: index + 1 }),
          right,
        };
      } else {
        runs.push({ end: index + 1, isRtl: isLeft, left, right, start: index });
      }
    }
    return runs.map((run) => ({
      ...run,
      left: run.left * unit,
      right: run.right * unit,
    }));
  };
};
