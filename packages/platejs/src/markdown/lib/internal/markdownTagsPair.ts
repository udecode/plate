import type { MdxJsxAttribute, Position, Root } from '../mdast';
import {
  HTML_VOID_TAGS,
  type MarkdownTagElement,
  type MarkdownTagRegistry,
  type TagData,
  type TagInfo,
  type Token,
} from './markdownTagsTokenizer';

export type TagTreeNode = {
  children?: TagTreeNode[];
  data?: TagData;
  position?: Position;
  type: string;
  value?: string;
};

type Marker = {
  flow: boolean;
  position: Position;
  raw: string;
  tag: TagInfo;
  type: 'markdownTagMarker';
};

const LINE_BREAK_TRAILING_SPACES = /\r?\n[ \t]*$/;

const isPairedTag = (tag: TagInfo) =>
  !tag.selfClosing && !HTML_VOID_TAGS.has(tag.name.toLowerCase());

const toMdxAttributes = (
  attributes: TagInfo['attributes']
): MdxJsxAttribute[] =>
  attributes.map(({ name, value }) => ({
    name,
    type: 'mdxJsxAttribute',
    value,
  }));

const isSpaceOnlyText = (node: TagTreeNode) =>
  node.type === 'text' && (node.value ?? '').trim() === '';

const closeUnclosed = (element: TagTreeNode) => {
  const tag = element.data?.markdownTag;
  const last = element.children?.at(-1);

  if (tag) tag.repair = 'unclosed';
  if (last?.position && element.position) {
    element.position = {
      end: { ...last.position.end },
      start: element.position.start,
    };
  }
};

const makeSubParagraph = (
  paragraph: TagTreeNode,
  children: TagTreeNode[]
): TagTreeNode => {
  const start = children[0]?.position?.start;
  const end = children.at(-1)?.position?.end;

  return {
    ...paragraph,
    children,
    position: start && end ? { end, start } : paragraph.position,
  };
};

