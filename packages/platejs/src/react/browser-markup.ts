import { createBlockElement } from '../dom/create-dom';
import type { renderNodesBatchHtml } from '../dom/html-render';

/** Reconstruct markup for hydration or a browser render-to-string using native DOM specs. */
export const renderViewMarkup: typeof renderNodesBatchHtml = (
  nodes,
  start,
  spec,
  widgets,
  key,
  schema,
  kit,
  readOnly,
  editor
) => {
  const host = document.createElement('div');
  for (const [index, node] of nodes.entries()) {
    host.append(
      createBlockElement(
        document,
        node,
        start + index,
        spec,
        widgets,
        key,
        schema,
        kit,
        undefined,
        readOnly,
        false,
        editor
      )
    );
  }
  return host.innerHTML;
};
