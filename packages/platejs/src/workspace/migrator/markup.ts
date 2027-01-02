import { resolveMigrationLimits } from './policy';
import {
  type MigrationErrorCode,
  type MigrationLimits,
  WorkspaceMigrationError,
} from './types';

const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['apos', "'"],
  ['bull', '\u2022'],
  ['copy', '\u00A9'],
  ['divide', '\u00F7'],
  ['gt', '>'],
  ['hellip', '\u2026'],
  ['laquo', '\u00AB'],
  ['ldquo', '\u201C'],
  ['lsquo', '\u2018'],
  ['lt', '<'],
  ['mdash', '\u2014'],
  ['middot', '\u00B7'],
  ['nbsp', '\u00A0'],
  ['ndash', '\u2013'],
  ['quot', '"'],
  ['raquo', '\u00BB'],
  ['rdquo', '\u201D'],
  ['reg', '\u00AE'],
  ['rsquo', '\u2019'],
  ['times', '\u00D7'],
  ['trade', '\u2122'],
]);
const ENTITY = /&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z][a-z\d]{1,16}));/gi;

/** Puts characters in place of their entities. An entity that it does not know stays as it is. */
export const decodeHtmlXmlEntities = (text: string): string =>
  text.replaceAll(
    ENTITY,
    (all, hex?: string, decimal?: string, name?: string) => {
      if (name) return NAMED_ENTITIES.get(name.toLowerCase()) ?? all;
      const code = Number(hex ? `0x${hex}` : decimal);
      return code > 0 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : all;
    }
  );

/** `enex-outer` is the export of Evernote, and `enex-inner` the note inside. Each may name one DTD, which nobody loads. */
export type MarkupMode = 'enex-inner' | 'enex-outer' | 'html' | 'strict';
export type MarkupAttributes = Readonly<Record<string, string>>;
export type MarkupHandlers = Readonly<{
  /** Without it, CDATA goes to `onText`. */
  onCdata?: (text: string) => void;
  onCloseTag?: (tag: string) => void;
  onOpenTag?: (tag: string, attrs: MarkupAttributes) => void;
  onText?: (text: string) => void;
}>;

