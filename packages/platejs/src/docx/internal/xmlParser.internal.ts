import {
  decodeXmlEntities,
  isNameChar,
  isNameStartChar,
  isXmlWhitespace,
  normalizeLineEndings,
  resolveTagAttributes,
  splitQName,
  validateXmlChars,
  XML_DECL_BODY_PATTERN,
  XML_NS,
  XMLNS_NS,
  type SaxesTagNS,
  type XmlEventMap,
} from './xmlLexer.internal';

export type { SaxesTagNS };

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

      const resolved = resolveTagAttributes(
        tagName,
        tagParts,
        rawAttrs,
        stack.at(-1)?.ns ?? baseNs
      );
      if (!resolved.ok) {
        this.fail(resolved.error);
        return;
      }

      const tag: SaxesTagNS = {
        attributes: resolved.attributes,
        isSelfClosing,
        local: tagParts.local,
        name: tagName,
        ns: resolved.ns,
        prefix: tagParts.prefix,
        uri: resolved.uri,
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
