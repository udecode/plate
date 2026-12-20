import type { Path } from '../../../core';
import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxResourceOmitted,
} from '../../internal/diagnostics';
import type { DocxDiagnostic } from '../../internal/types';
import {
  type CompiledBlock,
  type CompiledBlockCommon,
  type CompiledComment,
  type CompiledCommentMarker,
  type CompiledDocxDocument,
  type CompiledFootnote,
  type CompiledInline,
  type CompiledLinkRevision,
  type CompiledParagraph,
  type CompiledTableCell,
  type CompiledTableRow,
  isQuoteParagraphBlock,
  type PendingBlock,
  type PendingBlockBase,
  type PendingCompiledDocx,
  type PendingFootnote,
  type PendingInline,
} from './compileAstTypes';
import { renderLatexToOmml } from './mathOmml';
import {
  type DocxBlobSource,
  resolveDocxImage,
  resolveDocxLinkUrl,
} from './outputSafety';

const splitNewlinesInText = (
  inline: Extract<PendingInline, { kind: 'text' }>
): CompiledInline[] => {
  const { lookMarks, marks, placeholder, previousMarks, reviewRun, text } =
    inline;

  if (!/[\r\n]/.test(text)) {
    return [
      {
        kind: 'text',
        ...(lookMarks ? { lookMarks } : {}),
        ...(marks ? { marks } : {}),
        ...(placeholder !== undefined ? { placeholder } : {}),
        ...(previousMarks ? { previousMarks } : {}),
        ...(reviewRun ? { reviewRun } : {}),
        text,
      },
    ];
  }
  const parts = text.split(/\r\n?|\n/);
  const out: CompiledInline[] = [];

  parts.forEach((part, index) => {
    if (part.length > 0 || parts.length === 1) {
      out.push({
        kind: 'text',
        ...(lookMarks ? { lookMarks } : {}),
        ...(marks ? { marks } : {}),
        ...(placeholder !== undefined ? { placeholder } : {}),
        ...(previousMarks ? { previousMarks } : {}),
        ...(reviewRun ? { reviewRun } : {}),
        text: part,
      });
    }
    if (index < parts.length - 1) {
      out.push({
        kind: 'lineBreak',
        ...(reviewRun ? { reviewRun } : {}),
      });
    }
  });

  return out;
};

const hasPlainText = (inlines: readonly CompiledInline[]): boolean =>
  inlines.some((inline) => {
    if (inline.kind === 'text') return inline.text.trim().length > 0;
    if (inline.kind === 'link') return hasPlainText(inline.children);

    return false;
  });

const stripPendingMeta = <T extends PendingBlockBase>(
  block: T
): Omit<T, 'roots' | 'sourcePath' | 'sourceRoot' | 'voidAnchors'> &
  CompiledBlockCommon => {
  const {
    roots: _roots,
    sourcePath: _sourcePath,
    sourceRoot: _sourceRoot,
    voidAnchors,
    ...rest
  } = block;
  const commentMarkers = voidAnchors?.filter(
    (inline): inline is CompiledCommentMarker =>
      inline.kind === 'commentRangeStart' || inline.kind === 'commentRangeEnd'
  );

  return {
    ...rest,
    ...(commentMarkers?.length ? { commentMarkers } : {}),
  };
};

