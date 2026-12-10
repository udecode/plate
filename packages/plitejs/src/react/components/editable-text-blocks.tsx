import React, {
  type TextareaHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from 'react';

import {
  type Ancestor,
  type Descendant,
  type NamedRootKey,
  NodeApi,
  type Path,
  PathApi,
  RangeApi,
  type RootKey,
  type NodeKey,
  type Element as ElementNode,
  type Text as TextNode,
} from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import {
  flushEditorViewState,
  getLastDeliveredCommitVersion,
} from '../../core/public-state';
import { markRootViewInteraction } from '../../core/root-target';
import { resolveTextZeroWidthDisplay } from '../../core/text-display-segments';
import { countCoreWork } from '../../core/work';
import { isDOMElement, isDOMNode, isDOMText } from '../../dom';
import {
  type DOMCoverageCopyPolicy,
  type DOMCoverageReason,
  type DOMCoverageSelectionPolicy,
  type DOMCoverageSession,
  createDOMGeometryKernel,
  EDITOR_TO_PLACEHOLDER_ELEMENT,
  IS_NODE_MAP_DIRTY,
  setEditableRootReveal,
} from '../../dom/internal';
import { isElementFactoryRenderer } from '../../internal/dom-text-sync';
import type { HeightMapFoldedInterval } from '../../layout/height-map';
import {
  ElementContext,
  ElementNodeKeyContext,
  PliteContentRootContext,
  PliteUnknownElementRendererContext,
  type RenderUnknownElementRenderer,
  usePliteContentRootContext,
} from '../context';
import {
  useDecorationManager,
  useOwnerDecorationSources,
  usePliteContainerBlockDecorations,
} from '../decoration-context';
import {
  type ContainerBlockDecorations,
  ROOT_CONTAINER_KEY,
  type ResolvedBlockFold,
} from '../decoration-source';
import { canSkipRendererForRetainedTextFlow } from '../dom-text-sync';
import {
  resolveEffectiveRole,
  resolveVirtualizedFlowItemRole,
} from '../editable/aria-roles';
import {
  type EditableDropResult,
  type EditableHistoryReplayEvent,
  type EditablePasteResult,
  type EditablePointerSelectionEndHandler,
  findMountedEditableDOMRuntime,
  type NodeSelectionFocus,
  getMountedEditableDOMRuntime,
} from '../editable/editable-dom-runtime';
import { assertExternalTextSchema } from '../editable/external-text-binding';
import { assignForwardedRef } from '../editable/input-router';
import {
  createViewHandlerBinder,
  isDOMHandler,
} from '../editable/interaction-owner';
import { useRootInteractionController } from '../editable/root-interaction-controller';
import {
  useDescendantCaretOwnerPaths,
  usePlaceholderValue,
  useRootNodeKeys,
  useSelectionPaths,
} from '../editable/root-selector-sources';
import {
  type Editor,
  getNodeKeyDOMValue,
  isEditor as editorIsEditor,
  isInline as editorIsInline,
  toInternalRoot,
} from '../editable/runtime-editor-api';
import {
  readNodeByKey,
  readPathByNodeKey,
  readRuntimeNode,
} from '../editable/runtime-live-state';
import { resolveViewBoundaryDOMPoint } from '../editable/selection-projected-dom';
import {
  type EditorVirtualizationOptions,
  useEditorVirtualization,
} from '../editable/use-editor-virtualization';
import type { ExternalTextOptions } from '../external-text';
import {
  useEditableDOMRuntime,
  useClaimEditableDOMCommit,
} from '../hooks/use-claim-editable-dom-commit';
import { useEditorContext } from '../hooks/use-editor-context';
import { useEditorFocused } from '../hooks/use-editor-focused';
import { useInheritedReadOnly } from '../hooks/use-editor-read-only';
import {
  callShouldUpdate,
  useEditorSelector,
  useRequiredEditorSelectorContext,
} from '../hooks/use-editor-selector';
import { useOptionalEditorViewState } from '../hooks/use-editor-view-state';
import { usePath } from '../hooks/use-element-path';
import { useImperativeTextFlow, useRootHydrated } from '../hooks/use-hydrated';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { shouldUpdateMountedNodeRender } from '../hooks/use-node-selector';
import { useDeclaredContentRoot } from '../hooks/use-plite-content-root';
import {
  getDOMTextRenderRevision,
  recordDrawnBlockDirection,
  usePliteNodeRefWithEnv,
} from '../hooks/use-plite-node-ref';
import { useRequiredPliteRuntimeContext } from '../hooks/use-plite-runtime';
import { useSelectionGeometry } from '../hooks/use-selection-geometry';
import {
  createPliteInactiveSelectionDecorationSource,
  createPliteInactiveSelectionStore,
  registerPliteInactiveSelectionFocus,
  resolvePliteInactiveSelectionBlur,
  setPliteInactiveSelectionVisible,
} from '../inactive-selection';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import type { EditorContextValue } from '../plugin/with-react';
import {
  createRangeGeometryOwner,
  type ViewportRect,
  useRangeGeometryOwner,
} from '../range-geometry';
import {
  createPliteGridSelectionDecorationSource,
  createPliteMultiRangeSelectionDecorationSource,
} from '../selection-decorations';
import {
  buildContentRootInstanceKey,
  createContentRootSlotKey,
} from '../slot-arrival';
import { useOptionalPliteViewContext } from '../view-context';
import {
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
  subscribePliteViewSelection,
} from '../view-selection';
import { EditableViewportBoundary } from '../viewport-boundary';
import { PaginationViewportBridgeContext } from '../viewport-bridge';
import {
  createEditableViewportPlan,
  type EditableViewportPlan,
} from '../viewport-plan';
import { BlockFoldHost, BlockWidgetHost } from './decoration-widget-host';
import {
  type DOMCoverageBoundaryMaterializePayload,
  DOMCoverageBoundaryRange,
  DOMCoverageSelfBoundary,
} from './dom-coverage-boundary';
import {
  type EditableDOMBeforeInputHandler,
  EditableDOMRoot,
  type EditableHandlerContext,
  type EditableKeyDownHandler,
} from './editable';
import {
  EditableBlockFlow,
  canAttemptNativeBlockFlow,
  type EditorDOMSpec,
} from './editable-block-flow';
import {
  createDOMSpecRenderLeaf,
  normalizeDOMElementSpec,
  renderDOMElementSpecToReact,
} from './editable-block-flow-spec';
import {
  isEditableTextNode,
  readEditableDescendantBinding,
} from './editable-descendant-binding';
import { EditableExternalText } from './editable-external-text';
import { sameDescendantBinding, sameNodeKeys } from './editable-node-equality';
import {
  getEditableElementRenderer,
  useEditableElementBoundaryGuards,
} from './editable-rendered-element';
import {
  DecoratedEditableText,
  type RenderLeafProps,
  type RenderPlaceholderProps,
  type RenderTextProps,
} from './editable-text';
import {
  type EditableBlockEnv,
  EditableBlockEnvContext,
  EditableTextFlow,
  type EditableTextFlowEntry,
} from './editable-text-flow';
import { SurfaceRoot } from './plite';
import { EditorElement } from './plite-element';
import { EditorSpacer } from './plite-spacer';
import { InlineVoidShell, VoidShell } from './plite-void-shell';

const indexContainerBlockDecorations = (
  decorations: ContainerBlockDecorations<ReactNode>
) => {
  const foldByStartKey = new Map<NodeKey, ResolvedBlockFold<ReactNode>>();
  const foldedContinuationKeys = new Set<NodeKey>();

  for (const fold of decorations.folds) {
    foldByStartKey.set(fold.fromNodeKey, fold);
    for (let index = 1; index < fold.coveredNodeKeys.length; index++) {
      foldedContinuationKeys.add(fold.coveredNodeKeys[index]);
    }
  }

  return {
    foldByStartKey,
    foldedContinuationKeys,
    hasAny:
      decorations.folds.length > 0 || decorations.widgetsByTargetKey.size > 0,
    widgetsByTargetKey: decorations.widgetsByTargetKey,
  };
};

const EMPTY_OWNER_HANDLERS: Partial<EditorContentProps> = Object.freeze({});

const useStableOwnerHandlers = (props: object) => {
  const handlers: Partial<EditorContentProps> = Object.fromEntries(
    Object.entries(props).filter(([name, value]) => isDOMHandler(name, value))
  );
  const [kept, setKept] = React.useState(handlers);
  const keptHandlers: Partial<Record<string, unknown>> = kept;
  const changed =
    Object.keys(keptHandlers).length !== Object.keys(handlers).length ||
    Object.entries(handlers).some(
      ([name, handler]) => keptHandlers[name] !== handler
    );

  if (changed) setKept(handlers);

  return changed ? handlers : kept;
};

export type EditableDOMCoverageBoundaryScope =
  | {
      from: number;
      to?: number;
      type: 'children';
    }
  | {
      type: 'self';
    };

export type EditableDOMCoverageBoundaryPlaceholderContext = {
  materialize: () => void;
};

export type EditableDOMCoverageBoundaryMaterializePayload =
  DOMCoverageBoundaryMaterializePayload;

export type EditableDOMCoverageBoundaryProps = {
  boundaryId?: string;
  children?: ReactNode;
  copyPolicy?: DOMCoverageCopyPolicy;
  mounted?: boolean;
  onMaterialize?: (payload: DOMCoverageBoundaryMaterializePayload) => void;
  reason?: DOMCoverageReason;
  renderPlaceholder?: (
    context: EditableDOMCoverageBoundaryPlaceholderContext
  ) => ReactNode;
  scope: EditableDOMCoverageBoundaryScope;
  selectionPolicy?: DOMCoverageSelectionPolicy;
};

type EditableContentRootViewport = {
  /**
   * The root's top-level blocks in view, such as the shapes a camera shows.
   * The slot also mounts the blocks the selection's ends are in, and hides
   * each run of the others behind a boundary whose copy reads the model.
   */
  mountedKeys: ReadonlySet<NodeKey>;
  /**
   * Brings `path` into view, such as when the selection moves into a block
   * outside `mountedKeys`. `editor.api.dom.scrollIntoView` calls it with
   * `align` `'auto'` for a mounted path, point or range in this root, and
   * `'auto'` leaves a block already in view where it is. It adds the block at
   * `path[0]` to `mountedKeys` before or on the next render, and returns false
   * when it cannot.
   */
  reveal: (path: Path, align?: 'auto' | 'center' | 'end' | 'start') => boolean;
};

type EditableContentRootSlotOptions = {
  ariaLabel?: string;
  /** Focus the content root's editable surface when it mounts. */
  autoFocus?: boolean;
  className?: string;
  disableDefaultStyles?: boolean;
  id?: string;
  /**
   * The element that takes focus in place of this root's editable when the
   * editor moves focus here, as after an undo, on a click that selects an
   * object or on a call to `editor.api.dom.focus()`. It takes focus only while
   * no range is shown into this root and the root's own selection is none or
   * a node selection of its top-level blocks, including a node selection the
   * root kept while the caret was in another root. Once the element holds
   * focus, that kept node selection becomes the selection again, so a key the
   * element handles acts on it. It does not come back when the element's focus
   * handler leaves focus on another element, asks for focus elsewhere or
   * changes the selection. A focus call made inside an update or a read focuses
   * the editable instead, as on a root without this element. When the render
   * that follows a focus call replaces the element, focus falls to the page.
   * Give the element `contentEditable={false}`: one that inherits editing runs
   * the editable's own focus handler, which in Firefox moves focus to the
   * editable. Unless the element is a control, such as a button, the editor
   * reads no keys from it, so it must handle the keys it needs, such as undo
   * and redo.
   */
  nodeSelectionFocus?: NodeSelectionFocus;
  placeholder?: ReactNode;
  readOnly?: boolean;
  spellCheck?: TextareaHTMLAttributes<HTMLDivElement>['spellCheck'];
  style?: CSSProperties;
  tabIndex?: number;
  /** Mount only some of the root's top-level blocks, such as a board's shapes in view. */
  viewport?: EditableContentRootViewport;
};

type EditableContentRootSlotRenderers<
  TElement extends ElementNode = ElementNode,
> = {
  renderElement?: RenderElementRenderer<TElement>;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
  renderText?: (props: RenderTextProps) => ReactNode;
  renderUnknownElement?: RenderUnknownElementRenderer<TElement>;
  renderVoid?: RenderVoidRenderer<TElement>;
};

/**
 * Render slots passed to custom element renderers for child projection,
 * external text views, DOM coverage boundaries, and schema-owned content roots.
 */
export type EditableElementSlots = {
  children: (range?: { from?: number; to?: number }) => ReactNode;
  /** Delegate one exact-one-Text block to an adapter while the editor owns its value. */
  externalText: <TConfig = undefined>(
    options: ExternalTextOptions<TConfig>
  ) => ReactNode;
  /**
   * Renders model-present content whose editable DOM may be intentionally
   * absent, such as closed accordion bodies or inactive tab panels.
   */
  contentBoundary: (props: EditableDOMCoverageBoundaryProps) => ReactNode;
  /** Render a schema-owned child content root declared on the element's `contentRoots`. */
  contentRoot: (
    slot: string,
    options?: EditableContentRootSlotOptions
  ) => ReactNode;
};

const createContentBoundaryId = (
  nodeKey: string,
  scope: EditableDOMCoverageBoundaryScope
) => {
  if (scope.type === 'self') {
    return `content-boundary:${nodeKey}:self`;
  }

  return `content-boundary:${nodeKey}:children:${scope.from}:${
    scope.to ?? scope.from
  }`;
};

const createEditableElementSlots = <TElement extends ElementNode = ElementNode>(
  editor: ReturnType<typeof useEditorContext>,
  props: {
    coverage: DOMCoverageSession | undefined;
    element: TElement;
    renderElement?: RenderElementRenderer<TElement>;
    renderChildren: (from?: number, to?: number) => ReactNode;
    elementKey: NodeKey;
    isVoid: boolean;
    renderLeaf?: (props: RenderLeafProps) => ReactNode;
    renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
    renderText?: (props: RenderTextProps) => ReactNode;
    renderVoid?: RenderVoidRenderer<TElement>;
    ownerPath: Path;
    nodeKey: string;
  }
): EditableElementSlots => {
  const renderContentBoundary = ({
    boundaryId,
    children,
    copyPolicy,
    mounted = true,
    onMaterialize,
    reason,
    renderPlaceholder,
    scope,
    selectionPolicy,
  }: EditableDOMCoverageBoundaryProps) => {
    const resolvedBoundaryId =
      boundaryId ?? createContentBoundaryId(props.nodeKey, scope);
    const materialize = () => {
      props.coverage?.materializeBoundary(resolvedBoundaryId, 'programmatic');
    };
    const placeholder = renderPlaceholder
      ? renderPlaceholder({ materialize })
      : children;
    const hidden = !mounted;

    if (scope.type === 'self') {
      const content = mounted ? (children ?? props.renderChildren()) : null;

      return (
        <DOMCoverageSelfBoundary
          boundaryId={resolvedBoundaryId}
          content={content}
          copyPolicy={copyPolicy}
          hidden={hidden}
          onMaterialize={onMaterialize}
          reason={reason}
          selectionPolicy={selectionPolicy}
        >
          {placeholder}
        </DOMCoverageSelfBoundary>
      );
    }

    const to = scope.to ?? scope.from;
    const content = mounted
      ? (children ?? props.renderChildren(scope.from, to))
      : null;

    return (
      <DOMCoverageBoundaryRange
        boundaryId={resolvedBoundaryId}
        content={content}
        copyPolicy={copyPolicy}
        from={scope.from}
        hidden={hidden}
        onMaterialize={onMaterialize}
        reason={reason}
        selectionPolicy={selectionPolicy}
        to={to}
      >
        {placeholder}
      </DOMCoverageBoundaryRange>
    );
  };

  return {
    children: (range = {}) =>
      props.renderChildren(range.from, range.to ?? range.from),
    externalText: <TConfig,>({
      adapter,
      ariaLabel,
      config,
      fallback,
    }: ExternalTextOptions<TConfig>) => {
      assertExternalTextSchema(editor, props.element);
      if (!ariaLabel.trim()) {
        throw new Error('externalText requires a nonempty ariaLabel.');
      }
      return (
        <EditableExternalText
          adapter={adapter}
          ariaLabel={ariaLabel}
          config={config as TConfig}
          elementKey={props.elementKey}
          fallback={fallback}
          renderFallbackChildren={(childKeys) =>
            childKeys.map((childKey) => (
              <EditableDescendantNode
                key={childKey}
                nodeKey={childKey}
                renderElement={props.renderElement}
                renderLeaf={props.renderLeaf}
                renderPlaceholder={props.renderPlaceholder}
                renderText={props.renderText}
                renderVoid={props.renderVoid}
              />
            ))
          }
        />
      );
    },
    contentBoundary: renderContentBoundary,
    contentRoot: (slot, options = {}) => {
      const childCount = props.element.children.length;

      return (
        <>
          {childCount > 0 && !props.isVoid
            ? renderContentBoundary({
                boundaryId: `content-root:${props.nodeKey}:${slot}`,
                copyPolicy: 'exclude',
                mounted: false,
                reason: 'app-hidden',
                scope: {
                  from: 0,
                  to: childCount - 1,
                  type: 'children',
                },
                selectionPolicy: 'skip',
              })
            : null}
          <EditableContentRootSlot
            element={props.element}
            options={options}
            ownerKey={props.elementKey}
            ownerPath={props.ownerPath}
            renderers={
              {
                renderElement: props.renderElement,
                renderLeaf: props.renderLeaf,
                renderPlaceholder: props.renderPlaceholder,
                renderText: props.renderText,
                renderVoid: props.renderVoid,
              } as EditableContentRootSlotRenderers
            }
            slot={slot}
          />
        </>
      );
    },
  };
};

function EditableContentRootSlot({
  element,
  options,
  ownerKey,
  ownerPath: initialOwnerPath,
  renderers,
  slot,
}: {
  element: ElementNode;
  options: EditableContentRootSlotOptions;
  ownerKey: NodeKey;
  ownerPath: Path;
  renderers: EditableContentRootSlotRenderers;
  slot: string;
}) {
  const ownerEditor = useEditorContext();
  const ownerPath = usePath() ?? initialOwnerPath;
  const runtimeOwner = getEditorRuntimeOwner(ownerEditor);
  const ownerRoot = toInternalRoot(
    ownerEditor.read((state) => state.view.root())
  );
  const root = useDeclaredContentRoot(element, slot);
  const ownerSources = useOwnerDecorationSources();
  const { instance: rawParentInstance, owner: rawParentOwner } =
    usePliteContentRootContext();
  const parentInstance =
    rawParentInstance &&
    rawParentInstance.runtimeOwner === runtimeOwner &&
    rawParentInstance.childRoot === ownerRoot
      ? rawParentInstance
      : null;
  const parentOwner =
    rawParentOwner &&
    rawParentInstance?.runtimeOwner === runtimeOwner &&
    rawParentOwner.childRoot === ownerRoot
      ? rawParentOwner
      : null;
  const ownerReadOnly = useInheritedReadOnly();
  const [slotMountId] = React.useState(createContentRootSlotKey);
  const contentRootOwner = React.useMemo(
    () => ({
      childRoot: root,
      ownerPath,
      ownerRoot,
      ...(parentOwner ? { parent: parentOwner } : {}),
    }),
    [ownerPath, ownerRoot, parentOwner, root]
  );
  const contentRootInstance = React.useMemo(() => {
    const paneKey = parentInstance?.paneKey ?? ownerRoot;
    const parentKey = parentInstance?.instanceKey ?? `${paneKey}:${ownerRoot}`;
    const hop = {
      ownerKey,
      ownerRoot,
      root,
      slot,
      slotMountId,
    };

    return {
      childRoot: root,
      hops: parentInstance ? [...parentInstance.hops, hop] : [hop],
      instanceKey: buildContentRootInstanceKey(parentKey, ownerKey, slot, root),
      paneKey,
      runtimeOwner,
    };
  }, [
    ownerKey,
    ownerRoot,
    parentInstance,
    root,
    runtimeOwner,
    slot,
    slotMountId,
  ]);

  const contentRootContextValue = React.useMemo(
    () => ({
      instance: contentRootInstance,
      owner: contentRootOwner,
    }),
    [contentRootInstance, contentRootOwner]
  );

  return (
    <PliteContentRootContext value={contentRootContextValue}>
      <SurfaceRoot
        decorations={ownerSources}
        editor={ownerEditor}
        nested
        readOnly={Boolean(options.readOnly)}
        root={root}
      >
        <EditableContentRootView
          options={options}
          ownerEditor={ownerEditor}
          ownerKey={ownerKey}
          ownerPath={ownerPath}
          ownerReadOnly={ownerReadOnly}
          ownerRoot={ownerRoot}
          renderers={renderers}
          root={root}
          slot={slot}
        />
      </SurfaceRoot>
    </PliteContentRootContext>
  );
}

function EditableContentRootView({
  options,
  ownerEditor,
  ownerKey,
  ownerPath,
  ownerReadOnly,
  ownerRoot,
  renderers,
  root,
  slot,
}: {
  options: EditableContentRootSlotOptions;
  ownerEditor: Editor;
  ownerKey: string;
  ownerPath: Path;
  ownerReadOnly: boolean;
  ownerRoot: RootKey;
  renderers: EditableContentRootSlotRenderers;
  root: RootKey;
  slot: string;
}) {
  const {
    ariaLabel,
    autoFocus,
    className,
    disableDefaultStyles,
    id,
    nodeSelectionFocus,
    placeholder,
    spellCheck,
    style,
    tabIndex,
    viewport,
  } = options;
  const {
    renderElement,
    renderLeaf,
    renderPlaceholder,
    renderText,
    renderUnknownElement,
    renderVoid,
  } = renderers;
  const editor = useEditorContext();
  const renderedBy = useEditableDOMRuntime();
  const ownerHandlers =
    (renderedBy?.ownerHandlers as Partial<EditorContentProps> | null) ??
    EMPTY_OWNER_HANDLERS;
  const viewReadOnly = useOptionalEditorViewState(
    editor,
    'readOnly',
    (view) => view.isReadOnly(),
    false,
    true
  );
  const surfaceReadOnly = Boolean(options.readOnly || ownerReadOnly);
  const readOnly = surfaceReadOnly || viewReadOnly;
  useIsomorphicLayoutEffect(() => {
    flushEditorViewState(editor);
  }, [editor, surfaceReadOnly]);
  const {
    getMountedContentViewEditor,
    registerContentRootOwner,
    registerHistoryStepSlot,
  } = useRequiredPliteRuntimeContext();
  const passesNodeSelectionFocus = nodeSelectionFocus !== undefined;
  const stepSlot = React.useMemo(
    () => ({
      nodeSelectionFocus: passesNodeSelectionFocus,
      owner: ownerKey,
      parent: ownerEditor,
      renderedBy,
      slot,
    }),
    [ownerEditor, ownerKey, passesNodeSelectionFocus, renderedBy, slot]
  );
  // The step recorder reads this slot for an edit its content makes in a
  // layout effect on first mount, which runs before this view's own.
  React.useInsertionEffect(() => {
    registerHistoryStepSlot(editor, stepSlot);
  }, [editor, registerHistoryStepSlot, stepSlot]);
  const { owner: contentRootOwner } = usePliteContentRootContext();
  const registeredOwner = React.useMemo(
    () =>
      contentRootOwner && contentRootOwner.childRoot === root
        ? contentRootOwner
        : { childRoot: root, ownerPath, ownerRoot },
    [contentRootOwner, ownerPath, ownerRoot, root]
  );
  useIsomorphicLayoutEffect(
    () => registerContentRootOwner(editor, registeredOwner, stepSlot),
    [editor, registerContentRootOwner, registeredOwner, stepSlot]
  );
  const externalMouseGestureRef = React.useRef(false);
  const getViewEditor = React.useCallback(
    (target: RootKey) =>
      target === root ? editor : getMountedContentViewEditor(target),
    [editor, getMountedContentViewEditor, root]
  );
  const rootInteraction = useRootInteractionController({
    disabled: readOnly,
    editor,
    getMountedViewEditor: getViewEditor,
    root,
    selection: 'restore',
  });
  const onMouseDownCapture = React.useCallback<
    React.MouseEventHandler<HTMLDivElement>
  >(
    (event) => {
      externalMouseGestureRef.current = event.defaultPrevented;

      if (!externalMouseGestureRef.current) {
        const targetNode = isDOMNode(event.target) ? event.target : null;
        const targetElement = isDOMElement(targetNode)
          ? targetNode
          : isDOMText(targetNode)
            ? targetNode.parentElement
            : null;
        const targetEditable = targetElement?.closest<HTMLElement>(
          '[data-editor="true"]'
        );
        const targetRuntime = targetEditable
          ? findMountedEditableDOMRuntime(targetEditable)
          : null;
        const isOwnTarget =
          !!targetNode &&
          event.currentTarget.contains(targetNode) &&
          (!targetRuntime ||
            getEditorRuntimeOwner(targetRuntime.editor) ===
              getEditorRuntimeOwner(editor));

        if (isOwnTarget) {
          markRootViewInteraction(editor);
        }
        rootInteraction.onMouseDownCapture(event);
      }
    },
    [editor, rootInteraction]
  );
  const onMouseUpCapture = React.useCallback<
    React.MouseEventHandler<HTMLDivElement>
  >(
    (event) => {
      if (!externalMouseGestureRef.current) {
        rootInteraction.onMouseUpCapture(event);
      }
      externalMouseGestureRef.current = false;
    },
    [rootInteraction]
  );
  const onMouseMoveCapture = React.useCallback<
    React.MouseEventHandler<HTMLDivElement>
  >(
    (event) => {
      if (!externalMouseGestureRef.current) {
        rootInteraction.onMouseMoveCapture(event);
      }
    },
    [rootInteraction]
  );
  const editableProps: EditorContentProps = {
    ...ownerHandlers,
    'aria-label': ariaLabel,
    autoFocus,
    className,
    disableDefaultStyles,
    id,
    placeholder,
    readOnly: surfaceReadOnly,
    renderElement,
    renderLeaf,
    renderPlaceholder,
    renderText,
    renderUnknownElement,
    renderVoid,
    spellCheck,
    style,
    tabIndex: tabIndex ?? (readOnly ? undefined : 0),
  };

  return (
    <div
      contentEditable={false}
      data-editor-content-root-owner-path={ownerPath.join(',')}
      data-editor-content-root-owner-root={ownerRoot}
      data-editor-content-root-slot={slot}
      onMouseDownCapture={onMouseDownCapture}
      onMouseMoveCapture={onMouseMoveCapture}
      onMouseUpCapture={onMouseUpCapture}
      suppressContentEditableWarning
    >
      {viewport ? (
        <EditableContentRootWindow
          {...editableProps}
          nodeSelectionFocus={nodeSelectionFocus}
          viewport={viewport}
        />
      ) : (
        <EditableInner
          {...editableProps}
          nodeSelectionFocus={nodeSelectionFocus}
        />
      )}
    </div>
  );
}

function EditableContentRootWindow({
  viewport: { mountedKeys, reveal },
  ...props
}: EditorContentProps & {
  nodeSelectionFocus?: NodeSelectionFocus;
  viewport: EditableContentRootViewport;
}) {
  const [composingNodeKey, setComposingNodeKey] =
    React.useState<NodeKey | null>(null);
  const topLevelNodeKeys = useRootNodeKeys();
  const selectionPaths = useSelectionPaths(true);
  const descendantCaretOwnerPaths = useDescendantCaretOwnerPaths(true);
  const composingIndex =
    composingNodeKey === null ? -1 : topLevelNodeKeys.indexOf(composingNodeKey);
  const viewportPlan = React.useMemo(
    () => ({
      ...createEditableViewportPlan({
        coordinateSpace: 'canvas',
        indexes: [
          ...topLevelNodeKeys.flatMap((key, index) =>
            mountedKeys.has(key) ? [index] : []
          ),
          ...(selectionPaths?.flatMap((path) => path.slice(0, 1)) ?? []),
          ...descendantCaretOwnerPaths.flatMap((path) => path.slice(0, 1)),
          ...(composingIndex >= 0 ? [composingIndex] : []),
        ],
        scrollToPath: reveal,
        sizeAtIndex: () => 0,
        startAtIndex: () => 0,
        topLevelNodeKeys,
        totalSize: 0,
      }),
      revealMounted: reveal,
      shownTopLevelNodeKeys: mountedKeys,
    }),
    [
      composingIndex,
      descendantCaretOwnerPaths,
      mountedKeys,
      reveal,
      selectionPaths,
      topLevelNodeKeys,
    ]
  );

  return (
    <EditableInner
      {...props}
      onComposingTopLevelKeyChange={setComposingNodeKey}
      viewportPlan={viewportPlan}
    />
  );
}

export type RenderElementProps<TElement extends ElementNode = ElementNode> =
  TElement extends ElementNode
    ? {
        attributes: {
          contentEditable?: false;
          'data-editor-inline'?: true;
          'data-editor-node': 'element';
          'data-editor-node-key': string;
          'data-editor-void'?: true;
          /** The direction of a text block's first letter, absent when none decides. */
          dir?: 'ltr' | 'rtl';
          /**
           * Binds and places the element. It changes when the node or its page
           * placement changes, so a ref merge must change with it and pass a
           * detach on as a call with `null`.
           */
          ref: React.RefCallback<HTMLElement>;
        };
        children: ReactNode;
        element: TElement;
        isInline: boolean;
        slots: EditableElementSlots;
      }
    : never;

export type RenderElementRenderer<TElement extends ElementNode = ElementNode> =
  (props: RenderElementProps<TElement>) => ReactNode;

/**
 * Props passed to `renderVoid` for rendering a void element's visible content
 * inside the runtime-managed void shell.
 */
export type RenderVoidProps<TElement extends ElementNode = ElementNode> = {
  /** The rendered void element node. */
  element: TElement;
  /** Element render slots available to void renderers (`slots.contentRoot` for schema-owned child roots). */
  slots: {
    contentRoot: EditableElementSlots['contentRoot'];
  };
};

type RenderVoidRenderer<TElement extends ElementNode = ElementNode> = (
  props: RenderVoidProps<TElement>
) => ReactNode;

const EditableRenderedVoid = <TElement extends ElementNode = ElementNode>({
  children,
  element,
  isInline,
  renderVoid,
  slots,
}: {
  children: ReactNode;
  element: TElement;
  isInline: boolean;
  renderVoid?: RenderVoidRenderer<TElement>;
  slots?: RenderVoidProps<TElement>['slots'];
}) => {
  const content = renderVoid && slots ? renderVoid({ element, slots }) : null;

  return isInline ? (
    <InlineVoidShell content={content}>{children}</InlineVoidShell>
  ) : (
    <VoidShell content={content}>{children}</VoidShell>
  );
};

const resolveTextZeroWidth = ({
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

type EditableDOMHandlers<TAttributes> = {
  [K in keyof TAttributes]: K extends `on${string}`
    ? NonNullable<TAttributes[K]> extends (event: infer E) => void
      ? (event: E, context: EditableHandlerContext) => void
      : TAttributes[K]
    : TAttributes[K];
};

/**
 * Each DOM handler gets an `EditableHandlerContext` after its event, whose
 * `editor` is the view whose editable runs it. An editable skips an event
 * inside a content root's editable, which runs the same handlers on the
 * content root's view.
 */
export type EditorContentProps<
  TElement extends ElementNode = ElementNode,
  TRoot extends RootKey = RootKey,
> = {
  autoFocus?: boolean;
  className?: string;
  disableDefaultStyles?: boolean;
  /** Declarative native DOM specs resolved before `renderElement` and `renderLeaf` across SSR, React, and BlockFlow. */
  domSpec?: EditorDOMSpec<TElement>;
  id?: string;
  ignoreBlankEditableRootClicks?: boolean;
  onDOMBeforeInput?: EditableDOMBeforeInputHandler;
  onHistoryReplay?: (event: EditableHistoryReplayEvent) => void;
  onKeyDown?: EditableKeyDownHandler;
  /**
   * Called once for each paste this editable handles through its built-in
   * formats: after the paste commits (`inserted: true`), or when no format
   * can insert it or a format claims it with an empty slice
   * (`inserted: false`). A diagnostic with `impact: 'lossy'` means pasted
   * content was left out.
   *
   * Not called when `onPaste` or a plugin command handles the paste without
   * the built-in formats, or when this editable unmounts before the paste
   * settles. An `onPaste` handler that inserts through
   * `editor.api.dom.clipboard.insertData` during the paste gets that
   * insertion's result.
   */
  onPasteResult?: (result: EditablePasteResult) => void;
  /**
   * Called once after a primary pointer press (mouse, touch, or pen) that began
   * on this editable's own text has its final text range: after the release's
   * import and every later write of that press, such as a drag released outside
   * the editable, a click inside selected text that collapses it, or a touch
   * long-press word selection. Not called for a press on a control, an external
   * text host or a nested editor, for a cancelled scroll or pinch, when the
   * press ends in a node selection, or when a key other than a modifier, a
   * composition, a native drag, a blur, another press or an unmount comes
   * first.
   */
  onPointerSelectionEnd?: EditablePointerSelectionEndHandler;
  /** Reports a drop this Editable lands: the transfer outcome, or the data it inserted. */
  onDropResult?: (result: EditableDropResult) => void;
  placeholder?: ReactNode;
  readOnly?: boolean;
  ref?: React.Ref<HTMLDivElement>;
  renderElement?: RenderElementRenderer<TElement>;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
  renderText?: (props: RenderTextProps) => ReactNode;
  renderUnknownElement?: RenderUnknownElementRenderer<TElement>;
  renderVoid?: RenderVoidRenderer<TElement>;
  root?: NamedRootKey<TRoot>;
  scrollSelectionIntoView?: (
    editor: Editor,
    domRange: globalThis.Range
  ) => void;
  spellCheck?: TextareaHTMLAttributes<HTMLDivElement>['spellCheck'];
  style?: CSSProperties;
  /**
   * Enable top-level viewport virtualization for large documents.
   * Defaults to `false`. Pass `true` for default options (`threshold: 0`,
   * `estimatedBlockSize: 32`, `overscan: 2`) or an options object.
   */
  virtualized?: boolean | EditorVirtualizationOptions;
} & EditableDOMHandlers<
  Omit<
    TextareaHTMLAttributes<HTMLDivElement>,
    | 'autoFocus'
    | 'children'
    | 'className'
    | 'id'
    | 'onKeyDown'
    | 'placeholder'
    | 'readOnly'
    | 'spellCheck'
    | 'style'
  >
>;

const EMPTY_CONTAINER_BLOCK_INDEX = Object.freeze({
  foldByStartKey: new Map<NodeKey, ResolvedBlockFold<ReactNode>>(),
  foldedContinuationKeys: new Set<NodeKey>(),
  hasAny: false,
  widgetsByTargetKey: new Map(),
});

const subscribeNoStructural = () => () => {};
const getNoStructural = () => false;
const getZeroSnapshot = () => 0;

const EditableBlockEnvProvider = ({
  children,
  domSpecElement,
}: {
  children: ReactNode;
  domSpecElement?: EditorDOMSpec<any>['element'];
}) => {
  const editor = useEditorContext();
  const selectorContext = useRequiredEditorSelectorContext();
  const editableRuntime = useEditableDOMRuntime();
  const decorationStore = useDecorationManager();
  const hydrated = useRootHydrated();
  const canRenderImperativeTextFlow = useImperativeTextFlow();
  const subscribeStructural = React.useCallback(
    (listener: () => void) =>
      decorationStore
        ? decorationStore.subscribeStructuralPresence(listener)
        : subscribeNoStructural(),
    [decorationStore]
  );
  const getStructural = React.useCallback(
    () => decorationStore?.hasStructuralDecorations() ?? false,
    [decorationStore]
  );
  const hasStructuralDecorations = React.useSyncExternalStore(
    decorationStore ? subscribeStructural : subscribeNoStructural,
    decorationStore ? getStructural : getNoStructural,
    decorationStore ? getStructural : getNoStructural
  );
  const env = React.useMemo<EditableBlockEnv>(
    () => ({
      canRenderImperativeTextFlow,
      decorationStore,
      domSpecElement,
      editableRuntime,
      editor,
      hasStructuralDecorations,
      hydrated,
      selectorContext,
    }),
    [
      canRenderImperativeTextFlow,
      decorationStore,
      domSpecElement,
      editableRuntime,
      editor,
      hasStructuralDecorations,
      hydrated,
      selectorContext,
    ]
  );

  return (
    <EditableBlockEnvContext value={env}>{children}</EditableBlockEnvContext>
  );
};

type DescendantBindingResult = ReturnType<typeof readEditableDescendantBinding>;

type DescendantBindingSlot = {
  commit: (
    renderSnapshot: number,
    binding: DescendantBindingResult,
    editor: EditableBlockEnv['editor'],
    editableRuntime: EditableBlockEnv['editableRuntime'],
    nodeKey: NodeKey,
    renderLeaf: ((props: RenderLeafProps) => ReactNode) | undefined,
    renderText: ((props: RenderTextProps) => ReactNode) | undefined,
    commitVersion: number
  ) => void;
  getCommittedCommitVersion: () => number;
  getSnapshot: () => number;
  read: (
    editor: EditableBlockEnv['editor'],
    editableRuntime: EditableBlockEnv['editableRuntime'],
    nodeKey: NodeKey,
    renderLeaf: ((props: RenderLeafProps) => ReactNode) | undefined,
    renderText: ((props: RenderTextProps) => ReactNode) | undefined,
    renderSnapshot: number
  ) => DescendantBindingResult;
  subscribe: (listener: () => void) => () => void;
  update: () => void;
};

const createDescendantBindingSlot = (
  initialEditor: EditableBlockEnv['editor'],
  initialRuntime: EditableBlockEnv['editableRuntime'],
  initialNodeKey: NodeKey,
  initialRenderLeaf: ((props: RenderLeafProps) => ReactNode) | undefined,
  initialRenderText: ((props: RenderTextProps) => ReactNode) | undefined
): DescendantBindingSlot => {
  let committedBinding: DescendantBindingResult | null = null;
  let committedVersion = -1;
  let committedCommitVersion = -1;
  let evaluatedCommitVersion = -1;
  let editor = initialEditor;
  let editableRuntime = initialRuntime;
  let nodeKey = initialNodeKey;
  let renderLeaf = initialRenderLeaf;
  let renderText = initialRenderText;
  let listener: (() => void) | null = null;
  let version = 0;

  const evaluate = (
    curEditor: EditableBlockEnv['editor'],
    curRuntime: EditableBlockEnv['editableRuntime'],
    curNodeKey: NodeKey,
    curRenderLeaf: ((props: RenderLeafProps) => ReactNode) | undefined,
    curRenderText: ((props: RenderTextProps) => ReactNode) | undefined
  ): DescendantBindingResult => {
    const { node, path } = readNodeByKey(curEditor, curNodeKey);

    return readEditableDescendantBinding({
      editor: curEditor,
      held: curRuntime?.compositionLease?.heldChildren(curNodeKey) ?? null,
      node,
      path,
      renderLeaf: curRenderLeaf,
      renderText: curRenderText,
    });
  };

  const sameWithLease = (
    curRuntime: EditableBlockEnv['editableRuntime'],
    curNodeKey: NodeKey,
    drawn: DescendantBindingResult | null,
    next: DescendantBindingResult
  ) =>
    (drawn !== null &&
      !!curRuntime?.compositionLease?.keepsDrawn(curNodeKey) &&
      (next.node === null ||
        (drawn.ownRenderRevision === next.ownRenderRevision &&
          sameNodeKeys(drawn.childNodeKeys, next.childNodeKeys)))) ||
    sameDescendantBinding(drawn, next);

  return {
    commit: (
      renderSnapshot,
      binding,
      nextEditor,
      nextRuntime,
      nextNodeKey,
      nextRenderLeaf,
      nextRenderText,
      nextCommitVersion
    ) => {
      if (version !== renderSnapshot) {
        return;
      }
      committedBinding = binding;
      committedVersion = version;
      committedCommitVersion = nextCommitVersion;
      editor = nextEditor;
      editableRuntime = nextRuntime;
      nodeKey = nextNodeKey;
      renderLeaf = nextRenderLeaf;
      renderText = nextRenderText;
    },
    getCommittedCommitVersion: () => committedCommitVersion,
    getSnapshot: () => version,
    read: (
      curEditor,
      curRuntime,
      curNodeKey,
      curRenderLeaf,
      curRenderText,
      renderSnapshot
    ) => {
      const inputsChanged =
        editor !== curEditor ||
        editableRuntime !== curRuntime ||
        nodeKey !== curNodeKey ||
        renderLeaf !== curRenderLeaf ||
        renderText !== curRenderText;

      if (
        committedBinding !== null &&
        !inputsChanged &&
        renderSnapshot !== committedVersion &&
        renderSnapshot === version &&
        evaluatedCommitVersion ===
          getLastDeliveredCommitVersion(getEditorRuntimeOwner(curEditor))
      ) {
        return committedBinding;
      }

      const next = evaluate(
        curEditor,
        curRuntime,
        curNodeKey,
        curRenderLeaf,
        curRenderText
      );
      evaluatedCommitVersion = getLastDeliveredCommitVersion(
        getEditorRuntimeOwner(curEditor)
      );

      return committedBinding !== null &&
        sameWithLease(curRuntime, curNodeKey, committedBinding, next)
        ? committedBinding
        : next;
    },
    subscribe: (nextListener: () => void) => {
      listener = nextListener;

      return () => {
        if (listener === nextListener) {
          listener = null;
        }
      };
    },
    update: () => {
      const drawn = committedBinding;

      if (!drawn) return;
      countCoreWork('selectorVisits');
      const next = evaluate(
        editor,
        editableRuntime,
        nodeKey,
        renderLeaf,
        renderText
      );

      if (sameWithLease(editableRuntime, nodeKey, drawn, next)) return;
      committedBinding = next;
      evaluatedCommitVersion = getLastDeliveredCommitVersion(
        getEditorRuntimeOwner(editor)
      );
      version += 1;
      listener?.();
    },
  };
};

const useFastDescendantBinding = ({
  editableRuntime,
  editor,
  nodeKey,
  renderLeaf,
  renderText,
  selectorContext,
}: {
  editableRuntime: EditableBlockEnv['editableRuntime'];
  editor: EditableBlockEnv['editor'];
  nodeKey: NodeKey;
  renderLeaf: ((props: RenderLeafProps) => ReactNode) | undefined;
  renderText: ((props: RenderTextProps) => ReactNode) | undefined;
  selectorContext: EditableBlockEnv['selectorContext'];
}) => {
  const [slot] = React.useState<DescendantBindingSlot>(() =>
    createDescendantBindingSlot(
      editor,
      editableRuntime,
      nodeKey,
      renderLeaf,
      renderText
    )
  );

  const renderSnapshot = React.useSyncExternalStore(
    slot.subscribe,
    slot.getSnapshot,
    slot.getSnapshot
  );

  const binding = slot.read(
    editor,
    editableRuntime,
    nodeKey,
    renderLeaf,
    renderText,
    renderSnapshot
  );

  const renderedCommitVersion = getLastDeliveredCommitVersion(
    getEditorRuntimeOwner(editor)
  );

  useIsomorphicLayoutEffect(() => {
    slot.commit(
      renderSnapshot,
      binding,
      editor,
      editableRuntime,
      nodeKey,
      renderLeaf,
      renderText,
      renderedCommitVersion
    );
  });

  const { addEventListener } = selectorContext;

  useIsomorphicLayoutEffect(() => {
    const unsubscribe = addEventListener(slot.update, {
      nodeKey,
      profileId: 'runtime-node',
      runtimeEventSource: 'render',
      shouldUpdate: (change) =>
        callShouldUpdate(
          editor,
          (innerChange) =>
            shouldUpdateMountedNodeRender(editor, nodeKey, innerChange),
          change
        ),
    });

    if (
      getLastDeliveredCommitVersion(getEditorRuntimeOwner(editor)) !==
      slot.getCommittedCommitVersion()
    ) {
      slot.update();
    }

    return unsubscribe;
  }, [addEventListener, editor, nodeKey, slot]);

  return binding;
};

type EditableDescendantNodeProps<TElement extends ElementNode> = {
  hasParentElementContext?: boolean;
  measureElement?: (element: HTMLElement | null) => void;
  placeholder?: ReactNode;
  placeholderRef?: React.RefCallback<HTMLElement>;
  renderElement?: RenderElementRenderer<TElement>;
  renderLeaf?: (props: RenderLeafProps) => ReactNode;
  renderPlaceholder?: (props: RenderPlaceholderProps) => ReactNode;
  renderText?: (props: RenderTextProps) => ReactNode;
  renderUnknownElement?: RenderUnknownElementRenderer<TElement>;
  renderVoid?: RenderVoidRenderer<TElement>;
  nodeKey: NodeKey;
  renderChildrenOverride?: (from?: number, to?: number) => ReactNode;
  topLevelIndex?: number;
};

const EditableFallbackElementContext = ({
  children,
  editor,
  parent,
  parentPath,
}: {
  children: ReactNode;
  editor: EditableBlockEnv['editor'];
  parent: Ancestor | undefined;
  parentPath: Path;
}) => {
  if (React.use(ElementNodeKeyContext) !== null) {
    return children;
  }

  const parentNodeKey =
    parent && NodeApi.isElement(parent) ? editor.key(parent) : null;

  return (
    <ElementNodeKeyContext value={parentNodeKey}>
      <ElementContext
        value={
          parent && NodeApi.isElement(parent) && parentNodeKey
            ? {
                element: parent,
                nodeKey: parentNodeKey,
                path: parentPath,
              }
            : null
        }
      >
        {children}
      </ElementContext>
    </ElementNodeKeyContext>
  );
};

const renderEditableDescendantNodeBody = <TElement extends ElementNode>({
  bindNodeRef,
  binding,
  canRenderImperativeTextFlow,
  containerBlockIndex,
  coverage,
  editor,
  env,
  hasChildTextStructural,
  hasParentElementContext = false,
  lease,
  nodeKey,
  nodeKeyDOMValue,
  placeholder,
  placeholderRef,
  renderChildrenOverride,
  renderElement,
  renderLeaf,
  renderPlaceholder,
  renderText,
  renderUnknownElement,
  renderVoid,
  topLevelIndex,
  usesElementFactory,
}: EditableDescendantNodeProps<TElement> & {
  bindNodeRef: React.RefCallback<HTMLElement>;
  binding: DescendantBindingResult;
  canRenderImperativeTextFlow: boolean;
  containerBlockIndex: ReturnType<typeof indexContainerBlockDecorations>;
  coverage: DOMCoverageSession | undefined;
  editor: EditableBlockEnv['editor'];
  env?: EditableBlockEnv;
  hasChildTextStructural: boolean;
  lease:
    | NonNullable<EditableBlockEnv['editableRuntime']>['compositionLease']
    | undefined;
  nodeKeyDOMValue: string | undefined;
  renderUnknownElement: RenderUnknownElementRenderer<TElement> | undefined;
  usesElementFactory: boolean;
}) => {
  const {
    childNodeKeys,
    direction,
    drawnChildren,
    directTextChildNodes,
    isInline: inline,
    isUnknownElement,
    isVoid: voidNode,
    node,
    ownRenderRevision,
    path,
    renderRevision,
  } = binding;

  if (!node || !path) {
    return null;
  }

  if (path) {
    IS_NODE_MAP_DIRTY.set(editor, false);
  }

  if (isEditableTextNode(node)) {
    const { text: _text, ...marks } = node;
    const parent = readRuntimeNode(editor, path.slice(0, -1));
    const parentChildren =
      parent && NodeApi.isElement(parent) ? parent.children : null;
    const isLast =
      parentChildren != null && path.at(-1) === parentChildren.length - 1;

    const content = (
      <DecoratedEditableText
        isLast={isLast}
        key={`${nodeKey}:${renderRevision}`}
        marks={marks}
        path={path}
        placeholder={placeholder}
        placeholderRef={placeholderRef}
        renderLeaf={renderLeaf}
        renderPlaceholder={renderPlaceholder}
        renderText={renderText}
        nodeKey={nodeKey}
        editorNode={node}
        text={node.text}
        zeroWidth={resolveTextZeroWidth({ editor, node, path })}
      />
    );
    if (hasParentElementContext) {
      return content;
    }

    return (
      <EditableFallbackElementContext
        editor={editor}
        parent={parent && NodeApi.isAncestor(parent) ? parent : undefined}
        parentPath={path.slice(0, -1)}
      >
        {content}
      </EditableFallbackElementContext>
    );
  }

  recordDrawnBlockDirection(editor, nodeKey, direction);

  const attributes = {
    ...(voidNode && inline ? { contentEditable: false as const } : {}),
    'data-editor-inline': inline ? (true as const) : undefined,
    'data-editor-node': 'element' as const,
    'data-editor-node-key': nodeKeyDOMValue,
    'data-editor-void': voidNode ? (true as const) : undefined,
    ...(topLevelIndex !== undefined ? { 'data-index': topLevelIndex } : {}),
    dir: direction,
    ref: bindNodeRef,
  };
  const held = drawnChildren !== node.children;
  const childPathAt = (childNodeKey: NodeKey, index: number) =>
    (held ? readPathByNodeKey(editor, childNodeKey) : null) ??
    ([...path, index] as Path);
  const isModelChildAt = (child: Descendant, index: number) =>
    node.children[index] === child;
  const renderDirectTextChild = (
    childNodeKey: NodeKey,
    child: Descendant | undefined,
    index: number
  ) => {
    if (!child || !isEditableTextNode(child) || renderLeaf || renderText) {
      return null;
    }

    const childPath = childPathAt(childNodeKey, index);
    const { text: _text, ...marks } = child;

    if (isModelChildAt(child, index)) {
      IS_NODE_MAP_DIRTY.set(editor, false);
    }

    return (
      <DecoratedEditableText
        isLast={index === drawnChildren.length - 1}
        key={`${childNodeKey}:${getDOMTextRenderRevision(editor, [
          childNodeKey,
        ])}`}
        marks={marks}
        path={childPath}
        placeholder={placeholder}
        placeholderRef={placeholderRef}
        renderLeaf={renderLeaf}
        renderPlaceholder={renderPlaceholder}
        renderText={renderText}
        nodeKey={childNodeKey}
        editorNode={child}
        text={child.text}
        zeroWidth={resolveTextZeroWidth({
          editor,
          node: child,
          path: childPath,
        })}
      />
    );
  };
  const renderChild = (childNodeKey: NodeKey, index: number) => {
    const directText = renderDirectTextChild(
      childNodeKey,
      drawnChildren[index],
      index
    );
    return directText ? (
      <EditableDirectTextNode key={childNodeKey}>
        {directText}
      </EditableDirectTextNode>
    ) : env ? (
      <MemoEditableDescendantNodeFast
        env={env}
        hasParentElementContext
        key={childNodeKey}
        placeholder={placeholder}
        placeholderRef={placeholderRef}
        renderElement={renderElement}
        renderLeaf={renderLeaf}
        renderPlaceholder={renderPlaceholder}
        renderText={renderText}
        renderVoid={renderVoid}
        nodeKey={childNodeKey}
      />
    ) : (
      <EditableDescendantNode
        hasParentElementContext
        key={childNodeKey}
        placeholder={placeholder}
        placeholderRef={placeholderRef}
        renderElement={renderElement}
        renderLeaf={renderLeaf}
        renderPlaceholder={renderPlaceholder}
        renderText={renderText}
        renderVoid={renderVoid}
        nodeKey={childNodeKey}
      />
    );
  };
  const canRenderDirectTextFlow = directTextChildNodes.every((textNode) => {
    if (!textNode) return false;

    const { text: _text, ...marks } = textNode;

    return (
      canSkipRendererForRetainedTextFlow(renderLeaf, { marks }) &&
      canSkipRendererForRetainedTextFlow(renderText, { marks })
    );
  });
  const renderChildrenContent = (from = 0, to = childNodeKeys.length - 1) => {
    if (childNodeKeys.length === 0 || to < from) {
      return null;
    }

    if (
      !canRenderImperativeTextFlow ||
      !canRenderDirectTextFlow ||
      hasChildTextStructural ||
      containerBlockIndex.hasAny ||
      directTextChildNodes.length !== childNodeKeys.length
    ) {
      if (!containerBlockIndex.hasAny) {
        return childNodeKeys
          .slice(from, to + 1)
          .map((childNodeKey, offset) =>
            renderChild(childNodeKey, from + offset)
          );
      }

      const items: ReactNode[] = [];

      for (let index = from; index <= to; index++) {
        const childNodeKey = childNodeKeys[index];
        const isComposingChild = Boolean(lease?.keepsDrawn(childNodeKey));

        if (
          !isComposingChild &&
          containerBlockIndex.foldedContinuationKeys.has(childNodeKey)
        ) {
          continue;
        }
        const fold = containerBlockIndex.foldByStartKey.get(childNodeKey);

        if (
          fold &&
          !fold.coveredNodeKeys.some((coveredKey) =>
            lease?.keepsDrawn(coveredKey)
          )
        ) {
          items.push(<BlockFoldHost fold={fold} key={`bf:${fold.identity}`} />);
          continue;
        }
        const widgets =
          containerBlockIndex.widgetsByTargetKey.get(childNodeKey);

        if (widgets && widgets.before.length > 0) {
          for (const widget of widgets.before) {
            items.push(
              <BlockWidgetHost key={`bw:${widget.identity}`} widget={widget} />
            );
          }
        }
        items.push(renderChild(childNodeKey, index));
        if (widgets && widgets.after.length > 0) {
          for (const widget of widgets.after) {
            items.push(
              <BlockWidgetHost key={`bw:${widget.identity}`} widget={widget} />
            );
          }
        }
      }

      return items;
    }

    const children: ReactNode[] = [];
    let index = from;

    while (index <= to) {
      const child = directTextChildNodes[index];

      if (!child || child.text.length === 0) {
        children.push(renderChild(childNodeKeys[index], index));
        index += 1;
        continue;
      }

      const entries: EditableTextFlowEntry[] = [];
      const firstIndex = index;

      while (index <= to) {
        const textNode = directTextChildNodes[index];

        if (!textNode || textNode.text.length === 0) break;
        const childNodeKey = childNodeKeys[index];

        entries.push({
          isLast: index === drawnChildren.length - 1,
          node: textNode,
          nodeKey: childNodeKey,
        });
        index += 1;
      }
      IS_NODE_MAP_DIRTY.set(editor, false);
      const lastEntry = entries.at(-1);

      children.push(
        <EditableTextFlow
          entries={entries}
          key={`text-flow:${entries[0].nodeKey}:${lastEntry?.nodeKey}:${firstIndex}:${entries.length}`}
        />
      );
    }

    return children;
  };
  const renderChildren = (from?: number, to?: number) =>
    renderChildrenOverride
      ? renderChildrenOverride(from, to)
      : renderChildrenContent(from ?? 0, to ?? childNodeKeys.length - 1);
  let cachedSlots: EditableElementSlots | undefined;
  const getSlots = () =>
    (cachedSlots ??= createEditableElementSlots(editor, {
      coverage,
      element: node as TElement,
      elementKey: nodeKey,
      isVoid: voidNode,
      nodeKey: nodeKeyDOMValue ?? nodeKey,
      ownerPath: path,
      renderChildren,
      renderElement,
      renderLeaf,
      renderPlaceholder,
      renderText,
      renderVoid,
    }));

  const wrapElementContext = (content: ReactNode) => (
    <ElementNodeKeyContext
      key={`${nodeKey}:${ownRenderRevision}`}
      value={nodeKey}
    >
      <ElementContext value={{ element: node, nodeKey, path }}>
        {content}
      </ElementContext>
    </ElementNodeKeyContext>
  );

  if (isUnknownElement) {
    const unknownAttributes = {
      ...attributes,
      contentEditable: false as const,
      'data-unknown-element': node.type,
    };

    if (renderUnknownElement) {
      return wrapElementContext(
        renderUnknownElement({
          attributes: unknownAttributes,
          element: node as TElement,
          inline,
        })
      );
    }

    return wrapElementContext(
      inline ? (
        <span {...unknownAttributes}>{node.type}</span>
      ) : (
        <div {...unknownAttributes} style={{ position: 'relative' }}>
          {node.type}
        </div>
      )
    );
  }

  if (voidNode && renderVoid) {
    const slots = getSlots();

    return wrapElementContext(
      <EditableRenderedVoid
        element={node as TElement}
        isInline={inline}
        renderVoid={renderVoid}
        slots={{ contentRoot: slots.contentRoot }}
      >
        {renderChildren()}
      </EditableRenderedVoid>
    );
  }

  const domSpecElement = env?.domSpecElement;
  const hasChildRoots =
    'childRoots' in node &&
    node.childRoots !== undefined &&
    node.childRoots !== null;

  if (domSpecElement && !voidNode && !hasChildRoots) {
    const rawSpec = domSpecElement(node, {
      editor,
      isInline: inline,
      isVoid: false,
    });

    if (rawSpec !== null) {
      const normalizedSpec = normalizeDOMElementSpec(rawSpec);

      if (normalizedSpec) {
        return wrapElementContext(
          renderDOMElementSpecToReact(
            normalizedSpec,
            attributes,
            renderChildren()
          )
        );
      }
    }
  }

  const nodeRenderElement = renderElement;

  if (nodeRenderElement) {
    const renderElementProps = {
      attributes,
      element: node as TElement,
      get children() {
        const children = renderChildren();

        return voidNode && !inline ? (
          <EditorSpacer>{children}</EditorSpacer>
        ) : (
          children
        );
      },
      isInline: inline,
      get slots() {
        return getSlots();
      },
    } as unknown as RenderElementProps<TElement>;

    return wrapElementContext(
      usesElementFactory
        ? nodeRenderElement(renderElementProps)
        : React.createElement(getEditableElementRenderer(nodeRenderElement), {
            path,
            props: renderElementProps,
          })
    );
  }

  if (voidNode) {
    if (!path) return null;

    return wrapElementContext(
      <EditableRenderedVoid element={node as TElement} isInline={inline}>
        {renderChildren()}
      </EditableRenderedVoid>
    );
  }

  return wrapElementContext(
    <EditorElement
      style={inline ? undefined : { position: 'relative' }}
      as={inline ? 'span' : 'div'}
      dir={direction}
      isInline={inline}
    >
      {renderChildren()}
    </EditorElement>
  );
};

type FastStructuralState = Readonly<{
  containerBlockIndex: ReturnType<typeof indexContainerBlockDecorations>;
  hasChildTextStructural: boolean;
}>;

const EMPTY_FAST_STRUCTURAL_STATE: FastStructuralState = Object.freeze({
  containerBlockIndex: EMPTY_CONTAINER_BLOCK_INDEX,
  hasChildTextStructural: false,
});

const createFastStructuralTracker = () => {
  let cachedContainerDecorations: ContainerBlockDecorations<ReactNode> | null =
    null;
  let cachedContainerIndex: ReturnType<typeof indexContainerBlockDecorations> =
    EMPTY_CONTAINER_BLOCK_INDEX;
  let cachedState: FastStructuralState = EMPTY_FAST_STRUCTURAL_STATE;
  let pinnedHasChildTextStructural = false;
  let boundStore: EditableBlockEnv['decorationStore'] = null;
  let boundKey: NodeKey | null = null;
  let cachedSubscribe: ((listener: () => void) => () => void) | null = null;
  let version = 0;

  return {
    getSnapshot: () => version,
    getSubscribe: (
      decorationStore: EditableBlockEnv['decorationStore'],
      hasStructuralDecorations: boolean,
      nodeKey: NodeKey
    ): ((listener: () => void) => () => void) => {
      if (!hasStructuralDecorations || !decorationStore) {
        return subscribeNoStructural;
      }
      if (
        cachedSubscribe &&
        boundStore === decorationStore &&
        boundKey === nodeKey
      ) {
        return cachedSubscribe;
      }
      boundStore = decorationStore;
      boundKey = nodeKey;
      cachedSubscribe = (onStoreChange: () => void) => {
        const handleChange = () => {
          version += 1;
          onStoreChange();
        };
        const unsubscribeContainer = decorationStore.subscribeBlockContainer(
          nodeKey,
          handleChange
        );
        const unsubscribeStructural =
          decorationStore.subscribeStructural(handleChange);
        const unsubscribePresence =
          decorationStore.subscribeStructuralPresence(handleChange);

        return () => {
          unsubscribeContainer();
          unsubscribeStructural();
          unsubscribePresence();
        };
      };

      return cachedSubscribe;
    },
    read: (
      decorationStore: EditableBlockEnv['decorationStore'],
      hasStructuralDecorations: boolean,
      editableRuntime: EditableBlockEnv['editableRuntime'],
      nodeKey: NodeKey,
      childNodeKeys: readonly NodeKey[],
      _version: number
    ): {
      compositionPinsFlow: boolean;
      rawHasChildTextStructural: boolean;
      state: FastStructuralState;
    } => {
      if (!hasStructuralDecorations || !decorationStore) {
        pinnedHasChildTextStructural = false;
        cachedContainerDecorations = null;
        cachedContainerIndex = EMPTY_CONTAINER_BLOCK_INDEX;
        cachedState = EMPTY_FAST_STRUCTURAL_STATE;
        return {
          compositionPinsFlow: false,
          rawHasChildTextStructural: false,
          state: EMPTY_FAST_STRUCTURAL_STATE,
        };
      }

      const rawContainer = decorationStore.getBlockDecorationsSnapshot(nodeKey);

      if (rawContainer !== cachedContainerDecorations) {
        cachedContainerDecorations = rawContainer;
        cachedContainerIndex =
          rawContainer.folds.length === 0 &&
          rawContainer.widgetsByTargetKey.size === 0
            ? EMPTY_CONTAINER_BLOCK_INDEX
            : indexContainerBlockDecorations(rawContainer);
      }

      let rawHasChildTextStructural = false;

      for (const childKey of childNodeKeys) {
        if (decorationStore.hasTextStructuralDecoration(childKey)) {
          rawHasChildTextStructural = true;
          break;
        }
      }

      const compositionPinsFlow = Boolean(
        editableRuntime?.compositionLease?.keepsDrawn(nodeKey) ||
        editableRuntime?.state.isComposing
      );

      if (!compositionPinsFlow) {
        pinnedHasChildTextStructural = rawHasChildTextStructural;
      }

      const hasChildTextStructural = compositionPinsFlow
        ? pinnedHasChildTextStructural
        : rawHasChildTextStructural;

      if (
        cachedState.containerBlockIndex !== cachedContainerIndex ||
        cachedState.hasChildTextStructural !== hasChildTextStructural
      ) {
        cachedState = {
          containerBlockIndex: cachedContainerIndex,
          hasChildTextStructural,
        };
      }

      return {
        compositionPinsFlow,
        rawHasChildTextStructural,
        state: cachedState,
      };
    },
    releaseCompositionPin: (nextRaw: boolean) => {
      if (pinnedHasChildTextStructural !== nextRaw) {
        pinnedHasChildTextStructural = nextRaw;
        version += 1;
      }
    },
  };
};

const useEditableDescendantNodeFast = <TElement extends ElementNode>(
  props: EditableDescendantNodeProps<TElement>,
  env: EditableBlockEnv
) => {
  const {
    nodeKey,
    placeholder,
    placeholderRef,
    renderChildrenOverride,
    renderElement,
    renderLeaf,
    renderPlaceholder,
    renderText,
    renderUnknownElement,
    renderVoid,
  } = props;
  const {
    decorationStore,
    editableRuntime,
    editor,
    hasStructuralDecorations,
    hydrated,
    selectorContext,
  } = env;

  useIsomorphicLayoutEffect(() => {
    editableRuntime?.claimReactCommit();
  }, [
    editableRuntime,
    nodeKey,
    placeholder,
    placeholderRef,
    renderChildrenOverride,
    renderElement,
    renderLeaf,
    renderPlaceholder,
    renderText,
    renderUnknownElement,
    renderVoid,
  ]);

  const coverage = editableRuntime?.domCoverage;
  const lease = editableRuntime?.compositionLease;
  const nodeKeyDOMValue = hydrated ? nodeKey : getNodeKeyDOMValue(nodeKey);

  const binding = useFastDescendantBinding({
    editableRuntime,
    editor,
    nodeKey,
    renderLeaf,
    renderText,
    selectorContext,
  });

  const { childNodeKeys, isUnknownElement, node, ownRenderRevision, path } =
    binding;
  const usesElementFactory = isElementFactoryRenderer(renderElement);

  useEditableElementBoundaryGuards(
    usesElementFactory && node && !isEditableTextNode(node) && !isUnknownElement
      ? node
      : null,
    usesElementFactory && path && !isUnknownElement ? path : null,
    ownRenderRevision
  );

  const [structuralTracker] = React.useState(createFastStructuralTracker);
  const [compositionPinVersion, setCompositionPinVersion] = React.useState(0);

  const structuralVersion = React.useSyncExternalStore(
    structuralTracker.getSubscribe(
      decorationStore,
      hasStructuralDecorations,
      nodeKey
    ),
    hasStructuralDecorations ? structuralTracker.getSnapshot : getZeroSnapshot,
    getZeroSnapshot
  );

  const {
    compositionPinsFlow,
    rawHasChildTextStructural,
    state: structural,
  } = structuralTracker.read(
    decorationStore,
    hasStructuralDecorations,
    editableRuntime,
    nodeKey,
    childNodeKeys,
    structuralVersion + compositionPinVersion
  );

  useIsomorphicLayoutEffect(() => {
    if (
      !hasStructuralDecorations ||
      !compositionPinsFlow ||
      rawHasChildTextStructural === structural.hasChildTextStructural ||
      !editableRuntime
    ) {
      return undefined;
    }

    return editableRuntime.subscribeCompositionEnd(() => {
      if (!lease?.keepsDrawn(nodeKey)) {
        structuralTracker.releaseCompositionPin(rawHasChildTextStructural);
        setCompositionPinVersion((value) => value + 1);
      }
    });
  }, [
    compositionPinsFlow,
    editableRuntime,
    hasStructuralDecorations,
    lease,
    nodeKey,
    rawHasChildTextStructural,
    structural.hasChildTextStructural,
    structuralTracker,
  ]);

  const canRenderImperativeTextFlow =
    env.canRenderImperativeTextFlow && !renderChildrenOverride;
  const bindNodeRef = usePliteNodeRefWithEnv(
    editor,
    editableRuntime,
    decorationStore,
    nodeKey,
    node,
    null
  );
  const { measureElement } = props;
  const combinedNodeRef = React.useCallback(
    (el: HTMLElement | null) => {
      bindNodeRef(el);
      measureElement?.(el);
    },
    [bindNodeRef, measureElement]
  );

  const fallbackRenderUnknownElement = React.useContext(
    PliteUnknownElementRendererContext
  );
  const contextRenderUnknownElement = (editableRuntime?.renderUnknownElement ??
    fallbackRenderUnknownElement) as
    | RenderUnknownElementRenderer<TElement>
    | undefined;

  return renderEditableDescendantNodeBody({
    ...props,
    bindNodeRef: measureElement ? combinedNodeRef : bindNodeRef,
    binding,
    canRenderImperativeTextFlow,
    containerBlockIndex: structural.containerBlockIndex,
    coverage,
    editor,
    env,
    hasChildTextStructural: structural.hasChildTextStructural,
    lease,
    nodeKeyDOMValue,
    renderUnknownElement: renderUnknownElement ?? contextRenderUnknownElement,
    usesElementFactory,
  });
};

const EditableDescendantNodeFast = <TElement extends ElementNode>(
  props: EditableDescendantNodeProps<TElement> & { env: EditableBlockEnv }
) => useEditableDescendantNodeFast(props, props.env);

const MemoEditableDescendantNodeFast = React.memo(
  EditableDescendantNodeFast
) as typeof EditableDescendantNodeFast;

const EditableDescendantNodeInEnvInner = <TElement extends ElementNode>(
  props: EditableDescendantNodeProps<TElement>
) => {
  const env = React.useContext(EditableBlockEnvContext);

  return useEditableDescendantNodeFast(props, env as EditableBlockEnv);
};

const EditableDescendantNodeInEnv = React.memo(
  EditableDescendantNodeInEnvInner
) as typeof EditableDescendantNodeInEnvInner;

const EditableDescendantNodeInner = <TElement extends ElementNode>(
  props: EditableDescendantNodeProps<TElement>
) => {
  const env = React.useContext(EditableBlockEnvContext);

  if (!env) {
    return (
      <EditableBlockEnvProvider>
        <EditableDescendantNodeInEnv {...props} />
      </EditableBlockEnvProvider>
    );
  }

  return <EditableDescendantNodeFast {...props} env={env} />;
};

const EditableDirectTextNode = ({ children }: { children: ReactNode }) => {
  useClaimEditableDOMCommit();

  return children;
};

const EditableDescendantNode = React.memo(
  EditableDescendantNodeInner
) as typeof EditableDescendantNodeInner;

const EditableViewportEffects = ({
  editor,
  keys,
  plan,
  rootRef,
  scroll,
}: {
  editor: ReactRuntimeEditor;
  keys: readonly NodeKey[];
  plan: EditableViewportPlan;
  rootRef: React.RefObject<HTMLDivElement | null>;
  scroll: (path: Path, align?: 'auto' | 'center' | 'end' | 'start') => boolean;
}) => {
  const selectedViewportPaths = useSelectionPaths(true);

  useIsomorphicLayoutEffect(() => {
    const root = rootRef.current;

    if (!root) return undefined;

    const stopReveal = setEditableRootReveal(root, {
      revealCulled: plan.revealMounted ?? scroll,
      revealMounted: plan.revealMounted,
    });
    const stopMaterialize = getMountedEditableDOMRuntime(
      editor,
      root
    )?.domCoverage.registerMaterializeHandler((boundary, _reason, options) => {
      if (
        boundary.reason !== 'viewport-virtualization' ||
        boundary.ownerPath.length > 0
      ) {
        return false;
      }
      const path =
        options.rangeRole === 'focus'
          ? (options.range?.focus.path ?? options.range?.anchor.path)
          : (options.range?.anchor.path ?? options.range?.focus.path);
      const targetIndex = path?.[0] ?? boundary.coveredPathRanges[0]?.anchor[0];

      if (typeof targetIndex !== 'number') return false;
      plan.requestMount?.(targetIndex);
      if (path) plan.scrollToPath(path, 'center');
      return true;
    });

    return () => {
      stopMaterialize?.();
      stopReveal();
    };
  }, [editor, plan, rootRef, scroll]);

  const lastViewportScrollPathKeyRef = React.useRef<string | null>(null);

  useIsomorphicLayoutEffect(() => {
    const anchorPath = selectedViewportPaths?.[0];
    const focusPath = selectedViewportPaths?.at(-1);

    if (!anchorPath) {
      lastViewportScrollPathKeyRef.current = null;
      return;
    }

    const lastCommit = editor.read((state) => state.lastCommit());

    if (lastCommit?.changed.hasAny('text')) return;

    const isPathShown = (path: Path) => {
      const shownKeys = plan.shownTopLevelNodeKeys;
      const blockKey = keys[path[0] ?? -1];

      if (shownKeys) {
        return blockKey !== undefined && shownKeys.has(blockKey);
      }

      const node = editor.read((state) => state.nodes.get(path)?.[0]);

      return Boolean(node && editor.api.dom.resolveDOMNode(node));
    };

    const anchorShown = isPathShown(anchorPath);
    const targetPath =
      anchorShown && focusPath && !PathApi.equals(anchorPath, focusPath)
        ? focusPath
        : anchorPath;
    const targetPathKey = targetPath.join('.');
    const targetShown =
      targetPath === anchorPath ? anchorShown : isPathShown(targetPath);

    if (targetShown) {
      lastViewportScrollPathKeyRef.current = targetPathKey;
      return;
    }
    if (lastViewportScrollPathKeyRef.current === targetPathKey) return;

    plan.requestMount?.(targetPath[0] ?? 0);
    if (plan.scrollToPath(targetPath, 'center')) {
      lastViewportScrollPathKeyRef.current = targetPathKey;
    }
  }, [editor, keys, plan, selectedViewportPaths]);

  return null;
};

type EditableInnerVirtualizationBridgeProps<
  TElement extends ElementNode = ElementNode,
> = {
  contentProps: EditorContentProps<TElement> & {
    nodeSelectionFocus?: NodeSelectionFocus;
    onComposingTopLevelKeyChange?: (nodeKey: NodeKey | null) => void;
    viewportPlan?: EditableViewportPlan | null;
  };
  editor: EditorContextValue;
  onComposingTopLevelKeyChangeProp?: (nodeKey: NodeKey | null) => void;
  shared: EditableInnerShared;
  virtualized: EditorContentProps['virtualized'];
};

type EditableInnerResolved = {
  onComposingTopLevelKeyChange?: (nodeKey: NodeKey | null) => void;
  onVirtualizedRootChange?: (node: HTMLDivElement | null) => void;
  topLevelNodeKeys?: readonly NodeKey[];
  viewportPlan: EditableViewportPlan | null;
};

const EditableInnerVirtualizedBridge = <
  TElement extends ElementNode = ElementNode,
>({
  contentProps,
  editor,
  onComposingTopLevelKeyChangeProp,
  onResolved,
  shared,
  viewportPlanProp,
  virtualized,
}: Partial<
  Pick<EditableInnerVirtualizationBridgeProps<TElement>, 'contentProps'>
> &
  Omit<EditableInnerVirtualizationBridgeProps<TElement>, 'contentProps'> & {
    onResolved?: React.Dispatch<
      React.SetStateAction<EditableInnerResolved | null>
    >;
    viewportPlanProp?: EditableViewportPlan | null;
  }) => {
  const active = viewportPlanProp === undefined && Boolean(virtualized);
  const topLevelNodeKeys = useRootNodeKeys(active);
  const [rootElement, setRootElement] = React.useState<HTMLDivElement | null>(
    null
  );
  const {
    isConfigured,
    onComposingTopLevelKeyChange: virtOnComposing,
    viewportPlan: virtPlan,
  } = useEditorVirtualization({
    editableRoot: shared.editableRoot,
    editor,
    foldedIntervals: shared.effectiveFoldedIntervals,
    hasActiveCompositionLease: shared.hasActiveCompositionLease,
    rootElement,
    topLevelNodeKeys,
    virtualized: active ? virtualized : false,
  });
  const configuredRef = React.useRef(isConfigured);

  React.useInsertionEffect(() => {
    configuredRef.current = isConfigured;
  }, [isConfigured]);

  useIsomorphicLayoutEffect(() => {
    const cur = isConfigured
      ? shared.inactiveSelectionEditableRef.current
      : null;

    if (cur) setRootElement((prev) => (prev === cur ? prev : cur));
  }, [shared.inactiveSelectionEditableRef, isConfigured]);

  const onVirtualizedRootChange = React.useCallback(
    (node: HTMLDivElement | null) => {
      if (configuredRef.current) {
        setRootElement((prev) => (prev === node ? prev : node));
      }
    },
    []
  );
  const onComposing =
    onComposingTopLevelKeyChangeProp ?? (active ? virtOnComposing : undefined);
  const viewportPlan = viewportPlanProp ?? virtPlan;
  const resolved = React.useMemo<EditableInnerResolved>(
    () => ({
      onComposingTopLevelKeyChange: onComposing,
      onVirtualizedRootChange: active ? onVirtualizedRootChange : undefined,
      topLevelNodeKeys: active ? topLevelNodeKeys : undefined,
      viewportPlan,
    }),
    [
      active,
      onComposing,
      onVirtualizedRootChange,
      topLevelNodeKeys,
      viewportPlan,
    ]
  );

  useIsomorphicLayoutEffect(() => {
    onResolved?.(resolved);
  }, [onResolved, resolved]);

  useIsomorphicLayoutEffect(
    () => () => {
      onResolved?.(null);
    },
    [onResolved]
  );

  return onResolved || !contentProps ? null : (
    <EditableInnerBody
      contentProps={contentProps}
      resolved={resolved}
      shared={shared}
    />
  );
};

const EditableInner = <TElement extends ElementNode = ElementNode>(
  props: EditorContentProps<TElement> & {
    nodeSelectionFocus?: NodeSelectionFocus;
    onComposingTopLevelKeyChange?: (nodeKey: NodeKey | null) => void;
    viewportPlan?: EditableViewportPlan | null;
  }
) => {
  const {
    onComposingTopLevelKeyChange: onComposingTopLevelKeyChangeProp,
    viewportPlan: viewportPlanProp,
    virtualized = false,
  } = props;
  const editor = useEditorContext();
  const editableRoot = toInternalRoot(
    editor.read((state) => state.view.root())
  );
  const inactiveSelectionEditableRef = React.useRef<HTMLDivElement | null>(
    null
  );
  const rootBlockDecorations =
    usePliteContainerBlockDecorations(ROOT_CONTAINER_KEY);
  const rootBlockIndex = React.useMemo(
    () => indexContainerBlockDecorations(rootBlockDecorations),
    [rootBlockDecorations]
  );
  const activeRootLease =
    getMountedEditableDOMRuntime(editor)?.compositionLease;
  const hasActiveCompositionLease = Boolean(activeRootLease?.held);
  const [foldPlaceholderHeights, setFoldPlaceholderHeights] = React.useState<
    ReadonlyMap<NodeKey, number>
  >(() => new Map());
  const rootBlockFolds = rootBlockDecorations.folds;
  const rootBlockFoldsRef = React.useRef(rootBlockFolds);

  useIsomorphicLayoutEffect(() => {
    rootBlockFoldsRef.current = rootBlockFolds;
  }, [rootBlockFolds]);

  const measureFoldHostElement = React.useCallback((element: HTMLElement) => {
    const fromNodeKey = element.dataset.editorFoldHostKey as
      | NodeKey
      | undefined;

    if (!fromNodeKey) return;
    const measuredHeight = Math.max(0, element.getBoundingClientRect().height);

    if (!Number.isFinite(measuredHeight)) return;
    setFoldPlaceholderHeights((prev) => {
      const activeKeys = new Set(
        rootBlockFoldsRef.current.map((f) => f.fromNodeKey)
      );
      const existing = prev.get(fromNodeKey);
      let hasStale = false;

      for (const k of prev.keys()) {
        if (!activeKeys.has(k)) {
          hasStale = true;
          break;
        }
      }
      if (
        !hasStale &&
        existing !== undefined &&
        Math.abs(existing - measuredHeight) < 0.5
      ) {
        return prev;
      }
      const next = new Map<NodeKey, number>();

      for (const [k, h] of prev) {
        if (activeKeys.has(k)) next.set(k, h);
      }
      next.set(fromNodeKey, measuredHeight);

      return next;
    });
  }, []);

  const foldHostResizeObserverRef = React.useRef<ResizeObserver | null>(null);
  const observedFoldHostsRef = React.useRef<Set<HTMLElement>>(new Set());

  React.useEffect(() => {
    const observed = observedFoldHostsRef.current;

    return () => {
      foldHostResizeObserverRef.current?.disconnect();
      foldHostResizeObserverRef.current = null;
      observed.clear();
    };
  }, []);

  const measureFoldHost = React.useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      measureFoldHostElement(element);
      if (
        typeof ResizeObserver === 'function' &&
        !observedFoldHostsRef.current.has(element)
      ) {
        if (!foldHostResizeObserverRef.current) {
          foldHostResizeObserverRef.current = new ResizeObserver((entries) => {
            for (const entry of entries) {
              if (entry.target instanceof HTMLElement) {
                measureFoldHostElement(entry.target);
              }
            }
          });
        }
        observedFoldHostsRef.current.add(element);
        foldHostResizeObserverRef.current.observe(element);
      }
    },
    [measureFoldHostElement]
  );

  React.useEffect(() => {
    const registerReveal = editor.api?.dom?.registerRevealHandler;

    if (typeof registerReveal !== 'function') return undefined;

    return registerReveal((range, options) => {
      if (
        options?.reasons !== undefined &&
        !options.reasons.includes('app-collapse')
      ) {
        return false;
      }
      const folds = rootBlockFoldsRef.current;

      if (folds.length === 0) return false;
      const viewRoot = editor.read.view.root() ?? 'main';
      const anchorRoot = range.anchor.root ?? 'main';
      const focusRoot = range.focus.root ?? 'main';

      if (anchorRoot !== viewRoot || focusRoot !== viewRoot) return false;

      const aIdx = range.anchor.path[0];
      const fIdx = range.focus.path[0];

      if (aIdx === undefined || fIdx === undefined) return false;
      const minIdx = Math.min(aIdx, fIdx);
      const maxIdx = Math.max(aIdx, fIdx);
      const coverage = getMountedEditableDOMRuntime(editor)?.domCoverage;
      let revealedAny = false;

      for (const fold of folds) {
        if (fold.toIndex < minIdx) continue;
        if (fold.fromIndex > maxIdx) break;
        if (!fold.onMaterialize) continue;
        // Skip folds already mounted in DOMCoverage so revealRange materializes them once.
        if (coverage?.getBoundary(fold.boundaryId)) continue;
        fold.onMaterialize({
          range,
          reason: options?.reason ?? 'programmatic',
        });
        revealedAny = true;
      }

      return revealedAny;
    });
  }, [editor]);

  const effectiveFoldedIntervals =
    React.useMemo((): readonly HeightMapFoldedInterval[] => {
      const folds = rootBlockFolds;

      if (folds.length === 0) return [];
      const rootLease = getMountedEditableDOMRuntime(editor)?.compositionLease;
      const out: HeightMapFoldedInterval[] = [];

      for (const fold of folds) {
        const placeholderHeight = fold.render
          ? (foldPlaceholderHeights.get(fold.fromNodeKey) ?? 24)
          : 0;

        if (!hasActiveCompositionLease || !rootLease?.held) {
          out.push(
            Object.freeze({
              endIndex: fold.toIndex,
              placeholderHeight,
              startIndex: fold.fromIndex,
            })
          );
          continue;
        }

        const foldHasComposing = fold.coveredNodeKeys.some((coveredKey) =>
          rootLease.keepsDrawn(coveredKey)
        );

        if (!foldHasComposing) {
          out.push(
            Object.freeze({
              endIndex: fold.toIndex,
              placeholderHeight,
              startIndex: fold.fromIndex,
            })
          );
          continue;
        }

        // Hole-punch actively composing keys plus the unmasked carrier block `i === 0`.
        let segStart = -1;

        for (let i = 0; i < fold.coveredNodeKeys.length; i += 1) {
          const idx = fold.fromIndex + i;
          const drawn =
            i === 0 || Boolean(rootLease.keepsDrawn(fold.coveredNodeKeys[i]));

          if (drawn) {
            if (segStart !== -1) {
              out.push(
                Object.freeze({
                  endIndex: idx - 1,
                  placeholderHeight: 0,
                  startIndex: segStart,
                })
              );
              segStart = -1;
            }
          } else if (segStart === -1) {
            segStart = idx;
          }
        }
        if (segStart !== -1) {
          out.push(
            Object.freeze({
              endIndex: fold.toIndex,
              placeholderHeight: 0,
              startIndex: segStart,
            })
          );
        }
      }

      return out;
    }, [
      editor,
      foldPlaceholderHeights,
      hasActiveCompositionLease,
      rootBlockFolds,
    ]);

  const shared = {
    activeRootLease,
    editableRoot,
    effectiveFoldedIntervals,
    hasActiveCompositionLease,
    inactiveSelectionEditableRef,
    measureFoldHost,
    rootBlockDecorations,
    rootBlockIndex,
  };

  const needsVirtualization =
    viewportPlanProp === undefined && Boolean(virtualized);
  const [mountedVirtualized] = React.useState(needsVirtualization);
  const [siblingVirtualization, setSiblingVirtualization] =
    React.useState<EditableInnerResolved | null>(null);

  if (mountedVirtualized) {
    return (
      <EditableInnerVirtualizedBridge
        contentProps={props}
        editor={editor}
        onComposingTopLevelKeyChangeProp={onComposingTopLevelKeyChangeProp}
        shared={shared}
        viewportPlanProp={viewportPlanProp}
        virtualized={virtualized}
      />
    );
  }

  return (
    <>
      {needsVirtualization ? (
        <EditableInnerVirtualizedBridge
          editor={editor}
          onComposingTopLevelKeyChangeProp={onComposingTopLevelKeyChangeProp}
          onResolved={setSiblingVirtualization}
          shared={shared}
          virtualized={virtualized}
        />
      ) : null}
      <EditableInnerBody
        contentProps={props}
        resolved={
          needsVirtualization && siblingVirtualization
            ? siblingVirtualization
            : {
                onComposingTopLevelKeyChange: onComposingTopLevelKeyChangeProp,
                viewportPlan: viewportPlanProp ?? null,
              }
        }
        shared={shared}
      />
    </>
  );
};

type EditableInnerShared = {
  activeRootLease:
    | NonNullable<
        ReturnType<typeof getMountedEditableDOMRuntime>
      >['compositionLease']
    | undefined;
  editableRoot: string;
  effectiveFoldedIntervals: readonly HeightMapFoldedInterval[];
  hasActiveCompositionLease: boolean;
  inactiveSelectionEditableRef: React.RefObject<HTMLDivElement | null>;
  measureFoldHost: (element: HTMLElement | null) => void;
  rootBlockDecorations: ReturnType<typeof usePliteContainerBlockDecorations>;
  rootBlockIndex: ReturnType<typeof indexContainerBlockDecorations>;
};

const EditableInnerBody = <TElement extends ElementNode = ElementNode>({
  contentProps,
  resolved,
  shared,
}: {
  contentProps: EditorContentProps<TElement> & {
    nodeSelectionFocus?: NodeSelectionFocus;
    onComposingTopLevelKeyChange?: (nodeKey: NodeKey | null) => void;
    viewportPlan?: EditableViewportPlan | null;
  };
  resolved: {
    onComposingTopLevelKeyChange?: (nodeKey: NodeKey | null) => void;
    onVirtualizedRootChange?: (node: HTMLDivElement | null) => void;
    topLevelNodeKeys?: readonly NodeKey[];
    viewportPlan: EditableViewportPlan | null;
  };
  shared: EditableInnerShared;
}) => {
  const {
    autoFocus,
    className,
    disableDefaultStyles = false,
    domSpec,
    id,
    ignoreBlankEditableRootClicks = false,
    nodeSelectionFocus,
    onComposingTopLevelKeyChange: _onComposingTopLevelKeyChangeProp,
    onDropResult,
    onHistoryReplay,
    onPasteResult,
    onPointerSelectionEnd,
    placeholder,
    readOnly = false,
    ref: forwardedRef,
    renderElement,
    renderLeaf,
    renderPlaceholder,
    renderText,
    renderUnknownElement,
    renderVoid,
    scrollSelectionIntoView,
    spellCheck,
    style,
    viewportPlan: viewportPlanProp,
    virtualized = false,
    ...callerProps
  } = contentProps;
  const {
    activeRootLease,
    effectiveFoldedIntervals,
    hasActiveCompositionLease,
    inactiveSelectionEditableRef,
    measureFoldHost,
    rootBlockDecorations,
    rootBlockIndex,
  } = shared;
  const {
    onComposingTopLevelKeyChange: effectiveOnComposingTopLevelKeyChange,
    onVirtualizedRootChange,
    topLevelNodeKeys: resolvedTopLevelNodeKeys,
    viewportPlan,
  } = resolved;
  const editor = useEditorContext();
  const hydrated = useRootHydrated();
  const canRenderImperativeTextFlow = useImperativeTextFlow();
  const decorationStore = useDecorationManager();
  const subscribeStructuralPresence = React.useCallback(
    (listener: () => void) =>
      decorationStore
        ? decorationStore.subscribeStructuralPresence(listener)
        : subscribeNoStructural(),
    [decorationStore]
  );
  const getStructuralPresenceSnapshot = React.useCallback(
    () =>
      decorationStore?.hasNonRootWidgetStructuralDecorations?.({
        allowTextStructural: true,
      }) ??
      decorationStore?.hasStructuralDecorations() ??
      false,
    [decorationStore]
  );
  const hasStructuralDecorations = React.useSyncExternalStore(
    decorationStore ? subscribeStructuralPresence : subscribeNoStructural,
    decorationStore ? getStructuralPresenceSnapshot : getNoStructural,
    decorationStore ? getStructuralPresenceSnapshot : getNoStructural
  );
  // Keep SSR-hydrated block nodes mounted so hydration never detaches live
  // element refs before switching to client-only imperative block flow.
  const [mountedFromSSR] = React.useState(() => !hydrated);
  const nativeScope = React.useMemo(() => ({ editor }), [editor]);
  const [fallbackScope, setFallbackScope] = React.useState<object | null>(null);
  const handleNativeBlockFlowFallback = React.useCallback(() => {
    setFallbackScope(nativeScope);
  }, [nativeScope]);
  const baseCanUseNativeBlockFlow =
    hydrated &&
    !mountedFromSSR &&
    canRenderImperativeTextFlow &&
    fallbackScope !== nativeScope &&
    canAttemptNativeBlockFlow({
      domSpec,
      placeholder,
      renderElement,
      renderLeaf,
      renderPlaceholder,
      renderText,
      renderVoid,
    });
  const eligibleNativeBlockFlowWithoutViewport =
    baseCanUseNativeBlockFlow &&
    rootBlockIndex.foldByStartKey.size === 0 &&
    !hasStructuralDecorations;
  const [activeNativeMode, setActiveNativeMode] = React.useState<boolean>(
    eligibleNativeBlockFlowWithoutViewport
  );
  const skipRootNodeKeys =
    resolvedTopLevelNodeKeys !== undefined ||
    (!virtualized &&
      viewportPlanProp === undefined &&
      (hasActiveCompositionLease
        ? activeNativeMode && baseCanUseNativeBlockFlow
        : eligibleNativeBlockFlowWithoutViewport));
  const ownTopLevelNodeKeys = useRootNodeKeys(!skipRootNodeKeys);
  const topLevelNodeKeys = resolvedTopLevelNodeKeys ?? ownTopLevelNodeKeys;
  const inheritedReadOnly = useInheritedReadOnly();
  const effectiveReadOnly = readOnly || inheritedReadOnly;

  const inactiveSelectionStore = React.useMemo(
    () => createPliteInactiveSelectionStore(editor),
    [editor]
  );
  const inactiveSelectionSourceId = React.useId();
  const ownerHandlers = useStableOwnerHandlers(callerProps);
  const bindViewHandlers = React.useMemo(
    () => createViewHandlerBinder({ editor }),
    [editor]
  );
  const {
    onBeforeInput,
    onBlurCapture,
    onCompositionStartCapture,
    onDOMBeforeInput,
    onFocusCapture,
    onKeyDown,
    onPaste,
    ...attributes
  } = bindViewHandlers(callerProps);
  const composingTopLevelKeyRef = React.useRef<NodeKey | null>(null);
  const wasComposingRef = React.useRef(false);
  const resolveComposingTopLevelKey = React.useCallback(
    (target: EventTarget | null): NodeKey | null => {
      if (target && isDOMNode(target)) {
        const domNode = editor.api.dom.resolveNode(target);

        if (domNode) {
          return editor.read((state) => {
            const topIndex = state.nodes.path(domNode)?.[0];

            return typeof topIndex === 'number' ? state.key([topIndex]) : null;
          });
        }
      }

      return editor.read((state) => {
        const selection = state.selection();
        const topIndex = selection?.anchor.path[0] ?? selection?.focus.path[0];

        return typeof topIndex === 'number' ? state.key([topIndex]) : null;
      });
    },
    [editor]
  );
  const handleCompositionStartCapture = React.useCallback<
    React.CompositionEventHandler<HTMLDivElement>
  >(
    (event) => {
      if (!effectiveReadOnly && effectiveOnComposingTopLevelKeyChange) {
        const nextKey = resolveComposingTopLevelKey(event.target);

        composingTopLevelKeyRef.current = nextKey;
        effectiveOnComposingTopLevelKeyChange(nextKey);
      }
      onCompositionStartCapture?.(event);
    },
    [
      effectiveOnComposingTopLevelKeyChange,
      effectiveReadOnly,
      onCompositionStartCapture,
      resolveComposingTopLevelKey,
    ]
  );
  const handleComposingChange = React.useCallback(
    (composing: boolean) => {
      if (!effectiveOnComposingTopLevelKeyChange) return;

      if (composing) {
        wasComposingRef.current = true;
        if (composingTopLevelKeyRef.current === null) {
          const nextKey = resolveComposingTopLevelKey(null);

          composingTopLevelKeyRef.current = nextKey;
          effectiveOnComposingTopLevelKeyChange(nextKey);
        }
        return;
      }

      if (wasComposingRef.current || composingTopLevelKeyRef.current !== null) {
        wasComposingRef.current = false;
        composingTopLevelKeyRef.current = null;
        effectiveOnComposingTopLevelKeyChange(null);
      }
    },
    [effectiveOnComposingTopLevelKeyChange, resolveComposingTopLevelKey]
  );
  const placeholderResizeObserverRef = React.useRef<ResizeObserver | null>(
    null
  );
  const placeholderAttachmentRef = React.useRef<{
    container: HTMLElement | null;
    editor: typeof editor;
    placeholderElement: HTMLElement;
  } | null>(null);
  const nativeFlowRootChangeRef = React.useRef<
    ((node: HTMLDivElement | null) => void) | null
  >(null);
  const registerNativeFlowRootChange = React.useCallback(
    (handler: ((node: HTMLDivElement | null) => void) | null) => {
      nativeFlowRootChangeRef.current = handler;
    },
    []
  );
  const editableRootRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      inactiveSelectionEditableRef.current = node;
      nativeFlowRootChangeRef.current?.(node);
      onVirtualizedRootChange?.(node);

      assignForwardedRef(forwardedRef, node);
    },
    [forwardedRef, inactiveSelectionEditableRef, onVirtualizedRootChange]
  );
  const scrollViewportPathIntoView = React.useCallback(
    (path: Path, align: 'auto' | 'center' | 'end' | 'start' = 'center') => {
      const targetIndex = path[0];
      let requested = false;

      if (typeof targetIndex === 'number' && viewportPlan?.requestMount) {
        viewportPlan.requestMount(targetIndex);
        requested = true;
      }

      return (viewportPlan?.scrollToPath(path, align) ?? false) || requested;
    },
    [viewportPlan]
  );

  const detachPlaceholderAttachment = React.useCallback(() => {
    placeholderResizeObserverRef.current?.disconnect();
    placeholderResizeObserverRef.current = null;
    const attachment = placeholderAttachmentRef.current;

    if (!attachment) return;

    placeholderAttachmentRef.current = null;
    attachment.container?.style.removeProperty('min-height');
    if (
      EDITOR_TO_PLACEHOLDER_ELEMENT.get(attachment.editor) ===
      attachment.placeholderElement
    ) {
      EDITOR_TO_PLACEHOLDER_ELEMENT.delete(attachment.editor);
    }
  }, []);
  const placeholderValue = usePlaceholderValue(placeholder);
  const placeholderRef = React.useCallback(
    (placeholderElement: HTMLElement | null) => {
      detachPlaceholderAttachment();

      if (!placeholderElement || !placeholderValue) {
        return;
      }

      EDITOR_TO_PLACEHOLDER_ELEMENT.set(editor, placeholderElement);

      const container = disableDefaultStyles
        ? null
        : placeholderElement.closest<HTMLElement>(
            '[data-editor-placeholder-container="true"]'
          );

      if (container) {
        const measure = () => {
          const nextHeight = placeholderElement.getBoundingClientRect().height;

          if (nextHeight > 0) {
            container.style.minHeight = `${nextHeight}px`;
          } else {
            container.style.removeProperty('min-height');
          }
        };

        measure();
        if (typeof ResizeObserver !== 'undefined') {
          placeholderResizeObserverRef.current = new ResizeObserver(measure);
          placeholderResizeObserverRef.current.observe(placeholderElement);
        }
      }

      placeholderAttachmentRef.current = {
        container,
        editor,
        placeholderElement,
      };
    },
    [
      detachPlaceholderAttachment,
      disableDefaultStyles,
      editor,
      placeholderValue,
    ]
  );

  React.useEffect(
    () => () => {
      detachPlaceholderAttachment();
    },
    [detachPlaceholderAttachment]
  );
  const handleBlurCapture = React.useCallback<
    React.FocusEventHandler<HTMLDivElement>
  >(
    (event) => {
      resolvePliteInactiveSelectionBlur(
        event.currentTarget.ownerDocument,
        inactiveSelectionStore,
        event.relatedTarget
      );
      onBlurCapture?.(event);
    },
    [inactiveSelectionStore, onBlurCapture]
  );
  const handleFocusCapture = React.useCallback<
    React.FocusEventHandler<HTMLDivElement>
  >(
    (event) => {
      setPliteInactiveSelectionVisible(
        event.currentTarget.ownerDocument,
        inactiveSelectionStore,
        false
      );
      onFocusCapture?.(event);
    },
    [inactiveSelectionStore, onFocusCapture]
  );
  const domSpecLeaf = domSpec?.leaf;
  const effectiveRenderLeaf = React.useMemo(
    () =>
      domSpecLeaf
        ? createDOMSpecRenderLeaf(domSpecLeaf, renderLeaf)
        : renderLeaf,
    [domSpecLeaf, renderLeaf]
  );
  const descendant = (
    nodeKey: NodeKey,
    topLevelIndex?: number,
    measureElement?: (element: HTMLElement | null) => void
  ) => (
    <EditableDescendantNodeInEnv
      key={nodeKey}
      measureElement={measureElement}
      nodeKey={nodeKey}
      placeholder={placeholderValue}
      placeholderRef={placeholderRef}
      renderElement={renderElement}
      renderLeaf={effectiveRenderLeaf}
      renderPlaceholder={renderPlaceholder}
      renderText={renderText}
      renderVoid={renderVoid}
      topLevelIndex={topLevelIndex}
    />
  );
  const renderRootNodeUnitItems = (
    nodeKey: NodeKey,
    topLevelIndex?: number,
    measureElement?: (element: HTMLElement | null) => void
  ): ReactNode[] => {
    const rootLease = getMountedEditableDOMRuntime(editor)?.compositionLease;
    const isComposingBlock = Boolean(rootLease?.keepsDrawn(nodeKey));

    if (
      !isComposingBlock &&
      rootBlockIndex.foldedContinuationKeys.has(nodeKey)
    ) {
      return [];
    }
    const fold = rootBlockIndex.foldByStartKey.get(nodeKey);

    if (
      fold &&
      !fold.coveredNodeKeys.some((coveredKey) =>
        rootLease?.keepsDrawn(coveredKey)
      )
    ) {
      return [
        <BlockFoldHost
          fold={fold}
          key={`bf:${fold.identity}`}
          measureFoldHost={fold.render ? measureFoldHost : undefined}
        />,
      ];
    }
    const widgets = rootBlockIndex.widgetsByTargetKey.get(nodeKey);

    if (
      !widgets ||
      (widgets.before.length === 0 && widgets.after.length === 0)
    ) {
      return [descendant(nodeKey, topLevelIndex, measureElement)];
    }

    const items: ReactNode[] = [];

    for (const widget of widgets.before) {
      items.push(
        <BlockWidgetHost key={`bw:${widget.identity}`} widget={widget} />
      );
    }
    items.push(descendant(nodeKey, topLevelIndex, measureElement));
    for (const widget of widgets.after) {
      items.push(
        <BlockWidgetHost key={`bw:${widget.identity}`} widget={widget} />
      );
    }

    return items;
  };
  const missingBoundaries = viewportPlan?.missingRanges.map((range) => (
    <EditableViewportBoundary
      anchorNodeKey={range.anchorNodeKey}
      boundaryId={range.boundaryId}
      endIndex={range.endIndex}
      focusNodeKey={range.focusNodeKey}
      key={range.boundaryId}
      startIndex={range.startIndex}
    />
  ));
  const offscreenLeadingFolds =
    viewportPlan && rootBlockDecorations.folds.length > 0
      ? rootBlockDecorations.folds.filter((fold) => {
          const firstItemIndex = viewportPlan.items[0]?.index;
          const lastItemIndex = viewportPlan.items.at(-1)?.index;

          return (
            firstItemIndex !== undefined &&
            lastItemIndex !== undefined &&
            fold.fromIndex < firstItemIndex &&
            fold.toIndex >= firstItemIndex
          );
        })
      : [];
  const supportsBlockFlowViewport =
    !viewportPlan ||
    viewportPlan.coordinateSpace === 'flow' ||
    viewportPlan.coordinateSpace === 'paged';
  const eligibleNativeBlockFlow =
    eligibleNativeBlockFlowWithoutViewport && supportsBlockFlowViewport;
  const useNativeBlockFlow = hasActiveCompositionLease
    ? activeNativeMode && baseCanUseNativeBlockFlow && supportsBlockFlowViewport
    : eligibleNativeBlockFlow;

  useIsomorphicLayoutEffect(() => {
    setActiveNativeMode((prev) =>
      prev === useNativeBlockFlow ? prev : useNativeBlockFlow
    );
  }, [useNativeBlockFlow]);

  const effectiveRole = resolveEffectiveRole(callerProps.role);
  const virtualizedFlowItemRole = resolveVirtualizedFlowItemRole(effectiveRole);
  const foldedContinuationTotal = React.useMemo(() => {
    let sum = 0;

    for (const iv of effectiveFoldedIntervals) {
      sum += Math.max(0, iv.endIndex - iv.startIndex);
    }

    return sum;
  }, [effectiveFoldedIntervals]);
  const totalTopLevelCount = Math.max(
    0,
    topLevelNodeKeys.length - foldedContinuationTotal
  );
  const semanticPosInSetForRawIndex = (rawIndex: number): number => {
    if (effectiveFoldedIntervals.length === 0) return rawIndex + 1;
    let skipped = 0;

    for (const iv of effectiveFoldedIntervals) {
      if (iv.endIndex < rawIndex) {
        skipped += iv.endIndex - iv.startIndex;
      } else if (rawIndex > iv.startIndex) {
        skipped += rawIndex - iv.startIndex;
        break;
      } else {
        break;
      }
    }

    return rawIndex - skipped + 1;
  };
  const renderReactBlock = React.useCallback(
    (nodeKey: NodeKey) => (
      <EditableBlockEnvProvider key={nodeKey} domSpecElement={domSpec?.element}>
        <EditableDescendantNodeInEnv
          nodeKey={nodeKey}
          placeholder={placeholderValue}
          placeholderRef={placeholderRef}
          renderElement={renderElement}
          renderLeaf={effectiveRenderLeaf}
          renderPlaceholder={renderPlaceholder}
          renderText={renderText}
          renderVoid={renderVoid}
        />
      </EditableBlockEnvProvider>
    ),
    [
      domSpec?.element,
      effectiveRenderLeaf,
      placeholderRef,
      placeholderValue,
      renderElement,
      renderPlaceholder,
      renderText,
      renderVoid,
    ]
  );

  const renderedNodes = useNativeBlockFlow ? (
    <EditableBlockFlow
      domSpec={domSpec}
      editableRootRef={inactiveSelectionEditableRef}
      foldedContinuationKeys={rootBlockIndex.foldedContinuationKeys}
      itemRole={virtualizedFlowItemRole}
      onFallbackToReact={handleNativeBlockFlowFallback}
      placeholderActive={Boolean(placeholderValue)}
      registerRootChange={registerNativeFlowRootChange}
      renderElement={renderElement}
      renderLeaf={renderLeaf}
      renderReactBlock={renderReactBlock}
      renderText={renderText}
      rootBlockWidgets={rootBlockIndex.widgetsByTargetKey}
      viewportPlan={viewportPlan}
    />
  ) : viewportPlan ? (
    viewportPlan.coordinateSpace === 'flow' ||
    viewportPlan.coordinateSpace === 'paged' ? (
      (() => {
        const flowChildren: ReactNode[] = [];
        let missingIndex = 0;
        let itemIndex = 0;

        for (const fold of offscreenLeadingFolds) {
          flowChildren.push(
            <BlockFoldHost fold={fold} key={`bf:${fold.identity}`} />
          );
        }

        while (
          missingIndex < viewportPlan.missingRanges.length ||
          itemIndex < viewportPlan.items.length
        ) {
          const range = viewportPlan.missingRanges[missingIndex];
          const item = viewportPlan.items[itemIndex];

          if (range && (!item || range.startIndex < item.index)) {
            flowChildren.push(
              <EditableViewportBoundary
                anchorNodeKey={range.anchorNodeKey}
                boundaryId={range.boundaryId}
                endIndex={range.endIndex}
                focusNodeKey={range.focusNodeKey}
                key={range.boundaryId}
                spacerHeight={range.spacerHeight ?? 0}
                startIndex={range.startIndex}
              />
            );
            missingIndex += 1;
          } else if (item) {
            if (
              !rootBlockIndex.foldedContinuationKeys.has(item.nodeKey) ||
              Boolean(activeRootLease?.keepsDrawn(item.nodeKey))
            ) {
              const carrierFold = rootBlockIndex.foldByStartKey.get(
                item.nodeKey
              );
              const isFoldCarrier = Boolean(
                carrierFold &&
                !carrierFold.coveredNodeKeys.some((coveredKey) =>
                  activeRootLease?.keepsDrawn(coveredKey)
                )
              );

              if (virtualizedFlowItemRole !== null) {
                flowChildren.push(
                  <div
                    aria-posinset={semanticPosInSetForRawIndex(item.index)}
                    aria-setsize={totalTopLevelCount}
                    data-editor-virtualized-item-key={item.nodeKey}
                    data-index={item.index}
                    key={item.nodeKey}
                    ref={
                      isFoldCarrier ? undefined : viewportPlan.measureElement
                    }
                    role={virtualizedFlowItemRole}
                  >
                    {renderRootNodeUnitItems(item.nodeKey)}
                  </div>
                );
              } else {
                flowChildren.push(
                  ...renderRootNodeUnitItems(
                    item.nodeKey,
                    item.index,
                    isFoldCarrier ? undefined : viewportPlan.measureElement
                  )
                );
              }
            }
            itemIndex += 1;
          }
        }

        return flowChildren;
      })()
    ) : (
      <>
        {missingBoundaries}
        {offscreenLeadingFolds.map((fold) => (
          <BlockFoldHost fold={fold} key={`bf:${fold.identity}`} />
        ))}
        {viewportPlan.items.flatMap((item) =>
          renderRootNodeUnitItems(item.nodeKey)
        )}
      </>
    )
  ) : virtualizedFlowItemRole !== null ? (
    topLevelNodeKeys.flatMap((nodeKey, index) => {
      if (
        rootBlockIndex.foldedContinuationKeys.has(nodeKey) &&
        !activeRootLease?.keepsDrawn(nodeKey)
      ) {
        return [];
      }

      return [
        <div
          aria-posinset={semanticPosInSetForRawIndex(index)}
          aria-setsize={totalTopLevelCount}
          data-editor-virtualized-item-key={nodeKey}
          key={nodeKey}
          role={virtualizedFlowItemRole}
        >
          {renderRootNodeUnitItems(nodeKey)}
        </div>,
      ];
    })
  ) : rootBlockIndex.hasAny ? (
    topLevelNodeKeys.flatMap((nodeKey) => renderRootNodeUnitItems(nodeKey))
  ) : (
    topLevelNodeKeys.map((nodeKey) => descendant(nodeKey))
  );

  const viewportRuntime = React.useMemo(
    () =>
      viewportPlan
        ? {
            mountedTopLevelNodeKeys: viewportPlan.mountedTopLevelNodeKeys,
            mountedTopLevelRanges: viewportPlan.mountedTopLevelRanges,
            scrollToPath: scrollViewportPathIntoView,
            type: 'virtualized' as const,
          }
        : null,
    [scrollViewportPathIntoView, viewportPlan]
  );
  const editableRootStyle = React.useMemo<React.CSSProperties | undefined>(
    () =>
      viewportPlan ? { overflowAnchor: 'none' as const, ...style } : style,
    [style, viewportPlan]
  );

  const inheritedRenderUnknownElement = React.useContext(
    PliteUnknownElementRendererContext
  );
  const effectiveRenderUnknownElement =
    renderUnknownElement ?? inheritedRenderUnknownElement;
  const hasPaginationBridge =
    React.useContext(PaginationViewportBridgeContext) !== null;
  const hasViewSelection =
    useOptionalPliteViewContext()?.hasViewSelection ?? false;

  const flowContent = useNativeBlockFlow ? (
    renderedNodes
  ) : (
    <EditableBlockEnvProvider domSpecElement={domSpec?.element}>
      {renderedNodes}
    </EditableBlockEnvProvider>
  );

  return (
    <>
      <EditableDOMRoot
        autoFocus={autoFocus}
        {...attributes}
        className={className}
        deferNativeTextInputRepair={viewportPlan != null}
        disableDefaultStyles={disableDefaultStyles}
        effectiveRole={effectiveRole}
        isFlowVirtualized={viewportPlan?.coordinateSpace === 'flow'}
        viewportRuntime={viewportRuntime}
        id={id}
        ignoreBlankEditableRootClicks={ignoreBlankEditableRootClicks}
        nodeSelectionFocus={nodeSelectionFocus}
        onBeforeInput={onBeforeInput}
        onBlurCapture={handleBlurCapture}
        onComposingChange={
          effectiveOnComposingTopLevelKeyChange
            ? handleComposingChange
            : undefined
        }
        onCompositionStartCapture={handleCompositionStartCapture}
        onDOMBeforeInput={onDOMBeforeInput}
        onFocusCapture={handleFocusCapture}
        onHistoryReplay={onHistoryReplay}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onDropResult={onDropResult}
        onPasteResult={onPasteResult}
        onPointerSelectionEnd={onPointerSelectionEnd}
        ownerHandlers={ownerHandlers}
        readOnly={effectiveReadOnly}
        ref={editableRootRef}
        renderUnknownElement={effectiveRenderUnknownElement}
        scrollSelectionIntoView={scrollSelectionIntoView}
        spellCheck={spellCheck}
        style={editableRootStyle}
        usesNativeBlockFlow={useNativeBlockFlow}
      >
        {hasPaginationBridge ? (
          <PaginationViewportBridgeContext value={null}>
            {flowContent}
          </PaginationViewportBridgeContext>
        ) : (
          flowContent
        )}
        <InactiveSelectionCaret
          editableRef={inactiveSelectionEditableRef}
          editor={editor}
          sourceId={inactiveSelectionSourceId}
          store={inactiveSelectionStore}
        />
        {!effectiveReadOnly && hasViewSelection && (
          <ViewSelectionCaret editableRef={inactiveSelectionEditableRef} />
        )}
      </EditableDOMRoot>
      {/* Mount after EditableDOMRoot so rendered nodes and rootRef register before viewport reveal and scroll effects run. */}
      {viewportPlan && (
        <EditableViewportEffects
          editor={editor}
          keys={topLevelNodeKeys}
          plan={viewportPlan}
          rootRef={inactiveSelectionEditableRef}
          scroll={scrollViewportPathIntoView}
        />
      )}
    </>
  );
};

