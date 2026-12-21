import { getTransferFormats } from './editor-plugins';
import type { Editor } from './editor-types';
import { isFunction } from './plugin-utils';
import { reportTransferError } from './transfer-formats';
import { ContentSlice } from './tree-api';

export { createEditorUpdate } from './editor-update';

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
