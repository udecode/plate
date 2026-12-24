import type { Editor } from './editor-types';
import { pluginElementType } from './queries/editor';
import { nodeTexts } from './tree';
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
      for (const [text] of nodeTexts(node)) {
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
    targetPlugins = [],
  }: {
    readonly inject?: {
      readonly isBlock?: boolean;
      readonly isElement?: boolean;
      readonly isLeaf?: boolean;
    };
    readonly targetPlugins?: ReadonlyArray<
      string | { readonly key?: string; readonly name?: string }
    >;
  }
) {
  return (node: Descendant): boolean => {
    if (!isElementNode(node)) {
      return !(inject?.isBlock || inject?.isElement || targetPlugins.length);
    }
    if (
      inject?.isLeaf ||
      (inject?.isBlock && editor.state.schema.isInline(node.type))
    ) {
      return false;
    }
    return (
      !targetPlugins.length ||
      targetPlugins.some((t) => {
        const key = typeof t === 'string' ? t : (t.key ?? t.name);
        return (
          Boolean(key) &&
          key !== undefined &&
          editor.state.plugins.pluginKeys.has(key) &&
          pluginElementType(editor, key) === node.type
        );
      })
    );
  };
}
