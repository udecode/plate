import React, { type ReactNode } from 'react';

import type {
  Descendant,
  Editor,
  Element as ElementNode,
  Path,
  Text as TextNode,
} from '../..';
import type {
  DOMElementSpec,
  DOMLeafSpec,
  DOMSpecAttributeValue,
} from '../../core/dom-spec';
import { getEditorSchema } from '../../core/editor-runtime';
import {
  isInline as editorIsInline,
  isVoid as editorIsVoid,
} from '../../interfaces/editor';
import {
  canSkipRendererForRetainedTextFlow,
  getNativeRendererTemplateResolver,
  hasDOMTextSyncRendererCapability,
  isElementFactoryRenderer,
  setDOMTextSyncRendererCapability,
  setElementFactoryRendererCapability,
  setRetainedTextFlowRendererCapability,
} from '../../internal/dom-text-sync';
import type { useEditorContext } from '../hooks/use-editor-context';
import type { RenderLeafProps } from './editable-text';
import { EditorLeaf } from './plite-leaf';

/** Declarative native DOM spec callbacks for `<EditorContent domSpec={...} />`. */
export type EditorDOMSpec<TElement extends ElementNode = ElementNode> =
  Readonly<{
    /** Return a declarative DOM element spec to render natively, or `null` to fall back to `renderElement`. */
    element?: (
      element: TElement,
      context: Readonly<{ editor: Editor; isInline: boolean; isVoid: boolean }>
    ) => DOMElementSpec | null;
    /** Return a declarative DOM leaf spec to render natively, or `null` to fall back to `renderLeaf`. */
    leaf?: (marks: Omit<TextNode, 'text'>) => DOMLeafSpec | null;
  }>;

/** Normalized host DOM spec consumed by `EditableBlockFlow` DOM builders. */
export type NormalizedDOMElementSpec = Readonly<{
  attrs?: Readonly<Record<string, string>>;
  className?: string;
  style?: Readonly<Record<string, string | number | undefined>>;
  tag: string;
  wrapperAttrs?: ReadonlyArray<Readonly<Record<string, string>> | undefined>;
  wrapperClassNames?: ReadonlyArray<string | undefined>;
  wrapperStyles?: ReadonlyArray<
    Readonly<Record<string, string | number | undefined>> | undefined
  >;
  wrapperTags?: readonly string[];
}>;

/** Normalized host leaf spec consumed by `EditableBlockFlow` text builders. */
export type NormalizedDOMLeafSpec = Readonly<{
  attrs?: Readonly<Record<string, string>>;
  className?: string;
  style?: Readonly<Record<string, string | number | undefined>>;
  tagAttrs?: ReadonlyArray<Readonly<Record<string, string>> | undefined>;
  tagClassNames?: ReadonlyArray<string | undefined>;
  tagStyles?: ReadonlyArray<
    Readonly<Record<string, string | number | undefined>> | undefined
  >;
  tags: readonly string[];
}>;

const EMPTY_LEAF_SPEC: NormalizedDOMLeafSpec = Object.freeze({
  tags: [],
});

const HTML_VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RESERVED_SPEC_ATTRS = new Set([
  'children',
  'class',
  'classname',
  'dangerouslysetinnerhtml',
  'data-editor-focused',
  'data-editor-inline',
  'data-editor-leaf',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-path',
  'data-editor-selected',
  'data-editor-selection-mode',
  'data-editor-void',
  'key',
  'ref',
  'style',
]);

const REACT_BOOLEAN_ATTRS = new Set([
  'checked',
  'controls',
  'disabled',
  'hidden',
  'inert',
  'loop',
  'multiple',
  'muted',
  'noValidate',
  'open',
  'playsInline',
  'readOnly',
  'required',
  'reversed',
  'selected',
]);

const NORMALIZED_ELEMENT_SPEC_CACHE = new WeakMap<
  DOMElementSpec,
  NormalizedDOMElementSpec | null
>();
const NORMALIZED_LEAF_SPEC_CACHE = new WeakMap<
  DOMLeafSpec,
  NormalizedDOMLeafSpec | null
>();

const EVENT_PROP_PATTERN = /^on/i;

