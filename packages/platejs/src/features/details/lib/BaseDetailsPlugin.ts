import type { PhrasingContent } from 'mdast';

import {
  BaseParagraphPlugin,
  definePlugin,
  type Descendant,
  type Editor,
  editorCommands,
  editorReads,
  type EditorCoreStateView,
  type EditorUpdateTransaction,
  ElementApi,
  type ElementOf,
  type Location,
  type NodeKey,
  NodeApi,
  type NodeSelection,
  PathApi,
  type Path,
  type BlockInsertOptions,
  type BlockUpsertOptions,
  PLUGINS,
  PointApi,
  RangeApi,
  type RootKey,
  property,
  schema,
  SelectionApi,
  TextApi,
  txLocate,
  locateAt,
} from '../../../core';
import {
  getActiveEditorTransaction,
  getCaretOwner,
  holdsCaret,
  isEditorDryRun,
  MAIN_ROOT_KEY,
  readRootEntries,
  registerEditorTransactionGuard,
  setSelectionAsView,
} from '../../../facade';
import { applyBlockInsertion } from '../../../internal/plugin/blockInsertion';
import { blockRelease } from '../../../internal/plugin/blockRelease';
import { insertionAnchor } from '../../../internal/plugin/insertionAnchor';
import { groupMarkdownInlineRuns } from '../../../internal/plugin/markdownParagraph';
import { BaseHeadingPlugin, type HeadingLevel } from '../../basic-nodes';

const extraSummaryToMarkedParagraph = (document: Document, extra: Element) => {
  const paragraph = document.createElement('p');
  const markSpan = document.createElement('span');

  for (const { name, value } of extra.attributes) {
    markSpan.setAttribute(name, value);
  }
  markSpan.append(...extra.childNodes);
  paragraph.append(markSpan);
  extra.replaceWith(paragraph);
};

const getDetailsOfTitle = (
  state: Pick<EditorCoreStateView, 'nodes'>,
  { path, type }: Readonly<{ path: Path; type: string }>
) => {
  if (path.length < 2 || path.at(-1) !== 0) return undefined;

  const container = state.nodes.parent(path, { type });
  const title = container?.[0].children[0];

  return title && state.nodes.isContent(title) ? container : undefined;
};

const flattenSummaryChildren = (
  nodes: readonly Descendant[],
  isInline: (node: Descendant) => boolean
): Descendant[] => {
  const lines: Descendant[][] = [];
  let current: Descendant[] = [];
  const flush = () => {
    if (current.length === 0) return;
    lines.push(current);
    current = [];
  };
  const walk = (items: readonly Descendant[]) => {
    for (const item of items) {
      if (TextApi.isText(item) || isInline(item)) {
        current.push(item);
      } else if (ElementApi.isElement(item)) {
        flush();
        walk(item.children);
        flush();
      }
    }
  };

  walk(nodes);
  flush();

  if (lines.length === 0) return [{ text: '' }];

  return lines.flatMap((line, index) =>
    index === 0 ? line : [{ text: '\n' }, ...line]
  );
};

const opensTagOrBreaks = (text: string) =>
  /<[!/?A-Za-z]/.test(text) || text.includes('\n');

const breaksHeadedLine = (nodes: readonly PhrasingContent[]): boolean =>
  nodes.some((node) => {
    if (node.type === 'break') return true;
    if (node.type === 'html') return node.value.includes('\n');
    if ('value' in node) return opensTagOrBreaks(node.value);
    // mdast-util-to-markdown encloses a titled empty destination, or one with a
    // space or control character, in angle brackets, and prints a link whose
    // text is its URL as an autolink. Either puts a `<` on the line.
    if (
      (node.type === 'link' || node.type === 'image') &&
      (!node.url ||
        /[\0- \u007F]/.test(node.url) ||
        [
          node.url,
          node.title ?? '',
          node.type === 'image' ? (node.alt ?? '') : '',
        ].some(opensTagOrBreaks) ||
        (node.type === 'link' &&
          node.children.length === 1 &&
          node.children[0]?.type === 'text' &&
          [node.url, node.url.replace(/^mailto:/i, '')].includes(
            node.children[0].value
          )))
    ) {
      return true;
    }

    return 'children' in node && breaksHeadedLine(node.children);
  });

