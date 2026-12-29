import { normalizeLabel, skipBlank, trim, unescape } from './grammar/text';
import type { Nodes, TableRow } from './mdast';

/** Around what a node holds. No text has these characters. */
const [OPEN, INNER, CLOSE, TAG] = ['\u0001', '\u0002', '\u0003', '\u0004'];

const box = (kind: string, props: readonly unknown[], inner = ''): string =>
  `${OPEN}${kind}${JSON.stringify(props.map((prop) => prop ?? ''))}${INNER}${inner}${CLOSE}`;

/** An expression that is only a comment, which MDX writes instead of an HTML comment. */
export const MDX_COMMENT = /^\s*\/\*((?:(?!\*\/)[\s\S])*)\*\/\s*$/;

const BREAK_TAGS = /<br\s*\/?>/gi;

const isJsx = ({ type }: Nodes): boolean =>
  type === 'mdxJsxTextElement' || type === 'mdxTextExpression';

const labelOf = (node: { identifier: string; label?: string | null }): string =>
  normalizeLabel(node.label || node.identifier);

/** Empty cells at the end of a row, which a table may leave out. */
const isEmptyCell = (cell: string) => cell === box('cell', []);

/**
 * Turns a node into one string that says all a reader sees in it. Two trees with
 * equal strings differ only in positions, in layout or in how a text is split.
 * Returns null when `isOpaque` holds for a node in it, whose text only its own
 * writer knows. A footnote without a definition reads as text.
 */
export const createSigner = (
  isOpaque: (node: Nodes) => boolean,
  hasNote: (label: string) => boolean
) => {
  let hasOpaque = false;
  const all = (nodes: readonly Nodes[]): string => {
    let out = '';

    for (const node of nodes) out += sign(node);

    return out;
  };
  const row = ({ children }: TableRow): string => {
    const cells = children.map((cell) =>
      box('cell', [], trim(all(cell.children)))
    );

    const end = cells.findLastIndex((cell) => !isEmptyCell(cell)) + 1;

    return box('row', [], cells.slice(0, end).join(''));
  };
  const sign = (node: Nodes): string => {
    if (isOpaque(node)) {
      hasOpaque = true;

      return '';
    }
    switch (node.type) {
      case 'break': {
        return box('break', []);
      }
      case 'code': {
        const { lang, meta, value } = node;

        return box('code', [lang, trim(meta ?? ''), value]);
      }
      case 'footnoteDefinition': {
        return box('note', [labelOf(node)], all(node.children));
      }
      case 'footnoteReference': {
        const label = labelOf(node);

        return hasNote(label)
          ? box('mark', [label])
          : `[^${node.label || node.identifier}]`;
      }
      case 'heading': {
        return box('heading', [node.depth], all(node.children));
      }
      case 'html': {
        const { value } = node;

        // Without a tag it is source for a text, such as a reference.
        if (!value.includes('<')) return unescape(value);

        // HTML and a text may hold the same characters, so its marks differ.
        return value
          .slice(skipBlank(value, 0))
          .replace(BREAK_TAGS, box('break', []))
          .replaceAll('<', TAG);
      }
      case 'image': {
        return box('image', [node.url, node.title, node.alt]);
      }
      case 'inlineCode': {
        return box('inlineCode', [node.value]);
      }
      case 'inlineMath':
      case 'math': {
        return box(node.type, [trim(node.value)]);
      }
      case 'link': {
        return box('link', [node.url, node.title], all(node.children));
      }
      case 'list': {
        const { children, ordered, start } = node;

        return box('list', [ordered ? (start ?? 1) : -1], all(children));
      }
      case 'listItem': {
        return box('item', [node.checked], all(node.children));
      }
      case 'mdxFlowExpression':
      case 'mdxTextExpression': {
        const comment = MDX_COMMENT.exec(node.value);

        return comment
          ? `${TAG}!--${comment[1]}-->`
          : box('expression', [node.value]);
      }
      case 'mdxjsEsm': {
        return box(node.type, [node.value]);
      }
      case 'mdxJsxFlowElement':
      case 'mdxJsxTextElement': {
        const attributes = node.attributes.map((attribute) =>
          'name' in attribute
            ? [attribute.name, attribute.value]
            : [attribute.value]
        );

        const [only, more] = node.children;

        // One paragraph may stand in the line of its tag.
        return box(
          'tag',
          [node.name, attributes],
          all(
            !more && only?.type === 'paragraph' ? only.children : node.children
          )
        );
      }
      case 'paragraph': {
        const { children } = node;
        const tags = children.filter(isJsx);

        // A line of tags alone reads as blocks.
        if (
          tags.length > 0 &&
          children.every(
            (child) =>
              isJsx(child) || (child.type === 'text' && !trim(child.value))
          )
        ) {
          return all(tags);
        }
        const inner = all(children);

        return inner && box('paragraph', [], inner);
      }
      case 'table': {
        const align = [...(node.align ?? [])];

        while (align.length > 0 && !align.at(-1)) align.pop();

        return box('table', align, node.children.map(row).join(''));
      }
      case 'tableRow': {
        return row(node);
      }
      case 'text': {
        return node.value;
      }
      case 'thematicBreak': {
        return box('rule', []);
      }
      case 'wikilink': {
        const { alias, blockId, embed, heading, target } = node;

        return box('wikilink', [alias, blockId, embed, heading, target]);
      }
      default: {
        return box(node.type, [], 'children' in node ? all(node.children) : '');
      }
    }
  };

  return (node: Nodes): string | null => {
    hasOpaque = false;
    const signed = sign(node);

    return hasOpaque ? null : signed;
  };
};

/**
 * The indexes in `want` of what `got` does not have at the same place. Any number
 * of nodes may stand for a null in `want`.
 */
export const findMisread = (
  want: ReadonlyArray<string | null>,
  got: readonly string[]
): number[] => {
  const wrong: number[] = [];
  let places: Map<string, number[]> | null = null;
  let at = 0;
  let isLoose = false;
  /** The next place of `signed`, once the two lists do not line up any more. */
  const find = (signed: string): number => {
    if (!places) {
      places = new Map();
      for (const [index, value] of got.entries()) {
        const known = places.get(value);

        if (known) known.push(index);
        else places.set(value, [index]);
      }
    }
    const known = places.get(signed) ?? [];

    while (known.length > 0 && known[0] < at) known.shift();

    return known[0] ?? -1;
  };

  for (const [index, signed] of want.entries()) {
    if (signed === '') continue;
    if (signed === null) {
      isLoose = true;
      continue;
    }
    const found: number = isLoose ? find(signed) : got[at] === signed ? at : -1;

    isLoose = found < 0;
    if (isLoose) wrong.push(index);
    else at = found + 1;
  }
  // What is left behind the last node belongs to it.
  if (!isLoose && at < got.length) wrong.push(want.length - 1);

  return wrong;
};
