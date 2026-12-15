import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isTextNode,
} from '../core';

export interface DocumentTemplate {
  readonly id: string;
  readonly name: string;
  readonly requiredSlots?: readonly string[];
  readonly value: DocumentValue;
}

const SLOT_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

function substituteNodes(
  nodes: readonly Descendant[],
  vars: Readonly<Record<string, string>>
): Descendant[] {
  return nodes.map((node) => {
    if (isTextNode(node)) {
      return {
        ...node,
        text: node.text.replace(SLOT_RE, (full, key: string) =>
          Object.hasOwn(vars, key) ? vars[key] : full
        ),
      };
    }
    return {
      ...cloneValue(node),
      children: substituteNodes(node.children, vars),
    };
  });
}

/**
 * Governed document template instantiation (backs api/pro/registry/governance/template-worker).
 */
export function instantiateTemplate(
  template: DocumentTemplate,
  variables: Readonly<Record<string, string>>
): DocumentValue {
  for (const req of template.requiredSlots ?? []) {
    if (!Object.hasOwn(variables, req) || variables[req].length === 0) {
      throw new Error(`Missing required template variable "${req}"`);
    }
  }
  return {
    ...cloneValue(template.value),
    children: substituteNodes(template.value.children, variables),
    meta: {
      ...template.value.meta,
      templateId: template.id,
    },
  };
}
