import { cn } from 'cn';
import {
  evaluateBasesQuery,
  evaluateLedgerTable,
  ledgerEvaluationToRecords,
  projectChartView,
} from 'platejs/database/records';
import * as React from 'react';

import {
  type BoardCanvasRect,
  type ChatTableColumnMeta,
  type InkSteerStroke,
  type MarkdownReplyBlock,
  type StreamedMarkdownTable,
  buildDefaultChatTableViews,
  buildLedgerTableNode,
  extractMarkdownReplyBlocks,
  extractStreamedMarkdownTables,
  renderScreenshotSteerSvg,
} from './agent-canvas-engine';
import { RecordsChartSvg } from './records-static';

/** A context chip a canvas artifact hands to the chat composer. */
export type AgentCanvasChip = Readonly<{
  id: string;
  kind: 'board' | 'ink' | 'table';
  label: string;
  backdropSrc?: string;
  detail?: string;
  inkSrc?: string;
  lines?: readonly string[];
}>;

/** One chat turn in an agent canvas thread. */
export type AgentCanvasMessage = Readonly<{
  author: string;
  id: string;
  role: 'assistant' | 'user';
  text: string;
  chips?: readonly AgentCanvasChip[];
  time?: string;
}>;

/** One note or frame on the docked board, in board coordinates. */
export type AgentCanvasBoardShape = Readonly<{
  height: number;
  id: string;
  text: string;
  type: 'boardFrame' | 'boardNote';
  width: number;
  x: number;
  y: number;
  frame?: string;
  tone?: 'amber' | 'emerald' | 'rose' | 'sky' | 'violet';
}>;

/** The board docked beside the chat. */
export type AgentCanvasBoard = Readonly<{
  boardId: string;
  height: number;
  shapes: readonly AgentCanvasBoardShape[];
  title: string;
  width: number;
  selectedShapeIds?: readonly string[];
}>;

/**
 * A UI capture to mark up. `hotspot` is the normalized `[0..1]` region the
 * one-click mark circles.
 */
export type AgentCanvasScreenshot = Readonly<{
  alt: string;
  height: number;
  hotspot: BoardCanvasRect;
  src: string;
  title: string;
  width: number;
}>;

/** Everything an agent canvas workspace opens on. */
export type AgentCanvasThread = Readonly<{
  board: AgentCanvasBoard;
  messages: readonly AgentCanvasMessage[];
  screenshot: AgentCanvasScreenshot;
  title: string;
  participants?: readonly string[];
  steerMessageId?: string;
  subtitle?: string;
}>;

/** Encodes engine-rendered SVG markup for an `<img>`, which never runs script. */
export function svgToDataUrl(svg: string) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Runs a streamed chat table through the records engine: exact-decimal
 * totals, query rows for Timeline and Pivot, and the default chart.
 */
export function evaluateChatTable(table: StreamedMarkdownTable) {
  const evaluation = evaluateLedgerTable(buildLedgerTableNode(table));
  const { records } = ledgerEvaluationToRecords(evaluation);
  const query = evaluateBasesQuery(
    { views: [{ name: 'Default', type: 'table' }] },
    records
  );
  const views = buildDefaultChatTableViews(table);
  const columnLabels: Record<string, string> = { ...query.columnLabels };

  for (const column of table.columns) {
    columnLabels[column.slug] = column.header;
  }

  const footerRow = table.rows.length + 1;
  const hasFooter = evaluation.footerRowIndices?.has(footerRow) ?? false;

  return {
    chart: views.chart ? projectChartView(query.rows, views.chart) : null,
    columnLabels,
    evaluation,
    rows: query.rows,
    totalDisplay: (col: number) =>
      hasFooter
        ? (evaluation.cellByCoord.get(`${footerRow}:${col}`)?.display ?? '')
        : '',
    views,
  };
}

/** Formats an exact-decimal total string without a float round trip. */
export function formatChatTableTotal(
  display: string,
  column: ChatTableColumnMeta | undefined
) {
  if (!display) return '—';

  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(display);

  if (!match) return display;

  const [, sign, integer = '', fraction] = match;
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  if (column?.format === 'currency') {
    const cents = fraction ? `.${fraction.padEnd(2, '0')}` : '';

    return `${sign}${column.currencySymbol ?? '$'}${grouped}${cents}`;
  }

  return `${sign}${grouped}${fraction ? `.${fraction}` : ''}`;
}

