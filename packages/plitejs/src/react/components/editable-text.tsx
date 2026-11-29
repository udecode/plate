import React, {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useInsertionEffect,
  useRef,
} from 'react';

import type {
  DecorationAttributes,
  Path,
  NodeKey,
  Text as TextNode,
} from '../..';
import {
  recordSoftLineEnd,
  SOFT_LINE_END,
  SOFT_LINE_FLAG,
} from '../../dom/dom-soft-line-end';
import { usePliteDecorationEntries } from '../decoration-context';
import type { DecorationSlice } from '../decoration-source';
import {
  type DOMTextSyncOptOutReason,
  getDOMTextSyncCapability,
} from '../dom-text-sync';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import { getNodeKey as editorGetNodeKey } from '../editable/runtime-editor-api';
import { readTextByKey } from '../editable/runtime-live-state';
import {
  useClaimEditableDOMCommit,
  useEditableDOMRuntime,
} from '../hooks/use-claim-editable-dom-commit';
import { useEditorContext } from '../hooks/use-editor-context';
import { useInheritedReadOnly } from '../hooks/use-editor-read-only';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import {
  type EditorTextSelectorContext,
  useMountedTextRenderSelector,
  useTextSelector,
} from '../hooks/use-node-selector';
import {
  getDOMTextRenderRevision,
  usePliteNodeKeyDOMValue,
  usePliteNodeRef,
} from '../hooks/use-plite-node-ref';
import {
  type EditableTextPart,
  partitionTextContainers,
} from './editable-text-containers';
import { compileTextFlowSegments } from './editable-text-flow';
import {
  groupTextPieces,
  RenderCallback,
  renderEmptyTextLeaf,
  renderTextLeaf,
  sameMarks,
  samePath,
  sameZeroWidth,
  TextPiece,
  TextRenderScopeContext,
  toTextLeaves,
  type ZeroWidthOptions,
} from './editable-text-pieces';
import type { PlaceholderIntrinsicTag } from './plite-placeholder';
import { EditorText } from './plite-text';

export {
  SOFT_LINE_END_SELECTOR,
  SOFT_LINE_FLAG,
} from '../../dom/dom-soft-line-end';

const EMPTY_MARKS: Omit<TextNode, 'text'> = {};
const EMPTY_BOUND_TEXT = Object.freeze({
  marks: EMPTY_MARKS,
  path: null,
  nodeKey: null,
  editorNode: null,
  renderRevision: 0,
  text: '',
}) as {
  marks: Omit<TextNode, 'text'>;
  path: Path | null;
  nodeKey: NodeKey | null;
  editorNode: TextNode | null;
  renderRevision: number;
  text: string;
};

const samePathOrRuntimeStable = ({
  leftPath,
  leftNodeKey,
  leftEditorNode,
  rightPath,
  rightNodeKey,
  rightEditorNode,
}: {
  leftPath: Path | null;
  leftNodeKey: NodeKey | null | undefined;
  leftEditorNode: TextNode | null | undefined;
  rightPath: Path | null;
  rightNodeKey: NodeKey | null | undefined;
  rightEditorNode: TextNode | null | undefined;
}) =>
  samePath(leftPath, rightPath) ||
  (leftNodeKey != null &&
    leftNodeKey === rightNodeKey &&
    leftEditorNode != null &&
    leftEditorNode === rightEditorNode);

const sameBoundText = (
  left: {
    marks: Omit<TextNode, 'text'>;
    path: Path | null;
    nodeKey: NodeKey | null;
    editorNode: TextNode | null;
    renderRevision: number;
    text: string;
  } | null,
  right: {
    marks: Omit<TextNode, 'text'>;
    path: Path | null;
    nodeKey: NodeKey | null;
    editorNode: TextNode | null;
    renderRevision: number;
    text: string;
  }
) =>
  left != null &&
  left.editorNode === right.editorNode &&
  left.nodeKey === right.nodeKey &&
  left.renderRevision === right.renderRevision &&
  left.text === right.text &&
  samePathOrRuntimeStable({
    leftPath: left.path,
    leftNodeKey: left.nodeKey,
    leftEditorNode: left.editorNode,
    rightPath: right.path,
    rightNodeKey: right.nodeKey,
    rightEditorNode: right.editorNode,
  }) &&
  sameMarks(left.marks, right.marks);

