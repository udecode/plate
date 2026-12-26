import type { ElementNode, Path } from '../../../core';
import type {
  DocxBlock,
  DocxEncodedFragment,
  DocxTableCell,
  DocxTableRow,
} from '../../internal/docxMappingTypes.internal';
import {
  type PendingBlock,
  type PendingTableRow,
  readFragment,
} from './compileAstTypes';
import {
  applyElementBlockProps,
  collectElementProperties,
} from './compileBlockProps';
import { createInlineLowerer } from './compileInlineLowering';
import { copyDefinedKeys, SHARED_BLOCK_PROP_KEYS } from './compileStoryHelpers';
import type { StoryCompileState } from './compileStoryRuntime';

const LOWERED_PARAGRAPH_KEYS = [
  ...SHARED_BLOCK_PROP_KEYS,
  'bookmark',
  'bookmarkAliases',
  'codeLanguage',
  'namedBookmark',
  'style',
] as const;

const LOWERED_CELL_KEYS = [
  'backgroundColor',
  'borders',
  'colSpan',
  'rowSpan',
  'verticalAlign',
  'widthPct',
  'widthPx',
] as const;

const LOWERED_TABLE_KEYS = [
  'borders',
  'columnWidthsPx',
  'marginLeftPx',
] as const;

const LOWERED_IMAGE_KEYS = ['alt', 'heightPx', 'widthPx'] as const;

export const createStoryLowerer = (state: StoryCompileState) => {
  const inlineLowerer = createInlineLowerer(state);
  const { lowerInlines, pushFormatDiagnostic } = inlineLowerer;

  const lowerBlocks = (
    items: readonly DocxBlock[],
    rootsUsed: Set<string>,
    defaultRoot: string
  ): PendingBlock[] => {
    const out: PendingBlock[] = [];

    for (const item of items) {
      const fragment = readFragment(item);

      if (fragment) {
        for (const r of fragment.rootsUsed) rootsUsed.add(r);
        if (fragment.kind === 'blocks') {
          out.push(...fragment.blocks);
        } else if (fragment.inlines.length > 0) {
          out.push({
            children: fragment.inlines,
            kind: 'paragraph',
            roots: new Set(fragment.rootsUsed),
          });
        }
        continue;
      }

      const block = item as Exclude<DocxBlock, DocxEncodedFragment>;
      const blockRoots = new Set<string>([defaultRoot]);

      switch (block.kind) {
        case 'paragraph': {
          const children = lowerInlines(block.children, blockRoots);

          for (const r of blockRoots) rootsUsed.add(r);
          const lowered: Extract<PendingBlock, { kind: 'paragraph' }> = {
            children,
            ...(block.isCodeBlock ? { isCodeBlock: true } : {}),
            kind: 'paragraph',
            roots: blockRoots,
          };

          copyDefinedKeys(lowered, block, LOWERED_PARAGRAPH_KEYS);
          out.push(lowered);
          break;
        }
        case 'callout': {
          const bodyBlocks = lowerBlocks(
            block.children,
            blockRoots,
            defaultRoot
          );
          const icon = block.icon?.trim();
          const bg = block.backgroundColor
            ? { backgroundColor: block.backgroundColor }
            : {};
          const bodyCell = {
            ...bg,
            children:
              bodyBlocks.length > 0
                ? bodyBlocks
                : [
                    {
                      children: [],
                      kind: 'paragraph' as const,
                      roots: new Set([defaultRoot]),
                    },
                  ],
          };

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            borders: 'none',
            ...(block.variant ? { calloutVariant: block.variant } : {}),
            columnWidthsPx: icon ? [30, 594] : [624],
            isCallout: true,
            kind: 'table',
            roots: blockRoots,
            rows: [
              {
                cells: icon
                  ? [
                      {
                        ...bg,
                        children: [
                          {
                            children: [{ kind: 'text', text: icon }],
                            kind: 'paragraph',
                            roots: new Set([defaultRoot]),
                          },
                        ],
                        isCalloutIcon: true,
                        widthPx: 30,
                      },
                      bodyCell,
                    ]
                  : [bodyCell],
              },
            ],
          });
          break;
        }
        case 'table': {
          const rows: PendingTableRow[] = block.rows.map(
            (row: DocxTableRow) => ({
              cells: row.cells.map((cell: DocxTableCell) => {
                const cellRoots = new Set<string>([defaultRoot]);
                const loweredCell: PendingTableRow['cells'][number] = {
                  children: lowerBlocks(cell.children, cellRoots, defaultRoot),
                  ...(cell.header ? { header: true } : {}),
                };

                for (const r of cellRoots) blockRoots.add(r);
                copyDefinedKeys(loweredCell, cell, LOWERED_CELL_KEYS);

                return loweredCell;
              }),
              ...(row.cantSplit ? { cantSplit: true } : {}),
              ...(row.header ? { header: true } : {}),
              ...(row.minHeightPx !== undefined
                ? { minHeightPx: row.minHeightPx }
                : {}),
            })
          );

          for (const r of blockRoots) rootsUsed.add(r);
          const loweredTable: Extract<PendingBlock, { kind: 'table' }> = {
            kind: 'table',
            roots: blockRoots,
            rows,
          };

          copyDefinedKeys(loweredTable, block, LOWERED_TABLE_KEYS);
          out.push(loweredTable);
          break;
        }
        case 'blockImage': {
          const caption = block.caption
            ? lowerInlines(block.caption, blockRoots)
            : undefined;

          for (const r of blockRoots) rootsUsed.add(r);
          const loweredImg: Extract<PendingBlock, { kind: 'blockImage' }> = {
            ...(caption ? { caption } : {}),
            kind: 'blockImage',
            roots: blockRoots,
            url: block.url,
          };

          copyDefinedKeys(loweredImg, block, LOWERED_IMAGE_KEYS);
          out.push(loweredImg);
          break;
        }
        case 'blockEquation': {
          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            kind: 'blockEquation',
            latex: block.latex,
            roots: blockRoots,
          });
          break;
        }
        case 'horizontalRule':
        case 'pageBreak': {
          for (const r of blockRoots) rootsUsed.add(r);
          out.push({ kind: block.kind, roots: blockRoots });
          break;
        }
        case 'blockquote':
        case 'footnoteDefinition':
        case 'group':
        case 'toc': {
          const children = lowerBlocks(block.children, blockRoots, defaultRoot);

          for (const r of blockRoots) rootsUsed.add(r);
          if (block.kind === 'group') {
            out.push(...children);
          } else if (block.kind === 'footnoteDefinition') {
            out.push({
              children,
              kind: 'footnoteDefinition',
              ref: block.ref,
              roots: blockRoots,
            });
          } else if (block.kind === 'toc') {
            out.push({
              ...(block.captionCategory !== undefined
                ? { captionCategory: block.captionCategory }
                : {}),
              children,
              kind: 'toc',
              roots: blockRoots,
            });
          } else {
            out.push({ children, kind: 'blockquote', roots: blockRoots });
          }
          break;
        }
      }
    }

    return out;
  };

  return {
    ...inlineLowerer,
    applyElementBlockProps,
    collectElementProperties: (
      element: ElementNode,
      root: string,
      path: Path
    ) =>
      collectElementProperties(
        state,
        pushFormatDiagnostic,
        element,
        root,
        path
      ),
    lowerBlocks,
  };
};

export type StoryLowerer = ReturnType<typeof createStoryLowerer>;
