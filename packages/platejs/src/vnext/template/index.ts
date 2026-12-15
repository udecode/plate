import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isSafeObjectKey,
  isTextNode,
} from '../core';

export interface DocumentTemplate {
  readonly id: string;
  readonly name: string;
  readonly requiredSlots?: readonly string[];
  readonly value: DocumentValue;
}

const SLOT_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

function replaceSlots(
  raw: string,
  vars: Readonly<Record<string, string>>
): string {
  return raw.replace(SLOT_RE, (full, key: string) =>
    isSafeObjectKey(key) && Object.hasOwn(vars, key) ? vars[key] : full
  );
}

function substituteNodes(
  nodes: readonly Descendant[],
  vars: Readonly<Record<string, string>>
): Descendant[] {
  return nodes.map((node) => {
    if (isTextNode(node)) {
      const cloned = cloneValue(node);
      return {
        ...cloned,
        text: replaceSlots(cloned.text, vars),
      };
    }
    const cloned = cloneValue(node) as Record<string, unknown>;
    for (const k of Object.keys(cloned)) {
      if (k === 'children' || k === 'type' || !isSafeObjectKey(k)) continue;
      if (typeof cloned[k] === 'string') {
        cloned[k] = replaceSlots(cloned[k], vars);
      }
    }
    cloned.children = substituteNodes(node.children, vars);
    return cloned as unknown as Descendant;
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
    if (
      !isSafeObjectKey(req) ||
      !Object.hasOwn(variables, req) ||
      variables[req].length === 0
    ) {
      throw new Error(`Missing required template variable "${req}"`);
    }
  }
  const cloned = cloneValue(template.value);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (cloned.roots) {
    nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
    for (const rKey of Object.keys(cloned.roots)) {
      if (!isSafeObjectKey(rKey) || !Object.hasOwn(cloned.roots, rKey)) {
        continue;
      }
      nextRoots[rKey] = substituteNodes(cloned.roots[rKey], variables);
    }
  }
  return {
    ...cloned,
    children: substituteNodes(cloned.children, variables),
    meta: {
      ...(cloned.meta ? cloneValue(cloned.meta) : {}),
      templateId: template.id,
    },
    ...(nextRoots ? { roots: nextRoots } : {}),
  };
}
