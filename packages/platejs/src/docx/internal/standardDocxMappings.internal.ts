import { getStandardBlockPropertyDocxMappings } from './standardDocxBlockPropertyMappings.internal';
import { getStandardContainerDocxMappings } from './standardDocxContainerMappings.internal';
import { getStandardInlineDocxMappings } from './standardDocxInlineMappings.internal';
import type { StandardDocxMappingEntry } from './standardDocxMappingHelpers.internal';

export type { StandardDocxMappingEntry };

/**
 * Returns built-in `formats.docx` mappings for a standard Plate plugin key
 * when that plugin is installed and does not supply its own `formats.docx`.
 */
export const getStandardDocxMappingsForPlugin = (
  pluginName: string,
  elementType: string | null
): readonly StandardDocxMappingEntry[] =>
  getStandardInlineDocxMappings(pluginName, elementType) ??
  getStandardBlockPropertyDocxMappings(pluginName, elementType) ??
  getStandardContainerDocxMappings(pluginName, elementType) ??
  [];
