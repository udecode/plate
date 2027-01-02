import {
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeJSON as Descendant,
} from '../core';
import {
  assertDetachedPlugins,
  assertErrorFirstDiagnostics,
  assertOptionsObject,
  isLiveEditor,
  repairLocation,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import {
  checkMarkdownTreeLimits,
  MarkdownDiagnostics,
  ReportedMarkdownFailureError,
  reportMarkdownByteLimit,
  reportMarkdownDepthLimit,
  utf8ByteLength,
} from './diagnostics';
import {
  blankMarkdownFrontmatter,
  BYTE_ORDER_MARK,
  MARKDOWN_FRONTMATTER_KEY,
  readMarkdownFrontmatter,
} from './frontmatter';
import { type Block, NestingError } from './grammar/blocks';
import { type OpenLinks, references, type References } from './grammar/text';
import { MarkdownPlugin } from './plugin';
import {
  getMarkdownTagRepair,
  MARKDOWN_TAG_NAME,
  readTaggedMarkdown,
  sourcePoints,
} from './read';
import {
  compileDetachedCodec,
  compileEditorCodec,
  createDecodeSession,
  decodeIrRoots,
  getMarkdownParagraphLanding,
  getMarkdownParagraphType,
  groupInlineRuns,
  landsMarkdownParagraph,
  type MarkdownCodec,
  type MarkdownPart,
  readSurroundings,
  UNLANDED_PARAGRAPH_TYPE,
} from './rules/codec';
import {
  MarkdownSchemaValidationError as EditorSchemaValidationError,
  joinTexts,
  type SchemaRepair,
} from './rules/schema';
import { cleanMarkdownDestinations, readMathSafely } from './safety';
import type {
  EditorDocumentValue,
  IrNode,
  IrPoint,
  IrPosition,
  IrRoot,
  MarkdownDiagnostic,
  MarkdownDocumentParseResult,
  MarkdownFrontmatter,
  MarkdownParseLimits,
  MarkdownParseOptions,
  MarkdownPluginReference,
  MarkdownSliceParseResult,
  Value,
} from './types';

export type TextPlace = Readonly<{
  columns?: number;
  gap?: Readonly<{ behind: number; lines: number; offset: number }>;
  lines: number;
  offset: number;
}>;
export type ConvertOptions = Readonly<{
  before?: number;
  goesOn?: boolean;
  inline?: boolean;
  place?: TextPlace;
  previous?: IrNode | null;
  refs?: References;
  source?: string;
  unfinished?: OpenLinks;
}>;

const movePoint = (
  { column, line, offset }: IrPoint,
  { columns = 0, gap, lines, offset: before }: TextPlace
): IrPoint => {
  const { lines: ml, offset: mo } =
    gap && line > gap.behind ? gap : { lines: 0, offset: 0 };
  return {
    column: column + (line === 1 ? columns : 0),
    line: line + lines + ml,
    ...(offset === undefined ? {} : { offset: offset + before + mo }),
  };
};
const moveNodes = (node: IrNode, place: TextPlace) => {
  const move = ({ end, start }: IrPosition): IrPosition => ({
    end: movePoint(end, place),
    start: movePoint(start, place),
  });
  const tag = (
    node.data as
      | { markdownTag?: { close?: IrPosition; open: IrPosition } }
      | undefined
  )?.markdownTag;
  if (node.position) node.position = move(node.position);
  if (tag) {
    tag.open = move(tag.open);
    if (tag.close) tag.close = move(tag.close);
  }
  for (const c of node.children ?? []) moveNodes(c, place);
};

export const nodesOf = (parts: readonly MarkdownPart[]): Descendant[] =>
  parts.flatMap(({ nodes }) => nodes);
export const normalizeDocumentChildren = (
  codec: MarkdownCodec,
  children: readonly Descendant[]
): ElementNode[] =>
  groupInlineRuns(children, {
    defaultEmpty: false,
    isBlock: codec.schema.isBlock,
    paragraphType: getMarkdownParagraphType(codec.registry),
  });

/** Joins text at every depth. A node with nothing to join stays the same object. */
const withJoinedTexts = <T extends Descendant>(node: T): T => {
  if (!isElementNode(node)) return node;
  const children = joinTexts(node.children).map(withJoinedTexts);
  const isSame =
    children.length === node.children.length &&
    children.every((child, i) => child === node.children[i]);
  return isSame ? node : { ...node, children };
};
/** The blocks of a fragment. No schema repair follows, so text is joined here as the repair of a document joins it. */
export const fragmentChildren = (
  codec: MarkdownCodec,
  parts: readonly MarkdownPart[]
): ElementNode[] =>
  normalizeDocumentChildren(codec, nodesOf(parts)).map(withJoinedTexts);

const reportUnlanded = (
  d: MarkdownDiagnostics,
  message: string,
  path?: readonly number[]
) =>
  d.report({
    action: 'dropped',
    code: 'markdown-unsupported-node',
    impact: 'lossy',
    message,
    ...(path ? { model: Object.freeze({ path }) } : {}),
    nodeType: 'paragraph',
    owner: 'markdown',
    phase: 'parse',
    severity: 'error',
  });

export const checkUnlandedConflict = (
  codec: MarkdownCodec,
  d: MarkdownDiagnostics
): boolean => {
  if (
    !landsMarkdownParagraph(codec.registry) ||
    !codec.schema.element(UNLANDED_PARAGRAPH_TYPE)
  ) {
    return false;
  }
  reportUnlanded(
    d,
    `The schema declares "${UNLANDED_PARAGRAPH_TYPE}", which Markdown reserves for its own paragraph.`
  );
  return true;
};

export const reportMalformedText = (
  source: string,
  isAllowed: boolean,
  d: MarkdownDiagnostics
) => {
  const text = source.toWellFormed();
  let at = 0;
  while (source[at] === text[at]) at += 1;
  const point = sourcePoints(source);
  d.report({
    code: 'markdown-malformed-text',
    impact: 'lossy',
    message: 'Markdown has a lone UTF-16 surrogate, which U+FFFD replaces.',
    severity: isAllowed ? 'warning' : 'error',
    source: { end: point(at + 1), excerpt: '\uFFFD', start: point(at) },
  });
};

const prepare = (
  codec: MarkdownCodec,
  input: string,
  options: Pick<MarkdownParseOptions, 'limits' | 'lossPolicy'>
) => {
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const limits = resolveTextParseLimits('Markdown', options.limits);
  const d = new MarkdownDiagnostics();
  let source: string | null = input;
  if (
    reportMarkdownByteLimit(utf8ByteLength(input).bytes, limits.maxBytes, d)
  ) {
    source = null;
  } else if (!input.isWellFormed()) {
    reportMalformedText(input, lossPolicy === 'allow', d);
    source = lossPolicy === 'allow' ? input.toWellFormed() : null;
  }
  if (source !== null && checkUnlandedConflict(codec, d)) source = null;
  return { d, limits, lossPolicy, source };
};

const fail = (d: MarkdownDiagnostics) =>
  Object.freeze({
    diagnostics: assertErrorFirstDiagnostics('Markdown', d.all()),
    ok: false as const,
  });
const okSlice = (
  content: readonly Descendant[],
  d: MarkdownDiagnostics
): MarkdownSliceParseResult =>
  Object.freeze({
    diagnostics: d.warnings(),
    ok: true,
    slice: Object.freeze({ content, openEnd: 0, openStart: 0 }),
  });

const findUnlanded = (
  nodes: readonly Descendant[],
  path: readonly number[]
): readonly number[] | undefined => {
  for (const [i, n] of nodes.entries()) {
    if (!isElementNode(n)) continue;
    if (n.type === UNLANDED_PARAGRAPH_TYPE) return [...path, i];
    const nested = findUnlanded(n.children, [...path, i]);
    if (nested) return nested;
  }
  return undefined;
};

export const checkParagraphsLand = (
  codec: MarkdownCodec,
  nodes: readonly Descendant[],
  d: MarkdownDiagnostics
): boolean => {
  const unlanded =
    landsMarkdownParagraph(codec.registry) && findUnlanded(nodes, []);
  if (!unlanded) return true;
  reportUnlanded(
    d,
    'No paragraph plugin is installed, and only a document parse lands a Markdown paragraph.',
    unlanded
  );
  return false;
};

const reportSchemaInvalid = (error: unknown, d: MarkdownDiagnostics) => {
  if (!(error instanceof EditorSchemaValidationError)) throw error;
  const first: {
    message: string;
    path: readonly number[];
    property?: { key: string };
    root: string | null;
  } = (
    error as {
      diagnostics?: ReadonlyArray<{
        message: string;
        path: readonly number[];
        property?: { key: string };
        root: string | null;
      }>;
    }
  ).diagnostics?.[0] ?? {
    message: error.message,
    path: [] as readonly number[],
    root: null,
  };
  d.report({
    code: 'markdown-schema-invalid',
    message: first.message,
    model: Object.freeze({
      path: first.path,
      ...(first.property ? { property: first.property.key } : {}),
      ...(first.root === null ? {} : { root: first.root }),
    }),
    schema: first,
    severity: 'error',
  });
};

export const checkFragment = (
  codec: MarkdownCodec,
  nodes: readonly Descendant[],
  d: MarkdownDiagnostics
): boolean => {
  try {
    codec.schema.assertFragment(nodes);
    return true;
  } catch (error) {
    reportSchemaInvalid(error, d);
    return false;
  }
};

export const convertMarkdownText = (
  codec: MarkdownCodec,
  text: string,
  limits: MarkdownParseLimits,
  lossPolicy: 'allow' | 'reject',
  diagnostics: MarkdownDiagnostics,
  {
    before,
    goesOn,
    inline,
    place,
    previous,
    refs,
    source = text,
    unfinished,
  }: ConvertOptions = {}
): Readonly<{
  growing: Block | null;
  parts: readonly MarkdownPart[];
  tree: IrRoot;
  unsure: number;
}> | null => {
  const session = createDecodeSession(
    codec,
    source,
    limits,
    lossPolicy,
    diagnostics,
    { isUnfinished: !!unfinished }
  );
  try {
    let read: ReturnType<typeof readTaggedMarkdown>;
    try {
      read = readTaggedMarkdown(text, codec.syntax, {
        from: place?.offset ? 0 : undefined,
        goesOn,
        maxDepth: limits.maxDepth,
        refs,
        unfinished,
      });
    } catch (error) {
      if (!(error instanceof NestingError)) throw error;
      reportMarkdownDepthLimit(
        limits.maxDepth + 1,
        limits.maxDepth,
        diagnostics.report
      );
      throw new ReportedMarkdownFailureError();
    }
    const { tree } = read;
    readMathSafely(tree);
    if (place) moveNodes(tree, place);
    if (!checkMarkdownTreeLimits(tree, limits, diagnostics.report, before)) {
      throw new ReportedMarkdownFailureError();
    }
    cleanMarkdownDestinations(tree, {
      lossPolicy,
      phase: 'parse',
      report: diagnostics.report,
      sourceLocation: session.sourceLocation,
    });
    return {
      growing: read.growing,
      parts: decodeIrRoots(
        tree.children,
        inline ? session : { ...session, ...readSurroundings(tree, codec) },
        previous
      ),
      tree,
      unsure: read.unsure,
    };
  } catch (error) {
    if (error instanceof ReportedMarkdownFailureError) return null;
    throw error;
  }
};

const landParagraphs = (
  codec: MarkdownCodec,
  children: readonly ElementNode[],
  d: MarkdownDiagnostics
): ElementNode[] =>
  children.map((node, index) => {
    if (node.type !== UNLANDED_PARAGRAPH_TYPE) {
      const nested = findUnlanded(node.children, [index]);
      if (nested) {
        reportUnlanded(
          d,
          `No paragraph plugin is installed, so a Markdown paragraph inside "${node.type}" has no block to land in.`,
          nested
        );
      }
      return node;
    }
    const fb = getMarkdownParagraphLanding(codec.schema, index);
    if (
      !fb ||
      node.children.some(
        (c) =>
          isElementNode(c) && !codec.schema.allowsElementType(fb.type, c.type)
      )
    ) {
      reportUnlanded(
        d,
        `No paragraph plugin is installed, and the root's default block at position ${index} cannot hold a Markdown paragraph's text.`,
        [index]
      );
      return node;
    }
    const { children: inline, type: _t, ...props } = node;
    const kept: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (
        codec.schema.property({ key: k, placement: 'element', type: fb.type })
      ) {
        kept[k] = v;
      } else {
        d.report({
          code: 'markdown-property-omitted',
          impact: 'lossy',
          key: k,
          message: `Markdown paragraph property "${k}" is not declared on "${fb.type}" and was omitted.`,
          model: Object.freeze({ path: [index], property: k }),
          owner: 'markdown',
          phase: 'parse',
          reason: 'unsupported',
          severity: 'warning',
        });
      }
    }
    return { ...fb, ...kept, children: inline };
  });

