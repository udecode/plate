import { isRecord } from '../../../../internal/engine-kit';
import {
  extractNodeText,
  isValidLedgerTableNode,
  slugifyColumnHeader,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
} from './grid';
import {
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
  authoredMode?: 'accepted' | 'all' | 'original';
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
  if (!isRecord(value) || !Array.isArray(value.sheets)) return false;
  if (value.sheets.length === 0 || value.sheets.length > MAX_WORKBOOK_SHEETS) {
    return false;
  }
  const seenIdsLower = new Set<string>();
  const seenKeysLower = new Map<string, string>();
  for (const sheet of value.sheets) {
    if (!isRecord(sheet)) return false;
    if (!isValidRelationalIdentifier(sheet.id)) return false;
    if (
      typeof sheet.name !== 'string' ||
      !sheet.name.trim() ||
      isBlockedPropertyKey(sheet.name.trim())
    ) {
      return false;
    }
    const idLower = sheet.id.toLowerCase();
    const nameLower = sheet.name.trim().toLowerCase();
    if (
      seenIdsLower.has(idLower) ||
      (seenKeysLower.has(idLower) && seenKeysLower.get(idLower) !== sheet.id) ||
      (seenKeysLower.has(nameLower) &&
        seenKeysLower.get(nameLower) !== sheet.id)
    ) {
      return false;
    }
    seenIdsLower.add(idLower);
    seenKeysLower.set(idLower, sheet.id);
    seenKeysLower.set(nameLower, sheet.id);
    if (sheet.headerRow !== undefined && typeof sheet.headerRow !== 'boolean') {
      return false;
    }
    if (sheet.aliases !== undefined) {
      if (
        !Array.isArray(sheet.aliases) ||
        !sheet.aliases.every(
          (a) =>
            typeof a === 'string' &&
            a.trim().length > 0 &&
            !isBlockedPropertyKey(a.trim())
        )
      ) {
        return false;
      }
      for (const alias of sheet.aliases) {
        const aliasLower = alias.trim().toLowerCase();
        if (
          seenKeysLower.has(aliasLower) &&
          seenKeysLower.get(aliasLower) !== sheet.id
        ) {
          return false;
        }
        seenKeysLower.set(aliasLower, sheet.id);
      }
    }
    if (!isValidLedgerTableNode(sheet.table)) return false;
  }
  if (value.namedRanges !== undefined) {
    if (!isRecord(value.namedRanges)) return false;
    for (const [k, v] of Object.entries(value.namedRanges)) {
      if (
        !isValidRelationalColumnId(k) ||
        !isRecord(v) ||
        typeof v.sheet !== 'string' ||
        !v.sheet.trim() ||
        isBlockedPropertyKey(v.sheet.trim()) ||
        typeof v.ref !== 'string' ||
        !v.ref.trim() ||
        isBlockedPropertyKey(v.ref.trim())
      ) {
        return false;
      }
    }
  }
  return true;
}

const HEADING_BLOCK_TYPES = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
]);

/**
 * Extracts all top-level Plate `table` nodes in document order into a
 * multi-sheet `WorkbookInput` without storing undeclared properties on
 * `BaseTablePlugin` nodes. Derives unique case-insensitive underscore-slug
 * sheet names from each table's preceding heading (fallback `SheetN`) while
 * registering raw heading text as an alias for quoted `'Rate Card'!A1` refs.
 */
export function extractDocumentWorkbook(
  nodes: readonly unknown[],
  options?: Readonly<{ authoredMode?: 'accepted' | 'all' | 'original' }>
): DocumentWorkbookExtraction {
  const authoredMode = options?.authoredMode ?? 'accepted';
  const sheets: WorkbookSheetInput[] = [];
  const sheetIdByTableNode = new WeakMap<object, string>();
  const sheetNameById: Record<string, string> = Object.create(null);
  const usedNamesLower = new Set<string>();
  let pendingHeading: string | null = null;

  for (const rawNode of nodes) {
    if (!isRecord(rawNode)) continue;
    const node = rawNode as LedgerTableNodeLike;
    if (typeof node.type === 'string' && HEADING_BLOCK_TYPES.has(node.type)) {
      const text = extractNodeText(node, authoredMode).trim();
      pendingHeading = text || null;
      continue;
    }
    if (node.type === 'table') {
      const ordinal = sheets.length + 1;
      const fallbackName = `Sheet${ordinal}`;
      const rawHeading = pendingHeading;
      pendingHeading = null;
      const baseName = rawHeading
        ? slugifyColumnHeader(rawHeading, ordinal - 1)
        : fallbackName;
      let name = baseName;
      let suffix = 2;
      while (usedNamesLower.has(name.toLowerCase())) {
        name = `${baseName}_${suffix}`;
        suffix += 1;
      }
      usedNamesLower.add(name.toLowerCase());
      const id = name;
      const aliases: string[] = [];
      if (
        rawHeading &&
        !isBlockedPropertyKey(rawHeading) &&
        rawHeading.toLowerCase() !== name.toLowerCase()
      ) {
        aliases.push(rawHeading);
      }
      if (fallbackName.toLowerCase() !== name.toLowerCase()) {
        aliases.push(fallbackName);
      }
      sheets.push({
        ...(aliases.length > 0 ? { aliases } : {}),
        id,
        name,
        table: node,
      });
      sheetIdByTableNode.set(node, id);
      sheetNameById[id] = name;
    }
  }

  return { sheetIdByTableNode, sheetNameById, sheets };
}
