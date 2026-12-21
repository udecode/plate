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

type CommentBodyFitContext = Readonly<{
  defaultSpec: DefaultBlockSpec;
  from: Editor | undefined;
  sourcePlainTextCodecs:
    | ReadonlyMap<string, Record<string, unknown>>
    | undefined;
  sourceSchema: Editor['kit']['schema'] | null;
  targetPlugins: Editor['kit']['pluginsByKey'];
  targetSchema: Editor['kit']['schema'];
}>;

const createFitContext = (
  from: Editor | undefined,
  to: Editor
): CommentBodyFitContext => {
  const targetSchema = to.kit.schema;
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

  let defaultSpec: DefaultBlockSpec | null = null;
  try {
    defaultSpec = extractDefaultBlockSpec(targetSchema.createDefaultChild());
  } catch {
    defaultSpec = null;
  }

  return {
    defaultSpec: defaultSpec ?? { props: {}, type: 'paragraph' },
    from,
    sourcePlainTextCodecs,
    sourceSchema,
    targetPlugins: to.kit.pluginsByKey,
    targetSchema,
  };
};

const makeDefaultBlock = (
  ctx: CommentBodyFitContext,
  children: readonly Descendant[]
): ElementNode => ({
  ...ctx.defaultSpec.props,
  children: children.length > 0 ? [...children] : [{ text: '' }],
  type: ctx.defaultSpec.type,
});

const canPlaceRootCandidate = (
  ctx: CommentBodyFitContext,
  candidate: ElementNode
): boolean => {
  try {
    return ctx.targetSchema.canPlace([candidate], { at: [0], replace: true });
  } catch {
    return Boolean(ctx.targetSchema.element(candidate.type));
  }
};

const sanitizeLeaf = (
  ctx: CommentBodyFitContext,
  leaf: TextNode,
  parentType: string
): TextNode => {
  const text = typeof leaf.text === 'string' ? leaf.text : '';
  const next: Record<string, unknown> = { text };

  for (const [key, value] of Object.entries(leaf)) {
    if (key === 'text' || value === undefined) continue;
    const descriptor = ctx.targetSchema.property({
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
      if (ctx.targetPlugins.has(key) && typeof value === 'boolean') {
        next[key] = value;
      }
      continue;
    }
    if (key === 'script') {
      if (
        ctx.targetPlugins.has('script') &&
        (value === 'sub' || value === 'sup')
      ) {
        next[key] = value;
      }
      continue;
    }
    if (key === 'subscript' || key === 'superscript') {
      if (
        (ctx.targetPlugins.has(key) || ctx.targetPlugins.has('script')) &&
        typeof value === 'boolean'
      ) {
        next[key] = value;
      }
      continue;
    }
    if (Object.hasOwn(STRING_TEXT_MARK_PLUGIN_KEY, key)) {
      const pluginKey = STRING_TEXT_MARK_PLUGIN_KEY[key];
      if (
        (ctx.targetPlugins.has(key) || ctx.targetPlugins.has(pluginKey)) &&
        typeof value === 'string'
      ) {
        next[key] = value;
      }
      continue;
    }
    if (ctx.targetPlugins.has(key) && isPlainJsonValue(value)) {
      next[key] = value;
    }
  }

  return next as TextNode;
};

const sanitizeElementProps = (
  ctx: CommentBodyFitContext,
  node: ElementNode,
  type: string
): Record<string, unknown> | null => {
  const targetEl = ctx.targetSchema.element(type) as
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
    const descriptor = ctx.targetSchema.property(type, key);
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
    ctx.targetSchema.validateNodeProps &&
    !ctx.targetSchema.validateNodeProps(probeNode)
  ) {
    return null;
  }
  return props;
};

const isKnownForeignVoid = (
  ctx: CommentBodyFitContext,
  node: Descendant
): boolean =>
  isElementNode(node) &&
  ctx.sourceSchema !== null &&
  ctx.sourceSchema.element(node.type) !== undefined &&
  ctx.sourceSchema.isVoid(node);

