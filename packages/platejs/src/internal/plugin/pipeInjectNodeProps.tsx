import type { Editor } from '../../lib/editor';
import type {
  AnyPluginBase,
  GetInjectNodePropsOptions,
  GetInjectNodePropsReturnType,
} from '../../lib/plugin';
import { getCompiledPlatePlugin, getPlateRuntime } from './compilePlateModel';
import { isEditOnly } from './isEditOnlyDisabled';
import { mergeNodeAttributes } from './mergeNodeAttributes.internal';
import { pluginInjectNodeProps } from './pluginInjectNodeProps';

/** Inject plugin props into node attributes in compiled plugin order. */
export const pipeInjectNodeProps = <
  TNodeProps extends GetInjectNodePropsOptions & {
    attributes: GetInjectNodePropsReturnType;
  },
>(
  editor: Editor,
  nodeProps: TNodeProps,
  readOnly = false
) => {
  let attributes: TNodeProps['attributes'] & GetInjectNodePropsReturnType =
    nodeProps.attributes;

  const injectionNames = nodeProps.element
    ? getPlateRuntime(editor).pluginCache.inject.nodeProps.element
    : nodeProps.text
      ? getPlateRuntime(editor).pluginCache.inject.nodeProps.text
      : [];

  injectionNames.forEach((name) => {
    const plugin = getCompiledPlatePlugin(
      editor,
      name
    ) as unknown as AnyPluginBase;

    if (isEditOnly(readOnly, plugin, 'inject')) return;

    const currentNodeProps =
      attributes === nodeProps.attributes
        ? nodeProps
        : { ...nodeProps, attributes };
    const newAttributes = pluginInjectNodeProps(
      editor,
      plugin,
      currentNodeProps
    );

    if (!newAttributes) return;

    attributes = mergeNodeAttributes(attributes, newAttributes);
  });

  return { ...nodeProps, attributes };
};
