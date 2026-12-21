import type { Editor } from './editor-types';
import { NodeApi } from './tree-api';
import { type Descendant, isElementNode } from './types';

/** Choose whether to inspect top-level nodes, text descendants, or both. */
export type FragmentPropMode = 'all' | 'block' | 'text';
/** Select a property or reader, which nodes to inspect, and a fallback for missing values. */
export type GetFragmentPropOptions<TValue = unknown> = {
  defaultValue?: TValue;
  getProp?: (node: Descendant) => TValue | undefined;
  key?: string;
  mode?: FragmentPropMode;
};

/** Read the value shared by a fragment, returning undefined when values disagree. */
export function getFragmentProp<TValue = unknown>(
  nodes: readonly Descendant[],
  {
    defaultValue,
    getProp,
    key,
    mode = 'block',
  }: GetFragmentPropOptions<TValue> = {}
): TValue | undefined {
  if (!nodes.length) return defaultValue;
  const read =
    getProp ??
    ((node: Descendant) =>
      key ? (node[key] as TValue | undefined) : undefined);
  let shared: TValue | undefined;
  const visit = (node: Descendant, strict: boolean): boolean => {
    const value = read(node);
    if (value === undefined && strict) {
      shared = defaultValue;
      return false;
    }
    if (shared !== undefined && value !== undefined && value !== shared) {
      shared = undefined;
      return false;
    }
    shared ??= value;
    return true;
  };
  for (const node of nodes) {
    if (mode !== 'text' && !visit(node, mode === 'block')) return shared;
    if (mode !== 'block') {
      for (const [text] of NodeApi.texts(node)) {
        if (!visit(text, mode === 'text')) return shared;
      }
    }
  }
  return shared;
}

/** Build a predicate for nodes targeted by a plugin's injection rules. */
export function getInjectMatch(
  editor: Editor,
  {
    inject,
    targetPlugins,
  }: Pick<ReturnType<Editor['plugin']>, 'inject' | 'targetPlugins'>
) {
  return (node: Descendant): boolean => {
    if (!isElementNode(node)) {
      return !(inject.isBlock || inject.isElement || targetPlugins.length);
    }
    if (
      inject.isLeaf ||
      (inject.isBlock && editor.kit.schema.isInline(node.type))
    ) {
      return false;
    }
    return (
      !targetPlugins.length ||
      targetPlugins.some(({ name }) => {
        const target = editor.kit.pluginsByKey.get(name);
        return target && (target.elementType ?? target.key) === node.type;
      })
    );
  };
}
