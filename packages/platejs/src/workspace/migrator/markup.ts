import { resolveMigrationLimits } from './policy';
import {
  type MigrationLimits,
  type MigrationXmlEventHandlers,
  type MigrationXmlMode,
  WorkspaceMigrationError,
} from './types';

const XHTML_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: '&',
  apos: "'",
  bull: '\u2022',
  copy: '\u00A9',
  divide: '\u00F7',
  gt: '>',
  hellip: '\u2026',
  laquo: '\u00AB',
  ldquo: '\u201C',
  lsquo: '\u2018',
  lt: '<',
  mdash: '\u2014',
  middot: '\u00B7',
  nbsp: '\u00A0',
  ndash: '\u2013',
  quot: '"',
  raquo: '\u00BB',
  rdquo: '\u201D',
  reg: '\u00AE',
  rsquo: '\u2019',
  times: '\u00D7',
  trade: '\u2122',
});

/** Evaluates decode html xml entities in the workspace migrator and CloudSafe import engine. */
export function decodeHtmlXmlEntities(text: string): string {
  return text.replaceAll(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,16});/g,
    (match, body: string) => {
      if (body.startsWith('#x') || body.startsWith('#X')) {
        const cp = Number.parseInt(body.slice(2), 16);
        if (cp > 0 && cp <= 0x10_ff_ff) return String.fromCodePoint(cp);
        return match;
      }
      if (body.startsWith('#')) {
        const cp = Number.parseInt(body.slice(1), 10);
        if (cp > 0 && cp <= 0x10_ff_ff) return String.fromCodePoint(cp);
        return match;
      }
      const mapped = XHTML_NAMED_ENTITIES[body.toLowerCase()];
      return mapped ?? match;
    }
  );
}