export const createFromMarkdown = (tags: MarkdownTagRegistry) => {
  type CompileContext = {
    enter: (node: unknown, token: Token) => void;
    exit: (token: Token) => void;
    sliceSerialize: (token: Token) => string;
  };
  const marker = (flow: boolean) =>
    function enterMarker(this: CompileContext, token: Token) {
      this.enter(
        {
          flow,
          raw: this.sliceSerialize(token),
          tag: token.plateTag,
          type: 'markdownTagMarker',
        },
        token
      );
    };
  const exit = function (this: CompileContext, token: Token) {
    this.exit(token);
  };

  const isOpeningBlockMarker = (node: TagTreeNode): node is TagTreeNode => {
    if (node.type !== 'markdownTagMarker') return false;
    const { tag } = node as unknown as Marker;

    return !tag.closing && isPairedTag(tag) && tags.get(tag.name) === 'block';
  };

  const isUnclosedInParagraph = (
    kids: readonly TagTreeNode[],
    startIndex: number,
    name: string
  ): boolean => {
    let depth = 0;

    for (let i = startIndex; i < kids.length; i += 1) {
      const child = kids[i];

      if (child?.type !== 'markdownTagMarker') continue;
      const { tag } = child as unknown as Marker;

      if (tag.name !== name || tag.selfClosing) continue;
      depth += tag.closing ? -1 : 1;
      if (depth <= 0) return false;
    }

    return depth > 0;
  };

  const findPeelableParagraphOpeners = (
    kids: readonly TagTreeNode[]
  ): Readonly<{
    afterKids: TagTreeNode[];
    beforeKids: TagTreeNode[];
    openers: TagTreeNode[];
  }> | null => {
    for (let i = 0; i < kids.length; i += 1) {
      const candidate = kids[i];

      if (!candidate || !isOpeningBlockMarker(candidate)) continue;

      const atStart = kids.slice(0, i).every(isSpaceOnlyText);
      const prev = i > 0 ? kids[i - 1] : undefined;
      const afterLineBreak =
        !atStart &&
        prev?.type === 'text' &&
        LINE_BREAK_TRAILING_SPACES.test(prev.value ?? '');

      if (!atStart && !afterLineBreak) continue;

      const openers: TagTreeNode[] = [];
      let cursor = i;

      while (cursor < kids.length) {
        while (cursor < kids.length && isSpaceOnlyText(kids[cursor])) {
          cursor += 1;
        }
        const current = kids[cursor];

        if (!current || !isOpeningBlockMarker(current)) break;
        const { tag } = current as unknown as Marker;

        if (!isUnclosedInParagraph(kids, cursor, tag.name)) break;

        let nextIdx = cursor + 1;

        while (nextIdx < kids.length && isSpaceOnlyText(kids[nextIdx])) {
          nextIdx += 1;
        }
        // Only peel when another registered block opener immediately follows
        // (e.g. `<details><summary>...`), never when prose follows a stray tag.
        if (!kids[nextIdx] || !isOpeningBlockMarker(kids[nextIdx])) break;

        openers.push(current);
        cursor = nextIdx;
      }

      if (openers.length === 0) continue;

      const beforeKids: TagTreeNode[] = [];

      if (afterLineBreak && prev) {
        beforeKids.push(...kids.slice(0, i - 1));
        const trimmedPrev = (prev.value ?? '').replace(
          LINE_BREAK_TRAILING_SPACES,
          ''
        );

        if (trimmedPrev.length > 0) {
          beforeKids.push({ ...prev, value: trimmedPrev });
        }
      }

      return {
        afterKids: kids.slice(cursor),
        beforeKids,
        openers,
      };
    }

    return null;
  };

  const hasLaterFlowCloser = (
    siblings: readonly TagTreeNode[],
    afterIndex: number,
    name: string
  ): boolean => {
    let depth = 0;

    for (let i = afterIndex + 1; i < siblings.length; i += 1) {
      const sibling = siblings[i];

      if (sibling?.type === 'markdownTagMarker') {
        const { tag } = sibling as unknown as Marker;

        if (tag.name !== name || !isPairedTag(tag)) continue;
        depth += tag.closing ? -1 : 1;
        if (depth < 0) return true;
      } else if (sibling?.type === 'paragraph' && sibling.children) {
        const peeled = findPeelableParagraphOpeners(sibling.children);

        if (peeled) {
          for (const opener of peeled.openers) {
            if ((opener as unknown as Marker).tag.name === name) {
              depth += 1;
            }
          }
        }
      }
    }

    return false;
  };

  const peelParagraphOpeners = (
    paragraph: TagTreeNode,
    siblings: readonly TagTreeNode[],
    siblingIndex: number
  ): TagTreeNode[] => {
    const kids = paragraph.children ?? [];
    const peeled = findPeelableParagraphOpeners(kids);

    if (!peeled) return [paragraph];

    const matchedOpeners: TagTreeNode[] = [];
    let unpeeledIndex = peeled.openers.length;

    for (let i = 0; i < peeled.openers.length; i += 1) {
      const opener = peeled.openers[i];
      const { tag } = opener as unknown as Marker;

      if (!hasLaterFlowCloser(siblings, siblingIndex, tag.name)) {
        unpeeledIndex = i;
        break;
      }
      matchedOpeners.push({ ...opener, flow: true } as TagTreeNode);
    }

    if (matchedOpeners.length === 0) return [paragraph];

    const out: TagTreeNode[] = [];

    if (peeled.beforeKids.length > 0) {
      out.push(makeSubParagraph(paragraph, peeled.beforeKids));
    }
    out.push(...matchedOpeners);
    const tailKids = [
      ...peeled.openers.slice(unpeeledIndex),
      ...peeled.afterKids,
    ];

    if (tailKids.length > 0) {
      out.push(makeSubParagraph(paragraph, tailKids));
    }

    return out;
  };

  // Tags pair among siblings of one container, so an unbalanced tag can never
  // escape its paragraph, list item or block quote. Leading unclosed block
  // openers on a paragraph peel into the enclosing flow container when a
  // matching flow closing tag follows there (e.g.
  // `<details><summary>Title</summary>\n\nBody\n\n</details>`).
  const pair = (parent: TagTreeNode) => {
    if (!parent.children) return;
    const out: TagTreeNode[] = [];
    const stack: TagTreeNode[] = [];
    const current = () => stack.at(-1)?.children ?? out;
    const processChild = (child: TagTreeNode) => {
      if (child.type !== 'markdownTagMarker') {
        pair(child);
        current().push(child);

        return;
      }
      const { flow, position, raw, tag } = child as unknown as Marker;

      if (tag.closing) {
        const index = stack.findLastIndex(
          (element) =>
            (element as unknown as MarkdownTagElement).name === tag.name
        );

        if (index === -1) {
          current().push({
            data: { markdownTagRepair: 'unmatched' },
            position,
            type: 'html',
            value: raw,
          });

          return;
        }
        for (const inner of stack.splice(index + 1).reverse()) {
          closeUnclosed(inner);
        }
        const element = stack.pop();

        if (element?.data?.markdownTag) {
          element.data.markdownTag.close = position;
        }
        if (element?.position) {
          element.position = {
            end: { ...position.end },
            start: element.position.start,
          };
        }

        return;
      }

      const element = {
        attributes: toMdxAttributes(tag.attributes),
        children: [],
        data: { markdownTag: { open: position, raw } },
        name: tag.name,
        position: { end: { ...position.end }, start: { ...position.start } },
        type: flow ? 'mdxJsxFlowElement' : 'mdxJsxTextElement',
      } as TagTreeNode;

      current().push(element);
      if (isPairedTag(tag)) {
        stack.push(element);
      }
    };

    const siblings = parent.children;

    for (let i = 0; i < siblings.length; i += 1) {
      const child = siblings[i];

      if (parent.type !== 'paragraph' && child.type === 'paragraph') {
        for (const piece of peelParagraphOpeners(child, siblings, i)) {
          processChild(piece);
        }
      } else {
        processChild(child);
      }
    }
    for (const open of stack.reverse()) closeUnclosed(open);
    parent.children = out;
  };

  return {
    enter: { markdownTagFlowTag: marker(true), markdownTagText: marker(false) },
    exit: { markdownTagFlowTag: exit, markdownTagText: exit },
    transforms: [
      (tree: Root) => {
        pair(tree);
      },
    ],
  };
};
