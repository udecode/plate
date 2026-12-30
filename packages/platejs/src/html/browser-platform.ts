export { toTrustedHtml } from '../dom/trusted-html';

export const htmlInputSlots = {};

export function getHtmlDocument(): Document | undefined {
  return typeof document === 'undefined' ? undefined : document;
}
