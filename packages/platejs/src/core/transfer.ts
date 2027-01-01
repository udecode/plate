import { sliceRange } from '../kernel/model/slice';
import { IMAGE, safeUrl } from './draw';
import { facet } from './facet';
import {
  dataTransferFormatFacet,
  gridFacet,
  type TransferRule,
  transferFacet,
} from './facets';
import { covered, plainText, sliceOf } from './read';
import { hostOf, type PluginHost, type Reader, stateOf } from './reader';
import { schemaFacet } from './schema';
import type { EditorState, NodeJSON, Slice, Span } from './types';

/** The type of clipboard data that holds a slice as it is. */
export const SLICE_FORMAT = 'application/x-platejs-slice';

const MAX_RECEIPT_BYTES = 1_000_000;
const MAX_RECEIPT_MS = 300_000;
const MAX_SLICE_DEPTH = 64;
const UNSAFE_KEY =
  /^(?:(?:\$js|__proto__|authored|constructor|dangerouslySetInnerHTML|expression|prototype)$|\{|suggestion)/;

type TransferReceipt = Readonly<{
  at: number;
  host: PluginHost;
  /** What is left of it once a clipboard has wrapped it in something. */
  html: string;
  json: string;
}>;
let lastReceipt: TransferReceipt | null = null;
let receiptSeq = 0;

/** Clears the cached same-origin clipboard receipt when a view closes or a write fails. */
export function clearTransferReceipt(reader?: Reader): void {
  if (!reader || lastReceipt?.host === hostOf(reader)) lastReceipt = null;
}

const normalizeClipboardHtml = (html: string): string => {
  const [, body = html] =
    /<!--StartFragment-->([^]*)<!--EndFragment-->/.exec(html) ?? [];
  return body.replace(/^(?:\s*<meta\b[^>]*>)+/i, '').trim();
};

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A copy without unsafe names, and without lists and objects that lie too deep. */
const sanitizeValue = (value: unknown, depth: number): unknown => {
  if (value === null || typeof value !== 'object') return value;
  if (depth > MAX_SLICE_DEPTH) return undefined;
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const clean = sanitizeValue(item, depth + 1);
      return clean === undefined ? [] : [clean];
    });
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (UNSAFE_KEY.test(key)) continue;
    const clean = sanitizeValue(item, depth + 1);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
};

/** What a range or the selection copies. */
export function copySlice(reader: Reader, range?: Span): Slice {
  const state = stateOf(reader);
  if (!range && state.selection?.kind === 'grid') {
    return facet(state, gridFacet)?.copy(state) ?? sliceOf([]);
  }
  const parts = (range ? [range] : covered(state)).map((each) =>
    sliceRange(state, each)
  );
  const [only] = parts;
  return parts.length === 1 && only
    ? only
    : sliceOf(parts.flatMap(({ value }) => value.children));
}
/** Whether the plugins let content go in or out. */
export const allowsTransfer = (
  reader: Reader,
  operation: Parameters<NonNullable<TransferRule['allow']>>[0],
  at: Span | null
): boolean => {
  const state = stateOf(reader);
  return facet(state, transferFacet).every(
    ({ allow }) => allow?.(operation, at, state) !== false
  );
};
/** Plain text of a slice, with a line for each block. */
export const sliceText = (state: EditorState, { value }: Slice): string =>
  plainText(state, { type: '', ...value });
