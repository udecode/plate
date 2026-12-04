import React, {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useCallback,
  useInsertionEffect,
  useRef,
} from 'react';

import type { Path, NodeKey, Text as TextNode } from '../..';
import {
  usePliteDecorationEntries,
  usePliteTextStructuralDecorations,
} from '../decoration-context';
import {
  type CompiledInlineWidget,
  type DecorationSlice,
  EMPTY_TEXT_STRUCTURAL_DECORATIONS,
  type InlineReplaceSlice,
  type TextStructuralDecorations,
} from '../decoration-source';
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
import { InlineReplaceHost, InlineWidgetHost } from './decoration-widget-host';
import { compileTextFlowSegments } from './editable-text-flow';
import {
  type EditableTextPart,
  RenderCallback,
  renderEmptyTextLeaf,
  renderTextLeaf,
  sameMarks,
  samePath,
  sameZeroWidth,
  toTextLeaves,
  type ZeroWidthOptions,
} from './editable-text-leaves';
import { EditorLeaf } from './plite-leaf';
import type { PlaceholderIntrinsicTag } from './plite-placeholder';
import { EditorText } from './plite-text';
import { ZeroWidthString } from './zero-width-string';

const clipDecorationsToSpan = (
  decorations: readonly DecorationSlice[],
  spanStart: number,
  spanEnd: number
): readonly DecorationSlice[] => {
  if (decorations.length === 0) return decorations;
  const clipped: DecorationSlice[] = [];

  for (const slice of decorations) {
    const start = Math.max(slice.start, spanStart);
    const end = Math.min(slice.end, spanEnd);

    if (end <= start) continue;
    clipped.push({
      attributes: slice.attributes,
      end: end - spanStart,
      key: slice.key,
      start: start - spanStart,
    });
  }

  return clipped;
};

const renderZeroWidthAnchor = (
  offset: number,
  key: string,
  isDecorationAnchor = false
) => (
  <EditorLeaf
    attributes={{
      ...(isDecorationAnchor
        ? { 'data-editor-decoration-anchor': offset }
        : {}),
      'data-editor-leaf': true,
      'data-editor-leaf-end': offset,
      'data-editor-leaf-start': offset,
    }}
    key={key}
  >
    <ZeroWidthString isMarkPlaceholder />
  </EditorLeaf>
);