export type RenderLeafProps = {
  attributes: {
    'data-editor-leaf': true;
    'data-editor-leaf-end'?: number;
    'data-editor-leaf-start'?: number;
  };
  children: ReactNode;
  leaf: Omit<TextNode, 'text'>;
  leafPosition?: {
    end: number;
    isFirst?: true;
    isLast?: true;
    start: number;
  };
  path?: Path;
  text: Omit<TextNode, 'text'>;
};

/**
 * Props of a `renderText` call. Outside a paged view each text gets one call
 * with its host attributes. In a paged view each piece of a text gets its own
 * call with `piece`, and the editor renders the text host around them.
 */
export type RenderTextProps = RenderTextHostProps | RenderTextPieceProps;

/** One `renderText` call for a whole text, which owns the text's identity. */
export type RenderTextHostProps = {
  attributes: {
    'data-editor-dom-sync'?: true;
    'data-editor-node': 'text';
    'data-editor-dom-sync-reason'?: DOMTextSyncOptOutReason;
    'data-editor-path'?: string;
    'data-editor-node-key'?: string;
    ref?: Ref<HTMLSpanElement>;
  };
  children: ReactNode;
  piece?: undefined;
  text: TextNode;
};

/**
 * One `renderText` call for one piece of a paged text: a measured run of the
 * text on a drawn page, the lines of a page not drawn yet, or a whole text
 * that no layout measures. One line can hold several runs of a text. Its
 * children hold only that piece's leaves, and its attributes carry no text
 * identity. `piece.index` is the piece's position among the text's pieces.
 */
export type RenderTextPieceProps = {
  attributes: Readonly<{
    'data-editor-node'?: never;
    'data-editor-node-key'?: never;
    'data-editor-path'?: never;
    'data-editor-text-piece': true;
    ref?: never;
  }>;
  children: ReactNode;
  piece: Readonly<{ index: number }>;
  text: TextNode;
};

export type RenderPlaceholderProps = {
  attributes: {
    'aria-hidden': true;
    'data-editor-placeholder': true;
    contentEditable: false;
    dir?: 'rtl';
    ref: React.RefCallback<HTMLElement>;
    style: CSSProperties;
  };
  children: ReactNode;
};

const splitTextByDecorations = (
  text: string,
  decorations: readonly DecorationSlice[],
  marks: Omit<TextNode, 'text'>
): EditableTextPart[] =>
  compileTextFlowSegments(text, decorations).segments.map((segment) => ({
    ...segment,
    marks,
  }));

const getTextMarks = (node: TextNode | null): Omit<TextNode, 'text'> => {
  if (!node) {
    return EMPTY_MARKS;
  }

  const { text: _text, ...nextMarks } = node;
  return nextMarks;
};

const assignRef = (
  ref: Ref<HTMLSpanElement> | undefined,
  node: HTMLSpanElement | null
) => {
  if (typeof ref === 'function') {
    ref(node);
    return;
  }

  if (ref) {
    ref.current = node;
  }
};

// oxlint-disable-next-line react/prefer-function-component -- shouldComponentUpdate preserves native-owned DOM without reading refs during render.
class EditableTextContent extends React.Component<{
  children: (
    bindElement: (element: HTMLSpanElement | null) => void
  ) => ReactNode;
  runtime: EditableDOMRuntime | null;
  textRef?: Ref<HTMLSpanElement>;
}> {
  private element: HTMLSpanElement | null = null;
  private boundRef: Ref<HTMLSpanElement> | undefined;

  private readonly bindElement = (element: HTMLSpanElement | null) => {
    if (this.element === element && this.boundRef === this.props.textRef) {
      return;
    }
    if (this.element) assignRef(this.boundRef, null);
    this.element = element;
    this.boundRef = this.props.textRef;
    assignRef(this.boundRef, element);
  };

  private readonly resume = () => {
    if (this.element && !this.defer()) this.forceUpdate();
  };

  defer() {
    return !!(
      this.element &&
      this.props.runtime?.deferCompositionDOMWrite(this.element, this.resume)
    );
  }

  shouldComponentUpdate(next: Readonly<EditableTextContent['props']>) {
    return (
      next.runtime !== this.props.runtime ||
      !this.element ||
      !next.runtime?.isCompositionDOMNodeProtected(this.element)
    );
  }

  componentDidUpdate() {
    this.bindElement(this.element);
    this.props.runtime?.claimReactCommit();
    this.props.runtime?.requestSelectionExportAfterDOMCommit();
  }

  render() {
    return this.props.children(this.bindElement);
  }
}