const resolveInlinesAsync = async (
  inlines: readonly PendingInline[],
  options: Readonly<{
    allowRemoteImages: boolean;
    blobs?: DocxBlobSource;
    signal?: AbortSignal;
  }>,
  diagnostics: DocxDiagnostic[]
): Promise<CompiledInline[]> => {
  const out: CompiledInline[] = [];

  for (const inline of inlines) {
    throwIfDocxAborted(options.signal);
    switch (inline.kind) {
      case 'voidAnchor': {
        break;
      }
      case 'text': {
        out.push(...splitNewlinesInText(inline));
        break;
      }
      case 'footnoteReference': {
        if (inline.id !== undefined) {
          out.push({ ...inline, id: inline.id });
        } else {
          diagnostics.push(
            docxLossyContent({
              feature: 'footnote',
              message: `Footnote reference "${inline.ref}" has no matching definition in the document body and was exported as plain text.`,
            })
          );
          out.push({
            kind: 'text',
            marks: { script: 'sup' },
            ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
            text: `[${inline.ref}]`,
          });
        }
        break;
      }
      case 'lineBreak':
      case 'wordField':
      case 'mention':
      case 'commentRangeStart':
      case 'commentRangeEnd':
      case 'bookmarkStart':
      case 'bookmarkEnd': {
        out.push(inline);
        break;
      }
      case 'link': {
        const resolvedChildren = await resolveInlinesAsync(
          inline.children,
          options,
          diagnostics
        );
        const link = resolveDocxLinkUrl(inline.url);

        if (link.kind === 'unwrapped') {
          if (link.diagnostic) diagnostics.push(link.diagnostic);
          out.push(...resolvedChildren);
        } else {
          let compiledLinkRev: CompiledLinkRevision | undefined;

          if (inline.linkRevision) {
            if (inline.linkRevision.kind === 'urlChange') {
              const prevLink = resolveDocxLinkUrl(
                inline.linkRevision.previousUrl
              );

              if (prevLink.kind !== 'unwrapped') {
                compiledLinkRev = {
                  kind: 'urlChange',
                  previousTarget: prevLink.target,
                  previousTargetKind: prevLink.kind,
                  revision: inline.linkRevision.revision,
                };
              }
            } else {
              compiledLinkRev = inline.linkRevision;
            }
          }
          out.push({
            children: resolvedChildren,
            kind: 'link',
            ...(compiledLinkRev ? { linkRevision: compiledLinkRev } : {}),
            target: link.target,
            targetKind: link.kind,
          });
        }
        break;
      }
      case 'inlineEquation': {
        const { omml } = await renderLatexToOmml(inline.latex, 'inline');
        const previousRendered = inline.previousLatex
          ? await renderLatexToOmml(inline.previousLatex, 'inline')
          : undefined;
        const previousOmml = previousRendered?.omml;

        throwIfDocxAborted(options.signal);
        out.push({
          kind: 'inlineEquation',
          latex: inline.latex,
          omml,
          ...(previousOmml ? { previousOmml } : {}),
          ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
        });
        break;
      }
      case 'inlineImage': {
        const resolution = await resolveDocxImage(inline.url, options);

        if (resolution.ok) {
          const { url: _url, ...rest } = inline;

          out.push({ ...rest, image: resolution.image });
        } else {
          const alt = inline.alt?.trim() ?? '';

          diagnostics.push(
            docxResourceOmitted({
              feature: 'image',
              impact:
                resolution.unsafeScript && alt.length > 0
                  ? 'lossless'
                  : 'lossy',
              message: `An image was omitted because ${resolution.reason}.`,
            })
          );
          if (alt.length > 0) {
            out.push({
              kind: 'text',
              ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
              text: alt,
            });
          }
        }
        break;
      }
    }
  }

  return out;
};

