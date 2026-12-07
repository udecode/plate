import type { Element, NodeKey, Text } from '..';

/** Marks of the text a renderer capability resolver is asked about. */
export type DOMTextSyncRendererCapabilityContext = Readonly<{
  marks: Omit<Text, 'text'>;
}>;

/** Pure host DOM template for a stateless element renderer. */
export type NativeDOMElementSpec = Readonly<{
  attrs?: Readonly<Record<string, string>>;
  className?: string;
  style?: Readonly<Record<string, string | number | undefined>>;
  tag: string;
  wrapperAttrs?: ReadonlyArray<Readonly<Record<string, string>> | undefined>;
  wrapperClassNames?: ReadonlyArray<string | undefined>;
  wrapperStyles?: ReadonlyArray<
    Readonly<Record<string, string | number | undefined>> | undefined
  >;
  wrapperTags?: readonly string[];
}>;

/** Pure host DOM template for a stateless leaf renderer. */
export type NativeDOMLeafSpec = Readonly<{
  attrs?: Readonly<Record<string, string>>;
  className?: string;
  style?: Readonly<Record<string, string | number | undefined>>;
  tagClassNames?: ReadonlyArray<string | undefined>;
  tags: readonly string[];
}>;

/** Optional native DOM template resolver attached to an element-factory renderer. */
export type NativeRendererTemplateResolver = Readonly<{
  canAttempt?: () => boolean;
  getNodeRenderedAttributes?: (
    nodeKey: NodeKey
  ) => Readonly<Record<string, unknown>> | null;
  resolveElement?: (
    element: Element,
    context: Readonly<{ editor?: unknown; isInline: boolean; isVoid: boolean }>
  ) => NativeDOMElementSpec | null;
  resolveLeaf?: (marks: Omit<Text, 'text'>) => NativeDOMLeafSpec | null;
  subscribeNodeRenderedAttributes?: (
    listener: (changedNodeKeys: readonly NodeKey[]) => void
  ) => () => void;
}>;

const DOM_TEXT_SYNC_RENDERER_CAPABILITY = Symbol.for(
  'editor-runtime.dom-text-sync-renderer-capability'
);
const RETAINED_TEXT_FLOW_RENDERER_CAPABILITY = Symbol.for(
  'editor-runtime.retained-text-flow-renderer-capability'
);
const ELEMENT_FACTORY_RENDERER_CAPABILITY = Symbol.for(
  'editor-runtime.element-factory-renderer-capability'
);
const NATIVE_RENDERER_TEMPLATE_CAPABILITY = Symbol.for(
  'editor-runtime.native-renderer-template-capability'
);

const defineRendererCapability =
  (key: symbol) =>
  <TRenderer extends object>(
    renderer: TRenderer,
    resolve: (context: DOMTextSyncRendererCapabilityContext) => boolean
  ): TRenderer =>
    Object.defineProperty(renderer, key, {
      configurable: false,
      enumerable: false,
      value: resolve,
      writable: false,
    });

/**
 * Mark a custom `renderLeaf` or `renderText` as safe for native DOM text sync
 * for the marks `resolve` accepts, so typing updates text in place without
 * re-rendering the renderer. Call it once per renderer object; a second call
 * with a different `resolve` throws.
 */
export const setDOMTextSyncRendererCapability = defineRendererCapability(
  DOM_TEXT_SYNC_RENDERER_CAPABILITY
);

/**
 * Mark a custom `renderLeaf` or `renderText` as safe to skip during retained
 * text flow for the marks `resolve` accepts. Call it once per renderer
 * object; a second call with a different `resolve` throws.
 */
export const setRetainedTextFlowRendererCapability = defineRendererCapability(
  RETAINED_TEXT_FLOW_RENDERER_CAPABILITY
);

export const hasDOMTextSyncRendererCapability = (
  renderer: unknown,
  context: DOMTextSyncRendererCapabilityContext
) =>
  typeof renderer === 'function' &&
  ((
    Reflect.get(renderer, DOM_TEXT_SYNC_RENDERER_CAPABILITY) as
      | ((value: DOMTextSyncRendererCapabilityContext) => boolean)
      | undefined
  )?.(context) ??
    false);

export const canSkipRendererForRetainedTextFlow = (
  renderer: unknown,
  context: DOMTextSyncRendererCapabilityContext
) =>
  renderer == null ||
  (typeof renderer === 'function' &&
    ((
      Reflect.get(renderer, RETAINED_TEXT_FLOW_RENDERER_CAPABILITY) as
        | ((value: DOMTextSyncRendererCapabilityContext) => boolean)
        | undefined
    )?.(context) ??
      false));

/**
 * Mark a renderer callback as a hookless React element factory so Plite can
 * invoke it directly without inserting an intermediate `RenderCallback` or
 * element renderer wrapper component.
 */
export const setElementFactoryRendererCapability = <TRenderer extends object>(
  renderer: TRenderer,
  nativeTemplate?: NativeRendererTemplateResolver
): TRenderer => {
  Object.defineProperty(renderer, ELEMENT_FACTORY_RENDERER_CAPABILITY, {
    configurable: false,
    enumerable: false,
    value: true,
    writable: false,
  });
  if (nativeTemplate) {
    Object.defineProperty(renderer, NATIVE_RENDERER_TEMPLATE_CAPABILITY, {
      configurable: false,
      enumerable: false,
      value: nativeTemplate,
      writable: false,
    });
  }

  return renderer;
};

export const isElementFactoryRenderer = (renderer: unknown): boolean =>
  typeof renderer === 'function' &&
  Reflect.get(renderer, ELEMENT_FACTORY_RENDERER_CAPABILITY) === true;

export const getNativeRendererTemplateResolver = (
  renderer: unknown
): NativeRendererTemplateResolver | null =>
  typeof renderer === 'function'
    ? ((Reflect.get(renderer, NATIVE_RENDERER_TEMPLATE_CAPABILITY) as
        | NativeRendererTemplateResolver
        | undefined) ?? null)
    : null;