const withoutSoftLineFlag = (
  attributes: DecorationAttributes | undefined,
  readOnly: boolean
) => {
  if (readOnly || !attributes) return attributes;
  const { [SOFT_LINE_FLAG]: _flag, ...rest } = attributes;

  return rest;
};

const RenderEditableText = ({
  decorations,
  isLast = false,
  placeholder,
  placeholderAs,
  placeholderDir,
  placeholderRef,
  placeholderStyle,
  path,
  ref: textRef,
  renderRevision = 0,
  renderLeaf,
  renderPlaceholder,
  renderText,
  resolvedMarks,
  resolvedText,
  nodeKey,
  zeroWidth,
}: {
  decorations: readonly DecorationSlice[];
  isLast?: boolean;
  nodeKey?: NodeKey | null;
  path?: Path;
  placeholder?: ReactNode;
  placeholderAs?: PlaceholderIntrinsicTag;
  placeholderDir?: 'rtl';
  placeholderRef?: React.RefCallback<HTMLElement>;
  placeholderStyle?: CSSProperties;
  ref?: Ref<HTMLSpanElement>;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
  renderRevision?: number | string;
  renderText?: (props: RenderTextProps) => ReactNode;
  resolvedMarks: Omit<TextNode, 'text'>;
  resolvedText: string;
  zeroWidth?: ZeroWidthOptions;
}) => {
  useClaimEditableDOMCommit();
  const runtime = useEditableDOMRuntime();
  const scope = useContext(TextRenderScopeContext);
  const readOnly = useInheritedReadOnly();
  const contentRef = useRef<EditableTextContent>(null);
  const releaseNativeClaimRef = useRef<(() => void) | null>(null);
  const shouldPreClaimNative =
    !!runtime && !!nodeKey && (scope === 'paged' || !renderText);
  useInsertionEffect(() => {
    if (!shouldPreClaimNative) return undefined;
    releaseNativeClaimRef.current?.();
    releaseNativeClaimRef.current =
      runtime.externalText.claimNativeProjection(nodeKey);

    return () => {
      releaseNativeClaimRef.current?.();
      releaseNativeClaimRef.current = null;
    };
  }, [nodeKey, runtime, shouldPreClaimNative]);
  useIsomorphicLayoutEffect(() => {
    if (!shouldPreClaimNative) return undefined;
    if (!releaseNativeClaimRef.current) {
      releaseNativeClaimRef.current =
        runtime.externalText.claimNativeProjection(nodeKey);
    }

    return () => {
      releaseNativeClaimRef.current?.();
      releaseNativeClaimRef.current = null;
    };
  }, [nodeKey, runtime, shouldPreClaimNative]);
  useIsomorphicLayoutEffect(() => {
    contentRef.current?.defer();
  });
  const nodeKeyDOMValue = usePliteNodeKeyDOMValue(nodeKey ?? null);
  const domTextSync = getDOMTextSyncCapability({
    hasText: resolvedText.length > 0,
    marks: resolvedMarks,
    decorations,
    renderLeaf,
    renderText,
  });
  const segments =
    resolvedText.length > 0
      ? splitTextByDecorations(resolvedText, decorations, resolvedMarks)
      : [];
  const readRef = runtime?.importUnreadPressBeforeUnmount;
  const empty = {
    placeholder,
    placeholderAs,
    placeholderDir,
    placeholderRef,
    placeholderStyle,
    zeroWidth,
  };

  if (scope === 'paged') {
    const { containers, parts, textContainer } = partitionTextContainers(
      segments,
      decorations
    );
    const pieces = groupTextPieces(
      toTextLeaves(parts, isLast),
      containers,
      textContainer
    );

    return (
      <EditableTextContent ref={contentRef} runtime={runtime} textRef={textRef}>
        {(bindTextRef) => (
          <EditorText
            domSync={domTextSync.enabled}
            domSyncReason={domTextSync.reason}
            nodeKey={nodeKey}
            path={path}
            ref={bindTextRef}
          >
            {pieces.map((piece, index) => (
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A slice's key holds its page and block path, so the index keeps a line's span and its soft line end mounted when either moves.
              <React.Fragment key={index}>
                <span
                  {...withoutSoftLineFlag(
                    piece.container?.attributes,
                    readOnly
                  )}
                  data-editor-render-only={
                    piece.container ? 'container' : undefined
                  }
                >
                  <TextPiece
                    empty={empty}
                    index={index}
                    leaves={piece.leaves}
                    marks={resolvedMarks}
                    path={path}
                    readRef={readRef}
                    renderLeaf={renderLeaf}
                    renderPlaceholder={renderPlaceholder}
                    renderRevision={renderRevision}
                    renderText={renderText}
                    text={resolvedText}
                  />
                </span>
                {!readOnly &&
                  piece.container?.attributes[SOFT_LINE_FLAG] === true && (
                    <span
                      contentEditable={false}
                      data-editor-render-only={SOFT_LINE_END}
                      ref={recordSoftLineEnd}
                    />
                  )}
              </React.Fragment>
            ))}
          </EditorText>
        )}
      </EditableTextContent>
    );
  }

  const content =
    segments.length > 0
      ? toTextLeaves(segments, isLast).map((leaf) => (
          <React.Fragment
            key={JSON.stringify([
              nodeKey,
              renderRevision,
              leaf.segment.identity,
            ])}
          >
            {renderTextLeaf({
              leaf,
              path,
              readRef,
              renderLeaf,
              text: resolvedMarks,
            })}
          </React.Fragment>
        ))
      : renderEmptyTextLeaf({
          empty,
          path,
          renderLeaf,
          renderPlaceholder,
          text: resolvedMarks,
        });

  return (
    <EditableTextContent ref={contentRef} runtime={runtime} textRef={textRef}>
      {(bindTextRef) =>
        renderText ? (
          <RenderCallback
            props={{
              attributes: {
                'data-editor-dom-sync': domTextSync.enabled
                  ? (true as const)
                  : undefined,
                'data-editor-dom-sync-reason': domTextSync.reason ?? undefined,
                'data-editor-node': 'text' as const,
                'data-editor-path': path ? path.join(',') : undefined,
                'data-editor-node-key': nodeKeyDOMValue,
                ref: bindTextRef,
              },
              children: content,
              text: { text: resolvedText, ...resolvedMarks },
            }}
            render={renderText}
          />
        ) : (
          <EditorText
            domSync={domTextSync.enabled}
            domSyncReason={domTextSync.reason}
            path={path}
            ref={bindTextRef}
            nodeKey={nodeKey}
          >
            {content}
          </EditorText>
        )
      }
    </EditableTextContent>
  );
};