const EVERNOTE_OUTER_DOCTYPE_RE =
  /^<!DOCTYPE\s+en-export\s+SYSTEM\s+["']https?:\/\/xml\.evernote\.com\/pub\/evernote-export[234]?\.dtd["']\s*>$/i;
const EVERNOTE_INNER_DOCTYPE_RE =
  /^<!DOCTYPE\s+en-note\s+SYSTEM\s+["']https?:\/\/xml\.evernote\.com\/pub\/enml2?\.dtd["']\s*>$/i;
const ALLOWED_DECLARATIONS: Readonly<Record<MarkupMode, RegExp | null>> = {
  'enex-inner': EVERNOTE_INNER_DOCTYPE_RE,
  'enex-outer': EVERNOTE_OUTER_DOCTYPE_RE,
  // HTML has other declarations too, which say nothing. Only a DTD is dangerous.
  html: /^<!DOCTYPE\s+html(?:\s+[^[]*)?>$|^<!(?!DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)[^[]*$/i,
  strict: null,
};
const HTML_VOID =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
/** HTML lets people leave out the end of these. */
const HTML_OPTIONAL_END = /^(?:li|p|td|tr)$/;
/** Tags whose end is the end of a line. */
export const LINE_TAG = /^(?:div|h[1-6]|li|p|tr)$/i;
const ATTRIBUTE =
  /([a-z_:@][\w.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;

const refuse = (code: MigrationErrorCode, message: string) =>
  new WorkspaceMigrationError(code, message);
const block = (message: string) => refuse('migration-xml-xxe-blocked', message);

/** Where a tag ends. A `>` inside of quotes does not count. */
function findTagEnd(source: string, from: number): number {
  for (let at = from; at < source.length; at += 1) {
    const char = source[at];
    if (char === '>') return at;
    if (char !== '"' && char !== "'") continue;
    at = source.indexOf(char, at + 1);
    if (at < 0) return -1;
  }
  return -1;
}
function readAttributes(text: string): MarkupAttributes {
  const attrs: Record<string, string> = {};
  for (const [, name, double, single, bare] of text.matchAll(ATTRIBUTE)) {
    attrs[name] = decodeHtmlXmlEntities(double ?? single ?? bare ?? '');
  }
  return attrs;
}

/**
 * Walks XML or HTML that a person exported, and forgives tags that do not match. Each open tag gets one close event. It
 * refuses every declaration that could define an entity or load a file.
 */
export function scanMigrationXmlSafe(
  source: string,
  handlers: MarkupHandlers,
  {
    limits: given,
    mode = 'strict',
  }: Readonly<{ limits?: MigrationLimits; mode?: MarkupMode }> = {}
): void {
  const limits = resolveMigrationLimits(given);
  const isHtml = mode === 'html';
  if (source.includes('\0')) throw block('The markup has a NUL character.');
  const open: string[] = [];
  let [at, nodes] = [0, 0];

  const closeFrom = (index: number) => {
    for (const tag of open.splice(index).reverse()) handlers.onCloseTag?.(tag);
  };
  /** Passes a part, and gives what is in it, or null when it does not end. */
  const until = (start: string, end: string): string | null => {
    const from = at + start.length;
    const to = source.indexOf(end, from);
    at = to === -1 ? source.length : to + end.length;
    return to === -1 ? null : source.slice(from, to);
  };
  const element = (inner: string) => {
    const isClosing = inner.startsWith('/');
    const isEmpty = !isClosing && inner.endsWith('/');
    const body = inner
      .slice(Number(isClosing), isEmpty ? -1 : undefined)
      .trim();
    const space = body.search(/\s|$/);
    const raw = body.slice(0, space);
    const tag = isHtml ? raw.toLowerCase() : raw;
    if (isClosing) {
      const index = open.lastIndexOf(tag);
      if (index !== -1) closeFrom(index);
      // Without a start it has no event, but it still keeps the words around it apart.
      else if (LINE_TAG.test(tag)) handlers.onText?.('\n');
      return;
    }
    nodes += 1;
    if (nodes > limits.maxXmlNodes) {
      throw refuse(
        'migration-xml-nodes-exceeded',
        `The markup has more than ${limits.maxXmlNodes} tags.`
      );
    }
    handlers.onOpenTag?.(tag, readAttributes(body.slice(space)));
    const isRaw = isHtml && !isEmpty && /^(?:script|style)$/.test(tag);
    if (isRaw) {
      const end = new RegExp(`</${tag}\\s*>`, 'gi');
      end.lastIndex = at;
      at = end.exec(source) ? end.lastIndex : source.length;
    }
    if (isRaw || isEmpty || (isHtml && HTML_VOID.test(tag))) {
      handlers.onCloseTag?.(tag);
      return;
    }
    open.push(tag);
    if (open.length > limits.maxXmlDepth && isHtml) {
      const previous = open.indexOf(tag);
      const isOver = HTML_OPTIONAL_END.test(tag) && previous < open.length - 1;
      if (isOver) open.splice(previous, 1);
    }
    if (open.length > limits.maxXmlDepth) {
      throw refuse(
        'migration-xml-depth-exceeded',
        `The markup is deeper than ${limits.maxXmlDepth} tags.`
      );
    }
  };

  while (at < source.length) {
    const tag = source.indexOf('<', at);
    const text = source.slice(at, tag === -1 ? undefined : tag);
    if (text) handlers.onText?.(decodeHtmlXmlEntities(text));
    if (tag === -1) break;
    at = tag;
    if (source.startsWith('<!--', at)) until('<!--', '-->');
    else if (source.startsWith('<?', at)) until('<?', '?>');
    else if (source.startsWith('<![CDATA[', at)) {
      const cdata = until('<![CDATA[', ']]>');
      if (cdata !== null) (handlers.onCdata ?? handlers.onText)?.(cdata);
      else if (!isHtml) throw block('A CDATA section does not end.');
    } else {
      const end = findTagEnd(source, at);
      const part = source.slice(at, end < 0 ? undefined : end + 1);
      at += part.length;
      if (part.startsWith('<!')) {
        if (!ALLOWED_DECLARATIONS[mode]?.test(part)) {
          throw block('The markup has a declaration that is not allowed.');
        }
      } else if (end >= 0) {
        const inner = part.slice(1, -1).trim();
        if (inner) element(inner);
      }
    }
  }
  closeFrom(0);
}
