import { type Descendant, type Editor, isElementNode } from '../../core';
import { asObject } from '../../core/plugin-utils';

export function isSetSlot(spec: unknown) {
  return asObject(asObject(spec)?.structure)?.kind === 'set';
}

export function isObjectBlock(
  editor: Editor,
  node: Descendant | null | undefined
): boolean {
  const { plugins, schema } = editor.state;
  if (!isElementNode(node) || schema.isInline(node)) return false;
  const isVoid = schema.isVoid(node) || node.type === 'hr';
  const roots = node.childRoots;
  if (roots && Object.keys(roots).length) {
    return (
      isVoid &&
      (plugins.pluginKeys.has('blockSelection') ||
        plugins.pluginKeys.has('dnd')) &&
      Object.values(schema.getElementContentRoots(node.type)).some(isSetSlot)
    );
  }
  return (
    schema.isObject(node) &&
    (isVoid ||
      !node.children.some((c) => isElementNode(c) && !schema.isInline(c)))
  );
}
