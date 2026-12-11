import React, {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useInsertionEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { NodeApi, type Path, type NodeKey, type Text as TextNode } from '../..';
import { resolveTextZeroWidthDisplay } from '../../core/text-display-segments';
import { countCoreWork } from '../../core/work';
import { isElementFactoryRenderer } from '../../internal/dom-text-sync';
import type { PliteDecorationStore } from '../decoration-context';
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
import {
  type Editor,
  isEditor as editorIsEditor,
  isInline as editorIsInline,
} from '../editable/runtime-editor-api';
import { readRuntimeNode, readTextByKey } from '../editable/runtime-live-state';
import { useEditableDOMRuntime } from '../hooks/use-claim-editable-dom-commit';
import type { useEditorContext } from '../hooks/use-editor-context';
import {
  callShouldUpdate,
  type useRequiredEditorSelectorContext,
} from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { shouldUpdateRuntimeNode } from '../hooks/use-node-selector';
import {
  getDOMTextRenderRevision,
  usePliteNodeKeyDOMValue,
  usePliteNodeRefWithEnv,
} from '../hooks/use-plite-node-ref';
import { useOptionalPliteViewContext } from '../view-context';
import { InlineReplaceHost, InlineWidgetHost } from './decoration-widget-host';
import {
  compileTextFlowSegments,
  EditableBlockEnvContext,
} from './editable-text-flow';
import {
  type EditableTextPart,
  RenderCallback,
  renderEmptyTextLeaf,
  renderTextLeaf,
  sameMarks,
  toTextLeaves,
  type ZeroWidthOptions,
} from './editable-text-leaves';
import { EditorLeaf } from './plite-leaf';
import type { PlaceholderIntrinsicTag } from './plite-placeholder';
import { EditorText } from './plite-text';
import { ZeroWidthString } from './zero-width-string';

export const resolveTextZeroWidth = ({
  editor,
  node,
  path,
}: {
  editor: Editor;
  node: TextNode;
  path: Path | null;
}) => {
  if (!path) {
    return { isLineBreak: true };
  }

  const parent = readRuntimeNode(editor, path.slice(0, -1));
  const parentIsVoid = Boolean(
    parent && !editorIsEditor(parent) && editor.read.schema.isVoid(parent)
  );
  const parentIsBlockElement = Boolean(
    parent &&
    !editorIsEditor(parent) &&
    NodeApi.isElement(parent) &&
    !editorIsInline(editor, parent)
  );
  const isLastChild = Boolean(
    parent &&
    NodeApi.isElement(parent) &&
    path.at(-1) === parent.children.length - 1
  );

  return resolveTextZeroWidthDisplay({
    isLastChild,
    parentIsBlockElement,
    parentIsEmptyText:
      !parentIsVoid &&
      node.text === '' &&
      parentIsBlockElement &&
      isLastChild &&
      parent != null &&
      NodeApi.string(parent) === '',
    parentIsVoid,
    parentVoidTextLength:
      parentIsVoid && parent ? NodeApi.string(parent).length : 0,
    text: node.text,
  });
};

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

const getTextMarks = (node: TextNode): Omit<TextNode, 'text'> => {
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
    this.props.runtime?.restorePrunedLineBeforeUnbind();
    if (this.element && !this.defer()) this.forceUpdate();
  };

  defer() {
    return !!(
      this.element &&
      this.props.runtime?.deferCompositionDOMWrite(this.element, this.resume)
    );
  }

  shouldComponentUpdate(next: Readonly<EditableTextContent['props']>) {
    if (
      next.runtime === this.props.runtime &&
      this.element &&
      next.runtime?.isCompositionDOMNodeProtected(this.element)
    ) {
      this.defer();
      return false;
    }

    return true;
  }

  getSnapshotBeforeUpdate() {
    this.props.runtime?.restorePrunedLineBeforeUnbind();

    return null;
  }

  componentDidMount() {
    this.defer();
    this.props.runtime?.claimReactCommit();
    this.props.runtime?.requestSelectionExportAfterDOMCommit();
  }

  componentDidUpdate() {
    this.bindElement(this.element);
    this.defer();
    this.props.runtime?.claimReactCommit();
    this.props.runtime?.requestSelectionExportAfterDOMCommit();
  }

  componentWillUnmount() {
    this.props.runtime?.restorePrunedLineBeforeUnbind();
  }

  render() {
    return this.props.children(this.bindElement);
  }
}

const NativeProjectionClaimGuard = ({
  nodeKey,
  runtime,
}: {
  nodeKey: NodeKey;
  runtime: EditableDOMRuntime;
}) => {
  const releaseRef = useRef<(() => void) | null>(null);
  const claim = () => {
    releaseRef.current ??= runtime.externalText.claimNativeProjection(nodeKey);
    return () => {
      releaseRef.current?.();
      releaseRef.current = null;
    };
  };

  useInsertionEffect(() => {
    releaseRef.current?.();
    releaseRef.current = null;
    return claim();
  }, [nodeKey, runtime]);
  useIsomorphicLayoutEffect(claim, [nodeKey, runtime]);

  return null;
};

