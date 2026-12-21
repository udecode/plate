import {
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type TextNode,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { isPlainJsonValue } from './admission';
import type { CommentBodyValue, FitCommentBodyOptions } from './types';

const MAX_FIT_DEPTH = 256;

const BOOLEAN_TEXT_MARKS = new Set([
  'bold',
  'code',
  'highlight',
  'italic',
  'kbd',
  'strikethrough',
  'underline',
]);

const STRING_TEXT_MARK_PLUGIN_KEY: Readonly<Record<string, string>> = {
  backgroundColor: 'fontBackgroundColor',
  color: 'fontColor',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  fontWeight: 'fontWeight',
};

const safeCommentNodeString = (node: unknown): string => {
  if (isTextNode(node)) {
    return typeof node.text === 'string' ? node.text : '';
  }
  if (!isElementNode(node)) return '';
  try {
    return getPlainText([node]);
  } catch {
    return '';
  }
};

const isValidSchemaPropertyValue = (
  rawDescriptor: unknown,
  value: unknown
): boolean => {
  if (!rawDescriptor || typeof rawDescriptor !== 'object') return false;
  const raw = rawDescriptor as Record<string, unknown>;
  const desc =
    raw.value && typeof raw.value === 'object'
      ? (raw.value as Record<string, unknown>)
      : raw;
  const opts =
    desc.opts && typeof desc.opts === 'object'
      ? (desc.opts as Record<string, unknown>)
      : desc;
  const kind = typeof desc.kind === 'string' ? desc.kind : undefined;
  switch (kind) {
    case 'boolean': {
      if (typeof value !== 'boolean') return false;
      break;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      break;
    }
    case 'string': {
      if (typeof value !== 'string') return false;
      break;
    }
    case 'enum': {
      const values = Array.isArray(desc.values)
        ? (desc.values as readonly unknown[])
        : null;
      if (typeof value !== 'string' || (values && !values.includes(value))) {
        return false;
      }
      break;
    }
    case 'json': {
      if (!isPlainJsonValue(value)) return false;
      break;
    }
    case 'array': {
      if (!Array.isArray(value)) return false;
      break;
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
      }
      break;
    }
    case 'set': {
      const itemDescriptor = desc.item ?? null;
      if (
        !Array.isArray(value) ||
        (itemDescriptor !== null &&
          !value.every((entry) =>
            isValidSchemaPropertyValue(itemDescriptor, entry)
          ))
      ) {
        return false;
      }
      break;
    }
    default: {
      if (kind !== undefined) return false;
      if (!isPlainJsonValue(value)) return false;
      break;
    }
  }
  const validateFn =
    typeof desc.opts === 'function'
      ? desc.opts
      : typeof opts.validate === 'function'
        ? opts.validate
        : typeof desc.validate === 'function'
          ? desc.validate
          : null;
  return !validateFn || Boolean((validateFn as (v: unknown) => boolean)(value));
};

type DefaultBlockSpec = Readonly<{
  props: Record<string, unknown>;
  type: string;
}>;

const extractDefaultBlockSpec = (node: unknown): DefaultBlockSpec | null => {
  if (!isElementNode(node)) return null;
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'children' || key === 'id' || key === 'type') continue;
    if (value !== undefined) props[key] = value;
  }
  return { props, type: node.type };
};

