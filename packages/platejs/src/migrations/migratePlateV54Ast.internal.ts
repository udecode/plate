import {
  type Descendant,
  type Element,
  ElementApi,
  MAIN_ROOT_KEY,
  type Path,
  PathApi,
  type Point,
  RangeApi,
  SelectionApi,
  TextApi,
  type Value,
} from '../facade';
import { parseLegacyDateValue } from '../features/date/lib/legacyDateValue.internal';
import type { DocumentMigrationContext } from './documentMigrations';
import { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import {
  createPropertyOwnership,
  type NodeContext,
} from './migratePlateV54Ownership.internal';
import {
  createRangeMapper,
  mapDocumentRoots,
  mapNodeSelectionPaths,
  pathKey,
  type PlateV54StageResult,
  type PointEdge,
  type ReplacementPoint,
} from './migratePlateV54Stage.internal';
import {
  consumeLegacyEnclosureDepth,
  legacyToggleDepth,
  splitLegacyToggleProperties,
} from './migratePlateV54Toggle.internal';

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

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const safeInteger = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;

  const integer = Math.trunc(value);

  return Number.isSafeInteger(integer) ? integer : undefined;
};

type AstReplacement = Readonly<{
  caret: ReplacementPoint;
  endEdge: ReplacementPoint;
  startEdge: ReplacementPoint;
}>;
type AstChildItem = Readonly<{
  from: Path;
  location: string;
  node: Descendant;
}>;

