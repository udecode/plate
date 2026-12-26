const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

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

type XmlEventMap = {
  cdata: (value: string) => void;
  closetag: (tag: SaxesTagNS) => void;
  comment: (value: string) => void;
  doctype: (value: string) => void;
  error: (error: Error) => void;
  opentag: (tag: SaxesTagNS) => void;
  processinginstruction: (pi: { body: string; target: string }) => void;
  text: (value: string) => void;
};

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

const XML_DECL_BODY_PATTERN =
  /^version\s*=\s*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:\s+encoding\s*=\s*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?$/;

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

/**
 * Pure TypeScript namespace-aware XML 1.0 streaming parser implementing the
 * `SaxesParser({ xmlns: true })` event surface required by Plate DOCX internals.
 */
export class XmlStreamParser {
  position = 0;

  private buffer = '';
  private closed = false;
  private errored = false;
  private readonly listeners: Partial<XmlEventMap> = {};

  on<K extends keyof XmlEventMap>(event: K, handler: XmlEventMap[K]): this {
    this.listeners[event] = handler;
    return this;
  }

  write(chunk: string): this {
    if (this.closed) {
      this.fail('Cannot write after close.');
      return this;
    }
    this.buffer += chunk;
    return this;
  }

  close(): this {
    if (this.closed) return this;
    this.closed = true;
    this.parseAll(this.buffer);
    return this;
  }

  private fail(message: string): void {
    if (this.errored) return;
    this.errored = true;
    const err = new Error(message);
    if (this.listeners.error) {
      this.listeners.error(err);
    } else {
      throw err;
    }
  }

