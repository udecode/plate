import { isPlainRecord } from '../internal/engine-kit';
import { compileTemplate } from './compile';
import {
  formatScalarForText,
  type TemplateMergeRow,
  type TemplateMergeOptions,
  type TemplateBatchMergeResult,
  resolveLimits,
  type TemplateCompileProblem,
  type TemplateMergePacketResult,
  createSafeScope,
  cloneJsonValue,
  DEFAULT_TEMPLATE_NODE_TYPES,
  fitsTemplateFieldValue,
} from './fields';
import {
  BLOCKED_TEMPLATE_KEYS,
  readScopePath,
  DEFAULT_TEMPLATE_LIMITS,
  type TemplateDocumentInput,
} from './template-core';

const NUMERIC_LITERAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

function hasDangerousCsvFormulaLead(text: string): boolean {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      return true;
    }
    if (code <= 0x20 || code === 0x00_a0 || code === 0xfe_ff) {
      idx += 1;
      continue;
    }
    const ch = text[idx];
    return (
      ch === '=' ||
      ch === '+' ||
      ch === '-' ||
      ch === '@' ||
      ch === '|' ||
      ch === '\uFF1D' ||
      ch === '\uFF0B' ||
      ch === '\uFF0D' ||
      ch === '\uFF20' ||
      ch === '\uFF5C'
    );
  }
  return false;
}

function quoteCsvField(field: string): string {
  if (
    field.includes(',') ||
    field.includes('"') ||
    field.includes('\n') ||
    field.includes('\r')
  ) {
    return `"${field.replaceAll('"', '""')}"`;
  }
  return field;
}

/**
 * Neutralize OWASP CWE-1236 spreadsheet formula prefixes while keeping pure
 * finite numeric values unquoted.
 */
export function sanitizeTemplateCsvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';

  const raw = typeof value === 'string' ? value : formatScalarForText(value);
  const safe =
    !NUMERIC_LITERAL_RE.test(raw.trim()) && hasDangerousCsvFormulaLead(raw)
      ? `'${raw}`
      : raw;

  return quoteCsvField(safe);
}

/** Export OWASP CWE-1236 sanitized RFC 4180 CSV summary for a batch merge. */
export function exportMergeSummaryCsv(
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  columns: readonly string[]
): string {
  const headerLine = columns
    .map((column) => sanitizeTemplateCsvCell(column))
    .join(',');
  const dataLines = rows.map((row) =>
    columns
      .map((column) =>
        Object.hasOwn(row, column) ? sanitizeTemplateCsvCell(row[column]) : ''
      )
      .join(',')
  );
  return [headerLine, ...dataLines].join('\n');
}

/**
 * Compile N isolated personalized packets from one frozen template.
 * Each row runs in a fresh `Object.create(null)` scope with strict unique
 * `recipientId` enforcement and OWASP-safe summary CSV generation.
 */
