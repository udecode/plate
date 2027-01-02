import type {
  AutoIdAllocationResult,
  AutoIdColumnConfig,
  AutoIdSequenceState,
  DataSourceRow,
} from './sources';

const headOf = ({ prefix, separator = '-' }: AutoIdColumnConfig): string =>
  prefix.trim() && `${prefix.trim()}${separator}`;

/** Formats auto id from `config`, `num` into canonical display or wire text in the edge-safe engine. */
export function formatAutoId(config: AutoIdColumnConfig, num: number): string {
  if (!Number.isSafeInteger(num) || num < 1) {
    throw new RangeError('Auto-ID sequence number must be a positive integer.');
  }
  const digits = Math.max(1, Math.min(12, Math.floor(config.padLength ?? 3)));
  return headOf(config) + String(num).padStart(digits, '0');
}

/** Parses and validates auto id number from `config`, `raw` for the edge-safe engine. */
export function parseAutoIdNumber(
  config: AutoIdColumnConfig,
  raw: unknown
): number | null {
  const head = headOf(config);
  const text = typeof raw === 'string' ? raw.trim() : '';
  const digits = text.startsWith(head) ? text.slice(head.length) : '';
  const number = /^\d+$/.test(digits) ? Number(digits) : 0;
  return Number.isSafeInteger(number) && number >= 1 ? number : null;
}

/** The first number that nothing used yet. The state remembers the ids of deleted rows too. */
const nextFree = (
  config: AutoIdColumnConfig,
  state: AutoIdSequenceState | null | undefined,
  existing: readonly unknown[]
): number => {
  const startAt = Math.max(1, Math.floor(config.startAt ?? 1));
  return existing.reduce<number>(
    (next, raw) => Math.max(next, (parseAutoIdNumber(config, raw) ?? 0) + 1),
    Math.max(startAt, Math.floor(state?.nextNumber ?? startAt))
  );
};

/** Runs allocate auto id from `config`, `state`, `existingIds` within the edge-safe engine. */
export function allocateAutoId(
  config: AutoIdColumnConfig,
  state?: AutoIdSequenceState | null,
  existingIds: readonly unknown[] = []
): AutoIdAllocationResult {
  const number = nextFree(config, state, existingIds);
  return {
    id: formatAutoId(config, number),
    nextState: { nextNumber: number + 1 },
    number,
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
  const existing = rows.map(({ cells }) => cells[field]);
  const first = nextFree(config, state, existing);
  let nextNumber = first;
  const used = new Set<string>();
  const filled = rows.map((row) => {
    const current = row.cells[field];
    const text = typeof current === 'string' ? current.trim() : '';
    if (parseAutoIdNumber(config, text) !== null && !used.has(text)) {
      used.add(text);
      return row;
    }
    const id = formatAutoId(config, nextNumber);
    nextNumber += 1;
    return { ...row, cells: { ...row.cells, [field]: id } };
  });
  return {
    allocatedCount: nextNumber - first,
    nextState: { nextNumber },
    rows: filled,
  };
}