const RevisionedEditableText = ({
  editor,
  nodeKey,
  ...props
}: Parameters<typeof RenderEditableText>[0] & {
  editor: ReturnType<typeof useEditorContext>;
}) => {
  const selectDecoratedText = useCallback(
    ({ text }: EditorTextSelectorContext) => {
      const renderRevision = nodeKey
        ? getDOMTextRenderRevision(editor, [nodeKey])
        : 0;

      return {
        renderRevision,
        resolvedMarks: text ? getTextMarks(text) : props.resolvedMarks,
        resolvedText: text?.text ?? props.resolvedText,
      };
    },
    [editor, nodeKey, props.resolvedMarks, props.resolvedText]
  );
  const decoratedText = useTextSelector(
    selectDecoratedText,
    (left, right) =>
      left != null &&
      left.renderRevision === right.renderRevision &&
      left.resolvedText === right.resolvedText &&
      sameMarks(left.resolvedMarks, right.resolvedMarks),
    { nodeKey }
  );
  const { text: currentText } = readTextByKey(editor, nodeKey ?? null);
  const resolvedMarks = currentText
    ? getTextMarks(currentText)
    : decoratedText.resolvedMarks;
  const resolvedText = currentText?.text ?? decoratedText.resolvedText;
  return (
    <RenderEditableText
      {...props}
      nodeKey={nodeKey}
      renderRevision={decoratedText.renderRevision}
      resolvedMarks={resolvedMarks}
      resolvedText={resolvedText}
    />
  );
};

