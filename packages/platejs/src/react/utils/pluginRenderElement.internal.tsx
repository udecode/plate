import React from 'react';

import type { Path } from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import { mergePlateRenderedAttributes } from '../../internal/mergePlateRenderedAttributes';
import { getPlateRuntime } from '../../internal/plugin/compilePlateModel';
import { getDefaultElementTag } from '../../internal/plugin/defaultElementTag';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import type { RenderElementProps } from '../../lib';
import { renderFallbackContentRoots } from '../../static/utils/fallbackContentRoots.internal';
import { type EditorNodeProps, EditorElement } from '../components';
import type { Editor } from '../editor/Editor';
import { useRedrawWithBlock } from '../internal/block-redraws';
import { useEditorContext } from '../internal/plite-components';
import {
  getElementNodeKey,
  usePlateRenderedAttributes,
} from '../internal/rendered-attributes';
import { useEditorReadOnly, useClaimEditableDOMCommit } from '../plite-react';
import { createPluginContext } from '../plugin/createPluginContext.internal';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';
import { useEditor } from '../stores';
import { ElementProvider } from '../stores/element/useElementStore';
import { getRenderNodeProps } from './getRenderNodeProps.internal';

export type RenderElement = (
  props: EditorNodeProps & RenderElementProps & { path: Path }
) => React.ReactElement<any> | undefined;

function ElementContent({
  editor,
  plugin,
  pluginContext,
  ...initialProps
}: (EditorNodeProps & RenderElementProps & { path: Path }) & {
  pluginContext?: Record<string, unknown>;
}) {
  useRedrawWithBlock();
  let props = initialProps;
  const readOnly = useEditorReadOnly();
  const viewEditor = useEditorContext();
  const renderedAttributes = usePlateRenderedAttributes(
    getElementNodeKey(viewEditor, initialProps.element)
  );

  useClaimEditableDOMCommit();

  const isRenderEditOnly = isEditOnly(readOnly, plugin, 'render');
  const { children: _children } = props;
  const Component = isRenderEditOnly ? undefined : plugin.component;
  const Element =
    typeof Component === 'string'
      ? (EditorElement as any)
      : (Component ?? EditorElement);

  props = getRenderNodeProps({
    editor,
    plugin,
    pluginContext,
    props: props as any,
    readOnly,
  });
  props = {
    ...props,
    attributes: mergePlateRenderedAttributes(
      props.attributes,
      renderedAttributes
    ),
  };
  const { path: _path, ...nodeProps } = props;

  let children = _children;

  getPlateRuntime(editor).pluginCache.slots.wrapNodeChildren.forEach((name) => {
    const wrapperContext = createPluginContext(editor, name);
    const { plugin: innerPlugin } = wrapperContext;

    if (isEditOnly(readOnly, innerPlugin, 'slots')) return;

    const renderBelow =
      innerPlugin.slots.wrapNodeChildren ??
      failInvariant('Expected value to be defined');
    const wrapperProps = { ...nodeProps, renderPath: _path };

    const wrap = renderBelow({ ...wrapperProps, ...wrapperContext });

    if (wrap) {
      children = wrap({ ...wrapperProps, children });
    }
  });

  const tag = Component ?? getDefaultElementTag(nodeProps.attributes);
  const defaultProps = typeof tag === 'string' ? { as: tag } : {};

  let component: React.ReactNode = (
    <Element {...defaultProps} {...nodeProps}>
      {children}
      {isRenderEditOnly
        ? renderFallbackContentRoots(editor, nodeProps.element, nodeProps.slots)
        : null}

      <AfterNodeChildren {...defaultProps} {...nodeProps} />
    </Element>
  );

  getPlateRuntime(editor).pluginCache.slots.wrapNode.forEach((name) => {
    const wrapperContext = createPluginContext(editor, name);
    const { plugin: innerPlugin2 } = wrapperContext;

    if (isEditOnly(readOnly, innerPlugin2, 'slots')) return;

    const renderAbove =
      innerPlugin2.slots.wrapNode ??
      failInvariant('Expected value to be defined');
    const matchProps = {
      editor,
      element: nodeProps.element,
      renderPath: _path,
    };

    if (typeof renderAbove !== 'function') {
      if (renderAbove.match && !renderAbove.match(matchProps)) return;

      const wrapperProps = { ...nodeProps, renderPath: _path };
      const InnerComponent = renderAbove.component;

      component = (
        <InnerComponent {...wrapperProps} {...(wrapperContext as any)}>
          {component}
        </InnerComponent>
      );

      return;
    }
    const wrapperProps = { ...nodeProps, renderPath: _path };

    const wrap = renderAbove({ ...wrapperProps, ...wrapperContext });

    if (wrap) {
      component = wrap({ ...wrapperProps, children: component });
    }
  });

  return component;
}

export function AfterNodeChildren({ ...props }: any) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();

  return (
    <>
      {getPlateRuntime(editor).pluginCache.slots.afterNodeChildren.map(
        (name) => {
          const pluginContext = createPluginContext(editor, name);
          const { plugin } = pluginContext;

          if (isEditOnly(readOnly, plugin, 'slots')) return null;

          const Component =
            plugin.slots.afterNodeChildren ??
            failInvariant('Expected value to be defined');

          return <Component {...props} {...pluginContext} key={name} />;
        }
      )}
    </>
  );
}

/**
 * Get an `Editable.renderElement` handler for one plugin-owned element type.
 */
export const pluginRenderElement = (
  editor: Editor,
  plugin: AnyResolvedPlugin
): RenderElement => {
  const pluginContext = createPluginContext(editor, plugin);

  return function render(props) {
    const { element, path } = props;

    return (
      <ElementProvider
        element={element}
        entry={[element, path]}
        path={path}
        scope={plugin.name}
      >
        <ElementContent
          {...props}
          editor={editor}
          plugin={plugin}
          pluginContext={pluginContext}
        />
      </ElementProvider>
    );
  };
};
