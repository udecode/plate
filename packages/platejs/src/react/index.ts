export { createEditor, type Editor, type EditorOptions } from '../core/editor';
export { HistoryPlugin } from '../subpaths/root/base';
export { serializePlainText } from '../subpaths/root';
export {
  Plate,
  type PlateProps,
  type Scope,
  useEditor,
  useOptionalEditor,
  useScope,
} from './context';
export {
  EditorRoot,
  type EditorRootProps,
  type Exit,
  type ExitOptions,
  useActiveRoot,
  useForeignSurface,
} from './editor-root';
export {
  EditorElement,
  type EditorElementProps,
  nodeView,
  SlotSlice,
  slotView,
  widgetView,
} from './elements';
export {
  type NodeViewProps,
  PlateView,
  type PlateViewProps,
  type SlotProps,
  type WidgetProps,
} from './plate-view';
export {
  type Dependency,
  type EditorHistoryState,
  type EditorSelectorOptions,
  type EditorViewFacade,
  useEditorView,
  useEditorFocused,
  useEditorHistory,
  useEditorReadOnly,
  useEditorSelector,
  useElement,
  useNodeKey,
  usePluginOption,
  usePluginStore,
  useSelected,
  useViewStore,
} from './selectors';
export * from './commands';
export { useCreateEditor } from './use-create-editor';
export {
  EditorPreview,
  type EditorPreviewProps,
} from '../features/preview/react';
export {
  NestedContentRootSlot,
  type NestedContentRootSlotProps,
} from './roots/nested-roots';
export * from '../features/basic/react/plugins';
export * from '../features/code-block/react/highlight';
export * from '../features/list/react/markers';
export * from '../features/basic/react/placeholder';
export {
  navigationFeedbackClear,
  navigationFeedbackFlashTarget,
  NavigationFeedbackPlugin,
} from './navigation/feedback';
export * from '../features/code-block/react/external-text';
export * from '../features/dnd/react/node-selection';
export * from '../subpaths/anchors/react/types';
export {
  type EditableHistoryReplayEvent,
  type GlobalHistoryTarget,
  type UseGlobalHistoryShortcutsOptions,
  useGlobalHistoryShortcuts,
} from '../history/react/hooks';
export {
  DEFAULT_CHILD_ROOT_SLOT,
  useElementSelector,
  useSelectionFragmentProp,
} from './nodes/hooks';
export {
  type RootChromeController,
  useChildRoot,
  useRootChrome,
  type UseRootChromeOptions,
} from './roots/hooks';
export {
  isPluginHandleLike,
  type StoreEqOption,
  useSpeculativeLane,
  useSpeculativeLanes,
} from '../subpaths/store/react/hooks';
export * from './stats/hooks';
export * from '../subpaths/anchors/react/clip';
export {
  measureLineBoxAnchors,
  measureRangeAnchors,
  readContainerFrame,
  requestMeasure,
  resolveAnchorPoint,
} from '../subpaths/anchors/react/geometry';
export * from '../subpaths/anchors/react/hooks';
export * from '../timeline/react/hooks';
export * from '../features/combobox/react';
export * from '../features/format-painter/react';
export * from './resizable';
export * from '../features/footnote/react';
export * from '../features/non-printing/react';
export * from './tabbable';
export * from '../features/toc/react';
