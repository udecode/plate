export type {
  Delete as MdDelete,
  Emphasis as MdEmphasis,
  InlineCode as MdInlineCode,
  List as MdList,
  ListItem as MdListItem,
  /** Standard `mdast` document root returned by `encodeMdast` and accepted by `decodeMdast`. */
  Root as MdRoot,
  RootContent as MdRootContent,
  Strong as MdStrong,
  Text as MdText,
} from 'mdast';

export type {
  MdxJsxFlowElement as MdMdxJsxFlowElement,
  MdxJsxTextElement as MdMdxJsxTextElement,
} from 'mdast-util-mdx';
export type { MdWikilink } from '../../lib/plugin/MarkdownNodeMapping';