const isDeeplyFrozenElementSpec = (spec: DOMElementSpec): boolean => {
  if (!Object.isFrozen(spec)) return false;
  if (spec.attrs && !Object.isFrozen(spec.attrs)) return false;
  if (spec.style && !Object.isFrozen(spec.style)) return false;
  if (spec.wrappers) {
    if (!Object.isFrozen(spec.wrappers)) return false;
    for (const wrapper of spec.wrappers) {
      if (!wrapper || !Object.isFrozen(wrapper)) return false;
      if (wrapper.attrs && !Object.isFrozen(wrapper.attrs)) return false;
      if (wrapper.style && !Object.isFrozen(wrapper.style)) return false;
    }
  }

  return true;
};

const isDeeplyFrozenLeafSpec = (spec: DOMLeafSpec): boolean => {
  if (!Object.isFrozen(spec) || !Object.isFrozen(spec.tags)) return false;
  if (spec.attrs && !Object.isFrozen(spec.attrs)) return false;
  if (spec.style && !Object.isFrozen(spec.style)) return false;
  for (const entry of spec.tags) {
    if (typeof entry === 'string') continue;
    if (!entry || !Object.isFrozen(entry)) return false;
    if (entry.attrs && !Object.isFrozen(entry.attrs)) return false;
    if (entry.style && !Object.isFrozen(entry.style)) return false;
  }

  return true;
};

const toHtmlAttrName = (key: string): string => {
  switch (key) {
    case 'colSpan': {
      return 'colspan';
    }
    case 'contentEditable': {
      return 'contenteditable';
    }
    case 'readOnly': {
      return 'readonly';
    }
    case 'rowSpan': {
      return 'rowspan';
    }
    case 'spellCheck': {
      return 'spellcheck';
    }
    case 'tabIndex': {
      return 'tabindex';
    }
    default: {
      return key;
    }
  }
};

const toReactPropName = (attrName: string): string => {
  switch (attrName) {
    case 'colspan': {
      return 'colSpan';
    }
    case 'contenteditable': {
      return 'contentEditable';
    }
    case 'readonly': {
      return 'readOnly';
    }
    case 'rowspan': {
      return 'rowSpan';
    }
    case 'spellcheck': {
      return 'spellCheck';
    }
    case 'tabindex': {
      return 'tabIndex';
    }
    default: {
      return attrName;
    }
  }
};

const normalizeSpecAttrs = (
  attrs: Readonly<Record<string, DOMSpecAttributeValue>> | undefined
): Record<string, string> | undefined => {
  if (!attrs) return undefined;

  let normalized: Record<string, string> | undefined;

  for (const rawKey of Object.keys(attrs)) {
    const lowerKey = rawKey.toLowerCase();

    if (RESERVED_SPEC_ATTRS.has(lowerKey) || EVENT_PROP_PATTERN.test(rawKey)) {
      continue;
    }
    const val = attrs[rawKey];

    if (val === undefined || val === null) continue;
    const attrName = toHtmlAttrName(rawKey);

    if (
      (attrName === 'contenteditable' || attrName === 'spellcheck') &&
      typeof val === 'boolean'
    ) {
      normalized ??= {};
      normalized[attrName] = String(val);
      continue;
    }
    if (val === false) continue;

    normalized ??= {};
    normalized[attrName] = val === true ? '' : String(val);
  }

  return normalized;
};

const normalizeSpecStyle = (
  style: Readonly<Record<string, string | number | undefined>> | undefined
): Readonly<Record<string, string | number | undefined>> | undefined => {
  if (!style) return undefined;
  let hasEntry = false;

  for (const key of Object.keys(style)) {
    if (style[key] !== undefined) {
      hasEntry = true;
      break;
    }
  }
  if (!hasEntry) return undefined;

  return Object.isFrozen(style) ? style : { ...style };
};

const normalizeSpecClassName = (
  className: string | undefined
): string | undefined =>
  className && className.length > 0 ? className : undefined;