const EMPTY_DECORATION_SLICES: readonly DecorationSlice[] = Object.freeze([]);
const NOOP_UNSUB = () => {};

const createDirectTextSlot = () => {
  let editor!: ReturnType<typeof useEditorContext>;
  let editableRuntime: EditableDOMRuntime | null = null;
  let decorationStore: PliteDecorationStore | null = null;
  let hasStructural = false;
  let marks: Omit<TextNode, 'text'> = EMPTY_MARKS;
  let nodeKey: NodeKey | null = null;
  let selectorContext!: ReturnType<typeof useRequiredEditorSelectorContext>;
  let text = '';
  let version = 0;
  let listener: (() => void) | null = null;
  let cached:
    | [
        readonly DecorationSlice[],
        TextNode | null,
        number,
        Omit<TextNode, 'text'>,
        string,
        TextStructuralDecorations<ReactNode>,
      ]
    | null = null;

  const evaluate = (): NonNullable<typeof cached> => {
    const live = nodeKey ? readTextByKey(editor, nodeKey).text : null;

    return [
      nodeKey && decorationStore
        ? decorationStore.getNodeSnapshot(nodeKey)
        : EMPTY_DECORATION_SLICES,
      live,
      nodeKey ? getDOMTextRenderRevision(editor, [nodeKey]) : 0,
      live ? getTextMarks(live) : marks,
      live?.text ?? text,
      nodeKey && decorationStore && hasStructural
        ? decorationStore.getTextStructuralSnapshot(nodeKey)
        : EMPTY_STRUCTURAL,
    ];
  };

  const same = (a: NonNullable<typeof cached>, b: NonNullable<typeof cached>) =>
    a[2] === b[2] &&
    a[4] === b[4] &&
    a[0] === b[0] &&
    a[5] === b[5] &&
    sameMarks(a[3], b[3]);

  const notify = (isCommit: boolean) => {
    if (!cached) return;
    if (isCommit) countCoreWork('selectorVisits');
    const next = evaluate();

    if (same(cached, next)) return;
    editableRuntime?.restorePrunedLineBeforeUnbind();
    cached = next;
    version += 1;
    listener?.();
  };

  return {
    getSnapshot: () => version,
    read(
      nextEditor: ReturnType<typeof useEditorContext>,
      nextRuntime: EditableDOMRuntime | null,
      nextDeco: PliteDecorationStore | null,
      nextStruct: boolean,
      nextMarks: Omit<TextNode, 'text'>,
      nextKey: NodeKey | null,
      nextSelector: ReturnType<typeof useRequiredEditorSelectorContext>,
      nextText: string,
      _tick: number
    ) {
      editor = nextEditor;
      editableRuntime = nextRuntime;
      decorationStore = nextDeco;
      hasStructural = nextStruct;
      marks = nextMarks;
      nodeKey = nextKey;
      selectorContext = nextSelector;
      text = nextText;
      const next = evaluate();

      cached =
        cached && same(cached, next)
          ? [cached[0], next[1], cached[2], cached[3], cached[4], cached[5]]
          : next;

      return cached;
    },
    subscribe(nextListener: () => void) {
      if (!nodeKey) return NOOP_UNSUB;
      const boundEditor = editor;
      const boundKey = nodeKey;

      listener = nextListener;
      const onDeco = () => notify(false);
      const unsubSelector = selectorContext.addEventListener(
        () => notify(true),
        {
          nodeKey: boundKey,
          profileId: 'runtime-node',
          runtimeEventSource: 'render',
          shouldUpdate: (change) =>
            callShouldUpdate(
              boundEditor,
              (c) => shouldUpdateRuntimeNode(boundEditor, boundKey, c),
              change
            ),
        }
      );
      const unsubDeco = decorationStore?.subscribeNodeKey(boundKey, onDeco);
      const unsubStruct =
        decorationStore && hasStructural
          ? decorationStore.subscribeTextStructural(boundKey, onDeco)
          : null;

      notify(false);

      return () => {
        if (listener === nextListener) listener = null;
        unsubStruct?.();
        unsubDeco?.();
        unsubSelector();
      };
    },
  };
};

