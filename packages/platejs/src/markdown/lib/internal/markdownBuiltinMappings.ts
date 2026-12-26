import { registerCalloutAndContainerMappings } from './builtinMappings/calloutAndContainers';
import { registerCoreAndBlockMappings } from './builtinMappings/coreAndBlocks';
import {
  collectCustomPluginMappings,
  createMappingCollector,
} from './builtinMappings/helpers';
import { registerImageMappings } from './builtinMappings/image';
import { registerLinksAndRefsMappings } from './builtinMappings/linksAndRefs';
import { registerMediaAndDetailsMappings } from './builtinMappings/mediaAndDetails';
import { registerTableMappings } from './builtinMappings/table';
import type { CompiledMarkdownHost } from './markdownHost';
import type { MarkdownMappingContribution } from './markdownNodeMapping';

/**
 * Synthesize the complete set of Plate Markdown node/mark mappings for all
 * plugins installed in `host`.
 */
export const collectPlateMarkdownMappings = (
  host: CompiledMarkdownHost
): MarkdownMappingContribution[] => {
  const collector = createMappingCollector(host);

  registerCoreAndBlockMappings(collector);
  registerCalloutAndContainerMappings(collector);
  registerImageMappings(collector);
  registerMediaAndDetailsMappings(collector);
  registerLinksAndRefsMappings(collector);
  registerTableMappings(collector);

  const builtinOwners = new Set(collector.contributions.map((c) => c.owner));
  collector.contributions.push(
    ...collectCustomPluginMappings(host, builtinOwners)
  );

  return collector.contributions;
};
