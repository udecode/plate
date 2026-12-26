import type { Descendant, ElementNode } from '../../../core';
import { assertErrorFirstDiagnostics } from '../../../interchange/conversion-laws';
import type { RootContent as MdRootContent } from '../mdast';
import type {
  MarkdownDiagnostic,
  MarkdownParseLimits,
  MarkdownSliceParseResult,
  MarkdownStreamSnapshot,
  MarkdownWarningDiagnostic,
  Value,
} from '../types';
import {
  type MarkdownDiagnostics,
  reportMarkdownByteLimit,
  ReportedMarkdownFailureError,
  utf8ByteLength,
} from './markdownDiagnostics';
import { BYTE_ORDER_MARK } from './markdownFrontmatter';
import type { CompiledMarkdownMappings } from './markdownMappings';
import {
  failedMarkdownParse,
  markdownToSlateNodesWithRuntime,
} from './markdownParseCore';
import {
  getMarkdownParser,
  hasOnlyKnownLocalRemarkPlugins,
} from './markdownParser';
import { type MarkdownRuntime, samePlugins } from './markdownRuntime';
import { isMarkdownTagSyntax } from './markdownTags';

type MarkdownStreamMetrics = Readonly<{
  appendCodeFastPaths: number;
  appendTextFastPaths: number;
  fullTailParses: number;
  parsedChars: number;
  parserCalls: number;
  tableRowFastPaths: number;
}>;

export type MutableMetrics = {
  -readonly [K in keyof MarkdownStreamMetrics]: MarkdownStreamMetrics[K];
};

export const streamMetrics = new WeakMap<object, MutableMetrics>();

type CommittedSegment = Readonly<{
  diagnostics: readonly MarkdownWarningDiagnostic[];
  lastRoot: MdRootContent | null;
}>;

export type IncrementalTableState = {
  colCount: number;
  committedRows: ElementNode[];
  committedRowSyntaxNodes: number;
  diagnostics: MarkdownWarningDiagnostic[];
  headerLines: string;
  headerSyntaxNodes: number;
  nextRowLine: number;
  nextRowOffset: number;
  tableBase: ElementNode;
  tableStart: number;
  tableType: string;
};

type IncrementalFenceState = {
  char: '`' | '~';
  codeBlock: ElementNode;
  indent: number;
  length: number;
  pendingNewline: boolean;
  processedEnd: number;
};

export type StreamState<V extends Value = Value> = {
  boundFormats: object | null;
  boundOwnerStates: readonly unknown[];
  boundRemarkPlugins: readonly unknown[];
  committedBlocks: Descendant[];
  committedEnd: number;
  committedLines: number;
  committedSegments: CommittedSegment[];
  committedSyntaxNodes: number;
  fenceState: IncrementalFenceState | null;
  readonly finishLossPolicy: 'allow' | 'reject';
  hasDefinition: boolean;
  readonly incompleteLinks: 'placeholder' | 'text';
  lastFinalResult: MarkdownSliceParseResult<V> | null;
  lastPreviewSnapshot: MarkdownStreamSnapshot | null;
  readonly metrics: MutableMetrics;
  readonly mode: 'blocks' | 'inline';
  normalizedSource: string;
  pendingCr: boolean;
  pendingHighSurrogate: boolean;
  readonly policyLimits: MarkdownParseLimits;
  rawByteLength: number;
  rawSource: string;
  rejectedBoundaries: Set<number>;
  tableBailedAt: number;
  tableState: IncrementalTableState | null;
  tailHealedLast: boolean;
};

const DEFINITION_SYNTAX = [
  'gfmFootnoteCall',
  'gfmFootnoteDefinition',
  'gfmPotentialFootnoteCall',
];

type MicromarkConstruct = Readonly<{ name?: string }> | null | undefined;

type MicromarkConstructs = Readonly<
  Record<string, MicromarkConstruct | readonly MicromarkConstruct[]>
>;

const SCANNED_BLOCK_SYNTAX = new Set([
  ...DEFINITION_SYNTAX,
  'mathFlow',
  'table',
]);

const SCANNED_INLINE_SYNTAX = new Set([
  ...DEFINITION_SYNTAX,
  'attention',
  'emailAutolink',
  'mathText',
  'protocolAutolink',
  'strikethrough',
  'tasklistCheck',
  'wikilink',
  'wwwAutolink',
]);

