import {
  type Editor,
  type ElementNode,
  facet,
  isElementNode,
  type Json,
  type JsonSchema,
  markdownReadFacet,
  type NodeJSON,
} from '../core';
import type { RoundTrip } from '../core/answer';
import { nanoid } from '../core/nanoid';
import { flat } from '../core/rewrite';
import { stripAsciiControlChars, stripHiddenFormat } from '../safety/untrusted';
import type { AIBlockInput, AIRefusal, EditorAIOptions } from './types';

export type Nodes = readonly NodeJSON[];
type AllowUrl = (url: string) => boolean;

/** A refusal. The reason is for the model, so it says what to do next where that is not plain. */
export const refuse = (
  code: AIRefusal['code'],
  reason: string,
  blockId?: string
): AIRefusal => ({
  ok: false,
  code,
  reason,
  ...(blockId !== undefined && { blockId }),
});
export const notFound = (id: string): AIRefusal =>
  refuse('not_found', `There is no block "${id}".`, id);

export const isRecord = (
  value: unknown
): value is Readonly<Record<string, Json>> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// ---- text

const LONE_SURROGATES =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** Text of a model without characters that a person cannot see. */
export const cleanText = (text: string): string =>
  stripHiddenFormat(text).replace(LONE_SURROGATES, '');

/** What starts a line of Markdown, or another break. */
const LINE_START =
  /(?:\\r\\n|\\n|\r|\n|[-*+]\s|\d+[.)]\s|#{1,6}\s|>\s|\||```|~~~|---)/y;
const FENCE = / {0,3}(`{3,}|~{3,})/y;
const TICKS = /`+/y;
const SLASHES = /\\+/y;
const matchAt = (pattern: RegExp, text: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};
/** The end of a fence, code or math that starts here and says what it says. Zero when there is none. */
function literalEnd(text: string, at: number, isLineStart: boolean): number {
  const hasLines = text.includes('\n');
  if (hasLines && (at === 0 || text[at - 1] === '\n')) {
    const fence = matchAt(FENCE, text, at)?.[1];
    if (fence) {
      const close = new RegExp(
        `\\n {0,3}${fence[0]}{${fence.length},}[ \\t]*(?=\\n|$)`,
        'g'
      );
      close.lastIndex = at + fence.length;
      if (close.test(text)) return close.lastIndex;
    }
  }
  const ticks = matchAt(TICKS, text, at)?.[0].length ?? 0;
  if (ticks) {
    const open = at + ticks;
    // A fence with escaped breaks in it is not code yet.
    if (!hasLines && isLineStart && ticks >= 3) return open;
    const close = new RegExp(`(?<!\`)\`{${ticks}}(?!\`)`, 'g');
    close.lastIndex = open;
    const end = close.exec(text)?.index ?? -1;
    return end === -1 || text.slice(open, end).includes('\n')
      ? open
      : end + ticks;
  }
  if (text[at] === '$' && text[at - 1] !== '\\') {
    const sign = text[at + 1] === '$' ? '$$' : '$';
    const open = at + sign.length;
    const end = text.indexOf(sign, open);
    if (
      end !== -1 &&
      !text.slice(open, end).includes('\n') &&
      !matchAt(LINE_START, text, open)
    ) {
      return end + sign.length;
    }
  }
  return 0;
}
/**
 * Turns `\n` written out as two characters back into breaks, which models do in the arguments of a tool. Code, math and
 * paths such as `C:\new` stay. With `isPlain` only a break before something that starts a line counts.
 */
export function repairBreaks(text: string, isPlain = false): string {
  if (!/\\(?:r\\)?n/.test(text)) return text;
  const hasLines = text.includes('\n');
  let out = '';
  let at = 0;
  let isAfterBreak = false;
  while (at < text.length) {
    const end = literalEnd(text, at, out === '' || out.endsWith('\n'));
    if (end) {
      out += text.slice(at, end);
      at = end;
      isAfterBreak = false;
      continue;
    }
    const slashes = matchAt(SLASHES, text, at)?.[0].length ?? 0;
    // Two of them stand for one, so only the last of an odd number says something about the next letter.
    const pairs = slashes - (slashes % 2);
    if (pairs) {
      out += text.slice(at, at + pairs);
      at += pairs;
      isAfterBreak = false;
      if (pairs === slashes) continue;
    }
    const size = text.startsWith('\\r\\n', at)
      ? 4
      : text.startsWith('\\n', at)
        ? 2
        : 0;
    if (size) {
      const next = at + size;
      const line = out.slice(out.lastIndexOf('\n') + 1);
      const isBreak =
        size === 4 ||
        isAfterBreak ||
        next === text.length ||
        matchAt(LINE_START, text, next) !== null ||
        (!isPlain &&
          !hasLines &&
          !/(?:^|\W)[a-zA-Z]:$/.test(out.slice(-3)) &&
          (/^ {0,3}(?:`{3}|~{3})/.test(line) ||
            !/[a-z]/.test(text[next]) ||
            /[\s.!?:;)\]}'"`]$/.test(out)));
      if (isBreak) {
        out += '\n';
        at = next;
        isAfterBreak = true;
        continue;
      }
    }
    out += text[at];
    at += 1;
    isAfterBreak = false;
  }
  return out;
}

// ---- media

const BASE = 'https://editor.invalid';
/** Whether a browser would fetch an address from somewhere else, however it is written. */
function isRemoteUrl(url: string): boolean {
  const text = stripAsciiControlChars(url).trim();
  if (/^(?:https?:|[/\\]{2})/i.test(text)) return true;
  try {
    const { origin, protocol } = new URL(text, BASE);
    return origin !== BASE && /^https?:$/.test(protocol);
  } catch {
    return false;
  }
}

const MAX_DEPTH = 24;
const LINK = /^(?:a|link)$/;
const MEDIA = /^(?:audio|board|file|image|img|mediaEmbed|media_embed|video)$/;
const LOADS = /^(?:poster|src|url)$/;
const MEDIA_KEYS = /^(?:href|poster|src|url)$/;
const DATA_KEYS = /^(?:action|formAction|poster|src|url)$/;

function* urlsIn(value: unknown, keys: RegExp, depth = 0): Generator<string> {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return;
  for (const [key, each] of Object.entries(value)) {
    if (typeof each !== 'string') yield* urlsIn(each, keys, depth + 1);
    else if (keys.test(key)) yield each;
  }
}
/** What a browser fetches for an element itself. A link fetches nothing until somebody follows it. */
function* mediaOf({ children: _, ...props }: ElementNode): Generator<string> {
  if (LINK.test(props.type)) return;
  if (MEDIA.test(props.type)) yield* urlsIn(props, MEDIA_KEYS);
  else {
    for (const [key, url] of Object.entries(props)) {
      if (LOADS.test(key) && typeof url === 'string') yield url;
    }
  }
}
function* mediaIn(nodes: Nodes): Generator<string> {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    yield* mediaOf(node);
    yield* mediaIn(node.children);
  }
}

