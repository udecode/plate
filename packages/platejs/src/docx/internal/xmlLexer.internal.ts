export const XML_NS = 'http://www.w3.org/XML/1998/namespace';
export const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

type SaxesAttributeNS = {
  local: string;
  name: string;
  prefix: string;
  uri: string;
  value: string;
};

export type SaxesTagNS = {
  attributes: Record<string, SaxesAttributeNS>;
  isSelfClosing: boolean;
  local: string;
  name: string;
  ns: Record<string, string>;
  prefix: string;
  uri: string;
};

export type XmlEventMap = {
  cdata: (value: string) => void;
  closetag: (tag: SaxesTagNS) => void;
  comment: (value: string) => void;
  doctype: (value: string) => void;
  error: (error: Error) => void;
  opentag: (tag: SaxesTagNS) => void;
  processinginstruction: (pi: { body: string; target: string }) => void;
  text: (value: string) => void;
};

export const XML_DECL_BODY_PATTERN =
  /^version\s*=\s*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:\s+encoding\s*=\s*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?$/;

export const isXmlWhitespace = (code: number): boolean =>
  code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;

const isValidXmlChar = (cp: number): boolean =>
  cp === 0x09 ||
  cp === 0x0a ||
  cp === 0x0d ||
  (cp >= 0x20 && cp <= 0xd7_ff) ||
  (cp >= 0xe0_00 && cp <= 0xff_fd) ||
  (cp >= 0x1_00_00 && cp <= 0x10_ff_ff);

const isNcNameStartChar = (cp: number): boolean =>
  (cp >= 0x41 && cp <= 0x5a) ||
  cp === 0x5f ||
  (cp >= 0x61 && cp <= 0x7a) ||
  (cp >= 0xc0 && cp <= 0xd6) ||
  (cp >= 0xd8 && cp <= 0xf6) ||
  (cp >= 0xf8 && cp <= 0x2_ff) ||
  (cp >= 0x3_70 && cp <= 0x3_7d) ||
  (cp >= 0x3_7f && cp <= 0x1f_ff) ||
  (cp >= 0x20_0c && cp <= 0x20_0d) ||
  (cp >= 0x20_70 && cp <= 0x21_8f) ||
  (cp >= 0x2c_00 && cp <= 0x2f_ef) ||
  (cp >= 0x30_01 && cp <= 0xd7_ff) ||
  (cp >= 0xf9_00 && cp <= 0xfd_cf) ||
  (cp >= 0xfd_f0 && cp <= 0xff_fd) ||
  (cp >= 0x1_00_00 && cp <= 0xe_ff_ff);

export const isNameStartChar = (cp: number): boolean =>
  cp === 0x3a || isNcNameStartChar(cp);

export const isNameChar = (cp: number): boolean =>
  isNameStartChar(cp) ||
  cp === 0x2d ||
  cp === 0x2e ||
  (cp >= 0x30 && cp <= 0x39) ||
  cp === 0xb7 ||
  (cp >= 0x03_00 && cp <= 0x03_6f) ||
  (cp >= 0x20_3f && cp <= 0x20_40);

export const normalizeLineEndings = (value: string): string =>
  value.includes('\r')
    ? value.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
    : value;

export const decodeXmlEntities = (
  raw: string,
  normalizeAttrWhitespace: boolean
): string | null => {
  const normalized = normalizeLineEndings(raw);
  if (!normalized.includes('&')) {
    if (!normalizeAttrWhitespace) return normalized;
    return normalized.replaceAll(/[\t\n]/g, ' ');
  }

  let out = '';
  let i = 0;
  const len = normalized.length;

  while (i < len) {
    const ch = normalized.charCodeAt(i);
    if (ch === 0x26) {
      const semi = normalized.indexOf(';', i + 1);
      if (semi === -1 || semi === i + 1) return null;
      const entity = normalized.slice(i + 1, semi);
      if (entity === 'amp') {
        out += '&';
      } else if (entity === 'lt') {
        out += '<';
      } else if (entity === 'gt') {
        out += '>';
      } else if (entity === 'quot') {
        out += '"';
      } else if (entity === 'apos') {
        out += "'";
      } else if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const hex = entity.slice(2);
        if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
        const cp = Number.parseInt(hex, 16);
        if (!Number.isSafeInteger(cp) || !isValidXmlChar(cp)) return null;
        out += String.fromCodePoint(cp);
      } else if (entity.startsWith('#')) {
        const dec = entity.slice(1);
        if (!/^[0-9]+$/.test(dec)) return null;
        const cp = Number.parseInt(dec, 10);
        if (!Number.isSafeInteger(cp) || !isValidXmlChar(cp)) return null;
        out += String.fromCodePoint(cp);
      } else {
        return null;
      }
      i = semi + 1;
    } else if (normalizeAttrWhitespace && (ch === 0x09 || ch === 0x0a)) {
      out += ' ';
      i += 1;
    } else {
      out += normalized[i];
      i += 1;
    }
  }

  return out;
};

