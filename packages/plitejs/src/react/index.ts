export * from '..';

// Components

// Utils
export type {
  EditableDOMBeforeInputContext,
  EditableDOMBeforeInputHandler,
  EditableHandlerContext,
  EditableHandlerResult,
  EditableInputEventContext,
  EditableKeyDownHandler,
} from './components/editable';
export type {
  EditableHistoryReplayEvent,
  EditableHistoryReplayResult,
  EditableDropResult,
  EditablePasteResult,
  EditablePointerSelectionEndHandler,
} from './editable/editable-dom-runtime';
export { installBrowserHandle } from './editable/install-browser-handle';
export type {
  RenderLeafProps,
  RenderPlaceholderProps,
  RenderTextProps,
} from './components/editable-text';
export type {
  RenderUnknownElementProps,
  RenderUnknownElementRenderer,
} from './context';
export type {
  EditableDOMCoverageBoundaryMaterializePayload,
  EditableDOMCoverageBoundaryPlaceholderContext,
  EditableDOMCoverageBoundaryProps,
  EditableDOMCoverageBoundaryScope,
  EditableElementSlots,
  EditorContentProps,
  RenderElementProps,
  RenderVoidProps,
} from './components/editable-text-blocks';
export type { EditorDOMSpec } from './components/editable-block-flow-spec';
export { EditorContent } from './components/editable-text-blocks';
export type {
  ExternalTextActions,
  ExternalTextAdapter,
  ExternalTextChange,
  ExternalTextDecoration,
  ExternalTextOptions,
  ExternalTextSelection,
  ExternalTextSelectionState,
  ExternalTextState,
  ExternalTextView,
} from './external-text';
export type {
  ForeignSurfaceHandle,
  ForeignSurfaceProps,
  NestedEditorOptions,
  UseForeignSurfaceOptions,
} from './foreign-surface';
export { useForeignSurface } from './foreign-surface';
export {
  EditorRoot,
  type CommitContext,
  type EditorRootProps,
  type SelectionChangeContext,
  type ValueChangeContext,
} from './components/plite';
export type {
  ReactDecoration,
  ReactDecorationSource,
} from './decoration-source';
export { EditorPlaceholder } from './components/plite-placeholder';
export {
  useEditorContext,
  useOptionalEditorContext,
} from './hooks/use-editor-context';
export { useEditorComposing } from './hooks/use-editor-composing';
export {
  useEditorEditableElement,
  useEditorRootElement,
  useEditorScrollElement,
  useEditorScrollElementRef,
} from './hooks/use-editor-dom-scope';
export { useEditorFocused } from './hooks/use-editor-focused';
export {
  EditorReadOnlyProvider,
  type EditorReadOnlyProviderProps,
  useEditorReadOnly,
} from './hooks/use-editor-read-only';
export {
  type EditorSelectorDependencies,
  type EditorSelectorDependency,
  type EditorViewStateDependency,
} from '../core/selector-dependencies';
export {
  type UseEditorSelectorOptions,
  useEditorSelector,
} from './hooks/use-editor-selector';
export { useEditorIndex } from './hooks/use-editor-index';
export {
  type EditorRootAreas,
  useEditorRootAreas,
} from './hooks/use-editor-root-areas';
export { useElement } from './hooks/use-element';
export { usePath } from './hooks/use-element-path';
export {
  type UseElementSelectedMode,
  type UseElementSelectedOptions,
  useElementSelected,
} from './hooks/use-element-selected';
export { useChildRoot } from './hooks/use-plite-child-root';
export { useCreateEditor } from './hooks/use-editor';
export { useDropIndicator } from './hooks/use-drop-indicator';
export {
  type UseEditableClipOptions,
  useEditableClip,
} from './hooks/use-editable-clip';
export { useClaimEditableDOMCommit } from './hooks/use-claim-editable-dom-commit';
export {
  type EditorHistoryController,
  type EditorHistoryFocusPolicy,
  type UseEditorHistoryOptions,
  useEditorHistory,
} from './hooks/use-plite-history';
export {
  type GlobalHistoryShortcutContext,
  type GlobalHistoryShortcutRule,
  type GlobalHistoryTarget,
  type UseGlobalHistoryShortcutsOptions,
  useGlobalHistoryShortcuts,
} from './hooks/use-global-history-shortcuts';
export {
  type RootChromeController,
  type UseRootChromeOptions,
  useRootChrome,
} from './hooks/use-plite-root-chrome';
export {
  type CommandFocusPolicy,
  type CommandDispatcher,
  type UseCommandOptions,
  type UseRootEditorOptions,
  useCommand,
  useEditor,
  useModelEditor,
  useOptionalEditor,
  useRootEditor,
} from './hooks/use-plite-runtime';
export {
  type UseSelectionGeometryOptions,
  useSelectionGeometry,
} from './hooks/use-selection-geometry';
export {
  type RangeGeometrySource,
  type UseRangeGeometryOptions,
  useRangeGeometry,
} from './hooks/use-range-geometry';
export {
  type StateFieldSetter,
  type UseStateFieldValueOptions,
  useSetStateField,
  useStateFieldValue,
} from './hooks/use-state-field';
export {
  useSpeculativeLane,
  useSpeculativeLanes,
} from './hooks/use-speculative-lanes';
export {
  type AnchorGeometry,
  type AnchorGeometryOptions,
  type AnchorGeometryOwner,
  type AnchorPoint,
  type NodeAnchorTarget,
  createAnchorGeometryOwner,
  getNamedAnchorElement,
  measureElementAnchorGeometry,
  registerNamedAnchor,
  resolveAnchorElement,
  resolveAnchorPoint,
  subscribeNamedAnchors,
} from './anchor-geometry';
export {
  type UseAnchorGeometryOptions,
  useAnchorGeometry,
  useAnchorGeometryFrame,
  useRegisterAnchor,
} from './hooks/use-anchor-geometry';
export {
  createRangeAnchorGeometryOwner,
  measureRangeAnchors,
  type RangeAnchorGeometry,
  type RangeAnchorGeometryOwner,
  type RangeAnchorStatus,
  type RangeAnchorTarget,
} from './range-anchor-geometry';
export {
  useRangeAnchorGeometry,
  useRangeAnchorGeometryFrame,
} from './hooks/use-range-anchor-geometry';
export {
  createLineBoxAnchorsOwner,
  type LineBox,
  type LineBoxAnchors,
  type LineBoxAnchorsOwner,
  type LineBoxAnchorTarget,
  measureLineBoxAnchors,
} from './line-box-anchors';
export {
  useLineBoxAnchors,
  useLineBoxAnchorsFrame,
} from './hooks/use-line-box-anchors';
export {
  useTimeline,
  useTimelineFrame,
  useTimelineSelector,
  useTimelineTrack,
} from './hooks/use-timeline';
// Plugin
export {
  type CreateEditorOptions,
  createEditor,
  type Editor,
  type ReactApi,
  type ReactPluginOptions,
  type ReactPlugin,
  react,
} from './plugin/with-react';
export type { TypedText, TypedTextListener } from './editable/typed-text';
export {
  type MeasureRequest,
  type MeasureView,
  requestMeasure,
} from './request-measure';
export { ReactUpdatePolicy } from './update-policy';
export type { RangeGeometry, RangeRects, ViewportRect } from './range-geometry';
export {
  type ContainerFrame,
  projectViewportRectToContainer,
  readContainerFrame,
} from '../dom/utils/container-frame';
export type { HeightMapViewportRange } from '../layout/height-map';
export type { EditorVirtualizationOptions } from './editable/use-editor-virtualization';
export type { VirtualizedViewportJumpEvent } from './editable/viewport-a11y.internal';
export {
  type ComposingEditorLike,
  type ComposingKeyEventLike,
  isComposingKeyEvent,
} from '../dom/utils/hotkeys';
