import {
  type LossFidelityEntry,
  type MigrationLimits,
  type MigrationXmlEventHandlers,
  type MigrationXmlMode,
  type QuarantineFinding,
  WorkspaceMigrationError,
  stripControlChars,
} from './migrator-01';
import { resolveMigrationLimits } from './migrator-02';
import {
  EVERNOTE_INNER_DOCTYPE_RE,
  EVERNOTE_OUTER_DOCTYPE_RE,
  decodeHtmlXmlEntities,
  parseXmlAttributes,
} from './migrator-04';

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

// URL / SSRF Classification, Code-Aware XSS Sanitization, CWE-1236 & DLP

const SAFE_URL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/** Evaluates normalize url for check in the workspace migrator and CloudSafe import engine. */
export function normalizeUrlForCheck(rawUrl: string): string {
  const decoded = decodeHtmlXmlEntities(rawUrl);
  return stripControlChars(decoded).replaceAll(' ', '').trim();
}

/** Evaluates is private or blocked host literal in the workspace migrator and CloudSafe import engine. */
export function isPrivateOrBlockedHostLiteral(host: string): boolean {
  const lower = host.trim().toLowerCase().replace(/\.+$/, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal' ||
    lower === 'instance-data'
  ) {
    return true;
  }
  const bare =
    lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
  // IPv6 loopback, link-local, ULA, IPv4-mapped
  if (bare.includes(':')) {
    if (
      bare === '::1' ||
      bare === '::' ||
      bare.startsWith('fe80:') ||
      bare.startsWith('fc') ||
      bare.startsWith('fd') ||
      bare.startsWith('::ffff:')
    ) {
      return true;
    }
    return false;
  }
  // IPv4 decimal / hex / octal / integer literal checks
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(bare)) return true;
  const parts = bare.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    const octets = parts.map((p) => Number.parseInt(p, 10));
    if (octets.some((o) => o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  return false;
}

/** Structured url safety check contract in the workspace migrator and CloudSafe import engine. */
export type UrlSafetyCheck = Readonly<{
  kind: 'allowed' | 'blocked-scheme' | 'blocked-ssrf' | 'relative';
  normalized: string;
}>;

/** Evaluates classify url safety in the workspace migrator and CloudSafe import engine. */
export function classifyUrlSafety(rawUrl: string): UrlSafetyCheck {
  const normalized = normalizeUrlForCheck(rawUrl);
  if (normalized.length === 0) {
    return { kind: 'relative', normalized: '' };
  }
  if (normalized.startsWith('//')) {
    return { kind: 'blocked-scheme', normalized };
  }
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/.exec(normalized);
  if (!schemeMatch) {
    return { kind: 'relative', normalized };
  }
  const scheme = schemeMatch[1].toLowerCase();
  if (!SAFE_URL_SCHEMES.has(scheme)) {
    return { kind: 'blocked-scheme', normalized };
  }
  if (scheme === 'mailto:') {
    return { kind: 'allowed', normalized };
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.username || parsed.password) {
      return { kind: 'blocked-ssrf', normalized };
    }
    if (isPrivateOrBlockedHostLiteral(parsed.hostname)) {
      return { kind: 'blocked-ssrf', normalized };
    }
    return { kind: 'allowed', normalized };
  } catch {
    return { kind: 'blocked-scheme', normalized };
  }
}

/**
 * Splits Markdown into alternating prose and code-fence/inline-code segments
 * so XSS stripping and [[wikilink]] rewriting never corrupt code blocks.
 */
export function mapMarkdownProseOnly(
  markdown: string,
  transformProse: (prose: string) => string
): string {
  const lines = markdown.split('\n');
  const outLines: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker.startsWith(fenceChar) && marker.length >= fenceLen) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      outLines.push(line);
      continue;
    }
    if (inFence) {
      outLines.push(line);
      continue;
    }

    // Split line by inline backtick spans
    let result = '';
    let i = 0;
    let proseStart = 0;
    while (i < line.length) {
      if (line[i] === '`') {
        let tickEnd = i;
        while (tickEnd < line.length && line[tickEnd] === '`') tickEnd += 1;
        const tickCount = tickEnd - i;
        const closing = line.indexOf('`'.repeat(tickCount), tickEnd);
        if (closing !== -1) {
          if (i > proseStart) {
            result += transformProse(line.slice(proseStart, i));
          }
          result += line.slice(i, closing + tickCount);
          i = closing + tickCount;
          proseStart = i;
          continue;
        }
        i = tickEnd;
        continue;
      }
      i += 1;
    }
    if (proseStart < line.length) {
      result += transformProse(line.slice(proseStart));
    }
    outLines.push(result);
  }
  return outLines.join('\n');
}

