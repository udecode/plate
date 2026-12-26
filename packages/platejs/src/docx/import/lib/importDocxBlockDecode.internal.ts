import type { Descendant } from '../../../core';
import {
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxFormatDiagnosticInput,
  DocxImportBlock,
  DocxImportBlockProps,
  DocxImportInline,
} from '../../internal/docxMappingTypes.internal';
import type { DocxDiagnostic } from '../../internal/types';
import { toDocxImportInlines } from './importDocxBlockProps.internal';
import { decodeWordTableBlock } from './importDocxReviewDecode.internal';
import {
  applyBlockFormatRevision,
  type BlockFormatRevisionContext,
  type StoryRevisionHelper,
} from './importDocxRevisionHelper.internal';
import {
  collectTocComments,
  consumeFieldInventoryStarts,
  type StoryAnchorState,
} from './importDocxStoryAnchors.internal';
import type {
  DecodeDocxNode,
  DocxStoryTargetContext,
} from './importDocxTypes.internal';
import type { WordBlockNode, WordInlineNode } from './readWordTypes';
import type { ElementDecoderEntry } from './verifyRestoredReview';

export type WordBlockDecodeContext = Readonly<{
  anchors: StoryAnchorState;
  applyBlockProps: (
    node: Descendant,
    props: DocxImportBlockProps | undefined
  ) => Descendant;
  blockFormatCtx: BlockFormatRevisionContext;
  consumedInventoryStarts?: Set<number>;
  decodeIrBlocks: (items: readonly DocxImportBlock[]) => Descendant[];
  decodeIrInlines: (items: readonly DocxImportInline[]) => Descendant[];
  decodeNode: DecodeDocxNode;
  decodeWordBlocks: (
    blocks: readonly WordBlockNode[],
    topLevel: boolean
  ) => Descendant[];
  decodeWordInlines: (inlines: readonly WordInlineNode[]) => Descendant[];
  diagnostics: DocxDiagnostic[];
  makeReport: () => (input: DocxFormatDiagnosticInput) => void;
  mode: 'proposed' | 'review';
  part: string;
  pushDecoded: (
    decoded: Descendant | readonly Descendant[],
    block: WordBlockNode
  ) => Descendant[];
  revisionHelper: StoryRevisionHelper;
  selectedRevisionIds: ReadonlySet<string>;
  target: DocxStoryTargetContext;
}>;

