import type { ExternalDocumentFormat } from './import-pipeline.internal';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isBlockNoteBlock = (item: unknown, depth: number): boolean => {
  if (
    !isPlainObject(item) ||
    typeof item.id !== 'string' ||
    typeof item.type !== 'string' ||
    typeof item.text === 'string' ||
    !isPlainObject(item.props) ||
    !Array.isArray(item.children) ||
    (Object.hasOwn(item, 'content') &&
      item.content !== undefined &&
      typeof item.content !== 'string' &&
      !Array.isArray(item.content) &&
      !isPlainObject(item.content))
  ) {
    return false;
  }
  if (depth >= 4) return true;
  const childLimit = Math.min(item.children.length, 16);
  for (let i = 0; i < childLimit; i += 1) {
    if (!isBlockNoteBlock(item.children[i], depth + 1)) {
      return false;
    }
  }
  return true;
};

/**
 * Sniff an unambiguous external document JSON format for interactive UI hints.
 * Returns `null` for ambiguous envelopes (such as ProseMirror/Tiptap `{ type: 'doc', content }`
 * or generic Slate/Plate arrays) so callers require an explicit user choice.
 */
export function detectDocumentFormat(
  input: unknown
): ExternalDocumentFormat | null {
  if (Array.isArray(input)) {
    if (input.length === 0) return null;
    const limit = Math.min(input.length, 16);
    for (let i = 0; i < limit; i += 1) {
      if (!isBlockNoteBlock(input[i], 0)) {
        return null;
      }
    }
    return 'blocknote';
  }

  if (!isPlainObject(input)) return null;

  if (
    isPlainObject(input.root) &&
    input.root.type === 'root' &&
    Array.isArray(input.root.children) &&
    !Object.hasOwn(input, 'ops') &&
    !Object.hasOwn(input, 'blocks') &&
    !Object.hasOwn(input, 'children') &&
    !Object.hasOwn(input, 'content') &&
    !Object.hasOwn(input, 'type')
  ) {
    return 'lexical';
  }

  if (
    Array.isArray(input.ops) &&
    !Object.hasOwn(input, 'blocks') &&
    !Object.hasOwn(input, 'root') &&
    !Object.hasOwn(input, 'children') &&
    !Object.hasOwn(input, 'content') &&
    !Object.hasOwn(input, 'type')
  ) {
    const limit = Math.min(input.ops.length, 16);
    for (let i = 0; i < limit; i += 1) {
      const op = input.ops[i];
      if (
        !isPlainObject(op) ||
        (!Object.hasOwn(op, 'insert') &&
          !Object.hasOwn(op, 'retain') &&
          !Object.hasOwn(op, 'delete'))
      ) {
        return null;
      }
    }
    return 'quill';
  }

  if (
    Array.isArray(input.blocks) &&
    !Object.hasOwn(input, 'entityMap') &&
    !Object.hasOwn(input, 'ops') &&
    !Object.hasOwn(input, 'root') &&
    !Object.hasOwn(input, 'children') &&
    !Object.hasOwn(input, 'content') &&
    !Object.hasOwn(input, 'type')
  ) {
    if (input.blocks.length === 0) {
      return Object.hasOwn(input, 'time') || Object.hasOwn(input, 'version')
        ? 'editorjs'
        : null;
    }
    const limit = Math.min(input.blocks.length, 16);
    for (let i = 0; i < limit; i += 1) {
      const block = input.blocks[i];
      if (
        !isPlainObject(block) ||
        typeof block.type !== 'string' ||
        !isPlainObject(block.data)
      ) {
        return null;
      }
    }
    return 'editorjs';
  }

  return null;
}
