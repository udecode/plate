/** Checks whether the host runtime provides a browser `DOMParser`. */
export const hasDocxDomParser = (): boolean => typeof DOMParser !== 'undefined';

/** Parses a Word clipboard HTML string into a browser DOM `Document`. */
export const parseDocxHtml = (source: string): Document =>
  new DOMParser().parseFromString(source, 'text/html');
