import { EDITOR_INTERNALS } from './commit-pipeline';
import type { Editor } from './editor-types';
import { facet } from './facet';
import { editOnlyFacet } from './facets';
import { isObj } from './plugin-utils';
import type { Reader } from './reader';

/** Plugin surface gated by `editOnlyFacet` in read-only views. */
export type EditOnlyPart =
  | 'component'
  | 'decorate'
  | 'handlers'
  | 'inject'
  | 'render'
  | 'slots';
/** Per-plugin read-only suppression policy for `editOnlyFacet`. */
export type EditOnlyPolicy = boolean | Partial<Record<EditOnlyPart, boolean>>;

/** Checks whether `pluginKey`'s `part` is suppressed in read-only views via `editOnlyFacet`. */
export const editOnly = (
  source: Reader | ReadonlyMap<string, EditOnlyPolicy> | undefined,
  pluginKey: string,
  part: EditOnlyPart
): boolean => {
  const flag = (
    source instanceof Map
      ? source
      : source && '~state' in source
        ? facet(source, editOnlyFacet)
        : undefined
  )?.get(pluginKey);
  return (
    flag === true ||
    (isObj(flag) &&
      (flag as Partial<Record<EditOnlyPart, boolean>>)[part] !== false)
  );
};

/** Returns whether interactive shortcuts and edit-only DOM handlers are suppressed on `editor`. */
export const isViewEventsReadOnly = (
  editor: Editor | null | undefined,
  readOnly?: boolean
): boolean => {
  if (readOnly || editor?.state.readOnly) return true;
  const v = editor && EDITOR_INTERNALS.get(editor);
  return Boolean(
    v?.getActiveProjectionMode?.() ||
    v
      ?.getViewScopeChain?.()
      .some(
        ({ lens }) =>
          (lens?.definition as { blocks?: { readOnly?: unknown } } | undefined)
            ?.blocks?.readOnly === true
      )
  );
};
