import { type Editor, ElementApi, NodeApi, type Value } from 'platejs';
import {
  type BasesChartConfig,
  type BasesTimelineConfig,
  evaluateLedgerTable,
  formatRoundedDecimal,
  type LedgerEvaluation,
  slugifyColumnHeader,
  type TimelineZoomScale,
} from 'platejs/database/records';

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

/** Presets the header switcher and the `?preset=` deep link open. */
export const CHAT_MORPH_PRESET_OPTIONS = [
  { id: 'q4-roadmap', label: 'Q4 Roadmap' },
  { id: 'saas-pricing', label: 'SaaS Pricing' },
  { id: 'eng-latency', label: 'Eng Latency' },
  { id: 'clinical-dosing', label: 'Clinical Dosing' },
] as const;

/** A preset the workspace can open on. */
export type ChatMorphPresetId =
  (typeof CHAT_MORPH_PRESET_OPTIONS)[number]['id'];

/** Seeded ledgers the offline assistant can build. */
export type ChatLedgerPresetId = ChatMorphPresetId | 'vendor-quotes';

/** Plain table content a preset or a model reply supplies. */
export type ChatLedgerSpec = Readonly<{
  headers: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
  title: string;
}>;

/**
 * Where an explainer control reads and writes. `row` and `col` are 0-based;
 * `row` counts body rows below the header.
 */
export type ChatExplainerBinding =
  | Readonly<{ col: number; kind: 'cell'; row: number }>
  | Readonly<{ col: number; kind: 'column' }>;

/** A slider or stepper bound two-way to ledger cells. */
export type ChatExplainerControl = Readonly<{
  binding: ChatExplainerBinding;
  id: string;
  kind: 'slider' | 'stepper';
  label: string;
  max: number;
  min: number;
  step: number;
  prefix?: string;
  suffix?: string;
}>;

/** A live calculated table embedded in an assistant turn. */
export type ChatLedgerArtifact = Readonly<{
  chartConfig: BasesChartConfig;
  controls: readonly ChatExplainerControl[];
  currencyPrefix: string;
  defaultView: ChatMorphView;
  document: Value;
  id: string;
  presetId: ChatLedgerPresetId;
  tableId: string;
  timelineConfig: BasesTimelineConfig | undefined;
  title: string;
  unitSuffix: string;
}>;

/** Which ledger column a follow-up prompt rewrites. */
export type ChatLedgerEditField =
  | 'calls'
  | 'discount'
  | 'dose'
  | 'load'
  | 'rate'
  | 'seats'
  | 'weeks'
  | 'weight';

/**
 * A follow-up that rewrites one numeric cell of an existing ledger, or the
 * whole column when `query` names no row.
 */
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

type ChatQuickPrompt = Readonly<{ label: string; prompt: string }>;

type ChatLedgerPreset = Readonly<{
  controls: readonly ChatExplainerControl[];
  currencyPrefix: string;
  defaultView: ChatMorphView;
  intro: string;
  prompt: string;
  quickPrompts: readonly ChatQuickPrompt[];
  spec: ChatLedgerSpec;
  steps: readonly ChatTraceStep[];
  timelineZoom: TimelineZoomScale;
  columnWidths?: readonly number[];
  unitSuffix?: string;
}>;

const VENDOR_QUOTES_PROMPT: ChatQuickPrompt = {
  label: 'Compare vendor quotes',
  prompt: 'compare vendor quotes',
};