export const normalizeDOMElementSpec = (
  spec: DOMElementSpec | null | undefined
): NormalizedDOMElementSpec | null => {
  if (!spec || typeof spec.tag !== 'string' || spec.tag.length === 0) {
    return null;
  }

  const isFrozen = isDeeplyFrozenElementSpec(spec);

  if (isFrozen) {
    const cached = NORMALIZED_ELEMENT_SPEC_CACHE.get(spec);

    if (cached !== undefined) return cached;
  }

  const tag = spec.tag.toLowerCase();

  if (HTML_VOID_TAGS.has(tag)) {
    if (isFrozen) NORMALIZED_ELEMENT_SPEC_CACHE.set(spec, null);

    return null;
  }

  const attrs = normalizeSpecAttrs(spec.attrs);
  const className = normalizeSpecClassName(spec.className);
  const style = normalizeSpecStyle(spec.style);

  if (!spec.wrappers || spec.wrappers.length === 0) {
    const result: NormalizedDOMElementSpec = { attrs, className, style, tag };

    if (isFrozen) NORMALIZED_ELEMENT_SPEC_CACHE.set(spec, result);

    return result;
  }

  const wrapperTags: string[] = [];
  const wrapperClassNames: Array<string | undefined> = [];
  const wrapperAttrs: Array<Readonly<Record<string, string>> | undefined> = [];
  const wrapperStyles: Array<
    Readonly<Record<string, string | number | undefined>> | undefined
  > = [];

  for (const wrapper of spec.wrappers) {
    if (
      !wrapper ||
      typeof wrapper.tag !== 'string' ||
      wrapper.tag.length === 0
    ) {
      if (isFrozen) NORMALIZED_ELEMENT_SPEC_CACHE.set(spec, null);

      return null;
    }
    const wTag = wrapper.tag.toLowerCase();

    if (HTML_VOID_TAGS.has(wTag)) {
      if (isFrozen) NORMALIZED_ELEMENT_SPEC_CACHE.set(spec, null);

      return null;
    }

    wrapperTags.push(wTag);
    wrapperClassNames.push(normalizeSpecClassName(wrapper.className));
    wrapperAttrs.push(normalizeSpecAttrs(wrapper.attrs));
    wrapperStyles.push(normalizeSpecStyle(wrapper.style));
  }

  const result: NormalizedDOMElementSpec = {
    attrs,
    className,
    style,
    tag,
    wrapperAttrs: wrapperAttrs.some(Boolean) ? wrapperAttrs : undefined,
    wrapperClassNames: wrapperClassNames.some(Boolean)
      ? wrapperClassNames
      : undefined,
    wrapperStyles: wrapperStyles.some(Boolean) ? wrapperStyles : undefined,
    wrapperTags,
  };

  if (isFrozen) NORMALIZED_ELEMENT_SPEC_CACHE.set(spec, result);

  return result;
};

const normalizeDOMLeafSpec = (
  spec: DOMLeafSpec | null | undefined
): NormalizedDOMLeafSpec | null => {
  if (!spec || !Array.isArray(spec.tags)) return null;

  const isFrozen = isDeeplyFrozenLeafSpec(spec);

  if (isFrozen) {
    const cached = NORMALIZED_LEAF_SPEC_CACHE.get(spec);

    if (cached !== undefined) return cached;
  }

  const attrs = normalizeSpecAttrs(spec.attrs);
  const className = normalizeSpecClassName(spec.className);
  const style = normalizeSpecStyle(spec.style);

  if (spec.tags.length === 0 && !attrs && !className && !style) {
    if (isFrozen) NORMALIZED_LEAF_SPEC_CACHE.set(spec, EMPTY_LEAF_SPEC);

    return EMPTY_LEAF_SPEC;
  }

  const tags: string[] = [];
  const tagClassNames: Array<string | undefined> = [];
  const tagAttrs: Array<Readonly<Record<string, string>> | undefined> = [];
  const tagStyles: Array<
    Readonly<Record<string, string | number | undefined>> | undefined
  > = [];

  for (const entry of spec.tags) {
    if (typeof entry === 'string') {
      if (entry.length === 0) {
        if (isFrozen) NORMALIZED_LEAF_SPEC_CACHE.set(spec, null);

        return null;
      }
      const t = entry.toLowerCase();

      if (HTML_VOID_TAGS.has(t)) {
        if (isFrozen) NORMALIZED_LEAF_SPEC_CACHE.set(spec, null);

        return null;
      }
      tags.push(t);
      tagClassNames.push(undefined);
      tagAttrs.push(undefined);
      tagStyles.push(undefined);
    } else if (entry && typeof entry.tag === 'string' && entry.tag.length > 0) {
      const t = entry.tag.toLowerCase();

      if (HTML_VOID_TAGS.has(t)) {
        if (isFrozen) NORMALIZED_LEAF_SPEC_CACHE.set(spec, null);

        return null;
      }
      tags.push(t);
      tagClassNames.push(normalizeSpecClassName(entry.className));
      tagAttrs.push(normalizeSpecAttrs(entry.attrs));
      tagStyles.push(normalizeSpecStyle(entry.style));
    } else {
      if (isFrozen) NORMALIZED_LEAF_SPEC_CACHE.set(spec, null);

      return null;
    }
  }

  const result: NormalizedDOMLeafSpec = {
    attrs,
    className,
    style,
    tagAttrs: tagAttrs.some(Boolean) ? tagAttrs : undefined,
    tagClassNames: tagClassNames.some(Boolean) ? tagClassNames : undefined,
    tagStyles: tagStyles.some(Boolean) ? tagStyles : undefined,
    tags,
  };

  if (isFrozen) NORMALIZED_LEAF_SPEC_CACHE.set(spec, result);

  return result;
};

