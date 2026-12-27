import { BLOCKED_OBJECT_KEYS } from './columns';
import { nullProto } from './encoding';
import {
  resolveTableIoLimits,
  tableIoFailure,
  type TableIoErrorCode,
  type TableIoLimits,
} from './tables';

/** Structured payload carrying `onCloseTag`, `onOpenTag`, `onText` for the edge-safe engine. */
export type SafeXmlHandlers = Readonly<{
  onCloseTag?: (localName: string) => void;
  onOpenTag?: (
    localName: string,
    attrs: Readonly<Record<string, string>>,
    selfClosing: boolean
  ) => void;
  onText?: (text: string) => void;
}>;

/** Discriminated union of 2 safe xml scan result shapes in the edge-safe engine. */
export type SafeXmlScanResult =
  | Readonly<{
      code: TableIoErrorCode;
      message: string;
      ok: false;
    }>
  | Readonly<{
      nodeCount: number;
      ok: true;
    }>;

function isValidXml10CodePoint(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7_ff) ||
    (cp >= 0xe0_00 && cp <= 0xff_fd) ||
    (cp >= 0x1_00_00 && cp <= 0x10_ff_ff)
  );
}

export function stripIllegalXmlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        out += value[i] + value[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc_00 && code <= 0xdf_ff) {
      continue;
    }
    if (isValidXml10CodePoint(code)) {
      out += value[i];
    }
  }
  return out;
}

export function escapeXml(value: string): string {
  const clean = stripIllegalXmlChars(value);
  return clean
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function decodeXmlEntities(text: string): string | null {
  if (!text.includes('&')) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    const amp = text.indexOf('&', i);
    if (amp === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, amp);
    const semi = text.indexOf(';', amp + 1);
    if (semi === -1 || semi - amp > 12) return null;
    const entity = text.slice(amp + 1, semi);
    if (entity === 'amp') out += '&';
    else if (entity === 'lt') out += '<';
    else if (entity === 'gt') out += '>';
    else if (entity === 'quot') out += '"';
    else if (entity === 'apos') out += "'";
    else if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const cp = Number.parseInt(entity.slice(2), 16);
      if (!Number.isFinite(cp) || !isValidXml10CodePoint(cp)) return null;
      out += String.fromCodePoint(cp);
    } else if (entity.startsWith('#')) {
      const cp = Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(cp) || !isValidXml10CodePoint(cp)) return null;
      out += String.fromCodePoint(cp);
    } else {
      return null;
    }
    i = semi + 1;
  }
  return out;
}

function getLocalXmlName(rawName: string): string {
  const colon = rawName.indexOf(':');
  return colon !== -1 ? rawName.slice(colon + 1) : rawName;
}