const BoundEditableText = ({
  marks,
  path,
  ref,
  nodeKey = null,
  text,
  ...props
}: {
  isLast?: boolean;
  marks?: Omit<TextNode, 'text'>;
  nodeKey?: NodeKey | null;
  path?: Path;
  placeholder?: ReactNode;
  placeholderAs?: PlaceholderIntrinsicTag;
  placeholderDir?: 'rtl';
  placeholderRef?: React.RefCallback<HTMLElement>;
  placeholderStyle?: CSSProperties;
  editorNode?: TextNode | null;
  ref?: Ref<HTMLSpanElement>;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
  renderText?: (props: RenderTextProps) => ReactNode;
  text?: string;
  zeroWidth?: ZeroWidthOptions;
}) => {
  const editor = useEditorContext();
  const selectorNodeKey = path ? editorGetNodeKey(editor, path) : nodeKey;
  const selectBoundText = useCallback(
    ({
      path: selectorPath,
      nodeKey: resolvedNodeKey,
      text: node,
    }: EditorTextSelectorContext) => {
      if (!path && !nodeKey) {
        return EMPTY_BOUND_TEXT;
      }

      const resolvedPath = path ?? selectorPath;

      return {
        marks: marks ?? getTextMarks(node),
        path: resolvedPath,
        nodeKey: resolvedNodeKey,
        editorNode: node,
        renderRevision: resolvedNodeKey
          ? getDOMTextRenderRevision(editor, [resolvedNodeKey])
          : 0,
        text: text ?? node?.text ?? '',
      };
    },
    [editor, marks, path, nodeKey, text]
  );
  const boundText = useMountedTextRenderSelector(
    selectBoundText,
    sameBoundText,
    {
      nodeKey: selectorNodeKey,
    }
  );
  const scope = useContext(TextRenderScopeContext);
  const resolvedNodeKey = boundText.nodeKey;
  const boundRef = usePliteNodeRef(resolvedNodeKey, {
    editorNode: boundText.editorNode,
    skipNativeClaim: scope === 'paged' || !props.renderText,
  });
  const decorations = usePliteDecorationEntries(resolvedNodeKey);

  const combinedRef = useCallback(
    (node: HTMLSpanElement | null) => {
      boundRef(node);
      assignRef(ref, node);
    },
    [boundRef, ref]
  );

  return (
    <RenderEditableText
      {...props}
      path={boundText.path ?? undefined}
      decorations={decorations}
      ref={combinedRef}
      resolvedMarks={boundText.marks}
      resolvedText={boundText.text}
      renderRevision={boundText.renderRevision}
      nodeKey={resolvedNodeKey}
    />
  );
};

