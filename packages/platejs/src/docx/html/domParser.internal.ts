export const parseDocxHtml = (source: string) =>
  new DOMParser().parseFromString(source, 'text/html');
