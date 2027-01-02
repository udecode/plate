import { EdgeError, isPrototypeKey } from '../engine-kit';

/** One step through an XML document. Names come without their namespace prefix. */
export type XmlEvent =
  | Readonly<{ kind: 'close'; name: string }>
  | Readonly<{
      /** Each attribute under its local name, and under its prefixed name when it has one. */
      attrs: Readonly<Record<string, string>>;
      kind: 'open';
      name: string;
      /** Its close event comes next. */
      selfClosing: boolean;
    }>
  | Readonly<{ kind: 'text'; text: string }>;
export type XmlLimits = Readonly<{ maxXmlDepth: number; maxXmlNodes: number }>;

const DEFAULT_LIMITS: XmlLimits = { maxXmlDepth: 64, maxXmlNodes: 200_000 };
const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"',
};
const ENTITY = /&(?:(amp|lt|gt|quot|apos)|#x([\da-f]{1,9})|#(\d{1,10}));/giy;
/** A character that XML 1.0 cannot hold, with the halves of a broken surrogate pair. */
const ILLEGAL = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
const DECLARATION = /<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST)\b/i;
const TAG_NAME = /[^\s/>]+/y;
const ATTRIBUTE = /\s*([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const TAG_END = /\s*(\/?)>/y;

const invalid = (message: string) => new EdgeError('invalid-xml', message);
const blocked = (message: string) => new EdgeError('xml-xxe-blocked', message);
const localName = (name: string) => name.slice(name.indexOf(':') + 1);

/** Only the five entities of XML and numbers of characters. A document cannot bring its own. */
function decode(text: string): string {
  let at = text.indexOf('&');
  if (at < 0) return text;
  let [out, from] = ['', 0];
  while (at >= 0) {
    ENTITY.lastIndex = at;
    const [all, name, hex, decimal] = ENTITY.exec(text) ?? [];
    if (!all) throw invalid('Invalid XML entity reference.');
    const code = Number(hex ? `0x${hex}` : decimal);
    const char =
      name === undefined
        ? code <= 0x10_ff_ff && String.fromCodePoint(code)
        : ENTITIES[name];
    if (!char || char.search(ILLEGAL) >= 0) {
      throw invalid('Invalid XML entity reference.');
    }
    out += text.slice(from, at) + char;
    from = at + all.length;
    at = text.indexOf('&', from);
  }
  return out + text.slice(from);
}

/** Leaves out each character that XML cannot hold in any form. */
export const stripIllegalXml = (text: string): string =>
  text.replaceAll(ILLEGAL, '');
/** Text that XML may hold, for an element or an attribute. */
export const escapeXml = (text: string): string =>
  stripIllegalXml(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

/**
 * Walks an XML document without building a tree. It refuses every declaration and every processing instruction besides
 * `<?xml`, so nothing in the document can name a file, or grow.
 */
export class XmlCursor {
  nodeCount = 0;
  readonly #limits: XmlLimits;
  readonly #open: string[] = [];
  readonly #xml: string;
  #at = 0;
  /** The close event of an element that closes itself. */
  #pending: XmlEvent | null = null;

  constructor(xml: string, limits: XmlLimits = DEFAULT_LIMITS) {
    if (xml.includes('\0')) throw invalid('XML contains NUL byte.');
    if (DECLARATION.test(xml)) {
      throw blocked('XML DTD/ENTITY declarations are forbidden.');
    }
    this.#xml = xml;
    this.#limits = limits;
  }

  /** The next event, or null at the end. Throws an `EdgeError` where the document breaks a rule. */
  next(): XmlEvent | null {
    const pending = this.#pending;
    this.#pending = null;
    if (pending) return pending;
    const xml = this.#xml;
    while (this.#at < xml.length) {
      const from = this.#at;
      const tag = xml.indexOf('<', from);
      if (tag !== from) {
        this.#at = tag === -1 ? xml.length : tag;
        if (!this.#open.length) continue;
        return { kind: 'text', text: decode(xml.slice(from, this.#at)) };
      }
      if (xml.startsWith('<!--', tag)) {
        this.#until('-->', 4, 'comment');
      } else if (xml.startsWith('<![CDATA[', tag)) {
        const text = this.#until(']]>', 9, 'CDATA section');
        if (this.#open.length) return { kind: 'text', text };
      } else if (xml.startsWith('<?', tag)) {
        const body = this.#until('?>', 2, 'processing instruction');
        if (!/^\s*xml(?:\s|$)/i.test(body)) {
          throw blocked('Non-xml processing instruction rejected.');
        }
      } else if (xml.startsWith('<!', tag)) {
        throw blocked('XML declaration block rejected.');
      } else {
        return xml[tag + 1] === '/' ? this.#close() : this.#element();
      }
    }
    if (this.#open.length) {
      throw invalid(`Unclosed XML element: <${this.#open.at(-1)}>.`);
    }
    return null;
  }

  /** Passes a part that starts with `skip` characters, and gives what is in it. */
  #until(end: string, skip: number, name: string): string {
    const from = this.#at + skip;
    const to = this.#xml.indexOf(end, from);
    if (to === -1) throw invalid(`Unterminated XML ${name}.`);
    this.#at = to + end.length;
    return this.#xml.slice(from, to);
  }
  #eat(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.#at;
    const match = pattern.exec(this.#xml);
    if (match) this.#at = pattern.lastIndex;
    return match;
  }
  #close(): XmlEvent {
    const name = localName(this.#until('>', 2, 'closing tag').trim());
    if (this.#open.pop() !== name) {
      throw invalid(`Mismatched XML closing tag: </${name}>.`);
    }
    return { kind: 'close', name };
  }
  #element(): XmlEvent {
    this.#at += 1;
    const raw = this.#eat(TAG_NAME)?.[0];
    if (!raw) throw invalid('Empty XML tag name.');
    const name = localName(raw);
    const attrs: Record<string, string> = Object.create(null);
    let end = this.#eat(TAG_END);
    while (!end) {
      const attribute = this.#eat(ATTRIBUTE);
      if (!attribute) throw invalid('Malformed XML attribute.');
      const [, key, double, single] = attribute;
      const value = decode(double ?? single);
      for (const each of [localName(key), key]) {
        if (!isPrototypeKey(each)) attrs[each] = value;
      }
      end = this.#eat(TAG_END);
    }
    this.nodeCount += 1;
    if (this.nodeCount > this.#limits.maxXmlNodes) {
      throw invalid(
        `XML node count exceeds maxXmlNodes (${this.#limits.maxXmlNodes}).`
      );
    }
    const selfClosing = end[1] === '/';
    if (selfClosing) this.#pending = { kind: 'close', name };
    else if (this.#open.push(name) > this.#limits.maxXmlDepth) {
      throw invalid(
        `XML depth exceeds maxXmlDepth (${this.#limits.maxXmlDepth}).`
      );
    }
    return { attrs, kind: 'open', name, selfClosing };
  }
}
