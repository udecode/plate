import {
  MAIN_ROOT_KEY,
  isElementNode,
  isTextNode,
  pathEquals,
  type Descendant,
  type ElementNode,
  type Path,
  type Point,
} from '../core';
import type { Value } from './envelope.internal';
import { parseLegacyDateValue } from './schema-builtins.internal';
import {
  propertyOwnership,
  mapStage,
  forEachDocumentRoot,
  hasText,
  isRecord,
  mapDocumentRoots,
  pathKey,
  mappedPath,
  builtinsFor,
  type NodeContext,
  type StageResult,
  type PointEdge,
  type PropertyOwnership,
  type ReplacementPoint,
  type StageInput,
  withoutKeys,
} from './v54-context.internal';

const BORDER_DIRECTIONS = new Set(['bottom', 'left', 'right', 'top']);
const LEGACY_COLUMN_WIDTH_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))%?$/;

const parseLegacyColumnWidth = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value !== 'string') return undefined;

  const match = LEGACY_COLUMN_WIDTH_RE.exec(value.trim());

  if (!match) return undefined;

  const parsed = Number(match[1]);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const normalizeColumnGroupLayout = (
  element: ElementNode,
  columnType: string | undefined,
  location: string
): ElementNode => {
  let next = element;
  const layout = Reflect.get(next, 'layout');

  if (columnType) {
    const columnCount = next.children.filter(
      (child) => isElementNode(child) && child.type === columnType
    ).length;
    const hasLegacyScale =
      Array.isArray(layout) ||
      next.children.some(
        (child) =>
          isElementNode(child) &&
          child.type === columnType &&
          typeof child.width === 'string'
      );
    const fallbackWidth = hasLegacyScale ? 100 / Math.max(columnCount, 1) : 1;
    const resolvedWidths = next.children.map((child, index) => {
      if (!isElementNode(child) || child.type !== columnType) return undefined;

      const rawLayout: unknown = Array.isArray(layout)
        ? layout[index]
        : undefined;
      const layoutWidth =
        typeof rawLayout === 'number' &&
        Number.isFinite(rawLayout) &&
        rawLayout > 0
          ? rawLayout
          : undefined;
      const childWidth = parseLegacyColumnWidth(child.width);

      if (
        childWidth !== undefined &&
        layoutWidth !== undefined &&
        Math.abs(childWidth - layoutWidth) > 1e-6
      ) {
        throw new Error(
          `Plate v54 migration collision at ${location}.children.${index}: layout width "${layoutWidth}%" conflicts with property "width" value "${String(child.width)}".`
        );
      }

      return childWidth ?? layoutWidth ?? fallbackWidth;
    });

    const numericWidths = resolvedWidths.filter(
      (value): value is number => value !== undefined
    );
    const allEqual =
      numericWidths.length > 0 &&
      numericWidths.every((value) => Math.abs(value - numericWidths[0]) < 1e-6);

    const nextChildren = next.children.map((child, index) => {
      if (!isElementNode(child) || child.type !== columnType) return child;

      const resolved = resolvedWidths[index] ?? 1;
      const targetWidth =
        allEqual || Math.abs(resolved - 1) < 1e-9 ? undefined : resolved;

      if (targetWidth === undefined) return withoutKeys(child, ['width']);

      return child.width === targetWidth
        ? child
        : { ...child, width: targetWidth };
    });

    if (nextChildren.some((child, index) => child !== next.children[index])) {
      next = { ...next, children: nextChildren };
    }
  }

  return withoutKeys(next, ['layout']);
};

const normalizeStandaloneColumnWidth = (element: ElementNode): ElementNode => {
  if (!Object.hasOwn(element, 'width')) return element;

  const rawWidth = Reflect.get(element, 'width');
  const parsed = parseLegacyColumnWidth(rawWidth);

  if (parsed === undefined || Math.abs(parsed - 1) < 1e-9) {
    return withoutKeys(element, ['width']);
  }

  return parsed === rawWidth ? element : { ...element, width: parsed };
};

