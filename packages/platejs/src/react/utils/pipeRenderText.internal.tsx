import * as React from 'react';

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
import type { AnyBasePlugin, RenderTextProps } from '../../lib';
import { withPluginContext } from '../../lib/plugin/createPluginContext.internal';
import type { Editor } from '../editor/Editor';
import { useRedrawWithBlock } from '../internal/block-redraws';
import { usePlateRenderContext } from '../internal/plate-context';
import type { RuntimeEditableProps } from '../internal/plite-components';
import { useEditorReadOnly } from '../plite-react';
import { getRenderNodeProps } from './getRenderNodeProps.internal';
import { type RenderText, pluginRenderText } from './pluginRenderText.internal';

type SimpleRenderText = {
  className?: string;
  plugin: AnyBasePlugin;
  tag: keyof HTMLElementTagNameMap;
  textKey: string;
};

type RenderTextEntry = {
  requiresModelTextSync: boolean;
  renderText: RenderText;
  textKey: string;
};

type TextAttributesEntry = {
  plugin: AnyBasePlugin;
  textKey: string;
};

/** @see {@link RenderText} */
export const pipeRenderText = (
  modelEditor: Editor,
  renderTextProp?: RuntimeEditableProps['renderText']
): RuntimeEditableProps['renderText'] => {
  const renderTexts: RenderTextEntry[] = [];
  const renderTextByKey = new Map<string, true>();
  const simpleRenderTexts: SimpleRenderText[] = [];
  const simpleRenderTextByKey = new Map<string, true>();
  const textAttributeEntries: TextAttributesEntry[] = [];
  const plateRuntime = getPlateRuntime(modelEditor);
  const hasInjectNodeProps =
    plateRuntime.pluginCache.inject.nodeProps.text.length > 0;
  const textInjectionMatcher = createTextInjectionMatcher(modelEditor);

  plateRuntime.pluginCache.node.textRenderers.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(modelEditor, name) ??
      failInvariant('Expected value to be defined');
    const binding = getCompiledPlateModelBinding(modelEditor, plugin);
    const textKey =
      binding?.propertyKey ?? failInvariant('Expected value to be defined');
    const { component } = plugin;
    const canUsePlainText =
      (component === undefined || typeof component === 'string') &&
      !plugin.render.attributes;

    if (canUsePlainText) {
      const entry = {
        className: getPluginNodeClass(plugin.name) || undefined,
        plugin,
        tag: typeof component === 'string' ? component : 'span',
        textKey,
      };

      simpleRenderTexts.push(entry);
      simpleRenderTextByKey.set(entry.textKey, true);
    } else {
      const entry = {
        requiresModelTextSync: Boolean(
          (component && typeof component !== 'string') ||
          plugin.render.attributes
        ),
        renderText: pluginRenderText(modelEditor, plugin),
        textKey,
      };

      renderTexts.push(entry);
      renderTextByKey.set(entry.textKey, true);
    }
  });

  plateRuntime.pluginCache.node.textAttributeMarks.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(modelEditor, name) ??
      failInvariant('Expected value to be defined');
    const textKey = getCompiledPlateModelBinding(
      modelEditor,
      plugin
    )?.propertyKey;

    if (textKey) {
      textAttributeEntries.push({ plugin, textKey });
    }
  });

  if (
    !hasInjectNodeProps &&
    simpleRenderTexts.length === 0 &&
    renderTexts.length === 0 &&
    textAttributeEntries.length === 0
  ) {
    if (renderTextProp) {
      return renderTextProp;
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
      )
    );
  }

  const canUsePlainOuterText =
    !hasInjectNodeProps && !renderTextProp && textAttributeEntries.length === 0;

  const Renderer = ({
    nodeProps,
  }: {
    nodeProps: Parameters<NonNullable<RuntimeEditableProps['renderText']>>[0];
  }) => {
    const { attributes: _attributes, ...props } = nodeProps;
    const { editor, wrap } = usePlateRenderContext(modelEditor);
    useRedrawWithBlock();
    const readOnly = useEditorReadOnly();
    let { children } = props;
    const text = props.text as Record<string, unknown>;
    let hasActiveSimpleRenderText = false;
    let hasActiveRenderText = false;

    for (const textKey in text) {
      if (!Object.hasOwn(text, textKey)) continue;

      if (
        !hasActiveSimpleRenderText &&
        simpleRenderTextByKey.has(textKey) &&
        isMarkActive(text, textKey)
      ) {
        hasActiveSimpleRenderText = true;
      }

      if (
        !hasActiveRenderText &&
        renderTextByKey.has(textKey) &&
        isMarkActive(text, textKey)
      ) {
        hasActiveRenderText = true;
      }

      if (hasActiveSimpleRenderText && hasActiveRenderText) break;
    }

    if (hasActiveSimpleRenderText) {
      for (const {
        className,
        plugin,
        tag: Tag,
        textKey,
      } of simpleRenderTexts) {
        if (!isMarkActive(text, textKey)) continue;
        if (isEditOnly(readOnly, plugin, 'render')) continue;

        children = <Tag className={className}>{children}</Tag>;
      }
    }

    if (hasActiveRenderText) {
      for (const { renderText: RenderText, textKey } of renderTexts) {
        if (!isMarkActive(text, textKey)) continue;

        children = <RenderText {...(props as any)}>{children}</RenderText>;
      }
    }

    const withTextAttributes = <P extends RenderTextProps>(textProps: P): P => {
      let { attributes } = textProps;

      textAttributeEntries.forEach(({ plugin, textKey }) => {
        if (
          !isMarkActive(text, textKey) ||
          isEditOnly(readOnly, plugin, 'render')
        ) {
          return;
        }

        const textAttributes = plugin.render.mark?.textAttributes;
        const pluginTextProps =
          typeof textAttributes === 'function'
            ? textAttributes(
                withPluginContext(editor, plugin, {
                  ...props,
                  attributes,
                  children,
                }) as any
              )
            : textAttributes;

        if (pluginTextProps) {
          attributes = mergeNodeAttributes(
            attributes as unknown as Record<string, unknown>,
            pluginTextProps as Record<string, unknown>
          ) as unknown as typeof attributes;
        }
      });

      return { ...textProps, attributes, children };
    };
    const renderProps = withTextAttributes(nodeProps);

    if (canUsePlainOuterText) {
      return wrap(<span {...renderProps.attributes}>{children}</span>);
    }

    if (renderTextProp) {
      return wrap(renderTextProp(renderProps));
    }

    const ctxProps = getRenderNodeProps({
      editor,
      props: renderProps as any,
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
    !renderTextProp &&
    !textInjectionMatcher.match(marks) &&
    !renderTexts.some(
      ({ requiresModelTextSync, textKey }) =>
        requiresModelTextSync && isMarkActive(marks, textKey)
    ) &&
    !textAttributeEntries.some(({ textKey }) => isMarkActive(marks, textKey));

  return setElementFactoryRendererCapability(
    setRetainedTextFlowRendererCapability(
      setDOMTextSyncRendererCapability(
        (props) => <Renderer nodeProps={props} />,
        resolveDOMTextSync
      ),
      ({ marks }) =>
        Object.keys(marks).length === 0 && resolveDOMTextSync({ marks })
    )
  );
};
