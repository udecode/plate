import type { Path } from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import type { DocxDiagnostic } from '../../internal/types';
import {
  isQuoteParagraphBlock,
  type PendingBlock,
  type PendingFootnote,
  type PendingInline,
} from './compileAstTypes';

const POSITIVE_INT_REF_RE = /^[1-9]\d*$/;

export const extractMainStoryFootnotes = (
  blocks: readonly PendingBlock[],
  diagnostics: DocxDiagnostic[]
): Readonly<{
  blocks: PendingBlock[];
  footnotes: readonly PendingFootnote[];
}> => {
  const defByRef = new Map<
    string,
    Extract<PendingBlock, { kind: 'footnoteDefinition' }>
  >();

  const collectDefinitions = (items: readonly PendingBlock[]) => {
    for (const block of items) {
      if (block.kind === 'footnoteDefinition') {
        if (block.ref && !defByRef.has(block.ref)) {
          defByRef.set(block.ref, block);
        }
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        collectDefinitions(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            collectDefinitions(cell.children);
          }
        }
      }
    }
  };

  collectDefinitions(blocks);
  if (defByRef.size === 0) {
    return { blocks: [...blocks], footnotes: [] };
  }

  const usedIds = new Set<number>();
  const referencedDefs = new Set<
    Extract<PendingBlock, { kind: 'footnoteDefinition' }>
  >();
  const refCounts = new Map<string, number>();
  const footnotes: PendingFootnote[] = [];

  const allocateId = (ref: string): number => {
    if (POSITIVE_INT_REF_RE.test(ref)) {
      const parsed = Number.parseInt(ref, 10);

      if (Number.isSafeInteger(parsed) && parsed > 0 && !usedIds.has(parsed)) {
        usedIds.add(parsed);

        return parsed;
      }
    }
    let candidate = 1;

    while (usedIds.has(candidate)) candidate += 1;
    usedIds.add(candidate);

    return candidate;
  };

  const bindInlines = (inlines: PendingInline[]) => {
    for (const inline of inlines) {
      if (inline.kind === 'footnoteReference') {
        const def = defByRef.get(inline.ref);

        if (def) {
          const priorCount = refCounts.get(inline.ref) ?? 0;

          refCounts.set(inline.ref, priorCount + 1);
          if (priorCount === 1) {
            diagnostics.push(
              docxLossyContent({
                feature: 'footnote',
                message: `Footnote "${inline.ref}" was referenced multiple times and exported as separate Word footnotes.`,
              })
            );
          }
          const id = allocateId(inline.ref);

          inline.id = id;
          referencedDefs.add(def);
          footnotes.push({ blocks: def.children, id, ref: inline.ref });
        }
      } else if (inline.kind === 'link') {
        bindInlines(inline.children);
      }
    }
  };

  const bindBlocks = (items: readonly PendingBlock[]): PendingBlock[] => {
    const out: PendingBlock[] = [];

    for (const block of items) {
      if (block.kind === 'footnoteDefinition') {
        out.push(block);
        continue;
      }
      if (block.kind === 'paragraph') {
        bindInlines(block.children);
      } else if (block.kind === 'blockImage' && block.caption) {
        bindInlines(block.caption);
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        block.children = bindBlocks(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            cell.children = bindBlocks(cell.children);
          }
        }
      }
      out.push(block);
    }

    return out;
  };

  const pruneReferencedDefs = (
    items: readonly PendingBlock[]
  ): PendingBlock[] => {
    const out: PendingBlock[] = [];

    for (const block of items) {
      if (block.kind === 'footnoteDefinition') {
        if (referencedDefs.has(block)) continue;
        out.push(block);
        continue;
      }
      if (block.kind === 'blockquote' || block.kind === 'toc') {
        block.children = pruneReferencedDefs(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            cell.children = pruneReferencedDefs(cell.children);
          }
        }
      }
      out.push(block);
    }

    return out;
  };

  const bound = bindBlocks(blocks);
  const pruned = pruneReferencedDefs(bound);

  return { blocks: pruned, footnotes };
};

const writesQuoteParagraphAt = (
  block: PendingBlock | undefined,
  end: -1 | 0
): boolean => {
  if (!block || block.kind !== 'blockquote') return false;
  if (block.children.length === 0) return true;
  const child = block.children.at(end);

  return (
    child !== undefined &&
    (isQuoteParagraphBlock(child) ||
      (child.kind === 'blockquote' && writesQuoteParagraphAt(child, end)))
  );
};

export const collectQuoteDiagnostics = (
  blocks: readonly PendingBlock[],
  commentId?: string
): DocxDiagnostic[] => {
  const diagnostics: DocxDiagnostic[] = [];
  const place = (path: Path) =>
    commentId === undefined
      ? path.join('.')
      : `${path.join('.')} in comment ${commentId}`;
  const warn = (path: Path, message: string) => {
    diagnostics.push({
      code: 'lossy-content',
      feature: 'quote-structure',
      impact: 'lossy',
      message,
      path,
      severity: 'warning',
      ...(commentId === undefined ? {} : { sourceId: commentId }),
    });
  };
  const visit = (items: readonly PendingBlock[], parentPath: Path) => {
    items.forEach((block, index) => {
      const path = block.sourcePath ?? [...parentPath, index];

      if (block.kind === 'blockquote') {
        const previous = items[index - 1];

        if (
          previous?.kind === 'blockquote' &&
          writesQuoteParagraphAt(previous, -1) &&
          writesQuoteParagraphAt(block, 0)
        ) {
          warn(
            path,
            `The quote at ${place(path)} joins the quote before it in Word.`
          );
        }
        block.children.forEach((child, childIndex) => {
          const childPath = child.sourcePath ?? [...path, childIndex];

          if (child.kind === 'blockquote') {
            warn(
              childPath,
              `The quote at ${place(childPath)} merges into the quote around it in Word.`
            );
          } else if (!isQuoteParagraphBlock(child)) {
            warn(
              childPath,
              `The block at ${place(childPath)} exports outside its quote.`
            );
          }
        });
        visit(block.children, path);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            visit(cell.children, path);
          }
        }
      } else if (block.kind === 'footnoteDefinition') {
        visit(block.children, path);
      }
    });
  };

  visit(blocks, []);

  return diagnostics;
};
