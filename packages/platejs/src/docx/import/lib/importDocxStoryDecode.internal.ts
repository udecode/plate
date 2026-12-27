import {
  type Descendant,
  isTextNode,
  type ElementNode as EditorElement,
  isElementNode,
  type Path,
  type Point,
} from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import type {
  DocxImportBlock,
  DocxImportBlockProps,
  DocxImportInline,
} from '../../internal/docxMappingTypes.internal';
import type { AuthoredMark } from '../../internal/plateAdapter.internal';
import {
  decodeSingleWordBlock,
  applyDocxBlockProps,
} from './importDocxBlockDecode.internal';
import { createDocxFormatReporter } from './importDocxHelpers.internal';
import {
  decodeWordInlines as decodeWordInlinesWithCtx,
  type InlineDecodeContext,
} from './importDocxInlineDecode.internal';
import { createStoryRevisionHelper } from './importDocxReviewDecode.internal';
import type {
  DecodeDocxNode,
  DocxStoryDecodeOptions,
  DocxStoryTargetContext,
} from './importDocxTypes.internal';
import type {
  WordBlockNode,
  WordInlineNode,
  ActiveWordRevision,
} from './readWordTypes';
import type { DecodedStoryResult } from './reviewRestore';

type StoryCommentAnchor = {
  id: string;
  kind: 'end' | 'ref' | 'start';
  offset: number;
};

export type StoryAnchorState = Readonly<{
  addAnchor: (leaf: Descendant, anchor: StoryCommentAnchor) => void;
  attachVoidBlockComments: (
    decoded: Descendant | readonly Descendant[],
    commentStarts?: readonly string[],
    commentEnds?: readonly string[]
  ) => void;
  commentAnchorsByNode: WeakMap<Descendant, StoryCommentAnchor[]>;
  findFirstTextLeaf: (node: Descendant) => Descendant | undefined;
  findLastTextLeaf: (node: Descendant) => Descendant | undefined;
  flushPendingStartsOnto: (leaf: Descendant, offset?: number) => void;
  pendingStarts: string[];
}>;

const createStoryAnchorState = (): StoryAnchorState => {
  const commentAnchorsByNode = new WeakMap<Descendant, StoryCommentAnchor[]>();
  const pendingStarts: string[] = [];

  const addAnchor = (leaf: Descendant, anchor: StoryCommentAnchor) => {
    const list = commentAnchorsByNode.get(leaf) ?? [];

    list.push(anchor);
    commentAnchorsByNode.set(leaf, list);
  };

  const findFirstTextLeaf = (node: Descendant): Descendant | undefined => {
    if (isTextNode(node)) return node;
    for (const child of node.children) {
      const found = findFirstTextLeaf(child);

      if (found) return found;
    }

    return undefined;
  };

  const findLastTextLeaf = (node: Descendant): Descendant | undefined => {
    if (isTextNode(node)) return node;
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const found = findLastTextLeaf(node.children[i]);

      if (found) return found;
    }

    return undefined;
  };

  const flushPendingStartsOnto = (leaf: Descendant, offset = 0) => {
    while (pendingStarts.length > 0) {
      const id = pendingStarts.shift() as string;

      addAnchor(leaf, { id, kind: 'start', offset });
    }
  };

  const attachVoidBlockComments = (
    decoded: Descendant | readonly Descendant[],
    commentStarts?: readonly string[],
    commentEnds?: readonly string[]
  ) => {
    const nodes = Array.isArray(decoded) ? decoded : [decoded];
    const firstLeaf = nodes
      .map((node) => findFirstTextLeaf(node as Descendant))
      .find(Boolean);

    if (!firstLeaf) return;
    flushPendingStartsOnto(firstLeaf);
    for (const id of commentStarts ?? []) {
      addAnchor(firstLeaf, { id, kind: 'start', offset: 0 });
    }
    for (const id of commentEnds ?? []) {
      addAnchor(firstLeaf, { id, kind: 'end', offset: 0 });
    }
  };

  return {
    addAnchor,
    attachVoidBlockComments,
    commentAnchorsByNode,
    findFirstTextLeaf,
    findLastTextLeaf,
    flushPendingStartsOnto,
    pendingStarts,
  };
};

