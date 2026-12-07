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
  type Element as EditorElement,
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
  afterActiveTransactionEnds,
  canPlaceBlocksAtPath,
  getActiveEditorTransaction,
  getActiveTransactionEndedHandlers,
  getCaretOwner,
  getStateViewPresentation,
  getViewPresentation,
  hasNonWritableAt,
  holdsCaret,
  isEditorDryRun,
  MAIN_ROOT_KEY,
  setSelectionAsView,
  setShownSelectionAsView,
  vetoesWrite,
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

const readSummaryVoidFallback = (element: EditorElement): string => {
  for (const key of ['alt', 'name', 'latex'] as const) {
    const value = Reflect.get(element, key);

    if (typeof value === 'string' && value.length > 0) return value;
  }

  return '';
};

const flattenSummaryChildren = (
  nodes: readonly Descendant[],
  isInline: (node: Descendant) => boolean,
  isVoid: (node: EditorElement) => boolean
): Readonly<{
  children: Descendant[];
  droppedVoid: boolean;
  keptFallback: boolean;
}> => {
  const lines: Descendant[][] = [];
  let current: Descendant[] = [];
  let droppedVoid = false;
  let keptFallback = false;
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
        if (isVoid(item)) {
          droppedVoid = true;
          const captionText = item.children.some(
            (child) => !TextApi.isText(child) || child.text.length > 0
          );

          if (captionText) {
            walk(item.children);
            keptFallback = true;
          } else {
            const fallback = readSummaryVoidFallback(item);

            if (fallback) {
              current.push({ text: fallback });
              keptFallback = true;
            }
          }
          continue;
        }
        flush();
        walk(item.children);
        flush();
      }
    }
  };

  walk(nodes);
  flush();

  const children =
    lines.length === 0
      ? [{ text: '' }]
      : lines.flatMap((line, index) =>
          index === 0 ? line : [{ text: '\n' }, ...line]
        );

  return { children, droppedVoid, keptFallback };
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

type PendingOpenChange = Readonly<{
  key: NodeKey;
  open: boolean;
  presentation: object;
}>;

const OPEN_STATE_HANDLERS = new WeakMap<() => void, PendingOpenChange>();

const presentationOfState = (editor: Editor, state: object): object =>
  getStateViewPresentation(state) ?? getViewPresentation(editor);

const isKeyOpenInView = (
  editor: Editor,
  presentation: object,
  viewStore: Readonly<{ get: (key: 'openKeys') => Set<NodeKey> }>,
  key: NodeKey
): boolean => {
  const handlers = getActiveTransactionEndedHandlers(editor);

  for (let i = handlers.length - 1; i >= 0; i -= 1) {
    const change = OPEN_STATE_HANDLERS.get(handlers[i]);

    if (change && change.presentation === presentation && change.key === key) {
      return change.open;
    }
  }

  return viewStore.get('openKeys').has(key);
};

const applyOpenState = (
  viewStore: Readonly<{
    set: (updater: (draft: BaseDetailsViewState) => void) => void;
  }>,
  keys: Iterable<NodeKey>,
  open: boolean
) => {
  const list = [...keys];

  if (list.length === 0) return;

  viewStore.set((draft) => {
    let changed = false;

    for (const key of list) {
      if (draft.openKeys.has(key) !== open) {
        changed = true;
        break;
      }
    }

    if (!changed) return;

    const openKeys = new Set(draft.openKeys);

    for (const key of list) {
      if (open) {
        openKeys.add(key);
      } else {
        openKeys.delete(key);
      }
    }

    draft.openKeys = openKeys;
  });
};

const scheduleOpenState = (
  editor: Editor,
  presentation: object,
  viewStore: Readonly<{
    set: (updater: (draft: BaseDetailsViewState) => void) => void;
  }>,
  keys: Iterable<NodeKey>,
  open: boolean
) => {
  const list = [...keys];

  if (list.length === 0) return;

  if (!getActiveEditorTransaction(editor)) {
    if (!isEditorDryRun(editor)) applyOpenState(viewStore, list, open);

    return;
  }

  for (const key of list) {
    const change: PendingOpenChange = {
      key,
      open,
      presentation,
    };
    const flush = () => {
      if (isEditorDryRun(editor)) return;

      applyOpenState(viewStore, [key], open);
    };

    OPEN_STATE_HANDLERS.set(flush, change);

    if (!afterActiveTransactionEnds(editor, flush, { beforeListeners: true })) {
      flush();
    }
  }
};

