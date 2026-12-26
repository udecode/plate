import type { renderInitialEditableHtml as serverRenderInitialEditableHtml } from './server-markup';

/** Browser builds mount synchronously via `mountEditor`, so initial SSR HTML is skipped. */
export const renderInitialEditableHtml:
  | typeof serverRenderInitialEditableHtml
  | null = null;
