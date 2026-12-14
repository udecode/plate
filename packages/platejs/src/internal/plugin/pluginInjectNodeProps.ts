import type { Element, Text } from '../../facade';
import type { Editor } from '../../lib/editor';
import type {
  GetInjectNodePropsOptions,
  GetInjectNodePropsReturnType,
} from '../../lib/plugin';
import type { AnyBasePlugin } from '../../lib/plugin/BasePlugin';
import {
  createPluginContext,
  materializePlatePluginContext,
} from '../../lib/plugin/createPluginContext.internal';
import { isSafeStyleValue } from '../../lib/plugins/html/cssSafety.internal';
import { isDefined } from '../../lib/utils/isDefined';
import { failInvariant } from '../failInvariant';
import {
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
  getPlateRuntime,
} from './compilePlateModel';
import { matchesPluginInject } from './matchesPluginInject.internal';

type InjectPlugin = Pick<AnyBasePlugin, 'inject' | 'name'>;

type TextInjectionReach = 'all' | { key: string };

const getNodeProp = (node: Element | Text, key?: string) =>
  key ? node[key] : undefined;

const getNodePropClassValue = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : undefined;

const isSafeInlineStyleValue = (value: unknown): value is number | string =>
  (typeof value === 'string' && isSafeStyleValue(value)) ||
  (typeof value === 'number' && Number.isFinite(value));

const sanitizeInlineStyle = (
  style: Record<string, unknown>
): Record<string, unknown> | undefined => {
  let changed = false;
  const clean: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(style)) {
    if (entry === undefined) continue;
    if (isSafeInlineStyleValue(entry)) {
      clean[key] = entry;
    } else {
      changed = true;
    }
  }

  if (!changed) return style;

  return Object.keys(clean).length > 0 ? clean : undefined;
};

const getInjectNodeKey = (editor: Editor, { inject, name }: InjectPlugin) =>
  inject.nodeProps?.nodeKey ??
  getCompiledPlateModelBinding(editor, name)?.propertyKey ??
  undefined;

const getTextScopeKey = (
  { inject }: InjectPlugin,
  nodeKey: string | undefined
) =>
  inject.nodeProps?.textScope === 'nodeKey' && nodeKey !== 'text'
    ? nodeKey
    : undefined;

export type TextInjectionMatcher = Readonly<{
  hasAll: boolean;
  match: (marks: Readonly<Record<string, unknown>>) => boolean;
}>;

const getTextInjectionReach = (
  editor: Editor,
  plugin: InjectPlugin
): TextInjectionReach | undefined => {
  const injectNodeProps = plugin.inject.nodeProps;

  if (!injectNodeProps) return undefined;

  const nodeKey = getInjectNodeKey(editor, plugin);
  const scopeKey = getTextScopeKey(plugin, nodeKey);
  const hasQuery = typeof injectNodeProps.query === 'function';
  const hasTransform =
    typeof injectNodeProps.transformNodeValue === 'function' ||
    typeof injectNodeProps.transformProps === 'function';

  if (scopeKey) return { key: scopeKey };
  if (nodeKey === 'text' || hasTransform || (hasQuery && !nodeKey)) {
    return 'all';
  }
  if (nodeKey) return { key: nodeKey };

  return undefined;
};

export const createTextInjectionMatcher = (
  editor: Editor
): TextInjectionMatcher => {
  const reaches = getPlateRuntime(editor)
    .pluginCache.inject.nodeProps.text.map((name) =>
      getTextInjectionReach(
        editor,
        getCompiledPlatePlugin(editor, name) ??
          failInvariant('Expected value to be defined')
      )
    )
    .filter(isDefined);

  if (reaches.length === 0) {
    return {
      hasAll: false,
      match: (): boolean => false,
    };
  }

  const hasAll = reaches.includes('all');

  return {
    hasAll,
    match: (marks: Readonly<Record<string, unknown>>): boolean =>
      hasAll ||
      reaches.some(
        (reach) =>
          reach !== 'all' &&
          Object.hasOwn(marks, reach.key) &&
          isDefined(marks[reach.key])
      ),
  };
};

type PlainInjectPluginContextEntry = Readonly<{
  context: Record<string, unknown>;
  runtime: object;
}>;

const PLAIN_INJECT_PLUGIN_CONTEXT_CACHE = new WeakMap<
  Editor,
  Map<string, PlainInjectPluginContextEntry>
>();

const extendPluginContext = (
  base: Record<string, unknown>,
  defaults: Record<string, unknown> | undefined,
  overrides: Record<string, unknown>
): Record<string, unknown> => {
  const result = Object.create(base) as Record<string, unknown>;

  if (defaults) {
    for (const key in defaults) {
      if (Object.hasOwn(defaults, key) && !Object.hasOwn(base, key)) {
        result[key] = defaults[key];
      }
    }
  }

  for (const key in overrides) {
    if (Object.hasOwn(overrides, key)) {
      if (!Object.hasOwn(base, key)) {
        result[key] = overrides[key];
      } else {
        Object.defineProperty(result, key, {
          configurable: true,
          enumerable: true,
          value: overrides[key],
          writable: true,
        });
      }
    }
  }

  return result;
};