const reportRepairs = (
  repairs: readonly SchemaRepair[],
  lossPolicy: 'allow' | 'reject',
  d: MarkdownDiagnostics
) => {
  for (const r of repairs) {
    d.report({
      code: 'markdown-schema-repair',
      impact: r.impact,
      inputs: Object.freeze(
        r.inputs.map(repairLocation as (i: unknown) => never)
      ),
      message:
        r.impact === 'lossy'
          ? r.message
          : `Markdown schema fitting applied "${r.code}".`,
      outputs: Object.freeze(
        r.outputs.map(repairLocation as (i: unknown) => never)
      ),
      owner: r.owner,
      repair: r.code,
      severity:
        r.impact === 'lossy' && lossPolicy !== 'allow' ? 'error' : 'warning',
    });
  }
};

export const isValidFragment = (
  codec: MarkdownCodec,
  nodes: readonly Descendant[]
) => {
  try {
    codec.schema.assertFragment(nodes);
    return true;
  } catch {
    return false;
  }
};

/** The blocks with each one repaired that the schema would refuse. */
export const fitBlocks = (
  codec: MarkdownCodec,
  blocks: readonly ElementNode[],
  d?: MarkdownDiagnostics
): readonly ElementNode[] =>
  blocks.map((block) => {
    if (isValidFragment(codec, [block])) return block;
    const repairs: SchemaRepair[] = [];
    const fitted = codec.schema.fitBlock(block, repairs);
    if (d) reportRepairs(repairs, 'allow', d);
    return fitted;
  });

