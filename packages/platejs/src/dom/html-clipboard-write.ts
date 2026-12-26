import { type Descendant, type Editor, isElementNode } from '../core';
import {
  editorHtmlTransfers,
  encodePluginTransferFormats,
} from '../core/transfer-formats';
import {
  encodeEditorFragment,
  serializeClipboardSliceHtml,
} from './html-clipboard';

type TransferSliceInput = {
  readonly content?: readonly Descendant[];
  readonly fragment?: readonly Descendant[];
  readonly toJSON?: () => unknown;
};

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
  sliceOrNodes: readonly Descendant[] | TransferSliceInput,
  options?: Readonly<{ readonly mimeType?: string }>
): readonly string[] {
  const sliceObj = Array.isArray(sliceOrNodes)
    ? null
    : (sliceOrNodes as TransferSliceInput);
  const payload =
    typeof sliceObj?.toJSON === 'function' ? sliceObj.toJSON() : sliceOrNodes;
  const nodes: readonly Descendant[] = sliceObj
    ? (sliceObj.content ?? sliceObj.fragment ?? [])
    : (sliceOrNodes as readonly Descendant[]);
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
  encodePluginTransferFormats(editor, dataTransfer, payload, written);
  if (htmlBody !== null && !written.has('text/html')) {
    write('text/html', htmlBody);
  }
  if (!written.has('text/plain')) {
    write('text/plain', collectTransferPlainText(nodes));
  }
  return [...written];
}