const SCANNED_SYNTAX = [
  [['document', 'contentInitial', 'flowInitial', 'flow'], SCANNED_BLOCK_SYNTAX],
  [['string', 'text', 'insideSpan'], SCANNED_INLINE_SYNTAX],
] as const;

const knownPluginSyntax = new WeakMap<
  CompiledMarkdownMappings,
  Readonly<{ remarkPlugins: readonly unknown[]; scanned: boolean }>
>();

/**
 * remark-frontmatter's fences, a directive or another plugin's block can close
 * on a later line or open at a segment's start, and another plugin's inline
 * syntax can read the line it starts on or the labels defined before it, so a
 * continued parse with one reads the whole source.
 */
export const knowsPluginSyntax = (runtime: MarkdownRuntime) => {
  const { remarkPlugins } = runtime.options;
  const cached = knownPluginSyntax.get(runtime.formats);

  if (cached && samePlugins(cached, remarkPlugins)) return cached.scanned;
  const extensions = getMarkdownParser(runtime).data('micromarkExtensions') as
    | unknown[]
    | undefined;
  const scanned = [extensions ?? []].flat(Infinity).every(
    (extension) =>
      isMarkdownTagSyntax(extension) ||
      SCANNED_SYNTAX.every(([fields, names]) =>
        fields.every((field) =>
          Object.values(
            (extension as Partial<Record<string, MicromarkConstructs>>)?.[
              field
            ] ?? {}
          )
            .flat()
            .every(
              (construct) =>
                !construct || (!!construct.name && names.has(construct.name))
            )
        )
      )
  );

  knownPluginSyntax.set(runtime.formats, { remarkPlugins, scanned });

  return scanned;
};

export const createStreamState = <V extends Value = Value>(
  config: Readonly<{
    finishLossPolicy: 'allow' | 'reject';
    incompleteLinks: 'placeholder' | 'text';
    mode: 'blocks' | 'inline';
    policyLimits: MarkdownParseLimits;
  }>
): StreamState<V> => ({
  boundFormats: null,
  boundOwnerStates: [],
  boundRemarkPlugins: [],
  committedBlocks: [],
  committedEnd: 0,
  committedLines: 0,
  committedSegments: [],
  committedSyntaxNodes: 0,
  fenceState: null,
  finishLossPolicy: config.finishLossPolicy,
  hasDefinition: false,
  incompleteLinks: config.incompleteLinks,
  lastFinalResult: null,
  lastPreviewSnapshot: null,
  metrics: {
    appendCodeFastPaths: 0,
    appendTextFastPaths: 0,
    fullTailParses: 0,
    parsedChars: 0,
    parserCalls: 0,
    tableRowFastPaths: 0,
  },
  mode: config.mode,
  normalizedSource: '',
  pendingCr: false,
  pendingHighSurrogate: false,
  policyLimits: config.policyLimits,
  rawByteLength: 0,
  rawSource: '',
  rejectedBoundaries: new Set(),
  tableBailedAt: -1,
  tableState: null,
  tailHealedLast: false,
});

export const resetCommitState = (state: StreamState) => {
  state.committedSegments = [];
  state.committedBlocks = [];
  state.committedEnd = 0;
  state.committedLines = 0;
  state.committedSyntaxNodes = 0;
  state.rejectedBoundaries = new Set();
  state.tableBailedAt = -1;
  state.tableState = null;
  state.fenceState = null;
};

export const resetInternalState = (state: StreamState) => {
  resetCommitState(state);
  state.hasDefinition = false;
  state.tailHealedLast = false;
  state.lastPreviewSnapshot = null;
  state.lastFinalResult = null;
};

export const resetAllState = (state: StreamState) => {
  state.rawSource = '';
  state.rawByteLength = 0;
  state.pendingHighSurrogate = false;
  state.normalizedSource = '';
  state.pendingCr = false;
  resetInternalState(state);
};

export const ingestChunk = (state: StreamState, chunk: string): string => {
  let normChunk = '';

  if (chunk) {
    let input = chunk;

    if (state.pendingCr) {
      state.pendingCr = false;
      if (input.startsWith('\n')) {
        input = input.slice(1);
      }
    }
    if (input) {
      if (input.endsWith('\r')) {
        state.pendingCr = true;
      }
      normChunk = input.replaceAll(/\r\n?/g, '\n');
    }
  }

  const byteUpdate = utf8ByteLength(chunk, state.pendingHighSurrogate);

  state.rawSource += chunk;
  state.rawByteLength += byteUpdate.bytes;
  state.pendingHighSurrogate = byteUpdate.endsHighSurrogate;
  state.normalizedSource += normChunk;

  return normChunk;
};

