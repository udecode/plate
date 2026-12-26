import {
  type Descendant,
  type ElementNode,
  formatFacet,
  isElementNode,
  isTextNode,
  type TextNode,
} from '../../../../core';
import type { MdxJsxFlowElement, RootContent } from '../../mdast';
import type { CompiledMarkdownHost } from '../markdownHost';
import type {
  MarkdownDecodeContext,
  MarkdownEncodeContext,
  MarkdownMappingContribution,
  MarkdownNodeMapping,
} from '../markdownNodeMapping';
import {
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from '../markdownParagraph';

export type MappingCollector = Readonly<{
  contributions: MarkdownMappingContribution[];
  has: (key: string) => boolean;
  host: CompiledMarkdownHost;
  pushElement: (
    pluginKey: string,
    targetType: string,
    ownedPropertyKeys: readonly string[],
    mapping: MarkdownNodeMapping | readonly MarkdownNodeMapping[]
  ) => void;
  pushMark: (
    pluginKey: string,
    markKey: string,
    mapping: MarkdownNodeMapping | readonly MarkdownNodeMapping[]
  ) => void;
  typeOf: (key: string) => string | undefined;
}>;

export const createMappingCollector = (
  host: CompiledMarkdownHost
): MappingCollector => {
  const contributions: MarkdownMappingContribution[] = [];

  return {
    contributions,
    has: (key) => host.pluginsByKey.has(key),
    host,
    pushElement: (pluginKey, targetType, ownedPropertyKeys, mapping) => {
      const list = Array.isArray(mapping) ? mapping : [mapping];
      for (const m of list) {
        contributions.push({
          declaration: m,
          ownedPropertyKeys,
          owner: pluginKey,
          ownerPlugin: pluginKey,
          targetKey: null,
          targetKind: 'element',
          targetPlugin: pluginKey,
          targetType,
        });
      }
    },
    pushMark: (pluginKey, markKey, mapping) => {
      const list = Array.isArray(mapping) ? mapping : [mapping];
      for (const m of list) {
        contributions.push({
          declaration: m,
          ownedPropertyKeys: [markKey],
          owner: pluginKey,
          ownerPlugin: pluginKey,
          targetKey: markKey,
          targetKind: 'mark',
          targetPlugin: pluginKey,
          targetType: null,
        });
      }
    },
    typeOf: (key) => host.registry.type(key),
  };
};

export const isHeadingLevel = (
  value: unknown
): value is 1 | 2 | 3 | 4 | 5 | 6 =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 6;

export const isNonBlankString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

export const getLeafMarkEntries = (leaf: TextNode): Array<[string, unknown]> =>
  Object.entries(leaf).filter(([key]) => key !== 'text');

export const groupBlockChildren = (
  nodes: readonly Descendant[],
  context: Pick<
    MarkdownDecodeContext | MarkdownEncodeContext,
    'isBlock' | 'isInline' | 'registry'
  >,
  options: Readonly<{
    checkIsBlock?: boolean;
    defaultEmpty?: boolean;
    paragraphType?: string;
  }> = {}
): ElementNode[] => {
  const { checkIsBlock = true, defaultEmpty = true, paragraphType } = options;

  return groupMarkdownInlineRuns(nodes, {
    defaultEmpty,
    isBlock: checkIsBlock
      ? (child) => !context.isInline(child) && context.isBlock(child)
      : (child) => !context.isInline(child),
    paragraphType: paragraphType ?? getMarkdownParagraphType(context.registry),
  });
};

export const encodeFlowTag =
  (tagName: string) =>
  ({
    encodeFlow,
    encodeNodeAttributes,
    node,
  }: MarkdownEncodeContext<ElementNode>): MdxJsxFlowElement => ({
    attributes: encodeNodeAttributes(),
    children: encodeFlow(node.children),
    name: tagName,
    type: 'mdxJsxFlowElement',
  });

export const splitDisallowedChildren = (
  children: readonly Descendant[],
  options: Readonly<{
    isAllowed: (child: Descendant) => boolean;
    isBlockElement: (child: ElementNode) => boolean;
    wrapRun: (run: Descendant[]) => Descendant;
  }>
): Readonly<{
  firstDisallowedType: string | undefined;
  nodes: Descendant[];
}> | null => {
  if (children.every(options.isAllowed)) return null;

  const nodes: Descendant[] = [];
  let run: Descendant[] = [];
  let liftedBlock = false;
  let firstDisallowedType: string | undefined;

  const flush = () => {
    if (run.length === 0) return;

    if (run.some((child) => !isTextNode(child) || child.text.trim() !== '')) {
      nodes.push(options.wrapRun(run));
    } else if (!liftedBlock) {
      nodes.push(...run);
    }
    run = [];
  };

  for (const child of children) {
    if (options.isAllowed(child)) {
      run.push(child);
      continue;
    }
    if (isElementNode(child)) {
      firstDisallowedType ??= child.type;
      if (options.isBlockElement(child)) {
        liftedBlock = true;
      }
    }
    flush();
    nodes.push(child);
  }
  flush();

  return { firstDisallowedType, nodes };
};

export const extractMarkedLinkLabel = (
  context: Pick<MarkdownDecodeContext, 'decode' | 'marks' | 'report'>,
  children: readonly RootContent[],
  kindLabel: 'mention' | 'reference'
): Readonly<{
  rawLabel: string;
  resolvedMarks: Record<string, unknown>;
}> => {
  const decoded = context.decode(children, context.marks);
  const leaves: TextNode[] = [];
  let hasNonText = false;

  for (const child of decoded) {
    if (isTextNode(child)) {
      leaves.push(child);
    } else {
      hasNonText = true;
    }
  }
  if (hasNonText) {
    context.report({
      action: 'dropped',
      kind: 'element',
      message: `Markdown ${kindLabel} link cannot contain non-text inline elements.`,
      nodeType: 'link',
    });
  }

  const rawLabel = leaves.map((leaf) => leaf.text).join('');
  const nonEmptyLeaves = leaves.filter((leaf) => leaf.text.length > 0);

  if (nonEmptyLeaves.length === 0) {
    return { rawLabel, resolvedMarks: { ...context.marks } };
  }

  const firstEntries = getLeafMarkEntries(nonEmptyLeaves[0]);
  const shared: Record<string, unknown> = {};

  for (const [k, v] of firstEntries) {
    if (
      nonEmptyLeaves.every(
        (leaf) => Object.hasOwn(leaf, k) && Object.is(leaf[k], v)
      )
    ) {
      shared[k] = v;
    }
  }

  const hasPartialMarks = nonEmptyLeaves.some((leaf) =>
    getLeafMarkEntries(leaf).some(
      ([k, v]) => !Object.hasOwn(shared, k) || !Object.is(shared[k], v)
    )
  );

  if (hasPartialMarks) {
    context.report({
      action: 'dropped',
      kind: 'property',
      message: `Markdown ${kindLabel} link cannot preserve partial formatting across its label.`,
      nodeType: 'link',
    });
  }

  return { rawLabel, resolvedMarks: shared };
};

const resolveFormatTargetPluginKey = (target: unknown): string | undefined => {
  if (typeof target === 'string') return target;
  if (!target || typeof target !== 'object') return undefined;
  const rec = target as {
    readonly handle?: { readonly key?: unknown; readonly name?: unknown };
    readonly key?: unknown;
    readonly name?: unknown;
  };
  if (typeof rec.key === 'string' && rec.key.length > 0) return rec.key;
  if (typeof rec.name === 'string' && rec.name.length > 0) return rec.name;
  if (typeof rec.handle?.key === 'string' && rec.handle.key.length > 0) {
    return rec.handle.key;
  }
  if (typeof rec.handle?.name === 'string' && rec.handle.name.length > 0) {
    return rec.handle.name;
  }
  return undefined;
};

export const collectCustomPluginMappings = (
  host: CompiledMarkdownHost,
  builtinOwners: ReadonlySet<string>
): MarkdownMappingContribution[] => {
  const out: MarkdownMappingContribution[] = [];
  const markdownFormats = host.kit.plugins
    .getFacet(formatFacet)
    .get('markdown');
  if (!markdownFormats) return out;

  for (const [key, rawMd] of markdownFormats) {
    if (key === 'markdown' || builtinOwners.has(key)) continue;
    if (!rawMd || typeof rawMd !== 'object') continue;
    // Skip simple { deserialize, serialize } format objects (not node mappings)
    if (
      !Array.isArray(rawMd) &&
      ('deserialize' in rawMd || 'serialize' in rawMd) &&
      !('decode' in rawMd) &&
      !('encode' in rawMd) &&
      !('node' in rawMd) &&
      !('tag' in rawMd) &&
      !('wrap' in rawMd)
    ) {
      continue;
    }

    const list = Array.isArray(rawMd) ? rawMd : [rawMd];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const targetPluginKey =
        typeof rec.__targetPluginKey === 'string'
          ? rec.__targetPluginKey
          : '__targetPlugin' in rec
            ? resolveFormatTargetPluginKey(rec.__targetPlugin)
            : 'target' in rec
              ? resolveFormatTargetPluginKey(rec.target)
              : undefined;
      const targetPlugin = targetPluginKey ?? key;
      const resolvedTargetType =
        host.registry.type(targetPlugin) ??
        (host.kit.schema.nodes.has(targetPlugin) ? targetPlugin : null);
      const nodeSchema = resolvedTargetType
        ? host.kit.schema.nodes.get(resolvedTargetType)
        : undefined;
      const ownedPropertyKeys = Object.keys(nodeSchema?.properties ?? {});
      const isMark = Boolean(
        rec.__isMark ?? (rawMd as { readonly __isMark?: boolean }).__isMark
      );
      const targetKind: 'element' | 'mark' = isMark
        ? 'mark'
        : resolvedTargetType
          ? 'element'
          : 'mark';
      const {
        __isMark: _isMark,
        __targetPlugin: _targetPlugin,
        __targetPluginKey: _targetPluginKey,
        ...cleanDeclaration
      } = rec;
      out.push({
        declaration: cleanDeclaration,
        ownedPropertyKeys,
        owner: key,
        ownerPlugin: key,
        targetKey: targetKind === 'mark' ? targetPlugin : null,
        targetKind,
        targetPlugin,
        targetType: resolvedTargetType,
      });
    }
  }
  return out;
};
