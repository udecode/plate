import type { RootContent as MdRootContent } from '../mdast';
import type {
  MarkdownParseLimits,
  MarkdownStreamSnapshot,
  MarkdownWarningDiagnostic,
} from '../types';
import {
  type Descendant,
  type ElementNode,
  ElementApi,
  PLUGINS,
  TextApi,
} from './coreCompat';
import { MarkdownDiagnostics } from './markdownDiagnostics';
import { getMarkdownParagraphType } from './markdownParagraph';
import { knowsPluginSyntax } from './markdownParse';
import {
  hasOnlyKnownLocalRemarkPlugins,
  type MarkdownRuntime,
} from './markdownRuntime';
import {
  type CommittedSegment,
  couldBeClosingFenceLine,
  deepFreezeNode,
  type IncrementalFenceState,
  type IncrementalTableState,
  isDefaultDecoder,
  type MutableMetrics,
  NON_TABLE_LINE_START_RE,
  PROSE_START_GUARD_RE,
  PROSE_TRIGGER_RE,
  stripHeldSuffix,
  stripLeadingIndent,
  TABLE_SEPARATOR_LINE_RE,
} from './markdownStreamBoundaries';
import {
  BLANK_RE,
  healTableRowTail,
  type MarkdownTailGrammar,
  matchFenceOpen,
} from './markdownTailHeal';

type StreamFastPathParseFragment = (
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
) => {
  hasDefinition: boolean;
  nodes: readonly Descendant[] | null;
  roots: readonly MdRootContent[];
  syntaxNodes: number;
};

export type MarkdownStreamFastPathHost = Readonly<{
  canUseLocalFastPath: (
    runtime: MarkdownRuntime,
    options?: Readonly<{ allowCr?: boolean; allowDefinition?: boolean }>
  ) => boolean;
  getCommittedBlocks: () => readonly Descendant[];
  getCommittedEnd: () => number;
  getCommittedLines: () => number;
  getCommittedSegments: () => readonly CommittedSegment[];
  getCommittedSyntaxNodes: () => number;
  getFenceState: () => IncrementalFenceState | null;
  getLastPreviewSnapshot: () => MarkdownStreamSnapshot | null;
  getNormalizedSource: () => string;
  getRawSource: () => string;
  getTableBailedAt: () => number;
  getTableState: () => IncrementalTableState | null;
  getTailHealedLast: () => boolean;
  incompleteLinks: 'placeholder' | 'text';
  metrics: MutableMetrics;
  parseFragment: StreamFastPathParseFragment;
  policyLimits: MarkdownParseLimits;
  publishPreviewOk: (
    nextNodes: readonly Descendant[],
    warnings: readonly MarkdownWarningDiagnostic[]
  ) => MarkdownStreamSnapshot;
  setFenceState: (next: IncrementalFenceState | null) => void;
  setTableBailedAt: (next: number) => void;
  setTableState: (next: IncrementalTableState | null) => void;
  validatePreviewBlocks: (
    runtime: MarkdownRuntime,
    blocks: readonly Descendant[],
    diagnostics: MarkdownDiagnostics
  ) => Readonly<{ nodes: readonly Descendant[]; repaired: boolean }> | null;
}>;

const filterTableRowWarnings = (
  diags: readonly MarkdownWarningDiagnostic[]
): MarkdownWarningDiagnostic[] =>
  diags.filter((diagnostic) => {
    const source = 'source' in diagnostic ? diagnostic.source : undefined;

    return !(source?.start && source.start.line < 3);
  });

