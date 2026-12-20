export function getHtmlDocument(): Document | undefined {
  return typeof document === 'undefined' ? undefined : document;
}