export const splitQName = (
  name: string
): { local: string; prefix: string } | null => {
  const colon = name.indexOf(':');
  if (colon === -1) {
    const first = name.codePointAt(0);
    return first !== undefined && isNcNameStartChar(first)
      ? { local: name, prefix: '' }
      : null;
  }
  if (colon === 0 || colon === name.length - 1) return null;
  if (name.includes(':', colon + 1)) return null;
  const prefix = name.slice(0, colon);
  const local = name.slice(colon + 1);
  const prefixFirst = prefix.codePointAt(0);
  const localFirst = local.codePointAt(0);
  if (
    prefixFirst === undefined ||
    !isNcNameStartChar(prefixFirst) ||
    localFirst === undefined ||
    !isNcNameStartChar(localFirst)
  ) {
    return null;
  }
  return { local, prefix };
};

export const validateXmlChars = (xml: string): boolean => {
  for (let i = 0; i < xml.length; i += 1) {
    const code = xml.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      if (i + 1 >= xml.length) return false;
      const low = xml.charCodeAt(i + 1);
      if (low < 0xdc_00 || low > 0xdf_ff) return false;
      i += 1;
      continue;
    }
    if (code >= 0xdc_00 && code <= 0xdf_ff) return false;
    if (!isValidXmlChar(code)) return false;
  }
  return true;
};

export type ResolvedTagAttributes =
  | {
      attributes: Record<string, SaxesAttributeNS>;
      ns: Record<string, string>;
      ok: true;
      uri: string;
    }
  | { error: string; ok: false };

export const resolveTagAttributes = (
  tagName: string,
  tagParts: { local: string; prefix: string },
  rawAttrs: ReadonlyArray<{ name: string; value: string }>,
  parentNs: Record<string, string>
): ResolvedTagAttributes => {
  let ns: Record<string, string> = parentNs;
  let copiedNs = false;
  const ensureNsCopy = () => {
    if (!copiedNs) {
      ns = Object.assign(Object.create(null), parentNs);
      copiedNs = true;
    }
  };

  for (const attr of rawAttrs) {
    if (attr.name === 'xmlns') {
      if (attr.value === XML_NS || attr.value === XMLNS_NS) {
        return { error: 'Illegal default namespace URI.', ok: false };
      }
      ensureNsCopy();
      ns[''] = attr.value;
    } else if (attr.name.startsWith('xmlns:')) {
      const boundPrefix = attr.name.slice(6);
      const boundFirst = boundPrefix.codePointAt(0);
      if (
        !boundPrefix ||
        boundFirst === undefined ||
        !isNcNameStartChar(boundFirst) ||
        boundPrefix.includes(':') ||
        boundPrefix === 'xmlns'
      ) {
        return {
          error: `Invalid namespace declaration "${attr.name}".`,
          ok: false,
        };
      }
      if (
        (boundPrefix === 'xml' && attr.value !== XML_NS) ||
        (boundPrefix !== 'xml' && attr.value === XML_NS) ||
        attr.value === XMLNS_NS ||
        attr.value === ''
      ) {
        return {
          error: `Invalid namespace binding "${attr.name}".`,
          ok: false,
        };
      }
      ensureNsCopy();
      ns[boundPrefix] = attr.value;
    }
  }

  const tagUri = tagParts.prefix ? ns[tagParts.prefix] : ns[''];
  if (tagParts.prefix && tagUri === undefined) {
    return {
      error: `Unbound namespace prefix "${tagParts.prefix}" on <${tagName}>.`,
      ok: false,
    };
  }

  const attributes: Record<string, SaxesAttributeNS> = Object.create(null);
  const seenExpandedAttrs = new Set<string>();
  for (const attr of rawAttrs) {
    if (attr.name === 'xmlns') {
      attributes[attr.name] = {
        local: 'xmlns',
        name: 'xmlns',
        prefix: '',
        uri: XMLNS_NS,
        value: attr.value,
      };
      continue;
    }
    if (attr.name.startsWith('xmlns:')) {
      const boundPrefix = attr.name.slice(6);
      attributes[attr.name] = {
        local: boundPrefix,
        name: attr.name,
        prefix: 'xmlns',
        uri: XMLNS_NS,
        value: attr.value,
      };
      continue;
    }
    const attrParts = splitQName(attr.name);
    if (!attrParts) {
      return {
        error: `Invalid attribute qualified name "${attr.name}".`,
        ok: false,
      };
    }
    const attrUri = attrParts.prefix ? ns[attrParts.prefix] : '';
    if (attrParts.prefix && attrUri === undefined) {
      return {
        error: `Unbound namespace prefix "${attrParts.prefix}" on attribute "${attr.name}".`,
        ok: false,
      };
    }
    const expandedKey = `${attrUri}\0${attrParts.local}`;
    if (seenExpandedAttrs.has(expandedKey)) {
      return {
        error: `Duplicate expanded attribute "${attr.name}" in <${tagName}>.`,
        ok: false,
      };
    }
    seenExpandedAttrs.add(expandedKey);
    attributes[attr.name] = {
      local: attrParts.local,
      name: attr.name,
      prefix: attrParts.prefix,
      uri: attrUri ?? '',
      value: attr.value,
    };
  }

  return { attributes, ns, ok: true, uri: tagUri ?? '' };
};
