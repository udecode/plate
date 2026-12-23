export {
  ContentBoundaryHost,
  type ContentBoundaryProps,
  ContentDOMSliceHost,
  ContentHole,
  type ContentHoleProps,
  detachHiddenTableWrapper,
  getTableChildContainer,
  invertNonEditableAncestor,
  invertWidgetChromeEditable,
  isEditableFocusedElement,
  nativeWidgetHostHooks,
  retainHiddenContentDOMDetach,
  syncContentDOMEditable,
  syncWidgetContentReadOnly,
} from './content-hole';
export * from './context';
export {
  EditorRoot,
  type EditorRootAuthoredOptions,
  type EditorRootExitDirection,
  type EditorRootNestedOptions,
  type EditorRootProps,
} from './editor-root';
export {
  buildNativeLeafSpecFn,
  type CompiledMarkViewEntry,
  markView,
  markViewFacet,
  type MarkViewProps,
  type MarkViewSpec,
  ReactMarkPortals,
  type ReactMarkPortalsProps,
} from './marks';
export {
  type CompiledNodeViewEntry,
  type ElementAttributes,
  nodeView,
  nodeViewFacet,
  type NodeViewHydrateMode,
  type NodeViewProps,
  type NodeViewSpec,
  type NodeViewViewportOptions,
  type ProgressiveHydrationController,
  type ResolvedNodeViewTier,
} from './node-view';
export { Plate, type PlateProps } from './plate';
export * from './plate-view';
export type {
  PlateViewStage,
  RegistryWidgetAdapterOptions,
} from './plate-view-shared';
export {
  externalText,
  hiddenBoundaries,
  ManagedSlotHost,
  type MountedView,
  mountOverlays,
  nestedRoots,
  overlay,
  type OverlayRenderer,
  provideOverlay,
  provideViewFeature,
  type ViewFeature,
  viewFeature,
} from './view-features';
export {
  type BoundWidgetConfig,
  bindWidget,
  defineNodeView,
  getBoundWidget,
  getBoundWidgetMap,
  type WidgetComponentProps,
} from './widgets';
