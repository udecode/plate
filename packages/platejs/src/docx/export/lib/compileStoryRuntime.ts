import {
  type Descendant,
  type Editor,
  type ElementNode,
  type Path,
  isElementNode,
  rangeEdges,
  nodeKey,
  nodesGet,
} from '../../../core';
import type {
  DocxBlockProps,
  DocxRunMarks,
  PluginReference,
} from '../../internal/docxMappingTypes.internal';
import {
  type ListElement,
  type ListStyleScheme,
  getDocumentListOrdinal,
  resolveElementListStyle,
} from '../../internal/listAndTableHelpers.internal';
import {
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  type CompiledEditorSchema,
  createDetachedEditorSchema,
  getCompiledEditorSchema,
  getReaderRange,
  MAIN_ROOT_KEY,
  projectEditorView,
  withDocumentViewRead,
  withEditorDocumentProjection,
  getCompiledPlateModel,
  getPlateRuntime,
  getPlateDecorationSources,
  getEditorRuntimeOwner,
  createPluginFormatOperationContext,
} from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import type {
  ChildrenLocation,
  CollectedDocxFormats,
  DocxListItem,
  MainBlockRenderRecord,
  NodeLocation,
  PendingInline,
} from './compileAstTypes';
import type { ReviewProjection, ReviewRun } from './reviewProjection';
import type { DocxExportStyles, DocxRunStyle } from './styles';

export const resolveSyntaxStyle = (
  className: string,
  syntax: Readonly<Record<string, DocxRunStyle>> | undefined
): DocxRunStyle | undefined => {
  if (!syntax) return undefined;
  const rawTokens = className
    .split(/\s+/u)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  if (rawTokens.length === 0) return undefined;
  const stripped = rawTokens.map((token) =>
    token.startsWith('hljs-') ? token.slice(5) : token
  );

  // Highest specificity: full dot-joined compound tokens first, then single tokens.
  const candidates: string[] = [];

  if (stripped.length > 1) {
    candidates.push(stripped.join('.'));
    candidates.push(rawTokens.join('.'));
    for (let i = 0; i < stripped.length - 1; i += 1) {
      candidates.push(`${stripped[i]}.${stripped[i + 1]}`);
    }
  }
  for (let i = stripped.length - 1; i >= 0; i -= 1) {
    candidates.push(stripped[i]);
    if (rawTokens[i] !== stripped[i]) candidates.push(rawTokens[i]);
  }

  for (const key of candidates) {
    const style = syntax[key];

    if (style) return style;
  }

  return undefined;
};

export const listItemOf = (
  listInstalled: boolean,
  ordinal: () => number,
  element: ElementNode,
  list: DocxListItem['list'],
  defaultLevelStyles?: ListStyleScheme
): DocxListItem | undefined => {
  if (!listInstalled) return undefined;
  const listElement = element as ListElement;
  const base = {
    level: Math.max(0, (listElement.indent ?? 1) - 1),
    levels: listElement.listLevels,
    list,
  };
  const explicitStyle =
    typeof listElement.listStyle === 'string' &&
    listElement.listStyle.length > 0
      ? listElement.listStyle
      : undefined;

  switch (listElement.listType) {
    case 'bulleted': {
      return {
        ...base,
        marker: {
          ...(explicitStyle !== undefined ? { explicitStyle } : {}),
          kind: 'bulleted',
          style:
            resolveElementListStyle(listElement, defaultLevelStyles) ?? 'disc',
        },
      };
    }
    case 'numbered': {
      return {
        ...base,
        marker: {
          ...(explicitStyle !== undefined ? { explicitStyle } : {}),
          kind: 'numbered',
          number: ordinal(),
          restart: listElement.listRestart !== undefined,
          style:
            resolveElementListStyle(listElement, defaultLevelStyles) ??
            'decimal',
        },
      };
    }
    case 'task': {
      return {
        ...base,
        marker: {
          checked: listElement.checked === true,
          kind: 'task',
          strikethrough: listElement.listStyle !== 'no-strikethrough',
        },
      };
    }
    default: {
      return undefined;
    }
  }
};

export const mergeMarks = (
  base: DocxRunMarks | undefined,
  extra: DocxRunMarks | undefined
): DocxRunMarks | undefined => {
  if (!base) return extra;
  if (!extra) return base;

  return { ...base, ...extra };
};

export const mergeBlockProps = (
  target: DocxBlockProps,
  extra: DocxBlockProps | null
): DocxBlockProps => {
  if (!extra) return target;

  return {
    ...target,
    ...(extra.align !== undefined ? { align: extra.align } : {}),
    ...(extra.bookmark !== undefined ? { bookmark: extra.bookmark } : {}),
    ...(extra.firstLineIndentPx !== undefined
      ? { firstLineIndentPx: extra.firstLineIndentPx }
      : {}),
    ...(extra.indentEndPx !== undefined
      ? { indentEndPx: extra.indentEndPx }
      : {}),
    ...(extra.indentPx !== undefined ? { indentPx: extra.indentPx } : {}),
    ...(extra.keepLines !== undefined ? { keepLines: extra.keepLines } : {}),
    ...(extra.keepNext !== undefined ? { keepNext: extra.keepNext } : {}),
    ...(extra.lineHeight !== undefined ? { lineHeight: extra.lineHeight } : {}),
    ...(extra.pageBreakBefore !== undefined
      ? { pageBreakBefore: extra.pageBreakBefore }
      : {}),
    ...(extra.spaceAfterPx !== undefined
      ? { spaceAfterPx: extra.spaceAfterPx }
      : {}),
    ...(extra.spaceBeforePx !== undefined
      ? { spaceBeforePx: extra.spaceBeforePx }
      : {}),
    ...(extra.tabStops !== undefined ? { tabStops: extra.tabStops } : {}),
    ...(extra.widowControl !== undefined
      ? { widowControl: extra.widowControl }
      : {}),
  };
};