const createQueryPluginContext = (
  base: Record<string, unknown>,
  nodeKey: string | undefined,
  nodeProps: GetInjectNodePropsOptions,
  styleKey: string | undefined
): Record<string, unknown> => {
  const result = Object.create(base) as Record<string, unknown>;

  result.nodeKey = nodeKey;
  result.nodeProps = nodeProps;
  result.styleKey = styleKey;

  return result;
};

const getPlainInjectPluginContext = (
  editor: Editor,
  pluginName: string
): Record<string, unknown> => {
  const runtime = getPlateRuntime(editor);
  let byPlugin = PLAIN_INJECT_PLUGIN_CONTEXT_CACHE.get(editor);

  if (!byPlugin) {
    byPlugin = new Map();
    PLAIN_INJECT_PLUGIN_CONTEXT_CACHE.set(editor, byPlugin);
  }

  const cached = byPlugin.get(pluginName);

  if (cached && cached.runtime === runtime) {
    return cached.context;
  }

  const context = materializePlatePluginContext(
    createPluginContext(editor, pluginName) as unknown as Record<
      string,
      unknown
    >
  );

  byPlugin.set(pluginName, { context, runtime });

  return context;
};

export const pluginInjectNodeProps = (
  editor: Editor,
  plugin: Pick<AnyBasePlugin, 'inject' | 'name' | 'targetPlugins'>,
  nodeProps: GetInjectNodePropsOptions,
  options?: Readonly<{ preMatched?: boolean }>
): GetInjectNodePropsReturnType | undefined => {
  const injectNodeProps = plugin.inject.nodeProps;
  const { element, text } = nodeProps;
  const node = element ?? text;

  if (!node || !injectNodeProps) return undefined;

  const { query, styleKey, transformNodeValue, transformProps } =
    injectNodeProps;
  const nodeKey = getInjectNodeKey(editor, plugin);
  const textScopeKey = getTextScopeKey(plugin, nodeKey);

  if (!element && textScopeKey && !isDefined(node[textScopeKey])) {
    return undefined;
  }

  if (!options?.preMatched && !matchesPluginInject(editor, plugin, node)) {
    return undefined;
  }

  const nodeValue = getNodeProp(node, nodeKey);
  const hasQuery = typeof query === 'function';
  const hasTransformProps = typeof transformProps === 'function';

  if (!hasQuery && !hasTransformProps && !isDefined(nodeValue)) {
    return undefined;
  }

  let plainPluginContext: Record<string, unknown> | undefined;
  const getPluginContext = () => {
    plainPluginContext ??= getPlainInjectPluginContext(editor, plugin.name);

    return plainPluginContext;
  };

  if (hasQuery) {
    const queryResult = Reflect.apply(query, undefined, [
      createQueryPluginContext(
        getPluginContext(),
        nodeKey,
        nodeProps,
        styleKey
      ),
    ]);

    if (!queryResult) return undefined;
  }

  if (!hasTransformProps && !isDefined(nodeValue)) {
    return undefined;
  }

  const hasTransformNodeValue = typeof transformNodeValue === 'function';
  const value = hasTransformNodeValue
    ? (Reflect.apply(transformNodeValue, undefined, [
        extendPluginContext(
          getPluginContext(),
          nodeProps as unknown as Record<string, unknown>,
          {
            nodeValue,
            value: undefined,
          }
        ),
      ]) ?? nodeValue)
    : nodeValue;

  let newProps: GetInjectNodePropsReturnType = {};
  const nodeValueKey = getNodePropClassValue(nodeValue);

  if (element && nodeKey && nodeValueKey) {
    newProps.className = `editor-${nodeKey}-${nodeValueKey}`;
  }
  if (styleKey && isSafeInlineStyleValue(value)) {
    newProps.style = { [styleKey]: value };
  }
  if (hasTransformProps) {
    newProps =
      Reflect.apply(transformProps, undefined, [
        extendPluginContext(
          getPluginContext(),
          nodeProps as unknown as Record<string, unknown>,
          {
            nodeValue,
            props: newProps,
            value,
          }
        ),
      ]) ?? newProps;
    if ('style' in newProps && newProps.style !== undefined) {
      if (
        typeof newProps.style === 'object' &&
        newProps.style !== null &&
        !Array.isArray(newProps.style)
      ) {
        const sanitized = sanitizeInlineStyle(
          newProps.style as Record<string, unknown>
        );

        if (sanitized !== newProps.style) {
          const { style: _dropped, ...rest } = newProps;

          newProps = sanitized ? { ...rest, style: sanitized } : rest;
        }
      } else {
        const { style: _dropped, ...rest } = newProps;

        newProps = rest;
      }
    }
  }

  return newProps;
};
