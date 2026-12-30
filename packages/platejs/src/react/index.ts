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
export { useCreateEditor } from './use-create-editor';
export {
  EditorPreview,
  type EditorPreviewProps,
} from '../subpaths/preview/react';
export {
  NestedContentRootSlot,
  type NestedContentRootSlotProps,
} from '../subpaths/roots/react/nested-roots';
export * from '../subpaths/basic/react/plugins';
export * from '../subpaths/code-block/react/highlight';
export * from '../subpaths/list/react/markers';
export * from '../subpaths/basic/react/placeholder';
export {
  navigationFeedbackClear,
  navigationFeedbackFlashTarget,
  NavigationFeedbackPlugin,
} from '../subpaths/navigation/react/feedback';
export * from '../subpaths/code-block/react/external-text';
export * from '../subpaths/dnd/react/node-selection';
export * from '../subpaths/anchors/react/types';
export {
  type EditableHistoryReplayEvent,
  type GlobalHistoryTarget,
  type UseGlobalHistoryShortcutsOptions,
  useGlobalHistoryShortcuts,
} from '../subpaths/history/react/hooks';
export {
  DEFAULT_CHILD_ROOT_SLOT,
  useElementSelector,
  useSelectionFragmentProp,
} from '../subpaths/nodes/react/hooks';
export {
  type RootChromeController,
  useChildRoot,
  useRootChrome,
  type UseRootChromeOptions,
} from '../subpaths/roots/react/hooks';
export {
  isPluginHandleLike,
  type StoreEqOption,
  useSpeculativeLane,
  useSpeculativeLanes,
} from '../subpaths/store/react/hooks';
export * from '../subpaths/stats/react/hooks';
export * from '../subpaths/anchors/react/clip';
export {
  measureLineBoxAnchors,
  measureRangeAnchors,
  readContainerFrame,
  requestMeasure,
  resolveAnchorPoint,
} from '../subpaths/anchors/react/geometry';
export * from '../subpaths/anchors/react/hooks';
export * from '../subpaths/timeline/react/hooks';
export * from '../subpaths/combobox/react';
export * from '../subpaths/format-painter/react';
export * from '../subpaths/resizable/react';
export * from '../features/footnote/react';
export * from '../features/non-printing/react';
export * from '../subpaths/tabbable/react';
export * from '../features/toc/react';
