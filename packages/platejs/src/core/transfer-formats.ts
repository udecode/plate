import type { Editor } from './editor-types';
import { facet } from './facet';
import { dataTransferFormatFacet } from './facets';
import { getPluginStore } from './plugin-stores';
import { failType, isFunction, isObj, isString } from './plugin-utils';
import { hasPlugin } from './queries/editor';
import { decodeHtmlEntities } from './render-values';
import type { CompiledSchema } from './schema';
import {
  transferFormatOwnerKey,
  validateTransferFormatEntries,
} from './transfer-format-validate';
import {
  type ContentSlice,
  contentSliceFromJSON,
  isContentSlice,
} from './tree';

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
export const CLIPBOARD_SLICE_MIME = 'application/x-plate-slice';
// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
export const CLIPBOARD_FRAGMENT_MIME = 'application/x-plate-fragment';

export const readFragmentData = (get: (mime: string) => string) =>
  get(CLIPBOARD_SLICE_MIME) ||
  get(CLIPBOARD_FRAGMENT_MIME) ||
  get('application/x-editor-fragment');

const KEPT_MS = 5 * 60_000;
const KEPT_LENGTH = 1_048_576;
/** What browsers put around the HTML that a page has written. */
const BEFORE_HTML =
  /^(?:<meta [^<>]*charset=[^<>]*>|<html>\s*<body>\s*<!--StartFragment-->)?$/i;
const AFTER_HTML = /^(?:<!--EndFragment-->\s*<\/body>\s*<\/html>\s*)?$/i;

/** The strings one copy, cut or drag writes. */
export type OutgoingTransfer = Readonly<{
  data: ReadonlyMap<string, string>;
  /** Call once the write ended, with `true` only when all of it arrived. */
  finish: (written: boolean) => void;
}>;

type KeptTransfer = Readonly<{
  data: ReadonlyMap<string, string>;
  editor: WeakRef<Editor>;
  until: number;
}>;

let kept: KeptTransfer | undefined;
let lastWrite = 0;

/**
 * Starts writing `data`. Only a copy or cut that ended well, with no other one
 * after it, is kept, so that a paste can tell the editor's own content.
 */
export function startTransfer(
  editor: Editor,
  data: ReadonlyMap<string, string>,
  operation: 'copy' | 'cut' | 'drag'
): OutgoingTransfer {
  if (operation === 'drag') return { data, finish: () => {} };
  lastWrite += 1;
  const write = lastWrite;
  kept = undefined;
  return {
    data,
    finish: (written) => {
      if (write !== lastWrite) return;
      lastWrite += 1;
      let length = 0;
      for (const value of data.values()) length += value.length;
      if (!written || length > KEPT_LENGTH) return;
      kept = {
        data,
        editor: new WeakRef(editor),
        until: Date.now() + KEPT_MS,
      };
    },
  };
}

/** Writes every string and finishes the transfer. Only private types may be refused. */
export function writeTransfer(
  target: {
    readonly getData?: (type: string) => string;
    readonly setData?: (type: string, value: string) => void;
  },
  { data, finish }: OutgoingTransfer
): void {
  let written = false;
  try {
    for (const [mime, value] of data) {
      try {
        target.setData?.(mime, value);
      } catch (error) {
        if (mime === 'text/html' || mime === 'text/plain') throw error;
      }
    }
    written =
      isFunction(target.getData) &&
      [...data].every(([mime, value]) => target.getData?.(mime) === value);
  } finally {
    finish(written);
  }
}

/** Forgets what `editor` has copied, because its view is gone. */
export function forgetTransfer(editor: Editor): void {
  if (kept?.editor.deref() === editor) kept = undefined;
}

/**
 * The strings of the last copy or cut, when the clipboard still holds exactly
 * them. What is returned are the kept strings, never those of the clipboard, so
 * content from elsewhere cannot pass for the editor's own.
 */
