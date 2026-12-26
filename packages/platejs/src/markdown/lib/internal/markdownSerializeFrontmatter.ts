import { type Descendant, isElementNode, sameValue } from '../../../core';
import type { EditorDocumentValue, MarkdownDiagnostic } from '../types';
import type { SerializeMdContext } from './conversionTypes';
import {
  BYTE_ORDER_MARK,
  hasMarkdownFrontmatterShape,
  isMarkdownFrontmatter,
  MARKDOWN_FRONTMATTER_KEY,
  opensMarkdownFrontmatterFence,
  readMarkdownFrontmatter,
  writeMarkdownFrontmatter,
} from './markdownFrontmatter';
import { getMarkdownParser } from './markdownParser';
import type { MarkdownRuntime } from './markdownRuntime';
import { getMarkdownStringifier } from './markdownStringifier';

export type MarkdownFrontmatterOmitted = Extract<
  MarkdownDiagnostic,
  { code: 'markdown-frontmatter-omitted' }
>;

export const FRONTMATTER_OMITTED_MESSAGES: Record<
  MarkdownFrontmatterOmitted['reason'],
  string
> = {
  format: 'its format is neither "yaml" nor "toml"',
  shape:
    'it is not an object of exactly a string "format" and a string "value"',
  unreadable: 'the written block would not read back as the same value',
};

export const writeStoredMarkdownFrontmatter = (
  document: EditorDocumentValue
):
  | Readonly<{ block: string }>
  | Readonly<{ reason: MarkdownFrontmatterOmitted['reason'] }>
  | null => {
  const stored = document.meta?.[MARKDOWN_FRONTMATTER_KEY];

  if (stored === undefined) return null;
  if (!hasMarkdownFrontmatterShape(stored)) return { reason: 'shape' };
  if (!isMarkdownFrontmatter(stored)) return { reason: 'format' };

  const block = writeMarkdownFrontmatter(stored);

  return block === null ? { reason: 'unreadable' } : { block };
};

const withoutElementIds = (nodes: readonly Descendant[]): Descendant[] =>
  nodes.map((node) => {
    if (!isElementNode(node)) return node;

    const { id: _id, ...kept } = node;

    return { ...kept, children: withoutElementIds(node.children) };
  });

const isFittedEmptyDocument = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue
) => {
  const fitted = runtime.state.schema.fitDocument({ children: [] }).children;

  if (document.children.length !== fitted.length) return false;

  return sameValue(
    withoutElementIds(document.children),
    withoutElementIds(fitted)
  );
};

// mdast types name only `yaml`; remark-frontmatter's TOML preset emits `toml`.
const isFrontmatterKind = (kind: string | undefined) =>
  kind === 'yaml' || kind === 'toml';

/**
 * Reads the output as a UTF-8 file gives it back: each lone surrogate
 * replaced, with and without the byte-order mark a file read may drop.
 */
const readsBackMarkdownFrontmatter = (
  runtime: MarkdownRuntime,
  context: SerializeMdContext,
  data: string
) => {
  const readsBlock = (form: string) => {
    if (!opensMarkdownFrontmatterFence(form)) return false;

    const file = form.toWellFormed();

    if (readMarkdownFrontmatter(file)) return true;
    if (context.remarkPlugins.length === 0) return false;

    return isFrontmatterKind(
      getMarkdownParser(runtime).parse(file).children[0]?.type
    );
  };

  return (
    readsBlock(data) ||
    (data.startsWith(BYTE_ORDER_MARK) && readsBlock(data.slice(1)))
  );
};

export const writeMarkdownDocument = (
  runtime: MarkdownRuntime,
  context: SerializeMdContext,
  frontmatter: string | null,
  writeBody: () => Readonly<{
    data: string;
    emptyRootHasBom: boolean;
    lastKind: string | undefined;
  }>
) => {
  if (
    frontmatter !== null &&
    isFittedEmptyDocument(runtime, context.document)
  ) {
    const { emptyRootHasBom } = getMarkdownStringifier(
      runtime,
      context.remarkStringifyOptions
    );

    return `${emptyRootHasBom ? BYTE_ORDER_MARK : ''}${frontmatter}`;
  }

  const { data, emptyRootHasBom, lastKind } = writeBody();
  const insertAfterRootByteOrderMark = (text: string, body: string) => {
    const rootMarkLength =
      body.startsWith(BYTE_ORDER_MARK) && emptyRootHasBom ? 1 : 0;

    return `${body.slice(0, rootMarkLength)}${text}${body.slice(rootMarkLength)}`;
  };

  if (frontmatter !== null) {
    return insertAfterRootByteOrderMark(frontmatter, data);
  }
  if (!readsBackMarkdownFrontmatter(runtime, context, data)) return data;

  // mdast-util-to-markdown adds a final line ending only when the output lacks
  // one, so a body that ends in raw HTML may end in the HTML's line ending.
  const bodyLessFinalLineEnding =
    lastKind !== 'html' && data.endsWith('\n') ? data.slice(0, -1) : data;

  return insertAfterRootByteOrderMark('\n', bodyLessFinalLineEnding);
};