const isSummaryHeadingLevel = (value: unknown): value is HeadingLevel =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 6;

const getReleasedTitleProps = (editor: Editor, level: unknown) => {
  const heading = editor.plugin(BaseHeadingPlugin);

  return isSummaryHeadingLevel(level) && heading.installed
    ? { level, type: heading.schema.type }
    : { type: editor.plugin(BaseParagraphPlugin).schema.type };
};

const releaseDetails = (
  editor: Editor,
  tx: EditorUpdateTransaction,
  details: NodeKey,
  title: NodeKey | null
) => {
  const node = title && tx.nodes.get(title, { match: ElementApi.isElement });

  if (title && node) {
    tx.nodes.set(getReleasedTitleProps(editor, node[0].level), { at: title });
  }

  return tx.nodes.unwrap({ at: details });
};

export type BaseDetailsViewState = {
  openKeys: Set<NodeKey>;
};

export const BaseDetailsSummaryPlugin = definePlugin(PLUGINS.detailsSummary, {
  schema: {
    element: {
      ...schema.element.textBlock(),
      blockContent: false,
      type: 'summary',
      properties: {
        level: property.json({
          validate: isSummaryHeadingLevel,
          validationVersion: 1,
        }),
      },
    },
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ encodeInlines, key, node }) => {
          const bookmark = node.level ? key() : undefined;

          return {
            ...(bookmark === undefined ? {} : { bookmark }),
            children: encodeInlines(),
            kind: 'paragraph',
            ...(node.level ? { style: `Heading${node.level}` as const } : {}),
          };
        },
      },
      html: {
        decode: ({ element }) => {
          const heading = element.firstElementChild;
          const level =
            heading &&
            /^H[1-6]$/.test(heading.tagName) &&
            [...element.childNodes].every(
              (child) =>
                child === heading ||
                (child.nodeType === child.TEXT_NODE &&
                  !child.textContent?.trim())
            )
              ? Number(heading.tagName.slice(1))
              : undefined;
          return isSummaryHeadingLevel(level) ? { level } : {};
        },
        encode: ({ content, node, preserve }) => {
          preserve('level');
          return {
            children: node.level
              ? [{ tag: `h${node.level}`, children: content }]
              : content,
            tag: 'summary',
          };
        },
        match: [{ tag: 'summary' }],
      },
      markdown: {
        tag: type,
        // GitHub renders a leveled title only as `<summary><h2>…</h2></summary>`.
        decode: ({
          caption,
          decode,
          isInline,
          node,
          readTagAttributes,
          report,
        }) => {
          const [paragraph, ...rest] = node.children;
          const phrasing =
            paragraph?.type === 'paragraph' && rest.length === 0
              ? paragraph.children
              : [];
          const open = phrasing[0];
          const close = phrasing.at(-1);
          const level =
            phrasing.length > 1 && open?.type === 'html'
              ? Number(/^<h([1-6])>$/i.exec(open.value)?.[1])
              : undefined;
          const heading =
            isSummaryHeadingLevel(level) &&
            close?.type === 'html' &&
            close.value.toLowerCase() === `</h${level}>`;
          const { properties } = readTagAttributes();
          const decoded = decode(
            heading
              ? [{ children: phrasing.slice(1, -1), type: 'paragraph' }]
              : node.children
          );
          let children = caption(decoded);

          if (!children) {
            report({
              action: 'unwrapped',
              kind: 'property',
              message: `<${type}> block boundaries were flattened into line breaks.`,
              nodeType: type,
            });
            children = flattenSummaryChildren(decoded, isInline);
          }

          const titleLevel = heading ? level : properties.level;

          return {
            ...(isSummaryHeadingLevel(titleLevel) ? { level: titleLevel } : {}),
            children: [...children],
            type,
          };
        },
        encode: ({
          encodeNodeAttributes,
          encodePhrasing,
          node,
          preserve,
          readPlainInline,
        }) => {
          const content =
            readPlainInline(node.children) === ''
              ? []
              : encodePhrasing(node.children);
          // CommonMark reads `<summary><hN>` as raw HTML, so a title that
          // cannot print on that line keeps its level as an attribute.
          const headed = Boolean(node.level) && !breaksHeadedLine(content);
          const phrasing = headed
            ? [
                { type: 'html' as const, value: `<h${node.level}>` },
                ...content,
                { type: 'html' as const, value: `</h${node.level}>` },
              ]
            : content;

          if (node.level) preserve('level');

          return {
            attributes: encodeNodeAttributes().filter(
              (attribute) =>
                !headed || !('name' in attribute && attribute.name === 'level')
            ),
            children:
              phrasing.length > 0
                ? [{ children: phrasing, type: 'paragraph' }]
                : [],
            name: type,
            type: 'mdxJsxFlowElement',
          };
        },
      },
    }),
});

