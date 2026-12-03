import { type Editor, ElementApi, NodeApi, type Value } from 'platejs';

import {
  type BasesChartConfig,
  type BasesTimelineConfig,
  type LedgerEvaluation,
  type TimelineZoomScale,
  evaluateLedgerTable,
  formatRoundedDecimal,
  slugifyColumnHeader,
} from './records-engine';

/** How the artifact card projects its live table below the grid. */
export type ChatMorphView = 'chart' | 'table' | 'timeline';

/** One tool call inside an assistant turn's trace. */
export type ChatTraceStep = Readonly<{
  durationMs: number;
  id: string;
  label: string;
  status: 'done' | 'running';
  summary: string;
  tool: string;
  aclNote?: string;
}>;

/** The collapsible "Thought 3s · 2 tools" trace of one assistant turn. */
export type ChatTraceSummary = Readonly<{
  steps: readonly ChatTraceStep[];
  /** Index of the running step while the turn streams; `null` once settled. */
  streamingStepIndex: number | null;
  thoughtSeconds: number;
}>;

/** Seeded ledgers the offline assistant can build. */
export type ChatLedgerPresetId = 'q4-roadmap' | 'vendor-quotes';

/** Plain table content a preset or a model reply supplies. */
export type ChatLedgerSpec = Readonly<{
  headers: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
  title: string;
}>;

/** A live calculated table embedded in an assistant turn. */
export type ChatLedgerArtifact = Readonly<{
  chartConfig: BasesChartConfig;
  currencyPrefix: string;
  defaultView: ChatMorphView;
  document: Value;
  id: string;
  presetId: ChatLedgerPresetId;
  tableId: string;
  timelineConfig: BasesTimelineConfig | undefined;
  title: string;
}>;

/** Which ledger column a follow-up prompt rewrites. */
export type ChatLedgerEditField = 'rate' | 'seats' | 'weeks';

/** A follow-up that rewrites one numeric cell of an existing ledger. */
export type ChatLedgerEditIntent = Readonly<{
  field: ChatLedgerEditField;
  query: string;
  value: number;
}>;

/** What the offline assistant does with a prompt. */
export type ChatMorphIntent =
  | Readonly<{ kind: 'artifact'; presetId: ChatLedgerPresetId }>
  | Readonly<{ edit: ChatLedgerEditIntent; kind: 'edit' }>;

type ChatMorphTurnBase = Readonly<{
  id: string;
  intro: string;
  prompt: string;
  trace: ChatTraceSummary;
}>;

/** One user prompt and the assistant turn that answers it. */
export type ChatMorphTurn =
  | (ChatMorphTurnBase &
      Readonly<{ artifact: ChatLedgerArtifact; kind: 'artifact' }>)
  | (ChatMorphTurnBase &
      Readonly<{ edit: ChatLedgerEditIntent; kind: 'edit' }>);

/** Outcome of applying a follow-up edit to a live ledger. */
export type ChatLedgerEditResult = Readonly<{
  header: string;
  next: string;
  previous: string;
  rowLabel: string;
  totalAfter: string;
  totalBefore: string;
}>;

/** Connection settings for an OpenAI-compatible chat completions endpoint. */
export type ChatTableByokConfig = Readonly<{
  apiKey: string;
  endpoint: string;
  model: string;
}>;

type ChatLedgerPreset = Readonly<{
  columnWidths: readonly number[];
  currencyPrefix: string;
  defaultView: ChatMorphView;
  intro: string;
  spec: ChatLedgerSpec;
  steps: readonly ChatTraceStep[];
  timelineZoom: TimelineZoomScale;
}>;

/** Prompt that seeds the first turn and the header replay. */
export const CHAT_MORPH_AUDIT_PROMPT = 'audit q4 roadmap & budget';