export const migratePlateV54Ast = ({
  document,
  target: conversionTarget,
}: Pick<
  DocumentMigrationContext,
  'document' | 'target'
>): PlateV54StageResult => {
  const leafTargets = new Map<string, Path>();
  const elementTargets = new Map<string, Path | null>();
  const replacements = new Map<string, AstReplacement>();
  const {
    declared,
    detailsSummaryType,
    detailsType,
    elementType,
    equationTypes,
    mediaTypes,
  } = resolveV54BuiltIns(conversionTarget);
  const { declares, ownsProperty } = createPropertyOwnership(conversionTarget);
  const calloutType = elementType('callout');
  const paragraphType = elementType('paragraph');
  const dateType = elementType('date');
  const mentionType = elementType('mention');
  const footnoteDefinitionType = elementType('footnoteDefinition');
  const footnoteReferenceType = elementType('footnote');
  const columnGroupType = elementType('columnGroup');
  const columnType = elementType('column');
  const fileType = elementType('file');
  const excalidrawType = elementType('excalidraw');
  const imageType = elementType('image');
  const tableType = elementType('table');
  const tableRowType = elementType('tableRow');
  const tableCellType = elementType('tableCell');
  const splitToggle = (
    input: Element,
    location: string,
    context: NodeContext
  ) =>
    splitLegacyToggleProperties(
      input,
      location,
      context,
      detailsType,
      detailsSummaryType,
      ownsProperty
    );
  const occupiedFootnoteRefs = new Set<string>();
  const collectFootnoteRefs = (input: Descendant) => {
    if (TextApi.isText(input)) return;

    if (
      input.type === footnoteDefinitionType ||
      input.type === footnoteReferenceType
    ) {
      if (isNonEmptyString(input.identifier)) {
        occupiedFootnoteRefs.add(input.identifier);
      }
      if (isNonEmptyString(input.ref)) occupiedFootnoteRefs.add(input.ref);
    }

    input.children.forEach(collectFootnoteRefs);
  };

  document.children.forEach(collectFootnoteRefs);
  Object.values(document.roots ?? {}).forEach((children) => {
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

  const normalizeElementProperties = (
    input: Element,
    location: string,
    context: NodeContext
  ): Descendant => {
    let element: Element = input;
    const properties = () => element as Record<string, unknown>;
    const without = (...keys: string[]) => {
      if (!keys.some((key) => Object.hasOwn(element, key))) return;

      const next = { ...element } as Record<string, unknown>;

      for (const key of keys) delete next[key];
      element = next as Element;
    };
    const setMigratedProperty = (
      key: string,
      value: unknown,
      source: string
    ) => {
      if (Object.hasOwn(element, key)) {
        if (!Object.is(properties()[key], value)) {
          throw new Error(
            `Plate v54 migration collision at ${location}: ${source} conflicts with property "${key}".`
          );
        }

        return;
      }

      element = { ...element, [key]: value };
    };

    if (dateType && element.type === dateType) {
      const { date: dateProperty, rawDate: rawDateProperty } = properties();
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
      const value =
        legacyValue ??
        (isNonEmptyString(properties().value) ? properties().value : undefined);

      if (!value) return { text: '' };

      if (
        Object.hasOwn(element, 'value') &&
        (!isNonEmptyString(properties().value) || properties().value === date)
      ) {
        without('value');
      }

      if (legacyValue !== undefined) {
        setMigratedProperty('value', legacyValue, '`date` / `rawDate`');
      }
      without('date', 'rawDate');
    }

    if (mentionType && element.type === mentionType) {
      const rawLegacyKey = properties().key;
      const hasLegacyKey = Object.hasOwn(element, 'key');
      const legacyKey = isNonEmptyString(rawLegacyKey)
        ? rawLegacyKey
        : typeof rawLegacyKey === 'number' && Number.isFinite(rawLegacyKey)
          ? String(rawLegacyKey)
          : undefined;

      const rawLegacyValue = properties().value;
      const rawExistingLabel = properties().label;
      const rawExistingRef = properties().ref;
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
          : (legacyKey ??
            (isNonEmptyString(legacyValue) ? legacyValue : undefined));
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
      const legacyRef = isNonEmptyString(properties().identifier)
        ? properties().identifier
        : undefined;
      const existingRef = isNonEmptyString(properties().ref)
        ? properties().ref
        : undefined;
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

    const parseLegacyColumnWidth = (value: unknown): number | undefined => {
      if (typeof value === 'number') {
        return Number.isFinite(value) && value > 0 ? value : undefined;
      }
      if (typeof value !== 'string') return undefined;

      const trimmed = value.trim();
      const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))%?$/.exec(trimmed);

      if (!match) return undefined;

      const parsed = Number(match[1]);

      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    };

    if (columnGroupType && element.type === columnGroupType) {
      const { layout } = properties();

      if (columnType) {
        const columnCount = element.children.filter(
          (child) => ElementApi.isElement(child) && child.type === columnType
        ).length;
        const hasLegacyScale =
          Array.isArray(layout) ||
          element.children.some(
            (child) =>
              ElementApi.isElement(child) &&
              child.type === columnType &&
              typeof child.width === 'string'
          );
        const fallbackWidth = hasLegacyScale
          ? 100 / Math.max(columnCount, 1)
          : 1;
        const resolvedWidths = element.children.map((child, index) => {
          if (!ElementApi.isElement(child) || child.type !== columnType) {
            return undefined;
          }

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
          numericWidths.every(
            (value) => Math.abs(value - numericWidths[0]) < 1e-6
          );

        const nextChildren = element.children.map((child, index) => {
          if (!ElementApi.isElement(child) || child.type !== columnType) {
            return child;
          }

          const resolved = resolvedWidths[index] ?? 1;
          const targetWidth =
            allEqual || Math.abs(resolved - 1) < 1e-9 ? undefined : resolved;

          if (targetWidth === undefined) {
            if (!Object.hasOwn(child, 'width')) return child;

            const { width: _removed, ...rest } = child;

            return rest;
          }

          if (child.width === targetWidth) return child;

          return { ...child, width: targetWidth };
        });

        if (
          nextChildren.some((child, index) => child !== element.children[index])
        ) {
          element = { ...element, children: nextChildren };
        }
      }
      without('layout');
    }

    if (
      columnType &&
      element.type === columnType &&
      Object.hasOwn(element, 'width') &&
      !(columnGroupType && context.ancestors[0] === columnGroupType)
    ) {
      const parsed = parseLegacyColumnWidth(properties().width);

      if (parsed === undefined || Math.abs(parsed - 1) < 1e-9) {
        without('width');
      } else if (parsed !== properties().width) {
        element = { ...element, width: parsed };
      }
    }

    if (
      mediaTypes.has(element.type) &&
      element.type !== fileType &&
      Object.hasOwn(element, 'name') &&
      !ownsProperty(element.type, 'name', context)
    ) {
      without('name');
    }

    if (
      element.type === excalidrawType &&
      Object.hasOwn(element, 'width') &&
      !ownsProperty(element.type, 'width', context)
    ) {
      without('width');
    }

    if (equationTypes.has(element.type)) {
      const legacyLatex = isNonEmptyString(properties().texExpression)
        ? properties().texExpression
        : undefined;
      const existingLatexValid =
        typeof properties().latex === 'string' &&
        (legacyLatex === undefined || isNonEmptyString(properties().latex));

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
      if (
        !Object.hasOwn(element, key) ||
        !declares(declared.list, element.type, key, context)
      ) {
        continue;
      }

      const value = safeInteger(properties()[key]);

      if (value === undefined) {
        without(key);
      } else if (value !== properties()[key]) {
        element = { ...element, [key]: value };
      }
    }

    if (
      declares(declared.indent, element.type, 'indent', context) &&
      Object.hasOwn(element, 'indent')
    ) {
      const indent = safeInteger(properties().indent);

      if (indent === undefined || indent <= 0) {
        without('indent');
      } else if (indent !== properties().indent) {
        element = { ...element, indent };
      }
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
      !TEXT_ALIGNMENTS.has(String(properties().textAlign))
    ) {
      without('textAlign');
    }

    if (
      declares(declared.lineHeight, element.type, 'lineHeight', context) &&
      Object.hasOwn(element, 'lineHeight')
    ) {
      const lineHeight = migrateLineHeight(properties().lineHeight);

      if (lineHeight === undefined) {
        without('lineHeight');
      } else if (lineHeight !== properties().lineHeight) {
        element = { ...element, lineHeight };
      }
    }

    if (imageType && element.type === imageType) {
      for (const key of ['naturalHeight', 'naturalWidth'] as const) {
        if (!Object.hasOwn(element, key)) continue;

        const value = safeInteger(properties()[key]);

        if (value === undefined || value <= 0) {
          without(key);
        } else if (value !== properties()[key]) {
          element = { ...element, [key]: value };
        }
      }
    }

    if (tableCellType && element.type === tableCellType) {
      for (const key of ['colSpan', 'rowSpan'] as const) {
        if (!Object.hasOwn(element, key)) continue;

        const value = properties()[key];

        if (
          typeof value !== 'number' ||
          !Number.isSafeInteger(value) ||
          value <= 0
        ) {
          without(key);
        }
      }

      if (Object.hasOwn(element, 'borders')) {
        const { borders } = properties();

        if (
          typeof borders === 'object' &&
          borders !== null &&
          !Array.isArray(borders)
        ) {
          let bordersChanged = false;
          const directions = new Set(['bottom', 'left', 'right', 'top']);
          const nextBorders = Object.fromEntries(
            Object.entries(borders).flatMap(([direction, border]) => {
              if (!directions.has(direction)) {
                bordersChanged = true;

                return [];
              }
              if (
                typeof border !== 'object' ||
                border === null ||
                Array.isArray(border)
              ) {
                bordersChanged = true;

                return [];
              }
              const record = border as Record<string, unknown>;
              const nextBorder: Record<string, unknown> = {};

              if (typeof record.color === 'string') {
                nextBorder.color = record.color;
              }
              if (typeof record.style === 'string') {
                nextBorder.style = record.style;
              }
              if (
                typeof record.width === 'number' &&
                Number.isFinite(record.width)
              ) {
                nextBorder.width = Math.max(0, record.width);
              }

              if (
                Object.keys(record).length !== Object.keys(nextBorder).length ||
                Object.entries(nextBorder).some(
                  ([key, value]) => !Object.is(record[key], value)
                )
              ) {
                bordersChanged = true;
              }

              return [[direction, nextBorder]];
            })
          );

          if (bordersChanged) {
            element = { ...element, borders: nextBorders };
          }
        } else {
          without('borders');
        }
      }
    }

    if (
      tableRowType &&
      element.type === tableRowType &&
      Object.hasOwn(element, 'height') &&
      (typeof properties().height !== 'number' ||
        !Number.isFinite(properties().height) ||
        Number(properties().height) <= 0)
    ) {
      without('height');
    }

    if (tableType && element.type === tableType) {
      const { columnWidths } = properties();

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

        if (widthsChanged) {
          element = {
            ...element,
            columnWidths: nextColumnWidths,
          };
        }
      } else if (Object.hasOwn(element, 'columnWidths')) {
        without('columnWidths');
      }
    }

    return element;
  };

  let migrateChildren: (
    items: readonly AstChildItem[],
    original: Value | null,
    toParent: Path,
    toStart: number,
    context: NodeContext
  ) => Value;

  const migrateDescendant = (
    input: Descendant,
    fromPath: Path,
    toPath: Path,
    location: string,
    context: NodeContext
  ): Descendant => {
    const rootKey = context.root ?? MAIN_ROOT_KEY;

    if (TextApi.isText(input)) {
      if (!PathApi.equals(fromPath, toPath)) {
        leafTargets.set(pathKey(rootKey, fromPath), toPath);
      }

      return input;
    }

    if (calloutType && paragraphType && input.type === calloutType) {
      const isInlineChild = (child: Descendant) =>
        TextApi.isText(child) ||
        conversionTarget.schema.element(child.type)?.behavior.inline === true;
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
          const paragraphChildren = migrateChildren(
            pendingInline,
            pendingInline.map((item) => item.node) as Value,
            paragraphPath,
            0,
            {
              ancestors: [paragraphType, ...childContext.ancestors],
              root: context.root,
            }
          );

          nextChildren.push(
            normalizeElementProperties(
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
            const migrated = migrateChildren(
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

        const callout = normalizeElementProperties(
          {
            ...calloutProps,
            children: nextChildren,
            type: calloutType,
          },
          location,
          context
        );

        if (!PathApi.equals(fromPath, toPath)) {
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
    const children = migrateChildren(
      childItems,
      input.children as Value,
      toPath,
      0,
      { ancestors: [input.type, ...context.ancestors], root: context.root }
    );
    const updated =
      children === input.children ? input : { ...input, children };
    const normalized = normalizeElementProperties(updated, location, context);

    if (TextApi.isText(normalized)) {
      const end = { offset: normalized.text.length, path: toPath };

      replacements.set(pathKey(rootKey, fromPath), {
        caret: end,
        endEdge: { offset: 0, path: toPath },
        startEdge: end,
      });
      elementTargets.set(pathKey(rootKey, fromPath), null);

      return normalized;
    }

    if (!PathApi.equals(fromPath, toPath)) {
      elementTargets.set(pathKey(rootKey, fromPath), toPath);
    }

    return normalized;
  };

  migrateChildren = (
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

      if (ElementApi.isElement(child) && child.type === 'toggle') {
        const depth = legacyToggleDepth(child, item.location);
        let end = index + 1;

        for (; end < items.length; end++) {
          const candidate = items[end];

          if (!candidate) break;

          if (!ElementApi.isElement(candidate.node)) {
            throw new Error(
              `Plate v54 migration cannot group legacy Toggle at ${item.location}: sibling ${candidate.location} is not an element.`
            );
          }
          if (legacyToggleDepth(candidate.node, candidate.location) <= depth) {
            break;
          }
        }

        const { detailsProperties, summaryProperties } = splitToggle(
          child,
          item.location,
          context
        );

        if (!detailsType || !detailsSummaryType) {
          throw new Error(
            `Plate v54 migration cannot convert legacy Toggle at ${item.location}: Details and DetailsSummary must be installed.`
          );
        }

        if (!PathApi.equals(item.from, toPath)) {
          elementTargets.set(pathKey(rootKey, item.from), toPath);
        }

        const summaryPath = [...toPath, 0];
        const summaryLocation = `${item.location}.children.0`;
        const summaryContext = {
          ancestors: [detailsType, ...context.ancestors],
          root: context.root,
        };
        const summaryChildren = migrateChildren(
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
        const summary = normalizeElementProperties(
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
        const migratedBody = migrateChildren(
          bodyItems,
          null,
          toPath,
          1,
          summaryContext
        );

        next.push(
          normalizeElementProperties(
            {
              ...detailsProperties,
              children: [summary, ...migratedBody],
              type: detailsType,
            },
            item.location,
            context
          )
        );
        changed = true;
        index = end - 1;
        continue;
      }

      const migrated = migrateDescendant(
        child,
        item.from,
        toPath,
        item.location,
        context
      );

      if (migrated !== child) changed = true;
      next.push(migrated);
    }

    return changed || original === null ? (next as Value) : original;
  };
  const rootItems = (children: Value, location: string): AstChildItem[] =>
    children.map((node, index) => ({
      from: [index],
      location: `${location}.${index}`,
      node,
    }));
  const migratedDocument = mapDocumentRoots(document, (rootChildren, root) =>
    migrateChildren(
      rootItems(
        rootChildren,
        root === MAIN_ROOT_KEY ? 'main' : `roots.${root}`
      ),
      rootChildren,
      [],
      0,
      {
        ancestors: [],
        root: root === MAIN_ROOT_KEY ? null : root,
      }
    )
  );

  if (
    leafTargets.size === 0 &&
    elementTargets.size === 0 &&
    replacements.size === 0
  ) {
    return { document: migratedDocument };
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
    document: migratedDocument,
    mapRange: createRangeMapper(mapPoint),
    mapSelection: (selection) => {
      if (!selection) return selection;
      if (RangeApi.isRange(selection)) {
        return {
          ...selection,
          anchor: mapPoint(selection.anchor, 'caret'),
          focus: mapPoint(selection.focus, 'caret'),
        };
      }
      if (SelectionApi.isNode(selection)) {
        return mapNodeSelectionPaths(selection, (root, source) => {
          const key = pathKey(root, source);

          return elementTargets.has(key)
            ? (elementTargets.get(key) ?? null)
            : source;
        });
      }

      return selection;
    },
  };
};
