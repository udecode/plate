import React from 'react';

import { getCompiledPlateModelBinding } from '../../internal/plugin/compilePlateModel';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import { isMarkActive } from '../../internal/plugin/mergeNodeAttributes.internal';
import type { AnyBasePlugin, RenderTextProps } from '../../lib';
import { type EditorNodeProps, EditorText } from '../components/plate-nodes';
import type { Editor } from '../editor/Editor';
import { useOptionalEditorContext } from '../internal/plite-components';
import { useEditorReadOnly } from '../plite-react';
import { getRenderNodeProps } from './getRenderNodeProps.internal';

type PlateTextRenderProps = EditorNodeProps & RenderTextProps;

export type RenderText = (
  props: PlateTextRenderProps
) => React.ReactElement<any>;

/**
 * Get an `Editable.renderText` handler for one plugin-owned property key.
 */
export const pluginRenderText = (
  modelEditor: Editor,
  plugin: AnyBasePlugin
): RenderText =>
  function RenderText(nodeProps) {
    const editor = useOptionalEditorContext() ?? modelEditor;
    const readOnly = useEditorReadOnly();
    const component =
      plugin.render.mark?.placement === 'text' ? plugin.component : undefined;
    const Component =
      component && typeof component !== 'string' ? component : undefined;
    const intrinsic = typeof component === 'string' ? component : undefined;
    const { children, text } = nodeProps;
    const textKey = getCompiledPlateModelBinding(editor, plugin)?.propertyKey;

    if (isEditOnly(readOnly, plugin, 'render')) return children;
    if (!textKey) return children;

    if (isMarkActive(text, textKey)) {
      const Text = Component ?? EditorText;

      const ctxProps = getRenderNodeProps({
        editor,
        plugin,
        props: nodeProps as any,
        readOnly,
      });

      const defaultProps = intrinsic ? { as: intrinsic } : {};

      return (
        <Text {...defaultProps} {...ctxProps}>
          {children}
        </Text>
      );
    }

    return children;
  };