export function runBatchMailMerge(
  template: TemplateDocumentInput,
  rows: readonly TemplateMergeRow[],
  options?: TemplateMergeOptions
): TemplateBatchMergeResult {
  const limits = resolveLimits(options?.limits);
  const batchProblems: TemplateCompileProblem[] = [];

  if (rows.length > limits.maxRows) {
    batchProblems.push({
      code: 'limit-exceeded',
      detail: `Batch mail-merge row count (${rows.length}) exceeded ${limits.maxRows}.`,
    });
    return {
      ok: false,
      packets: [],
      problems: batchProblems,
      summaryCsv: '',
    };
  }

  const seenRecipients = new Set<string>();
  const packets: TemplateMergePacketResult[] = [];
  const summaryRows: Array<Record<string, unknown>> = [];
  const summaryCols =
    options?.summaryColumns && options.summaryColumns.length > 0
      ? [
          'recipientId',
          'status',
          ...options.summaryColumns.filter(
            (c) => c !== 'recipientId' && c !== 'status'
          ),
        ]
      : ['recipientId', 'status', 'expandedRows', 'prunedBranches'];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const recipientId =
      typeof row?.recipientId === 'string' ? row.recipientId.trim() : '';

    if (!recipientId) {
      const problem: TemplateCompileProblem = {
        code: 'invalid-rule',
        detail: `Row ${i} is missing a non-empty recipientId.`,
        path: ['rows', i],
      };
      batchProblems.push(problem);
      packets.push({ ok: false, problems: [problem], recipientId: '' });
      continue;
    }

    if (seenRecipients.has(recipientId)) {
      const problem: TemplateCompileProblem = {
        code: 'duplicate-node-id',
        detail: `Duplicate recipientId "${recipientId}" in batch mail-merge.`,
        path: ['rows', i],
      };
      batchProblems.push(problem);
      packets.push({ ok: false, problems: [problem], recipientId });
      continue;
    }
    seenRecipients.add(recipientId);

    const isolatedData = createSafeScope(
      cloneJsonValue(row.data) as Readonly<Record<string, unknown>>
    );

    const compiled = compileTemplate(template, {
      data: isolatedData,
      flattenPrefilled: options?.flattenPrefilled,
      limits: options?.limits,
      missingPolicy: options?.missingPolicy,
      prefillRole: options?.prefillRole,
      types: options?.types,
    });

    if (compiled.ok) {
      packets.push({
        document: compiled.document,
        ok: true,
        prefillSubmission: compiled.prefillSubmission,
        recipientId,
        stats: compiled.stats,
      });
      const summaryRow: Record<string, unknown> = {
        expandedRows: compiled.stats.expandedRows,
        prunedBranches: compiled.stats.prunedBranches,
        recipientId,
        status: 'ok',
      };
      const reservedSummaryCols = new Set([
        'expandedRows',
        'prunedBranches',
        'recipientId',
        'status',
      ]);
      for (const col of options?.summaryColumns ?? []) {
        if (reservedSummaryCols.has(col)) continue;
        const resolved = readScopePath(isolatedData, col);
        summaryRow[col] = resolved.found ? resolved.value : '';
      }
      summaryRows.push(summaryRow);
    } else {
      packets.push({
        ok: false,
        problems: compiled.problems,
        recipientId,
      });
      summaryRows.push({
        expandedRows: 0,
        prunedBranches: 0,
        recipientId,
        status: `error:${compiled.problems[0].code}`,
      });
    }
  }

  const allOk =
    batchProblems.length === 0 && packets.every((packet) => packet.ok);

  return {
    ok: allOk,
    packets,
    problems: batchProblems,
    summaryCsv: exportMergeSummaryCsv(summaryRows, summaryCols),
  };
}

/**
 * Extract the canonical boilerplate skeleton of a document across `children`,
 * `roots`, and `records` by stripping ONLY valid `value` properties on `field`
 * nodes whose `role` belongs to `writableRoles`. Malformed field values and all
 * prose, `locked`, `templateRule`, `condition`, and non-writable fields stay
 * intact so `SchemaFillFirewall` catches any 1-byte boilerplate or schema tamper.
 */
export function extractBoilerplateSkeleton(
  document: TemplateDocumentInput,
  writableRoles: readonly string[],
  options?: Readonly<{ fieldType?: string }>
): TemplateDocumentInput {
  const fieldType = options?.fieldType ?? DEFAULT_TEMPLATE_NODE_TYPES.field;
  const writableSet = new Set(writableRoles);

  const maxDepth = DEFAULT_TEMPLATE_LIMITS.maxDepth * 2;
  const stripNode = (node: unknown, depth = 0): unknown => {
    if (node === null || typeof node !== 'object') return node;
    if (depth > maxDepth) return node;
    if (Array.isArray(node)) {
      return node.map((entry) => stripNode(entry, depth + 1));
    }

    const record = node as Record<string, unknown>;
    const isWritableField =
      record.type === fieldType &&
      typeof record.fieldId === 'string' &&
      typeof record.role === 'string' &&
      writableSet.has(record.role) &&
      (record.value === undefined ||
        fitsTemplateFieldValue(record, record.value));

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      if (BLOCKED_TEMPLATE_KEYS.has(key)) continue;
      if (isWritableField && key === 'value') continue;
      out[key] = stripNode(record[key], depth + 1);
    }
    return out;
  };

  const docRoots = document.roots;
  const outRoots = isPlainRecord(docRoots)
    ? Object.fromEntries(
        Object.entries(docRoots)
          .filter(([key]) => !BLOCKED_TEMPLATE_KEYS.has(key))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, value]) => [key, stripNode(value) as readonly unknown[]])
      )
    : undefined;

  return {
    children: Array.isArray(document.children)
      ? (stripNode(document.children) as readonly unknown[])
      : [],
    ...(document.meta !== undefined
      ? {
          meta: cloneJsonValue(document.meta) as Readonly<
            Record<string, unknown>
          >,
        }
      : {}),
    ...(document.records !== undefined
      ? {
          records: cloneJsonValue(document.records) as Readonly<
            Record<string, unknown>
          >,
        }
      : {}),
    ...(outRoots !== undefined ? { roots: outRoots } : {}),
  };
}
