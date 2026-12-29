import { match } from './grammar/text';
import type { List, Nodes, Root } from './mdast';
import type { MarkdownTagElement } from './rules/tags';
import type { MarkdownStringifyOptions } from './types';

/** How the content of a tag stands in it. */
export type TagLayout = Readonly<{
  /** The line endings between the tag and its content. Without any, both share a line. */
  gap: string;
  /** What stands before each line of the content. */
  indent: string;
}>;

/** How a source writes what Markdown can write in several ways. */
export type MarkdownStyle = Pick<
  MarkdownStringifyOptions,
  | 'bullet'
  | 'bulletOrdered'
  | 'closeAtx'
  | 'emphasis'
  | 'fence'
  | 'incrementListMarker'
  | 'listItemIndent'
  | 'rule'
  | 'ruleRepetition'
  | 'ruleSpaces'
  | 'setext'
  | 'strong'
  | 'tablePipeAlign'
> &
  Readonly<{ tags?: Readonly<Record<string, TagLayout>> }>;

type Style = { -readonly [Key in keyof MarkdownStyle]: MarkdownStyle[Key] };

const ITEM = /(?:([-+*])|(\d{1,9})([.)]))([ \t]*)/y;

const styleOfList = (list: List, source: string, style: Style): void => {
  const marks = list.children
    .slice(0, 2)
    .map((item) => match(ITEM, source, item.position?.start.offset ?? 0));
  const [raw = '', bullet, , delimiter, space] = marks[0] ?? [];

  if (bullet) style.bullet ??= bullet as Style['bullet'];
  if (delimiter) style.bulletOrdered ??= delimiter as Style['bulletOrdered'];
  if (space) {
    style.listItemIndent ??=
      space.length > 1 && raw.length % 4 === 0 ? 'tab' : 'one';
  }
  if (delimiter && marks[1]) {
    style.incrementListMarker ??= marks[0]?.[2] !== marks[1][2];
  }
};

/** `quotes` is how many quotes a tag stands in, whose marks start its lines too. */
const layoutOf = (
  { children, position }: MarkdownTagElement,
  source: string,
  quotes: number
): TagLayout | null => {
  const start = children[0]?.position?.start;

  if (!start || !position) return null;
  const lines = source
    .slice(position.start.offset, start.offset)
    .split(/\r\n?|\n/)
    .map((line) => line.replace(new RegExp(`^(?:[ \\t]*>){0,${quotes}}`), ''));
  const [above, own] = lines.slice(-2);

  if (own === undefined || own.trim()) return { gap: '', indent: '' };
  const width = Math.max(0, start.column - position.start.column);

  return {
    gap: above.trim() ? '\n' : '\n\n',
    indent: own.slice(own.length - Math.min(width, own.length)),
  };
};

/** Finds the style of a tree in the source it was read from. The first use wins. */
export const styleOf = (tree: Root, source: string): MarkdownStyle => {
  const style: Style = {};
  const tags = new Map<string, TagLayout>();
  const visit = (node: Nodes, quotes: number): void => {
    const from = node.position?.start.offset ?? 0;
    const raw = source.slice(from, node.position?.end.offset ?? 0).trimEnd();
    const [mark] = raw;

    switch (node.type) {
      case 'code': {
        if (mark === '`' || mark === '~') style.fence ??= mark;
        break;
      }
      case 'emphasis':
      case 'strong': {
        if (mark === '*' || mark === '_') style[node.type] ??= mark;
        break;
      }
      case 'heading': {
        const isUnderlined = mark !== '#';

        if (node.depth < 3) style.setext ??= isUnderlined;
        if (!isUnderlined) style.closeAtx ??= /[ \t]#+$/.test(raw);
        break;
      }
      case 'list': {
        styleOfList(node, source, style);
        break;
      }
      case 'mdxJsxFlowElement':
      case 'mdxJsxTextElement': {
        const layout = layoutOf(node, source, quotes);
        const name = node.name ?? '';

        if (layout && !tags.has(name)) tags.set(name, layout);
        break;
      }
      case 'table': {
        const rows = raw.split(/\r\n?|\n/).map((row) => row.trim().length);

        style.tablePipeAlign ??= rows.every((length) => length === rows[0]);
        break;
      }
      case 'thematicBreak': {
        if (mark !== '*' && mark !== '-' && mark !== '_') break;
        style.rule ??= mark;
        style.ruleRepetition ??= raw.split(mark).length - 1;
        style.ruleSpaces ??= /[ \t]/.test(raw);
        break;
      }
      default:
    }
    if (!('children' in node)) return;
    const inner = quotes + (node.type === 'blockquote' ? 1 : 0);

    for (const child of node.children) visit(child, inner);
  };

  visit(tree, 0);
  if (tags.size > 0) style.tags = Object.fromEntries(tags);

  return style;
};
