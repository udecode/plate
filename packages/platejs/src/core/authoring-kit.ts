import type { CompiledKit } from './plugins';
import { EditorSchemaValidationError } from './schema';

export function assertAuthoringKit(kit: CompiledKit) {
  for (const entry of kit.pluginsOrdered) {
    const error = entry.schemaDeclaration?.authoringError;
    if (typeof error === 'string') throw new EditorSchemaValidationError(error);
  }
}
