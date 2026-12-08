export const hasBrowserDomParser = (): boolean =>
  typeof DOMParser === 'function';

export const parseBrowserHtmlDocument = (source: string): Document =>
  new DOMParser().parseFromString(source, 'text/html');