/** Composer shortcuts shown above the prompt. */
export const CHAT_MORPH_QUICK_PROMPTS = [
  { label: 'Compare vendor quotes', prompt: 'compare vendor quotes' },
  {
    label: 'Bump Agent Composer to 6w',
    prompt: 'bump agent composer to 6 weeks',
  },
] as const;

const PRESETS: Readonly<Record<ChatLedgerPresetId, ChatLedgerPreset>> = {
  'q4-roadmap': {
    columnWidths: [148, 96, 96, 56, 72, 168],
    currencyPrefix: '$',
    defaultView: 'table',
    intro:
      'Built your Q4 roadmap & budget as a live calculated table. Edit any cell or switch views below.',
    spec: {
      headers: ['Workstream', 'Start', 'End', 'Weeks', 'Rate', 'Total'],
      rows: [
        ['Sync Engine v2', '2026-10-05', '2026-10-23', '3', '12000', '=D2*E2'],
        ['Agent Composer', '2026-10-19', '2026-11-13', '4', '14500', '=D3*E3'],
        [
          'Billing Checkout',
          '2026-11-02',
          '2026-11-20',
          '3',
          '11000',
          '=D4*E4',
        ],
        ['Security Audit', '2026-11-16', '2026-12-04', '3', '13500', '=D5*E5'],
        ['Mobile Offline', '2026-11-30', '2026-12-18', '3', '12000', '=D6*E6'],
      ],
      title: 'Q4 Roadmap & Budget',
    },
    steps: [
      {
        durationMs: 1400,
        id: 'query-roadmap',
        label: 'Read Q4 roadmap',
        status: 'done',
        summary: 'Loaded 5 milestones across Oct 5 – Dec 18',
        tool: 'query_roadmap',
      },
      {
        aclNote: '2 salary fields redacted',
        durationMs: 1600,
        id: 'compute-ledger',
        label: 'Build budget ledger',
        status: 'done',
        summary: 'Built exact-decimal =D*E formulas & SUM rollups',
        tool: 'compute_ledger',
      },
    ],
    timelineZoom: 'month',
  },
  'vendor-quotes': {
    columnWidths: [118, 96, 96, 60, 76, 190],
    currencyPrefix: '$',
    defaultView: 'chart',
    intro:
      'Lined up the four renewal quotes as a live table. Annual cost recalculates as you change seats or price.',
    spec: {
      headers: ['Vendor', 'Start', 'End', 'Seats', 'Monthly', 'Annual'],
      rows: [
        ['Cloudflare', '2027-01-01', '2027-12-31', '25', '20', '=D2*E2*12'],
        ['PostHog', '2027-01-15', '2028-01-14', '18', '45', '=D3*E3*12'],
        ['Linear', '2027-02-01', '2028-01-31', '40', '14', '=D4*E4*12'],
        ['Sentry', '2027-03-01', '2028-02-29', '30', '26', '=D5*E5*12'],
      ],
      title: 'Vendor Quotes · 2027 Renewals',
    },
    steps: [
      {
        durationMs: 1200,
        id: 'fetch-quotes',
        label: 'Pull vendor quotes',
        status: 'done',
        summary: 'Matched 4 quotes from the procurement inbox',
        tool: 'search_inbox',
      },
      {
        durationMs: 1300,
        id: 'compute-ledger',
        label: 'Build cost ledger',
        status: 'done',
        summary: 'Built =Seats*Monthly*12 formulas & SUM rollup',
        tool: 'compute_ledger',
      },
    ],
    timelineZoom: 'month',
  },
};

const EDIT_HEADERS: Readonly<Record<ChatLedgerEditField, readonly string[]>> = {
  rate: ['rate', 'monthly'],
  seats: ['seats'],
  weeks: ['weeks'],
};

const thoughtSeconds = (steps: readonly ChatTraceStep[]) =>
  Math.max(
    1,
    Math.round(steps.reduce((total, step) => total + step.durationMs, 0) / 1000)
  );