const DecoratedEditableText = ({
  marks = EMPTY_MARKS,
  path,
  ref,
  nodeKey = null,
  editorNode = null,
  text = '',
  ...props
}: {
  isLast?: boolean;
  marks?: Omit<TextNode, 'text'>;
  nodeKey?: NodeKey | null;
  path?: Path;
  placeholder?: ReactNode;
  placeholderAs?: PlaceholderIntrinsicTag;
  placeholderDir?: 'rtl';
  placeholderRef?: React.RefCallback<HTMLElement>;
  placeholderStyle?: CSSProperties;
  editorNode?: TextNode | null;
  ref?: Ref<HTMLSpanElement>;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
  renderText?: (props: RenderTextProps) => ReactNode;
  text?: string;
  zeroWidth?: ZeroWidthOptions;
}) => {
  const editor = useEditorContext();
  const scope = useContext(TextRenderScopeContext);
  const boundRef = usePliteNodeRef(nodeKey, {
    editorNode,
    skipNativeClaim: scope === 'paged' || !props.renderText,
  });
  const decorations = usePliteDecorationEntries(nodeKey);
  const { text: currentText } = readTextByKey(editor, nodeKey);
  const resolvedMarks = currentText ? getTextMarks(currentText) : marks;
  const resolvedText = currentText?.text ?? text;

  const combinedRef = useCallback(
    (node: HTMLSpanElement | null) => {
      boundRef(node);
      assignRef(ref, node);
    },
    [boundRef, ref]
  );

  const renderProps = {
    ...props,
    path,
    decorations,
    ref: combinedRef,
    resolvedMarks,
    resolvedText,
    nodeKey,
  } satisfies Parameters<typeof RenderEditableText>[0];
  return <RevisionedEditableText {...renderProps} editor={editor} />;
};

const EditableTextInner = ({
  path,
  ref,
  nodeKey,
  ...props
}: {
  isLast?: boolean;
  marks?: Omit<TextNode, 'text'>;
  nodeKey?: NodeKey | null;
  path?: Path;
  placeholder?: ReactNode;
  placeholderAs?: PlaceholderIntrinsicTag;
  placeholderDir?: 'rtl';
  placeholderRef?: React.RefCallback<HTMLElement>;
  placeholderStyle?: CSSProperties;
  editorNode?: TextNode | null;
  ref?: Ref<HTMLSpanElement>;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
  renderText?: (props: RenderTextProps) => ReactNode;
  text?: string;
  zeroWidth?: ZeroWidthOptions;
}) => {
  if (nodeKey && props.text !== undefined && props.marks !== undefined) {
    return (
      <DecoratedEditableText
        {...props}
        path={path}
        ref={ref}
        nodeKey={nodeKey}
      />
    );
  }

  if (
    path ||
    (nodeKey && (props.text === undefined || props.marks === undefined))
  ) {
    return (
      <BoundEditableText {...props} path={path} ref={ref} nodeKey={nodeKey} />
    );
  }

  if (nodeKey) {
    return <DecoratedEditableText {...props} ref={ref} nodeKey={nodeKey} />;
  }

  return (
    <RenderEditableText
      {...props}
      decorations={[]}
      ref={ref}
      resolvedMarks={props.marks ?? {}}
      resolvedText={props.text ?? ''}
    />
  );
};

const sameEditableTextProps = (
  left: Parameters<typeof EditableTextInner>[0],
  right: Parameters<typeof EditableTextInner>[0]
) =>
  left.isLast === right.isLast &&
  left.placeholder === right.placeholder &&
  left.placeholderAs === right.placeholderAs &&
  left.placeholderDir === right.placeholderDir &&
  left.placeholderRef === right.placeholderRef &&
  left.placeholderStyle === right.placeholderStyle &&
  left.ref === right.ref &&
  left.renderLeaf === right.renderLeaf &&
  left.renderPlaceholder === right.renderPlaceholder &&
  left.renderText === right.renderText &&
  left.nodeKey === right.nodeKey &&
  left.editorNode === right.editorNode &&
  left.text === right.text &&
  sameMarks(left.marks ?? EMPTY_MARKS, right.marks ?? EMPTY_MARKS) &&
  samePathOrRuntimeStable({
    leftPath: left.path ?? null,
    leftNodeKey: left.nodeKey,
    leftEditorNode: left.editorNode,
    rightPath: right.path ?? null,
    rightNodeKey: right.nodeKey,
    rightEditorNode: right.editorNode,
  }) &&
  sameZeroWidth(left.zeroWidth, right.zeroWidth);

export const EditableText = React.memo(
  EditableTextInner,
  sameEditableTextProps
) as typeof EditableTextInner;
