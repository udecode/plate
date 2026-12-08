import React from 'react';

import type { DOMElementSpec, DOMLeafSpec } from '../../facade';
import {
  attachPluginClassToLeafTags,
  domSpecAttrsToReactProps,
} from '../../internal/plugin/domSpec.internal';
import {
  finalizeNodeAttributes,
  mergeNodeAttributes,
} from '../../internal/plugin/mergeNodeAttributes.internal';

/**
 * Merge a declarative `DOMElementSpec` into React host attributes and wrap
 * `children` in any declared `spec.wrappers` (outermost to innermost).
 */
export const applyDOMElementSpecToReact = ({
  attributes,
  children,
  fallbackTag,
  spec,
}: Readonly<{
  attributes: Record<string, unknown>;
  children: React.ReactNode;
  fallbackTag: keyof HTMLElementTagNameMap;
  spec: DOMElementSpec;
}>): Readonly<{
  attributes: Record<string, unknown>;
  children: React.ReactNode;
  tag: keyof HTMLElementTagNameMap;
}> => {
  const merged = finalizeNodeAttributes(
    mergeNodeAttributes(attributes, {
      ...domSpecAttrsToReactProps(spec.attrs),
      className: spec.className,
      style: spec.style,
    })
  );

  let wrappedChildren = children;

  if (spec.wrappers && spec.wrappers.length > 0) {
    for (let i = spec.wrappers.length - 1; i >= 0; i -= 1) {
      const wrapper = spec.wrappers[i];
      const wrapperProps: Record<string, unknown> = {
        ...domSpecAttrsToReactProps(wrapper.attrs),
      };

      if (wrapper.className) wrapperProps.className = wrapper.className;
      if (wrapper.style) wrapperProps.style = wrapper.style;

      wrappedChildren = React.createElement(
        wrapper.tag,
        wrapperProps,
        wrappedChildren
      );
    }
  }

  return {
    attributes: merged,
    children: wrappedChildren,
    tag: (spec.tag || fallbackTag) as keyof HTMLElementTagNameMap,
  };
};

/**
 * Extract leaf-host props (`attrs`, `className`, `style`) declared on a
 * `DOMLeafSpec` so `pipeRenderLeaf` and `pipeRenderMarkStatic` can merge them
 * onto the outer `<span data-editor-leaf="true">` matching `BlockFlow`.
 */
export const getDOMLeafHostReactProps = (
  spec: DOMLeafSpec
): Record<string, unknown> | undefined => {
  const attrs = domSpecAttrsToReactProps(spec.attrs);
  const hasAttrs = Object.keys(attrs).length > 0;

  if (!hasAttrs && !spec.className && !spec.style) return undefined;

  return finalizeNodeAttributes({
    ...attrs,
    className: spec.className,
    style: spec.style,
  });
};

/**
 * Render a declarative `DOMLeafSpec` inside React fallback or `EditorStatic`
 * leaf rendering, nesting `spec.tags` from outermost to innermost.
 */
export const renderDOMLeafSpecTagsToReact = ({
  attributes,
  children,
  omitLeafHostProps = false,
  pluginClass,
  spec,
}: Readonly<{
  attributes?: Record<string, unknown>;
  children: React.ReactNode;
  omitLeafHostProps?: boolean;
  pluginClass?: string;
  spec: DOMLeafSpec;
}>): React.ReactNode => {
  const tags = attachPluginClassToLeafTags(spec.tags, pluginClass);
  const leafHostProps = omitLeafHostProps
    ? undefined
    : getDOMLeafHostReactProps(spec);
  const leafHostClassName =
    typeof leafHostProps?.className === 'string'
      ? leafHostProps.className
      : undefined;
  const outerProps = finalizeNodeAttributes(
    mergeNodeAttributes(attributes, {
      ...leafHostProps,
      className:
        tags.length === 0
          ? pluginClass && leafHostClassName
            ? `${pluginClass} ${leafHostClassName}`
            : (leafHostClassName ?? pluginClass)
          : leafHostClassName,
    })
  );

  if (tags.length === 0) {
    return Object.keys(outerProps).length > 0
      ? React.createElement('span', outerProps, children)
      : children;
  }

  let wrapped = children;

  for (let i = tags.length - 1; i >= 0; i -= 1) {
    const entry = tags[i];
    const tag = typeof entry === 'string' ? entry : entry.tag;
    const baseProps: Record<string, unknown> =
      typeof entry === 'string'
        ? {}
        : {
            ...domSpecAttrsToReactProps(entry.attrs),
            className: entry.className,
            style: entry.style,
          };
    const finalProps =
      i === 0
        ? finalizeNodeAttributes(mergeNodeAttributes(attributes, baseProps))
        : finalizeNodeAttributes(baseProps);

    wrapped = React.createElement(tag, finalProps, wrapped);
  }

  if (leafHostProps && Object.keys(leafHostProps).length > 0) {
    return React.createElement('span', leafHostProps, wrapped);
  }

  return wrapped;
};
