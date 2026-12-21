import React, {
  createContext,
  createElement,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { MountedEditorHandle } from '../dom';
import { observePrintMedia } from '../dom/observer';
import { useEditor } from './context';
import { PlateSurface } from './editable-mount';
import type { PaginationViewportBridge } from './pagination-bridge';
import type {
  CompiledStructuralDecorations,
  PlateViewProps,
} from './plate-view-shared';
import { type ResolvedViewProps, resolveViewStages } from './view-stages';

export { recordFocusedRootEditable } from '../dom/roots/normalize';
export {
  EditorInspectorContext,
  ElementContext,
  type ElementContextValue,
  getLastFocusedModelEditor,
  getMountedRootKeys,
  isAnyMountedRootEditableFocused,
  type PlateViewProps,
  saveRootSelection,
  setLastFocusedModelEditor,
  subscribeLastFocusedModelEditor,
  subscribeMountedRoots,
  subscribeRootFocus,
} from './plate-view-shared';

export const ViewEditableContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);
export const EditorReadOnlyContext =
  /*#__PURE__*/
  createContext<boolean | undefined>(undefined);

function useViewSession(input: PlateViewProps) {
  const { providers, stages } = useMemo(
    () => resolveViewStages(input.stages),
    [input.stages]
  );
  const props: ResolvedViewProps = {
    ...providers,
    ...input,
    stages,
    viewStages: input.stages,
  };
  const { root, virtualize } = props;
  const editor = useEditor();
  const [isPrinting, setIsPrinting] = useState(false);
  useEffect(
    () => (virtualize ? observePrintMedia(window, setIsPrinting) : undefined),
    [virtualize]
  );
  const effectiveVirtualize = Boolean(
    virtualize && props.toroidal && !isPrinting
  );
  const externalTextRuntime = useMemo(
    () => ({
      host: props.externalTextHost,
      real: props.externalTextHost
        ? new props.externalTextHost.ExternalTextRuntime(editor, root)
        : null,
    }),
    [editor, root, props.externalTextHost]
  );
  const handleRef = useRef<MountedEditorHandle | null>(null);
  const syncNativeInjectNodePropsRef = useRef<
    ((syncKeyed?: boolean) => void) | null
  >(null);
  const internalEditableRef = useRef<HTMLDivElement | null>(null);
  const isComposingRef = useRef(false);
  const [mountedEditable, setMountedEditable] = useState<HTMLElement | null>(
    null
  );
  const paginationBridgeRef = useRef<PaginationViewportBridge | null>(null);
  const pagedWidgetPinsRef = useRef<Set<number>>(new Set());
  const [renderTick, bumpRender] = useState(0);
  const pointerDownInEditableRef = useRef(false);
  const compiledDecorationsRef = useRef<CompiledStructuralDecorations | null>(
    null
  );
  return {
    bumpRender,
    compiledDecorationsRef,
    editor,
    effectiveVirtualize,
    externalTextRuntime,
    handleRef,
    internalEditableRef,
    isComposingRef,
    isPrinting,
    mountedEditable,
    pagedWidgetPinsRef,
    paginationBridgeRef,
    pointerDownInEditableRef,
    props,
    renderTick,
    setMountedEditable,
    syncNativeInjectNodePropsRef,
  };
}
export type ViewSession = ReturnType<typeof useViewSession>;

/** React host for one DOM editable and its keyed widget portals. */
export function PlateView(input: PlateViewProps): React.ReactElement {
  const session = useViewSession(input);
  const Layer = session.props.overlayHost?.OverlayLayer;
  return Layer
    ? createElement(Layer, { session, Surface: PlateSurface })
    : createElement(PlateSurface, { session });
}