export const collectTocComments = (
  anchors: StoryAnchorState,
  firstLeaf: Descendant,
  items: readonly WordBlockNode[]
): void => {
  const walkInlines = (inlines: readonly WordInlineNode[]) => {
    for (const inline of inlines) {
      if (inline.kind === 'commentStart') {
        anchors.addAnchor(firstLeaf, {
          id: inline.id,
          kind: 'start',
          offset: 0,
        });
      } else if (inline.kind === 'commentEnd') {
        anchors.addAnchor(firstLeaf, {
          id: inline.id,
          kind: 'end',
          offset: 0,
        });
      } else if (inline.kind === 'link') {
        walkInlines(inline.children);
      }
    }
  };

  for (const item of items) {
    if (
      item.kind === 'paragraph' ||
      item.kind === 'heading' ||
      item.kind === 'codeBlock'
    ) {
      walkInlines(item.children);
    } else if (item.kind === 'blockquote' || item.kind === 'toc') {
      collectTocComments(anchors, firstLeaf, item.children);
    }
  }
};

export const consumeFieldInventoryStarts = (
  consumedInventoryStarts: Set<number>,
  items: readonly WordInlineNode[]
): void => {
  for (const item of items) {
    if (item.kind === 'wordField' && item.inventoryStarts) {
      for (const start of item.inventoryStarts) {
        consumedInventoryStarts.add(start);
      }
    } else if (item.kind === 'link') {
      consumeFieldInventoryStarts(consumedInventoryStarts, item.children);
    }
  }
};

