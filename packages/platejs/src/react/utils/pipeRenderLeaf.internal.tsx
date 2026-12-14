import React from 'react';

import {
  type DOMLeafSpec,
  setDOMTextSyncRendererCapability,
  setElementFactoryRendererCapability,
  setRetainedTextFlowRendererCapability,
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import {
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import {
  isValidDOMLeafSpec,
  sanitizeDOMLeafSpec,
} from '../../internal/plugin/domSpec.internal';
import { getPluginRenderAttributes } from '../../internal/plugin/getPluginRenderAttributes';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import {
  isMarkActive,
  mergeNodeAttributes,
} from '../../internal/plugin/mergeNodeAttributes.internal';
import { createTextInjectionMatcher } from '../../internal/plugin/pluginInjectNodeProps';
import { getPluginNodeClass } from '../../internal/plugin/pluginNodeClass.internal';
import type { EditOnlyConfig } from '../../lib';
import { withPluginContext } from '../../lib/plugin/createPluginContext.internal';
import {
  getDOMLeafHostReactProps,
  renderDOMLeafSpecTagsToReact,
} from '../../static/utils/domSpecReact.internal';
import type { Editor } from '../editor/Editor';
import { useRedrawWithBlock } from '../internal/block-redraws';
import { usePlateRenderContext } from '../internal/plate-context';
import type { RuntimeEditableProps } from '../internal/plite-components';
import { useEditorReadOnly } from '../plite-react';
import type { AnyResolvedPlugin } from '../plugin';
import { getRenderNodeProps } from './getRenderNodeProps.internal';
import {
  HARD_AFFINITY_SPACE,
  HARD_AFFINITY_SPACER_STYLE,
  isActiveHardAffinityBoundary,
} from './hardAffinityBoundary.internal';
import { type RenderLeaf, pluginRenderLeaf } from './pluginRenderLeaf.internal';
import {
  createPlateLeafDomSpecResolver,
  type LeafSpecEntry,
} from './resolveDomSpec.internal';

/** @see {@link RenderLeaf} */
export const pipeRenderLeaf = (
  modelEditor: Editor,
  renderLeafProp?: RuntimeEditableProps['renderLeaf']
): RuntimeEditableProps['renderLeaf'] => {
  const complexRenderLeafEntries: Array<{
    className?: string;
    component?: unknown;
    editOnly?: boolean | EditOnlyConfig;
    hasRenderAttributes: boolean;
    key: string;
    plugin: AnyResolvedPlugin;
    renderDomSpec?: AnyResolvedPlugin['render']['domSpec'];
    requiresModelTextSync: boolean;
    renderLeaf: RenderLeaf;
    selectionAffinity?: string;
    tag?: string;
  }> = [];
  const renderLeafEntries: Array<{
    className?: string;
    editOnly?: boolean | EditOnlyConfig;
    key: string;
    selectionAffinity?: string;
    tag: keyof HTMLElementTagNameMap;
  }> = [];
  const renderLeafEntryByKey = new Map<string, true>();
  const leafAttributeEntries: Array<{
    key: string;
    plugin: AnyResolvedPlugin;
  }> = [];
  const plateRuntime = getPlateRuntime(modelEditor);
  const hasInjectNodeProps =
    plateRuntime.pluginCache.inject.nodeProps.text.length > 0;
  const textInjectionMatcher = createTextInjectionMatcher(modelEditor);

  const renderLeafPluginNames = new Set(
    plateRuntime.pluginCache.node.leafRenderers
  );

  renderLeafPluginNames.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(modelEditor, name) ??
      failInvariant('Expected value to be defined');

    if (plugin) {
      const leafKey =
        getCompiledPlateModelBinding(modelEditor, plugin)?.propertyKey ??
        undefined;

      if (!leafKey) return;
      const { component: pluginComponent } = plugin;
      const { mark } = plugin.render;
      const component =
        mark?.leafComponent ??
        (mark?.placement === 'text' ? undefined : pluginComponent);
      const canUseSimpleLeaf =
        Boolean(leafKey) &&
        plateRuntime.pluginCache.inject.nodeProps.text.length === 0 &&
        (component === undefined || typeof component === 'string') &&
        !plugin.render.attributes &&
        !plugin.render.domSpec &&
        (!plugin.rules.selection?.affinity ||
          plugin.rules.selection?.affinity === 'hard');

      if (canUseSimpleLeaf && leafKey) {
        const entry = {
          className: getPluginNodeClass(plugin.name),
          editOnly: plugin.editOnly,
          key: leafKey,
          selectionAffinity: plugin.rules.selection?.affinity,
          tag: typeof component === 'string' ? component : 'span',
        };

        renderLeafEntries.push(entry);
        renderLeafEntryByKey.set(leafKey, true);
      } else {
        const entry = {
          className: getPluginNodeClass(plugin.name) || undefined,
          component:
            component !== undefined && typeof component !== 'string'
              ? component
              : undefined,
          editOnly: plugin.editOnly,
          hasRenderAttributes: Boolean(plugin.render.attributes),
          key: leafKey,
          plugin: plugin as unknown as AnyResolvedPlugin,
          renderDomSpec: plugin.render.domSpec,
          requiresModelTextSync: Boolean(
            (component && typeof component !== 'string') ||
            plugin.render.attributes
          ),
          renderLeaf: pluginRenderLeaf(modelEditor, plugin as any, {
            assumeActive: true,
            omitLeafHostProps: true,
          }),
          selectionAffinity: plugin.rules.selection?.affinity,
          tag: typeof component === 'string' ? component : 'span',
        };

        complexRenderLeafEntries.push(entry);
      }
    }
  });

  plateRuntime.pluginCache.node.leafAttributeMarks.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(modelEditor, name) ??
      failInvariant('Expected value to be defined');
    const key = plugin
      ? getCompiledPlateModelBinding(modelEditor, plugin)?.propertyKey
      : undefined;

    if (plugin && key) {
      leafAttributeEntries.push({ key, plugin: plugin as any });
    }
  });

  if (
    !hasInjectNodeProps &&
    renderLeafEntries.length === 0 &&
    complexRenderLeafEntries.length === 0 &&
    leafAttributeEntries.length === 0
  ) {
    if (renderLeafProp) {
      return renderLeafProp;
    }

    return setElementFactoryRendererCapability(
      setRetainedTextFlowRendererCapability(
        setDOMTextSyncRendererCapability(
          ({ attributes, ...props }) => (
            <span {...attributes}>{props.children}</span>
          ),
          () => true
        ),
        () => true
      ),
      {
        resolveLeaf: () => ({ tags: [] }),
      }
    );
  }

  const canUsePlainOuterLeaf =
    !hasInjectNodeProps && !renderLeafProp && leafAttributeEntries.length === 0;

  const Renderer = ({
    nodeProps,
  }: {
    nodeProps: Parameters<NonNullable<RuntimeEditableProps['renderLeaf']>>[0];
  }) => {
    const { attributes: initialAttributes, ...props } = nodeProps;
    const { editor, wrap } = usePlateRenderContext(modelEditor);
    useRedrawWithBlock();
    const readOnly = useEditorReadOnly();
    let attributes = initialAttributes;
    let { children } = props;
    const leaf = props.leaf as Record<string, unknown>;
    let hasActiveSimpleRenderLeaf = false;

    for (const key in leaf) {
      if (!Object.hasOwn(leaf, key)) continue;

      if (renderLeafEntryByKey.has(key) && isMarkActive(leaf, key)) {
        hasActiveSimpleRenderLeaf = true;
        break;
      }
    }

    const hasActiveComplexRenderLeaf = complexRenderLeafEntries.some(
      ({ key }) => isMarkActive(leaf, key)
    );

    if (hasActiveSimpleRenderLeaf) {
      for (const {
        className,
        editOnly,
        key,
        selectionAffinity,
        tag: Tag,
      } of renderLeafEntries) {
        if (!isMarkActive(leaf, key)) continue;

        if (editOnly && isEditOnly(readOnly, { editOnly }, 'render')) {
          continue;
        }

        if (selectionAffinity === 'hard') {
          const showBoundarySpacers = isActiveHardAffinityBoundary(
            editor,
            props.path
          );

          if (!showBoundarySpacers) {
            children = <Tag className={className}>{children}</Tag>;

            continue;
          }

          children = (
            <>
              <span contentEditable={false} style={HARD_AFFINITY_SPACER_STYLE}>
                {HARD_AFFINITY_SPACE}
              </span>
              <Tag className={className}>
                {children}
                <span
                  contentEditable={false}
                  style={HARD_AFFINITY_SPACER_STYLE}
                >
                  {HARD_AFFINITY_SPACE}
                </span>
              </Tag>
            </>
          );

          continue;
        }

        children = <Tag className={className}>{children}</Tag>;
      }
    }

    if (hasActiveComplexRenderLeaf) {
      for (const entry of complexRenderLeafEntries) {
        if (!isMarkActive(leaf, entry.key)) continue;

        if (!entry.component && typeof entry.renderDomSpec === 'function') {
          if (
            entry.editOnly &&
            isEditOnly(readOnly, { editOnly: entry.editOnly }, 'render')
          ) {
            continue;
          }

          const rawSpec = entry.renderDomSpec({ leaf }) as DOMLeafSpec | null;
          const cleanSpec =
            rawSpec && isValidDOMLeafSpec(rawSpec)
              ? sanitizeDOMLeafSpec(rawSpec)
              : null;

          if (cleanSpec) {
            const leafHostProps = getDOMLeafHostReactProps(cleanSpec);
            const outerHostProps =
              cleanSpec.tags.length === 0 && entry.className
                ? mergeNodeAttributes(
                    { className: entry.className },
                    leafHostProps
                  )
                : leafHostProps;

            if (outerHostProps) {
              attributes = mergeNodeAttributes(
                attributes as unknown as Record<string, unknown>,
                outerHostProps
              ) as unknown as typeof attributes;
            }

            const pluginRenderAttrs = entry.hasRenderAttributes
              ? getPluginRenderAttributes({
                  plugin: entry.plugin,
                  props: withPluginContext(editor, entry.plugin, {
                    ...props,
                    attributes: {},
                    children,
                  }) as any,
                }).attributes
              : undefined;
            const showBoundarySpacers =
              entry.selectionAffinity === 'hard' &&
              isActiveHardAffinityBoundary(editor, props.path);
            const innerChildren = showBoundarySpacers ? (
              <>
                {children}
                <span
                  contentEditable={false}
                  style={HARD_AFFINITY_SPACER_STYLE}
                >
                  {HARD_AFFINITY_SPACE}
                </span>
              </>
            ) : (
              children
            );
            const rendered = renderDOMLeafSpecTagsToReact({
              attributes: pluginRenderAttrs,
              children: innerChildren,
              omitLeafHostProps: true,
              pluginClass:
                cleanSpec.tags.length > 0 ? entry.className : undefined,
              spec: cleanSpec,
            });

            children = showBoundarySpacers ? (
              <>
                <span
                  contentEditable={false}
                  style={HARD_AFFINITY_SPACER_STYLE}
                >
                  {HARD_AFFINITY_SPACE}
                </span>
                {rendered}
              </>
            ) : (
              rendered
            );

            continue;
          }
        }

        const RenderLeaf = entry.renderLeaf;

        children = <RenderLeaf {...(props as any)}>{children}</RenderLeaf>;
      }
    }

    leafAttributeEntries.forEach(({ key, plugin }) => {
      if (!isMarkActive(leaf, key) || isEditOnly(readOnly, plugin, 'render')) {
        return;
      }

      const leafAttributes = plugin.render.mark?.leafAttributes;
      const pluginLeafProps =
        typeof leafAttributes === 'function'
          ? leafAttributes(
              withPluginContext(editor, plugin, {
                ...props,
                attributes,
                children,
              }) as any
            )
          : leafAttributes;

      if (pluginLeafProps) {
        attributes = mergeNodeAttributes(
          attributes as unknown as Record<string, unknown>,
          pluginLeafProps as Record<string, unknown>
        ) as unknown as typeof attributes;
      }
    });

    if (canUsePlainOuterLeaf) {
      return wrap(<span {...attributes}>{children}</span>);
    }

    if (renderLeafProp) {
      return wrap(renderLeafProp({ attributes, ...props, children }));
    }

    const ctxProps = getRenderNodeProps({
      editor,
      props: { attributes, ...props, children } as any,
      readOnly,
    });
    const mergedAttributes = mergeNodeAttributes(
      ctxProps.attributes as unknown as Record<string, unknown>,
      {
        className: ctxProps.className,
        style: ctxProps.style as Record<string, unknown> | undefined,
      }
    ) as unknown as React.HTMLAttributes<HTMLSpanElement> &
      React.RefAttributes<HTMLSpanElement>;

    return wrap(<span {...mergedAttributes}>{children}</span>);
  };
  const resolveDOMTextSync: Parameters<
    typeof setDOMTextSyncRendererCapability
  >[1] = ({ marks }) =>
    !renderLeafProp &&
    !textInjectionMatcher.match(marks) &&
    !complexRenderLeafEntries.some(
      ({ key, requiresModelTextSync }) =>
        requiresModelTextSync && isMarkActive(marks, key)
    ) &&
    !leafAttributeEntries.some(({ key }) => isMarkActive(marks, key));

  const leafSpecEntries: LeafSpecEntry[] = [
    ...renderLeafEntries.map((entry) => ({
      className: entry.className || undefined,
      editOnly: entry.editOnly,
      hasRenderAttributes: false,
      key: entry.key,
      selectionAffinity: entry.selectionAffinity,
      tag: entry.tag,
    })),
    ...complexRenderLeafEntries.map((entry) => ({
      className: entry.className,
      component: entry.component,
      editOnly: entry.editOnly,
      hasRenderAttributes: entry.hasRenderAttributes,
      key: entry.key,
      renderDomSpec: entry.renderDomSpec,
      selectionAffinity: entry.selectionAffinity,
      tag: entry.tag,
    })),
  ];
  const { canAttempt: canAttemptLeaf, resolveLeaf: resolveNativeLeaf } =
    createPlateLeafDomSpecResolver({
      hasRenderLeafProp: Boolean(renderLeafProp),
      leafAttributeKeys: leafAttributeEntries.map(({ key }) => key),
      leafEntries: leafSpecEntries,
      modelEditor,
      textInjectionMatcher,
    });

  return setElementFactoryRendererCapability(
    setRetainedTextFlowRendererCapability(
      setDOMTextSyncRendererCapability(
        (props) => <Renderer nodeProps={props} />,
        resolveDOMTextSync
      ),
      ({ marks }) =>
        Object.keys(marks).length === 0 && resolveDOMTextSync({ marks })
    ),
    {
      canAttempt: canAttemptLeaf,
      resolveLeaf: resolveNativeLeaf,
    }
  );
};
