import React from 'react';

import {
  type Element,
  type Path,
  setElementFactoryRendererCapability,
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import { mergePlateRenderedAttributes } from '../../internal/mergePlateRenderedAttributes';
import {
  getCompiledPlateModelBinding,
  getCompiledPlatePluginByType,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import {
  getDefaultElementTag,
  isHtmlVoidElementTag,
} from '../../internal/plugin/defaultElementTag';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import {
  finalizeNodeAttributes,
  mergeNodeAttributes,
} from '../../internal/plugin/mergeNodeAttributes.internal';
import { pipeInjectNodeProps } from '../../internal/plugin/pipeInjectNodeProps';
import { getPluginNodeClass } from '../../internal/plugin/pluginNodeClass.internal';
import type { RenderElementProps } from '../../lib';
import { renderFallbackContentRoots } from '../../static/utils/fallbackContentRoots.internal';
import { EditorElement } from '../components';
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
import { useEditorReadOnly } from '../plite-react';
import { createPluginContext } from '../plugin/createPluginContext.internal';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';
import {
  renderElementProvider,
  useElementProvider,
} from '../stores/element/useElementStore';
import { getRenderNodeProps } from './getRenderNodeProps.internal';
import {
  AfterNodeChildren,
  PluginElementContent,
} from './pluginRenderElement.internal';

type InternalRenderElement = (props: RenderElementProps) => React.ReactNode;

const getRenderedElementPath = (
  editor: Editor,
  element: Element,
  attributes: RenderElementProps['attributes']
) => {
  const pathAttribute = attributes['data-editor-path'];

  if (typeof pathAttribute === 'string') {
    const path = pathAttribute.split(',').map(Number);

    if (
      pathAttribute.length > 0 &&
      path.length > 0 &&
      path.every(Number.isSafeInteger)
    ) {
      return path;
    }

    throw new Error('Rendered element has an invalid data-editor-path.');
  }

  const path = editor.read.nodes.path(element);

  if (!path) {
    throw new Error('Rendered element is not present in the editor snapshot.');
  }

  return path;
};

const withOptionalPluginClass = (
  attributes: RenderElementProps['attributes'],
  pluginName: string,
  isRenderEditOnly: boolean
) => {
  if (isRenderEditOnly) return attributes;

  const pluginClass = getPluginNodeClass(pluginName);

  if (!pluginClass) return attributes;

  return mergeNodeAttributes(
    { className: pluginClass },
    attributes as unknown as Record<string, unknown>
  ) as unknown as RenderElementProps['attributes'];
};

function FastElementWithPath({
  attributes,
  children,
  editor: modelEditor,
  element,
  hasInjected,
  plugin,
  slots,
}: {
  attributes: RenderElementProps['attributes'];
  children: React.ReactNode;
  editor: Editor;
  element: Element;
  hasInjected: boolean;
  plugin: AnyResolvedPlugin;
  slots: RenderElementProps['slots'];
}) {
  const { editor, wrap } = usePlateRenderContext(modelEditor);
  const path = getRenderedElementPath(editor, element, attributes);
  const blockRedrawVersion = useBlockRedraw(editor, path, hasInjected);
  const elementProvider = useElementProvider({
    element,
    entry: [element, path],
    path,
    scope: plugin.name,
  });
  useRedrawWithBlock();
  const readOnly = useEditorReadOnly();
  const viewEditor = useEditorContext();
  const pluginContext = createPluginContext(editor, plugin.name);
  const isRenderEditOnly = isEditOnly(readOnly, plugin, 'render');
  const baseAttributes = withOptionalPluginClass(
    attributes,
    plugin.name,
    isRenderEditOnly
  );
  const injectedAttributes = getFastInjectedAttributes({
    attributes: baseAttributes,
    editor,
    element,
    path,
    readOnly,
  });
  const renderedAttributes = usePlateRenderedAttributes(
    getElementNodeKey(viewEditor, element)
  );
  const mergedAttributes = mergePlateRenderedAttributes(
    injectedAttributes,
    renderedAttributes
  );
  const tag =
    !isRenderEditOnly && typeof plugin.component === 'string'
      ? plugin.component
      : getDefaultElementTag(mergedAttributes);

  const rendered = wrap(
    renderElementProvider(
      elementProvider,
      <EditorElement
        {...pluginContext}
        as={tag}
        attributes={mergedAttributes}
        element={element}
        slots={slots}
      >
        {children}
        {isRenderEditOnly
          ? renderFallbackContentRoots(editor, element, slots)
          : null}
      </EditorElement>
    )
  );

  return blockRedrawVersion === null ? (
    rendered
  ) : (
    <BlockRedrawContext value={blockRedrawVersion}>
      {rendered}
    </BlockRedrawContext>
  );
}

function getFastInjectedAttributes({
  attributes,
  editor,
  element,
  path,
  readOnly,
}: {
  attributes: RenderElementProps['attributes'];
  editor: Editor;
  element: Element;
  path: Path;
  readOnly: boolean;
}) {
  if (
    getPlateRuntime(editor).pluginCache.inject.nodeProps.element.length === 0
  ) {
    return attributes;
  }

  return finalizeNodeAttributes(
    pipeInjectNodeProps(
      editor,
      {
        attributes,
        element,
        path,
      },
      readOnly
    ).attributes
  );
}

function FastIntrinsicElement({
  attributes,
  children,
  editor: modelEditor,
  element,
  hasInjected,
  isVoidTag,
  plugin,
  renderBelowNodes,
  slots,
  tag: Tag,
}: {
  attributes: RenderElementProps['attributes'];
  children: React.ReactNode;
  editor: Editor;
  element: Element;
  hasInjected: boolean;
  isVoidTag: boolean;
  plugin: AnyResolvedPlugin;
  renderBelowNodes: boolean;
  slots: RenderElementProps['slots'];
  tag: keyof HTMLElementTagNameMap;
}) {
  const { editor, wrap: wrapRenderContext } =
    usePlateRenderContext(modelEditor);
  const path = getRenderedElementPath(editor, element, attributes);
  const blockRedrawVersion = useBlockRedraw(editor, path, hasInjected);
  const elementProvider = useElementProvider({
    element,
    entry: [element, path],
    path,
    scope: plugin.name,
  });
  useRedrawWithBlock();
  const readOnly = useEditorReadOnly();
  const viewEditor = useEditorContext();
  const elementContext = createPluginContext(editor, plugin.name);
  const isRenderEditOnly = isEditOnly(readOnly, plugin, 'render');
  const baseAttributes = withOptionalPluginClass(
    attributes,
    plugin.name,
    isRenderEditOnly
  );
  const injectedAttributes = getFastInjectedAttributes({
    attributes: baseAttributes,
    editor,
    element,
    path,
    readOnly,
  });
  const renderedAttributes = usePlateRenderedAttributes(
    getElementNodeKey(viewEditor, element)
  );
  const mergedAttributes = mergePlateRenderedAttributes(
    injectedAttributes,
    renderedAttributes
  );

  let elementChildren = children;

  if (renderBelowNodes) {
    const nodeProps = {
      ...elementContext,
      attributes: mergedAttributes,
      children,
      element,
      renderPath: path,
      slots,
    };

    getPlateRuntime(editor).pluginCache.slots.wrapNodeChildren.forEach(
      (name) => {
        const wrapperContext = createPluginContext(editor, name);

        if (isEditOnly(readOnly, wrapperContext.plugin, 'slots')) return;

        const wrap = (
          wrapperContext.plugin.slots.wrapNodeChildren ??
          failInvariant('Expected value to be defined')
        )({
          ...nodeProps,
          ...wrapperContext,
        });

        if (wrap) {
          elementChildren = wrap({
            ...nodeProps,
            children: elementChildren,
          });
        }
      }
    );
  }

  const fallbackRoots = isRenderEditOnly
    ? renderFallbackContentRoots(editor, element, slots)
    : null;
  const effectiveTag: keyof HTMLElementTagNameMap = isRenderEditOnly
    ? getDefaultElementTag(mergedAttributes)
    : Tag;
  const effectiveIsVoidTag = isRenderEditOnly ? false : isVoidTag;
  const isInline = Boolean(
    (mergedAttributes as { 'data-editor-inline'?: boolean })[
      'data-editor-inline'
    ]
  );
  const fastElementProps: React.HTMLAttributes<HTMLElement> &
    React.RefAttributes<HTMLElement> & { 'data-editor-node': 'element' } = {
    ...mergedAttributes,
    'data-editor-node': 'element',
    style: isInline
      ? mergedAttributes.style
      : {
          position: 'relative',
          ...mergedAttributes.style,
        },
  };

  const rendered = effectiveIsVoidTag
    ? React.createElement(
        'div',
        fastElementProps,
        React.createElement(effectiveTag, { contentEditable: false }),
        elementChildren
      )
    : fallbackRoots
      ? React.createElement(
          effectiveTag,
          fastElementProps,
          elementChildren,
          fallbackRoots
        )
      : React.createElement(effectiveTag, fastElementProps, elementChildren);

  const wrapped = wrapRenderContext(
    renderElementProvider(elementProvider, rendered)
  );

  return blockRedrawVersion === null ? (
    wrapped
  ) : (
    <BlockRedrawContext value={blockRedrawVersion}>
      {wrapped}
    </BlockRedrawContext>
  );
}

function DefaultElementWithPath({
  editor: modelEditor,
  hasInjected,
  props,
}: {
  editor: Editor;
  hasInjected: boolean;
  props: RenderElementProps;
}) {
  const { editor, wrap } = usePlateRenderContext(modelEditor);
  const path = getRenderedElementPath(editor, props.element, props.attributes);
  const blockRedrawVersion = useBlockRedraw(editor, path, hasInjected);
  useRedrawWithBlock();
  const readOnly = useEditorReadOnly();
  const viewEditor = useEditorContext();
  const renderedAttributes = usePlateRenderedAttributes(
    getElementNodeKey(viewEditor, props.element)
  );
  const ctxProps = getRenderNodeProps({
    editor,
    props: { ...props, path },
    readOnly,
  });
  const attributes = mergePlateRenderedAttributes(
    ctxProps.attributes,
    renderedAttributes
  );
  const DefaultPlateElement = EditorElement as unknown as React.ComponentType<
    Omit<typeof ctxProps, 'path'> & {
      as: 'div' | 'span';
      children: React.ReactNode;
    }
  >;
  const { path: _path, ...nodeProps } = ctxProps;
  const elementProvider = useElementProvider({
    element: ctxProps.element,
    entry: [ctxProps.element, path],
    path,
    scope: ctxProps.element.type ?? 'default',
  });

  const wrapped = wrap(
    renderElementProvider(
      elementProvider,
      <DefaultPlateElement
        {...nodeProps}
        as={getDefaultElementTag(attributes)}
        attributes={attributes}
      >
        {props.children}

        <AfterNodeChildren {...nodeProps} />
      </DefaultPlateElement>
    )
  );

  return blockRedrawVersion === null ? (
    wrapped
  ) : (
    <BlockRedrawContext value={blockRedrawVersion}>
      {wrapped}
    </BlockRedrawContext>
  );
}

/** @see {@link RenderElement} */
export const pipeRenderElement = (
  modelEditor: Editor,
  renderElementProp?: InternalRenderElement
): InternalRenderElement => {
  const plateRuntime = getPlateRuntime(modelEditor);
  const hasNodeWrappers = plateRuntime.pluginCache.slots.wrapNode.length > 0;
  const hasAfterNodeChildren =
    plateRuntime.pluginCache.slots.afterNodeChildren.length > 0;
  const hasBelowNodeWrappers =
    plateRuntime.pluginCache.slots.wrapNodeChildren.length > 0;
  const injected = plateRuntime.pluginCache.inject.nodeProps;
  const hasInjected = injected.element.length > 0 || injected.text.length > 0;

  const renderDirect = (props: RenderElementProps) => {
    const plugin = getCompiledPlatePluginByType(
      modelEditor,
      props.element.type
    ) as unknown as AnyResolvedPlugin | undefined;
    const binding = plugin
      ? getCompiledPlateModelBinding(modelEditor, plugin)
      : undefined;

    if (plugin && binding?.kind === 'element') {
      if (
        !hasNodeWrappers &&
        !hasAfterNodeChildren &&
        (plugin.component === undefined ||
          typeof plugin.component === 'string') &&
        !plugin.render.attributes
      ) {
        const inset = plugin.rules.selection?.affinity === 'directional';
        const Tag =
          typeof plugin.component === 'string'
            ? plugin.component
            : getDefaultElementTag(props.attributes);
        const isVoidTag = isHtmlVoidElementTag(Tag);

        if (!inset) {
          return (
            <FastIntrinsicElement
              attributes={props.attributes}
              editor={modelEditor}
              element={props.element}
              hasInjected={hasInjected}
              isVoidTag={isVoidTag}
              plugin={plugin}
              renderBelowNodes={hasBelowNodeWrappers}
              slots={props.slots}
              tag={Tag}
            >
              {props.children}
            </FastIntrinsicElement>
          );
        }

        if (!hasBelowNodeWrappers) {
          return (
            <FastElementWithPath
              attributes={props.attributes}
              editor={modelEditor}
              element={props.element}
              hasInjected={hasInjected}
              plugin={plugin}
              slots={props.slots}
            >
              {props.children}
            </FastElementWithPath>
          );
        }
      }

      return (
        <PluginElementContent
          {...(props as any)}
          editor={modelEditor}
          hasInjected={hasInjected}
          plugin={plugin}
          resolvePath={getRenderedElementPath}
        />
      );
    }

    return (
      <DefaultElementWithPath
        editor={modelEditor}
        hasInjected={hasInjected}
        props={props}
      />
    );
  };

  if (!renderElementProp) {
    return setElementFactoryRendererCapability(renderDirect);
  }

  const RenderCustomElement = ({ props }: { props: RenderElementProps }) => {
    const { editor: viewEditor, wrap } = usePlateRenderContext(modelEditor);
    const path = getRenderedElementPath(
      viewEditor,
      props.element,
      props.attributes
    );
    const version = useBlockRedraw(viewEditor, path, hasInjected);
    const rendered = renderElementProp({ ...props, path });
    if (rendered == null) {
      return renderDirect(props);
    }
    const wrapped = wrap(rendered);

    return version === null ? (
      wrapped
    ) : (
      <BlockRedrawContext value={version}>{wrapped}</BlockRedrawContext>
    );
  };

  return setElementFactoryRendererCapability((props) => (
    <RenderCustomElement props={props} />
  ));
};
