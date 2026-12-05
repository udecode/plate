/** @platejs-curated-entrypoint */

export * from '../core';
export type {
  EditableHandlerResult,
  EditableHistoryReplayEvent,
  EditableHistoryReplayResult,
  EditableDropResult,
  EditablePasteResult,
  RenderPlaceholderProps,
  EditableDOMCoverageBoundaryMaterializePayload,
  EditableDOMCoverageBoundaryPlaceholderContext,
  EditableDOMCoverageBoundaryProps,
  EditableDOMCoverageBoundaryScope,
  EditableElementSlots,
  ExternalTextActions,
  ExternalTextAdapter,
  ExternalTextChange,
  ExternalTextDecoration,
  ExternalTextOptions,
  ExternalTextSelection,
  ExternalTextSelectionState,
  ExternalTextState,
  ExternalTextView,
  RenderElementProps,
  RenderLeafProps,
  RenderTextProps,
  RenderVoidProps,
  AtomicDecoration,
  BlockReplaceDecoration,
  BlockWidgetDecoration,
  Decoration,
  DecorationAttributes,
  DecorationBlockTag,
  DecorationRefresh,
  DecorationSource,
  InlineReplaceDecoration,
  InlineWidgetDecoration,
  MarkDecoration,
  ReactDecoration,
  ReactDecorationSource,
  ReplaceDecoration,
  WidgetDecoration,
  EditorHistoryController,
  EditorHistoryFocusPolicy,
  UseElementSelectedMode,
  UseElementSelectedOptions,
  EditorRootAreas,
  EditorSelectorDependencies,
  EditorSelectorDependency,
  EditorViewStateDependency,
  UseEditorHistoryOptions,
  RootChromeController,
  UseRootChromeOptions,
  UseRootEditorOptions,
  UseEditorSelectorOptions,
  StateFieldSetter,
  UseStateFieldValueOptions,
  ReactApi,
  ReactPluginOptions,
  ReactPlugin as RuntimeReactPlugin,
  RangeGeometry,
  RangeRects,
  TypedText,
  TypedTextListener,
  ViewportRect,
  UseEditableClipOptions,
  UseSelectionGeometryOptions,
  AnchorGeometry,
  AnchorGeometryOptions,
  AnchorGeometryOwner,
  AnchorPoint,
  MeasureRequest,
  MeasureView,
  NodeAnchorTarget,
  UseAnchorGeometryOptions,
} from './plite-react';
export {
  useEditorEditableElement,
  useEditorRootAreas,
  useEditorRootElement,
  useEditorScrollElement,
  useEditorScrollElementRef,
  useElementSelected,
  useChildRoot,
  useDropIndicator,
  installBrowserHandle,
  useRootChrome,
  useEditableClip,
  useSelectionGeometry,
  createAnchorGeometryOwner,
  getNamedAnchorElement,
  measureElementAnchorGeometry,
  registerNamedAnchor,
  resolveAnchorElement,
  resolveAnchorPoint,
  subscribeNamedAnchors,
  useTimeline,
  useTimelineFrame,
  useTimelineSelector,
  useTimelineTrack,
  requestMeasure,
  react,
  ReactUpdatePolicy,
} from './plite-react';
export {
  useComposedRef,
  useIsomorphicLayoutEffect,
} from './internal/react-helpers';
export * from './components/NodeSelection';
export * from './components/Plate';
export * from './components/PlateContainer';
export * from './components/PlateContent';
export * from './components/PlateView';
export {
  EditorElement,
  EditorText,
  EditorLeaf,
  type EditorElementProps,
  type EditorTextProps,
  type EditorLeafProps,
} from './components/plate-nodes';
export type { Editor, EditorReference } from './editor/Editor';
export { useCreateEditor } from './editor/useCreateEditor';
export { createEditor, type CreateEditorOptions } from './editor/withPlate';
export type { DOMHandler, DOMHandlers } from './plugin/DOMHandlers';
export type {
  ConfiguredPlugin,
  ContainerSiblingProps,
  Decorate,
  EditableSiblingComponent,
  EditableSiblingProps,
  InjectNodeProps,
  NodeAttributes,
  OnNodeChange,
  OnTextChange,
  PluginConfiguration,
  PluginApiContext,
  PluginContext,
  PluginExtendInput,
  PluginOn,
  ViewElementAttributeEntry,
  ViewElementAttributes,
  RenderNodeWrapper,
  RenderNodeWrapperConfig,
  RenderNodeWrapperDescriptor,
  RenderNodeWrapperFunction,
  RenderNodeWrapperProps,
  Shortcut,
  Shortcuts,
  TransformOptions,
  UseViewElementAttributes,
  WrapContentProps,
  WrapRootProps,
} from './plugin/PlatePlugin';
export { definePlugin } from './plugin/definePlugin';
export { toReactPlugin } from './plugin/toReactPlugin';
export { useFocusedLast } from './stores/plate-controller/useFocusedLast';
export * from './plugins/navigation-feedback/index';
export * from './plugins/paragraph/index';
export * from './stores/element/useElement';
export * from './stores/element/useElementSelector';
export * from './stores/element/usePath';
export { EditorController } from './components/PlateController';
export { EditorProvider } from './components/EditorProvider';
export {
  useEditor,
  useEditorComposing,
  useEditorFocused,
  useEditorIndex,
  useModelEditor,
  useEditorReadOnly,
  useEditableRef,
  useEditorContainerRef,
  useOptionalEditor,
  useRegisterAnchor,
  useRootEditor,
  useSetStateField,
  useSpeculativeLane,
  useSpeculativeLanes,
  useStateFieldValue,
  useAnchorGeometry,
  useAnchorGeometryFrame,
} from './stores/plate/useEditor';
export * from './stores/plate/useEditorHistory';
export { useEditorSelector } from './stores/plate/useEditorSelector';
export { usePluginStore } from './stores/plate/usePluginStore';
export { useViewStore } from './stores/plate/useViewStore';
export * from './utils/index';
