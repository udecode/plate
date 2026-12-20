import { type Descendant, type ElementNode, TextApi } from '../core';
import type { NodeContext } from './migratePlateV54Ownership.internal';

const DETAILS_STYLE_PROPERTIES = new Set([
  'checked',
  'indent',
  'listRestart',
  'listStart',
  'listStyle',
  'listType',
]);

export const legacyToggleDepth = (element: ElementNode, location: string) => {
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

export const consumeLegacyEnclosureDepth = (
  input: Descendant,
  location: string
): Descendant => {
  if (TextApi.isText(input)) return input;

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

export const splitLegacyToggleProperties = (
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
