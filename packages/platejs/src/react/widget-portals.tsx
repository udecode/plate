import React, {
  cloneElement,
  Component,
  createElement,
  Fragment,
  isValidElement,
  memo,
  Suspense,
  useCallback,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import type { CompiledKit, Editor, NodeKey } from '../core';
import type { WidgetHoleInfo } from '../dom';
import {
  EditorContext,
  subscribeCaretView,
  useEditorPresentation,
} from './context';
import {
  defaultRenderPlaceholder,
  PlaceholderPortalWrapper,
} from './plate-view-overlay-primitives';
import {
  type BlockDecorationBundle,
  type PlaceholderSlotConfig,
  PortalContainerContext,
  PortalPlaceholderContext,
  MissingElementError,
  samePlaceholderConfig,
} from './plate-view-shared';
import type { ResolvedViewProps } from './view-stages';
import { syncWidgetHostElementAttr } from './widget-host';
import type { WidgetComponentProps } from './widgets';

export const sameHole = (
  a: WidgetHoleInfo | undefined,
  b: WidgetHoleInfo
): boolean =>
  Boolean(
    a &&
    a.container === b.container &&
    a.contentDOM === b.contentDOM &&
    a.node === b.node
  );

export class WidgetErrorBoundary extends Component<
  { readonly children?: React.ReactNode },
  { readonly failed: boolean }
> {
  static getDerivedStateFromError(error: unknown) {
    if (error instanceof MissingElementError) throw error;
    return { failed: true };
  }

  state = { failed: false };

  render(): React.ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

function createWeakIdAssigner<T extends object>(): (obj: T) => number {
  const ids = new WeakMap<T, number>();
  let next = 1;
  return (obj: T) => {
    let id = ids.get(obj);
    if (id === undefined) {
      id = next;
      next += 1;
      ids.set(obj, id);
    }
    return id;
  };
}

export const getPortalContainerId =
  /*#__PURE__*/
  createWeakIdAssigner<HTMLElement>();
const getSlotComponentIdRaw =
  /*#__PURE__*/
  createWeakIdAssigner<object>();

export function getSlotComponentId(comp: unknown): number {
  return comp && (typeof comp === 'object' || typeof comp === 'function')
    ? getSlotComponentIdRaw(comp)
    : 0;
}

const REACT_LAZY_TYPE = Symbol.for('react.lazy');

export function isLazyReactComponent(comp: unknown): boolean {
  return (
    typeof comp === 'object' &&
    comp !== null &&
    (comp as { readonly $$typeof?: symbol }).$$typeof === REACT_LAZY_TYPE
  );
}

export interface PortalHoleStore {
  readonly getHole: (
    key: NodeKey,
    fallback: WidgetHoleInfo,
    version?: number
  ) => WidgetHoleInfo;
  readonly notifyKey: (key: NodeKey) => boolean;
  readonly subscribe: (key: NodeKey, listener: () => void) => () => void;
}

interface PortalSlotProps {
  readonly syncRegistry?: typeof import('../view-stages/registry-host').syncRegistryHost;
  readonly DecoratedBlockPortal?: NonNullable<
    ResolvedViewProps['overlayHost']
  >['DecoratedBlockPortal'];
  readonly ownsPlaceholder: boolean;
  readonly blockDeco?: BlockDecorationBundle;
  readonly blockIndex?: number;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly holeStore: PortalHoleStore;
  readonly isRegistryWidget: boolean;
  readonly isPreRendered?: boolean;
  readonly kit: CompiledKit;
  readonly mountedPortalContainers: WeakSet<HTMLElement>;
  readonly onPortalMountChange: (
    container: HTMLElement,
    mounted: boolean
  ) => void;
  readonly placeholderConfig?: PlaceholderSlotConfig;
  readonly readOnly: boolean;
  readonly redrawGen?: number;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}

export function wrapProviders(
  providers: ReadonlyArray<
    readonly [React.Provider<any>, unknown] | false | null | undefined
  >,
  inner: React.ReactNode
): React.ReactElement {
  let out: React.ReactNode = inner;
  for (let i = providers.length - 1; i >= 0; i -= 1) {
    const entry = providers[i];
    if (entry) out = createElement(entry[0], { value: entry[1] }, out);
  }
  return out as React.ReactElement;
}

function PortalSlotInner(props: PortalSlotProps) {
  // PortalSlot already compares props. The hole store owns updates within a slot.
  'use no memo';

  const {
    blockDeco,
    blockIndex,
    editor,
    hole: initialHole,
    holeStore,
    isRegistryWidget,
    isPreRendered,
    mountedPortalContainers,
    onPortalMountChange,
    placeholderConfig,
    readOnly,
    redrawGen,
    WidgetComponent,
  } = props;
  const holeKey = initialHole.key;
  const getHoleSnapshot = () => holeStore.getHole(holeKey, initialHole);
  const subscribe = useCallback(
    (notify: () => void) => holeStore.subscribe(holeKey, notify),
    [holeKey, holeStore]
  );
  const hole = useSyncExternalStore(
    subscribe,
    getHoleSnapshot,
    getHoleSnapshot
  );
  const { container } = hole;
  useLayoutEffect(() => {
    mountedPortalContainers.add(container);
    onPortalMountChange(container, true);
    return () => {
      mountedPortalContainers.delete(container);
      onPortalMountChange(container, false);
    };
  }, [container, mountedPortalContainers, onPortalMountChange]);
  useLayoutEffect(() => {
    if (isRegistryWidget) {
      syncWidgetHostElementAttr(hole, editor, props.syncRegistry);
    }
  });

  const widgetContent =
    blockDeco && props.DecoratedBlockPortal
      ? createElement(props.DecoratedBlockPortal, {
          blockDeco,
          blockIndex: blockIndex ?? 0,
          editor,
          hole,
          readOnly,
          redrawGen,
          WidgetComponent,
        })
      : createElement(WidgetComponent, {
          contentDOM: hole.contentDOM,
          editor,
          node: hole.node,
          nodeKey: hole.key,
        });
  const widgetOwnsPlaceholder = props.ownsPlaceholder;
  let slotNode: React.ReactNode =
    placeholderConfig && !widgetOwnsPlaceholder
      ? createElement(
          PlaceholderPortalWrapper,
          {
            disableDefaultStyles: placeholderConfig.disableDefaultStyles,
            placeholder: placeholderConfig.placeholder,
            renderPlaceholder:
              placeholderConfig.renderPlaceholder ?? defaultRenderPlaceholder,
            showPlaceholder: placeholderConfig.showPlaceholder,
          },
          widgetContent
        )
      : widgetContent;
  if (
    !isPreRendered &&
    (isRegistryWidget ||
      placeholderConfig !== undefined ||
      isLazyReactComponent(WidgetComponent))
  ) {
    slotNode = createElement(Suspense, { fallback: null }, slotNode);
  }
  slotNode = createElement(WidgetErrorBoundary, null, slotNode);
  if (widgetOwnsPlaceholder && placeholderConfig !== undefined) {
    slotNode = createElement(
      PortalPlaceholderContext.Provider,
      { value: placeholderConfig },
      slotNode
    );
  }
  if (isRegistryWidget || blockDeco !== undefined) {
    slotNode = createElement(
      PortalContainerContext.Provider,
      { value: container },
      slotNode
    );
  }
  return createPortal(
    slotNode,
    container,
    `${String(holeKey)}:${getPortalContainerId(container)}`
  );
}

export const PortalSlot =
  /*#__PURE__*/
  memo(
    PortalSlotInner,
    (prev, next) =>
      prev.WidgetComponent === next.WidgetComponent &&
      prev.editor === next.editor &&
      prev.holeStore === next.holeStore &&
      prev.ownsPlaceholder === next.ownsPlaceholder &&
      prev.DecoratedBlockPortal === next.DecoratedBlockPortal &&
      prev.syncRegistry === next.syncRegistry &&
      prev.isRegistryWidget === next.isRegistryWidget &&
      prev.isPreRendered === next.isPreRendered &&
      prev.kit === next.kit &&
      prev.mountedPortalContainers === next.mountedPortalContainers &&
      prev.onPortalMountChange === next.onPortalMountChange &&
      prev.readOnly === next.readOnly &&
      prev.hole.key === next.hole.key &&
      prev.blockDeco === next.blockDeco &&
      prev.blockIndex === next.blockIndex &&
      prev.redrawGen === next.redrawGen &&
      samePlaceholderConfig(prev.placeholderConfig, next.placeholderConfig) &&
      sameHole(prev.hole, next.hole)
  );

function FastPortalSlotInner({
  editor,
  hole,
  slotKey,
  WidgetComponent,
}: {
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
  readonly redrawGen?: number;
  readonly slotKey: string;
  readonly WidgetComponent: React.ComponentType<WidgetComponentProps<any>>;
}) {
  return createPortal(
    createElement(
      WidgetErrorBoundary,
      null,
      createElement(WidgetComponent, {
        contentDOM: hole.contentDOM,
        editor,
        node: hole.node,
        nodeKey: hole.key,
      })
    ),
    hole.container,
    slotKey
  );
}

export const FastPortalSlot =
  /*#__PURE__*/
  memo(
    FastPortalSlotInner,
    (prev, next) =>
      prev.WidgetComponent === next.WidgetComponent &&
      prev.editor === next.editor &&
      prev.hole.key === next.hole.key &&
      prev.redrawGen === next.redrawGen &&
      sameHole(prev.hole, next.hole)
  );

function normalizeSlotRenderOutput(output: React.ReactNode): React.ReactNode {
  return Array.isArray(output)
    ? output.map((item, i) =>
        isValidElement(item) && item.key == null
          ? cloneElement(item, { key: `slot-item-${i}` })
          : Array.isArray(item)
            ? createElement(
                Fragment,
                { key: `slot-arr-${i}` },
                normalizeSlotRenderOutput(item)
              )
            : item
      )
    : output;
}

interface SlotComponentProps {
  readonly Comp: React.ComponentType<any>;
  readonly editableRef: React.RefObject<HTMLDivElement | null>;
  readonly editor: Editor;
}

export function CaretSlot(props: SlotComponentProps) {
  const store = useEditorPresentation();
  const { editor, editableRef } = props;
  const subscribe = useCallback(
    (notify: () => void) => subscribeCaretView(editor, store, notify),
    [editor, store]
  );
  const view = useSyncExternalStore(
    subscribe,
    () => store?.resolveView(editor, undefined, editableRef.current) ?? editor,
    () => editor
  );
  const child =
    view === editor
      ? props
      : {
          Comp: props.Comp,
          editor: view,
          editableRef: {
            current: view.api.dom.editable() as HTMLDivElement | null,
          },
        };
  return createElement(
    EditorContext.Provider,
    { value: view },
    createElement(SlotComponentHost, child)
  );
}

export function SlotComponentHost({
  Comp,
  editableRef,
  editor,
}: SlotComponentProps): React.ReactNode {
  if (
    typeof Comp === 'function' &&
    !(Comp as { readonly prototype?: { readonly isReactComponent?: unknown } })
      .prototype?.isReactComponent
  ) {
    return normalizeSlotRenderOutput(
      (Comp as (props: Record<string, unknown>) => React.ReactNode)({
        editableRef,
        editor,
      })
    );
  }
  return createElement(Comp, { editableRef, editor });
}
