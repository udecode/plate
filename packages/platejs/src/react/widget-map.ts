import {
  type ComponentType,
  createElement,
  type ReactElement,
  type ReactNode,
} from 'react';

import type {
  CompiledPlugins,
  CompiledSchema,
  Editor,
  ElementNode,
  Path,
} from '../core';
import type { WidgetHoleInfo } from '../dom/types';
import {
  isUnknownPreservedElement,
  type NativeViewFacetCtx,
  type PlateViewProps,
  type ResolvedViewProps,
} from './plate-view-shared';
import {
  type BoundWidgetConfig,
  getBoundWidgetMap,
  type WidgetComponentProps,
} from './widgets';

export function shallowEqualObj(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
  s1?: string,
  s2?: string
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ks = Object.keys(a);
  return (
    ks.length === Object.keys(b).length &&
    ks.every((k) => k === s1 || k === s2 || (k in b && Object.is(a[k], b[k])))
  );
}

export interface WidgetPredOpts {
  readonly decos?: ReadonlySet<number>;
  readonly hasPh: boolean;
  readonly hasWrap: boolean;
  readonly props: ResolvedViewProps;
}

export interface ConfiguredHostBridge {
  readonly WrapWidget: ComponentType<WidgetComponentProps<any>>;
  readonly attachMarks: (
    kit: CompiledPlugins,
    editor: Editor,
    ensure: () => NativeViewFacetCtx
  ) => void;
  readonly compile: (
    base: ReadonlyMap<string, BoundWidgetConfig<any>>,
    kit: CompiledPlugins,
    schema: CompiledSchema,
    registry: ResolvedViewProps['registry'],
    widgets: PlateViewProps['widgets'],
    components: ResolvedViewProps['components']
  ) => Map<string, BoundWidgetConfig<any>> | null;
  readonly hasDynamic: (editor: Editor, opts: WidgetPredOpts) => boolean;
  readonly portal: (hole: WidgetHoleInfo, props: any) => ReactNode;
  readonly preds: (
    editor: Editor,
    root: string | undefined,
    getMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
    getOpts: () => WidgetPredOpts,
    isFast?: () => boolean
  ) => {
    readonly hasWidgetComponent: (el: ElementNode) => boolean;
    readonly isWidgetElement: (el: ElementNode, path?: Path) => boolean;
    readonly renderWidgetStatic: (
      el: ElementNode,
      html: string
    ) => string | undefined;
  };
  readonly subscribeWrappers: (
    editor: Editor,
    onCleanup: (fn: () => void) => void,
    flush: () => void
  ) => void;
}

let bridge: ConfiguredHostBridge | null = null;
export const registerConfiguredBridge = (b: ConfiguredHostBridge): void => {
  bridge = b;
};
export const getConfiguredBridge = (): ConfiguredHostBridge | null => bridge;

export const NativeBlockContent = () => null;

export const ConfiguredWrapWidget = (
  props: WidgetComponentProps<any>
): ReactElement | null =>
  bridge ? createElement(bridge.WrapWidget, props) : null;

export const attachConfiguredMarks = (
  kit: CompiledPlugins,
  editor: Editor,
  ensure: () => NativeViewFacetCtx
): void => {
  bridge?.attachMarks(kit, editor, ensure);
};

export const subscribeConfiguredWrappers = (
  editor: Editor,
  onCleanup: (fn: () => void) => void,
  flush: () => void
): void => {
  bridge?.subscribeWrappers(editor, onCleanup, flush);
};

export function compileWidgetMap(
  kit: CompiledPlugins,
  schema: CompiledSchema,
  registry: ResolvedViewProps['registry'],
  widgets: PlateViewProps['widgets'],
  components: ResolvedViewProps['components'],
  widgetConfigs?: ResolvedViewProps['widgetConfigs']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const m = getBoundWidgetMap(kit);
  let out: Map<string, BoundWidgetConfig<any>> | null = null;
  const ensure = () => (out ??= new Map(m));
  if (widgetConfigs?.size) {
    const dst = ensure();
    widgetConfigs.forEach((c, t) => dst.set(t, c));
  }
  const compiled = bridge?.compile(
    out ?? m,
    kit,
    schema,
    registry,
    widgets,
    components
  );
  if (compiled) return compiled;
  if (widgets) {
    const dst = ensure();
    for (const [t, w] of Object.entries(widgets)) {
      const p = dst.get(t);
      dst.set(t, {
        component: w,
        eager: p?.eager ?? true,
        renderStatic: p?.renderStatic,
      });
    }
  }
  return out ?? m;
}

export const hasDynamicWidgetPreds = (
  editor: Editor,
  opts: WidgetPredOpts
): boolean =>
  Boolean(
    opts.props.unknownWidget ||
    opts.decos?.size ||
    bridge?.hasDynamic(editor, opts)
  );

export const buildSharedWidgetHookPreds = (
  editor: Editor,
  root: string | undefined,
  getMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
  getOpts: () => WidgetPredOpts,
  isFast?: () => boolean
) =>
  bridge
    ? bridge.preds(editor, root, getMap, getOpts, isFast)
    : {
        hasWidgetComponent: (el: ElementNode) =>
          getMap().get(el.type)?.eager !== false,
        isWidgetElement: (el: ElementNode, path: Path = [0]) => {
          const o = getOpts();
          return (
            getMap().has(el.type) ||
            Boolean(
              o.props.unknownWidget && isUnknownPreservedElement(editor, el)
            ) ||
            (path.length === 1 && Boolean(o.decos?.has(path[0])))
          );
        },
        renderWidgetStatic: (el: ElementNode, html: string) =>
          getMap().get(el.type)?.renderStatic?.(el, html),
      };
