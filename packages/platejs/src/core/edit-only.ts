import type { CompiledPluginEntry } from './plugins';

/** Partial edit-only settings opt individual contributions back into read-only views. */
export function editOnly(
  entry: CompiledPluginEntry | undefined,
  part: string
): boolean {
  const flag = entry?.options.editOnly ?? entry?.handle.spec.editOnly;
  return (
    flag === true ||
    (flag !== null &&
      typeof flag === 'object' &&
      Reflect.get(flag, part) !== false)
  );
}
