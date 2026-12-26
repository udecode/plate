import { getFacetByName } from './plugin-core';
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
        ? getFacetByName<
            ReadonlyMap<string, boolean | Readonly<Record<string, unknown>>>
          >(source['~state'].plugins, 'platejs:editOnly')
        : undefined;
  const flag = map?.get(pluginKey);
  return (
    flag === true ||
    (flag !== null &&
      typeof flag === 'object' &&
      Reflect.get(flag, part) !== false)
  );
}
