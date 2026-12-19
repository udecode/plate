export const XML_DECLARATION =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// XML 1.0 forbids C0 control characters other than tab, LF, and CR, FFFE/FFFF,
// and unpaired UTF-16 surrogates.
const ILLEGAL_XML_CHARS =
  // eslint-disable-next-line no-control-regex -- XML 1.0 forbids these control characters.
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Strip characters that are illegal in XML 1.0 documents. */
export const stripIllegalXmlChars = (value: string): string =>
  value.replace(ILLEGAL_XML_CHARS, '');

/** Strip illegal XML 1.0 characters and escape XML markup delimiters. */
export const escapeXml = (value: string): string =>
  stripIllegalXmlChars(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export type XmlRaw = Readonly<{
  __xmlRaw: true;
  xml: string;
}>;

export type XmlChild = XmlRaw | false | string | null | undefined;

export type XmlAttributes = Readonly<
  Record<string, boolean | number | string | undefined>
>;

/** Wrap pre-serialized XML markup so `el` splices it without escaping. */
export const raw = (xml: string): XmlRaw => ({ __xmlRaw: true, xml });

const isXmlRaw = (value: XmlChild): value is XmlRaw =>
  typeof value === 'object' && value !== null && '__xmlRaw' in value;

const serializeAttributes = (attrs?: XmlAttributes): string => {
  if (!attrs) return '';
  let result = '';

  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    const text = value === true ? '1' : String(value);

    result += ` ${name}="${escapeXml(text)}"`;
  }

  return result;
};

const serializeChild = (child: XmlChild): string => {
  if (child === null || child === undefined || child === false) return '';

  return isXmlRaw(child) ? child.xml : escapeXml(child);
};

/** Join XML children into a single raw fragment. */
const joinXml = (children: readonly XmlChild[]): XmlRaw => {
  let result = '';

  for (const child of children) {
    result += serializeChild(child);
  }

  return raw(result);
};

/** Build a serialized XML element, self-closing when it has no children. */
export const el = (
  name: string,
  attrs?: XmlAttributes,
  children?: readonly XmlChild[] | XmlChild
): XmlRaw => {
  const open = `${name}${serializeAttributes(attrs)}`;

  if (children === undefined || children === null || children === false) {
    return raw(`<${open}/>`);
  }

  const content = Array.isArray(children)
    ? joinXml(children).xml
    : serializeChild(children as XmlChild);

  if (content.length === 0) {
    return raw(`<${open}/>`);
  }

  return raw(`<${open}>${content}</${name}>`);
};

/** Serialize a root XML element with the standard UTF-8 XML declaration. */
export const xmlDocument = (root: XmlRaw): string =>
  `${XML_DECLARATION}${root.xml}`;
