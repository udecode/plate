import React, { type CSSProperties, type ReactNode, type Ref } from 'react';

import type { Path, Text as TextNode } from '../..';
import {
  formatDOMStringText,
  isTrailingDisplayNewline,
} from '../../dom/plugin/dom-text-display';
import { isElementFactoryRenderer } from '../../internal/dom-text-sync';
import {
  getDecorationSliceIdentity,
  type DecorationSlice,
} from '../decoration-source';
import { useEditorComposing } from '../hooks/use-editor-composing';
import type { RenderLeafProps, RenderPlaceholderProps } from './editable-text';
import { EditorLeaf } from './plite-leaf';
import {
  getPlitePlaceholderStyle,
  type PlaceholderIntrinsicTag,
  EditorPlaceholder,
} from './plite-placeholder';
import { ZeroWidthString } from './zero-width-string';

const PLACEHOLDER_CONTAINER_STYLE: CSSProperties = {
  display: 'inline-block',
  maxWidth: '100%',
  verticalAlign: 'top',
  width: '100%',
};

const PLACEHOLDER_ANCHOR_STYLE: CSSProperties = {
  display: 'inline-block',
  maxWidth: '100%',
  position: 'relative',
  verticalAlign: 'top',
  width: '100%',
};

export type EditableTextPart = {
  decorations: readonly DecorationSlice[];
  end: number;
  identity: string;
  marks: Omit<TextNode, 'text'>;
  start: number;
  text: string;
};

export type ZeroWidthOptions = {
  includeSentinel?: boolean;
  isLineBreak?: boolean;
  isMarkPlaceholder?: boolean;
  isVoid?: boolean;
  length?: number;
};

type EmptyTextOptions = {
  placeholder?: ReactNode;
  placeholderAs?: PlaceholderIntrinsicTag;
  placeholderDir?: 'rtl';
  placeholderRef?: React.RefCallback<HTMLElement>;
  placeholderStyle?: CSSProperties;
  zeroWidth?: ZeroWidthOptions;
};

type TextLeaf = {
  isTrailing: boolean;
  leafPosition?: RenderLeafProps['leafPosition'];
  segment: EditableTextPart;
};

export const sameMarks = (
  left: Omit<TextNode, 'text'>,
  right: Omit<TextNode, 'text'>
) => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) =>
      Object.is(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key]
      )
    )
  );
};

export const samePath = (left: Path | null, right: Path | null) =>
  left === right ||
  (left != null &&
    right != null &&
    left.length === right.length &&
    left.every((part, index) => part === right[index]));

export const sameZeroWidth = (
  left: ZeroWidthOptions | undefined,
  right: ZeroWidthOptions | undefined
) =>
  left === right ||
  (left != null &&
    right != null &&
    left.includeSentinel === right.includeSentinel &&
    left.isLineBreak === right.isLineBreak &&
    left.isMarkPlaceholder === right.isMarkPlaceholder &&
    left.isVoid === right.isVoid &&
    left.length === right.length);

export const RenderCallback = <TProps,>({
  props,
  render,
}: {
  props: TProps;
  render: (props: TProps) => ReactNode;
}) => render(props);

const PlaceholderHiddenWhileComposing = ({
  as,
  children,
  dir,
  ref,
  renderPlaceholder,
  style,
}: {
  as?: PlaceholderIntrinsicTag;
  children: ReactNode;
  dir?: 'rtl';
  ref?: React.RefCallback<HTMLElement>;
  renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
  style?: CSSProperties;
}) => {
  const composing = useEditorComposing();
  const shownStyle = composing
    ? { ...style, visibility: 'hidden' as const }
    : style;

  if (!renderPlaceholder) {
    return (
      <EditorPlaceholder as={as} dir={dir} ref={ref} style={shownStyle}>
        {children}
      </EditorPlaceholder>
    );
  }

  const attributes = {
    'aria-hidden': true as const,
    'data-editor-placeholder': true as const,
    contentEditable: false as const,
    dir,
    ref: ref ?? (() => {}),
    style: getPlitePlaceholderStyle(shownStyle),
  };

  return (
    <RenderCallback
      props={{ attributes, children }}
      render={renderPlaceholder}
    />
  );
};

const getLeafAttributes = (leafPosition?: RenderLeafProps['leafPosition']) => ({
  'data-editor-leaf': true as const,
  'data-editor-leaf-end': leafPosition?.end,
  'data-editor-leaf-start': leafPosition?.start,
});

