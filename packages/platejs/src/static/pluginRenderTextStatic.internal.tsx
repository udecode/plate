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
import type { Editor } from '../lib/editor/Editor';
import type {
  AnyBasePlugin,
  AnyBasePluginPortal,
  AnyPluginBase,
} from '../lib/plugin/BasePlugin';
import { createPluginContext } from '../lib/plugin/createPluginContext.internal';
import type { RenderTextProps } from '../lib/types/RenderTextProps';
import { EditorText } from './components';
import { getStaticMarkComponent } from './internal/staticPresentation';
import { getRenderNodeStaticProps } from './utils/getRenderNodeStaticProps.internal';

export type PliteRenderText = (
  props: RenderTextProps
) => React.ReactNode | undefined;

export const pluginRenderTextStatic = (
  editor: Editor,
  plugin: AnyBasePluginPortal | AnyPluginBase
): PliteRenderText =>
  function render(nodeProps) {
    const { children, text } = nodeProps;

    if (isEditOnly(true, plugin, 'render')) return children;
    const textKey = getCompiledPlateModelBinding(editor, plugin)?.propertyKey;

    if (textKey && isMarkActive(text, textKey)) {
      const component = getStaticMarkComponent(editor, plugin, 'text');
      const Component =
        component && typeof component !== 'string' ? component : undefined;
      const Text = Component ?? EditorText;

      const ctxProps = getRenderNodeStaticProps({
        editor,
        path: nodeProps.path,
        plugin,
        props: nodeProps as any,
      });

      const defaultProps =
        typeof component === 'string' ? { as: component } : {};

      return (
        <Text {...defaultProps} {...ctxProps}>
          {children}
        </Text>
      );
    }

    return children;
  };

/** @see {@link RenderText} */
export const pipeRenderTextStatic = (editor: Editor): PliteRenderText => {
  const renderTexts: PliteRenderText[] = [];
  const textPropsEntries: Array<{ key: string; plugin: AnyBasePlugin }> = [];

  getPlateRuntime(editor).pluginCache.node.textRenderers.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');

    if (plugin) {
      renderTexts.push(pluginRenderTextStatic(editor, plugin));
    }
  });

  getPlateRuntime(editor).pluginCache.node.textAttributeMarks.forEach(
    (name) => {
      const plugin =
        getCompiledPlatePlugin(editor, name) ??
        failInvariant('Expected value to be defined');
      const key = plugin
        ? getCompiledPlateModelBinding(editor, plugin)?.propertyKey
        : undefined;

      if (plugin && key) {
        textPropsEntries.push({ key, plugin });
      }
    }
  );

  return function render({ attributes: initialAttributes, ...props }) {
    let attributes = initialAttributes;
    let { children } = props;
    const text = props.text as Record<string, unknown>;

    renderTexts.forEach((renderText) => {
      const newChildren = renderText({ ...props, children } as any);

      if (newChildren !== undefined) {
        children = newChildren;
      }
    });

    textPropsEntries.forEach(({ key, plugin }) => {
      if (!isMarkActive(text, key) || isEditOnly(true, plugin, 'render')) {
        return;
      }

      const textAttributes = plugin.render.mark?.textAttributes;
      const pluginTextProps =
        typeof textAttributes === 'function'
          ? textAttributes({
              ...createPluginContext(editor, plugin),
              ...props,
              attributes,
              children,
            } as any)
          : textAttributes;

      if (pluginTextProps) {
        attributes = mergeNodeAttributes(
          attributes as unknown as Record<string, unknown>,
          pluginTextProps as Record<string, unknown>
        ) as unknown as typeof attributes;
      }
    });

    const ctxProps = getRenderNodeStaticProps({
      editor,
      path: props.path,
      props: { attributes, ...props, children } as any,
    });

    return <EditorText {...ctxProps} />;
  };
};
