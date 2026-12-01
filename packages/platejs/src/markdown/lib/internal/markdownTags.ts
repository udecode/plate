import type { PhrasingContent, Root, Text as MdText } from 'mdast';
import type {
  MdxJsxAttribute,
  MdxJsxExpressionAttribute,
  MdxJsxFlowElement,
  MdxJsxTextElement,
} from 'mdast-util-mdx';
import type { Processor, Plugin as UnifiedPlugin } from 'unified';
import type { Point, Position } from 'unist';

import { preserveCharacterReferenceMeta } from './markdownBreaks';

/**
 * Registered Plate tags: CommonMark + GFM + math plus `<name …>` elements whose
 * names features register. Every other `<` stays CommonMark (autolinks, raw
 * HTML, literal text), so the grammar accepts every string. Tags become
 * `mdxJsxFlowElement` / `mdxJsxTextElement` nodes, the established MDAST shape
 * for JSX-like elements.
 */
export type MarkdownTagKind = 'block' | 'inline';
export type MarkdownTagRegistry = ReadonlyMap<string, MarkdownTagKind>;

export type MarkdownTagRepair = 'misplaced' | 'unclosed' | 'unmatched';

export type MarkdownTagElement = MdxJsxFlowElement | MdxJsxTextElement;

type TagData = {
  markdownTag?: {
    atEnd?: boolean;
    close?: Position;
    open: Position;
    raw: string;
    repair?: 'unclosed';
  };
  // The closing half of a demoted tag; its opening half carries the report.
  markdownTagClose?: boolean;
  markdownTagRepair?: 'misplaced' | 'unmatched';
};

export const getMarkdownTagRepair = (node: {
  data?: unknown;
}):
  | Readonly<{ atEnd: boolean; repair: MarkdownTagRepair; reported: boolean }>
  | undefined => {
  const data = node.data as TagData | undefined;

  if (data?.markdownTagRepair) {
    return {
      atEnd: false,
      repair: data.markdownTagRepair,
      reported: !data.markdownTagClose,
    };
  }
  if (data?.markdownTag?.repair) {
    return {
      atEnd: data.markdownTag.atEnd ?? false,
      repair: data.markdownTag.repair,
      reported: true,
    };
  }

  return undefined;
};

export const MARKDOWN_TAG_NAME = /^[A-Za-z][\w-]*$/;

const HTML_VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

// Minimal micromark protocol used by the constructs below.
type Code = number | null;
type State = (code: Code) => State | undefined;
type Token = { plateTag?: TagInfo; type: string };
type Effects = {
  check: (construct: Construct, ok: State, nok: State) => State;
  consume: (code: Code) => void;
  enter: (type: string) => Token;
  exit: (type: string) => Token;
};
type Construct = {
  concrete?: boolean;
  name?: string;
  partial?: boolean;
  resolveTo?: (events: unknown[], context: TokenizeContext) => unknown[];
  tokenize: (
    this: TokenizeContext,
    effects: Effects,
    ok: State,
    nok: State
  ) => State;
};
type TokenizeContext = {
  parser: { constructs: { flow: Record<number, Construct | Construct[]> } };
};

type TagInfo = {
  attributes: Array<{
    name: string;
    value: string | null;
  }>;
  closing: boolean;
  name: string;
  selfClosing: boolean;
};

const LT = 60;
const GT = 62;
const SLASH = 47;
const EQ = 61;
const DQ = 34;
const SQ = 39;
const DASH = 45;
const UNDERSCORE = 95;
const COLON = 58;
const DOT = 46;
const GRAVE = 96;

const isAsciiAlpha = (code: Code) =>
  code !== null && ((code >= 65 && code <= 90) || (code >= 97 && code <= 122));
const isAsciiAlphanumeric = (code: Code) =>
  isAsciiAlpha(code) || (code !== null && code >= 48 && code <= 57);
const isLineEnding = (code: Code) => code !== null && code < -2;
const isSpace = (code: Code) => code === -2 || code === -1 || code === 32;
const isNameContinue = (code: Code) =>
  isAsciiAlphanumeric(code) || code === DASH || code === UNDERSCORE;

// Tabs arrive as -2 followed by -1 virtual spaces.
const charOf = (code: number) =>
  code === -2 ? '\t' : code === -1 ? '' : String.fromCharCode(code);

const ENTITY = /&(?:#(\d+)|#[xX]([\dA-Fa-f]+)|(amp|apos|gt|lt|quot));/g;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"',
};

/** Decode the character references the attribute writer emits. */
export const decodeMarkdownTagAttribute = (value: string) =>
  value.replace(ENTITY, (match, decimal, hex, named) => {
    if (named) return NAMED_ENTITIES[named] ?? match;
    const codePoint = decimal
      ? Number.parseInt(decimal, 10)
      : Number.parseInt(hex, 16);

    return codePoint <= 0x10_ff_ff ? String.fromCodePoint(codePoint) : match;
  });

