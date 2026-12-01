import {
  type Descendant,
  type Editor,
  ElementApi,
  NodeApi,
  type PropertyValueDescriptor,
  type Text,
  TextApi,
  type Value,
} from '../../core';
import { ContentSlice, isEditorClosingOrDestroyed } from '../../facade';
import { serializePlatePlainTextSlice } from '../../internal/plugin/compilePlainTextMappings';

/** Options for fitting an arbitrary comment body `Value` to a target editor schema. */
export type FitCommentBodyOptions = Readonly<{
  /**
   * Optional host document editor used to classify foreign inline and void
   * elements and project void plain text via installed `formats.plainText`
   * encoders.
   */
  from?: Editor;
  /** Target comment editor whose schema the returned value must satisfy. */
  to: Editor;
}>;

const MAX_FIT_DEPTH = 256;

const safeNodeString = (node: unknown): string => {
  if (TextApi.isText(node)) {
    return typeof node.text === 'string' ? node.text : '';
  }
  if (!ElementApi.isElement(node)) return '';
  try {
    return NodeApi.string(node);
  } catch {
    return '';
  }
};

const isPlainJsonValue = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;

  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.every((item) => isPlainJsonValue(item, seen));
    }

    const proto = Object.getPrototypeOf(value);

    if (proto !== Object.prototype && proto !== null) return false;

    for (const entry of Object.values(value)) {
      if (entry === undefined || !isPlainJsonValue(entry, seen)) return false;
    }

    return true;
  } finally {
    seen.delete(value);
  }
};

const isValidPropertyValue = (
  descriptor: PropertyValueDescriptor,
  value: unknown
): boolean => {
  switch (descriptor.kind) {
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
      const values =
        'values' in descriptor && Array.isArray(descriptor.values)
          ? (descriptor.values as readonly string[])
          : null;

      if (
        typeof value !== 'string' ||
        (values !== null && !values.includes(value))
      ) {
        return false;
      }
      break;
    }
    case 'json': {
      if (!isPlainJsonValue(value)) return false;
      break;
    }
    case 'set': {
      const itemDescriptor =
        'item' in descriptor
          ? (descriptor.item as PropertyValueDescriptor)
          : null;

      if (
        !Array.isArray(value) ||
        (itemDescriptor !== null &&
          !value.every((entry) => isValidPropertyValue(itemDescriptor, entry)))
      ) {
        return false;
      }
      break;
    }
    default: {
      return false;
    }
  }

  return descriptor.validate ? descriptor.validate(value) : true;
};

type DefaultBlockSpec = Readonly<{
  props: Record<string, unknown>;
  type: string;
}>;

const extractDefaultProps = (
  node: Descendant | null
): DefaultBlockSpec | null => {
  if (!ElementApi.isElement(node)) return null;
  const props: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(node)) {
    if (key === 'children' || key === 'id' || key === 'type') continue;
    if (value !== undefined) props[key] = value;
  }

  return { props, type: node.type };
};

/**
 * Adapt an arbitrary comment `Value` (such as a rich Word or remote comment) so
 * it validates under `options.to`'s schema without throwing.
 *
 * Preserves elements and text marks accepted by `options.to`, drops only
 * invalid property values so sibling marks and paragraph breaks survive, and
 * uses `options.from` (when supplied) to classify foreign inline/void elements
 * and project void plain text through installed `formats.plainText` encoders.
 */