export const exceedsByteLimit = (
  state: StreamState,
  diagnostics: MarkdownDiagnostics
): boolean =>
  reportMarkdownByteLimit(
    state.rawByteLength,
    state.policyLimits.maxBytes,
    diagnostics
  );

export const deepFreezeNode = <T>(value: T): T => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) deepFreezeNode(item);
  } else {
    for (const prop of Object.values(value as Record<string, unknown>)) {
      deepFreezeNode(prop);
    }
  }

  return Object.freeze(value);
};

export const isDefaultDecoder = (
  runtime: MarkdownRuntime,
  kind: string,
  expectedOwner: string
): boolean => {
  const decoders = runtime.formats.decodeByNode.get(kind);

  return decoders?.length === 1 && decoders[0].owner === expectedOwner;
};

export const canUseLocalFastPath = (
  state: StreamState,
  runtime: MarkdownRuntime,
  { allowCr = false, allowDefinition = false } = {}
): boolean =>
  (allowDefinition || !state.hasDefinition) &&
  (allowCr || !state.rawSource.includes('\r')) &&
  !state.rawSource.startsWith(BYTE_ORDER_MARK) &&
  knowsPluginSyntax(runtime) &&
  hasOnlyKnownLocalRemarkPlugins(runtime);

export const parseFragment = (
  state: StreamState,
  runtime: MarkdownRuntime,
  text: string,
  parseOpts: Readonly<{
    inline?: boolean;
    limits?: Partial<MarkdownParseLimits>;
    lossPolicy: 'allow' | 'reject';
    positionShift?: Readonly<{
      lines: number;
      minLine?: number;
      offset: number;
    }>;
    previousRootSibling?: MdRootContent | null;
    suppressEndTagRepair?: boolean;
  }>,
  diagnostics: MarkdownDiagnostics
): {
  hasDefinition: boolean;
  nodes: readonly Descendant[] | null;
  roots: readonly MdRootContent[];
  syntaxNodes: number;
} => {
  state.metrics.parserCalls += 1;
  state.metrics.parsedChars += text.length;
  let hasDef = false;
  let roots: readonly MdRootContent[] = [];
  let syntaxNodes = 0;

  try {
    const parsed = markdownToSlateNodesWithRuntime(
      runtime,
      text,
      {
        limits: parseOpts.limits ?? state.policyLimits,
        lossPolicy: parseOpts.lossPolicy,
      },
      diagnostics,
      {
        inline: parseOpts.inline,
        onHasDefinition: (found) => {
          hasDef = found;
        },
        onRootChildren: (children) => {
          roots = children;
        },
        onSyntaxNodes: (count) => {
          syntaxNodes = count;
        },
        positionShift: parseOpts.positionShift,
        previousRootSibling: parseOpts.previousRootSibling,
        suppressEndTagRepair: parseOpts.suppressEndTagRepair,
      },
      text
    );

    return { hasDefinition: hasDef, nodes: parsed, roots, syntaxNodes };
  } catch (error) {
    if (error instanceof ReportedMarkdownFailureError) {
      return {
        hasDefinition: hasDef,
        nodes: null,
        roots: [],
        syntaxNodes: 0,
      };
    }
    throw error;
  }
};

export const publishPreviewOk = (
  state: StreamState,
  nextNodes: readonly Descendant[],
  warnings: readonly MarkdownWarningDiagnostic[]
): MarkdownStreamSnapshot => {
  const snap: MarkdownStreamSnapshot = Object.freeze({
    diagnostics: Object.freeze([...warnings]),
    nodes: deepFreezeNode([...nextNodes]),
    ok: true,
  });

  state.lastPreviewSnapshot = snap;

  return snap;
};

export const publishPreviewError = (
  state: StreamState,
  diagnostics: MarkdownDiagnostics | readonly MarkdownDiagnostic[]
): MarkdownStreamSnapshot => {
  const snap: MarkdownStreamSnapshot = Array.isArray(diagnostics)
    ? Object.freeze({
        diagnostics: assertErrorFirstDiagnostics('Markdown', diagnostics),
        ok: false as const,
      })
    : failedMarkdownParse(diagnostics as MarkdownDiagnostics);

  state.lastPreviewSnapshot = snap;

  return snap;
};
