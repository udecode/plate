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
}

export function findTextMatches(
  nodes: readonly Descendant[],
  query: string,
  options: SearchOptions = {}
): SearchMatch[] {
  if (!query) return [];
  const maxMatches = options.maxMatches ?? 500;
  const needle = options.caseSensitive ? query : query.toLowerCase();
  const matches: SearchMatch[] = [];

  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      if (matches.length >= maxMatches) return;
      const node = list[i];
      const path = [...prefix, i];
      if (isTextNode(node)) {
        const hay = options.caseSensitive ? node.text : node.text.toLowerCase();
        let from = 0;
        while (matches.length < maxMatches) {
          const idx = hay.indexOf(needle, from);
          if (idx === -1) break;
          matches.push({
            anchor: { offset: idx, path },
            focus: { offset: idx + query.length, path },
            text: node.text.slice(idx, idx + query.length),
          });
          from = idx + Math.max(1, needle.length);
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
  const matches = findTextMatches(editor.read.children(), query, options);
  if (matches.length === 0) return 0;
  editor.tx(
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
  return matches.length;
}