// The text of an image can have escapes and one more pair of brackets in it.
const IMAGE =
  /!\[(?:\\.|[^\\[\]]|\[(?:\\.|[^\\[\]])*\])*\]\(\s*(?:<([^>]+)>|([^)\r\n]+?))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const IMAGE_REFERENCE =
  /!\[((?:\\.|[^\\[\]]|\[(?:\\.|[^\\[\]])*\])*)\](?:\[([^\]]*)\])?(?!\()/g;
const REFERENCE = /^\s*\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/gm;
const MEDIA_TAG =
  /<(?:audio|embed|iframe|img|source|video)\b[^>]*?\b(?:href|poster|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const labelOf = (text: string): string =>
  text.trim().replaceAll(/\s+/g, ' ').toLowerCase();
/** The media in Markdown, also when no plugin reads it. Then it is text that another reader would load. */
function* mediaInMarkdown(text: string): Generator<string> {
  for (const [, a, b] of text.matchAll(IMAGE)) yield (a ?? b).trim();
  const labels = new Set(
    [...text.matchAll(IMAGE_REFERENCE)].map(([, alt, label]) =>
      labelOf(label?.trim() ? label : alt)
    )
  );
  if (labels.size) {
    for (const [, label, a, b] of text.matchAll(REFERENCE)) {
      if (labels.has(labelOf(label))) yield a ?? b;
    }
  }
  for (const [, a, b, c] of text.matchAll(MEDIA_TAG)) yield a ?? b ?? c;
}

/** Which addresses an answer may load: those of the app and of the blocks that it takes the place of. */
export function mediaRule(
  { allowMediaUrl }: Pick<EditorAIOptions, 'allowMediaUrl'>,
  source: Nodes = []
): AllowUrl {
  const known = new Set(mediaIn(source));
  return (url) =>
    !isRemoteUrl(url) || known.has(url) || allowMediaUrl?.(url) === true;
}
const mediaRefusal = (
  urls: Iterable<string>,
  allow: AllowUrl
): AIRefusal | null => {
  for (const url of urls) {
    if (!allow(url)) {
      return refuse('denied', `Media from "${url}" is not allowed here.`);
    }
  }
  return null;
};
/** Refuses an answer that loads something from an address that the app did not allow. */
export const checkMedia = (
  allow: AllowUrl,
  text: string,
  nodes: Nodes = []
): AIRefusal | null =>
  mediaRefusal(mediaInMarkdown(text), allow) ??
  mediaRefusal(mediaIn(nodes), allow);
/** Drops what an answer may not load, for a preview that must not fetch it. */
export function withoutMedia(nodes: Nodes, allow: AllowUrl): Nodes {
  let isSame = true;
  const out = nodes.flatMap((node): Nodes => {
    if (!isElementNode(node)) return [node];
    const isDenied = [...mediaOf(node)].some((url) => !allow(url));
    const children = withoutMedia(node.children, allow);
    if (!isDenied && children === node.children) return [node];
    isSame = false;
    const isEmpty = !children.length && node.children.length > 0;
    if (
      isDenied
        ? MEDIA.test(node.type) || !flat(node)
        : isEmpty && node.children.every(isElementNode) && !isInlineOnly(node)
    ) {
      return [];
    }
    const next = Object.fromEntries(
      Object.entries(node).filter(
        ([key, value]) =>
          !LOADS.test(key) || typeof value !== 'string' || allow(value)
      )
    ) as ElementNode;
    return [{ ...next, children: isEmpty ? [{ text: '' }] : children }];
  });
  return isSame ? nodes : out;
}
/** A row or a list of blocks goes away with them, and a paragraph stays without its picture. */
const isInlineOnly = ({ type }: ElementNode): boolean =>
  /^(?:paragraph|p|heading|h[1-6])$/.test(type);

// ---- reading an answer

/** Reads what a model writes: Markdown when the editor can, and else paragraphs of plain text. */
export interface Reader {
  parse(text: string): Nodes | null;
  /** Reads an answer with locked blocks left out: their ids, between the blocks that were written. */
  parts(text: string): ReadonlyArray<Nodes | string> | null;
  /** What becomes of blocks that a model reads and writes back as they were. Absent for plain text. */
  readonly roundTrip?: RoundTrip;
  stream(): Readonly<{
    finish(): Nodes | null;
    set(text: string): Nodes | null;
  }>;
}
/** Tag name used to mark locked blocks in AI prompt markdown. */
export const LOCKED_BLOCK_PLACEHOLDER_TAG = 'Locked';
const PLACEHOLDER = /^[ \t]*<Locked\s+ref="([^"\n]+)"\s*\/>[ \t]*$/m;
const paragraphs = (text: string): Nodes | null =>
  text.trim()
    ? text
        .split(/\n{2,}/)
        .map((line) => ({ type: 'paragraph', children: [{ text: line }] }))
    : null;
