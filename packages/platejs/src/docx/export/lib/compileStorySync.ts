import {
  type Descendant,
  type Editor,
  type ElementNode,
  getPluginStore,
  hasPlugin,
  isElementNode,
  nodeKey,
  nodesGet,
  type Path,
  rangeEdges,
} from '../../../core';
import {
  docxPropertyDropped,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { PluginReference } from '../../internal/docxMappingTypes.internal';
import {
  type ListStyleScheme,
  getDocumentListOrdinal,
} from '../../internal/listAndTableHelpers.internal';
import {
  type CompiledEditorSchema,
  createDetachedEditorSchema,
  createPluginFormatOperationContext,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  getCompiledEditorSchema,
  getCompiledPlateModel,
  getEditorRuntimeOwner,
  getPlateDecorationSources,
  getPlateRuntime,
  getReaderRange,
  MAIN_ROOT_KEY,
  projectEditorView,
} from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import { extractMainStoryFootnotes } from './compileAstResolve';
import type {
  ChildrenLocation,
  MainBlockRenderRecord,
  NodeLocation,
  PendingBlock,
  PendingFootnote,
  PendingInline,
  StoryCompileResult,
  TextSpanRecord,
} from './compileAstTypes';
import type { CollectedDocxFormats } from './compileFormatRegistry';
import { createStoryBlockCompiler } from './compileStoryBlocks';
import { indexStoryTree } from './compileStoryHelpers';
import { createStoryLowerer } from './compileStoryLowering';
import type { ReviewProjection, ReviewRun } from './reviewProjection';
import type { DocxExportStyles } from './styles';

export type DecorationSlice = Readonly<{
  className: string;
  end: number;
  pathKey: string;
  start: number;
}>;

type DocxStoryRuntime = Readonly<{
  decorations: (
    root: string,
    node: ElementNode,
    path: Path
  ) => readonly DecorationSlice[];
  key: (root: string, target: Descendant) => string | undefined;
  listOrdinal: (root: string, element: ElementNode, path: Path) => number;
  readFormatContext: (
    root: string,
    ownerName: string
  ) => ReturnType<ReturnType<typeof createPluginFormatOperationContext>>;
  readPlugin: (root: string, target: PluginReference | undefined) => unknown;
  runInRoot: <T>(root: string, fn: () => T) => T;
  schema: EditorStateSchemaApi;
}>;

type DroppedCounterMap = Map<
  string,
  { count: number; dropped: string; plugin: string }
>;

export type StoryCompileState = Readonly<{
  bumpDropped: (
    map: DroppedCounterMap,
    key: string,
    plugin: string,
    dropped: string
  ) => void;
  childrenLocations: WeakMap<readonly Descendant[], ChildrenLocation>;
  defaultLevelStyles: ListStyleScheme | undefined;
  diagnostics: DocxDiagnostic[];
  droppedMarkCounts: DroppedCounterMap;
  droppedPropertyCounts: DroppedCounterMap;
  droppedTextCounts: DroppedCounterMap;
  formats: CollectedDocxFormats;
  listInstalled: boolean;
  mainBlockRecords: Map<number, MainBlockRenderRecord>;
  nextOccurrence: (root: string) => number;
  nodeLocations: WeakMap<object, NodeLocation>;
  readBlockDecorations: (
    root: string,
    node: ElementNode,
    path: Path
  ) => readonly DecorationSlice[];
  readFormatContext: DocxStoryRuntime['readFormatContext'];
  reportedMissingMarks: Set<string>;
  review: ReviewProjection | undefined;
  runtime: ReturnType<typeof getPlateRuntime>;
  sharedOrderCounter: { value: number };
  storyDocument: EditorDocumentValue;
  storyName: string;
  storyRootKey: string;
  storyRuntime: DocxStoryRuntime;
  styles: DocxExportStyles | undefined;
  voidCoveredReviewRuns: Set<ReviewRun>;
}>;

const createDocxStoryRuntime = (
  editor: Editor,
  storyDocument: EditorDocumentValue,
  storyName: string,
  storyRootKey: string,
  styles: DocxExportStyles | undefined,
  detachedSchema: CompiledEditorSchema | undefined
) => {
  const nodeLocations = new WeakMap<object, NodeLocation>();
  const childrenLocations = new WeakMap<
    readonly Descendant[],
    ChildrenLocation
  >();

  indexStoryTree(
    storyDocument.children,
    storyRootKey,
    [],
    nodeLocations,
    childrenLocations
  );
  if (storyDocument.roots) {
    for (const [rootKey, rootNodes] of Object.entries(storyDocument.roots)) {
      indexStoryTree(rootNodes, rootKey, [], nodeLocations, childrenLocations);
    }
  }

  const runtime = getPlateRuntime(editor);
  const compiledModel = getCompiledPlateModel(editor);
  const listPlugin = runtime.plugins.list;
  const listInstalled =
    listPlugin !== undefined && listPlugin.enabled !== false;
  const defaultLevelStyles: ListStyleScheme | undefined = (() => {
    if (!listInstalled) return undefined;
    if (!detachedSchema && hasPlugin(editor, 'list')) {
      const storeState = getPluginStore<{
        defaultLevelStyles?: ListStyleScheme;
      }>(editor, 'list').get();
      if (storeState?.defaultLevelStyles !== undefined) {
        return storeState.defaultLevelStyles;
      }
    }

    return (
      listPlugin.initialState as
        | { defaultLevelStyles?: ListStyleScheme }
        | undefined
    )?.defaultLevelStyles;
  })();

  const storyRuntime: DocxStoryRuntime = (() => {
    const operationKey = {};

    if (detachedSchema) {
      const storySchema = createDetachedEditorSchema(
        detachedSchema,
        storyDocument
      );
      const getOperationContext = createPluginFormatOperationContext(
        editor,
        compiledModel,
        runtime.pluginList
      );
      const formatContextCache = new Map<
        string,
        ReturnType<typeof getOperationContext>
      >();

      return {
        decorations: () => [],
        key: (_root, target) => {
          const loc = nodeLocations.get(target);

          return loc
            ? `${storyName}:${loc.root}:${loc.path.join('.')}`
            : undefined;
        },
        listOrdinal: (root, element) =>
          getDocumentListOrdinal(storyDocument, root, element) ?? 1,
        readFormatContext: (_root, ownerName) => {
          const cached = formatContextCache.get(ownerName);

          if (cached) return cached;
          const ownerPlugin = runtime.plugins[ownerName];

          if (!ownerPlugin) {
            throw new Error(
              `DOCX format owner "${ownerName}" is not installed.`
            );
          }
          const resolved = getOperationContext(
            ownerPlugin,
            Object.freeze({
              schema: storySchema,
              value: () => storyDocument,
            }),
            operationKey
          );

          formatContextCache.set(ownerName, resolved);

          return resolved;
        },
        readPlugin: () => undefined,
        runInRoot: (_root, fn) => fn(),
        schema: storySchema,
      };
    }

    const baseView = projectEditorView(getEditorRuntimeOwner(editor), {
      document: storyDocument,
    });
    const rootViews = new Map<string, Editor>([[MAIN_ROOT_KEY, baseView]]);
    const getRootView = (root: string): Editor => {
      let view = rootViews.get(root);

      if (!view) {
        view = projectEditorView(baseView, { root });
        rootViews.set(root, view);
      }

      return view;
    };
    const decorationSources = getPlateDecorationSources(baseView).filter(
      (source) => source.static
    );
    const getOperationContext = createPluginFormatOperationContext(
      baseView,
      getCompiledPlateModel(baseView),
      runtime.pluginList
    );
    const formatContextCache = new Map<
      Editor,
      Map<string, ReturnType<typeof getOperationContext>>
    >();

    return {
      decorations: (root, node, path) => {
        if (decorationSources.length === 0 || !styles?.codeBlock?.syntax) {
          return [];
        }
        const view = getRootView(root);
        const result: DecorationSlice[] = [];

        for (const source of decorationSources) {
          const output = source.read({ editor: view, entry: [node, path] });

          for (const decoration of output) {
            if (decoration.kind && decoration.kind !== 'mark') continue;

            const className =
              typeof decoration.attributes?.className === 'string'
                ? decoration.attributes.className
                : undefined;

            if (!className) continue;
            const range = getReaderRange(decoration.range, root);

            if (!range) continue;
            const [start, end] = rangeEdges(range);

            if (
              start.path.join(',') === end.path.join(',') &&
              end.offset > start.offset
            ) {
              result.push({
                className,
                end: end.offset,
                pathKey: start.path.join(','),
                start: start.offset,
              });
            }
          }
        }

        return result;
      },
      key: (root, target) => {
        const loc = nodeLocations.get(target);
        const keyView = getRootView(loc?.root ?? root);

        try {
          let direct: string | undefined;
          try {
            const raw = nodeKey(keyView, loc?.path ?? target);
            direct =
              raw !== null && raw !== undefined ? String(raw) : undefined;
          } catch {
            direct = undefined;
          }
          if (direct) return direct;
          const viewNode = loc ? nodesGet(keyView, loc.path)?.[0] : undefined;

          if (isElementNode(viewNode)) {
            const rawPath = nodeKey(keyView, viewNode);
            const viaPath =
              rawPath !== null && rawPath !== undefined
                ? String(rawPath)
                : undefined;
            if (viaPath) return viaPath;
          }
          if (
            isElementNode(target) &&
            typeof target.id === 'string' &&
            target.id.length > 0
          ) {
            return target.id;
          }
          return loc
            ? `${storyName}:${loc.root}:${loc.path.join('.')}`
            : undefined;
        } catch {
          return loc
            ? `${storyName}:${loc.root}:${loc.path.join('.')}`
            : undefined;
        }
      },
      listOrdinal: (root, element, _path) =>
        getDocumentListOrdinal(storyDocument, root, element) ?? 1,
      readFormatContext: (root, ownerName) => {
        const view = getRootView(root);
        let byOwner = formatContextCache.get(view);

        if (!byOwner) {
          byOwner = new Map();
          formatContextCache.set(view, byOwner);
        }
        const cached = byOwner.get(ownerName);

        if (cached) return cached;
        const ownerPlugin = runtime.plugins[ownerName];

        if (!ownerPlugin) {
          throw new Error(`DOCX format owner "${ownerName}" is not installed.`);
        }
        const resolved = getOperationContext(
          ownerPlugin,
          view.state,
          operationKey
        );

        byOwner.set(ownerName, resolved);

        return resolved;
      },
      readPlugin: () => undefined,
      runInRoot: (_root, fn) => fn(),
      schema: createDetachedEditorSchema(
        getCompiledEditorSchema(baseView),
        storyDocument
      ),
    };
  })();

  return {
    childrenLocations,
    defaultLevelStyles,
    listInstalled,
    nodeLocations,
    runtime,
    storyRuntime,
  };
};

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

  for (const counts of [
    droppedTextCounts,
    droppedMarkCounts,
    droppedPropertyCounts,
  ]) {
    for (const { count, plugin, dropped } of counts.values()) {
      diagnostics.push(
        docxPropertyDropped({ count, feature: plugin, message: dropped })
      );
    }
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
