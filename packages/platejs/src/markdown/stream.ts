import {
  ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  sameValue,
  type TextNode,
} from '../core';
import { countWork } from '../core/ports';
import {
  assertErrorFirstDiagnostics,
  assertOptionsObject,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import type { MarkdownPart } from './decode';
import {
  MarkdownDiagnostics,
  reportMarkdownByteLimit,
  utf8ByteLength,
} from './diagnostics';
import { parseBlocks } from './grammar/blocks';
import {
  lineStart,
  match,
  references,
  type References,
  trim,
} from './grammar/text';
import type { Nodes, RootContent } from './mdast';
import {
  checkFragment,
  checkParagraphsLand,
  checkUnlandedParagraphConflict,
  type ConvertOptions,
  convertText,
  deliverInline,
  nodesOf,
  normalizeDocumentChildren,
  parseMarkdownInlineWithRuntime,
  parseMarkdownSliceWithRuntime,
  reportMalformedText,
  splitInline,
  type TextPlace,
} from './parse';
import { getMarkdownParser } from './parser';
import { BYTE_ORDER_MARK } from './read';
import {
  type MarkdownRuntime,
  type MarkdownRuntimeState,
  withMarkdownRuntime,
} from './runtime';
import type {
  MarkdownDiagnostic,
  MarkdownParsePolicy,
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamOptions,
  MarkdownStreamSnapshot,
  MarkdownWarningDiagnostic,
  Value,
} from './types';

type Read = NonNullable<ReturnType<typeof convertText>>;

/** Text that nothing below can change, except a definition it asks for. */
type Settled = {
  blocks: readonly Descendant[];
  diagnostics: readonly MarkdownWarningDiagnostic[];
  readonly place: TextPlace;
  /** The block before the text. */
  readonly previous: RootContent | null;
  readonly text: string;
};

/** The first lines of the open code or table, which reads leave out. */
type Gap = Readonly<{
  /** The first lines of the text, which every read needs. */
  head: Readonly<{ length: number; lines: number }>;
  /** How many characters and lines are left out behind the head. */
  length: number;
  lines: number;
  /** What the lines became: the text of code, or the rows of a table. */
  content: string | readonly Descendant[];
  diagnostics: readonly MarkdownWarningDiagnostic[];
  /** The syntax nodes in them. */
  nodes: number;
}>;

/** What a stream knows about its source so far. */
type Progress = {
  settled: Settled[];
  /** The settled texts that asked for each label. */
  askers: Map<string, Set<Settled>>;
  /** The definitions in the settled texts. */
  refs: References;
  /** Where the open text starts, which every read reads again. */
  place: TextPlace;
  /** The block and the number of syntax nodes before the open text. */
  previous: RootContent | null;
  before: number;
  /** The nodes of the open text, as last shown. */
  shown: readonly Descendant[];
  /** The labels that the open text asked for. */
  asked: Set<string>;
  /** All definitions, as the last read found them. */
  known: References;
  /** The open text is one line of prose without any mark. */
  isProse: boolean;
  gap: Gap | null;
  /** A row changed what stands above it, so every line has to be read. */
  isWhole: boolean;
};

const start = (): Progress => ({
  asked: new Set(),
  askers: new Map(),
  before: 0,
  gap: null,
  isProse: false,
  isWhole: false,
  known: references(),
  place: { lines: 0, offset: 0 },
  previous: null,
  refs: references(),
  settled: [],
  shown: [],
});

const isSameList = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, at) => item === b[at]);

/** `next`, with the parts of `last` that equal its own. Both are frozen. */
const share = <T>(last: unknown, next: T): T => {
  if (last === next || !last || !next) return next;
  if (typeof last !== 'object' || typeof next !== 'object') return next;
  if (Array.isArray(last) || Array.isArray(next)) {
    if (!Array.isArray(last) || !Array.isArray(next)) return next;
    const items = next.map((item, at) => share(last[at], item));

    if (isSameList(items, last)) return last as T;

    return isSameList(items, next) ? next : (Object.freeze(items) as T);
  }
  const before = last as Record<string, unknown>;
  const entries = Object.entries(next).map(
    ([key, value]) => [key, share(before[key], value)] as const
  );
  const isSame =
    entries.length === Object.keys(before).length &&
    entries.every(([key, value]) => key in before && value === before[key]);

  if (isSame) return last as T;

  return entries.every(([key, value]) => value === Reflect.get(next, key))
    ? next
    : (Object.freeze(Object.fromEntries(entries)) as T);
};

