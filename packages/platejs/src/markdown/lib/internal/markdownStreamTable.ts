import { type ElementNode, isElementNode } from '../../../core';
import type {
  MarkdownStreamSnapshot,
  MarkdownWarningDiagnostic,
} from '../types';
import { MarkdownDiagnostics } from './markdownDiagnostics';
import type { MarkdownRuntime } from './markdownRuntime';
import {
  NON_TABLE_LINE_START_RE,
  stripHeldSuffix,
  TABLE_SEPARATOR_LINE_RE,
  validateStreamPreviewBlocks,
} from './markdownStreamBoundaries';
import {
  canUseLocalFastPath,
  deepFreezeNode,
  type IncrementalTableState,
  isDefaultDecoder,
  parseFragment,
  publishPreviewOk,
  type StreamState,
} from './markdownStreamState';
import {
  BLANK_RE,
  healTableRowTail,
  type MarkdownTailGrammar,
} from './markdownTailHeal';

const filterTableRowWarnings = (
  diags: readonly MarkdownWarningDiagnostic[]
): MarkdownWarningDiagnostic[] =>
  diags.filter((diagnostic) => {
    const source = 'source' in diagnostic ? diagnostic.source : undefined;

    return !(source?.start && source.start.line < 3);
  });

export const tryIncrementalTable = (
  state: StreamState,
  runtime: MarkdownRuntime,
  grammar: MarkdownTailGrammar
): MarkdownStreamSnapshot | null => {
  const { committedEnd, lastPreviewSnapshot } = state;

  if (
    !grammar.table ||
    (lastPreviewSnapshot !== null && !lastPreviewSnapshot.ok) ||
    state.tableBailedAt === committedEnd ||
    !canUseLocalFastPath(state, runtime, { allowCr: true }) ||
    !isDefaultDecoder(runtime, 'table', 'table')
  ) {
    state.tableState = null;

    return null;
  }

  const bailTable = () => {
    state.tableState = null;
    state.tableBailedAt = committedEnd;

    return null;
  };

  const hasCr = state.rawSource.includes('\r');
  const tableType = runtime.registry.type('table');
  const { committedLines, committedSyntaxNodes, normalizedSource } = state;
  const tail = normalizedSource.slice(committedEnd);
  let { tableState } = state;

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
      state.policyLimits.maxNodes - committedSyntaxNodes
    );
    const parsedHeader = parseFragment(
      state,
      runtime,
      headerLines,
      {
        limits: { ...state.policyLimits, maxNodes: remainingNodes },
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
      !isElementNode(tableNode) ||
      tableNode.type !== tableType ||
      tableNode.children.length !== 1 ||
      !isElementNode(tableNode.children[0])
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
    state.tableState = tableState;
  }

  const parseTableRow = (
    table: IncrementalTableState,
    rowSource: string,
    rowOffset: number,
    suppressEndTagRepair = false
  ): Readonly<{
    diagnostics: MarkdownWarningDiagnostic[];
    row: ElementNode;
    syntaxDelta: number;
  }> | null => {
    const rowDiag = new MarkdownDiagnostics();
    const parsedRow = parseFragment(
      state,
      runtime,
      `${table.headerLines}\n${rowSource}`,
      {
        lossPolicy: 'allow',
        positionShift: {
          lines: table.nextRowLine - 2,
          minLine: 3,
          offset: rowOffset - (table.headerLines.length + 1),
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
      parsedRow.syntaxNodes - table.headerSyntaxNodes
    );

    if (
      committedSyntaxNodes +
        table.headerSyntaxNodes +
        table.committedRowSyntaxNodes +
        syntaxDelta >
      state.policyLimits.maxNodes
    ) {
      return null;
    }
    const tableNode = parsedRow.nodes[0];

    if (
      !isElementNode(tableNode) ||
      tableNode.type !== table.tableType ||
      tableNode.children.length !== 2 ||
      !isElementNode(tableNode.children[0]) ||
      !isElementNode(tableNode.children[1])
    ) {
      return null;
    }
    // Widening row pads earlier rows in BaseTablePlugin -> fall back to full splice.
    if (
      tableNode.children[0].children.length > table.colCount ||
      tableNode.children[1].children.length > table.colCount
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
    state.metrics.tableRowFastPaths += 1;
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
      incompleteLinks: state.incompleteLinks,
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
    state.metrics.tableRowFastPaths += 1;
  }

  const validationTarget: ElementNode = {
    ...tableState.tableBase,
    children:
      newlyValidatedRows.length > 0
        ? [tableState.committedRows[0], ...newlyValidatedRows]
        : [tableState.committedRows[0]],
  };
  const tableCheckDiag = new MarkdownDiagnostics();
  const validatedTable = validateStreamPreviewBlocks(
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

  return publishPreviewOk(
    state,
    [...state.committedBlocks, tableElement],
    [
      ...state.committedSegments.flatMap((s) => s.diagnostics),
      ...tableState.diagnostics,
      ...partialDiags,
    ]
  );
};