export const fitCommentBody = (
  body: Value,
  options: FitCommentBodyOptions
): Value => {
  const { from, to } = options;
  const targetSchema = to.read.schema;
  const sourceSchema =
    from && !isEditorClosingOrDestroyed(from) ? from.read.schema : null;
  const liveRootLength = to.read.value().children.length;

  const tryCreateDefaultSpec = (at: number): DefaultBlockSpec | null => {
    try {
      return extractDefaultProps(targetSchema.createDefaultChild({ at: [at] }));
    } catch {
      return null;
    }
  };

  const slotZeroDefault = tryCreateDefaultSpec(0);
  const remainderDefault = tryCreateDefaultSpec(1) ??
    slotZeroDefault ?? { props: {}, type: 'paragraph' };

  const defaultBlockSpecForSlot = (slot: number): DefaultBlockSpec => {
    if (slot === 0) return slotZeroDefault ?? remainderDefault;

    return tryCreateDefaultSpec(slot) ?? remainderDefault;
  };

  const makeDefaultBlockForSlot = (
    slot: number,
    children: readonly Descendant[]
  ): Descendant => {
    const spec = defaultBlockSpecForSlot(slot);

    return {
      ...spec.props,
      children: children.length > 0 ? [...children] : [{ text: '' }],
      type: spec.type,
    };
  };

  const canPlaceRootCandidate = (
    candidate: Descendant,
    slot: number
  ): boolean => {
    if (slot < liveRootLength) {
      return targetSchema.canPlace([candidate], { at: [slot], replace: true });
    }
    if (liveRootLength === 0) {
      return targetSchema.canPlace([candidate], { at: [0] });
    }

    return (
      targetSchema.canPlace([candidate], { at: [liveRootLength] }) ||
      targetSchema.canPlace([candidate], {
        at: [liveRootLength - 1],
        replace: true,
      })
    );
  };

  const sanitizeLeaf = (leaf: Text, parentType: string): Text => {
    const stripContentMarks =
      targetSchema.element(parentType)?.behavior.contentMarks === false;
    const text = typeof leaf.text === 'string' ? leaf.text : '';
    const next: Record<string, unknown> = { text };

    for (const [key, value] of Object.entries(leaf)) {
      if (key === 'text' || value === undefined) continue;
      const property = targetSchema.property({
        key,
        placement: 'text',
        type: parentType,
      });

      if (
        property !== null &&
        (!stripContentMarks || property.role !== 'content') &&
        isValidPropertyValue(property.value, value)
      ) {
        next[key] = value;
      }
    }

    return next as Text;
  };

  const sanitizeElementProps = (
    node: Readonly<Record<string, unknown>>,
    type: string
  ): Record<string, unknown> | null => {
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
      const property = targetSchema.property({
        key,
        placement: 'element',
        type,
      });

      if (property !== null && isValidPropertyValue(property.value, value)) {
        props[key] = value;
      }
    }

    try {
      targetSchema.create(type, props);
      return props;
    } catch {
      return null;
    }
  };

  const isKnownForeignVoid = (node: Descendant): boolean =>
    ElementApi.isElement(node) &&
    sourceSchema !== null &&
    sourceSchema.element(node.type) !== null &&
    sourceSchema.isVoid(node);

  const projectForeignVoidText = (node: Descendant): string => {
    if (!ElementApi.isElement(node)) return '';
    if (from && sourceSchema && sourceSchema.element(node.type) !== null) {
      try {
        const encoded = from.read((state) =>
          serializePlatePlainTextSlice(from, ContentSlice.closed([node]), state)
        );

        if (encoded.length > 0) return encoded;
      } catch {
        // Fall back to empty text when source editor cannot serialize a foreign node.
      }
    }

    return '';
  };

  const isKnownInline = (node: Descendant): boolean => {
    if (!ElementApi.isElement(node)) return false;
    const targetEl = targetSchema.element(node.type);

    if (targetEl) return targetEl.behavior.inline;
    if (sourceSchema && sourceSchema.element(node.type)) {
      return sourceSchema.isInline(node);
    }

    return false;
  };

  const isContainerElement = (node: Descendant): boolean => {
    if (!ElementApi.isElement(node)) return false;
    if (node.children.length === 0) return false;
    if (node.children.some((child) => TextApi.isText(child))) return false;
    if (node.children.every((child) => isKnownInline(child))) return false;

    return node.children.every((child) => ElementApi.isElement(child));
  };

  const collectInlineChildren = (
    nodes: readonly Descendant[],
    parentType: string,
    depth: number
  ): Descendant[] => {
    if (depth >= MAX_FIT_DEPTH) {
      const text = nodes.map(safeNodeString).join('');

      return text.length > 0 ? [{ text }] : [];
    }

    const output: Descendant[] = [];

    for (const node of nodes) {
      if (TextApi.isText(node)) {
        output.push(sanitizeLeaf(node, parentType));
        continue;
      }
      if (!ElementApi.isElement(node)) continue;

      const targetEl = targetSchema.element(node.type);

      if (
        targetEl?.behavior.inline &&
        targetSchema.allowsElementType(parentType, node.type)
      ) {
        const props = sanitizeElementProps(node, node.type);

        if (props !== null) {
          const children = targetEl.behavior.void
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

      if (inner.some((child) => safeNodeString(child).length > 0)) {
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
      const text = nodes.map(safeNodeString).join('');

      return text.length > 0 ? [makeDefaultBlockForSlot(1, [{ text }])] : [];
    }

    const children: Descendant[] = [];

    for (const node of nodes) {
      if (TextApi.isText(node)) {
        children.push(sanitizeLeaf(node, parentType));
        continue;
      }
      if (!ElementApi.isElement(node)) continue;

      const targetEl = targetSchema.element(node.type);

      if (targetEl && targetSchema.allowsElementType(parentType, node.type)) {
        const props = sanitizeElementProps(node, node.type);

        if (props !== null) {
          const nested = targetEl.behavior.void
            ? [{ text: '' }]
            : targetEl.behavior.inline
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

      if (targetSchema.allowsElementType(parentType, remainderDefault.type)) {
        if (isContainerElement(node)) {
          children.push(
            ...fitChildBlocks(node.children, parentType, depth + 1)
          );
        } else if (isKnownForeignVoid(node)) {
          const projected = projectForeignVoidText(node);

          children.push(
            makeDefaultBlockForSlot(
              1,
              projected.length > 0
                ? [{ text: projected }]
                : collectInlineChildren(
                    node.children,
                    remainderDefault.type,
                    depth + 1
                  )
            )
          );
        } else {
          const inline = collectInlineChildren(
            node.children,
            remainderDefault.type,
            depth + 1
          );
          const projected = inline.some(
            (child) => safeNodeString(child).length > 0
          )
            ? inline
            : (() => {
                const text = projectForeignVoidText(node);

                return text.length > 0 ? [{ text }] : inline;
              })();

          children.push(makeDefaultBlockForSlot(1, projected));
        }
      } else {
        children.push(...collectInlineChildren([node], parentType, depth + 1));
      }
    }

    return children;
  };

  const fitRootBlocks = (
    nodes: readonly Descendant[],
    blocks: Descendant[],
    depth: number
  ): void => {
    if (depth >= MAX_FIT_DEPTH) {
      const text = nodes.map(safeNodeString).join('');

      if (text.length > 0) {
        blocks.push(makeDefaultBlockForSlot(blocks.length, [{ text }]));
      }
      return;
    }

    let inlineRun: Descendant[] = [];

    const flushInlineRun = () => {
      if (inlineRun.length === 0) return;
      blocks.push(makeDefaultBlockForSlot(blocks.length, inlineRun));
      inlineRun = [];
    };

    for (const node of nodes) {
      const slotType = defaultBlockSpecForSlot(blocks.length).type;

      if (TextApi.isText(node)) {
        inlineRun.push(sanitizeLeaf(node, slotType));
        continue;
      }
      if (!ElementApi.isElement(node)) continue;

      if (isKnownInline(node)) {
        inlineRun.push(...collectInlineChildren([node], slotType, depth + 1));
        continue;
      }

      flushInlineRun();

      const slot = blocks.length;
      const targetEl = targetSchema.element(node.type);

      if (targetEl && !targetEl.behavior.inline) {
        const props = sanitizeElementProps(node, node.type);

        if (props !== null) {
          const fittedChildren = targetEl.behavior.void
            ? [{ text: '' }]
            : isContainerElement(node)
              ? fitChildBlocks(node.children, node.type, depth + 1)
              : collectInlineChildren(node.children, node.type, depth + 1);

          if (fittedChildren.length > 0) {
            const candidate = {
              ...props,
              children: fittedChildren,
              type: node.type,
            };

            if (canPlaceRootCandidate(candidate, slot)) {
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

      const fallbackType = defaultBlockSpecForSlot(slot).type;

      if (isKnownForeignVoid(node)) {
        const projected = projectForeignVoidText(node);

        if (projected.length > 0) {
          blocks.push(makeDefaultBlockForSlot(slot, [{ text: projected }]));
          continue;
        }
      }

      const inline = collectInlineChildren(
        node.children,
        fallbackType,
        depth + 1
      );

      if (inline.some((child) => safeNodeString(child).length > 0)) {
        blocks.push(makeDefaultBlockForSlot(slot, inline));
      } else {
        const projected = projectForeignVoidText(node);

        blocks.push(
          makeDefaultBlockForSlot(
            slot,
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

  const fitted: Descendant[] = [];

  fitRootBlocks(Array.isArray(body) ? body : [], fitted, 0);

  const candidate = (
    fitted.length > 0 ? fitted : [makeDefaultBlockForSlot(0, [{ text: '' }])]
  ) as Value;

  try {
    return targetSchema.fitDocument({ children: candidate }).children;
  } catch {
    const plainBlocks = candidate.map((block, index) =>
      makeDefaultBlockForSlot(index, [{ text: safeNodeString(block) }])
    ) as Value;

    try {
      return targetSchema.fitDocument({ children: plainBlocks }).children;
    } catch {
      const plainText = (Array.isArray(body) ? body : [])
        .map(safeNodeString)
        .join('\n');

      return targetSchema.fitDocument({
        children: [makeDefaultBlockForSlot(0, [{ text: plainText }])] as Value,
      }).children;
    }
  }
};
