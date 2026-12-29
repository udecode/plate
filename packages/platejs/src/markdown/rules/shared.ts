import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type TextNode,
} from '../../core';
import type { CompiledMarkdownHost } from '../host';
import type {
  MarkdownDecodeContext,
  MarkdownEncodeContext,
  MarkdownMappingContribution,
  MarkdownNodeMapping,
} from '../mapping-types';
import type { MdxJsxFlowElement, RootContent } from '../mdast';
import {
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from '../paragraphs';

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

export const isHeadingLevel = (
  value: unknown
): value is 1 | 2 | 3 | 4 | 5 | 6 =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 6;

export const isNonBlankString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const getLeafMarkEntries = (leaf: TextNode): Array<[string, unknown]> =>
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
