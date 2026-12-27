import { facet } from './facet';
import { editOnlyFacet } from './facets';
import { isObj } from './plugin-utils';
import type { Reader } from './read-state';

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