const renderInlineStructuralContent = ({
  decorations,
  isLast,
  nodeKey,
  path,
  readRef,
  renderLeaf,
  renderRevision,
  replaces,
  resolvedMarks,
  resolvedText,
  widgets,
}: {
  decorations: readonly DecorationSlice[];
  isLast: boolean;
  nodeKey?: NodeKey | null;
  path?: Path;
  readRef?: Ref<HTMLSpanElement>;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  renderRevision: number | string;
  replaces: ReadonlyArray<InlineReplaceSlice<ReactNode>>;
  resolvedMarks: Omit<TextNode, 'text'>;
  resolvedText: string;
  widgets: ReadonlyArray<CompiledInlineWidget<ReactNode>>;
}): ReactNode[] => {
  const { length } = resolvedText;
  const widgetsByOffset = new Map<
    number,
    Array<CompiledInlineWidget<ReactNode>>
  >();

  for (const widget of widgets) {
    const list = widgetsByOffset.get(widget.offset) ?? [];

    list.push(widget);
    widgetsByOffset.set(widget.offset, list);
  }

  const out: ReactNode[] = [];
  const pushWidgets = (
    offset: number,
    predicate: (widget: CompiledInlineWidget<ReactNode>) => boolean
  ) => {
    const list = widgetsByOffset.get(offset);

    if (!list) return;
    for (const widget of list) {
      if (predicate(widget)) {
        out.push(
          <InlineWidgetHost key={`w:${widget.identity}`} widget={widget} />
        );
      }
    }
  };

  // Build ordered visible and replaced spans across [0, length].
  type Span =
    | {
        end: number;
        kind: 'replace';
        replace: InlineReplaceSlice<ReactNode>;
        start: number;
      }
    | { end: number; kind: 'visible'; start: number };

  const spans: Span[] = [];
  let cursor = 0;

  for (const replace of replaces) {
    if (replace.start > cursor) {
      spans.push({ end: replace.start, kind: 'visible', start: cursor });
    }
    spans.push({
      end: replace.end,
      kind: 'replace',
      replace,
      start: replace.start,
    });
    cursor = replace.end;
  }
  if (cursor < length) {
    spans.push({ end: length, kind: 'visible', start: cursor });
  }

  // Split visible spans at interior widget offsets so side affinity can target
  // the leaf edge before or after the widget.
  const splitSpans: Span[] = [];

  for (const span of spans) {
    if (span.kind === 'replace') {
      splitSpans.push(span);
      continue;
    }
    const splitPoints: number[] = [];

    for (const offset of widgetsByOffset.keys()) {
      if (offset > span.start && offset < span.end) splitPoints.push(offset);
    }
    if (splitPoints.length === 0) {
      splitSpans.push(span);
      continue;
    }
    splitPoints.sort((a, b) => a - b);
    let subStart = span.start;

    for (const pt of splitPoints) {
      if (pt > subStart) {
        splitSpans.push({ end: pt, kind: 'visible', start: subStart });
      }
      subStart = pt;
    }
    if (subStart < span.end) {
      splitSpans.push({ end: span.end, kind: 'visible', start: subStart });
    }
  }

  const startWidgets = widgetsByOffset.get(0) ?? [];
  const hasStartBeforeWidget = startWidgets.some((w) => w.side < 0);
  const hasStartAfterWidget = startWidgets.some((w) => w.side >= 0);
  const firstIsReplace = splitSpans[0]?.kind === 'replace';

  // Widgets with side < 0 at offset 0 sit before any leading caret anchor.
  pushWidgets(0, (w) => w.side < 0);
  if (firstIsReplace || hasStartAfterWidget) {
    out.push(
      renderZeroWidthAnchor(
        0,
        `zw:${nodeKey}:${renderRevision}:start`,
        hasStartBeforeWidget && hasStartAfterWidget
      )
    );
  }
  pushWidgets(0, (w) => w.side >= 0);

  for (let index = 0; index < splitSpans.length; index++) {
    const span = splitSpans[index];
    const isLastSpan = index === splitSpans.length - 1;
    const nextSpan = !isLastSpan ? splitSpans[index + 1] : null;

    if (span.kind === 'replace') {
      out.push(
        <InlineReplaceHost
          key={
            span.replace.isContinuation
              ? `r:${span.replace.identity}:cont:${span.start}`
              : `r:${span.replace.identity}`
          }
          replace={span.replace}
        />
      );
    } else {
      const subText = resolvedText.slice(span.start, span.end);
      const clippedMarks = clipDecorationsToSpan(
        decorations,
        span.start,
        span.end
      );
      const parts = splitTextByDecorations(
        subText,
        clippedMarks,
        resolvedMarks
      ).map((part) => ({
        ...part,
        end: part.end + span.start,
        start: part.start + span.start,
      }));
      const leaves = parts.map((segment, partIndex) => ({
        isTrailing:
          isLast &&
          isLastSpan &&
          partIndex === parts.length - 1 &&
          segment.text.endsWith('\n'),
        leafPosition: {
          end: segment.end,
          isFirst: index === 0 && partIndex === 0 ? (true as const) : undefined,
          isLast:
            isLastSpan && partIndex === parts.length - 1
              ? (true as const)
              : undefined,
          start: segment.start,
        },
        segment,
      }));

      for (const leaf of leaves) {
        out.push(
          <React.Fragment
            key={JSON.stringify([
              nodeKey,
              renderRevision,
              span.start,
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
        );
      }
    }

    if (span.end > 0 && span.end < length) {
      const midWidgets = widgetsByOffset.get(span.end) ?? [];
      const hasMidBefore = midWidgets.some((w) => w.side < 0);
      const hasMidAfter = midWidgets.some((w) => w.side >= 0);
      const betweenReplaces =
        span.kind === 'replace' &&
        nextSpan?.kind === 'replace' &&
        span.end === nextSpan.start;
      const needsSharedStop =
        (hasMidBefore && hasMidAfter) ||
        betweenReplaces ||
        (span.kind === 'replace' && hasMidAfter) ||
        (nextSpan?.kind === 'replace' && hasMidBefore);

      pushWidgets(span.end, (w) => w.side < 0);
      if (needsSharedStop) {
        out.push(
          renderZeroWidthAnchor(
            span.end,
            `zw:${nodeKey}:${renderRevision}:mid:${span.end}`,
            hasMidBefore && hasMidAfter
          )
        );
      }
      pushWidgets(span.end, (w) => w.side >= 0);
    }
  }

  const endWidgets = widgetsByOffset.get(length) ?? [];
  const hasEndBeforeWidget = endWidgets.some((w) => w.side < 0);
  const hasEndAfterWidget = endWidgets.some((w) => w.side >= 0);
  const lastIsReplace = splitSpans.at(-1)?.kind === 'replace';

  pushWidgets(length, (w) => w.side < 0);
  if (lastIsReplace || hasEndBeforeWidget) {
    out.push(
      renderZeroWidthAnchor(
        length,
        `zw:${nodeKey}:${renderRevision}:end`,
        hasEndBeforeWidget && hasEndAfterWidget
      )
    );
  }
  pushWidgets(length, (w) => w.side >= 0);

  return out;
};

const EMPTY_STRUCTURAL =
  EMPTY_TEXT_STRUCTURAL_DECORATIONS as TextStructuralDecorations<ReactNode>;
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

/** Props of a `renderText` call for a text node. */
export type RenderTextProps = {
  attributes: {
    'data-editor-dom-sync'?: true;
    'data-editor-node': 'text';
    'data-editor-dom-sync-reason'?: DOMTextSyncOptOutReason;
    'data-editor-path'?: string;
    'data-editor-node-key'?: string;
    ref?: Ref<HTMLSpanElement>;
  };
  children: ReactNode;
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

  componentDidMount() {
    this.props.runtime?.claimReactCommit();
    this.props.runtime?.requestSelectionExportAfterDOMCommit();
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
  structural = EMPTY_STRUCTURAL,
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
  structural?: TextStructuralDecorations<ReactNode>;
  zeroWidth?: ZeroWidthOptions;
}) => {
  useClaimEditableDOMCommit();
  const runtime = useEditableDOMRuntime();
  const contentRef = useRef<EditableTextContent>(null);
  const releaseNativeClaimRef = useRef<(() => void) | null>(null);
  const shouldPreClaimNative = !!runtime && !!nodeKey && !renderText;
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
  const hasStructural =
    structural.hasAtomic ||
    structural.widgets.length > 0 ||
    structural.replaces.length > 0;
  const domTextSync = getDOMTextSyncCapability({
    hasStructural,
    hasText: resolvedText.length > 0,
    marks: resolvedMarks,
    decorations,
    renderLeaf,
    renderText,
  });
  const hasInlineRenderStructural =
    structural.widgets.length > 0 || structural.replaces.length > 0;
  const segments =
    resolvedText.length > 0 && !hasInlineRenderStructural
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

  let content: ReactNode;

  if (resolvedText.length === 0) {
    const emptyLeaf = renderEmptyTextLeaf({
      empty,
      path,
      renderLeaf,
      renderPlaceholder,
      text: resolvedMarks,
    });

    if (structural.widgets.length > 0) {
      const before = structural.widgets.filter((w) => w.side < 0);
      const after = structural.widgets.filter((w) => w.side >= 0);

      content = (
        <>
          {before.map((widget) => (
            <InlineWidgetHost key={`w:${widget.identity}`} widget={widget} />
          ))}
          {emptyLeaf}
          {after.map((widget) => (
            <InlineWidgetHost key={`w:${widget.identity}`} widget={widget} />
          ))}
        </>
      );
    } else {
      content = emptyLeaf;
    }
  } else if (hasInlineRenderStructural) {
    content = renderInlineStructuralContent({
      decorations,
      isLast,
      nodeKey,
      path,
      readRef,
      renderLeaf,
      renderRevision,
      replaces: structural.replaces,
      resolvedMarks,
      resolvedText,
      widgets: structural.widgets,
    });
  } else {
    content = toTextLeaves(segments, isLast).map((leaf) => (
      <React.Fragment
        key={JSON.stringify([nodeKey, renderRevision, leaf.segment.identity])}
      >
        {renderTextLeaf({
          leaf,
          path,
          readRef,
          renderLeaf,
          text: resolvedMarks,
        })}
      </React.Fragment>
    ));
  }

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
  const resolvedNodeKey = boundText.nodeKey;
  const boundRef = usePliteNodeRef(resolvedNodeKey, {
    editorNode: boundText.editorNode,
    skipNativeClaim: !props.renderText,
  });
  const decorations = usePliteDecorationEntries(resolvedNodeKey);
  const structural = usePliteTextStructuralDecorations(resolvedNodeKey);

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
      structural={structural}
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
  const boundRef = usePliteNodeRef(nodeKey, {
    editorNode,
    skipNativeClaim: !props.renderText,
  });
  const decorations = usePliteDecorationEntries(nodeKey);
  const structural = usePliteTextStructuralDecorations(nodeKey);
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
    structural,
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
