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
  slice: Slice;
}>;
let lastReceipt: TransferReceipt | null = null;
let receiptSeq = 0;

/** Clears the cached same-origin clipboard receipt when a view closes or a write fails. */
export function clearTransferReceipt(reader?: Reader): void {
  if (!reader || lastReceipt?.host === hostOf(reader)) lastReceipt = null;
}

const normalizeClipboardHtml = (html: string): string => {
  const start = html.indexOf('<!--StartFragment-->');
  const end = html.lastIndexOf('<!--EndFragment-->');
  const body =
    start !== -1 && end > start
      ? html.slice(start + '<!--StartFragment-->'.length, end)
      : html;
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
  for (const key of Object.keys(value)) {
    if (
      UNSAFE_KEYS.has(key) ||
      key.startsWith('{') ||
      key.startsWith('suggestion')
    ) {
      continue;
    }
    const clean = sanitizeValue(
      (value as Record<string, unknown>)[key],
      depth + 1
    );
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
    if ('children' in node) {
      if (
        typeof node.type !== 'string' ||
        !Object.hasOwn(nodes, node.type) ||
        !Array.isArray(node.children) ||
        'text' in node
      ) {
        return null;
      }
      if ('id' in node && node.id !== undefined) {
        if (typeof node.id !== 'string' || !node.id || ids.has(node.id)) {
          return null;
        }
        ids.add(node.id);
      }
      if (typeof node.url === 'string') {
        const isImage = node.type === 'image' || node.type === 'img';
        const isRaster =
          isImage &&
          /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i.test(
            node.url
          );
        const isForeignBlob =
          !isImage &&
          /^[\0- ]*b[\0- ]*l[\0- ]*o[\0- ]*b[\0- ]*:/i.test(node.url) &&
          !/^blob:(?:sha256:)?[0-9a-f]{64}$/.test(node.url.trim());
        if (isForeignBlob || (safeUrl(node.url) === null && !isRaster)) {
          return null;
        }
      }
      if ('childRoots' in node && node.childRoots !== undefined) {
        if (!isPlain(node.childRoots) || !rawRoots) return null;
        for (const rootName of Object.values(node.childRoots)) {
          if (
            typeof rootName !== 'string' ||
            rootName === 'main' ||
            !Object.hasOwn(rawRoots, rootName)
          ) {
            return null;
          }
        }
      }
      const children: NodeJSON[] = [];
      for (const child of node.children) {
        const nextChild = cleanNode(child, depth + 1);
        if (!nextChild) return null;
        children.push(nextChild);
      }
      const out: Record<string, unknown> = { children, type: node.type };
      for (const key of Object.keys(node)) {
        if (
          key === 'children' ||
          key === 'type' ||
          UNSAFE_KEYS.has(key) ||
          key.startsWith('{') ||
          key.startsWith('suggestion')
        ) {
          continue;
        }
        const cleaned = sanitizeValue(node[key], depth + 1);
        if (cleaned !== undefined) out[key] = cleaned;
      }
      return editorSchema.invalid(editorSchema, out as unknown as NodeJSON)
        .length === 0
        ? (out as unknown as NodeJSON)
        : null;
    }
    if (typeof node.text !== 'string' || 'type' in node) return null;
    const out: Record<string, unknown> = { text: node.text };
    for (const key of Object.keys(node)) {
      if (
        key === 'text' ||
        UNSAFE_KEYS.has(key) ||
        key.startsWith('{') ||
        key.startsWith('suggestion')
      ) {
        continue;
      }
      const cleaned = sanitizeValue(node[key], depth + 1);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return editorSchema.invalid(editorSchema, out as unknown as NodeJSON)
      .length === 0
      ? (out as unknown as NodeJSON)
      : null;
  };
  try {
    const raw: unknown = JSON.parse(data);
    if (!isPlain(raw) || !isPlain(raw.value)) return null;
    const { openEnd, openStart, value } = raw;
    if (
      typeof openStart !== 'number' ||
      typeof openEnd !== 'number' ||
      !Number.isSafeInteger(openStart) ||
      !Number.isSafeInteger(openEnd) ||
      openStart < 0 ||
      openEnd < 0 ||
      !Array.isArray(value.children)
    ) {
      return null;
    }
    let cleanedRoots: Record<string, NodeJSON[]> | undefined;
    if ('roots' in value && value.roots !== undefined) {
      if (!isPlain(value.roots) || Object.hasOwn(value.roots, 'main')) {
        return null;
      }
      rawRoots = value.roots;
      cleanedRoots = {};
      for (const [name, list] of Object.entries(rawRoots)) {
        if (!Array.isArray(list)) return null;
        const cleanedList: NodeJSON[] = [];
        for (const n of list) {
          const nextNode = cleanNode(n, 1);
          if (!nextNode) return null;
          cleanedList.push(nextNode);
        }
        cleanedRoots[name] = cleanedList;
      }
    }
    const children: NodeJSON[] = [];
    for (const n of value.children) {
      const nextNode = cleanNode(n, 0);
      if (!nextNode) return null;
      children.push(nextNode);
    }
    return {
      openEnd,
      openStart,
      value: {
        children,
        ...(cleanedRoots ? { roots: cleanedRoots } : {}),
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
        slice: JSON.parse(json) as Slice,
      };
    } else {
      lastReceipt = null;
    }
  }
  return data;
}
const fitsSchemaNodes = (
  nodes: Readonly<Record<string, unknown>>,
  list: readonly NodeJSON[]
): boolean =>
  list.every((node) => {
    if (!('children' in node) || !Array.isArray(node.children)) return true;
    return (
      typeof node.type === 'string' &&
      Object.hasOwn(nodes, node.type) &&
      fitsSchemaNodes(nodes, node.children)
    );
  });
const receiptFitsState = (state: EditorState, slice: Slice): boolean => {
  const { nodes } = state.schema;
  if (!fitsSchemaNodes(nodes, slice.value.children)) return false;
  if (slice.value.roots) {
    for (const rootList of Object.values(slice.value.roots)) {
      if (!fitsSchemaNodes(nodes, rootList)) return false;
    }
  }
  return true;
};
export interface SliceClipboardMeta {
  readonly hasPlain: boolean;
  readonly plain?: string;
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
  const hasPlain = plain !== undefined;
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
      (!rawSlice || rawSlice === lastReceipt.json) &&
      receiptFitsState(state, lastReceipt.slice)
    ) {
      return JSON.parse(lastReceipt.json) as Slice;
    }
    const own = rawSlice ? parseSlice(state, rawSlice) : null;
    if (own) return own;
    for (const { type, decode } of facet(state, dataTransferFormatFacet)) {
      const text = data.get(type);
      const slice = text ? decode?.(text, state, data) : null;
      if (slice) return slice;
    }
    const text = data.get('text/plain');
    return text ? textSlice(text) : null;
  };
  const slice = read();
  const out =
    slice &&
    facet(state, transferFacet).reduce(
      (value, { onPaste }) => onPaste?.(value, state) ?? value,
      slice
    );
  if (out) {
    SLICE_CLIPBOARD_META.set(out, {
      hasPlain,
      ...(plain !== undefined && { plain }),
    });
  }
  return out;
}