export const mergeInlineMarks = (
  inlines: PendingInline[],
  marks: DocxRunMarks
): PendingInline[] =>
  inlines.map((inline) => {
    if (inline.kind === 'text') {
      return { ...inline, marks: mergeMarks(marks, inline.marks) };
    }
    if (inline.kind === 'link') {
      return { ...inline, children: mergeInlineMarks(inline.children, marks) };
    }

    return inline;
  });

export const attachReviewRunToInlines = (
  inlines: PendingInline[],
  reviewRun: ReviewRun
): PendingInline[] =>
  inlines.map((inline) => {
    if (
      inline.kind === 'text' ||
      inline.kind === 'inlineEquation' ||
      inline.kind === 'lineBreak' ||
      inline.kind === 'inlineImage' ||
      inline.kind === 'footnoteReference' ||
      inline.kind === 'wordField' ||
      inline.kind === 'mention'
    ) {
      return inline.reviewRun ? inline : { ...inline, reviewRun };
    }
    if (inline.kind === 'link') {
      return {
        ...inline,
        children: attachReviewRunToInlines(inline.children, reviewRun),
      };
    }

    return inline;
  });

export const indexStoryTree = (
  nodes: readonly Descendant[],
  root: string,
  parentPath: Path,
  nodeLocations: WeakMap<object, NodeLocation>,
  childrenLocations: WeakMap<readonly Descendant[], ChildrenLocation>
) => {
  childrenLocations.set(nodes, { parentPath, root });
  nodes.forEach((node, index) => {
    const path = [...parentPath, index];

    nodeLocations.set(node, { path, root });
    if (isElementNode(node)) {
      indexStoryTree(
        node.children,
        root,
        path,
        nodeLocations,
        childrenLocations
      );
    }
  });
};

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
    if (!detachedSchema && listPlugin.handle) {
      const portal = editor.plugin(listPlugin.handle) as unknown as {
        installed?: boolean;
        store?: { get?: () => { defaultLevelStyles?: ListStyleScheme } };
      };

      if (portal?.installed) return portal.store?.get?.()?.defaultLevelStyles;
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
          const resolved = withEditorDocumentProjection(
            editor,
            storyDocument,
            () =>
              editor.read((state) =>
                getOperationContext(
                  ownerPlugin,
                  Object.freeze({
                    ...state,
                    schema: storySchema,
                    value: () =>
                      storyDocument as ReturnType<typeof state.value>,
                  }),
                  operationKey
                )
              )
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
          return withDocumentViewRead(keyView, () =>
            keyView.read((state) => {
              let direct: string | undefined;
              try {
                const raw = nodeKey(state, loc?.path ?? target);
                direct =
                  raw !== null && raw !== undefined ? String(raw) : undefined;
              } catch {
                direct = undefined;
              }
              if (direct) return direct;
              const viewNode = loc ? nodesGet(state, loc.path)?.[0] : undefined;

              if (isElementNode(viewNode)) {
                const rawPath = nodeKey(state, viewNode);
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
            })
          );
        } catch {
          return loc
            ? `${storyName}:${loc.root}:${loc.path.join('.')}`
            : undefined;
        }
      },
      listOrdinal: (root, element, path) => {
        const view = getRootView(root);

        if (listPlugin?.handle) {
          const portal = view.plugin(listPlugin.handle);
          const pluginRead = portal.installed
            ? (Reflect.get(portal, 'read') as
                | { readonly ordinal?: (p: Path) => number | undefined }
                | undefined)
            : undefined;
          const ordinalFn = pluginRead?.ordinal;

          if (typeof ordinalFn === 'function') {
            return withDocumentViewRead(view, () => ordinalFn(path) ?? 1);
          }
        }
        return getDocumentListOrdinal(storyDocument, root, element) ?? 1;
      },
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
        const resolved = withDocumentViewRead(view, () =>
          view.read((state) =>
            getOperationContext(ownerPlugin, state, operationKey)
          )
        );

        byOwner.set(ownerName, resolved);

        return resolved;
      },
      readPlugin: (root, target) => {
        if (!target) return undefined;
        const view = getRootView(root);

        return withDocumentViewRead(view, () => {
          const handle = view.plugin(target);

          return handle.installed ? Reflect.get(handle, 'read') : undefined;
        });
      },
      runInRoot: (root, fn) => withDocumentViewRead(getRootView(root), fn),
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