const deliverDocument = <V extends Value>(
  codec: MarkdownCodec,
  lossPolicy: 'allow' | 'reject',
  fm: MarkdownFrontmatter | null,
  blocks: readonly ElementNode[],
  d: MarkdownDiagnostics
): MarkdownDocumentParseResult<V> => {
  const input = Object.freeze({
    children: landsMarkdownParagraph(codec.registry)
      ? landParagraphs(codec, blocks, d)
      : blocks,
    ...(fm
      ? {
          meta: {
            [MARKDOWN_FRONTMATTER_KEY]: { format: fm.format, value: fm.value },
          },
        }
      : {}),
  });
  let document: EditorDocumentValue | undefined;
  if (!d.failure()) {
    try {
      const report = codec.schema.fitDocumentWithReport(input);
      reportRepairs(report.repairs, lossPolicy, d);
      ({ document } = report);
      if (!d.failure()) codec.schema.assertDocument(document);
    } catch (error) {
      reportSchemaInvalid(error, d);
    }
  }
  return !document || d.failure()
    ? fail(d)
    : Object.freeze({
        diagnostics: d.warnings(),
        document: document as EditorDocumentValue<V>,
        ok: true,
      });
};

export const readMarkdownDocument = <V extends Value = Value>(
  codec: MarkdownCodec,
  input: string,
  options: Pick<MarkdownParseOptions, 'limits' | 'lossPolicy'> = {}
) => {
  const { d, limits, lossPolicy, source } = prepare(codec, input, options);
  const fm = source === null ? null : readMarkdownFrontmatter(source);
  const refs = references();
  const read =
    source === null
      ? null
      : convertMarkdownText(
          codec,
          fm ? blankMarkdownFrontmatter(source, fm.end) : source,
          limits,
          lossPolicy,
          d,
          { refs, source }
        );
  if (!read || d.failure()) {
    return {
      blocks: [] as ElementNode[],
      growing: null as Block | null,
      parts: [] as MarkdownPart[],
      refs,
      result: fail(d) as MarkdownDocumentParseResult<V>,
      unsure: 0,
    };
  }
  const blocks = normalizeDocumentChildren(codec, nodesOf(read.parts));
  return {
    blocks,
    growing: read.growing,
    parts: read.parts,
    refs,
    result: deliverDocument<V>(codec, lossPolicy, fm, blocks, d),
    unsure: read.unsure,
  };
};

