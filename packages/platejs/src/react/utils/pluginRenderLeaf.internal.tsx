import React from 'react';

import type { DOMLeafSpec } from '../../facade';
import {
  getCompiledPlateModelBinding,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import {
  isValidDOMLeafSpec,
  sanitizeDOMLeafSpec,
} from '../../internal/plugin/domSpec.internal';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import {
  isMarkActive,
  mergeNodeAttributes,
} from '../../internal/plugin/mergeNodeAttributes.internal';
import { getPluginNodeClass } from '../../internal/plugin/pluginNodeClass.internal';
import type { RenderLeafProps } from '../../lib';
import { renderDOMLeafSpecTagsToReact } from '../../static/utils/domSpecReact.internal';
import { type EditorNodeProps, EditorLeaf } from '../components/plate-nodes';
import type { Editor } from '../editor/Editor';
import { useOptionalEditorContext } from '../internal/plite-components';
import { useEditorReadOnly } from '../plite-react';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';
import { getRenderNodeProps } from './getRenderNodeProps.internal';
import {
  HARD_AFFINITY_SPACE,
  HARD_AFFINITY_SPACER_STYLE,
  isActiveHardAffinityBoundary,
} from './hardAffinityBoundary.internal';

type LeafRenderProps = EditorNodeProps & RenderLeafProps;

export type RenderLeaf = (props: LeafRenderProps) => React.ReactElement<any>;

const getSimpleLeafAttributes = (
  props: LeafRenderProps,
  className?: string
) => {
  const attributes = (props.attributes ?? {}) as Record<string, unknown>;

  if (!className) return attributes;

  return mergeNodeAttributes({ className }, attributes);
};

/**
 * Get an `Editable.renderLeaf` handler for one plugin-owned property key.
 */
export const pluginRenderLeaf = (
  modelEditor: Editor,
  plugin: AnyResolvedPlugin,
  options: { assumeActive?: boolean; omitLeafHostProps?: boolean } = {}
): RenderLeaf =>
  function RenderLeaf(props) {
    const editor = useOptionalEditorContext() ?? modelEditor;
    const readOnly = useEditorReadOnly();
    const { component: pluginComponent } = plugin;
    const { mark } = plugin.render;
    const component =
      mark?.leafComponent ??
      (mark?.placement === 'text' ? undefined : pluginComponent);
    const Component =
      component && typeof component !== 'string' ? component : undefined;
    const intrinsic = typeof component === 'string' ? component : undefined;
    const { children, leaf } = props;
    const leafKey = getCompiledPlateModelBinding(editor, plugin)?.propertyKey;

    if (isEditOnly(readOnly, plugin, 'render')) return children;
    if (!leafKey && !options.assumeActive) return children;

    if (options.assumeActive || (leafKey && isMarkActive(leaf, leafKey))) {
      const canUseSimpleLeaf =
        !Component &&
        !plugin.render.domSpec &&
        getPlateRuntime(editor).pluginCache.inject.nodeProps.text.length ===
          0 &&
        !plugin.render.attributes;

      if (canUseSimpleLeaf && !plugin.rules.selection?.affinity) {
        const Tag = intrinsic ?? 'span';
        const attributes = getSimpleLeafAttributes(
          props,
          getPluginNodeClass(plugin.name) || undefined
        );

        return <Tag {...attributes}>{children}</Tag>;
      }

      if (canUseSimpleLeaf && plugin.rules.selection?.affinity === 'hard') {
        const Tag = intrinsic ?? 'span';
        const attributes = getSimpleLeafAttributes(
          props,
          getPluginNodeClass(plugin.name) || undefined
        );
        const showBoundarySpacers = isActiveHardAffinityBoundary(
          editor,
          props.path
        );

        if (!showBoundarySpacers) {
          return <Tag {...attributes}>{children}</Tag>;
        }

        return (
          <>
            <span contentEditable={false} style={HARD_AFFINITY_SPACER_STYLE}>
              {HARD_AFFINITY_SPACE}
            </span>
            <Tag {...attributes}>
              {children}
              <span contentEditable={false} style={HARD_AFFINITY_SPACER_STYLE}>
                {HARD_AFFINITY_SPACE}
              </span>
            </Tag>
          </>
        );
      }

      if (!Component && typeof plugin.render.domSpec === 'function') {
        const rawSpec = plugin.render.domSpec({ leaf }) as DOMLeafSpec | null;
        const cleanSpec =
          rawSpec && isValidDOMLeafSpec(rawSpec)
            ? sanitizeDOMLeafSpec(rawSpec)
            : null;

        if (cleanSpec) {
          const ctxProps = getRenderNodeProps({
            editor,
            plugin,
            props: props as any,
            readOnly,
          });
          const showBoundarySpacers =
            plugin.rules.selection?.affinity === 'hard' &&
            isActiveHardAffinityBoundary(editor, props.path);
          const rendered = renderDOMLeafSpecTagsToReact({
            attributes: ctxProps.attributes,
            children: showBoundarySpacers ? (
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
            ),
            omitLeafHostProps: options.omitLeafHostProps,
            spec: cleanSpec,
          });

          if (showBoundarySpacers) {
            return (
              <>
                <span
                  contentEditable={false}
                  style={HARD_AFFINITY_SPACER_STYLE}
                >
                  {HARD_AFFINITY_SPACE}
                </span>
                {rendered}
              </>
            );
          }

          return <>{rendered}</>;
        }
      }

      const Leaf = Component ?? EditorLeaf;

      const ctxProps = getRenderNodeProps({
        editor,
        plugin,
        props: props as any,
        readOnly,
      });

      const defaultProps = intrinsic ? { as: intrinsic } : {};

      return (
        <Leaf {...defaultProps} {...ctxProps}>
          {children}
        </Leaf>
      );
    }

    return children;
  };
