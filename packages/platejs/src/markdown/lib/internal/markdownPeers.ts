import remarkParse from 'remark-parse';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';

export type MarkdownPeers = Readonly<{
  remarkParse: typeof remarkParse;
  remarkStringify: typeof remarkStringify;
  unified: typeof unified;
}>;

const markdownPeers: MarkdownPeers = {
  remarkParse,
  remarkStringify,
  unified,
};

export const getMarkdownPeers = (): MarkdownPeers => markdownPeers;
