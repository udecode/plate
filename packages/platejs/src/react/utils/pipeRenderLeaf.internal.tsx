import React from 'react';

import {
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
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import {
  isMarkActive,
  mergeNodeAttributes,
} from '../../internal/plugin/mergeNodeAttributes.internal';
import { createTextInjectionMatcher } from '../../internal/plugin/pluginInjectNodeProps';
import { getPluginNodeClass } from '../../internal/plugin/pluginNodeClass.internal';
import type { EditOnlyConfig } from '../../lib';
import type { Editor } from '../editor/Editor';
import { useRedrawWithBlock } from '../internal/block-redraws';
import { usePlateRenderContext } from '../internal/plate-context';
import type { RuntimeEditableProps } from '../internal/plite-components';
import { useEditorReadOnly } from '../plite-react';
import type { AnyResolvedPlugin } from '../plugin';
import { createPluginContext } from '../plugin/createPluginContext.internal';
import { getRenderNodeProps } from './getRenderNodeProps.internal';
import {
  HARD_AFFINITY_SPACE,
  HARD_AFFINITY_SPACER_STYLE,
  isActiveHardAffinityBoundary,
} from './hardAffinityBoundary.internal';
import { probePlateLeafComponent } from './nativeTemplateProbe.internal';
import { type RenderLeaf, pluginRenderLeaf } from './pluginRenderLeaf.internal';

/** @see {@link RenderLeaf} */
export const pipeRenderLeaf = (
  modelEditor: Editor,
  renderLeafProp?: RuntimeEditableProps['renderLeaf']
): RuntimeEditableProps['renderLeaf'] => {
  const complexRenderLeafEntries: Array<{
    className?: string;
    component?: unknown;
    hasEditOnly: boolean;
    hasRenderAttributes: boolean;
    key: string;
    requiresModelTextSync: boolean;
    renderLeaf: RenderLeaf;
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
  const isTextInjectionActive = createTextInjectionMatcher(modelEditor);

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
          component: typeof component === 'function' ? component : undefined,
          hasEditOnly: Boolean(plugin.editOnly),
          hasRenderAttributes: Boolean(plugin.render.attributes),
          key: leafKey,
          requiresModelTextSync: Boolean(
            (component && typeof component !== 'string') ||
            plugin.render.attributes
          ),
          renderLeaf: pluginRenderLeaf(modelEditor, plugin as any, {
            assumeActive: true,
          }),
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
      for (const { key, renderLeaf: RenderLeaf } of complexRenderLeafEntries) {
        if (!isMarkActive(leaf, key)) continue;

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
          ? leafAttributes({
              ...createPluginContext(editor, plugin),
              ...props,
              attributes,
              children,
            } as any)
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
    !isTextInjectionActive(marks) &&
    !complexRenderLeafEntries.some(
      ({ key, requiresModelTextSync }) =>
        requiresModelTextSync && isMarkActive(marks, key)
    ) &&
    !leafAttributeEntries.some(({ key }) => isMarkActive(marks, key));

  const resolveNativeLeaf = (marks: Record<string, unknown>) => {
    if (!canUsePlainOuterLeaf) return null;
    const tags: string[] = [];
    const tagClassNames: Array<string | undefined> = [];

    for (const entry of renderLeafEntries) {
      if (!isMarkActive(marks, entry.key)) continue;
      if (entry.editOnly || entry.selectionAffinity === 'hard') return null;
      tags.push(entry.tag);
      tagClassNames.push(entry.className || undefined);
    }

    for (const entry of complexRenderLeafEntries) {
      if (!isMarkActive(marks, entry.key)) continue;
      if (entry.hasEditOnly || entry.hasRenderAttributes || !entry.component) {
        return null;
      }
      const probed = probePlateLeafComponent(
        entry.component,
        marks,
        entry.className
      );

      if (!probed) return null;
      tags.push(probed.tag);
      tagClassNames.push(probed.className);
    }

    return { tagClassNames, tags };
  };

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
      canAttempt: () => canUsePlainOuterLeaf,
      resolveLeaf: resolveNativeLeaf,
    }
  );
};
