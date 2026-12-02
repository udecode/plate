import type { Element, Text } from '../../facade';
import type { Editor } from '../../lib/editor';
import type {
  GetInjectNodePropsOptions,
  GetInjectNodePropsReturnType,
} from '../../lib/plugin';
import type { AnyBasePlugin } from '../../lib/plugin/BasePlugin';
import { createPluginContext } from '../../lib/plugin/createPluginContext.internal';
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

  if (scopeKey && (hasQuery || hasTransform)) return { key: scopeKey };
  if (hasTransform || nodeKey === 'text') return 'all';
  if (hasQuery && nodeKey) return { key: nodeKey };

  return undefined;
};

export const createTextInjectionMatcher = (editor: Editor) => {
  const reaches = getPlateRuntime(editor)
    .pluginCache.inject.nodeProps.text.map((name) =>
      getTextInjectionReach(
        editor,
        getCompiledPlatePlugin(editor, name) ??
          failInvariant('Expected value to be defined')
      )
    )
    .filter(isDefined);

  return (marks: Readonly<Record<string, unknown>>) =>
    reaches.some((reach) => reach === 'all' || isDefined(marks[reach.key]));
};

export const pluginInjectNodeProps = (
  editor: Editor,
  plugin: Pick<AnyBasePlugin, 'inject' | 'name' | 'targetPlugins'>,
  nodeProps: GetInjectNodePropsOptions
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

  if (!matchesPluginInject(editor, plugin, node)) return undefined;

  const nodeValue = getNodeProp(node, nodeKey);
  const editorPluginContext = createPluginContext(editor, plugin.name);

  if (typeof query === 'function') {
    const queryResult = Reflect.apply(query, undefined, [
      {
        ...editorPluginContext,
        nodeKey,
        nodeProps,
        styleKey,
      },
    ]);

    if (!queryResult) return undefined;
  }

  if (typeof transformProps !== 'function' && !isDefined(nodeValue)) {
    return undefined;
  }

  const getTransformOptions = (value?: unknown) => ({
    ...nodeProps,
    ...editorPluginContext,
    nodeValue,
    value,
  });

  const value =
    typeof transformNodeValue === 'function'
      ? (Reflect.apply(transformNodeValue, undefined, [
          getTransformOptions(),
        ]) ?? nodeValue)
      : nodeValue;
  const transformOptions = getTransformOptions(value);

  let newProps: GetInjectNodePropsReturnType = {};
  const nodeValueKey = getNodePropClassValue(nodeValue);

  if (element && nodeKey && nodeValueKey) {
    newProps.className = `editor-${nodeKey}-${nodeValueKey}`;
  }
  if (styleKey && isSafeInlineStyleValue(value)) {
    newProps.style = { [styleKey]: value };
  }
  if (typeof transformProps === 'function') {
    newProps =
      Reflect.apply(transformProps, undefined, [
        { ...transformOptions, props: newProps },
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