/**
 * Escape a quoted attribute value. Tags never span lines or end a table cell,
 * and Markdown turns a literal NUL into U+FFFD before the tag reader runs.
 */
export const escapeMarkdownTagAttribute = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\r', '&#13;')
    .replaceAll('|', '&#124;')
    .replaceAll('\0', '&#0;');

const tagStates = (
  effects: Effects,
  ok: State,
  nok: State,
  accept: (name: string) => boolean,
  tokenType: string
): State => {
  const info: TagInfo = {
    attributes: [],
    closing: false,
    name: '',
    selfClosing: false,
  };
  let attributeName = '';
  let value = '';
  let quote = 0;

  const consume = (code: Code, next: State) => {
    effects.consume(code);

    return next;
  };
  const start: State = (code) => {
    if (code !== LT) return nok(code);
    effects.enter(tokenType);

    return consume(code, afterLt);
  };
  const afterLt: State = (code) => {
    if (code === SLASH) {
      info.closing = true;

      return consume(code, nameStart);
    }

    return nameStart(code);
  };
  const nameStart: State = (code) => {
    if (code === null || !isAsciiAlpha(code)) return nok(code);
    info.name += charOf(code);

    return consume(code, nameInside);
  };
  const nameInside: State = (code) => {
    if (code !== null && isNameContinue(code)) {
      info.name += charOf(code);

      return consume(code, nameInside);
    }
    if (!accept(info.name)) return nok(code);

    return info.closing ? closingEnd(code) : between(code);
  };
  const closingEnd: State = (code) => {
    if (isSpace(code)) return consume(code, closingEnd);
    if (code === GT) return consume(code, done);

    return nok(code);
  };
  const between: State = (code) => {
    if (code === GT) return consume(code, done);
    if (code === SLASH) return consume(code, selfClose);
    if (isSpace(code)) return consume(code, attributeStart);

    return nok(code);
  };
  const attributeStart: State = (code) => {
    if (isSpace(code)) return consume(code, attributeStart);
    if (code === GT || code === SLASH) return between(code);
    if (
      code !== null &&
      (isAsciiAlpha(code) || code === UNDERSCORE || code === COLON)
    ) {
      attributeName = charOf(code);

      return consume(code, attributeNameInside);
    }

    return nok(code);
  };
  const attributeNameInside: State = (code) => {
    if (
      code !== null &&
      (isNameContinue(code) || code === COLON || code === DOT)
    ) {
      attributeName += charOf(code);

      return consume(code, attributeNameInside);
    }

    return attributeNameAfter(code);
  };
  const attributeNameAfter: State = (code) => {
    if (isSpace(code)) return consume(code, attributeNameAfter);
    if (code === EQ) return consume(code, valueBefore);
    info.attributes.push({ name: attributeName, value: null });

    return code === GT || code === SLASH ? between(code) : attributeStart(code);
  };
  const valueBefore: State = (code) => {
    if (isSpace(code)) return consume(code, valueBefore);
    value = '';
    if (code === DQ || code === SQ) {
      quote = code;

      return consume(code, quoted);
    }
    if (
      code === null ||
      isLineEnding(code) ||
      code === LT ||
      code === EQ ||
      code === GT ||
      code === GRAVE
    ) {
      return nok(code);
    }
    value = charOf(code);

    return consume(code, unquoted);
  };
  const quoted: State = (code) => {
    if (code === null || isLineEnding(code)) return nok(code);
    if (code === quote) {
      info.attributes.push({
        name: attributeName,
        value: decodeMarkdownTagAttribute(value),
      });

      return consume(code, between);
    }
    value += charOf(code);

    return consume(code, quoted);
  };
  const unquoted: State = (code) => {
    if (code === null || isLineEnding(code) || isSpace(code) || code === GT) {
      info.attributes.push({
        name: attributeName,
        value: decodeMarkdownTagAttribute(value),
      });

      return between(code);
    }
    if (
      code === DQ ||
      code === SQ ||
      code === LT ||
      code === EQ ||
      code === GRAVE
    ) {
      return nok(code);
    }
    value += charOf(code);

    return consume(code, unquoted);
  };
  const selfClose: State = (code) => {
    if (code !== GT) return nok(code);
    info.selfClosing = true;

    return consume(code, done);
  };
  const done: State = (code) => {
    effects.exit(tokenType).plateTag = info;

    return ok(code);
  };

  return start;
};

const findHtmlFlow = (context: TokenizeContext) => {
  const constructs = context.parser.constructs.flow[LT];
  const htmlFlow = (Array.isArray(constructs) ? constructs : [constructs]).find(
    (construct) => construct?.name === 'htmlFlow'
  );

  if (!htmlFlow) {
    throw new Error(
      'Markdown tag grammar requires the CommonMark htmlFlow construct.'
    );
  }

  return htmlFlow;
};

const tagSyntaxes = new WeakSet<object>();

