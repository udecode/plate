import {
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../core';

export interface SearchMatch {
  readonly anchor: Point;
  readonly focus: Point;
  readonly text: string;
}

export interface SearchOptions {
  readonly caseSensitive?: boolean;
  readonly maxMatches?: number;
  readonly regexp?: boolean;
  readonly wholeWord?: boolean;
}

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function isWordBoundary(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  return (
    (before === '' || !WORD_CHAR_RE.test(before)) &&
    (after === '' || !WORD_CHAR_RE.test(after))
  );
}

// Maps case-folded character indices back to original UTF-16 code unit indices
// so characters whose toLowerCase() expands length (e.g. U+0130 'İ' -> 'i\u0307') never skew offsets.
function buildCaseFoldedWithMap(raw: string): {
  readonly folded: string;
  readonly origEnd: number[];
  readonly origStart: number[];
} {
  let folded = '';
  const origStart: number[] = [];
  const origEnd: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const lower = ch.toLowerCase();
    for (const _ of lower) {
      origStart.push(i);
      origEnd.push(i + 1);
    }
    folded += lower;
  }
  return { folded, origEnd, origStart };
}

export function findTextMatches(
  nodes: readonly Descendant[],
  query: string,
  options: SearchOptions = {}
): SearchMatch[] {
  if (!query) return [];
  const maxMatches = options.maxMatches ?? 500;
  const wholeWord = options.wholeWord === true;
  let compiledRegex: RegExp | null = null;
  if (options.regexp) {
    compiledRegex = new RegExp(query, options.caseSensitive ? 'gu' : 'giu');
  }
  const needle = options.caseSensitive ? query : query.toLowerCase();
  const matches: SearchMatch[] = [];

  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      if (matches.length >= maxMatches) return;
      const node = list[i];
      const path = [...prefix, i];
      if (isTextNode(node)) {
        if (compiledRegex) {
          compiledRegex.lastIndex = 0;
          while (matches.length < maxMatches) {
            const m = compiledRegex.exec(node.text);
            if (!m) break;
            const startOff = m.index;
            const endOff = startOff + m[0].length;
            if (
              endOff > startOff &&
              (!wholeWord || isWordBoundary(node.text, startOff, endOff))
            ) {
              matches.push({
                anchor: { offset: startOff, path },
                focus: { offset: endOff, path },
                text: m[0],
              });
            }
            if (m[0].length === 0) {
              compiledRegex.lastIndex += 1;
              if (compiledRegex.lastIndex > node.text.length) break;
            }
          }
        } else if (options.caseSensitive) {
          let from = 0;
          while (matches.length < maxMatches) {
            const idx = node.text.indexOf(needle, from);
            if (idx === -1) break;
            const endOff = idx + needle.length;
            if (!wholeWord || isWordBoundary(node.text, idx, endOff)) {
              matches.push({
                anchor: { offset: idx, path },
                focus: { offset: endOff, path },
                text: node.text.slice(idx, endOff),
              });
            }
            from = idx + Math.max(1, needle.length);
          }
        } else {
          const { folded, origEnd, origStart } = buildCaseFoldedWithMap(
            node.text
          );
          let from = 0;
          while (matches.length < maxMatches) {
            const idx = folded.indexOf(needle, from);
            if (idx === -1) break;
            const startOff = origStart[idx] ?? idx;
            const endOff =
              origEnd[idx + needle.length - 1] ?? startOff + query.length;
            if (!wholeWord || isWordBoundary(node.text, startOff, endOff)) {
              matches.push({
                anchor: { offset: startOff, path },
                focus: { offset: endOff, path },
                text: node.text.slice(startOff, endOff),
              });
            }
            from = idx + Math.max(1, needle.length);
          }
        }
      } else if (isElementNode(node)) {
        walk(node.children, path);
      }
    }
  };

  walk(nodes, []);
  return matches;
}

export function replaceAllMatches(
  editor: Editor,
  query: string,
  replacement: string,
  options: SearchOptions = {}
): number {
  const rawChildren = editor.getSession().value().children;
  const matches = findTextMatches(rawChildren, query, options);
  if (matches.length === 0) return 0;
  const commit = editor.tx(
    (tx) => {
      for (let i = matches.length - 1; i >= 0; i -= 1) {
        const m = matches[i];
        tx.deleteText(
          m.anchor.path,
          m.anchor.offset,
          m.focus.offset - m.anchor.offset
        );
        if (replacement.length > 0) {
          tx.insertText(m.anchor.path, m.anchor.offset, replacement);
        }
      }
    },
    { merge: false, origin: 'search:replace-all' }
  );
  return commit ? matches.length : 0;
}