const attrsToReactProps = (
  attrs: Readonly<Record<string, string>> | undefined
): Record<string, unknown> => {
  const result: Record<string, unknown> = {};

  if (!attrs) return result;
  for (const key of Object.keys(attrs)) {
    const reactKey = toReactPropName(key);
    const val = attrs[key];

    if (
      reactKey === 'colSpan' ||
      reactKey === 'rowSpan' ||
      reactKey === 'tabIndex'
    ) {
      const parsed = Number(val);

      result[reactKey] = Number.isFinite(parsed) ? parsed : val;
    } else if (reactKey === 'contentEditable' || reactKey === 'spellCheck') {
      result[reactKey] = val === 'true' ? true : val === 'false' ? false : val;
    } else if (val === '' && REACT_BOOLEAN_ATTRS.has(reactKey)) {
      result[reactKey] = true;
    } else {
      result[reactKey] = val;
    }
  }

  return result;
};

export const renderDOMElementSpecToReact = (
  spec: NormalizedDOMElementSpec,
  attributes: Readonly<Record<string, unknown>>,
  children: ReactNode
): ReactNode => {
  let content: ReactNode = children;

  if (spec.wrapperTags && spec.wrapperTags.length > 0) {
    for (let i = spec.wrapperTags.length - 1; i >= 0; i -= 1) {
      const wProps: Record<string, unknown> = attrsToReactProps(
        spec.wrapperAttrs?.[i]
      );

      if (spec.wrapperClassNames?.[i]) {
        wProps.className = spec.wrapperClassNames[i];
      }
      if (spec.wrapperStyles?.[i]) {
        wProps.style = spec.wrapperStyles[i];
      }
      content = React.createElement(spec.wrapperTags[i], wProps, content);
    }
  }

  const hostProps: Record<string, unknown> = attrsToReactProps(spec.attrs);

  if (spec.className) hostProps.className = spec.className;
  if (spec.style) hostProps.style = spec.style;
  for (const key of Object.keys(attributes)) {
    const val = attributes[key];

    if (val !== undefined) {
      hostProps[key] = val;
    }
  }

  return React.createElement(spec.tag, hostProps, content);
};

const renderDOMLeafSpecToReact = (
  spec: NormalizedDOMLeafSpec,
  attributes: Readonly<Record<string, unknown>>,
  children: ReactNode
): ReactNode => {
  let content: ReactNode = children;

  for (let i = spec.tags.length - 1; i >= 0; i -= 1) {
    const tProps: Record<string, unknown> = attrsToReactProps(
      spec.tagAttrs?.[i]
    );

    if (spec.tagClassNames?.[i]) tProps.className = spec.tagClassNames[i];
    if (spec.tagStyles?.[i]) tProps.style = spec.tagStyles[i];
    content = React.createElement(spec.tags[i], tProps, content);
  }

  const hostProps: Record<string, unknown> = attrsToReactProps(spec.attrs);

  if (spec.className) hostProps.className = spec.className;
  if (spec.style) hostProps.style = spec.style;
  for (const key of Object.keys(attributes)) {
    const val = attributes[key];

    if (val !== undefined) {
      hostProps[key] = val;
    }
  }

  return React.createElement('span', hostProps, content);
};

const DOMSpecLeafFallback = ({
  props,
  render,
}: Readonly<{
  props: RenderLeafProps;
  render: (props: RenderLeafProps) => ReactNode;
}>) => render(props);

