import { isTextNode } from '../../../core';
import type { Descendant, ElementNode } from '../internal/coreCompat';
import type { ListElement, ListType } from '../internal/listHelpers';
import {
  isListType,
  listItemDepth,
  ownsMarkdownListType,
} from '../internal/listHelpers';
import { groupMarkdownInlineRuns } from '../internal/markdownDocument';
import {
  encodeMarkdownParagraph,
  getMarkdownParagraphLanding,
} from '../internal/markdownIntrinsics';
import type { MarkdownEncoded } from '../internal/markdownMappings';
import {
  getMarkdownParagraphType,
  landsMarkdownParagraph,
} from '../internal/markdownParagraph';
import type { List as MdList, RootContent as MdRootContent } from '../mdast';
import type { SerializeMdContext } from '../types';
import { convertPhrasingSerialize } from './convertPhrasingSerialize';
import {
  continueMarkdownList,
  isSameMarkdownList,
  listToMdastTree,
} from './listToMdastTree';
import { reportOmittedProperties } from './reportOmittedProperties';

const NO_CLAIMS: ReadonlySet<string> = new Set();

export const convertNodesSerialize = (
  nodes: readonly Descendant[],
  options: SerializeMdContext,
  { hardBreaks = false }: Readonly<{ hardBreaks?: boolean }> = {}
): MdRootContent[] => {
  const mdastNodes: MdRootContent[] = [];
  let phrasing: Descendant[] = [];

  const listBlock: ElementNode[] = [];
  let restartedFrom: MdList | undefined;

  for (let i = 0; i <= nodes.length; i++) {
    const node = nodes[i];

    if (node && (isTextNode(node) || options.isInline(node))) {
      phrasing.push(node);
    } else {
      if (phrasing.length > 0) {
        mdastNodes.push(
          ...convertPhrasingSerialize(
            phrasing,
            options,
            buildMdastNodes,
            hardBreaks
          )
        );
      }
      phrasing = [];
      if (!node) continue;

      if (
        isListElement(node, options) ||
        isListContinuation(listBlock, node, options)
      ) {
        listBlock.push(node);

        const next = nodes[i + 1];
        const isNextIndent =
          isListElement(next, options) ||
          isListContinuation(listBlock, next, options);
        const firstList = listBlock.find((block) =>
          isListElement(block, options)
        );
        const isSameIndent =
          isListElement(next, options) &&
          firstList &&
          (next.indent ?? 1) === (firstList.indent ?? 1);
        const isOtherList =
          isSameIndent && !isSameMarkdownList(next, firstList);
        const hasExplicitRestart =
          isSameIndent &&
          next.listType === 'numbered' &&
          typeof next.listRestart === 'number';

        if (!isNextIndent || isOtherList || hasExplicitRestart) {
          const list = listToMdastTree(listBlock, options);

          if (restartedFrom) continueMarkdownList(options, list, restartedFrom);
          restartedFrom = hasExplicitRestart && !isOtherList ? list : undefined;
          mdastNodes.push(list);

          listBlock.length = 0;
        }
      } else {
        mdastNodes.push(...buildMdastNodes(node, options));
      }
    }
  }

  return mdastNodes;
};

const isLandedParagraph = (node: ElementNode, options: SerializeMdContext) => {
  if (!landsMarkdownParagraph(options.registry)) return false;

  const location = options.modelLocation(node);

  return (
    location?.root === undefined &&
    location?.path?.length === 1 &&
    node.children.every(
      (child) => isTextNode(child) || options.isInline(child)
    ) &&
    getMarkdownParagraphLanding(options.state.schema, location.path[0])
      ?.type === node.type
  );
};

/** Encode one element without reporting its unclaimed properties. */
export const encodeMdastNode = (
  node: ElementNode,
  options: SerializeMdContext
): MarkdownEncoded | undefined => {
  const encoders = options.mappings.encodeByType.get(node.type);

  if (encoders) {
    for (const encode of encoders) {
      const result = encode(node, options);

      if (result !== 'declined') return result;
    }
  }
  if (
    node.type === getMarkdownParagraphType(options.registry) ||
    isLandedParagraph(node, options)
  ) {
    return {
      claimed: NO_CLAIMS,
      nodes: [encodeMarkdownParagraph(node, options)],
      owner: 'markdown',
    };
  }
  if (options.clipboardUnwrapTypes?.has(node.type)) {
    const blocks = options.state.schema.isVoid(node)
      ? []
      : groupMarkdownInlineRuns(node.children, {
          isBlock: (child) => !options.isInline(child),
          paragraphType: getMarkdownParagraphType(options.registry),
        });

    return {
      claimed: NO_CLAIMS,
      nodes: convertNodesSerialize(blocks, options),
      owner: 'markdown',
    };
  }

  options.report({
    action: 'dropped',
    code: 'markdown-unsupported-node',
    impact: 'lossy',
    message: `Plate node "${node.type}" has no installed Markdown mapping.`,
    model: options.modelLocation(node),
    nodeType: node.type,
    owner: 'markdown',
    phase: 'serialize',
    severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
  });

  return undefined;
};

const buildMdastNodes = (
  node: ElementNode,
  options: SerializeMdContext
): readonly MdRootContent[] => {
  const encoded = encodeMdastNode(node, options);

  if (!encoded) return [];
  reportOmittedProperties(node, encoded.claimed, options, encoded.owner);

  return encoded.nodes;
};

// Markdown list parsing gives an item's later blocks its indent + 1 and no
// listType, so such a block stays in the open item at its indent - 1.
const mayContinueListItem = (
  node: Descendant | undefined,
  options: Pick<SerializeMdContext, 'mappings' | 'state'>
): node is ElementNode & { indent: number } =>
  !!node &&
  !isTextNode(node) &&
  !isListElement(node, options) &&
  typeof node.indent === 'number' &&
  node.indent >= 2;

const isListContinuation = (
  run: readonly ElementNode[],
  node: Descendant | undefined,
  options: Pick<SerializeMdContext, 'mappings' | 'state'>
): node is ElementNode => {
  if (!mayContinueListItem(node, options)) return false;
  const ownerIndent = node.indent - 1;
  const owner = run.findLast((block) => listItemDepth(block) <= ownerIndent);

  return (
    owner !== undefined &&
    listItemDepth(owner) === ownerIndent &&
    isListElement(owner, options)
  );
};

// Only blocks whose `listType` property is owned by BaseListPlugin are list items;
// custom plugins with an unrelated `listType` property serialize on their own mapping.
export const isListElement = (
  node: Descendant | undefined,
  options: Pick<SerializeMdContext, 'mappings' | 'state'>
): node is ListElement & { listType: ListType } =>
  !!node &&
  !isTextNode(node) &&
  isListType(node.listType) &&
  ownsMarkdownListType(
    options.state.schema,
    node.type,
    options.mappings.listTypePropertyId
  );