const countNodes = (node: Nodes): number =>
  'children' in node
    ? (node.children as Nodes[]).reduce(
        (sum, child) => sum + countNodes(child),
        1
      )
    : 1;

const countLines = (text: string): number =>
  text.match(/\r\n?|\n/g)?.length ?? 0;

/** Where a diagnostic points, or -1 when it names no place. */
const offsetOf = (diagnostic: MarkdownDiagnostic): number =>
  ('source' in diagnostic ? diagnostic.source?.start?.offset : undefined) ?? -1;
const startOf = ({ position }: RootContent): number =>
  position?.start.offset ?? 0;

/** Whether every block has a place in the source, one behind the other. */
const isInOrder = (parts: readonly MarkdownPart[]): boolean => {
  let last = 0;

  return parts.every(({ root: { position } }) => {
    const { end, start: from } = position ?? {};
    const isBehind =
      from?.offset !== undefined &&
      end?.offset !== undefined &&
      last <= from.offset &&
      from.offset <= end.offset;

    last = end?.offset ?? 0;

    return isBehind;
  });
};

/** Blocks that their own last line ends. */
const CLOSED = /^(?:code|heading|html|math|thematicBreak)$/;
/** Blocks that text on the next line may go on. */
const OPEN = /^(?:blockquote|footnoteDefinition|list|paragraph|table)$/;
const LINE = /[^\r\n]*[\r\n]/y;
/** Without the text above it, a header without a pipe could start another block. */
const TABLE_HEAD = / {0,3}\|[^\r\n]*(?:\r\n|\n|\r(?!\n))[^\r\n]*[\r\n]/y;

/**
 * Whether the text from `from` on, the line where `root` starts, reads the same
 * without the text above it, whatever follows.
 */
const isApart = (
  text: string,
  above: RootContent,
  root: RootContent,
  from: number
): boolean => {
  const end = above.position?.end.offset ?? 0;

  if (from < end) return false;
  const between = text.slice(end, from).replace(/\r\n?/g, '\n');
  // An open line may still become an item, a rule or an underline.
  const isWhole = !!match(
    root.type === 'table' ? TABLE_HEAD : LINE,
    text,
    from
  );

  if (/\n[ \t]*\n$/.test(between)) return above.type !== 'list' || isWhole;

  return (
    !between.trim() &&
    (CLOSED.test(root.type) || OPEN.test(root.type)) &&
    (CLOSED.test(above.type) || (OPEN.test(above.type) && isWhole))
  );
};

