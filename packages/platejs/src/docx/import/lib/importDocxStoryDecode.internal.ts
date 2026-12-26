import {
  type Descendant,
  type ElementNode as EditorElement,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../../../core';
import {
  docxLossyContent,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxImportBlock,
  DocxImportBlockProps,
  DocxImportInline,
} from '../../internal/docxMappingTypes.internal';
import type { AuthoredMark } from '../../internal/plateAdapter.internal';
import { createDocxFormatReporter } from './importDocxHelpers.internal';
import {
  applyDocxBlockProps,
  createStoryAnchorState,
  decodeIrInlines as decodeIrInlinesWithCtx,
  decodeWordInlines as decodeWordInlinesWithCtx,
  type InlineDecodeContext,
  toDocxImportInlines,
} from './importDocxInlineDecode.internal';
import {
  applyBlockFormatRevision,
  createStoryRevisionHelper,
  decodeWordTableBlock,
} from './importDocxReviewDecode.internal';
import type {
  DecodeDocxNode,
  DocxStoryDecodeOptions,
  DocxStoryTargetContext,
} from './importDocxTypes.internal';
import type {
  ActiveWordRevision,
  WordBlockNode,
  WordInlineNode,
} from './readWordDocument';
import type { DecodedStoryResult } from './reviewRestore';
import type { ElementDecoderEntry } from './verifyRestoredReview';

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
    compiled,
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
  ): Descendant[] => decodeIrInlinesWithCtx(inlineCtx, inlines);

  const topLevelRanges: Array<{ end: number; start: number }> = [];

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

    const isInlineBearingBlock = (node: Descendant): node is EditorElement =>
      isElementNode(node) &&
      !editorSchema.isVoid(node) &&
      !editorSchema.isObject(node) &&
      (node.children.length === 0 ||
        node.children.every((c) => isTextNode(c) || editorSchema.isInline(c)));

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
          block.kind === 'paragraph' ||
          block.kind === 'heading' ||
          block.kind === 'blockquote' ||
          block.kind === 'blockEquation' ||
          block.kind === 'blockImage' ||
          block.kind === 'codeBlock'
            ? applyBlockProps(item, block.props)
            : item;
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

              if (pendingBreak.mode === 'delete') {
                pushed[0] = attachAuthoredMark(prevIdx + 1, {
                  at: rev.createdAt,
                  author: rev.authorId,
                  change: changeId,
                  key: changeId,
                  kind: 'join',
                });
              } else {
                attachAuthoredMark(prevIdx, {
                  at: rev.createdAt,
                  author: rev.authorId,
                  change: changeId,
                  key: changeId,
                  kind: 'end',
                } as unknown as AuthoredMark);
                pushed[0] = attachAuthoredMark(prevIdx + 1, {
                  at: rev.createdAt,
                  author: rev.authorId,
                  change: changeId,
                  gave: {},
                  key: changeId,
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

    const blockFormatCtx = {
      applyBlockProps,
      decodeNode,
      defaultBlockType,
      mode,
      revisionHelper,
      selectedRevisionIds,
    };

    let pendingBlockOutStart = -1;
    const flushTopLevelBlockRange = () => {
      if (!topLevel || pendingBlockOutStart < 0) return;
      if (mergedLastBlockIntoPrev && pendingBlockOutStart > 0) {
        topLevelRanges.push({
          end: out.length,
          start: pendingBlockOutStart - 1,
        });
      } else {
        topLevelRanges.push({
          end: out.length,
          start: pendingBlockOutStart,
        });
      }
      pendingBlockOutStart = -1;
      mergedLastBlockIntoPrev = false;
    };

    for (const block of wordBlocks) {
      flushTopLevelBlockRange();
      pendingBlockOutStart = out.length;
      mergedLastBlockIntoPrev = false;
      if (!isVisible(block.revisions)) continue;

      if (block.kind === 'paragraph' || block.kind === 'heading') {
        const isHeading = block.kind === 'heading';
        const irChildren = toDocxImportInlines(isVisible, block.children);
        let decodedChildren: Descendant[] | undefined;
        const getChildren = () => {
          decodedChildren ??= decodeWordInlines(block.children);

          return decodedChildren;
        };
        const match = decodeNode(
          isHeading
            ? {
                children: irChildren,
                kind: 'heading',
                level: block.level,
                ...(block.props ? { props: block.props } : {}),
              }
            : {
                children: irChildren,
                kind: 'paragraph',
                ...(block.props ? { props: block.props } : {}),
              },
          {
            decodeInlines: (items) =>
              items === irChildren ? getChildren() : decodeIrInlines(items),
          }
        );

        if (match) {
          if (consumedInventoryStarts && decodedChildren === undefined) {
            const consumeFieldStarts = (items: readonly WordInlineNode[]) => {
              for (const item of items) {
                if (item.kind === 'wordField' && item.inventoryStarts) {
                  for (const start of item.inventoryStarts) {
                    consumedInventoryStarts.add(start);
                  }
                } else if (item.kind === 'link') {
                  consumeFieldStarts(item.children);
                }
              }
            };

            consumeFieldStarts(block.children);
          }
          if (match.decoded) {
            if (block.formatRevision) {
              pushDecoded(
                applyBlockFormatRevision(blockFormatCtx, match.decoded, block),
                { ...block, props: undefined }
              );
            } else {
              pushDecoded(match.decoded, block);
            }
          }
          continue;
        }
        const children = getChildren();

        if (isHeading) {
          diagnostics.push(
            docxUnsupportedContent({
              action: 'unwrapped',
              feature: 'heading',
              impact: 'lossy',
              message:
                'DOCX heading was unwrapped because no heading plugin is installed.',
              part,
            })
          );
        }
        if (block.formatRevision) {
          pushDecoded(
            applyBlockFormatRevision(
              blockFormatCtx,
              { children, type: defaultBlockType },
              block
            ),
            { ...block, props: undefined }
          );
        } else {
          pushDecoded({ children, type: defaultBlockType }, block);
        }
        continue;
      }

      if (block.kind === 'blockquote') {
        const childBlocks = decodeWordBlocks(block.children, false);
        const match = decodeNode(
          {
            children: [],
            kind: 'blockquote',
            ...(block.props ? { props: block.props } : {}),
          },
          { decodeBlocks: () => childBlocks }
        );

        if (match) {
          if (match.decoded) {
            pushDecoded(match.decoded, block);
          }
          continue;
        }
        diagnostics.push(
          docxUnsupportedContent({
            action: 'unwrapped',
            feature: 'quote',
            impact: 'lossy',
            message:
              'DOCX blockquote was unwrapped because no blockquote plugin is installed.',
            part,
          })
        );
        pushDecoded(childBlocks, block);
        continue;
      }

      if (block.kind === 'horizontalRule') {
        const match = decodeNode({ kind: 'horizontalRule' });

        if (match) {
          if (match.decoded) {
            const pushed = pushDecoded(match.decoded, block);

            anchors.attachVoidBlockComments(
              pushed,
              block.commentStarts,
              block.commentEnds
            );
          }
          continue;
        }
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'horizontal-rule',
            impact: 'lossy',
            message:
              'DOCX horizontal rule was dropped because no horizontal rule plugin is installed.',
            part,
          })
        );
        continue;
      }

      if (block.kind === 'blockEquation') {
        const blockEquationAllowsList = (decoder: ElementDecoderEntry) => {
          if (block.props?.list === undefined) return true;
          const allowedProps = compiled.properties.elementAllowedByType.get(
            decoder.targetType
          );
          const listTypePropIds =
            compiled.properties.lookup.element.exact.get('listType');

          return Boolean(
            allowedProps &&
            listTypePropIds &&
            listTypePropIds.some((id) => allowedProps.has(id))
          );
        };
        const blockMatch = decodeNode(
          { kind: 'blockEquation', latex: block.latex },
          { predicate: blockEquationAllowsList }
        );

        if (blockMatch) {
          if (blockMatch.decoded) {
            const pushed = pushDecoded(blockMatch.decoded, block);

            anchors.attachVoidBlockComments(
              pushed,
              block.commentStarts,
              block.commentEnds
            );
          }
          continue;
        }
        const inlineMatch = decodeNode({
          kind: 'inlineEquation',
          latex: block.latex,
        });

        if (inlineMatch) {
          if (inlineMatch.decoded) {
            const items = Array.isArray(inlineMatch.decoded)
              ? inlineMatch.decoded
              : [inlineMatch.decoded];

            pushDecoded({ children: items, type: defaultBlockType }, block);
          }
          continue;
        }
        pushDecoded(
          {
            children: [{ text: block.latex }],
            type: defaultBlockType,
          },
          block
        );
        continue;
      }

      if (block.kind === 'table') {
        const tableDecoded = decodeWordTableBlock(
          {
            decodeIrBlocks,
            decodeIrInlines,
            decodeWordBlocks,
            diagnostics,
            makeReport,
            mode,
            part,
            revisionHelper,
            selectedRevisionIds,
            target,
          },
          block
        );

        if (tableDecoded !== null) {
          pushDecoded(tableDecoded, block);
        }
        continue;
      }

      if (block.kind === 'blockImage') {
        const match = tryDecodeElement('blockImage', (decoder) =>
          decoder.decode({
            ...readFormatContext(decoder.owner),
            decodeBlocks: (b) => decodeIrBlocks(b),
            decodeInlines: (i) => decodeIrInlines(i),
            node: {
              ...(block.alt ? { alt: block.alt } : {}),
              ...(block.heightPx === undefined
                ? {}
                : { heightPx: block.heightPx }),
              kind: 'blockImage',
              ...(block.props ? { props: block.props } : {}),
              url: block.url,
              ...(block.widthPx === undefined
                ? {}
                : { widthPx: block.widthPx }),
            },
            report: makeReport(),
          })
        );

        if (match) {
          if (match.decoded) {
            const pushed = pushDecoded(match.decoded, block);

            anchors.attachVoidBlockComments(
              pushed,
              block.commentStarts,
              block.commentEnds
            );
          }
          continue;
        }
        diagnostics.push(
          docxResourceOmitted({
            feature: 'image',
            impact: 'lossy',
            message:
              'DOCX embedded image was omitted because no image plugin is installed.',
            part,
          })
        );
        continue;
      }

      if (block.kind === 'codeBlock') {
        const children = decodeWordInlines(block.children);
        const match = decodeNode(
          {
            children: [],
            kind: 'codeBlock',
            ...(block.props ? { props: block.props } : {}),
          },
          { decodeInlines: () => children }
        );

        if (match) {
          if (match.decoded) {
            pushDecoded(match.decoded, block);
          }
          continue;
        }
        diagnostics.push(
          docxUnsupportedContent({
            action: 'unwrapped',
            feature: 'code-block',
            impact: 'lossy',
            message:
              'DOCX code block was unwrapped because no code block plugin is installed.',
            part,
          })
        );
        pushDecoded({ children, type: defaultBlockType }, block);
        continue;
      }

      if (block.kind === 'toc') {
        const marker: DocxImportBlock[] = [];
        let decodedChildren: Descendant[] | undefined;
        const getTocChildren = () => {
          if (!decodedChildren) {
            decodedChildren = decodeWordBlocks(block.children, false);
          }

          return decodedChildren;
        };
        const match = tryDecodeElement('toc', (decoder) =>
          decoder.decode({
            ...readFormatContext(decoder.owner),
            decodeBlocks: (b) =>
              b === marker ? getTocChildren() : decodeIrBlocks(b),
            decodeInlines: (i) => decodeIrInlines(i),
            node: {
              ...(block.captionCategory !== undefined
                ? { captionCategory: block.captionCategory }
                : {}),
              children: marker,
              kind: 'toc',
            },
            report: makeReport(),
          })
        );

        if (match) {
          if (match.decoded) {
            const pushed = pushDecoded(match.decoded, block);
            const firstLeaf = pushed
              .map((node) => anchors.findFirstTextLeaf(node))
              .find(Boolean);

            if (firstLeaf) {
              anchors.flushPendingStartsOnto(firstLeaf);
              const collectTocComments = (items: readonly WordBlockNode[]) => {
                for (const item of items) {
                  if (
                    item.kind === 'paragraph' ||
                    item.kind === 'heading' ||
                    item.kind === 'codeBlock'
                  ) {
                    const walkInlines = (
                      inlines: readonly WordInlineNode[]
                    ) => {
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

                    walkInlines(item.children);
                  } else if (
                    item.kind === 'blockquote' ||
                    item.kind === 'toc'
                  ) {
                    collectTocComments(item.children);
                  }
                }
              };

              collectTocComments(block.children);
            }
          }
          continue;
        }
        diagnostics.push(
          docxUnsupportedContent({
            action: 'unwrapped',
            feature: block.captionCategory ? 'field-instruction' : 'toc',
            impact: 'lossy',
            message: block.captionCategory
              ? `DOCX table of captions ("${block.captionCategory}") was unwrapped because no caption table plugin is installed.`
              : 'DOCX table of contents was unwrapped because no TOC plugin is installed.',
            part,
          })
        );
        pushDecoded(decodeWordBlocks(block.children, false), block);
      }
    }
    flushTopLevelBlockRange();

    return out;
  };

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