const settledTrace = (steps: readonly ChatTraceStep[]): ChatTraceSummary => ({
  steps: steps.map((step) => ({ ...step, status: 'done' })),
  streamingStepIndex: null,
  thoughtSeconds: thoughtSeconds(steps),
});

const streamingTrace = (steps: readonly ChatTraceStep[]): ChatTraceSummary => ({
  steps: steps.map((step, index) => ({
    ...step,
    status: index === 0 ? 'running' : 'done',
  })),
  streamingStepIndex: 0,
  thoughtSeconds: thoughtSeconds(steps),
});

/** Finish the running step and start the next; settles after the last. */
export const advanceChatTrace = (trace: ChatTraceSummary): ChatTraceSummary => {
  const current = trace.streamingStepIndex;

  if (current === null) return trace;

  const next = current + 1 < trace.steps.length ? current + 1 : null;

  return {
    ...trace,
    steps: trace.steps.map((step, index) => {
      if (index === current) return { ...step, status: 'done' };
      if (index === next) return { ...step, status: 'running' };

      return step;
    }),
    streamingStepIndex: next,
  };
};

const tableRow = (rowId: string, cells: readonly string[], header = false) => ({
  children: cells.map((text, col) => ({
    children: [{ children: [{ text }], type: 'paragraph' }],
    ...(header ? { header: true } : {}),
    id: `${rowId}-c${col}`,
    type: 'tableCell',
  })),
  id: rowId,
  type: 'tableRow',
});

// Fits the chat column at 768px without horizontal scroll.
const ARTIFACT_TABLE_WIDTH = 636;
const MIN_COLUMN_WIDTH = 56;
// Room for the inline `= 36,000` result pill beside a formula.
const FORMULA_PILL_WIDTH = 64;

/**
 * Fixed column widths for a model-built table: each column fits its longest
 * cell on one line, and spare width spreads proportionally to fill the card.
 */
export const sizeChatLedgerColumns = (spec: ChatLedgerSpec): number[] => {
  const natural = spec.headers.map((header, col) => {
    const cells = spec.rows.map((row) => row[col] ?? '');
    const chars = Math.max(header.length, ...cells.map((cell) => cell.length));
    const formula = cells.some((cell) => cell.startsWith('='));

    return Math.max(
      MIN_COLUMN_WIDTH,
      Math.ceil(chars * 7.5) + 20 + (formula ? FORMULA_PILL_WIDTH : 0)
    );
  });
  const total = natural.reduce((sum, width) => sum + width, 0);
  const scale = Math.max(1, ARTIFACT_TABLE_WIDTH / total);

  return natural.map((width) => Math.floor(width * scale));
};

/** Build a live artifact whose chart and timeline follow the table's columns. */
export const buildChatLedgerArtifact = ({
  columnWidths,
  currencyPrefix,
  defaultView,
  id,
  presetId,
  spec,
  timelineZoom,
}: Readonly<{
  columnWidths: readonly number[];
  currencyPrefix: string;
  defaultView: ChatMorphView;
  id: string;
  presetId: ChatLedgerPresetId;
  spec: ChatLedgerSpec;
  timelineZoom: TimelineZoomScale;
}>): ChatLedgerArtifact => {
  const slugs = spec.headers.map((header, index) =>
    slugifyColumnHeader(header, index)
  );
  const tableId = `${id}-table`;

  return {
    chartConfig: {
      agg: 'sum',
      chartType: 'bar',
      xField: slugs[0] ?? 'col_1',
      yField: slugs.at(-1),
    },
    currencyPrefix,
    defaultView,
    document: [
      {
        children: [
          tableRow(`${id}-head`, spec.headers, true),
          ...spec.rows.map((row, index) => tableRow(`${id}-r${index}`, row)),
        ],
        columnWidths: [...columnWidths],
        density: 'compact',
        id: tableId,
        type: 'table',
      },
    ],
    id,
    presetId,
    tableId,
    timelineConfig:
      slugs.includes('start') && slugs.includes('end')
        ? { endField: 'end', startField: 'start', zoom: timelineZoom }
        : undefined,
    title: spec.title,
  };
};

