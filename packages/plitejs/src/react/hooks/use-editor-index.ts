import type { EditorBucketIndex, EditorIndex, EditorKeyedIndex } from '../..';
import type { EditorSelectorDependency } from '../../core/selector-dependencies';
import { useEditorSelector } from './use-editor-selector';

/**
 * Subscribe to one demand-driven `defineIndex` value (singleton, keyed DAG, or
 * record bucket).
 *
 * Re-renders only when the index's Salsa `changedAt` advances (skipping
 * unrelated edits in O(1) and honoring `equals` early cutoff).
 */
export function useEditorIndex<TValue>(index: EditorIndex<TValue>): TValue;
export function useEditorIndex<TKey extends string | number, TValue>(
  index: EditorKeyedIndex<TKey, TValue>,
  key: NoInfer<TKey>
): TValue;
export function useEditorIndex<TKey extends string | number>(
  index: EditorBucketIndex<TKey>,
  key: NoInfer<TKey>
): readonly string[];
export function useEditorIndex(
  index:
    | EditorBucketIndex<string | number>
    | EditorIndex
    | EditorKeyedIndex<string | number>,
  key?: string | number
): unknown {
  const dependsOn = (
    index.kind === 'singleton' ? index : { index, key }
  ) as EditorSelectorDependency;

  return useEditorSelector(
    (editor) => {
      if (index.kind === 'singleton') {
        return editor.read.index(index);
      }
      if (key === undefined) {
        throw new TypeError(
          `Reading ${index.kind} index "${index.name}" requires a key.`
        );
      }

      return index.kind === 'keyed'
        ? editor.read.index(index, key)
        : editor.read.index(index, key);
    },
    {
      dependsOn,
      equalityFn: Object.is,
    }
  );
}