const InactiveSelectionCaret = ({
  editableRef,
  editor,
  sourceId,
  store,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
  editor: ReactRuntimeEditor;
  sourceId: string;
  store: ReturnType<typeof createPliteInactiveSelectionStore>;
}) => {
  const runtime = useEditableDOMRuntime();
  const decorationStore = useDecorationManager();

  useIsomorphicLayoutEffect(() => {
    const activate = () => {
      const cleanups: Array<() => void> = [];

      if (decorationStore) {
        cleanups.push(
          decorationStore.registerSource(
            createPliteInactiveSelectionDecorationSource(
              editor,
              store,
              `core:inactive-selection:${sourceId}`
            )
          ),
          decorationStore.registerSource(
            createPliteGridSelectionDecorationSource(
              editor,
              `core:grid-selection:${sourceId}`
            )
          ),
          decorationStore.registerSource(
            createPliteMultiRangeSelectionDecorationSource(
              editor,
              `core:multi-range-selection:${sourceId}`
            )
          )
        );
      }
      let boundDoc: Document | null = null;
      let stopFocus: (() => void) | null = null;
      const bindFocusDoc = () => {
        const doc =
          (runtime?.rootElement ?? editableRef.current)?.ownerDocument ??
          globalThis.document;

        if (!doc || doc === boundDoc) return;
        stopFocus?.();
        boundDoc = doc;
        stopFocus = registerPliteInactiveSelectionFocus(doc, store);
      };

      bindFocusDoc();
      if (runtime) {
        cleanups.push(runtime.subscribeHostFacts(bindFocusDoc));
      }
      cleanups.push(() => {
        stopFocus?.();
        stopFocus = null;
        boundDoc = null;
      });

      return () => {
        for (let i = cleanups.length - 1; i >= 0; i -= 1) {
          cleanups[i]?.();
        }
      };
    };

    return runtime ? runtime.onInteractive(activate) : activate();
  }, [decorationStore, editableRef, editor, runtime, sourceId, store]);

  const visible = React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    () => false
  );

  if (!visible) return null;

  return <InactiveSelectionCaretSelection editableRef={editableRef} />;
};

