import { toTrustedHtml } from '../../dom/trusted-html';

const NAME = /^[A-Za-z][\dA-Za-z]{1,31}$/;

let host: HTMLTextAreaElement | undefined;

/** The browser already ships the entity table, so ask it. */
export const namedEntity = (name: string): string | null => {
  if (!NAME.test(name)) return null;
  host ??= document.createElement('textarea');
  host.innerHTML = toTrustedHtml(`&${name};`, document.defaultView);
  const { value } = host;

  // A legacy prefix match such as `&notit;` leaves the semicolon behind.
  return value.endsWith(';') && name !== 'semi' ? null : value;
};
