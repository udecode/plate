import React from 'react';

import type { DOMLeafSpec } from '../facade';
import { failInvariant } from '../internal/failInvariant';
import {
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../internal/plugin/compilePlateModel';
import {
  isValidDOMLeafSpec,
  sanitizeDOMLeafSpec,
} from '../internal/plugin/domSpec.internal';
import { getPluginRenderAttributes } from '../internal/plugin/getPluginRenderAttributes';
import { isEditOnly } from '../internal/plugin/isEditOnlyDisabled';
import {
  isMarkActive,
  mergeNodeAttributes,
} from '../internal/plugin/mergeNodeAttributes.internal';
import { getPluginNodeClass } from '../internal/plugin/pluginNodeClass.internal';
import type {
  AnyBasePlugin,
  AnyBasePluginPortal,
  AnyPluginBase,
  Editor,
  GetInjectNodePropsReturnType,
  StaticRenderLeafProps as RenderLeafProps,
} from '../lib';
import { withPluginContext } from '../lib/plugin/createPluginContext.internal';
import type { RenderTextProps } from '../lib/types/RenderTextProps';
import { EditorLeaf, EditorText } from './components';
import {
  getStaticDomSpec,
  getStaticMarkComponent,
} from './internal/staticPresentation';
import {
  getDOMLeafHostReactProps,
  renderDOMLeafSpecTagsToReact,
} from './utils/domSpecReact.internal';
import { getRenderNodeStaticProps } from './utils/getRenderNodeStaticProps.internal';

export type PliteRenderLeaf = (
  props: RenderLeafProps
) => React.ReactNode | undefined;

export type PliteRenderText = (
  props: RenderTextProps
) => React.ReactNode | undefined;

type StaticMarkPlacement = 'leaf' | 'text';
type StaticMarkComponent = React.ComponentType<Record<string, unknown>>;
type StaticMarkRenderProps = Record<string, unknown> & {
  attributes?: GetInjectNodePropsReturnType;
  children: React.ReactNode;
};

const pluginRenderMarkStatic = (
  editor: Editor,
  plugin: AnyBasePluginPortal | AnyPluginBase,
  placement: StaticMarkPlacement,
  omitLeafHostProps = false
) => {
  const Fallback = (placement === 'leaf'
    ? EditorLeaf
    : EditorText) as unknown as StaticMarkComponent;

  return function render(props: StaticMarkRenderProps) {
    const { children } = props;
    const node = props[placement] as Record<string, unknown>;

    if (isEditOnly(true, plugin, 'render')) return children;

    const markKey = getCompiledPlateModelBinding(editor, plugin)?.propertyKey;

    if (markKey && isMarkActive(node, markKey)) {
      const component = getStaticMarkComponent(editor, plugin, placement);
      const Component =
        component && typeof component !== 'string'
          ? (component as unknown as StaticMarkComponent)
          : undefined;
      const Mark = Component ?? Fallback;
      const ctxProps = getRenderNodeStaticProps({
        editor,
        plugin,
        props,
      }) as Record<string, unknown>;

      if (!Component && placement === 'leaf') {
        const staticDomSpec = getStaticDomSpec(editor, plugin);
        const rawSpec = staticDomSpec
          ? (staticDomSpec({ leaf: node }) as DOMLeafSpec | null)
          : null;
        const cleanSpec =
          rawSpec && isValidDOMLeafSpec(rawSpec)
            ? sanitizeDOMLeafSpec(rawSpec)
            : null;

        if (cleanSpec) {
          return renderDOMLeafSpecTagsToReact({
            attributes: ctxProps.attributes as
              | Record<string, unknown>
              | undefined,
            children,
            omitLeafHostProps,
            spec: cleanSpec,
          });
        }
      }

      const defaultProps =
        typeof component === 'string' ? { as: component } : {};

      return (
        <Mark {...defaultProps} {...ctxProps}>
          {children}
        </Mark>
      );
    }

    return children;
  };
};

const pipeRenderMarkStatic = (
  editor: Editor,
  placement: StaticMarkPlacement
) => {
  const runtime = getPlateRuntime(editor);
  const rendererNames =
    placement === 'leaf'
      ? runtime.pluginCache.node.leafRenderers
      : runtime.pluginCache.node.textRenderers;
  const attributeMarkNames =
    placement === 'leaf'
      ? runtime.pluginCache.node.leafAttributeMarks
      : runtime.pluginCache.node.textAttributeMarks;
  const Fallback = (placement === 'leaf'
    ? EditorLeaf
    : EditorText) as unknown as StaticMarkComponent;
  const renderMarkEntries: Array<{
    key: string | undefined;
    plugin: AnyBasePlugin;
    pluginClass: string | undefined;
    renderMark: (props: StaticMarkRenderProps) => React.ReactNode;
  }> = [];
  const markAttributeEntries: Array<{ key: string; plugin: AnyBasePlugin }> =
    [];

  rendererNames.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');

    if (plugin) {
      const key =
        getCompiledPlateModelBinding(editor, plugin)?.propertyKey ?? undefined;

      renderMarkEntries.push({
        key,
        plugin,
        pluginClass: getPluginNodeClass(plugin.name) || undefined,
        renderMark: pluginRenderMarkStatic(
          editor,
          plugin,
          placement,
          placement === 'leaf'
        ),
      });
    }
  });

  attributeMarkNames.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    const key = plugin
      ? getCompiledPlateModelBinding(editor, plugin)?.propertyKey
      : undefined;

    if (plugin && key) {
      markAttributeEntries.push({ key, plugin });
    }
  });

  return function render({
    attributes: initialAttributes,
    ...props
  }: StaticMarkRenderProps) {
    let attributes = initialAttributes;
    let { children } = props;
    const node = props[placement] as Record<string, unknown>;

    renderMarkEntries.forEach(({ key, plugin, pluginClass, renderMark }) => {
      if (placement === 'leaf' && key) {
        if (!isMarkActive(node, key) || isEditOnly(true, plugin, 'render')) {
          return;
        }
        const component = getStaticMarkComponent(editor, plugin, 'leaf');

        if (!component || typeof component === 'string') {
          const staticDomSpec = getStaticDomSpec(editor, plugin);

          if (staticDomSpec) {
            const rawSpec = staticDomSpec({ leaf: node }) as DOMLeafSpec | null;
            const cleanSpec =
              rawSpec && isValidDOMLeafSpec(rawSpec)
                ? sanitizeDOMLeafSpec(rawSpec)
                : null;

            if (cleanSpec) {
              const leafHostProps = getDOMLeafHostReactProps(cleanSpec);
              const outerHostProps =
                cleanSpec.tags.length === 0 && pluginClass
                  ? mergeNodeAttributes(
                      { className: pluginClass },
                      leafHostProps
                    )
                  : leafHostProps;

              if (outerHostProps) {
                attributes = mergeNodeAttributes(
                  attributes as Record<string, unknown>,
                  outerHostProps
                );
              }

              const pluginRenderAttrs = plugin.render.attributes
                ? getPluginRenderAttributes({
                    plugin,
                    props: withPluginContext(editor, plugin, {
                      ...props,
                      attributes: {},
                      children,
                    }) as any,
                  }).attributes
                : undefined;

              children = renderDOMLeafSpecTagsToReact({
                attributes: pluginRenderAttrs,
                children,
                omitLeafHostProps: true,
                pluginClass:
                  cleanSpec.tags.length > 0 ? pluginClass : undefined,
                spec: cleanSpec,
              });

              return;
            }
          }
        }
      }

      const newChildren = renderMark({ ...props, children });

      if (newChildren !== undefined) {
        children = newChildren;
      }
    });

    markAttributeEntries.forEach(({ key, plugin }) => {
      if (!isMarkActive(node, key) || isEditOnly(true, plugin, 'render')) {
        return;
      }

      const markAttributes =
        placement === 'leaf'
          ? plugin.render.mark?.leafAttributes
          : plugin.render.mark?.textAttributes;
      const pluginMarkProps =
        typeof markAttributes === 'function'
          ? markAttributes(
              withPluginContext(editor, plugin, {
                ...props,
                attributes,
                children,
              })
            )
          : markAttributes;

      if (pluginMarkProps) {
        attributes = mergeNodeAttributes(
          attributes as Record<string, unknown>,
          pluginMarkProps as Record<string, unknown>
        );
      }
    });

    const ctxProps = getRenderNodeStaticProps({
      editor,
      props: { attributes, ...props, children },
    }) as Record<string, unknown>;

    return <Fallback {...ctxProps} />;
  };
};

export const pipeRenderLeafStatic = (editor: Editor): PliteRenderLeaf =>
  pipeRenderMarkStatic(editor, 'leaf');

export const pipeRenderTextStatic = (editor: Editor): PliteRenderText =>
  pipeRenderMarkStatic(editor, 'text');