export const createDOMSpecRenderLeaf = (
  domSpecLeaf: NonNullable<EditorDOMSpec<any>['leaf']>,
  fallbackRenderLeaf: ((props: RenderLeafProps) => ReactNode) | undefined
): ((props: RenderLeafProps) => ReactNode) => {
  const factory = (props: RenderLeafProps): ReactNode => {
    const rawSpec = domSpecLeaf(props.leaf);

    if (rawSpec !== null) {
      const normalized = normalizeDOMLeafSpec(rawSpec);

      if (normalized) {
        return renderDOMLeafSpecToReact(
          normalized,
          props.attributes,
          props.children
        );
      }
    }

    if (fallbackRenderLeaf) {
      return isElementFactoryRenderer(fallbackRenderLeaf)
        ? fallbackRenderLeaf(props)
        : React.createElement(DOMSpecLeafFallback, {
            props,
            render: fallbackRenderLeaf,
          });
    }

    return React.createElement(
      EditorLeaf as React.FunctionComponent<{
        attributes?: RenderLeafProps['attributes'];
        children?: ReactNode;
      }>,
      { attributes: props.attributes },
      props.children
    );
  };

  setElementFactoryRendererCapability(factory);
  setDOMTextSyncRendererCapability(factory, ({ marks }) => {
    const rawSpec = domSpecLeaf(marks);

    if (rawSpec !== null) {
      return normalizeDOMLeafSpec(rawSpec) !== null;
    }

    return fallbackRenderLeaf
      ? hasDOMTextSyncRendererCapability(fallbackRenderLeaf, { marks })
      : true;
  });
  setRetainedTextFlowRendererCapability(factory, ({ marks }) => {
    const rawSpec = domSpecLeaf(marks);

    if (rawSpec !== null) {
      const normalized = normalizeDOMLeafSpec(rawSpec);

      return Boolean(
        normalized &&
        normalized.tags.length === 0 &&
        !normalized.className &&
        !normalized.style &&
        !normalized.attrs
      );
    }

    return fallbackRenderLeaf
      ? canSkipRendererForRetainedTextFlow(fallbackRenderLeaf, { marks })
      : true;
  });

  return factory;
};

export const canAttemptNativeBlockFlow = ({
  domSpec,
  renderElement,
  renderLeaf,
  renderText,
}: Readonly<{
  domSpec?: EditorDOMSpec<any>;
  placeholder?: unknown;
  renderElement?: unknown;
  renderLeaf?: unknown;
  renderPlaceholder?: unknown;
  renderText?: unknown;
  renderVoid?: unknown;
}>): boolean => {
  if (
    renderText != null &&
    !canSkipRendererForRetainedTextFlow(renderText, { marks: {} })
  ) {
    return false;
  }
  if (renderElement != null && !domSpec?.element) {
    const resolver = getNativeRendererTemplateResolver(renderElement);

    if (!resolver) return false;
    if (resolver.canAttempt && !resolver.canAttempt()) return false;
  }
  if (renderLeaf != null && !domSpec?.leaf) {
    const resolver = getNativeRendererTemplateResolver(renderLeaf);

    if (!resolver) return false;
    if (resolver.canAttempt && !resolver.canAttempt()) return false;
  }

  return true;
};

export const isTextDescendant = (node: Descendant): node is TextNode =>
  typeof (node as TextNode).text === 'string';

const hasTextMarks = (node: TextNode): boolean => {
  for (const key in node) {
    if (key !== 'text' && Object.hasOwn(node, key) && node[key] !== undefined) {
      return true;
    }
  }

  return false;
};

export const extractTextMarks = (node: TextNode): Omit<TextNode, 'text'> => {
  const { text: _text, ...marks } = node;

  return marks;
};