export function readerOf(editor: Editor): Reader {
  const [port] = facet(editor, markdownReadFacet);
  if (!port) {
    let last: Nodes | null = null;
    return {
      parse: paragraphs,
      // Each second part of a split is what the pattern caught.
      parts: (text) =>
        text
          .split(PLACEHOLDER)
          .map((part, i) => (i % 2 ? part : (paragraphs(part) ?? []))),
      stream: () => ({
        finish: () => last,
        set: (text) => (last = paragraphs(text)),
      }),
    };
  }
  return {
    parse: (text) => port.parse(editor, text),
    parts: (text) => port.parts(editor, text, LOCKED_BLOCK_PLACEHOLDER_TAG),
    roundTrip: (nodes) => port.parse(editor, port.encode(editor, nodes)),
    stream: () => port.stream(editor),
  };
}

// ---- data

const MAX_BYTES = 131_072;
const isDeep = (value: unknown, depth = 0): boolean =>
  !!value &&
  typeof value === 'object' &&
  (depth >= MAX_DEPTH ||
    Object.values(value).some((each) => isDeep(each, depth + 1)));
/** Whether a value is JSON of a size that a tool takes. */
export function isSmall(value: unknown): boolean {
  if (isDeep(value)) return false;
  try {
    const text = JSON.stringify(value);
    return new TextEncoder().encode(text ?? '').length <= MAX_BYTES;
  } catch {
    return false;
  }
}

const typeOf = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
const isType = (type: Json, value: unknown): boolean =>
  Array.isArray(type)
    ? type.some((each) => isType(each, value))
    : type === 'integer'
      ? Number.isInteger(value)
      : type === typeOf(value);
