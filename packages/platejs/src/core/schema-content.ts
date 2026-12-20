import { asObject, asString, nonEmptyString } from './plugin-utils';
import { isNonNegativeSafeInt } from './step-validate';
import { type Descendant, type ElementNode, isElementNode } from './types';

export function findElement<T>(
  nodes: readonly Descendant[],
  visit: (node: ElementNode) => T | null
): T | null {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const match = visit(node);
    if (match !== null) return match;
    if (node.children.length) {
      const nested = findElement(node.children, visit);
      if (nested !== null) return nested;
    }
  }
  return null;
}

export const contentLimit = (value: unknown) =>
  isNonNegativeSafeInt(value) ? value : undefined;

export function contentToken(rule: Record<string, unknown>) {
  const { kind } = rule;
  if (kind === 'inline' || kind === 'text') return kind;
  if (kind === 'type' || kind === 'group') return asString(rule[kind]);
  return undefined;
}

export function contentExpression(rule: Record<string, unknown>) {
  if (rule.kind === 'openBlocks') return 'block+';
  if (
    (rule.kind === 'types' || rule.kind === 'elements') &&
    Array.isArray(rule.types)
  ) {
    const types = rule.types.filter(nonEmptyString);
    return types.length ? types.join(' | ') : undefined;
  }
  return contentToken(rule);
}

export function contentPrefix(slots: readonly unknown[], root = false) {
  const prefix = [];
  for (const raw of slots) {
    const slot = asObject(raw);
    if (!slot) continue;
    const element = asObject(slot.element);
    const type =
      nonEmptyString(slot.type) ??
      nonEmptyString(slot.element) ??
      asString(element?.type) ??
      (root ? undefined : asString(element?.key));
    if (!type) continue;
    const properties = Object.freeze({
      ...(root && Array.isArray(slot.properties)
        ? undefined
        : asObject(slot.properties)),
    });
    if (
      root &&
      type === 'heading' &&
      'level' in properties &&
      ![1, 2, 3, 4, 5, 6].includes(Number(properties.level))
    ) {
      throw new Error('Invalid heading level in schema prefix');
    }
    prefix.push(Object.freeze({ properties, type }));
  }
  return Object.freeze(prefix);
}

export function mapElements(
  nodes: readonly Descendant[],
  transform: (node: ElementNode) => ElementNode
): readonly Descendant[] {
  let out: Descendant[] | undefined;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const next = transform(node);
    if (next !== node) (out ??= nodes.slice())[i] = next;
  }
  return out ?? nodes;
}