export const readMarkdownSlice = (
  codec: MarkdownCodec,
  input: string,
  options: Pick<MarkdownParseOptions, 'limits' | 'lossPolicy'> = {}
): Readonly<{
  parts: readonly MarkdownPart[];
  result: MarkdownSliceParseResult;
}> => {
  const { d, limits, lossPolicy, source } = prepare(codec, input, options);
  const read =
    source === null
      ? null
      : convertMarkdownText(codec, source, limits, lossPolicy, d);
  if (!read || d.failure()) return { parts: [], result: fail(d) };
  const blocks = fragmentChildren(codec, read.parts);
  if (!checkParagraphsLand(codec, blocks, d)) {
    return { parts: [], result: fail(d) };
  }
  const content = Object.freeze(
    lossPolicy === 'allow' ? fitBlocks(codec, blocks, d) : blocks
  );
  return checkFragment(codec, content, d)
    ? { parts: read.parts, result: okSlice(content, d) }
    : { parts: [], result: fail(d) };
};

const ws = (t: string): Descendant[] => (t ? [{ text: t }] : []);
export const splitInlineSource = (source: string) => {
  const from = source.startsWith(BYTE_ORDER_MARK) ? 1 : 0;
  const body = source.slice(from);
  const text = body.trimStart();
  const space = body.slice(0, body.length - text.length);
  const lines = space.split(/\r\n?|\n/);
  const last = lines.pop() ?? '';
  return {
    end: ws(text.slice(text.trimEnd().length)),
    place: {
      columns: last.length + (lines.length ? 0 : from),
      lines: lines.length,
      offset: from + space.length,
    },
    start: ws(space),
    text,
  };
};