const resolveBlocksAsync = async (
  blocks: readonly PendingBlock[],
  options: Readonly<{
    allowRemoteImages: boolean;
    blobs?: DocxBlobSource;
    signal?: AbortSignal;
  }>,
  diagnostics: DocxDiagnostic[]
): Promise<CompiledBlock[]> => {
  const out: CompiledBlock[] = [];

  for (const block of blocks) {
    throwIfDocxAborted(options.signal);

    switch (block.kind) {
      case 'paragraph': {
        const { children, ...rest } = stripPendingMeta(block);

        out.push({
          ...rest,
          children: await resolveInlinesAsync(children, options, diagnostics),
        });
        break;
      }
      case 'horizontalRule':
      case 'pageBreak': {
        out.push(stripPendingMeta(block));
        break;
      }
      case 'blockquote':
      case 'toc': {
        const { children, ...rest } = stripPendingMeta(block);

        out.push({
          ...rest,
          children: await resolveBlocksAsync(children, options, diagnostics),
        });
        break;
      }
      case 'footnoteDefinition': {
        diagnostics.push(
          docxLossyContent({
            feature: 'footnote',
            message: `Unreferenced footnote definition "${block.ref}" was flattened into body paragraphs.`,
          })
        );
        const { children, ref, ...common } = stripPendingMeta(block);

        out.push(
          {
            ...common,
            children: [{ kind: 'text', text: ref }],
            kind: 'paragraph',
          },
          ...(await resolveBlocksAsync(children, options, diagnostics))
        );
        break;
      }
      case 'blockEquation': {
        const { previousLatex, ...rest } = stripPendingMeta(block);
        const { omml } = await renderLatexToOmml(rest.latex, 'block');
        const previousRendered = previousLatex
          ? await renderLatexToOmml(previousLatex, 'block')
          : undefined;
        const previousOmml = previousRendered?.omml;

        throwIfDocxAborted(options.signal);
        out.push({
          ...rest,
          omml,
          ...(previousOmml ? { previousOmml } : {}),
        });
        break;
      }
      case 'blockImage': {
        const {
          caption: pendingCaption,
          previousUrl,
          url,
          ...rest
        } = stripPendingMeta(block);
        const caption = pendingCaption
          ? await resolveInlinesAsync(pendingCaption, options, diagnostics)
          : undefined;
        const resolution = await resolveDocxImage(url, options);
        const prevResolution = previousUrl
          ? await resolveDocxImage(previousUrl, options)
          : undefined;

        if (resolution.ok) {
          out.push({
            ...rest,
            ...(caption && caption.length > 0 ? { caption } : {}),
            image: resolution.image,
            ...(prevResolution?.ok
              ? { previousImage: prevResolution.image }
              : {}),
          });
        } else {
          const alt = rest.alt?.trim() ?? '';
          const hasCaption = caption !== undefined && hasPlainText(caption);
          const hasSurvivingText = hasCaption || alt.length > 0;

          diagnostics.push(
            docxResourceOmitted({
              feature: 'image',
              impact:
                resolution.unsafeScript && hasSurvivingText
                  ? 'lossless'
                  : 'lossy',
              message: `An image was omitted because ${resolution.reason}.`,
            })
          );
          const fallbackBlocks: CompiledParagraph[] = [];

          if (alt.length > 0) {
            fallbackBlocks.push({
              children: [{ kind: 'text', text: alt }],
              kind: 'paragraph',
            });
          }
          if (caption && caption.length > 0) {
            fallbackBlocks.push({
              children: caption,
              kind: 'paragraph',
            });
          }
          const first = fallbackBlocks[0];
          const last = fallbackBlocks.at(-1);

          if (first && last) {
            const startMarkers = rest.commentMarkers?.filter(
              (marker) => marker.kind === 'commentRangeStart'
            );
            const endMarkers = rest.commentMarkers?.filter(
              (marker) => marker.kind === 'commentRangeEnd'
            );

            fallbackBlocks[0] = {
              ...first,
              ...(startMarkers?.length
                ? { children: [...startMarkers, ...first.children] }
                : {}),
              ...(rest.listItem ? { listItem: rest.listItem } : {}),
              ...(rest.reviewBlockStart
                ? { reviewBlockStart: rest.reviewBlockStart }
                : {}),
            };
            const lastIndex = fallbackBlocks.length - 1;
            const updatedLast = fallbackBlocks[lastIndex];

            if (updatedLast) {
              fallbackBlocks[lastIndex] = {
                ...updatedLast,
                ...(endMarkers?.length
                  ? { children: [...updatedLast.children, ...endMarkers] }
                  : {}),
                ...(rest.reviewBlockEnd
                  ? { reviewBlockEnd: rest.reviewBlockEnd }
                  : {}),
              };
            }
            out.push(...fallbackBlocks);
          } else if (
            rest.commentMarkers?.length ||
            rest.listItem ||
            rest.reviewBlockStart ||
            rest.reviewBlockEnd
          ) {
            out.push({
              ...(rest.commentMarkers
                ? { commentMarkers: rest.commentMarkers }
                : {}),
              ...(rest.isCheckedTaskContinuation
                ? { isCheckedTaskContinuation: true }
                : {}),
              ...(rest.listItem ? { listItem: rest.listItem } : {}),
              ...(rest.mainBlockIndex !== undefined
                ? { mainBlockIndex: rest.mainBlockIndex }
                : {}),
              ...(rest.reviewBlockStart
                ? { reviewBlockStart: rest.reviewBlockStart }
                : {}),
              ...(rest.reviewBlockEnd
                ? { reviewBlockEnd: rest.reviewBlockEnd }
                : {}),
              children: rest.commentMarkers ? [...rest.commentMarkers] : [],
              kind: 'paragraph',
            });
          }
        }
        break;
      }
      case 'table': {
        const { rows: pendingRows, ...rest } = stripPendingMeta(block);
        const rows: CompiledTableRow[] = [];

        for (const { cells: pendingCells, ...rowRest } of pendingRows) {
          const cells: CompiledTableCell[] = [];

          for (const { children, ...cellRest } of pendingCells) {
            cells.push({
              ...cellRest,
              children: await resolveBlocksAsync(
                children,
                options,
                diagnostics
              ),
            });
          }
          rows.push({ ...rowRest, cells });
        }

        out.push({ ...rest, rows });
        break;
      }
    }
  }

  return out;
};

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