export const tryParagraphFastPath = (
  host: MarkdownStreamFastPathHost,
  runtime: MarkdownRuntime,
  normChunk: string
): MarkdownStreamSnapshot | null => {
  const lastPreviewSnapshot = host.getLastPreviewSnapshot();

  if (
    !lastPreviewSnapshot?.ok ||
    !normChunk ||
    host.getTailHealedLast() ||
    host.getTableState() ||
    host.getFenceState() ||
    !host.canUseLocalFastPath(runtime) ||
    !isDefaultDecoder(runtime, 'paragraph', 'markdown') ||
    PROSE_TRIGGER_RE.test(normChunk)
  ) {
    return null;
  }
  const prevNodes = lastPreviewSnapshot.nodes;
  const committedBlocks = host.getCommittedBlocks();

  if (prevNodes.length !== committedBlocks.length + 1) return null;
  const tailBlock = prevNodes.at(-1);
  const paragraphType = getMarkdownParagraphType(runtime.registry);

  if (
    !tailBlock ||
    !ElementApi.isElement(tailBlock) ||
    tailBlock.type !== paragraphType ||
    tailBlock.children.length !== 1
  ) {
    return null;
  }
  const leaf = tailBlock.children[0];

  if (!TextApi.isText(leaf) || Object.keys(leaf).length !== 1) return null;
  const tailSource = host.getNormalizedSource().slice(host.getCommittedEnd());

  if (
    PROSE_TRIGGER_RE.test(tailSource) ||
    PROSE_START_GUARD_RE.test(tailSource)
  ) {
    return null;
  }
  const prevTailSource = tailSource.slice(
    0,
    tailSource.length - normChunk.length
  );
  const prevDisplay = prevTailSource.replace(/[ \t]+$/, '');
  const nextDisplay = tailSource.replace(/[ \t]+$/, '');

  if (!prevDisplay || !nextDisplay || leaf.text !== prevDisplay) {
    return null;
  }

  host.metrics.appendTextFastPaths += 1;

  if (nextDisplay === leaf.text) {
    return lastPreviewSnapshot;
  }

  const updatedParagraph: ElementNode = deepFreezeNode({
    ...tailBlock,
    children: [{ text: nextDisplay }],
  });
  const nextNodes = [...committedBlocks, updatedParagraph];

  return host.publishPreviewOk(nextNodes, lastPreviewSnapshot.diagnostics);
};

export const tryOpenFenceFastPath = (
  host: MarkdownStreamFastPathHost,
  runtime: MarkdownRuntime,
  normChunk: string
): MarkdownStreamSnapshot | null => {
  const fenceState = host.getFenceState();
  const lastPreviewSnapshot = host.getLastPreviewSnapshot();

  if (
    !fenceState ||
    !lastPreviewSnapshot?.ok ||
    !normChunk ||
    normChunk.includes('\0') ||
    !host.canUseLocalFastPath(runtime) ||
    !isDefaultDecoder(runtime, 'code', PLUGINS.codeBlock)
  ) {
    return null;
  }

  const normalizedSource = host.getNormalizedSource();
  const tailSlice = normalizedSource.slice(fenceState.processedEnd);

  if (fenceState.indent > 0 && tailSlice.includes('\t')) {
    host.setFenceState(null);

    return null;
  }
  const firstLineStart = normalizedSource.lastIndexOf(
    '\n',
    fenceState.processedEnd - 1
  );
  const currentLinePrefix = normalizedSource.slice(
    firstLineStart + 1,
    fenceState.processedEnd
  );
  const combined = currentLinePrefix + tailSlice;
  const lines = combined.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const isLast = i === lines.length - 1;

    if (
      couldBeClosingFenceLine(
        lines[i],
        fenceState.char,
        fenceState.length,
        isLast
      )
    ) {
      host.setFenceState(null);

      return null;
    }
  }

  let appended = '';
  let { pendingNewline } = fenceState;
  let pos = 0;

  while (pos < tailSlice.length) {
    const nl = tailSlice.indexOf('\n', pos);
    const isAtLineStart = pos === 0 ? currentLinePrefix.length === 0 : true;

    if (nl === -1) {
      const part = tailSlice.slice(pos);

      if (part.length > 0) {
        if (pendingNewline) {
          appended += '\n';
          pendingNewline = false;
        }
        appended += isAtLineStart
          ? stripLeadingIndent(part, fenceState.indent)
          : part;
      }
      break;
    }

    const linePart = tailSlice.slice(pos, nl);

    if (pendingNewline) {
      appended += '\n';
      pendingNewline = false;
    }
    appended += isAtLineStart
      ? stripLeadingIndent(linePart, fenceState.indent)
      : linePart;
    pendingNewline = true;
    pos = nl + 1;
  }

  fenceState.pendingNewline = pendingNewline;
  fenceState.processedEnd = normalizedSource.length;

  if (!appended) {
    return lastPreviewSnapshot;
  }

  const prevLeaf = fenceState.codeBlock.children[0];
  const prevText = TextApi.isText(prevLeaf) ? prevLeaf.text : '';
  const updatedBlock: ElementNode = deepFreezeNode({
    ...fenceState.codeBlock,
    children: [{ text: prevText + appended }],
  });

  fenceState.codeBlock = updatedBlock;
  const nextNodes = [...host.getCommittedBlocks(), updatedBlock];

  host.metrics.appendCodeFastPaths += 1;

  return host.publishPreviewOk(nextNodes, lastPreviewSnapshot.diagnostics);
};