export const deliverInlineNodes = (
  codec: MarkdownCodec,
  parts: readonly MarkdownPart[],
  d: MarkdownDiagnostics
): readonly Descendant[] | null => {
  const blocks = fragmentChildren(codec, parts);
  const [block] = blocks;
  if (
    blocks.length === 1 &&
    block.type === getMarkdownParagraphType(codec.registry)
  ) {
    return block.children;
  }
  d.report({
    actual: blocks.length,
    code: 'markdown-inline-blocks',
    message:
      blocks.length > 1
        ? `Inline Markdown produced ${blocks.length} blocks. Use mode: 'slice' for block content.`
        : blocks.length === 0
          ? "Inline Markdown produced 0 blocks. Use mode: 'slice' for block content."
          : `Inline Markdown produced a "${block?.type}" block. Use mode: 'slice' for block content.`,
    severity: 'error',
  });
  return null;
};

export const parseMarkdownInlineWithCodec = (
  codec: MarkdownCodec,
  input: string,
  options: Pick<MarkdownParseOptions, 'limits' | 'lossPolicy'> = {}
): MarkdownSliceParseResult => {
  const { d, limits, lossPolicy, source } = prepare(codec, input, options);
  if (source === null) return fail(d);
  const { end, place, start, text } = splitInlineSource(source);
  const trimmed = text.trimEnd();
  if (!trimmed) {
    const content = Object.freeze([...start, ...end]);
    return checkFragment(codec, content, d) ? okSlice(content, d) : fail(d);
  }
  const read = convertMarkdownText(codec, trimmed, limits, lossPolicy, d, {
    inline: true,
    place,
    source,
  });
  const inline =
    read && !d.failure() ? deliverInlineNodes(codec, read.parts, d) : null;
  if (!inline) return fail(d);
  const content = Object.freeze([...start, ...inline, ...end]);
  return checkFragment(codec, content, d) ? okSlice(content, d) : fail(d);
};

