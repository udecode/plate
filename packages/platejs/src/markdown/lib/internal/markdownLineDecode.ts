import type { Descendant } from '../../../core';
import { convertNodesDeserialize } from '../deserializer/convertNodesDeserialize';
import type {
  List,
  ListItem,
  Paragraph,
  PhrasingContent,
  RootContent as MdRootContent,
} from '../mdast';
import type { MarkdownMarks as MdMarks } from '../types';
import type { DeserializeMdContext } from './conversionTypes';
import {
  preserveCharacterReferenceMeta,
  stripEmptyParagraphMarkers,
  withoutSeparatorBreaks,
} from './markdownBreaks';
import { ReportedMarkdownFailureError } from './markdownDiagnostics';
import { toMarkdownBlockContent } from './markdownDocument';
import {
  getMarkdownDecoders,
  runMarkdownDecoders,
} from './markdownMappingsDispatch';

type ListToken =
  | Readonly<{ checked: boolean; kind: 'checkbox' }>
  | Readonly<{ kind: 'close'; ordered: boolean }>
  | Readonly<{ kind: 'item-close' }>
  | Readonly<{ kind: 'item-open' }>
  | Readonly<{ kind: 'open'; ordered: boolean; start?: number }>;

const TAG =
  /^<(\/?)([a-z]+)((?:\s+[a-z-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>$/i;
const ATTRIBUTE =
  /([a-z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;

const readListToken = (node: PhrasingContent | undefined): ListToken | null => {
  const match = node?.type === 'html' ? TAG.exec(node.value.trim()) : null;

  if (!match) return null;

  const [, closing, rawName, rawAttributes] = match;
  const name = rawName.toLowerCase();
  const attributes = new Map<string, string | true>();

  for (const [, key, double, single, bare] of rawAttributes.matchAll(
    ATTRIBUTE
  )) {
    const attribute = key.toLowerCase();

    if (attributes.has(attribute)) return null;
    attributes.set(attribute, double ?? single ?? bare ?? true);
  }
  if (closing) {
    if (attributes.size > 0) return null;
    if (name === 'li') return { kind: 'item-close' };

    return name === 'ul' || name === 'ol'
      ? { kind: 'close', ordered: name === 'ol' }
      : null;
  }
  if (name === 'ul' || name === 'li') {
    if (attributes.size > 0) return null;

    return name === 'ul'
      ? { kind: 'open', ordered: false }
      : { kind: 'item-open' };
  }
  if (name === 'ol') {
    const start = attributes.get('start');

    if (attributes.size > (start === undefined ? 0 : 1)) return null;
    if (start === undefined) return { kind: 'open', ordered: true };
    if (start === true || !/^-?\d+$/.test(start)) return null;

    const number = Number(start);

    return Number.isSafeInteger(number)
      ? { kind: 'open', ordered: true, start: number }
      : null;
  }
  if (name !== 'input') return null;

  const type = attributes.get('type');

  if (typeof type !== 'string' || type.toLowerCase() !== 'checkbox') {
    return null;
  }
  for (const [attribute, value] of attributes) {
    if (attribute === 'type') continue;
    if (attribute !== 'checked' && attribute !== 'disabled') return null;
    if (
      value !== true &&
      value !== '' &&
      value !== 'true' &&
      value.toLowerCase() !== attribute
    ) {
      return null;
    }
  }

  return { checked: attributes.has('checked'), kind: 'checkbox' };
};

const isBlank = (node: PhrasingContent | undefined) =>
  node?.type === 'text' && /^[ \t\r\n]*$/.test(node.value);

/**
 * Match every list tag of one line in a single pass, so malformed input stays
 * linear.
 */
const matchListTags = (tokens: ReadonlyArray<ListToken | null>) => {
  const close = new Map<number, number>();
  const listDepth = new Map<number, number>();
  const open: Array<{ deepest: number; index: number; ordered: boolean }> = [];

  tokens.forEach((token, index) => {
    if (token?.kind === 'open') {
      open.push({ deepest: 0, index, ordered: token.ordered });

      return;
    }
    if (token?.kind !== 'close') return;

    const run = open.pop();

    if (run?.ordered !== token.ordered) {
      open.length = 0;

      return;
    }

    const level = run.deepest + 1;
    const parent = open.at(-1);

    close.set(run.index, index);
    listDepth.set(run.index, level);
    if (parent) parent.deepest = Math.max(parent.deepest, level);
  });

  return { close, listDepth };
};

const createListReader = (
  nodes: readonly PhrasingContent[],
  tokens: ReadonlyArray<ListToken | null>,
  options: DeserializeMdContext
) => {
  const { close, listDepth } = matchListTags(tokens);

  type ListStackFrame =
    | {
        end: number;
        index: number;
        items: ListItem[];
        kind: 'list';
        ordered: boolean;
        start: number | null;
      }
    | {
        checked: boolean | null;
        index: number;
        inline: PhrasingContent[];
        kind: 'item';
        nested: List[];
        parentEnd: number;
      };

  const readList = (
    start: number
  ): Readonly<{ end: number; list: List }> | null => {
    const rootEnd = close.get(start);
    const rootOpen = tokens[start];

    if (rootEnd === undefined || rootOpen?.kind !== 'open') return null;

    const stack: ListStackFrame[] = [
      {
        end: rootEnd,
        index: start + 1,
        items: [],
        kind: 'list',
        ordered: rootOpen.ordered,
        start: rootOpen.ordered ? (rootOpen.start ?? 1) : null,
      },
    ];

    while (stack.length > 0) {
      const top = stack.at(-1);

      if (!top) return null;

      if (top.kind === 'list') {
        while (top.index < top.end && isBlank(nodes[top.index])) {
          top.index += 1;
        }
        if (top.index === top.end) {
          if (top.items.length === 0) return null;
          stack.pop();
          const list: List = {
            children: top.items,
            ordered: top.ordered,
            spread: false,
            start: top.start,
            type: 'list',
          };
          const nextIndex = top.end + 1;

          if (stack.length === 0) return { end: nextIndex, list };
          const parent = stack.at(-1);

          if (parent?.kind !== 'item') return null;
          parent.nested.push(list);
          parent.index = nextIndex;
          continue;
        }
        if (tokens[top.index]?.kind !== 'item-open') return null;

        let itemIndex = top.index + 1;
        let checked: boolean | null = null;
        const inline: PhrasingContent[] = [];
        const first = tokens[itemIndex];

        if (!top.ordered && first?.kind === 'checkbox') {
          ({ checked } = first);
          itemIndex += 1;

          const text = nodes[itemIndex];

          // The writer puts one space between the checkbox and the item text.
          if (text?.type === 'text' && text.value.startsWith(' ')) {
            if (text.value.length > 1) {
              const sliced = { ...text, value: text.value.slice(1) };

              preserveCharacterReferenceMeta(text, sliced);
              inline.push(sliced);
            }
            itemIndex += 1;
          }
        }
        stack.push({
          checked,
          index: itemIndex,
          inline,
          kind: 'item',
          nested: [],
          parentEnd: top.end,
        });
        continue;
      }

      if (top.index >= top.parentEnd) return null;
      const token = tokens[top.index];

      if (token?.kind === 'item-close') {
        stack.pop();
        // An item always starts with its own paragraph, which List builds as
        // the item's text; a nested list never stands in for it.
        const paragraph: Paragraph = {
          children: top.inline,
          type: 'paragraph',
        };
        const item: ListItem = {
          checked: top.checked,
          children: [paragraph, ...top.nested],
          spread: false,
          type: 'listItem',
        };
        const parent = stack.at(-1);

        if (parent?.kind !== 'list') return null;
        parent.items.push(item);
        parent.index = top.index + 1;
        continue;
      }
      if (token?.kind === 'open') {
        const childEnd = close.get(top.index);

        if (childEnd === undefined || childEnd >= top.parentEnd) return null;
        stack.push({
          end: childEnd,
          index: top.index + 1,
          items: [],
          kind: 'list',
          ordered: token.ordered,
          start: token.ordered ? (token.start ?? 1) : null,
        });
        continue;
      }
      if (token) return null;
      if (top.nested.length > 0) {
        if (isBlank(nodes[top.index])) {
          top.index += 1;
          continue;
        }

        return null;
      }
      top.inline.push(nodes[top.index]);
      top.index += 1;
    }

    return null;
  };

  return {
    close,
    read: (start: number) => {
      const level = listDepth.get(start);

      if (level === undefined) return null;
      const parsed = readList(start);

      if (!parsed) return null;
      // Below the line, each list level adds a list item and a paragraph,
      // and the paragraph's text sits one deeper.
      if (2 * level + 1 > options.limits.maxDepth) {
        options.report({
          actual: 2 * level + 1,
          code: 'markdown-limit-exceeded',
          limit: 'maxDepth',
          maximum: options.limits.maxDepth,
          message: `Markdown syntax depth exceeds ${options.limits.maxDepth}.`,
          severity: 'error',
        });

        throw new ReportedMarkdownFailureError();
      }

      return parsed;
    },
  };
};

/**
 * A list run goes to the installed list decoders as a standard mdast list and
 * is never placed in the tree, so no mapping or remark plugin sees a list
 * inside a table cell.
 */
export const decodeMarkdownLine = (
  nodes: readonly PhrasingContent[],
  marks: MdMarks,
  options: DeserializeMdContext
): Descendant[] => {
  const listDecoders = getMarkdownDecoders(options.mappings, { type: 'list' });
  const blocks: Descendant[] = [];
  let previous: MdRootContent | null = null;
  let segmentStart = 0;

  const flushSegment = (end: number) => {
    const segment = nodes.slice(segmentStart, end);

    if (segment.every(isBlank)) return;

    const decoded = withoutSeparatorBreaks(
      convertNodesDeserialize(
        options.textWire === false
          ? [...segment]
          : stripEmptyParagraphMarkers(segment),
        marks,
        options
      ),
      options
    );

    if (decoded.length === 0) return;
    blocks.push(...toMarkdownBlockContent(options, decoded));
  };

  if (listDecoders) {
    const tokens = nodes.map(readListToken);
    const reader = createListReader(nodes, tokens, options);
    let lastText = -1;

    for (let index = 0; index < nodes.length; index++) {
      if (tokens[index]?.kind !== 'open') {
        if (!isBlank(nodes[index])) lastText = index;
        continue;
      }

      const parsed = reader.read(index);
      const decoded =
        parsed &&
        runMarkdownDecoders(
          listDecoders,
          parsed.list,
          marks,
          options,
          // The run's previous sibling is the last phrasing node before it,
          // or the list run that came before.
          lastText >= segmentStart ? nodes[lastText] : previous
        );

      if (parsed && decoded) {
        flushSegment(index);
        blocks.push(...decoded);
        previous = parsed.list;
        segmentStart = parsed.end;
        index = parsed.end - 1;
        continue;
      }

      // A run that does not read as a list stays literal as a whole.
      const end = parsed?.end ?? (reader.close.get(index) ?? index) + 1;

      lastText = end - 1;
      index = end - 1;
    }
  }
  flushSegment(nodes.length);

  return blocks;
};
