import type { Editor } from './editor-types';
import { isObj } from './plugin-utils';
import {
  getPluginLineage,
  type CompiledPluginEntry,
  type CompiledKit,
} from './plugins';
import type { ContentSlice } from './tree-api';

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
export const CLIPBOARD_SLICE_MIME = 'application/x-plate-slice';
// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
export const CLIPBOARD_FRAGMENT_MIME = 'application/x-plate-fragment';

export function readFragmentData(get: (mime: string) => string) {
  return (
    get(CLIPBOARD_SLICE_MIME) ||
    get(CLIPBOARD_FRAGMENT_MIME) ||
    get('application/x-editor-fragment')
  );
}

export function embeddedFragment(html: string) {
  const match =
    /data-(?:plate-slice|plate-fragment|editor-fragment)=(?:"([^"]*)"|'([^']*)')/i.exec(
      html
    );
  return (match?.[1] ?? match?.[2])
    ?.replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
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
    const binary = globalThis.atob(raw);
    const bytes =
      utf8 && typeof globalThis.TextDecoder === 'function'
        ? new globalThis.TextDecoder().decode(
            Uint8Array.from(binary, (c) => c.charCodeAt(0))
          )
        : binary;
    return parse(bytes) ?? parse(decodeURIComponent(bytes));
  } catch {
    return null;
  }
}

export function encodeEditorFragment(payload: unknown): string {
  const encoded = encodeURIComponent(JSON.stringify(payload));
  return typeof globalThis.btoa === 'function' ? globalThis.btoa(encoded) : '';
}

export const editorHtmlTransfers = new WeakMap<
  Editor,
  {
    parse: (html: string) => ReadonlyArray<import('./types').Descendant>;
    serialize: (nodes: ReadonlyArray<import('./types').Descendant>) => string;
    decode: (
      data: string,
      snapshot: {
        getData: (type: string) => string;
        types: readonly string[];
        files?: unknown;
      }
    ) => ContentSlice | null | undefined;
    encode: (
      nodes: ReadonlyArray<import('./types').Descendant>
    ) => string | null | undefined;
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
        getData: (type: string) => string;
        types: readonly string[];
        files: unknown;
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
  readonly owner: CompiledPluginEntry;
  readonly format: PluginDataTransferFormatDeclaration;
  readonly priority: number;
}

const allowed = new Set([
  'accept',
  'decode',
  'encode',
  'mimeType',
  'priority',
  'scope',
]);
export function compileTransferFormats(
  rows: ReadonlyArray<{
    owner: CompiledPluginEntry;
    formats: readonly PluginDataTransferFormatDeclaration[];
  }>
) {
  const entries: Registration[] = [];
  for (const { owner, formats } of rows) {
    const label = `Plate format owner "${owner.key}"`;
    const declared = new Set<string>();
    for (const format of formats) {
      const { mimeType, priority = 0, scope } = format;
      if (
        typeof mimeType !== 'string' ||
        !/^[^\s/]+\/[^\s/]+$/.test(mimeType)
      ) {
        throw new TypeError(`${label} must use a MIME type.`);
      }
      if (declared.has(mimeType)) {
        throw new TypeError(
          `${label} must declare "${mimeType}" once with decode and encode in the same object.`
        );
      }
      declared.add(mimeType);
      const id = `Plate format "${owner.key}/${mimeType}"`;
      for (const field of Object.keys(format)) {
        if (!allowed.has(field)) {
          throw new TypeError(`${id} has unknown field "${field}".`);
        }
      }
      for (const field of ['accept', 'decode', 'encode'] as const) {
        if (
          format[field] !== undefined &&
          typeof format[field] !== 'function'
        ) {
          throw new TypeError(`${id} field "${field}" must be a function.`);
        }
      }
      if (!format.decode && !format.encode) {
        throw new TypeError(`${id} must define decode or encode.`);
      }
      if (!Number.isFinite(priority)) {
        throw new TypeError(`${id} priority must be finite.`);
      }
      if (scope !== undefined && scope !== 'document') {
        throw new TypeError(`${label} has unknown scope "${String(scope)}".`);
      }
      if (!scope && !owner.handle.spec.schema && !owner.handle.spec.node) {
        throw new TypeError(
          `${label} must declare an element or property schema binding, or use document scope.`
        );
      }
      entries.push({ owner, format, priority });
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
    for (const direction of ['decode', 'encode'] as const) {
      if (!entry.format[direction]) continue;
      const mime = entry.format.mimeType;
      const key = [entry.priority, direction, mime].join(':');
      const prev = claims.get(key);
      if (
        prev &&
        (entry.format.scope === 'document' || prev.format.scope === 'document')
      ) {
        throw new TypeError(
          `Plate formats "${prev.owner.key}/${mime}" and "${entry.owner.key}/${mime}" have equal priority and competing ${direction} claims.`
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
    if (
      !isObj(target) ||
      !('key' in target) ||
      typeof target.key !== 'string'
    ) {
      return undefined;
    }
    const entry = kit.pluginsByKey.get(target.key);
    const handle = 'handle' in target ? target.handle : target;
    if (
      entry &&
      isObj(handle) &&
      'spec' in handle &&
      getPluginLineage(
        handle as Record<string, unknown> & typeof entry.handle
      ) === getPluginLineage(entry.handle)
    ) {
      return entry;
    }
    return undefined;
  };
  const registry = {
    get,
    has: (target: unknown) => Boolean(get(target)),
    type: (target: unknown) => get(target)?.elementType,
  };
  return entries.map(({ format, owner }) => ({
    format,
    context: {
      editor,
      registry,
      schema: kit.schema,
      mimeType: format.mimeType,
      pluginState: editor.plugin(owner.handle).store.get(),
    },
  }));
}

export function reportTransferError(error: unknown) {
  if (typeof reportError === 'function') {
    reportError(error);
  } else console.error(error);
}
