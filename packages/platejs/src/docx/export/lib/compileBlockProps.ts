import type { ElementNode, Path } from '../../../core';
import type {
  DocxBlockProps,
  DocxFormatDiagnosticInput,
} from '../../internal/docxMappingTypes.internal';
import type {
  CompiledParagraph,
  DocxListItem,
  PendingBlock,
} from './compileAstTypes';
import {
  copyDefinedKeys,
  mergeBlockProps,
  SHARED_BLOCK_PROP_KEYS,
} from './compileStoryHelpers';
import type { StoryCompileState } from './compileStoryRuntime';
import type { DocxRevision, ParagraphBreakRevision } from './reviewProjection';

const PREVIOUS_PROP_PAIRS = [
  ['align', 'previousAlign'],
  ['firstLineIndentPx', 'previousFirstLineIndentPx'],
  ['indentEndPx', 'previousIndentEndPx'],
  ['indentPx', 'previousIndentPx'],
  ['lineHeight', 'previousLineHeight'],
  ['spaceAfterPx', 'previousSpaceAfterPx'],
  ['spaceBeforePx', 'previousSpaceBeforePx'],
] as const;

export const collectElementProperties = (
  state: StoryCompileState,
  pushFormatDiagnostic: (
    input: DocxFormatDiagnosticInput,
    root: string,
    path: Path
  ) => void,
  element: ElementNode,
  root: string,
  path: Path
): DocxBlockProps => {
  const { bumpDropped, droppedPropertyCounts, formats, readFormatContext } =
    state;
  let props: DocxBlockProps = {};

  for (const [property, encoders] of formats.propertyEncoders) {
    const value = element[property];

    if (value === undefined) continue;
    for (const entry of encoders) {
      const formatContext = readFormatContext(root, entry.owner);
      const encoded = entry.encode({
        ...formatContext,
        key: property,
        node: element,
        report: (input: DocxFormatDiagnosticInput) =>
          pushFormatDiagnostic(input, root, path),
        value,
      });

      props = mergeBlockProps(props, encoded);
    }
  }

  for (const dropped of formats.propertyDropped) {
    const value = element[dropped.property];

    if (value !== undefined && value !== false) {
      bumpDropped(
        droppedPropertyCounts,
        `${dropped.plugin}:${dropped.property}`,
        dropped.plugin,
        dropped.dropped
      );
    }
  }

  return props;
};

export const applyElementBlockProps = (
  blocks: PendingBlock[],
  props: DocxBlockProps,
  listItem: DocxListItem | undefined,
  structureRevision: DocxRevision | undefined,
  previousListItem?: DocxListItem,
  previousStyle?: CompiledParagraph['previousStyle'],
  previousProps?: DocxBlockProps,
  paragraphBreakRevision?: ParagraphBreakRevision
) => {
  let appliedBookmark = false;

  for (const block of blocks) {
    if (block.kind === 'paragraph') {
      copyDefinedKeys(block, props, SHARED_BLOCK_PROP_KEYS, false);
      if (
        !appliedBookmark &&
        props.bookmark !== undefined &&
        block.namedBookmark === undefined
      ) {
        block.namedBookmark = props.bookmark;
        appliedBookmark = true;
      }
      if (structureRevision && !block.structureRevision) {
        block.structureRevision = structureRevision;
        if (previousListItem) block.previousListItem = previousListItem;
        if (previousStyle) block.previousStyle = previousStyle;
        if (previousProps) {
          for (const [srcKey, destKey] of PREVIOUS_PROP_PAIRS) {
            const val = previousProps[srcKey];

            if (val !== undefined) {
              (block as Record<string, unknown>)[destKey] = val;
            }
          }
        }
      }
    } else if (block.kind === 'blockquote' || block.kind === 'toc') {
      const childProps =
        block.kind === 'toc' || appliedBookmark
          ? { ...props, bookmark: undefined }
          : props;

      applyElementBlockProps(
        block.children,
        childProps,
        undefined,
        structureRevision,
        undefined,
        previousStyle,
        previousProps
      );
      if (block.kind === 'blockquote' && props.bookmark !== undefined) {
        appliedBookmark = true;
      }
    }
  }
  if (paragraphBreakRevision && blocks.length > 0) {
    const last = blocks.at(-1);

    if (last?.kind === 'paragraph') {
      last.paragraphBreakRevision = paragraphBreakRevision;
    } else if (last?.kind === 'blockquote' && last.children.length > 0) {
      const lastInner = last.children.at(-1);

      if (lastInner?.kind === 'paragraph') {
        lastInner.paragraphBreakRevision = paragraphBreakRevision;
      }
    }
  }
  if (listItem && blocks.length > 0) {
    blocks[0].listItem = listItem;
    const isCheckedTask =
      listItem.marker.kind === 'task' &&
      listItem.marker.checked &&
      listItem.marker.strikethrough;

    for (let i = 1; i < blocks.length; i += 1) {
      const b = blocks[i];

      if (isCheckedTask) b.isCheckedTaskContinuation = true;
      if (b.kind === 'paragraph' && b.indentPx === undefined) {
        b.indentPx = (listItem.level + 1) * 24;
      }
    }
  }
};