const ViewSelectionCaret = ({
  editableRef,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
}) => {
  const editor = useEditorContext();
  const focused = useEditorFocused();
  const readOnly = useInheritedReadOnly();
  const selection = React.useSyncExternalStore(
    React.useCallback(
      (notify) => subscribePliteViewSelection(editor, notify),
      [editor]
    ),
    React.useCallback(() => readPliteViewSelection(editor), [editor]),
    () => null
  );
  if (
    readOnly ||
    !focused ||
    !selection ||
    !isPliteViewSelectionCollapsed(selection)
  ) {
    return null;
  }
  return <ViewSelectionCaretGeometry editableRef={editableRef} />;
};

const ViewSelectionCaretGeometry = ({
  editableRef,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
}) => {
  const editor = useEditorContext();
  const owner = React.useMemo(
    () =>
      createRangeGeometryOwner(
        editor,
        {
          measure: (_view, editable) => {
            const selection = readPliteViewSelection(editor);
            if (!selection || !isPliteViewSelectionCollapsed(selection)) {
              return null;
            }
            const point = resolveViewBoundaryDOMPoint(editor, selection.focus);
            if (!point || !editable.contains(point[0])) return null;
            const rect = createDOMGeometryKernel({ root: editable }).pointRect(
              point,
              {
                association: selection.focus.affinity,
              }
            );
            if (!rect || rect.height <= 0) return null;
            return { boundingRect: rect, focusRect: rect, rects: [] };
          },
          subscribe: (_view, notify) =>
            subscribePliteViewSelection(editor, notify),
        },
        editableRef
      ),
    [editableRef, editor]
  );
  const geometry = useRangeGeometryOwner(owner);
  const rect = geometry?.focusRect;
  if (!rect || !geometry.visible?.focusRect || !geometry.clipRect) return null;
  return (
    <CaretOverlaySpan
      clipRect={geometry.clipRect}
      dataAttr="view"
      rect={rect}
    />
  );
};

