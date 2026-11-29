import { clsx } from 'clsx';
import type React from 'react';

import type { Path } from '../../facade';
import { getPluginRenderAttributes } from '../../internal/plugin/getPluginRenderAttributes';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import { pipeInjectNodeProps } from '../../internal/plugin/pipeInjectNodeProps';
import {
  type AnyPluginBase,
  type AnyBasePluginPortal,
  type Editor,
  type GetInjectNodePropsOptions,
  type GetInjectNodePropsReturnType,
  getPluginNodeClass,
} from '../../lib';
import type {
  AnyBasePluginContext,
  BasePluginContext,
} from '../../lib/plugin/BasePlugin';
import { createPluginContext } from '../../lib/plugin/createPluginContext.internal';
import type { BasePluginDefinition } from '../../lib/plugin/PluginDefinition';
import type { UnknownObject } from '../../lib/types/AnyObject';

type RenderNodeProps<C extends BasePluginDefinition = BasePluginDefinition> =
  (0 extends 1 & C ? AnyBasePluginContext : BasePluginContext<C>) & {
    attributes?: GetInjectNodePropsReturnType;
    className?: string;
    nodeProps?: UnknownObject;
    style?: React.CSSProperties;
  };

type StaticNodePropsInput = Partial<RenderNodeProps> &
  GetInjectNodePropsOptions &
  Record<string, unknown> & {
    attributes?: GetInjectNodePropsReturnType;
    children: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
  };

export const getRenderNodeStaticProps = <TProps extends StaticNodePropsInput>({
  editor,
  path,
  plugin,
  props,
}: {
  editor: Editor;
  props: TProps;
  /** Pre-computed path to avoid expensive node path lookup */
  path?: Path;
  plugin?: AnyBasePluginPortal | AnyPluginBase;
}): TProps & { attributes: GetInjectNodePropsReturnType } & (
    | RenderNodeProps<any>
    | { api: Editor['api']; editor: Editor }
  ) => {
  const contextProps = {
    ...props,
    ...(plugin
      ? createPluginContext(editor, plugin.name)
      : {
          api: editor.api,
          editor,
        }),
  };

  const { className } = props;

  const isRenderEditOnly = Boolean(
    plugin && isEditOnly(true, plugin, 'render')
  );

  const pluginProps = isRenderEditOnly
    ? {
        ...contextProps,
        attributes: props.attributes ?? {},
      }
    : getPluginRenderAttributes({
        plugin,
        props: contextProps,
      });

  const mergedProps = {
    ...pluginProps,
    attributes: {
      ...pluginProps.attributes,
      className:
        clsx(
          isRenderEditOnly ? undefined : getPluginNodeClass(plugin?.name),
          pluginProps.attributes.className,
          className
        ) || undefined,
    },
  };

  const newProps = pipeInjectNodeProps(
    editor,
    mergedProps,
    path ? () => path : (node) => editor.read.nodes.path(node),
    true
  );

  if (newProps.style && Object.keys(newProps.style).length === 0) {
    newProps.style = undefined;
  }

  return newProps;
};
