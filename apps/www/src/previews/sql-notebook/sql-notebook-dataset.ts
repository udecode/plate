export type DictColumn = Readonly<{
  codes: Uint16Array;
  dict: readonly string[];
  kind: 'dict';
  name: string;
}>;

export type NumberColumn = Readonly<{
  kind: 'number';
  name: string;
  values: Float64Array;
}>;

export type NotebookColumn = DictColumn | NumberColumn;

export type NotebookDatasetFormat = 'csv' | 'parquet';

export type NotebookTable = Readonly<{
  columnMap: Readonly<Record<string, NotebookColumn>>;
  columns: readonly NotebookColumn[];
  description: string;
  fileName: string;
  fileSizeBytes: number;
  format: NotebookDatasetFormat;
  label: string;
  name: string;
  rowCount: number;
  version: number;
}>;

const MONTHS = ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const QUARTERS = ['Q3', 'Q3', 'Q3', 'Q4', 'Q4', 'Q4'] as const;
const REGIONS = ['NA', 'EMEA', 'APAC'] as const;
const PLANS = ['Starter', 'Pro', 'Enterprise'] as const;
const SEGMENTS = ['SaaS', 'Fintech', 'DevTools', 'AI Labs', 'Health'] as const;

const REGION_WEIGHTS = [1.24, 0.94, 0.78] as const;
const PLAN_BASE_MRR = [420, 2150, 8600] as const;
const MONTH_GROWTH = [0.84, 0.91, 0.98, 1.06, 1.15, 1.28] as const;

const ACCOUNT_PREFIXES = [
  'Northstar',
  'Vanguard',
  'Meridian',
  'Helios',
  'Kestrel',
  'Cobalt',
  'Redwood',
  'Lattice',
  'Horizon',
  'Solstice',
  'Arcadia',
  'Prism',
  'Beacon',
  'Strata',
  'Vertex',
  'Summit',
] as const;

const ACCOUNT_SUFFIXES = [
  'Cloud',
  'Labs',
  'Systems',
  'AI',
  'Data',
  'Pay',
  'Ops',
  'Bio',
  'Works',
  'Grid',
] as const;

function createMulberry32(seed: number) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function buildColumnMap(
  columns: readonly NotebookColumn[]
): Readonly<Record<string, NotebookColumn>> {
  const map: Record<string, NotebookColumn> = {};

  for (const col of columns) {
    map[col.name] = col;
  }

  return map;
}

const ACCOUNT_NAMES: readonly string[] = ACCOUNT_PREFIXES.flatMap((prefix) =>
  ACCOUNT_SUFFIXES.map((suffix) => `${prefix} ${suffix}`)
);

export type PresetDatasetId = 'saas-revenue' | 'usage-billing';

const DATASET_CACHE = new Map<PresetDatasetId, NotebookTable>();

export function buildPresetDataset(
  presetId: PresetDatasetId = 'saas-revenue'
): NotebookTable {
  const cached = DATASET_CACHE.get(presetId);

  if (cached) return cached;

  const rowCount = 50_000;
  const isUsage = presetId === 'usage-billing';
  const rand = createMulberry32(isUsage ? 91_407 : 42_026);

  const monthCodes = new Uint16Array(rowCount);
  const quarterCodes = new Uint16Array(rowCount);
  const regionCodes = new Uint16Array(rowCount);
  const planCodes = new Uint16Array(rowCount);
  const segmentCodes = new Uint16Array(rowCount);
  const accountCodes = new Uint16Array(rowCount);
  const mrrValues = new Float64Array(rowCount);
  const expansionValues = new Float64Array(rowCount);
  const seatValues = new Float64Array(rowCount);

  const quarterDict = ['Q3', 'Q4'] as const;

  for (let i = 0; i < rowCount; i += 1) {
    const monthIdx = Math.min(
      5,
      Math.floor(rand() ** (isUsage ? 0.72 : 0.85) * 6)
    );
    const regionRoll = rand();
    const regionIdx = isUsage
      ? regionRoll < 0.36
        ? 0
        : regionRoll < 0.76
          ? 1
          : 2
      : regionRoll < 0.48
        ? 0
        : regionRoll < 0.81
          ? 1
          : 2;

    const planRoll = rand();
    const planIdx = isUsage
      ? planRoll < 0.4
        ? 0
        : planRoll < 0.75
          ? 1
          : 2
      : planRoll < 0.52
        ? 0
        : planRoll < 0.84
          ? 1
          : 2;

    const segRoll = rand();
    const segmentIdx = isUsage
      ? segRoll < 0.36
        ? 3
        : segRoll < 0.62
          ? 2
          : segRoll < 0.81
            ? 1
            : segRoll < 0.93
              ? 0
              : 4
      : segRoll < 0.31
        ? 3
        : segRoll < 0.56
          ? 1
          : segRoll < 0.76
            ? 2
            : segRoll < 0.9
              ? 0
              : 4;
    const accountIdx = Math.floor(rand() * ACCOUNT_NAMES.length);

    const spread = 0.58 + rand() * 1.15;
    const base = PLAN_BASE_MRR[planIdx] * (isUsage ? 1.18 : 1);
    const mrr = Math.round(
      base * REGION_WEIGHTS[regionIdx] * MONTH_GROWTH[monthIdx] * spread
    );
    const expansionRate =
      planIdx === 2
        ? 0.08 + rand() * 0.24
        : planIdx === 1
          ? 0.03 + rand() * 0.14
          : -0.02 + rand() * 0.08;
    const expansion = Math.round(mrr * expansionRate);
    const seats =
      planIdx === 2
        ? 40 + Math.floor(rand() * 210)
        : planIdx === 1
          ? 10 + Math.floor(rand() * 38)
          : 2 + Math.floor(rand() * 10);

    monthCodes[i] = monthIdx;
    quarterCodes[i] = QUARTERS[monthIdx] === 'Q3' ? 0 : 1;
    regionCodes[i] = regionIdx;
    planCodes[i] = planIdx;
    segmentCodes[i] = segmentIdx;
    accountCodes[i] = accountIdx;
    mrrValues[i] = mrr;
    expansionValues[i] = expansion;
    seatValues[i] = seats;
  }

  const columns: readonly NotebookColumn[] = [
    { codes: monthCodes, dict: MONTHS, kind: 'dict', name: 'month' },
    { codes: quarterCodes, dict: quarterDict, kind: 'dict', name: 'quarter' },
    { codes: regionCodes, dict: REGIONS, kind: 'dict', name: 'region' },
    { codes: planCodes, dict: PLANS, kind: 'dict', name: 'plan' },
    { codes: segmentCodes, dict: SEGMENTS, kind: 'dict', name: 'segment' },
    { codes: accountCodes, dict: ACCOUNT_NAMES, kind: 'dict', name: 'account' },
    { kind: 'number', name: 'mrr', values: mrrValues },
    { kind: 'number', name: 'expansion_mrr', values: expansionValues },
    { kind: 'number', name: 'seats', values: seatValues },
  ];

  const table: NotebookTable = {
    columnMap: buildColumnMap(columns),
    columns,
    description: isUsage
      ? '50,000 metered API usage rows with heavy EMEA enterprise expansion'
      : '50,000 SaaS subscription billing rows across NA, EMEA, and APAC',
    fileName: isUsage ? 'eu_usage_50k.csv' : 'saas_revenue_50k.parquet',
    fileSizeBytes: isUsage ? 3_124_800 : 1_482_400,
    format: isUsage ? 'csv' : 'parquet',
    label: isUsage ? 'eu_usage_50k.csv' : 'saas_revenue_50k.parquet',
    name: 'sales',
    rowCount,
    version: isUsage ? 2 : 1,
  };

  DATASET_CACHE.set(presetId, table);

  return table;
}

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];

    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }

  fields.push(current.trim());

  return fields;
}