type MarkdownPlaceholderSegment =
  | Readonly<{ kind: 'nodes'; nodes: readonly ElementNode[] }>
  | Readonly<{ kind: 'placeholder'; ref: string }>;

export type MarkdownPlaceholderParseResult =
  | Readonly<{
      diagnostics: readonly MarkdownDiagnostic[];
      ok: true;
      segments: readonly MarkdownPlaceholderSegment[];
    }>
  | Readonly<{
      diagnostics: readonly MarkdownDiagnostic[];
      ok: false;
    }>;

const isPlaceholderFlowNode = (node: IrNode, tag: string): boolean =>
  node.type === 'mdxJsxFlowElement' && node.name === tag;

const isPlaceholderHtmlMatch = (html: string, tag: string): boolean => {
  const escaped = tag.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`<\\/?${escaped}(?=[\\s/>]|$)`, 'i').test(html);
};

const reportPlaceholderError = (
  d: MarkdownDiagnostics,
  tag: string,
  message: string,
  node?: IrNode,
  sourceLocation?: (
    n: IrNode
  ) => ReturnType<ReturnType<typeof createDecodeSession>['sourceLocation']>
) => {
  const source = node && sourceLocation ? sourceLocation(node) : undefined;
  d.report({
    action: 'dropped',
    code: 'markdown-unsupported-node',
    impact: 'lossy',
    message,
    nodeType: tag,
    owner: 'markdown',
    phase: 'parse',
    severity: 'error',
    ...(source ? { source } : {}),
  });
};

const readPlaceholderRef = (
  node: IrNode,
  tag: string,
  source: string,
  d: MarkdownDiagnostics,
  sourceLocation: ReturnType<typeof createDecodeSession>['sourceLocation']
): string | null => {
  if (getMarkdownTagRepair(node)) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag <${tag}> must be self-closing and properly balanced.`,
      node,
      sourceLocation
    );
    return null;
  }
  if ((node.children?.length ?? 0) > 0) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag <${tag}> cannot contain nested content.`,
      node,
      sourceLocation
    );
    return null;
  }
  const startOffset = node.position?.start.offset;
  const endOffset = node.position?.end.offset;
  if (
    typeof startOffset === 'number' &&
    typeof endOffset === 'number' &&
    !source.slice(startOffset, endOffset).trimEnd().endsWith('/>')
  ) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag <${tag}> must be self-closing.`,
      node,
      sourceLocation
    );
    return null;
  }
  const attrs = node.attributes ?? [];
  if (attrs.length !== 1) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag <${tag}> must declare exactly one string "ref" attribute.`,
      node,
      sourceLocation
    );
    return null;
  }
  const [attr] = attrs;
  if (
    attr?.type !== 'mdxJsxAttribute' ||
    attr.name !== 'ref' ||
    typeof attr.value !== 'string' ||
    attr.value.length === 0
  ) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag <${tag}> must declare a non-empty string "ref" attribute.`,
      node,
      sourceLocation
    );
    return null;
  }
  return attr.value;
};

const assertNoNestedPlaceholder = (
  node: IrNode,
  tag: string,
  d: MarkdownDiagnostics,
  sourceLocation: ReturnType<typeof createDecodeSession>['sourceLocation']
): void => {
  if (node.type === 'mdxJsxTextElement' && node.name === tag) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag <${tag}> cannot appear inline or inside a table cell.`,
      node,
      sourceLocation
    );
    return;
  }
  if (node.type === 'mdxJsxFlowElement' && node.name === tag) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag <${tag}> cannot appear nested inside another block.`,
      node,
      sourceLocation
    );
    return;
  }
  if (node.type === 'html' && isPlaceholderHtmlMatch(node.value ?? '', tag)) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag <${tag}> is misplaced or unmatched.`,
      node,
      sourceLocation
    );
    return;
  }
  for (const child of node.children ?? []) {
    assertNoNestedPlaceholder(child, tag, d, sourceLocation);
  }
};