const INLINE_TOKEN_RE = /(\*\*[^*]+\*\*|`[^`]+`)/g;

function InlineText({ text }: { text: string }) {
  return text.split(INLINE_TOKEN_RE).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Inline tokens are re-split from the same text on every render.
        <strong key={index} className="font-semibold text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Inline tokens are re-split from the same text on every render.
          key={index}
          className="rounded bg-muted px-1 py-0.5 text-[0.85em]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    return part;
  });
}

/** Renders one Markdown reply block; tables render as a compact grid. */
export function AgentReplyBlock({
  block,
  className,
}: {
  block: MarkdownReplyBlock;
  className?: string;
}) {
  if (block.kind === 'heading') {
    return (
      <p
        className={cn('font-semibold text-foreground', className)}
        data-block-id={block.blockId}
      >
        <InlineText text={block.text.replace(/^#{1,6}\s+/, '')} />
      </p>
    );
  }
  if (block.kind === 'list') {
    const items = block.text
      .split('\n')
      .map((line) => line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').trim())
      .filter(Boolean);
    const ordered = /^\s*\d+\./.test(block.text);
    const List = ordered ? 'ol' : 'ul';

    return (
      <List
        className={cn(
          'space-y-1 ps-5',
          ordered ? 'list-decimal' : 'list-disc',
          className
        )}
        data-block-id={block.blockId}
      >
        {items.map((item, index) => (
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- List items are parsed positionally from one block.
          <li key={index}>
            <InlineText text={item} />
          </li>
        ))}
      </List>
    );
  }
  if (block.kind === 'blockquote') {
    return (
      <blockquote
        className={cn(
          'border-s-2 border-border ps-3 text-muted-foreground',
          className
        )}
        data-block-id={block.blockId}
      >
        <InlineText text={block.text.replace(/^>\s?/gm, '')} />
      </blockquote>
    );
  }
  if (block.kind === 'code') {
    return (
      <pre
        className={cn(
          'overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs',
          className
        )}
        data-block-id={block.blockId}
      >
        {block.text.replace(/^(`{3,}|~{3,}).*\n?|\n?(`{3,}|~{3,})$/g, '')}
      </pre>
    );
  }
  if (block.kind === 'table') {
    const [table] = extractStreamedMarkdownTables(block.text, { flush: true });

    if (!table) return null;

    return (
      <div
        className={cn(
          'overflow-x-auto rounded-md border border-border',
          className
        )}
        data-block-id={block.blockId}
      >
        <table className="w-full text-left text-xs">
          <thead className="bg-muted/50 text-muted-foreground">
            <tr>
              {table.headers.map((header) => (
                <th
                  key={header}
                  className="px-2 py-1.5 font-medium whitespace-nowrap"
                >
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rowIndex) => (
              <tr
                key={table.rowIds[rowIndex]}
                className="border-t border-border"
              >
                {row.map((cell, colIndex) => (
                  <td
                    key={table.columns[colIndex]?.slug ?? colIndex}
                    className="px-2 py-1.5 whitespace-nowrap tabular-nums"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <p className={className} data-block-id={block.blockId}>
      <InlineText text={block.text} />
    </p>
  );
}

/** Server-safe reply or UI capture with its Ink marks drawn on top. */
export function InkSteerStatic({
  className,
  instruction,
  markdown,
  screenshot,
  strokes,
}: {
  strokes: readonly InkSteerStroke[];
  className?: string;
  instruction?: string;
  markdown?: string;
  screenshot?: AgentCanvasScreenshot;
}) {
  const width = screenshot?.width ?? 640;
  const height = screenshot?.height ?? 360;
  const ink = renderScreenshotSteerSvg({ height, strokes, width });
  const blocks = markdown ? extractMarkdownReplyBlocks(markdown) : [];

  return (
    <figure
      className={cn(
        'overflow-hidden rounded-xl border border-border bg-card text-card-foreground',
        className
      )}
      data-slot="ink-steer-static"
    >
      <div className="relative">
        {screenshot ? (
          // oxlint-disable-next-line nextjs/no-img-element -- Copied registry UI renders caller-supplied captures without the Next image loader.
          <img
            alt={screenshot.alt}
            className="block h-auto w-full"
            height={screenshot.height}
            src={screenshot.src}
            width={screenshot.width}
          />
        ) : (
          <div className="space-y-2 p-4 text-sm leading-relaxed">
            {blocks.map((block) => (
              <AgentReplyBlock key={block.blockId} block={block} />
            ))}
          </div>
        )}
        {/* oxlint-disable-next-line nextjs/no-img-element -- The ink layer is engine-rendered SVG shown through an inert image. */}
        <img
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full"
          src={svgToDataUrl(ink.inkAloneSvg)}
        />
      </div>
      {instruction ? (
        <figcaption className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {instruction}
        </figcaption>
      ) : null}
    </figure>
  );
}

/** Server-safe calculated ledger and spend chart for a chat Markdown table. */
export function ChatTableArtifactStatic({
  className,
  markdown,
  tableIndex = 0,
  title,
}: {
  markdown: string;
  className?: string;
  tableIndex?: number;
  title?: string;
}) {
  const table = extractStreamedMarkdownTables(markdown, { flush: true })[
    tableIndex
  ];

  if (!table) return null;

  const model = evaluateChatTable(table);

  return (
    <section
      className={cn(
        'overflow-hidden rounded-xl border border-border bg-card text-card-foreground',
        className
      )}
      data-slot="chat-table-artifact-static"
    >
      <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <h3 className="text-sm font-medium">{title ?? 'Table'}</h3>
        <span className="text-xs text-muted-foreground">
          {table.rows.length} rows
        </span>
      </header>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              {table.columns.map((column) => (
                <th
                  key={column.slug}
                  className={cn(
                    'px-3 py-2 font-medium whitespace-nowrap',
                    column.summaryFormula && 'text-right'
                  )}
                  scope="col"
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rowIndex) => (
              <tr
                key={table.rowIds[rowIndex]}
                className="border-t border-border"
              >
                {table.columns.map((column) => (
                  <td
                    key={column.slug}
                    className={cn(
                      'px-3 py-2 whitespace-nowrap tabular-nums',
                      column.summaryFormula && 'text-right'
                    )}
                  >
                    {row[column.index]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border bg-muted/40 font-medium">
              {table.columns.map((column) => (
                <td
                  key={column.slug}
                  className={cn(
                    'px-3 py-2 whitespace-nowrap tabular-nums',
                    column.summaryFormula && 'text-right'
                  )}
                  data-chat-table-total={
                    column.summaryFormula ? column.slug : undefined
                  }
                >
                  {column.index === 0 && !column.summaryFormula
                    ? 'Total'
                    : column.summaryFormula
                      ? formatChatTableTotal(
                          model.totalDisplay(column.index),
                          column
                        )
                      : ''}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      {model.chart ? (
        <div className="border-t border-border p-4">
          <RecordsChartSvg className="h-auto w-full" projection={model.chart} />
        </div>
      ) : null}
    </section>
  );
}

/** Server-safe transcript of an agent canvas thread with its tables evaluated. */
export function AgentCanvasStatic({
  className,
  thread,
}: {
  thread: AgentCanvasThread;
  className?: string;
}) {
  return (
    <article
      className={cn(
        'overflow-hidden rounded-xl border border-border bg-background text-foreground',
        className
      )}
      data-slot="agent-canvas-static"
    >
      <header className="border-b border-border px-5 py-3">
        <h2 className="text-sm font-semibold">{thread.title}</h2>
        {thread.subtitle ? (
          <p className="text-xs text-muted-foreground">{thread.subtitle}</p>
        ) : null}
      </header>
      <ol className="space-y-5 p-5">
        {thread.messages.map((message) => {
          const blocks = extractMarkdownReplyBlocks(message.text);
          const tableBlocks = blocks.filter((block) => block.kind === 'table');

          return (
            <li key={message.id} className="space-y-2 text-sm leading-relaxed">
              <p className="text-xs font-medium text-muted-foreground">
                {message.author}
              </p>
              {blocks
                .filter((block) => block.kind !== 'table')
                .map((block) => (
                  <AgentReplyBlock key={block.blockId} block={block} />
                ))}
              {tableBlocks.map((block, tableIndex) => (
                <ChatTableArtifactStatic
                  key={block.blockId}
                  markdown={message.text}
                  tableIndex={tableIndex}
                />
              ))}
            </li>
          );
        })}
      </ol>
    </article>
  );
}