export function ownTransfer(
  get: (mime: string) => string
): ReadonlyMap<string, string> | undefined {
  if (!kept) return undefined;
  const { data, editor, until } = kept;
  if (!editor.deref() || Date.now() > until) {
    kept = undefined;
    return undefined;
  }
  const own = data.get('text/html');
  const html = get('text/html');
  const at = own ? html.indexOf(own) : -1;
  return own &&
    at !== -1 &&
    BEFORE_HTML.test(html.slice(0, at)) &&
    AFTER_HTML.test(html.slice(at + own.length)) &&
    [
      CLIPBOARD_SLICE_MIME,
      CLIPBOARD_FRAGMENT_MIME,
      'application/x-editor-fragment',
    ].every((mime) => {
      const value = get(mime);
      return !value || value === data.get(mime);
    })
    ? data
    : undefined;
}

export function embeddedFragment(html: string) {
  const m =
    /data-(?:plate-slice|plate-fragment|editor-fragment)=(?:"([^"]*)"|'([^']*)')/i.exec(
      html
    );
  const raw = m?.[1] ?? m?.[2];
  return raw === undefined ? undefined : decodeHtmlEntities(raw);
}

export function parseFragment<T>(
  raw: string,
  normalize: (input: unknown) => T | null,
  utf8 = false
): T | null {
  const parse = (text: string) => {
    try {
      return normalize(JSON.parse(text));
    } catch {
      return null;
    }
  };
  const direct = parse(raw);
  if (direct || typeof globalThis.atob !== 'function') return direct;
  try {
    const bin = globalThis.atob(raw);
    const bytes =
      utf8 && typeof globalThis.TextDecoder === 'function'
        ? new globalThis.TextDecoder().decode(
            Uint8Array.from(bin, (c) => c.charCodeAt(0))
          )
        : bin;
    return parse(bytes) ?? parse(decodeURIComponent(bytes));
  } catch {
    return null;
  }
}

export const encodeEditorFragment = (payload: unknown): string =>
  typeof globalThis.btoa === 'function'
    ? globalThis.btoa(encodeURIComponent(JSON.stringify(payload)))
    : '';

const plainTextPastes =
  /*#__PURE__*/
  new WeakSet<object>();

export function markPlainTextPaste(data: object): void {
  plainTextPastes.add(data);
}

export function isPlainTextPaste(data: unknown): boolean {
  return isObj(data) && plainTextPastes.has(data);
}

export const editorHtmlTransfers =
  /*#__PURE__*/
  new WeakMap<
    Editor,
    {
      decode: (
        data: string,
        snapshot: {
          files?: unknown;
          getData: (type: string) => string;
          types: readonly string[];
        }
      ) => ContentSlice | null | undefined;
      encode: (
        nodes: ReadonlyArray<import('./types').Descendant>
      ) => string | null | undefined;
      parse: (html: string) => ReadonlyArray<import('./types').Descendant>;
      serialize: (nodes: ReadonlyArray<import('./types').Descendant>) => string;
    }
  >();

/** Look up installed plugin targets and their node types when converting clipboard data. */
export interface PluginFormatRegistry {
  has(target: unknown): boolean;
  type(target: unknown): string | undefined;
}

interface FormatContext<TState> {
  readonly editor: Editor;
  readonly mimeType: string;
  readonly pluginState: TState;
  readonly registry: PluginFormatRegistry;
  readonly schema: CompiledSchema;
}

/** Define how a plugin accepts, decodes, or encodes a clipboard MIME type. */
export interface PluginDataTransferFormatDeclaration<TState = unknown> {
  readonly accept?: (
    context: FormatContext<TState> & { data: string }
  ) => boolean;
  readonly decode?: (
    context: FormatContext<TState> & {
      data: string;
      report: (diagnostic: {
        impact: 'lossless' | 'lossy';
        message: string;
      }) => void;
      snapshot: {
        files: unknown;
        getData: (type: string) => string;
        types: readonly string[];
      };
    }
  ) => ContentSlice | null;
  readonly encode?: (
    context: FormatContext<TState> & { slice: unknown }
  ) => string | null;
  readonly mimeType: string;
  readonly priority?: number;
  readonly scope?: 'document';
}

