import { type Descendant, type Editor, isElementNode } from '../core';
import { getTransferFormats } from '../core/editor-plugins';
import {
  editorHtmlTransfers,
  reportTransferError,
} from '../core/transfer-formats';
import {
  encodeEditorFragment,
  serializeClipboardSliceHtml,
} from './html-clipboard';

function collectTransferPlainText(nodes: readonly Descendant[]): string {
  const walk = (n: Descendant): string =>
    isElementNode(n) ? n.children.map(walk).join('') : n.text;
  return nodes.map(walk).join('\n');
}

/**
 * Writes a serialized document fragment or ContentSlice into a DOM DataTransfer
 * across `application/x-editor-fragment`, `text/html`, and `text/plain`.
 */
export function writeDataTransferFragment(
  editor: Editor,
  dataTransfer: DataTransfer,
  sliceOrNodes:
    | readonly Descendant[]
    | {
        readonly content?: readonly Descendant[];
        readonly fragment?: readonly Descendant[];
        readonly toJSON?: () => unknown;
      },
  options?: Readonly<{ readonly mimeType?: string }>
): readonly string[] {
  const isArray = Array.isArray(sliceOrNodes);
  const sliceObj = isArray
    ? null
    : (sliceOrNodes as {
        readonly content?: readonly Descendant[];
        readonly fragment?: readonly Descendant[];
        readonly toJSON?: () => unknown;
      });
  const payload =
    sliceObj && typeof sliceObj.toJSON === 'function'
      ? sliceObj.toJSON()
      : sliceOrNodes;
  const nodes: readonly Descendant[] = isArray
    ? (sliceOrNodes as readonly Descendant[])
    : Array.isArray(sliceObj?.content)
      ? sliceObj.content
      : Array.isArray(sliceObj?.fragment)
        ? sliceObj.fragment
        : [];
  const mapped = editorHtmlTransfers.get(editor)?.encode(nodes);
  const htmlBody =
    mapped === undefined ? serializeClipboardSliceHtml(editor, nodes) : mapped;
  const encoded = encodeEditorFragment({ slice: payload, version: 1 });
  const written = new Set<string>();
  const write = (mime: string, value: string) => {
    dataTransfer.setData(mime, value);
    written.add(mime);
  };
  try {
    write(options?.mimeType ?? 'application/x-editor-fragment', encoded);
  } catch {
    /* Some clipboard hosts only support text MIME types. */
  }
  for (const { format, context } of getTransferFormats(editor)) {
    if (!format.encode || written.has(format.mimeType)) continue;
    try {
      const data = format.encode({ ...context, slice: payload });
      if (typeof data === 'string' && data.length) write(format.mimeType, data);
    } catch (error) {
      reportTransferError(error);
    }
  }
  if (htmlBody !== null && !written.has('text/html')) {
    write('text/html', htmlBody);
  }
  if (!written.has('text/plain')) {
    write('text/plain', collectTransferPlainText(nodes));
  }
  return [...written];
}