const EVERNOTE_OUTER_DOCTYPE_RE =
  /^<!DOCTYPE\s+en-export\s+SYSTEM\s+["']https?:\/\/xml\.evernote\.com\/pub\/evernote-export[234]?\.dtd["']\s*>$/i;

const EVERNOTE_INNER_DOCTYPE_RE =
  /^<!DOCTYPE\s+en-note\s+SYSTEM\s+["']https?:\/\/xml\.evernote\.com\/pub\/enml2?\.dtd["']\s*>$/i;

function parseXmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe =
    /([A-Za-z_:@][A-Za-z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    const name = m[1];
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = decodeHtmlXmlEntities(val);
  }
  return attrs;
}

/** Evaluates scan migration xml safe in the workspace migrator and CloudSafe import engine. */
export function scanMigrationXmlSafe(
  xml: string,
  handlers: MigrationXmlEventHandlers,
  options?: Readonly<{
    limits?: MigrationLimits;
    mode?: MigrationXmlMode;
  }>
): void {
  const limits = resolveMigrationLimits(options?.limits);
  const mode = options?.mode ?? 'strict';
  if (xml.includes('\u0000')) {
    throw new WorkspaceMigrationError(
      'migration-xml-xxe-blocked',
      'XML payload contains NUL bytes.'
    );
  }

  let i = 0;
  let depth = 0;
  let nodes = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      if (i < len && handlers.onText) {
        handlers.onText(decodeHtmlXmlEntities(xml.slice(i)));
      }
      break;
    }
    if (lt > i && handlers.onText) {
      handlers.onText(decodeHtmlXmlEntities(xml.slice(i, lt)));
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) {
        throw new WorkspaceMigrationError(
          'migration-xml-xxe-blocked',
          'Unterminated CDATA section in XML.'
        );
      }
      const cdata = xml.slice(lt + 9, end);
      if (handlers.onCdata) handlers.onCdata(cdata);
      else if (handlers.onText) handlers.onText(cdata);
      i = end + 3;
      continue;
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      // Find closing '>' outside quotes/brackets to detect internal subsets.
      let pos = lt + 2;
      let sawBracket = false;
      let quote = '';
      while (pos < len) {
        const ch = xml[pos];
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '[') {
          sawBracket = true;
        } else if (ch === '>' && !sawBracket) {
          break;
        } else if (ch === ']' && sawBracket) {
          const nextGt = xml.indexOf('>', pos + 1);
          pos = nextGt === -1 ? len : nextGt;
          break;
        }
        pos += 1;
      }
      const decl = xml.slice(lt, Math.min(len, pos + 1)).trim();
      const upperDecl = decl.toUpperCase();

      if (
        sawBracket ||
        upperDecl.startsWith('<!ENTITY') ||
        upperDecl.startsWith('<!ELEMENT') ||
        upperDecl.startsWith('<!ATTLIST') ||
        upperDecl.startsWith('<!NOTATION')
      ) {
        throw new WorkspaceMigrationError(
          'migration-xml-xxe-blocked',
          'Blocked XML entity/DTD declaration (XXE defense).'
        );
      }
      if (upperDecl.startsWith('<!DOCTYPE')) {
        const allowed =
          (mode === 'enex-outer' && EVERNOTE_OUTER_DOCTYPE_RE.test(decl)) ||
          (mode === 'enex-inner' && EVERNOTE_INNER_DOCTYPE_RE.test(decl));
        if (!allowed) {
          throw new WorkspaceMigrationError(
            'migration-xml-xxe-blocked',
            'Blocked disallowed XML DOCTYPE declaration.'
          );
        }
        i = pos + 1;
        continue;
      }
      throw new WorkspaceMigrationError(
        'migration-xml-xxe-blocked',
        'Blocked unknown XML markup declaration.'
      );
    }

    // Parse tag end respecting attribute quotes
    let end = lt + 1;
    let quote = '';
    while (end < len) {
      const ch = xml[end];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      end += 1;
    }
    if (end >= len) break;

    const inner = xml.slice(lt + 1, end).trim();
    i = end + 1;
    if (inner.length === 0) continue;

    if (inner.startsWith('/')) {
      const closeName = inner.slice(1).trim().split(/\s+/)[0] ?? '';
      depth = Math.max(0, depth - 1);
      handlers.onCloseTag?.(closeName);
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const tagBody = selfClosing ? inner.slice(0, -1).trim() : inner;
    const spaceIdx = tagBody.search(/\s/);
    const tagName = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx);
    const attrStr = spaceIdx === -1 ? '' : tagBody.slice(spaceIdx + 1);

    nodes += 1;
    if (nodes > limits.maxXmlNodes) {
      throw new WorkspaceMigrationError(
        'migration-xml-nodes-exceeded',
        `XML node count exceeded limit (${limits.maxXmlNodes}).`
      );
    }

    if (!selfClosing) {
      depth += 1;
      if (depth > limits.maxXmlDepth) {
        throw new WorkspaceMigrationError(
          'migration-xml-depth-exceeded',
          `XML nesting depth exceeded limit (${limits.maxXmlDepth}).`
        );
      }
    }

    const attrs = attrStr ? parseXmlAttributes(attrStr) : {};
    handlers.onOpenTag?.(tagName, attrs, selfClosing);
    if (selfClosing) {
      handlers.onCloseTag?.(tagName);
    }
  }
}

const HTML_VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const HTML_RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