const scheduleOpenKeys = (
  editor: Editor,
  presentation: object,
  viewStore: Readonly<{
    set: (updater: (draft: BaseDetailsViewState) => void) => void;
  }>,
  keys: Iterable<NodeKey>
) => {
  scheduleOpenState(editor, presentation, viewStore, keys, true);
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
          schema: formatSchema,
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
            const {
              children: flattenedChildren,
              droppedVoid,
              keptFallback,
            } = flattenSummaryChildren(decoded, isInline, (element) => {
              const behavior = formatSchema.getElementBehavior(element);

              return Boolean(behavior?.void || behavior?.object);
            });

            if (droppedVoid) {
              report({
                action: keptFallback ? 'replaced' : 'dropped',
                kind: 'element',
                message: `<${type}> cannot contain block media or void elements.`,
                nodeType: type,
              });
            } else {
              report({
                action: 'unwrapped',
                kind: 'property',
                message: `<${type}> block boundaries were flattened into line breaks.`,
                nodeType: type,
              });
            }
            children = flattenedChildren;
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
          // Notion wraps toggle blocks inside `<ul class="toggle"><li><details>…</details></li></ul>`.
          for (const list of [...document.body.querySelectorAll('ul.toggle')]) {
            const items = [...list.children];

            if (
              items.length === 0 ||
              !items.every((child) => {
                if (child.tagName !== 'LI') return false;
                const significant = [...child.childNodes].filter(
                  (node) =>
                    node.nodeType !== node.TEXT_NODE ||
                    Boolean(node.textContent?.trim())
                );

                return (
                  significant.length === 1 &&
                  significant[0].nodeType === significant[0].ELEMENT_NODE &&
                  (significant[0] as HTMLElement).tagName === 'DETAILS'
                );
              })
            ) {
              continue;
            }

            const detailsNodes: globalThis.Element[] = [];

            for (const item of items) {
              const detailsEl = item.querySelector(':scope > details');

              if (detailsEl) detailsNodes.push(detailsEl);
            }

            if (detailsNodes.length === items.length) {
              list.replaceWith(...detailsNodes);
            }
          }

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

        return key &&
          !isKeyOpenInView(
            editor,
            presentationOfState(editor, tx),
            viewStoreOf(tx),
            key
          )
          ? container
          : null;
      }),
    ],
    api: ({ editor: viewEditor, viewStore }) => ({
      isOpen: (key: NodeKey) =>
        isKeyOpenInView(
          editor,
          getViewPresentation(viewEditor),
          viewStore,
          key
        ),
      /** Opens every closed ancestor Details whose body holds `target` in this view, following named-root owners. */
      reveal: (target: Location | NodeKey) => {
        const tx = getActiveEditorTransaction(viewEditor);
        const state = tx ?? editor.read;
        const roots = new Map(
          state.roots().map((entry) => [entry.root, entry.owners])
        );
        const presentation = getViewPresentation(viewEditor);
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

              if (
                detailsKey !== undefined &&
                !isKeyOpenInView(editor, presentation, viewStore, detailsKey)
              ) {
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

        scheduleOpenKeys(editor, presentation, viewStore, closedKeys);

        return true;
      },
      setOpen: (key: NodeKey, open: boolean) => {
        if (isEditorDryRun(viewEditor)) return;

        const activeTx = getActiveEditorTransaction(viewEditor);
        const movesCaret =
          !open &&
          !viewEditor.read.view.isReadOnly() &&
          (!getCaretOwner(viewEditor) || holdsCaret(viewEditor));
        const state = activeTx ?? viewEditor.read;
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
            if (activeTx) {
              setSelectionAsView(viewEditor, summaryEnd, { canonical: true });
            } else {
              setShownSelectionAsView(viewEditor, summaryEnd);
            }
          }
        }

        scheduleOpenState(
          viewEditor,
          getViewPresentation(viewEditor),
          viewStore,
          [key],
          open
        );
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

        scheduleOpenKeys(
          editor,
          presentationOfState(editor, tx),
          viewStoreOf(tx),
          [key]
        );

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

      const unwrapDetails = ({
        at,
      }: { at?: Location | NodeSelection } = {}): boolean => {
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

        if (targets.length === 0) return false;

        const root = tx.view.root();
        const byParent = new Map<
          string,
          { fits: Map<number, readonly Descendant[]>; path: Path }
        >();

        for (const [key, path] of targets) {
          const entry = tx.nodes.get(path, { type: plugin });

          if (!entry) return false;

          const [details] = entry;
          const title = details.children[0];

          if (!ElementApi.isElement(title)) return false;

          const titlePath = [...path, 0];
          const releasedTitle = {
            ...title,
            ...getReleasedTitleProps(editor, title.level),
          };

          const rootKey = root ?? MAIN_ROOT_KEY;

          if (
            hasNonWritableAt(editor, key) ||
            hasNonWritableAt(editor, titlePath, { root }) ||
            vetoesWrite(editor, {
              kind: 'unwrap',
              node: details,
              path,
              root: rootKey,
            }) ||
            (releasedTitle.type !== title.type &&
              vetoesWrite(editor, {
                kind: 'retype',
                node: title,
                path: titlePath,
                root: rootKey,
                type: releasedTitle.type,
              }))
          ) {
            return false;
          }

          const parentPath = PathApi.parent(path);
          const id = parentPath.join(',');
          const group = byParent.get(id) ?? {
            fits: new Map<number, readonly Descendant[]>(),
            path: parentPath,
          };

          group.fits.set(path.at(-1) ?? 0, [
            releasedTitle,
            ...details.children.slice(1),
          ]);
          byParent.set(id, group);
        }

        const allParentsFit = [...byParent.values()].every(
          ({ fits: planned, path: parentPath }) => {
            const firstIndex = Math.min(...planned.keys());
            const lastIndex = Math.max(...planned.keys());
            const fit: Descendant[] = [];
            const removing: number[] = [];

            for (let index = firstIndex; index <= lastIndex; index++) {
              const sibling = tx.nodes.get([...parentPath, index], {
                match: ElementApi.isElement,
              })?.[0];

              removing.push(index);
              fit.push(...(planned.get(index) ?? (sibling ? [sibling] : [])));
            }

            return canPlaceBlocksAtPath(
              tx.schema,
              [...parentPath, firstIndex],
              fit,
              { removing, root }
            );
          }
        );

        if (!allParentsFit) return false;

        let changed = false;

        for (const [key, path] of targets.toReversed()) {
          if (releaseDetails(editor, tx, key, keyAt([...path, 0]) ?? null)) {
            changed = true;
          }
        }

        return changed;
      };

      const resolveWrapBlocks = (at?: Location | NodeSelection) => {
        if (PathApi.isPath(at)) {
          const entry = tx.nodes.get(at);

          return entry &&
            ElementApi.isElement(entry[0]) &&
            tx.schema.isBlock(entry[0])
            ? [[entry[0], entry[1]] as const]
            : [];
        }

        if (
          SelectionApi.isNode(at) ||
          (at === undefined && tx.selection.nodes().length > 0)
        ) {
          return [...tx.nodes.blocks({ at, mode: 'highest' })].toSorted(
            ([, left], [, right]) => PathApi.compare(left, right)
          );
        }

        const lowest = tx.nodes.blocks({ at, mode: 'lowest' });

        if (lowest.length === 0) return [];

        let common = PathApi.parent(lowest[0][1]);

        for (let i = 1; i < lowest.length; i++) {
          common = PathApi.common(common, PathApi.parent(lowest[i][1]));
        }

        const depth = common.length + 1;
        const byPath = new Map<
          string,
          readonly [(typeof lowest)[number][0], Path]
        >();

        for (const [, path] of lowest) {
          const liftedPath = path.slice(0, depth);
          const id = liftedPath.join(',');

          if (byPath.has(id)) continue;

          const entry = tx.nodes.get(liftedPath);

          if (
            !entry ||
            !ElementApi.isElement(entry[0]) ||
            !tx.schema.isBlock(entry[0])
          ) {
            return [];
          }

          byPath.set(id, [entry[0], entry[1]] as const);
        }

        return [...byPath.values()].toSorted(([, left], [, right]) =>
          PathApi.compare(left, right)
        );
      };

      const wrapDetails = ({
        at,
      }: { at?: Location | NodeSelection } = {}): boolean => {
        const blocks = resolveWrapBlocks(at);
        const first = blocks[0];

        if (!first) return false;

        const parentPath = PathApi.parent(first[1]);

        for (let i = 0; i < blocks.length; i++) {
          const [, path] = blocks[i];

          if (!PathApi.equals(PathApi.parent(path), parentPath)) {
            return false;
          }
          if (i > 0 && !PathApi.equals(PathApi.next(blocks[i - 1][1]), path)) {
            return false;
          }
        }

        const paragraphType = editor.plugin(BaseParagraphPlugin).schema.type;
        const summaryType = editor.plugin(BaseDetailsSummaryPlugin).schema.type;

        if (first[0].type === summaryType) return false;

        const firstIsTextBlock =
          editor.read.schema.isElementTypeInGroup(first[0].type, 'textBlock') &&
          !editor.read.schema.isObject(first[0]) &&
          !editor.read.schema.isVoid(first[0]);
        const heading = editor.plugin(BaseHeadingPlugin);
        const level =
          firstIsTextBlock && heading.installed
            ? heading.read.level(first[0])
            : undefined;
        const candidateSummary = firstIsTextBlock
          ? { ...first[0], type: summaryType, ...(level ? { level } : {}) }
          : { children: [{ text: '' }], type: summaryType };
        const candidateBody = firstIsTextBlock
          ? blocks.length === 1
            ? [{ children: [{ text: '' }], type: paragraphType }]
            : blocks.slice(1).map(([node]) => node)
          : blocks.map(([node]) => node);

        if (
          !candidateBody.every((node) =>
            editor.read.schema.isBlockContent(node)
          )
        ) {
          return false;
        }

        const candidateDetails = {
          children: [candidateSummary, ...candidateBody],
          type,
        };
        const root = tx.view.root();

        if (
          !canPlaceBlocksAtPath(tx.schema, first[1], [candidateDetails], {
            removing: blocks.map(([, path]) => path.at(-1) ?? 0),
            root,
          })
        ) {
          return false;
        }

        if (
          parentPath.length > 0 &&
          hasNonWritableAt(editor, parentPath, { root })
        ) {
          return false;
        }

        const rootKey = root ?? MAIN_ROOT_KEY;

        for (const [node, path] of blocks) {
          if (
            hasNonWritableAt(editor, path, { root }) ||
            vetoesWrite(editor, { kind: 'wrap', node, path, root: rootKey })
          ) {
            return false;
          }
        }

        if (
          firstIsTextBlock &&
          vetoesWrite(editor, {
            kind: 'retype',
            node: first[0],
            path: first[1],
            root: rootKey,
            type: summaryType,
          })
        ) {
          return false;
        }

        let paths = blocks.map(([, path]) => path);

        if (firstIsTextBlock) {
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

        if (
          !tx.nodes.wrap(
            { children: [], type },
            {
              at: parentPath,
              match: (_node, path) =>
                paths.some((member) => PathApi.equals(member, path)),
            }
          )
        ) {
          return false;
        }

        const detailsEntry = tx.nodes.get(first[1], { type: plugin });

        if (!detailsEntry) return false;

        const key = tx.key(detailsEntry[0]);

        scheduleOpenKeys(
          editor,
          presentationOfState(editor, tx),
          viewStoreOf(tx),
          [key]
        );

        return true;
      };

      const toggleDetails = ({
        at,
      }: { at?: Location | NodeSelection } = {}): boolean => {
        let entries: ReadonlyArray<readonly [Readonly<{ type: string }>, Path]>;

        if (PathApi.isPath(at)) {
          const entry = tx.nodes.get(at);
          entries =
            entry &&
            ElementApi.isElement(entry[0]) &&
            tx.schema.isBlock(entry[0])
              ? [[entry[0], entry[1]]]
              : [];
        } else if (
          SelectionApi.isNode(at) ||
          (at === undefined && tx.selection.nodes().length > 0)
        ) {
          entries = tx.nodes.blocks({ at, mode: 'highest' });
        } else {
          entries = tx.nodes.blocks({ at });
        }

        if (entries.length === 0) return false;

        const allInDetails = entries.every(
          ([node, path]) =>
            node.type === type || !!tx.nodes.above({ at: path, type: plugin })
        );

        return allInDetails ? unwrapDetails({ at }) : wrapDetails({ at });
      };

      return {
        insert: txLocate(
          locateAt(1, 'at', 'after', 'before'),
          (
            data: Record<string, never> = {},
            options: BlockInsertOptions = {}
          ) => applyDetailsInsertion('insert', data, options)
        ),
        toggle: txLocate(locateAt(0), toggleDetails),
        unwrap: txLocate(locateAt(0), unwrapDetails),
        wrap: txLocate(locateAt(0), wrapDetails),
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
          const key = container && state.key(container[0]);

          if (
            key &&
            !isKeyOpenInView(
              editor,
              presentationOfState(editor, state),
              viewStoreOf(state),
              key
            )
          ) {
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
              match: (node) => {
                const key = tx.key(node);
                return (
                  ElementApi.isElement(node) &&
                  key !== null &&
                  !isKeyOpenInView(
                    editor,
                    presentationOfState(editor, state),
                    viewStoreOf(state),
                    key
                  )
                );
              },
              mode: 'highest',
              type: plugin,
            });
            if (
              !closedDetails ||
              selection.focus.path[closedDetails[1].length] === 0
            ) {
              return;
            }

            const summary = closedDetails[0].children[0];
            const point = ElementApi.isElement(summary)
              ? tx.points.end(summary)
              : undefined;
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
        const details = state.nodes.above({ at: selection, type: plugin });

        if (!details) return next();

        const detailsKey = state.key(details[0]);
        const paragraphType = editor.plugin(BaseParagraphPlugin).schema.type;
        const insertParagraphAfterDetails = () =>
          state.transaction((tx) => {
            tx.blocks.insert(
              { children: [{ text: '' }], type: paragraphType },
              { after: detailsKey, select: true }
            );
          });

        if (summary) {
          if (
            !isKeyOpenInView(
              editor,
              presentationOfState(editor, state),
              viewStoreOf(state),
              detailsKey
            )
          ) {
            const nextSibling = state.nodes.next({
              at: detailsKey,
              from: 'after',
            });
            const point = nextSibling
              ? state.points.start(nextSibling[0])
              : undefined;

            return point
              ? state.transaction((tx) => {
                  tx.selection.set(point);
                })
              : insertParagraphAfterDetails();
          }

          if (state.points.isEnd(selection.anchor, summary[0])) {
            const firstBody = details[0].children[1];
            const firstBodyPoint = ElementApi.isElement(firstBody)
              ? state.points.start(firstBody)
              : undefined;

            return state.transaction((tx) => {
              if (firstBodyPoint) {
                tx.selection.set(firstBodyPoint);
              } else {
                tx.blocks.insert(
                  { children: [{ text: '' }], type: paragraphType },
                  { after: state.key(summary[0]), select: true }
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
          state.points.isEnd(selection.anchor, block[0])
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
          state.points.isStart(selection.anchor, block[0])
        ) {
          const previous = state.points.before(selection.anchor);
          const closedDetails =
            previous &&
            state.nodes.above({
              at: previous,
              type: plugin,
              match: (node) =>
                ElementApi.isElement(node) &&
                !isKeyOpenInView(
                  editor,
                  presentationOfState(editor, state),
                  viewStoreOf(state),
                  state.key(node)
                ),
              mode: 'highest',
            });
          const closedSummary = closedDetails?.[0].children[0];
          const point =
            closedDetails &&
            ElementApi.isElement(closedSummary) &&
            PathApi.isAncestor(PathApi.parent(block[1]), closedDetails[1]) &&
            state.points.end(closedSummary);

          if (point) {
            return state.transaction((tx) => {
              if (
                ElementApi.isElementType(
                  block[0],
                  editor.plugin(BaseParagraphPlugin).schema.type
                ) &&
                state.nodes.isEmpty(block[0])
              ) {
                tx.nodes.remove({ at: state.key(block[0]) });
              }
              tx.selection.set(point);
            });
          }
        }

        const details = state.nodes.above({ at: selection, type: plugin });

        if (!details) return false;

        if (
          input.direction === 'backward' &&
          summary &&
          state.points.isStart(selection.anchor, summary[0])
        ) {
          return state.transaction((tx) => {
            tx.plugin(plugin).unwrap({ at: selection });
          });
        }

        if (
          input.direction === 'backward' &&
          block &&
          PathApi.equals(block[1], details[1].concat(1)) &&
          state.points.isStart(selection.anchor, block[0])
        ) {
          const detailsSummary = details[0].children[0];
          const point = ElementApi.isElement(detailsSummary)
            ? state.points.end(detailsSummary)
            : undefined;

          if (!point) return false;

          return state.transaction((tx) => {
            tx.selection.set(point);
          });
        }

        if (
          input.direction === 'forward' &&
          summary &&
          !isKeyOpenInView(
            editor,
            presentationOfState(editor, state),
            viewStoreOf(state),
            state.key(details[0])
          ) &&
          state.points.isEnd(selection.anchor, summary[0])
        ) {
          const next = state.nodes.next({
            at: state.key(details[0]),
            from: 'after',
          });
          const point = next ? state.points.start(next[0]) : undefined;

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
