import React from 'react';

import type { NodeKey, Path } from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import {
  EMPTY_RENDERED_ATTRIBUTES,
  mergePlateRenderedAttributes,
} from '../../internal/mergePlateRenderedAttributes';
import { getPlateRuntime } from '../../internal/plugin/compilePlateModel';
import { getDefaultElementTag } from '../../internal/plugin/defaultElementTag';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import type { RenderElementProps } from '../../lib';
import { renderFallbackContentRoots } from '../../static/utils/fallbackContentRoots.internal';
import { type EditorNodeProps, EditorElement } from '../components';
import type { Editor } from '../editor/Editor';
import {
  BlockRedrawContext,
  useBlockRedraw,
  useRedrawWithBlock,
} from '../internal/block-redraws';
import { usePlateRenderContext } from '../internal/plate-context';
import { useEditorContext } from '../internal/plite-components';
import {
  getElementNodeKey,
  usePlateRenderedAttributes,
} from '../internal/rendered-attributes';
import { useEditorReadOnly, useClaimEditableDOMCommit } from '../plite-react';
import { createPluginContext } from '../plugin/createPluginContext.internal';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';
import { useEditor } from '../stores';
import {
  renderElementProvider,
  useElementProvider,
} from '../stores/element/useElementStore';
import { getRenderNodeProps } from './getRenderNodeProps.internal';

export type RenderElement = (
  props: EditorNodeProps & RenderElementProps & { path: Path }
) => React.ReactElement<any> | undefined;

const PLAIN_PLUGIN_CONTEXT_CACHE = new WeakMap<
  object,
  Record<string, unknown>
>();

const materializePluginContext = (
  pluginContext: Record<string, unknown>
): Record<string, unknown> => {
  const cached = PLAIN_PLUGIN_CONTEXT_CACHE.get(pluginContext);

  if (cached) return cached;

  const plain = { ...pluginContext };

  PLAIN_PLUGIN_CONTEXT_CACHE.set(pluginContext, plain);

  return plain;
};

export function PluginElementContent({
  editor: initialEditor,
  hasInjected = false,
  plugin,
  pluginContext,
  resolvePath,
  ...initialProps
}: Omit<EditorNodeProps & RenderElementProps, 'path'> & {
  hasInjected?: boolean;
  path?: Path;
  pluginContext?: Record<string, unknown>;
  resolvePath?: (
    editor: Editor,
    element: RenderElementProps['element'],
    attributes: RenderElementProps['attributes']
  ) => Path;
}) {
  const { editor, wrap: wrapRenderContext } =
    usePlateRenderContext(initialEditor);
  const path =
    initialProps.path ??
    resolvePath?.(editor, initialProps.element, initialProps.attributes) ??
    failInvariant('Expected element path');
  const blockRedrawVersion = useBlockRedraw(editor, path, hasInjected);
  const resolvedPluginContext = materializePluginContext(
    pluginContext ?? createPluginContext(editor, plugin.name)
  );
  const elementProvider = useElementProvider({
    element: initialProps.element,
    entry: [initialProps.element, path],
    path,
    scope: plugin.name,
  });
  useRedrawWithBlock();
  let props = {
    ...resolvedPluginContext,
    ...initialProps,
    path,
  } as EditorNodeProps & RenderElementProps & { path: Path };
  const readOnly = useEditorReadOnly();
  const viewEditor = useEditorContext();
  const attrNodeKey = initialProps.attributes['data-editor-node-key'];
  const renderedAttributes = usePlateRenderedAttributes(
    typeof attrNodeKey === 'string' && attrNodeKey.length > 0
      ? (attrNodeKey as NodeKey)
      : getElementNodeKey(viewEditor, initialProps.element)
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
    pluginContext: resolvedPluginContext,
    props: props as any,
    readOnly,
  });
  if (renderedAttributes !== EMPTY_RENDERED_ATTRIBUTES) {
    props = {
      ...props,
      attributes: mergePlateRenderedAttributes(
        props.attributes,
        renderedAttributes
      ),
    };
  }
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

  const runtimeSlots = getPlateRuntime(editor).pluginCache.slots;
  const tag = Component ?? getDefaultElementTag(nodeProps.attributes);
  const defaultProps = typeof tag === 'string' ? { as: tag } : {};

  let component: React.ReactNode = (
    <Element {...defaultProps} {...nodeProps}>
      {children}
      {isRenderEditOnly
        ? renderFallbackContentRoots(editor, nodeProps.element, nodeProps.slots)
        : null}

      {runtimeSlots.afterNodeChildren.length > 0 ? (
        <AfterNodeChildren {...defaultProps} {...nodeProps} />
      ) : null}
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

  const rendered = wrapRenderContext(
    renderElementProvider(elementProvider, component)
  );

  return blockRedrawVersion === null ? (
    rendered
  ) : (
    <BlockRedrawContext value={blockRedrawVersion}>
      {rendered}
    </BlockRedrawContext>
  );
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
  const pluginContext = materializePluginContext(
    createPluginContext(editor, plugin)
  );

  return function render(props) {
    return (
      <PluginElementContent
        {...props}
        editor={editor}
        plugin={plugin}
        pluginContext={pluginContext}
      />
    );
  };
};
