import { sliceRange } from '../kernel/model/slice';
import { safeUrl } from './draw';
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
const UNSAFE_KEYS = new Set([
  '$js',
  '__proto__',
  'authored',
  'constructor',
  'dangerouslySetInnerHTML',
  'expression',
  'prototype',
]);

type TransferReceipt = Readonly<{
  at: number;
  host: PluginHost;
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

const sanitizeValue = (value: unknown, depth = 0): unknown => {
  if (depth > MAX_SLICE_DEPTH) return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  const out: Record<string, unknown> = {};
  for (const [key, each] of Object.entries(value)) {
    if (
      UNSAFE_KEYS.has(key) ||
      key.startsWith('{') ||
      key.startsWith('suggestion')
    ) {
      continue;
    }
    const clean = sanitizeValue(each, depth + 1);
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
/** A slice from data that an editor wrote, or null when the text is none or holds elements that this one does not know. */
export function parseSlice(reader: Reader, data: string): Slice | null {
  const state = stateOf(reader);
  const { nodes } = state.schema;
  const editorSchema = facet(state, schemaFacet);
  const ids = new Set<string>();
  let rawRoots: Readonly<Record<string, unknown>> | undefined;
  const cleanNode = (node: unknown, depth: number): NodeJSON | null => {
    if (depth > MAX_SLICE_DEPTH || !isPlain(node)) return null;
    const isElement = 'children' in node;
    if (
      isElement
        ? typeof node.type !== 'string' ||
          !Object.hasOwn(nodes, node.type) ||
          'text' in node
        : typeof node.text !== 'string' || 'type' in node
    ) {
      return null;
    }
    if (isElement) {
      const { childRoots, id, type, url } = node;
      if (id !== undefined) {
        if (typeof id !== 'string' || !id || ids.has(id)) return null;
        ids.add(id);
      }
      if (typeof url === 'string') {
        const isImage = type === 'image' || type === 'img';
        const isRaster =
          isImage &&
          /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i.test(url);
        const isForeignBlob =
          !isImage &&
          /^[\0- ]*b[\0- ]*l[\0- ]*o[\0- ]*b[\0- ]*:/i.test(url) &&
          !/^blob:(?:sha256:)?[0-9a-f]{64}$/.test(url.trim());
        if (isForeignBlob || (safeUrl(url) === null && !isRaster)) return null;
      }
      if (
        childRoots !== undefined &&
        !(
          isPlain(childRoots) &&
          rawRoots &&
          Object.values(childRoots).every(
            (name) =>
              typeof name === 'string' &&
              name !== 'main' &&
              Object.hasOwn(rawRoots ?? {}, name)
          )
        )
      ) {
        return null;
      }
    }
    const children = isElement && cleanAll(node.children, depth + 1);
    if (isElement && !children) return null;
    const { children: _, ...rest } = node;
    const out = {
      ...(sanitizeValue(rest, depth) as object),
      ...(children && { children }),
    } as NodeJSON;
    return editorSchema.invalid(editorSchema, out).length ? null : out;
  };
  const cleanAll = (list: unknown, depth: number): NodeJSON[] | null => {
    if (!Array.isArray(list)) return null;
    const cleaned = list.map((node) => cleanNode(node, depth));
    return cleaned.every((node) => node !== null) ? cleaned : null;
  };
  try {
    const raw: unknown = JSON.parse(data);
    if (!isPlain(raw) || !isPlain(raw.value)) return null;
    const { openEnd, openStart, value } = raw;
    const isDepth = (depth: unknown): depth is number =>
      Number.isSafeInteger(depth) && Number(depth) >= 0;
    if (!isDepth(openStart) || !isDepth(openEnd)) return null;
    let roots: Record<string, NodeJSON[]> | undefined;
    if (value.roots !== undefined) {
      if (!isPlain(value.roots) || Object.hasOwn(value.roots, 'main')) {
        return null;
      }
      rawRoots = value.roots;
      roots = {};
      for (const [name, list] of Object.entries(rawRoots)) {
        const cleaned = cleanAll(list, 1);
        if (!cleaned) return null;
        roots[name] = cleaned;
      }
    }
    const children = cleanAll(value.children, 0);
    return (
      children && {
        openEnd,
        openStart,
        value: { children, ...(roots && { roots }) },
      }
    );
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
        html,
        json,
      };
    } else {
      lastReceipt = null;
    }
  }
  return data;
}
/** Whether a schema knows all elements in some content. */
const isKnown = (
  nodes: Readonly<Record<string, unknown>>,
  list: readonly NodeJSON[]
): boolean =>
  list.every(
    ({ children, type }) =>
      !children ||
      (type !== undefined &&
        Object.hasOwn(nodes, type) &&
        isKnown(nodes, children))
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
      normalizeClipboardHtml(rawHtml) ===
        normalizeClipboardHtml(lastReceipt.html) &&
      (!rawSlice || rawSlice === lastReceipt.json)
    ) {
      const copied = JSON.parse(lastReceipt.json) as Slice;
      const { children, roots = {} } = copied.value;
      const lists = [children, ...Object.values(roots)];
      if (lists.every((list) => isKnown(state.schema.nodes, list))) {
        return copied;
      }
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
