import type { Editor } from '../../core';
import type {
  ListHtmlActivator,
  ListMarkerReader,
} from '../../html/list-shared';

export { num, resolveIndentOptions } from '../../html/list-shared';

export const activateListHtmlIfPresent = (
  ed: Editor,
  resolveMarker?: ListMarkerReader
): (() => void) | undefined => {
  const htmlEntry = ed.kit.pluginsByKey.get('html');
  const contributions = htmlEntry?.handle.spec.contributions;
  if (!Array.isArray(contributions)) return undefined;
  for (const raw of contributions) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as {
      readonly point?: { readonly id?: unknown };
      readonly value?: unknown;
    };
    if (
      entry.point?.id === 'html.list-activator' &&
      typeof entry.value === 'function'
    ) {
      return (entry.value as ListHtmlActivator)(ed, resolveMarker);
    }
  }
  return undefined;
};
