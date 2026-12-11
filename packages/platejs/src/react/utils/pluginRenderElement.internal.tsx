import React from 'react';

import type { DOMElementSpec, NodeKey, Path } from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import {
  EMPTY_RENDERED_ATTRIBUTES,
  mergePlateRenderedAttributes,
} from '../../internal/mergePlateRenderedAttributes';
import { getPlateRuntime } from '../../internal/plugin/compilePlateModel';
import { getDefaultElementTag } from '../../internal/plugin/defaultElementTag';
import { isValidDOMElementSpec } from '../../internal/plugin/domSpec.internal';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import type { RenderElementProps } from '../../lib';
import { materializePlatePluginContext } from '../../lib/plugin/createPluginContext.internal';
import { applyDOMElementSpecToReact } from '../../static/utils/domSpecReact.internal';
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
import { getRenderNodeProps } from './getRenderNodeProps.internal';

const PLAIN_PLUGIN_CONTEXT_CACHE = new WeakMap<
  object,
  Record<string, unknown>
>();

export const materializePluginContext = (
  pluginContext: Record<string, unknown>
): Record<string, unknown> => {
  const cached = PLAIN_PLUGIN_CONTEXT_CACHE.get(pluginContext);

  if (cached) return cached;

  const plain = materializePlatePluginContext(pluginContext);

  PLAIN_PLUGIN_CONTEXT_CACHE.set(pluginContext, plain);
  PLAIN_PLUGIN_CONTEXT_CACHE.set(plain, plain);

  return plain;
};

type ResolvedWrapNodeChildrenSlot = Readonly<{
  context: Record<string, unknown>;
  plugin: AnyResolvedPlugin;
  renderBelow: NonNullable<AnyResolvedPlugin['slots']['wrapNodeChildren']>;
}>;

type ResolvedWrapNodeSlot = Readonly<{
  context: Record<string, unknown>;
  plugin: AnyResolvedPlugin;
  renderAbove: NonNullable<AnyResolvedPlugin['slots']['wrapNode']>;
}>;

type ResolvedAfterNodeChildrenSlot = Readonly<{
  Component: NonNullable<AnyResolvedPlugin['slots']['afterNodeChildren']>;
  context: Record<string, unknown>;
  name: string;
  plugin: AnyResolvedPlugin;
}>;

export type ResolvedRenderSlots = Readonly<{
  afterNodeChildren: readonly ResolvedAfterNodeChildrenSlot[];
  wrapNode: readonly ResolvedWrapNodeSlot[];
  wrapNodeChildren: readonly ResolvedWrapNodeChildrenSlot[];
}>;

const RESOLVED_RENDER_SLOTS_CACHE = new WeakMap<
  object,
  WeakMap<object, ResolvedRenderSlots>
>();

const createLazySlotContext = (
  editor: Editor,
  name: string
): (() => Record<string, unknown>) => {
  let materialized: Record<string, unknown> | undefined;

  return () => {
    materialized ??= materializePluginContext(
      createPluginContext(editor, name)
    );

    return materialized;
  };
};