const clipToArea = (
  origin: Readonly<{ left: number; top: number }>,
  area: ViewportRect
) =>
  `inset(${area.top - origin.top}px calc(100% - ${area.right - origin.left}px) calc(100% - ${area.bottom - origin.top}px) ${area.left - origin.left}px)`;

const CaretOverlaySpan = ({
  clipRect,
  dataAttr,
  rect,
}: {
  clipRect: ViewportRect;
  dataAttr: 'inactive' | 'view';
  rect: ViewportRect;
}) => (
  <span
    aria-hidden="true"
    contentEditable={false}
    data-editor-inactive-selection-caret={
      dataAttr === 'inactive' ? '' : undefined
    }
    data-editor-root-chrome-ignore="true"
    data-editor-view-selection-caret={dataAttr === 'view' ? '' : undefined}
    style={{
      clipPath: clipToArea(rect, clipRect),
      height: dataAttr === 'inactive' ? Math.max(rect.height, 1) : rect.height,
      left: rect.left,
      pointerEvents: 'none',
      position: 'fixed',
      top: rect.top,
      ...(dataAttr === 'view'
        ? { backgroundColor: 'currentColor', width: 1 }
        : undefined),
    }}
  />
);

const InactiveSelectionCaretSelection = ({
  editableRef,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
}) => {
  const selection = useEditorSelector((editor) => editor.read.selection(), {
    dependsOn: ['selection', 'document'],
  });

  if (!selection || !RangeApi.isCollapsed(selection)) return null;

  return <InactiveSelectionCaretGeometry editableRef={editableRef} />;
};