/** What is wrong with a value, in words for a model, or null. It knows the part of JSON Schema that tools use. */
export function schemaFault(
  schema: JsonSchema,
  value: unknown,
  path = 'The input'
): string | null {
  const { enum: options, type } = schema;
  if (type !== undefined && !isType(type, value)) {
    const types = Array.isArray(type) ? type.join(' or ') : type;
    return `${path} has to be of type ${JSON.stringify(types)}.`;
  }
  if (Array.isArray(options) && !options.includes(value)) {
    return `${path} has to be one of ${options.join(', ')}.`;
  }
  const above = (key: string, size: number) =>
    typeof schema[key] === 'number' && size > schema[key];
  const below = (key: string, size: number) =>
    typeof schema[key] === 'number' && size < schema[key];
  if (typeof value === 'number') {
    if (below('minimum', value)) {
      return `${path} is less than ${JSON.stringify(schema.minimum)}.`;
    }
    if (above('maximum', value)) {
      return `${path} is more than ${JSON.stringify(schema.maximum)}.`;
    }
  } else if (typeof value === 'string') {
    if (below('minLength', value.length)) return `${path} is too short.`;
    if (above('maxLength', value.length)) return `${path} is too long.`;
    if (
      typeof schema.pattern === 'string' &&
      !new RegExp(schema.pattern, 'u').test(value)
    ) {
      return `${path} is not in the right form.`;
    }
  } else if (Array.isArray(value)) {
    if (below('minItems', value.length)) return `${path} has too few items.`;
    if (above('maxItems', value.length)) return `${path} has too many items.`;
    const { items } = schema;
    if (!isRecord(items)) return null;
    for (const [i, each] of value.entries()) {
      const fault = schemaFault(items, each, `Item ${i + 1} of ${lower(path)}`);
      if (fault) return fault;
    }
  } else if (isRecord(value)) {
    const { additionalProperties: more, properties, required } = schema;
    const known = isRecord(properties) ? properties : {};
    if (Array.isArray(required)) {
      const missing = required.find(
        (key) => !Object.hasOwn(value, String(key))
      );
      if (missing !== undefined) return `${path} needs "${String(missing)}".`;
    }
    for (const [key, each] of Object.entries(value)) {
      const own = Object.hasOwn(known, key) ? known[key] : more;
      if (own === false) return `${path} does not take "${key}".`;
      const fault = isRecord(own) ? schemaFault(own, each, `"${key}"`) : null;
      if (fault) return fault;
    }
  }
  return null;
}
const lower = (text: string): string =>
  text.startsWith('"') ? text : `${text[0].toLowerCase()}${text.slice(1)}`;

/** What says who a block is and where it belongs. No data of a model changes it. */
const OWN = /^(?:__proto__|authored|constructor|id|locked|prototype|type)$/;
const entriesOf = (node: ElementNode, isOwn: boolean) =>
  Object.entries(node).filter(
    ([key]) => key !== 'children' && OWN.test(key) === isOwn
  );
/** Makes a block from the data of a model, or changes `current`. */
export function buildBlock(
  blocks: Readonly<Record<string, AIBlockInput>> | undefined,
  { input, type }: Readonly<{ type: string; input: Json }>,
  current: ElementNode | null,
  allow: AllowUrl
): AIRefusal | ElementNode {
  const adapter =
    blocks && Object.hasOwn(blocks, type) ? blocks[type] : undefined;
  if (!adapter) {
    return refuse(
      'invalid',
      `Blocks of type "${type}" are not written as data.`
    );
  }
  const fault = isSmall(input)
    ? schemaFault(adapter.input, input, 'The data of the block')
    : 'The data of the block is too large.';
  if (fault) return refuse('invalid', fault);
  const same = current?.type === type ? current : null;
  let denied: string | undefined;
  let built: NodeJSON | null;
  try {
    built = adapter.build(input, {
      allowMediaUrl(url) {
        const isAllowed = allow(url);
        if (!isAllowed) denied ??= url;
        return isAllowed;
      },
      current: same,
    });
  } catch {
    built = null;
  }
  if (!built || !isElementNode(built) || built.type !== type) {
    return denied === undefined
      ? refuse('invalid', `This is no data for a block of type "${type}".`)
      : refuse('denied', `Media from "${denied}" is not allowed here.`);
  }
  const node: ElementNode = {
    ...Object.fromEntries(entriesOf(built, false)),
    // The state of such a block can be in a record that is found by its id.
    ...(same ? Object.fromEntries(entriesOf(same, true)) : { id: nanoid(12) }),
    type,
    children: built.children,
  };
  return (
    mediaRefusal(urlsIn({ ...node, children: [] }, DATA_KEYS), allow) ??
    mediaRefusal(mediaIn([node]), allow) ??
    node
  );
}
