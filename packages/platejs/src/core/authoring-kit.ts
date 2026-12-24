import { schemaFacet } from './facets';
import type { CompiledPlugins } from './plugin-core';
import { isObj } from './plugin-utils';
import { EditorSchemaValidationError } from './schema';

export function assertAuthoringPlugins(plugins: CompiledPlugins) {
  const targetType = (ref: unknown): string | undefined => {
    const k =
      typeof ref === 'string'
        ? ref
        : isObj(ref) && typeof ref.key === 'string'
          ? ref.key
          : undefined;
    return k && plugins.pluginKeys.has(k) ? k : undefined;
  };
  const pluginCtx = {
    plugins: {
      blockContent: () => ({}),
      elementType: targetType,
      has: (ref: unknown) => targetType(ref) !== undefined,
      inlineContent: () => ({}),
      options: (ref: unknown) => {
        const k = targetType(ref);
        return k ? plugins.pluginOptions.get(k) : undefined;
      },
      targetType,
      type: targetType,
      types: (refs?: readonly unknown[]) =>
        (refs ?? [])
          .map(targetType)
          .filter((t): t is string => t !== undefined),
    },
    targetElementTypes: [],
  };
  for (const item of plugins.getFacet(schemaFacet) as ReadonlyArray<
    Record<string, unknown>
  >) {
    let error = item.authoringError;
    if (typeof error !== 'string' && item.kind === 'raw') {
      let declared: unknown = item.schema;
      if (typeof declared === 'function') {
        try {
          declared = (declared as (ctx: unknown) => unknown)(pluginCtx);
        } catch {
          declared = undefined;
        }
      }
      if (isObj(declared)) error = declared.authoringError;
    }
    if (typeof error === 'string') throw new EditorSchemaValidationError(error);
  }
}
