import type {
  GetInjectNodePropsOptions,
  GetInjectNodePropsReturnType,
} from '../../lib/plugin';
import type { UnknownObject } from '../../lib/types/AnyObject';

type RenderAttributesPlugin = {
  render: {
    attributes?: unknown;
  };
};

export const getPluginRenderAttributes = <
  TProps extends GetInjectNodePropsOptions & {
    attributes?: GetInjectNodePropsReturnType;
    children: any;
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
        : (plugin.render.attributes as UnknownObject)) ?? {};

    newProps.attributes = {
      ...newProps.attributes,
      ...attributes,
    };
  }

  Object.keys(newProps.attributes).forEach((key) => {
    if (newProps.attributes?.[key] === undefined) {
      delete newProps.attributes?.[key];
    }
  });

  return newProps;
};
