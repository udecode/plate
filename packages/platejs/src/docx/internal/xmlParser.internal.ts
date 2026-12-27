const XML_NS = 'http://www.w3.org/XML/1998/namespace';
export const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';

export type XmlAttribute = {
  local: string;
  name: string;
  prefix: string;
  uri: string;
  value: string;
};

export type XmlTag = {
  attributes: Record<string, XmlAttribute>;
  isSelfClosing: boolean;
  local: string;
  name: string;
  ns: Record<string, string>;
  prefix: string;
  uri: string;
};

type XmlEventMap = {
  cdata: (value: string) => void;
  closetag: (tag: XmlTag, position: number) => void;
  comment: (value: string) => void;
  doctype: (value: string) => void;
  opentag: (tag: XmlTag, position: number) => void;
  processinginstruction: (pi: { body: string; target: string }) => void;
  text: (value: string) => void;
};

const XML_DECL_BODY_PATTERN =
  /^version\s*=\s*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:\s+encoding\s*=\s*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?$/;

const isXmlWhitespace = (code: number): boolean =>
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

const isNameStartChar = (cp: number): boolean =>
  cp === 0x3a || isNcNameStartChar(cp);

const isNameChar = (cp: number): boolean =>
  isNameStartChar(cp) ||
  cp === 0x2d ||
  cp === 0x2e ||
  (cp >= 0x30 && cp <= 0x39) ||
  cp === 0xb7 ||
  (cp >= 0x03_00 && cp <= 0x03_6f) ||
  (cp >= 0x20_3f && cp <= 0x20_40);

const normalizeLineEndings = (value: string): string =>
  value.includes('\r')
    ? value.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
    : value;

