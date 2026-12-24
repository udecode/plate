import React, {
  Component,
  createElement,
  memo,
  Suspense,
  useCallback,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import type { CompiledPlugins, Editor, NodeKey } from '../core';
import type { WidgetHoleInfo } from '../dom';
import {
  type BlockDecorationBundle,
  type EditableChromeAdapter,
  MissingElementError,
  type PlaceholderSlotConfig,
  PortalContainerContext,
  PortalPlaceholderContext,
  type SyncRegistryHostFn,
} from './plate-view-shared';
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

const REACT_LAZY_TYPE = Symbol.for('react.lazy');

export type PortalHoleStore = readonly [
  (key: NodeKey, fallback: WidgetHoleInfo) => WidgetHoleInfo,
  (key: NodeKey) => boolean,
  (key: NodeKey, listener: () => void) => () => void,
];

export type PortalSlotEnv = readonly [
  PortalHoleStore,
  (container: HTMLElement, mounted: boolean) => void,
  React.ComponentType<any> | undefined,
  SyncRegistryHostFn | undefined,
  EditableChromeAdapter | undefined,
];

interface PortalSlotProps {
  readonly comp: React.ComponentType<WidgetComponentProps<any>>;
  readonly deco?: BlockDecorationBundle;
  readonly editor: Editor;
  readonly env: PortalSlotEnv;
  readonly gen?: number;
  readonly hole: WidgetHoleInfo;
  readonly idx?: number;
  readonly kit: CompiledPlugins;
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

function PortalSlotInner({
  comp: WidgetComponent,
  deco,
  editor,
  env: [holeStore, onMount, DecoPortal, syncReg, chrome],
  gen,
  hole: initHole,
  idx,
  ownsPh,
  ph,
  reg,
  ro,
}: PortalSlotProps) {
  // PortalSlot already compares props. The hole store owns updates within a slot.
  'use no memo';

  const { key } = initHole;
  const snap = () => holeStore[0](key, initHole);
  const sub = useCallback(
    (fn: () => void) => holeStore[2](key, fn),
    [key, holeStore]
  );
  const hole = useSyncExternalStore(sub, snap, snap);
  const { container } = hole;
  useLayoutEffect(() => {
    onMount(container, true);
    return () => onMount(container, false);
  }, [container, onMount]);
  useLayoutEffect(() => {
    if (reg) syncWidgetHostElementAttr(hole, editor, syncReg);
  });

  const content =
    deco && DecoPortal
      ? createElement(DecoPortal, {
          WidgetComponent,
          blockDeco: deco,
          blockIndex: idx ?? 0,
          editor,
          hole,
          readOnly: ro,
          redrawGen: gen,
        })
      : createElement(WidgetComponent, {
          contentDOM: hole.contentDOM,
          editor,
          node: hole.node,
          nodeKey: hole.key,
        });
  let node: React.ReactNode =
    ph && !ownsPh && chrome?.[9]
      ? createElement(
          chrome[9],
          { ...ph, renderPlaceholder: ph.renderPlaceholder ?? chrome[3] },
          content
        )
      : content;
  if (
    reg ||
    ph !== undefined ||
    (WidgetComponent as { $$typeof?: symbol } | null)?.$$typeof ===
      REACT_LAZY_TYPE
  ) {
    node = createElement(Suspense, { fallback: null }, node);
  }
  return createPortal(
    wrapProviders(
      [
        (reg || deco !== undefined) && [
          PortalContainerContext.Provider,
          container,
        ],
        ownsPh && ph !== undefined && [PortalPlaceholderContext.Provider, ph],
      ],
      createElement(WidgetErrorBoundary, null, node)
    ),
    container,
    `${String(key)}:${getPortalContainerId(container)}`
  );
}

export const PortalSlot =
  /*#__PURE__*/
  memo(PortalSlotInner, (a, b) => {
    if (
      a.hole.key !== b.hole.key ||
      !shallowEqualObj(a.ph as any, b.ph as any) ||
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
