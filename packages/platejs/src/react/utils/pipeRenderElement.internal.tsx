import React from 'react';

import type { DOMElementSpec, Element, NodeKey, Path } from '../../facade';
import { setElementFactoryRendererCapability } from '../../facade';
import { mergePlateRenderedAttributes } from '../../internal/mergePlateRenderedAttributes';
import {
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
  getCompiledPlatePluginByType,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import {
  getDefaultElementTag,
  isHtmlVoidElementTag,
} from '../../internal/plugin/defaultElementTag';
import { isValidDOMElementSpec } from '../../internal/plugin/domSpec.internal';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import {
  finalizeNodeAttributes,
  mergeNodeAttributes,
} from '../../internal/plugin/mergeNodeAttributes.internal';
import { pipeInjectNodeProps } from '../../internal/plugin/pipeInjectNodeProps';
import { getPluginNodeClass } from '../../internal/plugin/pluginNodeClass.internal';
import type { RenderElementProps } from '../../lib';
import { applyDOMElementSpecToReact } from '../../static/utils/domSpecReact.internal';
import { renderFallbackContentRoots } from '../../static/utils/fallbackContentRoots.internal';
import { EditorElement } from '../components';
import type { Editor } from '../editor/Editor';
import {
  BlockRedrawContext,
  subscribeAllBlockRedraws,
  useBlockRedraw,
  useRedrawWithBlock,
} from '../internal/block-redraws';
import { usePlateRenderContext } from '../internal/plate-context';
import { useEditorContext } from '../internal/plite-components';
import {
  type PlateRenderedAttributeStore,
  getElementNodeKey,
  usePlateRenderedAttributes,
} from '../internal/rendered-attributes';
import { useEditorReadOnly } from '../plite-react';
import { createPluginContext } from '../plugin/createPluginContext.internal';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';
import { getRenderNodeProps } from './getRenderNodeProps.internal';
import {
  AfterNodeChildren,
  getResolvedRenderSlots,
  materializePluginContext,
  PluginElementContent,
} from './pluginRenderElement.internal';
import {
  createPlateElementDomSpecResolver,
  type ElementSpecEntry,
  subscribeHardAffinityBoundaryChanges,
} from './resolveDomSpec.internal';

type InternalRenderElement = (props: RenderElementProps) => React.ReactNode;

const LAST_RENDERED_ELEMENT_PATH = new WeakMap<
  Editor,
  WeakMap<Element, Path>
>();

const getRenderedElementPath = (
  editor: Editor,
  element: Element,
  attributes: RenderElementProps['attributes']
): Path => {
  const nodeKey = attributes['data-editor-node-key'];
  let resolved: Path | null = null;

  if (typeof nodeKey === 'string' && nodeKey.length > 0) {
    resolved = editor.read.nodes.path(nodeKey as NodeKey) ?? null;
  }

  if (!resolved) {
    resolved = editor.read.nodes.path(element) ?? null;
  }

  if (resolved) {
    let byElement = LAST_RENDERED_ELEMENT_PATH.get(editor);

    if (!byElement) {
      byElement = new WeakMap<Element, Path>();
      LAST_RENDERED_ELEMENT_PATH.set(editor, byElement);
    }
    byElement.set(element, resolved);

    return resolved;
  }

  // Composition-lease-held deleted elements still render their retained node.
  const cached = LAST_RENDERED_ELEMENT_PATH.get(editor)?.get(element);

  if (cached) {
    return cached;
  }

  throw new Error('Rendered element is not present in the editor snapshot.');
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
  useRedrawWithBlock();
  const readOnly = useEditorReadOnly();
  const viewEditor = useEditorContext();
  const pluginContext = materializePluginContext(
    createPluginContext(editor, plugin.name)
  );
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
  const attrNodeKey = attributes['data-editor-node-key'];
  const renderedAttributes = usePlateRenderedAttributes(
    typeof attrNodeKey === 'string' && attrNodeKey.length > 0
      ? (attrNodeKey as NodeKey)
      : getElementNodeKey(viewEditor, element)
  );
  const mergedAttributes = mergePlateRenderedAttributes(
    injectedAttributes,
    renderedAttributes
  );
  const fallbackTag =
    !isRenderEditOnly && typeof plugin.component === 'string'
      ? plugin.component
      : getDefaultElementTag(mergedAttributes);
  const domSpecResult =
    !isRenderEditOnly && typeof plugin.render.domSpec === 'function'
      ? (plugin.render.domSpec({
          editor,
          element,
          isInline: Boolean(
            (mergedAttributes as { 'data-editor-inline'?: boolean })[
              'data-editor-inline'
            ]
          ),
          isVoid: Boolean(
            (mergedAttributes as { 'data-editor-void'?: boolean })[
              'data-editor-void'
            ]
          ),
        }) as DOMElementSpec | null)
      : null;
  const resolved =
    domSpecResult && isValidDOMElementSpec(domSpecResult)
      ? applyDOMElementSpecToReact({
          attributes: mergedAttributes,
          children,
          fallbackTag,
          spec: domSpecResult,
        })
      : {
          attributes: mergedAttributes,
          children,
          tag: fallbackTag,
        };

  const rendered = wrap(
    <EditorElement
      {...pluginContext}
      as={resolved.tag}
      attributes={resolved.attributes}
      element={element}
      slots={slots}
    >
      {resolved.children}
      {isRenderEditOnly
        ? renderFallbackContentRoots(editor, element, slots)
        : null}
    </EditorElement>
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
  useRedrawWithBlock();
  const readOnly = useEditorReadOnly();
  const viewEditor = useEditorContext();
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
  const attrNodeKey = attributes['data-editor-node-key'];
  const renderedAttributes = usePlateRenderedAttributes(
    typeof attrNodeKey === 'string' && attrNodeKey.length > 0
      ? (attrNodeKey as NodeKey)
      : getElementNodeKey(viewEditor, element)
  );
  const mergedAttributes = mergePlateRenderedAttributes(
    injectedAttributes,
    renderedAttributes
  );

  let elementChildren = children;

  if (renderBelowNodes) {
    const resolvedSlots = getResolvedRenderSlots(editor);

    if (resolvedSlots.wrapNodeChildren.length > 0) {
      const elementContext = materializePluginContext(
        createPluginContext(editor, plugin.name)
      );
      const nodeProps = {
        ...elementContext,
        attributes: mergedAttributes,
        children,
        element,
        renderPath: path,
        slots,
      };

      for (const slot of resolvedSlots.wrapNodeChildren) {
        if (isEditOnly(readOnly, slot.plugin, 'slots')) continue;

        const wrap = slot.renderBelow({
          ...nodeProps,
          ...slot.context,
        });

        if (wrap) {
          elementChildren = wrap({
            ...nodeProps,
            children: elementChildren,
          });
        }
      }
    }
  }

  const fallbackRoots = isRenderEditOnly
    ? renderFallbackContentRoots(editor, element, slots)
    : null;
  const isInline = Boolean(
    (mergedAttributes as { 'data-editor-inline'?: boolean })[
      'data-editor-inline'
    ]
  );
  const isVoid = Boolean(
    (mergedAttributes as { 'data-editor-void'?: boolean })['data-editor-void']
  );
  const baseTag: keyof HTMLElementTagNameMap = isRenderEditOnly
    ? getDefaultElementTag(mergedAttributes)
    : Tag;
  const domSpecResult =
    !isRenderEditOnly && typeof plugin.render.domSpec === 'function'
      ? (plugin.render.domSpec({
          editor,
          element,
          isInline,
          isVoid,
        }) as DOMElementSpec | null)
      : null;
  const resolvedSpec =
    domSpecResult && isValidDOMElementSpec(domSpecResult)
      ? applyDOMElementSpecToReact({
          attributes: mergedAttributes,
          children: elementChildren,
          fallbackTag: baseTag,
          spec: domSpecResult,
        })
      : null;
  const effectiveTag: keyof HTMLElementTagNameMap =
    resolvedSpec?.tag ?? baseTag;
  const effectiveAttributes = (resolvedSpec?.attributes ??
    mergedAttributes) as typeof mergedAttributes;
  const effectiveChildren = resolvedSpec?.children ?? elementChildren;
  const effectiveIsVoidTag = isRenderEditOnly
    ? false
    : resolvedSpec
      ? isHtmlVoidElementTag(effectiveTag)
      : isVoidTag;
  const fastElementProps: React.HTMLAttributes<HTMLElement> &
    React.RefAttributes<HTMLElement> & { 'data-editor-node': 'element' } = {
    ...effectiveAttributes,
    'data-editor-node': 'element',
    style: isInline
      ? effectiveAttributes.style
      : {
          position: 'relative',
          ...effectiveAttributes.style,
        },
  };

  const rendered = effectiveIsVoidTag
    ? React.createElement(
        'div',
        fastElementProps,
        React.createElement(effectiveTag, { contentEditable: false }),
        effectiveChildren
      )
    : fallbackRoots
      ? React.createElement(
          effectiveTag,
          fastElementProps,
          effectiveChildren,
          fallbackRoots
        )
      : React.createElement(effectiveTag, fastElementProps, effectiveChildren);

  const wrapped = wrapRenderContext(rendered);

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

  const wrapped = wrap(
    <DefaultPlateElement
      {...nodeProps}
      as={getDefaultElementTag(attributes)}
      attributes={attributes}
    >
      {props.children}

      <AfterNodeChildren {...nodeProps} />
    </DefaultPlateElement>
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
  renderElementProp?: InternalRenderElement,
  renderedAttributeStore?: PlateRenderedAttributeStore
): InternalRenderElement => {
  const plateRuntime = getPlateRuntime(modelEditor);
  const hasNodeWrappers = plateRuntime.pluginCache.slots.wrapNode.length > 0;
  const hasAfterNodeChildren =
    plateRuntime.pluginCache.slots.afterNodeChildren.length > 0;
  const hasBelowNodeWrappers =
    plateRuntime.pluginCache.slots.wrapNodeChildren.length > 0;
  const injected = plateRuntime.pluginCache.inject.nodeProps;
  const hasInjected = injected.element.length > 0 || injected.text.length > 0;

  const entryByType = new Map<string, ElementSpecEntry>();
  const resolveElementEntry = (type: string): ElementSpecEntry => {
    const cached = entryByType.get(type);

    if (cached !== undefined) return cached;

    const plugin = getCompiledPlatePluginByType(
      modelEditor,
      type
    ) as unknown as AnyResolvedPlugin | undefined;
    const binding = plugin
      ? getCompiledPlateModelBinding(modelEditor, plugin)
      : undefined;

    if (!plugin || binding?.kind !== 'element') {
      entryByType.set(type, null);

      return null;
    }

    if (
      !hasNodeWrappers &&
      !hasAfterNodeChildren &&
      (plugin.component === undefined ||
        typeof plugin.component === 'string') &&
      !plugin.render.attributes
    ) {
      const inset = plugin.rules.selection?.affinity === 'directional';

      if (!inset) {
        const tag =
          typeof plugin.component === 'string' ? plugin.component : null;
        const entry: ElementSpecEntry = {
          fastKind: 'intrinsic',
          isVoidTag: tag ? isHtmlVoidElementTag(tag) : false,
          plugin,
          tag,
        };

        entryByType.set(type, entry);

        return entry;
      }

      if (!hasBelowNodeWrappers) {
        const entry: ElementSpecEntry = {
          fastKind: 'path',
          plugin,
        };

        entryByType.set(type, entry);

        return entry;
      }
    }

    let cachedPluginContext: Record<string, unknown> | undefined;
    const entry: ElementSpecEntry = {
      fastKind: 'plugin',
      plugin,
      get pluginContext() {
        cachedPluginContext ??= materializePluginContext(
          createPluginContext(modelEditor, plugin.name)
        );

        return cachedPluginContext;
      },
    };

    entryByType.set(type, entry);

    return entry;
  };

  const renderDirect = (props: RenderElementProps) => {
    const entry = resolveElementEntry(props.element.type);

    if (entry) {
      if (entry.fastKind === 'intrinsic') {
        const Tag = entry.tag ?? getDefaultElementTag(props.attributes);
        const isVoidTag = entry.tag
          ? entry.isVoidTag
          : isHtmlVoidElementTag(Tag);

        return (
          <FastIntrinsicElement
            attributes={props.attributes}
            editor={modelEditor}
            element={props.element}
            hasInjected={hasInjected}
            isVoidTag={isVoidTag}
            plugin={entry.plugin}
            renderBelowNodes={hasBelowNodeWrappers}
            slots={props.slots}
            tag={Tag}
          >
            {props.children}
          </FastIntrinsicElement>
        );
      }

      if (entry.fastKind === 'path') {
        return (
          <FastElementWithPath
            attributes={props.attributes}
            editor={modelEditor}
            element={props.element}
            hasInjected={hasInjected}
            plugin={entry.plugin}
            slots={props.slots}
          >
            {props.children}
          </FastElementWithPath>
        );
      }

      return (
        <PluginElementContent
          {...(props as any)}
          editor={modelEditor}
          hasInjected={hasInjected}
          plugin={entry.plugin}
          pluginContext={entry.pluginContext}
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
    const hardAffinityLeafKeys: string[] = [];

    for (const name of plateRuntime.pluginCache.node.leafRenderers) {
      const plugin = getCompiledPlatePlugin(modelEditor, name);
      const leafKey = plugin
        ? getCompiledPlateModelBinding(modelEditor, plugin)?.propertyKey
        : undefined;

      if (leafKey && plugin?.rules.selection?.affinity === 'hard') {
        hardAffinityLeafKeys.push(leafKey);
      }
    }

    const { canAttempt, resolveElement } = createPlateElementDomSpecResolver({
      hasAfterNodeChildren,
      hasBelowNodeWrappers,
      hasInjected,
      hasNodeWrappers,
      modelEditor,
      resolveElementEntry,
    });
    const hasRedrawListeners = hasInjected || hardAffinityLeafKeys.length > 0;

    return setElementFactoryRendererCapability(renderDirect, {
      canAttempt,
      getNodeRenderedAttributes: renderedAttributeStore
        ? (nodeKey) => renderedAttributeStore.getNodeSnapshot(nodeKey)
        : undefined,
      resolveElement,
      subscribeBlockRedraws: hasRedrawListeners
        ? (listener) => {
            const unsubRedraws = hasInjected
              ? subscribeAllBlockRedraws(modelEditor, listener)
              : null;
            const unsubHardAffinity =
              hardAffinityLeafKeys.length > 0
                ? subscribeHardAffinityBoundaryChanges(
                    modelEditor,
                    hardAffinityLeafKeys,
                    listener
                  )
                : null;

            return () => {
              unsubRedraws?.();
              unsubHardAffinity?.();
            };
          }
        : undefined,
      subscribeNodeRenderedAttributes: renderedAttributeStore
        ? (listener) => renderedAttributeStore.subscribeAll(listener)
        : undefined,
    });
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