export const decodeDocxStory = (
  target: DocxStoryTargetContext,
  blocks: readonly WordBlockNode[],
  options: DocxStoryDecodeOptions
): DecodedStoryResult => {
  const {
    consumedInventoryStarts,
    diagnostics,
    droppedProperties,
    isCommentsStory = false,
    mode,
    part,
    revisions,
    selectedRevisionIds,
  } = options;
  const {
    defaultBlockType,
    editorSchema,
    readFormatContext,
    tryDecodeElement,
  } = target;

  const anchors = createStoryAnchorState();
  const bindingIdsByBlock = new Map<Descendant, readonly string[]>();
  const { makeReport, recordDroppedProp } = createDocxFormatReporter(
    diagnostics,
    droppedProperties,
    part
  );
  const revisionHelper = createStoryRevisionHelper(
    mode,
    revisions,
    selectedRevisionIds
  );
  const { isVisible, revisionsById, withAuthored } = revisionHelper;

  const applyBlockProps = (
    node: Descendant,
    props: DocxImportBlockProps | undefined
  ): Descendant =>
    applyDocxBlockProps(target, makeReport, recordDroppedProp, node, props);

  const decodeNode: DecodeDocxNode = (node, nodeOptions) =>
    tryDecodeElement(
      node.kind,
      (decoder) =>
        decoder.decode({
          ...readFormatContext(decoder.owner),
          decodeBlocks:
            nodeOptions?.decodeBlocks ?? ((items) => decodeIrBlocks(items)),
          decodeInlines:
            nodeOptions?.decodeInlines ?? ((items) => decodeIrInlines(items)),
          node,
          report: nodeOptions?.report ?? makeReport(),
        }),
      nodeOptions?.predicate
    );

  const inlineCtx: InlineDecodeContext = {
    anchors,
    consumedInventoryStarts,
    decodeNode,
    diagnostics,
    isCommentsStory,
    makeReport,
    mode,
    part,
    recordDroppedProp,
    revisionHelper,
    selectedRevisionIds,
    target,
  };

  const decodeWordInlines = (
    inlines: readonly WordInlineNode[]
  ): Descendant[] => decodeWordInlinesWithCtx(inlineCtx, inlines);

  const decodeIrInlines = (
    inlines: readonly DocxImportInline[]
  ): Descendant[] => decodeWordInlinesWithCtx(inlineCtx, inlines);

  const decodeIrBlocks = (items: readonly DocxImportBlock[]): Descendant[] => {
    const out: Descendant[] = [];

    for (const block of items) {
      const match = decodeNode(block);

      if (match) {
        if (match.decoded) {
          const list = Array.isArray(match.decoded)
            ? match.decoded
            : [match.decoded];
          const props = 'props' in block ? block.props : undefined;
          const withProps = props
            ? list.map((item) =>
                isElementNode(item) ? applyBlockProps(item, props) : item
              )
            : list;

          out.push(...withProps);
        }
        continue;
      }
      if (
        block.kind === 'paragraph' ||
        block.kind === 'heading' ||
        block.kind === 'codeBlock'
      ) {
        const children = decodeIrInlines(block.children);
        const fallback: Descendant = {
          children: children.length > 0 ? children : [{ text: '' }],
          type: defaultBlockType,
        };

        out.push(
          block.props ? applyBlockProps(fallback, block.props) : fallback
        );
      } else if (
        block.kind === 'blockquote' ||
        block.kind === 'toc' ||
        block.kind === 'footnoteDefinition'
      ) {
        out.push(...decodeIrBlocks(block.children));
      }
    }

    return out;
  };

  const topLevelRanges: Array<{ end: number; start: number }> = [];

  const isInlineBearingBlock = (node: Descendant): node is EditorElement =>
    isElementNode(node) &&
    !editorSchema.isVoid(node) &&
    !editorSchema.isObject(node) &&
    (node.children.length === 0 ||
      node.children.every((c) => isTextNode(c) || editorSchema.isInline(c)));

  const decodeWordBlocks = (
    wordBlocks: readonly WordBlockNode[],
    topLevel: boolean
  ): Descendant[] => {
    const out: Descendant[] = [];
    let mergedLastBlockIntoPrev = false;
    let pendingBreak:
      | Readonly<{
          mode: 'delete' | 'insert';
          revision: ActiveWordRevision;
        }>
      | undefined;

    const attachAuthoredMark = (
      index: number,
      mark: AuthoredMark
    ): Descendant => {
      const current = out[index];
      const existing =
        'authored' in current && Array.isArray(current.authored)
          ? current.authored
          : [];
      const next = {
        ...current,
        authored: [...existing, mark],
      } as Descendant;
      const ids = bindingIdsByBlock.get(current);

      if (ids) bindingIdsByBlock.set(next, ids);
      out[index] = next;

      return next;
    };

    const pushDecoded = (
      decoded: Descendant | readonly Descendant[],
      block: WordBlockNode
    ): Descendant[] => {
      const list = Array.isArray(decoded) ? decoded : [decoded];
      const pushed: Descendant[] = [];

      for (const item of list) {
        const withProps =
          'props' in block ? applyBlockProps(item, block.props) : item;
        const withRev = withAuthored(withProps, block.revisions);

        if (topLevel && block.bindingIds?.length) {
          bindingIdsByBlock.set(withRev, block.bindingIds);
        }
        out.push(withRev);
        pushed.push(withRev);
      }

      if (pendingBreak && pushed.length > 0 && out.length > pushed.length) {
        const prevIdx = out.length - pushed.length - 1;
        const prevNode = out[prevIdx];
        const currNode = pushed[0];

        if (isInlineBearingBlock(prevNode) && isInlineBearingBlock(currNode)) {
          if (mode === 'proposed' && pendingBreak.mode === 'delete') {
            const merged = {
              ...prevNode,
              children: [...prevNode.children, ...currNode.children],
            } as Descendant;
            const prevIds = bindingIdsByBlock.get(prevNode) ?? [];
            const currIds = bindingIdsByBlock.get(currNode) ?? [];
            const combinedIds = [...new Set([...prevIds, ...currIds])];

            if (combinedIds.length > 0) {
              bindingIdsByBlock.set(merged, combinedIds);
            }
            out[prevIdx] = merged;
            out.splice(prevIdx + 1, 1);
            pushed[0] = merged;
            mergedLastBlockIntoPrev = true;
          } else if (mode === 'review') {
            const rev = revisionsById.get(pendingBreak.revision.id);

            if (rev) {
              const changeId = `docx-${rev.id}`;
              const base = {
                at: rev.createdAt,
                author: rev.authorId,
                change: changeId,
                key: changeId,
              };

              if (pendingBreak.mode === 'delete') {
                pushed[0] = attachAuthoredMark(prevIdx + 1, {
                  ...base,
                  kind: 'join',
                });
              } else {
                attachAuthoredMark(prevIdx, {
                  ...base,
                  kind: 'end',
                } as unknown as AuthoredMark);
                pushed[0] = attachAuthoredMark(prevIdx + 1, {
                  ...base,
                  gave: {},
                  kind: 'split',
                });
              }
            }
          }
        } else {
          diagnostics.push(
            docxLossyContent({
              feature: 'tracked-revision',
              message:
                'DOCX paragraph-break tracked revision adjacent to a non-paragraph block could not be preserved losslessly.',
              part,
            })
          );
        }
      }
      pendingBreak =
        block.kind === 'paragraph' || block.kind === 'heading'
          ? block.paragraphBreak
          : undefined;

      return pushed;
    };

    const blockCtx = {
      anchors,
      applyBlockProps,
      blockFormatCtx: {
        applyBlockProps,
        decodeNode,
        defaultBlockType,
        mode,
        revisionHelper,
        selectedRevisionIds,
      },
      consumedInventoryStarts,
      decodeIrBlocks,
      decodeIrInlines,
      decodeNode,
      decodeWordBlocks,
      decodeWordInlines,
      diagnostics,
      makeReport,
      mode,
      part,
      pushDecoded,
      revisionHelper,
      selectedRevisionIds,
      target,
    };

    let pendingBlockOutStart = -1;
    const flushTopLevelBlockRange = () => {
      if (!topLevel || pendingBlockOutStart < 0) return;
      topLevelRanges.push({
        end: out.length,
        start:
          mergedLastBlockIntoPrev && pendingBlockOutStart > 0
            ? pendingBlockOutStart - 1
            : pendingBlockOutStart,
      });
      pendingBlockOutStart = -1;
      mergedLastBlockIntoPrev = false;
    };

    for (const block of wordBlocks) {
      flushTopLevelBlockRange();
      pendingBlockOutStart = out.length;
      mergedLastBlockIntoPrev = false;
      if (!isVisible(block.revisions)) continue;
      decodeSingleWordBlock(blockCtx, block);
    }
    flushTopLevelBlockRange();

    return out;
  };

  const decodedNodes = decodeWordBlocks(blocks, true);
  const endpoints = new Map<
    string,
    { end?: Point; ref?: Point; start?: Point }
  >();

  const collectEndpoints = (items: readonly Descendant[], parentPath: Path) => {
    items.forEach((node, index) => {
      const path = [...parentPath, index];
      const nodeAnchors = anchors.commentAnchorsByNode.get(node);

      if (nodeAnchors) {
        for (const anchor of nodeAnchors) {
          const entry = endpoints.get(anchor.id) ?? {};

          entry[anchor.kind] = { offset: anchor.offset, path };
          endpoints.set(anchor.id, entry);
        }
      }
      if (isElementNode(node)) {
        collectEndpoints(node.children, path);
      }
    });
  };

  collectEndpoints(decodedNodes, []);

  return {
    bindingIdsByBlock,
    endpoints,
    nodeRangeByBlock: topLevelRanges,
    nodes: decodedNodes,
  };
};