/** Whether a micromark extension is the tag syntax `remarkMarkdownTags` adds. */
export const isMarkdownTagSyntax = (extension: unknown) =>
  tagSyntaxes.has(extension as object);

const createSyntax = (tags: MarkdownTagRegistry) => {
  const isRegistered = (name: string) => tags.has(name);
  const isBlock = (name: string) => tags.get(name) === 'block';

  // Lookahead: `<` or `</`, a registered name, then a tag boundary.
  const registeredTagAhead: Construct = {
    partial: true,
    tokenize(effects, ok, nok) {
      let name = '';
      const nameInside: State = (code) => {
        if (code !== null && isNameContinue(code)) {
          name += charOf(code);
          effects.consume(code);

          return nameInside;
        }
        if (
          !isRegistered(name) ||
          !(
            code === null ||
            code === GT ||
            code === SLASH ||
            isSpace(code) ||
            isLineEnding(code)
          )
        ) {
          return nok(code);
        }
        effects.exit('markdownTagProbe');

        return ok(code);
      };
      const nameStart: State = (code) =>
        isAsciiAlpha(code) ? nameInside(code) : nok(code);
      const afterLt: State = (code) => {
        if (code !== SLASH) return nameStart(code);
        effects.consume(code);

        return nameStart;
      };

      return (code) => {
        effects.enter('markdownTagProbe');
        effects.consume(code);

        return afterLt;
      };
    },
  };

  // A line of only registered block tags is flow. Like a thematic break it
  // may interrupt a paragraph, lazy lines included.
  const flow: Construct = {
    name: 'markdownTagFlow',
    tokenize(effects, ok, nok) {
      const tag: State = (code) =>
        tagStates(effects, afterTag, nok, isBlock, 'markdownTagFlowTag')(code);
      const end: State = (code) => {
        if (code === LT) return tag(code);
        if (code === null || isLineEnding(code)) {
          effects.exit('markdownTagFlow');

          return ok(code);
        }

        return nok(code);
      };
      const whitespace: State = (code) => {
        if (isSpace(code)) {
          effects.consume(code);

          return whitespace;
        }
        effects.exit('whitespace');

        return end(code);
      };
      const afterTag: State = (code) => {
        if (!isSpace(code)) return end(code);
        effects.enter('whitespace');

        return whitespace(code);
      };

      return (code) => {
        effects.enter('markdownTagFlow');

        return tag(code);
      };
    },
  };

  const text: Construct = {
    name: 'markdownTagText',
    tokenize(effects, ok, nok) {
      return tagStates(effects, ok, nok, isRegistered, 'markdownTagText');
    },
  };

  // Registered names never open a raw HTML block, which would otherwise
  // swallow the following lines (`details` and `summary` are HTML block names).
  const guardedHtmlFlow: Construct = {
    concrete: true,
    name: 'markdownTagGuardedHtmlFlow',
    resolveTo(events, context) {
      const htmlFlow = findHtmlFlow(context);

      return htmlFlow.resolveTo ? htmlFlow.resolveTo(events, context) : events;
    },
    tokenize(effects, ok, nok) {
      const run = findHtmlFlow(this).tokenize.call(this, effects, ok, nok);

      return (code) => effects.check(registeredTagAhead, nok, run)(code);
    },
  };

  return {
    disable: { null: ['htmlFlow'] },
    flow: { [LT]: [flow, guardedHtmlFlow] },
    text: { [LT]: text },
  };
};

type Marker = {
  flow: boolean;
  position: Position;
  raw: string;
  tag: TagInfo;
  type: 'markdownTagMarker';
};
type AnyNode = {
  children?: AnyNode[];
  data?: TagData;
  position?: Position;
  type: string;
  value?: string;
};

const toMdxAttributes = (
  attributes: TagInfo['attributes']
): MdxJsxAttribute[] =>
  attributes.map(({ name, value }) => ({
    name,
    type: 'mdxJsxAttribute',
    value,
  }));