export const createBlockFlowSpecResolver = ({
  editor,
  getRenderers,
}: Readonly<{
  editor: ReturnType<typeof useEditorContext>;
  getRenderers: () => Readonly<{
    domSpec?: EditorDOMSpec<any>;
    renderElement?: unknown;
    renderLeaf?: unknown;
    renderText?: unknown;
  }>;
}>) => {
  const canElementUseRetainedTextFlow = (
    children: readonly Descendant[]
  ): boolean => {
    if (children.length === 0) return false;
    const {
      domSpec,
      renderLeaf: curRenderLeaf,
      renderText: curRenderText,
    } = getRenderers();

    for (const child of children) {
      if (!isTextDescendant(child) || child.text.length === 0) return false;
      const marks = extractTextMarks(child);

      if (domSpec?.leaf) {
        const rawSpec = domSpec.leaf(marks);

        if (rawSpec !== null) {
          const normalized = normalizeDOMLeafSpec(rawSpec);

          if (
            !normalized ||
            normalized.tags.length > 0 ||
            normalized.className ||
            normalized.style ||
            normalized.attrs
          ) {
            return false;
          }
        } else if (
          !canSkipRendererForRetainedTextFlow(curRenderLeaf, { marks })
        ) {
          return false;
        }
      } else if (
        !canSkipRendererForRetainedTextFlow(curRenderLeaf, { marks })
      ) {
        return false;
      }

      if (!canSkipRendererForRetainedTextFlow(curRenderText, { marks })) {
        return false;
      }
    }

    return true;
  };

  const resolveElementSpec = (
    element: ElementNode,
    path?: Path
  ): { isInline: boolean; spec: NormalizedDOMElementSpec } | null => {
    if (
      'childRoots' in element &&
      element.childRoots !== undefined &&
      element.childRoots !== null
    ) {
      return null;
    }

    const isVoid = editorIsVoid(editor, element);

    if (isVoid || getEditorSchema(editor).isOpaqueUnknownElement(element)) {
      return null;
    }

    const isInline = editorIsInline(editor, element);
    const { domSpec, renderElement: curRenderElement } = getRenderers();

    if (domSpec?.element) {
      const rawSpec = domSpec.element(element, {
        editor,
        isInline,
        isVoid: false,
      });

      if (rawSpec !== null) {
        const normalized = normalizeDOMElementSpec(rawSpec);

        return normalized ? { isInline, spec: normalized } : null;
      }
      if (!curRenderElement) {
        return {
          isInline,
          spec: isInline
            ? { tag: 'span' }
            : { style: { position: 'relative' }, tag: 'div' },
        };
      }

      return null;
    }

    if (!curRenderElement) {
      return {
        isInline,
        spec: isInline
          ? { tag: 'span' }
          : { style: { position: 'relative' }, tag: 'div' },
      };
    }

    const curElementResolver =
      getNativeRendererTemplateResolver(curRenderElement)?.resolveElement ??
      null;

    if (!curElementResolver) return null;

    const rawSpec = curElementResolver(element, {
      editor,
      isInline,
      isVoid: false,
      path,
    });
    const normalized = normalizeDOMElementSpec(rawSpec);

    return normalized ? { isInline, spec: normalized } : null;
  };

  const resolveLeafSpec = (
    textNode: TextNode
  ): NormalizedDOMLeafSpec | null => {
    const { domSpec, renderLeaf: curRenderLeaf } = getRenderers();

    if (domSpec?.leaf) {
      const marks = extractTextMarks(textNode);
      const rawSpec = domSpec.leaf(marks);

      if (rawSpec !== null) {
        return normalizeDOMLeafSpec(rawSpec);
      }

      return curRenderLeaf ? null : EMPTY_LEAF_SPEC;
    }

    if (!curRenderLeaf) {
      return EMPTY_LEAF_SPEC;
    }

    const curLeafResolver =
      getNativeRendererTemplateResolver(curRenderLeaf)?.resolveLeaf ?? null;

    if (!curLeafResolver) return null;
    if (!hasTextMarks(textNode)) {
      return EMPTY_LEAF_SPEC;
    }

    const rawSpec = curLeafResolver(extractTextMarks(textNode), {
      text: textNode,
    });

    return normalizeDOMLeafSpec(rawSpec);
  };

  return {
    canElementUseRetainedTextFlow,
    resolveElementSpec,
    resolveLeafSpec,
  };
};

export const sameElementOwnProps = (
  prev: ElementNode,
  next: ElementNode
): boolean => {
  if (prev === next) return true;
  if (prev.type !== next.type) return false;
  let prevCount = 0;

  for (const key in prev) {
    if (key === 'children' || !Object.hasOwn(prev, key)) continue;
    prevCount += 1;
    if (
      !Object.hasOwn(next, key) ||
      (prev as Record<string, unknown>)[key] !==
        (next as Record<string, unknown>)[key]
    ) {
      return false;
    }
  }
  let nextCount = 0;

  for (const key in next) {
    if (key === 'children' || !Object.hasOwn(next, key)) continue;
    nextCount += 1;
  }

  return prevCount === nextCount;
};
