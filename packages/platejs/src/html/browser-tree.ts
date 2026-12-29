import { getHtmlDocument, toTrustedHtml } from '#html-platform-source';

import type { HtmlTreeReader } from './tree';

/** Parses with the browser's own parser, in a page that runs and loads nothing. */
export const readBrowserTree: HtmlTreeReader = (source, kind) => {
  const host = getHtmlDocument();
  if (!host) throw new Error('HTML DOM adapter must provide a document.');
  const view = host.defaultView;
  const html = toTrustedHtml(source, view);
  if (kind === 'document' && view) {
    return {
      document: new view.DOMParser().parseFromString(html, 'text/html'),
    };
  }
  const page = host.implementation.createHTMLDocument('');
  const template = page.createElement('template');
  template.innerHTML = html;
  page.body.replaceChildren(template.content);
  return { document: page };
};
