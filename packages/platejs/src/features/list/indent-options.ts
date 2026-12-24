import { contributionFacet, type Editor, facet } from '../../core';
import type {
  ListHtmlActivator,
  ListMarkerReader,
} from '../../html/list-shared';

export { num, resolveIndentOptions } from '../../html/list-shared';

export const activateListHtmlIfPresent = (
  ed: Editor,
  resolveMarker?: ListMarkerReader
): (() => void) | undefined => {
  for (const entry of facet(ed, contributionFacet)) {
    if (
      entry.id === 'html.list-activator' &&
      typeof entry.value === 'function'
    ) {
      return (entry.value as ListHtmlActivator)(ed, resolveMarker);
    }
  }
  return undefined;
};