const createFromMarkdown = (tags: MarkdownTagRegistry) => {
  type CompileContext = {
    enter: (node: unknown, token: Token) => void;
    exit: (token: Token) => void;
    sliceSerialize: (token: Token) => string;
  };
  const marker = (flow: boolean) =>
    function enterMarker(this: CompileContext, token: Token) {
      this.enter(
        {
          flow,
          raw: this.sliceSerialize(token),
          tag: token.plateTag,
          type: 'markdownTagMarker',
        },
        token
      );
    };
  const exit = function (this: CompileContext, token: Token) {
    this.exit(token);
  };

  const closeUnclosed = (element: AnyNode) => {
    const tag = element.data?.markdownTag;
    const last = element.children?.at(-1);

    if (tag) tag.repair = 'unclosed';
    if (last?.position && element.position) {
      element.position = {
        end: { ...last.position.end },
        start: element.position.start,
      };
    }
  };

  const isSpaceOnlyText = (node: AnyNode) =>
    node.type === 'text' && (node.value ?? '').trim() === '';

  const isOpeningBlockMarker = (node: AnyNode): node is AnyNode => {
    if (node.type !== 'markdownTagMarker') return false;
    const { tag } = node as unknown as Marker;

    return (
      !tag.closing &&
      !tag.selfClosing &&
      !HTML_VOID_TAGS.has(tag.name.toLowerCase()) &&
      tags.get(tag.name) === 'block'
    );
  };

  const isUnclosedInParagraph = (
    kids: readonly AnyNode[],
    startIndex: number,
    name: string
  ): boolean => {
    let depth = 0;

    for (let i = startIndex; i < kids.length; i += 1) {
      const child = kids[i];

      if (child?.type !== 'markdownTagMarker') continue;
      const { tag } = child as unknown as Marker;

      if (tag.name !== name || tag.selfClosing) continue;
      depth += tag.closing ? -1 : 1;
      if (depth <= 0) return false;
    }

    return depth > 0;
  };

  const LINE_BREAK_TRAILING_SPACES = /\r?\n[ \t]*$/;

  const findPeelableParagraphOpeners = (
    kids: readonly AnyNode[]
  ): Readonly<{
    afterKids: AnyNode[];
    beforeKids: AnyNode[];
    openers: AnyNode[];
  }> | null => {
    for (let i = 0; i < kids.length; i += 1) {
      const candidate = kids[i];

      if (!candidate || !isOpeningBlockMarker(candidate)) continue;

      const atStart = kids.slice(0, i).every(isSpaceOnlyText);
      const prev = i > 0 ? kids[i - 1] : undefined;
      const afterLineBreak =
        !atStart &&
        prev?.type === 'text' &&
        LINE_BREAK_TRAILING_SPACES.test(prev.value ?? '');

      if (!atStart && !afterLineBreak) continue;

      const openers: AnyNode[] = [];
      let cursor = i;

      while (cursor < kids.length) {
        while (cursor < kids.length && isSpaceOnlyText(kids[cursor])) {
          cursor += 1;
        }
        const current = kids[cursor];

        if (!current || !isOpeningBlockMarker(current)) break;
        const { tag } = current as unknown as Marker;

        if (!isUnclosedInParagraph(kids, cursor, tag.name)) break;

        let nextIdx = cursor + 1;

        while (nextIdx < kids.length && isSpaceOnlyText(kids[nextIdx])) {
          nextIdx += 1;
        }
        // Only peel when another registered block opener immediately follows
        // (e.g. `<details><summary>...`), never when prose follows a stray tag.
        if (!kids[nextIdx] || !isOpeningBlockMarker(kids[nextIdx])) break;

        openers.push(current);
        cursor = nextIdx;
      }

      if (openers.length === 0) continue;

      const beforeKids: AnyNode[] = [];

      if (afterLineBreak && prev) {
        beforeKids.push(...kids.slice(0, i - 1));
        const trimmedPrev = (prev.value ?? '').replace(
          LINE_BREAK_TRAILING_SPACES,
          ''
        );

        if (trimmedPrev.length > 0) {
          beforeKids.push({ ...prev, value: trimmedPrev });
        }
      }

      return {
        afterKids: kids.slice(cursor),
        beforeKids,
        openers,
      };
    }

    return null;
  };

  const hasLaterFlowCloser = (
    siblings: readonly AnyNode[],
    afterIndex: number,
    name: string
  ): boolean => {
    let depth = 0;

    for (let i = afterIndex + 1; i < siblings.length; i += 1) {
      const sibling = siblings[i];

      if (sibling?.type === 'markdownTagMarker') {
        const { tag } = sibling as unknown as Marker;

        if (
          tag.name !== name ||
          tag.selfClosing ||
          HTML_VOID_TAGS.has(tag.name.toLowerCase())
        ) {
          continue;
        }
        depth += tag.closing ? -1 : 1;
        if (depth < 0) return true;
      } else if (sibling?.type === 'paragraph' && sibling.children) {
        const peeled = findPeelableParagraphOpeners(sibling.children);

        if (peeled) {
          for (const opener of peeled.openers) {
            if ((opener as unknown as Marker).tag.name === name) {
              depth += 1;
            }
          }
        }
      }
    }

    return false;
  };

  const makeSubParagraph = (
    paragraph: AnyNode,
    children: AnyNode[]
  ): AnyNode => {
    const start = children[0]?.position?.start;
    const end = children.at(-1)?.position?.end;

    return {
      ...paragraph,
      children,
      position: start && end ? { end, start } : paragraph.position,
    };
  };

  const peelParagraphOpeners = (
    paragraph: AnyNode,
    siblings: readonly AnyNode[],
    siblingIndex: number
  ): AnyNode[] => {
    const kids = paragraph.children ?? [];
    const peeled = findPeelableParagraphOpeners(kids);

    if (!peeled) return [paragraph];

    const matchedOpeners: AnyNode[] = [];
    let unpeeledIndex = peeled.openers.length;

    for (let i = 0; i < peeled.openers.length; i += 1) {
      const opener = peeled.openers[i];
      const { tag } = opener as unknown as Marker;

      if (!hasLaterFlowCloser(siblings, siblingIndex, tag.name)) {
        unpeeledIndex = i;
        break;
      }
      matchedOpeners.push({ ...opener, flow: true } as AnyNode);
    }

    if (matchedOpeners.length === 0) return [paragraph];

    const out: AnyNode[] = [];

    if (peeled.beforeKids.length > 0) {
      out.push(makeSubParagraph(paragraph, peeled.beforeKids));
    }
    out.push(...matchedOpeners);
    const tailKids = [
      ...peeled.openers.slice(unpeeledIndex),
      ...peeled.afterKids,
    ];

    if (tailKids.length > 0) {
      out.push(makeSubParagraph(paragraph, tailKids));
    }

    return out;
  };

  // Tags pair among siblings of one container, so an unbalanced tag can never
  // escape its paragraph, list item or block quote. Leading unclosed block
  // openers on a paragraph peel into the enclosing flow container when a
  // matching flow closing tag follows there (e.g.
  // `<details><summary>Title</summary>\n\nBody\n\n</details>`).
  const pair = (parent: AnyNode) => {
    if (!parent.children) return;
    const out: AnyNode[] = [];
    const stack: AnyNode[] = [];
    const current = () => stack.at(-1)?.children ?? out;
    const processChild = (child: AnyNode) => {
      if (child.type !== 'markdownTagMarker') {
        pair(child);
        current().push(child);
        return;
      }
      const { flow, position, raw, tag } = child as unknown as Marker;

      if (tag.closing) {
        const index = stack.findLastIndex(
          (element) =>
            (element as unknown as MarkdownTagElement).name === tag.name
        );

        if (index === -1) {
          current().push({
            data: { markdownTagRepair: 'unmatched' },
            position,
            type: 'html',
            value: raw,
          });
          return;
        }
        for (const inner of stack.splice(index + 1).reverse()) {
          closeUnclosed(inner);
        }
        const element = stack.pop();

        if (element?.data?.markdownTag) {
          element.data.markdownTag.close = position;
        }
        if (element?.position) {
          element.position = {
            end: { ...position.end },
            start: element.position.start,
          };
        }
        return;
      }

      const element = {
        attributes: toMdxAttributes(tag.attributes),
        children: [],
        data: { markdownTag: { open: position, raw } },
        name: tag.name,
        position: { end: { ...position.end }, start: { ...position.start } },
        type: flow ? 'mdxJsxFlowElement' : 'mdxJsxTextElement',
      } as AnyNode;

      current().push(element);
      if (!tag.selfClosing && !HTML_VOID_TAGS.has(tag.name.toLowerCase())) {
        stack.push(element);
      }
    };

    const siblings = parent.children;

    for (let i = 0; i < siblings.length; i += 1) {
      const child = siblings[i];

      if (parent.type !== 'paragraph' && child.type === 'paragraph') {
        for (const piece of peelParagraphOpeners(child, siblings, i)) {
          processChild(piece);
        }
      } else {
        processChild(child);
      }
    }
    for (const open of stack.reverse()) closeUnclosed(open);
    parent.children = out;
  };

  return {
    enter: { markdownTagFlowTag: marker(true), markdownTagText: marker(false) },
    exit: { markdownTagFlowTag: exit, markdownTagText: exit },
    transforms: [
      (tree: Root) => {
        pair(tree as unknown as AnyNode);
      },
    ],
  };
};

