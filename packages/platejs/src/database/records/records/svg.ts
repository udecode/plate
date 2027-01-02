/** Runs escape svg text from `text` within the edge-safe engine. */
export const escapeSvgText = (text: string): string =>
  text
    // oxlint-disable-next-line no-control-regex -- XML allows none of these.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

type Attributes = Readonly<Record<string, number | string>>;
const textOf = (value: number | string) =>
  typeof value === 'string'
    ? escapeSvgText(value)
    : String(Number.isFinite(value) ? Number(value.toFixed(2)) : 0);
/** One SVG element. It escapes the attributes. `body` is markup already. */
export function element(
  name: string,
  attributes: Attributes,
  body = ''
): string {
  const text = Object.entries(attributes)
    .map(([key, value]) => ` ${key}="${textOf(value)}"`)
    .join('');
  return body ? `<${name}${text}>${body}</${name}>` : `<${name}${text}/>`;
}
export const titleOf = (text: string): string =>
  element('title', {}, escapeSvgText(text));
export const label = (
  x: number,
  y: number,
  text: string,
  attributes: Attributes
): string =>
  element(
    'text',
    { x, y, 'font-family': 'system-ui, sans-serif', ...attributes },
    escapeSvgText(text)
  );
/** The image as a whole. Assistive technology reads `title`. */
export const image = (
  width: number,
  height: number,
  title: string,
  body: string
): string =>
  element(
    'svg',
    {
      xmlns: 'http://www.w3.org/2000/svg',
      viewBox: `0 0 ${width} ${height}`,
      width,
      height,
      role: 'img',
      'aria-label': title,
    },
    titleOf(title) + body
  );
