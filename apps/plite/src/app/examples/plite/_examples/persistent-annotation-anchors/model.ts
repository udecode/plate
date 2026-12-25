import {
  type createEditor,
  type Path,
  type Point,
  type Range,
  type Value,
  childrenGet,
  isElementNode,
} from 'platejs';

export type BlockRowDescriptor = {
  childTexts: string[];
  path: Path;
  text: string;
};

export type AnnotationData = {
  kind: string;
  label: string;
  tone?: string;
};

export type ResolvedAnchorEntry = Readonly<{
  data: AnnotationData;
  id: string;
  range: Range | null;
}>;

export const createChildren = (left = 'alpha', right = 'beta'): Value => [
  {
    type: 'paragraph',
    children: [{ text: left }],
  },
  {
    type: 'paragraph',
    children: [{ text: right }],
  },
];

export const getBlockRows = (
  value: ReadonlyArray<Value[number]>
): BlockRowDescriptor[] =>
  value.flatMap((node, index) => {
    if (!isElementNode(node)) {
      return [];
    }

    const childTexts = node.children.flatMap((child) =>
      'text' in child ? [String(child.text)] : []
    );

    if (childTexts.length === 0) {
      return [];
    }

    return [
      {
        childTexts,
        path: [index],
        text: childTexts.join(''),
      },
    ];
  });

export const getLeafPathByText = (
  editor: ReturnType<typeof createEditor>,
  match: (text: string) => boolean
) => {
  const value = childrenGet(editor);

  for (const [blockIndex, node] of value.entries()) {
    if (!('children' in node)) {
      continue;
    }

    for (const [childIndex, child] of node.children.entries()) {
      if ('text' in child && match(String(child.text))) {
        return [blockIndex, childIndex] as Path;
      }
    }
  }

  throw new Error('Missing matching text leaf');
};

export const getPointBeforeText = (
  editor: ReturnType<typeof createEditor>,
  textToFind: string
): Point => {
  const value = childrenGet(editor);

  for (const [blockIndex, node] of value.entries()) {
    if (!('children' in node)) {
      continue;
    }

    for (const [childIndex, child] of node.children.entries()) {
      if (!('text' in child)) {
        continue;
      }

      const offset = String(child.text).indexOf(textToFind);

      if (offset !== -1) {
        return { path: [blockIndex, childIndex], offset };
      }
    }
  }

  throw new Error(`Missing text: ${textToFind}`);
};

export const getRangeInsideText = (
  editor: ReturnType<typeof createEditor>,
  textToFind: string,
  startOffset: number,
  endOffset: number
): Range => {
  const value = childrenGet(editor);

  for (const [blockIndex, node] of value.entries()) {
    if (!('children' in node)) {
      continue;
    }

    for (const [childIndex, child] of node.children.entries()) {
      if (!('text' in child)) {
        continue;
      }

      const offset = String(child.text).indexOf(textToFind);

      if (offset !== -1) {
        const path = [blockIndex, childIndex];

        return {
          anchor: { path, offset: offset + startOffset },
          focus: { path, offset: offset + endOffset },
        };
      }
    }
  }

  throw new Error(`Missing text: ${textToFind}`);
};

export const getBlockRowByText = (
  value: ReadonlyArray<Value[number]>,
  match: (text: string) => boolean
) => getBlockRows(value).find((row) => match(row.text)) ?? null;

export const getOutline = (value: ReadonlyArray<Value[number]>) =>
  getBlockRows(value)
    .map((row) => row.text)
    .join('|');

export const toBlockOffset = (row: BlockRowDescriptor, point: Point) => {
  const childIndex = point.path[1] ?? 0;
  const leadingLength = row.childTexts
    .slice(0, childIndex)
    .reduce((sum, text) => sum + text.length, 0);

  return leadingLength + point.offset;
};