const splitListPlaceholders = (
  list: IrNode,
  tag: string,
  source: string,
  d: MarkdownDiagnostics,
  sourceLocation: ReturnType<typeof createDecodeSession>['sourceLocation'],
  pushPlaceholder: (ref: string) => void,
  pushIr: (node: IrNode) => void
): void => {
  let pending: IrNode[] = [];
  let itemOffset = 0;
  let runStart = 0;
  const flush = () => {
    if (!pending.length) return;
    const start =
      list.ordered && typeof list.start === 'number'
        ? list.start + runStart
        : list.start;
    pushIr({
      ...list,
      children: pending,
      ...(list.ordered ? { start } : {}),
    });
    pending = [];
  };
  for (const item of list.children ?? []) {
    const kids = item.children ?? [];
    const first = kids[0];
    const second = kids[1];
    const isBare =
      kids.length === 1 && !!first && isPlaceholderFlowNode(first, tag);
    const isWithSublist =
      kids.length === 2 &&
      !!first &&
      isPlaceholderFlowNode(first, tag) &&
      second?.type === 'list';
    if (isBare || isWithSublist) {
      flush();
      const ref = readPlaceholderRef(first, tag, source, d, sourceLocation);
      if (ref !== null) pushPlaceholder(ref);
      if (isWithSublist && second) {
        splitListPlaceholders(
          second,
          tag,
          source,
          d,
          sourceLocation,
          pushPlaceholder,
          pushIr
        );
      }
      itemOffset += 1;
      runStart = itemOffset;
      continue;
    }
    assertNoNestedPlaceholder(item, tag, d, sourceLocation);
    if (!pending.length) runStart = itemOffset;
    pending.push(item);
    itemOffset += 1;
  }
  flush();
};

