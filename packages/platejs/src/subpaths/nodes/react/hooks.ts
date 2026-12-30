import {
  blocksIn,
  type ElementNode,
  elementOf,
  type NodeJSON,
  nodeOf,
  selectionOf,
} from '../../../core';
import { useEditorSelector, useNodeKey } from '../../../react/selectors';

/** Default slot name used when mounting an element's nested child content root. */
export const DEFAULT_CHILD_ROOT_SLOT = 'default';

/** Computes a shared property value across all blocks intersecting the current selection. */
export function useSelectionFragmentProp<T>(options: {
  readonly defaultValue?: T;
  readonly getProp: (node: NodeJSON) => T | undefined;
}): T | undefined {
  return useEditorSelector(
    (editor) => {
      const blocks = blocksIn(editor);
      if (blocks.length > 0) {
        let matched = false;
        let shared: T | undefined;
        for (const block of blocks) {
          const val = options.getProp(block.node);
          if (!matched) {
            matched = true;
            shared = val;
          } else if (!Object.is(shared, val)) {
            return options.defaultValue;
          }
        }
        return matched
          ? (shared ?? options.defaultValue)
          : options.defaultValue;
      }

      const sel = selectionOf(editor);
      if (sel?.kind === 'node' && sel.keys.length > 0) {
        let matched = false;
        let shared: T | undefined;
        for (const key of sel.keys) {
          const node = nodeOf(editor, key);
          if (!node) continue;
          const val = options.getProp(node);
          if (!matched) {
            matched = true;
            shared = val;
          } else if (!Object.is(shared, val)) {
            return options.defaultValue;
          }
        }
        return matched
          ? (shared ?? options.defaultValue)
          : options.defaultValue;
      }

      return options.defaultValue;
    },
    { dependsOn: ['document', 'selection', 'configuration'] }
  );
}

/** Subscribes to a derived slice of the current element node with equality checking. */
export function useElementSelector<T>(
  selector: (element: ElementNode) => T,
  options?: { readonly equalityFn?: (next: T, previous: T) => boolean }
): T {
  const key = useNodeKey();
  return useEditorSelector(
    (editor) => {
      const block = elementOf(editor, key);
      if (!block) {
        throw new Error(
          'useElementSelector() must be used inside a mounted element renderer.'
        );
      }
      return selector(block.node);
    },
    {
      dependsOn: [key],
      equalityFn: options?.equalityFn,
    }
  );
}
