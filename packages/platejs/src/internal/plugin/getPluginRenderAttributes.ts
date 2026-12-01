import type {
  GetInjectNodePropsOptions,
  GetInjectNodePropsReturnType,
} from '../../lib/plugin';
import type { UnknownObject } from '../../lib/types/UnknownObject';
import {
  finalizeNodeAttributes,
  mergeNodeAttributes,
} from './mergeNodeAttributes.internal';

type RenderAttributesPlugin = {
  render: {
    attributes?: unknown;
  };
};

export const getPluginRenderAttributes = <
  TProps extends GetInjectNodePropsOptions & {
    attributes?: GetInjectNodePropsReturnType;
    children: unknown;
  },
>({
  plugin,
  props,
}: {
  props: TProps;
  plugin?: RenderAttributesPlugin;
}): TProps & { attributes: GetInjectNodePropsReturnType } => {
  const newProps = {
    ...props,
    attributes: { ...props.attributes } as GetInjectNodePropsReturnType,
  };

  if (plugin?.render.attributes) {
    const attributes =
      (typeof plugin.render.attributes === 'function'
        ? (
            plugin.render.attributes as (
              props: TProps
            ) => UnknownObject | undefined
          )(newProps)
        : (plugin.render.attributes as UnknownObject)) ?? undefined;

    newProps.attributes = mergeNodeAttributes(newProps.attributes, attributes);
  }

  finalizeNodeAttributes(newProps.attributes);

  return newProps;
};
