import {
  ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  hasPlugin,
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
import {
  checkFragment,
  checkParagraphsLand,
  checkUnlandedConflict,
  type ConvertOptions,
  convertMarkdownText,
  deliverInlineNodes,
  nodesOf,
  normalizeDocumentChildren,
  parseMarkdownInlineWithCodec,
  readMarkdownSlice,
  reportMalformedText,
  splitInlineSource,
  type TextPlace,
} from './parse';
import { BYTE_ORDER_MARK } from './read';
import {
  compileEditorCodec,
  type MarkdownCodec,
  type MarkdownPart,
  readPluginRuntimeState,
} from './rules/codec';
import type {
  IrNode,
  MarkdownDiagnostic,
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamOptions,
  MarkdownStreamSnapshot,
  MarkdownWarningDiagnostic,
  Value,
} from './types';

type Read = NonNullable<ReturnType<typeof convertMarkdownText>>;
type Settled = {
  blocks: readonly Descendant[];
  diagnostics: readonly MarkdownWarningDiagnostic[];
  readonly place: TextPlace;
  readonly previous: IrNode | null;
  readonly text: string;
};
type Gap = Readonly<{
  content: string | readonly Descendant[];
  diagnostics: readonly MarkdownWarningDiagnostic[];
  head: Readonly<{ length: number; lines: number }>;
  length: number;
  lines: number;
  nodes: number;
}>;
type Progress = {
  asked: Set<string>;
  askers: Map<string, Set<Settled>>;
  before: number;
  gap: Gap | null;
  isProse: boolean;
  isWhole: boolean;
  known: References;
  place: TextPlace;
  previous: IrNode | null;
  refs: References;
  settled: Settled[];
  shown: readonly Descendant[];
};

const emptyProgress = (): Progress => ({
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
const isSameList = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const share = <T>(last: unknown, next: T): T => {
  if (
    last === next ||
    !last ||
    !next ||
    typeof last !== 'object' ||
    typeof next !== 'object'
  ) {
    return next;
  }
  if (Array.isArray(last) || Array.isArray(next)) {
    if (!Array.isArray(last) || !Array.isArray(next)) return next;
    const items = next.map((v, i) => share(last[i], v));
    return isSameList(items, last)
      ? (last as T)
      : isSameList(items, next)
        ? next
        : (Object.freeze(items) as T);
  }
  const before = last as Record<string, unknown>;
  const entries = Object.entries(next).map(
    ([k, v]) => [k, share(before[k], v)] as const
  );
  if (
    entries.length === Object.keys(before).length &&
    entries.every(([k, v]) => k in before && v === before[k])
  ) {
    return last as T;
  }
  return entries.every(([k, v]) => v === Reflect.get(next, k))
    ? next
    : (Object.freeze(Object.fromEntries(entries)) as T);
};

const countNodes = (n: IrNode): number =>
  (n.children ?? []).reduce((s, c) => s + countNodes(c), 1);
const countLines = (t: string) => t.match(/\r\n?|\n/g)?.length ?? 0;
const offsetOf = (d: MarkdownDiagnostic) =>
  ('source' in d ? d.source?.start?.offset : undefined) ?? -1;
const startOf = (n: IrNode) => n.position?.start.offset ?? 0;

const isInOrder = (parts: readonly MarkdownPart[]): boolean => {
  let last = 0;
  return parts.every(({ root: { position } }) => {
    const { end, start } = position ?? {};
    const ok =
      start?.offset !== undefined &&
      end?.offset !== undefined &&
      last <= start.offset &&
      start.offset <= end.offset;
    last = end?.offset ?? 0;
    return ok;
  });
};

const CLOSED = /^(?:code|heading|html|math|thematicBreak)$/;
const OPEN = /^(?:blockquote|footnoteDefinition|list|paragraph|table)$/;
const LINE = /[^\r\n]*[\r\n]/y;
const TABLE_HEAD = / {0,3}\|[^\r\n]*(?:\r\n|\n|\r(?!\n))[^\r\n]*[\r\n]/y;
const MARKS = /[\0\t*_~[\]()\\`<>:&|#$!@;\n\r\uFFFD]| {2}|www\.|http/i;
const PROSE = /^ ?(?![-+= ]|\d{1,9}(?:[.)]|$))/;

const isApart = (
  text: string,
  above: IrNode,
  root: IrNode,
  from: number
): boolean => {
  const end = above.position?.end.offset ?? 0;
  if (from < end) return false;
  const between = text.slice(end, from).replace(/\r\n?/g, '\n');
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

const proseOf = ([node, ...rest]: readonly Descendant[]): string | null => {
  const [leaf, ...others] =
    node && isElementNode(node) ? node.children : [node];
  return leaf &&
    isTextNode(leaf) &&
    Object.keys(leaf).length === 1 &&
    !rest.length &&
    !others.length
    ? leaf.text
    : null;
};
const usesOnly = (codec: MarkdownCodec, nodeType: string, owner: string) => {
  const d = codec.decodeByNode.get(nodeType);
  return d?.length === 1 && d[0].owner === owner;
};
const headOf = (block: Descendant | undefined, { content }: Gap) => ({
  ...block,
  children:
    typeof content === 'string' ? null : (block as ElementNode).children[0],
});
const fillGap = (
  [block, ...rest]: readonly Descendant[],
  { content }: Gap
): readonly Descendant[] => {
  const [first, ...others] = (block as ElementNode).children;
  const children =
    typeof content === 'string'
      ? [Object.freeze({ text: content + (first as TextNode).text })]
      : [first, ...content, ...others];
  return [
    Object.freeze({ ...block, children: Object.freeze(children) }),
    ...rest,
  ];
};

/** Creates a stateful incremental Markdown stream bound to `editor`. */
export const markdownStream = <V extends Value = Value>(
  editor: Editor,
  options: MarkdownStreamOptions = {}
): MarkdownStream<V> => {
  if (!hasPlugin(editor, 'markdown')) {
    throw new Error(
      'MarkdownPlugin is not installed on this editor. Add MarkdownPlugin to plugins first.'
    );
  }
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
  let source = '';
  let text = '';
  let half = '';
  let bytes = 0;
  let malformed: MarkdownWarningDiagnostic | undefined;
  let progress = emptyProgress();
  let snapshot: MarkdownStreamSnapshot | null = null;
  let result: MarkdownSliceParseResult<V> | null = null;
  let bound: readonly unknown[] = [];

  const forget = () => {
    progress = emptyProgress();
    snapshot = null;
    result = null;
  };
  const reset = () => {
    forget();
    source = '';
    text = '';
    half = '';
    bytes = 0;
    malformed = undefined;
  };
  const run = <T>(fn: (codec: MarkdownCodec) => T): T => {
    const codec = compileEditorCodec(editor);
    const owners = new Set<string>(['markdown']);
    for (const d of codec.decodeByNode.values()) {
      for (const r of d) owners.add(r.owner);
    }
    for (const d of codec.decodeByTag.values()) {
      for (const r of d) owners.add(r.owner);
    }
    const now = [
      codec.kit.plugins,
      ...[...owners]
        .sort()
        .map((k) => readPluginRuntimeState(editor, codec.kit, k)),
    ];
    if (!isSameList(bound, now)) forget();
    bound = now;
    return fn(codec);
  };
  const add = (chunk: string) => {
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
  const read = (
    codec: MarkdownCodec,
    part: string,
    diags: MarkdownDiagnostics,
    how: ConvertOptions & Readonly<{ place: TextPlace }>
  ) => {
    const { gap, offset } = how.place;
    const at = malformed ? offsetOf(malformed) - offset : -1;
    countWork('markdown.streamRead');
    countWork('markdown.streamReadCharacter', part.length);
    if (malformed && at >= 0 && at < part.length + (gap?.offset ?? 0)) {
      diags.report(malformed);
    }
    return convertMarkdownText(codec, part, limits, 'allow', diags, {
      ...how,
      source: text,
    });
  };
  const deliver = (
    codec: MarkdownCodec,
    { parts }: Read,
    diags: MarkdownDiagnostics
  ) => {
    const { content } = ContentSlice.closed(
      normalizeDocumentChildren(codec, nodesOf(parts))
    );
    const isValid = (nodes: readonly Descendant[]) => {
      try {
        codec.schema.assertFragment(nodes);
        return true;
      } catch {
        return false;
      }
    };
    if (diags.failure() || !checkParagraphsLand(codec, content, diags)) {
      return null;
    }
    if (isValid(content)) return { blocks: content, isFitted: false };
    const blocks = content.map((b) =>
      isValid([b]) ? b : codec.schema.fitBlock(b)
    );
    return checkFragment(codec, blocks, diags)
      ? { blocks: Object.freeze(blocks), isFitted: true }
      : null;
  };
  const publish = (
    diags: readonly MarkdownDiagnostic[],
    ok: boolean
  ): MarkdownStreamSnapshot => {
    const all = [...progress.settled.flatMap((p) => p.diagnostics), ...diags];
    const next = ok
      ? {
          diagnostics: Object.freeze(all as MarkdownWarningDiagnostic[]),
          nodes: Object.freeze([
            ...progress.settled.flatMap((p) => p.blocks),
            ...progress.shown,
          ]),
          ok: true as const,
        }
      : {
          diagnostics: assertErrorFirstDiagnostics('Markdown', all),
          ok: false as const,
        };
    const out =
      snapshot && sameValue(snapshot, next) ? snapshot : Object.freeze(next);
    snapshot = out;
    return out;
  };
  const noteAsker = (part: Settled, labels: Iterable<string>) => {
    for (const l of labels) {
      const s = progress.askers.get(l);
      if (s) s.add(part);
      else progress.askers.set(l, new Set([part]));
    }
  };
  const refer = (codec: MarkdownCodec, refs: References): boolean => {
    const stale = new Set<Settled>();
    let kept = true;
    for (const l of [...progress.known.links.keys(), ...refs.links.keys()]) {
      if (sameValue(progress.known.links.get(l), refs.links.get(l))) continue;
      progress.askers.get(l)?.forEach((p) => stale.add(p));
      kept &&= !progress.gap || !progress.asked.has(l);
    }
    progress.known = refs;
    if (!kept) progress.gap = null;
    for (const part of stale) {
      const diags = new MarkdownDiagnostics();
      const labels = new Set<string>();
      const found = read(codec, part.text, diags, {
        goesOn: true,
        place: part.place,
        previous: part.previous,
        refs: { ...references(refs), seen: (l) => labels.add(l) },
      });
      const del = found && deliver(codec, found, diags);
      if (!del) {
        progress = emptyProgress();
        return false;
      }
      part.blocks = share(part.blocks, del.blocks);
      part.diagnostics = diags.warnings();
      noteAsker(part, labels);
    }
    return kept;
  };
  const isProse = (codec: MarkdownCodec) => {
    const open = text.slice(progress.place.offset);
    return (
      !codec.syntax.mdx &&
      !codec.decodeByNode.has('paragraph') &&
      !codec.decodeByNode.has('text') &&
      PROSE.test(open) &&
      !MARKS.test(open) &&
      proseOf(progress.shown) === trim(open)
    );
  };
  const showInline = (codec: MarkdownCodec): MarkdownStreamSnapshot => {
    const diags = new MarkdownDiagnostics();
    const { place, start, text: body } = splitInlineSource(text);
    const parts = body
      ? read(codec, body, diags, {
          inline: true,
          place,
          unfinished: incompleteLinks,
        })?.parts
      : [];
    const nodes =
      parts && nodesOf(parts).length
        ? deliverInlineNodes(codec, parts, diags)
        : parts && [];
    const { content } = ContentSlice.closed([...start, ...(nodes ?? [])]);
    if (!nodes || diags.failure() || !checkFragment(codec, content, diags)) {
      return publish(diags.all(), false);
    }
    progress.shown = share(progress.shown, content);
    progress.isProse = isProse(codec);
    return publish(diags.warnings(), true);
  };
  const showBlocks = (codec: MarkdownCodec): MarkdownStreamSnapshot => {
    const { asked, before, gap, place, previous, shown } = progress;
    const open = text.slice(place.offset);
    const part = gap
      ? open.slice(0, gap.head.length) +
        open.slice(gap.head.length + gap.length)
      : open;
    const diags = new MarkdownDiagnostics(gap?.diagnostics);
    const refs: References = {
      ...references(progress.refs),
      seen: (l) => asked.add(l),
    };
    const found = read(codec, part, diags, {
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
    if (found && !refer(codec, refs)) return showBlocks(codec);
    const del = found && deliver(codec, found, diags);
    if (!del) return publish(diags.all(), false);
    if (
      gap &&
      (del.isFitted ||
        !sameValue(headOf(del.blocks[0], gap), headOf(shown[0], gap)))
    ) {
      Object.assign(progress, { gap: null, isWhole: true });
      return showBlocks(codec);
    }
    progress.shown = share(shown, gap ? fillGap(del.blocks, gap) : del.blocks);
    const warnings = diags.warnings();
    const next = publish(warnings, true);
    if (isInOrder(found.parts) && warnings.every((w) => offsetOf(w) >= 0)) {
      for (let at = found.parts.length - 1; at > 0; at -= 1) {
        const { root } = found.parts[at];
        const { root: above } = found.parts[at - 1];
        const offset = lineStart(text, startOf(root));
        const settledParts = found.parts.slice(0, at);
        const nodes = nodesOf(settledParts);
        const last = nodes.at(-1);
        if (
          offset - place.offset - (gap?.length ?? 0) > found.unsure ||
          (last && (!isElementNode(last) || codec.schema.isInline(last))) ||
          !isApart(text, above, root, offset)
        ) {
          continue;
        }
        const { length } = normalizeDocumentChildren(codec, nodes);
        const sp: Settled = {
          blocks: progress.shown.slice(0, length),
          diagnostics: warnings.filter((w) => offsetOf(w) < offset),
          place,
          previous,
          text: text.slice(place.offset, offset),
        };
        noteAsker(sp, asked);
        if (progress.known.links.size) {
          parseBlocks(sp.text, codec.syntax, {
            from: Number(!place.offset && text.startsWith(BYTE_ORDER_MARK)),
            maxDepth: limits.maxDepth,
            refs: progress.refs,
          });
        }
        progress.settled.push(sp);
        progress = {
          ...progress,
          asked: new Set(),
          before: settledParts.reduce(
            (s, { root: n }) => s + countNodes(n),
            before + (gap?.nodes ?? 0)
          ),
          gap: null,
          isWhole: false,
          place: { lines: place.lines + countLines(sp.text), offset },
          previous: above,
          shown: progress.shown.slice(length),
        };
        break;
      }
      const { growing, parts, tree } = found;
      const isTable = growing?.kind === 'table';
      if (
        !del.isFitted &&
        !progress.isWhole &&
        parts.length === 1 &&
        progress.shown.length === 1 &&
        growing?.depth === 1 &&
        parts[0].root.type === growing.kind &&
        (isTable
          ? usesOnly(codec, 'table', 'table')
          : growing.kind === 'code' &&
            growing.fence &&
            usesOnly(codec, 'code', 'codeBlock'))
      ) {
        const starts = growing.starts.slice(Number(isTable));
        const lines = starts.length - 2;
        if (lines >= 1) {
          const first = lineStart(part, starts[0]);
          const head = progress.gap?.head ?? {
            length: first,
            lines: countLines(part.slice(0, first)),
          };
          const length =
            (progress.gap?.length ?? 0) +
            lineStart(part, starts[lines]) -
            head.length;
          const { children } = progress.shown[0] as ElementNode;
          const rows =
            tree.children[0]?.type === 'table'
              ? (tree.children[0].children?.slice(1, 1 + lines) ?? [])
              : [];
          const kept = growing.lines.slice(-2).join('\n').length;
          progress.gap = {
            content: isTable
              ? children.slice(1, -2)
              : (children[0] as TextNode).text.slice(
                  0,
                  kept ? -kept : undefined
                ),
            diagnostics: warnings.filter((w) => {
              const off = offsetOf(w) - progress.place.offset;
              return off >= head.length && off < head.length + length;
            }),
            head,
            length,
            lines: (progress.gap?.lines ?? 0) + lines,
            nodes: rows.reduce(
              (s, r) => s + countNodes(r),
              progress.gap?.nodes ?? 0
            ),
          };
        }
      }
    }
    progress.isProse = isProse(codec);
    return next;
  };
  const show = (codec: MarkdownCodec, from: number): MarkdownStreamSnapshot => {
    const fail = new MarkdownDiagnostics();
    if (
      reportMarkdownByteLimit(bytes, limits.maxBytes, fail) ||
      checkUnlandedConflict(codec, fail)
    ) {
      return publish(fail.all(), false);
    }
    if (
      snapshot?.ok &&
      progress.isProse &&
      !MARKS.test(text.slice(Math.max(progress.place.offset, from - 4)))
    ) {
      const [node] = progress.shown;
      const leaf = Object.freeze({
        text: trim(text.slice(progress.place.offset)),
      });
      progress.shown = share(progress.shown, [
        node && isElementNode(node)
          ? Object.freeze({ ...node, children: Object.freeze([leaf]) })
          : leaf,
      ]);
      return publish([], true);
    }
    progress.isProse = false;
    return mode === 'inline' ? showInline(codec) : showBlocks(codec);
  };
  const append = (chunk: string): MarkdownStreamSnapshot =>
    run((codec) => {
      if (!chunk && snapshot) return snapshot;
      const from = text.length;
      if (chunk) result = null;
      add(chunk);
      return show(codec, from);
    });
  return Object.freeze({
    append,
    finish: () =>
      run((codec) => {
        if (result) return result;
        const final =
          mode === 'inline'
            ? parseMarkdownInlineWithCodec(codec, source, {
                limits,
                lossPolicy,
              })
            : readMarkdownSlice(codec, source, { limits, lossPolicy }).result;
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
    set: (nextSource: string) => {
      if (nextSource.startsWith(source)) {
        return append(nextSource.slice(source.length));
      }
      reset();
      return append(nextSource);
    },
    get source() {
      return source;
    },
  });
};