const presetArtifact = (
  id: string,
  presetId: ChatLedgerPresetId,
  spec?: ChatLedgerSpec
) => {
  const preset = PRESETS[presetId];

  return buildChatLedgerArtifact({
    columnWidths: spec ? sizeChatLedgerColumns(spec) : preset.columnWidths,
    currencyPrefix: preset.currencyPrefix,
    defaultView: preset.defaultView,
    id,
    presetId,
    spec: spec ?? preset.spec,
    timelineZoom: preset.timelineZoom,
  });
};

const editStep = (edit: ChatLedgerEditIntent): ChatTraceStep => ({
  durationMs: 900,
  id: 'update-cell',
  label: `Update ${edit.field} for "${edit.query}"`,
  status: 'done',
  summary: 'Rewrote 1 cell; formulas & SUM rolled up live',
  tool: 'update_cell',
});

/** Turn 1: the settled Q4 audit, shown on mount. */
export const createSeededChatMorphTurn = (): ChatMorphTurn => {
  const preset = PRESETS['q4-roadmap'];

  return {
    artifact: presetArtifact('turn-1', 'q4-roadmap'),
    id: 'turn-1',
    intro: preset.intro,
    kind: 'artifact',
    prompt: CHAT_MORPH_AUDIT_PROMPT,
    trace: settledTrace(preset.steps),
  };
};

/** Start a streaming turn for a planned intent. */
export const startChatMorphTurn = (
  id: string,
  prompt: string,
  intent: ChatMorphIntent
): ChatMorphTurn => {
  if (intent.kind === 'edit') {
    return {
      edit: intent.edit,
      id,
      intro: '',
      kind: 'edit',
      prompt,
      trace: streamingTrace([editStep(intent.edit)]),
    };
  }

  const preset = PRESETS[intent.presetId];

  return {
    artifact: presetArtifact(id, intent.presetId),
    id,
    intro: preset.intro,
    kind: 'artifact',
    prompt,
    trace: streamingTrace(preset.steps),
  };
};

/** Swap a streaming artifact turn's table for a validated model reply. */
export const withChatLedgerSpec = (
  turn: ChatMorphTurn,
  spec: ChatLedgerSpec
): ChatMorphTurn =>
  turn.kind === 'artifact'
    ? {
        ...turn,
        artifact: presetArtifact(turn.id, turn.artifact.presetId, spec),
        intro: `Built "${spec.title}" as a live calculated table. Edit any cell or switch views below.`,
      }
    : turn;

const EDIT_PATTERN =
  /^(?:please\s+)?(bump|set|cut|move|extend|shrink|change|make|raise|lower|drop|increase|reduce)\s+(.+?)\s+to\s+\$?([\d,]+(?:\.\d+)?)\s*(k|w|wk|wks|weeks?|seats?|\/mo|per month|monthly|rate)?\b/iu;

const editField = (body: string, unit: string): ChatLedgerEditField => {
  if (/^(?:w|wk|wks|weeks?)$/u.test(unit)) return 'weeks';
  if (/^seats?$/u.test(unit)) return 'seats';
  if (unit || /\b(?:rate|price|monthly)\b/u.test(body)) return 'rate';
  if (/\bseats?\b/u.test(body)) return 'seats';

  return 'weeks';
};

