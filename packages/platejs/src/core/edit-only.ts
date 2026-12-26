import { facet } from './facet';
import { editOnlyFacet } from './facets';
import type { Reader } from './reader';

/** Checks whether `pluginKey`'s `part` is suppressed in read-only views via `editOnlyFacet`. */
export function editOnly(
  source:
    | Reader
    | ReadonlyMap<string, boolean | Readonly<Record<string, unknown>>>
    | undefined,
  pluginKey: string,
  part: string
): boolean {
  if (!source) return false;
  const map =
    source instanceof Map
      ? source
      : '~state' in source
        ? facet(source, editOnlyFacet)
        : undefined;
  const flag = map?.get(pluginKey);
  return (
    flag === true ||
    (flag !== null &&
      typeof flag === 'object' &&
      Reflect.get(flag, part) !== false)
  );
}
