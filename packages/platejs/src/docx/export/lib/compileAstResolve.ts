import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxResourceOmitted,
} from '../../internal/diagnostics';
import type { DocxDiagnostic } from '../../internal/types';
import {
  hasPlainText,
  type ResolveAsyncOptions,
  resolveInlinesAsync,
  stripPendingMeta,
} from './compileAstResolveInlines';
import type {
  CompiledBlock,
  CompiledComment,
  CompiledDocxDocument,
  CompiledFootnote,
  CompiledParagraph,
  CompiledTableCell,
  CompiledTableRow,
  PendingBlock,
  PendingCompiledDocx,
} from './compileAstTypes';
import { renderLatexToOmml } from './mathOmml';
import { type DocxBlobSource, resolveDocxImage } from './outputSafety';

export {
  collectQuoteDiagnostics,
  extractMainStoryFootnotes,
} from './compileStoryFootnotes';

const resolveBlocksAsync = async (
  blocks: readonly PendingBlock[],
  options: ResolveAsyncOptions,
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

  const resolveOptions: ResolveAsyncOptions = {
    allowRemoteImages,
    blobs,
    signal,
  };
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
