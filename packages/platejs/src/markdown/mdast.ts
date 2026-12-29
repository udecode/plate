export interface Point {
  column: number;
  line: number;
  offset?: number;
}

export interface Position {
  end: Point;
  start: Point;
}

export interface UnistNode {
  data?: Record<string, unknown>;
  position?: Position;
  type: string;
}

interface UnistLiteral extends UnistNode {
  value: string;
}

export interface Text extends UnistLiteral {
  type: 'text';
}

export interface Html extends UnistLiteral {
  type: 'html';
}

export interface InlineCode extends UnistLiteral {
  type: 'inlineCode';
}

interface Break extends UnistNode {
  type: 'break';
}

interface ThematicBreak extends UnistNode {
  type: 'thematicBreak';
}

interface Code extends UnistLiteral {
  lang?: string | null;
  meta?: string | null;
  type: 'code';
}

interface Yaml extends UnistLiteral {
  type: 'yaml';
}

interface Toml extends UnistLiteral {
  type: 'toml';
}

interface Math extends UnistLiteral {
  meta?: string | null;
  type: 'math';
}

interface InlineMath extends UnistLiteral {
  type: 'inlineMath';
}

export interface Definition extends UnistNode {
  identifier: string;
  label?: string | null;
  title?: string | null;
  type: 'definition';
  url: string;
}

export interface FootnoteReference extends UnistNode {
  identifier: string;
  label?: string | null;
  type: 'footnoteReference';
}

export interface FootnoteDefinition extends UnistNode {
  children: BlockContent[];
  identifier: string;
  label?: string | null;
  type: 'footnoteDefinition';
}

export interface Image extends UnistNode {
  alt?: string | null;
  title?: string | null;
  type: 'image';
  url: string;
}

interface ImageReference extends UnistNode {
  alt?: string | null;
  identifier: string;
  label?: string | null;
  referenceType: 'collapsed' | 'full' | 'shortcut';
  type: 'imageReference';
}

export interface Link extends UnistNode {
  children: PhrasingContent[];
  title?: string | null;
  type: 'link';
  url: string;
}

interface LinkReference extends UnistNode {
  children: PhrasingContent[];
  identifier: string;
  label?: string | null;
  referenceType: 'collapsed' | 'full' | 'shortcut';
  type: 'linkReference';
}

export interface Emphasis extends UnistNode {
  children: PhrasingContent[];
  type: 'emphasis';
}

export interface Strong extends UnistNode {
  children: PhrasingContent[];
  type: 'strong';
}

export interface Delete extends UnistNode {
  children: PhrasingContent[];
  type: 'delete';
}

export interface Paragraph extends UnistNode {
  children: PhrasingContent[];
  type: 'paragraph';
}

export interface Heading extends UnistNode {
  children: PhrasingContent[];
  depth: 1 | 2 | 3 | 4 | 5 | 6;
  type: 'heading';
}

export interface Blockquote extends UnistNode {
  children: Array<BlockContent | DefinitionContent>;
  type: 'blockquote';
}

export interface ListItem extends UnistNode {
  checked?: boolean | null;
  children: Array<BlockContent | DefinitionContent>;
  spread?: boolean | null;
  type: 'listItem';
}

export interface List extends UnistNode {
  children: ListItem[];
  ordered?: boolean | null;
  spread?: boolean | null;
  start?: number | null;
  type: 'list';
}

type AlignType = 'center' | 'left' | 'right' | null;

export interface TableCell extends UnistNode {
  children: PhrasingContent[];
  type: 'tableCell';
}

export interface TableRow extends UnistNode {
  children: TableCell[];
  type: 'tableRow';
}

interface Table extends UnistNode {
  align?: AlignType[] | null;
  children: TableRow[];
  type: 'table';
}

interface MdxJsxAttributeValueExpression {
  type: 'mdxJsxAttributeValueExpression';
  value: string;
}

export interface MdxJsxAttribute {
  name: string;
  type: 'mdxJsxAttribute';
  value?: MdxJsxAttributeValueExpression | string | null;
}

export interface MdxJsxExpressionAttribute {
  type: 'mdxJsxExpressionAttribute';
  value: string;
}