const createSourceIndex = (source: string) => {
  const lineStarts = [0];
  const lineEnds: number[] = [];

  for (let index = 0; index < source.length; index++) {
    if (source[index] === '\r') {
      lineEnds.push(index);
      if (source[index + 1] === '\n') index += 1;
      lineStarts.push(index + 1);
    } else if (source[index] === '\n') {
      lineEnds.push(index);
      lineStarts.push(index + 1);
    }
  }
  lineEnds.push(source.length);

  const lineOf = (offset: number) => {
    let low = 0;
    let high = lineStarts.length - 1;

    while (low < high) {
      const middle = Math.ceil((low + high) / 2);

      if ((lineStarts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }

    return low;
  };

  return {
    lineEnd: (line: number) => lineEnds[line - 1] ?? source.length,
    lineStart: (line: number) => lineStarts[line - 1] ?? source.length,
    pointAt: (offset: number): Point => {
      const line = lineOf(offset);

      return {
        column: offset - (lineStarts[line] ?? 0) + 1,
        line: line + 1,
        offset,
      };
    },
  };
};

type SourceIndex = ReturnType<typeof createSourceIndex>;

// Legacy MDX output indents children two spaces per nesting level, so depth-2
// content reaches CommonMark's indented-code threshold. Dialect law: the body
// of a registered block element admits fenced code only; an indented code
// block directly inside one is Markdown.
const isIndentedCode = (node: AnyNode, source: string) =>
  node.type === 'code' &&
  node.position?.start.offset !== undefined &&
  !/^[ \t]{0,3}(?:`{3}|~{3})/.test(source.slice(node.position.start.offset));

const stripIndent = (text: string) => {
  let column = 0;
  let index = 0;

  while (index < text.length && column < 4) {
    if (text[index] === ' ') column += 1;
    else if (text[index] === '\t') column += 4 - (column % 4);
    else break;
    index += 1;
  }

  return index;
};

const rereadLegacyIndentation = (
  tree: AnyNode,
  source: string,
  index: SourceIndex,
  parse: (text: string) => Root,
  tags: MarkdownTagRegistry
) => {
  const reread = (code: AnyNode): AnyNode[] => {
    if (!code.position) return [code];
    const { end, start } = code.position;
    const prefix = start.column - 1;
    const lines: Array<{ removed: number; start: number }> = [];
    const texts: string[] = [];

    for (let { line } = start; line <= end.line; line += 1) {
      const lineStart = index.lineStart(line);
      const rest = source.slice(lineStart + prefix, index.lineEnd(line));
      const removed = prefix + stripIndent(rest);

      lines.push({ removed, start: lineStart });
      texts.push(source.slice(lineStart + removed, index.lineEnd(line)));
    }

    const fragmentSource = texts.join('\n');
    const fragment = parse(fragmentSource) as unknown as AnyNode;
    const fragmentIndex = createSourceIndex(fragmentSource);

    rereadLegacyIndentation(
      fragment,
      fragmentSource,
      fragmentIndex,
      parse,
      tags
    );
    normalizeBlocks(fragment, tags, fragmentSource, fragmentIndex);

    const fragmentStarts = [0];

    for (const text of texts.slice(0, -1)) {
      fragmentStarts.push((fragmentStarts.at(-1) ?? 0) + text.length + 1);
    }
    const remapPoint = (point: Point): Point => {
      const offset = point.offset ?? 0;
      let line = fragmentStarts.length - 1;

      while (line > 0 && (fragmentStarts[line] ?? 0) > offset) line -= 1;
      const origin = lines[line] ?? { removed: prefix, start: 0 };

      return index.pointAt(
        origin.start + origin.removed + (offset - (fragmentStarts[line] ?? 0))
      );
    };
    const remap = (node: AnyNode) => {
      if (node.position) {
        node.position = {
          end: remapPoint(node.position.end),
          start: remapPoint(node.position.start),
        };
      }
      const tagData = node.data?.markdownTag;

      if (tagData) {
        tagData.open = {
          end: remapPoint(tagData.open.end),
          start: remapPoint(tagData.open.start),
        };
        if (tagData.close) {
          tagData.close = {
            end: remapPoint(tagData.close.end),
            start: remapPoint(tagData.close.start),
          };
        }
      }
      node.children?.forEach(remap);
    };
    const children = fragment.children ?? [];

    children.forEach(remap);

    return children;
  };

  const visit = (node: AnyNode) => {
    if (!node.children) return;
    if (node.type === 'mdxJsxFlowElement') {
      node.children = node.children.flatMap((child) =>
        isIndentedCode(child, source) ? reread(child) : [child]
      );
    }
    node.children.forEach(visit);
  };

  visit(tree);
};

const LEADING_LINE_ENDING = /^[ \t]*(?:\r\n|\r|\n)/;
const TRAILING_LINE_ENDING = /(?:\r\n|\r|\n)[ \t]*$/;

// A line holding only a registered block element is a block, even inside a
// paragraph (`<summary>Title</summary>` followed by body text). A block tag
// anywhere else in phrasing is literal source, never a block in a paragraph.
const normalizeBlocks = (
  tree: AnyNode,
  tags: MarkdownTagRegistry,
  source: string,
  index: SourceIndex
) => {
  const isBlockElement = (node: AnyNode | undefined) =>
    node?.type === 'mdxJsxTextElement' &&
    tags.get((node as unknown as MarkdownTagElement).name ?? '') === 'block';

  const rawSlice = (node: AnyNode): string | undefined => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;

    return typeof start === 'number' && typeof end === 'number'
      ? source.slice(start, end)
      : undefined;
  };

  const isWhitespaceText = (node: AnyNode) =>
    node.type === 'text' && (rawSlice(node) ?? node.value ?? '').trim() === '';

  const trimText = (node: AnyNode, side: 'end' | 'start'): AnyNode | null => {
    if (node.type !== 'text') return node;
    const text = node.value ?? '';
    const pattern =
      side === 'start' ? LEADING_LINE_ENDING : TRAILING_LINE_ENDING;
    const raw = rawSlice(node);
    const match = pattern.exec(raw ?? text);

    if (!match) return node;
    const matched = match[0];
    const normalized = matched.replaceAll(/\r\n?/g, '\n');
    const textLength = (
      side === 'start' ? text.startsWith(matched) : text.endsWith(matched)
    )
      ? matched.length
      : (
            side === 'start'
              ? text.startsWith(normalized)
              : text.endsWith(normalized)
          )
        ? normalized.length
        : 0;

    if (textLength === 0) return node;
    const value =
      side === 'start'
        ? text.slice(textLength)
        : text.slice(0, text.length - textLength);

    if (!value) return null;
    const trimmed: AnyNode = node.position
      ? {
          ...node,
          position:
            side === 'start'
              ? {
                  end: node.position.end,
                  start: index.pointAt(
                    (node.position.start.offset ?? 0) + matched.length
                  ),
                }
              : {
                  end: index.pointAt(
                    (node.position.end.offset ?? 0) - matched.length
                  ),
                  start: node.position.start,
                },
          value,
        }
      : { ...node, value };

    preserveCharacterReferenceMeta(
      node as unknown as MdText,
      trimmed as unknown as MdText
    );

    return trimmed;
  };

  const toFlow = (element: AnyNode): AnyNode => ({
    ...element,
    children:
      (element.children?.length ?? 0) > 0
        ? [
            {
              children: element.children,
              position: element.position,
              type: 'paragraph',
            },
          ]
        : [],
    type: 'mdxJsxFlowElement',
  });

  const splitParagraph = (paragraph: AnyNode): AnyNode[] => {
    const kids = paragraph.children ?? [];
    const startsLine = (at: number) => {
      const previous = kids[at - 1];

      return (
        previous === undefined ||
        (previous.type === 'text' &&
          TRAILING_LINE_ENDING.test(
            rawSlice(previous) ?? previous.value ?? ''
          )) ||
        (at > 0 && kids.slice(0, at).every(isWhitespaceText))
      );
    };
    const endsLine = (at: number) => {
      const next = kids[at + 1];

      return (
        next === undefined ||
        (next.type === 'text' &&
          LEADING_LINE_ENDING.test(rawSlice(next) ?? next.value ?? '')) ||
        kids.slice(at + 1).every(isWhitespaceText)
      );
    };

    if (!kids.some(isBlockElement)) return [paragraph];

    const result: AnyNode[] = [];
    let buffer: AnyNode[] = [];
    let dropLeading = false;
    const flush = () => {
      const tail = buffer.at(-1);

      if (tail) {
        const last = trimText(tail, 'end');

        buffer = last ? [...buffer.slice(0, -1), last] : buffer.slice(0, -1);
      }
      const first = buffer[0]?.position;
      const final = buffer.at(-1)?.position;

      if (buffer.some((child) => !isWhitespaceText(child))) {
        result.push({
          children: buffer,
          position:
            first && final ? { end: final.end, start: first.start } : undefined,
          type: 'paragraph',
        });
      }
      buffer = [];
    };

    kids.forEach((child, at) => {
      if (isBlockElement(child) && startsLine(at) && endsLine(at)) {
        flush();
        result.push(toFlow(child));
        dropLeading = true;

        return;
      }
      const kept = dropLeading ? trimText(child, 'start') : child;

      dropLeading = false;
      if (kept) buffer.push(kept);
    });
    flush();

    return result;
  };

  const demote = (node: AnyNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (
        node.type === 'tableCell' &&
        isBlockElement(child) &&
        child.children?.length === 0
      ) {
        return [child];
      }
      demote(child);
      const tag = child.data?.markdownTag;

      if (!isBlockElement(child) || !tag) return [child];
      const open: AnyNode = {
        data: { markdownTagRepair: 'misplaced' },
        position: tag.open,
        type: 'html',
        value: tag.raw,
      };
      const close: AnyNode[] = !tag.close
        ? []
        : [
            {
              data: {
                markdownTagClose: true,
                markdownTagRepair: 'misplaced',
              },
              position: tag.close,
              type: 'html',
              value: `</${(child as unknown as MarkdownTagElement).name}>`,
            },
          ];

      return [open, ...(child.children ?? []), ...close];
    });
  };

  const visit = (node: AnyNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) =>
      child.type === 'paragraph' ? splitParagraph(child) : [child]
    );
    for (const child of node.children) {
      if (
        child.type === 'paragraph' ||
        child.type === 'heading' ||
        child.type === 'tableCell'
      ) {
        demote(child);
      } else {
        visit(child);
      }
    }
  };

  visit(tree);
};

export const markdownTextEnd = (source: string) => source.trimEnd().length;

const markUnclosedAtEnd = (tree: AnyNode, source: string) => {
  const end = markdownTextEnd(source);
  const visit = (node: AnyNode) => {
    const tag = node.data?.markdownTag;

    if (tag?.repair === 'unclosed' && (node.position?.end.offset ?? 0) >= end) {
      tag.atEnd = true;
    }
    node.children?.forEach(visit);
  };

  visit(tree);
};

type ToMarkdownState = {
  containerFlow: (node: unknown, info: unknown) => string;
  handle: (
    node: unknown,
    parent: unknown,
    state: ToMarkdownState,
    info: unknown
  ) => string;
  containerPhrasing: (node: unknown, info: unknown) => string;
  createTracker: (info: unknown) => {
    current: () => Record<string, unknown>;
    move: (value: string) => string;
  };
  enter: (construct: string) => () => void;
};

const serializeAttributes = (
  attributes: ReadonlyArray<MdxJsxAttribute | MdxJsxExpressionAttribute>
) =>
  attributes
    .map((attribute) => {
      if (attribute.type !== 'mdxJsxAttribute') return '';
      const { name, value } = attribute;

      if (value === null || value === undefined) return ` ${name}`;
      const text = typeof value === 'object' ? value.value : value;

      return ` ${name}="${escapeMarkdownTagAttribute(text)}"`;
    })
    .join('');

const countTagOpeners = (text: string) =>
  text.match(/<[!/?A-Za-z]/g)?.length ?? 0;

const countMarkupTagOpeners = (nodes: readonly PhrasingContent[]): number =>
  nodes.reduce((count, node) => {
    if (node.type === 'html') return count + countTagOpeners(node.value);
    const selfClosing = 'children' in node && node.children.length === 0;
    const own =
      node.type === 'mdxJsxTextElement'
        ? (selfClosing ? 1 : 2) +
          countTagOpeners(serializeAttributes(node.attributes))
        : 0;

    return (
      count +
      own +
      ('children' in node ? countMarkupTagOpeners(node.children) : 0)
    );
  }, 0);

// Blank lines around block children and no indentation, so nesting never
// reaches CommonMark's indented-code threshold. A block holding one
// single-line paragraph stays on one line (`<summary>Title</summary>`); the
// reader's line rule reads it back as a block. CommonMark reads a line that
// opens with a block tag name such as `summary` as raw HTML, where a
// backslash escapes nothing, so a line that prints a tag opener its raw HTML
// and inline tags do not hold takes the block form.
const toMarkdown = {
  handlers: {
    mdxJsxFlowElement(
      node: MdxJsxFlowElement,
      _parent: unknown,
      state: ToMarkdownState,
      info: unknown
    ) {
      const open = `<${node.name}${serializeAttributes(node.attributes)}`;

      if (node.children.length === 0) return `${open} />`;
      const exit = state.enter('mdxJsxFlowElement');
      const [only] = node.children;

      if (node.children.length === 1 && only?.type === 'paragraph') {
        const line = state.handle(only, node, state, {
          ...(info as object),
          after: '<',
          before: '>',
        });

        if (
          !line.includes('\n') &&
          countTagOpeners(line) === countMarkupTagOpeners(only.children)
        ) {
          exit();

          return `${open}>${line}</${node.name}>`;
        }
      }
      const body = state.containerFlow(node, info);

      exit();

      return `${open}>\n\n${body}\n\n</${node.name}>`;
    },
    mdxJsxTextElement(
      node: MdxJsxTextElement,
      _parent: unknown,
      state: ToMarkdownState,
      info: unknown
    ) {
      const open = `<${node.name}${serializeAttributes(node.attributes)}`;

      if (node.children.length === 0) return `${open} />`;
      const exit = state.enter('mdxJsxTextElement');
      const tracker = state.createTracker(info);

      tracker.move(`${open}>`);
      const body = state.containerPhrasing(node, {
        ...tracker.current(),
        after: '<',
        before: '>',
      });

      exit();

      return `${open}>${body}</${node.name}>`;
    },
  },
};

/**
 * Remark plugin installing registered Plate tags. The Markdown runtime
 * installs it with the registry compiled from feature mappings.
 */
export const remarkMarkdownTags: UnifiedPlugin<
  [Readonly<{ tags: MarkdownTagRegistry }>],
  Root
> = function (this: Processor, { tags }) {
  const data = this.data() as {
    fromMarkdownExtensions?: unknown[];
    micromarkExtensions?: unknown[];
    toMarkdownExtensions?: unknown[];
  };
  const syntax = createSyntax(tags);

  tagSyntaxes.add(syntax);
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(createFromMarkdown(tags));
  (data.toMarkdownExtensions ??= []).push(toMarkdown);

  return (tree, file) => {
    const source = String(file.value);
    const index = createSourceIndex(source);

    rereadLegacyIndentation(
      tree as unknown as AnyNode,
      source,
      index,
      (text) => this.parse(text) as Root,
      tags
    );
    normalizeBlocks(tree as unknown as AnyNode, tags, source, index);
    markUnclosedAtEnd(tree as unknown as AnyNode, source);
  };
};

/**
 * Serialize-side counterpart of `remarkMarkdownTags`: installs only the tag
 * writer, so parse-only normalization never rewrites encoder output.
 */
export const remarkMarkdownTagWriter: UnifiedPlugin<[], Root> = function (
  this: Processor
) {
  const data = this.data() as { toMarkdownExtensions?: unknown[] };

  (data.toMarkdownExtensions ??= []).push(toMarkdown);
};
