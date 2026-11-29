import type { DocumentChangeJson } from '../../core/change/document-change';
import { isElementNode, type JsonNode } from '../../core/change/tokens';

const MAX_PREVIEW_CHARS = 160;

const collectNodeText = (node: JsonNode, parts: string[]): void => {
  if (!isElementNode(node)) {
    if (node.text.length > 0) parts.push(node.text);

    return;
  }

  for (const child of node.children) {
    collectNodeText(child, parts);
  }
};

const clipPreview = (text: string): string => {
  const collapsed = text.replace(/\s+/g, ' ').trim();

  if (collapsed.length <= MAX_PREVIEW_CHARS) return collapsed;

  return `${collapsed.slice(0, MAX_PREVIEW_CHARS - 1).trimEnd()}...`;
};

/**
 * Extracts a deterministic human-readable excerpt from a kept v4 change's
 * steps, working even when `origin.gap` is true or a conflict occurred.
 */
export const previewOfChange = (change: DocumentChangeJson): string => {
  const { steps } = change;

  if (!steps || steps.length === 0) {
    return change.records ? 'Updated document data' : 'Document edit';
  }

  const inserted: string[] = [];
  let hasDeleteText = false;
  let hasRemoveNode = false;
  let hasFormat = false;
  let hasMove = false;
  let hasProps = false;
  let hasSplitOrJoin = false;
  let hasInlineWrap = false;

  for (const step of steps) {
    switch (step.op) {
      case 'insert_text': {
        if (step.text.length > 0) inserted.push(step.text);
        break;
      }
      case 'insert_node': {
        collectNodeText(step.node, inserted);
        break;
      }
      case 'delete_text': {
        hasDeleteText = true;
        break;
      }
      case 'remove_node': {
        hasRemoveNode = true;
        break;
      }
      case 'format_text': {
        hasFormat = true;
        break;
      }
      case 'move_node': {
        hasMove = true;
        break;
      }
      case 'set_props': {
        hasProps = true;
        break;
      }
      case 'split_node':
      case 'join_nodes': {
        hasSplitOrJoin = true;
        break;
      }
      case 'wrap_inline':
      case 'unwrap_inline': {
        hasInlineWrap = true;
        break;
      }
      default: {
        break;
      }
    }
  }

  if (inserted.length > 0) {
    const excerpt = clipPreview(inserted.join(' '));

    if (excerpt.length > 0) return excerpt;
  }

  if (hasDeleteText) return 'Deleted text';
  if (hasRemoveNode) return 'Removed content';
  if (hasFormat) return 'Formatted text';
  if (hasMove) return 'Moved content';
  if (hasSplitOrJoin) return 'Restructured blocks';
  if (hasInlineWrap) return 'Updated inline formatting';
  if (hasProps) return 'Updated properties';

  return 'Document edit';
};