export function scanMigrationHtmlSafe(
  html: string,
  handlers: MigrationXmlEventHandlers,
  limits?: MigrationLimits
): void {
  const resolved = resolveMigrationLimits(limits);
  if (html.includes('\u0000')) {
    throw new WorkspaceMigrationError(
      'migration-xml-xxe-blocked',
      'HTML payload contains NUL bytes.'
    );
  }
  let i = 0;
  let nodes = 0;
  const len = html.length;
  const openStack: string[] = [];

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (i < len && handlers.onText) {
        handlers.onText(decodeHtmlXmlEntities(html.slice(i)));
      }
      break;
    }
    if (lt > i && handlers.onText) {
      handlers.onText(decodeHtmlXmlEntities(html.slice(i, lt)));
    }

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9);
      if (end === -1) break;
      const cdata = html.slice(lt + 9, end);
      if (handlers.onCdata) handlers.onCdata(cdata);
      else if (handlers.onText) handlers.onText(cdata);
      i = end + 3;
      continue;
    }
    if (html.startsWith('<!', lt)) {
      const gt = html.indexOf('>', lt + 2);
      const decl = html.slice(lt, gt === -1 ? len : gt + 1).trim();
      const upper = decl.toUpperCase();
      if (
        decl.includes('[') ||
        upper.startsWith('<!ENTITY') ||
        upper.startsWith('<!ELEMENT') ||
        upper.startsWith('<!ATTLIST')
      ) {
        throw new WorkspaceMigrationError(
          'migration-xml-xxe-blocked',
          'Blocked XML entity/DTD subset inside HTML document.'
        );
      }
      if (
        upper.startsWith('<!DOCTYPE') &&
        !/^<!DOCTYPE\s+html(?:\s+[^[]*)?>$/i.test(decl)
      ) {
        throw new WorkspaceMigrationError(
          'migration-xml-xxe-blocked',
          'Blocked non-HTML DOCTYPE declaration.'
        );
      }
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    let end = lt + 1;
    let quote = '';
    while (end < len) {
      const ch = html[end];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      end += 1;
    }
    if (end >= len) break;

    const inner = html.slice(lt + 1, end).trim();
    i = end + 1;
    if (inner.length === 0) continue;

    if (inner.startsWith('/')) {
      const closeName = (
        inner.slice(1).trim().split(/\s+/)[0] ?? ''
      ).toLowerCase();
      const idx = openStack.lastIndexOf(closeName);
      if (idx !== -1) {
        while (openStack.length > idx) {
          const popped = openStack.pop();
          if (popped !== undefined) handlers.onCloseTag?.(popped);
        }
      }
      continue;
    }

    const explicitSelfClosing = inner.endsWith('/');
    const tagBody = explicitSelfClosing ? inner.slice(0, -1).trim() : inner;
    const spaceIdx = tagBody.search(/\s/);
    const rawTag = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx);
    const tagName = rawTag.toLowerCase();
    const attrStr = spaceIdx === -1 ? '' : tagBody.slice(spaceIdx + 1);

    nodes += 1;
    if (nodes > resolved.maxXmlNodes) {
      throw new WorkspaceMigrationError(
        'migration-xml-nodes-exceeded',
        `HTML node count exceeded limit (${resolved.maxXmlNodes}).`
      );
    }

    const isVoid = explicitSelfClosing || HTML_VOID_ELEMENTS.has(tagName);
    const attrs = attrStr ? parseXmlAttributes(attrStr) : {};
    handlers.onOpenTag?.(tagName, attrs, isVoid);

    if (HTML_RAW_TEXT_ELEMENTS.has(tagName) && !explicitSelfClosing) {
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'i');
      const rest = html.slice(i);
      const closeMatch = closeRe.exec(rest);
      if (closeMatch) {
        i += closeMatch.index + closeMatch[0].length;
      } else {
        i = len;
      }
      handlers.onCloseTag?.(tagName);
      continue;
    }

    if (isVoid) {
      handlers.onCloseTag?.(tagName);
    } else {
      openStack.push(tagName);
      if (openStack.length > resolved.maxXmlDepth) {
        // Implied-close recovery for unclosed HTML tags like <p> or <li>
        if (
          tagName === 'p' ||
          tagName === 'li' ||
          tagName === 'tr' ||
          tagName === 'td'
        ) {
          const prev = openStack.indexOf(tagName);
          if (prev !== -1 && prev < openStack.length - 1) {
            openStack.splice(prev, 1);
          }
        }
        if (openStack.length > resolved.maxXmlDepth) {
          throw new WorkspaceMigrationError(
            'migration-xml-depth-exceeded',
            `HTML nesting depth exceeded limit (${resolved.maxXmlDepth}).`
          );
        }
      }
    }
  }

  while (openStack.length > 0) {
    const popped = openStack.pop();
    if (popped !== undefined) handlers.onCloseTag?.(popped);
  }
}