const InactiveSelectionCaretGeometry = ({
  editableRef,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
}) => {
  const geometry = useSelectionGeometry({ editableRef });
  const rect = geometry?.focusRect;

  if (!rect || !geometry.visible?.focusRect || !geometry.clipRect) return null;

  return (
    <CaretOverlaySpan
      clipRect={geometry.clipRect}
      dataAttr="inactive"
      rect={rect}
    />
  );
};

/**
 * Render the editable content area for one Plite root.
 *
 * `EditorContent` renders the complete root DOM and owns renderers, events,
 * selection sync, and optional root scoping. Pass `root` to mount the editor
 * surface for a specific root.
 * When focus moves to an element or composed ancestor with
 * `data-editor-keep-selection-visible`, that exact `EditorContent` paints its
 * live canonical selection through `data-editor-inactive-selection` or
 * `data-editor-inactive-selection-caret` until focus returns or moves elsewhere.
 * A primary press on such an element counts as focus reaching it, for browsers
 * that do not focus a clicked button.
 */
export const EditorContent = <
  TElement extends ElementNode,
  const TRoot extends RootKey = RootKey,
>(
  props: EditorContentProps<TElement, TRoot>
) => {
  const { root, ...editableProps } = props;

  if (root === 'main') {
    throw new Error('Omit root to render the primary editable.');
  }
  const inheritedReadOnly = useInheritedReadOnly();
  const editor = useEditorContext();
  const elementContext = React.useContext(ElementContext);
  const rootReadOnly = props.readOnly || inheritedReadOnly;
  const editable = <EditableInner {...editableProps} />;

  if (root === undefined) {
    return editable;
  }
  if (elementContext) {
    const ownedRoots = editor.read((state) =>
      state.schema.getElementContentRoots(elementContext.element)
    );

    if (Object.values(ownedRoots).some((ownedRoot) => ownedRoot === root)) {
      throw new Error(
        'Use slots.contentRoot(slot) to render an element-owned child root instead of <EditorContent root={...}>.'
      );
    }
  }

  return (
    <SurfaceRoot editor={editor} readOnly={rootReadOnly} root={root}>
      {editable}
    </SurfaceRoot>
  );
};