export const BaseDetailsPlugin = definePlugin(PLUGINS.details, {
  dependencies: [BaseDetailsSummaryPlugin, BaseParagraphPlugin],
  initialViewState: (): BaseDetailsViewState => ({
    openKeys: new Set(),
  }),
  schema: ({ plugins }) => ({
    element: {
      content: schema.content.prefix(
        [{ element: BaseDetailsSummaryPlugin }],
        plugins.blockContent({ default: BaseParagraphPlugin })
      ),
    },
  }),
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ encodeBlocks }) => ({
          children: encodeBlocks(),
          kind: 'group',
        }),
      },
      html: {
        prepareDocument: ({ document }) => {
          for (const details of document.body.querySelectorAll('details')) {
            const summaries = [...details.children].filter(
              (child) => child.tagName === 'SUMMARY'
            );

            if (summaries[0]) details.prepend(summaries[0]);
            for (const extra of summaries.slice(1)) {
              extraSummaryToMarkedParagraph(document, extra);
            }
          }
        },
        decode: () => ({}),
        encode: ({ content }) => ({ children: content, tag: 'details' }),
        match: [{ tag: 'details' }],
      },
      markdown: {
        tag: type,
        decode: ({
          decode,
          isInline,
          node,
          readTagAttributes,
          registry,
          report,
        }) => {
          const summaryType =
            registry.type(BaseDetailsSummaryPlugin) ?? PLUGINS.detailsSummary;
          const paragraphType =
            registry.type(BaseParagraphPlugin) ?? PLUGINS.paragraph;
          const { properties } = readTagAttributes();
          const decoded = groupMarkdownInlineRuns(decode(node.children), {
            isBlock: (child) => !isInline(child),
            paragraphType,
          });
          let summary: Descendant | undefined;
          const body: Descendant[] = [];

          for (const child of decoded) {
            if (ElementApi.isElement(child) && child.type === summaryType) {
              if (!summary) {
                summary = child;
              } else {
                report({
                  action: 'replaced',
                  kind: 'property',
                  message: `Extra <${summaryType}> inside <${type}> was converted to a paragraph.`,
                  nodeType: summaryType,
                });
                body.push({
                  children: child.children,
                  type: paragraphType,
                });
              }
            } else {
              body.push(child);
            }
          }

          return {
            ...properties,
            children: [
              summary ?? { children: [{ text: '' }], type: summaryType },
              ...(body.length > 0
                ? body
                : [{ children: [{ text: '' }], type: paragraphType }]),
            ],
            type,
          };
        },
        encode: ({ encodeFlow, encodeNodeAttributes, node }) => ({
          attributes: encodeNodeAttributes(),
          children: encodeFlow(node.children),
          name: type,
          type: 'mdxJsxFlowElement',
        }),
      },
    }),
})
  .extend(({ editor, plugin, schema: { type }, viewStoreOf }) => ({
    contributions: [
      blockRelease.of((tx, [node, path]) => {
        const container = getDetailsOfTitle(tx, { path, type });

        if (!container) return null;

        const details = tx.key(container[1]);
        const key = tx.key(path);

        if (!details || !key) return null;

        const block = { ...node, ...getReleasedTitleProps(editor, node.level) };

        return {
          apply: (writer) => releaseDetails(editor, writer, details, key),
          block,
          container,
          fit: container[0].children.map((child) =>
            child === node ? block : child
          ),
          key,
        };
      }),
      insertionAnchor.of((tx, [, path]) => {
        const container = getDetailsOfTitle(tx, { path, type });
        const key = container && tx.key(container[1]);

        return key && !viewStoreOf(tx).get('openKeys').has(key)
          ? container
          : null;
      }),
    ],
    api: ({ editor: viewEditor, viewStore }) => ({
      isOpen: (key: NodeKey) => viewStore.get('openKeys').has(key),
      /** Opens every closed ancestor Details whose body holds `target` in this view, following named-root owners. */
      reveal: (target: Location | NodeKey) => {
        const tx = getActiveEditorTransaction(viewEditor);
        const state = tx ?? editor.read;
        const roots = new Map(
          readRootEntries(editor).map((entry) => [entry.root, entry.owners])
        );
        const currentOpen = viewStore.get('openKeys');
        const closedKeys = new Set<NodeKey>();
        const visitedRoots = new Set<string>();
        const keyOf = (node: Descendant): NodeKey | undefined =>
          tx ? tx.key(node) : editor.key(node);

        const getRootChildren = (
          root: RootKey | undefined
        ): readonly Descendant[] | undefined =>
          !root || root === MAIN_ROOT_KEY ? state.children() : state.root(root);

        const visitPath = (path: Path, root: RootKey | undefined) => {
          const children = getRootChildren(root);

          if (!children || path.length === 0) return;

          let current: Descendant | undefined = children[path[0]];

          for (let depth = 0; depth < path.length - 1; depth++) {
            if (!current || !ElementApi.isElement(current)) break;

            const nextIndex = path[depth + 1];

            if (ElementApi.isElementType(current, type) && nextIndex !== 0) {
              const detailsKey = keyOf(current);

              if (detailsKey !== undefined && !currentOpen.has(detailsKey)) {
                closedKeys.add(detailsKey);
              }
            }

            current = current.children[nextIndex];
          }

          if (
            root !== undefined &&
            root !== MAIN_ROOT_KEY &&
            !visitedRoots.has(root)
          ) {
            visitedRoots.add(root);

            for (const owner of roots.get(root) ?? []) {
              visitPath(owner.path, owner.root);
            }
          }
        };

        if (typeof target === 'string') {
          const start = state.points.start(target);

          if (start) {
            visitPath(start.path, start.root);
          } else {
            const path = state.nodes.path(target);

            if (path) visitPath(path, viewEditor.read.view.root());
          }
        } else if (RangeApi.isRange(target)) {
          const rangeRoot = SelectionApi.root(target);

          visitPath(target.anchor.path, rangeRoot);
          visitPath(target.focus.path, rangeRoot);
        } else if (PointApi.isPoint(target)) {
          visitPath(target.path, target.root);
        } else if (PathApi.isPath(target)) {
          visitPath(target, viewEditor.read.view.root());
        }

        if (closedKeys.size === 0) return false;
        if (isEditorDryRun(editor)) return true;

        const applyOpen = () => {
          viewStore.set((draft) => {
            const openKeys = new Set(draft.openKeys);

            for (const key of closedKeys) {
              openKeys.add(key);
            }

            draft.openKeys = openKeys;
          });
        };

        if (tx) {
          const cleanup = registerEditorTransactionGuard(editor, () => {
            cleanup();
            if (getActiveEditorTransaction(viewEditor) === tx) {
              applyOpen();
            }
          });

          return true;
        }

        applyOpen();

        return true;
      },
      setOpen: (key: NodeKey, open: boolean) => {
        const movesCaret =
          !open &&
          !viewEditor.read.view.isReadOnly() &&
          (!getCaretOwner(viewEditor) || holdsCaret(viewEditor));
        const state = getActiveEditorTransaction(viewEditor) ?? viewEditor.read;
        const detailsEntry = movesCaret ? state.nodes.get(key) : undefined;

        if (detailsEntry && ElementApi.isElementType(detailsEntry[0], type)) {
          const [details, detailsPath] = detailsEntry;
          const summaryEnd = state.points.end(details.children[0]);
          const selection = state.selection();
          const selectedPaths = SelectionApi.isNode(selection)
            ? selection.paths
            : RangeApi.isRange(selection)
              ? [selection.anchor.path, selection.focus.path]
              : [];
          const isInBody =
            SelectionApi.root(selection) === summaryEnd?.root &&
            selectedPaths.some(
              (path) =>
                PathApi.isDescendant(path, detailsPath) &&
                path[detailsPath.length] !== 0
            );
          if (isInBody && summaryEnd) {
            setSelectionAsView(viewEditor, summaryEnd);
          }
        }

        viewStore.set((draft) => {
          const openKeys = new Set(draft.openKeys);

          if (open) {
            openKeys.add(key);
          } else {
            openKeys.delete(key);
          }

          draft.openKeys = openKeys;
        });
      },
    }),
    update: ({ tx }) => {
      const insertDetails = (
        data: Record<string, never> = {},
        { select, ...options }: BlockInsertOptions = {}
      ) => {
        const paragraphType = editor.plugin(BaseParagraphPlugin).schema.type;
        const summaryType = editor.plugin(BaseDetailsSummaryPlugin).schema.type;

        const element = {
          ...data,
          children: [
            { children: [{ text: '' }], type: summaryType },
            { children: [{ text: '' }], type: paragraphType },
          ],
          type,
        };

        const inserted = tx.blocks.insert(element, options);

        if (!inserted) return false;

        const [key] = inserted;

        viewStoreOf(tx).set((draft) => {
          draft.openKeys = new Set(draft.openKeys).add(key);
        });

        if (select) {
          const point = tx.points.start(key);

          if (point) tx.selection.set(point);
        }

        return true;
      };
      const applyDetailsInsertion = (
        mode: 'insert' | 'upsert',
        data: Record<string, never> = {},
        options: BlockInsertOptions | BlockUpsertOptions = {}
      ) =>
        applyBlockInsertion({
          editor,
          insert: (insertOptions) => insertDetails(data, insertOptions),
          matches: (block) => block.type === type,
          mode,
          options,
          tx,
        });

      return {
        insert: txLocate(
          locateAt(1, 'at', 'after', 'before'),
          (
            data: Record<string, never> = {},
            options: BlockInsertOptions = {}
          ) => applyDetailsInsertion('insert', data, options)
        ),
        unwrap: txLocate(
          locateAt(0),
          ({ at }: { at?: Location | NodeSelection } = {}) => {
            const selected = at === undefined ? tx.selection.nodes() : [];
            const target = at ?? tx.selection();
            let sources: ReturnType<typeof tx.nodes.toArray>;

            if (SelectionApi.isNode(at) || selected.length > 0) {
              sources = SelectionApi.isNode(at)
                ? tx.nodes.toArray({ at })
                : [...selected];
            } else if (PathApi.isPath(target)) {
              const entry = tx.nodes.get(target);
              sources = entry ? [entry] : [];
            } else {
              sources = target
                ? tx.nodes.blocks({ at: target, mode: 'lowest' })
                : [];
            }
            const keyAt = (path: Path) => tx.key(path);
            const detailsPaths = new Map<NodeKey, Path>();

            for (const [node, path] of sources) {
              if (!ElementApi.isElement(node)) continue;

              const entry = ElementApi.isElementType(node, type)
                ? tx.nodes.get(path, { type: plugin })
                : tx.nodes.above({ at: path, type });
              const key = entry && keyAt(entry[1]);

              if (entry && key) detailsPaths.set(key, entry[1]);
            }

            let outer: Path | undefined;
            const targets = [...detailsPaths]
              .toSorted(
                ([, left], [, right]) =>
                  PathApi.compare(left, right) || left.length - right.length
              )
              .filter(([, path]) => {
                if (outer && PathApi.isAncestor(outer, path)) return false;

                outer = path;

                return true;
              });

            for (const [key, path] of targets.toReversed()) {
              releaseDetails(editor, tx, key, keyAt([...path, 0]) ?? null);
            }
          }
        ),
        wrap: txLocate(
          locateAt(0),
          ({ at }: { at?: Location | NodeSelection } = {}) => {
            const blocks = tx.nodes.blocks({ at, mode: 'highest' });
            const first = blocks[0];

            if (!first) return;

            const parentPath = PathApi.parent(first[1]);

            if (
              blocks.some(
                ([, path]) => !PathApi.equals(PathApi.parent(path), parentPath)
              )
            ) {
              return;
            }

            const paragraphType =
              editor.plugin(BaseParagraphPlugin).schema.type;
            const summaryType = editor.plugin(BaseDetailsSummaryPlugin).schema
              .type;
            const firstIsTextBlock = editor.read.schema.isElementTypeInGroup(
              first[0].type,
              'textBlock'
            );
            let paths = blocks.map(([, path]) => path);

            if (firstIsTextBlock) {
              const heading = editor.plugin(BaseHeadingPlugin);
              const level = heading.installed
                ? heading.read.level(first[0])
                : undefined;

              tx.nodes.set(
                { type: summaryType, ...(level ? { level } : {}) },
                { at: first[1] }
              );

              if (blocks.length === 1) {
                tx.nodes.insert(
                  { children: [{ text: '' }], type: paragraphType },
                  { at: PathApi.next(first[1]) }
                );
                paths = [first[1], PathApi.next(first[1])];
              }
            } else {
              tx.nodes.insert(
                { children: [{ text: '' }], type: summaryType },
                { at: first[1] }
              );
              paths = [first[1], ...paths.map((path) => PathApi.next(path))];
            }

            const entries = paths.flatMap((path) => {
              const entry = tx.nodes.get(path);

              return entry ? [entry] : [];
            });
            const range = tx.ranges.fromEntries(entries);

            if (!range) return;

            tx.nodes.wrap(
              { children: [], type },
              { at: range, mode: 'highest' }
            );

            const detailsEntry = tx.nodes.get(first[1], { type: plugin });

            if (!detailsEntry) return;

            const key = tx.key(detailsEntry[0]);

            viewStoreOf(tx).set((draft) => {
              draft.openKeys = new Set(draft.openKeys).add(key);
            });
          }
        ),
        upsert: txLocate(
          locateAt(1, 'after', 'before'),
          (
            data: Record<string, never> = {},
            options: BlockUpsertOptions = {}
          ) => applyDetailsInsertion('upsert', data, options)
        ),
      };
    },
  }))
  .extend(({ editor, plugin, viewStoreOf }) => ({
    readMiddleware: ({ around }) => [
      around(editorReads.transfer.landing, ({ input, next, state }) => {
        if (
          input.edge === 'after' &&
          input.intent === 'copy' &&
          input.payload.kind === 'nodes' &&
          input.payload.nodes.at(-1) === input.target[0]
        ) {
          const container = getDetailsOfTitle(state, {
            path: input.target[1],
            type: editor.plugin(plugin).schema.type,
          });
          const key = container && state.key(container[1]);

          if (key && !viewStoreOf(state).get('openKeys').has(key)) {
            return { edge: 'after' as const, key };
          }
        }

        return next();
      }),
    ],
    commands: ({ around, handle }) => [
      ...[editorCommands.delete, editorCommands.deleteSlice].map((command) =>
        around(command, ({ state, next }) => {
          const result = next();
          if (result === false) return false;

          return state.transaction.extend(result, (tx) => {
            if (tx.selection.nodes().length > 0) return;
            const selection = tx.selection();
            if (!selection || !RangeApi.isCollapsed(selection)) return;

            const closedDetails = tx.nodes.above({
              at: selection,
              type: plugin,
              match: (node, path) => {
                const key = state.key(path);
                return (
                  ElementApi.isElement(node) &&
                  key !== null &&
                  !viewStoreOf(state).get('openKeys').has(key)
                );
              },
              mode: 'highest',
            });
            if (
              !closedDetails ||
              selection.focus.path[closedDetails[1].length] === 0
            ) {
              return;
            }

            const point = tx.points.end(closedDetails[1].concat(0));
            if (point) tx.selection.set(point);
          });
        })
      ),
      around(editorCommands.insertBreak, ({ state, next }) => {
        const selection = state.selection();

        if (!selection || !RangeApi.isCollapsed(selection)) return next();

        const summary = state.nodes.above({
          at: selection,
          type: BaseDetailsSummaryPlugin,
        });
        const details = summary
          ? state.nodes.parent(summary[1], { type: plugin })
          : state.nodes.above({ at: selection, type: plugin });

        if (!details) return next();

        const detailsKey = state.key(details[0]);
        const paragraphType = editor.plugin(BaseParagraphPlugin).schema.type;
        const afterDetails = PathApi.next(details[1]);
        const insertParagraphAfterDetails = () =>
          state.transaction((tx) => {
            tx.nodes.insert(
              { children: [{ text: '' }], type: paragraphType },
              { at: afterDetails, select: true }
            );
          });

        if (summary) {
          if (!viewStoreOf(state).get('openKeys').has(detailsKey)) {
            const point = state.nodes.get(afterDetails)
              ? state.points.start(afterDetails)
              : undefined;

            return point
              ? state.transaction((tx) => {
                  tx.selection.set(point);
                })
              : insertParagraphAfterDetails();
          }

          if (state.points.isEnd(selection.anchor, summary[1])) {
            const firstBodyPoint = state.points.start(details[1].concat(1));

            return state.transaction((tx) => {
              if (firstBodyPoint) {
                tx.selection.set(firstBodyPoint);
              } else {
                tx.nodes.insert(
                  { children: [{ text: '' }], type: paragraphType },
                  { at: details[1].concat(1), select: true }
                );
              }
            });
          }

          return next();
        }

        const block = state.nodes.block({ at: selection });
        const childIndex = block?.[1].at(-1);

        if (
          block &&
          childIndex === details[0].children.length - 1 &&
          childIndex > 0 &&
          NodeApi.string(block[0]) === '' &&
          state.points.isEnd(selection.anchor, block[1])
        ) {
          return insertParagraphAfterDetails();
        }

        return next();
      }),
      handle(editorCommands.delete, ({ input, state }) => {
        if (state.selection.nodes().length > 0) return false;
        const selection = state.selection();

        if (!selection || !RangeApi.isCollapsed(selection)) return false;

        const summary = state.nodes.above({
          at: selection,
          type: BaseDetailsSummaryPlugin,
        });
        const block = state.nodes.block({ at: selection });

        if (
          input.direction === 'backward' &&
          !summary &&
          block &&
          state.points.isStart(selection.anchor, block[1])
        ) {
          const previous = state.points.before(selection.anchor);
          const closedDetails =
            previous &&
            state.nodes.above({
              at: previous,
              type: plugin,
              match: (node) =>
                ElementApi.isElement(node) &&
                !viewStoreOf(state).get('openKeys').has(state.key(node)),
              mode: 'highest',
            });
          const point =
            closedDetails &&
            PathApi.isAncestor(PathApi.parent(block[1]), closedDetails[1]) &&
            state.points.end(closedDetails[1].concat(0));

          if (point) {
            return state.transaction((tx) => {
              if (
                ElementApi.isElementType(
                  block[0],
                  editor.plugin(BaseParagraphPlugin).schema.type
                ) &&
                state.nodes.isEmpty(block[0])
              ) {
                tx.nodes.remove({ at: block[1] });
              }
              tx.selection.set(point);
            });
          }
        }

        const details = summary
          ? state.nodes.parent(summary[1], { type: plugin })
          : state.nodes.above({ at: selection, type: plugin });

        if (!details) return false;

        if (
          input.direction === 'backward' &&
          summary &&
          state.points.isStart(selection.anchor, summary[1])
        ) {
          return state.transaction((tx) => {
            tx.plugin(plugin).unwrap({ at: details[1] });
          });
        }

        if (
          input.direction === 'backward' &&
          block &&
          PathApi.equals(block[1], details[1].concat(1)) &&
          state.points.isStart(selection.anchor, block[1])
        ) {
          const point = state.points.end(details[1].concat(0));

          if (!point) return false;

          return state.transaction((tx) => {
            tx.selection.set(point);
          });
        }

        if (
          input.direction === 'forward' &&
          summary &&
          !viewStoreOf(state).get('openKeys').has(state.key(details[0])) &&
          state.points.isEnd(selection.anchor, summary[1])
        ) {
          const next = state.nodes.next({ at: details[1], from: 'after' });
          const point = next ? state.points.start(next[1]) : undefined;

          return state.transaction((tx) => {
            tx.selection.set(point ?? selection);
          });
        }

        return false;
      }),
    ],
  }));

export type DetailsElement = ElementOf<typeof BaseDetailsPlugin>;
export type DetailsSummaryElement = ElementOf<typeof BaseDetailsSummaryPlugin>;