/** Text as content, with a paragraph for each line. */
export const textSlice = (text: string): Slice => {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return sliceOf(
    lines.map((line) => ({
      type: 'paragraph',
      children: line ? [{ text: line }] : [],
    })),
    1
  );
};
/** Ends the reading of data that is no slice. */
function need(isFine: unknown): asserts isFine {
  if (!isFine) throw new Error('slice');
}
/** Whether an element can come in with an address. Nobody here can read a blob of another app. */
const takesUrl = (type: string, url: string): boolean => {
  if (safeUrl(url) === null) return isImage(type) && IMAGE.test(url);
  return (
    isImage(type) ||
    !/^[\0- ]*b[\0- ]*l[\0- ]*o[\0- ]*b[\0- ]*:/i.test(url) ||
    /^blob:(?:sha256:)?[0-9a-f]{64}$/.test(url.trim())
  );
};
const isImage = (type: string) => type === 'image' || type === 'img';
/** A slice from data that an editor wrote, or null when the text is none or holds elements that this one does not know. */
export function parseSlice(reader: Reader, data: string): Slice | null {
  const state = stateOf(reader);
  const { nodes } = state.schema;
  const editorSchema = facet(state, schemaFacet);
  const ids = new Set<string>();
  const cleanAll = (list: unknown, roots: unknown, depth: number) => {
    need(Array.isArray(list));
    return list.map((node) => cleanNode(node, roots, depth));
  };
  const cleanNode = (
    node: unknown,
    roots: unknown,
    depth: number
  ): NodeJSON => {
    need(depth <= MAX_SLICE_DEPTH && isPlain(node));
    const { children, ...own } = node;
    const { childRoots, id, text, type, url } = own;
    const isElement = children !== undefined;
    need(
      isElement
        ? typeof type === 'string' &&
            Object.hasOwn(nodes, type) &&
            text === undefined
        : typeof text === 'string' && type === undefined
    );
    if (isElement) {
      if (id !== undefined) {
        need(typeof id === 'string' && id && !ids.has(id));
        ids.add(id);
      }
      need(typeof url !== 'string' || takesUrl(type as string, url));
      if (childRoots !== undefined) {
        need(isPlain(childRoots) && roots);
        for (const name of Object.values(childRoots)) {
          need(typeof name === 'string' && Object.hasOwn(roots, name));
        }
      }
    }
    const out = {
      ...(isElement && { children: cleanAll(children, roots, depth + 1) }),
      ...(sanitizeValue(own, depth) as object),
    } as NodeJSON;
    need(!editorSchema.invalid(editorSchema, out).length);
    return out;
  };
  try {
    const raw: unknown = JSON.parse(data);
    need(isPlain(raw) && isPlain(raw.value));
    const { openEnd, openStart, value } = raw;
    for (const depth of [openStart, openEnd]) {
      need(Number.isSafeInteger(depth) && (depth as number) >= 0);
    }
    const { children, roots } = value;
    need(roots === undefined || isPlain(roots));
    need(!roots || !Object.hasOwn(roots, 'main'));
    return {
      openEnd: openEnd as number,
      openStart: openStart as number,
      value: {
        ...(roots && {
          roots: Object.fromEntries(
            Object.entries(roots).map(([name, list]) => [
              name,
              cleanAll(list, roots, 1),
            ])
          ),
        }),
        children: cleanAll(children, roots, 0),
      },
    };
  } catch {
    return null;
  }
}
/** Clipboard data of a slice by type: as it is, as text, and in the formats of the plugins. */
export function encodeSlice(
  reader: Reader,
  content: Slice,
  remember = true
): ReadonlyMap<string, string> {
  const state = stateOf(reader);
  const slice = facet(state, transferFacet).reduce(
    (value, { onCopy }) => onCopy?.(value, state) ?? value,
    content
  );
  const data = new Map<string, string>();
  for (const { type, encode } of facet(state, dataTransferFormatFacet)) {
    const text = data.has(type) ? null : encode?.(slice, state);
    if (typeof text === 'string') data.set(type, text);
  }
  if (!data.has('text/plain')) data.set('text/plain', sliceText(state, slice));
  const json = JSON.stringify(slice);
  data.set(SLICE_FORMAT, json);
  if (remember) {
    const rawHtml = data.get('text/html') ?? '';
    lastReceipt = null;
    if (
      json.length <= MAX_RECEIPT_BYTES &&
      rawHtml.length <= MAX_RECEIPT_BYTES
    ) {
      receiptSeq += 1;
      const html = `${rawHtml}<!--editor-copy:${receiptSeq}-->`;
      data.set('text/html', html);
      lastReceipt = {
        at: Date.now(),
        host: hostOf(state),
        html: normalizeClipboardHtml(html),
        json,
      };
    }
  }
  return data;
}
/** Whether an editor knows all elements. */
const isKnown = (
  nodes: EditorState['schema']['nodes'],
  list: readonly NodeJSON[]
): boolean =>
  list.every(
    ({ type, children }) =>
      !children || (Object.hasOwn(nodes, type) && isKnown(nodes, children))
  );
export interface SliceClipboardMeta {
  readonly plain: string | undefined;
}
const SLICE_CLIPBOARD_META = new WeakMap<Slice, SliceClipboardMeta>();

/** Reads clipboard metadata attached by `decodeSlice`, if any. */
export const sliceClipboardMeta = (
  slice: Slice
): SliceClipboardMeta | undefined => SLICE_CLIPBOARD_META.get(slice);

/** The content in clipboard data. Data of an editor wins, then the formats of the plugins, then text. */
export function decodeSlice(
  reader: Reader,
  data: ReadonlyMap<string, string>
): Slice | null {
  const state = stateOf(reader);
  const plain = data.get('text/plain');
  const read = (): Slice | null => {
    const rawSlice = data.get(SLICE_FORMAT);
    const rawHtml = data.get('text/html');
    if (
      lastReceipt &&
      lastReceipt.host.start !== null &&
      Date.now() - lastReceipt.at <= MAX_RECEIPT_MS &&
      rawHtml &&
      normalizeClipboardHtml(rawHtml) === lastReceipt.html &&
      (!rawSlice || rawSlice === lastReceipt.json)
    ) {
      const copied = JSON.parse(lastReceipt.json) as Slice;
      const { children, roots = {} } = copied.value;
      const all = [children, ...Object.values(roots)].flat();
      if (isKnown(state.schema.nodes, all)) return copied;
    }
    const own = rawSlice ? parseSlice(state, rawSlice) : null;
    if (own) return own;
    for (const { type, decode } of facet(state, dataTransferFormatFacet)) {
      const text = data.get(type);
      const slice = text ? decode?.(text, state, data) : null;
      if (slice) return slice;
    }
    return plain ? textSlice(plain) : null;
  };
  const slice = read();
  const out =
    slice &&
    facet(state, transferFacet).reduce(
      (value, { onPaste }) => onPaste?.(value, state) ?? value,
      slice
    );
  if (out) SLICE_CLIPBOARD_META.set(out, { plain });
  return out;
}