/** What starts syntax in prose, or goes on some that stands before it. */
const MARKS = /[\0\t*_~[\]()\\`<>:&|#$!@;\n\r\uFFFD]| {2}|www\.|http/i;
const PROSE = /^ ?(?![-+= ]|\d{1,9}(?:[.)]|$))/;

/** The text of nodes that hold nothing but one text without marks. */
const proseOf = ([node, ...rest]: readonly Descendant[]): string | null => {
  const [leaf, ...others] =
    node && isElementNode(node) ? node.children : [node];

  return leaf &&
    isTextNode(leaf) &&
    Object.keys(leaf).length === 1 &&
    rest.length + others.length === 0
    ? leaf.text
    : null;
};

const usesOnly = (
  { formats }: MarkdownRuntime,
  node: string,
  owner: string
): boolean => {
  const decoders = formats.decodeByNode.get(node);

  return decoders?.length === 1 && decoders[0].owner === owner;
};

/** What a block has besides the lines that a gap leaves out. */
const headOf = (block: Descendant | undefined, { content }: Gap) => ({
  ...block,
  children:
    typeof content === 'string' ? null : (block as ElementNode).children[0],
});

/** Puts what a gap leaves out back into the first block. */
const fill = (
  [block, ...rest]: readonly Descendant[],
  { content }: Gap
): readonly Descendant[] => {
  const [first, ...others] = (block as ElementNode).children;
  const children =
    typeof content === 'string'
      ? [Object.freeze({ text: content + (first as TextNode).text })]
      : [first, ...content, ...others];

  return [
    Object.freeze({
      ...block,
      children: Object.freeze(children),
    }),
    ...rest,
  ];
};

/**
 * Reads source while it arrives. Each update reads the open text at the end of
 * the source, and settles the blocks in it that no later text can change.
 */
export const createMarkdownStream = <V extends Value = Value>(
  editor: Editor,
  getPluginState: () => MarkdownRuntimeState,
  getOwnerStates: () => readonly unknown[],
  options: MarkdownStreamOptions = {}
): MarkdownStream<V> => {
  assertOptionsObject('Markdown stream', options, true);
  const { incompleteLinks = 'placeholder', mode = 'blocks' } = options;

  if (mode !== 'blocks' && mode !== 'inline') {
    throw new TypeError('Markdown stream mode must be "blocks" or "inline".');
  }
  if (incompleteLinks !== 'placeholder' && incompleteLinks !== 'text') {
    throw new TypeError(
      'Markdown stream incompleteLinks must be "placeholder" or "text".'
    );
  }
  const limits = resolveTextParseLimits('Markdown', options.limits);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const policy: MarkdownParsePolicy = { limits, lossPolicy: 'allow' };
  let source = '';
  /** The source without half characters. */
  let text = '';
  /** The first half of a character that the end of the source splits. */
  let half = '';
  let bytes = 0;
  let malformed: MarkdownWarningDiagnostic | undefined;
  let progress = start();
  let snapshot: MarkdownStreamSnapshot | null = null;
  let result: MarkdownSliceParseResult<V> | null = null;
  let bound: readonly unknown[] = [];

  const forget = (): void => {
    progress = start();
    snapshot = null;
    result = null;
  };
  const reset = (): void => {
    forget();
    source = '';
    text = '';
    half = '';
    bytes = 0;
    malformed = undefined;
  };
  /** Runs with the current plugins. Other ones make what is known void. */
  const run = <T>(action: (runtime: MarkdownRuntime) => T): T =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) => {
      const now = [getMarkdownParser(runtime), ...getOwnerStates()];

      if (!isSameList(bound, now)) forget();
      bound = now;

      return action(runtime);
    });
  const add = (chunk: string): void => {
    const added = half + chunk;
    const whole = added.replace(/[\uD800-\uDBFF]$/, '');

    bytes += utf8ByteLength(chunk, half !== '').bytes;
    source += chunk;
    half = added.slice(whole.length);
    if (!malformed && !whole.isWellFormed()) {
      const found = new MarkdownDiagnostics();

      reportMalformedText(text + whole, true, found);
      [malformed] = found.warnings();
    }
    text += whole.toWellFormed();
  };

  /** Turns a part of the text into nodes, or returns null after a failure. */
  const read = (
    runtime: MarkdownRuntime,
    part: string,
    diagnostics: MarkdownDiagnostics,
    how: ConvertOptions & Readonly<{ place: TextPlace }>
  ): Read | null => {
    const { gap, offset } = how.place;
    const at = malformed ? offsetOf(malformed) - offset : -1;

    countWork('markdown.streamRead');
    countWork('markdown.streamReadCharacter', part.length);
    if (malformed && at >= 0 && at < part.length + (gap?.offset ?? 0)) {
      diagnostics.report(malformed);
    }

    return convertText(runtime, part, policy, diagnostics, {
      ...how,
      source: text,
    });
  };
  /**
   * The blocks of a read. A preview fits each block that the schema refuses on
   * its own, so what it shows does not depend on what is read together.
   */
  const deliver = (
    runtime: MarkdownRuntime,
    { parts }: Read,
    diagnostics: MarkdownDiagnostics
  ): Readonly<{ blocks: readonly Descendant[]; isFitted: boolean }> | null => {
    const { schema } = runtime.state;
    const { content } = ContentSlice.closed(
      normalizeDocumentChildren(runtime, nodesOf(parts))
    );
    const isValid = (nodes: readonly Descendant[]): boolean => {
      try {
        schema.assertFragment(nodes);

        return true;
      } catch {
        return false;
      }
    };

    if (diagnostics.failure()) return null;
    if (!checkParagraphsLand(runtime, content, diagnostics)) return null;
    if (isValid(content)) return { blocks: content, isFitted: false };
    const blocks = content.map((block) =>
      isValid([block]) ? block : schema.fitBlock(block)
    );

    return checkFragment(runtime, blocks, diagnostics)
      ? { blocks: Object.freeze(blocks), isFitted: true }
      : null;
  };
  const publish = (
    diagnostics: readonly MarkdownDiagnostic[],
    isOk: boolean
  ): MarkdownStreamSnapshot => {
    const { settled, shown } = progress;
    const all = [
      ...settled.flatMap((part) => part.diagnostics),
      ...diagnostics,
    ];
    const next = isOk
      ? {
          diagnostics: Object.freeze(all as MarkdownWarningDiagnostic[]),
          nodes: Object.freeze([
            ...settled.flatMap(({ blocks }) => blocks),
            ...shown,
          ]),
          ok: true as const,
        }
      : {
          diagnostics: assertErrorFirstDiagnostics('Markdown', all),
          ok: false as const,
        };

    const shownNow =
      snapshot && sameValue(snapshot, next) ? snapshot : Object.freeze(next);

    snapshot = shownNow;

    return shownNow;
  };

  const noteAsker = (part: Settled, labels: Iterable<string>): void => {
    for (const label of labels) {
      const parts = progress.askers.get(label);

      if (parts) parts.add(part);
      else progress.askers.set(label, new Set([part]));
    }
  };
  /** Reads a settled text again, for definitions that came after it. */
  const readAgain = (
    runtime: MarkdownRuntime,
    part: Settled,
    known: References
  ): boolean => {
    const { place, previous } = part;
    const diagnostics = new MarkdownDiagnostics();
    const labels = new Set<string>();
    const found = read(runtime, part.text, diagnostics, {
      goesOn: true,
      place,
      previous,
      refs: { ...references(known), seen: (label) => labels.add(label) },
    });
    const delivered = found && deliver(runtime, found, diagnostics);

    if (!delivered) return false;
    part.blocks = share(part.blocks, delivered.blocks);
    part.diagnostics = diagnostics.warnings();
    noteAsker(part, labels);

    return true;
  };
  /**
   * Brings the settled texts up to the definitions of the last read. Returns
   * false when the open text needs another read.
   */
  const refer = (runtime: MarkdownRuntime, refs: References): boolean => {
    const { asked, askers, gap, known } = progress;
    const stale = new Set<Settled>();
    let isKept = true;

    for (const label of [...known.links.keys(), ...refs.links.keys()]) {
      if (sameValue(known.links.get(label), refs.links.get(label))) continue;
      askers.get(label)?.forEach((part) => stale.add(part));
      isKept &&= !gap || !asked.has(label);
    }
    progress.known = refs;
    if (!isKept) progress.gap = null;
    for (const part of stale) {
      if (readAgain(runtime, part, refs)) continue;
      progress = start();

      return false;
    }

    return isKept;
  };
  /** Settles the open text above the last line that reads the same without it. */
  const settle = (
    runtime: MarkdownRuntime,
    { parts, unsure }: Read,
    warnings: readonly MarkdownWarningDiagnostic[]
  ): void => {
    const { asked, before, gap, known, place, previous, refs, shown } =
      progress;
    const isBlock = (node: Descendant | undefined) =>
      !node || (isElementNode(node) && !runtime.state.schema.isInline(node));

    for (let at = parts.length - 1; at > 0; at -= 1) {
      const { root } = parts[at];
      const { root: above } = parts[at - 1];
      const offset = lineStart(text, startOf(root));
      const settled = parts.slice(0, at);
      const nodes = nodesOf(settled);

      if (
        offset - place.offset - (gap?.length ?? 0) > unsure ||
        !isBlock(nodes.at(-1)) ||
        !isApart(text, above, root, offset)
      ) {
        continue;
      }
      const { length } = normalizeDocumentChildren(runtime, nodes);
      const part: Settled = {
        blocks: shown.slice(0, length),
        diagnostics: warnings.filter((warning) => offsetOf(warning) < offset),
        place,
        previous,
        text: text.slice(place.offset, offset),
      };

      noteAsker(part, asked);
      if (known.links.size > 0) {
        parseBlocks(part.text, getMarkdownParser(runtime).syntax, {
          from: Number(!place.offset && text.startsWith(BYTE_ORDER_MARK)),
          maxDepth: limits.maxDepth,
          refs,
        });
      }
      progress.settled.push(part);
      progress = {
        ...progress,
        asked: new Set(),
        before: settled.reduce(
          (sum, { root: node }) => sum + countNodes(node),
          before + (gap?.nodes ?? 0)
        ),
        gap: null,
        isWhole: false,
        place: { lines: place.lines + countLines(part.text), offset },
        previous: above,
        shown: shown.slice(length),
      };

      return;
    }
  };
  /**
   * Leaves the first lines of a long code or table out of the next reads. The
   * last two stay, since the open one may still change what it belongs to.
   */
  const leaveOut = (
    runtime: MarkdownRuntime,
    { growing, parts, tree }: Read,
    part: string,
    warnings: readonly MarkdownWarningDiagnostic[]
  ): void => {
    const { gap, isWhole, place, shown } = progress;
    const isTable = growing?.kind === 'table';

    if (
      isWhole ||
      parts.length !== 1 ||
      shown.length !== 1 ||
      growing?.depth !== 1 ||
      // A tag element may stand around it.
      parts[0].root.type !== growing.kind ||
      !(isTable
        ? usesOnly(runtime, 'table', 'table')
        : growing.kind === 'code' &&
          growing.fence &&
          usesOnly(runtime, 'code', 'codeBlock'))
    ) {
      return;
    }
    const starts = growing.starts.slice(Number(isTable));
    const lines = starts.length - 2;

    if (lines < 1) return;
    const first = lineStart(part, starts[0]);
    const head = gap?.head ?? {
      length: first,
      lines: countLines(part.slice(0, first)),
    };
    const length =
      (gap?.length ?? 0) + lineStart(part, starts[lines]) - head.length;
    const { children } = shown[0] as ElementNode;
    const [root] = tree.children;
    const rows =
      root?.type === 'table' ? root.children.slice(1, 1 + lines) : [];
    const kept = growing.lines.slice(-2).join('\n').length;

    progress.gap = {
      content: isTable
        ? children.slice(1, -2)
        : (children[0] as TextNode).text.slice(0, kept ? -kept : undefined),
      diagnostics: warnings.filter((warning) => {
        const offset = offsetOf(warning) - place.offset;

        return offset >= head.length && offset < head.length + length;
      }),
      head,
      length,
      lines: (gap?.lines ?? 0) + lines,
      nodes: rows.reduce((sum, row) => sum + countNodes(row), gap?.nodes ?? 0),
    };
  };
  /** Whether the open text is prose, to which words may come without a read. */
  const isProse = (runtime: MarkdownRuntime): boolean => {
    const { isPlain, syntax } = getMarkdownParser(runtime);
    const open = text.slice(progress.place.offset);

    return (
      isPlain &&
      !syntax.mdx &&
      usesOnly(runtime, 'paragraph', 'markdown') &&
      usesOnly(runtime, 'text', 'markdown') &&
      PROSE.test(open) &&
      !MARKS.test(open) &&
      proseOf(progress.shown) === trim(open)
    );
  };
  /** Adds the words from `from` on to prose, unless they may be more than that. */
  const addWords = (from: number): boolean => {
    const { place, shown } = progress;
    const near = Math.max(place.offset, from - 4);

    if (!progress.isProse || MARKS.test(text.slice(near))) return false;
    const [node] = shown;
    const leaf = Object.freeze({ text: trim(text.slice(place.offset)) });

    progress.shown = share(shown, [
      node && isElementNode(node)
        ? Object.freeze({ ...node, children: Object.freeze([leaf]) })
        : leaf,
    ]);

    return true;
  };
  const showInline = (runtime: MarkdownRuntime): MarkdownStreamSnapshot => {
    const diagnostics = new MarkdownDiagnostics();
    const { place, start: space, text: body } = splitInline(text);
    const parts = body
      ? read(runtime, body, diagnostics, {
          inline: true,
          place,
          unfinished: incompleteLinks,
        })?.parts
      : [];
    const nodes =
      parts && nodesOf(parts).length > 0
        ? deliverInline(runtime, parts, diagnostics)
        : parts && [];
    const { content } = ContentSlice.closed([...space, ...(nodes ?? [])]);

    if (
      !nodes ||
      diagnostics.failure() ||
      !checkFragment(runtime, content, diagnostics)
    ) {
      return publish(diagnostics.all(), false);
    }
    progress.shown = share(progress.shown, content);
    progress.isProse = isProse(runtime);

    return publish(diagnostics.warnings(), true);
  };
  const showBlocks = (runtime: MarkdownRuntime): MarkdownStreamSnapshot => {
    const { asked, before, gap, place, previous, shown } = progress;
    const open = text.slice(place.offset);
    const part = gap
      ? open.slice(0, gap.head.length) +
        open.slice(gap.head.length + gap.length)
      : open;
    const diagnostics = new MarkdownDiagnostics(gap?.diagnostics);
    const refs: References = {
      ...references(progress.refs),
      seen: (label) => asked.add(label),
    };
    const found = read(runtime, part, diagnostics, {
      before: before + (gap?.nodes ?? 0),
      place: gap
        ? {
            ...place,
            gap: {
              behind: gap.head.lines,
              lines: gap.lines,
              offset: gap.length,
            },
          }
        : place,
      previous,
      refs,
      unfinished: incompleteLinks,
    });

    if (found && !refer(runtime, refs)) return showBlocks(runtime);
    const delivered = found && deliver(runtime, found, diagnostics);

    if (!delivered) return publish(diagnostics.all(), false);
    const { blocks, isFitted } = delivered;

    if (
      gap &&
      (isFitted || !sameValue(headOf(blocks[0], gap), headOf(shown[0], gap)))
    ) {
      Object.assign(progress, { gap: null, isWhole: true });

      return showBlocks(runtime);
    }
    progress.shown = share(shown, gap ? fill(blocks, gap) : blocks);
    const warnings = diagnostics.warnings();
    const next = publish(warnings, true);
    const { isLocal, isPlain } = getMarkdownParser(runtime);

    if (
      isLocal &&
      isInOrder(found.parts) &&
      warnings.every((warning) => offsetOf(warning) >= 0)
    ) {
      settle(runtime, found, warnings);
      if (isPlain && !isFitted) leaveOut(runtime, found, part, warnings);
    }
    progress.isProse = isProse(runtime);

    return next;
  };
  /** Shows the text, which is new from `from` on. */
  const show = (
    runtime: MarkdownRuntime,
    from: number
  ): MarkdownStreamSnapshot => {
    const failure = new MarkdownDiagnostics();

    if (
      reportMarkdownByteLimit(bytes, limits.maxBytes, failure) ||
      checkUnlandedParagraphConflict(runtime, failure)
    ) {
      return publish(failure.all(), false);
    }
    if (snapshot?.ok && addWords(from)) return publish([], true);
    progress.isProse = false;

    return mode === 'inline' ? showInline(runtime) : showBlocks(runtime);
  };
  const append = (chunk: string): MarkdownStreamSnapshot =>
    run((runtime) => {
      if (!chunk && snapshot) return snapshot;
      const from = text.length;

      if (chunk) result = null;
      add(chunk);

      return show(runtime, from);
    });
  return Object.freeze({
    append,
    finish: () =>
      run((runtime) => {
        if (result) return result;
        const parse =
          mode === 'inline'
            ? parseMarkdownInlineWithRuntime
            : parseMarkdownSliceWithRuntime;
        const final = parse(runtime, source, { limits, lossPolicy });

        result = (
          final.ok && snapshot?.ok
            ? Object.freeze({
                ...final,
                slice: Object.freeze({
                  ...final.slice,
                  content: share(snapshot.nodes, final.slice.content),
                }),
              })
            : final
        ) as MarkdownSliceParseResult<V>;

        return result;
      }),
    reset,
    set(next: string) {
      if (!next.startsWith(source)) reset();

      return append(next.slice(source.length));
    },
    get source() {
      return source;
    },
  });
};
