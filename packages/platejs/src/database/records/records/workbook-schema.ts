import { isRecord } from '../../../internal/engine-kit';
import { isFlag, listOf, mapOf, optional, shapeOf } from './checks';
import {
  isValidLedgerTableNode,
  nodeText,
  slugifyColumnHeader,
  type AuthoredMode,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
} from './grid';
import {
  claimNames,
  isLabel,
  isValidRelationalColumnId,
  isValidRelationalIdentifier,
} from './relations';
import { isBlockedPropertyKey, type FormulaLimits } from './scalars';

/** Structured payload carrying `ref`, `sheet` for the records formula and workbook engine. */
export type WorkbookNamedRange = Readonly<{
  ref: string;
  sheet: string;
}>;

/** Structured payload carrying `aliases`, `headerRow`, `id`, `name`, `table` for the records formula and workbook engine. */
export type WorkbookSheetInput = Readonly<{
  aliases?: readonly string[];
  headerRow?: boolean;
  id: string;
  name: string;
  table: LedgerTableNodeLike;
}>;

/** Structured payload carrying `namedRanges`, `sheets` for the records formula and workbook engine. */
export type WorkbookInput = Readonly<{
  namedRanges?: Readonly<Record<string, WorkbookNamedRange>>;
  sheets: readonly WorkbookSheetInput[];
}>;

/** Structured payload carrying `authoredMode`, `limits`, `maxCells`, `maxEvalDepth`, `maxSheets`, and more for the records formula and workbook engine. */
export type WorkbookEvaluateOptions = Readonly<{
  authoredMode?: AuthoredMode;
  limits?: FormulaLimits;
  maxCells?: number;
  maxEvalDepth?: number;
  maxSheets?: number;
  maxSteps?: number;
}>;

/** Structured payload carrying `budgetExceeded`, `cycles`, `namedRanges`, `sheets`, `workCount` for the records formula and workbook engine. */
export type WorkbookEvaluation = Readonly<{
  budgetExceeded?: boolean;
  cycles: readonly string[];
  namedRanges: Readonly<Record<string, WorkbookNamedRange>>;
  sheets: Readonly<Record<string, LedgerEvaluation>>;
  workCount: number;
}>;

/** Structured payload carrying `sheetIdByTableNode`, `sheetNameById`, `sheets` for the records formula and workbook engine. */
export type DocumentWorkbookExtraction = Readonly<{
  sheetIdByTableNode: WeakMap<object, string>;
  sheetNameById: Readonly<Record<string, string>>;
  sheets: readonly WorkbookSheetInput[];
}>;

export const MAX_WORKBOOK_SHEETS = 32;

export const MAX_WORKBOOK_CELLS = 20_000;

/** Returns whether the given input satisfies the valid workbook input check in the records formula and workbook engine. */
export function isValidWorkbookInput(value: unknown): value is WorkbookInput {
  const isSheet = shapeOf({
    aliases: optional(listOf(isLabel)),
    headerRow: optional(isFlag),
    id: isValidRelationalIdentifier,
    name: isLabel,
    table: isValidLedgerTableNode,
  });
  const isRange = shapeOf({ ref: isLabel, sheet: isLabel });
  const isWorkbook = shapeOf({
    namedRanges: optional(mapOf(isValidRelationalColumnId, isRange)),
    sheets: listOf(isSheet, MAX_WORKBOOK_SHEETS, 1),
  });
  if (!isWorkbook(value)) return false;
  const owners = new Map<string, string>();
  return (value as WorkbookInput).sheets.every(({ aliases, id, name }) =>
    claimNames(owners, id, [name, ...(aliases ?? [])])
  );
}

const HEADING = /^(?:h[1-6]|heading)$/;

/**
 * Extracts all top-level Plate `table` nodes in document order into a
 * multi-sheet `WorkbookInput` without storing undeclared properties on
 * `BaseTablePlugin` nodes. Derives unique case-insensitive underscore-slug
 * sheet names from each table's preceding heading (fallback `SheetN`) while
 * registering raw heading text as an alias for quoted `'Rate Card'!A1` refs.
 */
export function extractDocumentWorkbook(
  nodes: readonly unknown[],
  options?: Readonly<{ authoredMode?: AuthoredMode }>
): DocumentWorkbookExtraction {
  const sheets: WorkbookSheetInput[] = [];
  const sheetIdByTableNode = new WeakMap<object, string>();
  const sheetNameById: Record<string, string> = Object.create(null);
  const used = new Set<string>();
  let heading = '';
  for (const raw of nodes) {
    if (!isRecord(raw)) continue;
    const node = raw as LedgerTableNodeLike;
    if (typeof node.type === 'string' && HEADING.test(node.type)) {
      const mode = options?.authoredMode ?? 'accepted';
      heading = (nodeText(node, mode) ?? '').trim();
    }
    if (node.type !== 'table') continue;
    const preset = `Sheet${sheets.length + 1}`;
    const base = heading ? slugifyColumnHeader(heading, sheets.length) : preset;
    let id = base;
    for (let next = 2; used.has(id.toLowerCase()); next += 1) {
      id = `${base}_${next}`;
    }
    used.add(id.toLowerCase());
    const aliases = [heading, preset].filter(
      (name) =>
        name &&
        !isBlockedPropertyKey(name) &&
        name.toLowerCase() !== id.toLowerCase()
    );
    heading = '';
    sheets.push({
      ...(aliases.length > 0 ? { aliases } : {}),
      id,
      name: id,
      table: node,
    });
    sheetIdByTableNode.set(node, id);
    sheetNameById[id] = id;
  }
  return { sheetIdByTableNode, sheetNameById, sheets };
}