const projectForeignVoidText = (
  ctx: CommentBodyFitContext,
  node: Descendant
): string => {
  if (!isElementNode(node) || !ctx.from || !ctx.sourceSchema) return '';
  if (ctx.sourceSchema.element(node.type) === undefined) return '';
  const codec = ctx.sourcePlainTextCodecs?.get(node.type);
  if (!codec) return '';
  try {
    const encoder =
      typeof codec.encode === 'function'
        ? (codec.encode as (arg: {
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
            encoder as (arg: {
              readonly editor: Editor;
              readonly node: ElementNode;
            }) => unknown
          )({ editor: ctx.from, node })
        : (encoder as (node: ElementNode) => unknown)(node);
    return typeof encoded === 'string' && encoded.length > 0 ? encoded : '';
  } catch {
    return '';
  }
};

const isKnownInline = (
  ctx: CommentBodyFitContext,
  node: Descendant
): boolean => {
  if (!isElementNode(node)) return false;
  if (ctx.targetSchema.element(node.type) !== undefined) {
    return ctx.targetSchema.isInline(node);
  }
  if (ctx.sourceSchema && ctx.sourceSchema.element(node.type) !== undefined) {
    return ctx.sourceSchema.isInline(node);
  }
  return false;
};

const isContainerElement = (
  ctx: CommentBodyFitContext,
  node: Descendant
): boolean => {
  if (!isElementNode(node) || node.children.length === 0) return false;
  if (node.children.some((child) => isTextNode(child))) return false;
  if (node.children.every((child) => isKnownInline(ctx, child))) return false;
  return node.children.every((child) => isElementNode(child));
};

const collectInlineChildren = (
  ctx: CommentBodyFitContext,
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
      output.push(sanitizeLeaf(ctx, node, parentType));
      continue;
    }
    if (!isElementNode(node)) continue;

    if (
      ctx.targetSchema.element(node.type) !== undefined &&
      ctx.targetSchema.isInline(node) &&
      ctx.targetSchema.allowsElementType(parentType, node.type)
    ) {
      const props = sanitizeElementProps(ctx, node, node.type);
      if (props !== null) {
        const children = ctx.targetSchema.isVoid(node)
          ? [{ text: '' }]
          : collectInlineChildren(ctx, node.children, node.type, depth + 1);
        output.push({
          ...props,
          children: children.length > 0 ? children : [{ text: '' }],
          type: node.type,
        });
        continue;
      }
    }

    if (isKnownForeignVoid(ctx, node)) {
      const projected = projectForeignVoidText(ctx, node);
      if (projected.length > 0) {
        output.push({ text: projected });
        continue;
      }
    }

    const inner = collectInlineChildren(
      ctx,
      node.children,
      parentType,
      depth + 1
    );
    if (inner.some((child) => safeCommentNodeString(child).length > 0)) {
      output.push(...inner);
    } else {
      const projected = projectForeignVoidText(ctx, node);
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
  ctx: CommentBodyFitContext,
  nodes: readonly Descendant[],
  parentType: string,
  depth: number
): Descendant[] => {
  if (depth >= MAX_FIT_DEPTH) {
    const text = nodes.map(safeCommentNodeString).join('');
    return text.length > 0 ? [makeDefaultBlock(ctx, [{ text }])] : [];
  }

  const children: Descendant[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      children.push(sanitizeLeaf(ctx, node, parentType));
      continue;
    }
    if (!isElementNode(node)) continue;

    if (
      ctx.targetSchema.element(node.type) !== undefined &&
      ctx.targetSchema.allowsElementType(parentType, node.type)
    ) {
      const props = sanitizeElementProps(ctx, node, node.type);
      if (props !== null) {
        const nested = ctx.targetSchema.isVoid(node)
          ? [{ text: '' }]
          : ctx.targetSchema.isInline(node)
            ? collectInlineChildren(ctx, node.children, node.type, depth + 1)
            : isContainerElement(ctx, node)
              ? fitChildBlocks(ctx, node.children, node.type, depth + 1)
              : collectInlineChildren(ctx, node.children, node.type, depth + 1);
        children.push({
          ...props,
          children: nested.length > 0 ? nested : [{ text: '' }],
          type: node.type,
        });
        continue;
      }
    }

    if (ctx.targetSchema.allowsElementType(parentType, ctx.defaultSpec.type)) {
      if (isContainerElement(ctx, node)) {
        children.push(
          ...fitChildBlocks(ctx, node.children, parentType, depth + 1)
        );
      } else if (isKnownForeignVoid(ctx, node)) {
        const projected = projectForeignVoidText(ctx, node);
        children.push(
          makeDefaultBlock(
            ctx,
            projected.length > 0
              ? [{ text: projected }]
              : collectInlineChildren(
                  ctx,
                  node.children,
                  ctx.defaultSpec.type,
                  depth + 1
                )
          )
        );
      } else {
        const inline = collectInlineChildren(
          ctx,
          node.children,
          ctx.defaultSpec.type,
          depth + 1
        );
        const hasText = inline.some(
          (child) => safeCommentNodeString(child).length > 0
        );
        const projected = hasText
          ? inline
          : (() => {
              const text = projectForeignVoidText(ctx, node);
              return text.length > 0 ? [{ text }] : inline;
            })();
        children.push(makeDefaultBlock(ctx, projected));
      }
    } else {
      children.push(
        ...collectInlineChildren(ctx, [node], parentType, depth + 1)
      );
    }
  }

  return children;
};

const fitRootBlocks = (
  ctx: CommentBodyFitContext,
  nodes: readonly Descendant[],
  blocks: ElementNode[],
  depth: number
): void => {
  if (depth >= MAX_FIT_DEPTH) {
    const text = nodes.map(safeCommentNodeString).join('');
    if (text.length > 0) {
      blocks.push(makeDefaultBlock(ctx, [{ text }]));
    }
    return;
  }

  let inlineRun: Descendant[] = [];
  const flushInlineRun = () => {
    if (inlineRun.length === 0) return;
    blocks.push(makeDefaultBlock(ctx, inlineRun));
    inlineRun = [];
  };

  for (const node of nodes) {
    if (isTextNode(node)) {
      inlineRun.push(sanitizeLeaf(ctx, node, ctx.defaultSpec.type));
      continue;
    }
    if (!isElementNode(node)) continue;

    if (isKnownInline(ctx, node)) {
      inlineRun.push(
        ...collectInlineChildren(ctx, [node], ctx.defaultSpec.type, depth + 1)
      );
      continue;
    }

    flushInlineRun();

    if (
      ctx.targetSchema.element(node.type) !== undefined &&
      !ctx.targetSchema.isInline(node)
    ) {
      const props = sanitizeElementProps(ctx, node, node.type);
      if (props !== null) {
        const fittedChildren = ctx.targetSchema.isVoid(node)
          ? [{ text: '' }]
          : isContainerElement(ctx, node)
            ? fitChildBlocks(ctx, node.children, node.type, depth + 1)
            : collectInlineChildren(ctx, node.children, node.type, depth + 1);
        if (fittedChildren.length > 0) {
          const candidate: ElementNode = {
            ...props,
            children: fittedChildren,
            type: node.type,
          };
          if (canPlaceRootCandidate(ctx, candidate)) {
            blocks.push(candidate);
            continue;
          }
        }
      }
    }

    if (isContainerElement(ctx, node)) {
      fitRootBlocks(ctx, node.children, blocks, depth + 1);
      continue;
    }

    if (isKnownForeignVoid(ctx, node)) {
      const projected = projectForeignVoidText(ctx, node);
      if (projected.length > 0) {
        blocks.push(makeDefaultBlock(ctx, [{ text: projected }]));
        continue;
      }
    }

    const inline = collectInlineChildren(
      ctx,
      node.children,
      ctx.defaultSpec.type,
      depth + 1
    );
    if (inline.some((child) => safeCommentNodeString(child).length > 0)) {
      blocks.push(makeDefaultBlock(ctx, inline));
    } else {
      const projected = projectForeignVoidText(ctx, node);
      blocks.push(
        makeDefaultBlock(
          ctx,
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

  const ctx = createFitContext(options.from, options.to);
  const fitted: ElementNode[] = [];
  fitRootBlocks(ctx, Array.isArray(body) ? body : [], fitted, 0);
  const candidate: CommentBodyValue =
    fitted.length > 0 ? fitted : [makeDefaultBlock(ctx, [{ text: '' }])];

  try {
    return ctx.targetSchema.assertDocument({ children: candidate }).children;
  } catch {
    const plainBlocks: CommentBodyValue = candidate.map((block) =>
      makeDefaultBlock(ctx, [{ text: safeCommentNodeString(block) }])
    );
    try {
      return ctx.targetSchema.assertDocument({ children: plainBlocks })
        .children;
    } catch {
      const plainText = (Array.isArray(body) ? body : [])
        .map(safeCommentNodeString)
        .join('\n');
      return [makeDefaultBlock(ctx, [{ text: plainText }])];
    }
  }
}