export const resolveCompiledDocxDocument = async (
  pending: PendingCompiledDocx,
  {
    allowRemoteImages = false,
    blobs,
    signal,
  }: Readonly<{
    allowRemoteImages?: boolean;
    blobs?: DocxBlobSource;
    signal?: AbortSignal;
  }>
): Promise<CompiledDocxDocument> => {
  const {
    diagnostics,
    mainStory,
    pendingCommentStories,
    pendingStoryRoots,
    renderedRoots,
    reviewBindings,
    reviewRecords,
  } = pending;

  throwIfDocxAborted(signal);

  const resolveOptions = { allowRemoteImages, blobs, signal };
  const resolvedBlocks = await resolveBlocksAsync(
    mainStory.blocks,
    resolveOptions,
    diagnostics
  );
  const resolvedStoryBlocks = new Map<string, readonly CompiledBlock[]>();

  for (const [rootKey, story] of pendingStoryRoots) {
    const blocks = await resolveBlocksAsync(
      story.blocks,
      resolveOptions,
      diagnostics
    );

    resolvedStoryBlocks.set(
      rootKey,
      blocks.length > 0 ? blocks : [{ children: [], kind: 'paragraph' }]
    );
  }
  const resolvedFootnotes: CompiledFootnote[] = [];

  for (const entry of mainStory.footnotes) {
    const blocks = await resolveBlocksAsync(
      entry.blocks,
      resolveOptions,
      diagnostics
    );

    resolvedFootnotes.push({
      blocks:
        blocks.length > 0 ? blocks : [{ children: [], kind: 'paragraph' }],
      id: entry.id,
      ref: entry.ref,
    });
  }
  const resolvedComments: CompiledComment[] = [];

  for (const entry of pendingCommentStories) {
    const blocks = await resolveBlocksAsync(
      entry.story.blocks,
      resolveOptions,
      diagnostics
    );

    resolvedComments.push({
      blocks:
        blocks.length > 0 ? blocks : [{ children: [], kind: 'paragraph' }],
      comment: entry.comment,
      id: entry.id,
      paragraphId: entry.paragraphId,
    });
  }

  throwIfDocxAborted(signal);

  return Object.freeze({
    blocks: resolvedBlocks,
    comments: resolvedComments,
    diagnostics,
    footnotes: resolvedFootnotes,
    renderedRoots,
    reviewBindings,
    reviewRecords,
    ...(resolvedStoryBlocks.size > 0
      ? { storyBlocks: resolvedStoryBlocks }
      : {}),
  });
};
