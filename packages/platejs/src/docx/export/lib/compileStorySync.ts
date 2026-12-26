import type { Editor, ElementNode, Path } from '../../../core';
import {
  docxPropertyDropped,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import {
  type EditorDocumentValue,
  type CompiledEditorSchema,
  MAIN_ROOT_KEY,
} from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import { extractMainStoryFootnotes } from './compileAstResolve';
import type {
  MainBlockRenderRecord,
  PendingBlock,
  PendingFootnote,
  PendingInline,
  StoryCompileResult,
  TextSpanRecord,
} from './compileAstTypes';
import type { CollectedDocxFormats } from './compileFormatRegistry';
import { createStoryBlockCompiler } from './compileStoryBlocks';
import { createStoryLowerer } from './compileStoryLowering';
import {
  createDocxStoryRuntime,
  type DroppedCounterMap,
  type StoryCompileState,
} from './compileStoryRuntime';
import type { ReviewProjection, ReviewRun } from './reviewProjection';
import type { DocxExportStyles } from './styles';

export const compileStorySync = (
  editor: Editor,
  storyDocument: EditorDocumentValue,
  storyName: string,
  formats: CollectedDocxFormats,
  styles: DocxExportStyles | undefined,
  review: ReviewProjection | undefined,
  diagnostics: DocxDiagnostic[],
  detachedSchema?: CompiledEditorSchema,
  storyRootKey: string = MAIN_ROOT_KEY,
  sharedOrderCounter: { value: number } = { value: 0 }
): StoryCompileResult => {
  const {
    childrenLocations,
    defaultLevelStyles,
    listInstalled,
    nodeLocations,
    runtime,
    storyRuntime,
  } = createDocxStoryRuntime(
    editor,
    storyDocument,
    storyName,
    storyRootKey,
    styles,
    detachedSchema
  );

  const occurrenceCounter = new Map<string, number>();
  const textSpans: TextSpanRecord[] = [];
  const renderedRoots = new Set<string>();
  const reportedMissingMarks = new Set<string>();
  const droppedTextCounts: DroppedCounterMap = new Map();
  const droppedMarkCounts: DroppedCounterMap = new Map();
  const droppedPropertyCounts: DroppedCounterMap = new Map();
  const mainBlockRecords = new Map<number, MainBlockRenderRecord>();
  const voidCoveredReviewRuns = new Set<ReviewRun>();

  const bumpDropped = (
    map: DroppedCounterMap,
    key: string,
    plugin: string,
    dropped: string
  ) => {
    const existing = map.get(key);

    if (existing) {
      existing.count += 1;
    } else {
      map.set(key, { count: 1, dropped, plugin });
    }
  };

  const nextOccurrence = (root: string) => {
    const current = (occurrenceCounter.get(root) ?? 0) + 1;

    occurrenceCounter.set(root, current);

    return current;
  };

  const readFormatContext = (root: string, ownerName: string) =>
    storyRuntime.readFormatContext(root, ownerName);
  const readBlockDecorations = (root: string, node: ElementNode, path: Path) =>
    storyRuntime.decorations(root, node, path);

  const state: StoryCompileState = {
    bumpDropped,
    childrenLocations,
    defaultLevelStyles,
    diagnostics,
    droppedMarkCounts,
    droppedPropertyCounts,
    droppedTextCounts,
    formats,
    listInstalled,
    mainBlockRecords,
    nextOccurrence,
    nodeLocations,
    readBlockDecorations,
    readFormatContext,
    reportedMissingMarks,
    review,
    runtime,
    sharedOrderCounter,
    storyDocument,
    storyName,
    storyRootKey,
    storyRuntime,
    styles,
    voidCoveredReviewRuns,
  };
  const lowerer = createStoryLowerer(state);
  const { compileBlockList } = createStoryBlockCompiler(state, lowerer);

  const mainOccurrence = nextOccurrence(storyRootKey);
  const rawBlocks = compileBlockList(
    storyDocument.children,
    storyRootKey,
    [],
    mainOccurrence,
    [storyRootKey],
    new Set<string>()
  );
  const extractedFootnotes =
    storyName === 'body'
      ? extractMainStoryFootnotes(rawBlocks, diagnostics)
      : { blocks: rawBlocks, footnotes: [] as readonly PendingFootnote[] };
  const { blocks } = extractedFootnotes;

  const emittedReviewRuns = new Set<ReviewRun>();

  const recordFootnoteReviewRuns = (items: readonly PendingBlock[]) => {
    const walkInlines = (inlines: readonly PendingInline[]) => {
      for (const inline of inlines) {
        if (
          (inline.kind === 'text' ||
            inline.kind === 'inlineEquation' ||
            inline.kind === 'lineBreak' ||
            inline.kind === 'inlineImage' ||
            inline.kind === 'footnoteReference' ||
            inline.kind === 'wordField' ||
            inline.kind === 'mention') &&
          inline.reviewRun
        ) {
          emittedReviewRuns.add(inline.reviewRun);
        } else if (inline.kind === 'link') {
          walkInlines(inline.children);
        }
      }
    };

    for (const block of items) {
      for (const r of block.roots) {
        if (r !== MAIN_ROOT_KEY) renderedRoots.add(r);
      }
      if (block.kind === 'paragraph') {
        walkInlines(block.children);
      } else if (block.kind === 'blockImage' && block.caption) {
        walkInlines(block.caption);
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        recordFootnoteReviewRuns(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            recordFootnoteReviewRuns(cell.children);
          }
        }
      }
    }
  };

  for (const fn of extractedFootnotes.footnotes) {
    recordFootnoteReviewRuns(fn.blocks);
  }

  // Post-pass over actually emitted blocks to collect renderedRoots, textSpans, and mainBlockRecords.
  const collectEmitted = (
    blockList: PendingBlock[],
    enclosingMainBlock: number | undefined,
    containerRoots: ReadonlySet<string>
  ) => {
    for (const block of blockList) {
      if (block.kind === 'footnoteDefinition') {
        for (const r of block.roots) {
          if (r !== MAIN_ROOT_KEY) renderedRoots.add(r);
        }
        recordFootnoteReviewRuns(block.children);
        continue;
      }
      const activeMain = block.mainBlockIndex ?? enclosingMainBlock;
      const mergedRoots = new Set<string>([...containerRoots, ...block.roots]);

      for (const r of block.roots) {
        if (r !== MAIN_ROOT_KEY) renderedRoots.add(r);
      }

      if (activeMain !== undefined) {
        let record = mainBlockRecords.get(activeMain);

        if (!record) {
          record = {
            count: 0,
            duplicateTextPath: false,
            hasForeignRoot: false,
            hasSiblingMainBlock: false,
            seenTextPaths: new Set(),
          };
          mainBlockRecords.set(activeMain, record);
        }
        if (enclosingMainBlock === undefined) {
          record.count += 1;
          record.firstBlock ??= block;
          record.lastBlock = block;
        }
        for (const r of block.roots) {
          if (r !== MAIN_ROOT_KEY) record.hasForeignRoot = true;
        }
        if (
          block.mainBlockIndex !== undefined &&
          enclosingMainBlock !== undefined &&
          block.mainBlockIndex !== enclosingMainBlock
        ) {
          record.hasSiblingMainBlock = true;
        }
      }

      const recordInlines = (inlines: readonly PendingInline[]) => {
        for (const inline of inlines) {
          if (
            (inline.kind === 'text' ||
              inline.kind === 'inlineEquation' ||
              inline.kind === 'lineBreak' ||
              inline.kind === 'inlineImage' ||
              inline.kind === 'footnoteReference' ||
              inline.kind === 'wordField' ||
              inline.kind === 'mention') &&
            inline.reviewRun
          ) {
            emittedReviewRuns.add(inline.reviewRun);
          }
          if (inline.kind === 'text' && inline.provenance) {
            const p = inline.provenance;

            if (p.root !== MAIN_ROOT_KEY) renderedRoots.add(p.root);
            // Record each distinct (root, pathKey, occurrence) span once.
            if (
              textSpans.at(-1)?.root !== p.root ||
              textSpans.at(-1)?.pathKey !== p.pathKey ||
              textSpans.at(-1)?.occurrence !== p.occurrence
            ) {
              textSpans.push({
                containerRoots: mergedRoots,
                length: p.length,
                occurrence: p.occurrence,
                order: p.order,
                path: p.path,
                pathKey: p.pathKey,
                root: p.root,
              });
              if (activeMain !== undefined && p.root === MAIN_ROOT_KEY) {
                const record = mainBlockRecords.get(activeMain);

                if (record) {
                  if (record.seenTextPaths.has(p.pathKey)) {
                    record.duplicateTextPath = true;
                  } else {
                    record.seenTextPaths.add(p.pathKey);
                  }
                  const blockOfPath = p.path[0];

                  if (blockOfPath !== undefined && blockOfPath !== activeMain) {
                    record.hasSiblingMainBlock = true;
                  }
                }
              } else if (activeMain !== undefined && p.root !== MAIN_ROOT_KEY) {
                const record = mainBlockRecords.get(activeMain);

                if (record) record.hasForeignRoot = true;
              }
            }
          } else if (inline.kind === 'voidAnchor') {
            const p = inline.provenance;

            if (p.root !== MAIN_ROOT_KEY) renderedRoots.add(p.root);
            textSpans.push({
              containerRoots: mergedRoots,
              length: p.length,
              occurrence: p.occurrence,
              order: p.order,
              path: p.path,
              pathKey: p.pathKey,
              root: p.root,
            });
          } else if (inline.kind === 'link') {
            recordInlines(inline.children);
          }
        }
      };

      if (block.voidAnchors?.length) {
        recordInlines(block.voidAnchors);
      }
      if (block.kind === 'paragraph') {
        recordInlines(block.children);
      } else if (block.kind === 'blockImage' && block.caption) {
        recordInlines(block.caption);
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        collectEmitted(block.children, activeMain, mergedRoots);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            collectEmitted(cell.children, activeMain, mergedRoots);
          }
        }
      }
    }
  };

  collectEmitted(blocks, undefined, new Set());

  if (review) {
    for (const entry of review.runs) {
      if (entry.root !== storyRootKey && !renderedRoots.has(entry.root)) {
        continue;
      }
      if (
        !emittedReviewRuns.has(entry.run) &&
        !voidCoveredReviewRuns.has(entry.run)
      ) {
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'review-text-wrapper',
            impact: 'lossy',
            message:
              'A review run could not be attached because its custom DOCX encoder omitted text provenance.',
            path: entry.path,
            root: entry.root,
          })
        );
      }
    }
  }

  for (const entry of droppedTextCounts.values()) {
    diagnostics.push(
      docxPropertyDropped({
        count: entry.count,
        feature: entry.plugin,
        message: entry.dropped,
      })
    );
  }
  for (const entry of droppedMarkCounts.values()) {
    diagnostics.push(
      docxPropertyDropped({
        count: entry.count,
        feature: entry.plugin,
        message: entry.dropped,
      })
    );
  }
  for (const entry of droppedPropertyCounts.values()) {
    diagnostics.push(
      docxPropertyDropped({
        count: entry.count,
        feature: entry.plugin,
        message: entry.dropped,
      })
    );
  }

  return {
    blocks,
    diagnostics,
    footnotes: extractedFootnotes.footnotes,
    mainBlockRecords,
    renderedRoots,
    textSpans,
  };
};