const unwrapPluginDef = (source: unknown): unknown => {
  if (!isObj(source)) return source;
  if ('definition' in source && isObj(source.definition)) {
    return source.definition;
  }
  if ('base' in source && isObj(source.base)) {
    return unwrapPluginDef(source.base);
  }
  if ('handle' in source && isObj(source.handle)) {
    return unwrapPluginDef(source.handle);
  }
  return source;
};

export function getTransferFormats(editor: Editor) {
  const rawEntries = facet(editor, dataTransferFormatFacet);
  if (!rawEntries.length) return [];
  const { plugins, schema } = editor.state;
  const entries = validateTransferFormatEntries(rawEntries, plugins);
  const resolveTargetKey = (target: unknown): string | undefined => {
    if (isString(target)) {
      return hasPlugin(editor, target) ? target : undefined;
    }
    if (!isObj(target) || !isString(target.key)) return undefined;
    if (!hasPlugin(editor, target.key)) return undefined;
    const installedDef = plugins.pluginDefs?.get(target.key);
    if (installedDef && unwrapPluginDef(target) !== installedDef) {
      return undefined;
    }
    return target.key;
  };
  const registry: PluginFormatRegistry = {
    has: (target: unknown) => resolveTargetKey(target) !== undefined,
    type: (target: unknown) => {
      const key = resolveTargetKey(target);
      if (!key) return undefined;
      return schema.element(target as any)?.type ?? schema.element(key)?.type;
    },
  };
  return entries.map((format) => {
    const owner = transferFormatOwnerKey(format);
    return {
      context: {
        editor,
        mimeType: format.mimeType,
        pluginState: owner
          ? getPluginStore<Record<string, unknown>>(editor, owner)?.get()
          : undefined,
        registry,
        schema,
      },
      format,
    };
  });
}

export const reportTransferError = (error: unknown) => {
  if (typeof reportError === 'function') reportError(error);
  else console.error(error);
};

export function encodePluginTransferFormats(
  editor: Editor,
  dt: { readonly setData?: (type: string, value: string) => void },
  slice: unknown,
  written = new Set<string>()
): void {
  if (!dt.setData) return;
  for (const { context, format } of getTransferFormats(editor)) {
    if (!format.encode || !format.mimeType || written.has(format.mimeType)) {
      continue;
    }
    try {
      const encoded = format.encode({ ...context, slice });
      if (isString(encoded) && encoded) {
        dt.setData(format.mimeType, encoded);
        written.add(format.mimeType);
      }
    } catch (error) {
      reportTransferError(error);
    }
  }
}

/** Try registered clipboard decoders in priority order and return the first accepted content slice. */
export function decodePluginTransferFormats(
  editor: Editor,
  dataTransfer?: {
    readonly files?: unknown;
    readonly getData?: (type: string) => string;
    readonly types?: readonly string[] | Iterable<string>;
  },
  onError?: (error: unknown) => void
): unknown {
  if (!dataTransfer?.getData) return null;
  const formats = getTransferFormats(editor);
  if (!formats.length) return null;
  const rawTypes = dataTransfer.types;
  const types: readonly string[] = Array.isArray(rawTypes)
    ? rawTypes
    : rawTypes && isFunction((rawTypes as Iterable<string>)[Symbol.iterator])
      ? [...rawTypes]
      : [];
  const snapshot = {
    files: dataTransfer.files ?? { item: () => null, length: 0 },
    getData: (type: string) => dataTransfer.getData?.(type) ?? '',
    types,
  };

  for (const { format, context } of formats) {
    if (!format.decode) continue;
    try {
      const data = snapshot.getData(format.mimeType);
      if (!data) continue;
      const ctx = {
        ...context,
        data,
        report: () => {},
        snapshot,
      };
      if (format.accept && !format.accept(ctx)) continue;
      const decoded = format.decode(ctx);
      if (decoded == null) continue;
      if (!isContentSlice(decoded)) {
        failType(`Expected a content slice from ${format.mimeType}`);
      }
      return contentSliceFromJSON(decoded);
    } catch (error) {
      (onError ?? reportTransferError)(error);
    }
  }
  return null;
}
