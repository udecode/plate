import React from 'react';

import type { Element, Path } from '../../facade';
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
  BlockRedraw,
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
import { ElementProvider } from '../stores';
import { getRenderNodeProps } from './getRenderNodeProps.internal';
import {
  AfterNodeChildren,
  pluginRenderElement,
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
  editor,
  element,
  plugin,
  slots,
}: {
  attributes: RenderElementProps['attributes'];
  children: React.ReactNode;
  editor: Editor;
  element: Element;
  plugin: AnyResolvedPlugin;
  slots: RenderElementProps['slots'];
}) {
  const path = getRenderedElementPath(editor, element, attributes);

  return (
    <ElementProvider
      element={element}
      entry={[element, path]}
      path={path}
      scope={plugin.name}
    >
      <FastElementBody
        attributes={attributes}
        editor={editor}
        element={element}
        path={path}
        plugin={plugin}
        slots={slots}
      >
        {children}
      </FastElementBody>
    </ElementProvider>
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

function FastElementBody({
  attributes,
  children,
  editor,
  element,
  path,
  plugin,
  slots,
}: {
  attributes: RenderElementProps['attributes'];
  children: React.ReactNode;
  editor: Editor;
  element: Element;
  path: Path;
  plugin: AnyResolvedPlugin;
  slots: RenderElementProps['slots'];
}) {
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

  return (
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
  );
}

function FastIntrinsicElement({
  attributes,
  children,
  editor,
  element,
  isVoidTag,
  plugin,
  renderBelowNodes,
  slots,
  tag,
}: {
  attributes: RenderElementProps['attributes'];
  children: React.ReactNode;
  editor: Editor;
  element: Element;
  isVoidTag: boolean;
  plugin: AnyResolvedPlugin;
  renderBelowNodes: boolean;
  slots: RenderElementProps['slots'];
  tag: keyof HTMLElementTagNameMap;
}) {
  const path = getRenderedElementPath(editor, element, attributes);

  return (
    <ElementProvider
      element={element}
      entry={[element, path]}
      path={path}
      scope={plugin.name}
    >
      <FastIntrinsicElementBody
        attributes={attributes}
        editor={editor}
        element={element}
        isVoidTag={isVoidTag}
        path={path}
        plugin={plugin}
        renderBelowNodes={renderBelowNodes}
        slots={slots}
        tag={tag}
      >
        {children}
      </FastIntrinsicElementBody>
    </ElementProvider>
  );
}

function FastIntrinsicElementBody({
  attributes,
  children,
  editor,
  element,
  isVoidTag,
  path,
  plugin,
  renderBelowNodes,
  slots,
  tag: Tag,
}: {
  attributes: RenderElementProps['attributes'];
  children: React.ReactNode;
  editor: Editor;
  element: Element;
  isVoidTag: boolean;
  path: Path;
  plugin: AnyResolvedPlugin;
  renderBelowNodes: boolean;
  slots: RenderElementProps['slots'];
  tag: keyof HTMLElementTagNameMap;
}) {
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

  if (effectiveIsVoidTag) {
    return React.createElement(
      'div',
      fastElementProps,
      React.createElement(effectiveTag, { contentEditable: false }),
      elementChildren
    );
  }

  return fallbackRoots
    ? React.createElement(
        effectiveTag,
        fastElementProps,
        elementChildren,
        fallbackRoots
      )
    : React.createElement(effectiveTag, fastElementProps, elementChildren);
}

function PluginElementWithPath({
  editor,
  plugin,
  props,
}: {
  editor: Editor;
  plugin: AnyResolvedPlugin;
  props: RenderElementProps;
}) {
  const path = getRenderedElementPath(editor, props.element, props.attributes);

  const pluginContext = createPluginContext(editor, plugin.name);

  return pluginRenderElement(
    editor,
    pluginContext.plugin
  )({
    ...pluginContext,
    ...props,
    path,
  });
}

function DefaultElementWithPath({
  editor,
  props,
}: {
  editor: Editor;
  props: RenderElementProps;
}) {
  useRedrawWithBlock();
  const readOnly = useEditorReadOnly();
  const viewEditor = useEditorContext();
  const path = getRenderedElementPath(editor, props.element, props.attributes);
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

  return (
    <ElementProvider
      element={ctxProps.element}
      entry={[ctxProps.element, path]}
      path={path}
      scope={ctxProps.element.type ?? 'default'}
    >
      <DefaultPlateElement
        {...nodeProps}
        as={getDefaultElementTag(attributes)}
        attributes={attributes}
      >
        {props.children}

        <AfterNodeChildren {...nodeProps} />
      </DefaultPlateElement>
    </ElementProvider>
  );
}

/** @see {@link RenderElement} */
export const pipeRenderElement = (
  modelEditor: Editor,
  renderElementProp?: InternalRenderElement
): InternalRenderElement => {
  const hasNodeWrappers =
    getPlateRuntime(modelEditor).pluginCache.slots.wrapNode.length > 0;
  const hasAfterNodeChildren =
    getPlateRuntime(modelEditor).pluginCache.slots.afterNodeChildren.length > 0;

  const render = (editor: Editor, props: RenderElementProps) => {
    if (renderElementProp) {
      const path = getRenderedElementPath(
        editor,
        props.element,
        props.attributes
      );
      const rendered = renderElementProp({ ...props, path });

      if (rendered != null) return rendered;
    }

    const plugin = getCompiledPlatePluginByType(
      editor,
      props.element.type
    ) as unknown as AnyResolvedPlugin | undefined;
    const binding = plugin
      ? getCompiledPlateModelBinding(editor, plugin)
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
        const hasBelowNodeWrappers =
          getPlateRuntime(editor).pluginCache.slots.wrapNodeChildren.length > 0;
        if (!inset && !hasBelowNodeWrappers) {
          return (
            <FastIntrinsicElement
              attributes={props.attributes}
              editor={editor}
              element={props.element}
              isVoidTag={isVoidTag}
              plugin={plugin}
              renderBelowNodes={false}
              slots={props.slots}
              tag={Tag}
            >
              {props.children}
            </FastIntrinsicElement>
          );
        }

        if (!inset && hasBelowNodeWrappers) {
          return (
            <FastIntrinsicElement
              attributes={props.attributes}
              editor={editor}
              element={props.element}
              isVoidTag={isVoidTag}
              plugin={plugin}
              renderBelowNodes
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
              editor={editor}
              element={props.element}
              plugin={plugin}
              slots={props.slots}
            >
              {props.children}
            </FastElementWithPath>
          );
        }

        return (
          <PluginElementWithPath
            editor={editor}
            plugin={plugin}
            props={props}
          />
        );
      }

      return (
        <PluginElementWithPath editor={editor} plugin={plugin} props={props} />
      );
    }

    return <DefaultElementWithPath editor={editor} props={props} />;
  };

  const RenderElement = ({ props }: { props: RenderElementProps }) => {
    const { editor: viewEditor, wrap } = usePlateRenderContext(modelEditor);

    return wrap(render(viewEditor, props));
  };

  const RenderInjectedElement = ({ props }: { props: RenderElementProps }) => {
    const { editor: viewEditor, wrap } = usePlateRenderContext(modelEditor);
    const version = useBlockRedraw(
      viewEditor,
      getRenderedElementPath(viewEditor, props.element, props.attributes)
    );
    const rendered = wrap(render(viewEditor, props));

    return version === null ? (
      rendered
    ) : (
      <BlockRedraw version={version}>{rendered}</BlockRedraw>
    );
  };
  const injected = getPlateRuntime(modelEditor).pluginCache.inject.nodeProps;
  const Render =
    injected.element.length > 0 || injected.text.length > 0
      ? RenderInjectedElement
      : RenderElement;

  return function renderElement(props) {
    return <Render props={props} />;
  };
};
