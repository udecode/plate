import { getEditorPluginRuntime } from './editor-plugins';
import type { Editor } from './editor-types';
import { isFunction, isObj } from './plugin-utils';
import {
  type CompiledKit,
  type CompiledPluginEntry,
  getPluginLineage,
} from './plugins';
import { decodeHtmlEntities, words } from './render-values';
import { registerTransferFormatsService } from './service-registry';
import { ContentSlice } from './tree-api';

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
export const CLIPBOARD_SLICE_MIME = 'application/x-plate-slice';
// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
export const CLIPBOARD_FRAGMENT_MIME = 'application/x-plate-fragment';

export const readFragmentData = (get: (mime: string) => string) =>
  get(CLIPBOARD_SLICE_MIME) ||
  get(CLIPBOARD_FRAGMENT_MIME) ||
  get('application/x-editor-fragment');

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
  return typeof data === 'object' && data !== null && plainTextPastes.has(data);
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
  readonly schema: CompiledKit['schema'];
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

interface Registration {
  readonly format: PluginDataTransferFormatDeclaration;
  readonly owner: CompiledPluginEntry;
  readonly priority: number;
}

const allowed =
  /*#__PURE__*/
  words('accept decode encode mimeType priority scope');

export function compileTransferFormats(
  rows: ReadonlyArray<{
    formats: readonly PluginDataTransferFormatDeclaration[];
    owner: CompiledPluginEntry;
  }>
) {
  const entries: Registration[] = [];
  const bad = (msg: string): never => {
    throw new TypeError(msg);
  };
  for (const { formats, owner } of rows) {
    const label = `Plate format owner "${owner.key}"`;
    const declared = new Set<string>();
    for (const format of formats) {
      const { mimeType, priority = 0, scope } = format;
      if (
        typeof mimeType !== 'string' ||
        !/^[^\s/]+\/[^\s/]+$/.test(mimeType)
      ) {
        bad(`${label} must use a MIME type.`);
      }
      if (declared.has(mimeType)) {
        bad(
          `${label} must declare "${mimeType}" once with decode and encode in the same object.`
        );
      }
      declared.add(mimeType);
      const id = `Plate format "${owner.key}/${mimeType}"`;
      for (const field of Object.keys(format)) {
        if (!allowed.has(field)) bad(`${id} has unknown field "${field}".`);
      }
      for (const field of ['accept', 'decode', 'encode'] as const) {
        if (
          format[field] !== undefined &&
          typeof format[field] !== 'function'
        ) {
          bad(`${id} field "${field}" must be a function.`);
        }
      }
      if (!format.decode && !format.encode) {
        bad(`${id} must define decode or encode.`);
      }
      if (!Number.isFinite(priority)) bad(`${id} priority must be finite.`);
      if (scope !== undefined && scope !== 'document') {
        bad(`${label} has unknown scope "${String(scope)}".`);
      }
      if (!scope && !owner.handle.spec.schema && !owner.handle.spec.node) {
        bad(
          `${label} must declare an element or property schema binding, or use document scope.`
        );
      }
      entries.push({ format, owner, priority });
    }
  }
  entries.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.owner.key.localeCompare(b.owner.key) ||
      a.format.mimeType.localeCompare(b.format.mimeType)
  );
  const claims = new Map<string, Registration>();
  for (const entry of entries) {
    for (const dir of ['decode', 'encode'] as const) {
      if (!entry.format[dir]) continue;
      const mime = entry.format.mimeType;
      const key = `${entry.priority}:${dir}:${mime}`;
      const prev = claims.get(key);
      if (
        prev &&
        (entry.format.scope === 'document' || prev.format.scope === 'document')
      ) {
        bad(
          `Plate formats "${prev.owner.key}/${mime}" and "${entry.owner.key}/${mime}" have equal priority and competing ${dir} claims.`
        );
      }
      claims.set(key, entry);
    }
  }
  return entries;
}

export function snapshotTransferFormats(
  editor: Editor,
  entries: readonly Registration[]
) {
  const { kit } = editor;
  const get = (target: unknown) => {
    if (typeof target === 'string') return kit.pluginsByKey.get(target);
    if (!isObj(target) || typeof target.key !== 'string') return undefined;
    const entry = kit.pluginsByKey.get(target.key);
    const handle = 'handle' in target ? target.handle : target;
    return entry &&
      isObj(handle) &&
      'spec' in handle &&
      getPluginLineage(handle as any) === getPluginLineage(entry.handle)
      ? entry
      : undefined;
  };
  const registry = {
    get,
    has: (target: unknown) => Boolean(get(target)),
    type: (target: unknown) => get(target)?.elementType,
  };
  return entries.map(({ format, owner }) => ({
    context: {
      editor,
      mimeType: format.mimeType,
      pluginState: editor.plugin(owner.handle).store.get(),
      registry,
      schema: kit.schema,
    },
    format,
  }));
}

export const reportTransferError = (error: unknown) => {
  if (typeof reportError === 'function') reportError(error);
  else console.error(error);
};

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
  const rawFormats = getEditorPluginRuntime(editor)?.transferFormats;
  if (!rawFormats?.length) return null;
  const formats = snapshotTransferFormats(editor, rawFormats);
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
        state: editor.read,
      };
      if (format.accept && !format.accept(ctx)) continue;
      const decoded = format.decode(ctx);
      if (decoded == null) continue;
      if (!ContentSlice.isContentSlice(decoded)) {
        throw new TypeError(`Expected a content slice from ${format.mimeType}`);
      }
      return ContentSlice.fromJSON(decoded);
    } catch (error) {
      (onError ?? reportTransferError)(error);
    }
  }
  return null;
}

export function ensureTransferFormatsService(): void {
  registerTransferFormatsService({
    compile: compileTransferFormats,
    decode: decodePluginTransferFormats,
    snapshot: snapshotTransferFormats,
  });
}
