import type { MdxJsxFlowElement, MdxJsxTextElement } from 'mdast-util-mdx';
import type { Position } from 'unist';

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

export type TagData = {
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

export const HTML_VOID_TAGS = new Set([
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
export type Token = { plateTag?: TagInfo; type: string };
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

export type TagInfo = {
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
const decodeMarkdownTagAttribute = (value: string) =>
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

export const tagSyntaxes = new WeakSet<object>();

/** Whether a micromark extension is the tag syntax `remarkMarkdownTags` adds. */
export const isMarkdownTagSyntax = (extension: unknown) =>
  tagSyntaxes.has(extension as object);

export const createSyntax = (tags: MarkdownTagRegistry) => {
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
