import {
  type Editor,
  type Value,
  isElementNode,
  nodesInsert,
  nodesRemove,
  selectionSet,
} from 'platejs';

const richImageSvg =
  'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 640 240%22%3E%3Crect width=%22640%22 height=%22240%22 fill=%22%23f8fafc%22/%3E%3Cpath d=%22M0 190 150 94l90 62 116-86 284 120v50H0z%22 fill=%22%23bfdbfe%22/%3E%3Ccircle cx=%22518%22 cy=%2262%22 r=%2238%22 fill=%22%23f59e0b%22/%3E%3Ctext x=%2232%22 y=%2250%22 font-family=%22Arial%22 font-size=%2228%22 fill=%22%23111827%22%3EMarkdown asset%3C/text%3E%3C/svg%3E';

const fixtureParagraphs = [
  'Native DOM pagination document. This paragraph is intentionally long so browser word wrapping and selection ownership remain visible inside page frames.',
  'Second paragraph for wrapping and flow. Blocks flow across pages while the editor keeps one canonical document and one editable DOM owner.',
  'Third paragraph adds content pressure. Every visible line remains selectable, editable, and tied to its native browser range.',
];

const stressFixture = 'pagination-stress';

const createPaginationTableRows = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    children: [
      {
        children: [{ text: index === 0 ? 'Markdown' : `Row ${index + 1}` }],
        type: 'table-cell',
      },
      {
        children: [{ text: index === 0 ? 'Plite node' : `Cell ${index + 1}` }],
        type: 'table-cell',
      },
      {
        children: [{ text: index === 0 ? 'Paged' : `Block ${index + 1}` }],
        type: 'table-cell',
      },
    ],
    type: 'table-row',
  }));

const createStressSection = (index: number): Value =>
  Array.from({ length: 6 }, (_, paragraphIndex) => ({
    children: [
      {
        text: `Stress section ${index + 1}.${paragraphIndex + 1}. ${
          fixtureParagraphs[(index + paragraphIndex) % fixtureParagraphs.length]
        } ${fixtureParagraphs[(index + paragraphIndex + 1) % fixtureParagraphs.length]}`,
      },
    ],
    paginationFixture: stressFixture,
    type: 'paragraph',
  }));

export const createInitialValue = ({
  longBlockPages,
  stressPages,
  tableRows,
}: {
  longBlockPages: number;
  stressPages: number;
  tableRows: number;
}): Value => [
  ...Array.from({ length: 7 }, (_, section) =>
    fixtureParagraphs.map((text, index) => ({
      children: [
        {
          text: `${text} Section ${section + 1}.${
            section === 0 && index === 1
              ? ` ${text}`.repeat(longBlockPages * 20)
              : ''
          }`,
        },
      ],
      type: 'paragraph',
    }))
  ).flat(),
  {
    children: [{ text: 'Rich Markdown pagination proof' }],
    type: 'heading-one',
  },
  {
    children: [
      { text: 'This mixed block carries ' },
      { bold: true, text: 'strong' },
      { text: ', ' },
      { italic: true, text: 'emphasis' },
      { text: ', inline ' },
      { code: true, text: 'code' },
      { text: ', and strikethrough text.' },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'A blockquote remains native editable content.' }],
    type: 'block-quote',
  },
  {
    checked: true,
    children: [{ text: 'Task list item rendered as rich text.' }],
    type: 'check-list-item',
  },
  {
    children: [
      {
        text: 'const page = layout.pages[0]\nexpect(page.content.width).toBeGreaterThan(0)',
      },
    ],
    language: 'ts',
    type: 'code-block',
  },
  { children: createPaginationTableRows(tableRows), type: 'table' },
  { children: [{ text: '' }], type: 'image', url: richImageSvg },
  { children: [{ text: '' }], type: 'thematic-break' },
  {
    children: [{ text: 'Final paragraph after structured content.' }],
    type: 'paragraph',
  },
  ...Array.from({ length: stressPages }, (_, index) =>
    createStressSection(index)
  ).flat(),
];

export const syncPaginationTableRows = (editor: Editor, tableRows: number) => {
  editor.update((tx) => {
    const tableIndex = tx
      .children()
      .findIndex((node) => isElementNode(node) && node.type === 'table');
    const table = tx.children()[tableIndex];

    if (tableIndex === -1 || !isElementNode(table)) return;
    selectionSet(tx, null);
    for (let index = table.children.length - 1; index >= tableRows; index--) {
      nodesRemove(tx, { at: [tableIndex, index] });
    }
    if (table.children.length < tableRows) {
      nodesInsert(
        tx,
        createPaginationTableRows(tableRows).slice(table.children.length),
        { at: [tableIndex, table.children.length] }
      );
    }
  });
};

export const syncPaginationStressPages = (
  editor: Editor,
  stressPages: number
) => {
  editor.update((tx) => {
    const children = tx.children();
    const stressIndexes = children.flatMap((node, index) =>
      isElementNode(node) && node.paginationFixture === stressFixture
        ? [index]
        : []
    );
    const insertAt = children.length - stressIndexes.length;

    for (let index = stressIndexes.length - 1; index >= 0; index--) {
      nodesRemove(tx, { at: [stressIndexes[index]] });
    }
    const blocks = Array.from({ length: stressPages }, (_, index) =>
      createStressSection(index)
    ).flat();
    if (blocks.length > 0) nodesInsert(tx, blocks, { at: [insertAt] });
  });
};