export const EditableText = ({
  editorNode = null,
  isLast = false,
  marks = EMPTY_MARKS,
  nodeKey = null,
  path,
  placeholder,
  placeholderAs,
  placeholderDir,
  placeholderRef,
  placeholderStyle,
  ref,
  renderLeaf,
  renderPlaceholder,
  renderText,
  text = '',
  zeroWidth,
}: {
  editorNode?: TextNode | null;
  isLast?: boolean;
  marks?: Omit<TextNode, 'text'>;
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
  renderText?: (props: RenderTextProps) => ReactNode;
  text?: string;
  zeroWidth?: ZeroWidthOptions;
}) => {
  const env = useContext(EditableBlockEnvContext);
  const viewContext = useOptionalPliteViewContext();
  const contextRuntime = useEditableDOMRuntime();
  const editor = (env?.editor ?? viewContext?.editor) as ReturnType<
    typeof useEditorContext
  >;
  const selectorContext = (env?.selectorContext ??
    viewContext?.selectorContext) as ReturnType<
    typeof useRequiredEditorSelectorContext
  >;
  const runtime = env ? env.editableRuntime : contextRuntime;
  const decorationStore = env
    ? env.decorationStore
    : (viewContext?.decorationManager ?? null);
  const hasStructuralFlag = env
    ? env.hasStructuralDecorations
    : (decorationStore?.hasStructuralDecorations() ?? false);
  const [slot] = useState(createDirectTextSlot);
  const subscribeSlot = useCallback(
    (listener: () => void) => slot.subscribe(listener),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Resubscribe whenever binding identity or structural mode changes.
    [decorationStore, editor, hasStructuralFlag, nodeKey, selectorContext, slot]
  );
  const renderSnapshot = useSyncExternalStore(
    subscribeSlot,
    slot.getSnapshot,
    slot.getSnapshot
  );
  const [
    decorations,
    liveEditorNode,
    renderRevision,
    resolvedMarks,
    resolvedText,
    structural,
  ] = slot.read(
    editor,
    runtime,
    decorationStore,
    hasStructuralFlag,
    marks,
    nodeKey,
    selectorContext,
    text,
    renderSnapshot
  );
  const needsExternalGuard = Boolean(
    runtime?.externalText.hasAnyExternalProjection && !renderText
  );
  const boundRef = usePliteNodeRefWithEnv(
    editor,
    runtime,
    decorationStore,
    nodeKey,
    liveEditorNode ?? editorNode,
    null,
    needsExternalGuard
  );
  const combinedRef = useCallback(
    (node: HTMLSpanElement | null) => {
      boundRef(node);
      assignRef(ref, node);
    },
    [boundRef, ref]
  );
  const nodeKeyDOMValue = usePliteNodeKeyDOMValue(nodeKey);
  const hasStructural =
    structural.hasAtomic ||
    structural.widgets.length > 0 ||
    structural.replaces.length > 0;
  const domTextSync = getDOMTextSyncCapability({
    decorations,
    hasStructural,
    hasText: resolvedText.length > 0,
    marks: resolvedMarks,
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

  let content: ReactNode;

  if (resolvedText.length === 0) {
    const liveEmpty = nodeKey && editor ? readTextByKey(editor, nodeKey) : null;
    const resolvedPath = liveEmpty?.path ?? path;
    const resolvedZeroWidth =
      nodeKey && editor
        ? resolveTextZeroWidth({
            editor,
            node: liveEmpty?.text ?? { text: resolvedText, ...resolvedMarks },
            path: resolvedPath ?? null,
          })
        : zeroWidth;
    const emptyLeaf = (
      <React.Fragment key={JSON.stringify([nodeKey, renderRevision, 'empty'])}>
        {renderEmptyTextLeaf({
          empty: {
            placeholder,
            placeholderAs,
            placeholderDir,
            placeholderRef,
            placeholderStyle,
            zeroWidth: resolvedZeroWidth,
          },
          path: resolvedPath,
          renderLeaf,
          renderPlaceholder,
          text: resolvedMarks,
        })}
      </React.Fragment>
    );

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
    <>
      {needsExternalGuard && nodeKey && runtime ? (
        <NativeProjectionClaimGuard nodeKey={nodeKey} runtime={runtime} />
      ) : null}
      <EditableTextContent
        runtime={runtime}
        textRef={ref ? combinedRef : boundRef}
      >
        {(bindTextRef) => {
          if (renderText) {
            const textProps: RenderTextProps = {
              attributes: {
                'data-editor-dom-sync': domTextSync.enabled
                  ? (true as const)
                  : undefined,
                'data-editor-dom-sync-reason': domTextSync.reason ?? undefined,
                'data-editor-node': 'text' as const,
                'data-editor-node-key': nodeKeyDOMValue,
                ref: bindTextRef,
              },
              children: content,
              text: { text: resolvedText, ...resolvedMarks },
            };

            return isElementFactoryRenderer(renderText) ? (
              renderText(textProps)
            ) : (
              <RenderCallback props={textProps} render={renderText} />
            );
          }

          return (
            <EditorText
              domSync={domTextSync.enabled}
              domSyncReason={domTextSync.reason}
              path={path}
              ref={bindTextRef}
              nodeKey={nodeKey}
            >
              {content}
            </EditorText>
          );
        }}
      </EditableTextContent>
    </>
  );
};
