import type { Descendant, ElementNode } from '../core';
import {
  normalizeColumnGroupLayout,
  normalizeStandaloneColumnWidth,
  normalizeTableCellBorders,
  normalizeTableColumnWidths,
} from './migratePlateV54AstLayout.internal';
import type { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import type {
  NodeContext,
  PropertyOwnership,
} from './migratePlateV54Ownership.internal';
import { isNonEmptyString, withoutKeys } from './migratePlateV54Stage.internal';
import { parseLegacyDateValue } from './migration-builtins.internal';

const TEXT_ALIGNMENTS = new Set([
  'center',
  'end',
  'justify',
  'left',
  'right',
  'start',
]);

const CSS_LINE_HEIGHT =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e([+-]?\d+))?(%|em)?$/i;

const migrateLineHeight = (value: unknown) => {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value !== 'string') return undefined;

  const match = CSS_LINE_HEIGHT.exec(value.trim());

  if (!match) return undefined;

  const [, digits, exponent = '0', unit] = match;
  const lineHeight = Number(
    `${digits}e${Number(exponent) - (unit === '%' ? 2 : 0)}`
  );

  return Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : undefined;
};

const safeInteger = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;

  const integer = Math.trunc(value);

  return Number.isSafeInteger(integer) ? integer : undefined;
};

const clampNumericProp = (
  element: ElementNode,
  key: string,
  mode:
    | 'positive-finite'
    | 'positive-safe-int'
    | 'positive-trunc-int'
    | 'trunc-int'
): ElementNode => {
  if (!Object.hasOwn(element, key)) return element;

  const raw = Reflect.get(element, key);

  if (mode === 'positive-finite') {
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? element
      : withoutKeys(element, [key]);
  }
  if (mode === 'positive-safe-int') {
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0
      ? element
      : withoutKeys(element, [key]);
  }

  const value = safeInteger(raw);

  if (value === undefined || (mode === 'positive-trunc-int' && value <= 0)) {
    return withoutKeys(element, [key]);
  }

  return value === raw ? element : { ...element, [key]: value };
};