export const tryIncrementalTable = (
  host: MarkdownStreamFastPathHost,
  runtime: MarkdownRuntime,
  grammar: MarkdownTailGrammar
): MarkdownStreamSnapshot | null => {
  const lastPreviewSnapshot = host.getLastPreviewSnapshot();
  const committedEnd = host.getCommittedEnd();

  if (
    !grammar.table ||
    (lastPreviewSnapshot !== null && !lastPreviewSnapshot.ok) ||
    host.getTableBailedAt() === committedEnd ||
    !host.canUseLocalFastPath(runtime, { allowCr: true }) ||
    !isDefaultDecoder(runtime, 'table', PLUGINS.table)
  ) {
    host.setTableState(null);

    return null;
  }

  const bailTable = () => {
    host.setTableState(null);
    host.setTableBailedAt(committedEnd);

    return null;
  };

  const hasCr = host.getRawSource().includes('\r');
  const tableType = runtime.registry.type(PLUGINS.table);
  const normalizedSource = host.getNormalizedSource();
  const tail = normalizedSource.slice(committedEnd);
  const committedSyntaxNodes = host.getCommittedSyntaxNodes();
  const committedLines = host.getCommittedLines();
  let tableState = host.getTableState();

  if (!tableState) {
    const nl1 = tail.indexOf('\n');

    if (nl1 === -1) return null;
    const nl2 = tail.indexOf('\n', nl1 + 1);

    if (nl2 === -1) return null;
    const headerLine = tail.slice(0, nl1);
    const sepLine = tail.slice(nl1 + 1, nl2);

    if (!headerLine.includes('|') || !TABLE_SEPARATOR_LINE_RE.test(sepLine)) {
      return null;
    }
    const headerLines = `${headerLine}\n${sepLine}`;
    const headerDiag = new MarkdownDiagnostics();
    const remainingNodes = Math.max(
      1,
      host.policyLimits.maxNodes - committedSyntaxNodes
    );
    const parsedHeader = host.parseFragment(
      runtime,
      headerLines,
      {
        limits: { ...host.policyLimits, maxNodes: remainingNodes },
        lossPolicy: 'allow',
        positionShift: { lines: committedLines, offset: committedEnd },
      },
      headerDiag
    );

    if (
      !parsedHeader.nodes ||
      headerDiag.failure() ||
      parsedHeader.nodes.length !== 1 ||
      parsedHeader.hasDefinition ||
      (hasCr && headerDiag.all().length > 0)
    ) {
      return bailTable();
    }
    const tableNode = parsedHeader.nodes[0];

    if (
      !ElementApi.isElement(tableNode) ||
      tableNode.type !== tableType ||
      tableNode.children.length !== 1 ||
      !ElementApi.isElement(tableNode.children[0])
    ) {
      return bailTable();
    }

    const headerRow = deepFreezeNode(tableNode.children[0]);

    tableState = {
      colCount: headerRow.children.length,
      committedRows: [headerRow],
      committedRowSyntaxNodes: 0,
      diagnostics: [...headerDiag.warnings()],
      headerLines,
      headerSyntaxNodes: parsedHeader.syntaxNodes,
      nextRowLine: committedLines + 2,
      nextRowOffset: committedEnd + nl2 + 1,
      tableBase: tableNode,
      tableStart: committedEnd,
      tableType,
    };
    host.setTableState(tableState);
  }

  const parseTableRow = (
    state: IncrementalTableState,
    rowSource: string,
    rowOffset: number,
    suppressEndTagRepair = false
  ): Readonly<{
    diagnostics: MarkdownWarningDiagnostic[];
    row: ElementNode;
    syntaxDelta: number;
  }> | null => {
    const rowDiag = new MarkdownDiagnostics();
    const parsedRow = host.parseFragment(
      runtime,
      `${state.headerLines}\n${rowSource}`,
      {
        lossPolicy: 'allow',
        positionShift: {
          lines: state.nextRowLine - 2,
          minLine: 3,
          offset: rowOffset - (state.headerLines.length + 1),
        },
        ...(suppressEndTagRepair ? { suppressEndTagRepair: true } : {}),
      },
      rowDiag
    );

    if (
      !parsedRow.nodes ||
      rowDiag.failure() ||
      parsedRow.nodes.length !== 1 ||
      parsedRow.hasDefinition
    ) {
      return null;
    }
    const rowDiagnostics = filterTableRowWarnings(rowDiag.warnings());

    if (hasCr && rowDiagnostics.length > 0) {
      return null;
    }
    const syntaxDelta = Math.max(
      0,
      parsedRow.syntaxNodes - state.headerSyntaxNodes
    );

    if (
      committedSyntaxNodes +
        state.headerSyntaxNodes +
        state.committedRowSyntaxNodes +
        syntaxDelta >
      host.policyLimits.maxNodes
    ) {
      return null;
    }
    const tableNode = parsedRow.nodes[0];

    if (
      !ElementApi.isElement(tableNode) ||
      tableNode.type !== state.tableType ||
      tableNode.children.length !== 2 ||
      !ElementApi.isElement(tableNode.children[0]) ||
      !ElementApi.isElement(tableNode.children[1])
    ) {
      return null;
    }
    // Widening row pads earlier rows in BaseTablePlugin -> fall back to full splice.
    if (
      tableNode.children[0].children.length > state.colCount ||
      tableNode.children[1].children.length > state.colCount
    ) {
      return null;
    }

    return {
      diagnostics: rowDiagnostics,
      row: tableNode.children[1],
      syntaxDelta,
    };
  };

  const newlyValidatedRows: ElementNode[] = [];

  while (tableState.nextRowOffset < normalizedSource.length) {
    const rowOffset = tableState.nextRowOffset;
    const nl = normalizedSource.indexOf('\n', rowOffset);

    if (nl === -1) break;
    const line = normalizedSource.slice(rowOffset, nl);

    if (BLANK_RE.test(line) || NON_TABLE_LINE_START_RE.test(line)) {
      return bailTable();
    }
    const parsed = parseTableRow(tableState, line, rowOffset);

    if (!parsed) return bailTable();
    const bodyRow = deepFreezeNode(parsed.row);

    tableState.committedRows.push(bodyRow);
    newlyValidatedRows.push(bodyRow);
    tableState.committedRowSyntaxNodes += parsed.syntaxDelta;
    if (parsed.diagnostics.length > 0) {
      tableState.diagnostics.push(...parsed.diagnostics);
    }
    tableState.nextRowOffset = nl + 1;
    tableState.nextRowLine += 1;
    host.metrics.tableRowFastPaths += 1;
  }

  let nextInProgress: ElementNode | null = null;
  let partialDiags: MarkdownWarningDiagnostic[] = [];
  const partialOffset = tableState.nextRowOffset;
  const partialLine = normalizedSource.slice(partialOffset);

  if (partialLine.length > 0 && !/^ {1,3}$/.test(partialLine)) {
    if (
      BLANK_RE.test(partialLine) ||
      NON_TABLE_LINE_START_RE.test(partialLine)
    ) {
      return bailTable();
    }
    const healedPartial = healTableRowTail(partialLine, {
      grammar,
      incompleteLinks: host.incompleteLinks,
      mode: 'inline',
      tags: runtime.formats.tags,
    });
    const parsed = parseTableRow(
      tableState,
      healedPartial.healed,
      partialOffset,
      true
    );

    if (!parsed) return bailTable();
    partialDiags = parsed.diagnostics;
    nextInProgress = deepFreezeNode(
      stripHeldSuffix(
        [parsed.row],
        healedPartial.heldSuffix,
        runtime
      )[0] as ElementNode
    );
    newlyValidatedRows.push(nextInProgress);
    host.metrics.tableRowFastPaths += 1;
  }

  const validationTarget: ElementNode = {
    ...tableState.tableBase,
    children:
      newlyValidatedRows.length > 0
        ? [tableState.committedRows[0], ...newlyValidatedRows]
        : [tableState.committedRows[0]],
  };
  const tableCheckDiag = new MarkdownDiagnostics();
  const validatedTable = host.validatePreviewBlocks(
    runtime,
    [validationTarget],
    tableCheckDiag
  );

  if (!validatedTable || validatedTable.repaired) {
    return bailTable();
  }

  const rows = nextInProgress
    ? [...tableState.committedRows, nextInProgress]
    : [...tableState.committedRows];
  const tableElement: ElementNode = deepFreezeNode({
    ...tableState.tableBase,
    children: rows,
  });
  const nextNodes = [...host.getCommittedBlocks(), tableElement];

  return host.publishPreviewOk(nextNodes, [
    ...host.getCommittedSegments().flatMap((s) => s.diagnostics),
    ...tableState.diagnostics,
    ...partialDiags,
  ]);
};