const PRESETS: Readonly<Record<ChatLedgerPresetId, ChatLedgerPreset>> = {
  'clinical-dosing': {
    controls: [
      {
        binding: { col: 1, kind: 'column' },
        id: 'patient-weight',
        kind: 'slider',
        label: 'Patient Weight',
        max: 120,
        min: 20,
        step: 1,
        suffix: ' kg',
      },
      {
        binding: { col: 2, kind: 'cell', row: 0 },
        id: 'amoxicillin-dose',
        kind: 'stepper',
        label: 'Amoxicillin mg/kg',
        max: 30,
        min: 5,
        step: 2.5,
      },
    ],
    currencyPrefix: '',
    defaultView: 'chart',
    intro:
      'Built the daily regimen as a live dosing table. Move the weight and every dose recalculates.',
    prompt: 'calculate weight-based daily dosing regimen',
    quickPrompts: [
      {
        label: 'Set Amoxicillin dose to 20',
        prompt: 'set amoxicillin dose to 20',
      },
      { label: 'Model SaaS pricing tiers', prompt: 'model saas pricing tiers' },
    ],
    spec: {
      headers: ['Medication', 'Weight kg', 'mg/kg', 'Doses/d', 'Daily mg'],
      rows: [
        ['Amoxicillin', '70', '15', '2', '=B2*C2*D2'],
        ['Acetaminophen', '70', '12.5', '3', '=MIN(B3*C3*D3,3000)'],
        ['Ibuprofen', '70', '6', '3', '=MIN(B4*C4*D4,2400)'],
        ['Ondansetron', '70', '0.15', '2', '=MIN(B5*C5*D5,24)'],
      ],
      title: 'Daily Regimen · Weight Dosing',
    },
    steps: [
      {
        durationMs: 1200,
        id: 'load-formulary',
        label: 'Load dosing formulary',
        status: 'done',
        summary: 'Matched 4 medications to mg/kg dosing rules',
        tool: 'query_formulary',
      },
      {
        aclNote: 'Patient MRN redacted',
        durationMs: 1400,
        id: 'compute-ledger',
        label: 'Build dosing ledger',
        status: 'done',
        summary: 'Built exact-decimal mg/kg formulas with daily max caps',
        tool: 'compute_ledger',
      },
    ],
    timelineZoom: 'month',
    unitSuffix: ' mg',
  },
  'eng-latency': {
    controls: [
      {
        binding: { col: 3, kind: 'column' },
        id: 'traffic-load',
        kind: 'slider',
        label: 'Traffic Load',
        max: 3,
        min: 1,
        step: 0.1,
        suffix: 'x',
      },
      {
        binding: { col: 1, kind: 'cell', row: 2 },
        id: 'ledger-calls',
        kind: 'stepper',
        label: 'Ledger Calls',
        max: 10,
        min: 1,
        step: 1,
      },
    ],
    currencyPrefix: '',
    defaultView: 'chart',
    intro:
      'Broke checkout P99 into a live latency budget. Push the load and watch which hop blows it.',
    prompt: 'profile checkout api p99 latency budget',
    quickPrompts: [
      {
        label: 'Set Ledger Query calls to 5',
        prompt: 'set ledger query calls to 5',
      },
      {
        label: 'Audit Q4 roadmap & budget',
        prompt: 'audit q4 roadmap & budget',
      },
    ],
    spec: {
      headers: ['Service', 'Calls', 'Unit ms', 'Load x', 'P99 ms'],
      rows: [
        ['Edge Router', '1', '4.5', '1.2', '=B2*C2*D2'],
        ['Auth Verify', '2', '8', '1.2', '=B3*C3*D3'],
        ['Ledger Query', '3', '14.5', '1.2', '=B4*C4*D4*D4'],
        ['Formula Eval', '2', '6.5', '1.2', '=B5*C5*D5'],
        ['Webhook Fanout', '1', '11', '1.2', '=B6*C6*D6'],
      ],
      title: 'Checkout API · P99 Latency',
    },
    steps: [
      {
        durationMs: 1300,
        id: 'sample-traces',
        label: 'Sample P99 traces',
        status: 'done',
        summary: 'Sampled 12k checkout traces across 5 hops',
        tool: 'query_traces',
      },
      {
        durationMs: 1200,
        id: 'compute-ledger',
        label: 'Build latency ledger',
        status: 'done',
        summary: 'Built exact-decimal hop formulas & queueing rollup',
        tool: 'compute_ledger',
      },
    ],
    timelineZoom: 'month',
    unitSuffix: ' ms',
  },
  'q4-roadmap': {
    columnWidths: [146, 98, 98, 76, 94, 180],
    controls: [
      {
        binding: { col: 4, kind: 'cell', row: 1 },
        id: 'agent-composer-rate',
        kind: 'slider',
        label: 'Agent Composer Rate',
        max: 22_000,
        min: 8000,
        prefix: '$',
        step: 500,
      },
      {
        binding: { col: 3, kind: 'cell', row: 1 },
        id: 'agent-composer-weeks',
        kind: 'stepper',
        label: 'Agent Composer Weeks',
        max: 12,
        min: 1,
        step: 1,
        suffix: 'w',
      },
    ],
    currencyPrefix: '$',
    defaultView: 'chart',
    intro:
      'Built your Q4 roadmap & budget as a live calculated table. Edit any cell or switch views below.',
    prompt: 'audit q4 roadmap & budget',
    quickPrompts: [
      VENDOR_QUOTES_PROMPT,
      {
        label: 'Bump Agent Composer to 6w',
        prompt: 'bump agent composer to 6 weeks',
      },
    ],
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
  'saas-pricing': {
    controls: [
      {
        binding: { col: 3, kind: 'column' },
        id: 'annual-discount',
        kind: 'slider',
        label: 'Annual Discount',
        max: 40,
        min: 0,
        step: 1,
        suffix: '%',
      },
      {
        binding: { col: 1, kind: 'cell', row: 1 },
        id: 'team-seats',
        kind: 'stepper',
        label: 'Team Seats',
        max: 120,
        min: 5,
        step: 5,
      },
    ],
    currencyPrefix: '$',
    defaultView: 'chart',
    intro:
      'Modeled your pricing tiers as a live ARR table. Drag the discount and every tier reprices.',
    prompt: 'model saas pricing tiers & annual discount',
    quickPrompts: [
      { label: 'Bump Team seats to 45', prompt: 'bump team seats to 45' },
      VENDOR_QUOTES_PROMPT,
    ],
    spec: {
      headers: ['Tier', 'Seats', 'List', 'Disc %', 'Annual'],
      rows: [
        ['Starter', '40', '15', '20', '=B2*C2*(1-D2/100)*12'],
        ['Team', '25', '35', '20', '=B3*C3*(1-D3/100)*12'],
        ['Business', '12', '79', '20', '=B4*C4*(1-D4/100)*12'],
        ['Enterprise', '8', '149', '20', '=B5*C5*(1-D5/100)*12+6000'],
      ],
      title: 'SaaS Pricing · Annual ARR',
    },
    steps: [
      {
        durationMs: 1200,
        id: 'load-tiers',
        label: 'Load pricing tiers',
        status: 'done',
        summary: 'Pulled 4 tiers and 85 seats from billing',
        tool: 'query_billing',
      },
      {
        durationMs: 1300,
        id: 'compute-ledger',
        label: 'Build ARR ledger',
        status: 'done',
        summary: 'Exact-decimal =B*C*(1-D/100)*12 formulas',
        tool: 'compute_ledger',
      },
    ],
    timelineZoom: 'month',
  },
  'vendor-quotes': {
    columnWidths: [118, 96, 96, 60, 76, 190],
    controls: [],
    currencyPrefix: '$',
    defaultView: 'chart',
    intro:
      'Lined up the four renewal quotes as a live table. Annual cost recalculates as you change seats or price.',
    prompt: VENDOR_QUOTES_PROMPT.prompt,
    quickPrompts: [],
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

/** The prompt a preset replays and the composer shortcuts it offers. */
export const readChatMorphPresetPrompts = (presetId: ChatLedgerPresetId) => {
  const { prompt, quickPrompts } = PRESETS[presetId];

  return { prompt, quickPrompts };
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
const ARTIFACT_TABLE_WIDTH = 692;
const MIN_COLUMN_WIDTH = 76;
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
  controls = [],
  currencyPrefix,
  defaultView,
  id,
  presetId,
  spec,
  timelineZoom,
  unitSuffix = '',
}: Readonly<{
  columnWidths: readonly number[];
  currencyPrefix: string;
  defaultView: ChatMorphView;
  id: string;
  presetId: ChatLedgerPresetId;
  spec: ChatLedgerSpec;
  timelineZoom: TimelineZoomScale;
  controls?: readonly ChatExplainerControl[];
  unitSuffix?: string;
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
    controls,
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
    unitSuffix,
  };
};

const presetArtifact = (
  id: string,
  presetId: ChatLedgerPresetId,
  spec?: ChatLedgerSpec
) => {
  const preset = PRESETS[presetId];

  return buildChatLedgerArtifact({
    columnWidths: spec
      ? sizeChatLedgerColumns(spec)
      : (preset.columnWidths ?? sizeChatLedgerColumns(preset.spec)),
    // Controls bind preset cells by position, so a model-built table drops them.
    controls: spec ? [] : preset.controls,
    currencyPrefix: preset.currencyPrefix,
    defaultView: preset.defaultView,
    id,
    presetId,
    spec: spec ?? preset.spec,
    timelineZoom: preset.timelineZoom,
    unitSuffix: preset.unitSuffix,
  });
};

const editStep = (edit: ChatLedgerEditIntent): ChatTraceStep => ({
  durationMs: 900,
  id: 'update-cell',
  label: edit.query
    ? `Update ${edit.field} for "${edit.query}"`
    : `Update every ${edit.field}`,
  status: 'done',
  summary: edit.query
    ? 'Rewrote 1 cell; formulas & SUM rolled up live'
    : 'Rewrote the column; formulas & SUM rolled up live',
  tool: 'update_cell',
});

/** Turn 1: the settled preset turn, shown on mount. */
export const createSeededChatMorphTurn = (
  presetId: ChatLedgerPresetId = 'q4-roadmap'
): ChatMorphTurn => {
  const preset = PRESETS[presetId];

  return {
    artifact: presetArtifact('turn-1', presetId),
    id: 'turn-1',
    intro: preset.intro,
    kind: 'artifact',
    prompt: preset.prompt,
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
  /^(?:please\s+)?(bump|set|cut|move|extend|shrink|change|make|raise|lower|drop|increase|reduce)\s+(.+?)\s+to\s+\$?([\d,]+(?:\.\d+)?)\s*(k|kg|w|wk|wks|weeks?|seats?|calls?|%|x|mg\/kg|ms|\/mo|per month|monthly|rate)?(?![a-z])/iu;

// Checked in order against the unit, then the prompt body; `dose` runs before
// `weight` because `mg/kg` also contains `kg`.
const FIELD_WORDS: ReadonlyArray<readonly [ChatLedgerEditField, RegExp]> = [
  ['weeks', /^(?:w|wks?|weeks?)$|\bweeks?\b/u],
  ['seats', /\bseats?\b/u],
  ['calls', /\bcalls?\b/u],
  ['load', /^x$|\bload\b/u],
  ['discount', /%|\bdisc(?:ount)?\b/u],
  ['dose', /mg\/kg|\bdos(?:e|ing)\b/u],
  ['weight', /\b(?:kg|weight)\b/u],
  ['rate', /^(?:k|\/mo)$|\b(?:rate|price|monthly|per month)\b/u],
];

const FIELD_HEADERS: Readonly<Record<ChatLedgerEditField, RegExp>> = {
  calls: /^calls$/u,
  discount: /^disc/u,
  dose: /^(?:mg\/kg|dose)$/u,
  load: /^load\b/u,
  rate: /^(?:rate|monthly|list)$/u,
  seats: /^seats$/u,
  weeks: /^weeks$/u,
  weight: /^weight\b/u,
};

const FIELD_NOISE =
  /\b(?:rate|price|monthly|seats?|weeks?|calls?|load|disc(?:ount)?|dos(?:e|ing)|weight|mg|kg|to|for|the|all|every|rows?)\b/gu;

const findField = (text: string) =>
  text ? FIELD_WORDS.find(([, pattern]) => pattern.test(text))?.[0] : undefined;

const PRESET_ROUTES: ReadonlyArray<readonly [ChatLedgerPresetId, RegExp]> = [
  ['vendor-quotes', /\b(?:vendors?|quotes?|renewals?)\b/u],
  ['saas-pricing', /\b(?:saas|pricing|tiers?|arr|subscriptions?)\b/u],
  ['eng-latency', /\b(?:latency|p99|api|services?)\b/u],
  ['clinical-dosing', /\b(?:dos(?:e|es|ing)|regimen|medications?)\b/u],
];

/**
 * Route a prompt to a fresh ledger or a follow-up edit. An edit names a row
 * ("bump agent composer to 6 weeks") or only a field ("set load to 2"), which
 * rewrites that whole column.
 */
export const planChatMorphPrompt = (prompt: string): ChatMorphIntent => {
  const text = prompt.trim().toLowerCase();
  const match = EDIT_PATTERN.exec(text);

  if (match) {
    const body = match[2] ?? '';
    const unit = match[4] ?? '';
    const raw = Number((match[3] ?? '').replaceAll(',', ''));
    const value = unit === 'k' ? raw * 1000 : raw;
    const named = findField(unit) ?? findField(body);
    const query = body
      .replace(FIELD_NOISE, ' ')
      .replace(/[^a-z0-9]+/gu, ' ')
      .trim();

    if ((query || named) && Number.isFinite(value) && value > 0) {
      return { edit: { field: named ?? 'weeks', query, value }, kind: 'edit' };
    }
  }

  return {
    kind: 'artifact',
    presetId:
      PRESET_ROUTES.find(([, pattern]) => pattern.test(text))?.[0] ??
      'q4-roadmap',
  };
};

/** Group thousands and drop an all-zero fraction; `cents` pads it to 2. */
const groupThousands = (value: string, cents = false) => {
  const [whole = '0', fraction] = value.split('.');
  const sign = whole.startsWith('-') ? '-' : '';
  const digits = sign ? whole.slice(1) : whole;
  const grouped = digits.replaceAll(/\B(?=(\d{3})+(?!\d))/gu, ',');
  const tail =
    fraction && /[1-9]/u.test(fraction)
      ? `.${cents ? fraction.padEnd(2, '0') : fraction}`
      : '';

  return `${sign}${grouped}${tail}`;
};

/**
 * Exact-decimal SUM of the last summed column (the Total, Annual or similar
 * formula column), formatted like `$33,836.40`, `105.6 ms` or `6,006 mg`.
 * Currency shows whole dollars or cents; units round to one decimal.
 */
export const readLedgerHeadlineTotal = (
  evaluation: LedgerEvaluation,
  currencyPrefix = '$',
  unitSuffix = ''
) => {
  const sum = evaluation.summaries.findLast((summary) => summary.sum)?.sum
    ?.value;

  return sum === undefined
    ? '—'
    : `${currencyPrefix}${groupThousands(formatRoundedDecimal(sum, currencyPrefix ? 2 : 1), currencyPrefix !== '')}${unitSuffix}`;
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

/** Absolute table row (the header is 0) and column of one cell. */
type CellCoord = readonly [row: number, col: number];

/** The text and text range of each addressed cell; missing cells drop out. */
const readCells = (
  editor: Editor,
  tableId: string,
  coords: readonly CellCoord[]
) => {
  const table = readTable(editor, tableId);

  if (!table) return [];

  return coords.flatMap(([row, col]) => {
    const rowNode = table.node.children[row];
    const cell =
      rowNode && ElementApi.isElement(rowNode) ? rowNode.children[col] : null;
    const paragraph =
      cell && ElementApi.isElement(cell) ? cell.children[0] : null;

    if (!paragraph || !ElementApi.isElement(paragraph)) return [];

    const lastIndex = paragraph.children.length - 1;
    const last = paragraph.children[lastIndex];
    const textPath = [...table.path, row, col, 0];

    return [
      {
        end: {
          offset: last ? NodeApi.string(last).length : 0,
          path: [...textPath, lastIndex],
        },
        previous: NodeApi.string(paragraph),
        start: { offset: 0, path: [...textPath, 0] },
      },
    ];
  });
};

/**
 * Rewrite cells in one `editor.update`, so formulas, the SUM footer and every
 * view re-evaluate once. `merge` folds the write into the previous undo step.
 */
const rewriteCells = (
  editor: Editor,
  tableId: string,
  coords: readonly CellCoord[],
  next: string,
  merge: boolean
) => {
  const changed = readCells(editor, tableId, coords).filter(
    (target) => target.previous !== next
  );

  if (changed.length === 0) return;

  // Insert before deleting: the delete splits the old text, which would move
  // an insert point computed afterward. Cells sit on separate paths, so one
  // cell's rewrite never shifts another's points.
  editor.update((tx) => {
    if (merge) tx.history.merge();
    else tx.history.newBatch();

    for (const target of changed) {
      tx.text.insert(next, { at: target.end });
      // A collapsed delete would eat the inserted text's first character.
      if (target.previous) {
        tx.text.delete({ at: { anchor: target.start, focus: target.end } });
      }
    }
  });
};

/**
 * Rewrite a numeric column of a live ledger in a single undo step: one row the
 * query names, or every body row when the query names none.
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
  const col = headers.findIndex((header) =>
    FIELD_HEADERS[edit.field].test(header.trim().toLowerCase())
  );
  const wanted = words(edit.query);
  let best = { row: -1, score: 0 };

  body.forEach((row, index) => {
    if (!ElementApi.isElement(row) || !row.children[0]) return;

    const label = words(NodeApi.string(row.children[0]));
    const score = label.filter((word) => wanted.includes(word)).length;

    if (score > best.score) best = { row: index + 1, score };
  });

  const rows =
    wanted.length === 0
      ? body.map((_, index) => index + 1)
      : best.row > 0
        ? [best.row]
        : [];
  const coords = rows.map((row) => [row, col] as const);
  const [first] = readCells(editor, artifact.tableId, coords);

  if (col < 1 || !first) return null;

  const labelRow = table.node.children[rows[0] ?? -1];
  const next = String(edit.value);
  const totalBefore = readLedgerHeadlineTotal(
    evaluateLedgerTable(table.node),
    artifact.currencyPrefix,
    artifact.unitSuffix
  );

  rewriteCells(editor, artifact.tableId, coords, next, false);

  const after = readTable(editor, artifact.tableId);

  return {
    header: headers[col] ?? edit.field,
    next,
    previous: first.previous,
    rowLabel:
      wanted.length === 0
        ? 'every row'
        : labelRow && ElementApi.isElement(labelRow) && labelRow.children[0]
          ? NodeApi.string(labelRow.children[0])
          : edit.query,
    totalAfter: after
      ? readLedgerHeadlineTotal(
          evaluateLedgerTable(after.node),
          artifact.currencyPrefix,
          artifact.unitSuffix
        )
      : totalBefore,
    totalBefore,
  };
};

/** One-line assistant reply for a settled follow-up edit. */
export const describeChatLedgerEdit = (
  result: ChatLedgerEditResult | null,
  edit: ChatLedgerEditIntent
) => {
  if (result) {
    return `Updated ${result.rowLabel} ${result.header} ${result.previous} → ${result.next}. Total ${result.totalBefore} → ${result.totalAfter}.`;
  }

  return edit.query
    ? `I couldn't find "${edit.query}" in a ledger above. Name a row from one of the tables.`
    : `I couldn't find a ${edit.field} column in a ledger above.`;
};

const decimalsOf = (step: number) => String(step).split('.')[1]?.length ?? 0;

/** Clamp a raw control value to its range and snap it to the step grid. */
export const snapExplainerValue = (
  control: ChatExplainerControl,
  value: number
) => {
  const steps = Math.round((value - control.min) / control.step);
  const snapped = Math.min(
    control.max,
    Math.max(control.min, control.min + steps * control.step)
  );

  return Number(snapped.toFixed(decimalsOf(control.step)));
};

/** A control's readout, like `$14,500`, `4w`, `1.2x` or `70 kg`. */
export const formatExplainerValue = (
  control: ChatExplainerControl,
  value: number
) =>
  `${control.prefix ?? ''}${groupThousands(String(value))}${control.suffix ?? ''}`;

const explainerCoords = (
  editor: Editor,
  tableId: string,
  { binding }: ChatExplainerControl
): CellCoord[] => {
  if (binding.kind === 'cell') return [[binding.row + 1, binding.col]];

  const rowCount = readTable(editor, tableId)?.node.children.length ?? 0;

  return Array.from({ length: Math.max(0, rowCount - 1) }, (_, index) => [
    index + 1,
    binding.col,
  ]);
};

/** The live text of every cell a control is bound to, top to bottom. */
export const readExplainerCells = (
  editor: Editor,
  tableId: string,
  control: ChatExplainerControl
) =>
  readCells(editor, tableId, explainerCoords(editor, tableId, control)).map(
    (cell) => cell.previous
  );

const parseCellNumber = (text: string) => {
  const trimmed = text.replaceAll(',', '').trim();
  const value = Number(trimmed);

  return trimmed && Number.isFinite(value) ? value : null;
};

/**
 * Derive a control's value from its bound cells. When a direct cell edit makes
 * the cells disagree, the control follows the edited cell: the first one that
 * differs from the control's last write, or from the most common value when
 * the cells no longer hold that write.
 */
export const resolveExplainerValue = (
  texts: readonly string[],
  lastWritten?: number
): Readonly<{ mixed: boolean; value: number }> | null => {
  const values = texts.flatMap((text) => parseCellNumber(text) ?? []);
  const [first] = values;

  if (first === undefined) return null;
  if (values.every((value) => value === first)) {
    return { mixed: false, value: first };
  }

  const counts = new Map<number, number>();
  let common = first;

  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1;

    counts.set(value, count);
    if (count > (counts.get(common) ?? 0)) common = value;
  }

  const baseline =
    lastWritten !== undefined && values.includes(lastWritten)
      ? lastWritten
      : common;

  return {
    mixed: true,
    value: values.find((value) => value !== baseline) ?? first,
  };
};

/**
 * Write a control value into its bound cells in one `editor.update`. A column
 * binding rewrites every body row; `merge` folds a continuing drag into the
 * undo step its first write opened.
 */
export const writeExplainerControl = (
  editor: Editor,
  tableId: string,
  control: ChatExplainerControl,
  value: number,
  merge: boolean
) =>
  rewriteCells(
    editor,
    tableId,
    explainerCoords(editor, tableId, control),
    String(value),
    merge
  );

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