  private parseAll(xml: string): void {
    if (!validateXmlChars(xml)) {
      this.fail('XML contains illegal XML 1.0 characters.');
      return;
    }

    const len = xml.length;
    let pos = 0;
    if (len > 0 && xml.charCodeAt(0) === 0xfe_ff) {
      pos = 1;
    }

    const stack: SaxesTagNS[] = [];
    const baseNs: Record<string, string> = Object.assign(Object.create(null), {
      '': '',
      xml: XML_NS,
      xmlns: XMLNS_NS,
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

    while (pos < len && !this.errored) {
      const lt = xml.indexOf('<', pos);
      if (lt === -1) {
        const trailing = xml.slice(pos);
        pos = len;
        this.position = pos;
        if (stack.length === 0) {
          if (trailing.trim().length > 0) {
            this.fail('Unexpected text outside root element.');
            return;
          }
        } else {
          if (trailing.includes(']]>')) {
            this.fail('Unexpected "]]>" in character data.');
            return;
          }
          const decoded = decodeXmlEntities(trailing, false);
          if (decoded === null) {
            this.fail('Malformed entity reference in text.');
            return;
          }
          if (decoded.length > 0) this.listeners.text?.(decoded);
        }
        break;
      }

      if (lt > pos) {
        const rawText = xml.slice(pos, lt);
        pos = lt;
        this.position = pos;
        if (stack.length === 0) {
          if (rawText.trim().length > 0) {
            this.fail('Unexpected text outside root element.');
            return;
          }
          sawContentBeforeDecl = true;
        } else {
          if (rawText.includes(']]>')) {
            this.fail('Unexpected "]]>" in character data.');
            return;
          }
          const decoded = decodeXmlEntities(rawText, false);
          if (decoded === null) {
            this.fail('Malformed entity reference in text.');
            return;
          }
          if (decoded.length > 0) this.listeners.text?.(decoded);
        }
      }

      if (pos + 1 >= len) {
        this.fail('Unexpected end of XML after "<".');
        return;
      }

      const next = xml.charCodeAt(pos + 1);

      // Processing instruction or XML declaration: <? ... ?>
      if (next === 0x3f) {
        const end = xml.indexOf('?>', pos + 2);
        if (end === -1) {
          this.fail('Unterminated processing instruction.');
          return;
        }
        const piStart = pos + 2;
        pos = piStart;
        const target = readName();
        if (!target || target.includes(':')) {
          this.fail('Invalid processing instruction target.');
          return;
        }
        if (pos < end && !isXmlWhitespace(xml.charCodeAt(pos))) {
          this.fail('Expected whitespace after processing instruction target.');
          return;
        }
        const body = xml.slice(pos, end).trim();
        pos = end + 2;
        this.position = pos;

        if (target.toLowerCase() === 'xml') {
          if (
            target !== 'xml' ||
            sawContentBeforeDecl ||
            sawRoot ||
            stack.length > 0
          ) {
            this.fail('Misplaced or invalid XML declaration.');
            return;
          }
          if (!XML_DECL_BODY_PATTERN.test(body)) {
            this.fail('Invalid XML declaration.');
            return;
          }
          sawContentBeforeDecl = true;
        } else {
          sawContentBeforeDecl = true;
          this.listeners.processinginstruction?.({ body, target });
        }
        continue;
      }

      // Comment, CDATA, or DOCTYPE: <! ... >
      if (next === 0x21) {
        sawContentBeforeDecl = true;
        if (xml.startsWith('<!--', pos)) {
          const end = xml.indexOf('-->', pos + 4);
          if (end === -1) {
            this.fail('Unterminated XML comment.');
            return;
          }
          const content = xml.slice(pos + 4, end);
          if (content.includes('--') || content.endsWith('-')) {
            this.fail('Invalid "--" sequence inside XML comment.');
            return;
          }
          pos = end + 3;
          this.position = pos;
          this.listeners.comment?.(normalizeLineEndings(content));
          continue;
        }

        if (xml.startsWith('<![CDATA[', pos)) {
          if (stack.length === 0) {
            this.fail('CDATA section outside root element.');
            return;
          }
          const end = xml.indexOf(']]>', pos + 9);
          if (end === -1) {
            this.fail('Unterminated CDATA section.');
            return;
          }
          const content = normalizeLineEndings(xml.slice(pos + 9, end));
          pos = end + 3;
          this.position = pos;
          this.listeners.cdata?.(content);
          continue;
        }

        if (xml.startsWith('<!DOCTYPE', pos)) {
          if (stack.length > 0 || sawRoot || sawDoctype) {
            this.fail('Misplaced DOCTYPE declaration.');
            return;
          }
          if (pos + 9 >= len || !isXmlWhitespace(xml.charCodeAt(pos + 9))) {
            this.fail('Malformed DOCTYPE declaration.');
            return;
          }
          sawDoctype = true;
          let depth = 1;
          let inQuote = 0;
          let cursor = pos + 9;
          while (cursor < len && depth > 0) {
            if (inQuote === 0 && xml.startsWith('<!--', cursor)) {
              const commentEnd = xml.indexOf('-->', cursor + 4);
              if (commentEnd === -1) {
                this.fail('Unterminated comment inside DOCTYPE declaration.');
                return;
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
          this.position = pos;
          this.listeners.doctype?.(rawDoctype);
          if (depth !== 0) {
            this.fail('Unterminated DOCTYPE declaration.');
            return;
          }
          continue;
        }

        this.fail('Unsupported or malformed XML markup declaration.');
        return;
      }

      // Closing tag: </name>
      if (next === 0x2f) {
        pos += 2;
        const closeName = readName();
        if (!closeName) {
          this.fail('Invalid closing tag name.');
          return;
        }
        skipWs();
        if (pos >= len || xml.charCodeAt(pos) !== 0x3e) {
          this.fail(`Expected ">" to close </${closeName}>.`);
          return;
        }
        pos += 1;
        this.position = pos;
        const openTag = stack.pop();
        if (!openTag || openTag.name !== closeName) {
          this.fail(
            `Mismatched closing tag </${closeName}> (expected </${openTag?.name ?? 'none'}>).`
          );
          return;
        }
        this.listeners.closetag?.(openTag);
        continue;
      }

      // Opening or self-closing tag: <name ...>
      sawContentBeforeDecl = true;
      if (stack.length === 0 && sawRoot) {
        this.fail('XML document cannot contain multiple root elements.');
        return;
      }
      pos += 1;
      const tagName = readName();
      if (!tagName) {
        this.fail('Invalid opening tag name.');
        return;
      }
      const tagParts = splitQName(tagName);
      if (!tagParts) {
        this.fail(`Invalid qualified tag name "${tagName}".`);
        return;
      }

      const rawAttrs: Array<{ name: string; value: string }> = [];
      const seenRawAttrNames = new Set<string>();
      let isSelfClosing = false;

      for (;;) {
        const wsCount = skipWs();
        if (pos >= len) {
          this.fail(`Unterminated tag <${tagName}>.`);
          return;
        }
        const ch = xml.charCodeAt(pos);
        if (ch === 0x3e) {
          pos += 1;
          break;
        }
        if (ch === 0x2f) {
          if (pos + 1 >= len || xml.charCodeAt(pos + 1) !== 0x3e) {
            this.fail(`Expected "/>" in tag <${tagName}>.`);
            return;
          }
          isSelfClosing = true;
          pos += 2;
          break;
        }
        if (wsCount === 0) {
          this.fail(`Missing whitespace before attribute in <${tagName}>.`);
          return;
        }
        const attrName = readName();
        if (!attrName) {
          this.fail(`Invalid attribute name in <${tagName}>.`);
          return;
        }
        if (seenRawAttrNames.has(attrName)) {
          this.fail(`Duplicate attribute "${attrName}" in <${tagName}>.`);
          return;
        }
        seenRawAttrNames.add(attrName);
        skipWs();
        if (pos >= len || xml.charCodeAt(pos) !== 0x3d) {
          this.fail(`Expected "=" after attribute "${attrName}".`);
          return;
        }
        pos += 1;
        skipWs();
        if (pos >= len) {
          this.fail(`Expected attribute value for "${attrName}".`);
          return;
        }
        const quote = xml.charCodeAt(pos);
        if (quote !== 0x22 && quote !== 0x27) {
          this.fail(`Attribute "${attrName}" value must be quoted.`);
          return;
        }
        pos += 1;
        const valStart = pos;
        const valEnd = xml.indexOf(quote === 0x22 ? '"' : "'", pos);
        if (valEnd === -1) {
          this.fail(`Unterminated attribute "${attrName}" value.`);
          return;
        }
        const rawVal = xml.slice(valStart, valEnd);
        if (rawVal.includes('<')) {
          this.fail(`Unescaped "<" in attribute "${attrName}" value.`);
          return;
        }
        const decodedVal = decodeXmlEntities(rawVal, true);
        if (decodedVal === null) {
          this.fail(`Malformed entity reference in attribute "${attrName}".`);
          return;
        }
        rawAttrs.push({ name: attrName, value: decodedVal });
        pos = valEnd + 1;
      }

      const parentNs = stack.at(-1)?.ns ?? baseNs;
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
            this.fail('Illegal default namespace URI.');
            return;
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
            this.fail(`Invalid namespace declaration "${attr.name}".`);
            return;
          }
          if (
            (boundPrefix === 'xml' && attr.value !== XML_NS) ||
            (boundPrefix !== 'xml' && attr.value === XML_NS) ||
            attr.value === XMLNS_NS ||
            attr.value === ''
          ) {
            this.fail(`Invalid namespace binding "${attr.name}".`);
            return;
          }
          ensureNsCopy();
          ns[boundPrefix] = attr.value;
        }
      }

      const tagUri = tagParts.prefix ? ns[tagParts.prefix] : ns[''];
      if (tagParts.prefix && tagUri === undefined) {
        this.fail(
          `Unbound namespace prefix "${tagParts.prefix}" on <${tagName}>.`
        );
        return;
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
          this.fail(`Invalid attribute qualified name "${attr.name}".`);
          return;
        }
        const attrUri = attrParts.prefix ? ns[attrParts.prefix] : '';
        if (attrParts.prefix && attrUri === undefined) {
          this.fail(
            `Unbound namespace prefix "${attrParts.prefix}" on attribute "${attr.name}".`
          );
          return;
        }
        const expandedKey = `${attrUri}\0${attrParts.local}`;
        if (seenExpandedAttrs.has(expandedKey)) {
          this.fail(
            `Duplicate expanded attribute "${attr.name}" in <${tagName}>.`
          );
          return;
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

      const tag: SaxesTagNS = {
        attributes,
        isSelfClosing,
        local: tagParts.local,
        name: tagName,
        ns,
        prefix: tagParts.prefix,
        uri: tagUri ?? '',
      };

      sawRoot = true;
      this.position = pos;
      this.listeners.opentag?.(tag);
      if (this.errored) return;

      if (isSelfClosing) {
        this.listeners.closetag?.(tag);
      } else {
        stack.push(tag);
      }
    }

    if (!this.errored && (!sawRoot || stack.length > 0)) {
      this.fail(
        stack.length > 0
          ? `Unclosed XML element <${stack.at(-1)?.name}>.`
          : 'XML document has no root element.'
      );
    }
  }
}