/** Adapts an arbitrary rich-text comment body to satisfy a target editor schema. */
export function fitCommentBody(
  body: CommentBodyValue,
  options?: FitCommentBodyOptions
): CommentBodyValue;
/** Trims and truncates a plain-text comment string to maxLength characters. */
export function fitCommentBody(body: string, maxLength?: number): string;
export function fitCommentBody(
  body: CommentBodyValue | string,
  optionsOrMaxLength?: FitCommentBodyOptions | number
): CommentBodyValue | string {
  if (typeof body === 'string') {
    const maxLen =
      typeof optionsOrMaxLength === 'number' ? optionsOrMaxLength : 4000;
    return body.trim().slice(0, maxLen);
  }
  const options =
    optionsOrMaxLength && typeof optionsOrMaxLength === 'object'
      ? optionsOrMaxLength
      : undefined;
  if (!options?.to) {
    if (!Array.isArray(body) || body.length === 0) {
      return [{ children: [{ text: '' }], type: 'paragraph' }];
    }
    return body;
  }

  const { from, to } = options;
  const targetSchema = to.kit.schema;
  const targetPlugins = to.kit.pluginsByKey;
  let sourceSchema: Editor['kit']['schema'] | null = null;
  let sourcePlainTextCodecs:
    | ReadonlyMap<string, Record<string, unknown>>
    | undefined;
  if (from) {
    try {
      const destroyed = EDITOR_INTERNALS.get(from)?.isDestroyed?.() ?? false;
      if (!destroyed) {
        sourceSchema = from.kit.schema;
        sourcePlainTextCodecs = from.kit.codecs.get('plainText') as
          | ReadonlyMap<string, Record<string, unknown>>
          | undefined;
      }
    } catch {
      sourceSchema = null;
      sourcePlainTextCodecs = undefined;
    }
  }

  const tryCreateDefaultSpec = (): DefaultBlockSpec | null => {
    try {
      return extractDefaultBlockSpec(targetSchema.createDefaultChild());
    } catch {
      return null;
    }
  };

  const defaultSpec: DefaultBlockSpec = tryCreateDefaultSpec() ?? {
    props: {},
    type: 'paragraph',
  };

  const makeDefaultBlock = (children: readonly Descendant[]): ElementNode => ({
    ...defaultSpec.props,
    children: children.length > 0 ? [...children] : [{ text: '' }],
    type: defaultSpec.type,
  });

  const canPlaceRootCandidate = (candidate: ElementNode): boolean => {
    try {
      return targetSchema.canPlace([candidate], { at: [0], replace: true });
    } catch {
      return Boolean(targetSchema.element(candidate.type));
    }
  };

  const sanitizeLeaf = (leaf: TextNode, parentType: string): TextNode => {
    const text = typeof leaf.text === 'string' ? leaf.text : '';
    const next: Record<string, unknown> = { text };

    for (const [key, value] of Object.entries(leaf)) {
      if (key === 'text' || value === undefined) continue;
      const descriptor = targetSchema.property({
        key,
        placement: 'text',
        type: parentType,
      });
      if (descriptor !== undefined && descriptor !== null) {
        if (isValidSchemaPropertyValue(descriptor, value)) {
          next[key] = value;
        }
        continue;
      }
      if (BOOLEAN_TEXT_MARKS.has(key)) {
        if (targetPlugins.has(key) && typeof value === 'boolean') {
          next[key] = value;
        }
        continue;
      }
      if (key === 'script') {
        if (
          targetPlugins.has('script') &&
          (value === 'sub' || value === 'sup')
        ) {
          next[key] = value;
        }
        continue;
      }
      if (key === 'subscript' || key === 'superscript') {
        if (
          (targetPlugins.has(key) || targetPlugins.has('script')) &&
          typeof value === 'boolean'
        ) {
          next[key] = value;
        }
        continue;
      }
      if (Object.hasOwn(STRING_TEXT_MARK_PLUGIN_KEY, key)) {
        const pluginKey = STRING_TEXT_MARK_PLUGIN_KEY[key];
        if (
          (targetPlugins.has(key) || targetPlugins.has(pluginKey)) &&
          typeof value === 'string'
        ) {
          next[key] = value;
        }
        continue;
      }
      if (targetPlugins.has(key) && isPlainJsonValue(value)) {
        next[key] = value;
      }
    }

    return next as TextNode;
  };

  const sanitizeElementProps = (
    node: ElementNode,
    type: string
  ): Record<string, unknown> | null => {
    const targetEl = targetSchema.element(type) as
      | { readonly properties?: Readonly<Record<string, unknown>> }
      | undefined;
    const declaredProps = targetEl?.properties;
    const hasDeclaredProps = Boolean(
      declaredProps && Object.keys(declaredProps).length > 0
    );
    const props: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(node)) {
      if (
        key === 'children' ||
        key === 'id' ||
        key === 'type' ||
        value === undefined
      ) {
        continue;
      }
      const descriptor = targetSchema.property(type, key);
      if (descriptor !== undefined && descriptor !== null) {
        if (isValidSchemaPropertyValue(descriptor, value)) {
          props[key] = value;
        }
      } else if (!hasDeclaredProps && isPlainJsonValue(value)) {
        props[key] = value;
      }
    }

    const probeNode: ElementNode = {
      ...props,
      children: [{ text: '' }],
      type,
    };
    if (
      targetSchema.validateNodeProps &&
      !targetSchema.validateNodeProps(probeNode)
    ) {
      return null;
    }
    return props;
  };

  const isKnownForeignVoid = (node: Descendant): boolean =>
    isElementNode(node) &&
    sourceSchema !== null &&
    sourceSchema.element(node.type) !== undefined &&
    sourceSchema.isVoid(node);

  const projectForeignVoidText = (node: Descendant): string => {
    if (!isElementNode(node) || !from || !sourceSchema) return '';
    if (sourceSchema.element(node.type) === undefined) return '';
    const codec = sourcePlainTextCodecs?.get(node.type);
    if (!codec) return '';
    try {
      const encoder =
        typeof codec.encode === 'function'
          ? (codec.encode as (ctx: {
              readonly editor: Editor;
              readonly node: ElementNode;
            }) => unknown)
          : typeof codec.serialize === 'function'
            ? (codec.serialize as (node: ElementNode) => unknown)
            : null;
      if (!encoder) return '';
      const encoded =
        typeof codec.encode === 'function'
          ? (
              encoder as (ctx: {
                readonly editor: Editor;
                readonly node: ElementNode;
              }) => unknown
            )({ editor: from, node })
          : (encoder as (node: ElementNode) => unknown)(node);
      return typeof encoded === 'string' && encoded.length > 0 ? encoded : '';
    } catch {
      return '';
    }
  };

  const isKnownInline = (node: Descendant): boolean => {
    if (!isElementNode(node)) return false;
    if (targetSchema.element(node.type) !== undefined) {
      return targetSchema.isInline(node);
    }
    if (sourceSchema && sourceSchema.element(node.type) !== undefined) {
      return sourceSchema.isInline(node);
    }
    return false;
  };

  const isContainerElement = (node: Descendant): boolean => {
    if (!isElementNode(node) || node.children.length === 0) return false;
    if (node.children.some((child) => isTextNode(child))) return false;
    if (node.children.every((child) => isKnownInline(child))) return false;
    return node.children.every((child) => isElementNode(child));
  };

  const collectInlineChildren = (
    nodes: readonly Descendant[],
    parentType: string,
    depth: number
  ): Descendant[] => {
    if (depth >= MAX_FIT_DEPTH) {
      const text = nodes.map(safeCommentNodeString).join('');
      return text.length > 0 ? [{ text }] : [];
    }

    const output: Descendant[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        output.push(sanitizeLeaf(node, parentType));
        continue;
      }
      if (!isElementNode(node)) continue;

      if (
        targetSchema.element(node.type) !== undefined &&
        targetSchema.isInline(node) &&
        targetSchema.allowsElementType(parentType, node.type)
      ) {
        const props = sanitizeElementProps(node, node.type);
        if (props !== null) {
          const children = targetSchema.isVoid(node)
            ? [{ text: '' }]
            : collectInlineChildren(node.children, node.type, depth + 1);
          output.push({
            ...props,
            children: children.length > 0 ? children : [{ text: '' }],
            type: node.type,
          });
          continue;
        }
      }

      if (isKnownForeignVoid(node)) {
        const projected = projectForeignVoidText(node);
        if (projected.length > 0) {
          output.push({ text: projected });
          continue;
        }
      }

      const inner = collectInlineChildren(node.children, parentType, depth + 1);
      if (inner.some((child) => safeCommentNodeString(child).length > 0)) {
        output.push(...inner);
      } else {
        const projected = projectForeignVoidText(node);
        if (projected.length > 0) {
          output.push({ text: projected });
        } else {
          output.push(...inner);
        }
      }
    }

    return output;
  };

  const fitChildBlocks = (
    nodes: readonly Descendant[],
    parentType: string,
    depth: number
  ): Descendant[] => {
    if (depth >= MAX_FIT_DEPTH) {
      const text = nodes.map(safeCommentNodeString).join('');
      return text.length > 0 ? [makeDefaultBlock([{ text }])] : [];
    }

    const children: Descendant[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        children.push(sanitizeLeaf(node, parentType));
        continue;
      }
      if (!isElementNode(node)) continue;

      if (
        targetSchema.element(node.type) !== undefined &&
        targetSchema.allowsElementType(parentType, node.type)
      ) {
        const props = sanitizeElementProps(node, node.type);
        if (props !== null) {
          const nested = targetSchema.isVoid(node)
            ? [{ text: '' }]
            : targetSchema.isInline(node)
              ? collectInlineChildren(node.children, node.type, depth + 1)
              : isContainerElement(node)
                ? fitChildBlocks(node.children, node.type, depth + 1)
                : collectInlineChildren(node.children, node.type, depth + 1);
          children.push({
            ...props,
            children: nested.length > 0 ? nested : [{ text: '' }],
            type: node.type,
          });
          continue;
        }
      }

      if (targetSchema.allowsElementType(parentType, defaultSpec.type)) {
        if (isContainerElement(node)) {
          children.push(
            ...fitChildBlocks(node.children, parentType, depth + 1)
          );
        } else if (isKnownForeignVoid(node)) {
          const projected = projectForeignVoidText(node);
          children.push(
            makeDefaultBlock(
              projected.length > 0
                ? [{ text: projected }]
                : collectInlineChildren(
                    node.children,
                    defaultSpec.type,
                    depth + 1
                  )
            )
          );
        } else {
          const inline = collectInlineChildren(
            node.children,
            defaultSpec.type,
            depth + 1
          );
          const hasText = inline.some(
            (child) => safeCommentNodeString(child).length > 0
          );
          const projected = hasText
            ? inline
            : (() => {
                const text = projectForeignVoidText(node);
                return text.length > 0 ? [{ text }] : inline;
              })();
          children.push(makeDefaultBlock(projected));
        }
      } else {
        children.push(...collectInlineChildren([node], parentType, depth + 1));
      }
    }

    return children;
  };

  const fitRootBlocks = (
    nodes: readonly Descendant[],
    blocks: ElementNode[],
    depth: number
  ): void => {
    if (depth >= MAX_FIT_DEPTH) {
      const text = nodes.map(safeCommentNodeString).join('');
      if (text.length > 0) {
        blocks.push(makeDefaultBlock([{ text }]));
      }
      return;
    }

    let inlineRun: Descendant[] = [];
    const flushInlineRun = () => {
      if (inlineRun.length === 0) return;
      blocks.push(makeDefaultBlock(inlineRun));
      inlineRun = [];
    };

    for (const node of nodes) {
      if (isTextNode(node)) {
        inlineRun.push(sanitizeLeaf(node, defaultSpec.type));
        continue;
      }
      if (!isElementNode(node)) continue;

      if (isKnownInline(node)) {
        inlineRun.push(
          ...collectInlineChildren([node], defaultSpec.type, depth + 1)
        );
        continue;
      }

      flushInlineRun();

      if (
        targetSchema.element(node.type) !== undefined &&
        !targetSchema.isInline(node)
      ) {
        const props = sanitizeElementProps(node, node.type);
        if (props !== null) {
          const fittedChildren = targetSchema.isVoid(node)
            ? [{ text: '' }]
            : isContainerElement(node)
              ? fitChildBlocks(node.children, node.type, depth + 1)
              : collectInlineChildren(node.children, node.type, depth + 1);
          if (fittedChildren.length > 0) {
            const candidate: ElementNode = {
              ...props,
              children: fittedChildren,
              type: node.type,
            };
            if (canPlaceRootCandidate(candidate)) {
              blocks.push(candidate);
              continue;
            }
          }
        }
      }

      if (isContainerElement(node)) {
        fitRootBlocks(node.children, blocks, depth + 1);
        continue;
      }

      if (isKnownForeignVoid(node)) {
        const projected = projectForeignVoidText(node);
        if (projected.length > 0) {
          blocks.push(makeDefaultBlock([{ text: projected }]));
          continue;
        }
      }

      const inline = collectInlineChildren(
        node.children,
        defaultSpec.type,
        depth + 1
      );
      if (inline.some((child) => safeCommentNodeString(child).length > 0)) {
        blocks.push(makeDefaultBlock(inline));
      } else {
        const projected = projectForeignVoidText(node);
        blocks.push(
          makeDefaultBlock(
            projected.length > 0
              ? [{ text: projected }]
              : inline.length > 0
                ? inline
                : [{ text: '' }]
          )
        );
      }
    }

    flushInlineRun();
  };

  const fitted: ElementNode[] = [];
  fitRootBlocks(Array.isArray(body) ? body : [], fitted, 0);
  const candidate: CommentBodyValue =
    fitted.length > 0 ? fitted : [makeDefaultBlock([{ text: '' }])];

  try {
    return targetSchema.assertDocument({ children: candidate }).children;
  } catch {
    const plainBlocks: CommentBodyValue = candidate.map((block) =>
      makeDefaultBlock([{ text: safeCommentNodeString(block) }])
    );
    try {
      return targetSchema.assertDocument({ children: plainBlocks }).children;
    } catch {
      const plainText = (Array.isArray(body) ? body : [])
        .map(safeCommentNodeString)
        .join('\n');
      return [makeDefaultBlock([{ text: plainText }])];
    }
  }
}
