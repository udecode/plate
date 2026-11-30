import { isElementNode, type JsonNode } from '../tokens';
import type { V4Step } from './types';

export const collectElementIds = (
  nodes: readonly JsonNode[],
  into = new Set<string>()
): Set<string> => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (typeof node.id === 'string' && node.id.length > 0) into.add(node.id);
    collectElementIds(node.children, into);
  }

  return into;
};

export const collectIntroducedIdsOfSteps = (
  steps: readonly V4Step[]
): Set<string> => {
  const ids = new Set<string>();

  for (const step of steps) {
    switch (step.op) {
      case 'insert_node':
      case 'wrap_inline': {
        collectElementIds([step.node], ids);
        break;
      }
      case 'split_node': {
        ids.add(step.newId);
        break;
      }
      default: {
        break;
      }
    }
  }

  return ids;
};

export const touchedIdsOfSteps = (steps: readonly V4Step[]): Set<string> => {
  const ids = new Set<string>();

  for (const step of steps) {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        ids.add(step.target);
        break;
      }
      case 'insert_node': {
        if ('id' in step.to) ids.add(step.to.id);
        collectElementIds([step.node], ids);
        break;
      }
      case 'remove_node':
      case 'set_props': {
        ids.add(step.id);
        break;
      }
      case 'move_node': {
        ids.add(step.id);
        if ('id' in step.to) ids.add(step.to.id);
        break;
      }
      case 'split_node': {
        ids.add(step.id);
        ids.add(step.newId);
        break;
      }
      case 'join_nodes': {
        ids.add(step.source);
        ids.add(step.target);
        break;
      }
      case 'wrap_inline': {
        ids.add(step.target);
        collectElementIds([step.node], ids);
        break;
      }
      case 'unwrap_inline': {
        ids.add(step.id);
        ids.add(step.parent);
        break;
      }
      case 'create_root':
      case 'delete_root':
      case 'set_register': {
        break;
      }
    }
  }

  return ids;
};