const normalizeTableCellBorders = (element: ElementNode): ElementNode => {
  if (!Object.hasOwn(element, 'borders')) return element;

  const borders = Reflect.get(element, 'borders');

  if (!isRecord(borders)) return withoutKeys(element, ['borders']);

  let bordersChanged = false;
  const nextBorders = Object.fromEntries(
    Object.entries(borders).flatMap(([direction, border]) => {
      if (!BORDER_DIRECTIONS.has(direction) || !isRecord(border)) {
        bordersChanged = true;

        return [];
      }

      const nextBorder: Record<string, unknown> = {};

      if (typeof border.color === 'string') nextBorder.color = border.color;

      if (typeof border.style === 'string') nextBorder.style = border.style;

      if (typeof border.width === 'number' && Number.isFinite(border.width)) {
        nextBorder.width = Math.max(0, border.width);
      }

      if (
        Object.keys(border).length !== Object.keys(nextBorder).length ||
        Object.entries(nextBorder).some(
          ([key, value]) => !Object.is(border[key], value)
        )
      ) {
        bordersChanged = true;
      }

      return [[direction, nextBorder]];
    })
  );

  return bordersChanged ? { ...element, borders: nextBorders } : element;
};

const normalizeTableColumnWidths = (element: ElementNode): ElementNode => {
  const columnWidths = Reflect.get(element, 'columnWidths');

  if (Array.isArray(columnWidths)) {
    let widthsChanged = false;
    const nextColumnWidths = columnWidths.map((width) => {
      const normalized =
        typeof width === 'number' && Number.isFinite(width) && width > 0
          ? width
          : null;

      if (!Object.is(normalized, width)) widthsChanged = true;

      return normalized;
    });

    return widthsChanged
      ? { ...element, columnWidths: nextColumnWidths }
      : element;
  }

  return Object.hasOwn(element, 'columnWidths')
    ? withoutKeys(element, ['columnWidths'])
    : element;
};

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

