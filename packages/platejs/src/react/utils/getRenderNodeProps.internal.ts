import { clsx } from 'clsx';
import type React from 'react';

import { getPlateRuntime } from '../../internal/plugin/compilePlateModel';
import { getPluginRenderAttributes } from '../../internal/plugin/getPluginRenderAttributes';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import { finalizeNodeAttributes } from '../../internal/plugin/mergeNodeAttributes.internal';
import { pipeInjectNodeProps } from '../../internal/plugin/pipeInjectNodeProps';
import { getPluginNodeClass } from '../../internal/plugin/pluginNodeClass.internal';
import type {
  AnyBasePlugin,
  GetInjectNodePropsOptions,
  GetInjectNodePropsReturnType,
} from '../../lib';
import { materializePlatePluginContext } from '../../lib/plugin/createPluginContext.internal';
import type { UnknownObject } from '../../lib/types/UnknownObject';
import type { Editor } from '../editor';
import { createPluginContext } from '../plugin/createPluginContext.internal';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';

/**
 * Merge explicitly projected plugin props and extend the class name with the
 * node type.
 */
type RenderNodePropsInput = GetInjectNodePropsOptions & {
  attributes: GetInjectNodePropsReturnType;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
};

export const getRenderNodeProps = <TProps extends RenderNodePropsInput>({
  editor,
  plugin,
  pluginContext,
  props,
  readOnly,
}: {
  editor: Editor;
  props: TProps;
  plugin?: AnyBasePlugin | AnyResolvedPlugin;
  pluginContext?: UnknownObject;
  readOnly?: boolean;
}) => {
  const injectionNames = props.element
    ? getPlateRuntime(editor).pluginCache.inject.nodeProps.element
    : props.text
      ? getPlateRuntime(editor).pluginCache.inject.nodeProps.text
      : [];
  const isRenderEditOnly = Boolean(
    plugin && isEditOnly(Boolean(readOnly), plugin, 'render')
  );
  const hasInjectNodeProps = injectionNames.length > 0;
  const canSkipPluginAttributes =
    !hasInjectNodeProps && (isRenderEditOnly || !plugin?.render.attributes);
  const resolvedPluginContext = pluginContext
    ? pluginContext
    : plugin
      ? {
          ...materializePlatePluginContext(
            createPluginContext(editor, plugin) as unknown as Record<
              string,
              unknown
            >
          ),
          api: editor.api,
        }
      : {
          api: editor.api,
          editor,
        };
  const { className } = props;
  const pluginClassName = isRenderEditOnly
    ? undefined
    : getPluginNodeClass(plugin?.name);

  let newProps = pluginContext
    ? props
    : {
        ...props,
        ...resolvedPluginContext,
      };

  if (canSkipPluginAttributes) {
    newProps = {
      ...newProps,
      attributes: finalizeNodeAttributes({
        ...props.attributes,
        className:
          clsx(pluginClassName, props.attributes?.className, className) ||
          undefined,
      }),
    };

    return newProps;
  }

  const pluginProps = isRenderEditOnly
    ? {
        ...newProps,
        attributes: { ...props.attributes } as GetInjectNodePropsReturnType,
      }
    : getPluginRenderAttributes({
        plugin,
        props: newProps,
      });

  newProps = {
    ...pluginProps,
    attributes: {
      ...pluginProps.attributes,
      className:
        clsx(pluginClassName, pluginProps.attributes?.className, className) ||
        undefined,
    },
  };

  if (hasInjectNodeProps) {
    newProps = pipeInjectNodeProps(editor, newProps, readOnly);
  }

  finalizeNodeAttributes(newProps.attributes);

  return newProps;
};