/** Route a prompt to a fresh ledger or a one-cell follow-up edit. */
export const planChatMorphPrompt = (prompt: string): ChatMorphIntent => {
  const text = prompt.trim().toLowerCase();
  const match = EDIT_PATTERN.exec(text);

  if (match) {
    const body = match[2] ?? '';
    const unit = match[4] ?? '';
    const raw = Number((match[3] ?? '').replaceAll(',', ''));
    const value = unit === 'k' ? raw * 1000 : raw;
    const field = editField(body, unit);
    const query = body
      .replace(/\b(?:rate|price|monthly|seats?|weeks?|to|for|the)\b/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim();

    if (query && Number.isFinite(value) && value > 0) {
      return { edit: { field, query, value }, kind: 'edit' };
    }
  }
  if (/\b(?:vendor|quote|renewal|saas|subscription|seat)s?\b/u.test(text)) {
    return { kind: 'artifact', presetId: 'vendor-quotes' };
  }

  return { kind: 'artifact', presetId: 'q4-roadmap' };
};

const groupThousands = (value: string) => {
  const [whole = '0', fraction] = value.split('.');
  const sign = whole.startsWith('-') ? '-' : '';
  const digits = sign ? whole.slice(1) : whole;
  const grouped = digits.replaceAll(/\B(?=(\d{3})+(?!\d))/gu, ',');
  const cents = fraction && /[1-9]/u.test(fraction) ? `.${fraction}` : '';

  return `${sign}${grouped}${cents}`;
};

/**
 * Exact-decimal SUM of the last summed column (the Total, Annual or similar
 * formula column), formatted like `$203,500`.
 */
export const readLedgerHeadlineTotal = (
  evaluation: LedgerEvaluation,
  currencyPrefix = '$'
) => {
  const sum = evaluation.summaries.findLast((summary) => summary.sum)?.sum
    ?.value;

  return sum === undefined
    ? '—'
    : `${currencyPrefix}${groupThousands(formatRoundedDecimal(sum, 2))}`;
};

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 1);

const readTable = (editor: Editor, tableId: string) => {
  const entry = editor.read.nodes.byId(tableId);

  return entry && ElementApi.isElement(entry.node) ? entry : null;
};

/**
 * Rewrite one numeric cell of a live ledger in a single undo step. Formulas,
 * the SUM footer and every view re-evaluate from the edited document.
 */
export const applyChatLedgerEdit = (
  editor: Editor,
  artifact: ChatLedgerArtifact,
  edit: ChatLedgerEditIntent
): ChatLedgerEditResult | null => {
  const table = readTable(editor, artifact.tableId);

  if (!table) return null;

  const [head, ...body] = table.node.children;
  const headers =
    head && ElementApi.isElement(head)
      ? head.children.map((cell) => NodeApi.string(cell))
      : [];
  const col = headers.findIndex((header, index) =>
    EDIT_HEADERS[edit.field].includes(slugifyColumnHeader(header, index))
  );
  const wanted = words(edit.query);
  let best = { row: -1, score: 0 };

  body.forEach((row, index) => {
    if (!ElementApi.isElement(row) || !row.children[0]) return;

    const label = words(NodeApi.string(row.children[0]));
    const score = label.filter((word) => wanted.includes(word)).length;

    if (score > best.score) best = { row: index + 1, score };
  });

  const row = table.node.children[best.row];

  if (col < 1 || !row || !ElementApi.isElement(row)) return null;

  const [labelCell] = row.children;
  const cell = row.children[col];
  const paragraph =
    cell && ElementApi.isElement(cell) ? cell.children[0] : null;

  if (!labelCell || !paragraph || !ElementApi.isElement(paragraph)) {
    return null;
  }

  const previous = NodeApi.string(paragraph);
  const next = String(edit.value);
  const totalBefore = readLedgerHeadlineTotal(
    evaluateLedgerTable(table.node),
    artifact.currencyPrefix
  );
  const lastIndex = paragraph.children.length - 1;
  const last = paragraph.children[lastIndex];
  const textPath = [...table.path, best.row, col, 0];
  const end = {
    offset: last ? NodeApi.string(last).length : 0,
    path: [...textPath, lastIndex],
  };

  // Insert before deleting: the delete splits the old text, which would move
  // an insert point computed afterward.
  editor.update((tx) => {
    tx.history.newBatch();
    tx.text.insert(next, { at: end });
    tx.text.delete({
      at: { anchor: { offset: 0, path: [...textPath, 0] }, focus: end },
    });
  });

  const after = readTable(editor, artifact.tableId);

  return {
    header: headers[col] ?? edit.field,
    next,
    previous,
    rowLabel: NodeApi.string(labelCell),
    totalAfter: after
      ? readLedgerHeadlineTotal(
          evaluateLedgerTable(after.node),
          artifact.currencyPrefix
        )
      : totalBefore,
    totalBefore,
  };
};