export interface MdxJsxFlowElement extends UnistNode {
  attributes: Array<MdxJsxAttribute | MdxJsxExpressionAttribute>;
  children: RootContent[];
  name: string | null;
  type: 'mdxJsxFlowElement';
}

export interface MdxJsxTextElement extends UnistNode {
  attributes: Array<MdxJsxAttribute | MdxJsxExpressionAttribute>;
  children: PhrasingContent[];
  name: string | null;
  type: 'mdxJsxTextElement';
}

export interface MdxTextExpression extends UnistLiteral {
  type: 'mdxTextExpression';
}

export interface MdxFlowExpression extends UnistLiteral {
  type: 'mdxFlowExpression';
}

interface MdxjsEsm extends UnistLiteral {
  type: 'mdxjsEsm';
}

/**
 * Native Obsidian/Reflect wikilink or embed MDAST node (`[[target#heading|alias]]`,
 * `[[target#^blockId]]`, `![[target]]`).
 */
export interface MdWikilink extends UnistNode {
  alias?: string;
  blockId?: string;
  embed?: boolean;
  heading?: string;
  target: string;
  type: 'wikilink';
}

export type DefinitionContent = Definition | FootnoteDefinition;

export type PhrasingContent =
  | Break
  | Delete
  | Emphasis
  | FootnoteReference
  | Html
  | Image
  | ImageReference
  | InlineCode
  | InlineMath
  | Link
  | LinkReference
  | MdxJsxTextElement
  | MdxTextExpression
  | MdWikilink
  | Strong
  | Text;

export type BlockContent =
  | Blockquote
  | Code
  | Heading
  | Html
  | List
  | Math
  | MdxFlowExpression
  | MdxJsxFlowElement
  | MdxjsEsm
  | Paragraph
  | Table
  | ThematicBreak
  | Toml
  | Yaml;

export type RootContent =
  | BlockContent
  | DefinitionContent
  | ListItem
  | PhrasingContent
  | TableCell
  | TableRow;

/** Standard `mdast` document root node consumed by `decodeMdast` and returned by `encodeMdast`. */
export interface Root extends UnistNode {
  children: RootContent[];
  type: 'root';
}

export type Parent =
  | Blockquote
  | Delete
  | Emphasis
  | FootnoteDefinition
  | Heading
  | Link
  | LinkReference
  | List
  | ListItem
  | MdxJsxFlowElement
  | MdxJsxTextElement
  | Paragraph
  | Root
  | Strong
  | Table
  | TableCell
  | TableRow;

export type Nodes = Parent | RootContent;

type WalkParent = UnistNode & { children: UnistNode[] };

const isParentNode = (node: UnistNode): node is WalkParent =>
  Array.isArray((node as Partial<WalkParent>).children);

type WalkTest<TNode extends UnistNode> =
  | string
  | ((node: UnistNode) => node is TNode)
  | ((node: UnistNode) => boolean);

/**
 * Depth-first pre-order tree walker for MDAST/UNIST trees.
 *
 * Returning a number resumes iteration of `parent.children` at that index
 * without descending into the removed node. Replacing `parent.children[index]`
 * in place and returning `undefined` descends into the replacement node.
 */
export function walkMdast<TNode extends UnistNode = UnistNode>(
  tree: UnistNode,
  test: WalkTest<TNode>,
  visitor: (
    node: TNode,
    index: number | undefined,
    parent: WalkParent | undefined
  ) => number | undefined | void
): void {
  const matches =
    typeof test === 'string' ? (node: UnistNode) => node.type === test : test;

  const visitNode = (
    node: UnistNode,
    index: number | undefined,
    parent: WalkParent | undefined
  ): number | undefined => {
    let current = node;

    if (matches(current)) {
      const next = visitor(current as TNode, index, parent);

      if (typeof next === 'number') {
        return next;
      }

      if (parent !== undefined && index !== undefined) {
        const updated = parent.children[index];

        if (!updated) return undefined;
        current = updated;
      }
    }

    if (isParentNode(current)) {
      const { children } = current;

      for (let i = 0; i < children.length;) {
        const nextIndex = visitNode(children[i], i, current);

        i = typeof nextIndex === 'number' ? nextIndex : i + 1;
      }
    }

    return undefined;
  };

  visitNode(tree, undefined, undefined);
}
