import type {
  AutoIdAllocationResult,
  AutoIdColumnConfig,
  AutoIdSequenceState,
  DataSourceRow,
} from './sources';

/** Formats auto id from `config`, `num` into canonical display or wire text in the edge-safe engine. */
export function formatAutoId(config: AutoIdColumnConfig, num: number): string {
  if (!Number.isSafeInteger(num) || num < 1) {
    throw new RangeError('Auto-ID sequence number must be a positive integer.');
  }
  const pad = Math.max(1, Math.min(12, Math.floor(config.padLength ?? 3)));
  const sep = config.separator ?? '-';
  const prefix = config.prefix.trim();
  const digits = String(num).padStart(pad, '0');
  return prefix ? `${prefix}${sep}${digits}` : digits;
}

/** Parses and validates auto id number from `config`, `raw` for the edge-safe engine. */
export function parseAutoIdNumber(
  config: AutoIdColumnConfig,
  raw: unknown
): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const prefix = config.prefix.trim();
  const sep = config.separator ?? '-';
  const head = prefix ? `${prefix}${sep}` : '';
  if (head && !trimmed.startsWith(head)) return null;
  const rest = trimmed.slice(head.length);
  if (!/^\d+$/.test(rest)) return null;
  const parsed = Number.parseInt(rest, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/** Runs allocate auto id from `config`, `state`, `existingIds` within the edge-safe engine. */
export function allocateAutoId(
  config: AutoIdColumnConfig,
  state?: AutoIdSequenceState | null,
  existingIds?: readonly unknown[]
): AutoIdAllocationResult {
  const startAt = Math.max(1, Math.floor(config.startAt ?? 1));
  let watermark = Math.max(startAt, Math.floor(state?.nextNumber ?? startAt));
  if (existingIds) {
    for (const candidate of existingIds) {
      const parsed = parseAutoIdNumber(config, candidate);
      if (parsed !== null && parsed >= watermark) {
        watermark = parsed + 1;
      }
    }
  }
  return {
    id: formatAutoId(config, watermark),
    nextState: { nextNumber: watermark + 1 },
    number: watermark,
  };
}

/** Runs backfill auto ids from `config`, `rows`, `field`, `state` within the edge-safe engine. */
export function backfillAutoIds(
  config: AutoIdColumnConfig,
  rows: readonly DataSourceRow[],
  field: string,
  state?: AutoIdSequenceState | null
): Readonly<{
  allocatedCount: number;
  nextState: AutoIdSequenceState;
  rows: readonly DataSourceRow[];
}> {
  const existingIds = rows.map((row) => row.cells[field]);
  const startAt = Math.max(1, Math.floor(config.startAt ?? 1));
  let nextNumber = Math.max(startAt, Math.floor(state?.nextNumber ?? startAt));
  const seen = new Set<number>();
  for (const raw of existingIds) {
    const parsed = parseAutoIdNumber(config, raw);
    if (parsed !== null) {
      seen.add(parsed);
      if (parsed >= nextNumber) {
        nextNumber = parsed + 1;
      }
    }
  }

  let allocatedCount = 0;
  const usedStrings = new Set<string>();
  const nextRows = rows.map((row) => {
    const current = row.cells[field];
    const parsed = parseAutoIdNumber(config, current);
    if (
      parsed !== null &&
      typeof current === 'string' &&
      !usedStrings.has(current.trim())
    ) {
      usedStrings.add(current.trim());
      return row;
    }
    while (seen.has(nextNumber)) {
      nextNumber += 1;
    }
    const id = formatAutoId(config, nextNumber);
    seen.add(nextNumber);
    usedStrings.add(id);
    nextNumber += 1;
    allocatedCount += 1;
    return {
      ...row,
      cells: {
        ...row.cells,
        [field]: id,
      },
    };
  });

  return {
    allocatedCount,
    nextState: { nextNumber },
    rows: nextRows,
  };
}