export function escapeMarkdownTextFromHtml(text: string): string {
  return text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function sanitizeMarkdownXssAndLinks(
  markdown: string,
  sourcePath: string,
  quarantine: QuarantineFinding[],
  ledger: LossFidelityEntry[],
  externalUrls: Set<string>
): string {
  let xssCount = 0;
  let ssrfCount = 0;

  const cleaned = mapMarkdownProseOnly(markdown, (prose) => {
    let next = prose;

    // Strip active HTML tags (<script>, <iframe>, <object>, <embed>, <svg>, <math>, <style>, <meta http-equiv="refresh">)
    next = next.replaceAll(
      /<(script|iframe|object|embed|svg|math|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
      () => {
        xssCount += 1;
        return '';
      }
    );
    next = next.replaceAll(
      /<(script|iframe|object|embed|svg|math|style|meta)\b[^>]*\/?>/gi,
      () => {
        xssCount += 1;
        return '';
      }
    );
    // Strip inline event handlers & dangerous HTML tags carrying on* attributes
    next = next.replaceAll(/<[a-zA-Z][^>]*\bon[a-zA-Z]+\s*=[^>]*>/gi, () => {
      xssCount += 1;
      return '';
    });
    // Strip angle-bracket autolinks with dangerous schemes (<javascript:...>)
    next = next.replaceAll(
      /<([a-zA-Z][a-zA-Z0-9+.-]*:[^>\s]+)>/g,
      (m, url: string) => {
        const check = classifyUrlSafety(url);
        if (check.kind === 'blocked-scheme') {
          xssCount += 1;
          return '';
        }
        if (check.kind === 'blocked-ssrf') {
          ssrfCount += 1;
          return '';
        }
        return m;
      }
    );

    // Validate Markdown links and images [label](url) / ![alt](url)
    next = next.replaceAll(
      /(!?\[[^\]]*\])\((<[^>]+>|[^)\s]+(?:\s+"[^"]*")?)\)/g,
      (full, labelPart: string, rawTarget: string) => {
        const stripped =
          rawTarget.startsWith('<') && rawTarget.endsWith('>')
            ? rawTarget.slice(1, -1)
            : rawTarget.replace(/\s+"[^"]*"$/, '');
        const check = classifyUrlSafety(stripped);
        if (check.kind === 'blocked-scheme') {
          xssCount += 1;
          return labelPart.startsWith('!') ? '' : labelPart.slice(1, -1);
        }
        if (check.kind === 'blocked-ssrf') {
          ssrfCount += 1;
          return labelPart.startsWith('!') ? '' : labelPart.slice(1, -1);
        }
        if (
          labelPart.startsWith('!') &&
          check.kind === 'allowed' &&
          (check.normalized.startsWith('http://') ||
            check.normalized.startsWith('https://'))
        ) {
          externalUrls.add(check.normalized);
        }
        return full;
      }
    );

    // Validate Markdown reference link definitions: [id]: javascript:...
    next = next.replaceAll(
      /^([ \t]{0,3}\[[^\]]+\]:[ \t]*)(<[^>]+>|\S+)/gm,
      (full, prefix: string, rawTarget: string) => {
        const stripped =
          rawTarget.startsWith('<') && rawTarget.endsWith('>')
            ? rawTarget.slice(1, -1)
            : rawTarget;
        const check = classifyUrlSafety(stripped);
        if (check.kind === 'blocked-scheme') {
          xssCount += 1;
          return `${prefix}#blocked-unsafe-url`;
        }
        if (check.kind === 'blocked-ssrf') {
          ssrfCount += 1;
          return `${prefix}#blocked-ssrf-url`;
        }
        return full;
      }
    );

    return next;
  });

  if (xssCount > 0) {
    quarantine.push({
      action: 'stripped',
      category: 'xss',
      code: 'migration-xss-stripped',
      count: xssCount,
      sourcePath,
    });
    ledger.push({
      category: 'security',
      code: 'migration-xss-stripped',
      detail: `Stripped ${xssCount} active script, event handler, or disallowed URL scheme payload(s).`,
      severity: 'quarantined',
      sourcePath,
    });
  }
  if (ssrfCount > 0) {
    quarantine.push({
      action: 'stripped',
      category: 'ssrf',
      code: 'migration-ssrf-url-blocked',
      count: ssrfCount,
      sourcePath,
    });
    ledger.push({
      category: 'security',
      code: 'migration-ssrf-url-blocked',
      detail: `Blocked ${ssrfCount} private, loopback, or metadata remote URL(s).`,
      severity: 'quarantined',
      sourcePath,
    });
  }
  return cleaned;
}

// Smart CWE-1236 / DDE detection preserving legitimate negative numbers (-5), phone numbers (+1 555 0100), and @handles
export const FULLWIDTH_FORMULA_LEAD_MAP: Readonly<Record<string, string>> =
  Object.freeze({
    '\uFF0B': '+',
    '\uFF0D': '-',
    '\uFF1D': '=',
    '\uFF20': '@',
  });
