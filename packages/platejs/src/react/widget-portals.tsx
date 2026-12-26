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
import { getOrInit } from '../core/plugin-utils';
import type { WidgetHoleInfo } from '../dom/types';
import {
  type BlockDecorationBundle,
  type EditableChromeAdapter,
  type PlaceholderSlotConfig,
  PortalContainerContext,
  PortalPlaceholderContext,
  type SyncRegistryHostFn,
} from './plate-view-shared';
import { syncWidgetHostElementAttr } from './widget-host';
import { shallowEqualObj } from './widget-map';
import type { WidgetComponentProps } from './widgets';

export { createPortal };

export const sameHole = (
  a: WidgetHoleInfo | undefined,
  b: WidgetHoleInfo
): boolean =>
  Boolean(
    a &&
    a.key === b.key &&
    a.container === b.container &&
    a.contentDOM === b.contentDOM &&
    a.node === b.node
  );

export class WidgetErrorBoundary extends Component<
  { readonly children?: React.ReactNode },
  { readonly f: boolean }
> {
  static getDerivedStateFromError(e: unknown) {
    if (e instanceof Error && e.name === 'MissingElementError') throw e;
    return { f: true };
  }
  state = { f: false };
  render() {
    return this.state.f ? null : this.props.children;
  }
}

const WEAK_IDS =
  /*#__PURE__*/
  new WeakMap<object, number>();
let nextWeakId = 1;
export const getPortalContainerId = (obj: object): number =>
  getOrInit(WEAK_IDS, obj, () => (nextWeakId += 1));

const REACT_LAZY_TYPE =
  /*#__PURE__*/
  Symbol.for('react.lazy');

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
  ps: ReadonlyArray<
    readonly [React.Provider<any>, unknown] | false | null | undefined
  >,
  initial: React.ReactNode
): React.ReactElement {
  let out = initial;
  for (let i = ps.length - 1; i >= 0; i -= 1) {
    const e = ps[i];
    if (e) out = createElement(e[0], { value: e[1] }, out);
  }
  return out as React.ReactElement;
}

function PortalSlotInner(p: PortalSlotProps) {
  'use no memo';
  const {
    comp: C,
    deco,
    editor,
    env,
    gen,
    hole: init,
    idx,
    ownsPh,
    ph,
    reg,
    ro,
  } = p;
  const [hs, onMount, Deco, syncReg, chrome] = env;
  const { key } = init;
  const sub = useCallback((fn: () => void) => hs[2](key, fn), [key, hs]);
  const snap = () => hs[0](key, init);
  const hole = useSyncExternalStore(sub, snap, snap);
  const { container } = hole;
  useLayoutEffect(() => {
    onMount(container, true);
    return () => onMount(container, false);
  }, [container, onMount]);
  useLayoutEffect(() => {
    if (reg) syncWidgetHostElementAttr(hole, editor, syncReg);
  });
  let node: React.ReactNode =
    deco && Deco
      ? createElement(Deco, {
          WidgetComponent: C,
          blockDeco: deco,
          blockIndex: idx ?? 0,
          editor,
          hole,
          readOnly: ro,
          redrawGen: gen,
        })
      : createElement(C, {
          contentDOM: hole.contentDOM,
          editor,
          node: hole.node,
          nodeKey: hole.key,
        });
  if (ph && !ownsPh && chrome?.[8]) {
    node = createElement(
      chrome[8],
      { ...ph, renderPlaceholder: ph.renderPlaceholder ?? chrome[2] },
      node
    );
  }
  if (
    reg ||
    ph !== undefined ||
    (C as { $$typeof?: symbol } | null)?.$$typeof === REACT_LAZY_TYPE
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
    `${key}:${getPortalContainerId(container)}`
  );
}

export const PortalSlot =
  /*#__PURE__*/
  memo(
    PortalSlotInner,
    (a, b) =>
      sameHole(a.hole, b.hole) &&
      shallowEqualObj(a.ph as any, b.ph as any) &&
      shallowEqualObj(a as any, b as any, 'hole', 'ph')
  );