export const createAstElementNormalizer = ({
  allocateUnresolvedFootnoteRef,
  builtIns,
  ownership,
}: Readonly<{
  allocateUnresolvedFootnoteRef: (location: string) => string;
  builtIns: ReturnType<typeof resolveV54BuiltIns>;
  ownership: PropertyOwnership;
}>) => {
  const { declared, elementType, equationTypes, mediaTypes } = builtIns;
  const { declares, ownsProperty } = ownership;
  const dateType = elementType('date');
  const mentionType = elementType('mention');
  const footnoteDefinitionType = elementType('footnoteDefinition');
  const footnoteReferenceType = elementType('footnote');
  const columnGroupType = elementType('columnGroup');
  const columnType = elementType('column');
  const fileType = elementType('file');
  const imageType = elementType('image');
  const tableType = elementType('table');
  const tableRowType = elementType('tableRow');
  const tableCellType = elementType('tableCell');

  return (
    input: ElementNode,
    location: string,
    context: NodeContext
  ): Descendant => {
    let element: ElementNode = input;
    const without = (...keys: string[]) => {
      element = withoutKeys(element, keys);
    };
    const setMigratedProperty = (
      key: string,
      value: unknown,
      source: string
    ) => {
      if (Object.hasOwn(element, key)) {
        if (!Object.is(Reflect.get(element, key), value)) {
          throw new Error(
            `Plate v54 migration collision at ${location}: ${source} conflicts with property "${key}".`
          );
        }

        return;
      }

      element = { ...element, [key]: value };
    };

    if (dateType && element.type === dateType) {
      const dateProperty = Reflect.get(element, 'date');
      const rawDateProperty = Reflect.get(element, 'rawDate');
      const rawDate = isNonEmptyString(rawDateProperty)
        ? rawDateProperty
        : undefined;
      const date = isNonEmptyString(dateProperty) ? dateProperty : undefined;

      if (rawDate !== undefined && date !== undefined && rawDate !== date) {
        throw new Error(
          `Plate v54 migration collision at ${location}: properties "rawDate" and "date" conflict.`
        );
      }

      const legacyValue =
        rawDate ??
        (date === undefined ? undefined : (parseLegacyDateValue(date) ?? date));
      const existingValue = Reflect.get(element, 'value');
      const value =
        legacyValue ??
        (isNonEmptyString(existingValue) ? existingValue : undefined);

      if (!value) return { text: '' };

      if (
        Object.hasOwn(element, 'value') &&
        (!isNonEmptyString(existingValue) || existingValue === date)
      ) {
        without('value');
      }

      if (legacyValue !== undefined) {
        setMigratedProperty('value', legacyValue, '`date` / `rawDate`');
      }
      without('date', 'rawDate');
    }

    if (mentionType && element.type === mentionType) {
      const rawLegacyKey = Reflect.get(element, 'key');
      const hasLegacyKey = Object.hasOwn(element, 'key');
      const legacyKey = isNonEmptyString(rawLegacyKey)
        ? rawLegacyKey
        : typeof rawLegacyKey === 'number' && Number.isFinite(rawLegacyKey)
          ? String(rawLegacyKey)
          : undefined;
      const rawLegacyValue = Reflect.get(element, 'value');
      const rawExistingLabel = Reflect.get(element, 'label');
      const rawExistingRef = Reflect.get(element, 'ref');
      const legacyValue = isNonEmptyString(rawLegacyValue)
        ? rawLegacyValue
        : undefined;
      const existingLabel = isNonEmptyString(rawExistingLabel)
        ? rawExistingLabel
        : undefined;
      const existingRef = isNonEmptyString(rawExistingRef)
        ? rawExistingRef
        : undefined;

      if (
        hasLegacyKey &&
        legacyKey === undefined &&
        existingRef === undefined
      ) {
        return { text: `@${existingLabel ?? legacyValue ?? ''}` };
      }

      const legacyRef =
        existingRef !== undefined && legacyKey === undefined
          ? undefined
          : (legacyKey ?? legacyValue);
      const ref = legacyRef ?? existingRef;

      if (!ref) return { text: `@${existingLabel ?? legacyValue ?? ''}` };

      if (Object.hasOwn(element, 'ref') && existingRef === undefined) {
        without('ref');
      }
      if (legacyRef !== undefined) {
        setMigratedProperty('ref', legacyRef, '`key` / `value`');
      }

      const legacyLabel =
        (legacyKey !== undefined || existingRef !== undefined) &&
        legacyValue !== undefined &&
        legacyValue !== ref
          ? legacyValue
          : undefined;

      if (Object.hasOwn(element, 'label') && existingLabel === undefined) {
        without('label');
      }
      if (legacyLabel !== undefined) {
        setMigratedProperty('label', legacyLabel, '`value`');
      }
      without('key', 'value');
    }

    if (
      (footnoteDefinitionType && element.type === footnoteDefinitionType) ||
      (footnoteReferenceType && element.type === footnoteReferenceType)
    ) {
      const rawIdentifier = Reflect.get(element, 'identifier');
      const rawRef = Reflect.get(element, 'ref');
      const legacyRef = isNonEmptyString(rawIdentifier)
        ? rawIdentifier
        : undefined;
      const existingRef = isNonEmptyString(rawRef) ? rawRef : undefined;
      const ref =
        legacyRef ?? existingRef ?? allocateUnresolvedFootnoteRef(location);

      if (Object.hasOwn(element, 'ref') && existingRef === undefined) {
        without('ref');
      }
      if (legacyRef !== undefined) {
        setMigratedProperty('ref', legacyRef, '`identifier`');
      } else if (existingRef === undefined) {
        setMigratedProperty('ref', ref, 'missing footnote association');
      }
      without('identifier');
    }

    if (columnGroupType && element.type === columnGroupType) {
      element = normalizeColumnGroupLayout(element, columnType, location);
    }

    if (
      columnType &&
      element.type === columnType &&
      !(columnGroupType && context.ancestors[0] === columnGroupType)
    ) {
      element = normalizeStandaloneColumnWidth(element);
    }

    if (
      mediaTypes.has(element.type) &&
      element.type !== fileType &&
      Object.hasOwn(element, 'name') &&
      !ownsProperty(element.type, 'name', context)
    ) {
      without('name');
    }

    if (equationTypes.has(element.type)) {
      const rawTex = Reflect.get(element, 'texExpression');
      const rawLatex = Reflect.get(element, 'latex');
      const legacyLatex = isNonEmptyString(rawTex) ? rawTex : undefined;
      const existingLatexValid =
        typeof rawLatex === 'string' &&
        (legacyLatex === undefined || isNonEmptyString(rawLatex));

      if (!existingLatexValid && Object.hasOwn(element, 'latex')) {
        without('latex');
      }
      if (legacyLatex !== undefined) {
        setMigratedProperty('latex', legacyLatex, '`texExpression`');
      } else if (!existingLatexValid) {
        setMigratedProperty('latex', '', 'missing equation source');
      }
      without('texExpression');
    }

    for (const key of ['listRestart', 'listStart'] as const) {
      if (declares(declared.list, element.type, key, context)) {
        element = clampNumericProp(element, key, 'trunc-int');
      }
    }

    if (declares(declared.indent, element.type, 'indent', context)) {
      element = clampNumericProp(element, 'indent', 'positive-trunc-int');
    }

    if (
      Object.hasOwn(element, 'textIndent') &&
      !ownsProperty(element.type, 'textIndent', context)
    ) {
      without('textIndent');
    }

    if (
      declares(declared.textAlign, element.type, 'textAlign', context) &&
      Object.hasOwn(element, 'textAlign') &&
      !TEXT_ALIGNMENTS.has(String(Reflect.get(element, 'textAlign')))
    ) {
      without('textAlign');
    }

    if (
      declares(declared.lineHeight, element.type, 'lineHeight', context) &&
      Object.hasOwn(element, 'lineHeight')
    ) {
      const rawLineHeight = Reflect.get(element, 'lineHeight');
      const lineHeight = migrateLineHeight(rawLineHeight);

      if (lineHeight === undefined) {
        without('lineHeight');
      } else if (lineHeight !== rawLineHeight) {
        element = { ...element, lineHeight };
      }
    }

    if (imageType && element.type === imageType) {
      for (const key of ['naturalHeight', 'naturalWidth'] as const) {
        element = clampNumericProp(element, key, 'positive-trunc-int');
      }
    }

    if (tableCellType && element.type === tableCellType) {
      for (const key of ['colSpan', 'rowSpan'] as const) {
        element = clampNumericProp(element, key, 'positive-safe-int');
      }
      element = normalizeTableCellBorders(element);
    }

    if (tableRowType && element.type === tableRowType) {
      element = clampNumericProp(element, 'height', 'positive-finite');
    }

    if (tableType && element.type === tableType) {
      element = normalizeTableColumnWidths(element);
    }

    return element;
  };
};