export const toTextLeaves = (
  segments: readonly EditableTextPart[],
  isLast: boolean
): TextLeaf[] =>
  segments.map((segment, index) => ({
    isTrailing: isTrailingDisplayNewline(
      segment.text,
      index === segments.length - 1,
      isLast
    ),
    leafPosition:
      segments.length > 1
        ? {
            end: segment.end,
            isFirst: index === 0 ? (true as const) : undefined,
            isLast: index === segments.length - 1 ? (true as const) : undefined,
            start: segment.start,
          }
        : undefined,
    segment,
  }));

export const renderTextLeaf = ({
  leaf: { isTrailing, leafPosition, segment },
  path,
  readRef,
  renderLeaf,
  text,
}: {
  leaf: TextLeaf;
  path?: Path;
  readRef?: Ref<HTMLSpanElement>;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  text: Omit<TextNode, 'text'>;
}) => {
  const innermostDecoration = segment.decorations.at(-1);
  let content: ReactNode =
    segment.text.length === 0 ? (
      <ZeroWidthString isMarkPlaceholder />
    ) : innermostDecoration ? (
      <span
        {...innermostDecoration.attributes}
        data-editor-length={isTrailing ? segment.text.length : undefined}
        data-editor-string
        ref={readRef}
      >
        {formatDOMStringText(segment.text, isTrailing)}
      </span>
    ) : (
      <span
        data-editor-length={isTrailing ? segment.text.length : undefined}
        data-editor-string
        ref={readRef}
      >
        {formatDOMStringText(segment.text, isTrailing)}
      </span>
    );
  const wrapperCount =
    segment.decorations.length - (innermostDecoration ? 1 : 0);

  for (let index = wrapperCount - 1; index >= 0; index--) {
    const decoration = segment.decorations[index];

    content = (
      <span
        key={getDecorationSliceIdentity(decoration)}
        {...decoration.attributes}
      >
        {content}
      </span>
    );
  }
  const attributes = getLeafAttributes(leafPosition);

  if (renderLeaf) {
    const leafProps: RenderLeafProps = {
      attributes,
      children: content,
      leaf: segment.marks,
      leafPosition,
      path,
      text,
    };

    return isElementFactoryRenderer(renderLeaf) ? (
      renderLeaf(leafProps)
    ) : (
      <RenderCallback props={leafProps} render={renderLeaf} />
    );
  }

  return <EditorLeaf attributes={attributes}>{content}</EditorLeaf>;
};

export const renderEmptyTextLeaf = ({
  empty,
  path,
  renderLeaf,
  renderPlaceholder,
  text,
}: {
  empty: EmptyTextOptions;
  path?: Path;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
  text: Omit<TextNode, 'text'>;
}) => {
  const placeholderNode = empty.placeholder ? (
    <PlaceholderHiddenWhileComposing
      as={empty.placeholderAs}
      dir={empty.placeholderDir}
      ref={empty.placeholderRef}
      renderPlaceholder={renderPlaceholder}
      style={empty.placeholderStyle}
    >
      {empty.placeholder}
    </PlaceholderHiddenWhileComposing>
  ) : null;
  const zeroWidthString = (
    <ZeroWidthString
      includeSentinel={empty.zeroWidth?.includeSentinel}
      isLineBreak={empty.zeroWidth?.isLineBreak}
      isMarkPlaceholder={empty.zeroWidth?.isMarkPlaceholder}
      isVoid={empty.zeroWidth?.isVoid}
      length={empty.zeroWidth?.length}
    />
  );
  const content = placeholderNode ? (
    <span
      data-editor-placeholder-container="true"
      style={PLACEHOLDER_CONTAINER_STYLE}
    >
      <span
        data-editor-placeholder-anchor="true"
        style={PLACEHOLDER_ANCHOR_STYLE}
      >
        {zeroWidthString}
        {placeholderNode}
      </span>
    </span>
  ) : (
    zeroWidthString
  );

  if (renderLeaf) {
    const leafProps: RenderLeafProps = {
      attributes: getLeafAttributes(),
      children: content,
      leaf: text,
      path,
      text,
    };

    return isElementFactoryRenderer(renderLeaf) ? (
      <React.Fragment key="empty">{renderLeaf(leafProps)}</React.Fragment>
    ) : (
      <RenderCallback key="empty" props={leafProps} render={renderLeaf} />
    );
  }

  return <EditorLeaf key="empty">{content}</EditorLeaf>;
};