const decodeXmlEntities = (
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

const splitQName = (name: string): { local: string; prefix: string } | null => {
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

const validateXmlChars = (xml: string): boolean => {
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

type ResolvedTagAttributes =
  | {
      attributes: Record<string, XmlAttribute>;
      ns: Record<string, string>;
      ok: true;
      uri: string;
    }
  | { error: string; ok: false };

const resolveTagAttributes = (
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
      if (attr.value === XML_NS || attr.value === XMLNS_NAMESPACE) {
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
        attr.value === XMLNS_NAMESPACE ||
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

  const attributes: Record<string, XmlAttribute> = Object.create(null);
  const seenExpandedAttrs = new Set<string>();
  for (const attr of rawAttrs) {
    if (attr.name === 'xmlns') {
      attributes[attr.name] = {
        local: 'xmlns',
        name: 'xmlns',
        prefix: '',
        uri: XMLNS_NAMESPACE,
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
        uri: XMLNS_NAMESPACE,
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

export function scanXml(xml: string, listeners: Partial<XmlEventMap>) {
  if (!validateXmlChars(xml)) {
    throw new Error('XML contains illegal XML 1.0 characters.');
  }

  const len = xml.length;
  let pos = 0;
  if (len > 0 && xml.charCodeAt(0) === 0xfe_ff) {
    pos = 1;
  }

  const stack: XmlTag[] = [];
  const baseNs: Record<string, string> = Object.assign(Object.create(null), {
    '': '',
    xml: XML_NS,
    xmlns: XMLNS_NAMESPACE,
  });
  let sawRoot = false;
  let sawDoctype = false;
  let sawContentBeforeDecl = false;

  const readName = (): string | null => {
    if (pos >= len) return null;
    const start = pos;
    const firstCp = xml.codePointAt(pos);
    if (firstCp === undefined || !isNameStartChar(firstCp)) return null;
    pos += firstCp > 0xff_ff ? 2 : 1;
    while (pos < len) {
      const cp = xml.codePointAt(pos);
      if (cp === undefined || !isNameChar(cp)) break;
      pos += cp > 0xff_ff ? 2 : 1;
    }
    return xml.slice(start, pos);
  };

  const skipWs = (): number => {
    const start = pos;
    while (pos < len && isXmlWhitespace(xml.charCodeAt(pos))) pos += 1;
    return pos - start;
  };

  while (pos < len) {
    const nextTag = xml.indexOf('<', pos);
    const lt = nextTag === -1 ? len : nextTag;
    if (lt > pos) {
      const rawText = xml.slice(pos, lt);
      pos = lt;

      if (stack.length === 0) {
        if (rawText.trim().length > 0) {
          throw new Error('Unexpected text outside root element.');
        }
        sawContentBeforeDecl = true;
      } else {
        if (rawText.includes(']]>')) {
          throw new Error('Unexpected "]]>" in character data.');
        }
        const decoded = decodeXmlEntities(rawText, false);
        if (decoded === null) {
          throw new Error('Malformed entity reference in text.');
        }
        if (decoded.length > 0) listeners.text?.(decoded);
      }
    }

    if (pos === len) break;
    if (pos + 1 >= len) {
      throw new Error('Unexpected end of XML after "<".');
    }

    const next = xml.charCodeAt(pos + 1);

    // Processing instruction or XML declaration: <? ... ?>
    if (next === 0x3f) {
      const end = xml.indexOf('?>', pos + 2);
      if (end === -1) {
        throw new Error('Unterminated processing instruction.');
      }
      const piStart = pos + 2;
      pos = piStart;
      const target = readName();
      if (!target || target.includes(':')) {
        throw new Error('Invalid processing instruction target.');
      }
      if (pos < end && !isXmlWhitespace(xml.charCodeAt(pos))) {
        throw new Error(
          'Expected whitespace after processing instruction target.'
        );
      }
      const body = xml.slice(pos, end).trim();
      pos = end + 2;

      if (target.toLowerCase() === 'xml') {
        if (
          target !== 'xml' ||
          sawContentBeforeDecl ||
          sawRoot ||
          stack.length > 0
        ) {
          throw new Error('Misplaced or invalid XML declaration.');
        }
        if (!XML_DECL_BODY_PATTERN.test(body)) {
          throw new Error('Invalid XML declaration.');
        }
        sawContentBeforeDecl = true;
      } else {
        sawContentBeforeDecl = true;
        listeners.processinginstruction?.({ body, target });
      }
      continue;
    }

    // Comment, CDATA, or DOCTYPE: <! ... >
    if (next === 0x21) {
      sawContentBeforeDecl = true;
      if (xml.startsWith('<!--', pos)) {
        const end = xml.indexOf('-->', pos + 4);
        if (end === -1) {
          throw new Error('Unterminated XML comment.');
        }
        const content = xml.slice(pos + 4, end);
        if (content.includes('--') || content.endsWith('-')) {
          throw new Error('Invalid "--" sequence inside XML comment.');
        }
        pos = end + 3;

        listeners.comment?.(normalizeLineEndings(content));
        continue;
      }

      if (xml.startsWith('<![CDATA[', pos)) {
        if (stack.length === 0) {
          throw new Error('CDATA section outside root element.');
        }
        const end = xml.indexOf(']]>', pos + 9);
        if (end === -1) {
          throw new Error('Unterminated CDATA section.');
        }
        const content = normalizeLineEndings(xml.slice(pos + 9, end));
        pos = end + 3;

        listeners.cdata?.(content);
        continue;
      }

      if (xml.startsWith('<!DOCTYPE', pos)) {
        if (stack.length > 0 || sawRoot || sawDoctype) {
          throw new Error('Misplaced DOCTYPE declaration.');
        }
        if (pos + 9 >= len || !isXmlWhitespace(xml.charCodeAt(pos + 9))) {
          throw new Error('Malformed DOCTYPE declaration.');
        }
        sawDoctype = true;
        let depth = 1;
        let inQuote = 0;
        let cursor = pos + 9;
        while (cursor < len && depth > 0) {
          if (inQuote === 0 && xml.startsWith('<!--', cursor)) {
            const commentEnd = xml.indexOf('-->', cursor + 4);
            if (commentEnd === -1) {
              throw new Error(
                'Unterminated comment inside DOCTYPE declaration.'
              );
            }
            cursor = commentEnd + 3;
            continue;
          }
          const c = xml.charCodeAt(cursor);
          if (inQuote !== 0) {
            if (c === inQuote) inQuote = 0;
          } else if (c === 0x22 || c === 0x27) {
            inQuote = c;
          } else if (c === 0x3c) {
            depth += 1;
          } else if (c === 0x3e) {
            depth -= 1;
          }
          cursor += 1;
        }
        const rawDoctype = xml.slice(pos + 9, Math.max(pos + 9, cursor - 1));
        pos = cursor;

        listeners.doctype?.(rawDoctype);
        if (depth !== 0) {
          throw new Error('Unterminated DOCTYPE declaration.');
        }
        continue;
      }

      throw new Error('Unsupported or malformed XML markup declaration.');
    }

    // Closing tag: </name>
    if (next === 0x2f) {
      pos += 2;
      const closeName = readName();
      if (!closeName) {
        throw new Error('Invalid closing tag name.');
      }
      skipWs();
      if (pos >= len || xml.charCodeAt(pos) !== 0x3e) {
        throw new Error(`Expected ">" to close </${closeName}>.`);
      }
      pos += 1;

      const openTag = stack.pop();
      if (!openTag || openTag.name !== closeName) {
        throw new Error(
          `Mismatched closing tag </${closeName}> (expected </${openTag?.name ?? 'none'}>).`
        );
      }
      listeners.closetag?.(openTag, pos);
      continue;
    }

    // Opening or self-closing tag: <name ...>
    sawContentBeforeDecl = true;
    if (stack.length === 0 && sawRoot) {
      throw new Error('XML document cannot contain multiple root elements.');
    }
    pos += 1;
    const tagName = readName();
    if (!tagName) {
      throw new Error('Invalid opening tag name.');
    }
    const tagParts = splitQName(tagName);
    if (!tagParts) {
      throw new Error(`Invalid qualified tag name "${tagName}".`);
    }

    const rawAttrs: Array<{ name: string; value: string }> = [];
    const seenRawAttrNames = new Set<string>();
    let isSelfClosing = false;

    for (;;) {
      const wsCount = skipWs();
      if (pos >= len) {
        throw new Error(`Unterminated tag <${tagName}>.`);
      }
      const ch = xml.charCodeAt(pos);
      if (ch === 0x3e) {
        pos += 1;
        break;
      }
      if (ch === 0x2f) {
        if (pos + 1 >= len || xml.charCodeAt(pos + 1) !== 0x3e) {
          throw new Error(`Expected "/>" in tag <${tagName}>.`);
        }
        isSelfClosing = true;
        pos += 2;
        break;
      }
      if (wsCount === 0) {
        throw new Error(`Missing whitespace before attribute in <${tagName}>.`);
      }
      const attrName = readName();
      if (!attrName) {
        throw new Error(`Invalid attribute name in <${tagName}>.`);
      }
      if (seenRawAttrNames.has(attrName)) {
        throw new Error(`Duplicate attribute "${attrName}" in <${tagName}>.`);
      }
      seenRawAttrNames.add(attrName);
      skipWs();
      if (pos >= len || xml.charCodeAt(pos) !== 0x3d) {
        throw new Error(`Expected "=" after attribute "${attrName}".`);
      }
      pos += 1;
      skipWs();
      if (pos >= len) {
        throw new Error(`Expected attribute value for "${attrName}".`);
      }
      const quote = xml.charCodeAt(pos);
      if (quote !== 0x22 && quote !== 0x27) {
        throw new Error(`Attribute "${attrName}" value must be quoted.`);
      }
      pos += 1;
      const valStart = pos;
      const valEnd = xml.indexOf(quote === 0x22 ? '"' : "'", pos);
      if (valEnd === -1) {
        throw new Error(`Unterminated attribute "${attrName}" value.`);
      }
      const rawVal = xml.slice(valStart, valEnd);
      if (rawVal.includes('<')) {
        throw new Error(`Unescaped "<" in attribute "${attrName}" value.`);
      }
      const decodedVal = decodeXmlEntities(rawVal, true);
      if (decodedVal === null) {
        throw new Error(
          `Malformed entity reference in attribute "${attrName}".`
        );
      }
      rawAttrs.push({ name: attrName, value: decodedVal });
      pos = valEnd + 1;
    }

    const resolved = resolveTagAttributes(
      tagName,
      tagParts,
      rawAttrs,
      stack.at(-1)?.ns ?? baseNs
    );
    if (!resolved.ok) {
      throw new Error(resolved.error);
    }

    const tag: XmlTag = {
      attributes: resolved.attributes,
      isSelfClosing,
      local: tagParts.local,
      name: tagName,
      ns: resolved.ns,
      prefix: tagParts.prefix,
      uri: resolved.uri,
    };

    sawRoot = true;

    listeners.opentag?.(tag, pos);

    if (isSelfClosing) {
      listeners.closetag?.(tag, pos);
    } else {
      stack.push(tag);
    }
  }

  if (!sawRoot || stack.length > 0) {
    throw new Error(
      stack.length > 0
        ? `Unclosed XML element <${stack.at(-1)?.name}>.`
        : 'XML document has no root element.'
    );
  }
}
