import { DiffMatchPatch, type DiffOp } from 'diff-match-patch-ts';

import { COMPARISON_WORD } from './comparison-internal';

const MAX_TOKEN_CODE = 0xff_ff;
const TEXT_TOKEN = new RegExp(
  String.raw`${COMPARISON_WORD.source}|\s+|.`,
  'gsu'
);

const sharedDmp = new DiffMatchPatch();

sharedDmp.Diff_Timeout = 0.2;

const semanticDiff = (beforeText: string, afterText: string) => {
  const chunks = sharedDmp.diff_main(beforeText, afterText);

  sharedDmp.diff_cleanupSemantic(chunks);

  return chunks;
};

// Each distinct word, whitespace run or other character becomes one UTF-16
// code unit, so the diff never splits a word and its semantic cleanup folds a
// one-token gap, such as a space, between two rewritten words.
export const wordDiff = (
  beforeSegments: readonly string[],
  afterSegments: readonly string[]
): ReadonlyArray<readonly [DiffOp, string]> => {
  const tokens: string[] = [];
  const codes = new Map<string, string>();
  const encode = (texts: readonly string[]) => {
    let encoded = '';

    for (const text of texts) {
      for (const [token] of text.matchAll(TEXT_TOKEN)) {
        let code = codes.get(token);

        if (code === undefined) {
          if (tokens.length > MAX_TOKEN_CODE) return null;
          code = String.fromCharCode(tokens.length);
          tokens.push(token);
          codes.set(token, code);
        }
        encoded += code;
      }
    }

    return encoded;
  };
  const beforeCodes = encode(beforeSegments);
  const afterCodes = encode(afterSegments);

  if (beforeCodes === null || afterCodes === null) {
    return semanticDiff(beforeSegments.join(''), afterSegments.join(''));
  }

  return semanticDiff(beforeCodes, afterCodes).map(([operation, codesText]) => {
    let text = '';

    for (let at = 0; at < codesText.length; at += 1) {
      text += tokens[codesText.charCodeAt(at)];
    }

    return [operation, text] as const;
  });
};
