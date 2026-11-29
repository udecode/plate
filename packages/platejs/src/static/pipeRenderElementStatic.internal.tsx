import React from 'react';

import {
  getCompiledPlateModelBinding,
  getCompiledPlatePluginByType,
} from '../internal/plugin/compilePlateModel';
import { getDefaultElementTag } from '../internal/plugin/defaultElementTag';
import type { AnyPluginBase, Editor } from '../lib';
import { EditorElement } from './components/plite-nodes';
import {
  type PliteRenderElement,
  pluginRenderElementStatic,
  renderStaticAfterNodeChildren,
} from './pluginRenderElementStatic.internal';
import { getRenderNodeStaticProps } from './utils/getRenderNodeStaticProps.internal';

export const pipeRenderElementStatic = (editor: Editor): PliteRenderElement =>
  function render(props) {
    const plugin = getCompiledPlatePluginByType(
      editor,
      props.element.type
    ) as unknown as AnyPluginBase | undefined;
    const binding = plugin
      ? getCompiledPlateModelBinding(editor, plugin)
      : undefined;

    if (plugin && binding?.kind === 'element') {
      return pluginRenderElementStatic(editor, plugin)(props);
    }

    const ctxProps = getRenderNodeStaticProps({
      editor,
      path: props.path,
      props: { ...props } as any,
    });

    return (
      <EditorElement
        {...ctxProps}
        as={getDefaultElementTag(ctxProps.attributes)}
      >
        {props.children}

        {renderStaticAfterNodeChildren(editor, ctxProps)}
      </EditorElement>
    );
  };
