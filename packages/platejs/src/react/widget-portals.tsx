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
  MissingElementError,
  type PlaceholderSlotConfig,
  PortalContainerContext,
  PortalPlaceholderContext,
} from './plate-view-shared';
import type { ResolvedViewProps } from './view-stages';
import { syncWidgetHostElementAttr } from './widget-host';
import { shallowEqualObj } from './widget-map';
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

const WEAK_IDS =
  /*#__PURE__*/
  new WeakMap<object, number>();
let nextWeakId = 1;

export function getPortalContainerId(obj: object): number {
  let id = WEAK_IDS.get(obj);
  if (id === undefined) {
    id = nextWeakId;
    nextWeakId += 1;
    WEAK_IDS.set(obj, id);
  }
  return id;
}

export const getSlotComponentId = (comp: unknown): number =>
  comp && (typeof comp === 'object' || typeof comp === 'function')
    ? getPortalContainerId(comp)
    : 0;

const REACT_LAZY_TYPE = Symbol.for('react.lazy');

export type PortalHoleStore = readonly [
  (key: NodeKey, fallback: WidgetHoleInfo) => WidgetHoleInfo,
  (key: NodeKey) => boolean,
  (key: NodeKey, listener: () => void) => () => void,
];

export type PortalSlotEnv = readonly [
  PortalHoleStore,
  (container: HTMLElement, mounted: boolean) => void,
  (
    | NonNullable<ResolvedViewProps['overlayHost']>['DecoratedBlockPortal']
    | undefined
  ),
  typeof import('../view-stages/registry-host').syncRegistryHost | undefined,
];

interface PortalSlotProps {
  readonly comp: React.ComponentType<WidgetComponentProps<any>>;
  readonly deco?: BlockDecorationBundle;
  readonly editor: Editor;
  readonly env: PortalSlotEnv;
  readonly gen?: number;
  readonly hole: WidgetHoleInfo;
  readonly idx?: number;
  readonly kit: CompiledKit;
  readonly ownsPh: boolean;
  readonly ph?: PlaceholderSlotConfig;
  readonly reg: boolean;
  readonly ro: boolean;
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
    comp: WidgetComponent,
    deco: blockDeco,
    editor,
    env: [holeStore, onPortalMountChange, DecoratedBlockPortal, syncRegistry],
    gen: redrawGen,
    hole: initialHole,
    idx: blockIndex,
    ownsPh,
    ph: placeholderConfig,
    reg: isRegistryWidget,
    ro: readOnly,
  } = props;
  const holeKey = initialHole.key;
  const getSnap = () => holeStore[0](holeKey, initialHole);
  const subscribe = useCallback(
    (notify: () => void) => holeStore[2](holeKey, notify),
    [holeKey, holeStore]
  );
  const hole = useSyncExternalStore(subscribe, getSnap, getSnap);
  const { container } = hole;
  useLayoutEffect(() => {
    onPortalMountChange(container, true);
    return () => {
      onPortalMountChange(container, false);
    };
  }, [container, onPortalMountChange]);
  useLayoutEffect(() => {
    if (isRegistryWidget) syncWidgetHostElementAttr(hole, editor, syncRegistry);
  });

  const content =
    blockDeco && DecoratedBlockPortal
      ? createElement(DecoratedBlockPortal, {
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
  let slotNode: React.ReactNode =
    placeholderConfig && !ownsPh
      ? createElement(
          PlaceholderPortalWrapper,
          {
            ...placeholderConfig,
            renderPlaceholder:
              placeholderConfig.renderPlaceholder ?? defaultRenderPlaceholder,
          },
          content
        )
      : content;
  if (
    isRegistryWidget ||
    placeholderConfig !== undefined ||
    (typeof WidgetComponent === 'object' &&
      WidgetComponent !== null &&
      (WidgetComponent as { readonly $$typeof?: symbol }).$$typeof ===
        REACT_LAZY_TYPE)
  ) {
    slotNode = createElement(Suspense, { fallback: null }, slotNode);
  }
  slotNode = wrapProviders(
    [
      (isRegistryWidget || blockDeco !== undefined) && [
        PortalContainerContext.Provider,
        container,
      ],
      ownsPh &&
        placeholderConfig !== undefined && [
          PortalPlaceholderContext.Provider,
          placeholderConfig,
        ],
    ],
    createElement(WidgetErrorBoundary, null, slotNode)
  );
  return createPortal(
    slotNode,
    container,
    `${String(holeKey)}:${getPortalContainerId(container)}`
  );
}

export const PortalSlot =
  /*#__PURE__*/
  memo(PortalSlotInner, (a, b) => {
    if (
      a.hole.key !== b.hole.key ||
      !shallowEqualObj(
        a.ph as Record<string, unknown> | undefined,
        b.ph as Record<string, unknown> | undefined
      ) ||
      !sameHole(a.hole, b.hole)
    ) {
      return false;
    }
    for (const k in a) {
      if (
        k !== 'hole' &&
        k !== 'ph' &&
        a[k as keyof PortalSlotProps] !== b[k as keyof PortalSlotProps]
      ) {
        return false;
      }
    }
    return true;
  });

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
  const { editableRef, editor } = props;
  const subscribe = useCallback(
    (notify: () => void) => subscribeCaretView(editor, store, notify),
    [editor, store]
  );
  const view = useSyncExternalStore(
    subscribe,
    () => store?.resolveView(editor, undefined, editableRef.current) ?? editor,
    () => editor
  );
  return createElement(
    EditorContext.Provider,
    { value: view },
    createElement(
      SlotComponentHost,
      view === editor
        ? props
        : {
            Comp: props.Comp,
            editableRef: {
              current: view.api.dom.editable() as HTMLDivElement | null,
            },
            editor: view,
          }
    )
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