/** Runs scan safe xml from `xml`, `handlers`, `limitsInput` within the edge-safe engine. */
export function scanSafeXml(
  xml: string,
  handlers: SafeXmlHandlers,
  limitsInput?: TableIoLimits
): SafeXmlScanResult {
  const limits = resolveTableIoLimits(limitsInput);
  if (xml.includes('\0')) {
    return tableIoFailure('tableio-invalid-xml', 'XML contains NUL byte.');
  }
  if (/<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST)\b/i.test(xml)) {
    return tableIoFailure(
      'tableio-xml-xxe-blocked',
      'XML DTD/ENTITY declarations are forbidden.'
    );
  }

  const stack: string[] = [];
  let nodeCount = 0;
  let pos = 0;
  const len = xml.length;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      const tail = xml.slice(pos);
      if (tail.length > 0 && stack.length > 0) {
        const decoded = decodeXmlEntities(tail);
        if (decoded === null) {
          return tableIoFailure(
            'tableio-invalid-xml',
            'Invalid XML entity reference.'
          );
        }
        handlers.onText?.(decoded);
      }
      break;
    }

    if (lt > pos && stack.length > 0) {
      const rawText = xml.slice(pos, lt);
      const decoded = decodeXmlEntities(rawText);
      if (decoded === null) {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Invalid XML entity reference.'
        );
      }
      handlers.onText?.(decoded);
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Unterminated XML comment.'
        );
      }
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Unterminated XML CDATA section.'
        );
      }
      if (stack.length > 0) {
        handlers.onText?.(xml.slice(lt + 9, end));
      }
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Unterminated XML processing instruction.'
        );
      }
      const piBody = xml.slice(lt + 2, end).trimStart();
      if (!/^xml(?:\s|$)/i.test(piBody)) {
        return tableIoFailure(
          'tableio-xml-xxe-blocked',
          'Non-xml processing instruction rejected.'
        );
      }
      pos = end + 2;
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      return tableIoFailure(
        'tableio-xml-xxe-blocked',
        'XML declaration block rejected.'
      );
    }

    // Closing tag.
    if (xml[lt + 1] === '/') {
      const gt = xml.indexOf('>', lt + 2);
      if (gt === -1) {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Unterminated closing XML tag.'
        );
      }
      const rawClose = xml.slice(lt + 2, gt).trim();
      const localClose = getLocalXmlName(rawClose);
      const expected = stack.pop();
      if (!expected || expected !== localClose) {
        return tableIoFailure(
          'tableio-invalid-xml',
          `Mismatched XML closing tag: </${localClose}>.`
        );
      }
      handlers.onCloseTag?.(localClose);
      pos = gt + 1;
      continue;
    }

    // Opening or self-closing tag.
    let cursor = lt + 1;
    while (cursor < len && !/[\s/>]/.test(xml[cursor])) {
      cursor += 1;
    }
    const rawTagName = xml.slice(lt + 1, cursor);
    if (!rawTagName) {
      return tableIoFailure('tableio-invalid-xml', 'Empty XML tag name.');
    }
    const localName = getLocalXmlName(rawTagName);
    const attrs = nullProto<string>();
    let selfClosing = false;

    while (cursor < len) {
      while (cursor < len && /\s/.test(xml[cursor])) cursor += 1;
      if (cursor >= len) {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Unterminated XML opening tag.'
        );
      }
      if (xml[cursor] === '>') {
        cursor += 1;
        break;
      }
      if (xml[cursor] === '/' && xml[cursor + 1] === '>') {
        selfClosing = true;
        cursor += 2;
        break;
      }
      const attrStart = cursor;
      while (cursor < len && !/[\s=/>]/.test(xml[cursor])) cursor += 1;
      const rawAttrName = xml.slice(attrStart, cursor);
      if (!rawAttrName) {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Malformed XML attribute.'
        );
      }
      while (cursor < len && /\s/.test(xml[cursor])) cursor += 1;
      if (xml[cursor] !== '=') {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Missing = in XML attribute.'
        );
      }
      cursor += 1;
      while (cursor < len && /\s/.test(xml[cursor])) cursor += 1;
      const quote = xml[cursor];
      if (quote !== '"' && quote !== "'") {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Unquoted XML attribute value.'
        );
      }
      cursor += 1;
      const valEnd = xml.indexOf(quote, cursor);
      if (valEnd === -1) {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Unterminated XML attribute value.'
        );
      }
      const decodedVal = decodeXmlEntities(xml.slice(cursor, valEnd));
      if (decodedVal === null) {
        return tableIoFailure(
          'tableio-invalid-xml',
          'Invalid entity in XML attribute.'
        );
      }
      const attrLocal = getLocalXmlName(rawAttrName);
      if (!BLOCKED_OBJECT_KEYS.has(attrLocal)) {
        attrs[attrLocal] = decodedVal;
      }
      if (rawAttrName !== attrLocal && !BLOCKED_OBJECT_KEYS.has(rawAttrName)) {
        attrs[rawAttrName] = decodedVal;
      }
      cursor = valEnd + 1;
    }

    nodeCount += 1;
    if (nodeCount > limits.maxXmlNodes) {
      return tableIoFailure(
        'tableio-invalid-xml',
        `XML node count exceeds maxXmlNodes (${String(limits.maxXmlNodes)}).`
      );
    }

    if (!selfClosing) {
      stack.push(localName);
      if (stack.length > limits.maxXmlDepth) {
        return tableIoFailure(
          'tableio-invalid-xml',
          `XML depth exceeds maxXmlDepth (${String(limits.maxXmlDepth)}).`
        );
      }
    }

    handlers.onOpenTag?.(localName, attrs, selfClosing);
    if (selfClosing) {
      handlers.onCloseTag?.(localName);
    }
    pos = cursor;
  }

  if (stack.length > 0) {
    return tableIoFailure(
      'tableio-invalid-xml',
      `Unclosed XML element: <${stack.at(-1) ?? ''}>.`
    );
  }

  return { nodeCount, ok: true };
}
