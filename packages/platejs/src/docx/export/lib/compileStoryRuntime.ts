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
import type {
  ChildrenLocation,
  MainBlockRenderRecord,
  NodeLocation,
} from './compileAstTypes';
import type { CollectedDocxFormats } from './compileFormatRegistry';
import { indexStoryTree } from './compileStoryHelpers';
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

export type DroppedCounterMap = Map<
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

export const createDocxStoryRuntime = (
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