export const maybeTrackOpenFence = (
  host: MarkdownStreamFastPathHost,
  runtime: MarkdownRuntime,
  tail: string,
  tailBlocks: readonly Descendant[]
) => {
  host.setFenceState(null);
  if (
    tailBlocks.length !== 1 ||
    !knowsPluginSyntax(runtime) ||
    !hasOnlyKnownLocalRemarkPlugins(runtime) ||
    !isDefaultDecoder(runtime, 'code', PLUGINS.codeBlock)
  ) {
    return;
  }
  const block = tailBlocks[0];

  if (!ElementApi.isElement(block) || block.type !== PLUGINS.codeBlock) {
    return;
  }
  const firstNl = tail.indexOf('\n');

  if (firstNl === -1) return;
  const openLine = tail.slice(0, firstNl);
  const fence = matchFenceOpen(openLine);

  if (!fence) return;
  const fenceChar = fence.char as '`' | '~';
  const fenceLen = fence.length;
  let indent = 0;

  while (indent < openLine.length && openLine[indent] === ' ') indent += 1;
  const body = tail.slice(firstNl + 1);
  const bodyLines = body.split('\n');

  for (let i = 0; i < bodyLines.length; i += 1) {
    if (
      couldBeClosingFenceLine(
        bodyLines[i],
        fenceChar,
        fenceLen,
        i === bodyLines.length - 1
      )
    ) {
      return;
    }
  }

  host.setFenceState({
    char: fenceChar,
    codeBlock: deepFreezeNode(block),
    indent,
    length: fenceLen,
    pendingNewline: body.endsWith('\n'),
    processedEnd: host.getNormalizedSource().length,
  });
};