export const getResolvedRenderSlots = (editor: Editor): ResolvedRenderSlots => {
  const runtime = getPlateRuntime(editor);
  let byRuntime = RESOLVED_RENDER_SLOTS_CACHE.get(editor);
  const cached = byRuntime?.get(runtime);

  if (cached) return cached;

  const { slots } = runtime.pluginCache;
  const wrapNodeChildren: ResolvedWrapNodeChildrenSlot[] = [];

  for (const name of slots.wrapNodeChildren) {
    const plugin =
      (runtime.plugins[name] as unknown as AnyResolvedPlugin | undefined) ??
      createPluginContext(editor, name).plugin;
    const renderBelow =
      plugin.slots.wrapNodeChildren ??
      failInvariant('Expected value to be defined');
    const getContext = createLazySlotContext(editor, name);

    wrapNodeChildren.push({
      get context() {
        return getContext();
      },
      plugin,
      renderBelow,
    });
  }

  const wrapNode: ResolvedWrapNodeSlot[] = [];

  for (const name of slots.wrapNode) {
    const plugin =
      (runtime.plugins[name] as unknown as AnyResolvedPlugin | undefined) ??
      createPluginContext(editor, name).plugin;
    const renderAbove =
      plugin.slots.wrapNode ?? failInvariant('Expected value to be defined');
    const getContext = createLazySlotContext(editor, name);

    wrapNode.push({
      get context() {
        return getContext();
      },
      plugin,
      renderAbove,
    });
  }

  const afterNodeChildren: ResolvedAfterNodeChildrenSlot[] = [];

  for (const name of slots.afterNodeChildren) {
    const plugin =
      (runtime.plugins[name] as unknown as AnyResolvedPlugin | undefined) ??
      createPluginContext(editor, name).plugin;
    const Component =
      plugin.slots.afterNodeChildren ??
      failInvariant('Expected value to be defined');
    const getContext = createLazySlotContext(editor, name);

    afterNodeChildren.push({
      Component,
      get context() {
        return getContext();
      },
      name,
      plugin,
    });
  }

  const resolved: ResolvedRenderSlots = {
    afterNodeChildren,
    wrapNode,
    wrapNodeChildren,
  };

  if (!byRuntime) {
    byRuntime = new WeakMap();
    RESOLVED_RENDER_SLOTS_CACHE.set(editor, byRuntime);
  }
  byRuntime.set(runtime, resolved);

  return resolved;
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
    pluginContext && editor === initialEditor
      ? pluginContext
      : createPluginContext(editor, plugin.name)
  );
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
  const resolvedSlots = getResolvedRenderSlots(editor);

  if (resolvedSlots.wrapNodeChildren.length > 0) {
    for (const slot of resolvedSlots.wrapNodeChildren) {
      if (isEditOnly(readOnly, slot.plugin, 'slots')) continue;

      const wrap = slot.renderBelow({
        ...nodeProps,
        ...slot.context,
        renderPath: _path,
      });

      if (wrap) {
        children = wrap({ ...nodeProps, children, renderPath: _path });
      }
    }
  }

  const isComponentRenderer =
    Component !== undefined && typeof Component !== 'string';
  const fallbackTag =
    typeof Component === 'string'
      ? Component
      : getDefaultElementTag(nodeProps.attributes);
  const domSpecResult =
    !isRenderEditOnly &&
    !isComponentRenderer &&
    typeof plugin.render.domSpec === 'function'
      ? (plugin.render.domSpec({
          editor,
          element: nodeProps.element,
          isInline: Boolean(
            (nodeProps.attributes as { 'data-editor-inline'?: boolean })[
              'data-editor-inline'
            ]
          ),
          isVoid: Boolean(
            (nodeProps.attributes as { 'data-editor-void'?: boolean })[
              'data-editor-void'
            ]
          ),
        }) as DOMElementSpec | null)
      : null;
  const resolvedSpec =
    domSpecResult && isValidDOMElementSpec(domSpecResult)
      ? applyDOMElementSpecToReact({
          attributes: nodeProps.attributes,
          children,
          fallbackTag,
          spec: domSpecResult,
        })
      : null;
  const effectiveNodeProps = resolvedSpec
    ? {
        ...nodeProps,
        attributes:
          resolvedSpec.attributes as unknown as RenderElementProps['attributes'],
      }
    : nodeProps;
  const effectiveChildren = resolvedSpec?.children ?? children;
  const tag = isComponentRenderer
    ? Component
    : (resolvedSpec?.tag ?? fallbackTag);
  const defaultProps = typeof tag === 'string' ? { as: tag } : {};

  let component: React.ReactNode = (
    <Element {...defaultProps} {...effectiveNodeProps}>
      {effectiveChildren}
      {isRenderEditOnly
        ? renderFallbackContentRoots(
            editor,
            effectiveNodeProps.element,
            effectiveNodeProps.slots
          )
        : null}

      {resolvedSlots.afterNodeChildren.length > 0 ? (
        <AfterNodeChildren {...defaultProps} {...effectiveNodeProps} />
      ) : null}
    </Element>
  );

  if (resolvedSlots.wrapNode.length > 0) {
    for (const slot of resolvedSlots.wrapNode) {
      if (isEditOnly(readOnly, slot.plugin, 'slots')) continue;

      const { renderAbove } = slot;

      if (typeof renderAbove !== 'function') {
        if (
          renderAbove.match &&
          !renderAbove.match({
            editor,
            element: nodeProps.element,
            renderPath: _path,
          })
        ) {
          continue;
        }

        const InnerComponent = renderAbove.component;

        component = (
          <InnerComponent
            {...nodeProps}
            {...(slot.context as any)}
            renderPath={_path}
          >
            {component}
          </InnerComponent>
        );

        continue;
      }

      const wrap = renderAbove({
        ...nodeProps,
        ...slot.context,
        renderPath: _path,
      });

      if (wrap) {
        component = wrap({
          ...nodeProps,
          children: component,
          renderPath: _path,
        });
      }
    }
  }

  const rendered = wrapRenderContext(component);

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
  const resolvedSlots = getResolvedRenderSlots(editor);

  return (
    <>
      {resolvedSlots.afterNodeChildren.map((slot) => {
        if (isEditOnly(readOnly, slot.plugin, 'slots')) return null;

        const { Component } = slot;

        return <Component {...props} {...slot.context} key={slot.name} />;
      })}
    </>
  );
}