/** Parses Markdown with top-level/list-item self-closing placeholder tags in a single pass. */
export const parseMarkdownPlaceholders = (
  editor: Editor,
  input: string,
  options: Pick<MarkdownParseOptions, 'limits' | 'lossPolicy'> &
    Readonly<{ tag: string }>
): MarkdownPlaceholderParseResult => {
  const codec = compileEditorCodec(editor);
  const { d, limits, lossPolicy, source } = prepare(codec, input, options);
  const { tag } = options;
  if (!MARKDOWN_TAG_NAME.test(tag)) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag "${tag}" must match ${MARKDOWN_TAG_NAME}.`
    );
    return fail(d);
  }
  if (codec.tags.has(tag)) {
    reportPlaceholderError(
      d,
      tag,
      `Placeholder tag "${tag}" collides with an already registered Markdown tag.`
    );
    return fail(d);
  }
  if (source === null) return fail(d);

  const session = createDecodeSession(codec, source, limits, lossPolicy, d);
  const syntax = {
    ...codec.syntax,
    tags: new Map([...(codec.syntax.tags ?? []), [tag, 'block' as const]]),
  };
  let tree: IrRoot;
  try {
    try {
      ({ tree } = readTaggedMarkdown(source, syntax, {
        maxDepth: limits.maxDepth,
      }));
    } catch (error) {
      if (!(error instanceof NestingError)) throw error;
      reportMarkdownDepthLimit(limits.maxDepth + 1, limits.maxDepth, d.report);
      throw new ReportedMarkdownFailureError();
    }
    readMathSafely(tree);
    if (!checkMarkdownTreeLimits(tree, limits, d.report)) {
      throw new ReportedMarkdownFailureError();
    }
    cleanMarkdownDestinations(tree, {
      lossPolicy,
      phase: 'parse',
      report: d.report,
      sourceLocation: session.sourceLocation,
    });
  } catch (error) {
    if (error instanceof ReportedMarkdownFailureError) return fail(d);
    throw error;
  }

  type Chunk =
    | Readonly<{ kind: 'ir'; nodes: IrNode[] }>
    | Readonly<{ kind: 'placeholder'; ref: string }>;
  const chunks: Chunk[] = [];
  let pending: IrNode[] = [];
  const flush = () => {
    if (!pending.length) return;
    chunks.push({ kind: 'ir', nodes: pending });
    pending = [];
  };
  const pushIr = (n: IrNode) => {
    pending.push(n);
  };
  const pushPlaceholder = (ref: string) => {
    flush();
    chunks.push({ kind: 'placeholder', ref });
  };
  for (const child of tree.children) {
    if (isPlaceholderFlowNode(child, tag)) {
      flush();
      const ref = readPlaceholderRef(
        child,
        tag,
        source,
        d,
        session.sourceLocation
      );
      if (ref !== null) chunks.push({ kind: 'placeholder', ref });
      continue;
    }
    if (child.type === 'list') {
      splitListPlaceholders(
        child,
        tag,
        source,
        d,
        session.sourceLocation,
        pushPlaceholder,
        pushIr
      );
      continue;
    }
    assertNoNestedPlaceholder(child, tag, d, session.sourceLocation);
    pushIr(child);
  }
  flush();
  if (d.failure()) return fail(d);

  const surroundings = readSurroundings(tree, codec);
  const segments: MarkdownPlaceholderSegment[] = [];
  for (const chunk of chunks) {
    if (chunk.kind === 'placeholder') {
      segments.push(Object.freeze({ kind: 'placeholder', ref: chunk.ref }));
      continue;
    }
    const parts = decodeIrRoots(chunk.nodes, { ...session, ...surroundings });
    if (d.failure()) return fail(d);
    const content = Object.freeze(fragmentChildren(codec, parts));
    if (
      !checkParagraphsLand(codec, content, d) ||
      !checkFragment(codec, content, d)
    ) {
      return fail(d);
    }
    segments.push(
      Object.freeze({
        kind: 'nodes',
        nodes: Object.freeze(content.filter(isElementNode)),
      })
    );
  }
  return Object.freeze({
    diagnostics: d.warnings(),
    ok: true,
    segments: Object.freeze(segments),
  });
};

/** Parses Markdown into a full Plate document using a live `Editor`. */
export function parseMarkdown<V extends Value = readonly ElementNode[]>(
  source: string,
  editor: Editor,
  options?: Omit<MarkdownParseOptions, 'mode' | 'plugins' | 'schema'> & {
    readonly mode?: 'document';
  }
): MarkdownDocumentParseResult<V>;
/** Parses Markdown into a validated fragment or inline slice using a live `Editor`. */
export function parseMarkdown<V extends Value = Value>(
  source: string,
  editor: Editor,
  options: Omit<MarkdownParseOptions, 'mode' | 'plugins' | 'schema'> & {
    readonly mode: 'inline' | 'slice';
  }
): MarkdownSliceParseResult<V>;
/** Parses Markdown into a full Plate document against a detached plugin set. */
export function parseMarkdown<V extends Value = readonly ElementNode[]>(
  source: string,
  options: MarkdownParseOptions & {
    readonly mode?: 'document';
    readonly plugins: readonly MarkdownPluginReference[];
  }
): MarkdownDocumentParseResult<V>;
/** Parses Markdown into a validated fragment or inline slice against a detached plugin set. */
export function parseMarkdown<V extends Value = Value>(
  source: string,
  options: MarkdownParseOptions & {
    readonly mode: 'inline' | 'slice';
    readonly plugins: readonly MarkdownPluginReference[];
  }
): MarkdownSliceParseResult<V>;
export function parseMarkdown<V extends Value = Value>(
  source: string,
  editorOrOptions: Editor | MarkdownParseOptions,
  editorOptions?: MarkdownParseOptions
): MarkdownDocumentParseResult<V> | MarkdownSliceParseResult<V> {
  const isEd = isLiveEditor(editorOrOptions);
  if (isEd) assertOptionsObject('Markdown parse', editorOptions, true);
  else assertDetachedPlugins('Markdown parse', editorOrOptions);
  const opts = (isEd ? editorOptions : editorOrOptions) ?? {};
  const codec = isEd
    ? compileEditorCodec(editorOrOptions)
    : compileDetachedCodec(
        [MarkdownPlugin, ...(opts.plugins ?? [])],
        opts.schema
      );
  if (opts.mode === 'inline') {
    return parseMarkdownInlineWithCodec(
      codec,
      source,
      opts
    ) as MarkdownSliceParseResult<V>;
  }
  if (opts.mode === 'slice') {
    return readMarkdownSlice(codec, source, opts)
      .result as MarkdownSliceParseResult<V>;
  }
  return readMarkdownDocument<V>(codec, source, opts).result;
}
