import {
  type Descendant,
  type ElementNode,
  type Path,
  isElementNode,
  isTextNode,
  pathEquals,
} from '../core';
import type { AstChildItem } from './migratePlateV54Callout.internal';
import type { NodeContext } from './migratePlateV54Ownership.internal';
import { pathKey } from './migratePlateV54Stage.internal';
import type { Value } from './migration-schema.internal';

const DETAILS_STYLE_PROPERTIES = new Set([
  'checked',
  'indent',
  'listRestart',
  'listStart',
  'listStyle',
  'listType',
]);

const legacyToggleDepth = (element: ElementNode, location: string) => {
  const rawIndent = element.indent;

  if (
    rawIndent !== undefined &&
    (typeof rawIndent !== 'number' || !Number.isFinite(rawIndent))
  ) {
    throw new Error(
      `Plate v54 migration cannot group legacy Toggle at ${location}: indentation must be finite.`
    );
  }

  const indent = rawIndent === undefined ? 0 : Math.trunc(rawIndent);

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
  const rawIndent = input.indent;

  if (
    rawIndent !== undefined &&
    (typeof rawIndent !== 'number' || !Number.isFinite(rawIndent))
  ) {
    throw new Error(
      `Plate v54 migration cannot group legacy Toggle at ${location}: indentation must be finite.`
    );
  }

  const nextIndent =
    rawIndent === undefined ? undefined : Math.trunc(rawIndent) - 1;
  const { indent: _oldIndent, ...rest } = input;

  return {
    ...rest,
    ...(nextIndent !== undefined && nextIndent > 0
      ? { indent: nextIndent }
      : {}),
    children,
  };
};

const splitLegacyToggleProperties = (
  input: ElementNode,
  location: string,
  context: NodeContext,
  detailsType: string | undefined,
  detailsSummaryType: string | undefined,
  ownsProperty: (type: string, key: string, ctx: NodeContext) => boolean
): Readonly<{
  detailsProperties: Record<string, unknown>;
  summaryProperties: Record<string, unknown>;
}> => {
  if (!detailsType || !detailsSummaryType) {
    throw new Error(
      `Plate v54 migration cannot convert legacy Toggle at ${location}: Details and DetailsSummary must be installed.`
    );
  }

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

export const migrateLegacyToggleRun = ({
  child,
  context,
  detailsSummaryType,
  detailsType,
  elementTargets,
  index,
  item,
  items,
  migrateChildren,
  normalizeElementProperties,
  ownsProperty,
  rootKey,
  toPath,
}: Readonly<{
  child: ElementNode;
  context: NodeContext;
  detailsSummaryType: string | undefined;
  detailsType: string | undefined;
  elementTargets: Map<string, Path | null>;
  index: number;
  item: AstChildItem;
  items: readonly AstChildItem[];
  migrateChildren: (
    items: readonly AstChildItem[],
    original: Value | null,
    toParent: Path,
    toStart: number,
    context: NodeContext
  ) => Value;
  normalizeElementProperties: (
    input: ElementNode,
    location: string,
    context: NodeContext
  ) => Descendant;
  ownsProperty: (type: string, key: string, ctx: NodeContext) => boolean;
  rootKey: string;
  toPath: Path;
}>): Readonly<{ element: Descendant; lastIndex: number }> => {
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

  const { detailsProperties, summaryProperties } = splitLegacyToggleProperties(
    child,
    item.location,
    context,
    detailsType,
    detailsSummaryType,
    ownsProperty
  );

  if (!detailsType || !detailsSummaryType) {
    throw new Error(
      `Plate v54 migration cannot convert legacy Toggle at ${item.location}: Details and DetailsSummary must be installed.`
    );
  }

  if (!pathEquals(item.from, toPath)) {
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
      node: consumeLegacyEnclosureDepth(candidate.node, candidate.location),
    }));
  const migratedBody = migrateChildren(
    bodyItems,
    null,
    toPath,
    1,
    summaryContext
  );

  return {
    element: normalizeElementProperties(
      {
        ...detailsProperties,
        children: [summary, ...migratedBody],
        type: detailsType,
      },
      item.location,
      context
    ),
    lastIndex: end - 1,
  };
};