export const decodeSingleWordBlock = (
  ctx: WordBlockDecodeContext,
  block: WordBlockNode
): void => {
  const {
    anchors,
    blockFormatCtx,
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
  } = ctx;
  const { compiled, defaultBlockType } = target;
  const { isVisible } = revisionHelper;

  const pushUnsupported = (
    action: 'dropped' | 'unwrapped',
    feature: string,
    message: string
  ) => {
    diagnostics.push(
      docxUnsupportedContent({
        action,
        feature,
        impact: 'lossy',
        message,
        part,
      })
    );
  };

  const tryDecodeBlock = (
    irNode: DocxImportBlock,
    options: Readonly<{
      decodeBlocks?: (items: readonly DocxImportBlock[]) => Descendant[];
      decodeInlines?: (items: readonly DocxImportInline[]) => Descendant[];
      onMatched?: () => void;
      onPushed?: (pushed: Descendant[]) => void;
      predicate?: (decoder: ElementDecoderEntry) => boolean;
      push?: (decoded: Descendant | readonly Descendant[]) => Descendant[];
      voidComments?: Readonly<{
        ends?: readonly string[];
        starts?: readonly string[];
      }>;
    }> = {}
  ): boolean => {
    const match = decodeNode(irNode, {
      decodeBlocks: options.decodeBlocks,
      decodeInlines: options.decodeInlines,
      predicate: options.predicate,
    });

    if (!match) return false;
    options.onMatched?.();
    if (match.decoded) {
      const pushed = options.push
        ? options.push(match.decoded)
        : pushDecoded(match.decoded, block);

      if (options.voidComments) {
        anchors.attachVoidBlockComments(
          pushed,
          options.voidComments.starts,
          options.voidComments.ends
        );
      }
      options.onPushed?.(pushed);
    }

    return true;
  };

  if (block.kind === 'paragraph' || block.kind === 'heading') {
    const isHeading = block.kind === 'heading';
    const irChildren = toDocxImportInlines(isVisible, block.children);
    let decodedChildren: Descendant[] | undefined;
    const getChildren = () => {
      decodedChildren ??= decodeWordInlines(block.children);

      return decodedChildren;
    };
    const pushFormatted = (decoded: Descendant | readonly Descendant[]) =>
      block.formatRevision
        ? pushDecoded(
            applyBlockFormatRevision(blockFormatCtx, decoded, block),
            { ...block, props: undefined }
          )
        : pushDecoded(decoded, block);

    const matched = tryDecodeBlock(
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
        onMatched: () => {
          if (consumedInventoryStarts && decodedChildren === undefined) {
            consumeFieldInventoryStarts(
              consumedInventoryStarts,
              block.children
            );
          }
        },
        push: pushFormatted,
      }
    );

    if (matched) return;
    const children = getChildren();

    if (isHeading) {
      pushUnsupported(
        'unwrapped',
        'heading',
        'DOCX heading was unwrapped because no heading plugin is installed.'
      );
    }
    pushFormatted({ children, type: defaultBlockType });

    return;
  }

  if (block.kind === 'blockquote') {
    const childBlocks = decodeWordBlocks(block.children, false);

    if (
      tryDecodeBlock(
        {
          children: [],
          kind: 'blockquote',
          ...(block.props ? { props: block.props } : {}),
        },
        { decodeBlocks: () => childBlocks }
      )
    ) {
      return;
    }
    pushUnsupported(
      'unwrapped',
      'quote',
      'DOCX blockquote was unwrapped because no blockquote plugin is installed.'
    );
    pushDecoded(childBlocks, block);

    return;
  }

  if (block.kind === 'horizontalRule') {
    if (
      tryDecodeBlock(
        { kind: 'horizontalRule' },
        {
          voidComments: {
            ends: block.commentEnds,
            starts: block.commentStarts,
          },
        }
      )
    ) {
      return;
    }
    pushUnsupported(
      'dropped',
      'horizontal-rule',
      'DOCX horizontal rule was dropped because no horizontal rule plugin is installed.'
    );

    return;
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
        allowedProps && listTypePropIds?.some((id) => allowedProps.has(id))
      );
    };

    if (
      tryDecodeBlock(
        { kind: 'blockEquation', latex: block.latex },
        {
          predicate: blockEquationAllowsList,
          voidComments: {
            ends: block.commentEnds,
            starts: block.commentStarts,
          },
        }
      )
    ) {
      return;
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

      return;
    }
    pushDecoded(
      { children: [{ text: block.latex }], type: defaultBlockType },
      block
    );

    return;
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

    if (tableDecoded !== null) pushDecoded(tableDecoded, block);

    return;
  }

  if (block.kind === 'blockImage') {
    if (
      tryDecodeBlock(
        {
          ...(block.alt ? { alt: block.alt } : {}),
          ...(block.heightPx === undefined ? {} : { heightPx: block.heightPx }),
          kind: 'blockImage',
          ...(block.props ? { props: block.props } : {}),
          url: block.url,
          ...(block.widthPx === undefined ? {} : { widthPx: block.widthPx }),
        },
        {
          voidComments: {
            ends: block.commentEnds,
            starts: block.commentStarts,
          },
        }
      )
    ) {
      return;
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

    return;
  }

  if (block.kind === 'codeBlock') {
    const children = decodeWordInlines(block.children);

    if (
      tryDecodeBlock(
        {
          children: [],
          kind: 'codeBlock',
          ...(block.props ? { props: block.props } : {}),
        },
        { decodeInlines: () => children }
      )
    ) {
      return;
    }
    pushUnsupported(
      'unwrapped',
      'code-block',
      'DOCX code block was unwrapped because no code block plugin is installed.'
    );
    pushDecoded({ children, type: defaultBlockType }, block);

    return;
  }

  if (block.kind === 'toc') {
    const marker: DocxImportBlock[] = [];
    let decodedChildren: Descendant[] | undefined;
    const getTocChildren = () => {
      decodedChildren ??= decodeWordBlocks(block.children, false);

      return decodedChildren;
    };

    if (
      tryDecodeBlock(
        {
          ...(block.captionCategory !== undefined
            ? { captionCategory: block.captionCategory }
            : {}),
          children: marker,
          kind: 'toc',
        },
        {
          decodeBlocks: (b) =>
            b === marker ? getTocChildren() : decodeIrBlocks(b),
          onPushed: (pushed) => {
            const firstLeaf = pushed
              .map((node) => anchors.findFirstTextLeaf(node))
              .find(Boolean);

            if (firstLeaf) {
              anchors.flushPendingStartsOnto(firstLeaf);
              collectTocComments(anchors, firstLeaf, block.children);
            }
          },
        }
      )
    ) {
      return;
    }
    pushUnsupported(
      'unwrapped',
      block.captionCategory ? 'field-instruction' : 'toc',
      block.captionCategory
        ? `DOCX table of captions ("${block.captionCategory}") was unwrapped because no caption table plugin is installed.`
        : 'DOCX table of contents was unwrapped because no TOC plugin is installed.'
    );
    pushDecoded(getTocChildren(), block);
  }
};
