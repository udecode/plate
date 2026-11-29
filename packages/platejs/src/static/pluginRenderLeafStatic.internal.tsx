import React from 'react';

import { failInvariant } from '../internal/failInvariant';
import {
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../internal/plugin/compilePlateModel';
import { isEditOnly } from '../internal/plugin/isEditOnlyDisabled';
import {
  isMarkActive,
  mergeNodeAttributes,
} from '../internal/plugin/mergeNodeAttributes.internal';
import type {
  AnyBasePlugin,
  AnyBasePluginPortal,
  AnyPluginBase,
  Editor,
  StaticRenderLeafProps as RenderLeafProps,
} from '../lib';
import { createPluginContext } from '../lib/plugin/createPluginContext.internal';
import { EditorLeaf } from './components';
import { getStaticMarkComponent } from './internal/staticPresentation';
import { getRenderNodeStaticProps } from './utils/getRenderNodeStaticProps.internal';

export type PliteRenderLeaf = (
  props: RenderLeafProps
) => React.ReactNode | undefined;

export const pluginRenderLeafStatic = (
  editor: Editor,
  plugin: AnyBasePluginPortal | AnyPluginBase
): PliteRenderLeaf =>
  function render(props) {
    const { children, leaf } = props;

    if (isEditOnly(true, plugin, 'render')) return children;
    const leafKey = getCompiledPlateModelBinding(editor, plugin)?.propertyKey;

    if (leafKey && isMarkActive(leaf, leafKey)) {
      const component = getStaticMarkComponent(editor, plugin, 'leaf');
      const Component =
        component && typeof component !== 'string' ? component : undefined;
      const Leaf = Component ?? EditorLeaf;

      const ctxProps = getRenderNodeStaticProps({
        editor,
        path: props.path,
        plugin,
        props: props as any,
      });

      const defaultProps =
        typeof component === 'string' ? { as: component } : {};

      return (
        <Leaf {...defaultProps} {...ctxProps}>
          {children}
        </Leaf>
      );
    }

    return children;
  };

export const pipeRenderLeafStatic = (editor: Editor): PliteRenderLeaf => {
  const renderLeafs: PliteRenderLeaf[] = [];
  const leafPropsEntries: Array<{ key: string; plugin: AnyBasePlugin }> = [];

  getPlateRuntime(editor).pluginCache.node.leafRenderers.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');

    if (plugin) {
      renderLeafs.push(pluginRenderLeafStatic(editor, plugin));
    }
  });

  getPlateRuntime(editor).pluginCache.node.leafAttributeMarks.forEach(
    (name) => {
      const plugin =
        getCompiledPlatePlugin(editor, name) ??
        failInvariant('Expected value to be defined');
      const key = plugin
        ? getCompiledPlateModelBinding(editor, plugin)?.propertyKey
        : undefined;

      if (plugin && key) {
        leafPropsEntries.push({ key, plugin });
      }
    }
  );

  return function render({ attributes: initialAttributes, ...props }) {
    let attributes = initialAttributes;
    let { children } = props;
    const leaf = props.leaf as Record<string, unknown>;

    renderLeafs.forEach((renderLeaf) => {
      const newChildren = renderLeaf({ ...props, children } as any);

      if (newChildren !== undefined) {
        children = newChildren;
      }
    });

    leafPropsEntries.forEach(({ key, plugin }) => {
      if (!isMarkActive(leaf, key) || isEditOnly(true, plugin, 'render')) {
        return;
      }

      const leafAttributes = plugin.render.mark?.leafAttributes;
      const pluginLeafProps =
        typeof leafAttributes === 'function'
          ? leafAttributes({
              ...createPluginContext(editor, plugin),
              ...props,
              attributes,
              children,
            } as any)
          : leafAttributes;

      if (pluginLeafProps) {
        attributes = mergeNodeAttributes(
          attributes as unknown as Record<string, unknown>,
          pluginLeafProps as Record<string, unknown>
        );
      }
    });

    const ctxProps = getRenderNodeStaticProps({
      editor,
      path: props.path,
      props: { attributes, ...props, children } as any,
    });

    return <EditorLeaf {...ctxProps} />;
  };
};
