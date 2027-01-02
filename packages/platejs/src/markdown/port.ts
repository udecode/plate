import {
  type DocumentJSON,
  type Editor,
  isElementNode,
  isTextNode,
  type NodeJSON,
} from '../core';
import type { MarkdownPort } from '../core/ai-ports';
import { flat } from '../core/rewrite';
import { parseMarkdown, parseMarkdownPlaceholders } from './parse';
import { compileEditorCodec, type MarkdownCodec } from './rules/codec';
import { serializeMarkdownWithCodec } from './serialize';
import { markdownStream } from './stream';

/** Most levels of elements without a Markdown rule that are opened up to get to their text. */
const MAX_UNWRAPS = 8;

/** Puts what is in the elements at these paths in their place, and text without a block in a paragraph. */
function unwrap(
  codec: MarkdownCodec,
  nodes: readonly NodeJSON[],
  paths: ReadonlySet<string>,
  parent = ''
): readonly NodeJSON[] {
  return nodes.flatMap((node, index): readonly NodeJSON[] => {
    if (!isElementNode(node)) return [node];
    const path = `${parent}${index}`;
    const children = unwrap(codec, node.children, paths, `${path}.`);
    if (!paths.has(path)) return [{ ...node, children }];
    if (codec.schema.isVoid(node)) return [];
    return !codec.schema.isInline(node) &&
      children.every(
        (child) => isTextNode(child) || codec.schema.isInline(child)
      )
      ? [{ type: codec.registry.type('paragraph') ?? 'paragraph', children }]
      : children;
  });
}

function encodeAll(editor: Editor, nodes: readonly NodeJSON[]): string {
  const codec = compileEditorCodec(editor);
  let children = nodes;
  for (let level = 0; ; level += 1) {
    const result = serializeMarkdownWithCodec(
      codec,
      { children },
      { lossPolicy: 'allow' },
      [],
      true
    );
    if (!result.ok) return '';
    const dropped = new Set(
      result.diagnostics.flatMap((diagnostic) =>
        diagnostic.code === 'markdown-unsupported-node' &&
        diagnostic.action === 'dropped' &&
        diagnostic.model?.path
          ? [diagnostic.model.path.join('.')]
          : []
      )
    );
    // Text in an element that Markdown has no sign for is still text that a reader needs.
    const next =
      dropped.size > 0 && level < MAX_UNWRAPS
        ? unwrap(codec, children, dropped)
        : children;
    if (next === children) return result.data.trimEnd();
    children = next;
  }
}

/** A plugin whose rule throws loses the marks of its own block, and the rest of the document stays readable. */
function encode(editor: Editor, nodes: readonly NodeJSON[]): string {
  try {
    return encodeAll(editor, nodes);
  } catch {
    return nodes.length > 1
      ? nodes.map((node) => encode(editor, [node])).join('\n\n')
      : nodes.map(flat).join('');
  }
}

/** Markdown for readers and writers that go on when Markdown cannot say something, such as an AI agent. */
export const markdownPort: MarkdownPort = {
  encode,
  parse(editor, text) {
    const result = parseMarkdown(text, editor, {
      lossPolicy: 'allow',
      mode: 'slice',
    });
    return result.ok ? result.slice.content : null;
  },
  parseDocument(target, text) {
    if (text === undefined) {
      return { children: [{ type: 'paragraph', children: [] }] };
    }
    if (typeof text !== 'string') {
      throw new TypeError('Expected Markdown string');
    }
    const result = Array.isArray(target)
      ? parseMarkdown(text, {
          lossPolicy: 'allow',
          mode: 'document',
          plugins: target,
        })
      : parseMarkdown(text, target as Editor, {
          lossPolicy: 'allow',
          mode: 'document',
        });
    if (!result.ok) throw new Error('Invalid Markdown');
    return result.document as DocumentJSON;
  },
  parts(editor, text, tag) {
    const result = parseMarkdownPlaceholders(editor, text, {
      lossPolicy: 'allow',
      tag,
    });
    return result.ok
      ? result.segments.map((part) =>
          part.kind === 'nodes' ? part.nodes : part.ref
        )
      : null;
  },
  stream(editor) {
    const stream = markdownStream(editor, {
      lossPolicy: 'allow',
      mode: 'blocks',
    });
    return {
      finish() {
        const result = stream.finish();
        return result.ok ? result.slice.content : null;
      },
      set(text) {
        const result = stream.set(text);
        return result.ok ? result.nodes : null;
      },
    };
  },
};