/** One-line assistant reply for a settled follow-up edit. */
export const describeChatLedgerEdit = (
  result: ChatLedgerEditResult | null,
  edit: ChatLedgerEditIntent
) =>
  result
    ? `Updated ${result.rowLabel} ${result.header} ${result.previous} → ${result.next}. Total ${result.totalBefore} → ${result.totalAfter}.`
    : `I couldn't find "${edit.query}" in a ledger above. Name a row from one of the tables.`;

const BYOK_SYSTEM_PROMPT = `You build small calculated tables for a chat. Reply with one JSON object: {"title": string, "headers": string[], "rows": string[][]}. Use 2-6 headers and 1-8 rows; every row has one string per header. Prefer columns Name | Start | End | <qty> | <price> | <total> with ISO dates (YYYY-MM-DD) in Start and End. A total cell is an A1 formula over its own row, such as "=D2*E2" (the header is row 1). Plain numbers have no currency symbols or commas. No prose outside the JSON.`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCellText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 48 &&
  (!value.startsWith('=') || /^=[A-Z0-9*+\-/().,: ]+$/iu.test(value));

/** Validate a model reply into a table spec; anything off-shape is rejected. */
export const validateChatLedgerSpec = (raw: unknown): ChatLedgerSpec | null => {
  let value: unknown = raw;

  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isRecord(value)) return null;

  const { headers, rows, title } = value;

  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 60 ||
    !Array.isArray(headers) ||
    headers.length < 2 ||
    headers.length > 6 ||
    !Array.isArray(rows) ||
    rows.length < 1 ||
    rows.length > 8
  ) {
    return null;
  }

  const cleanHeaders: string[] = [];

  for (const header of headers) {
    if (
      typeof header !== 'string' ||
      !header.trim() ||
      header.length > 24 ||
      header.startsWith('=')
    ) {
      return null;
    }
    cleanHeaders.push(header.trim());
  }

  const cleanRows: string[][] = [];

  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== cleanHeaders.length) return null;

    const cells: string[] = [];

    for (const cell of row) {
      if (!isCellText(cell)) return null;
      cells.push(cell);
    }
    cleanRows.push(cells);
  }

  return { headers: cleanHeaders, rows: cleanRows, title: title.trim() };
};

/**
 * Ask an OpenAI-compatible endpoint for a table. The reply passes the same
 * validator as offline presets and never runs as code.
 */
export const requestByokChatTable = async (
  config: ChatTableByokConfig,
  prompt: string,
  signal?: AbortSignal
): Promise<ChatLedgerSpec | null> => {
  const response = await fetch(
    `${config.endpoint.replace(/\/+$/u, '')}/chat/completions`,
    {
      body: JSON.stringify({
        messages: [
          { content: BYOK_SYSTEM_PROMPT, role: 'system' },
          { content: prompt, role: 'user' },
        ],
        model: config.model,
        response_format: { type: 'json_object' },
        temperature: 0,
      }),
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal,
    }
  );

  if (!response.ok) throw new Error(`AI request failed (${response.status})`);

  const payload: unknown = await response.json();
  const content =
    isRecord(payload) &&
    Array.isArray(payload.choices) &&
    isRecord(payload.choices[0]) &&
    isRecord(payload.choices[0].message)
      ? payload.choices[0].message.content
      : null;

  return validateChatLedgerSpec(content);
};
