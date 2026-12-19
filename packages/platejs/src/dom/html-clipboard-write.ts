import { type Descendant, type Editor, isElementNode } from '../core';
import {
  attachFragmentMetadataToHtml,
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
): void {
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
  const htmlBody = serializeClipboardSliceHtml(editor, nodes);
  const encoded = encodeEditorFragment({ slice: payload, version: 1 });
  try {
    dataTransfer.setData(
      options?.mimeType ?? 'application/x-editor-fragment',
      encoded
    );
  } catch {
    // Ignore non-serializable custom payloads.
  }
  dataTransfer.setData(
    'text/html',
    attachFragmentMetadataToHtml(htmlBody, encoded, 'x-editor-fragment', false)
  );
  dataTransfer.setData('text/plain', collectTransferPlainText(nodes));

  // Run registered plugin `dataTransferFormats` encode hooks (highest priority wins per MIME type).
  const collected: Array<{
    readonly entry: { readonly handle: { readonly spec: unknown } };
    readonly fmt: {
      readonly encode?: (ctx: Record<string, unknown>) => unknown;
      readonly mimeType?: string;
      readonly priority?: number;
    };
    readonly order: number;
  }> = [];
  let order = 0;
  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as unknown as Record<string, unknown>;
    const lists = [spec.dataTransferFormats, spec.formats];
    if (Array.isArray(spec.dependencies)) {
      for (const dep of spec.dependencies) {
        if (dep && typeof dep === 'object' && 'formats' in dep) {
          lists.push((dep as { readonly formats?: unknown }).formats);
        }
      }
    }
    for (const raw of lists) {
      if (!Array.isArray(raw)) continue;
      for (const item of raw) {
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as { encode?: unknown }).encode === 'function'
        ) {
          const currentOrder = order;
          order += 1;
          collected.push({
            entry,
            fmt: item as (typeof collected)[number]['fmt'],
            order: currentOrder,
          });
        }
      }
    }
  }
  collected.sort((a, b) => {
    const pa = typeof a.fmt.priority === 'number' ? a.fmt.priority : 0;
    const pb = typeof b.fmt.priority === 'number' ? b.fmt.priority : 0;
    if (pb !== pa) return pb - pa;
    return a.order - b.order;
  });
  const writtenMimes = new Set<string>();
  for (const { entry, fmt } of collected) {
    if (!fmt.mimeType || writtenMimes.has(fmt.mimeType)) continue;
    try {
      let pluginState: unknown;
      try {
        pluginState = editor.plugin(entry.handle as any)?.store?.get?.();
      } catch {
        pluginState = (entry.handle.spec as { readonly initialState?: unknown })
          .initialState;
      }
      const res = fmt.encode?.({ editor, pluginState, slice: payload });
      if (typeof res === 'string' && res.length > 0) {
        dataTransfer.setData(fmt.mimeType, res);
        writtenMimes.add(fmt.mimeType);
      }
    } catch (error) {
      console.error(error);
    }
  }
}