const createAstElementNormalizer = ({
  allocateUnresolvedFootnoteRef,
  builtIns,
  ownership,
}: Readonly<{
  allocateUnresolvedFootnoteRef: (location: string) => string;
  builtIns: ReturnType<typeof builtinsFor>;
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
      const rawDate = hasText(rawDateProperty) ? rawDateProperty : undefined;
      const date = hasText(dateProperty) ? dateProperty : undefined;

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
        legacyValue ?? (hasText(existingValue) ? existingValue : undefined);

      if (!value) return { text: '' };

      if (
        Object.hasOwn(element, 'value') &&
        (!hasText(existingValue) || existingValue === date)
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
      const legacyKey = hasText(rawLegacyKey)
        ? rawLegacyKey
        : typeof rawLegacyKey === 'number' && Number.isFinite(rawLegacyKey)
          ? String(rawLegacyKey)
          : undefined;
      const rawLegacyValue = Reflect.get(element, 'value');
      const rawExistingLabel = Reflect.get(element, 'label');
      const rawExistingRef = Reflect.get(element, 'ref');
      const legacyValue = hasText(rawLegacyValue) ? rawLegacyValue : undefined;
      const existingLabel = hasText(rawExistingLabel)
        ? rawExistingLabel
        : undefined;
      const existingRef = hasText(rawExistingRef) ? rawExistingRef : undefined;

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
      const legacyRef = hasText(rawIdentifier) ? rawIdentifier : undefined;
      const existingRef = hasText(rawRef) ? rawRef : undefined;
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
      const legacyLatex = hasText(rawTex) ? rawTex : undefined;
      const existingLatexValid =
        typeof rawLatex === 'string' &&
        (legacyLatex === undefined || hasText(rawLatex));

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

type AstChildItem = Readonly<{
  from: Path;
  location: string;
  node: Descendant;
}>;

const DETAILS_STYLE_PROPERTIES = new Set([
  'checked',
  'indent',
  'listRestart',
  'listStart',
  'listStyle',
  'listType',
]);

const legacyToggleDepth = (element: ElementNode, location: string) => {
  const indent = toggleIndent(element, location);
  return element.listType === undefined || indent <= 0 ? indent : indent - 1;
};

const consumeLegacyEnclosureDepth = (
  input: Descendant,
  location: string
): Descendant => {
  if (isTextNode(input)) return input;

  const children = input.children.map((child, index) =>
    consumeLegacyEnclosureDepth(child, `${location}.children.${index}`)
  );
  const nextIndent = toggleIndent(input, location) - 1;
  const { indent: _oldIndent, ...rest } = input;

  return {
    ...rest,
    ...(nextIndent > 0 ? { indent: nextIndent } : {}),
    children,
  };
};

const splitLegacyToggleProperties = (
  input: ElementNode,
  location: string,
  context: NodeContext,
  detailsType: string,
  detailsSummaryType: string,
  ownsProperty: (type: string, key: string, ctx: NodeContext) => boolean
): Readonly<{
  detailsProperties: Record<string, unknown>;
  summaryProperties: Record<string, unknown>;
}> => {
  const detailsProperties: Record<string, unknown> = {};
  const summaryProperties: Record<string, unknown> = {};
  const summaryContext = {
    ancestors: [detailsType, ...context.ancestors],
    root: context.root,
  };

  for (const [key, value] of Object.entries(input)) {
    if (key === 'children' || key === 'type') continue;
    if (key === 'indent' && value === 0) continue;
    if (key === 'id') {
      detailsProperties.id = value;
      continue;
    }

    if (DETAILS_STYLE_PROPERTIES.has(key)) {
      if (!ownsProperty(detailsType, key, context)) {
        throw new Error(
          `Plate v54 migration cannot convert legacy Toggle at ${location}: Details does not own property "${key}".`
        );
      }
      detailsProperties[key] = value;
      continue;
    }
    if (ownsProperty(detailsSummaryType, key, summaryContext)) {
      summaryProperties[key] = value;
      continue;
    }
    if (ownsProperty(detailsType, key, context)) {
      detailsProperties[key] = value;
      continue;
    }
    if (key === 'textIndent') continue;

    throw new Error(
      `Plate v54 migration cannot convert legacy Toggle at ${location}: neither Details nor Summary owns property "${key}".`
    );
  }

  return { detailsProperties, summaryProperties };
};

const toggleIndent = ({ indent }: ElementNode, location: string) => {
  if (indent === undefined) return 0;
  if (typeof indent !== 'number' || !Number.isFinite(indent)) {
    throw new Error(
      `Plate v54 migration cannot group legacy Toggle at ${location}: indentation must be finite.`
    );
  }
  return Math.trunc(indent);
};

type AstReplacement = Readonly<{
  caret: ReplacementPoint;
  endEdge: ReplacementPoint;
  startEdge: ReplacementPoint;
}>;

export const migrateAst = ({ document, target }: StageInput): StageResult => {
  const leafTargets = new Map<string, Path>();
  const elementTargets = new Map<string, Path | null>();
  const replacements = new Map<string, AstReplacement>();
  const builtIns = builtinsFor(target);
  const ownership = propertyOwnership(target);
  const { detailsSummaryType, detailsType, elementType } = builtIns;
  const calloutType = elementType('callout');
  const paragraphType = elementType('paragraph');
  const footnoteDefinitionType = elementType('footnoteDefinition');
  const footnoteReferenceType = elementType('footnote');

  const occupiedFootnoteRefs = new Set<string>();
  const collectFootnoteRefs = (input: Descendant) => {
    if (isTextNode(input)) return;

    if (
      input.type === footnoteDefinitionType ||
      input.type === footnoteReferenceType
    ) {
      if (hasText(input.identifier)) {
        occupiedFootnoteRefs.add(input.identifier);
      }
      if (hasText(input.ref)) occupiedFootnoteRefs.add(input.ref);
    }

    input.children.forEach(collectFootnoteRefs);
  };

  forEachDocumentRoot(document, (children) => {
    children.forEach(collectFootnoteRefs);
  });

  const allocateUnresolvedFootnoteRef = (location: string) => {
    const base = `unresolved:${location}`;
    let candidate = base;
    let suffix = 1;

    while (occupiedFootnoteRefs.has(candidate)) {
      candidate = `${base}:${suffix}`;
      suffix += 1;
    }
    occupiedFootnoteRefs.add(candidate);

    return candidate;
  };

  const normalizeProps = createAstElementNormalizer({
    allocateUnresolvedFootnoteRef,
    builtIns,
    ownership,
  });

  const { ownsProperty } = ownership;
  let visitChildren: (
    items: readonly AstChildItem[],
    original: Value | null,
    toParent: Path,
    toStart: number,
    context: NodeContext
  ) => Value;

  const visitNode = (
    input: Descendant,
    fromPath: Path,
    toPath: Path,
    location: string,
    context: NodeContext
  ): Descendant => {
    const rootKey = context.root ?? MAIN_ROOT_KEY;

    if (isTextNode(input)) {
      if (!pathEquals(fromPath, toPath)) {
        leafTargets.set(pathKey(rootKey, fromPath), toPath);
      }

      return input;
    }

    if (calloutType && paragraphType && input.type === calloutType) {
      const isInlineChild = (child: Descendant) =>
        isTextNode(child) ||
        target.schema.element(child.type)?.behavior.inline === true;
      const childContext: NodeContext = {
        ancestors: [input.type, ...context.ancestors],
        root: context.root,
      };
      const calloutProps: Record<string, unknown> = {};
      const paragraphProps: Record<string, unknown> = {};

      for (const [key, value] of Object.entries(input)) {
        if (key === 'type' || key === 'children') continue;

        if (
          !ownsProperty(calloutType, key, context) &&
          ownsProperty(paragraphType, key, childContext)
        ) {
          paragraphProps[key] = value;
        } else {
          calloutProps[key] = value;
        }
      }

      const hasInlineChild = input.children.some(isInlineChild);
      const hasParagraphProps = Object.keys(paragraphProps).length > 0;

      if (hasInlineChild || hasParagraphProps) {
        const nextChildren: Descendant[] = [];
        let pendingInline: AstChildItem[] = [];
        const flushInline = () => {
          if (pendingInline.length === 0) return;

          const paragraphIndex = nextChildren.length;
          const paragraphPath = [...toPath, paragraphIndex];
          const paragraphChildren = visitChildren(
            pendingInline,
            pendingInline.map((item) => item.node),
            paragraphPath,
            0,
            {
              ancestors: [paragraphType, ...childContext.ancestors],
              root: context.root,
            }
          );

          nextChildren.push(
            normalizeProps(
              {
                ...paragraphProps,
                children: paragraphChildren,
                type: paragraphType,
              },
              `${location}.children.${paragraphIndex}`,
              childContext
            )
          );
          pendingInline = [];
        };

        for (const [index, child] of input.children.entries()) {
          const item: AstChildItem = {
            from: [...fromPath, index],
            location: `${location}.children.${index}`,
            node: child,
          };

          if (isInlineChild(child)) {
            pendingInline.push(item);
          } else {
            flushInline();
            const blockIndex = nextChildren.length;
            const migrated = visitChildren(
              [item],
              [child] as Value,
              toPath,
              blockIndex,
              childContext
            );

            nextChildren.push(...migrated);
          }
        }
        flushInline();

        const callout = normalizeProps(
          {
            ...calloutProps,
            children: nextChildren,
            type: calloutType,
          },
          location,
          context
        );

        if (!pathEquals(fromPath, toPath)) {
          elementTargets.set(pathKey(rootKey, fromPath), toPath);
        }

        return callout;
      }
    }
    const childItems: AstChildItem[] = input.children.map((child, index) => ({
      from: [...fromPath, index],
      location: `${location}.children.${index}`,
      node: child,
    }));
    const children = visitChildren(childItems, input.children, toPath, 0, {
      ancestors: [input.type, ...context.ancestors],
      root: context.root,
    });
    const updated =
      children === input.children ? input : { ...input, children };
    const normalized = normalizeProps(updated, location, context);

    if (isTextNode(normalized)) {
      const end = { offset: normalized.text.length, path: toPath };

      replacements.set(pathKey(rootKey, fromPath), {
        caret: end,
        endEdge: { offset: 0, path: toPath },
        startEdge: end,
      });
      elementTargets.set(pathKey(rootKey, fromPath), null);

      return normalized;
    }

    if (!pathEquals(fromPath, toPath)) {
      elementTargets.set(pathKey(rootKey, fromPath), toPath);
    }

    return normalized;
  };

  visitChildren = (
    items: readonly AstChildItem[],
    original: Value | null,
    toParent: Path,
    toStart: number,
    context: NodeContext
  ): Value => {
    const rootKey = context.root ?? MAIN_ROOT_KEY;
    let changed = false;
    const next: Descendant[] = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const child = item?.node;

      if (!item || !child) continue;

      const toPath = [...toParent, toStart + next.length];

      if (isElementNode(child) && child.type === 'toggle') {
        const depth = legacyToggleDepth(child, item.location);
        let end = index + 1;

        for (; end < items.length; end++) {
          const candidate = items[end];

          if (!candidate) break;
          if (!isElementNode(candidate.node)) {
            throw new Error(
              `Plate v54 migration cannot group legacy Toggle at ${item.location}: sibling ${candidate.location} is not an element.`
            );
          }
          if (legacyToggleDepth(candidate.node, candidate.location) <= depth) {
            break;
          }
        }

        if (!detailsType || !detailsSummaryType) {
          throw new Error(
            `Plate v54 migration cannot convert legacy Toggle at ${item.location}: Details and DetailsSummary must be installed.`
          );
        }

        const { detailsProperties, summaryProperties } =
          splitLegacyToggleProperties(
            child,
            item.location,
            context,
            detailsType,
            detailsSummaryType,
            ownsProperty
          );

        if (!pathEquals(item.from, toPath)) {
          elementTargets.set(pathKey(rootKey, item.from), toPath);
        }

        const summaryPath = [...toPath, 0];
        const summaryLocation = `${item.location}.children.0`;
        const summaryContext = {
          ancestors: [detailsType, ...context.ancestors],
          root: context.root,
        };
        const summaryChildren = visitChildren(
          child.children.map((summaryChild, summaryIndex) => ({
            from: [...item.from, summaryIndex],
            location: `${summaryLocation}.children.${summaryIndex}`,
            node: summaryChild,
          })),
          null,
          summaryPath,
          0,
          {
            ancestors: [detailsSummaryType, detailsType, ...context.ancestors],
            root: context.root,
          }
        );
        const summary = normalizeProps(
          {
            ...summaryProperties,
            children: summaryChildren,
            type: detailsSummaryType,
          },
          summaryLocation,
          summaryContext
        );
        const bodyItems: AstChildItem[] = items
          .slice(index + 1, end)
          .map((candidate, offset) => ({
            from: candidate.from,
            location: `${item.location}.children.${1 + offset}`,
            node: consumeLegacyEnclosureDepth(
              candidate.node,
              candidate.location
            ),
          }));
        const migratedBody = visitChildren(
          bodyItems,
          null,
          toPath,
          1,
          summaryContext
        );

        next.push(
          normalizeProps(
            {
              ...detailsProperties,
              children: [summary, ...migratedBody],
              type: detailsType,
            },
            item.location,
            context
          )
        );
        index = end - 1;
        changed = true;
        continue;
      }
      const migrated = visitNode(
        child,
        item.from,
        toPath,
        item.location,
        context
      );

      if (migrated !== child) changed = true;
      next.push(migrated);
    }

    return changed || original === null ? next : original;
  };

  const migratedDoc = mapDocumentRoots(document, (rootChildren, root) => {
    const location = root === MAIN_ROOT_KEY ? 'main' : `roots.${root}`;
    const items: AstChildItem[] = rootChildren.map((node, index) => ({
      from: [index],
      location: `${location}.${index}`,
      node,
    }));

    return visitChildren(items, rootChildren, [], 0, {
      ancestors: [],
      root: root === MAIN_ROOT_KEY ? null : root,
    });
  });

  if (
    leafTargets.size === 0 &&
    elementTargets.size === 0 &&
    replacements.size === 0
  ) {
    return { document: migratedDoc };
  }

  const mapPoint = (point: Point, edge: PointEdge): Point => {
    const root = point.root ?? MAIN_ROOT_KEY;

    for (let depth = 1; depth <= point.path.length; depth++) {
      const replacement = replacements.get(
        pathKey(root, point.path.slice(0, depth))
      );

      if (!replacement) continue;

      const landing =
        edge === 'caret'
          ? replacement.caret
          : edge === 'start'
            ? replacement.startEdge
            : replacement.endEdge;

      return { ...point, offset: landing.offset, path: [...landing.path] };
    }

    const leafTarget = leafTargets.get(pathKey(root, point.path));

    return leafTarget ? { ...point, path: [...leafTarget] } : point;
  };

  return {
    document: migratedDoc,
    ...mapStage(mapPoint, (root, source) =>
      mappedPath(elementTargets, root, source)
    ),
  };
};