function normalizeColumnName(raw: string, index: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');

  return cleaned || `col_${index + 1}`;
}

export function parseCsvToNotebookTable(
  text: string,
  fileName: string,
  version: number
): NotebookTable {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length < 2) {
    throw new Error('CSV needs a header row and at least one data row.');
  }

  const headers = splitCsvLine(lines[0]).map(normalizeColumnName);
  const colCount = headers.length;
  const rowCount = lines.length - 1;

  const rawCols: string[][] = Array.from(
    { length: colCount },
    () => new Array<string>(rowCount)
  );
  const numericFlags = new Array<boolean>(colCount).fill(true);

  for (let r = 0; r < rowCount; r += 1) {
    const fields = splitCsvLine(lines[r + 1]);

    for (let c = 0; c < colCount; c += 1) {
      const value = fields[c] ?? '';
      rawCols[c][r] = value;

      if (numericFlags[c] && value !== '') {
        const cleaned = value.replace(/[$,%\s]/g, '');
        if (cleaned === '' || !Number.isFinite(Number(cleaned))) {
          numericFlags[c] = false;
        }
      }
    }
  }

  const columns: NotebookColumn[] = headers.map((name, c) => {
    const raw = rawCols[c];

    if (numericFlags[c]) {
      const values = new Float64Array(rowCount);
      for (let r = 0; r < rowCount; r += 1) {
        const cleaned = raw[r].replace(/[$,%\s]/g, '');
        values[r] = cleaned === '' ? 0 : Number(cleaned);
      }

      return { kind: 'number', name, values };
    }

    const dict: string[] = [];
    const lookup = new Map<string, number>();
    const codes = new Uint16Array(rowCount);

    for (let r = 0; r < rowCount; r += 1) {
      const token = raw[r];
      let code = lookup.get(token);

      if (code === undefined) {
        code = dict.length;
        dict.push(token);
        lookup.set(token, code);
      }

      codes[r] = code;
    }

    return { codes, dict, kind: 'dict', name };
  });

  return {
    columnMap: buildColumnMap(columns),
    columns,
    description: `${rowCount.toLocaleString('en-US')} rows loaded locally from ${fileName}`,
    fileName,
    fileSizeBytes: new TextEncoder().encode(text).byteLength,
    format: 'csv',
    label: fileName,
    name: 'sales',
    rowCount,
    version,
  };
}

export function isParquetHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x41 &&
    bytes[2] === 0x52 &&
    bytes[3] === 0x31
  );
}

export function serializeTableToCsv(
  table: NotebookTable,
  maxRows = table.rowCount
): string {
  const limit = Math.min(table.rowCount, maxRows);
  const lines = new Array<string>(limit + 1);
  lines[0] = table.columns.map((col) => col.name).join(',');

  for (let r = 0; r < limit; r += 1) {
    const cells = new Array<string>(table.columns.length);

    for (let c = 0; c < table.columns.length; c += 1) {
      const col = table.columns[c];
      cells[c] =
        col.kind === 'number'
          ? String(col.values[r])
          : (col.dict[col.codes[r]] ?? '');
    }

    lines[r + 1] = cells.join(',');
  }

  return lines.join('\n');
}

export function getDistinctValues(
  table: NotebookTable,
  columnName: string,
  maxItems = 8
): readonly string[] {
  const col = table.columnMap[columnName];

  if (!col || col.kind !== 'dict') return [];

  return col.dict.slice(0, maxItems);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(1)} MB`;
  }
  if (bytes >= 1000) {
    return `${Math.round(bytes / 1000)} KB`;
  }

  return `${bytes} B`;
}
