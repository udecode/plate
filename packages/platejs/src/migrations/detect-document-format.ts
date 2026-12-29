import type { ExternalDocumentFormat } from './import-types.internal';

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const hasNone = (o: Record<string, unknown>, keys: string) =>
  !keys.split(' ').some((k) => Object.hasOwn(o, k));

const isBlockNote = (item: unknown, depth: number): boolean => {
  if (
    !isObj(item) ||
    typeof item.id !== 'string' ||
    typeof item.type !== 'string' ||
    typeof item.text === 'string' ||
    !isObj(item.props) ||
    !Array.isArray(item.children) ||
    (Object.hasOwn(item, 'content') &&
      item.content !== undefined &&
      typeof item.content !== 'string' &&
      !Array.isArray(item.content) &&
      !isObj(item.content))
  ) {
    return false;
  }
  if (depth >= 4) return true;
  for (let i = 0, n = Math.min(item.children.length, 16); i < n; i++) {
    if (!isBlockNote(item.children[i], depth + 1)) return false;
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
    if (!input.length) return null;
    for (let i = 0, n = Math.min(input.length, 16); i < n; i++) {
      if (!isBlockNote(input[i], 0)) return null;
    }
    return 'blocknote';
  }
  if (!isObj(input)) return null;

  if (
    isObj(input.root) &&
    input.root.type === 'root' &&
    Array.isArray(input.root.children) &&
    hasNone(input, 'ops blocks children content type')
  ) {
    return 'lexical';
  }
  if (
    Array.isArray(input.ops) &&
    hasNone(input, 'blocks root children content type')
  ) {
    for (let i = 0, n = Math.min(input.ops.length, 16); i < n; i++) {
      const op = input.ops[i];
      if (
        !isObj(op) ||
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
    hasNone(input, 'entityMap ops root children content type')
  ) {
    if (!input.blocks.length) {
      return Object.hasOwn(input, 'time') || Object.hasOwn(input, 'version')
        ? 'editorjs'
        : null;
    }
    for (let i = 0, n = Math.min(input.blocks.length, 16); i < n; i++) {
      const b = input.blocks[i];
      if (!isObj(b) || typeof b.type !== 'string' || !isObj(b.data)) {
        return null;
      }
    }
    return 'editorjs';
  }
  return null;
}
